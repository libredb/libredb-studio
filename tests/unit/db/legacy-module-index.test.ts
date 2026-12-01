/**
 * The legacy module index (scripts/legacy-module-index.ts): the engine facets table and the migration DDL function
 * table read their rows from the modules `bun run engines:generate` writes from the declarations and the file paths of
 * the provider directory, so a legacy engine's move reruns the generator and edits neither table.
 *
 * Held here: the two tables' own modules import no provider module; each generated module imports types and the
 * provider modules of its legacy engines, and nothing else; and no engine row of the migration DDL function table binds
 * a shared function, since a declaration names a shared function by its vocabulary name. The generated modules' bytes
 * and the placement rule are held in tests/unit/db/engine-catalog.test.ts.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { admittedDeclarations } from "../../../scripts/generate-engine-catalog";
import {
  LEGACY_ENGINE_FACETS_MODULE,
  LEGACY_MIGRATION_DDL_MODULE,
  projectLegacyModules,
  providerFiles,
} from "../../../scripts/legacy-module-index";
import { MIGRATION_DDL_FUNCTIONS } from "@/lib/db/migration-ddl";
import { inwardImports, moduleSpecifiers } from "../lib/db/provider-imports/scan";

const ROOT = path.resolve(import.meta.dir, "../../..");
const TABLES = ["src/lib/db/engine-facets/index.ts", "src/lib/db/migration-ddl/index.ts"];

/** Each import declaration of `file`: its specifier, and whether the compiler erases it. */
function importDeclarations(file: string): { readonly specifier: string; readonly typeOnly: boolean }[] {
  const source = ts.createSourceFile(file, readFileSync(path.join(ROOT, file), "utf8"), ts.ScriptTarget.Latest, true);
  return source.statements.filter(ts.isImportDeclaration).map((statement) => ({
    specifier: (statement.moduleSpecifier as ts.StringLiteral).text,
    typeOnly: statement.importClause?.isTypeOnly === true,
  }));
}

describe("the engine facets and migration DDL tables, read from the legacy module index", () => {
  test("the engine facets table and the migration DDL function table import no provider module", () => {
    const files = providerFiles(ROOT);
    const listed = new Set([...files, ...TABLES]);
    const texts = TABLES.map((file) => ({ path: file, text: readFileSync(path.join(ROOT, file), "utf8") }));

    expect(inwardImports(texts, listed)).toEqual([]);
    // The scanner answers a pair for a planted import of a provider module, so the empty answer is no blind spot.
    const planted = { path: TABLES[0], text: `import { X } from "@/${files[0].slice("src/".length, -".ts".length)}";` };
    expect(inwardImports([planted], listed)).toHaveLength(1);
  });

  test("a legacy module index module imports types and its legacy engines' provider modules, and nothing else", () => {
    const index = projectLegacyModules(admittedDeclarations(), providerFiles(ROOT));
    const expected = {
      [LEGACY_ENGINE_FACETS_MODULE]: index.engineFacets.map(({ specifier }) => specifier),
      [LEGACY_MIGRATION_DDL_MODULE]: [
        ...new Set(
          Object.values(index.migrationDdl)
            .flat()
            .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
            .map(({ specifier }) => specifier),
        ),
      ],
    };
    for (const [generated, specifiers] of Object.entries(expected)) {
      const declarations = importDeclarations(generated);
      expect(specifiers.length).toBeGreaterThan(0);
      expect({
        generated,
        values: declarations.filter(({ typeOnly }) => !typeOnly).map(({ specifier }) => specifier),
      }).toEqual({ generated, values: specifiers });
      // Every specifier the compiler reads, dynamic imports and require calls included, is one of the declarations.
      expect(moduleSpecifiers(readFileSync(path.join(ROOT, generated), "utf8")).sort()).toEqual(
        declarations.map(({ specifier }) => specifier).sort(),
      );
    }
  });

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
