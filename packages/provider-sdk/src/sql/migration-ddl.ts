/**
 * The vocabulary of Studio's shared migration DDL functions, `SHARED_MIGRATION_DDL_FUNCTIONS`, the values Studio
 * fills into a declined change's line, `MIGRATION_DECLINE_FILLS` (docs/providers/CONTRACT.md, clause S-19), and those it
 * fills into the line of a dropped default a column restatement cannot remove, `MIGRATION_REMOVAL_FILLS`. The
 * functions themselves are Studio's: the schema diff writes a migration from the engine's catalog entry, so the SDK
 * carries only their names. At the slots of `PACKAGE_MIGRATION_DDL_SLOTS` a package's engine may name a function of its
 * own instead, which Studio calls on its server through the package's function table, handed the parts
 * `MigrationColumn` and `MigrationIndex` state; the migration of such an engine is written by Studio's server.
 * The module imports nothing.
 */

/**
 * The vocabulary of Studio's shared migration DDL functions: for each function slot of an engine declaration's
 * `migrationDdl`, the names of the functions Studio holds for every engine alike, which a declaration names at that slot
 * and Studio binds with no engine. A package's engine names only these, or states a declined change, but at the slots
 * of `PACKAGE_MIGRATION_DDL_SLOTS`, where it may also name a function of its own; the validator refuses any other name
 * by its slot.
 *
 * Each slot is keyed by its own name, a slot under `createTable` by `createTable` and its member's name in camel case
 * (`createTablePrimaryKey`, `createTableForeignKey`, `createTableRefusal`). A slot Studio holds no shared function for
 * lists none, so the vocabulary is total over the slots. Every name the migration writes is quoted by the engine's
 * declared `sqlWriting.quoteIdentifier` before a function reads it. What each name writes:
 *
 * - `createTablePrimaryKeyStandard`: the line `,  PRIMARY KEY (<columns>)` inside the column list.
 * - `createTableForeignKeyStandard`: the `addForeignKeyStandard` statement after the CREATE TABLE;
 *   `createTableForeignKeyInside`: the line `,  FOREIGN KEY (<column>) REFERENCES <references>` inside the column list,
 *   for an engine that declares a foreign key only in CREATE TABLE.
 * - `columnDefStandard`: `<column> <type>`, then ` NOT NULL` for a column that takes no null and ` DEFAULT <value>`
 *   for one with a default.
 * - `createIndexStandard`: `CREATE [UNIQUE ]INDEX <name> ON <table> (<columns>);`;
 *   `dropIndexStandard`: `DROP INDEX IF EXISTS <qualified name>;`; `dropIndexBare`: `DROP INDEX <qualified name>;`,
 *   for an engine whose grammar takes no IF EXISTS there.
 * - `addForeignKeyStandard`: `ALTER TABLE <table> ADD CONSTRAINT <constraint> FOREIGN KEY (<column>) REFERENCES
 *   <references>;`; `dropForeignKeyStandard`: `ALTER TABLE <table> DROP CONSTRAINT IF EXISTS <constraint>;`;
 *   `dropForeignKeyBare`: `ALTER TABLE <table> DROP CONSTRAINT <constraint>;`.
 * - `addColumnStandard`: `ALTER TABLE <table> ADD COLUMN <definition>;`;
 *   `dropColumnStandard`: `ALTER TABLE <table> DROP COLUMN <column>;`.
 * - `modifyColumnStandard`: one `ALTER TABLE <table> ALTER COLUMN <column> ...;` per facet that changed, its type
 *   (`TYPE`), its nullability (`SET` or `DROP NOT NULL`) and its default (`SET DEFAULT` or `DROP DEFAULT`).
 * - `dropTableStandard`: `DROP TABLE IF EXISTS <table>;`; `dropTableBare`: `DROP TABLE <table>;`.
 *
 * A frozen record of frozen lists, so no importer changes it for another and `includes` never answers an inherited
 * member such as `toString`.
 */
export const SHARED_MIGRATION_DDL_FUNCTIONS = Object.freeze({
  createTablePrimaryKey: Object.freeze(["createTablePrimaryKeyStandard"] as const),
  createTableForeignKey: Object.freeze(["createTableForeignKeyInside", "createTableForeignKeyStandard"] as const),
  createTableRefusal: Object.freeze([] as const),
  columnDef: Object.freeze(["columnDefStandard"] as const),
  createIndex: Object.freeze(["createIndexStandard"] as const),
  dropIndex: Object.freeze(["dropIndexStandard", "dropIndexBare"] as const),
  addForeignKey: Object.freeze(["addForeignKeyStandard"] as const),
  dropForeignKey: Object.freeze(["dropForeignKeyStandard", "dropForeignKeyBare"] as const),
  addColumn: Object.freeze(["addColumnStandard"] as const),
  dropColumn: Object.freeze(["dropColumnStandard"] as const),
  modifyColumn: Object.freeze(["modifyColumnStandard"] as const),
  dropTable: Object.freeze(["dropTableStandard", "dropTableBare"] as const),
});

/** A function slot of `migrationDdl`, by the key `SHARED_MIGRATION_DDL_FUNCTIONS` states it under. */
export type MigrationDdlSlot = keyof typeof SHARED_MIGRATION_DDL_FUNCTIONS;

/**
 * The migration DDL slots at which a package's engine may name a function of its own besides a shared one or a
 * declined change: a column's definition, an index's and a foreign key's drop, and a column added, dropped or changed.
 * Studio calls such a function on its server only, through the package's function table (its slots under
 * `/migrationDdl` in the SDK's `FUNCTION_TABLE_SLOTS`), since the browser never runs package code, so the migration of
 * such an engine is written by Studio's server. A name at one of these slots that is a shared name at it binds the
 * shared function; any other name is the package's own, which its function table exports, and may not equal a shared
 * name of another slot. Each function is handed what Studio's own function at the slot is handed, every name already
 * quoted by the engine's `sqlWriting.quoteIdentifier`:
 *
 * - `columnDef(column, quotedName)`: the column's definition, `<name> <type> ...`, from a `MigrationColumn` and its
 *   quoted name.
 * - `dropIndex(index, table)`: the index's drop statement, from a `MigrationIndex` and the quoted table.
 * - `dropForeignKey(constraint, table)`: the foreign key's drop statement, from its quoted constraint and table.
 * - `addColumn(definition, table)`: the statement adding the column `definition`, the engine's `columnDef` answer.
 * - `dropColumn(column, quotedName, table)`: the column's drop statement.
 * - `modifyColumn(column, quotedName, table)`: the statements changing the column, a list of one or more.
 *
 * Frozen.
 */
export const PACKAGE_MIGRATION_DDL_SLOTS = Object.freeze([
  "columnDef",
  "dropIndex",
  "dropForeignKey",
  "addColumn",
  "dropColumn",
  "modifyColumn",
] as const);

/** A slot of `migrationDdl` at which a package's engine may name a function of its own. */
export type PackageMigrationDdlSlot = (typeof PACKAGE_MIGRATION_DDL_SLOTS)[number];

/**
 * One column of a schema diff as a package's migration function is handed it: whether it was added, removed or
 * modified, its name as the schema read it, unquoted, its type, nullability, default and primary key flag on the source
 * side and on the target side where the diff states them, the SQL text of the target default where the reading carried
 * one, and the names of the facets that changed. A frozen copy of Studio's own.
 */
export interface MigrationColumn {
  readonly action: "added" | "removed" | "modified";
  readonly columnName: string;
  readonly sourceType?: string;
  readonly targetType?: string;
  readonly sourceNullable?: boolean;
  readonly targetNullable?: boolean;
  readonly sourceDefault?: string;
  readonly targetDefault?: string;
  readonly targetDefaultSql?: string;
  readonly sourceIsPrimary?: boolean;
  readonly targetIsPrimary?: boolean;
  readonly changes: readonly string[];
}

/**
 * One index as a package's migration function is handed it: its quoted name, its quoted name in the table's container,
 * whether it is unique and its quoted columns. A frozen copy of Studio's own.
 */
export interface MigrationIndex {
  readonly name: string;
  readonly qualifiedName: string;
  readonly unique: boolean;
  readonly columns: readonly string[];
}

/** The names of Studio's shared migration DDL functions at slot `S`; `never` for a slot that lists none. */
export type SharedMigrationDdlFunction<S extends MigrationDdlSlot> = (typeof SHARED_MIGRATION_DDL_FUNCTIONS)[S][number];

/**
 * The values Studio fills into a declined change's line, by the slot the change stands at: every slot of `migrationDdl`
 * but `columnDef`, which writes a fragment of the column list and never a line of its own. A line holds a brace only in
 * a fill, `{name}`, and names only its slot's fills; Studio replaces each fill in one pass, each value with every line
 * break made a space, so the line stays one line whatever a name the schema read holds.
 *
 * - `createTableRefusal`: `table`, the refused table as the migration quotes it.
 * - `addForeignKey`: `column`, the foreign key's column as the migration quotes it.
 * - `dropColumn` and `modifyColumn`: `name`, the column's name as the schema read it, unquoted.
 * - Every other slot: none.
 *
 * Frozen whole, each list included.
 */
export const MIGRATION_DECLINE_FILLS = Object.freeze({
  createTablePrimaryKey: Object.freeze([] as const),
  createTableForeignKey: Object.freeze([] as const),
  createTableRefusal: Object.freeze(["table"] as const),
  createIndex: Object.freeze([] as const),
  dropIndex: Object.freeze([] as const),
  addForeignKey: Object.freeze(["column"] as const),
  dropForeignKey: Object.freeze([] as const),
  addColumn: Object.freeze([] as const),
  dropColumn: Object.freeze(["name"] as const),
  modifyColumn: Object.freeze(["name"] as const),
  dropTable: Object.freeze([] as const),
});

/** A slot of `migrationDdl` that may state a declined change. */
export type MigrationDeclineSlot = keyof typeof MIGRATION_DECLINE_FILLS;

/** The fills a declined change at slot `S` may name; `never` for a slot that takes none. */
export type MigrationDeclineFill<S extends MigrationDeclineSlot> = (typeof MIGRATION_DECLINE_FILLS)[S][number];

/**
 * The values Studio fills into the line a column restatement writes for a dropped default whose kind it does not remove
 * (`modifyColumn.restate.removeDroppedDefault.otherKind`), each with every line break made a space:
 *
 * - `kind`: the dropped default's kind, an own-clause kind its text starts with, or `DEFAULT`.
 * - `name`: the column's name as the schema read it, unquoted.
 *
 * Frozen.
 */
export const MIGRATION_REMOVAL_FILLS = Object.freeze(["kind", "name"] as const);

/** A fill the line of an unremovable dropped default may name. */
export type MigrationRemovalFill = (typeof MIGRATION_REMOVAL_FILLS)[number];
