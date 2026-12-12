/**
 * The host's Test Connection check call, part of the provider host core.
 *
 * `testConnectionCheckCall` makes one `testConnection.check` call on a session and answers a record of how it ended. It
 * is checked before it is made: `checkCallStart` refuses a call whose deadline passed or whose signal aborted, then a
 * session that does not offer the check is refused as `checkTestConnectionFacet` refused its calls when the session was
 * bound (`testConnectionCheckMember`), each answered as a record, `called` false, and the package is never called. Then the context is frozen in place (`freezeContext`), so the caller builds it fresh for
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
  type CallRefusal,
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
 * A session's Test Connection check: offered, with its function, the handle already bound; or not offered, with the
 * refusals `checkTestConnectionFacet` answered for the session's calls.
 */
export type TestConnectionCheckMember =
  | {
      readonly offered: true;
      readonly call: (ctx: CallContext) => Promise<TestConnectionCheckAnswer>;
    }
  | { readonly offered: false; readonly refusals: readonly CallRefusal[] };

/**
 * The Test Connection check of a session whose calls are `calls`: `call` where they offer it, and otherwise the
 * refusals `checkTestConnectionFacet` answers for them, so a session holds its function exactly where it offers it.
 * Frozen.
 */
export function testConnectionCheckMember(
  calls: ComposedCalls,
  call: (ctx: CallContext) => Promise<TestConnectionCheckAnswer>,
): TestConnectionCheckMember {
  const refusals = checkTestConnectionFacet(calls, "check");
  return refusals.length === 0
    ? Object.freeze({ offered: true as const, call })
    : Object.freeze({ offered: false as const, refusals: Object.freeze([...refusals]) });
}

/** One session as the host core calls its Test Connection check: its calls, and its check (`testConnectionCheckMember`). */
export interface TestConnectionSession {
  readonly calls: ComposedCalls;
  readonly testConnectionCheck: TestConnectionCheckMember;
}

/** How a check call ended: answered with Studio's copy of the cautions, refused before or after the call, or stopped. */
export type TestConnectionCheckRecord =
  | RefusedRecord
  | StoppedRecord
  | { readonly kind: "answered"; readonly cautions: readonly CheckCaution[] };

/**
 * One `testConnection.check` call on `session`: checked, the facet included, frozen, waited for until `ctx.signal`, its
 * answer read by `checkTestConnectionAnswer` and answered as a record with Studio's frozen copy of the cautions, or
 * refused, `called` true, when it is outside the form. A failure after the wait ended reaches `ports.late` once, and a
 * later answer is dropped.
 *
 * @throws The package's error by reference.
 */
export async function testConnectionCheckCall(
  session: TestConnectionSession,
  ctx: CallContext,
  ports: Pick<HostCallPorts, "late">,
): Promise<TestConnectionCheckRecord> {
  const started = checkCallStart(ctx);
  if (started.length > 0) return refusedBefore(started, ctx);
  const member = session.testConnectionCheck;
  if (!member.offered) return refusedBefore(member.refusals, ctx);
  freezeContext(ctx);
  const running = startCall(() => member.call(ctx));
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
