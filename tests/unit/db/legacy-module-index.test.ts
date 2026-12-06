/**
 * The legacy module index (scripts/legacy-module-index.ts): the engine facets table and the migration DDL function
 * table read their rows from the modules `bun run engines:generate` writes from the declarations and the file paths of
 * the provider directory, so a legacy engine's move reruns the generator and edits neither table.
 *
 * Held here: no engine row of the migration DDL function table binds a shared function, since a declaration names a
 * shared function by its vocabulary name. The generated modules' bytes and the placement rule are held in
 * tests/unit/db/engine-catalog.test.ts.
 */
import { describe, expect, test } from "bun:test";
import { MIGRATION_DDL_FUNCTIONS } from "@/lib/db/migration-ddl";

describe("the engine facets and migration DDL tables, read from the legacy module index", () => {
  // "the engine facets table and the migration DDL function table import no provider module" read the files of the
  // legacy provider directory, src/lib/db/providers, which left the repository with its last files in M18a (#3204).

  // "a legacy module index module imports types and its legacy engines' provider modules, and nothing else" read the
  // legacy engines' provider modules the index imports: none is left since LibreDB, the last, moved into its provider
  // package (#3182), and the index goes with the legacy machinery in M18a (backlog PP398).

  test("no engine row of Studio's migration DDL function table binds a shared function: a declaration names a shared function by its vocabulary name", () => {
    const shared = new Set<unknown>(
      Object.values(MIGRATION_DDL_FUNCTIONS.shared).flatMap((slot) => Object.values(slot)),
    );
    expect(shared.size).toBeGreaterThan(0);

    const bindingShared = Object.entries(MIGRATION_DDL_FUNCTIONS)
      .filter(([kind]) => kind !== "shared")
      .flatMap(([kind, table]) =>
        Object.entries(table as Readonly<Record<string, Readonly<Record<string, unknown>>>>).flatMap(([id, slots]) =>
          Object.entries(slots)
            .filter(([, bound]) => shared.has(bound))
            .map(([name]) => `${kind} ${id} ${name}`),
        ),
      );
    expect(bindingShared).toEqual([]);
  });
});
