/**
 * Weaviate's provider implementation (#1566): read-only REST access to a Weaviate server, its collections in the tree
 * with their properties and vectors, a closed console of 17 read routes whose searches run over REST or GraphQL as the
 * server's version decides, the overview, Tables and index panels, and the agent's metadata-only read by a key proven
 * to hold only reads.
 *
 * COMPOSITION AND DELEGATION ONLY. The wire is `rest-client.ts`, the connection rules `connection-options.ts`, the
 * version and the path table `versions.ts`, the error table `error-table.ts` and the classes `errors.ts`, a console
 * request's run `execute.ts`, the tree and the Source `objects.ts`, `schema.ts` and `source.ts`, the panels
 * `monitoring-reads.ts` and `monitoring.ts`, the bounds and runs `limiter.ts`, and the agent's rules
 * `metadata-request.ts` and `metadata-read.ts`. What stays here is which reader each call makes, on which session,
 * under which permit, deadline and error context.
 *
 * READ ONLY WHATEVER A POLICY SAYS: every route of the closed route table is a read (`routes.ts`, the editor write
 * path's proof in the manifest), and the REST client sends no other.
 *
 * A SESSION IS ONE OPEN: its options, its client over one transport, the version the open read, the path memory of
 * its searches, the run registry `console.cancel` reaches by run id, and its limiter: four calls in flight per session
 * over the one table `weaviateProviderImpl` builds, sixteen per process and a queue of 64, since Studio's host builds
 * the implementation once per process.
 *
 * EVERY SOCKET GOES THROUGH THE OPEN'S EGRESS SERVICE: the session's one transport resolves its host through the
 * lookup the open's service answered (`egress.ts`), and an open without the service is refused by name before any
 * transport is built. A refusal of the service reaches the caller as the very object.
 *
 * TIME IS THE CALL'S DEADLINE, in whole seconds: the open, a surface call and a metadata route take at most 10 s of it,
 * a read or a search at most 30 s, and the agent's read all of it; the open never more than the statement timeout it is
 * handed, in milliseconds as handed (`openTimeMs`). A call with under half a second left answers its timeout before
 * anything is sent. Each call's own signal still ends it at its exact deadline.
 *
 * A session opened under a read-only policy withholds the server's words from every failure, which name the key's
 * user, and reads no stored object to describe a collection. One opened to be sent statements under it is the agent's:
 * its open refuses a connection with no key and proves the key a viewer, and its read-only execute proves it again
 * before every request (D11 of the move's plan).
 */
import {
  type CallContext,
  type ExecuteAnswer,
  type ExecuteRequest,
  type MonitoringPanelAnswer,
  type MonitoringPanelRequest,
  type OpenAnswer,
  type OpenContext,
  type ProviderImpl,
  type ReadOnlyExecute,
  rowsSource,
  type TreeAnswer,
  type TreeRequest,
} from "@libredb/provider-sdk/calls";
import type { WeaviateAnswer, WeaviateClient, WeaviateRequest, WeaviateSend } from "./client";
import { buildWeaviateConnectionOptions, type WeaviateConnectionOptions } from "./connection-options";
import { answerFailure, expectOk, graphqlFailure, toProviderError, type WeaviateErrorContext } from "./error-table";
import { ExecutionProfileError, QueryError, RefusedBeforeSendError, TimeoutError, toThrown } from "./errors";
import { executeWeaviate, type WeaviateFailure, type WeaviatePathState } from "./execute";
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
  proveWeaviateViewer,
  shapeWeaviateAgentAnswer,
  WEAVIATE_AGENT_ALIAS_GRAPHQL,
  WEAVIATE_AGENT_UNREADABLE,
  weaviateAgentFailure,
  weaviateListedCollection,
} from "./metadata-read";
import { readWeaviateAgentStatement } from "./metadata-request";
import {
  readWeaviateHealth,
  readWeaviateIndexStats,
  readWeaviateOverview,
  readWeaviateTableStats,
} from "./monitoring-reads";
import {
  countWeaviateObjects,
  describeWeaviateObject,
  describeWeaviateObjects,
  listWeaviateObjects,
  readWeaviateObjectSource,
  WEAVIATE_SURFACE_TIMEOUT_MS,
  type WeaviateSurfaceContext,
} from "./objects";
import type { WeaviateOp } from "./ops";
import type { WeaviateAgentBudget } from "./read-only-budget";
import { createRestWeaviateClient, type WeaviateTransportFactory } from "./rest-client";
import type { WeaviatePlan } from "./request";
import type { QueryResult } from "./results";
import { WEAVIATE_BOUNDS, WEAVIATE_CLIENT_ROUTES } from "./routes";
import {
  readWeaviateVersion,
  type WeaviatePath,
  type WeaviatePathKind,
  type WeaviateVersion,
  WEAVIATE_FLOOR,
  serverHas,
} from "./versions";

/**
 * The seams the implementation is built over. Studio's host passes none, so the REST client builds the SDK's text
 * transport, its own default: no other module names the transport factory (rest-client.test.ts holds it).
 */
export interface WeaviateSeams {
  readonly createTransport?: WeaviateTransportFactory;
}

/** The in-flight bounds: four per session, the transport's sockets, sixteen per process, a queue of 64. */
export const WEAVIATE_LIMITER_OPTIONS = Object.freeze({ perProvider: 4, perEngine: 16, queueDepth: 64 });

/** What one open holds. */
export interface WeaviateSessionHandle {
  readonly options: WeaviateConnectionOptions;
  readonly client: WeaviateClient;
  /** The version `GET /v1/meta` reported at the open. */
  readonly version: WeaviateVersion;
  /** Which path answered each kind of search; never stored with the connection. */
  readonly paths: WeaviatePathState;
  readonly limiter: ProviderLimiter;
  /** The runs `console.cancel` reaches by run id; a run without one is not registered. */
  readonly runs: RunRegistry;
  /** Opened under a read-only policy: no failure carries the server's words, and no stored object is read. */
  readonly withholdsServerWords: boolean;
}

/** The id of the caution an open answers for a server older than the supported floor (the manifest's `cautions`). */
const BELOW_FLOOR_CAUTION = "below-floor";

const NO_ESTIMATE = "Weaviate composes no estimating plan for the agent";
/**
 * The refusal of an agent read whose call rounds to no whole second (`callTimeMs`): no request is sent, and the answer
 * says so rather than that one ran out of time.
 */
const NO_WHOLE_SECOND =
  "The read was not sent: Weaviate takes a request's deadline in whole seconds, and the call had less than half a second left. Allow it more time.";

/**
 * The time a call has left, in whole seconds as a legacy query timeout was, so a sentence that names it names a whole
 * number of seconds; never below 0. The call's own signal still ends the call at its exact deadline.
 */
function callTimeMs(ctx: CallContext): number {
  return Math.max(0, Math.round((ctx.deadline - Date.now()) / 1_000) * 1_000);
}

/** A deadline of `ms` joined with the call's own signal, which also ends when the caller goes. */
function deadlineSignal(ms: number, ctx: CallContext): AbortSignal {
  return AbortSignal.any([AbortSignal.timeout(ms), ctx.signal]);
}

/** A surface call's time: 10 s, and never past the call's own. */
function surfaceTimeMs(ctx: CallContext): number {
  return Math.min(WEAVIATE_SURFACE_TIMEOUT_MS, callTimeMs(ctx));
}

/**
 * The open's time: a surface call's, and never past the statement timeout the open is handed
 * (`ctx.statementTimeoutMs`, in milliseconds as handed), as the legacy connect took min(10 s, queryTimeout). Not the
 * agent read's `WeaviateAgentBudget.statementTimeoutMs`, which is a later read's own budget.
 */
function openTimeMs(ctx: OpenContext): number {
  return Math.min(surfaceTimeMs(ctx), ctx.statementTimeoutMs ?? WEAVIATE_SURFACE_TIMEOUT_MS);
}

/** The timeout of a call that has no time left, raised before anything is sent. */
function noTimeLeft(timeoutMs: number): TimeoutError {
  return new TimeoutError(`The request to Weaviate did not finish within ${timeoutMs} ms, so Studio stopped waiting.`);
}

function errorContext(
  options: WeaviateConnectionOptions,
  phase: WeaviateErrorContext["phase"],
  op: WeaviateOp,
  timeoutMs: number,
  withholdServerWords: boolean,
): WeaviateErrorContext {
  return {
    phase,
    op,
    endpoint: options.endpoint,
    responseCapBytes: options.responseCapBytes,
    timeoutMs,
    secretForms: options.secretForms,
    withholdServerWords,
  };
}

/** A session's memory of which path answered a search, per kind (spec 3.3). */
function pathState(): WeaviatePathState {
  const known = new Map<WeaviatePathKind, WeaviatePath>();
  return {
    get: (kind) => known.get(kind),
    set: (kind, path) => {
      known.set(kind, path);
    },
  };
}

/** What one surface request is sent through: the client, the session's limiter, and the failure's wording. */
interface SendSite {
  readonly client: WeaviateClient;
  readonly options: WeaviateConnectionOptions;
  readonly limiter: ProviderLimiter;
  readonly phase: WeaviateErrorContext["phase"];
  readonly timeoutMs: number;
  readonly withholdServerWords: boolean;
}

/** One request under its own limiter permit, answered whatever its status; a transport failure is worded. */
function answerFor(site: SendSite): (request: WeaviateRequest, signal: AbortSignal) => Promise<WeaviateAnswer> {
  return async (request, signal) => {
    try {
      const ticket = await site.limiter.acquire(signal);
      try {
        return await site.client.send(request, signal);
      } finally {
        ticket.release();
      }
    } catch (error) {
      throw toProviderError(
        error,
        errorContext(site.options, site.phase, request.op, site.timeoutMs, site.withholdServerWords),
      );
    }
  };
}

/** One read under its own limiter permit; a failed request or a failed answer raised in the error table's words. */
function sendFor(site: SendSite): WeaviateSend<WeaviateOp> {
  const answer = answerFor(site);
  return async (request, signal) =>
    expectOk(
      await answer(request, signal),
      errorContext(site.options, site.phase, request.op, site.timeoutMs, site.withholdServerWords),
    );
}

/**
 * The open: after the connection's rules, exactly one request, `GET /v1/meta`, which authenticates (anonymous access
 * off answers 401 without a key) and gives the version the path table reads. A session that will be sent statements
 * under a read-only policy is refused with no key before any transport is built, and after the meta read the server is
 * asked who the key is, `GET /v1/users/own-info`, which must name a viewer. Nothing is retried, and a client that was
 * built is closed on a failure. A server older than the supported floor opens, with the below-floor caution. Both
 * requests run under `openTimeMs`, and a failure at that deadline names it.
 */
async function open(
  seams: WeaviateSeams,
  table: EngineTable,
  ctx: OpenContext,
): Promise<OpenAnswer<WeaviateSessionHandle>> {
  const proves = ctx.policy.readOnly && ctx.policy.sendsStatements;
  const withholdServerWords = ctx.policy.readOnly;
  let client: WeaviateClient | undefined;
  try {
    const options = buildWeaviateConnectionOptions({
      connection: ctx.connection,
      ...(ctx.tls === undefined ? {} : { tls: ctx.tls }),
      ...(ctx.tunnelFarEnd === undefined ? {} : { tunnelFarEnd: ctx.tunnelFarEnd }),
      ...(ctx.seedId === undefined ? {} : { seedId: ctx.seedId }),
      refuseWrites: ctx.policy.refuseWrites,
    });
    if (proves && !Object.hasOwn(options.headers, "authorization")) throw keylessAgentRefusal();
    client = createRestWeaviateClient(options, WEAVIATE_CLIENT_ROUTES, ctx.socketEgress, seams.createTransport);
    const timeoutMs = openTimeMs(ctx);
    if (timeoutMs === 0) throw noTimeLeft(timeoutMs);
    const limiter = providerLimiter(table);
    const site: SendSite = { client, options, limiter, phase: "connect", timeoutMs, withholdServerWords };
    const signal = deadlineSignal(timeoutMs, ctx);
    const meta = await sendFor(site)({ op: "meta", params: {}, query: {} }, signal);
    if (proves) await proveWeaviateViewer(answerFor(site), signal);
    const version = readWeaviateVersion(meta.text);
    const handle: WeaviateSessionHandle = {
      options,
      client,
      version,
      paths: pathState(),
      limiter,
      runs: createRunRegistry(),
      withholdsServerWords: withholdServerWords,
    };
    const release = version.release;
    const belowFloor = release !== null && !serverHas(version, WEAVIATE_FLOOR);
    return {
      handle,
      ...(belowFloor
        ? {
            cautions: [
              { id: BELOW_FLOOR_CAUTION, values: { major: release[0], minor: release[1], patch: release[2] } },
            ],
          }
        : {}),
    };
  } catch (error) {
    client?.close();
    throw toThrown(error);
  }
}

/** The surface a tree, Source or panel call reads through: its own permit per request, under D7's surface deadline. */
function surface(session: WeaviateSessionHandle, ctx: CallContext): WeaviateSurfaceContext<WeaviateOp> {
  const timeoutMs = surfaceTimeMs(ctx);
  if (timeoutMs === 0) throw noTimeLeft(timeoutMs);
  return {
    send: sendFor({
      client: session.client,
      options: session.options,
      limiter: session.limiter,
      phase: "request",
      timeoutMs,
      withholdServerWords: session.withholdsServerWords,
    }),
    signal: deadlineSignal(timeoutMs, ctx),
    version: session.version,
    paths: session.paths,
    scoped: session.options.secretForms.length > 0,
    readsObjects: !session.withholdsServerWords,
  };
}

/** One surface call, leaving as the record throws. */
async function surfaceCall<T>(
  session: WeaviateSessionHandle,
  ctx: CallContext,
  work: (context: WeaviateSurfaceContext<WeaviateOp>) => Promise<T>,
): Promise<T> {
  try {
    return await work(surface(session, ctx));
  } catch (error) {
    throw toThrown(error);
  }
}

/**
 * One console result as the contract carries it: one positional result whose columns carry the type and the vector
 * shape the result states, its warnings and its time. A result the byte budget cut is `boundApplied`, as the legacy
 * bridge answered its `pagination.wasLimited`.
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
    warnings: (result.warnings ?? []).map((warning) => ({ message: warning.message })),
    executionTimeMs: Math.round(result.executionTime),
    pageApplied: false,
    ...(result.pagination?.wasLimited === true ? { boundApplied: true as const } : {}),
  };
}

/**
 * The console's run of one request, registered under its run id, with a deadline of the route's and the call's. The
 * manifest honours no `params`, so Studio's host sends a request none (`checkExecuteRequest`), and a Weaviate request
 * has no placeholders to bind them to.
 */
async function execute(
  session: WeaviateSessionHandle,
  request: ExecuteRequest,
  ctx: CallContext,
): Promise<ExecuteAnswer> {
  if (request.readOnly !== undefined) return readOnlyExecute(session, request.statement, request.readOnly, ctx);
  try {
    const timeMs = callTimeMs(ctx);
    if (timeMs === 0) throw new TimeoutError("The request did not finish within its 0 s deadline.");
    const { client, options } = session;
    const result = await executeWeaviate(request.statement, request.runId, {
      send: (sent, signal) => client.send(sent, signal),
      limiter: session.limiter,
      runs: session.runs,
      version: session.version,
      paths: session.paths,
      fail: (failure: WeaviateFailure) => {
        const context = errorContext(
          options,
          "request",
          failure.op,
          Math.min(WEAVIATE_BOUNDS.searchDeadlineMs, timeMs),
          session.withholdsServerWords,
        );
        if (failure.kind === "thrown") return toProviderError(failure.error, context);
        const answered = failure.op === "graphql" ? graphqlFailure(failure.answer) : answerFailure(failure.answer);
        return toProviderError(answered, context);
      },
      queryTimeoutMs: timeMs,
      deadline: (ms) => deadlineSignal(ms, ctx),
    });
    return answerOf(result);
  } catch (error) {
    throw toThrown(error);
  }
}

/**
 * One agent request (the read-only execute): an estimating plan and a request the reader refuses are refused before
 * anything is sent. Then, under the call's time in whole seconds, the server is asked again who the key is, with no
 * verdict kept from the open or the request before, and the request runs as the console runs it, the tenant's own
 * record read first so a COLD tenant is refused rather than woken, with a path memory of its own. A request whose path
 * names a collection is sent only when the key's own collection or alias list holds the name, and an alias is sent as
 * the collection the alias list names, since the server reads an alias there as whatever collection it names when the
 * request arrives; a count the server answers over GraphQL alone, whose document names the alias, is refused. Its
 * answer is the metadata-only projection of its operation, refused past the row or byte budget rather than cut, and a
 * server refusal is worded without the server's words, a refusal and a not-found of a named collection, alias, tenant
 * or shard in one sentence.
 */
async function readOnlyExecute(
  session: WeaviateSessionHandle,
  statement: string,
  readOnly: ReadOnlyExecute,
  ctx: CallContext,
): Promise<ExecuteAnswer> {
  try {
    if (readOnly.mode !== undefined && readOnly.mode !== "execute") throw new RefusedBeforeSendError(NO_ESTIMATE);
    const reading = readWeaviateAgentStatement(statement);
    if (!reading.ok) throw new RefusedBeforeSendError(reading.message);
    const budget: WeaviateAgentBudget = {
      statementTimeoutMs: callTimeMs(ctx),
      maxResultRows: readOnly.budget.maxRows,
      maxResultBytes: readOnly.budget.maxBytes,
    };
    if (budget.statementTimeoutMs === 0) throw new RefusedBeforeSendError(NO_WHOLE_SECOND);
    return answerOf(await agentRead(session, statement, reading.plan, budget, ctx));
  } catch (error) {
    throw toThrown(error);
  }
}

/** The agent's read of one admitted request under `budget`, its failures worded for agent mode. */
async function agentRead(
  session: WeaviateSessionHandle,
  statement: string,
  plan: WeaviatePlan,
  budget: WeaviateAgentBudget,
  ctx: CallContext,
): Promise<QueryResult> {
  const { client, options } = session;
  const signal = deadlineSignal(budget.statementTimeoutMs, ctx);
  // A name where a collection's name stands is sent only when the key's own lists hold it, and as the collection
  // they name, so the server checks exactly that collection; the lists are read once per request.
  const admitted = new Map<string, string>();
  const admit = async (name: string, read: AbortSignal): Promise<string> => {
    const known = admitted.get(name);
    if (known !== undefined) return known;
    const listed = await weaviateListedCollection((list, at) => client.send(list, at), name, read);
    if (listed === undefined) throw new QueryError(WEAVIATE_AGENT_UNREADABLE);
    admitted.set(name, listed);
    return listed;
  };
  const send = async (request: WeaviateRequest, read: AbortSignal): Promise<WeaviateAnswer> => {
    const name = request.params.collection;
    if (name !== undefined) {
      const collection = await admit(name, read);
      return client.send({ ...request, params: { ...request.params, collection } }, read);
    }
    // A GraphQL count names the collection in its document as the request wrote it, so it is sent for a collection
    // the key's lists hold as itself and never for an alias.
    const counted = plan.collection;
    if (request.op === "graphql" && counted !== null && (await admit(counted, read)) !== counted) {
      throw new QueryError(WEAVIATE_AGENT_ALIAS_GRAPHQL);
    }
    return client.send(request, read);
  };
  try {
    await proveWeaviateViewer(
      answerFor({
        client,
        options,
        limiter: session.limiter,
        phase: "request",
        timeoutMs: budget.statementTimeoutMs,
        withholdServerWords: session.withholdsServerWords,
      }),
      signal,
    );
    return await executeWeaviate(statement, undefined, {
      send,
      limiter: session.limiter,
      runs: session.runs,
      version: session.version,
      paths: pathState(),
      fail: (failure: WeaviateFailure) => {
        if (failure.kind === "thrown") return failure.error as Error;
        const answered = failure.op === "graphql" ? graphqlFailure(failure.answer) : answerFailure(failure.answer);
        return answered as Error;
      },
      queryTimeoutMs: budget.statementTimeoutMs,
      deadline: () => signal,
      answered: (answer) => shapeWeaviateAgentAnswer(answer, budget),
    });
  } catch (error) {
    if (error instanceof ExecutionProfileError) throw error;
    throw (
      weaviateAgentFailure(error, budget, plan) ??
      toProviderError(error, errorContext(options, "request", plan.route.op, budget.statementTimeoutMs, true))
    );
  }
}

/**
 * One tree request. The manifest's object model states no container level, so Studio's host sends no container and
 * refuses a request that names one before the record is called (`checkTreeRequest`); every action reads at the root.
 */
function tree(session: WeaviateSessionHandle, request: TreeRequest, ctx: CallContext): Promise<TreeAnswer> {
  switch (request.action) {
    case "containers":
      return Promise.resolve({ containers: [] });
    case "count":
      return surfaceCall(session, ctx, async (context) => ({ counts: await countWeaviateObjects(context) }));
    case "list":
      return surfaceCall(session, ctx, async (context) => ({
        objects: await listWeaviateObjects(context, request.kind),
      }));
    case "describe":
      return surfaceCall(session, ctx, async (context) => ({
        detail: await describeWeaviateObject(context, request.path, request.kind),
      }));
    case "describeMany":
      return surfaceCall(session, ctx, (context) => describeWeaviateObjects(context, request.kind, request.limit));
  }
}

/** The overview, Tables and index panels, the three the manifest offers. */
async function panel(
  session: WeaviateSessionHandle,
  request: MonitoringPanelRequest,
  ctx: CallContext,
): Promise<MonitoringPanelAnswer> {
  switch (request.panel) {
    case "overview":
      return { overview: await surfaceCall(session, ctx, readWeaviateOverview) };
    case "tables":
      return { tables: await surfaceCall(session, ctx, readWeaviateTableStats) };
    case "indexes":
      return { indexes: await surfaceCall(session, ctx, readWeaviateIndexStats) };
    default:
      // The host sends only a panel the manifest offers, so another one is a defect of the caller.
      throw new Error(`The Weaviate package offers no ${request.panel} panel.`);
  }
}

/**
 * The implementation over `seams`, the SDK's text transport unless a test hands a recording one. Studio's host calls
 * this once, through the package's entry, so its limiter table is one per process.
 */
export function weaviateProviderImpl(seams: WeaviateSeams = {}): ProviderImpl<WeaviateSessionHandle> {
  const built: WeaviateSeams = { ...seams };
  const table = createEngineTable(WEAVIATE_LIMITER_OPTIONS);
  return {
    open: (ctx) => open(built, table, ctx),
    close: async (session) => session.client.close(),
    // `/v1/.well-known/ready`: readiness only, never evidence of the credential.
    health: (session, ctx) => surfaceCall(session, ctx, readWeaviateHealth),
    console: {
      execute: (session, request, ctx) => execute(session, request, ctx),
      cancel: async (session, request) => ({ cancelled: session.runs.cancel(request.runId) }),
    },
    objects: {
      tree: (session, request, ctx) => tree(session, request, ctx),
      source: (session, request, ctx) =>
        surfaceCall(session, ctx, (context) => readWeaviateObjectSource(context, request.path, request.kind)),
    },
    monitoring: { panel: (session, request, ctx) => panel(session, request, ctx) },
  };
}
