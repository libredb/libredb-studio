/**
 * The editor languages Studio holds, with the facts each is drawn with: every language a bundled declaration states
 * (`BUNDLED_EDITOR_LANGUAGES`, generated from the committed declarations), and the languages Studio holds of its own,
 * whatever engine speaks them. Server-safe and browser-safe: it imports the generated facts and a type only.
 *
 * Read by the browser's editor registry (`EDITOR_LANGUAGES`, src/lib/db/editor-language/index.ts), by the names
 * admission holds a package's Monaco language to (`STUDIO_HELD_NAMES`, src/lib/db/studio-held-names.ts), and by the
 * server catalog's `editor-language` set rule (./server-catalog-compose.ts), which refuses a package stating a held
 * language with other facts. It lives outside src/lib/db/editor-language/, which registers the editor's console
 * languages, so a module reading the held facts, the confirmation gate's among them, reaches no console code.
 */
import type { EditorLanguageEntry } from "@/lib/db/engine-catalog/projection";
import { BUNDLED_EDITOR_LANGUAGES } from "@/lib/db/engine-catalog/query-editor.generated";

/**
 * The editor languages Studio holds of its own: Monaco's built-in `json`, the language of every JSON request, which no
 * one engine owns (its code is src/lib/db/editor-language/json.ts). Its facts are the ones every declaration speaking
 * it states, so Studio holds it whether or not a bundled declaration speaks it, and a provider package's engine
 * stating it is admitted.
 */
const STUDIO_EDITOR_LANGUAGES = Object.freeze({
  json: Object.freeze({ accent: "border-hue-cyan/40", console: false }),
} satisfies Readonly<Record<string, EditorLanguageEntry>>);

/**
 * `bundled` and `own` as one frozen table, `bundled`'s keys first.
 *
 * @throws {Error} Naming the language, where a bundled declaration states one of Studio's own languages with other
 * facts: two answers for one language would draw its tabs one way and admit packages another.
 */
export function composeHeldEditorLanguages<Bundled extends string, Own extends string>(
  bundled: Readonly<Record<Bundled, EditorLanguageEntry>>,
  own: Readonly<Record<Own, EditorLanguageEntry>>,
): Readonly<Record<Bundled | Own, EditorLanguageEntry>> {
  for (const [key, facts] of Object.entries<EditorLanguageEntry>(own)) {
    if (Object.hasOwn(bundled, key) && JSON.stringify(bundled[key as Bundled]) !== JSON.stringify(facts)) {
      throw new Error(
        `The editor language ${JSON.stringify(key)} is Studio's own, and a bundled declaration states it with other facts.`,
      );
    }
  }
  return Object.freeze({ ...bundled, ...own });
}

/** Every editor language Studio holds, by Monaco id: the bundled declarations' and Studio's own. */
export const HELD_EDITOR_LANGUAGES = composeHeldEditorLanguages(BUNDLED_EDITOR_LANGUAGES, STUDIO_EDITOR_LANGUAGES);
