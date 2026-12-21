import { describe, test, expect } from "bun:test";
import * as fs from "fs";
import * as path from "path";
import * as ts from "typescript/ast";
import { parseSources, type SourceText } from "../../../scripts/typescript-syntax.mjs";
import { platformTimeoutMs } from "../../helpers/platform-timeout";

/**
 * `containerPathShapes`, read in one place (#1147). The census of each shipped type-id's declared value against its
 * provider's calls of `assertContainerPathShape` read the legacy providers and their census modules, which went with
 * the last legacy engine in M18a (#3204); a package's container path shapes are its object model declaration's.
 */

// Anchored to this file rather than to `process.cwd()`, because a runner that launched this
// file from anywhere but the repository root would otherwise read nothing.
const ROOT = path.resolve(import.meta.dir, "../../..");
const SRC = path.join(ROOT, "src");
const FIELD = "containerPathShapes";

/** `path.relative` spells the separator by HOST; the pinned list below is POSIX-spelled. */
const repoRelative = (file: string): string => path.relative(ROOT, file).split(path.sep).join("/");

/**
 * The extensions the scan reads: `.ts`, `.tsx` and `.js`, which are the script extensions src/
 * holds (`.js` for `src/exports/index.js`). src/ holds no `.mjs`, `.cjs`, `.mts` or `.cts` file,
 * so none of those is scanned; a first one needs adding here.
 */
const SCANNED_EXTENSIONS = [".ts", ".tsx", ".js"] as const;

function sourceFiles(dir: string): string[] {
  const found: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) found.push(...sourceFiles(full));
    else if (SCANNED_EXTENSIONS.some((extension) => entry.name.endsWith(extension))) found.push(full);
  }
  return found;
}

/**
 * How many times this source READS the field, in any spelling.
 *
 * Parsed rather than scanned, so comments are trivia and never count. A read is a property
 * access by that name, a destructuring that binds it (renamed or not), or the name as a string
 * outside a type position and outside a quoted declaration key; the last covers an element
 * access, an `in` test, `Object.hasOwn` and `Reflect.get`, and it counts an element access
 * through its argument so nothing is counted twice. A destructuring ASSIGNMENT reads it too, in
 * all three spellings (`({ containerPathShapes: x } = c)`, `({ containerPathShapes } = c)` and the
 * quoted key), so an object literal's key counts when that literal is an assignment target. The
 * interface member in `types.ts` and the `containerPathShapes:` keys of the providers' literals
 * are declarations, not reads. It reads the files `SCANNED_EXTENSIONS` names, and no other.
 */
async function countReads(file: string, source: string): Promise<number> {
  const [reads] = await countReadsOf([{ path: file, text: source }]);
  return reads;
}

/** How many times each of `sources` reads the field, as `countReads` counts, in their order, from one parse. */
async function countReadsOf(sources: readonly SourceText[]): Promise<number[]> {
  const kind = (file: string) =>
    file.endsWith(".tsx") ? ts.ScriptKind.TSX : file.endsWith(".js") ? ts.ScriptKind.JS : ts.ScriptKind.TS;
  const parsed = await parseSources(sources.map((source) => ({ ...source, kind: kind(source.path) })));
  return parsed.map(countReadsIn);
}

/** How many times one parsed source reads the field. */
function countReadsIn(sourceFile: ts.SourceFile): number {
  let reads = 0;
  const visit = (node: ts.Node): void => {
    if (ts.isPropertyAccessExpression(node) && node.name.text === FIELD) reads += 1;
    // A hole in an array binding pattern is a binding element with no name, and binds nothing.
    else if (ts.isBindingElement(node) && node.name !== undefined) {
      const key = node.propertyName ?? node.name;
      if (ts.isIdentifier(key) && key.text === FIELD) reads += 1;
      else if (ts.isStringLiteral(key) && key.text === FIELD) reads += 1;
    } else if (
      (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) &&
      ts.isObjectLiteralExpression(node.parent) &&
      isAssignmentTarget(node.parent)
    ) {
      if ((ts.isIdentifier(node.name) || ts.isStringLiteral(node.name)) && node.name.text === FIELD) reads += 1;
    } else if ((ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) && node.text === FIELD) {
      const parent = node.parent;
      const typePosition = ts.isLiteralTypeNode(parent);
      const declarationKey =
        (ts.isPropertyAssignment(parent) ||
          ts.isPropertySignatureDeclaration(parent) ||
          ts.isPropertyDeclaration(parent)) &&
        parent.name === node;
      // A quoted destructuring key is counted once, by its binding element above.
      const bindingKey = ts.isBindingElement(parent) && parent.propertyName === node;
      if (!typePosition && !declarationKey && !bindingKey) reads += 1;
    }
    node.forEachChild(visit);
  };
  visit(sourceFile);
  return reads;
}

/** Whether this literal is the target of a destructuring assignment, however deeply nested. */
function isAssignmentTarget(literal: ts.ObjectLiteralExpression | ts.ArrayLiteralExpression): boolean {
  let child: ts.Node = literal;
  let parent = literal.parent;
  while (ts.isParenthesizedExpression(parent)) {
    child = parent;
    parent = parent.parent;
  }
  if (ts.isBinaryExpression(parent))
    return parent.operatorToken.kind === ts.SyntaxKind.EqualsToken && parent.left === child;
  if (ts.isForOfStatement(parent) || ts.isForInStatement(parent)) return parent.initializer === child;
  if (ts.isArrayLiteralExpression(parent)) return isAssignmentTarget(parent);
  if (ts.isPropertyAssignment(parent) && parent.initializer === child && ts.isObjectLiteralExpression(parent.parent)) {
    return isAssignmentTarget(parent.parent);
  }
  return false;
}

describe("the declaration has one reader (#1147)", () => {
  test("the detector counts every spelling of a read, and nothing that is not one", async () => {
    const reads = [
      "const a = c.containerPathShapes;",
      "const b = c?.containerPathShapes;",
      'const e = c["containerPathShapes"];',
      'const f = "containerPathShapes" in c;',
      'const g = Object.hasOwn(c, "containerPathShapes");',
      "const h = Reflect.get(c, `containerPathShapes`);",
      "const { containerPathShapes } = c;",
      "const { containerPathShapes: renamed } = c;",
      'const { "containerPathShapes": quoted } = c;',
      "({ containerPathShapes: assigned } = c);",
      "({ containerPathShapes } = c);",
      '({ "containerPathShapes": quotedAssigned } = c);',
    ].join("\n");
    expect(await countReads("reads.ts", reads)).toBe(12);

    const nonReads = [
      'type P = ProviderCapabilities["containerPathShapes"];',
      'const d = { containerPathShapes: "exact" };',
      'const q = { "containerPathShapes": "exact" };',
      "const s = { containerPathShapes };",
      "x = { containerPathShapes: y };",
      'interface X { containerPathShapes?: "exact" }',
      "// c.containerPathShapes",
    ].join("\n");
    expect(await countReads("non-reads.ts", nonReads)).toBe(0);
  });

  // It parses every file under src/ with the TypeScript compiler, so it grows with the tree: 2.3 s for this whole file
  // on linux-x64, and this one test took 5.1 s on macos-latest (CI job 114799679624), past bun's 5 s default.
  test(
    "object-kinds.ts is the only file under src/ that reads the field to decide on it, and it reads it once, beside the projections that copy it, the legacy bridge's, the agent's engine view and the record's capabilities",
    async () => {
      const readers: Array<[string, number]> = [];
      const files = sourceFiles(SRC);
      const counts = await countReadsOf(files.map((file) => ({ path: file, text: fs.readFileSync(file, "utf8") })));
      for (const [index, file] of files.entries()) {
        const count = counts[index];
        if (count > 0) readers.push([repoRelative(file), count]);
      }
      // `readdirSync` answers in the file system's own order, so the pin is compared sorted.
      readers.sort(([a], [b]) => a.localeCompare(b));
      expect(readers).toEqual([
        // The agent's engine view (`agentEngineDeclarations`) copies a provider package's declared model member into
        // the view the agent's tools hand to object-kinds.ts, and decides nothing on it: one read for the copy.
        ["src/lib/agent/engine-view.ts", 1],
        // The record's capabilities (`recordCapabilities`) copy a declared model's member into the capability form,
        // `exact` left out as the absence `acceptedContainerShapes()` reads as `exact`, and decide nothing on it: one
        // read for the copy.
        ["src/lib/db/client-capabilities.ts", 1],
        ["src/lib/db/object-kinds.ts", 1],
      ]);
    },
    platformTimeoutMs(40_000),
  );
});
