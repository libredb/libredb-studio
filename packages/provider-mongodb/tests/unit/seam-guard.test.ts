/**
 * The MongoDB package's seams (issue #1614, the D352 lesson): what loads the driver, and what may not.
 *
 * The record, its function table and the pure readers (the command envelope, the agent's request reader, the
 * confirmation and redaction readers, the request functions) read MongoDB commands without the driver, so importing
 * the package's entry loads none of it; the session and the driver load on the first open, through the record's one
 * dynamic `import("./wire")`. The session's helpers split the same way: `values.ts`, `extended-json.ts`,
 * `agent-boundary.ts` and `agent-read.ts` serve `session.ts` and never import it back. Three rules, each over every
 * module a file reaches TRANSITIVELY through its runtime imports, because a pure module that imports a sibling that
 * imports the driver loads the driver as surely as one that imports it itself:
 *
 * 1. No module of the entry's side (`index.ts`, `provider.ts`, `functions.ts`, `envelope.ts`, `agent-request.ts`,
 *    `confirmation.ts`, `redaction.ts`, `generators.ts`) reaches `session.ts` or the `mongodb` package.
 * 2. `envelope.ts` reaches neither the `mongodb` package nor `bson`.
 * 3. `values.ts`, `extended-json.ts`, `agent-boundary.ts` and `agent-read.ts` never reach `session.ts`.
 *
 * A runtime import is a static `import` or `export ... from` that binds a value, or a bare `import "x"`; a type-only
 * import loads nothing, and a dynamic `import()` loads only when it runs (the record's `import("./wire")` is dynamic for
 * exactly that reason). Specifiers are resolved as TypeScript resolves them; a module outside the package, a workspace
 * package included, is named by its package. Each rule is proven both ways: the real sources pass, and a violation
 * planted in a copy of a real file's text fails by name. The last test measures the property itself in a fresh
 * process: importing the package's entry loads no module of the driver. Ported from Studio's
 * tests/unit/db/mongodb/seam-guard.test.ts at 99045ca7a, whose rules held Studio's registries and agent layer.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

const ROOT = join(import.meta.dir, "..", "..");
const REPOSITORY = join(ROOT, "..", "..");
const SESSION = "src/session.ts";
const ENVELOPE = "src/envelope.ts";
const ENTRY_SIDE = [
  "src/index.ts",
  "src/provider.ts",
  "src/functions.ts",
  ENVELOPE,
  "src/agent-request.ts",
  "src/confirmation.ts",
  "src/redaction.ts",
  "src/generators.ts",
];
const PROVIDER_SIDE = ["src/values.ts", "src/extended-json.ts", "src/agent-boundary.ts", "src/agent-read.ts"];
const DRIVER = "mongodb";

const canonical = (path: string): string => realpathSync.native(path).split("\\").join("/");
const ROOT_PATH = canonical(ROOT);

let compilerOptions: ts.CompilerOptions | undefined;

/** A repository file a specifier names, as TypeScript resolves it, or the package it names. */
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

/** The specifiers a file loads at run time: value imports, value re-exports, and side-effect imports. */
function runtimeSpecifiers(file: string, text: string): string[] {
  const found: string[] = [];
  for (const statement of ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true).statements) {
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
      if (!onlyTypes) found.push(statement.moduleSpecifier.text);
    } else if (
      ts.isExportDeclaration(statement) &&
      !statement.isTypeOnly &&
      statement.moduleSpecifier !== undefined &&
      ts.isStringLiteral(statement.moduleSpecifier)
    ) {
      found.push(statement.moduleSpecifier.text);
    }
  }
  return found;
}

/** One file's runtime imports, resolved: repository files by path, packages as `package:<name>`. Memoized per text. */
const EDGES = new Map<string, readonly string[]>();
function edges(file: string, text: string): readonly string[] {
  const key = `${file}\u0000${text}`;
  const known = EDGES.get(key);
  if (known !== undefined) return known;
  const found = runtimeSpecifiers(file, text).map((specifier) => {
    const target = resolve(specifier, file);
    return "pkg" in target ? `package:${target.pkg}` : target.file;
  });
  EDGES.set(key, found);
  return found;
}

/** What `start` reaches through runtime imports, each with the chain that reaches it. */
function reach(start: string, planted: Readonly<Record<string, string>> = {}): Map<string, string[]> {
  const chains = new Map<string, string[]>([[start, [start]]]);
  const queue = [start];
  for (let file = queue.shift(); file !== undefined; file = queue.shift()) {
    if (file.startsWith("package:") || !/\.tsx?$/.test(file) || file.endsWith(".d.ts")) continue;
    for (const target of edges(file, planted[file] ?? readFileSync(join(ROOT, file), "utf8"))) {
      if (chains.has(target)) continue;
      chains.set(target, [...(chains.get(file) as string[]), target]);
      queue.push(target);
    }
  }
  return chains;
}

/** Every finding of the three rules, for the files each rule holds, with a planted text standing in for its file. */
function seamFindings(planted: Readonly<Record<string, string>> = {}): string[] {
  const findings: string[] = [];
  const reached = (from: string, target: string): string[] | undefined => reach(from, planted).get(target);
  for (const file of ENTRY_SIDE) {
    for (const target of [SESSION, `package:${DRIVER}`]) {
      const chain = reached(file, target);
      if (chain !== undefined) findings.push(`rule 1: ${file} reaches ${target} through ${chain.join(" -> ")}`);
    }
  }
  for (const target of [`package:${DRIVER}`, "package:bson"]) {
    const chain = reached(ENVELOPE, target);
    if (chain !== undefined) findings.push(`rule 2: ${ENVELOPE} reaches ${target} through ${chain.join(" -> ")}`);
  }
  for (const file of PROVIDER_SIDE) {
    const chain = reached(file, SESSION);
    if (chain !== undefined) findings.push(`rule 3: ${file} reaches ${SESSION} through ${chain.join(" -> ")}`);
  }
  return findings;
}

const read = (file: string): string => readFileSync(join(ROOT, file), "utf8");

describe("the MongoDB seams", () => {
  test("the real sources pass all three rules", () => {
    expect(seamFindings()).toEqual([]);
  });

  test("the walk reads real code: the session reaches the driver, and the reader does not", () => {
    expect(reach(SESSION).has(`package:${DRIVER}`)).toBe(true);
    expect(reach(SESSION).has(ENVELOPE)).toBe(true);
    expect(reach("src/values.ts").has(`package:${DRIVER}`)).toBe(true);
    expect(reach("src/wire.ts").has(SESSION)).toBe(true);
    expect([...reach(ENVELOPE).keys()]).toEqual([ENVELOPE]);
  });
});

describe("planted violations fail by name", () => {
  test("the driver planted in the reader fails rule 2, and rule 1 through every module that reads it", () => {
    const findings = seamFindings({ [ENVELOPE]: `import "mongodb";\n${read(ENVELOPE)}` });
    expect(findings).toContain(
      `rule 2: ${ENVELOPE} reaches package:${DRIVER} through ${ENVELOPE} -> package:${DRIVER}`,
    );
    expect(findings).toContain(
      `rule 1: src/agent-request.ts reaches package:${DRIVER} through src/agent-request.ts -> ${ENVELOPE} -> package:${DRIVER}`,
    );
  });

  test("bson planted in the reader fails rule 2", () => {
    const findings = seamFindings({ [ENVELOPE]: `import { EJSON } from "bson";\n${read(ENVELOPE)}` });
    expect(findings).toContain(`rule 2: ${ENVELOPE} reaches package:bson through ${ENVELOPE} -> package:bson`);
  });

  test("the session planted in the record fails rule 1, reached through the entry as well", () => {
    const provider = "src/provider.ts";
    const findings = seamFindings({
      [provider]: `import { MongoDBSession } from "./session";\n${read(provider)}`,
    });
    expect(findings).toContain(`rule 1: ${provider} reaches ${SESSION} through ${provider} -> ${SESSION}`);
    expect(findings.some((finding) => finding.startsWith("rule 1: src/index.ts reaches"))).toBe(true);
  });

  test("session.ts planted in a provider-side module fails rule 3, and a type-only import does not", () => {
    const values = "src/values.ts";
    expect(seamFindings({ [values]: `import { MongoDBSession } from "./session";\n${read(values)}` })).toContain(
      `rule 3: ${values} reaches ${SESSION} through ${values} -> ${SESSION}`,
    );
    expect(seamFindings({ [values]: `import type { MongoDBSession } from "./session";\n${read(values)}` })).toEqual([]);
  });
});

/** How many modules of the driver a fresh bun process holds after importing `entries`. */
function driverModulesLoadedBy(entries: readonly string[]): number {
  const script = `
    for (const entry of ${JSON.stringify(entries)}) await import(${JSON.stringify(`${ROOT}/`)} + entry);
    const loaded = [...(globalThis.Loader?.registry?.keys?.() ?? []), ...Object.keys(require.cache)];
    console.log(JSON.stringify(new Set(loaded.filter((key) => key.split("\\\\").join("/").includes("node_modules/mongodb/"))).size));
  `;
  const run = Bun.spawnSync([process.execPath, "-e", script], { cwd: ROOT, stdout: "pipe", stderr: "pipe" });
  expect(run.exitCode).toBe(0);
  return JSON.parse(run.stdout.toString().trim().split("\n").at(-1) as string) as number;
}

describe("the package's entry loads no module of the driver", () => {
  test("importing the entry loads none, and the wire loads it", () => {
    expect(driverModulesLoadedBy(["src/index.ts"])).toBe(0);
    // The measurement sees the driver where it is loaded: the driver's side of the lazy boundary.
    expect(driverModulesLoadedBy(["src/wire.ts"])).toBeGreaterThan(0);
  }, 60_000);
});
