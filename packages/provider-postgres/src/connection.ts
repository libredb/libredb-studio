/**
 * The pool an open is handed, as `pg` takes it: the endpoint read from the connection's fields or its connection
 * string, the pool size and the statement timeout from the open's settings, the TLS options from its TLS mode and the
 * SSH tunnel's far end, and the socket every connection of the pool dials through. The legacy provider's
 * `buildPoolConfig`, `tunnelledServerName` and `buildSSLConfig` (src/lib/db/providers/sql/postgres.ts at 704cd08d5),
 * and the SQL base's cloud-host rule (`shouldEnableSSL`, src/lib/db/providers/sql/sql-base.ts at 704cd08d5), over the
 * `OpenContext` in place of the connection object and the base provider's options.
 *
 * EVERY SOCKET DIALS THROUGH THE EGRESS SERVICE. `pg` builds a connection's socket from its documented `stream`
 * option when it is handed one, a function it calls with the connection's configuration (`Connection`'s constructor
 * in pg's lib/connection.js), and dials it with `stream.connect(port, host)`, or `stream.connect(path)` for a host
 * that names a Unix socket directory (`Client.connect` in pg's lib/client.js); TLS then wraps that very socket
 * (`tls.connect({ socket })`). So every pool here is handed a stream that answers an `EgressSocket`, a `net.Socket`
 * whose `connect(port, host)` dials with the lookup the open's egress service answers for the host
 * (`ctx.socketEgress.lookup(host)`), and whose `connect(path)` is refused, naming the path: a Unix socket is a local
 * file no egress rule admits. The wire-protocol cancel dials its own socket the same way (`egressDial`). An open
 * handed no service dials nothing: it is refused by name (`POSTGRES_NO_EGRESS_SERVICE`) before any socket exists.
 *
 * A REFUSAL OF THE SERVICE IS STUDIO'S OWN ANSWER. `pg` reports a socket's error as the connect's failure, so the
 * socket records each refusal of the service on the session's dial record (`DialRecord`), and the session's connect
 * passes the recorded refusal on as the very object the service raised. The one error of an answered lookup that is
 * not recorded is the resolver's own (`syscall === "getaddrinfo"`, which `dns.lookup` sets on every failure and Bun
 * sets too): a name no resolver answers is a server that could not be reached.
 *
 * Through an SSH tunnel the socket dials the local forward the host wrote into `host` and `port`; `pg` hands its `ssl`
 * options to node:tls beside the host it dials, so the server name sent and the name the certificate is checked
 * against are the tunnel's far end (`ctx.tunnelFarEnd`), never the local forward.
 */
import * as net from "node:net";
import type {
  ConnectionFieldValue,
  OpenContext,
  PoolSettings,
  SocketEgress,
  TlsSettings,
} from "@libredb/provider-sdk/calls";
import { tlsIdentityOptions } from "@libredb/provider-sdk/net";
import type { PoolConfig } from "pg";
import { DatabaseConfigError } from "./errors";
import type { PgCancelDial } from "./wire-cancel";

/** PostgreSQL's port where the connection names none, as the legacy provider defaulted it. */
export const POSTGRES_DEFAULT_PORT = 5432;

/**
 * The pool of a session whose open states none (`OpenContext.pool`): Studio's pool defaults, which the legacy
 * provider's base class took where its options named none (src/lib/db/types.ts at 704cd08d5, `DEFAULT_POOL_CONFIG`).
 */
export const POSTGRES_DEFAULT_POOL: PoolSettings = { min: 2, max: 10, idleTimeout: 30_000, acquireTimeout: 60_000 };

/**
 * The statement timeout of a session whose open names none (`OpenContext.statementTimeoutMs`): Studio's default query
 * timeout, which the legacy provider's base class took where its options named none (src/lib/db/types.ts at
 * 704cd08d5, `DEFAULT_QUERY_TIMEOUT`).
 */
export const POSTGRES_DEFAULT_STATEMENT_TIMEOUT_MS = 60_000;

/** The `application_name` every session announces, which the active-sessions panel reads to name Studio's own. */
export const STUDIO_APPLICATION_NAME = "libredb-studio";

/** The refusal of an open handed no egress service: no socket is opened without the lookup Studio's rule answers. */
export const POSTGRES_NO_EGRESS_SERVICE =
  "This connection was handed no egress service, so PostgreSQL is not dialled: Studio's host hands one on every call.";

/**
 * Why a connection that holds a connection string is refused through an SSH tunnel: the string names the server's
 * address, which the driver would dial past the tunnel, while the tunnel forwards to Host and Port.
 */
export const CONNECTION_STRING_BESIDE_TUNNEL =
  "This connection names its server twice: in Host and Port, which the SSH tunnel forwards to, and in its " +
  "connection string, which would be dialled past the tunnel. Remove the connection string, or turn the tunnel off.";

/** Why `pg` is not let open the Unix socket at `path`: a local file is no address the egress service admits. */
export const unixSocketRefused = (path: string): string =>
  `PostgreSQL is dialled over TCP through Studio's egress service only, so the Unix socket ${path} is not opened. ` +
  "Name the server's host and port instead.";

/**
 * The words a cloud host's name holds, on which a connection that states no TLS mode encrypts without a check: the SQL
 * base's rule (`shouldEnableSSL`).
 */
const CLOUD_HOST_WORDS = ["supabase", "render", "neon", "planetscale", "aws", "azure", "gcp", "cloud"];

/** What a PostgreSQL connection names, every field read and checked. */
export interface PostgresEndpoint {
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
  if (typeof value !== "string") throw new DatabaseConfigError(`The PostgreSQL connection's ${name} is not text`);
  return value;
}

/** The port field's value, or undefined where the connection does not set it; any other type is refused by name. */
function portField(connection: OpenContext["connection"]): number | undefined {
  const value = connection.port;
  if (value === undefined) return undefined;
  if (typeof value !== "number") throw new DatabaseConfigError("The PostgreSQL connection's port is not a number");
  return value;
}

/**
 * The endpoint the connection names. A connection string names the server itself, so a host is required only beside
 * none, as the legacy provider's `validate` read it; an empty string names none. No database is not a mistake: the
 * session then opens the maintenance database (`opensMaintenanceDatabase`).
 *
 * @throws {DatabaseConfigError} In the legacy provider's words, when a connection with no string names no host, and
 *   naming the field, when a field holds a value of the wrong type.
 */
export function readEndpoint(connection: OpenContext["connection"]): PostgresEndpoint {
  const connectionString = textField(connection, "connectionString");
  const host = textField(connection, "host");
  if (!connectionString && !host) throw new DatabaseConfigError("Host is required for PostgreSQL");
  const port = portField(connection);
  const user = textField(connection, "user");
  const password = textField(connection, "password");
  const database = textField(connection, "database");
  return {
    ...(connectionString ? { connectionString } : {}),
    ...(host === undefined ? {} : { host }),
    ...(port === undefined ? {} : { port }),
    ...(user === undefined ? {} : { user }),
    ...(password === undefined ? {} : { password }),
    ...(database === undefined ? {} : { database }),
  };
}

/**
 * Whether the session opens the maintenance database: a connection on discrete fields that names no database, which
 * the legacy provider served as the whole server (#1530). A connection string never does: it names its own.
 */
export function opensMaintenanceDatabase(endpoint: PostgresEndpoint): boolean {
  return !endpoint.connectionString && !endpoint.database;
}

/**
 * Refuses a connection string beside an SSH tunnel, before any socket opens, in the legacy provider's words: `pg` dials
 * the address a string names, so it would reach the server past the tunnel. The host sets the far end only when it
 * opened the tunnel.
 *
 * @throws {DatabaseConfigError} `CONNECTION_STRING_BESIDE_TUNNEL`.
 */
export function assertConnectionStringAdmitted(
  ctx: Pick<OpenContext, "tunnelFarEnd">,
  endpoint: PostgresEndpoint,
): void {
  if (endpoint.connectionString !== undefined && ctx.tunnelFarEnd !== undefined) {
    throw new DatabaseConfigError(CONNECTION_STRING_BESIDE_TUNNEL);
  }
}

/** A host without the brackets an IPv6 literal is written in; any other host unchanged. */
function unbracketed(host: string): string {
  return host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
}

/**
 * Through an SSH tunnel, the server name `pg` sends and the check of the server's certificate, both for the tunnel's
 * far end: `pg` hands its `ssl` options to node:tls beside the host it dials, which through a tunnel is the local
 * forward the host wrote into `host`, so without them the certificate would be checked against the forward. Directly,
 * nothing: `pg` sends the host it dials as the server name and node:tls checks the certificate against it.
 *
 * @throws {DatabaseConfigError} When the tunnel's far end names no host, so there is no name to check against.
 */
function tunnelledServerName(
  ctx: Pick<OpenContext, "tunnelFarEnd">,
): ReturnType<typeof tlsIdentityOptions> | Record<string, never> {
  const farEnd = ctx.tunnelFarEnd;
  if (farEnd === undefined) return {};
  if (farEnd.host === "") {
    throw new DatabaseConfigError(
      "The SSH tunnel's far end names no host, so there is no name to check the server's certificate against.",
    );
  }
  return tlsIdentityOptions(unbracketed(farEnd.host));
}

/**
 * The TLS options of the legacy provider's mode table, read from the open's TLS mode, or, where it states none, the SQL
 * base's cloud-host rule over the server Studio means (the tunnel's far end through a tunnel, since `host` is then its
 * local forward).
 *
 * | TLS mode | options |
 * |---|---|
 * | none stated, a cloud host | `rejectUnauthorized: false` |
 * | none stated, any other host | none: `pg`'s own default, which reads a connection string's `sslmode` |
 * | `disable` | `false`: no TLS |
 * | `require` | `rejectUnauthorized: false` |
 * | `verify-ca`, `verify-system`, `verify-full` | `rejectUnauthorized: true` |
 *
 * Every mode except `require` verifies (D26): `verify-system` checks the chain against the trust store the runtime
 * already has (no `ca` is set, so the runtime's bundled roots decide), while `verify-ca` and `verify-full` check it
 * against the CA the connection carries. A CA, a client certificate and a client key the connection carries are handed
 * on as they are, and through a tunnel the server name and its check name the far end (`tunnelledServerName`).
 *
 * @throws {DatabaseConfigError} From `tunnelledServerName`.
 */
export function sslOptions(
  ctx: Pick<OpenContext, "tls" | "tunnelFarEnd">,
  endpoint: PostgresEndpoint,
): PoolConfig["ssl"] {
  const tls: TlsSettings | undefined = ctx.tls;
  if (tls !== undefined) {
    if (tls.mode === "disable") return false;
    const ssl: Record<string, unknown> = { rejectUnauthorized: tls.mode !== "require" };
    if (tls.caCert) ssl.ca = tls.caCert;
    if (tls.clientCert) ssl.cert = tls.clientCert;
    if (tls.clientKey) ssl.key = tls.clientKey;
    return { ...ssl, ...tunnelledServerName(ctx) } as PoolConfig["ssl"];
  }
  const server = (ctx.tunnelFarEnd?.host ?? endpoint.host ?? "").toLowerCase();
  if (CLOUD_HOST_WORDS.some((word) => server.includes(word))) {
    return { rejectUnauthorized: false, ...tunnelledServerName(ctx) };
  }
  return undefined;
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
  if (service === undefined) throw new DatabaseConfigError(POSTGRES_NO_EGRESS_SERVICE);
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
 * The socket `pg` dials a connection with: a `net.Socket` whose `connect(port, host)` dials with the lookup `lookupOf`
 * answers for that host, and whose `connect(path)`, the form `pg` uses for a Unix socket, is refused naming the path.
 * `pg`'s own dial and its own name resolution are never used.
 *
 * A host the service refuses outright (`lookupOf` throws) and a socket path are answered alike: the socket is never
 * connected and is destroyed with the refusal on the next tick, after `pg` has attached its listeners, so `pg` meets it
 * as it meets any socket that failed to connect.
 */
export class EgressSocket extends net.Socket {
  readonly #lookupOf: (host: string) => EgressLookup;

  constructor(lookupOf: (host: string) => EgressLookup) {
    super();
    this.#lookupOf = lookupOf;
  }

  /** Dials `port` on `host` through the egress lookup; any other form of the call is a socket path, refused. */
  public override connect(...args: unknown[]): this {
    const [port, host] = args;
    if (typeof port !== "number" || typeof host !== "string") {
      return this.refuse(new Error(unixSocketRefused(String(port))));
    }
    let lookup: EgressLookup;
    try {
      lookup = this.#lookupOf(host);
    } catch (error) {
      return this.refuse(error instanceof Error ? error : new Error(String(error)));
    }
    return super.connect({ port, host, lookup });
  }

  /** Destroys the never-connected socket with `error` on the next tick, once its listeners are attached. */
  private refuse(error: Error): this {
    process.nextTick(() => this.destroy(error));
    return this;
  }
}

/** The dial the wire-protocol cancel opens its socket with: an `EgressSocket` over the same lookup source. */
export function egressDial(lookupOf: (host: string) => EgressLookup): PgCancelDial {
  return (port, host) => new EgressSocket(lookupOf).connect(port, host);
}

/** What the pool's configuration is built from. */
export interface PostgresPoolInput {
  readonly ctx: Pick<OpenContext, "tls" | "tunnelFarEnd" | "pool" | "statementTimeoutMs">;
  readonly endpoint: PostgresEndpoint;
  /** The database the pool opens: the connection's own, or the maintenance database where it names none. */
  readonly database: string | undefined;
  /** The lookup source of every socket: the open's egress service, its refusals recorded. */
  readonly lookupOf: (host: string) => EgressLookup;
}

/**
 * The pool's configuration: the pool size and timeouts from the open's settings (Studio's defaults where it states
 * none), the statement timeout (`OpenContext.statementTimeoutMs`, kept as every statement's server-side timeout as the
 * legacy provider's query timeout was), Studio's application name, the TLS options of the mode table, the stream every
 * socket dials through, then the endpoint: a connection string whole, or the connection's own fields, 5432 where it
 * names no port.
 *
 * @throws {DatabaseConfigError} From `sslOptions`.
 */
export function postgresPoolConfig(input: PostgresPoolInput): PoolConfig {
  const { ctx, endpoint } = input;
  const pool = ctx.pool ?? POSTGRES_DEFAULT_POOL;
  const base: PoolConfig = {
    min: pool.min,
    max: pool.max,
    idleTimeoutMillis: pool.idleTimeout,
    connectionTimeoutMillis: pool.acquireTimeout,
    statement_timeout: ctx.statementTimeoutMs ?? POSTGRES_DEFAULT_STATEMENT_TIMEOUT_MS,
    application_name: STUDIO_APPLICATION_NAME,
    ssl: sslOptions(ctx, endpoint),
    stream: () => new EgressSocket(input.lookupOf),
  };

  if (endpoint.connectionString !== undefined) {
    return { ...base, connectionString: endpoint.connectionString };
  }

  return {
    ...base,
    host: endpoint.host,
    port: endpoint.port ?? POSTGRES_DEFAULT_PORT,
    user: endpoint.user,
    password: endpoint.password,
    database: input.database,
  };
}
