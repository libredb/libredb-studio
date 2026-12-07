/**
 * PostgreSQL's provider implementation: SQL over the `pg` driver, served from the session the legacy provider was
 * ported into (./session.ts).
 *
 * COMPOSITION AND DELEGATION ONLY. The session holds the pool, the statements, the transactions, the tree, the source,
 * the routine edit, the panels and maintenance in the legacy provider's own methods; the driver's configuration and
 * the dial through the egress service are ./connection.ts; the error kinds are ./errors.ts. What stays here is the
 * SDK's side of each call: which session method answers it, and its answer in the contract's shapes.
 *
 * THE OPEN. The session's connect dials every socket through the egress service the open was handed and refuses an open
 * handed none (./connection.ts); it proves the server on one client and, under the read-only policy
 * (`policy.readOnly`), proves the role holds none of the four capabilities a read-only transaction does not stop, a
 * refusal raised as `execution-profile` with its deny code. Outside that policy it probes the server, as the legacy
 * provider did, and the open answers three of the facts it measured as its refinement: the placements of VACUUM,
 * ANALYZE and REINDEX the server accepts (`maintenance`), so a relative without a statement (CockroachDB, YugabyteDB,
 * RisingWave) is offered none of its placements; on a server that cannot run the guard a routine edit is applied
 * under, the object edit withdrawn (`calls.objects.edit`), since only routines accept edits; and the explain grammar
 * the server accepts (`explain`): `postgres-json`, `postgres-text-analyze` (CockroachDB) or `postgres-text`
 * (Materialize, RisingWave), which the manifest declares beside it, or null where it explains none, which withdraws
 * Explain. A server the maintenance probe could not read leaves the manifest's maintenance as declared, and a session
 * under the read-only policy measures no explain grammar, so the declared one stands. A failed open ends the pool it
 * built.
 *
 * THE SERVER SESSION. The manifest states that a connection naming no database reaches the whole server
 * (`connection.serverLevel`, whose field is `database`, under the words Database and Databases). The host opens such a
 * connection's server session with `serverLevel` in the open's context: its tree answers a top-level `containers`
 * request with the databases the role can connect to and refuses every other object read and edit, and an open that
 * states `serverLevel` on a connection naming a database or a connection string is refused. Every request in one
 * database runs on a session the host opens with that database named, which is an ordinary single-database session.
 *
 * THE PAGE. The manifest states host paging (`sqlText.paging`, LIMIT and OFFSET), so Studio writes the bound into a
 * statement before it is sent and the package sends every statement exactly as it receives it (`pageApplied` false).
 * `offset` is not among the request fields execute honours, so a non-zero offset never reaches the session, which
 * would answer the first rows as the page that offset names.
 *
 * THE AGENT'S READS. A read-only execute runs the legacy `queryReadOnly` on a session opened under the read-only
 * policy: one statement on the extended protocol inside `BEGIN READ ONLY`, a transaction-local timeout, the
 * transaction rolled back and the session discarded, and the row and byte budgets read on the answer. Its time budget
 * is what is left of the call's deadline. The transaction alone does not stop server-side file access or program
 * execution (`COPY ... TO PROGRAM`), so the session's role is verified least-privilege at open and only the role stops
 * those (`assertAgentRoleIsUnprivileged`). The `estimate-plan` mode sends the statement as it was composed, the plan
 * estimate's prefix included, as the legacy provider did: an `EXPLAIN` without `ANALYZE` plans and does not run.
 *
 * TRANSACTIONS, SCOPES AND CANCEL. `console.transaction` drives the session's one transaction (`BEGIN` on one held
 * pool client), and a statement sent with `transaction` runs on it; every answer carries the session state read after
 * the call. A statement sent with a `scope` records the pooled client it leaves a transaction open on, and
 * `console.endScope` rolls back what that scope left open (the legacy `endOpenQueryTransaction`), never a transaction
 * another scope or the transaction facet holds. `console.cancel` stops the run a run id names, with
 * `pg_cancel_backend` and then the wire protocol's cancel request. `close` rolls back a transaction still open and then
 * ends the pool; the legacy provider's five-minute transaction timer is not armed.
 *
 * THE ROUTINE EDIT. `objects.edit` plans, reads and applies the legacy guarded atomic batch: the plan is the legacy
 * `buildObjectEdit` without its seal, which Studio makes; the current read is the plan's own read of the definition, so
 * Studio's compare of it with the plan's pre-image reads the same text; and the apply is the legacy `applyObjectEdit`,
 * sending the sealed unit's one step verbatim, its outcome without the duration Studio measures.
 *
 * THE TEST CONNECTION CHECK. The cautions a server sent while the session opened, its class `00` greeting left out,
 * are the check's answer (the legacy `connectWarnings`, #1401), each in the server's words with any character a
 * caution never holds written as an escape.
 */
import {
  type CallContext,
  type CancelAnswer,
  type CancelRequest,
  CHECK_CAUTION_TEXT_MAX,
  CHECK_CAUTIONS_MAX,
  type CheckCaution,
  type Column,
  type EditAnswer,
  type EditRequest,
  type EndScopeAnswer,
  type EndScopeRequest,
  type ExecuteAnswer,
  type ExecuteRequest,
  type HealthInfo,
  type MaintenanceAccepted,
  type MaintenanceRunAnswer,
  type MaintenanceRunRequest,
  type MonitoringPanelAnswer,
  type MonitoringPanelRequest,
  type ObjectSourceDocument,
  type OpenAnswer,
  type OpenContext,
  type PoolStats,
  type ProviderImpl,
  type ReadOnlyExecute,
  type Refinement,
  type ResultSource,
  rowsSource,
  SOURCE_CHARACTER_LIMIT,
  type SourceRequest,
  type TestConnectionCheckAnswer,
  type TransactionAnswer,
  type TransactionRequest,
  type TreeAnswer,
  type TreeRequest,
  type Warning,
} from "@libredb/provider-sdk/calls";
import type { SessionState } from "@libredb/provider-sdk/errors";
import { TimeBudgetRefusal, toThrown } from "./errors";
import { type MaintenanceType, PostgresSession, type QueryResult, type QueryResultSet } from "./session";

/** The columns of a result set: each field, with the type PostgreSQL declared for it where it declared one. */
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
 * the session's row count, the server's notices as its warnings, and no page applied, since Studio wrote the page.
 */
function executeAnswer(result: QueryResult): ExecuteAnswer {
  const sets = result.resultSets ?? [result];
  return {
    results: sets.map((set, index) => (index === 0 ? sourceOf(set, result.rowCount) : sourceOf(set))),
    warnings: result.warnings ?? [],
    executionTimeMs: result.executionTime,
    pageApplied: false,
  };
}

/** The session state the session reports now. */
function sessionStateOf(session: PostgresSession): SessionState {
  return session.isInTransaction() ? "in-transaction" : "not-in-transaction";
}

/**
 * The refinement of an opened session: the placements of each maintenance operation the connect probe measured, in
 * the probe's order, the object edit withdrawn on a server that cannot run the edit's guard, and the explain grammar the
 * probe measured, null where the server explains none; none where none of the three applies.
 */
export function refinementOf(
  session: Pick<PostgresSession, "measuredMaintenance" | "routineGuard" | "explainFormat">,
): Refinement | undefined {
  const measured = session.measuredMaintenance();
  const explain = session.explainFormat();
  const maintenance: MaintenanceAccepted[] | undefined =
    measured === undefined
      ? undefined
      : Object.entries(measured).map(([operation, placements]) => ({
          operation: operation as MaintenanceAccepted["operation"],
          perEntity: placements.perEntity,
          global: placements.global,
        }));
  const withdrawsEdit = !session.routineGuard();
  if (maintenance === undefined && !withdrawsEdit && explain === undefined) return undefined;
  return {
    ...(withdrawsEdit ? { calls: { objects: { edit: "not-offered" } } } : {}),
    ...(maintenance === undefined ? {} : { maintenance }),
    ...(explain === undefined ? {} : { explain }),
  };
}

async function open(ctx: OpenContext): Promise<OpenAnswer<PostgresSession>> {
  try {
    const session = new PostgresSession(ctx);
    await session.connect();
    const user = ctx.connection.user;
    const refine = refinementOf(session);
    return {
      handle: session,
      ...(refine === undefined ? {} : { refine }),
      ...(typeof user === "string" && user !== "" ? { engineUser: user } : {}),
    };
  } catch (error) {
    throw toThrown(error);
  }
}

/**
 * The agent read-only profile's statement path: the session's `queryReadOnly` under the request's budget, its time
 * what is left of the call's deadline.
 *
 * @throws {TimeBudgetRefusal} When the call's deadline has passed before the statement is sent.
 */
async function executeReadOnly(
  session: PostgresSession,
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
  const result = await session.queryReadOnly(request.statement, {
    statementTimeoutMs,
    maxResultRows: readOnly.budget.maxRows,
    maxResultBytes: readOnly.budget.maxBytes,
  });
  return executeAnswer(result);
}

async function execute(session: PostgresSession, request: ExecuteRequest, ctx: CallContext): Promise<ExecuteAnswer> {
  try {
    if (request.readOnly !== undefined) return await executeReadOnly(session, request, request.readOnly, ctx);
    const params = request.params === undefined ? undefined : [...request.params];
    if (request.transaction === true) {
      // On the transaction's own client, which the transaction's own calls end.
      const result = await session.queryInTransaction(request.statement, params);
      return { ...executeAnswer(result), sessionState: sessionStateOf(session) };
    }
    return executeAnswer(await session.query(request.statement, params, request.runId, request.scope));
  } catch (error) {
    throw toThrown(error);
  }
}

async function cancel(session: PostgresSession, request: CancelRequest): Promise<CancelAnswer> {
  return { cancelled: await session.cancelQuery(request.runId) };
}

async function endScope(session: PostgresSession, request: EndScopeRequest): Promise<EndScopeAnswer> {
  try {
    return { openTransaction: await session.endOpenQueryTransaction(request.scope) };
  } catch (error) {
    throw toThrown(error);
  }
}

async function transaction(session: PostgresSession, request: TransactionRequest): Promise<TransactionAnswer> {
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

async function tree(session: PostgresSession, request: TreeRequest): Promise<TreeAnswer> {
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

async function source(session: PostgresSession, request: SourceRequest): Promise<ObjectSourceDocument> {
  try {
    return await session.readObjectSource(request.path, request.kind, SOURCE_CHARACTER_LIMIT);
  } catch (error) {
    throw toThrown(error);
  }
}

/**
 * The routine edit, by the request's action: the legacy build's plan without its seal, the definition the part holds
 * now as the plan reads it, or the legacy apply of the sealed plan, its outcome without its duration.
 */
async function edit(session: PostgresSession, request: EditRequest): Promise<EditAnswer> {
  try {
    switch (request.action) {
      case "plan": {
        const build = await session.buildObjectEdit(request);
        if (!build.built) return build;
        const { strategy, unit, session: pins, revision, consequences } = build.plan;
        return { built: true, strategy, unit, session: pins, revision, consequences, preimage: build.preimage };
      }
      case "current":
        return { current: await session.readObjectEditCurrent(request) };
      case "apply":
        return await session.applyObjectEdit(request);
    }
  } catch (error) {
    throw toThrown(error);
  }
}

async function maintenanceRun(session: PostgresSession, request: MaintenanceRunRequest): Promise<MaintenanceRunAnswer> {
  try {
    // The host holds the operation to the four the manifest's facets list, narrowed by the open's refinement, which
    // are the session's own.
    return await session.runMaintenance(request.operation as MaintenanceType, request.target, request.container);
  } catch (error) {
    throw toThrown(error);
  }
}

async function panel(session: PostgresSession, request: MonitoringPanelRequest): Promise<MonitoringPanelAnswer> {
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
      // The schema the request names, or every user schema where it names none, as the legacy panels read.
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

async function poolStats(session: PostgresSession): Promise<PoolStats> {
  return session.getPoolStats();
}

async function health(session: PostgresSession): Promise<HealthInfo> {
  try {
    return await session.getHealth();
  } catch (error) {
    throw toThrown(error);
  }
}

/** The characters a caution's text never holds: control characters, separators, bidi controls and direction marks. */
const NOT_IN_A_CAUTION = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/g;

/** A server's notice as a caution's text: each character a caution never holds written as its `\uXXXX` escape. */
function cautionText(message: string): string {
  return message.replace(
    NOT_IN_A_CAUTION,
    (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

/**
 * The cautions of the notices a server sent while the session opened, in the order it sent them: each in the server's
 * words, escaped, cut at `CHECK_CAUTION_TEXT_MAX` and marked with a closing `...` where it is longer; past
 * `CHECK_CAUTIONS_MAX` the rest counted in one last caution, so the reader knows the list is not whole.
 */
function cautionsOf(warnings: readonly Warning[]): CheckCaution[] {
  const texts = warnings.map((warning) => {
    const text = cautionText(warning.message);
    return text.length > CHECK_CAUTION_TEXT_MAX ? `${text.slice(0, CHECK_CAUTION_TEXT_MAX - 3)}...` : text;
  });
  if (texts.length <= CHECK_CAUTIONS_MAX) return texts.map((text) => ({ text }));
  const shown = texts.slice(0, CHECK_CAUTIONS_MAX - 1);
  const more = texts.length - shown.length;
  return [...shown, `${more} more notice${more === 1 ? "" : "s"} not shown`].map((text) => ({ text }));
}

async function check(session: PostgresSession): Promise<TestConnectionCheckAnswer> {
  return { cautions: cautionsOf(session.connectWarnings()) };
}

/** Rolls back a transaction still open, then ends the pool, whether or not the rollback succeeded. */
async function close(session: PostgresSession): Promise<void> {
  try {
    await session.expireTransaction();
  } catch (error) {
    throw toThrown(error);
  } finally {
    await session.disconnect();
  }
}

/** The implementation the package's record serves. */
export function postgresProviderImpl(): ProviderImpl<PostgresSession> {
  return {
    open,
    close,
    health,
    console: { execute, cancel, endScope, transaction },
    objects: { tree, source, edit },
    maintenance: { run: maintenanceRun },
    monitoring: { panel, poolStats },
    testConnection: { check },
  };
}
