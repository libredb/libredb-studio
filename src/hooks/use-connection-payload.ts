import type { DatabaseConnection, SSHTunnelConfig, SSLConfig } from "@/lib/types";

/** A seed connection as `GET /api/connections/managed` serializes it. */
export type ManagedConnectionPayload = Omit<DatabaseConnection, "createdAt"> & { createdAt: string; seedId?: string };

/**
 * The `reason` `GET /api/connections/managed` puts on its 500 when the failure was its
 * own seed configuration rather than anything else in the request.
 *
 * A bare 500 says only "this request failed", and a browser reading that cannot tell it
 * from "the server serves no seeds" — which is a legitimate answer, and the one a
 * default deployment gets when no seed file exists. Naming the failure is what lets the
 * client hold "I do not have the seed list" instead of "the list is empty" (B37).
 */
export const SEED_CONFIG_UNREADABLE_REASON = "seed-config-unreadable";

/**
 * What the browser knows about the server's seed list.
 *
 * Deliberately not an array: an array has no way to say "I do not have it", so a load
 * that failed becomes an empty list, and an empty list is a real answer. Everything
 * downstream then draws a conclusion from an absence it cannot distinguish from a
 * failure. The load state is part of the value so that no caller can forget to ask.
 */
export type ServedSeeds =
  | { readonly loaded: true; readonly seeds: readonly ManagedConnectionPayload[] }
  | { readonly loaded: false };

/** The seed list before anything has been served: loaded, and genuinely empty. */
export const NO_SERVED_SEEDS: ServedSeeds = { loaded: true, seeds: [] };

/**
 * Why a connection has no id a run may be started on.
 *
 * - `browser-only` — the server cannot rebuild this connection: it has never heard of
 *   it, or it holds a seed of this id that reaches somewhere else. The settings that
 *   decide where it points are the user's, not the server's, wherever they are stored.
 * - `seed-config-unreadable` — the server could not read its own seed configuration, so
 *   nothing is known about what it can rebuild. Nothing has been established about this
 *   connection at all.
 */
type UnresolvableConnectionReason = "browser-only" | typeof SEED_CONFIG_UNREADABLE_REASON;

/** The id a run may be started on, or the reason there is none. */
export type AgentRunConnection =
  | { readonly id: string; readonly reason?: undefined }
  | { readonly id: null; readonly reason: UnresolvableConnectionReason };

/**
 * Builds the connection portion of an API request body.
 * For managed connections: sends { connectionId: "seed:X" } (no credentials).
 * For user connections: sends { connection: conn } (full object).
 */
export function buildConnectionPayload(
  conn: DatabaseConnection,
): { connectionId: string } | { connection: DatabaseConnection } {
  if (conn.managed && conn.seedId) {
    return { connectionId: `seed:${conn.seedId}` };
  }
  return { connection: conn };
}

/** The body's `catalog` on a server-level connection (#1530); nothing at all otherwise. */
export function catalogField(catalog: string | undefined): { catalog?: string } {
  return catalog === undefined ? {} : { catalog };
}

/**
 * Whether a field decides WHICH database a connection reaches and as whom, or only
 * how the connection is presented.
 *
 * Core's fields only: a field an engine declares for itself is no member of `DatabaseConnection`, so it has no row
 * here. Every such field is read as `resolution`, from the engine's entry in the page's catalog
 * (`declaredFieldNames` in src/lib/catalog/client-catalog.ts), which each caller of `connectionResolutionKey` and
 * `resolveAgentRunConnectionId` hands in: no declared field is yet only cosmetic, and reading one that is as
 * resolution only reads a connection again, never another database as this one.
 *
 * `Record<keyof T, ...>` rather than a list of names, for the reason
 * `secret-fields.ts` gives about credentials: a list fails silently. Add a field
 * to `DatabaseConnection`, `SSLConfig` or `SSHTunnelConfig` and these literals stop
 * satisfying their type until it is classified, so the failure mode is `bun run
 * typecheck`, not a run that quietly investigates the wrong database.
 *
 * `nested` marks a container whose own map carries the classification — "it is a
 * container" and "nobody thought about it" are different answers.
 */
type FieldRelevance = "resolution" | "cosmetic" | "nested";

const CONNECTION_RELEVANCE: Record<keyof DatabaseConnection, FieldRelevance> = {
  // Identity in the list, not in the database: two connections reaching the same
  // place under different names still reach the same place.
  id: "cosmetic",
  name: "cosmetic",
  color: "cosmetic",
  group: "cosmetic",
  environment: "cosmetic",
  createdAt: "cosmetic",
  // Query timing does not change the database or the principal it authenticates as.
  queryTimeout: "cosmetic",
  // Both sides of a comparison are already matched on seedId, and `managed` is what
  // selects the comparison rather than a term in it.
  managed: "cosmetic",
  seedId: "cosmetic",
  // WHEN this browser reads the catalog, not which catalog it reads or as whom. Two
  // copies of a seed differing only here reach the same database with the same
  // credentials, so a run may still be started on the seed's id.
  skipObjectScan: "cosmetic",
  // What the connection may DO, not which database it reaches or as whom (#1089): two copies of a
  // seed differing only here reach the same database with the same credentials, so a run may still be
  // started on the seed's id, where the seed's own mode applies.
  readOnly: "cosmetic",
  type: "resolution",
  host: "resolution",
  port: "resolution",
  user: "resolution",
  password: "resolution",
  database: "resolution",
  schema: "resolution",
  connectionString: "resolution",
  serviceName: "resolution",
  instanceName: "resolution",
  // Which data centre the driver balances against. It decides which NODES a
  // statement reaches, and a wrong value refuses the connection outright, so two
  // connections differing only here are not the same connection.
  localDataCenter: "resolution",
  // Which database the credentials are checked against. A copy that authenticates
  // somewhere else is authenticating as a different principal, so it does not resolve
  // to the same connection.
  authSource: "resolution",
  // Which stored credential the server checks the password against: a server may keep a
  // credential per mechanism (SCRAM does), so a copy that authenticates by another mechanism is
  // authenticating as a different principal, and it does not resolve to the same connection.
  saslMechanism: "resolution",
  // The role a run executes as. A copy that carries its own is a different execution
  // profile even when it points at the same database (#328).
  agentUser: "resolution",
  agentPassword: "resolution",
  // The browser never holds it: the managed listing strips it, and a run resolves the seed's own roots on the server,
  // so an editable copy without it is still the seed.
  agentReadRoots: "cosmetic",
  // The key ID carries its own role descriptors on the cluster, so two connections
  // differing only here can see different indices - the same "changes which catalog
  // it reaches" test `authSource` is classified by above, not an analogy to `user`.
  // The secret half authenticates but does not itself decide the catalog view.
  apiKeyId: "resolution",
  apiKeySecret: "resolution",
  // Modbus: not a target and not a credential, so the question above does not reach it - the same device
  // answers, and the protocol authenticates nobody. It is `resolution` because of what reads this key:
  // `use-provider-metadata`'s `readKey`, the pulse and `SchemaDiff`'s snapshot. A map that changed while
  // the key did not would leave the previous map's points drawn. And unlike the namespace list, which
  // filters names the cluster defines, this document DEFINES them: `volts` is one address under one map
  // and another under the next.
  registerMap: "resolution",
  // Whether a Db2 connection may connect with no TLS at all (#786): like every transport field
  // below, it decides whether, and how, the connection connects.
  allowInsecureAuth: "resolution",
  // Which addresses a read may reach and the token may be sent to: two copies differing only here reach different
  // servers, so they do not resolve to the same connection.
  dataServers: "resolution",
  // The warehouse a statement runs on (X21): two copies differing only here reach different compute, so a copy
  // naming another warehouse does not resolve to the seed's connection, the dataServers reasoning.
  warehouse: "resolution",
  location: "resolution",
  // Snowflake: the sign-in method, the key and its passphrase decide as whom the connection signs in, as user and
  // password do, and the role decides what every statement may read and change, so a copy differing in any of them
  // does not resolve to the seed's connection.
  authMethod: "resolution",
  privateKey: "resolution",
  privateKeyPassphrase: "resolution",
  role: "resolution",
  // The region every S3 request is signed for: a copy naming another region signs for another scope and a server
  // with a region of its own refuses it, so it does not resolve to the seed's connection, the warehouse reasoning.
  region: "resolution",
  // Kubernetes: the API path and the TLS server name pick which cluster answers behind one host and port, so a copy
  // differing in either reaches another cluster; RabbitMQ's Path prefix, the same field, picks the broker the same way.
  // The namespace list changes only which namespaces the tree draws, so a run may still be started on the seed's id.
  apiPath: "resolution",
  tlsServerName: "resolution",
  // Both decide HOW the server is reached and verified, so a change to either is a different connection.
  securityMode: "resolution",
  serverCertificateThumbprint: "resolution",
  hostKeyFingerprint: "resolution",
  // Each one changes which channel is opened and which identity it is opened with, and the browser never holds them:
  // only the operator's seed file sets them, the managed listing strips them, an inline connection that sets one is
  // refused, and a run on a seed resolves the seed's own on the server. So, as for `agentReadRoots`, an editable copy
  // saved while the listing still carried them is still the seed.
  securityPolicyUri: "cosmetic",
  clientCertificatePath: "cosmetic",
  clientPrivateKeyPath: "cosmetic",
  namespaces: "cosmetic",
  // An AMQP port: the listener a read is sent to, which can be another server than host and port reach, so a copy
  // differing here does not resolve to the seed's connection.
  amqpPort: "resolution",
  ssl: "nested",
  sshTunnel: "nested",
};

// Every transport field changes whether, and to what, a connection actually connects.
const SSL_RELEVANCE: Record<keyof SSLConfig, FieldRelevance> = {
  mode: "resolution",
  rejectUnauthorized: "resolution",
  caCert: "resolution",
  clientCert: "resolution",
  clientKey: "resolution",
};

const SSH_TUNNEL_RELEVANCE: Record<keyof SSHTunnelConfig, FieldRelevance> = {
  enabled: "resolution",
  host: "resolution",
  port: "resolution",
  username: "resolution",
  authMethod: "resolution",
  password: "resolution",
  privateKey: "resolution",
  passphrase: "resolution",
  // Neither a target nor a credential: it decides whether we VERIFY the bastion we were
  // already going to use, not which bastion that is or as whom we authenticate there.
  // Material would be wrong in a way that bites twice - clearing a stale pin would read as
  // "this connection now reaches a different database", silently breaking seed-copy
  // eligibility and ending agent conversations for a change that repoints nothing.
  hostKeyFingerprint: "cosmetic",
};

/** Derived, never written out twice: a second hand-maintained list is a second thing that drifts. */
function resolutionKeysOf(map: Record<string, FieldRelevance>): string[] {
  return Object.keys(map).filter((key) => map[key] === "resolution");
}

const CONNECTION_RESOLUTION_KEYS = resolutionKeysOf(CONNECTION_RELEVANCE);
const SSL_RESOLUTION_KEYS = resolutionKeysOf(SSL_RELEVANCE);
const SSH_TUNNEL_RESOLUTION_KEYS = resolutionKeysOf(SSH_TUNNEL_RELEVANCE);

function sameFields(a: object, b: object, keys: readonly string[]): boolean {
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  return keys.every((key) => left[key] === right[key]);
}

/** A container present on one side only is a difference, not an empty one. */
function sameContainer(a: unknown, b: unknown, keys: readonly string[]): boolean {
  if (a === undefined || b === undefined) return a === b;
  return sameFields(a as object, b as object, keys);
}

/**
 * Which DATABASE a read of this connection would reach, as a string two renders can compare.
 *
 * The same question `reachesSameDatabase` asks of a served copy, asked of one connection at
 * two moments instead. It lives here because the answer is `CONNECTION_RELEVANCE` and that
 * table is here: a caller that wrote its own list would be the fifth in this repository, and
 * the fourth one - five field names typed into `SchemaDiff.tsx` - is what let a `queryTimeout`
 * change destroy a snapshot whose read was still in flight.
 *
 * A POSITIVE list, which the caller it replaces deliberately avoided: it argued that a field
 * a positive list forgot would match a read to a database it was not taken from, silently.
 * True of a list someone types, and not true of this one. `CONNECTION_RELEVANCE` is typed
 * `Record<keyof DatabaseConnection, FieldRelevance>`, so a field added to the connection
 * fails the BUILD until it is classified, and nothing can be forgotten into the dangerous
 * direction.
 *
 * Key order follows the tables rather than the object, so two connections carrying the same
 * fields in a different insertion order key the same.
 *
 * `declared` is the names of the fields the connection's engine declares for itself (`declaredFieldNames` in
 * src/lib/catalog/client-catalog.ts), read in that order after core's three groups, and only where it names any, so
 * the key of a connection of an engine that declares none is core's, byte for byte.
 */
export function connectionResolutionKey(conn: DatabaseConnection, declared: readonly string[]): string {
  const fields = (source: unknown, keys: readonly string[]): unknown[] => {
    if (source === undefined || source === null) return [source];
    const record = source as Record<string, unknown>;
    return keys.map((key) => record[key]);
  };
  const core = [
    fields(conn, CONNECTION_RESOLUTION_KEYS),
    fields(conn.ssl, SSL_RESOLUTION_KEYS),
    fields(conn.sshTunnel, SSH_TUNNEL_RESOLUTION_KEYS),
  ];
  return JSON.stringify(declared.length === 0 ? core : [...core, fields(conn, declared)]);
}

function reachesSameDatabase(
  conn: DatabaseConnection,
  served: ManagedConnectionPayload,
  declared: readonly string[],
): boolean {
  return (
    sameFields(conn, served, CONNECTION_RESOLUTION_KEYS) &&
    sameFields(conn, served, declared) &&
    sameContainer(conn.ssl, served.ssl, SSL_RESOLUTION_KEYS) &&
    sameContainer(conn.sshTunnel, served.sshTunnel, SSH_TUNNEL_RESOLUTION_KEYS)
  );
}

/**
 * The id a run may be STARTED on, or the reason there is none — the server cannot
 * re-resolve this connection to the same database later, or it could not read its own
 * seed configuration and so nothing has been established either way (B37).
 *
 * A different question from `buildConnectionPayload`, which asks how to send a
 * connection ONCE and may hand the server the whole object. A run persists an id and
 * no credential, so whatever it stores has to still mean the same database after a
 * restart — an object the browser holds is not something a resumed run can rebuild.
 *
 * The two answers coincide for a managed connection (the server's copy is
 * authoritative and the UI is read-only) and for one the user typed in (the server
 * has never heard of it). They diverge for the editable copy of a seed, which is what
 * a zero-config deployment ships: the server WILL resolve `seed:<id>`, but to its own
 * descriptor — so the copy may be started by id exactly while it still matches. Once
 * the user edits it to point somewhere else, starting a run by id would investigate
 * the seed's database and report on it as if it were the one on screen. `declared` is the
 * names of the fields the connection's engine declares for itself, compared as core's
 * resolution fields are (`connectionResolutionKey`).
 */
export function resolveAgentRunConnectionId(
  conn: DatabaseConnection,
  servedSeeds: ServedSeeds,
  declared: readonly string[],
): AgentRunConnection {
  if (!conn.seedId) return { id: null, reason: "browser-only" };
  if (conn.managed) return { id: `seed:${conn.seedId}` };

  // An unread seed list is not an empty one (B37). Comparing against seeds nobody has
  // seen would answer "the server does not hold this" from having asked nothing, which
  // is wrong for exactly the connections this application seeds itself — and it points a
  // user at their own settings while the server's own configuration is what failed.
  if (!servedSeeds.loaded) return { id: null, reason: SEED_CONFIG_UNREADABLE_REASON };

  const served = servedSeeds.seeds.find((seed) => seed.seedId === conn.seedId);
  if (served === undefined) return { id: null, reason: "browser-only" };

  return reachesSameDatabase(conn, served, declared)
    ? { id: `seed:${conn.seedId}` }
    : { id: null, reason: "browser-only" };
}
