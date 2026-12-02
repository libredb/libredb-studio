/**
 * The read every session of a connection starts from, as an open context gives it: the broker's address, the one group
 * the Database field names or every group, the filters that group reads, and the TLS settings, each checked before any
 * socket exists.
 *
 * The facts come from the call's context: whether TLS carries the connection from its SSL mode (`ctx.tls`), and
 * whether a tunnel carries it from the far end Studio hands on when it opened one (`ctx.tunnelFarEnd`). Through a
 * tunnel `connection.host` and `connection.port` are the tunnel's local end, which the socket dials, and the broker's
 * certificate is checked against the far end's host, so the check names the broker the user asked for and not the
 * local forward.
 *
 * A field of the wrong type is refused by name, never coerced: the dialog writes a string, a number or a boolean, so
 * any other value is a caller's defect, and guessing at it would read something the reader did not ask for. A field
 * the connection holds as null reads as absent, as the dialog writes a cleared box.
 */
import type { ConnectionFieldValues, TlsSettings, TunnelFarEnd } from "@libredb/provider-sdk/calls";
import { DEFAULT_WINDOW_SECONDS, SPARKPLUG_DEFAULT_PORT } from "./constants";
import { SparkplugConfigError } from "./errors";
import type { SparkplugReadRequest } from "./read";
import type { SparkplugTls } from "./session";
import { groupIdIsFilterSafe, readFilters } from "./topics";

/** What the read is built from: the open context's connection, TLS settings and tunnel far end. */
export interface SparkplugConnectionInput {
  readonly connection: ConnectionFieldValues;
  readonly tls?: TlsSettings;
  readonly tunnelFarEnd?: TunnelFarEnd;
}

/** The read every session of the connection starts from: everything but the egress lookup. */
export type SparkplugConnectionRead = Omit<SparkplugReadRequest, "lookup">;

/** The refusal of a client certificate given without its key, or a key without its certificate. */
const CLIENT_PAIR = "Invalid ssl.clientCert and ssl.clientKey: give both or neither";

/**
 * The read of `input`, over the window every read takes unless a console request names its own.
 *
 * @throws {SparkplugConfigError} For a missing broker address, a port outside 1 to 65,535, a group holding an MQTT
 *   filter character, a client certificate without its key or a key without its certificate, and a field of the wrong
 *   type.
 */
export function sparkplugConnectionRead(input: SparkplugConnectionInput): SparkplugConnectionRead {
  const { connection, tls: settings, tunnelFarEnd } = input;
  const host = (optionalString(connection.host, "host") ?? "").trim();
  if (host === "") throw new SparkplugConfigError("A Sparkplug connection needs a broker address.");
  const port = optionalNumber(connection.port, "port") ?? SPARKPLUG_DEFAULT_PORT;
  if (!Number.isInteger(port) || port < 1 || port > 65_535)
    throw new SparkplugConfigError("A Sparkplug connection needs a port between 1 and 65,535.");

  // The Database field names one group, or is empty for every group. Refused here, before any
  // socket exists, because a group holding `+`, `/` or `#` would either widen the subscription
  // past that group or make the filter invalid, and escaping it would hide the mistake.
  const groupId = (optionalString(connection.database, "database") ?? "").trim();
  if (groupId !== "" && !groupIdIsFilterSafe(groupId))
    throw new SparkplugConfigError(
      'A group name cannot contain "+", "#" or "/": those are MQTT filter characters, and a group ' +
        "holding one cannot be subscribed to on its own. Leave the field empty to read every group.",
    );

  return {
    host,
    port,
    groupId,
    filters: readFilters(groupId === "" ? undefined : groupId),
    windowSeconds: DEFAULT_WINDOW_SECONDS,
    tls: sparkplugTls(settings, tunnelFarEnd?.host ?? host),
  };
}

/**
 * The TLS settings as the socket takes them, or null for a plain socket: no settings, or the mode `disable`. The house
 * rule: `require` encrypts and verifies nothing, because a self-hosted broker ordinarily presents a self-signed
 * certificate; every `verify-` mode verifies, and the connection's own flag decides where it is set.
 */
function sparkplugTls(settings: TlsSettings | undefined, identity: string): SparkplugTls | null {
  if (settings === undefined || settings.mode === "disable") return null;
  const ca = nonEmpty(settings.caCert);
  const cert = nonEmpty(settings.clientCert);
  const key = nonEmpty(settings.clientKey);
  if ((cert === undefined) !== (key === undefined)) throw new SparkplugConfigError(CLIENT_PAIR);
  return {
    rejectUnauthorized: settings.rejectUnauthorized ?? settings.mode !== "require",
    ...(ca === undefined ? {} : { ca }),
    ...(cert === undefined ? {} : { cert }),
    ...(key === undefined ? {} : { key }),
    // An IPv6 literal is written in brackets in an address and checked without them.
    identity: identity.startsWith("[") && identity.endsWith("]") ? identity.slice(1, -1) : identity,
  };
}

/** A certificate box's text, or undefined where the box is empty or absent. */
function nonEmpty(value: string | undefined): string | undefined {
  return value === undefined || value === "" ? undefined : value;
}

function wrongType(field: string, expected: string): SparkplugConfigError {
  return new SparkplugConfigError(`The connection's ${field} must be ${expected}; nothing was sent.`);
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
