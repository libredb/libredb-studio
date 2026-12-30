/**
 * The host's description budget (src/lib/provider-host/core/description-budget.ts): how many objects are described at
 * once, whoever asks, each read waiting in arrival order for room for as many as it describes, and the room given back
 * exactly once.
 *
 * Every wait here is ended by a signal the test aborts itself or by a release the test makes; no timer is awaited.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { INVENTORY_LIMIT } from "@/lib/db/inventory-bounds";
import { createDescriptionBudget, objectsAtOnce } from "@/lib/provider-host/core/description-budget";

const MEBIBYTE = 1_048_576;

/** Lets every callback already queued run: one turn of the event loop, never a timer an assertion waits on. */
const turn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/** A signal that never aborts. */
const open = (): AbortSignal => new AbortController().signal;

/** Reads of `budget` by name, and the names of those that were given room, in the order they were. */
function readsOf(budget: ReturnType<typeof createDescriptionBudget>) {
  const given: string[] = [];
  const read = async (name: string, objects: number, signal = open()) => {
    const room = await budget.take(objects, signal);
    given.push(name);
    return room;
  };
  return { given, read };
}

describe("the description budget", () => {
  test("folders that fit together have room at once, and one that does not waits until enough was given back", async () => {
    const budget = createDescriptionBudget(10_000);
    const { given, read } = readsOf(budget);
    const first = await read("first", 6_000);
    const second = await read("second", 4_000);
    expect(budget.state().large).toEqual({ objects: 10_000, described: 10_000, waiting: 0 });

    const third = read("third", 7_000);
    await turn();
    expect(budget.state().large).toEqual({ objects: 10_000, described: 10_000, waiting: 1 });
    second.release();
    await turn();
    expect(given).toEqual(["first", "second"]);
    first.release();
    (await third).release();
    expect(given).toEqual(["first", "second", "third"]);
    expect(budget.state().large).toEqual({ objects: 10_000, described: 0, waiting: 0 });
  });

  test("room is given in arrival order, so a folder is never kept waiting by one that came after it", async () => {
    const budget = createDescriptionBudget(10_000);
    const { given, read } = readsOf(budget);
    const first = await read("first", 6_000);
    const whole = read("whole", 10_000);
    const later = [read("later 1", 1_000), read("later 2", 1_000)];
    await turn();
    // Either would fit beside the first, and waits behind the one that needs the whole room.
    expect(given).toEqual(["first"]);

    first.release();
    (await whole).release();
    await Promise.all(later);
    expect(given).toEqual(["first", "whole", "later 1", "later 2"]);
    expect(budget.state().large).toEqual({ objects: 10_000, described: 2_000, waiting: 0 });
  });

  test("a folder larger than the whole room has it once nothing else does", async () => {
    const budget = createDescriptionBudget(10_000);
    const { given, read } = readsOf(budget);
    const first = await read("first", 501);
    const larger = read("larger", 25_000);
    await turn();
    expect(given).toEqual(["first"]);

    first.release();
    const room = await larger;
    expect(budget.state().large).toEqual({ objects: 10_000, described: 25_000, waiting: 0 });
    const next = read("next", 501);
    await turn();
    expect(given).toEqual(["first", "larger"]);
    room.release();
    await next;
  });

  test("small folders have room of their own, so none waits for a large one, nor a large one for them", async () => {
    const budget = createDescriptionBudget(10_000);
    const { given, read } = readsOf(budget);
    const whole = await read("whole", 10_000);
    const next = read("next", 10_000);
    const small = await Promise.all([1, 2, 3, 4].map((at) => read(`small ${at}`, 500)));
    expect(given).toEqual(["whole", "small 1", "small 2", "small 3", "small 4"]);
    const fifth = read("small 5", 1);
    await turn();
    expect(budget.state()).toEqual({
      small: { objects: 2_000, described: 2_000, waiting: 1 },
      large: { objects: 10_000, described: 10_000, waiting: 1 },
    });

    whole.release();
    await next;
    small[0]?.release();
    await fifth;
    expect(budget.state()).toEqual({
      small: { objects: 2_000, described: 1_501, waiting: 0 },
      large: { objects: 10_000, described: 10_000, waiting: 0 },
    });
  });

  test("a read whose signal ends leaves the line, and those behind it no longer wait for its size", async () => {
    const budget = createDescriptionBudget(10_000);
    const { given, read } = readsOf(budget);
    await read("first", 6_000);
    const controller = new AbortController();
    const reason = new Error(randomUUID());
    const leaving = read("leaving", 9_000, controller.signal).catch((error: unknown) => error);
    const behind = read("behind", 4_000);
    await turn();
    expect(given).toEqual(["first"]);

    controller.abort(reason);
    expect(await leaving).toBe(reason);
    await behind;
    expect(given).toEqual(["first", "behind"]);
    expect(budget.state().large).toEqual({ objects: 10_000, described: 10_000, waiting: 0 });

    // One that had left before it asked takes no room, whether or not there is any.
    expect(await read("gone", 501, controller.signal).catch((error: unknown) => error)).toBe(reason);
    expect(budget.state().large).toEqual({ objects: 10_000, described: 10_000, waiting: 0 });
  });

  test("room is given back exactly once", async () => {
    const room = await createDescriptionBudget(10_000).take(10, open());
    room.release();
    expect(() => room.release()).toThrow(
      "The room for a description was released twice, a defect of the host: each read releases its room exactly once.",
    );
  });
});

describe("objectsAtOnce", () => {
  test("is one whole inventory at the least, and more of them where the heap has room for more", () => {
    // What V8 reports of a heap of 384 MiB, then of 640, the Helm chart's, 1,280 and 4,096 MiB.
    expect([408, 664, 1_304, 4_288].map((limit) => objectsAtOnce(limit * MEBIBYTE))).toEqual([
      5_000, 10_000, 25_000, 105_000,
    ]);
    // Bun reports the heap it has, which is no limit. The core imports nothing of Studio's, so the bound stands here.
    expect(objectsAtOnce(174 * MEBIBYTE)).toBe(INVENTORY_LIMIT);
  });
});
