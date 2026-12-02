/**
 * Weaviate's presentation, as its manifest states it: the labels, the icon and the identity colour Studio drew for it
 * before it moved into this package. The legacy values are read from Studio's tree at the parent of the move
 * (573a67f6e): the labels from `legacy-capabilities.json` (the legacy `WeaviateProvider.getLabels()`), the
 * `WeaviateIcon` component's five shapes in element order (src/components/icons/db-icons.tsx) and its `DB_UI_CONFIG`
 * row's colour, `text-hue-zinc` (src/lib/db-ui-config.ts). The package imports nothing of Studio's core, so the icon
 * and colour are literals.
 */
import { describe, expect, test } from "bun:test";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import legacyCapabilities from "../fixtures/legacy-capabilities.json" with { type: "json" };

/** `WeaviateIcon` at 573a67f6e: a hexagon, three spokes from its centre and a node at each spoke's end. */
const LEGACY_ICON = {
  shapes: [
    { path: { d: "M12 2.75 20 7.375v9.25L12 21.25 4 16.625v-9.25Z" } },
    { path: { d: "M12 12V7.5M12 12l3.9 2.25M12 12l-3.9 2.25" } },
    { circle: { cx: 12, cy: 6.25, r: 1.25 } },
    { circle: { cx: 17.4, cy: 15.1, r: 1.25 } },
    { circle: { cx: 6.6, cy: 15.1, r: 1.25 } },
  ],
};

describe("the presentation", () => {
  test("the manifest's presentation equals the legacy labels, icon and colour, less the written-in text the language data states", () => {
    const [engine] = manifestJson.engines as { id: string; presentation?: unknown }[];
    expect(engine?.id).toBe("weaviate");
    // `statementLanguage` is plan mode's "written in" text, which the engine's statement language data states as its
    // `writtenIn` (language.test.ts); it is no presentation label.
    const { statementLanguage, ...labels } = legacyCapabilities.labels;
    expect(typeof statementLanguage).toBe("string");
    // The legacy row's class, `text-hue-zinc`, less its `text-` prefix.
    expect(engine?.presentation).toEqual({ labels, icon: LEGACY_ICON, color: "hue-zinc" });
  });
});
