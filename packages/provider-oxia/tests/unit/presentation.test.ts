/**
 * Oxia's presentation, as its manifest states it: the labels, the icon and the identity colour Studio drew for it before
 * it moved into this package. The legacy values are read from Studio's tree at the parent of the move (806261bb6): the
 * labels from `legacy-capabilities.json` (the legacy `OxiaProvider.getLabels()`), the `OxiaIcon` component's seven
 * shapes in element order (src/components/icons/db-icons.tsx) and its `DB_UI_CONFIG` row's colour,
 * `text-hue-orange-alt` (src/lib/db-ui-config.ts). The package imports nothing of Studio's core, so the icon and colour
 * are literals.
 */
import { describe, expect, test } from "bun:test";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import legacyCapabilities from "../fixtures/legacy-capabilities.json" with { type: "json" };

/** `OxiaIcon` at 806261bb6: three arcs of one ring, each with a tick at its end, around a hub; a mark drawn for Studio. */
const LEGACY_ICON = {
  shapes: [
    { path: { d: "M13.22 5.11 A7 7 0 0 1 18.58 14.39 L21.4 15.42" } },
    { path: { d: "M20.22 14.99 L20.7 12.91" } },
    { path: { d: "M17.36 16.5 A7 7 0 0 1 6.64 16.5 L4.34 18.43" } },
    { path: { d: "M5.3 17.62 L6.86 19.08" } },
    { path: { d: "M5.42 14.39 A7 7 0 0 1 10.78 5.11 L10.26 2.15" } },
    { path: { d: "M10.48 3.38 L8.44 4.01" } },
    { circle: { cx: 12, cy: 12, r: 1.25 } },
  ],
};

describe("the presentation", () => {
  test("the manifest's presentation equals the legacy labels, icon and colour, less the written-in text the language data states", () => {
    const [engine] = manifestJson.engines as { id: string; presentation?: unknown }[];
    expect(engine?.id).toBe("oxia");
    // `statementLanguage` is plan mode's "written in" text, which the engine's statement language data states as its
    // `writtenIn`; it is no presentation label.
    const { statementLanguage, ...labels } = legacyCapabilities.labels;
    expect(typeof statementLanguage).toBe("string");
    // The legacy row's class, `text-hue-orange-alt`, less its `text-` prefix.
    expect(engine?.presentation).toEqual({ labels, icon: LEGACY_ICON, color: "hue-orange-alt" });
  });
});
