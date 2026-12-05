/**
 * The package's seam guard (Neo4j provider spec 3.1, 3.3; Global Constraints of the plan), Studio's graph layer guard
 * re-pointed at the package's sources.
 *
 * The read-only promise of the package rests on where the driver can be reached from, and this file keeps those lines
 * where they are. It parses every TypeScript file under the package's `src/` from disk, so it stays meaningful as files
 * are added, and fails when an ordinary edit crosses one:
 *
 * - a `neo4j-driver*` package is imported only by `bolt-client.ts` and `record-values.ts`;
 * - those two files never name `executeQuery`, `executeRead`, `executeWrite`, `beginTransaction`, `logging` or
 *   `resolver` outside a comment, as an identifier or as a string (a computed member read);
 * - every other file imports no Node built-in, and the two driver importers are imported only by each other and by
 *   `wire.ts`, the one module the record reaches the driver through, so the transport is chosen in one place;
 * - no file imports Studio (an `@/` module name) or another provider package: the package reaches Studio's contract
 *   through `@libredb/provider-sdk` alone;
 * - every module name in these files is a plain string.
 *
 * The legacy guard's browser-shipped set is not restated: nothing of the package ships to the browser, whose editor
 * reads the manifest's data. Each rule is proven both ways: the real sources pass, and a planted sample fails by name.
 * The guard is syntactic, as the other provider seam guards are: a name built at run time, reflection, or text run as
 * code is stated here rather than chased.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { builtinModules } from "node:module";
import { dirname, join, normalize, sep } from "node:path";
import ts from "typescript";

const ROOT = join(import.meta.dir, "..", "..");
const SRC = "src";
const WIRE = `${SRC}/wire.ts`;
const DRIVER_IMPORTERS = new Set([`${SRC}/bolt-client.ts`, `${SRC}/record-values.ts`]);
const BANNED_NAMES = new Set([
  "executeQuery",
  "executeRead",
  "executeWrite",
  "beginTransaction",
  "logging",
  "resolver",
]);
const BUILTINS = new Set(builtinModules);
/** The one package module name the package may import besides its own files and the driver. */
const SDK = "@libredb/provider-sdk";

function filesUnder(dir: string): string[] {
  const absolute = join(ROOT, dir);
  if (!existsSync(absolute)) return [];
  return readdirSync(absolute, { recursive: true, encoding: "utf8" })
    .filter((name) => /\.tsx?$/.test(name) && statSync(join(absolute, name)).isFile())
    .map((name) => `${dir}/${name.split(sep).join("/")}`)
    .sort();
}

interface ModuleReference {
  readonly specifier?: string;
  readonly position: number;
}

/** Every module a file names: imports, re-exports, `import x = require()`, `import()` and `require()`. */
function moduleReferences(sf: ts.SourceFile): ModuleReference[] {
  const found: ModuleReference[] = [];
  const add = (node: ts.Node | undefined, at: ts.Node) => {
    found.push({
      specifier: node && ts.isStringLiteralLike(node) ? node.text : undefined,
      position: at.getStart(sf),
    });
  };
  const visit = (node: ts.Node): void => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
      add(node.moduleSpecifier, node);
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      add(node.moduleReference.expression, node);
    } else if (ts.isCallExpression(node)) {
      const callee = node.expression;
      if (callee.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(callee) && callee.text === "require")) {
        add(node.arguments[0], node);
      }
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      add(node.argument.literal, node);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

/** A relative module name as a package path without extension; any other name as itself. */
function resolveSpecifier(specifier: string, file: string): string {
  if (specifier.startsWith("."))
    return normalize(join(dirname(file), specifier))
      .split(sep)
      .join("/");
  return specifier;
}

function namesOutsideComments(sf: ts.SourceFile): Array<{ name: string; position: number }> {
  const found: Array<{ name: string; position: number }> = [];
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) || ts.isPrivateIdentifier(node) || ts.isStringLiteralLike(node)) {
      const text = ts.isPrivateIdentifier(node) ? node.text.slice(1) : node.text;
      if (BANNED_NAMES.has(text)) found.push({ name: text, position: node.getStart(sf) });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

/** Every rule this guard holds, applied to one file's text. `file` is its package path. */
function violations(file: string, text: string): string[] {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const line = (position: number) => sf.getLineAndCharacterOfPosition(position).line + 1;
  const out: string[] = [];

  for (const reference of moduleReferences(sf)) {
    const where = `${file}:${line(reference.position)}`;
    if (reference.specifier === undefined) {
      out.push(`${where} names a module that is not a plain string`);
      continue;
    }
    const specifier = reference.specifier;
    const target = resolveSpecifier(specifier, file);

    if (/^neo4j-driver/.test(specifier) && !DRIVER_IMPORTERS.has(file)) {
      out.push(`${where} imports ${specifier}, which only bolt-client.ts and record-values.ts may`);
    }
    if (!DRIVER_IMPORTERS.has(file)) {
      const bare = specifier.replace(/^node:/, "").split("/")[0];
      if (specifier.startsWith("node:") || BUILTINS.has(bare)) {
        out.push(`${where} imports the Node built-in ${specifier}, which only the driver importers may`);
      }
      if (file !== WIRE && DRIVER_IMPORTERS.has(`${target}.ts`)) {
        out.push(`${where} imports ${specifier}, which only wire.ts and the other driver importer may`);
      }
    }
    if (specifier.startsWith("@/")) {
      out.push(`${where} imports ${specifier} from Studio`);
    }
    if (specifier.startsWith("@libredb/") && specifier !== SDK && !specifier.startsWith(`${SDK}/`)) {
      out.push(`${where} imports ${specifier}, another package than the SDK`);
    }
  }

  if (DRIVER_IMPORTERS.has(file)) {
    for (const { name, position } of namesOutsideComments(sf)) {
      out.push(`${file}:${line(position)} names ${name}`);
    }
  }
  return out;
}

describe("the real sources", () => {
  const files = filesUnder(SRC);

  test("the guard reads the package's sources, including the Bolt transport and the wire", () => {
    expect(files).toContain(`${SRC}/session.ts`);
    expect(files).toContain(WIRE);
    expect(files).toContain(`${SRC}/bolt-client.ts`);
    expect(files).toContain(`${SRC}/record-values.ts`);
  });

  test("break no rule", () => {
    const found = files.flatMap((file) => violations(file, readFileSync(join(ROOT, file), "utf8")));
    expect(found).toEqual([]);
  });

  test("the two driver importers do import the driver", () => {
    for (const file of DRIVER_IMPORTERS) {
      const sf = ts.createSourceFile(file, readFileSync(join(ROOT, file), "utf8"), ts.ScriptTarget.Latest, true);
      expect(moduleReferences(sf).map((reference) => reference.specifier)).toContain("neo4j-driver-lite");
    }
  });

  test("a missing directory reads as no files", () => {
    expect(filesUnder("src/no-such-directory")).toEqual([]);
  });
});

describe("planted violations fail by name", () => {
  const pure = `${SRC}/sample.ts`;
  const bolt = `${SRC}/bolt-client.ts`;
  const records = `${SRC}/record-values.ts`;

  test.each([
    ["a driver import outside the two files", pure, 'import neo4j from "neo4j-driver-lite";', "neo4j-driver-lite"],
    ["the full driver", `${SRC}/uri.ts`, 'import neo4j from "neo4j-driver";', "neo4j-driver"],
    ["a re-export of the driver", pure, 'export { int } from "neo4j-driver-core";', "neo4j-driver-core"],
    ["a dynamic import of the driver", pure, 'const m = await import("neo4j-driver-lite");', "neo4j-driver-lite"],
    ["a require of the driver", pure, 'const m = require("neo4j-driver-lite");', "neo4j-driver-lite"],
    ["an import-equals of the driver", pure, 'import m = require("neo4j-driver-lite");', "neo4j-driver-lite"],
    ["a type import of the driver", pure, 'type T = import("neo4j-driver-lite").Node;', "neo4j-driver-lite"],
  ])("%s", (_, file, text, named) => {
    const found = violations(file, text);
    expect(found).toHaveLength(1);
    expect(found[0]).toContain(`imports ${named}`);
  });

  test.each([
    ["an alias of Studio", "@/lib/db/providers/stream/acmequeue/client", "from Studio"],
    ["another provider package", "@libredb/provider-redis", "another package than the SDK"],
  ])("a package file importing %s", (_, specifier, phrase) => {
    const found = violations(`${SRC}/uri.ts`, `import x from "${specifier}";`);
    expect(found).toEqual([expect.stringContaining(phrase)]);
  });

  test.each([
    ["node:net", 'import { isIP } from "node:net";', "Node built-in"],
    ["a bare built-in", 'import fs from "fs";', "Node built-in"],
    ["the Bolt client", 'import { createBoltClient } from "./bolt-client";', "only wire.ts"],
    ["the record conversion", 'import type { x } from "./record-values";', "only wire.ts"],
  ])("a file other than the driver importers importing %s", (_, text, phrase) => {
    expect(violations(pure, text)).toEqual([expect.stringContaining(phrase)]);
  });

  test("the driver importers may import Node built-ins and each other, and the wire the Bolt client", () => {
    expect(
      violations(bolt, 'import { createHash } from "node:crypto";\nimport { setOwn } from "./record-values";'),
    ).toEqual([]);
    expect(violations(WIRE, 'export { createBoltClient } from "./bolt-client";')).toEqual([]);
  });

  test("the SDK and the package's own modules are imported freely", () => {
    expect(
      violations(pure, 'import { x } from "./profile";\nimport { y } from "@libredb/provider-sdk/values";'),
    ).toEqual([]);
  });

  test("a module name that is not a plain string", () => {
    expect(violations(pure, "const m = await import(name);")).toEqual([expect.stringContaining("not a plain string")]);
    expect(violations(pure, "const m = require(`neo4j-${x}`);")).toEqual([
      expect.stringContaining("not a plain string"),
    ]);
  });

  test.each([
    ["executeQuery", "driver.executeQuery(text);"],
    ["executeRead", "session.executeRead(work);"],
    ["executeWrite", "const { executeWrite } = session;"],
    ["beginTransaction", 'session["beginTransaction"]();'],
    ["logging", "neo4j.driver(uri, auth, { logging: neo4j.logging.console('debug') });"],
    ["resolver", "const config = { resolver: (a: string) => [a] };"],
  ])("the driver importers naming %s", (name, text) => {
    for (const file of [bolt, records]) {
      expect(violations(file, text).some((found) => found.endsWith(`names ${name}`))).toBe(true);
    }
  });

  test("a banned name in a comment is not a violation, and other files may say it", () => {
    expect(violations(bolt, "// never executeQuery\n/* nor beginTransaction */\nconst a = 1;")).toEqual([]);
    expect(violations(pure, 'const word = "executeQuery";')).toEqual([]);
  });
});
