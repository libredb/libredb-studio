import type { DatabaseConnection } from "@/lib/db/types";
import type { DatabaseType } from "@/lib/types";
import { censusOf } from "./engine-census";
import { legacyEngineIds } from "./shipped-engines";

/**
 * One unconnected connection per legacy engine, shared by the provider censuses: each engine's `connection` in its
 * census module (tests/helpers/engine-census/<type-id>.ts), built with the builders of
 * tests/helpers/unconnected-connection.ts, none of which is ever dialled.
 *
 * WHY IT LIVES HERE. The legacy fleet's edit census used to import this from its source census, which works but makes
 * a TEST file importable by another one: loading the importer registers the census's own suite a second time. Moving
 * the fixture into `tests/helpers/` took the import out of a test file. Both censuses left with LibreDB, the last legacy
 * engine (#3182).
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
 * The census connection of `type`, the one way a test reads a single engine's census connection: a literal read of
 * the record above answers undefined once its engine has moved out, where this refuses it by name.
 * tests/unit/engine-census-modules.test.ts holds that no test reads the record by a literal engine id.
 *
 * @throws {Error} Naming `type`, where no census module states it (`censusOf`): the published union also keeps the
 * id of an engine a provider package serves, which has none.
 */
export function censusConnection(type: DatabaseType): DatabaseConnection {
  return censusOf(type).connection;
}
