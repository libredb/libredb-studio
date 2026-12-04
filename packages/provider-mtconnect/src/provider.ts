/**
 * MTConnect's provider implementation (#1722): one agent's device model, its current values, its buffer of recent
 * observations and its assets, read only, over the agent's REST interface.
 *
 * COMPOSITION AND DELEGATION ONLY. The route table is `routes.ts`, everything refused before a socket opens is
 * `guard.ts`, the one request is `client.ts`, the XML is `xml.ts`, the device model is `model.ts`, a row is `rows.ts`,
 * the connection's address and TLS `connection-options.ts`, the bounds `limiter.ts`, and the agent's read
 * `agent-statement.ts`, `agent-read.ts`, `agent-withheld.ts` and `agent-surface.ts`. What stays here is which read
 * each call makes, on which session, under which permit and deadline, and how its refusals leave the record.
 *
 * READ ONLY WHATEVER A POLICY SAYS: the client offers one operation, a GET of a route from a closed table, and there
 * is no method argument or body parameter anywhere in it (the editor write path's proof in the manifest names the
 * table). That is the shape rather than a setting, and it has to be, because MEASURED on the pinned agent with
 * `AllowPut = true` the agent's own Swagger grows from 15 operations to 39, among them a PUT that sets an observation.
 *
 * A SESSION IS ONE OPEN: its endpoint, its transport, the device model and the buffer's window it read, and its
 * limiter, one request at a time per session over the one table `mtconnectProviderImpl` builds, four per process and
 * a queue of 64, since Studio's host builds the implementation once per process.
 *
 * EVERY SOCKET GOES THROUGH THE OPEN'S EGRESS SERVICE: the session's one transport resolves its host through the
 * lookup the open's service answered, and an open without the service is refused by name before any transport is
 * built (`egress.ts`). A refusal of the service reaches the caller as the very object.
 *
 * TIME IS THE CALL'S DEADLINE, in whole seconds as a legacy query timeout was: the permit wait and every request of a
 * call end with it, and the call's own signal ends the call at its exact deadline. A call with under half a second
 * left sends nothing: the agent read answers its time budget's refusal, every other call the transport's timeout. A
 * session whose open was handed a statement timeout keeps it, and every call but the agent read waits it instead of the
 * time left, as the legacy provider's query timeout bounded every request.
 *
 * AGENT MODE. A session opened under a read-only policy reads only the device model when it opens, refuses the console,
 * health and the overview with their reasons (`agent-surface.ts`), and withholds the agent's adapter connections from
 * the tree (`agent-withheld.ts`). One opened to be sent statements under it answers the read-only execute: one request
 * line, read by `agent-statement.ts` and refused before anything is sent when it is not one of the nine GET routes,
 * then run by `agent-read.ts` against the agent's device model read fresh for that read.
 */
import {
  type CallContext,
  type Container,
  type DatabaseObject,
  type DatabaseOverview,
  type ExecuteAnswer,
  type ExecuteRequest,
  type HealthInfo,
  type KindCount,
  type MonitoringPanelAnswer,
  type MonitoringPanelRequest,
  type ObjectDetail,
  type ObjectDetailBatch,
  type ObjectSourceDocument,
  type OpenAnswer,
  type OpenContext,
  type ProviderImpl,
  type ReadOnlyExecute,
  type SourceRequest,
  sparseRowsSource,
  type TreeAnswer,
  type TreeRequest,
} from "@libredb/provider-sdk/calls";
import { createTextTransport, type TextTransport, type TextTransportOptions } from "@libredb/provider-sdk/net";
import {
  agentFailure,
  MTCONNECT_AGENT_FAILURE_SENTENCES,
  type MtconnectAgentReader,
  type MtconnectAgentResult,
  mtconnectAgentResult,
  runMtconnectAgentRead,
} from "./agent-read";
import { readMtconnectAgentStatement } from "./agent-statement";
import { MTCONNECT_AGENT_WITHHELD } from "./agent-surface";
import { itemWithheld } from "./agent-withheld";
import { headerOf, type MtcAnswer, type MtcClientOptions, MtcClientError, readObservations, readOnce } from "./client";
import { type MtcEndpoint, mtconnectEndpoint } from "./connection-options";
import { requireEgress } from "./egress";
import { DatabaseConfigError, QueryError, RefusedBeforeSendError, TimeBudgetRefusal, toThrown } from "./errors";
import { guardRequestLine, type MtcGuardOptions, MtcRefusal, type MtcRequest, type MtcWindow } from "./guard";
import { createEngineTable, type EngineTable, type ProviderLimiter, providerLimiter } from "./limiter";
import { indexMtconnectModel, type MtcModel, modelIsCurrent } from "./model";
import type { MtconnectAgentBudget } from "./read-only-budget";
import type { MtcOp } from "./routes";
import { buildRow, type MtcRow, rowsFromAssets, rowsFromModel, sortRows } from "./rows";
import { MTCONNECT_FAILURES, MtconnectTransportFailure } from "./transport-failures";
import type { MtcElement, MtcObservation } from "./xml";

/** How the record builds its transport: the SDK's text transport, unless a test hands a recording one. */
export type MtcTransportFactory = (options: TextTransportOptions) => TextTransport;

/**
 * The seams the implementation is built over. Studio's host passes none, so the record builds the SDK's text
 * transport, its own default: no other module names the transport factory (seam-guard.test.ts holds it).
 */
export interface MtconnectSeams {
  readonly createTransport?: MtcTransportFactory;
}

/**
 * The rows one editor read answers at most, and the number a reader is refused against.
 *
 * CHOSEN, NOT MEASURED, and said so rather than dressed as a measurement. What IS measured is what
 * bounds it: `current` is about 164 bytes an observation, so ten thousand rows is about 1.6 MB of
 * answer, an order below the byte caps in `client.ts`; and the richest model measured answers 478
 * observations, so the cap is more than twenty times the largest real answer and still bounds a
 * generated one. No agent was found whose useful read needs more, and none was measured that does.
 *
 * EXPORTED so a test can bind the NUMBER and not only the mechanism. The guard takes `rowCap` as an
 * argument, which is right - the bound belongs to the read - but every unit test passed its own
 * literal, so the default this provider actually sends was held by nothing: the constant could have
 * become 1 and the suite would have stayed green while every reader got one row.
 */
export const ROW_CAP = 10_000;

/**
 * One permit per session, measured rather than chosen.
 *
 * MEASURED on the pinned agent: while a 300 alternative `path` ran in a loop, the median of
 * `sample?count=1` on the same agent rose from 1.4 ms to 74.1 ms. The agent serves the machine's own
 * clients too, so this bound is about not degrading the shop floor's monitoring rather than about
 * our own latency.
 */
export const MTC_LIMITS = Object.freeze({
  /** MEASURED: the 1.4 ms to 74.1 ms figure above. One request at a time per session; two sessions on one agent each hold their own. */
  perProvider: 1,
  /** CHOSEN: four agents read at once from one Studio, which is a load on this process rather than on any agent. */
  perEngine: 4,
  /** CHOSEN: a queue deeper than this is a reader waiting longer than they will tolerate anyway. */
  queueDepth: 64,
});

/**
 * The read whose Header carries the BUFFER's sequence window, which is not the health read.
 *
 * A Header reports the window of the ANSWER rather than of the buffer wherever the request narrows
 * it, and three keys narrow it in three different ways. MEASURED on the pinned agent at schema
 * versions 1.3, 1.7 and 2.0, against the same buffer in each:
 *
 * - `count` POSITIVE: `nextSequence` is the sequence after the FIRST returned observation.
 *   `/sample?count=1` answered `nextSequence="2"` at all three versions while the buffer's own next
 *   was 7955. `firstSequence` and `lastSequence` stayed the buffer's own.
 * - `count` NEGATIVE: `nextSequence` is one below the oldest returned observation, measured at 145
 *   where the buffer's next was 147.
 * - `to` given: `firstSequence` becomes the request's own `from` rather than the buffer's start.
 * - `/current`, with or without `path`: `nextSequence` is `lastSequence + 1`, the buffer's own, at
 *   all three versions. A `path` filter narrows the observations and not the window (measured at 927
 *   bytes against 4825 for the whole document), so a filter here is a size choice and not a
 *   correctness one; no filter is used, because a path that fits one device model does not fit
 *   another.
 *
 * Reading the window from `/sample?count=1` is what the legacy provider shipped with, and it refused every
 * `at` and every `from` above 2, telling the reader the agent's next sequence number was 2 when the
 * agent itself answered the same request with 200. `/probe` cannot be the source either: MEASURED,
 * it carries no sequence attribute at all.
 */
const MTCONNECT_WINDOW_REQUEST = "/current";

/**
 * Fields of `HealthInfo` an agent cannot answer are reported as unknown rather than as a number,
 * following the MQTT provider. MEASURED: the Header carries `instanceId`, `bufferSize`,
 * `firstSequence`, `lastSequence` and `nextSequence`, and nothing about connections, uptime or
 * storage. `activeConnections` is the one optional field, so it is omitted rather than guessed.
 */
export const MTCONNECT_HEALTH_UNKNOWN = "unknown";

/** The kinds under a device, as the manifest's object model states them; every device holds all three. */
export const MTCONNECT_KINDS = Object.freeze(["dataitem", "condition", "asset"]);

/** The columns of an observation answer with no row. */
const OBSERVATION_FIELDS = Object.freeze([
  "device",
  "component",
  "dataItemId",
  "name",
  "category",
  "type",
  "value",
  "units",
  "timestamp",
  "sequence",
]);

/** Studio's own refusal of an estimating plan on the agent's statement path, made before anything is sent. */
const NO_ESTIMATE = "MTConnect composes no estimating plan for the agent";

/** What one open holds. */
export interface MtcSession {
  readonly origin: MtcEndpoint["origin"];
  readonly pathPrefix: string;
  readonly transport: TextTransport;
  readonly limiter: ProviderLimiter;
  /** Opened under a read-only policy: the console, health and the overview are refused, adapter connections withheld. */
  readonly agentProfile: boolean;
  /**
   * The statement timeout the session's open was handed, which every later read of the session waits, as the legacy
   * provider's query timeout bounded every request; absent where the open was handed none.
   */
  readonly statementTimeoutMs?: number;
  model: MtcModel | undefined;
  window: MtcWindow | undefined;
}

/**
 * The options a typed request line is read with, as a function so the three things it carries can be
 * asserted without a socket.
 *
 * MEASURED, and this is why it is not inline: with `window` set to `undefined` where this is built,
 * every one of the 202 legacy tests stayed green. The guard's window rules are tested, but with a
 * window the TEST supplies; that the provider hands over the window it read from the agent's own
 * Header was held by nothing, and without it `from`, `to` and `count` stop being checked against the
 * buffer that exists and start being checked against no buffer at all.
 */
export function guardOptionsFor(session: Pick<MtcSession, "window">, model: MtcModel): MtcGuardOptions {
  return {
    window: session.window,
    rowCap: ROW_CAP,
    knownDevices: new Set(model.devices.flatMap((device) => [device.name, device.uuid])),
  };
}

/**
 * The time a call has left, in whole seconds as a legacy query timeout was, so a sentence that names it names a whole
 * number of seconds; never below 0. The call's own signal still ends the call at its exact deadline.
 */
export function callTimeMs(ctx: CallContext): number {
  return Math.max(0, Math.round((ctx.deadline - Date.now()) / 1_000) * 1_000);
}

/** A deadline of `ms` joined with the call's own signal, which also ends when the caller goes. */
function deadlineSignal(ms: number, ctx: CallContext): AbortSignal {
  return AbortSignal.any([AbortSignal.timeout(ms), ctx.signal]);
}

/** The transport's own timeout, raised before anything is sent for a call that has no time left. */
function noTimeLeft(): MtconnectTransportFailure {
  return new MtconnectTransportFailure("timeout", "The request did not finish within its time limit");
}

/**
 * EVERY REFUSAL LEAVES THE RECORD AS THE QUERY KIND, and that is a correctness rule rather than a style one (#1722).
 *
 * `MtcClientError` (`client.ts`) and `MtcRefusal` (`guard.ts`) keep their own classes, so their tests address them by
 * name, and are converted here, at the edge, to the package's `QueryError`, which `toThrown` hands Studio as the
 * contract's query kind with the sentence unchanged. A refusal thrown as a plain `Error` would reach Studio as a defect
 * of the package, and the sentence it carries would never reach the reader.
 */
export function asQueryError(error: unknown): unknown {
  if (error instanceof MtcRefusal || error instanceof MtcClientError) return new QueryError(error.message);
  return error;
}

/** `error` as the record throws it. */
function thrown(error: unknown): unknown {
  return toThrown(asQueryError(error));
}

/** The client options of one call: the permit wait and every request end with `signal`. */
function clientOptions(session: MtcSession, signal: AbortSignal): MtcClientOptions {
  return {
    origin: session.origin,
    pathPrefix: session.pathPrefix,
    transport: session.transport,
    withPermit: async (run) => {
      // The limiter's own API: a ticket is acquired and released, so the permit is held for exactly the request and
      // released whatever the request does.
      const ticket = await session.limiter.acquire(signal);
      try {
        return await run();
      } finally {
        ticket.release();
      }
    },
    signal,
  };
}

/**
 * The client options of one call that is not the agent read, with no request sent when no time is left. The permit
 * wait and every request end at the statement timeout the session's open was handed, or at the call's time left where
 * it was handed none, and at the call's own signal.
 */
function callOptions(session: MtcSession, ctx: CallContext): MtcClientOptions {
  const ms = callTimeMs(ctx);
  if (ms === 0) throw noTimeLeft();
  return clientOptions(session, deadlineSignal(session.statementTimeoutMs ?? ms, ctx));
}

/**
 * The Header of the read that reports the BUFFER's window rather than an answer's (`MTCONNECT_WINDOW_REQUEST`).
 */
async function readWindow(session: MtcSession, options: MtcClientOptions): Promise<MtcWindow> {
  const answer = await readOnce(options, guardRequestLine(MTCONNECT_WINDOW_REQUEST, { rowCap: ROW_CAP }));
  const header = headerOf(answer.root);
  const window: MtcWindow = {
    instanceId: header.instanceId ?? "",
    firstSequence: BigInt(header.firstSequence ?? "1"),
    lastSequence: BigInt(header.lastSequence ?? "1"),
    nextSequence: BigInt(header.nextSequence ?? "1"),
    bufferSize: BigInt(header.bufferSize ?? "0"),
  };
  session.window = window;
  return window;
}

/** One read of `/probe`, indexed. */
async function probeModel(options: MtcClientOptions): Promise<MtcModel> {
  const answer = await readOnce(options, guardRequestLine("/probe", { rowCap: ROW_CAP }));
  const model = indexMtconnectModel(answer.root);
  if (model === undefined) {
    throw new QueryError("This address answered a document that is not an MTConnect device model.");
  }
  return model;
}

/**
 * The device model, read once and held.
 *
 * MEASURED: re-reading `probe` costs 2,918,819 bytes and a 70 ms median on a 500 device model, so
 * holding it is a requirement rather than an optimisation. It is read again only when the Header's
 * `instanceId` changes. An agent-mode session holds the model it read when it opened and reads no window: its tree is
 * that model, and every agent read reads the model again for itself.
 */
async function heldModel(session: MtcSession, options: MtcClientOptions): Promise<MtcModel> {
  if (session.agentProfile) {
    session.model ??= await probeModel(options);
    return session.model;
  }
  const window = session.window ?? (await readWindow(session, options));
  if (session.model !== undefined && modelIsCurrent(session.model, { instanceId: window.instanceId })) {
    return session.model;
  }
  session.model = await probeModel(options);
  return session.model;
}

/**
 * Guard a reader's request line, and give a `window` refusal ONE second chance against a window
 * read again.
 *
 * The window is read at the open and held, and an agent's buffer does not stand still. MEASURED on
 * the compose fixture, whose device sends an observation every ten seconds: a session opened
 * while the agent's next sequence was 339 refused `at=341` twelve seconds later with "past the
 * agent's next sequence number of 339", and the same agent answered that request with 200. The
 * refusal was true when the window was read and false when it was used.
 *
 * A refusal is still a refusal: a sequence genuinely past the buffer is refused after the second
 * read, with the number the agent reports now rather than the one it reported at the open. The
 * refresh is tried ONCE and never in a loop, so a reader who asks for a far future sequence pays
 * one extra read rather than one per refusal.
 *
 * Only `window` is retried. Every other refusal is about the request line itself, which a new
 * window cannot change.
 */
async function guardAgainstLiveWindow(
  text: string,
  session: MtcSession,
  model: MtcModel,
  options: MtcClientOptions,
): Promise<MtcRequest> {
  try {
    return guardRequestLine(text, guardOptionsFor(session, model));
  } catch (error) {
    if (!(error instanceof MtcRefusal) || error.code !== "window") throw error;
    await readWindow(session, options);
    return guardRequestLine(text, guardOptionsFor(session, model));
  }
}

/**
 * An agent's error document, turned into one sentence.
 *
 * The error is read by its TYPE, never by the HTTP status. MEASURED: cppagent answers 400 for
 * OUT_OF_RANGE where the 2.5.0 text gives 404, and SOURCE: MTConnect.NET answers 404 for the same
 * condition, so the status says only that an error happened. Both document shapes are read: the
 * typed elements of schema 2.6 and later, and the legacy `<Errors><Error errorCode=...>`.
 */
function sentenceFor(root: MtcElement): string {
  const errors = root.children.find((child) => child.name === "Errors");
  const first = errors?.children[0];
  if (first === undefined) return "The agent answered an error document with no error in it.";
  const code = first.attributes.errorCode ?? first.name;
  const message = first.children.find((child) => child.name === "ErrorMessage")?.text ?? first.text;
  return message === "" ? `The agent refused this read (${code}).` : `${message} (${code})`;
}

/** One editor result: keyed rows, their columns, the time and whether the row cap cut it. */
interface MtcResult {
  readonly rows: readonly Readonly<Record<string, unknown>>[];
  readonly fields: readonly string[];
  readonly executionTime: number;
  readonly capped: boolean;
  readonly warnings?: readonly { readonly message: string }[];
}

/**
 * probe, assets and asset as rows. Each is a document rather than a stream of observations, so
 * each has columns of its own: the model's columns come from `probe` and the asset's from the
 * asset element, and neither shares the observation row's shape.
 */
function rowsOfDocument(
  root: MtcElement,
  op: Exclude<MtcOp, "sample" | "current">,
  model: MtcModel,
  device?: string,
): Record<string, unknown>[] {
  if (op === "probe") return rowsFromModel(model, device).map((row) => ({ ...row }));
  return rowsFromAssets(root).map((row) => ({
    assetId: row.assetId,
    type: row.type,
    deviceUuid: row.deviceUuid,
    timestamp: row.timestamp,
    removed: row.removed,
    hash: row.hash,
    ...row.attributes,
  }));
}

/**
 * One editor request line, read and refused before anything is sent: a refusal from phase 0 is the provider's own
 * sentence, named by its rule; a `window` refusal is read against a window read again first, because the buffer moves
 * while a session is open. An observation route is walked and stopped at the row cap, and whether the cap stopped it
 * is the result's `capped`, which the answer carries as `boundApplied`: a bounded read that looks whole is the one
 * failure this provider's own rules say it must not have.
 */
async function editorRead(session: MtcSession, text: string, options: MtcClientOptions): Promise<MtcResult> {
  const model = await heldModel(session, options);
  const started = Date.now();
  const request = await guardAgainstLiveWindow(text, session, model, options);
  if (request.op === "sample" || request.op === "current") {
    const rows: MtcRow[] = [];
    const walk = await readObservations(options, request, ROW_CAP, (observation: MtcObservation) => {
      const row = buildRow(observation, model);
      if (row !== undefined) rows.push(row);
    });
    if (walk.agentError !== undefined) throw new QueryError(sentenceFor(walk.agentError));
    const sorted = sortRows(rows);
    return {
      rows: sorted.map((row) => ({ ...row })),
      fields: sorted.length === 0 ? OBSERVATION_FIELDS : Object.keys(sorted[0] as MtcRow),
      executionTime: Date.now() - started,
      capped: walk.capped,
    };
  }
  const answer = await readOnce(options, request);
  if (answer.isError) throw new QueryError(sentenceFor(answer.root));
  const rows = rowsOfDocument(answer.root, request.op, model, request.params.device);
  return {
    rows,
    fields: rows.length === 0 ? [] : Object.keys(rows[0] as Record<string, unknown>),
    executionTime: Date.now() - started,
    capped: false,
  };
}

/**
 * One result as the contract carries it: one positional result over the keyed rows, each row read by the result's
 * columns; its warnings and its time. The result states sparse rows: an observation answers only the members the agent
 * wrote for it, so a member a row lacks, or holds as `undefined`, is an absent cell, which Studio leaves out of the row
 * it answers as the legacy provider's rows lacked it, and a member a row holds as null stays a null. A result the row
 * cap cut is `boundApplied`, as the legacy bridge answered its `pagination.wasLimited`.
 */
export function answerOf(result: MtcResult | MtconnectAgentResult): ExecuteAnswer {
  const fields = result.fields;
  return {
    results: [
      sparseRowsSource(
        fields.map((name) => ({ name })),
        result.rows.map((row) => fields.map((field) => (Object.hasOwn(row, field) ? row[field] : undefined))),
        result.rows.length,
      ),
    ],
    warnings: (result.warnings ?? []).map((warning) => ({ message: warning.message })),
    executionTimeMs: result.executionTime,
    pageApplied: false,
    ...("capped" in result && result.capped ? { boundApplied: true as const } : {}),
  };
}

/**
 * The open: the connection's rules, the egress service, the transport, then one read. An agent-mode session reads the
 * device model and nothing else, so the plan mode that grounds on it reads the model alone; any other session reads
 * the buffer's window from `/current`, whose root element is `MTConnectStreams` in every schema version from 1.3 to
 * 2.8, so it proves an MTConnect agent is answering. The read waits the statement timeout the open is handed
 * (`ctx.statementTimeoutMs`), or the time left where it is handed none, and never past the deadline; the session keeps
 * that statement timeout for its later calls (`callOptions`). A transport that was built is closed on a failure.
 */
async function open(seams: MtconnectSeams, table: EngineTable, ctx: OpenContext): Promise<OpenAnswer<MtcSession>> {
  let transport: TextTransport | undefined;
  try {
    const egress = requireEgress(ctx.socketEgress);
    const endpoint = mtconnectEndpoint({
      connection: ctx.connection,
      ...(ctx.tls === undefined ? {} : { tls: ctx.tls }),
      ...(ctx.tunnelFarEnd === undefined ? {} : { tunnelFarEnd: ctx.tunnelFarEnd }),
    });
    const ms = callTimeMs(ctx);
    if (ms === 0) throw noTimeLeft();
    transport = (seams.createTransport ?? createTextTransport)({
      origin: endpoint.origin,
      tls: endpoint.tls,
      maxSockets: 1,
      headers: {},
      lookup: (host) => egress.lookup(host),
      failures: MTCONNECT_FAILURES,
      // RabbitMQ's settings, for the reasons MEASURED there and here: a 101 is refused at once, and an unreachable
      // host is reported. A link-local address is refused by Studio's egress service on every package call.
      refusesUpgrade: true,
      reportsUnreachable: true,
      requestHeaderNames: ["accept"],
    });
    const session: MtcSession = {
      origin: endpoint.origin,
      pathPrefix: endpoint.pathPrefix,
      transport,
      limiter: providerLimiter(table),
      agentProfile: ctx.policy.readOnly,
      ...(ctx.statementTimeoutMs === undefined ? {} : { statementTimeoutMs: ctx.statementTimeoutMs }),
      model: undefined,
      window: undefined,
    };
    // The statement timeout the open is handed bounds the permit wait and the read, as the legacy query timeout did;
    // the open's own signal still ends both at its deadline. Handed none, the read waits the time left.
    const read = clientOptions(session, deadlineSignal(ctx.statementTimeoutMs ?? ms, ctx));
    if (session.agentProfile) await heldModel(session, read);
    else await readWindow(session, read);
    return { handle: session };
  } catch (error) {
    transport?.close();
    throw thrown(error);
  }
}

/** One surface call, leaving as the record throws. */
async function surfaceCall<T>(
  session: MtcSession,
  ctx: CallContext,
  work: (options: MtcClientOptions) => Promise<T>,
): Promise<T> {
  try {
    return await work(callOptions(session, ctx));
  } catch (error) {
    throw thrown(error);
  }
}

/** A reading an agent-mode session does not take, refused with its reason before anything is sent. */
function withheld(sentence: string): never {
  throw toThrown(new QueryError(sentence));
}

/**
 * One console execute. A read-only request is the agent's read; a plain request on an agent-mode session is refused
 * before anything is sent; any other is the editor's read. The manifest honours no `params` and no page, and an
 * MTConnect request line has no placeholder, so neither is read.
 */
async function execute(session: MtcSession, request: ExecuteRequest, ctx: CallContext): Promise<ExecuteAnswer> {
  if (request.readOnly !== undefined) return readOnlyExecute(session, request.statement, request.readOnly, ctx);
  if (session.agentProfile) throw toThrown(new RefusedBeforeSendError(MTCONNECT_AGENT_WITHHELD.query));
  return answerOf(await surfaceCall(session, ctx, (options) => editorRead(session, request.statement, options)));
}

/**
 * One agent read (the read-only execute): an estimating plan, and a request line the reader refuses or whose `count`
 * passes the row budget, are refused before anything is sent. The read then reads the device model and sends the
 * request, both on this session's one permit and within the call's time in whole seconds, and its answer is refused
 * past the row, byte or time budget rather than cut. A failure is worded by its category, never in the agent's text.
 */
async function readOnlyExecute(
  session: MtcSession,
  statement: string,
  readOnly: ReadOnlyExecute,
  ctx: CallContext,
): Promise<ExecuteAnswer> {
  try {
    if (readOnly.mode !== undefined && readOnly.mode !== "execute") throw new RefusedBeforeSendError(NO_ESTIMATE);
    const reading = readMtconnectAgentStatement(statement, { rowCap: readOnly.budget.maxRows });
    if (!reading.ok) throw new RefusedBeforeSendError(reading.message);
    const budget: MtconnectAgentBudget = {
      statementTimeoutMs: callTimeMs(ctx),
      maxResultRows: readOnly.budget.maxRows,
      maxResultBytes: readOnly.budget.maxBytes,
    };
    const ms = budget.statementTimeoutMs;
    if (ms === 0) throw new TimeBudgetRefusal(MTCONNECT_AGENT_FAILURE_SENTENCES.deadline(ms));
    const signal = deadlineSignal(ms, ctx);
    const options = clientOptions(session, signal);
    const reader: MtconnectAgentReader = {
      read: (request) => readOnce(options, request),
      stream: (request, onObservation) => readObservations(options, request, Number.MAX_SAFE_INTEGER, onObservation),
    };
    const started = Date.now();
    try {
      const answer = await runMtconnectAgentRead(reader, statement, budget);
      return answerOf(mtconnectAgentResult(answer, budget, Date.now() - started));
    } catch (error) {
      throw agentFailure(error, signal.aborted, ms);
    }
  } catch (error) {
    throw toThrown(error);
  }
}

/**
 * The data items of one device the tree lists. On an agent-mode session the agent's adapter connections are left out
 * (`agent-withheld.ts`), since their ids carry the adapter's network address.
 */
function deviceItems(session: MtcSession, model: MtcModel, device: string) {
  return [...model.items.values()].filter(
    (item) => item.deviceName === device && !(session.agentProfile && itemWithheld(item)),
  );
}

/** The objects of one kind under one device. The container's shape is the host's (`checkTreeRequest`). */
function listObjects(session: MtcSession, model: MtcModel, container: readonly string[], kind: string) {
  const device = container[0] as string;
  if (session.agentProfile && kind === "asset") throw new QueryError(MTCONNECT_AGENT_WITHHELD.assets);
  const wanted = deviceItems(session, model, device).filter((item) =>
    kind === "condition" ? item.category === "CONDITION" : item.category !== "CONDITION",
  );
  return wanted.map(
    (item): DatabaseObject => ({
      path: [device, item.dataItemId],
      name: item.name === undefined ? item.dataItemId : `${item.componentPath}/${item.name}`,
      kind,
    }),
  );
}

/** What a data item says about itself: its value, its timestamp and its sequence. */
function describeObject(session: MtcSession, model: MtcModel, path: readonly string[]): ObjectDetail {
  const id = path[path.length - 1] as string;
  const item = model.items.get(id);
  if (item === undefined) throw new QueryError(`This agent's model holds no data item ${id}.`);
  if (session.agentProfile && itemWithheld(item)) throw new QueryError(MTCONNECT_AGENT_WITHHELD.withheldItem);
  return {
    path,
    columns: [
      { name: "value", type: item.units ?? "text", nullable: true, isPrimary: false },
      { name: "timestamp", type: "timestamp", nullable: false, isPrimary: false },
      { name: "sequence", type: "integer", nullable: false, isPrimary: true },
    ],
    indexes: [],
    foreignKeys: [],
  };
}

/**
 * One tree request. The containers are the agent's devices; the counts and lists are read from the device model;
 * the container path's shape, one level exactly, is checked by Studio's host before the record is called.
 */
function tree(session: MtcSession, request: TreeRequest, ctx: CallContext): Promise<TreeAnswer> {
  return surfaceCall(session, ctx, async (options): Promise<TreeAnswer> => {
    const model = await heldModel(session, options);
    switch (request.action) {
      case "containers":
        return {
          containers: model.devices.map(
            (device): Container => ({ path: [device.name], name: device.name, level: 0, kinds: [...MTCONNECT_KINDS] }),
          ),
        };
      case "count": {
        const items = deviceItems(session, model, request.container[0] as string);
        const counts: Record<string, KindCount> = {
          dataitem: { count: items.filter((item) => item.category !== "CONDITION").length },
          condition: { count: items.filter((item) => item.category === "CONDITION").length },
          // The editor's tree draws no asset under a device; on an agent-mode session that none is Studio's figure,
          // not the agent's, so the count answers its reason.
          asset: session.agentProfile ? { unavailable: MTCONNECT_AGENT_WITHHELD.assets } : { count: 0 },
        };
        return { counts };
      }
      case "list":
        return { objects: listObjects(session, model, request.container, request.kind) };
      case "describe":
        return { detail: describeObject(session, model, request.path) };
      case "describeMany": {
        const objects = listObjects(session, model, request.container, request.kind);
        const cap = request.limit ?? objects.length;
        const details = objects.slice(0, cap).map((object) => describeObject(session, model, object.path));
        const batch: ObjectDetailBatch =
          objects.length > cap
            ? { details, truncated: { limit: cap, reason: "the batch limit this read was given" } }
            : { details };
        return batch;
      }
    }
  });
}

/**
 * One asset's document, which is the only object this provider has a document for (Studio's host refuses a Source
 * request for a kind with no source before the record is called).
 *
 * The text is the agent's own answer rather than a re-render of the parsed tree, so `origin` can
 * say `stored`: an asset is a document the plant holds, and reordered attributes or re-indented
 * lines would not be it. The request goes through the same guard a typed request line does, so an
 * asset id that the guard would refuse is refused here in the same words.
 */
function source(session: MtcSession, request: SourceRequest, ctx: CallContext): Promise<ObjectSourceDocument> {
  const { path, kind } = request;
  const assetId = path[path.length - 1];
  if (assetId === undefined || assetId === "") {
    return Promise.reject(toThrown(new DatabaseConfigError(`This path names no asset: ${JSON.stringify(path)}.`)));
  }
  return surfaceCall(session, ctx, async (options) => {
    const answer: MtcAnswer = await readOnce(
      options,
      guardRequestLine(`/asset/${encodeURIComponent(assetId)}`, { rowCap: ROW_CAP }),
    );
    if (answer.isError) throw new QueryError(sentenceFor(answer.root));
    return {
      path,
      kind,
      parts: [
        {
          id: "asset",
          label: "Asset",
          text: answer.text,
          language: "xml",
          // Complete: the answer holds the whole asset document, and there is no second half.
          form: "complete",
          origin: "stored",
          edit: {
            offered: false,
            reason: "This provider sends GET requests only, so no document can be submitted back.",
          },
        },
      ],
    };
  });
}

/**
 * Health: the Header of a fresh window read. A field the agent cannot answer reads "unknown" rather than a number,
 * following the MQTT provider. `activeConnections` is the one optional field, so it is omitted rather than guessed:
 * MEASURED, the Header carries the instance, the buffer size and the sequence window and nothing about connections,
 * uptime or storage.
 */
async function health(session: MtcSession, ctx: CallContext): Promise<HealthInfo> {
  if (session.agentProfile) withheld(MTCONNECT_AGENT_WITHHELD.health);
  return surfaceCall(session, ctx, async (options) => {
    await readWindow(session, options);
    return {
      databaseSize: MTCONNECT_HEALTH_UNKNOWN,
      cacheHitRatio: MTCONNECT_HEALTH_UNKNOWN,
      slowQueries: [],
      activeSessions: [],
    };
  });
}

/** The overview panel, the one the manifest offers: the model's data items and the buffer in observations. */
async function panel(
  session: MtcSession,
  request: MonitoringPanelRequest,
  ctx: CallContext,
): Promise<MonitoringPanelAnswer> {
  if (request.panel !== "overview") {
    // The host sends only a panel the manifest offers, so another one is a defect of the caller.
    throw new Error(`The MTConnect package offers no ${request.panel} panel.`);
  }
  if (session.agentProfile) withheld(MTCONNECT_AGENT_WITHHELD.overview);
  const overview = await surfaceCall(session, ctx, async (options): Promise<DatabaseOverview> => {
    const model = await heldModel(session, options);
    const window = await readWindow(session, options);
    return {
      version: "unknown",
      uptime: "unknown",
      maxConnections: 0,
      databaseSize: `${window.bufferSize} observations buffered`,
      tableCount: model.items.size,
      indexCount: 0,
    };
  });
  return { overview };
}

/**
 * The implementation over `seams`, the SDK's text transport unless a test hands a recording one. Studio's host calls
 * this once, through the package's entry, so its limiter table is one per process.
 */
export function mtconnectProviderImpl(seams: MtconnectSeams = {}): ProviderImpl<MtcSession> {
  const built: MtconnectSeams = { ...seams };
  const table = createEngineTable(MTC_LIMITS);
  return {
    open: (ctx) => open(built, table, ctx),
    close: async (session) => session.transport.close(),
    health: (session, ctx) => health(session, ctx),
    console: { execute: (session, request, ctx) => execute(session, request, ctx) },
    objects: {
      tree: (session, request, ctx) => tree(session, request, ctx),
      source: (session, request, ctx) => source(session, request, ctx),
    },
    monitoring: { panel: (session, request, ctx) => panel(session, request, ctx) },
  };
}
