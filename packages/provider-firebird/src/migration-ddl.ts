/**
 * Firebird's own migration DDL functions, which its manifest names at `migrationDdl.columnDef`, `migrationDdl.addColumn`
 * and `migrationDdl.dropColumn` and the record's function table serves. Firebird's column grammar puts DEFAULT before
 * NOT NULL, and it adds and drops a column with `ADD` and `DROP`, where the standard's `COLUMN` is a syntax error.
 * Studio calls each on its server only, handed names its engine's `sqlWriting.quoteIdentifier` already quoted.
 */
import type { MigrationColumn } from "@libredb/provider-sdk/sql";

/**
 * The type a column with no type the schema read is written as: Firebird's text type, the one the export's
 * `ddlTypes.text` states, as Studio's migration writes such a column as the engine's text type on every engine.
 */
const UNTYPED_COLUMN_TYPE = "BLOB SUB_TYPE TEXT";

/**
 * A column's definition, `<name> <type> [DEFAULT ...] [NOT NULL]`. The text after DEFAULT is the engine's own SQL where
 * the schema read measured it, and the raw field otherwise; the empty string is a default a column really has, so
 * presence decides.
 */
export const firebirdColumnDef = (column: MigrationColumn, quoted: string): string => {
  const type = column.targetType || column.sourceType || UNTYPED_COLUMN_TYPE;
  const value = column.targetDefaultSql ?? column.targetDefault;
  const defaultClause = value === undefined ? "" : ` DEFAULT ${value}`;
  const notNull = column.targetNullable === false ? " NOT NULL" : "";
  return `${quoted} ${type}${defaultClause}${notNull}`;
};

/** The statement adding the column `definition`: `ALTER TABLE <table> ADD <definition>;`. */
export const firebirdAddColumn = (definition: string, table: string): string =>
  `ALTER TABLE ${table} ADD ${definition};`;

/** The statement dropping a column: `ALTER TABLE <table> DROP <column>;`. */
export const firebirdDropColumn = (_column: MigrationColumn, quoted: string, table: string): string =>
  `ALTER TABLE ${table} DROP ${quoted};`;
