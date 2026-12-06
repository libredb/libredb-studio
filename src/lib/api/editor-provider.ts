import { editorExecutionContext } from "@/lib/api/execution-context";
import { requestCatalog } from "@/lib/db/catalog-scope";
import {
  type CachedSession,
  findCachedEditorEntry,
  getOrCreateEditorSession,
  getOrCreateMetadataSession,
  getOrCreateReadOnlyMetadataSession,
  getOrCreateReadOnlyStatementSession,
} from "@/lib/db/factory";
import { type DeclaredFacet, FacetNotOfferedError, markNotSent } from "@/lib/db/errors";
import { connectionTextScrub } from "@/lib/db/operations/provider-text";
import type { EngineConnection, EngineRecord } from "@/lib/db/server-catalog";
import {
  type AgentReadingTarget,
  type ComposedStatementsTarget,
  type ConsoleTarget,
  entryAgentReadingTarget,
  entryComposedStatementsTarget,
  entryConsoleTarget,
  entryMonitoringTarget,
  entryReadOnlyTarget,
  entrySourceTarget,
  entryTreeTarget,
  type MaintenanceOpening,
  type MonitoringTarget,
  packageMaintenanceOpening,
  type ReadOnlyStatementTarget,
  type SessionTarget,
  type TreeTarget,
} from "@/lib/api/session-target";
import { HostDefectError } from "@/lib/provider-host/access";
import type { ObjectsSession } from "@/lib/provider-host/core/objects";
import type { OpenWait } from "@/lib/provider-host/core/open-once";

/**
 * The one place a route decides how an editor request opens, so no route opens a session under another posture or
 * skips the catalog check. Under governance every session is the caller's own: the session's `idpSubject` reaches the
 * execution context as its owner (docs/GOVERNANCE.md#per-user-providers). `editorTarget` below is how
 * `POST /api/db/query`, `POST /api/db/multi-query`, `POST /api/db/transaction` and `POST /api/db/profile` open every
 * engine, as `metadataTreeTarget` decides the object tree's session of any record, `editorSourceTarget` the object
 * source read's, `metadataMonitoringTarget` and `editorMonitoringTarget` the monitoring reads' sessions of any record,
 * and `editorMaintenanceOpening` and `metadataMaintenanceOpening` the maintenance requests' sessions of any record, the
 * metadata session for the kill that must not wait for the editor's statements. The cancel, which acts on the whole
 * connection rather than in one database and finds a statement in whichever session runs it, opens through
 * `editorConsoleTarget` below, with no catalog.
 */

/**
 * What one editor statement runs on, for any record the server serves: the editor's session of `engine` for
 * `connection` in the provider factory's editor cache (`getOrCreateEditorSession` in src/lib/db/factory.ts), opened
 * under the session's editor posture, with the session's owner, answered as its entry's console target
 * (`entryConsoleTarget` in ./session-target), as `editorConsoleTarget` reads it: its declared environment, each call counted on the entry, and the connection's own statement timeout. `wait` is
 * the request's own wait for the open (`openWithinBudget` in src/lib/api/editor-query.ts), handed to the factory as it
 * is.
 * `POST /api/db/query`, `POST /api/db/multi-query`, `POST /api/db/transaction` and `POST /api/db/profile` open every
 * engine through it.
 *
 * @throws {HostDefectError} Studio's own defect, when a provider package's session is handed a catalog: the query,
 *   multi-query, transaction and profile routes refuse a catalog for an engine whose record offers none before any
 *   open. Its one refusal is the request's `catalog` field not honoured, a rule whose author is Studio
 *   (`isStudioFailure` in src/lib/api/package-errors.ts), so the route answers it as Studio's own internal error, never
 *   as the package's.
 */
export async function editorTarget(
  session: { role: string; idpSubject?: string },
  connection: EngineConnection,
  engine: EngineRecord,
  catalog: string | undefined,
  wait?: OpenWait,
): Promise<ConsoleTarget> {
  const entry = await getOrCreateEditorSession(connection, engine, editorExecutionContext(session, connection), wait);
  assertNoSessionCatalog(catalog);
  return entryConsoleTarget(entry, connection);
}

/**
 * Refuses `catalog` handed with a provider package's session, which serves no catalog session, as Studio's own defect:
 * every caller refuses a catalog before any open (`assertCatalogOffered`, which `assertEditorFieldsOffered` reads on the
 * query, multi-query, transaction and profile routes), so a catalog reaches a package's session only through a caller
 * that skipped that check. Its one refusal is the
 * request's `catalog` field not honoured, a rule whose author is Studio (`isStudioFailure` in
 * src/lib/api/package-errors.ts), so a route answers it as Studio's own internal error, never as the package's, and
 * never ignores the catalog.
 *
 * @throws {HostDefectError} When `catalog` is named.
 */
function assertNoSessionCatalog(catalog: string | undefined): void {
  if (catalog !== undefined) {
    throw new HostDefectError([{ rule: "request-field-not-honoured", pointer: "/catalog", name: "catalog" }]);
  }
}

/**
 * The console target of `connection`'s editor session of `engine`, for any record the server serves: the entry
 * `getOrCreateEditorSession` answers (src/lib/db/factory.ts), opened under the session's editor posture, with the
 * session's owner, and with no catalog, since a cancel acts on the whole connection (`entryConsoleTarget` in
 * ./session-target): a provider package's session with its declared environment and each call counted on the entry. `wait` is the
 * request's own wait for the open (`openWithinBudget` in src/lib/api/editor-query.ts), handed to the factory as it is.
 * `POST /api/db/cancel` opens through it, so a cancel finds the run on the editor's session the run's own request
 * opened; where none is cached it opens one, which finds no run.
 */
export async function editorConsoleTarget(
  session: { role: string; idpSubject?: string },
  connection: EngineConnection,
  engine: EngineRecord,
  wait?: OpenWait,
): Promise<ConsoleTarget> {
  const entry = await getOrCreateEditorSession(connection, engine, editorExecutionContext(session, connection), wait);
  return entryConsoleTarget(entry, connection);
}

/**
 * The tree target of `connection`'s metadata session of `engine`, for any record the server serves
 * (docs/providers/CONTRACT.md, clause C-66): the entry `getOrCreateMetadataSession` answers (src/lib/db/factory.ts), opened under the
 * session's editor posture, with the session's owner (`entryTreeTarget` in ./session-target): a provider package's
 * session with its declared environment, the connection's own statement timeout and each read counted on the entry. The six tree
 * routes read the object tree on it (`handleObjectRequest` in ./object-route), so a tree read never waits for the
 * editor's statements, except on a connection that serves one session. `wait` is a caller's own wait for the open,
 * handed to the factory as it is; the routes hand none.
 */
export async function metadataTreeTarget(
  session: { role: string; idpSubject?: string },
  connection: EngineConnection,
  engine: EngineRecord,
  wait?: OpenWait,
): Promise<TreeTarget> {
  const entry = await getOrCreateMetadataSession(connection, engine, editorExecutionContext(session, connection), wait);
  return entryTreeTarget(entry, connection);
}

/**
 * The read-only statement session of `connection`'s engine `engine`, a provider package's (docs/providers/CONTRACT.md,
 * clauses C-78 and C-109): the entry `getOrCreateReadOnlyStatementSession` answers (src/lib/db/factory.ts), opened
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
 * The read-only metadata session of `connection`'s engine `engine`, a provider package's (docs/providers/CONTRACT.md,
 * clauses C-66 and C-109): the entry `getOrCreateReadOnlyMetadataSession` answers (src/lib/db/factory.ts), opened
 * through the package under the read-only policy that does not send the model's statements and the session's editor
 * posture, with the session's owner, as the seed's agent credential where the
 * connection states one, refused by name before any open where the factory opens none. It answers the tree target
 * (`entryTreeTarget` in ./session-target), the monitoring target (`entryMonitoringTarget`) and the composed statements
 * target (`entryComposedStatementsTarget`, under core's scrub of every secret of the connection) of that one entry, so
 * agent mode's grounding walk, its curated readings and its composed statistics statements (clause M-69), and MCP's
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

/**
 * Refuses `catalog` before any open, since no provider package's engine offers a catalog session:
 * `FacetNotOfferedError` of `facet`, the route's, naming the catalog, outcome not-sent.
 *
 * @throws {FacetNotOfferedError} Not-sent, when a catalog is named.
 */
function assertCatalogOffered(catalog: string | undefined, facet: DeclaredFacet): void {
  if (catalog === undefined) return;
  const error = new FacetNotOfferedError(
    "This connection's engine offers no catalog session in this LibreDB Studio, so Studio opened nothing.",
    undefined,
    facet,
    "catalog",
  );
  markNotSent(error);
  throw error;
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
 * `editorStatement`: its package's execute serves only the read-only statement session (clause C-118). Only a provider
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
 * execute serving only the read-only statement session (clause C-118), first, before any field is read; then the first
 * request field of an editor statement that `engine`'s record does not offer, by name; each before the confirmation
 * gate and any open. The fields are a plan (`explain`), whose statement the strategy of the format the record's console
 * target supports builds, the one a package's record offers (docs/providers/CONTRACT.md, clause M-48); a key-space
 * `database`, which a package engine's record offers where its walk names a numbered database and its grant opens no
 * local file (`EngineOffers.database`); a server-level `catalog`, which no package's engine offers, in
 * `assertCatalogOffered`'s sentence; and an unbounded page (`options.unlimited`), which Studio writes where the record
 * states `paging` (docs/providers/CONTRACT.md, clause S-25), since a session that writes its own page is sent a
 * bounded one (clause C-16). Each refusal is `FacetNotOfferedError` of facet `console`, its operation `editorStatement` or the field's name,
 * outcome not-sent. The query, multi-query and transaction routes read it after every malformed field's 400: the
 * caller reads `explain` and `database`, and a `catalog` is read here first, so a malformed one answers its 400 before
 * any field is refused. Every editor execute path reads it, the query, multi-query, transaction and profile routes and
 * the VS Code backend's query run, so each refuses an engine whose record offers no editor statement alike (clause
 * C-107); the profile route reads it after the record's column profile offer, asking no plan, database or unbounded
 * page.
 *
 * @throws {DatabaseConfigError} For a malformed `catalog`, on an engine whose record offers editor statements.
 * @throws {FacetNotOfferedError} Not-sent, for an editor statement the record does not offer, then for the first field
 *   set that the record does not offer.
 */
export function assertEditorFieldsOffered(
  engine: EngineRecord,
  request: {
    readonly body: Record<string, unknown>;
    readonly explain: boolean;
    readonly database: number | undefined;
    readonly unlimited: boolean;
  },
): void {
  const { offers } = engine;
  if (!offers.editorStatements) throw editorStatementNotOffered();
  const catalog = requestCatalog(request.body);
  if (request.explain && !offers.explain) throw fieldNotOffered(engine, "explain");
  if (request.database !== undefined && !offers.database) throw fieldNotOffered(engine, "database");
  assertCatalogOffered(catalog, "console");
  if (request.unlimited && !offers.unboundedPage) throw fieldNotOffered(engine, "options.unlimited");
}

/**
 * The monitoring target of `connection`'s metadata session of `engine`, for any record the server serves
 * (docs/providers/CONTRACT.md, clause C-66): the entry `getOrCreateMetadataSession` answers (src/lib/db/factory.ts),
 * opened under the session's editor posture, with the session's owner (`entryMonitoringTarget` in ./session-target): a
 * provider package's session with its declared environment, the connection's own statement
 * timeout and each read counted on the entry. The monitoring and health routes read on it, so neither waits for the
 * editor's statements, except on a connection that serves one session. A catalog is refused before any open
 * (`assertCatalogOffered`).
 */
export async function metadataMonitoringTarget(
  session: { role: string; idpSubject?: string },
  connection: EngineConnection,
  engine: EngineRecord,
  catalog: string | undefined,
): Promise<MonitoringTarget> {
  assertCatalogOffered(catalog, "monitoring");
  const entry = await getOrCreateMetadataSession(connection, engine, editorExecutionContext(session, connection));
  return entryMonitoringTarget(entry, connection);
}

/**
 * The monitoring target of `connection`'s editor session of `engine`, for any record the server serves: the entry
 * `getOrCreateEditorSession` answers with no wait of the request's own, opened and read as
 * `metadataMonitoringTarget` reads the metadata session's. The pool statistics route reads on it, since the pool it
 * reports is the editor's. A catalog is refused before any open (`assertCatalogOffered`).
 */
export async function editorMonitoringTarget(
  session: { role: string; idpSubject?: string },
  connection: EngineConnection,
  engine: EngineRecord,
  catalog: string | undefined,
): Promise<MonitoringTarget> {
  assertCatalogOffered(catalog, "monitoring");
  const entry = await getOrCreateEditorSession(connection, engine, editorExecutionContext(session, connection));
  return entryMonitoringTarget(entry, connection);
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
 * a kill runs on it, and a preview is read on it. A catalog is refused before any open (`assertCatalogOffered`).
 */
export async function editorMaintenanceOpening(
  session: { role: string; idpSubject?: string },
  connection: EngineConnection,
  engine: EngineRecord,
  catalog: string | undefined,
): Promise<MaintenanceOpening> {
  assertCatalogOffered(catalog, "maintenance");
  const entry = await getOrCreateEditorSession(connection, engine, editorExecutionContext(session, connection));
  return maintenanceOpening(connection, entry);
}

/**
 * The maintenance opening of `connection`'s metadata session of `engine` (docs/providers/CONTRACT.md, clause C-66), for
 * any record the server serves: the entry `getOrCreateMetadataSession` answers, opened under the session's editor
 * posture, with the session's owner (`maintenanceOpening`). A kill runs on it,
 * so a kill never waits for a connection the editor's statements hold, except on a connection that serves one session.
 * A catalog is refused before any open (`assertCatalogOffered`).
 */
export async function metadataMaintenanceOpening(
  session: { role: string; idpSubject?: string },
  connection: EngineConnection,
  engine: EngineRecord,
  catalog: string | undefined,
): Promise<MaintenanceOpening> {
  assertCatalogOffered(catalog, "maintenance");
  const entry = await getOrCreateMetadataSession(connection, engine, editorExecutionContext(session, connection));
  return maintenanceOpening(connection, entry);
}

/**
 * The source target of `connection`'s editor session of `engine`, for any record the server serves: the entry
 * `getOrCreateEditorSession` answers (src/lib/db/factory.ts), opened under the session's editor posture as
 * `editorTarget` opens it, with the same owner and no wait of the request's own (`entrySourceTarget` in
 * ./session-target): a provider package's session with its declared environment, the connection's own statement timeout and each read counted on the entry. The object source route
 * reads one object's source document on it (`handleObjectRequest` in ./object-route).
 */
export async function editorSourceTarget(
  session: { role: string; idpSubject?: string },
  connection: EngineConnection,
  engine: EngineRecord,
): Promise<SessionTarget<ObjectsSession>> {
  const entry = await getOrCreateEditorSession(connection, engine, editorExecutionContext(session, connection));
  return entrySourceTarget(entry, connection);
}

/**
 * The console target of the editor's session an earlier request of `connection` ran on, the editor cache's entry whose
 * frame is `frame`, the key that request resolved (`editorCacheKey` in src/lib/db/factory.ts), or null when the cache
 * no longer holds one there (`findCachedEditorEntry`). It opens nothing. A provider package's entry answers its session's console target (`entryConsoleTarget`), each call counted on the entry. The
 * transaction route rolls back on it a governed transaction whose owner's credential changed since its `begin`
 * (docs/GOVERNANCE.md#per-user-providers).
 *
 * @throws {HostDefectError} Studio's own defect, when a provider package's entry is handed a catalog
 *   (`assertNoSessionCatalog`): the route refuses a catalog its record does not offer before the begin it rolls back.
 */
export async function cachedEditorConsoleTarget(
  connection: EngineConnection,
  frame: string,
  catalog: string | undefined,
): Promise<ConsoleTarget | null> {
  const entry = findCachedEditorEntry(connection.id, frame);
  if (entry === null) return null;
  assertNoSessionCatalog(catalog);
  return entryConsoleTarget(entry, connection);
}
