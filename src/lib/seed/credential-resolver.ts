import { logger } from "@/lib/logger";
import type { SeedFileConnection } from "./types";
import { readVaultSecret, VaultError, type VaultDeps } from "./vault-client";

const ENV_VAR_PATTERN = /^\$\{([A-Z_][A-Z0-9_]*)\}$/;
const VAULT_PREFIX = "${vault:";
const VAULT_REF_PATTERN = /^\$\{vault:([^#{}]+)#([^{}]+)\}$/;
const SSL_PREFIX = "ssl.";
const RESOLVABLE_FIELDS = [
  "password",
  "connectionString",
  "user",
  "host",
  "database",
  // Oxia's data servers (O6): addresses a deployment keeps out of the seed file, as `host` is.
  "dataServers",
  // The warehouse (I16): the compute a Databend Cloud DSN or a Snowflake account names, which a deployment keeps
  // beside its host, so a seeded `${DATABEND_WAREHOUSE}` is resolved rather than sent as a literal warehouse name.
  "warehouse",
  // S3's signing region, kept beside the endpoint in a deployment's environment, so a seeded `${S3_REGION}` is
  // resolved rather than signed for literally.
  "region",
  // Kubernetes' API path (also RabbitMQ's Path prefix) and TLS server name: parts of the address a deployment keeps
  // beside its host, so a seeded `${RANCHER_CLUSTER_PATH}` is resolved rather than sent as a literal path.
  "apiPath",
  "tlsServerName",
  // An AMQP port: part of the address a deployment keeps beside its host, so a seeded `${AMQP_PORT}` is resolved
  // rather than sent as a literal port.
  "amqpPort",
  // Snowflake's sign-in method, PEM key, passphrase and role. The key and its passphrase are the credential a
  // deployment keeps in a Secret, and a multi-line PEM passes through unchanged, as the TLS material below does; the
  // method and the role sit beside them in the same environment.
  "authMethod",
  "privateKey",
  "privateKeyPassphrase",
  "role",
  // Elasticsearch API key pair (#708). A seeded `${ELASTIC_API_KEY_ID}` / `${vault:...}`
  // that is not on this list is sent literally and the cluster answers 401 on a key
  // that works. Both halves, not one: either left unresolved is a half-filled pair
  // the transport will silently fall back from.
  "apiKeyId",
  "apiKeySecret",
  // The agent credential: the principal the agent execution profiles and MCP sign in as, and its secret, kept in a
  // deployment's environment or Vault as `user` and `password` are, so a seeded `${AGENT_PASSWORD}` is resolved rather
  // than sent as a literal password.
  "agentUser",
  "agentPassword",
  // The TLS material (#1089), read and written under `ssl` and named by this dotted path in
  // an error. On a Kubernetes control-plane etcd the node's client certificate and key are
  // the only credential, and the chart mounts the seed file from a ConfigMap, so a reference
  // is how they come from a Secret with no private key in the ConfigMap. A multi-line PEM
  // passes through unchanged: the patterns match the reference, never the value. The key
  // stays a secret field (`SSL_FIELDS` in secret-fields.ts) for every consumer.
  "ssl.caCert",
  "ssl.clientCert",
  "ssl.clientKey",
] as const satisfies readonly (TopLevelField | `${typeof SSL_PREFIX}${keyof ResolvableSsl}`)[];

type ResolvableField = (typeof RESOLVABLE_FIELDS)[number];
type SslField = Extract<ResolvableField, `${typeof SSL_PREFIX}${string}`>;

/**
 * A field the resolver reads: one of core's `RESOLVABLE_FIELDS`, or a name the connection's engine declares for itself
 * as resolvable (its record's `connection.resolvableFields`), which the SDK's declared-name form keeps a top-level name
 * with no dot, so never one under `ssl`.
 */
type ReadField = ResolvableField | (string & {});

/**
 * The fields the resolver reads on a connection whose engine declares `declaredFields` resolvable: core's first, so an
 * undefined variable in one of core's fields is still the one named, then the declared ones in declaration order.
 */
function readFields(declaredFields: readonly string[]): readonly ReadField[] {
  return [...RESOLVABLE_FIELDS, ...declaredFields];
}

interface ResolvableSsl {
  caCert?: string;
  clientCert?: string;
  clientKey?: string;
}

/** The shape both loops need. Kept structural so a `ManagedConnection` passes through intact. */
interface VaultResolvableConnection {
  id: string;
  password?: string;
  connectionString?: string;
  user?: string;
  host?: string;
  database?: string;
  dataServers?: string;
  warehouse?: string;
  region?: string;
  apiPath?: string;
  tlsServerName?: string;
  amqpPort?: string;
  authMethod?: string;
  privateKey?: string;
  privateKeyPassphrase?: string;
  role?: string;
  apiKeyId?: string;
  apiKeySecret?: string;
  agentUser?: string;
  agentPassword?: string;
  ssl?: ResolvableSsl;
}

type TopLevelField = Exclude<keyof VaultResolvableConnection, "id" | "ssl">;

function isSslField(field: ReadField): field is SslField {
  return field.startsWith(SSL_PREFIX);
}

function sslKeyOf(field: SslField): keyof ResolvableSsl {
  return field.slice(SSL_PREFIX.length) as keyof ResolvableSsl;
}

/** A resolvable field's value: at the connection's top level, or under `ssl` for the TLS material. */
function fieldValue(conn: VaultResolvableConnection, field: ReadField): unknown {
  return isSslField(field)
    ? conn.ssl?.[sslKeyOf(field)]
    : (conn as unknown as Readonly<Record<string, unknown>>)[field];
}

/**
 * Writes a resolved value into `target`, a copy the caller made of the connection. Under `ssl` it
 * writes into a new object and never the connection's own: a connection with no `ssl` of its own
 * shares `defaults.ssl` with every other such connection (`mergeDefaults`), and the parsed seed file
 * is cached, so writing into it would put a resolved key into the cached file.
 */
function setFieldValue(target: VaultResolvableConnection, field: ReadField, value: string | undefined): void {
  if (isSslField(field)) target.ssl = { ...target.ssl, [sslKeyOf(field)]: value };
  else (target as unknown as Record<string, unknown>)[field] = value;
}

/** The fields whose literal value is a secret a seed file should not carry, each warned about once per connection. */
const PLAINTEXT_WARNED_FIELDS: ReadonlySet<string> = new Set(["password", "agentPassword"]);

/** Keyed by the connection id and the field together, so a connection warned for one field is still warned for the other. */
const warnedPlaintext = new Set<string>();

export function resetPlaintextWarnings(): void {
  warnedPlaintext.clear();
}

/**
 * A whole-value `${NAME}` whose variable is not defined. The operator loader drops that one connection and records
 * the skip with these names (Spec A, section 5.2 step 4), so the admin view shows which variable a connection waits
 * for. Names only: the message carries no value, as before.
 */
export class UndefinedSeedVariableError extends Error {
  readonly variable: string;
  readonly connectionId: string;
  readonly field: string;
  constructor(variable: string, connectionId: string, field: string) {
    super(
      `Environment variable ${variable} is not defined (required by seed connection "${connectionId}" field "${field}")`,
    );
    this.name = "UndefinedSeedVariableError";
    this.variable = variable;
    this.connectionId = connectionId;
    this.field = field;
  }
}

/** The values of `SEED_LITERAL_VALUES` that turn literal mode on, once trimmed and lowercased. */
const LITERAL_MODE_ON = new Set(["true", "1", "on", "yes"]);

/** The values that leave it off without a warning, unset and empty included. */
const LITERAL_MODE_OFF = new Set(["false", "0", "off", "no", ""]);

// Hoisted to module scope: bun's line coverage under-counts the continuation lines of a wrapped
// call, which then reads as uncovered code.
const LITERAL_MODE_NOTICE =
  "Seed config read in literal mode (SEED_LITERAL_VALUES): no ${ENV} or ${vault:...} reference is resolved";

// One template literal, never a concatenation across lines, for the same coverage reason.
const unrecognizedLiteralModeMessage = (raw: string): string =>
  `Unrecognized SEED_LITERAL_VALUES value "${raw}"; seed references stay resolved (use "true" to read every seed value as a literal)`;

// Each said once per process, because the mode is read on every load of the seed file.
let literalModeAnnounced = false;
let unrecognizedLiteralModeWarned = false;

/** Test seam: re-arms the literal-mode notice and the unrecognized-value warning, as in a fresh process. */
export function resetLiteralModeNotices(): void {
  literalModeAnnounced = false;
  unrecognizedLiteralModeWarned = false;
}

/**
 * Whether every value of the seed file is a literal (`SEED_LITERAL_VALUES`), read on every call as
 * `SEED_CACHE_TTL_MS` is. `true`, `1`, `on` and `yes`, trimmed and in any case, answer yes, and the
 * first yes in a process says so at `info`. `false`, `0`, `off`, `no` and the empty string answer
 * no. Any other value answers no as well, so references stay resolved, and the first one in a
 * process is logged as a warning naming it, so a typo shows in the log instead of silently leaving
 * the mode off.
 *
 * For a seed file a platform writes from data its users control. Resolution reads a whole-value
 * `${NAME}` in `user`, `password`, `host`, `database` and the other resolvable fields from this
 * process's environment, and a `${vault:...}` reference from Vault. A platform user allowed to name
 * a database user `${JWT_SECRET}` would therefore have Studio send its own session secret, as that
 * user name, to a server whose log the platform user reads. With the mode on, the operator loader
 * (`src/lib/seed/operator-loader.ts`) records the mode for its fill and resolves no file-like entry,
 * `src/lib/seed/index.ts` marks each of them literal after the role filter,
 * and `resolveServedConnection` returns a marked connection without calling `resolveVaultCredentials`, so
 * nothing is looked up when connections are listed, when a refused id is checked or when one is
 * opened. The plaintext-password warning is not logged either, because every value in such a file
 * is a literal on purpose. With the mode off, a file written by hand with references is resolved
 * exactly as before.
 */
export function seedValuesAreLiteral(): boolean {
  const raw = process.env.SEED_LITERAL_VALUES ?? "";
  const normalized = raw.trim().toLowerCase();
  if (LITERAL_MODE_ON.has(normalized)) {
    if (!literalModeAnnounced) {
      literalModeAnnounced = true;
      logger.info(LITERAL_MODE_NOTICE, { route: "seed/credential-resolver" });
    }
    return true;
  }
  if (!LITERAL_MODE_OFF.has(normalized) && !unrecognizedLiteralModeWarned) {
    unrecognizedLiteralModeWarned = true;
    logger.warn(unrecognizedLiteralModeMessage(raw), { route: "seed/credential-resolver" });
  }
  return false;
}

function isVaultReference(value: string): boolean {
  return value.startsWith(VAULT_PREFIX);
}

/**
 * Whether the resolver replaces this value, a `${ENV}` or a `${vault:...}` reference, rather than passing it on
 * as the literal it is. The seed schema reads it to tell what the file shows from what resolution decides.
 */
export function isCredentialReference(value: string | undefined): boolean {
  return value !== undefined && (isVaultReference(value) || ENV_VAR_PATTERN.test(value));
}

/**
 * Whether the resolver resolves a reference written in `field`, a field of the seed entry named as `RESOLVABLE_FIELDS`
 * names it, or one of `declaredFields`, the fields the entry's engine declares resolvable (its record's
 * `connection.resolvableFields`). Reference text in any other field is never resolved: it is the value as written. The
 * seed schema reads it to tell a value resolution decides from one the file shows.
 */
export function isResolvableSeedField(field: string, declaredFields: readonly string[]): boolean {
  return readFields(declaredFields).includes(field);
}

function resolveField(value: string | undefined, fieldName: string, connId: string): string | undefined {
  if (value === undefined) return undefined;

  // Left untouched here and resolved by `resolveVaultCredentials` below, when the one
  // connection that carries it is opened. A Vault read on the list path would read every
  // secret of every connection on every page load, and the reference is not plaintext, so
  // it must not trip the plaintext-password warning either.
  if (isVaultReference(value)) return value;

  const match = value.match(ENV_VAR_PATTERN);
  if (!match) {
    const warnedKey = JSON.stringify([connId, fieldName]);
    if (PLAINTEXT_WARNED_FIELDS.has(fieldName) && value.length > 0 && !warnedPlaintext.has(warnedKey)) {
      warnedPlaintext.add(warnedKey);
      logger.warn(`Seed connection has plaintext ${fieldName}, use \${ENV_VAR} syntax`, {
        route: "seed/credential-resolver",
        connectionId: connId,
      });
    }
    return value;
  }

  const envVar = match[1];
  const envValue = process.env[envVar];
  if (envValue === undefined) throw new UndefinedSeedVariableError(envVar, connId, fieldName);

  return envValue;
}

/**
 * `conn` with each whole-value `${NAME}` reference resolved from this process's environment, in core's resolvable
 * fields and in `declaredFields`, the fields its engine declares resolvable (its record's `connection.resolvableFields`).
 *
 * @throws {UndefinedSeedVariableError} When a referenced variable is not defined, naming it and the field.
 */
export function resolveConnectionCredentials<T extends SeedFileConnection>(
  conn: T,
  declaredFields: readonly string[],
): T {
  const resolved = { ...conn };
  for (const field of readFields(declaredFields)) {
    const value = fieldValue(resolved, field);
    if (typeof value === "string") {
      setFieldValue(resolved, field, resolveField(value, field, conn.id));
    }
  }
  return resolved;
}

function parseVaultReference(value: string, connId: string, fieldName: ReadField): { path: string; key: string } {
  const match = value.match(VAULT_REF_PATTERN);
  if (!match) {
    // A VaultError, not a bare Error, so the API layer classifies a typo in the
    // reference the same way it classifies every other failed reference (see
    // `createErrorResponse`).
    throw new VaultError(
      `Invalid Vault reference "${value}" (seed connection "${connId}" field "${fieldName}"): expected \${vault:<mount>/data/<path>#<key>}`,
    );
  }
  return { path: match[1], key: match[2] };
}

/**
 * Resolves every `${vault:...}` reference on one connection.
 *
 * Called from `resolveServedConnection` after the role check, so a reference is read only for a
 * connection the caller may already open, and only once per connection. A connection with
 * no `${vault:...}` reference returns unchanged without touching Vault. The fields read are core's resolvable fields
 * and `declaredFields`, the fields the connection's engine declares resolvable (its record's
 * `connection.resolvableFields`).
 */
export async function resolveVaultCredentials<T extends VaultResolvableConnection>(
  conn: T,
  declaredFields: readonly string[],
  deps?: VaultDeps,
): Promise<T> {
  const references = readFields(declaredFields).flatMap((field) => {
    const value = fieldValue(conn, field);
    return typeof value === "string" && isVaultReference(value) ? [{ field, value }] : [];
  });
  if (references.length === 0) return conn;

  const resolved: VaultResolvableConnection = { ...conn };
  for (const { field, value } of references) {
    const { path, key } = parseVaultReference(value, conn.id, field);
    // oxlint-disable-next-line no-await-in-loop -- fields that share a path read it once: each later read is answered from the cache the one before it fills.
    setFieldValue(resolved, field, await readVaultSecret(path, key, deps));
  }
  return resolved as T;
}
