/**
 * Redis's presentation, as its manifest states it: the labels, the icon and the identity colour Studio drew for it before
 * it moved into this package. The legacy values are read from Studio's tree at ee6a8a52f: the labels from
 * `legacy-capabilities.json` (the legacy `RedisProvider.getLabels()`), the `RedisIcon` component's six paths in element
 * order (src/components/icons/db-icons.tsx) and its `DB_UI_CONFIG` row's colour, `text-hue-rose`
 * (src/lib/db-ui-config.ts). The package imports nothing of Studio's core, so the icon and colour are literals.
 */
import { describe, expect, test } from "bun:test";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import legacyCapabilities from "../fixtures/legacy-capabilities.json" with { type: "json" };

/** `RedisIcon` at ee6a8a52f: a stack of three layers, the top one closed, joined at both edges and the middle. */
const LEGACY_ICON = {
  shapes: [
    { path: { d: "M12 3L2 9l10 6 10-6-10-6z" } },
    { path: { d: "M2 15l10 6 10-6" } },
    { path: { d: "M2 9v6" } },
    { path: { d: "M22 9v6" } },
    { path: { d: "M12 15v6" } },
    { path: { d: "M2 12l10 6 10-6" } },
  ],
};

describe("the presentation", () => {
  test("the manifest's presentation equals the legacy labels, icon and colour, less the written-in text the language data states", () => {
    const [engine] = manifestJson.engines as { id: string; presentation?: unknown }[];
    expect(engine?.id).toBe("redis");
    // `statementLanguage` is plan mode's "written in" text, which the engine's statement language data states as its
    // `writtenIn`; it is no presentation label.
    const { statementLanguage, ...labels } = legacyCapabilities.labels;
    expect(typeof statementLanguage).toBe("string");
    // The legacy row's class, `text-hue-rose`, less its `text-` prefix.
    expect(engine?.presentation).toEqual({ labels, icon: LEGACY_ICON, color: "hue-rose" });
  });
});
