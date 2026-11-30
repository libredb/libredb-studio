/**
 * The per-engine census modules (tests/helpers/engine-census/) and their loader.
 *
 * Each legacy engine keeps its census expectations in one module, so a switch deletes that module and edits no census
 * test. This file holds the module set equal to the legacy engines and every module to every census key, and holds the
 * loader's refusals by name.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { cpSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { censusOf, ENGINE_CENSUS_KEYS, loadEngineCensus } from "../helpers/engine-census";
import { legacyEngineIds, packageEngineIds } from "../helpers/shipped-engines";

const DIRECTORY = path.resolve(import.meta.dir, "..", "helpers", "engine-census");

/** The engine ids the directory holds a module for: every `.ts` file but the loader. */
const moduleIds = (directory: string): string[] =>
  readdirSync(directory)
    .filter((name) => name.endsWith(".ts") && name !== "index.ts")
    .map((name) => name.slice(0, -".ts".length));

describe("the engine census modules", () => {
  test("every legacy engine has exactly one census module, no package engine has one, and every module states every census key", () => {
    const ids = moduleIds(DIRECTORY);
    expect([...ids].sort()).toEqual([...legacyEngineIds()].sort());
    expect(ids.filter((id) => packageEngineIds().includes(id))).toEqual([]);
    expect(ENGINE_CENSUS_KEYS.length).toBeGreaterThan(0);
    for (const id of legacyEngineIds()) {
      expect([id, Object.keys(censusOf(id)).sort()]).toEqual([id, [...ENGINE_CENSUS_KEYS].sort()]);
    }
  });
});

describe("the loader refuses by name", () => {
  const roots: string[] = [];
  afterAll(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
  });

  test("the loader refuses an id with no module and a module whose id is not a legacy engine, by name", async () => {
    expect(() => censusOf("planted")).toThrow(/planted has no census module/);

    // A copy of the directory plus one module named for no legacy engine. The loader checks every file's id before it
    // imports any module, so nothing in the copy is imported.
    const root = mkdtempSync(path.join(tmpdir(), "engine-census-"));
    roots.push(root);
    const copy = path.join(root, "engine-census");
    cpSync(DIRECTORY, copy, { recursive: true });
    cpSync(path.join(copy, `${legacyEngineIds()[0]}.ts`), path.join(copy, "planted.ts"));
    await expect(loadEngineCensus(copy, legacyEngineIds())).rejects.toThrow(
      /planted\.ts .*planted.*not a legacy engine/,
    );
  });
});
