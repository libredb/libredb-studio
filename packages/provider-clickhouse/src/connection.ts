/**
 * The connection an open is handed, resolved into the endpoint the transport dials: its host, port, TLS, credential and
 * database, with a hand-typed connection string lifted into them.
 */
import type { ConnectionFieldValue, OpenContext } from "@libredb/provider-sdk/calls";
import { ClickHouseConfigError } from "./errors";

/** ClickHouse's own HTTP port. */
export const DEFAULT_PORT = 8123;

/** ClickHouse's own HTTPS port. */
export const DEFAULT_TLS_PORT = 8443;

const DEFAULT_HOST = "localhost";

/** The database a connection that names none lands in, and an ordinary one: it always exists. */
const DEFAULT_DATABASE = "default";

/** The scheme that makes the transport speak TLS and default to the https port. */
const TLS_SCHEME = "https:";

/** The scheme that explicitly asks for plaintext, as opposed to not saying. */
const PLAINTEXT_SCHEME = "http:";

/** The refusal of a connection that names neither a host nor a connection string. */
export const HOST_REQUIRED = "ClickHouse requires a host or a connection string";

/**
 * The refusal of a typed URL whose host is not the SSH tunnel's far end: the tunnel forwards to the Host field, and the
 * URL's authority is never dialled past it, so a URL naming another host would be answered by a server it does not name.
 */
export const TUNNELLED_URL_REFUSAL =
  "This connection's SSH tunnel forwards to its Host field, but its connection string names another host, so nothing was sent. Make the connection string's host the Host field's, or remove the connection string.";

/** What the transport needs of a connection, every field resolved. */
export interface ResolvedConnection {
  readonly host: string;
  readonly port: number;
  /** HTTPS when true: every TLS mode but `disable`, or an `https://` connection string. */
  readonly secure: boolean;
  readonly user?: string;
  readonly password?: string;
  /** The database every statement runs in, where the connection names one; the server's own default otherwise. */
  readonly database?: string;
}

/**
 * The database a statement the package writes itself names, where the connection names none: `default`, which every
 * server has and where a connection that names none lands on a stock install. A database the connection states as the
 * empty text is kept as it is, as the legacy provider kept it.
 */
export function pinnedDatabase(resolved: ResolvedConnection): string {
  return resolved.database ?? DEFAULT_DATABASE;
}

/** A text field's value, or undefined where the connection does not set it; any other type is refused by name. */
function textField(
  connection: OpenContext["connection"],
  name: "host" | "user" | "password" | "database" | "connectionString",
): string | undefined {
  const value: ConnectionFieldValue | undefined = connection[name];
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new ClickHouseConfigError(`The ClickHouse connection's ${name} is not text`);
  return value;
}

/** The port field's value, or undefined where the connection does not set it; any other type is refused by name. */
function portField(connection: OpenContext["connection"]): number | undefined {
  const value = connection.port;
  if (value === undefined) return undefined;
  if (typeof value !== "number") throw new ClickHouseConfigError("The ClickHouse connection's port is not a number");
  return value;
}

/**
 * TLS as the URL's scheme states it, falling back to the connection's own setting only when the scheme does not say.
 *
 * The scheme is the more specific statement: it names the transport, while the TLS mode is a separate field that can be
 * left over from an earlier edit. So an explicit `http://` has to be able to turn TLS OFF - deferring would send HTTPS to
 * a plaintext endpoint - while `clickhouse://` names no transport and is the one scheme that must defer.
 */
function secureForScheme(url: URL, configured: boolean): boolean {
  if (url.protocol === TLS_SCHEME) return true;
  if (url.protocol === PLAINTEXT_SCHEME) return false;
  return configured;
}

/**
 * The URL's `name` component, `component`, percent-decoded, or undefined where it is empty.
 *
 * @throws {ClickHouseConfigError} Naming the component, never its text (it may be the credential), for a `%` that
 * starts no escape or an escape that decodes to no UTF-8 text: the URL parser keeps such a component as written.
 */
function decoded(component: string, name: "user" | "password" | "database"): string | undefined {
  let text: string;
  try {
    text = decodeURIComponent(component);
  } catch (error) {
    if (!(error instanceof URIError)) throw error;
    throw new ClickHouseConfigError(
      `The ClickHouse connection string's ${name} holds a malformed percent escape, so nothing was sent`,
    );
  }
  return text === "" ? undefined : text;
}

/**
 * The connection with a hand-typed connection string lifted into the fields the transport takes.
 *
 * The URI tab clears host, port, user and password when it submits, so for a connection typed there the URL is the
 * only place any of them exist. A pasted URL takes the other path - Studio's URL form fills the fields and stores no
 * connection string - so this runs only for the hand-typed case. Each component still falls back to its field, which
 * is what keeps an unparsable string from emptying a working connection.
 *
 * Through an SSH tunnel Studio rewrote `host` and `port` to the tunnel's local end, so on that path the fields are
 * dialled and the URL's authority is not. A URL that names a host other than the tunnel's far end is refused before
 * anything is sent, rather than read as the far end it does not name.
 *
 * A database is deliberately NOT required: `default` always exists, and a connection that names none resolves against
 * the user's default database on the server, which is `default` on a stock local install.
 */
export function resolveConnection(ctx: Pick<OpenContext, "connection" | "tls" | "tunnelFarEnd">): ResolvedConnection {
  const { connection } = ctx;
  const host = textField(connection, "host");
  const port = portField(connection);
  const user = textField(connection, "user");
  const password = textField(connection, "password");
  const database = textField(connection, "database");
  const connectionString = textField(connection, "connectionString");
  if (!host && !connectionString) throw new ClickHouseConfigError(HOST_REQUIRED);
  const statedSecure = ctx.tls !== undefined && ctx.tls.mode !== "disable";

  const url = connectionString ? parsedUrl(connectionString) : null;
  if (url === null) {
    return {
      host: host || DEFAULT_HOST,
      port: port ?? (statedSecure ? DEFAULT_TLS_PORT : DEFAULT_PORT),
      secure: statedSecure,
      ...(user ? { user } : {}),
      ...(password === undefined ? {} : { password }),
      ...(database === undefined ? {} : { database }),
    };
  }

  const tunnelled = ctx.tunnelFarEnd !== undefined;
  if (
    ctx.tunnelFarEnd !== undefined &&
    url.hostname !== "" &&
    url.hostname.toLowerCase() !== asUrlHostname(ctx.tunnelFarEnd.host, url.protocol)
  ) {
    throw new ClickHouseConfigError(TUNNELLED_URL_REFUSAL);
  }
  const secure = secureForScheme(url, statedSecure);
  // Left to the field when the URL names no port, so the default follows the scheme rather than the plain-HTTP port
  // for an https URL.
  const urlPort = url.port === "" ? undefined : Number(url.port);
  const resolvedHost = tunnelled ? host : url.hostname || host;
  const resolvedPort = tunnelled ? port : (urlPort ?? port);
  const resolvedUser = decoded(url.username, "user") ?? user;
  const credential = decoded(url.password, "password") ?? password;
  const resolvedDatabase = decoded(url.pathname.slice(1), "database") ?? database;
  return {
    host: resolvedHost || DEFAULT_HOST,
    port: resolvedPort ?? (secure ? DEFAULT_TLS_PORT : DEFAULT_PORT),
    secure,
    ...(resolvedUser ? { user: resolvedUser } : {}),
    ...(credential === undefined ? {} : { password: credential }),
    ...(resolvedDatabase === undefined ? {} : { database: resolvedDatabase }),
  };
}

/**
 * A host as a URL of `protocol` spells its authority, in lower case, so a far end compares with a URL's hostname as a
 * host and not as a text: an IPv6 literal bracketed and compressed, a name in either case. Null for a text that is no
 * host.
 */
function asUrlHostname(host: string, protocol: string): string | null {
  const authority = host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
  return parsedUrl(`${protocol}//${authority}`)?.hostname.toLowerCase() ?? null;
}

/** The connection string as a URL, or null for a string that is not one. */
function parsedUrl(text: string): URL | null {
  try {
    return new URL(text);
  } catch {
    return null;
  }
}
