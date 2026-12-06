/**
 * MongoDB's provider implementation: one session per handle (`session.ts`), the legacy provider's class carried into
 * the package, and the SDK's calls mapped onto its methods as Studio's legacy bridge mapped them
 * (src/lib/provider-host/legacy-bridge.ts at 99045ca7a).
 *
 * COMPOSITION AND DELEGATION ONLY. The session reads the connection, opens the client, runs the console's command,
 * the agent's bounded read, the tree, Source, maintenance, the panels and health; the error kinds are `kinds.ts`'s.
 * What stays here is which method each call runs, with what, and how its refusals leave the record (`toThrown`); the
 * agent's curated readings are `readings.ts`'s, over the session's agent reads.
 *
 * THE DRIVER IS REACHED LAZILY. Every call that needs a connection reaches it through one literal `import("./wire")`,
 * the only way the record reaches the session and the driver, so importing the package's entry loads no driver (the
 * build holds it). A test hands its own driver (`seams.driver`) in place of the official client constructor.
 *
 * THREE KINDS OF SESSION, by the open's policy, as the legacy provider's execution context read them:
 *   editor                   `readOnly` false      the console, the tree and Source, maintenance and the panels
 *   operations profile       `readOnly`, sent no   the same reads; its client retries no write and names itself to
 *                            statement             the server as the agent (`AGENT_COMMAND_COMMENT`)
 *   agent read-only profile  `readOnly` and sent   the operations profile's client, proved at the open: the server is
 *                            statements            MongoDB, the user holds only reads of the bound database, and the
 *                                                  server enforces that (`verifyAgentProfile`); its read-only execute
 *                                                  is the agent's bounded read (`queryReadOnly`)
 *
 * TIME IS THE CALL'S. The open's connect waits at most the shorter of the open's statement timeout and the time its
 * call has left, as the legacy provider's connect waited its query timeout; an agent read's time budget is what its
 * execute call has left, on the clock the implementation is built with, `Date.now` unless a test hands its own.
 */
import type {
  AgentReadingAnswer,
  AgentReadingRequest,
  CallContext,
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
  SourceRequest,
  TreeAnswer,
  TreeRequest,
} from "@libredb/provider-sdk/calls";
import { SOURCE_CHARACTER_LIMIT, sparseRowsSource } from "@libredb/provider-sdk/calls";
import { toThrown } from "./kinds";
import { answerMongoReading } from "./readings";
import type { MongoConnection, MongoDBSession, MongoDriver, MongoPool, MongoTls, QueryResult } from "./session";

/** What one open holds: the session, which knows the profile it was opened under. */
export interface MongoHandle {
  readonly session: MongoDBSession;
}

/** What the implementation is built over: the clock every call's time is read on, and the driver. */
export interface MongoSeams {
  readonly now: () => number;
  /** Makes every client the package opens: the official driver's (`wire.ts`) unless a test hands its own. */
  readonly driver: MongoDriver | undefined;
}

/**
 * The pool of a context that carries none, one another host or a test built: the legacy provider's defaults
 * (`DEFAULT_POOL_CONFIG` in Studio's src/lib/db/types.ts at 99045ca7a). Studio's host hands every open its pool.
 */
const LEGACY_POOL: MongoPool = Object.freeze({ min: 2, max: 10, idleTimeout: 30_000, acquireTimeout: 60_000 });

type Wire = typeof import("./wire");

/** The driver's side of the package, by the one literal dynamic import of `wire.ts`. */
function wire(): Promise<Wire> {
  return import("./wire");
}

/** The milliseconds `ctx` has left on the implementation's clock, at least 1, since a call that has none never starts. */
function timeLeft(seams: MongoSeams, ctx: CallContext): number {
  return Math.max(1, ctx.deadline - seams.now());
}

/** A connection field the context holds as text, or undefined; an empty text is no value, as the legacy form sent none. */
function text(ctx: OpenContext, field: string): string | undefined {
  const value = ctx.connection[field];
  return typeof value === "string" && value !== "" ? value : undefined;
}

/** The session's connection, read from the open's context: its fields, its TLS panel and the tunnel's far end. */
function connectionOf(ctx: OpenContext): MongoConnection {
  const port = ctx.connection.port;
  const ssl: MongoTls | undefined = ctx.tls === undefined ? undefined : { ...ctx.tls };
  const fields = {
    host: text(ctx, "host"),
    port: typeof port === "number" ? port : undefined,
    user: text(ctx, "user"),
    password: text(ctx, "password"),
    database: text(ctx, "database"),
    connectionString: text(ctx, "connectionString"),
    authSource: text(ctx, "authSource"),
    ssl,
    tunnelFarEnd: ctx.tunnelFarEnd === undefined ? undefined : { ...ctx.tunnelFarEnd },
  };
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as MongoConnection;
}

/**
 * The open: the session built over the context's connection (its validation refuses a connection with neither a host
 * nor a connection string), then its connect within the open's time, which under the agent read-only profile proves
 * the profile's boundary on the server before the session is used.
 */
async function open(seams: MongoSeams, ctx: OpenContext): Promise<OpenAnswer<MongoHandle>> {
  try {
    const loaded = await wire();
    const left = timeLeft(seams, ctx);
    const session = new loaded.MongoDBSession(
      connectionOf(ctx),
      {
        pool: ctx.pool ?? LEGACY_POOL,
        queryTimeout: ctx.statementTimeoutMs === undefined ? left : Math.min(ctx.statementTimeoutMs, left),
      },
      { readOnly: ctx.policy.readOnly, sendsStatements: ctx.policy.sendsStatements },
      seams.driver ?? loaded.mongodbDriver,
    );
    await session.connect();
    return { handle: { session } };
  } catch (error) {
    throw toThrown(error);
  }
}

/** One command's answer as the contract carries it: one result of sparse rows, a document's absent key left out. */
function answerOf(result: QueryResult): ExecuteAnswer {
  return {
    results: [
      sparseRowsSource(
        result.fields.map((name) => ({ name })),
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
 * The console's run of one command, or, with `request.readOnly`, the agent's bounded read, under the budget's rows and
 * bytes and the time the call has left, executed or explained as its mode asks.
 */
async function execute(
  seams: MongoSeams,
  handle: MongoHandle,
  request: ExecuteRequest,
  ctx: CallContext,
): Promise<ExecuteAnswer> {
  const readOnly = request.readOnly;
  if (readOnly === undefined) return answerOf(await handle.session.query(request.statement));
  const result = await handle.session.queryReadOnly(
    request.statement,
    {
      statementTimeoutMs: timeLeft(seams, ctx),
      maxResultRows: readOnly.budget.maxRows,
      maxResultBytes: readOnly.budget.maxBytes,
    },
    readOnly.mode ?? "execute",
  );
  return answerOf(result);
}

/** One tree request, by its action, as the legacy bridge ran it. */
async function tree(handle: MongoHandle, request: TreeRequest): Promise<TreeAnswer> {
  const { session } = handle;
  switch (request.action) {
    case "containers":
      return {
        containers: await session.listContainers(request.parent === undefined ? undefined : [...request.parent]),
      };
    case "count":
      return { counts: await session.countObjects([...request.container]) };
    case "list":
      return { objects: await session.listObjects([...request.container], request.kind) };
    case "describe":
      return { detail: await session.describeObject([...request.path], request.kind) };
    case "describeMany":
      return session.describeObjects([...request.container], request.kind, request.limit);
  }
}

/** One monitoring panel, by its name, with the argument the legacy bridge passed. */
async function panel(handle: MongoHandle, request: MonitoringPanelRequest): Promise<MonitoringPanelAnswer> {
  const { session } = handle;
  switch (request.panel) {
    case "overview":
      return { overview: await session.getOverview() };
    case "performance":
      return { performance: await session.getPerformanceMetrics() };
    case "slowQueries":
      return { slowQueries: await session.getSlowQueries({ limit: request.limit }) };
    case "activeSessions":
      return { activeSessions: await session.getActiveSessions({ limit: request.limit }) };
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

/**
 * The implementation over `seams`, the wall clock and the official driver unless a test hands its own. Studio's host
 * calls this once, through the package's entry; nothing is shared between sessions but the seams.
 */
export function mongodbProviderImpl(seams: Partial<MongoSeams> = {}): ProviderImpl<MongoHandle> {
  const built: MongoSeams = { now: seams.now ?? Date.now, driver: seams.driver };
  return {
    open: (ctx) => open(built, ctx),
    close: (handle) => answered(() => handle.session.disconnect()),
    health: (handle): Promise<HealthInfo> => answered(() => handle.session.getHealth()),
    console: {
      execute: (handle, request, ctx) => answered(() => execute(built, handle, request, ctx)),
    },
    objects: {
      tree: (handle, request: TreeRequest): Promise<TreeAnswer> => answered(() => tree(handle, request)),
      source: (handle, request: SourceRequest): Promise<ObjectSourceDocument> =>
        answered(() => handle.session.readObjectSource([...request.path], request.kind, SOURCE_CHARACTER_LIMIT)),
    },
    maintenance: {
      run: (handle, request: MaintenanceRunRequest): Promise<MaintenanceRunAnswer> =>
        answered(() => handle.session.runMaintenance(request.operation, request.target, request.container)),
    },
    monitoring: {
      panel: (handle, request: MonitoringPanelRequest): Promise<MonitoringPanelAnswer> =>
        answered(() => panel(handle, request)),
    },
    agent: {
      reading: (handle, request: AgentReadingRequest, ctx): Promise<AgentReadingAnswer> =>
        answered(() => answerMongoReading(handle.session, request, timeLeft(built, ctx))),
    },
  };
}
