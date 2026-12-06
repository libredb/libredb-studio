/**
 * Maps an open's context to the options the gRPC adapter opens its one channel with (vector-family spec 5.2), after
 * E1, E4, VF1, E6 and the seed stage of 3.12. No socket opens here: every refusal is a `DatabaseConfigError` raised
 * before any client is built, and none repeats the value it refuses.
 *
 * The facts come from the call's context: the connection's fields (`ctx.connection`), the SSL / TLS panel
 * (`ctx.tls`), the far end of an SSH tunnel Studio opened (`ctx.tunnelFarEnd`), the seed the connection came from
 * (`ctx.seedId`), the connection's own read-only mode (`ctx.policy.refuseWrites`), the execution profile's
 * (`ctx.policy.readOnly`) and the call's socket egress service (`ctx.socketEgress`). A connection sent to Studio's API
 * arrives as the caller wrote it, so each field is checked for its type before it is read. A null reads as absent, as
 * does an empty string in a text field, which the dialog writes for a blank User or Password.
 *
 * The target is `dns:` and the validated host and port, an IPv6 literal kept in its brackets (E1): grpc-js reads the
 * text before the first colon as a resolver name, so a host named `unix` would otherwise dial a Unix socket. The TLS
 * identity is the tunnel's far end when a tunnel carries the connection, else the host, always set as
 * `grpc.ssl_target_name_override`; an IP identity is overridden with MILVUS_IP_SERVER_NAME, because Node 25 and later
 * and Bun refuse an IP as a TLS server name, and the SDK's `grpcChannelCredentials` verifies the certificate against
 * the IP itself (E6).
 *
 * The endpoint host rule and the TLS panel are the SDK's gRPC entry's (`@libredb/provider-sdk/grpc`), so this module
 * sits on the driver's side of the package's lazy boundary: only wire.ts value-imports it. The credential rules are
 * Milvus's own: a password alone is a token, and a user and a password are a pair (5.2). The read-only mode's type,
 * the seed id's and the call's deadline are Studio's, so none of them is read here.
 *
 * The parameter is named `config`, as the legacy provider named it, so each rule reads as it did there.
 */
import type { X509Certificate } from "node:crypto";
import type { ConnectionFieldValues, SocketEgress, TlsSettings, TunnelFarEnd } from "@libredb/provider-sdk/calls";
import {
  type GrpcConfigWords,
  type GrpcTlsOptions,
  grpcEndpointHost,
  grpcTarget,
  grpcTlsIdentity,
  readGrpcTlsPanel,
} from "@libredb/provider-sdk/grpc";
import { validatePort } from "@libredb/provider-sdk/net";
import manifest from "../libredb-provider.json" with { type: "json" };
import { type EgressLookupSource, egressLookupSource, requireEgress } from "./egress";
import type { MilvusErrorConnection } from "./error-table";
import { DatabaseConfigError } from "./errors";
import { plaintextSecretRefusal } from "./plaintext";
import { secretForms } from "./server-text";

export type MilvusAuth =
  | { readonly kind: "none" }
  | { readonly kind: "password"; readonly user: string; readonly password: string }
  /** The Password or token box with the user empty: sent as base64 of the token (5.2). */
  | { readonly kind: "token"; readonly token: string };

/** Where a read-only mode was set; write-policy.ts words its refusal by it. */
export type MilvusReadOnlySource = "connection" | "seed" | "execution-profile";

/** What the options are read from: the open context's connection, TLS settings, tunnel, seed, policy and egress. */
export interface MilvusConnectionInput {
  readonly connection: ConnectionFieldValues;
  readonly tls?: TlsSettings;
  readonly tunnelFarEnd?: TunnelFarEnd;
  readonly seedId?: string;
  /** The connection's own read-only mode (`ctx.policy.refuseWrites`). */
  readonly refuseWrites: boolean;
  /** The execution profile's read-only boundary (`ctx.policy.readOnly`). */
  readonly executionReadOnly: boolean;
  /** The call's socket egress service (`ctx.socketEgress`); a context without it is refused by name. */
  readonly socketEgress: SocketEgress | undefined;
}

export interface MilvusConnectionOptions {
  /** `dns:<host>:<port>` from the validated parts; the local forward under a tunnel. */
  readonly target: string;
  /** The endpoint as configured (the far end under a tunnel), bare host; what sentences name. */
  readonly endpoint: { readonly host: string; readonly port: number };
  readonly tls?: GrpcTlsOptions;
  readonly auth: MilvusAuth;
  /** Sent on every call as `db_name` (5.2, E16). */
  readonly database: string;
  /** E33's engine principal; absent with no credential. */
  readonly principal?: string;
  readonly readOnly?: MilvusReadOnlySource;
  readonly receiveCapBytes: number;
  /** `secretForms` of everything the credential sends or a server could echo (3.9). */
  readonly secretForms: readonly string[];
  /** The channel's lookup source: the call's socket egress service, every refusal of it recorded (`egress.ts`). */
  readonly lookup: EgressLookupSource;
}

/** The one port Milvus serves gRPC on, with TLS or without (5.2, R04 F4). */
export const MILVUS_DEFAULT_PORT = 19530;
export const MILVUS_DEFAULT_DATABASE = "default";
/** The fixed override for an IP identity: a name that is not an IP; `.invalid` belongs to no host (RFC 6761). */
export const MILVUS_IP_SERVER_NAME = "milvus.invalid";
/** The channel's receive cap (5.6, M9): four times grpc-js's default and twice the byte budget. */
export const MILVUS_RECEIVE_CAP_BYTES = 16 * 1024 * 1024;

/** What the SDK's TLS panel reader words its refusals with: Milvus's name, its own errors and E6's client-certificate preflight. */
const WORDS: GrpcConfigWords = { engine: "Milvus", refuse: configError, wrongType, clientCertificateRefusal };

const FORBIDDEN_IN_CREDENTIAL = /[\r\n\0]/;
/** Milvus's user name rule: at most 32 characters, a letter first (R04 F23, `internal/proxy/util.go`, the user name check). */
const MILVUS_USER_NAME = /^[A-Za-z][A-Za-z0-9_.-]{0,31}$/;
/** Collection, alias and database names (5.6, M10). */
const MILVUS_DATABASE_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,254}$/;

const USER_NAME_RULE =
  "The Milvus user name must start with a letter, hold only letters, digits, _, . and -, and be at most 32 characters.";
const DATABASE_NAME_RULE =
  "The Milvus database name must start with a letter or _, hold only letters, digits and _, and be at most 255 characters.";
/** The extended key usage OIDs a client certificate may carry: clientAuth, or any usage. */
const CLIENT_AUTH = "1.3.6.1.5.5.7.3.2";
const ANY_EXTENDED_KEY_USAGE = "2.5.29.37.0";
const NOT_FOR_CLIENT_AUTH =
  "The client certificate is not issued for client authentication: its extended key usage lacks clientAuth, so Milvus would refuse it. Paste a certificate issued for client use under SSL / TLS.";
const SEED_REFUSED =
  "This read-only seed connection is refused with this credential, because the mode would promise a boundary the server does not keep; nothing was sent.";
/** How Studio frames a credential warning's message in a sentence. */
const CREDENTIAL_WARNING_FRAME = "Credential warning: ";

/** The manifest's credential warnings: the one text the dialog and the seed stage both show, stated once. */
const CREDENTIAL_WARNINGS = (() => {
  const [engine] = manifest.engines;
  const warnings = engine?.connection.credentialWarnings;
  if (warnings === undefined) throw new TypeError("The Milvus manifest states no credential warnings");
  return warnings as ReadonlyArray<{
    readonly kind: string;
    readonly user?: string;
    readonly password?: string;
    readonly message: string;
  }>;
})();

/** Throws DatabaseConfigError for every refusal of E1, E4, VF1, E6, the seed stage and a call with no egress service. */
export function buildMilvusConnectionOptions(input: MilvusConnectionInput): MilvusConnectionOptions {
  const egress = requireEgress(input.socketEgress);
  const config = input.connection;
  const farEnd = input.tunnelFarEnd;
  const targetHost = grpcEndpointHost(config.host, WORDS);
  const targetPort = validatePort(config.port ?? MILVUS_DEFAULT_PORT, configError);
  const endpoint =
    farEnd === undefined
      ? { host: targetHost, port: targetPort }
      : { host: grpcEndpointHost(farEnd.host, WORDS), port: validatePort(farEnd.port, configError) };
  const credential = credentials(config);
  const material = readGrpcTlsPanel(input.tls, WORDS);
  const tls = material === undefined ? undefined : grpcTlsIdentity(material, endpoint.host, MILVUS_IP_SERVER_NAME);
  const plaintext = plaintextSecretRefusal({
    host: endpoint.host,
    tunnelled: farEnd !== undefined,
    tls: tls !== undefined,
    hasSecret: credential.secrets.length > 0,
  });
  if (plaintext !== undefined) throw configError(plaintext);
  const readOnly = readOnlySource(input);
  if (readOnly === "seed") seedStage(credential.raw);
  return {
    target: grpcTarget(targetHost, targetPort),
    endpoint,
    ...(tls === undefined ? {} : { tls }),
    auth: credential.auth,
    database: databaseName(config.database),
    ...(credential.principal === undefined ? {} : { principal: credential.principal }),
    ...(readOnly === undefined ? {} : { readOnly }),
    receiveCapBytes: MILVUS_RECEIVE_CAP_BYTES,
    secretForms: secretForms(credential.secrets),
    lookup: egressLookupSource(egress),
  };
}

/**
 * The facts error-table.ts words its sentences with: the configured endpoint, the TLS identity, the runtime, and the
 * call's deadline D, which a timeout's sentence names.
 */
export function milvusErrorConnection(options: MilvusConnectionOptions, timeoutMs: number): MilvusErrorConnection {
  const { tls } = options;
  return {
    host: options.endpoint.host,
    port: options.endpoint.port,
    ...(tls === undefined
      ? {}
      : { tls: { serverName: tls.identity, clientCertificate: tls.clientCertificate !== undefined } }),
    runtimeReportsTlsCause: typeof Bun === "undefined",
    receiveCapBytes: options.receiveCapBytes,
    timeoutMs,
  };
}

interface Credential {
  readonly auth: MilvusAuth;
  readonly principal?: string;
  readonly secrets: readonly string[];
  /** The credential as configured, for the seed stage. */
  readonly raw: { readonly user?: string; readonly password?: string };
}

/**
 * E4 and 5.2: a pair, a token, or nothing. A user with no password is the pair with an empty password, sent as base64
 * of `user:`; it carries no secret, so VF1 does not refuse it and no secret form is computed.
 */
function credentials(config: ConnectionFieldValues): Credential {
  const user = credential(config.user, "user");
  const password = credential(config.password, "password");
  const raw = { ...(user === undefined ? {} : { user }), ...(password === undefined ? {} : { password }) };
  if (user !== undefined && !MILVUS_USER_NAME.test(user)) throw configError(USER_NAME_RULE);
  if (user !== undefined && password === undefined) {
    return { auth: { kind: "password", user, password: "" }, principal: user, secrets: [], raw };
  }
  if (password === undefined) return { auth: { kind: "none" }, secrets: [], raw };
  if (user !== undefined) {
    return {
      auth: { kind: "password", user, password },
      principal: user,
      secrets: [password, `${user}:${password}`],
      raw,
    };
  }
  const colon = password.indexOf(":");
  return {
    auth: { kind: "token", token: password },
    principal: colon > 0 ? password.slice(0, colon) : "token",
    secrets: colon > 0 ? [password, password.slice(colon + 1)] : [password],
    raw,
  };
}

function credential(value: unknown, field: "user" | "password"): string | undefined {
  const text = optionalText(value, field);
  if (text !== undefined && FORBIDDEN_IN_CREDENTIAL.test(text)) {
    throw configError(`The connection's ${field} holds a line break or a NUL character; remove it. Nothing was sent.`);
  }
  return text;
}

/**
 * 3.12's resolution stage: a read-only seed whose resolved credential the manifest's warnings declare unsafe (E22):
 * the documented `pair`, matched as Studio's dialog matches it (an empty user with a password holding a colon is read as
 * `user:password`, split at the first colon), or no password where the manifest states `no-secret`.
 */
function seedStage(raw: { readonly user?: string; readonly password?: string }): void {
  const user = raw.user ?? "";
  const password = raw.password ?? "";
  const colon = password.indexOf(":");
  const pair =
    user === "" && colon !== -1
      ? { user: password.slice(0, colon), password: password.slice(colon + 1) }
      : { user, password };
  const matched = CREDENTIAL_WARNINGS.find(
    (warning) => warning.kind === "pair" && warning.user === pair.user && warning.password === pair.password,
  );
  const noSecret = password === "" ? CREDENTIAL_WARNINGS.find((warning) => warning.kind === "no-secret") : undefined;
  const warning = matched ?? noSecret;
  if (warning !== undefined) throw configError(`${CREDENTIAL_WARNING_FRAME}${warning.message} ${SEED_REFUSED}`);
}

function databaseName(value: unknown): string {
  const name = optionalText(value, "database") ?? MILVUS_DEFAULT_DATABASE;
  if (!MILVUS_DATABASE_NAME.test(name)) throw configError(DATABASE_NAME_RULE);
  return name;
}

/** The connection's own read-only mode first (a seed's when it carries a seed id), then the execution profile's. */
function readOnlySource(input: MilvusConnectionInput): MilvusReadOnlySource | undefined {
  if (input.refuseWrites) return input.seedId === undefined ? "connection" : "seed";
  return input.executionReadOnly ? "execution-profile" : undefined;
}

function optionalText(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string") throw wrongType(field, "a string");
  return value;
}

function wrongType(field: string, expected: string): DatabaseConfigError {
  return configError(`The connection's ${field} must be ${expected}; nothing was sent.`);
}

function configError(message: string): DatabaseConfigError {
  return new DatabaseConfigError(message);
}

/**
 * Why Milvus would refuse this client certificate, or undefined: an extended key usage that exists and lacks
 * clientAuth, or a validity that has ended. A certificate with no extended key usage extension is accepted, as the
 * server accepts it (R42 F6); `keyUsage` is undefined then, whatever the typings say.
 */
export function clientCertificateRefusal(x509: X509Certificate, now: number): string | undefined {
  const usages: readonly string[] | undefined = x509.keyUsage;
  if (usages !== undefined && !usages.includes(CLIENT_AUTH) && !usages.includes(ANY_EXTENDED_KEY_USAGE)) {
    return NOT_FOR_CLIENT_AUTH;
  }
  if (Date.parse(x509.validTo) < now) {
    return `The client certificate expired on ${x509.validTo}, so Milvus would refuse it: paste a current one under SSL / TLS.`;
  }
  return undefined;
}
