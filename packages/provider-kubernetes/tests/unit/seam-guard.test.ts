/**
 * The package's seams, held over every module under src/: no module reads the process's environment. The two operator
 * switches reach the package only through the open's declared environment (`ctx.env`, env-switches.ts), which reads
 * only what the manifest's `runtime.env` declares, so every setting the package reads is listable before its code
 * runs.
 *
 * A module reads the process's environment through the global `process`, `globalThis.process` (by name or by a
 * string key), `Bun.env`, `import.meta.env`, or an import of `process` or `node:process`, so each is refused wherever
 * it occurs in code: comments and strings are not read, since the TypeScript parser reads the source. The rule is
 * proven both ways: the real sources pass, and each form, planted in a copy of a real module's text, fails by name.
 *
 * Two more seams are held the same way. src/client.ts is the one module that builds the transport and sends a request
 * on it, after the request policy admitted the final method, path and query, so no other module reaches the wire. And
 * every module imports only the SDK's entries, yaml, `node:net` (the loopback check) and the package's own modules: no
 * file system, no other Node built-in, and nothing of Studio's tree.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";

const ROOT = join(import.meta.dir, "..", "..");
const SOURCE = join(ROOT, "src");

/** Every TypeScript module under src/, relative to the package with `/` separators, in a stable order. */
function modules(): string[] {
  const found: string[] = [];
  const walk = (directory: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith(".ts")) found.push(relative(ROOT, path).split("\\").join("/"));
    }
  };
  walk(SOURCE);
  return found.sort();
}

/** Each read of the process's environment in `text`, worded with what was read; empty for none. */
function environmentReads(name: string, text: string): string[] {
  const source = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const reads: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isIdentifier(node) && node.text === "process") {
      const parent = node.parent;
      const isMemberName =
        (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
        (ts.isPropertyAssignment(parent) && parent.name === node) ||
        (ts.isPropertySignature(parent) && parent.name === node);
      if (!isMemberName) reads.push("the global process");
    }
    if (
      ts.isIdentifier(node) &&
      node.text === "globalThis" &&
      ((ts.isPropertyAccessExpression(node.parent) && node.parent.name.text === "process") ||
        (ts.isElementAccessExpression(node.parent) &&
          ts.isStringLiteralLike(node.parent.argumentExpression) &&
          node.parent.argumentExpression.text === "process"))
    )
      reads.push("globalThis.process");
    if (ts.isPropertyAccessExpression(node) && node.name.text === "env") {
      const target = node.expression;
      if (ts.isIdentifier(target) && target.text === "Bun") reads.push("Bun.env");
      if (ts.isMetaProperty(target) && target.keywordToken === ts.SyntaxKind.ImportKeyword)
        reads.push("import.meta.env");
    }
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier !== undefined &&
      ts.isStringLiteral(node.moduleSpecifier) &&
      ["process", "node:process"].includes(node.moduleSpecifier.text)
    )
      reads.push(`an import of ${node.moduleSpecifier.text}`);
    if (
      ts.isCallExpression(node) &&
      node.arguments.length === 1 &&
      ts.isStringLiteral(node.arguments[0] as ts.Node) &&
      ["process", "node:process"].includes((node.arguments[0] as ts.StringLiteral).text) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === "require"))
    )
      reads.push(`an import of ${(node.arguments[0] as ts.StringLiteral).text}`);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return reads;
}

describe("the declared environment", () => {
  test("the sweep reads every module, the operator switches' reader among them", () => {
    const found = modules();
    expect(found).toContain("src/env-switches.ts");
    expect(found).toContain("src/connection-options.ts");
    expect(found.length).toBeGreaterThan(10);
  });

  test("no module reads the process's environment: the switches come through the open's declared environment alone", () => {
    const offenders = modules().flatMap((file) =>
      environmentReads(file, readFileSync(join(ROOT, file), "utf8")).map((read) => `${file}: ${read}`),
    );
    expect(offenders).toEqual([]);
  });

  test.each([
    ["process.env[name]", "the global process"],
    ['process["env"]', "the global process"],
    ["Bun.env[name]", "Bun.env"],
    ["import.meta.env[name]", "import.meta.env"],
    ["globalThis.process.env[name]", "globalThis.process"],
    ['globalThis["process"].env[name]', "globalThis.process"],
  ])("a read through %s, planted in the switches' reader, is refused by name", (expression, worded) => {
    const real = readFileSync(join(SOURCE, "env-switches.ts"), "utf8");
    expect(environmentReads("env-switches.ts", real)).toEqual([]);
    const planted = `${real}\nexport const planted = (name: string) => ${expression};\n`;
    expect(environmentReads("env-switches.ts", planted)).toEqual([worded]);
  });

  test("an import of the process module, in any form, is refused by name", () => {
    for (const [line, worded] of [
      ['import { env } from "node:process";', "an import of node:process"],
      ['import process from "process";', "an import of process"],
      ['export { env } from "node:process";', "an import of node:process"],
      ['const loaded = require("process");', "an import of process"],
      ['const loaded = import("node:process");', "an import of node:process"],
    ] as const)
      expect(environmentReads("planted.ts", line)).toContain(worded);
    // A comment or a string that names the process's environment is no read of it.
    expect(environmentReads("planted.ts", '// process.env\nconst text = "process.env";')).toEqual([]);
  });
});

/** Each place in `text` that builds a transport or sends a request on one, worded; empty for none. */
function wireReaches(name: string, text: string): string[] {
  const source = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const reaches: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isIdentifier(node) && node.text === "createTextTransport") reaches.push("the SDK's text transport");
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const member = node.expression.name.text;
      if (member === "createTransport") reaches.push("a transport factory's call");
      if (member === "request") reaches.push("a request on a transport");
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return reaches;
}

/** The SDK's entries, the one driver and the one Node built-in a module may import. */
const ALLOWED_IMPORTS = /^(@libredb\/provider-sdk\/[a-z-]+|yaml|node:net)$/;

/** Each import of `text`, a module at `file` under the package, that reaches outside what the rule admits. */
function outsideImports(file: string, text: string): string[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const found: string[] = [];
  const check = (specifier: string) => {
    if (specifier.startsWith(".")) {
      const target = relative(ROOT, join(ROOT, file, "..", specifier))
        .split("\\")
        .join("/");
      if (target.startsWith("..") || !(target.startsWith("src/") || target === "libredb-provider.json"))
        found.push(specifier);
    } else if (!ALLOWED_IMPORTS.test(specifier)) found.push(specifier);
  };
  const visit = (node: ts.Node) => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier !== undefined &&
      ts.isStringLiteral(node.moduleSpecifier)
    )
      check(node.moduleSpecifier.text);
    if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      ts.isStringLiteral(node.arguments[0] as ts.Node)
    )
      check((node.arguments[0] as ts.StringLiteral).text);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

describe("the wire and the imports", () => {
  test("only src/client.ts builds the transport and sends a request on it", () => {
    const reaches = modules().flatMap((file) =>
      wireReaches(file, readFileSync(join(ROOT, file), "utf8")).map((reach) => `${file}: ${reach}`),
    );
    expect(reaches).toEqual([
      "src/client.ts: the SDK's text transport",
      "src/client.ts: the SDK's text transport",
      "src/client.ts: a transport factory's call",
      "src/client.ts: a request on a transport",
    ]);
  });

  test("a transport built or a request sent in another module, planted in the record, is refused by name", () => {
    const real = readFileSync(join(SOURCE, "provider.ts"), "utf8");
    expect(wireReaches("provider.ts", real)).toEqual([]);
    expect(wireReaches("provider.ts", `${real}\nconst planted = (seams: any) => seams.createTransport({});\n`)).toEqual(
      ["a transport factory's call"],
    );
    expect(wireReaches("provider.ts", `${real}\nconst planted = (wire: any) => wire.request({});\n`)).toEqual([
      "a request on a transport",
    ]);
  });

  test("every module imports the SDK, yaml, node:net and the package's own modules alone", () => {
    const outside = modules().flatMap((file) =>
      outsideImports(file, readFileSync(join(ROOT, file), "utf8")).map((specifier) => `${file}: ${specifier}`),
    );
    expect(outside).toEqual([]);
  });

  test("an import of the file system, of Studio's core or of a file outside the package is refused by name", () => {
    for (const line of [
      'import { readFileSync } from "node:fs";',
      'import { readFile } from "fs/promises";',
      'import { QueryError } from "@/lib/db/errors";',
      'import { run } from "../../../src/lib/db/factory";',
      'const loaded = import("node:child_process");',
    ])
      expect(outsideImports("src/planted.ts", line)).toHaveLength(1);
    expect(outsideImports("src/console/planted.ts", 'import { parseKubectl } from "../parse";')).toEqual([]);
    expect(outsideImports("src/planted.ts", 'import manifest from "../libredb-provider.json";')).toEqual([]);
  });
});
