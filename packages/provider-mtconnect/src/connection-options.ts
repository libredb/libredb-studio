/**
 * The connection's address as the provider dials it (MT-S6, MT-S7): the scheme and TLS material from
 * the SSL / TLS panel, and the path prefix from the dialog's Path prefix field.
 *
 * Under an SSH tunnel the origin dialled is the local forward, while the certificate is checked
 * against the tunnel's far end, which is the agent the user named.
 *
 * The facts come from the open's context: the connection's fields (`ctx.connection`), the SSL mode with its material
 * (`ctx.tls`) and the far end of an SSH tunnel Studio opened (`ctx.tunnelFarEnd`). The address literal is checked by
 * the call's egress service when the transport is built (`provider.ts`), not here. MTConnect takes no secret, so no
 * plaintext rule applies.
 */
import type { ConnectionFieldValues, TlsSettings, TunnelFarEnd } from "@libredb/provider-sdk/calls";
import { type HttpOrigin, httpOrigin, type TlsMaterial } from "@libredb/provider-sdk/net";
import { DatabaseConfigError } from "./errors";

/**
 * The default port, from the Institute's quickstart and cppagent's README, and MEASURED on the
 * pinned image, whose `ExposedPorts` is `5000/tcp`.
 */
export const MTCONNECT_DEFAULT_PORT = 5000;

/** What the endpoint is read from: the open context's connection, TLS settings and tunnel. */
export interface MtcConnectionInput {
  readonly connection: ConnectionFieldValues;
  readonly tls?: TlsSettings;
  readonly tunnelFarEnd?: TunnelFarEnd;
}

export interface MtcEndpoint {
  /** `https` exactly when the SSL / TLS panel gives TLS material. */
  readonly origin: HttpOrigin;
  readonly tls: TlsMaterial | null;
  /** "" or a prefix such as "/mtc", without a trailing "/". */
  readonly pathPrefix: string;
}

const PLAIN_SEGMENT = /^[A-Za-z0-9._~!$&'()*+,;=:@-]+$/;

const PREFIX_NOT_TEXT = "The Path prefix must be text.";
const PREFIX_NO_SLASH = "The Path prefix must begin with /, for example /mtc.";
const PREFIX_NOT_PLAIN =
  "The Path prefix must be a path and nothing else: no query, no fragment, no percent-encoding and no spaces.";
const PREFIX_BAD_SEGMENT = "The Path prefix cannot hold an empty, . or .. segment.";

function configError(message: string): DatabaseConfigError {
  return new DatabaseConfigError(message);
}

/** The prefix a reverse proxy puts in front of the agent, checked as a path only (MT-S6). */
export function readPathPrefix(value: unknown): string {
  if (value === undefined || value === null || value === "") return "";
  if (typeof value !== "string") throw configError(PREFIX_NOT_TEXT);
  if (!value.startsWith("/")) throw configError(PREFIX_NO_SLASH);
  if (value === "/") return "";
  const prefix = value.endsWith("/") ? value.slice(0, -1) : value;
  const segments = prefix.slice(1).split("/");
  if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) {
    throw configError(PREFIX_BAD_SEGMENT);
  }
  if (segments.some((segment) => !PLAIN_SEGMENT.test(segment))) throw configError(PREFIX_NOT_PLAIN);
  return prefix;
}

/** The agent's endpoint: the origin dialled, the TLS material and the path prefix. */
export function mtconnectEndpoint(input: MtcConnectionInput): MtcEndpoint {
  const config = input.connection;
  const pathPrefix = readPathPrefix(config.apiPath);
  const dialled = httpOrigin("http", config.host, config.port ?? MTCONNECT_DEFAULT_PORT, configError);
  const tls = tlsMaterial(input.tls, input.tunnelFarEnd?.host ?? dialled.host);
  return { origin: { ...dialled, scheme: tls === null ? "http" : "https" }, tls, pathPrefix };
}

/**
 * Whether each SSL mode verifies the server's certificate, null for plaintext: Studio's rule for a mode,
 * `rejectUnauthorized ?? mode !== "require"`, the one the legacy provider read through Studio's panel reader.
 * `require` encrypts without checking, because a self-hosted agent ordinarily presents a self-signed certificate;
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

/**
 * The TLS the mode yields, or null for plaintext: no settings, or the mode `disable`. `identity` is the name the
 * certificate is checked against: the endpoint host, the tunnel's far end when a tunnel carries the connection, so it
 * is never the local forward.
 */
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
    identity: unbracketed(identity),
  };
}

/** A PEM field as bytes; an empty or absent field is left out, because a cleared form field is not a certificate. */
function pem(value: string | undefined): Buffer | undefined {
  return value === undefined || value === "" ? undefined : Buffer.from(value, "utf8");
}

function unbracketed(host: string): string {
  return host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
}
