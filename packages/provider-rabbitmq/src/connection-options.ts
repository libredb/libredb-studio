/**
 * Maps an open's context to its two endpoints, the management API and the optional AMQP port, after every refusal of
 * the connection rules: the address, the credentials, the TLS settings, the plaintext rule and the Path prefix.
 * Nothing here opens a socket, and every refusal is an own error from `errors.ts` that names the field and never
 * repeats the value. The fields RabbitMQ does not offer (Database, Namespaces, TLS server name) are refused by Studio
 * before the package is called, so this module never receives them.
 *
 * The facts come from the call's context: the connection's fields (`ctx.connection`) and the SSL mode with its
 * material (`ctx.tls`). A connection sent to Studio's API arrives as the caller wrote it, so every field is checked
 * for its type before it is read, and the dialog checks Path prefix and AMQP port with copies of these rules.
 *
 * The parameter is named `config`, as the legacy provider named it, so each rule reads as it did there.
 */
import type { ConnectionFieldValues, TlsSettings } from "@libredb/provider-sdk/calls";
import { type HttpOrigin, httpOrigin, type TlsMaterial } from "@libredb/provider-sdk/net";
import {
  AMQP_PORT_SHAPE,
  configError,
  credentialControl,
  endpointText,
  fieldWrongType,
  PASSWORD_REQUIRED,
  PATH_PREFIX_API_SEGMENT,
  PATH_PREFIX_DOT_SEGMENT,
  PATH_PREFIX_NO_SLASH,
  PATH_PREFIX_NOT_PLAIN,
  PLAINTEXT_REFUSAL,
  USER_COLON,
  USER_REQUIRED,
} from "./errors";
import { RABBITMQ_DEFAULT_MANAGEMENT_PORT } from "./limits";
import { plaintextRefused } from "./plaintext";

/** What the endpoints are read from: the open context's connection and TLS settings. */
export interface RabbitMQConnectionInput {
  readonly connection: ConnectionFieldValues;
  readonly tls?: TlsSettings;
}

export interface ManagementEndpoint {
  /** From httpOrigin(): host in URL form (IPv6 in brackets), scheme from the SSL mode. */
  readonly origin: HttpOrigin;
  /** "" or a validated prefix such as "/rabbitmq", without a trailing "/". */
  readonly pathPrefix: string;
  /** The TLS the SSL mode yields: identity the host unbracketed and without one trailing dot; null for `disable`. */
  readonly tls: TlsMaterial | null;
  readonly username: string;
  readonly password: string;
  /** "{host}:{port}", IPv6 in brackets. */
  readonly display: string;
}

export interface AmqpEndpoint {
  /** IPv6 literal without brackets. */
  readonly host: string;
  readonly port: number;
  readonly tls: TlsMaterial | null;
  readonly username: string;
  readonly password: string;
  readonly display: string;
}

export interface RabbitMQEndpoints {
  readonly management: ManagementEndpoint;
  /** null when AMQP port is empty: browse only. */
  readonly amqp: AmqpEndpoint | null;
}

/** One path segment: RFC 3986 pchar without `%`, so the prefix is sent exactly as typed. */
const PLAIN_SEGMENT = /^[A-Za-z0-9._~!$&'()*+,;=:@-]+$/;
/** A port as digits with no leading zero, so the dialog and the provider read one spelling. */
const PORT_DIGITS = /^[1-9][0-9]{0,4}$/;
/** U+0000 to U+001F and DEL, built from the code points so no control character is written into this file. */
const CONTROL = new RegExp(`[${String.fromCharCode(0)}-${String.fromCharCode(0x1f)}${String.fromCharCode(0x7f)}]`);

/**
 * The Path prefix rule: empty is no prefix; otherwise it starts with `/`, takes no `%`, `?` or `#` and only plain
 * path characters, has no empty, `.` or `..` segment and no segment `api`, and loses one trailing `/`.
 */
export function readPathPrefix(value: unknown): string {
  const text = optionalText(value, "apiPath");
  if (text === undefined) return "";
  if (!text.startsWith("/")) throw configError(PATH_PREFIX_NO_SLASH);
  if (/[%?#]/.test(text)) throw configError(PATH_PREFIX_NOT_PLAIN);
  if (text === "/") return "";
  const prefix = text.endsWith("/") ? text.slice(0, -1) : text;
  const segments = prefix.slice(1).split("/");
  if (segments.some((segment) => segment === "" || segment === "." || segment === ".."))
    throw configError(PATH_PREFIX_DOT_SEGMENT);
  if (segments.some((segment) => !PLAIN_SEGMENT.test(segment))) throw configError(PATH_PREFIX_NOT_PLAIN);
  if (segments.includes("api")) throw configError(PATH_PREFIX_API_SEGMENT);
  return prefix;
}

/** The AMQP port rule: undefined or "" is null, otherwise digits 1 to 65535. */
export function readAmqpPort(value: unknown): number | null {
  const text = optionalText(value, "amqpPort");
  if (text === undefined) return null;
  const port = PORT_DIGITS.test(text) ? Number(text) : Number.NaN;
  if (!(port >= 1 && port <= 65_535)) throw configError(AMQP_PORT_SHAPE);
  return port;
}

/**
 * Every refusal of the connection rules before any socket, each an own error from errors.ts. The management origin's
 * address literal is checked by the call's egress service when the transport is built (`management/client.ts`).
 */
export function readConnectionOptions(input: RabbitMQConnectionInput): RabbitMQEndpoints {
  const config = input.connection;
  const username = usernameOf(config);
  const password = passwordOf(config);
  const pathPrefix = readPathPrefix(config.apiPath);
  const amqpPort = readAmqpPort(config.amqpPort);
  // One Host and one TLS setting for both endpoints: the identity is always the host.
  const probe = httpOrigin("http", config.host, config.port ?? RABBITMQ_DEFAULT_MANAGEMENT_PORT, configError);
  const host = unbracketed(probe.host);
  // One trailing dot of a DNS name is no part of the TLS identity, and Node 24.14.0, Bun 1.4.2 and Node
  // 26.10.0 all send it in SNI (measured), so it is taken off the identity of both endpoints here; the dialled host
  // and the display keep it. An IP literal never ends in a dot.
  const identity = host.endsWith(".") ? host.slice(0, -1) : host;
  const tls = tlsMaterial(input.tls, identity);
  const allowInsecureAuth = optionalBoolean(config.allowInsecureAuth, "allowInsecureAuth") === true;
  // The two endpoints share the host and the TLS setting and neither is ever tunnelled, so one check answers for
  // both, and the one consent box covers both.
  if (plaintextRefused({ host, tunnelled: false, tls: tls !== null, hasPassword: true, consented: allowInsecureAuth }))
    throw configError(PLAINTEXT_REFUSAL);
  const management: ManagementEndpoint = {
    origin: { scheme: tls === null ? "http" : "https", host: probe.host, port: probe.port },
    pathPrefix,
    tls,
    username,
    password,
    display: endpointText(host, probe.port),
  };
  const amqp: AmqpEndpoint | null =
    amqpPort === null ? null : { host, port: amqpPort, tls, username, password, display: endpointText(host, amqpPort) };
  return { management, amqp };
}

/**
 * Whether each SSL mode verifies the broker's certificate, null for plaintext: Studio's rule for a mode,
 * `rejectUnauthorized ?? mode !== "require"`, the one the legacy provider read through Studio's panel reader.
 * `require` encrypts without checking, because a self-hosted broker ordinarily presents a self-signed certificate;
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

/** The TLS the mode yields for `identity`, or null for plaintext: no settings, or the mode `disable`. */
function tlsMaterial(settings: TlsSettings | undefined, identity: string): TlsMaterial | null {
  if (settings === undefined) return null;
  if (!Object.hasOwn(VERIFY_BY_MODE, settings.mode)) throw configError(INVALID_SSL_MODE);
  const verify = VERIFY_BY_MODE[settings.mode];
  if (verify === null || verify === undefined) return null;
  const ca = pem(settings.caCert);
  const cert = pem(settings.clientCert);
  const key = pem(settings.clientKey);
  if ((cert === undefined) !== (key === undefined)) throw configError(CLIENT_PAIR);
  return {
    rejectUnauthorized: settings.rejectUnauthorized ?? verify,
    ...(ca === undefined ? {} : { ca }),
    ...(cert === undefined ? {} : { cert }),
    ...(key === undefined ? {} : { key }),
    identity,
  };
}

/** A PEM field as bytes; an empty or absent field is left out, because a cleared form field is not a certificate. */
function pem(value: string | undefined): Buffer | undefined {
  return value === undefined || value === "" ? undefined : Buffer.from(value, "utf8");
}

function usernameOf(config: ConnectionFieldValues): string {
  const user = optionalText(config.user, "user");
  if (user === undefined) throw configError(USER_REQUIRED);
  if (CONTROL.test(user)) throw configError(credentialControl("Username"));
  if (user.includes(":")) throw configError(USER_COLON);
  return user;
}

function passwordOf(config: ConnectionFieldValues): string {
  const password = optionalText(config.password, "password");
  if (password === undefined) throw configError(PASSWORD_REQUIRED);
  if (CONTROL.test(password)) throw configError(credentialControl("Password"));
  return password;
}

function unbracketed(host: string): string {
  return host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
}

function optionalText(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string") throw configError(fieldWrongType(field, "a string"));
  return value;
}

function optionalBoolean(value: unknown, field: string): boolean | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "boolean") throw configError(fieldWrongType(field, "true or false"));
  return value;
}
