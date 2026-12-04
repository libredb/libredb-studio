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
 * exists, builds one client (a Kafka failure of the factory answers its kind, as every call's does), and proves a
 * broker answers the protocol at the address with one forced read of the brokers, stopped when the open's signal
 * aborts; a client built for an open that fails is closed before the failure is thrown, and a close that fails too is
 * the failure's `cause`, never thrown over it. The client's connect and request timeouts are the time the open has
 * left. The egress decision is not read: a broker's address is the operator's, as it always was for Kafka.
 *
 * A session opened under a read-only policy is an agent-mode session, whether it is sent statements or not. Its open
 * answers a refinement that offers no source and no panel, so neither is ever called on it, and every read it makes
 * goes through the agent's client (`agentClient`), which holds the Metadata and ListOffsets reads alone and withholds a
 * platform's own topics; a failure there is worded by its category alone (`kafkaAgentFailure`), never by the broker's
 * words. On such a session opened to be sent statements, Studio sends every statement as a read-only execute: one read
 * of the agent's closed table of metadata reads (`agent-metadata-read.ts`), refused before anything is sent when the
 * reader refuses it, when it asks for an estimating plan or when its limit passes the row budget, and answered through
 * the metadata-only projection the manifest's `safeguards.metadataOnly` states, refused past the byte budget. The
 * editor's read fetches records, whose cells are stored values, so it is refused on any agent-mode session.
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
  ReadOnlyExecute,
  Refinement,
  SourceRequest,
  TreeAnswer,
  TreeRequest,
} from "@libredb/provider-sdk/calls";
import { providerError } from "@libredb/provider-sdk/errors";
import {
  isWithheldKafkaTopic,
  KAFKA_AGENT_SENTENCES,
  KAFKA_AGENT_TOPIC_COLUMNS,
  kafkaAgentFailure,
  kafkaAgentResult,
  readKafkaAgentStatement,
  rowBudgetRefusal,
  runKafkaAgentRead,
} from "./agent-metadata-read";
import { agentCountObjects, agentHealth, agentListObjects, KAFKA_AGENT_WITHHELD } from "./agent-surface";
import { type KafkaAgentReadClient, KafkaError, type KafkaReadClient } from "./client";
import { type KafkaConnectionOptions, kafkaConnectionOptions } from "./connection-options";
import { failureDecision, thrownFailure, toThrown } from "./errors";
import { healthFrom, overviewFrom, storageFrom } from "./monitoring";
import * as objects from "./objects";
import { KAFKA_CELL_LIMIT, KAFKA_RESULT_BYTE_BUDGET, type ReadLimits, readMessages, step } from "./read";
import { parseReadRequest } from "./request";
import { toExecuteAnswer } from "./results";

/** How a session gets its client: the real library's, or a recorded one in a test. */
export type KafkaClientFactory = (options: KafkaConnectionOptions) => Promise<KafkaReadClient>;

/** What a session holds: its client, and whether it was opened in agent mode. */
export interface KafkaSession {
  readonly client: KafkaReadClient;
  /** Opened under a read-only policy: any agent-mode session, whether it is sent statements or not. */
  readonly agentMode: boolean;
}

/** Every read is held to the same bounds. */
const READ_LIMITS: ReadLimits = { resultByteBudget: KAFKA_RESULT_BYTE_BUDGET, cellLimit: KAFKA_CELL_LIMIT };

/** The most rows one read request may ask for, Kafka's own bound, which its statement language states. */
const KAFKA_READ_ROW_LIMIT = 500;

const EMPTY_REQUEST_MESSAGE = 'The editor is empty: write a read request such as {"topic": "orders"}';
const NO_ESTIMATE = "Kafka composes no estimating plan for the agent";
const NO_TIME_LEFT = "The open's deadline passed before the Kafka client was built, so no broker was reached";

/**
 * The forced read of the brokers, failed as a connect timeout once `signal` aborts: the open's signal, or the open's
 * wait (`open`). The read settles on its own later, when the client it runs on is closed, and that late answer is
 * dropped.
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

/**
 * What an agent-mode session answers narrower than the manifest's calls: no source and no panel, since an object's
 * source holds configs, consumer group members and committed offsets, and both panels read the brokers' configs and
 * log directories, none of which agent mode reads. Studio refuses either by name before any call.
 *
 * Every open answers this one value, so each of its objects is frozen as the literal is built: a write to any of them
 * throws, and no session can change what the next open answers.
 */
const AGENT_MODE_REFINEMENT: Refinement = Object.freeze({
  calls: Object.freeze({
    objects: Object.freeze({ source: "not-offered" }),
    monitoring: Object.freeze({ panel: "not-offered" }),
  }),
});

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
 * The call's client narrowed to the agent's reads: a new object holding the Metadata and ListOffsets reads alone, so no
 * other method of the client is reachable from an agent-mode surface, whatever its type says. A platform's own topic
 * is never named to the broker, and never answered when the broker lists it.
 */
function agentClient(client: CallClient): KafkaAgentReadClient {
  const refuseWithheld = (topics: readonly string[]) => {
    if (topics.some(isWithheldKafkaTopic)) {
      throw thrownFailure({ kind: "query", message: KAFKA_AGENT_SENTENCES.platform });
    }
  };
  return {
    metadata: async (topics) => {
      refuseWithheld(topics ?? []);
      const answer = await client.metadata(topics);
      return { ...answer, topics: answer.topics.filter((topic) => !isWithheldKafkaTopic(topic.name)) };
    },
    listTopics: async () => (await client.listTopics()).filter((name) => !isWithheldKafkaTopic(name)),
    offsets: async (topic, at) => {
      refuseWithheld([topic]);
      return client.offsets(topic, at);
    },
  };
}

/**
 * One agent-mode call over the agent's client, stopped at the call's signal as `guarded` is, whose failure is worded
 * by its category alone, its time the call's: its deadline less the moment it started.
 */
async function agentGuarded<T>(
  session: KafkaSession,
  ctx: CallContext,
  operation: (client: KafkaAgentReadClient) => Promise<T>,
): Promise<T> {
  const started = Date.now();
  try {
    return await step(ctx.signal, () => operation(agentClient(callClient(session.client, ctx.signal))));
  } catch (error) {
    throw kafkaAgentFailure(error, ctx.deadline - started) ?? error;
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

/**
 * Opens a session: one client whose connect and request timeouts are the statement timeout the open is handed
 * (`ctx.statementTimeoutMs`), never past the open's time left, or the time left alone where it is handed none, as the
 * legacy provider built its client with its query timeout. The session keeps that client, so its later requests wait
 * the same bound. The forced read is bounded by the same wait as well as by the open's signal.
 */
async function open(createClient: KafkaClientFactory, ctx: OpenContext): Promise<OpenAnswer<KafkaSession>> {
  const budgetMs = ctx.deadline - Date.now();
  if (budgetMs <= 0) throw thrownFailure({ kind: "timeout", message: NO_TIME_LEFT });
  const waitMs = ctx.statementTimeoutMs === undefined ? budgetMs : Math.min(ctx.statementTimeoutMs, budgetMs);
  let options: KafkaConnectionOptions;
  try {
    options = kafkaConnectionOptions(
      { connection: ctx.connection, ...(ctx.tls === undefined ? {} : { tls: ctx.tls }) },
      waitMs,
    );
  } catch (error) {
    throw toThrown(error);
  }
  let client: KafkaReadClient;
  try {
    client = await createClient(options);
  } catch (error) {
    // Nothing was built, so nothing is closed: a Kafka failure answers its kind, anything else surfaces as itself.
    throw toThrown(error);
  }
  try {
    // One forced read of the brokers proves a broker answers the protocol at this address, with this credential,
    // while the user is still looking at the connection form.
    await withinOpen(client.metadata([]), AbortSignal.any([ctx.signal, AbortSignal.timeout(waitMs)]));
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
  const agentMode = ctx.policy.readOnly;
  return { handle: { client, agentMode }, ...(agentMode ? { refine: AGENT_MODE_REFINEMENT } : {}) };
}

/**
 * One read of the agent's closed table, in the order the agent's read always ran: an estimating plan, the reader's
 * refusal and a limit past the row budget are refused before anything is sent; then the read runs over the agent's
 * client under the call's signal, and its answer is the metadata-only projection, refused past the byte budget. Studio
 * sends a read-only execute only to a session opened with `policy.readOnly` and `policy.sendsStatements` both true.
 */
async function readOnlyExecute(
  session: KafkaSession,
  statement: string,
  readOnly: ReadOnlyExecute,
  ctx: CallContext,
): Promise<ExecuteAnswer> {
  if (readOnly.mode !== undefined && readOnly.mode !== "execute") {
    throw providerError("refused-before-send", { message: NO_ESTIMATE, outcome: "not-sent" });
  }
  const reading = readKafkaAgentStatement(statement);
  if (!reading.ok) throw providerError("refused-before-send", { message: reading.message, outcome: "not-sent" });
  if (reading.plan.limit > readOnly.budget.maxRows) throw rowBudgetRefusal(reading.plan.limit, readOnly.budget.maxRows);
  const started = Date.now();
  return agentGuarded(session, ctx, async (client) => {
    const answer = await runKafkaAgentRead(client, reading.plan);
    return kafkaAgentResult(answer, readOnly.budget, Date.now() - started);
  });
}

async function execute(session: KafkaSession, request: ExecuteRequest, ctx: CallContext): Promise<ExecuteAnswer> {
  if (request.readOnly !== undefined) return readOnlyExecute(session, request.statement, request.readOnly, ctx);
  // Empty text is the provider's refusal, before anything else.
  if (request.statement.trim() === "") {
    throw thrownFailure({ kind: "query", message: EMPTY_REQUEST_MESSAGE });
  }
  // The editor's read fetches records, whose cells are stored values: never on an agent-mode session.
  if (session.agentMode) {
    throw providerError("refused-before-send", { message: KAFKA_AGENT_WITHHELD.query, outcome: "not-sent" });
  }
  return guarded(session, ctx, async (client) => {
    const started = Date.now();
    const read = parseReadRequest(request.statement, KAFKA_READ_ROW_LIMIT);
    const outcome = await readMessages(client, read, READ_LIMITS, ctx.signal);
    return toExecuteAnswer(outcome.rows, Date.now() - started, outcome.warnings, outcome.wasLimited);
  });
}

/** The tree of an agent-mode session, read through the agent's client (`agent-surface.ts`). */
async function agentTree(session: KafkaSession, request: TreeRequest, ctx: CallContext): Promise<TreeAnswer> {
  switch (request.action) {
    case "containers":
      return { containers: objects.listContainers() };
    case "count":
      return { counts: await agentGuarded(session, ctx, agentCountObjects) };
    case "list":
      return { objects: await agentGuarded(session, ctx, (client) => agentListObjects(client, request.kind)) };
    case "describe":
      return {
        detail: await agentGuarded(session, ctx, (client) =>
          objects.describeObject(client, request.path, request.kind, KAFKA_AGENT_TOPIC_COLUMNS),
        ),
      };
    case "describeMany":
      return agentGuarded(session, ctx, (client) =>
        objects.describeObjects(client, request.container, request.kind, request.limit, KAFKA_AGENT_TOPIC_COLUMNS),
      );
  }
}

async function tree(session: KafkaSession, request: TreeRequest, ctx: CallContext): Promise<TreeAnswer> {
  if (session.agentMode) return agentTree(session, request, ctx);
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
  if (session.agentMode) return agentGuarded(session, ctx, agentHealth);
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
