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
    // "ExampleDB" goes after every bundled name the collator src/lib/catalog/engine-order.ts names puts before it. No
    // bundled external engine is left since PostgreSQL's and DuckDB's moves into their provider packages (#3177), so the
    // planted engines sit beside no bundled one and the split is empty (backlog PP398).
    const collator = new Intl.Collator("en", { sensitivity: "base" });
    const split = external.filter((engine) => collator.compare(engine.client.displayName, "ExampleDB") < 0).length;
    expect(bundledExternal).toEqual([]);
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

  test("the bundled catalog in the picker's order ends with the one embedded engine, after every external one", () => {
    const ordered = inPickerOrder(bundledClientCatalog().engines);
    // No bundled external engine is left since PostgreSQL's and DuckDB's moves into their provider packages (#3177),
    // so the order is the embedded engine alone; the external ones' order is held by the planted catalogs above
    // (backlog PP398).
    const legacyExternal = shippedEngines().filter(
      ({ layout, declaration }) => layout === "legacy" && declaration.location === "external",
    ).length;
    expect(legacyExternal).toBe(0);
    expect(ordered.map((engine) => engine.client.location)).toEqual(["embedded"]);
    expect(ordered.at(-1)?.id).toBe("libredb");
  });

  test("the order loads nothing", () => {
    expect(valueImportsOf("src/lib/catalog/engine-order.ts")).toEqual([]);
  });
});
