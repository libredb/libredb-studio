/**
 * The migration DDL seam (spec 5.3): the no-connection spec imports only the contract's `types` and `shared`, and the
 * type-only `@/lib/types`, so it can reach no registry and none of the quoting or export helpers, and the generator
 * names no type id (held here because the engine-branch guard is not on this branch). Studio holds no engine's
 * migration DDL function: each is its provider package's.
 *
 * The guard is syntactic: a module name built at run time is reported, not chased. Each rule is proven both ways
 * where a planted text can show it: the real sources pass and a planted file fails by name.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, posix } from "node:path";
import * as ts from "typescript/ast";
import { parseSources } from "../../../../scripts/typescript-syntax.mjs";
import { shippedEngineIds } from "../../../helpers/shipped-engines";

const ROOT = join(import.meta.dir, "..", "..", "..", "..");
const CONTRACT = "src/lib/db/migration-ddl";
const TYPES = `${CONTRACT}/types`;
const SHARED = `${CONTRACT}/shared`;
const NO_CONNECTION = `${CONTRACT}/no-connection.ts`;
const GENERATOR = "src/lib/schema-diff/migration-generator.ts";
// Every shipped engine's id, a provider package's included: the bundled external engines and LibreDB stood here until
// LibreDB, the last bundled engine, moved into its provider package (#3182).
const TYPE_IDS: ReadonlySet<string> = new Set(shippedEngineIds());

interface Reference {
  /** The module the reference names, relative to the root and without extension; undefined when not a plain string. */
  readonly target: string | undefined;
  readonly specifier: string | undefined;
  readonly typeOnly: boolean;
}

const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
const parse = async (path: string, text: string) => (await parseSources([{ path, text }]))[0];

/** An `@/` or relative specifier as a root-relative module name with no `.ts` and no trailing `/index`. */
function targetOf(specifier: string, file: string): string {
  let name = specifier;
  if (specifier.startsWith("@/")) name = `src/${specifier.slice(2)}`;
  else if (specifier.startsWith(".")) name = posix.normalize(posix.join(posix.dirname(file), specifier));
  return name.replace(/\.ts$/, "").replace(/\/index$/, "");
}

/** Every module a file names: import and export declarations, `import()` and `require()` calls, and import types. */
async function references(file: string, text: string): Promise<Reference[]> {
  return referencesIn(file, await parse(file, text));
}

/** Every module a parsed file names, as `references` reads them. */
function referencesIn(file: string, source: ts.SourceFile): Reference[] {
  const found: Reference[] = [];
  const add = (node: ts.Node | undefined, typeOnly: boolean) => {
    const specifier = node !== undefined && ts.isStringLiteralLikeNode(node) ? node.text : undefined;
    found.push({ specifier, target: specifier === undefined ? undefined : targetOf(specifier, file), typeOnly });
  };
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause;
      const bindings = clause?.namedBindings;
      const typeOnly =
        clause !== undefined &&
        (clause.phaseModifier === ts.SyntaxKind.TypeKeyword ||
          (clause.name === undefined &&
            bindings !== undefined &&
            ts.isNamedImports(bindings) &&
            bindings.elements.length > 0 &&
            bindings.elements.every((element) => element.isTypeOnly)));
      add(node.moduleSpecifier, typeOnly);
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier !== undefined) {
      add(node.moduleSpecifier, node.isTypeOnly);
    } else if (ts.isImportTypeNode(node)) {
      add(ts.isLiteralTypeNode(node.argument) ? node.argument.literal : undefined, true);
    } else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === "require"))
    ) {
      add(node.arguments[0], false);
    }
    node.forEachChild(visit);
  };
  visit(source);
  return found;
}

/** What a file built on the contract imports beyond `types`, `shared` and the type-only `@/lib/types`. */
async function seamFindings(file: string, text: string): Promise<string[]> {
  const findings: string[] = [];
  for (const { specifier, target, typeOnly } of await references(file, text)) {
    if (target === undefined) findings.push(`${file} loads a module whose name is not a plain string`);
    else if (target === TYPES || target === SHARED) continue;
    else if (target === "src/lib/types" && typeOnly) continue;
    else if (target === "src/lib/types")
      findings.push(`${file} imports a value from ${specifier}; it takes types only`);
    else findings.push(`${file} imports ${specifier}, which the migration DDL seam does not allow`);
  }
  return findings;
}

/** A string literal equal to a type id, and a `Record<DatabaseType, ...>` or `Set<DatabaseType>` type reference. */
async function generatorFindings(file: string, text: string): Promise<string[]> {
  const findings: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isStringLiteralLikeNode(node) && TYPE_IDS.has(node.text)) {
      findings.push(`${file} names the type id "${node.text}"`);
    } else if (ts.isTypeReferenceNode(node) || ts.isNewExpression(node)) {
      const name = ts.isTypeReferenceNode(node) ? node.typeName : node.expression;
      const first = node.typeArguments?.[0];
      if (
        ts.isIdentifier(name) &&
        (name.text === "Record" || name.text === "Set") &&
        first !== undefined &&
        ts.isTypeReferenceNode(first) &&
        first.typeName.getText() === "DatabaseType"
      )
        findings.push(`${file} declares a ${name.text}<DatabaseType ...>`);
    }
    node.forEachChild(visit);
  };
  visit(await parse(file, text));
  return findings;
}

describe("migration DDL seam", () => {
  test("the no-connection spec imports only the contract's types and shared", async () => {
    expect(await seamFindings(NO_CONNECTION, read(NO_CONNECTION))).toEqual([]);
  });

  test("the generator names no type id and declares no table keyed by DatabaseType", async () => {
    expect(await generatorFindings(GENERATOR, read(GENERATOR))).toEqual([]);
  });

  test("a planted module that reaches beyond the contract fails by name", async () => {
    const file = "src/lib/db/migration-ddl/planted.ts";
    const planted = [
      'import { DROP_INDEX } from "./other-migration-ddl";',
      'import { quoteIdentifier } from "@/lib/sql/identifier";',
      'import { MIGRATION_DDL } from "@/lib/db/migration-ddl";',
      'import { DatabaseType } from "@/lib/types";',
      'import { standardDropTable } from "./shared";',
      'import type { TableDdlWritten } from "@/lib/db/migration-ddl/types";',
      'import type { SchemaDiff } from "@/lib/types";',
      "const lazy = await import(name);",
    ].join("\n");
    expect(await seamFindings(file, planted)).toEqual([
      `${file} imports ./other-migration-ddl, which the migration DDL seam does not allow`,
      `${file} imports @/lib/sql/identifier, which the migration DDL seam does not allow`,
      `${file} imports @/lib/db/migration-ddl, which the migration DDL seam does not allow`,
      `${file} imports a value from @/lib/types; it takes types only`,
      `${file} loads a module whose name is not a plain string`,
    ]);
  });

  test("a planted generator that names a type id or keys a table by DatabaseType fails by name", async () => {
    const planted = [
      'const fallback = "libredb";',
      "const table: Record<DatabaseType, string> = {} as never;",
      "const ids = new Set<DatabaseType>();",
      "let seen: Set<DatabaseType>;",
      'const unrelated = "libredbkv";',
    ].join("\n");
    expect(await generatorFindings(GENERATOR, planted)).toEqual([
      `${GENERATOR} names the type id "libredb"`,
      `${GENERATOR} declares a Record<DatabaseType ...>`,
      `${GENERATOR} declares a Set<DatabaseType ...>`,
      `${GENERATOR} declares a Set<DatabaseType ...>`,
    ]);
  });
});
