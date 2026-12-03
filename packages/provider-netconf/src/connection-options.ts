/**
 * A NETCONF connection, read from the open context: where the socket dials, which device a sentence names, and the
 * credential the SSH handshake offers once the device's host key matched its pin.
 *
 * Every value is read from `ctx.connection` by name and held to its type before anything is dialled, so a field of
 * the wrong type is refused naming the field rather than read as absent: the legacy provider read a port that was not
 * a number as no port and dialled 830. The fields are Studio's `host`, `port`, `user`, `password`, `privateKey` and
 * `privateKeyPassphrase`, and `hostKeyFingerprint`, which NETCONF's manifest declares for itself.
 *
 * THE HOST IS THE SOCKET'S. An IPv6 literal written in brackets, `[2001:db8::1]`, has one pair stripped, and the bare
 * spelling is both what the call's egress service is asked for and what `net.connect` is handed, so the host the
 * service checked is the host dialled (the SDK's rule for `SocketEgress.lookup`).
 *
 * THE DEVICE IS THE FAR END. When core runs the session through its SSH tunnel, `connection.host` and `port` hold the
 * tunnel's local forward and `ctx.tunnelFarEnd` the device's own address. The pin is a fingerprint, compared with the
 * key the forward carries, which is the device's own (measured 2026-10-13: through a tunnel the key seen inside the
 * forward is the device's, not the bastion's), and every sentence that names the device names the far end, never the
 * local forward.
 *
 * The credential rules are the legacy ones: an account name, and a key or a password. A connection with neither is
 * refused before anything is dialled, because, MEASURED on the fixture, no credential, an empty password and a wrong
 * password are refused by the device with one sentence, so dialling with nothing learns nothing and leaves a line in
 * the device's authentication log.
 */
import type { OpenContext } from "@libredb/provider-sdk/calls";
import { DatabaseConfigError } from "./kinds";

/** The default port of the NETCONF SSH subsystem, RFC 6242 section 3 (IANA's `netconf-ssh`). */
export const NETCONF_PORT = 830;

/** An address: a host as a socket is handed it, and a port. */
export interface Endpoint {
  readonly host: string;
  readonly port: number;
}

/** The credential the SSH handshake offers, and the pin it checks first. */
export interface NetconfCredential {
  readonly username: string;
  readonly hostKeyFingerprint: string;
  readonly privateKey?: string;
  readonly passphrase?: string;
  readonly password?: string;
}

/** One connection as the dial reads it. */
export interface NetconfConnection {
  /** Where the socket dials: the connection's host, its brackets stripped, and its port. */
  readonly dial: Endpoint;
  /** The device every sentence names: the tunnel's far end when there is one, else `dial`. */
  readonly device: Endpoint;
  readonly credential: NetconfCredential;
}

/** The refusal of a connection that names no address. */
export const NETCONF_NO_ADDRESS = "this connection needs the device's address";
/** The refusal of a connection that names no account. */
export const NETCONF_NO_ACCOUNT = "this connection needs the device's account name";
/** The refusal of a connection that carries neither a key nor a password. */
export const NETCONF_NO_CREDENTIAL = "this connection needs the device's key or its password";
/** The refusal of a port outside the range a TCP port has. */
export const NETCONF_PORT_RANGE = "The connection's port must be a whole number from 1 to 65535; nothing was sent.";

/** `value` as a `type`, undefined when absent, refused naming `field` when it is another type. */
function optional<T extends "string" | "number">(
  value: unknown,
  field: string,
  type: T,
): (T extends "string" ? string : number) | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== type) {
    throw new DatabaseConfigError(`The connection's ${field} must be a ${type}; nothing was sent.`);
  }
  return value as T extends "string" ? string : number;
}

/** A text that holds more than white space, or undefined. */
const text = (value: string | undefined): string | undefined =>
  value !== undefined && value.trim() !== "" ? value : undefined;

/** The host as a socket is handed it: one pair of brackets around an IPv6 literal stripped. */
function bareHost(host: string): string {
  return host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
}

/** `endpoint` as a sentence names it: `host:port`, an IPv6 literal written in brackets. */
export function named(endpoint: Endpoint): string {
  const host = bareHost(endpoint.host);
  return `${host.includes(":") ? `[${host}]` : host}:${endpoint.port}`;
}

/**
 * The connection the open context carries.
 *
 * @throws {DatabaseConfigError} Naming the field, for a field of the wrong type, a port outside 1 to 65535, a missing
 *   address, a missing account, or neither a key nor a password; before anything is looked up or dialled.
 */
export function readConnection(ctx: Pick<OpenContext, "connection" | "tunnelFarEnd">): NetconfConnection {
  const { connection } = ctx;
  const host = optional(connection.host, "host", "string");
  const port = optional(connection.port, "port", "number") ?? NETCONF_PORT;
  const user = optional(connection.user, "user", "string");
  const password = optional(connection.password, "password", "string");
  const privateKey = optional(connection.privateKey, "privateKey", "string");
  const passphrase = optional(connection.privateKeyPassphrase, "privateKeyPassphrase", "string");
  const pin = optional(connection.hostKeyFingerprint, "hostKeyFingerprint", "string");
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new DatabaseConfigError(NETCONF_PORT_RANGE);
  if (host === undefined || bareHost(host).trim() === "") throw new DatabaseConfigError(NETCONF_NO_ADDRESS);
  const username = text(user);
  if (username === undefined) throw new DatabaseConfigError(NETCONF_NO_ACCOUNT);
  if (text(privateKey) === undefined && text(password) === undefined) {
    throw new DatabaseConfigError(NETCONF_NO_CREDENTIAL);
  }
  const dial = { host: bareHost(host), port };
  const far = ctx.tunnelFarEnd;
  return {
    dial,
    device: far === undefined ? dial : { host: bareHost(far.host), port: far.port },
    credential: {
      username,
      hostKeyFingerprint: pin ?? "",
      ...(text(privateKey) === undefined ? {} : { privateKey }),
      ...(text(passphrase) === undefined ? {} : { passphrase }),
      ...(text(password) === undefined ? {} : { password }),
    },
  };
}
