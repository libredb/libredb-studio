/**
 * The one list of shipped engines (tests/helpers/shipped-engines.ts) and the one total pin.
 *
 * This is the one test file that changes when an engine is added to or removed from the repository, since every other
 * census reads its counts, lists and pins from the list.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { bundledProviderPackages } from "../../scripts/bundled-providers";
import { providerPackageDirectories } from "../../scripts/workspace-packages.mjs";
import {
  publishedConnectableProductCount,
  publishedPackageEngineDeclarations,
  publishedWireCompatibleNames,
} from "../helpers/published-engines";
import { plantedBundledList } from "../helpers/planted-bundled-list";
import { shippedEngineIds, shippedEngines } from "../helpers/shipped-engines";

const ROOT = path.resolve(import.meta.dir, "..", "..");

/**
 * The engine ids of the in-repo provider packages' manifests, read from the workspace directly rather than through the
 * bundled set, so the helpers that read the set are compared with an independent read.
 */
function workspaceManifestIds(): string[] {
  return providerPackageDirectories(ROOT).flatMap((directory: string) => {
    const manifest = JSON.parse(readFileSync(path.join(ROOT, directory, "libredb-provider.json"), "utf8")) as {
      engines: { id: string }[];
    };
    return manifest.engines.map(({ id }) => id);
  });
}

describe("the shipped engines", () => {
  test("the shipped engines are the in-repo provider packages' engines, 44 in all, each id once", () => {
    const engines = shippedEngines();
    expect(engines).toHaveLength(44);
    expect(new Set(shippedEngineIds()).size).toBe(44);
    expect(shippedEngineIds()).toEqual(workspaceManifestIds());
    for (const engine of engines) {
      expect(engine.declaration.id).toBe(engine.id);
      expect(providerPackageDirectories(ROOT)).toContain(engine.packageDirectory);
    }
  });

  test("the in-repo provider packages are the packages distribution/bundled/package.json lists, engine for engine", () => {
    const listed = bundledProviderPackages(ROOT);
    if (!listed.ok) throw new Error(listed.refusal);
    const workspaceNames = providerPackageDirectories(ROOT).map(
      (directory: string) =>
        (JSON.parse(readFileSync(path.join(ROOT, directory, "package.json"), "utf8")) as { name: string }).name,
    );
    expect(workspaceNames).toEqual(listed.packages.map(({ name }) => name));
    expect(publishedPackageEngineDeclarations().map(({ id }) => id)).toEqual(workspaceManifestIds());
  });

  test("the fleet counts over the union: shipped, external, wire-compatible relatives and connectable products", () => {
    // The one place these numerals live. An engine added to or removed from the repository moves them here and
    // nowhere else.
    const external = shippedEngines().filter(({ declaration }) => declaration.location === "external");
    expect([shippedEngines().length, external.length, publishedWireCompatibleNames().length]).toEqual([44, 43, 29]);
    expect(publishedConnectableProductCount()).toBe(72);
  });
});

describe("the list refuses by name", () => {
  const roots: string[] = [];
  afterAll(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
  });

  /** A planted root whose bundled list names one planted provider package. */
  function plantedRoot(engines: unknown): string {
    const root = mkdtempSync(path.join(tmpdir(), "shipped-engines-"));
    roots.push(root);
    const planted = path.join(root, "packages", "provider-planted");
    mkdirSync(planted, { recursive: true });
    for (const [file, text] of Object.entries(plantedBundledList(["@libredb/provider-planted"]))) {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      writeFileSync(path.join(root, file), text);
    }
    writeFileSync(
      path.join(planted, "package.json"),
      JSON.stringify({ name: "@libredb/provider-planted", version: "1.0.0" }),
    );
    if (engines !== undefined) {
      writeFileSync(
        path.join(planted, "libredb-provider.json"),
        typeof engines === "string" ? engines : JSON.stringify({ engines }),
      );
    }
    return root;
  }

  /** A planted package engine with grants, copied from the first shipped engine's. */
  function plantedEngine(id: string): Record<string, unknown> {
    const [first] = shippedEngines();
    return { ...first!.declaration, id, grants: { grants: first!.grants } };
  }

  test("the list refuses by name a manifest it cannot read, an engine with no id or no grants, and an id stated twice", () => {
    // A planted engine reads as the package's engine.
    expect(shippedEngineIds(plantedRoot([plantedEngine("acmeplanted")]))).toEqual(["acmeplanted"]);

    const missing = plantedRoot(undefined);
    expect(() => shippedEngines(missing)).toThrow(
      path.join(missing, "packages", "provider-planted", "libredb-provider.json"),
    );
    const unreadable = plantedRoot("{ not json");
    expect(() => shippedEngines(unreadable)).toThrow(
      `${path.join(unreadable, "packages", "provider-planted", "libredb-provider.json")} is not JSON`,
    );
    const noArray = plantedRoot(JSON.stringify({ engines: "acmeplanted" }));
    expect(() => shippedEngines(noArray)).toThrow(
      `${path.join(noArray, "packages", "provider-planted", "libredb-provider.json")} has no engines array`,
    );
    const noId = plantedRoot([{ ...plantedEngine("acmeplanted"), id: 7 }]);
    expect(() => shippedEngines(noId)).toThrow("states an engine with no string id");
    const noGrants = plantedRoot([{ ...plantedEngine("acmeplanted"), grants: undefined }]);
    expect(() => shippedEngines(noGrants)).toThrow("states no grants for acmeplanted");
    const twice = plantedRoot([plantedEngine("acmeplanted"), plantedEngine("acmeplanted")]);
    expect(() => shippedEngines(twice)).toThrow("acmeplanted is shipped twice");
  });
});
