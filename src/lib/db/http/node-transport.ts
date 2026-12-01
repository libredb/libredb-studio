/**
 * The shared REST transport for driver-free providers (vector-family design 3.7; backlog D37)
 *
 * A provider hands it a validated origin, the TLS material of its SSL / TLS panel, its in-flight bound, the egress
 * decision it was built with and the headers its connection sends, and gets back `request` and `close`. Nothing here
 * knows about an engine, and no provider is imported. Server-only: it imports Node built-ins, so nothing browser-side
 * may import it.
 *
 * Two factories share one core, the SDK's (`@libredb/provider-sdk/net`), where the measured rules both stand on are
 * written down: one Agent per connection and never the global one or `globalThis.fetch`, every socket opened through
 * the connection's lookup, the idle socket bound, identity encoding only, no redirect followed, a 101 refused, the body
 * counted as it streams, a deadline or a cancel destroying the socket, nothing retried, and no header, key, query
 * string or body in any message.
 * `createNodeTransport` is the SDK's text transport, `createTextTransport`, the request a provider package dials with,
 * built here with core's lookup source and failure factory: the transport takes the egress decision its provider was
 * built with in `egress`, reads no setting, and refuses by name when built without one; when that decision blocks
 * private destinations, the guard's literal check runs when the transport is built, before any socket, and the guard's
 * lookup goes on this connection's own Agent; a refusal is a DatabaseConfigError and a failure a TransportError, with
 * the classes and messages they had before the SDK built them.
 * `createNodeByteTransport`, this module's own, sends GET and HEAD to an exact request target and returns bytes, for a
 * provider that reads stored objects (byte transport design 3.1), on the SDK's factory kit.
 *
 * The byte transport, `createNodeByteTransport`, in addition:
 * - reads each field of a request once, checks what it read and sends that, so a field that answers differently on a
 *   later read never changes the method, the target, the headers, the caps or the signal a request is sent with;
 * - reports a stored content-encoding in `contentEncoding`, repeated values joined with ", " as node:http joins them,
 *   and returns its bytes as received, never decoded and never refused, counted against the cap as received;
 * - with `truncateAt`, keeps the first `truncateAt` bytes of a longer body, resolves with `truncated: true`, and then
 *   destroys the socket, which is never reused, and frees its socket slot only once that socket has closed;
 * - besides `contentType`, `contentEncoding` and `retryAfter`, which every response carries whatever the selection
 *   says, returns only the response headers its `responseHeaders` selection names, read from the raw header list in
 *   received order, at most 64, 1024 characters a value and 16384 characters in all, and never Location or Set-Cookie;
 * - hands a `signer` the exact method, Host, path and query and every header the transport sets, just before the
 *   request is written, and adds only the header names the signer lists; the transport sets Host itself, so the Host
 *   signed is the Host sent, while a header node:http adds on its own, such as Connection, is never shown to it;
 * - holds its connection headers to the rule a request's own headers meet, so they never carry Authorization, and a
 *   signer is the only way to set it;
 * - admits a request again once every field has been read, and fails a request taken from the queue already cancelled
 *   before it is signed, so neither is sent;
 * - fails a 101 answer without the upgrade headers at once as a network failure and destroys its socket;
 * - on a refused 3xx, carries its status and the selected headers in `TransportError.redirect`, still without
 *   following it;
 * - never reaches a link-local address or AWS's IPv6 instance metadata address (LINK_LOCAL_NETWORKS in
 *   egress-policy.ts), whatever DB_HTTP_BLOCK_PRIVATE_HOSTS says: a literal is refused when the transport is built,
 *   and every socket is opened through a lookup that checks the address it dials, after the guard's own check when the
 *   egress decision blocks private destinations.
 *
 * `createNodeTransport` takes three of these on request, the refusal of a 101 without the upgrade headers as
 * `refusesUpgrade`, the link-local refusal as `refusesLinkLocal` and the signer as `signer`, all off when absent, so a
 * provider that does not ask keeps the behaviour it had. A text signer is handed the method, Host, path, query and
 * headers as above and also the exact payload text written, "" for none; with a signer the transport sets Host itself,
 * so the Host signed is the Host sent. A signer's header values may be up to 8192 bytes on both transports, so a
 * session token fits, while a request's own stay at 1024. The text transport also takes `reportsUnreachable`, off when
 * absent, which the byte transport does not: a deadline that fires before the socket connected is then kind
 * "unreachable", naming host, port and the seconds waited. Its `jsonContentType` picks the type a JSON body is sent
 * under: one of application/json (the default when absent), application/x-amz-json-1.0 or application/x-amz-json-1.1,
 * and any other value is refused when the transport is built. Both transports refuse a connection header named in two
 * spellings, so none is dropped silently and a signer sees one set.
 *
 * `nodeTlsMaterial` is the TLS mapping D37 counts, shared here so that a new REST provider takes it instead of
 * writing another copy. It is Studio's and not the SDK's: a provider package states its own verification.
 * `tlsIdentityOf` answers the name a legacy provider checks its server's certificate against, the SSH tunnel's far end
 * when a tunnel carries the connection, and `nodeTlsIdentityOptions` is the SDK's `tlsIdentityOptions`, the server name
 * and the check for that name, for a driver that keeps its own TLS mapping and needs only the name added.
 *
 * A measured limit, not worked around: the first request on a new keep-alive TLS socket costs about 40 ms more than on
 * a socket that is closed after one request, with no cause found.
 */
import {
  abortFailure,
  admit,
  checkedConnectionHeaders,
  checkedSigner,
  connectionOf,
  createTextTransport,
  dispatch,
  HEADER_NAME,
  INVALID_MAX_RESPONSE_BYTES,
  isPositiveInteger,
  type JsonContentType,
  type LookupSource,
  optedIn,
  perRequestHeaders,
  type RedirectDetail,
  type RequestSigner,
  type ResponseHeader,
  redirectRefusal,
  retryAfterOf,
  SIGNER_FAILED,
  type SigningInput,
  signedHeaders,
  SWITCHED_PROTOCOLS,
  type TextRequest,
  type TextResponse,
  type TextTransport,
  type TlsConnectOptions,
  type TlsMaterial,
  type TransportFailureDetail,
  type TransportFailureKind,
  type TransportFailures,
  tlsConnectOptions,
  tlsIdentityOptions,
  tooLarge,
  transportCore,
} from "@libredb/provider-sdk/net";
import { ConnectionError, DatabaseConfigError, waitedSeconds } from "@/lib/db/errors";
import { requireEgressDecision, socketEgress } from "@/lib/db/http/egress-policy";
import { endpointUrl, type HttpOrigin, originHost } from "@/lib/db/http/endpoint";
import type { EgressDecision } from "@/lib/db/types";
import {
  type DatabaseConnection,
  type SSLConfig,
  type SSLMode,
  TUNNEL_FAR_END,
  type WithTunnelFarEnd,
} from "@/lib/types";

export { IDLE_SOCKET_MS, isTlsFailureCode } from "@libredb/provider-sdk/net";
export type { JsonContentType, RequestSigner, ResponseHeader, SigningInput };

/** The SSL / TLS panel as node:https takes it. */
export type NodeTlsMaterial = TlsMaterial;

export interface NodeTransportOptions {
  /** From httpOrigin(): host and port already validated. */
  readonly origin: HttpOrigin;
  /** null for plaintext. */
  readonly tls: NodeTlsMaterial | null;
  /** The provider's in-flight bound. */
  readonly maxSockets: number;
  /** The egress decision the provider was built with; built without one, the transport refuses by name. */
  readonly egress: EgressDecision;
  /** Set once per connection, the credential header among them. */
  readonly headers: Readonly<Record<string, string>>;
  /** How long a pooled socket may sit idle before the transport closes it; IDLE_SOCKET_MS when absent. */
  readonly idleSocketMs?: number;
  /**
   * The lower-case names a request may carry in `NodeRequest.headers`, a closed list; none when absent. A name the
   * transport or the connection sets is refused when the transport is built.
   */
  readonly requestHeaderNames?: readonly string[];
  /**
   * Text transport only, off when absent: never reach a link-local address or AWS's IPv6 instance metadata address,
   * as the byte transport never does, whatever DB_HTTP_BLOCK_PRIVATE_HOSTS says. A literal is refused when the
   * transport is built, and every socket is opened through a lookup that checks the address it dials.
   */
  readonly refusesLinkLocal?: boolean;
  /**
   * Text transport only, off when absent: fail a 101 answer without Connection: upgrade and an Upgrade header as a
   * network failure and destroy its socket, as the byte transport does, rather than return it as an answer of status
   * 101. A 101 that announces an upgrade fails that way on every transport, asked or not.
   */
  readonly refusesUpgrade?: boolean;
  /**
   * Text transport only, off when absent: a deadline that fires while the request's socket is still connecting fails
   * as kind "unreachable", a ConnectionError naming host, port and the seconds waited, rather than as "timeout". A
   * provider whose own deadlines read "timeout" for their retries leaves it off and keeps the behaviour it had.
   */
  readonly reportsUnreachable?: boolean;
  /**
   * Absent: the request is sent unsigned. Checked when the transport is built as the byte transport checks its signer,
   * and called once per request just before the write; on the text transport the Host is then set explicitly, so the
   * Host signed is the Host sent.
   */
  readonly signer?: RequestSigner;
  /**
   * Text transport only: the content type a JSON `body` is sent under, application/json when absent. AWS JSON APIs name
   * their protocol version in it (DynamoDB application/x-amz-json-1.0, Athena application/x-amz-json-1.1). Any other
   * value is refused when the transport is built; form fields keep their own type.
   */
  readonly jsonContentType?: JsonContentType;
}

export type NodeRequest = TextRequest;
export type NodeResponse = TextResponse;

/** A request that did not complete. Its message never carries a header, the key, a URL query string or a body. */
export class TransportError extends ConnectionError {
  /** True only with kind "network": the response callback had run and the body had not ended when the request failed. */
  readonly truncated: boolean;
  /**
   * On kind "redirect" from a byte transport: the refused status and the selected headers. An own property only then,
   * so every other TransportError has the same own keys as before the detail existed.
   */
  declare readonly redirect?: RedirectDetail;

  constructor(
    readonly kind: TransportFailureKind,
    message: string,
    options?: { readonly truncated?: boolean; readonly redirect?: RedirectDetail },
  ) {
    super(message);
    this.truncated = options?.truncated ?? false;
    if (options?.redirect !== undefined) this.redirect = options.redirect;
    this.name = "TransportError";
    Object.setPrototypeOf(this, TransportError.prototype);
  }
}

export type NodeTransport = TextTransport;

/** Which response headers a byte transport hands back; checked once when the transport is built. */
export interface ResponseHeaderSelection {
  /** Exact lower-case names, at most 32. */
  readonly names: readonly string[];
  /** Lower-case name prefixes such as "x-amz-meta-", at most 8, each at least 3 characters and ending in "-". */
  readonly prefixes?: readonly string[];
}
/** The byte transport always refuses link-local addresses and a 101 answer, so it takes neither option. */
export interface NodeByteTransportOptions
  extends Omit<NodeTransportOptions, "refusesLinkLocal" | "refusesUpgrade" | "reportsUnreachable" | "jsonContentType"> {
  /** Absent: no response header is returned and `headers` is []. */
  readonly responseHeaders?: ResponseHeaderSelection;
  /** Absent: the request is sent unsigned, with no Authorization header, which the connection headers never carry. */
  readonly signer?: RequestSigner;
}

export interface RequestTarget {
  /** Absolute; only A-Z a-z 0-9 - . _ ~ / and upper-case %XX escapes; never starting with "//". */
  readonly path: string;
  /** name=value pairs of the same characters (no "/"), joined by "&"; "" for none. */
  readonly query: string;
}

export interface NodeByteRequest {
  readonly method: "GET" | "HEAD";
  readonly target: RequestTarget;
  /** As NodeRequest.headers: names from requestHeaderNames only, values visible ASCII or space, at most 1024 bytes. */
  readonly headers?: Readonly<Record<string, string>>;
  readonly signal: AbortSignal;
  readonly maxResponseBytes: number;
  /** Keep at most this many body bytes and report the cut instead of failing; at most maxResponseBytes. */
  readonly truncateAt?: number;
}

export interface NodeByteResponse {
  readonly status: number;
  /** The content-type header read as the text path reads it (answer.headers, so the first of repeated values), cut to 1024 characters; null when absent. */
  readonly contentType: string | null;
  /**
   * The content-encoding header from answer.headers, where node:http joins repeated values with ", " (two lines gzip and
   * br read "gzip, br"), cut to 64 characters; null when absent. The body is never decoded.
   */
  readonly contentEncoding: string | null;
  /** The Retry-After header through the text path's retryAfterOf, cut to 64 characters; null when absent. */
  readonly retryAfter: string | null;
  /** The selected headers in received order, duplicates kept. */
  readonly headers: readonly ResponseHeader[];
  /** True when a header was dropped or a value cut by the limits of the response-header selection. */
  readonly headersTruncated: boolean;
  readonly bytes: Buffer;
  /** True only when truncateAt stopped the body; a server that ends early is still TransportError "network" with truncated. */
  readonly truncated: boolean;
}

export interface NodeByteTransport {
  request(request: NodeByteRequest): Promise<NodeByteResponse>;
  close(): void;
}

/**
 * The default `rejectUnauthorized` of each SSL mode, null for plaintext: the repository's one rule,
 * rejectUnauthorized = ssl.rejectUnauthorized ?? ssl.mode !== "require". `require` encrypts without checking, because a
 * self-hosted server ordinarily presents a self-signed certificate; `verify-ca` and `verify-full` come out the same,
 * because Node checks the identity whenever it verifies (SSLMode in src/lib/types.ts says the same).
 */
const VERIFY_BY_MODE: Readonly<Record<SSLMode, boolean | null>> = Object.freeze({
  disable: null,
  require: false,
  "verify-system": true,
  "verify-ca": true,
  "verify-full": true,
});

const INVALID_SSL = "Invalid ssl: expected an object";
const INVALID_SSL_MODE = "Invalid ssl.mode: expected disable, require, verify-system, verify-ca or verify-full";
const INVALID_REJECT_UNAUTHORIZED = "Invalid ssl.rejectUnauthorized: expected true or false";
const CLIENT_PAIR = "Invalid ssl.clientCert and ssl.clientKey: give both or neither";

/** A PEM field as bytes; an empty or absent field is left out, because a cleared form field is not a certificate. */
function pem(value: unknown, field: string): Buffer | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string") throw new DatabaseConfigError(`Invalid ${field}: expected PEM text`);
  return Buffer.from(value, "utf8");
}

/** A host without the brackets an IPv6 literal is written in; any other host unchanged. */
function unbracketed(host: string): string {
  return host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
}

/** The name a server's certificate is checked against, and whether an SSH tunnel carries the connection. */
export interface TlsIdentity {
  readonly name: string;
  readonly throughTunnel: boolean;
}

/**
 * The name a legacy provider checks its server's certificate against: through an SSH tunnel the tunnel's far end,
 * which only core sets (`TUNNEL_FAR_END`), since the socket dials the local forward core wrote into `host`; otherwise
 * `dialledHost`, the host the provider itself dials, its own default included, so no engine's default lives here. An
 * IPv6 literal is answered without its brackets. Nothing is defaulted: a far end or a host that names nothing is
 * refused by name, never read as the local forward.
 */
export function tlsIdentityOf(config: DatabaseConnection & WithTunnelFarEnd, dialledHost: string): TlsIdentity {
  const farEnd = config[TUNNEL_FAR_END];
  if (farEnd !== undefined) {
    if (typeof farEnd.host !== "string" || farEnd.host === "") {
      throw new DatabaseConfigError(
        "The SSH tunnel's far end names no host, so there is no name to check the server's certificate against.",
      );
    }
    return { name: unbracketed(farEnd.host), throughTunnel: true };
  }
  if (typeof dialledHost !== "string" || dialledHost === "") {
    throw new DatabaseConfigError(
      "The connection names no host, so there is no name to check the server's certificate against.",
    );
  }
  return { name: unbracketed(dialledHost), throughTunnel: false };
}

/**
 * The connection's SSL / TLS panel as node:https takes it, or null for plaintext: an absent or null panel, or the mode
 * `disable`. A panel with no mode verifies, as every provider with this rule reads it, since a seed file's panel may
 * omit the mode (src/lib/seed/types.ts). The panel arrives as the caller wrote it, so a field of the wrong kind is
 * refused by name, never read as plaintext or as "do not verify", and never repeated.
 *
 * `identity` is the connection's host, or the tunnel's far end when an SSH tunnel carries the connection, so the
 * certificate is checked against the server Studio means and never against the local forward.
 */
export function nodeTlsMaterial(ssl: SSLConfig | null | undefined, identity: string): NodeTlsMaterial | null {
  if (ssl === null || ssl === undefined) return null;
  // `false` or "disable" for the whole panel is not a panel: refused, never read as one with no mode, which verifies.
  if (typeof ssl !== "object" || Array.isArray(ssl)) throw new DatabaseConfigError(INVALID_SSL);
  const panel = ssl as { readonly [field in keyof SSLConfig]?: unknown };
  const mode = panel.mode ?? "verify-full";
  if (typeof mode !== "string" || !Object.hasOwn(VERIFY_BY_MODE, mode)) throw new DatabaseConfigError(INVALID_SSL_MODE);
  const verify = VERIFY_BY_MODE[mode as SSLMode];
  if (verify === null) return null;
  const rejectUnauthorized = panel.rejectUnauthorized ?? verify;
  if (typeof rejectUnauthorized !== "boolean") throw new DatabaseConfigError(INVALID_REJECT_UNAUTHORIZED);
  const ca = pem(panel.caCert, "ssl.caCert");
  const cert = pem(panel.clientCert, "ssl.clientCert");
  const key = pem(panel.clientKey, "ssl.clientKey");
  if ((cert === undefined) !== (key === undefined)) throw new DatabaseConfigError(CLIENT_PAIR);
  return {
    rejectUnauthorized,
    ...(ca === undefined ? {} : { ca }),
    ...(cert === undefined ? {} : { cert }),
    ...(key === undefined ? {} : { key }),
    identity: unbracketed(identity),
  };
}

/**
 * Core's failure factory for the SDK's transport: a refusal is a DatabaseConfigError and a failure a TransportError,
 * with the SDK's kind and sentence, so every class and message is the one this module raised before the SDK built it.
 * Only `truncated` and `redirect` are passed on, so a TransportError gains no own key; a runtime error handed as
 * `detail.cause` is dropped, since core's messages never read it.
 */
const CORE_FAILURES: TransportFailures = Object.freeze({
  refusal: (message: string) => new DatabaseConfigError(message),
  failure: (kind: TransportFailureKind, message: string, detail?: TransportFailureDetail) =>
    new TransportError(kind, message, {
      ...(detail?.truncated === undefined ? {} : { truncated: detail.truncated }),
      ...(detail?.redirect === undefined ? {} : { redirect: detail.redirect }),
    }),
  /**
   * A deadline that fired while the request's socket was still connecting: no server was reached, so the sentence says
   * so instead of reading as a slow answer. It names the wait this request made, never a limit: a deadline the caller
   * started before the request (a paged walk, a retry with what is left) has spent part of itself already.
   */
  unreachable: (endpoint: string, waitedMs: number) =>
    new TransportError(
      "unreachable",
      `No answer from ${endpoint} after ${waitedSeconds(waitedMs)}: check the address, the port and the network path.`,
    ),
});

/**
 * Core's lookup source for one transport. Built without an egress decision, the transport refuses by name when the
 * SDK asks this source, after the socket bound and the scheme check, and builds nothing. With a decision that blocks
 * private destinations, it refuses a blocked IP literal then, before any socket, because a literal never reaches a
 * lookup, and answers the guard's lookup for this connection's own Agent. Its `agent: false` is not taken: the Agent
 * the SDK builds belongs to this connection alone and never carries an unguarded request (R44 QM1).
 * With `refusesLinkLocal`, and whatever the decision says, a link-local or metadata literal is refused next, so the
 * guard's sentence wins when it blocks, and every socket is opened through a lookup that checks the answer it dials:
 * with a blocking decision, the guard's check and then the link-local check; with an allowing one,
 * linkLocalRefusingLookup (byte transport design 3.9). Without it the guard's lookup is kept alone, and an allowing
 * decision answers null, the runtime's own resolver. socketEgress holds that rule, so a socket dial outside this
 * transport applies the same one. The guard's refusal reaches a request by reference, as the SDK passes every error
 * the lookup calls back with but the resolver's own.
 */
function coreLookup(egress: EgressDecision, refusesLinkLocal: boolean): LookupSource {
  return (host) => socketEgress(host, { refusesLinkLocal }, requireEgressDecision(egress)) ?? null;
}

const INVALID_METHOD = "Invalid method: this transport sends GET and HEAD only";
const INVALID_TRUNCATE_AT = "Invalid truncateAt: expected a positive integer no greater than maxResponseBytes";
const INVALID_TARGET = "Invalid request target: expected a path and a query";
const INVALID_TARGET_PATH =
  "Invalid request path: expected an absolute path of unreserved characters, slashes and upper-case percent escapes";
const INVALID_TARGET_QUERY =
  "Invalid request query: expected name=value pairs of unreserved characters and upper-case percent escapes, joined by &";
const TARGET_TOO_LONG = "Invalid request target: the path and query exceed 16384 bytes";

/**
 * The byte request target grammar (byte transport design 3.4): exactly the output alphabet of rfc3986Path and
 * rfc3986Query, which is SigV4's UriEncode alphabet with upper-case hex. ASCII 0x21 to 0x7E only, so node:http's
 * latin1 rewrite and its unescaped-character refusal are never reached.
 */
const TARGET_PATH = /^\/(?!\/)(?:[A-Za-z0-9._~/-]|%[0-9A-F]{2})*$/;
const TARGET_QUERY_CHARACTER = "(?:[A-Za-z0-9._~-]|%[0-9A-F]{2})";
const TARGET_QUERY = new RegExp(
  `^(?:${TARGET_QUERY_CHARACTER}+=${TARGET_QUERY_CHARACTER}*(?:&${TARGET_QUERY_CHARACTER}+=${TARGET_QUERY_CHARACTER}*)*)?$`,
);
/** A fully escaped 1,024-byte key or prefix plus a long continuation token fits; MinIO caps a path at 32 KiB. */
const MAX_TARGET_LENGTH = 16384;
const MAX_CONTENT_TYPE_LENGTH = 1024;
const MAX_CONTENT_ENCODING_LENGTH = 64;
const INVALID_RESPONSE_HEADERS =
  "Invalid responseHeaders: expected at most 32 lower-case names and 8 lower-case prefixes ending in a hyphen";
const NEVER_RETURNED_LISTED = "Invalid responseHeaders: location and set-cookie are never returned";
/**
 * Never handed back, even through a prefix: a Location path or query can carry a token and its userinfo a password,
 * which is why the redirect refusal names only its origin, and Set-Cookie is session material no caller needs.
 */
const NEVER_RETURNED: ReadonlySet<string> = new Set(["location", "set-cookie"]);
const MAX_SELECTED_NAMES = 32;
const MAX_SELECTED_PREFIXES = 8;
const MIN_SELECTED_PREFIX_LENGTH = 3;
/** The caps on what is returned, applied whatever header limit the runtime has (byte transport design 3.5). */
const MAX_RETURNED_HEADERS = 64;
const MAX_RETURNED_VALUE_LENGTH = 1024;
const MAX_RETURNED_TOTAL_LENGTH = 16384;

/**
 * The request target, read once and checked before any socket (byte transport design 3.4 and 3.8). Only a plain
 * object is read, as perRequestHeaders reads a record, so a getter on a class or a Map's entries never stand in for it.
 */
function requestTargetOf(target: unknown): RequestTarget {
  if (typeof target !== "object" || target === null) throw new DatabaseConfigError(INVALID_TARGET);
  const prototype: unknown = Object.getPrototypeOf(target);
  if (prototype !== Object.prototype && prototype !== null) throw new DatabaseConfigError(INVALID_TARGET);
  const { path, query } = target as { readonly path?: unknown; readonly query?: unknown };
  if (typeof path !== "string" || typeof query !== "string") throw new DatabaseConfigError(INVALID_TARGET);
  if (!TARGET_PATH.test(path)) throw new DatabaseConfigError(INVALID_TARGET_PATH);
  if (!TARGET_QUERY.test(query)) throw new DatabaseConfigError(INVALID_TARGET_QUERY);
  // The bytes written as the request target: the "?" only when there is a query.
  if ((query === "" ? path.length : path.length + 1 + query.length) > MAX_TARGET_LENGTH) {
    throw new DatabaseConfigError(TARGET_TOO_LONG);
  }
  return { path, query };
}

/** The request target as written on the wire: the "?" only when there is a query. */
function pathAndQuery(target: RequestTarget): string {
  return target.query === "" ? target.path : `${target.path}?${target.query}`;
}

/** A header value cut to `limit` characters, or null when absent. */
function cut(value: string | undefined, limit: number): string | null {
  return value === undefined ? null : value.slice(0, limit);
}

/** A response-header selection as checked: exact names and name prefixes, all lower case. */
interface HeaderSelection {
  readonly names: ReadonlySet<string>;
  readonly prefixes: readonly string[];
}

/** The selection, checked once when the transport is built; absent selects nothing (byte transport design 3.5). */
function responseHeaderSelectionOf(selection: ResponseHeaderSelection | undefined): HeaderSelection {
  if (selection === undefined) return { names: new Set(), prefixes: [] };
  const names: unknown = selection.names;
  const prefixes: unknown = selection.prefixes ?? [];
  if (
    !Array.isArray(names) ||
    !Array.isArray(prefixes) ||
    names.length > MAX_SELECTED_NAMES ||
    prefixes.length > MAX_SELECTED_PREFIXES ||
    !names.every((name) => typeof name === "string" && HEADER_NAME.test(name)) ||
    !prefixes.every(
      (prefix) =>
        typeof prefix === "string" &&
        HEADER_NAME.test(prefix) &&
        prefix.length >= MIN_SELECTED_PREFIX_LENGTH &&
        prefix.endsWith("-"),
    )
  ) {
    throw new DatabaseConfigError(INVALID_RESPONSE_HEADERS);
  }
  const listed = names as string[];
  if (listed.some((name) => NEVER_RETURNED.has(name))) throw new DatabaseConfigError(NEVER_RETURNED_LISTED);
  return { names: new Set(listed), prefixes: [...(prefixes as string[])] };
}

/**
 * The selected headers of an answer, from its raw header list: answer.headers joins repeated x-amz-meta-* values and
 * drops repeated etag, content-type and others, where rawHeaders keeps every name, value and order on both runtimes.
 * Names are lower-cased here; values stay as the runtime decoded them (latin1). Location and Set-Cookie are skipped
 * whatever the selection says. Past 64 headers, or past 16384 characters of names and values, later headers are
 * dropped; a value past 1024 characters is cut; either sets the flag. Exported so the 16384 total, which no runtime
 * lets through its own header-block limit, can be tested directly.
 */
export function selectedHeaders(
  raw: readonly string[],
  selection: HeaderSelection,
): { readonly headers: ResponseHeader[]; readonly truncated: boolean } {
  const headers: ResponseHeader[] = [];
  let truncated = false;
  let total = 0;
  for (let index = 0; index + 1 < raw.length; index += 2) {
    const name = raw[index].toLowerCase();
    if (NEVER_RETURNED.has(name)) continue;
    if (!selection.names.has(name) && !selection.prefixes.some((prefix) => name.startsWith(prefix))) continue;
    if (headers.length === MAX_RETURNED_HEADERS) {
      truncated = true;
      break;
    }
    const received = raw[index + 1];
    const value = received.slice(0, MAX_RETURNED_VALUE_LENGTH);
    if (value.length < received.length) truncated = true;
    if (total + name.length + value.length > MAX_RETURNED_TOTAL_LENGTH) {
      truncated = true;
      break;
    }
    total += name.length + value.length;
    headers.push([name, value]);
  }
  return { headers, truncated };
}

export type NodeTlsConnectOptions = TlsConnectOptions;
export const nodeTlsConnectOptions: (tls: NodeTlsMaterial) => NodeTlsConnectOptions = tlsConnectOptions;
export const nodeTlsIdentityOptions: (
  identity: string,
) => Pick<NodeTlsConnectOptions, "servername" | "checkServerIdentity"> = tlsIdentityOptions;

/**
 * One connection's text transport: the SDK's `createTextTransport`, built with core's lookup source and failure
 * factory. `refusesLinkLocal` is read first, as before, and the SDK then reads its own opt-ins in their order, so
 * every refusal keeps its place.
 */
export function createNodeTransport(options: NodeTransportOptions): NodeTransport {
  const refusesLinkLocal = optedIn(CORE_FAILURES, options.refusesLinkLocal, "refusesLinkLocal");
  return createTextTransport({
    origin: options.origin,
    tls: options.tls,
    maxSockets: options.maxSockets,
    headers: options.headers,
    idleSocketMs: options.idleSocketMs,
    requestHeaderNames: options.requestHeaderNames,
    refusesUpgrade: options.refusesUpgrade,
    reportsUnreachable: options.reportsUnreachable,
    signer: options.signer,
    jsonContentType: options.jsonContentType,
    lookup: coreLookup(options.egress, refusesLinkLocal),
    failures: CORE_FAILURES,
  });
}

/** A byte request as request() read and checked it: what the exchange sends, never read from the caller's object again. */
interface CheckedByteRequest {
  readonly method: "GET" | "HEAD";
  readonly target: RequestTarget;
  readonly perRequest: Readonly<Record<string, string>>;
  readonly signal: AbortSignal;
  readonly maxResponseBytes: number;
  readonly truncateAt: number | undefined;
}

/**
 * One connection's byte transport (byte transport design 3): GET and HEAD to an exact request target on the
 * connection's origin, the body returned as bytes. It shares the text transport's core, so the socket, proxy, TLS,
 * cap, cancel and egress rules exist once. The constructor opens nothing; the first request opens the first socket.
 */
export function createNodeByteTransport(options: NodeByteTransportOptions): NodeByteTransport {
  const { port } = options.origin;
  // Checked before the core is built, so a refused selection builds no Agent.
  const selection = responseHeaderSelectionOf(options.responseHeaders);
  const failures = CORE_FAILURES;
  const { address, connectionHeaders, requestHeaderNames, coreSettings } = connectionOf(
    {
      origin: options.origin,
      tls: options.tls,
      maxSockets: options.maxSockets,
      headers: options.headers,
      idleSocketMs: options.idleSocketMs,
      requestHeaderNames: options.requestHeaderNames,
      lookup: coreLookup(options.egress, true),
      failures,
    },
    (origin) => ({
      hostname: unbracketed(origin.host),
      // The origin the redirect refusal resolves a Location against, so its message is the text transport's.
      origin: new URL(endpointUrl(origin, "/")).origin,
      // Set by the transport on every request, so the Host a signer signs is the Host on the wire (byte transport design 3.3).
      host: originHost(origin),
    }),
    { reportsUnreachable: false, headersOf: (headers) => checkedConnectionHeaders(failures, headers) },
  );
  // Checked against the connection's headers and the request's names, so it follows connectionOf, and before the
  // core, so a refused signer builds no Agent.
  const signer =
    options.signer === undefined
      ? undefined
      : checkedSigner(failures, options.signer, connectionHeaders, requestHeaderNames);
  const core = transportCore(coreSettings);

  const exchange = (request: CheckedByteRequest): Promise<NodeByteResponse> =>
    core.queue<NodeByteResponse>(request.signal, (pending) => {
      const { method, target, perRequest, signal, maxResponseBytes, truncateAt } = request;
      // A signal shared with the request ahead calls that request's abort listener first, and its failure frees this
      // slot before this request's own listener has run, so this request is taken from the queue already cancelled.
      // It fails here, never signed and never handed to the Agent, which would dial a socket for it.
      if (signal.aborted) {
        pending.fail(abortFailure(failures, signal));
        return;
      }
      const headers = { ...connectionHeaders, ...perRequest, host: address.host, "accept-encoding": "identity" };
      let signed: Readonly<Record<string, string>> = {};
      if (signer !== undefined) {
        // Its own try, never dispatch's: this runs from the Promise executor or from another request's release(), so a
        // throw that escaped here would leak this socket slot or end the process, and failWith would turn a signer's
        // Error into a network failure. fail() settles this request alone and frees its slot.
        try {
          signed = signedHeaders(failures, signer, {
            method,
            host: address.host,
            path: target.path,
            query: target.query,
            headers: Object.freeze({ ...headers }),
            body: "",
          });
        } catch (error) {
          pending.fail(error instanceof Error ? error : new Error(SIGNER_FAILED));
          return;
        }
        // A signer that cancelled this request or closed the transport has settled it already: nothing is sent.
        if (pending.settled()) return;
      }
      dispatch(
        core,
        pending,
        () => ({
          options: {
            hostname: address.hostname,
            port,
            // Written by node:http byte for byte, never parsed, so dot segments reach the server as given.
            path: pathAndQuery(target),
            method,
            // host is set explicitly, so node:http adds no second one and the Host signed is the Host sent.
            headers: { ...headers, ...signed },
          },
        }),
        (answer, status, outgoing) => {
          if (status === 101) {
            // A 101 without both Connection: upgrade and an Upgrade header reaches this callback rather than the
            // upgrade event; it is refused the same way, and fail() destroys its socket so it never returns to the pool.
            pending.fail(new TransportError("network", SWITCHED_PROTOCOLS));
            return;
          }
          const selected = selectedHeaders(answer.rawHeaders, selection);
          const redirect = redirectRefusal(answer, status, `${address.origin}${pathAndQuery(target)}`);
          if (redirect !== null) {
            // Released unread and never followed; the status and the selected headers let the caller name a region.
            pending.fail(
              new TransportError("redirect", redirect, {
                redirect: { status, headers: selected.headers, headersTruncated: selected.truncated },
              }),
            );
            return;
          }
          const chunks: Buffer[] = [];
          let received = 0;
          const respond = (truncated: boolean): NodeByteResponse => ({
            status,
            contentType: cut(answer.headers["content-type"], MAX_CONTENT_TYPE_LENGTH),
            contentEncoding: cut(answer.headers["content-encoding"], MAX_CONTENT_ENCODING_LENGTH),
            retryAfter: retryAfterOf(answer.headers["retry-after"]),
            headers: selected.headers,
            headersTruncated: selected.truncated,
            bytes: Buffer.concat(chunks),
            truncated,
          });
          // One bound governs memory: truncateAt when given, which is never above maxResponseBytes.
          const limit = truncateAt ?? maxResponseBytes;
          answer.on("data", (chunk: Buffer) => {
            if (received + chunk.length <= limit) {
              received += chunk.length;
              chunks.push(chunk);
              return;
            }
            if (truncateAt === undefined) {
              pending.fail(tooLarge(failures, maxResponseBytes));
              return;
            }
            // The runtime picks the chunk size (Bun handed 393,110 bytes at once for a stop at 100,000), so the cut
            // is a slice of the chunk that crosses the bound.
            chunks.push(chunk.subarray(0, limit - received));
            received = limit;
            // Resolve first and destroy second: after destroy neither end nor error fires, and a late event finds the
            // request settled. A destroyed socket is never reused, so the next request opens a new one, and the slot
            // is freed only once this one has closed (resolveCut). The exchange still counts the answer as unfinished
            // after this, which is harmless: only a failure reads that, and a failure after the request has settled
            // is ignored.
            if (pending.resolveCut(respond(true), outgoing)) {
              answer.destroy();
              outgoing.destroy();
            }
          });
          answer.on("end", () => {
            pending.ended();
            // An end after a failure, a cancel or close() builds no answer: nothing would receive it.
            if (pending.settled()) return;
            pending.resolve(respond(false));
          });
        },
      );
    });

  return {
    async request(request) {
      // Each field is read once, here, and only these reads are checked and sent, as the target and the headers are.
      const { signal, method, maxResponseBytes, truncateAt } = request;
      admit(core, signal);
      if (method !== "GET" && method !== "HEAD") throw new DatabaseConfigError(INVALID_METHOD);
      if (!isPositiveInteger(maxResponseBytes)) throw new DatabaseConfigError(INVALID_MAX_RESPONSE_BYTES);
      if (truncateAt !== undefined && (!isPositiveInteger(truncateAt) || truncateAt > maxResponseBytes)) {
        throw new DatabaseConfigError(INVALID_TRUNCATE_AT);
      }
      const perRequest = perRequestHeaders(failures, request.headers, requestHeaderNames);
      const target = requestTargetOf(request.target);
      // Again once every field has been read: a getter in the headers or the target can cancel the signal or close the
      // transport after the first admit, and a request admitted only before that would be sent regardless.
      admit(core, signal);
      return exchange({ method, target, perRequest, signal, maxResponseBytes, truncateAt });
    },
    close() {
      core.close();
    },
  };
}
