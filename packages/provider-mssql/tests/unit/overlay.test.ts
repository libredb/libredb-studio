/**
 * SQL Server's agent overlay functions, the seven its manifest names under `agent.overlay.dialect`, held to the answers
 * Studio's own SQL Server overlay gave before the move.
 *
 * `legacy-agent-dialect.json` under tests/fixtures is the output of Studio's engine dialect oracle over `mssql` at
 * 99045ca7a (`bun tests/fixtures/agent/engine-dialect/golden-engine-dialect.ts mssql`), which held the legacy overlay
 * byte for byte: every catalog read per kind and selector, the estimating plan, the statistics probe and the table
 * profile per depth. Studio composes the plan, the probe and the profile's aggregate itself from the manifest's data and
 * these functions, so here each function's own answer is read against the entries it decides. Studio hands a catalog
 * composer the literal writer the engine's SQL writing names (`sqlWriting.escapeLiteral`, `literalUnicode`), and a
 * shape test Studio's table profile constants: the email `LIKE` pattern `%_@_%._%` and a digit run of 9
 * (`EMAIL_SHAPE` and `DIGIT_RUN_LENGTH` in src/lib/agent/table-profile.ts at 99045ca7a).
 */
import { describe, expect, test } from "bun:test";
import { AgentComposedSqlError, type AgentCatalogKind } from "@libredb/provider-sdk/agent";
import { literalUnicode } from "@libredb/provider-sdk/sql";
import {
  catalogColumns,
  catalogIndexes,
  catalogRelations,
  catalogStatistics,
  digitRunShapeTest,
  emailShapeTest,
  MSSQL_FUNCTIONS,
  statisticsBuild,
} from "../../src/overlay";
import { pasteReader } from "../../src/paste";
import legacy from "../fixtures/legacy-agent-dialect.json" with { type: "json" };

const golden = legacy.engines.mssql;
const COMPOSERS = {
  columns: catalogColumns,
  relations: catalogRelations,
  indexes: catalogIndexes,
  statistics: catalogStatistics,
} as const;

/** Studio's table profile constants, which it passes into the shape tests. */
const EMAIL_SHAPE = "%_@_%._%";
const DIGIT_RUN_LENGTH = 9;

/** A composed statement, or the composer's own refusal as the golden file records it. */
function outcome(compose: () => string): string | { reasonCode: string; message: string } {
  try {
    return compose();
  } catch (error) {
    if (error instanceof AgentComposedSqlError) return { reasonCode: error.reasonCode, message: error.message };
    throw error;
  }
}

describe("SQL Server's agent overlay", () => {
  test("the function table serves the seven overlay functions, the two SQL writing functions, the three migration functions and the paste reader under mssql alone", () => {
    expect(Object.keys(MSSQL_FUNCTIONS)).toEqual(["mssql"]);
    expect(Object.keys(MSSQL_FUNCTIONS.mssql).sort()).toEqual([
      "catalogColumns",
      "catalogIndexes",
      "catalogRelations",
      "catalogStatistics",
      "digitRunShapeTest",
      "emailShapeTest",
      "mssqlAddColumn",
      "mssqlBoundEdit",
      "mssqlDropIndex",
      "mssqlLiteral",
      "mssqlModifyColumn",
      "pasteReader",
      "statisticsBuild",
    ]);
    expect(MSSQL_FUNCTIONS.mssql.catalogColumns).toBe(catalogColumns);
    expect(MSSQL_FUNCTIONS.mssql.pasteReader).toBe(pasteReader);
    expect(MSSQL_FUNCTIONS.mssql.statisticsBuild).toBe(statisticsBuild);
  });

  test("catalog reads and the table profile's shape tests are what the legacy golden file records", () => {
    for (const kind of Object.keys(COMPOSERS) as AgentCatalogKind[]) {
      const entries = golden.catalogRead[kind];
      expect(entries.length).toBeGreaterThan(0);
      for (const entry of entries) {
        expect({
          selector: entry.selector,
          sql: outcome(() => COMPOSERS[kind]({ ...entry.selector, kind }, literalUnicode)),
        }).toEqual(entry);
      }
    }

    // Each shaped and digit-run count of the pattern profile is the shape test over that column's quoted name.
    const pattern = golden.tableProfile.pattern;
    const quoted = new Map([...pattern.matchAll(/count\((\[[^\]]+\])\) AS present_(\d+)/g)].map((m) => [m[2], m[1]]));
    const shaped = [...pattern.matchAll(/count\(CASE WHEN (.+?) THEN 1 END\) AS (shaped|digits)_(\d+)/g)];
    expect(shaped.length).toBe(4);
    for (const [, shapeTest, shape, index] of shaped) {
      const column = quoted.get(index ?? "") ?? "";
      expect(column).not.toBe("");
      expect(shapeTest).toBe(
        shape === "shaped" ? emailShapeTest(column, EMAIL_SHAPE) : digitRunShapeTest(column, DIGIT_RUN_LENGTH),
      );
    }
  });

  test("the legacy dialect's data members are the session-mode plan, no statistics probe and the measured types", () => {
    // The estimating plan is a session mode, so the statement travels unchanged with mode estimate-plan.
    expect(golden.estimatingExplain[0]).toEqual({
      sql: "SELECT 1",
      composed: { sql: "SELECT 1", mode: "estimate-plan" },
    });
    expect(golden.statisticsAvailabilityProbe).toBeNull();
    // `text`, `ntext` and `image` leave the projection; `xml`, `geography` and `geometry` keep no distinct count.
    expect(golden.tableProfile.distribution).not.toContain("[c_text]");
    expect(golden.tableProfile.distribution).toContain("count([c_xml]) AS present_7, count([c_geography])");
  });

  test("a selector narrows with the N literal the engine's SQL writing names, its quote doubled", () => {
    expect(catalogStatistics({ kind: "statistics", schema: "dbo", table: "o'rders" }, literalUnicode)).toBe(
      "SELECT s.name AS table_schema, o.name AS table_name, SUM(p.rows) AS estimated_rows " +
        "FROM sys.objects o JOIN sys.schemas s ON s.schema_id = o.schema_id " +
        "JOIN sys.partitions p ON p.object_id = o.object_id AND p.index_id IN (0, 1) " +
        "WHERE o.type = 'U' AND o.is_ms_shipped = 0 AND s.name NOT IN ('sys', 'INFORMATION_SCHEMA') " +
        "AND s.name = N'dbo' AND o.name = N'o''rders' GROUP BY s.name, o.name ORDER BY s.name, o.name",
    );
  });

  test("keys one estimate per user table by schema and table, an unreadable count absent, and no column statistics", () => {
    const byTable = statisticsBuild([
      { table_schema: "dbo", table_name: "orders", estimated_rows: 1200 },
      { table_schema: "Sales", table_name: "lines", estimated_rows: "40" },
      { table_schema: "dbo", table_name: "empty", estimated_rows: 0 },
      { table_schema: "dbo", table_name: "odd", estimated_rows: "not a number" },
    ]);

    expect(byTable.get("dbo.orders")).toEqual({ estimatedRows: 1200, columns: [] });
    expect(byTable.get("Sales.lines")).toEqual({ estimatedRows: 40, columns: [] });
    expect(byTable.get("dbo.empty")).toEqual({ estimatedRows: 0, columns: [] });
    expect(byTable.get("dbo.odd")).toEqual({ estimatedRows: null, columns: [] });
    expect(byTable.size).toBe(4);
  });
});
