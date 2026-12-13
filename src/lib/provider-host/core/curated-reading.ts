/**
 * The host's agent reading call, part of the provider host core.
 *
 * `agentReadingCall` makes one `agent.reading` call on a session, one curated reading its engine's statement language
 * states, and answers a record of how it ended. The reading's input is the model's and reaches the engine, so the call
 * is checked before it is made, in this order, each refusal answered as a record, `called` false, and the package never
 * called: `checkCallStart` refuses a call whose deadline passed or whose signal aborted, `checkAgentFacet` a session
 * that does not offer the reading, `checkAgentReadingSession` a session not opened under the read-only policy to be
 * sent statements, and `checkAgentReadingRequest` a request for a reading the session's readings do not state, the
 * readings its engine's register row granted (`AgentSession.readings`), or with an input outside the reading's fields.
 * Then the context and the request are frozen in place, `freezeContext` and `freezeData`, so the caller builds both
 * fresh for each call.
 *
 * The call is waited for with `awaitWithin` until the context's signal. Its answer is read once with
 * `checkAgentReadingAnswer` against the request and the reading it names: rows by reference, a declared refusal with the
 * row the reading states for its code, rows past the request's `maxRows` as Studio's own frozen `over-ceiling` before
 * any row is read, and any other form refused as a record, `called` true, each refusal naming its rule and its pointer, never a value. Past the
 * check the answer is the session's own, by reference, read under operator trust, as the tree call reads its answer. A
 * wait the signal ends answers a stop, the signal's reason by reference, and `settled`, which resolves once the call
 * the host stopped waiting for has settled either way; a failure after the stop reaches `ports.late` once and a later
 * answer is dropped, so no promise the host stopped waiting for is left without a handler. A package's error passes by
 * reference.
 *
 * Its caller is the agent reading facade (`runAgentReading` in src/lib/api/agent-reading.ts): the core holds no rule of
 * when a reading is taken, and keeps no module state. It reads the core's call machinery from the console calls
 * (./console): `refusedBefore`, `stoppedBy`, `lateFailure`, `settledOf` and `startCall`, one definition for every call
 * the core makes, and constructs no class.
 */
import {
  type AgentReadingAnswer,
  type AgentReadingRequest,
  awaitWithin,
  type CallContext,
  checkAgentFacet,
  checkAgentReadingAnswer,
  checkAgentReadingRequest,
  checkAgentReadingSession,
  checkCallStart,
  type DeclaredAgentReadingAnswer,
  freezeContext,
  freezeData,
} from "@libredb/provider-sdk/calls";
import type { ComposedAgentCuratedReading, ComposedCalls } from "@libredb/provider-sdk/manifest";
import {
  type HostCallPorts,
  lateFailure,
  type RefusedRecord,
  refusedBefore,
  type StoppedRecord,
  settledOf,
  startCall,
  stoppedBy,
} from "./console";

/**
 * One session as the host core calls its curated readings: its calls, whether it was opened under the read-only policy
 * to be sent statements, the curated readings its engine's register row granted it, none where it granted none, and its
 * reading function with the handle already bound, present exactly where its calls offer `agent.reading`.
 */
export interface AgentSession {
  readonly calls: ComposedCalls;
  readonly readOnlyStatements: boolean;
  readonly readings: readonly ComposedAgentCuratedReading[];
  agentReading?(request: AgentReadingRequest, ctx: CallContext): Promise<AgentReadingAnswer>;
}

/**
 * How an agent reading ended: answered with what the SDK's check read, refused before or after the call, or stopped.
 */
export type AgentReadingRecord =
  | RefusedRecord
  | StoppedRecord
  | { readonly kind: "answered"; readonly answer: DeclaredAgentReadingAnswer };

/** The session's reading; a host defect when the session offers it and holds no function for it. */
function sessionReading(
  session: AgentSession,
  request: AgentReadingRequest,
  ctx: CallContext,
): Promise<AgentReadingAnswer> {
  if (session.agentReading === undefined) {
    throw new Error("The session offers agent.reading and has no reading function, a defect of the host's session.");
  }
  return session.agentReading(request, ctx);
}

/**
 * One `agent.reading` call on `session` for `request`: checked, the facet, the session's policy and the request against
 * the session's readings included, frozen, waited for until `ctx.signal`, its answer read by `checkAgentReadingAnswer`
 * against the reading the request names and answered as a record, or refused, `called` true, when it is outside the
 * reading's forms. A failure after the wait ended reaches `ports.late` once, and a later answer is dropped.
 *
 * @throws The package's error by reference, or a host defect when the session offers the reading and holds no function.
 */
export async function agentReadingCall(
  session: AgentSession,
  request: AgentReadingRequest,
  ctx: CallContext,
  ports: Pick<HostCallPorts, "late">,
): Promise<AgentReadingRecord> {
  for (const check of [
    () => checkCallStart(ctx),
    () => checkAgentFacet(session.calls, "reading"),
    () => checkAgentReadingSession(session.readOnlyStatements),
    () => checkAgentReadingRequest(session.readings, request),
  ]) {
    const refusals = check();
    if (refusals.length > 0) return refusedBefore(refusals, ctx);
  }
  // The request check admitted it, so it names a reading the session states.
  const reading = session.readings.find(({ id }) => id === request.reading) as ComposedAgentCuratedReading;
  freezeContext(ctx);
  freezeData(request);
  const running = startCall(() => sessionReading(session, request, ctx));
  let answer: unknown;
  try {
    answer = await awaitWithin(running, ctx.signal, lateFailure(ctx, ports.late));
  } catch (error) {
    if (!stoppedBy(ctx, error)) throw error;
    return { kind: "stopped", reason: error, settled: settledOf(running) };
  }
  const check = checkAgentReadingAnswer(reading, request, answer);
  if (check.kind === "refused") return { kind: "refused", called: true, refusals: check.refusals };
  return { kind: "answered", answer: check.answer };
}

/** The agent calls one host core holds. */
export interface AgentCalls {
  readonly agentReadingCall: typeof agentReadingCall;
}
