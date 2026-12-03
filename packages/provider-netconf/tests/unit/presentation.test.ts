/**
 * NETCONF's presentation, as its manifest states it: the labels, the icon and the identity colour Studio draws for it
 * before it moves into this package. The legacy values are read from Studio's tree at afbd39ad6: the labels from
 * `legacy-capabilities.json` (the legacy `NetconfProvider.getLabels()`), the `NetconfIcon` component's eight shapes in
 * element order (src/components/icons/db-icons.tsx) and its `DB_UI_CONFIG` row's colour, `text-hue-neutral`
 * (src/lib/db-ui-config.ts). The package imports nothing of Studio's core, so the icon and colour are literals.
 */
import { describe, expect, test } from "bun:test";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import legacyCapabilities from "../fixtures/legacy-capabilities.json" with { type: "json" };

/** `NetconfIcon` at afbd39ad6: a device body with its lamp, a riser, a bar and two ports with their ends. */
const LEGACY_ICON = {
  shapes: [
    { rect: { x: 3, y: 16, width: 18, height: 5, rx: 1.5 } },
    { path: { d: "M7 18.5 H9" } },
    { path: { d: "M12 16 V11" } },
    { path: { d: "M7 11 H17" } },
    { path: { d: "M7 11 V8" } },
    { path: { d: "M17 11 V8" } },
    { circle: { cx: 7, cy: 6.5, r: 1.5 } },
    { circle: { cx: 17, cy: 6.5, r: 1.5 } },
  ],
};

describe("the presentation", () => {
  test("the manifest's presentation equals the legacy labels, icon and colour, less the written-in text the language data states", () => {
    const [engine] = manifestJson.engines as { id: string; presentation?: unknown }[];
    expect(engine?.id).toBe("netconf");
    // `statementLanguage` is plan mode's "written in" text, which the engine's statement language data states as its
    // `writtenIn`; it is no presentation label.
    const { statementLanguage, ...labels } = legacyCapabilities.labels;
    expect(statementLanguage).toStartWith("one NETCONF read request this editor runs");
    // The legacy row's class, `text-hue-neutral`, less its `text-` prefix.
    expect(engine?.presentation).toEqual({ labels, icon: LEGACY_ICON, color: "hue-neutral" });
  });
});
