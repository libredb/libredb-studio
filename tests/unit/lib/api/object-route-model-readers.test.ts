/**
 * The object routes read an engine's object model from the session they read through, never from a built provider's
 * capabilities.
 *
 * Every call of a member named `getCapabilities` in the object routes' helpers (src/lib/api/object-route.ts), the tree
 * facade (src/lib/api/object-tree.ts), the source facade (src/lib/api/object-source.ts), the container walk
 * (src/lib/db/container-walk.ts) and every route under src/app/api/db/objects is found with the TypeScript parser, so a
 * comment or a string that names the member is not a call. None is allowed: the edit routes' calls, the last, left with
 * their legacy provider arm in M18a (#3204), and a new call anywhere fails here by file. Files are read with `path.join` and parsed whole, so no platform's path
 * separator or line ending reaches the census.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import * as ts from "typescript/ast";
import { parseSources, type SourceText } from "../../../../scripts/typescript-syntax.mjs";

const ROOT = path.resolve(import.meta.dir, "../../../..");
const ROUTES = path.join("src", "app", "api", "db", "objects");

/** Every file the census reads, by its path from the repository root with forward slashes. */
function censusFiles(): string[] {
  const routes = readdirSync(path.join(ROOT, ROUTES), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => [ROUTES, entry.name, "route.ts"].join("/").split(path.sep).join("/"));
  return [
    "src/lib/api/object-route.ts",
    "src/lib/api/object-source.ts",
    "src/lib/api/object-tree.ts",
    "src/lib/db/container-walk.ts",
    ...routes.sort(),
  ];
}

/** How many calls of a member named `getCapabilities` each of `sources` holds, comments and strings not read. */
async function capabilityCalls(sources: readonly SourceText[]): Promise<number[]> {
  return (await parseSources(sources)).map(fileCapabilityCalls);
}

/** How many calls of a member named `getCapabilities` one parsed file holds. */
function fileCapabilityCalls(source: ts.SourceFile): number {
  let calls = 0;
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const name = ts.isPropertyAccessExpression(callee)
        ? callee.name.text
        : ts.isElementAccessExpression(callee) && ts.isStringLiteral(callee.argumentExpression)
          ? callee.argumentExpression.text
          : ts.isIdentifier(callee)
            ? callee.text
            : undefined;
      if (name === "getCapabilities") calls += 1;
    }
    node.forEachChild(visit);
  };
  visit(source);
  return calls;
}

describe("the object routes' model readers", () => {
  test("no object route or its helpers reads a provider's capabilities", async () => {
    const files = censusFiles();
    const counts = await capabilityCalls(
      files.map((file) => ({ path: file, text: readFileSync(path.join(ROOT, file), "utf8") })),
    );
    const found = Object.fromEntries(
      files.flatMap((file, index) => {
        const calls = counts[index];
        return calls === 0 ? [] : [[file, calls]];
      }),
    );

    expect(found).toEqual({});
    // Vacuity: the census reads every route the object routes are, the source route and both edit routes among them.
    expect(files).toEqual(
      expect.arrayContaining([
        "src/app/api/db/objects/list/route.ts",
        "src/app/api/db/objects/source/route.ts",
        "src/app/api/db/objects/edit-plan/route.ts",
        "src/lib/api/object-source.ts",
      ]),
    );
    expect(files.length).toBeGreaterThan(9);
  });

  test("a planted call is found in every spelling, and a comment or a string naming the member is not a call", async () => {
    const planted = [
      "provider.getCapabilities();",
      "tree.provider.getCapabilities().objectKinds;",
      'provider["getCapabilities"]();',
      "const { getCapabilities } = provider; getCapabilities();",
    ];
    const named = [
      "// provider.getCapabilities() is read by the edit routes",
      "/** `provider.getCapabilities()` */",
      'const text = "provider.getCapabilities()";',
      "const member = provider.getCapabilities;",
    ];

    expect(await capabilityCalls(planted.map((text) => ({ path: "planted.ts", text })))).toEqual([1, 1, 1, 1]);
    expect(await capabilityCalls(named.map((text) => ({ path: "named.ts", text })))).toEqual([0, 0, 0, 0]);
  });
});
