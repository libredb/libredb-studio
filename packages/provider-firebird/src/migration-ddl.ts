/**
 * Firebird's own migration DDL functions, which its manifest names at `migrationDdl.columnDef`, `migrationDdl.addColumn`
 * and `migrationDdl.dropColumn` and the record's function table serves. Firebird's column grammar puts DEFAULT before
 * NOT NULL, and it adds and drops a column with `ADD` and `DROP`, where the standard's `COLUMN` is a syntax error.
 * Studio calls each on its server only, handed names its engine's `sqlWriting.quoteIdentifier` already quoted.
 */
import type { MigrationColumn } from "@libredb/provider-sdk/sql";

/**
 * A column's definition, `<name> <type> [DEFAULT ...] [NOT NULL]`. The text after DEFAULT is the engine's own SQL where
 * the schema read measured it, and the raw field otherwise; the empty string is a default a column really has, so
 * presence decides.
 *
 * @throws {Error} For a column with no type, which has no Firebird definition.
 */
export const firebirdColumnDef = (column: MigrationColumn, quoted: string): string => {
  const type = column.targetType || column.sourceType;
  if (!type) {
    throw new Error(
      `The column "${column.columnName}" has no type the schema read, so its Firebird definition is not written.`,
    );
  }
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
