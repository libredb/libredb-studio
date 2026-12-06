/**
 * Cassandra driver seam guard (issue #424, Phase 4)
 *
 * This provider's seam is a PACKAGE rather than a protocol, which makes the rule
 * simpler than Trino's and the stake different. `cassandra-driver` is the only
 * runtime dependency #424 has added, and the whole reason the provider is worth
 * having it is that everything above `driver-transport.ts` is written against a
 * neutral interface: the schema reads, the monitoring reads and the provider itself
 * would keep working over any other client, and the integration suite already runs
 * them over a session that is not the driver's.
 *
 * So the guard is one assertion with two directions: the driver is imported in
 * `driver-transport.ts`, and nowhere else in the package's `src/`. It reads the directory
 * from disk rather than from a list, so it keeps holding as the provider grows.
 *
 * A second rule rides along, and it is the one a reader is most likely to break by
 * accident: nothing above the adapter may name a driver VALUE CLASS. `Long`,
 * `BigDecimal`, `Duration` and `Vector` are the driver's own types, and the neutral
 * result carries their values as strings and arrays precisely so that no consumer has
 * to know them.
 *
 * A third rule holds the boot budget (issue #3199): the record's side, walked from the
 * entry, reaches neither the session nor the adapter, so importing the entry loads no
 * driver. Its own docblock, above its describe, says how.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

const PROVIDER_DIR = join(import.meta.dir, "..", "..", "src");

/** The single file allowed to know the driver. */
const ADAPTER_FILE = "driver-transport.ts";

/** The package itself, and the driver-only vocabulary that comes with it. */
const DRIVER_TOKENS = [
  "cassandra-driver",
  // The client class and the session methods it publishes: `execute`, `shutdown` and
  // `eachRow` all belong behind the adapter.
  "eachRow",
  "shutdown",
  // Driver value classes. A consumer that names one has stopped reading the neutral
  // result, where a bigint is already an exact string and a vector already an array.
  "BigDecimal",
  "LocalDate",
  "LocalTime",
  "InetAddress",
  "TimeUuid",
  // Protocol-level knobs the seam deliberately does not expose. `prepare:` carries
  // its colon because `prepareQuery` is the provider's own method - a guard that
  // cries wolf on an ordinary name is a guard the next contributor deletes. The seam
  // does name a consistency of its own, the agent's `consistency: "local-one"`, so it
  // is the driver's map of levels that is guarded, and the retry policies beside it.
  "consistencies",
  "RetryPolicy",
  "prepare:",
  "traceQuery",
];

function providerSources(): string[] {
  return readdirSync(PROVIDER_DIR, { recursive: true })
    .map(String)
    .filter((name) => name.endsWith(".ts"))
    .sort();
}

function readProviderSource(file: string): string {
  return readFileSync(join(PROVIDER_DIR, file), "utf8");
}

/**
 * The lines of `file` that name `token` in CODE.
 *
 * Comments are stripped first, and deliberately: the prose in these files quotes the
 * driver's own error classes and knobs constantly - that is what records the
 * measurements - and a guard that fired on prose would be a guard the next
 * contributor deletes. What matters is that no code depends on them.
 */
function codeLinesNaming(file: string, token: string): string[] {
  return readProviderSource(file)
    .split("\n")
    .filter((line) => !/^\s*(\*|\/\/|\/\*)/.test(line))
    .filter((line) => line.includes(token));
}

describe("the Cassandra driver stays behind one file", () => {
  const sources = providerSources();

  test("the guard scans the whole provider directory", () => {
    expect(sources).toContain(ADAPTER_FILE);
    expect(sources.length).toBeGreaterThan(1);
  });

  // A detector that finds nothing anywhere is indistinguishable from a broken one, so
  // the file that is SUPPOSED to speak to the driver must light it up.
  test("the adapter itself imports the driver, proving the detector reads real code", () => {
    expect(codeLinesNaming(ADAPTER_FILE, "cassandra-driver").length).toBeGreaterThan(0);
    expect(codeLinesNaming(ADAPTER_FILE, "BigDecimal").length).toBeGreaterThan(0);
  });

  test.each(DRIVER_TOKENS)("no file above the adapter names %s in code", (token) => {
    const offenders = sources
      .filter((file) => file !== ADAPTER_FILE)
      .flatMap((file) => codeLinesNaming(file, token).map((line) => `${file}: ${line.trim()}`));

    expect(offenders).toEqual([]);
  });

  test("the neutral seam declares no driver type at all", () => {
    // `transport.ts` is what a second implementation would be written against, so it
    // is the file where a driver import would be most damaging and least visible. Its
    // PROSE names the driver constantly - that is where the measurements are recorded
    // - so this asks about code, like every check above.
    expect(codeLinesNaming("transport.ts", "cassandra-driver")).toEqual([]);
    expect(codeLinesNaming("transport.ts", "import")).toEqual([]);
  });
});

/**
 * The record's side (issue #3199, the boot budget rule G10): the record, its function table and the pure modules they
 * read serve without the driver, so importing the package's entry loads none of it; the session and the driver load on
 * the first open, through the record's one literal `import("./session")`. Two rules, over the record's side, which is
 * every module the entry reaches through its runtime imports, found by walking them from src/index.ts rather than read
 * from a list, so a module the record gains later is held too:
 *
 * 1. No module of the record's side is src/session.ts, the driver adapter, or a module of the `cassandra-driver`
 *    package.
 * 2. The record's side holds exactly one dynamic `import()`, of the literal "./session", in src/provider.ts.
 *
 * A runtime import is a static `import` or `export ... from` that binds a value, or a bare `import "x"`; a type-only
 * import loads nothing, and a dynamic `import()` loads only when it runs. Specifiers are resolved as TypeScript resolves
 * them; a module outside the package, a workspace package included, is named by its package. Each rule is proven both
 * ways: the real sources pass, and a violation planted in a copy of a real file's text fails by name. The build's own
 * test holds the same property on the built entry: importing it in a fresh process loads no driver chunk.
 */
const ROOT = join(import.meta.dir, "..", "..");
const REPOSITORY = join(ROOT, "..", "..");
const ENTRY = "src/index.ts";
const PROVIDER = "src/provider.ts";
const SESSION = "src/session.ts";
const ADAPTER = `src/${ADAPTER_FILE}`;
const DRIVER_PACKAGES = ["cassandra-driver"];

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
  for (const target of [SESSION, ADAPTER, ...DRIVER_PACKAGES.map((name) => `package:${name}`)]) {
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

describe("the record's side loads no driver", () => {
  test("the real sources pass every rule", () => {
    expect(seamFindings()).toEqual([]);
    // The walk reads real code: the record's side holds the record and its table, and the session reaches the driver.
    const side = recordSide();
    for (const file of [PROVIDER, "src/overlay.ts", "src/errors.ts"]) expect(side.has(file)).toBe(true);
    expect(recordSide({ [ENTRY]: `import "./session";\n` }).has("package:cassandra-driver")).toBe(true);
  });

  test("the session planted in the record fails, named through the entry", () => {
    const findings = seamFindings({
      [PROVIDER]: `import { CassandraSession as Planted } from "./session";\n${read(PROVIDER)}`,
    });
    expect(findings).toContain(`rule 1: the entry reaches ${SESSION} through ${ENTRY} -> ${PROVIDER} -> ${SESSION}`);
    expect(findings).toContain(
      `rule 1: the entry reaches package:cassandra-driver through ${ENTRY} -> ${PROVIDER} -> ${SESSION} -> ${ADAPTER} -> package:cassandra-driver`,
    );
  });

  test("a value import of the driver adapter planted in the record fails, named through the entry", () => {
    const overlay = "src/overlay.ts";
    const findings = seamFindings({
      [overlay]: `import { CASSANDRA_DEFAULT_PORT } from "./driver-transport";\n${read(overlay)}`,
    });
    expect(findings).toContain(`rule 1: the entry reaches ${ADAPTER} through ${ENTRY} -> ${overlay} -> ${ADAPTER}`);
  });

  test("a type-only import of the session passes", () => {
    const overlay = "src/overlay.ts";
    expect(seamFindings({ [overlay]: `import type { CassandraSession } from "./session";\n${read(overlay)}` })).toEqual(
      [],
    );
    expect(seamFindings({ [overlay]: `import { type CassandraSession } from "./session";\n${read(overlay)}` })).toEqual(
      [],
    );
  });

  test("a second dynamic import on the record's side fails", () => {
    const overlay = "src/overlay.ts";
    expect(seamFindings({ [overlay]: `const later = () => import("./session");\n${read(overlay)}` })).toEqual([
      `rule 2: the record's side calls ${overlay} import("./session"), ${PROVIDER} import("./session"), where it must call only ${PROVIDER} import("./session")`,
    ]);
  });
});
