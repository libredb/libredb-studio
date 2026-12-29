import type { EditorLanguage } from "@/lib/db/editor-language";

/**
 * The Monaco language ids a query tab renders in, `QueryEditor`'s `language` prop: the editor language registry's keys.
 * A served engine's tab renders in the Monaco id its catalog entry states for its tab type, read in the browser by
 * `editorLanguageOfTabType` (src/lib/catalog/editor-facts.ts) and on the server by `servedEditorLanguageOf`
 * (src/lib/catalog/served-editor-language.ts).
 */
export type { EditorLanguage };
