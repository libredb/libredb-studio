/**
 * Kubernetes' presentation, as its manifest states it: the labels, the icon and the identity colour Studio drew for it
 * before it moved into this package. The legacy values are read from Studio's tree at the parent of the move
 * (6ca9c0593): the labels from `legacy-labels.json` (the legacy `KubernetesProvider.getLabels()`), the
 * `KubernetesIcon` component's five shapes in element order (src/components/icons/db-icons.tsx) and its `DB_UI_CONFIG`
 * row's colour, `text-hue-amber-alt` (src/lib/db-ui-config.ts). The package imports nothing of Studio's core, so the
 * icon and colour are literals.
 */
import { describe, expect, test } from "bun:test";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import legacyLabels from "../fixtures/legacy-labels.json" with { type: "json" };

/** `KubernetesIcon` at 6ca9c0593: a hexagon's outline, a hub and three spokes. */
const LEGACY_ICON = {
  shapes: [
    { path: { d: "M12 2.5 L20.23 7.25 V16.75 L12 21.5 L3.77 16.75 V7.25 Z" } },
    { circle: { cx: 12, cy: 12, r: 1.75 } },
    { path: { d: "M12 10.25 V6.5" } },
    { path: { d: "M13.52 12.88 L16.76 14.75" } },
    { path: { d: "M10.48 12.88 L7.24 14.75" } },
  ],
};

describe("the presentation", () => {
  test("the presentation equals the legacy labels, the Kubernetes icon and its colour, less the written-in text", () => {
    const [engine] = manifestJson.engines as { id: string; presentation?: unknown }[];
    expect(engine?.id).toBe("kubernetes");
    // `statementLanguage` is plan mode's "written in" text, which the engine's statement language data states as its
    // `writtenIn` once the language moves into data; it is no presentation label.
    const { statementLanguage, ...labels } = legacyLabels;
    expect(statementLanguage).toStartWith("the kubectl command this editor runs");
    // The legacy row's class, `text-hue-amber-alt`, less its `text-` prefix.
    expect(engine?.presentation).toEqual({ labels, icon: LEGACY_ICON, color: "hue-amber-alt" });
  });
});
