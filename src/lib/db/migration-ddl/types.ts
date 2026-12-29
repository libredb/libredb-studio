/**
 * The migration DDL contract: what one engine's row tells the schema-diff migration generator about the text it
 * writes. Each statement kind has its own required function returning the whole statement, and no flag is read by two
 * statement kinds (spec 5.5). Each row is composed from the engine's declaration by src/lib/db/migration-ddl/index.ts,
 * each function bound by Studio's migration DDL function table, a shared
 * function by its vocabulary name, a declined change as the writer of its line, and a column statement's
 * data as the writer ./column-statements.ts builds from it.
 *
 * Every identifier arrives already quoted by the generator with the engine's declared identifier quoting, so no
 * function quotes one itself.
 */
import type { ColumnDiff } from "@/lib/schema-diff/types";

export type { ColumnDiff } from "@/lib/schema-diff/types";

/** Quoted parts of one foreign key: constraint `"fk_<table>_<column>"`, column, and references `"<table>"("<column>")`. */
export interface ForeignKeyDdl {
  readonly constraint: string;
  readonly column: string;
  readonly references: string;
}

/** Quoted parts of one index; qualifiedName is today's indexId (container path plus name). */
export interface IndexDdl {
  readonly name: string;
  readonly qualifiedName: string;
  readonly unique: boolean;
  readonly columns: readonly string[];
}

/** Where a CREATE TABLE part goes: a line inside the parenthesized list, or a statement after it. */
export type InsideOrAfter = { readonly inside: string } | { readonly after: string };

export type CreateTableDdl =
  | { readonly kind: "refused"; readonly createTableRefusal: (table: string) => string }
  | {
      readonly kind: "written";
      readonly primaryKey: (columns: readonly string[]) => InsideOrAfter;
      readonly foreignKey: (fk: ForeignKeyDdl, table: string) => InsideOrAfter;
    };

/** A CREATE TABLE the engine writes: its primary key and foreign key writers. */
export type WrittenCreateTable = Extract<CreateTableDdl, { readonly kind: "written" }>;

/** A CREATE TABLE the engine refuses: the writer of the line in its place. */
export type RefusedCreateTable = Extract<CreateTableDdl, { readonly kind: "refused" }>;

export interface TableDdlRefused {
  readonly tableDdl: "refused";
  /** The one line after the header in place of any DDL ("-- <label>: Cannot generate table DDL. <reason>"). */
  readonly refusal: string;
}

export interface TableDdlWritten {
  readonly tableDdl: "written";
  readonly transactionWrapper: { readonly begin: string; readonly commit: string } | null;
  readonly createTable: CreateTableDdl;
  readonly columnDef: (col: ColumnDiff, column: string) => string;
  readonly createIndex: (index: IndexDdl, table: string) => string;
  readonly dropIndex: (index: IndexDdl, table: string) => string;
  readonly addForeignKey: (fk: ForeignKeyDdl, table: string) => string;
  readonly dropForeignKey: (constraint: string, table: string) => string;
  readonly addColumn: (definition: string, table: string) => string;
  readonly dropColumn: (col: ColumnDiff, column: string, table: string) => string;
  /**
   * The line in place of a DROP COLUMN of a column that a constraint of the source covers, or null where the engine
   * declares none. No generator reads it yet (libredb/libredb-studio#3873), and no bundled package declares one.
   */
  readonly dropConstrainedColumn: ((col: ColumnDiff) => string) | null;
  readonly modifyColumn: (col: ColumnDiff, column: string, table: string) => readonly string[];
  readonly dropTable: (table: string) => string;
}

export type MigrationDdlSpec = TableDdlRefused | TableDdlWritten;
