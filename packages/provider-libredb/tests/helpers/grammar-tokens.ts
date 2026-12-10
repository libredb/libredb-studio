/**
 * How the editor draws a text through a tokenizer stated as data: the SDK's tokenizer over the grammar, each line read
 * from the state the one before it left, its lines ending at CRLF, CR or LF as the editor's model ends them, and each
 * line's tokens written as runs, `[offset, token]` where the token changes, the form of the legacy golden
 * (tests/fixtures/editor-grammar.json). A copy of the Redis package's helper of the same name.
 */
import type { EditorTokenizer } from "@libredb/provider-sdk/manifest";
import {
  compileTokenizer,
  INITIAL_TOKENIZER_STATE,
  type TokenizerLineState,
  tokenizeEditorLine,
} from "@libredb/provider-sdk/tokenizer";

/** Every line break the editor's model splits at. */
const LINE_BREAK = /\r\n|\r|\n/;

/** One line's tokens: the offset in UTF-16 code units where each run starts, and the token the run is drawn as. */
export type LineRuns = readonly (readonly [number, string])[];

/** The runs of a line whose tokens start at `starts`, adjacent tokens of one name read as one run. */
function runs(starts: readonly { readonly start: number; readonly token: string }[], length: number): LineRuns {
  const line: [number, string][] = [];
  starts.forEach((token, index) => {
    const end = starts[index + 1]?.start ?? length;
    if (end <= token.start) return;
    if (line.at(-1)?.[1] !== token.token) line.push([token.start, token.token]);
  });
  return line;
}

/** The runs of each line of `text`, as the SDK's tokenizer draws them over `grammar`. */
export function grammarLineRuns(grammar: EditorTokenizer, text: string): LineRuns[] {
  const compiled = compileTokenizer(grammar);
  let state: TokenizerLineState = INITIAL_TOKENIZER_STATE;
  return text.split(LINE_BREAK).map((line) => {
    const read = tokenizeEditorLine(compiled, line, state);
    state = read.state;
    return runs(read.tokens, line.length);
  });
}

/** The lines of `texts` whose step budget the SDK's tokenizer runs out of, each text read from its first line on. */
export function exhaustedLines(grammar: EditorTokenizer, texts: readonly string[]): string[] {
  const compiled = compileTokenizer(grammar);
  return texts.flatMap((text) => {
    let state: TokenizerLineState = INITIAL_TOKENIZER_STATE;
    return text.split(LINE_BREAK).flatMap((line) => {
      const read = tokenizeEditorLine(compiled, line, state);
      state = read.state;
      return read.exhausted ? [line] : [];
    });
  });
}
