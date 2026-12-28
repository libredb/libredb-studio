/**
 * The host's page budget, part of the provider host core: who holds the rows of a page while it is read, and how many
 * large pages the host holds as values at once.
 *
 * The rows of a page are handed, a batch at a time, to a taker (`PageTaker`): one that keeps them as values for the
 * page's record (`keptRows`), or one the caller brings, which makes something smaller of them (`PageLimits.into` in
 * ./console.ts). Before every pull the page waits for the room its taker asks for (`withPageRoom`).
 *
 * Rows kept as values take the budget: it holds a count of large-page slots, and a page that holds a full batch, by
 * default `BATCH_MAX_BYTES`, and is not at its end first takes a slot and runs every later pull under it. A page that
 * finds every slot held waits for one, in arrival order, until its call's signal aborts; a waiting page holds no slot,
 * so no two pages wait on each other. The caller releases the page once its answer body is built, exactly once, which
 * releases its slot; the host releases a page that ends any other way. A slot released twice is refused by name, never
 * ignored.
 *
 * A host core holds one budget of `LARGE_PAGE_SLOTS` slots, one (src/lib/provider-host/core/host-core.ts). One is the
 * count measured safe on an old space of 384 MiB, less than the chart sets, measured before the engines moved into
 * provider packages, when a 32 MiB page at its fullest held about 150 MiB, its provider's rows included, so two at once
 * left too little beside Studio's idle heap. The count does not follow the heap limit V8 reports, since that limit adds
 * a young generation whose size differs by Node version and machine, and Bun reports another; a count read from it
 * would give one deployment different counts. A slot is held while the package produces the rest of the page, through
 * the pump and the body, and a concurrent large page waits about that long for each page ahead of it: behind the page of
 * a statement that is read to its end (`PageLimits.wholeRead` in ./console.ts) until that end, since the page's rows
 * stand in memory until its body is built.
 *
 * The budget does not bound the rows a package holds before it answers a pull, nor the caller's answer text, written
 * from the body after the release.
 *
 * `state()` answers the budget's counts as data, for a test or a debugger. Core imports only the SDK's public subpaths
 * other than `testing`, Node built-ins and its own files, and keeps no module state: each budget's line lives in the
 * budget (tests/unit/lib/provider-host/core-boundary.test.ts).
 */
import {
  type BatchLimit,
  type CallContext,
  CallRefusalError,
  checkCallStart,
  type Column,
  type ResultSource,
} from "@libredb/provider-sdk/calls";
import { budgetLine } from "./budget-line";

/** How many large-page slots a host core's budget holds. */
export const LARGE_PAGE_SLOTS = 1;

/** A large-page slot a page holds; released exactly once. */
export interface LargePageSlot {
  /**
   * Gives the slot back, to the first page waiting for one.
   *
   * @throws {Error} For a slot already released, a defect of the host.
   */
  release(): void;
}

/** A budget's counts, as data. */
export interface PageBudgetState {
  readonly slots: number;
  readonly held: number;
  readonly waiting: number;
}

/** A budget of large-page slots. */
export interface PageBudget {
  readonly slots: number;
  /**
   * A slot: at once when one is free, otherwise once one is released to this taker, in arrival order. Rejects with the
   * signal's reason, by reference, when `signal` aborts first or had aborted already, and the taker leaves the line.
   */
  take(signal: AbortSignal): Promise<LargePageSlot>;
  state(): PageBudgetState;
}

/** What one page holds of the budget: the slot it took, and whether it is waiting for room, its taker's or a slot. */
export interface PageHold {
  slot?: LargePageSlot;
  /** Set before the page waits for room, and cleared only when it has it. */
  waiting: boolean;
}

/** What the rows of a page are handed to as they are read. */
export interface PageTaker {
  /**
   * Takes `rows`, the next of the page, which count as `bytes` of those a page may hold. They and every later row have
   * a cell for each of `newColumns` after those of the columns the result had until then.
   */
  take(rows: readonly (readonly unknown[])[], bytes: number, newColumns: readonly Column[]): void;
  /**
   * What the page waits for before its next pull: room for what that brings, or undefined where there is some. `coming`
   * is what the row of that pull takes by itself, where the package said that it is a large one, and 0 otherwise. The
   * wait rejects with the reason of `signal`, the call's, by reference, when that aborts first.
   */
  room(signal: AbortSignal, coming: number): Promise<void> | undefined;
  /**
   * The page was read, and no pull of it follows: what a taker does then that keeps no more room than its rows take.
   * Called before the page's source is closed, which may last as long as its statement runs.
   */
  ended?(): void;
}

const RELEASED_TWICE =
  "A large-page slot was released twice, a defect of the host: each slot is released exactly once, by the page that took it.";

/**
 * A new budget of `slots` large-page slots, none held.
 *
 * @throws {RangeError} For a slot count that is not a positive safe integer, a host defect.
 */
export function createPageBudget(slots: number): PageBudget {
  if (!Number.isSafeInteger(slots) || slots <= 0) {
    throw new RangeError("The page budget's slot count must be a positive safe integer.");
  }
  let held = 0;
  const line = budgetLine<LargePageSlot>(
    () => held < slots,
    () => {
      held += 1;
      let released = false;
      return Object.freeze({
        release(): void {
          if (released) throw new Error(RELEASED_TWICE);
          released = true;
          held -= 1;
          line.serve();
        },
      });
    },
  );
  return Object.freeze({
    slots,
    take: (signal: AbortSignal) => line.take(1, signal),
    state: (): PageBudgetState => ({ slots, held, waiting: line.length }),
  });
}

/** A taker that keeps the rows of a page, as the package answered them. */
export interface KeptRows extends PageTaker {
  readonly rows: readonly (readonly unknown[])[];
}

/**
 * A taker that keeps the rows of one page, and takes a large-page slot of `budget` for it, recorded in `hold`, before
 * the pull that finds it holding a full batch, `batchMaxBytes`, or whose row would fill it; the page's caller releases
 * the slot.
 */
export function keptRows(budget: PageBudget, hold: PageHold, batchMaxBytes: number): KeptRows {
  const rows: (readonly unknown[])[] = [];
  let bytes = 0;
  return {
    rows,
    take(batch, taken) {
      for (const row of batch) rows.push(row);
      bytes += taken;
    },
    room(signal, coming) {
      if (hold.slot !== undefined || bytes + coming < batchMaxBytes) return undefined;
      return budget.take(signal).then((slot) => {
        hold.slot = slot;
      });
    },
  };
}

/**
 * `source`, each pull run once `taker`, which takes the page's rows, has the room it asks for, told how large the row it
 * brings is where the batch before said that (`RowBatch.nextRowBytes`), and closed once the taker was told that the page
 * was read; `hold` says so while the page waits for room.
 *
 * A wait that `ctx.signal` ends, rejecting with that signal's reason, throws `CallRefusalError` with every refusal
 * `checkCallStart` answers, the signal's reason as its cause, and the source is not pulled. Any other failure of the
 * wait passes by reference, and the source is not pulled either. `columns`, `rowCount`, `sparseRows` and what `close`
 * answers are the source's own.
 */
export function withPageRoom(
  source: ResultSource,
  taker: Pick<PageTaker, "room" | "ended">,
  ctx: Pick<CallContext, "deadline" | "signal">,
  hold: PageHold,
): ResultSource {
  let coming = 0;
  return Object.freeze({
    columns: source.columns,
    ...(source.rowCount === undefined ? {} : { rowCount: source.rowCount }),
    ...(source.sparseRows === true ? { sparseRows: true as const } : {}),
    async next(limit: BatchLimit) {
      const room = taker.room(ctx.signal, coming);
      if (room !== undefined) {
        hold.waiting = true;
        try {
          await room;
        } catch (error) {
          if (!ctx.signal.aborted || error !== ctx.signal.reason) throw error;
          throw new CallRefusalError(checkCallStart(ctx), { cause: ctx.signal.reason });
        }
        hold.waiting = false;
      }
      const batch = await source.next(limit);
      // The pump refuses what is no batch, and no pull follows it.
      coming = batch?.nextRowBytes ?? 0;
      return batch;
    },
    close() {
      taker.ended?.();
      return source.close();
    },
  });
}
