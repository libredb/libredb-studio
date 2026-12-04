/**
 * libSQL's provider implementation: SQL over Hrana HTTP, to a self-hosted libSQL server (`sqld`) or to Turso Cloud,
 * which is that server managed. Both speak Hrana, both embed SQLite, and everything the provider asks is SQL, so this
 * is the SQLite dialect over a network rather than a second engine. WHICH SQLite depends on the build rather than on
 * the version number: `:latest` and Turso Cloud answer 3.47.0 and the `v0.24.33` tag Studio's database-compose.yml pins
 * answers 3.45.1 (docs/libsql.md).
 *
 * COMPOSITION AND DELEGATION ONLY. The wire lives in `hrana-transport.ts` behind the neutral seam of `transport.ts`,
 * the connection's resolution in `connection.ts`, the tree in `objects.ts`, the panels in `introspect.ts` and
 * `monitoring.ts`, maintenance in `maintenance.ts`, the agent's boundary in `agent-boundary.ts` and its reads in
 * `agent-read.ts`, and the error kinds in `errors.ts`. What stays here is the session's lifecycle, which read each call
 * makes, and the mapping of a transport failure to its kind.
 *
 * It is NOT the SQLite provider with a different handle, and the differences are measured rather than assumed
 * (2026-08-27, sqld 0.24.33 and Turso Cloud):
 *
 * - `VACUUM`, `ANALYZE`, `PRAGMA optimize` and `PRAGMA wal_checkpoint` are refused by the server's statement allowlist
 *   on BOTH deployments, so this provider offers `reindex` and `check` and nothing else.
 * - `PRAGMA query_only = true` is refused as well, so the agent read-only profile cannot be a statement this provider
 *   issues. It is the credential instead: a read-only token, which the server refuses every write for and which the
 *   open proves with writes the server must refuse (`agent-boundary.ts`, `agent-read.ts`).
 * - `dbstat` IS available on both deployments, so per-table and per-index bytes are measured here.
 * - There is no file to `stat` and no handle to hold: sizes come from the page counters, and there is no session to
 *   count anywhere.
 *
 * EVERY REQUEST GOES THROUGH THE CALL'S EGRESS SERVICE. The session's transport resolves its host through the lookup
 * the open's `ctx.socketEgress` answers; a refusal the service raises is passed on unchanged, and an open with no
 * service dials nothing. On every TLS mode but `disable` the server's certificate is verified against the runtime's
 * trust store and checked against the connection's host, or the tunnel's far end where Studio opened one.
 *
 * The page: the manifest states host paging (`sqlText.paging`), so Studio writes the bound into a SELECT before it is
 * sent and the package sends every statement exactly as it receives it (`pageApplied` false). No cancel and no
 * transaction: Hrana has no cancel request, and the transport closes its stream in the same request as the statement,
 * so it holds no session for a transaction to live in.
 */
import type {
  CallContext,
  Column,
  ExecuteAnswer,
  ExecuteRequest,
  HealthInfo,
  MaintenanceRunAnswer,
  MaintenanceRunRequest,
  MonitoringPanelAnswer,
  MonitoringPanelRequest,
  ObjectSourceDocument,
  OpenAnswer,
  OpenContext,
  ProviderImpl,
  ReadOnlyExecute,
  SourceRequest,
  TreeAnswer,
  TreeRequest,
} from "@libredb/provider-sdk/calls";
import { rowsSource } from "@libredb/provider-sdk/calls";
import {
  assertAgentConnection,
  assertReadOnlyClaims,
  verifyAgentProfile,
  WRITE_FORBIDDEN_STATUS,
} from "./agent-boundary";
import { agentBodyCap, byteBudgetSentence, readAgentAnswer, TIME_BUDGET_PREFIX } from "./agent-read";
import { resolveConnection } from "./connection";
import {
  LibSQLAuthenticationError,
  LibSQLBudgetRefusal,
  LibSQLConfigError,
  LibSQLConnectionError,
  LibSQLError,
  LibSQLQueryError,
  toThrown,
} from "./errors";
import { LibSQLHranaTransport } from "./hrana-transport";
import { readHealth } from "./introspect";
import { runMaintenance } from "./maintenance";
import { readPanel } from "./monitoring";
import {
  countLibSQLObjects,
  describeLibSQLObject,
  describeLibSQLObjects,
  type LibSQLObjectReader,
  listLibSQLObjects,
  readLibSQLObjectSource,
} from "./objects";
import {
  LibSQLBodyLimitError,
  LibSQLDeadlineError,
  type LibSQLStatementResult,
  type LibSQLTransport,
  LibSQLTransportError,
} from "./transport";

/**
 * The cheapest statement that proves the server, the credential and the database together. A libSQL server answers
 * `/health` without looking at the token, so a health route is not a connection test.
 */
const CONNECT_PROBE_SQL = "SELECT 1";

/** Statuses a libSQL deployment answers a credential problem with. */
const AUTH_STATUSES: ReadonlySet<number> = new Set([400, 401, 403]);

/** The most time each of the open's write probes may take: each touches nothing, so a server too slow fails the open. */
export const AGENT_PROOF_TIMEOUT_MS = 10_000;

/** The refusal of an open handed no egress service: no request is sent without the lookup Studio's rule answers. */
export const LIBSQL_NO_EGRESS_SERVICE =
  "This connection was handed no egress service, so the libSQL server is not dialled: Studio's host hands one on every call.";

/** One open session: its transport, and whether it was opened to send an agent's statements. */
export interface LibSQLSession {
  readonly transport: LibSQLTransport;
  /**
   * Opened under the read-only policy to be sent statements (`policy.readOnly` and `policy.sendsStatements`): only
   * then did the open prove the token read-only, and only then does an execute arrive as a read-only execute. A
   * read-only session sent no statement (the metadata session an agent's grounding reads) opens unproven, as an editor
   * session does, and is sent no execute.
   */
  readonly readOnlyProfile: boolean;
}

/**
 * A transport failure as the error it is to Studio.
 *
 * The status carries the distinction, not the wording: the two deployments word the same refusal differently
 * ("unsupported statement" against "SQL not allowed statement"), while a statement error is always a 200 and a
 * credential problem is always a 4xx. Matching on text would have been wrong on one of the two deployments from the
 * first day. Anything that is not the seam's failure passes as it is: the package's own error, the egress service's
 * refusal, or a defect.
 */
function mapLibSQLError(error: unknown): unknown {
  if (!(error instanceof LibSQLTransportError)) return error;
  if (AUTH_STATUSES.has(error.status)) return new LibSQLAuthenticationError(error.message);
  if (error.status === 0) return new LibSQLConnectionError(error.message);
  return new LibSQLQueryError(error.message);
}

/** A failure of the open: a credential or configuration refusal as itself, every other one of ours a connection failure. */
function describeConnectFailure(error: unknown): unknown {
  const mapped = mapLibSQLError(error);
  if (!(mapped instanceof LibSQLError)) return mapped;
  if (mapped instanceof LibSQLAuthenticationError || mapped instanceof LibSQLConfigError) return mapped;
  if (mapped.kind === "execution-profile") return mapped;
  return new LibSQLConnectionError(`Failed to connect to libSQL: ${mapped.message}`);
}

/**
 * The name a certificate is checked against, as the SDK's TLS material takes it: an IPv6 literal without the brackets a
 * URL's authority or a host field may write it in (`URL.hostname` keeps them), so it is checked as the IP it is and
 * not as a DNS name.
 */
function certificateIdentity(host: string): string {
  return host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
}

/** The signal of one write probe: the open's own, or the probe's bound, whichever ends first. */
function probeSignal(ctx: CallContext): AbortSignal {
  return AbortSignal.any([ctx.signal, AbortSignal.timeout(AGENT_PROOF_TIMEOUT_MS)]);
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

async function open(ctx: OpenContext): Promise<OpenAnswer<LibSQLSession>> {
  try {
    const resolved = resolveConnection(ctx);
    const readOnlyProfile = ctx.policy.readOnly && ctx.policy.sendsStatements;
    if (readOnlyProfile) {
      assertAgentConnection(resolved);
      // `assertAgentConnection` admitted only a connection with a token. A token that can write is refused here,
      // before a probe is sent with it.
      assertReadOnlyClaims(resolved.password as string);
    }
    const egress = ctx.socketEgress;
    if (egress === undefined) throw new LibSQLConfigError(LIBSQL_NO_EGRESS_SERVICE);
    const transport = new LibSQLHranaTransport({
      host: resolved.host,
      port: resolved.port,
      secure: resolved.secure,
      identity: certificateIdentity(ctx.tunnelFarEnd?.host ?? resolved.host),
      ...(resolved.user === undefined ? {} : { user: resolved.user }),
      ...(resolved.password === undefined ? {} : { password: resolved.password }),
      lookup: (host) => egress.lookup(host),
    });
    try {
      await transport.execute(CONNECT_PROBE_SQL, { signal: connectProbeSignal(ctx) });
      if (readOnlyProfile) {
        await verifyAgentProfile((sql) => transport.execute(sql, { signal: probeSignal(ctx) }));
      }
    } catch (error) {
      transport.close();
      throw describeConnectFailure(error);
    }
    return {
      handle: { transport, readOnlyProfile },
      ...(resolved.user === undefined ? {} : { engineUser: resolved.user }),
    };
  } catch (error) {
    throw toThrown(error);
  }
}

/** The columns of a result: each unique name, with the type the engine declared for it where it declared one. */
function columnsOf(result: LibSQLStatementResult): Column[] {
  return result.fieldNames.map((name) => {
    const type = Object.hasOwn(result.columnTypes, name) ? result.columnTypes[name] : undefined;
    return type === undefined ? { name } : { name, type };
  });
}

/**
 * A statement's result as console execute answers it: one result set, positional under its columns, its count the
 * rows it returned or, for a write that returned none, the rows the engine says it changed, and its time the engine's
 * own measurement where it is at least a millisecond and the wall-clock one otherwise, so a statement that really took
 * 0.02 ms is not reported as having taken no time at all.
 */
function executeAnswer(result: LibSQLStatementResult, measuredMs: number): ExecuteAnswer {
  const rows = result.rows.map((row) => result.fieldNames.map((name) => row[name]));
  const reportedMs = Math.round(result.executionTimeMs);
  return {
    results: [rowsSource(columnsOf(result), rows, rows.length > 0 ? rows.length : result.affectedRowCount)],
    warnings: [],
    executionTimeMs: reportedMs > 0 ? reportedMs : measuredMs,
    pageApplied: false,
  };
}

/**
 * The agent read-only profile's statement path.
 *
 * The token holds the boundary: the open proved the server refuses it a write (`agent-boundary.ts`), and sqld
 * classifies every statement before running it, so a write is refused for the whole request with 403, which reaches
 * the caller as a statement refusal in the server's own words. The statement goes alone, one statement step in one
 * request that closes its stream, and the server refuses a second statement in the same text.
 *
 * Budgets refuse rather than truncate: the transport stops reading an answer past the wire cap (`agentBodyCap`), and
 * the parsed rows are held to the row and byte budgets again. The deadline is the call's own: Hrana has no cancel
 * request, and closing the request at the deadline is what stops the statement on sqld.
 */
async function executeReadOnly(
  session: LibSQLSession,
  statement: string,
  readOnly: ReadOnlyExecute,
  ctx: CallContext,
): Promise<ExecuteAnswer> {
  if (readOnly.mode !== undefined && readOnly.mode !== "execute") {
    throw new LibSQLQueryError(
      "libSQL composes its estimating plan as a statement, so the estimate-plan session mode is refused",
    );
  }
  const started = performance.now();
  // The time the call was given, from its start to its deadline: what the time refusal names.
  const givenMs = ctx.deadline - Date.now();
  const cap = agentBodyCap(readOnly.budget);
  let result: LibSQLStatementResult;
  try {
    result = await session.transport.execute(statement, { signal: ctx.signal, maxBodyBytes: cap });
  } catch (error) {
    throw agentReadFailure(error, readOnly, givenMs, cap);
  }
  return executeAnswer(readAgentAnswer(result, readOnly.budget), Math.round(performance.now() - started));
}

/** A failure on the agent's path as the refusal it is, or as the error every other path maps it to. */
function agentReadFailure(error: unknown, readOnly: ReadOnlyExecute, deadlineMs: number, cap: number): unknown {
  if (error instanceof LibSQLBodyLimitError) {
    return new LibSQLBudgetRefusal(
      `${byteBudgetSentence(cap, readOnly.budget.maxBytes)}; the server's answer passed that many bytes and was not read further`,
      "byte-budget-refusal",
    );
  }
  if (error instanceof LibSQLDeadlineError) {
    return new LibSQLBudgetRefusal(
      `${TIME_BUDGET_PREFIX}: no answer within ${Math.max(0, Math.round(deadlineMs))}ms`,
      "time-budget-refusal",
    );
  }
  if (error instanceof LibSQLTransportError && error.status === WRITE_FORBIDDEN_STATUS) {
    return new LibSQLQueryError(error.message);
  }
  return mapLibSQLError(error);
}

async function execute(session: LibSQLSession, request: ExecuteRequest, ctx: CallContext): Promise<ExecuteAnswer> {
  try {
    if (request.readOnly !== undefined) return await executeReadOnly(session, request.statement, request.readOnly, ctx);
    const started = performance.now();
    let result: LibSQLStatementResult;
    try {
      result = await session.transport.execute(request.statement, {
        ...(request.params === undefined ? {} : { params: [...request.params] }),
        signal: ctx.signal,
      });
    } catch (error) {
      throw mapLibSQLError(error);
    }
    return executeAnswer(result, Math.round(performance.now() - started));
  } catch (error) {
    throw toThrown(error);
  }
}

/** What one object read needs: the session's transport, the call's signal, and the provider's error mapping. */
function objectReader(session: LibSQLSession, ctx: CallContext): LibSQLObjectReader {
  return { transport: session.transport, signal: ctx.signal, mapError: (error) => mapLibSQLError(error) as Error };
}

async function tree(session: LibSQLSession, request: TreeRequest, ctx: CallContext): Promise<TreeAnswer> {
  try {
    const reader = objectReader(session, ctx);
    switch (request.action) {
      // Zero container levels: a connection addresses one database and every object in it by a bare name, so the
      // engine answers no container. `temp` is not a second level: sqld refuses `CREATE TEMP TABLE` and
      // `ATTACH DATABASE` outright.
      case "containers":
        return { containers: [] };
      case "count":
        return { counts: await countLibSQLObjects(reader) };
      case "list":
        return { objects: await listLibSQLObjects(reader, request.container, request.kind) };
      case "describe":
        return { detail: await describeLibSQLObject(reader, request.path, request.kind) };
      case "describeMany":
        return await describeLibSQLObjects(reader, request.container, request.kind, request.limit);
    }
  } catch (error) {
    throw toThrown(mapLibSQLError(error));
  }
}

async function source(session: LibSQLSession, request: SourceRequest, ctx: CallContext): Promise<ObjectSourceDocument> {
  try {
    return await readLibSQLObjectSource(objectReader(session, ctx), request.path, request.kind);
  } catch (error) {
    throw toThrown(mapLibSQLError(error));
  }
}

async function maintenanceRun(
  session: LibSQLSession,
  request: MaintenanceRunRequest,
  ctx: CallContext,
): Promise<MaintenanceRunAnswer> {
  try {
    return await runMaintenance(async (sql) => {
      try {
        return await session.transport.execute(sql, { signal: ctx.signal });
      } catch (error) {
        throw mapLibSQLError(error);
      }
    }, request);
  } catch (error) {
    throw toThrown(error);
  }
}

async function panel(
  session: LibSQLSession,
  request: MonitoringPanelRequest,
  ctx: CallContext,
): Promise<MonitoringPanelAnswer> {
  try {
    return await readPanel(session.transport, request, ctx.signal);
  } catch (error) {
    throw toThrown(mapLibSQLError(error));
  }
}

async function health(session: LibSQLSession, ctx: CallContext): Promise<HealthInfo> {
  try {
    return await readHealth(session.transport, ctx.signal);
  } catch (error) {
    throw toThrown(mapLibSQLError(error));
  }
}

/** Destroys the session's sockets: every pipeline has already closed its own server-side stream. */
async function close(session: LibSQLSession): Promise<void> {
  session.transport.close();
}

/** The implementation the package's record serves. */
export function libsqlProviderImpl(): ProviderImpl<LibSQLSession> {
  return {
    open,
    close,
    health,
    console: { execute },
    objects: { tree, source },
    maintenance: { run: maintenanceRun },
    monitoring: { panel },
  };
}
