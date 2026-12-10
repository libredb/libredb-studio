/**
 * SQL Server's provider implementation: T-SQL over the `mssql` driver and tedious, served from the session the legacy
 * provider was ported into (./session.ts).
 *
 * COMPOSITION AND DELEGATION ONLY. The session holds the pool, the statements, the transaction, the tree, the panels and
 * maintenance in the legacy provider's own methods; the driver's configuration and the dial through the egress service
 * are ./connection.ts; the error kinds are ./errors.ts. What stays here is the SDK's side of each call: which session
 * method answers it, and its answer in the contract's shapes.
 *
 * THE DRIVER IS REACHED LAZILY. The open reaches the session by one literal `import("./session")`, the only way the
 * record reaches the session and the driver, so importing the package's entry loads no driver (the boot budget rule
 * G10; build-steps.mjs holds it on the bundle, and tests/unit/seam-guard.test.ts on the sources).
 *
 * THE OPEN. The session's connect dials every socket through the egress service the open was handed and refuses an open
 * handed none (./connection.ts); it proves the server with `SELECT 1`, and under the read-only policy (`policy.readOnly`)
 * also proves the principal unprivileged before the session is handed out, as the legacy provider proved it whenever
 * the server opened it under the agent read-only profile, so an agent metadata session is proven too. A failed open
 * closes the pool it built.
 *
 * THE PAGE. The session writes the page itself, with the legacy provider's own `prepareQuery`: `TOP n` at offset 0 and
 * `OFFSET m ROWS FETCH NEXT n ROWS ONLY` past it, under T-SQL's grammar, which the manifest states and this module
 * compiles once. `pageApplied` is exactly whether the prepare bounded the statement, so Studio offers a next page only
 * where one was written. A non-zero offset the prepare could not write is refused before anything is sent, since the
 * statement would answer its first rows as the page that offset names. An every-row page (`unlimited`) sends the
 * statement as written.
 *
 * THE AGENT'S READS. A read-only execute runs the legacy `queryReadOnly` on a session opened under the read-only
 * policy: the principal proven at open, the optimizer's admission, `SET ROWCOUNT` and `SET TEXTSIZE` one past the
 * budget, and a transaction that is always rolled back. Its time budget is what is left of the call's deadline; the
 * `estimate-plan` mode answers the plan that admitted the statement.
 *
 * TRANSACTIONS AND CANCEL. `console.transaction` drives the session's one transaction (`mssql.Transaction` over one held
 * pool connection), and a statement sent with `transaction` runs on it; every answer carries the session state read
 * after the call, never one kept from an earlier call. A begin answers no `stateReported`: the session reads the state
 * from its own transaction object, not from the server. `console.cancel` cancels the driver request a run registered
 * under its run id. No end of a scope is offered: the legacy provider ended no transaction a run left open, and the
 * session's one transaction is the transaction facet's, which the end of an unrelated run must never roll back.
 * `close` rolls back a transaction still open and then ends the pool.
 */
import {
  type CallContext,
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
  type PageBound,
  type PoolStats,
  type ProviderImpl,
  type ReadOnlyExecute,
  type ResultSource,
  rowsSource,
  SOURCE_CHARACTER_LIMIT,
  type SourceRequest,
  type TransactionAnswer,
  type TransactionRequest,
  type TreeAnswer,
  type TreeRequest,
} from "@libredb/provider-sdk/calls";
import type { SessionState } from "@libredb/provider-sdk/errors";
import { grammarFromFacts, type SqlGrammar } from "@libredb/provider-sdk/sql";
import manifest from "../libredb-provider.json" with { type: "json" };
import { MssqlError, TimeBudgetRefusal, toThrown } from "./errors";
import { MSSQL_TIME_BUDGET_PREFIX } from "./refusals";
import type { MaintenanceType, MssqlSession, QueryResult } from "./session";

/** SQL Server's grammar, compiled once from the facts the manifest states at `sqlText.grammar`. */
const MSSQL_GRAMMAR: SqlGrammar = grammarFromFacts(
  manifest.engines[0].sqlText.grammar as Parameters<typeof grammarFromFacts>[0],
);

/** One result set of a session's answer: its unique field names, its rows keyed by them, and its declared types. */
interface ResultSet {
  readonly fields: readonly string[];
  readonly rows: readonly Readonly<Record<string, unknown>>[];
  readonly columnTypes?: Readonly<Record<string, string>>;
}

/** The columns of a result set: each field, with the type SQL Server declared for it where it declared one. */
function columnsOf(set: ResultSet): Column[] {
  return set.fields.map((name) => {
    const type =
      set.columnTypes !== undefined && Object.hasOwn(set.columnTypes, name) ? set.columnTypes[name] : undefined;
    return type === undefined ? { name } : { name, type };
  });
}

/** A result set read positionally under its fields, with `rowCount` where the session counted one. */
function sourceOf(set: ResultSet, rowCount?: number): ResultSource {
  return rowsSource(
    columnsOf(set),
    set.rows.map((row) => set.fields.map((field) => row[field])),
    rowCount,
  );
}

/**
 * A session's answer as console execute answers it: one source per result set, in the engine's order, the first with
 * the session's row count (the rows the statement changed where it changed some, else the rows it returned), and the
 * page applied exactly where the session wrote it.
 */
function executeAnswer(result: QueryResult, pageApplied: boolean): ExecuteAnswer {
  const sets = result.resultSets ?? [result];
  return {
    results: sets.map((set, index) => (index === 0 ? sourceOf(set, result.rowCount) : sourceOf(set))),
    warnings: [],
    executionTimeMs: result.executionTime,
    pageApplied,
  };
}

/**
 * The statement the session sends for `page`, and whether the session wrote the page into it.
 *
 * @throws {MssqlError} `offset-unsupported` for a non-zero offset the prepare did not write, before anything is sent.
 */
function pagedStatement(
  session: MssqlSession,
  statement: string,
  page: PageBound,
): { readonly statement: string; readonly pageApplied: boolean } {
  if ("unlimited" in page) return { statement, pageApplied: false };
  const prepared = session.prepareQuery(statement, { limit: page.limit, offset: page.offset });
  if (!prepared.wasLimited && page.offset > 0) {
    throw new MssqlError(
      `SQL Server did not have offset ${page.offset} written into this statement, so it was not sent: its first rows would have been answered as the page that offset names.`,
      "offset-unsupported",
    );
  }
  return { statement: prepared.query, pageApplied: prepared.wasLimited };
}

/** The session state the session reports now. */
function sessionStateOf(session: MssqlSession): SessionState {
  return session.isInTransaction() ? "in-transaction" : "not-in-transaction";
}

async function open(ctx: OpenContext): Promise<OpenAnswer<MssqlSession>> {
  try {
    const { MssqlSession } = await import("./session");
    const session = new MssqlSession(ctx, MSSQL_GRAMMAR);
    await session.connect();
    const user = ctx.connection.user;
    return { handle: session, ...(typeof user === "string" && user !== "" ? { engineUser: user } : {}) };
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
  session: MssqlSession,
  request: ExecuteRequest,
  readOnly: ReadOnlyExecute,
  ctx: CallContext,
): Promise<ExecuteAnswer> {
  const { statement, pageApplied } = pagedStatement(session, request.statement, request.page);
  const statementTimeoutMs = Math.floor(ctx.deadline - Date.now());
  if (statementTimeoutMs < 1) {
    throw new TimeBudgetRefusal(
      `${MSSQL_TIME_BUDGET_PREFIX}: the call's deadline passed before the statement was sent`,
    );
  }
  const result = await session.queryReadOnly(
    statement,
    { statementTimeoutMs, maxResultRows: readOnly.budget.maxRows, maxResultBytes: readOnly.budget.maxBytes },
    readOnly.mode,
  );
  return executeAnswer(result, pageApplied);
}

async function execute(session: MssqlSession, request: ExecuteRequest, ctx: CallContext): Promise<ExecuteAnswer> {
  try {
    if (request.readOnly !== undefined) return await executeReadOnly(session, request, request.readOnly, ctx);
    const { statement, pageApplied } = pagedStatement(session, request.statement, request.page);
    const params = request.params === undefined ? undefined : [...request.params];
    if (request.transaction === true) {
      // On the transaction's own connection, which the transaction's own calls end.
      const result = await session.queryInTransaction(statement, params);
      return { ...executeAnswer(result, pageApplied), sessionState: sessionStateOf(session) };
    }
    return executeAnswer(await session.query(statement, params, request.runId), pageApplied);
  } catch (error) {
    throw toThrown(error);
  }
}

async function cancel(session: MssqlSession, request: CancelRequest): Promise<CancelAnswer> {
  return { cancelled: await session.cancelQuery(request.runId) };
}

async function transaction(session: MssqlSession, request: TransactionRequest): Promise<TransactionAnswer> {
  try {
    switch (request.action) {
      case "begin":
        await session.beginTransaction();
        break;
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

async function tree(session: MssqlSession, request: TreeRequest): Promise<TreeAnswer> {
  try {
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
        return await session.describeObjects(request.container, request.kind, request.limit);
    }
  } catch (error) {
    throw toThrown(error);
  }
}

async function source(session: MssqlSession, request: SourceRequest): Promise<ObjectSourceDocument> {
  try {
    return await session.readObjectSource(request.path, request.kind, SOURCE_CHARACTER_LIMIT);
  } catch (error) {
    throw toThrown(error);
  }
}

async function maintenanceRun(session: MssqlSession, request: MaintenanceRunRequest): Promise<MaintenanceRunAnswer> {
  try {
    // The host holds the operation to the four the manifest's facets list, which are the session's own.
    return await session.runMaintenance(request.operation as MaintenanceType, request.target, request.container);
  } catch (error) {
    throw toThrown(error);
  }
}

async function panel(session: MssqlSession, request: MonitoringPanelRequest): Promise<MonitoringPanelAnswer> {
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
      // The legacy panels read every user schema; the request's schema is not a filter SQL Server's reads take.
      case "tables":
        return { tables: await session.getTableStats() };
      case "indexes":
        return { indexes: await session.getIndexStats() };
      case "storage":
        return { storage: await session.getStorageStats() };
    }
  } catch (error) {
    throw toThrown(error);
  }
}

async function poolStats(session: MssqlSession): Promise<PoolStats> {
  return session.getPoolStats();
}

async function health(session: MssqlSession): Promise<HealthInfo> {
  try {
    return await session.getHealth();
  } catch (error) {
    throw toThrown(error);
  }
}

/** Rolls back a transaction still open, then ends the pool, whether or not the rollback succeeded. */
async function close(session: MssqlSession): Promise<void> {
  try {
    await session.expireTransaction();
  } catch (error) {
    throw toThrown(error);
  } finally {
    await session.disconnect();
  }
}

/** The implementation the package's record serves. */
export function mssqlProviderImpl(): ProviderImpl<MssqlSession> {
  return {
    open,
    close,
    health,
    console: { execute, cancel, transaction },
    objects: { tree, source },
    maintenance: { run: maintenanceRun },
    monitoring: { panel, poolStats },
  };
}
