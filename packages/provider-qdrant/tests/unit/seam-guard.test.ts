/**
 * The Qdrant request language's modules import only each other (vector-family spec 6.11): routes.ts and request.ts
 * read a console text, and generators.ts and type-spelling.ts write one, so each may import the other request-language
 * modules, the SDK's console and vector entries, the package's error classes, and types, and only types, from the
 * SDK's calls and manifest entries and from client.ts. Never qdrant-vocabulary.ts, results.ts, execute.ts or any other
 * module, and never a runtime built-in: the language reads and writes text and holds no I/O, so the same code runs
 * under Bun and Node (request-runtimes.test.ts). In the legacy provider these modules were shipped to the browser; the
 * package ships none, since the browser reads the console's grammar from the manifest's console data. Module names
 * are resolved as TypeScript resolves them, so an alias counts, and every form that loads a module is read: `from`, a
 * side-effect import, a re-export, `import()` and `require()`.
 *
 * Each rule is proven both ways: the real sources pass, and a violation planted in a copy of a real file's text
 * fails by name.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync, realpathSync } from "node:fs";
import { isBuiltin } from "node:module";
import { join } from "node:path";
import ts from "typescript";

const ROOT = join(import.meta.dir, "..", "..");
const PROVIDER = "src";
const BROWSER_MODULES = ["routes.ts", "request.ts", "generators.ts", "type-spelling.ts"].map(
  (name) => `${PROVIDER}/${name}`,
);
const canonical = (path: string): string => realpathSync.native(path).split("\\").join("/");

/** How the package's modules resolve a name: the bundler's rules, which read the SDK's `exports` map. */
const COMPILER_OPTIONS: ts.CompilerOptions = {
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  resolveJsonModule: true,
};

/** Where `specifier` resolves from `containing`: a path under the package, or the canonical path of an SDK file. */
function resolved(specifier: string, containing: string): string | undefined {
  const resolution = ts.resolveModuleName(specifier, containing, COMPILER_OPTIONS, ts.sys).resolvedModule;
  if (resolution === undefined) return undefined;
  const target = canonical(resolution.resolvedFileName);
  const root = `${canonical(ROOT)}/`;
  return target.startsWith(root) ? target.slice(root.length) : target;
}

const sdk = (entry: string): string => {
  const target = resolved(`@libredb/provider-sdk/${entry}`, join(ROOT, PROVIDER, "routes.ts"));
  if (target === undefined) throw new Error(`the SDK's ${entry} entry does not resolve`);
  return target;
};
const SHARED_ENTRIES = [sdk("console"), sdk("vector")];
const TYPES_ONLY = [sdk("calls"), sdk("manifest"), `${PROVIDER}/client.ts`];
const ANY_IMPORT = [`${PROVIDER}/errors.ts`];

interface Reference {
  readonly specifier: string | undefined;
  readonly typeOnly: boolean;
}

/** Every module a file loads: an import, a re-export, an import type, import() and require(). */
function references(file: string, text: string): Reference[] {
  const found: Reference[] = [];
  const plain = (node: ts.Node | undefined) =>
    node !== undefined && ts.isStringLiteralLike(node) ? node.text : undefined;
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause;
      const bindings = clause?.namedBindings;
      const typeOnly =
        clause !== undefined &&
        (clause.isTypeOnly ||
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
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true));
  return found;
}

/** What one browser module does that the rule does not allow, as findings. */
function seamFindings(file: string, text: string): string[] {
  const findings: string[] = [];
  for (const { specifier, typeOnly } of references(file, text)) {
    if (specifier === undefined) {
      findings.push(`qdrant browser module: ${file} loads a module whose name is not a plain string`);
      continue;
    }
    if (isBuiltin(specifier) || specifier.startsWith("bun:")) {
      findings.push(`qdrant browser module: ${file} imports ${specifier}, a runtime built-in`);
      continue;
    }
    const target = resolved(specifier, join(ROOT, file));
    if (target !== undefined && TYPES_ONLY.includes(target)) {
      if (!typeOnly) {
        findings.push(
          `qdrant browser module: ${file} imports a value from ${specifier}; it takes types, and only types, from it`,
        );
      }
    } else if (
      target === undefined ||
      !(BROWSER_MODULES.includes(target) || ANY_IMPORT.includes(target) || SHARED_ENTRIES.includes(target))
    ) {
      findings.push(`qdrant browser module: ${file} imports ${specifier}, which a browser module may not import`);
    }
  }
  return findings;
}

const read = (file: string) => readFileSync(join(ROOT, file), "utf8");

describe("the Qdrant browser modules import only what the browser may run", () => {
  test("routes.ts, request.ts, generators.ts and type-spelling.ts hold the rule", () => {
    expect(BROWSER_MODULES.flatMap((file) => seamFindings(file, read(file)))).toEqual([]);
  });

  test("the detector reads real code", () => {
    expect(
      references("generators.ts", read(`${PROVIDER}/generators.ts`)).map((reference) => reference.specifier),
    ).toContain("./type-spelling");
    expect(references("request.ts", read(`${PROVIDER}/request.ts`))).toContainEqual({
      specifier: "./client",
      typeOnly: true,
    });
  });
});

describe("planted violations fail by name", () => {
  test.each([
    [
      `${PROVIDER}/request.ts`,
      'import { qdrantMetric } from "./qdrant-vocabulary";\n',
      `qdrant browser module: ${PROVIDER}/request.ts imports ./qdrant-vocabulary, which a browser module may not import`,
    ],
    [
      `${PROVIDER}/routes.ts`,
      'import { qdrantResult } from "./results";\n',
      `qdrant browser module: ${PROVIDER}/routes.ts imports ./results, which a browser module may not import`,
    ],
    [
      `${PROVIDER}/routes.ts`,
      'import { readFileSync } from "node:fs";\n',
      `qdrant browser module: ${PROVIDER}/routes.ts imports node:fs, a runtime built-in`,
    ],
    [
      `${PROVIDER}/routes.ts`,
      'import { quoteUnsafeIntegers } from "@libredb/provider-sdk/values";\n',
      `qdrant browser module: ${PROVIDER}/routes.ts imports @libredb/provider-sdk/values, which a browser module may not import`,
    ],
    [
      `${PROVIDER}/request.ts`,
      'import { QDRANT_OPS } from "./client";\n',
      `qdrant browser module: ${PROVIDER}/request.ts imports a value from ./client; it takes types, and only types, from it`,
    ],
    [
      `${PROVIDER}/generators.ts`,
      'import { qdrantMetric } from "./qdrant-vocabulary";\n',
      `qdrant browser module: ${PROVIDER}/generators.ts imports ./qdrant-vocabulary, which a browser module may not import`,
    ],
    [
      `${PROVIDER}/type-spelling.ts`,
      'import { vectorColumnName } from "./columns";\n',
      `qdrant browser module: ${PROVIDER}/type-spelling.ts imports ./columns, which a browser module may not import`,
    ],
    [
      `${PROVIDER}/generators.ts`,
      'import { rowsSource } from "@libredb/provider-sdk/calls";\n',
      `qdrant browser module: ${PROVIDER}/generators.ts imports a value from @libredb/provider-sdk/calls; it takes types, and only types, from it`,
    ],
    [
      `${PROVIDER}/request.ts`,
      'const loaded = await import(["./res", "ults"].join(""));\n',
      `qdrant browser module: ${PROVIDER}/request.ts loads a module whose name is not a plain string`,
    ],
  ])("%s with %p fails", (file, planted, finding) => {
    expect(seamFindings(file, planted + read(file))).toEqual([finding]);
  });

  test.each([
    [`${PROVIDER}/generators.ts`, 'import { QDRANT_BOUNDS } from "./routes";\n'],
    [`${PROVIDER}/routes.ts`, 'import { QueryError } from "./errors";\n'],
    [`${PROVIDER}/routes.ts`, 'import { isFiniteFloat32 } from "@libredb/provider-sdk/vector";\n'],
    [`${PROVIDER}/generators.ts`, 'import type { ColumnSchema } from "@libredb/provider-sdk/calls";\n'],
  ])("%s with %p passes", (file, planted) => {
    expect(seamFindings(file, planted + read(file))).toEqual([]);
  });

  test("every import form is read: from, a side-effect import, import() and require()", () => {
    const file = `${PROVIDER}/routes.ts`;
    const finding = `qdrant browser module: ${file} imports ./results, which a browser module may not import`;
    for (const planted of [
      'import { qdrantResult } from "./results";\n',
      'import "./results";\n',
      'export { qdrantResult } from "./results";\n',
      'const loaded = await import("./results");\n',
      'const loaded = require("./results");\n',
    ]) {
      expect(seamFindings(file, planted + read(file)), planted).toEqual([finding]);
    }
  });
});
