/**
 * Db2 LUW's agent overlay functions, the four catalog composers its manifest names under
 * `agent.overlay.dialect.catalogRead.compose`, held to the answers Studio's own Db2 overlay gave before the move.
 *
 * `legacy-agent-dialect.json` under tests/fixtures is the output of Studio's engine dialect oracle over `db2` at
 * 367669a4c (`bun tests/fixtures/agent/engine-dialect/golden-engine-dialect.ts db2`), which held the legacy overlay
 * byte for byte: every catalog read per kind and selector, the estimating plan, the statistics probe and the table
 * profile per depth. Studio composes the plan, the probe and the profile from the manifest's data, which states none
 * for Db2, so each composer's own answer is read here against the entries it decides. Studio hands a catalog composer
 * the literal writer the engine's SQL writing names (`sqlWriting.escapeLiteral`, `literalStandard`).
 */
import { describe, expect, test } from "bun:test";
import { type AgentCatalogKind, AgentComposedSqlError } from "@libredb/provider-sdk/agent";
import { literalStandard } from "@libredb/provider-sdk/sql";
import manifest from "../../libredb-provider.json" with { type: "json" };
import { catalogColumns, catalogIndexes, catalogRelations, catalogStatistics, DB2_FUNCTIONS } from "../../src/overlay";
import { pasteReader } from "../../src/paste";
import legacy from "../fixtures/legacy-agent-dialect.json" with { type: "json" };

const golden = legacy.engines.db2;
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

describe("Db2's agent overlay", () => {
  test("the function table serves the four catalog composers, the paste reader and the two request functions under db2 alone, the names the manifest states", () => {
    expect(Object.keys(DB2_FUNCTIONS)).toEqual(["db2"]);
    expect(Object.keys(DB2_FUNCTIONS.db2).sort()).toEqual([
      "catalogColumns",
      "catalogIndexes",
      "catalogRelations",
      "catalogStatistics",
      "db2Select",
      "db2Table",
      "pasteReader",
    ]);
    expect(
      [
        ...Object.values(manifest.engines[0].agent.overlay.dialect.catalogRead.compose),
        manifest.engines[0].connection.connectionString.paste.reader,
        manifest.engines[0].sqlStatements.requestFunctions.table,
        manifest.engines[0].sqlStatements.requestFunctions.select,
      ].sort(),
    ).toEqual(Object.keys(DB2_FUNCTIONS.db2).sort());
    expect(DB2_FUNCTIONS.db2.pasteReader).toBe(pasteReader);
    expect(manifest.engines[0].sqlWriting.escapeLiteral).toBe("literalStandard");
  });

  test("catalog reads are what the legacy golden file records", () => {
    for (const kind of Object.keys(COMPOSERS) as AgentCatalogKind[]) {
      const entries = golden.catalogRead[kind as keyof typeof golden.catalogRead];
      expect(entries.length).toBeGreaterThan(0);
      for (const entry of entries) {
        expect({
          selector: entry.selector,
          sql: outcome(() => COMPOSERS[kind as keyof typeof COMPOSERS]({ ...entry.selector, kind }, literalStandard)),
        }).toEqual(entry);
      }
    }
  });

  test("the legacy dialect composed no estimating plan, no statistics probe and no table profile, and the manifest states none", () => {
    expect(golden.estimatingExplain.every((entry) => "reasonCode" in entry.composed)).toBe(true);
    expect(golden.statisticsAvailabilityProbe).toBeNull();
    expect(Object.values(golden.tableProfile).every((depth) => "reasonCode" in depth)).toBe(true);
    const { dialect } = manifest.engines[0].agent.overlay;
    for (const member of ["planEstimate", "profileComposition", "statistics"])
      expect(dialect).not.toHaveProperty(member);
    expect(dialect.catalogCapture).toBeNull();
  });

  test("a selector narrows with the literal the engine's SQL writing names, its quote doubled", () => {
    expect(catalogStatistics({ kind: "statistics", schema: "APP", table: "O'RDERS" }, literalStandard)).toBe(
      'SELECT RTRIM(t.TABSCHEMA) AS "table_schema", t.TABNAME AS "table_name", NULLIF(t.CARD, -1) AS "estimated_rows" ' +
        "FROM SYSCAT.TABLES t WHERE t.TYPE IN ('T', 'S') AND t.OWNERTYPE <> 'S' AND t.TABSCHEMA = 'APP' " +
        "AND t.TABNAME = 'O''RDERS' ORDER BY t.TABSCHEMA, t.TABNAME",
    );
  });
});
