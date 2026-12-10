/**
 * ClickHouse's agent overlay functions, the four catalog composers its manifest names under `agent.overlay.dialect`,
 * held to the answers Studio's own ClickHouse overlay gave before the move. The table's two plan functions are read by
 * ./plan.test.ts.
 *
 * `legacy-agent-dialect.json` under tests/fixtures was written from Studio's tree at the parent of the move (4ea90e7c0)
 * by composing each catalog read of src/lib/agent/languages/sql/engines/clickhouse.ts per kind and selector, a refusal
 * as its reason code and message, beside the estimating plan's data. Studio hands a catalog composer the literal writer
 * the engine's SQL writing names (`sqlWriting.escapeLiteral`, `literalDoubleAndBackslash`), which is what the legacy
 * composers wrote through.
 */
import { describe, expect, test } from "bun:test";
import { type AgentCatalogKind, AgentComposedSqlError } from "@libredb/provider-sdk/agent";
import { readFunctionSlots } from "@libredb/provider-sdk/calls";
import { literalDoubleAndBackslash } from "@libredb/provider-sdk/sql";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import {
  CLICKHOUSE_FUNCTIONS,
  catalogColumns,
  catalogIndexes,
  catalogRelations,
  catalogStatistics,
} from "../../src/overlay";
import legacy from "../fixtures/legacy-agent-dialect.json" with { type: "json" };

const [engine] = manifestJson.engines;
const golden = legacy.engines.clickhouse;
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

describe("ClickHouse's agent overlay", () => {
  test("the function table serves exactly the names the manifest states, the overlay's four and the plan's two, for clickhouse alone", () => {
    const stated = readFunctionSlots(engine);
    expect(stated.unread).toEqual([]);
    const names = [...new Set(stated.names.map((slot) => slot.name))].sort();
    expect(names).toEqual([
      "catalogColumns",
      "catalogIndexes",
      "catalogRelations",
      "catalogStatistics",
      // The plan's two functions (./plan.test.ts).
      "planStatement",
      "renderPlan",
    ]);
    expect(Object.keys(CLICKHOUSE_FUNCTIONS)).toEqual(["clickhouse"]);
    expect(Object.keys(CLICKHOUSE_FUNCTIONS.clickhouse).sort()).toEqual(names);
    expect(engine.agent.overlay.dialect.catalogRead.compose).toEqual({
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
          sql: outcome(() =>
            COMPOSERS[kind as keyof typeof COMPOSERS]({ ...entry.selector, kind }, literalDoubleAndBackslash),
          ),
        }).toEqual(entry);
      }
    }
  });

  test("the estimating plan is the legacy prefix, and no profile, statistics or capture is composed", () => {
    expect(engine.agent.overlay.dialect.planEstimate).toEqual(golden.planEstimate as never);
    expect(engine.agent.overlay.dialect).not.toHaveProperty("profileComposition");
    expect(engine.agent.overlay.dialect).not.toHaveProperty("statistics");
    expect(engine.agent.overlay.dialect.catalogCapture).toBeNull();
  });

  test("a selector carrying a quote reaches the read with the quote doubled, and the relation read answers no row", () => {
    expect(catalogStatistics({ kind: "statistics", schema: "de'mo", table: "orders" }, literalDoubleAndBackslash)).toBe(
      "SELECT database AS table_schema, name AS table_name, total_rows AS estimated_rows FROM system.tables WHERE database NOT IN ('system', 'INFORMATION_SCHEMA', 'information_schema') AND database = 'de''mo' AND name = 'orders' ORDER BY database, name",
    );
    expect(catalogRelations({ kind: "relations" }, literalDoubleAndBackslash)).toContain("WHERE 0 AND ");
  });
});
