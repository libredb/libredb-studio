/**
 * InfluxDB 3's SQL session (InfluxDB spec 5.2, 6.2, 7): the session an `influxdb3` open builds, over
 * `/api/v3/query_sql`, read-only, one session database per connection (R1) whose tables are top-level objects (R16).
 * The legacy InfluxDB 3 provider's connect, query, agent read, tree and monitoring, as the record's calls.
 *
 * COMPOSITION AND DELEGATION ONLY. The wire is `client.ts` and `routes.ts` (`SQL_ROUTES`), the connection rules
 * `connection-options.ts`, the version `versions.ts`, the read policy `sql-policy.ts`, the session database
 * `run-database.ts`, the answer's shape `sql-results.ts`, the catalog reads `sql-objects.ts`, the agent's rules
 * `sql-agent-read.ts`, the monitoring mappings `monitoring.ts`, the bounds and runs `limiter.ts`, the time `time.ts`,
 * and every sentence of a failure `errors.ts`. What stays here is which reader each call makes, under which permit,
 * deadline and error context. Studio pages a console statement by writing `LIMIT` and `OFFSET` into its text (the
 * manifest's `sqlText.paging`), so the session sends the text it is handed and applies no page of its own.
 *
 * The closed route table and the 3.x planner are the boundary here (I8); the read policy runs on every text this
 * session sends all the same, its own catalog texts included (E6, E17), and what it refuses sends nothing. The agent's
 * read keeps its own rules in `sql-agent-read.ts`: the open checks the server is the measured line, and every agent
 * text passes the read policy and the `system` schema fence before it is sent.
 *
 * Every request takes one permit of InfluxDB 3's limiter table (E16) while it is in flight. A statement takes the
 * call's deadline, and its run is registered for `console.cancel`; the tree, health and the overview take
 * `min(10 s, the call's time left)`, and the open the same or the statement timeout it is handed where that is lower.
 * A cancel or a close drops the socket, which frees the server's work (spec 5.6).
 */
import type {
  CallContext,
  ExecuteAnswer,
  ExecuteRequest,
  HealthInfo,
  KindCount,
  MonitoringPanelAnswer,
  MonitoringPanelRequest,
  OpenAnswer,
  OpenContext,
  ReadOnlyExecute,
  TreeAnswer,
  TreeRequest,
} from "@libredb/provider-sdk/calls";
import { CallRefusalError } from "@libredb/provider-sdk/calls";
import { createInfluxClient, type InfluxAnswer, type InfluxClient, type InfluxSend } from "./client";
import {
  buildInfluxConnectionOptions,
  INFLUX_CELL_BUDGET,
  INFLUX_SURFACE_TIMEOUT_MS,
  type InfluxConnectionOptions,
  type InfluxShapeLimits,
} from "./connection-options";
import { INFLUX_ERROR_SENTENCES, InfluxAnswerError, type InfluxErrorContext, toInfluxError } from "./errors";
import { ConnectionError, DatabaseConfigError, QueryError, RefusedBeforeSendError, toThrown } from "./kinds";
import { createRunRegistry, type ProviderLimiter, providerLimiter, type RunRegistry } from "./limiter";
import { toInfluxHealth, toInfluxOverview } from "./monitoring";
import { callerBoundTruncationReason } from "./object-paths";
import type { InfluxAgentBudget } from "./read-only-budget";
import { SQL_ROUTES, type SqlRouteId } from "./routes";
import { resolveSessionDatabase } from "./run-database";
import {
  answerOf,
  type Built,
  errorContext,
  openCapMs,
  permitted,
  REFUSAL_STATUSES,
  SHAPE_LIMITS,
} from "./session-common";
import {
  agentReadFailure,
  agentResponseCap,
  assertCheckedServer,
  assertNoSystemTable,
  shapeAgentAnswer,
} from "./sql-agent-read";
import {
  countInfluxdb3Tables,
  describeInfluxdb3Table,
  type Influxdb3SurfaceContext,
  listInfluxdb3Tables,
  readInfluxdb3Databases,
} from "./sql-objects";
import { evaluateInfluxSql } from "./sql-policy";
import { shapeJsonlBody } from "./sql-results";
import { type CallBudget, callBudget } from "./time";
import {
  GENERATION_TRAITS,
  type InfluxGeneration,
  type InfluxServerVersion,
  pingNeedsHealth,
  readPing,
} from "./versions";

/** What one InfluxDB 3 open holds. */
export interface SqlSession {
  readonly kind: "sql";
  readonly options: InfluxConnectionOptions;
  readonly client: InfluxClient<SqlRouteId>;
  readonly version: InfluxServerVersion;
  /** The one database every read of this session sends as `db` (R1). */
  readonly database: string;
  readonly limiter: ProviderLimiter;
  /** The runs `console.cancel` reaches by run id; a run without one is not registered. */
  readonly runs: RunRegistry;
  /**
   * Opened to be sent statements under a read-only policy: the agent's session, whose open checked the server is the
   * line the boundary was measured on. Only it answers a read-only execute.
   */
  readonly agent: boolean;
}

/** The connect check of a Database the token cannot list (spec 6.2 step 3): one row is all it reads. */
const CHECK_LIMITS: InfluxShapeLimits = { rowCut: 1, cellBudget: INFLUX_CELL_BUDGET };
const DATABASE_CHECK = "SELECT 1";

/** One sentence of `INFLUX_ERROR_SENTENCES`, read by key; a renamed or reshaped key fails when the module loads. */
function sentenceText(key: string): string {
  const sentence = INFLUX_ERROR_SENTENCES[key];
  if (typeof sentence !== "string") throw new TypeError(`INFLUX_ERROR_SENTENCES.${key} is not a sentence.`);
  return sentence;
}

/** One sentence template of `INFLUX_ERROR_SENTENCES`, read by key, checked as `sentenceText` is. */
function sentenceTemplate(key: string): (...parts: string[]) => string {
  const template = INFLUX_ERROR_SENTENCES[key];
  if (typeof template !== "function") throw new TypeError(`INFLUX_ERROR_SENTENCES.${key} is not a template.`);
  return template;
}

/** The connect refusals errors.ts leaves to the open (spec 5.9, the connect table; R48). */
const SENTENCES = Object.freeze({
  noSqlOnVersion: sentenceTemplate("noSqlOnVersion"),
  pingForbiddenNoDatabase: sentenceText("pingForbiddenNoDatabase"),
  sqlDatabaseNotFound: sentenceTemplate("sqlDatabaseNotFound"),
});

/** Spec 5.2 step 1, the sentence of the InfluxQL pipeline (R28): `SQL_ROUTES` has no `params` key. */
const BOUND_PARAMETERS = "Studio does not send bound parameters; write the value in the statement.";
const NOT_AGENT = "Read-only execution requires a provider opened under the agent read-only profile";
const NO_ESTIMATE =
  "InfluxDB 3 composes its estimating plan as a statement, so the estimate-plan session mode is refused";
/** What `describeMany` says when the listing it describes stopped at its cap. */
const LISTING_CAP_REASON = "the table listing reads at most 2,000 tables";
/** What 3.x says in the 404 of a read whose `db` it does not have (R48): an answer, never a refused read. */
const DATABASE_NOT_FOUND = "database not found: ";
/** The media types the SQL routes answer with: `json` for the listing, `jsonl` for a query. */
const SQL_MEDIA_TYPES: ReadonlySet<string> = new Set(["application/json", "application/jsonl"]);

/** What a `/ping` 403 means on this engine (I10): a resource token, of a server that serves SQL, version unread. */
const RESOURCE_TOKEN_VERSION: InfluxServerVersion = Object.freeze({ generation: "v3", reported: null, build: null });

/** The answer's text when it is a 200 of JSON or jsonl; otherwise the answer is raised for errors.ts to word. */
function acceptedText(answer: InfluxAnswer): string {
  const media = (answer.contentType ?? "").split(";")[0].trim().toLowerCase();
  if (answer.status !== 200 || !SQL_MEDIA_TYPES.has(media)) throw new InfluxAnswerError(answer, SQL_ROUTES.query.path);
  return answer.text;
}

/** "InfluxDB 1.13.1", "InfluxDB 2.9.1": how the mis-pick sentence names a server that has no SQL endpoint. */
function serverName(reported: string): string {
  return `InfluxDB ${reported.replace(/^v/, "")}`;
}

/**
 * Spec 6.2 step 2. A 403 is a resource token (I10): generation `v3`, version unknown, and Database required. A 1.x
 * or 2.x version, which only `/health` reports, has no SQL endpoint; a server that names no version is left to the
 * listing, whose answer decides.
 */
async function readVersion(
  send: InfluxSend<SqlRouteId>,
  options: InfluxConnectionOptions,
  signal: AbortSignal,
): Promise<InfluxServerVersion> {
  const ping = await send({ route: "ping", values: {} }, signal);
  if (ping.status === 403) {
    if (options.database === undefined) throw new DatabaseConfigError(SENTENCES.pingForbiddenNoDatabase);
    return RESOURCE_TOKEN_VERSION;
  }
  if (ping.status !== 200 && ping.status !== 204) throw new InfluxAnswerError(ping, SQL_ROUTES.ping.path);
  const health = pingNeedsHealth(ping) ? await send({ route: "health", values: {} }, signal) : undefined;
  const version = readPing(ping, health);
  if (version.reported !== null && !GENERATION_TRAITS[version.generation].servesSql) {
    throw new ConnectionError(SENTENCES.noSqlOnVersion(serverName(version.reported)));
  }
  return version;
}

/** The databases the token lists, `_internal` removed; undefined when the server refuses the listing (403). */
async function readListing(send: InfluxSend<SqlRouteId>, signal: AbortSignal): Promise<readonly string[] | undefined> {
  try {
    return await readInfluxdb3Databases(send, signal);
  } catch (error) {
    if (error instanceof InfluxAnswerError && error.answer.status === 403) return undefined;
    throw error;
  }
}

/** `SELECT 1` against the session database under the open's deadline, reading one row (spec 6.2 step 3). */
async function checkDatabase(send: InfluxSend<SqlRouteId>, database: string, signal: AbortSignal): Promise<void> {
  const answer = await send({ route: "query", values: { db: database, q: DATABASE_CHECK } }, signal);
  shapeJsonlBody(acceptedText(answer), CHECK_LIMITS);
}

/**
 * The InfluxDB 3 open (spec 6.2): after the options' checks, the version from `/ping` (and `/health` when `/ping` names
 * none), refusing a 1.x or 2.x server before any `/api/v3` call; on the agent's session the check that the server is
 * the measured line; the databases the token lists; the session database from the field and the listing, checked with
 * `SELECT 1` when the listing was refused. Every read shares the open's deadline; a failure closes the client and is
 * worded with the phase `connect`.
 */
export async function openSql(built: Built, ctx: OpenContext): Promise<OpenAnswer<SqlSession>> {
  const agent = ctx.policy.readOnly && ctx.policy.sendsStatements;
  let options: InfluxConnectionOptions | undefined;
  let client: InfluxClient<SqlRouteId> | undefined;
  let generation: InfluxGeneration = "unknown";
  const budget = callBudget(ctx, openCapMs(ctx), built.now);
  try {
    options = buildInfluxConnectionOptions({
      engine: "influxdb3",
      connection: ctx.connection,
      ...(ctx.tls === undefined ? {} : { tls: ctx.tls }),
      ...(ctx.tunnelFarEnd === undefined ? {} : { tunnelFarEnd: ctx.tunnelFarEnd }),
      ...(ctx.seedId === undefined ? {} : { seedId: ctx.seedId }),
      refuseWrites: ctx.policy.refuseWrites,
    });
    const opened = createInfluxClient(options, SQL_ROUTES, ctx.socketEgress, built.createTransport);
    client = opened;
    const limiter = providerLimiter(built.tables.influxdb3);
    const send: InfluxSend<SqlRouteId> = (request, signal) => permitted(limiter, opened, request, signal);
    const version = await readVersion(send, options, budget.signal);
    generation = version.generation;
    if (agent) assertCheckedServer(version);
    const visible = await readListing(send, budget.signal);
    const session = resolveSessionDatabase({
      connection: options.database,
      visible,
      internalDatabase: GENERATION_TRAITS[generation].internalDatabase,
    });
    if ("refused" in session) throw new DatabaseConfigError(session.refused);
    // The listing was refused, so nothing has shown the field names a database this token reads (I10).
    if (visible === undefined) await checkDatabase(send, session.database, budget.signal);
    // R48: a readable listing without the field is the answer; the server matches names exactly, and so does this.
    else if (!visible.includes(session.database)) {
      throw new ConnectionError(SENTENCES.sqlDatabaseNotFound(session.database));
    }
    return {
      handle: {
        kind: "sql",
        options,
        client: opened,
        version,
        database: session.database,
        limiter,
        runs: createRunRegistry(),
        agent,
      },
    };
  } catch (error) {
    client?.close();
    throw toThrown(
      options === undefined ? error : toInfluxError(error, errorContext(options, "connect", generation, budget)),
    );
  }
}

/**
 * One console statement: refused before anything is sent when it binds parameters or is not one statement the policy
 * allows; otherwise sent with the session database as `db` under its run's signal, which aborts at the call's deadline
 * or at its cancel by run id. Studio's host refuses `params` before the record is called, since the manifest does not
 * honour them; the session refuses them too, as the legacy provider did.
 */
export async function executeSql(
  built: Built,
  session: SqlSession,
  request: ExecuteRequest,
  ctx: CallContext,
): Promise<ExecuteAnswer> {
  if (request.readOnly !== undefined) return readOnlyExecute(built, session, request.statement, request.readOnly, ctx);
  try {
    const text = request.statement;
    // `SQL_ROUTES` has no `params` key; an empty list binds nothing.
    if (request.params !== undefined && request.params.length > 0) throw new QueryError(BOUND_PARAMETERS);
    const { options, version, database } = session;
    // The byte cap (E10) is the policy's first rule, counted before the text is read.
    const verdict = evaluateInfluxSql(text);
    if (!verdict.allowed) throw new QueryError(verdict.message);
    const budget = callBudget(ctx, Number.POSITIVE_INFINITY, built.now);
    const context = errorContext(options, "query", version.generation, budget, database);
    const runHandle = session.runs.begin(request.runId, budget.signal);
    try {
      const started = performance.now();
      const answer = await permitted(
        session.limiter,
        session.client,
        { route: "query", values: { db: database, q: text } },
        runHandle.signal,
      );
      const executionTimeMs = Math.round(performance.now() - started);
      const shaped = shapeJsonlBody(acceptedText(answer), SHAPE_LIMITS);
      return answerOf(shaped, shaped.cut, executionTimeMs);
    } catch (error) {
      throw toInfluxError(error, context);
    } finally {
      runHandle.end();
    }
  } catch (error) {
    throw toThrown(error);
  }
}

/**
 * An agent request's failure in the agent's words: an answer past the response cap or a request past its deadline is
 * the shared budget refusal, also where the error table worded a stop at the deadline that the transport read as a
 * cancel; anything else is the error table's.
 */
function agentFailure(error: unknown, budget: InfluxAgentBudget, context: InfluxErrorContext): unknown {
  const refusal = agentReadFailure(error, budget);
  if (refusal !== undefined) return refusal;
  const worded = toInfluxError(error, context);
  // The second pass catches a stop at the deadline that the transport read as a cancel: the table words it a timeout.
  return agentReadFailure(worded, budget) ?? worded;
}

/**
 * One agent statement (the read-only execute). Only on the agent's session; an estimating plan is refused, and the
 * read policy and then the `system` schema fence run, before anything is sent. The engine holds the boundary: the
 * open checked the server is InfluxDB 3.12 Core, whose planner refuses every write, DDL, COPY, SET and transaction
 * statement on the query route, whatever the token (`sql-agent-read.ts`). The statement is sent with the session
 * database as `db` and nothing else the caller chose, under the call's deadline and a response cap taken from the byte
 * budget; a result past the row, cell or byte budget is refused, never cut. Studio checks the budget's fields before
 * any package is called.
 */
async function readOnlyExecute(
  built: Built,
  session: SqlSession,
  statement: string,
  readOnly: ReadOnlyExecute,
  ctx: CallContext,
): Promise<ExecuteAnswer> {
  try {
    if (!session.agent) throw new QueryError(NOT_AGENT);
    if (readOnly.mode !== undefined && readOnly.mode !== "execute") throw new QueryError(NO_ESTIMATE);
    const verdict = evaluateInfluxSql(statement);
    if (!verdict.allowed) throw new RefusedBeforeSendError(verdict.message);
    assertNoSystemTable(statement);
    const { client, options, version, database, limiter } = session;
    const time = callBudget(ctx, Number.POSITIVE_INFINITY, built.now);
    const budget: InfluxAgentBudget = {
      statementTimeoutMs: time.ms,
      maxResultRows: readOnly.budget.maxRows,
      maxResultBytes: readOnly.budget.maxBytes,
    };
    const context = errorContext(options, "query", version.generation, time, database);
    try {
      const started = performance.now();
      const answer = await permitted(
        limiter,
        client,
        { route: "query", values: { db: database, q: statement } },
        time.signal,
        agentResponseCap(budget),
      );
      const executionTimeMs = Math.round(performance.now() - started);
      return answerOf({ ...shapeAgentAnswer(acceptedText(answer), budget), warnings: [] }, false, executionTimeMs);
    } catch (error) {
      throw agentFailure(error, budget, context);
    }
  } catch (error) {
    throw toThrown(error);
  }
}

/** One surface call: its reads under one deadline, `min(10 s, the call's time left)`, each with its own permit. */
async function surfaceCall<T>(
  built: Built,
  session: SqlSession,
  ctx: CallContext,
  read: (context: Influxdb3SurfaceContext) => Promise<T>,
): Promise<T> {
  const { client, options, version, database, limiter } = session;
  const budget: CallBudget = callBudget(ctx, INFLUX_SURFACE_TIMEOUT_MS, built.now);
  try {
    return await read({
      send: (request, signal) => permitted(limiter, client, request, signal),
      signal: budget.signal,
      sessionDatabase: database,
    });
  } catch (error) {
    throw toThrown(toInfluxError(error, errorContext(options, "surface", version.generation, budget, database)));
  }
}

/**
 * The bounded fallback the Qdrant provider set: one listing, then one schema read per table, one after another. A
 * caller's `limit` and the listing's own cap are each reported on `truncated`.
 */
async function describeMany(context: Influxdb3SurfaceContext, limit: number | undefined): Promise<TreeAnswer> {
  const { tables, truncated } = await listInfluxdb3Tables(context);
  const callerCut = limit !== undefined && tables.length > limit;
  const described = callerCut ? tables.slice(0, limit) : tables;
  const details = [];
  for (const table of described) {
    // oxlint-disable-next-line no-await-in-loop -- one table at a time keeps one call's reads to one permit.
    details.push(await describeInfluxdb3Table(context, table.path));
  }
  if (callerCut) return { details, truncated: { limit, reason: callerBoundTruncationReason(limit) } };
  if (truncated) return { details, truncated: { limit: tables.length, reason: LISTING_CAP_REASON } };
  return { details };
}

/**
 * One tree request. The session database has no container node, so no container is offered and nothing is sent;
 * Studio's host refuses a container path that is not empty and a kind the model does not state before the record is
 * called (`checkTreeRequest`). A describe's path that is not one segment is refused by `describeInfluxdb3Table`
 * before any request.
 */
export async function treeSql(
  built: Built,
  session: SqlSession,
  request: TreeRequest,
  ctx: CallContext,
): Promise<TreeAnswer> {
  switch (request.action) {
    case "containers":
      return { containers: [] };
    case "count":
      return { counts: { table: await surfaceCall(built, session, ctx, countInfluxdb3Tables) } };
    case "list":
      return { objects: [...(await surfaceCall(built, session, ctx, listInfluxdb3Tables)).tables] };
    case "describe":
      return {
        detail: await surfaceCall(built, session, ctx, (context) => describeInfluxdb3Table(context, request.path)),
      };
    case "describeMany":
      return surfaceCall(built, session, ctx, (context) => describeMany(context, request.limit));
  }
}

/** `GET /ping`: reachability only, never evidence of what the token may read; a non-refusal failure throws. */
export async function healthSql(built: Built, session: SqlSession, ctx: CallContext): Promise<HealthInfo> {
  const { client, options, version, limiter } = session;
  const budget = callBudget(ctx, INFLUX_SURFACE_TIMEOUT_MS, built.now);
  try {
    const ping = await permitted(limiter, client, { route: "ping", values: {} }, budget.signal);
    // Any 2xx is reachability, and so is a refusal (spec 7); a 5xx is a server that answers but does not work.
    const failed = (ping.status < 200 || ping.status > 299) && !REFUSAL_STATUSES.has(ping.status);
    if (failed) throw new InfluxAnswerError(ping, SQL_ROUTES.ping.path);
  } catch (error) {
    throw toThrown(toInfluxError(error, errorContext(options, "surface", version.generation, budget)));
  }
  return toInfluxHealth();
}

/**
 * The version, the session database and its tables (R24), the listing capped; a listing the server refuses (a 401,
 * 403 or 404) counts none, never a throw (spec 7); any other failure is thrown, worded, and so is the 404 that says the
 * session database is not found (R48), as the tree throws it.
 */
export async function panelSql(
  built: Built,
  session: SqlSession,
  request: MonitoringPanelRequest,
  ctx: CallContext,
): Promise<MonitoringPanelAnswer> {
  if (request.panel !== "overview") {
    // Studio's host and the SDK's serve send only a panel the manifest offers (`checkMonitoringPanelRequest`), so
    // another one is a caller that skipped that check, refused as they refuse it.
    throw new CallRefusalError([{ rule: "request-panel-not-offered", pointer: "/panel" }]);
  }
  const overview = await surfaceCall(built, session, ctx, async (context) => {
    let count: KindCount = { count: 0 };
    try {
      count = await countInfluxdb3Tables(context);
    } catch (error) {
      const refused =
        error instanceof InfluxAnswerError &&
        REFUSAL_STATUSES.has(error.answer.status) &&
        !(error.answer.status === 404 && error.answer.text.includes(DATABASE_NOT_FOUND));
      if (!refused) throw error;
    }
    // The reader answers `{ count }` or a floor with `sampledFrom` past the cap; `unavailable` is not its answer.
    if ("unavailable" in count) throw new TypeError(`The table count answered unavailable: ${count.unavailable}`);
    return toInfluxOverview({
      version: session.version,
      sessionDatabase: session.database,
      objectCount: count.count,
      objectCountCut: "sampledFrom" in count,
      objects: "tables",
    });
  });
  return { overview };
}
