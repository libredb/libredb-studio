/**
 * Oracle's agent overlay functions, the four catalog composers its manifest names under `agent.overlay.dialect`, held
 * to the answers Studio's own Oracle overlay gave before the move.
 *
 * `legacy-agent-dialect.json` under tests/fixtures is the output of Studio's engine dialect oracle over `oracle` at
 * 06446c4c0 (`bun tests/fixtures/agent/engine-dialect/golden-engine-dialect.ts oracle`), which held the legacy overlay
 * byte for byte: every catalog read per kind and selector, the estimating plan, the statistics probe and the table
 * profile per depth. Studio composes the rest from the manifest's data, so here each composer's own answer is read
 * against the entries it decides, and the refusals the legacy overlay's unsupported members gave are pinned as the
 * golden file records them. Studio hands a catalog composer the literal writer the engine's SQL writing names
 * (`sqlWriting.escapeLiteral`, `literalStandard`), and the selector cases are those of Studio's composed SQL tests
 * (the Oracle block of `composeCatalogRead` in tests/unit/lib/agent/composed-sql.test.ts at 06446c4c0).
 */
import { describe, expect, test } from "bun:test";
import { AgentComposedSqlError, type AgentCatalogKind } from "@libredb/provider-sdk/agent";
import { literalStandard } from "@libredb/provider-sdk/sql";
import {
  catalogColumns,
  catalogIndexes,
  catalogRelations,
  catalogStatistics,
  ORACLE_FUNCTIONS,
} from "../../src/overlay";
import legacy from "../fixtures/legacy-agent-dialect.json" with { type: "json" };

const golden = legacy.engines.oracle;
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

const EXCLUDED = (column: string) =>
  `${column} NOT IN (SELECT u.USERNAME FROM SYS.ALL_USERS u WHERE u.ORACLE_MAINTAINED = 'Y')`;

describe("Oracle's agent overlay", () => {
  test("the function table serves the four catalog composers, the two SQL writing functions and the three migration functions under oracle alone", () => {
    expect(Object.keys(ORACLE_FUNCTIONS)).toEqual(["oracle"]);
    expect(Object.keys(ORACLE_FUNCTIONS.oracle).sort()).toEqual([
      "catalogColumns",
      "catalogIndexes",
      "catalogRelations",
      "catalogStatistics",
      "oracleAddColumn",
      "oracleBoundEdit",
      "oracleColumnDef",
      "oracleLiteral",
      "oracleModifyColumn",
    ]);
    expect(ORACLE_FUNCTIONS.oracle.catalogColumns).toBe(catalogColumns);
    expect(ORACLE_FUNCTIONS.oracle.catalogStatistics).toBe(catalogStatistics);
  });

  test("catalog reads are what the legacy golden file records", () => {
    for (const kind of Object.keys(COMPOSERS) as AgentCatalogKind[]) {
      const entries = golden.catalogRead[kind];
      expect(entries.length).toBeGreaterThan(0);
      for (const entry of entries) {
        expect({
          selector: entry.selector,
          sql: outcome(() => COMPOSERS[kind]({ ...entry.selector, kind }, literalStandard)),
        }).toEqual(entry);
      }
    }
  });

  test("the legacy dialect's other members were unsupported: no plan, no statistics probe and no table profile", () => {
    expect(golden.estimatingExplain[0]).toEqual({
      sql: "SELECT 1",
      composed: {
        reasonCode: "UNSUPPORTED_DIALECT",
        message: 'no verified estimating EXPLAIN for provider type "oracle"',
      },
    });
    expect(golden.statisticsAvailabilityProbe).toBeNull();
    expect(golden.tableProfile.basic).toEqual({
      reasonCode: "UNSUPPORTED_DIALECT",
      message: 'no verified profile composition for provider type "oracle"',
    });
  });

  test("each kind is exactly the statement below, every dictionary view named SYS.<view>", () => {
    const selector = { schema: "APP", table: "ORDERS" };
    expect(catalogColumns({ ...selector, kind: "columns" }, literalStandard)).toBe(
      'SELECT c.OWNER AS "table_schema", c.TABLE_NAME AS "table_name", c.COLUMN_NAME AS "column_name", ' +
        'c.DATA_TYPE AS "data_type", c.NULLABLE AS "is_nullable", c.COLUMN_ID AS "ordinal_position" ' +
        `FROM SYS.ALL_TAB_COLUMNS c WHERE ${EXCLUDED("c.OWNER")} AND c.OWNER = 'APP' AND c.TABLE_NAME = 'ORDERS' ` +
        "ORDER BY c.OWNER, c.TABLE_NAME, c.COLUMN_ID",
    );
    expect(catalogStatistics({ ...selector, kind: "statistics" }, literalStandard)).toBe(
      'SELECT t.OWNER AS "table_schema", t.TABLE_NAME AS "table_name", t.NUM_ROWS AS "estimated_rows" ' +
        `FROM SYS.ALL_TABLES t WHERE ${EXCLUDED("t.OWNER")} AND t.OWNER = 'APP' AND t.TABLE_NAME = 'ORDERS' ` +
        "ORDER BY t.OWNER, t.TABLE_NAME",
    );
  });

  test("no kind names a dictionary view without SYS.", () => {
    for (const kind of Object.keys(COMPOSERS) as AgentCatalogKind[]) {
      const sql = COMPOSERS[kind]({ kind }, literalStandard);
      expect(
        [...sql.matchAll(/(?<![\w.$#])(?:ALL|USER|DBA)_[A-Z_$#]+/g)].map((m) => m[0]),
        kind,
      ).toEqual([]);
      for (const [, source] of sql.matchAll(/\b(?:FROM|JOIN)\s+([A-Za-z_$#][\w$#.]*)/g)) {
        expect(source?.startsWith("SYS."), `${kind}: ${source}`).toBe(true);
      }
    }
  });

  test("a selector narrows with the standard literal the engine's SQL writing names, its quote doubled", () => {
    expect(catalogIndexes({ kind: "indexes", schema: "APP", table: "O'RDERS" }, literalStandard)).toContain(
      "AND i.TABLE_OWNER = 'APP' AND i.TABLE_NAME = 'O''RDERS' ORDER BY",
    );
    expect(catalogRelations({ kind: "relations", schema: "APP" }, literalStandard)).toContain(
      "AND c.OWNER = 'APP' ORDER BY c.OWNER, c.TABLE_NAME, c.CONSTRAINT_NAME, cc.POSITION",
    );
  });
});
