/**
 * Sparkplug B's presentation, as its manifest states it (docs/providers/CONTRACT.md, clause M-92): the labels, the icon
 * and the identity colour Studio drew for it before it moved into this package, so the move took none of its display
 * away. The legacy values are copied here from Studio's tree at the parent of the move (b588b3b17): `SPARKPLUG_LABELS`
 * less its statement language (src/lib/db/providers/industrial/sparkplug/labels.ts), the `SparkplugIcon` component's
 * shapes in element order (src/components/icons/db-icons.tsx) and its `DB_UI_CONFIG` row's colour, `text-hue-olive`
 * (src/lib/db-ui-config.ts), a class no stylesheet declared then and an identity token of the theme since #2779.
 * The package imports nothing of Studio's core, so the values are literals.
 */
import { describe, expect, test } from "bun:test";
import manifestJson from "../../libredb-provider.json" with { type: "json" };

/** `SPARKPLUG_LABELS` at b588b3b17: an edge node declares metrics, and a metric value is the row. */
const LEGACY_LABELS = {
  entityName: "Edge node",
  entityNamePlural: "Edge nodes",
  rowName: "Metric value",
  rowNamePlural: "Metric values",
  selectAction: "Read",
  generateAction: "Draft a read",
  analyzeAction: "Not available",
  vacuumAction: "Not available",
  searchPlaceholder: "Filter metrics",
  analyzeGlobalLabel: "Not available",
  analyzeGlobalTitle: "A broker publishes no statistics to collect",
  analyzeGlobalDesc:
    "Sparkplug carries plant metrics over MQTT, and a broker keeps no catalog and no statistics a " +
    "client can read. What this connection knows is what one subscription delivered, plus the birth " +
    "certificates an aware broker had stored, and nothing more.",
  vacuumGlobalLabel: "Not available",
  vacuumGlobalTitle: "This connection writes nothing",
  vacuumGlobalDesc:
    "Maintenance would be a write, and on a Sparkplug system a write is an actuation: a command " +
    "writes device outputs, and a host state message makes the edge nodes waiting for that host " +
    "disconnect. This provider has no code that can write to a broker.",
};

/** `SparkplugIcon` at b588b3b17: a node carrying a small tag, with the two it defines hanging under it, stroked. */
const LEGACY_ICON = {
  shapes: [
    { circle: { cx: 12, cy: 6, r: 2.5 } },
    { rect: { x: 15, y: 3.5, width: 5.5, height: 5, rx: 1 } },
    { path: { d: "M12 8.5 V13" } },
    { path: { d: "M7 13 H17" } },
    { path: { d: "M7 13 V16" } },
    { path: { d: "M17 13 V16" } },
    { circle: { cx: 7, cy: 18.5, r: 2 } },
    { circle: { cx: 17, cy: 18.5, r: 2 } },
  ],
};

describe("the presentation", () => {
  test("the manifest's presentation equals the legacy labels, icon and colour", () => {
    const [engine] = manifestJson.engines as { id: string; presentation?: unknown }[];
    expect(engine?.id).toBe("sparkplug");
    // The legacy row's class, `text-hue-olive`, less its `text-` prefix.
    expect(engine?.presentation).toEqual({ labels: LEGACY_LABELS, icon: LEGACY_ICON, color: "hue-olive" });
  });
});
