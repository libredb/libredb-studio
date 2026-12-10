/**
 * The editor language the server reads for a connection's engine where it holds no tab: the analysis route
 * (POST /api/db/statement/analyze), the VS Code extension's child and the agent's plan drafts, which open no editor of
 * their own and decide Run as the web editor's tab decides it.
 *
 * Server-only, by its read of the installed catalog (@/lib/db/server-catalog); no browser module imports it.
 */
import { type EditorFactsCatalog, editorLanguageOfTabType } from "@/lib/catalog/editor-facts";
import type { EditorLanguage } from "@/lib/db/editor-language";
import { type EngineRecord, servedEngines } from "@/lib/db/server-catalog";

/** Each served catalog's editor facts: its records in catalog order, keyed by the Map of records they were read from. */
const SERVED_FACTS = new WeakMap<ReadonlyMap<string, EngineRecord>, EditorFactsCatalog>();

/**
 * The editor language `engine`'s tabs render in: the Monaco id the served engines' records state for the tab type
 * `engine`'s record states (`client.editor.tabType`), read by the browser's own reader (`editorLanguageOfTabType` in
 * ./editor-facts) over the installed catalog's records, as the web editor's tab reads it (`tabTypeOf`). So a provider
 * package's engine whose dialect and tab type are its own answers its package's Monaco id, and a tab type no served
 * engine states, a record the installed catalog does not hold, answers `sql`, as the web editor's tab answers both.
 *
 * The records are read as `servedEngines()` answers them, and their facts are kept once per catalog, keyed by its Map
 * of records as `servedClientCatalog` keys its composition, so the index is built once per installed catalog.
 *
 * @throws {Error} `editorLanguageOfTabType`'s host defect, for a catalog in which two records state two Monaco ids for
 * one tab type, which the server's composition refuses.
 */
export function servedEditorLanguageOf(engine: EngineRecord): EditorLanguage {
  const engines = servedEngines();
  let facts = SERVED_FACTS.get(engines);
  if (facts === undefined) {
    facts = Object.freeze({ engines: Object.freeze([...engines.values()]) });
    SERVED_FACTS.set(engines, facts);
  }
  return editorLanguageOfTabType(facts, engine.client.editor.tabType);
}
