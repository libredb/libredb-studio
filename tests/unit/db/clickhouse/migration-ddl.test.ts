/**
 * ClickHouse's migration DDL: ClickHouse's cases moved out of the shared tests
 * tests/unit/schema-diff/migration-generator.test.ts (its ALTER describe whole, with its measurement comments, and its
 * case of the describe on a default emitted as SQL), tests/unit/schema-diff/migration-dialects.test.ts (its two index
 * and foreign-key refusal cases) and tests/unit/schema-diff/index-migration.test.ts (its modified index case), each with
 * its title, describe path, inputs and assertions kept; a formatted case moves as a one-engine loop, so the printed
 * title is the same. `makeClickhouseAddedColumnDiff` moved with its only cases, and `makeModifiedColumnDiff`, `diff`
 * and `table` are copied. The rules over every engine stay in those files, and the column statements ClickHouse stood
 * in for on a planted SQL package engine in tests/unit/schema-diff/declared-column-statements.test.ts. ClickHouse's
 * switch removes tests/unit/db/clickhouse/ whole and names each title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import type { DetailedObject } from "@/lib/db/detailed-object";
import { diffSchemas } from "@/lib/schema-diff/diff-engine";
import type { ColumnDiff, SchemaDiff, TableDiff } from "@/lib/schema-diff/types";
import { generateMigrationSQL } from "../../../helpers/bundled-migration";
import { makeModifiedTableDiff } from "../../../helpers/schema-diff-fixtures";

function makeModifiedColumnDiff(col: Partial<ColumnDiff>): SchemaDiff {
  return {
    tables: [
      {
        action: "modified",
        tableName: "events",
        columns: [{ action: "modified", columnName: "note", changes: ["Changed"], ...col }],
        indexes: [],
        foreignKeys: [],
      },
    ],
    summary: { added: 0, removed: 0, modified: 1 },
    hasChanges: true,
  };
}

function makeClickhouseAddedColumnDiff(col: Partial<ColumnDiff>): SchemaDiff {
  return {
    tables: [
      {
        action: "modified",
        tableName: "events",
        columns: [{ action: "added", columnName: "y", changes: ["Added"], ...col }],
        indexes: [],
        foreignKeys: [],
      },
    ],
    summary: { added: 0, removed: 0, modified: 1 },
    hasChanges: true,
  };
}

describe("generateMigrationSQL: ClickHouse ALTER", () => {
  test("modified column uses MODIFY COLUMN, not PostgreSQL ALTER COLUMN", () => {
    const sql = generateMigrationSQL(makeModifiedTableDiff(), "clickhouse");
    expect(sql).toContain('ALTER TABLE "users" MODIFY COLUMN "name" varchar(255) DEFAULT \'unknown\';');
    expect(sql).not.toContain("ALTER COLUMN");
    expect(sql).not.toContain("SET NOT NULL");
  });

  test("a nullability change rides in the declared type instead of a NULL modifier", () => {
    const sql = generateMigrationSQL(
      makeModifiedColumnDiff({
        sourceType: "String",
        targetType: "Nullable(String)",
        sourceNullable: false,
        targetNullable: true,
      }),
      "clickhouse",
    );
    expect(sql).toContain('ALTER TABLE "events" MODIFY COLUMN "note" Nullable(String);');
    expect(sql).not.toContain("DROP NOT NULL");
    expect(sql).not.toContain("NOT NULL");
  });

  test("dropping a default emits the explicit REMOVE DEFAULT form", () => {
    const sql = generateMigrationSQL(
      makeModifiedColumnDiff({ sourceType: "String", targetType: "String", sourceDefault: "'n/a'" }),
      "clickhouse",
    );
    expect(sql).toContain('ALTER TABLE "events" MODIFY COLUMN "note" String;');
    expect(sql).toContain('ALTER TABLE "events" MODIFY COLUMN "note" REMOVE DEFAULT;');
    expect(sql).not.toContain("DROP DEFAULT");
  });

  test("modified column falls back to String when neither type is known", () => {
    const sql = generateMigrationSQL(makeModifiedColumnDiff({}), "clickhouse");
    expect(sql).toContain('MODIFY COLUMN "note" String;');
    expect(sql).not.toContain("REMOVE DEFAULT");
  });

  // `clickhouse/introspect.ts:readDefault` reports a computed column's default as
  // "<KIND> <expression>", so the DEFAULT keyword must not be prefixed onto it. Live-probed against
  // clickhouse-server 26.7.1.1315: `DEFAULT MATERIALIZED toYear(d)` is a syntax error (code 62).
  test("a MATERIALIZED default is emitted verbatim, never behind the DEFAULT keyword", () => {
    const sql = generateMigrationSQL(
      makeModifiedColumnDiff({ targetType: "Int32", targetDefault: "MATERIALIZED toYear(d)" }),
      "clickhouse",
    );
    expect(sql).toContain('ALTER TABLE "events" MODIFY COLUMN "note" Int32 MATERIALIZED toYear(d);');
    expect(sql).not.toContain("DEFAULT MATERIALIZED");
  });

  test("an added column with a MATERIALIZED default is emitted verbatim too", () => {
    const sql = generateMigrationSQL(
      makeClickhouseAddedColumnDiff({ targetType: "Int32", targetDefault: "MATERIALIZED toYear(d)" }),
      "clickhouse",
    );
    expect(sql).toContain('ALTER TABLE "events" ADD COLUMN "y" Int32 MATERIALIZED toYear(d);');
    expect(sql).not.toContain("DEFAULT MATERIALIZED");
  });

  test("an added column with an ALIAS or EPHEMERAL default names its own clause", () => {
    const alias = generateMigrationSQL(
      makeClickhouseAddedColumnDiff({ targetType: "Int32", targetDefault: "ALIAS toYear(d)" }),
      "clickhouse",
    );
    expect(alias).toContain('ADD COLUMN "y" Int32 ALIAS toYear(d);');
    const ephemeral = generateMigrationSQL(
      makeClickhouseAddedColumnDiff({ targetType: "String", targetDefault: "EPHEMERAL 'e'" }),
      "clickhouse",
    );
    expect(ephemeral).toContain("ADD COLUMN \"y\" String EPHEMERAL 'e';");
    expect(alias + ephemeral).not.toContain("DEFAULT ALIAS");
    expect(alias + ephemeral).not.toContain("DEFAULT EPHEMERAL");
  });

  test("an added column with a plain default keeps the DEFAULT keyword", () => {
    const sql = generateMigrationSQL(
      makeClickhouseAddedColumnDiff({ targetType: "String", targetDefault: "'n/a'" }),
      "clickhouse",
    );
    expect(sql).toContain("ADD COLUMN \"y\" String DEFAULT 'n/a';");
  });

  test("CREATE TABLE emits a MATERIALIZED column without the DEFAULT keyword", () => {
    const diff: SchemaDiff = {
      tables: [
        {
          action: "added",
          tableName: "events",
          columns: [
            { action: "added", columnName: "d", targetType: "Date", changes: ["Added"] },
            {
              action: "added",
              columnName: "y",
              targetType: "Int32",
              targetDefault: "MATERIALIZED toYear(d)",
              changes: ["Added"],
            },
          ],
          indexes: [],
          foreignKeys: [],
        },
      ],
      summary: { added: 1, removed: 0, modified: 0 },
      hasChanges: true,
    };
    const sql = generateMigrationSQL(diff, "clickhouse");
    expect(sql).toContain('"y" Int32 MATERIALIZED toYear(d)');
    expect(sql).not.toContain("DEFAULT MATERIALIZED");
  });

  test("dropping a MATERIALIZED property removes that kind, not DEFAULT", () => {
    const sql = generateMigrationSQL(
      makeModifiedColumnDiff({ targetType: "Int32", sourceDefault: "MATERIALIZED toYear(d)" }),
      "clickhouse",
    );
    expect(sql).toContain('ALTER TABLE "events" MODIFY COLUMN "note" REMOVE MATERIALIZED;');
    expect(sql).not.toContain("REMOVE DEFAULT");
  });

  test("dropping an ALIAS property removes that kind", () => {
    const sql = generateMigrationSQL(
      makeModifiedColumnDiff({ targetType: "Int32", sourceDefault: "ALIAS toYear(d)" }),
      "clickhouse",
    );
    expect(sql).toContain('ALTER TABLE "events" MODIFY COLUMN "note" REMOVE ALIAS;');
  });

  // Introducing an ephemeral property IS valid (live-probed: accepted as long as the table keeps a
  // physical column): it is only its removal that ClickHouse has no syntax for, see the next case.
  test("an EPHEMERAL target default is emitted as its own clause", () => {
    const sql = generateMigrationSQL(
      makeModifiedColumnDiff({ targetType: "String", targetDefault: "EPHEMERAL 'e'" }),
      "clickhouse",
    );
    expect(sql).toContain('ALTER TABLE "events" MODIFY COLUMN "note" String EPHEMERAL \'e\';');
    expect(sql).not.toContain("DEFAULT EPHEMERAL");
  });

  // REMOVE accepts DEFAULT, MATERIALIZED or ALIAS only (live-probed, EPHEMERAL is rejected with
  // code 62), so the honest answer is a comment rather than a statement that cannot run.
  test("an EPHEMERAL property cannot be removed, so it is reported instead of emitted", () => {
    const sql = generateMigrationSQL(
      makeModifiedColumnDiff({ targetType: "String", sourceDefault: "EPHEMERAL 'e'" }),
      "clickhouse",
    );
    expect(sql).toContain('-- ClickHouse: Cannot remove the EPHEMERAL property of column "note".');
    expect(sql).not.toContain("REMOVE EPHEMERAL");
    expect(sql).not.toContain('MODIFY COLUMN "note" REMOVE');
  });
});

describe("generateMigrationSQL: a default is emitted as SQL, not as its value", () => {
  // The ClickHouse arm reads the TEXT for its kind keyword, so it has to read the same text
  // it emits, or a MATERIALIZED property would be emitted behind a DEFAULT keyword.
  test("the ClickHouse kind is read from the SQL text it emits", () => {
    const sql = generateMigrationSQL(
      makeModifiedColumnDiff({
        targetType: "Int32",
        targetDefault: "toYear(d)",
        targetDefaultSql: "MATERIALIZED toYear(d)",
      }),
      "clickhouse",
    );
    expect(sql).toContain('MODIFY COLUMN "note" Int32 MATERIALIZED toYear(d);');
    expect(sql).not.toContain("DEFAULT MATERIALIZED");
  });
});

function diff(table: Partial<TableDiff>): SchemaDiff {
  return {
    hasChanges: true,
    summary: { added: 1, removed: 1, modified: 1 },
    tables: [{ tableName: "items", action: "modified", columns: [], indexes: [], foreignKeys: [], ...table }],
  };
}

describe("index and foreign-key fallback refusals", () => {
  for (const dialect of ["clickhouse"] as const) {
    for (const action of ["added", "modified"] as const) {
      test(`${dialect}: ${action} table keeps columns but refuses unsupported index/FK clauses`, () => {
        const sql = generateMigrationSQL(
          diff({
            action,
            columns: [{ action: "added", columnName: "id", targetType: "integer", changes: [] }],
            indexes: [
              { action: "added", indexName: "idx", targetColumns: ["id"], changes: [] },
              { action: "removed", indexName: "old_idx", changes: [] },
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
        expect(sql).toContain('"id" integer');
        expect(sql).toContain("Cannot generate index DDL");
        expect(sql).toContain("Cannot add a foreign key");
        if (action === "modified") expect(sql).toContain("Cannot drop a foreign key");
        expect(sql).not.toMatch(/^(CREATE (UNIQUE )?INDEX|DROP INDEX|ALTER TABLE .* (ADD|DROP) CONSTRAINT)/m);
      });
    }
  }
});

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

describe("schema comparison through index migration", () => {
  for (const dialect of ["clickhouse"] as const) {
    test(`${dialect}: a modified index reports its unsupported grammar`, () => {
      const sql = generateMigrationSQL(diffSchemas([table(["a", "b"], ["a"])], [table(["a", "b"], ["b"])]), dialect);
      expect(sql).toContain("Cannot generate index DDL");
      expect(sql).not.toMatch(/^(DROP INDEX|CREATE INDEX)/m);
    });
  }
});
