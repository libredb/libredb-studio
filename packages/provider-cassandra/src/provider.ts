/**
 * Apache Cassandra's provider implementation: CQL over cassandra-driver, served from the session the legacy provider
 * was ported into (./session.ts).
 *
 * COMPOSITION AND DELEGATION ONLY. The session holds the transport, the statements, the agent's reads, the tree, the
 * source and the panels in the legacy provider's own methods; the driver is ./driver-transport.ts behind the
 * transport seam (./transport.ts); the connection's fields are ./connection.ts; the error kinds are ./errors.ts. What
 * stays here is the SDK's side of each call: which session method answers it, and its answer in the contract's shapes.
 *
 * THE DRIVER IS REACHED LAZILY. The open reaches the session by one literal `import("./session")`, the only way the
 * record reaches the session, the driver adapter and the driver, so importing the package's entry loads no driver (the
 * boot budget rule G10; build-steps.mjs holds it on the bundle, and tests/unit/seam-guard.test.ts on the sources).
 *
 * THE OPEN. The session connects, proves the server with its identity read and reads the server facts the panels key
 * on; under the agent read-only profile (`policy.readOnly` and `policy.sendsStatements`) it also proves the role before
 * the session is handed out (./agent-boundary.ts). A failed open closes the transport it opened.
 *
 * THE PAGE. The manifest states no paging and honours no offset and no parameters, so Studio sends a first page or
 * every row, and neither an offset nor parameters. The session sends the statement as written, the page's limit as
 * the driver's fetch size, and answers the driver's first page (`CassandraSession.query`); `pageApplied` is the
 * session's.
 *
 * THE AGENT'S READS. A read-only execute runs the legacy `queryReadOnly` on a session opened under the read-only
 * profile: one SELECT, on a driver session of the call's own, the role proven again on it, one row past the budget
 * asked for, and the answer refused rather than cut. Its time budget is what is left of the call's deadline.
 *
 * WHAT IS NOT OFFERED. No cancel (the native protocol has none), no transaction, no end of a scope, no key scan, no
 * maintenance and no pool statistics: the manifest says so, and the SDK serves none of them. The host refuses a panel
 * the engine's facets do not offer before it reaches the record; the session keeps its legacy answers for all seven.
 *
 * THE SEAMS. `cassandraProviderImpl` takes the transports a session connects through, the driver's unless a test hands
 * its own: the open's (`transport`), and each agent call's (`agentTransport`, made with the call's read timeout).
 */
import type {
  CallContext,
  Column,
  ExecuteAnswer,
  ExecuteRequest,
  HealthInfo,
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
import { rowsSource, SOURCE_CHARACTER_LIMIT } from "@libredb/provider-sdk/calls";
import { TimeBudgetRefusal, toThrown } from "./errors";
import { TIME_BUDGET_PREFIX } from "./read-only-budget";
import type { CassandraSession, QueryResult } from "./session";
import type { CassandraTransport } from "./transport";

/** The transports the implementation's sessions connect through, each the driver's where a test hands none. */
export interface CassandraSeams {
  /** Makes the transport an open's session connects through. */
  readonly transport: () => CassandraTransport;
  /** Makes the session one agent call runs on, with the call's deadline as its read timeout. */
  readonly agentTransport: (readTimeoutMs: number) => CassandraTransport;
}

/** The columns of a result: each field, with the CQL type the server declared for it where it declared one. */
function columnsOf(result: QueryResult): Column[] {
  return result.fields.map((name) => {
    const type =
      result.columnTypes !== undefined && Object.hasOwn(result.columnTypes, name)
        ? result.columnTypes[name]
        : undefined;
    return type === undefined ? { name } : { name, type };
  });
}

/** A session's answer as console execute answers it: one source of its rows, read positionally under its fields. */
function executeAnswer(result: QueryResult, pageApplied: boolean): ExecuteAnswer {
  return {
    results: [
      rowsSource(
        columnsOf(result),
        result.rows.map((row) => result.fields.map((field) => row[field])),
        result.rowCount,
      ),
    ],
    warnings: [],
    executionTimeMs: result.executionTime,
    pageApplied,
  };
}

/**
 * The agent read-only profile's statement path: the session's `queryReadOnly` under the request's budget, its time
 * what is left of the call's deadline, in the request's mode. The page is not applied: the budget bounds the answer.
 *
 * @throws {TimeBudgetRefusal} When the call's deadline has passed before the statement is sent.
 */
async function executeReadOnly(
  session: CassandraSession,
  statement: string,
  readOnly: ReadOnlyExecute,
  ctx: CallContext,
): Promise<ExecuteAnswer> {
  const statementTimeoutMs = Math.floor(ctx.deadline - Date.now());
  if (statementTimeoutMs < 1) {
    throw new TimeBudgetRefusal(`${TIME_BUDGET_PREFIX}: the call's deadline passed before the statement was sent`);
  }
  const result = await session.queryReadOnly(
    statement,
    { statementTimeoutMs, maxResultRows: readOnly.budget.maxRows, maxResultBytes: readOnly.budget.maxBytes },
    readOnly.mode ?? "execute",
  );
  return executeAnswer(result, false);
}

async function execute(session: CassandraSession, request: ExecuteRequest, ctx: CallContext): Promise<ExecuteAnswer> {
  if (request.readOnly !== undefined) return executeReadOnly(session, request.statement, request.readOnly, ctx);
  const result = await session.query(request.statement, request.page);
  return executeAnswer(result, result.pageApplied);
}

async function tree(session: CassandraSession, request: TreeRequest): Promise<TreeAnswer> {
  switch (request.action) {
    case "containers":
      return { containers: await session.listContainers(request.parent) };
    case "count":
      return { counts: await session.countObjects(request.container) };
    case "list":
      return { objects: await session.listObjects(request.container, request.kind) };
    case "describe":
      return { detail: await session.describeObject(request.path, request.kind) };
    case "describeMany":
      return session.describeObjects(request.container, request.kind, request.limit);
  }
}

function source(session: CassandraSession, request: SourceRequest): Promise<ObjectSourceDocument> {
  return session.readObjectSource(request.path, request.kind, SOURCE_CHARACTER_LIMIT);
}

async function panel(session: CassandraSession, request: MonitoringPanelRequest): Promise<MonitoringPanelAnswer> {
  switch (request.panel) {
    case "overview":
      return { overview: await session.getOverview() };
    case "performance":
      return { performance: await session.getPerformanceMetrics() };
    case "activeSessions":
      return { activeSessions: await session.getActiveSessions({ limit: request.limit }) };
    // The four below are not offered by the engine's facets, so the host refuses them before they reach here.
    case "slowQueries":
      return { slowQueries: await session.getSlowQueries() };
    case "tables":
      return { tables: await session.getTableStats() };
    case "indexes":
      return { indexes: await session.getIndexStats() };
    case "storage":
      return { storage: await session.getStorageStats() };
  }
}

/** `run`'s answer, its failure thrown as the record throws it. */
async function answered<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    throw toThrown(error);
  }
}

/** Opens a session over the seams' transports, the driver's where the seams name none. */
async function open(seams: Partial<CassandraSeams>, ctx: OpenContext): Promise<OpenAnswer<CassandraSession>> {
  const { CassandraSession } = await import("./session");
  const session = new CassandraSession(ctx, seams.transport?.(), seams.agentTransport);
  await session.connect();
  return { handle: session };
}

/**
 * The implementation over `seams`, the driver's transports unless a test hands its own. Studio's host calls this once,
 * through the package's entry; nothing is shared between sessions but the seams.
 */
export function cassandraProviderImpl(seams: Partial<CassandraSeams> = {}): ProviderImpl<CassandraSession> {
  return {
    open: (ctx) => answered(() => open(seams, ctx)),
    close: (session) => answered(() => session.disconnect()),
    health: (session): Promise<HealthInfo> => answered(() => session.getHealth()),
    console: {
      execute: (session, request, ctx) => answered(() => execute(session, request, ctx)),
    },
    objects: {
      tree: (session, request) => answered(() => tree(session, request)),
      source: (session, request) => answered(() => source(session, request)),
    },
    monitoring: {
      panel: (session, request) => answered(() => panel(session, request)),
    },
  };
}
