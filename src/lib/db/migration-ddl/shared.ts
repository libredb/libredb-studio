/**
 * Studio's shared migration DDL functions: the generic SQL statements the migration generator falls through to
 * when an engine says nothing else, and the foreign key inside CREATE TABLE. Each is a named export, so an engine module
 * shares one by importing it, never by spreading another module's spec, and Studio's migration DDL function table binds
 * each under its vocabulary name, the SDK's `SHARED_MIGRATION_DDL_FUNCTIONS`, for every engine alike. `declinedLine`
 * writes the line of a declined change an engine states in a statement's place.
 */
import { admitted } from "@/lib/db/admitted";
import type { ColumnDiff, ForeignKeyDdl, IndexDdl, InsideOrAfter, TableDdlWritten } from "./types";

// Object names are untrusted metadata. Quoting protects SQL identifiers, but a
// newline in a -- comment can start an executable statement outside that quote.
export function commentName(name: string): string {
  return name.replace(/[\r\n\u2028\u2029]/g, " ");
}

/** A fill of a declined change's line, `{name}`, the only braces the manifest schema admits in one. */
const DECLINE_FILL = /\{([a-z][a-z0-9]*)\}/g;

/**
 * A declined change's line with each fill replaced by its value in `values`,
 * written through `commentName`, in one pass: a value holding a fill's own text, a `$&` or a brace is written as it is,
 * never read again as a fill or a replacement pattern.
 *
 * @throws {Error} Naming the fill, for a fill `values` holds no value for: the manifest validator refuses a fill its
 * slot does not take, so this is a host defect.
 */
export function declinedLine(line: string, values: Readonly<Record<string, string>>): string {
  return line.replace(DECLINE_FILL, (_fill, name: string) =>
    commentName(
      admitted(
        Object.hasOwn(values, name) ? values[name] : undefined,
        "migration-decline-fill-unknown",
        `The declined change's line naming the fill {${name}}`,
      ),
    ),
  );
}

/**
 * The text that goes after DEFAULT: the engine's own SQL where the provider measured it, and
 * the raw field otherwise.
 *
 * `targetDefault` is the VALUE the column defaults to, and a value is not SQL. Measured on
 * one wire-compatible server: `CREATE TABLE t (note varchar(20) DEFAULT abc)` is ERROR 1054 (42S22)
 * Unknown column 'abc' in 'DEFAULT', while `DEFAULT 'abc'` is accepted. Dialects whose
 * provider declares no expression fall back to the raw field and are unchanged.
 *
 * Every caller gates on `=== undefined` and never on truthiness, because the empty string is
 * a default a column really has. `diffColumns` compares the same quantity by presence, so a
 * truthiness gate here would report a change the migration then silently does not carry.
 */
export function defaultSql(col: ColumnDiff): string | undefined {
  return col.targetDefaultSql ?? col.targetDefault;
}

export const BEGIN_COMMIT = { begin: "BEGIN;", commit: "COMMIT;" } as const;

export const NO_FOREIGN_KEY_CONSTRAINT = "The engine has no foreign-key constraint.";

export const standardColumnDef: TableDdlWritten["columnDef"] = (col, column) => {
  const type = col.targetType || col.sourceType || "TEXT";
  const nullable = col.targetNullable === false ? " NOT NULL" : "";
  const value = defaultSql(col);
  const defaultVal = value === undefined ? "" : ` DEFAULT ${value}`;
  return `${column} ${type}${nullable}${defaultVal}`;
};

export const standardPrimaryKey = (columns: readonly string[]): InsideOrAfter => ({
  inside: `,  PRIMARY KEY (${columns.join(", ")})`,
});

export const standardAddForeignKey: TableDdlWritten["addForeignKey"] = (fk: ForeignKeyDdl, table) =>
  `ALTER TABLE ${table} ADD CONSTRAINT ${fk.constraint} FOREIGN KEY (${fk.column}) REFERENCES ${fk.references};`;

export const standardCreateTableForeignKey = (fk: ForeignKeyDdl, table: string): InsideOrAfter => ({
  after: standardAddForeignKey(fk, table),
});

/** The foreign key as a constraint line of the CREATE TABLE column list, for an engine that declares one only there. */
export const insideCreateTableForeignKey = (fk: ForeignKeyDdl): InsideOrAfter => ({
  inside: `,  FOREIGN KEY (${fk.column}) REFERENCES ${fk.references}`,
});

export const standardDropForeignKey: TableDdlWritten["dropForeignKey"] = (constraint, table) =>
  `ALTER TABLE ${table} DROP CONSTRAINT IF EXISTS ${constraint};`;

/** The foreign key dropped without the IF EXISTS extension, for a grammar that takes none there. */
export const bareDropForeignKey: TableDdlWritten["dropForeignKey"] = (constraint, table) =>
  `ALTER TABLE ${table} DROP CONSTRAINT ${constraint};`;

export const standardCreateIndex: TableDdlWritten["createIndex"] = (index: IndexDdl, table) =>
  `CREATE ${index.unique ? "UNIQUE " : ""}INDEX ${index.name} ON ${table} (${index.columns.join(", ")});`;

export const standardDropIndex: TableDdlWritten["dropIndex"] = (index) =>
  `DROP INDEX IF EXISTS ${index.qualifiedName};`;

/** The index dropped without the IF EXISTS extension, for a grammar that takes none there. */
export const bareDropIndex: TableDdlWritten["dropIndex"] = (index) => `DROP INDEX ${index.qualifiedName};`;

export const standardAddColumn: TableDdlWritten["addColumn"] = (definition, table) =>
  `ALTER TABLE ${table} ADD COLUMN ${definition};`;

export const standardDropColumn: TableDdlWritten["dropColumn"] = (_col, column, table) =>
  `ALTER TABLE ${table} DROP COLUMN ${column};`;

/** One statement per facet that changed: the type, the nullability, the default. */
export const standardModifyColumn: TableDdlWritten["modifyColumn"] = (col, column, table) => {
  const lines: string[] = [];
  if (col.sourceType !== col.targetType) {
    lines.push(`ALTER TABLE ${table} ALTER COLUMN ${column} TYPE ${col.targetType};`);
  }
  if (col.sourceNullable !== col.targetNullable) {
    lines.push(`ALTER TABLE ${table} ALTER COLUMN ${column} ${col.targetNullable ? "DROP" : "SET"} NOT NULL;`);
  }
  if (col.sourceDefault !== col.targetDefault) {
    const declaredDefault = defaultSql(col);
    lines.push(
      declaredDefault !== undefined
        ? `ALTER TABLE ${table} ALTER COLUMN ${column} SET DEFAULT ${declaredDefault};`
        : `ALTER TABLE ${table} ALTER COLUMN ${column} DROP DEFAULT;`,
    );
  }
  return lines;
};

export const standardDropTable: TableDdlWritten["dropTable"] = (table) => `DROP TABLE IF EXISTS ${table};`;

/** The table dropped without the IF EXISTS extension, for a grammar that takes none there. */
export const bareDropTable: TableDdlWritten["dropTable"] = (table) => `DROP TABLE ${table};`;
