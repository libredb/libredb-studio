/**
 * Maps an open's context to the options a Redis connection is dialled with. No socket opens here: every refusal is a
 * failure of the package's own raised before any client exists, naming the field and never its value.
 *
 * The facts come from the call's context: the connection's fields (`ctx.connection`: `host`, `port`, `user`,
 * `password`, `database`), the SSL / TLS panel (`ctx.tls`), the far end of an SSH tunnel Studio opened
 * (`ctx.tunnelFarEnd`), whether the session is the agent read-only profile's that sends statements
 * (`ctx.policy.readOnly` and `ctx.policy.sendsStatements`), and the call's deadline. A connection sent to Studio's API
 * arrives as the caller wrote it, so each field is checked for its type before it is read.
 *
 * - **The host and port.** A host is required, as the legacy provider required it; the port is 6379 where the
 *   connection names none.
 * - **The ACL user.** The connection form's Username is the Redis 6 ACL user, and it reaches the driver under
 *   ioredis's own name, `username`. Without it ioredis sends a one-argument `AUTH`, which Redis resolves against
 *   `default`: measured 2026-08-26 against `redis:latest` with `default` left `nopass +@all` and `probe` granted
 *   everything but INFO, with the password alone `ACL WHOAMI` answered `default` and INFO succeeded, and with the user
 *   too WHOAMI answered `probe` and INFO was refused `NOPERM` (D29). It is absent when the field is empty, never `""`:
 *   a plain `requirepass` server has no ACL user to name, and only an absent `username` authenticates as `default`.
 * - **The numbered database** the session is in. Absent or empty means 0, which is what ioredis does with no `db`
 *   option and what a bare `redis-cli` connects to. Anything else that is not digits is refused: the form's Database
 *   field is free text, and `parseInt("testdb")` is NaN, which ioredis read as no database at all and connected to
 *   database 0 without a word.
 * - **TLS.** ioredis hands `tls` straight to `tls.connect`, so the panel's material travels under Node's own names.
 *   `require` encrypts without checking the chain, because a self-hosted Redis presents a self-signed certificate;
 *   every other mode verifies, `verify-system` against the runtime's own trust store with no authority to paste (D26).
 *   An explicit `rejectUnauthorized` always wins. The option is absent for `disable`: ioredis negotiates TLS whenever
 *   `tls` is present, `{}` included. Measured against a TLS-only server (2026-08-23, `redis:latest` with `--port 0
 *   --tls-port 6380`): with `disable` the connection is refused ("Connection is closed."), and with `require` it
 *   connects.
 * - **The far end's name through a tunnel.** ioredis dials the local forward Studio wrote into the connection's host,
 *   which node:tls would otherwise check the certificate against, so through a tunnel the options also carry the far
 *   end's server name and the check of the certificate for it (the SDK's `tlsIdentityOptions`), an IPv6 literal
 *   without its brackets. Directly, neither: node:tls checks the host ioredis dials. A far end that names no host is
 *   refused, never read as the local forward.
 * - **The connect's wait** is what the call has left (`callTimeMs`); a call with no time left is refused before any
 *   socket, since ioredis reads a `connectTimeout` of 0 as no timeout at all.
 *
 * Not read: the call's socket egress service. ioredis 5.11.1 hands a lookup to its socket only through its `tls`
 * options, so a plain connection could not go through it; the package dials as the legacy provider did.
 */
import type { ConnectionFieldValues, TlsSettings, TunnelFarEnd } from "@libredb/provider-sdk/calls";
import { type TlsConnectOptions, tlsIdentityOptions, validatePort } from "@libredb/provider-sdk/net";
import { DatabaseConfigError, TimeoutError } from "./kinds";
import { type Clock, callTimeMs } from "./time";

/**
 * The one spelling of a Sentinel node list (#2314): `host:port` entries joined by single commas, no whitespace, a port
 * on every node, at most 16. A host is a DNS name, an IPv4 literal or a bracketed IPv6 literal. The manifest's field rule
 * states the same source, so the dialog, the seed load and the provider refuse the same lists, and two lists that name
 * the same nodes in the same order are one text in the fingerprint, the agent identity and the provider cache key.
 */
export const SENTINEL_NODES_PATTERN =
  /^(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*|\[[0-9A-Fa-f:.]{2,45}\]):[0-9]{1,5}(?:,(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*|\[[0-9A-Fa-f:.]{2,45}\]):[0-9]{1,5}){0,15}$/;

/** The port a connection that names none is dialled at. */
const REDIS_DEFAULT_PORT = 6379;

/** What the options are read from: the open context's connection, TLS panel, tunnel, profile and deadline. */
export interface RedisConnectionInput {
  readonly connection: ConnectionFieldValues;
  readonly tls?: TlsSettings;
  readonly tunnelFarEnd?: TunnelFarEnd;
  /** The agent read-only profile that sends statements (`ctx.policy.readOnly` and `ctx.policy.sendsStatements`). */
  readonly readOnlyProfile: boolean;
  /** The call's deadline, in epoch milliseconds on `now`'s clock. */
  readonly deadline: number;
  readonly now: Clock;
}

/** The TLS options ioredis hands node:tls, under Node's own names. */
export interface RedisTlsOptions extends Pick<TlsConnectOptions, "servername" | "checkServerIdentity"> {
  readonly rejectUnauthorized: boolean;
  readonly ca?: string;
  readonly cert?: string;
  readonly key?: string;
}

/** A connection's options, read and checked: what every connection of the session is dialled with. */
export interface RedisConnectionOptions {
  /** The host dialled: the local forward under a tunnel. */
  readonly host: string;
  readonly port: number;
  readonly username?: string;
  readonly password?: string;
  /** The numbered database the session is in. */
  readonly database: number;
  /** Absent for plaintext. */
  readonly tls?: RedisTlsOptions;
  readonly readOnlyProfile: boolean;
  /**
   * What the open's call had left when the options were read. A connection the package opens takes its own call's time
   * instead (`openRedisClient`), so a later call's connection never waits what the open had.
   */
  readonly connectTimeoutMs: number;
}

const HOST_REQUIRED = "Redis host is required";
const FAR_END_UNNAMED =
  "The SSH tunnel's far end names no host, so there is no name to check the server's certificate against.";
const NO_TIME_LEFT = "The call reached its deadline before Redis was dialled, so nothing was sent.";

/** Reads the open's context into a connection's options, or throws the refusal of the first field that cannot be used. */
export function buildRedisConnectionOptions(input: RedisConnectionInput): RedisConnectionOptions {
  const config = input.connection;
  const host = optionalText(config.host, "host");
  if (host === undefined) throw new DatabaseConfigError(HOST_REQUIRED);
  const port = config.port === undefined ? REDIS_DEFAULT_PORT : validatePort(config.port, refuse);
  const username = optionalText(config.user, "user");
  const password = optionalText(config.password, "password");
  const database = sessionDatabase(optionalText(config.database, "database"));
  const tls = tlsOptions(input.tls, input.tunnelFarEnd);
  const connectTimeoutMs = callTimeMs(input.deadline, input.now);
  if (connectTimeoutMs === 0) throw new TimeoutError(NO_TIME_LEFT);
  return {
    host,
    port,
    ...(username === undefined ? {} : { username }),
    ...(password === undefined ? {} : { password }),
    database,
    ...(tls === undefined ? {} : { tls }),
    readOnlyProfile: input.readOnlyProfile,
    connectTimeoutMs,
  };
}

/** The numbered database `text` names: 0 when it names none, else its digits, or the legacy provider's refusal. */
function sessionDatabase(text: string | undefined): number {
  if (text === undefined) return 0;
  if (!/^\d+$/.test(text)) {
    throw new DatabaseConfigError(`A Redis database is a number, received ${JSON.stringify(text)}`);
  }
  return Number(text);
}

/** The panel's TLS options, the far end's name and its check added through a tunnel; undefined for plaintext. */
function tlsOptions(tls: TlsSettings | undefined, farEnd: TunnelFarEnd | undefined): RedisTlsOptions | undefined {
  if (tls === undefined || tls.mode === "disable") return undefined;
  const options: RedisTlsOptions = {
    rejectUnauthorized: tls.rejectUnauthorized ?? tls.mode !== "require",
    ...(tls.caCert ? { ca: tls.caCert } : {}),
    ...(tls.clientCert ? { cert: tls.clientCert } : {}),
    ...(tls.clientKey ? { key: tls.clientKey } : {}),
  };
  if (farEnd === undefined) return options;
  const identity = unbracketed(farEnd.host);
  if (identity === "") throw new DatabaseConfigError(FAR_END_UNNAMED);
  return { ...options, ...tlsIdentityOptions(identity) };
}

/** A host without the brackets an IPv6 literal is written in; any other host unchanged. */
function unbracketed(host: string): string {
  return host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
}

/** A text field's value, undefined where the connection leaves it unset or empty; any other type is refused by name. */
function optionalText(value: unknown, field: string): string | undefined {
  if (value === undefined || value === "") return undefined;
  if (typeof value !== "string") {
    throw new DatabaseConfigError(`The connection's ${field} must be a string; nothing was sent.`);
  }
  return value;
}

function refuse(message: string): DatabaseConfigError {
  return new DatabaseConfigError(message);
}
