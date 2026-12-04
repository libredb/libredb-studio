/**
 * The InfluxDB seam guard (InfluxDB spec 3.5 and E18), the legacy provider's rules read over the package's own src/:
 * every source under src/, read recursively, is parsed, so a file a later round adds, in a subdirectory too, is held by
 * the same rules without editing a list of files.
 *
 * 1. No file imports a module outside the package's src/, but an SDK entry by its package name
 *    (`@libredb/provider-sdk/<entry>`), the package's manifest (`../libredb-provider.json`) and a runtime built-in,
 *    which rule 6 reads. A package imports nothing of Studio's and nothing of another package's.
 * 2. No module of the InfluxQL half imports a module of the SQL half, and no module of the SQL half imports one of the
 *    InfluxQL half. The InfluxQL half is the `influxql-*` modules, InfluxQL's language modules (`lexer.ts`,
 *    `policy.ts`, `agent-statement.ts`) and the readers of InfluxQL's language data (`language.ts`); the SQL half is
 *    the `sql-*` modules and InfluxDB 3's catalog composers (`overlay.ts`).
 * 3. No shared module imports a module of either half, or the record.
 * 4. Only `client.ts` imports `createTextTransport`, the SDK's one transport, and nothing reaches `fetch`,
 *    `node:http` or `node:https` itself: every request goes through the route-table client. No other file names the
 *    builder at all, so a namespace import's member (`net.createTextTransport`) is held as an import is, and no file,
 *    client.ts included, re-exports it, by name, under another name, or by `export *` of the SDK's net entry.
 * 5. No file outside `routes.ts` holds a string literal whose whole value starts with `/api/` or equals `/query`,
 *    `/ping` or `/health`; a sentence that mentions a path inside longer text is not a path literal.
 * 6. Each layer value-imports only what it may (types are free), and a file of no layer fails, so a new file is placed
 *    in one on purpose:
 *    - InfluxQL's language modules, which the read policy, the agent's reader and the confirmation read, import values
 *      only from each other: no SDK entry, no other module, no built-in.
 *    - A shared module imports values from shared modules, SDK entries and the manifest; `plaintext.ts` alone may take
 *      `node:net`, whose address classes the plaintext rule reads.
 *    - A module of a half imports values from its own half, the shared modules, SDK entries and the manifest; the
 *      InfluxQL half also from InfluxQL's language modules.
 *    - The record (`provider.ts`, which holds the InfluxQL session and chooses each engine's open, `functions.ts` and
 *      `index.ts`) imports values from any module of src/, SDK entries and the manifest.
 *
 * Rules 1 to 3 count a type-only import too: they keep modules apart, not values. Module names are resolved as the
 * bundler resolves them, so the SDK's `exports` map counts; a planted module that does not exist yet resolves by its
 * spelling. Each rule is proven both ways: the real sources pass, and a violation planted in a copy of a real file's
 * text fails by name.
 */
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isBuiltin } from "node:module";
import { join, posix } from "node:path";
import ts from "typescript";

const ROOT = join(import.meta.dir, "..", "..");
const DIR = "src";
const MANIFEST = "libredb-provider.json";
const SDK = "@libredb/provider-sdk/";

/** InfluxQL's language modules: the lexer, the read policy and the agent's statement reader. */
const FAMILY = ["lexer", "policy", "agent-statement"];
/** The modules both sessions read, which name neither engine's statements. */
const SHARED = [
  "kinds",
  "transport-failures",
  "egress",
  "time",
  "server-text",
  "plaintext",
  "connection-options",
  "client",
  "routes",
  "versions",
  "errors",
  "run-database",
  "monitoring",
  "limiter",
  "read-only-budget",
  "object-paths",
  "session-common",
];
/** The record: the implementation and the InfluxQL session, the function table and the entry. */
const RECORD = ["provider", "functions", "index"];
/** InfluxDB 3's modules that are not named `sql-*`. */
const SQL_OTHER = ["overlay"];
/** InfluxQL's modules that are not named `influxql-*` and are not its language modules: its language data's readers. */
const INFLUXQL_OTHER = ["language"];

type Layer = "family" | "shared" | "influxql" | "sql" | "record";

const canonical = (path: string): string => realpathSync.native(path).split("\\").join("/");
const stem = (file: string): string => posix.basename(file).replace(/\.ts$/, "");
const inDirectory = (target: string): boolean => target.startsWith(`${DIR}/`);

function layerOf(file: string): Layer | undefined {
  const name = stem(file);
  if (FAMILY.includes(name)) return "family";
  if (SHARED.includes(name)) return "shared";
  if (RECORD.includes(name)) return "record";
  if (name.startsWith("influxql-") || INFLUXQL_OTHER.includes(name)) return "influxql";
  if (name.startsWith("sql-") || SQL_OTHER.includes(name)) return "sql";
  return undefined;
}

const isInfluxql = (target: string): boolean =>
  inDirectory(target) &&
  (stem(target).startsWith("influxql-") || FAMILY.includes(stem(target)) || INFLUXQL_OTHER.includes(stem(target)));
const isSql = (target: string): boolean =>
  inDirectory(target) && (stem(target).startsWith("sql-") || SQL_OTHER.includes(stem(target)));
const isRecord = (target: string): boolean => inDirectory(target) && RECORD.includes(stem(target));

/** How the package's modules resolve a name: the bundler's rules, which read the SDK's `exports` map. */
const COMPILER_OPTIONS: ts.CompilerOptions = {
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  resolveJsonModule: true,
};

/** The module a specifier names, relative to the package root, or as it is spelled when nothing exists there yet. */
function resolved(specifier: string, file: string): string {
  const resolution = ts.resolveModuleName(specifier, join(ROOT, file), COMPILER_OPTIONS, ts.sys).resolvedModule;
  if (resolution !== undefined) {
    const target = canonical(resolution.resolvedFileName);
    const root = `${canonical(ROOT)}/`;
    return target.startsWith(root) ? target.slice(root.length) : target;
  }
  if (!specifier.startsWith(".")) return specifier;
  return `${posix.normalize(posix.join(posix.dirname(file), specifier))}.ts`;
}

interface Reference {
  readonly specifier: string | undefined;
  readonly typeOnly: boolean;
  /** The names a value import binds, when it binds named elements. */
  readonly names: readonly string[];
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
      const named = bindings !== undefined && ts.isNamedImports(bindings) ? bindings.elements : undefined;
      const valueNames = (named ?? []).filter((element) => !element.isTypeOnly).map((element) => element.name.text);
      const typeOnly =
        clause !== undefined &&
        (clause.isTypeOnly ||
          (clause.name === undefined && named !== undefined && named.length > 0 && valueNames.length === 0));
      found.push({
        specifier: plain(node.moduleSpecifier),
        typeOnly,
        names: clause?.name === undefined ? valueNames : [...valueNames, clause.name.text],
      });
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier !== undefined) {
      found.push({ specifier: plain(node.moduleSpecifier), typeOnly: node.isTypeOnly, names: [] });
    } else if (ts.isImportTypeNode(node)) {
      const argument = node.argument;
      const specifier = ts.isLiteralTypeNode(argument) ? plain(argument.literal) : undefined;
      found.push({ specifier, typeOnly: true, names: [] });
    } else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === "require"))
    ) {
      found.push({ specifier: plain(node.arguments[0]), typeOnly: false, names: [] });
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true));
  return found;
}

/** The literal texts of a file whose whole value is a string: strings, plain templates and a template's head. */
function literals(file: string, text: string): string[] {
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateHead(node)) {
      found.push(node.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true));
  return found;
}

/** True when a file names `fetch` as a value: a call, `globalThis.fetch`, or any other reference. */
function reachesFetch(file: string, text: string): boolean {
  let found = false;
  const visit = (node: ts.Node) => {
    if (ts.isIdentifier(node) && node.text === "fetch") found = true;
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true));
  return found;
}

/** The SDK's one transport builder, which rule 4 keeps inside client.ts. */
const TRANSPORT_BUILDER = "createTextTransport";
const NET_ENTRY = `${SDK}net`;

/**
 * True when a file names the transport builder anywhere: an import or export element, a member of a namespace import
 * (`net.createTextTransport`), or a string key (`net["createTextTransport"]`). A file can reach the builder without
 * importing it by that name, so the name is looked for everywhere, not only in import elements.
 */
function namesTransport(file: string, text: string): boolean {
  let found = false;
  const visit = (node: ts.Node) => {
    if ((ts.isIdentifier(node) || ts.isStringLiteralLike(node)) && node.text === TRANSPORT_BUILDER) found = true;
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true));
  return found;
}

/**
 * True when a file passes the transport builder on: an export element naming it, under its own name or another
 * (`export { createTextTransport as dial }`), with or without a module, or `export *` of the SDK's net entry, which
 * passes it on unnamed. Held in client.ts too, since what it re-exports any other module could import by a new name.
 */
function reExportsTransport(file: string, text: string): boolean {
  let found = false;
  const visit = (node: ts.Node) => {
    if (ts.isExportDeclaration(node)) {
      const from = node.moduleSpecifier !== undefined && ts.isStringLiteralLike(node.moduleSpecifier);
      const clause = node.exportClause;
      if (clause === undefined || ts.isNamespaceExport(clause)) {
        if (from && (node.moduleSpecifier as ts.StringLiteralLike).text === NET_ENTRY) found = true;
      } else if (clause.elements.some((element) => (element.propertyName ?? element.name).text === TRANSPORT_BUILDER)) {
        found = true;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true));
  return found;
}

const PATH_LITERALS = new Set(["/query", "/ping", "/health"]);

/** Whether a value import from `target` is one `file`'s layer may take (rule 6). */
function valueAllowed(file: string, layer: Layer, specifier: string, target: string): boolean {
  if (isBuiltin(specifier)) return stem(file) === "plaintext" && specifier === "node:net";
  if (layer === "family") return inDirectory(target) && FAMILY.includes(stem(target));
  const outside = specifier.startsWith(SDK) || target === MANIFEST;
  if (outside) return true;
  if (!inDirectory(target)) return false;
  const name = stem(target);
  switch (layer) {
    case "shared":
      return SHARED.includes(name);
    case "influxql":
      return SHARED.includes(name) || isInfluxql(target);
    case "sql":
      return SHARED.includes(name) || isSql(target);
    case "record":
      return true;
  }
}

/** Every finding of the six rules for one file, named by its path under the package root. */
function seamFindings(file: string, text: string): string[] {
  const findings: string[] = [];
  const name = stem(file);
  const layer = layerOf(file);
  if (layer === undefined) findings.push(`layer: ${file} belongs to no layer of the package's seams`);

  for (const { specifier, typeOnly, names } of references(file, text)) {
    if (specifier === undefined) {
      findings.push(`seam: ${file} loads a module whose name is not a plain string`);
      continue;
    }
    if (["node:http", "node:https", "http", "https"].includes(specifier)) {
      findings.push(`rule 4: ${file} imports ${specifier}`);
      continue;
    }
    if (isBuiltin(specifier) || specifier.startsWith("bun:")) {
      if (!typeOnly && (layer === undefined || !valueAllowed(file, layer, specifier, specifier))) {
        findings.push(`layer: ${file} imports ${specifier}, a runtime built-in`);
      }
      continue;
    }
    const target = resolved(specifier, file);

    if (!inDirectory(target) && !specifier.startsWith(SDK) && target !== MANIFEST) {
      findings.push(`rule 1: ${file} imports ${specifier}, a module outside the package's src/`);
      continue;
    }
    if ((isInfluxql(file) && isSql(target)) || (isSql(file) && isInfluxql(target))) {
      findings.push(`rule 2: ${file} imports ${specifier} across the InfluxQL and SQL halves`);
    }
    if (SHARED.includes(name) && (isInfluxql(target) || isSql(target) || isRecord(target))) {
      findings.push(`rule 3: ${file} is a shared module and imports ${specifier}`);
    }
    if (names.includes("createTextTransport") && name !== "client") {
      findings.push(`rule 4: ${file} imports createTextTransport, which only client.ts imports`);
    }

    if (layer === undefined || typeOnly) continue;
    if (!valueAllowed(file, layer, specifier, target)) {
      findings.push(`layer: ${file} imports a value from ${specifier}, which its layer may not`);
    }
  }

  if (reachesFetch(file, text)) findings.push(`rule 4: ${file} reaches fetch`);
  if (name !== "client" && namesTransport(file, text)) {
    findings.push(`rule 4: ${file} names ${TRANSPORT_BUILDER}, which only client.ts reaches`);
  }
  if (reExportsTransport(file, text)) {
    findings.push(`rule 4: ${file} re-exports ${TRANSPORT_BUILDER}, which only client.ts reaches`);
  }
  if (name !== "routes") {
    for (const literal of literals(file, text)) {
      if (literal.startsWith("/api/") || PATH_LITERALS.has(literal)) {
        findings.push(`rule 5: ${file} holds the path literal "${literal}", which only routes.ts may hold`);
      }
    }
  }
  return findings;
}

const read = (file: string): string => readFileSync(join(ROOT, file), "utf8");

/** Every TypeScript source under `directory`, named by its path under the package root (`<root>/<directory>`). */
function sourcesUnder(root: string, directory: string): string[] {
  return readdirSync(join(root, directory), { recursive: true, encoding: "utf8" })
    .filter((entry) => entry.endsWith(".ts"))
    .map((entry) => `${directory}/${entry.split("\\").join("/")}`)
    .sort();
}

const SOURCES = sourcesUnder(ROOT, DIR);

describe("the InfluxDB directory holds its seams", () => {
  test("every source passes all six rules", () => {
    expect(SOURCES.length).toBeGreaterThan(0);
    expect(SOURCES.flatMap((file) => seamFindings(file, read(file)))).toEqual([]);
  });

  test("the guard reads src/ recursively, so a module in a subdirectory is held by the same rules", () => {
    const root = mkdtempSync(join(tmpdir(), "influxdb-seam-guard-"));
    try {
      mkdirSync(join(root, DIR, "nested", "deeper"), { recursive: true });
      writeFileSync(join(root, DIR, "top.ts"), "");
      writeFileSync(join(root, DIR, "nested", "inner.ts"), "");
      writeFileSync(join(root, DIR, "nested", "deeper", "deepest.ts"), "");
      writeFileSync(join(root, DIR, "nested", "notes.md"), "");
      expect(sourcesUnder(root, DIR)).toEqual([
        `${DIR}/nested/deeper/deepest.ts`,
        `${DIR}/nested/inner.ts`,
        `${DIR}/top.ts`,
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
    expect(SOURCES).toEqual(sourcesUnder(ROOT, DIR));
  });

  test("the detector reads real code", () => {
    const client = references(`${DIR}/client.ts`, read(`${DIR}/client.ts`));
    expect(client.find((reference) => reference.specifier === "@libredb/provider-sdk/net")?.names).toContain(
      "createTextTransport",
    );
    const policy = references(`${DIR}/sql-policy.ts`, read(`${DIR}/sql-policy.ts`));
    expect(policy.map((reference) => resolved(reference.specifier as string, `${DIR}/sql-policy.ts`))).toContain(
      MANIFEST,
    );
    expect(literals(`${DIR}/routes.ts`, read(`${DIR}/routes.ts`))).toContain("/query");
    expect(seamFindings(`${DIR}/routes.ts`, read(`${DIR}/routes.ts`))).toEqual([]);
  });
});

/** A planted file: a real file's text under its own name or a name a later round will add. */
const plant = (as: string, from: string, line: string): string[] =>
  seamFindings(`${DIR}/${as}`, line + read(`${DIR}/${from}`));

describe("InfluxQL's language modules are held as a layer of their own", () => {
  test("the guard reads every family source", () => {
    for (const name of FAMILY) expect(SOURCES).toContain(`${DIR}/${name}.ts`);
  });

  test.each([
    [
      "agent-statement.ts",
      "agent-statement.ts",
      'import { QueryError } from "./kinds";\nvoid QueryError;\n',
      `layer: ${DIR}/agent-statement.ts imports a value from ./kinds, which its layer may not`,
    ],
    [
      "policy.ts",
      "policy.ts",
      'import { quoteInfluxqlIdentifier } from "./influxql-quote";\n',
      `layer: ${DIR}/policy.ts imports a value from ./influxql-quote, which its layer may not`,
    ],
    [
      "lexer.ts",
      "lexer.ts",
      'import { readSqlSpan } from "@libredb/provider-sdk/sql";\n',
      `layer: ${DIR}/lexer.ts imports a value from @libredb/provider-sdk/sql, which its layer may not`,
    ],
    [
      "policy.ts",
      "policy.ts",
      'import { readFileSync } from "node:fs";\n',
      `layer: ${DIR}/policy.ts imports node:fs, a runtime built-in`,
    ],
    [
      "agent-statement.ts",
      "agent-statement.ts",
      'import http from "node:http";\n',
      `rule 4: ${DIR}/agent-statement.ts imports node:http`,
    ],
    ["lexer.ts", "lexer.ts", 'void fetch("http://x");\n', `rule 4: ${DIR}/lexer.ts reaches fetch`],
    [
      "policy.ts",
      "policy.ts",
      'const path = "/query";\n',
      `rule 5: ${DIR}/policy.ts holds the path literal "/query", which only routes.ts may hold`,
    ],
    [
      "agent-statement.ts",
      "agent-statement.ts",
      'import type { SqlRows } from "./sql-results";\n',
      `rule 2: ${DIR}/agent-statement.ts imports ./sql-results across the InfluxQL and SQL halves`,
    ],
    ["stray.ts", "lexer.ts", "", `layer: ${DIR}/stray.ts belongs to no layer of the package's seams`],
  ])("%s (from %s) with %p fails", (as, from, line, finding) => {
    expect(plant(as, from, line)).toContain(finding);
  });

  test.each([
    ["agent-statement.ts", "agent-statement.ts", 'import { lexInfluxql } from "./lexer";\n'],
    ["agent-statement.ts", "agent-statement.ts", 'import { evaluateInfluxql } from "./policy";\n'],
    ["policy.ts", "policy.ts", 'import type { ExecuteAnswer } from "@libredb/provider-sdk/calls";\n'],
  ])("%s (from %s) with %p passes", (as, from, line) => {
    expect(plant(as, from, line)).toEqual([]);
  });
});

describe("planted violations fail by name", () => {
  test.each([
    // rule 1
    [
      "client.ts",
      "client.ts",
      'import { QdrantRestClient } from "../../provider-qdrant/src/rest-client";\n',
      `rule 1: ${DIR}/client.ts imports ../../provider-qdrant/src/rest-client, a module outside the package's src/`,
    ],
    [
      "errors.ts",
      "errors.ts",
      'import type { DatabaseError } from "@/lib/db/errors";\n',
      `rule 1: ${DIR}/errors.ts imports @/lib/db/errors, a module outside the package's src/`,
    ],
    [
      "sql-results.ts",
      "sql-policy.ts",
      'import { INFLUX_FIXTURES_DIR } from "../tests/helpers/fixtures";\n',
      `rule 1: ${DIR}/sql-results.ts imports ../tests/helpers/fixtures, a module outside the package's src/`,
    ],
    [
      "influxql-agent-read.ts",
      "influxql-quote.ts",
      'import { serve } from "@libredb/provider-sdk-copy/testing";\n',
      `rule 1: ${DIR}/influxql-agent-read.ts imports @libredb/provider-sdk-copy/testing, a module outside the package's src/`,
    ],
    // rule 2
    [
      "influxql-results.ts",
      "run-database.ts",
      'import { evaluateInfluxSql } from "./sql-policy";\n',
      `rule 2: ${DIR}/influxql-results.ts imports ./sql-policy across the InfluxQL and SQL halves`,
    ],
    [
      "sql-policy.ts",
      "sql-policy.ts",
      'import type { InfluxqlToken } from "./lexer";\n',
      `rule 2: ${DIR}/sql-policy.ts imports ./lexer across the InfluxQL and SQL halves`,
    ],
    [
      "overlay.ts",
      "overlay.ts",
      'import { influxqlSource } from "./influxql-quote";\n',
      `rule 2: ${DIR}/overlay.ts imports ./influxql-quote across the InfluxQL and SQL halves`,
    ],
    [
      "language.ts",
      "language.ts",
      'import { evaluateInfluxSql } from "./sql-policy";\n',
      `rule 2: ${DIR}/language.ts imports ./sql-policy across the InfluxQL and SQL halves`,
    ],
    [
      "sql-agent-read.ts",
      "sql-agent-read.ts",
      'import { readInfluxqlAgentRequest } from "./language";\n',
      `rule 2: ${DIR}/sql-agent-read.ts imports ./language across the InfluxQL and SQL halves`,
    ],
    // rule 3
    [
      "run-database.ts",
      "run-database.ts",
      'import { evaluateInfluxql } from "./policy";\n',
      `rule 3: ${DIR}/run-database.ts is a shared module and imports ./policy`,
    ],
    [
      "errors.ts",
      "errors.ts",
      'import type { SqlRows } from "./sql-results";\n',
      `rule 3: ${DIR}/errors.ts is a shared module and imports ./sql-results`,
    ],
    [
      "session-common.ts",
      "session-common.ts",
      'import type { InfluxSessionHandle } from "./provider";\n',
      `rule 3: ${DIR}/session-common.ts is a shared module and imports ./provider`,
    ],
    // rule 4
    [
      "routes.ts",
      "routes.ts",
      'import { createTextTransport } from "@libredb/provider-sdk/net";\n',
      `rule 4: ${DIR}/routes.ts imports createTextTransport, which only client.ts imports`,
    ],
    [
      "sql-session.ts",
      "sql-policy.ts",
      'import { createTextTransport } from "@libredb/provider-sdk/net";\n',
      `rule 4: ${DIR}/sql-session.ts imports createTextTransport, which only client.ts imports`,
    ],
    [
      "sql-session.ts",
      "sql-policy.ts",
      'import * as net from "@libredb/provider-sdk/net";\nvoid net.createTextTransport;\n',
      `rule 4: ${DIR}/sql-session.ts names createTextTransport, which only client.ts reaches`,
    ],
    [
      "monitoring.ts",
      "monitoring.ts",
      'import * as net from "@libredb/provider-sdk/net";\nconst build = net["createTextTransport"];\n',
      `rule 4: ${DIR}/monitoring.ts names createTextTransport, which only client.ts reaches`,
    ],
    [
      "kinds.ts",
      "kinds.ts",
      'export { createTextTransport } from "@libredb/provider-sdk/net";\n',
      `rule 4: ${DIR}/kinds.ts re-exports createTextTransport, which only client.ts reaches`,
    ],
    [
      "client.ts",
      "client.ts",
      'export { createTextTransport as dial } from "@libredb/provider-sdk/net";\n',
      `rule 4: ${DIR}/client.ts re-exports createTextTransport, which only client.ts reaches`,
    ],
    [
      "client.ts",
      "client.ts",
      "export { createTextTransport };\n",
      `rule 4: ${DIR}/client.ts re-exports createTextTransport, which only client.ts reaches`,
    ],
    [
      "time.ts",
      "time.ts",
      'export * from "@libredb/provider-sdk/net";\n',
      `rule 4: ${DIR}/time.ts re-exports createTextTransport, which only client.ts reaches`,
    ],
    [
      "errors.ts",
      "errors.ts",
      'import { request } from "node:https";\n',
      `rule 4: ${DIR}/errors.ts imports node:https`,
    ],
    ["client.ts", "client.ts", 'import http from "node:http";\n', `rule 4: ${DIR}/client.ts imports node:http`],
    ["versions.ts", "versions.ts", "const send = globalThis.fetch;\n", `rule 4: ${DIR}/versions.ts reaches fetch`],
    ["client.ts", "client.ts", 'void fetch("http://x");\n', `rule 4: ${DIR}/client.ts reaches fetch`],
    // rule 5
    [
      "errors.ts",
      "errors.ts",
      'const path = "/query";\n',
      `rule 5: ${DIR}/errors.ts holds the path literal "/query", which only routes.ts may hold`,
    ],
    [
      "monitoring.ts",
      "monitoring.ts",
      "const path = `/health`;\n",
      `rule 5: ${DIR}/monitoring.ts holds the path literal "/health", which only routes.ts may hold`,
    ],
    [
      "client.ts",
      "client.ts",
      "const path = (db: string) => `/api/v3/${db}`;\n",
      `rule 5: ${DIR}/client.ts holds the path literal "/api/v3/", which only routes.ts may hold`,
    ],
    [
      "sql-policy.ts",
      "sql-policy.ts",
      'const ping = "/ping";\n',
      `rule 5: ${DIR}/sql-policy.ts holds the path literal "/ping", which only routes.ts may hold`,
    ],
    // rule 6
    [
      "errors.ts",
      "errors.ts",
      'import { evaluateInfluxql } from "./policy";\n',
      `layer: ${DIR}/errors.ts imports a value from ./policy, which its layer may not`,
    ],
    [
      "influxql-quote.ts",
      "influxql-quote.ts",
      'import { readSqlSpan } from "./sql-agent-read";\n',
      `layer: ${DIR}/influxql-quote.ts imports a value from ./sql-agent-read, which its layer may not`,
    ],
    [
      "sql-objects.ts",
      "sql-policy.ts",
      'import { influxdbProviderImpl } from "./provider";\n',
      `layer: ${DIR}/sql-objects.ts imports a value from ./provider, which its layer may not`,
    ],
    [
      "sql-results.ts",
      "sql-policy.ts",
      'import { readFileSync } from "node:fs";\n',
      `layer: ${DIR}/sql-results.ts imports node:fs, a runtime built-in`,
    ],
    [
      "connection-options.ts",
      "connection-options.ts",
      'import { isIP } from "node:net";\n',
      `layer: ${DIR}/connection-options.ts imports node:net, a runtime built-in`,
    ],
    [
      "sql-results.ts",
      "sql-policy.ts",
      'const loaded = await import(["./sql-", "objects"].join(""));\n',
      `seam: ${DIR}/sql-results.ts loads a module whose name is not a plain string`,
    ],
    ["stray.ts", "routes.ts", "", `layer: ${DIR}/stray.ts belongs to no layer of the package's seams`],
  ])("%s (from %s) with %p fails", (as, from, line, finding) => {
    expect(plant(as, from, line)).toContain(finding);
  });

  test.each([
    ["sql-objects.ts", "sql-policy.ts", 'import { INFLUX_LIST_CAP } from "./connection-options";\n'],
    ["sql-results.ts", "sql-policy.ts", 'import { quoteUnsafeIntegers } from "@libredb/provider-sdk/values";\n'],
    ["influxql-results.ts", "run-database.ts", 'import { evaluateInfluxql } from "./policy";\n'],
    ["language.ts", "language.ts", 'import { REQUEST_IDENTITY_MAX_CHARACTERS } from "@libredb/provider-sdk/calls";\n'],
    ["functions.ts", "functions.ts", 'import { influxqlConfirmation } from "./language";\n'],
    ["provider.ts", "run-database.ts", 'import { openSql } from "./sql-session";\n'],
    ["index.ts", "functions.ts", 'export { influxdbProviderImpl } from "./provider";\n'],
    ["errors.ts", "errors.ts", 'import type { TextTransport } from "@libredb/provider-sdk/net";\n'],
    ["errors.ts", "errors.ts", 'const sentence = "This server has no InfluxDB /query endpoint.";\n'],
    ["monitoring.ts", "monitoring.ts", 'const notAPath = "/api";\n'],
    ["sql-results.ts", "sql-policy.ts", 'import type { Readable } from "node:stream";\n'],
    ["plaintext.ts", "plaintext.ts", 'import { isIPv4 } from "node:net";\n'],
    [
      "connection-options.ts",
      "connection-options.ts",
      'import * as net from "@libredb/provider-sdk/net";\nvoid net.httpOrigin;\n',
    ],
  ])("%s (from %s) with %p passes", (as, from, line) => {
    expect(plant(as, from, line)).toEqual([]);
  });
});
