/**
 * The etcd package's seam guard (spec E11, 3.1, 3.2), on the legacy etcd guard's rules, over every source file of the
 * package: its modules, its build and notices, its generator, its tests and its helpers.
 *
 * The package reaches etcd through one narrow seam, and this file keeps the seam where it is. It parses the package's
 * source files from disk and fails when an ordinary edit crosses a line spec E11 draws:
 *
 * - who imports @grpc/grpc-js, the SDK's gRPC entry, the generated descriptor and @grpc/proto-loader, who names the
 *   descriptor's file to read it, and who imports the descriptor's generator, each list held exactly, so a named file
 *   that stops importing, or is gone, fails too;
 * - the lazy boundary (the boot budget rule, build-steps.mjs): no module but src/wire.ts value-imports src/grpc-client.ts
 *   or src/connection-options.ts (each of the two may import the other), no module imports src/wire.ts statically, and
 *   only the modules `WIRE_IMPORTERS` names reach it, each by one literal `import("./wire")`;
 * - what each module of spec 3.1's pure set imports: other members, and types, and only types, from client.ts and the
 *   SDK's calls entry;
 * - that every module name in src/ is a plain string, and that no module there calls require;
 * - that the adapter builds an AlarmRequest only as GET or DEACTIVATE, and names no RPC off the allowlist;
 * - that the 42 RPCs of rpc.proto are each classified as read, write or forbidden, equal to the vendored descriptor's
 *   services, that the allowlist is exactly the read and write classes, and that the seam's methods send only those;
 * - that every write the adapter can send is one E6 knows and one surface gates: an editor command classified by
 *   guard.ts with its Gate of spec 5.1.3, or a maintenance operation whose words the editor's table and its parser
 *   refuse by name, pointing at the card of spec 7.2 by that card's label (E7), whose card the manifest declares under
 *   that label, global, never per entity and typed-confirmed, and which E6 refuses when read-only;
 * - that src/ holds exactly spec 3.1's module table, as the package has it.
 *
 * Each rule is proven both ways: the real sources pass it, and a violation planted in place of a file, or beside the
 * files, fails it by name. The guard is syntactic: a module name built at run time or a require reached under another
 * name is stated, not chased; a module name that is not a plain string is itself a finding in src/. E15, the live
 * harness's snapshot of the key space before and after every run, is the behavioural check.
 */
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import ts from "typescript";
import { composeMaintenance } from "@libredb/provider-sdk/compose";
import type { Facets } from "@libredb/provider-sdk/manifest";
import manifest from "../../libredb-provider.json" with { type: "json" };
import { ETCD_CLIENT_METHODS } from "../../src/client";
import { ETCD_REFUSED_COMMANDS, parseEtcdCommand } from "../../src/commands";
import { assessCommand, type CommandAssessment } from "../../src/guard";
import { refuseBeforeSend, refuseReadOnly } from "../../src/write-policy";

const PACKAGE = join(import.meta.dir, "..", "..");
const ADAPTER = "src/grpc-client.ts";
const CONNECTION = "src/connection-options.ts";
const WIRE = "src/wire.ts";
const DESCRIPTOR = "src/proto/descriptor.ts";
const GENERATOR = "scripts/generate-etcd-descriptor.mjs";
const ADAPTER_TEST = "tests/unit/grpc-client.test.ts";
const TLS_TEST = "tests/unit/tls-handshake.test.ts";
const DESCRIPTOR_TEST = "tests/unit/descriptor.test.ts";
const WIRE_FIELDS_TEST = "tests/unit/wire-fields.test.ts";
/** Dials a local server through the call's egress service stand-ins. */
const EGRESS_TEST = "tests/unit/egress.test.ts";
/** Serves the built bundle's first open from a local gRPC server, its definition the adapter's `etcdDefinition()`. */
const NODE_RUNTIME_TEST = "tests/integration/node-runtime.test.ts";
/** Reads the bundle's chunks for the driver and the descriptor by their file names. */
const BUILD_STEPS = "build-steps.mjs";
/** Names the descriptor's file as the metafile input whose notice is etcd's API's, not LibreDB's. */
const NOTICES = "notices.mjs";
/** Plants and removes the descriptor's input in the build checks' metafiles. */
const BUILD_TEST = "tests/unit/build.test.ts";
const THIS_FILE = "tests/unit/seam-guard.test.ts";
/** The capture harness, run by hand: grpc-js and the loader over the definition the generator builds, never the descriptor. */
const HARNESS = "tests/live/etcd-evidence.ts";
/** The agent boundary's recording probe, run by hand through its kit: grpc-js and the loader over the descriptor. */
const AGENT_HARNESS = "tests/live/etcd-agent-boundary.ts";
const SOURCE_FILE = /\.(c|m)?(t|j)sx?$/;

const GRPC_JS = "@grpc/grpc-js";
const PROTO_LOADER = "@grpc/proto-loader";
const SDK_GRPC = "@libredb/provider-sdk/grpc";

// -- reading files ------------------------------------------------------------------------------------------------

/** A parsed source file of the package, by its path relative to the package with `/` on every platform. */
interface PackageFile {
  readonly path: string;
  readonly sf: ts.SourceFile;
}

function parse(path: string, text: string): ts.SourceFile {
  return ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
}

/** Every source file of the package, but its installed dependencies and its build's output. */
function packageFiles(root: string): PackageFile[] {
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && SOURCE_FILE.test(entry.name))
    .map((entry) => relative(root, join(entry.parentPath, entry.name)).split(sep).join("/"))
    .filter((path) => !path.startsWith("node_modules/") && !path.startsWith("dist/"))
    .sort()
    .map((path) => ({ path, sf: parse(path, readFileSync(join(root, path), "utf8")) }));
}

const REAL = packageFiles(PACKAGE);
const read = (path: string) => readFileSync(join(PACKAGE, path), "utf8");

/** The package's files with `path` holding `text` in place of its own, or beside them. */
const replaced = (path: string, text: string, files: readonly PackageFile[] = REAL): PackageFile[] => [
  ...files.filter((file) => file.path !== path),
  { path, sf: parse(path, text) },
];

/** The package's files without `path`. */
const without = (path: string): PackageFile[] => REAL.filter((file) => file.path !== path);

/** The package's file paths, which a module name is resolved against. */
const PACKAGE_PATHS: ReadonlySet<string> = new Set(REAL.map((file) => file.path));

/** The TypeScript sources a module name written with a JavaScript extension names, as TypeScript resolves it. */
const TYPESCRIPT_FORMS: Readonly<Record<string, readonly string[]>> = {
  ".js": [".ts", ".tsx"],
  ".jsx": [".tsx"],
  ".mjs": [".mts"],
  ".cjs": [".cts"],
};

/**
 * The package file a relative module name written in `from` names, by its path relative to the package, read as
 * TypeScript reads it: a name with no source extension names its `.ts`, `.tsx` or `index.ts` file, and a name with a
 * JavaScript extension names that file as written or its TypeScript source (`./wire.js` is src/wire.ts). The first of
 * those forms that is a file of the package, else the first form; undefined for a package name.
 */
function resolvedModule(from: string, specifier: string): string | undefined {
  if (!specifier.startsWith(".")) return undefined;
  const base = join(from, "..", specifier).split(sep).join("/");
  const extension = /\.[^./]+$/.exec(base)?.[0] ?? "";
  const forms = SOURCE_FILE.test(base)
    ? [base, ...(TYPESCRIPT_FORMS[extension] ?? []).map((form) => `${base.slice(0, -extension.length)}${form}`)]
    : [`${base}.ts`, `${base}.tsx`, `${base}/index.ts`];
  return forms.find((form) => PACKAGE_PATHS.has(form)) ?? forms[0];
}

// -- module references ----------------------------------------------------------------------------------------------

/** A module a file loads, and how. */
interface ModuleReference {
  readonly node: ts.Node;
  /** The module name, or undefined when it is not written as a plain string. */
  readonly specifier: string | undefined;
  readonly form: "declaration" | "import()" | "require()";
  /** True when it loads nothing at run time: `import type`, every name marked `type`, or an import type. */
  readonly typeOnly: boolean;
}

/** The name a node writes, when it is a plain string: a string literal or a template with no substitution. */
function plainString(node: ts.Node | undefined): string | undefined {
  return node !== undefined && ts.isStringLiteralLike(node) ? node.text : undefined;
}

/** A call of require or of what createRequire answers, the two forms a CommonJS load takes in these files. */
function isRequireCall(call: ts.CallExpression): boolean {
  const callee = call.expression;
  if (ts.isIdentifier(callee)) return callee.text === "require";
  if (ts.isPropertyAccessExpression(callee)) return callee.name.text === "require";
  return (
    ts.isCallExpression(callee) && ts.isIdentifier(callee.expression) && callee.expression.text === "createRequire"
  );
}

/** Every module a file loads: an import, a re-export, an import-equals, an import type, import() and require(). */
function moduleReferences(sf: ts.SourceFile): ModuleReference[] {
  const references: ModuleReference[] = [];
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
      references.push({ node, specifier: plainString(node.moduleSpecifier), form: "declaration", typeOnly });
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier !== undefined) {
      const clause = node.exportClause;
      const typeOnly =
        node.isTypeOnly ||
        (clause !== undefined &&
          ts.isNamedExports(clause) &&
          clause.elements.length > 0 &&
          clause.elements.every((element) => element.isTypeOnly));
      references.push({ node, specifier: plainString(node.moduleSpecifier), form: "declaration", typeOnly });
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      references.push({
        node,
        specifier: plainString(node.moduleReference.expression),
        form: "declaration",
        typeOnly: node.isTypeOnly,
      });
    } else if (ts.isImportTypeNode(node)) {
      const argument = node.argument;
      const specifier = ts.isLiteralTypeNode(argument) ? plainString(argument.literal) : undefined;
      references.push({ node, specifier, form: "declaration", typeOnly: true });
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      references.push({ node, specifier: plainString(node.arguments[0]), form: "import()", typeOnly: false });
    } else if (ts.isCallExpression(node) && isRequireCall(node)) {
      references.push({ node, specifier: plainString(node.arguments[0]), form: "require()", typeOnly: false });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return references;
}

/** The nodes that write a module name, which are imports, not reads of a file's text. */
function moduleNameNodes(sf: ts.SourceFile): Set<ts.Node> {
  const names = new Set<ts.Node>();
  for (const { node } of moduleReferences(sf)) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier !== undefined) names.add(node.moduleSpecifier);
    } else if (ts.isCallExpression(node) && node.arguments[0] !== undefined) {
      names.add(node.arguments[0]);
    }
  }
  return names;
}

/** A name, a string or a template chunk a file writes, with its 1-based line. */
interface Spelling {
  readonly node: ts.Node;
  readonly text: string;
  readonly isString: boolean;
  readonly line: number;
}

/** Every identifier, string literal and template chunk of a file. Comments are trivia, so prose is free. */
function spellings(sf: ts.SourceFile): Spelling[] {
  const found: Spelling[] = [];
  const visit = (node: ts.Node) => {
    const isString =
      ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateLiteralToken(node);
    if (isString || ts.isIdentifier(node) || ts.isPrivateIdentifier(node)) {
      const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
      found.push({ node, text: (node as ts.Identifier | ts.StringLiteral).text, isString, line });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

// -- spec E11: who may import the client packages, the descriptor and its generator ----------------------------------

interface ImportRule {
  /** The rule's name, which every finding of it starts with. */
  readonly name: string;
  /** What the named files reach, as a finding words it. */
  readonly what: string;
  readonly verb: "imports" | "names the file of";
  /** Exactly the files that may, and must: a named file that stops is a finding too. */
  readonly named: readonly string[];
  readonly holds: (file: PackageFile) => boolean;
}

/** Whether a module name loads the package `name`: it names it, or a path into its installed directory. */
const loadsPackage = (name: string, specifier: string): boolean =>
  specifier === name || specifier.startsWith(`${name}/`) || specifier.includes(`node_modules/${name}/`);

const importsPackage =
  (name: string) =>
  ({ sf }: PackageFile): boolean =>
    moduleReferences(sf).some(({ specifier }) => specifier !== undefined && loadsPackage(name, specifier));

const importsFile =
  (target: string) =>
  ({ path, sf }: PackageFile): boolean =>
    moduleReferences(sf).some(({ specifier }) => specifier !== undefined && resolvedModule(path, specifier) === target);

/** A module of src/ that names the SDK's gRPC entry, which imports grpc-js: it is on the driver's side. */
const moduleImportsSdkGrpc = (file: PackageFile): boolean =>
  file.path.startsWith("src/") &&
  moduleReferences(file.sf).some(({ specifier }) => specifier !== undefined && loadsPackage(SDK_GRPC, specifier));

const DESCRIPTOR_FILE_NAME = /(?:^|[/\\])descriptor\.ts$/;

/** A string, other than a module name, whose last path segment is the descriptor's file name. */
function namesDescriptorFile({ sf }: PackageFile): boolean {
  const matches: ts.Node[] = [];
  const visit = (node: ts.Node) => {
    if (
      (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateLiteralToken(node)) &&
      DESCRIPTOR_FILE_NAME.test(node.text)
    ) {
      matches.push(node);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  if (matches.length === 0) return false;
  const moduleNames = moduleNameNodes(sf);
  return matches.some((node) => !moduleNames.has(node));
}

/** Spec E11 and the plan's Global Constraints, list by list. */
const IMPORT_RULES: readonly ImportRule[] = [
  {
    name: "@grpc/grpc-js importers",
    what: GRPC_JS,
    verb: "imports",
    named: [ADAPTER_TEST, TLS_TEST, EGRESS_TEST, NODE_RUNTIME_TEST, HARNESS, AGENT_HARNESS],
    holds: importsPackage(GRPC_JS),
  },
  {
    name: "SDK gRPC entry importers among the modules",
    what: SDK_GRPC,
    verb: "imports",
    named: [ADAPTER, CONNECTION],
    holds: moduleImportsSdkGrpc,
  },
  {
    name: "descriptor importers",
    what: DESCRIPTOR,
    verb: "imports",
    named: [ADAPTER, ADAPTER_TEST, TLS_TEST, AGENT_HARNESS],
    holds: importsFile(DESCRIPTOR),
  },
  {
    name: "descriptor readers",
    what: "the descriptor",
    verb: "names the file of",
    named: [BUILD_STEPS, NOTICES, GENERATOR, BUILD_TEST, DESCRIPTOR_TEST, WIRE_FIELDS_TEST, THIS_FILE],
    holds: namesDescriptorFile,
  },
  {
    name: "@grpc/proto-loader importers",
    what: PROTO_LOADER,
    verb: "imports",
    // The adapter and the tests allowed @grpc/grpc-js, the descriptor's own type-only import, the generator and its
    // test, and the two harnesses run by hand.
    named: [ADAPTER, ADAPTER_TEST, TLS_TEST, DESCRIPTOR, GENERATOR, DESCRIPTOR_TEST, HARNESS, AGENT_HARNESS],
    holds: importsPackage(PROTO_LOADER),
  },
  {
    name: "generator importers",
    what: GENERATOR,
    verb: "imports",
    named: [DESCRIPTOR_TEST, HARNESS],
    holds: importsFile(GENERATOR),
  },
];

/** The rule's findings over `files`: every file it does not name, then every named file it misses. */
function importRuleFindings(rule: ImportRule, files: readonly PackageFile[]): string[] {
  const found = new Set(files.filter(rule.holds).map((file) => file.path));
  const listed = new Set(files.map((file) => file.path));
  return [
    ...[...found]
      .filter((path) => !rule.named.includes(path))
      .map((path) => `${rule.name}: ${path} ${rule.verb} ${rule.what}, and spec E11 does not name it`),
    ...rule.named
      .filter((path) => !found.has(path))
      .map((path) =>
        listed.has(path)
          ? `${rule.name}: ${path} is named, and no longer ${rule.verb} ${rule.what}`
          : `${rule.name}: ${path} is named, and is not in the package`,
      ),
  ];
}

const ruleNamed = (name: string): ImportRule => {
  const rule = IMPORT_RULES.find((candidate) => candidate.name === name);
  if (rule === undefined) throw new Error(`No import rule is named ${name}`);
  return rule;
};

// -- the lazy boundary: one door to the driver's side ---------------------------------------------------------------

/** The driver's side, and the modules that may value-import it: the wire, and the driver's side itself. */
const DRIVER_SIDE: readonly string[] = [ADAPTER, CONNECTION];
const DRIVER_SIDE_IMPORTERS: readonly string[] = [WIRE, ...DRIVER_SIDE];
/** The modules that reach the wire, each by one literal `import("./wire")`: the record, at its first open. */
const WIRE_IMPORTERS: readonly string[] = ["src/provider.ts"];

/**
 * The door's findings among the package's modules (src/): a value import of the driver's side by a module that is
 * neither the wire nor on that side; a reference to the wire in any form but a literal `import()`; a literal `import()`
 * of the wire by a module `WIRE_IMPORTERS` does not name, and a named one that no longer reaches it.
 */
function wireFindings(files: readonly PackageFile[]): string[] {
  const out: string[] = [];
  const reaching = new Set<string>();
  for (const file of files.filter((candidate) => candidate.path.startsWith("src/"))) {
    for (const reference of moduleReferences(file.sf)) {
      const target = reference.specifier === undefined ? undefined : resolvedModule(file.path, reference.specifier);
      if (target === undefined) continue;
      if (DRIVER_SIDE.includes(target) && !reference.typeOnly && !DRIVER_SIDE_IMPORTERS.includes(file.path)) {
        out.push(`${file.path} value-imports ${target}, which only ${WIRE} may`);
      }
      if (target === WIRE && !reference.typeOnly) {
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

// -- spec 3.1: the pure set ----------------------------------------------------------------------------------------

const PURE_SET = [
  "lexer.ts",
  "commands.ts",
  "keys.ts",
  "permissions.ts",
  "guard.ts",
  "write-policy.ts",
  "values.ts",
  "results.ts",
  "monitoring.ts",
] as const;
/** The seam's types, which a pure module takes types, and only types, from: the client's, and the SDK's calls. */
const TYPE_SOURCES: ReadonlySet<string> = new Set(["src/client.ts", "@libredb/provider-sdk/calls"]);

/** What one pure member's text imports that spec 3.1 does not allow it, as findings. */
function pureSetFindings(member: string, text: string): string[] {
  const from = `src/${member}`;
  const members = new Set(PURE_SET.map((name) => `src/${name}`));
  const findings: string[] = [];
  for (const { specifier, typeOnly } of moduleReferences(parse(member, text))) {
    if (specifier === undefined) {
      findings.push(`pure set: ${member} imports a module whose name is not a plain string`);
      continue;
    }
    const target = resolvedModule(from, specifier) ?? specifier;
    if (TYPE_SOURCES.has(target)) {
      if (!typeOnly) {
        findings.push(
          `pure set: ${member} imports a value from ${specifier}; a pure module takes types, and only types, from it`,
        );
      }
    } else if (!members.has(target)) {
      findings.push(`pure set: ${member} imports ${specifier}, which spec 3.1 does not allow a pure module`);
    }
  }
  return findings;
}

// -- src/: plain module names, no require ------------------------------------------------------------------------------

function moduleNameFindings(file: string, text: string): string[] {
  const sf = parse(file, text);
  const findings: string[] = [];
  for (const { node, specifier } of moduleReferences(sf)) {
    if (specifier !== undefined) continue;
    const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
    findings.push(`module names: ${file}:${line} loads a module whose name is not a plain string`);
  }
  for (const { node, text: name, isString, line } of spellings(sf)) {
    if (!isString && (name === "require" || name === "createRequire") && !declaresMember(node)) {
      findings.push(`module names: ${file}:${line} names ${name}, which loads a module past the plain-string rule`);
    }
  }
  return findings;
}

/** Whether a name is the key a member is declared under, as the SSL mode `require` is a key of a table, not a load. */
function declaresMember(node: ts.Node): boolean {
  const { parent } = node;
  return (
    (ts.isPropertyAssignment(parent) ||
      ts.isPropertySignature(parent) ||
      ts.isPropertyDeclaration(parent) ||
      ts.isMethodDeclaration(parent) ||
      ts.isMethodSignature(parent) ||
      ts.isEnumMember(parent) ||
      ts.isGetAccessorDeclaration(parent) ||
      ts.isSetAccessorDeclaration(parent)) &&
    parent.name === node
  );
}

// -- spec E11: the adapter's alarm actions and RPC names --------------------------------------------------------------

/** The Alarm method's actions the adapter may send: a GET, and a DEACTIVATE of the pair a GET answered (spec 7.2). */
const ALARM_ACTIONS: ReadonlySet<string> = new Set(["GET", "DEACTIVATE"]);

function alarmActionFindings(text: string): string[] {
  const sf = parse("grpc-client.ts", text);
  const findings: string[] = [];
  const lineOf = (node: ts.Node) => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
  for (const { text: name, line } of spellings(sf)) {
    if (name === "ACTIVATE") {
      findings.push(`alarm actions: grpc-client.ts:${line} names ACTIVATE, which raises an alarm (spec E11)`);
    }
  }
  const check = (node: ts.Node, value: ts.Node | undefined) => {
    const written = value === undefined ? undefined : plainString(value);
    if (written === undefined || !ALARM_ACTIONS.has(written)) {
      const shown = value === undefined ? "a shorthand" : value.getText(sf);
      findings.push(
        `alarm actions: grpc-client.ts:${lineOf(node)} sets action to ${shown}, which is neither GET nor DEACTIVATE (spec E11)`,
      );
    }
  };
  /** A property's name when it is written plainly: `action`, `"action"` or `["action"]`. */
  const propertyName = (name: ts.PropertyName) =>
    ts.isIdentifier(name)
      ? name.text
      : ts.isComputedPropertyName(name)
        ? plainString(name.expression)
        : plainString(name);
  const visit = (node: ts.Node) => {
    if (ts.isPropertyAssignment(node) && propertyName(node.name) === "action") check(node, node.initializer);
    if (ts.isShorthandPropertyAssignment(node) && node.name.text === "action") check(node, undefined);
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ((ts.isPropertyAccessExpression(node.left) && node.left.name.text === "action") ||
        (ts.isElementAccessExpression(node.left) && plainString(node.left.argumentExpression) === "action"))
    ) {
      check(node, node.right);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return findings;
}

type RpcClass = "read" | "write" | "forbidden";

/**
 * The 42 RPCs of rpc.proto at etcd v3.7.2, each classified (spec E11). The read and write classes are the allowlist;
 * Maintenance/Alarm is a write because one of its actions deactivates an alarm, and the adapter sends it only as GET or
 * DEACTIVATE. KV/Put is forbidden as a direct call: a top-level single-key put is E8's guarded Txn, a value edit is a
 * Txn, and a put in a txn body is a request inside the Txn. RangeStream stays out (spec 3.2).
 */
const RPC_CLASSES: Readonly<Record<string, RpcClass>> = {
  "KV/Range": "read",
  "KV/RangeStream": "forbidden",
  "KV/Put": "forbidden",
  "KV/DeleteRange": "write",
  "KV/Txn": "write",
  "KV/Compact": "write",
  "Watch/Watch": "read",
  "Lease/LeaseGrant": "write",
  "Lease/LeaseRevoke": "write",
  "Lease/LeaseKeepAlive": "write",
  "Lease/LeaseTimeToLive": "read",
  "Lease/LeaseLeases": "read",
  "Cluster/MemberAdd": "forbidden",
  "Cluster/MemberRemove": "forbidden",
  "Cluster/MemberUpdate": "forbidden",
  "Cluster/MemberList": "read",
  "Cluster/MemberPromote": "forbidden",
  "Maintenance/Alarm": "write",
  "Maintenance/Status": "read",
  "Maintenance/Defragment": "write",
  "Maintenance/Hash": "forbidden",
  "Maintenance/HashKV": "forbidden",
  "Maintenance/Snapshot": "forbidden",
  "Maintenance/MoveLeader": "forbidden",
  "Maintenance/Downgrade": "forbidden",
  "Auth/AuthEnable": "forbidden",
  "Auth/AuthDisable": "forbidden",
  "Auth/AuthStatus": "read",
  "Auth/Authenticate": "read",
  "Auth/UserAdd": "forbidden",
  "Auth/UserGet": "read",
  "Auth/UserList": "read",
  "Auth/UserDelete": "forbidden",
  "Auth/UserChangePassword": "forbidden",
  "Auth/UserGrantRole": "forbidden",
  "Auth/UserRevokeRole": "forbidden",
  "Auth/RoleAdd": "forbidden",
  "Auth/RoleGet": "read",
  "Auth/RoleList": "read",
  "Auth/RoleDelete": "forbidden",
  "Auth/RoleGrantPermission": "forbidden",
  "Auth/RoleRevokePermission": "forbidden",
};

const rpcsOf = (rpcClass: RpcClass, classes = RPC_CLASSES) =>
  Object.keys(classes).filter((rpc) => classes[rpc] === rpcClass);

/**
 * The two services spec E11 forbids whole, with their methods at etcd v3.7.2: v3lockpb's Lock and v3electionpb's
 * Election, which rpc.proto does not reach and no vendored proto declares, so no descriptor can name them either.
 */
const FORBIDDEN_SERVICES: Readonly<Record<string, readonly string[]>> = {
  Lock: ["Lock", "Unlock"],
  Election: ["Campaign", "Proclaim", "Leader", "Observe", "Resign"],
};

/**
 * The methods the adapter may not name, as a name or a string: every forbidden RPC's method, and the methods of the
 * Lock and Election services (`FORBIDDEN_SERVICES`). Also refused: grpc-js's two calls for a stream in one direction,
 * the only way to send RangeStream or Snapshot, whose answers stream alone, and its three constructors of a service
 * client, whose methods carry every RPC of a service under a lower-camel-case name as well (`put`, `memberAdd`), which
 * no name check can tell from the adapter's own words.
 */
const FORBIDDEN_NAMES: ReadonlySet<string> = new Set([
  ...rpcsOf("forbidden").map((rpc) => rpc.split("/")[1] as string),
  ...Object.values(FORBIDDEN_SERVICES).flat(),
  "makeServerStreamRequest",
  "makeClientStreamRequest",
  "loadPackageDefinition",
  "makeClientConstructor",
  "makeGenericClientConstructor",
]);
/**
 * Every service an RPC's name may begin with: the services of the classified RPCs, which are every service of the
 * vendored protos, and the two spec E11 forbids whole (`FORBIDDEN_SERVICES`), so "Election/Campaign" is a name as
 * "KV/Put" is. An RPC's name is one of them, a slash and a method.
 */
const RPC_SERVICES: ReadonlySet<string> = new Set([
  ...Object.keys(RPC_CLASSES).map((rpc) => rpc.split("/")[0] as string),
  ...Object.keys(FORBIDDEN_SERVICES),
]);
/** An RPC's name: a service and a method, as "KV/Put", read against the services so text such as "N/A" is no name. */
const isRpcText = (text: string): boolean =>
  /^[A-Z][A-Za-z]*\/[A-Z][A-Za-z]*$/.test(text) && RPC_SERVICES.has(text.split("/")[0] as string);

/**
 * The RPC names of every module of src/ but the generated descriptor, which states all 42 and is read by the
 * classification below: the adapter is the one module with a channel, and a forbidden RPC, method or method path
 * written in any other module is where the next call to one would be sent from.
 */
function rpcNameFindings(files: readonly PackageFile[]): string[] {
  const allowed = new Set([...rpcsOf("read"), ...rpcsOf("write")]);
  const findings: string[] = [];
  for (const file of files.filter(({ path }) => path.startsWith("src/") && path !== DESCRIPTOR)) {
    findings.push(...rpcNameFindingsOf(file, allowed));
  }
  return findings;
}

/** `rpcNameFindings` over one module: each name it writes as an identifier or a string, against spec E11's lists. */
function rpcNameFindingsOf(file: PackageFile, allowed: ReadonlySet<string>): string[] {
  const findings: string[] = [];
  for (const { text: written, isString, line } of spellings(file.sf)) {
    const at = `RPC names: ${file.path.slice("src/".length)}:${line}`;
    if (FORBIDDEN_NAMES.has(written)) findings.push(`${at} names ${written}, which spec E11 forbids`);
    if (!isString) continue;
    if (isRpcText(written) && !allowed.has(written)) {
      findings.push(`${at} names the RPC ${written}, which is not on spec E11's allowlist`);
    }
    if (/v3lockpb|v3electionpb/.test(written)) {
      findings.push(`${at} names the Lock or Election service, which spec E11 forbids`);
    }
    if (written.includes("/etcdserverpb.")) {
      findings.push(`${at} writes a method path by hand, where the adapter takes each from the descriptor`);
    }
  }
  return findings;
}

// -- spec E11: the 42 RPCs, the allowlist and the seam ----------------------------------------------------------------

interface DescriptorNamespace {
  readonly nested?: Readonly<Record<string, DescriptorNamespace>>;
  readonly methods?: Readonly<Record<string, unknown>>;
}

/**
 * Every RPC of the descriptor, read as a file (spec 3.2): an etcdserverpb service's as "<Service>/<Method>", any other
 * package's with the package's name, so an RPC outside etcdserverpb can never match a classified one.
 */
function descriptorRpcs(text: string): string[] {
  const source = parse("descriptor.ts", text);
  let literal: string | undefined;
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    const [declaration] = statement.declarationList.declarations;
    const initializer = declaration?.initializer;
    if (declaration?.name.getText(source) === "ETCD_DESCRIPTOR" && initializer !== undefined) {
      if (!ts.isAsExpression(initializer)) throw new Error("ETCD_DESCRIPTOR is not an asserted literal");
      literal = initializer.expression.getText(source);
    }
  }
  if (literal === undefined) throw new Error("proto/descriptor.ts declares no ETCD_DESCRIPTOR");
  const rpcs: string[] = [];
  const walk = (namespace: DescriptorNamespace, path: readonly string[]) => {
    for (const [name, child] of Object.entries(namespace.nested ?? {})) {
      if (child.methods !== undefined) {
        const service = path.join(".") === "etcdserverpb" ? name : [...path, name].join(".");
        for (const method of Object.keys(child.methods)) rpcs.push(`${service}/${method}`);
      }
      walk(child, [...path, name]);
    }
  };
  walk(JSON.parse(literal) as DescriptorNamespace, []);
  return rpcs.sort();
}

function classificationFindings(rpcs: readonly string[]): string[] {
  const classified = Object.keys(RPC_CLASSES);
  return [
    ...rpcs
      .filter((rpc) => !classified.includes(rpc))
      .map((rpc) => `RPC classification: ${rpc} is in the descriptor and not classified as read, write or forbidden`),
    ...classified
      .filter((rpc) => !rpcs.includes(rpc))
      .map((rpc) => `RPC classification: ${rpc} is classified and not in the descriptor`),
  ];
}

/** An expression without the `as const` and `satisfies` around the literal it writes. */
function unwrapped(node: ts.Expression): ts.Expression {
  return ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isParenthesizedExpression(node)
    ? unwrapped(node.expression)
    : node;
}

/** ETCD_ALLOWLISTED_RPCS and the two RPC unions, as grpc-client.ts writes them. */
function adapterLists(text: string): { readonly allowlist: string[]; readonly unions: string[] } {
  const sf = parse("grpc-client.ts", text);
  let allowlist: string[] | undefined;
  const unions: string[] = [];
  for (const statement of sf.statements) {
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (declaration.name.getText(sf) !== "ETCD_ALLOWLISTED_RPCS" || declaration.initializer === undefined) continue;
        const list = unwrapped(declaration.initializer);
        if (!ts.isArrayLiteralExpression(list)) throw new Error("ETCD_ALLOWLISTED_RPCS is not an array literal");
        allowlist = list.elements.map((element) => {
          const rpc = plainString(element);
          if (rpc === undefined) throw new Error(`ETCD_ALLOWLISTED_RPCS holds ${element.getText(sf)}, not a string`);
          return rpc;
        });
      }
    }
    if (ts.isTypeAliasDeclaration(statement) && ["EtcdUnaryRpc", "EtcdStreamRpc"].includes(statement.name.text)) {
      const members = ts.isUnionTypeNode(statement.type) ? statement.type.types : [statement.type];
      for (const member of members) {
        if (ts.isLiteralTypeNode(member) && ts.isStringLiteral(member.literal)) unions.push(member.literal.text);
      }
    }
  }
  if (allowlist === undefined) throw new Error("grpc-client.ts declares no ETCD_ALLOWLISTED_RPCS");
  return { allowlist, unions };
}

function allowlistFindings(text: string): string[] {
  const { allowlist, unions } = adapterLists(text);
  const allowed = [...rpcsOf("read"), ...rpcsOf("write")];
  return [
    ...allowlist
      .filter((rpc) => !allowed.includes(rpc))
      .map((rpc) =>
        RPC_CLASSES[rpc] === "forbidden"
          ? `allowlist: ${rpc} is on ETCD_ALLOWLISTED_RPCS, and spec E11 forbids it`
          : `allowlist: ${rpc} is on ETCD_ALLOWLISTED_RPCS, and is not one of the 42 RPCs`,
      ),
    ...allowed
      .filter((rpc) => !allowlist.includes(rpc))
      .map((rpc) => `allowlist: ${rpc} is classified ${RPC_CLASSES[rpc]}, and is not on ETCD_ALLOWLISTED_RPCS`),
    ...unions
      .filter((rpc) => !allowlist.includes(rpc))
      .map((rpc) => `allowlist: EtcdUnaryRpc or EtcdStreamRpc names ${rpc}, which ETCD_ALLOWLISTED_RPCS does not`),
    ...allowlist
      .filter((rpc) => !unions.includes(rpc))
      .map(
        (rpc) => `allowlist: ${rpc} is on ETCD_ALLOWLISTED_RPCS, and neither EtcdUnaryRpc nor EtcdStreamRpc names it`,
      ),
  ];
}

/** The RPC each method of the seam sends (spec E11), `close()` none; a method added to the seam fails until listed. */
const SEAM_RPCS: Readonly<Record<string, readonly string[]>> = {
  range: ["KV/Range"],
  deleteRange: ["KV/DeleteRange"],
  txn: ["KV/Txn"],
  watch: ["Watch/Watch"],
  leaseGrant: ["Lease/LeaseGrant"],
  leaseRevoke: ["Lease/LeaseRevoke"],
  leaseKeepAliveOnce: ["Lease/LeaseKeepAlive"],
  leaseTimeToLive: ["Lease/LeaseTimeToLive"],
  leaseLeases: ["Lease/LeaseLeases"],
  memberList: ["Cluster/MemberList"],
  status: ["Maintenance/Status"],
  alarmList: ["Maintenance/Alarm"],
  alarmDisarm: ["Maintenance/Alarm"],
  compact: ["KV/Compact"],
  defragment: ["Maintenance/Defragment"],
  authStatus: ["Auth/AuthStatus"],
  authenticate: ["Auth/Authenticate"],
  userList: ["Auth/UserList"],
  userGet: ["Auth/UserGet"],
  roleList: ["Auth/RoleList"],
  roleGet: ["Auth/RoleGet"],
  close: [],
};

function seamFindings(methods: readonly string[]): string[] {
  const sent = new Set(methods.flatMap((method) => SEAM_RPCS[method] ?? []));
  return [
    ...methods
      .filter((method) => SEAM_RPCS[method] === undefined)
      .map((method) => `seam methods: ${method} is on the seam, and sends no RPC spec E11 allows`),
    ...Object.keys(SEAM_RPCS)
      .filter((method) => !methods.includes(method))
      .map((method) => `seam methods: ${method} is spec E11's, and is not on the seam`),
    ...[...rpcsOf("read"), ...rpcsOf("write")]
      .filter((rpc) => !sent.has(rpc))
      .map((rpc) => `seam methods: ${rpc} is allowed, and no seam method sends it`),
  ];
}

// -- spec E11: every write is one E6 knows and one surface gates -----------------------------------------------------

/** An editor command that sends a write RPC, with the class and Gate spec 5.1.3 gives it. */
interface EditorWrite {
  readonly rpc: string;
  readonly text: string;
  readonly destructive: boolean;
  readonly gate: "none" | "one-click" | "typed";
  /** The typed text of spec 5.5, for a typed gate. */
  readonly typed?: string;
}

const EDITOR_WRITES: readonly EditorWrite[] = [
  { rpc: "KV/DeleteRange", text: "del /app/ --prefix", destructive: true, gate: "typed", typed: "/app/" },
  { rpc: "KV/DeleteRange", text: "del /app/a /app/z", destructive: true, gate: "typed", typed: "/app/a" },
  // A --from-key delete runs to the end of the key space, so this one starts past every protected root of E8.
  { rpc: "KV/DeleteRange", text: "del zz --from-key", destructive: true, gate: "typed", typed: "zz" },
  // A top-level single-key put or del is E8's guarded Txn.
  { rpc: "KV/Txn", text: "put /app/cfg v", destructive: false, gate: "one-click" },
  { rpc: "KV/Txn", text: "del /app/cfg", destructive: false, gate: "one-click" },
  { rpc: "KV/Txn", text: "txn\n\nput /app/cfg v\n\n", destructive: false, gate: "one-click" },
  { rpc: "KV/Txn", text: "txn\n\ndel /app/ --prefix\n\n", destructive: true, gate: "typed", typed: "/app/" },
  { rpc: "Lease/LeaseGrant", text: "lease grant 60", destructive: false, gate: "none" },
  {
    rpc: "Lease/LeaseRevoke",
    text: "lease revoke 694d8147df1dc4c8",
    destructive: true,
    gate: "typed",
    typed: "694d8147df1dc4c8",
  },
  { rpc: "Lease/LeaseKeepAlive", text: "lease keep-alive --once 694d8147df1dc4c8", destructive: false, gate: "none" },
];

/** The parse limits of a caller with no connection, as the confirmation gate parses (C2's EtcdParseLimits). */
const NO_CAPS = {
  maxLimit: Number.POSITIVE_INFINITY,
  txnRangeLimit: Number.POSITIVE_INFINITY,
  maxCommandTimeoutMs: Number.POSITIVE_INFINITY,
  maxWatchWindowMs: Number.POSITIVE_INFINITY,
};

function assessText(text: string): CommandAssessment | string {
  const parsed = parseEtcdCommand(text, NO_CAPS);
  return parsed.ok ? assessCommand(parsed.parsed.command) : parsed.refusal.message;
}

function editorWriteFindings(
  rows: readonly EditorWrite[],
  assess: (text: string) => CommandAssessment | string,
  refuse: typeof refuseBeforeSend,
): string[] {
  const findings: string[] = [];
  for (const row of rows) {
    const named = `editor writes: ${JSON.stringify(row.text)} (${row.rpc})`;
    const assessment = assess(row.text);
    if (typeof assessment === "string") {
      findings.push(`${named} does not parse: ${assessment}`);
      continue;
    }
    const typed = row.typed === undefined ? undefined : { type: "text", text: row.typed };
    const found = {
      class: assessment.class,
      destructive: assessment.destructive,
      gate: assessment.gate,
      typed: assessment.typedConfirmation,
    };
    const expected = { class: "write", destructive: row.destructive, gate: row.gate, typed };
    if (JSON.stringify(found) !== JSON.stringify(expected)) {
      findings.push(
        `${named} is ${JSON.stringify(found)} in guard.ts, and spec 5.1.3 says ${JSON.stringify(expected)}`,
      );
    }
    if (refuse(assessment, { readOnly: "connection" })?.reason !== "read-only") {
      findings.push(`${named} is not refused by E6 on a read-only connection`);
    }
    if (refuse(assessment, {}) !== undefined) findings.push(`${named} is refused on a read-write connection`);
  }
  return findings;
}

/** A maintenance card as the manifest declares it (`facets.maintenanceSpecs`), the members spec 7.2 fixes. */
interface DeclaredCard {
  readonly operation: string;
  readonly label: string;
  readonly global: boolean;
  readonly perEntity: boolean;
  readonly confirmation?: string | null;
}

/** The cards the manifest declares, by operation. */
type DeclaredCards = Readonly<Record<string, DeclaredCard | undefined>>;

/** Composed as Studio reads them, so a placement the manifest leaves out reads false. */
const DECLARED_CARDS: DeclaredCards = Object.fromEntries(
  composeMaintenance(manifest.engines[0].facets as Facets).maintenanceSpecs.map((card) => [card.operation, card]),
);

/**
 * Each maintenance RPC, the card the manifest declares for it, the label spec 7.2 gives that card, and the words the
 * editor refuses for it (spec E7).
 */
interface MaintenanceCard {
  readonly rpc: string;
  /** The operation whose card the manifest declares in `facets.maintenanceSpecs`. */
  readonly operation: string;
  /** The card's label in spec 7.2's table: the label the manifest declares, and the one the editor's refusal names. */
  readonly card: string;
  readonly words: readonly string[];
}

const MAINTENANCE_CARDS: readonly MaintenanceCard[] = [
  { rpc: "KV/Compact", operation: "compact", card: "Compact history", words: ["compaction"] },
  { rpc: "Maintenance/Defragment", operation: "defragment", card: "Defragment", words: ["defrag"] },
  { rpc: "Maintenance/Alarm", operation: "disarm", card: "Disarm alarms", words: ["alarm", "disarm"] },
];

function maintenanceFindings(
  cards: readonly MaintenanceCard[],
  refused: typeof ETCD_REFUSED_COMMANDS,
  refuse: typeof refuseReadOnly,
  parseCommand: typeof parseEtcdCommand,
  declared: DeclaredCards,
): string[] {
  const findings: string[] = [];
  for (const { rpc, operation, card, words } of cards) {
    const named = `maintenance cards: ${words.join(" ")} (${rpc})`;
    const entry = refused.find((candidate) => candidate.words.join(" ") === words.join(" "));
    if (entry === undefined) {
      findings.push(`${named} is not refused by name in the editor (spec E7)`);
    } else if (entry.code !== "maintenance-command" || !entry.message.includes(`the ${card} card`)) {
      findings.push(`${named} is refused without pointing at the ${card} card of spec 7.2: ${entry.message}`);
    }
    const parsed = parseCommand(words.join(" "), NO_CAPS);
    if (parsed.ok || parsed.refusal.code !== "maintenance-command") {
      findings.push(`${named} is not refused as a maintenance command by the parser`);
    }
    const spec = declared[operation];
    if (spec === undefined) {
      findings.push(`${named} has no declared card in the manifest (spec 7.2)`);
    } else {
      const found = {
        label: spec.label,
        global: spec.global,
        perEntity: spec.perEntity,
        confirmation: spec.confirmation,
      };
      const expected = { label: card, global: true, perEntity: false, confirmation: "typed" };
      if (JSON.stringify(found) !== JSON.stringify(expected)) {
        findings.push(
          `${named} is declared as ${JSON.stringify(found)} in the manifest, and spec 7.2 says ${JSON.stringify(expected)}`,
        );
      }
    }
  }
  if (refuse({ readOnly: "connection" })?.reason !== "read-only") {
    findings.push("maintenance cards: a maintenance operation is not refused by E6 on a read-only connection");
  }
  return findings;
}

/** Every write RPC is gated: an editor command's class and Gate, or a maintenance card (spec E11). */
function writeCoverageFindings(classes: Readonly<Record<string, RpcClass>>): string[] {
  const gated = new Set([...EDITOR_WRITES.map((row) => row.rpc), ...MAINTENANCE_CARDS.map((card) => card.rpc)]);
  return [
    ...rpcsOf("write", classes)
      .filter((rpc) => !gated.has(rpc))
      .map((rpc) => `write coverage: ${rpc} is a write that no editor command or maintenance card gates`),
    ...[...gated]
      .filter((rpc) => classes[rpc] !== "write")
      .map((rpc) => `write coverage: ${rpc} is gated as a write, and classified ${classes[rpc] ?? "nowhere"}`),
  ];
}

// -- spec 3.1: the module table ----------------------------------------------------------------------------------------

/**
 * Spec 3.1's module table as the package has it: src/ exactly, every module the table names and the vendored `proto/`
 * directory, and nothing else, so a module added without its row, or a row whose module was folded into another,
 * fails here by name.
 */
const SPEC_3_1_MODULES: readonly string[] = [
  "client.ts",
  "grpc-client.ts",
  "proto",
  "connection-options.ts",
  "lexer.ts",
  "commands.ts",
  "keys.ts",
  "permissions.ts",
  "guard.ts",
  "write-policy.ts",
  "execute.ts",
  "watch.ts",
  "values.ts",
  "results.ts",
  "objects.ts",
  "edit.ts",
  "key-scan.ts",
  "monitoring.ts",
  "monitoring-reads.ts",
  "maintenance.ts",
  "errors.ts",
  "labels.ts",
  // The dialect's two request functions, the tree click's and Generate Command's, which functions.ts binds.
  "generators.ts",
  // The agent's read path: its command reader and closed table, its read-only proof, and its metadata-only answers.
  "agent-statement.ts",
  "agent-read-only-proof.ts",
  "agent-metadata-read.ts",
  // The confirmation gate's reader, the agent's request reader and the seed check, the package functions functions.ts
  // binds.
  "confirmation.ts",
  "language.ts",
  "seed-check.ts",
  "functions.ts",
  // The record and its entry: the provider the SDK serves, the door to the driver's side, and what the entry reads.
  "index.ts",
  "provider.ts",
  "wire.ts",
  "constants.ts",
  // The kinds every refusal is raised as, the call's time, its egress service, and the agent's read budget.
  "kinds.ts",
  "time.ts",
  "egress.ts",
  "read-only-budget.ts",
];

const MODULE_DIRECTORY = join(PACKAGE, "src");

/** Each entry of `directory` the table does not name, then each entry the table names that is missing. */
function moduleTableViolations(directory: string): string[] {
  const present = readdirSync(directory);
  const named = new Set(SPEC_3_1_MODULES);
  return [
    ...present
      .filter((entry) => !named.has(entry))
      .map((entry) => `${entry} is in the package's src/ and not in spec 3.1's module table`),
    ...SPEC_3_1_MODULES.filter((entry) => !present.includes(entry)).map(
      (entry) => `${entry} is in spec 3.1's module table and not in the package's src/`,
    ),
  ];
}

// ====================================================================================================================
// The guard over the package
// ====================================================================================================================

describe("spec E11: who may import the client packages, the descriptor and its generator", () => {
  test.each(IMPORT_RULES.map((rule) => [rule.name, rule] as const))(
    "%s: exactly the files spec E11 names",
    (_name, rule) => {
      expect(importRuleFindings(rule, REAL)).toEqual([]);
    },
  );

  test("the guard reads files, so no rule passes over nothing, and the lists overlap as E11 says", () => {
    const paths = REAL.map((file) => file.path);
    for (const path of [
      ADAPTER,
      CONNECTION,
      WIRE,
      DESCRIPTOR,
      GENERATOR,
      "src/client.ts",
      "src/provider.ts",
      THIS_FILE,
    ])
      expect(paths).toContain(path);
    expect(REAL.filter(ruleNamed("@grpc/grpc-js importers").holds).map((file) => file.path)).toEqual(
      [...ruleNamed("@grpc/grpc-js importers").named].sort(),
    );
    // No module of src/ loads grpc-js but through the SDK's gRPC entry, which the adapter and the reader hold.
    expect(ruleNamed("@grpc/grpc-js importers").named.filter((path) => path.startsWith("src/"))).toEqual([]);
  });
});

describe("the lazy boundary: one door to the driver's side", () => {
  test("only the record reaches the wire, by one literal import, and no module imports it statically", () => {
    expect(wireFindings(REAL)).toEqual([]);
    // The detector reads real code: the record's import of the wire is the one literal import() of it.
    const record = REAL.find((file) => file.path === "src/provider.ts") as PackageFile;
    expect(
      moduleReferences(record.sf)
        .filter((reference) => reference.specifier === "./wire")
        .map((reference) => [reference.form, reference.typeOnly]),
    ).toContainEqual(["import()", false]);
  });
});

describe("spec 3.1: the pure set imports only what 3.1 allows", () => {
  test("every member of the pure set holds the rule", () => {
    expect(PURE_SET.flatMap((member) => pureSetFindings(member, read(`src/${member}`)))).toEqual([]);
  });

  test("the detector reads real code: keys.ts takes types from client.ts, and write-policy.ts imports guard.ts", () => {
    const references = (member: string) =>
      moduleReferences(parse(member, read(`src/${member}`))).map(({ specifier, typeOnly }) => ({
        specifier,
        typeOnly,
      }));
    expect(references("keys.ts")).toContainEqual({ specifier: "./client", typeOnly: true });
    expect(references("write-policy.ts")).toContainEqual({ specifier: "./guard", typeOnly: true });
  });
});

describe("src/: plain module names, and no require (spec E11)", () => {
  test("every module of src/ names its modules as plain strings", () => {
    const modules = REAL.filter((file) => file.path.startsWith("src/"));
    expect(modules.map((file) => file.path)).toContain(ADAPTER);
    expect(modules.flatMap((file) => moduleNameFindings(file.path, file.sf.text))).toEqual([]);
  });
});

describe("spec E11: the adapter's alarm actions and RPC names", () => {
  const adapter = read(ADAPTER);

  test("the adapter sends Alarm only as GET or DEACTIVATE, and never names ACTIVATE", () => {
    expect(alarmActionFindings(adapter)).toEqual([]);
    // The detector reads real code: the adapter writes both actions it may.
    const actions = spellings(parse("grpc-client.ts", adapter)).filter(
      ({ text, isString }) => isString && ALARM_ACTIONS.has(text),
    );
    expect(new Set(actions.map(({ text }) => text))).toEqual(new Set(["GET", "DEACTIVATE"]));
  });

  test("the adapter names no RPC off the allowlist, and no forbidden method", () => {
    expect(rpcNameFindings([REAL.find((file) => file.path === ADAPTER) as PackageFile])).toEqual([]);
  });

  test("no other module of src/ names an RPC off the allowlist, a forbidden method or a method path", () => {
    expect(rpcNameFindings(REAL)).toEqual([]);
  });
});

describe("spec E11: the 42 RPCs of rpc.proto, the allowlist and the seam", () => {
  test("the classification holds 42 RPCs, 20 of them allowed and 22 forbidden, equal to the descriptor's services", () => {
    const rpcs = descriptorRpcs(read(DESCRIPTOR));
    expect(rpcs).toHaveLength(42);
    expect(classificationFindings(rpcs)).toEqual([]);
    expect([rpcsOf("read").length, rpcsOf("write").length, rpcsOf("forbidden").length]).toEqual([12, 8, 22]);
  });

  test("ETCD_ALLOWLISTED_RPCS is exactly the read and write classes, in spec E11's order, and so are the RPC unions", () => {
    const adapter = read(ADAPTER);
    expect(allowlistFindings(adapter)).toEqual([]);
    expect(adapterLists(adapter).allowlist).toEqual([
      "KV/Range",
      "KV/DeleteRange",
      "KV/Txn",
      "Watch/Watch",
      "Lease/LeaseGrant",
      "Lease/LeaseRevoke",
      "Lease/LeaseKeepAlive",
      "Lease/LeaseTimeToLive",
      "Lease/LeaseLeases",
      "Cluster/MemberList",
      "Maintenance/Status",
      "Maintenance/Alarm",
      "KV/Compact",
      "Maintenance/Defragment",
      "Auth/AuthStatus",
      "Auth/Authenticate",
      "Auth/UserList",
      "Auth/UserGet",
      "Auth/RoleList",
      "Auth/RoleGet",
    ]);
  });

  test("an RPC's name is read against every service of the vendored protos, and the Lock and Election services spec E11 forbids", () => {
    // rpc.proto's six services, read from the vendored files, and the two spec E11 forbids whole, which no vendored
    // file declares: a name such as "Election/Campaign" is an RPC's name wherever it is written.
    const declared = readdirSync(join(PACKAGE, "src/proto"), { recursive: true })
      .map(String)
      .filter((path) => path.endsWith(".proto"))
      .flatMap((path) => [...read(join("src/proto", path)).matchAll(/^service (\w+) \{/gm)].map((match) => match[1]));
    expect(declared.toSorted()).toEqual(["Auth", "Cluster", "KV", "Lease", "Maintenance", "Watch"]);
    expect([...RPC_SERVICES].toSorted()).toEqual([...declared, "Election", "Lock"].toSorted());
    for (const rpc of ["Election/Campaign", "Election/Resign", "Lock/Lock", "Lock/Unlock", "KV/Put"]) {
      expect({ rpc, isRpc: isRpcText(rpc) }).toEqual({ rpc, isRpc: true });
    }
  });

  test("the seam's methods send only allowed RPCs, and no method sends Put", () => {
    expect(seamFindings(ETCD_CLIENT_METHODS)).toEqual([]);
    expect(ETCD_CLIENT_METHODS).not.toContain("put");
    expect(RPC_CLASSES["KV/Put"]).toBe("forbidden");
  });
});

describe("spec E11: every write the adapter can send is one E6 knows and one surface gates", () => {
  test("each editor write RPC is tied to its class and Gate in guard.ts, and E6 refuses it on a read-only connection", () => {
    expect(editorWriteFindings(EDITOR_WRITES, assessText, refuseBeforeSend)).toEqual([]);
  });

  test("each maintenance RPC is tied to its card of 7.2: refused by name in the editor and its parser, declared by the manifest, and refused by E6 when read-only", () => {
    expect(
      maintenanceFindings(MAINTENANCE_CARDS, ETCD_REFUSED_COMMANDS, refuseReadOnly, parseEtcdCommand, DECLARED_CARDS),
    ).toEqual([]);
  });

  test("every write RPC is gated by an editor command or a maintenance card, and nothing else is", () => {
    expect(writeCoverageFindings(RPC_CLASSES)).toEqual([]);
  });
});

describe("the package's src/ is spec 3.1's module table (spec 3.1)", () => {
  test("it holds exactly the table's modules and proto/", () => {
    expect(moduleTableViolations(MODULE_DIRECTORY)).toEqual([]);
    // The control that the read reached the directory: both ends of the table are in it.
    expect(readdirSync(MODULE_DIRECTORY)).toContain("client.ts");
    expect(readdirSync(MODULE_DIRECTORY)).toContain("read-only-budget.ts");
  });
});

// -- planted violations: each rule fails by name ---------------------------------------------------------------------

describe("planted violations: spec E11's import lists fail by name", () => {
  const STRAY = "tests/unit/stray.test.ts";
  test.each([
    [
      "@grpc/grpc-js importers",
      STRAY,
      `import { Client } from "${GRPC_JS}";\n`,
      `@grpc/grpc-js importers: ${STRAY} imports @grpc/grpc-js, and spec E11 does not name it`,
    ],
    [
      "@grpc/grpc-js importers",
      "src/index.ts",
      `const grpc = await import("${GRPC_JS}/build/src/index.js");\n`,
      "@grpc/grpc-js importers: src/index.ts imports @grpc/grpc-js, and spec E11 does not name it",
    ],
    [
      "@grpc/grpc-js importers",
      STRAY,
      `const grpc = require("${GRPC_JS}");\n`,
      `@grpc/grpc-js importers: ${STRAY} imports @grpc/grpc-js, and spec E11 does not name it`,
    ],
    [
      "@grpc/grpc-js importers",
      STRAY,
      `export * from "${GRPC_JS}";\n`,
      `@grpc/grpc-js importers: ${STRAY} imports @grpc/grpc-js, and spec E11 does not name it`,
    ],
    [
      "@grpc/grpc-js importers",
      STRAY,
      `import grpc = require("${GRPC_JS}");\n`,
      `@grpc/grpc-js importers: ${STRAY} imports @grpc/grpc-js, and spec E11 does not name it`,
    ],
    [
      "@grpc/grpc-js importers",
      STRAY,
      `const g = module.require("${GRPC_JS}");\n`,
      `@grpc/grpc-js importers: ${STRAY} imports @grpc/grpc-js, and spec E11 does not name it`,
    ],
    [
      "@grpc/grpc-js importers",
      STRAY,
      `const g = createRequire(import.meta.url)("${GRPC_JS}");\n`,
      `@grpc/grpc-js importers: ${STRAY} imports @grpc/grpc-js, and spec E11 does not name it`,
    ],
    [
      "@grpc/grpc-js importers",
      // A path into the package's directory loads it as surely as the package's name does.
      STRAY,
      `import * as grpc from "../../node_modules/${GRPC_JS}/index.js";\n`,
      `@grpc/grpc-js importers: ${STRAY} imports @grpc/grpc-js, and spec E11 does not name it`,
    ],
    [
      "@grpc/grpc-js importers",
      TLS_TEST,
      "export {};\n",
      `@grpc/grpc-js importers: ${TLS_TEST} is named, and no longer imports @grpc/grpc-js`,
    ],
    [
      "SDK gRPC entry importers among the modules",
      "src/keys.ts",
      `import { grpcTarget } from "${SDK_GRPC}";\n`,
      `SDK gRPC entry importers among the modules: src/keys.ts imports ${SDK_GRPC}, and spec E11 does not name it`,
    ],
    [
      "descriptor importers",
      "src/index.ts",
      'import { ETCD_DESCRIPTOR } from "./proto/descriptor";\n',
      `descriptor importers: src/index.ts imports ${DESCRIPTOR}, and spec E11 does not name it`,
    ],
    [
      "descriptor importers",
      STRAY,
      'type Descriptor = typeof import("../../src/proto/descriptor");\n',
      `descriptor importers: ${STRAY} imports ${DESCRIPTOR}, and spec E11 does not name it`,
    ],
    [
      "descriptor readers",
      STRAY,
      'const text = readFileSync("src/proto/descriptor.ts", "utf8");\n',
      `descriptor readers: ${STRAY} names the file of the descriptor, and spec E11 does not name it`,
    ],
    [
      "descriptor readers",
      WIRE_FIELDS_TEST,
      "export {};\n",
      `descriptor readers: ${WIRE_FIELDS_TEST} is named, and no longer names the file of the descriptor`,
    ],
    [
      "@grpc/proto-loader importers",
      STRAY,
      `import { fromJSON } from "${PROTO_LOADER}";\n`,
      `@grpc/proto-loader importers: ${STRAY} imports @grpc/proto-loader, and spec E11 does not name it`,
    ],
    [
      "generator importers",
      STRAY,
      'import { loadEtcdDescriptor } from "../../scripts/generate-etcd-descriptor.mjs";\n',
      `generator importers: ${STRAY} imports ${GENERATOR}, and spec E11 does not name it`,
    ],
  ] as const)("%s: %s planted fails by name", (name, path, text, finding) => {
    expect(importRuleFindings(ruleNamed(name), replaced(path, text))).toEqual([finding]);
  });

  test("a named file removed from the package fails by name", () => {
    expect(importRuleFindings(ruleNamed("@grpc/grpc-js importers"), without(ADAPTER_TEST))).toEqual([
      `@grpc/grpc-js importers: ${ADAPTER_TEST} is named, and is not in the package`,
    ]);
  });
});

describe("planted violations: the lazy boundary fails by name", () => {
  test("a value import of the driver's side, a static import of the wire, and a stray or computed reach each fail", () => {
    expect(wireFindings(replaced("src/objects.ts", 'import { createGrpcEtcdClient } from "./grpc-client";\n'))).toEqual(
      [`src/objects.ts value-imports ${ADAPTER}, which only ${WIRE} may`],
    );
    expect(
      wireFindings(replaced("src/objects.ts", 'export { buildEtcdConnectionOptions } from "./connection-options";\n')),
    ).toEqual([`src/objects.ts value-imports ${CONNECTION}, which only ${WIRE} may`]);
    // A type import is no import at run time.
    expect(
      wireFindings(replaced("src/objects.ts", 'import type { EtcdWireTransport } from "./grpc-client";\n')),
    ).toEqual([]);
    // The wire in any form but a literal import() is a static import, which would put the driver in the entry.
    expect(wireFindings(replaced("src/provider.ts", 'import * as wire from "./wire";\n'))).toEqual([
      `src/provider.ts imports ${WIRE} statically`,
      `src/provider.ts is the record and does not reach ${WIRE}`,
    ]);
    expect(wireFindings(replaced("src/index.ts", 'export { createGrpcEtcdClient } from "./wire";\n'))).toEqual([
      `src/index.ts imports ${WIRE} statically`,
    ]);
    expect(wireFindings(replaced("src/objects.ts", 'export const open = () => import("./wire");\n'))).toEqual([
      `src/objects.ts reaches ${WIRE} and is not the record`,
    ]);
    const computed = 'const name = "./wire";\nexport const open = () => import(name);\n';
    const reachedAt = computed.split("\n").length - 1;
    expect(moduleNameFindings("src/objects.ts", computed)).toEqual([
      `module names: src/objects.ts:${reachedAt} loads a module whose name is not a plain string`,
    ]);
  });

  test("a module name written with a JavaScript extension names the TypeScript module it resolves to, so each fails alike", () => {
    // TypeScript resolves "./wire.js" to src/wire.ts, as it does "./wire", so the extension hides neither breach.
    expect(
      wireFindings(replaced("src/provider.ts", `${read("src/provider.ts")}\nimport * as wire from "./wire.js";\n`)),
    ).toEqual([`src/provider.ts imports ${WIRE} statically`]);
    expect(
      wireFindings(replaced("src/objects.ts", 'import { createGrpcEtcdClient } from "./grpc-client.js";\n')),
    ).toEqual([`src/objects.ts value-imports ${ADAPTER}, which only ${WIRE} may`]);
    expect(wireFindings(replaced("src/objects.ts", 'export const open = () => import("./wire.js");\n'))).toEqual([
      `src/objects.ts reaches ${WIRE} and is not the record`,
    ]);
    // A pure member that takes a value from client.ts through its JavaScript name breaks the pure set alike.
    expect(pureSetFindings("keys.ts", `import { EtcdError } from "./client.js";\n${read("src/keys.ts")}`)).toEqual([
      "pure set: keys.ts imports a value from ./client.js; a pure module takes types, and only types, from it",
    ]);
  });
});

describe("planted violations: the text rules fail by name", () => {
  const adapter = read(ADAPTER);
  const plantedIn = (text: string, from: string, to: string) => {
    if (!text.includes(from)) throw new Error(`The planted edit's anchor is not in the file: ${from}`);
    return text.replace(from, to);
  };
  const lineOf = (text: string, needle: string) => text.slice(0, text.indexOf(needle)).split("\n").length;

  test.each([
    [
      "keys.ts",
      'import { EtcdError } from "./client";\n',
      "pure set: keys.ts imports a value from ./client; a pure module takes types, and only types, from it",
    ],
    [
      "keys.ts",
      'import C = require("./client");\n',
      "pure set: keys.ts imports a value from ./client; a pure module takes types, and only types, from it",
    ],
    [
      "results.ts",
      'import { encodedRowBytes } from "@libredb/provider-sdk/calls";\n',
      "pure set: results.ts imports a value from @libredb/provider-sdk/calls; a pure module takes types, and only types, from it",
    ],
    [
      "values.ts",
      'import { readFileSync } from "node:fs";\n',
      "pure set: values.ts imports node:fs, which spec 3.1 does not allow a pure module",
    ],
    [
      "results.ts",
      'import { toEtcdError } from "./errors";\n',
      "pure set: results.ts imports ./errors, which spec 3.1 does not allow a pure module",
    ],
    [
      "guard.ts",
      'import { QueryError } from "./kinds";\n',
      "pure set: guard.ts imports ./kinds, which spec 3.1 does not allow a pure module",
    ],
    [
      "permissions.ts",
      'const values = await import(["./val", "ues"].join(""));\n',
      "pure set: permissions.ts imports a module whose name is not a plain string",
    ],
  ])("pure set: %s with %p fails", (member, planted, finding) => {
    expect(pureSetFindings(member, planted + read(`src/${member}`))).toEqual([finding]);
  });

  // Types, and only types, pass from client.ts in the two other forms a type-only load takes.
  test.each([
    ["keys.ts", 'export type { EtcdBytes } from "./client";\n'],
    ["keys.ts", 'import type C = require("./client");\n'],
  ])("pure set: %s with %p passes", (member, planted) => {
    expect(pureSetFindings(member, planted + read(`src/${member}`))).toEqual([]);
  });

  test("module names: a computed import() and a require in src/ each fail", () => {
    const planted = `${adapter}\nconst name = ["@grpc", "grpc-js"].join("/");\nvoid import(name);\nconst lib = require("./keys");\nconst modes = { require: 1 };\n`;
    const lines = planted.split("\n").length;
    // The last planted line is the control: a key named require, as connection-options.ts's SSL mode table has one.
    expect(moduleNameFindings("grpc-client.ts", planted)).toEqual([
      `module names: grpc-client.ts:${lines - 3} loads a module whose name is not a plain string`,
      `module names: grpc-client.ts:${lines - 2} names require, which loads a module past the plain-string rule`,
    ]);
  });

  test("alarm actions: ACTIVATE and an action of 1 each fail", () => {
    const activated = plantedIn(adapter, 'action: "DEACTIVATE",', 'action: "ACTIVATE",');
    const at = lineOf(activated, 'action: "ACTIVATE",');
    expect(alarmActionFindings(activated)).toEqual([
      `alarm actions: grpc-client.ts:${at} names ACTIVATE, which raises an alarm (spec E11)`,
      `alarm actions: grpc-client.ts:${at} sets action to "ACTIVATE", which is neither GET nor DEACTIVATE (spec E11)`,
    ]);
    const numbered = plantedIn(adapter, '{ action: "GET" }', "{ action: 1 }");
    expect(alarmActionFindings(numbered)).toEqual([
      `alarm actions: grpc-client.ts:${lineOf(numbered, "{ action: 1 }")} sets action to 1, which is neither GET nor DEACTIVATE (spec E11)`,
    ]);
    // The same property under a computed name, a quoted name, a shorthand, an assignment and an indexed assignment.
    const spelled = `${adapter}\nconst a = { ["action"]: 1 };\nconst b = { "action": 1 };\nconst c = { action };\nrequest.action = 1;\nrequest["action"] = 1;\n`;
    const lines = spelled.split("\n").length;
    expect(alarmActionFindings(spelled)).toEqual([
      `alarm actions: grpc-client.ts:${lines - 5} sets action to 1, which is neither GET nor DEACTIVATE (spec E11)`,
      `alarm actions: grpc-client.ts:${lines - 4} sets action to 1, which is neither GET nor DEACTIVATE (spec E11)`,
      `alarm actions: grpc-client.ts:${lines - 3} sets action to a shorthand, which is neither GET nor DEACTIVATE (spec E11)`,
      `alarm actions: grpc-client.ts:${lines - 2} sets action to 1, which is neither GET nor DEACTIVATE (spec E11)`,
      `alarm actions: grpc-client.ts:${lines - 1} sets action to 1, which is neither GET nor DEACTIVATE (spec E11)`,
    ]);
  });

  test("RPC names: a forbidden RPC, a forbidden method, the Lock service or a method path in a module other than the adapter fails", () => {
    // Only the adapter holds a channel today; a module beside it that names one would be where the next one is sent.
    const planted = `${read("src/objects.ts")}\nconst put = "KV/Put";\nconst MemberAdd = 1;\nconst lock = "/v3lockpb.Lock/Lock";\nconst path = "/etcdserverpb.KV/Range";\n`;
    const lines = planted.split("\n").length;
    expect(rpcNameFindings(replaced("src/objects.ts", planted))).toEqual([
      `RPC names: objects.ts:${lines - 4} names the RPC KV/Put, which is not on spec E11's allowlist`,
      `RPC names: objects.ts:${lines - 3} names MemberAdd, which spec E11 forbids`,
      `RPC names: objects.ts:${lines - 2} names the Lock or Election service, which spec E11 forbids`,
      `RPC names: objects.ts:${lines - 1} writes a method path by hand, where the adapter takes each from the descriptor`,
    ]);
  });

  test("RPC names: a bare Lock or Election RPC name in a module other than the adapter fails", () => {
    // Neither service is in rpc.proto, so only the classified service list makes either name an RPC's name.
    const planted = `${read("src/objects.ts")}\nconst campaign = "Election/Campaign";\nconst lock = "Lock/Lock";\n`;
    const lines = planted.split("\n").length;
    expect(rpcNameFindings(replaced("src/objects.ts", planted))).toEqual([
      `RPC names: objects.ts:${lines - 2} names the RPC Election/Campaign, which is not on spec E11's allowlist`,
      `RPC names: objects.ts:${lines - 1} names the RPC Lock/Lock, which is not on spec E11's allowlist`,
    ]);
  });

  test("RPC names: a forbidden RPC, a forbidden method, the Lock service and a hand-written path each fail", () => {
    const planted = `${adapter}\nconst put = "KV/Put";\nconst MemberAdd = 1;\nconst lock = "/v3lockpb.Lock/Lock";\nconst path = "/etcdserverpb.KV/Range";\n`;
    const lines = planted.split("\n").length;
    expect(rpcNameFindings(replaced(ADAPTER, planted))).toEqual([
      `RPC names: grpc-client.ts:${lines - 4} names the RPC KV/Put, which is not on spec E11's allowlist`,
      `RPC names: grpc-client.ts:${lines - 3} names MemberAdd, which spec E11 forbids`,
      `RPC names: grpc-client.ts:${lines - 2} names the Lock or Election service, which spec E11 forbids`,
      `RPC names: grpc-client.ts:${lines - 1} writes a method path by hand, where the adapter takes each from the descriptor`,
    ]);
    const streamed = plantedIn(adapter, "channel.bidiStream(", "channel.makeServerStreamRequest(");
    expect(rpcNameFindings(replaced(ADAPTER, streamed))).toEqual([
      `RPC names: grpc-client.ts:${lineOf(streamed, "channel.makeServerStreamRequest(")} names makeServerStreamRequest, which spec E11 forbids`,
    ]);
    // A service client answers every RPC under a lower-camel-case name too, so no client may be built from the definition.
    const loader =
      'import { fromJSON, type MethodDefinition, type PackageDefinition, type ServiceDefinition } from "@grpc/proto-loader";\n';
    const constructed = plantedIn(adapter, loader, `${loader}import { loadPackageDefinition } from "@grpc/grpc-js";\n`);
    expect(rpcNameFindings(replaced(ADAPTER, constructed))).toEqual([
      `RPC names: grpc-client.ts:${lineOf(constructed, "import { loadPackageDefinition }")} names loadPackageDefinition, which spec E11 forbids`,
    ]);
  });

  test("RPC classification: an RPC a proto upgrade adds, and one it drops, each fail", () => {
    const rpcs = descriptorRpcs(read(DESCRIPTOR));
    expect(classificationFindings([...rpcs.filter((rpc) => rpc !== "Auth/UserAdd"), "KV/Frobnicate"])).toEqual([
      "RPC classification: KV/Frobnicate is in the descriptor and not classified as read, write or forbidden",
      "RPC classification: Auth/UserAdd is classified and not in the descriptor",
    ]);
    expect(classificationFindings([...rpcs, "v3lockpb.Lock/Lock"])).toEqual([
      "RPC classification: v3lockpb.Lock/Lock is in the descriptor and not classified as read, write or forbidden",
    ]);
  });

  test("allowlist: a forbidden RPC on the list, an allowed one off it, and a union member off it each fail", () => {
    const forbidden = plantedIn(adapter, '  "Auth/RoleGet",\n] as const', '  "Auth/RoleGet",\n  "KV/Put",\n] as const');
    expect(allowlistFindings(forbidden)).toEqual([
      "allowlist: KV/Put is on ETCD_ALLOWLISTED_RPCS, and spec E11 forbids it",
      "allowlist: KV/Put is on ETCD_ALLOWLISTED_RPCS, and neither EtcdUnaryRpc nor EtcdStreamRpc names it",
    ]);
    const dropped = plantedIn(adapter, '  "Auth/RoleGet",\n] as const', "] as const");
    expect(allowlistFindings(dropped)).toEqual([
      "allowlist: Auth/RoleGet is classified read, and is not on ETCD_ALLOWLISTED_RPCS",
      "allowlist: EtcdUnaryRpc or EtcdStreamRpc names Auth/RoleGet, which ETCD_ALLOWLISTED_RPCS does not",
    ]);
  });

  test("seam methods: put back on the seam, and a method left off it, each fail", () => {
    expect(seamFindings([...ETCD_CLIENT_METHODS, "put"])).toEqual([
      "seam methods: put is on the seam, and sends no RPC spec E11 allows",
    ]);
    expect(seamFindings(ETCD_CLIENT_METHODS.filter((method) => method !== "roleGet"))).toEqual([
      "seam methods: roleGet is spec E11's, and is not on the seam",
      "seam methods: Auth/RoleGet is allowed, and no seam method sends it",
    ]);
  });

  test("editor writes: a Gate that no longer matches, a write E6 does not refuse read-only or refuses read-write, and one that does not parse, each fail", () => {
    const [row] = EDITOR_WRITES as [EditorWrite];
    const oneClick = (text: string) => {
      const assessment = assessText(text);
      return typeof assessment === "string" ? assessment : { ...assessment, gate: "one-click" as const };
    };
    expect(editorWriteFindings([row], oneClick, refuseBeforeSend)).toEqual([
      `editor writes: "del /app/ --prefix" (KV/DeleteRange) is {"class":"write","destructive":true,"gate":"one-click","typed":{"type":"text","text":"/app/"}} in guard.ts, and spec 5.1.3 says {"class":"write","destructive":true,"gate":"typed","typed":{"type":"text","text":"/app/"}}`,
    ]);
    expect(editorWriteFindings([row], assessText, () => undefined)).toEqual([
      'editor writes: "del /app/ --prefix" (KV/DeleteRange) is not refused by E6 on a read-only connection',
    ]);
    const alwaysReadOnly: typeof refuseBeforeSend = (assessment) =>
      refuseBeforeSend(assessment, { readOnly: "connection" });
    expect(editorWriteFindings([row], assessText, alwaysReadOnly)).toEqual([
      'editor writes: "del /app/ --prefix" (KV/DeleteRange) is refused on a read-write connection',
    ]);
    // The parser's own refusal, of a flag the command does not take, stands in for a write that stopped parsing.
    const unparsed = (text: string) => assessText(`${text} --no-such-flag`);
    const refusal = unparsed(row.text);
    if (typeof refusal !== "string") throw new Error(`${row.text} --no-such-flag parses`);
    expect(editorWriteFindings([row], unparsed, refuseBeforeSend)).toEqual([
      `editor writes: "del /app/ --prefix" (KV/DeleteRange) does not parse: ${refusal}`,
    ]);
  });

  test("maintenance cards: a refusal pointing at another card, a word the table no longer refuses, one the parser reads as another command, a card the manifest declares otherwise, and E6 letting maintenance through, each fail", () => {
    const findingsWith = (
      over: {
        refused?: typeof ETCD_REFUSED_COMMANDS;
        refuse?: typeof refuseReadOnly;
        parseCommand?: typeof parseEtcdCommand;
        declared?: DeclaredCards;
      } = {},
    ) =>
      maintenanceFindings(
        MAINTENANCE_CARDS,
        over.refused ?? ETCD_REFUSED_COMMANDS,
        over.refuse ?? refuseReadOnly,
        over.parseCommand ?? parseEtcdCommand,
        over.declared ?? DECLARED_CARDS,
      );
    const moved = ETCD_REFUSED_COMMANDS.map((entry) =>
      entry.words.join(" ") === "compaction"
        ? { ...entry, message: entry.message.replace("the Compact history card", "the Defragment card") }
        : entry,
    );
    const pointed = findingsWith({ refused: moved });
    expect(pointed).toHaveLength(1);
    expect(pointed[0]).toStartWith(
      "maintenance cards: compaction (KV/Compact) is refused without pointing at the Compact history card of spec 7.2: ",
    );
    expect(findingsWith({ refuse: () => undefined })).toEqual([
      "maintenance cards: a maintenance operation is not refused by E6 on a read-only connection",
    ]);
    const unrefused = ETCD_REFUSED_COMMANDS.filter((entry) => entry.words.join(" ") !== "compaction");
    expect(findingsWith({ refused: unrefused })).toEqual([
      "maintenance cards: compaction (KV/Compact) is not refused by name in the editor (spec E7)",
    ]);
    // A parser that reads the words as another command: one it accepts, and one it refuses as not offered.
    const parsedAs =
      (words: string, instead: string): typeof parseEtcdCommand =>
      (text, limits) =>
        parseEtcdCommand(text === words ? instead : text, limits);
    expect(findingsWith({ parseCommand: parsedAs("compaction", "get /a") })).toEqual([
      "maintenance cards: compaction (KV/Compact) is not refused as a maintenance command by the parser",
    ]);
    expect(findingsWith({ parseCommand: parsedAs("defrag", "move-leader") })).toEqual([
      "maintenance cards: defrag (Maintenance/Defragment) is not refused as a maintenance command by the parser",
    ]);
    // A card the manifest does not declare, and one it declares under another label.
    expect(findingsWith({ declared: { ...DECLARED_CARDS, compact: undefined } })).toEqual([
      "maintenance cards: compaction (KV/Compact) has no declared card in the manifest (spec 7.2)",
    ]);
    const defragment = DECLARED_CARDS.defragment as DeclaredCard;
    expect(findingsWith({ declared: { ...DECLARED_CARDS, defragment: { ...defragment, label: "Defrag" } } })).toEqual([
      'maintenance cards: defrag (Maintenance/Defragment) is declared as {"label":"Defrag","global":true,"perEntity":false,"confirmation":"typed"} in the manifest, and spec 7.2 says {"label":"Defragment","global":true,"perEntity":false,"confirmation":"typed"}',
    ]);
    // A card that is not global, one declared per entity, and one with a plain confirmation each fail on their own.
    const disarmCard = DECLARED_CARDS.disarm as DeclaredCard;
    for (const disarm of [
      { ...disarmCard, global: false },
      { ...disarmCard, perEntity: true },
      { ...disarmCard, confirmation: null },
    ]) {
      expect(findingsWith({ declared: { ...DECLARED_CARDS, disarm } })).toEqual([
        `maintenance cards: alarm disarm (Maintenance/Alarm) is declared as ${JSON.stringify({ label: disarm.label, global: disarm.global, perEntity: disarm.perEntity, confirmation: disarm.confirmation })} in the manifest, and spec 7.2 says {"label":"Disarm alarms","global":true,"perEntity":false,"confirmation":"typed"}`,
      ]);
    }
  });

  test("write coverage: a write no surface gates, and a gated RPC that is not a write, each fail", () => {
    expect(
      writeCoverageFindings({ ...RPC_CLASSES, "Lease/LeaseFrobnicate": "write", "Lease/LeaseGrant": "read" }),
    ).toEqual([
      "write coverage: Lease/LeaseFrobnicate is a write that no editor command or maintenance card gates",
      "write coverage: Lease/LeaseGrant is gated as a write, and classified read",
    ]);
  });
});

describe("planted violations: the module table fails by name", () => {
  test("a planted module the table does not name fails by name, and so does a missing one", () => {
    const planted = mkdtempSync(join(tmpdir(), "etcd-module-table-"));
    try {
      for (const entry of SPEC_3_1_MODULES) {
        if (entry === "proto") mkdirSync(join(planted, entry));
        else if (entry !== "labels.ts") writeFileSync(join(planted, entry), "");
      }
      writeFileSync(join(planted, "helpers.ts"), "");
      expect(moduleTableViolations(planted)).toEqual([
        "helpers.ts is in the package's src/ and not in spec 3.1's module table",
        "labels.ts is in spec 3.1's module table and not in the package's src/",
      ]);
    } finally {
      rmSync(planted, { recursive: true, force: true });
    }
  });
});
