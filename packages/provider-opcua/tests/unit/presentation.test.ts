/**
 * OPC UA's presentation, as its manifest states it: the labels, the icon and the identity colour Studio drew for it
 * before it moved into this package. The legacy values are read from Studio's tree at the parent of the move
 * (56e22a764): the labels from `legacy-capabilities.json` (the legacy `OpcuaProvider.getLabels()`), the `OpcuaIcon`
 * component's five shapes in element order (src/components/icons/db-icons.tsx) and its `DB_UI_CONFIG` row's colour,
 * `text-hue-slate` (src/lib/db-ui-config.ts). The package imports nothing of Studio's core, so the icon and colour are
 * literals.
 */
import { describe, expect, test } from "bun:test";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import legacyCapabilities from "../fixtures/legacy-capabilities.json" with { type: "json" };

/** `OpcuaIcon` at 56e22a764: three nodes, the first joined to the other two by a branching path. */
const LEGACY_ICON = {
  shapes: [
    { circle: { cx: 5, cy: 12, r: 2 } },
    { circle: { cx: 19, cy: 6, r: 2 } },
    { circle: { cx: 19, cy: 18, r: 2 } },
    { path: { d: "M7 12 H11 V6 H17" } },
    { path: { d: "M11 12 V18 H17" } },
  ],
};

describe("the presentation", () => {
  test("the manifest's presentation equals the legacy labels, icon and colour, less the written-in text the language data states", () => {
    const [engine] = manifestJson.engines as { id: string; presentation?: unknown }[];
    expect(engine?.id).toBe("opcua");
    // `statementLanguage` is plan mode's "written in" text, which the engine's statement language data states as its
    // `writtenIn` once opcuaread moves into the package; it is no presentation label.
    const { statementLanguage, ...labels } = legacyCapabilities.labels;
    expect(typeof statementLanguage).toBe("string");
    // The legacy row's class, `text-hue-slate`, less its `text-` prefix.
    expect(engine?.presentation).toEqual({ labels, icon: LEGACY_ICON, color: "hue-slate" });
  });
});
