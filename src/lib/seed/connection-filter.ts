import { type EngineRecord, servedEngineRecord } from "@/lib/db/server-catalog";
import { storedFieldClasses } from "@/lib/db/stored-field-classes";
import { withoutSecretFields } from "@/lib/storage/secret-fields";
import type { SSLConfig } from "@/lib/types";
import { KUBERNETES_REVIEWED_ROLE } from "./roles";
import {
  type ManagedConnection,
  type PackageSeedConnection,
  packageSeedFields,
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

/**
 * A read-only seed must be managed (#1089). The seed schema already refuses the pair at load, with
 * `defaults.managed` taken into account; this is the mapper's own gate, checked on the connection
 * `mergeDefaults` produced, so a seed connection built in memory (bypassing zod) cannot be projected as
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
 * `mergeDefaults` produced, so a seed connection built in memory cannot be projected as an unmanaged connection whose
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
 * credential. The seed schema refuses it at load; this is the mapper's own gate for a seed connection built in memory,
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
  return withoutSecretFields(connection, storedFieldClasses(connection.type)?.classes ?? null);
}

/**
 * The connections of `connections` these roles may see, each projected for them by `projectPackageSeedConnection` with
 * the record its type names.
 *
 * @throws {UnknownProviderError} When a provider package engine's connection names no engine the server serves: a
 * connection built in memory past the seed schema.
 * @throws {ProviderUnavailableError} When every package naming such a connection's engine was refused at boot.
 */
export function filterByRoles(connections: readonly SeedFileConnection[], userRoles: string[]): ManagedConnection[] {
  return connections
    .filter((conn) => rolesMatch(conn.roles, userRoles))
    .map((conn) => projectSeedFileConnection(conn, userRoles));
}

/**
 * The managed connection `conn` becomes for a caller holding `userRoles`, whether or not its roles select it, projected
 * by `projectPackageSeedConnection` with the record its type names.
 *
 * @throws {UnknownProviderError} When a provider package engine's connection names no engine the server serves.
 * @throws {ProviderUnavailableError} When every package naming such a connection's engine was refused at boot.
 */
export function projectSeedFileConnection(conn: SeedFileConnection, userRoles: string[]): ManagedConnection {
  return projectPackageSeedConnection(conn, servedEngineRecord(conn.type), userRoles);
}

/**
 * The managed connection a seed connection of `engine`, a provider package's engine, becomes for a caller holding
 * `userRoles`, whether or not its roles select it: the members every seed carries, and each of the engine's own seed
 * members (`packageSeedFields` in ./types: its declared fields, its declared seed-only names, and `connectionString`
 * where its record accepts one and grants `opensLocalFile`) that the connection sets, and nothing else, so no field of another engine reaches the
 * listing or the open. Its roles are narrowed to the ones the caller holds, plus `*`, and, when the operator's own roles
 * offer the seed to any role but admin, it carries `sharedWithNonAdminRoles`, which those narrowed roles can no longer
 * show: editorExecutionContext (src/lib/api/execution-context.ts) decides the file-access posture from it, so every
 * caller of one seed gets one posture. It runs the managed and supersession gates on the connection `mergeDefaults`
 * produced.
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
    // `DatabaseConnection.type` says a listed record may carry any value there, and every reader checks it: the server resolves it through the engine record its type
    // names (resolveServedConnection), as `projectUnavailableSeed` documents.
    type: conn.type,
    environment: conn.environment,
    group: conn.group,
    color: conn.color,
    ssl: conn.ssl as SSLConfig | undefined,
    skipObjectScan: conn.skipObjectScan,
    mcp: conn.mcp,
    agentColumnValues: conn.agentColumnValues,
    readOnly: conn.readOnly,
    agentUser: conn.agentUser,
    agentPassword: conn.agentPassword,
    agentReadRoots: conn.agentReadRoots,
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
 * `projectPackageSeedConnection` narrows them.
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
    type: entry.type,
    environment: entry.environment,
    group: entry.group,
    color: entry.color,
    mcp: entry.mcp,
    agentColumnValues: entry.agentColumnValues,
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
