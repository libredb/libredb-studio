/**
 * Db2 LUW's provider implementation: Db2 SQL over db2-node, served from the session the legacy provider was ported into
 * (./session.ts).
 *
 * COMPOSITION AND DELEGATION ONLY. The session holds the shared client, the statements, the transaction, the tree, the
 * panels and maintenance in the legacy provider's own methods; the connection's reading, its transport rules and the
 * dial are ./connection.ts; the driver's load is ./driver.ts; the error kinds are ./errors.ts. What stays here is the
 * SDK's side of each call: which session method answers it, and its answer in the contract's shapes.
 *
 * THE OPEN. The session reads the open's connection, its TLS settings, the SSH tunnel's far end and core's trust
 * material (`ctx.trust`, which the manifest asks for with `readsTrustMaterial`), refuses what it cannot honour before
 * any socket, and connects one shared client. Not read: the call's socket egress service, since db2-node dials and
 * resolves inside its own native code and takes no lookup or socket option (./connection.ts says so), so the package
 * dials as the legacy provider did. The engine user it answers is the user the connection signs in as.
 *
 * THE PAGE. The session writes the page itself, with the legacy provider's own `prepareQuery`: `FETCH FIRST n ROWS
 * ONLY` at offset 0 and `OFFSET m ROWS FETCH NEXT n ROWS ONLY` past it, under Db2's grammar. `pageApplied` is exactly
 * whether the prepare bounded the statement, so Studio offers a next page only where one was written. A non-zero
 * offset the prepare could not write is refused before anything is sent, since the statement would answer its first
 * rows as the page that offset names. An every-row page (`unlimited`) sends the statement as written.
 *
 * THE AGENT'S READS. A read-only execute runs the legacy `queryReadOnly` on a session opened under the read-only
 * policy: the agent user checked before every statement on the statement's own connection, the statement sent in a
 * derived table bounded one row past the budget, and its unit of work rolled back. Its time budget is what is left of
 * the call's deadline. Db2 composes no estimating plan, so the `estimate-plan` mode is refused.
 *
 * TRANSACTIONS. `console.transaction` drives the session's one transaction, a client of its own with autocommit off,
 * and a statement sent with `transaction` runs on it; every answer carries the session state read after the call. A
 * begin answers no `stateReported`: the session reads the state from its own transaction, not from the server. No
 * cancel and no end of a scope are offered: db2-node's cancel needs monitoring privileges (D392), and the legacy
 * provider ended no transaction a run left open. `close` closes the transaction's client, which Db2 rolls back, and
 * the shared one.
 */
import {
  type CallContext,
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
import { QueryError, TimeBudgetRefusal, toThrown } from "./errors";
import { Db2Session, type Db2SessionSeams } from "./session";
import type { QueryResult } from "./values";

/**
 * The opening words of a read-only statement whose call's deadline passed before it was sent, Studio's for every
 * provider (`TIME_BUDGET_PREFIX` in src/lib/db/read-only-budget.ts at 367669a4c).
 */
const TIME_BUDGET_PREFIX = "Read-only execution exceeded the time budget";

/** The columns of a result: each field, with the type Db2 declared for it where it declared one. */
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
 * A session's answer as console execute answers it: one source read positionally under its fields with the session's
 * row count (the rows the statement changed where it changed some, else the rows it returned), the warnings the
 * session named, and the page applied exactly where the session wrote it.
 */
function executeAnswer(result: QueryResult, pageApplied: boolean): ExecuteAnswer {
  const source: ResultSource = rowsSource(
    columnsOf(result),
    result.rows.map((row) => result.fields.map((field) => row[field])),
    result.rowCount,
  );
  return {
    results: [source],
    warnings: result.warnings ?? [],
    executionTimeMs: result.executionTime,
    pageApplied,
  };
}

/**
 * The statement the session sends for `page`, and whether the session wrote the page into it.
 *
 * @throws {QueryError} For a non-zero offset the prepare did not write, before anything is sent.
 */
function pagedStatement(
  session: Db2Session,
  statement: string,
  page: PageBound,
): { readonly statement: string; readonly pageApplied: boolean } {
  if ("unlimited" in page) return { statement, pageApplied: false };
  const prepared = session.prepareQuery(statement, { limit: page.limit, offset: page.offset });
  if (!prepared.wasLimited && page.offset > 0) {
    throw new QueryError(
      `Db2 did not have offset ${page.offset} written into this statement, so it was not sent: its first rows would have been answered as the page that offset names.`,
    );
  }
  return { statement: prepared.query, pageApplied: prepared.wasLimited };
}

/** The session state the session reports now. */
function sessionStateOf(session: Db2Session): SessionState {
  return session.isInTransaction() ? "in-transaction" : "not-in-transaction";
}

/**
 * The agent read-only profile's statement path: the session's `queryReadOnly` under the request's budget, its time
 * what is left of the call's deadline, in the request's mode.
 *
 * @throws {TimeBudgetRefusal} When the call's deadline has passed before the statement is sent.
 */
async function executeReadOnly(
  session: Db2Session,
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

/** The implementation the package's record serves, over the driver `seams` name (the record's own: none). */
export function db2ProviderImpl(seams: Db2SessionSeams = {}): ProviderImpl<Db2Session> {
  async function open(ctx: OpenContext): Promise<OpenAnswer<Db2Session>> {
    try {
      const session = new Db2Session(ctx, seams);
      await session.connect();
      return { handle: session, engineUser: session.engineUser() };
    } catch (error) {
      throw toThrown(error);
    }
  }

  async function execute(session: Db2Session, request: ExecuteRequest, ctx: CallContext): Promise<ExecuteAnswer> {
    try {
      if (request.readOnly !== undefined) return await executeReadOnly(session, request, request.readOnly, ctx);
      const { statement, pageApplied } = pagedStatement(session, request.statement, request.page);
      const params = request.params === undefined ? undefined : [...request.params];
      if (request.transaction === true) {
        // On the transaction's own client, which the transaction's own calls end.
        const result = await session.queryInTransaction(statement, params);
        return { ...executeAnswer(result, pageApplied), sessionState: sessionStateOf(session) };
      }
      return executeAnswer(await session.query(statement, params), pageApplied);
    } catch (error) {
      throw toThrown(error);
    }
  }

  async function transaction(session: Db2Session, request: TransactionRequest): Promise<TransactionAnswer> {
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

  async function tree(session: Db2Session, request: TreeRequest): Promise<TreeAnswer> {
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

  async function source(session: Db2Session, request: SourceRequest): Promise<ObjectSourceDocument> {
    try {
      return await session.readObjectSource(request.path, request.kind, SOURCE_CHARACTER_LIMIT);
    } catch (error) {
      throw toThrown(error);
    }
  }

  async function maintenanceRun(session: Db2Session, request: MaintenanceRunRequest): Promise<MaintenanceRunAnswer> {
    try {
      // The host holds the operation to the two the manifest's facets list; the session refuses any other by name.
      return await session.runMaintenance(request.operation, request.target, request.container);
    } catch (error) {
      throw toThrown(error);
    }
  }

  async function panel(session: Db2Session, request: MonitoringPanelRequest): Promise<MonitoringPanelAnswer> {
    try {
      switch (request.panel) {
        case "overview":
          return { overview: await session.getOverview() };
        // The legacy panel read every user schema; the request's schema is not a filter Db2's read takes.
        case "tables":
          return { tables: await session.getTableStats() };
        default:
          // The host sends only the panels the manifest's facets offer.
          throw new QueryError(`Db2 offers no ${request.panel} panel`);
      }
    } catch (error) {
      throw toThrown(error);
    }
  }

  async function health(session: Db2Session): Promise<HealthInfo> {
    try {
      return await session.getHealth();
    } catch (error) {
      throw toThrown(error);
    }
  }

  /** Closes the transaction's client, which Db2 rolls back, and the shared one. */
  async function close(session: Db2Session): Promise<void> {
    try {
      await session.disconnect();
    } catch (error) {
      throw toThrown(error);
    }
  }

  return {
    open,
    close,
    health,
    console: { execute, transaction },
    objects: { tree, source },
    maintenance: { run: maintenanceRun },
    monitoring: { panel },
  };
}
