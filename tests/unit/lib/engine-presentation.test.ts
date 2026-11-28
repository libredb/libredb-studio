import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ClientEngine } from "@/lib/catalog/client-catalog";
import { DB_UI_CONFIG } from "@/lib/db-ui-config";
import {
  enginePresentation,
  PACKAGE_ENGINE_COLOR,
  PACKAGE_ENGINE_ICON,
  UNAVAILABLE_CONNECTION_ICON,
} from "@/lib/engine-presentation";
import type { DatabaseType } from "@/lib/types";
import { bundledClientCatalog } from "../../helpers/engine-catalog";
import { plantedClientCatalog } from "../../helpers/planted-client-catalog";

const ROOT = join(import.meta.dir, "..", "..", "..");

/** The planted package engine `acmeview` of a planted catalog: the SDK's minimal manifest, display name "ExampleDB". */
function plantedEngine(): ClientEngine {
  const engine = plantedClientCatalog(["acmeview"]).client.engines.find((entry) => entry.id === "acmeview");
  if (engine === undefined) throw new Error("the planted catalog serves no acmeview");
  return engine;
}

/**
 * How a surface draws a served engine (src/lib/engine-presentation.ts): its declared display name, and the icon and
 * colour of Studio's bundled presentation row where one exists, else one neutral icon and colour (a provider package's
 * engine).
 */
describe("enginePresentation", () => {
  test("every bundled engine draws its own icon and colour and its declared display name, as DB_UI_CONFIG holds them", () => {
    const engines = bundledClientCatalog().engines;
    // Vacuity, by name: the bundled catalog serves every row of the table, and only those.
    expect(engines.map((engine) => engine.id).sort()).toEqual(Object.keys(DB_UI_CONFIG).sort());
    for (const engine of engines) {
      const row = DB_UI_CONFIG[engine.id as DatabaseType];
      const look = enginePresentation(engine);
      expect({ id: engine.id, label: look.label, color: look.color }).toEqual({
        id: engine.id,
        label: row.label,
        color: row.color,
      });
      expect(look.icon).toBe(row.icon);
      expect(typeof look.icon).toBe("function");
      expect(look.color).toStartWith("text-");
    }
  });

  test("a package engine draws the neutral icon and colour and its declared display name", () => {
    const planted = plantedEngine();
    const look = enginePresentation(planted);
    expect(look.label).toBe("ExampleDB");
    expect(look.icon).toBe(PACKAGE_ENGINE_ICON);
    expect(look.color).toBe(PACKAGE_ENGINE_COLOR);

    const marker = randomUUID();
    const renamed: ClientEngine = { ...planted, client: { ...planted.client, displayName: marker } };
    expect(enginePresentation(renamed).label).toBe(marker);

    // An id that is an `Object.prototype` key is no presentation row: it draws the neutral pair, never a prototype member.
    for (const id of ["constructor", "toString", "__proto__", "hasOwnProperty"]) {
      const crafted: ClientEngine = { ...planted, id };
      const prototypeLook = enginePresentation(crafted);
      expect({ id, icon: prototypeLook.icon, color: prototypeLook.color }).toEqual({
        id,
        icon: PACKAGE_ENGINE_ICON,
        color: PACKAGE_ENGINE_COLOR,
      });
    }
  });

  test("the neutral icon and colour are no bundled engine's, the colour a token Studio's theme declares, and the package icon is not the unavailable one", () => {
    expect(PACKAGE_ENGINE_ICON).not.toBe(UNAVAILABLE_CONNECTION_ICON);
    for (const [id, row] of Object.entries(DB_UI_CONFIG)) {
      expect({ id, package: row.icon === PACKAGE_ENGINE_ICON }).toEqual({ id, package: false });
      expect({ id, unavailable: row.icon === UNAVAILABLE_CONNECTION_ICON }).toEqual({ id, unavailable: false });
      expect({ id, color: row.color === PACKAGE_ENGINE_COLOR }).toEqual({ id, color: false });
    }
    // The class `text-<token>` resolves to a rule only where theme.css declares `--color-<token>`.
    expect(PACKAGE_ENGINE_COLOR).toStartWith("text-");
    const theme = readFileSync(join(ROOT, "src", "styles", "theme.css"), "utf8");
    expect(theme).toContain(`--color-${PACKAGE_ENGINE_COLOR.slice("text-".length)}:`);
  });
});
