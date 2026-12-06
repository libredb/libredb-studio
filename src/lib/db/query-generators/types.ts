import type { DialectRequests, SqlGenerators } from "@libredb/provider-sdk/manifest";
import type { DialectOffers, ProviderCapabilities } from "@/lib/db/types";
import type { ColumnSchema } from "@/lib/types";

/**
 * What `useTabManager` hands a generator beside the path and the columns: the object's kind for a row action, and
 * whether the path names one key the key browser listed. An arm that reads neither ignores it.
 */
export interface GeneratorScope {
  /** The object's kind, `DatabaseObject.kind`, handed to `rowAction`, whose statement depends on what the row is. */
  readonly kind?: string;
  /**
   * The path names one key the key browser listed, and never a prefix group. Read by a generator whose key and group can share a name: a key
   * may be named `cache:*`, which is how the tree spells the group of the same name, and only the caller knows
   * which of the two it activated.
   */
  readonly namesKey?: boolean;
}

/**
 * What one query dialect writes for a tree click (`table`, run on the user's behalf) and for "Generate Query"
 * (`select`, written into a tab and not run), each from the object's path, and, for a dialect whose provider
 * declares `ProviderCapabilities.rowActions`, what each declared row action runs (`rowAction`).
 */
export interface DialectGenerators {
  readonly table: (
    path: readonly string[],
    columns: readonly ColumnSchema[] | undefined,
    scope: GeneratorScope | undefined,
  ) => string;
  readonly select: (
    path: readonly string[],
    columns: readonly ColumnSchema[],
    scope: GeneratorScope | undefined,
  ) => string;
  /**
   * The statement one declared row action runs on one object, by the action's id, with the object's kind
   * on `scope.kind`. Absent on every dialect whose provider declares no row action.
   *
   * The statement reads and never writes: it runs on click with no role asked and no editing step. Every segment of `path` is an object name taken from a listing, which a
   * user of the database can choose, so it is quoted by the dialect's own quoting rule and never
   * concatenated.
   */
  readonly rowAction?: (path: readonly string[], actionId: string, scope: GeneratorScope) => string;
  /**
   * The statement Generate Count Query writes for one object, on a dialect whose row, as the engine's catalog entry
   * states it, offers it. Absent on every dialect whose row does not; `generateCountQuery` refuses a row that offers a
   * count and writes none, rather than falling through to the JSON language's count document.
   */
  readonly count?: (path: readonly string[]) => string;
}

/**
 * What one query language an engine writes its own text in says, for a declaration with no dialect: the tree click
 * (`table`) and Generate Query (`select`) from the object's path, stated together or not at all, Generate Count Query
 * (`count`) where the language writes its own count, and, where the language spells names its own way, how it quotes
 * one name (`quote`) and a whole address (`quotePath`). A row stating its naming alone writes no text, so a declaration
 * of its language that states no dialect is refused Generate Query (`languageWriters`). Each form also receives the
 * declaration it writes for. Read before any SQL form.
 */
export interface LanguageGenerators {
  readonly table?: (
    path: readonly string[],
    columns: readonly ColumnSchema[] | undefined,
    capabilities: ProviderCapabilities,
  ) => string;
  readonly select?: (
    path: readonly string[],
    columns: readonly ColumnSchema[],
    capabilities: ProviderCapabilities,
  ) => string;
  readonly count?: (path: readonly string[], capabilities: ProviderCapabilities) => string;
  /** The address a request in the language carries for the object at `path`, where its requests carry one. */
  readonly address?: (path: readonly string[], capabilities: ProviderCapabilities) => Readonly<Record<string, unknown>>;
  readonly quote?: (name: string) => string;
  readonly quotePath?: (path: readonly string[]) => string;
}

/** What an SQL row reads of the declaration it writes for. */
export interface SqlFormContext {
  /** The declaration's identifier quoting, `quoteIdentifier` with every rule ahead of the row's own. */
  readonly quote: (name: string) => string;
  /** The statement terminator: `;`, or nothing on a grammar with none. */
  readonly terminator: string;
}

/**
 * What the generators read of an engine: its id, its catalog entry's SQL generator forms, and its entry's query dialect
 * name and row, null where it states no dialect: the row's offers decide whether Generate Count Query writes a count,
 * and its request templates, or Studio's generators for the dialect's name, write a dialect engine's text
 * (`dialectGeneratorsOf`), except where the row names request functions, whose text the package writes on Studio's
 * server (`requestWrittenOnServer`). A served engine of the browser's catalog (`ClientEngine`, src/lib/catalog/client-catalog.ts)
 * and a server's engine record (`EngineRecord`, src/lib/db/server-catalog.ts) are each one, so the browser, the server
 * and the VS Code extension's backend hand the generators the same thing.
 */
export interface GeneratorEngine {
  readonly id: string;
  readonly client: {
    readonly sqlGenerators: SqlGenerators;
    /** The functions its SQL statement facts name for its tree click and Generate Query, null where it names none. */
    readonly sqlRequestFunctions: { readonly table: string; readonly select: string } | null;
    readonly editor: {
      readonly queryDialect: string | null;
      readonly dialect:
        | (DialectOffers & {
            readonly generators: DialectRequests;
            readonly requestFunctions?: {
              readonly table: string;
              readonly select: string;
              readonly rowAction?: string;
              readonly count?: string;
            };
          })
        | null;
    };
  };
}

/**
 * What one SQL engine writes apart from the shared SQL forms, the answer `sqlFormsOf` reads for its catalog entry, so a
 * connection's forms follow its engine and never the port its declaration names. No entry answers one today: an entry's
 * forms name its package's own functions, which Studio does not run (docs/providers/CONTRACT.md, clause S-22).
 * `quote` is the engine's identifier quoting, read after a declared `identifierQuoting`; the forms are optional and
 * each replaces the shared one at its place.
 */
export interface SqlEngineGenerators {
  /** A name quoted for the engine, left bare where it round-trips bare and `always` is false. */
  readonly quote: (name: string, always: boolean) => string;
  /** The tree click's statement on the quoted address, ahead of a declared projection or time window. */
  readonly table?: (table: string, context: SqlFormContext) => string;
  /** Generate Query's statement on the quoted address, ahead of a declared time window. */
  readonly select?: (table: string, columns: readonly ColumnSchema[], context: SqlFormContext) => string;
  /** Generate Query's statement on the quoted address and its projected column list, after a declared time window. */
  readonly selectList?: (table: string, columnList: string, context: SqlFormContext) => string;
  /** The count Generate Count Query writes, where the engine's is not `COUNT(*)`. */
  readonly countExpression?: string;
}
