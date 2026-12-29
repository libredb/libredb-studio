/**
 * The vector family's content guard (vector-family spec 3.2): the shared modules name no engine and hold no
 * engine's vocabulary, and each exports exactly the symbols listed here.
 *
 * Over the whole text of every file of src/lib/db/vector/ and src/lib/db/console/, code and comments alike, it
 * refuses an engine's name, a vendor's path, and an engine's own spelling of a vector type, a metric or an index.
 * Each spelling matches case-sensitively on word boundaries, so `squared Euclidean` and the lower-case union
 * members `cosine` and `hnsw` pass; an engine's name matches in any case and anywhere, inside an identifier too.
 * The refused names are the id of every external engine the repository ships, as tests/helpers/shipped-engines.ts
 * lists them, so an engine is refused from the day it ships, and the vendor names no declaration states.
 * The files are every file under the two directories, whatever its depth and extension. The exported symbol set of
 * every file is listed exactly, so a symbol with one reader cannot enter a shared module unnoticed: adding an
 * export is an edit of this list, which a reviewer sees. src/lib/db/utils/server-text.ts, which providers and
 * core's provider-text and Google auth modules read, is held to the engine-name rule and to its two exports.
 *
 * The SDK's vector and console entries, which core's vector modules and its console grammar and tagged JSON modules
 * re-export, are the SDK's own: their text and their exact exports are held by the plugins repository's guards.
 */
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as ts from "typescript/ast";
import { parseSources, type SourceText } from "../../../../scripts/typescript-syntax.mjs";
import { shippedEngines } from "../../../helpers/shipped-engines";

const ROOT = join(import.meta.dir, "..", "..", "..", "..");
const DIRECTORIES = ["src/lib/db/vector", "src/lib/db/console"];
const SERVER_TEXT = "src/lib/db/utils/server-text.ts";

/** Vendor names no engine declaration states, refused beside the engines' ids. */
const VENDOR_NAMES: readonly string[] = ["zilliz"];

/** The id of every external engine the repository ships, as tests/helpers/shipped-engines.ts lists them. */
function externalEngineIds(): string[] {
  return shippedEngines()
    .filter(({ declaration }) => declaration.location === "external")
    .map(({ id }) => id);
}

/** Every refused name: each external engine's id and each vendor name. */
function refusedNames(): string[] {
  return [...externalEngineIds(), ...VENDOR_NAMES];
}

/**
 * One external engine id that holds no other refused name, chosen at run time, so a planted form yields one
 * finding.
 */
function isolatedEngineId(): string {
  const names = refusedNames();
  const word = externalEngineIds().find((id) => names.every((other) => other === id || !id.includes(other)));
  if (word === undefined) throw new Error("every external engine id holds another refused name");
  return word;
}

/**
 * One pattern per refused name, in any case and anywhere in the text, inside an identifier included: an identifier's
 * part names an engine as a comment's word does.
 */
const ENGINE_NAMES: readonly RegExp[] = refusedNames().map((name) => new RegExp(name, "i"));
const VENDOR_PATHS: readonly string[] = ["/v2/vectordb/", "collections/{"];
const NATIVE_SPELLINGS: readonly string[] = [
  "FloatVector",
  "SparseFloatVector",
  "Float16Vector",
  "BFloat16Vector",
  "Int8Vector",
  "BinaryVector",
  "COSINE",
  "Euclid",
  "HNSW",
  "AUTOINDEX",
];

/** Every file's exported symbols, sorted. A change here is a reviewed change to what the shared modules publish. */
const EXPORTS: Readonly<Record<string, readonly string[]>> = {
  "src/lib/db/console/completion.ts": ["RouteCompletion", "routeCompletions"],
  "src/lib/db/console/dialect.ts": ["ConsoleDialectSpec", "RequestRefusal", "RouteSpec", "ValidationPhase"],
  "src/lib/db/console/format.ts": ["formatConsole"],
  "src/lib/db/console/lexer.ts": [
    "ConsoleLineState",
    "ConsoleToken",
    "ConsoleTokenKind",
    "INITIAL_CONSOLE_STATE",
    "consoleLineStatesEqual",
    "tokenizeLine",
  ],
  "src/lib/db/console/parser.ts": [
    "ConsoleRefusal",
    "ConsoleRefusalCode",
    "ConsoleText",
    "consoleTokens",
    "readConsoleBody",
  ],
  "src/lib/db/console/tagged-json.ts": ["TaggedObject"],
  "src/lib/db/vector/sparse.ts": ["SparseVector", "sparseFromCell"],
  "src/lib/db/vector/types.ts": ["SparseEncoding", "VectorColumn", "VectorDType", "VectorKind"],
  [SERVER_TEXT]: ["secretForms"],
};

const sortedNames = (names: Iterable<string>): string[] => [...names].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

/** The names a file exports: declarations marked export, and the names of export lists; `*` for a star re-export. */
async function exportedNames(file: string, text: string): Promise<string[]> {
  const [names] = await exportedNamesOf([{ path: file, text }]);
  return names;
}

/** The names each of `sources` exports, as `exportedNames` reads them, in their order, from one parse. */
async function exportedNamesOf(sources: readonly SourceText[]): Promise<string[][]> {
  return (await parseSources(sources)).map(exportedNamesIn);
}

/** The names one parsed file exports. */
function exportedNamesIn(source: ts.SourceFile): string[] {
  const names = new Set<string>();
  const exported = (node: ts.Node) =>
    ts.canHaveModifiers(node) &&
    (node.getModifiers() ?? []).some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword);
  for (const statement of source.statements) {
    if (ts.isExportDeclaration(statement)) {
      const clause = statement.exportClause;
      if (clause === undefined) names.add("*");
      else if (ts.isNamedExports(clause)) for (const element of clause.elements) names.add(element.name.text);
      else names.add(clause.name.text);
    } else if (ts.isExportAssignment(statement)) {
      names.add("default");
    } else if (exported(statement)) {
      if (ts.isVariableStatement(statement)) {
        for (const declaration of statement.declarationList.declarations) names.add(declaration.name.getText());
      } else if (
        (ts.isFunctionDeclaration(statement) ||
          ts.isClassDeclaration(statement) ||
          ts.isInterfaceDeclaration(statement) ||
          ts.isTypeAliasDeclaration(statement) ||
          ts.isEnumDeclaration(statement)) &&
        statement.name !== undefined
      ) {
        names.add(statement.name.text);
      }
    }
  }
  return sortedNames(names);
}

/** What one shared file holds that the rule refuses, as findings. */
function contentFindings(file: string, text: string, engineNamesOnly = false): string[] {
  const findings: string[] = [];
  for (const pattern of ENGINE_NAMES) {
    const match = pattern.exec(text);
    if (match !== null) findings.push(`content: ${file} names the engine ${match[0]}`);
  }
  if (engineNamesOnly) return findings;
  for (const path of VENDOR_PATHS)
    if (text.includes(path)) findings.push(`content: ${file} holds the vendor path ${path}`);
  for (const spelling of NATIVE_SPELLINGS) {
    if (new RegExp(`\\b${spelling}\\b`).test(text))
      findings.push(`content: ${file} holds the native spelling ${spelling}`);
  }
  return findings;
}

async function exportFindings(file: string, text: string): Promise<string[]> {
  const [findings] = await exportFindingsOf([{ path: file, text }]);
  return findings;
}

/** The export findings of each of `sources`, as `exportFindings` names them, in their order, from one parse. */
async function exportFindingsOf(sources: readonly SourceText[]): Promise<string[][]> {
  const names = await exportedNamesOf(sources);
  return sources.map(({ path: file }, index) => {
    const listed = new Set(EXPORTS[file] ?? []);
    const found = names[index];
    return [
      ...found
        .filter((name) => !listed.has(name))
        .map((name) => `exports: ${file} exports ${name}, which this guard's list does not hold`),
      ...[...listed]
        .filter((name) => !found.includes(name))
        .map((name) => `exports: ${file} no longer exports ${name}, which this guard's list holds`),
    ];
  });
}

const read = (file: string) => readFileSync(join(ROOT, file), "utf8");
/** Every file under the two shared directories, whatever its depth and its extension. */
const sharedFiles = (root = ROOT): string[] =>
  DIRECTORIES.flatMap((directory) =>
    readdirSync(join(root, directory), { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => `${entry.parentPath.slice(root.length + 1)}/${entry.name}`.split("\\").join("/")),
  ).sort();

describe("the shared vector and console modules (spec 3.2)", () => {
  test("are exactly the files the export list names", () => {
    expect(sharedFiles()).toEqual(
      Object.keys(EXPORTS)
        .filter((file) => file !== SERVER_TEXT)
        .sort(),
    );
  });

  test("name no engine and hold no vendor path or native spelling, in code or comments", () => {
    expect(sharedFiles().flatMap((file) => contentFindings(file, read(file)))).toEqual([]);
  });

  test("export exactly the listed symbols", async () => {
    expect((await exportFindingsOf(sharedFiles().map((file) => ({ path: file, text: read(file) })))).flat()).toEqual(
      [],
    );
  });

  test("server-text.ts names no engine and exports exactly secretForms and holdsSecretForm", async () => {
    expect(contentFindings(SERVER_TEXT, read(SERVER_TEXT), true)).toEqual([]);
    expect(await exportedNames(SERVER_TEXT, read(SERVER_TEXT))).toEqual(["holdsSecretForm", "secretForms"]);
  });
});

describe("planted violations fail by name, and the near misses pass", () => {
  const score = "src/lib/db/vector/sparse.ts";

  test.each([
    ["// a squared Euclidean distance\n"],
    ['const metric: "cosine" | "hnsw" = "cosine";\n'],
    ["// cosineSimilarity and hnswIndex are not the native spellings\n"],
    ["// the Euclidean norm\n"],
  ])("%p passes", (planted) => {
    expect(contentFindings(score, planted + read(score))).toEqual([]);
  });

  test.each([
    ["// Euclid\n", "content: src/lib/db/vector/sparse.ts holds the native spelling Euclid"],
    ['const index = "HNSW";\n', "content: src/lib/db/vector/sparse.ts holds the native spelling HNSW"],
    ["// COSINE scores\n", "content: src/lib/db/vector/sparse.ts holds the native spelling COSINE"],
    ["// a BFloat16Vector field\n", "content: src/lib/db/vector/sparse.ts holds the native spelling BFloat16Vector"],
    ["// AUTOINDEX\n", "content: src/lib/db/vector/sparse.ts holds the native spelling AUTOINDEX"],
    [
      'const route = "collections/{name}";\n',
      "content: src/lib/db/vector/sparse.ts holds the vendor path collections/{",
    ],
    ['const prefix = "/v2/vectordb/";\n', "content: src/lib/db/vector/sparse.ts holds the vendor path /v2/vectordb/"],
    ["// Zilliz Cloud\n", "content: src/lib/db/vector/sparse.ts names the engine Zilliz"],
    ["// zillizcloud\n", "content: src/lib/db/vector/sparse.ts names the engine zilliz"],
  ])("%p fails by name", (planted, finding) => {
    expect(contentFindings(score, planted + read(score))).toEqual([finding]);
  });

  test("an external engine's name planted in a shared file fails by name, for every engine the repository ships", () => {
    for (const word of externalEngineIds()) {
      expect(contentFindings(score, `const host = "${word}";\n${read(score)}`)).toContain(
        `content: ${score} names the engine ${word}`,
      );
    }
  });

  test("an engine's name fails in any case and inside an identifier: lower and upper case, an identifier's first and later part, a constant", () => {
    const word = isolatedEngineId();
    const capitalised = word[0].toUpperCase() + word.slice(1);
    for (const [planted, named] of [
      [`// as ${capitalised} answers\n`, capitalised],
      [`const host = "${word}";\n`, word],
      [`const ${word}Routes = 1;\n`, word],
      [`const is${capitalised} = false;\n`, capitalised],
      [`const ${word.toUpperCase()}_PREFIX = "";\n`, word.toUpperCase()],
      [`const ${word}_key = 1;\n`, word],
    ]) {
      expect(contentFindings(score, planted + read(score))).toEqual([`content: ${score} names the engine ${named}`]);
    }
  });

  test("the refused names are every external shipped engine's id, and no embedded one", () => {
    const engines = shippedEngines();
    const external = engines.filter(({ declaration }) => declaration.location === "external").map(({ id }) => id);
    const embedded = engines.filter(({ declaration }) => declaration.location === "embedded").map(({ id }) => id);
    expect(refusedNames().length).toBeGreaterThan(1);
    expect(refusedNames()).toEqual(expect.arrayContaining(external));
    for (const id of embedded) expect(refusedNames()).not.toContain(id);
  });

  test("an export the list does not hold fails, and so does one the file stopped exporting", async () => {
    expect(await exportFindings(score, `${read(score)}\nexport const oneReader = 1;\n`)).toEqual([
      "exports: src/lib/db/vector/sparse.ts exports oneReader, which this guard's list does not hold",
    ]);
    expect(await exportFindings(score, read(score).replace(", sparseFromCell }", " }"))).toEqual([
      "exports: src/lib/db/vector/sparse.ts no longer exports sparseFromCell, which this guard's list holds",
    ]);
  });

  test("a re-export counts, by name and as a star", async () => {
    expect(
      await exportedNames(
        "x.ts",
        'export { a, b as c } from "./y";\nexport * from "./z";\nexport * as w from "./v";\n',
      ),
    ).toEqual(["*", "a", "c", "w"]);
  });

  test("a file in a subdirectory and a .tsx file are listed, so neither escapes the rule or the export list", () => {
    const root = mkdtempSync(join(tmpdir(), "content-guard-"));
    try {
      mkdirSync(join(root, "src/lib/db/vector/nested"), { recursive: true });
      mkdirSync(join(root, "src/lib/db/console"), { recursive: true });
      writeFileSync(join(root, "src/lib/db/vector/a.ts"), "");
      writeFileSync(join(root, "src/lib/db/vector/nested/b.ts"), "");
      writeFileSync(join(root, "src/lib/db/console/cell.tsx"), "");
      expect(sharedFiles(root)).toEqual([
        "src/lib/db/console/cell.tsx",
        "src/lib/db/vector/a.ts",
        "src/lib/db/vector/nested/b.ts",
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("an engine's name in server-text.ts fails", () => {
    const word = isolatedEngineId();
    const capitalised = word[0].toUpperCase() + word.slice(1);
    expect(contentFindings(SERVER_TEXT, `// the ${capitalised} api-key\n${read(SERVER_TEXT)}`, true)).toEqual([
      `content: src/lib/db/utils/server-text.ts names the engine ${capitalised}`,
    ]);
  });
});
