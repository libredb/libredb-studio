/**
 * MQTT's presentation, as its manifest states it (docs/providers/CONTRACT.md, clause M-92): the labels, the icon and
 * the identity colour Studio drew for it before it moved into this package, so the move took none of its display away.
 * The legacy values are copied here from Studio's tree at the parent of the move (73be42bd4): `MQTT_LABELS`
 * (src/lib/db/providers/keyvalue/mqtt/labels.ts), the `MqttIcon` component's shapes in element order
 * (src/components/icons/db-icons.tsx) and its `DB_UI_CONFIG` row's colour, `text-hue-pink-alt` (src/lib/db-ui-config.ts).
 * The package imports nothing of Studio's core, so the values are literals.
 */
import { describe, expect, test } from "bun:test";
import manifestJson from "../../libredb-provider.json" with { type: "json" };

/** `MQTT_LABELS` at 73be42bd4: a broker has topics, and a topic is the row. */
const LEGACY_LABELS = {
  entityName: "Topic",
  entityNamePlural: "Topics",
  rowName: "Message",
  rowNamePlural: "Messages",
  selectAction: "Read",
  generateAction: "Not available",
  analyzeAction: "Not available",
  vacuumAction: "Not available",
  searchPlaceholder: "Filter topics",
  analyzeGlobalLabel: "Not available",
  analyzeGlobalTitle: "MQTT publishes no statistics to collect",
  analyzeGlobalDesc:
    "A broker keeps no catalog and no statistics a client can read. What this connection knows is what a " +
    "subscription delivered, and nothing more.",
  vacuumGlobalLabel: "Not available",
  vacuumGlobalTitle: "This connection writes nothing",
  vacuumGlobalDesc:
    "Maintenance would be a write, and this provider has no code that can write to a broker: its encoder " +
    "produces CONNECT, SUBSCRIBE, UNSUBSCRIBE, PINGREQ and DISCONNECT, and nothing else.",
};

/** `MqttIcon` at 73be42bd4: a dot and three widening arcs, stroked with no fill. */
const LEGACY_ICON = {
  shapes: [
    { circle: { cx: 6, cy: 18, r: 1.5 } },
    { path: { d: "M6 13.5a4.5 4.5 0 0 1 4.5 4.5" } },
    { path: { d: "M6 9a9 9 0 0 1 9 9" } },
    { path: { d: "M6 4.5A13.5 13.5 0 0 1 19.5 18" } },
  ],
};

describe("the presentation", () => {
  test("the manifest's presentation equals the legacy labels, icon and colour", () => {
    const [engine] = manifestJson.engines as { id: string; presentation?: unknown }[];
    expect(engine?.id).toBe("mqtt");
    expect(engine?.presentation).toEqual({ labels: LEGACY_LABELS, icon: LEGACY_ICON, color: "hue-pink-alt" });
  });
});
