import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as ts from "typescript/ast";
import { parseSources } from "../../../../scripts/typescript-syntax.mjs";

const ROOT = join(import.meta.dir, "..", "..", "..", "..");

/**
 * The seam around Studio's SQL writing registry (spec 5.3): the contract's `types.ts` and `shared.ts` and the
 * engine-neutral export leaf `export-shared.ts` are leaves, which take values from the SDK's SQL entry (the export leaf
 * from `@/lib/non-finite` too) and nothing else, so no reader of one can reach the registry or the export path through
 * it. The export leaf also loads first in a fresh process without a `ReferenceError`, and the inline editing hook
 * imports no export module (spec 5.4). Studio holds no engine's SQL writing function: each is its provider package's.
 *
 * Imports are read off the TypeScript AST: static imports and exports, `import("x")` and
 * `require("x")` with a literal specifier.
 */

interface ImportRef {
  readonly specifier: string;
  readonly typeOnly: boolean;
}

async function importsOf(file: string, text = readFileSync(file, "utf8")): Promise<ImportRef[]> {
  const [source] = await parseSources([{ path: file, text }]);
  return importsIn(source);
}

/** The imports of one parsed file. */
function importsIn(source: ts.SourceFile): ImportRef[] {
  const refs: ImportRef[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.importClause;
      const typeOnly =
        clause !== undefined &&
        (clause.phaseModifier === ts.SyntaxKind.TypeKeyword ||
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
      ts.isStringLiteralLikeNode(node.arguments[0])
    ) {
      refs.push({ specifier: node.arguments[0].text, typeOnly: false });
    }
    node.forEachChild(visit);
  };
  visit(source);
  return refs;
}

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

const leafViolations = async (
  file: string,
  text?: string,
  valueAllowed: ReadonlySet<string> = new Set(),
): Promise<string[]> =>
  (await importsOf(file, text))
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
const valueImports = async (file: string): Promise<string[]> =>
  (await importsOf(file)).filter(({ typeOnly }) => !typeOnly).map(({ specifier }) => specifier);

describe("SQL writing seam", () => {
  // The registry composes every row from these two, so an import here reaches every reader of a row.
  test("src/lib/db/sql-writing/types.ts: imports nothing but types", async () => {
    expect(await leafViolations(TYPES_LEAF)).toEqual([]);
  });

  test("src/lib/db/sql-writing/shared.ts: takes its values from the SDK's SQL entry alone, and types beside them", async () => {
    expect(await leafViolations(SHARED_LEAF, undefined, SHARED_LEAF_ALLOWED)).toEqual([]);
    expect(await valueImports(SHARED_LEAF)).toEqual([SDK_SQL]);
  });

  test("a planted import in a leaf is caught", async () => {
    const shared = SHARED_LEAF;
    expect(
      await leafViolations(shared, `import { quoteIdentifier } from "@/lib/sql/identifier";\n`, SHARED_LEAF_ALLOWED),
    ).toEqual(["@/lib/sql/identifier"]);
    // Another SDK entry is not the SQL entry: the manifest entry carries the validator and its dependency.
    expect(
      await leafViolations(
        shared,
        `import { validateManifest } from "@libredb/provider-sdk/manifest";\n`,
        SHARED_LEAF_ALLOWED,
      ),
    ).toEqual(["@libredb/provider-sdk/manifest"]);
    expect(await leafViolations(shared, `import type { X } from "@/lib/export/result-export";\n`)).toEqual([
      "type @/lib/export/result-export",
    ]);
    expect(await leafViolations(shared, `import { SqlWritingSpec } from "./types";\n`)).toEqual(["./types"]);
    expect(await leafViolations(shared, `import type { SqlWritingSpec } from "./types";\n`)).toEqual([]);
  });

  test("export-shared.ts: takes its values from the SDK's SQL entry and the non-finite words alone, and types beside them", async () => {
    expect(await leafViolations(EXPORT_LEAF, undefined, EXPORT_LEAF_ALLOWED)).toEqual([]);
    expect((await valueImports(EXPORT_LEAF)).sort()).toEqual([SDK_SQL, "@/lib/non-finite"].sort());
  });

  test("a planted import in the export leaf is caught", async () => {
    expect(
      await leafViolations(
        EXPORT_LEAF,
        `import { buildResultExport } from "@/lib/export/result-export";\n`,
        EXPORT_LEAF_ALLOWED,
      ),
    ).toEqual(["@/lib/export/result-export"]);
    expect(
      await leafViolations(EXPORT_LEAF, `import { literalBackslash } from "./shared";\n`, EXPORT_LEAF_ALLOWED),
    ).toEqual(["./shared"]);
  });

  // Spec 5.4: the inline editor reads its key column kinds and bound edits from the registry,
  // so it imports nothing from either export module.
  test("the inline editing hook imports no export module", async () => {
    const forbidden = (await importsOf(join(ROOT, "src", "hooks", "use-inline-editing.ts")))
      .map(({ specifier }) => specifier)
      .filter(
        (specifier) =>
          specifier.startsWith("@/lib/export/result-export") || specifier.startsWith("@/lib/export/typed-literals"),
      );
    expect(forbidden).toEqual([]);
  });

  test("export-shared.ts loads first in a fresh process", () => {
    const result = Bun.spawnSync(["bun", "-e", `await import(${JSON.stringify(EXPORT_LEAF)});`], {
      cwd: ROOT,
      stdout: "pipe",
      stderr: "pipe",
    });
    expect({ exitCode: result.exitCode, stderr: result.stderr.toString() }).toEqual({ exitCode: 0, stderr: "" });
  });
});
