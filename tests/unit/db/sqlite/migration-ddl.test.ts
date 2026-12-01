/**
 * The migration Studio writes for SQLite: SQLite's cases moved out of the shared tests
 * tests/unit/schema-diff/index-migration.test.ts, tests/unit/schema-diff/migration-dialects.test.ts and
 * tests/unit/schema-diff/migration-generator.test.ts, each with its title, describe path, inputs and assertions kept,
 * two of them run against an in-memory SQLite database. The generator's rules over every engine stay in those files.
 * SQLite's switch removes tests/unit/db/sqlite/ whole and names each title here in its case table.
 */
import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import type { DetailedObject } from "@/lib/db/detailed-object";
import { diffSchemas } from "@/lib/schema-diff/diff-engine";
import type { SchemaDiff, TableDiff } from "@/lib/schema-diff/types";
import { generateMigrationSQL } from "../../../helpers/bundled-migration";
import { makeAddedTableDiff, makeModifiedTableDiff } from "../../../helpers/schema-diff-fixtures";

/** A table `items` with `columns` and one index over `indexColumns`, as tests/unit/schema-diff/index-migration.test.ts builds it. */
function table(columns: string[], indexColumns: string[], unique = false): DetailedObject {
  return {
    name: "items",
    kind: "table",
    path: ["items"],
    columns: columns.map((name) => ({ name, type: "INTEGER", nullable: true, isPrimary: false })),
    indexes: [{ name: "idx_items", columns: indexColumns, unique }],
    foreignKeys: [],
  };
}

/** A diff of one modified table `items`, as tests/unit/schema-diff/migration-dialects.test.ts builds it. */
function diff(table: Partial<TableDiff>): SchemaDiff {
  return {
    hasChanges: true,
    summary: { added: 1, removed: 1, modified: 1 },
    tables: [{ tableName: "items", action: "modified", columns: [], indexes: [], foreignKeys: [], ...table }],
  };
}

describe("schema comparison through index migration", () => {
  test("a composite index's order is a schema change and is applied to SQLite", () => {
    const source = table(["a", "b"], ["a", "b"]);
    const target = table(["a", "b"], ["b", "a"]);
    const diff = diffSchemas([source], [target]);
    expect(diff.hasChanges).toBe(true);
    expect(Array.isArray(source.indexes) && source.indexes[0].columns).toEqual(["a", "b"]);
    expect(Array.isArray(target.indexes) && target.indexes[0].columns).toEqual(["b", "a"]);
    const db = new Database(":memory:");
    try {
      db.exec("CREATE TABLE items (a INTEGER, b INTEGER); CREATE INDEX idx_items ON items (a, b)");
      db.exec(generateMigrationSQL(diff, "sqlite"));
      expect(
        db
          .query<{ name: string }, []>("PRAGMA index_info(idx_items)")
          .all()
          .map((row) => row.name),
      ).toEqual(["b", "a"]);
    } finally {
      db.close();
    }
  });

  test("a uniqueness change actually enforces the target constraint", () => {
    const diff = diffSchemas([table(["a"], ["a"])], [table(["a"], ["a"], true)]);
    const db = new Database(":memory:");
    try {
      db.exec("CREATE TABLE items (a INTEGER); CREATE INDEX idx_items ON items (a); INSERT INTO items VALUES (1)");
      db.exec(generateMigrationSQL(diff, "sqlite"));
      expect(() => db.exec("INSERT INTO items VALUES (1)")).toThrow();
      expect(db.query<{ a: number }, []>("SELECT a FROM items").all()).toEqual([{ a: 1 }]);
    } finally {
      db.close();
    }
  });
});

describe("migration dialect regressions (#284)", () => {
  for (const dialect of ["sqlite"] as const) {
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

describe("generateMigrationSQL: CREATE TABLE", () => {
  test("sqlite uses double-quoted identifiers and no BEGIN/COMMIT", () => {
    const sql = generateMigrationSQL(makeAddedTableDiff(), "sqlite");
    expect(sql).toContain('CREATE TABLE "users"');
    expect(sql).not.toContain("BEGIN;");
    expect(sql).not.toContain("COMMIT;");
  });
});

describe("generateMigrationSQL: ALTER TABLE", () => {
  test("sqlite: column drop produces comment", () => {
    const sql = generateMigrationSQL(makeModifiedTableDiff(), "sqlite");
    expect(sql).toContain('-- SQLite: Cannot drop column "legacy_col" directly');
    expect(sql).toContain('-- SQLite: Cannot alter column "name" type directly');
  });
});

describe("generateMigrationSQL: foreign keys in ALTER", () => {
  test("SQLite FK drop produces comment", () => {
    const sql = generateMigrationSQL(makeModifiedTableDiff(), "sqlite");
    expect(sql).toContain("-- SQLite: Cannot drop foreign key directly");
  });
});
