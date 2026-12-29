/**
 * The host's budget of the answers it holds as text, part of the provider host core.
 *
 * An answer whose rows are text (src/lib/api/held-rows.ts) holds them outside the JavaScript heap from the moment they
 * are read until its client took them, which a slow client draws out, so neither the heap's limit nor the page budget
 * (./page-budget.ts) bounds what all of them take together. This one does: a page of such an answer takes the room of a
 * whole page once it is a large one, is counted as what its answer holds of it once it was read, and as nothing once
 * the answer was sent or dropped. A page that finds no room for a whole one waits, in arrival order, until its call's
 * signal aborts.
 *
 * A page can become large with the last of its rows, when it has nothing left to wait for. What is in memory is counted
 * whether or not there is room for it, since sending it is what frees it, and the pages that wait go on waiting.
 *
 * An answer can do without some of what it holds while it is not sent yet: the rows of the statements a script ran so
 * far (src/lib/api/script-answer.ts). Such a page gives way, the largest first, as soon as what is held passes the
 * budget and where that makes room for a page that waits. So an answer that waits holds nothing the others wait for, and
 * scripts never wait for each other.
 *
 * A host core holds one budget of `ANSWERS_MAX_BYTES`, three pages (./host-core.ts), beside its one large-page slot.
 *
 * Core imports only the SDK's public subpaths other than `testing`, Node built-ins and its own files, and keeps no
 * module state: each budget's count lives in the budget (tests/unit/lib/provider-host/core-boundary.test.ts).
 */
import { PAGE_MAX_BYTES } from "@libredb/provider-sdk/calls";
import { budgetLine } from "./budget-line";

/** What the large pages of all answers held as text may take at once. */
export const ANSWERS_MAX_BYTES = 3 * PAGE_MAX_BYTES;

/** What one page of an answer takes of the budget. */
export interface AnswerRoom {
  /** Counts the page as `bytes` from now on. What that gives back goes to the pages that wait. */
  holds(bytes: number): void;
  /**
   * Says that its answer can do without the page: `giveWay`, which lets go of it, is called once its room is needed;
   * undefined says that its answer needs it after all.
   */
  spare(giveWay: (() => void) | undefined): void;
}

/** A budget's counts, as data. */
export interface AnswerBudgetState {
  readonly bytes: number;
  readonly held: number;
  readonly waiting: number;
}

/** A budget of the room answers held as text take. */
export interface AnswerBudget {
  /**
   * The room of a whole page, `PAGE_MAX_BYTES`: at once where there is that much, otherwise once enough was given back,
   * in arrival order. Rejects with the signal's reason, by reference, when `signal` aborts first or had aborted already.
   */
  take(signal: AbortSignal): Promise<AnswerRoom>;
  /** The room of a page of `bytes` that is in memory already: at once, whether or not there is that much. */
  hold(bytes: number): AnswerRoom;
  state(): AnswerBudgetState;
}

/** A page that may give way: what it is counted as, and what lets go of it. */
interface Spare {
  readonly bytes: () => number;
  readonly giveWay: () => void;
}

/** A new budget of `bytes`, at least one page's, none of it taken. */
export function createAnswerBudget(bytes: number): AnswerBudget {
  let held = 0;
  const spares = new Map<AnswerRoom, Spare>();

  /** The page that gives way next, the largest of those that may: none while what is held fits the budget. */
  function nextSpare(): readonly [AnswerRoom, Spare] | undefined {
    if (held <= bytes) return undefined;
    let largest: readonly [AnswerRoom, Spare] | undefined;
    for (const spare of spares) {
      if (largest === undefined || spare[1].bytes() > largest[1].bytes()) largest = spare;
    }
    return largest;
  }

  /** Lets pages give way, one after another, until what is held fits the budget or none is left that may. */
  function makeRoom(): void {
    for (let next = nextSpare(); next !== undefined; next = nextSpare()) {
      const [room, { giveWay }] = next;
      spares.delete(room);
      giveWay();
    }
  }

  /** The room of a page counted as `taken` from the start. */
  function roomOf(taken: number): AnswerRoom {
    let counted = 0;
    const room: AnswerRoom = Object.freeze({
      holds(now: number): void {
        held += now - counted;
        counted = now;
        if (now === 0) spares.delete(room);
        makeRoom();
        line.serve();
      },
      spare(giveWay: (() => void) | undefined): void {
        if (giveWay === undefined) spares.delete(room);
        else spares.set(room, { bytes: () => counted, giveWay });
        makeRoom();
        line.serve();
      },
    });
    room.holds(taken);
    return room;
  }

  const line = budgetLine<AnswerRoom>((size) => {
    let needed = held;
    for (const spare of spares.values()) needed -= spare.bytes();
    return needed + size <= bytes;
  }, roomOf);

  return Object.freeze({
    take: (signal: AbortSignal) => line.take(PAGE_MAX_BYTES, signal),
    hold: roomOf,
    state: (): AnswerBudgetState => ({ bytes, held, waiting: line.length }),
  });
}
