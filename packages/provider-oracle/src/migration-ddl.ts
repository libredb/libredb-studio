/**
 * Oracle's own migration DDL functions, which its manifest names at `migrationDdl.columnDef`, `migrationDdl.addColumn`
 * and `migrationDdl.modifyColumn` and the record's function table serves: Oracle's column grammar puts DEFAULT before
 * NOT NULL and falls back to `VARCHAR2(255)`, adds a column in parentheses, `ADD (<definition>)`, and changes one with
 * `MODIFY (...)`, restating its nullability only when it changes. Studio calls each on its server only, handed names its
 * engine's `sqlWriting.quoteIdentifier` already quoted. Ported from Studio's legacy writers (`ORACLE_COLUMN_DEF`,
 * `ORACLE_ADD_COLUMN` and `ORACLE_MODIFY_COLUMN` in src/lib/db/providers/sql/oracle-migration-ddl.ts at 06446c4c0) with
 * their statements unchanged.
 */
import type { MigrationColumn } from "@libredb/provider-sdk/sql";

/**
 * The text that goes after DEFAULT: the engine's own SQL where the provider measured it, and the raw field otherwise.
 * The empty string is a default a column really has, so presence decides, never truthiness.
 */
function defaultSql(column: MigrationColumn): string | undefined {
  return column.targetDefaultSql ?? column.targetDefault;
}

/** A column's definition, `<name> <type> [DEFAULT ...] [NOT NULL]`: Oracle puts DEFAULT before inline constraints. */
export const oracleColumnDef = (column: MigrationColumn, quoted: string): string => {
  const type = column.targetType || column.sourceType || "VARCHAR2(255)";
  const nullable = column.targetNullable === false ? " NOT NULL" : "";
  const value = defaultSql(column);
  const defaultVal = value === undefined ? "" : ` DEFAULT ${value}`;
  return `${quoted} ${type}${defaultVal}${nullable}`;
};

/** The statement adding the column `definition`: `ALTER TABLE <table> ADD (<definition>);`. */
export const oracleAddColumn = (definition: string, table: string): string =>
  `ALTER TABLE ${table} ADD (${definition});`;

/**
 * The statement changing a column: `ALTER TABLE <table> MODIFY (<column> <type> [DEFAULT ...] [NOT NULL | NULL]);`.
 * Oracle refuses a nullability the column already has (#1240): a type change that restates ` NULL` on a nullable column
 * is ORA-01451, and the column keeps its old type. So the clause is written only when the nullability changes.
 */
export const oracleModifyColumn = (column: MigrationColumn, quoted: string, table: string): readonly string[] => {
  const type = column.targetType || column.sourceType || "VARCHAR2(255)";
  const nullable =
    column.sourceNullable === column.targetNullable ? "" : column.targetNullable === false ? " NOT NULL" : " NULL";
  const declaredDefault = defaultSql(column);
  const defaultVal = declaredDefault === undefined ? "" : ` DEFAULT ${declaredDefault}`;
  return [`ALTER TABLE ${table} MODIFY (${quoted} ${type}${defaultVal}${nullable});`];
};
