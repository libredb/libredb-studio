/**
 * Every engine's migration DDL row, composed from the migration DDL its
 * catalog entry states and Studio's shared migration DDL functions, `MIGRATION_DDL_FUNCTIONS`, which bind each function
 * name a declaration gives to the function Studio's own source holds for that slot, for every engine alike.
 *
 * A refused form is its refusal line and no wrapper, and names no function; a written form is its
 * transaction wrapper, its CREATE TABLE form and its nine statement writers, each bound through the table.
 *
 * The schema diff reads no row by type: it reads an engine's row from its catalog entry with `migrationDdlOf`, which
 * composes the entry's declared migration DDL once per entry under the engine's id: an entry names only Studio's shared
 * functions or states declined changes, or at `columnDef` and `modifyColumn`
 * the data Studio writes the statement from (./column-statements). A package's engine may also name a function of its
 * own at the column and drop slots of the SDK's `PACKAGE_MIGRATION_DDL_SLOTS`; such an engine's migration is written by
 * Studio's server, which composes its row handed the package's functions (`PackageMigrationDdlFunctions`,
 * src/lib/provider-host/server-sql-writing.ts), and the browser never composes it (`migrationWrittenOnServer`).
 */
import {
  type MigrationDdlSlot,
  type MigrationDeclineFill,
  type MigrationDeclineSlot,
  PACKAGE_MIGRATION_DDL_SLOTS,
  type PackageMigrationDdlSlot,
  SHARED_MIGRATION_DDL_FUNCTIONS,
  type SharedMigrationDdlFunction,
} from "@libredb/provider-sdk/sql";
import type { MigrationDdlEntry } from "@/lib/db/engine-catalog/projection";
import { declaredColumnDef, restatedModifyColumn } from "./column-statements";
import {
  bareDropForeignKey,
  bareDropIndex,
  bareDropTable,
  declinedLine,
  insideCreateTableForeignKey,
  standardAddColumn,
  standardAddForeignKey,
  standardColumnDef,
  standardCreateIndex,
  standardCreateTableForeignKey,
  standardDropColumn,
  standardDropForeignKey,
  standardDropIndex,
  standardDropTable,
  standardModifyColumn,
  standardPrimaryKey,
} from "./shared";
import type {
  CreateTableDdl,
  MigrationDdlSpec,
  RefusedCreateTable,
  TableDdlWritten,
  WrittenCreateTable,
} from "./types";

/** The function each slot of the shared vocabulary (`MigrationDdlSlot`) binds a name to. */
interface SlotFunctions {
  readonly createTablePrimaryKey: WrittenCreateTable["primaryKey"];
  readonly createTableForeignKey: WrittenCreateTable["foreignKey"];
  readonly createTableRefusal: RefusedCreateTable["createTableRefusal"];
  readonly columnDef: TableDdlWritten["columnDef"];
  readonly createIndex: TableDdlWritten["createIndex"];
  readonly dropIndex: TableDdlWritten["dropIndex"];
  readonly addForeignKey: TableDdlWritten["addForeignKey"];
  readonly dropForeignKey: TableDdlWritten["dropForeignKey"];
  readonly addColumn: TableDdlWritten["addColumn"];
  readonly dropColumn: TableDdlWritten["dropColumn"];
  readonly dropConstrainedColumn: NonNullable<TableDdlWritten["dropConstrainedColumn"]>;
  readonly modifyColumn: TableDdlWritten["modifyColumn"];
  readonly dropTable: TableDdlWritten["dropTable"];
}

/**
 * The function slot `S` binds; a slot the SDK adds does not compile until `SlotFunctions` states it. A slot that takes
 * a declined change alone, such as `dropConstrainedColumn`, is in no function vocabulary and has a writer all the same.
 */
type SlotFunction<S extends MigrationDdlSlot | MigrationDeclineSlot> = SlotFunctions[S];

/**
 * Studio's shared migration DDL functions by slot and vocabulary name, exactly the SDK's
 * `SHARED_MIGRATION_DDL_FUNCTIONS`: a vocabulary name with no function, or a function under a name the vocabulary
 * lacks, does not compile.
 */
export type SharedMigrationDdlFunctions = {
  readonly [S in MigrationDdlSlot]: Readonly<Record<SharedMigrationDdlFunction<S>, SlotFunction<S>>>;
};

/**
 * A provider package's own migration DDL functions at the slots it may name one at (the SDK's
 * `PACKAGE_MIGRATION_DDL_SLOTS`), each bound where the engine's entry names a function that is no shared one. Studio's
 * server hands them to `composeMigrationDdl` per composition (src/lib/provider-host/server-sql-writing.ts); Studio holds
 * none of its own.
 */
export type PackageMigrationDdlFunctions = { readonly [S in PackageMigrationDdlSlot]?: SlotFunction<S> };

/** `table` and each of its slots frozen, so no importer changes a binding for another. */
function frozenSlots<T extends object>(table: T): T {
  for (const slot of Object.values(table)) Object.freeze(slot);
  return Object.freeze(table);
}

/**
 * Studio's shared migration DDL functions: the building blocks of ./shared.ts, each under its vocabulary name, which
 * binds with no engine, at its own slot alone, so a drop writer is never run as a create writer.
 * tests/unit/db/migration-ddl/compose.test.ts holds the table to the SDK's vocabulary.
 *
 * A migration DDL function runs in the browser, in the schema diff panel, so only Studio's own functions are bound
 * here: a package's engine names shared functions, states a declined change, or at `columnDef` and
 * `modifyColumn` the data a column statement is written from, and a name this table does not hold is refused when the
 * row is composed. A package's own function at a slot of `PACKAGE_MIGRATION_DDL_SLOTS` is bound only on Studio's
 * server, handed to `composeMigrationDdl` (src/lib/provider-host/server-sql-writing.ts).
 */
export const MIGRATION_DDL_FUNCTIONS: SharedMigrationDdlFunctions = frozenSlots({
  createTablePrimaryKey: { createTablePrimaryKeyStandard: standardPrimaryKey },
  createTableForeignKey: {
    createTableForeignKeyInside: insideCreateTableForeignKey,
    createTableForeignKeyStandard: standardCreateTableForeignKey,
  },
  createTableRefusal: {},
  columnDef: { columnDefStandard: standardColumnDef },
  createIndex: { createIndexStandard: standardCreateIndex },
  dropIndex: { dropIndexBare: bareDropIndex, dropIndexStandard: standardDropIndex },
  addForeignKey: { addForeignKeyStandard: standardAddForeignKey },
  dropForeignKey: { dropForeignKeyBare: bareDropForeignKey, dropForeignKeyStandard: standardDropForeignKey },
  addColumn: { addColumnStandard: standardAddColumn },
  dropColumn: { dropColumnStandard: standardDropColumn },
  modifyColumn: { modifyColumnStandard: standardModifyColumn },
  dropTable: { dropTableBare: bareDropTable, dropTableStandard: standardDropTable },
} satisfies SharedMigrationDdlFunctions);

type WrittenEntry = Extract<MigrationDdlEntry, { readonly tableDdl: "written" }>;

/** What a declaration states at a slot: a function's name, or a declined change. */
type SlotValue = WrittenEntry["dropTable"];

/** `line` with each fill of slot `S` replaced by its value; a fill the SDK adds at `S` does not compile until it has one. */
function filled<S extends MigrationDeclineSlot>(
  line: string,
  values: Readonly<Record<MigrationDeclineFill<S>, string>>,
): string {
  return declinedLine(line, values);
}

/**
 * The writer of a declined change at each slot that takes one: its line in
 * the statement's place, after the statement at a CREATE TABLE key, as the one line of a column change, and each fill
 * replaced by the value `MIGRATION_DECLINE_FILLS` names for the slot. A slot the SDK adds does not compile until it has
 * a writer here.
 */
const DECLINE_WRITERS: { readonly [S in MigrationDeclineSlot]: (line: string) => SlotFunction<S> } = {
  createTablePrimaryKey: (line) => () => ({ after: filled<"createTablePrimaryKey">(line, {}) }),
  createTableForeignKey: (line) => () => ({ after: filled<"createTableForeignKey">(line, {}) }),
  createTableRefusal: (line) => (table) => filled<"createTableRefusal">(line, { table }),
  createIndex: (line) => () => filled<"createIndex">(line, {}),
  dropIndex: (line) => () => filled<"dropIndex">(line, {}),
  addForeignKey: (line) => (fk) => filled<"addForeignKey">(line, { column: fk.column }),
  dropForeignKey: (line) => () => filled<"dropForeignKey">(line, {}),
  addColumn: (line) => () => filled<"addColumn">(line, {}),
  dropColumn: (line) => (col) => filled<"dropColumn">(line, { name: col.columnName }),
  dropConstrainedColumn: (line) => (col) => filled<"dropConstrainedColumn">(line, { name: col.columnName }),
  modifyColumn: (line) => (col) => [filled<"modifyColumn">(line, { name: col.columnName })],
  dropTable: (line) => () => filled<"dropTable">(line, {}),
};

/** Whether `slot` is one a package's engine may name a function of its own at. */
function isPackageSlot(slot: MigrationDdlSlot): slot is PackageMigrationDdlSlot {
  const slots: readonly string[] = PACKAGE_MIGRATION_DDL_SLOTS;
  return slots.includes(slot);
}

/**
 * Engine `id`'s binding of what its declaration states at `slot`: a declined change to its writer; a shared function by
 * its vocabulary name, for any engine; else, at a slot of `PACKAGE_MIGRATION_DDL_SLOTS`, the package's own function
 * `own` holds there; and otherwise the name refused naming the engine and the name. A shared table and `own` are read
 * as own properties, so a name `Object.prototype` holds, such as `toString`, binds nothing.
 */
function bound<S extends MigrationDdlSlot>(
  id: string,
  own: PackageMigrationDdlFunctions,
  slot: S,
  value: S extends MigrationDeclineSlot ? SlotValue : string,
): SlotFunction<S> {
  if (typeof value !== "string") {
    return (DECLINE_WRITERS[slot as MigrationDeclineSlot] as (line: string) => SlotFunction<S>)(value.decline);
  }
  const shared = MIGRATION_DDL_FUNCTIONS[slot] as Readonly<Record<string, SlotFunction<S>>>;
  if (Object.hasOwn(shared, value)) return shared[value];
  const held = isPackageSlot(slot) && Object.hasOwn(own, slot) ? (own[slot] as SlotFunction<S> | undefined) : undefined;
  if (held !== undefined) return held;
  throw new Error(`${id} names the function ${JSON.stringify(value)}, which Studio holds no function for.`);
}

/** The CREATE TABLE form `createTable` declares: its key writers bound, or its refusal line's writer bound. */
function createTableOf(
  id: string,
  createTable: WrittenEntry["createTable"],
  own: PackageMigrationDdlFunctions,
): CreateTableDdl {
  if (createTable.kind === "refused") {
    return Object.freeze({
      kind: "refused",
      createTableRefusal: bound(id, own, "createTableRefusal", createTable.createTableRefusal),
    });
  }
  return Object.freeze({
    kind: "written",
    primaryKey: bound(id, own, "createTablePrimaryKey", createTable.primaryKey),
    foreignKey: bound(id, own, "createTableForeignKey", createTable.foreignKey),
  });
}

/** The column definition `entry` states: its named function bound by `bound`, or the writer of its own-clause kinds. */
function columnDefOf(id: string, entry: WrittenEntry, own: PackageMigrationDdlFunctions): TableDdlWritten["columnDef"] {
  const value = entry.columnDef;
  return typeof value === "string" ? bound(id, own, "columnDef", value) : declaredColumnDef(value);
}

/**
 * The column change `entry` states: a column restatement's writer, reading the own-clause kinds its `columnDef` states
 * or none where that slot names a function, or its named function or declined change bound by `bound`.
 */
function modifyColumnOf(
  id: string,
  entry: WrittenEntry,
  own: PackageMigrationDdlFunctions,
): TableDdlWritten["modifyColumn"] {
  const value = entry.modifyColumn;
  if (typeof value !== "object" || !("restate" in value)) return bound(id, own, "modifyColumn", value);
  const { columnDef } = entry;
  return restatedModifyColumn(value, typeof columnDef === "string" ? [] : columnDef.ownClauseDefaultKinds);
}

/**
 * The written row `entry` declares: its wrapper a frozen `{ begin, commit }` or null, its CREATE TABLE by
 * `createTableOf`, its nine writers bound by `bound`, `columnDef` and `modifyColumn` by `columnDefOf` and
 * `modifyColumnOf` where a slot states the data Studio writes it from.
 */
function writtenOf(id: string, entry: WrittenEntry, own: PackageMigrationDdlFunctions): TableDdlWritten {
  const wrapper = entry.transactionWrapper;
  const constrained = entry.dropConstrainedColumn;
  return Object.freeze({
    tableDdl: "written",
    transactionWrapper: wrapper === null ? null : Object.freeze({ begin: wrapper.begin, commit: wrapper.commit }),
    createTable: createTableOf(id, entry.createTable, own),
    columnDef: columnDefOf(id, entry, own),
    createIndex: bound(id, own, "createIndex", entry.createIndex),
    dropIndex: bound(id, own, "dropIndex", entry.dropIndex),
    addForeignKey: bound(id, own, "addForeignKey", entry.addForeignKey),
    dropForeignKey: bound(id, own, "dropForeignKey", entry.dropForeignKey),
    addColumn: bound(id, own, "addColumn", entry.addColumn),
    dropColumn: bound(id, own, "dropColumn", entry.dropColumn),
    dropConstrainedColumn:
      constrained === undefined ? null : DECLINE_WRITERS.dropConstrainedColumn(constrained.decline),
    modifyColumn: modifyColumnOf(id, entry, own),
    dropTable: bound(id, own, "dropTable", entry.dropTable),
  });
}

/**
 * Engine `id`'s migration DDL row, composed from `entry`, its declared migration DDL, and `own`, its package's own
 * functions where Studio's server composes it (empty in the browser): a refused form as its refusal line and no
 * wrapper, naming no function; a written form by `writtenOf`, each slot a shared function by
 * its vocabulary name for any engine, a package's own function from `own`, or a declined change's writer. The row and
 * every record in it are frozen.
 *
 * @throws {Error} Naming the engine and the name, for a function name that is no shared function at its slot and that
 * `own` holds none for there, a name shared only at another slot included.
 */
export function composeMigrationDdl(
  id: string,
  entry: MigrationDdlEntry,
  own: PackageMigrationDdlFunctions,
): MigrationDdlSpec {
  if (entry.tableDdl === "refused") {
    return Object.freeze({ tableDdl: "refused", refusal: entry.refusal });
  }
  return writtenOf(id, entry, own);
}

/**
 * What `migrationDdlOf` reads of an engine: its id and its catalog entry's migration DDL, each function as its name,
 * each declined change as its line and each column statement as its data, null where it states none. A served engine of the browser's catalog
 * (`ClientEngine`, src/lib/catalog/client-catalog.ts) is one.
 */
export interface MigrationDdlEngine {
  readonly id: string;
  readonly client: { readonly migrationDdl: MigrationDdlEntry | null };
}

/**
 * Each entry's composed migration DDL row, keyed by the frozen migration DDL object its catalog entry holds and then by
 * the engine's id, so an engine's row is composed once per entry, and a later catalog holding another entry for the
 * same id never reads a row composed from earlier names.
 */
const COMPOSED_MIGRATION_DDL = new WeakMap<object, Map<string, MigrationDdlSpec>>();

/**
 * `engine`'s migration DDL row: null where its catalog entry states none, and otherwise its row composed by
 * `composeMigrationDdl` from its entry under its id and Studio's shared migration DDL functions, once per entry. A
 * package's entry names Studio's shared functions, states
 * declined changes or states the data its column statements are written from,
 * so it composes with no package code, but where it names a function of its own (`migrationWrittenOnServer`), whose
 * migration Studio's server writes and which this refuses by name, as any name it holds no function for.
 *
 * @throws {Error} `composeMigrationDdl`'s sentence naming the engine and the name, for a name Studio holds no function
 * for: a host defect, since the manifest validator refuses it first.
 */
export function migrationDdlOf(engine: MigrationDdlEngine): MigrationDdlSpec | null {
  const entry = engine.client.migrationDdl;
  if (entry === null) return null;
  const composed = COMPOSED_MIGRATION_DDL.get(entry) ?? new Map<string, MigrationDdlSpec>();
  const known = composed.get(engine.id);
  if (known !== undefined) return known;
  const row = composeMigrationDdl(engine.id, entry, {});
  composed.set(engine.id, row);
  COMPOSED_MIGRATION_DDL.set(entry, composed);
  return row;
}

/**
 * Whether Studio's server writes `engine`'s migration: its catalog entry states a written migration DDL that names, at
 * a slot of the SDK's `PACKAGE_MIGRATION_DDL_SLOTS`, a function that is no shared one, its provider package's own
 * function, which Studio calls on its server only. The
 * schema diff then asks the server for the migration, since `migrationDdlOf` refuses that name in the browser.
 */
export function migrationWrittenOnServer(engine: MigrationDdlEngine | undefined): boolean {
  const entry = engine?.client.migrationDdl ?? null;
  if (engine === undefined || entry === null || entry.tableDdl === "refused") return false;
  return PACKAGE_MIGRATION_DDL_SLOTS.some((slot) => {
    const value: unknown = entry[slot];
    if (typeof value !== "string") return false;
    const shared: readonly string[] = SHARED_MIGRATION_DDL_FUNCTIONS[slot];
    return !shared.includes(value);
  });
}

/**
 * The migration view's line for an engine whose catalog entry states no migration DDL (`migrationDdlOf` answers null):
 * one SQL comment line, shown after the header where the migration would stand, so a copy of it runs as nothing. It
 * names no engine, since a package's display name is declared text.
 */
export const MIGRATION_DDL_NOT_STATED_REFUSAL =
  "-- Studio writes no migration for this engine: its provider states no migration DDL.";
