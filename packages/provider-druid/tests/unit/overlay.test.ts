/**
 * Druid's agent overlay functions, the four catalog composers its manifest names under `agent.overlay.dialect`, held to
 * the statements and refusals Studio's own Druid overlay composed before the move (the Druid cases of Studio's
 * composed-sql test, ported).
 *
 * Druid reads its catalog with a SELECT on INFORMATION_SCHEMA, which the server filters to the datasources the user may
 * read (measured on 37.0.0 as a user holding READ on one datasource, this package's
 * `tests/fixtures/druid/37.0.0/agent-boundary/` capture 06), and every statement here is one the agent fence admits.
 * The `sys`, `lookup` and `view` schemas, which the fence refuses a statement to read, are left out of the read, so it
 * offers no table an agent statement cannot read. Studio hands a catalog composer the literal writer the engine's SQL
 * writing names (`sqlWriting.escapeLiteral`, `literalStandard`), which is what the legacy composers wrote through. The
 * table's two plan functions are read by ./plan.test.ts.
 */
import { describe, expect, test } from "bun:test";
import { type AgentCatalogSelector, AgentComposedSqlError } from "@libredb/provider-sdk/agent";
import { readFunctionSlots } from "@libredb/provider-sdk/calls";
import { literalStandard } from "@libredb/provider-sdk/sql";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { druidAgentStatementRefusal } from "../../src/agent-boundary";
import {
  catalogColumns,
  catalogIndexes,
  catalogRelations,
  catalogStatistics,
  DRUID_FUNCTIONS,
} from "../../src/overlay";

const [engine] = manifestJson.engines;

const columns = (selector: Omit<AgentCatalogSelector, "kind">): string =>
  catalogColumns({ ...selector, kind: "columns" }, literalStandard);

/** The composer's refusal, as its reason code and message. */
function refusal(compose: () => string): { reasonCode: string; message: string } {
  try {
    compose();
  } catch (error) {
    if (error instanceof AgentComposedSqlError) return { reasonCode: error.reasonCode, message: error.message };
    throw error;
  }
  throw new Error("the composer composed a statement");
}

describe("Druid's agent overlay", () => {
  test("the function table serves exactly the names the manifest states, the overlay's four and the plan's two, for druid alone", () => {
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
    expect(Object.keys(DRUID_FUNCTIONS)).toEqual(["druid"]);
    expect(Object.keys(DRUID_FUNCTIONS.druid).sort()).toEqual(names);
    expect(engine.agent.overlay.dialect.catalogRead.compose).toEqual({
      columns: "catalogColumns",
      relations: "catalogRelations",
      indexes: "catalogIndexes",
      statistics: "catalogStatistics",
    });
    expect(engine.sqlWriting.escapeLiteral).toBe("literalStandard");
  });
});

describe("composeCatalogRead: Druid", () => {
  const COLUMNS =
    "SELECT TABLE_SCHEMA AS table_schema, TABLE_NAME AS table_name, COLUMN_NAME AS column_name, " +
    "DATA_TYPE AS data_type, IS_NULLABLE AS is_nullable, ORDINAL_POSITION AS ordinal_position " +
    "FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA NOT IN ('sys', 'INFORMATION_SCHEMA', 'lookup', 'view')";

  test("the column kind is exactly the statement below, narrowed by schema and table", () => {
    expect(columns({})).toBe(`${COLUMNS} ORDER BY TABLE_SCHEMA, TABLE_NAME, ORDINAL_POSITION`);
    expect(columns({ schema: "druid", table: "libredb_o'brien" })).toBe(
      `${COLUMNS} AND TABLE_SCHEMA = 'druid' AND TABLE_NAME = 'libredb_o''brien' ORDER BY TABLE_SCHEMA, TABLE_NAME, ORDINAL_POSITION`,
    );
    expect(druidAgentStatementRefusal(columns({ table: "a" }))).toBeNull();
    expect(druidAgentStatementRefusal(columns({ table: "a;b" }))).toBeNull();
    // A backslash, which ends a plain Druid literal and which the fence's reader cannot place, never reaches it.
    expect(() => columns({ table: "a\\" })).toThrow(AgentComposedSqlError);
  });

  test("the relation kind is the projection the other engines answer, with no rows, since Druid has no foreign key", () => {
    const sql = catalogRelations({ kind: "relations", schema: "druid" }, literalStandard);
    expect(sql).toBe(
      "SELECT TABLE_SCHEMA AS table_schema, TABLE_NAME AS table_name, COLUMN_NAME AS column_name, " +
        "'' AS referenced_schema, '' AS referenced_table, '' AS referenced_column " +
        "FROM INFORMATION_SCHEMA.COLUMNS WHERE 1 = 0 AND TABLE_SCHEMA = 'druid'",
    );
    expect(druidAgentStatementRefusal(sql)).toBeNull();
  });

  test("the index and statistics kinds are refused, each naming why", () => {
    expect(refusal(() => catalogIndexes({ kind: "indexes", schema: "druid" }, literalStandard))).toEqual({
      reasonCode: "SELECTOR_UNSUPPORTED_BY_DIALECT",
      message:
        "Druid keeps no index object, since every dimension is indexed inside its segments, so there is no such inventory to read",
    });
    expect(refusal(() => catalogStatistics({ kind: "statistics", schema: "druid" }, literalStandard))).toEqual({
      reasonCode: "SELECTOR_UNSUPPORTED_BY_DIALECT",
      message:
        "Druid keeps no row count in its catalog, only in the segment list, which is not read here, so there is no such inventory to read",
    });
  });

  test("it composes no estimating plan, since the agent path sends only a SELECT", () => {
    expect(engine.agent.overlay.dialect).not.toHaveProperty("planEstimate");
    expect(engine.agent.overlay.dialect).not.toHaveProperty("profileComposition");
    expect(engine.agent.overlay.dialect).not.toHaveProperty("statistics");
    expect(engine.agent.overlay.dialect.catalogCapture).toBeNull();
  });
});
