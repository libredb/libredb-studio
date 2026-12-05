import { beforeAll, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import ts from "typescript";
import { SQL_WRITING } from "@/lib/db/sql-writing";
import { ENGINE_MODULES, REGISTRY_INDEX, ROOT, TYPED_LITERAL_MODULES, type EngineModule } from "./engine-modules";
import { censusOf } from "../../../helpers/engine-census";
import { legacyEngineIds } from "../../../helpers/shipped-engines";

/**
 * The seam between one engine's SQL writing functions and every other engine's (spec 5.3).
 *
 * Each engine's SQL writing row is composed from its declaration, and the registry imports
 * only the modules that hold a function Studio's SQL writing function table binds for one
 * engine: the typed writer siblings and the five modules that hold an engine's own function.
 * Such a module imports the contract's `types.ts`, `shared.ts` and the engine-neutral export
 * leaf `export-shared.ts` (spec 5.3 [T1]), plus its engine's typed writer sibling, and
 * nothing else, so no module can reach another engine's functions or the registry that binds
 * them all; a type import of `@/lib/types` is allowed because it emits no code. A sibling is
 * held to the same rule and is imported under `src/` by the SQL writing index and its
 * engine's own function module only. The registry imports each module once, and the named
 * spec stays the registry's own. Every module, every sibling and the export leaf also load
 * first in a fresh process without a `ReferenceError` (Review Focus 4), which is what a
 * typed writer or provider importing one directly would do. The export path itself imports
 * no engine's module (spec 5.4).
 *
 * Imports are read off the TypeScript AST: static imports and exports, `import("x")` and
 * `require("x")` with a literal specifier.
 */
const ALLOWED = new Set([
  "@/lib/db/sql-writing/types",
  "@/lib/db/sql-writing/shared",
  "@/lib/db/sql-writing/export-shared",
]);
const TYPE_ONLY_ALLOWED = new Set(["@/lib/types"]);
const NAMED_SPECS = ["@/lib/db/sql-writing/no-connection"];

interface ImportRef {
  readonly specifier: string;
  readonly typeOnly: boolean;
}

function importsOf(file: string, text = readFileSync(file, "utf8")): ImportRef[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const refs: ImportRef[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.importClause;
      const typeOnly =
        clause !== undefined &&
        (clause.isTypeOnly ||
          (clause.name === undefined &&
            clause.namedBindings !== undefined &&
            ts.isNamedImports(clause.namedBindings) &&
            clause.namedBindings.elements.length > 0 &&
            clause.namedBindings.elements.every((element) => element.isTypeOnly)));
      refs.push({ specifier: node.moduleSpecifier.text, typeOnly });
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      refs.push({ specifier: node.moduleSpecifier.text, typeOnly: node.isTypeOnly });
    } else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === "require")) &&
      node.arguments.length > 0 &&
      ts.isStringLiteralLike(node.arguments[0])
    ) {
      refs.push({ specifier: node.arguments[0].text, typeOnly: false });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return refs;
}

/** `src/lib/db/providers/sql/<id>-sql-writing.ts` as the alias `@/lib/db/providers/sql/<id>-sql-writing`. */
const aliasOf = (repoPath: string): string => `@/${repoPath.replace(/^src\//, "").replace(/\.ts$/, "")}`;

/**
 * The specifiers a module may reach its engine's typed writer sibling by (spec 5.3):
 * `./typed-literals` beside a `<id>/sql-writing.ts`, `./<id>-typed-literals` beside an
 * `<id>-sql-writing.ts`, or the sibling's alias. An engine with no sibling has none.
 */
const ownTypedLiterals = (engine: EngineModule): string[] =>
  TYPED_LITERAL_MODULES.filter(({ ownerId }) => ownerId === engine.id).flatMap(({ absPath, repoPath }) => [
    `./${basename(absPath, ".ts")}`,
    aliasOf(repoPath),
  ]);

const forbiddenImports = (file: string, text?: string, own: readonly string[] = []): string[] =>
  importsOf(file, text)
    .filter(
      ({ specifier, typeOnly }) =>
        !ALLOWED.has(specifier) && !own.includes(specifier) && !(typeOnly && TYPE_ONLY_ALLOWED.has(specifier)),
    )
    .map(({ specifier, typeOnly }) => (typeOnly ? `type ${specifier}` : specifier));

/** What `types.ts` or `shared.ts` imports beyond a type-only import of the contract's types; both are leaves. */
const LEAF_TYPE_ONLY_ALLOWED = new Set(["./types", "@/lib/db/sql-writing/types", "@/lib/types", "@/lib/non-finite"]);
const TYPES_LEAF = join(ROOT, "src", "lib", "db", "sql-writing", "types.ts");
const SHARED_LEAF = join(ROOT, "src", "lib", "db", "sql-writing", "shared.ts");
/**
 * The SDK's SQL entry, which holds Studio's shared SQL writing functions and imports nothing outside its own directory
 * (tests/unit/lib/agent/plan-draft-boundary.test.ts): the one module the two leaves take values from besides the
 * export leaf's non-finite words.
 */
const SDK_SQL = "@libredb/provider-sdk/sql";
const SHARED_LEAF_ALLOWED: ReadonlySet<string> = new Set([SDK_SQL]);

const leafViolations = (file: string, text?: string, valueAllowed: ReadonlySet<string> = new Set()): string[] =>
  importsOf(file, text)
    .filter(
      ({ specifier, typeOnly }) => !valueAllowed.has(specifier) && !(typeOnly && LEAF_TYPE_ONLY_ALLOWED.has(specifier)),
    )
    .map(({ specifier, typeOnly }) => (typeOnly ? `type ${specifier}` : specifier));

/**
 * The engine-neutral export helpers (spec 5.3): a leaf beside `shared.ts`, which takes values
 * from the SDK's SQL entry and `@/lib/non-finite` alone, and nothing from the export path.
 */
const EXPORT_LEAF = join(ROOT, "src", "lib", "db", "sql-writing", "export-shared.ts");
const EXPORT_LEAF_ALLOWED: ReadonlySet<string> = new Set([SDK_SQL, "@/lib/non-finite"]);

/** The modules a leaf takes values from, in the order it imports them. */
const valueImports = (file: string): string[] =>
  importsOf(file)
    .filter(({ typeOnly }) => !typeOnly)
    .map(({ specifier }) => specifier);

const SRC = join(ROOT, "src");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return /\.tsx?$/.test(entry.name) ? [full] : [];
  });
}

/** A relative or `@/` specifier as the `.ts` path it names; a package specifier as `undefined`. */
const resolvedPath = (from: string, specifier: string): string | undefined => {
  if (specifier.startsWith("@/")) return `${join(SRC, specifier.slice(2))}.ts`;
  if (specifier.startsWith(".")) return `${resolve(dirname(from), specifier)}.ts`;
  return undefined;
};

/**
 * Each file under `src/` and the paths its imports resolve to. Parsing the whole tree is most of
 * this file's time, so `beforeAll` does it once and every sibling's importer check reads it.
 */
let srcImports: ReadonlyMap<string, readonly string[]> = new Map();

beforeAll(() => {
  srcImports = new Map(
    sourceFiles(SRC).map((file) => [
      file,
      importsOf(file).flatMap(({ specifier }) => resolvedPath(file, specifier) ?? []),
    ]),
  );
}, 60_000);

/** Every file under `src/` that imports `target`, by whatever spelling, as a path from the repo root. */
const importersOf = (target: string): string[] =>
  [...srcImports]
    .filter(([, targets]) => targets.includes(target))
    .map(([file]) =>
      file
        .slice(ROOT.length + 1)
        .split("\\")
        .join("/"),
    );

describe("SQL writing seam", () => {
  // Every engine module may import these two, so an import here reaches every engine transitively.
  test("src/lib/db/sql-writing/types.ts: imports nothing but types", () => {
    expect(leafViolations(TYPES_LEAF)).toEqual([]);
  });

  test("src/lib/db/sql-writing/shared.ts: takes its values from the SDK's SQL entry alone, and types beside them", () => {
    expect(leafViolations(SHARED_LEAF, undefined, SHARED_LEAF_ALLOWED)).toEqual([]);
    expect(valueImports(SHARED_LEAF)).toEqual([SDK_SQL]);
  });

  test("a planted import in a leaf is caught", () => {
    const shared = SHARED_LEAF;
    expect(
      leafViolations(shared, `import { quoteIdentifier } from "@/lib/sql/identifier";\n`, SHARED_LEAF_ALLOWED),
    ).toEqual(["@/lib/sql/identifier"]);
    // Another SDK entry is not the SQL entry: the manifest entry carries the validator and its dependency.
    expect(
      leafViolations(
        shared,
        `import { validateManifest } from "@libredb/provider-sdk/manifest";\n`,
        SHARED_LEAF_ALLOWED,
      ),
    ).toEqual(["@libredb/provider-sdk/manifest"]);
    expect(leafViolations(shared, `import type { X } from "@/lib/export/result-export";\n`)).toEqual([
      "type @/lib/export/result-export",
    ]);
    expect(leafViolations(shared, `import { SqlWritingSpec } from "./types";\n`)).toEqual(["./types"]);
    expect(leafViolations(shared, `import type { SqlWritingSpec } from "./types";\n`)).toEqual([]);
  });

  test("export-shared.ts: takes its values from the SDK's SQL entry and the non-finite words alone, and types beside them", () => {
    expect(leafViolations(EXPORT_LEAF, undefined, EXPORT_LEAF_ALLOWED)).toEqual([]);
    expect(valueImports(EXPORT_LEAF).sort()).toEqual([SDK_SQL, "@/lib/non-finite"].sort());
  });

  test("a planted import in the export leaf is caught", () => {
    expect(
      leafViolations(
        EXPORT_LEAF,
        `import { buildResultExport } from "@/lib/export/result-export";\n`,
        EXPORT_LEAF_ALLOWED,
      ),
    ).toEqual(["@/lib/export/result-export"]);
    expect(leafViolations(EXPORT_LEAF, `import { literalBackslash } from "./shared";\n`, EXPORT_LEAF_ALLOWED)).toEqual([
      "./shared",
    ]);
  });

  test("the registry imports the function modules of exactly the engines that hold a SQL writing function of their own", () => {
    // Each legacy engine's census states the modules of its own the registry imports.
    const stated = legacyEngineIds()
      .flatMap((id) => censusOf(id).sqlWritingModules)
      .sort((a, b) => a.localeCompare(b));
    // None since PostgreSQL's typed literals, the last module of an engine's own, left with its move into its provider
    // package (#3177), after DuckDB's (backlog PP398).
    expect(stated).toEqual([]);
    expect(ENGINE_MODULES.map(({ repoPath }) => repoPath)).toEqual(stated);
    const engines = [...new Set(ENGINE_MODULES.map(({ id }) => id))].sort();
    expect(engines).toEqual(
      legacyEngineIds()
        .filter((id) => censusOf(id).sqlWritingModules.length > 0)
        .sort(),
    );
    expect(engines.every((id) => Object.hasOwn(SQL_WRITING, id))).toBe(true);
  });

  for (const engine of ENGINE_MODULES) {
    test(`${engine.repoPath}: imports only the contract's types and shared building blocks`, () => {
      expect({
        path: engine.repoPath,
        forbidden: forbiddenImports(engine.absPath, undefined, ownTypedLiterals(engine)),
      }).toEqual({ path: engine.repoPath, forbidden: [] });
    });
  }

  test("the typed writer siblings on disk and their owners", () => {
    // The owners are the legacy engines whose census states a typed writer sibling among their own modules.
    const owners = legacyEngineIds()
      .filter((id) =>
        censusOf(id).sqlWritingModules.some(
          (repoPath) => repoPath.endsWith(`/${id}/typed-literals.ts`) || repoPath.endsWith(`/${id}-typed-literals.ts`),
        ),
      )
      .sort();
    // No legacy engine owns a typed writer sibling since PostgreSQL's and DuckDB's moves (#3177; backlog PP398).
    expect(owners).toEqual([]);
    expect(TYPED_LITERAL_MODULES.map(({ ownerId }) => ownerId).sort()).toEqual(owners);
  });

  for (const sibling of TYPED_LITERAL_MODULES) {
    test(`${sibling.repoPath}: imports only the contract's types, shared building blocks and export leaf`, () => {
      expect({ path: sibling.repoPath, forbidden: forbiddenImports(sibling.absPath) }).toEqual({
        path: sibling.repoPath,
        forbidden: [],
      });
    });

    test(`${sibling.repoPath}: is imported under src/ by the SQL writing index and ${sibling.ownerId}'s own function module only`, () => {
      const allowed = [
        REGISTRY_INDEX.slice(ROOT.length + 1)
          .split("\\")
          .join("/"),
        ...ENGINE_MODULES.filter(({ id, absPath }) => id === sibling.ownerId && absPath !== sibling.absPath).map(
          ({ repoPath }) => repoPath,
        ),
      ];
      const importers = importersOf(sibling.absPath);
      expect(importers).toContain(allowed[0]);
      expect(importers.filter((file) => !allowed.includes(file))).toEqual([]);
    });
  }

  // Spec 5.4: the export path reads every engine's facts through the registry.
  for (const file of ["result-export.ts", "typed-literals.ts"]) {
    test(`src/lib/export/${file}: imports nothing from an engine's provider tree`, () => {
      const reached = importsOf(join(SRC, "lib", "export", file))
        .map(({ specifier }) => specifier)
        .filter((specifier) => specifier.startsWith("@/lib/db/providers/"));
      expect(reached).toEqual([]);
    });
  }

  test("no engine module imports a named spec", () => {
    const offenders = ENGINE_MODULES.filter((engine) =>
      importsOf(engine.absPath).some(({ specifier }) => NAMED_SPECS.includes(specifier)),
    ).map(({ id }) => id);
    expect(offenders).toEqual([]);
  });

  test("the registry imports each engine module once", () => {
    const specifiers = importsOf(join(ROOT, "src", "lib", "db", "sql-writing", "index.ts")).map(
      ({ specifier }) => specifier,
    );
    for (const engine of ENGINE_MODULES) {
      expect({ path: engine.repoPath, count: specifiers.filter((s) => s === aliasOf(engine.repoPath)).length }).toEqual(
        { path: engine.repoPath, count: 1 },
      );
    }
  });

  test("a planted cross-engine import is caught", () => {
    // A planted engine module with no typed writer sibling, whose text each case below plants: Oracle's module was the
    // one this case read until Oracle moved into its provider package.
    const repoPath = "src/lib/db/providers/sql/acmewriting-sql-writing.ts";
    const planted: EngineModule = {
      id: "acmewriting",
      exportNames: [],
      specifier: aliasOf(repoPath),
      absPath: join(ROOT, repoPath),
      repoPath,
    };
    const own = ownTypedLiterals(planted);
    const text = `import { SNOWFLAKE_DECLARE_FROM_SAMPLE } from "@/lib/db/providers/sql/snowflake/sql-writing";\nimport type { SqlWritingSpec } from "@/lib/db/sql-writing/types";\nimport { placeholderColon } from "@/lib/db/sql-writing/shared";\n`;
    expect(forbiddenImports(planted.absPath, text)).toEqual(["@/lib/db/providers/sql/snowflake/sql-writing"]);
    expect(forbiddenImports(planted.absPath, `import { SQL_WRITING } from "@/lib/db/sql-writing";\n`)).toEqual([
      "@/lib/db/sql-writing",
    ]);
    expect(forbiddenImports(planted.absPath, `export * from "@/lib/sql/values";\n`)).toEqual(["@/lib/sql/values"]);
    expect(forbiddenImports(planted.absPath, `const v = await import("@/lib/sql/identifier");\n`)).toEqual([
      "@/lib/sql/identifier",
    ]);
    expect(forbiddenImports(planted.absPath, `import { type X, Y } from "@/lib/types";\n`)).toEqual(["@/lib/types"]);
    expect(forbiddenImports(planted.absPath, `import type { DatabaseType } from "@/lib/types";\n`)).toEqual([]);
    // Only the engine's own sibling is allowed: another engine's typed writer is not.
    expect(
      forbiddenImports(planted.absPath, `import { postgresLiteral } from "./postgres-typed-literals";\n`, own),
    ).toEqual(["./postgres-typed-literals"]);
    expect(
      forbiddenImports(
        planted.absPath,
        `import { postgresLiteral } from "@/lib/db/providers/sql/postgres-typed-literals";\n`,
        own,
      ),
    ).toEqual(["@/lib/db/providers/sql/postgres-typed-literals"]);
    expect(
      forbiddenImports(planted.absPath, `import { buildResultExport } from "@/lib/export/result-export";\n`, own),
    ).toEqual(["@/lib/export/result-export"]);
    // No legacy engine keeps its SQL writing module in a directory beside its own typed writer since Apache Cassandra's
    // move into its provider package, so the allowed sibling import has no legacy subject (backlog PP393).
  });

  test("an importer is found by either spelling of a module beside it", () => {
    // PostgreSQL's typed writer, the one `<id>-typed-literals.ts` sibling beside the SQL engines' modules, left with
    // PostgreSQL for its provider package (#3177), so the module beside the importer is the shared SQL base.
    const beside = join(SRC, "lib", "db", "providers", "sql", "sql-base.ts");
    const importer = join(SRC, "lib", "db", "providers", "sql", "acmewriting-sql-writing.ts");
    expect(resolvedPath(importer, "./sql-base")).toBe(beside);
    expect(resolvedPath(importer, "@/lib/db/providers/sql/sql-base")).toBe(beside);
    expect(resolvedPath(importer, "typescript")).toBeUndefined();
  });

  // Spec 5.4: the inline editor reads its key column kinds and bound edits from the registry,
  // so it imports nothing from either export module or any engine's own module.
  test("the inline editing hook imports no export module and no engine module", () => {
    const forbidden = importsOf(join(ROOT, "src", "hooks", "use-inline-editing.ts"))
      .map(({ specifier }) => specifier)
      .filter(
        (specifier) =>
          specifier.startsWith("@/lib/export/result-export") ||
          specifier.startsWith("@/lib/export/typed-literals") ||
          specifier.startsWith("@/lib/db/providers/"),
      );
    expect(forbidden).toEqual([]);
  });

  const loadsFirst = [
    ...ENGINE_MODULES.map(({ repoPath, absPath }) => ({ id: repoPath, absPath })),
    ...TYPED_LITERAL_MODULES.filter(({ absPath }) => !ENGINE_MODULES.some((engine) => engine.absPath === absPath)).map(
      ({ repoPath, absPath }) => ({ id: repoPath, absPath }),
    ),
    { id: EXPORT_LEAF.slice(ROOT.length + 1), absPath: EXPORT_LEAF },
  ];
  for (const { id, absPath } of loadsFirst) {
    test(`${id}: loads first in a fresh process`, () => {
      const result = Bun.spawnSync(["bun", "-e", `await import(${JSON.stringify(absPath)});`], {
        cwd: ROOT,
        stdout: "pipe",
        stderr: "pipe",
      });
      expect({ id, exitCode: result.exitCode, stderr: result.stderr.toString() }).toEqual({
        id,
        exitCode: 0,
        stderr: "",
      });
    });
  }
});
