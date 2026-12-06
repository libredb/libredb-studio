/**
 * Every engine's migration DDL row, one per type id, composed when this module loads (docs/providers/CONTRACT.md,
 * clause M-80) from two sources:
 *
 * - the migration DDL each engine's declaration authors, its whole `migrationDdl` segment, projected into
 *   src/lib/db/engine-catalog/migration-ddl.generated.ts as `BUNDLED_MIGRATION_DDL`;
 * - Studio's migration DDL function table, `MIGRATION_DDL_FUNCTIONS`, which binds each function name a declaration
 *   gives to the function Studio's own source holds for that engine at that slot.
 *
 * A refused form is its refusal line, no wrapper and its reasons, and names no function; a written form is its
 * transaction wrapper, its CREATE TABLE form and its nine statement writers, each bound through the table. A
 * declaration's migration DDL facts and the names of its functions are therefore edited in its file under
 * src/lib/db/engine-declarations and regenerated with `bun run engines:generate`; a function an engine needs of its own
 * is exported from the migration DDL module beside its provider, under its id and slot in upper snake case, and named
 * by the slot's own name in the declaration, and the same command writes it into the legacy module index,
 * src/lib/db/engine-catalog/legacy-migration-ddl.generated.ts (scripts/legacy-module-index.ts), which
 * `MIGRATION_DDL_FUNCTIONS` reads, so this module imports no provider module.
 *
 * The schema diff reads no row by type: it reads an engine's row from its catalog entry with `migrationDdlOf`, which
 * composes the entry's declared migration DDL once per entry under the engine's id, so a bundled engine and a provider
 * package's engine, whose entry names only Studio's shared functions or states declined changes
 * (docs/providers/CONTRACT.md, clause S-19), or at `columnDef` and `modifyColumn` the data Studio writes the statement
 * from (./column-statements), are written by the same path. A package's engine may also name a function of its own at
 * the column and drop slots of the SDK's `PACKAGE_MIGRATION_DDL_SLOTS`; such an engine's migration is written by
 * Studio's server, which composes its row with the package's functions bound under its id
 * (src/lib/provider-host/server-sql-writing.ts), and the browser never composes it (`migrationWrittenOnServer`).
 */
import {
  type MigrationDdlSlot,
  type MigrationDeclineFill,
  type MigrationDeclineSlot,
  PACKAGE_MIGRATION_DDL_SLOTS,
  SHARED_MIGRATION_DDL_FUNCTIONS,
  type SharedMigrationDdlFunction,
} from "@libredb/provider-sdk/sql";
import type { BundledEngineId } from "@/lib/db/engine-catalog/catalog.generated";
import { LEGACY_MIGRATION_DDL_FUNCTIONS } from "@/lib/db/engine-catalog/legacy-migration-ddl.generated";
import { BUNDLED_MIGRATION_DDL } from "@/lib/db/engine-catalog/migration-ddl.generated";
import type { MigrationDdlEntry } from "@/lib/db/engine-catalog/projection";
import { boundFunction, type FunctionTable, holdsFunction, slotFunctionTable } from "@/lib/db/function-table";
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
  readonly modifyColumn: TableDdlWritten["modifyColumn"];
  readonly dropTable: TableDdlWritten["dropTable"];
}

/** The function slot `S` binds; a slot the SDK adds does not compile until `SlotFunctions` states it. */
type SlotFunction<S extends MigrationDdlSlot> = SlotFunctions[S];

/**
 * Studio's shared migration DDL functions by slot and vocabulary name, exactly the SDK's
 * `SHARED_MIGRATION_DDL_FUNCTIONS`: a vocabulary name with no function, or a function under a name the vocabulary
 * lacks, does not compile.
 */
export type SharedMigrationDdlFunctions = {
  readonly [S in MigrationDdlSlot]: Readonly<Record<SharedMigrationDdlFunction<S>, SlotFunction<S>>>;
};

/**
 * Studio's migration DDL function table: the shared functions by slot and vocabulary name, which bind with no engine,
 * and for each slot kind a declaration names a function at, the functions Studio's own source holds, per engine and
 * name. A name is bound only at its own kind, so a drop writer is never run as a create writer.
 */
export interface MigrationDdlFunctions {
  /** Studio's shared functions, each bound by its vocabulary name at its slot for every engine alike. */
  readonly shared: SharedMigrationDdlFunctions;
  /** `createTable.primaryKey`: a written CREATE TABLE's primary key, from the quoted key columns. */
  readonly createTablePrimaryKeys: FunctionTable<WrittenCreateTable["primaryKey"]>;
  /** `createTable.foreignKey`: a written CREATE TABLE's foreign key, from the quoted parts. */
  readonly createTableForeignKeys: FunctionTable<WrittenCreateTable["foreignKey"]>;
  /** `createTable.createTableRefusal`: the line a refused CREATE TABLE writes in its place. */
  readonly createTableRefusals: FunctionTable<RefusedCreateTable["createTableRefusal"]>;
  /** `columnDef`: one column's definition. */
  readonly columnDefs: FunctionTable<TableDdlWritten["columnDef"]>;
  /** `createIndex`: an index's CREATE. */
  readonly createIndexes: FunctionTable<TableDdlWritten["createIndex"]>;
  /** `dropIndex`: an index's DROP. */
  readonly dropIndexes: FunctionTable<TableDdlWritten["dropIndex"]>;
  /** `addForeignKey`: a foreign key added to a table. */
  readonly addForeignKeys: FunctionTable<TableDdlWritten["addForeignKey"]>;
  /** `dropForeignKey`: a foreign key dropped from a table. */
  readonly dropForeignKeys: FunctionTable<TableDdlWritten["dropForeignKey"]>;
  /** `addColumn`: a column added. */
  readonly addColumns: FunctionTable<TableDdlWritten["addColumn"]>;
  /** `dropColumn`: a column dropped. */
  readonly dropColumns: FunctionTable<TableDdlWritten["dropColumn"]>;
  /** `modifyColumn`: a column changed, as one statement or several. */
  readonly modifyColumns: FunctionTable<TableDdlWritten["modifyColumn"]>;
  /** `dropTable`: a table dropped. */
  readonly dropTables: FunctionTable<TableDdlWritten["dropTable"]>;
}

/** `table` and each of its slots frozen, so no importer changes a binding for another. */
function frozenSlots<T extends object>(table: T): T {
  for (const slot of Object.values(table)) Object.freeze(slot);
  return Object.freeze(table);
}

/**
 * The functions the declarations name: in `shared`, the building blocks of ./shared.ts, each under its vocabulary name,
 * which binds with no engine; and in each slot kind, the engines' own functions the committed declarations name, each
 * the one the module beside the engine's provider exports for that slot, read from the legacy module index. A committed
 * declaration names a shared function by its vocabulary name and its own function by the slot's own name, so each kind
 * is built by `slotFunctionTable` from the index's record at its slot, typed here at the slot's function type, and
 * tests/unit/db/migration-ddl/compose.test.ts holds the shared table to the SDK's vocabulary and the engine tables to
 * exactly the own names the committed declarations give.
 *
 * A migration DDL function runs in the browser, in the schema diff panel, so only Studio's own functions are bound here
 * (clause S-19): a package's engine names shared functions, states a declined change, or at `columnDef` and
 * `modifyColumn` the data a column statement is written from, and a name this table does not hold is refused when the
 * row is composed. A package's own function at a slot of `PACKAGE_MIGRATION_DDL_SLOTS` is bound only on Studio's
 * server, in a copy of this table holding it under the engine's id (src/lib/provider-host/server-sql-writing.ts).
 */
export const MIGRATION_DDL_FUNCTIONS: MigrationDdlFunctions = Object.freeze({
  shared: frozenSlots({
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
  }),
  createTablePrimaryKeys: slotFunctionTable<SlotFunction<"createTablePrimaryKey">>(
    "createTablePrimaryKey",
    LEGACY_MIGRATION_DDL_FUNCTIONS.createTablePrimaryKey,
  ),
  createTableForeignKeys: slotFunctionTable<SlotFunction<"createTableForeignKey">>(
    "createTableForeignKey",
    LEGACY_MIGRATION_DDL_FUNCTIONS.createTableForeignKey,
  ),
  createTableRefusals: slotFunctionTable<SlotFunction<"createTableRefusal">>(
    "createTableRefusal",
    LEGACY_MIGRATION_DDL_FUNCTIONS.createTableRefusal,
  ),
  columnDefs: slotFunctionTable<SlotFunction<"columnDef">>("columnDef", LEGACY_MIGRATION_DDL_FUNCTIONS.columnDef),
  createIndexes: slotFunctionTable<SlotFunction<"createIndex">>(
    "createIndex",
    LEGACY_MIGRATION_DDL_FUNCTIONS.createIndex,
  ),
  dropIndexes: slotFunctionTable<SlotFunction<"dropIndex">>("dropIndex", LEGACY_MIGRATION_DDL_FUNCTIONS.dropIndex),
  addForeignKeys: slotFunctionTable<SlotFunction<"addForeignKey">>(
    "addForeignKey",
    LEGACY_MIGRATION_DDL_FUNCTIONS.addForeignKey,
  ),
  dropForeignKeys: slotFunctionTable<SlotFunction<"dropForeignKey">>(
    "dropForeignKey",
    LEGACY_MIGRATION_DDL_FUNCTIONS.dropForeignKey,
  ),
  addColumns: slotFunctionTable<SlotFunction<"addColumn">>("addColumn", LEGACY_MIGRATION_DDL_FUNCTIONS.addColumn),
  dropColumns: slotFunctionTable<SlotFunction<"dropColumn">>("dropColumn", LEGACY_MIGRATION_DDL_FUNCTIONS.dropColumn),
  modifyColumns: slotFunctionTable<SlotFunction<"modifyColumn">>(
    "modifyColumn",
    LEGACY_MIGRATION_DDL_FUNCTIONS.modifyColumn,
  ),
  dropTables: slotFunctionTable<SlotFunction<"dropTable">>("dropTable", LEGACY_MIGRATION_DDL_FUNCTIONS.dropTable),
});

type WrittenEntry = Extract<MigrationDdlEntry, { readonly tableDdl: "written" }>;

/** What a declaration states at a slot: a function's name, or a declined change. */
type SlotValue = WrittenEntry["dropTable"];

/** The table of an engine's own functions each slot binds a name in. */
const OWN_TABLES: {
  readonly [S in MigrationDdlSlot]: (functions: MigrationDdlFunctions) => FunctionTable<SlotFunction<S>>;
} = {
  createTablePrimaryKey: (functions) => functions.createTablePrimaryKeys,
  createTableForeignKey: (functions) => functions.createTableForeignKeys,
  createTableRefusal: (functions) => functions.createTableRefusals,
  columnDef: (functions) => functions.columnDefs,
  createIndex: (functions) => functions.createIndexes,
  dropIndex: (functions) => functions.dropIndexes,
  addForeignKey: (functions) => functions.addForeignKeys,
  dropForeignKey: (functions) => functions.dropForeignKeys,
  addColumn: (functions) => functions.addColumns,
  dropColumn: (functions) => functions.dropColumns,
  modifyColumn: (functions) => functions.modifyColumns,
  dropTable: (functions) => functions.dropTables,
};

/** `line` with each fill of slot `S` replaced by its value; a fill the SDK adds at `S` does not compile until it has one. */
function filled<S extends MigrationDeclineSlot>(
  line: string,
  values: Readonly<Record<MigrationDeclineFill<S>, string>>,
): string {
  return declinedLine(line, values);
}

/**
 * The writer of a declined change at each slot that takes one (docs/providers/CONTRACT.md, clause S-19): its line in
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
  modifyColumn: (line) => (col) => [filled<"modifyColumn">(line, { name: col.columnName })],
  dropTable: (line) => () => filled<"dropTable">(line, {}),
};

/**
 * Engine `id`'s binding of what its declaration states at `slot`: a declined change to its writer; a shared function by
 * its vocabulary name, for any engine; else the engine's own function under its id, which `boundFunction` refuses by
 * name where `functions` holds none. A shared table is read as an own property, so a name `Object.prototype` holds,
 * such as `toString`, binds nothing, and no vocabulary name is a slot's own name, so an engine's own name is never read
 * as a shared one.
 */
function bound<S extends MigrationDdlSlot>(
  id: string,
  functions: MigrationDdlFunctions,
  slot: S,
  value: S extends MigrationDeclineSlot ? SlotValue : string,
): SlotFunction<S> {
  if (typeof value !== "string") {
    return (DECLINE_WRITERS[slot as MigrationDeclineSlot] as (line: string) => SlotFunction<S>)(value.decline);
  }
  const shared = functions.shared[slot] as Readonly<Record<string, SlotFunction<S>>>;
  return Object.hasOwn(shared, value) ? shared[value] : boundFunction(id, OWN_TABLES[slot](functions), value);
}

/** The CREATE TABLE form `createTable` declares: its key writers bound, or its refusal line's writer bound. */
function createTableOf(
  id: string,
  createTable: WrittenEntry["createTable"],
  functions: MigrationDdlFunctions,
): CreateTableDdl {
  if (createTable.kind === "refused") {
    return Object.freeze({
      kind: "refused",
      createTableRefusal: bound(id, functions, "createTableRefusal", createTable.createTableRefusal),
    });
  }
  return Object.freeze({
    kind: "written",
    primaryKey: bound(id, functions, "createTablePrimaryKey", createTable.primaryKey),
    foreignKey: bound(id, functions, "createTableForeignKey", createTable.foreignKey),
  });
}

/** The column definition `entry` states: its named function bound by `bound`, or the writer of its own-clause kinds. */
function columnDefOf(id: string, entry: WrittenEntry, functions: MigrationDdlFunctions): TableDdlWritten["columnDef"] {
  const value = entry.columnDef;
  return typeof value === "string" ? bound(id, functions, "columnDef", value) : declaredColumnDef(value);
}

/**
 * The column change `entry` states: a column restatement's writer, reading the own-clause kinds its `columnDef` states
 * or none where that slot names a function, or its named function or declined change bound by `bound`.
 */
function modifyColumnOf(
  id: string,
  entry: WrittenEntry,
  functions: MigrationDdlFunctions,
): TableDdlWritten["modifyColumn"] {
  const value = entry.modifyColumn;
  if (typeof value !== "object" || !("restate" in value)) return bound(id, functions, "modifyColumn", value);
  const { columnDef } = entry;
  return restatedModifyColumn(value, typeof columnDef === "string" ? [] : columnDef.ownClauseDefaultKinds);
}

/**
 * The written row `entry` declares: its wrapper a frozen `{ begin, commit }` or null, its CREATE TABLE by
 * `createTableOf`, its nine writers bound by `bound`, `columnDef` and `modifyColumn` by `columnDefOf` and
 * `modifyColumnOf` where a slot states the data Studio writes it from, and its reasons a frozen copy in their order.
 */
function writtenOf(id: string, entry: WrittenEntry, functions: MigrationDdlFunctions): TableDdlWritten {
  const wrapper = entry.transactionWrapper;
  return Object.freeze({
    tableDdl: "written",
    transactionWrapper: wrapper === null ? null : Object.freeze({ begin: wrapper.begin, commit: wrapper.commit }),
    createTable: createTableOf(id, entry.createTable, functions),
    columnDef: columnDefOf(id, entry, functions),
    createIndex: bound(id, functions, "createIndex", entry.createIndex),
    dropIndex: bound(id, functions, "dropIndex", entry.dropIndex),
    addForeignKey: bound(id, functions, "addForeignKey", entry.addForeignKey),
    dropForeignKey: bound(id, functions, "dropForeignKey", entry.dropForeignKey),
    addColumn: bound(id, functions, "addColumn", entry.addColumn),
    dropColumn: bound(id, functions, "dropColumn", entry.dropColumn),
    modifyColumn: modifyColumnOf(id, entry, functions),
    dropTable: bound(id, functions, "dropTable", entry.dropTable),
    reasons: Object.freeze([...entry.reasons]),
  });
}

/**
 * Engine `id`'s migration DDL row, composed from `entry`, its declared migration DDL, and `functions`: a refused form
 * as its refusal line, no wrapper and a frozen copy of its reasons, naming no function; a written form by `writtenOf`,
 * each slot a shared function by its vocabulary name for any engine, an engine's own function under its id, or a
 * declined change's writer. The row and every record in it are frozen.
 *
 * @throws {Error} Naming the engine and the name, for a function name `functions` holds none for at its slot, a name it
 * holds only at another slot included.
 */
export function composeMigrationDdl(
  id: string,
  entry: MigrationDdlEntry,
  functions: MigrationDdlFunctions,
): MigrationDdlSpec {
  if (entry.tableDdl === "refused") {
    return Object.freeze({
      tableDdl: "refused",
      refusal: entry.refusal,
      transactionWrapper: null,
      reasons: Object.freeze([...entry.reasons]),
    });
  }
  return writtenOf(id, entry, functions);
}

/**
 * Every engine's migration DDL row, composed when this module loads from `BUNDLED_MIGRATION_DDL` and Studio's migration
 * DDL function table, so a committed module naming a function Studio holds none for fails every importer by that
 * sentence. Keyed in the projection's ascending id order, and total over the bundled ids, `BundledEngineId`, since the
 * generated record is typed over them.
 */
export const MIGRATION_DDL: Readonly<Record<BundledEngineId, MigrationDdlSpec>> = Object.freeze(
  Object.fromEntries(
    (Object.keys(BUNDLED_MIGRATION_DDL) as BundledEngineId[]).map((id) => [
      id,
      composeMigrationDdl(id, BUNDLED_MIGRATION_DDL[id], MIGRATION_DDL_FUNCTIONS),
    ]),
  ) as Record<BundledEngineId, MigrationDdlSpec>,
);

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
 * `composeMigrationDdl` from its entry under its id and Studio's migration DDL function table, once per entry. A
 * bundled engine's row is its row of `MIGRATION_DDL`, and a package's entry names Studio's shared functions, states
 * declined changes (docs/providers/CONTRACT.md, clause S-19) or states the data its column statements are written from,
 * so it composes with no package code, but where it names a function of its own (`migrationWrittenOnServer`), whose
 * migration Studio's server writes and which this refuses by name, as any name it holds no function for.
 *
 * @throws {Error} `composeMigrationDdl`'s sentence naming the engine and the name, for a name Studio holds no function
 * for under the engine's id: a host defect, since the manifest validator refuses it first.
 */
export function migrationDdlOf(engine: MigrationDdlEngine): MigrationDdlSpec | null {
  const entry = engine.client.migrationDdl;
  if (entry === null) return null;
  const composed = COMPOSED_MIGRATION_DDL.get(entry) ?? new Map<string, MigrationDdlSpec>();
  const known = composed.get(engine.id);
  if (known !== undefined) return known;
  const row = composeMigrationDdl(engine.id, entry, MIGRATION_DDL_FUNCTIONS);
  composed.set(engine.id, row);
  COMPOSED_MIGRATION_DDL.set(entry, composed);
  return row;
}

/**
 * Whether Studio's server writes `engine`'s migration: its catalog entry states a written migration DDL that names, at
 * a slot of the SDK's `PACKAGE_MIGRATION_DDL_SLOTS`, a function that is no shared one and that Studio's own table holds
 * none of under the engine's id, its provider package's own function, which Studio calls on its server only. The
 * schema diff then asks the server for the migration, since `migrationDdlOf` refuses that name in the browser.
 */
export function migrationWrittenOnServer(engine: MigrationDdlEngine | undefined): boolean {
  const entry = engine?.client.migrationDdl ?? null;
  if (engine === undefined || entry === null || entry.tableDdl === "refused") return false;
  return PACKAGE_MIGRATION_DDL_SLOTS.some((slot) => {
    const value: unknown = entry[slot];
    if (typeof value !== "string") return false;
    const shared: readonly string[] = SHARED_MIGRATION_DDL_FUNCTIONS[slot];
    return !shared.includes(value) && !holdsFunction(OWN_TABLES[slot](MIGRATION_DDL_FUNCTIONS), engine.id, value);
  });
}

/**
 * The migration view's line for an engine whose catalog entry states no migration DDL (`migrationDdlOf` answers null):
 * one SQL comment line, shown after the header where the migration would stand, so a copy of it runs as nothing. It
 * names no engine, since a package's display name is declared text.
 */
export const MIGRATION_DDL_NOT_STATED_REFUSAL =
  "-- Studio writes no migration for this engine: its provider states no migration DDL.";
