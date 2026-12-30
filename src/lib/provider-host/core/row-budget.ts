/**
 * The host's budget of the large rows on their way into an answer, part of the provider host core.
 *
 * An answer holds its rows as text (src/lib/api/held-rows.ts), counted by the answer budget (./answer-budget.ts). A large
 * row stands in memory up to three times beside that until it was written there: as the bytes the database sent, and as
 * the value the package makes of them, which takes two bytes for each character of a text that has one outside Latin-1.
 * So the rows a package said the size of before it reads them (`RowBatch.nextRowBytes`) share the room of one page: a row
 * of 30 MB comes alone, and several of a few megabytes come at the same time. A row that finds no room is not read yet,
 * and waits in arrival order until its call's signal aborts.
 *
 * A row waits here only once its page has its own room, and gives its room back as soon as it was written, before its
 * page waits for anything again. So whoever holds room here waits for its database alone, and no two pages wait on each
 * other.
 *
 * Core imports only the SDK's public subpaths other than `testing`, Node built-ins and its own files, and keeps no
 * module state: each budget's count lives in the budget (tests/unit/lib/provider-host/core-boundary.test.ts).
 */
import { PAGE_MAX_BYTES } from "@libredb/provider-sdk/calls";
import { budgetLine } from "./budget-line";

/** A budget of the rows on their way. */
export interface RowBudget {
  /**
   * Room for a row of `bytes`, of the whole budget where it takes more: at once where there is that much, otherwise
   * once enough was given back, in arrival order. What it answers gives the room back, the first time it is called.
   * Rejects with the signal's reason, by reference, when `signal` aborts first or had aborted already.
   */
  take(bytes: number, signal: AbortSignal): Promise<() => void>;
  /** The budget's counts, as data. */
  state(): { readonly bytes: number; readonly held: number; readonly waiting: number };
}

/** A new budget of one page's room, none of it taken. */
export function createRowBudget(): RowBudget {
  let held = 0;
  const line = budgetLine<() => void>(
    (size) => held + size <= PAGE_MAX_BYTES,
    (size) => {
      held += size;
      let taken = size;
      return () => {
        held -= taken;
        taken = 0;
        line.serve();
      };
    },
  );
  return Object.freeze({
    take: (bytes: number, signal: AbortSignal) => line.take(Math.min(bytes, PAGE_MAX_BYTES), signal),
    state: () => ({ bytes: PAGE_MAX_BYTES, held, waiting: line.length }),
  });
}
