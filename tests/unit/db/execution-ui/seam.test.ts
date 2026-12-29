/**
 * The seam around the execution UI registry: an engine's execution UI is its catalog entry's
 * (`client.editor.executionUi`), so the registry holds no engine's row. `shared.ts` reads at most `types`,
 * `explain-request.ts` reads nothing, and each module loads in a fresh process on its own.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import * as ts from "typescript/ast";
import { parseSources } from "../../../../scripts/typescript-syntax.mjs";

const ROOT = join(import.meta.dir, "..", "..", "..", "..");
const REGISTRY = join(ROOT, "src/lib/db/execution-ui");

const TYPES = "@/lib/db/execution-ui/types";

async function parse(path: string, source: string): Promise<ts.SourceFile> {
  const [file] = await parseSources([{ path, text: source, kind: ts.ScriptKind.TS }]);
  return file;
}

interface ImportFact {
  specifier: string;
  typeOnly: boolean;
}

/** Every import, re-export and dynamic import of `source`, each marked whether it loads nothing at run time. */
async function importFacts(path: string, source: string): Promise<ImportFact[]> {
  const file = await parse(path, source);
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

describe("the execution UI registry", () => {
  test("shared.ts imports only the registry's types, or nothing", async () => {
    const path = join(REGISTRY, "shared.ts");
    const specifiers = (await importFacts(path, readFileSync(path, "utf8"))).map(({ specifier }) => specifier);
    expect(specifiers.filter((specifier) => specifier !== "./types" && specifier !== TYPES)).toEqual([]);
  });

  test("explain-request.ts imports nothing", async () => {
    const path = join(REGISTRY, "explain-request.ts");
    expect(await importFacts(path, readFileSync(path, "utf8"))).toEqual([]);
  });
});

describe("a fresh process loads each module on its own", () => {
  const paths = [join(REGISTRY, "no-connection.ts"), join(REGISTRY, "explain-request.ts")];
  test.each(paths.map((path) => [relative(ROOT, path), path] as const))("%s", (_, path) => {
    const run = Bun.spawnSync(["bun", "-e", `await import(${JSON.stringify(path)})`], { cwd: ROOT });
    expect(run.stderr.toString()).toBe("");
    expect(run.exitCode).toBe(0);
  });
});
