/**
 * The in-flight bounds and the run registry: a package copy of Studio core's rule, its two refusal sentences byte
 * equal to core's, with the per-process bound held by the one table an implementation builds for each engine and
 * every session of that engine shares. The bounds are `INFLUX_LIMITER_OPTIONS`, read rather than repeated, since the
 * numbers are K3's measurement: two calls in flight per session, two per table, a queue of 64. A call stopped while it
 * waits for a permit answers what its caller's stop words say (`time.ts`): the timeout at the deadline, a cancel
 * before it. The Qdrant package's limiter test, on InfluxDB's bounds.
 */
import { describe, expect, test } from "bun:test";
import { INFLUX_LIMITER_OPTIONS } from "../../src/connection-options";
import {
  createEngineTable,
  createRunRegistry,
  DuplicateRunError,
  LimiterFullError,
  type LimiterTicket,
  providerLimiter,
} from "../../src/limiter";
import { callBudget, stopError } from "../../src/time";

const { perProvider, perEngine, queueDepth } = INFLUX_LIMITER_OPTIONS;

/** Resolves on the next turn of the event loop, after every settled promise has run its callbacks. */
const settled = () => new Promise((resolve) => setImmediate(resolve));

/** The stop words of a call none of these cases stops. */
const unstopped = (): Error => new Error("This call was not stopped");

describe("the bounds", () => {
  test("two sessions of one engine's table share the per-process bound", async () => {
    const table = createEngineTable(INFLUX_LIMITER_OPTIONS);
    const signal = new AbortController().signal;
    const sessions = Array.from({ length: perEngine + 1 }, () => providerLimiter(table));
    // One call per session until the table's slots are taken, each session below its own bound.
    const held: LimiterTicket[] = await Promise.all(
      sessions.slice(0, perEngine).map((session) => session.acquire(signal, unstopped)),
    );
    let admitted = false;
    const last = (sessions[perEngine] as (typeof sessions)[number]).acquire(signal, unstopped).then((ticket) => {
      admitted = true;
      return ticket;
    });
    await settled();
    // The last session is below its own bound, and still waits for the process's slot.
    expect(admitted).toBe(false);
    expect(table.queue).toHaveLength(1);
    // The other engine's table: its call is admitted at once.
    expect(await providerLimiter(createEngineTable(INFLUX_LIMITER_OPTIONS)).acquire(signal, unstopped)).toBeDefined();
    (held.shift() as LimiterTicket).release();
    (await last).release();
    expect(admitted).toBe(true);
    for (const ticket of held) ticket.release();
    expect(table.inFlight).toBe(0);
  });

  test("a session's own bound admits two calls at a time", async () => {
    // A table wider than the session's bound, so the session's own bound is the one that holds.
    const table = createEngineTable({ ...INFLUX_LIMITER_OPTIONS, perEngine: perProvider + 1 });
    const signal = new AbortController().signal;
    const session = providerLimiter(table);
    const held: LimiterTicket[] = await Promise.all(
      Array.from({ length: perProvider }, () => session.acquire(signal, unstopped)),
    );
    let admitted = false;
    const next = session.acquire(signal, unstopped).then((ticket) => {
      admitted = true;
      return ticket;
    });
    await settled();
    expect(admitted).toBe(false);
    // Another session of the same table runs while this one waits at its own bound.
    const other = await providerLimiter(table).acquire(signal, unstopped);
    other.release();
    (held.shift() as LimiterTicket).release();
    (await next).release();
    for (const ticket of held) ticket.release();
    expect(table.inFlight).toBe(0);
  });

  test("a full queue is refused with the legacy sentence", async () => {
    // One session takes every slot of the table below, so its own bound must admit that many; otherwise the case
    // would wait forever rather than fail here.
    expect(perProvider).toBeGreaterThanOrEqual(perEngine);
    const table = createEngineTable(INFLUX_LIMITER_OPTIONS);
    const signal = new AbortController().signal;
    const session = providerLimiter(table);
    const held: LimiterTicket[] = await Promise.all(
      Array.from({ length: perEngine }, () => session.acquire(signal, unstopped)),
    );
    const waiting = Array.from({ length: queueDepth }, () => session.acquire(signal, unstopped));
    expect(table.queue).toHaveLength(queueDepth);
    const refused = await session.acquire(signal, unstopped).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(refused).toBeInstanceOf(LimiterFullError);
    expect((refused as LimiterFullError).kind).toBe("query");
    expect((refused as Error).message).toBe(
      "This engine already has 64 calls waiting for its 2 in-flight slots in this Studio process, so the call was refused before it was sent. Try again when the running calls finish.",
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
    // The refusal is its own class, a query error, as the legacy registry's was.
    expect(() => registry.begin("q-dup", new AbortController().signal)).toThrow(DuplicateRunError);
    expect(registry.runsInFlight()).toBe(1);
    run.end();
    expect(registry.runsInFlight()).toBe(0);
    // Once the run ended, its id names a new run.
    registry.begin("q-dup", new AbortController().signal).end();
  });

  test("a permit wait past the deadline answers the timeout, and a caller's stop while queued a cancel", async () => {
    const table = createEngineTable({ perProvider: 1, perEngine: 1, queueDepth: 4 });
    const session = providerLimiter(table);
    const held = await session.acquire(new AbortController().signal, unstopped);
    // The clock the calls read: a second before their deadline, until the host's deadline comes.
    let clock = 4_000;
    const wait = (callSignal: AbortSignal) => {
      const budget = callBudget({ deadline: 5_000, signal: callSignal }, 10_000, () => clock);
      const words = () =>
        stopError(
          budget,
          () => new Error("timed out"),
          () => new Error("cancelled"),
        );
      return session.acquire(budget.signal, words).then(
        () => undefined,
        (error: unknown) => error as Error,
      );
    };
    const deadlineCall = new AbortController();
    const timedOut = wait(deadlineCall.signal);
    const goingCall = new AbortController();
    const cancelled = wait(goingCall.signal);
    await settled();
    expect(table.queue).toHaveLength(2);
    // The caller goes before the deadline: its wait answers a cancel.
    goingCall.abort(new Error("the caller went"));
    expect((await cancelled)?.message).toBe("cancelled");
    // The host aborts the other call's signal at its deadline: its wait answers the timeout, never a DOMException.
    clock = 5_000;
    deadlineCall.abort(new Error("the host's deadline"));
    expect((await timedOut)?.message).toBe("timed out");
    expect(table.queue).toHaveLength(0);
    held.release();
    expect(table.inFlight).toBe(0);
  });
});
