/**
 * An object's stored bytes leave Studio through one route, and a file reaches a store through one other.
 *
 * `objectContent` (src/lib/api/object-content.ts) is the only caller of the host core's `contentCall`, and the content
 * route (`POST /api/db/objects/content`) is the only caller of `objectContent`. The agent and MCP have no way to the
 * bytes: a file is no answer of either, and what a file holds passes no masking. `objectUpload`
 * (src/lib/api/object-upload.ts), the core's `uploadCall` and the upload route (`POST /api/db/objects/upload`) stand the
 * same way: the agent and MCP put no file anywhere. A new caller of any of the names fails here by file, and is a
 * decision to write down in the route's docblock.
 *
 * Every identifier and every string literal spelled as one of the names is found with the TypeScript parser, so an alias
 * at an import, a destructured member and a bracketed name count, and a comment does not.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import * as ts from "typescript/ast";
import { parseSources, type SourceText } from "../../../../scripts/typescript-syntax.mjs";

const ROOT = path.resolve(import.meta.dir, "../../../..");
const NAMES = ["objectContent", "contentCall", "objectUpload", "uploadCall"] as const;

/** Every TypeScript source of Studio and its extension, by its path from the repository root with forward slashes. */
function studioSources(): SourceText[] {
  return ["src", "vscode-extension/src"].flatMap((root) =>
    readdirSync(path.join(ROOT, root), { recursive: true, encoding: "utf8" })
      .filter((file) => /\.(ts|tsx|mts|cts)$/.test(file))
      .map((file) => ({
        path: `${root}/${file.split(path.sep).join("/")}`,
        text: readFileSync(path.join(ROOT, root, file), "utf8"),
      })),
  );
}

/** The files of `sources` whose code spells `name`, comments not read. */
async function filesNaming(name: string, sources: readonly SourceText[]): Promise<string[]> {
  const candidates = sources.filter(({ text }) => text.includes(name));
  const parsed = await parseSources(
    candidates.map((source) => ({
      ...source,
      kind: source.path.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    })),
  );
  return candidates
    .filter((_, index) => names(parsed[index] as ts.SourceFile, name))
    .map((source) => source.path)
    .sort();
}

/** Whether an identifier or a string literal anywhere in `node` is spelled `name`. */
function names(node: ts.Node, name: string): boolean {
  if ((ts.isIdentifier(node) || ts.isStringLiteralLikeNode(node)) && node.text === name) return true;
  let found = false;
  node.forEachChild((child) => {
    found ||= names(child, name);
  });
  return found;
}

describe("the callers of an object's content and of its upload", () => {
  test("each route alone reads its facade, and the facade alone calls the host core", async () => {
    const sources = studioSources();
    const found = await Promise.all(NAMES.map((name) => filesNaming(name, sources)));
    expect(Object.fromEntries(NAMES.map((name, index) => [name, found[index]]))).toEqual({
      objectContent: ["src/app/api/db/objects/content/route.ts", "src/lib/api/object-content.ts"],
      contentCall: [
        "src/lib/api/object-content.ts",
        "src/lib/provider-host/core/host-core.ts",
        "src/lib/provider-host/core/objects.ts",
      ],
      // src/lib/db/types.ts names the write path of the same spelling, and calls nothing.
      objectUpload: ["src/app/api/db/objects/upload/route.ts", "src/lib/api/object-upload.ts", "src/lib/db/types.ts"],
      uploadCall: [
        "src/lib/api/object-upload.ts",
        "src/lib/provider-host/core/host-core.ts",
        "src/lib/provider-host/core/objects.ts",
      ],
    });
    // Vacuity: the scan reads the agent's and MCP's sources, which name neither.
    for (const root of ["src/lib/agent/", "src/lib/mcp/", "src/app/api/agent/", "src/app/api/mcp/"]) {
      expect(sources.some((source) => source.path.startsWith(root))).toBe(true);
    }
  });

  test("the scan finds each way to name one, and not a comment", async () => {
    const planted = [
      "import { objectContent as read } from '@/lib/api/object-content';",
      "const { objectContent } = await import('@/lib/api/object-content');",
      "(await import('@/lib/api/object-content'))['objectContent'](target);",
      "content.objectContent(target);",
    ];
    const plain = ["// objectContent", "/* objectContent */ const objectContents = 1;", "`objectContents`;"];
    const files = [...planted, ...plain].map((text, index) => ({ path: `planted-${index}.ts`, text }));
    expect(await filesNaming("objectContent", files)).toEqual(planted.map((_, index) => `planted-${index}.ts`));
  });
});
