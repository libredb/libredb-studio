/**
 * A JSON list held as deflated text until its answer is sent (src/lib/api/held-list.ts): its JSON is that of the items
 * it was given, it holds a small part of their size, and it lets other requests run while it writes them.
 */
import { describe, expect, test } from "bun:test";
import { HeldList } from "@/lib/api/held-list";
import { jsonAnswer } from "@/lib/api/json-answer";

/** Items as a description has them, `each` of about 100 bytes in every one. */
const items = (count: number, each = 10) =>
  Array.from({ length: count }, (_, index) => ({
    path: ["public", `customer_order_${index}`],
    columns: Array.from({ length: each }, (_unused, at) => ({
      name: `warehouse_region_${at}`,
      type: "character varying",
      declaredType: "character varying(255)",
      nullable: at % 3 !== 0,
    })),
  }));

/** The JSON of `list`, as an answer has it. */
const textOf = (list: HeldList) => jsonAnswer(list, { signal: new AbortController().signal, route: "api/test" }).text();

async function held(...batches: readonly (readonly unknown[])[]): Promise<HeldList> {
  const list = new HeldList();
  for (const batch of batches) {
    // oxlint-disable-next-line no-await-in-loop -- a list takes one batch after the other.
    await list.add(batch);
  }
  return list;
}

describe("HeldList", () => {
  test("its JSON is that of every item it was given, in order", async () => {
    expect(await textOf(await held())).toBe("[]");
    expect(await textOf(await held([], []))).toBe("[]");
    expect(await textOf(await held([1], [], [null, "ğ \u{1F600}"]))).toBe('[1,null,"ğ \u{1F600}"]');

    const batches = [items(1), items(3_000), items(2, 2_000), items(40)];
    const list = await held(...batches);
    expect(JSON.parse(await textOf(list))).toEqual(batches.flat());
    // The same text again: sending it takes nothing away.
    expect(await textOf(list)).toBe(JSON.stringify(batches.flat()));
  });

  test("it holds a small part of what its JSON takes", async () => {
    const list = await held(items(5_000, 20));
    const size = Buffer.byteLength(await textOf(list));
    expect(size).toBeGreaterThan(9_000_000);
    expect(list.heldBytes).toBeLessThan(size / 8);
  });

  test("it lets the event loop turn while it writes a large batch", async () => {
    let turns = 0;
    let writing = true;
    const count = (): void => {
      turns += 1;
      if (writing) setImmediate(count);
    };
    setImmediate(count);
    await held(items(5_000, 20));
    writing = false;
    // About ten mebibytes of text, and a turn for every one of them.
    expect(turns).toBeGreaterThanOrEqual(8);
  });
});
