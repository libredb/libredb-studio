/**
 * The Oxia package's seam guard (SB1-2.4, rule 3), on the legacy Oxia guard's shape, over every source file of the
 * package: its modules, its build and notices, its generator, its tests and its helpers.
 *
 * Each list below is held exactly, so a stray importer fails by name and a named file that stops importing, or is
 * gone, fails too: who imports @grpc/grpc-js, who imports @grpc/proto-loader, which of the package's modules import the
 * SDK's gRPC entry, who imports protobufjs, who imports the generated descriptor, and who imports its generator. Among
 * the package's modules, the driver's side of the lazy boundary (the boot budget rule, build-steps.mjs) has one door:
 * no module but src/wire.ts value-imports src/grpc-client.ts or src/connection-options.ts (grpc-client.ts' own import of
 * connection-options.ts is on the driver's side), no module imports src/wire.ts statically, and only the modules
 * `WIRE_IMPORTERS` names reach it, each by one literal `import("./wire")`. Every rule is proven both ways: the real
 * sources pass it and a planted file fails it by name.
 *
 * Rules 1, 2 and 4 hold the adapter's allowlist: the filtered stubs carry exactly the read RPCs and their paths, and no
 * string in grpc-client.ts names an RPC of the vendored protos that is off the allowlist (C9).
 *
 * The guard is syntactic: a module name built at run time or a require reached under another name is stated, not
 * chased; a module name that is not a literal is itself a finding of the wire's rule.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import ts from "typescript";
import { OXIA_ALLOWLISTED_RPCS, OXIA_HEALTH_RPCS } from "../../src/client";
import { allowlistedServices, allowlistFindings } from "../../src/grpc-client";

const PACKAGE = join(import.meta.dir, "..", "..");
const DESCRIPTOR = "src/proto/descriptor.ts";
const GENERATOR = "scripts/generate-oxia-descriptor.mjs";
const DESCRIPTOR_TEST = "tests/unit/descriptor.test.ts";
const THIS_FILE = "tests/unit/seam-guard.test.ts";
const ADAPTER = "src/grpc-client.ts";
const CONNECTION = "src/connection-options.ts";
const WIRE = "src/wire.ts";
const ADAPTER_TEST = "tests/unit/grpc-client.test.ts";
/** Dials a local server through the call's egress service stand-ins. */
const EGRESS_TEST = "tests/unit/egress.test.ts";
const SOURCE_FILE = /\.(c|m)?(t|j)sx?$/;

/** Serves the built bundle's first open from a local gRPC server. */
const NODE_RUNTIME_TEST = "tests/integration/node-runtime.test.ts";
/** The raw seeder, the one writer to the fixture servers, over grpc-js and the vendored client proto. */
const RAW_SEEDER = "tests/live/oxia-seed-raw.ts";
/** The agent boundary probe, which drives grpc-js over the descriptor against the two servers its run.sh starts. */
const BOUNDARY_PROBE = "tests/live/oxia-agent-boundary.ts";
const GRPC_IMPORTERS: readonly string[] = [ADAPTER_TEST, EGRESS_TEST, NODE_RUNTIME_TEST, RAW_SEEDER, BOUNDARY_PROBE];
const PROTO_LOADER_IMPORTERS: readonly string[] = [
  GENERATOR,
  DESCRIPTOR,
  DESCRIPTOR_TEST,
  ADAPTER,
  RAW_SEEDER,
  BOUNDARY_PROBE,
];
/** The SDK's gRPC entry imports grpc-js, so a module of the package that imports it is on the driver's side. */
const SDK_GRPC_IMPORTERS: readonly string[] = [ADAPTER, CONNECTION];
const PROTOBUFJS_IMPORTERS: readonly string[] = [GENERATOR];
const DESCRIPTOR_IMPORTERS: readonly string[] = [DESCRIPTOR_TEST, ADAPTER, BOUNDARY_PROBE];
const GENERATOR_IMPORTERS: readonly string[] = [DESCRIPTOR_TEST];
/** The driver's side, and the modules that may value-import it: the wire, and the driver's side itself. */
const DRIVER_SIDE: readonly string[] = [ADAPTER, CONNECTION];
const DRIVER_SIDE_IMPORTERS: readonly string[] = [WIRE, ...DRIVER_SIDE];
/** The modules that reach the wire, each by one literal `import("./wire")`: the record, at its first open. */
const WIRE_IMPORTERS: readonly string[] = ["src/provider.ts"];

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

/** How a file names a module: a declaration (`import`, `export ... from`, `import x = require()`) or a call. */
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

/** Every module a file names, with the form it names it in; a call whose argument is not a literal is counted too. */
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
const moduleImportsSdkGrpc = (file: RepositoryFile) =>
  file.path.startsWith("src/") && moduleNames(file.sf).some((specifier) => specifier === "@libredb/provider-sdk/grpc");
const importsDescriptor = (file: RepositoryFile) =>
  moduleNames(file.sf).some((specifier) => /(?:^|\/)proto\/descriptor(?:\.ts)?$/.test(specifier));
const importsGenerator = (file: RepositoryFile) =>
  moduleNames(file.sf).some((specifier) => specifier.endsWith("generate-oxia-descriptor.mjs"));

interface Rule {
  readonly name: string;
  readonly named: readonly string[];
  readonly holds: (file: RepositoryFile) => boolean;
}

const RULES: readonly Rule[] = [
  { name: "@grpc/grpc-js importers", named: GRPC_IMPORTERS, holds: importsPackage("@grpc/grpc-js") },
  { name: "@grpc/proto-loader importers", named: PROTO_LOADER_IMPORTERS, holds: importsPackage("@grpc/proto-loader") },
  { name: "SDK gRPC entry importers among the modules", named: SDK_GRPC_IMPORTERS, holds: moduleImportsSdkGrpc },
  { name: "protobufjs importers", named: PROTOBUFJS_IMPORTERS, holds: importsPackage("protobufjs") },
  { name: "descriptor importers", named: DESCRIPTOR_IMPORTERS, holds: importsDescriptor },
  { name: "generator importers", named: GENERATOR_IMPORTERS, holds: importsGenerator },
];

const ruleNamed = (name: string) => RULES.find((candidate) => candidate.name === name) as Rule;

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
 * The door's findings among the package's modules (src/): a value import of the driver's side by a module that is
 * neither the wire nor on that side; a reference to the wire in any form but a literal `import()`; a literal `import()`
 * of the wire by a module `WIRE_IMPORTERS` does not name, and a named one that no longer reaches it; and a module name
 * that is not a literal, which the guard cannot read.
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
        out.push(`${file.path} value-imports ${target}, which only ${WIRE} may`);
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

const REAL = heldFiles();
const replaced = (path: string, text: string) => [
  ...REAL.filter((file) => file.path !== path),
  { path, sf: parse(path, text) },
];

describe("the import lists hold, among the files this guard holds (SB1-2.4 rule 3)", () => {
  test.each(RULES.map((rule) => [rule.name, rule] as const))("%s: the real sources pass", (_name, rule) => {
    expect(findings(rule, REAL)).toEqual([]);
  });

  test("the guard reads files, so no rule passes over nothing", () => {
    const paths = REAL.map((file) => file.path);
    for (const path of [
      DESCRIPTOR,
      GENERATOR,
      DESCRIPTOR_TEST,
      ADAPTER,
      ADAPTER_TEST,
      CONNECTION,
      WIRE,
      "src/client.ts",
      "src/constants.ts",
      THIS_FILE,
    ])
      expect(paths).toContain(path);
  });

  test.each([
    ["@grpc/grpc-js importers", "src/stray.ts", 'import { Client } from "@grpc/grpc-js";\n'],
    ["@grpc/grpc-js importers", "src/stray.ts", 'const grpc = require("@grpc/grpc-js/build/src/index.js");\n'],
    ["@grpc/proto-loader importers", "src/client.ts", 'import type { PackageDefinition } from "@grpc/proto-loader";\n'],
    [
      "SDK gRPC entry importers among the modules",
      "src/routing.ts",
      'import { grpcTarget } from "@libredb/provider-sdk/grpc";\n',
    ],
    ["protobufjs importers", "tests/unit/stray.test.ts", 'import protobuf from "protobufjs";\n'],
    ["descriptor importers", "src/client.ts", 'import { OXIA_DESCRIPTOR } from "./proto/descriptor";\n'],
    ["descriptor importers", "src/order.ts", 'import { OXIA_DESCRIPTOR } from "./proto/descriptor";\n'],
    [
      "generator importers",
      "tests/unit/stray.test.ts",
      'import { loadOxiaDescriptor } from "../../scripts/generate-oxia-descriptor.mjs";\n',
    ],
  ] as const)("%s: a planted %s fails by name", (name, path, text) => {
    expect(findings(ruleNamed(name), replaced(path, text))).toEqual([`${name}: ${path} is not named`]);
  });

  test("a named file that stops importing fails by name", () => {
    expect(
      findings(ruleNamed("@grpc/proto-loader importers"), replaced(DESCRIPTOR, "export const OXIA_DESCRIPTOR = {};\n")),
    ).toEqual([`@grpc/proto-loader importers: ${DESCRIPTOR} is named and no longer qualifies`]);
    const emptied = replaced(DESCRIPTOR_TEST, "export {};\n");
    for (const name of ["descriptor importers", "generator importers", "@grpc/proto-loader importers"]) {
      expect(findings(ruleNamed(name), emptied)).toEqual([
        `${name}: ${DESCRIPTOR_TEST} is named and no longer qualifies`,
      ]);
    }
  });

  test("the adapter's test that stops importing grpc-js fails by name", () => {
    expect(findings(ruleNamed("@grpc/grpc-js importers"), replaced(ADAPTER_TEST, "export {};\n"))).toEqual([
      `@grpc/grpc-js importers: ${ADAPTER_TEST} is named and no longer qualifies`,
    ]);
  });

  test("the raw seeder that stops importing grpc-js or the proto loader fails by name", () => {
    const emptied = replaced(RAW_SEEDER, "export {};\n");
    for (const name of ["@grpc/grpc-js importers", "@grpc/proto-loader importers"]) {
      expect(findings(ruleNamed(name), emptied)).toEqual([`${name}: ${RAW_SEEDER} is named and no longer qualifies`]);
    }
  });

  test("a planted tests/live/ file of the package that loads grpc-js fails by name", () => {
    const path = "tests/live/oxia-stray.ts";
    expect(
      findings(ruleNamed("@grpc/grpc-js importers"), replaced(path, 'import * as grpc from "@grpc/grpc-js";\n')),
    ).toEqual([`@grpc/grpc-js importers: ${path} is not named`]);
  });

  test("a named file that is gone fails by name", () => {
    const gone = REAL.filter((file) => file.path !== DESCRIPTOR_TEST);
    expect(findings(ruleNamed("generator importers"), gone)).toEqual([
      `generator importers: ${DESCRIPTOR_TEST} is named and missing`,
    ]);
  });

  test("every import form is read: from, a side-effect import, import() and require()", () => {
    const rule = ruleNamed("@grpc/grpc-js importers");
    for (const text of [
      'import { Client } from "@grpc/grpc-js";\n',
      'export { Client } from "@grpc/grpc-js";\n',
      'import "@grpc/grpc-js";\n',
      'export const load = () => import("@grpc/grpc-js");\n',
      'const grpc = require("@grpc/grpc-js");\n',
      'import grpc = require("@grpc/grpc-js");\n',
    ]) {
      expect({ text, found: findings(rule, replaced("src/stray.ts", text)) }).toEqual({
        text,
        found: ["@grpc/grpc-js importers: src/stray.ts is not named"],
      });
    }
  });
});

describe("the lazy boundary: one door to the driver's side", () => {
  test("only the record reaches the wire, by one literal import, and no module imports it statically", () => {
    expect(wireFindings(REAL)).toEqual([]);
    // The wire and the driver's side are the only modules that value-import it; a type import is no import at run time.
    expect(wireFindings(replaced("src/routing.ts", 'import { createGrpcOxiaClient } from "./grpc-client";\n'))).toEqual(
      [`src/routing.ts value-imports ${ADAPTER}, which only ${WIRE} may`],
    );
    expect(
      wireFindings(replaced("src/routing.ts", 'export { buildOxiaConnectionOptions } from "./connection-options";\n')),
    ).toEqual([`src/routing.ts value-imports ${CONNECTION}, which only ${WIRE} may`]);
    expect(
      wireFindings(replaced("src/routing.ts", 'import type { OxiaWireTransport } from "./grpc-client";\n')),
    ).toEqual([]);
    expect(
      wireFindings(replaced("src/routing.ts", 'import { type OxiaConnectionOptions } from "./connection-options";\n')),
    ).toEqual([]);
    // The wire in any form but a literal import() is a static import, which would put the driver in the entry.
    expect(wireFindings(replaced("src/provider.ts", 'import * as wire from "./wire";\n'))).toEqual([
      `src/provider.ts imports ${WIRE} statically`,
      `src/provider.ts is the record and does not reach ${WIRE}`,
    ]);
    expect(wireFindings(replaced("src/provider.ts", 'export { createGrpcOxiaClient } from "./wire";\n'))).toEqual([
      `src/provider.ts imports ${WIRE} statically`,
      `src/provider.ts is the record and does not reach ${WIRE}`,
    ]);
    // A literal import() from a module the list does not name, and a computed one, which the guard cannot read.
    expect(wireFindings(replaced("src/routing.ts", 'export const open = () => import("./wire");\n'))).toEqual([
      `src/routing.ts reaches ${WIRE} and is not the record`,
    ]);
    expect(
      wireFindings(replaced("src/routing.ts", 'const name = "./wire";\nexport const open = () => import(name);\n')),
    ).toEqual(["src/routing.ts names a module that is not a literal"]);
  });
});

// -- the allowlist (SB1-2.4 rules 1, 2 and 4) ------------------------------------------------------------------------

/** The RPC names grpc-client.ts may not spell: every RPC of both vendored services off the allowlist. */
const FORBIDDEN_RPC_NAMES: readonly string[] = [
  "Write",
  "WriteStream",
  "CreateSession",
  "KeepAlive",
  "CloseSession",
  "GetNotifications",
  "GetSequenceUpdates",
  "Watch",
];

/** Every `rpc <Name>(` of one service of a vendored proto. */
function protoRpcs(file: string, service: string): string[] {
  const text = readFileSync(join(PACKAGE, "src", "proto", file), "utf8");
  const start = text.indexOf(`service ${service} {`);
  expect(start).toBeGreaterThanOrEqual(0);
  const body = text.slice(start, text.indexOf("\n}", start));
  return [...body.matchAll(/^\s*rpc (\w+)\(/gm)].map((match) => match[1] as string);
}

/** Every string literal and no-substitution template of a file that names a forbidden RPC, by file. */
function rpcNameFindings(file: RepositoryFile): string[] {
  const named: string[] = [];
  const visit = (node: ts.Node) => {
    if (
      (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) &&
      FORBIDDEN_RPC_NAMES.includes(node.text)
    )
      named.push(`${file.path} names ${node.text}`);
    ts.forEachChild(node, visit);
  };
  visit(file.sf);
  return named;
}

describe("the adapter's allowlist (SB1-2.4 rules 1, 2 and 4)", () => {
  test("rule 1: the filtered stubs hold the allowlist and nothing else", () => {
    const { client, health } = allowlistedServices();
    expect(allowlistFindings([...Object.keys(client), ...Object.keys(health).map((name) => `Health/${name}`)])).toEqual(
      [],
    );
  });

  test("rule 2: the method paths of both filtered services", () => {
    const { client, health } = allowlistedServices();
    const paths = [...Object.values(client), ...Object.values(health)].map((method) => method.path);
    expect(paths).toEqual([
      "/io.oxia.proto.v1.OxiaClient/GetShardAssignments",
      "/io.oxia.proto.v1.OxiaClient/Read",
      "/io.oxia.proto.v1.OxiaClient/List",
      "/io.oxia.proto.v1.OxiaClient/RangeScan",
      "/grpc.health.v1.Health/Check",
    ]);
  });

  test("rule 4: the forbidden names are every RPC of the vendored protos off the allowlist", () => {
    const allowed: readonly string[] = OXIA_ALLOWLISTED_RPCS;
    const healthAllowed: readonly string[] = OXIA_HEALTH_RPCS;
    const clientOff = protoRpcs("client.proto", "OxiaClient").filter((rpc) => !allowed.includes(rpc));
    const healthOff = protoRpcs("grpc/health/v1/health.proto", "Health").filter((rpc) => !healthAllowed.includes(rpc));
    // Health/List is off the allowlist, but as a string it is OxiaClient's allowlisted List, which the adapter names.
    expect(healthOff).toContain("List");
    const spelled = [...clientOff, ...healthOff.filter((rpc) => !allowed.includes(rpc))];
    expect([...new Set(spelled)].sort()).toEqual([...FORBIDDEN_RPC_NAMES].sort());
  });

  test("rule 4: no string of grpc-client.ts names a forbidden RPC", () => {
    const adapter = REAL.find((file) => file.path === ADAPTER) as RepositoryFile;
    expect(adapter).toBeDefined();
    expect(rpcNameFindings(adapter)).toEqual([]);
  });

  test("rule 4: a planted adapter text naming Write fails by name", () => {
    const planted = { path: ADAPTER, sf: parse(ADAPTER, 'const rpc = "Write";\nconst other = `Watch`;\n') };
    expect(rpcNameFindings(planted)).toEqual([`${ADAPTER} names Write`, `${ADAPTER} names Watch`]);
  });
});
