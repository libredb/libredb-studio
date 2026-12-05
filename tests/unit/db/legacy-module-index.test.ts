/**
 * The legacy module index (scripts/legacy-module-index.ts): the engine facets table and the migration DDL function
 * table read their rows from the modules `bun run engines:generate` writes from the declarations and the file paths of
 * the provider directory, so a legacy engine's move reruns the generator and edits neither table.
 *
 * Held here: the two tables' own modules import no provider module; each generated module imports types and the
 * provider modules of its legacy engines, and nothing else; and no engine row of the migration DDL function table binds
 * a shared function, since a declaration names a shared function by its vocabulary name. The generated modules' bytes
 * and the placement rule are held in tests/unit/db/engine-catalog.test.ts.
 *
 * The agent engine registries read theirs the same way: the server and client registries of
 * src/lib/agent/languages/engines/ import no engine module, the generated server overlay module imports its type and
 * each legacy engine's agent leg, and the generated client overlay module imports a type alone. So do the agent
 * language registries: none imports a module language's own module, each generated language module imports its types
 * and exactly its languages' modules of its kind, and the families module imports types alone.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { admittedDeclarations } from "../../../scripts/generate-engine-catalog";
import {
  AGENT_LANGUAGES_DIRECTORY,
  agentLanguageFiles,
  FAMILY_LANGUAGE,
  LEGACY_CLIENT_OVERLAYS_MODULE,
  LEGACY_ENGINE_FACETS_MODULE,
  LEGACY_LANGUAGE_CLIENT_PACKS_MODULE,
  LEGACY_LANGUAGE_EXECUTIONS_MODULE,
  LEGACY_LANGUAGE_FAMILIES_MODULE,
  LEGACY_LANGUAGE_MCP_FACETS_MODULE,
  LEGACY_LANGUAGE_SERVER_PACKS_MODULE,
  LEGACY_MIGRATION_DDL_MODULE,
  LEGACY_SERVER_OVERLAYS_MODULE,
  projectLegacyAgentOverlays,
  projectLegacyLanguages,
  projectLegacyModules,
  providerFiles,
} from "../../../scripts/legacy-module-index";
import { DEFAULT_STATEMENT_LANGUAGE } from "@/lib/agent/languages/client";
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
    expect(expected[LEGACY_ENGINE_FACETS_MODULE].length).toBeGreaterThan(0);
    // No legacy engine holds a migration DDL module of its own since DuckDB's move into its provider package, so that
    // index imports none (backlog PP398).
    expect(expected[LEGACY_MIGRATION_DDL_MODULE]).toEqual([]);
    for (const [generated, specifiers] of Object.entries(expected)) {
      const declarations = importDeclarations(generated);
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

describe("the agent engine registries, read from the legacy agent overlay modules", () => {
  const REGISTRIES = {
    "src/lib/agent/languages/engines/server.ts": "./legacy-server-overlays.generated",
    "src/lib/agent/languages/engines/client.ts": "./legacy-client-overlays.generated",
  };

  test("the agent engine registries import no engine module: each reads its rows from its generated module", () => {
    // An engine module is one under a language's engines directory, `src/lib/agent/languages/<language>/engines/`,
    // reached by an alias or a relative specifier.
    const engineModule = (registry: string, specifier: string): boolean => {
      const resolved = specifier.startsWith("@/")
        ? `src/${specifier.slice("@/".length)}`
        : path.posix.join(path.posix.dirname(registry), specifier);
      return /^src\/lib\/agent\/languages\/[^/]+\/engines\//.test(resolved);
    };
    expect(engineModule("src/lib/agent/languages/engines/server.ts", "../sql/engines/postgres")).toBe(true);
    for (const [registry, generated] of Object.entries(REGISTRIES)) {
      const specifiers = moduleSpecifiers(readFileSync(path.join(ROOT, registry), "utf8"));
      expect({ registry, engineModules: specifiers.filter((specifier) => engineModule(registry, specifier)) }).toEqual({
        registry,
        engineModules: [],
      });
      expect(specifiers).toContain(generated);
    }
  });

  test("the generated server overlay module imports its type and exactly its legacy engines' leg modules, and the client overlay module a type only", () => {
    const index = projectLegacyAgentOverlays(admittedDeclarations(), agentLanguageFiles(ROOT));
    expect(index.server.length).toBeGreaterThan(0);
    for (const [generated, legs] of [
      [LEGACY_SERVER_OVERLAYS_MODULE, index.server.map(({ specifier }) => specifier)],
      [LEGACY_CLIENT_OVERLAYS_MODULE, []],
    ] as const) {
      const declarations = importDeclarations(generated);
      expect({
        generated,
        values: declarations.filter(({ typeOnly }) => !typeOnly).map(({ specifier }) => specifier),
        types: declarations.filter(({ typeOnly }) => typeOnly).map(({ specifier }) => specifier),
      }).toEqual({ generated, values: [...legs], types: ["@/lib/agent/languages/pack"] });
      // Every specifier the compiler reads, dynamic imports and require calls included, is one of the declarations.
      expect(moduleSpecifiers(readFileSync(path.join(ROOT, generated), "utf8")).sort()).toEqual(
        declarations.map(({ specifier }) => specifier).sort(),
      );
    }
  });
});

describe("the agent language registries, read from the legacy language modules", () => {
  /** The registries a module language's move used to edit, which read its rows from the generated modules. */
  const REGISTRIES = [
    "src/lib/agent/languages/client.ts",
    "src/lib/agent/languages/index.ts",
    "src/lib/agent/languages/mcp.ts",
    "src/lib/agent/languages/pack.ts",
    "src/lib/agent/languages/server.ts",
    "src/lib/agent/agent-manifest.ts",
    "src/components/agent/ConsentCard.tsx",
  ];

  /** The module language directory `specifier` of `file` resolves into, or null: `engines` and `sql` are none. */
  const languageModuleOf = (file: string, specifier: string): string | null => {
    const resolved = specifier.startsWith("@/")
      ? `src/${specifier.slice("@/".length)}`
      : specifier.startsWith(".")
        ? path.posix.join(path.posix.dirname(file), specifier)
        : specifier;
    const match = new RegExp(`^${AGENT_LANGUAGES_DIRECTORY}/([^/]+)/`).exec(resolved);
    return match === null || match[1] === "engines" || match[1] === FAMILY_LANGUAGE ? null : (match[1] as string);
  };

  test("a module language's registry rows are generated from its declaration, and a hand-written row is refused", () => {
    const declarations = admittedDeclarations();
    const index = projectLegacyLanguages(declarations, agentLanguageFiles(ROOT));
    // The oracle: each language a legacy declaration requests and states no data for, and the tree's directories.
    const requested = [
      ...new Set(
        declarations.flatMap(({ agent, statementLanguageData }) =>
          agent.statementLanguage === null || statementLanguageData !== null ? [] : [agent.statementLanguage],
        ),
      ),
    ]
      .filter((language) => language !== FAMILY_LANGUAGE)
      .sort();
    const directories = readdirSync(path.join(ROOT, AGENT_LANGUAGES_DIRECTORY), { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && entry.name !== "engines" && entry.name !== FAMILY_LANGUAGE)
      .map(({ name }) => name)
      .sort();
    expect(requested.length).toBeGreaterThan(0);
    expect(index.languages.map(({ id }) => id)).toEqual(requested);
    expect(directories).toEqual(requested);
    for (const { id, client, server } of index.languages) {
      expect([client.path, server.path]).toEqual([
        `${AGENT_LANGUAGES_DIRECTORY}/${id}/client.ts`,
        `${AGENT_LANGUAGES_DIRECTORY}/${id}/server.ts`,
      ]);
    }

    const findings = (file: string, text: string) =>
      moduleSpecifiers(text).flatMap((specifier) =>
        languageModuleOf(file, specifier) === null ? [] : [`${file}: ${specifier}`],
      );
    expect(REGISTRIES.flatMap((file) => findings(file, readFileSync(path.join(ROOT, file), "utf8")))).toEqual([]);
    // A row written by hand, an import of a language's own module, is found, so the empty answer is no blind spot.
    const id = index.languages[0]?.id;
    if (id === undefined) throw new Error("the legacy language index holds no language");
    const planted = `import { ${id.toUpperCase()}_CLIENT_PACK } from "./${id}/client";`;
    expect(findings(REGISTRIES[0] as string, planted)).toEqual([`${REGISTRIES[0]}: ./${id}/client`]);
  });

  test("the generated language modules import their types and exactly their languages' modules of their kind, and the families module types alone", () => {
    const index = projectLegacyLanguages(admittedDeclarations(), agentLanguageFiles(ROOT));
    const families = index.languages.flatMap(({ family }) => (family === null ? [] : [family.specifier]));
    const defaulted = index.languages.some(({ family }) => family === null);
    const execution = index.languages.some(({ execution }) => execution === null);
    const FAMILIES = "./legacy-language-families.generated";
    for (const [generated, values, types] of [
      [LEGACY_LANGUAGE_FAMILIES_MODULE, [], [...families, ...(defaulted ? ["@/lib/agent/languages/pack"] : [])]],
      [
        LEGACY_LANGUAGE_CLIENT_PACKS_MODULE,
        index.languages.map(({ client }) => client.specifier),
        ["@/lib/agent/languages/pack", FAMILIES],
      ],
      [
        LEGACY_LANGUAGE_SERVER_PACKS_MODULE,
        index.languages.map(({ server }) => server.specifier),
        ["@/lib/agent/languages/pack", FAMILIES],
      ],
      [
        LEGACY_LANGUAGE_MCP_FACETS_MODULE,
        index.languages.flatMap(({ mcp }) => (mcp === null ? [] : [mcp.specifier])),
        ["@/lib/agent/languages/mcp", FAMILIES],
      ],
      [
        LEGACY_LANGUAGE_EXECUTIONS_MODULE,
        [
          ...(execution ? ["@/lib/agent/languages/shared"] : []),
          ...index.languages.flatMap(({ execution: own }) => (own === null ? [] : [own.specifier])),
        ],
        ["@/lib/agent/languages/pack", FAMILIES],
      ],
    ] as const) {
      const declarations = importDeclarations(generated);
      expect({
        generated,
        values: declarations.filter(({ typeOnly }) => !typeOnly).map(({ specifier }) => specifier),
        types: declarations.filter(({ typeOnly }) => typeOnly).map(({ specifier }) => specifier),
      }).toEqual({ generated, values: [...values], types: [...types] });
      // Every specifier the compiler reads, dynamic imports and require calls included, is one of the declarations.
      expect(moduleSpecifiers(readFileSync(path.join(ROOT, generated), "utf8")).sort()).toEqual(
        declarations.map(({ specifier }) => specifier).sort(),
      );
    }
  });

  test("FAMILY_LANGUAGE is the default statement language", () => {
    expect(FAMILY_LANGUAGE).toBe(DEFAULT_STATEMENT_LANGUAGE);
  });
});
