import type * as Monaco from "monaco-editor";
import type { ProviderCapabilities } from "@/lib/db/types";
import type { ConsoleLanguage } from "@/lib/editor/console-language";
import type { SchemaCompletionCache } from "@/lib/editor/sql-completions";
import type { SqlGrammarSpec } from "@/lib/db/sql-grammar/types";
import type { SqlGrammar } from "@libredb/provider-sdk/sql";
import type { DatabaseType } from "@/lib/types";

/** One object of the editor's schema context, as the schema tree hands it to `QueryEditor` in JSON. */
export interface EditorSchemaObject {
  readonly name: string;
  /**
   * The object kind the engine declares it under, where the schema tree states one; a completion table stated as data
   * offers an object's name only under a name list of its kind.
   */
  readonly kind?: string;
  /** The object's address; a completion name list stated as data writes its segments where the list says so. */
  readonly path?: string[];
  readonly rowCount?: number | null;
  readonly columns?: ReadonlyArray<{
    readonly name: string;
    readonly type: string;
    readonly isPrimary?: boolean;
  }>;
}

/** What a language's completion source may read, all of it the editor's own props. */
export interface EditorCompletionContext {
  /** The schema context, pre-computed for the SQL completion source. */
  readonly schemaCache: SchemaCompletionCache;
  /** The schema context as parsed, for a source that reads paths rather than the SQL cache's names. */
  readonly schemaObjects: readonly EditorSchemaObject[];
  /**
   * The connection's type as the editor was handed it. No completion source reads it: the SQL source reads `sqlText`.
   * The registry reads it to pick the completion table an engine states beside one of Studio's languages
   * (`registerEditorCompletions`). It stays a member of this published type until the library's next major
   * (tests/unit/exports-database-type.test.ts).
   */
  readonly databaseType?: DatabaseType;
  /**
   * The grammar row an SQL tab's completion reads, the one the connected engine's catalog entry composes (`sqlTextOf`
   * in src/lib/db/sql-grammar), Studio's no-connection row with no connection open; null where the entry serves no SQL
   * text, and for a tab in another language: the SQL source then registers nothing.
   */
  readonly sqlText: SqlGrammarSpec | null;
  readonly capabilities?: ProviderCapabilities;
}

/**
 * One Monaco language the query editor renders, declared by whoever owns it: the provider whose console language it
 * is, or the shared SQL layer for `sql`; or composed from a console or a tokenizer a declaration states as data. The
 * registry in `./index.ts` collects them, and the editor reads nothing else.
 */
export interface EditorLanguageContribution {
  /** The Monaco language id, which is also this contribution's key in the registry. */
  readonly monacoId: string;
  /**
   * Registers the language with Monaco before an editor mounts; idempotent, since every mount calls it. Absent for a
   * language Monaco ships (`sql`, `json`) and for a console language, which `console` registers instead. A tokenizer
   * stated as data registers through it (`registerTokenizerLanguage`, src/lib/editor/tokenizer-language.ts).
   */
  readonly register?: (monaco: typeof Monaco) => void;
  /**
   * A console dialect's grammar facts and route table, which the registry registers under the dialect's id through
   * the shared console language. The Format button's tooltip also names the dialect from it.
   */
  readonly console?: ConsoleLanguage;
  /**
   * Registers this language's completion source for an editor of it, or answers undefined where the context gives it
   * nothing to complete. The editor disposes the answer when the language or the context changes. A tokenizer stated
   * as data with a completion table stated as data beside it completes through `registerDeclaredCompletions`
   * (src/lib/editor/declared-completions.ts), one stated with none has no completion source; so does a tokenizer and
   * table an engine states beside one of Studio's languages, for that engine's editors alone.
   */
  readonly completions?: (monaco: typeof Monaco, context: EditorCompletionContext) => Monaco.IDisposable | undefined;
  /**
   * What Format writes for the editor's text; absent, the tab has no Format button and the shortcut does nothing.
   * `grammar` is the connection's SQL grammar, which the SQL formatter reads its language from; the others ignore it.
   * A console composed from data has the console formatter bound to its dialect where a route of it takes a body.
   */
  readonly format?: (text: string, grammar?: SqlGrammar) => string;
  /**
   * The border class an agent answer's statement block takes in this language. Identity, never status: no accent is
   * one of the rail's status hues (amber, rose, emerald), and each stands apart from every other language's.
   */
  readonly accent: string;
}

/**
 * Studio's code of one Monaco language: its contribution without the accent, which the engine declarations state
 * (`editor.language.accent`, docs/providers/CONTRACT.md, clause M-77) and the registry in `./index.ts` composes with it.
 */
export type EditorLanguageCode = Omit<EditorLanguageContribution, "accent">;
