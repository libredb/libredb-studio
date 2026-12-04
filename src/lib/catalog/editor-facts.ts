/**
 * The editor's per-engine facts, read from the served engines' entries in the page's engine catalog (`ClientCatalog`,
 * ./client-catalog; `useEngineCatalog` in src/hooks/use-client-catalog.ts) and never from a generated record or by
 * type: the tab type an engine's tabs open under, the Monaco language a tab type renders in, the accent an agent
 * answer's statement block takes in a Monaco language, and the execution UI (the rolled-back notice's commit keyword
 * and the consent card's deadline). Query history's mask is the dialect row of the same entry
 * (`historyMaskOf` in src/lib/history-mask.ts). A bundled engine and a package engine are read alike, since the server
 * composes both entries from their declarations (docs/providers/CONTRACT.md, clauses S-23, M-50 and C-116).
 *
 * No reader of the entry's explain format is here: a provider may answer a connection's explain format per connection
 * (a Firestore emulator answers none; MySQL and PostgreSQL measure theirs at connect), so the editor keeps reading the
 * connection's own answer from provider-meta (clause M-49), which for a package engine is its entry's value. The
 * dialect row's four offers and the editor language registry's stated facts are read from the generated records still,
 * and move onto the entry in a later change.
 *
 * The entry's names are typed as the published unions `QueryTab["type"]` and `EditorLanguage`. The tab type is the
 * engine's dialect name or its query language's tab type, text a package may name (docs/providers/CONTRACT.md, clause
 * M-50): it is typed as `QueryTab["type"]` at this one boundary because the union names only Studio's bundled tab types
 * until the one release widens it, and every reader of a tab's type reads it as text (`editorLanguageOfTabType` here,
 * the tab bar's comparison with `sql`, the restore path). The Monaco id is a member: admission holds a package's Monaco
 * id to the names Studio holds, unless the package states that language's console or tokenizer as data under an id the
 * installed editor does not register itself (src/lib/provider-host/held-names.ts), the composer refuses a package whose dialect, tab
 * type or editor language row differs from Studio's or another package's (`catalogConflicts` in
 * src/lib/db/server-catalog-compose.ts), and a bundled engine's entry is projected from the same records, which
 * tests/unit/editor/tab-language-inputs.test.ts holds for every bundled engine.
 *
 * The server reads a tab type's Monaco id through the same reader, over the installed catalog's records rather than the
 * browser's copy (`servedEditorLanguageOf` in ./served-editor-language), so the analysis route and the VS Code
 * extension's child render a package engine's tab type as the web editor's tab does.
 *
 * Besides type imports it loads only the no-connection execution UI, so a module the browser loads reads the facts
 * without loading a generated record.
 */
import type { EditorLanguage } from "@/lib/db/editor-language";
import { NO_CONNECTION_EXECUTION_UI } from "@/lib/db/execution-ui/no-connection";
import type { ExecutionUiSpec } from "@/lib/db/execution-ui/types";
import type { QueryTab } from "@/lib/types";
import type { ClientCatalog, ClientEngine } from "./client-catalog";

/**
 * What the editor index reads of a catalog: its engines' client facts. A browser's `ClientCatalog` is one, and so are
 * the server's served records, whose `client` is the very object the browser's entry serves.
 */
export interface EditorFactsCatalog {
  readonly engines: readonly Pick<ClientEngine, "client">[];
}

/** The Monaco language a tab type no served engine states renders in, and the tab type no connection opens. */
const SQL = "sql";

/** A catalog's editor facts keyed across its engines: each tab type's Monaco id, and each Monaco id's accent. */
interface EditorIndex {
  readonly monacoIdOfTabType: ReadonlyMap<string, string>;
  readonly accentOfMonacoId: ReadonlyMap<string, string>;
}

/** Each catalog's editor index, built on its first read; a catalog is never changed once read. */
const INDEXES = new WeakMap<EditorFactsCatalog, EditorIndex>();

/**
 * `map` with `value` set at `key`, refusing by name a key `map` already holds with another value.
 *
 * @throws {Error} For a second, different value of one key: a host defect, which the server's composition refuses.
 */
function stateOnce(map: Map<string, string>, key: string, value: string, sentence: string): void {
  const known = map.get(key);
  if (known !== undefined && known !== value) {
    throw new Error(
      `The engine catalog states ${sentence} ${JSON.stringify(key)} as both ${JSON.stringify(known)} and ${JSON.stringify(value)}: a host defect, since the server's composition refuses either.`,
    );
  }
  map.set(key, value);
}

/**
 * `catalog`'s editor index.
 *
 * @throws {Error} For two Monaco ids of one tab type, or two accents of one Monaco id.
 */
function indexOf(catalog: EditorFactsCatalog): EditorIndex {
  const known = INDEXES.get(catalog);
  if (known !== undefined) return known;
  const monacoIdOfTabType = new Map<string, string>();
  const accentOfMonacoId = new Map<string, string>();
  for (const { client } of catalog.engines) {
    const { tabType, tabEditor, language } = client.editor;
    stateOnce(monacoIdOfTabType, tabType, tabEditor.monacoId, "the Monaco id of the tab type");
    stateOnce(accentOfMonacoId, tabEditor.monacoId, language.accent, "the accent of the Monaco id");
  }
  const index = { monacoIdOfTabType, accentOfMonacoId };
  INDEXES.set(catalog, index);
  return index;
}

/**
 * The tab type the active engine's tabs open under: its entry's, or `sql` with no connection open, the type a new
 * workspace's first tab has.
 */
export function tabTypeOf(engine: ClientEngine | null): QueryTab["type"] {
  // Text a package may name, typed as the published union at this one boundary; see the module's docblock.
  return (engine === null ? SQL : engine.client.editor.tabType) as QueryTab["type"];
}

/**
 * The Monaco language a tab of `type` renders in: the Monaco id the catalog's engines state for that tab type, or `sql`
 * for a type no served engine states, which a tab saved by a later release and restored here carries, and for a stored
 * value that is not a string, since the restore path copies a tab's type from storage unchecked. Each lookup is a `Map`
 * lookup, so `"constructor"` is a type no engine states.
 *
 * @throws {Error} For a catalog in which two engines state two Monaco ids for one tab type: a host defect, which the
 * server's composition refuses (clause C-106's set rules).
 */
export function editorLanguageOfTabType(catalog: EditorFactsCatalog, type: unknown): EditorLanguage {
  const monacoId = typeof type === "string" ? indexOf(catalog).monacoIdOfTabType.get(type) : undefined;
  // A member of the union for every served engine; see the module's docblock.
  return (monacoId ?? SQL) as EditorLanguage;
}

/**
 * The border class a statement block in Monaco language `language` takes: the accent the catalog's engines state for
 * it, or undefined for a language no served engine states, which a ledger written by a later release can name, drawn
 * untinted.
 *
 * @throws {Error} For a catalog in which two engines state two accents for one Monaco id: a host defect.
 */
export function languageAccent(catalog: ClientCatalog, language: string): string | undefined {
  return indexOf(catalog).accentOfMonacoId.get(language);
}

/** The execution UI the active engine's entry states, or `NO_CONNECTION_EXECUTION_UI` with no connection open. */
export function executionUiOf(engine: ClientEngine | null): ExecutionUiSpec {
  return engine === null ? NO_CONNECTION_EXECUTION_UI : engine.client.editor.executionUi;
}
