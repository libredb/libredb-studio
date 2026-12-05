/**
 * DuckDB's provider implementation: a DuckDB database file on the Studio server, or an in-memory database, opened in
 * process through `@duckdb/node-api` (./driver.ts), served from the session the legacy provider was ported into
 * (./session.ts).
 *
 * COMPOSITION AND DELEGATION ONLY. The session holds the handle, the statements, the cancel, the end of a scope, the
 * tree, the panels and maintenance in the legacy provider's own methods; the driver's load and the open are
 * ./driver.ts; the error kinds are ./errors.ts. What stays here is the SDK's side of each call: which session method
 * answers it, and its answer in the contract's shapes.
 *
 * WHICH FILE. The session opens the file Studio admitted (`ctx.admittedFile`, an absolute path or `:memory:`) and
 * nothing else, and an open handed no admitted file is refused by name. Whether the caller may open a file at all is
 * Studio's check before the open; the file access posture the session opens its editor handle under is the open's
 * `policy.allowExternalFileAccess`, which Studio reads the manifest's grants for (`readsFileAccessPosture`).
 *
 * THE PAGE. The manifest states host paging (`sqlText.paging`), so Studio writes the bound into a SELECT before it is
 * sent and the package sends every statement exactly as it receives it (`pageApplied` false).
 *
 * THE AGENT'S READS. A read-only execute runs the legacy `queryReadOnly` on a session opened under the read-only
 * policy: DuckDB's read-only open with file and network access off, the statement guard before the engine, and the
 * row, byte and time budgets refusing rather than cutting. Its time budget is what is left of the call's deadline,
 * checked after the statement as the legacy provider checked its statement timeout. DuckDB composes its estimating
 * plan as a statement, so the `estimate-plan` mode is refused.
 *
 * CANCEL AND THE END OF A SCOPE. A cancel interrupts the session's one connection when a statement under that run id
 * is in flight; the end of a scope rolls back a transaction a statement left open on it, the engine's refusal of the
 * ROLLBACK being the reading that there was none. No transaction is offered: the legacy provider held none.
 */
import {
  type CallContext,
  type CancelAnswer,
  type CancelRequest,
  type Column,
  type EndScopeAnswer,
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
  type ReadOnlyExecute,
  rowsSource,
  SOURCE_CHARACTER_LIMIT,
  type SourceRequest,
  type TreeAnswer,
  type TreeRequest,
} from "@libredb/provider-sdk/calls";
import { QueryError, TimeBudgetRefusal, toThrown } from "./errors";
import { TIME_BUDGET_PREFIX } from "./read-only-budget";
import { DuckDBSession, type DuckDBSessionSeams } from "./session";
import type { StatementAnswer } from "./values";

/** The columns of a result: each field, with the type DuckDB declared for it where it declared one. */
function columnsOf(result: StatementAnswer): Column[] {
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
 * row count (the rows the statement changed for a write, else the rows it returned), and no page applied, since the
 * page is Studio's to write.
 */
function executeAnswer(result: StatementAnswer): ExecuteAnswer {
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
    pageApplied: false,
  };
}

/**
 * The agent read-only profile's statement path: the session's `queryReadOnly` under the request's budget, its time
 * what is left of the call's deadline.
 *
 * @throws {QueryError} For the `estimate-plan` mode.
 * @throws {TimeBudgetRefusal} When the call's deadline has passed before the statement is sent.
 */
async function executeReadOnly(
  session: DuckDBSession,
  statement: string,
  readOnly: ReadOnlyExecute,
  ctx: CallContext,
): Promise<ExecuteAnswer> {
  if (readOnly.mode !== undefined && readOnly.mode !== "execute") {
    throw new QueryError(
      "DuckDB composes its estimating plan as a statement, so the estimate-plan session mode is refused",
    );
  }
  const statementTimeoutMs = Math.floor(ctx.deadline - Date.now());
  if (statementTimeoutMs < 1) {
    throw new TimeBudgetRefusal(`${TIME_BUDGET_PREFIX}: the call's deadline passed before the statement was sent`);
  }
  const result = await session.queryReadOnly(statement, {
    statementTimeoutMs,
    maxResultRows: readOnly.budget.maxRows,
    maxResultBytes: readOnly.budget.maxBytes,
  });
  return executeAnswer(result);
}

/** The implementation the package's record serves, over the driver `seams` name (the record's own: none). */
export function duckdbProviderImpl(seams: DuckDBSessionSeams = {}): ProviderImpl<DuckDBSession> {
  async function open(ctx: OpenContext): Promise<OpenAnswer<DuckDBSession>> {
    try {
      const session = new DuckDBSession(ctx, seams);
      await session.connect();
      return { handle: session };
    } catch (error) {
      throw toThrown(error);
    }
  }

  async function execute(session: DuckDBSession, request: ExecuteRequest, ctx: CallContext): Promise<ExecuteAnswer> {
    try {
      if (request.readOnly !== undefined)
        return await executeReadOnly(session, request.statement, request.readOnly, ctx);
      const params = request.params === undefined ? undefined : [...request.params];
      return executeAnswer(await session.query(request.statement, params, request.runId));
    } catch (error) {
      throw toThrown(error);
    }
  }

  async function cancel(session: DuckDBSession, request: CancelRequest): Promise<CancelAnswer> {
    return { cancelled: await session.cancelQuery(request.runId) };
  }

  /** The scope is not read: the session holds one connection for its whole life. */
  async function endScope(session: DuckDBSession): Promise<EndScopeAnswer> {
    try {
      return { openTransaction: await session.endOpenQueryTransaction() };
    } catch (error) {
      throw toThrown(error);
    }
  }

  async function tree(session: DuckDBSession, request: TreeRequest): Promise<TreeAnswer> {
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

  async function source(session: DuckDBSession, request: SourceRequest): Promise<ObjectSourceDocument> {
    try {
      return await session.readObjectSource(request.path, request.kind, SOURCE_CHARACTER_LIMIT);
    } catch (error) {
      throw toThrown(error);
    }
  }

  async function maintenanceRun(session: DuckDBSession, request: MaintenanceRunRequest): Promise<MaintenanceRunAnswer> {
    try {
      // The host holds the operation to the three the manifest's facets list; the session refuses any other by name.
      return await session.runMaintenance(request.operation, request.target, request.container);
    } catch (error) {
      throw toThrown(error);
    }
  }

  async function panel(session: DuckDBSession, request: MonitoringPanelRequest): Promise<MonitoringPanelAnswer> {
    try {
      switch (request.panel) {
        case "overview":
          return { overview: await session.getOverview() };
        // The legacy panels read every schema; the request's schema is not a filter DuckDB's reads take.
        case "tables":
          return { tables: await session.getTableStats() };
        case "indexes":
          return { indexes: await session.getIndexStats() };
        case "storage":
          return { storage: await session.getStorageStats() };
        default:
          // The host sends only the panels the manifest's facets offer.
          throw new QueryError(`DuckDB offers no ${request.panel} panel`);
      }
    } catch (error) {
      throw toThrown(error);
    }
  }

  async function health(session: DuckDBSession): Promise<HealthInfo> {
    try {
      return await session.getHealth();
    } catch (error) {
      throw toThrown(error);
    }
  }

  async function close(session: DuckDBSession): Promise<void> {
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
    console: { execute, cancel, endScope },
    objects: { tree, source },
    maintenance: { run: maintenanceRun },
    monitoring: { panel },
  };
}
