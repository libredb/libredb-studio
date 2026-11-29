/**
 * MQTT's provider implementation (#1635): a broker's topic tree, read only, in the Keys panel, a topic's last message in
 * its Source tab, the overview panel and health from the last read, and the agent's metadata-only reads.
 *
 * COMPOSITION AND DELEGATION ONLY. The wire lives in `session.ts`, `encoder.ts` and `valve.ts`, the connection's rules
 * in `connection-options.ts` and `plaintext.ts`, the Keys panel's page in `key-scan.ts`, a topic's source in
 * `objects.ts`, the figures in `monitoring.ts`, the agent's reads in `agent-statement.ts` and `agent-read.ts`, and the
 * error kinds in `errors.ts`. What stays here is the session's lifecycle and which read each call makes.
 *
 * READ-ONLY IS STRUCTURAL, NOT A MODE: the encoder has five packets and no function that writes a PUBLISH, CONNECT has
 * no parameter for a Will, and the valve re-checks every outbound byte before it reaches the socket.
 *
 * ONE READ FILLS THE PANEL. The open is one read, subscribed once, collecting what the broker delivers until one of the
 * read's own budgets ends it; it is both the connection test and the tree the Keys panel draws, and the session keeps
 * it. A first page whose pattern is the one served last is a refresh and reads the broker again, replacing the read
 * held; a first page with a changed pattern narrows the read held and opens no connection; so opening a connection
 * costs one read, and two reads are never merged into one tree. A topic's source is a second read subscribed to that
 * one topic, the only read that keeps a payload.
 *
 * EVERY DIAL GOES THROUGH THE CALL'S EGRESS SERVICE. Each read is a fresh socket, dialled at `connection.host` and
 * `connection.port` (the tunnel's local end where Studio opened one) with the lookup `ctx.socketEgress.lookup(host)`
 * answers; a refusal the service raises is passed on unchanged, and a context with no service dials nothing
 * (`session.ts`). The broker's certificate is checked against the tunnel's far end where one carries the connection.
 *
 * A session opened under a read-only policy is an agent-mode session, whether it is sent statements or not. Its open is
 * a handshake that subscribes to nothing, proving the broker answers and accepts the credentials, and it answers a
 * refinement that offers no source, no key scan and no panel, so none is ever called on it. On such a session opened to
 * be sent statements, Studio sends every statement as a read-only execute: one read of the agent's closed table of two
 * (`agent-statement.ts`), refused before anything is sent when the reader refuses it, when it asks for an estimating
 * plan, or when the call's time left cannot hold a whole window, then one fresh session whose answer is the
 * metadata-only projection with its window and the completeness sentence, refused past the byte budget. A failure there
 * is worded by its kind (`mqttAgentFailure`), never by the broker's or the transport's words.
 *
 * Every read is bounded by its own clocks, the dial's and the window's, which end it however long the call was given;
 * the read-only execute is bounded by the call's deadline as well. No cancel, no tree, no maintenance and no pool
 * statistics: a read has no server-side evaluation to stop, and a broker publishes no listing, count or statistics.
 */
import type {
  CallContext,
  ExecuteAnswer,
  ExecuteRequest,
  HealthInfo,
  KeyScanAnswer,
  KeyScanRequest,
  MonitoringPanelAnswer,
  MonitoringPanelRequest,
  ObjectSourceDocument,
  OpenAnswer,
  OpenContext,
  ProviderImpl,
  ReadOnlyExecute,
  Refinement,
  SourceRequest,
} from "@libredb/provider-sdk/calls";
import { providerError } from "@libredb/provider-sdk/errors";
import {
  MQTT_AGENT_MIN_STATEMENT_MS,
  mqttAgentFailure,
  mqttAgentResult,
  mqttAgentShortBudgetSentence,
  runMqttAgentRead,
} from "./agent-read";
import { readMqttAgentStatement } from "./agent-statement";
import { MQTT_AGENT_WITHHELD } from "./agent-surface";
import { type MqttConnectionOptions, mqttConnectionOptions } from "./connection-options";
import { MqttConfigError, MqttQueryError, toThrown } from "./errors";
import { mqttKeyScanPage } from "./key-scan";
import { healthFrom, overviewFrom } from "./monitoring";
import { mqttSourceDocument } from "./objects";
import { type MqttReadOutcome, type MqttSessionOptions, type MqttTransportFactory, readTopics } from "./session";

/** What a session holds: the options every read starts from, whether it is an agent-mode one, and the last read. */
export interface MqttSession {
  readonly options: MqttConnectionOptions;
  /** Opened under a read-only policy: any agent-mode session, whether it is sent statements or not. */
  readonly agentMode: boolean;
  /** The last read, which the Keys panel's page, the overview and health are drawn from; none on an agent session. */
  last: MqttReadOutcome | undefined;
  /** The pattern of the last first page served from `last`, or undefined before the open's read was served. */
  servedPattern: string | undefined;
}

const NO_ESTIMATE = "MQTT composes no estimating plan for the agent";

const NO_CONSOLE =
  "This version reads a broker through the Keys panel. There is no query text to send: MQTT has no query " +
  "language, and no command that lists topics.";

/**
 * What an agent-mode session answers narrower than the manifest's calls: no source, no key scan and no panel, since a
 * topic's source reads its payload, the Keys panel lists topic names, and the overview reports a count from a read that
 * names topics. Studio refuses each by name before any call.
 *
 * Every open answers this one value, so each of its objects is frozen as the literal is built.
 */
const AGENT_MODE_REFINEMENT: Refinement = Object.freeze({
  calls: Object.freeze({
    objects: Object.freeze({ source: "not-offered", keyScan: "not-offered" }),
    monitoring: Object.freeze({ panel: "not-offered" }),
  }),
});

/**
 * The options of one read on `session` under `ctx`: the session's, the call's egress service and the transport the
 * implementation was built over, if any.
 */
function readOptions(
  session: MqttSession,
  ctx: CallContext,
  openTransport: MqttTransportFactory | undefined,
): MqttSessionOptions {
  const egress = ctx.socketEgress;
  return {
    ...session.options,
    ...(egress === undefined ? {} : { lookup: (host: string) => egress.lookup(host) }),
    ...(openTransport === undefined ? {} : { openTransport }),
  };
}

/** One read, its package failure thrown as the contract's kind and anything else as itself. */
async function read(options: MqttSessionOptions): Promise<MqttReadOutcome> {
  try {
    return await readTopics(options);
  } catch (error) {
    throw toThrown(error);
  }
}

/** The last read of an editor session, which its open always made. */
function requireRead(session: MqttSession): MqttReadOutcome {
  if (session.last === undefined) throw toThrown(new MqttQueryError("This MQTT connection is not open."));
  return session.last;
}

async function open(
  openTransport: MqttTransportFactory | undefined,
  ctx: OpenContext,
): Promise<OpenAnswer<MqttSession>> {
  let options: MqttConnectionOptions;
  try {
    options = mqttConnectionOptions({
      connection: ctx.connection,
      ...(ctx.tls === undefined ? {} : { tls: ctx.tls }),
      ...(ctx.tunnelFarEnd === undefined ? {} : { tunnelFarEnd: ctx.tunnelFarEnd }),
    });
  } catch (error) {
    throw toThrown(error);
  }
  const agentMode = ctx.policy.readOnly;
  const session: MqttSession = { options, agentMode, last: undefined, servedPattern: undefined };
  if (agentMode) {
    await read({ ...readOptions(session, ctx, openTransport), handshakeOnly: true });
    return { handle: session, refine: AGENT_MODE_REFINEMENT };
  }
  session.last = await read(readOptions(session, ctx, openTransport));
  return { handle: session };
}

/**
 * One read of the agent's closed table, in the order the legacy provider ran it: an estimating plan, the reader's
 * refusal and a time left too short for a window are refused before anything is sent; then the read is one fresh
 * session, and its answer the metadata-only projection, refused past the byte budget. Studio sends a read-only execute
 * only to a session opened with `policy.readOnly` and `policy.sendsStatements` both true.
 */
async function readOnlyExecute(
  session: MqttSession,
  statement: string,
  readOnly: ReadOnlyExecute,
  ctx: CallContext,
  openTransport: MqttTransportFactory | undefined,
): Promise<ExecuteAnswer> {
  if (readOnly.mode !== undefined && readOnly.mode !== "execute") {
    throw providerError("refused-before-send", { message: NO_ESTIMATE, outcome: "not-sent" });
  }
  const reading = readMqttAgentStatement(statement);
  if (!reading.ok) throw providerError("refused-before-send", { message: reading.message, outcome: "not-sent" });
  const started = Date.now();
  const timeLeftMs = ctx.deadline - started;
  if (timeLeftMs < MQTT_AGENT_MIN_STATEMENT_MS) {
    throw providerError("refused-before-send", {
      message: mqttAgentShortBudgetSentence(timeLeftMs),
      outcome: "not-sent",
    });
  }
  try {
    const answer = await runMqttAgentRead(readOptions(session, ctx, openTransport), reading.plan, timeLeftMs);
    return mqttAgentResult(answer, readOnly.budget, Date.now() - started);
  } catch (error) {
    throw mqttAgentFailure(error, timeLeftMs) ?? toThrown(error);
  }
}

async function execute(
  session: MqttSession,
  request: ExecuteRequest,
  ctx: CallContext,
  openTransport: MqttTransportFactory | undefined,
): Promise<ExecuteAnswer> {
  if (request.readOnly !== undefined) {
    return readOnlyExecute(session, request.statement, request.readOnly, ctx, openTransport);
  }
  if (session.agentMode) {
    throw providerError("refused-before-send", { message: MQTT_AGENT_WITHHELD.query, outcome: "not-sent" });
  }
  throw toThrown(new MqttQueryError(NO_CONSOLE));
}

/**
 * The read a page is drawn from: the open's read the first time, and a new read on every refresh after.
 *
 * A broker has no cursor, so every walk is one page and a first page is the only request that can mean "read the
 * broker again". Studio holds every cursor to the shape's decimal spelling, and this walk answers only "0".
 */
async function readForPage(
  session: MqttSession,
  request: KeyScanRequest,
  ctx: CallContext,
  openTransport: MqttTransportFactory | undefined,
): Promise<MqttReadOutcome> {
  const held = requireRead(session);
  if (request.cursor !== "0") return held;
  const pattern = request.pattern ?? "";
  if (session.servedPattern !== pattern) {
    session.servedPattern = pattern;
    return held;
  }
  const fresh = await read(readOptions(session, ctx, openTransport));
  session.last = fresh;
  return fresh;
}

async function keyScan(
  session: MqttSession,
  request: KeyScanRequest,
  ctx: CallContext,
  openTransport: MqttTransportFactory | undefined,
): Promise<KeyScanAnswer> {
  const page = await readForPage(session, request, ctx, openTransport);
  return mqttKeyScanPage(page.topics, request, {
    scope: page.scope,
    endReason: page.endReason,
    provenLoss: page.provenLoss,
    ...(page.endCode === undefined ? {} : { endCode: page.endCode }),
  });
}

/**
 * A topic's payload, read on demand rather than held: the tree needs addresses, and holding every payload is what
 * makes a reader slow enough for a broker to start dropping messages on its behalf.
 */
async function source(
  session: MqttSession,
  request: SourceRequest,
  ctx: CallContext,
  openTransport: MqttTransportFactory | undefined,
): Promise<ObjectSourceDocument> {
  const topic = request.path[request.path.length - 1] ?? "";
  // MQTT 5.0 section 4.7.3: a topic name is at least one character, and an empty filter here would read `#`.
  if (topic === "") throw toThrown(new MqttConfigError("A topic name is at least one character long."));
  const answer = await read({ ...readOptions(session, ctx, openTransport), filter: topic, keepPayloadFor: topic });
  return mqttSourceDocument(request.path, request.kind, answer.topics.get(topic));
}

async function panel(session: MqttSession, request: MonitoringPanelRequest): Promise<MonitoringPanelAnswer> {
  // The declaration offers the overview panel alone, and the host sends no other.
  if (request.panel !== "overview") throw new Error(`MQTT offers no ${request.panel} panel`);
  return { overview: overviewFrom(requireRead(session)) };
}

async function health(session: MqttSession): Promise<HealthInfo> {
  if (session.agentMode) throw providerError("query", { message: MQTT_AGENT_WITHHELD.health });
  return healthFrom(requireRead(session));
}

/**
 * The implementation, dialling the broker over TCP or TLS, or over `openTransport` where a test hands one: the seam
 * the tests replay a broker's recorded bytes through, so the CONNECT, the framing, the inbound limit and the decoder
 * are the product's and not a copy.
 */
export function mqttProviderImpl(openTransport?: MqttTransportFactory): ProviderImpl<MqttSession> {
  return {
    open: (ctx) => open(openTransport, ctx),
    close: async (session) => {
      session.last = undefined;
      session.servedPattern = undefined;
    },
    health: (session) => health(session),
    console: { execute: (session, request, ctx) => execute(session, request, ctx, openTransport) },
    objects: {
      source: (session, request, ctx) => source(session, request, ctx, openTransport),
      keyScan: (session, request, ctx) => keyScan(session, request, ctx, openTransport),
    },
    monitoring: { panel: (session, request) => panel(session, request) },
  };
}
