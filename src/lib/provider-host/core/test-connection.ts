/**
 * The host's Test Connection check call, part of the provider host core.
 *
 * `testConnectionCheckCall` makes one `testConnection.check` call on a session and answers a record of how it ended. It
 * is checked before it is made: `checkCallStart` refuses a call whose deadline passed or whose signal aborted, then
 * `checkTestConnectionFacet` a session that does not offer the check, each answered as a record, `called` false, and
 * the package is never called. Then the context is frozen in place (`freezeContext`), so the caller builds it fresh for
 * each call.
 *
 * The call is waited for with `awaitWithin` until the context's signal. Its answer is read once with
 * `checkTestConnectionAnswer` and answered as Studio's own frozen copy of the cautions, so nothing the package keeps a
 * reference to is read after the check; an answer outside the form is refused as a record, `called` true, each refusal
 * naming its rule and its pointer, never a value. A wait the signal ends answers a stop, the signal's reason by
 * reference, and `settled`, which resolves once the call the host stopped waiting for has settled either way; a failure
 * after the stop reaches `ports.late` once and a later answer is dropped, so no promise the host stopped waiting for is
 * left without a handler. A package's error passes by reference.
 *
 * Only Test Connection makes this call (src/lib/api/test-connection.ts): the core holds no rule of when, and keeps no
 * module state. It reads the core's call machinery from the console calls (./console): `refusedBefore`, `stoppedBy`,
 * `lateFailure`, `settledOf` and `startCall`, one definition for every call the core makes.
 */
import {
  awaitWithin,
  type CallContext,
  type CheckCaution,
  checkCallStart,
  checkTestConnectionAnswer,
  checkTestConnectionFacet,
  freezeContext,
  type TestConnectionCheckAnswer,
} from "@libredb/provider-sdk/calls";
import type { ComposedCalls } from "@libredb/provider-sdk/manifest";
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
 * One session as the host core calls its Test Connection check: its calls, and its check function with the handle
 * already bound, present exactly where its calls offer the check.
 */
export interface TestConnectionSession {
  readonly calls: ComposedCalls;
  testConnectionCheck?(ctx: CallContext): Promise<TestConnectionCheckAnswer>;
}

/** How a check call ended: answered with Studio's copy of the cautions, refused before or after the call, or stopped. */
export type TestConnectionCheckRecord =
  | RefusedRecord
  | StoppedRecord
  | { readonly kind: "answered"; readonly cautions: readonly CheckCaution[] };

/** The session's check; a host defect when the session offers it and holds no function for it. */
function sessionCheck(session: TestConnectionSession, ctx: CallContext): Promise<TestConnectionCheckAnswer> {
  if (session.testConnectionCheck === undefined) {
    throw new Error(
      "The session offers testConnection.check and has no check function, a defect of the host's session.",
    );
  }
  return session.testConnectionCheck(ctx);
}

/**
 * One `testConnection.check` call on `session`: checked, the facet included, frozen, waited for until `ctx.signal`, its
 * answer read by `checkTestConnectionAnswer` and answered as a record with Studio's frozen copy of the cautions, or
 * refused, `called` true, when it is outside the form. A failure after the wait ended reaches `ports.late` once, and a
 * later answer is dropped.
 *
 * @throws The package's error by reference, or a host defect when the session offers the check and holds no function.
 */
export async function testConnectionCheckCall(
  session: TestConnectionSession,
  ctx: CallContext,
  ports: Pick<HostCallPorts, "late">,
): Promise<TestConnectionCheckRecord> {
  for (const check of [() => checkCallStart(ctx), () => checkTestConnectionFacet(session.calls, "check")]) {
    const refusals = check();
    if (refusals.length > 0) return refusedBefore(refusals, ctx);
  }
  freezeContext(ctx);
  const running = startCall(() => sessionCheck(session, ctx));
  let answer: unknown;
  try {
    answer = await awaitWithin(running, ctx.signal, lateFailure(ctx, ports.late));
  } catch (error) {
    if (!stoppedBy(ctx, error)) throw error;
    return { kind: "stopped", reason: error, settled: settledOf(running) };
  }
  const check = checkTestConnectionAnswer(answer);
  if (check.kind === "refused") return { kind: "refused", called: true, refusals: check.refusals };
  return { kind: "answered", cautions: check.answer.cautions };
}

/** The Test Connection calls one host core holds. */
export interface TestConnectionCalls {
  readonly testConnectionCheckCall: typeof testConnectionCheckCall;
}
