/**
 * The seam around the connection string registry: `shared.ts` is a leaf that imports the registry's types alone, and
 * the seed loader and the connection-field record reach neither the icon set nor the dialog's table at run time, the
 * record loading in a fresh process on its own. Studio holds no engine's URL TLS reader, paste reader or seed check:
 * each is its provider package's.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { dirname, extname, join, relative } from "node:path";
import * as ts from "typescript/ast";
import { parseSources, withSyntaxParser } from "../../../../scripts/typescript-syntax.mjs";

const ROOT = join(import.meta.dir, "..", "..", "..", "..");
const REGISTRY = join(ROOT, "src/lib/db/connection-string");
const TYPES = "@/lib/db/connection-string/types";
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

describe("the connection string registry", () => {
  test("shared.ts imports only the registry's types", async () => {
    const path = join(REGISTRY, "shared.ts");
    const specifiers = (await importFacts(path, readFileSync(path, "utf8"))).map(({ specifier }) => specifier);
    expect(specifiers.filter((specifier) => specifier !== "./types" && specifier !== TYPES)).toEqual([]);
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

describe("a fresh process loads the connection-field record on its own", () => {
  test("src/lib/db/connection-fields.ts", () => {
    const path = join(ROOT, "src/lib/db/connection-fields.ts");
    const run = Bun.spawnSync(["bun", "-e", `await import(${JSON.stringify(path)})`], { cwd: ROOT });
    expect(run.stderr.toString()).toBe("");
    expect(run.exitCode).toBe(0);
  });
});
