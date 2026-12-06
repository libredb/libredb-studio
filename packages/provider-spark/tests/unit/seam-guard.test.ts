/**
 * The Apache Spark package's seam guard, on the Milvus package guard's shape, over every source file of the package:
 * its modules, its build and notices, its generator, its tests and its helpers, and its live kit.
 *
 * Each list below is held exactly, so a stray importer fails by name and a named file that stops importing fails too:
 * who imports @grpc/grpc-js, who imports @grpc/proto-loader, who imports the SDK's gRPC entry, who imports protobufjs,
 * who imports the generated descriptor, who names its file, and who imports the generator. The pure modules
 * (PURE_MODULES) import no I/O, no logger and no transport, and write nothing to the console at all; and grpc-client.ts
 * names no SparkConnectService RPC off SPARK_ALLOWLISTED_RPCS. The driver's side (DRIVER_SIDE) is value-imported only by
 * the wire and the client, and the record alone reaches the wire, by one literal `import("./wire")`. Every rule is
 * proven both ways: the real sources pass it and a planted file fails it by name.
 *
 * The guard is syntactic: a module name built at run time is stated, not chased. Each list grows with its files.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import ts from "typescript";
import { SPARK_ALLOWLISTED_RPCS } from "../../src/grpc-client";

const PACKAGE = join(import.meta.dir, "..", "..");
const ADAPTER = "src/grpc-client.ts";
const CONNECTION = "src/connection-options.ts";
const DESCRIPTOR = "src/proto/descriptor.ts";
const GENERATOR = "scripts/generate-spark-descriptor.mjs";
const DESCRIPTOR_TEST = "tests/unit/descriptor.test.ts";
const THIS_FILE = "tests/unit/seam-guard.test.ts";
const BUILD_STEPS = "build-steps.mjs";
const NOTICES = "notices.mjs";
const BUILD_TEST = "tests/unit/build.test.ts";
const FAKE = "tests/helpers/spark-connect-server.ts";
const HANDSHAKE_CASES = "tests/helpers/spark-handshake-cases.ts";
const CLIENT_TEST = "tests/unit/grpc-client.test.ts";
const TLS_HANDSHAKE_TEST = "tests/unit/tls-handshake.test.ts";
/** Encodes the ErrorInfo details a status carries, to read them back with the bounded decoder. */
const STATUS_DETAILS_TEST = "tests/unit/status-details.test.ts";
/** The capture harness: it dials Spark with grpc-js over the generator's own definition, never the descriptor. */
const HARNESS = "tests/live/spark-evidence.ts";
const SOURCE_FILE = /\.(c|m)?(t|j)sx?$/;
const WIRE = "src/wire.ts";
const CLIENT_MODULE = "src/client.ts";
/**
 * The modules that may be value-imported only on the driver's side: the client, and the gRPC client and the connection
 * reader it opens a channel with. The wire imports the client, and the client the other two; nothing else imports any
 * of them but by type.
 */
const DRIVER_SIDE: readonly string[] = [CLIENT_MODULE, ADAPTER, CONNECTION];
const DRIVER_SIDE_IMPORTERS: readonly string[] = [WIRE, CLIENT_MODULE];
/** The modules that reach the wire, each by one literal `import("./wire")`: the record alone. */
const WIRE_IMPORTERS: readonly string[] = ["src/provider.ts"];

// The named lists. Each grows in the change that adds its files.
const GRPC_IMPORTERS: readonly string[] = [HARNESS, FAKE, CLIENT_TEST, TLS_HANDSHAKE_TEST];
const PROTO_LOADER_IMPORTERS: readonly string[] = [ADAPTER, DESCRIPTOR, GENERATOR, DESCRIPTOR_TEST, HARNESS];
/** The SDK's gRPC entry imports grpc-js, so a module that imports it is on the driver's side. */
const SDK_GRPC_IMPORTERS: readonly string[] = [ADAPTER, CONNECTION, HANDSHAKE_CASES];
const PROTOBUFJS_IMPORTERS: readonly string[] = [GENERATOR, FAKE, STATUS_DETAILS_TEST, HARNESS];
const DESCRIPTOR_IMPORTERS: readonly string[] = [ADAPTER];
const DESCRIPTOR_READERS: readonly string[] = [GENERATOR, BUILD_STEPS, NOTICES, BUILD_TEST, DESCRIPTOR_TEST, THIS_FILE];
const GENERATOR_IMPORTERS: readonly string[] = [DESCRIPTOR_TEST, HARNESS];
/** The pure modules: no I/O, no logger, no transport and no console. */
const PURE_MODULES: readonly string[] = [
  "src/constants.ts",
  "src/namespace.ts",
  "src/status-details.ts",
  "src/errors.ts",
  "src/version.ts",
  "src/requests.ts",
  "src/statement-shape.ts",
  "src/heartbeat.ts",
];
const IO_MODULE =
  /^(?:node:)?(?:fs|fs\/promises|net|tls|http|http2|https|dns|dgram|child_process|worker_threads)$|^@grpc\/|^@libredb\/provider-sdk\/grpc$|(?:^|\/)logger$/;

interface RepositoryFile {
  readonly path: string;
  readonly sf: ts.SourceFile;
}

const parse = (path: string, text: string) => ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);

/** Every source file of the package, by its path relative to the package, with `/` between segments. */
function heldFiles(): RepositoryFile[] {
  return readdirSync(PACKAGE, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && SOURCE_FILE.test(entry.name))
    .map((entry) => relative(PACKAGE, join(entry.parentPath, entry.name)).split(sep).join("/"))
    .filter((path) => !path.startsWith("node_modules/") && !path.startsWith("dist/"))
    .sort()
    .map((path) => ({ path, sf: parse(path, readFileSync(join(PACKAGE, path), "utf8")) }));
}

interface ModuleReference {
  readonly specifier: string;
  readonly form: "declaration" | "import()" | "require()";
  /** A declaration that brings in types only: `import type`, `export type`, or every named binding `type`. */
  readonly typeOnly: boolean;
}

function typeOnlyClause(node: ts.ImportDeclaration | ts.ExportDeclaration): boolean {
  if (ts.isExportDeclaration(node)) {
    if (node.isTypeOnly) return true;
    const clause = node.exportClause;
    return clause !== undefined && ts.isNamedExports(clause) && clause.elements.every((element) => element.isTypeOnly);
  }
  const clause = node.importClause;
  if (clause === undefined) return false;
  if (clause.isTypeOnly) return true;
  if (clause.name !== undefined) return false;
  const bindings = clause.namedBindings;
  return (
    bindings !== undefined && ts.isNamedImports(bindings) && bindings.elements.every((element) => element.isTypeOnly)
  );
}

/** Every module a file names, with the form it names it in; a call whose argument is not a literal is reported too. */
function moduleReferences(sf: ts.SourceFile): { readonly references: ModuleReference[]; readonly computed: number } {
  const references: ModuleReference[] = [];
  let computed = 0;
  const visit = (node: ts.Node) => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      references.push({ specifier: node.moduleSpecifier.text, form: "declaration", typeOnly: typeOnlyClause(node) });
    }
    if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference) &&
      ts.isStringLiteral(node.moduleReference.expression)
    ) {
      references.push({
        specifier: node.moduleReference.expression.text,
        form: "declaration",
        typeOnly: node.isTypeOnly,
      });
    }
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const form =
        callee.kind === ts.SyntaxKind.ImportKeyword
          ? "import()"
          : ts.isIdentifier(callee) && callee.text === "require"
            ? "require()"
            : undefined;
      if (form !== undefined) {
        const [argument] = node.arguments;
        if (argument !== undefined && ts.isStringLiteral(argument))
          references.push({ specifier: argument.text, form, typeOnly: false });
        else computed += 1;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return { references, computed };
}

const moduleNames = (sf: ts.SourceFile) => moduleReferences(sf).references.map((reference) => reference.specifier);

const importsPackage = (name: string) => (file: RepositoryFile) =>
  moduleNames(file.sf).some(
    (specifier) =>
      specifier === name || specifier.startsWith(`${name}/`) || specifier.includes(`node_modules/${name}/`),
  );
const importsSdkGrpc = (file: RepositoryFile) =>
  moduleNames(file.sf).some((specifier) => specifier === "@libredb/provider-sdk/grpc");
const importsDescriptor = (file: RepositoryFile) =>
  moduleNames(file.sf).some((specifier) => /(?:^|\/)proto\/descriptor(?:\.ts)?$/.test(specifier));
const importsGenerator = (file: RepositoryFile) =>
  moduleNames(file.sf).some((specifier) => specifier.endsWith("generate-spark-descriptor.mjs"));

/** A string, other than a module name, whose last path segment is `descriptor.ts`. */
function namesDescriptorFile(file: RepositoryFile): boolean {
  const modules = new Set(moduleNames(file.sf));
  let found = false;
  const visit = (node: ts.Node) => {
    if (
      (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) &&
      !modules.has(node.text) &&
      /(?:^|[/\\])descriptor\.ts$/.test(node.text)
    )
      found = true;
    if (ts.isTemplateExpression(node) && /descriptor\.ts$/.test(node.getText(file.sf).slice(0, -1))) found = true;
    ts.forEachChild(node, visit);
  };
  visit(file.sf);
  return found;
}

interface Rule {
  readonly name: string;
  readonly named: readonly string[];
  readonly holds: (file: RepositoryFile) => boolean;
}

const RULES: readonly Rule[] = [
  { name: "@grpc/grpc-js importers", named: GRPC_IMPORTERS, holds: importsPackage("@grpc/grpc-js") },
  { name: "@grpc/proto-loader importers", named: PROTO_LOADER_IMPORTERS, holds: importsPackage("@grpc/proto-loader") },
  { name: "SDK gRPC entry importers", named: SDK_GRPC_IMPORTERS, holds: importsSdkGrpc },
  { name: "protobufjs importers", named: PROTOBUFJS_IMPORTERS, holds: importsPackage("protobufjs") },
  { name: "descriptor importers", named: DESCRIPTOR_IMPORTERS, holds: importsDescriptor },
  { name: "descriptor readers", named: DESCRIPTOR_READERS, holds: namesDescriptorFile },
  { name: "generator importers", named: GENERATOR_IMPORTERS, holds: importsGenerator },
];

function findings(rule: Rule, files: readonly RepositoryFile[]): string[] {
  const found = new Set(files.filter(rule.holds).map((file) => file.path));
  const listed = new Set(files.map((file) => file.path));
  return [
    ...[...found].filter((path) => !rule.named.includes(path)).map((path) => `${rule.name}: ${path} is not named`),
    ...rule.named
      .filter((path) => !found.has(path))
      .map((path) =>
        listed.has(path)
          ? `${rule.name}: ${path} is named and no longer qualifies`
          : `${rule.name}: ${path} is named and missing`,
      ),
  ];
}

/** The package module `specifier` names from `from`, by its path relative to the package, or undefined for another. */
function resolvedModule(from: string, specifier: string): string | undefined {
  if (!specifier.startsWith(".")) return undefined;
  const base = join(from, "..", specifier).split(sep).join("/");
  return /\.(c|m)?(t|j)sx?$/.test(base) ? base : `${base}.ts`;
}

/**
 * The door's findings among the package's modules (src/): a value import of the driver's side by any module but the
 * wire; a reference to the wire in any form but a literal `import()`; a literal `import()` of the wire by a module not
 * named in `WIRE_IMPORTERS`, and a named one that no longer reaches it; and a module name that is not a literal, which
 * the guard cannot read.
 */
function wireFindings(files: readonly RepositoryFile[]): string[] {
  const out: string[] = [];
  const reaching = new Set<string>();
  for (const file of files.filter((candidate) => candidate.path.startsWith("src/"))) {
    const { references, computed } = moduleReferences(file.sf);
    if (computed > 0) out.push(`${file.path} names a module that is not a literal`);
    for (const reference of references) {
      const target = resolvedModule(file.path, reference.specifier);
      if (target === undefined) continue;
      if (DRIVER_SIDE.includes(target) && !reference.typeOnly && !DRIVER_SIDE_IMPORTERS.includes(file.path)) {
        out.push(`${file.path} value-imports ${target}, which only ${DRIVER_SIDE_IMPORTERS.join(" and ")} may`);
      }
      if (target === WIRE) {
        if (reference.form !== "import()") out.push(`${file.path} imports ${WIRE} statically`);
        else if (!WIRE_IMPORTERS.includes(file.path)) out.push(`${file.path} reaches ${WIRE} and is not the record`);
        else reaching.add(file.path);
      }
    }
  }
  for (const path of WIRE_IMPORTERS)
    if (!reaching.has(path)) out.push(`${path} is the record and does not reach ${WIRE}`);
  return out;
}

function pureFindings(files: readonly RepositoryFile[]): string[] {
  const out: string[] = [];
  for (const path of PURE_MODULES) {
    const file = files.find((candidate) => candidate.path === path);
    if (file === undefined) {
      out.push(`${path} is a pure module and missing`);
      continue;
    }
    for (const specifier of moduleNames(file.sf))
      if (IO_MODULE.test(specifier)) out.push(`${path} imports ${specifier}`);
    let consoled = false;
    const visit = (node: ts.Node) => {
      if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "console")
        consoled = true;
      ts.forEachChild(node, visit);
    };
    visit(file.sf);
    if (consoled) out.push(`${path} writes to the console`);
  }
  return out;
}

const REAL = heldFiles();
const replaced = (path: string, text: string) => [
  ...REAL.filter((file) => file.path !== path),
  { path, sf: parse(path, text) },
];

describe("the import lists hold, among the package's files", () => {
  test.each(RULES.map((rule) => [rule.name, rule] as const))("%s: the real sources pass", (_name, rule) => {
    expect(findings(rule, REAL)).toEqual([]);
  });

  test.each([
    ["@grpc/grpc-js importers", "src/stray.ts", 'import { Client } from "@grpc/grpc-js";\n'],
    ["@grpc/grpc-js importers", "src/stray.ts", 'const grpc = require("@grpc/grpc-js/build/src/index.js");\n'],
    ["@grpc/proto-loader importers", "tests/unit/stray.test.ts", 'import { fromJSON } from "@grpc/proto-loader";\n'],
    ["SDK gRPC entry importers", "src/session.ts", 'import { grpcTarget } from "@libredb/provider-sdk/grpc";\n'],
    ["protobufjs importers", "tests/unit/stray.test.ts", 'import protobuf from "protobufjs";\n'],
    ["descriptor importers", "src/stray.ts", 'import { SPARK_DESCRIPTOR } from "./proto/descriptor";\n'],
    ["descriptor readers", "tests/unit/stray.test.ts", 'const text = readFileSync("src/proto/descriptor.ts");\n'],
    [
      "generator importers",
      "tests/unit/stray.test.ts",
      'import { loadSparkDescriptor } from "../../scripts/generate-spark-descriptor.mjs";\n',
    ],
  ] as const)("%s: a planted %s fails by name", (name, path, text) => {
    const rule = RULES.find((candidate) => candidate.name === name) as Rule;
    expect(findings(rule, replaced(path, text))).toEqual([`${name}: ${path} is not named`]);
  });

  test("a named file that stops importing fails by name", () => {
    const rule = RULES.find((candidate) => candidate.name === "@grpc/proto-loader importers") as Rule;
    expect(findings(rule, replaced(DESCRIPTOR_TEST, "export {};\n"))).toEqual([
      `@grpc/proto-loader importers: ${DESCRIPTOR_TEST} is named and no longer qualifies`,
    ]);
  });
});

describe("the wire is the one door to the driver's side", () => {
  test("only the record reaches the wire, by one literal import, and no module imports it statically", () => {
    expect(wireFindings(REAL)).toEqual([]);
    // Only the wire and the client value-import the driver's side; a type import is no import at run time.
    const only = `which only ${WIRE} and ${CLIENT_MODULE} may`;
    expect(wireFindings(replaced("src/monitoring.ts", 'import { SparkClient } from "./client";\n'))).toEqual([
      `src/monitoring.ts value-imports ${CLIENT_MODULE}, ${only}`,
    ]);
    expect(wireFindings(replaced("src/monitoring.ts", 'import { grpcWireTransport } from "./grpc-client";\n'))).toEqual(
      [`src/monitoring.ts value-imports ${ADAPTER}, ${only}`],
    );
    expect(
      wireFindings(
        replaced("src/monitoring.ts", 'export { buildSparkConnectionOptions } from "./connection-options";\n'),
      ),
    ).toEqual([`src/monitoring.ts value-imports ${CONNECTION}, ${only}`]);
    expect(wireFindings(replaced("src/monitoring.ts", 'import type { SparkClient } from "./client";\n'))).toEqual([]);
    // The wire in any form but a literal import() is a static import, which would put the driver in the entry; the
    // record that imports it so no longer reaches it by the one door.
    expect(wireFindings(replaced("src/provider.ts", 'import * as wire from "./wire";\n'))).toEqual([
      `src/provider.ts imports ${WIRE} statically`,
      `src/provider.ts is the record and does not reach ${WIRE}`,
    ]);
    // A literal import() from a module the list does not name, and a computed one, which the guard cannot read.
    expect(wireFindings(replaced("src/monitoring.ts", 'export const open = () => import("./wire");\n'))).toEqual([
      `src/monitoring.ts reaches ${WIRE} and is not the record`,
    ]);
    expect(
      wireFindings(replaced("src/monitoring.ts", 'const name = "./wire";\nexport const open = () => import(name);\n')),
    ).toEqual(["src/monitoring.ts names a module that is not a literal"]);
  });
});

describe("pure modules import no I/O, no logger and no transport", () => {
  test("the real sources pass", () => {
    expect(pureFindings(REAL)).toEqual([]);
  });

  test.each([
    ['import { readFileSync } from "node:fs";\n', "node:fs"],
    ['import { logger } from "./logger";\n', "./logger"],
    ['import { openGrpcChannel } from "@libredb/provider-sdk/grpc";\n', "@libredb/provider-sdk/grpc"],
    ['import { credentials } from "@grpc/grpc-js";\n', "@grpc/grpc-js"],
  ] as const)("a planted %p fails by name", (text, specifier) => {
    expect(pureFindings(replaced("src/namespace.ts", text))).toEqual([`src/namespace.ts imports ${specifier}`]);
  });

  test("a planted console call fails by name", () => {
    expect(pureFindings(replaced("src/constants.ts", "console.log(1);\n"))).toEqual([
      "src/constants.ts writes to the console",
    ]);
  });
});

/**
 * Every string and every identifier in `sf` that names one of `rpcs` off SPARK_ALLOWLISTED_RPCS, so an RPC read by a
 * property access or a destructuring is found as one named in a string is. Syntactic: a name built at run time is not
 * chased.
 */
function offAllowlist(sf: ts.SourceFile, rpcs: readonly string[]): string[] {
  const allowed: readonly string[] = SPARK_ALLOWLISTED_RPCS;
  const names: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isIdentifier(node))
      names.push(node.text);
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return names.filter((text) => rpcs.includes(text) && !allowed.includes(text));
}

describe("the allowlist", () => {
  const proto = readFileSync(join(PACKAGE, "src", "proto", "spark", "connect", "base.proto"), "utf8");
  const block = proto.slice(proto.indexOf("service SparkConnectService {"));
  const rpcs = [...block.matchAll(/^\s*rpc (\w+)\(/gm)].map((match) => match[1] as string);

  test("grpc-client.ts names no SparkConnectService RPC off SPARK_ALLOWLISTED_RPCS", () => {
    expect(rpcs).toHaveLength(12);
    const adapter = REAL.find((file) => file.path === ADAPTER) as RepositoryFile;
    expect(offAllowlist(adapter.sf, rpcs)).toStrictEqual([]);
  });

  test.each([
    ["a string", 'const rpc = "ReattachExecute";\n'],
    ["a property access", "declare const full: Record<string, unknown>;\nfull.ReattachExecute;\n"],
    [
      "a destructured property",
      "declare const full: Record<string, unknown>;\nconst { ReattachExecute: reattach } = full;\n",
    ],
  ])("an RPC off the allowlist named by %s fails by name", (_form, text) => {
    expect(offAllowlist(parse(ADAPTER, text), rpcs)).toStrictEqual(["ReattachExecute"]);
  });
});
