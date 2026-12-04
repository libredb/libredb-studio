/**
 * Maps an open's context to the options the gRPC adapter opens its one channel with (spec 6.1), after the checks of
 * spec E1, E2 and E5 and the TLS panel check of 6.1. No socket opens here: every refusal is a DatabaseConfigError
 * raised before any client is built, and none repeats the value it refuses.
 *
 * The facts come from the call's context: the connection's fields (`ctx.connection`), the SSL / TLS panel
 * (`ctx.tls`), the far end of an SSH tunnel Studio opened (`ctx.tunnelFarEnd`), the seed the connection came from
 * (`ctx.seedId`), the connection's own read-only mode (`ctx.policy.refuseWrites`), the execution profile's
 * (`ctx.policy.readOnly`) and the call's socket egress service (`ctx.socketEgress`), which the channel dials through.
 * A connection sent to Studio's API arrives as the caller wrote it, so each field is checked for its type before it is
 * read: a field that is not the type the connection form declares for it is refused, naming the field. A null reads
 * as absent, as a JSON body writes an absent field, and so does an empty string in a text field, which the dialog
 * writes for a blank User or Password (spec E2). The read-only mode's type, the seed id's and the call's deadline are
 * Studio's, so none of them is read here.
 *
 * The target is `dns:` and the validated host and port, an IPv6 literal kept in its brackets (spec E1): grpc-js reads
 * the text before the first colon as a resolver name, so without the scheme the host `unix` would dial a Unix socket,
 * and without the brackets `::1:2379` is the address `::1:2379` on port 443.
 *
 * The TLS identity is the tunnel's far end when a tunnel carries the connection, else the host, and it is always set
 * as `grpc.ssl_target_name_override`, because grpc-js otherwise takes the server name from the dial target, which
 * through a tunnel is always 127.0.0.1 (spec E5). An IP identity is overridden with ETCD_IP_SERVER_NAME, because Node
 * 25 and later and Bun refuse an IP as a TLS server name, and the SDK's channel credentials verify the certificate
 * against the IP itself (reconciliation D0-3).
 *
 * The endpoint host rule and the TLS panel are the SDK's gRPC entry's (`readGrpcTlsPanel`, `grpcTlsIdentity`,
 * `grpcEndpointHost` and `grpcTarget` of `@libredb/provider-sdk/grpc`), so this module sits on the driver's side of
 * the package's lazy boundary: only wire.ts and grpc-client.ts import it.
 *
 * The parameter is named `config`, as the legacy provider named it, so each rule reads as it did there; one connection
 * is one cluster (spec 6.1), so no `database` field is read.
 */
import { X509Certificate } from "node:crypto";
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
import { ETCD_DEFAULT_PORT, ETCD_IP_SERVER_NAME, ETCD_RECEIVE_CAP_BYTES } from "./constants";
import { type EgressLookupSource, egressLookupSource, requireEgress } from "./egress";
import type { EtcdErrorConnection } from "./errors";
import { DatabaseConfigError } from "./kinds";

export type EtcdAuthMode =
  | { readonly kind: "none" }
  /** A user and a password; with a client certificate too, etcd authenticates the password (spec 6.1). */
  | { readonly kind: "password"; readonly user: string; readonly password: string }
  /** A client certificate and no password: etcd reads its Common Name as the user under RBAC. */
  | { readonly kind: "certificate" };

/** Where a read-only mode was set (spec E6): the connection's own, a seed's, or the execution profile's. */
export type EtcdReadOnlySource = "seed" | "connection" | "execution-profile";

/** What the options are read from: the open context's connection, TLS settings, tunnel, seed, policy and egress. */
export interface EtcdConnectionInput {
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

export interface EtcdConnectionOptions {
  /** `dns:<host>:<port>` from the validated parts, an IPv6 literal bracketed (spec E1); the local forward under a tunnel. */
  readonly target: string;
  /**
   * The endpoint as configured (the tunnel's far end when there is one): what 5.6's sentences and the
   * endpoint rows name. `host` is validated and bare, an IPv6 address without its brackets, as
   * `EtcdErrorConnection.host` is; a reader that joins it with the port brackets an IPv6 host.
   */
  readonly endpoint: { readonly host: string; readonly port: number };
  readonly tls?: GrpcTlsOptions;
  readonly auth: EtcdAuthMode;
  /** Who etcd sees: the `user`, or the client certificate's subject Common Name read with X509Certificate (spec 4.7). */
  readonly principal?: { readonly name: string; readonly via: "password" | "certificate" };
  /** Where a read-only mode was set, or absent on a read-write session (spec E6). */
  readonly readOnly?: EtcdReadOnlySource;
  readonly receiveCapBytes: number;
  /** The channel's lookup source: the call's socket egress service, every refusal of it recorded (`egress.ts`). */
  readonly lookup: EgressLookupSource;
}

/** What the SDK's TLS panel reader words its refusals with: etcd's name and etcd's own errors. */
const WORDS: GrpcConfigWords = { engine: "etcd", refuse: configError, wrongType };

/** CR, LF and NUL: a pasted credential carries one by mistake, and trimming it would send a different secret (spec E2). */
const FORBIDDEN_IN_CREDENTIAL = /[\r\n\0]/;

/** Spec E2's sentence, for a user or a password over no TLS. */
const CREDENTIAL_NEEDS_TLS =
  "A User or Password needs TLS on etcd: choose an SSL mode under SSL / TLS, or clear them. A plaintext etcd with password authentication cannot be connected.";
const CREDENTIAL_PAIR =
  "A User and a Password go together on etcd: enter both, or clear both to sign in with the client certificate under SSL / TLS or with no credential.";

/**
 * Throws DatabaseConfigError for a call that carries no egress service, before any field is read, and for every
 * refusal of E1, E2 and E5 and the TLS panel check of 6.1; never echoes a value.
 */
export function buildEtcdConnectionOptions(input: EtcdConnectionInput): EtcdConnectionOptions {
  const egress = requireEgress(input.socketEgress);
  const config = input.connection;
  const farEnd = input.tunnelFarEnd;
  const targetHost = grpcEndpointHost(config.host, WORDS);
  const targetPort = validatePort(config.port ?? ETCD_DEFAULT_PORT, configError);
  const endpoint =
    farEnd === undefined
      ? { host: targetHost, port: targetPort }
      : { host: grpcEndpointHost(farEnd.host, WORDS), port: validatePort(farEnd.port, configError) };
  const material = readGrpcTlsPanel(input.tls, WORDS);
  const tls = material === undefined ? undefined : grpcTlsIdentity(material, endpoint.host, ETCD_IP_SERVER_NAME);
  const { auth, principal } = credentials(config, tls);
  const readOnly = readOnlySource(input);
  return {
    target: grpcTarget(targetHost, targetPort),
    endpoint,
    ...(tls === undefined ? {} : { tls }),
    auth,
    ...(principal === undefined ? {} : { principal }),
    ...(readOnly === undefined ? {} : { readOnly }),
    receiveCapBytes: ETCD_RECEIVE_CAP_BYTES,
    lookup: egressLookupSource(egress),
  };
}

/**
 * The facts errors.ts words its sentences with (C9): the configured endpoint, never the tunnel's local forward; the TLS
 * identity the certificate is checked against, the IP itself for an IP identity; the runtime, which picks the wording
 * of a TLS failure that names no cause: from 1.4.4 Bun names the server's alerts, a Bun before 1.4.4 named none (spec
 * E5, R07); M; and `timeoutMs`, the deadline the call ran under, which a timeout's sentence names.
 */
export function etcdErrorConnection(options: EtcdConnectionOptions, timeoutMs: number): EtcdErrorConnection {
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

/**
 * The sign-in mode of spec 6.1 and who etcd sees (spec 4.7). A user and a password travel together,
 * and only over TLS (spec E2), because `Authenticate` carries the password and every later call the
 * token; a user or a password alone is refused, since no step of the connect sequence would use it.
 * A configured client certificate is read whenever it is present, and the SDK's panel reader has refused
 * one that is not a PEM certificate, in words, rather than the handshake.
 */
function credentials(
  config: ConnectionFieldValues,
  tls: GrpcTlsOptions | undefined,
): { readonly auth: EtcdAuthMode; readonly principal?: EtcdConnectionOptions["principal"] } {
  const user = credential(config.user, "user");
  const password = credential(config.password, "password");
  if ((user !== undefined || password !== undefined) && tls === undefined) throw configError(CREDENTIAL_NEEDS_TLS);
  if ((user === undefined) !== (password === undefined)) throw configError(CREDENTIAL_PAIR);
  const certificate = tls?.clientCertificate;
  const certificateName = certificate === undefined ? undefined : commonName(certificate.cert);
  if (user !== undefined && password !== undefined) {
    return { auth: { kind: "password", user, password }, principal: { name: user, via: "password" } };
  }
  if (certificate === undefined) return { auth: { kind: "none" } };
  return {
    auth: { kind: "certificate" },
    ...(certificateName === undefined ? {} : { principal: { name: certificateName, via: "certificate" } }),
  };
}

function credential(value: unknown, field: "user" | "password"): string | undefined {
  const text = optionalText(value, field);
  if (text !== undefined && FORBIDDEN_IN_CREDENTIAL.test(text)) {
    throw configError(`The connection's ${field} holds a line break or a NUL character; remove it. Nothing was sent`);
  }
  return text;
}

/**
 * The subject Common Name etcd reads as the user (spec 4.7, 6.1), or undefined when the certificate
 * names none. Read from the legacy object, whose values are the decoded strings: `subject` escapes
 * `,`, `+`, `\`, `<`, `>`, `;` and a leading or trailing space the RFC 2253 way (measured on Node
 * 24.14.0 and 26.10.0 and Bun 1.4.2), so a name holding one would be looked up as another user. A
 * subject with two Common Names reads as its last: etcd's `AuthInfoFromTLS` reads
 * `chains[0].Subject.CommonName` (SRC `etcd__server_auth_store.go`), which Go's `pkix.Name` fills with
 * the last CN attribute it meets.
 */
function commonName(pem: string): string | undefined {
  // The SDK's panel reader has read this certificate, so it reads.
  const names: unknown = new X509Certificate(pem).toLegacyObject().subject.CN;
  const last = Array.isArray(names) ? names[names.length - 1] : names;
  return typeof last === "string" ? last : undefined;
}

/**
 * Where the read-only mode was set (spec E6): the connection's own first, a seed's when the connection came from one,
 * then the execution profile's, so when both hold the connection's sentence is the one given.
 */
function readOnlySource(input: EtcdConnectionInput): EtcdReadOnlySource | undefined {
  // An empty seed id reads as none, as the dialog's empty text fields do.
  if (input.refuseWrites) return input.seedId === undefined || input.seedId === "" ? "connection" : "seed";
  return input.executionReadOnly ? "execution-profile" : undefined;
}

/** A field that holds a string when it is present; null and the empty string read as absent (the file header). */
function optionalText(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string") throw wrongType(field, "a string");
  return value;
}

/** Names the field and what it must be, never the value it holds, which can be a credential. */
function wrongType(field: string, expected: string): DatabaseConfigError {
  return configError(`The connection's ${field} must be ${expected}; nothing was sent`);
}

function configError(message: string): DatabaseConfigError {
  return new DatabaseConfigError(message);
}
