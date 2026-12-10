/**
 * MySQL's agent overlay functions, the six its manifest names under `agent.overlay.dialect`, held to the answers
 * Studio's own MySQL overlay gave before the move. The table's two plan functions are read by ./plan.test.ts.
 *
 * `legacy-agent-dialect.json` under tests/fixtures is the output of Studio's engine dialect oracle over `mysql` at
 * a3e79b594 (`bun tests/fixtures/agent/engine-dialect/golden-engine-dialect.ts mysql`), which held the legacy overlay
 * byte for byte: every catalog read per kind and selector, the estimating plan, the statistics probe and the table
 * profile per depth. Studio composes the plan, the probe and the profile's aggregate itself from the manifest's data and
 * these functions, so here each function's own answer is read against the entries it decides. Studio hands a catalog
 * composer the literal writer the engine's SQL writing names (`sqlWriting.escapeLiteral`, `literalDoubleAndBackslash`),
 * and a shape test Studio's table profile constants: the email `LIKE` pattern `%_@_%._%` and a digit run of 9
 * (`EMAIL_SHAPE` and `DIGIT_RUN_LENGTH` in src/lib/agent/table-profile.ts at a3e79b594).
 */
import { describe, expect, test } from "bun:test";
import { AgentComposedSqlError, type AgentCatalogKind } from "@libredb/provider-sdk/agent";
import { literalDoubleAndBackslash } from "@libredb/provider-sdk/sql";
import {
  catalogColumns,
  catalogIndexes,
  catalogRelations,
  catalogStatistics,
  digitRunShapeTest,
  emailShapeTest,
  MYSQL_FUNCTIONS,
} from "../../src/overlay";
import { pasteReader } from "../../src/paste";
import legacy from "../fixtures/legacy-agent-dialect.json" with { type: "json" };

const golden = legacy.engines.mysql;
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

describe("MySQL's agent overlay", () => {
  test("the function table serves the six overlay functions, the two migration functions, the paste reader, the discovery function and the two plan functions under mysql alone", () => {
    expect(Object.keys(MYSQL_FUNCTIONS)).toEqual(["mysql"]);
    expect(Object.keys(MYSQL_FUNCTIONS.mysql).sort()).toEqual([
      "catalogColumns",
      "catalogIndexes",
      "catalogRelations",
      "catalogStatistics",
      "digitRunShapeTest",
      "discoveredConnection",
      "emailShapeTest",
      "mysqlDropForeignKey",
      "mysqlDropIndex",
      "pasteReader",
      // The plan's two functions (./plan.test.ts).
      "planStatement",
      "renderPlan",
    ]);
    expect(MYSQL_FUNCTIONS.mysql.pasteReader).toBe(pasteReader);
    expect(MYSQL_FUNCTIONS.mysql.catalogColumns).toBe(catalogColumns);
    expect(MYSQL_FUNCTIONS.mysql.digitRunShapeTest).toBe(digitRunShapeTest);
  });

  test("catalog reads and the table profile's shape tests are what the legacy golden file records", () => {
    for (const kind of Object.keys(COMPOSERS) as AgentCatalogKind[]) {
      const entries = golden.catalogRead[kind];
      expect(entries.length).toBeGreaterThan(0);
      for (const entry of entries) {
        expect({
          selector: entry.selector,
          sql: outcome(() => COMPOSERS[kind]({ ...entry.selector, kind }, literalDoubleAndBackslash)),
        }).toEqual(entry);
      }
    }

    // Each shaped and digit-run count of the pattern profile is the shape test over that column's quoted name.
    const pattern = golden.tableProfile.pattern;
    const quoted = new Map([...pattern.matchAll(/count\((`[^`]+`)\) AS present_(\d+)/g)].map((m) => [m[2], m[1]]));
    const shaped = [...pattern.matchAll(/count\(CASE WHEN (.+?) THEN 1 END\) AS (shaped|digits)_(\d+)/g)];
    expect(shaped.length).toBeGreaterThan(0);
    for (const [, shapeTest, shape, index] of shaped) {
      const column = quoted.get(index ?? "") ?? "";
      expect(column).not.toBe("");
      expect(shapeTest).toBe(
        shape === "shaped" ? emailShapeTest(column, EMAIL_SHAPE) : digitRunShapeTest(column, DIGIT_RUN_LENGTH),
      );
    }
  });

  test("the legacy dialect's data members are the EXPLAIN FORMAT=JSON prefix and no statistics probe", () => {
    // The estimating plan is a statement prefix, so the statement travels with it and runs as itself.
    expect(golden.estimatingExplain[0]).toEqual({
      sql: "SELECT 1",
      composed: { sql: "EXPLAIN FORMAT=JSON SELECT 1", mode: "execute" },
    });
    expect(golden.statisticsAvailabilityProbe).toBeNull();
    // No type is incomparable on this family: every column keeps its distinct count, json and geometry included.
    expect(golden.tableProfile.distribution).toContain("count(DISTINCT `c_json`)");
    expect(golden.tableProfile.distribution).toContain("count(DISTINCT `c_geometry`)");
  });

  test("a selector narrows with the literal the engine's SQL writing names, its quote doubled", () => {
    expect(catalogStatistics({ kind: "statistics", schema: "app", table: "o'rders" }, literalDoubleAndBackslash)).toBe(
      "SELECT table_schema AS table_schema, table_name AS table_name, table_rows AS estimated_rows " +
        "FROM information_schema.tables " +
        "WHERE table_type = 'BASE TABLE' AND table_schema NOT IN ('information_schema', 'performance_schema', 'mysql', 'sys') " +
        "AND table_schema = 'app' AND table_name = 'o''rders' ORDER BY table_schema, table_name",
    );
  });

  test("a selector carrying a backslash is refused before any literal is written", () => {
    expect(
      outcome(() => catalogColumns({ kind: "columns", schema: "app", table: "a\\b" }, literalDoubleAndBackslash)),
    ).toEqual({
      reasonCode: "INVALID_SELECTOR",
      message:
        'catalog selector "table" carries a backslash, which no dialect-less reading of a quoted literal settles',
    });
  });
});
