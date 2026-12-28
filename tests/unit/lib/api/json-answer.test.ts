/**
 * An answer sent a piece at a time (src/lib/api/json-answer.ts): the JSON its body has with what it holds written out,
 * each piece once its reader asked for it, and what it holds let go of once nobody takes it any more.
 */
import { describe, expect, jest, spyOn, test } from "bun:test";
import { HeldJson, jsonAnswer, STALLED_ANSWER_MS } from "@/lib/api/json-answer";
import { logger } from "@/lib/logger";

const PIECE_BYTES = 32_768;

/** What a broken off answer's reader gets: an abort, for which the server that sends it logs no failure of its own. */
const BROKEN_OFF = { name: "AbortError", message: "The answer broke off before its end." };

/** The JSON of `value`, held as `parts` texts, and how many of them were made. */
class Held extends HeldJson {
  made = 0;
  constructor(
    readonly value: unknown,
    readonly parts = 1,
  ) {
    super();
  }
  *json() {
    const text = Buffer.from(JSON.stringify(this.value));
    const size = Math.ceil(text.length / this.parts);
    for (let at = 0; at < text.length; at += size) {
      this.made += 1;
      yield text.subarray(at, at + size);
    }
  }
}

/** A list whose JSON is about `kilobytes` KB. */
const list = (kilobytes: number) => Array.from({ length: kilobytes }, (_, id) => ({ id, text: "x".repeat(1_000) }));

const staying = () => new AbortController().signal;
const readerOf = (response: Response) => (response.body as ReadableStream<Uint8Array>).getReader();
const failure = (run: () => Promise<unknown>) =>
  run().then(
    () => undefined,
    (error: unknown) => error,
  );

/** An answer of `body`, and how often it was over. */
function answered(body: object, signal = staying()) {
  const answer = { over: 0, response: undefined as unknown as Response };
  answer.response = jsonAnswer(body, {
    signal,
    route: "api/test",
    over: () => {
      answer.over += 1;
    },
  });
  return answer;
}

describe("jsonAnswer", () => {
  test("its response is the JSON of the body, wherever something held stands in it", async () => {
    const value = [{ id: 1, name: 'a "b" ğ' }, null, 2.5];
    const body = (held: (value: unknown) => unknown) => ({
      first: held(value),
      none: undefined,
      list: [1, { deep: held(value), empty: [], nothing: {} }, held([]), "x", undefined, [undefined, [2]]],
      last: { ok: true, at: new Date(0) },
    });

    const { response } = answered(body((held) => new Held(held, 3)));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/json");
    expect(await response.text()).toBe(JSON.stringify(body((held) => held)));

    expect(await answered({}).response.text()).toBe("{}");
    expect(await answered({ rows: [] }).response.text()).toBe('{"rows":[]}');
    expect(await answered(new Held(value)).response.text()).toBe(JSON.stringify(value));
  });

  test("a small answer is one piece, and a large one pieces that are each made once their reader asked", async () => {
    const small = readerOf(answered({ rows: new Held(list(2), 5), count: 2 }).response);
    expect(JSON.parse(Buffer.from((await small.read()).value ?? []).toString())).toEqual({ rows: list(2), count: 2 });
    expect((await small.read()).done).toBe(true);

    const held = new Held(list(1_000), 100);
    const answer = answered({ rows: held });
    const large = readerOf(answer.response);
    // Longer than any turn a stream that writes ahead would need.
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(held.made).toBe(0);
    const piece = (await large.read()).value as Uint8Array;
    expect(piece.length).toBeGreaterThanOrEqual(PIECE_BYTES);
    expect(held.made).toBeLessThan(6);
    expect(answer.over).toBe(0);

    const pieces = [piece];
    for (let step = await large.read(); !step.done; step = await large.read()) pieces.push(step.value);
    expect(pieces.length).toBeGreaterThan(20);
    expect(Buffer.concat(pieces).toString()).toBe(JSON.stringify({ rows: list(1_000) }));
    expect(answer.over).toBe(1);
  });

  test("a list beside something held is written an item at a time", async () => {
    let written = 0;
    const items = list(500).map((item) => ({
      toJSON: () => {
        written += 1;
        return item;
      },
    }));
    const reader = readerOf(answered({ held: new Held([]), items }).response);
    const { value } = await reader.read();
    expect(value?.length).toBeLessThan(2 * PIECE_BYTES);
    expect(written).toBeLessThan(50);
    await reader.cancel();
  });

  test("a client that leaves ends it, whether it closes the response or its request ends", async () => {
    const closed = answered({ rows: new Held(list(1_000), 100) });
    const reader = readerOf(closed.response);
    await reader.read();
    await reader.cancel();
    expect(closed.over).toBe(1);

    const request = new AbortController();
    const left = answered({ rows: new Held(list(1_000), 100) }, request.signal);
    const taking = readerOf(left.response);
    await taking.read();
    request.abort(new Error("gone"));
    expect(left.over).toBe(1);
    expect(await failure(() => taking.read())).toMatchObject(BROKEN_OFF);

    // One that had left before there was an answer takes none of it.
    const held = new Held(list(1_000), 100);
    const late = answered({ rows: held }, request.signal);
    expect(late.over).toBe(1);
    expect(await failure(() => late.response.text())).toMatchObject(BROKEN_OFF);
    expect(held.made).toBe(0);
  });

  test("a client that takes nothing for a minute is broken off, and one that goes on taking never is", async () => {
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    jest.useFakeTimers();
    try {
      const slow = answered({ rows: new Held(list(500), 50) });
      const reader = readerOf(slow.response);
      for (;;) {
        jest.advanceTimersByTime(STALLED_ANSWER_MS - 1);
        // oxlint-disable-next-line no-await-in-loop -- its pieces follow one another.
        if ((await reader.read()).done) break;
      }
      expect(slow.over).toBe(1);
      expect(warn).not.toHaveBeenCalled();

      // Counted from the response, whether or not anything of it was ever taken.
      const stalled = answered({ rows: new Held(list(500), 50) });
      jest.advanceTimersByTime(STALLED_ANSWER_MS);
      expect(stalled.over).toBe(1);
      expect(warn.mock.calls).toEqual([
        ["An answer was broken off: its client took next to nothing of it for a minute", { route: "api/test" }],
      ]);
      expect(await failure(() => stalled.response.text())).toMatchObject(BROKEN_OFF);
      jest.advanceTimersByTime(STALLED_ANSWER_MS);
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
      warn.mockRestore();
    }
  });

  test("a body no JSON can hold breaks the response off, and is logged", async () => {
    const error = spyOn(logger, "error").mockImplementation(() => {});
    try {
      const answer = answered({ rows: new Held(list(100), 10), count: BigInt(1) });
      expect(await failure(() => answer.response.text())).toMatchObject(BROKEN_OFF);
      expect(answer.over).toBe(1);
      expect(error.mock.calls.map(([message, , context]) => [message, context])).toEqual([
        ["An answer could not be written", { route: "api/test" }],
      ]);
    } finally {
      error.mockRestore();
    }
  });
});
