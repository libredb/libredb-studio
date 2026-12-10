/**
 * RabbitMQ's provider implementation: a read-only browser for one broker's virtual hosts, streams, queues and
 * exchanges over the management HTTP API, and a bounded, non-destructive read of a stream's messages over AMQP 0-9-1.
 *
 * COMPOSITION AND DELEGATION ONLY. The connection rules are `connection-options.ts`, every constant `limits.ts`, every
 * sentence and the one error boundary `errors.ts`, the egress service's lookups `egress.ts`, the bounds and runs
 * `limiter.ts`, the kinds and the tree's readers `objects.ts`, an object's detail `source.ts`, the overview and health
 * `monitoring.ts`, the editor's read `read.ts`, the agent's read `agent-statement.ts` and `agent-metadata-read.ts`, and
 * Test Connection's broker cautions `access-check.ts`.
 * What stays here is which reader each call makes, on which session, under which bounds.
 *
 * READ ONLY WHATEVER A POLICY SAYS: no route of the management client writes, and the AMQP client has no encoder for a
 * publish, a get or a queue method (`amqp/codec.ts`, the editor write path's proof in the manifest).
 *
 * A SESSION IS ONE OPEN: its endpoints, its management client over one transport, its tracking probe and listing
 * memo, a lifetime the close aborts with the closed sentence, the run registry `console.cancel` reaches by run id, and
 * its three limiters. The limiters ride three tables `rabbitmqProviderImpl` builds once, and Studio's host builds the
 * implementation once per process, so a table's bound is the process's: one stream read per session and four per
 * process, four management GETs per session and sixteen per process, one bindings GET per session and two per process.
 *
 * EVERY SOCKET GOES THROUGH THE CALL'S EGRESS SERVICE: the management transport resolves its host through the open's
 * service, each stream read dials through its own call's, and a call without one is refused by name before anything
 * is dialled. A refusal of the service reaches the caller as the very object.
 *
 * A session opened under a read-only policy is an agent-mode session: its plain execute and an object's source are
 * refused before anything is sent, since both answer stored values, and its streams' columns are the agent read's. A
 * read-only execute, sent only to a session opened to be sent statements, is one read request in the editor's own
 * shape, refused before anything is sent when it is not one or when its limit passes the row budget; the read runs as
 * the editor's does under D = min(the call's time, 30 s), and its answer is the metadata-only projection: each
 * message's offset and body size, never its body, headers, properties or routing key.
 */
import type {
  CallContext,
  ExecuteAnswer,
  ExecuteRequest,
  MonitoringPanelAnswer,
  MonitoringPanelRequest,
  ObjectSourceDocument,
  OpenAnswer,
  OpenContext,
  ProviderImpl,
  ReadOnlyExecute,
  SourceRequest,
  TreeAnswer,
  TreeRequest,
} from "@libredb/provider-sdk/calls";
import { rowsSource } from "@libredb/provider-sdk/calls";
import { createTextTransport } from "@libredb/provider-sdk/net";
import {
  RABBITMQ_AGENT_STREAM_COLUMNS,
  rabbitmqAgentFailure,
  rabbitmqAgentResult,
  rowBudgetSentence,
} from "./agent-metadata-read";
import { readRabbitMQAgentStatement } from "./agent-statement";
import { testConnectionCautions } from "./access-check";
import { type AmqpDial, dialAmqp } from "./amqp/dial";
import { type RabbitMQEndpoints, readConnectionOptions } from "./connection-options";
import {
  cancelledError,
  configError,
  type ErrorSite,
  isOwnError,
  PROVIDER_CLOSED,
  queryError,
  RABBITMQ_NO_EGRESS_SERVICE,
  rabbitmqBoundary,
  RefusedBeforeSendError,
  toThrown,
} from "./errors";
import {
  createEngineTable,
  createRunRegistry,
  type EngineTable,
  type ProviderLimiter,
  providerLimiter,
  type RunRegistry,
} from "./limiter";
import {
  type DeadlineSignalFactory,
  RABBITMQ_BINDINGS_LIMITS,
  RABBITMQ_MANAGEMENT_LIMITS,
  RABBITMQ_MGMT_REQUEST_DEADLINE_MS,
  RABBITMQ_READ_DEADLINE_MS,
  RABBITMQ_READ_LIMITS,
  type RabbitMQClock,
  SYSTEM_CLOCK,
  systemDeadlineSignal,
} from "./limits";
import {
  createManagementClient,
  type ManagementClient,
  type ManagementTransportFactory,
  withCallBounds,
} from "./management/client";
import { MANAGEMENT_ROUTES, type ManagementRouteId } from "./management/routes";
import { readHealth, readOverview, supportedVersion } from "./monitoring";
import {
  countKinds,
  createStreamListingMemo,
  describeKind,
  describeKindBatch,
  listKind,
  listVhosts,
  RABBITMQ_OBJECT_MODEL,
  type StreamListingMemo,
} from "./objects";
import { type ReadDependencies, runAgentRead, runRead } from "./read";
import type { QueryResult } from "./results";
import { readSource } from "./source";
import { createTrackingProbe, type TrackingProbe } from "./tracking-probe";

/** The seams the implementation is built over; Studio's host passes none, so it runs on these defaults. */
export interface RabbitMQSeams {
  readonly managementTransport: ManagementTransportFactory;
  /** The AMQP socket dial. */
  readonly dial: AmqpDial;
  /** Sees each span of body or header bytes the frame reader discards, without a copy; absent in production. */
  readonly onSkippedBytes?: (view: Uint8Array) => void;
  readonly clock: RabbitMQClock;
  readonly deadlineSignal: DeadlineSignalFactory;
}

const DEFAULT_SEAMS: RabbitMQSeams = Object.freeze({
  managementTransport: createTextTransport,
  dial: dialAmqp,
  clock: SYSTEM_CLOCK,
  deadlineSignal: systemDeadlineSignal,
});

/** The three tables of one implementation, which every session of it shares: the process's bounds. */
export interface RabbitMQTables {
  readonly read: EngineTable;
  readonly management: EngineTable;
  readonly bindings: EngineTable;
}

/** What one open holds. */
export interface RabbitMQSessionHandle {
  readonly endpoints: RabbitMQEndpoints;
  readonly management: ManagementClient;
  readonly tracking: TrackingProbe;
  readonly streams: StreamListingMemo;
  /** Aborted by the close with the closed sentence, so nothing started on the session outlives it. */
  readonly lifetime: AbortController;
  /** The runs `console.cancel` reaches by run id; a run without one is not registered. */
  readonly runs: RunRegistry;
  readonly readLimiter: ProviderLimiter;
  /** Opened under a read-only policy: any agent-mode session, whether it is sent statements or not. */
  readonly agentMode: boolean;
}

/** The id of the caution an open answers for a connection whose AMQP port is empty (the manifest's `cautions`). */
const AMQP_PORT_EMPTY_CAUTION = "amqp-port-empty";

/** Studio's own refusal on the agent's statement path, made before anything is sent. */
const NO_ESTIMATE = "RabbitMQ composes no estimating plan for the agent";

/** The refusal of an editor surface that renders stored values, on a session opened for an agent-mode policy. */
const PROFILE_SURFACE_REFUSED =
  "A RabbitMQ session opened for agent mode answers only the agent's metadata reads, through Studio's read-only execute: a message's body, headers, properties and routing key, and an object's arguments, bindings and policies, are withheld.";

/** The route a call names when an unexpected failure is reported: its main GET's label. */
const label = (id: ManagementRouteId) => MANAGEMENT_ROUTES[id].label;

/** Own keys only: a kind named like a prototype member ("toString", "__proto__") finds no listing here. */
const KIND_LISTING: ReadonlyMap<string, ManagementRouteId> = new Map([
  ["stream", "streams-page"],
  ["queue", "queues-page"],
  ["exchange", "exchanges-page"],
]);

/**
 * The time a call has left on the implementation's clock seam, exactly and never below 0, which times every GET and
 * read of the call so none runs past its deadline; a sentence that names it rounds it up (`namedMs` in limits.ts).
 */
function callTimeMs(clock: RabbitMQClock, ctx: CallContext): number {
  return Math.max(0, ctx.deadline - clock.now());
}

/** The session's management client with the call's bounds on every GET, its time read on the implementation's clock. */
function clientOf(clock: RabbitMQClock, session: RabbitMQSessionHandle, ctx: CallContext): ManagementClient {
  return withCallBounds(session.management, { within: ctx.signal, deadlineMs: callTimeMs(clock, ctx) });
}

/** The session's own closed sentence: the lifetime's reason when it is the package's own, else the closed sentence. */
function closedError(session: RabbitMQSessionHandle): Error {
  const reason: unknown = session.lifetime.signal.reason;
  return isOwnError(reason) ? (reason as Error) : cancelledError(PROVIDER_CLOSED);
}

/** One call's work on the session's management client, ending in the one boundary and leaving as the record throws. */
async function browse<T>(
  clock: RabbitMQClock,
  session: RabbitMQSessionHandle,
  ctx: CallContext,
  route: string,
  work: (client: ManagementClient) => Promise<T>,
  site: ErrorSite = "browse",
): Promise<T> {
  if (session.lifetime.signal.aborted) throw toThrown(closedError(session));
  try {
    return await work(clientOf(clock, session, ctx));
  } catch (error) {
    throw toThrown(rabbitmqBoundary(error, { site, endpoint: session.endpoints.management.display, route }));
  }
}

/**
 * The open: exactly two management GETs and no AMQP connection, who this user is to the management API and then the
 * broker's version, which must be 4.2 or later. A refusal at either closes the client and fails the open. An empty AMQP
 * port browses only, which the open answers as its one caution. Each management request waits the shorter of the
 * statement timeout the open is handed (`ctx.statementTimeoutMs`) and the management cap, never past the deadline.
 */
async function open(
  seams: RabbitMQSeams,
  tables: RabbitMQTables,
  ctx: OpenContext,
): Promise<OpenAnswer<RabbitMQSessionHandle>> {
  let endpoints: RabbitMQEndpoints;
  try {
    // Refused by name before any transport is built: a call without the service dials nothing.
    if (ctx.socketEgress === undefined) throw configError(RABBITMQ_NO_EGRESS_SERVICE);
    endpoints = readConnectionOptions({
      connection: ctx.connection,
      ...(ctx.tls === undefined ? {} : { tls: ctx.tls }),
    });
  } catch (error) {
    throw toThrown(rabbitmqBoundary(error, { site: "connect", endpoint: "", route: label("whoami") }));
  }
  const lifetime = new AbortController();
  const display = endpoints.management.display;
  let management: ManagementClient | undefined;
  try {
    management = createManagementClient({
      endpoint: endpoints.management,
      transport: seams.managementTransport,
      deadlineSignal: seams.deadlineSignal,
      // The statement timeout the open is handed, under the management cap, as the legacy client's
      // `min(queryTimeout, 15 s)`; the session keeps the client, so its later management requests wait the same.
      queryTimeoutMs: ctx.statementTimeoutMs ?? RABBITMQ_MGMT_REQUEST_DEADLINE_MS,
      lifetime: lifetime.signal,
      egress: ctx.socketEgress,
      limiters: { management: providerLimiter(tables.management), bindings: providerLimiter(tables.bindings) },
    });
    const client = withCallBounds(management, { within: ctx.signal, deadlineMs: callTimeMs(seams.clock, ctx) });
    await client.get("whoami", {}, { site: "connect" });
    supportedVersion((await client.get("overview-version", {}, { site: "connect" })).version);
  } catch (error) {
    management?.close();
    throw toThrown(rabbitmqBoundary(error, { site: "connect", endpoint: display, route: label("whoami") }));
  }
  const handle: RabbitMQSessionHandle = {
    endpoints,
    management,
    tracking: createTrackingProbe(management),
    streams: createStreamListingMemo(),
    lifetime,
    runs: createRunRegistry(),
    readLimiter: providerLimiter(tables.read),
    agentMode: ctx.policy.readOnly,
  };
  return { handle, ...(endpoints.amqp === null ? { cautions: [{ id: AMQP_PORT_EMPTY_CAUTION }] } : {}) };
}

/** Aborts everything started on the session with the closed sentence and closes its client; safe to call twice. */
async function close(session: RabbitMQSessionHandle): Promise<void> {
  if (!session.lifetime.signal.aborted) session.lifetime.abort(cancelledError(PROVIDER_CLOSED));
  session.management.close();
}

/** What a read needs from the session and the call, its time `queryTimeoutMs`. */
function readDependencies(
  seams: RabbitMQSeams,
  session: RabbitMQSessionHandle,
  ctx: CallContext,
  queryTimeoutMs: number,
): ReadDependencies {
  return {
    endpoints: session.endpoints,
    management: session.management,
    readLimiter: session.readLimiter,
    runs: session.runs,
    lifetime: session.lifetime.signal,
    within: ctx.signal,
    egress: ctx.socketEgress,
    queryTimeoutMs,
    dial: seams.dial,
    clock: seams.clock,
    deadlineSignal: seams.deadlineSignal,
    ...(seams.onSkippedBytes === undefined ? {} : { onSkippedBytes: seams.onSkippedBytes }),
    // Studio's version, which the AMQP client properties name when the call context carries it.
    studioVersion: ctx.studioVersion ?? null,
  };
}

/**
 * One read's answer as the contract carries it: one positional result, the read's warnings and its time. A stream read
 * stopped at its row limit is `boundApplied`, as the legacy bridge answered its `pagination.wasLimited`; the agent's
 * result carries no pagination, so its answer never is.
 */
function answerOf(result: QueryResult): ExecuteAnswer {
  const fields = result.fields;
  return {
    results: [
      rowsSource(
        fields.map((name) => ({ name })),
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
 * One agent read request, in the legacy provider's order: an estimating plan, a request the reader refuses and a limit
 * past the row budget are refused before anything is sent; then the read runs as the editor's does under D = min(the
 * call's exact time left, 30 s), and its answer is the metadata-only projection, refused past the byte budget
 * and at every stop but the limit and the stream's own end.
 */
async function readOnlyExecute(
  seams: RabbitMQSeams,
  session: RabbitMQSessionHandle,
  statement: string,
  readOnly: ReadOnlyExecute,
  ctx: CallContext,
): Promise<ExecuteAnswer> {
  if (session.lifetime.signal.aborted) throw toThrown(closedError(session));
  if (readOnly.mode !== undefined && readOnly.mode !== "execute")
    throw toThrown(new RefusedBeforeSendError(NO_ESTIMATE));
  const reading = readRabbitMQAgentStatement(statement);
  if (!reading.ok) throw toThrown(new RefusedBeforeSendError(reading.message));
  if (reading.plan.limit > readOnly.budget.maxRows) {
    throw toThrown(new RefusedBeforeSendError(rowBudgetSentence(reading.plan.limit, readOnly.budget.maxRows)));
  }
  const deadlineMs = Math.min(callTimeMs(seams.clock, ctx), RABBITMQ_READ_DEADLINE_MS);
  try {
    const read = await runAgentRead(reading.plan, readDependencies(seams, session, ctx, deadlineMs));
    return answerOf(rabbitmqAgentResult(read, reading.plan, readOnly.budget));
  } catch (error) {
    throw toThrown(rabbitmqAgentFailure(error, deadlineMs, reading.plan) ?? error);
  }
}

/**
 * The console's execute: a read-only request is the agent's read; a plain one on an agent-mode session is refused
 * before anything is sent, since it renders stored values; otherwise one stream read, registered under the run id.
 */
async function execute(
  seams: RabbitMQSeams,
  session: RabbitMQSessionHandle,
  request: ExecuteRequest,
  ctx: CallContext,
): Promise<ExecuteAnswer> {
  if (request.readOnly !== undefined) return readOnlyExecute(seams, session, request.statement, request.readOnly, ctx);
  if (session.lifetime.signal.aborted) throw toThrown(closedError(session));
  if (session.agentMode) throw toThrown(new RefusedBeforeSendError(PROFILE_SURFACE_REFUSED));
  try {
    const params = request.params === undefined ? undefined : [...request.params];
    const result = await runRead(
      request.statement,
      params,
      request.runId,
      readDependencies(seams, session, ctx, callTimeMs(seams.clock, ctx)),
    );
    return answerOf(result);
  } catch (error) {
    throw toThrown(error);
  }
}

/** One tree request, as the legacy provider's members answered it. */
function tree(
  seams: RabbitMQSeams,
  session: RabbitMQSessionHandle,
  request: TreeRequest,
  ctx: CallContext,
): Promise<TreeAnswer> {
  // A stream's columns as this session describes them: the agent read's on an agent-mode session.
  const columns = session.agentMode ? RABBITMQ_AGENT_STREAM_COLUMNS : undefined;
  switch (request.action) {
    case "containers":
      return browse(seams.clock, session, ctx, label("vhosts"), async (client) => ({
        containers: await listVhosts(client),
      }));
    case "count":
      return browse(seams.clock, session, ctx, label("queues-page"), async (client) => ({
        counts: await countKinds(client, RABBITMQ_OBJECT_MODEL, request.container),
      }));
    case "list":
      return browse(
        seams.clock,
        session,
        ctx,
        label(KIND_LISTING.get(request.kind) ?? "streams-page"),
        async (client) => ({
          objects: await listKind(client, RABBITMQ_OBJECT_MODEL, session.streams, request.container, request.kind),
        }),
      );
    case "describe":
      return browse(seams.clock, session, ctx, label("streams-page"), async () => ({
        detail: describeKind(RABBITMQ_OBJECT_MODEL, request.path, request.kind, columns),
      }));
    case "describeMany":
      return browse(seams.clock, session, ctx, label("streams-page"), (client) =>
        describeKindBatch(
          client,
          RABBITMQ_OBJECT_MODEL,
          session.streams,
          request.container,
          request.kind,
          request.limit,
          columns,
        ),
      );
  }
}

/**
 * An object's detail. On an agent-mode session it is refused: it holds an object's arguments, bindings with their
 * routing keys and policies, which no agent read answers.
 */
function source(
  seams: RabbitMQSeams,
  session: RabbitMQSessionHandle,
  request: SourceRequest,
  ctx: CallContext,
): Promise<ObjectSourceDocument> {
  if (session.agentMode) {
    if (session.lifetime.signal.aborted) return Promise.reject(toThrown(closedError(session)));
    return Promise.reject(toThrown(queryError(PROFILE_SURFACE_REFUSED)));
  }
  return browse(seams.clock, session, ctx, label(request.kind === "exchange" ? "exchange" : "queue"), (client) =>
    readSource(
      {
        client,
        tracking: session.tracking,
        capabilities: RABBITMQ_OBJECT_MODEL,
        now: () => seams.clock.now(),
      },
      request.path,
      request.kind,
      undefined,
    ),
  );
}

/** The overview, the one panel the manifest offers. */
async function panel(
  seams: RabbitMQSeams,
  session: RabbitMQSessionHandle,
  request: MonitoringPanelRequest,
  ctx: CallContext,
): Promise<MonitoringPanelAnswer> {
  if (request.panel !== "overview") {
    // The host sends only a panel the manifest offers, so another one is a defect of the caller.
    throw new Error(`The RabbitMQ package offers no ${request.panel} panel.`);
  }
  return {
    overview: await browse(seams.clock, session, ctx, label("overview-full"), (client) => readOverview(client)),
  };
}

/**
 * The implementation over `seams`, the real transport, dial and clock unless a test hands one. Studio's host calls
 * this once, through the package's entry, so its three tables are one per process.
 */
export function rabbitmqProviderImpl(seams: Partial<RabbitMQSeams> = {}): ProviderImpl<RabbitMQSessionHandle> {
  const built: RabbitMQSeams = { ...DEFAULT_SEAMS, ...seams };
  const tables: RabbitMQTables = {
    read: createEngineTable(RABBITMQ_READ_LIMITS),
    management: createEngineTable(RABBITMQ_MANAGEMENT_LIMITS),
    bindings: createEngineTable(RABBITMQ_BINDINGS_LIMITS),
  };
  return {
    open: (ctx) => open(built, tables, ctx),
    close: (session) => close(session),
    health: (session, ctx) =>
      browse(built.clock, session, ctx, label("overview-version"), (client) => readHealth(client)),
    console: {
      execute: (session, request, ctx) => execute(built, session, request, ctx),
      cancel: async (session, request) => ({ cancelled: session.runs.cancel(request.runId) }),
    },
    objects: {
      tree: (session, request, ctx) => tree(built, session, request, ctx),
      source: (session, request, ctx) => source(built, session, request, ctx),
    },
    monitoring: { panel: (session, request, ctx) => panel(built, session, request, ctx) },
    testConnection: {
      // A broker failure other than a deadline rises as the boundary's error, which Studio answers with its own
      // caution that a check did not finish, as the legacy provider's rejected check was answered.
      check: (session, ctx) =>
        browse(
          built.clock,
          session,
          ctx,
          label("alarms"),
          async (client) => ({
            cautions: await testConnectionCautions(client, session.tracking, built.deadlineSignal, ctx.signal),
          }),
          "test-connection",
        ),
    },
  };
}
