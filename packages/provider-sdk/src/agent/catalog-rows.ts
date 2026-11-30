/**
 * Reading a catalog capture's rows back into tables: the rows of each kind a capture read, the mutable table index an
 * engine's capture builder fills, the resolver of the engine's own word for what a relation is, and the three helpers
 * a builder fills its index with. Pure and engine-neutral.
 *
 * A table's column, index and foreign key are the call surface's own (`ColumnSchema`, `IndexSchema` and
 * `ForeignKeySchema` of `@libredb/provider-sdk/calls`), made writable here by a mapped type, so a column's members are
 * stated once; the import is a type only, so the entry loads no value from outside its own directory.
 */
import type { ColumnSchema, ForeignKeySchema, IndexSchema } from "../calls/types";
import type { AgentCatalogKind } from "./composed-sql";

/** `T` with every member writable, as a builder fills it. */
type Writable<T> = { -readonly [K in keyof T]: T[K] };

/** The rows of each catalog kind one capture read, keyed by the kind that read them. */
export type CatalogRows = ReadonlyMap<AgentCatalogKind, readonly Record<string, unknown>[]>;

/** One table a capture builder fills: its name, its writable columns, indexes and foreign keys, and its kind. */
export interface MutableTable {
  readonly name: string;
  readonly columns: Writable<ColumnSchema>[];
  readonly indexes: Writable<IndexSchema>[];
  readonly foreignKeys: Writable<ForeignKeySchema>[];
  /** The declared kind id this entry was identified as, where the catalog said. */
  readonly kind?: string;
}

/** The tables a capture builder answers, keyed by each table's own name. */
export type TableIndex = Map<string, MutableTable>;

/** One table as Studio reads a capture's answer: the members of `MutableTable`, read only. */
export interface CapturedTable {
  readonly name: string;
  readonly columns: readonly ColumnSchema[];
  readonly indexes: readonly IndexSchema[];
  readonly foreignKeys: readonly ForeignKeySchema[];
  readonly kind?: string;
}

/** What a catalog row's engine word resolves to: a declared kind id, or nothing. */
export type ComposedKindResolver = (word: unknown) => string | undefined;

/**
 * How one dialect's inventory is read: which catalog kinds to ask for, and how to turn their rows into tables.
 *
 * A dialect that states no capture gets no composed snapshot: its inventory is the provider's own object surface.
 * Composing a catalog statement and reading its rows back into an inventory are two questions, so a dialect can
 * honestly answer the first before the second; one that composes but declares no capture yields no composed snapshot,
 * which is the safe direction.
 */
export interface AgentCatalogCapture {
  /** The catalog kinds read, in order: the statement order, and so the fingerprint and the ledger bytes. */
  readonly kinds: readonly AgentCatalogKind[];
  /** The tables the rows of `kinds` read as, each kind resolved through `kindOf`. */
  readonly build: (rows: CatalogRows, kindOf: ComposedKindResolver) => ReadonlyMap<string, CapturedTable>;
  /**
   * The engine's own word for what a relation is, mapped onto the kind id the provider declares.
   *
   * Two vocabularies meet here and only one of them may reach a run. The catalog answers the engine's word, and what
   * the object tree, the object routes and a run's addressable objects speak is the provider's declared kind id, so
   * the map's right-hand side is the provider's own ids. An engine word with no entry, and an id the connection does
   * not declare, both resolve to no kind: the object still reaches the model, named and with its columns, under no
   * word at all, since a kind the provider never declared is one the tree draws no folder for, and a run and the tree
   * would disagree about what a thing is.
   */
  readonly kindWords: Readonly<Record<string, string>>;
}

/** Applies `change` to a known table, and drops the row when there is no such table. */
export function attach(tables: TableIndex, name: string, change: (table: MutableTable) => void): void {
  const table = tables.get(name);
  if (table !== undefined) change(table);
}

/** Marks the column named `columnName` of `table` as part of its primary key. */
export function markPrimary(table: MutableTable, columnName: string): void {
  for (const column of table.columns) {
    if (column.name === columnName) column.isPrimary = true;
  }
}

/** A table named `name` with no column, index or foreign key, and no kind. */
export function emptyTable(name: string): MutableTable {
  return { name, columns: [], indexes: [], foreignKeys: [] };
}
