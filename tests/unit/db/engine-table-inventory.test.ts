/**
 * No per-engine table is left in `src/`: every engine is served by a provider package since M18a (#3204), so its
 * facts are in its package's manifest and core keeps no table keyed by engine id.
 *
 * A per-engine table is a module-level variable outside the provider directory whose declared type, a `satisfies` or
 * `as` type in its initializer, or the type arguments of a `new` expression or a call in its initializer
 * (`new Map<DatabaseType, T>()`, `Object.freeze<Record<BundledEngineId, T>>({...})`), is a `Record`, a mapped type or
 * a `Map` keyed by `DatabaseType` or by `BundledEngineId`, or a `Map` keyed by the served record's `EngineId`, which a
 * cache of engine facts filled for engines a package may serve is keyed by; so is a generated catalog's record, whose
 * keys `BundledEngineId` would be. `DatabaseType`, the union of engine ids core once published, was deleted in M18a
 * (#3204), and the generated catalog that declared `BundledEngineId` went before it: both names stay in the pattern as
 * the guard against a return. A table written as an array of rows or as an object whose type is only inferred is not
 * one. A new table fails here by module and name.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import * as ts from "typescript/ast";
import { parseSources } from "../../../scripts/typescript-syntax.mjs";

const ROOT = path.resolve(import.meta.dir, "../../..");
const PROVIDER_DIRECTORY = "src/lib/db/providers/";
const KEYED_BY_TYPE =
  /Record<(DatabaseType|BundledEngineId)\b|Map<(DatabaseType|BundledEngineId|EngineId)\b|in (DatabaseType|BundledEngineId)\]/;

interface SourceText {
  readonly path: string;
  readonly text: string;
}

interface Table {
  readonly module: string;
  readonly name: string;
}

/** Every `.ts` and `.tsx` file under `src/` outside the provider directory, as repository-relative POSIX paths. */
function sourceFiles(): SourceText[] {
  return readdirSync(path.join(ROOT, "src"), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.tsx?$/.test(entry.name))
    .map((entry) => path.relative(ROOT, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"))
    .filter((file) => !file.startsWith(PROVIDER_DIRECTORY))
    .sort()
    .map((file) => ({ path: file, text: readFileSync(path.join(ROOT, file), "utf8") }));
}

/**
 * The declaration of the bundled engine ids as the keys of a record, `type BundledEngineId = keyof typeof <record>`,
 * which the generated catalog states: that record is keyed by the engine ids it holds, so it is a per-engine table,
 * though no key type can be written over it.
 */
const KEYS_OF_RECORD = /\btype BundledEngineId = keyof typeof (\w+);/;

/**
 * The per-engine tables of `files`, sorted by module and name. Only a file whose text matches the key pattern or
 * declares the bundled ids as a record's keys is parsed, which skips none: a table's type names `DatabaseType`,
 * `BundledEngineId` or `EngineId` in its own text, and the record whose keys are `BundledEngineId` is named there.
 */
async function perEngineTables(files: readonly SourceText[]): Promise<Table[]> {
  const tables: Table[] = [];
  const scanned = files.filter((file) => KEYED_BY_TYPE.test(file.text) || KEYS_OF_RECORD.test(file.text));
  const sources = await parseSources(scanned);
  for (const [index, file] of scanned.entries()) {
    const keysOf = KEYS_OF_RECORD.exec(file.text)?.[1];
    const source = sources[index];
    for (const statement of source.statements) {
      if (!ts.isVariableStatement(statement)) continue;
      for (const declaration of statement.declarationList.declarations) {
        const types: string[] = declaration.type ? [declaration.type.getText(source)] : [];
        const visit = (node: ts.Node): void => {
          if (ts.isSatisfiesExpression(node) || ts.isAsExpression(node)) types.push(node.type.getText(source));
          if ((ts.isNewExpression(node) || ts.isCallExpression(node)) && node.typeArguments) {
            const typeArguments = node.typeArguments.map((argument) => argument.getText(source)).join(", ");
            types.push(`${node.expression.getText(source)}<${typeArguments}>`);
          }
          node.forEachChild(visit);
        };
        if (declaration.initializer) visit(declaration.initializer);
        if (types.some((type) => KEYED_BY_TYPE.test(type)) || declaration.name.getText(source) === keysOf) {
          tables.push({ module: file.path, name: declaration.name.getText(source) });
        }
      }
    }
  }
  return tables.sort((a, b) => a.module.localeCompare(b.module) || a.name.localeCompare(b.name));
}

const key = ({ module, name }: Table): string => `${module} ${name}`;

describe("the per-engine tables of src", () => {
  test("are none", async () => {
    const files = sourceFiles();

    // Vacuity: the scan reads the source tree, which holds the module that declares the served record's `EngineId`, a
    // type the key pattern matches, though no table is keyed by it; the planted case below holds that the scan finds
    // one.
    expect(
      files.some((file) => file.path === "src/lib/db/server-catalog.ts" && /\btype EngineId\b/.test(file.text)),
    ).toBe(true);
    expect((await perEngineTables(files)).map(key)).toEqual([]);
  });

  test("a planted table fails by module and name", async () => {
    const planted: SourceText[] = [
      {
        path: "src/lib/planted.ts",
        text: [
          "export const ROWS: Readonly<Record<DatabaseType, boolean>> = Object.freeze({});",
          "const OTHER = Object.freeze({} as const satisfies Record<DatabaseType, string>);",
          "const MAPPED: { [T in DatabaseType]: number } = {};",
          "const PLAIN: Record<string, boolean> = {};",
          "const MEMO = new Map<DatabaseType, number>();",
          "const CAST = Object.freeze({} as Record<DatabaseType, number>);",
          "const NAMES = new Map<string, DatabaseType>();",
          "const SERVED = new Map<EngineId, number>();",
          "const IDS = new Map<string, EngineId>();",
          "function local() { const INNER: Record<DatabaseType, boolean> = {}; return INNER; }",
        ].join("\n"),
      },
      {
        // Keyed only by the bundled ids, so the file is scanned for that key type alone.
        path: "src/lib/planted-bundled.ts",
        text: [
          "export const BUNDLED_ROWS: Readonly<Record<BundledEngineId, boolean>> = Object.freeze({});",
          "const BUNDLED_OTHER = Object.freeze({} satisfies Record<BundledEngineId, string>);",
          "const BUNDLED_MAPPED: { [T in BundledEngineId]: number } = {};",
          "const BUNDLED_MEMO = new Map<BundledEngineId, number>();",
          "const BUNDLED_IDS: readonly BundledEngineId[] = [];",
          "const BUNDLED_FROZEN = Object.freeze<Record<BundledEngineId, number>>({});",
          "export const BUNDLED_KEYS = Object.freeze({}) satisfies Readonly<Record<string, boolean>>;",
          "export type BundledEngineId = keyof typeof BUNDLED_KEYS;",
        ].join("\n"),
      },
      { path: "src/lib/unrelated.ts", text: "export const X = 1;\n" },
    ];
    const plantedTables = await perEngineTables(planted);

    expect(plantedTables.map(key)).toEqual([
      "src/lib/planted-bundled.ts BUNDLED_FROZEN",
      "src/lib/planted-bundled.ts BUNDLED_KEYS",
      "src/lib/planted-bundled.ts BUNDLED_MAPPED",
      "src/lib/planted-bundled.ts BUNDLED_MEMO",
      "src/lib/planted-bundled.ts BUNDLED_OTHER",
      "src/lib/planted-bundled.ts BUNDLED_ROWS",
      "src/lib/planted.ts CAST",
      "src/lib/planted.ts MAPPED",
      "src/lib/planted.ts MEMO",
      "src/lib/planted.ts OTHER",
      "src/lib/planted.ts ROWS",
      "src/lib/planted.ts SERVED",
    ]);
  });
});
