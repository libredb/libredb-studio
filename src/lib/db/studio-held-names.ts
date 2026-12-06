/**
 * The names Studio holds: the tables a declared explain format, query language, Monaco language and formatter language
 * are held to (docs/providers/CONTRACT.md, M-48, S-4 and S-23), each read engine-neutrally from the table of Studio's
 * that gives the name its meaning:
 *
 * - Monaco languages, the keys of `HELD_EDITOR_LANGUAGES`, the server-safe table of the editor languages the bundled
 *   declarations state and Studio holds of its own (src/lib/db/held-editor-languages.ts); the
 *   browser's `EDITOR_LANGUAGES` refuses at load every one it holds neither code nor console data for, and a package's
 *   Monaco id stated with its console or tokenizer as data is held by that data instead (`unheldNamePointers`), but
 *   for a tokenizer stated with a completion table beside one of these languages, which is read for completion only;
 * - the installed editor's own Monaco languages, `MONACO_OWN_LANGUAGES`, generated from the installed monaco-editor
 *   (`bun run editor:languages`), which a language stated as data may not take, since Monaco's own would draw it;
 * - formatter languages, sql-formatter's own `supportedDialects`, the languages the editor's Format can format, in
 *   code-unit order, so a package engine may state any of them, one no bundled engine states included;
 * - explain formats, `EXPLAIN_FORMATS`, the formats Studio holds an explain strategy for;
 * - query languages, the keys of `QUERY_LANGUAGE_TAB_TYPES`, the languages Studio holds a tab type for.
 *
 * A query dialect is not among them: an engine names its own, with its row as its data (M-50), and the catalog's set
 * rules keep a package's dialect and tab type from shadowing a bundled one (`catalogConflicts` in
 * src/lib/db/server-catalog-compose.ts, C-106). The declaration generator holds a legacy declaration's dialect to its
 * committed row itself (scripts/generate-engine-declarations.ts).
 *
 * Boot hands these to admission (src/lib/provider-host/boot.ts), which refuses a package engine stating a name none
 * holds, and the declaration generator holds every legacy declaration to them (scripts/generate-engine-declarations.ts).
 * The check itself is `unheldNamePointers` (src/lib/provider-host/held-names.ts).
 */
import { QUERY_LANGUAGE_TAB_TYPES } from "@/lib/db/engine-catalog/projection";
import { HELD_EDITOR_LANGUAGES } from "@/lib/db/held-editor-languages";
import { byCodeUnit } from "@/lib/db/sql-grammar";
import { MONACO_OWN_LANGUAGES } from "@/lib/editor/monaco-languages.generated";
import { EXPLAIN_FORMATS } from "@/lib/explain";
import type { HeldNames } from "@/lib/provider-host/held-names";
import { supportedDialects } from "sql-formatter";

/** Studio's held names, each a frozen array. */
export const STUDIO_HELD_NAMES: HeldNames = Object.freeze({
  explainFormats: EXPLAIN_FORMATS,
  queryLanguages: Object.freeze(Object.keys(QUERY_LANGUAGE_TAB_TYPES)),
  monacoLanguages: Object.freeze(Object.keys(HELD_EDITOR_LANGUAGES)),
  editorOwnLanguages: MONACO_OWN_LANGUAGES,
  formatterLanguages: Object.freeze([...supportedDialects].sort(byCodeUnit)),
});
