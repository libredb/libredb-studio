import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import * as ts from "typescript/ast";
import { parseSources } from "../../../scripts/typescript-syntax.mjs";

/**
 * MCP's schema reads go through the host core's tree call.
 *
 * inspect_schema's container listings, relation listings and descriptions, and the database choice's listing, are each
 * one host core tree call on MCP's object tree (`mcpTargetTree` in src/lib/mcp/tools/read-query-limits.ts, on a
 * provider package's read-only metadata session), under the call's deadline and the request's signal. A provider's tree member called by an MCP module would be a read the host
 * neither bounds nor logs, so no MCP module calls one on anything but an object tree: a name the same function binds to
 * `mcpTargetTree(...)`, or a parameter typed `ObjectTree`. The within-call facade (`objectTreeWithinCall` in
 * src/lib/api/object-tree.ts) serves any call with one deadline, and each of its callers is listed below with its
 * reason (`WITHIN_CALL_CALLERS`). `mcpTargetTree` is called only by inspect_schema's package path (`packageTree`), so
 * no other path builds a tree on MCP's deadline.
 *
 * Both scans read the TypeScript syntax tree, so a comment or a docblock that names a member is never a finding, and a
 * finding names its file and its innermost declaration.
 */

const ROOT = join(import.meta.dir, "..", "..", "..");
const MCP_SOURCES = join("src", "lib", "mcp");
const SOURCE_ROOTS = ["src", join("vscode-extension", "src")];
/** The provider members a tree read answers, the ones the host core's tree call serves. */
const TREE_MEMBERS = new Set(["listContainers", "countObjects", "listObjects", "describeObject", "describeObjects"]);

function sourceFiles(directory: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(join(ROOT, directory))) {
    const path = join(directory, entry);
    if (statSync(join(ROOT, path)).isDirectory()) {
      if (entry !== "node_modules") found.push(...sourceFiles(path));
    } else if (/\.(ts|tsx|mts|cts)$/.test(entry) && !entry.endsWith(".d.ts")) {
      found.push(path);
    }
  }
  return found;
}

/** The trees of the given files, in their order, each read from the disk unless its text is given. */
function parse(files: readonly { file: string; text?: string }[]): Promise<ts.SourceFile[]> {
  return parseSources(
    files.map(({ file, text = readFileSync(join(ROOT, file), "utf8") }) => ({
      path: file,
      text,
      kind: file.endsWith(".tsx") ? ts.ScriptKind.TSX : undefined,
    })),
  );
}

function visit(node: ts.Node, each: (node: ts.Node) => void): void {
  each(node);
  node.forEachChild((child) => visit(child, each));
}

/** The name of the innermost function around `node`, or the file's top level. */
function enclosingDeclaration(node: ts.Node): string {
  for (let at: ts.Node | undefined = node.parent; at !== undefined; at = at.parent) {
    if ((ts.isFunctionDeclaration(at) || ts.isMethodDeclaration(at)) && at.name !== undefined) {
      return at.name.getText();
    }
    if (
      ts.isVariableDeclaration(at) &&
      ts.isIdentifier(at.name) &&
      at.initializer !== undefined &&
      (ts.isArrowFunction(at.initializer) || ts.isFunctionExpression(at.initializer))
    ) {
      return at.name.text;
    }
  }
  return "(top level)";
}

/** Whether `node` is a call of the function named `name`. */
function callsFunction(node: ts.Node, name: string): node is ts.CallExpression {
  return ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === name;
}

/**
 * Whether `name`, read inside `node`, is an object tree: a parameter of a function around it typed `ObjectTree`, or a
 * name a function around it binds to `mcpTargetTree(...)`.
 */
function isObjectTree(node: ts.Node, name: string): boolean {
  for (let at: ts.Node | undefined = node.parent; at !== undefined; at = at.parent) {
    // A JSDoc signature is a tree node only in JavaScript, which the scan does not read.
    if (!ts.isFunctionLike(at) || ts.isJSDocSignature(at)) continue;
    const typed = at.parameters.some(
      (parameter) =>
        ts.isIdentifier(parameter.name) && parameter.name.text === name && parameter.type?.getText() === "ObjectTree",
    );
    if (typed) return true;
    let bound = false;
    visit(at, (inside) => {
      if (
        ts.isVariableDeclaration(inside) &&
        ts.isIdentifier(inside.name) &&
        inside.name.text === name &&
        inside.initializer !== undefined &&
        callsFunction(inside.initializer, "mcpTargetTree")
      ) {
        bound = true;
      }
    });
    if (bound) return true;
  }
  return false;
}

/** Every call of a tree member in `files` on a receiver that is not an object tree, as `file: declaration: call`. */
async function untreedReads(files: readonly string[]): Promise<string[]> {
  const sources = await parse(files.map((file) => ({ file })));
  return files.flatMap((file, index) => fileUntreedReads(file, sources[index]));
}

/** Every call of a tree member in one parsed file on a receiver that is not an object tree. */
function fileUntreedReads(file: string, source: ts.SourceFile): string[] {
  const found: string[] = [];
  visit(source, (node) => {
    if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return;
    const { expression: receiver, name } = node.expression;
    if (!TREE_MEMBERS.has(name.text)) return;
    if (ts.isIdentifier(receiver) && isObjectTree(node, receiver.text)) return;
    found.push(`${file}: ${enclosingDeclaration(node)}: ${receiver.getText()}.${name.text}`);
  });
  return found;
}

/**
 * Every call of the function named `name` across Studio's sources, as `file: declaration`. Only a file whose text holds
 * the name can call it, so the rest are never parsed.
 */
async function callersOf(name: string): Promise<string[]> {
  const found: string[] = [];
  const naming = SOURCE_ROOTS.flatMap(sourceFiles)
    .map((file) => ({ file, text: readFileSync(join(ROOT, file), "utf8") }))
    .filter(({ text }) => text.includes(name));
  const sources = await parse(naming);
  for (const [index, { file }] of naming.entries()) {
    visit(sources[index], (node) => {
      if (callsFunction(node, name)) found.push(`${file}: ${enclosingDeclaration(node)}`);
    });
  }
  return found.sort();
}

/** Every caller of `objectTreeWithinCall`, as `callersOf` names it, with the one deadline its reads share. */
const WITHIN_CALL_CALLERS: Readonly<Record<string, string>> = {
  [`${join("src", "lib", "api", "connection-containers.ts")}: list`]:
    "lists the names a typed connection can open, once, under the budget its open and its listing share",
  [`${join(MCP_SOURCES, "tools", "read-query-limits.ts")}: mcpTargetTree`]:
    "reads MCP's object tree under the call's start plus timeout_ms",
};

describe("MCP's schema reads", () => {
  test("no MCP module calls a provider's tree member: the schema reads go through the host core's tree call", async () => {
    expect(await untreedReads(sourceFiles(MCP_SOURCES))).toEqual([]);
  });

  test("objectTreeWithinCall is called only by its listed callers, and MCP's target tree only by inspect_schema", async () => {
    expect(await callersOf("objectTreeWithinCall")).toEqual(Object.keys(WITHIN_CALL_CALLERS).sort());
    expect(await callersOf("mcpTargetTree")).toEqual([
      `${join(MCP_SOURCES, "tools", "inspect-schema.ts")}: packageTree`,
    ]);
  });
});
