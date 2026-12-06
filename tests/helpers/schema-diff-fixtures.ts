/**
 * Schema diffs the migration generator's tests hand it: tests/unit/schema-diff/migration-generator.test.ts and an
 * engine's own suite.
 */
import type { SchemaDiff } from "@/lib/schema-diff/types";

/** One added table, `users`, with three columns, its primary key and a unique index on `email`. */
export function makeAddedTableDiff(): SchemaDiff {
  return {
    tables: [
      {
        action: "added",
        tableName: "users",
        columns: [
          {
            action: "added",
            columnName: "id",
            targetType: "integer",
            targetNullable: false,
            targetIsPrimary: true,
            changes: ['Added column "id"'],
          },
          {
            action: "added",
            columnName: "name",
            targetType: "varchar(255)",
            targetNullable: false,
            targetIsPrimary: false,
            changes: ['Added column "name"'],
          },
          {
            action: "added",
            columnName: "email",
            targetType: "varchar(255)",
            targetNullable: true,
            targetIsPrimary: false,
            changes: ['Added column "email"'],
          },
        ],
        indexes: [
          {
            action: "added",
            indexName: "idx_users_email",
            targetColumns: ["email"],
            targetUnique: true,
            changes: ["Added index"],
          },
        ],
        foreignKeys: [],
      },
    ],
    summary: { added: 1, removed: 0, modified: 0 },
    hasChanges: true,
  };
}

/**
 * One modified table, `users`, that adds, removes and modifies a column, adds and removes an index, and adds and
 * removes a foreign key: every statement kind a migration of a changed table writes.
 */
export function makeModifiedTableDiff(): SchemaDiff {
  return {
    tables: [
      {
        action: "modified",
        tableName: "users",
        columns: [
          {
            action: "added",
            columnName: "phone",
            targetType: "varchar(20)",
            targetNullable: true,
            changes: ['Added column "phone"'],
          },
          { action: "removed", columnName: "legacy_col", sourceType: "text", changes: ["Removed column"] },
          {
            action: "modified",
            columnName: "name",
            sourceType: "varchar(100)",
            targetType: "varchar(255)",
            sourceNullable: true,
            targetNullable: false,
            sourceDefault: undefined,
            targetDefault: "'unknown'",
            changes: ["Type changed", "Nullable changed", "Default changed"],
          },
        ],
        indexes: [
          {
            action: "added",
            indexName: "idx_phone",
            targetColumns: ["phone"],
            targetUnique: false,
            changes: ["Added index"],
          },
          { action: "removed", indexName: "idx_legacy", sourceColumns: ["legacy_col"], changes: ["Removed index"] },
        ],
        foreignKeys: [
          {
            action: "added",
            columnName: "dept_id",
            targetReferencedTable: "departments",
            targetReferencedColumn: "id",
            changes: ["Added FK"],
          },
          {
            action: "removed",
            columnName: "old_ref",
            sourceReferencedTable: "old_table",
            sourceReferencedColumn: "id",
            changes: ["Removed FK"],
          },
        ],
      },
    ],
    summary: { added: 0, removed: 0, modified: 1 },
    hasChanges: true,
  };
}
