/**
 * The editor's per-engine facts, read from the served engines' entries in the page's engine catalog (`ClientCatalog`,
 * ./client-catalog; `useEngineCatalog` in src/hooks/use-client-catalog.ts) and never from a generated record or by
 * type: the tab type an engine's tabs open under, the Monaco language a tab type renders in, the execution UI (the rolled-back notice's commit keyword
 * and the consent card's deadline), and how the engine's plan is asked and when (`planOfferOf`). Query history's mask is the dialect row of the same entry
 * (`historyMaskOf` in src/lib/history-mask.ts). The server composes each entry from its package's declaration.
 *
 * No reader of the entry's explain format is here: a provider may answer a connection's explain format per connection
 * (some engines measure theirs at connect), so the editor keeps reading the
 * connection's own answer from provider-meta, which for a package engine is its entry's value. How the
 * plan is asked is the engine's, not the connection's, so it is read from the entry. The
 * dialect row's four offers and the editor language registry's stated facts are read from the generated records still,
 * and move onto the entry in a later change.
 *
 * The tab type is the engine's dialect name or its query language's tab type, text a package may name,
 * and `QueryTab["type"]` is text, so it is read as the entry states it. The
 * Monaco id is typed as the published `EditorLanguage`, and is a member: admission holds a package's Monaco id to the
 * names Studio holds, unless the package states that language's console or tokenizer as data under an id the installed
 * editor does not register itself (src/lib/provider-host/held-names.ts), the composer refuses a package whose dialect,
 * tab type or editor language row differs from Studio's or another package's (`catalogConflicts` in
 * src/lib/db/server-catalog-compose.ts).
 *
 * The server reads an engine's Monaco id through the same reader, over the installed catalog's records rather than the
 * browser's copy, from the tab type the engine's record states (`servedEditorLanguageOf` in ./served-editor-language),
 * so the analysis route, the VS Code extension's child and the agent's plan drafts render a package engine's tab type
 * as the web editor's tab does.
 *
 * Besides type imports it loads only the no-connection execution UI, so a module the browser loads reads the facts
 * without loading a generated record.
 */
import type { EditorLanguage } from "@/lib/db/editor-language";
import { NO_CONNECTION_EXECUTION_UI } from "@/lib/db/execution-ui/no-connection";
import type { PlanOffer } from "@/lib/db/engine-catalog/projection";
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

/** Each catalog's Monaco id of every tab type, built on its first read; a catalog is never changed once read. */
const INDEXES = new WeakMap<EditorFactsCatalog, ReadonlyMap<string, string>>();

/**
 * `map` with `value` set at `key`, refusing by name a key `map` already holds with another value.
 *
 * @throws {Error} For a second, different value of one key: a host defect, which the server's composition refuses.
 */
function stateOnce(map: Map<string, string>, key: string, value: string): void {
  const known = map.get(key);
  if (known !== undefined && known !== value) {
    throw new Error(
      `The engine catalog states the Monaco id of the tab type ${JSON.stringify(key)} as both ${JSON.stringify(known)} and ${JSON.stringify(value)}: a host defect, since the server's composition refuses either.`,
    );
  }
  map.set(key, value);
}

/**
 * Each tab type of `catalog` with its Monaco id.
 *
 * @throws {Error} For two Monaco ids of one tab type.
 */
function indexOf(catalog: EditorFactsCatalog): ReadonlyMap<string, string> {
  const known = INDEXES.get(catalog);
  if (known !== undefined) return known;
  const monacoIdOfTabType = new Map<string, string>();
  for (const { client } of catalog.engines) {
    stateOnce(monacoIdOfTabType, client.editor.tabType, client.editor.tabEditor.monacoId);
  }
  INDEXES.set(catalog, monacoIdOfTabType);
  return monacoIdOfTabType;
}

/**
 * The tab type the active engine's tabs open under: its entry's, or `sql` with no connection open, the type a new
 * workspace's first tab has.
 */
export function tabTypeOf(engine: ClientEngine | null): QueryTab["type"] {
  return engine === null ? SQL : engine.client.editor.tabType;
}

/**
 * The Monaco language a tab of `type` renders in: the Monaco id the catalog's engines state for that tab type, or `sql`
 * for a type no served engine states, which a tab saved by a later release and restored here carries, and for a stored
 * value that is not a string, since the restore path copies a tab's type from storage unchecked. Each lookup is a `Map`
 * lookup, so `"constructor"` is a type no engine states.
 *
 * @throws {Error} For a catalog in which two engines state two Monaco ids for one tab type: a host defect, which the
 * server's composition refuses by its set rules (`catalogConflicts` in src/lib/db/server-catalog-compose.ts).
 */
export function editorLanguageOfTabType(catalog: EditorFactsCatalog, type: unknown): EditorLanguage {
  const monacoId = typeof type === "string" ? indexOf(catalog).get(type) : undefined;
  // A member of the union for every served engine; see the module's docblock.
  return (monacoId ?? SQL) as EditorLanguage;
}

/** What the dialects of SQL that Studio reads start a line comment with. */
const SQL_COMMENT_MARKS = ["--", "#", "//"] as const;

/**
 * The marks a line comment can start with in the text of an engine's query tab (#3892): those its language states, or
 * every mark of SQL's where it states none. For a reader that has to be safe and not exact: a dialect may not know one of
 * them, and in a language without line comments they are ordinary characters.
 */
export function lineCommentMarks({ client }: ClientEngine): readonly [string, ...string[]] {
  const { tokenizerData, consoleData } = client.editor.language;
  const [first, ...others] = [
    ...(tokenizerData?.lineComment === undefined ? [] : [tokenizerData.lineComment]),
    ...(consoleData?.dialect.commentMarkers ?? []),
    ...(consoleData?.dialect.bodyComments === true ? ["//"] : []),
  ];
  return first === undefined ? SQL_COMMENT_MARKS : [first, ...others];
}

/** The execution UI the active engine's entry states, or `NO_CONNECTION_EXECUTION_UI` with no connection open. */
export function executionUiOf(engine: ClientEngine | null): ExecutionUiSpec {
  return engine === null ? NO_CONNECTION_EXECUTION_UI : engine.client.editor.executionUi;
}

/**
 * How the active engine's plan is asked and when, as its entry states it (`PlanOffer`): null where its entry states no
 * explain format, and with no connection open.
 */
export function planOfferOf(engine: ClientEngine | null): PlanOffer | null {
  return engine === null ? null : engine.client.editor.plan;
}
