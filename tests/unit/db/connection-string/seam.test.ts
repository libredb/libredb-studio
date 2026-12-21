/**
 * The seam around each engine's connection string module: an engine module reads only the registry's leaves
 * (`types`, `shared`) and the modules of its own provider directory (a paste reader beside its provider), never the parser, the seed loader, the dialog's table, the registry index or another
 * engine's module, so one engine's URL TLS reader, paste reader or seed check can never reach another's output. Only an
 * engine whose declaration names a connection string function has a module: the registry index imports its
 * `<ID>_URL_TLS`, `<ID>_PASTE_READER` and `<ID>_SEED_CHECK` exports. The seed loader and the connection-field record
 * reach neither the icon set nor the dialog's table at run time, and every module loads in a fresh process on its own.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, extname, join, relative } from "node:path";
import * as ts from "typescript/ast";
import { parseSources, withSyntaxParser } from "../../../../scripts/typescript-syntax.mjs";

const ROOT = join(import.meta.dir, "..", "..", "..", "..");
const REGISTRY = join(ROOT, "src/lib/db/connection-string");
/** An export the registry index binds: an engine's id, upper-cased, then the slot it fills. */
const BOUND_EXPORT = /^([A-Z0-9]+)_(URL_TLS|PASTE_READER|SEED_CHECK)$/;

const TYPES = "@/lib/db/connection-string/types";
const SHARED = "@/lib/db/connection-string/shared";
/** A module of the DuckDB provider's own directory, which no other engine's connection string module may import. */
const DUCKDB_OWN = "@/lib/db/providers/sql/duckdb/client";
const PARSER = join(ROOT, "src/lib/connection-string-parser.ts");
const PROVIDERS = join(ROOT, "src/lib/db/providers");

/** A repository path with `/` separators, so a comparison reads the same on Windows. */
const slashed = (path: string): string => path.replaceAll("\\", "/");

const kindOf = (path: string): ts.ScriptKind => (path.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);

async function parse(path: string, source: string): Promise<ts.SourceFile> {
  const [file] = await parseSources([{ path, text: source, kind: kindOf(path) }]);
  return file;
}

interface ImportFact {
  specifier: string;
  typeOnly: boolean;
}

/** Every import, re-export and dynamic import of `source`, each marked whether it loads nothing at run time. */
async function importFacts(path: string, source: string): Promise<ImportFact[]> {
  return importFactsIn(await parse(path, source));
}

/** Every import, re-export and dynamic import of a parsed file, as `importFacts` reads them. */
function importFactsIn(file: ts.SourceFile): ImportFact[] {
  const found: ImportFact[] = [];
  for (const statement of file.statements) {
    if (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement)) continue;
    const specifier = statement.moduleSpecifier;
    if (specifier === undefined || !ts.isStringLiteral(specifier)) continue;
    let typeOnly: boolean;
    if (ts.isImportDeclaration(statement)) {
      const clause = statement.importClause;
      const bindings = clause?.namedBindings;
      typeOnly =
        clause?.phaseModifier === ts.SyntaxKind.TypeKeyword ||
        (clause !== undefined &&
          clause.name === undefined &&
          bindings !== undefined &&
          ts.isNamedImports(bindings) &&
          bindings.elements.length > 0 &&
          bindings.elements.every((element) => element.isTypeOnly));
    } else {
      typeOnly = statement.isTypeOnly;
    }
    found.push({ specifier: specifier.text, typeOnly });
  }
  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length > 0 &&
      ts.isStringLiteralLikeNode(node.arguments[0])
    ) {
      found.push({ specifier: node.arguments[0].text, typeOnly: false });
    }
    node.forEachChild(visit);
  };
  visit(file);
  return found;
}

/**
 * The repository file a specifier names, or null for a package. A JSON import names its file with its extension.
 */
function resolveLocal(from: string, specifier: string): string | null {
  const base = specifier.startsWith("@/")
    ? join(ROOT, "src", specifier.slice(2))
    : specifier.startsWith(".")
      ? join(dirname(from), specifier)
      : null;
  if (base === null) return null;
  if (extname(base) === ".json" && existsSync(base)) return base;
  for (const candidate of [`${base}.ts`, `${base}.tsx`, join(base, "index.ts"), join(base, "index.tsx")]) {
    if (existsSync(candidate)) return candidate;
  }
  throw new Error(`${specifier}, imported by ${from}, resolves to no file`);
}

/** The engine modules as the registry index imports them, keyed by the type id their exports name, each once. */
async function engineModules(): Promise<{ id: string; specifier: string; path: string }[]> {
  const index = join(REGISTRY, "index.ts");
  const file = await parse(index, readFileSync(index, "utf8"));
  const found: { id: string; specifier: string; path: string }[] = [];
  for (const statement of file.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
    const specifier = statement.moduleSpecifier.text;
    if (!specifier.startsWith("@/lib/db/providers/")) continue;
    const bindings = statement.importClause?.namedBindings;
    if (bindings === undefined || !ts.isNamedImports(bindings)) throw new Error(`${specifier} has no named import`);
    const ids = new Set(
      bindings.elements.map((element) => {
        const bound = BOUND_EXPORT.exec(element.name.text);
        if (bound === null)
          throw new Error(`${specifier} exports ${element.name.text}, which the index binds no slot to`);
        return (bound[1] as string).toLowerCase();
      }),
    );
    if (ids.size !== 1) throw new Error(`${specifier} exports the functions of ${[...ids].join(", ")}`);
    found.push({ id: [...ids][0] as string, specifier, path: resolveLocal(index, specifier) as string });
  }
  return found;
}

const MODULES = await engineModules();

/**
 * The provider directory an engine module owns: the directory it sits in when that directory is named for the engine
 * (`sql/<id>/connection-string.ts`), otherwise none, since a flat module shares its directory with other engines.
 */
function ownDirectory(id: string, path: string): string | null {
  return basename(dirname(path)) === id ? slashed(dirname(path)) : null;
}

/** Whether `specifier`, imported by `path`, names a module of the engine's own directory that no other row is. */
function inOwnDirectory(id: string, path: string, specifier: string): boolean {
  const own = ownDirectory(id, path);
  if (own === null || !(specifier.startsWith("@/") || specifier.startsWith("."))) return false;
  const resolved = resolveLocal(path, specifier);
  if (resolved === null || !slashed(resolved).startsWith(`${own}/`)) return false;
  return !MODULES.some((module) => module.id !== id && slashed(module.path) === slashed(resolved));
}

/**
 * Each import of an engine module that the seam does not allow, named by the engine: only the registry's `types` and
 * `shared`, a type-only `@/lib/types`, and a module of the engine's own provider directory.
 */
async function engineFindings(id: string, path: string, source: string): Promise<string[]> {
  const allowed = new Set([TYPES, SHARED]);
  return (await importFacts(path, source))
    .filter(({ specifier, typeOnly }) => !allowed.has(specifier) && !(specifier === "@/lib/types" && typeOnly))
    .filter(({ specifier }) => !inOwnDirectory(id, path, specifier))
    .map(({ specifier }) => `${id}: ${relative(ROOT, path)} imports ${specifier}`);
}

/**
 * Every value import the run-time graph of `entry` reaches, followed through repository files, with its importer. A
 * JSON file is a leaf: it imports nothing.
 */
async function reachedImports(entry: string): Promise<{ from: string; specifier: string; resolved: string | null }[]> {
  const seen = new Set<string>();
  const reached: { from: string; specifier: string; resolved: string | null }[] = [];
  const queue = [entry];
  await withSyntaxParser(async (parser) => {
    while (queue.length > 0) {
      const path = queue.pop() as string;
      if (seen.has(path)) continue;
      seen.add(path);
      // oxlint-disable-next-line no-await-in-loop -- the imports of each file name the files parsed after it.
      const file = await parser.parse(path, readFileSync(path, "utf8"), kindOf(path));
      for (const { specifier, typeOnly } of importFactsIn(file)) {
        if (typeOnly) continue;
        const resolved = resolveLocal(path, specifier);
        reached.push({ from: path, specifier, resolved });
        if (resolved !== null && extname(resolved) !== ".json") queue.push(resolved);
      }
    }
  });
  return reached;
}

describe("the engine connection string modules", () => {
  test("the registry index imports no engine's module", () => {
    // PostgreSQL's, the last engine's connection string function, left with its move into its provider package (#3177):
    // an engine's URL TLS reader, paste reader and seed check are its package's.
    expect(MODULES.map(({ id }) => id)).toEqual([]);
  });

  test.each(MODULES.map(({ id, path }) => [id, path] as const))(
    "%s imports only the registry's leaves",
    async (id, path) => {
      expect(await engineFindings(id, path, readFileSync(path, "utf8"))).toEqual([]);
    },
  );

  test("an engine module that imports another engine's module fails by name", async () => {
    // A planted flat module stands in for the flat modules the moves into provider packages took with them, the last
    // PostgreSQL's (#3177); the seam reads only its path and the text handed to it.
    const flat = join(PROVIDERS, "sql", "acmeflat.ts");
    const planted = 'import { x } from "@/lib/db/providers/sql/duckdb/client";\n';
    expect(await engineFindings("acmeflat", flat, planted)).toEqual([
      `acmeflat: ${relative(ROOT, flat)} imports @/lib/db/providers/sql/duckdb/client`,
    ]);
    for (const forbidden of [
      "@/lib/connection-string-parser",
      "@/lib/seed/types",
      "@/lib/db-ui-config",
      "@/lib/db/connection-string/index",
      "@/lib/db/connection-string",
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- each case is asserted in turn, so a failure names its own case.
      expect(await engineFindings("acmeflat", flat, `import { x } from "${forbidden}";\n`)).toHaveLength(1);
    }
    expect(await engineFindings("acmeflat", flat, `import { x } from "${DUCKDB_OWN}";\n`)).toHaveLength(1);
    // No engine's connection string module sits in a directory of its own since Db2's moved into its provider package.
    expect(await engineFindings("acmeflat", flat, 'import { SSL } from "@/lib/types";\n')).toHaveLength(1);
    expect(await engineFindings("acmeflat", flat, 'import type { SSLMode } from "@/lib/types";\n')).toEqual([]);
  });

  test.each(MODULES.map(({ id, path }) => [id, path] as const))(
    "%s reaches at run time neither the parser, the registry index, nor another engine's provider module",
    async (id, path) => {
      const own = ownDirectory(id, path);
      const found = (await reachedImports(path))
        .filter(({ resolved }) => resolved !== null)
        .filter(({ resolved }) => {
          const target = slashed(resolved as string);
          if (target === slashed(PARSER) || target === slashed(join(REGISTRY, "index.ts"))) return true;
          if (!target.startsWith(`${slashed(PROVIDERS)}/`)) return false;
          return target !== slashed(path) && (own === null || !target.startsWith(`${own}/`));
        })
        .map(({ from, specifier }) => `${relative(ROOT, from)} imports ${specifier}`);
      expect(found).toEqual([]);
    },
  );

  test("shared.ts imports only the registry's types", async () => {
    const path = join(REGISTRY, "shared.ts");
    const specifiers = (await importFacts(path, readFileSync(path, "utf8"))).map(({ specifier }) => specifier);
    expect(specifiers.filter((specifier) => specifier !== "./types" && specifier !== TYPES)).toEqual([]);
  });

  test("no engine module imports the no-connection spec", async () => {
    const targets = new Set([join(REGISTRY, "no-connection.ts")]);
    const files = await parseSources(
      MODULES.map(({ path }) => ({ path, text: readFileSync(path, "utf8"), kind: kindOf(path) })),
    );
    const found = MODULES.flatMap(({ id, path }, index) =>
      importFactsIn(files[index])
        .filter(({ specifier }) => targets.has(resolveLocal(path, specifier) ?? ""))
        .map(({ specifier }) => `${id} imports ${specifier}`),
    );
    expect(found).toEqual([]);
  });
});

describe("the seed loader and the connection-field record", () => {
  const DIALOG_TABLE = join(ROOT, "src/lib/db-ui-config.ts");
  test.each(["src/lib/seed/types.ts", "src/lib/seed/connection-filter.ts", "src/lib/db/connection-fields.ts"])(
    "%s reaches neither the icon set nor the dialog's table at run time",
    async (module) => {
      const found = (await reachedImports(join(ROOT, module)))
        .filter(
          ({ specifier, resolved }) =>
            specifier === "lucide-react" || specifier.startsWith("lucide-react/") || resolved === DIALOG_TABLE,
        )
        .map(({ from, specifier }) => `${relative(ROOT, from)} imports ${specifier}`);
      expect(found).toEqual([]);
    },
  );
});

describe("a fresh process loads each module on its own", () => {
  const paths = [...MODULES.map(({ path }) => path), join(ROOT, "src/lib/db/connection-fields.ts")];
  test.each(paths.map((path) => [relative(ROOT, path), path] as const))("%s", (_, path) => {
    const run = Bun.spawnSync(["bun", "-e", `await import(${JSON.stringify(path)})`], { cwd: ROOT });
    expect(run.stderr.toString()).toBe("");
    expect(run.exitCode).toBe(0);
  });
});
