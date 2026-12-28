/**
 * The budget of the answers a host holds as text (src/lib/provider-host/core/answer-budget.ts): each large page takes
 * the room of a whole page while it is read, keeps what its answer holds of it, and gives the rest to the pages that
 * wait, in the order they came; what is in memory without having waited is counted all the same, and what an answer can
 * do without gives way where that makes room.
 *
 * The budget counts bytes and allocates none, so its cases use the real sizes. Every wait is ended by a signal the test
 * aborts itself or by room the test gives back; no timer is awaited.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { PAGE_MAX_BYTES } from "@libredb/provider-sdk/calls";
import {
  type AnswerBudget,
  type AnswerRoom,
  ANSWERS_MAX_BYTES,
  createAnswerBudget,
} from "@/lib/provider-host/core/answer-budget";

const PAGE = PAGE_MAX_BYTES;

/** A signal that never aborts. */
const open = (): AbortSignal => new AbortController().signal;

/** Whether `promise` has settled after the callbacks already queued ran. */
async function settled(promise: Promise<unknown>): Promise<boolean> {
  let done = false;
  const mark = () => {
    done = true;
  };
  promise.then(mark, mark);
  await new Promise((resolve) => setImmediate(resolve));
  return done;
}

describe("the answer budget", () => {
  test("a page takes the room of a whole page, and is counted as what it says it holds from then on", async () => {
    expect(ANSWERS_MAX_BYTES).toBe(3 * PAGE);
    const budget = createAnswerBudget(ANSWERS_MAX_BYTES);
    expect(budget.state()).toEqual({ bytes: 3 * PAGE, held: 0, waiting: 0 });

    const room = await budget.take(open());
    expect(budget.state().held).toBe(PAGE);
    room.holds(1_000);
    expect(budget.state().held).toBe(1_000);
    room.holds(5_000);
    expect(budget.state().held).toBe(5_000);
    room.holds(0);
    room.holds(0);
    expect(budget.state()).toEqual({ bytes: 3 * PAGE, held: 0, waiting: 0 });
  });

  test("pages that find no room for a whole page wait, and are served in arrival order as room is given back", async () => {
    const budget = createAnswerBudget(2 * PAGE);
    const [first, second] = [await budget.take(open()), await budget.take(open())];
    const granted: string[] = [];
    const third = budget.take(open()).then((room) => {
      granted.push("third");
      return room;
    });
    const fourth = budget.take(open()).then((room) => {
      granted.push("fourth");
      return room;
    });
    expect(await settled(third)).toBe(false);
    expect(budget.state()).toEqual({ bytes: 2 * PAGE, held: 2 * PAGE, waiting: 2 });

    // Half a page is no room for a page; the other answer's half beside it is.
    first.holds(PAGE / 2);
    expect(await settled(third)).toBe(false);
    second.holds(PAGE / 2);
    expect(await settled(third)).toBe(true);
    expect(granted).toEqual(["third"]);
    expect(budget.state()).toEqual({ bytes: 2 * PAGE, held: 2 * PAGE, waiting: 1 });

    (await third).holds(0);
    expect(await settled(fourth)).toBe(true);
    first.holds(0);
    second.holds(0);
    (await fourth).holds(0);
    expect(budget.state()).toEqual({ bytes: 2 * PAGE, held: 0, waiting: 0 });
  });

  test("room given back at once serves every page it is enough for", async () => {
    const budget = createAnswerBudget(2 * PAGE);
    const holding = [await budget.take(open()), await budget.take(open())];
    // What both hold leaves room for no page; one of them giving all back leaves it for one.
    for (const room of holding) room.holds(PAGE / 2 + 1);
    const waiting = [budget.take(open()), budget.take(open())];
    expect(budget.state().waiting).toBe(2);

    holding[0]?.holds(0);
    expect(budget.state().waiting).toBe(1);
    holding[1]?.holds(0);
    expect(budget.state()).toEqual({ bytes: 2 * PAGE, held: 2 * PAGE, waiting: 0 });
    for (const room of await Promise.all(waiting)) room.holds(0);
  });

  test("a wait its signal ends rejects with the signal's reason and leaves the line, and an aborted signal takes nothing", async () => {
    const budget = createAnswerBudget(PAGE);
    const holding = await budget.take(open());
    const controller = new AbortController();
    const reason = new Error(randomUUID());
    const leaving = budget.take(controller.signal).catch((error: unknown) => error);
    const staying = budget.take(open());

    controller.abort(reason);
    expect(await leaving).toBe(reason);
    expect(budget.state().waiting).toBe(1);
    holding.holds(0);
    (await staying).holds(0);

    expect(await budget.take(controller.signal).catch((error: unknown) => error)).toBe(reason);
    expect(budget.state()).toEqual({ bytes: PAGE, held: 0, waiting: 0 });
  });

  test("a signal that aborts once its page has its room takes nobody else out of the line", async () => {
    const budget = createAnswerBudget(PAGE);
    const holding = await budget.take(open());
    const controller = new AbortController();
    const served = budget.take(controller.signal);
    const behind = budget.take(open());
    holding.holds(0);
    const room = await served;

    controller.abort(new Error("late"));
    expect(budget.state().waiting).toBe(1);
    room.holds(0);
    expect(await settled(behind)).toBe(true);
  });

  test("what an answer holds already is counted at once, past the budget too, and the next page waits until it fits again", async () => {
    const budget = createAnswerBudget(2 * PAGE);
    const rooms = [budget.hold(PAGE), budget.hold(PAGE), budget.hold(PAGE - 1)];
    expect(budget.state()).toEqual({ bytes: 2 * PAGE, held: 3 * PAGE - 1, waiting: 0 });

    const waiting = budget.take(open());
    rooms[0]?.holds(0);
    expect(await settled(waiting)).toBe(false);
    rooms[1]?.holds(0);
    expect(await settled(waiting)).toBe(true);
    expect(budget.state()).toEqual({ bytes: 2 * PAGE, held: 2 * PAGE - 1, waiting: 0 });
  });
});

/** A room of `bytes` its answer can do without, which adds `name` to `gone` once it gives way. */
function spare(budget: AnswerBudget, bytes: number, name: string, gone: string[]): AnswerRoom {
  const room = budget.hold(bytes);
  room.spare(() => {
    gone.push(name);
    room.holds(0);
  });
  return room;
}

describe("what an answer can do without", () => {
  test("it gives way to a page that finds no room, the largest first, and no more of it than the page needs", async () => {
    const budget = createAnswerBudget(2 * PAGE);
    const gone: string[] = [];
    spare(budget, 1_000, "small", gone);
    spare(budget, PAGE / 2, "large", gone);
    spare(budget, 2_000, "middle", gone);
    const other = budget.hold(PAGE - 4_000);

    const page = budget.take(open());
    expect(await settled(page)).toBe(true);
    expect(gone).toEqual(["large"]);
    expect(budget.state()).toEqual({ bytes: 2 * PAGE, held: 2 * PAGE - 1_000, waiting: 0 });

    other.holds(PAGE);
    expect(gone).toEqual(["large", "middle", "small"]);
    expect(budget.state().held).toBe(2 * PAGE);
  });

  test("none of it gives way where that would not be enough for the page, until it is", async () => {
    const budget = createAnswerBudget(2 * PAGE);
    const gone: string[] = [];
    const reading = [await budget.take(open()), budget.hold(PAGE / 2)];
    spare(budget, PAGE / 4, "early", gone);
    const waiting = budget.take(open());
    expect(await settled(waiting)).toBe(false);
    expect(gone).toEqual([]);

    // The page being read keeps so much less that both together make the room.
    reading[0]?.holds(PAGE / 2 + 1);
    expect(await settled(waiting)).toBe(false);
    expect(gone).toEqual([]);
    reading[0]?.holds(PAGE / 2);
    expect(await settled(waiting)).toBe(true);
    expect(gone).toEqual(["early"]);

    // And one named while a page waits is asked at once, where it is enough.
    const next = budget.take(open());
    const more = await waiting;
    more.holds(PAGE / 2);
    expect(await settled(next)).toBe(false);
    more.spare(() => {
      gone.push("late");
      more.holds(0);
    });
    expect(await settled(next)).toBe(true);
    expect(gone).toEqual(["early", "late"]);
  });

  test("it gives way as soon as what is held passes the budget, and not once its answer needs it after all", () => {
    const budget = createAnswerBudget(2 * PAGE);
    const gone: string[] = [];
    const needed = spare(budget, PAGE, "needed", gone);
    spare(budget, PAGE / 2, "spare", gone);
    needed.spare(undefined);
    expect(gone).toEqual([]);

    const large = budget.hold(PAGE / 2 + 1);
    expect(gone).toEqual(["spare"]);
    // There is nothing left to give way, and what is in memory stays counted.
    large.holds(3 * PAGE);
    expect(gone).toEqual(["spare"]);
    expect(budget.state().held).toBe(4 * PAGE);
  });

  test("it gives way at once where what is held passes the budget already", () => {
    const budget = createAnswerBudget(2 * PAGE);
    const gone: string[] = [];
    budget.hold(2 * PAGE);
    spare(budget, 1_000, "late", gone);
    expect(gone).toEqual(["late"]);
    expect(budget.state().held).toBe(2 * PAGE);
  });

  test("a page its answer let go of is not asked to give way any more", () => {
    const budget = createAnswerBudget(2 * PAGE);
    const gone: string[] = [];
    spare(budget, PAGE, "sent", gone).holds(0);
    budget.hold(3 * PAGE);
    expect(gone).toEqual([]);
  });

  test("pages that wait hold nothing the others wait for: each script gives way to the next, and all go on", async () => {
    const budget = createAnswerBudget(3 * PAGE);
    const gone: string[] = [];
    for (const name of ["one", "two", "three"]) spare(budget, PAGE, name, gone);

    const pages = [budget.take(open()), budget.take(open()), budget.take(open())];

    expect(await settled(Promise.all(pages))).toBe(true);
    expect(gone).toEqual(["one", "two", "three"]);
    expect(budget.state()).toEqual({ bytes: 3 * PAGE, held: 3 * PAGE, waiting: 0 });
  });
});
