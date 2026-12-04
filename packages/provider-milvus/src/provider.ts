/**
 * Milvus's provider implementation (vector-family spec 5): read-only access to a Milvus server over its gRPC API, one
 * database level and its collections in the tree, each collection's columns, indexes and two-part Source, a console of
 * Milvus REST v2 requests lowered to typed gRPC calls, the overview, Tables and index panels, Load and Release with
 * their preview, and the agent's metadata-only read by a user the server proves read-only.
 *
 * COMPOSITION AND DELEGATION ONLY. The wire is `grpc-client.ts` and the connection rules `connection-options.ts`, both
 * reached through `wire.ts`; the error table is `error-table.ts` and the classes `errors.ts`, a console request's run
 * `execute.ts`, the tree and the Source `objects.ts` and `source.ts`, the panels `monitoring-reads.ts`, Load and
 * Release `maintenance.ts` with its read-only gate `write-policy.ts`, the bounds and runs `limiter.ts`, the time and
 * stop words `time.ts`, and the agent's rules `metadata-request.ts`, `read-only-proof.ts` and `metadata-read.ts`. What
 * stays here is which module each call reaches, on which session, under which budget and error facts.
 *
 * THE DRIVER LOADS ON THE FIRST OPEN (the boot budget rule, build-steps.mjs): the record reaches the gRPC client, the
 * connection reader, `@grpc/grpc-js`, `@grpc/proto-loader`, protobufjs and the generated descriptor by one literal
 * `import("./wire")`, made at the first open of the implementation and kept for every later one, before the connection
 * is read; a connection its rules refuse still loads it once. Nothing else of the package imports the wire.
 *
 * A SESSION IS ONE OPEN: its options, its one client over one channel, the version GetVersion read, the run registry
 * `console.cancel` reaches by run id, its limiter (four calls in flight per session over the one table
 * `milvusProviderImpl` builds, sixteen per process and a queue of 64, since Studio's host builds the implementation once
 * per process), its one-load lock, and its lifetime, which `close` aborts: everything in flight, a Load waiting for the
 * lock and the Load's poll end with it.
 *
 * TIME IS THE CALL'S DEADLINE, in whole seconds, floored (`time.ts`): D for the open, a tree, Source or panel call, a
 * preview and a maintenance run is at most 10 s of it, shared by the call's reads; a console request's D and the
 * agent's read's are all of it, each RPC's own gRPC deadline its method class's capped by what is left of D; the
 * open's D is never more than the statement timeout it is handed, in milliseconds as handed (`openCapMs`). Every
 * budget's signal is the call's signal joined with the session's lifetime, so a close ends what the call waits on,
 * and the error facts every failure is worded with name D. A call with under a second left answers its timeout (the
 * agent's read, the time budget's refusal) before anything is queued or sent.
 *
 * EVERY CHANNEL DIALS THROUGH THE OPEN'S EGRESS SERVICE (`egress.ts`): an open without the service is refused by name
 * before any channel is opened, and a refusal of the service reaches the caller as the very object.
 *
 * A session opened to be sent statements under a read-only policy is the agent's: its open refuses a connection that
 * names no user and proves the user reads only, and its read-only execute proves it again before every request, with
 * no verdict kept. A session opened under any execution profile lists the connection's own database alone.
 */
import type {
  CallContext,
  ExecuteAnswer,
  ExecuteRequest,
  MaintenancePreview,
  MaintenancePreviewRequest,
  MaintenanceRunAnswer,
  MaintenanceRunRequest,
  MonitoringPanelAnswer,
  MonitoringPanelRequest,
  OpenAnswer,
  OpenContext,
  ProviderImpl,
  ReadOnlyExecute,
  TreeAnswer,
  TreeRequest,
} from "@libredb/provider-sdk/calls";
import { CallRefusalError, rowsSource, sparseRowsSource } from "@libredb/provider-sdk/calls";
import { type MilvusClient, MilvusError } from "./client";
import type {
  buildMilvusConnectionOptions,
  MilvusConnectionOptions,
  milvusErrorConnection,
} from "./connection-options";
import { type MilvusErrorConnection, toProviderError } from "./error-table";
import { ExecutionProfileError, QueryCancelledError, QueryError, RefusedBeforeSendError, toThrown } from "./errors";
import { executeMilvusConsole } from "./execute";
import type { createGrpcMilvusClient, MilvusWireTransport } from "./grpc-client";
import {
  createEngineTable,
  createRunRegistry,
  type EngineTable,
  LimiterFullError,
  type ProviderLimiter,
  providerLimiter,
  type RunRegistry,
} from "./limiter";
import {
  abortableSleep,
  type MilvusMaintenanceContext,
  MilvusLoadLock,
  type MilvusPreviewContext,
  previewMilvusMaintenance,
  runMilvusMaintenance,
} from "./maintenance";
import { milvusAgentFailure, milvusAgentResult, readMilvusMetadata } from "./metadata-read";
import { type MilvusAgentPlan, readMilvusAgentStatement } from "./metadata-request";
import { readMilvusHealth, readMilvusIndexStats, readMilvusOverview, readMilvusTableStats } from "./monitoring-reads";
import {
  countMilvusCollections,
  describeMilvusCollection,
  describeMilvusCollections,
  listMilvusCollectionNames,
  listMilvusCollections,
  listMilvusDatabases,
  type MilvusSurfaceContext,
  readMilvusCollectionSource,
  surfaceCall,
} from "./objects";
import type { MilvusAgentBudget } from "./read-only-budget";
import { milvusAgentUser, proveMilvusReadOnly } from "./read-only-proof";
import type { QueryResult } from "./results";
import { type CallBudget, callBudget, callTimeMs, stopError } from "./time";
import { type MilvusVersion, readMilvusVersion } from "./versions";

/** What the record reaches through `import("./wire")`: the connection reader, its error facts and the client. */
export interface MilvusWire {
  readonly buildMilvusConnectionOptions: typeof buildMilvusConnectionOptions;
  readonly milvusErrorConnection: typeof milvusErrorConnection;
  readonly createGrpcMilvusClient: typeof createGrpcMilvusClient;
}

/**
 * The seams the implementation is built over. Studio's host passes none: the wire is the literal `import("./wire")`,
 * its client dials the SDK's gRPC channel, the clock is `Date.now`, the clock Studio's deadlines are written on, and
 * the Load poll's pause is a timer. A test passes a recording transport, a wire of its own, a fixed clock or a pause
 * it ends, so every figure a sentence names is one it set.
 */
export interface MilvusSeams {
  readonly transport?: MilvusWireTransport;
  readonly loadWire?: () => Promise<MilvusWire>;
  readonly now?: () => number;
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

/** The in-flight bounds: four per session, sixteen per process, a queue of 64 whose wait counts inside D. */
const MILVUS_LIMITER_OPTIONS = Object.freeze({ perProvider: 4, perEngine: 16, queueDepth: 64 });

/** The most of the call's time every call outside a console request and the agent's read takes. */
const SURFACE_DEADLINE_MS = 10_000;

const NO_ESTIMATE = "Milvus composes no estimating plan for the agent";
/**
 * The refusal of an agent read whose call floors to no whole second (`callTimeMs`): no request is sent, and the answer
 * says so rather than that one ran out of time.
 */
const NO_WHOLE_SECOND =
  "The read was not sent: Studio gives a Milvus request a deadline in whole seconds, and the call had less than a second left. Allow it more time.";
const CLOSED = "The connection to Milvus was closed.";
/** The runtime words of a call that had no time left: nothing was queued or sent. */
const NO_TIME_LEFT = "it had no time left and sent nothing";

/** What one open holds. */
export interface MilvusSessionHandle {
  readonly options: MilvusConnectionOptions;
  readonly client: MilvusClient;
  /** The facts the error table words a failure with; each call replaces `timeoutMs` with its own D. */
  readonly errors: MilvusErrorConnection;
  /** GetVersion's answer at the open, which gates the features a server has. */
  readonly version: MilvusVersion;
  readonly limiter: ProviderLimiter;
  /** The runs `console.cancel` reaches by run id; a run without one is not registered. */
  readonly runs: RunRegistry;
  readonly lock: MilvusLoadLock;
  /** Aborted by `close`: it ends every call in flight, a wait for the load lock and the Load's poll. */
  readonly lifetime: AbortController;
  /** Opened under an execution profile: the tree lists the connection's own database alone. */
  readonly profiled: boolean;
  /** Opened to be sent statements under a read-only policy: the agent's session, whose user is proved. */
  readonly proves: boolean;
}

/** What the implementation's calls share: the seams it was built over, its one limiter table and its wire. */
interface Built {
  readonly transport?: MilvusWireTransport;
  readonly now: () => number;
  readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  readonly table: EngineTable;
  /** The wire, loaded by the first open and kept for every later one. */
  wire(): Promise<MilvusWire>;
}

/** The literal import of the driver's side, the one door to it (the package's seam guard holds it). */
const importWire = (): Promise<MilvusWire> => import("./wire");

/**
 * The time of one call: D is the call's time capped at `capMs`, and its signal is the call's joined with the session's
 * lifetime, so the session's close ends whatever the call waits on.
 */
function budgetOf(built: Built, ctx: CallContext, lifetime: AbortSignal, capMs: number): CallBudget {
  return callBudget({ deadline: ctx.deadline, signal: AbortSignal.any([ctx.signal, lifetime]) }, capMs, built.now);
}

/**
 * The open's cap on its reads: the surface deadline, never past the statement timeout the open is handed
 * (`ctx.statementTimeoutMs`, in milliseconds as handed), as the legacy connect took min(10 s, queryTimeout). Not the
 * agent read's `MilvusAgentBudget.statementTimeoutMs`, which is a later read's own budget.
 */
function openCapMs(ctx: OpenContext): number {
  return Math.min(SURFACE_DEADLINE_MS, ctx.statementTimeoutMs ?? SURFACE_DEADLINE_MS);
}

/**
 * A collection's address, `[database, collection]`: the object model states one container level with exact paths, and
 * Studio's host reads no object path of a describe or a Source request (`checkTreeRequest`, `checkSourceRequest`),
 * so the record refuses another shape, in the legacy sentence, before anything is sent.
 */
function collectionPath(path: readonly string[]): readonly [string, string] {
  const [database, collection] = path;
  if (path.length !== 2 || database === undefined || collection === undefined) {
    throw new QueryError(`A Milvus "collection" path is [database, name], received ${JSON.stringify(path)}`);
  }
  return [database, collection];
}

/** The timeout of a call with no time left, in the error table's words for `operation`; nothing was queued or sent. */
function noTimeLeft(errors: MilvusErrorConnection, secretForms: readonly string[], operation: string): Error {
  return toProviderError(new MilvusError("deadline-exceeded", NO_TIME_LEFT, { unsent: true }), {
    operation,
    write: false,
    connection: { ...errors, timeoutMs: 0 },
    secretForms,
  });
}

/**
 * The open: after the connection's rules, which refuse before any channel exists, the one client, then exactly
 * GetVersion, which authenticates and tells which features the server has, and for the agent's session the read-only
 * proof, both under one D, the call's time capped at `openCapMs`. A client that was built holds a channel, so an open
 * that fails after it closes it.
 */
async function open(built: Built, ctx: OpenContext): Promise<OpenAnswer<MilvusSessionHandle>> {
  let client: MilvusClient | undefined;
  const lifetime = new AbortController();
  try {
    const wire = await built.wire();
    const options = wire.buildMilvusConnectionOptions({
      connection: ctx.connection,
      ...(ctx.tls === undefined ? {} : { tls: ctx.tls }),
      ...(ctx.tunnelFarEnd === undefined ? {} : { tunnelFarEnd: ctx.tunnelFarEnd }),
      ...(ctx.seedId === undefined ? {} : { seedId: ctx.seedId }),
      refuseWrites: ctx.policy.refuseWrites,
      executionReadOnly: ctx.policy.readOnly,
      socketEgress: ctx.socketEgress,
    });
    const proves = ctx.policy.readOnly && ctx.policy.sendsStatements;
    // The agent's session proves a user, so a connection that names none is refused before any client.
    const agentUser = proves ? milvusAgentUser(options.auth) : undefined;
    const errors = wire.milvusErrorConnection(options, 0);
    const budget = budgetOf(built, ctx, lifetime.signal, openCapMs(ctx));
    if (budget.ms === 0) throw noTimeLeft(errors, options.secretForms, "connection");
    const context: MilvusSurfaceContext = {
      database: options.database,
      limiter: providerLimiter(built.table),
      budget,
      errors: { ...errors, timeoutMs: budget.ms },
      secretForms: options.secretForms,
    };
    client = await wire.createGrpcMilvusClient(options, built.transport, built.now).catch((error: unknown) => {
      throw toProviderError(error, {
        operation: "connection",
        write: false,
        connection: context.errors,
        secretForms: options.secretForms,
      });
    });
    const opened = client;
    const answer = await surfaceCall(context, "connection", { database: options.database }, (call) =>
      opened.getVersion(call),
    );
    if (agentUser !== undefined) {
      await surfaceCall(context, "connection", { database: options.database }, (call) =>
        proveMilvusReadOnly(opened, agentUser, call),
      );
    }
    const version = readMilvusVersion(answer);
    return {
      handle: {
        options,
        client,
        errors,
        version,
        limiter: context.limiter,
        runs: createRunRegistry(),
        lock: new MilvusLoadLock(),
        lifetime,
        profiled: ctx.policy.readOnly,
        proves,
      },
      ...(answer.version === undefined || answer.version === "" ? {} : { serverVersion: answer.version }),
      ...(options.principal === undefined ? {} : { engineUser: options.principal }),
    };
  } catch (error) {
    client?.close();
    throw toThrown(error);
  }
}

/** Ends everything in flight, a waiting Load and the Load's poll, then closes the one channel. */
async function close(session: MilvusSessionHandle): Promise<void> {
  // A reason that is no adapter error, so a call it stops before its send reads as never sent.
  session.lifetime.abort(new QueryCancelledError(CLOSED));
  session.client.close();
}

/** The surface a tree, Source, panel or maintenance call reads through, under at most 10 s of the call's time. */
function surface(
  built: Built,
  session: MilvusSessionHandle,
  ctx: CallContext,
  operation: string,
): MilvusSurfaceContext {
  const budget = budgetOf(built, ctx, session.lifetime.signal, SURFACE_DEADLINE_MS);
  if (budget.ms === 0) throw noTimeLeft(session.errors, session.options.secretForms, operation);
  return {
    database: session.options.database,
    limiter: session.limiter,
    budget,
    errors: { ...session.errors, timeoutMs: budget.ms },
    secretForms: session.options.secretForms,
  };
}

/** One surface call, leaving as the record throws. */
async function surfaceWork<T>(
  built: Built,
  session: MilvusSessionHandle,
  ctx: CallContext,
  operation: string,
  work: (context: MilvusSurfaceContext) => Promise<T>,
): Promise<T> {
  try {
    return await work(surface(built, session, ctx, operation));
  } catch (error) {
    throw toThrown(error);
  }
}

/**
 * One console result as the contract carries it: one positional result whose columns carry the type and the vector
 * shape the result states, its warnings and its time. A result the byte budget cut is `boundApplied`, as the legacy
 * bridge answered its `pagination.wasLimited`. A result that states sparse rows (one with a dynamic column) is a
 * `sparseRowsSource`, so a dynamic key a row lacks is left out of the row Studio answers rather than sent as null;
 * any other result is a `rowsSource`, whose cells are never absent, so an `undefined` there is refused as the defect
 * it is.
 */
function answerOf(result: QueryResult): ExecuteAnswer {
  const fields = result.fields;
  const types = result.columnTypes ?? {};
  const vectors = result.vectorColumns ?? {};
  const source = result.sparseRows === true ? sparseRowsSource : rowsSource;
  return {
    results: [
      source(
        fields.map((name) => ({
          name,
          ...(Object.hasOwn(types, name) ? { type: types[name] as string } : {}),
          ...(Object.hasOwn(vectors, name) ? { vector: vectors[name] } : {}),
        })),
        result.rows.map((row) => fields.map((field) => row[field])),
        result.rowCount,
      ),
    ],
    warnings: (result.warnings ?? []).map((warning) => ({ message: warning.message })),
    executionTimeMs: Math.round(result.executionTime),
    pageApplied: false,
    ...(result.pagination?.wasLimited === true ? { boundApplied: true as const } : {}),
  };
}

/**
 * The console's run of one request, registered under its run id, under all of the call's time. The manifest honours
 * no `params`, so Studio's host sends a request none (`checkExecuteRequest`), and a Milvus request has no placeholders
 * to bind them to.
 */
async function execute(
  built: Built,
  session: MilvusSessionHandle,
  request: ExecuteRequest,
  ctx: CallContext,
): Promise<ExecuteAnswer> {
  if (request.readOnly !== undefined) return readOnlyExecute(built, session, request.statement, request.readOnly, ctx);
  try {
    const budget = budgetOf(built, ctx, session.lifetime.signal, Number.POSITIVE_INFINITY);
    if (budget.ms === 0) throw noTimeLeft(session.errors, session.options.secretForms, "request");
    const result = await executeMilvusConsole(session.client, request.statement, request.runId, {
      database: session.options.database,
      version: session.version,
      limiter: session.limiter,
      runs: session.runs,
      budget,
      errors: { ...session.errors, timeoutMs: budget.ms },
      secretForms: session.options.secretForms,
      now: built.now,
    });
    return answerOf(result);
  } catch (error) {
    throw toThrown(error);
  }
}

/**
 * One agent request (the read-only execute): an estimating plan and a request the reader refuses are refused before
 * anything is sent; the reader reads it in the connection's database. Then, under one permit and the call's time in
 * whole seconds, the server is asked again to prove the user reads only, with no verdict kept from the open or the
 * request before, and the route's metadata is read. Its answer is the metadata-only projection, refused past the row
 * or byte budget rather than cut; a server refusal is worded without the server's words, a deadline is the time
 * budget's refusal, and a caller's stop or the session's close is a cancel.
 */
async function readOnlyExecute(
  built: Built,
  session: MilvusSessionHandle,
  statement: string,
  readOnly: ReadOnlyExecute,
  ctx: CallContext,
): Promise<ExecuteAnswer> {
  try {
    if (readOnly.mode !== undefined && readOnly.mode !== "execute") throw new RefusedBeforeSendError(NO_ESTIMATE);
    const reading = readMilvusAgentStatement(statement, session.options.database);
    if (!reading.ok) throw new RefusedBeforeSendError(reading.message);
    const budget: MilvusAgentBudget = {
      statementTimeoutMs: callTimeMs(ctx.deadline, built.now),
      maxResultRows: readOnly.budget.maxRows,
      maxResultBytes: readOnly.budget.maxBytes,
    };
    if (budget.statementTimeoutMs === 0) throw new RefusedBeforeSendError(NO_WHOLE_SECOND);
    return answerOf(await agentRead(built, session, reading.plan, budget, ctx));
  } catch (error) {
    throw toThrown(error);
  }
}

/** The agent's read of one admitted request under `budget`, its failures worded for agent mode. */
async function agentRead(
  built: Built,
  session: MilvusSessionHandle,
  plan: MilvusAgentPlan,
  budget: MilvusAgentBudget,
  ctx: CallContext,
): Promise<QueryResult> {
  const time = budgetOf(built, ctx, session.lifetime.signal, budget.statementTimeoutMs);
  const errors = { ...session.errors, timeoutMs: time.ms };
  const context = {
    operation: `${plan.op} request`,
    write: false,
    database: plan.db,
    connection: errors,
    secretForms: session.options.secretForms,
  };
  // The open proved this user, so it names one.
  const user = milvusAgentUser(session.options.auth);
  const started = built.now();
  try {
    // A full queue is refused unchanged; a wait that ends sent nothing, a timeout at the deadline and a cancel before.
    const ticket = await session.limiter.acquire(time.signal, () =>
      stopError(
        time,
        () => new MilvusError("deadline-exceeded", "it waited for a permit and sent nothing", { unsent: true }),
        () => new MilvusError("cancelled", "it waited for a permit and sent nothing", { unsent: true }),
      ),
    );
    try {
      const call = { db: session.options.database, signal: time.signal, deadline: time.end };
      await proveMilvusReadOnly(session.client, user, call);
      const rows = await readMilvusMetadata(session.client, plan, call);
      return milvusAgentResult(rows, budget, built.now() - started);
    } finally {
      ticket.release();
    }
  } catch (error) {
    if (error instanceof ExecutionProfileError || error instanceof LimiterFullError) throw error;
    // A stop that is not the deadline, the caller's or the session's close, is a cancel, never the time budget's.
    if (time.signal.aborted && !time.stoppedAtDeadline()) {
      throw toProviderError(new MilvusError("cancelled", "the call was stopped"), context);
    }
    throw milvusAgentFailure(error, budget) ?? toProviderError(error, context);
  }
}

/**
 * One tree request. The manifest's object model states one container level, the database, with exact paths, so
 * Studio's host sends a request whose container or path has that shape and a kind it declares (`checkTreeRequest`).
 * A session opened under an execution profile lists the connection's own database alone, with no call, since an agent
 * request reads that database and no other.
 */
async function tree(
  built: Built,
  session: MilvusSessionHandle,
  request: TreeRequest,
  ctx: CallContext,
): Promise<TreeAnswer> {
  const { client } = session;
  switch (request.action) {
    case "containers": {
      if (request.parent !== undefined && request.parent.length > 0) return { containers: [] };
      if (session.profiled) {
        const database = session.options.database;
        return { containers: [{ path: [database], name: database, level: 0, isSessionDefault: true }] };
      }
      return {
        containers: await surfaceWork(built, session, ctx, "database listing", (c) => listMilvusDatabases(client, c)),
      };
    }
    case "count":
      return {
        counts: await surfaceWork(built, session, ctx, "collection listing", (c) =>
          countMilvusCollections(client, c, request.container[0] as string),
        ),
      };
    case "list":
      return {
        objects: await surfaceWork(built, session, ctx, "collection listing", (c) =>
          listMilvusCollections(client, c, request.container[0] as string),
        ),
      };
    case "describe":
      return {
        detail: await surfaceWork(built, session, ctx, "collection description", (c) =>
          describeMilvusCollection(client, c, ...collectionPath(request.path)),
        ),
      };
    case "describeMany":
      // One listing, then the bulk describe: fields only, the caller's limit applied before any describe call.
      return surfaceWork(built, session, ctx, "collection description", async (c) => {
        const database = request.container[0] as string;
        const names = await listMilvusCollectionNames(client, c, database);
        return describeMilvusCollections(client, c, database, names, request.limit);
      });
  }
}

/** The overview, Tables and index panels, the three the manifest offers, of the connection's database by default. */
async function panel(
  built: Built,
  session: MilvusSessionHandle,
  request: MonitoringPanelRequest,
  ctx: CallContext,
): Promise<MonitoringPanelAnswer> {
  const { client, version } = session;
  switch (request.panel) {
    case "overview":
      return {
        overview: await surfaceWork(built, session, ctx, "overview", (c) =>
          readMilvusOverview(client, c, c.database, version),
        ),
      };
    case "tables":
      return {
        tables: await surfaceWork(built, session, ctx, "table statistics", (c) =>
          readMilvusTableStats(client, c, request.schema ?? c.database),
        ),
      };
    case "indexes":
      return {
        indexes: await surfaceWork(built, session, ctx, "index statistics", (c) =>
          readMilvusIndexStats(client, c, request.schema ?? c.database),
        ),
      };
    default:
      // Studio's host and the SDK's serve send only a panel the manifest offers (`checkMonitoringPanelRequest`), so
      // another one is a caller that skipped that check. It is refused as they refuse it, with the SDK's call refusal of
      // the panel rule, so the package and the SDK answer one request one way; it is no provider error kind.
      throw new CallRefusalError([{ rule: "request-panel-not-offered", pointer: "/panel" }]);
  }
}

/** The preview's context: the surface and where the connection's read-only mode was set. */
function previewContext(context: MilvusSurfaceContext, session: MilvusSessionHandle): MilvusPreviewContext {
  const { readOnly } = session.options;
  return { ...context, ...(readOnly === undefined ? {} : { readOnly }) };
}

/** Load or Release: the target is the collection and the container its database, the connection's own by default. */
function run(
  built: Built,
  session: MilvusSessionHandle,
  request: MaintenanceRunRequest,
  ctx: CallContext,
): Promise<MaintenanceRunAnswer> {
  return surfaceWork(built, session, ctx, "maintenance", (c) => {
    const context: MilvusMaintenanceContext = {
      ...previewContext(c, session),
      lock: session.lock,
      lifetime: session.lifetime.signal,
      now: built.now,
      sleep: built.sleep,
    };
    return runMilvusMaintenance(session.client, context, request.operation, request.target, request.container);
  });
}

/** What a Load or a Release will do, read calls only; refused, as the run is, on a read-only connection. */
function preview(
  built: Built,
  session: MilvusSessionHandle,
  request: MaintenancePreviewRequest,
  ctx: CallContext,
): Promise<MaintenancePreview> {
  return surfaceWork(built, session, ctx, "maintenance preview", (c) =>
    previewMilvusMaintenance(session.client, previewContext(c, session), request.operation, request.path),
  );
}

/**
 * The implementation over `seams`, the literal import of the wire, the SDK's gRPC channel and the system clock unless
 * a test hands others. Studio's host calls this once, through the package's entry, so its limiter table is one per
 * process.
 */
export function milvusProviderImpl(seams: MilvusSeams = {}): ProviderImpl<MilvusSessionHandle> {
  const loadWire = seams.loadWire ?? importWire;
  let wire: Promise<MilvusWire> | undefined;
  const built: Built = {
    ...(seams.transport === undefined ? {} : { transport: seams.transport }),
    now: seams.now ?? Date.now,
    sleep: seams.sleep ?? abortableSleep,
    table: createEngineTable(MILVUS_LIMITER_OPTIONS),
    wire: () => {
      wire ??= loadWire();
      return wire;
    },
  };
  return {
    open: (ctx) => open(built, ctx),
    close: (session) => close(session),
    // CheckHealth, which Test Connection reads after a good open.
    health: (session, ctx) =>
      surfaceWork(built, session, ctx, "health check", (c) => readMilvusHealth(session.client, c)),
    console: {
      execute: (session, request, ctx) => execute(built, session, request, ctx),
      cancel: async (session, request) => ({ cancelled: session.runs.cancel(request.runId) }),
    },
    objects: {
      tree: (session, request, ctx) => tree(built, session, request, ctx),
      source: (session, request, ctx) =>
        surfaceWork(built, session, ctx, "Source read", (c) =>
          readMilvusCollectionSource(session.client, c, ...collectionPath(request.path)),
        ),
    },
    maintenance: {
      run: (session, request, ctx) => run(built, session, request, ctx),
      preview: (session, request, ctx) => preview(built, session, request, ctx),
    },
    monitoring: { panel: (session, request, ctx) => panel(built, session, request, ctx) },
  };
}
