/**
 * Every per-engine table in `src/` is accounted for (docs/providers/CONTRACT.md, clause M-16): either its facts are
 * in the engine declarations, or the inventory names the contract segment they are planned for or the reason core
 * keeps them.
 *
 * A per-engine table is a module-level variable outside the provider directory whose declared type, a `satisfies` or
 * `as` type in its initializer, or the type arguments of a `new` expression or a call in its initializer
 * (`new Map<DatabaseType, T>()`, `Object.freeze<Record<BundledEngineId, T>>({...})`), is a `Record`, a mapped type or a `Map` keyed by `DatabaseType` or by `BundledEngineId`, the ids of the
 * engines this build bundles, which the generated catalog states, or a `Map` keyed by the served record's
 * `EngineId`, which a cache of engine facts filled for engines a package may serve too is keyed by; so is the generated
 * catalog's record, whose keys `BundledEngineId` is. A table written as an
 * array of rows or as an object whose type is only inferred is not one. A new table that is in neither list fails here by module and name, so
 * the contract cannot fall behind a table without anyone deciding where it goes.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { ENGINE_TABLE_INVENTORY, type InventoryEntry } from "./engine-declarations/inventory";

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
function perEngineTables(files: readonly SourceText[]): Table[] {
  const tables: Table[] = [];
  for (const file of files) {
    const keysOf = KEYS_OF_RECORD.exec(file.text)?.[1];
    if (!KEYED_BY_TYPE.test(file.text) && keysOf === undefined) continue;
    const source = ts.createSourceFile(file.path, file.text, ts.ScriptTarget.Latest, true);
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
          ts.forEachChild(node, visit);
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

/** The tables the inventory lacks, and the inventory entries no table matches, each as `module name`. */
function compareInventory(tables: readonly Table[], inventory: readonly InventoryEntry[]) {
  const found = new Set(tables.map(key));
  const listed = new Set(inventory.map(key));
  return {
    unlisted: tables.map(key).filter((entry) => !listed.has(entry)),
    stale: inventory.map(key).filter((entry) => !found.has(entry)),
  };
}

describe("the per-engine table inventory", () => {
  const tables = perEngineTables(sourceFiles());

  test("the scan finds ENGINE_FACETS and READS_TRUST_MATERIAL", () => {
    expect(tables.map(key)).toContain("src/lib/db/engine-facets/index.ts ENGINE_FACETS");
    expect(tables.map(key)).toContain("src/lib/db/compatibility.ts READS_TRUST_MATERIAL");
  });

  test("every per-engine table in src is in the inventory", () => {
    expect(compareInventory(tables, ENGINE_TABLE_INVENTORY).unlisted).toEqual([]);
  });

  test("every inventory entry exists", () => {
    expect(compareInventory(tables, ENGINE_TABLE_INVENTORY).stale).toEqual([]);
  });

  test("every inventory entry is listed once and names where its facts go", () => {
    const keys = ENGINE_TABLE_INVENTORY.map(key);

    expect(new Set(keys).size).toBe(keys.length);
    const unplaced = ENGINE_TABLE_INVENTORY.filter(
      (entry) => !/^(engine declaration|planned segment|core-owned): \S/.test(entry.destination),
    );

    expect(unplaced).toEqual([]);
  });

  test("no inventory text names an internal change number or a ledger path", () => {
    const offending = ENGINE_TABLE_INVENTORY.filter((entry) => /\bPR ?\d|#\d|\.team\b/.test(entry.destination));

    expect(offending).toEqual([]);
  });

  test("a planted table outside the inventory and a stale entry each fail by module and name", () => {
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
    const plantedTables = perEngineTables(planted);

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
    expect(
      compareInventory(plantedTables, [
        { module: "src/lib/planted.ts", name: "ROWS", destination: "engine declaration: connection" },
        { module: "src/lib/planted.ts", name: "GONE", destination: "engine declaration: connection" },
      ]),
    ).toEqual({
      unlisted: [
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
        "src/lib/planted.ts SERVED",
      ],
      stale: ["src/lib/planted.ts GONE"],
    });
  });
});
