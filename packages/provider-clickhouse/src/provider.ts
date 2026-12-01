/**
 * ClickHouse's provider calls: SQL over ClickHouse's HTTP interface, every statement, catalog read and metric through
 * the transport seam (`transport.ts`), so this module never names a header, a request parameter or an envelope field.
 *
 * COMPOSITION AND DELEGATION ONLY. The connection's resolution lives in `connection.ts`, the tree in `objects.ts`, the
 * panels and health in `monitoring.ts`, maintenance in `maintenance.ts`, the cancel in `cancel.ts`, the agent's
 * boundary in `agent-boundary.ts` and its request settings, fence and budget reading in `agent-read.ts`, and the error
 * kinds in `errors.ts`.
 * What stays here is the session's lifecycle, which read each call makes, and the mapping of a transport failure to its
 * kind.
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
import type {
  CallContext,
  CancelAnswer,
  CancelRequest,
  HealthInfo,
  MaintenanceRunAnswer,
  MaintenanceRunRequest,
  MonitoringPanelAnswer,
  MonitoringPanelRequest,
  ObjectSourceDocument,
  OpenAnswer,
  OpenContext,
  ReadBudget,
  SourceRequest,
  TreeAnswer,
  TreeRequest,
} from "@libredb/provider-sdk/calls";
import { verifyAgentProfile } from "./agent-boundary";
import { agentBodyCap, agentRequestSettings } from "./agent-read";
import { cancelRun, RunningQueries } from "./cancel";
import { pinnedDatabase, resolveConnection } from "./connection";
import {
  ClickHouseAuthenticationError,
  ClickHouseConfigError,
  ClickHouseConnectionError,
  ClickHouseError,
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
import type { ClickHouseQueryOptions, ClickHouseTransport, OpenClickHouseTransport } from "./transport";

/** The cheapest statement that proves the server, the credentials and the database together. */
const CONNECT_PROBE_SQL = "SELECT 1";

/**
 * The budget the open's proof runs under: each of its statements answers one row or a handful, from memory, so the
 * bounds are for a server too loaded to answer, which then fails the open rather than holds it.
 */
const AGENT_PROOF_BUDGET: ReadBudget = Object.freeze({ maxRows: 1_000, maxBytes: 1024 * 1024 });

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
        ...(resolved.user === undefined ? {} : { user: resolved.user }),
        ...(resolved.password === undefined ? {} : { password: resolved.password }),
        ...(resolved.database === undefined ? {} : { database: resolved.database }),
      },
      (host) => egress.lookup(host),
    );
    try {
      await transport.query(CONNECT_PROBE_SQL, { signal: ctx.signal });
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
