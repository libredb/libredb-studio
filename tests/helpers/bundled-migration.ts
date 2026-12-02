/**
 * The migration of a bundled engine by its type id, as the schema diff panel writes it: through the engine's served
 * entry in the browser's copy of the bundled catalog (`bundledGeneratorCatalog`, ./generator-engine), never by type, so
 * a test naming a bundled engine reads the path a provider package's engine reads. Undefined is no connection.
 */
import type { SchemaDiff } from "@/lib/schema-diff/types";
import { generateMigrationSQL as generateFromEngine } from "@/lib/schema-diff/migration-generator";
import { generatorEngine } from "./generator-engine";

/**
 * `diff`'s migration for the bundled engine `type`, or for no connection when undefined.
 *
 * @throws {Error} Naming `type`, where the bundled catalog serves no such engine.
 */
export function generateMigrationSQL(diff: SchemaDiff, type: string | undefined): string {
  return generateFromEngine(diff, type === undefined ? undefined : generatorEngine(type));
}
