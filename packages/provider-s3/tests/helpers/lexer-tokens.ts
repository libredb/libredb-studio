/**
 * How the editor drew the S3 command line before its tokenizer was stated as data, code unit by code unit: the
 * package's lexer read line by line (`tokenizeS3Line`), each role named by the token type Studio's legacy tokens
 * provider drew it in (`TOKEN_TYPES` of Studio's s3 editor-syntax.ts at the branch's base, copied below), and the SDK's
 * tokenizer over a declared grammar the same way, so the two can be compared without an editor.
 *
 * The legacy provider drew whitespace with no token type (an empty scope), which the editor draws in its foreground,
 * so it is named `plain` here, the declared tokenizer's foreground. Each text is read line by line from the initial
 * state, each line from the state the one before it left, its lines ending at CRLF, CR or LF as the editor's model ends
 * them.
 */
import type { EditorTokenizer } from "@libredb/provider-sdk/manifest";
import {
  compileTokenizer,
  INITIAL_TOKENIZER_STATE,
  type TokenizerLineState,
  tokenizeEditorLine,
} from "@libredb/provider-sdk/tokenizer";
import { INITIAL_S3_LEX_STATE, type S3TokenRole, tokenizeS3Line } from "../../src/console/lexer";

/** Every line break the editor's model splits at. */
const LINE_BREAK = /\r\n|\r|\n/;

/**
 * Each role as the token type the legacy tokens provider drew it in: the stripped prompt and `aws` as a comment, the
 * service and the operation as keywords, an option word as a function, a path and a quoted part as strings, any other
 * word as an identifier, whitespace in the foreground and text the shell reader refuses invalid.
 */
const LEGACY_TOKEN_TYPES: Readonly<Record<S3TokenRole, string>> = {
  lead: "comment",
  service: "keyword",
  operation: "keyword",
  flag: "function",
  path: "string",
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

/** The token of each code unit of each line of `text`, as the legacy tokens provider drew it through the lexer. */
export function lexerLineTokens(text: string): string[][] {
  let state = INITIAL_S3_LEX_STATE;
  return text.split(LINE_BREAK).map((line) => {
    const read = tokenizeS3Line(line, state);
    state = read.state;
    return expanded(
      read.tokens.map((token) => ({ start: token.start, name: LEGACY_TOKEN_TYPES[token.role] })),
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
