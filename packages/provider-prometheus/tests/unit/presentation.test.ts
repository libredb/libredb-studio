/**
 * Prometheus's presentation, as its manifest states it: the labels, the icon and the identity colour Studio drew for it
 * before it moved into this package. The legacy values are read from Studio's tree at the parent of the move
 * (7bb89f0f0): the labels from `legacy-capabilities.json` (the legacy `PrometheusProvider.getLabels()`), the
 * `PrometheusIcon` component's three shapes in element order (src/components/icons/db-icons.tsx) and its
 * `DB_UI_CONFIG` row's colour, `text-hue-fuchsia` (src/lib/db-ui-config.ts). The package imports nothing of Studio's
 * core, so the icon and colour are literals.
 */
import { describe, expect, test } from "bun:test";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import legacyCapabilities from "../fixtures/legacy-capabilities.json" with { type: "json" };

/** `PrometheusIcon` at 7bb89f0f0: a ring, a flame inside it and a bar below the flame. */
const LEGACY_ICON = {
  shapes: [
    { circle: { cx: 12, cy: 12, r: 9 } },
    {
      path: {
        d: "M12 6.5c1.9 2.1 3.5 3.9 3.5 6.1a3.5 3.5 0 0 1-7 0c0-1.5.9-2.8 1.9-3.7.1 1 .5 1.7 1.1 2.1-.1-1.6.1-3.1.5-4.5Z",
      },
    },
    { path: { d: "M9 18.5h6" } },
  ],
};

describe("the presentation", () => {
  test("the manifest's presentation equals the legacy labels, icon and colour, less the written-in text the language data states", () => {
    const [engine] = manifestJson.engines as { id: string; presentation?: unknown }[];
    expect(engine?.id).toBe("prometheus");
    // `statementLanguage` is plan mode's "written in" text, which the engine's statement language data states as its
    // `writtenIn`; it is no presentation label.
    const { statementLanguage, ...labels } = legacyCapabilities.labels;
    expect(statementLanguage).toBe("PromQL");
    // The legacy row's class, `text-hue-fuchsia`, less its `text-` prefix.
    expect(engine?.presentation).toEqual({ labels, icon: LEGACY_ICON, color: "hue-fuchsia" });
  });
});
