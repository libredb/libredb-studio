/**
 * DuckDB's agent overlay functions, the four catalog composers its manifest names under `agent.overlay.dialect`, held
 * to the answers Studio's own DuckDB overlay gave before the move.
 *
 * `legacy-agent-dialect.json` under tests/fixtures is DuckDB's entry of
 * tests/fixtures/agent/engine-dialect/golden-engine-dialect.json from Studio's tree at the parent of the move
 * (1689df5c3), which held the legacy overlay byte for byte: every catalog read per kind and selector, the estimating
 * plan, the statistics probe and the table profile per depth. Studio composes the rest from the manifest's data, so
 * here each composer's own answer is read against the entries it decides, the estimating plan against the manifest's
 * prefix, and the refusals the legacy overlay's unsupported members gave are pinned as the golden file records them.
 * Studio hands a catalog composer the literal writer the engine's SQL writing names (`sqlWriting.escapeLiteral`,
 * `literalStandard`). The table's two plan functions are read by ./plan.test.ts.
 */
import { describe, expect, test } from "bun:test";
import { AgentComposedSqlError, type AgentCatalogKind } from "@libredb/provider-sdk/agent";
import { literalStandard } from "@libredb/provider-sdk/sql";
import manifest from "../../libredb-provider.json" with { type: "json" };
import {
  catalogColumns,
  catalogIndexes,
  catalogRelations,
  catalogStatistics,
  DUCKDB_FUNCTIONS,
} from "../../src/overlay";
import legacy from "../fixtures/legacy-agent-dialect.json" with { type: "json" };

const golden = legacy.engines.duckdb;
const dialect = manifest.engines[0].agent.overlay.dialect;
const COMPOSERS = {
  columns: catalogColumns,
  relations: catalogRelations,
  indexes: catalogIndexes,
  statistics: catalogStatistics,
} as const;

/** A composed statement, or the composer's own refusal as the golden file records it. */
function outcome(compose: () => string): string | { reasonCode: string; message: string } {
  try {
    return compose();
  } catch (error) {
    if (error instanceof AgentComposedSqlError) return { reasonCode: error.reasonCode, message: error.message };
    throw error;
  }
}

describe("DuckDB's agent overlay", () => {
  test("the function table serves the four catalog composers, the typed literal and the plan's two functions under duckdb alone, by the names the manifest states", () => {
    expect(Object.keys(DUCKDB_FUNCTIONS)).toEqual(["duckdb"]);
    expect(Object.keys(DUCKDB_FUNCTIONS.duckdb).sort()).toEqual(
      // The plan's two functions (./plan.test.ts).
      [...Object.values(dialect.catalogRead.compose), "duckdbLiteral", "planStatement", "renderPlan"].sort(),
    );
    expect(DUCKDB_FUNCTIONS.duckdb.catalogColumns).toBe(catalogColumns);
    expect(DUCKDB_FUNCTIONS.duckdb.catalogRelations).toBe(catalogRelations);
    expect(DUCKDB_FUNCTIONS.duckdb.catalogIndexes).toBe(catalogIndexes);
    expect(DUCKDB_FUNCTIONS.duckdb.catalogStatistics).toBe(catalogStatistics);
  });

  test("catalog reads are what the legacy golden file records", () => {
    for (const kind of Object.keys(COMPOSERS) as AgentCatalogKind[]) {
      const entries = golden.catalogRead[kind as keyof typeof golden.catalogRead];
      expect(entries.length).toBe(4);
      for (const entry of entries) {
        expect({
          selector: entry.selector,
          sql: outcome(() => COMPOSERS[kind as keyof typeof COMPOSERS]({ ...entry.selector, kind }, literalStandard)),
        }).toEqual(entry);
      }
    }
  });

  test("the estimating plan is the manifest's prefix, which opens every plan the golden file records", () => {
    // Studio composes the plan from the prefix (a leading EXPLAIN of the statement is its own reading), so only the
    // prefix is the overlay's.
    expect(dialect.planEstimate).toEqual({ kind: "prefix", prefix: "EXPLAIN (FORMAT JSON)" });
    expect(golden.estimatingExplain[0]).toEqual({
      sql: "SELECT 1",
      composed: { sql: "EXPLAIN (FORMAT JSON) SELECT 1", mode: "execute" },
    });
    for (const entry of golden.estimatingExplain) {
      if (typeof entry.composed.sql === "string")
        expect(entry.composed.sql.startsWith("EXPLAIN (FORMAT JSON) ")).toBe(true);
    }
  });

  test("the legacy dialect's other members were unsupported: no statistics probe and no table profile", () => {
    expect(golden.statisticsAvailabilityProbe).toBeNull();
    expect(dialect).not.toHaveProperty("profileComposition");
    expect(dialect).not.toHaveProperty("statistics");
    expect(dialect.catalogCapture).toBeNull();
    expect(golden.tableProfile.basic).toEqual({
      reasonCode: "UNSUPPORTED_DIALECT",
      message: 'no verified profile composition for provider type "duckdb"',
    });
  });

  test("every read is bounded to the session's own catalog, so the temp and system catalogs stay out", () => {
    for (const kind of Object.keys(COMPOSERS) as AgentCatalogKind[]) {
      const sql = COMPOSERS[kind as keyof typeof COMPOSERS]({ kind }, literalStandard);
      expect(sql, kind).toContain("database_name = current_database()");
      expect(sql, kind).not.toContain("information_schema");
    }
  });

  test("a selector narrows with the standard literal the engine's SQL writing names, its quote doubled", () => {
    expect(catalogColumns({ kind: "columns", schema: "sales", table: "O'Brien" }, literalStandard)).toContain(
      "AND schema_name = 'sales' AND table_name = 'O''Brien' ORDER BY",
    );
    // The index read narrows both halves of its union, so a constraint-backed index of another table stays out too.
    const indexes = catalogIndexes({ kind: "indexes", table: "orders" }, literalStandard);
    expect(indexes.match(/AND table_name = 'orders'/g)?.length).toBe(2);
  });
});
