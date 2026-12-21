/**
 * No core source parses YAML outside src/lib/yaml/parse.ts, the module that pins the parser entry Studio has reviewed.
 *
 * The census reads every tracked code file under src/, bin/ and vscode-extension/src/ with the TypeScript parser, so
 * a comment or a string is never read as an import, and records each static `import` or `export ... from`, each
 * `require()` and each `import()` whose specifier is `yaml` or a `yaml/` subpath, with the value names it binds. A
 * type-only import binds none, and neither does a declaration file (`.d.ts`, `.d.mts`, `.d.cts`), which only states
 * types. A namespace, default or side-effect import, a re-export, a `require()` and an `import()` bind every name of
 * the package, recorded as "*".
 *
 * - Only src/lib/yaml/parse.ts imports the generated entry, src/lib/yaml/yaml-entry.generated.mjs.
 * - A core file binds no value name from `yaml` unless RECORDED_IMPORTERS lists it with exactly the names it binds and
 *   the reason it may. The record only shrinks: an entry whose file is gone, or binds fewer names than recorded, fails
 *   by name, and the entry is narrowed or deleted in the change that removes the import.
 *
 * Outside the census, by design: scripts/ (build tools that parse the repository's own files) and tests.
 */
import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, posix, resolve } from "node:path";
import * as ts from "typescript/ast";
import { parseSources } from "../../scripts/typescript-syntax.mjs";

const ROOT = resolve(import.meta.dir, "..", "..");
const PARSE_MODULE = "src/lib/yaml/parse.ts";
const GENERATED_ENTRY = "src/lib/yaml/yaml-entry.generated.mjs";
const ROOTS = ["src/", "bin/", "vscode-extension/src/"];
const CODE = /\.(c|m)?(t|j)sx?$/;
const DECLARATION = /\.d\.(c|m)?ts$/;

interface RecordedImporter {
  readonly names: readonly string[];
  readonly reason: string;
}

/** The core files that may bind value names from `yaml`, each with exactly those names and why. */
const RECORDED_IMPORTERS: Readonly<Record<string, RecordedImporter>> = {};

interface YamlImport {
  readonly specifier: string;
  readonly names: readonly string[];
}

const isYaml = (specifier: string): boolean => specifier === "yaml" || specifier.startsWith("yaml/");

/** The repository path a relative or `@/` specifier names, or null for a package specifier. */
function resolved(file: string, specifier: string): string | null {
  if (specifier.startsWith("@/")) return `src/${specifier.slice(2)}`;
  if (specifier.startsWith(".")) return posix.normalize(posix.join(posix.dirname(file), specifier));
  return null;
}

/** Every import of `yaml` or a `yaml/` subpath in `text`, and every specifier that resolves to the generated entry. */
async function importsOf(file: string, text: string): Promise<{ yaml: YamlImport[]; entry: string[] }> {
  const [source] = await parseSources([{ path: file, text }]);
  return sourceImportsOf(file, source);
}

/** Every import of `yaml` or a `yaml/` subpath in one parsed file, and every specifier naming the generated entry. */
function sourceImportsOf(file: string, source: ts.SourceFile): { yaml: YamlImport[]; entry: string[] } {
  const yaml: YamlImport[] = [];
  const entry: string[] = [];
  const declarationFile = DECLARATION.test(file);
  const note = (specifier: string, names: readonly string[]) => {
    if (resolved(file, specifier) === GENERATED_ENTRY) entry.push(specifier);
    if (isYaml(specifier)) yaml.push({ specifier, names: declarationFile ? [] : names });
  };
  const visit = (node: ts.Node): void => {
    // What TypeScript builds from a JavaScript file's JSDoc, an `@import` tag included, is a comment, so the walk does
    // not enter it: the root of each such part is flagged `Reparsed`.
    if ((node.flags & ts.NodeFlags.Reparsed) !== 0) return;
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.importClause;
      let names: string[];
      if (clause === undefined) names = ["*"];
      else if (clause.phaseModifier === ts.SyntaxKind.TypeKeyword) names = [];
      else if (clause.name !== undefined || (clause.namedBindings && ts.isNamespaceImport(clause.namedBindings))) {
        names = ["*"];
      } else {
        const bindings = clause.namedBindings as ts.NamedImports | undefined;
        names = (bindings?.elements ?? [])
          .filter((element) => !element.isTypeOnly)
          .map((element) => (element.propertyName ?? element.name).text);
      }
      note(node.moduleSpecifier.text, names);
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      note(node.moduleSpecifier.text, node.isTypeOnly ? [] : ["*"]);
    } else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === "require")) &&
      node.arguments[0] !== undefined &&
      ts.isStringLiteralLikeNode(node.arguments[0])
    ) {
      note(node.arguments[0].text, ["*"]);
    }
    node.forEachChild(visit);
  };
  visit(source);
  return { yaml, entry };
}

/** Every census failure over `files`, by path, against `recorded`. */
async function censusFailures(
  files: ReadonlyArray<{ path: string; text: string }>,
  recorded: Readonly<Record<string, RecordedImporter>> = RECORDED_IMPORTERS,
): Promise<string[]> {
  const failures: string[] = [];
  const bound = new Map<string, Set<string>>();
  const sources = await parseSources(files);
  for (const [index, { path }] of files.entries()) {
    const { yaml, entry } = sourceImportsOf(path, sources[index]);
    if (path !== PARSE_MODULE && entry.length > 0) {
      failures.push(`${path} imports ${GENERATED_ENTRY}, which only ${PARSE_MODULE} may import`);
    }
    const names = new Set(yaml.flatMap((found) => found.names));
    if (names.size > 0) bound.set(path, names);
  }
  for (const [path, names] of bound) {
    const allowed = new Set(recorded[path]?.names ?? []);
    const extra = [...names].filter((name) => !allowed.has(name)).sort();
    if (extra.length > 0) {
      failures.push(
        `${path} binds ${extra.join(", ")} from yaml: parse YAML through ${PARSE_MODULE}, or import types only`,
      );
    }
  }
  const listed = new Set(files.map(({ path }) => path));
  for (const [path, entry] of Object.entries(recorded)) {
    if (!listed.has(path)) {
      failures.push(`RECORDED_IMPORTERS lists ${path}, which is gone: delete its entry`);
      continue;
    }
    const names = bound.get(path) ?? new Set<string>();
    const unused = entry.names.filter((name) => !names.has(name));
    if (unused.length > 0) {
      failures.push(`RECORDED_IMPORTERS lists ${unused.join(", ")} for ${path}, which binds no such name: narrow it`);
    }
  }
  return failures;
}

function coreFiles(): Array<{ path: string; text: string }> {
  const tracked = execFileSync("git", ["ls-files", "-z", "--", ...ROOTS], { cwd: ROOT, encoding: "utf8" })
    .split("\0")
    .filter((path) => path !== "" && CODE.test(path));
  return tracked.map((path) => ({ path, text: readFileSync(join(ROOT, path), "utf8") }));
}

describe("the YAML parse census", () => {
  const files = coreFiles();

  test("reads the core files, the parse module among them", () => {
    expect(files.map(({ path }) => path)).toContain(PARSE_MODULE);
    expect(dirname(join(ROOT, PARSE_MODULE))).toBe(join(ROOT, "src", "lib", "yaml"));
  });

  test("only src/lib/yaml/parse.ts imports the generated entry, and a core file binds from yaml only types, or is a recorded importer, whose record only shrinks", async () => {
    expect(await censusFailures(files)).toEqual([]);
  });

  test("the parse module imports the generated entry and binds no value from yaml", async () => {
    const text = readFileSync(join(ROOT, PARSE_MODULE), "utf8");
    const { yaml, entry } = await importsOf(PARSE_MODULE, text);
    expect(entry).toEqual(["./yaml-entry.generated.mjs"]);
    expect(yaml.flatMap((found) => found.names)).toEqual([]);
  });
});

describe("the census over planted texts", () => {
  const parseModule = { path: PARSE_MODULE, text: 'import { parseDocument } from "./yaml-entry.generated.mjs";\n' };
  const plant = (text: string) => censusFailures([parseModule, { path: "src/lib/planted.ts", text }], {});

  test.each([
    ["a value import", 'import { parseDocument } from "yaml";\n', "parseDocument"],
    ["a renamed value import", 'import { parse as p } from "yaml";\n', "parse"],
    ["a namespace import", 'import * as YAML from "yaml";\n', "*"],
    ["a default import", 'import YAML from "yaml";\n', "*"],
    ["a side-effect import", 'import "yaml";\n', "*"],
    ["a subpath import", 'import { visit } from "yaml/util";\n', "visit"],
    ["a require", 'const YAML = require("yaml");\n', "*"],
    ["an import()", 'const YAML = await import("yaml");\n', "*"],
    ["a re-export", 'export { parse } from "yaml";\n', "*"],
    ["a star re-export", 'export * from "yaml";\n', "*"],
  ])("fails on %s", async (_form, text, name) => {
    expect(await plant(text)).toEqual([
      `src/lib/planted.ts binds ${name} from yaml: parse YAML through ${PARSE_MODULE}, or import types only`,
    ]);
  });

  test.each([
    ["an import type", 'import type { Document } from "yaml";\n'],
    ["type-only specifiers", 'import { type Document, type YAMLMap } from "yaml";\n'],
    ["a type-only re-export", 'export type { Document } from "yaml";\n'],
    ["a comment and a string", '// import { parse } from "yaml";\nconst s = \'require("yaml")\';\n'],
  ])("passes %s", async (_form, text) => {
    expect(await plant(text)).toEqual([]);
  });

  test("passes a declaration file, which states types only", async () => {
    const declaration = { path: "src/lib/planted.d.mts", text: 'export * from "yaml";\n' };
    expect(await censusFailures([parseModule, declaration], {})).toEqual([]);
  });

  test("passes what a JSDoc comment writes in a JavaScript file, an @import of the generated entry included", async () => {
    const javascript = {
      path: "bin/lib/planted.mjs",
      text: [
        '/** @import { YAMLMap } from "../../src/lib/yaml/yaml-entry.generated.mjs" */',
        '/** @param {import("yaml").Document} document */',
        "export function planted(document) {",
        "  return document;",
        "}",
        "",
      ].join("\n"),
    };
    expect(await censusFailures([parseModule, javascript], {})).toEqual([]);
  });

  test("fails on another file importing the generated entry, by relative or alias specifier", async () => {
    expect(
      await censusFailures(
        [
          parseModule,
          {
            path: "src/lib/seed/planted.ts",
            text: 'import { parseDocument } from "../yaml/yaml-entry.generated.mjs";\n',
          },
          {
            path: "src/app/planted.ts",
            text: 'import { parseDocument } from "@/lib/yaml/yaml-entry.generated.mjs";\n',
          },
        ],
        {},
      ),
    ).toEqual([
      `src/lib/seed/planted.ts imports ${GENERATED_ENTRY}, which only ${PARSE_MODULE} may import`,
      `src/app/planted.ts imports ${GENERATED_ENTRY}, which only ${PARSE_MODULE} may import`,
    ]);
  });

  test("a recorded importer passes with exactly its names, and its record only shrinks", async () => {
    const recorded = { "src/lib/planted.ts": { names: ["parse", "stringify"], reason: "planted" } };
    const files = (text: string) => [parseModule, { path: "src/lib/planted.ts", text }];
    expect(await censusFailures(files('import { parse, stringify } from "yaml";\n'), recorded)).toEqual([]);
    expect(await censusFailures(files('import { stringify } from "yaml";\n'), recorded)).toEqual([
      "RECORDED_IMPORTERS lists parse for src/lib/planted.ts, which binds no such name: narrow it",
    ]);
    expect(await censusFailures([parseModule], recorded)).toEqual([
      "RECORDED_IMPORTERS lists src/lib/planted.ts, which is gone: delete its entry",
    ]);
    expect(await censusFailures(files('import { parse, stringify, parseDocument } from "yaml";\n'), recorded)).toEqual([
      `src/lib/planted.ts binds parseDocument from yaml: parse YAML through ${PARSE_MODULE}, or import types only`,
    ]);
  });
});
