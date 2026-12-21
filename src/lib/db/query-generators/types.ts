import type { DialectRequests } from "@libredb/provider-sdk/manifest";
import type { SqlTextEntry } from "@/lib/db/engine-catalog/projection";
import type { DialectOffers } from "@/lib/db/types";
import type { ColumnSchema } from "@/lib/types";

/**
 * What `useTabManager` hands a generator beside the path and the columns: whether the path names one key the key
 * browser listed. An arm that does not read it ignores it.
 */
export interface GeneratorScope {
  /**
   * The path names one key the key browser listed, and never a prefix group. Read by a generator whose key and group can share a name: a key
   * may be named `cache:*`, which is how the tree spells the group of the same name, and only the caller knows
   * which of the two it activated.
   */
  readonly namesKey?: boolean;
}

/**
 * What one query dialect writes for a tree click (`table`, run on the user's behalf) and for "Generate Query"
 * (`select`, written into a tab and not run), each from the object's path. A declared row action is written on
 * Studio's server by its provider package's function, never here.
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
}

/**
 * What one query language that spells names its own way says of its naming: how it quotes one name (`quote`) and a
 * whole address (`quotePath`). A row writes no text: a declaration of its language that states no dialect is refused
 * Generate Query (`languageGeneratorRefusal`). Read before any SQL form.
 */
export interface LanguageGenerators {
  readonly quote?: (name: string) => string;
  readonly quotePath?: (path: readonly string[]) => string;
}

/**
 * What the generators read of an engine: its id, the request functions its SQL statement facts name, and its entry's
 * query dialect name and row, null where it states no dialect: the row's offers decide whether Generate Count Query writes a count,
 * and its request templates write a dialect engine's text
 * (`dialectGeneratorsOf`), except where the row names request functions, whose text the package writes on Studio's
 * server (`requestWrittenOnServer`). A served engine of the browser's catalog (`ClientEngine`, src/lib/catalog/client-catalog.ts)
 * and a server's engine record (`EngineRecord`, src/lib/db/server-catalog.ts) are each one, so the browser, the server
 * and the VS Code extension's backend hand the generators the same thing.
 */
export interface GeneratorEngine {
  readonly id: string;
  /**
   * The engine's declared SQL text, which a quoted name is spelled to be read back by: a browser engine serves it under
   * `declared` (null where no register row reviewed its grammar), a server record holds it as is; null where it states none.
   */
  readonly sqlText: SqlTextEntry | { readonly declared: SqlTextEntry } | null;
  readonly client: {
    /** The functions its SQL statement facts name for its tree click and Generate Query, null where it names none. */
    readonly sqlRequestFunctions: { readonly table: string; readonly select: string } | null;
    readonly editor: {
      readonly queryDialect: string | null;
      readonly dialect:
        | (DialectOffers & {
            readonly generators: DialectRequests | null;
            readonly requestFunctions?: {
              readonly table: string;
              readonly select: string;
              readonly rowAction?: string;
              readonly count?: string;
              readonly insert?: string;
            };
          })
        | null;
    };
  };
}
