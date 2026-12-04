/**
 * The published engine set of tests/helpers/published-engines.ts: the bundled declarations' external engines plus the
 * listed packages' engines, their relatives and the connectable product count, read over planted roots. Moved from
 * the catalog copy engine count gate, which left with the documents parked until M18b (owner, 2026-12-04); the
 * helpers still serve the tests that read their counts.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { EXTERNAL_DATABASE_TYPES, SHIPPED_DATABASE_TYPES, WIRE_COMPATIBLE_ENGINES } from "@/lib/db/compatibility";
import { BUNDLED_LIST } from "../../../scripts/bundled-providers";
import { plantedRoot, removePlantedRoot } from "../../helpers/planted-package";
import {
  publishedConnectableProductCount,
  publishedExternalEngines,
  publishedPackageEngineDeclarations,
  publishedWireCompatibleNames,
} from "../../helpers/published-engines";

describe("the published engine set", () => {
  const roots: string[] = [];
  afterAll(() => {
    for (const root of roots) removePlantedRoot(root);
  });

  /**
   * A planted root whose list bundles one package whose manifest declares `engines` and `compatibility` (none by
   * default), or no compatibility array where `compatibility` is null.
   */
  function plantedList(
    engines: readonly Record<string, string>[],
    compatibility: readonly Record<string, string>[] | null = [],
  ): string {
    const root = plantedRoot({
      copy: [],
      workspaces: false,
      linkNodeModules: false,
      files: {
        [BUNDLED_LIST]: `${JSON.stringify({ packages: ["packages/provider-planted"] })}\n`,
        "packages/provider-planted/package.json": `${JSON.stringify({ name: "@acme/provider-planted", version: "1.0.0" })}\n`,
        "packages/provider-planted/libredb-provider.json": `${JSON.stringify(compatibility === null ? { engines } : { engines, compatibility })}\n`,
      },
    });
    roots.push(root);
    return root;
  }

  test("the external engine count is the bundled declarations' plus the listed packages' engines", () => {
    // The repository's list bundles its provider packages: the published set is the bundled declarations' external
    // engines, then each listed package's external engines, in the list's order.
    const listed = publishedPackageEngineDeclarations()
      .filter((engine) => engine.location === "external")
      .map(({ id }) => id);
    expect(listed.length).toBeGreaterThan(0);
    expect(publishedExternalEngines().map(({ type }) => type)).toEqual([...EXTERNAL_DATABASE_TYPES, ...listed]);
    expect(publishedConnectableProductCount()).toBe(
      EXTERNAL_DATABASE_TYPES.length + listed.length + publishedWireCompatibleNames().length,
    );

    const root = plantedList(
      [
        { id: "acmeplantedext", displayName: "Acme Planted External", location: "external" },
        { id: "acmeplantedemb", displayName: "Acme Planted Embedded", location: "embedded" },
      ],
      [
        { engine: "acmeplantedext", product: "Acme Planted External" },
        { engine: "acmeplantedemb", product: "Acme Planted Embedded" },
      ],
    );
    const published = publishedExternalEngines(root);
    expect(published.length).toBe(EXTERNAL_DATABASE_TYPES.length + 1);
    expect(published.at(-1)).toEqual({ type: "acmeplantedext", name: "Acme Planted External" });
    expect(published.map(({ type }) => type)).not.toContain("acmeplantedemb");
    expect(publishedConnectableProductCount(root)).toBe(
      EXTERNAL_DATABASE_TYPES.length + 1 + WIRE_COMPATIBLE_ENGINES.length,
    );
    // An entry naming another product than its engine's display name is a relative, counted after the bundled rows.
    const related = plantedList(
      [{ id: "acmeplantedext", displayName: "Acme Planted External", location: "external" }],
      [
        { engine: "acmeplantedext", product: "Acme Planted External" },
        { engine: "acmeplantedext", product: "Acme Planted Relative" },
      ],
    );
    expect(publishedWireCompatibleNames(related)).toEqual([
      ...WIRE_COMPATIBLE_ENGINES.map(({ name }) => name),
      "Acme Planted Relative",
    ]);
    expect(publishedConnectableProductCount(related)).toBe(
      EXTERNAL_DATABASE_TYPES.length + 1 + WIRE_COMPATIBLE_ENGINES.length + 1,
    );
    // A listed manifest with no compatibility array is named.
    const uncounted = plantedList(
      [{ id: "acmeplantedext", displayName: "Acme Planted External", location: "external" }],
      null,
    );
    expect(() => publishedWireCompatibleNames(uncounted)).toThrow(
      `${join(uncounted, "packages", "provider-planted", "libredb-provider.json")} states no compatibility array`,
    );

    // A listed package serving an engine id Studio's bundled catalog serves is a fault of the list, named.
    const bundledId = SHIPPED_DATABASE_TYPES[0] as string;
    const taken = plantedList([{ id: bundledId, displayName: "Taken", location: "external" }]);
    expect(() => publishedExternalEngines(taken)).toThrow(
      `packages/provider-planted serves the engine id ${bundledId}, which Studio's bundled catalog serves`,
    );
    // A manifest that cannot be read is named.
    const unreadable = plantedList([{ id: "acmeplantedext", location: "external" }]);
    expect(() => publishedExternalEngines(unreadable)).toThrow(
      `${join(unreadable, "packages", "provider-planted", "libredb-provider.json")} does not state each engine's id, displayName and location`,
    );
  });
});
