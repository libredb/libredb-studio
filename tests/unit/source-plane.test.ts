/**
 * Tests resolve source.
 *
 * A test that imports a built artifact proves the build, not the code, and passes against a stale dist. So no test
 * under `tests/` names a `dist/` path or the root package (`@libredb/studio`, whose exports are `dist/`).
 * `bun run lib:load` (scripts/check-lib-load.mjs) is the only path through a built artifact; the SDK and the bundled
 * packages are read as installed.
 *
 * Out of scope, by design: `e2e/`, since Playwright drives a built server; `vscode-extension/test`, which its own
 * suite reads; and a computed specifier in a test, which cannot be read without running it.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { builtArtifactImports } from "../helpers/source-plane";

const REPOSITORY_ROOT = path.resolve(import.meta.dir, "../..");

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

/** A throwaway root named like the repository's package, holding the given files. */
function plantedRoot(files: Record<string, string>): string {
  const root = mkdtempSync(path.join(tmpdir(), "source-plane-"));
  roots.push(root);
  const all = { "package.json": JSON.stringify({ name: "@libredb/studio" }), ...files };
  for (const [file, content] of Object.entries(all)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), content);
  }
  return root;
}

describe("tests import no built artifact", () => {
  test("fails a root test that imports the root's dist/", async () => {
    const root = plantedRoot({ "tests/unit/a.test.ts": 'import { x } from "../../dist/index.mjs";\n' });

    expect(await builtArtifactImports(root)).toEqual([
      expect.stringMatching(/^tests\/unit\/a\.test\.ts imports "\.\.\/\.\.\/dist\/index\.mjs"/),
    ]);
  });

  test("fails the root package by name", async () => {
    const root = plantedRoot({
      "tests/unit/a.test.ts": 'import "@libredb/studio";\nimport "@libredb/studio/types";\n',
    });

    expect(await builtArtifactImports(root)).toEqual([
      expect.stringContaining('tests/unit/a.test.ts imports "@libredb/studio"'),
      expect.stringContaining('tests/unit/a.test.ts imports "@libredb/studio/types"'),
    ]);
  });

  test("passes a third-party dist/ subpath and dist text inside a template literal", async () => {
    const root = plantedRoot({
      "tests/unit/a.test.ts": 'import "@xyflow/react/dist/style.css";\nconst text = `import "../../dist/index.mjs"`;\n',
    });

    expect(await builtArtifactImports(root)).toEqual([]);
  });

  test("the repository keeps the rule", async () => {
    expect(await builtArtifactImports(REPOSITORY_ROOT)).toEqual([]);
  });
});
