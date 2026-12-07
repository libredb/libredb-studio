import type { EditorLanguageCode } from "./types";

/**
 * JSON formatting, for every JSON request alike (a streaming engine's, a message broker's, the industrial engines', a
 * document store's command). A read request is read from `JSON.parse`'s value alone, so its formatted text reads as the
 * typed one (#1088). Text that is not JSON throws, and the editor leaves it as written.
 */
const formatJson = (text: string): string => JSON.stringify(JSON.parse(text), null, 2);

/**
 * Monaco's built-in `json`: the language of every JSON request. No one engine owns it, so its formatter is declared
 * here, in the shared layer, and its accent is the one the declarations state in `editor.language.accent`. It holds no
 * completion source of Studio's.
 */
export const JSON_EDITOR_LANGUAGE = Object.freeze<EditorLanguageCode>({
  monacoId: "json",
  format: formatJson,
});
