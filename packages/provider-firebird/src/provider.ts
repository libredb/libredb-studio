/**
 * Firebird's provider implementation: Firebird SQL over node-firebird, served from ./session.
 *
 * COMPOSITION AND DELEGATION ONLY. The session holds the pool, the statements and their result sources; the
 * connection's reading and the dial's address are ./connection; the driver's shape is ./driver; the error kinds are
 * ./errors. What stays here is the SDK's side of each call: which session method answers it, and its answer in the
 * contract's shapes.
 *
 * THE DRIVER IS REACHED LAZILY. The open reaches the session by one literal `import("./session")`, the only way the
 * record reaches the session and the driver, so importing the package's entry loads no driver (the boot budget rule
 * G10; build-steps.mjs holds it on the bundle, and tests/unit/seam-guard.test.ts on the sources).
 *
 * THE OPEN. The session reads the connection, refuses an open handed no socket egress service before anything is
 * dialled, resolves the host through the service, and attaches once to prove the server reachable and the credentials
 * accepted, reading the server's version. The engine user it answers is the user the connection signs in as.
 *
 * THE PAGE. The session never rewrites a statement: it pages the statement's cursor, skipping the page's offset and
 * answering at most its limit, so `pageApplied` is true exactly where the statement opened a cursor, and the manifest
 * states the session's own paging (`sqlText.readQueryForms.sessionPaging`) and no host paging. Each result source is
 * answered through `edgeSource`, so a failure of a pull or a close is thrown as the SDK's provider error too.
 *
 * THE RUN'S STOP AND THE TRANSACTION. `execute` hands the session the request's run id and transaction flag and the
 * call's signal and deadline; `console.cancel` stops the run sent under a run id, answering whether one ran; and
 * `console.transaction` drives the session's one held transaction. Every answer to a statement sent with
 * `transaction`, and every transaction answer, carries the session state the session holds; a begin answers it as
 * reported, since the server answered the start with the transaction's handle.
 *
 * THE OBJECT TREE AND THE SOURCE. `objects.tree` and `objects.source` read the `RDB$` system tables through ./objects,
 * each statement read whole by the session's `records`, in a transaction of its own, under the call's signal and
 * deadline. Firebird has no container level, so a containers request answers none.
 *
 * THE AGENT'S READS. A read-only execute runs on a session opened for the agent's read-only statements, each statement
 * on an attachment of its own in a read-only transaction rolled back after its answer, which is held to the request's
 * row and byte budget and refused whole past either (./agent-read); the `estimate-plan` mode is refused, since
 * Firebird composes no plan. Such a session runs no plain execute, and no other session runs a read-only one.
 *
 * MONITORING AND MAINTENANCE. `monitoring.panel` reads the panels the `MON$` tables answer through ./monitoring, and
 * `monitoring.poolStats` answers the pool's public counters with the ceiling the session asked for. `maintenance.run`
 * runs `analyze` and `kill` through ./maintenance. Each statement of theirs is read by the session's `records` as the
 * tree's are.
 *
 * `close` rolls a held transaction back and closes every attachment of the session's pool, waiting for that end until
 * the call's signal aborts and raising the deadline or the caller gone where it was not answered. `health` reaches the
 * engine by reading its version, and answers no measure of its own: the panels are where the monitoring tables are
 * read.
 */
import {
  type CallContext,
  type CancelAnswer,
  type CancelRequest,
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
  type PoolStats,
  type ProviderImpl,
  type ResultSource,
  type SourceRequest,
  type TransactionAnswer,
  type TransactionRequest,
  type TreeAnswer,
  type TreeRequest,
} from "@libredb/provider-sdk/calls";
import type { SessionState } from "@libredb/provider-sdk/errors";
import { READ_ONLY_SESSION_TAKES_READ_ONLY } from "./agent-read";
import { QueryError, toThrown } from "./errors";
import { runMaintenance } from "./maintenance";
import { readPanel } from "./monitoring";
import {
  type CatalogReader,
  countObjects,
  describeObject,
  describeObjects,
  listObjects,
  readObjectSource,
} from "./objects";
import type { FirebirdSession } from "./session";

/** What the health answer says where a measure is not read. */
const NOT_MEASURED = "N/A";

async function open(ctx: OpenContext): Promise<OpenAnswer<FirebirdSession>> {
  try {
    const { FirebirdSession } = await import("./session");
    const { session, serverVersion } = await FirebirdSession.open(ctx);
    const user = ctx.connection.user;
    return {
      handle: session,
      serverVersion,
      ...(typeof user === "string" && user.trim() !== "" ? { engineUser: user.trim() } : {}),
    };
  } catch (error) {
    throw toThrown(error);
  }
}

/** `source`, each failure of its pull or its close thrown as the record throws a failure (`toThrown`). */
function edgeSource(source: ResultSource): ResultSource {
  return {
    columns: source.columns,
    async next(limit) {
      try {
        return await source.next(limit);
      } catch (error) {
        throw toThrown(error);
      }
    },
    async close() {
      try {
        await source.close();
      } catch (error) {
        throw toThrown(error);
      }
    },
  };
}

/** The session state the session holds now. */
function sessionStateOf(session: FirebirdSession): SessionState {
  return session.inTransaction() ? "in-transaction" : "not-in-transaction";
}

async function execute(session: FirebirdSession, request: ExecuteRequest, ctx: CallContext): Promise<ExecuteAnswer> {
  const started = performance.now();
  const call = {
    ...(request.runId === undefined ? {} : { runId: request.runId }),
    signal: ctx.signal,
    deadline: ctx.deadline,
  };
  try {
    if (request.readOnly === undefined && session.readOnlyStatements) {
      throw new QueryError(READ_ONLY_SESSION_TAKES_READ_ONLY);
    }
    const { source, pageApplied } =
      request.readOnly === undefined
        ? await session.run(request.statement, request.params ?? [], request.page, {
            ...call,
            transaction: request.transaction === true,
          })
        : await session.runReadOnly(request.statement, request.page, request.readOnly, call);
    return {
      results: [edgeSource(source)],
      warnings: [],
      executionTimeMs: Math.round(performance.now() - started),
      pageApplied,
      ...(request.transaction === true ? { sessionState: sessionStateOf(session) } : {}),
    };
  } catch (error) {
    throw toThrown(error);
  }
}

async function cancel(session: FirebirdSession, request: CancelRequest): Promise<CancelAnswer> {
  try {
    return { cancelled: await session.cancel(request.runId) };
  } catch (error) {
    throw toThrown(error);
  }
}

async function transaction(session: FirebirdSession, request: TransactionRequest): Promise<TransactionAnswer> {
  try {
    switch (request.action) {
      case "begin":
        await session.begin();
        return { sessionState: sessionStateOf(session), stateReported: true };
      case "commit":
        await session.commit();
        break;
      case "rollback":
        await session.rollback();
        break;
      case "state":
        break;
    }
    return { sessionState: sessionStateOf(session) };
  } catch (error) {
    throw toThrown(error);
  }
}

/** The catalog reader over `session`, each read under the call's signal and deadline. */
function catalogReader(session: FirebirdSession, ctx: CallContext): CatalogReader {
  return (statement, params, byteLimit) =>
    session.records(statement, params, { signal: ctx.signal, deadline: ctx.deadline }, byteLimit);
}

async function tree(session: FirebirdSession, request: TreeRequest, ctx: CallContext): Promise<TreeAnswer> {
  const read = catalogReader(session, ctx);
  try {
    switch (request.action) {
      // No container level: a database is one namespace, and every object in it is addressed by its name.
      case "containers":
        return { containers: [] };
      case "count":
        return { counts: await countObjects(read) };
      case "list":
        return { objects: await listObjects(read, request.container, request.kind) };
      case "describe":
        return { detail: await describeObject(read, request.path, request.kind) };
      case "describeMany":
        return await describeObjects(read, request.container, request.kind, request.limit);
    }
  } catch (error) {
    throw toThrown(error);
  }
}

async function source(
  session: FirebirdSession,
  request: SourceRequest,
  ctx: CallContext,
): Promise<ObjectSourceDocument> {
  try {
    return await readObjectSource(catalogReader(session, ctx), request.path, request.kind);
  } catch (error) {
    throw toThrown(error);
  }
}

async function panel(
  session: FirebirdSession,
  request: MonitoringPanelRequest,
  ctx: CallContext,
): Promise<MonitoringPanelAnswer> {
  try {
    return await readPanel(catalogReader(session, ctx), request);
  } catch (error) {
    throw toThrown(error);
  }
}

async function poolStats(session: FirebirdSession): Promise<PoolStats> {
  return session.poolStats();
}

async function run(
  session: FirebirdSession,
  request: MaintenanceRunRequest,
  ctx: CallContext,
): Promise<MaintenanceRunAnswer> {
  try {
    return await runMaintenance(catalogReader(session, ctx), request);
  } catch (error) {
    throw toThrown(error);
  }
}

async function health(session: FirebirdSession): Promise<HealthInfo> {
  try {
    await session.serverVersion();
    return { databaseSize: NOT_MEASURED, cacheHitRatio: NOT_MEASURED, slowQueries: [], activeSessions: [] };
  } catch (error) {
    throw toThrown(error);
  }
}

async function close(session: FirebirdSession, ctx: CallContext): Promise<void> {
  try {
    await session.close({ signal: ctx.signal, deadline: ctx.deadline });
  } catch (error) {
    throw toThrown(error);
  }
}

/** The implementation the package's record serves. */
export const firebirdProviderImpl: ProviderImpl<FirebirdSession> = {
  open,
  close,
  health,
  console: { execute, cancel, transaction },
  objects: { tree, source },
  maintenance: { run },
  monitoring: { panel, poolStats },
};
