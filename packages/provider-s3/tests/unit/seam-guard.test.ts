/**
 * The seams of the package's source, read with the TypeScript parser, so a comment or a string that names a module or
 * a member is never a finding and code that names one always is:
 *
 * - No module imports Studio's core (an `@/` path) or a path outside the package's src/ but the package's manifest,
 *   another provider package, an AWS SDK package, `minio`, or an XML library: the package's only outside code is the
 *   SDK and the Parquet driver.
 * - Only src/sigv4.ts imports `node:crypto` (or `crypto`), by import or require(): the SigV4 core is the package's own.
 * - Only src/client.ts names `createByteTransport`: the session's one byte transport is built there, over the options
 *   `s3TransportOptions` states, so every socket dials through the call's egress service.
 * - Only src/preview-parquet.ts names the Parquet driver, `hyparquet` or `hyparquet-compressors`.
 * - No module imports the file system (`fs`, `fs/promises`, bare or under `node:`) or reads `process.env`: the package
 *   opens no local file and reads no ambient credential, region or profile.
 * - No module names `plaintextSecretRefusal`, whose sentence says a password would cross the network, which is false
 *   under SigV4, and none defines a byte-size formatter, because the SDK's `formatBytes` exists.
 * - The agent's modules (agent-metadata-read.ts, agent-surface.ts, agent-statement.ts, and language.ts, the readers of
 *   the language data Studio calls on its server) import a value only from the modules and names
 *   `AGENT_VALUE_IMPORTS` lists, so none reaches the editor's client, its object readers, the preview, the key scan or
 *   the console's run; a type from any module of the package is no reach.
 *
 * Proven both ways: the real sources pass, and each planted line fails by name.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, win32 } from "node:path";
import ts from "typescript";

/** A path with Windows separators turned to "/", so a path built on any platform compares against these tables. */
function posixPath(file: string): string {
  return file.replaceAll("\\", "/");
}

const SRC = join(import.meta.dir, "..", "..", "src");

const LIBRARY = /^(?:@aws-sdk\/|aws-sdk$|aws4|minio$|fast-xml-parser$)/;
const DRIVER = /^hyparquet(?:-compressors)?(?:\/|$)/;
const FILE_SYSTEM = new Set(["fs", "fs/promises", "node:fs", "node:fs/promises"]);
const BYTE_FORMATTER = new Set(["humanSize", "formatBytes", "formatSize"]);
const AGENT_MODULES = new Set(["agent-metadata-read.ts", "agent-surface.ts", "agent-statement.ts", "language.ts"]);

/**
 * The value imports an agent module may make, by specifier: `"*"` for every name, or the names allowed. The objects
 * module lends only the manifest's kind ids; the client, the preview, the key scan and the console's run lend none.
 */
const AGENT_VALUE_IMPORTS: Readonly<Record<string, "*" | readonly string[]>> = {
  "@libredb/provider-sdk/calls": "*",
  "./agent-metadata-read": "*",
  "./agent-statement": "*",
  "./constants": "*",
  "./kinds": "*",
  "./read-only-budget": "*",
  "./shown": "*",
  "./transport-failures": "*",
  "./errors": ["S3ServerError"],
  "./objects": ["S3_OBJECT_KIND_IDS"],
  "./console/commands": ["parseS3Command"],
  "./console/lexer": ["isOptionWord", "s3Words"],
};

/** Every .ts file under src/, as a path relative to it ("index.ts", "console/execute.ts"). */
function sourceFiles(dir: string = SRC): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return entry.name.endsWith(".ts") ? [posixPath(relative(SRC, path))] : [];
  });
}

/** One module a file reaches: its specifier, and the names it takes as values (empty for a type-only import). */
interface Reach {
  readonly specifier: string;
  /** "*" for a namespace, a side-effect import, a dynamic import, a require() or a re-export of every name. */
  readonly values: "*" | readonly string[];
}

/** Every module `source` reaches and every identifier and `process.env` read in its code. */
function read(file: string, source: string): { reaches: Reach[]; identifiers: string[]; readsEnv: boolean } {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const reaches: Reach[] = [];
  const identifiers: string[] = [];
  let readsEnv = false;
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.importClause;
      let values: Reach["values"];
      if (clause === undefined) values = "*";
      else if (clause.isTypeOnly) values = [];
      else {
        const named = clause.namedBindings;
        if (named !== undefined && ts.isNamespaceImport(named)) values = "*";
        else {
          const names = (named?.elements ?? [])
            .filter((element) => !element.isTypeOnly)
            .map((element) => (element.propertyName ?? element.name).text);
          values = clause.name === undefined ? names : ["default", ...names];
        }
      }
      reaches.push({ specifier: node.moduleSpecifier.text, values });
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier !== undefined) {
      if (ts.isStringLiteral(node.moduleSpecifier)) {
        const values =
          node.isTypeOnly || node.exportClause === undefined || !ts.isNamedExports(node.exportClause)
            ? node.isTypeOnly
              ? []
              : "*"
            : node.exportClause.elements
                .filter((element) => !element.isTypeOnly)
                .map((element) => (element.propertyName ?? element.name).text);
        reaches.push({ specifier: node.moduleSpecifier.text, values });
      }
    } else if (ts.isCallExpression(node)) {
      const [argument] = node.arguments;
      const dynamic = node.expression.kind === ts.SyntaxKind.ImportKeyword;
      const required = ts.isIdentifier(node.expression) && node.expression.text === "require";
      if ((dynamic || required) && argument !== undefined && ts.isStringLiteralLike(argument))
        reaches.push({ specifier: argument.text, values: "*" });
    } else if (
      ts.isPropertyAccessExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "process" &&
      node.name.text === "env"
    ) {
      readsEnv = true;
    }
    if (ts.isIdentifier(node)) identifiers.push(node.text);
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return { reaches, identifiers, readsEnv };
}

/**
 * Whether a relative specifier of `file` leaves the package's source: anything outside src/ but the package's own
 * manifest, libredb-provider.json at the package's root, which the record and the readers of its data import.
 */
function leavesSource(file: string, specifier: string): boolean {
  const target = posixPath(join(file, "..", specifier));
  return (target.startsWith("../") || target === "..") && target !== "../libredb-provider.json";
}

function findings(file: string, source: string): string[] {
  const found: string[] = [];
  const { reaches, identifiers, readsEnv } = read(file, source);
  for (const { specifier, values } of reaches) {
    if (specifier.startsWith("@/") || (specifier.startsWith(".") && leavesSource(file, specifier)))
      found.push(`${file} imports ${specifier}, outside the package's source`);
    if (specifier.startsWith("@libredb/") && !specifier.startsWith("@libredb/provider-sdk"))
      found.push(`${file} imports ${specifier}, another package than the SDK`);
    const bare = !specifier.startsWith(".") && !specifier.startsWith("@/") && !specifier.startsWith("node:");
    if (bare && !specifier.startsWith("@libredb/") && (LIBRARY.test(specifier) || /xml/i.test(specifier)))
      found.push(`${file} imports ${specifier}, an S3 or XML library`);
    if ((specifier === "node:crypto" || specifier === "crypto") && file !== "sigv4.ts")
      found.push(`${file} imports ${specifier}; only sigv4.ts signs`);
    if (DRIVER.test(specifier) && file !== "preview-parquet.ts")
      found.push(`${file} imports ${specifier}; only preview-parquet.ts reaches the Parquet driver`);
    if (FILE_SYSTEM.has(specifier)) found.push(`${file} imports ${specifier}; the package opens no local file`);
    if (AGENT_MODULES.has(file)) {
      const allowed = AGENT_VALUE_IMPORTS[specifier];
      const taken = values === "*" ? ["*"] : values;
      for (const name of taken) {
        if (allowed === "*" || (allowed !== undefined && name !== "*" && allowed.includes(name))) continue;
        found.push(`${file} takes ${name === "*" ? "the module" : name} from ${specifier}, outside the agent's reach`);
      }
    }
  }
  if (file !== "client.ts" && identifiers.includes("createByteTransport"))
    found.push(`${file} names createByteTransport, which only client.ts may, building the session's transport`);
  if (readsEnv) found.push(`${file} reads process.env; the package reads nothing ambient`);
  if (identifiers.includes("plaintextSecretRefusal"))
    found.push(`${file} names plaintextSecretRefusal; S3 decides plain HTTP with isLoopbackHost`);
  const formatter = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const defines = (node: ts.Node): boolean =>
    ((ts.isFunctionDeclaration(node) || ts.isVariableDeclaration(node)) &&
      node.name !== undefined &&
      ts.isIdentifier(node.name) &&
      BYTE_FORMATTER.has(node.name.text)) ||
    (ts.forEachChild(node, (child) => (defines(child) ? true : undefined)) ?? false);
  if (defines(formatter))
    found.push(`${file} defines a byte-size formatter; import formatBytes from @libredb/provider-sdk/values`);
  return found;
}

describe("the S3 package's seams", () => {
  test("a path in its Windows form is compared in its / form", () => {
    const windows = win32.join("D:\\a\\studio", "packages", "provider-s3", "src", "console", "execute.ts");
    expect(windows).toBe("D:\\a\\studio\\packages\\provider-s3\\src\\console\\execute.ts");
    expect(posixPath(windows)).toBe("D:/a/studio/packages/provider-s3/src/console/execute.ts");
    expect(posixPath(win32.join("console", "execute.ts"))).toBe("console/execute.ts");
  });

  test("every source file passes", () => {
    const files = sourceFiles();
    for (const file of ["constants.ts", "provider.ts", "client.ts", "sigv4.ts", "preview-parquet.ts", ...AGENT_MODULES])
      expect(files).toContain(file);
    expect(files.flatMap((file) => findings(file, readFileSync(join(SRC, file), "utf8")))).toEqual([]);
  });

  test("the rules read real code: the client builds the transport, sigv4.ts imports crypto, the driver is the preview's", () => {
    const reachOf = (file: string) => read(file, readFileSync(join(SRC, file), "utf8"));
    expect(reachOf("client.ts").identifiers).toContain("createByteTransport");
    expect(reachOf("sigv4.ts").reaches.map((reach) => reach.specifier)).toContain("node:crypto");
    expect(
      reachOf("preview-parquet.ts").reaches.filter((reach) => DRIVER.test(reach.specifier)).length,
    ).toBeGreaterThan(0);
    expect(reachOf("agent-surface.ts").reaches).toContainEqual({
      specifier: "./objects",
      values: ["S3_OBJECT_KIND_IDS"],
    });
  });

  test.each([
    [
      'import { OXIA_TYPE } from "@/lib/db/providers/keyvalue/oxia/constants";\n',
      "names.ts",
      "names.ts imports @/lib/db/providers/keyvalue/oxia/constants, outside the package's source",
    ],
    [
      'import { x } from "../../provider-oxia/src/values";\n',
      "names.ts",
      "names.ts imports ../../provider-oxia/src/values, outside the package's source",
    ],
    [
      'import record from "@libredb/provider-oxia";\n',
      "names.ts",
      "names.ts imports @libredb/provider-oxia, another package than the SDK",
    ],
    [
      'import { S3Client } from "@aws-sdk/client-s3";\n',
      "client.ts",
      "client.ts imports @aws-sdk/client-s3, an S3 or XML library",
    ],
    ['import { Client } from "minio";\n', "client.ts", "client.ts imports minio, an S3 or XML library"],
    [
      'import { XMLParser } from "fast-xml-parser";\n',
      "xml.ts",
      "xml.ts imports fast-xml-parser, an S3 or XML library",
    ],
    ['import sax from "sax-xml";\n', "xml.ts", "xml.ts imports sax-xml, an S3 or XML library"],
    ['import { createHash } from "node:crypto";\n', "client.ts", "client.ts imports node:crypto; only sigv4.ts signs"],
    ['const { createHash } = require("crypto");\n', "errors.ts", "errors.ts imports crypto; only sigv4.ts signs"],
    [
      'import { createByteTransport } from "@libredb/provider-sdk/net";\n',
      "provider.ts",
      "provider.ts names createByteTransport, which only client.ts may, building the session's transport",
    ],
    [
      'const driver = await import("hyparquet");\n',
      "preview.ts",
      "preview.ts imports hyparquet; only preview-parquet.ts reaches the Parquet driver",
    ],
    [
      'import { readFileSync } from "node:fs";\n',
      "preview.ts",
      "preview.ts imports node:fs; the package opens no local file",
    ],
    [
      'import { readFile } from "fs/promises";\n',
      "provider.ts",
      "provider.ts imports fs/promises; the package opens no local file",
    ],
    [
      "const region = process.env.AWS_REGION;\n",
      "connection-options.ts",
      "connection-options.ts reads process.env; the package reads nothing ambient",
    ],
    [
      'import { plaintextSecretRefusal } from "./plaintext";\n',
      "connection-options.ts",
      "connection-options.ts names plaintextSecretRefusal; S3 decides plain HTTP with isLoopbackHost",
    ],
    [
      "function formatBytes(n: number) { return `${n} B`; }\n",
      "key-scan.ts",
      "key-scan.ts defines a byte-size formatter; import formatBytes from @libredb/provider-sdk/values",
    ],
    [
      'import { readS3ObjectSource } from "./objects";\n',
      "agent-surface.ts",
      "agent-surface.ts takes readS3ObjectSource from ./objects, outside the agent's reach",
    ],
    [
      'import { previewObject } from "./preview";\n',
      "agent-metadata-read.ts",
      "agent-metadata-read.ts takes previewObject from ./preview, outside the agent's reach",
    ],
    [
      'import { createS3Client } from "./client";\n',
      "agent-surface.ts",
      "agent-surface.ts takes createS3Client from ./client, outside the agent's reach",
    ],
    [
      'import { executeS3Command } from "./console/execute";\n',
      "language.ts",
      "language.ts takes executeS3Command from ./console/execute, outside the agent's reach",
    ],
    [
      'import "./key-scan";\n',
      "agent-statement.ts",
      "agent-statement.ts takes the module from ./key-scan, outside the agent's reach",
    ],
    [
      'const run = await import("./console/execute");\n',
      "agent-statement.ts",
      "agent-statement.ts takes the module from ./console/execute, outside the agent's reach",
    ],
  ])("a planted %p in %s fails by name", (planted, file, finding) => {
    expect(findings(file, planted)).toEqual([finding]);
  });

  test("the sibling modules of this directory and the shared code are not findings", () => {
    const source = [
      'import { objectPath } from "./encoding";',
      'import { formatBytes } from "@libredb/provider-sdk/values";',
      'import { createHmac } from "node:crypto";',
      "// createByteTransport, process.env and node:fs named in a comment",
      'const sentence = "plaintextSecretRefusal in a string";',
    ].join("\n");
    expect(findings("sigv4.ts", source)).toEqual([]);
    expect(findings("console/execute.ts", 'import { S3_DEFAULT_PORT } from "../constants";')).toEqual([]);
    expect(findings("index.ts", 'import manifest from "../libredb-provider.json" with { type: "json" };')).toEqual([]);
    expect(findings("index.ts", 'import pkg from "../package.json" with { type: "json" };')).toEqual([
      "index.ts imports ../package.json, outside the package's source",
    ]);
    // A type from any module of the package is no reach of an agent module.
    expect(findings("agent-surface.ts", 'import type { S3Client } from "./client";')).toEqual([]);
    expect(findings("agent-surface.ts", 'import { type S3Preview } from "./preview";')).toEqual([]);
  });
});
