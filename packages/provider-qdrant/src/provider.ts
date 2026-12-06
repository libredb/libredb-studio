/**
 * Qdrant's provider implementation (vector-family spec 6): read-only REST access to a Qdrant server, its collections
 * in the tree with their vectors, payload indexes and sampled payload keys, a closed console of 17 read routes, the
 * overview, Tables and index panels, and the agent's metadata-only read by a key proven to hold only reads.
 *
 * COMPOSITION AND DELEGATION ONLY (spec 3.13). The wire is `rest-client.ts`, the connection rules
 * `connection-options.ts`, the version `versions.ts`, the error table `error-table.ts` and the classes `errors.ts`, a
 * console request's run `execute.ts`, the tree and the Source `objects.ts`, `schema.ts`, `sample.ts` and `source.ts`,
 * the panels `monitoring-reads.ts` and `monitoring.ts`, the bounds and runs `limiter.ts`, the time and stop words
 * `time.ts`, and the agent's rules `metadata-request.ts` and `metadata-read.ts`. What stays here is which reader each
 * call makes, on which session, under which permit, deadline and error context.
 *
 * READ ONLY WHATEVER A POLICY SAYS: every route of the closed route table is a read (`routes.ts`, the editor write
 * path's proof in the manifest), and the REST client sends no other request but the read-only proof's two no-op
 * writes, which it alone writes.
 *
 * A SESSION IS ONE OPEN: its options, its client over one transport, the version the open read, the run registry
 * `console.cancel` reaches by run id, and its limiter: four calls in flight per session over the one table
 * `qdrantProviderImpl` builds, sixteen per process and a queue of 64, since Studio's host builds the implementation once
 * per process. A surface call takes one permit per read it has in flight; a console request one for all its reads.
 *
 * EVERY SOCKET GOES THROUGH THE OPEN'S EGRESS SERVICE: the session's one transport resolves its host through the
 * lookup the open's service answered (`egress.ts`), and an open without the service is refused by name before any
 * transport is built. A refusal of the service reaches the caller as the very object.
 *
 * TIME IS THE CALL'S DEADLINE, in whole seconds, floored (`time.ts`): the open, a surface call and a metadata route take
 * at most 10 s of it, a point read or query at most 30 s, and the agent's read all of it; the open never more than the
 * statement timeout it is handed, in milliseconds as handed (`openCapMs`). A call with under a second left answers its
 * timeout before anything is queued or sent. A stop at the deadline answers the timeout naming it, a
 * caller's stop before it a cancel, and a permit wait stopped either way the same words.
 *
 * A session opened to be sent statements under a read-only policy is the agent's: its open refuses a connection with no
 * key and proves the key reads only, and its read-only execute proves it again before every request, with no verdict
 * kept. The server's words, scrubbed of every form of the secret, reach the tree, the panels and the console in every
 * mode, as the legacy provider passed them; only the agent's read words its failures without them.
 */
import type {
  CallContext,
  ExecuteAnswer,
  ExecuteRequest,
  MonitoringPanelAnswer,
  MonitoringPanelRequest,
  OpenAnswer,
  OpenContext,
  ProviderImpl,
  ReadOnlyExecute,
  TreeAnswer,
  TreeRequest,
  Warning,
} from "@libredb/provider-sdk/calls";
import { CallRefusalError, rowsSource } from "@libredb/provider-sdk/calls";
import type {
  QdrantAnswer,
  QdrantClient,
  QdrantOp,
  QdrantProbe,
  QdrantRequest,
  QdrantRouteTemplate,
  QdrantRouteTemplates,
  QdrantSend,
} from "./client";
import { buildQdrantConnectionOptions, QDRANT_MAX_IN_FLIGHT, type QdrantConnectionOptions } from "./connection-options";
import { answerFailure, expectOk, type QdrantErrorContext, toProviderError } from "./error-table";
import { ExecutionProfileError, QueryCancelledError, RefusedBeforeSendError, TimeoutError, toThrown } from "./errors";
import { executeQdrant, type QdrantFailure as ExecuteFailure } from "./execute";
import {
  createEngineTable,
  createRunRegistry,
  type EngineTable,
  type ProviderLimiter,
  providerLimiter,
  type RunRegistry,
} from "./limiter";
import {
  keylessAgentRefusal,
  proveQdrantReadOnly,
  type QdrantProofWire,
  qdrantAgentFailure,
  shapeQdrantAgentAnswer,
} from "./metadata-read";
import { readQdrantAgentStatement } from "./metadata-request";
import { readQdrantHealth, readQdrantIndexStats, readQdrantOverview, readQdrantTableStats } from "./monitoring-reads";
import {
  countQdrantObjects,
  describeQdrantObject,
  describeQdrantObjects,
  listQdrantObjects,
  QDRANT_SURFACE_TIMEOUT_MS,
  type QdrantSurfaceContext,
  readQdrantConsoleFacts,
  readQdrantObjectSource,
} from "./objects";
import type { QdrantAgentBudget } from "./read-only-budget";
import { createRestQdrantClient, type QdrantTransportFactory } from "./rest-client";
import type { QueryResult } from "./results";
import { QDRANT_CONSOLE, QDRANT_ROUTES } from "./routes";
import { type CallBudget, callBudget, callTimeMs, stopError } from "./time";
import { QdrantTransportFailure } from "./transport-failures";
import { type QdrantVersion, readQdrantVersion, versionGateRefusal } from "./versions";

/**
 * The seams the implementation is built over. Studio's host passes none, so the REST client builds the SDK's text
 * transport, its own default (no other module names the transport factory: rest-client.test.ts holds it), and the
 * clock is `Date.now`, the clock Studio's deadlines are written on. A test passes a recording transport and a fixed
 * clock, so every figure a sentence names is one it set.
 */
export interface QdrantSeams {
  readonly createTransport?: QdrantTransportFactory;
  readonly now?: () => number;
}

/** The in-flight bounds of spec 6.6: four per session, the transport's sockets, sixteen per process, a queue of 64. */
export const QDRANT_LIMITER_OPTIONS = Object.freeze({
  perProvider: QDRANT_MAX_IN_FLIGHT,
  perEngine: 16,
  queueDepth: 64,
});

/**
 * The route table as the client takes it: each route's method, its path under the dialect's `/` prefix, and its query
 * keys, so the client builds exactly the paths the console parses.
 */
function routeTemplates(): QdrantRouteTemplates {
  const templates: Partial<Record<QdrantOp, QdrantRouteTemplate>> = {};
  for (const route of QDRANT_ROUTES) {
    templates[route.op] = {
      method: route.method as QdrantRouteTemplate["method"],
      path: `${QDRANT_CONSOLE.pathPrefix}${route.template}`,
      query: Object.keys(route.query),
    };
  }
  return templates as QdrantRouteTemplates;
}

export const QDRANT_ROUTE_TEMPLATES: QdrantRouteTemplates = routeTemplates();

/** What one open holds. */
export interface QdrantSessionHandle {
  readonly options: QdrantConnectionOptions;
  readonly client: QdrantClient;
  /** The version `GET /` reported at the open. */
  readonly version: QdrantVersion;
  readonly limiter: ProviderLimiter;
  /** The runs `console.cancel` reaches by run id; a run without one is not registered. */
  readonly runs: RunRegistry;
  /** Opened to be sent statements under a read-only policy: the agent's session, whose key is proved. */
  readonly proves: boolean;
}

/** What the implementation's calls share: the seams it was built over, its one limiter table and its clock. */
interface Built {
  readonly createTransport?: QdrantTransportFactory;
  readonly now: () => number;
  readonly table: EngineTable;
}

const NO_ESTIMATE = "Qdrant composes no estimating plan for the agent";
/**
 * The refusal of an agent read whose call has under a second left: a request's deadline is whole seconds
 * (src/time.ts), so no request is sent, and the answer says so rather than that one ran out of time.
 */
const NO_WHOLE_SECOND =
  "The read was not sent: Qdrant takes a request's deadline in whole seconds, and the call had less than a second left. Allow it more time.";
const CANCELLED = "The request to Qdrant was cancelled.";

/** The timeout of a request that had `ms` of time, in the error table's words for its deadline. */
function deadlineSentence(ms: number): TimeoutError {
  return new TimeoutError(`The request to Qdrant did not finish within ${ms} ms, so Studio stopped waiting.`);
}

/** The error a stop of a surface or proof request's signal answers: the deadline's timeout, or the caller's cancel. */
function surfaceStop(budget: CallBudget): () => Error {
  return () =>
    stopError(
      budget,
      () => deadlineSentence(budget.ms),
      () => new QueryCancelledError(CANCELLED),
    );
}

/** What the error table needs to word a failure of one request. */
function errorContext(
  built: Built,
  options: QdrantConnectionOptions,
  phase: QdrantErrorContext["phase"],
  op: QdrantOp,
  budget: Pick<CallBudget, "ms" | "stoppedAtDeadline">,
): QdrantErrorContext {
  return {
    phase,
    op,
    endpoint: options.endpoint,
    responseCapBytes: options.responseCapBytes,
    timeoutMs: budget.ms,
    stoppedAtDeadline: () => budget.stoppedAtDeadline(),
    secretForms: options.secretForms,
    now: () => new Date(built.now()),
  };
}

/** What one surface request is sent through: the client, the session's limiter, and the failure's wording. */
interface SendSite {
  readonly built: Built;
  readonly client: QdrantClient;
  readonly options: QdrantConnectionOptions;
  readonly limiter: ProviderLimiter;
  readonly phase: QdrantErrorContext["phase"];
  readonly budget: CallBudget;
}

/**
 * One read under its own limiter permit, released when the read settles; a failed request or a non-2xx answer raised
 * in the error table's words, with the phase that words a 403 (spec 6.2, 6.10).
 */
function sendFor(site: SendSite): QdrantSend<QdrantOp> {
  return async (request: QdrantRequest, signal: AbortSignal) => {
    const context = errorContext(site.built, site.options, site.phase, request.op, site.budget);
    let answer: QdrantAnswer;
    try {
      const ticket = await site.limiter.acquire(signal, surfaceStop(site.budget));
      try {
        answer = await site.client.send(request, signal);
      } finally {
        ticket.release();
      }
    } catch (error) {
      throw toProviderError(error, context);
    }
    return expectOk(answer, context);
  };
}

/**
 * One proof request under its own limiter permit, answered whatever its status. A request stopped while waiting or in
 * flight answers its timeout at the deadline and a cancel before it, as a console request's does in `execute.ts`;
 * a deadline that fired before the socket connected is the transport's unreachable failure, and any other failure is
 * worded by the error table.
 */
function answeredFor(
  site: SendSite,
  op: QdrantOp,
  signal: AbortSignal,
  sent: () => Promise<QdrantAnswer>,
): Promise<QdrantAnswer> {
  return (async () => {
    try {
      const ticket = await site.limiter.acquire(signal, surfaceStop(site.budget));
      try {
        return await sent();
      } finally {
        ticket.release();
      }
    } catch (error) {
      const unreachable = error instanceof QdrantTransportFailure && error.failureKind === "unreachable";
      if (signal.aborted && !unreachable) {
        throw site.budget.stoppedAtDeadline()
          ? new TimeoutError("The read-only proof did not finish within its deadline.")
          : new QueryCancelledError(CANCELLED);
      }
      throw toProviderError(error, errorContext(site.built, site.options, site.phase, op, site.budget));
    }
  })();
}

/**
 * What the read-only proof reads and sends: the connection's key, whose JWT claims it reads, then its two probes and
 * the collection list, each under a permit of its own. A probe's failure is worded as the alias route's, the console
 * route nearest to what it writes.
 */
function proofWire(site: SendSite): QdrantProofWire {
  return {
    // Read only on the agent's session, whose open refused a connection with no key.
    key: site.options.headers["api-key"] as string,
    probe: (probe: QdrantProbe, signal: AbortSignal) =>
      answeredFor(site, "get_collections_aliases", signal, () => site.client.probe(probe, signal)),
    listCollections: (signal: AbortSignal) =>
      answeredFor(site, "get_collections", signal, () =>
        site.client.send({ op: "get_collections", params: {}, query: {} }, signal),
      ),
  };
}

/**
 * The open's cap on its requests' time: the surface's 10 s, never past the statement timeout the open is handed
 * (`ctx.statementTimeoutMs`, in milliseconds as handed), as the legacy connect took min(10 s, queryTimeout). Not the
 * agent read's `QdrantAgentBudget.statementTimeoutMs`, which is a later read's own budget.
 */
function openCapMs(ctx: OpenContext): number {
  return Math.min(QDRANT_SURFACE_TIMEOUT_MS, ctx.statementTimeoutMs ?? QDRANT_SURFACE_TIMEOUT_MS);
}

/**
 * The open (spec 6.2): after the connection's rules, exactly two requests: `GET /` for the version the gates read,
 * which proves reachability only, then `GET /collections`, the authenticated read every credential may make. A 2xx
 * body of the second is dropped; nothing is retried, and a client that was built is closed on a failure.
 *
 * A session that will be sent statements under a read-only policy is refused with no key before any transport is
 * built, and after those two reads the server is asked to refuse an empty alias update and an empty point delete on
 * every collection the key lists (`metadata-read.ts`). Every request of the open runs under one deadline D, the call's
 * time capped at `openCapMs`, and a failure at that deadline names D.
 */
async function open(built: Built, ctx: OpenContext): Promise<OpenAnswer<QdrantSessionHandle>> {
  const proves = ctx.policy.readOnly && ctx.policy.sendsStatements;
  let client: QdrantClient | undefined;
  try {
    const options = buildQdrantConnectionOptions({
      connection: ctx.connection,
      ...(ctx.tls === undefined ? {} : { tls: ctx.tls }),
      ...(ctx.tunnelFarEnd === undefined ? {} : { tunnelFarEnd: ctx.tunnelFarEnd }),
      ...(ctx.seedId === undefined ? {} : { seedId: ctx.seedId }),
      refuseWrites: ctx.policy.refuseWrites,
    });
    if (proves && !Object.hasOwn(options.headers, "api-key")) throw keylessAgentRefusal();
    const budget = callBudget(ctx, openCapMs(ctx), built.now);
    if (budget.ms === 0) throw deadlineSentence(budget.ms);
    client = createRestQdrantClient(options, QDRANT_ROUTE_TEMPLATES, ctx.socketEgress, built.createTransport);
    const limiter = providerLimiter(built.table);
    const site: SendSite = { built, client, options, limiter, phase: "connect", budget };
    const send = sendFor(site);
    const root = await send({ op: "root", params: {}, query: {} }, budget.signal);
    await send({ op: "get_collections", params: {}, query: {} }, budget.signal);
    if (proves) await proveQdrantReadOnly(proofWire(site), budget.signal);
    return {
      handle: { options, client, version: readQdrantVersion(root.text), limiter, runs: createRunRegistry(), proves },
    };
  } catch (error) {
    client?.close();
    throw toThrown(error);
  }
}

/** The surface a tree, Source or panel call reads through: its own permit per read, under the surface's deadline. */
function surface(built: Built, session: QdrantSessionHandle, ctx: CallContext): QdrantSurfaceContext<QdrantOp> {
  const budget = callBudget(ctx, QDRANT_SURFACE_TIMEOUT_MS, built.now);
  if (budget.ms === 0) throw deadlineSentence(budget.ms);
  return {
    send: sendFor({
      built,
      client: session.client,
      options: session.options,
      limiter: session.limiter,
      phase: "request",
      budget,
    }),
    signal: budget.signal,
    sliceSupported: versionGateRefusal("slice", session.version) === undefined,
    scoped: session.options.secretForms.length > 0,
  };
}

/** One surface call, leaving as the record throws. */
async function surfaceCall<T>(
  built: Built,
  session: QdrantSessionHandle,
  ctx: CallContext,
  work: (context: QdrantSurfaceContext<QdrantOp>) => Promise<T>,
): Promise<T> {
  try {
    return await work(surface(built, session, ctx));
  } catch (error) {
    throw toThrown(error);
  }
}

/** One warning as the contract carries it: its message, and its code and severity where it states them. */
function contractWarning({ message, code, severity }: Warning): Warning {
  return { message, ...(code === undefined ? {} : { code }), ...(severity === undefined ? {} : { severity }) };
}

/**
 * One console result as the contract carries it: one positional result whose columns carry the type and the vector
 * shape the result states, its warnings with their codes and severities, and its time. A result the byte budget cut
 * is `boundApplied`, as the legacy bridge answered its `pagination.wasLimited`.
 */
function answerOf(result: QueryResult): ExecuteAnswer {
  const fields = result.fields;
  const types = result.columnTypes ?? {};
  const vectors = result.vectorColumns ?? {};
  return {
    results: [
      rowsSource(
        fields.map((name) => ({
          name,
          ...(Object.hasOwn(types, name) ? { type: types[name] as string } : {}),
          ...(Object.hasOwn(vectors, name) ? { vector: vectors[name] } : {}),
        })),
        result.rows.map((row) => fields.map((field) => row[field])),
        result.rowCount,
      ),
    ],
    warnings: (result.warnings ?? []).map(contractWarning),
    executionTimeMs: Math.round(result.executionTime),
    pageApplied: false,
    ...(result.pagination?.wasLimited === true ? { boundApplied: true as const } : {}),
  };
}

/**
 * The console's run of one request, registered under its run id, with a deadline of the route's and the call's in
 * whole seconds. The manifest honours no `params`, so Studio's host sends a request none (`checkExecuteRequest`), and a
 * Qdrant request has no placeholders to bind them to.
 */
async function execute(
  built: Built,
  session: QdrantSessionHandle,
  request: ExecuteRequest,
  ctx: CallContext,
): Promise<ExecuteAnswer> {
  if (request.readOnly !== undefined) return readOnlyExecute(built, session, request.statement, request.readOnly, ctx);
  try {
    const timeMs = callTimeMs(ctx.deadline, built.now);
    if (timeMs === 0) throw new TimeoutError("The request did not finish within its 0 s deadline.");
    const { client, options } = session;
    // The request's deadline, which execute.ts asks for once it knows the route and before it sends anything, so every
    // failure it hands back is worded against it.
    let budget: CallBudget | undefined;
    const requestBudget = (): CallBudget => {
      if (budget === undefined) throw new Error("execute.ts handed back a failure before it asked for the deadline");
      return budget;
    };
    const result = await executeQdrant(request.statement, request.runId, {
      send: (sent, signal) => client.send(sent, signal),
      limiter: session.limiter,
      runs: session.runs,
      version: session.version.reported,
      factsOf: readQdrantConsoleFacts,
      fail: (failure: ExecuteFailure) => {
        const context = errorContext(built, options, "request", failure.op, requestBudget());
        if (failure.kind === "answer") return toProviderError(answerFailure(failure.answer), context);
        return toProviderError(
          failure.error,
          failure.body === undefined ? context : { ...context, requestBody: failure.body },
        );
      },
      queryTimeoutMs: timeMs,
      now: built.now,
      deadline: (ms) => {
        budget = callBudget(ctx, ms, built.now);
        return budget;
      },
    });
    return answerOf(result);
  } catch (error) {
    throw toThrown(error);
  }
}

/**
 * One agent request (the read-only execute): an estimating plan and a request the reader refuses are refused before
 * anything is sent. Then, under the call's time in whole seconds, the server is asked again to refuse the proof's
 * no-op writes, with no verdict kept from the open or the request before, and the request runs as the console runs it.
 * Its answer is the metadata-only projection of its route, refused past the row or byte budget rather than cut, and a
 * server refusal is worded without the server's words. A caller's stop is a cancel, never the time budget's refusal.
 */
async function readOnlyExecute(
  built: Built,
  session: QdrantSessionHandle,
  statement: string,
  readOnly: ReadOnlyExecute,
  ctx: CallContext,
): Promise<ExecuteAnswer> {
  try {
    if (readOnly.mode !== undefined && readOnly.mode !== "execute") throw new RefusedBeforeSendError(NO_ESTIMATE);
    const reading = readQdrantAgentStatement(statement);
    if (!reading.ok) throw new RefusedBeforeSendError(reading.message);
    const budget: QdrantAgentBudget = {
      statementTimeoutMs: callTimeMs(ctx.deadline, built.now),
      maxResultRows: readOnly.budget.maxRows,
      maxResultBytes: readOnly.budget.maxBytes,
    };
    if (budget.statementTimeoutMs === 0) throw new RefusedBeforeSendError(NO_WHOLE_SECOND);
    return answerOf(await agentRead(built, session, statement, reading.plan.route.op, budget, ctx));
  } catch (error) {
    throw toThrown(error);
  }
}

/** The agent's read of one admitted request under `budget`, its failures worded for agent mode. */
async function agentRead(
  built: Built,
  session: QdrantSessionHandle,
  statement: string,
  op: QdrantOp,
  budget: QdrantAgentBudget,
  ctx: CallContext,
): Promise<QueryResult> {
  const { client, options } = session;
  const time = callBudget(ctx, budget.statementTimeoutMs, built.now);
  const site: SendSite = { built, client, options, limiter: session.limiter, phase: "request", budget: time };
  try {
    await proveQdrantReadOnly(proofWire(site), time.signal);
    return await executeQdrant(statement, undefined, {
      send: (request, read) => client.send(request, read),
      limiter: session.limiter,
      runs: session.runs,
      version: session.version.reported,
      factsOf: readQdrantConsoleFacts,
      // Worded in qdrantAgentFailure below, never by the server's own text.
      fail: (failure: ExecuteFailure) =>
        (failure.kind === "answer" ? answerFailure(failure.answer) : failure.error) as Error,
      queryTimeoutMs: budget.statementTimeoutMs,
      now: built.now,
      deadline: () => time,
      answered: (answer) => shapeQdrantAgentAnswer(answer, budget),
    });
  } catch (error) {
    if (error instanceof ExecutionProfileError) throw error;
    throw (
      qdrantAgentFailure(error, budget) ?? toProviderError(error, errorContext(built, options, "request", op, time))
    );
  }
}

/**
 * One tree request. The manifest's object model states no container level, so Studio's host sends no container and
 * refuses a request that names one before the record is called (`checkTreeRequest`); every action reads at the root.
 */
function tree(built: Built, session: QdrantSessionHandle, request: TreeRequest, ctx: CallContext): Promise<TreeAnswer> {
  switch (request.action) {
    case "containers":
      return Promise.resolve({ containers: [] });
    case "count":
      return surfaceCall(built, session, ctx, async (context) => ({ counts: await countQdrantObjects(context) }));
    case "list":
      return surfaceCall(built, session, ctx, async (context) => ({
        objects: await listQdrantObjects(context, request.kind),
      }));
    case "describe":
      return surfaceCall(built, session, ctx, async (context) => ({
        detail: await describeQdrantObject(context, request.path, request.kind),
      }));
    case "describeMany":
      return surfaceCall(built, session, ctx, (context) => describeQdrantObjects(context, request.kind, request.limit));
  }
}

/** The overview, Tables and index panels, the three the manifest offers. */
async function panel(
  built: Built,
  session: QdrantSessionHandle,
  request: MonitoringPanelRequest,
  ctx: CallContext,
): Promise<MonitoringPanelAnswer> {
  switch (request.panel) {
    case "overview":
      return { overview: await surfaceCall(built, session, ctx, readQdrantOverview) };
    case "tables":
      return { tables: await surfaceCall(built, session, ctx, readQdrantTableStats) };
    case "indexes":
      return { indexes: await surfaceCall(built, session, ctx, readQdrantIndexStats) };
    default:
      // Studio's host and the SDK's serve send only a panel the manifest offers (`checkMonitoringPanelRequest`), so
      // another one is a caller that skipped that check. It is refused as they refuse it, with the SDK's call refusal of
      // the panel rule, so the package and the SDK answer one request one way; it is no provider error kind.
      throw new CallRefusalError([{ rule: "request-panel-not-offered", pointer: "/panel" }]);
  }
}

/**
 * The implementation over `seams`, the SDK's text transport and the system clock unless a test hands others. Studio's
 * host calls this once, through the package's entry, so its limiter table is one per process.
 */
export function qdrantProviderImpl(seams: QdrantSeams = {}): ProviderImpl<QdrantSessionHandle> {
  const built: Built = {
    ...(seams.createTransport === undefined ? {} : { createTransport: seams.createTransport }),
    now: seams.now ?? Date.now,
    table: createEngineTable(QDRANT_LIMITER_OPTIONS),
  };
  return {
    open: (ctx) => open(built, ctx),
    close: async (session) => session.client.close(),
    // `GET /`: reachability only, never evidence of the credential.
    health: (session, ctx) => surfaceCall(built, session, ctx, readQdrantHealth),
    console: {
      execute: (session, request, ctx) => execute(built, session, request, ctx),
      cancel: async (session, request) => ({ cancelled: session.runs.cancel(request.runId) }),
    },
    objects: {
      tree: (session, request, ctx) => tree(built, session, request, ctx),
      source: (session, request, ctx) =>
        surfaceCall(built, session, ctx, (context) => readQdrantObjectSource(context, request.path, request.kind)),
    },
    monitoring: { panel: (session, request, ctx) => panel(built, session, request, ctx) },
  };
}
