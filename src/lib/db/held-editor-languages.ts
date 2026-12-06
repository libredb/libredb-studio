/**
 * The editor languages Studio holds of its own, with the facts each is drawn with, whatever engine speaks them, and the
 * tab type Studio holds of its own. Server-safe and browser-safe: it imports a type only.
 *
 * Read by the browser's editor registry (`EDITOR_LANGUAGES`, src/lib/db/editor-language/index.ts), by the names
 * admission holds a package's Monaco language to (`STUDIO_HELD_NAMES`, src/lib/db/studio-held-names.ts), and by the
 * server catalog's `tab-type` and `editor-language` set rules (./server-catalog-compose.ts), which refuse a package
 * stating a held tab type or language with other facts. It lives outside src/lib/db/editor-language/, which registers
 * the editor's console languages, so a module reading the held facts, the confirmation gate's among them, reaches no
 * console code.
 */
import type { EditorLanguageEntry } from "@/lib/db/engine-catalog/projection";

/**
 * Every editor language Studio holds, by Monaco id: Monaco's built-in `json`, the language of every JSON request, which
 * no one engine owns (its code is src/lib/db/editor-language/json.ts), and `sql`, the language a tab of a type no
 * served engine states renders in (`editorLanguageOfTabType` in src/lib/catalog/editor-facts.ts), whose code is
 * src/lib/db/editor-language/sql.ts. Their facts are the ones every engine speaking them states, so a provider
 * package's engine stating one is admitted.
 */
export const HELD_EDITOR_LANGUAGES = Object.freeze({
  sql: Object.freeze({ accent: "border-hue-blue/40", console: false }),
  json: Object.freeze({ accent: "border-hue-cyan/40", console: false }),
} satisfies Readonly<Record<string, EditorLanguageEntry>>);

/**
 * Every tab type's editor Studio holds, by tab type: Studio's own `sql` tab, which renders in Studio's own `sql`
 * language and is the tab type no connection opens (`tabTypeOf` in src/lib/catalog/editor-facts.ts), so the server
 * catalog's `tab-type` set rule (./server-catalog-compose.ts) refuses a package stating it in another editor rather
 * than every package stating it.
 */
export const HELD_DIALECT_EDITORS: Readonly<Record<string, Readonly<{ monacoId: string }>>> = Object.freeze({
  sql: Object.freeze({ monacoId: "sql" }),
});
