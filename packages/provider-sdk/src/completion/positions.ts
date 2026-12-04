/**
 * Where the cursor stands in a statement language, read through the language's own tokenizer, as the completion
 * entry's docblock states: the text before the cursor traced line by line, the text being typed found by walking back
 * over the last line's matches, and the first position whose states hold the state that text starts in.
 */
import {
  type CompiledTokenizer,
  INITIAL_TOKENIZER_STATE,
  type TokenizerLineState,
  type TokenizerMatch,
  tokenizeEditorLine,
  traceEditorLine,
} from "../tokenizer/tokenize";
import type { CompiledPosition } from "./compile";

/** The position that matches, and where the text being typed starts in the text before the cursor. */
export interface PositionReading {
  readonly position: CompiledPosition;
  readonly start: number;
}

/** Whether a match is part of the text a position reads as typed. */
const isTyped = (position: CompiledPosition, match: TokenizerMatch, line: string): boolean =>
  position.tokens.has(match.token) || position.texts.has(line.slice(match.start, match.end));

/**
 * The first position that matches at the end of `before`, the text before the cursor, with the offset its typed text
 * starts at; null where none matches, or where the matching one's typed text would hold a line break.
 */
export function readPosition(
  tokenizer: CompiledTokenizer,
  positions: readonly CompiledPosition[],
  before: string,
): PositionReading | null {
  const lines = before.split(/\r\n|\r|\n/);
  const last = lines.pop() as string;
  let state: TokenizerLineState = INITIAL_TOKENIZER_STATE;
  for (const line of lines) state = tokenizeEditorLine(tokenizer, line, state).state;
  const lineStart = before.length - last.length;
  const { matches } = traceEditorLine(tokenizer, last, state);
  // The state at the cursor: after the last match, before any line end, since the line goes on past the cursor.
  const cursor = matches.at(-1)?.after ?? state;

  for (const position of positions) {
    let from = matches.length;
    if (cursor.nested !== null) {
      if (!position.open.has(cursor.nested)) continue;
      const pushed = matches.findLastIndex((match) => match.before.nested === null && match.after.nested !== null);
      // The nested state was entered on an earlier line, so the text being typed would hold a line break.
      if (pushed < 0) return null;
      from = pushed;
      if (position.run) while (from > 0 && isTyped(position, matches[from - 1] as TokenizerMatch, last)) from -= 1;
    } else if (position.run) {
      while (from > 0 && isTyped(position, matches[from - 1] as TokenizerMatch, last)) from -= 1;
    } else if (from > 0 && isTyped(position, matches[from - 1] as TokenizerMatch, last)) {
      from -= 1;
    }
    const first = matches[from];
    const startState = first === undefined ? cursor : first.before;
    if (startState.nested === null && position.states.has(startState.main)) {
      return { position, start: lineStart + (first === undefined ? last.length : first.start) };
    }
  }
  return null;
}
