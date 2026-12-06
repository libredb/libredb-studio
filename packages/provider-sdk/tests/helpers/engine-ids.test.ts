/**
 * The engine ids the SDK's "names no engine" guards read (`engineIds` in engine-ids.ts): every legacy declaration's
 * base name and every engine a provider package's manifest declares, so a package serving several type-ids has each
 * of them guarded. The root is planted in a temporary directory, since an SDK test imports nothing from the
 * repository's tests/.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { engineIds } from "./engine-ids";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** A temporary root holding each of `files` (a repository-relative POSIX path to its text). */
function planted(files: Readonly<Record<string, string>>): string {
  const root = mkdtempSync(path.join(tmpdir(), "engine-ids-"));
  roots.push(root);
  for (const [file, text] of Object.entries(files)) {
    const target = path.join(root, ...file.split("/"));
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, text);
  }
  return root;
}

test("engine ids are the declarations and every engine a provider package's manifest declares", () => {
  const root = planted({
    "src/lib/db/engine-declarations/gamma.json": "{}\n",
    "packages/provider-sdk/package.json": "{}\n",
    "packages/provider-alpha/package.json": "{}\n",
    "packages/provider-alpha/libredb-provider.json": `${JSON.stringify({ engines: [{ id: "alpha" }, { id: "beta" }] })}\n`,
  });

  expect(engineIds(root)).toEqual(new Set(["gamma", "alpha", "beta"]));
});

test("a root with no declaration directory reads its package engines alone", () => {
  // Git keeps no empty directory, so a checkout holds no src/lib/db/engine-declarations once no engine is declared there.
  const root = planted({
    "packages/provider-sdk/package.json": "{}\n",
    "packages/provider-alpha/package.json": "{}\n",
    "packages/provider-alpha/libredb-provider.json": `${JSON.stringify({ engines: [{ id: "alpha" }] })}\n`,
  });

  expect(engineIds(root)).toEqual(new Set(["alpha"]));
});

test("a provider package with no manifest is refused by name", () => {
  const root = planted({
    "src/lib/db/engine-declarations/gamma.json": "{}\n",
    "packages/provider-alpha/package.json": "{}\n",
  });

  expect(() => engineIds(root)).toThrow("packages/provider-alpha holds no libredb-provider.json");
});
