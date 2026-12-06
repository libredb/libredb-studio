/**
 * The connection an open is handed, resolved into the endpoint the transport dials: its host, port, TLS and
 * credential, with a typed `libsql://` URL read into them.
 */
import type { ConnectionFieldValue, OpenContext } from "@libredb/provider-sdk/calls";
import { LibSQLConfigError } from "./errors";

/**
 * The credential is a token rather than a password, and it arrives in the query
 * string rather than in the authority: `libsql://<db>.turso.io?authToken=<jwt>` is
 * the form Turso's own CLI prints.
 */
const URL_AUTH_PARAM = "authToken";

/** sqld's own default HTTP port. */
export const DEFAULT_PORT = 8080;

/**
 * 443, and not a libSQL-specific number: the TLS deployment this reaches is Turso
 * Cloud, which serves every database on the ordinary HTTPS port of a hostname
 * that identifies the database.
 */
export const DEFAULT_TLS_PORT = 443;

const DEFAULT_HOST = "localhost";

/**
 * The refusal of a typed URL whose host is not the SSH tunnel's far end: the tunnel forwards to the Host field, and the
 * URL's authority is never dialled past it, so a URL naming another host would be answered by a server it does not name.
 */
export const TUNNELLED_URL_REFUSAL =
  "This connection's SSH tunnel forwards to its Host field, but its libsql:// URL names another host, so nothing was sent. Make the URL's host the Host field's, or remove the URL.";

/** What the transport needs of a connection, every field resolved. */
export interface ResolvedConnection {
  readonly host: string;
  readonly port: number;
  /** HTTPS when true: every TLS mode but `disable`; plain HTTP for `disable` and for a connection that states none. */
  readonly secure: boolean;
  readonly user?: string;
  readonly password?: string;
}

/** A text field's value, or undefined where the connection does not set it; any other type is refused by name. */
function textField(connection: OpenContext["connection"], name: "host" | "user" | "password" | "connectionString") {
  const value: ConnectionFieldValue | undefined = connection[name];
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new LibSQLConfigError(`The libSQL connection's ${name} is not text`);
  return value;
}

/** The port field's value, or undefined where the connection does not set it; any other type is refused by name. */
function portField(connection: OpenContext["connection"]): number | undefined {
  const value = connection.port;
  if (value === undefined) return undefined;
  if (typeof value !== "number") throw new LibSQLConfigError("The libSQL connection's port is not a number");
  return value;
}

/**
 * The connection with a hand-typed `libsql://` URL resolved into fields.
 *
 * `libsql://` implies TLS, which is why the scheme carries no second form here:
 * Turso serves every database over HTTPS on 443, and a self-hosted plaintext
 * server is reached through the host/port fields with TLS off. Inventing a
 * `libsql+http://` scheme no libSQL tool emits would be worse than that gap.
 *
 * A URL authenticates with a TOKEN, its `authToken` query parameter, or the password in its
 * authority, so `user` is dropped on this path: the transport sends HTTP Basic
 * for any connection that names a user, and a seed or a stored record carrying
 * both a URL and a user must still send `Bearer <token>`. The URL's own user
 * name is not read either.
 *
 * A string that is not a URL is the legacy provider's behaviour kept as it was (backlog
 * D232): the string is ignored and the host and port fields are used, with the user
 * dropped as on every connection-string path.
 *
 * Through an SSH tunnel the host rewrote `host` and `port` to the tunnel's local end, so
 * on that path the fields are dialled and the URL's authority is not. A URL that names a
 * host other than the tunnel's far end is refused before anything is sent, rather than
 * read as the far end it does not name.
 */
export function resolveConnection(ctx: Pick<OpenContext, "connection" | "tls" | "tunnelFarEnd">): ResolvedConnection {
  const { connection } = ctx;
  const host = textField(connection, "host");
  const port = portField(connection);
  const user = textField(connection, "user");
  const password = textField(connection, "password");
  const connectionString = textField(connection, "connectionString");
  const statedSecure = ctx.tls !== undefined && ctx.tls.mode !== "disable";

  const url = connectionString ? parsedUrl(connectionString) : null;
  if (url === null) {
    if (!host && !connectionString) {
      throw new LibSQLConfigError('A host is required for libSQL (or a libsql:// URL in "connectionString")');
    }
    return {
      host: host || DEFAULT_HOST,
      port: port ?? (statedSecure ? DEFAULT_TLS_PORT : DEFAULT_PORT),
      secure: statedSecure,
      ...(user && !connectionString ? { user } : {}),
      ...(password === undefined ? {} : { password }),
    };
  }

  const token = url.searchParams.get(URL_AUTH_PARAM);
  const tunnelled = ctx.tunnelFarEnd !== undefined;
  if (
    ctx.tunnelFarEnd !== undefined &&
    url.hostname !== "" &&
    url.hostname.toLowerCase() !== asUrlHostname(ctx.tunnelFarEnd.host)
  ) {
    throw new LibSQLConfigError(TUNNELLED_URL_REFUSAL);
  }
  // A URL implies TLS: the connection's own mode where it states one, `require` where it states none.
  const secure = ctx.tls === undefined ? true : statedSecure;
  const urlPort = url.port === "" ? undefined : Number(url.port);
  const resolvedHost = tunnelled ? host : url.hostname || host;
  const resolvedPort = tunnelled ? port : (urlPort ?? port);
  const resolved = token ?? (url.password === "" ? password : decodeURIComponent(url.password));

  return {
    host: resolvedHost || DEFAULT_HOST,
    port: resolvedPort ?? (secure ? DEFAULT_TLS_PORT : DEFAULT_PORT),
    secure,
    ...(resolved === undefined ? {} : { password: resolved }),
  };
}

/**
 * A host as a URL's authority spells it, in lower case, so a far end compares with a URL's hostname as a host and not
 * as a text: an IPv6 literal bracketed and compressed, a name in either case (a `libsql://` URL keeps its host's case,
 * since the scheme is not one the URL standard lowers). Null for a text that is no host.
 */
function asUrlHostname(host: string): string | null {
  const authority = host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
  return parsedUrl(`libsql://${authority}`)?.hostname.toLowerCase() ?? null;
}

/** The connection string as a URL, or null for a string that is not one. */
function parsedUrl(text: string): URL | null {
  try {
    return new URL(text);
  } catch {
    return null;
  }
}
