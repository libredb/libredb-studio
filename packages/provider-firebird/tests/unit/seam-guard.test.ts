/**
 * The Firebird package's seam (the boot budget rule G10): what loads the driver, and what may not.
 *
 * The record, its function table and the pure modules they read (the SQL writing, the migration DDL and the error
 * kinds) serve without the driver, so importing the package's entry loads none of it; the session and the driver
 * load on the first open, through the record's one literal `import("./session")`. Two rules, over the record's side,
 * which is every module the entry reaches through its runtime imports, found by walking them from src/index.ts rather
 * than read from a list, so a module the record gains later is held too:
 *
 * 1. No module of the record's side is src/session.ts, src/driver.ts or a module of the `node-firebird` package.
 * 2. The record's side holds exactly one dynamic `import()`, of the literal "./session", in src/provider.ts.
 *
 * A runtime import is a static `import` or `export ... from` that binds a value, or a bare `import "x"`; a type-only
 * import loads nothing, and a dynamic `import()` loads only when it runs. Specifiers are resolved as TypeScript resolves
 * them; a module outside the package, a workspace package included, is named by its package. Each rule is proven both
 * ways: the real sources pass, and a violation planted in a copy of a real file's text fails by name. The build's own
 * test holds the same property on the built entry: importing it in a fresh process loads no driver chunk.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

const ROOT = join(import.meta.dir, "..", "..");
const REPOSITORY = join(ROOT, "..", "..");
const ENTRY = "src/index.ts";
const PROVIDER = "src/provider.ts";
const SESSION = "src/session.ts";
/** The one module that imports the driver. */
const DRIVER = "src/driver.ts";
const DRIVER_PACKAGES = ["node-firebird"];

const canonical = (path: string): string => realpathSync.native(path).split("\\").join("/");
const ROOT_PATH = canonical(ROOT);

let compilerOptions: ts.CompilerOptions | undefined;

/** A package file a specifier names, as TypeScript resolves it, or the package it names. */
function resolve(specifier: string, file: string): { readonly file: string } | { readonly pkg: string } {
  if (compilerOptions === undefined) {
    const config = ts.readConfigFile(join(REPOSITORY, "tsconfig.json"), ts.sys.readFile).config;
    compilerOptions = ts.parseJsonConfigFileContent(config, ts.sys, REPOSITORY).options;
  }
  const resolution = ts.resolveModuleName(specifier, join(ROOT, file), compilerOptions, ts.sys).resolvedModule;
  const resolved = resolution === undefined ? undefined : canonical(resolution.resolvedFileName);
  if (resolution?.isExternalLibraryImport !== true && resolved?.startsWith(`${ROOT_PATH}/`) === true) {
    return { file: resolved.slice(ROOT_PATH.length + 1) };
  }
  const scoped = specifier.startsWith("@") ? specifier.split("/").slice(0, 2) : specifier.split("/").slice(0, 1);
  return { pkg: scoped.join("/") };
}

/** What a file's text loads: its runtime specifiers, and the argument text of each dynamic `import()` it calls. */
function loadsOf(file: string, text: string): { readonly runtime: string[]; readonly dynamic: string[] } {
  const runtime: string[] = [];
  const dynamic: string[] = [];
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  for (const statement of source.statements) {
    if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)) {
      const clause = statement.importClause;
      if (clause?.isTypeOnly === true) continue;
      const bindings = clause?.namedBindings;
      const onlyTypes =
        clause !== undefined &&
        clause.name === undefined &&
        bindings !== undefined &&
        ts.isNamedImports(bindings) &&
        bindings.elements.length > 0 &&
        bindings.elements.every((element) => element.isTypeOnly);
      if (!onlyTypes) runtime.push(statement.moduleSpecifier.text);
    } else if (
      ts.isExportDeclaration(statement) &&
      !statement.isTypeOnly &&
      statement.moduleSpecifier !== undefined &&
      ts.isStringLiteral(statement.moduleSpecifier)
    ) {
      runtime.push(statement.moduleSpecifier.text);
    }
  }
  const pending: ts.Node[] = [source];
  for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      dynamic.push(node.arguments.map((argument) => argument.getText(source)).join(", "));
    }
    ts.forEachChild(node, (child) => {
      pending.push(child);
    });
  }
  return { runtime, dynamic };
}

/** The record's side, walked from the entry: each file or `package:<name>` it reaches, with the chain that reaches it. */
function recordSide(planted: Readonly<Record<string, string>> = {}): Map<string, string[]> {
  const chains = new Map<string, string[]>([[ENTRY, [ENTRY]]]);
  const queue = [ENTRY];
  for (let file = queue.shift(); file !== undefined; file = queue.shift()) {
    if (file.startsWith("package:") || !/\.tsx?$/.test(file) || file.endsWith(".d.ts")) continue;
    const { runtime } = loadsOf(file, planted[file] ?? readFileSync(join(ROOT, file), "utf8"));
    for (const specifier of runtime) {
      const resolved = resolve(specifier, file);
      const target = "pkg" in resolved ? `package:${resolved.pkg}` : resolved.file;
      if (chains.has(target)) continue;
      chains.set(target, [...(chains.get(file) as string[]), target]);
      queue.push(target);
    }
  }
  return chains;
}

/** Every finding of the two rules, with a planted text standing in for its file. */
function seamFindings(planted: Readonly<Record<string, string>> = {}): string[] {
  const findings: string[] = [];
  const side = recordSide(planted);
  for (const target of [SESSION, DRIVER, ...DRIVER_PACKAGES.map((name) => `package:${name}`)]) {
    const chain = side.get(target);
    if (chain !== undefined) findings.push(`rule 1: the entry reaches ${target} through ${chain.join(" -> ")}`);
  }
  const dynamics = [...side.keys()]
    .filter((file) => !file.startsWith("package:") && /\.tsx?$/.test(file) && !file.endsWith(".d.ts"))
    .flatMap((file) =>
      loadsOf(file, planted[file] ?? readFileSync(join(ROOT, file), "utf8")).dynamic.map(
        (argument) => `${file} import(${argument})`,
      ),
    )
    .sort();
  const expected = `${PROVIDER} import("./session")`;
  if (dynamics.length !== 1 || dynamics[0] !== expected) {
    findings.push(
      `rule 2: the record's side calls ${dynamics.join(", ") || "no import()"}, where it must call only ${expected}`,
    );
  }
  return findings;
}

const read = (file: string): string => readFileSync(join(ROOT, file), "utf8");

describe("the Firebird seam", () => {
  test("the real sources pass every rule", () => {
    expect(seamFindings()).toEqual([]);
    // The walk reads real code: the record's side holds the record and its table, and the session reaches the driver.
    const side = recordSide();
    for (const file of [PROVIDER, "src/functions.ts", "src/errors.ts"]) expect(side.has(file)).toBe(true);
    expect(recordSide({ [ENTRY]: `import "./session";\n` }).has("package:node-firebird")).toBe(true);
  });

  test("the session planted in the record fails, named through the entry", () => {
    const findings = seamFindings({
      [PROVIDER]: `import { FirebirdSession as Planted } from "./session";\n${read(PROVIDER)}`,
    });
    expect(findings).toContain(`rule 1: the entry reaches ${SESSION} through ${ENTRY} -> ${PROVIDER} -> ${SESSION}`);
    expect(findings).toContain(
      `rule 1: the entry reaches package:node-firebird through ${ENTRY} -> ${PROVIDER} -> ${SESSION} -> ${DRIVER} -> package:node-firebird`,
    );
  });

  test("a type-only import of the session passes", () => {
    const functions = "src/functions.ts";
    expect(
      seamFindings({ [functions]: `import type { FirebirdSession } from "./session";\n${read(functions)}` }),
    ).toEqual([]);
    expect(
      seamFindings({ [functions]: `import { type FirebirdSession } from "./session";\n${read(functions)}` }),
    ).toEqual([]);
  });

  test("a second dynamic import on the record's side fails", () => {
    const functions = "src/functions.ts";
    expect(seamFindings({ [functions]: `const later = () => import("./session");\n${read(functions)}` })).toEqual([
      `rule 2: the record's side calls ${functions} import("./session"), ${PROVIDER} import("./session"), where it must call only ${PROVIDER} import("./session")`,
    ]);
  });
});
