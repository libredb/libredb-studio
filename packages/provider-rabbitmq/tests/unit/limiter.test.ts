/**
 * The in-flight bounds and the run registry: a package copy of Studio core's rule, its two refusal sentences byte
 * equal to core's, with the per-process bound held by the tables one implementation builds and every session of it
 * shares.
 */
import { describe, expect, test } from "bun:test";
import type { ProviderImpl } from "@libredb/provider-sdk/calls";
import type { AmqpDial } from "../../src/amqp/dial";
import { DialAborted } from "../../src/amqp/dial";
import { READ_SLOTS_FULL } from "../../src/errors";
import { createEngineTable, createRunRegistry, LimiterFullError, providerLimiter } from "../../src/limiter";
import { RABBITMQ_READ_LIMITS } from "../../src/limits";
import { routeTarget } from "../../src/management/routes";
import { rabbitmqProviderImpl } from "../../src/provider";
import { createManagementStub } from "../helpers/management-stub";
import { callContext, openContext, refusalOf, rejection, served } from "../helpers/served";

const READ = '{"vhost": "/", "stream": "orders"}';

function stubKey(target: ReturnType<typeof routeTarget>): string {
  const query = [...(target.params ?? new URLSearchParams())]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, value]) => `${name}=${value}`)
    .join("&");
  return query === "" ? `GET ${target.pathname}` : `GET ${target.pathname}?${query}`;
}

/** One implementation whose reads hold their slot at the dial until their run is cancelled, and the dials it saw. */
function holdingImplementation() {
  const stub = createManagementStub({
    [stubKey(routeTarget("whoami", {}, ""))]: { status: 200, body: '{"name":"studio-reader","tags":["management"]}' },
    [stubKey(routeTarget("overview-version", {}, ""))]: {
      status: 200,
      body: '{"rabbitmq_version":"4.3.6","product_name":"RabbitMQ"}',
    },
    [stubKey(routeTarget("stream-type", { vhost: "/", name: "orders" }, ""))]: {
      status: 200,
      body: '{"type":"stream","online":["rabbit@a"],"members":["rabbit@a"]}',
    },
  });
  let dials = 0;
  const waiters: (() => void)[] = [];
  const dial: AmqpDial = (_endpoint, signal) => {
    dials += 1;
    for (const wake of waiters.splice(0)) wake();
    return new Promise((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(new DialAborted("connecting")), { once: true });
    });
  };
  /** Resolves once the implementation has dialled `count` times, woken by each dial, never by a timer. */
  const dialled = async (count: number): Promise<void> => {
    for (;;) {
      if (dials >= count) return;
      // oxlint-disable-next-line no-await-in-loop -- each wait ends at the next dial.
      await new Promise<void>((resolve) => waiters.push(resolve));
    }
  };
  const record = served(rabbitmqProviderImpl({ managementTransport: stub.factory, dial }) as ProviderImpl<unknown>);
  return { record, stub, dials: () => dials, dialled };
}

describe("the bounds", () => {
  test("two sessions of one implementation share the per-process bounds", async () => {
    const one = holdingImplementation();
    const sessions = await Promise.all(Array.from({ length: 5 }, () => one.record.open(openContext())));
    const runs = sessions.map((session, i) =>
      one.record.console.execute(
        session.handle,
        { statement: READ, page: { unlimited: true }, runId: `run-${i}` },
        callContext(),
      ),
    );
    await one.dialled(4);
    // Four reads dial, one per session, and the fifth session's read waits for the process's fourth slot.
    expect(one.dials()).toBe(4);
    // Another implementation, another process's tables: its read dials at once.
    const other = holdingImplementation();
    const { handle } = await other.record.open(openContext());
    const elsewhere = other.record.console.execute(
      handle,
      { statement: READ, page: { unlimited: true }, runId: "elsewhere" },
      callContext(),
    );
    await other.dialled(1);
    expect(one.dials()).toBe(4);
    await other.record.console.cancel?.(handle, { runId: "elsewhere" }, callContext());
    await rejection(elsewhere);
    // The first read's cancel frees its slot, and the waiting fifth read dials.
    await one.record.console.cancel?.(sessions[0]?.handle, { runId: "run-0" }, callContext());
    await one.dialled(5);
    for (const [i, session] of sessions.entries()) {
      await one.record.console.cancel?.(session.handle, { runId: `run-${i}` }, callContext());
    }
    await Promise.allSettled(runs);
  });

  test("a session's own bound admits one stream read at a time", async () => {
    const one = holdingImplementation();
    const { handle } = await one.record.open(openContext());
    const first = one.record.console.execute(
      handle,
      { statement: READ, page: { unlimited: true }, runId: "first" },
      callContext(),
    );
    await one.dialled(1);
    const second = one.record.console.execute(
      handle,
      { statement: READ, page: { unlimited: true }, runId: "second" },
      callContext(),
    );
    // The second read's type check is sent; its dial waits for the session's one slot.
    await new Promise((resolve) => setImmediate(resolve));
    expect(one.dials()).toBe(1);
    await one.record.console.cancel?.(handle, { runId: "first" }, callContext());
    await rejection(first);
    await one.dialled(2);
    await one.record.console.cancel?.(handle, { runId: "second" }, callContext());
    await rejection(second);
  });

  test("a full queue is refused with the legacy sentence", async () => {
    const table = createEngineTable({ perProvider: 1, perEngine: 1, queueDepth: 1 });
    const holder = providerLimiter(table);
    const signal = new AbortController().signal;
    const held = await holder.acquire(signal);
    const waiting = providerLimiter(table).acquire(signal);
    const refused = await providerLimiter(table)
      .acquire(signal)
      .then(
        () => undefined,
        (error: unknown) => error,
      );
    expect(refused).toBeInstanceOf(LimiterFullError);
    expect((refused as Error).message).toBe(
      "This engine already has 1 calls waiting for its 1 in-flight slots in this Studio process, so the call was refused before it was sent. Try again when the running calls finish.",
    );
    held.release();
    (await waiting).release();
    // Through the record, a full read queue is the read's own sentence.
    const one = holdingImplementation();
    const total = RABBITMQ_READ_LIMITS.perEngine + RABBITMQ_READ_LIMITS.queueDepth;
    const sessions = await Promise.all(Array.from({ length: total + 1 }, () => one.record.open(openContext())));
    const runs = sessions
      .slice(0, total)
      .map((session, i) =>
        one.record.console.execute(
          session.handle,
          { statement: READ, page: { unlimited: true }, runId: `run-${i}` },
          callContext(),
        ),
      );
    await one.dialled(RABBITMQ_READ_LIMITS.perEngine);
    // Each waiting read has sent its type check, so all of them hold a place in the queue.
    while (one.stub.requests.length < 2 * (total + 1) + total) await new Promise((resolve) => setImmediate(resolve));
    const last = sessions[total];
    const over = await rejection(
      one.record.console.execute(
        last?.handle,
        { statement: READ, page: { unlimited: true }, runId: "over" },
        callContext(),
      ),
    );
    expect(refusalOf(over)).toEqual({ kind: "query", message: READ_SLOTS_FULL });
    for (const [i, session] of sessions.slice(0, total).entries()) {
      await one.record.console.cancel?.(session.handle, { runId: `run-${i}` }, callContext());
    }
    await Promise.allSettled(runs);
  });

  test("a duplicate run id is refused before anything is sent", async () => {
    const registry = createRunRegistry();
    const run = registry.begin("q-dup", new AbortController().signal);
    expect(() => registry.begin("q-dup", new AbortController().signal)).toThrow(
      "A run with this queryId is already running or waiting on this connection. Start the next run with a new queryId.",
    );
    run.end();
    // Through the record: the second execute under a running run's id sends nothing.
    const one = holdingImplementation();
    const { handle } = await one.record.open(openContext());
    const first = one.record.console.execute(
      handle,
      { statement: READ, page: { unlimited: true }, runId: "q-dup" },
      callContext(),
    );
    await one.dialled(1);
    const sent = one.stub.requests.length;
    const duplicate = await rejection(
      one.record.console.execute(handle, { statement: READ, page: { unlimited: true }, runId: "q-dup" }, callContext()),
    );
    expect(refusalOf(duplicate).kind).toBe("query");
    expect(refusalOf(duplicate).message).toContain("already running");
    expect(one.stub.requests).toHaveLength(sent);
    expect(one.dials()).toBe(1);
    await one.record.console.cancel?.(handle, { runId: "q-dup" }, callContext());
    await rejection(first);
  });
});
