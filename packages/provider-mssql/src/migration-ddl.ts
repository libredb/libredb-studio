/**
 * SQL Server's own migration DDL functions, which its manifest names at `migrationDdl.addColumn`,
 * `migrationDdl.dropIndex` and `migrationDdl.modifyColumn` and the record's function table serves: SQL Server adds a
 * column with a bare `ADD`, drops an index with `ON <table>`, and restates a column's type and nullability in `ALTER
 * COLUMN`, a changed default added with `ADD DEFAULT ... FOR`. Studio calls each on its server only, handed names its
 * engine's `sqlWriting.quoteIdentifier` already quoted. Ported from Studio's legacy writers (`MSSQL_ADD_COLUMN`,
 * `MSSQL_DROP_INDEX` and `MSSQL_MODIFY_COLUMN` in src/lib/db/providers/sql/mssql-migration-ddl.ts at 99045ca7a) with
 * their statements unchanged.
 */
import type { MigrationColumn, MigrationIndex } from "@libredb/provider-sdk/sql";

/**
 * The text that goes after DEFAULT: the engine's own SQL where the provider measured it, and the raw field otherwise.
 * The empty string is a default a column really has, so presence decides, never truthiness.
 */
function defaultSql(column: MigrationColumn): string | undefined {
  return column.targetDefaultSql ?? column.targetDefault;
}

/** The index's drop statement: `DROP INDEX IF EXISTS <index> ON <table>;`. */
export const mssqlDropIndex = (index: MigrationIndex, table: string): string =>
  `DROP INDEX IF EXISTS ${index.name} ON ${table};`;

/** The statement adding the column `definition`: `ALTER TABLE <table> ADD <definition>;`, with no COLUMN keyword. */
export const mssqlAddColumn = (definition: string, table: string): string => `ALTER TABLE ${table} ADD ${definition};`;

/**
 * The statements changing a column: `ALTER COLUMN` restating its type and nullability, and where its default changed
 * and the diff states one, `ADD DEFAULT <value> FOR <column>`.
 */
export const mssqlModifyColumn = (column: MigrationColumn, quoted: string, table: string): readonly string[] => {
  const lines: string[] = [];
  const type = column.targetType || column.sourceType || "NVARCHAR(MAX)";
  const nullable = column.targetNullable === false ? " NOT NULL" : " NULL";
  lines.push(`ALTER TABLE ${table} ALTER COLUMN ${quoted} ${type}${nullable};`);
  const declaredDefault = defaultSql(column);
  if (column.sourceDefault !== column.targetDefault && declaredDefault !== undefined) {
    lines.push(`ALTER TABLE ${table} ADD DEFAULT ${declaredDefault} FOR ${quoted};`);
  }
  return lines;
};
