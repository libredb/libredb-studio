/**
 * Milvus's presentation, as its manifest states it: the labels, the icon and the identity colour Studio drew for it
 * before it moved into this package. The legacy values are read from Studio's tree at the parent of the move
 * (b37f39b0e): the labels from `legacy-capabilities.json` (the legacy `MilvusProvider.getLabels()`), the `MilvusIcon`
 * component's nine shapes in element order (src/components/icons/db-icons.tsx) and its `DB_UI_CONFIG` row's colour,
 * `text-hue-indigo-alt` (src/lib/db-ui-config.ts). The package imports nothing of Studio's core, so the icon and colour
 * are literals.
 */
import { describe, expect, test } from "bun:test";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import legacyCapabilities from "../fixtures/legacy-capabilities.json" with { type: "json" };

/** `MilvusIcon` at b37f39b0e: a hub, three nodes with a spoke to each, and two marks on the base line. */
const LEGACY_ICON = {
  shapes: [
    { circle: { cx: 12, cy: 12, r: 2.25 } },
    { circle: { cx: 5, cy: 6, r: 1.75 } },
    { circle: { cx: 19, cy: 7.5, r: 1.75 } },
    { circle: { cx: 9, cy: 19.5, r: 1.75 } },
    { path: { d: "M10.3 10.55 6.35 7.15" } },
    { path: { d: "m14.15 11.3 3.15-2.65" } },
    { path: { d: "m11.15 14.1-1.45 3.75" } },
    { path: { d: "M3 21h3" } },
    { path: { d: "M18 21h3" } },
  ],
};

describe("the presentation", () => {
  test("the manifest's presentation equals the legacy labels, icon and colour, less the written-in text the language data states", () => {
    const [engine] = manifestJson.engines as { id: string; presentation?: unknown }[];
    expect(engine?.id).toBe("milvus");
    // `statementLanguage` is plan mode's "written in" text, which the engine's statement language data states as its
    // `writtenIn` (language.test.ts); it is no presentation label.
    const { statementLanguage, ...labels } = legacyCapabilities.labels;
    expect(typeof statementLanguage).toBe("string");
    // The legacy row's class, `text-hue-indigo-alt`, less its `text-` prefix.
    expect(engine?.presentation).toEqual({ labels, icon: LEGACY_ICON, color: "hue-indigo-alt" });
  });
});
