/**
 * The connection an open is handed, as the `mssql` driver takes it: the endpoint read from the connection's fields, the
 * pool and the timeouts from the open's settings, the TLS options from its TLS mode and the SSH tunnel's far end, and
 * the connector every socket of the pool dials through. The legacy provider's `buildConfig`
 * (src/lib/db/providers/sql/mssql.ts at 99045ca7a), over the `OpenContext` in place of the connection object and the
 * base provider's options.
 *
 * EVERY SOCKET DIALS THROUGH THE EGRESS SERVICE. tedious takes a connector (`options.connector`) in place of its own
 * dial, and the connector here opens the socket with `net.connect`, its `lookup` the one the open's egress service
 * answers for the host (`ctx.socketEgress.lookup(host)`), so the socket is handed only an address Studio's rule admits.
 * An open handed no service dials nothing: it is refused by name (`MSSQL_NO_EGRESS_SERVICE`) before any socket exists.
 *
 * tedious's typings declare the connector as taking no argument; tedious 20.3.0 calls it with the host and port it
 * dials, its own `dns.lookup` and the connect's abort signal (`connectOnPort` in tedious's lib/connection.js), for the
 * first dial and for the server an Azure gateway redirects to alike, and the connector dials that host, never the
 * configured one, so a redirect reaches the server it names. A connector called without a host and a port raises
 * rather than dialling something else, so a tedious that stops handing them fails loudly (egress.test.ts holds the
 * call against the real driver).
 *
 * A REFUSAL OF THE SERVICE IS STUDIO'S OWN ANSWER. tedious wraps whatever the connector rejects with in its own
 * connection error, so the connector records each refusal of the service on the session's dial record (`DialRecord`),
 * and the session's connect passes the recorded refusal on as the very object the service raised. The one error of an
 * answered lookup that is not recorded is the resolver's own (`syscall === "getaddrinfo"`, which `dns.lookup` sets on
 * every failure and Bun sets too): a name no resolver answers is a server that could not be reached.
 */
import * as net from "node:net";
import type { ConnectionFieldValue, OpenContext, PoolSettings, SocketEgress } from "@libredb/provider-sdk/calls";
import type mssql from "mssql";
import { DatabaseConfigError } from "./errors";

/** SQL Server's port where the connection names none. */
export const MSSQL_DEFAULT_PORT = 1433;

/**
 * The statement timeout of a session whose open names none (`OpenContext.statementTimeoutMs`): Studio's default query
 * timeout, which the legacy provider's base class took where its options named none (src/lib/db/types.ts at 99045ca7a,
 * `DEFAULT_QUERY_TIMEOUT`).
 */
export const MSSQL_DEFAULT_REQUEST_TIMEOUT_MS = 60_000;

/**
 * The pool of a session whose open states none (`OpenContext.pool`): Studio's pool defaults, which the legacy
 * provider's base class took where its options named none (src/lib/db/types.ts at 99045ca7a, `DEFAULT_POOL_CONFIG`).
 */
export const MSSQL_DEFAULT_POOL: PoolSettings = { min: 2, max: 10, idleTimeout: 30_000, acquireTimeout: 60_000 };

/** The refusal of an open handed no egress service: no socket is opened without the lookup Studio's rule answers. */
export const MSSQL_NO_EGRESS_SERVICE =
  "This connection was handed no egress service, so SQL Server is not dialled: Studio's host hands one on every call.";

/** The suffix of an Azure SQL Database server's name, which the TLS defaults read. */
const AZURE_SQL_DATABASE_SUFFIX = ".database.windows.net";

/** What a SQL Server connection names, every field read and checked. */
export interface MssqlEndpoint {
  readonly host: string;
  readonly port: number;
  readonly user?: string;
  readonly password?: string;
  readonly database: string;
  /** The named instance, where the connection names one; its port is then read from the SQL Browser. */
  readonly instanceName?: string;
}

/** A text field's value, or undefined where the connection does not set it; any other type is refused by name. */
function textField(
  connection: OpenContext["connection"],
  name: "host" | "user" | "password" | "database" | "instanceName",
): string | undefined {
  const value: ConnectionFieldValue | undefined = connection[name];
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new DatabaseConfigError(`The SQL Server connection's ${name} is not text`);
  return value;
}

/** The port field's value, or undefined where the connection does not set it; any other type is refused by name. */
function portField(connection: OpenContext["connection"]): number | undefined {
  const value = connection.port;
  if (value === undefined) return undefined;
  if (typeof value !== "number") throw new DatabaseConfigError("The SQL Server connection's port is not a number");
  return value;
}

/**
 * The endpoint the connection names. SQL Server takes no connection string, so host and database are required whatever
 * else the connection carries; an empty instance name names no instance, as the legacy provider read it.
 *
 * @throws {DatabaseConfigError} In the legacy provider's words, when the host or the database is missing or empty, and
 *   naming the field, when a field holds a value of the wrong type.
 */
export function readEndpoint(connection: OpenContext["connection"]): MssqlEndpoint {
  const host = textField(connection, "host");
  if (!host) throw new DatabaseConfigError("Host is required for SQL Server");
  const database = textField(connection, "database");
  if (!database) throw new DatabaseConfigError("Database name is required for SQL Server");
  const user = textField(connection, "user");
  const password = textField(connection, "password");
  const instanceName = textField(connection, "instanceName");
  return {
    host,
    port: portField(connection) || MSSQL_DEFAULT_PORT,
    ...(user === undefined ? {} : { user }),
    ...(password === undefined ? {} : { password }),
    database,
    ...(instanceName ? { instanceName } : {}),
  };
}

/** The pool the session opens: the open's settings, or Studio's defaults where the open states none. */
export function poolSettings(ctx: Pick<OpenContext, "pool">): PoolSettings {
  return ctx.pool ?? MSSQL_DEFAULT_POOL;
}

/** A host without the brackets an IPv6 literal is written in; any other host unchanged. */
function unbracketed(host: string): string {
  return host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
}

/** The TLS options tedious is handed. */
export interface MssqlTlsOptions {
  readonly encrypt: boolean;
  readonly trustServerCertificate: boolean;
  /** The name the certificate is checked against, set only through an SSH tunnel. */
  readonly serverName?: string;
}

/**
 * The TLS options of the legacy provider's mode table, read from the open's TLS mode and the server Studio means: the
 * host it dials directly, the SSH tunnel's far end through a tunnel (`ctx.tunnelFarEnd`), where `host` is the tunnel's
 * local forward. Azure is read from that server, and through a tunnel tedious checks the certificate against it
 * (`serverName`). Directly tedious keeps checking the server it dials, and the target of an Azure gateway's redirect,
 * which a `serverName` would override.
 *
 * | TLS mode | encrypt | trustServerCertificate |
 * |---|---|---|
 * | none stated | true | true, but for Azure SQL Database |
 * | `disable` | false | true, but for Azure SQL Database |
 * | `require` | true | true |
 * | any verifying mode | true | false |
 *
 * SQL Server 2022 and later enforce encryption by default, so a connection that states no mode encrypts and trusts a
 * self-signed certificate, but on Azure, whose certificates verify.
 *
 * @throws {DatabaseConfigError} When the tunnel's far end names no host, so there is no name to check against.
 */
export function tlsOptions(ctx: Pick<OpenContext, "tls" | "tunnelFarEnd">, host: string): MssqlTlsOptions {
  const farEnd = ctx.tunnelFarEnd;
  if (farEnd !== undefined && farEnd.host === "") {
    throw new DatabaseConfigError(
      "The SSH tunnel's far end names no host, so there is no name to check the server's certificate against.",
    );
  }
  const identity = unbracketed(farEnd === undefined ? host : farEnd.host);
  const isAzure = identity.endsWith(AZURE_SQL_DATABASE_SUFFIX);

  let encrypt = true;
  let trustServerCertificate = !isAzure;
  const mode = ctx.tls?.mode;
  if (mode !== undefined) {
    if (mode === "disable") {
      encrypt = false;
    } else {
      encrypt = true;
      trustServerCertificate = mode === "require";
    }
  }
  return { encrypt, trustServerCertificate, ...(farEnd === undefined ? {} : { serverName: identity }) };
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
  if (service === undefined) throw new DatabaseConfigError(MSSQL_NO_EGRESS_SERVICE);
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

/** Where tedious asks the connector to dial: the configured server, or the server a redirect names. */
interface DialTarget {
  readonly host: string;
  readonly port: number;
}

/** The connector tedious is handed, in the form it calls it (see the module's docblock). */
export type MssqlConnector = (target?: DialTarget, driverLookup?: unknown, signal?: AbortSignal) => Promise<net.Socket>;

/**
 * The connector every socket of the pool dials through: `net.connect` to the host and port tedious names, its lookup
 * the one `lookupOf` answers for that host, and the dial abandoned when tedious's signal aborts. tedious's own lookup
 * is never used.
 *
 * @throws {Error} When tedious calls it without the host and port it dials, which is a change of the driver and never
 *   guessed at.
 */
export function egressConnector(lookupOf: (host: string) => EgressLookup): MssqlConnector {
  return async (target, _driverLookup, signal) => {
    if (target === undefined || typeof target.host !== "string" || typeof target.port !== "number") {
      throw new Error(
        "tedious called the SQL Server connector without the host and port it dials, so nothing was dialled.",
      );
    }
    signal?.throwIfAborted();
    const lookup = lookupOf(target.host);
    return await new Promise<net.Socket>((resolve, reject) => {
      const socket = net.connect({ host: target.host, port: target.port, lookup });
      const onAbort = () => {
        socket.destroy();
        reject(signal?.reason);
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      socket.once("connect", () => {
        signal?.removeEventListener("abort", onAbort);
        socket.removeListener("error", onError);
        resolve(socket);
      });
      const onError = (error: Error) => {
        signal?.removeEventListener("abort", onAbort);
        socket.destroy();
        reject(error);
      };
      socket.once("error", onError);
    });
  };
}

/** One error token the server sent at login, as tedious emits it. */
export interface LoginErrorToken {
  readonly number: number;
  readonly message: string;
}

/** What the driver's configuration is built from. */
export interface MssqlConfigInput {
  readonly ctx: Pick<OpenContext, "tls" | "tunnelFarEnd" | "pool" | "statementTimeoutMs">;
  readonly endpoint: MssqlEndpoint;
  /** The port dialled: the connection's, or the one the SQL Browser answered for its named instance. */
  readonly port: number;
  /** The lookup source of every socket: the open's egress service, its refusals recorded. */
  readonly lookupOf: (host: string) => EgressLookup;
  /** Called with every error token the server sends while a connection logs in. */
  readonly onErrorMessage: (token: LoginErrorToken) => void;
}

/**
 * The driver's configuration: the endpoint, the pool, the connect and request timeouts, the TLS options and the
 * connector. tedious is never handed an instance name: a named instance's port is read before (`./instance-port`).
 *
 * The open's statement timeout (`OpenContext.statementTimeoutMs`) is kept as the timeout of every request the session
 * sends later, as the legacy provider's query timeout was; it bounds the time to a request's first answer, which is
 * what tedious's request timer measures.
 */
export function mssqlConfig(input: MssqlConfigInput): mssql.config {
  const { ctx, endpoint, port } = input;
  const pool = poolSettings(ctx);
  return {
    ...(endpoint.user === undefined ? {} : { user: endpoint.user }),
    ...(endpoint.password === undefined ? {} : { password: endpoint.password }),
    server: endpoint.host,
    port,
    database: endpoint.database,
    pool: {
      min: pool.min,
      max: pool.max,
      idleTimeoutMillis: pool.idleTimeout,
    },
    options: {
      ...tlsOptions(ctx, endpoint.host),
      connectTimeout: pool.acquireTimeout,
      requestTimeout: ctx.statementTimeoutMs ?? MSSQL_DEFAULT_REQUEST_TIMEOUT_MS,
      connector: egressConnector(input.lookupOf),
    },
    beforeConnect: (connection: unknown) => {
      const emitter = connection as { on(event: string, listener: (token: LoginErrorToken) => void): void };
      emitter.on("errorMessage", input.onErrorMessage);
    },
  };
}
