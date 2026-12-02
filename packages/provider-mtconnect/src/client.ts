/**
 * The client seam: one operation, a GET of a route from the closed table (MT-S1).
 *
 * There is no method argument and no body parameter anywhere in this module. That is the shape the
 * read-only promise rests on, and it rests on the shape rather than on a setting because MEASURED
 * on the pinned agent with `AllowPut = true` the agent's own Swagger grows from 15 operations to
 * 39, among them a PUT that sets an observation and a POST that injected a Fault which `/current`
 * then served like any other observation.
 *
 * What this module composes: the route table (`routes.ts`), the phase 0 guard (`guard.ts`), the
 * SDK's text transport, and the reader (`xml.ts`). It adds four rules of its own, each from a
 * measurement.
 *
 * ONE REQUEST AT A TIME PER AGENT. MEASURED on the pinned agent: while a 300 alternative `path` ran
 * in a loop, the median of `sample?count=1` on the same agent rose from 1.4 ms to 74.1 ms, a factor
 * of 51, with a worst case of 169.9 ms. That is not a latency budget question. The agent serves the
 * machine's own clients, so a careless read from Studio degrades the shop floor's own monitoring.
 *
 * THE REQUEST HAS AN 8 KiB CEILING AND CROSSING IT IS SILENT. MEASURED with a raw socket: a request
 * whose whole header block was 8,153 bytes was answered, and one of 8,216 bytes got no answer at
 * all, the agent writing zero bytes and closing the connection. The limit is on the header block
 * rather than on the path, so this module budgets the whole request target and leaves room for the
 * headers. There is no error document in that case, so the sentence the user reads
 * comes from here.
 *
 * CAPS ARE IN BYTES. MEASURED across four models: `current` is about 164 bytes an observation and
 * `probe` about 110 bytes a data item on a generated model and 190 on the richer demo one. Bytes per
 * observation hold steady across a factor of a hundred in model size while bytes per data item move
 * with how rich the model is, so a cap counted in rows is quietly wrong on a rich model.
 *
 * A NON MTCONNECT ANSWER GETS OUR OWN SENTENCE. MEASURED through a reverse proxy: a 401 came back as
 * `text/html`, nginx's own page, not as an `MTConnectError`. A provider that parses every non 200
 * answer as an error document gets nothing from it, so the root element is checked and anything else
 * is named here. This holds whether or not authentication is ever offered, because a
 * proxy can answer with HTML for a 401, a 403, a 502 or a maintenance page.
 */
import { endpointUrl, type HttpOrigin, type TextTransport } from "@libredb/provider-sdk/net";
import { MTC_REQUEST_HEADER_BUDGET_BYTES, type MtcOp } from "./routes";
import type { MtcRequest } from "./guard";
import {
  MTC_XML_REFUSAL_OWNER,
  readMtconnectXml,
  streamMtconnectObservations,
  type MtcElement,
  type MtcObservation,
  type MtcXmlRefusal,
  type StudioRefusal,
} from "./xml";
import { MTC_XML_BOUNDS } from "./xml-bounds";
import { DatabaseConfigError } from "./errors";

/** The four roots an MTConnect answer can have. Anything else is not an agent answering. */
const MTCONNECT_ROOTS = new Set(["MTConnectDevices", "MTConnectStreams", "MTConnectAssets", "MTConnectError"]);

/**
 * The byte cap of each route.
 *
 * `probe` and `current` are unpaged and grow with the model, so their caps are sized from the
 * measured constants with room for a model several times the largest one measured: the 500 device
 * model answered `probe` in 2,918,819 bytes and `current` in 4,355,514. `sample` is bounded by its
 * `count` as well, and the whole buffer of a default agent measured 19,072,397 bytes, which is past
 * every cap here on purpose: no read asks for the whole buffer.
 */
export const MTC_BYTE_CAPS = Object.freeze({
  probe: 12 * 1024 * 1024,
  current: 16 * 1024 * 1024,
  sample: 8 * 1024 * 1024,
  assets: 8 * 1024 * 1024,
  asset: 2 * 1024 * 1024,
} satisfies Record<MtcOp, number>);

/** Headers the provider sends. `identity` is what the transport asks for in any case. */
const REQUEST_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  accept: "application/xml",
});

/**
 * Room left for the request line and the headers the transport adds, inside the 8 KiB block.
 *
 * CHOSEN, NOT MEASURED, and the measurement beside it is what makes the size defensible rather than
 * the number itself: the transport's own header block on this provider's requests is about 160 bytes
 * (`GET`, the host, `accept: application/xml`, `accept-encoding: identity`, `connection`), so 512 is
 * about three times what the headers take and leaves 7,680 bytes for the route and its parameters.
 */
const HEADER_OVERHEAD_BYTES = 512;

/** The route and parameter budget the two constants above leave, which is what a request is held to. */
export const MTC_TARGET_BUDGET_BYTES = MTC_REQUEST_HEADER_BUDGET_BYTES - HEADER_OVERHEAD_BYTES;

/**
 * What a read can fail WITH, and every member is produced somewhere in this file.
 *
 * `"capped"` used to be here and was never thrown: a measurement of the union found it declared,
 * never constructed in `src`, and never read outside the tests. It was the fossil of a decision
 * that went the other way - a row cap is not a FAILURE, because the observations that did arrive
 * are good, so `readObservations` reports it as part of a successful return and the provider puts
 * it on `pagination.wasLimited`. A union member nothing can produce is worse than no member at
 * all: a reader counting the failure modes counts one that cannot happen, and a handler written
 * for it is dead on the day it is written.
 */
export type MtcClientFailure = "request-too-long" | "not-mtconnect" | "unreadable" | "refused-by-rule";

export class MtcClientError extends Error {
  constructor(
    readonly failure: MtcClientFailure,
    message: string,
  ) {
    super(message);
    this.name = "MtcClientError";
  }
}

/** The refusal of a URL the SDK's endpoint joiner will not build, which names no part of the request. */
const refuseUrl = (message: string): Error => new DatabaseConfigError(message);

/** The request target the provider will send, built from typed parts and never by joining strings. */
export function buildTarget(origin: HttpOrigin, pathPrefix: string, request: MtcRequest): string {
  const segments = request.route.template.split("/").map((segment) => {
    const name = /^\{([A-Za-z0-9_]+)\}$/.exec(segment);
    return name === null ? segment : encodeURIComponent(request.params[name[1]] ?? "");
  });
  const prefix = pathPrefix.endsWith("/") ? pathPrefix.slice(0, -1) : pathPrefix;
  const pathname = `${prefix}/${segments.join("/")}`;
  const params = new URLSearchParams();
  // Declaration order, so that one request has one spelling and a captured request can be compared.
  for (const key of Object.keys(request.route.query)) {
    const value = request.query[key];
    if (value !== undefined) params.append(key, value);
  }
  const url = endpointUrl(origin, pathname, refuseUrl, params.toString() === "" ? undefined : params);

  // The ceiling is on the whole header block, so the target is measured against a budget that
  // leaves room for the request line and the headers rather than against 8 KiB directly.
  const target = url.slice(url.indexOf(origin.host) + origin.host.length);
  const targetBytes = new TextEncoder().encode(target).length;
  const budget = MTC_TARGET_BUDGET_BYTES;
  if (targetBytes > budget) {
    throw new MtcClientError(
      "request-too-long",
      // Studio's budget, and the measurement it was sized from, told apart: the ceiling was
      // measured on one agent (2.8.0.3, with a raw socket), so the sentence reports that
      // measurement rather than asserting what the reader's own agent will do.
      `Studio refuses to send this request: it is ${targetBytes} bytes of route and parameters, past the ${MTC_TARGET_BUDGET_BYTES} bytes it budgets for a request target. The budget comes from a measurement: the agent measured here (2.8.0.3) answered a request whose header block was 8,153 bytes and gave no answer at all to one of 8,216, closing the connection without writing an error document. Shorten the path or ask for fewer rows.`,
    );
  }
  return url;
}

/** What one read gives back: the parsed document, or the agent's own error document. */
export interface MtcAnswer {
  readonly status: number;
  readonly root: MtcElement;
  /** True where the root is `MTConnectError`, so the caller reads the typed or legacy error shape. */
  readonly isError: boolean;
  readonly bytes: number;
  /**
   * The answer AS THE AGENT WROTE IT, which is what an asset's Source tab shows.
   *
   * Kept rather than re-rendered from the tree, so the document a reader sees is the agent's own
   * bytes and its `origin` can honestly say `stored`: a re-render would reorder attributes, drop
   * the prolog and re-indent, and none of that is the asset the plant holds. It is bounded by the
   * same byte cap the read was, and `asset` is the smallest of them at 2 MiB.
   */
  readonly text: string;
}

/**
 * What Studio refuses by its own rule, in the words an operator can act on.
 *
 * One clause per reason `MTC_XML_REFUSAL_OWNER` marks `studio`, because "doctype" is our word and
 * not a fault anybody can look up in their agent. Each bound names its own figure, so the sentence
 * says what was crossed rather than that something was.
 *
 * `satisfies` ON THE LITERAL, not an annotation on the binding, and the difference is a whole
 * direction of drift. MEASURED by flipping each of the sixteen ownership entries: with
 * `const STUDIO_RULE: Record<StudioRefusal, string> = Object.freeze({...})`, only the five
 * `document -> studio` flips failed to compile, because a MISSING clause is an error while an
 * EXTRA one is not - an annotated binding whose value comes back from `Object.freeze` is no
 * longer a fresh object literal, so excess-property checking never runs on it. The other eleven
 * flips, every `studio -> document`, left a clause for a reason no longer marked `studio` and
 * compiled silently. `satisfies` applies to the literal itself, so both directions are errors.
 */
const STUDIO_RULE = Object.freeze({
  doctype:
    "it carries a DOCTYPE declaration, and Studio refuses one before any parsing so that a DTD is never expanded and an external entity is never fetched",
  "entity-declaration":
    "it declares an entity, and Studio refuses one before any parsing so that nothing is expanded or fetched",
  entity:
    "it uses an entity beyond the five XML predefines and numeric character references, and Studio resolves nothing outside the document",
  comment:
    "it carries an XML comment, which Studio refuses: no agent measured so far sends one, and a named refusal is how we hear about an agent that does",
  "processing-instruction": "it carries a processing instruction after the root element opened, which Studio refuses",
  "too-deep": `it nests deeper than Studio's bound of ${MTC_XML_BOUNDS.maxDepth} elements`,
  "too-many-elements": `it holds more than Studio's bound of ${MTC_XML_BOUNDS.maxElements.toLocaleString("en-US")} elements`,
  "too-many-attributes": `one element carries more than Studio's bound of ${MTC_XML_BOUNDS.maxAttributes} attributes`,
  "name-too-long": `a name is longer than Studio's bound of ${MTC_XML_BOUNDS.maxNameLength} characters`,
  "text-too-long": `one element's text is longer than Studio's bound of ${MTC_XML_BOUNDS.maxTextLength.toLocaleString("en-US")} characters`,
  "attribute-too-long": `one attribute value is longer than Studio's bound of ${MTC_XML_BOUNDS.maxAttributeLength.toLocaleString("en-US")} characters`,
} satisfies Record<StudioRefusal, string>);

/**
 * The sentence for a reader refusal, written from WHO refused.
 *
 * It used to be one sentence for all sixteen reasons - "The answer could not be read as an
 * MTConnect document (doctype)" - which blames the agent for eleven refusals that are Studio's own
 * rule applied to a well-formed document. An operator reading that takes our rule to their vendor.
 */
/** Whether this reason is one Studio refuses by its own rule, narrowed from the table itself. */
const isStudioRule = (reason: MtcXmlRefusal): reason is StudioRefusal => MTC_XML_REFUSAL_OWNER[reason] === "studio";

function readerRefusal(reason: MtcXmlRefusal, status: number, contentType: string | null): MtcClientError {
  const answered = `The agent answered ${status}${contentType === null ? "" : ` with ${contentType}`}.`;
  if (isStudioRule(reason)) {
    const rule = STUDIO_RULE[reason];
    return new MtcClientError(
      "refused-by-rule",
      `Studio refused this answer: ${rule}. The document itself may be perfectly good MTConnect - this is Studio's rule, not a fault in the agent. ${answered}`,
    );
  }
  return new MtcClientError(
    "unreadable",
    `The answer is not readable XML (${reason}), so it could not be read as an MTConnect document. ${answered}`,
  );
}

function assertMtconnect(status: number, contentType: string | null, text: string): MtcElement {
  const read = readMtconnectXml(new Uint8Array(new TextEncoder().encode(text)));
  if (!read.ok) {
    throw readerRefusal(read.reason, status, contentType);
  }
  if (!MTCONNECT_ROOTS.has(read.root.name)) {
    throw new MtcClientError(
      "not-mtconnect",
      `This address answered ${status}${contentType === null ? "" : ` with ${contentType}`}, and its document's root element is ${read.root.name} rather than an MTConnect one. A reverse proxy in front of an agent answers its own pages this way, for a sign-in, a refusal or a gateway error.`,
    );
  }
  return read.root;
}

export interface MtcClientOptions {
  readonly origin: HttpOrigin;
  readonly pathPrefix: string;
  readonly transport: TextTransport;
  /** One permit per agent. The provider's limiter supplies it. */
  readonly withPermit: <T>(run: () => Promise<T>) => Promise<T>;
  readonly signal: AbortSignal;
}

/**
 * One read. Every call goes through the permit, so two reads of one agent never overlap.
 *
 * `TextResponse.text` hands back a whole body, so the transport's byte cap is what bounds a read
 * before this module sees it; the cap passed here is the route's own.
 */
export async function readOnce(options: MtcClientOptions, request: MtcRequest): Promise<MtcAnswer> {
  const url = buildTarget(options.origin, options.pathPrefix, request);
  const response = await options.withPermit(() =>
    options.transport.request({
      method: "GET",
      url,
      headers: REQUEST_HEADERS,
      signal: options.signal,
      maxResponseBytes: MTC_BYTE_CAPS[request.op],
    }),
  );
  const root = assertMtconnect(response.status, response.contentType, response.text);
  return {
    status: response.status,
    root,
    isError: root.name === "MTConnectError",
    bytes: new TextEncoder().encode(response.text).length,
    text: response.text,
  };
}

/**
 * A `sample` read, walked observation by observation and stopped at the row cap, or where `onObservation` answers
 * `false`.
 *
 * The walk is streaming because the row cap has to be met while reading rather than afterwards
 * (MT-S4). What this does NOT claim is that streaming always costs less memory: MEASURED over fifty
 * reads of a 4.4 MiB answer in one process, peak RSS was 382.6 MiB as a tree and 161.0 MiB streaming
 * under Node, and 171.2 MiB as a tree against 216.9 MiB streaming under Bun. The gain depends on the
 * runtime. What holds in both is that the cap is enforced while reading, and that
 * nothing leaks: RSS settled by the twentieth read in all four runs.
 */
export async function readObservations(
  options: MtcClientOptions,
  request: MtcRequest,
  rowCap: number,
  /** Answering exactly `false` stops the walk; any other answer, the console's `push` count included, goes on. */
  onObservation: (observation: MtcObservation) => unknown,
): Promise<{ readonly read: number; readonly capped: boolean; readonly agentError?: MtcElement }> {
  const url = buildTarget(options.origin, options.pathPrefix, request);
  const response = await options.withPermit(() =>
    options.transport.request({
      method: "GET",
      url,
      headers: REQUEST_HEADERS,
      signal: options.signal,
      maxResponseBytes: MTC_BYTE_CAPS[request.op],
    }),
  );
  const bytes = new Uint8Array(new TextEncoder().encode(response.text));

  // One pass: the walker reports the root it opened and walks only a Streams document, so the
  // answer is never also built as a whole tree just to learn its root (#1787).
  let read = 0;
  let capped = false;
  const walk = streamMtconnectObservations(bytes, (observation) => {
    if (read >= rowCap) {
      capped = true;
      return false;
    }
    read++;
    // A caller's own stop (the agent's row budget) ends the walk where the caller decided, never as the row cap.
    return onObservation(observation) !== false;
  });
  if (!walk.ok) {
    // The same split as a tree read: a bound of ours is not the agent's defect.
    throw readerRefusal(walk.reason, response.status, response.contentType);
  }
  if (walk.root !== "MTConnectStreams") {
    // An error document is small and is read as a tree, because it is not a stream of observations.
    // It is handed back rather than dropped: the agent refused the read, and the caller says so.
    // A root that is not MTConnect at all is refused by the same check a tree read makes.
    const root = assertMtconnect(response.status, response.contentType, response.text);
    if (root.name === "MTConnectError") return { read: 0, capped: false, agentError: root };
    return { read: 0, capped: false };
  }
  return { read, capped };
}

/**
 * The Header of an answer, as a plain record.
 *
 * Buffer facts come only from a read without `from` and `to`. MEASURED on the pinned agent: with
 * `to` given, the Header's `firstSequence` is the request's own `from` rather than the buffer's
 * start, so a cursor built from such a read would be built on the request rather than on the agent.
 */
export function headerOf(root: MtcElement): Readonly<Record<string, string>> {
  const header = root.children.find((child) => child.name === "Header");
  return header?.attributes ?? {};
}
