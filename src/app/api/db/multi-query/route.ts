import { NextRequest, NextResponse } from "next/server";
import { ApiErrorCode } from "@/lib/api/error-codes";
import { editorExecutionContext } from "@/lib/api/execution-context";
import { INVALID_REQUEST_BODY, readJsonObject } from "@/lib/api/json-object-body";
import { enterSessionCall, sessionScopeKey } from "@/lib/api/session-exclusivity";
import { sessionPrincipal } from "@/lib/session-principal";
import { splitExecutionUnits, type ExecutionUnit } from "@/lib/sql/statement-splitter";
import { createErrorResponse } from "@/lib/api/errors";
import { pageOptionError } from "@/lib/api/page-probe";
import { FacetNotOfferedError, markNotSent, QueryCancelledError } from "@/lib/db/errors";
import {
  connectionTextScrub,
  type ProviderTextScrub,
  withholdProviderError,
  withScrubbedWarnings,
} from "@/lib/db/operations/provider-text";
import { resolveServedConnection, SeedConnectionError } from "@/lib/seed/resolve-connection";
import { guardRoute } from "@/lib/api/require-session";
import { requestCatalog } from "@/lib/db/catalog-scope";
import type { EngineConnection, EngineRecord } from "@/lib/db/server-catalog";
import { assertEditorFieldsOffered, editorTarget } from "@/lib/api/editor-provider";
import { type PackageAnswers, packageAnswers } from "@/lib/api/package-errors";
import { packageConnectBudget } from "@/lib/provider-host/open-context";
import { rowTextByteLimit } from "@/lib/db/statement-language-row";
import type { JsonCellText, QueryResult, QueryWarning } from "@/lib/types";
import { openWithinBudget, queryTimeoutError } from "@/lib/api/editor-query";
import { withoutJsonTexts } from "@/lib/api/json-texts";
import { type EditorScript, openEditorScript } from "@/lib/api/editor-script";
import type { OpenQueryTransactionOutcome } from "@/lib/db/types";
import { rowsWithNonFiniteWords } from "@/lib/non-finite";
import { admitQueryExecution } from "@/lib/query-events/admission";
import { gateHttpRun } from "@/lib/api/run-confirmation";
import { runConfirmationIssuerForSession } from "@/lib/api/run-confirmation-token";
import { queryEventStart } from "@/lib/query-events/build";
import {
  type QueryEventRequest,
  queryEventRequest,
  recordExecutedUnit,
  recordRefusedRequest,
  requestedConnectionId,
} from "@/lib/query-events/route-events";
import { uuidv7 } from "@/lib/query-events/uuidv7";

/** The label every log line of this route is written under. */
const ROUTE = "api/db/multi-query";

export interface StatementResult {
  index: number;
  sql: string;
  startLine: number;
  status: "success" | "error";
  rows?: Record<string, unknown>[];
  fields?: string[];
  rowCount?: number;
  executionTime: number;
  error?: string;
  /**
   * The two additive channels #273 gave the shared result, carried per statement
   * because that is where they are attributable: a notice belongs to the run that
   * produced it, and a declared type describes that run's own projection. Absent
   * when the engine reported none, never empty — the grid decides whether to
   * render anything from the field's presence alone (#285).
   */
  warnings?: QueryWarning[];
  columnTypes?: Record<string, string>;
  /** The texts of its rows' JSON documents (`QueryResult.jsonTexts`), which the answer states in its main result alone. */
  jsonTexts?: readonly JsonCellText[];
}

/**
 * The channels a result carries beyond its rows, kept absent when the source has
 * none — the grid decides whether to render a section from the field's presence
 * alone, so an empty array would announce one with nothing in it (#285).
 *
 * Shared by the per-statement result and the main one, which is why it takes the
 * fields rather than a whole result: both shapes have exactly these three.
 */
function carriedChannels(source: Pick<StatementResult, "warnings" | "columnTypes" | "jsonTexts"> | undefined) {
  return {
    ...(source?.warnings && { warnings: source.warnings }),
    ...(source?.columnTypes && { columnTypes: source.columnTypes }),
    ...(source?.jsonTexts && { jsonTexts: source.jsonTexts }),
  };
}

/**
 * What a unit's result shows: the one set its execute answered, since a provider package's session answers a unit one
 * result (`QueryResult.resultSets` has no writer since the legacy providers left).
 *
 * The count is the shown set's own rows in a batch of several statements: the engine's
 * `rowCount` there may be the FIRST statement's (a driver's `rowsAffected[0]`), so
 * `INSERT INTO t VALUES (1),(2); SELECT * FROM t` would report 2 beside five rows. A batch
 * that returned no set at all keeps the engine's count, the only one it has.
 */
function shownSet(result: QueryResult, unit: ExecutionUnit) {
  const batch = unit.statements.length > 1;
  const rowCount = batch && result.fields.length > 0 ? result.rows.length : result.rowCount;
  return { rows: result.rows, fields: result.fields, rowCount, columnTypes: result.columnTypes };
}

/**
 * Where a script's units record their query events (docs/GOVERNANCE.md#query-events): one `multi-query` event per unit
 * that ran, with its index and the correlation id every unit of the request shares.
 */
interface UnitEvents {
  readonly request: QueryEventRequest;
  readonly connection: EngineConnection;
  readonly correlationId: string;
}

/**
 * A unit's statement error as the script answers it: the message of what core's scrub answers for it, so an error
 * whose text holds a credential of the connection answers the withheld sentence, and anything else that is not an
 * `Error` answers "Unknown error".
 */
function statementError(scrub: ProviderTextScrub, error: unknown): string {
  const answered = withholdProviderError(scrub, error);
  return answered instanceof Error ? answered.message : "Unknown error";
}

/**
 * Run one unit of the script through the editor's script facade and describe the outcome, including the error when it
 * failed: the loop decides what to do about it. The unit's text, and the bound the last one is sent with, are the
 * facade's to send (`openEditorScript`, src/lib/api/editor-script.ts); its answer is built here, from the unit's result
 * before the facade releases the unit's page, a provider package's unit
 * from its page. A failed unit's error is answered once through the request's record of a provider package's failures
 * (`answers`, as an execute's), and that answer is what its query event records and the script answers.
 */
async function runStatement(
  script: EditorScript,
  stmt: ExecutionUnit,
  index: number,
  events: UnitEvents,
  scrub: ProviderTextScrub,
  answers: PackageAnswers,
): Promise<StatementResult> {
  const startTime = performance.now();
  const started = queryEventStart();
  // The unit as the user wrote it, never with the bound added to the last one.
  const unit = {
    connection: events.connection,
    statement: stmt.sql,
    started,
    unitIndex: index,
    correlationId: events.correlationId,
  };
  const identity = { index, sql: stmt.sql, startLine: stmt.startLine };

  const outcome = await script.runUnit(index, (result: QueryResult): StatementResult => {
    const { columnTypes, ...shown } = shownSet(result, stmt);
    recordExecutedUnit(events.request, { ...unit, ended: { rowCount: shown.rowCount } });
    return {
      ...identity,
      status: "success",
      ...shown,
      // NaN and the infinities as words, which `JSON.stringify` would write as null
      // (`src/lib/non-finite.ts`). The main result reuses this array, so it carries them too.
      rows: rowsWithNonFiniteWords(shown.rows),
      executionTime: Math.round(performance.now() - startTime),
      // A warning field that holds a credential of the connection is withheld; the main result reuses these.
      ...carriedChannels({
        warnings: withScrubbedWarnings(scrub, result).warnings,
        columnTypes,
        jsonTexts: result.jsonTexts,
      }),
    };
  });
  if (outcome.kind === "answered") return outcome.value;
  // The last statement's bound, when an error names it, was already said to be Studio's by the facade.
  const failure = answers.answer("execute", outcome.error);
  recordExecutedUnit(events.request, { ...unit, ended: { error: failure } });
  return {
    ...identity,
    status: "error",
    executionTime: Math.round(performance.now() - startTime),
    error: statementError(scrub, failure),
  };
}

/**
 * What a script's run answers: every unit's outcome, the last successful one again with its JSON texts, their summed
 * time, and what became of its transaction.
 */
interface ScriptRun {
  readonly results: StatementResult[];
  readonly shown?: StatementResult;
  readonly totalExecutionTime: number;
  readonly openTransaction: OpenQueryTransactionOutcome;
}

/**
 * Runs the script's units in order, stopping at the first that fails or once the request has left, and ends its scope
 * once after the last unit it ran.
 *
 * MAY A SCRIPT LEAVE A TRANSACTION OPEN? No, and the finally below is the answer.
 *
 * The session this route borrows, the editor's session of the connection's record,
 * is cached per `connection.id` for the whole process (`editorTarget` in
 * src/lib/api/editor-provider.ts), so a transaction that outlives the request does
 * not belong to the person who opened it any more: it belongs to whoever borrows
 * the handle next. Measured 2026-09-13 through this route: `BEGIN; CREATE TABLE ...;
 * SELECT * FROM <missing>` broke out of the loop below and the transaction stayed
 * open. On one shipped engine the next request, a DIFFERENT user on POST /api/db/query,
 * answered HTTP 500 "current transaction is aborted, commands ignored until end of
 * transaction block", and so did POST /api/db/maintenance eight minutes later; on
 * two embedded engines the same script cost the next user's write silently.
 *
 * So the transaction ends here, whether the script failed or ran clean, and the
 * response says what became of it: a user who wrote BEGIN with no COMMIT is told.
 * It is a finally and not a line after the loop because the loop must not be able to
 * leave by any path that skips this.
 *
 * WHOSE transaction it ends is now named rather than hoped for: the session is cached
 * per connection id and shared by every concurrent request on that stored connection,
 * and until D87 this call reached whichever client anybody had recorded last, measured
 * rolling a concurrent script's and an interactive session's work away. The script's
 * scope is this request's own, minted by the facade when the script opened and sent with
 * every unit, and nothing it did not run on can be ended here.
 *
 * It ends through the host: the facade's `end` sends the scope to the session's
 * `console.endScope` through the host core's
 * endScope call, under a cleanup context of its own that the request's leaving does not
 * end, and waits for it at most 10 s.
 * After a unit Studio stopped waiting for, it ends once that unit's call settled, in the
 * background, and the script is answered with no `openTransaction`. A session that ends
 * nothing of its query path does not offer the facet, is sent no scope, and is asked
 * nothing. A failure of the end is answered once through the request's record of a
 * provider package's failures (`answers`, as an execute's), as the query route answers
 * the end of its run's scope.
 *
 * What it is NOT: a guard on the word BEGIN. The same shape arrives from a BEGIN
 * inside a statement the splitter cannot see through, so the leak is the missing
 * rollback and not the keyword. And it is not an unconditional ROLLBACK either:
 * measured on two embedded engines, a rollback with no transaction
 * active raises, so the provider is asked rather than told.
 */
async function runScript(
  script: EditorScript,
  units: readonly ExecutionUnit[],
  events: UnitEvents,
  scrub: ProviderTextScrub,
  answers: PackageAnswers,
  signal: AbortSignal,
): Promise<ScriptRun> {
  const results: StatementResult[] = [];
  let shown: StatementResult | undefined;
  let totalExecutionTime = 0;
  let openTransaction: OpenQueryTransactionOutcome = "none";
  try {
    for (const [index, unit] of units.entries()) {
      if (index > 0 && signal.aborted) break;
      // Each unit runs after the one before it settled.
      // oxlint-disable-next-line no-await-in-loop -- a script's order is its meaning.
      const outcome = await runStatement(script, unit, index, events, scrub, answers);
      totalExecutionTime += outcome.executionTime;
      // The rows of the statement shown are in the answer twice, and the screen reads them in the main result. Its texts
      // are sent there alone, and those of a statement before it are let go here: they are as large as the rows.
      results.push(withoutJsonTexts(outcome));
      // Stop execution on error
      if (outcome.status === "error") break;
      shown = outcome;
    }
  } finally {
    const ended = await script.end().catch((error: unknown) => {
      throw answers.answer("execute", error);
    });
    if (ended.offered) openTransaction = ended.openTransaction;
  }
  return { results, shown, totalExecutionTime, openTransaction };
}

/** Studio's sentence for a script on an engine whose record states no SQL text, which no grammar can split. */
const NO_SQL_TEXT_SENTENCE =
  "This connection's engine states no SQL text, so Studio has no script to split into statements and ran nothing.";

/**
 * Refuses a script on `engine` when its record states no SQL text, before any open: `FacetNotOfferedError` of facet
 * `console`, operation `multiStatement`, outcome not-sent, as the statement analysis refuses it.
 *
 * @throws {FacetNotOfferedError} Not-sent, when the record states no statement grammar.
 */
function scriptGrammar(engine: EngineRecord): NonNullable<EngineRecord["statementGrammar"]> {
  if (engine.statementGrammar !== null) return engine.statementGrammar;
  const error = new FacetNotOfferedError(NO_SQL_TEXT_SENTENCE, undefined, "console", "multiStatement");
  markNotSent(error);
  throw error;
}

/**
 * Run a script, one execution unit at a time, and answer every unit's outcome.
 *
 * Each unit runs through the host core's console execute under its own deadline and the request's signal
 * (`openEditorScript`, src/lib/api/editor-script.ts). A dropped request stops
 * the script: the unit in flight is answered at once as cancelled, the core sends its run's cancel once, and no further
 * unit starts. The request's one `queryId` is bound to each unit in turn, and a unit ends before the next begins, so at
 * most one run is registered under it at a time; that is also the id Stop posts to `POST /api/db/cancel`. A cancel is
 * idempotent: a second cancel of one id answers the run's end as the first did.
 *
 * The core cancels only the id this request bound, so it needs no owner check. `POST /api/db/cancel` keeps its
 * no-owner-check rule because a run id is a client-chosen value scoped to one provider instance, and adding an owner
 * to the run registry would change every cancel-capable engine.
 */
export async function POST(req: NextRequest) {
  const guard = await guardRoute({ route: "POST /api/db/multi-query", bucket: "query", request: req });
  if ("response" in guard) return guard.response;

  // A request refused before any unit ran records one `refused` event (docs/GOVERNANCE.md#query-events): before its
  // connection resolved, or at the admission gate. What that event names is held out here for the `catch` below.
  const started = queryEventStart();
  const events = queryEventRequest("multi-query", guard.session, req);
  let requestedId: string | undefined;
  let resolved: EngineConnection | undefined;
  // Core's scrub of the sessions the resolved connection opens and the request's record of a provider package's
  // failures, held out here for the `catch` below: before the connection resolves no session ran.
  let scrub: ProviderTextScrub | undefined;
  let answers: PackageAnswers | undefined;
  let submitted: string | null = null;
  let admitting = false;
  let releaseSessionCall: (() => void) | undefined;

  try {
    // A body that is not a JSON object is a malformed request, refused before any connection resolves.
    const body = await readJsonObject(req);
    if (body === null) {
      return NextResponse.json({ error: INVALID_REQUEST_BODY }, { status: 400 });
    }
    // `options` is handed on as the options record it names, as it was when the body was read untyped.
    const { sql, options = {}, queryId } = body as { options?: Record<string, unknown> } & Record<string, unknown>;
    requestedId = requestedConnectionId(body);
    submitted = typeof sql === "string" ? sql : null;

    // An engine of an admitted provider package is served too: its connection resolves with every guard of every route,
    // with the server catalog's record of its engine, whose grammar, offers and budget decide each step below that
    // differs between engines. Every failure of the session's calls is
    // answered once through the request's record (`packageAnswers`), so the route writes no second line.
    const { connection, engine } = await resolveServedConnection(body, guard.session);
    resolved = connection;
    const connectionScrub = connectionTextScrub(connection, undefined, "any");
    scrub = connectionScrub;
    const answering = packageAnswers(engine, connectionScrub, ROUTE);
    answers = answering;

    // A `sql` that is present but not a string, a falsy one (0, false) included, is refused in words: a truthy one
    // reached the splitter and answered 500 with its own TypeError ("input.slice is not a function"). A missing
    // (null) or empty one keeps its answer.
    if (sql != null && typeof sql !== "string") {
      return NextResponse.json({ error: "sql must be a string" }, { status: 400 });
    }
    if (!sql) {
      return NextResponse.json({ error: "Connection and query are required" }, { status: 400 });
    }
    if (queryId !== undefined && typeof queryId !== "string") {
      return NextResponse.json({ error: "queryId must be a string" }, { status: 400 });
    }
    // The page bounds, held to the rule `POST /api/db/query` holds them to, before anything is split or acquired.
    const optionError = pageOptionError(options);
    if (optionError !== null) {
      return NextResponse.json({ error: optionError }, { status: 400 });
    }
    // The connection's statement timeout, which every unit's deadline is computed from, held to the query route's
    // rule before anything is split or acquired.
    const timeoutError = queryTimeoutError(connection.queryTimeout);
    if (timeoutError !== null) {
      return NextResponse.json({ error: timeoutError }, { status: 400 });
    }

    // The server catalog's record of the connection's engine: its grammar splits the script, its statement language row
    // states the console text bound, and the confirmation gate below reads the statement under its reading.
    //
    // An engine whose record states no SQL text has no grammar to split a script under, so it is refused by name before
    // anything is split or opened (`scriptGrammar`); then an editor statement or a request field the record does not
    // offer, a catalog or an unbounded page (`assertEditorFieldsOffered`), refused by name the same way. Both come before the console text
    // bound below, so they hold for an engine whose record also states one.
    const grammar = scriptGrammar(engine);
    assertEditorFieldsOffered(engine, {
      connection,
      body,
      explain: false,
      database: undefined,
      unlimited: options.unlimited === true,
    });

    // An engine whose statement language row states a console text bound runs one statement per request. The SQL
    // splitter below would turn one console text into several requests, so such an engine is sent to the
    // single-statement route before anything is split or acquired.
    if (rowTextByteLimit(engine.statementLanguageRow) !== undefined) {
      return NextResponse.json(
        {
          error:
            "This connection type runs one statement per request: send it to POST /api/db/query, because this route would split its text into several requests.",
        },
        { status: 400 },
      );
    }

    // The resolved engine's grammar, not the compatibility default: this is the
    // one surface that EXECUTES what the splitter returns, so a fragment invented by
    // a reading the engine does not share is a statement the operator never wrote.
    // Measured on an engine with nested block comments, `/* a /* b *\/ ; DROP TABLE t; -- *\/ SELECT 1` is one
    // read there and the flat reading made its second fragment a bare DROP (S1).
    //
    // UNITS rather than statements: what one request carries is the dialect's to say, and
    // for a dialect with batch separators it is the whole batch between `GO` lines, so a `DECLARE @x` reaches the
    // server in the same request as the `SELECT @x` after it (#1312).
    const statements = splitExecutionUnits(sql, grammar);

    if (statements.length === 0) {
      return NextResponse.json({ error: "No valid SQL statements found" }, { status: 400 });
    }

    // The server's confirmation gate, over the whole submitted
    // script: after every field check, and before the admission gate and any provider, so a request it answers opens
    // nothing, runs nothing and records no query event.
    const catalog = requestCatalog(body);
    const gate = await gateHttpRun({
      route: "multi-query",
      issuer: runConfirmationIssuerForSession(guard.session),
      connection,
      engine,
      catalog,
      sql,
      params: undefined,
      confirmation: body.confirmation,
      explain: false,
    });
    if (gate.kind === "answer") return NextResponse.json(gate.body, { status: gate.status });

    const scopeKey = sessionScopeKey(connection, catalog, editorExecutionContext(guard.session, connection).owner);
    if (scopeKey !== undefined) {
      const access = enterSessionCall(scopeKey, sessionPrincipal(guard.session), "query");
      if (!access.ok) {
        return NextResponse.json(
          {
            error: "A schema migration is currently running on this connection.",
            code: access.samePrincipal ? ApiErrorCode.TRANSACTION_CALL_RUNNING : ApiErrorCode.TRANSACTION_NOT_OWNED,
          },
          { status: 409 },
        );
      }
      releaseSessionCall = access.release;
    }

    // Before the provider: a request the gate refuses opens nothing and runs nothing.
    admitting = true;
    admitQueryExecution();
    admitting = false;
    const unitEvents: UnitEvents = { request: events, connection, correlationId: uuidv7() };

    // THE OPEN, the query route's: the editor's session of the connection's record in the factory's editor cache
    // (`editorTarget`), a provider package's session, or the session of the request's catalog on a connection that
    // serves catalog sessions, as its console target. It is waited for within the connect budget the engine's record states (`packageConnectBudget`) and while
    // the request stays (`openWithinBudget`): a request that leaves while its connection opens is answered at once, and
    // an open past its budget answers 504, not-sent. A failure of the open is the package's open's.
    const target = await openWithinBudget(req.signal, packageConnectBudget(engine), (wait) =>
      editorTarget(guard.session, connection, engine, catalog, wait),
    ).catch((error: unknown) => {
      throw answering.answer("open", error);
    });
    // A request already gone, before or while the session was acquired, starts nothing.
    if (req.signal.aborted) throw new QueryCancelledError("The query was cancelled.");
    // The host core is read here, after the open and before any unit, outside every unit's own answer, so a script
    // run before the core is installed fails by name and sends nothing.
    const script = openEditorScript(target, {
      units: statements,
      options,
      ...(queryId === undefined ? {} : { queryId }),
      signal: req.signal,
      route: ROUTE,
      scrub: connectionScrub,
    });
    // The last successful result is the main result (for ResultsGrid). A statement
    // that succeeded with no rows - an empty SELECT or a write - is the script's own
    // outcome (#2271); requiring rows here resurrected an earlier statement's data and
    // dropped the final one's columns.
    const {
      results,
      shown: activeResult,
      totalExecutionTime,
      openTransaction,
    } = await runScript(script, statements, unitEvents, connectionScrub, answering, req.signal);

    const hasError = results.some((r) => r.status === "error");

    return NextResponse.json({
      // Main result (for backward compatibility with ResultsGrid)
      rows: activeResult?.rows ?? [],
      fields: activeResult?.fields ?? [],
      rowCount: activeResult?.rowCount ?? 0,
      executionTime: totalExecutionTime,
      // The main result shows one statement's rows, so it carries that statement's
      // notices, declared types and JSON texts and no others. Merging every statement's
      // warnings here would attribute one run's notice to another run's rows.
      ...carriedChannels(activeResult),
      // Multi-statement metadata
      multiStatement: true,
      // Present only when there was a transaction to end, following the same rule as the
      // channels above: the client renders the notice from the field's presence
      // alone, so an always-present "none" would announce something that did not happen.
      ...(openTransaction === "rolled-back" && { openTransaction }),
      statementCount: statements.length,
      executedCount: results.length,
      hasError,
      statements: results,
      ...(gate.unconfirmed && { confirmation: "unconfirmed" }),
    });
  } catch (error) {
    if (admitting || (resolved === undefined && error instanceof SeedConnectionError)) {
      recordRefusedRequest(events, { requestedId, connection: resolved, statement: submitted, started, error });
    }
    // Once the connection resolved, a session may have run: its error answers with the connection's scrub, and a
    // provider package's failure the request's record logged is not logged again.
    return createErrorResponse(error, { route: ROUTE, scrub, logged: answers?.logged(error) === true });
  } finally {
    releaseSessionCall?.();
  }
}
