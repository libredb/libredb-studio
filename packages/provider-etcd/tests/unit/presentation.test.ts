/**
 * etcd's presentation, as its manifest states it: the labels, the icon and the identity colour Studio drew for it before
 * it moved into this package. The legacy values are read from Studio's tree at b81f9b324: the labels from
 * `legacy-capabilities.json` (the legacy `EtcdProvider.getLabels()`), the `EtcdIcon` component's eight shapes in element
 * order (src/components/icons/db-icons.tsx) and its `DB_UI_CONFIG` row's colour, `text-hue-blue-alt`
 * (src/lib/db-ui-config.ts). The package imports nothing of Studio's core, so the icon and colour are literals.
 */
import { describe, expect, test } from "bun:test";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import legacyCapabilities from "../fixtures/legacy-capabilities.json" with { type: "json" };

/** `EtcdIcon` at b81f9b324: a ring with four ticks at its compass points around a face of two eyes and a smile. */
const LEGACY_ICON = {
  shapes: [
    { circle: { cx: 12, cy: 12, r: 7.5 } },
    { path: { d: "M12 2.5v2" } },
    { path: { d: "M12 19.5v2" } },
    { path: { d: "M2.5 12h2" } },
    { path: { d: "M19.5 12h2" } },
    { circle: { cx: 9.5, cy: 10.5, r: 1 } },
    { circle: { cx: 14.5, cy: 10.5, r: 1 } },
    { path: { d: "M9 14.5c2 1.25 4 1.25 6 0" } },
  ],
};

describe("the presentation", () => {
  test("the manifest's presentation equals the legacy labels, icon and colour, less the written-in text the language data states", () => {
    const [engine] = manifestJson.engines as { id: string; presentation?: unknown }[];
    expect(engine?.id).toBe("etcd");
    // `statementLanguage` is plan mode's "written in" text, which the engine's statement language data states as its
    // `writtenIn`; it is no presentation label.
    const { statementLanguage, ...labels } = legacyCapabilities.labels;
    expect(typeof statementLanguage).toBe("string");
    // The legacy row's class, `text-hue-blue-alt`, less its `text-` prefix.
    expect(engine?.presentation).toEqual({ labels, icon: LEGACY_ICON, color: "hue-blue-alt" });
  });
});
