import type { ContainerLevel, ObjectModel } from "@libredb/provider-sdk/manifest";
import { DatabaseConfigError, markNotSent } from "@/lib/db/errors";
import { declaredSessionModel, type EngineConnection, type EngineRecord } from "@/lib/db/server-catalog";

/*
 * A SERVER-LEVEL CONNECTION: one whose engine states `connection.serverLevelWithoutDatabase` (a connection that names
 * no database reaches every database of its server), whose grant at the choice of database Studio holds
 * (`grants.serverLevelAtCatalogChoice`), and which names no database and no connection string, the claim's own
 * condition (`servesCatalogSessions`). Its object model is the declared one with a Database level above the declared
 * levels (`connectionObjectModel`), and each request that names a catalog runs on a session opened in that database
 * (`getOrCreateCatalogSession` in src/lib/db/factory.ts), the connection naming that catalog
 * (`catalogSessionConnection`). Read off the engine's record, never off a session, and on no engine id.
 */

/**
 * Whether `connection` of `engine` serves catalog sessions: the record grants the server level at the choice of
 * database, and the connection names no database and no connection string.
 */
export function servesCatalogSessions(engine: EngineRecord, connection: EngineConnection): boolean {
  return engine.grants.serverLevelAtCatalogChoice && !connection.database && !connection.connectionString;
}

/**
 * The level a server-level connection's model states above the declared levels: the server's databases, the level the
 * claim names ("every database of the server").
 */
const SERVER_CATALOG_LEVEL: ContainerLevel = Object.freeze({
  id: "catalog",
  label: "Database",
  labelPlural: "Databases",
});

/**
 * `model` with `SERVER_CATALOG_LEVEL` put in front of its container levels, every other member by reference.
 *
 * @throws {Error} A host defect, when `model` states a catalog level already, which admission refuses
 * (`server-level-catalog-declared`).
 */
function serverLevelModel(model: ObjectModel): ObjectModel {
  if (model.containerLevels.some((level) => level.id === SERVER_CATALOG_LEVEL.id)) {
    throw new Error(
      "A server-level engine's object model states a catalog level, which admission refuses (server-level-catalog-declared): a host defect.",
    );
  }
  return Object.freeze({ ...model, containerLevels: Object.freeze([SERVER_CATALOG_LEVEL, ...model.containerLevels]) });
}

/**
 * The object model a connection of `engine` answers: the model its declared session states (`declaredSessionModel`),
 * with the Database level above its levels where the connection serves catalog sessions, and null where the
 * declaration states none.
 *
 * @throws {Error} A host defect, when the connection serves catalog sessions and the declaration states no model, or a
 * model with a catalog level, each of which admission refuses (`server-level-model-unstated`,
 * `server-level-catalog-declared`).
 */
export function connectionObjectModel(engine: EngineRecord, connection: EngineConnection): ObjectModel | null {
  const model = declaredSessionModel(engine);
  if (!servesCatalogSessions(engine, connection)) return model;
  if (model === null) {
    throw new Error(
      "A server-level engine's declared session states no object model, which admission refuses (server-level-model-unstated): a host defect.",
    );
  }
  return serverLevelModel(model);
}

/** The connection a session in `catalog` opens with: `connection` naming that database. */
export function catalogSessionConnection<C extends EngineConnection>(connection: C, catalog: string): C {
  return { ...connection, database: catalog };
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
    engine.grants.serverLevelAtCatalogChoice ? `${refusal}: it names its own database` : refusal,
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
 * the connection, since a managed one's fields are discarded, and not `database`, which is Redis's.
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
