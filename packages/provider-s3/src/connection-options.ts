/**
 * Maps an open's context to the options the session opens its byte transport with. No socket opens here: every
 * refusal is a DatabaseConfigError, raised before any transport exists, in a fixed order, earliest check first, and
 * none repeats the value it refuses.
 *
 * The facts come from the open's context, and from nowhere else: the connection's fields (`ctx.connection`), the SSL
 * mode with its material (`ctx.tls`), the far end of an SSH tunnel Studio opened (`ctx.tunnelFarEnd`), the seed the
 * connection came from (`ctx.seedId`), the connection's own read-only mode (`ctx.policy.refuseWrites`), the execution
 * profile's (`ctx.policy.readOnly`) and the statement timeout the open's caller runs under (`ctx.statementTimeoutMs`).
 * `user` is the access key ID, `password` the secret access key, `region` the signing region and `database` the pinned
 * bucket. The key pair is read from those two fields alone: no environment variable, file, profile or instance
 * metadata, and an agent's dedicated pair arrives in the same two fields, written there by Studio's host. A null or an
 * empty string reads as absent; any other string is read as typed, so a Region or Bucket of spaces is refused by its
 * pattern, never trimmed. A field the package does not read is not refused. Plain HTTP is refused for signed and
 * unsigned connections alike (`plaintext.ts`).
 *
 * Through an SSH tunnel the origin dialled is the local forward, while the endpoint a sentence names, the identity a
 * certificate is checked against and the host the plaintext rule judges are the tunnel's far end. The address literal
 * dialled is checked by the call's egress service when the transport is built (`client.ts`), and the read-only mode's
 * type, the seed id's and the statement timeout's are Studio's, so none of them is checked here.
 *
 * The statement timeout is kept as the session's call timeout, which bounds its later surface calls with
 * `S3_SURFACE_DEADLINE_MS`; an open handed none keeps none, and the surface bound alone applies.
 *
 * The parameter is named `config`, as the legacy provider named it, so each rule reads as it did there.
 *
 * How servers answer the signing region, moved here from Studio's connection field docblock: Garage refuses every
 * request signed for a region other than its `s3_region`; MinIO started with `MINIO_SITE_REGION` refuses bucket and
 * object requests signed for another region but answers ListBuckets signed for `us-east-1`; and RustFS accepts any
 * region.
 */
import type { ConnectionFieldValues, TlsSettings, TunnelFarEnd } from "@libredb/provider-sdk/calls";
import { type HttpOrigin, httpOrigin, type TlsMaterial, validateHost, validatePort } from "@libredb/provider-sdk/net";
import manifest from "../libredb-provider.json" with { type: "json" };
import {
  S3_ACCESS_KEY_ID_MAX_CHARS,
  S3_ACCESS_KEY_ID_MIN_CHARS,
  S3_ACCESS_KEY_ID_PATTERN,
  S3_BUCKET_PATTERN,
  S3_DEFAULT_PORT,
  S3_DEFAULT_REGION,
  S3_MAX_SOCKETS,
  S3_REGION_PATTERN,
  S3_SURFACE_DEADLINE_MS,
} from "./constants";
import { DatabaseConfigError } from "./kinds";
import { plaintextRefusal, S3_PLAINTEXT_REFUSAL } from "./plaintext";
import { secretForms } from "./server-text";
import { tlsMaterial } from "./tls";

// Defined in constants.ts and re-exported here, beside the refusals that use them.
export { S3_ACCESS_KEY_ID_PATTERN, S3_BUCKET_PATTERN, S3_REGION_PATTERN } from "./constants";

export type S3ReadOnlySource = "connection" | "seed" | "execution-profile";

/** What the options are read from: the open context's connection, TLS settings, tunnel, seed, policy and timeout. */
export interface S3ConnectionInput {
  readonly connection: ConnectionFieldValues;
  readonly tls?: TlsSettings;
  readonly tunnelFarEnd?: TunnelFarEnd;
  readonly seedId?: string;
  /** The connection's own read-only mode (`ctx.policy.refuseWrites`). */
  readonly refuseWrites: boolean;
  /** The execution profile's read-only boundary (`ctx.policy.readOnly`). */
  readonly executionReadOnly: boolean;
  /** The statement timeout the open's caller runs under (`ctx.statementTimeoutMs`), kept as the call timeout. */
  readonly statementTimeoutMs?: number;
}

export interface S3Credentials {
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
}

export interface S3ConnectionOptions {
  /** What is dialled: the local forward under an SSH tunnel; "https" exactly when TLS is on. */
  readonly origin: HttpOrigin;
  /** The endpoint as configured (the far end under a tunnel); what sentences name. IPv6 without brackets. */
  readonly endpoint: { readonly scheme: "http" | "https"; readonly host: string; readonly port: number };
  readonly tunnelled: boolean;
  readonly tls: TlsMaterial | null;
  /** The signing region: the Region field, or S3_DEFAULT_REGION when blank. */
  readonly region: string;
  /** Null: unsigned requests (both keys blank). */
  readonly credentials: S3Credentials | null;
  /** The Bucket field, or undefined when blank. */
  readonly pinnedBucket?: string;
  readonly allowInsecureAuth: boolean;
  readonly readOnly?: S3ReadOnlySource;
  /** The statement timeout the open was handed, or undefined when it was handed none. */
  readonly callTimeoutMs?: number;
  /** min(callTimeoutMs, S3_SURFACE_DEADLINE_MS) */
  readonly surfaceTimeoutMs: number;
  /** The session's in-flight bound, which is its transport's socket bound. */
  readonly maxSockets: number;
  /** secretForms([secretAccessKey, accessKeyId]) when signed, [] when unsigned. */
  readonly secretForms: readonly string[];
}

/** Every sentence this module throws but the host and port ones, which are the SDK validators'. */
export const S3_CONNECTION_SENTENCES = Object.freeze({
  wrongType: (field: string, expected: string): string =>
    `The connection's ${field} must be ${expected}; nothing was sent.`,
  keyPair:
    "Access key ID and Secret access key go together: fill in both to sign requests, or clear both to send unsigned requests. Nothing was sent.",
  accessKeyIdCharacters:
    "Access key ID must be printable ASCII without spaces, commas, equals signs or slashes, because it is sent inside the signed Authorization header. Nothing was sent.",
  accessKeyIdLength:
    "Access key ID holds 3 to 512 characters, because S3 servers issue no shorter ID and it is sent inside the signed Authorization header. Nothing was sent.",
  secretMalformed:
    "Secret access key holds a broken character, a lone UTF-16 surrogate, which cannot be used to sign; re-enter it. Nothing was sent.",
  bucket:
    "Bucket must be 1 to 255 letters, digits, dots, hyphens or underscores, starting and ending with a letter or digit. Nothing was sent.",
  region: "Region must be 1 to 64 letters, digits, hyphens or underscores, such as us-east-1. Nothing was sent.",
  plaintext: S3_PLAINTEXT_REFUSAL,
  seedRefused: (refusal: string): string =>
    `${refusal} This read-only seed connection is refused with this credential, because the mode would promise a boundary the server does not keep; nothing was sent.`,
});

/** How Studio frames a credential warning's message in a sentence. */
const CREDENTIAL_WARNING_FRAME = "Credential warning: ";

/** A credential warning as the manifest states it (`connection.credentialWarnings`). */
interface S3CredentialWarning {
  readonly kind: string;
  readonly user?: string;
  readonly password?: string;
  readonly message: string;
}

/** The manifest's credential warnings: the one text the dialog and the seed stage both read, stated once. */
const CREDENTIAL_WARNINGS: readonly S3CredentialWarning[] = (() => {
  const [engine] = manifest.engines;
  const warnings = engine?.connection.credentialWarnings;
  if (warnings === undefined) throw new TypeError("The S3 manifest states no credential warnings");
  return warnings as readonly S3CredentialWarning[];
})();

/** Throws DatabaseConfigError for every open-time refusal, in a fixed order; never echoes a value. */
export function buildS3ConnectionOptions(input: S3ConnectionInput): S3ConnectionOptions {
  const config = input.connection;
  // Every field this package reads, by type, before anything else.
  const user = optionalText(config.user, "user");
  const password = optionalText(config.password, "password");
  const pinnedBucket = optionalText(config.database, "database");
  const regionField = optionalText(config.region, "region");
  const allowInsecureAuth = optionalBoolean(config.allowInsecureAuth, "allowInsecureAuth") === true;
  // The tunnel's far end, set only when Studio opened the connection's tunnel (Studio refuses one that is on and was
  // not opened).
  const farEnd = input.tunnelFarEnd;
  // The dialled host and port, then the far end's.
  const dialled = httpOrigin("http", config.host, config.port ?? S3_DEFAULT_PORT, configError);
  const host = farEnd === undefined ? dialled.host : validateHost(farEnd.host, configError);
  const port = farEnd === undefined ? dialled.port : validatePort(farEnd.port, configError);
  // The key pair, the access key ID's characters and length, the secret's text, the bucket and the region.
  if ((user === undefined) !== (password === undefined)) throw configError(S3_CONNECTION_SENTENCES.keyPair);
  if (user !== undefined && !S3_ACCESS_KEY_ID_PATTERN.test(user))
    throw configError(S3_CONNECTION_SENTENCES.accessKeyIdCharacters);
  if (user !== undefined && (user.length < S3_ACCESS_KEY_ID_MIN_CHARS || user.length > S3_ACCESS_KEY_ID_MAX_CHARS))
    throw configError(S3_CONNECTION_SENTENCES.accessKeyIdLength);
  if (password !== undefined && !password.isWellFormed()) throw configError(S3_CONNECTION_SENTENCES.secretMalformed);
  if (pinnedBucket !== undefined && !S3_BUCKET_PATTERN.test(pinnedBucket))
    throw configError(S3_CONNECTION_SENTENCES.bucket);
  const region = regionField ?? S3_DEFAULT_REGION;
  if (!S3_REGION_PATTERN.test(region)) throw configError(S3_CONNECTION_SENTENCES.region);
  // The TLS panel; identity is the far end under a tunnel, never the local forward.
  const tls = tlsMaterial(input.tls, unbracketed(host));
  // Plain HTTP: no TLS, not loopback, not tunnelled, no consent: refused, signed or unsigned alike.
  const plaintext = plaintextRefusal({
    host,
    tunnelled: farEnd !== undefined,
    tls: tls !== null,
    consent: allowInsecureAuth,
  });
  if (plaintext !== undefined) throw configError(plaintext);
  // The read-only source, and a read-only seed with a credential that would break its promise.
  const readOnly = readOnlySource(input);
  if (readOnly === "seed") {
    const refusal = readOnlySeedRefusal(CREDENTIAL_WARNINGS, user, password);
    if (refusal !== undefined) throw configError(S3_CONNECTION_SENTENCES.seedRefused(refusal));
  }
  const callTimeoutMs = input.statementTimeoutMs;
  const scheme = tls === null ? "http" : "https";
  const credentials =
    user !== undefined && password !== undefined ? { accessKeyId: user, secretAccessKey: password } : null;
  return {
    origin: { scheme, host: dialled.host, port: dialled.port },
    endpoint: { scheme, host: unbracketed(host), port },
    tunnelled: farEnd !== undefined,
    tls,
    region,
    credentials,
    ...(pinnedBucket === undefined ? {} : { pinnedBucket }),
    allowInsecureAuth,
    ...(readOnly === undefined ? {} : { readOnly }),
    ...(callTimeoutMs === undefined ? {} : { callTimeoutMs }),
    surfaceTimeoutMs: Math.min(callTimeoutMs ?? S3_SURFACE_DEADLINE_MS, S3_SURFACE_DEADLINE_MS),
    maxSockets: S3_MAX_SOCKETS,
    // The access key ID is public and still withheld from quoted server text.
    secretForms: credentials === null ? [] : secretForms([credentials.secretAccessKey, credentials.accessKeyId]),
  };
}

/** `${scheme}://${host}:${port}` of the endpoint, with an IPv6 host bracketed: what every sentence names. */
export function s3EndpointText(options: Pick<S3ConnectionOptions, "endpoint">): string {
  const { scheme, host, port } = options.endpoint;
  return `${scheme}://${host.includes(":") ? `[${host}]` : host}:${port}`;
}

/**
 * The seed stage's refusal of a read-only seed whose access key pair is one the manifest's credential warnings declare
 * a published default (a `pair` entry), framed as Studio frames a credential warning, or undefined. The manifest
 * states `pair` entries only; a blank pair is no pair, and half a pair never reaches here.
 */
function readOnlySeedRefusal(
  warnings: readonly S3CredentialWarning[],
  user: string | undefined,
  password: string | undefined,
): string | undefined {
  const pair = warnings.find(
    (warning) => warning.kind === "pair" && warning.user === user && warning.password === password,
  );
  return pair === undefined ? undefined : `${CREDENTIAL_WARNING_FRAME}${pair.message}`;
}

/** The connection's own read-only mode first (a seed's when it carries a seed id), then the execution profile's. */
function readOnlySource(input: S3ConnectionInput): S3ReadOnlySource | undefined {
  if (input.refuseWrites) return input.seedId === undefined ? "connection" : "seed";
  return input.executionReadOnly ? "execution-profile" : undefined;
}

function unbracketed(host: string): string {
  return host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
}

function optionalText(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string") throw configError(S3_CONNECTION_SENTENCES.wrongType(field, "a string"));
  return value;
}

function optionalBoolean(value: unknown, field: string): boolean | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "boolean") throw configError(S3_CONNECTION_SENTENCES.wrongType(field, "true or false"));
  return value;
}

function configError(message: string): DatabaseConfigError {
  return new DatabaseConfigError(message);
}
