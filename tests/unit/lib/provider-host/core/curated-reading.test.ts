/**
 * The host core's agent reading call (src/lib/provider-host/core/curated-reading.ts): a curated reading is refused before the
 * package is called where its context's deadline passed, its signal aborted, the session does not offer it, the session
 * was not opened under the read-only policy to be sent statements, or the request leaves the readings the session's
 * engine is granted; it runs on a context and a request frozen in place, is waited for until the call's signal, and
 * answers what the SDK's check reads of the package's answer, or refuses any other form, `called` true.
 *
 * The reading is the planted one of an engine-neutral language (tests/helpers/declared-agent-language.ts). Every session
 * here is a fake whose reading the test drives through promises it settles itself; no assertion follows a timer.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { type AgentReadingRequest, type CallContext, envReader } from "@libredb/provider-sdk/calls";
import type { ComposedCalls } from "@libredb/provider-sdk/manifest";
import { type AgentSession, agentReadingCall } from "@/lib/provider-host/core/curated-reading";
import { acmereadReading } from "../../../../helpers/declared-agent-language";

const HOUR = 3_600_000;
const NO_ENV = envReader([], () => undefined);

/** A session's calls, offering the reading unless told otherwise, or leaving the segment out where `offer` is null. */
function callsOf(offer: "offered" | "not-offered" | null = "offered"): ComposedCalls {
  return {
    console: { execute: { honours: [] }, cancel: "not-offered", endScope: "not-offered", transaction: "not-offered" },
    objects: { tree: "not-offered", source: "not-offered" },
    maintenance: { run: "not-offered", preview: "not-offered" },
    monitoring: { panel: "not-offered", poolStats: "not-offered" },
    ...(offer !== null && { agent: { reading: offer } }),
  };
}

/** A call context an hour ahead on `controller`'s signal, or with `deadline`. */
function contextOf(controller = new AbortController(), deadline = Date.now() + HOUR): CallContext {
  return { deadline, signal: controller.signal, env: NO_ENV };
}

/** A request of the planted reading for a label generated at run time, changed by `change`. */
function requestOf(change: Partial<AgentReadingRequest> = {}): AgentReadingRequest {
  return {
    reading: "sample",
    input: { space: `s${randomUUID().replaceAll("-", "").slice(0, 20)}` },
    maxRows: 50,
    maxBytes: 65_536,
    ...change,
  };
}

/**
 * A session whose reading is a promise the test settles, recording each request and context it was given, and
 * resolving `reached` when the first call reaches it.
 */
function fixture(over: Partial<AgentSession> = {}) {
  const requests: AgentReadingRequest[] = [];
  const contexts: CallContext[] = [];
  let settle!: { resolve: (answer: unknown) => void; reject: (error: unknown) => void };
  const reached = Promise.withResolvers<void>();
  const session: AgentSession = {
    calls: callsOf(),
    readOnlyStatements: true,
    readings: [acmereadReading()],
    agentReading: (request, ctx) => {
      requests.push(request);
      contexts.push(ctx);
      reached.resolve();
      return new Promise((resolve, reject) => {
        settle = { resolve: resolve as (answer: unknown) => void, reject };
      });
    },
    ...over,
  };
  return { session, requests, contexts, reached: reached.promise, settle: () => settle };
}

/** Ports that record every late failure, and a promise of the first. */
function portsOf() {
  const late: unknown[] = [];
  const reached = Promise.withResolvers<void>();
  return {
    late,
    lateReached: reached.promise,
    ports: {
      late: (error: unknown) => {
        late.push(error);
        reached.resolve();
      },
    },
  };
}

/** What `work` rejected with. */
async function rejection(work: Promise<unknown>): Promise<unknown> {
  try {
    await work;
  } catch (error) {
    return error;
  }
  throw new Error("The call was expected to fail, and it answered.");
}

describe("agentReadingCall", () => {
  test("agentReadingCall refuses before the call, called false, and never calls the package", async () => {
    const aborted = new AbortController();
    aborted.abort(new Error("gone"));
    const control = "\u202e";
    const cases: [string, Partial<AgentSession>, AgentReadingRequest, CallContext, string][] = [
      ["a passed deadline", {}, requestOf(), contextOf(new AbortController(), Date.now() - 1), "call-deadline-passed"],
      ["an aborted signal", {}, requestOf(), contextOf(aborted), "call-signal-aborted"],
      ["a reading not offered", { calls: callsOf("not-offered") }, requestOf(), contextOf(), "facet-not-offered"],
      ["no agent segment", { calls: callsOf(null) }, requestOf(), contextOf(), "facet-not-offered"],
      [
        "a session not opened read-only to be sent statements",
        { readOnlyStatements: false },
        requestOf(),
        contextOf(),
        "request-reading-session-not-read-only",
      ],
      [
        "a reading the session does not state",
        {},
        requestOf({ reading: "gauge" }),
        contextOf(),
        "request-reading-not-stated",
      ],
      ["an engine granted no reading", { readings: [] }, requestOf(), contextOf(), "request-reading-not-stated"],
      [
        "an input key the reading does not state",
        {},
        requestOf({ input: { space: "a", [randomUUID()]: "x" } }),
        contextOf(),
        "request-input-key-not-stated",
      ],
      [
        "a value outside its kind",
        {},
        requestOf({ input: { space: "Not_A_Label" } }),
        contextOf(),
        "request-input-value-refused",
      ],
      [
        "a text with a bidi format character",
        {},
        requestOf({ input: { space: "a", filter: `a${control}b` } }),
        contextOf(),
        "request-input-character-refused",
      ],
    ];
    for (const [name, over, request, ctx, rule] of cases) {
      const fx = fixture(over);
      // oxlint-disable-next-line no-await-in-loop -- one refused call at a time.
      const record = await agentReadingCall(fx.session, request, ctx, portsOf().ports);
      if (record.kind !== "refused") throw new Error(`${name}: the call answered ${record.kind}`);
      expect([name, record.called, record.refusals.map((refusal): string => refusal.rule)]).toEqual([
        name,
        false,
        [rule],
      ]);
      expect([name, fx.requests.length]).toEqual([name, 0]);
      // Nothing was frozen for a call never made.
      expect([name, Object.isFrozen(request)]).toEqual([name, false]);
    }
  });

  test("agentReadingCall answers the package's reading as the SDK's check reads it, and refuses any other form after the call", async () => {
    // Rows, by reference, on a context and a request frozen in place, the context's services by reference.
    const fx = fixture();
    const ctx = contextOf();
    const signal = ctx.signal;
    const request = requestOf();
    const running = agentReadingCall(fx.session, request, ctx, portsOf().ports);
    const rows = { kind: "rows", columns: [{ name: "widget", type: "text" }], rows: [[randomUUID()], [null]] };
    fx.settle().resolve(rows);
    const answered = await running;
    expect(answered).toEqual({ kind: "answered", answer: rows } as never);
    if (answered.kind !== "answered") return;
    expect(answered.answer).toBe(rows as never);
    expect(fx.requests).toEqual([request]);
    expect(fx.requests[0]).toBe(request);
    expect(Object.isFrozen(request)).toBe(true);
    expect(Object.isFrozen(request.input)).toBe(true);
    expect(fx.contexts).toEqual([ctx]);
    expect(Object.isFrozen(ctx)).toBe(true);
    expect([ctx.signal, ctx.env]).toEqual([signal, NO_ENV]);

    // A declared refusal, and rows past the request's maxRows as Studio's frozen over-ceiling.
    const answerOf = async (answer: unknown, sent = requestOf()) => {
      const call = fixture();
      const pending = agentReadingCall(call.session, sent, contextOf(), portsOf().ports);
      await call.reached;
      call.settle().resolve(answer);
      return pending;
    };
    // A declared refusal answered with the row the reading states for its code.
    const declared = { kind: "refused", code: "SAMPLER_OFFLINE" };
    const refusal = acmereadReading().refusals.find(({ code }) => code === declared.code);
    expect(refusal).toBeDefined();
    expect(await answerOf(declared)).toEqual({ kind: "answered", answer: { ...declared, refusal } } as never);
    const over = await answerOf(
      { kind: "rows", columns: [{ name: "w" }], rows: [[1], [2]] },
      requestOf({ maxRows: 1 }),
    );
    expect(over).toEqual({ kind: "answered", answer: { kind: "over-ceiling" } });
    if (over.kind === "answered") expect(Object.isFrozen(over.answer)).toBe(true);

    // Any other form: refused, called, by rule and pointer, never by value.
    const planted = randomUUID();
    const unreadable = (pointer: string) => ({
      kind: "refused",
      called: true,
      refusals: [{ rule: "agent-reading-answer-unreadable", pointer }],
    });
    const undeclared = await answerOf({ kind: "refused", code: planted });
    expect(undeclared).toEqual(unreadable("/code") as never);
    expect(JSON.stringify(undeclared)).not.toContain(planted);
    expect(await answerOf({ kind: planted })).toEqual(unreadable("/kind") as never);
    expect(await answerOf({ kind: "rows", columns: [{ name: "w" }], rows: [planted] })).toEqual(
      unreadable("/rows/0") as never,
    );

    // The package's error passes by reference.
    const failing = fixture();
    const error = new Error(randomUUID());
    const failed = agentReadingCall(failing.session, requestOf(), contextOf(), portsOf().ports);
    await failing.reached;
    failing.settle().reject(error);
    expect(await rejection(failed)).toBe(error);

    // A session that offers the reading and binds no function is the host's defect, the package never reached.
    const unbound = fixture({ agentReading: undefined });
    const defect = await rejection(agentReadingCall(unbound.session, requestOf(), contextOf(), portsOf().ports));
    expect((defect as Error).message).toBe(
      "The session offers agent.reading and has no reading function, a defect of the host's session.",
    );
  });

  test("a stopped agent reading answers the signal's reason, settles once the package settles, and reports a late failure once", async () => {
    const stopping = fixture();
    const controller = new AbortController();
    const recorder = portsOf();
    const pending = agentReadingCall(stopping.session, requestOf(), contextOf(controller), recorder.ports);
    await stopping.reached;
    const reason = new Error("stop");
    controller.abort(reason);
    const stopped = await pending;
    if (stopped.kind !== "stopped") throw new Error(`the call answered ${stopped.kind}`);
    expect(stopped.reason).toBe(reason);
    const late = new Error(randomUUID());
    stopping.settle().reject(late);
    await stopped.settled;
    await recorder.lateReached;
    expect(recorder.late).toEqual([late]);

    // An answer after the stop is dropped, and nothing reaches the late port.
    const dropping = fixture();
    const dropController = new AbortController();
    const dropRecorder = portsOf();
    const dropPending = agentReadingCall(dropping.session, requestOf(), contextOf(dropController), dropRecorder.ports);
    await dropping.reached;
    dropController.abort(new Error("stop"));
    const dropped = await dropPending;
    if (dropped.kind !== "stopped") throw new Error(`the call answered ${dropped.kind}`);
    dropping.settle().resolve({ kind: "over-ceiling" });
    await dropped.settled;
    expect(dropRecorder.late).toEqual([]);
  });
});
