/**
 * The host core's Test Connection check call (src/lib/provider-host/core/test-connection.ts): a check is refused before
 * the package is called where its context's deadline passed, its signal aborted or the session does not offer it; it
 * runs on a context frozen in place, is waited for until the call's signal, and answers Studio's own frozen copy of the
 * cautions, or refuses an answer outside the form, `called` true.
 *
 * Every session here is a fake whose check the test drives through promises it settles itself; no assertion follows a
 * timer.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { type CallContext, envReader, type TestConnectionCheckAnswer } from "@libredb/provider-sdk/calls";
import type { ComposedCalls } from "@libredb/provider-sdk/manifest";
import {
  testConnectionCheckCall,
  testConnectionCheckMember,
  type TestConnectionSession,
} from "@/lib/provider-host/core/test-connection";

const HOUR = 3_600_000;
const NO_ENV = envReader([], () => undefined);

/** A session's calls, offering the check unless told otherwise, or leaving the segment out where `offer` is null. */
function callsOf(offer: "offered" | "not-offered" | null = "offered"): ComposedCalls {
  return {
    console: { execute: { honours: [] }, cancel: "not-offered", endScope: "not-offered", transaction: "not-offered" },
    objects: { tree: "not-offered", source: "not-offered" },
    maintenance: { run: "not-offered", preview: "not-offered" },
    monitoring: { panel: "not-offered", poolStats: "not-offered" },
    ...(offer !== null && { testConnection: { check: offer } }),
  };
}

/** A call context an hour ahead on `controller`'s signal, or with `deadline`. */
function contextOf(controller = new AbortController(), deadline = Date.now() + HOUR): CallContext {
  return { deadline, signal: controller.signal, env: NO_ENV };
}

/** A session whose check is a promise the test settles, recording the context each call was given. */
function fixture(calls: ComposedCalls = callsOf()) {
  const contexts: CallContext[] = [];
  let settle!: { resolve: (answer: unknown) => void; reject: (error: unknown) => void };
  const session: TestConnectionSession = {
    calls,
    testConnectionCheck: testConnectionCheckMember(calls, (ctx) => {
      contexts.push(ctx);
      return new Promise<TestConnectionCheckAnswer>((resolve, reject) => {
        settle = { resolve: resolve as (answer: unknown) => void, reject };
      });
    }),
  };
  return { session, contexts, settle: () => settle };
}

/** Ports that record every late failure, and a promise of the first. */
function portsOf() {
  const late: unknown[] = [];
  let reached!: () => void;
  const lateReached = new Promise<void>((resolve) => {
    reached = resolve;
  });
  return {
    late,
    lateReached,
    ports: {
      late: (error: unknown) => {
        late.push(error);
        reached();
      },
    },
  };
}

describe("testConnectionCheckCall", () => {
  test("the Test Connection check call is refused before the package where the session does not offer it, answers Studio's copy, refuses a malformed answer and stops at its signal", async () => {
    // Refused before the call: a deadline passed, a signal aborted, a session that does not offer the check.
    const aborted = new AbortController();
    aborted.abort(new Error("gone"));
    for (const [calls, ctx, rule] of [
      [callsOf(), contextOf(new AbortController(), Date.now() - 1), "call-deadline-passed"],
      [callsOf(), contextOf(aborted), "call-signal-aborted"],
      [callsOf("not-offered"), contextOf(), "facet-not-offered"],
      [callsOf(null), contextOf(), "facet-not-offered"],
    ] as const) {
      const fx = fixture(calls);
      // oxlint-disable-next-line no-await-in-loop -- one refused call at a time.
      const record = await testConnectionCheckCall(fx.session, ctx, portsOf().ports);
      expect(record.kind).toBe("refused");
      if (record.kind !== "refused") return;
      expect([record.called, record.refusals.map((refusal) => refusal.rule)]).toEqual([false, [rule]]);
      expect(fx.contexts).toEqual([]);
    }

    // Answered: Studio's frozen copy of the cautions, the context frozen in place with its services by reference.
    const fx = fixture();
    const ctx = contextOf();
    const signal = ctx.signal;
    const running = testConnectionCheckCall(fx.session, ctx, portsOf().ports);
    const cautions = [{ text: `a caution ${randomUUID()}` }, { id: "named-object", text: `another ${randomUUID()}` }];
    fx.settle().resolve({ cautions });
    const answered = await running;
    expect(answered).toEqual({ kind: "answered", cautions });
    if (answered.kind !== "answered") return;
    expect(answered.cautions).not.toBe(cautions);
    expect(Object.isFrozen(answered.cautions)).toBe(true);
    expect(fx.contexts).toEqual([ctx]);
    expect(Object.isFrozen(ctx)).toBe(true);
    expect([ctx.signal, ctx.env]).toEqual([signal, NO_ENV]);
    expect(ctx.signal).toBe(signal);

    // A malformed answer: refused, called, by rule and pointer, never by value.
    const malformed = fixture();
    const planted = randomUUID();
    const refusing = testConnectionCheckCall(malformed.session, contextOf(), portsOf().ports);
    malformed.settle().resolve({ cautions: [{ text: `${planted}${String.fromCodePoint(0x2028)}` }] });
    const refused = await refusing;
    expect(refused).toEqual({
      kind: "refused",
      called: true,
      refusals: [{ rule: "test-connection-answer-unreadable", pointer: "/cautions/0/text" }],
    });
    expect(JSON.stringify(refused)).not.toContain(planted);

    // The package's error passes by reference.
    const failing = fixture();
    const error = new Error(randomUUID());
    const failed = testConnectionCheckCall(failing.session, contextOf(), portsOf().ports);
    failing.settle().reject(error);
    let thrown: unknown;
    try {
      await failed;
    } catch (caught) {
      thrown = caught;
    }
    expect(thrown).toBe(error);

    // Stopped at its signal: the reason by reference, a later failure reaching the late port once.
    const stopping = fixture();
    const controller = new AbortController();
    const recorder = portsOf();
    const pending = testConnectionCheckCall(stopping.session, contextOf(controller), recorder.ports);
    const reason = new Error("stop");
    controller.abort(reason);
    const stopped = await pending;
    expect(stopped.kind).toBe("stopped");
    if (stopped.kind !== "stopped") return;
    expect(stopped.reason).toBe(reason);
    const late = new Error(randomUUID());
    stopping.settle().reject(late);
    await stopped.settled;
    await recorder.lateReached;
    expect(recorder.late).toEqual([late]);

    // A later answer is dropped.
    const dropping = fixture();
    const dropController = new AbortController();
    const dropRecorder = portsOf();
    const dropPending = testConnectionCheckCall(dropping.session, contextOf(dropController), dropRecorder.ports);
    dropController.abort(new Error("stop"));
    const dropped = await dropPending;
    dropping.settle().resolve({ cautions: [] });
    if (dropped.kind === "stopped") await dropped.settled;
    expect(dropped.kind).toBe("stopped");
    expect(dropRecorder.late).toEqual([]);
  });
});
