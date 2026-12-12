import type { ComposedObjectModel, ServerLevel } from "@libredb/provider-sdk/manifest";
import { admitted } from "@/lib/db/admitted";
import { DatabaseConfigError, markNotSent } from "@/lib/db/errors";
import { declaredSessionModel, type EngineConnection, type EngineRecord } from "@/lib/db/server-catalog";
import { quoteTypeId } from "@/lib/db/type-id-sentences";

/*
 * A SERVER-LEVEL CONNECTION: one whose engine states `connection.serverLevel`, the connection field that selects one
 * database of its server and the words of that level (a connection that leaves the field empty reaches every database
 * of its server), whose grant at the choice of database Studio holds (`grants.serverLevelAtCatalogChoice`), and which
 * leaves that field empty and names no connection string, the claim's own condition (`servesCatalogSessions`). Its
 * object model is the declared one with the engine's level above the declared levels (`connectionObjectModel`), and
 * each request that names a catalog runs on a session opened in that database (`getOrCreateCatalogSession` in
 * src/lib/db/factory.ts), the connection with the engine's field set to that catalog (`catalogSessionConnection`).
 * Read off the engine's record, never off a session, and on no engine id and no field name of Studio's own.
 */

/** The id of the level a server-level connection's model states above the declared levels: the server's databases. */
const SERVER_CATALOG_LEVEL_ID = "catalog";

/** The value of the field `field` of `connection`, read as its own property only, or undefined where it has none. */
function ownField(connection: EngineConnection, field: string): unknown {
  return Object.hasOwn(connection, field) ? (connection as Readonly<Record<string, unknown>>)[field] : undefined;
}

/**
 * Whether `connection` of `engine` serves catalog sessions: the record grants a server level at the choice of
 * database, and the connection leaves its field empty and names no connection string.
 */
export function servesCatalogSessions(engine: EngineRecord, connection: EngineConnection): boolean {
  const level = engine.grants.serverLevelAtCatalogChoice;
  return level !== null && !ownField(connection, level.field) && !connection.connectionString;
}

/**
 * `model` with the level `level` names put in front of its container levels, its id `catalog` and its words the
 * engine's, every other member by reference.
 *
 * @throws {Error} A host defect, when `model` states a catalog level already, which admission refuses
 * (`server-level-catalog-declared`).
 */
function serverLevelModel(model: ComposedObjectModel, level: ServerLevel): ComposedObjectModel {
  if (model.containerLevels.some((declared) => declared.id === SERVER_CATALOG_LEVEL_ID)) {
    throw new Error(
      "A server-level engine's object model states a catalog level, which admission refuses (server-level-catalog-declared): a host defect.",
    );
  }
  const catalog = Object.freeze({ id: SERVER_CATALOG_LEVEL_ID, label: level.label, labelPlural: level.labelPlural });
  return Object.freeze({ ...model, containerLevels: Object.freeze([catalog, ...model.containerLevels]) });
}

/**
 * The object model a connection of `engine` answers: the model its declared session states (`declaredSessionModel`),
 * with the engine's server level above its levels where the connection serves catalog sessions, and null where the
 * declaration states none.
 *
 * @throws {Error} A host defect, when the connection serves catalog sessions and the declaration states no model, or a
 * model with a catalog level, each of which admission refuses (`server-level-model-unstated`,
 * `server-level-catalog-declared`).
 */
export function connectionObjectModel(engine: EngineRecord, connection: EngineConnection): ComposedObjectModel | null {
  const model = declaredSessionModel(engine);
  const level = engine.grants.serverLevelAtCatalogChoice;
  if (level === null || !servesCatalogSessions(engine, connection)) return model;
  return serverLevelModel(
    admitted(
      model,
      "server-level-model-unstated",
      `The server-level engine ${quoteTypeId(engine.id)}'s declared session`,
    ),
    level,
  );
}

/**
 * The connection a session in `catalog` opens with: `connection` with the field of `engine`'s granted server level set
 * to that database, every other field as the connection gives it.
 *
 * @throws {Error} A host defect, when `engine`'s record grants no server level: every caller asserts first that the
 * connection serves catalog sessions (`servesCatalogSessions`, `assertCatalogServed`).
 */
export function catalogSessionConnection<C extends EngineConnection>(
  engine: EngineRecord,
  connection: C,
  catalog: string,
): C {
  const level = engine.grants.serverLevelAtCatalogChoice;
  if (level === null) {
    throw new Error(
      `A session in a database of a ${engine.id} connection was asked for, but its record grants no server level: a host defect.`,
    );
  }
  return { ...connection, [level.field]: catalog };
}

/**
 * Refuses `catalog` on `connection` where the connection does not serve catalog sessions (`servesCatalogSessions`),
 * before anything opens: a `DatabaseConfigError` whose sentence names the engine and the catalog, and which names no
 * provider type, as a package engine's refusals do, marked not-sent; it says the connection names its own database
 * where its engine's record grants the server level. Nothing where no catalog is named.
 *
 * @throws {DatabaseConfigError} Not-sent, when a catalog is named on a connection that serves no catalog session.
 */
export function assertCatalogServed(
  engine: EngineRecord,
  connection: EngineConnection,
  catalog: string | undefined,
): void {
  if (catalog === undefined || servesCatalogSessions(engine, connection)) return;
  const refusal = `This ${engine.id} connection runs every request in its own database and cannot run one in "${catalog}"`;
  const error = new DatabaseConfigError(
    engine.grants.serverLevelAtCatalogChoice !== null ? `${refusal}: it names its own database` : refusal,
  );
  markNotSent(error);
  throw error;
}

/**
 * The sentence a run recorded with the database `catalog` on the connection `connectionId` of `engine` is refused in,
 * by its drive (`driveAgentRunOutcome` in src/lib/agent/runtime.ts) and its hand-over
 * (src/app/api/agent/runs/[runId]/handover/route.ts), where that connection no longer serves catalog sessions
 * (`servesCatalogSessions`): its record no longer grants the server level, or the connection now names a database.
 */
export function runCatalogUnresolvedSentence(catalog: string, connectionId: string, engine: EngineRecord): string {
  return `This run reads the database "${catalog}" of connection "${connectionId}", and that connection of ${engine.displayName} no longer reaches every database on its server in this LibreDB Studio, so the run's connection no longer resolves.`;
}

/**
 * The body's `catalog`: the database a request runs in on a server-level connection (#1530). Beside
 * the connection, since a managed one's fields are discarded, and not `database`, which a key-value engine reads as its
 * own field.
 */
export function requestCatalog(body: Record<string, unknown>): string | undefined {
  const catalog = body.catalog;
  if (catalog === undefined) return undefined;
  if (typeof catalog !== "string" || catalog.trim() === "") {
    throw new DatabaseConfigError(`"catalog" must be a non-empty string naming a database`);
  }
  return catalog;
}

/**
 * Refuses a walk over every container of a server-level connection (#1530): it would open a session in every database.
 * It reads the tree target's `wholeServer` (src/lib/api/session-target.ts), the engine id of a server-level connection's
 * target (`serverTreeTarget`) and null for every other, and names that engine as a package engine's refusals do, with
 * no provider type.
 *
 * @throws {DatabaseConfigError} Not-sent, for a server-level connection's target.
 */
export function assertNotWholeServer(target: { wholeServer(): string | null }): void {
  const engine = target.wholeServer();
  if (engine === null) return;
  const error = new DatabaseConfigError(
    `This ${engine} connection reaches every database on its server: name the containers to read`,
  );
  markNotSent(error);
  throw error;
}
