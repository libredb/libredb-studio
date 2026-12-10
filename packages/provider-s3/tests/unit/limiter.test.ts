/**
 * The in-flight bounds and the run registry: a package copy of Studio core's rule, its two refusal sentences byte
 * equal to core's, with the per-process bound held by the one table an implementation builds and every session of it
 * shares: four calls in flight per session, sixteen per table, a queue of 64 (`S3_LIMITER_OPTIONS`). A copy of the
 * Weaviate package's tests of the same copy.
 */
import { describe, expect, test } from "bun:test";
import { S3_LIMITER_OPTIONS } from "../../src/constants";
import {
  createEngineTable,
  createRunRegistry,
  LimiterFullError,
  type LimiterTicket,
  providerLimiter,
} from "../../src/limiter";

/** Resolves on the next turn of the event loop, after every settled promise has run its callbacks. */
const settled = () => new Promise((resolve) => setImmediate(resolve));

describe("the bounds", () => {
  test("two sessions of one implementation share the per-process bound", async () => {
    const table = createEngineTable(S3_LIMITER_OPTIONS);
    const signal = new AbortController().signal;
    const sessions = Array.from({ length: 5 }, () => providerLimiter(table));
    // Four sessions take four calls each: the table's sixteen.
    const held: LimiterTicket[] = [];
    held.push(
      ...(await Promise.all(
        sessions.slice(0, 4).flatMap((session) => Array.from({ length: 4 }, () => session.acquire(signal))),
      )),
    );
    let admitted = false;
    const fifth = (sessions[4] as (typeof sessions)[number]).acquire(signal).then((ticket) => {
      admitted = true;
      return ticket;
    });
    await settled();
    // The fifth session is below its own bound, and still waits for the process's slot.
    expect(admitted).toBe(false);
    expect(table.queue).toHaveLength(1);
    // Another table, another implementation: its call is admitted at once.
    expect(await providerLimiter(createEngineTable(S3_LIMITER_OPTIONS)).acquire(signal)).toBeDefined();
    (held.shift() as LimiterTicket).release();
    (await fifth).release();
    expect(admitted).toBe(true);
    for (const ticket of held) ticket.release();
    expect(table.inFlight).toBe(0);
  });

  test("a session's own bound admits four calls at a time", async () => {
    const table = createEngineTable(S3_LIMITER_OPTIONS);
    const signal = new AbortController().signal;
    const session = providerLimiter(table);
    const held: LimiterTicket[] = [];
    held.push(...(await Promise.all(Array.from({ length: 4 }, () => session.acquire(signal)))));
    let admitted = false;
    const fifth = session.acquire(signal).then((ticket) => {
      admitted = true;
      return ticket;
    });
    await settled();
    expect(admitted).toBe(false);
    // Another session of the same table runs while this one waits at its own bound.
    const other = await providerLimiter(table).acquire(signal);
    other.release();
    (held.shift() as LimiterTicket).release();
    (await fifth).release();
    for (const ticket of held) ticket.release();
    expect(table.inFlight).toBe(0);
  });

  test("a full queue is refused with the legacy sentence", async () => {
    const table = createEngineTable(S3_LIMITER_OPTIONS);
    const signal = new AbortController().signal;
    const held: LimiterTicket[] = [];
    const sessions = Array.from({ length: 4 + 16 + 1 }, () => providerLimiter(table));
    held.push(
      ...(await Promise.all(
        sessions.slice(0, 4).flatMap((session) => Array.from({ length: 4 }, () => session.acquire(signal))),
      )),
    );
    const waiting = sessions
      .slice(4, 20)
      .flatMap((session) => Array.from({ length: 4 }, () => session.acquire(signal)));
    expect(table.queue).toHaveLength(64);
    const refused = await (sessions[20] as (typeof sessions)[number]).acquire(signal).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(refused).toBeInstanceOf(LimiterFullError);
    expect((refused as Error).message).toBe(
      "This engine already has 64 calls waiting for its 16 in-flight slots in this Studio process, so the call was refused before it was sent. Try again when the running calls finish.",
    );
    // Each waiting call gives its slot back once admitted, so releasing the held ones drains the queue.
    const drained = Promise.all(waiting.map((acquired) => acquired.then((ticket) => ticket.release())));
    for (const ticket of held) ticket.release();
    await drained;
    expect(table.inFlight).toBe(0);
  });

  test("a duplicate run id is refused before anything is sent", () => {
    const registry = createRunRegistry();
    const run = registry.begin("q-dup", new AbortController().signal);
    expect(() => registry.begin("q-dup", new AbortController().signal)).toThrow(
      "A run with this queryId is already running or waiting on this connection. Start the next run with a new queryId.",
    );
    expect(registry.runsInFlight()).toBe(1);
    run.end();
    expect(registry.runsInFlight()).toBe(0);
    // Once the run ended, its id names a new run.
    registry.begin("q-dup", new AbortController().signal).end();
  });
});
