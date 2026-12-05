/**
 * The vocabulary of Studio's shared migration DDL functions, `SHARED_MIGRATION_DDL_FUNCTIONS`, the values Studio
 * fills into a declined change's line, `MIGRATION_DECLINE_FILLS` (docs/providers/CONTRACT.md, clause S-19), and those it
 * fills into the line of a dropped default a column restatement cannot remove, `MIGRATION_REMOVAL_FILLS`. The
 * functions themselves are Studio's: the schema diff writes a migration in the browser from the engine's catalog entry,
 * and no package code runs for it, so the SDK carries only their names.
 * The module imports nothing.
 */

/**
 * The vocabulary of Studio's shared migration DDL functions: for each function slot of an engine declaration's
 * `migrationDdl`, the names of the functions Studio holds for every engine alike, which a declaration names at that slot
 * and Studio binds with no engine. A package's engine names only these, or states a declined change; the validator
 * refuses any other name by its slot.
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

/** The names of Studio's shared migration DDL functions at slot `S`; `never` for a slot that lists none. */
export type SharedMigrationDdlFunction<S extends MigrationDdlSlot> = (typeof SHARED_MIGRATION_DDL_FUNCTIONS)[S][number];

/**
 * The values Studio fills into a declined change's line, by the slot the change stands at: every slot of `migrationDdl`
 * but `columnDef`, which writes a fragment of the column list and never a line of its own. A line holds a brace only in
 * a fill, `{name}`, and names only its slot's fills; Studio replaces each fill in one pass, each value with every line
 * break made a space, so the line stays one line whatever a name the schema read holds.
 *
 * - `addForeignKey`: `column`, the foreign key's column as the migration quotes it.
 * - `dropColumn` and `modifyColumn`: `name`, the column's name as the schema read it, unquoted.
 * - Every other slot: none.
 *
 * Frozen whole, each list included.
 */
export const MIGRATION_DECLINE_FILLS = Object.freeze({
  createTablePrimaryKey: Object.freeze([] as const),
  createTableForeignKey: Object.freeze([] as const),
  createTableRefusal: Object.freeze([] as const),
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
