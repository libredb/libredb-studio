/**
 * The pool an open is handed, as mysql2 takes it: the endpoint read from the connection's fields or its connection
 * string, the pool size from the open's settings, the TLS options from its TLS mode and the SSH tunnel's far end, and
 * the stream every socket of the pool dials through. The legacy provider's `buildPoolConfig`, `checkedServerName`,
 * `dialTarget`, `buildSSLConfig` and `buildReadOnlyPoolConfig` (src/lib/db/providers/sql/mysql.ts at a3e79b594), and
 * the SQL base's cloud-host rule (`shouldEnableSSL`, src/lib/db/providers/sql/sql-base.ts at a3e79b594), over the
 * `OpenContext` in place of the connection object and the base provider's options.
 *
 * EVERY SOCKET DIALS THROUGH THE EGRESS SERVICE. mysql2 dials a host or a socket path itself only when it is handed no
 * `stream` option, and calls a `stream` function once for every connection it opens (mysql2's documented `stream`
 * option; `Connection`'s constructor in lib/base/connection.js), so every pool here, the read-only one included, is
 * handed a stream that opens the socket with `net.connect`, its `lookup` the one the open's egress service answers for
 * the host (`ctx.socketEgress.lookup(host)`), with the keep-alive and no-delay mysql2 sets on a socket it dials
 * itself. For a connection string the host and port are read from the string as mysql2 reads them
 * (`ConnectionConfig.parseUrl`: the URL's host without the brackets of an IPv6 literal, `localhost` where it names
 * none, and its port, 3306 where it names none), so a `socketPath` the string names is an option mysql2 never dials.
 * An open handed no service dials nothing: it is refused by name (`MYSQL_NO_EGRESS_SERVICE`) before any socket exists.
 *
 * A REFUSAL OF THE SERVICE IS STUDIO'S OWN ANSWER. mysql2 reports a socket's error as the connect's failure, so the
 * stream records each refusal of the service on the session's dial record (`DialRecord`), and the session's connect
 * passes the recorded refusal on as the very object the service raised. The one error of an answered lookup that is
 * not recorded is the resolver's own (`syscall === "getaddrinfo"`, which `dns.lookup` sets on every failure and Bun
 * sets too): a name no resolver answers is a server that could not be reached.
 *
 * Through an SSH tunnel the stream dials the local forward the host wrote into `host` and `port`; in a mode that
 * checks the server's name, mysql2 checks it against its `host` option and offers no other, so that option names the
 * tunnel's far end (`ctx.tunnelFarEnd`) while the socket goes to the forward.
 */
import * as net from "node:net";
import type {
  ConnectionFieldValue,
  OpenContext,
  PoolSettings,
  SocketEgress,
  TlsSettings,
} from "@libredb/provider-sdk/calls";
import type mysql from "mysql2/promise";
import { mysqlStringTLSTheDriverIgnores } from "./connection-string-tls";
import { DatabaseConfigError } from "./errors";

/** MySQL's port where the connection names none, as mysql2 defaults it. */
export const MYSQL_DEFAULT_PORT = 3306;

/**
 * The pool of a session whose open states none (`OpenContext.pool`): Studio's pool defaults, which the legacy
 * provider's base class took where its options named none (src/lib/db/types.ts at a3e79b594, `DEFAULT_POOL_CONFIG`).
 */
export const MYSQL_DEFAULT_POOL: PoolSettings = { min: 2, max: 10, idleTimeout: 30_000, acquireTimeout: 60_000 };

/** The refusal of an open handed no egress service: no socket is opened without the lookup Studio's rule answers. */
export const MYSQL_NO_EGRESS_SERVICE =
  "This connection was handed no egress service, so MySQL is not dialled: Studio's host hands one on every call.";

/**
 * Why a connection that holds a connection string is refused through an SSH tunnel: the string names the server's
 * address, which the driver would dial past the tunnel, while the tunnel forwards to Host and Port.
 */
export const CONNECTION_STRING_BESIDE_TUNNEL =
  "This connection names its server twice: in Host and Port, which the SSH tunnel forwards to, and in its " +
  "connection string, which would be dialled past the tunnel. Remove the connection string, or turn the tunnel off.";

/** Why a connection string that asks for TLS through `parameter`, a parameter mysql2 does not read, is refused. */
export const connectionStringTLSIgnored = (parameter: string): string =>
  `The connection string asks for TLS with ${parameter}, which the MySQL driver does not read, so the connection ` +
  "would not be encrypted. Remove it from the connection string and choose the TLS mode under SSL / TLS instead.";

/**
 * The TLS modes that check the server's name as well as the chain, which mysql2 does under `verifyIdentity`. verify-ca
 * checks the chain only, as MySQL's own VERIFY_CA does: a server's auto-generated certificate names no host.
 */
const CHECKS_SERVER_NAME: ReadonlySet<TlsSettings["mode"]> = new Set<TlsSettings["mode"]>([
  "verify-system",
  "verify-full",
]);

/**
 * The words a cloud host's name holds, on which a connection that states no TLS mode encrypts without a check: the SQL
 * base's rule (`shouldEnableSSL`).
 */
const CLOUD_HOST_WORDS = ["supabase", "render", "neon", "planetscale", "aws", "azure", "gcp", "cloud"];

/** The keep-alive delay mysql2 is handed, which the stream sets on every socket as mysql2 would. */
const KEEP_ALIVE_INITIAL_DELAY_MS = 10_000;

/** What a MySQL connection names, every field read and checked. */
export interface MysqlEndpoint {
  /** The connection string, which then names the server, its credential and its database itself. */
  readonly connectionString?: string;
  readonly host?: string;
  readonly port?: number;
  readonly user?: string;
  readonly password?: string;
  readonly database?: string;
}

/** A text field's value, or undefined where the connection does not set it; any other type is refused by name. */
function textField(
  connection: OpenContext["connection"],
  name: "host" | "user" | "password" | "database" | "connectionString",
): string | undefined {
  const value: ConnectionFieldValue | undefined = connection[name];
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new DatabaseConfigError(`The MySQL connection's ${name} is not text`);
  return value;
}

/** The port field's value, or undefined where the connection does not set it; any other type is refused by name. */
function portField(connection: OpenContext["connection"]): number | undefined {
  const value = connection.port;
  if (value === undefined) return undefined;
  if (typeof value !== "number") throw new DatabaseConfigError("The MySQL connection's port is not a number");
  return value;
}

/**
 * The endpoint the connection names. A connection string names the server and the database itself, so host and
 * database are required only beside none, as the legacy provider's `validate` read them; an empty string names none.
 *
 * @throws {DatabaseConfigError} In the legacy provider's words, when a connection with no string names no host or no
 *   database, and naming the field, when a field holds a value of the wrong type.
 */
export function readEndpoint(connection: OpenContext["connection"]): MysqlEndpoint {
  const connectionString = textField(connection, "connectionString");
  const host = textField(connection, "host");
  const database = textField(connection, "database");
  if (!connectionString) {
    if (!host) throw new DatabaseConfigError("Host is required for MySQL");
    if (!database) throw new DatabaseConfigError("Database name is required for MySQL");
  }
  const port = portField(connection);
  const user = textField(connection, "user");
  const password = textField(connection, "password");
  return {
    ...(connectionString ? { connectionString } : {}),
    ...(host === undefined ? {} : { host }),
    ...(port === undefined ? {} : { port }),
    ...(user === undefined ? {} : { user }),
    ...(password === undefined ? {} : { password }),
    ...(database === undefined ? {} : { database }),
  };
}

/** The pool the session opens: the open's settings, or Studio's defaults where the open states none. */
function poolSettings(ctx: Pick<OpenContext, "pool">): PoolSettings {
  return ctx.pool ?? MYSQL_DEFAULT_POOL;
}

/** A host without the brackets an IPv6 literal is written in; any other host unchanged. */
function unbracketed(host: string): string {
  return host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
}

/** Where a socket goes: a host and a port. */
export interface DialTarget {
  readonly host: string;
  readonly port: number;
}

/**
 * Where every socket of the pool dials: a connection string's host and port as mysql2's `ConnectionConfig.parseUrl`
 * reads them, or the connection's own host and port, 3306 where it names none. Through an SSH tunnel these are the
 * local forward the host wrote into the connection.
 *
 * @throws {TypeError} When the connection string is no URL, as mysql2's own parse throws.
 */
function dialTarget(endpoint: MysqlEndpoint): DialTarget {
  if (endpoint.connectionString !== undefined) {
    const url = new URL(endpoint.connectionString);
    return {
      host: unbracketed(decodeURIComponent(url.hostname)) || "localhost",
      port: Number.parseInt(url.port, 10) || MYSQL_DEFAULT_PORT,
    };
  }
  return { host: endpoint.host ?? "localhost", port: endpoint.port || MYSQL_DEFAULT_PORT };
}

/**
 * Refuses a connection string the driver would dial or encrypt otherwise than the connection asks, before any socket
 * opens, in the legacy provider's words: beside an SSH tunnel (the host sets the far end only when it opened one), the
 * string names the server mysql2 would dial past the tunnel; and a string that asks for TLS through a parameter
 * mysql2 does not read would connect in plaintext.
 *
 * @throws {DatabaseConfigError} `CONNECTION_STRING_BESIDE_TUNNEL`, or `connectionStringTLSIgnored` of the parameter.
 */
export function assertConnectionStringAdmitted(ctx: Pick<OpenContext, "tunnelFarEnd">, endpoint: MysqlEndpoint): void {
  if (endpoint.connectionString === undefined) return;
  if (ctx.tunnelFarEnd !== undefined) throw new DatabaseConfigError(CONNECTION_STRING_BESIDE_TUNNEL);
  const ignoredTLS = mysqlStringTLSTheDriverIgnores(endpoint.connectionString);
  if (ignoredTLS) throw new DatabaseConfigError(connectionStringTLSIgnored(ignoredTLS));
}

/**
 * The name mysql2 checks the server's certificate against, when the open's mode checks one (`CHECKS_SERVER_NAME`), or
 * null: the host it dials directly, the SSH tunnel's far end through a tunnel (`ctx.tunnelFarEnd`), with mysql2's own
 * default host, "localhost", for a connection that names none. A connection string carries its own TLS, so it has none
 * here.
 *
 * An IP address is refused by name: mysql2 sends no server name for one and hands node:tls no host, so the check reads
 * "localhost" on Node.js and the dialled address on Bun, never the address meant (measured on Node.js 24.22.1 and Bun
 * 1.4.4 with mysql2 3.24.6).
 *
 * @throws {DatabaseConfigError} When the tunnel's far end names no host, so there is no name to check against, and when
 *   the name is an IP address.
 */
export function checkedServerName(
  ctx: Pick<OpenContext, "tls" | "tunnelFarEnd">,
  endpoint: MysqlEndpoint,
): string | null {
  if (endpoint.connectionString !== undefined || ctx.tls === undefined) return null;
  const mode = ctx.tls.mode;
  if (!CHECKS_SERVER_NAME.has(mode)) return null;
  const farEnd = ctx.tunnelFarEnd;
  if (farEnd !== undefined && farEnd.host === "") {
    throw new DatabaseConfigError(
      "The SSH tunnel's far end names no host, so there is no name to check the server's certificate against.",
    );
  }
  const name = unbracketed(farEnd === undefined ? endpoint.host || "localhost" : farEnd.host);
  if (net.isIP(name) !== 0) {
    throw new DatabaseConfigError(
      `TLS mode "${mode}" checks the server's name, and the MySQL driver cannot check that name for the IP address ` +
        `${name}. Use the host name the server's certificate carries, or verify-ca with the server's CA certificate.`,
    );
  }
  return name;
}

/**
 * The TLS options of the legacy provider's mode table for a connection with no string, read from the open's TLS mode,
 * or, where it states none, the SQL base's cloud-host rule over the server Studio means (the tunnel's far end through
 * a tunnel, since `host` is then its local forward).
 *
 * | TLS mode | options |
 * |---|---|
 * | none stated, a cloud host | `rejectUnauthorized: false` |
 * | none stated, any other host | no TLS |
 * | `disable` | no TLS |
 * | `require` | `rejectUnauthorized: false` |
 * | `verify-ca` | `rejectUnauthorized: true` |
 * | `verify-system`, `verify-full` | `rejectUnauthorized: true`, `verifyIdentity: true` |
 *
 * Every verifying mode checks the chain: `verify-system` against the trust store the runtime already has (no `ca` is
 * set, so the runtime's bundled roots decide), `verify-ca` and `verify-full` against the CA the connection carries. A
 * CA, a client certificate and a client key the connection carries are handed on as they are.
 */
export function sslOptions(
  ctx: Pick<OpenContext, "tls" | "tunnelFarEnd">,
  endpoint: MysqlEndpoint,
): mysql.SslOptions | undefined {
  const tls = ctx.tls;
  if (tls !== undefined) {
    if (tls.mode === "disable") return undefined;
    const ssl: mysql.SslOptions = { rejectUnauthorized: tls.mode !== "require" };
    if (CHECKS_SERVER_NAME.has(tls.mode)) ssl.verifyIdentity = true;
    if (tls.caCert) ssl.ca = tls.caCert;
    if (tls.clientCert) ssl.cert = tls.clientCert;
    if (tls.clientKey) ssl.key = tls.clientKey;
    return ssl;
  }
  const server = (ctx.tunnelFarEnd?.host ?? endpoint.host ?? "").toLowerCase();
  return CLOUD_HOST_WORDS.some((word) => server.includes(word)) ? { rejectUnauthorized: false } : undefined;
}

/** The egress service's refusal a dial recorded, held so the session passes on the very object. */
export interface DialRecord {
  refusal?: { readonly error: unknown };
}

/** The lookup a socket takes: the service's own type. */
export type EgressLookup = ReturnType<SocketEgress["lookup"]>;

/**
 * The open's egress service, refused by name when the open was handed none, before anything is dialled.
 *
 * @throws {DatabaseConfigError} When the open carries no egress service.
 */
export function requireEgress(service: SocketEgress | undefined): SocketEgress {
  if (service === undefined) throw new DatabaseConfigError(MYSQL_NO_EGRESS_SERVICE);
  return service;
}

/** Whether a lookup's error is the resolver's own failure (`dns.lookup` sets `syscall: "getaddrinfo"`). */
function isResolverError(error: Error): boolean {
  return (error as { syscall?: unknown }).syscall === "getaddrinfo";
}

/**
 * The lookup the socket that dials `host` takes, from `service`, every refusal of the service recorded on `record`.
 *
 * @throws The service's own refusal of a literal address, as the very object, recorded first.
 */
export function egressLookup(service: SocketEgress, host: string, record: DialRecord): EgressLookup {
  let answered: EgressLookup;
  try {
    answered = service.lookup(host);
  } catch (error) {
    record.refusal = { error };
    throw error;
  }
  return ((hostname: string, options: unknown, callback: (error: Error | null, ...rest: unknown[]) => void) =>
    (answered as (...args: unknown[]) => void)(hostname, options, (error: Error | null, ...rest: unknown[]) => {
      if (error && !isResolverError(error)) record.refusal = { error };
      callback(error, ...rest);
    })) as EgressLookup;
}

/**
 * The stream mysql2 calls for every connection it opens: `net.connect` to `target`, its lookup the one `lookupOf`
 * answers for that host, with keep-alive and no-delay set as mysql2 sets them on a socket it dials itself. mysql2's own
 * dial is never used.
 *
 * A host the service refuses outright (`lookupOf` throws) is answered with a socket that is never connected and is
 * destroyed with that refusal on the next tick, after mysql2 has attached its listeners, so mysql2 meets it as it meets
 * any socket that failed to connect: as the failure of that connection's acquisition.
 */
function egressStream(lookupOf: (host: string) => EgressLookup, target: DialTarget): () => net.Socket {
  return () => {
    let lookup: EgressLookup;
    try {
      lookup = lookupOf(target.host);
    } catch (error) {
      const refused = new net.Socket();
      process.nextTick(() => refused.destroy(error instanceof Error ? error : new Error(String(error))));
      return refused;
    }
    const socket = net.connect({ host: target.host, port: target.port, lookup });
    socket.on("connect", () => socket.setKeepAlive(true, KEEP_ALIVE_INITIAL_DELAY_MS));
    socket.setNoDelay(true);
    return socket;
  };
}

/** What the pool's configuration is built from. */
export interface MysqlPoolInput {
  readonly ctx: Pick<OpenContext, "tls" | "tunnelFarEnd" | "pool">;
  readonly endpoint: MysqlEndpoint;
  /** The lookup source of every socket: the open's egress service, its refusals recorded. */
  readonly lookupOf: (host: string) => EgressLookup;
}

/**
 * The pool's configuration: the decoding options first, the pool size, keep-alive, the stream every socket dials
 * through, then the endpoint: a connection string as mysql2's `uri`, beside the host and port read from it, or the
 * connection's own fields with the TLS options of the mode table and, in a mode that checks the server's name, the name
 * as mysql2's `host` (`checkedServerName`).
 *
 * `supportBigNumbers`: without it, mysql2 hands a BIGINT past 2^53 back as a rounded Number. Measured on MySQL 8.4.11
 * through the inline-edit hook: a table holding 9007199254740992 and 9007199254740993 sent BOTH rows to the browser as
 * ...992, the guard asked about ...992 and was told one row matched, and the UPDATE then wrote the NEIGHBOUR's row and
 * reported success. With it, the driver returns a string for the values a Number cannot hold and the edit writes the
 * row the user opened. Nothing narrower changes type: measured on the same server with this on, `SELECT 5` is still the
 * number 5 and `COUNT(*)` is still a number. `bigNumberStrings` is deliberately NOT set: it would turn both of those
 * into strings too, changing types that were never wrong.
 *
 * The other key readings the same hook was measured on (MySQL 8.4.11, 2026-09-18), moved here from its comments: a
 * `DOUBLE` key matched every fractional value put back, 1.5, 0.30000000000000004, 1e21 and 1e300 alike; a `FLOAT`
 * arrives over the binary protocol as the 17-digit 0.10000000149011612, which matched when sent back, and over the
 * text protocol as 0.1, which matched nothing; a `BINARY(16)` key turned into text matched nothing; the default
 * collation is case-insensitive, so `IN ('abc', 'ABC')` counts two rows while `WHERE k = 'abc'` writes to both,
 * which is why the editor asks the server for a grouped count; and the server reads `\'` as an escaped quote, so a
 * value is bound rather than written into the statement with its quote doubled (#290).
 *
 * `dateStrings`: DATE, DATETIME and TIMESTAMP as the text the server sends (#1388). Left to itself mysql2 builds a
 * `Date`, which holds milliseconds and always a time of day, so `DATETIME(6)` lost three digits, a `DATE` became a UTC
 * midnight instant, and every surface showed an ISO form with a `Z` the column does not have. The text is the server's
 * own rendering, in the session `time_zone` for TIMESTAMP, which is also what it accepts in a literal, so an edit or an
 * exported INSERT round-trips it, a zero date included.
 *
 * Both are first so they cover both forms, the structured one and the connection string, which share nothing else.
 *
 * `timezone`: without a zone, mysql2 reads DATE and DATETIME in the process's local zone. Measured under
 * TZ=Europe/Istanbul on MySQL 8.4: a pasted connection string answered `DATE '2026-09-01'` as
 * 2026-08-31T21:00:00.000Z, the previous day, while the structured form answered 2026-09-01. Since `dateStrings` no row
 * is read through it any more; it still decides how a JavaScript `Date` bound as a parameter is written. UTC (`Z`), but
 * where a connection string names its own `timezone`: that is the user's choice, and mysql2 lets an option beat the
 * `uri` (`ConnectionConfig` skips every uri key the options already set), so none is passed then.
 *
 * No `error` listener is needed: mysql2's pool emits only `acquire`, `connection`, `enqueue` and `release`
 * (lib/base/pool.js), and a connection that fails reports through the call that holds it.
 *
 * @throws {DatabaseConfigError} From `checkedServerName`.
 * @throws {TypeError} When the connection string is no URL.
 */
export function mysqlPoolConfig(input: MysqlPoolInput): mysql.PoolOptions {
  const { ctx, endpoint } = input;
  const target = dialTarget(endpoint);
  const base: mysql.PoolOptions = {
    supportBigNumbers: true,
    dateStrings: true,
    connectionLimit: poolSettings(ctx).max,
    waitForConnections: true,
    queueLimit: 0,
    enableKeepAlive: true,
    keepAliveInitialDelay: KEEP_ALIVE_INITIAL_DELAY_MS,
    stream: egressStream(input.lookupOf, target),
  };

  if (endpoint.connectionString !== undefined) {
    const namesTimezone = new URL(endpoint.connectionString).searchParams.has("timezone");
    return {
      ...base,
      ...(namesTimezone ? {} : { timezone: "Z" }),
      host: target.host,
      port: target.port,
      uri: endpoint.connectionString,
    };
  }

  const serverName = checkedServerName(ctx, endpoint);
  const farEnd = ctx.tunnelFarEnd;
  const named = serverName !== null && farEnd !== undefined ? { host: serverName, port: farEnd.port } : target;
  return {
    ...base,
    host: named.host,
    port: named.port,
    user: endpoint.user,
    password: endpoint.password,
    database: endpoint.database,
    ssl: sslOptions(ctx, endpoint),
    timezone: "Z",
  };
}

/**
 * The pool `queryReadOnly` runs on: the main pool's shape, its stream included, with `multipleStatements` forced off
 * and the connection string's own `multipleStatements` parameter stripped, because through mysql2 a `uri` key beats a
 * same-named option the pool was handed (measured 2026-10-09: `mysql://...?multipleStatements=true` with
 * `multipleStatements: false` in the options RAN the `;`-joined text).
 *
 * The `flags` parameter is stripped too, and the capability removed by the `flags` OPTION: mysql2 also reads client
 * flags from the uri, and `flags=MULTI_STATEMENTS` there turned the capability back on under
 * `multipleStatements: false` (measured 2026-10-13 on MySQL 26.7.0 and MariaDB 12.3.2: `SELECT 1; SELECT 2` answered
 * two result sets). An option the pool is handed beats the uri, so `-MULTI_STATEMENTS` holds whatever the string says.
 *
 * A pool of two: the agent sends one tool at a time, and the second slot absorbs a host that drives the profile
 * directly. `waitForConnections` queues a third caller rather than failing it.
 */
export function mysqlReadOnlyPoolConfig(config: mysql.PoolOptions): mysql.PoolOptions {
  const singleStatement = { multipleStatements: false, flags: ["-MULTI_STATEMENTS"], connectionLimit: 2 };
  if (typeof config.uri === "string") {
    const url = new URL(config.uri);
    url.searchParams.delete("multipleStatements");
    url.searchParams.delete("flags");
    return { ...config, uri: url.toString(), ...singleStatement };
  }
  return { ...config, ...singleStatement };
}
