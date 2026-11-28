/**
 * Kafka's provider implementation (issue #1088): read-only browsing over the Kafka protocol, the record's functions
 * over one injected client factory.
 *
 * COMPOSITION AND DELEGATION ONLY. The wire lives in `platformatic-client.ts`, the connection rules in
 * `connection-options.ts`, request parsing in `request.ts`, the read loop in `read.ts`, shaping in `results.ts` and
 * `decode.ts`, the object surface and lag in `objects.ts` and `groups.ts`, the monitoring mappings in `monitoring.ts`
 * and the error table in `errors.ts`. What stays here is the session's lifecycle and which read each call makes.
 *
 * `open` checks the connection's own rules (SASL without TLS, a credential SASL cannot carry) before any client
 * exists, builds one client, and proves a broker answers the protocol at the address with one forced read of the
 * brokers, stopped when the open's signal aborts; a client built for an open that fails is closed before the failure
 * is thrown, and a close that fails too is the failure's `cause`, never thrown over it. The client's connect and
 * request timeouts are the time the open has left. The egress decision is not read: a broker's address is the
 * operator's, as it always was for Kafka.
 *
 * A session opened under a read-only policy is refused until the agent's read is ported to this package, so no
 * read-only session is served the editor's surfaces.
 *
 * The editor's read is one JSON read request, bounded by Kafka's own row limit of 500, its result byte budget and its
 * cell limit, never by the host's page, which the read does not apply. No cancel and no pool statistics: a read is
 * bounded by its limits and its call's signal, with no server-side evaluation to stop.
 *
 * Every call stops at its own context's signal (`guarded`): it rejects with the read's stop, of the timeout kind, the
 * moment the signal aborts, and every client method it calls after that rejects at once and sends nothing
 * (`callClient`). The client library cannot withdraw a request already sent, so such a request settles within the
 * client's request timeout and its answer is dropped.
 */
import type {
  CallContext,
  ExecuteAnswer,
  ExecuteRequest,
  HealthInfo,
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
import { KafkaError, type KafkaReadClient } from "./client";
import { type KafkaConnectionOptions, kafkaConnectionOptions } from "./connection-options";
import { failureDecision, thrownFailure, toThrown } from "./errors";
import { healthFrom, overviewFrom, storageFrom } from "./monitoring";
import * as objects from "./objects";
import { KAFKA_CELL_LIMIT, KAFKA_RESULT_BYTE_BUDGET, type ReadLimits, readMessages, step } from "./read";
import { parseReadRequest } from "./request";
import { toExecuteAnswer } from "./results";

/** How a session gets its client: the real library's, or a recorded one in a test. */
export type KafkaClientFactory = (options: KafkaConnectionOptions) => Promise<KafkaReadClient>;

/** What a session holds: its client. */
export interface KafkaSession {
  readonly client: KafkaReadClient;
}

/** Every read is held to the same bounds. */
const READ_LIMITS: ReadLimits = { resultByteBudget: KAFKA_RESULT_BYTE_BUDGET, cellLimit: KAFKA_CELL_LIMIT };

/** The most rows one read request may ask for, Kafka's own bound, which its statement language states. */
const KAFKA_READ_ROW_LIMIT = 500;

const EMPTY_REQUEST_MESSAGE = 'The editor is empty: write a read request such as {"topic": "orders"}';
const READ_ONLY_REFUSAL =
  "This Kafka package does not serve a read-only session yet: its agent read is not ported, so no session is opened for one.";
const NO_TIME_LEFT = "The open's deadline passed before the Kafka client was built, so no broker was reached";

/**
 * The forced read of the brokers, failed as a connect timeout once the open's signal aborts. The read settles on its
 * own later, when the client it runs on is closed, and that late answer is dropped.
 */
async function withinOpen<T>(probe: Promise<T>, signal: AbortSignal): Promise<T> {
  const timedOut = () =>
    new KafkaError("network", "The broker could not be reached (connect-timeout)", { nodeCode: "connect-timeout" });
  probe.catch(() => undefined);
  if (signal.aborted) throw timedOut();
  let onAbort: (() => void) | undefined;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(timedOut());
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([probe, aborted]);
  } finally {
    if (onAbort !== undefined) signal.removeEventListener("abort", onAbort);
  }
}

/** The session's client as one call sees it: every read method but `close`, each held to the call's signal. */
type CallClient = Omit<KafkaReadClient, "close">;

/**
 * The client's read methods, each run through `step` on `signal`, so a method called after the signal aborted
 * rejects at once and calls nothing. Written out one by one, so a method added to `KafkaReadClient` fails the
 * typecheck here until it is held too. `fetch` takes the signal itself as well.
 */
function callClient(client: KafkaReadClient, signal: AbortSignal): CallClient {
  return {
    metadata: (...args) => step(signal, () => client.metadata(...args)),
    listTopics: () => step(signal, () => client.listTopics()),
    offsets: (...args) => step(signal, () => client.offsets(...args)),
    offsetsForTimestamp: (...args) => step(signal, () => client.offsetsForTimestamp(...args)),
    fetch: (...args) => step(signal, () => client.fetch(...args)),
    topicConfigs: (...args) => step(signal, () => client.topicConfigs(...args)),
    brokerConfigs: (...args) => step(signal, () => client.brokerConfigs(...args)),
    listGroups: () => step(signal, () => client.listGroups()),
    describeGroup: (...args) => step(signal, () => client.describeGroup(...args)),
    committedOffsets: (...args) => step(signal, () => client.committedOffsets(...args)),
    logDirs: (...args) => step(signal, () => client.logDirs(...args)),
  };
}

/**
 * One call's read on the session's client, stopped at the call's signal (see the file header), whose Kafka failure
 * is thrown as its decision's value.
 */
async function guarded<T>(
  session: KafkaSession,
  ctx: CallContext,
  operation: (client: CallClient) => Promise<T>,
): Promise<T> {
  try {
    return await step(ctx.signal, () => operation(callClient(session.client, ctx.signal)));
  } catch (error) {
    throw toThrown(error);
  }
}

/**
 * The log dirs of every listed topic, or undefined where the principal may not read them: a principal without
 * Describe on the cluster is refused them, and the panels then say N/A rather than fail. Only that refusal: any other
 * failure is a real one and propagates.
 */
async function readLogDirs(client: CallClient) {
  const metadata = await client.metadata();
  try {
    return await client.logDirs(metadata.topics);
  } catch (error) {
    if (error instanceof KafkaError && error.category === "authorization") return undefined;
    throw error;
  }
}

/** A broker's configs, or none where the principal may not read them: `maxConnections` 0 is "no limit published". */
async function readBrokerConfigs(client: CallClient, nodeId: number) {
  try {
    return await client.brokerConfigs(nodeId);
  } catch (error) {
    if (error instanceof KafkaError && error.category === "authorization") return [];
    throw error;
  }
}

async function open(createClient: KafkaClientFactory, ctx: OpenContext): Promise<OpenAnswer<KafkaSession>> {
  if (ctx.policy.readOnly) throw new Error(READ_ONLY_REFUSAL);
  const budgetMs = ctx.deadline - Date.now();
  if (budgetMs <= 0) throw thrownFailure({ kind: "timeout", message: NO_TIME_LEFT });
  let options: KafkaConnectionOptions;
  try {
    options = kafkaConnectionOptions(
      { connection: ctx.connection, ...(ctx.tls === undefined ? {} : { tls: ctx.tls }) },
      budgetMs,
    );
  } catch (error) {
    throw toThrown(error);
  }
  const client = await createClient(options);
  try {
    // One forced read of the brokers proves a broker answers the protocol at this address, with this credential,
    // while the user is still looking at the connection form.
    await withinOpen(client.metadata([]), ctx.signal);
  } catch (error) {
    // A client that was built holds sockets, so an open that fails closes them.
    const closeFailure = await client.close().then(
      () => undefined,
      (closeError: unknown) => closeError,
    );
    const decision = failureDecision(error);
    if (decision !== undefined) throw thrownFailure(decision, closeFailure);
    if (closeFailure !== undefined) {
      throw new AggregateError([error, closeFailure], "The Kafka open failed, and closing its client failed too", {
        cause: error,
      });
    }
    throw error;
  }
  return { handle: { client } };
}

async function execute(session: KafkaSession, request: ExecuteRequest, ctx: CallContext): Promise<ExecuteAnswer> {
  // Empty text is the provider's refusal, before anything else.
  if (request.statement.trim() === "") {
    throw thrownFailure({ kind: "query", message: EMPTY_REQUEST_MESSAGE });
  }
  return guarded(session, ctx, async (client) => {
    const started = Date.now();
    const read = parseReadRequest(request.statement, KAFKA_READ_ROW_LIMIT);
    const outcome = await readMessages(client, read, READ_LIMITS, ctx.signal);
    return toExecuteAnswer(outcome.rows, Date.now() - started, outcome.warnings, outcome.wasLimited);
  });
}

async function tree(session: KafkaSession, request: TreeRequest, ctx: CallContext): Promise<TreeAnswer> {
  switch (request.action) {
    case "containers":
      return { containers: objects.listContainers() };
    case "count":
      return { counts: await guarded(session, ctx, (client) => objects.countObjects(client, request.container)) };
    case "list":
      return {
        objects: await guarded(session, ctx, (client) => objects.listObjects(client, request.container, request.kind)),
      };
    case "describe":
      return {
        detail: await guarded(session, ctx, (client) => objects.describeObject(client, request.path, request.kind)),
      };
    case "describeMany":
      return guarded(session, ctx, (client) =>
        objects.describeObjects(client, request.container, request.kind, request.limit),
      );
  }
}

async function source(session: KafkaSession, request: SourceRequest, ctx: CallContext): Promise<ObjectSourceDocument> {
  // No bound of the provider's own: the host cuts a source answer to its character bound.
  return guarded(session, ctx, (client) => objects.readObjectSource(client, request.path, request.kind));
}

async function panel(
  session: KafkaSession,
  request: MonitoringPanelRequest,
  ctx: CallContext,
): Promise<MonitoringPanelAnswer> {
  switch (request.panel) {
    case "overview":
      return {
        overview: await guarded(session, ctx, async (client) => {
          const metadata = await client.metadata([]);
          // The lowest listed node, so the figure does not move between loads: on KRaft the Metadata answer's
          // controller id is a random live broker. The client lists brokers in node-id order.
          const [broker] = metadata.brokers;
          if (broker === undefined) throw new KafkaError("protocol", "The broker's metadata listed no live broker");
          const [topics, brokerConfigs, logDirs] = await Promise.all([
            client.listTopics(),
            readBrokerConfigs(client, broker.nodeId),
            readLogDirs(client),
          ]);
          return overviewFrom({ topicCount: topics.length, brokerConfigs, logDirs });
        }),
      };
    case "storage":
      return { storage: await guarded(session, ctx, async (client) => storageFrom(await readLogDirs(client))) };
    default:
      // The declaration offers the overview and storage panels alone, and the host sends no other.
      throw new Error(`Kafka offers no ${request.panel} panel`);
  }
}

async function health(session: KafkaSession, ctx: CallContext): Promise<HealthInfo> {
  return guarded(session, ctx, async (client) => {
    // The forced broker read must succeed; health reads no broker config.
    await client.metadata([]);
    return healthFrom(await readLogDirs(client));
  });
}

/** The implementation over `createClient`, the seam a test injects its recorded library through. */
export function kafkaProviderImpl(createClient: KafkaClientFactory): ProviderImpl<KafkaSession> {
  return {
    open: (ctx) => open(createClient, ctx),
    close: async (session) => session.client.close(),
    health,
    console: { execute },
    objects: { tree, source },
    monitoring: { panel },
  };
}
