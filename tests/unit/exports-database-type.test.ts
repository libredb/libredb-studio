/**
 * An engine id in the published surface of `@libredb/studio` is text. `DatabaseType`, the union of engine ids core
 * once declared in src/lib/types.ts and the `index` and `types` entries exported, was deleted in M18a (#3204): an
 * engine id is whatever text the served engine catalog lists, so no type of core lists the ids.
 *
 * WHAT IT PINS. The package's entries (tsup's `entry`, held one to one to the types exports of package.json); that no
 * entry exports a name `DatabaseType`; that each published position that holds an engine id, a tab type or a query
 * dialect is written `string`, each keyed `<repository path> :: <dotted owner path>`, such as
 * `src/lib/types.ts :: DatabaseConnection.type`; and that `ResultsGrid`'s props hold no `databaseType`, an input that
 * could only be refused once Studio read no grammar by type id.
 *
 * HOW IT READS. A TypeScript program over the package's entries with tsconfig.lib.json's options, built by each test
 * that reads it through TypeScript's API (tests/helpers/typescript-project.ts). It reads source, not the built `dist/`,
 * so it runs in `bun run test` on every platform without a build.
 *
 * WHAT A DIFFERENCE MEANS. A position written as anything but `string` names the ids again in a published type, which
 * moves engine knowledge back into core; a position that moved or was renamed fails by name, and its new place is
 * listed here by the change that moves it.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as ts from "typescript/ast";
import tsupConfig from "../../tsup.config";
import { type TypeScriptProgram, withTypeScriptProject } from "../helpers/typescript-project";

const ROOT = join(import.meta.dir, "..", "..");

/** Every test that builds or reads the program takes this timeout: the program takes seconds on a slow runner. */
const PROGRAM_TIMEOUT_MS = 60_000;

/** The subpaths of package.json `exports` that are not a tsup entry. */
const NON_ENTRY_SUBPATHS: readonly string[] = ["./styles.css"];

/** Each published position that holds an engine id, a tab type or a query dialect, which is written `string`. */
const TEXT_POSITIONS: readonly string[] = [
  "src/components/QueryEditor.tsx :: QueryEditorProps.databaseType",
  "src/lib/db/editor-language/types.ts :: EditorCompletionContext.databaseType",
  "src/lib/db/types.ts :: DatabaseProvider.type",
  "src/lib/db/types.ts :: ObjectEditPlan.type",
  "src/lib/db/types.ts :: ProviderCapabilities.queryDialect",
  "src/lib/types.ts :: DatabaseConnection.type",
  "src/lib/types.ts :: QueryTab.type",
  "src/lib/types.ts :: SavedQuery.connectionType",
  "src/lib/types.ts :: SchemaSnapshot.databaseType",
  "src/workspace/types.ts :: StudioWorkspaceProps.onTestConnection.config.type",
  "src/workspace/types.ts :: WorkspaceConnection.type",
];

// ============================================================================
// The package's entries
// ============================================================================

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function recordAt(value: unknown, where: string): Record<string, unknown> {
  if (!isRecord(value)) throw new Error(`${where} is not an object`);
  return value;
}

function stringAt(value: unknown, where: string): string {
  if (typeof value !== "string") throw new Error(`${where} is not a string`);
  return value;
}

/** tsup's `entry`, by entry name: the module each entry builds from. */
function tsupEntries(): Record<string, string> {
  if (typeof tsupConfig === "function" || Array.isArray(tsupConfig)) {
    throw new Error("tsup.config.ts exports no single options object");
  }
  const entry = recordAt(tsupConfig.entry, "tsup.config.ts `entry`");
  return Object.fromEntries(Object.entries(entry).map(([name, source]) => [name, stringAt(source, `entry ${name}`)]));
}

/** The package.json subpath an entry is published at: `.` for `index`, `./<name>` for any other. */
function subpathOf(entry: string): string {
  return entry === "index" ? "." : `./${entry}`;
}

interface TypesExport {
  readonly importTypes: string;
  readonly requireTypes: string;
}

/** The types each entry's export should name, keyed by subpath, as tsup's entries give them. */
function expectedTypesExports(entries: Record<string, string>): Record<string, TypesExport> {
  return Object.fromEntries(
    Object.keys(entries).map((entry) => [
      subpathOf(entry),
      { importTypes: `./dist/${entry}.d.mts`, requireTypes: `./dist/${entry}.d.ts` },
    ]),
  );
}

function packageExports(): Record<string, unknown> {
  const manifest = recordAt(JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")), "package.json");
  return recordAt(manifest.exports, "package.json `exports`");
}

/** The types package.json's exports name, keyed by subpath, for every subpath that is an entry. */
function publishedTypesExports(exports: Record<string, unknown>): Record<string, TypesExport> {
  const entrySubpaths = Object.keys(exports).filter((subpath) => !NON_ENTRY_SUBPATHS.includes(subpath));
  return Object.fromEntries(
    entrySubpaths.map((subpath) => {
      const conditions = recordAt(exports[subpath], `exports["${subpath}"]`);
      const importTypes = recordAt(conditions.import, `exports["${subpath}"].import`).types;
      const requireTypes = recordAt(conditions.require, `exports["${subpath}"].require`).types;
      return [
        subpath,
        {
          importTypes: stringAt(importTypes, `exports["${subpath}"].import.types`),
          requireTypes: stringAt(requireTypes, `exports["${subpath}"].require.types`),
        },
      ];
    }),
  );
}

// ============================================================================
// The program
// ============================================================================

/**
 * Runs `work` with the package's program and its checker: the program over tsup's entries with tsconfig.lib.json's
 * options, which emits nothing.
 *
 * @throws {Error} When tsconfig.lib.json cannot be read.
 */
function withSurface<T>(work: (surface: TypeScriptProgram) => Promise<T>): Promise<T> {
  return withTypeScriptProject(join(ROOT, "tsconfig.lib.json"), async (project) =>
    work(
      await project.createProgram(
        Object.values(tsupEntries()).map((source) => join(ROOT, source)),
        { noEmit: true, incremental: false },
      ),
    ),
  );
}

async function sourceFileOf({ program }: TypeScriptProgram, file: string): Promise<ts.SourceFile> {
  const source = await program.getSourceFile(join(ROOT, file));
  if (source === undefined) throw new Error(`${file} is not in the package's program`);
  return source;
}

/** The names an entry module exports, as the checker resolves them. */
async function exportedNames(surface: TypeScriptProgram, modulePath: string): Promise<string[]> {
  const { checker } = surface;
  const moduleSymbol = await checker.getSymbolAtLocation(await sourceFileOf(surface, modulePath));
  if (moduleSymbol === undefined) throw new Error(`${modulePath} is not a module`);
  return (await checker.getExportsOfModule(moduleSymbol)).map((symbol) => symbol.name);
}

/** The name a declaration kind contributes to an owner path, or `undefined` for a node that names no owner. */
function ownerSegment(node: ts.Node): string | undefined {
  const named =
    ts.isPropertySignatureDeclaration(node) ||
    ts.isPropertyDeclaration(node) ||
    ts.isMethodSignatureDeclaration(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isParameterDeclaration(node) ||
    ts.isInterfaceDeclaration(node) ||
    ts.isTypeAliasDeclaration(node) ||
    ts.isFunctionDeclaration(node) ||
    ts.isClassDeclaration(node) ||
    ts.isVariableDeclaration(node);
  return named && node.name !== undefined ? node.name.getText() : undefined;
}

/** The dotted path of the named declarations that enclose a node, outermost first. */
function ownerPath(node: ts.Node): string {
  const segments: string[] = [];
  for (let current: ts.Node | undefined = node; current !== undefined; current = current.parent) {
    const segment = ownerSegment(current);
    if (segment !== undefined) segments.unshift(segment);
  }
  return segments.join(".");
}

/** The type a declaration is written with: a property's, a parameter's or a variable's, an alias's, or a return type. */
function declaredTypeNode(node: ts.Node): ts.TypeNode | undefined {
  if (
    ts.isPropertySignatureDeclaration(node) ||
    ts.isPropertyDeclaration(node) ||
    ts.isParameterDeclaration(node) ||
    ts.isVariableDeclaration(node) ||
    ts.isTypeAliasDeclaration(node) ||
    ts.isMethodSignatureDeclaration(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isFunctionDeclaration(node)
  ) {
    return node.type;
  }
  return undefined;
}

/**
 * The type the declaration at `ownerPath` in `file` is written with, whitespace collapsed: the declaration the package's
 * program reads, such as `QueryTab.type` in src/lib/types.ts.
 *
 * @throws {Error} When the file is not in the program, or when no declaration or more than one at that path is written
 * with a type.
 */
async function writtenTypeAt(surface: TypeScriptProgram, file: string, path: string): Promise<string> {
  const written: string[] = [];
  const visit = (node: ts.Node): void => {
    const type = ownerSegment(node) === undefined ? undefined : declaredTypeNode(node);
    if (type !== undefined && ownerPath(node) === path) written.push(type.getText().replace(/\s+/g, " "));
    node.forEachChild(visit);
  };
  visit(await sourceFileOf(surface, file));
  if (written.length !== 1) {
    throw new Error(`${file} declares ${written.length} written types at ${path}, where this test reads exactly one`);
  }
  return written[0];
}

/**
 * The properties an interface or a type alias of `file` holds, its inherited ones included, as the checker resolves
 * them.
 *
 * @throws {Error} When the file declares no interface or type alias of that name.
 */
async function propertiesOf(surface: TypeScriptProgram, file: string, name: string): Promise<string[]> {
  const { checker } = surface;
  const declaration = (await sourceFileOf(surface, file)).statements.find(
    (statement): statement is ts.InterfaceDeclaration | ts.TypeAliasDeclaration =>
      (ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement)) && statement.name.text === name,
  );
  if (declaration === undefined) throw new Error(`${file} declares no interface or type alias ${name}`);
  return (await checker.getPropertiesOfType(await checker.getTypeAtLocation(declaration.name)))
    .map((property) => property.name)
    .sort();
}

// ============================================================================
// The tests
// ============================================================================

describe("an engine id in the published surface is text", () => {
  test("the program's roots are the package's entries: one tsup entry for each types export of package.json", () => {
    const entries = tsupEntries();
    const exports = packageExports();

    expect(NON_ENTRY_SUBPATHS.filter((subpath) => !(subpath in exports))).toEqual([]);
    expect(publishedTypesExports(exports)).toEqual(expectedTypesExports(entries));
    expect(entries).toEqual(
      Object.fromEntries(Object.keys(entries).map((entry) => [entry, `src/exports/${entry}.ts`])),
    );
  });

  test(
    "no entry of the package exports DatabaseType",
    async () => {
      const entries = Object.entries(tsupEntries());
      const names = await withSurface((surface) =>
        Promise.all(entries.map(([, source]) => exportedNames(surface, source))),
      );
      const exporting = entries
        .filter((_entry, index) => names[index].includes("DatabaseType"))
        .map(([entry]) => entry);

      expect(exporting).toEqual([]);
    },
    PROGRAM_TIMEOUT_MS,
  );

  test.each(TEXT_POSITIONS.map((position) => [position]))(
    "every published engine id position is written as text: %s",
    async (position) => {
      const [file, path] = position.split(" :: ");

      expect(`${position}: ${await withSurface((surface) => writtenTypeAt(surface, file, path))}`).toBe(
        `${position}: string`,
      );
    },
    PROGRAM_TIMEOUT_MS,
  );

  test(
    "ResultsGridProps declares no databaseType",
    async () => {
      const properties = await withSurface((surface) =>
        propertiesOf(surface, "src/components/ResultsGrid.tsx", "ResultsGridProps"),
      );

      expect(properties.length).toBeGreaterThan(0);
      expect(properties).not.toContain("databaseType");
    },
    PROGRAM_TIMEOUT_MS,
  );
});
