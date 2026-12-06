/**
 * How the editor draws a text through the package's lexer, code unit by code unit: each role `tokenizeOxiaLine` names
 * as the token Studio's editor drew it in before the grammar was stated as data (the legacy language's role map at
 * 806261bb6: a lead word and a comment drawn as a comment, the verb a keyword, a flag a function, a word an
 * identifier, blanks plain), and the SDK's tokenizer over a grammar the same way, so the two can be compared without
 * an editor.
 *
 * Each text is read line by line from the initial state, each line from the state the one before it left, its lines
 * ending at CRLF, CR or LF as the editor's model ends them.
 */
import type { EditorTokenizer } from "@libredb/provider-sdk/manifest";
import {
  compileTokenizer,
  INITIAL_TOKENIZER_STATE,
  type TokenizerLineState,
  tokenizeEditorLine,
} from "@libredb/provider-sdk/tokenizer";
import { INITIAL_OXIA_LEX_STATE, type OxiaTokenRole, tokenizeOxiaLine } from "../../src/cli/lexer";

/** Every line break the editor's model splits at. */
const LINE_BREAK = /\r\n|\r|\n/;

/** Each role as the token the legacy language drew it as; a blank is plain. */
const ROLE_TOKENS: Readonly<Record<OxiaTokenRole, string>> = {
  lead: "comment",
  verb: "keyword",
  flag: "function",
  word: "identifier",
  string: "string",
  comment: "comment",
  whitespace: "plain",
  invalid: "invalid",
};

/** Token starts expanded to one name per code unit of a line `length` long. */
function expanded(starts: readonly { readonly start: number; readonly name: string }[], length: number): string[] {
  const names: string[] = [];
  starts.forEach((token, index) => {
    const end = starts[index + 1]?.start ?? length;
    for (let offset = token.start; offset < end; offset++) names.push(token.name);
  });
  return names;
}

/** The token of each code unit of each line of `text`, as the package's lexer draws it. */
export function lexerLineTokens(text: string): string[][] {
  let state = INITIAL_OXIA_LEX_STATE;
  return text.split(LINE_BREAK).map((line) => {
    const read = tokenizeOxiaLine(line, state);
    state = read.state;
    return expanded(
      read.tokens.map((token) => ({ start: token.start, name: ROLE_TOKENS[token.role] })),
      line.length,
    );
  });
}

/** The token of each code unit of each line of `text`, as the SDK's tokenizer draws it over `grammar`. */
export function grammarLineTokens(grammar: EditorTokenizer, text: string): string[][] {
  const compiled = compileTokenizer(grammar);
  let state: TokenizerLineState = INITIAL_TOKENIZER_STATE;
  return text.split(LINE_BREAK).map((line) => {
    const read = tokenizeEditorLine(compiled, line, state);
    state = read.state;
    return expanded(
      read.tokens.map((token) => ({ start: token.start, name: token.token })),
      line.length,
    );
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
