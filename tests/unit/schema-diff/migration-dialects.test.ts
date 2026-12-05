import { describe, expect, test } from "bun:test";
import { generateMigrationSQL } from "../../helpers/bundled-migration";
import type { SchemaDiff, TableDiff } from "@/lib/schema-diff/types";
import type { DatabaseType } from "@/lib/types";
import { censusOf } from "../../helpers/engine-census";
import { legacyEngineIds } from "../../helpers/shipped-engines";

function diff(table: Partial<TableDiff>): SchemaDiff {
  return {
    hasChanges: true,
    summary: { added: 1, removed: 1, modified: 1 },
    tables: [{ tableName: "items", action: "modified", columns: [], indexes: [], foreignKeys: [], ...table }],
  };
}

// Every legacy engine declares its ADD/DROP grammar as `migrationColumnGrammar` in its census module
// (tests/helpers/engine-census/), so a future provider cannot silently inherit PostgreSQL's statements. Null means
// there is no table DDL.
const COLUMN_GRAMMAR: readonly (readonly [DatabaseType, readonly [string, string] | null])[] = legacyEngineIds().map(
  (id) => [id, censusOf(id).migrationColumnGrammar],
);

describe("migration dialect regressions (#284)", () => {
  test("some, not all, of the legacy engines write column DDL, so both arms below are read", () => {
    const writing = COLUMN_GRAMMAR.filter(([, grammar]) => grammar !== null);
    expect(writing.length).toBeGreaterThan(0);
    expect(writing.length).toBeLessThan(COLUMN_GRAMMAR.length);
  });

  for (const [dialect, grammar] of COLUMN_GRAMMAR) {
    test(`${dialect}: added and removed columns follow the engine grammar`, () => {
      const sql = generateMigrationSQL(
        diff({
          columns: [
            { action: "added", columnName: "extra", targetType: "integer", changes: [] },
            { action: "removed", columnName: "old", changes: [] },
          ],
        }),
        dialect,
      );
      if (grammar) {
        for (const fragment of grammar) expect(sql).toContain(fragment);
      } else {
        expect(sql).toContain("Cannot generate table DDL");
        expect(sql.split("\n").filter((line) => line.trim() && !line.startsWith("--"))).toEqual([]);
      }
    });
    if (grammar) continue;
    for (const action of ["added", "removed", "modified"] as const) {
      test(`${dialect}: ${action} tables and their indexes/keys never leak SQL DDL`, () => {
        const sql = generateMigrationSQL(
          diff({
            action,
            columns: [{ action: "added", columnName: "id", targetType: "integer", targetIsPrimary: true, changes: [] }],
            indexes: [
              { action: "added", indexName: "i", targetColumns: ["id"], changes: [] },
              { action: "removed", indexName: "old_i", changes: [] },
            ],
            foreignKeys: [
              {
                action: "added",
                columnName: "id",
                targetReferencedTable: "parent",
                targetReferencedColumn: "id",
                changes: [],
              },
              { action: "removed", columnName: "old_id", changes: [] },
            ],
          }),
          dialect,
        );
        expect(sql).toContain("Cannot generate table DDL");
        expect(sql.split("\n").filter((line) => line.trim() && !line.startsWith("--"))).toEqual([]);
      });
    }
  }

  test("Db2 has no transaction wrapper", () => {
    const sql = generateMigrationSQL(diff({ action: "removed" }), "db2");
    expect(sql).toContain("DROP TABLE");
    expect(sql).not.toMatch(/^(BEGIN|COMMIT)/m);
  });

  // Oracle's DEFAULT before NOT NULL left with Oracle's move into its provider package, whose migration DDL declines the
  // added and modified column forms (the parity ledger's migrationDdl gap).

  for (const dialect of ["db2"] as const) {
    test(`${dialect}: drop indexes and foreign keys before their columns`, () => {
      const sql = generateMigrationSQL(
        diff({
          columns: [{ action: "removed", columnName: "old", changes: [] }],
          indexes: [{ action: "removed", indexName: "idx_old", changes: [] }],
          foreignKeys: [{ action: "removed", columnName: "old", changes: [] }],
        }),
        dialect,
      );
      expect(sql.indexOf("DROP INDEX")).toBeLessThan(sql.indexOf("DROP COLUMN"));
      expect(sql.indexOf("DROP CONSTRAINT")).toBeLessThan(sql.indexOf("DROP COLUMN"));
      expect(sql).toContain('DROP INDEX "idx_old";');
      expect(sql).toContain('ALTER TABLE "items" DROP CONSTRAINT "fk_items_old";');
      expect(sql).not.toContain("IF EXISTS");
    });
  }

  for (const dialect of ["db2"] as const) {
    test(`${dialect}: object names cannot escape generated comments with a newline`, () => {
      const attack = "x\r\nDELETE FROM valuable;\n--";
      const sql = generateMigrationSQL(
        diff({
          tableName: attack,
          columns: [{ action: "modified", columnName: attack, targetType: "integer", changes: [] }],
        }),
        dialect,
      );
      const outsideIdentifiers = sql.replace(/"(?:[^"]|"")*"|\[(?:[^\]]|\]\])*\]/g, "identifier");
      expect(outsideIdentifiers).not.toMatch(/^DELETE FROM valuable;$/m);
      // Identifier newlines inside a quoted SQL span remain legal; only comment text is flattened.
      expect(sql).toContain("-- Alter table: x  DELETE FROM valuable; --");
    });
  }
});

describe("index and foreign-key fallback refusals", () => {
  // The fallback refusals of an engine that declines both index and foreign-key clauses left with Databend's move.
  // Databend's declined primary key left with its move: no legacy engine declines one now.
  // Oracle's missing type fallback (VARCHAR2(255)) left with Oracle's move into its provider package.
});
