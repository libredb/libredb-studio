/**
 * Apache Druid's provider calls (issue #265)
 *
 * SQL over Druid's HTTP query endpoint with no runtime dependency: every
 * statement, catalog read and metric goes through the DruidTransport seam, so
 * this file never names a request field, a header row or an envelope field, and
 * `seam-guard.test.ts` fails the build if it starts to. The wire lives in
 * `http-transport.ts`; the catalog and `sys` reads live in `introspect.ts`, the
 * tree in `objects.ts`, the panels in `monitoring.ts`, the agent's boundary in
 * `agent-boundary.ts` and the connection's resolution in `connection.ts`.
 *
 * Five live-verified behaviours shape almost everything here, and each one
 * produces a wrong answer or a hard failure if forgotten:
 *
 * - `OFFSET n` with no `LIMIT` is the one statement the shared limiter breaks:
 *   `... OFFSET 2 LIMIT 3` is a 400, "'OFFSET start LIMIT count' is not allowed
 *   under the current SQL conformance level". Studio writes the page from the
 *   manifest's `sqlText.paging`, whose unpaged ending leaves such a statement alone.
 * - The HTTP status misclassifies, in BOTH directions. `SELECT 1/0` is a 500 for
 *   an ordinary typo, so failures are classified by the CATEGORY Druid reports
 *   and never by the status (`mapDruidError` in `errors.ts`).
 * - Druid SQL has no statement that mutates: `UPDATE` and `DELETE` are not in the
 *   grammar and `INSERT`/`REPLACE` need the MSQ task engine. None of them is
 *   special-cased - the server's own message already names the alternative.
 * - There is no maintenance operation SQL can reach, and no `sys.queries` catalog
 *   to read a cancellable query id from, so the manifest offers no maintenance
 *   and no console cancel.
 * - Positional parameters really execute, unlike ClickHouse (#264), so console
 *   execute binds them rather than refusing them.
 * - Agent statements (a read-only execute) run only on a session opened under the agent read-only profile, under the
 *   native engine, which refuses every write on the SQL endpoint, proven before every statement, and only one SELECT
 *   is sent (`agent-boundary.ts`).
 *
 * EVERY REQUEST GOES THROUGH THE CALL'S EGRESS SERVICE: the transport the open builds resolves each host it dials
 * through the lookup the open's `ctx.socketEgress` answers (`egressLookup`), and an open with no service dials nothing.
 */

import { randomBytes, randomUUID } from "node:crypto";

import {
  type CallContext,
  type Column,
  type ExecuteAnswer,
  type ExecuteRequest,
  type HealthInfo,
  type MonitoringPanelAnswer,
  type MonitoringPanelRequest,
  type OpenAnswer,
  type OpenContext,
  type ProviderImpl,
  type ReadBudget,
  type ReadOnlyExecute,
  rowsSource,
  type TreeAnswer,
  type TreeRequest,
  type Warning,
} from "@libredb/provider-sdk/calls";
import {
  DRUID_UNREADABLE_PLAN_REFUSAL,
  druidAgentExplainStatement,
  druidAgentPlanMessage,
  druidAgentReachRefusal,
  druidAgentStatementRefusal,
  verifyDruidAgentEngine,
} from "./agent-boundary";
import { egressLookup, resolveConnection } from "./connection";
import {
  DruidAuthenticationError,
  DruidBudgetRefusal,
  DruidConfigError,
  DruidConnectionError,
  DruidError,
  DruidProfileError,
  DruidQueryError,
  DruidRefusedBeforeSendError,
  mapDruidError,
  toThrown,
} from "./errors";
import { getHealth, type DruidReader } from "./introspect";
import { readPanel } from "./monitoring";
import {
  countObjects,
  describeObject,
  describeObjects,
  DRUID_OBJECT_MODEL,
  listContainers,
  listObjects,
} from "./objects";
import {
  DruidAnswerTooLargeError,
  DRUID_CLIENT_DEADLINE_GRACE_MS,
  type DruidQueryResult,
  type DruidTransport,
  DruidTransportError,
  type OpenDruidTransport,
} from "./transport";

// ============================================================================
// Constants
// ============================================================================

/**
 * The cheapest statement Druid will answer, used to prove the cluster at connect
 * time rather than at the user's first query.
 *
 * Live-verified as valid: Druid plans it against a one-row inline datasource and
 * names the column `EXPR$0`. It needs no datasource, so it also succeeds on a
 * cluster that has not ingested anything yet.
 */
const CONNECT_PROBE_SQL = "SELECT 1";

/**
 * How much longer the client waits than the deadline it asked the server to
 * honour.
 *
 * The two deadlines are not duplicates (the #264 lesson): the server-side one is
 * what actually frees the cluster's resources, but it only starts counting once
 * the statement was accepted, so it cannot bound a stalled connect, a TLS
 * handshake, or a response body that stops arriving part-way. The client one is
 * therefore deliberately the LATER of the two - a client that gave up first would
 * abandon a query that is still running and report a bare abort instead of the
 * 504 Druid was about to send, with its category and its message.
 *
 * Read from the seam rather than declared here: the introspection reads set the
 * same pair of deadlines and once used the same value for both, which lost that
 * race on every slow catalog read. One definition is what keeps them in step.
 */
const CLIENT_DEADLINE_GRACE_MS = DRUID_CLIENT_DEADLINE_GRACE_MS;

/** The deadline of the engine check at the open of a session that sends statements, and of each check's probe. */
const AGENT_CHECK_TIMEOUT_MS = 15000;

/** The most bytes the answer to the engine check's probe may hold: a refusal. */
const AGENT_CHECK_MAX_BYTES = 65536;

/**
 * Bytes an agent statement's answer may hold past twice its byte budget: the three header rows and the server's own
 * punctuation. Past this cap the transport stops reading and the call is refused on the byte budget; under it, the
 * rows themselves are measured against the budget.
 */
const AGENT_ENVELOPE_BYTES = 65536;

/** How long the cancel of a statement past its deadline may take, on a deadline of its own. */
const AGENT_CANCEL_TIMEOUT_MS = 5000;

/** The refusal of a read-only execute on a session the open did not prove read-only. */
const READ_ONLY_PROFILE_REQUIRED = "Read-only execution requires a provider opened under the agent read-only profile";

/** The refusal of the estimating plan mode: the agent's plan for Druid is not composed here. */
const NO_ESTIMATING_PLAN = "Druid composes no estimating plan for the agent";

/**
 * The opening of each budget refusal, Studio's shared sentences for the budget, copied here as the other packages copy
 * them, since a package imports nothing from Studio. Every reader decides a refusal by its kind, never by these words.
 */
const ROW_BUDGET_PREFIX = "Read-only execution exceeded the row budget";
const BYTE_BUDGET_PREFIX = "Read-only execution exceeded the byte budget";
const TIME_BUDGET_PREFIX = "Read-only execution exceeded the time budget";

// ============================================================================
// Pure helpers
// ============================================================================

/** The refusal of a result past the row budget. */
function rowBudgetSentence(rows: number, allowed: number): string {
  return `${ROW_BUDGET_PREFIX}: ${rows} rows > ${allowed} allowed`;
}

/** The refusal of a result past the byte budget, the row sentence's twin. */
function byteBudgetSentence(bytes: number, allowed: number): string {
  return `${BYTE_BUDGET_PREFIX}: ${bytes} bytes > ${allowed} allowed`;
}

/**
 * The bytes the rows take as the caller receives them, as Studio's shared measure counts a result: the UTF-8 length
 * of their JSON, a BigInt counted as its decimal text.
 */
function measureResultBytes(rows: readonly unknown[]): number {
  return Buffer.byteLength(
    JSON.stringify(rows, (_key, value: unknown) => (typeof value === "bigint" ? value.toString() : value)),
  );
}

/**
 * Both halves of the deadline of one statement with `leftMs` milliseconds left, the call's deadline in the role the
 * legacy provider's query timeout had: the client's is the time left, and the server's the time left less the grace,
 * so the server's 504 still reaches the client before the client gives up. With less than twice the grace left, the
 * server is given half of it, so it is never asked for a deadline that has already passed.
 *
 * Set together everywhere, because either alone leaves a real hang unbounded:
 * without the server's own deadline an abandoned query keeps burning cluster
 * resources, and without the client's the body read is unbounded no matter what
 * the server promised.
 */
function statementDeadlines(leftMs: number): { timeoutMs: number; clientDeadlineMs: number } {
  const clientDeadlineMs = Math.max(1, Math.floor(leftMs));
  const grace = Math.min(CLIENT_DEADLINE_GRACE_MS, Math.floor(clientDeadlineMs / 2));
  return { timeoutMs: Math.max(1, clientDeadlineMs - grace), clientDeadlineMs };
}

/**
 * The time the open's connect probe may take: the statement timeout the open is handed (`ctx.statementTimeoutMs`),
 * as the legacy provider bounded its probe by its query timeout, with the grace above it for the client's half, and
 * never more than the open's time left. Handed none, the probe takes the open's time left.
 */
function connectProbeLeftMs(ctx: OpenContext): number {
  const left = ctx.deadline - Date.now();
  return ctx.statementTimeoutMs === undefined
    ? left
    : Math.min(left, ctx.statementTimeoutMs + CLIENT_DEADLINE_GRACE_MS);
}

/**
 * The notice a partial answer deserves, or none when the answer was whole.
 *
 * Druid serves a query over unreachable segments as an ordinary success: the
 * status is 200, the rows arrive, and part of the data is not in them. Nothing
 * downstream can detect that - a short row set is indistinguishable from a
 * correct one - so the fact is stated in words here rather than left to the grid
 * to infer.
 *
 * A null count is NOT a warning: it means the answer said nothing about
 * availability, and inventing a caveat for every such answer would train users to
 * ignore the ones that mean something.
 */
function incompleteResultWarning(unavailableSegments: number | null): Warning[] {
  if (unavailableSegments === null || unavailableSegments === 0) return [];

  const [segment, was] = unavailableSegments === 1 ? ["segment", "was"] : ["segments", "were"];
  return [
    {
      message: `This result is incomplete: ${unavailableSegments} ${segment} of the queried data ${was} unavailable.`,
    },
  ];
}

/**
 * The neutral transport result as console execute answers it: one result set, positional under its columns.
 *
 * Three things this does NOT do, each deliberate:
 *
 * - No mutation count to fall back on. Druid SQL has no statement that mutates,
 *   so the row count is the number of rows returned and a second number would
 *   always be zero - which reads as "nothing changed" rather than "impossible".
 * - No fallback duration. The endpoint reports no timing whatsoever (no field in
 *   the body, nothing in the response metadata), so the transport's measurement
 *   of the exchange is the only number in existence; there is no server-reported
 *   value it could be preferred over.
 * - No renaming of the declared columns. They arrive already unique, so a
 *   duplicated output name reaches the grid as `name` and `name (2)` instead of
 *   overwriting - which is exactly what the wire format was chosen for.
 */
function executeAnswer(result: DruidQueryResult, executionTimeMs: number): ExecuteAnswer {
  // The SQL type is the half a column may be LABELLED with (#273). The native
  // type is carried beside it through the seam and stops here on purpose: it lies
  // for an expression - `CURRENT_TIMESTAMP` is native LONG for an ISO string,
  // `(1 = 1)` is native LONG for `true` - so putting it on screen would describe
  // a column as something it is not. A name the payload declared no type for
  // stays untyped rather than shipping a guess.
  const types = result.sqlTypes ?? {};
  const names = result.fieldNames ?? [];
  const columns: Column[] = names.map((name) => {
    const type = Object.hasOwn(types, name) ? types[name] : undefined;
    return type === undefined ? { name } : { name, type };
  });
  const rows = result.rows.map((row) => names.map((name) => row[name]));
  return {
    results: [rowsSource(columns, rows, rows.length)],
    warnings: incompleteResultWarning(result.unavailableSegments),
    executionTimeMs: Math.round(executionTimeMs),
    pageApplied: false,
  };
}

// ============================================================================
// The session
// ============================================================================

/** One open session. */
export interface DruidSession {
  readonly transport: DruidTransport;
  /**
   * Whether this session was opened to send an agent's statements: under an execution profile (`policy.readOnly`)
   * whose acquisition sends statements (`policy.sendsStatements`). Only then does the open prove the native engine
   * (`verifyDruidAgentEngine` in `agent-boundary.ts`) and does a read-only execute answer. The operations profile sends
   * no statement, so plan mode keeps grounding with no probe sent.
   */
  readonly readOnlyProfile: boolean;
}

/**
 * A failure of the open: a rejected credential, a refused configuration or the profile's refusal as itself, and every
 * other one of ours a connection failure naming the cluster's own words. A rejected credential is not a connectivity
 * problem, and saying so would send the user to check their host.
 */
function describeConnectFailure(error: unknown): unknown {
  const mapped = mapDruidError(error);
  if (!(mapped instanceof DruidError)) return mapped;
  if (
    mapped instanceof DruidAuthenticationError ||
    mapped instanceof DruidConfigError ||
    mapped instanceof DruidProfileError
  ) {
    return mapped;
  }
  return new DruidConnectionError(`Failed to connect to Druid: ${mapped.message}`);
}

/** The proof of the native engine, its probe sent on `transport` under a fresh query id and `signal`. */
function verifyAgentEngine(transport: DruidTransport, signal: AbortSignal): Promise<void> {
  return verifyDruidAgentEngine(
    (probe) =>
      transport.agentQuery(probe, {
        queryId: randomUUID(),
        timeoutMs: AGENT_CHECK_TIMEOUT_MS,
        signal,
        maxResponseBytes: AGENT_CHECK_MAX_BYTES,
      }),
    // The probe's datasource carries a fresh suffix each time, so no datasource anyone wrote can be the one it names.
    randomBytes(12).toString("hex"),
  );
}

/**
 * Opens one session over the transport `openTransport` builds: the connection resolved, the cluster proven with the
 * cheapest statement there is, and, for a session that will be sent an agent's statements, the native engine proven.
 *
 * The probe is sent here so a wrong port, a proxy in front of the Broker, a Druid process that is not the query
 * endpoint and a rejected credential all surface while the user is still looking at the connection form rather than
 * at their first query. A failed open closes the transport it built, so nothing is left open behind it.
 */
export async function openSession(
  openTransport: OpenDruidTransport,
  ctx: OpenContext,
): Promise<OpenAnswer<DruidSession>> {
  try {
    const endpoint = resolveConnection(ctx);
    const lookup = egressLookup(ctx);
    const readOnlyProfile = ctx.policy.readOnly && ctx.policy.sendsStatements;
    const transport = openTransport(endpoint, lookup);
    try {
      await transport.query(CONNECT_PROBE_SQL, { ...statementDeadlines(connectProbeLeftMs(ctx)), signal: ctx.signal });
      // A session that will send an agent's statements proves the native engine at the open, so a server that does not
      // refuse a write is refused before any statement; every statement proves it again.
      if (readOnlyProfile) {
        await verifyAgentEngine(transport, AbortSignal.any([ctx.signal, AbortSignal.timeout(AGENT_CHECK_TIMEOUT_MS)]));
      }
    } catch (error) {
      await transport.close();
      throw describeConnectFailure(error);
    }
    return {
      handle: { transport, readOnlyProfile },
      ...(endpoint.user === undefined ? {} : { engineUser: endpoint.user }),
    };
  } catch (error) {
    throw toThrown(error);
  }
}

/** Releases the session's transport: each statement is its own request, so no server-side session is held. */
export async function closeSession(session: DruidSession): Promise<void> {
  await session.transport.close();
}

// ============================================================================
// Query execution
// ============================================================================

/**
 * One editor statement, with its parameters bound, under both halves of the call's deadline.
 *
 * Unlike ClickHouse (#264), whose HTTP interface binds named parameters only
 * and whose provider therefore refuses positional ones, `?` placeholders really
 * execute on Druid (live-verified), so a parameterized statement is a
 * first-class case here. An unmappable value is refused by the transport before
 * anything leaves the process - sending something the server would misread is
 * worse than failing.
 *
 * A write is not special-cased. `UPDATE` and `DELETE` are not in Druid's
 * grammar and `INSERT`/`REPLACE` are rejected by the native engine, and in each
 * case the server's own message names both the reason and the alternative
 * ("consider using MSQ"), which is more useful than anything substituted here.
 */
async function executeEditor(session: DruidSession, request: ExecuteRequest, ctx: CallContext): Promise<ExecuteAnswer> {
  let result: DruidQueryResult;
  try {
    result = await session.transport.query(request.statement, {
      ...statementDeadlines(ctx.deadline - Date.now()),
      parameters: request.params ?? [],
      signal: ctx.signal,
    });
  } catch (error) {
    throw mapDruidError(error);
  }
  return executeAnswer(result, result.executionTimeMs);
}

/** The time budget's refusal, the cancel's outcome after it where a statement was cancelled. */
function timeBudgetError(timeMs: number, cancel: string | null): DruidBudgetRefusal {
  const waited = `${TIME_BUDGET_PREFIX}: no answer within ${timeMs}ms`;
  return new DruidBudgetRefusal(cancel === null ? waited : `${waited}; ${cancel}`, "time-budget-refusal");
}

/** The cancel of the statement past its deadline, on a deadline of its own, as a clause of the refusal. */
async function cancelAgentStatement(transport: DruidTransport, queryId: string): Promise<string> {
  try {
    const outcome = await transport.cancel(queryId, AbortSignal.timeout(AGENT_CANCEL_TIMEOUT_MS));
    return outcome === "cancelled"
      ? "the server accepted the cancel of its query id"
      : "the server holds no statement under its id any longer";
  } catch (error) {
    return `its cancel could not be confirmed: ${error instanceof Error ? error.message : String(error)}`;
  }
}

/**
 * The second layer, which does not read the statement's text: the planner's answer to `EXPLAIN PLAN FOR` the
 * statement, asked as the same user under the statement's deadline and byte cap, must say it reads only datasources
 * (`druidAgentReachRefusal`), or the statement is refused before it is sent. Druid's EXPLAIN plans the statement and
 * runs nothing. A refusal the planner answers, a datasource the user may not read included, is the statement's, in
 * the server's words, as the statement itself would have been refused; an answer past the byte cap is refused unread.
 */
async function checkAgentReach(
  transport: DruidTransport,
  sql: string,
  timeMs: number,
  deadline: AbortSignal,
  signal: AbortSignal,
  maxResponseBytes: number,
): Promise<void> {
  let plan: DruidQueryResult;
  try {
    plan = await transport.agentQuery(druidAgentExplainStatement(sql), {
      queryId: randomUUID(),
      timeoutMs: timeMs,
      signal,
      maxResponseBytes,
    });
  } catch (caught) {
    if (deadline.aborted) throw timeBudgetError(timeMs, null);
    if (caught instanceof DruidAnswerTooLargeError)
      throw new DruidRefusedBeforeSendError(DRUID_UNREADABLE_PLAN_REFUSAL);
    // The server's words, with each position it names moved back onto the statement's own line.
    const error =
      caught instanceof DruidTransportError && caught.isServerAnswer()
        ? new DruidTransportError(
            druidAgentPlanMessage(caught.message),
            caught.category,
            caught.errorCode,
            caught.persona,
          )
        : caught;
    if (error instanceof DruidTransportError && error.is("FORBIDDEN")) throw new DruidQueryError(error.message);
    throw mapDruidError(error);
  }
  const refused = druidAgentReachRefusal(plan);
  if (refused !== null) throw new DruidRefusedBeforeSendError(refused);
}

/** The agent's result, or the shared refusal: held to both budgets, never cut. */
function readAgentAnswer(result: DruidQueryResult, executionTimeMs: number, budget: ReadBudget): ExecuteAnswer {
  if (result.rows.length > budget.maxRows) {
    throw new DruidBudgetRefusal(rowBudgetSentence(result.rows.length, budget.maxRows), "row-budget-refusal");
  }
  const bytes = measureResultBytes(result.rows);
  if (bytes > budget.maxBytes) {
    throw new DruidBudgetRefusal(byteBudgetSentence(bytes, budget.maxBytes), "byte-budget-refusal");
  }
  return executeAnswer(result, executionTimeMs);
}

/**
 * One agent statement under the read-only profile.
 *
 * The boundary is the engine's: under the native engine the SQL endpoint refuses every INSERT, REPLACE, UPDATE,
 * DELETE, MERGE and DDL statement and every read of EXTERN, whoever asks, and the check proves the server is such a
 * server before every statement, keeping no verdict between calls (`agent-boundary.ts`). Only one statement whose
 * first keyword is SELECT or WITH is sent (`druidAgentStatementRefusal`), anything else refused before anything is
 * sent, because a SET before a statement would select another engine and replace the request's query id.
 *
 * The statement goes out on a request of its own (`DruidTransport.agentQuery`) under the native engine, a fresh
 * query id and the call's time left on the server, and nothing a previous request named. One deadline, the call's,
 * bounds the check and the statement together. The server stops the statement at its own timeout; past the deadline
 * the client stops waiting and cancels the statement's id. A statement the data servers compute stops at the cancel,
 * while one the Broker computes itself, over inline data, keeps running to its end (capture 03), so the cancel ends
 * the wait, and the work only there.
 *
 * Budgets refuse rather than truncate: an answer past twice the byte budget and its envelope is not read further and
 * its query id is cancelled, and a result past the row or the byte budget is refused. Rows are counted once the
 * byte-capped answer is read, so the byte cap is what bounds a result of many small rows. Refused outside the profile
 * and for an estimating plan, which the agent does not compose here.
 */
async function executeReadOnly(
  session: DruidSession,
  sql: string,
  readOnly: ReadOnlyExecute,
  ctx: CallContext,
): Promise<ExecuteAnswer> {
  if (!session.readOnlyProfile) throw new DruidRefusedBeforeSendError(READ_ONLY_PROFILE_REQUIRED);
  if (readOnly.mode !== undefined && readOnly.mode !== "execute") {
    throw new DruidRefusedBeforeSendError(NO_ESTIMATING_PLAN);
  }
  const fenced = druidAgentStatementRefusal(sql);
  if (fenced !== null) throw new DruidRefusedBeforeSendError(fenced);

  const { transport } = session;
  const { budget } = readOnly;
  const started = performance.now();
  const timeMs = Math.max(1, Math.floor(ctx.deadline - Date.now()));
  const deadline = AbortSignal.timeout(timeMs);
  const signal = AbortSignal.any([ctx.signal, deadline]);
  try {
    await verifyAgentEngine(transport, signal);
  } catch (error) {
    if (error instanceof DruidProfileError) throw error;
    if (deadline.aborted) throw timeBudgetError(timeMs, null);
    // The environment's failure, not the statement's: the agent must not offer it to the model as one to repair.
    const mapped = mapDruidError(error);
    throw new DruidConnectionError(
      `The agent read-only execution profile's check of the Druid engine could not be read: ${mapped instanceof Error ? mapped.message : String(mapped)}`,
    );
  }
  const maxResponseBytes = 2 * budget.maxBytes + AGENT_ENVELOPE_BYTES;
  await checkAgentReach(transport, sql, timeMs, deadline, signal, maxResponseBytes);
  const queryId = randomUUID();
  let result: DruidQueryResult;
  try {
    result = await transport.agentQuery(sql, { queryId, timeoutMs: timeMs, signal, maxResponseBytes });
  } catch (error) {
    if (error instanceof DruidAnswerTooLargeError) {
      // Closing the read does not stop the server's work, so the statement's own id is cancelled too.
      const cancel = await cancelAgentStatement(transport, queryId);
      throw new DruidBudgetRefusal(
        `${byteBudgetSentence(maxResponseBytes, budget.maxBytes)}; the server's answer passed that many bytes and was not read further; ${cancel}`,
        "byte-budget-refusal",
      );
    }
    if (deadline.aborted) throw timeBudgetError(timeMs, await cancelAgentStatement(transport, queryId));
    // A datasource the user may not read is the statement's to repair, never a failed sign-in.
    if (error instanceof DruidTransportError && error.is("FORBIDDEN")) throw new DruidQueryError(error.message);
    if (error instanceof DruidTransportError && error.is("TIMEOUT")) {
      throw new DruidBudgetRefusal(
        `${TIME_BUDGET_PREFIX}: the server stopped the statement at ${timeMs}ms`,
        "time-budget-refusal",
      );
    }
    throw mapDruidError(error);
  }
  return readAgentAnswer(result, Math.round(performance.now() - started), budget);
}

/** Runs one statement: the agent's read-only path for a read-only execute, the editor's otherwise. */
export async function execute(
  session: DruidSession,
  request: ExecuteRequest,
  ctx: CallContext,
): Promise<ExecuteAnswer> {
  try {
    if (request.readOnly !== undefined) return await executeReadOnly(session, request.statement, request.readOnly, ctx);
    return await executeEditor(session, request, ctx);
  } catch (error) {
    throw toThrown(error);
  }
}

// ============================================================================
// The object surface (#789) and the panels
// --------------------------------------------------------------------------
// Delegations and nothing else: the declaration, the statements and every
// measurement behind them live in `objects.ts` and `introspect.ts`, next to each
// other. A count never throws for a read failure: it answers
// `{ unavailable: <the server's own sentence> }` per kind, so Druid's words reach
// the one place a person is shown them.
// ============================================================================

/** What one read needs: the session's transport and the call's signal. */
function reader(session: DruidSession, ctx: CallContext): DruidReader {
  return { transport: session.transport, signal: ctx.signal };
}

/** The object tree: the schema, each kind's count, a kind's objects, and one object's or a folder's detail. */
async function tree(session: DruidSession, request: TreeRequest, ctx: CallContext): Promise<TreeAnswer> {
  try {
    const read = reader(session, ctx);
    switch (request.action) {
      case "containers":
        return { containers: await listContainers(read, request.parent) };
      case "count":
        return { counts: await countObjects(read, DRUID_OBJECT_MODEL, request.container) };
      case "list":
        return { objects: await listObjects(read, DRUID_OBJECT_MODEL, request.container, request.kind) };
      case "describe":
        return { detail: await describeObject(read, DRUID_OBJECT_MODEL, request.path, request.kind) };
      case "describeMany":
        return await describeObjects(read, DRUID_OBJECT_MODEL, request.container, request.kind, request.limit);
    }
  } catch (error) {
    throw toThrown(mapDruidError(error));
  }
}

/** One monitoring panel (`monitoring.ts`). */
export async function panel(
  session: DruidSession,
  request: MonitoringPanelRequest,
  ctx: CallContext,
): Promise<MonitoringPanelAnswer> {
  try {
    return await readPanel(reader(session, ctx), request);
  } catch (error) {
    throw toThrown(mapDruidError(error));
  }
}

/** The session's health, composed from the overview and the sessions (`introspect.ts`). */
export async function health(session: DruidSession, ctx: CallContext): Promise<HealthInfo> {
  try {
    return await getHealth(reader(session, ctx));
  } catch (error) {
    throw toThrown(mapDruidError(error));
  }
}

/**
 * The implementation the package's record serves, every session's transport built by `openTransport`: the request over
 * the SDK's text transport in the record (`http-transport.ts`), a recording one in a test.
 *
 * No console cancel: Druid publishes no catalog of running queries for a user to name one from, and the editor's
 * statement runs under no query id of the session's own. No maintenance: compaction and retention are Coordinator and
 * task concerns, and nothing in Studio's maintenance list has a Druid analogue reachable from SQL. No object source: no
 * kind has a definition text, since `CREATE` is not in Druid's grammar in any form.
 */
export function druidProviderImpl(openTransport: OpenDruidTransport): ProviderImpl<DruidSession> {
  return {
    open: (ctx) => openSession(openTransport, ctx),
    close: closeSession,
    health,
    console: { execute },
    objects: { tree },
    monitoring: { panel },
  };
}
