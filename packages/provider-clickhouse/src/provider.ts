/**
 * ClickHouse's provider calls: SQL over ClickHouse's HTTP interface, every statement, catalog read and metric through
 * the transport seam (`transport.ts`), so this module never names a header, a request parameter or an envelope field.
 *
 * COMPOSITION AND DELEGATION ONLY. The request lives in `http-transport.ts`, the connection's resolution in
 * `connection.ts`, the tree in `objects.ts`, the panels and health in `monitoring.ts`, maintenance in `maintenance.ts`,
 * the cancel in `cancel.ts`, the agent's boundary in `agent-boundary.ts` and its request settings, fence and budget
 * reading in `agent-read.ts`, and the error kinds in `errors.ts`.
 * What stays here is the session's lifecycle, which read each call makes, the shape of a console answer, and the
 * mapping of a transport failure to its kind.
 *
 * Three measured behaviours shape the calls here:
 *
 * - The `database` parameter is not checked when the connection is made - a non-existent one fails 404 / code 81 on
 *   the FIRST statement - so the open sends the cheapest possible statement, which proves the server, the credentials
 *   and the database together, where the user is looking.
 * - A permission denial arrives as HTTP 500, not 403, so failures are DETECTED by status (in `results.ts`) and
 *   CLASSIFIED by exception code (`mapClickHouseError`). The 497 message says "Not enough privileges", which contains
 *   neither "access denied" nor "permission denied", so reading the message would miss it.
 * - Monitoring surfaces are permission-gated and `query_log` is switched off on some deployments, so every monitoring
 *   read degrades to an empty or zeroed panel on those two codes, and only those two.
 *
 * EVERY REQUEST GOES THROUGH THE CALL'S EGRESS SERVICE: the transport the open builds resolves each host it dials
 * through the lookup the open's `ctx.socketEgress` answers, and an open with no service dials nothing.
 */
import {
  type CallContext,
  CLEANUP_DEADLINE_MS,
  type CancelAnswer,
  type CancelRequest,
  type Column,
  type ExecuteAnswer,
  type ExecuteRequest,
  type HealthInfo,
  type MaintenanceRunAnswer,
  type MaintenanceRunRequest,
  type MonitoringPanelAnswer,
  type MonitoringPanelRequest,
  type ObjectSourceDocument,
  type OpenAnswer,
  type OpenContext,
  type ProviderImpl,
  type ReadBudget,
  type ReadOnlyExecute,
  rowsSource,
  type SourceRequest,
  type TreeAnswer,
  type TreeRequest,
} from "@libredb/provider-sdk/calls";
import { verifyAgentProfile } from "./agent-boundary";
import {
  agentBodyCap,
  agentReadFailure,
  agentRequestSettings,
  assertNoRemoteTableFunction,
  CLICKHOUSE_SQL_GRAMMAR,
  readAgentAnswer,
} from "./agent-read";
import { cancelRun, RunningQueries, stopOnAbort } from "./cancel";
import { pinnedDatabase, resolveConnection } from "./connection";
import {
  ClickHouseAuthenticationError,
  ClickHouseConfigError,
  ClickHouseConnectionError,
  ClickHouseError,
  ClickHouseQueryError,
  mapClickHouseError,
  toThrown,
} from "./errors";
import { runMaintenance } from "./maintenance";
import { readHealth, readPanel } from "./monitoring";
import {
  CLICKHOUSE_OBJECT_MODEL,
  type ClickHouseObjectReader,
  countObjects,
  describeObject,
  describeObjects,
  listContainers,
  listObjects,
  readObjectSource,
} from "./objects";
import { positionalRows } from "./results";
import type {
  ClickHouseQueryOptions,
  ClickHouseQueryResult,
  ClickHouseTransport,
  OpenClickHouseTransport,
} from "./transport";

/** The cheapest statement that proves the server, the credentials and the database together. */
const CONNECT_PROBE_SQL = "SELECT 1";

/**
 * The budget the open's proof runs under: each of its statements answers one row or a handful, from memory, so the
 * bounds are for a server too loaded to answer, which then fails the open rather than holds it.
 */
const AGENT_PROOF_BUDGET: ReadBudget = Object.freeze({ maxRows: 1_000, maxBytes: 1024 * 1024 });

/** The column a result in a format the statement chose itself is answered under, as the legacy provider named it. */
const RAW_TEXT_COLUMN = "__text";

const MILLISECONDS_PER_SECOND = 1000;

/** The refusal of positional parameters: the HTTP interface binds named `{name:Type}` parameters only. */
const POSITIONAL_PARAMETERS = "ClickHouse binds named parameters only, so positional parameters cannot be sent";

/** The refusal of a read-only execute on a session the open did not prove read-only. */
const READ_ONLY_PROFILE_REQUIRED = "Read-only execution requires a provider opened under the agent read-only profile";

/** The refusal of the estimating plan mode: the agent's plan for ClickHouse is a composed statement. */
const NO_ESTIMATING_PLAN = "ClickHouse composes no estimating plan for the agent";

/** The most time each of the proof's statements may take. */
export const AGENT_PROOF_TIMEOUT_MS = 10_000;

/** The refusal of an open handed no egress service: no request is sent without the lookup Studio's rule answers. */
export const CLICKHOUSE_NO_EGRESS_SERVICE =
  "This connection was handed no egress service, so the ClickHouse server is not dialled: Studio's host hands one on every call.";

/** One open session. */
export interface ClickHouseSession {
  readonly transport: ClickHouseTransport;
  /**
   * Opened under the read-only policy to be sent statements (`policy.readOnly` and `policy.sendsStatements`): only
   * then did the open prove the profile's boundary, and only then does an execute arrive as a read-only execute. A
   * read-only session sent no statement (the metadata session an agent's grounding reads) opens unproven, as an editor
   * session does, and plan mode keeps grounding on a connection whose user is privileged.
   */
  readonly readOnlyProfile: boolean;
  /** The database a statement the package writes itself names where a target names none. */
  readonly pinnedDatabase: string;
  /** The statements the session is running, by the caller's run id, for the cancel. */
  readonly running: RunningQueries;
}

/**
 * A failure of the open: a credential, configuration or profile refusal as itself, and every other one of ours a
 * connection failure naming the server's own words.
 */
function describeConnectFailure(error: unknown): unknown {
  const mapped = mapClickHouseError(error);
  if (!(mapped instanceof ClickHouseError)) return mapped;
  if (
    mapped instanceof ClickHouseAuthenticationError ||
    mapped instanceof ClickHouseConfigError ||
    mapped.kind === "execution-profile"
  ) {
    return mapped;
  }
  return new ClickHouseConnectionError(`Failed to connect to ClickHouse: ${mapped.message}`);
}

/**
 * The name a certificate is checked against: an IPv6 literal without the brackets a URL's authority or a host field
 * may write it in, so it is checked as the IP it is and not as a DNS name.
 */
function certificateIdentity(host: string): string {
  return host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
}

/** What every statement of the open's proof is sent with: the profile's settings, its own bound and the body cap. */
function proofOptions(ctx: CallContext): ClickHouseQueryOptions {
  return {
    settings: agentRequestSettings(AGENT_PROOF_BUDGET, AGENT_PROOF_TIMEOUT_MS),
    signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(AGENT_PROOF_TIMEOUT_MS)]),
    maxBodyBytes: agentBodyCap(AGENT_PROOF_BUDGET),
  };
}

/**
 * The signal the open's connect probe is sent with: the open's own, and, where the open is handed a statement timeout
 * (`ctx.statementTimeoutMs`), that timeout as well, whichever ends first, as the legacy provider bounded its probe by
 * its query timeout. Handed none, the probe waits the open's time left alone.
 */
function connectProbeSignal(ctx: OpenContext): AbortSignal {
  return ctx.statementTimeoutMs === undefined
    ? ctx.signal
    : AbortSignal.any([ctx.signal, AbortSignal.timeout(ctx.statementTimeoutMs)]);
}

/**
 * Opens one session over the transport `openTransport` builds: the connection resolved, the server proven with
 * `SELECT 1`, and, for a session that will be sent an agent's statements, the read-only profile's boundary proven
 * (`verifyAgentProfile`), every probe under the agent's request settings.
 */
export async function openSession(
  openTransport: OpenClickHouseTransport,
  ctx: OpenContext,
): Promise<OpenAnswer<ClickHouseSession>> {
  try {
    const resolved = resolveConnection(ctx);
    const egress = ctx.socketEgress;
    if (egress === undefined) throw new ClickHouseConfigError(CLICKHOUSE_NO_EGRESS_SERVICE);
    const readOnlyProfile = ctx.policy.readOnly && ctx.policy.sendsStatements;
    const database = pinnedDatabase(resolved);
    const transport = openTransport(
      {
        host: resolved.host,
        port: resolved.port,
        secure: resolved.secure,
        identity: certificateIdentity(ctx.tunnelFarEnd?.host ?? resolved.host),
        tunnelled: ctx.tunnelFarEnd !== undefined,
        ...(resolved.user === undefined ? {} : { user: resolved.user }),
        ...(resolved.password === undefined ? {} : { password: resolved.password }),
        ...(resolved.database === undefined ? {} : { database: resolved.database }),
      },
      (host) => egress.lookup(host),
    );
    try {
      await transport.query(CONNECT_PROBE_SQL, { signal: connectProbeSignal(ctx) });
      if (readOnlyProfile) {
        await verifyAgentProfile((sql) => transport.query(sql, proofOptions(ctx)), database);
      }
    } catch (error) {
      transport.close();
      throw describeConnectFailure(error);
    }
    return {
      handle: { transport, readOnlyProfile, pinnedDatabase: database, running: new RunningQueries() },
      ...(resolved.user === undefined ? {} : { engineUser: resolved.user }),
    };
  } catch (error) {
    throw toThrown(error);
  }
}

/** Releases the session's transport: each statement is its own request, so no server-side session is held. */
export async function closeSession(session: ClickHouseSession): Promise<void> {
  session.transport.close();
}

/** The columns of a result: each unique name, with the type the server declared for it where it declared one. */
function columnsOf(result: ClickHouseQueryResult): Column[] {
  if (result.rawText !== null) return [{ name: RAW_TEXT_COLUMN }];
  const types = result.columnTypes ?? {};
  return (result.fieldNames ?? []).map((name) => {
    const type = Object.hasOwn(types, name) ? types[name] : undefined;
    return type === undefined ? { name } : { name, type };
  });
}

/**
 * A statement's result as console execute answers it: one result set, positional under its columns, or the text of a
 * format the statement chose itself as one row of one column; its count the rows it returned or, for a write that
 * returned none, the rows the server says it wrote, verbatim, including the zero a queued mutation reports; and its
 * time the server's own where it is at least a millisecond, which excludes the network, and the measured one
 * otherwise.
 */
function executeAnswer(result: ClickHouseQueryResult, measuredMs: number): ExecuteAnswer {
  const rows = result.rawText !== null ? [[result.rawText]] : positionalRows(result);
  const reportedMs = Math.round(result.executionTimeMs);
  return {
    results: [rowsSource(columnsOf(result), rows, rows.length > 0 ? rows.length : result.mutationCount)],
    warnings: [],
    executionTimeMs: reportedMs > 0 ? reportedMs : measuredMs,
    pageApplied: false,
  };
}

/**
 * The deadline the server enforces on an editor statement, in whole seconds: what is left of the call's own, rounded
 * up so it never ends a statement before the call does, and never below one second, since `0` is ClickHouse's word
 * for no limit. A `SETTINGS max_execution_time` clause in the statement itself overrides it, so a user who asks for
 * longer still gets it; the call's signal ends the wait at the call's deadline either way.
 */
function serverDeadlineSeconds(ctx: CallContext): number {
  return Math.max(1, Math.ceil((ctx.deadline - Date.now()) / MILLISECONDS_PER_SECOND));
}

/**
 * The editor's statement path: the statement under the server's deadline and the call's signal, and, for a run the
 * caller names, under a server query id of the session's own making, so `cancel` can stop it; the run is forgotten
 * once the statement has answered or failed.
 *
 * Which side wins the editor's Cancel: Studio's editor aborts the run's request and then asks the cancel, with no wait
 * between. Measured on 26.7.1.1315 with that sequence sent to Studio's routes (a read, a write and an aggregation, the
 * Cancel 0.3 s to 6 s after the run started), a request aborted at once ended the statement on the server before the
 * cancel's KILL arrived, so that KILL matched nothing and the cancel answered not stopped, where the legacy provider,
 * whose request did not carry the abort, answered stopped. So a named run's request is sent under `stopOnAbort`'s
 * signal: the caller's abort sends the run's KILL first, under a cleanup deadline of its own since the call's signal
 * has aborted, and aborts the request once it answered; the cancels that follow answer that KILL.
 */
async function executeEditor(session: ClickHouseSession, request: ExecuteRequest, ctx: CallContext) {
  const started = performance.now();
  const { runId } = request;
  const queryId = runId === undefined ? undefined : session.running.begin(runId);
  const stop =
    runId === undefined
      ? undefined
      : stopOnAbort(
          session.running,
          (sql) => session.transport.query(sql, { signal: AbortSignal.timeout(CLEANUP_DEADLINE_MS) }),
          runId,
          ctx.signal,
        );
  let result: ClickHouseQueryResult;
  try {
    result = await session.transport.query(request.statement, {
      settings: { max_execution_time: serverDeadlineSeconds(ctx) },
      signal: stop?.signal ?? ctx.signal,
      ...(queryId === undefined ? {} : { queryId }),
    });
  } catch (error) {
    throw mapClickHouseError(error);
  } finally {
    stop?.release();
    if (runId !== undefined) session.running.end(runId);
  }
  return executeAnswer(result, Math.round(performance.now() - started));
}

/**
 * The agent read-only execution profile's statement path.
 *
 * The engine holds the boundary: the request carries `readonly = 1`, under which ClickHouse refuses every write, DDL,
 * SYSTEM statement, grant, temporary table and change of a setting (`agent-read.ts`), and the open proved the server
 * applies it and the principal holds nothing `readonly` leaves open (`agent-boundary.ts`). Before any request, the table
 * functions that reach another server and a literal or comment that never closes are refused, read with ClickHouse's
 * own grammar (`CLICKHOUSE_SQL_GRAMMAR`), as defence in depth; an estimating plan is refused, since the agent's plan for
 * this engine is a composed statement; and a session the open did not prove is refused, as the legacy provider
 * refused one, beside the host's own check.
 *
 * Budgets refuse rather than truncate: the server refuses a result past the row budget (`max_result_rows` under
 * `result_overflow_mode = throw`), the transport stops reading an answer past the byte budget and its envelope, and the
 * parsed rows are checked against both again. The deadline is the server's `max_execution_time`, what is left of the
 * call's, and the call's signal, and a request the client abandons is cancelled on the server.
 */
async function executeReadOnly(
  session: ClickHouseSession,
  statement: string,
  readOnly: ReadOnlyExecute,
  ctx: CallContext,
): Promise<ExecuteAnswer> {
  if (!session.readOnlyProfile) throw new ClickHouseQueryError(READ_ONLY_PROFILE_REQUIRED);
  if (readOnly.mode !== undefined && readOnly.mode !== "execute") throw new ClickHouseQueryError(NO_ESTIMATING_PLAN);
  assertNoRemoteTableFunction(statement, CLICKHOUSE_SQL_GRAMMAR);
  const started = performance.now();
  const cap = agentBodyCap(readOnly.budget);
  let result: ClickHouseQueryResult;
  try {
    result = await session.transport.query(statement, {
      settings: agentRequestSettings(readOnly.budget, ctx.deadline - Date.now()),
      signal: ctx.signal,
      maxBodyBytes: cap,
    });
  } catch (error) {
    throw agentReadFailure(error, readOnly.budget, cap);
  }
  return executeAnswer(readAgentAnswer(result, readOnly.budget), Math.round(performance.now() - started));
}

/**
 * Runs one statement: the agent's read-only path for a read-only execute, the editor's otherwise. Positional parameters
 * are refused before anything is sent: the manifest honours none, so Studio sends none, and one that arrives anyway is
 * refused rather than dropped.
 */
export async function execute(
  session: ClickHouseSession,
  request: ExecuteRequest,
  ctx: CallContext,
): Promise<ExecuteAnswer> {
  try {
    if (request.params !== undefined && request.params.length > 0) {
      throw new ClickHouseQueryError(POSITIONAL_PARAMETERS);
    }
    if (request.readOnly !== undefined) return await executeReadOnly(session, request.statement, request.readOnly, ctx);
    return await executeEditor(session, request, ctx);
  } catch (error) {
    throw toThrown(error);
  }
}

/** What one object read needs: the session's transport and the call's signal. */
function objectReader(session: ClickHouseSession, ctx: CallContext): ClickHouseObjectReader {
  return { transport: session.transport, signal: ctx.signal };
}

/** The object tree: the databases, each kind's count, a kind's objects, and one object's or a folder's detail. */
export async function tree(session: ClickHouseSession, request: TreeRequest, ctx: CallContext): Promise<TreeAnswer> {
  try {
    const reader = objectReader(session, ctx);
    switch (request.action) {
      case "containers":
        return { containers: await listContainers(reader, request.parent) };
      case "count":
        return { counts: await countObjects(reader, CLICKHOUSE_OBJECT_MODEL, request.container) };
      case "list":
        return { objects: await listObjects(reader, CLICKHOUSE_OBJECT_MODEL, request.container, request.kind) };
      case "describe":
        return { detail: await describeObject(reader, CLICKHOUSE_OBJECT_MODEL, request.path, request.kind) };
      case "describeMany":
        return await describeObjects(reader, CLICKHOUSE_OBJECT_MODEL, request.container, request.kind, request.limit);
    }
  } catch (error) {
    throw toThrown(mapClickHouseError(error));
  }
}

/** One object's definition text. */
export async function source(
  session: ClickHouseSession,
  request: SourceRequest,
  ctx: CallContext,
): Promise<ObjectSourceDocument> {
  try {
    return await readObjectSource(objectReader(session, ctx), CLICKHOUSE_OBJECT_MODEL, request.path, request.kind);
  } catch (error) {
    throw toThrown(mapClickHouseError(error));
  }
}

/** One maintenance operation, every statement under the call's signal unless the operation bounds its own. */
export async function maintenanceRun(
  session: ClickHouseSession,
  request: MaintenanceRunRequest,
  ctx: CallContext,
): Promise<MaintenanceRunAnswer> {
  try {
    return await runMaintenance(
      (sql, options) => session.transport.query(sql, { signal: ctx.signal, ...options }),
      request,
      session.pinnedDatabase,
      ctx.signal,
    );
  } catch (error) {
    throw toThrown(mapClickHouseError(error));
  }
}

/** One monitoring panel. */
export async function panel(
  session: ClickHouseSession,
  request: MonitoringPanelRequest,
  ctx: CallContext,
): Promise<MonitoringPanelAnswer> {
  try {
    return await readPanel({ transport: session.transport, signal: ctx.signal }, request);
  } catch (error) {
    throw toThrown(mapClickHouseError(error));
  }
}

/** The session's health. */
export async function health(session: ClickHouseSession, ctx: CallContext): Promise<HealthInfo> {
  try {
    return await readHealth({ transport: session.transport, signal: ctx.signal });
  } catch (error) {
    throw toThrown(mapClickHouseError(error));
  }
}

/** Stops the run the request names, when this session is running it (`cancel.ts`). */
export async function cancel(
  session: ClickHouseSession,
  request: CancelRequest,
  ctx: CallContext,
): Promise<CancelAnswer> {
  const cancelled = await cancelRun(
    session.running,
    (sql) => session.transport.query(sql, { signal: ctx.signal }),
    request.runId,
  );
  return { cancelled };
}

/**
 * The implementation the package's record serves, every session's transport built by `openTransport`: the request over
 * the SDK's text transport in the record (`http-transport.ts`), a scripted one in a test.
 */
export function clickhouseProviderImpl(openTransport: OpenClickHouseTransport): ProviderImpl<ClickHouseSession> {
  return {
    open: (ctx) => openSession(openTransport, ctx),
    close: closeSession,
    health,
    console: { execute, cancel },
    objects: { tree, source },
    maintenance: { run: maintenanceRun },
    monitoring: { panel },
  };
}
