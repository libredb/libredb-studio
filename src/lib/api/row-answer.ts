/**
 * The answer a route sends the rows of a database in.
 *
 * Its rows are held as text (./held-rows) from the moment they are read until its client took them, and are sent a piece
 * at a time (./json-answer), so that no answer ever stands in memory as values or as one JSON text. What all such
 * answers of the process hold is bounded by the host's budget of them (src/lib/provider-host/core/answer-budget.ts). A
 * page is read on without room there only as long as its answer holds less than `BATCH_MAX_BYTES` outside of it; from
 * then on it waits for the room of a whole page before it is read further, before a large row too where the package
 * says that one comes, and only what it was given up to then is in memory beside the budget: less than a batch, and the
 * batch that was read last, or the one larger row that nobody announced. Once it was read it is counted as what it
 * holds, before its source is closed, so a statement that runs for minutes behind its page keeps no room it does not
 * fill, and its answer again holds less than a batch outside.
 *
 * A large row stands in memory several times until it was written as text. So one its package announced also waits for
 * the room such rows of all answers share (src/lib/provider-host/core/row-budget.ts) and gives it back once it was
 * written.
 *
 * A row is let go of once nobody can take it any more: when the answer is over (`jsonAnswer`), or when the route answers
 * something else (`RowAnswer.end`).
 */
import { BATCH_MAX_BYTES } from "@libredb/provider-sdk/calls";
import { type HeldRows, rowWriter } from "@/lib/api/held-rows";
import { jsonAnswer } from "@/lib/api/json-answer";
import type { RowForm } from "@/lib/api/page-rows";
import type { AnswerRoom } from "@/lib/provider-host/core/answer-budget";
import { hostCore } from "@/lib/provider-host/instance";

/** The answer of one request. */
export interface RowAnswer {
  /** The form it holds the rows of its pages in. */
  readonly rows: RowForm<HeldRows>;
  /**
   * The response of `body`: the JSON of it, each `HeldRows` in it the list of its records. The rows of a page `body`
   * holds none of, such as one whose run failed, are let go of now, the others once they were sent.
   */
  json(body: object): Response;
  /** Lets go of every row it holds, unless a response sends them: what the route's `finally` calls. */
  end(): void;
}

/** The answer of the request `signal` ends with, whose failures are logged under `route`. */
export function rowAnswer(signal: AbortSignal, route: string): RowAnswer {
  const pages = new Set<{ answered: boolean; drop(): void }>();
  /** What its pages take outside of the budget. */
  let outside = 0;
  let sent = false;

  const rows: RowForm<HeldRows> = {
    reading(source, holds) {
      const writer = rowWriter(source ?? { columns: [] }, holds);
      let room: AnswerRoom | undefined;
      /** What the page takes: as the host counts it while it is read, as text once its answer holds it. */
      let bytes = 0;
      let dropped = false;
      /** Gives back the room of the large row on its way, once it was written or does not come any more. */
      let giveBack: (() => void) | undefined;
      const arrived = (): void => {
        giveBack?.();
        giveBack = undefined;
      };
      /** Counts the page as `taken` bytes, in its room where it has one. */
      const counts = (taken: number): void => {
        if (room === undefined) outside += taken - bytes;
        else room.holds(taken);
        bytes = taken;
      };
      /** Counts the page, which was read, as `taken` bytes, in the budget where it makes a batch of what is outside. */
      const settles = (taken: number): void => {
        counts(taken);
        if (room !== undefined || outside < BATCH_MAX_BYTES) return;
        outside -= bytes;
        room = hostCore().answerBudget.hold(bytes);
      };
      const page = {
        answered: false,
        drop(): void {
          dropped = true;
          arrived();
          writer.drop();
          counts(0);
          pages.delete(page);
        },
      };
      pages.add(page);
      return {
        into: {
          take(batch, taken, newColumns) {
            if (dropped) return;
            writer.write(batch, newColumns);
            arrived();
            // A room is a whole page's until the page was read.
            if (room === undefined) outside += taken;
            bytes += taken;
          },
          room(stopped, coming) {
            if (dropped) return undefined;
            arrived();
            const forPage =
              room !== undefined || outside + coming < BATCH_MAX_BYTES
                ? undefined
                : hostCore()
                    .answerBudget.take(stopped)
                    .then((granted) => {
                      if (dropped) return granted.holds(0);
                      outside -= bytes;
                      room = granted;
                    });
            if (coming < BATCH_MAX_BYTES) return forPage;
            return (forPage ?? Promise.resolve())
              .then(() => hostCore().rowBudget.take(coming, stopped))
              .then((granted) => {
                giveBack = granted;
                if (dropped) arrived();
              });
          },
          ended: () => {
            arrived();
            settles(bytes);
          },
        },
        rows: () => ({
          get length() {
            return writer.length;
          },
          sizes: () => writer.sizes(),
          first(count, beside) {
            const held = writer.first(count, {
              drop: page.drop,
              alone: () => {
                if (!dropped) counts(held.bytes);
              },
              spare: (giveWay) => room?.spare(giveWay),
            });
            page.answered = true;
            settles(held.bytes + beside);
            return held;
          },
        }),
      };
    },
  };

  const dropAll = (): void => {
    for (const page of pages) page.drop();
  };
  return {
    rows,
    json(body) {
      sent = true;
      for (const page of pages) if (!page.answered) page.drop();
      return jsonAnswer(body, { signal, route, over: dropAll });
    },
    end() {
      if (!sent) dropAll();
    },
  };
}
