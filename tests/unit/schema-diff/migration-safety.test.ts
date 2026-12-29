import { describe, expect, test } from "bun:test";
import type { ClientEngine } from "@/lib/catalog/client-catalog";
import { diffSchemas } from "@/lib/schema-diff/diff-engine";
import type { SchemaDiff, TableDiff } from "@/lib/schema-diff/types";
import { migrationSafety } from "@/lib/schema-diff/migration-safety";
import { publishedClientCatalog } from "../../helpers/planted-client-catalog";
import { plantedSqlEngine } from "../../helpers/planted-sql-engine";

const POSTGRES = publishedClientCatalog().engines.find((engine) => engine.id === "postgres")!;

function table(partial: Partial<TableDiff> & Pick<TableDiff, "action" | "tableName">): TableDiff {
  return { columns: [], indexes: [], foreignKeys: [], ...partial };
}

const destructiveDiff: SchemaDiff = {
  tables: [
    table({
      action: "removed",
      tableName: "legacy_orders",
      columns: [{ action: "removed", columnName: "total", sourceType: "numeric", changes: [] }],
    }),
    table({
      action: "added",
      tableName: "new_table",
      columns: [{ action: "added", columnName: "id", targetType: "integer", changes: [] }],
    }),
    table({
      action: "modified",
      tableName: "users",
      columns: [
        { action: "removed", columnName: "legacy_email", sourceType: "text", changes: [] },
        {
          action: "modified",
          columnName: "email",
          sourceType: "varchar(100)",
          targetType: "varchar(255)",
          changes: ["Type changed: varchar(100) → varchar(255)"],
        },
      ],
    }),
  ],
  summary: { added: 1, removed: 1, modified: 1 },
  hasChanges: true,
};

const destructiveSQL = [
  "-- Migration generated at 2026-12-16T00:00:00.000Z",
  "-- Dialect: postgres",
  "BEGIN;",
  'DROP TABLE IF EXISTS "legacy_orders";',
  'CREATE TABLE "new_table" ("id" integer);',
  'ALTER TABLE "users" DROP COLUMN "legacy_email";',
  'ALTER TABLE "users" ALTER COLUMN "email" TYPE varchar(255);',
  "COMMIT;",
].join("\n");

describe("migrationSafety", () => {
  test("warns once for each dropped table, dropped column and type change, naming the object", () => {
    const result = migrationSafety(destructiveDiff, destructiveSQL, POSTGRES, "app");
    if (result.status !== "summary") throw new Error(`expected a summary, got ${result.status}`);

    expect(result.summary.statementCount).toBe(6);
    expect(result.summary.createdTables).toEqual(["new_table"]);
    expect(result.summary.alteredTables).toEqual(["users"]);
    expect(result.summary.droppedTables).toEqual(["legacy_orders"]);
    expect(result.summary.warnings).toEqual([
      { kind: "dropped-table", table: "legacy_orders" },
      { kind: "dropped-column", table: "users", column: "legacy_email" },
      {
        kind: "type-change",
        table: "users",
        column: "email",
        fromType: "varchar(100)",
        toType: "varchar(255)",
      },
    ]);
  });

  test("counts the statements the engine's confirmation gate asks about", () => {
    const result = migrationSafety(destructiveDiff, destructiveSQL, POSTGRES, "app");
    if (result.status !== "summary") throw new Error(`expected a summary, got ${result.status}`);

    expect(result.summary.confirmationCount).toBe(3);
  });

  test("shows counts with no warnings when the migration only adds objects", () => {
    const diff: SchemaDiff = {
      tables: [
        table({ action: "added", tableName: "new_table" }),
        table({
          action: "modified",
          tableName: "users",
          columns: [{ action: "added", columnName: "nickname", targetType: "text", changes: [] }],
        }),
      ],
      summary: { added: 1, removed: 0, modified: 1 },
      hasChanges: true,
    };
    const sql = ['CREATE TABLE "new_table" ("id" integer);', 'ALTER TABLE "users" ADD COLUMN "nickname" text;'].join(
      "\n",
    );

    const result = migrationSafety(diff, sql, POSTGRES, "app");
    if (result.status !== "summary") throw new Error(`expected a summary, got ${result.status}`);

    expect(result.summary.statementCount).toBe(2);
    expect(result.summary.createdTables).toEqual(["new_table"]);
    expect(result.summary.alteredTables).toEqual(["users"]);
    expect(result.summary.droppedTables).toEqual([]);
    expect(result.summary.warnings).toEqual([]);
  });

  test("reports the analysis as unavailable for an engine whose statements Studio cannot analyse", () => {
    const planted = plantedSqlEngine({ reviewed: false });
    expect(migrationSafety(destructiveDiff, destructiveSQL, planted.engine, "app")).toEqual({
      status: "unavailable",
    });
  });

  test("returns no summary while the migration is still being written or was refused", () => {
    expect(migrationSafety(destructiveDiff, "-- Studio's server is writing this migration.", POSTGRES, "app")).toEqual({
      status: "none",
    });
    expect(
      migrationSafety(destructiveDiff, "-- Refused: the engine cannot write this. DROP TABLE users;", POSTGRES, "app"),
    ).toEqual({ status: "none" });
    expect(migrationSafety(destructiveDiff, "", POSTGRES, "app")).toEqual({ status: "none" });
  });

  test("does not count comment-only fragments as statements", () => {
    const diff: SchemaDiff = {
      tables: [table({ action: "added", tableName: "new_table" })],
      summary: { added: 1, removed: 0, modified: 0 },
      hasChanges: true,
    };
    const sql = 'CREATE TABLE "new_table" ("id" integer);\n-- Trailing note, not a statement.\n';
    const result = migrationSafety(diff, sql, POSTGRES, "app");
    if (result.status !== "summary") throw new Error(`expected a summary, got ${result.status}`);

    expect(result.summary.statementCount).toBe(1);
  });

  test("keeps the summary and its warnings when the gate refuses a statement", () => {
    // On production the gate confirms a statement by the connection's typed name, and refuses it on a connection with
    // none. The text is still on the screen to copy, so its destructive changes are still named.
    const result = migrationSafety(destructiveDiff, destructiveSQL, POSTGRES, "", "production");
    if (result.status !== "summary") throw new Error(`expected a summary, got ${result.status}`);

    expect(result.summary.confirmationCount).toBe(3);
    expect(result.summary.warnings.map((warning) => warning.kind)).toEqual([
      "dropped-table",
      "dropped-column",
      "type-change",
    ]);
  });

  test("warns about a type change that differs only in the case of a quoted value", () => {
    const jobs = (declaredType: string) => [
      {
        name: "jobs",
        columns: [{ name: "state", type: "enum", declaredType, nullable: true, isPrimary: false }],
        indexes: [],
        foreignKeys: [],
      },
    ];
    const diff = diffSchemas(jobs("enum('open','closed')"), jobs("enum('OPEN','closed')"));
    const sql = "ALTER TABLE jobs MODIFY COLUMN state enum('OPEN','closed') NULL;";
    const result = migrationSafety(diff, sql, POSTGRES, "app");
    if (result.status !== "summary") throw new Error(`expected a summary, got ${result.status}`);

    expect(result.summary.warnings).toEqual([
      {
        kind: "type-change",
        table: "jobs",
        column: "state",
        fromType: "enum('open','closed')",
        toType: "enum('OPEN','closed')",
      },
    ]);
  });

  test("does not report a skipped view as a table the migration drops", () => {
    const diff: SchemaDiff = {
      tables: [
        table({
          action: "removed",
          tableName: "old_view",
          kind: "view",
          columns: [{ action: "removed", columnName: "id", sourceType: "integer", changes: [] }],
        }),
        table({ action: "added", tableName: "new_table" }),
      ],
      summary: { added: 1, removed: 1, modified: 0 },
      hasChanges: true,
    };
    const sql = [
      "-- Skipped old_view (view): only tables are created, altered or dropped here.",
      'CREATE TABLE "new_table" ("id" integer);',
    ].join("\n");
    const result = migrationSafety(diff, sql, POSTGRES, "app");
    if (result.status !== "summary") throw new Error(`expected a summary, got ${result.status}`);

    expect(result.summary.createdTables).toEqual(["new_table"]);
    expect(result.summary.droppedTables).toEqual([]);
    expect(result.summary.warnings).toEqual([]);
  });

  test("treats a case-only type spelling difference as no type change", () => {
    const diff: SchemaDiff = {
      tables: [
        table({
          action: "modified",
          tableName: "users",
          columns: [
            {
              action: "modified",
              columnName: "email",
              sourceType: "VARCHAR(100)",
              targetType: "varchar(100)",
              changes: ["Nullable changed: false → true"],
            },
          ],
        }),
      ],
      summary: { added: 0, removed: 0, modified: 1 },
      hasChanges: true,
    };
    const sql = 'ALTER TABLE "users" ALTER COLUMN "email" DROP NOT NULL;';
    const result = migrationSafety(diff, sql, POSTGRES, "app");
    if (result.status !== "summary") throw new Error(`expected a summary, got ${result.status}`);

    expect(result.summary.warnings).toEqual([]);
  });

  test("names objects by the label the diff shows, including full paths", () => {
    const diff: SchemaDiff = {
      tables: [
        table({
          action: "removed",
          tableName: "orders",
          label: "sales.orders",
          columns: [{ action: "removed", columnName: "total", sourceType: "numeric", changes: [] }],
        }),
        table({
          action: "modified",
          tableName: "users",
          label: "public.users",
          columns: [
            { action: "removed", columnName: "legacy_email", sourceType: "text", changes: [] },
            {
              action: "modified",
              columnName: "email",
              sourceType: "varchar(100)",
              targetType: "varchar(255)",
              changes: [],
            },
          ],
        }),
      ],
      summary: { added: 0, removed: 1, modified: 1 },
      hasChanges: true,
    };
    const sql = [
      'DROP TABLE IF EXISTS "sales"."orders";',
      'ALTER TABLE "public"."users" DROP COLUMN "legacy_email";',
      'ALTER TABLE "public"."users" ALTER COLUMN "email" TYPE varchar(255);',
    ].join("\n");
    const result = migrationSafety(diff, sql, POSTGRES, "app");
    if (result.status !== "summary") throw new Error(`expected a summary, got ${result.status}`);

    expect(result.summary.droppedTables).toEqual(["sales.orders"]);
    expect(result.summary.alteredTables).toEqual(["public.users"]);
    expect(result.summary.warnings).toEqual([
      { kind: "dropped-table", table: "sales.orders" },
      { kind: "dropped-column", table: "public.users", column: "legacy_email" },
      {
        kind: "type-change",
        table: "public.users",
        column: "email",
        fromType: "varchar(100)",
        toType: "varchar(255)",
      },
    ]);
  });
});
