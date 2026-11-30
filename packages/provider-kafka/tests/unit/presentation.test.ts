/**
 * Kafka's presentation, as its manifest states it (docs/providers/CONTRACT.md, clause M-92): the labels, the icon and
 * the identity colour Studio drew for it before it moved into this package, so the move took none of its display away.
 * The legacy values are copied here from Studio's tree at the parent of the move (6db7f11c0): `KafkaProvider.getLabels`
 * less its statement language sentence (src/lib/db/providers/stream/kafka/index.ts), the `KafkaIcon` component's shapes
 * in element order (src/components/icons/db-icons.tsx) and its `DB_UI_CONFIG` row's colour, `text-hue-green`
 * (src/lib/db-ui-config.ts). The package imports nothing of Studio's core, so the values are literals.
 */
import { describe, expect, test } from "bun:test";
import manifestJson from "../../libredb-provider.json" with { type: "json" };

/** `KafkaProvider.getLabels()` at 6db7f11c0, less `statementLanguage`, which the language data states. */
const LEGACY_LABELS = {
  entityName: "Topic",
  entityNamePlural: "Topics",
  rowName: "Message",
  rowNamePlural: "Messages",
  selectAction: "Read Latest 50",
  generateAction: "Generate Read Request",
  searchPlaceholder: "Search topics...",
  analyzeAction: "Analyze Topic",
  vacuumAction: "Compact Topic",
  analyzeGlobalLabel: "Analyze",
  analyzeGlobalTitle: "Not available",
  analyzeGlobalDesc: "Kafka has no statistics to update.",
  vacuumGlobalLabel: "Compact",
  vacuumGlobalTitle: "Not available",
  vacuumGlobalDesc:
    "Log compaction is a topic config the broker applies on its own schedule; Studio does not trigger it.",
};

/** `KafkaIcon` at 6db7f11c0: five circles, then four paths, stroked with no fill. */
const LEGACY_ICON = {
  shapes: [
    { circle: { cx: 8.5, cy: 4, r: 2 } },
    { circle: { cx: 8.5, cy: 12, r: 2.75 } },
    { circle: { cx: 8.5, cy: 20, r: 2 } },
    { circle: { cx: 16.5, cy: 7.5, r: 2 } },
    { circle: { cx: 16.5, cy: 16.5, r: 2 } },
    { path: { d: "M8.5 6v3.25" } },
    { path: { d: "M8.5 14.75V18" } },
    { path: { d: "m10.9 10.65 3.86-2.17" } },
    { path: { d: "m10.9 13.35 3.86 2.17" } },
  ],
};

describe("the presentation", () => {
  test("the manifest's presentation equals the legacy labels, icon and colour", () => {
    const [engine] = manifestJson.engines as { id: string; presentation?: unknown }[];
    expect(engine?.id).toBe("kafka");
    expect(engine?.presentation).toEqual({ labels: LEGACY_LABELS, icon: LEGACY_ICON, color: "hue-green" });
  });
});
