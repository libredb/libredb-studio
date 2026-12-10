import { describe, expect, test } from "bun:test";
import { generateMigrationSQL } from "../../helpers/bundled-migration";
import type { SchemaDiff, TableDiff } from "@/lib/schema-diff/types";

function diff(table: Partial<TableDiff>): SchemaDiff {
  return {
    hasChanges: true,
    summary: { added: 1, removed: 1, modified: 1 },
    tables: [{ tableName: "items", action: "modified", columns: [], indexes: [], foreignKeys: [], ...table }],
  };
}

describe("migration dialect regressions (#284)", () => {
  // Oracle's DEFAULT before NOT NULL left with Oracle's move into its provider package, whose migration DDL declines the
  // added and modified column forms (the parity ledger's migrationDdl gap).

  for (const dialect of ["postgres"] as const) {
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
