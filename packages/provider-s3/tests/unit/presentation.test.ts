/**
 * S3's presentation, as its manifest states it: the labels, the icon and the identity colour Studio drew for it before
 * it moved into this package. The legacy values are read from Studio's tree at the parent of the move (d839b9ab4): the
 * labels from `legacy-labels.json` (the legacy `S3Provider.getLabels()`), the `S3Icon` component's three shapes in
 * element order (src/components/icons/db-icons.tsx) and its `DB_UI_CONFIG` row's colour, `text-hue-green-alt`
 * (src/lib/db-ui-config.ts). The package imports nothing of Studio's core, so the icon and colour are literals.
 */
import { describe, expect, test } from "bun:test";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import legacyLabels from "../fixtures/legacy-labels.json" with { type: "json" };

/** `S3Icon` at d839b9ab4: a bucket's rim, its tapered body and one band across it. */
const LEGACY_ICON = {
  shapes: [
    { ellipse: { cx: 12, cy: 6, rx: 8, ry: 2.5 } },
    { path: { d: "M4 6l1.8 12.2c.2 1.6 2.9 2.8 6.2 2.8s6-1.2 6.2-2.8L20 6" } },
    { path: { d: "M5 11c1.6.9 4.1 1.5 7 1.5s5.4-.6 7-1.5" } },
  ],
};

describe("the presentation", () => {
  test("the presentation equals the legacy labels, the S3 icon and its colour, less the written-in text", () => {
    const [engine] = manifestJson.engines as { id: string; presentation?: unknown }[];
    expect(engine?.id).toBe("s3");
    // `statementLanguage` is plan mode's "written in" text, which the engine's statement language data states as its
    // `writtenIn` once the language moves into data; it is no presentation label.
    const { statementLanguage, ...labels } = legacyLabels;
    expect(statementLanguage).toStartWith("the AWS CLI read command this editor runs");
    // The legacy row's class, `text-hue-green-alt`, less its `text-` prefix.
    expect(engine?.presentation).toEqual({ labels, icon: LEGACY_ICON, color: "hue-green-alt" });
  });
});
