import { describe, test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dir, "../../..");

/**
 * Modules the connection dialog runs in the browser and the seed loader runs on the server, or that the VS Code
 * extension's results webview bundles, so they may import nothing but types: no React, no icon, no Node built-in, and
 * not endpoint.ts, which imports node:net.
 */
const BROWSER_SAFE_MODULES: readonly string[] = [
  "src/lib/connection-host-uri.ts",
  "src/lib/db/credential-warnings.ts",
  "src/lib/results/append-page.ts",
];

/** Each line of `file` that starts an import. */
const importLines = (file: string): string[] =>
  readFileSync(path.join(ROOT, file), "utf8")
    .split("\n")
    .filter((line) => line.startsWith("import "));

describe("browser-safe modules import types only", () => {
  test.each(BROWSER_SAFE_MODULES)("%s imports nothing but types from @/lib/types", (file) => {
    for (const line of importLines(file)) expect(line).toMatch(/^import type \{[^}]+\} from "@\/lib\/types";$/);
    expect(readFileSync(path.join(ROOT, file), "utf8")).not.toMatch(/\brequire\(|\bimport\(/);
  });

  test("the modules' imports are read: some module imports a type", () => {
    expect(BROWSER_SAFE_MODULES.flatMap(importLines).length).toBeGreaterThan(0);
  });
});
