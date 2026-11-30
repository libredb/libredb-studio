/**
 * Sparkplug B's provider implementation: the groups, edge nodes and devices a broker carries, read only, in the tree,
 * their metrics as the columns their birth certificates declare, a birth certificate in an object's Source tab, the
 * overview panel and health from the last read, the console's read of metric values, and the agent's metadata-only
 * reads.
 *
 * COMPOSITION AND DELEGATION ONLY. The wire lives in `session.ts` and `encoder.ts`, the read in `read.ts`, the
 * connection's rules in `connection-options.ts`, the tree's answers in `objects.ts`, the console's request and rows in
 * `request.ts` and `results.ts`, the figures in `monitoring.ts`, the agent's reads in `agent-statement.ts` and
 * `agent-read.ts`, and the error kinds in `errors.ts`. What stays here is the session's lifecycle and which read each
 * call makes.
 *
 * READ-ONLY IS STRUCTURAL, NOT A MODE: on a Sparkplug system a publish is an actuation, and the encoder has five
 * packets and no function that writes a PUBLISH, and CONNECT has no parameter for a Will. No host state, no command, no
 * rebirth request and no retained message can be sent.
 *
 * ONE READ FILLS THE TREE. The open is one read, subscribed once, collecting what the broker delivers until one of the
 * read's own budgets ends it; it is both the connection test and the tree, the sources, the overview and health, and
 * the session keeps it. The console's request is a read of its own, with the window it asked for, since a window a user
 * sets has to be the one that runs.
 *
 * EVERY DIAL GOES THROUGH THE CALL'S EGRESS SERVICE. Each read is a fresh socket, dialled at `connection.host` and
 * `connection.port` (the tunnel's local end where Studio opened one) with the lookup `ctx.socketEgress.lookup(host)`
 * answers; a refusal the service raises is passed on unchanged, and a context with no service dials nothing
 * (`session.ts`). The broker's certificate is checked against the tunnel's far end where one carries the connection.
 *
 * A session opened under a read-only policy is an agent-mode session, whether it is sent statements or not. Its open is
 * a handshake that subscribes to nothing, proving the broker answers and accepts the connection, and it answers a
 * refinement that offers no source and no panel, so neither is ever called on it. Its tree stays offered and answers no
 * container and no object, since every level of the tree is an id: its top-level listing carries the reason as
 * `needsConfiguration`, so the agent's grounding says nothing was listed rather than that the plant holds nothing, and
 * describing an object is refused with its reason. On such a session opened to be sent statements, Studio sends every
 * statement as a read-only execute: one read of the agent's closed table of four (`agent-statement.ts`), refused before
 * anything is sent when the reader refuses it, when it asks for an estimating plan, when it names a group other than
 * the one the connection names, or when the call's time left cannot hold a whole window, then one fresh session whose
 * answer is the metadata-only projection with its window and the completeness sentence, refused past the byte budget.
 * A failure there is worded by its kind (`sparkplugAgentFailure`), never by the broker's or the transport's words.
 *
 * Every read is bounded by its own clocks, the window and the read's message and byte budgets, which end it however
 * long the call was given; the read-only execute is bounded by the call's deadline as well. No cancel, no key scan, no
 * maintenance and no pool statistics: a read has no server-side evaluation to stop, and a broker publishes no
 * statistics a subscriber can read.
 */
import type {
  CallContext,
  ExecuteAnswer,
  ExecuteRequest,
  HealthInfo,
  MonitoringPanelAnswer,
  MonitoringPanelRequest,
  ObjectDetail,
  ObjectSourceDocument,
  ObjectSourcePart,
  OpenAnswer,
  OpenContext,
  ProviderImpl,
  ReadOnlyExecute,
  Refinement,
  SourceRequest,
  TreeAnswer,
  TreeRequest,
} from "@libredb/provider-sdk/calls";
import { rowsSource } from "@libredb/provider-sdk/calls";
import { providerError } from "@libredb/provider-sdk/errors";
import {
  runSparkplugAgentRead,
  sparkplugAgentFailure,
  sparkplugAgentResult,
  sparkplugAgentShortBudgetSentence,
} from "./agent-read";
import { readSparkplugAgentStatement } from "./agent-statement";
import { quietPlantCautions } from "./cautions";
import { SPARKPLUG_AGENT_WITHHELD } from "./agent-surface";
import { type SparkplugConnectionRead, sparkplugConnectionRead } from "./connection-options";
import { SPARKPLUG_AGENT_MIN_STATEMENT_MS } from "./constants";
import { SparkplugConnectionError, SparkplugQueryError, toThrown } from "./errors";
import { healthFrom, overviewFrom } from "./monitoring";
import {
  countObjects,
  listEdgeNodes,
  listGroups,
  listObjects,
  livenessSentence,
  objectColumns,
  SPARKPLUG_KINDS,
} from "./objects";
import { dialAndRead, type SparkplugReadOutcome, type SparkplugReadRequest, type SparkplugReader } from "./read";
import { describeScope, parseReadQuery } from "./request";
import { buildRows, describeResult, RESULT_FIELDS } from "./results";
import type { TransportFactory } from "./session";
import type { EdgeNodeState } from "./state";
import { isTlsFailureCode } from "./tls-failure";

/** What a session holds: the read every read starts from, whether it is an agent-mode one, and the last read. */
export interface SparkplugSession {
  readonly base: SparkplugConnectionRead;
  /** Opened under a read-only policy: any agent-mode session, whether it is sent statements or not. */
  readonly agentMode: boolean;
  /** The open's read, which the tree, the sources, the overview and health are drawn from; none on an agent session. */
  last: SparkplugReadOutcome | undefined;
}

const NO_ESTIMATE = "Sparkplug composes no estimating plan for the agent";

/** Decided by the request and the connection's own setting alone, never by what the broker holds. */
const OUTSIDE_GROUP =
  "This connection names one group in its Database field, and an agent read stays inside it: name that group, or read the window, which listens to that group alone. Nothing was sent.";

/**
 * What an agent-mode session answers narrower than the manifest's calls: no source and no panel, since a birth
 * certificate holds metric names and values and the overview reports counts from a read that names ids. Studio refuses
 * each by name before any call. The tree is not withdrawn: it answers no container and no object, with the reason on
 * its top-level listing, so a walk of it reads nothing and says why rather than meeting a refusal.
 *
 * Every open answers this one value, so each of its objects is frozen as the literal is built.
 */
const AGENT_MODE_REFINEMENT: Refinement = Object.freeze({
  calls: Object.freeze({
    objects: Object.freeze({ source: "not-offered" }),
    monitoring: Object.freeze({ panel: "not-offered" }),
  }),
});

/** The read of `session` under `ctx`: the session's, with the call's egress service bound to its lookup. */
function requestFor(session: SparkplugSession, ctx: CallContext, windowSeconds?: number): SparkplugReadRequest {
  const egress = ctx.socketEgress;
  return {
    ...session.base,
    ...(windowSeconds === undefined ? {} : { windowSeconds }),
    ...(egress === undefined ? {} : { lookup: (host: string) => egress.lookup(host) }),
  };
}

/** The last read of an editor session, which its open always made. */
function requireRead(session: SparkplugSession): SparkplugReadOutcome {
  if (session.last === undefined) throw toThrown(new SparkplugQueryError("This Sparkplug connection is not open."));
  return session.last;
}

/**
 * The refusal of an open whose read reached no broker that would take this client, or undefined for a read.
 *
 * A DIAL THAT NEVER OPENED IS NOT AN EMPTY READ. The session reports it as an end reason like any other, which is right
 * for the session: it ran and it stopped. It is wrong here, because a connection that was never made has no tree to
 * show, and a panel drawing "0 rows, ended: dial-failed" reads as a quiet broker rather than a wrong address. The two
 * failures before a session exists, and a socket that answered no CONNACK, are connection failures; the two refusals
 * after it opened are refusals of this read. Everything else, including a broker that closed on us mid-read, IS a read:
 * it has what it saw and why it stopped, so it is kept.
 */
function openRefusal(request: SparkplugReadRequest, outcome: SparkplugReadOutcome): Error | undefined {
  const at = `${request.host}:${request.port}`;
  const code = outcome.refusalCode === undefined ? "" : ` The broker's own reason code was ${outcome.refusalCode}.`;
  if (outcome.endReason === "dial-failed") {
    // A TLS FAILURE IS NOT AN ADDRESS FAILURE. The dial ended before any MQTT byte either way, so the end reason is
    // the same; what differs is what the user has to change, and the runtime's code decides.
    const transport = outcome.transportErrorCode;
    if (transport !== undefined && isTlsFailureCode(transport))
      return new SparkplugConnectionError(
        `${at} presented a certificate Studio does not trust for this host: ` +
          "check the CA certificate under SSL / TLS, and that the certificate names the host set in the " +
          `connection. The runtime's own reason was ${transport}.`,
      );
    return new SparkplugConnectionError(
      `Could not open a connection to ${at}. Nothing was read, so this is ` +
        "not an empty broker: check the address, the port and whether the broker accepts a connection " +
        "from this machine.",
    );
  }
  if (outcome.endReason === "connect-refused")
    return new SparkplugConnectionError(
      `The broker at ${at} refused the connection.${code} The address and the ` +
        "port are right, because a broker answered: what it would not accept is this client.",
    );
  if (outcome.endReason === "wildcards-unavailable")
    return new SparkplugQueryError(
      `The broker at ${at} says it does not accept wildcard subscriptions, ` +
        "and it said so when the connection opened rather than when the subscription was sent. A " +
        "Sparkplug read has no wildcard-free form: the namespace puts the message type at a fixed " +
        "level, so every filter has to cross it. There is no narrower filter to try here.",
    );
  if (outcome.endReason === "subscription-refused")
    return new SparkplugQueryError(
      `The broker at ${at} accepted the connection and refused every ` +
        `subscription, so nothing could be read.${code} This is NOT a quiet plant. Brokers commonly ` +
        "refuse the widest filters and grant narrower ones, so naming one group rather than reading " +
        "every group is the first thing to try.",
    );
  // A SOCKET THAT OPENED IS NOT A BROKER THAT ANSWERED: the CONNACK is the only evidence that anything there speaks
  // MQTT, so a read that never saw one is a connection failure rather than an empty plant.
  if (outcome.handshook === false)
    return new SparkplugConnectionError(
      `${at} accepted a connection and then answered nothing: no CONNACK arrived ` +
        `in ${Math.round((outcome.elapsedMs ?? request.windowSeconds * 1000) / 1000)} seconds. Something is ` +
        "listening on this port, but it is not answering MQTT: check that this is the broker's MQTT port " +
        "rather than its web or metrics port, and that the port does not require TLS.",
    );
  return undefined;
}

async function open(reader: SparkplugReader, ctx: OpenContext): Promise<OpenAnswer<SparkplugSession>> {
  let base: SparkplugConnectionRead;
  try {
    base = sparkplugConnectionRead({
      connection: ctx.connection,
      ...(ctx.tls === undefined ? {} : { tls: ctx.tls }),
      ...(ctx.tunnelFarEnd === undefined ? {} : { tunnelFarEnd: ctx.tunnelFarEnd }),
    });
  } catch (error) {
    throw toThrown(error);
  }
  const agentMode = ctx.policy.readOnly;
  const session: SparkplugSession = { base, agentMode, last: undefined };
  const request = requestFor(session, ctx);
  // On an agent-mode session the open is a handshake that subscribes to nothing: it proves the broker answers and
  // accepts the connection, and holds no id, since every agent read is a fresh session of its own.
  const outcome = await read(reader, agentMode ? { ...request, filters: [], handshakeOnly: true } : request);
  const refusal = openRefusal(request, outcome);
  if (refusal !== undefined) throw toThrown(refusal);
  if (agentMode) return { handle: session, refine: AGENT_MODE_REFINEMENT };
  session.last = outcome;
  // The quiet-plant caution where the window passed in silence (./cautions), which Test Connection shows.
  const cautions = quietPlantCautions(outcome);
  return cautions.length > 0 ? { handle: session, cautions } : { handle: session };
}

/** One read, its package failure thrown as the contract's kind and anything else as itself. */
async function read(reader: SparkplugReader, request: SparkplugReadRequest): Promise<SparkplugReadOutcome> {
  try {
    return await reader(request);
  } catch (error) {
    throw toThrown(error);
  }
}

/**
 * One read of the agent's closed table, in the order the legacy provider ran it: an estimating plan, the reader's
 * refusal, a group outside the connection's own and a time left too short for a window are refused before anything is
 * sent; then the read is one fresh session, and its answer the metadata-only projection, refused past the byte budget.
 * Studio sends a read-only execute only to a session opened with `policy.readOnly` and `policy.sendsStatements` both
 * true.
 */
async function readOnlyExecute(
  session: SparkplugSession,
  statement: string,
  readOnly: ReadOnlyExecute,
  ctx: CallContext,
  reader: SparkplugReader,
): Promise<ExecuteAnswer> {
  if (readOnly.mode !== undefined && readOnly.mode !== "execute") {
    throw providerError("refused-before-send", { message: NO_ESTIMATE, outcome: "not-sent" });
  }
  const reading = readSparkplugAgentStatement(statement);
  if (!reading.ok) throw providerError("refused-before-send", { message: reading.message, outcome: "not-sent" });
  const group = session.base.groupId;
  if (reading.plan.op !== "window" && group !== "" && reading.plan.group !== group) {
    throw providerError("refused-before-send", { message: OUTSIDE_GROUP, outcome: "not-sent" });
  }
  const started = Date.now();
  const timeLeftMs = ctx.deadline - started;
  if (timeLeftMs < SPARKPLUG_AGENT_MIN_STATEMENT_MS) {
    throw providerError("refused-before-send", {
      message: sparkplugAgentShortBudgetSentence(timeLeftMs),
      outcome: "not-sent",
    });
  }
  try {
    const answer = await runSparkplugAgentRead(requestFor(session, ctx), reading.plan, timeLeftMs, reader);
    return sparkplugAgentResult(answer, readOnly.budget, Date.now() - started);
  } catch (error) {
    throw sparkplugAgentFailure(error, timeLeftMs) ?? toThrown(error);
  }
}

/**
 * The console's read: one JSON read request, parsed before anything is read, so a refused request costs nothing, then
 * a fresh read with the window it asked for, its rows every cell text or null, and two sentences, what the read was and
 * what it could not answer, since a row count alone reads as a total. A read carries its own budgets, so the host's
 * page is not applied and there is no page two.
 */
async function consoleRead(
  session: SparkplugSession,
  statement: string,
  ctx: CallContext,
  reader: SparkplugReader,
): Promise<ExecuteAnswer> {
  const started = Date.now();
  let query: ReturnType<typeof parseReadQuery>;
  try {
    query = parseReadQuery(statement);
  } catch (error) {
    throw toThrown(error);
  }
  requireRead(session);
  const outcome = await read(reader, requestFor(session, ctx, query.seconds));
  const rows = buildRows(outcome.state, query, outcome.unresolved ?? []);
  const positional = rows.map((row) =>
    RESULT_FIELDS.map((field) => (row as unknown as Record<string, unknown>)[field]),
  );
  return {
    results: [
      rowsSource(
        RESULT_FIELDS.map((name) => ({ name })),
        positional,
        positional.length,
      ),
    ],
    executionTimeMs: Date.now() - started,
    pageApplied: false,
    warnings: [{ message: describeScope(query) }, { message: describeResult(outcome.state, rows, outcome.endReason) }],
  };
}

async function execute(
  session: SparkplugSession,
  request: ExecuteRequest,
  ctx: CallContext,
  reader: SparkplugReader,
): Promise<ExecuteAnswer> {
  if (request.readOnly !== undefined) return readOnlyExecute(session, request.statement, request.readOnly, ctx, reader);
  if (session.agentMode) {
    throw providerError("refused-before-send", { message: SPARKPLUG_AGENT_WITHHELD.query, outcome: "not-sent" });
  }
  return consoleRead(session, request.statement, ctx, reader);
}

/** One object's detail: the metrics its birth certificate declared, and no index or foreign key, since it has none. */
function detailOf(read: SparkplugReadOutcome, path: readonly string[], kind: string): ObjectDetail {
  return { path, columns: objectColumns(read.state, path, kind), indexes: [], foreignKeys: [] };
}

/** The caller's bound on a bulk describe, said as the reason its batch is short. */
function callerBoundReason(limit: number): string {
  return `the bulk column read was bounded at ${limit} object${limit === 1 ? "" : "s"} by its caller`;
}

/**
 * The tree of an agent-mode session: no container and no object, and the count of every kind zero, since every level of
 * the tree is an id. The top-level listing carries why as `needsConfiguration` (clause C-61), so the agent's grounding
 * marks every kind unlisted with that sentence and says nothing was listed, never that the plant holds nothing; a
 * listing below the top level may carry no reason. Describing an object is refused with its reason.
 */
function agentTree(request: TreeRequest): TreeAnswer {
  switch (request.action) {
    case "containers":
      return request.parent === undefined
        ? { containers: [], needsConfiguration: SPARKPLUG_AGENT_WITHHELD.inventory }
        : { containers: [] };
    case "count":
      return { counts: { [SPARKPLUG_KINDS.node]: { count: 0 }, [SPARKPLUG_KINDS.device]: { count: 0 } } };
    case "list":
      return { objects: [] };
    case "describe":
    case "describeMany":
      throw providerError("query", { message: SPARKPLUG_AGENT_WITHHELD.tree });
  }
}

async function tree(session: SparkplugSession, request: TreeRequest): Promise<TreeAnswer> {
  if (session.agentMode) return agentTree(request);
  const last = requireRead(session);
  switch (request.action) {
    case "containers": {
      const parent = request.parent;
      if (parent === undefined || parent.length === 0) return { containers: listGroups(last.state) };
      if (parent.length === 1) return { containers: listEdgeNodes(last.state, parent[0] as string) };
      return { containers: [] };
    }
    case "count":
      return { counts: countObjects(last.state, request.container) };
    case "list":
      return { objects: listObjects(last.state, request.container, request.kind) };
    case "describe":
      return { detail: detailOf(last, request.path, request.kind) };
    case "describeMany": {
      const objects = listObjects(last.state, request.container, request.kind);
      const limit = request.limit;
      const chosen = limit === undefined ? objects : objects.slice(0, limit);
      const details = chosen.map((object) => detailOf(last, object.path, request.kind));
      if (limit === undefined || objects.length <= limit) return { details };
      return { details, truncated: { limit, reason: callerBoundReason(limit) } };
    }
  }
}

/**
 * What this read can say about the node's liveness, as a part of its own rather than a flag.
 *
 * IT IS PROSE BECAUSE THE SHORT FORM IS THE MISLEADING ONE. The tree carries a short status for the two notable cases,
 * and a reader meeting "not seen in this read" needs the rest of it: a node that published nothing during the window
 * and has a stored certificate looks exactly like one that is running and quiet.
 */
function livenessPartFor(node: EdgeNodeState | undefined): ObjectSourcePart[] {
  if (node === undefined) return [];
  // `text` and not `json`: this part is a sentence for a reader, not a document to parse.
  return [
    {
      id: "liveness",
      label: "Liveness",
      text: livenessSentence(node),
      language: "text",
      form: "complete",
      origin: "rendered",
    },
  ];
}

/**
 * The decoded birth certificate the definitions came from, as JSON, with its origin.
 *
 * The origin is part of the document rather than a footnote: a stored certificate's values are birth-time values,
 * which the specification states outright, and a reader who cannot see which copy they are looking at will read them
 * as current.
 */
async function source(session: SparkplugSession, request: SourceRequest): Promise<ObjectSourceDocument> {
  const { path, kind } = request;
  const state = requireRead(session).state;
  const node = state.all().find((one) => one.groupId === path[0] && one.edgeNodeId === path[1]);
  const birth = kind === SPARKPLUG_KINDS.device ? node?.devices.get(path[path.length - 1] ?? "") : node?.birth;
  if (birth === undefined)
    return {
      path,
      kind,
      parts: [
        {
          id: "birth",
          label: "Birth certificate",
          unavailable:
            "No birth certificate for this object was seen in this read. A certificate is published at " +
            "QoS 0 and not retained, so a reader that subscribed after it was published gets none from a " +
            "broker that does not store them, and an aware broker had none stored.",
        },
        ...livenessPartFor(node),
      ],
    };
  return {
    path,
    kind,
    parts: [
      {
        id: "birth",
        label: "Birth certificate",
        text: JSON.stringify(
          {
            origin: birth.origin,
            bdSeq: birth.bdSeq ?? null,
            payloadTimestamp: birth.payloadTimestamp ?? null,
            metrics: birth.metrics,
          },
          null,
          2,
        ),
        language: "json",
        // Complete as a certificate: this is the whole decoded message, not an excerpt of one.
        form: "complete",
        origin: birth.origin === "stored" ? "stored" : "rendered",
      },
      ...livenessPartFor(node),
    ],
  };
}

async function panel(session: SparkplugSession, request: MonitoringPanelRequest): Promise<MonitoringPanelAnswer> {
  // The declaration offers the overview panel alone, and the host sends no other.
  if (request.panel !== "overview") throw new Error(`Sparkplug B offers no ${request.panel} panel`);
  return { overview: overviewFrom(requireRead(session)) };
}

async function health(session: SparkplugSession): Promise<HealthInfo> {
  if (session.agentMode) throw providerError("query", { message: SPARKPLUG_AGENT_WITHHELD.health });
  return healthFrom(requireRead(session));
}

/**
 * The implementation, dialling the broker over TCP or TLS, or over `openTransport` where a test hands one: the seam
 * the tests replay a broker's recorded bytes through, so the CONNECT, the framing, the decoder, the fold and the rows
 * are the product's and not a copy.
 */
export function sparkplugProviderImpl(openTransport?: TransportFactory): ProviderImpl<SparkplugSession> {
  return sparkplugProviderOver((request) => dialAndRead(request, openTransport));
}

/**
 * The implementation over `reader`, the one function every read goes through: the product's is `dialAndRead`, and a
 * test hands one that answers a read's outcome as given, so the record's handling of an outcome no scripted broker can
 * produce on cue (a dial that failed with a given code, a read that never answers) is the product's.
 */
export function sparkplugProviderOver(reader: SparkplugReader): ProviderImpl<SparkplugSession> {
  return {
    open: (ctx) => open(reader, ctx),
    close: async (session) => {
      session.last = undefined;
    },
    health: (session) => health(session),
    console: { execute: (session, request, ctx) => execute(session, request, ctx, reader) },
    objects: {
      tree: (session, request) => tree(session, request),
      source: (session, request) => source(session, request),
    },
    monitoring: { panel: (session, request) => panel(session, request) },
  };
}
