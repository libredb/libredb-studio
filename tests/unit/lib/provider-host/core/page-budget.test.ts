/**
 * The host's page budget (src/lib/provider-host/core/page-budget.ts): a budget of large-page slots, one in a host core,
 * taken in arrival order and released exactly once, the taker that keeps a page's rows and takes a slot once they fill
 * a batch, and the source wrapper that waits before each pull for the room its page's taker asks for.
 *
 * Every wait here is ended by a signal the test aborts itself or by a release the test makes; no timer is awaited and
 * no assertion follows one. `page-budget-bounds.test.ts` holds a wait a real deadline ends, in a bounded Node child.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  type BatchLimit,
  type CallContext,
  CallRefusalError,
  encodedRowBytes,
  envReader,
  pumpPage,
  pumpRows,
  type ResultSource,
  type RowBatch,
  rowsSource,
  sparseRowsSource,
} from "@libredb/provider-sdk/calls";
import {
  createPageBudget,
  keptRows,
  LARGE_PAGE_SLOTS,
  type LargePageSlot,
  type PageBudget,
  type PageHold,
  withPageRoom,
} from "@/lib/provider-host/core/page-budget";

const HOUR = 3_600_000;
const LIMIT: BatchLimit = Object.freeze({ maxRows: 1, maxBytes: 1_024, measure: encodedRowBytes });

function contextOf(controller = new AbortController()): CallContext {
  return { deadline: Date.now() + HOUR, signal: controller.signal, env: envReader([], () => undefined) };
}

/** Lets every callback already queued run: one turn of the event loop, never a timer an assertion waits on. */
const turn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/** A signal that never aborts. */
const open = (): AbortSignal => new AbortController().signal;

/** Whether `promise` has settled after the callbacks already queued ran. */
async function settled(promise: Promise<unknown>): Promise<boolean> {
  let done = false;
  promise.then(
    () => {
      done = true;
    },
    () => {
      done = true;
    },
  );
  await turn();
  return done;
}

describe("the page budget", () => {
  test("a free slot is taken at once, and a host core's budget holds one slot", async () => {
    expect(LARGE_PAGE_SLOTS).toBe(1);
    const budget = createPageBudget(LARGE_PAGE_SLOTS);
    expect(budget.slots).toBe(1);
    expect(budget.state()).toEqual({ slots: 1, held: 0, waiting: 0 });

    const slot = await budget.take(open());

    expect(budget.state()).toEqual({ slots: 1, held: 1, waiting: 0 });
    slot.release();
    expect(budget.state()).toEqual({ slots: 1, held: 0, waiting: 0 });
  });

  test("a page that finds every slot held waits, and slots go in arrival order as they are released", async () => {
    const budget = createPageBudget(1);
    const granted: string[] = [];
    const first = await budget.take(open());
    const second = budget.take(open()).then((slot) => {
      granted.push("second");
      return slot;
    });
    const third = budget.take(open()).then((slot) => {
      granted.push("third");
      return slot;
    });

    expect(await settled(second)).toBe(false);
    expect(budget.state()).toEqual({ slots: 1, held: 1, waiting: 2 });

    first.release();
    const secondSlot = await second;
    expect(granted).toEqual(["second"]);
    expect(await settled(third)).toBe(false);
    expect(budget.state()).toEqual({ slots: 1, held: 1, waiting: 1 });

    secondSlot.release();
    const thirdSlot = await third;
    expect(granted).toEqual(["second", "third"]);
    expect(budget.state()).toEqual({ slots: 1, held: 1, waiting: 0 });
    thirdSlot.release();
    expect(budget.state()).toEqual({ slots: 1, held: 0, waiting: 0 });
  });

  test("a wait its signal ends rejects with the signal's reason and leaves the queue", async () => {
    const budget = createPageBudget(1);
    const first = await budget.take(open());
    const controller = new AbortController();
    const reason = new Error(randomUUID());
    const leaving = budget.take(controller.signal);
    const staying = budget.take(open());
    expect(budget.state()).toEqual({ slots: 1, held: 1, waiting: 2 });

    controller.abort(reason);
    const caught = await leaving.catch((error: unknown) => error);

    expect(caught).toBe(reason);
    expect(budget.state()).toEqual({ slots: 1, held: 1, waiting: 1 });
    first.release();
    const next = await staying;
    expect(budget.state()).toEqual({ slots: 1, held: 1, waiting: 0 });
    next.release();
  });

  test("a signal already aborted is refused at once and takes no free slot", async () => {
    const budget = createPageBudget(1);
    const controller = new AbortController();
    const reason = new Error(randomUUID());
    controller.abort(reason);

    const caught = await budget.take(controller.signal).catch((error: unknown) => error);

    expect(caught).toBe(reason);
    expect(budget.state()).toEqual({ slots: 1, held: 0, waiting: 0 });
  });

  test("a slot released twice is refused by name", async () => {
    const budget = createPageBudget(1);
    const slot = await budget.take(open());
    const waiting = budget.take(open());
    slot.release();
    const next = await waiting;
    expect(budget.state()).toEqual({ slots: 1, held: 1, waiting: 0 });

    expect(() => slot.release()).toThrow(
      new Error(
        "A large-page slot was released twice, a defect of the host: each slot is released exactly once, by the page that took it.",
      ),
    );
    expect(budget.state()).toEqual({ slots: 1, held: 1, waiting: 0 });
    next.release();
  });

  test("a slot count that is not a positive safe integer is refused", () => {
    for (const slots of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => createPageBudget(slots)).toThrow(
        new RangeError("The page budget's slot count must be a positive safe integer."),
      );
    }
    expect(createPageBudget(3).state()).toEqual({ slots: 3, held: 0, waiting: 0 });
  });
});

/** A source of `count` rows of one digit, three bytes each, that records the budget's held count at each pull. */
function observed(count: number, budget: PageBudget) {
  const inner = rowsSource(
    [{ name: "v" }],
    Array.from({ length: count }, (_, index) => [index]),
    count,
  );
  const seen = { heldAtPull: [] as number[], closes: 0 };
  const source: ResultSource = {
    columns: inner.columns,
    rowCount: count,
    next: (limit: BatchLimit) => {
      seen.heldAtPull.push(budget.state().held);
      return inner.next(limit);
    },
    close: async () => {
      seen.closes += 1;
    },
  };
  return { source, seen };
}

describe("a page's rows kept under the budget", () => {
  test("a page takes its one slot before the pull that finds it holding a full batch, and keeps every row", async () => {
    const budget = createPageBudget(1);
    const { source, seen } = observed(5, budget);
    const hold: PageHold = { waiting: false };
    // Two rows of three bytes fill a batch of six.
    const kept = keptRows(budget, hold, 6);
    const limits = { maxRows: 100, maxBytes: 1_024, batchMaxBytes: 3 };

    const page = await pumpRows(withPageRoom(source, kept, contextOf(), hold), limits, contextOf(), kept.take);

    expect(page).toMatchObject({ rows: 5, bytes: 15, end: "done" });
    expect(kept.rows).toEqual([[0], [1], [2], [3], [4]]);
    expect(seen).toEqual({ heldAtPull: [0, 0, 1, 1, 1], closes: 1 });
    expect(hold.waiting).toBe(false);
    expect(budget.state()).toEqual({ slots: 1, held: 1, waiting: 0 });
    (hold.slot as LargePageSlot).release();
    expect(budget.state().held).toBe(0);
  });

  test("a page that ends before it holds a full batch takes no slot", async () => {
    const budget = createPageBudget(1);
    const { source, seen } = observed(3, budget);
    const hold: PageHold = { waiting: false };
    const kept = keptRows(budget, hold, 9);
    const limits = { maxRows: 100, maxBytes: 1_024, batchMaxBytes: 3 };

    await pumpRows(withPageRoom(source, kept, contextOf(), hold), limits, contextOf(), kept.take);

    expect(seen.heldAtPull).toEqual([0, 0, 0]);
    expect(hold).toEqual({ waiting: false });
  });

  test("a page takes its slot before the pull that brings a row said to fill the batch it holds", async () => {
    const budget = createPageBudget(1);
    const batches: RowBatch[] = [
      { rows: [[1]], done: false, nextRowBytes: 5 },
      { rows: [[2]], done: false, nextRowBytes: 6 },
      { rows: [["large"]], done: true },
    ];
    const heldAtPull: number[] = [];
    const source: ResultSource = {
      columns: [{ name: "v" }],
      next: async () => batches[heldAtPull.push(budget.state().held) - 1] as RowBatch,
      close: async () => {},
    };
    const hold: PageHold = { waiting: false };
    // A row of three bytes and one of five are less than a batch of eleven; two of three and one of six are more.
    const kept = keptRows(budget, hold, 11);
    const limits = { maxRows: 100, maxBytes: 1_024, batchMaxBytes: 11 };

    await pumpRows(withPageRoom(source, kept, contextOf(), hold), limits, contextOf(), kept.take);

    expect(heldAtPull).toEqual([0, 0, 1]);
    expect(kept.rows).toEqual([[1], [2], ["large"]]);
    (hold.slot as LargePageSlot).release();
  });
});

describe("withPageRoom", () => {
  /** What asks for the waits a case names, one for each pull. */
  const asking = (...waits: readonly (Promise<void> | undefined)[]) => {
    const signals: AbortSignal[] = [];
    return {
      signals,
      room: (signal: AbortSignal) => waits[signals.push(signal) - 1],
    };
  };

  test("a pull waits for the room its page's taker asks for, and is marked as waiting only while it does", async () => {
    const { source, seen } = observed(3, createPageBudget(1));
    const wait = Promise.withResolvers<void>();
    const taker = asking(undefined, wait.promise, undefined);
    const hold: PageHold = { waiting: false };
    const ctx = contextOf();
    const wrapped = withPageRoom(source, taker, ctx, hold);

    expect(wrapped.columns).toBe(source.columns);
    expect(wrapped.rowCount).toBe(3);
    expect(await wrapped.next(LIMIT)).toEqual({ rows: [[0]], done: false });
    const second = wrapped.next(LIMIT);
    expect(await settled(second)).toBe(false);
    expect([hold.waiting, seen.heldAtPull.length]).toEqual([true, 1]);
    wait.resolve();
    expect(await second).toEqual({ rows: [[1]], done: false });
    expect(hold.waiting).toBe(false);
    expect(await wrapped.next(LIMIT)).toEqual({ rows: [[2]], done: true });
    expect(taker.signals).toEqual([ctx.signal, ctx.signal, ctx.signal]);

    await wrapped.close();
    expect(seen.closes).toBe(1);
    const unknownCount = withPageRoom(rowsSource([{ name: "v" }], []), taker, ctx, hold);
    expect("rowCount" in unknownCount).toBe(false);
    expect(Object.isFrozen(wrapped)).toBe(true);
  });

  test("a pull tells the taker how large the row it brings is, as the batch before it said, and nothing where that said none", async () => {
    const batches: RowBatch[] = [
      { rows: [[1]], done: false },
      { rows: [], done: false, nextRowBytes: 2_000_000 },
      { rows: [[2]], done: false },
      { rows: [], done: true },
    ];
    const source: ResultSource = {
      columns: [{ name: "v" }],
      next: async () => batches.shift() as RowBatch,
      close: async () => {},
    };
    const coming: number[] = [];
    const taker = { room: (_: AbortSignal, bytes: number) => void coming.push(bytes) };
    const wrapped = withPageRoom(source, taker, contextOf(), { waiting: false });

    // oxlint-disable-next-line no-await-in-loop -- a page's pulls follow one another.
    for (let pull = 0; pull < 4; pull += 1) await wrapped.next(LIMIT);
    expect(coming).toEqual([0, 0, 2_000_000, 0]);
  });

  test("the page's taker is told that it was read before its source is closed, and one that has nothing to do then is not", async () => {
    const told: string[] = [];
    const closing = (): ResultSource => ({
      ...rowsSource([{ name: "v" }], []),
      close: async () => {
        told.push("closed");
      },
    });
    const taker = { ...asking(), ended: () => told.push("ended") };
    const hold: PageHold = { waiting: false };

    await withPageRoom(closing(), taker, contextOf(), hold).close();
    expect(told).toEqual(["ended", "closed"]);
    await withPageRoom(closing(), asking(), contextOf(), hold).close();
    expect(told).toEqual(["ended", "closed", "closed"]);
  });

  test("the wrapped source states sparseRows exactly where its source does", async () => {
    const hold: PageHold = { waiting: false };
    const sparse = withPageRoom(
      sparseRowsSource([{ name: "v" }, { name: "w" }], [["a", undefined]]),
      asking(),
      contextOf(),
      hold,
    );
    const plain = withPageRoom(rowsSource([{ name: "v" }], [[1]]), asking(), contextOf(), hold);

    expect(Object.getOwnPropertyDescriptor(sparse, "sparseRows")?.value).toBe(true);
    expect(Object.hasOwn(plain, "sparseRows")).toBe(false);
    // The pump reads the wrapper's statement, so the absent cell it forwards is measured as null.
    const page = await pumpPage(sparse, { maxRows: 10, maxBytes: 1_024, batchMaxBytes: 1_024 }, contextOf());
    expect(page.bytes).toBe(encodedRowBytes(["a", null]));
  });

  test("a pull whose wait for a slot the call's signal ends is refused as checkCallStart answers, the signal's reason as its cause, and the source is not pulled", async () => {
    const budget = createPageBudget(1);
    const other = await budget.take(open());
    const { source, seen } = observed(3, budget);
    const controller = new AbortController();
    const reason = new Error(randomUUID());
    const hold: PageHold = { waiting: false };
    const kept = keptRows(budget, hold, 3);
    const wrapped = withPageRoom(source, kept, contextOf(controller), hold);

    kept.take((await wrapped.next(LIMIT)).rows, 3, []);
    const second = wrapped.next(LIMIT);
    expect(await settled(second)).toBe(false);
    expect(hold.waiting).toBe(true);
    expect(budget.state()).toEqual({ slots: 1, held: 1, waiting: 1 });

    controller.abort(reason);
    const caught = await second.catch((error: unknown) => error);

    expect(caught).toBeInstanceOf(CallRefusalError);
    expect((caught as CallRefusalError).refusals).toEqual([{ rule: "call-signal-aborted", pointer: "/signal" }]);
    expect((caught as Error).cause).toBe(reason);
    // The first pull ran while the other page held the only slot; the refused pull never reached the source.
    expect(seen.heldAtPull).toEqual([1]);
    expect(hold.slot).toBeUndefined();
    expect(hold.waiting).toBe(true);
    expect(budget.state()).toEqual({ slots: 1, held: 1, waiting: 0 });
    other.release();
  });

  test("a wait that fails for a reason other than the call's signal passes that failure by reference", async () => {
    const failure = new Error(randomUUID());
    const { source, seen } = observed(2, createPageBudget(1));
    const wrapped = withPageRoom(source, asking(undefined, Promise.reject(failure)), contextOf(), { waiting: false });

    await wrapped.next(LIMIT);
    const caught = await wrapped.next(LIMIT).catch((error: unknown) => error);

    expect(caught).toBe(failure);
    expect(seen.heldAtPull).toHaveLength(1);
  });
});
