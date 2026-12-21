import { editorExecutionContext } from "@/lib/api/execution-context";
import type { ServerLevel } from "@libredb/provider-sdk/manifest";
import {
  assertCatalogServed,
  catalogServerLevel,
  catalogSessionConnection,
  requestCatalog,
} from "@/lib/db/catalog-scope";
import {
  type CachedSession,
  findCachedCatalogEntries,
  findCachedEditorEntry,
  findCachedMetadataEntry,
  getOrCreateCatalogSession,
  getOrCreateEditorSession,
  getOrCreateMetadataSession,
  getOrCreateReadOnlyMetadataSession,
  getOrCreateReadOnlyStatementSession,
  getOrCreateServerSession,
} from "@/lib/db/factory";
import { FacetNotOfferedError, markNotSent } from "@/lib/db/errors";
import { connectionTextScrub } from "@/lib/db/operations/provider-text";
import type { EngineConnection, EngineRecord, ServerPlanOffer } from "@/lib/db/server-catalog";
import {
  type AgentReadingTarget,
  type ComposedStatementsTarget,
  type ConsoleTarget,
  entryAgentReadingTarget,
  entryComposedStatementsTarget,
  entryConsoleTarget,
  entryLookMonitoringTarget,
  entryMonitoringTarget,
  entryReadOnlyTarget,
  entrySourceTarget,
  entryTreeTarget,
  type MaintenanceOpening,
  type MonitoringTarget,
  packageMaintenanceOpening,
  type ReadOnlyStatementTarget,
  type ServerEntries,
  serverSourceTarget,
  serverTreeTarget,
  type SourceTarget,
  type TreeTarget,
} from "@/lib/api/session-target";
import type { EditorExecutionContext } from "@/lib/db/types";
import type { OpenWait } from "@/lib/provider-host/core/open-once";

/**
 * The one place a route decides how an editor request opens, so no route opens a session under another posture or
 * skips the catalog check. Under governance every session is the caller's own: the session's `idpSubject` reaches the
 * execution context as its owner (docs/GOVERNANCE.md#per-user-providers). `editorTarget` below is how
 * `POST /api/db/query`, `POST /api/db/multi-query`, `POST /api/db/transaction` and `POST /api/db/profile` open every
 * engine, as `metadataTreeTarget` decides the object tree's session of any record, `editorSourceTarget` the object
 * source read's, `metadataMonitoringTarget` and `editorMonitoringTarget` the monitoring reads' sessions of any record,
 * and `editorMaintenanceOpening` and `metadataMaintenanceOpening` the maintenance requests' sessions of any record, the
 * metadata session for the kill that must not wait for the editor's statements. The cancel, which names no catalog
 * and is sent to every session the caller's runs of the record may run on, reads its sessions through
 * `editorCancelTargets` below.
 *
 * A request that names a catalog (`requestCatalog` in src/lib/db/catalog-scope.ts) runs on that catalog's session
 * where the connection serves catalog sessions (`catalogServerLevel`), a server-level connection, and is refused
 * before any open on every other connection (`assertCatalogServed`); a request that names none runs on the
 * connection's own session (`routedEntry`). A server-level connection's object tree and its source and edit reads are
 * rooted on its server session and routed by the catalog each address names first (`serverTreeTarget`,
 * `serverSourceTarget` in ./session-target).
 */

/**
 * The entry a request of `connection` runs on, with the connection that entry's session was opened for: with no
 * `catalog`, the entry `own` answers, the connection's own session, and the connection; with one, that catalog's
 * session (`getOrCreateCatalogSession` in src/lib/db/factory.ts, which admits the catalog on the server's listing
 * first) and the connection naming it at the server level `assertCatalogServed` answers (`catalogSessionConnection`).
 * A catalog on a connection that serves no catalog session is refused before any open (`assertCatalogServed`). `wait`
 * is the request's wait for a catalog's open.
 *
 * @throws {DatabaseConfigError} Not-sent, for a catalog the connection does not serve or the server does not list.
 */
async function routedEntry(
  connection: EngineConnection,
  engine: EngineRecord,
  execution: EditorExecutionContext,
  catalog: string | undefined,
  own: () => Promise<CachedSession>,
  wait?: OpenWait,
): Promise<{ readonly entry: CachedSession; readonly connection: EngineConnection }> {
  if (catalog === undefined) return { entry: await own(), connection };
  const level = assertCatalogServed(engine, connection, catalog);
  return {
    entry: await getOrCreateCatalogSession(connection, engine, execution, catalog, wait),
    connection: catalogSessionConnection(level, connection, catalog),
  };
}

/**
 * The server session of `connection`, a server-level connection of `engine` serving catalog sessions at `level`
 * (`catalogServerLevel`), and the opening of each of its catalogs' sessions, for its routed tree and source targets
 * (`ServerEntries` in ./session-target).
 */
async function serverEntries(
  connection: EngineConnection,
  engine: EngineRecord,
  level: ServerLevel,
  execution: EditorExecutionContext,
  wait?: OpenWait,
): Promise<ServerEntries> {
  return {
    level,
    server: await getOrCreateServerSession(connection, engine, execution, wait),
    openCatalog: (catalog) => getOrCreateCatalogSession(connection, engine, execution, catalog),
  };
}

/**
 * What one editor statement runs on, for any record the server serves: the editor's session of `engine` for
 * `connection` in the provider factory's editor cache (`getOrCreateEditorSession` in src/lib/db/factory.ts), opened
 * under the session's editor posture, with the session's owner, answered as its entry's console target
 * (`entryConsoleTarget` in ./session-target), as `editorCancelTargets` reads it: its declared environment, each call counted on the entry, and the connection's own statement timeout. `wait` is
 * the request's own wait for the open (`openWithinBudget` in src/lib/api/editor-query.ts), handed to the factory as it
 * is.
 * `POST /api/db/query`, `POST /api/db/multi-query`, `POST /api/db/transaction` and `POST /api/db/profile` open every
 * engine through it. A `catalog` runs the statement on that catalog's session instead, on a server-level connection,
 * and is refused before any open on every other (`routedEntry`).
 *
 * @throws {DatabaseConfigError} Not-sent, for a catalog the connection does not serve or the server does not list.
 */
export async function editorTarget(
  session: { role: string; idpSubject?: string },
  connection: EngineConnection,
  engine: EngineRecord,
  catalog: string | undefined,
  wait?: OpenWait,
): Promise<ConsoleTarget> {
  const execution = editorExecutionContext(session, connection);
  const routed = await routedEntry(
    connection,
    engine,
    execution,
    catalog,
    () => getOrCreateEditorSession(connection, engine, execution, wait),
    wait,
  );
  return entryConsoleTarget(routed.entry, routed.connection);
}

/**
 * The console targets a cancel of `connection` of `engine` is sent to, for any record the server serves: first the
 * connection's editor session, the entry `getOrCreateEditorSession` answers (src/lib/db/factory.ts), opened under the
 * session's editor posture, with the session's owner; then, on a server-level connection, each catalog session the
 * editor cache holds under that entry's frame (`findCachedCatalogEntries`), each with the connection naming its
 * catalog, since a run that named a catalog runs there. Each is its entry's console target (`entryConsoleTarget` in
 * ./session-target): a provider package's session with its declared environment and each call counted on the entry.
 * The frame frames the owner, so another owner's sessions are never answered, and no catalog session is opened for a
 * cancel. `wait` is the request's own wait for the editor session's open (`openWithinBudget` in
 * src/lib/api/editor-query.ts), handed to the factory as it is. `POST /api/db/cancel` reads its sessions through it
 * and sends the cancel to each (`cancelEditorRunOnEach`); where no editor session is cached it opens one, which finds
 * no run.
 */
export async function editorCancelTargets(
  session: { role: string; idpSubject?: string },
  connection: EngineConnection,
  engine: EngineRecord,
  wait?: OpenWait,
): Promise<readonly ConsoleTarget[]> {
  const entry = await getOrCreateEditorSession(connection, engine, editorExecutionContext(session, connection), wait);
  return [
    entryConsoleTarget(entry, connection),
    ...findCachedCatalogEntries(entry.connectionId, entry.frame).map(({ catalog, level, entry: held }) =>
      entryConsoleTarget(held, catalogSessionConnection(level, connection, catalog)),
    ),
  ];
}

/**
 * The tree target of `connection`'s metadata session of `engine`, for any record the server serves:
 * the entry `getOrCreateMetadataSession` answers (src/lib/db/factory.ts), opened under the
 * session's editor posture, with the session's owner (`entryTreeTarget` in ./session-target): a provider package's
 * session with its declared environment, the connection's own statement timeout and each read counted on the entry. The six tree
 * routes read the object tree on it (`handleObjectRequest` in ./object-route), so a tree read never waits for the
 * editor's statements, except on a connection that serves one session. A server-level connection's tree is its server
 * session's instead, every read below its databases routed to the session of the catalog it names first
 * (`serverTreeTarget` in ./session-target). `wait` is a caller's own wait for the open, handed to the factory as it is;
 * the routes hand none.
 */
export async function metadataTreeTarget(
  session: { role: string; idpSubject?: string },
  connection: EngineConnection,
  engine: EngineRecord,
  wait?: OpenWait,
): Promise<TreeTarget> {
  const execution = editorExecutionContext(session, connection);
  const level = catalogServerLevel(engine, connection);
  if (level !== null) {
    return serverTreeTarget(await serverEntries(connection, engine, level, execution, wait), connection, engine);
  }
  const entry = await getOrCreateMetadataSession(connection, engine, execution, wait);
  return entryTreeTarget(entry, connection);
}

/**
 * The read-only statement session of `connection`'s engine `engine`, a provider package's:
 * the entry `getOrCreateReadOnlyStatementSession` answers (src/lib/db/factory.ts), opened
 * through the package under the read-only statement policy and the session's editor posture, with the session's
 * owner, refused by name before any open for every engine the factory opens none
 * for. It answers the read-only execute's target of that session (`entryReadOnlyTarget` in ./session-target), with
 * core's scrub of every secret of the connection, the connection's own password beside the agent's, a superset of what
 * the session receives: the seed's agent credential where the seed states one and the connection's own otherwise
 * (`agentSessionConnection` in src/lib/db/factory.ts), the tree target of the same entry (`entryTreeTarget`), and its
 * agent reading target (`entryAgentReadingTarget`, under the same scrub), so a run grounds, sends its statements and
 * takes a package's curated readings on the one session. `wait` is a caller's own wait for the open, handed to the
 * factory as it is.
 */
export async function readOnlyStatementSession(
  session: { role: string; idpSubject?: string },
  connection: EngineConnection,
  engine: EngineRecord,
  wait?: OpenWait,
): Promise<{
  readonly statements: ReadOnlyStatementTarget;
  readonly tree: TreeTarget;
  readonly agent: AgentReadingTarget;
}> {
  const entry = await getOrCreateReadOnlyStatementSession(
    connection,
    engine,
    editorExecutionContext(session, connection),
    wait,
  );
  const scrub = connectionTextScrub(connection, undefined, "any");
  return {
    statements: entryReadOnlyTarget(entry, connection, scrub),
    tree: entryTreeTarget(entry, connection),
    agent: entryAgentReadingTarget(entry, connection, scrub),
  };
}

/**
 * The read-only metadata session of `connection`'s engine `engine`, a provider package's:
 * the entry `getOrCreateReadOnlyMetadataSession` answers (src/lib/db/factory.ts), opened
 * through the package under the read-only policy that does not send the model's statements and the session's editor
 * posture, with the session's owner, as the seed's agent credential where the
 * connection states one, refused by name before any open where the factory opens none. It answers the tree target
 * (`entryTreeTarget` in ./session-target), the monitoring target (`entryMonitoringTarget`) and the composed statements
 * target (`entryComposedStatementsTarget`, under core's scrub of every secret of the connection) of that one entry, so
 * agent mode's grounding walk, its curated readings and its composed statistics statements, and MCP's
 * `inspect_schema` (`metadataTarget` in src/lib/mcp/context.ts), read a package engine on one session opened once,
 * never on the editor's, on a connection of either session capacity class. `wait` is a caller's own wait for the open,
 * handed to the factory as it is.
 */
export async function readOnlyMetadataSession(
  session: { role: string; idpSubject?: string },
  connection: EngineConnection,
  engine: EngineRecord,
  wait?: OpenWait,
): Promise<{
  readonly tree: TreeTarget;
  readonly monitoring: MonitoringTarget;
  readonly composed: ComposedStatementsTarget;
}> {
  const entry = await getOrCreateReadOnlyMetadataSession(
    connection,
    engine,
    editorExecutionContext(session, connection),
    wait,
  );
  return {
    tree: entryTreeTarget(entry, connection),
    monitoring: entryMonitoringTarget(entry, connection),
    composed: entryComposedStatementsTarget(entry, connection, connectionTextScrub(connection, undefined, "any")),
  };
}

/** The request fields of an editor route a record may not offer, by the name a refusal gives each. */
type EditorField = "explain" | "database" | "options.unlimited";

/** The not-sent refusal of `field`, a request field `engine`'s record does not offer, facet `console`. */
function fieldNotOffered(engine: EngineRecord, field: EditorField): FacetNotOfferedError {
  const error = new FacetNotOfferedError(
    `This connection's engine does not offer the request field ${field} in this LibreDB Studio, so Studio opened nothing.`,
    undefined,
    "console",
    field,
  );
  markNotSent(error);
  return error;
}

/**
 * The not-sent refusal of an editor statement on an engine whose record does not offer one, facet `console`, operation
 * `editorStatement`: its package's execute serves only the read-only statement session. Only a provider
 * package's record withholds the offer, so the refusal names no provider type.
 */
function editorStatementNotOffered(): FacetNotOfferedError {
  const error = new FacetNotOfferedError(
    "This connection's engine runs no editor statement in this LibreDB Studio: its provider package's execute serves only the read-only statement session agent mode and MCP read through, so Studio opened nothing.",
    undefined,
    "console",
    "editorStatement",
  );
  markNotSent(error);
  return error;
}

/**
 * Refuses an editor statement on an engine whose record does not offer one (`offers.editorStatements`), its package's
 * execute serving only the read-only statement session, first, before any field is read; then the first
 * request field of an editor statement that `engine`'s record does not offer, by name; each before the confirmation
 * gate and any open. The fields are a plan (`explain`), whose statement the engine's declared plan builds or asks by
 * request in the format the record's console target supports, the one a package's record offers; a key-space
 * `database`, which a package engine's record offers where its walk names a numbered database and its grant opens no
 * local file (`EngineOffers.database`); a server-level `catalog`, which only a connection that serves catalog sessions
 * takes, refused on every other by `assertCatalogServed`'s `DatabaseConfigError` (src/lib/db/catalog-scope.ts); and an
 * unbounded page (`options.unlimited`), which Studio writes where the record
 * states `paging`, since a session that writes its own page is sent a
 * bounded one. Each refusal is `FacetNotOfferedError` of facet `console`, its operation `editorStatement` or the field's name,
 * outcome not-sent. The query, multi-query and transaction routes read it after every malformed field's 400: the
 * caller reads `explain` and `database`, and a `catalog` is read here first, so a malformed one answers its 400 before
 * any field is refused. Every editor execute path reads it, the query, multi-query, transaction and profile routes and
 * the VS Code backend's query run, so each refuses an engine whose record offers no editor statement alike;
 * the profile route reads it after the record's column profile offer, asking no plan, database or unbounded
 * page.
 *
 * Answers the record's plan offer (`EngineRecord.plan`) for a request that asks a plan, which the query route builds or
 * asks the plan by, and null for one that asks none.
 *
 * @throws {DatabaseConfigError} For a malformed `catalog`, on an engine whose record offers editor statements, and,
 *   not-sent, for a catalog on a connection that serves no catalog session.
 * @throws {FacetNotOfferedError} Not-sent, for an editor statement the record does not offer, then for the first field
 *   set that the record does not offer.
 */
export function assertEditorFieldsOffered(
  engine: EngineRecord,
  request: {
    /** The resolved connection, whose catalog sessions decide whether a `catalog` is taken. */
    readonly connection: EngineConnection;
    readonly body: Record<string, unknown>;
    readonly explain: boolean;
    readonly database: number | undefined;
    readonly unlimited: boolean;
  },
): ServerPlanOffer | null {
  const { offers } = engine;
  if (!offers.editorStatements) throw editorStatementNotOffered();
  const catalog = requestCatalog(request.body);
  if (request.explain && engine.plan === null) throw fieldNotOffered(engine, "explain");
  if (request.database !== undefined && !offers.database) throw fieldNotOffered(engine, "database");
  if (catalog !== undefined) assertCatalogServed(engine, request.connection, catalog);
  if (request.unlimited && !offers.unboundedPage) throw fieldNotOffered(engine, "options.unlimited");
  return request.explain ? engine.plan : null;
}

/**
 * The monitoring target of `connection`'s metadata session of `engine`, for any record the server serves:
 * the entry `getOrCreateMetadataSession` answers (src/lib/db/factory.ts),
 * opened under the session's editor posture, with the session's owner (`entryMonitoringTarget` in ./session-target): a
 * provider package's session with its declared environment, the connection's own statement
 * timeout and each read counted on the entry. The monitoring and health routes read on it, so neither waits for the
 * editor's statements, except on a connection that serves one session. A catalog's reads run on that catalog's
 * session instead, refused before any open where the connection serves none (`routedEntry`).
 */
export async function metadataMonitoringTarget(
  session: { role: string; idpSubject?: string },
  connection: EngineConnection,
  engine: EngineRecord,
  catalog: string | undefined,
): Promise<MonitoringTarget> {
  const execution = editorExecutionContext(session, connection);
  const routed = await routedEntry(connection, engine, execution, catalog, () =>
    getOrCreateMetadataSession(connection, engine, execution),
  );
  return entryMonitoringTarget(routed.entry, routed.connection);
}

/**
 * The monitoring target of `connection`'s metadata session of `engine` when that session is already open, as
 * `metadataMonitoringTarget` would read it, or null: it opens nothing, and its reads leave the session's idle clock
 * alone (`findCachedMetadataEntry`, `entryLookMonitoringTarget` in ./session-target). Fleet health's auto-refresh
 * reads on it, so an admin page left open never keeps a session from the idle sweep (#3534).
 */
export async function openMetadataMonitoringTarget(
  session: { role: string; idpSubject?: string },
  connection: EngineConnection,
  engine: EngineRecord,
): Promise<MonitoringTarget | null> {
  const entry = await findCachedMetadataEntry(connection, engine, editorExecutionContext(session, connection));
  return entry === null ? null : entryLookMonitoringTarget(entry, connection);
}

/**
 * The monitoring target of `connection`'s editor session of `engine`, for any record the server serves: the entry
 * `getOrCreateEditorSession` answers with no wait of the request's own, opened and read as
 * `metadataMonitoringTarget` reads the metadata session's. The pool statistics route reads on it, since the pool it
 * reports is the editor's; a catalog's, that catalog session's pool (`routedEntry`).
 */
export async function editorMonitoringTarget(
  session: { role: string; idpSubject?: string },
  connection: EngineConnection,
  engine: EngineRecord,
  catalog: string | undefined,
): Promise<MonitoringTarget> {
  const execution = editorExecutionContext(session, connection);
  const routed = await routedEntry(connection, engine, execution, catalog, () =>
    getOrCreateEditorSession(connection, engine, execution),
  );
  return entryMonitoringTarget(routed.entry, routed.connection);
}

/**
 * The maintenance opening of `entry`, the editor's or the metadata session of `engine` for `connection`: a provider
 * package's session, whose opening is its entry's (`packageMaintenanceOpening`).
 */
function maintenanceOpening(connection: EngineConnection, entry: CachedSession): MaintenanceOpening {
  return packageMaintenanceOpening(entry, entry.opened, connection);
}

/**
 * The maintenance opening of `connection`'s editor session of `engine`, for any record the server serves: the entry
 * `getOrCreateEditorSession` answers with no wait of the request's own, opened under the session's editor posture, with the
 * session's owner (`maintenanceOpening`). Every maintenance operation but
 * a kill runs on it, and a preview is read on it. A catalog's runs on that catalog's session instead, refused before
 * any open where the connection serves none (`routedEntry`).
 */
export async function editorMaintenanceOpening(
  session: { role: string; idpSubject?: string },
  connection: EngineConnection,
  engine: EngineRecord,
  catalog: string | undefined,
): Promise<MaintenanceOpening> {
  const execution = editorExecutionContext(session, connection);
  const routed = await routedEntry(connection, engine, execution, catalog, () =>
    getOrCreateEditorSession(connection, engine, execution),
  );
  return maintenanceOpening(routed.connection, routed.entry);
}

/**
 * The maintenance opening of `connection`'s metadata session of `engine`, for
 * any record the server serves: the entry `getOrCreateMetadataSession` answers, opened under the session's editor
 * posture, with the session's owner (`maintenanceOpening`). A kill runs on it,
 * so a kill never waits for a connection the editor's statements hold, except on a connection that serves one session.
 * A catalog's kill runs on that catalog's session instead, refused before any open where the connection serves none
 * (`routedEntry`).
 */
export async function metadataMaintenanceOpening(
  session: { role: string; idpSubject?: string },
  connection: EngineConnection,
  engine: EngineRecord,
  catalog: string | undefined,
): Promise<MaintenanceOpening> {
  const execution = editorExecutionContext(session, connection);
  const routed = await routedEntry(connection, engine, execution, catalog, () =>
    getOrCreateMetadataSession(connection, engine, execution),
  );
  return maintenanceOpening(routed.connection, routed.entry);
}

/**
 * The source target of `connection`'s editor session of `engine`, for any record the server serves: the entry
 * `getOrCreateEditorSession` answers (src/lib/db/factory.ts), opened under the session's editor posture as
 * `editorTarget` opens it, with the same owner and no wait of the request's own (`entrySourceTarget` in
 * ./session-target): a provider package's session with its declared environment, the connection's own statement timeout and each read counted on the entry. The object source route
 * reads one object's source document on it (`handleObjectRequest` in ./object-route). A server-level connection's is
 * its server session's instead, every source read and edit call routed to the session of the catalog its path names
 * first (`serverSourceTarget` in ./session-target).
 */
export async function editorSourceTarget(
  session: { role: string; idpSubject?: string },
  connection: EngineConnection,
  engine: EngineRecord,
): Promise<SourceTarget> {
  const execution = editorExecutionContext(session, connection);
  const level = catalogServerLevel(engine, connection);
  if (level !== null) {
    return serverSourceTarget(await serverEntries(connection, engine, level, execution), connection, engine);
  }
  const entry = await getOrCreateEditorSession(connection, engine, execution);
  return entrySourceTarget(entry, connection);
}

/**
 * The console target of the editor's session an earlier request of `connection` ran on, the editor cache's entry whose
 * frame is `frame`, the key that request resolved (`editorCacheKey` in src/lib/db/factory.ts), or the session of
 * `catalog` under that frame where the request named one, with the connection naming that catalog at the server level
 * its entry was opened at, or null when the cache no longer holds one there (`findCachedEditorEntry`,
 * `findCachedCatalogEntries`). It opens nothing. A provider package's entry answers its session's console target (`entryConsoleTarget`), each call counted on the entry. The
 * transaction route rolls back on it a governed transaction whose owner's credential changed since its `begin`
 * (docs/GOVERNANCE.md#per-user-providers).
 */
export async function cachedEditorConsoleTarget(
  connection: EngineConnection,
  frame: string,
  catalog: string | undefined,
): Promise<ConsoleTarget | null> {
  if (catalog === undefined) {
    const entry = findCachedEditorEntry(connection.id, frame);
    return entry === null ? null : entryConsoleTarget(entry, connection);
  }
  const held = findCachedCatalogEntries(connection.id, frame).find((found) => found.catalog === catalog);
  return held === undefined
    ? null
    : entryConsoleTarget(held.entry, catalogSessionConnection(held.level, connection, catalog));
}
