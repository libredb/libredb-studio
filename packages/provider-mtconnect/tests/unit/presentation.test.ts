/**
 * MTConnect's presentation, as its manifest states it: the labels, the icon and the identity colour Studio drew for it
 * before it moved into this package. The legacy values are read from Studio's tree at the parent of the move
 * (b2bb8d028): the labels from `legacy-capabilities.json` (the legacy `MTConnectProvider.getLabels()`), the
 * `MtconnectIcon` component's seven shapes in element order (src/components/icons/db-icons.tsx) and its `DB_UI_CONFIG`
 * row's colour, `text-hue-slate-alt` (src/lib/db-ui-config.ts). The package imports nothing of Studio's core, so the
 * icon and colour are literals.
 */
import { describe, expect, test } from "bun:test";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import legacyCapabilities from "../fixtures/legacy-capabilities.json" with { type: "json" };

/** `MtconnectIcon` at b2bb8d028: a baseline with three samples on it, each a stem and a point. */
const LEGACY_ICON = {
  shapes: [
    { path: { d: "M3 19 H21" } },
    { path: { d: "M7 19 V13" } },
    { path: { d: "M12 19 V6" } },
    { path: { d: "M17 19 V10" } },
    { circle: { cx: 7, cy: 11, r: 1.4 } },
    { circle: { cx: 12, cy: 4, r: 1.4 } },
    { circle: { cx: 17, cy: 8, r: 1.4 } },
  ],
};

describe("the presentation", () => {
  test("the manifest's presentation equals the legacy labels, icon and colour, less the written-in text the language data states", () => {
    const [engine] = manifestJson.engines as { id: string; presentation?: unknown }[];
    expect(engine?.id).toBe("mtconnect");
    // `statementLanguage` is plan mode's "written in" text, which the engine's statement language data states once the
    // package's reader is data; it is no presentation label.
    const { statementLanguage, ...labels } = legacyCapabilities.labels as Record<string, string>;
    expect(typeof statementLanguage).toBe("string");
    // The legacy row's class, `text-hue-slate-alt`, less its `text-` prefix.
    expect(engine?.presentation).toEqual({ labels, icon: LEGACY_ICON, color: "hue-slate-alt" });
  });
});
