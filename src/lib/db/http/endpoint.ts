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
 * This is no allowlist of targets: which server a connection reaches stays the user's choice, and the host and
 * port are the whole of that choice. Following a redirect and a link a response body hands back are the SDK
 * transports' rules: no 3xx is followed, and a link to another scheme, host or port is refused before any request.
 *
 * So the host and port are validated before any URL exists. A refusal is a
 * `DatabaseConfigError` that names the field and never repeats the value, since
 * the value may be exactly what somebody wanted to smuggle into a log or a toast.
 *
 * Nothing here knows about a particular engine; each transport supplies its own
 * scheme, default port and paths.
 *
 * The host and port rules are the SDK's (`@libredb/provider-sdk/net`), the ones a
 * provider package dials with; this module binds them to Studio's
 * `DatabaseConfigError` and adds the bare host and opened host readings.
 */

import { isIPv6 } from "node:net";
import { validateHost as sdkValidateHost, validatePort as sdkValidatePort } from "@libredb/provider-sdk/net";
import { DatabaseConfigError } from "@/lib/db/errors";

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
