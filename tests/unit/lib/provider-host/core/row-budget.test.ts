/**
 * The budget of the large rows on their way into an answer (src/lib/provider-host/core/row-budget.ts): the rows a
 * package said the size of share the room of one page until each was written, so one of a page's size comes alone and
 * several of a few megabytes at the same time, in the order they came.
 *
 * The budget counts bytes and allocates none, so its cases use the real sizes. Every wait is ended by a signal the test
 * aborts itself or by room the test gives back; no timer is awaited.
 */
import { describe, expect, test } from "bun:test";
import { PAGE_MAX_BYTES } from "@libredb/provider-sdk/calls";
import { createRowBudget } from "@/lib/provider-host/core/row-budget";

const PAGE = PAGE_MAX_BYTES;

/** A signal that never aborts. */
const open = (): AbortSignal => new AbortController().signal;

/** Lets every callback already queued run. */
const turn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

describe("the row budget", () => {
  test("rows that fit beside each other come at the same time, and the one that does not waits for them", async () => {
    const budget = createRowBudget();
    expect(budget.state()).toEqual({ bytes: PAGE, held: 0, waiting: 0 });
    const quarter = PAGE / 4;
    const first = await budget.take(quarter, open());
    const second = await budget.take(quarter, open());
    const granted: string[] = [];
    const waits = (name: string, bytes: number) =>
      budget.take(bytes, open()).then((giveBack) => {
        granted.push(name);
        return giveBack;
      });
    const third = waits("third", 3 * quarter);
    // It would fit, and is not let past the one that came before it.
    const fourth = waits("fourth", quarter);
    await turn();
    expect(granted).toEqual([]);
    expect(budget.state()).toEqual({ bytes: PAGE, held: 2 * quarter, waiting: 2 });

    first();
    await turn();
    expect(granted).toEqual(["third"]);
    expect(budget.state()).toEqual({ bytes: PAGE, held: PAGE, waiting: 1 });

    second();
    (await third)();
    (await fourth)();
    expect(granted).toEqual(["third", "fourth"]);
    expect(budget.state()).toEqual({ bytes: PAGE, held: 0, waiting: 0 });
  });

  test("a row of more than a page takes all of it, alone, and gives back what it took once, however often it says so", async () => {
    const budget = createRowBudget();
    const large = await budget.take(2 * PAGE, open());
    expect(budget.state().held).toBe(PAGE);
    const next = budget.take(1, open());
    await turn();
    expect(budget.state()).toEqual({ bytes: PAGE, held: PAGE, waiting: 1 });

    large();
    large();
    await next;
    large();
    expect(budget.state()).toEqual({ bytes: PAGE, held: 1, waiting: 0 });
  });

  test("a row whose call ends while it waits leaves with that call's reason, and lets the ones behind it come", async () => {
    const budget = createRowBudget();
    const giveBack = await budget.take(PAGE / 2, open());
    const call = new AbortController();
    const large = budget.take(PAGE, call.signal);
    const small = budget.take(PAGE / 2, open());
    await turn();
    expect(budget.state().waiting).toBe(2);

    const reason = new Error("The call's deadline has passed.");
    call.abort(reason);
    expect(await large.catch((error: unknown) => error)).toBe(reason);
    await small;
    expect(budget.state()).toEqual({ bytes: PAGE, held: PAGE, waiting: 0 });
    expect(await budget.take(1, call.signal).catch((error: unknown) => error)).toBe(reason);
    giveBack();
    expect(budget.state()).toEqual({ bytes: PAGE, held: PAGE / 2, waiting: 0 });
  });
});
