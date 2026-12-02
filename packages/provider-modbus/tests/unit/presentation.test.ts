/**
 * Modbus's presentation, as its manifest states it: the labels, the icon and the identity colour Studio drew for it
 * before it moved into this package. The legacy values are read from Studio's tree at a2b360bb6, and the icon and the
 * colour stood unchanged at 242a431e9, the parent of the move that deleted them: the labels from
 * `legacy-capabilities.json` (the legacy `ModbusProvider.getLabels()`), the `ModbusIcon` component's six shapes in
 * element order (src/components/icons/db-icons.tsx) and its `DB_UI_CONFIG` row's colour, `text-hue-stone`
 * (src/lib/db-ui-config.ts). The package imports nothing of Studio's core, so the icon and colour are literals.
 */
import { describe, expect, test } from "bun:test";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import legacyCapabilities from "../fixtures/legacy-capabilities.json" with { type: "json" };

/** `ModbusIcon` at a2b360bb6: a device body with two antenna strokes and three indicator lamps. */
const LEGACY_ICON = {
  shapes: [
    { rect: { x: 3, y: 8, width: 18, height: 11, rx: 1.5 } },
    { path: { d: "M8 8 V4" } },
    { path: { d: "M16 8 V4" } },
    { circle: { cx: 7.5, cy: 13.5, r: 1.1 } },
    { circle: { cx: 12, cy: 13.5, r: 1.1 } },
    { circle: { cx: 16.5, cy: 13.5, r: 1.1 } },
  ],
};

describe("the presentation", () => {
  test("the manifest's presentation equals the legacy labels, icon and colour, less the written-in text the language data states", () => {
    const [engine] = manifestJson.engines as { id: string; presentation?: unknown }[];
    expect(engine?.id).toBe("modbus");
    // `statementLanguage` is plan mode's "written in" text, which the engine's statement language data states as its
    // `writtenIn` (tests/unit/language.test.ts); it is no presentation label.
    const { statementLanguage, ...labels } = legacyCapabilities.labels;
    expect(statementLanguage).toStartWith("one Modbus read request this editor runs");
    // The legacy row's class, `text-hue-stone`, less its `text-` prefix.
    expect(engine?.presentation).toEqual({ labels, icon: LEGACY_ICON, color: "hue-stone" });
  });
});
