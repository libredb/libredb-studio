/**
 * The Milvus package's seam guard (vector-family spec E3, E15, E19, 5.11), on the legacy Milvus guard's shape, over
 * every source file of the package: its modules, its build and notices, its generator, its tests and its helpers, its
 * live harness and the two capture probes its recording kits run.
 *
 * Each list below is held exactly, so a stray importer fails by name and a named file that stops importing fails too:
 * who imports @grpc/grpc-js, who imports @grpc/proto-loader, who imports the SDK's gRPC entry, who imports protobufjs,
 * who imports the generated descriptor, who names its file, and who imports the generator. Among the package's
 * modules, the driver's side of the lazy boundary (the boot budget rule, build-steps.mjs) has one door: no module but
 * src/wire.ts value-imports src/grpc-client.ts or src/connection-options.ts, no module imports src/wire.ts statically,
 * and the record reaches it by one literal `import("./wire")`. The modules hold no logger and write nothing to the
 * console (E19); the client's method set is E15's allowlist, mapped one to one onto the RPCs the stub holds, with no
 * Connect and no telemetry method (E3); and grpc-client.ts names no MilvusService RPC off the allowlist. Every rule is
 * proven both ways: the real sources pass it and a planted file fails it by name.
 *
 * The guard is syntactic: a module name built at run time, a require reached under another name, or a file read by a
 * path built from pieces is stated, not chased; a module name that is not a literal is itself a finding of the wire's
 * rule.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import ts from "typescript";
import { MILVUS_CLIENT_METHODS } from "../../src/client";
import { MILVUS_ALLOWLISTED_RPCS } from "../../src/grpc-client";

const PACKAGE = join(import.meta.dir, "..", "..");
const ADAPTER = "src/grpc-client.ts";
const CONNECTION = "src/connection-options.ts";
const WIRE = "src/wire.ts";
const DESCRIPTOR = "src/proto/descriptor.ts";
const GENERATOR = "scripts/generate-milvus-descriptor.mjs";
const BUILD_STEPS = "build-steps.mjs";
const NOTICES = "notices.mjs";
const ADAPTER_TEST = "tests/unit/grpc-client.test.ts";
const TLS_TEST = "tests/unit/tls-handshake.test.ts";
const EGRESS_TEST = "tests/unit/egress.test.ts";
const HANDSHAKE_CASES = "tests/helpers/handshake-cases.ts";
const DESCRIPTOR_TEST = "tests/unit/descriptor.test.ts";
const WIRE_FIELDS_TEST = "tests/unit/wire-fields.test.ts";
const BUILD_TEST = "tests/unit/build.test.ts";
const NODE_RUNTIME_TEST = "tests/integration/node-runtime.test.ts";
/** The capture harness, run by hand, which drives grpc-js with the definition the generator builds. */
const HARNESS = "tests/live/milvus-evidence.ts";
/** The agent boundary's and the data scope's capture probes, each run by hand through its run.sh. */
const AGENT_PROBE = "tests/fixtures/milvus/agent-boundary-probe.ts";
const SCOPE_PROBE = "tests/fixtures/milvus/mcp-scope-probe.ts";
/** Holds the hand-written PlaceholderGroup encoder to protobufjs's bytes. */
const PLACEHOLDER_TEST = "tests/unit/placeholder-group.test.ts";
const THIS_FILE = "tests/unit/seam-guard.test.ts";
const SOURCE_FILE = /\.(c|m)?(t|j)sx?$/;

const GRPC_IMPORTERS = [
  HARNESS,
  AGENT_PROBE,
  SCOPE_PROBE,
  ADAPTER_TEST,
  TLS_TEST,
  EGRESS_TEST,
  HANDSHAKE_CASES,
  NODE_RUNTIME_TEST,
];
const PROTO_LOADER_IMPORTERS = [
  ADAPTER,
  DESCRIPTOR,
  GENERATOR,
  HARNESS,
  AGENT_PROBE,
  SCOPE_PROBE,
  ADAPTER_TEST,
  HANDSHAKE_CASES,
  DESCRIPTOR_TEST,
];
/** The SDK's gRPC entry imports grpc-js, so a module that imports it is on the driver's side. */
const SDK_GRPC_IMPORTERS = [ADAPTER, CONNECTION];
const PROTOBUFJS_IMPORTERS = [GENERATOR, HARNESS, AGENT_PROBE, SCOPE_PROBE, PLACEHOLDER_TEST];
const DESCRIPTOR_IMPORTERS = [ADAPTER];
const DESCRIPTOR_READERS = [GENERATOR, BUILD_STEPS, NOTICES, BUILD_TEST, DESCRIPTOR_TEST, WIRE_FIELDS_TEST, THIS_FILE];
const GENERATOR_IMPORTERS = [HARNESS, AGENT_PROBE, SCOPE_PROBE, DESCRIPTOR_TEST];
/** The modules that may value-import the driver's side: the wire, the one module the record imports it by. */
const DRIVER_SIDE = [ADAPTER, CONNECTION];
const DRIVER_SIDE_IMPORTERS = [WIRE];
/** The modules that reach the wire, each by one literal `import("./wire")`: the record alone. */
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
  moduleNames(file.sf).some((specifier) => specifier.endsWith("generate-milvus-descriptor.mjs"));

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

/** The modules with no logger and no console output (E19): every module of the package's src/ but the descriptor. */
function loggerFindings(files: readonly RepositoryFile[]): string[] {
  const out: string[] = [];
  for (const file of files.filter((candidate) => candidate.path.startsWith("src/") && candidate.path !== DESCRIPTOR)) {
    if (moduleNames(file.sf).some((specifier) => /logger/.test(specifier))) out.push(`${file.path} imports a logger`);
    let consoled = false;
    const visit = (node: ts.Node) => {
      if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "console")
        consoled = true;
      ts.forEachChild(node, visit);
    };
    visit(file.sf);
    if (consoled) out.push(`${file.path} writes to the console`);
  }
  return out;
}

const REAL = heldFiles();
const replaced = (path: string, text: string) => [
  ...REAL.filter((file) => file.path !== path),
  { path, sf: parse(path, text) },
];

describe("the import lists hold, among the package's files (E15)", () => {
  test.each(RULES.map((rule) => [rule.name, rule] as const))("%s: the real sources pass", (_name, rule) => {
    expect(findings(rule, REAL)).toEqual([]);
  });

  test.each([
    ["@grpc/grpc-js importers", "src/stray.ts", 'import { Client } from "@grpc/grpc-js";\n'],
    ["@grpc/grpc-js importers", "src/stray.ts", 'const grpc = require("@grpc/grpc-js/build/src/index.js");\n'],
    ["@grpc/proto-loader importers", "tests/unit/stray.test.ts", 'import { fromJSON } from "@grpc/proto-loader";\n'],
    ["SDK gRPC entry importers", "src/routes.ts", 'import { grpcTarget } from "@libredb/provider-sdk/grpc";\n'],
    ["protobufjs importers", "tests/unit/stray.test.ts", 'import protobuf from "protobufjs";\n'],
    ["descriptor importers", "src/stray.ts", 'import { MILVUS_DESCRIPTOR } from "./proto/descriptor";\n'],
    ["descriptor readers", "tests/unit/stray.test.ts", 'const text = readFileSync("src/proto/descriptor.ts");\n'],
    [
      "generator importers",
      "tests/unit/stray.test.ts",
      'import { loadMilvusDescriptor } from "../../scripts/generate-milvus-descriptor.mjs";\n',
    ],
  ] as const)("%s: a planted %s fails by name", (name, path, text) => {
    const rule = RULES.find((candidate) => candidate.name === name) as Rule;
    expect(findings(rule, replaced(path, text))).toEqual([`${name}: ${path} is not named`]);
  });

  test("a named file that stops importing fails by name", () => {
    const rule = RULES[0] as Rule;
    expect(findings(rule, replaced(TLS_TEST, "export {};\n"))).toEqual([
      `@grpc/grpc-js importers: ${TLS_TEST} is named and no longer qualifies`,
    ]);
  });

  test("every import form is read: from, a side-effect import, import() and require()", () => {
    const rule = RULES[0] as Rule;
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
    // The wire is the only module that value-imports the driver's side; a type import is no import at run time.
    expect(
      wireFindings(replaced("src/routes.ts", 'import { createGrpcMilvusClient } from "./grpc-client";\n')),
    ).toEqual([`src/routes.ts value-imports ${ADAPTER}, which only ${WIRE} may`]);
    expect(
      wireFindings(replaced("src/routes.ts", 'export { buildMilvusConnectionOptions } from "./connection-options";\n')),
    ).toEqual([`src/routes.ts value-imports ${CONNECTION}, which only ${WIRE} may`]);
    expect(wireFindings(replaced("src/routes.ts", 'import type { MilvusRpc } from "./grpc-client";\n'))).toEqual([]);
    expect(
      wireFindings(replaced("src/routes.ts", 'import { type MilvusConnectionOptions } from "./connection-options";\n')),
    ).toEqual([]);
    // The wire in any form but a literal import() is a static import, which would put the driver in the entry; the
    // record that imports it so no longer reaches it by the one door.
    expect(wireFindings(replaced("src/provider.ts", 'import * as wire from "./wire";\n'))).toEqual([
      `src/provider.ts imports ${WIRE} statically`,
      `src/provider.ts is the record and does not reach ${WIRE}`,
    ]);
    expect(wireFindings(replaced("src/provider.ts", 'export { createGrpcMilvusClient } from "./wire";\n'))).toEqual([
      `src/provider.ts imports ${WIRE} statically`,
      `src/provider.ts is the record and does not reach ${WIRE}`,
    ]);
    // A literal import() from a module the list does not name, and a computed one, which the guard cannot read.
    expect(wireFindings(replaced("src/routes.ts", 'export const open = () => import("./wire");\n'))).toEqual([
      `src/routes.ts reaches ${WIRE} and is not the record`,
    ]);
    expect(
      wireFindings(replaced("src/routes.ts", 'const name = "./wire";\nexport const open = () => import(name);\n')),
    ).toEqual(["src/routes.ts names a module that is not a literal"]);
  });
});

/**
 * Who may name each narrow client method: the seam that declares it, the adapter that implements it, and its one
 * consumer. Load and Release are maintenance.ts's alone, the bulk describe is objects.ts's alone, GetMetrics is
 * read by the Load preview alone, and the user list, a user's roles and a role's grants are the agent read-only
 * proof's alone, so no other module can send any of them.
 */
const METHOD_HOLDERS: Readonly<Record<string, readonly string[]>> = {
  loadCollection: ["src/client.ts", ADAPTER, "src/maintenance.ts"],
  releaseCollection: ["src/client.ts", ADAPTER, "src/maintenance.ts"],
  batchDescribeCollection: ["src/client.ts", ADAPTER, "src/objects.ts"],
  getMetricsSystemInfo: ["src/client.ts", ADAPTER, "src/maintenance.ts"],
  listCredUsers: ["src/client.ts", ADAPTER, "src/read-only-proof.ts"],
  selectUser: ["src/client.ts", ADAPTER, "src/read-only-proof.ts"],
  selectGrant: ["src/client.ts", ADAPTER, "src/read-only-proof.ts"],
};

/** Whether a file names `method` as an identifier or as a string, which is how a `Pick<MilvusClient, "x">` names it. */
function namesMethod(file: RepositoryFile, method: string): boolean {
  let found = false;
  const visit = (node: ts.Node) => {
    if (
      (ts.isIdentifier(node) || ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) &&
      node.text === method
    ) {
      found = true;
    }
    ts.forEachChild(node, visit);
  };
  visit(file.sf);
  return found;
}

/** The holders' findings among the package's modules (src/, but the vendored protos and the generated descriptor). */
function holderFindings(files: readonly RepositoryFile[]): string[] {
  const modules = files.filter((file) => file.path.startsWith("src/") && !file.path.startsWith("src/proto/"));
  return Object.entries(METHOD_HOLDERS).flatMap(([method, holders]) => {
    const naming = modules.filter((file) => namesMethod(file, method)).map((file) => file.path);
    const strangers = naming
      .filter((path) => !holders.includes(path))
      .map((path) => `${method}: ${path} names it and is not one of its holders`);
    const silent = holders
      .filter((path) => !naming.includes(path))
      .map((path) => `${method}: ${path} is a holder and does not name it`);
    return strangers.concat(silent);
  });
}

describe("only the modules that own them hold the narrow client methods", () => {
  test("the real sources pass", () => {
    expect(holderFindings(REAL)).toEqual([]);
  });

  test("a planted call fails by name", () => {
    const planted = "export const run = (client: { loadCollection(): void }) => client.loadCollection();\n";
    expect(holderFindings(replaced("src/monitoring-reads.ts", planted))).toEqual([
      "loadCollection: src/monitoring-reads.ts names it and is not one of its holders",
    ]);
  });

  test("a planted slice fails by name, and a holder that stops naming its method fails too", () => {
    const slice = 'export type Wide = Pick<{ batchDescribeCollection(): void }, "batchDescribeCollection">;\n';
    expect(holderFindings(replaced("src/source.ts", slice))).toEqual([
      "batchDescribeCollection: src/source.ts names it and is not one of its holders",
    ]);
    expect(holderFindings(replaced("src/objects.ts", "export {};\n"))).toEqual([
      "batchDescribeCollection: src/objects.ts is a holder and does not name it",
    ]);
  });
});

describe("E19: no logger and no console in the package's modules", () => {
  test("the real sources pass", () => {
    expect(loggerFindings(REAL)).toEqual([]);
    for (const path of [ADAPTER, CONNECTION, WIRE, "src/client.ts", "src/error-table.ts", "src/write-policy.ts"]) {
      expect(REAL.some((file) => file.path === path)).toBe(true);
    }
  });

  test("a planted logger import and a planted console call fail by name", () => {
    expect(loggerFindings(replaced(ADAPTER, 'import { logger } from "@/lib/logger";\n'))).toEqual([
      `${ADAPTER} imports a logger`,
    ]);
    expect(loggerFindings(replaced("src/error-table.ts", "console.debug('x');\n"))).toEqual([
      "src/error-table.ts writes to the console",
    ]);
  });
});

describe("E3 and E15: the method set", () => {
  const toRpc = (method: string) =>
    method === "getMetricsSystemInfo" ? "GetMetrics" : method[0].toUpperCase() + method.slice(1);

  test("the client's methods, without close(), are the stub's RPCs one to one, in order", () => {
    expect(MILVUS_CLIENT_METHODS.filter((method) => method !== "close").map(toRpc)).toEqual([
      ...MILVUS_ALLOWLISTED_RPCS,
    ]);
  });

  test("grpc-client.ts names no MilvusService RPC off the allowlist, Connect among them", () => {
    const proto = readFileSync(join(PACKAGE, "src", "proto", "milvus.proto"), "utf8");
    const service = proto.slice(
      proto.indexOf("service MilvusService {"),
      proto.indexOf("service ClientTelemetryService {"),
    );
    const rpcs = [...service.matchAll(/^\s*rpc (\w+)\(/gm)].map((match) => match[1] as string);
    expect(rpcs).toContain("Connect");
    const allowed: readonly string[] = MILVUS_ALLOWLISTED_RPCS;
    const adapter = REAL.find((file) => file.path === ADAPTER) as RepositoryFile;
    const strings: string[] = [];
    const visit = (node: ts.Node) => {
      if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) strings.push(node.text);
      ts.forEachChild(node, visit);
    };
    visit(adapter.sf);
    expect(strings.filter((text) => rpcs.includes(text) && !allowed.includes(text))).toEqual([]);
    const telemetry = ["ClientHeartbeat", "GetClientTelemetry", "PushClientCommand", "DeleteClientCommand", "Connect"];
    expect(strings.filter((text) => telemetry.includes(text))).toEqual([]);
  });
});
