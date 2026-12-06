/**
 * Maps an open's context to the options the REST client opens its transport with (vector-family spec 6.2), after
 * QE1's endpoint check, QE4's credential check, the TLS mapping of QE6, VF1's plaintext rule and the seed stage of
 * 3.12. No socket opens here: every refusal is a `DatabaseConfigError` raised before any client is built, and none
 * repeats the value it refuses.
 *
 * The facts come from the call's context: the connection's fields (`ctx.connection`), the SSL mode with its material
 * (`ctx.tls`), the far end of an SSH tunnel Studio opened (`ctx.tunnelFarEnd`), the seed the connection came from
 * (`ctx.seedId`) and whether its read-only mode refuses writes (`ctx.policy.refuseWrites`). A connection sent to
 * Studio's API arrives as the caller wrote it, so the secret is checked for its type before it is read. A null or an
 * empty string reads as absent, as the dialog writes a blank box.
 *
 * Qdrant has no user name: Studio refuses a connection that sets one before the package is called (the manifest's
 * `connection.refused`), so this module never receives it. The secret, an API key or a JWT, sits in the password and
 * travels as one `api-key` header, set once per connection and never beside an `Authorization` header, in a URL or in
 * a query string. REST on port 6333 is the only port dialled; 6334 (gRPC) and 6335 (peer traffic) never are.
 *
 * Through an SSH tunnel the origin dialled is the local forward, while the endpoint a sentence names, the host the
 * plaintext rule judges and the identity a certificate is checked against are the tunnel's far end.
 *
 * The address literal is checked by the call's egress service when the transport is built (`rest-client.ts`), and the
 * read-only mode's type and the call's deadline are Studio's, so none of them is read here.
 *
 * The parameter is named `config`, as the legacy provider named it, so each rule reads as it did there.
 */
import type { ConnectionFieldValues, TlsSettings, TunnelFarEnd } from "@libredb/provider-sdk/calls";
import { type HttpOrigin, httpOrigin, type TlsMaterial, validateHost, validatePort } from "@libredb/provider-sdk/net";
import manifest from "../libredb-provider.json" with { type: "json" };
import { DatabaseConfigError } from "./errors";
import { plaintextSecretRefusal } from "./plaintext";
import { secretForms } from "./server-text";

/** What the options are read from: the open context's connection, TLS settings, tunnel, seed and read-only mode. */
export interface QdrantConnectionInput {
  readonly connection: ConnectionFieldValues;
  readonly tls?: TlsSettings;
  readonly tunnelFarEnd?: TunnelFarEnd;
  readonly seedId?: string;
  /** The connection's read-only mode (`ctx.policy.refuseWrites`). */
  readonly refuseWrites: boolean;
}

export interface QdrantConnectionOptions {
  /** What is dialled: the validated host and port, the local forward under a tunnel; `https` exactly when TLS is on. */
  readonly origin: HttpOrigin;
  /** The endpoint as configured (the far end under a tunnel), an IPv6 literal without brackets; what sentences name. */
  readonly endpoint: { readonly host: string; readonly port: number };
  /** The SSL / TLS mode as the transport takes it; null for plaintext. */
  readonly tls: TlsMaterial | null;
  /** The headers set once per connection: the one `api-key` header, or none. */
  readonly headers: Readonly<Record<string, string>>;
  /** The session's in-flight bound, which is the transport's socket bound. */
  readonly maxSockets: number;
  /** The most bytes one response may hold. */
  readonly responseCapBytes: number;
  /** `secretForms` of the secret (3.9): empty with no secret. */
  readonly secretForms: readonly string[];
}

/** REST, with TLS or without; the only Qdrant port this provider dials. */
export const QDRANT_DEFAULT_PORT = 6333;
/** The calls in flight for one session, and so the sockets of its one Agent (R44 QM1). */
export const QDRANT_MAX_IN_FLIGHT = 4;
/** The transport's cap on one response: twice the 8 MiB conversion budget (QE13). */
export const QDRANT_RESPONSE_CAP_BYTES = 16 * 1024 * 1024;

/** Printable ASCII: what an `api-key` header carries unchanged. A line break, a NUL, a tab or a non-ASCII character is refused. */
const PRINTABLE_ASCII = /^[\x20-\x7E]+$/;

const SECRET_NOT_PRINTABLE =
  "The connection's password (the API key or JWT) holds a line break, a NUL or another character outside printable ASCII; remove it. Nothing was sent.";
const SEED_REFUSED =
  "This read-only seed connection is refused with this credential, because the mode would promise a boundary the server does not keep; nothing was sent.";
/** How Studio frames a credential warning's message in a sentence. */
const CREDENTIAL_WARNING_FRAME = "Credential warning: ";

/**
 * The manifest's `no-secret` credential warning: the one text both the dialog and the seed stage show, stated once in
 * libredb-provider.json. The manifest's `jwt` warning refuses nothing at the seed stage: the seed schema reads a
 * token's claims, which this stage never does.
 */
const NO_SECRET_WARNING: string = (() => {
  const [engine] = manifest.engines;
  const entry = engine?.connection.credentialWarnings.find((warning) => warning.kind === "no-secret");
  if (entry === undefined) throw new TypeError("The Qdrant manifest states no no-secret credential warning");
  return entry.message;
})();

/** Throws DatabaseConfigError for every refusal of QE1, QE4, QE6, VF1 and the seed stage; never echoes a value. */
export function buildQdrantConnectionOptions(input: QdrantConnectionInput): QdrantConnectionOptions {
  const config = input.connection;
  const farEnd = input.tunnelFarEnd;
  const dialled = httpOrigin("http", config.host, config.port ?? QDRANT_DEFAULT_PORT, configError);
  const endpoint =
    farEnd === undefined
      ? { host: unbracketed(dialled.host), port: dialled.port }
      : {
          host: unbracketed(validateHost(farEnd.host, configError)),
          port: validatePort(farEnd.port, configError),
        };
  const secret = credential(config);
  const tls = tlsMaterial(input.tls, endpoint.host);
  const plaintext = plaintextSecretRefusal({
    host: endpoint.host,
    tunnelled: farEnd !== undefined,
    tls: tls !== null,
    hasSecret: secret !== undefined,
  });
  if (plaintext !== undefined) throw configError(plaintext);
  if (input.refuseWrites && input.seedId !== undefined) seedStage(secret);
  return {
    origin: { scheme: tls === null ? "http" : "https", host: dialled.host, port: dialled.port },
    endpoint,
    tls,
    headers: secret === undefined ? {} : { "api-key": secret },
    maxSockets: QDRANT_MAX_IN_FLIGHT,
    responseCapBytes: QDRANT_RESPONSE_CAP_BYTES,
    secretForms: secretForms(secret === undefined ? [] : [secret]),
  };
}

/**
 * Whether each SSL mode verifies the server's certificate, null for plaintext: Studio's rule for a mode,
 * `rejectUnauthorized ?? mode !== "require"`, the one the legacy provider read through Studio's panel reader.
 * `require` encrypts without checking, because a self-hosted server ordinarily presents a self-signed certificate;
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
    identity,
  };
}

/** A PEM field as bytes; an empty or absent field is left out, because a cleared form field is not a certificate. */
function pem(value: string | undefined): Buffer | undefined {
  return value === undefined || value === "" ? undefined : Buffer.from(value, "utf8");
}

function unbracketed(host: string): string {
  return host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
}

/** QE4: the secret, or undefined with none. */
function credential(config: ConnectionFieldValues): string | undefined {
  const secret = optionalText(config.password, "password");
  if (secret !== undefined && !PRINTABLE_ASCII.test(secret)) throw configError(SECRET_NOT_PRINTABLE);
  return secret;
}

/** 3.12's resolution stage: a read-only seed with no key, which the manifest's `no-secret` warning declares unsafe (QE22). */
function seedStage(secret: string | undefined): void {
  if (secret === undefined) throw configError(`${CREDENTIAL_WARNING_FRAME}${NO_SECRET_WARNING} ${SEED_REFUSED}`);
}

function optionalText(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string") throw configError(`The connection's ${field} must be a string; nothing was sent.`);
  return value;
}

function configError(message: string): DatabaseConfigError {
  return new DatabaseConfigError(message);
}
