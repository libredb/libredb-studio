/**
 * How the editor drew Cypher before its tokenizer was stated as data, code unit by code unit: the package's lexer read
 * line by line (`tokenizeCypherLine`), each token named by the token type Studio's legacy tokens provider drew it in
 * (`tokenType` of Studio's src/lib/db/providers/graph/neo4j/editor-syntax.ts at 99045ca7a, moved below), and the SDK's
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
import { CYPHER_INITIAL_STATE, CYPHER_KEYWORDS, type CypherToken, tokenizeCypherLine } from "../../src/lexer";

/** Every line break the editor's model splits at. */
const LINE_BREAK = /\r\n|\r|\n/;

/** Punctuation that separates rather than operates, drawn as a delimiter; every other mark is an operator. */
const DELIMITERS: ReadonlySet<string> = new Set(["(", ")", "[", "]", "{", "}", ",", ".", ":", ";"]);

/** Each lexer token as the token type the legacy tokens provider drew it in, whitespace in the foreground. */
function tokenType(token: CypherToken): string {
  switch (token.kind) {
    case "word":
      // A word's value is uppercased by the lexer, so `match` is the keyword `MATCH`.
      return CYPHER_KEYWORDS.has(token.value) ? "keyword" : "identifier";
    case "backtick":
      return "identifier.quoted";
    case "parameter":
      return "variable";
    case "punct":
      return DELIMITERS.has(token.text) ? "delimiter" : "operator";
    case "whitespace":
      return "plain";
    default:
      // string, number and comment are drawn in the token type of their own name.
      return token.kind;
  }
}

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
  let state = CYPHER_INITIAL_STATE;
  return text.split(LINE_BREAK).map((line) => {
    const read = tokenizeCypherLine(line, state);
    state = read.state;
    return expanded(
      read.tokens.map((token) => ({ start: token.start, name: tokenType(token) })),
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
