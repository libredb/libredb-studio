import { NextResponse } from "next/server";
import {
  AGENT_HANDOVER_BUDGET,
  AGENT_HANDOVER_PROFILE,
  AGENT_HANDOVER_READ_ALLOWANCE,
} from "@/lib/agent/execution-policy";
import type { AgentRunEvent } from "@/lib/agent/types";
import { accessAgentRun } from "@/lib/api/agent-run-access";
import { readOnlyStatementSession } from "@/lib/api/editor-provider";
import { openWithinBudget, openWithinCall } from "@/lib/api/editor-query";
import { isPackageFailure, packageFailureAnswer } from "@/lib/api/package-errors";
import { runReadOnlyExecute } from "@/lib/api/read-only-execute";
import { providerReadOnlyTarget, type ReadOnlyStatementTarget } from "@/lib/api/session-target";
import { createErrorResponse } from "@/lib/api/errors";
import { editorExecutionContext } from "@/lib/api/execution-context";
import { catalogSessionConnection } from "@/lib/db/catalog-scope";
import { acquireExecutionProfileProvider } from "@/lib/db/factory";
import {
  connectionTextScrub,
  type ProviderTextScrub,
  providerTextScrub,
  withScrubbedWarnings,
} from "@/lib/db/operations/provider-text";
import { RunReadAllowance } from "@/lib/db/read-allowance";
import { logger } from "@/lib/logger";
import { rowsWithNonFiniteWords } from "@/lib/non-finite";
import { type EngineConnection, type EngineRecord, legacyConnection } from "@/lib/db/server-catalog";
import { packageConnectBudget } from "@/lib/provider-host/open-context";
import { resolveServedConnection, SeedConnectionError } from "@/lib/seed/resolve-connection";
import type { DatabaseConnection } from "@/lib/types";

/**
 * Replays the statement a run handed to the editor, under the engine's own read-only
 * boundary (#373 review).
 *
 * The defect this route replaces: the hand-over ran the answer's statement through
 * `POST /api/db/query`, the ordinary editor path, in a plain read-write session. The
 * agent's own read is not merely *called* read-only — the ENGINE enforces it, with
 * `BEGIN READ ONLY` on PostgreSQL and `PRAGMA query_only` on SQLite — and the editor
 * path has neither. Its only protection was `isDangerousQuery`, which reads the
 * statement's TEXT, and text is not where the difference lives: a `SELECT` may invoke
 * a VOLATILE function that performs an `INSERT`, which the agent's transaction
 * refuses (SQLSTATE 25006) and a read-write session performs. So the identical
 * statement was harmless where the run proved it and harmful where it was replayed,
 * under a checkbox that says "writes and DDL are refused either way".
 *
 * Four properties make this a narrower surface than the route it replaces, and each
 * one is a deliberate refusal rather than an omission:
 *
 *  - **The request carries no SQL.** The statement is read from the run's own
 *    `answer-composed` event. A route that will replay any statement it is handed —
 *    read-only or not — is a general "run this without a timeout" endpoint, which is
 *    a smaller hole than the old one but still a new one. Nothing a user types can
 *    reach this profile, because nothing a user types is read.
 *  - **The gate's outcome is honoured, not re-decided.** Only `handover:
 *    "auto-executed"` is replayed. `applied` means the three-condition gate declined
 *    (§2.4.0), and the statement belongs in the editor unrun; `none` means the run
 *    was never opened with the setting at all. Both are refused here as well as on
 *    the surface, so a client that forgot cannot cause what the run decided against.
 *  - **The connection is the run's own**, resolved server-side from the persisted
 *    `connectionId` under the persisted actor through the served resolve, the same
 *    authority a drive authorizes against. A caller cannot name a different database for
 *    a statement another database approved. A run recorded with a database on an engine
 *    whose record offers no catalog session, a provider package's, is refused by name
 *    before anything opens, as the drive refuses it.
 *  - **A run answers once** (`ANSWER_ALREADY_RECORDED` in `tools.ts`), so "the
 *    answer" is unambiguous and needs no id in the path.
 *
 * The replay runs on a read-only statement session of the run's connection, never on the editor's session or the
 * metadata session. For an engine whose record offers execution profiles, a legacy engine's, that is the provider the
 * factory acquires under the hand-over profile, in the run's database, and its open waits within the engine's connect
 * budget and the request's signal (`openWithinCall`). For a provider package's engine it is the package's read-only
 * statement session (`packageReplayStatements`), opened through the package under the read-only statement policy as
 * the run's actor, as the seed's agent credential where the seed states one, and refused by name, not-sent, before any
 * open where the provider factory opens none, a package that takes no read-only execute among them; its open waits
 * within the connect budget the engine's record states and the request's signal (`openWithinBudget`). Either way a
 * client that leaves while the session opens is answered 499 and one whose open outlasts the budget 504, both not-sent,
 * and nothing is read. The replay goes through the host core's read-only execute (`runReadOnlyExecute`) on that
 * session, whose open refuses a provider without a read-only statement path, so its rows and bytes are held to the
 * hand-over budget again before the response is written, whatever the provider does, and a row larger than one page of
 * the host's is refused. A package's cells are answered in a legacy provider's row form, its warnings and its failure in
 * the words its record grants. It runs under the request's signal: a client that leaves while the statement runs is
 * answered 499, outcome unknown, the session offers no cancel so the statement runs on, and its later failure is logged
 * by kind and code.
 *
 * What it does NOT do is record a ledger event. The run may already have finished,
 * and a finished ledger does not accept appends; the replay is the editor's action on
 * the user's behalf, and the ledger's claim is that everything the RUN did is in it.
 * It is logged instead.
 */

const ROUTE = "POST /api/agent/runs/[runId]/handover";

type HandoverParams = { params: Promise<{ runId: string }> };

export async function POST(req: Request, context?: HandoverParams) {
  // The path is read defensively so that the SESSION is what answers a request
  // carrying no credential. Next.js always supplies the context; a caller that does
  // not gets an empty run id, which `accessAgentRun` answers exactly as it answers a
  // run that does not exist — never a destructuring error before the guard has run.
  // That is the "no credential, no work" property `tests/security/route-auth.test.ts`
  // enumerates every provider-reaching route for, and this is the first dynamic POST
  // route to be in it.
  const runId = (await context?.params)?.runId ?? "";
  const access = await accessAgentRun({ route: ROUTE, request: req, runId });
  if ("response" in access) return access.response;

  const { record } = access.report;
  const answer = record.events.find(
    (event): event is Extract<AgentRunEvent, { kind: "answer-composed" }> => event.kind === "answer-composed",
  );
  if (answer === undefined) {
    return NextResponse.json({ error: "This run composed no answer" }, { status: 404 });
  }
  if (answer.handover !== "auto-executed") {
    // 409 rather than 403: the request is well formed and the caller is entitled to
    // this run — the run's own recorded decision is what is in the way, and the
    // warning it recorded is the honest thing to repeat.
    return NextResponse.json(
      {
        error: `This run did not hand this statement over to be run${
          answer.handoverWarning === undefined ? "" : `: ${answer.handoverWarning}`
        }`,
      },
      { status: 409 },
    );
  }

  let engine: EngineRecord;
  let connection: EngineConnection;
  /** The legacy provider's connection, in the run's database: set exactly where the record offers execution profiles. */
  let legacy: DatabaseConnection | undefined;
  try {
    const resolved = await resolveServedConnection(
      { connectionId: record.connectionId },
      { role: record.actor.role, username: record.actor.sessionId },
    );
    engine = resolved.engine;
    connection = resolved.connection;
    // A run recorded with a database on an engine whose record offers no catalog session (a provider package serves the
    // engine it was recorded on) has no such session, so its connection no longer resolves: refused by name before
    // anything opens, in the sentence the drive refuses it with.
    if (record.catalog !== undefined && !engine.offers.catalog) {
      throw new SeedConnectionError(
        `This run reads the database "${record.catalog}" of connection "${record.connectionId}", and its engine, ${engine.displayName}, offers no catalog session in this LibreDB Studio, so the run's connection no longer resolves.`,
        409,
      );
    }
    if (engine.offers.executionProfiles) {
      const named = legacyConnection(engine, resolved.connection);
      // In the database the run read, on a server-level connection (#1530): the run drafted the
      // statement against that database's objects, so it runs there and nowhere else.
      legacy = record.catalog === undefined ? named : catalogSessionConnection(named, record.catalog);
    }
  } catch (error) {
    return createErrorResponse(error, { route: ROUTE });
  }

  // From here a provider is built and asked, so its text, in a failure's response and log line and in a result's
  // warnings, passes core's scrub of this connection's credential first; a failure whose text is withheld keeps its
  // own status, code, kind and outcome (`createErrorResponse`). A provider package's read-only statement session opens
  // as the seed's agent credential where the seed states one and as the connection's own login otherwise, so its scrub
  // reads every secret of the connection (`"any"`), and names no provider type, since a package's engine has none.
  const scrub =
    legacy === undefined ? connectionTextScrub(connection, undefined, "any") : providerTextScrub(legacy, "profiled");
  /** Whether the failure answered was a provider package's, logged once where it was answered. */
  const failure: { logged: boolean; answered?: unknown } = { logged: false };
  try {
    const profiled = legacy;
    // The run's own actor decides the file-access posture, as it decided the connection above: SQLite
    // opens only for a trusted requester, on this profile as in the editor. The request waits for the open within its
    // engine's connect budget and its own signal, so a client that leaves is answered at once while the open goes on.
    const target =
      profiled === undefined
        ? await packageReplayStatements(req.signal, record.actor.role, connection, engine, scrub, failure)
        : providerReadOnlyTarget(
            await openWithinCall(req.signal, profiled.type, (wait) =>
              acquireExecutionProfileProvider(
                profiled,
                AGENT_HANDOVER_PROFILE,
                {},
                editorExecutionContext({ role: record.actor.role }, profiled),
                wait,
              ),
            ),
          );
    // A read allowance of this request's own: the run has ended, and the replay is the editor's read, not the run's.
    // Through the host core's read-only execute, whose session's open refuses a provider without a read-only statement
    // path, so `query()` is never the fallback; it holds the answer to the hand-over budget before any of it is written
    // into the response, stops waiting at the budget's timeout, the ceiling stated beside it, and answers at once a
    // client that leaves. A provider package's failure of the statement is answered as a `QueryError` in the words its
    // record grants and logged there once (`packageAnswered`).
    const result = await runReadOnlyExecute(target, {
      type: connection.type,
      statement: answer.sql,
      budget: {
        ...AGENT_HANDOVER_BUDGET,
        readAllowance: new RunReadAllowance(AGENT_HANDOVER_READ_ALLOWANCE, { scope: "call" }),
      },
      caller: req.signal,
      route: ROUTE,
      packageAnswered: (answered) => {
        failure.answered = answered;
      },
    });
    logger.info("Agent hand-over replayed in the editor", {
      route: ROUTE,
      runId,
      connectionId: record.connectionId,
      rowCount: result.rowCount,
    });

    // The statement travels back beside its rows so the surface renders the text that
    // actually ran rather than its own copy of it. No `pagination`: there is no offset
    // to page with here — the row bound refuses rather than truncates, exactly as the
    // agent's own path does (§2.5), so a result that arrived is a whole result.
    // NaN and the infinities as words, as on `/api/db/query` (`src/lib/non-finite.ts`).
    return NextResponse.json({
      runId,
      ...(record.catalog === undefined ? {} : { catalog: record.catalog }),
      sql: answer.sql,
      result: { ...withScrubbedWarnings(scrub, result), rows: rowsWithNonFiniteWords(result.rows) },
    });
  } catch (error) {
    return createErrorResponse(error, {
      route: ROUTE,
      scrub,
      logged: failure.logged || (failure.answered !== undefined && error === failure.answered),
    });
  }
}

/**
 * The read-only statement session's target of `connection`'s engine `engine`, a provider package's, that the replay
 * runs on (`readOnlyStatementSession` in src/lib/api/editor-provider.ts): opened through the package under the read-only
 * statement policy as the run's actor `role`, as the seed's agent credential where the seed states one, and refused by
 * name, not-sent, before any open for an engine the provider factory opens none for. The open is waited for within the
 * connect budget the engine's record states (`packageConnectBudget`) and while the request stays (`openWithinBudget`):
 * a wait that ends answers 504 or 499, not-sent. A failed open sent nothing: Studio's refusal is answered as Studio's
 * own, and the package's own failure as a not-sent error of the kind it raised or else a not-sent `ConnectionError`,
 * logged once (`packageFailureAnswer`), which `failure.logged` records for the route's answer.
 */
async function packageReplayStatements(
  caller: AbortSignal,
  role: string,
  connection: EngineConnection,
  engine: EngineRecord,
  scrub: ProviderTextScrub,
  failure: { logged: boolean },
): Promise<ReadOnlyStatementTarget> {
  try {
    const opened = await openWithinBudget(caller, packageConnectBudget(engine), (wait) =>
      readOnlyStatementSession({ role }, connection, engine, wait),
    );
    return opened.statements;
  } catch (error) {
    failure.logged = isPackageFailure(engine, error);
    throw packageFailureAnswer(engine, "open", error, scrub, ROUTE);
  }
}
