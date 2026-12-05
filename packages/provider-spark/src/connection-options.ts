/**
 * Maps an open's context to the options the Apache Spark gRPC channel opens with. No socket opens here: every refusal
 * is a DatabaseConfigError raised before any channel is built, and none repeats the value it refuses (the Milvus rule).
 * A context that carries no socket egress service is refused by name first, before any field is read; then the checks
 * run in one fixed order, and the first refusal answers: Host, Port, Token, Catalog, Namespace, the SSL / TLS panel,
 * the token's plaintext rule, then the statement timeout.
 *
 * The facts come from the call's context (`SparkConnectionInput`): the connection's fields (`ctx.connection`), the
 * SSL / TLS panel (`ctx.tls`), the far end of an SSH tunnel Studio opened (`ctx.tunnelFarEnd`), the statement timeout
 * the open's caller runs under (`ctx.statementTimeoutMs`) and the call's socket egress service (`ctx.socketEgress`),
 * which the channel dials through (`egress.ts`). The SSH tunnel is Studio's to decide before the open; here only its
 * far end is read.
 *
 * The target is `dns:` and the validated host and port. The TLS identity is the tunnel's far end when a tunnel carries
 * the connection, else the host; an IP identity is checked through SPARK_IP_SERVER_NAME. A token is never sent without
 * TLS to a host that is neither loopback nor tunnelled, with no opt-out: Spark Connect has no TLS of its own, so
 * a remote server is reached through a TLS proxy or the SSH tunnel.
 *
 * Host, Catalog and Namespace read as blank when they are absent, null, empty or only white space, and the dialog's
 * rules take such a Catalog or Namespace as none too. Host and Namespace are otherwise checked and used as written, as
 * the dialog checks them, and the dialog refuses a padded Namespace. Catalog is trimmed before it is checked, a tab or
 * a line feed at its ends included: Spark looks the catalog name up literally in SET CATALOG, and the dialog's rule
 * reads the trimmed text too. User takes no value at all: the manifest refuses a connection that sets one
 * (`connection.refused`) before the open, so this module never reads it.
 *
 * The endpoint host rule, the port rule and the TLS panel are the SDK's (`@libredb/provider-sdk/grpc`,
 * `@libredb/provider-sdk/net`), so this module sits on the driver's side of the package's lazy boundary. The
 * parameter is named `config`, as the legacy provider named it, so each rule reads as it did there.
 */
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
import { SPARK_DEFAULT_PORT, SPARK_IP_SERVER_NAME } from "./constants";
import { type EgressLookupSource, egressLookupSource, SPARK_NO_EGRESS_SERVICE } from "./egress";
import { DatabaseConfigError, type SparkErrorConnection } from "./errors";
import { parseNamespaceSpelling, SPARK_CATALOG_PATTERN, SPARK_TOKEN_PATTERN } from "./namespace";
import { plaintextSecretRefusal } from "./plaintext";
import { secretForms } from "./server-text";

/** What the options are read from: the open context's connection, TLS settings, tunnel, timeout and egress. */
export interface SparkConnectionInput {
  readonly connection: ConnectionFieldValues;
  readonly tls?: TlsSettings;
  readonly tunnelFarEnd?: TunnelFarEnd;
  /** The connection's id (`ctx.connectionId`), the same across every session the host opens for it. */
  readonly connectionId: string;
  /** The statement timeout the open's caller runs under (`ctx.statementTimeoutMs`), in whole milliseconds. */
  readonly statementTimeoutMs: number;
  /** The call's socket egress service (`ctx.socketEgress`); a context without it is refused by name. */
  readonly socketEgress: SocketEgress | undefined;
}

export interface SparkConnectionOptions {
  /** `dns:<host>:<port>` from the validated parts; the local forward under a tunnel. */
  target: string;
  /** The endpoint as configured (the far end under a tunnel), bare host; what sentences name. */
  endpoint: { host: string; port: number };
  tls?: GrpcTlsOptions;
  token?: string;
  catalog?: string;
  /** The Namespace field's parts, read by parseNamespaceSpelling. */
  namespace?: readonly string[];
  callTimeoutMs: number;
  /** The token's forms, which serverText withholds from every sentence. */
  secretForms: readonly string[];
  /** The channel's lookup source: the call's socket egress service, every refusal of it recorded (`egress.ts`). */
  lookup: EgressLookupSource;
}

/**
 * The field refusals; hostEmpty, tokenCharacters, catalogFormat and namespaceFormat end with
 * "Nothing was sent.". The manifest's field rules (`connection.fieldRules`) state hostEmpty, tokenCharacters,
 * catalogFormat and namespaceFormat literally, so the dialog refuses with the same words before the open.
 */
export const SPARK_FIELD_SENTENCES = Object.freeze({
  hostEmpty:
    "Host is required: the name or address of the Spark Connect server, or of the TLS proxy in front of it. Nothing was sent.",
  tokenCharacters:
    "Token takes printable ASCII with no space at either end: a gRPC header cannot carry other characters, and Spark compares the token exactly. Nothing was sent.",
  catalogFormat: "Catalog takes one catalog name without dots, as spark.sql.catalog.<name> names it. Nothing was sent.",
  namespaceFormat:
    "Namespace takes a Spark SQL namespace: parts joined by dots, each a letter or _ followed by letters, digits or _, or written in backticks with a backtick doubled; at most 8 parts. Nothing was sent.",
  queryTimeout: "Query timeout must be a whole number between 1 and 2147483647 milliseconds.",
});

const MAX_QUERY_TIMEOUT_MS = 2_147_483_647;
/** What the shared TLS panel reader words its refusals with: Spark's name and Spark's own errors. */
const WORDS: GrpcConfigWords = { engine: "Apache Spark", refuse: configError, wrongType };

/**
 * Throws DatabaseConfigError for a context that carries no egress service, before any field is read, and for every
 * refusal of the connection's fields and its TLS panel; never echoes a value.
 */
export function buildSparkConnectionOptions(input: SparkConnectionInput): SparkConnectionOptions {
  if (input.socketEgress === undefined) throw configError(SPARK_NO_EGRESS_SERVICE);
  const egress = input.socketEgress;
  const config = input.connection;
  const farEnd = input.tunnelFarEnd;
  if (
    config.host === undefined ||
    config.host === null ||
    (typeof config.host === "string" && config.host.trim() === "")
  ) {
    throw configError(SPARK_FIELD_SENTENCES.hostEmpty);
  }
  const targetHost = grpcEndpointHost(config.host, WORDS);
  const targetPort = validatePort(config.port ?? SPARK_DEFAULT_PORT, configError);
  const endpoint =
    farEnd === undefined
      ? { host: targetHost, port: targetPort }
      : { host: grpcEndpointHost(farEnd.host, WORDS), port: validatePort(farEnd.port, configError) };
  const token = optionalText(config.password, "password");
  if (token !== undefined && !SPARK_TOKEN_PATTERN.test(token)) throw configError(SPARK_FIELD_SENTENCES.tokenCharacters);
  const catalog = optionalName(config.database, "database")?.trim();
  if (catalog !== undefined && !SPARK_CATALOG_PATTERN.test(catalog)) {
    throw configError(SPARK_FIELD_SENTENCES.catalogFormat);
  }
  const namespaceText = optionalName(config.schema, "schema");
  const namespace = namespaceText === undefined ? undefined : parseNamespaceSpelling(namespaceText);
  if (namespaceText !== undefined && namespace === undefined) {
    throw configError(SPARK_FIELD_SENTENCES.namespaceFormat);
  }
  const material = readGrpcTlsPanel(input.tls, WORDS);
  const tls = material === undefined ? undefined : grpcTlsIdentity(material, endpoint.host, SPARK_IP_SERVER_NAME);
  const plaintext = plaintextSecretRefusal({
    host: endpoint.host,
    tunnelled: farEnd !== undefined,
    tls: tls !== undefined,
    hasSecret: token !== undefined,
  });
  if (plaintext !== undefined) throw configError(plaintext);
  return {
    target: grpcTarget(targetHost, targetPort),
    endpoint,
    ...(tls === undefined ? {} : { tls }),
    ...(token === undefined ? {} : { token }),
    ...(catalog === undefined ? {} : { catalog }),
    ...(namespace === undefined ? {} : { namespace }),
    callTimeoutMs: callTimeout(input.statementTimeoutMs),
    secretForms: secretForms(token === undefined ? [] : [token]),
    lookup: egressLookupSource(egress),
  };
}

/** The facts errors.ts words its sentences with: the configured endpoint and the secret forms. */
export function sparkErrorConnection(options: SparkConnectionOptions): SparkErrorConnection {
  return { host: options.endpoint.host, port: options.endpoint.port, secretForms: options.secretForms };
}

function callTimeout(statementTimeoutMs: number): number {
  if (!Number.isInteger(statementTimeoutMs) || statementTimeoutMs < 1 || statementTimeoutMs > MAX_QUERY_TIMEOUT_MS) {
    throw configError(SPARK_FIELD_SENTENCES.queryTimeout);
  }
  return statementTimeoutMs;
}

/** A text field: absent, null and "" read as absent; any other type is refused naming the field. */
function optionalText(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string") throw wrongType(field, "a string");
  return value;
}

/** Catalog or Namespace: blank, white space only included, reads as absent; any other text is kept as written. */
function optionalName(value: unknown, field: string): string | undefined {
  const text = optionalText(value, field);
  return text === undefined || text.trim() === "" ? undefined : text;
}

function wrongType(field: string, expected: string): DatabaseConfigError {
  return configError(`The connection's ${field} must be ${expected}; nothing was sent.`);
}

function configError(message: string): DatabaseConfigError {
  return new DatabaseConfigError(message);
}
