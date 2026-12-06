import {
  findOpenSingleWriterProvider,
  isSingleWriterFileOpen,
  openEngineOnce,
  withEngineOneShotTunnel,
} from "@/lib/db/factory";
import {
  type CheckCaution,
  cautionText,
  checkTestConnectionFacet,
  deadlineSignal,
  TEST_CONNECTION_CHECK_BUDGET_MS,
} from "@libredb/provider-sdk/calls";
import { callStudioVersion } from "@/lib/app-version";
import { contextOn } from "@/lib/api/editor-query";
import { isPackageFailure, logPackageDefect, packageFailureAnswer } from "@/lib/api/package-errors";
import { type HealthWithin, readSessionHealthWithin } from "@/lib/api/provider-monitoring";
import { providerMonitoringTarget } from "@/lib/api/session-target";
import { connectionFieldRefusal } from "@/lib/db/connection-field-rules";
import { errorCode, errorKind } from "@/lib/db/error-record";
import { ConnectionError, connectPhase, DatabaseConfigError, markNotSent, waitedSeconds } from "@/lib/db/errors";
import { teardownContractSession } from "@/lib/provider-host/core/contract-session";
import type { OpenedEngine, OpenedPackageSession } from "@/lib/provider-host/open-engine";
import {
  connectionTextScrub,
  type ProviderTextScrub,
  scrubProviderText,
  scrubProviderWarnings,
  withheldProviderError,
  withholdProviderError,
} from "@/lib/db/operations/provider-text";
import { type EngineConnection, type EngineRecord, legacyProviderType } from "@/lib/db/server-catalog";
import type { DatabaseProvider, EditorExecutionContext } from "@/lib/db/types";
import { logger } from "@/lib/logger";
import { hostCore } from "@/lib/provider-host/instance";
import { packageConnectBudget } from "@/lib/provider-host/open-context";
import type { QueryWarning } from "@/lib/types";

/*
 * TEST CONNECTION, WITH NO NEXT IN IT.
 *
 * Two callers share this one implementation: `POST /api/db/test-connection`
 * (`src/app/api/db/test-connection/route.ts`) and the VS Code extension's backend child, whose
 * `connection/test` runs the same steps. Each caller keeps what only it has: the route its session
 * guard, `resolveServedConnection` and the execution context it derives from the session; and each
 * classifies a rejection itself, since a failed connect rejects with the provider's own error.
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

/**
 * The statement timeout Test Connection runs under, in milliseconds, handed to both layouts from one field
 * (`EngineOpen.statementTimeoutMs` in src/lib/provider-host/open-engine.ts): a legacy provider is built with it as its
 * query timeout, and a package's open is handed it as `statementTimeoutMs`, by which the package bounds its connect's
 * waits. It is no deadline: the test still waits its engine's connect budget, and ends nothing at it.
 */
export const TEST_CONNECTION_STATEMENT_TIMEOUT_MS = 10_000;

/** The caution shown in place of a provider's Test Connection checks that rejected. */
const CHECKS_DID_NOT_FINISH =
  "The extra checks Test Connection runs for this connection did not finish, so a caution they would give may be missing.";

/** What a test that connected answers: a health read with its latency, or a degraded success. */
export type TestConnectionAnswer =
  | { success: true; message: "Connection successful"; latency: number; warnings?: QueryWarning[] }
  | { success: true; degraded: true; message: string; warnings?: QueryWarning[] };

/**
 * The cautions of the probes a provider runs only when a user tests the connection (Test
 * Connection or the dialog's Save), or none when it declares no such probes.
 *
 * A rejection is logged through core's scrub (`scrub`), so a text that holds a credential of the
 * connection is logged as the withheld error.
 *
 * The method's contract is cautions, never an error, so a rejection is a defect in the provider
 * and not a fact about the connection: `connect()` already succeeded, and the answer stays a
 * success. The thrown text is logged and not shown, because it was not a caution the provider
 * chose to give, and the user is told in the core's own words that a caution may be missing.
 * A resolution that is not an array is the same defect and gets the same answer.
 *
 * No deadline of its own is put on the call: the test's deadline bounds it, as it bounds
 * the health read below.
 */
async function testConnectionCautions(
  provider: DatabaseProvider,
  route: string,
  scrub: ProviderTextScrub,
): Promise<QueryWarning[]> {
  if (!provider.testConnectionWarnings) return [];
  try {
    const found = await provider.testConnectionWarnings();
    // The published type forbids it, but an untyped implementer can resolve something else,
    // and spreading it outside this try would turn a tested connection into a failed one.
    if (!Array.isArray(found)) throw new TypeError("testConnectionWarnings() resolved a value that is not an array");
    return found;
  } catch (error) {
    logger.error("Test Connection checks rejected", withholdProviderError(scrub, error), {
      route,
      provider: provider.type,
    });
    return [{ message: CHECKS_DID_NOT_FINISH }];
  }
}

/**
 * The cautions a provider package's open answered on `opened`, the session this test opened (docs/providers/CONTRACT.md,
 * clause C-120): none where it answered none; each named caution's declared sentence with its counts (`cautionText`),
 * in the order the open named them; and, for a list the host core refused at open, the package's defect logged once
 * naming each rule (`logPackageDefect`) and Studio's caution that a check did not finish in its place, as for a
 * legacy provider's test-only checks that rejected. The caller passes them through core's scrub as every caution. The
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
  const ctx = contextOn(deadline, deadlineSignal(deadline, outer?.signal), opened.env, opened.socketEgress);
  let record: Awaited<ReturnType<typeof core.testConnectionCheckCall>>;
  try {
    record = await core.testConnectionCheckCall(session, ctx, {
      late: (error) =>
        logger.warn("A provider package's Test Connection check failed after Studio stopped waiting", {
          route,
          engine: engine.id,
          kind: errorKind(error),
          code: errorCode(error),
        }),
    });
  } catch (error) {
    if (outer?.signal.aborted) return [];
    logger.error("A provider package's Test Connection check did not finish", withholdProviderError(scrub, error), {
      route,
      engine: engine.id,
      kind: "threw",
      author: isPackageFailure(engine, error) ? "package" : "studio",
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

/**
 * Settles as `work` does, or rejects with `expired()` when `deadline` aborts first; `work` keeps its handlers, so a
 * late rejection is never a detached one.
 */
function untilDeadline<T>(work: Promise<T>, deadline: AbortSignal, expired: () => ConnectionError): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onDeadline = () => reject(expired());
    if (deadline.aborted) onDeadline();
    else deadline.addEventListener("abort", onDeadline, { once: true });
    void work.then(resolve, reject).finally(() => deadline.removeEventListener("abort", onDeadline));
  });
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
  if (!isPackageFailure(engine, error)) throw answered;
  return (answered as Error).message;
}

/**
 * Connects to `connection`, of the engine `engine` records, once, reads its health and closes it, never caching what
 * it opened: one test for every engine the server serves (docs/providers/CONTRACT.md, clauses C-56, C-107 and C-112).
 *
 * First, before the budget starts, a tunnel opens or anything is opened, `connection` is read by its engine's field
 * rules (`connectionFieldRefusal` over `engine.fieldRules`, src/lib/db/connection-field-rules.ts), the module the
 * connection dialog refuses with before Test Connection and Save post here: a refusal rejects with a
 * `DatabaseConfigError` carrying the rule's sentence, marked `not-sent`, so this path refuses exactly the connections
 * the dialog refuses, with the same sentence, and answers as a provider's own refusal does (clause M-33).
 *
 * `execution` is the editor file-access posture the caller derived (non-admin DuckDB file
 * access): it opens any handle opened here with the right posture and keeps this from borrowing a
 * handle of the other posture below. `route` is the label every log line carries. `failure.logged` is set true when
 * a failure of the open this rejects with was logged here already, as a provider package's (`isPackageFailure`), so a
 * caller that logs the failures it answers writes no second line (the route passes it to `createErrorResponse`).
 *
 * The whole test, the tunnel, the open, the connect, the test-only checks, the health read and the close of a
 * package's session, answers within its engine's connect budget from `now` (`packageConnectBudget`,
 * src/lib/provider-host/open-context.ts; clause C-56). Every step that differs between engines reads the record:
 * - the SSH tunnel, where the record offers one (`offers.sshTunnel`), a legacy engine's or a granted package
 *   engine's: the test runs inside a one-shot tunnel scope (`withEngineOneShotTunnel` in src/lib/db/factory.ts), else
 *   on the connection itself;
 * - the borrow of a legacy handle already holding the connection's file, where the record grants a single-writer
 *   file (`grants.singleWriterFile`), and the read-only open beside a handle or a provider package's session that
 *   holds it and is not lent;
 * - the open, through the factory's one-shot open of any record (`openEngineOnce`), which runs the one ordered open
 *   check before the open, and, where the record offers an SSH tunnel, inside the one-shot tunnel scope after the
 *   tunnel opens: a legacy provider built and not connected, which this connects, or a provider package's connected
 *   session; both are handed `TEST_CONNECTION_STATEMENT_TIMEOUT_MS`, a legacy provider as its query timeout and a
 *   package's open as its context's `statementTimeoutMs`, which bounds the package's connect's waits in its own words
 *   while the test still waits the budget;
 * - the cautions, where the record offers them (`offers.testCautions`), read only from what this test opened, never
 *   from a borrowed handle: a legacy provider's connect warnings and test-only cautions, or the declared cautions a
 *   package's open named (`packageCautions`; docs/providers/CONTRACT.md, clause C-120) followed by the cautions of its
 *   package's Test Connection check (`packageCheckCautions`), called once on the session this test opened, before the
 *   health read, under the earlier of `checkBudgetMs` and the test's deadline, Studio's caution that a check did not
 *   finish shown once whichever of them failed;
 * - a failure of the open: answered by `packageFailureAnswer` (./package-errors), a package's as a not-sent error of
 *   the kind it raised (docs/providers/CONTRACT.md, clause E-9) or else a not-sent connection error, in its own words
 *   through core's scrub where its record grants them (`grants.ownWords` `"scrubbed"`) and in Studio's sentence
 *   naming its code where it does not, a refusal of what its open answered as the package's defect naming its rules, logged once as the package's on both grants, while a legacy provider's failure and Studio's own,
 *   a `DatabaseError` or a host defect of Studio's, are raised as themselves;
 * - the words of a health failure, answered by `packageFailureAnswer` (./package-errors), which logs a package's once
 *   as the package's, and read by `grants.ownWords`: `"scrubbed"`, its sentence passes core's scrub of `connection`;
 *   `"code-only"`, a package's is answered with Studio's sentence naming its code, or, for a health answer the host
 *   core refused (`checkHealthAnswer`), naming the rules it broke as the package's defect, while Studio's own failure
 *   is raised as itself.
 * The health read is one host core health call (`readSessionHealthWithin`, src/lib/api/provider-monitoring.ts; clause
 * C-75) on the session the test holds, a legacy provider's bridged one (`providerMonitoringTarget`,
 * src/lib/api/session-target.ts) or a package's own, on the test's own deadline and its deadline signal; a health
 * failure after that deadline is logged by kind and code. At that deadline it rejects with a `ConnectionError` naming
 * the budget, never a caution or a degraded success: a one-shot tunnel closes at once, a provider this test built is
 * closed once its connect settles, since no provider promises a disconnect during its connect, and one measured there
 * (PostgreSQL, SQL Server) frees nothing sooner, a provider already connected is closed at once, and a package's
 * session the package answers after the stop is closed by the host core. A package's session is closed under a cleanup
 * context, waited for at most the teardown's close deadline (`teardownContractSession` in
 * src/lib/provider-host/core/contract-session.ts), a close that fails or is cut logged by kind and code and never
 * changing the answer.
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
  const type = legacyProviderType(engine);
  const scrub = connectionTextScrub(connection, type, "any");
  const refusal = connectionFieldRefusal(engine.fieldRules, connection);
  if (refusal !== undefined) {
    const refused = new DatabaseConfigError(refusal, type);
    markNotSent(refused);
    throw refused;
  }
  const budget = packageConnectBudget(engine);
  const deadline = deadlineSignal(now + budget);
  let late: ConnectionError | undefined;
  const expired = (): ConnectionError => {
    late ??= new ConnectionError(testDeadlineSentence(budget), type);
    return late;
  };
  const within = <T>(work: Promise<T>): Promise<T> => untilDeadline(work, deadline, expired);
  const test = async (effective: EngineConnection): Promise<TestConnectionAnswer> => {
    // A deadline that passed while the tunnel opened gets nothing opened.
    if (deadline.aborted) throw expired();
    /*
      The handle already holding this connection's file, on an engine whose record grants a single-writer file
      (`grants.singleWriterFile`; #498).

      Building a second provider there does not test the connection - it is refused
      by the exclusive lock the LIVE connection holds, and the route reported that
      as a failed connection test. Since the dialog gates its save on this answer,
      the built-in LibreDB sample could not be edited at all: the modal tested the
      edited copy, hit the sample's own lock, and discarded the edit with a toast
      about a connection error.

      A borrowed handle answers both of this test's questions - the file is open,
      and here is its health - so it is reused. It is NOT this test's to close:
      `own` never holds it, because closing it would close the file under the
      session that opened it.
    */
    const singleWriter = engine.grants.singleWriterFile;
    const borrowed = singleWriter ? findOpenSingleWriterProvider(effective, execution.allowExternalFileAccess) : null;
    /*
      Nothing to borrow, yet the file is open: a legacy handle of the OTHER file-access posture holds it, on an engine
      whose record grants both a single-writer file and the posture's read (non-admin DuckDB file access), or a
      provider package's editor session holds it, under either posture, since a package's session is never lent. A
      second read-write handle here would be the one thing this test must not open: DuckDB's legacy provider
      checkpointed its own view over the file when it closed and removed the write-ahead log under the open handle,
      and DuckDB's package refuses a read-write open under another configuration while a session holds the file. So
      the test asks for the read-only open, with external access off, which is the agent profile's handle: for a
      package, the read-only policy its open is handed (`packageOpenContext` in
      src/lib/provider-host/open-context.ts). It reads the file beside the writer and writes nothing when it closes.
      Windows refused any second handle on a file this process held, so there the test reports that refusal
      (docs/providers/duckdb.md section 3.8).
    */
    const besideWriter = singleWriter && borrowed === null && isSingleWriterFileOpen(effective);
    /**
     * What this test opened and has not closed yet: declared inside the scope so it is always closed before the
     * tunnel it runs over, on the success and the failure path alike. Never a borrowed handle.
     */
    let own: OpenedEngine | null = null;
    /** The connect of a provider this test opened, which a close after the deadline waits for. */
    let connecting: Promise<void> = Promise.resolve();
    /** Closes the provider this test opened, before the answer; a package's session is closed below. */
    const release = async () => {
      const opened = own;
      if (opened?.form !== "provider") return;
      own = null;
      await opened.provider.disconnect();
    };
    try {
      /*
        The cautions, read only from what this test opened: a borrowed handle is the editor's live
        session, not the connection under test. Only where the record offers them (`offers.testCautions`).
        A connect can succeed onto something other than what was asked for, and the
        server's own caution is the only sign: Materialize opens a session on a database
        that does not exist and says so in a startup NOTICE (#1401). Carried on both
        answers below, so a plain "Connection successful" no longer hides it.
        Then the probes a provider runs only for this click (Test Connection or the dialog's
        Save, which posts to the route too), after connectWarnings()'s cautions. A package's open
        named its declared cautions instead, read from the session it answered (`packageCautions`),
        and its package's Test Connection check answers the rest (`packageCheckCautions`).
      */
      let cautions: QueryWarning[] = [];
      let held: OpenedEngine;
      if (borrowed) {
        held = { form: "provider", provider: borrowed };
      } else {
        try {
          held = await openEngineOnce(
            effective,
            engine,
            besideWriter ? { readOnly: true } : execution,
            { deadline: now + budget, signal: deadline },
            {},
            TEST_CONNECTION_STATEMENT_TIMEOUT_MS,
          );
        } catch (error) {
          // The deadline is the test's answer; a stop it caused is no failure of the engine's.
          if (deadline.aborted) throw expired();
          failure.logged = isPackageFailure(engine, error);
          throw packageFailureAnswer(engine, "open", error, scrub, route);
        }
        own = held;
        // A deadline that passed meanwhile gets no connect started, and what was opened is closed below.
        if (deadline.aborted) throw expired();
        if (held.form === "provider") {
          const opened = held.provider;
          // The connection itself: every provider's connect() reaches the server and is
          // refused by a wrong host, port, credential or database - the SQL ones borrow a
          // pooled client, and the HTTP ones send a probe statement. So a connect that
          // returns is the fact this test exists to establish. A package's open connected already.
          // A deadline met here is a ConnectionError naming the wait (connectPhase), never the query sentence.
          connecting = connectPhase(() => opened.connect());
          await within(connecting);
          if (engine.offers.testCautions) {
            cautions = scrubProviderWarnings(scrub, [
              ...(opened.connectWarnings?.() ?? []),
              ...(await within(testConnectionCautions(opened, route, scrub))),
            ]);
          }
        } else if (engine.offers.testCautions) {
          const named = packageCautions(held, scrub, route);
          const checked = await packageCheckCautions(
            held,
            engine,
            scrub,
            route,
            { deadline: now + budget, signal: deadline },
            checkBudgetMs,
          );
          // A deadline that passed during the check is the test's answer, never a caution.
          if (deadline.aborted) throw expired();
          cautions = scrubProviderWarnings(scrub, studioCautionOnce([...named, ...checked]));
        }
      }
      const warnings = cautions.length > 0 ? { warnings: cautions } : {};

      /*
        The health read is a SECOND fact, and conflating the two is the defect this
        replaced: health is the richest surface a provider has, so a failure
        here is worth telling the user about - but it is not the connection.

        Measured 2026-08-24 against scylladb/scylla:2026.2.4: eight of the Cassandra
        provider's surfaces answer and `getHealth()` threw `Keyspace system_views does
        not exist`, because ScyllaDB has no such keyspace. The route answered
        `success: false`, the dialog gates its save on that answer, and a ScyllaDB
        connection could not be created at all. StarRocks and SingleStore sit on the
        same gate for reasons of their own.

        So a health failure after a successful connect is reported as a degraded
        success, carrying the server's own sentence where the record's own words pass
        core's scrub, and Studio's sentence naming its code where they do not. `latency`
        is omitted with it: the elapsed time of a read that failed is not a round trip.
      */
      const startTime = Date.now();
      // Started outside the `try` below: a host core not yet installed throws here by name, never a degraded success,
      // and before any session is built.
      const core = hostCore();
      const { session, env, socketEgress } = held.form === "provider" ? providerMonitoringTarget(held.provider) : held;
      const reading = readSessionHealthWithin(
        core,
        session,
        contextOn(now + budget, deadline, env, socketEgress),
        route,
      );
      let health: HealthWithin;
      try {
        health = await reading;
      } catch (healthError) {
        await release();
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

      await release();

      return {
        success: true,
        message: "Connection successful",
        latency,
        ...warnings,
      };
    } finally {
      // Only reached with something to close when the block above threw before its own release, or for a package's
      // session, which is closed here on every path.
      const opened = own;
      if (opened?.form === "provider") {
        const close = async () => {
          try {
            await opened.provider.disconnect();
          } catch {
            /* ignore */
          }
        };
        // After the deadline the connect may still be pending: the provider is closed once
        // it settles, and the rejection does not wait for that.
        if (deadline.aborted) void connecting.then(close, close);
        else await close();
      } else if (opened?.form === "session") {
        const outcome = await teardownContractSession(
          opened.session,
          opened.env,
          opened.socketEgress,
          callStudioVersion(),
        );
        if (outcome.close !== "done") {
          logger.warn("Test Connection's session of a provider package did not close", {
            route,
            close: outcome.close,
            ...(outcome.close === "failed" && {
              kind: errorKind(outcome.closeError),
              code: errorCode(outcome.closeError),
            }),
          });
        }
      }
    }
  };
  // Through the tunnel, never around it (#457), where the record offers one, a legacy engine's or a granted package
  // engine's: `withEngineOneShotTunnel` owns the tunnel's whole lifetime because nothing here is cached, so no eviction
  // would ever close a pooled one - and every failed test click would strand it.
  const tested = engine.offers.sshTunnel ? withEngineOneShotTunnel(connection, engine, scrub, test) : test(connection);
  // The tunnel's own open is inside the deadline too: the answer does not wait for a tunnel still opening.
  return await within(tested);
}
