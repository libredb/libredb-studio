/**
 * The answer a route sends the rows of a database in (src/lib/api/row-answer.ts): the JSON the same answer has with its
 * rows as records, sent a piece at a time, its large pages inside the host's budget of the answers held as text, and
 * every row let go of once nobody takes it any more.
 */
import { afterEach, beforeEach, describe, expect, jest, spyOn, test } from "bun:test";
import { BATCH_MAX_BYTES, encodedRowBytes, PAGE_MAX_BYTES, type ResultSource } from "@libredb/provider-sdk/calls";
import type { HeldRows } from "@/lib/api/held-rows";
import { STALLED_ANSWER_MS } from "@/lib/api/json-answer";
import { packageRows } from "@/lib/api/package-rows";
import type { PageReading } from "@/lib/api/page-rows";
import { type RowAnswer, rowAnswer } from "@/lib/api/row-answer";
import { logger } from "@/lib/logger";
import type { PageRecord } from "@/lib/provider-host/core/console";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, hostCore, installHostCore } from "@/lib/provider-host/instance";

const PIECE_BYTES = 65_536;
const NAMES = ["id", "text"];
const SOURCE = { columns: NAMES.map((name) => ({ name })) } as unknown as ResultSource;

type Row = readonly unknown[];

/** `count` rows whose texts are `length` characters, from the id `from`. */
const rowsOf = (count: number, length: number, from = 0): Row[] =>
  Array.from({ length: count }, (_, index) => [from + index, "x".repeat(length)]);

/** What `rows` take of a page as the pump counts them. */
const bytesOf = (rows: readonly Row[]) => rows.reduce((sum, row) => sum + encodedRowBytes(row), 0);

/** A request that nobody left. */
const staying = () => new AbortController().signal;

/** Reads `rows` into `reading` as the host's pump does, `batch` at a time, each batch once there is room for it. */
async function read(reading: PageReading<HeldRows>, rows: readonly Row[], { batch = 100, signal = staying() } = {}) {
  const taker = reading.into as NonNullable<typeof reading.into>;
  for (let at = 0; at < rows.length; at += batch) {
    // oxlint-disable-next-line no-await-in-loop -- a page's batches follow one another.
    await taker.room(signal, 0);
    const taken = rows.slice(at, at + batch);
    taker.take(taken, bytesOf(taken), []);
  }
}

/** The rows `answer` holds of `rows`, read whole, with `beside` bytes of something else. */
async function held(answer: RowAnswer, rows: readonly Row[], { beside = 0, batch = 100 } = {}): Promise<HeldRows> {
  const reading = answer.rows.reading(SOURCE, Infinity);
  await read(reading, rows, { batch });
  reading.into?.ended?.();
  return reading.rows({} as PageRecord).first(rows.length, beside);
}

const budget = () => hostCore().answerBudget.state();
/** What the large rows on their way take. */
const onTheirWay = () => hostCore().rowBudget.state();
/** Lets every callback already queued run. */
const turn = () => new Promise((resolve) => setImmediate(resolve));
const failure = (run: () => Promise<unknown>) =>
  run().then(
    () => undefined,
    (error: unknown) => error,
  );
const readerOf = (response: Response) => (response.body as ReadableStream<Uint8Array>).getReader();

/** What reads a broken off answer gets: an abort, for which the server that sends it logs no failure of its own. */
const BROKEN_OFF = { name: "AbortError", message: "The answer broke off before its end." };

/** A page the pump counts as more than a batch. */
const LARGE = rowsOf(3_000, 1_000);
/** A page it counts as less than half of one. */
const SMALL = rowsOf(100, 4_000);

describe("rowAnswer", () => {
  beforeEach(() => {
    forgetHostCore();
    installHostCore(createHostCore(), "server");
  });
  afterEach(forgetHostCore);

  test("its response is the JSON of the same body with its rows as records", async () => {
    const answer = rowAnswer(staying(), "api/test");
    const rows = [...SMALL, [-1, 'ğ "quoted" \u{1F600}'], [-2, null]];
    const page = await held(answer, rows);
    const none = await held(answer, []);
    const bodyWith = (whole: unknown, empty: unknown) => ({
      rows: whole,
      fields: NAMES,
      rowCount: 102,
      pagination: { limit: 500, offset: 0, hasMore: false },
      columnTypes: { id: "int4" },
      left: undefined,
      nothing: null,
      multiStatement: true,
      statements: [
        { index: 0, sql: 'SELECT "a"', rows: empty, warnings: [{ message: "ş" }] },
        { index: 1, rows: whole, error: undefined },
      ],
      jsonTexts: [{ row: 0, column: "id", text: "9007199254740993" }],
    });

    const response = answer.json(bodyWith(page, none));

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/json");
    expect(await response.text()).toBe(JSON.stringify(bodyWith(packageRows(NAMES, rows), [])));
  });

  test("a small answer is one piece, and a large one pieces that each wait for their reader", async () => {
    const small = rowAnswer(staying(), "api/test");
    const reader = readerOf(small.json({ rows: await held(small, rowsOf(3, 10)), fields: NAMES }));
    expect((await reader.read()).value?.length).toBeLessThan(200);
    expect((await reader.read()).done).toBe(true);

    const large = rowAnswer(staying(), "api/test");
    const pieces = await Array.fromAsync(large.json({ rows: await held(large, LARGE), fields: NAMES }).body!);
    expect(pieces.length).toBeGreaterThan(40);
    expect(Math.max(...pieces.map(({ length }) => length))).toBeLessThan(3 * PIECE_BYTES);
    expect(JSON.parse(Buffer.concat(pieces).toString()).rows).toEqual(packageRows(NAMES, LARGE));
  });

  test("a page takes a page's room before the pull that finds it full, keeps what it holds once it was read and gives it back once sent", async () => {
    const answer = rowAnswer(staying(), "api/test");
    const reading = answer.rows.reading(SOURCE, 2_000);
    const full = LARGE.slice(0, Math.ceil(BATCH_MAX_BYTES / encodedRowBytes(LARGE[0] as Row)) + 3);
    await read(reading, full, { batch: full.length });
    expect(budget()).toMatchObject({ held: 0, waiting: 0 });

    await read(reading, LARGE.slice(full.length));
    expect(budget().held).toBe(PAGE_MAX_BYTES);

    // Its statement may run on for long behind it.
    reading.into?.ended?.();
    expect(budget().held).toBe(bytesOf(LARGE));
    const page = reading.rows({} as PageRecord);
    expect(page.length).toBe(LARGE.length);
    expect([...page.sizes()].length).toBe(2_000);
    const rows = page.first(1_500, 700);
    expect(rows.length).toBe(1_500);
    expect(budget().held).toBe(rows.bytes + 700);

    const reader = readerOf(answer.json({ rows }));
    answer.end();
    let last = await reader.read();
    while (!last.done) {
      expect(budget().held).toBe(rows.bytes + 700);
      // oxlint-disable-next-line no-await-in-loop -- its pieces follow one another.
      last = await reader.read();
    }
    expect(budget().held).toBe(0);
  });

  test("a page takes a page's room before the pull that brings a row said to fill a batch, whatever it holds", async () => {
    const answer = rowAnswer(staying(), "api/test");
    const reading = answer.rows.reading(SOURCE, Infinity);
    const taker = reading.into as NonNullable<typeof reading.into>;
    taker.take(SMALL, bytesOf(SMALL), []);
    expect(taker.room(staying(), BATCH_MAX_BYTES - bytesOf(SMALL) - 1)).toBeUndefined();
    expect(budget().held).toBe(0);

    await taker.room(staying(), BATCH_MAX_BYTES - bytesOf(SMALL));
    expect(budget().held).toBe(PAGE_MAX_BYTES);
    answer.end();
    expect(budget().held).toBe(0);
  });

  test("a large row has room of its own from before the pull that brings it until it was written, or does not come", async () => {
    const answer = rowAnswer(staying(), "api/test");
    const reading = answer.rows.reading(SOURCE, Infinity);
    const taker = reading.into as NonNullable<typeof reading.into>;
    const large = 5 * BATCH_MAX_BYTES;

    await taker.room(staying(), large);
    expect([budget().held, onTheirWay().held]).toEqual([PAGE_MAX_BYTES, large]);
    const row = [1, "x".repeat(large)];
    taker.take([row], encodedRowBytes(row), []);
    expect([budget().held, onTheirWay().held]).toEqual([PAGE_MAX_BYTES, 0]);
    // A page that has its room waits for nothing before rows that are no large ones.
    expect(taker.room(staying(), BATCH_MAX_BYTES - 1)).toBeUndefined();

    // One that did not come gives its room back before its page asks for more, at the page's end and with its answer.
    await taker.room(staying(), large);
    await taker.room(staying(), BATCH_MAX_BYTES);
    expect(onTheirWay().held).toBe(BATCH_MAX_BYTES);
    expect(taker.room(staying(), 0)).toBeUndefined();
    expect(onTheirWay().held).toBe(0);
    await taker.room(staying(), large);
    taker.ended?.();
    expect(onTheirWay().held).toBe(0);
    const left = answer.rows.reading(SOURCE, Infinity).into;
    await left?.room(staying(), 2 * PAGE_MAX_BYTES);
    expect(onTheirWay().held).toBe(PAGE_MAX_BYTES);
    answer.end();
    expect([budget().held, onTheirWay().held]).toEqual([0, 0]);
  });

  test("large rows of several answers come one after another where they fill a page, and at the same time where they do not", async () => {
    const answers = [1, 2, 3].map(() => rowAnswer(staying(), "api/test"));
    const takers = answers.map((answer) => {
      const { into } = answer.rows.reading(SOURCE, Infinity);
      return into as NonNullable<typeof into>;
    });
    const came: number[] = [];
    const ask = (bytes: number) =>
      takers.map((taker, index) => taker.room(staying(), bytes)?.then(() => came.push(index)));

    const whole = ask(PAGE_MAX_BYTES - 100);
    await turn();
    // Each page has its own room, and one row is on its way.
    expect([came, budget().held, onTheirWay().waiting]).toEqual([[0], 3 * PAGE_MAX_BYTES, 2]);
    takers[0]?.take([[1, "x"]], 1_000, []);
    await turn();
    expect(came).toEqual([0, 1]);
    // A row whose run failed or was left is on its way no more.
    takers[1]?.ended?.();
    await Promise.all(whole);
    expect(came).toEqual([0, 1, 2]);
    takers[2]?.take([[1, "x"]], 1_000, []);

    came.length = 0;
    await Promise.all(ask(PAGE_MAX_BYTES / 4));
    expect([came, onTheirWay().held]).toEqual([[0, 1, 2], 0.75 * PAGE_MAX_BYTES]);
    for (const answer of answers) answer.end();
    expect(onTheirWay()).toMatchObject({ held: 0, waiting: 0 });
  });

  test("a large row that waits for room leaves with its call, and takes none once its answer is over", async () => {
    const holder = rowAnswer(staying(), "api/test");
    await holder.rows.reading(SOURCE, Infinity).into?.room(staying(), PAGE_MAX_BYTES);
    const call = new AbortController();
    const late = rowAnswer(staying(), "api/test");
    const leaving = late.rows.reading(SOURCE, Infinity).into?.room(call.signal, PAGE_MAX_BYTES);
    const over = rowAnswer(staying(), "api/test");
    const granted = over.rows.reading(SOURCE, Infinity).into?.room(staying(), PAGE_MAX_BYTES);
    await turn();
    expect(onTheirWay().waiting).toBe(2);

    const reason = new Error("The call's deadline has passed.");
    const left = failure(async () => leaving);
    call.abort(reason);
    expect(await left).toBe(reason);
    over.end();
    holder.end();
    await granted;
    expect(onTheirWay()).toMatchObject({ held: 0, waiting: 0 });
    late.end();
    expect(budget()).toMatchObject({ held: 0, waiting: 0 });
  });

  test("a page its last row makes a large one is counted once it was read, though it waited for no room", async () => {
    const answer = rowAnswer(staying(), "api/test");
    const reading = answer.rows.reading(SOURCE, Infinity);
    const row = [1, "x".repeat(5 * BATCH_MAX_BYTES)];
    await read(reading, [row]);
    expect(budget()).toMatchObject({ held: 0, waiting: 0 });

    reading.into?.ended?.();
    expect(budget().held).toBe(encodedRowBytes(row));
    const rows = reading.rows({} as PageRecord).first(1, 10);
    expect(budget().held).toBe(rows.bytes + 10);

    expect(((await answer.json({ rows }).json()) as { rows: unknown[] }).rows).toHaveLength(1);
    expect(budget().held).toBe(0);
  });

  test("an answer holds less than a batch outside of the budget, whatever its pages and what stands beside them take", async () => {
    const answer = rowAnswer(staying(), "api/test");
    const pages = [await held(answer, SMALL), await held(answer, SMALL)];
    expect(budget().held).toBe(0);
    // The third makes a batch of them, and so does each after it.
    pages.push(await held(answer, SMALL), await held(answer, SMALL));
    expect(budget().held).toBe(2 * (pages[2]?.bytes ?? 0));

    // Letting go of the two that are not counted leaves room for others outside.
    pages[0]?.drop();
    pages[1]?.drop();
    pages.push(await held(answer, SMALL));
    expect(budget().held).toBe(2 * (pages[2]?.bytes ?? 0));
    for (const page of pages.slice(2)) page.drop();
    expect(budget().held).toBe(0);

    const rows = await held(answer, rowsOf(1, 10), { beside: BATCH_MAX_BYTES });
    expect(budget().held).toBe(rows.bytes + BATCH_MAX_BYTES);
    rows.drop();
    expect(budget().held).toBe(0);
  });

  test("what the budget counts of an answer takes nothing outside of it, so a small page after a large one waits for no room", async () => {
    // One that waited for its room, and one its only row made a large one.
    for (const large of [LARGE, [[1, "x".repeat(5 * BATCH_MAX_BYTES)]]]) {
      const answer = rowAnswer(staying(), "api/test");
      // oxlint-disable-next-line no-await-in-loop -- the second answer comes after the first.
      const rows = await held(answer, large);
      const small = answer.rows.reading(SOURCE, Infinity);
      // oxlint-disable-next-line no-await-in-loop -- as above.
      await read(small, SMALL);
      expect(small.into?.room(staying(), 0)).toBeUndefined();
      small.into?.ended?.();
      expect(budget().held).toBe(rows.bytes);
      answer.end();
      expect(budget().held).toBe(0);
    }
  });

  test("what the earlier pages of an answer take outside of the budget counts for the next one, which then waits", async () => {
    const answer = rowAnswer(staying(), "api/test");
    await held(answer, SMALL);
    await held(answer, SMALL);
    const next = answer.rows.reading(SOURCE, Infinity);
    await read(next, SMALL.slice(0, 80));
    expect(budget().held).toBe(0);

    await next.into?.room(staying(), 0);
    expect(budget().held).toBe(PAGE_MAX_BYTES);
  });

  test("rows held alone again are counted without what stood beside them, in the budget and outside of it", async () => {
    const answer = rowAnswer(staying(), "api/test");
    const large = await held(answer, LARGE, { beside: 5_000 });
    expect(budget().held).toBe(large.bytes + 5_000);
    large.alone();
    expect(budget().held).toBe(large.bytes);

    const small = await held(answer, SMALL, { beside: 600_000 });
    small.alone();
    // With what stood beside the first of them, these two would make a batch.
    await held(answer, SMALL);
    expect(budget().held).toBe(large.bytes);

    // Rows that were let go of are counted no more.
    large.drop();
    large.alone();
    expect(budget().held).toBe(0);
  });

  test("rows an answer can do without give way to a page that finds no room, and the ones outside the budget never", async () => {
    const script = rowAnswer(staying(), "api/test");
    const gone: string[] = [];
    const spare = (rows: HeldRows, name: string) => {
      rows.spare(() => {
        gone.push(name);
        rows.drop();
      });
      return rows;
    };
    spare(await held(script, SMALL), "small");
    const large = spare(await held(script, LARGE), "large");
    const needed = spare(await held(script, LARGE), "needed");
    needed.spare(undefined);
    const others = [rowAnswer(staying(), "api/test"), rowAnswer(staying(), "api/test")];
    for (const other of others) {
      // oxlint-disable-next-line no-await-in-loop -- each takes its room in turn.
      await read(other.rows.reading(SOURCE, Infinity), LARGE);
    }
    expect(budget()).toMatchObject({ held: 2 * PAGE_MAX_BYTES + large.bytes + needed.bytes, waiting: 0 });

    // What the script holds leaves no room for a third page, and what it can do without would not be enough.
    const waiting = read(rowAnswer(staying(), "api/test").rows.reading(SOURCE, Infinity), LARGE);
    await turn();
    expect([budget().waiting, gone]).toEqual([1, []]);

    needed.spare(() => {
      gone.push("needed");
      needed.drop();
    });
    await waiting;
    expect(gone).toEqual(["large", "needed"]);
    expect(budget()).toMatchObject({ held: 3 * PAGE_MAX_BYTES, waiting: 0 });
  });

  test("a page that finds no room waits for it, in turn, until its call ends", async () => {
    const holders = [1, 2, 3].map(() => rowAnswer(staying(), "api/test"));
    for (const holder of holders) {
      const reading = holder.rows.reading(SOURCE, Infinity);
      // oxlint-disable-next-line no-await-in-loop -- each takes its room in turn.
      await read(reading, LARGE);
    }
    expect(budget()).toMatchObject({ held: 3 * PAGE_MAX_BYTES, waiting: 0 });

    const deadline = new AbortController();
    const late = read(rowAnswer(staying(), "api/test").rows.reading(SOURCE, Infinity), LARGE, {
      signal: deadline.signal,
    });
    const answer = rowAnswer(staying(), "api/test");
    const waiting = held(answer, LARGE);
    await turn();
    expect(budget().waiting).toBe(2);

    const reason = new Error("The call's deadline has passed.");
    const ended = failure(() => late);
    deadline.abort(reason);
    expect(await ended).toBe(reason);
    holders[1]?.end();
    const page = await waiting;
    expect(budget()).toMatchObject({ held: 2 * PAGE_MAX_BYTES + page.bytes, waiting: 0 });
  });

  test("an answer that ends without a response lets go of its rows, and takes none and no room after that", async () => {
    const answer = rowAnswer(staying(), "api/test");
    const kept = await held(answer, SMALL);
    const reading = answer.rows.reading(SOURCE, Infinity);
    await read(reading, LARGE.slice(0, 2_000));
    const holders = [rowAnswer(staying(), "api/test"), rowAnswer(staying(), "api/test")];
    for (const holder of holders) {
      // oxlint-disable-next-line no-await-in-loop -- each takes its room in turn.
      await read(holder.rows.reading(SOURCE, Infinity), LARGE);
    }
    const waiting = rowAnswer(staying(), "api/test");
    const page = waiting.rows.reading(SOURCE, Infinity);
    const granted = read(page, LARGE);
    await turn();
    expect(budget().waiting).toBe(1);

    // The one that waits ends first, so the room it is granted has nobody to hold it.
    waiting.end();
    answer.end();
    await granted;
    expect(budget()).toMatchObject({ held: 2 * PAGE_MAX_BYTES, waiting: 0 });
    expect(page.rows({} as PageRecord).length).toBeLessThan(LARGE.length);

    // The rest of a run nobody waits for any more is read past the answer.
    await read(reading, LARGE.slice(2_000));
    expect(budget().held).toBe(2 * PAGE_MAX_BYTES);
    expect(Buffer.concat([...kept.json()]).length).toBeLessThan(kept.bytes);
  });

  test("a page whose run failed is let go of as the answer is sent", async () => {
    const answer = rowAnswer(staying(), "api/test");
    const rows = await held(answer, rowsOf(2, 5));
    await read(answer.rows.reading(SOURCE, Infinity), LARGE);
    expect(budget().held).toBe(PAGE_MAX_BYTES);

    const response = answer.json({ rows });

    expect(budget().held).toBe(0);
    expect(await response.json()).toEqual({ rows: packageRows(NAMES, rowsOf(2, 5)) });
  });

  test("a client that leaves lets go of the rows, whether it closes the response or its request ends", async () => {
    const closed = rowAnswer(staying(), "api/test");
    const reader = readerOf(closed.json({ rows: await held(closed, LARGE) }));
    await reader.read();
    expect(budget().held).toBeGreaterThan(0);
    await reader.cancel();
    expect(budget().held).toBe(0);

    const request = new AbortController();
    const left = rowAnswer(request.signal, "api/test");
    const response = left.json({ rows: await held(left, LARGE) });
    const taking = readerOf(response);
    await taking.read();
    request.abort(new Error("gone"));
    expect(budget().held).toBe(0);
    expect(await failure(() => taking.read())).toMatchObject(BROKEN_OFF);

    // One that had left before there was an answer takes none of it.
    const late = rowAnswer(request.signal, "api/test");
    const never = late.json({ rows: await held(late, LARGE) });
    expect(budget().held).toBe(0);
    expect(await failure(() => never.text())).toMatchObject(BROKEN_OFF);
  });

  test("a client that takes nothing for a minute is broken off, and one that goes on taking never is", async () => {
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    const slow = rowAnswer(staying(), "api/test");
    const stalled = rowAnswer(staying(), "api/test");
    const [rows, others] = [await held(slow, LARGE), await held(stalled, LARGE)];
    jest.useFakeTimers();
    try {
      const reader = readerOf(slow.json({ rows }));
      for (;;) {
        jest.advanceTimersByTime(STALLED_ANSWER_MS - 1);
        // oxlint-disable-next-line no-await-in-loop -- its pieces follow one another.
        if ((await reader.read()).done) break;
      }
      expect(warn).not.toHaveBeenCalled();

      // Counted from the response, whether or not anything of it was ever taken.
      const unread = stalled.json({ rows: others });
      expect(budget().held).toBe(others.bytes);
      jest.advanceTimersByTime(STALLED_ANSWER_MS);
      expect(budget().held).toBe(0);
      expect(warn.mock.calls).toEqual([
        ["An answer was broken off: its client took next to nothing of it for a minute", { route: "api/test" }],
      ]);
      expect(await failure(() => unread.text())).toMatchObject(BROKEN_OFF);
    } finally {
      jest.useRealTimers();
      warn.mockRestore();
    }
  });

  test("a body no JSON can hold breaks the response off, and is logged", async () => {
    const error = spyOn(logger, "error").mockImplementation(() => {});
    try {
      const answer = rowAnswer(staying(), "api/test");
      const rows = await held(answer, LARGE);
      const response = answer.json({ rows, count: BigInt(1) });
      expect(await failure(() => response.text())).toMatchObject(BROKEN_OFF);
      expect(budget().held).toBe(0);
      expect(error.mock.calls.map(([message, , context]) => [message, context])).toEqual([
        ["An answer could not be written", { route: "api/test" }],
      ]);
    } finally {
      error.mockRestore();
    }
  });
});
