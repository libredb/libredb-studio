/**
 * The editor language the server reads for a connection it holds the capabilities of and no tab: the analysis route
 * (POST /api/db/statement/analyze) and the VS Code extension's child, which open no editor of their own and decide Run
 * as the web editor's tab decides it.
 *
 * Server-only, by its read of the installed catalog (@/lib/db/server-catalog); no browser module imports it.
 */
import { type EditorFactsCatalog, editorLanguageOfTabType } from "@/lib/catalog/editor-facts";
import type { EditorLanguage } from "@/lib/db/editor-language";
import { type EngineRecord, servedEngines } from "@/lib/db/server-catalog";
import type { ProviderCapabilities } from "@/lib/db/types";
import { resolveTabType } from "@/lib/editor/tab-language";

/** Each served catalog's editor facts: its records in catalog order, keyed by the Map of records they were read from. */
const SERVED_FACTS = new WeakMap<ReadonlyMap<string, EngineRecord>, EditorFactsCatalog>();

/**
 * The editor language a connection of `capabilities` is written in: the tab type the capabilities ladder resolves
 * (`resolveTabType`), rendered in the Monaco id the served engines' records state for that tab type, read by the
 * browser's own reader (`editorLanguageOfTabType` in ./editor-facts) over the installed catalog's records. So a provider
 * package's tab type answers its package's Monaco id whether or not Studio's bundled tab type table holds a row for it,
 * and a tab type no served engine states answers `sql`, as the web editor's tab answers both.
 *
 * The records are read as `servedEngines()` answers them, the installed catalog's or, with nothing installed, the
 * legacy records, and their facts are kept once per catalog, keyed by its Map of records as `servedClientCatalog` keys
 * its composition, so the index is built once per installed catalog.
 *
 * @throws {Error} `editorLanguageOfTabType`'s host defect, for a catalog in which two records state two Monaco ids for
 * one tab type, which the server's composition refuses.
 */
export function servedEditorLanguageOf(
  capabilities: Pick<ProviderCapabilities, "queryDialect" | "queryLanguage">,
): EditorLanguage {
  const engines = servedEngines();
  let facts = SERVED_FACTS.get(engines);
  if (facts === undefined) {
    facts = Object.freeze({ engines: Object.freeze([...engines.values()]) });
    SERVED_FACTS.set(engines, facts);
  }
  return editorLanguageOfTabType(facts, resolveTabType(capabilities));
}
