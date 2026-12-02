import { SEED_ONLY_FIELDS, seedOnlyProjectionRefusal } from "@/lib/db/connection-fields";
import { type EngineRecord, servedEngineRecord, serverEngine } from "@/lib/db/server-catalog";
import { storedFieldClasses } from "@/lib/db/stored-field-classes";
import { withoutSecretFields } from "@/lib/storage/secret-fields";
import type { DatabaseConnection, DatabaseType, SSLConfig } from "@/lib/types";
import { KUBERNETES_REVIEWED_ROLE } from "./roles";
import {
  isBundledSeedConnection,
  type ManagedConnection,
  type PackageSeedConnection,
  packageSeedFields,
  type SeedConnection,
  type SeedDefaults,
  type SeedFileConnection,
  type UnavailableSeedEntry,
} from "./types";

export function mergeDefaults<T extends SeedFileConnection>(conn: T, defaults: SeedDefaults | undefined): T {
  if (!defaults) return conn;
  return {
    ...conn,
    managed: conn.managed ?? defaults.managed,
    environment: conn.environment ?? defaults.environment,
    ssl: conn.ssl ?? defaults.ssl,
  };
}

/**
 * Whether a connection of `connectionRoles` is for a caller holding `userRoles`. A connection carrying
 * KUBERNETES_REVIEWED_ROLE is for no caller, whatever else it carries and whatever the caller holds, so it is refused
 * before the `*` rule: only the Kubernetes access review lists or opens it (src/lib/kubernetes-access/gate.ts).
 */
export function rolesMatch(connectionRoles: string[], userRoles: string[]): boolean {
  if (connectionRoles.includes(KUBERNETES_REVIEWED_ROLE)) return false;
  if (connectionRoles.includes("*")) return true;
  return connectionRoles.some((r) => userRoles.includes(r));
}

/** The mapper's own gate on a field only one engine reads: why, at that engine's row of SEED_ONLY_FIELDS in src/lib/db/connection-fields.ts. */
function assertSeedOnlyFieldsBelong(conn: SeedConnection): void {
  const fields = conn as Readonly<Record<string, unknown>>;
  for (const [owner, row] of Object.entries(SEED_ONLY_FIELDS)) {
    if (!row?.projectionRefusal || owner === conn.type) continue;
    if (!row.fields.some((field) => fields[field])) continue;
    throw new Error(seedOnlyProjectionRefusal(row, conn.id, conn.type));
  }
}

/**
 * A read-only seed must be managed (#1089). The seed schema already refuses the pair at load, with
 * `defaults.managed` taken into account; this is the mapper's own gate, checked on the connection
 * `mergeDefaults` produced, so a SeedConnection built in memory (bypassing zod) cannot be projected as
 * a read-only connection whose password and client key reach the browser, where a duplicate of it
 * can clear the mode.
 */
function assertReadOnlySeedIsManaged(conn: SeedFileConnection): void {
  if (conn.readOnly !== true || conn.managed !== false) return;
  throw new Error(
    `Seed connection "${conn.id}" sets readOnly: true with managed: false. A read-only seed stays managed, because an unmanaged one is copied into the browser with its credentials, where a duplicate of it can clear the mode; the seed is refused rather than projected as a read-only connection that is not.`,
  );
}

/**
 * An agent credential stays on a managed seed. The seed schema refuses either field on an unmanaged seed at load,
 * with `defaults.managed` taken into account; this is the mapper's own gate, checked on the connection
 * `mergeDefaults` produced, so a SeedConnection built in memory cannot be projected as an unmanaged connection whose
 * browser copy carries the agent's credential. Both fields, though `agentUser` alone is public, because an unmanaged
 * copy is relied on to carry neither.
 */
function assertAgentCredentialSeedIsManaged(conn: SeedFileConnection): void {
  if (conn.managed !== false || (conn.agentUser === undefined && conn.agentPassword === undefined)) return;
  throw new Error(
    `Seed connection "${conn.id}" carries an agent credential with managed: false. An agent credential stays on a managed seed, because an unmanaged one is copied into the browser with its credentials; the seed is refused rather than projected with it.`,
  );
}

/**
 * An agent credential beside a field the engine's provider signs in with in preference to a user and password, read
 * from the agent credential grant of the engine record the connection's type names (`servedEngineRecord` in
 * src/lib/db/server-catalog.ts), null where the engine takes none: the agent would run under the connection's own
 * credential. The seed schema refuses it at load; this is the mapper's own gate for a SeedConnection built in memory,
 * and the only check after load, since the factory does not compare the two. The record is read only for a connection
 * that carries an agent credential, and what the lookup throws propagates.
 */
function assertAgentCredentialNotSuperseded(conn: SeedFileConnection): void {
  if (conn.agentUser === undefined && conn.agentPassword === undefined) return;
  const fields = conn as Readonly<Record<string, unknown>>;
  const superseding = servedEngineRecord(conn.type).grants.agentCredential?.supersededBy.find(
    (field) => fields[field] !== undefined,
  );
  if (superseding === undefined) return;
  throw new Error(
    `Seed connection "${conn.id}" carries an agent credential beside ${superseding}, which the ${conn.type} provider signs in with in preference to a user and password. The seed is refused rather than projected as an agent credential the agent would not sign in with.`,
  );
}

/**
 * A copy of `connection`, a listed connection, without every secret field: core's, and those its engine declares
 * secret under Studio's grant (`storedFieldClasses`). What GET /api/connections/managed hands a reader that may use a
 * connection but must not hold its credentials, as `withoutSecretFields` (src/lib/storage/secret-fields.ts) walks it.
 */
export function withoutListedSecrets(connection: ManagedConnection): ManagedConnection {
  return withoutSecretFields(connection, storedFieldClasses(connection.type));
}

/**
 * The connections of `connections` these roles may see, each projected for them: a bundled engine's by
 * `projectSeedConnection`, a provider package engine's by `projectPackageSeedConnection` with the record its type names.
 *
 * @throws {UnknownProviderError} When a provider package engine's connection names no engine the server serves: a
 * connection built in memory past the seed schema.
 * @throws {ProviderUnavailableError} When every package naming such a connection's engine was refused at boot.
 */
export function filterByRoles(connections: readonly SeedFileConnection[], userRoles: string[]): ManagedConnection[] {
  return connections
    .filter((conn) => rolesMatch(conn.roles, userRoles))
    .map((conn) =>
      isBundledSeedConnection(conn)
        ? projectSeedConnection(conn, userRoles)
        : projectPackageSeedConnection(conn, servedEngineRecord(conn.type), userRoles),
    );
}

/**
 * The managed connection a seed connection becomes for a caller holding `userRoles`, whether or not its roles select
 * it: the role filter is filterByRoles' own step. It carries only the roles the caller holds, plus `*`, and, when the
 * operator's own roles offer the seed to any role but admin, `sharedWithNonAdminRoles`, which those narrowed roles can
 * no longer show: editorExecutionContext (src/lib/api/execution-context.ts) decides the file-access posture from it,
 * so every caller of one seed gets one posture.
 *
 * @throws {Error} When the connection sets a field only another engine reads, is read-only and unmanaged, carries an
 * agent credential and is unmanaged, or carries an agent credential beside a field its engine signs in with in
 * preference to it: a connection built in memory past the seed schema.
 * @throws {UnknownProviderError} When the connection carries an agent credential and its type names no engine the
 * server knows: a connection built in memory past the seed schema.
 * @throws {ProviderUnavailableError} When the connection carries an agent credential and every package naming its
 * engine was refused at boot.
 */
export function projectSeedConnection(conn: SeedConnection, userRoles: string[]): ManagedConnection {
  assertSeedOnlyFieldsBelong(conn);
  assertReadOnlySeedIsManaged(conn);
  assertAgentCredentialSeedIsManaged(conn);
  assertAgentCredentialNotSuperseded(conn);
  // Each field the connection's engine declares for itself that the entry sets, read by its name, and no other: its
  // engine's seed schema took exactly these besides core's fields (`legacySeedSchema` in ./types). A connection built
  // in memory with a type the catalog serves no record of has no engine to declare one, so it carries none.
  const declared: Record<string, unknown> = {};
  const written = conn as Readonly<Record<string, unknown>>;
  const served = serverEngine(conn.type);
  for (const { name } of served.kind === "served" ? served.engine.client.connection.declaredFields : []) {
    if (written[name] !== undefined) declared[name] = written[name];
  }
  return {
    ...declared,
    id: `seed:${conn.id}`,
    name: conn.name,
    type: conn.type,
    host: conn.host,
    port: conn.port,
    database: conn.database,
    user: conn.user,
    password: conn.password,
    connectionString: conn.connectionString,
    environment: conn.environment,
    group: conn.group,
    color: conn.color,
    ssl: conn.ssl as SSLConfig | undefined,
    serviceName: conn.serviceName,
    instanceName: conn.instanceName,
    // Cassandra's required data centre. Dropping it here would list a seeded ring
    // the product cannot open, because the driver refuses to connect without one.
    localDataCenter: conn.localDataCenter,
    // MongoDB's auth database. Dropping it here would list a seeded connection that
    // authenticates against the wrong database and reports a credentials error.
    authSource: conn.authSource,
    // Elasticsearch's API key pair (#708). Dropping either half here would seed a
    // connection that falls back to user/password silently, which is the exact "a
    // field validated above and not copied here" failure this comment block warns
    // about for skipObjectScan below.
    apiKeyId: conn.apiKeyId,
    apiKeySecret: conn.apiKeySecret,
    schema: conn.schema,
    // The agent credential, copied for the reason skipObjectScan is: dropped here, a seed that declared an agent
    // credential would run its agent and MCP calls under its own login, the wider principal.
    agentUser: conn.agentUser,
    agentPassword: conn.agentPassword,
    // OPC UA's read roots, copied for the reason skipObjectScan is: dropped here, a seed that declared read roots
    // would answer every agent and MCP read with a refusal for roots the file did declare.
    agentReadRoots: conn.agentReadRoots,
    // The second half of the seed round-trip, and the half a zod field cannot cover:
    // this mapper is a hand-written field list, so a field validated above and not
    // copied here reaches the browser as `undefined` and the seeded connection scans
    // the catalog the deployment asked it not to (#765).
    skipObjectScan: conn.skipObjectScan,
    // The MCP opt-in (#246), copied for the reason skipObjectScan is: dropped here, a seed that
    // opted in would reach the MCP context without its opt-in and never be visible.
    mcp: conn.mcp,
    // The read-only mode (#1089), copied for the reason skipObjectScan is: dropped here, a seed the
    // operator declared read-only would be listed and opened as a connection that writes.
    readOnly: conn.readOnly,
    // Db2's consent to a cleartext password (#786), copied for the reason skipObjectScan is:
    // dropped here, a seed the operator declared it for would be refused by the provider.
    allowInsecureAuth: conn.allowInsecureAuth,
    // Oxia's data servers (O6), copied for the reason skipObjectScan is: dropped here, a seeded cluster would be
    // refused by the provider for leaders the file did list.
    dataServers: conn.dataServers,
    // The warehouse, copied for the reason skipObjectScan is: dropped here, a seeded Databend Cloud connection
    // would be refused for the warehouse the file did name, and a seeded Snowflake one would run on the user's
    // default warehouse instead.
    warehouse: conn.warehouse,
    location: conn.location,
    // Snowflake's sign-in method, key, passphrase and role, copied for the reason skipObjectScan is: dropped here,
    // a seeded Snowflake connection would be refused for a credential or a role the file did name. The method is a
    // string in the seed schema, so that a reference resolves; the provider refuses any value it does not know.
    authMethod: conn.authMethod as DatabaseConnection["authMethod"],
    privateKey: conn.privateKey,
    privateKeyPassphrase: conn.privateKeyPassphrase,
    role: conn.role,
    // S3's signing region, copied for the reason skipObjectScan is: dropped here, a seeded connection to Garage or a
    // MinIO with a site region would be refused for the region the file did name.
    region: conn.region,
    // Kubernetes' three fields, copied for the reason skipObjectScan is: dropped here, a seeded connection behind a
    // Rancher proxy would reach the proxy's own API, and a namespace-bound seed would lose its namespace list.
    apiPath: conn.apiPath,
    namespaces: conn.namespaces,
    tlsServerName: conn.tlsServerName,
    // The AMQP port, copied for the reason skipObjectScan is: dropped here, a seeded port would never reach the
    // connection the file declared it for.
    amqpPort: conn.amqpPort,
    // OPC UA's mode and certificate pin (#1677), copied for the reason skipObjectScan is, and
    // this is the pair where dropping them is worst: the seeded connection would still open, to
    // the right address, and it would trust whatever certificate the server presented. A
    // connection listed as pinned that is not pinned is the failure the pin exists to prevent.
    securityMode: conn.securityMode,
    serverCertificateThumbprint: conn.serverCertificateThumbprint,
    // NETCONF's host key pin, copied for the reason skipObjectScan is: dropped here, the provider would refuse the
    // seeded connection for an empty pin, so neither the editor nor a run could open it.
    hostKeyFingerprint: conn.hostKeyFingerprint,
    // Modbus's register map, copied for the reason skipObjectScan is: dropped here, a seeded connection would have no
    // map, so the console and agent mode would refuse every named-point read for a map the file did carry.
    registerMap: conn.registerMap,
    // And the three with no dialog box, copied for the same reason: dropped here, a deployment
    // that mounted a client certificate would dial with a freshly generated one instead, which
    // a server holding a trust list refuses with BadSecurityChecksFailed.
    securityPolicyUri: conn.securityPolicyUri,
    clientCertificatePath: conn.clientCertificatePath,
    clientPrivateKeyPath: conn.clientPrivateKeyPath,
    createdAt: new Date(),
    managed: conn.managed ?? true,
    // Send only the roles the caller holds (plus wildcard), so browser never sees other teams' roles
    roles: conn.roles.filter((r) => r === "*" || userRoles.includes(r)),
    // Whom the operator offers the seed to, read from its own roles rather than the narrowed ones above: the
    // file-access posture is decided from it, so an admin's copy of a seed offered to ["admin", "user"] gets the
    // posture a user's copy gets. Server-only: GET /api/connections/managed removes it.
    ...(conn.roles.some((r) => r !== "admin") ? { sharedWithNonAdminRoles: true as const } : {}),
    seedId: conn.id,
  };
}

/**
 * The managed connection a seed connection of `engine`, a provider package's engine, becomes for a caller holding
 * `userRoles`, whether or not its roles select it: the members every seed carries, and each of the engine's own seed
 * members (`packageSeedFields` in ./types: its declared fields, its declared seed-only names, and `connectionString`
 * where its record accepts one and grants `opensLocalFile`) that the connection sets, and nothing else, so no field of another engine reaches the
 * listing or the open. Its roles are narrowed and
 * `sharedWithNonAdminRoles` set as `projectSeedConnection` does, and it runs the same managed and supersession gates;
 * the bundled engines' seed-only gate (`assertSeedOnlyFieldsBelong`) is Studio's table of its own engines, which a
 * package's seed schema never reads.
 *
 * @throws {Error} When the connection is read-only and unmanaged, carries an agent credential and is unmanaged, or
 * carries an agent credential beside a field its engine signs in with in preference to it: a connection built in memory
 * past the seed schema.
 */
function projectPackageSeedConnection(
  conn: PackageSeedConnection,
  engine: EngineRecord,
  userRoles: string[],
): ManagedConnection {
  assertReadOnlySeedIsManaged(conn);
  assertAgentCredentialSeedIsManaged(conn);
  assertAgentCredentialNotSuperseded(conn);
  const declared: Record<string, unknown> = {};
  const written = conn as Readonly<Record<string, unknown>>;
  for (const field of packageSeedFields(engine)) {
    if (written[field] !== undefined) declared[field] = written[field];
  }
  return {
    ...declared,
    id: `seed:${conn.id}`,
    name: conn.name,
    // A listed record's type is a type id only for a bundled engine. `DatabaseConnection.type` says a listed record may
    // carry any value there, and every reader checks it: the server resolves it through the engine record its type
    // names (resolveServedConnection), as `projectUnavailableSeed` documents.
    type: conn.type as DatabaseType,
    environment: conn.environment,
    group: conn.group,
    color: conn.color,
    ssl: conn.ssl as SSLConfig | undefined,
    skipObjectScan: conn.skipObjectScan,
    mcp: conn.mcp,
    readOnly: conn.readOnly,
    agentUser: conn.agentUser,
    agentPassword: conn.agentPassword,
    createdAt: new Date(),
    managed: conn.managed ?? true,
    roles: conn.roles.filter((r) => r === "*" || userRoles.includes(r)),
    ...(conn.roles.some((r) => r !== "admin") ? { sharedWithNonAdminRoles: true as const } : {}),
    seedId: conn.id,
  };
}

/**
 * The managed connection a seed entry whose type names no provider this Studio has (FND-1) becomes for a caller holding
 * `userRoles`: the fields Studio reads from it and nothing else, so no engine field and no server-only marker
 * (`literal`, `LITERAL_SEED_FILE`, `sharedWithNonAdminRoles`), because no route opens it. Listed `managed: true`
 * whatever the file says: the browser copies an unmanaged seed into the user's own connections, and that copy would
 * hide the operator's entry once its type names a provider. Its roles are the caller's own, plus `*`, as
 * `projectSeedConnection` narrows them.
 */
export function projectUnavailableSeed(entry: UnavailableSeedEntry, userRoles: string[]): ManagedConnection {
  return {
    id: `seed:${entry.id}`,
    name: entry.name,
    // A listed record's type is not a type id by construction here, nor for a provider package's engine
    // (`projectPackageSeedConnection`). `DatabaseConnection.type` says a listed record may carry any value there, and
    // every reader checks it: the client derives Unavailable from it, the server refuses it by name wherever a route
    // opens the record (resolveServedConnection), and MCP lists it with the sentence that names why its type opens
    // nothing: no provider has it, or every package naming it was refused at boot.
    type: entry.type as DatabaseType,
    environment: entry.environment,
    group: entry.group,
    color: entry.color,
    mcp: entry.mcp,
    createdAt: new Date(),
    managed: true,
    roles: entry.roles.filter((r) => r === "*" || userRoles.includes(r)),
    seedId: entry.id,
  };
}

/** The entries of `entries` these roles may see, each projected by `projectUnavailableSeed`. */
export function filterUnavailableByRoles(entries: UnavailableSeedEntry[], userRoles: string[]): ManagedConnection[] {
  return entries
    .filter((entry) => rolesMatch(entry.roles, userRoles))
    .map((entry) => projectUnavailableSeed(entry, userRoles));
}
