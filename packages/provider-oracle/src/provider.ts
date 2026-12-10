/**
 * Oracle's provider implementation: SQL and PL/SQL over node-oracledb in Thin mode, or in Thick mode where
 * ORACLE_CLIENT_LIB_DIR names a directory (./thick-mode.ts), served from the session the legacy provider was ported
 * into (./session.ts).
 *
 * COMPOSITION AND DELEGATION ONLY. The session holds the pool, the statements, the transaction, the tree, the panels and
 * maintenance in the legacy provider's own methods; the driver's attributes are ./connection.ts; the error kinds are
 * ./errors.ts. What stays here is the SDK's side of each call: which session method answers it, and its answer in the
 * contract's shapes.
 *
 * THE DRIVER IS REACHED LAZILY. The open reaches the session by one literal `import("./session")`, the only way the
 * record reaches the session, Thick mode and the driver, so importing the package's entry loads no driver (the boot
 * budget rule G10; build-steps.mjs holds it on the bundle, and tests/unit/seam-guard.test.ts on the sources).
 *
 * THE OPEN. The session's connect builds the pool and proves it by taking one connection and closing it, as the legacy
 * provider did. node-oracledb resolves and dials the host itself and takes no lookup, connector or stream, so the
 * call's socket egress service is not read: the package dials as the legacy provider dialled, which read no egress
 * decision either. Under the read-only policy (`policy.readOnly`) the session answers the agent's read-only execute,
 * and it proves the agent user on each statement's own session before the statement (`queryReadOnly`), never at open,
 * as the legacy provider did. A failed open closes the pool it built.
 *
 * THE PAGE. The session writes the page itself, with the legacy provider's own `prepareQuery`: `FETCH FIRST n ROWS
 * ONLY` at offset 0 and `OFFSET m ROWS FETCH NEXT n ROWS ONLY` past it, under Oracle's grammar, which the manifest
 * states and this module compiles once. `pageApplied` is exactly whether the prepare bounded the statement, so Studio
 * offers a next page only where one was written. A non-zero offset the prepare could not write is refused before
 * anything is sent, since the statement would answer its first rows as the page that offset names. An every-row page
 * (`unlimited`) sends the statement as written.
 *
 * THE AGENT'S READS. A read-only execute runs the legacy `queryReadOnly` on a session opened under the read-only
 * policy: a standalone session of its own in a READ ONLY transaction, the user proven before the statement, one row
 * past the row budget fetched and the bytes counted, and a rollback at the end. Its time budget is what is left of the
 * call's deadline. Only the `execute` mode is answered: Oracle composes no estimating plan for the agent.
 *
 * TRANSACTIONS AND CANCEL. `console.transaction` drives the session's one transaction (one pool connection held with
 * `autoCommit` off), and a statement sent with `transaction` runs on it; every answer carries the session state read
 * after the call, never one kept from an earlier call. A begin answers no `stateReported`: the session reads the state
 * from its own flag, not from the server. `console.cancel` breaks the statement a run registered under its run id
 * (`connection.break()`). No end of a scope is offered: the legacy provider ended no transaction a run left open, and
 * the session's one transaction is the transaction facet's, which the end of an unrelated run must never roll back.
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
import { OracleError, TimeBudgetRefusal, toThrown } from "./errors";
import { TIME_BUDGET_PREFIX } from "./read-only-budget";
import type { MaintenanceType, OracleSession, QueryResult } from "./session";

/** Oracle's grammar, compiled once from the facts the manifest states at `sqlText.grammar`. */
const ORACLE_GRAMMAR: SqlGrammar = grammarFromFacts(
  manifest.engines[0].sqlText.grammar as Parameters<typeof grammarFromFacts>[0],
);

/** The columns of a session's answer: each field, with the type Oracle declared for it where it declared one. */
function columnsOf(result: QueryResult): Column[] {
  return result.fields.map((name) => {
    const type =
      result.columnTypes !== undefined && Object.hasOwn(result.columnTypes, name)
        ? result.columnTypes[name]
        : undefined;
    return type === undefined ? { name } : { name, type };
  });
}

/**
 * A session's answer as console execute answers it: its one result set read positionally under its fields, with the
 * session's row count (the rows the statement changed where it changed some, else the rows it returned), and the page
 * applied exactly where the session wrote it.
 */
function executeAnswer(result: QueryResult, pageApplied: boolean): ExecuteAnswer {
  const source: ResultSource = rowsSource(
    columnsOf(result),
    result.rows.map((row) => result.fields.map((field) => row[field])),
    result.rowCount,
  );
  return { results: [source], warnings: [], executionTimeMs: result.executionTime, pageApplied };
}

/**
 * The statement the session sends for `page`, and whether the session wrote the page into it.
 *
 * @throws {OracleError} `offset-unsupported` for a non-zero offset the prepare did not write, before anything is sent.
 */
function pagedStatement(
  session: OracleSession,
  statement: string,
  page: PageBound,
): { readonly statement: string; readonly pageApplied: boolean } {
  if ("unlimited" in page) return { statement, pageApplied: false };
  const prepared = session.prepareQuery(statement, { limit: page.limit, offset: page.offset });
  if (!prepared.wasLimited && page.offset > 0) {
    throw new OracleError(
      `Oracle did not have offset ${page.offset} written into this statement, so it was not sent: its first rows would have been answered as the page that offset names.`,
      "offset-unsupported",
    );
  }
  return { statement: prepared.query, pageApplied: prepared.wasLimited };
}

/** The session state the session reports now. */
function sessionStateOf(session: OracleSession): SessionState {
  return session.isInTransaction() ? "in-transaction" : "not-in-transaction";
}

async function open(ctx: OpenContext): Promise<OpenAnswer<OracleSession>> {
  try {
    const { OracleSession } = await import("./session");
    const session = new OracleSession(ctx, ORACLE_GRAMMAR);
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
  session: OracleSession,
  request: ExecuteRequest,
  readOnly: ReadOnlyExecute,
  ctx: CallContext,
): Promise<ExecuteAnswer> {
  const { statement, pageApplied } = pagedStatement(session, request.statement, request.page);
  const statementTimeoutMs = Math.floor(ctx.deadline - Date.now());
  if (statementTimeoutMs < 1) {
    throw new TimeBudgetRefusal(`${TIME_BUDGET_PREFIX}: the call's deadline passed before the statement was sent`);
  }
  const result = await session.queryReadOnly(
    statement,
    { statementTimeoutMs, maxResultRows: readOnly.budget.maxRows, maxResultBytes: readOnly.budget.maxBytes },
    readOnly.mode,
  );
  return executeAnswer(result, pageApplied);
}

async function execute(session: OracleSession, request: ExecuteRequest, ctx: CallContext): Promise<ExecuteAnswer> {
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

async function cancel(session: OracleSession, request: CancelRequest): Promise<CancelAnswer> {
  return { cancelled: await session.cancelQuery(request.runId) };
}

async function transaction(session: OracleSession, request: TransactionRequest): Promise<TransactionAnswer> {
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

async function tree(session: OracleSession, request: TreeRequest): Promise<TreeAnswer> {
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

async function source(session: OracleSession, request: SourceRequest): Promise<ObjectSourceDocument> {
  try {
    return await session.readObjectSource(request.path, request.kind, SOURCE_CHARACTER_LIMIT);
  } catch (error) {
    throw toThrown(error);
  }
}

async function maintenanceRun(session: OracleSession, request: MaintenanceRunRequest): Promise<MaintenanceRunAnswer> {
  try {
    // The host holds the operation to the three the manifest's facets list, which are the session's own.
    return await session.runMaintenance(request.operation as MaintenanceType, request.target, request.container);
  } catch (error) {
    throw toThrown(error);
  }
}

async function panel(session: OracleSession, request: MonitoringPanelRequest): Promise<MonitoringPanelAnswer> {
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
      // The legacy panels read the connected user's own objects; the request's schema is not a filter Oracle's reads take.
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

async function poolStats(session: OracleSession): Promise<PoolStats> {
  return session.getPoolStats();
}

async function health(session: OracleSession): Promise<HealthInfo> {
  try {
    return await session.getHealth();
  } catch (error) {
    throw toThrown(error);
  }
}

/** Rolls back a transaction still open, then ends the pool, whether or not the rollback succeeded. */
async function close(session: OracleSession): Promise<void> {
  try {
    await session.expireTransaction();
  } catch (error) {
    throw toThrown(error);
  } finally {
    await session.disconnect();
  }
}

/** The implementation the package's record serves. */
export function oracleProviderImpl(): ProviderImpl<OracleSession> {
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
