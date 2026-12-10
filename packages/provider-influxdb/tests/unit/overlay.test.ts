/**
 * InfluxDB 3's agent overlay functions, the four catalog composers its manifest names under `agent.overlay.dialect`,
 * held to the answers Studio's own InfluxDB 3 overlay gave before the move.
 *
 * `legacy-agent-dialect.json` under tests/fixtures was written from Studio's tree at d4fbbfe27 by composing each catalog
 * read of src/lib/agent/languages/sql/engines/influxdb3.ts per kind and selector, a refusal as its reason code and
 * message, beside the estimating plan's data (SHA-256 c1ee8e113c4ddcff367cb99aa9f936763d68cd6c74b4b94d745a8673a5c72c03).
 * Studio hands a catalog composer the literal writer the engine's SQL writing names (`sqlWriting.escapeLiteral`,
 * `literalStandard`), which is the writer the legacy composers wrote through.
 */
import { describe, expect, test } from "bun:test";
import { type AgentCatalogKind, AgentComposedSqlError } from "@libredb/provider-sdk/agent";
import { readFunctionSlots } from "@libredb/provider-sdk/calls";
import { literalStandard } from "@libredb/provider-sdk/sql";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { INFLUX_FUNCTIONS } from "../../src/functions";
import { catalogColumns, catalogIndexes, catalogRelations, catalogStatistics } from "../../src/overlay";
import legacy from "../fixtures/legacy-agent-dialect.json" with { type: "json" };

const [influxql, sql] = manifestJson.engines;
const golden = legacy.engines.influxdb3;
/** InfluxDB 3's overlay dialect, as its manifest states it. */
const dialect = (() => {
  const stated = sql.agent.overlay?.dialect;
  if (stated === null || stated === undefined) throw new Error("InfluxDB 3's manifest states no overlay dialect");
  return stated;
})();
const COMPOSERS = {
  columns: catalogColumns,
  relations: catalogRelations,
  indexes: catalogIndexes,
  statistics: catalogStatistics,
} as const;

/** A composed statement, or the composer's own refusal as the fixture records it. */
function outcome(compose: () => string): string | { reasonCode: string; message: string } {
  try {
    return compose();
  } catch (error) {
    if (error instanceof AgentComposedSqlError) return { reasonCode: error.reasonCode, message: error.message };
    throw error;
  }
}

describe("InfluxDB 3's agent overlay", () => {
  test("the function table serves exactly the names InfluxDB 3's overlay states, for influxdb3 alone", () => {
    expect(sql.id).toBe("influxdb3");
    const stated = readFunctionSlots(sql);
    expect(stated.unread).toEqual([]);
    const names = [...new Set(stated.names.map((slot) => slot.name))].sort();
    expect(names).toEqual(["catalogColumns", "catalogIndexes", "catalogRelations", "catalogStatistics"]);
    // The influxdb engine names InfluxQL's readers (manifest.test holds which), and none of the composers.
    for (const slot of readFunctionSlots(influxql).names) expect(names).not.toContain(slot.name);
    expect(Object.keys(INFLUX_FUNCTIONS)).toEqual(["influxdb", "influxdb3"]);
    for (const name of names) expect(Object.keys(INFLUX_FUNCTIONS.influxdb)).not.toContain(name);
    expect(Object.keys(INFLUX_FUNCTIONS.influxdb3).sort()).toEqual(names);
    expect(dialect.catalogRead.compose).toEqual({
      columns: "catalogColumns",
      relations: "catalogRelations",
      indexes: "catalogIndexes",
      statistics: "catalogStatistics",
    });
  });

  test("each catalog read is the one the legacy overlay composed, per kind and selector", () => {
    for (const kind of Object.keys(COMPOSERS) as AgentCatalogKind[]) {
      const entries = golden.catalogRead[kind as keyof typeof golden.catalogRead];
      expect(entries.length).toBe(5);
      for (const entry of entries) {
        expect({
          selector: entry.selector,
          sql: outcome(() => COMPOSERS[kind as keyof typeof COMPOSERS]({ ...entry.selector, kind }, literalStandard)),
        }).toEqual(entry);
      }
    }
  });

  test("the estimating plan is the legacy prefix, and no profile, statistics or capture is composed", () => {
    expect(dialect.planEstimate).toEqual(golden.planEstimate as never);
    expect(dialect).not.toHaveProperty("profileComposition");
    expect(dialect).not.toHaveProperty("statistics");
    expect(dialect.catalogCapture).toBeNull();
  });

  test("every catalog read keeps to the session database's schema, and the three empty kinds answer no row", () => {
    for (const compose of Object.values(COMPOSERS)) {
      expect(compose({ kind: "columns" }, literalStandard)).toContain("table_schema = 'iox'");
    }
    for (const compose of [catalogRelations, catalogIndexes, catalogStatistics]) {
      expect(compose({ kind: "relations" }, literalStandard)).toContain("WHERE false AND ");
    }
  });
});
