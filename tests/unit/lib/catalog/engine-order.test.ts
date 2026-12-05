import { describe, expect, test } from "bun:test";
import { inPickerOrder } from "@/lib/catalog/engine-order";
import type { ClientEngine } from "@/lib/catalog/client-catalog";
import { bundledClientCatalog } from "../../../helpers/engine-catalog";
import type { EditableEngine } from "../../../helpers/package-catalog";
import { plantedClientCatalog } from "../../../helpers/planted-client-catalog";
import { shippedEngines } from "../../../helpers/shipped-engines";
import { valueImportsOf } from "../../../helpers/value-import-closure";

/** A declaration edit that names the engine `displayName`, and places it `location` when one is given. */
function named(displayName: string, location?: "external" | "embedded"): (engine: EditableEngine) => void {
  return (engine) => {
    (engine as Record<string, unknown>).displayName = displayName;
    if (location !== undefined) (engine as Record<string, unknown>).location = location;
  };
}

const ids = (engines: readonly ClientEngine[]): string[] => engines.map((engine) => engine.id);

describe("inPickerOrder", () => {
  test("the picker lists external engines and then embedded ones, each by display name under the base-sensitivity collator, ties by id", () => {
    // "alpha" and "Alpha" differ only in case, so the collator holds them equal and the ids decide; a code-unit sort
    // would put "Zeta" before both. "ExampleDB" is the minimal manifest's own name, kept as it is.
    const { client } = plantedClientCatalog(["acmezeta", "acmealphb", "acmealpha", "acmestore", "acmeexample"], [], {
      acmezeta: named("Zeta"),
      acmealphb: named("Alpha"),
      acmealpha: named("alpha"),
      acmestore: named("Aardvark", "embedded"),
    });
    const engines = [...client.engines];
    const before = ids(engines);

    const ordered = ids(inPickerOrder(engines));

    const bundled = inPickerOrder(bundledClientCatalog().engines);
    const external = bundled.filter((engine) => engine.client.location === "external");
    const bundledExternal = ids(external);
    // "ExampleDB" goes after every bundled name the collator src/lib/catalog/engine-order.ts names puts before it.
    // PostgreSQL, the one bundled external engine since DuckDB's move into its provider package, sorts after it and
    // before "Zeta", so the planted engines sit on both sides of a bundled one.
    const collator = new Intl.Collator("en", { sensitivity: "base" });
    const split = external.filter((engine) => collator.compare(engine.client.displayName, "ExampleDB") < 0).length;
    expect(split).toBeLessThan(bundledExternal.length);
    expect(ordered).toEqual([
      "acmealpha",
      "acmealphb",
      ...bundledExternal.slice(0, split),
      "acmeexample",
      ...bundledExternal.slice(split),
      "acmezeta",
      "acmestore",
      "libredb",
    ]);
    // The same list given in reverse comes out the same, and the input is a list the order never changes.
    expect(ids(inPickerOrder([...engines].reverse()))).toEqual(ordered);
    expect(ids(engines)).toEqual(before);
    expect(inPickerOrder([])).toEqual([]);
  });

  test("a package engine's place is its display name's: no manifest member places it", () => {
    // Two engines whose declarations differ in their ids and their connection defaults, named so that the order of
    // their names is the opposite of the order of their ids.
    const differ = (displayName: string, port: number) => (engine: EditableEngine) => {
      named(displayName)(engine);
      (engine.connection.defaults as Record<string, unknown>).port = port;
    };
    const { client } = plantedClientCatalog(["acmeaaa", "acmezzz"], [], {
      acmeaaa: differ("Zebra store", 1),
      acmezzz: differ("Anchor store", 65535),
    });
    const ordered = ids(inPickerOrder(client.engines)).filter((id) => id.startsWith("acme"));
    expect(ordered).toEqual(["acmezzz", "acmeaaa"]);
    const swapped = plantedClientCatalog(["acmeaaa", "acmezzz"], [], {
      acmeaaa: differ("Anchor store", 65535),
      acmezzz: differ("Zebra store", 1),
    }).client;
    expect(ids(inPickerOrder(swapped.engines)).filter((id) => id.startsWith("acme"))).toEqual(["acmeaaa", "acmezzz"]);
  });

  test("the bundled catalog in the picker's order starts with the external engine whose name sorts first and ends with the one embedded engine", () => {
    const ordered = inPickerOrder(bundledClientCatalog().engines);
    // The first name read at run time, as a reader sorts names, since the bundled set shrinks as engines move into
    // their provider packages.
    const external = ordered.filter((engine) => engine.client.location === "external");
    const first = [...external.map((engine) => engine.client.displayName)].sort(
      new Intl.Collator("en", { sensitivity: "base" }).compare,
    )[0];
    expect(ordered[0]?.client.displayName).toBe(first);
    expect(ordered.at(-1)?.id).toBe("libredb");
    const locations = ordered.map((engine) => engine.client.location);
    const legacyExternal = shippedEngines().filter(
      ({ layout, declaration }) => layout === "legacy" && declaration.location === "external",
    ).length;
    expect(legacyExternal).toBeGreaterThan(0);
    expect(locations.filter((location) => location === "external")).toHaveLength(legacyExternal);
    expect(locations.slice(legacyExternal)).toEqual(["embedded"]);
  });

  test("the order loads nothing", () => {
    expect(valueImportsOf("src/lib/catalog/engine-order.ts")).toEqual([]);
  });
});
