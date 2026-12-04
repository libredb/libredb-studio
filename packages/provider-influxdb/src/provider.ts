/**
 * InfluxDB's provider implementation (InfluxDB spec 5.1, 6.2, 7): one record for the package's two engines, read-only
 * on every line. The engine is chosen once, at the open (`ctx.engine`), from one table (`ENGINE_OPENS`), and every
 * later call reads the session's own kind, so a handle of one engine never reaches the other's code: `influxdb`
 * opens an InfluxQL session over the v1 `/query` routes, and `influxdb3`'s SQL session is not in this package yet, so
 * its open is refused by name before anything is built or sent.
 *
 * COMPOSITION AND DELEGATION ONLY. The wire is `client.ts` and `routes.ts`, the connection rules
 * `connection-options.ts`, the version `versions.ts`, the read policy `policy.ts`, the run database `run-database.ts`,
 * the answer's shape `influxql-results.ts`, the catalog reads `influxql-objects.ts`, the monitoring mappings
 * `monitoring.ts`, the agent's rules `agent-statement.ts` and `influxql-agent-read.ts`, the bounds and runs
 * `limiter.ts`, the time and stop words `time.ts`, the object path rule `object-paths.ts`, and every sentence of a
 * failure `errors.ts`. What stays here is which reader each call makes, on which session, under which permit,
 * deadline and error context.
 *
 * On 1.x and 2.x the read policy is the only boundary before `DROP DATABASE`, so it runs on every text this record
 * sends, its own catalog texts included (E6), and what it refuses sends nothing (E2). The generation `/ping` reports
 * decides only whether `_internal` is browsed; it never changes a verdict of the policy (E7).
 *
 * A SESSION IS ONE OPEN: its options, its client over one transport, the version and the database listing the open
 * read, the run registry `console.cancel` reaches by run id, and its limiter over its engine's one table, which
 * `influxdbProviderImpl` builds once per engine with `INFLUX_LIMITER_OPTIONS`; Studio's host builds the implementation
 * once per process, so a table's bound is the process's. Every request takes one permit while it is in flight.
 *
 * EVERY SOCKET GOES THROUGH THE CALL'S EGRESS SERVICE: the session's one transport resolves its host through the lookup
 * the open's service answered (`client.ts`, `egress.ts`), and an open without the service is refused by name before
 * any transport is built. A refusal of the service reaches the caller as the very object.
 *
 * TIME IS THE CALL'S DEADLINE, in whole seconds, floored (`time.ts`): the open, a tree call, the health read and the
 * overview take at most 10 s of it, every read of a call sharing that one deadline (R43), and a statement and the
 * agent's read all of it. A stop at the deadline answers the timeout naming it, also where the transport read the
 * host's stop as a cancel (`InfluxErrorContext.stoppedAtDeadline`), and a caller's stop before it a cancel; a permit
 * wait stopped either way answers the same. No `KILL QUERY` is ever sent: a cancel or a close drops the socket, which
 * stops the server's work (spec 5.6).
 *
 * A session opened to be sent statements under a read-only policy is the agent's: its open proves the principal reads
 * only (`influxql-agent-read.ts`), and its read-only execute proves it again before every request, with no verdict
 * kept; a result past the row, cell or byte budget is refused, never cut.
 */
import type {
  CallContext,
  ExecuteAnswer,
  ExecuteRequest,
  HealthInfo,
  MonitoringPanelAnswer,
  MonitoringPanelRequest,
  OpenAnswer,
  OpenContext,
  ProviderImpl,
  ReadOnlyExecute,
  TreeAnswer,
  TreeRequest,
  Warning,
} from "@libredb/provider-sdk/calls";
import { CallRefusalError, rowsSource } from "@libredb/provider-sdk/calls";
import { readInfluxqlAgentStatement } from "./agent-statement";
import {
  createInfluxClient,
  type InfluxAnswer,
  type InfluxClient,
  type InfluxRequest,
  type InfluxTransportFactory,
} from "./client";
import {
  buildInfluxConnectionOptions,
  INFLUX_CELL_BUDGET,
  INFLUX_LIMITER_OPTIONS,
  INFLUX_LIST_CAP,
  INFLUX_ROW_CUT,
  INFLUX_SURFACE_TIMEOUT_MS,
  type InfluxConnectionOptions,
  type InfluxType,
} from "./connection-options";
import { InfluxAnswerError, InfluxAnswerShapeError, type InfluxErrorContext, toInfluxError } from "./errors";
import {
  influxqlAgentReadFailure,
  influxqlAgentResponseCap,
  proveInfluxqlAgentPrincipal,
  shapeInfluxqlAgentAnswer,
} from "./influxql-agent-read";
import {
  countInfluxqlMeasurements,
  describeInfluxqlMeasurement,
  type InfluxqlCatalogContext,
  listInfluxqlMeasurements,
  readInfluxqlDatabaseListing,
  readInfluxqlDatabases,
} from "./influxql-objects";
import { InfluxqlQuoteError } from "./influxql-quote";
import { shapeInfluxqlBody } from "./influxql-results";
import { DatabaseConfigError, ExecutionProfileError, QueryError, RefusedBeforeSendError, toThrown } from "./kinds";
import { lexInfluxql } from "./lexer";
import {
  createEngineTable,
  createRunRegistry,
  type EngineTable,
  type ProviderLimiter,
  providerLimiter,
  type RunRegistry,
} from "./limiter";
import { toInfluxHealth, toInfluxOverview } from "./monitoring";
import { assertObjectPathShape, callerBoundTruncationReason } from "./object-paths";
import { evaluateInfluxql, INFLUXQL_POLICY_SENTENCES } from "./policy";
import type { InfluxAgentBudget } from "./read-only-budget";
import { INFLUXQL_ROUTES, type InfluxqlRouteId } from "./routes";
import { resolveRunDatabase } from "./run-database";
import { type CallBudget, callBudget } from "./time";
import { InfluxTransportFailure } from "./transport-failures";
import {
  GENERATION_TRAITS,
  type InfluxGeneration,
  type InfluxServerVersion,
  pingNeedsHealth,
  readPing,
} from "./versions";

/**
 * The seams the implementation is built over. Studio's host passes none, so the client builds the SDK's text
 * transport, its own default, and the clock is `Date.now`, the clock Studio's deadlines are written on. A test passes
 * a recording transport and a fixed clock, so every figure a sentence names is one it set.
 */
export interface InfluxSeams {
  readonly createTransport?: InfluxTransportFactory;
  readonly now?: () => number;
}

/** What one InfluxQL open holds. */
export interface InfluxqlSession {
  readonly kind: "influxql";
  readonly options: InfluxConnectionOptions;
  readonly client: InfluxClient<InfluxqlRouteId>;
  readonly version: InfluxServerVersion;
  /** The databases `SHOW DATABASES` listed at the open, `_internal` left out where the generation hides it, capped. */
  readonly visible: readonly string[];
  /** The listing held more than `INFLUX_LIST_CAP` databases, so a count over `visible` is a floor (R43). */
  readonly visibleCut: boolean;
  readonly limiter: ProviderLimiter;
  /** The runs `console.cancel` reaches by run id; a run without one is not registered. */
  readonly runs: RunRegistry;
  /** Opened to be sent statements under a read-only policy: the agent's session, whose principal is proved. */
  readonly proves: boolean;
}

/** A session of the record: one kind per engine; InfluxDB 3's SQL session joins this union when it is ported. */
export type InfluxSessionHandle = InfluxqlSession;

/** What the implementation's calls share: the seams it was built over and its one limiter table per engine. */
interface Built {
  readonly createTransport?: InfluxTransportFactory;
  readonly now: () => number;
  readonly tables: Readonly<Record<InfluxType, EngineTable>>;
}

/** A run's bounds (spec 5.5): the row cut and the cell budget, reported on the answer's `boundApplied`. */
const SHAPE_LIMITS = { rowCut: INFLUX_ROW_CUT, cellBudget: INFLUX_CELL_BUDGET } as const;

/** What `describeMany` says when the listing it describes stopped at its cap. */
const LISTING_CAP_REASON = "the measurement listing reads at most 2,000 measurements";
/**
 * The statuses with which the server refuses a read (spec 7: "a read the server refuses yields its empty answer"),
 * as the error table reads them: a credential it does not accept, one without the grant, and a route it does not serve.
 */
const REFUSAL_STATUSES: ReadonlySet<number> = new Set([401, 403, 404]);
/** What a permit wait stopped says, in the shared transport's words for a stop. */
const WAIT_STOPPED = "The request was stopped while it waited for a permit";
const NOT_AGENT = "Read-only execution requires a provider opened under the agent read-only profile";
const NO_ESTIMATE = "InfluxDB composes no estimating plan for the agent";
/** The refusal of an `influxdb3` open until its SQL session is ported. */
const SQL_NOT_SERVED = "This InfluxDB package does not serve InfluxDB 3 (SQL) yet, so nothing was sent.";

/**
 * The statements that read no database, as their leading keywords: `SHOW DATABASES` (spec 5.8) and the server-wide
 * `SHOW` forms R44 names, each of which 1.13.1 answered as admin with no `db` (measured live, E1B-fix).
 */
const SERVER_WIDE_STATEMENTS: readonly (readonly string[])[] = [
  ["SHOW", "DATABASES"],
  ["SHOW", "USERS"],
  ["SHOW", "GRANTS", "FOR"],
  ["SHOW", "QUERIES"],
  ["SHOW", "STATS"],
  ["SHOW", "DIAGNOSTICS"],
  ["SHOW", "SHARDS"],
  ["SHOW", "SHARD", "GROUPS"],
  ["SHOW", "SUBSCRIPTIONS"],
  ["SHOW", "CONTINUOUS", "QUERIES"],
];
const SERVER_WIDE_WORDS = Math.max(...SERVER_WIDE_STATEMENTS.map((statement) => statement.length));
const INSIGNIFICANT: ReadonlySet<string> = new Set(["whitespace", "line-comment", "block-comment"]);

/** False exactly for a server-wide statement, which is sent with no `db` (spec 5.8, R44); read from its tokens. */
function needsDatabase(text: string): boolean {
  const words = lexInfluxql(text)
    .filter((token) => !INSIGNIFICANT.has(token.kind))
    .slice(0, SERVER_WIDE_WORDS);
  return !SERVER_WIDE_STATEMENTS.some((statement) =>
    statement.every((word, index) => words[index]?.kind === "keyword" && words[index].value === word),
  );
}

/** A refusal in spec 7's sense: a refusal status, or a statement the server answered with its error. */
function isRefusal(error: unknown): boolean {
  if (error instanceof InfluxAnswerError) return REFUSAL_STATUSES.has(error.answer.status);
  return error instanceof InfluxAnswerShapeError && error.fault === "statement-error";
}

/** The session `handle` is, read by its kind: a handle of another kind is a defect of the caller, never read. */
function influxqlSession(handle: InfluxSessionHandle): InfluxqlSession {
  const kind: unknown = (handle as { readonly kind?: unknown }).kind;
  if (kind !== "influxql") throw new Error(`The InfluxQL record was handed a session of kind ${JSON.stringify(kind)}`);
  return handle;
}

/** What errors.ts needs to word a failure of one call. */
function errorContext(
  options: InfluxConnectionOptions,
  phase: InfluxErrorContext["phase"],
  generation: InfluxGeneration,
  budget: CallBudget,
  database: string | undefined = options.database,
): InfluxErrorContext {
  return {
    type: options.type,
    phase,
    endpoint: options.endpoint,
    generation,
    hasUser: options.hasUser,
    database,
    timeoutMs: budget.ms,
    stoppedAtDeadline: () => budget.stoppedAtDeadline(),
    responseCapBytes: options.responseCapBytes,
    secretForms: options.secretForms,
  };
}

/**
 * A failure in the error table's words. The quoter's refusal extends plain `Error`, which errors.ts does not read and
 * would word as unrecognised, so it is the statement refusal it is, here.
 */
function failure(error: unknown, context: InfluxErrorContext): unknown {
  if (error instanceof InfluxqlQuoteError) return new QueryError(error.message);
  return toInfluxError(error, context);
}

/**
 * The words a stopped permit wait answers: the transport's stop, which the error table words as the timeout when the
 * stop came at the deadline and as a cancel when the caller went before it (`InfluxErrorContext.stoppedAtDeadline`),
 * the one rule a request stopped in flight is worded by too.
 */
function waitStop(): Error {
  return new InfluxTransportFailure("aborted", WAIT_STOPPED);
}

/** One request under its own limiter permit, released when it settles; `maxResponseBytes` lowers its response cap. */
async function permitted(
  limiter: ProviderLimiter,
  client: InfluxClient<InfluxqlRouteId>,
  request: InfluxRequest<InfluxqlRouteId>,
  signal: AbortSignal,
  maxResponseBytes?: number,
): Promise<InfluxAnswer> {
  const ticket = await limiter.acquire(signal, waitStop);
  try {
    return await client.send(request, signal, maxResponseBytes);
  } finally {
    ticket.release();
  }
}

/** Lower-case hex, fresh for each proof, so the probe's measurement is one no one wrote. */
function freshNonce(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(8)), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * The proof that the principal reads only (`influxql-agent-read.ts`), on the client the statements go out on and under
 * the deadline of the call it precedes. Each proof's write probe names a measurement of its own.
 */
function proveAgentPrincipal(
  limiter: ProviderLimiter,
  client: InfluxClient<InfluxqlRouteId>,
  options: InfluxConnectionOptions,
  generation: InfluxGeneration,
  budget: CallBudget,
): Promise<void> {
  return proveInfluxqlAgentPrincipal({
    send: (request, signal) => permitted(limiter, client, request, signal),
    signal: budget.signal,
    generation,
    database: options.database,
    hasUser: Object.hasOwn(options.headers, "authorization"),
    nonce: freshNonce(),
  });
}

/**
 * The InfluxQL open (spec 6.2): after the options' checks, `/ping` (and `/health` when `/ping` names no version) for
 * the generation, then the authenticated read `SHOW DATABASES`, whose listing is kept for the run database's
 * only-visible step, and on the agent's session the principal's proof. All share the surface deadline; a failure
 * closes the client and is worded with the phase `connect`.
 */
async function openInfluxql(built: Built, ctx: OpenContext): Promise<OpenAnswer<InfluxSessionHandle>> {
  const proves = ctx.policy.readOnly && ctx.policy.sendsStatements;
  let options: InfluxConnectionOptions | undefined;
  let client: InfluxClient<InfluxqlRouteId> | undefined;
  let generation: InfluxGeneration = "unknown";
  const budget = callBudget(ctx, INFLUX_SURFACE_TIMEOUT_MS, built.now);
  try {
    options = buildInfluxConnectionOptions({
      engine: "influxdb",
      connection: ctx.connection,
      ...(ctx.tls === undefined ? {} : { tls: ctx.tls }),
      ...(ctx.tunnelFarEnd === undefined ? {} : { tunnelFarEnd: ctx.tunnelFarEnd }),
      ...(ctx.seedId === undefined ? {} : { seedId: ctx.seedId }),
      refuseWrites: ctx.policy.refuseWrites,
    });
    const opened = createInfluxClient(options, INFLUXQL_ROUTES, ctx.socketEgress, built.createTransport);
    client = opened;
    const limiter = providerLimiter(built.tables.influxdb);
    const send = (request: InfluxRequest<InfluxqlRouteId>, signal: AbortSignal) =>
      permitted(limiter, opened, request, signal);
    const ping = await send({ route: "ping", values: {} }, budget.signal);
    if (ping.status !== 200 && ping.status !== 204) throw new InfluxAnswerError(ping, INFLUXQL_ROUTES.ping.path);
    const health = pingNeedsHealth(ping) ? await send({ route: "health", values: {} }, budget.signal) : undefined;
    const version = readPing(ping, health);
    generation = version.generation;
    const listing = await readInfluxqlDatabaseListing(
      { send, signal: () => budget.signal, generation },
      options.database,
    );
    if (proves) await proveAgentPrincipal(limiter, opened, options, generation, budget);
    return {
      handle: {
        kind: "influxql",
        options,
        client: opened,
        version,
        visible: listing.containers.map((container) => container.name),
        visibleCut: listing.cut,
        limiter,
        runs: createRunRegistry(),
        proves,
      },
    };
  } catch (error) {
    client?.close();
    throw toThrown(
      options === undefined ? error : failure(error, errorContext(options, "connect", generation, budget)),
    );
  }
}

/** The `influxdb3` open, refused by name until its SQL session is ported; nothing is built or sent. */
async function refuseSqlOpen(): Promise<OpenAnswer<InfluxSessionHandle>> {
  throw toThrown(new DatabaseConfigError(SQL_NOT_SERVED));
}

/** Each engine's open: the one place the engine is read. */
const ENGINE_OPENS: Readonly<
  Record<InfluxType, (built: Built, ctx: OpenContext) => Promise<OpenAnswer<InfluxSessionHandle>>>
> = Object.freeze({ influxdb: openInfluxql, influxdb3: refuseSqlOpen });

/**
 * The open of the engine `ctx` names.
 *
 * @throws {Error} For an engine the package does not declare, a defect of the caller: Studio's host opens only an
 * engine the manifest states.
 */
async function open(built: Built, ctx: OpenContext): Promise<OpenAnswer<InfluxSessionHandle>> {
  if (!Object.hasOwn(ENGINE_OPENS, ctx.engine)) {
    throw new Error(`The InfluxDB record was asked to open the engine ${JSON.stringify(ctx.engine)}`);
  }
  return ENGINE_OPENS[ctx.engine as InfluxType](built, ctx);
}

/** One warning as the contract carries it: its message, and its code and severity where it states them. */
function contractWarning({ message, code, severity }: Warning): Warning {
  return { message, ...(code === undefined ? {} : { code }), ...(severity === undefined ? {} : { severity }) };
}

/**
 * One result as the contract carries it: one positional result of the shaped fields and rows, the server's notices
 * as its warnings, and its time. A result the row cut or the cell budget cut is `boundApplied`, as the legacy
 * provider answered its `pagination.wasLimited`; no page is applied, since the text carries its own bounds (I19).
 */
function answerOf(
  shaped: {
    readonly fields: readonly string[];
    readonly rows: readonly Record<string, unknown>[];
    readonly warnings: readonly Warning[];
  },
  cut: boolean,
  executionTimeMs: number,
): ExecuteAnswer {
  const { fields } = shaped;
  return {
    results: [
      rowsSource(
        fields.map((name) => ({ name })),
        shaped.rows.map((row) => fields.map((field) => row[field])),
        shaped.rows.length,
      ),
    ],
    warnings: shaped.warnings.map(contractWarning),
    executionTimeMs,
    pageApplied: false,
    ...(cut ? { boundApplied: true as const } : {}),
  };
}

/**
 * One console statement: refused before anything is sent when it binds parameters (J1 2), is longer than the policy
 * reads, is not one read the policy allows, or names no database the run can take; otherwise sent under its run's
 * signal, which aborts at the call's deadline or at its cancel by run id. Studio's host refuses `params` before the
 * record is called, since the manifest does not honour them; the record refuses them too, as the legacy provider did.
 */
async function execute(
  built: Built,
  handle: InfluxSessionHandle,
  request: ExecuteRequest,
  ctx: CallContext,
): Promise<ExecuteAnswer> {
  const session = influxqlSession(handle);
  if (request.readOnly !== undefined) return readOnlyExecute(built, session, request.statement, request.readOnly, ctx);
  try {
    const text = request.statement;
    // A bound parameter can supply a regex the policy never read (J1 2); an empty list binds nothing.
    if (request.params !== undefined && request.params.length > 0) {
      throw new QueryError(INFLUXQL_POLICY_SENTENCES.boundParameter);
    }
    const { options, version } = session;
    // The policy counts the text's bytes before it lexes it (E10), so a text over the bound is never lexed.
    const verdict = evaluateInfluxql(text);
    if (!verdict.allowed) throw new QueryError(verdict.message);
    const run = resolveRunDatabase({
      namedDatabases: verdict.namedDatabases,
      needsDatabase: needsDatabase(text),
      connection: options.database,
      visible: session.visible,
      internalDatabase: GENERATION_TRAITS[version.generation].internalDatabase,
    });
    if ("refused" in run) throw new QueryError(run.refused);
    const values: Readonly<Record<string, string>> =
      run.database === undefined ? { q: text } : { q: text, db: run.database };
    const budget = callBudget(ctx, Number.POSITIVE_INFINITY, built.now);
    const context = errorContext(options, "query", version.generation, budget, run.database);
    const runHandle = session.runs.begin(request.runId, budget.signal);
    try {
      // R53: a SELECT is read chunked; a SHOW or an EXPLAIN is read whole, as one document per statement.
      const route: InfluxqlRouteId = verdict.statement === "SELECT" ? "query" : "query-unchunked";
      const started = performance.now();
      const answer = await permitted(session.limiter, session.client, { route, values }, runHandle.signal);
      const executionTimeMs = Math.round(performance.now() - started);
      if (answer.status !== 200) throw new InfluxAnswerError(answer, INFLUXQL_ROUTES.query.path);
      const shaped = shapeInfluxqlBody(answer.text, SHAPE_LIMITS, options.secretForms);
      return answerOf(shaped, shaped.cut, executionTimeMs);
    } catch (error) {
      throw failure(error, context);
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
  const refusal = influxqlAgentReadFailure(error, budget);
  if (refusal !== undefined) return refusal;
  const worded = failure(error, context);
  // The second pass catches a stop at the deadline that the transport read as a cancel: the table words it a timeout.
  return influxqlAgentReadFailure(worded, budget) ?? worded;
}

/**
 * One agent statement (the read-only execute). Only on the agent's session; an estimating plan and a statement the
 * agent's reader refuses are refused before anything is sent. Then, under the call's deadline, the principal is proved
 * again, with no verdict kept from the open or the statement before, and the statement is sent with the connection's
 * database as `db` and nothing else the caller chose. A result past the row, cell or byte budget is refused, never
 * cut; past the deadline the request is dropped, which ends the server's work. Studio checks the budget's fields before
 * any package is called.
 */
async function readOnlyExecute(
  built: Built,
  session: InfluxqlSession,
  statement: string,
  readOnly: ReadOnlyExecute,
  ctx: CallContext,
): Promise<ExecuteAnswer> {
  try {
    if (!session.proves) throw new RefusedBeforeSendError(NOT_AGENT);
    if (readOnly.mode !== undefined && readOnly.mode !== "execute") throw new RefusedBeforeSendError(NO_ESTIMATE);
    const reading = readInfluxqlAgentStatement(statement);
    if (!reading.ok) throw new RefusedBeforeSendError(reading.message);
    const { client, options, version, limiter } = session;
    const time = callBudget(ctx, Number.POSITIVE_INFINITY, built.now);
    const budget: InfluxAgentBudget = {
      statementTimeoutMs: time.ms,
      maxResultRows: readOnly.budget.maxRows,
      maxResultBytes: readOnly.budget.maxBytes,
    };
    const context = errorContext(options, "query", version.generation, time);
    const started = performance.now();
    let answer: InfluxAnswer;
    try {
      await proveAgentPrincipal(limiter, client, options, version.generation, time);
      // A SELECT is read chunked; a SHOW or an EXPLAIN whole (R53). The route table fixes every other key.
      const route: InfluxqlRouteId = reading.statement === "SELECT" ? "query" : "query-unchunked";
      const values = { db: options.database as string, q: statement };
      answer = await permitted(limiter, client, { route, values }, time.signal, influxqlAgentResponseCap(budget));
    } catch (error) {
      if (error instanceof ExecutionProfileError) throw error;
      throw agentFailure(error, budget, context);
    }
    const executionTimeMs = Math.round(performance.now() - started);
    try {
      if (answer.status !== 200) throw new InfluxAnswerError(answer, INFLUXQL_ROUTES.query.path);
      return answerOf(shapeInfluxqlAgentAnswer(answer.text, budget, options.secretForms), false, executionTimeMs);
    } catch (error) {
      throw error instanceof QueryError ? error : failure(error, context);
    }
  } catch (error) {
    throw toThrown(error);
  }
}

/**
 * One surface call: every read of the call under the call's one surface deadline (R43), so a listing of many
 * databases or measurements cannot stretch it read by read; each read has its own permit; the failure is worded.
 */
async function surfaceCall<T>(
  built: Built,
  session: InfluxqlSession,
  ctx: CallContext,
  read: (context: InfluxqlCatalogContext) => Promise<T>,
): Promise<T> {
  const { client, options, version, limiter } = session;
  const budget = callBudget(ctx, INFLUX_SURFACE_TIMEOUT_MS, built.now);
  try {
    return await read({
      send: (request, signal) => permitted(limiter, client, request, signal),
      signal: () => budget.signal,
      generation: version.generation,
    });
  } catch (error) {
    throw toThrown(failure(error, errorContext(options, "surface", version.generation, budget)));
  }
}

/** Whether `database` holds more than `INFLUX_LIST_CAP` measurements, from the count read's floor. */
async function listingWasCut(context: InfluxqlCatalogContext, database: string): Promise<boolean> {
  const count = (await countInfluxqlMeasurements(context, database)).measurement;
  return "sampledFrom" in count;
}

/**
 * InfluxQL has no read that describes every measurement at once, so this is the bounded fallback: one listing, then
 * two key reads per measurement, one after another. A caller's `limit` and the listing's own cap are each reported
 * on `truncated`.
 */
async function describeMany(
  context: InfluxqlCatalogContext,
  database: string,
  limit: number | undefined,
): Promise<TreeAnswer> {
  const objects = await listInfluxqlMeasurements(context, database);
  // Read before the key reads: the listing trims its `LIMIT 2001` read to 2,000, so a full listing is asked again.
  const listingCut = objects.length === INFLUX_LIST_CAP && (await listingWasCut(context, database));
  const callerCut = limit !== undefined && objects.length > limit;
  const described = callerCut ? objects.slice(0, limit) : objects;
  const details = [];
  for (const object of described) {
    // oxlint-disable-next-line no-await-in-loop -- one measurement at a time keeps one call's reads to one permit.
    details.push(await describeInfluxqlMeasurement(context, database, object.name));
  }
  if (callerCut) return { details, truncated: { limit, reason: callerBoundTruncationReason(limit) } };
  if (listingCut) return { details, truncated: { limit: INFLUX_LIST_CAP, reason: LISTING_CAP_REASON } };
  return { details };
}

/**
 * One tree request. Studio's host refuses a container path that is not `[database]` and a kind the model does not
 * state before the record is called (`checkTreeRequest`); a describe's object path is the record's own to check.
 */
async function tree(
  built: Built,
  handle: InfluxSessionHandle,
  request: TreeRequest,
  ctx: CallContext,
): Promise<TreeAnswer> {
  const session = influxqlSession(handle);
  switch (request.action) {
    case "containers":
      // The databases the credential lists; the connection's database marks `isSessionDefault` and filters nothing.
      if (request.parent !== undefined && request.parent.length > 0) return { containers: [] };
      return {
        containers: await surfaceCall(built, session, ctx, (context) =>
          readInfluxqlDatabases(context, session.options.database),
        ),
      };
    case "count":
      return {
        counts: await surfaceCall(built, session, ctx, (context) =>
          countInfluxqlMeasurements(context, request.container[0] as string),
        ),
      };
    case "list":
      return {
        objects: await surfaceCall(built, session, ctx, (context) =>
          listInfluxqlMeasurements(context, request.container[0] as string),
        ),
      };
    case "describe":
      try {
        assertObjectPathShape(request.kind, request.path);
      } catch (error) {
        throw toThrown(error);
      }
      return {
        detail: await surfaceCall(built, session, ctx, (context) =>
          describeInfluxqlMeasurement(context, request.path[0] as string, request.path[1] as string),
        ),
      };
    case "describeMany":
      return surfaceCall(built, session, ctx, (context) =>
        describeMany(context, request.container[0] as string, request.limit),
      );
  }
}

/** `GET /ping`: reachability only, never evidence of what the credential may read; a non-refusal failure throws. */
async function health(built: Built, handle: InfluxSessionHandle, ctx: CallContext): Promise<HealthInfo> {
  const { client, options, version, limiter } = influxqlSession(handle);
  const budget = callBudget(ctx, INFLUX_SURFACE_TIMEOUT_MS, built.now);
  try {
    const ping = await permitted(limiter, client, { route: "ping", values: {} }, budget.signal);
    // Any 2xx is reachability, and so is a refusal (spec 7); a 5xx is a server that answers but does not work.
    const failed = (ping.status < 200 || ping.status > 299) && !REFUSAL_STATUSES.has(ping.status);
    if (failed) throw new InfluxAnswerError(ping, INFLUXQL_ROUTES.ping.path);
  } catch (error) {
    throw toThrown(failure(error, errorContext(options, "surface", version.generation, budget)));
  }
  return toInfluxHealth();
}

/**
 * The version and the measurements of every database listed at the open (R24), each listing capped, and a floor when
 * the database listing itself was capped (R43); all under the call's one deadline. A database whose listing the server
 * refuses (a 401, 403 or 404, or a statement error) counts none, never a throw (spec 7); any other failure, a 5xx or a
 * lexer disagreement (C5) among them, is thrown, worded.
 */
async function panel(
  built: Built,
  handle: InfluxSessionHandle,
  request: MonitoringPanelRequest,
  ctx: CallContext,
): Promise<MonitoringPanelAnswer> {
  const session = influxqlSession(handle);
  if (request.panel !== "overview") {
    // Studio's host and the SDK's serve send only a panel the manifest offers (`checkMonitoringPanelRequest`), so
    // another one is a caller that skipped that check, refused as they refuse it.
    throw new CallRefusalError([{ rule: "request-panel-not-offered", pointer: "/panel" }]);
  }
  const overview = await surfaceCall(built, session, ctx, async (context) => {
    let objectCount = 0;
    let objectCountCut = session.visibleCut;
    for (const database of session.visible) {
      let count;
      try {
        // oxlint-disable-next-line no-await-in-loop -- one database at a time keeps one call's reads to one permit.
        count = (await countInfluxqlMeasurements(context, database)).measurement;
      } catch (error) {
        if (isRefusal(error)) continue;
        throw error;
      }
      // A count the reader could not give makes the total a floor, as a cut does.
      objectCount += "count" in count ? count.count : 0;
      objectCountCut ||= !("count" in count) || "sampledFrom" in count;
    }
    return toInfluxOverview({ version: session.version, objectCount, objectCountCut, objects: "measurements" });
  });
  return { overview };
}

/**
 * The implementation over `seams`, the SDK's text transport and the system clock unless a test hands others. Studio's
 * host calls this once, through the package's entry, so its limiter tables are one per engine per process.
 */
export function influxdbProviderImpl(seams: InfluxSeams = {}): ProviderImpl<InfluxSessionHandle> {
  const built: Built = {
    ...(seams.createTransport === undefined ? {} : { createTransport: seams.createTransport }),
    now: seams.now ?? Date.now,
    tables: Object.freeze({
      influxdb: createEngineTable(INFLUX_LIMITER_OPTIONS),
      influxdb3: createEngineTable(INFLUX_LIMITER_OPTIONS),
    }),
  };
  return {
    open: (ctx) => open(built, ctx),
    close: async (handle) => influxqlSession(handle).client.close(),
    health: (handle, ctx) => health(built, handle, ctx),
    console: {
      execute: (handle, request, ctx) => execute(built, handle, request, ctx),
      cancel: async (handle, request) => ({ cancelled: influxqlSession(handle).runs.cancel(request.runId) }),
    },
    objects: { tree: (handle, request, ctx) => tree(built, handle, request, ctx) },
    monitoring: { panel: (handle, request, ctx) => panel(built, handle, request, ctx) },
  };
}
