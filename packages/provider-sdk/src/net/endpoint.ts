/**
 * Origins and endpoint URLs of an HTTP connection, and the endpoint URL a connection's host holds where its engine
 * states one.
 *
 * The host and port of an HTTP connection must only ever address the configured server and the provider's own fixed
 * paths. A string template such as `${scheme}://${host}:${port}/path` gives no such guarantee: a host carrying a slash,
 * a question mark, a hash or an at sign rewrites the URL around it, and the request then goes to a different path or
 * a different server with the connection's credential attached.
 *
 * So the host and port are validated before any URL exists, every URL is built with `URL` and `URLSearchParams`, and
 * the built URL is checked against the intended hostname, port and path before it is handed back. A refusal names the
 * field and never repeats the value, since the value may be exactly what somebody wanted to smuggle into a log or a
 * toast. Every refusal is built by the caller's `refusal` from the sentence, so a provider package raises its own
 * error and Studio its configuration error, and the SDK names no error class of either.
 *
 * Nothing here knows about a particular engine; each caller supplies its own scheme, default port and paths.
 */
import { isIPv6 } from "node:net";
import { absentReading } from "../manifest/absent-readings";
import type { HostEndpointScheme } from "../manifest/manifest-types.generated";

/** Builds the caller's own error from a refusal's sentence. */
type Refusal = (message: string) => Error;

export type HttpScheme = "http" | "https";

/** A validated scheme, host and port. `host` is in URL form: lower case, IPv6 in brackets. */
export interface HttpOrigin {
  readonly scheme: HttpScheme;
  readonly host: string;
  readonly port: number;
}

/** The port a URL leaves out of its serialization for each scheme. */
const DEFAULT_PORTS: Record<HttpScheme, number> = { http: 80, https: 443 };

const MAX_PORT = 65535;
const MAX_HOSTNAME_LENGTH = 253;

/**
 * One DNS label: letters, digits, hyphens and the underscore a Docker Compose
 * service name may carry, with no hyphen at either end.
 */
const LABEL = /^[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?$/i;

/**
 * A final label a URL parser reads as a number, which turns the whole name into
 * an IPv4 address: `127.1` becomes `127.0.0.1` and `0x7f` becomes `0.0.0.127`.
 */
const NUMERIC_LABEL = /^(?:\d+|0x[0-9a-f]*)$/i;

/** A dotted quad with no leading zeros, which a URL parser would read as octal. */
const IPV4 = /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;

const PORT_DIGITS = /^\d{1,5}$/;

const INVALID_HOST = "Invalid host: expected a hostname, an IPv4 address or an IPv6 address";
const INVALID_PORT = `Invalid port: expected an integer from 1 to ${MAX_PORT}`;

function isHostname(host: string): boolean {
  const name = host.endsWith(".") ? host.slice(0, -1) : host;
  if (name.length === 0 || name.length > MAX_HOSTNAME_LENGTH) return false;

  const labels = name.split(".");
  return labels.every((label) => LABEL.test(label)) && !NUMERIC_LABEL.test(labels[labels.length - 1]);
}

/**
 * An IPv6 literal without its brackets, or null. A zone (`fe80::1%eth0`) is
 * refused: a URL cannot carry one, and the percent sign is a smuggling vector.
 */
function ipv6Literal(host: string): string | null {
  const bracketed = host.startsWith("[") && host.endsWith("]");
  const address = bracketed ? host.slice(1, -1) : host;
  return !address.includes("%") && isIPv6(address) ? address : null;
}

/** The host in URL form, or a refusal: also for a provider whose address is a host and port rather than a URL. */
export function validateHost(host: unknown, refusal: Refusal): string {
  if (typeof host !== "string") throw refusal(INVALID_HOST);

  const ipv6 = ipv6Literal(host);
  if (ipv6 !== null) {
    return `[${ipv6.toLowerCase()}]`;
  }
  if (IPV4.test(host) || isHostname(host)) {
    return host.toLowerCase();
  }

  throw refusal(INVALID_HOST);
}

/** An integer port from 1 to 65535, from a number or a string of digits alone, or a refusal. */
export function validatePort(port: unknown, refusal: Refusal): number {
  const value = typeof port === "string" && PORT_DIGITS.test(port) ? Number(port) : port;
  if (typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= MAX_PORT) return value;

  throw refusal(INVALID_PORT);
}

/**
 * Validate a connection's host and port for one scheme. The literal check of an egress decision is not here: a
 * provider package's sockets are checked by the lookup of its call's socket egress service, and Studio's `httpOrigin`
 * adds its own literal check between the host and the port.
 */
export function httpOrigin(scheme: HttpScheme, host: unknown, port: unknown, refusal: Refusal): HttpOrigin {
  return { scheme, host: validateHost(host, refusal), port: validatePort(port, refusal) };
}

/**
 * An endpoint URL read from a connection's host. `scheme` is the listed scheme; `host` is in URL form (lower case, IPv6
 * in brackets), as `validateHost` answers it; `port` is the URL's port or the scheme's default; `path` is empty or
 * starts with "/", kept as written.
 */
export interface HostEndpoint {
  readonly scheme: string;
  readonly host: string;
  readonly port: number;
  readonly path: string;
}

const NOT_AN_ENDPOINT =
  "Invalid host: expected an endpoint URL of the form scheme://host:port/path, of a scheme this connection type takes";

/** `NOT_AN_ENDPOINT` naming the schemes the connection type takes, so a reader is told which one to write. */
function notAnEndpoint(schemes: readonly HostEndpointScheme[]): string {
  return `${NOT_AN_ENDPOINT}: ${schemes.map(({ scheme }) => `${scheme}://`).join(", ")}`;
}

/** Printable ASCII, no space: a URL reader strips tabs, newlines and outer spaces silently, so they are refused here. */
const PRINTABLE_ASCII = /^[\x21-\x7e]+$/;

/** `scheme://authority` and the rest; the authority ends at the first "/", "?" or "#". */
const ENDPOINT_URL = /^([A-Za-z][A-Za-z0-9+.-]*):\/\/([^/?#]*)(.*)$/;

/**
 * The endpoint URL a connection's host holds, for an engine that states its host is one: `scheme://host[:port][/path]`
 * of a listed scheme, or a refusal built by the caller's `refusal` that never repeats the text.
 *
 * It is an explicit grammar rather than the runtime's URL reader, which strips tabs, newlines and outer spaces, and
 * cannot tell a port above 65535 from an unreadable text. A text with a character outside printable ASCII, of another
 * form or scheme, with userinfo, a query or a fragment, is refused as no endpoint URL; the URL's host is held to
 * `validateHost` and its port to `validatePort`, or is the scheme's default where the URL names none and the scheme
 * states one; a scheme that leaves its default port out refuses a URL that names no port. The path is kept as written, dot segments included. A test holds it equal to the runtime's URL reader on
 * the scheme, host and port of every text it accepts.
 */
export function readHostEndpoint(
  text: unknown,
  schemes: readonly HostEndpointScheme[],
  refusal: Refusal,
): HostEndpoint {
  if (typeof text !== "string" || !PRINTABLE_ASCII.test(text)) throw refusal(notAnEndpoint(schemes));
  const parts = ENDPOINT_URL.exec(text);
  const listed = parts === null ? undefined : schemes.find(({ scheme }) => scheme === parts[1].toLowerCase());
  if (parts === null || listed === undefined) throw refusal(notAnEndpoint(schemes));

  const [, , authority, path] = parts;
  if (path !== "" && (!path.startsWith("/") || path.includes("?") || path.includes("#"))) {
    throw refusal(notAnEndpoint(schemes));
  }
  if (authority.includes("@")) throw refusal(notAnEndpoint(schemes));

  const colon = authority.indexOf(":");
  const hostEnd = authority.startsWith("[") ? authority.indexOf("]") + 1 : colon === -1 ? authority.length : colon;
  const host = validateHost(authority.slice(0, hostEnd), refusal);
  const after = authority.slice(hostEnd);

  const defaultPort = listed.defaultPort ?? absentReading("engines[].connection.hostEndpoint.schemes[].defaultPort");
  let port: number;
  if (after === "" && defaultPort !== null) port = defaultPort;
  else if (after.startsWith(":")) port = validatePort(after.slice(1), refusal);
  else throw refusal(INVALID_PORT);

  return Object.freeze({ scheme: listed.scheme, host, port, path });
}

/**
 * The same endpoint URL at another host and port: its scheme and path kept, `host` held to `validateHost` and `port` to
 * `validatePort`. The path cannot introduce an authority, since it is empty or starts with "/".
 */
export function hostEndpointAt(endpoint: HostEndpoint, host: unknown, port: unknown, refusal: Refusal): string {
  return `${endpoint.scheme}://${validateHost(host, refusal)}:${validatePort(port, refusal)}${endpoint.path}`;
}

/**
 * An IPv6 address as eight four-digit groups, so two spellings of one address
 * compare equal: a URL rewrites `::ffff:127.0.0.1` as `::ffff:7f00:1`. The input
 * has already passed `isIPv6`.
 */
export function expandIPv6(host: string): string {
  let address = host.replace(/^\[|\]$/g, "").toLowerCase();

  const ipv4Tail = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(address);
  if (ipv4Tail) {
    const [a, b, c, d] = ipv4Tail.slice(1).map(Number);
    address = `${address.slice(0, ipv4Tail.index)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }

  const [head, tail] = address.split("::");
  const left = head === "" ? [] : head.split(":");
  const right = tail === undefined || tail === "" ? [] : tail.split(":");
  const zeros = tail === undefined ? [] : Array<string>(8 - left.length - right.length).fill("0");

  return [...left, ...zeros, ...right].map((group) => group.padStart(4, "0")).join(":");
}

function sameHost(actual: string, intended: string): boolean {
  if (!intended.startsWith("[")) return actual === intended;
  return actual.startsWith("[") && expandIPv6(actual) === expandIPv6(intended);
}

function refuse(refusal: Refusal, field: "host" | "port" | "path"): never {
  throw refusal(`Invalid ${field}: the request URL would not address the configured ${field}, so it was not sent`);
}

/**
 * The URL of one fixed path on a validated origin, with optional query
 * parameters.
 *
 * The path must already be in the form a URL keeps: absolute, with every dynamic
 * segment passed through `encodeURIComponent`. A path the URL would rewrite, a
 * dot segment or a raw `?` for instance, is refused rather than sent somewhere
 * else.
 */
export function endpointUrl(origin: HttpOrigin, pathname: string, refusal: Refusal, params?: URLSearchParams): string {
  let url: URL;
  try {
    url = new URL(`${origin.scheme}://${origin.host}`);
  } catch {
    refuse(refusal, "host");
  }

  // The setters are used for everything after the host, so no part can reach
  // another: a path cannot introduce a host, and a query cannot introduce a path.
  url.port = String(origin.port);
  url.pathname = pathname;
  if (params) url.search = params.toString();

  if (!sameHost(url.hostname, origin.host)) refuse(refusal, "host");
  if (Number(url.port || DEFAULT_PORTS[origin.scheme]) !== origin.port) refuse(refusal, "port");
  if (url.pathname !== pathname) refuse(refusal, "path");

  return url.toString();
}

/**
 * Whether `url` sits on `origin`: its scheme, its host in any spelling of one IPv6 address, and its port, the scheme's
 * default when the URL writes none.
 */
export function onOrigin(url: URL, origin: HttpOrigin): boolean {
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  const port = Number(url.port || DEFAULT_PORTS[url.protocol === "https:" ? "https" : "http"]);
  return url.protocol === `${origin.scheme}:` && sameHost(url.hostname, origin.host) && port === origin.port;
}

/**
 * The Host header value node:http writes for this origin: host, bracketed if IPv6, with ":port" only when not the
 * scheme default. The byte transport sends it itself, so a signer signs exactly the Host that goes on the wire.
 */
export function originHost(origin: HttpOrigin, refusal: Refusal): string {
  return new URL(endpointUrl(origin, "/", refusal)).host;
}

/** Where a redirect points, reduced to its origin, or null when that is no http(s) URL. */
function redirectOrigin(location: string, requestUrl: string): string | null {
  try {
    const target = new URL(location, requestUrl);
    return target.protocol === "http:" || target.protocol === "https:" ? target.origin : null;
  } catch {
    return null;
  }
}

function redirectTarget(location: string | null, requestUrl: string): string {
  if (location === null) return "with no Location header";

  const origin = redirectOrigin(location, requestUrl);
  return origin === null ? "to a Location that is not an http or https URL" : `to ${origin}`;
}

/**
 * The sentence that refuses a 3xx answer to `requestUrl`, or null for any other status: no redirect is followed,
 * because a followed redirect would carry the connection's credential to wherever the server pointed. It names the
 * status and only the origin of the target: a Location path or query can hold a token, and userinfo can hold a
 * password.
 */
export function redirectSentence(status: number, location: string | null, requestUrl: string): string | null {
  if (status < 300 || status > 399) return null;
  return `The server answered HTTP ${status}, a redirect ${redirectTarget(location, requestUrl)}, and redirects are not followed`;
}
