/**
 * Each engine's presentation, as the manifest states it: the labels, the icon and the identity colour Studio drew for
 * `influxdb` and `influxdb3` before they moved into this package. The legacy values are read from Studio's tree at the
 * parent of the move (177f9e83a): the labels from `legacy-capabilities-influxdb.json` and
 * `legacy-capabilities-influxdb3.json` (the legacy providers' `getLabels()`), the `InfluxDBIcon` component's three
 * shapes in element order (src/components/icons/db-icons.tsx), which both engines drew, and each engine's
 * `DB_UI_CONFIG` row's colour, `text-hue-purple-alt` and `text-hue-violet-alt` (src/lib/db-ui-config.ts). The package
 * imports nothing of Studio's core, so the icon and colours are literals.
 */
import { describe, expect, test } from "bun:test";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import legacyCapabilitiesInfluxdb from "../fixtures/legacy-capabilities-influxdb.json" with { type: "json" };
import legacyCapabilitiesInfluxdb3 from "../fixtures/legacy-capabilities-influxdb3.json" with { type: "json" };

/** `InfluxDBIcon` at 177f9e83a: three rising lines, one above the other. */
const LEGACY_ICON = {
  shapes: [
    { path: { d: "M3 8 8 6l4 1.5L21 3" } },
    { path: { d: "m3 14 5-2 4 1.5L21 9" } },
    { path: { d: "m3 20 5-2 4 1.5 9-4.5" } },
  ],
};

describe("the presentation", () => {
  test("each engine's presentation equals its legacy labels, the shared icon and its own colour, less the written-in text", () => {
    const engines = manifestJson.engines as { id: string; presentation?: unknown }[];
    expect(engines.map((engine) => engine.id)).toEqual(["influxdb", "influxdb3"]);
    // `statementLanguage` is plan mode's "written in" text, which InfluxQL's statement language data states as its
    // `writtenIn`, and InfluxDB 3's SQL text states with the member its own item defines; it is no presentation label.
    for (const [engine, legacy, color] of [
      [engines[0], legacyCapabilitiesInfluxdb, "hue-purple-alt"],
      [engines[1], legacyCapabilitiesInfluxdb3, "hue-violet-alt"],
    ] as const) {
      const { statementLanguage, ...labels } = legacy.labels;
      expect(typeof statementLanguage).toBe("string");
      expect(legacy.extraLabels).toEqual(["statementLanguage"]);
      // The legacy row's class less its `text-` prefix.
      expect(engine?.presentation).toEqual({ labels, icon: LEGACY_ICON, color });
    }
  });

  // The legacy label sets' two text rules, held over the labels the manifest now states for each engine.
  const labelSets = (manifestJson.engines as { presentation: { labels: Readonly<Record<string, string>> } }[]).map(
    (engine) => Object.values(engine.presentation.labels).join("\n"),
  );

  test("no field names another engine", () => {
    for (const text of labelSets) {
      expect(text).not.toMatch(
        /Postgre|MySQL|SQLite|Prometheus|Qdrant|PromQL|Mongo|Redis|ClickHouse|Oracle|SQL Server/i,
      );
    }
  });

  test("no field holds an em dash or an en dash", () => {
    for (const text of labelSets) expect(text).not.toMatch(/[\u2013\u2014]/);
  });
});
