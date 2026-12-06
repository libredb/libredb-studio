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
import { WIRE_COMPATIBLE_ENGINES } from "@/lib/db/compatibility";
import { bundledProviderPackages } from "../../scripts/bundled-providers";
import { providerPackageDirectories } from "../../scripts/workspace-packages.mjs";
import {
  publishedConnectableProductCount,
  publishedPackageEngineDeclarations,
  publishedWireCompatibleNames,
} from "../helpers/published-engines";
import { shippedEngineIds, shippedEngines } from "../helpers/shipped-engines";

const ROOT = path.resolve(import.meta.dir, "..", "..");

describe("the shipped engines", () => {
  test("the shipped engines are the in-repo provider packages' engines, 43 in all, each id once", () => {
    const engines = shippedEngines();
    expect(engines).toHaveLength(43);
    expect(new Set(shippedEngineIds()).size).toBe(43);
    const manifestIds = providerPackageDirectories(ROOT).flatMap((directory: string) => {
      const manifest = JSON.parse(readFileSync(path.join(ROOT, directory, "libredb-provider.json"), "utf8")) as {
        engines: { id: string }[];
      };
      return manifest.engines.map(({ id }) => id);
    });
    expect(shippedEngineIds()).toEqual(manifestIds);
    for (const engine of engines) {
      expect(engine.declaration.id).toBe(engine.id);
      expect(providerPackageDirectories(ROOT)).toContain(engine.packageDirectory);
    }
  });

  test("the in-repo provider packages are the packages distribution/bundled-providers.json lists, engine for engine", () => {
    const listed = bundledProviderPackages(ROOT);
    if (!listed.ok) throw new Error(listed.refusal);
    expect<readonly string[]>(providerPackageDirectories(ROOT)).toEqual(listed.packages);
    expect(shippedEngineIds()).toEqual(publishedPackageEngineDeclarations().map(({ id }) => id));
  });

  test("the fleet counts over the union: shipped, external, wire-compatible relatives and connectable products", () => {
    // The one place these numerals live. An engine added to or removed from the repository moves them here and
    // nowhere else.
    const external = shippedEngines().filter(({ declaration }) => declaration.location === "external");
    expect([shippedEngines().length, external.length, publishedWireCompatibleNames().length]).toEqual([43, 42, 29]);
    expect(publishedConnectableProductCount()).toBe(71);
    // The bundled relatives are Studio's own rows; the rest are the packages' declared relatives.
    expect(publishedWireCompatibleNames().slice(0, WIRE_COMPATIBLE_ENGINES.length)).toEqual(
      WIRE_COMPATIBLE_ENGINES.map(({ name }) => name),
    );
  });
});

describe("the list refuses by name", () => {
  const roots: string[] = [];
  afterAll(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
  });

  /** A planted root holding one planted provider package. */
  function plantedRoot(engines: unknown): string {
    const root = mkdtempSync(path.join(tmpdir(), "shipped-engines-"));
    roots.push(root);
    const planted = path.join(root, "packages", "provider-planted");
    mkdirSync(planted, { recursive: true });
    writeFileSync(path.join(planted, "package.json"), JSON.stringify({ name: "@acme/provider-planted" }));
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
