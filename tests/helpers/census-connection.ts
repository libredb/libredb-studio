import type { DatabaseConnection } from "@/lib/db/types";
import type { DatabaseType } from "@/lib/types";
import { censusOf } from "./engine-census";
import { legacyEngineIds } from "./shipped-engines";

/**
 * One unconnected connection per legacy engine, shared by the provider censuses: each engine's `connection` in its
 * census module (tests/helpers/engine-census/<type-id>.ts), built with the builders of
 * tests/helpers/unconnected-connection.ts, none of which is ever dialled.
 *
 * WHY IT LIVES HERE. `tests/isolated/object-edit-declarations.test.ts` used to import this from
 * `tests/isolated/object-source-declarations.test.ts`, which works but makes a TEST file
 * importable by another one: loading the importer registers the census's own suite a second
 * time. Under one bun process per test file that is nine extra tests, each building every
 * provider through the real `createDatabaseProvider`, run twice and counted twice, so
 * the runner's totals stop matching the suite. Moving the fixture into `tests/helpers/` keeps
 * the single source both censuses need and takes the import out of a test file.
 *
 * `scripts/read-engine-capabilities.ts` reads it too, for `scripts/generate-engine-declarations.ts`, so an engine's
 * census connection is also the connection its committed declaration's explain format and query dialect are read with.
 */

/**
 * One connection per legacy engine (`legacyEngineIds()`), read from each engine's census module. A provider package's
 * engine has no entry: core builds no provider for it.
 *
 * Exhaustiveness is tests/unit/engine-census-modules.test.ts's: every legacy engine has exactly one census module and
 * every module states a connection, so a census cannot skip an engine, and `censusOf` refuses an engine with no module
 * by name when this record is built.
 */
export const CENSUS_CONNECTION: Readonly<Record<string, DatabaseConnection>> = Object.freeze(
  Object.fromEntries(legacyEngineIds().map((id) => [id, censusOf(id).connection])),
);

/**
 * The census connection of `type`, for a caller that holds a `DatabaseType`: the published union also keeps the id of
 * an engine a provider package serves, which has no row here.
 *
 * @throws {Error} Naming `type`, where the bundled catalog serves no engine of that id.
 */
export function censusConnection(type: DatabaseType): DatabaseConnection {
  if (!Object.hasOwn(CENSUS_CONNECTION, type)) {
    throw new Error(`${type} has no census connection: the bundled catalog serves no engine of that id.`);
  }
  return CENSUS_CONNECTION[type];
}
