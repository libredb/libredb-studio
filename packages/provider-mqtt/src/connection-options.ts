/**
 * The session options a connection's open context gives: the broker's address, the TLS settings, the credentials and
 * the discovery filter, every typed field bounded and checked before any socket exists.
 *
 * The facts come from the call's context and never from the record's request for them: whether TLS carries the
 * connection from its SSL mode (`ctx.tls`), and whether a tunnel carries it from the far end Studio hands on when it
 * opened one (`ctx.tunnelFarEnd`). Through a tunnel `connection.host` and `connection.port` are the tunnel's local
 * end, which the socket dials, and the broker's certificate is checked against the far end's host.
 *
 * A field of the wrong type is refused by name, never coerced: the dialog writes a string, a number or a boolean, so
 * any other value is a caller's defect, and guessing at it would send something the reader did not type. A field the
 * connection holds as null reads as absent, as the dialog writes a cleared box.
 */
import type { ConnectionFieldValues, TlsSettings, TunnelFarEnd } from "@libredb/provider-sdk/calls";
import { MQTT_DEFAULT_PORT, MQTT_MAX_STRING_BYTES } from "./constants";
import { MqttConfigError } from "./errors";
import { mqttPlaintextRefusal } from "./plaintext";
import type { MqttSessionOptions } from "./session";

/** What the options are read from: the open context's connection, TLS settings and tunnel far end. */
export interface MqttConnectionInput {
  readonly connection: ConnectionFieldValues;
  readonly tls?: TlsSettings;
  readonly tunnelFarEnd?: TunnelFarEnd;
}

/** The options every session of the connection starts from: everything but the egress lookup and the transport. */
export type MqttConnectionOptions = Omit<MqttSessionOptions, "lookup" | "openTransport">;

/**
 * The session options of `input`.
 *
 * @throws {MqttConfigError} For a missing broker address, a port outside 1 to 65,535, an address, username or password
 *   longer than an MQTT string can carry, a field of the wrong type, and a password that would cross the network
 *   without TLS to a host that is not this machine, unless the reader ticked the box that allows it.
 */
export function mqttConnectionOptions(input: MqttConnectionInput): MqttConnectionOptions {
  const { connection, tls: settings, tunnelFarEnd } = input;
  // The typed filter is trimmed here, where it is read; a topic name passed to `readTopics` is not.
  const filter = (optionalString(connection.database, "database") ?? "").trim();
  const host = (optionalString(connection.host, "host") ?? "").trim();
  if (host === "") throw new MqttConfigError("An MQTT connection needs a broker address.");
  const port = optionalNumber(connection.port, "port") ?? MQTT_DEFAULT_PORT;
  if (!Number.isInteger(port) || port < 1 || port > 65_535)
    throw new MqttConfigError("An MQTT connection needs a port between 1 and 65,535.");
  const user = emptyAsAbsent(optionalString(connection.user, "user"));
  const password = emptyAsAbsent(optionalString(connection.password, "password"));
  // EVERY TYPED FIELD THAT BECOMES AN MQTT STRING IS BOUNDED HERE, before a socket exists: `encodeString` refuses a
  // string over 65,535 bytes too, but inside a socket listener, where a throw is an uncaught exception. The filter is
  // bounded where the session reads it.
  for (const [label, value] of [
    ["broker address", host],
    ["username", user ?? ""],
    ["password", password ?? ""],
  ] as const) {
    const bytes = Buffer.byteLength(value, "utf8");
    if (bytes > MQTT_MAX_STRING_BYTES)
      throw new MqttConfigError(
        `An MQTT ${label} holds at most ${MQTT_MAX_STRING_BYTES.toLocaleString("en-US")} bytes, and this ` +
          `one is ${bytes.toLocaleString("en-US")}.`,
      );
  }
  // `disable` is the only SSL mode that means plain TCP.
  const mode = settings?.mode;
  const tls = mode !== undefined && mode !== "disable";
  const refusal = mqttPlaintextRefusal({
    host: tunnelFarEnd?.host ?? host,
    tunnelled: tunnelFarEnd !== undefined,
    tls,
    hasPassword: password !== undefined,
    consented: optionalBoolean(connection.allowInsecureAuth, "allowInsecureAuth") === true,
  });
  if (refusal !== undefined) throw new MqttConfigError(refusal);

  return {
    host,
    port,
    tls,
    // The house rule: `require` encrypts and verifies nothing, because a self-hosted broker ordinarily presents a
    // self-signed certificate; every `verify-` mode verifies, and the connection's own flag decides where it is set.
    ...(tls ? { rejectUnauthorized: settings?.rejectUnauthorized ?? mode !== "require" } : {}),
    // THE CERTIFICATE BELONGS TO THE BROKER, NOT TO THE FORWARD: through a tunnel the identity is the far end.
    ...(tunnelFarEnd === undefined ? {} : { tlsIdentity: tunnelFarEnd.host }),
    ...(nonEmpty(settings?.caCert) === undefined ? {} : { caCert: settings?.caCert }),
    ...(nonEmpty(settings?.clientCert) === undefined ? {} : { clientCert: settings?.clientCert }),
    ...(nonEmpty(settings?.clientKey) === undefined ? {} : { clientKey: settings?.clientKey }),
    ...(user === undefined ? {} : { user }),
    ...(password === undefined ? {} : { password }),
    // The connection's Database field carries the discovery filter.
    ...(filter === "" ? {} : { filter }),
  };
}

/** An empty box is not sent: it reads as absent. */
function emptyAsAbsent(value: string | undefined): string | undefined {
  return value === "" ? undefined : value;
}

/** A certificate box's text, or undefined where the box is empty or absent. */
function nonEmpty(value: string | undefined): string | undefined {
  return value === undefined || value === "" ? undefined : value;
}

function wrongType(field: string, expected: string): MqttConfigError {
  return new MqttConfigError(`The connection's ${field} must be ${expected}; nothing was sent.`);
}

/** A field that holds a string when it is present; null reads as absent (the file header). */
function optionalString(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw wrongType(field, "a string");
  return value;
}

/** A field that holds a number when it is present; null reads as absent (the file header). */
function optionalNumber(value: unknown, field: string): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "number") throw wrongType(field, "a number");
  return value;
}

/** A field that holds a boolean when it is present; null reads as absent (the file header). */
function optionalBoolean(value: unknown, field: string): boolean | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "boolean") throw wrongType(field, "true or false");
  return value;
}
