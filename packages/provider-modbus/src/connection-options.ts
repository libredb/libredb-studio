/**
 * What an open context says about where to dial, whether to dial it with TLS, and the register map the connection
 * keeps: a pure step over the context, so what it yields is measured without opening anything.
 *
 * The facts come from the call's context: the connection's fields (`ctx.connection`), the SSL mode and its material
 * (`ctx.tls`, whose mode Studio's host has already held to the modes the manifest declares), and the tunnel's far end
 * where Studio opened one (`ctx.tunnelFarEnd`). Through a tunnel `connection.host` and `connection.port` are the
 * tunnel's local end, which the socket dials, and the device's certificate is checked against the far end's host.
 *
 * A field of the wrong type is refused by name, never coerced: the dialog writes a string or a number, so any other
 * value is a caller's defect, and guessing at it would dial something the reader did not type. A field the connection
 * holds as null reads as absent, as the dialog writes a cleared box.
 */
import type { ConnectionFieldValues, TlsSettings, TunnelFarEnd } from "@libredb/provider-sdk/calls";
import type { TlsMaterial } from "@libredb/provider-sdk/net";
import { MODBUS_DEFAULT_PORT } from "./constants";
import { ModbusConfigError } from "./errors";

/** What the endpoint is read from: the open context's connection, TLS settings and tunnel far end. */
export interface ModbusConnectionInput {
  readonly connection: ConnectionFieldValues;
  readonly tls?: TlsSettings;
  readonly tunnelFarEnd?: TunnelFarEnd;
}

/** The dial target: host, port and, for `mbaps`, the TLS the dial states. */
export interface ModbusEndpoint {
  readonly host: string;
  readonly port: number;
  readonly tls?: TlsMaterial;
}

/**
 * Whether each SSL mode verifies the device's certificate, null for plaintext: Studio's rule for a mode,
 * `rejectUnauthorized ?? mode !== "require"`, the one the legacy provider read through Studio's panel reader.
 * `require` encrypts without checking, because a self-hosted device ordinarily presents a self-signed certificate;
 * every `verify-` mode verifies, since Node checks the identity whenever it verifies.
 */
const VERIFY_BY_MODE: Readonly<Record<string, boolean | null>> = Object.freeze({
  disable: null,
  require: false,
  "verify-system": true,
  "verify-ca": true,
  "verify-full": true,
});

const INVALID_SSL_MODE = "Invalid ssl.mode: expected disable, require, verify-system, verify-ca or verify-full";
const CLIENT_PAIR = "Invalid ssl.clientCert and ssl.clientKey: give both or neither";
const NO_FAR_END_HOST =
  "The SSH tunnel's far end names no host, so there is no name to check the server's certificate against.";
const NO_HOST = "The connection names no host, so there is no name to check the server's certificate against.";

/**
 * Host, port and the TLS material. 502 where no port is set, and `127.0.0.1` where no host is: a device on the machine
 * running Studio is the one case a plant engineer reaches with the box left empty.
 *
 * The certificate is checked against the host dialled, or through an SSH tunnel against the tunnel's far end. That
 * name is asked for only when the mode yields TLS: a plaintext dial checks no certificate, so an empty host is dialled
 * as given.
 *
 * @throws {ModbusConfigError} For a host or port of the wrong type, an SSL mode the panel does not define, half a
 *   client pair, and a TLS dial with no name to check the certificate against.
 */
export function modbusEndpoint(input: ModbusConnectionInput): ModbusEndpoint {
  const host = optionalString(input.connection.host, "host") ?? "127.0.0.1";
  const port = optionalNumber(input.connection.port, "port") ?? MODBUS_DEFAULT_PORT;
  const tls = tlsMaterial(input.tls, host, input.tunnelFarEnd);
  return { host, port, ...(tls === null ? {} : { tls }) };
}

/** The register map's text the connection keeps, or undefined where it keeps none. */
export function registerMapOf(connection: ConnectionFieldValues): string | undefined {
  return optionalString(connection.registerMap, "registerMap");
}

/** The TLS the mode yields, or null for plaintext: no settings, or the mode `disable`. */
function tlsMaterial(settings: TlsSettings | undefined, host: string, farEnd: TunnelFarEnd | undefined) {
  if (settings === undefined) return null;
  if (!Object.hasOwn(VERIFY_BY_MODE, settings.mode)) throw new ModbusConfigError(INVALID_SSL_MODE);
  const verify = VERIFY_BY_MODE[settings.mode];
  if (verify === null || verify === undefined) return null;
  const ca = pem(settings.caCert);
  const cert = pem(settings.clientCert);
  const key = pem(settings.clientKey);
  if ((cert === undefined) !== (key === undefined)) throw new ModbusConfigError(CLIENT_PAIR);
  return {
    rejectUnauthorized: settings.rejectUnauthorized ?? verify,
    ...(ca === undefined ? {} : { ca }),
    ...(cert === undefined ? {} : { cert }),
    ...(key === undefined ? {} : { key }),
    identity: identityOf(host, farEnd),
  };
}

/** The name the certificate is checked against: the far end through a tunnel, else the host, without brackets. */
function identityOf(host: string, farEnd: TunnelFarEnd | undefined): string {
  if (farEnd !== undefined) {
    if (farEnd.host === "") throw new ModbusConfigError(NO_FAR_END_HOST);
    return unbracketed(farEnd.host);
  }
  if (host === "") throw new ModbusConfigError(NO_HOST);
  return unbracketed(host);
}

/** A host without the brackets an IPv6 literal is written in; any other host unchanged. */
function unbracketed(host: string): string {
  return host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
}

/** A PEM field as bytes; an empty or absent field is left out, because a cleared form field is not a certificate. */
function pem(value: string | undefined): Buffer | undefined {
  return value === undefined || value === "" ? undefined : Buffer.from(value, "utf8");
}

function wrongType(field: string, expected: string): ModbusConfigError {
  return new ModbusConfigError(`The connection's ${field} must be ${expected}; nothing was sent.`);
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
