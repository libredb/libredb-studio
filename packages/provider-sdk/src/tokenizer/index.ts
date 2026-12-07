/**
 * `@libredb/provider-sdk/tokenizer`: the tokenizer an engine states as data for its editor language (the manifest's
 * `editor.language.tokenizerData`), in a bounded subset of Monaco's Monarch form, and the one interpreter that reads it.
 *
 * - `tokenizerRefusals(data)`: every rule a declared tokenizer breaks, each with a JSON Pointer into it; the manifest
 *   validator refuses a manifest by the same rules, so the two cannot disagree.
 * - `compileTokenizer(data)`: the tokenizer compiled, or a `TokenizerDataError` naming every refusal.
 * - `composeTokenizerData(data)`: the tokenizer with each member it may leave out read at its absent reading, the one
 *   form every reader reads; the refusals and the compiler compose the tokenizer they are handed themselves.
 * - `tokenizeEditorLine(tokenizer, line, state)`: one line's tokens and the state the next line starts in, from
 *   `INITIAL_TOKENIZER_STATE` for a text's first line, compared with `tokenizerStatesEqual`, within a step budget of
 *   `TOKENIZER_STEPS_PER_CHARACTER` per character.
 * - `traceEditorLine(tokenizer, line, state)`: the same line read match by match, each match with the states before
 *   and after it, which the completion entry (`@libredb/provider-sdk/completion`) reads the cursor's position from;
 *   both run one loop, so merging the trace's matches gives the line's tokens.
 *
 * A pattern never reaches `RegExp`: the entry parses it into the subset pattern.ts states and runs it on a matcher that
 * never backtracks (matcher.ts), and a line's budget bounds the attempts together, so nothing a manifest states can run
 * code or hold the caller longer than a bound linear in the line. The line tokenizer's semantics, Monarch's loop and
 * the stack of two states, are written in tokenize.ts. The same code runs in Studio's browser and in a package's own
 * tests, so a package author tokenizes a corpus exactly as the editor will.
 *
 * It imports nothing but its own files, the manifest's generated types and the leaf table of absent readings, so it
 * loads in a browser as on a server.
 */
export type { TokenizerPatternReason } from "./pattern";
export {
  type CompiledTokenizer,
  type ComposedEditorTokenizer,
  compileTokenizer,
  composeTokenizerData,
  INITIAL_TOKENIZER_STATE,
  TOKENIZER_STEPS_PER_CHARACTER,
  type TokenizedLine,
  TokenizerDataError,
  type TokenizerLineState,
  type TokenizerMatch,
  type TokenizerRefusal,
  type TokenizerRefusalRule,
  type TokenizerToken,
  type TracedLine,
  tokenizeEditorLine,
  tokenizerRefusals,
  tokenizerStatesEqual,
  traceEditorLine,
} from "./tokenize";
