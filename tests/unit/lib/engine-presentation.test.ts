import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ClientEngine } from "@/lib/catalog/client-catalog";
import { DB_UI_CONFIG } from "@/lib/db-ui-config";
import { typeIdRow } from "@/lib/db/type-id";
import type { IdentityColor, Presentation } from "@libredb/provider-sdk/manifest";
import { declaredIconComponent } from "@/components/icons/declared-icon";
import {
  enginePresentation,
  IDENTITY_COLOR_CLASSES,
  PACKAGE_ENGINE_COLOR,
  PACKAGE_ENGINE_ICON,
  UNAVAILABLE_CONNECTION_ICON,
} from "@/lib/engine-presentation";
import { bundledClientCatalog } from "../../helpers/engine-catalog";
import { plantedPresentation } from "../../helpers/package-catalog";
import { plantedClientCatalog } from "../../helpers/planted-client-catalog";
import { type LegacyRowOf, legacyRows } from "../../helpers/legacy-rows";

const ROOT = join(import.meta.dir, "..", "..", "..");

/** The planted package engine `acmeview` of a planted catalog: the SDK's minimal manifest, display name "ExampleDB". */
function plantedEngine(): ClientEngine {
  const engine = plantedClientCatalog(["acmeview"]).client.engines.find((entry) => entry.id === "acmeview");
  if (engine === undefined) throw new Error("the planted catalog serves no acmeview");
  return engine;
}

/** The planted package engines `ids` of one planted catalog, each engine's declaration given `presentations[id]`. */
function plantedEngines(presentations: Readonly<Record<string, Presentation>>, ids: readonly string[]): ClientEngine[] {
  const edits = Object.fromEntries(
    Object.entries(presentations).map(([id, presentation]) => [
      id,
      (engine: Record<string, unknown>) => (engine.presentation = structuredClone(presentation)),
    ]),
  );
  const served = plantedClientCatalog(ids, [], edits).client.engines;
  return ids.map((id) => {
    const engine = served.find((entry) => entry.id === id);
    if (engine === undefined) throw new Error(`the planted catalog serves no ${id}`);
    return engine;
  });
}

/**
 * How a surface draws a served engine (src/lib/engine-presentation.ts): its declared display name, and the icon and
 * colour of Studio's bundled presentation row where one exists, else the icon and colour a provider package's engine
 * declares, each part on its own, else one neutral icon and colour.
 */
describe("enginePresentation", () => {
  test("every bundled engine draws its own icon and colour and its declared display name, as DB_UI_CONFIG holds them", () => {
    const engines = bundledClientCatalog().engines;
    // Vacuity, by name: the bundled catalog serves every row of the table, and only those.
    expect(engines.map((engine) => engine.id).sort()).toEqual(Object.keys(DB_UI_CONFIG).sort());
    for (const engine of engines) {
      const row = typeIdRow(DB_UI_CONFIG, engine.id) as LegacyRowOf<typeof DB_UI_CONFIG>;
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
    for (const [id, row] of Object.entries(legacyRows(DB_UI_CONFIG))) {
      expect({ id, package: row.icon === PACKAGE_ENGINE_ICON }).toEqual({ id, package: false });
      expect({ id, unavailable: row.icon === UNAVAILABLE_CONNECTION_ICON }).toEqual({ id, unavailable: false });
      expect({ id, color: row.color === PACKAGE_ENGINE_COLOR }).toEqual({ id, color: false });
    }
    // The class `text-<token>` resolves to a rule only where theme.css declares `--color-<token>`.
    expect(PACKAGE_ENGINE_COLOR).toStartWith("text-");
    const theme = readFileSync(join(ROOT, "src", "styles", "theme.css"), "utf8");
    expect(theme).toContain(`--color-${PACKAGE_ENGINE_COLOR.slice("text-".length)}:`);
  });

  test("the presentation colours are the theme's identity tokens, and each is drawn by a class Studio writes out whole", () => {
    const schema = JSON.parse(
      readFileSync(join(ROOT, "packages", "provider-sdk", "src", "manifest", "manifest.schema.json"), "utf8"),
    ) as { $defs: { identityColor: { enum: string[] } } };
    const theme = readFileSync(join(ROOT, "src", "styles", "theme.css"), "utf8");
    // The identity tokens: every `--color-hue-*` the theme declares, less the tint and solid steps, which no engine wears.
    const identity = [...new Set([...theme.matchAll(/--color-(hue-[a-z-]+):/g)].map((match) => match[1] as string))]
      .filter((token) => !/-(tint|solid|solid-hover)$/.test(token))
      .sort();
    expect(identity.length).toBeGreaterThan(0);
    expect([...schema.$defs.identityColor.enum].sort()).toEqual(identity);
    expect(Object.keys(IDENTITY_COLOR_CLASSES).sort()).toEqual(identity);

    // Tailwind generates a rule only for a class name that appears whole in source, so each is written out as a literal.
    const source = readFileSync(join(ROOT, "src", "lib", "engine-presentation.ts"), "utf8");
    for (const token of identity) {
      const drawn = IDENTITY_COLOR_CLASSES[token as IdentityColor];
      expect({ token, drawn }).toEqual({ token, drawn: `text-${token}` });
      expect({ token, whole: source.includes(`"${token}": "text-${token}"`) }).toEqual({ token, whole: true });
    }
  });

  test("a package engine's declared icon and colour are drawn, and an engine that declares none is drawn with the neutral pair", () => {
    const [declared, bare] = plantedEngines({ acmeviewdecl: plantedPresentation("hue-pink-alt") }, [
      "acmeviewdecl",
      "acmeviewbare",
    ]) as [ClientEngine, ClientEngine];
    const icon = declared.presentation?.icon;
    if (icon === undefined) throw new Error("the planted engine declares no icon");

    const look = enginePresentation(declared);
    expect(look.label).toBe("ExampleDB");
    expect(look.icon).toBe(declaredIconComponent(icon));
    expect(look.icon).not.toBe(PACKAGE_ENGINE_ICON);
    expect(look.color).toBe("text-hue-pink-alt");
    // The same served engine is drawn by the same component on every read.
    expect(enginePresentation(declared).icon).toBe(look.icon);

    expect(bare.presentation).toBeNull();
    const neutral = enginePresentation(bare);
    expect({ icon: neutral.icon, color: neutral.color }).toEqual({
      icon: PACKAGE_ENGINE_ICON,
      color: PACKAGE_ENGINE_COLOR,
    });
  });

  test("an engine that declares only its icon or only its colour is drawn with the neutral one of the other", () => {
    const full = plantedPresentation("hue-teal");
    const [iconOnly, colorOnly, labelsOnly] = plantedEngines(
      {
        acmeviewicon: { icon: full.icon },
        acmeviewcolor: { color: full.color },
        acmeviewlabels: { labels: full.labels },
      },
      ["acmeviewicon", "acmeviewcolor", "acmeviewlabels"],
    ) as [ClientEngine, ClientEngine, ClientEngine];

    const iconLook = enginePresentation(iconOnly);
    expect(iconLook.icon).toBe(declaredIconComponent(iconOnly.presentation?.icon as NonNullable<Presentation["icon"]>));
    expect(iconLook.color).toBe(PACKAGE_ENGINE_COLOR);

    const colorLook = enginePresentation(colorOnly);
    expect({ icon: colorLook.icon, color: colorLook.color }).toEqual({
      icon: PACKAGE_ENGINE_ICON,
      color: "text-hue-teal",
    });

    const labelsLook = enginePresentation(labelsOnly);
    expect({ icon: labelsLook.icon, color: labelsLook.color }).toEqual({
      icon: PACKAGE_ENGINE_ICON,
      color: PACKAGE_ENGINE_COLOR,
    });
  });
});
