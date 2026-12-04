/**
 * The shared REST transport for driver-free providers (vector-family design 3.7; backlog D37)
 *
 * A provider hands it a validated origin, the TLS material of its SSL / TLS panel, its in-flight bound, the egress
 * decision it was built with and the headers its connection sends, and gets back `request` and `close`. Nothing here
 * knows about an engine, and no provider is imported. Server-only: it imports Node built-ins, so nothing browser-side
 * may import it.
 *
 * Both factories are the SDK's (`@libredb/provider-sdk/net`), where the measured rules they stand on are written
 * down: one Agent per connection and never the global one or `globalThis.fetch`, every socket opened through the
 * connection's lookup, the idle socket bound, identity encoding only, no redirect followed, a 101 refused, the body
 * counted as it streams, a deadline or a cancel destroying the socket, nothing retried, and no header, key, query
 * string or body in any message. Each is built here with core's lookup source and failure factory: the transport takes
 * the egress decision its provider was built with in `egress`, reads no setting, and refuses by name when built
 * without one; when that decision blocks private destinations, the guard's literal check runs when the transport is
 * built, before any socket, and the guard's lookup goes on this connection's own Agent; a refusal is a
 * DatabaseConfigError and a failure a TransportError, with the classes and messages they had before the SDK built
 * them.
 * `createNodeTransport` is the SDK's text transport, `createTextTransport`, the request a provider package dials with.
 * `createNodeByteTransport` is the SDK's byte transport, `createByteTransport`, which sends GET and HEAD to an exact
 * request target and returns bytes, for a provider that reads stored objects (byte transport design 3.1); its rules
 * (each field read once, the cut, the response-header selection, the signer, the 101 and the refused 3xx's detail in
 * `TransportError.redirect`) are written in the SDK's byte-transport.ts. What core's binding adds is the lookup: the
 * byte transport never reaches a link-local address or AWS's IPv6 instance metadata address (LINK_LOCAL_NETWORKS in
 * egress-policy.ts), whatever DB_HTTP_BLOCK_PRIVATE_HOSTS says: a literal is refused when the transport is built, and
 * every socket is opened through a lookup that checks the address it dials, after the guard's own check when the
 * egress decision blocks private destinations.
 *
 * `createNodeTransport` takes three of the byte transport's rules on request, the refusal of a 101 without the upgrade
 * headers as `refusesUpgrade`, the link-local refusal as `refusesLinkLocal` and the signer as `signer`, all off when
 * absent, so a provider that does not ask keeps the behaviour it had. A text signer is handed the method, Host, path,
 * query and headers as a byte signer is, and also the exact payload text written, "" for none; with a signer the
 * transport sets Host itself, so the Host signed is the Host sent. A signer's header values may be up to 8192 bytes on
 * both transports, so a session token fits, while a request's own stay at 1024. The text transport also takes
 * `reportsUnreachable`, off when absent, which the byte transport does not: a deadline that fires before the socket
 * connected is then kind "unreachable", naming host, port and the seconds waited. Its `jsonContentType` picks the type
 * a JSON body is sent under: one of application/json (the default when absent), application/x-amz-json-1.0 or
 * application/x-amz-json-1.1, and any other value is refused when the transport is built. Both transports refuse a
 * connection header named in two spellings, so none is dropped silently and a signer sees one set.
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
  type ByteRequest,
  type ByteRequestTarget,
  type ByteResponse,
  type ByteTransport,
  createByteTransport,
  createTextTransport,
  type JsonContentType,
  type LookupSource,
  optedIn,
  type RequestSigner,
  type ResponseHeader,
  type ResponseHeaderSelection as SdkResponseHeaderSelection,
  type RedirectDetail,
  type SigningInput,
  selectedHeaders,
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
} from "@libredb/provider-sdk/net";
import { ConnectionError, DatabaseConfigError, waitedSeconds } from "@/lib/db/errors";
import { requireEgressDecision, socketEgress } from "@/lib/db/http/egress-policy";
import type { HttpOrigin } from "@/lib/db/http/endpoint";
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
/** The byte transport's response-header selection, which Studio's byte tests read directly. */
export { selectedHeaders };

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

/** Which response headers a byte transport hands back: the SDK's, checked once when the transport is built. */
export type ResponseHeaderSelection = SdkResponseHeaderSelection;
/** The byte transport always refuses link-local addresses and a 101 answer, so it takes neither option. */
export interface NodeByteTransportOptions
  extends Omit<NodeTransportOptions, "refusesLinkLocal" | "refusesUpgrade" | "reportsUnreachable" | "jsonContentType"> {
  /** Absent: no response header is returned and `headers` is []. */
  readonly responseHeaders?: ResponseHeaderSelection;
  /** Absent: the request is sent unsigned, with no Authorization header, which the connection headers never carry. */
  readonly signer?: RequestSigner;
}

export type RequestTarget = ByteRequestTarget;
export type NodeByteRequest = ByteRequest;
export type NodeByteResponse = ByteResponse;
export type NodeByteTransport = ByteTransport;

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

/**
 * One connection's byte transport: the SDK's `createByteTransport`, built with core's lookup source and failure
 * factory. The lookup always refuses link-local and metadata addresses, so the byte transport takes no
 * `refusesLinkLocal`; every refusal is a DatabaseConfigError and every failure a TransportError, as before the SDK
 * built it.
 */
export function createNodeByteTransport(options: NodeByteTransportOptions): NodeByteTransport {
  return createByteTransport({
    origin: options.origin,
    tls: options.tls,
    maxSockets: options.maxSockets,
    headers: options.headers,
    idleSocketMs: options.idleSocketMs,
    requestHeaderNames: options.requestHeaderNames,
    responseHeaders: options.responseHeaders,
    signer: options.signer,
    lookup: coreLookup(options.egress, true),
    failures: CORE_FAILURES,
  });
}
