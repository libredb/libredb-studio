/**
 * MySQL's provider implementation: MySQL and MariaDB over the `mysql2` driver, served from the session the legacy
 * provider was ported into (./session.ts).
 *
 * COMPOSITION AND DELEGATION ONLY. The session holds the pools, the statements, the transaction, the tree, the panels
 * and maintenance in the legacy provider's own methods; the driver's configuration and the dial through the egress
 * service are ./connection.ts; the error kinds are ./errors.ts. What stays here is the SDK's side of each call: which
 * session method answers it, and its answer in the contract's shapes.
 *
 * THE DRIVER IS REACHED LAZILY. The open reaches the session by one literal `import("./session")`, the only way the
 * record reaches the session and the driver, so importing the package's entry loads no driver (the boot budget rule
 * G10; build-steps.mjs holds it on the bundle, and tests/unit/seam-guard.test.ts on the sources).
 *
 * THE OPEN. The session's connect dials every socket through the egress service the open was handed and refuses an open
 * handed none (./connection.ts); it probes the server on one connection, as the legacy provider did. Of what it
 * measures, the open answers two facts: the placements of ANALYZE, OPTIMIZE and CHECK TABLE the server accepts, as the
 * refinement's `maintenance`, so a relative without a verb (TiDB, Vitess, Apache Doris) is offered none of its
 * placements, and the explain grammar it accepts, as the refinement's `explain`: `mysql-json`, `mysql-text` (TiDB,
 * Apache Doris, StarRocks and SingleStore), which the manifest declares beside it, or null where the server explains
 * neither, which withdraws Explain. A server the maintenance probe could not read leaves the manifest's maintenance as
 * declared. The MariaDB kinds the session also measures are not answered: the manifest states MySQL's six kinds, and
 * the SDK has no per-session member for them. A failed open ends the pool it built.
 *
 * THE PAGE. The manifest states host paging (`sqlText.paging`, LIMIT and OFFSET), so Studio writes the bound into a
 * statement before it is sent and the package sends every statement exactly as it receives it (`pageApplied` false).
 *
 * THE AGENT'S READS. A read-only execute runs the legacy `queryReadOnly` on a session opened under the read-only
 * policy: the principal proven by `SHOW GRANTS` on the first read and the engine by its version answers, a read-only
 * pool of its own, a read-only transaction, `sql_select_limit` one past the row budget and the rows counted as they
 * arrive. Its time budget is what is left of the call's deadline; the `estimate-plan` mode prefixes the statement with
 * `EXPLAIN FORMAT=JSON`, as the manifest's plan estimate states.
 *
 * TRANSACTIONS AND CANCEL. `console.transaction` drives the session's one transaction (`BEGIN` on one held pool
 * connection), and a statement sent with `transaction` runs on it; every answer carries the session state read after
 * the call, a statement the server committed implicitly included, never one kept from an earlier call. A begin
 * answers whether the server reported the transaction's state in its OK packet. `console.cancel` sends `KILL QUERY`
 * for the thread a run registered under its run id, from another connection of the pool. No end of a scope is
 * offered: the legacy provider ended no transaction a run left open, and the session's one transaction is the
 * transaction facet's, which the end of an unrelated run must never roll back. `close` rolls back a transaction still
 * open and then ends both pools.
 */
import type {
  CallContext,
  CancelAnswer,
  CancelRequest,
  Column,
  ExecuteAnswer,
  ExecuteRequest,
  HealthInfo,
  KindCount,
  MaintenanceAccepted,
  MaintenanceRunAnswer,
  MaintenanceRunRequest,
  MonitoringPanelAnswer,
  MonitoringPanelRequest,
  ObjectSourceDocument,
  OpenAnswer,
  OpenContext,
  ProviderImpl,
  ReadOnlyExecute,
  Refinement,
  ResultSource,
  SourceRequest,
  TransactionAnswer,
  TransactionRequest,
  TreeAnswer,
  TreeRequest,
} from "@libredb/provider-sdk/calls";
import { rowsSource, SOURCE_CHARACTER_LIMIT } from "@libredb/provider-sdk/calls";
import type { SessionState } from "@libredb/provider-sdk/errors";
import manifest from "../libredb-provider.json" with { type: "json" };
import { TimeBudgetRefusal, toThrown } from "./errors";
import type { MaintenanceType, MysqlSession, QueryResult, QueryResultSet } from "./session";

/** The kinds the manifest states, the only ones the session's counts answer for (a MariaDB server has two more). */
const DECLARED_KINDS: ReadonlySet<string> = new Set(manifest.engines[0].objects.objectKinds.map((kind) => kind.id));

/** The columns of a result set: each field, with the type MySQL declared for it where it declared one. */
function columnsOf(set: QueryResultSet): Column[] {
  return set.fields.map((name) => {
    const type =
      set.columnTypes !== undefined && Object.hasOwn(set.columnTypes, name) ? set.columnTypes[name] : undefined;
    return type === undefined ? { name } : { name, type };
  });
}

/** A result set read positionally under its fields, with `rowCount` where the session counted one. */
function sourceOf(set: QueryResultSet, rowCount?: number): ResultSource {
  return rowsSource(
    columnsOf(set),
    set.rows.map((row) => set.fields.map((field) => row[field])),
    rowCount,
  );
}

/**
 * A session's answer as console execute answers it: one source per result set, in the engine's order, the first with
 * the session's row count (the rows the statement returned, or the rows it changed where it returned none), and no
 * page applied, since Studio wrote the page.
 */
function executeAnswer(result: QueryResult): ExecuteAnswer {
  const sets = result.resultSets ?? [result];
  return {
    results: sets.map((set, index) => (index === 0 ? sourceOf(set, result.rowCount) : sourceOf(set))),
    warnings: [],
    executionTimeMs: result.executionTime,
    pageApplied: false,
  };
}

/** The session state the session reports now. */
function sessionStateOf(session: MysqlSession): SessionState {
  return session.isInTransaction() ? "in-transaction" : "not-in-transaction";
}

/**
 * The refinement of an opened session: the explain grammar the connect probe measured, null where the server explains
 * neither grammar, and the placements of each maintenance operation the probe measured, in the probe's order, left out
 * where the probe could not read the server.
 */
export function refinementOf(session: Pick<MysqlSession, "measuredMaintenance" | "explainFormat">): Refinement {
  const explain = session.explainFormat() ?? null;
  const measured = session.measuredMaintenance();
  if (measured === undefined) return { explain };
  const maintenance: MaintenanceAccepted[] = Object.entries(measured).map(([operation, placements]) => ({
    operation: operation as MaintenanceAccepted["operation"],
    perEntity: placements.perEntity,
    global: placements.global,
  }));
  return { maintenance, explain };
}

async function open(ctx: OpenContext): Promise<OpenAnswer<MysqlSession>> {
  try {
    const { MysqlSession } = await import("./session");
    const session = new MysqlSession(ctx);
    await session.connect();
    const user = ctx.connection.user;
    return {
      handle: session,
      refine: refinementOf(session),
      ...(typeof user === "string" && user !== "" ? { engineUser: user } : {}),
    };
  } catch (error) {
    throw toThrown(error);
  }
}

/**
 * The agent read-only profile's statement path: the session's `queryReadOnly` under the request's budget, its time
 * what is left of the call's deadline, in the request's mode.
 *
 * @throws {TimeBudgetRefusal} When the call's deadline has passed before the statement is sent.
 */
async function executeReadOnly(
  session: MysqlSession,
  request: ExecuteRequest,
  readOnly: ReadOnlyExecute,
  ctx: CallContext,
): Promise<ExecuteAnswer> {
  const statementTimeoutMs = Math.floor(ctx.deadline - Date.now());
  if (statementTimeoutMs < 1) {
    throw new TimeBudgetRefusal(
      "Read-only execution exceeded its time budget: the call's deadline passed before the statement was sent",
    );
  }
  const result = await session.queryReadOnly(
    request.statement,
    { statementTimeoutMs, maxResultRows: readOnly.budget.maxRows, maxResultBytes: readOnly.budget.maxBytes },
    readOnly.mode,
  );
  return executeAnswer(result);
}

async function execute(session: MysqlSession, request: ExecuteRequest, ctx: CallContext): Promise<ExecuteAnswer> {
  try {
    if (request.readOnly !== undefined) return await executeReadOnly(session, request, request.readOnly, ctx);
    const params = request.params === undefined ? undefined : [...request.params];
    if (request.transaction === true) {
      // On the transaction's own connection, which the transaction's own calls end.
      const result = await session.queryInTransaction(request.statement, params);
      return { ...executeAnswer(result), sessionState: sessionStateOf(session) };
    }
    return executeAnswer(await session.query(request.statement, params, request.runId));
  } catch (error) {
    throw toThrown(error);
  }
}

async function cancel(session: MysqlSession, request: CancelRequest): Promise<CancelAnswer> {
  return { cancelled: await session.cancelQuery(request.runId) };
}

async function transaction(session: MysqlSession, request: TransactionRequest): Promise<TransactionAnswer> {
  try {
    switch (request.action) {
      case "begin": {
        const { stateReported } = await session.beginTransaction({
          requireReportedState: request.requireReportedState === true,
        });
        return { sessionState: sessionStateOf(session), stateReported };
      }
      case "commit":
        await session.commitTransaction();
        break;
      case "rollback":
        await session.rollbackTransaction();
        break;
      case "state":
        break;
    }
    return { sessionState: sessionStateOf(session) };
  } catch (error) {
    throw toThrown(error);
  }
}

/** The counts of the manifest's kinds alone: a MariaDB server's package and sequence folders are not stated. */
function declaredCounts(counts: Record<string, KindCount>): Record<string, KindCount> {
  return Object.fromEntries(Object.entries(counts).filter(([kind]) => DECLARED_KINDS.has(kind)));
}

async function tree(session: MysqlSession, request: TreeRequest): Promise<TreeAnswer> {
  try {
    switch (request.action) {
      case "containers":
        return { containers: await session.listContainers(request.parent) };
      case "count":
        return { counts: declaredCounts(await session.countObjects(request.container)) };
      case "list":
        return { objects: await session.listObjects(request.container, request.kind) };
      case "describe":
        return { detail: await session.describeObject(request.path, request.kind) };
      case "describeMany":
        return await session.describeObjects(
          request.container,
          request.kind,
          request.limit,
          request.defaultSql === true ? { defaultSql: true } : undefined,
        );
    }
  } catch (error) {
    throw toThrown(error);
  }
}

async function source(session: MysqlSession, request: SourceRequest): Promise<ObjectSourceDocument> {
  try {
    return await session.readObjectSource(request.path, request.kind, SOURCE_CHARACTER_LIMIT);
  } catch (error) {
    throw toThrown(error);
  }
}

async function maintenanceRun(session: MysqlSession, request: MaintenanceRunRequest): Promise<MaintenanceRunAnswer> {
  try {
    // The host holds the operation to the four the manifest's facets list, narrowed by the open's refinement, which
    // are the session's own.
    return await session.runMaintenance(request.operation as MaintenanceType, request.target, request.container);
  } catch (error) {
    throw toThrown(error);
  }
}

async function panel(session: MysqlSession, request: MonitoringPanelRequest): Promise<MonitoringPanelAnswer> {
  try {
    switch (request.panel) {
      case "overview":
        return { overview: await session.getOverview() };
      case "performance":
        return { performance: await session.getPerformanceMetrics() };
      case "slowQueries":
        return { slowQueries: await session.getSlowQueries({ limit: request.limit }) };
      case "activeSessions":
        return { activeSessions: await session.getActiveSessions({ limit: request.limit }) };
      // The database the request names, or the session's own where it names none, as the legacy panels read.
      case "tables":
        return { tables: await session.getTableStats({ schema: request.schema }) };
      case "indexes":
        return { indexes: await session.getIndexStats({ schema: request.schema }) };
      case "storage":
        return { storage: await session.getStorageStats() };
    }
  } catch (error) {
    throw toThrown(error);
  }
}

async function health(session: MysqlSession): Promise<HealthInfo> {
  try {
    return await session.getHealth();
  } catch (error) {
    throw toThrown(error);
  }
}

/** Rolls back a transaction still open, then ends both pools, whether or not the rollback succeeded. */
async function close(session: MysqlSession): Promise<void> {
  try {
    await session.expireTransaction();
  } catch (error) {
    throw toThrown(error);
  } finally {
    await session.disconnect();
  }
}

/** The implementation the package's record serves. */
export function mysqlProviderImpl(): ProviderImpl<MysqlSession> {
  return {
    open,
    close,
    health,
    console: { execute, cancel, transaction },
    objects: { tree, source },
    maintenance: { run: maintenanceRun },
    monitoring: { panel },
  };
}
