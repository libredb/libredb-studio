/**
 * One Monaco registration for every tokenizer an engine states as data (the manifest's `editor.language.tokenizerData`).
 *
 * Not a Monarch grammar: the tokens provider runs the SDK's tokenizer entry (`@libredb/provider-sdk/tokenizer`), one
 * physical line at a time with its line state, so a pattern the data states never reaches a JavaScript regular
 * expression and a line costs at most its step budget. A token name is drawn as the theme's token of that name, and
 * `plain` as the editor's foreground. The tokenizer arrives compiled through its editor language row
 * (`src/lib/db/editor-language/`), and nothing here names a language.
 *
 * Registration is idempotent by id: where Monaco already holds the id the call returns, so a second editor mount adds
 * no second provider. Admission refuses a tokenizer under an id the installed editor registers itself
 * (`HeldNames.editorOwnLanguages`), but for one stated with a completion table beside a language Studio holds, which is
 * read for completion only and never registered here (`declaredEngineCompletions` in src/lib/db/editor-language), so
 * the return is reached only by a second mount, or where an embedding page registered the id itself before Studio's
 * editor mounted, whose own language then draws the tabs.
 */
import type * as Monaco from "monaco-editor";
import {
  type CompiledTokenizer,
  type ComposedEditorTokenizer,
  INITIAL_TOKENIZER_STATE,
  type TokenizerLineState,
  tokenizeEditorLine,
  tokenizerStatesEqual,
} from "@libredb/provider-sdk/tokenizer";

/** The tokens provider's state: the tokenizer's own line state, compared with `tokenizerStatesEqual`. */
class TokenizerTokensState implements Monaco.languages.IState {
  constructor(readonly line: TokenizerLineState) {}

  /** The line state is frozen and never written to, so the state is its own copy. */
  clone(): TokenizerTokensState {
    return this;
  }

  equals(other: Monaco.languages.IState): boolean {
    return other instanceof TokenizerTokensState && tokenizerStatesEqual(this.line, other.line);
  }
}

/**
 * Register the language `monacoId` on a Monaco instance: its id, a tokens provider running `tokenizer`, the
 * compilation of `data`, and a language configuration of `data`'s comment marker, where it states one, and closing
 * pairs. `data` is the tokenizer composed (`composeTokenizerData`), so a marker or pairs it leaves out read as none.
 * Idempotent: a no-op once the id is registered.
 */
export function registerTokenizerLanguage(
  monaco: typeof Monaco,
  monacoId: string,
  tokenizer: CompiledTokenizer,
  data: ComposedEditorTokenizer,
): void {
  if (monaco.languages.getLanguages().some((registered) => registered.id === monacoId)) return;

  monaco.languages.register({ id: monacoId });

  const initial = new TokenizerTokensState(INITIAL_TOKENIZER_STATE);
  monaco.languages.setTokensProvider(monacoId, {
    getInitialState: () => initial,
    // Monaco hands back the state this provider returned for the line before.
    tokenize: (line, state) => {
      const reading = tokenizeEditorLine(tokenizer, line, (state as TokenizerTokensState).line);
      return {
        tokens: reading.tokens.map((token) => ({
          startIndex: token.start,
          scopes: token.token === "plain" ? "" : token.token,
        })),
        endState: new TokenizerTokensState(reading.state),
      };
    },
  });

  monaco.languages.setLanguageConfiguration(monacoId, {
    ...(data.lineComment === null ? {} : { comments: { lineComment: data.lineComment } }),
    autoClosingPairs: data.autoClosingPairs.map(({ open, close }) => ({ open, close })),
  });
}
