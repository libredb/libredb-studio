/**
 * Endpoints for the HTTP-based database transports
 *
 * The host and port of an HTTP-based connection must only ever address the
 * configured server and the transport's own fixed paths. A string template such
 * as `${scheme}://${host}:${port}/path` gives no such guarantee: a host carrying
 * a slash, a question mark, a hash or an at sign rewrites the URL around it, and
 * the request then goes to a different path or a different server with the
 * connection's credential attached.
 *
 * So the host and port are validated before any URL exists, every URL is built
 * with `URL` and `URLSearchParams`, and the built URL is checked against the
 * intended hostname, port and path before it is handed back. A refusal is a
 * `DatabaseConfigError` that names the field and never repeats the value, since
 * the value may be exactly what somebody wanted to smuggle into a log or a toast.
 *
 * Nothing here knows about a particular engine; each transport supplies its own
 * scheme, default port and paths.
 *
 * The host and port rules, the endpoint joiner and the redirect wording are the
 * SDK's (`@libredb/provider-sdk/net`), the ones a provider package dials with;
 * this module binds them to Studio's `DatabaseConfigError` and `ConnectionError`,
 * adds the egress decision's literal check to `httpOrigin`, and keeps the rules no
 * package needs yet: the loopback condition, the plaintext secret refusal, the
 * RFC 3986 encoders of the byte request target and the foreign link refusal.
 */

import { BlockList, isIP, isIPv6 } from "node:net";
import {
  expandIPv6,
  type HttpOrigin,
  type HttpScheme,
  endpointUrl as sdkEndpointUrl,
  originHost as sdkOriginHost,
  redirectSentence,
  validateHost as sdkValidateHost,
  validatePort as sdkValidatePort,
} from "@libredb/provider-sdk/net";
import { ConnectionError, DatabaseConfigError } from "@/lib/db/errors";
import type { EgressDecision } from "@/lib/db/types";
import { assertPublicLiteralHost, LOOPBACK_NETWORKS } from "./egress-policy";

export type { HttpOrigin, HttpScheme };

/** A refusal of the SDK's endpoint functions as core raises it. */
const configRefusal = (message: string): Error => new DatabaseConfigError(message);

/**
 * The host in URL form, or a DatabaseConfigError.
 * Exported for the open check's host step (`assertOpenable` in ../open-check), and for the providers whose address is
 * a host and port rather than a URL.
 */
export function validateHost(host: unknown): string {
  return sdkValidateHost(host, configRefusal);
}

/** The refusal of a bare host holding `@`: no connection's host carries a user name or password. */
const USERINFO_IN_HOST =
  "Invalid host: a user name or password belongs in the connection's user and password fields, not in the host";

/** The opening of every endpoint-in-host sentence. */
const NAME_ONLY = "Host takes a name or address only";

/** What the bare host rule reads of an engine record's connection: the fields it takes and the TLS modes it lists. */
export interface BareHostEngine {
  readonly fields: readonly string[];
  readonly tlsModes: readonly unknown[];
}

/**
 * The refusal of a whole endpoint typed into the Host field of an engine taking `connection`: where to put the port, for
 * an engine that takes a port field, and to choose TLS under SSL / TLS, for one that also lists a TLS mode; for an
 * engine that takes no port, that the host takes neither a scheme nor a port. The first is the sentence the gRPC host
 * rule (`grpcEndpointHost` of the SDK) answered before the engines that read it moved into packages.
 */
function endpointInHostSentence(connection: BareHostEngine): string {
  if (!connection.fields.includes("port")) return `${NAME_ONLY}, with no scheme or port.`;
  if (connection.tlsModes.length === 0) return `${NAME_ONLY}; put the port in Port.`;
  return `${NAME_ONLY}; put the port in Port and choose TLS under SSL / TLS.`;
}

/**
 * `host` with one `/` at its end left off, where text remains before it that does not itself end with `/`: no part of a
 * host name, so a host typed or saved as `127.0.0.1/` opens as `127.0.0.1`, as 1.3.0 opened it for the engines whose
 * drivers read it so, and now for every engine whose host is a bare host. Any other value, a text included, as it is.
 */
export function bareHostOf(host: unknown): unknown {
  if (typeof host !== "string" || !host.endsWith("/")) return host;
  const name = host.slice(0, -1);
  return name === "" || name.endsWith("/") ? host : name;
}

/** What the opened host reads of an engine record's connection: whether it states its host as an endpoint or a reading. */
export interface HostFormEngine {
  readonly hostEndpoint: unknown;
  readonly hostReading: unknown;
}

/**
 * The host an open of an engine taking `connection` is handed for `host`: a bare host, of an engine whose declaration
 * states neither a host endpoint nor a host reading, as `bareHostOf` reads it; a host stated as an endpoint URL or as
 * a name of the engine's own as written, since it is the package's to read. The open context
 * (src/lib/provider-host/open-context.ts) hands this host, and every reader that decides something about the host the
 * open connects to, the billed compute reading (`recordResumesBilledCompute`) among them, reads it here, except where
 * the record states a host reading: there such a reader reads the host the reading names (`readHostName` in
 * ../connection-field-rules), not the text as written.
 */
export function openedHostOf(connection: HostFormEngine, host: unknown): unknown {
  return connection.hostEndpoint === null && connection.hostReading === null ? bareHostOf(host) : host;
}

/** Whether `host` is an IPv6 literal, bracketed or not. */
function isIPv6Literal(host: string): boolean {
  return isIPv6(host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host);
}

/**
 * The one reading of a bare host, the host of an engine whose declaration states neither a host endpoint nor a host
 * reading, which the open check's host step (../open-check), the tunnel decision's far end (../tunnel-decision) and the
 * host a package's open is handed (src/lib/provider-host/open-context.ts) share: the host `bareHostOf` reads, a text
 * holding `@` refused with `USERINFO_IN_HOST`, which never repeats the value, a text holding a scheme or a port (a `:`
 * that is no IPv6 literal's) with `endpointInHostSentence`, and anything else held to `validateHost`, in the form it
 * answers.
 *
 * @throws {DatabaseConfigError} With one of the three sentences, naming no provider.
 */
export function validateBareHost(connection: BareHostEngine, host: unknown): string {
  const name = bareHostOf(host);
  if (typeof name === "string") {
    if (name.includes("@")) throw new DatabaseConfigError(USERINFO_IN_HOST);
    if (name.includes(":") && !isIPv6Literal(name)) {
      throw new DatabaseConfigError(endpointInHostSentence(connection));
    }
  }
  return validateHost(name);
}

/**
 * An integer port from 1 to 65535, from a number or a string of digits alone, or a DatabaseConfigError.
 * Exported for the open check's port step (`assertOpenable` in ../open-check), and for the providers whose address is
 * a host and port rather than a URL.
 */
export function validatePort(port: unknown): number {
  return sdkValidatePort(port, configRefusal);
}

const loopback = new BlockList();
for (const [network, prefix, family] of LOOPBACK_NETWORKS) loopback.addSubnet(network, prefix, family);

/**
 * Whether a host is this machine: an address in `LOOPBACK_NETWORKS`, bare or IPv4-mapped, or the exact name
 * `localhost` in any case, and nothing else. The brackets `validateHost` puts around an IPv6 literal are stripped
 * first.
 * Exported for a provider that needs the loopback condition without the password sentence; not the `isLoopbackHost`
 * of src/lib/auth.ts, which reads a Host header that may carry a port.
 */
export function isLoopbackHost(host: string): boolean {
  const address = host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
  if (address.toLowerCase() === "localhost") return true;
  const family = isIP(address);
  if (family === 4) return loopback.check(address, "ipv4");
  if (family !== 6) return false;
  const groups = expandIPv6(address).split(":");
  const mapped = groups.slice(0, 5).every((group) => group === "0000") && groups[5] === "ffff";
  if (!mapped) return loopback.check(address, "ipv6");
  const octets = [groups[6].slice(0, 2), groups[6].slice(2), groups[7].slice(0, 2), groups[7].slice(2)];
  return loopback.check(octets.map((octet) => Number.parseInt(octet, 16)).join("."), "ipv4");
}

/**
 * The refusal of a secret that would cross the network without TLS, or undefined where it may go.
 *
 * Both vector engines send the secret on every request, so a non-empty one over no TLS is refused unless the host
 * is this machine or an SSH tunnel carries the connection. The caller maps "no TLS" (an absent or null ssl panel,
 * or mode `disable`) to `tls: false`, passes the validated host the connection names and never the tunnel's local
 * end, and runs this in `connect()` before any socket. `secretLabel` names the secret in the sentence, `password`
 * when absent. The sentence never repeats the host.
 */
export function plaintextSecretRefusal(connection: {
  readonly host: string;
  readonly tunnelled: boolean;
  readonly tls: boolean;
  readonly hasSecret: boolean;
  readonly secretLabel?: string;
}): string | undefined {
  if (!connection.hasSecret || connection.tls || connection.tunnelled || isLoopbackHost(connection.host)) {
    return undefined;
  }
  const label = connection.secretLabel ?? "password";
  return (
    `This connection would send its ${label} without TLS to a host that is not this machine, where anyone on the ` +
    `path can read it. Choose an SSL mode under SSL / TLS, connect through an SSH tunnel, or, if authentication is ` +
    `off on this server, clear the ${label}.`
  );
}

/**
 * Validate a connection's host and port for one scheme. `egress` is the decision the calling provider was built with:
 * when it blocks private destinations an IP literal outside the public ranges is refused here, before any socket.
 */
export function httpOrigin(scheme: HttpScheme, host: unknown, port: unknown, egress: EgressDecision): HttpOrigin {
  const validatedHost = validateHost(host);
  assertPublicLiteralHost(validatedHost, egress);
  return { scheme, host: validatedHost, port: validatePort(port) };
}

/**
 * The URL of one fixed path on a validated origin, with optional query parameters: the SDK's `endpointUrl`, a refusal
 * raised as a DatabaseConfigError.
 */
export function endpointUrl(origin: HttpOrigin, pathname: string, params?: URLSearchParams): string {
  return sdkEndpointUrl(origin, pathname, configRefusal, params);
}

const INVALID_TEXT = "Invalid text: expected well-formed Unicode, so it cannot be percent-encoded";

/**
 * Every UTF-8 byte outside A-Z a-z 0-9 - . _ ~ as %XX with upper-case hex; text with a lone surrogate is refused.
 *
 * This is SigV4's UriEncode alphabet, so each encoded segment, name or value is in its canonical form as it stands
 * (byte transport design 3.4). It does not make every target valid: an empty first path segment gives "//x" and an
 * empty query name gives "=v", which the byte transport's own check of the target refuses. encodeURIComponent already
 * writes upper-case hex and leaves only `!'()*` outside that alphabet unescaped, and it throws URIError on a lone
 * surrogate.
 */
export function rfc3986Encode(text: string): string {
  let encoded: string;
  try {
    encoded = encodeURIComponent(text);
  } catch {
    throw new DatabaseConfigError(INVALID_TEXT);
  }
  return encoded.replace(/[!'()*]/g, (mark) => `%${mark.charCodeAt(0).toString(16).toUpperCase()}`);
}

/** "/" + each segment rfc3986Encode-d, joined by "/"; empty, "." and ".." segments are kept as given. */
export function rfc3986Path(segments: readonly string[]): string {
  return `/${segments.map(rfc3986Encode).join("/")}`;
}

/** name=value pairs, each side rfc3986Encode-d, in the given order, joined by "&"; [] gives "". */
export function rfc3986Query(pairs: readonly (readonly [name: string, value: string])[]): string {
  return pairs.map(([name, value]) => `${rfc3986Encode(name)}=${rfc3986Encode(value)}`).join("&");
}

/**
 * The Host header value node:http writes for this origin: host, bracketed if IPv6, with ":port" only when not the
 * scheme default. The byte transport sends it itself, so a signer signs exactly the Host that goes on the wire.
 */
export function originHost(origin: HttpOrigin): string {
  return sdkOriginHost(origin, configRefusal);
}

/**
 * Refuse a 3xx response.
 *
 * Every transport requests with `redirect: "manual"`, because a followed redirect
 * would carry the connection's credential to wherever the server pointed. The
 * refusal is a ConnectionError with the SDK's `redirectSentence`, which names the
 * status and only the ORIGIN of the target: a Location path or query can hold a
 * token, and userinfo can hold a password.
 */
export function rejectRedirect(response: Pick<Response, "status" | "headers">, requestUrl: string): void {
  const sentence = redirectSentence(response.status, response.headers.get("location"), requestUrl);
  if (sentence !== null) throw new ConnectionError(sentence);
}
