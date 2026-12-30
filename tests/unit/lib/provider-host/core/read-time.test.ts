/**
 * The time a result's rows are waited for (src/lib/provider-host/core/read-time.ts): how long each pull and the close
 * of a wrapped source took, and nothing of what passes between them. The clock is the test's own, and no timer is
 * awaited.
 */
import { afterEach, beforeEach, describe, expect, type Mock, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { type BatchLimit, encodedRowBytes, type ResultSource, type RowBatch } from "@libredb/provider-sdk/calls";
import { withReadTime } from "@/lib/provider-host/core/read-time";

const LIMIT: BatchLimit = { maxRows: 10, maxBytes: 1_000, measure: encodedRowBytes };

let now = 0;
let clock: Mock<typeof performance.now>;

beforeEach(() => {
  now = 1_000;
  clock = spyOn(performance, "now").mockImplementation(() => now);
});

afterEach(() => clock.mockRestore());

/** A source whose pulls take `pulls` milliseconds in turn and whose close takes 5; an `Error` is thrown by its pull. */
function taking(pulls: readonly (number | Error)[], stated: Partial<ResultSource> = {}) {
  const answers = pulls.map((): RowBatch => ({ rows: [[randomUUID()]], done: false }));
  const end = { rowCount: pulls.length };
  let pull = 0;
  const source: ResultSource = {
    columns: [{ name: "v" }],
    ...stated,
    next: async () => {
      const took = pulls[pull];
      if (took instanceof Error) throw took;
      now += took as number;
      pull += 1;
      return answers[pull - 1] as RowBatch;
    },
    close: async () => {
      now += 5;
      return end;
    },
  };
  return { source, answers, end };
}

describe("withReadTime", () => {
  test("hands on what each pull and the close took and answered, and not what passed between them", async () => {
    const { source, answers, end } = taking([30, 200]);
    const told: number[] = [];
    const timed = withReadTime(source, (ms) => told.push(ms));

    expect(await timed.next(LIMIT)).toBe(answers[0] as RowBatch);
    now += 10_000;
    expect(await timed.next(LIMIT)).toBe(answers[1] as RowBatch);
    now += 10_000;
    expect(await timed.close()).toBe(end);
    expect(told).toEqual([30, 200, 5]);
  });

  test("a pull that failed throws the source's error and is not told", async () => {
    const error = new Error(randomUUID());
    const told: number[] = [];

    await expect(withReadTime(taking([error]).source, (ms) => told.push(ms)).next(LIMIT)).rejects.toBe(error);
    expect(told).toEqual([]);
  });

  test("the columns, the row count and the sparse rows are the source's own", () => {
    const stated = { rowCount: 7, sparseRows: true } as const;
    const { source } = taking([], stated);

    expect(withReadTime(source, () => {})).toMatchObject({ columns: source.columns, ...stated });
    const plain = withReadTime(taking([]).source, () => {});
    expect([Object.hasOwn(plain, "rowCount"), Object.hasOwn(plain, "sparseRows")]).toEqual([false, false]);
  });
});
