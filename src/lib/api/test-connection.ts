import {
  type CheckCaution,
  cautionText,
  checkTestConnectionFacet,
  TEST_CONNECTION_CHECK_BUDGET_MS,
} from "@libredb/provider-sdk/calls";
import { contextOn, withCallContext } from "@/lib/api/editor-query";
import { type OneShotWithin, withOneShotSession } from "@/lib/api/one-shot-session";
import { isPackageFailure, logPackageDefect, packageFailureAnswer } from "@/lib/api/package-errors";
import { type HealthWithin, readSessionHealthWithin } from "@/lib/api/provider-monitoring";
import { errorCode, errorKind } from "@/lib/db/error-record";
import { waitedSeconds } from "@/lib/db/errors";
import type { OpenedPackageSession } from "@/lib/provider-host/open-engine";
import {
  connectionTextScrub,
  type ProviderTextScrub,
  scrubProviderText,
  scrubProviderWarnings,
  withheldProviderError,
  withholdProviderError,
} from "@/lib/db/operations/provider-text";
import type { EngineConnection, EngineRecord } from "@/lib/db/server-catalog";
import type { EditorExecutionContext } from "@/lib/db/types";
import { logger } from "@/lib/logger";
import { hostCore } from "@/lib/provider-host/instance";
import type { QueryWarning } from "@/lib/types";

/*
 * TEST CONNECTION, WITH NO NEXT IN IT.
 *
 * Two callers share this one implementation: `POST /api/db/test-connection`
 * (`src/app/api/db/test-connection/route.ts`) and the VS Code extension's backend child, whose
 * `connection/test` runs the same steps. Each caller keeps what only it has: the route its session
 * guard, `resolveServedConnection` and the execution context it derives from the session; and each
 * classifies a rejection itself.
 * Both hand it the connection and the server catalog's record of its engine, and it runs one test
 * for every record: what differs between engines is read from the record's offers and grants, never
 * from who serves the engine. Both refuse first what the connection dialog refuses, through the same
 * field rule module (`connectionFieldRefusal` in src/lib/db/connection-field-rules.ts) over the
 * record's field rules.
 *
 * A provider package's engine answers its cautions from two places, both read only here and in the published library's
 * session-backed provider: the declared cautions its open named (`packageCautions`), and the cautions its package's
 * Test Connection check answers (`packageCheckCautions`), a call Studio makes on no other path.
 */

export { ONE_SHOT_STATEMENT_TIMEOUT_MS as TEST_CONNECTION_STATEMENT_TIMEOUT_MS } from "@/lib/api/one-shot-session";

/** The caution shown in place of a provider package's Test Connection checks that did not finish. */
const CHECKS_DID_NOT_FINISH =
  "The extra checks Test Connection runs for this connection did not finish, so a caution they would give may be missing.";

/** What a test that connected answers: a health read with its latency, or a degraded success. */
export type TestConnectionAnswer =
  | { success: true; message: "Connection successful"; latency: number; warnings?: QueryWarning[] }
  | { success: true; degraded: true; message: string; warnings?: QueryWarning[] };

/**
 * The cautions a provider package's open answered on `opened`, the session this test opened:
 * none where it answered none; each named caution's declared sentence with its counts (`cautionText`),
 * in the order the open named them; and, for a list the host core refused at open, the package's defect logged once
 * naming each rule (`logPackageDefect`) and Studio's caution that a check did not finish in its place. The caller passes them through core's scrub as every caution. The
 * published library's session-backed provider answers its `testConnectionWarnings` with them too, before the cautions of
 * the package's Test Connection check (`packageCheckCautions`; src/lib/provider-host/session-backed-provider.ts).
 */
export function packageCautions(opened: OpenedPackageSession, scrub: ProviderTextScrub, route: string): QueryWarning[] {
  const checked = opened.cautions;
  if (checked === undefined) return [];
  if (checked.kind === "named") return checked.named.map((named) => ({ message: cautionText(named) }));
  logPackageDefect("open", checked.refusals, scrub, route);
  return [{ message: CHECKS_DID_NOT_FINISH }];
}

/** The sentence Studio shows in place of the cautions of a check whose engine's record grants it no words of its own. */
function withheldCautionsSentence(count: number): string {
  return count === 1
    ? "The provider package's Test Connection check gave 1 caution; the server's log holds its words."
    : `The provider package's Test Connection check gave ${count} cautions; the server's log holds their words.`;
}

/**
 * The warnings a client receives for `cautions`, what a package's Test Connection check answered, by how `engine`'s
 * record grants the package its own words (`grants.ownWords`): each caution's text where they are `"scrubbed"`, which
 * the caller passes through core's scrub as every caution; and where they are `"code-only"`, Studio's one sentence
 * naming their count, each caution logged once at warn level with its id and its text through core's scrub. None for
 * none.
 */
function checkCautionsByGrant(
  cautions: readonly CheckCaution[],
  engine: EngineRecord,
  scrub: ProviderTextScrub,
  route: string,
): QueryWarning[] {
  if (engine.grants.ownWords === "scrubbed") return cautions.map((caution) => ({ message: caution.text }));
  for (const caution of cautions) {
    logger.warn("A provider package's Test Connection check gave a caution", {
      route,
      engine: engine.id,
      ...(caution.id !== undefined && { id: caution.id }),
      caution: scrubProviderText(scrub, caution.text),
    });
  }
  return cautions.length === 0 ? [] : [{ message: withheldCautionsSentence(cautions.length) }];
}

/**
 * The cautions of the Test Connection check of `opened`'s package, `engine`'s, where its session offers one, and none
 * where it offers none: called once, after the open and on its session, before the health read. Its context carries
 * the members of every call on the session (`contextOn`: the package's environment and the session's socket egress
 * service), its deadline the earlier of `budgetMs` from the call, `TEST_CONNECTION_CHECK_BUDGET_MS` unless a test
 * passes another, and `outer.deadline`, the deadline of the wait the caller already holds, whose signal its signal
 * follows; a library caller holds none.
 *
 * The answer, by how the engine's record grants the package its own words (`checkCautionsByGrant`): the check's
 * cautions in the order it answered them. Its contract is cautions, never an error, so every other outcome is the
 * package's defect or Studio's, and the test stays a success: one Studio caution that a check did not finish
 * (`CHECKS_DID_NOT_FINISH`), never a text of the package's, and one error line naming the route, the engine and the
 * kind: `timed-out` for a check its own bound stopped, `threw` for a throw, its words through core's scrub
 * (`withholdProviderError`) and its author named, and `malformed` for an answer the host core refused, logged as the
 * package's defect naming each rule (`logPackageDefect`). A stop or a refusal because `outer`'s signal aborted answers
 * none, since the caller then answers its own deadline error. A check that fails after Studio stopped waiting is logged
 * by kind and code, never its text.
 */
export async function packageCheckCautions(
  opened: OpenedPackageSession,
  engine: EngineRecord,
  scrub: ProviderTextScrub,
  route: string,
  outer?: { readonly deadline: number; readonly signal: AbortSignal },
  budgetMs: number = TEST_CONNECTION_CHECK_BUDGET_MS,
): Promise<QueryWarning[]> {
  const { session } = opened;
  if (checkTestConnectionFacet(session.calls, "check").length > 0) return [];
  // Taken before the call, so a host core not yet installed throws here by name.
  const core = hostCore();
  const deadline = Math.min(Date.now() + budgetMs, outer?.deadline ?? Number.POSITIVE_INFINITY);
  let record: Awaited<ReturnType<typeof core.testConnectionCheckCall>>;
  try {
    record = await withCallContext(deadline, outer?.signal, opened, (ctx) =>
      core.testConnectionCheckCall(session, ctx, {
        late: (error) =>
          logger.warn("A provider package's Test Connection check failed after Studio stopped waiting", {
            route,
            engine: engine.id,
            kind: errorKind(error),
            code: errorCode(error),
          }),
      }),
    );
  } catch (error) {
    if (outer?.signal.aborted) return [];
    logger.error("A provider package's Test Connection check did not finish", withholdProviderError(scrub, error), {
      route,
      engine: engine.id,
      kind: "threw",
      author: isPackageFailure(error) ? "package" : "studio",
    });
    return [{ message: CHECKS_DID_NOT_FINISH }];
  }
  if (record.kind === "answered") return checkCautionsByGrant(record.cautions, engine, scrub, route);
  if (outer?.signal.aborted) return [];
  if (record.kind === "refused" && record.called) {
    logPackageDefect("Test Connection check", record.refusals, scrub, route, { engine: engine.id, kind: "malformed" });
    return [{ message: CHECKS_DID_NOT_FINISH }];
  }
  logger.error("A provider package's Test Connection check did not finish", undefined, {
    route,
    engine: engine.id,
    kind: "timed-out",
  });
  return [{ message: CHECKS_DID_NOT_FINISH }];
}

/**
 * `warnings` with Studio's caution that a check did not finish shown once: the open's cautions and the package's check
 * each answer it for a failure of their own, and one sentence tells the user what both would. The published library's
 * session-backed provider answers its `testConnectionWarnings` through it too.
 */
export function studioCautionOnce(warnings: readonly QueryWarning[]): QueryWarning[] {
  const first = warnings.findIndex((warning) => warning.message === CHECKS_DID_NOT_FINISH);
  return warnings.filter((warning, index) => warning.message !== CHECKS_DID_NOT_FINISH || index === first);
}

/** The test's sentence for a test its engine's connect budget of `budgetMs` ended. */
function testDeadlineSentence(budgetMs: number): string {
  return `The connection test got no answer within ${waitedSeconds(budgetMs)}: check the address, the port, the network path and that the server is running.`;
}

/**
 * The sentence of a health read that failed: the error `packageFailureAnswer` answers for it (./package-errors), which
 * logs a package's failure once, read by how the engine's own words reach the client (`grants.ownWords`). Where they
 * are `"scrubbed"` its message passes core's scrub; where they are `"code-only"` a package's failure answers Studio's
 * sentence, naming its code or the rules of an answer the core refused, and any other failure, Studio's own, is raised
 * as `packageFailureAnswer` answered it.
 */
function healthFailureSentence(engine: EngineRecord, error: unknown, scrub: ProviderTextScrub, route: string): string {
  const answered = packageFailureAnswer(engine, "health", error, scrub, route);
  if (engine.grants.ownWords === "scrubbed") {
    const withheld = withheldProviderError(scrub, answered);
    return withheld?.message ?? (answered instanceof Error ? answered.message : String(answered));
  }
  if (!isPackageFailure(error)) throw answered;
  return (answered as Error).message;
}

/**
 * Connects to `connection`, of the engine `engine` records, once, reads its health and closes it: one test for every
 * engine the server serves, inside the frame of a session opened once (`withOneShotSession`, ./one-shot-session), which
 * holds the field rules, the budget from `now`, the SSH tunnel, the open under `execution` and its failure's answer,
 * and the close. `route` is the label every log line carries, and `failure.logged` is the frame's own, which the route
 * passes to `createErrorResponse`.
 *
 * What the test does with the session it opened, each step read from the record:
 * - the cautions, where the record offers them (`offers.testCautions`), read only from what this test opened: the
 *   declared cautions a package's open named (`packageCautions`) followed by the cautions of its
 *   package's Test Connection check (`packageCheckCautions`), called once on the session this test opened, before the
 *   health read, under the earlier of `checkBudgetMs` and the test's deadline, Studio's caution that a check did not
 *   finish shown once whichever of them failed;
 * - the words of a health failure, answered by `packageFailureAnswer` (./package-errors), which logs a package's once
 *   as the package's, and read by `grants.ownWords`: `"scrubbed"`, its sentence passes core's scrub of `connection`;
 *   `"code-only"`, a package's is answered with Studio's sentence naming its code, or, for a health answer the host
 *   core refused (`checkHealthAnswer`), naming the rules it broke as the package's defect, while Studio's own failure
 *   is raised as itself.
 * The health read is one host core health call (`readSessionHealthWithin`, src/lib/api/provider-monitoring.ts)
 * on the session the test holds, on the test's own deadline and its deadline signal; a health
 * failure after that deadline is logged by kind and code. At that deadline the test rejects with a `ConnectionError`
 * naming the budget, never a caution or a degraded success.
 *
 * Every provider text the answer carries passes core's scrub of `connection` (`connectionTextScrub`): a caution field
 * and the health failure's sentence that hold a credential of the connection are withheld.
 *
 * @throws {DatabaseConfigError} When a field rule or an open check refuses the connection.
 * @throws {ConnectionError} When the open failed or the deadline ended the test.
 */
export async function testConnection(
  connection: EngineConnection,
  engine: EngineRecord,
  execution: EditorExecutionContext,
  route: string,
  failure: { logged: boolean },
  now: number = Date.now(),
  checkBudgetMs: number = TEST_CONNECTION_CHECK_BUDGET_MS,
): Promise<TestConnectionAnswer> {
  const scrub = connectionTextScrub(connection, undefined, "any");
  const test = async (
    held: OpenedPackageSession,
    _effective: EngineConnection,
    { deadline, signal, expired }: OneShotWithin,
  ): Promise<TestConnectionAnswer> => {
    /*
      The cautions, read only from what this test opened, and only where the record offers them
      (`offers.testCautions`). A connect can succeed onto something other than what was asked for, and the
      server's own caution is the only sign: a wire-compatible server opened a session on a database
      that does not exist and said so in a startup notice (#1401). Carried on both
      answers below, so a plain "Connection successful" no longer hides it.
      A package's open named its declared cautions, read from the session it answered (`packageCautions`),
      and its package's Test Connection check answers the rest (`packageCheckCautions`).
    */
    let cautions: QueryWarning[] = [];
    if (engine.offers.testCautions) {
      const named = packageCautions(held, scrub, route);
      const checked = await packageCheckCautions(held, engine, scrub, route, { deadline, signal }, checkBudgetMs);
      // A deadline that passed during the check is the test's answer, never a caution.
      if (signal.aborted) throw expired();
      cautions = scrubProviderWarnings(scrub, studioCautionOnce([...named, ...checked]));
    }
    const warnings = cautions.length > 0 ? { warnings: cautions } : {};

    /*
      The health read is a SECOND fact, and conflating the two is the defect this
      replaced: health is the richest surface a provider has, so a failure
      here is worth telling the user about - but it is not the connection.

      Measured 2026-08-24 against a wire-compatible server: eight of its
      provider's surfaces answered and `getHealth()` threw, because the server lacks
      a catalog the health read names. The route answered
      `success: false`, the dialog gates its save on that answer, and a connection
      to that server could not be created at all. Other wire-compatible servers sit on the
      same gate for reasons of their own.

      So a health failure after a successful connect is reported as a degraded
      success, carrying the server's own sentence where the record's own words pass
      core's scrub, and Studio's sentence naming its code where they do not. `latency`
      is omitted with it: the elapsed time of a read that failed is not a round trip.
    */
    const startTime = Date.now();
    // Started outside the `try` below: a host core not yet installed throws here by name, never a degraded success.
    const core = hostCore();
    const reading = readSessionHealthWithin(
      core,
      held.session,
      contextOn(deadline, signal, held.env, held.socketEgress),
      route,
    );
    let health: HealthWithin;
    try {
      health = await reading;
    } catch (healthError) {
      return {
        success: true,
        degraded: true,
        message: `Connected, but this server answered no health data: ${healthFailureSentence(engine, healthError, scrub, route)}`,
        ...warnings,
      };
    }
    // The deadline is the test's answer, never a degraded success.
    if (health.kind === "ended") throw expired();
    const latency = Date.now() - startTime;

    return {
      success: true,
      message: "Connection successful",
      latency,
      ...warnings,
    };
  };
  return await withOneShotSession(
    connection,
    engine,
    execution,
    {
      route,
      failure,
      deadlineSentence: testDeadlineSentence,
      closeWarning: "Test Connection's session of a provider package did not close",
      now,
    },
    test,
  );
}
