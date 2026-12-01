import type { BundledEngineId } from "@/lib/db/engine-catalog/catalog.generated";
import { LEGACY_ENGINE_FACETS } from "@/lib/db/engine-catalog/legacy-engine-facets.generated";
import { typeIdRow } from "@/lib/db/type-id";
import type { EngineFacets } from "./types";

/**
 * What each engine offers, one row per bundled engine, each declared beside its provider (FND-4) and imported by the
 * legacy module index, src/lib/db/engine-catalog/legacy-engine-facets.generated.ts, which `bun run engines:generate`
 * writes from the declarations and the file paths of the provider directory (scripts/legacy-module-index.ts), so this
 * module imports no provider module. The generated record is typed over the bundled ids, `BundledEngineId`, so a
 * missing id and a row for an engine no longer bundled are each a compile error there, the generator refuses by name a
 * declaration whose facets module is missing, and a row missing a panel, its maintenance list or its editor binding is
 * a compile error in its own module, so a new engine cannot ship without stating each monitoring panel as offered or
 * not, the maintenance operations it offers and its editor binding. Each engine's declaration authors the same
 * monitoring and maintenance and states the same query language, query dialect and explain format, and
 * tests/unit/db/engine-facets/census.test.ts holds each row equal to them.
 */
export const ENGINE_FACETS: Readonly<Record<BundledEngineId, EngineFacets>> = LEGACY_ENGINE_FACETS;

/**
 * The row of a connection's type, read through `typeIdRow`, so any value that is not a type id is refused by name and
 * a prototype key never reaches an `Object.prototype` member.
 *
 * @throws {UnknownProviderError} When `type` is absent, not text, or names no provider.
 */
export function engineFacetsFor(type: unknown): EngineFacets {
  return typeIdRow(ENGINE_FACETS, type);
}
