/**
 * A statement read to its end (src/lib/provider-host/core/whole-read.ts): the source a caller asked to read whole
 * pulls every row its page left before it is closed, and drops them, so the statement runs to its end whatever its page
 * took and whatever its package does at a close.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  BATCH_MAX_BYTES,
  type BatchLimit,
  type CallContext,
  CallRefusalError,
  envReader,
  pumpPage,
  type ResultSource,
  type RowBatch,
  rowsSource,
  sparseRowsSource,
} from "@libredb/provider-sdk/calls";
import { ValueCodecError } from "@libredb/provider-sdk/values";
import { withTurns } from "@/lib/provider-host/core/turns";
import { withWholeRead } from "@/lib/provider-host/core/whole-read";

const LIMITS = { maxRows: 3, maxBytes: 1_000_000, batchMaxBytes: BATCH_MAX_BYTES } as const;

function contextOf(controller = new AbortController()): CallContext {
  return { deadline: Date.now() + 3_600_000, signal: controller.signal, env: envReader([], () => undefined) };
}

/**
 * A source that answers `answers` in turn, one per pull, and records what each pull asked for and every close: an
 * `Error` among them is thrown by its pull, a function is called with the number of the pull.
 */
function scripted(answers: readonly unknown[], close: ResultSource["close"] = async () => {}) {
  const seen = { limits: [] as BatchLimit[], closes: 0, pullsAtClose: -1 };
  const source: ResultSource = {
    columns: [{ name: "v" }],
    next: async (limit) => {
      const answer = answers[seen.limits.length];
      seen.limits.push(limit);
      if (answer instanceof Error) throw answer;
      return (typeof answer === "function" ? answer() : answer) as RowBatch;
    },
    close: () => {
      seen.closes += 1;
      seen.pullsAtClose = seen.limits.length;
      return close();
    },
  };
  return { source, seen };
}

/** The count a case does not read. */
const uncounted = (): void => {};

/** What `run` threw; a run that answered fails the case. */
async function thrownBy(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return error;
  }
  throw new Error("The run was expected to throw, and it answered.");
}

describe("withWholeRead", () => {
  test("the rows a page left are pulled to the last one and dropped, and only then is the source closed", async () => {
    const rows = Array.from({ length: 1_203 }, (_, index) => [index]);
    const inner = rowsSource([{ name: "v" }], rows, rows.length);
    const pulls: { asked: number; answered: number; done: boolean }[] = [];
    let pullsAtClose = -1;
    const source: ResultSource = {
      columns: inner.columns,
      next: async (limit) => {
        const batch = await inner.next(limit);
        pulls.push({ asked: limit.maxRows, answered: batch.rows.length, done: batch.done });
        return batch;
      },
      close: () => {
        pullsAtClose = pulls.length;
        return inner.close();
      },
    };

    const page = await pumpPage(withWholeRead(source, uncounted), LIMITS, contextOf());

    expect(page).toMatchObject({ rows: [[0], [1], [2]], end: "row-limit" });
    expect(pulls).toEqual([
      { asked: 3, answered: 3, done: false },
      { asked: 500, answered: 500, done: false },
      { asked: 500, answered: 500, done: false },
      { asked: 500, answered: 200, done: true },
    ]);
    expect(pullsAtClose).toBe(4);
  });

  test("a pull of the rest sizes its rows as the pump does, so a source that fills its batches by size keeps to a batch's bytes", async () => {
    const inner = rowsSource(
      [{ name: "v" }],
      Array.from({ length: 41 }, () => ["x".repeat(100_000)]),
    );
    const batches: number[] = [];
    const source: ResultSource = {
      columns: inner.columns,
      next: async (limit) => {
        const batch = await inner.next(limit);
        batches.push(batch.rows.length);
        return batch;
      },
      close: () => inner.close(),
    };

    await pumpPage(withWholeRead(source, uncounted), { ...LIMITS, maxRows: 1 }, contextOf());

    // Ten rows of 100,000 characters are a batch, an eleventh would pass 1 MiB.
    expect(batches).toEqual([1, 10, 10, 10, 10]);
  });

  test("a member a sparse row of the rest lacks is sized as null, and any other absent cell is refused as the pump refuses it", async () => {
    const more = [
      { rows: [[1]], done: false },
      { rows: [[2]], done: true },
    ];
    const plain = scripted(more);
    await pumpPage(withWholeRead(plain.source, uncounted), { ...LIMITS, maxRows: 1 }, contextOf());
    const sparse = scripted(more);
    const source = { ...sparse.source, sparseRows: true as const };
    await pumpPage(withWholeRead(source, uncounted), { ...LIMITS, maxRows: 1 }, contextOf());

    const [ofPlain, ofSparse] = [plain, sparse].map(({ seen }) => seen.limits[1] as BatchLimit);
    expect([ofPlain.measure([null]), ofSparse.measure([undefined])]).toEqual(["[null]".length, "[null]".length]);
    expect(() => ofPlain.measure([undefined])).toThrow(ValueCodecError);
    expect([ofPlain.maxBytes, Object.isFrozen(ofPlain)]).toEqual([BATCH_MAX_BYTES, true]);
  });

  test("every row the source answered is counted, the page's, the rest's and the one a page cut by its bytes went without", async () => {
    const rows = Array.from({ length: 1_203 }, (_, index) => [index]);
    let read = 0;
    const count = (length: number): void => {
      read += length;
    };

    await pumpPage(withWholeRead(rowsSource([{ name: "v" }], rows), count), LIMITS, contextOf());
    expect(read).toBe(1_203);

    read = 0;
    const wide = rowsSource(
      [{ name: "v" }],
      Array.from({ length: 5 }, () => ["x".repeat(400_000)]),
    );
    const page = await pumpPage(withWholeRead(wide, count), LIMITS, contextOf());
    expect([page.rows.length, page.end, read]).toEqual([2, "byte-limit", 5]);
  });

  test("what the source says as it closes is the wrapped source's answer, after a rest as after none", async () => {
    const end = { rowCount: 2, warnings: [{ message: randomUUID() }] };
    for (const answers of [
      [{ rows: [[1]], done: true }],
      [
        { rows: [[1]], done: false },
        { rows: [[2]], done: true },
      ],
    ]) {
      const { source, seen } = scripted(answers, async () => end);
      // oxlint-disable-next-line no-await-in-loop -- one source at a time.
      const page = await pumpPage(withWholeRead(source, uncounted), { ...LIMITS, maxRows: 1 }, contextOf());
      expect(page.sourceEnd).toEqual(end);
      expect(seen.pullsAtClose).toBe(answers.length);
    }
  });

  test("a source its page read to the end is closed at once", async () => {
    const { source, seen } = scripted([{ rows: [[1]], done: true }]);

    expect(await pumpPage(withWholeRead(source, uncounted), LIMITS, contextOf())).toMatchObject({
      rows: [[1]],
      end: "done",
    });
    expect(seen).toMatchObject({ closes: 1, pullsAtClose: 1 });
  });

  test("a source whose pull failed, or answered no batch, is closed at once, and the page's failure is the one told", async () => {
    const failure = new Error(randomUUID());
    const failed = scripted([failure]);
    expect(await thrownBy(() => pumpPage(withWholeRead(failed.source, uncounted), LIMITS, contextOf()))).toBe(failure);
    expect(failed.seen).toMatchObject({ closes: 1, pullsAtClose: 1 });

    const second = scripted([{ rows: [[1]], done: false }, failure]);
    expect(await thrownBy(() => pumpPage(withWholeRead(second.source, uncounted), LIMITS, contextOf()))).toBe(failure);
    expect(second.seen).toMatchObject({ closes: 1, pullsAtClose: 2 });

    for (const answer of [undefined, null, 1]) {
      const malformed = scripted([answer]);
      // oxlint-disable-next-line no-await-in-loop -- one source at a time.
      const refused = await thrownBy(() => pumpPage(withWholeRead(malformed.source, uncounted), LIMITS, contextOf()));
      expect(refused).toBeInstanceOf(CallRefusalError);
      expect((refused as CallRefusalError).refusals).toEqual([{ rule: "batch-malformed", pointer: "" }]);
      expect(malformed.seen).toMatchObject({ closes: 1, pullsAtClose: 1 });
    }
  });

  test("a statement that fails past its page fails, by reference, its source closed once", async () => {
    const failure = new Error(randomUUID());
    const { source, seen } = scripted([{ rows: [[1]], done: false }, { rows: [[2]], done: false }, failure]);

    expect(
      await thrownBy(() => pumpPage(withWholeRead(source, uncounted), { ...LIMITS, maxRows: 1 }, contextOf())),
    ).toBe(failure);
    expect(seen).toMatchObject({ closes: 1, pullsAtClose: 3 });
  });

  test("a rest that failed and a close that fails after it are both told, the rest's first", async () => {
    const failure = new Error(randomUUID());
    const closeFailure = new Error(randomUUID());
    const { source } = scripted([{ rows: [[1]], done: false }, failure], () => Promise.reject(closeFailure));

    const thrown = await thrownBy(() =>
      pumpPage(withWholeRead(source, uncounted), { ...LIMITS, maxRows: 1 }, contextOf()),
    );
    expect(thrown).toBeInstanceOf(AggregateError);
    expect((thrown as AggregateError).errors).toEqual([failure, closeFailure]);
    expect((thrown as AggregateError).cause).toBe(closeFailure);

    // A close that fails after a rest read well is thrown as it is.
    const readWell = scripted(
      [
        { rows: [[1]], done: false },
        { rows: [], done: true },
      ],
      () => Promise.reject(closeFailure),
    );
    expect(
      await thrownBy(() => pumpPage(withWholeRead(readWell.source, uncounted), { ...LIMITS, maxRows: 1 }, contextOf())),
    ).toBe(closeFailure);
  });

  test("a batch of the rest that is none, or that is empty and not the last, is refused by name and ends the read", async () => {
    const malformed = { rule: "batch-malformed", pointer: "" } as const;
    for (const [answer, refusal] of [
      [undefined, malformed],
      [{ rows: [[2]] }, malformed],
      [{ rows: 1, done: false }, malformed],
      [{ done: true }, malformed],
      [
        { rows: [], done: false },
        { rule: "batch-empty-not-done", pointer: "" },
      ],
    ] as const) {
      const { source, seen } = scripted([{ rows: [[1]], done: false }, answer]);
      // oxlint-disable-next-line no-await-in-loop -- one source at a time.
      const refused = await thrownBy(() =>
        pumpPage(withWholeRead(source, uncounted), { ...LIMITS, maxRows: 1 }, contextOf()),
      );
      expect(refused).toBeInstanceOf(CallRefusalError);
      expect((refused as CallRefusalError).refusals).toEqual([refusal]);
      expect(seen).toMatchObject({ closes: 1, pullsAtClose: 2 });
    }
  });

  test("a call that ends while its rest is read pulls no more of it", async () => {
    const controller = new AbortController();
    const reason = new Error(randomUUID());
    const more = { rows: [[1]], done: false };
    const { source, seen } = scripted([
      more,
      more,
      () => {
        controller.abort(reason);
        return more;
      },
      more,
    ]);
    const ctx = contextOf(controller);

    const refused = await thrownBy(() =>
      pumpPage(withWholeRead(withTurns(source, ctx), uncounted), { ...LIMITS, maxRows: 1 }, ctx),
    );
    expect(refused).toBeInstanceOf(CallRefusalError);
    expect((refused as CallRefusalError).refusals).toEqual([{ rule: "call-signal-aborted", pointer: "/signal" }]);
    expect((refused as CallRefusalError).cause).toBe(reason);
    expect(seen).toMatchObject({ closes: 1, pullsAtClose: 3 });
  });

  test("the columns, the stated count and the word that rows are sparse are the source's own", () => {
    const counted = rowsSource([{ name: "v" }], [[1]], 1);
    const sparse = sparseRowsSource([{ name: "v" }], [[undefined]]);

    expect(withWholeRead(counted, uncounted)).toMatchObject({ columns: counted.columns, rowCount: 1 });
    expect(Object.hasOwn(withWholeRead(counted, uncounted), "sparseRows")).toBe(false);
    expect(Object.getOwnPropertyDescriptor(withWholeRead(sparse, uncounted), "sparseRows")?.value).toBe(true);
    expect(Object.hasOwn(withWholeRead(sparse, uncounted), "rowCount")).toBe(false);
    expect(Object.isFrozen(withWholeRead(counted, uncounted))).toBe(true);
  });
});
