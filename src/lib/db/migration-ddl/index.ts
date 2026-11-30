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
 * is added to `MIGRATION_DDL_FUNCTIONS`, from a module beside its provider.
 */
import type {
  MigrationDdlSlot,
  MigrationDeclineFill,
  MigrationDeclineSlot,
  SharedMigrationDdlFunction,
} from "@libredb/provider-sdk/sql";
import type { BundledEngineId } from "@/lib/db/engine-catalog/catalog.generated";
import { BUNDLED_MIGRATION_DDL } from "@/lib/db/engine-catalog/migration-ddl.generated";
import type { MigrationDdlEntry } from "@/lib/db/engine-catalog/projection";
import { boundFunction, type FunctionTable, slotFunctionTable } from "@/lib/db/function-table";
import {
  BIGQUERY_ADD_FOREIGN_KEY,
  BIGQUERY_CREATE_INDEX,
  BIGQUERY_CREATE_TABLE_FOREIGN_KEY,
  BIGQUERY_CREATE_TABLE_PRIMARY_KEY,
  BIGQUERY_DROP_FOREIGN_KEY,
  BIGQUERY_DROP_INDEX,
  BIGQUERY_MODIFY_COLUMN,
} from "@/lib/db/providers/sql/bigquery/migration-ddl";
import {
  CASSANDRA_ADD_COLUMN,
  CASSANDRA_ADD_FOREIGN_KEY,
  CASSANDRA_COLUMN_DEF,
  CASSANDRA_CREATE_TABLE_REFUSAL,
  CASSANDRA_DROP_COLUMN,
  CASSANDRA_DROP_FOREIGN_KEY,
  CASSANDRA_MODIFY_COLUMN,
} from "@/lib/db/providers/sql/cassandra/migration-ddl";
import {
  CLICKHOUSE_ADD_FOREIGN_KEY,
  CLICKHOUSE_COLUMN_DEF,
  CLICKHOUSE_CREATE_INDEX,
  CLICKHOUSE_CREATE_TABLE_FOREIGN_KEY,
  CLICKHOUSE_DROP_FOREIGN_KEY,
  CLICKHOUSE_DROP_INDEX,
  CLICKHOUSE_MODIFY_COLUMN,
} from "@/lib/db/providers/sql/clickhouse/migration-ddl";
import {
  DATABEND_ADD_FOREIGN_KEY,
  DATABEND_CREATE_INDEX,
  DATABEND_CREATE_TABLE_FOREIGN_KEY,
  DATABEND_CREATE_TABLE_PRIMARY_KEY,
  DATABEND_DROP_FOREIGN_KEY,
  DATABEND_DROP_INDEX,
  DATABEND_MODIFY_COLUMN,
} from "@/lib/db/providers/sql/databend/migration-ddl";
import { DB2_DROP_FOREIGN_KEY, DB2_DROP_INDEX, DB2_MODIFY_COLUMN } from "@/lib/db/providers/sql/db2/migration-ddl";
import {
  DUCKDB_ADD_FOREIGN_KEY,
  DUCKDB_CREATE_TABLE_FOREIGN_KEY,
  DUCKDB_DROP_FOREIGN_KEY,
} from "@/lib/db/providers/sql/duckdb/migration-ddl";
import {
  LIBSQL_ADD_FOREIGN_KEY,
  LIBSQL_CREATE_TABLE_FOREIGN_KEY,
  LIBSQL_DROP_FOREIGN_KEY,
  LIBSQL_MODIFY_COLUMN,
} from "@/lib/db/providers/sql/libsql/migration-ddl";
import { MSSQL_ADD_COLUMN, MSSQL_DROP_INDEX, MSSQL_MODIFY_COLUMN } from "@/lib/db/providers/sql/mssql-migration-ddl";
import {
  MYSQL_DROP_FOREIGN_KEY,
  MYSQL_DROP_INDEX,
  MYSQL_MODIFY_COLUMN,
} from "@/lib/db/providers/sql/mysql-migration-ddl";
import {
  ORACLE_ADD_COLUMN,
  ORACLE_COLUMN_DEF,
  ORACLE_DROP_FOREIGN_KEY,
  ORACLE_DROP_INDEX,
  ORACLE_DROP_TABLE,
  ORACLE_MODIFY_COLUMN,
} from "@/lib/db/providers/sql/oracle-migration-ddl";
import {
  SNOWFLAKE_CREATE_INDEX,
  SNOWFLAKE_DROP_INDEX,
  SNOWFLAKE_MODIFY_COLUMN,
} from "@/lib/db/providers/sql/snowflake/migration-ddl";
import {
  SPARK_ADD_FOREIGN_KEY,
  SPARK_CREATE_INDEX,
  SPARK_CREATE_TABLE_FOREIGN_KEY,
  SPARK_CREATE_TABLE_PRIMARY_KEY,
  SPARK_DROP_FOREIGN_KEY,
  SPARK_DROP_INDEX,
  SPARK_MODIFY_COLUMN,
} from "@/lib/db/providers/sql/spark/migration-ddl";
import {
  SQLITE_ADD_FOREIGN_KEY,
  SQLITE_CREATE_TABLE_FOREIGN_KEY,
  SQLITE_DROP_COLUMN,
  SQLITE_DROP_FOREIGN_KEY,
  SQLITE_MODIFY_COLUMN,
} from "@/lib/db/providers/sql/sqlite-migration-ddl";
import {
  TRINO_ADD_FOREIGN_KEY,
  TRINO_CREATE_INDEX,
  TRINO_CREATE_TABLE_FOREIGN_KEY,
  TRINO_CREATE_TABLE_PRIMARY_KEY,
  TRINO_DROP_FOREIGN_KEY,
  TRINO_DROP_INDEX,
  TRINO_MODIFY_COLUMN,
} from "@/lib/db/providers/sql/trino/migration-ddl";
import { DEFAULT_CONNECTION_TYPE } from "@/lib/db/default-connection-type";
import { assertDatabaseType, typeIdRow } from "@/lib/db/type-id";
import type { DatabaseType } from "@/lib/types";
import { NO_CONNECTION_MIGRATION_DDL } from "./no-connection";
import {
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
 * which binds with no engine; and in each slot kind, the functions the committed declarations name, each the one
 * Studio's source holds for that engine at that slot: 92 of them a building block of ./shared.ts, and 72 an engine's
 * own, from the module beside its provider. Every committed declaration names each function by its slot's own name
 * (clause M-31), so each kind is built by `slotFunctionTable`, and tests/unit/db/migration-ddl/compose.test.ts holds the
 * shared table to the SDK's vocabulary and the engine tables to exactly the names the committed declarations give.
 *
 * Every migration DDL function runs in the browser, in the schema diff panel, so only Studio's own functions are bound
 * here (clause S-19): a package's engine names shared functions only, which the manifest validator holds it to, or
 * states a declined change, and a name this table does not hold is refused when the row is composed.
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
    dropIndex: { dropIndexStandard: standardDropIndex },
    addForeignKey: { addForeignKeyStandard: standardAddForeignKey },
    dropForeignKey: { dropForeignKeyStandard: standardDropForeignKey },
    addColumn: { addColumnStandard: standardAddColumn },
    dropColumn: { dropColumnStandard: standardDropColumn },
    modifyColumn: { modifyColumnStandard: standardModifyColumn },
    dropTable: { dropTableStandard: standardDropTable },
  }),
  createTablePrimaryKeys: slotFunctionTable("createTablePrimaryKey", {
    bigquery: BIGQUERY_CREATE_TABLE_PRIMARY_KEY,
    clickhouse: standardPrimaryKey,
    databend: DATABEND_CREATE_TABLE_PRIMARY_KEY,
    db2: standardPrimaryKey,
    duckdb: standardPrimaryKey,
    libsql: standardPrimaryKey,
    mssql: standardPrimaryKey,
    mysql: standardPrimaryKey,
    oracle: standardPrimaryKey,
    postgres: standardPrimaryKey,
    snowflake: standardPrimaryKey,
    spark: SPARK_CREATE_TABLE_PRIMARY_KEY,
    sqlite: standardPrimaryKey,
    trino: TRINO_CREATE_TABLE_PRIMARY_KEY,
  }),
  createTableForeignKeys: slotFunctionTable("createTableForeignKey", {
    bigquery: BIGQUERY_CREATE_TABLE_FOREIGN_KEY,
    clickhouse: CLICKHOUSE_CREATE_TABLE_FOREIGN_KEY,
    databend: DATABEND_CREATE_TABLE_FOREIGN_KEY,
    db2: standardCreateTableForeignKey,
    duckdb: DUCKDB_CREATE_TABLE_FOREIGN_KEY,
    libsql: LIBSQL_CREATE_TABLE_FOREIGN_KEY,
    mssql: standardCreateTableForeignKey,
    mysql: standardCreateTableForeignKey,
    oracle: standardCreateTableForeignKey,
    postgres: standardCreateTableForeignKey,
    snowflake: standardCreateTableForeignKey,
    spark: SPARK_CREATE_TABLE_FOREIGN_KEY,
    sqlite: SQLITE_CREATE_TABLE_FOREIGN_KEY,
    trino: TRINO_CREATE_TABLE_FOREIGN_KEY,
  }),
  createTableRefusals: slotFunctionTable("createTableRefusal", {
    cassandra: CASSANDRA_CREATE_TABLE_REFUSAL,
  }),
  columnDefs: slotFunctionTable("columnDef", {
    bigquery: standardColumnDef,
    cassandra: CASSANDRA_COLUMN_DEF,
    clickhouse: CLICKHOUSE_COLUMN_DEF,
    databend: standardColumnDef,
    db2: standardColumnDef,
    duckdb: standardColumnDef,
    libsql: standardColumnDef,
    mssql: standardColumnDef,
    mysql: standardColumnDef,
    oracle: ORACLE_COLUMN_DEF,
    postgres: standardColumnDef,
    snowflake: standardColumnDef,
    spark: standardColumnDef,
    sqlite: standardColumnDef,
    trino: standardColumnDef,
  }),
  createIndexes: slotFunctionTable("createIndex", {
    bigquery: BIGQUERY_CREATE_INDEX,
    cassandra: standardCreateIndex,
    clickhouse: CLICKHOUSE_CREATE_INDEX,
    databend: DATABEND_CREATE_INDEX,
    db2: standardCreateIndex,
    duckdb: standardCreateIndex,
    libsql: standardCreateIndex,
    mssql: standardCreateIndex,
    mysql: standardCreateIndex,
    oracle: standardCreateIndex,
    postgres: standardCreateIndex,
    snowflake: SNOWFLAKE_CREATE_INDEX,
    spark: SPARK_CREATE_INDEX,
    sqlite: standardCreateIndex,
    trino: TRINO_CREATE_INDEX,
  }),
  dropIndexes: slotFunctionTable("dropIndex", {
    bigquery: BIGQUERY_DROP_INDEX,
    cassandra: standardDropIndex,
    clickhouse: CLICKHOUSE_DROP_INDEX,
    databend: DATABEND_DROP_INDEX,
    db2: DB2_DROP_INDEX,
    duckdb: standardDropIndex,
    libsql: standardDropIndex,
    mssql: MSSQL_DROP_INDEX,
    mysql: MYSQL_DROP_INDEX,
    oracle: ORACLE_DROP_INDEX,
    postgres: standardDropIndex,
    snowflake: SNOWFLAKE_DROP_INDEX,
    spark: SPARK_DROP_INDEX,
    sqlite: standardDropIndex,
    trino: TRINO_DROP_INDEX,
  }),
  addForeignKeys: slotFunctionTable("addForeignKey", {
    bigquery: BIGQUERY_ADD_FOREIGN_KEY,
    cassandra: CASSANDRA_ADD_FOREIGN_KEY,
    clickhouse: CLICKHOUSE_ADD_FOREIGN_KEY,
    databend: DATABEND_ADD_FOREIGN_KEY,
    db2: standardAddForeignKey,
    duckdb: DUCKDB_ADD_FOREIGN_KEY,
    libsql: LIBSQL_ADD_FOREIGN_KEY,
    mssql: standardAddForeignKey,
    mysql: standardAddForeignKey,
    oracle: standardAddForeignKey,
    postgres: standardAddForeignKey,
    snowflake: standardAddForeignKey,
    spark: SPARK_ADD_FOREIGN_KEY,
    sqlite: SQLITE_ADD_FOREIGN_KEY,
    trino: TRINO_ADD_FOREIGN_KEY,
  }),
  dropForeignKeys: slotFunctionTable("dropForeignKey", {
    bigquery: BIGQUERY_DROP_FOREIGN_KEY,
    cassandra: CASSANDRA_DROP_FOREIGN_KEY,
    clickhouse: CLICKHOUSE_DROP_FOREIGN_KEY,
    databend: DATABEND_DROP_FOREIGN_KEY,
    db2: DB2_DROP_FOREIGN_KEY,
    duckdb: DUCKDB_DROP_FOREIGN_KEY,
    libsql: LIBSQL_DROP_FOREIGN_KEY,
    mssql: standardDropForeignKey,
    mysql: MYSQL_DROP_FOREIGN_KEY,
    oracle: ORACLE_DROP_FOREIGN_KEY,
    postgres: standardDropForeignKey,
    snowflake: standardDropForeignKey,
    spark: SPARK_DROP_FOREIGN_KEY,
    sqlite: SQLITE_DROP_FOREIGN_KEY,
    trino: TRINO_DROP_FOREIGN_KEY,
  }),
  addColumns: slotFunctionTable("addColumn", {
    bigquery: standardAddColumn,
    cassandra: CASSANDRA_ADD_COLUMN,
    clickhouse: standardAddColumn,
    databend: standardAddColumn,
    db2: standardAddColumn,
    duckdb: standardAddColumn,
    libsql: standardAddColumn,
    mssql: MSSQL_ADD_COLUMN,
    mysql: standardAddColumn,
    oracle: ORACLE_ADD_COLUMN,
    postgres: standardAddColumn,
    snowflake: standardAddColumn,
    spark: standardAddColumn,
    sqlite: standardAddColumn,
    trino: standardAddColumn,
  }),
  dropColumns: slotFunctionTable("dropColumn", {
    bigquery: standardDropColumn,
    cassandra: CASSANDRA_DROP_COLUMN,
    clickhouse: standardDropColumn,
    databend: standardDropColumn,
    db2: standardDropColumn,
    duckdb: standardDropColumn,
    libsql: standardDropColumn,
    mssql: standardDropColumn,
    mysql: standardDropColumn,
    oracle: standardDropColumn,
    postgres: standardDropColumn,
    snowflake: standardDropColumn,
    spark: standardDropColumn,
    sqlite: SQLITE_DROP_COLUMN,
    trino: standardDropColumn,
  }),
  modifyColumns: slotFunctionTable("modifyColumn", {
    bigquery: BIGQUERY_MODIFY_COLUMN,
    cassandra: CASSANDRA_MODIFY_COLUMN,
    clickhouse: CLICKHOUSE_MODIFY_COLUMN,
    databend: DATABEND_MODIFY_COLUMN,
    db2: DB2_MODIFY_COLUMN,
    duckdb: standardModifyColumn,
    libsql: LIBSQL_MODIFY_COLUMN,
    mssql: MSSQL_MODIFY_COLUMN,
    mysql: MYSQL_MODIFY_COLUMN,
    oracle: ORACLE_MODIFY_COLUMN,
    postgres: standardModifyColumn,
    snowflake: SNOWFLAKE_MODIFY_COLUMN,
    spark: SPARK_MODIFY_COLUMN,
    sqlite: SQLITE_MODIFY_COLUMN,
    trino: TRINO_MODIFY_COLUMN,
  }),
  dropTables: slotFunctionTable("dropTable", {
    bigquery: standardDropTable,
    cassandra: standardDropTable,
    clickhouse: standardDropTable,
    databend: standardDropTable,
    db2: standardDropTable,
    duckdb: standardDropTable,
    libsql: standardDropTable,
    mssql: standardDropTable,
    mysql: standardDropTable,
    oracle: ORACLE_DROP_TABLE,
    postgres: standardDropTable,
    snowflake: standardDropTable,
    spark: standardDropTable,
    sqlite: standardDropTable,
    trino: standardDropTable,
  }),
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
  createTableRefusal: (line) => () => filled<"createTableRefusal">(line, {}),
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

/**
 * The written row `entry` declares: its wrapper a frozen `{ begin, commit }` or null, its CREATE TABLE by
 * `createTableOf`, its nine writers bound by `bound`, and its reasons a frozen copy in their order.
 */
function writtenOf(id: string, entry: WrittenEntry, functions: MigrationDdlFunctions): TableDdlWritten {
  const wrapper = entry.transactionWrapper;
  return Object.freeze({
    tableDdl: "written",
    transactionWrapper: wrapper === null ? null : Object.freeze({ begin: wrapper.begin, commit: wrapper.commit }),
    createTable: createTableOf(id, entry.createTable, functions),
    columnDef: bound(id, functions, "columnDef", entry.columnDef),
    createIndex: bound(id, functions, "createIndex", entry.createIndex),
    dropIndex: bound(id, functions, "dropIndex", entry.dropIndex),
    addForeignKey: bound(id, functions, "addForeignKey", entry.addForeignKey),
    dropForeignKey: bound(id, functions, "dropForeignKey", entry.dropForeignKey),
    addColumn: bound(id, functions, "addColumn", entry.addColumn),
    dropColumn: bound(id, functions, "dropColumn", entry.dropColumn),
    modifyColumn: bound(id, functions, "modifyColumn", entry.modifyColumn),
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
 * What `migrationDdlOf` reads of an engine: its id and its catalog entry's migration DDL, each function as its name and
 * each declined change as its line, null where it states none. A served engine of the browser's catalog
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
 * bundled engine's row is its row of `MIGRATION_DDL`, and a package's entry names only Studio's shared functions or
 * states declined changes (docs/providers/CONTRACT.md, clause S-19), so it composes with no package code.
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
 * The spec for a connection's type: `undefined` (no connection) gives the no-connection spec, and a type id its row,
 * read through `typeIdRow`, so any other value is refused by name and `"constructor"` is never read as a row.
 *
 * @throws {UnknownProviderError} When `type` is defined and not a type id: a string that names no provider, `""`,
 * `null`, or a value that is not text.
 */
export function migrationDdlFor(type: string | undefined): MigrationDdlSpec {
  if (type === undefined) return NO_CONNECTION_MIGRATION_DDL;
  return typeIdRow(MIGRATION_DDL, type);
}

/**
 * Whether Studio holds a migration DDL row for engine `id`: every engine Studio ships has one, and a provider package's
 * engine has none, since Studio composes no package's migration DDL (docs/providers/CONTRACT.md, C-106), so a migration
 * of its schema diff is refused by name with `MIGRATION_DDL_NOT_HELD_REFUSAL`. Read by own key.
 */
export function migrationDdlHeld(id: string): boolean {
  return Object.hasOwn(MIGRATION_DDL, id);
}

/**
 * The migration view's refusal for an engine whose migration DDL Studio does not hold (`migrationDdlHeld`): one SQL
 * comment line, shown where the migration would stand, so a copy of it runs as nothing. It names no engine, since a
 * package's display name is declared text.
 */
export const MIGRATION_DDL_NOT_HELD_REFUSAL =
  "-- Studio writes no migration for this engine: it composes migration DDL only for the engines it ships, not for a provider package's.";

/**
 * The word the migration's `-- Dialect:` header prints: the default connection type for `undefined`, which is what
 * `SchemaDiff.tsx` passed with no connection open, and the type id as given otherwise, so the generator holds no
 * type id of its own.
 *
 * @throws {UnknownProviderError} When `type` is defined and not a type id: a string that names no provider, `""`,
 * `null`, or a value that is not text.
 */
export function migrationDialectHeader(type: string | undefined): string {
  if (type !== undefined) assertDatabaseType(type);
  return type === undefined ? DEFAULT_CONNECTION_TYPE : type;
}
