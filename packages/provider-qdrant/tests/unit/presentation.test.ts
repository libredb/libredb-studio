/**
 * Qdrant's presentation, as its manifest states it: the labels, the icon and the identity colour Studio drew for it
 * before it moved into this package. The legacy values are read from Studio's tree at the parent of the move
 * (6e716e6bd): the labels from `legacy-capabilities.json` (the legacy `QdrantProvider.getLabels()`), the `QdrantIcon`
 * component's six shapes in element order (src/components/icons/db-icons.tsx) and its `DB_UI_CONFIG` row's colour,
 * `text-hue-rose-alt` (src/lib/db-ui-config.ts). The package imports nothing of Studio's core, so the icon and colour
 * are literals.
 */
import { describe, expect, test } from "bun:test";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import legacyCapabilities from "../fixtures/legacy-capabilities.json" with { type: "json" };

/** `QdrantIcon` at 6e716e6bd: a centre point, a ring around it, two opposite arcs and a node at each arc's end. */
const LEGACY_ICON = {
  shapes: [
    { circle: { cx: 12, cy: 12, r: 1.75 } },
    { circle: { cx: 12, cy: 12, r: 5.25 } },
    { path: { d: "M3 12a9 9 0 0 1 9-9" } },
    { path: { d: "M21 12a9 9 0 0 1-9 9" } },
    { circle: { cx: 18.4, cy: 5.6, r: 1.25 } },
    { circle: { cx: 5.6, cy: 18.4, r: 1.25 } },
  ],
};

describe("the presentation", () => {
  test("the manifest's presentation equals the legacy labels, icon and colour, less the written-in text the language data states", () => {
    const [engine] = manifestJson.engines as { id: string; presentation?: unknown }[];
    expect(engine?.id).toBe("qdrant");
    // `statementLanguage` is plan mode's "written in" text, which the engine's statement language data states as its
    // `writtenIn` (language.test.ts); it is no presentation label.
    const { statementLanguage, ...labels } = legacyCapabilities.labels;
    expect(typeof statementLanguage).toBe("string");
    // The legacy row's class, `text-hue-rose-alt`, less its `text-` prefix.
    expect(engine?.presentation).toEqual({ labels, icon: LEGACY_ICON, color: "hue-rose-alt" });
  });
});
