/**
 * The vector family's seam guard (vector-family spec 3.2): the browser-safe set imports nothing but itself.
 *
 * The set is every file of src/lib/db/vector/ and src/lib/db/console/, and src/lib/editor/console-language.ts. A member
 * may import another member; the SDK's vector and console entries (`@libredb/provider-sdk/vector`,
 * `@libredb/provider-sdk/console`), which core's vector modules and its tagged JSON module re-export; types, and only
 * types, from @/lib/types and from the SDK's calls entry (`@libredb/provider-sdk/calls`); the error classes of
 * @/lib/db/errors; the SDK's table of absent readings (`@libredb/provider-sdk/absent-readings`), through which the
 * console parser reads a left-out member as every composer does; and, for the editor file alone, types from
 * monaco-editor. Nothing else: no Node built-in, no provider module, no other SDK entry, no other module of the
 * repository, and no engine's name anywhere in the file, in any case and inside an identifier too. An SDK import is
 * judged by its specifier, each one an entry of Studio's browser list (tests/helpers/sdk-browser-entries.ts); what the
 * SDK's entries reach and what their files name is the SDK's own guard's in the plugins repository. The refused names
 * are the id of every external engine the repository ships, as tests/helpers/shipped-engines.ts lists them, so an
 * engine is refused from the day it ships, and the vendor names no declaration states. Module names are resolved as
 * TypeScript resolves them, with the repository's tsconfig, so an alias counts as well as a relative path.
 *
 * Each rule is proven both ways: the real sources pass, and a violation planted in a copy of a real file's text
 * fails by name. The guard is syntactic: a module name built at run time is refused as not a plain string rather than
 * chased.
 */
import { describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { isBuiltin } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as ts from "typescript/ast";
import { isSdkSpecifier, SDK_BROWSER_ENTRIES } from "../../../helpers/sdk-browser-entries";
import { shippedEngines } from "../../../helpers/shipped-engines";
import { type TypeScriptProject, withTypeScriptProject } from "../../../helpers/typescript-project";
import { parseSources, type SourceText } from "../../../../scripts/typescript-syntax.mjs";

const ROOT = join(import.meta.dir, "..", "..", "..", "..");
const DIRECTORIES = ["src/lib/db/vector", "src/lib/db/console"];
const EDITOR_FILE = "src/lib/editor/console-language.ts";
const TYPES_ONLY = new Set(["src/lib/types.ts"]);
const ANY_IMPORT = new Set(["src/lib/db/errors.ts"]);
/** The SDK entries a member may import, by specifier. */
const SDK_ANY_IMPORT: readonly string[] = [
  "@libredb/provider-sdk/absent-readings",
  "@libredb/provider-sdk/console",
  "@libredb/provider-sdk/vector",
];
/** The SDK entry a member takes types, and only types, from. */
const SDK_TYPES_ONLY: readonly string[] = ["@libredb/provider-sdk/calls"];
/** Vendor names no engine declaration states, refused beside the engines' ids. */
const VENDOR_NAMES: readonly string[] = ["zilliz"];

/** The id of every external engine the repository ships, as tests/helpers/shipped-engines.ts lists them. */
function externalEngineIds(): string[] {
  return shippedEngines()
    .filter(({ declaration }) => declaration.location === "external")
    .map(({ id }) => id);
}

/**
 * Every refused name: each external engine's id and each vendor name, longest first, so a name holding another
 * matches whole.
 */
function refusedNames(): string[] {
  return [...externalEngineIds(), ...VENDOR_NAMES].sort((left, right) => right.length - left.length);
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
 * A refused name in any case and anywhere, inside an identifier included: an identifier's part names an engine as a
 * comment's word does.
 */
const ENGINE_NAMES = new RegExp(`(${refusedNames().join("|")})`, "i");

/**
 * Every file of the browser-safe set, as repository-relative paths: every file under the two directories, whatever
 * its depth and its extension, and the editor file.
 */
function browserSafeFiles(root = ROOT): string[] {
  const members = DIRECTORIES.flatMap((directory) =>
    readdirSync(join(root, directory), { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => `${entry.parentPath.slice(root.length + 1)}/${entry.name}`.split("\\").join("/")),
  );
  return [...members, EDITOR_FILE].sort();
}

const canonical = (path: string): string => realpathSync.native(path).split("\\").join("/");

async function resolved(
  project: TypeScriptProject,
  specifier: string,
  containing: string,
): Promise<string | undefined> {
  const resolution = await project.resolveModuleName(specifier, containing);
  return resolution === undefined ? undefined : canonical(resolution.resolvedFileName);
}

interface Reference {
  readonly specifier: string | undefined;
  readonly typeOnly: boolean;
}

/** Every module a file loads: an import, a re-export, an import type, import() and require(). */
async function references(file: string, text: string): Promise<Reference[]> {
  const [source] = await parseSources([{ path: file, text }]);
  return referencesIn(source);
}

/** Every module a parsed file loads: an import, a re-export, an import type, import() and require(). */
function referencesIn(source: ts.SourceFile): Reference[] {
  const found: Reference[] = [];
  const plain = (node: ts.Node | undefined) =>
    node !== undefined && ts.isStringLiteralLikeNode(node) ? node.text : undefined;
  const visit = (node: ts.Node) => {
    // A JavaScript file's tree also holds the types its JSDoc writes, reparsed as nodes (`@param {import("x").T}`); the
    // guard reads the code alone, as it always has.
    if (node.flags & ts.NodeFlags.Reparsed) return;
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
      found.push({ specifier: plain(node.moduleSpecifier), typeOnly });
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier !== undefined) {
      found.push({ specifier: plain(node.moduleSpecifier), typeOnly: node.isTypeOnly });
    } else if (ts.isImportTypeNode(node)) {
      const argument = node.argument;
      found.push({ specifier: ts.isLiteralTypeNode(argument) ? plain(argument.literal) : undefined, typeOnly: true });
    } else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === "require"))
    ) {
      found.push({ specifier: plain(node.arguments[0]), typeOnly: false });
    }
    node.forEachChild(visit);
  };
  visit(source);
  return found;
}

/** What the given files of the set do that the set does not allow, as findings, file by file. */
async function seamFindings(sources: readonly SourceText[]): Promise<string[]> {
  const trees = await parseSources(sources);
  return withTypeScriptProject(join(ROOT, "tsconfig.json"), async (project) => {
    const findings: string[] = [];
    for (const [index, { path, text }] of sources.entries()) {
      // oxlint-disable-next-line no-await-in-loop -- the files run in turn, so the API serves one file at a time.
      findings.push(...(await fileSeamFindings(project, path, text, trees[index])));
    }
    return findings;
  });
}

/** What one file of the set, parsed as `source`, does that the set does not allow, as findings. */
async function fileSeamFindings(
  project: TypeScriptProject,
  file: string,
  text: string,
  source: ts.SourceFile,
): Promise<string[]> {
  const members = new Set(browserSafeFiles().map((member) => canonical(join(ROOT, member))));
  const shared = (paths: ReadonlySet<string>) =>
    new Set([...paths].filter((path) => existsSync(join(ROOT, path))).map((path) => canonical(join(ROOT, path))));
  const typesOnly = shared(TYPES_ONLY);
  const anyImport = shared(ANY_IMPORT);
  const findings: string[] = [];
  for (const { specifier, typeOnly } of referencesIn(source)) {
    if (specifier === undefined) {
      findings.push(`browser-safe set: ${file} loads a module whose name is not a plain string`);
      continue;
    }
    if (isBuiltin(specifier) || specifier.startsWith("bun:")) {
      findings.push(`browser-safe set: ${file} imports ${specifier}, a runtime built-in`);
      continue;
    }
    if (specifier === "monaco-editor" && file === EDITOR_FILE) {
      if (!typeOnly)
        findings.push(
          `browser-safe set: ${file} imports a value from monaco-editor; it takes types, and only types, from it`,
        );
      continue;
    }
    if (isSdkSpecifier(specifier)) {
      if (SDK_TYPES_ONLY.includes(specifier)) {
        if (!typeOnly)
          findings.push(
            `browser-safe set: ${file} imports a value from ${specifier}; it takes types, and only types, from it`,
          );
      } else if (!SDK_ANY_IMPORT.includes(specifier)) {
        findings.push(`browser-safe set: ${file} imports ${specifier}, which the browser-safe set does not allow`);
      }
      continue;
    }
    // oxlint-disable-next-line no-await-in-loop -- the references resolve in turn, one API request at a time.
    const target = await resolved(project, specifier, join(ROOT, file));
    if (target !== undefined && typesOnly.has(target)) {
      if (!typeOnly)
        findings.push(
          `browser-safe set: ${file} imports a value from ${specifier}; it takes types, and only types, from it`,
        );
    } else if (target === undefined || (!members.has(target) && !anyImport.has(target))) {
      findings.push(`browser-safe set: ${file} imports ${specifier}, which the browser-safe set does not allow`);
    }
  }
  const engine = ENGINE_NAMES.exec(text);
  if (engine !== null) findings.push(`browser-safe set: ${file} names the engine ${engine[1]}`);
  return findings;
}

const read = (file: string) => readFileSync(join(ROOT, file), "utf8");

describe("the browser-safe set imports nothing but itself (spec 3.2)", () => {
  test("every file of the set holds the rule", async () => {
    const files = browserSafeFiles();
    expect(files).toContain(EDITOR_FILE);
    expect(files).toContain("src/lib/db/console/parser.ts");
    expect(files).toContain("src/lib/db/vector/sparse.ts");
    expect(await seamFindings(files.map((file) => ({ path: file, text: read(file) })))).toEqual([]);
  });

  test("every SDK entry a member may import is one of Studio's browser SDK entries", () => {
    expect([...SDK_ANY_IMPORT, ...SDK_TYPES_ONLY].filter((entry) => !SDK_BROWSER_ENTRIES.includes(entry))).toEqual([]);
  });

  test("the detector reads real code: the set's own imports name members, the shared modules and the SDK's entries", async () => {
    expect(await references("sparse.ts", read("src/lib/db/vector/sparse.ts"))).toContainEqual({
      specifier: "@libredb/provider-sdk/vector",
      typeOnly: false,
    });
    expect(await references("types.ts", read("src/lib/db/vector/types.ts"))).toContainEqual({
      specifier: "@libredb/provider-sdk/calls",
      typeOnly: true,
    });
    expect(await references("dialect.ts", read("src/lib/db/console/dialect.ts"))).toContainEqual({
      specifier: "@/lib/db/errors",
      typeOnly: false,
    });
    expect(await references(EDITOR_FILE, read(EDITOR_FILE))).toContainEqual({
      specifier: "monaco-editor",
      typeOnly: true,
    });
    expect(
      (await references("tagged-json.ts", read("src/lib/db/console/tagged-json.ts"))).map(
        (reference) => reference.specifier,
      ),
    ).toEqual(["@libredb/provider-sdk/console"]);
  });
});

describe("planted violations fail by name", () => {
  test.each([
    [
      "src/lib/db/vector/sparse.ts",
      'import { readFileSync } from "node:fs";\n',
      "browser-safe set: src/lib/db/vector/sparse.ts imports node:fs, a runtime built-in",
    ],
    [
      "src/lib/db/vector/sparse.ts",
      'import { checkExecuteAnswer } from "@libredb/provider-sdk/calls";\n',
      "browser-safe set: src/lib/db/vector/sparse.ts imports a value from @libredb/provider-sdk/calls; it takes types, and only types, from it",
    ],
    [
      "src/lib/db/console/tagged-json.ts",
      'import { validateManifest } from "@libredb/provider-sdk/manifest";\n',
      "browser-safe set: src/lib/db/console/tagged-json.ts imports @libredb/provider-sdk/manifest, which the browser-safe set does not allow",
    ],
    [
      "src/lib/db/vector/types.ts",
      'import { splitStatements } from "@libredb/provider-sdk/sql";\n',
      "browser-safe set: src/lib/db/vector/types.ts imports @libredb/provider-sdk/sql, which the browser-safe set does not allow",
    ],
    [
      "src/lib/db/console/lexer.ts",
      'export * from "@libredb/provider-sdk";\n',
      "browser-safe set: src/lib/db/console/lexer.ts imports @libredb/provider-sdk, which the browser-safe set does not allow",
    ],
    [
      "src/lib/db/console/lexer.ts",
      'import { Buffer } from "buffer";\n',
      "browser-safe set: src/lib/db/console/lexer.ts imports buffer, a runtime built-in",
    ],
    [
      "src/lib/db/vector/types.ts",
      'import { cn } from "@/lib/utils";\n',
      "browser-safe set: src/lib/db/vector/types.ts imports @/lib/utils, which the browser-safe set does not allow",
    ],
    [
      "src/lib/db/vector/types.ts",
      'import { QueryWarning as Warning } from "@/lib/types";\n',
      "browser-safe set: src/lib/db/vector/types.ts imports a value from @/lib/types; it takes types, and only types, from it",
    ],
    [
      EDITOR_FILE,
      'import * as monacoValue from "monaco-editor";\n',
      "browser-safe set: src/lib/editor/console-language.ts imports a value from monaco-editor; it takes types, and only types, from it",
    ],
    [
      "src/lib/db/vector/sparse.ts",
      'import type * as Monaco from "monaco-editor";\n',
      "browser-safe set: src/lib/db/vector/sparse.ts imports monaco-editor, which the browser-safe set does not allow",
    ],
    [
      "src/lib/db/console/completion.ts",
      'const lexer = await import(["./lex", "er"].join(""));\n',
      "browser-safe set: src/lib/db/console/completion.ts loads a module whose name is not a plain string",
    ],
    [
      "src/lib/db/vector/sparse.ts",
      "// zillizcloud\n",
      "browser-safe set: src/lib/db/vector/sparse.ts names the engine zilliz",
    ],
  ])("%s with %p fails", async (file, planted, finding) => {
    expect(await seamFindings([{ path: file, text: planted + read(file) }])).toEqual([finding]);
  });

  test("an external engine's name planted in a real file fails by name, for every engine the repository ships", async () => {
    const file = "src/lib/db/vector/types.ts";
    const words = externalEngineIds();
    expect(words.length).toBeGreaterThan(1);
    // Each name is planted alone, in a source of its own; one call reads them all, so one parser child serves them.
    const planted = words.map((word) => ({ path: file, text: `const label = "${word}";\n${read(file)}` }));
    expect(await seamFindings(planted)).toEqual(
      words.map((word) => `browser-safe set: ${file} names the engine ${word}`),
    );
  });

  test("an engine's name fails in any case and inside an identifier: lower and upper case, an identifier's first and later part, a constant", async () => {
    const word = isolatedEngineId();
    const capitalised = word[0].toUpperCase() + word.slice(1);
    const file = "src/lib/db/vector/sparse.ts";
    for (const [planted, named] of [
      [`const label = "${word}";\n`, word],
      [`// reads ${capitalised} answers\n`, capitalised],
      [`const ${word}Routes = 1;\n`, word],
      [`const is${capitalised} = false;\n`, capitalised],
      [`const ${word.toUpperCase()}_PREFIX = "";\n`, word.toUpperCase()],
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- each form is planted alone.
      expect(await seamFindings([{ path: file, text: planted + read(file) }])).toEqual([
        `browser-safe set: ${file} names the engine ${named}`,
      ]);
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

  test.each([
    ["src/lib/db/vector/types.ts", 'import type { QueryResult } from "@/lib/types";\n'],
    ["src/lib/db/vector/sparse.ts", 'import { QueryError } from "@/lib/db/errors";\n'],
    ["src/lib/db/vector/sparse.ts", 'import { taggedNumber } from "../console/tagged-json";\n'],
    ["src/lib/db/console/completion.ts", 'import type { SparseVector } from "@/lib/db/vector/sparse";\n'],
    ["src/lib/db/vector/types.ts", 'import { probeVector } from "@libredb/provider-sdk/vector";\n'],
    ["src/lib/db/console/completion.ts", 'import type { CallContext } from "@libredb/provider-sdk/calls";\n'],
  ])("%s with %p passes", async (file, planted) => {
    expect(await seamFindings([{ path: file, text: planted + read(file) }])).toEqual([]);
  });
});

describe("the set is every file under its directories", () => {
  test("a file in a subdirectory and a .tsx file are members, so neither escapes the rule", () => {
    const root = mkdtempSync(join(tmpdir(), "seam-guard-"));
    try {
      mkdirSync(join(root, "src/lib/db/vector/nested"), { recursive: true });
      mkdirSync(join(root, "src/lib/db/console"), { recursive: true });
      writeFileSync(join(root, "src/lib/db/vector/a.ts"), "");
      writeFileSync(join(root, "src/lib/db/vector/nested/b.ts"), "");
      writeFileSync(join(root, "src/lib/db/console/cell.tsx"), "");
      expect(browserSafeFiles(root)).toEqual([
        "src/lib/db/console/cell.tsx",
        "src/lib/db/vector/a.ts",
        "src/lib/db/vector/nested/b.ts",
        EDITOR_FILE,
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("a .tsx member is read as the rule reads a .ts one", async () => {
    expect(
      await seamFindings([
        {
          path: "src/lib/db/vector/cell.tsx",
          text: 'import { readFileSync } from "node:fs";\nexport const cell = <b />;\n',
        },
      ]),
    ).toEqual(["browser-safe set: src/lib/db/vector/cell.tsx imports node:fs, a runtime built-in"]);
  });
});
