/** A part of a text by line and column, as the editor counts them, and as offsets. No editor is in it. */

/** Lines and columns count from 1, and `endColumn` is the one after the last character, as Monaco has it. */
export interface TextRange {
  readonly startLine: number;
  readonly startColumn: number;
  readonly endLine: number;
  readonly endColumn: number;
}

/** What Monaco ends a line at. */
const LINE_BREAK = /\r\n|\r|\n/;

function placeOf(text: string, offset: number): { readonly line: number; readonly column: number } {
  const lines = text.slice(0, offset).split(LINE_BREAK);
  return { line: lines.length, column: lines[lines.length - 1].length + 1 };
}

/** The part from the offset `start` up to the offset `end`. */
export function rangeBetween(text: string, start: number, end: number): TextRange {
  const from = placeOf(text, start);
  const to = placeOf(text, end);
  return { startLine: from.line, startColumn: from.column, endLine: to.line, endColumn: to.column };
}

export const wholeRange = (text: string): TextRange => rangeBetween(text, 0, text.length);

export const isSameRange = (one: TextRange, other: TextRange): boolean =>
  one.startLine === other.startLine &&
  one.startColumn === other.startColumn &&
  one.endLine === other.endLine &&
  one.endColumn === other.endColumn;

/** The offsets of a part, or null where the text has no such place. */
export function offsetsOf(
  text: string,
  { startLine, startColumn, endLine, endColumn }: TextRange,
): { readonly start: number; readonly end: number } | null {
  // The lines at the even places, and between them the break that ended each.
  const pieces = text.split(/(\r\n|\r|\n)/);
  const offsetOf = (line: number, column: number): number | null => {
    const at = (line - 1) * 2;
    if (at >= pieces.length || column > pieces[at].length + 1) return null;
    return pieces.slice(0, at).join("").length + column - 1;
  };
  const start = offsetOf(startLine, startColumn);
  const end = offsetOf(endLine, endColumn);
  return start === null || end === null ? null : { start, end };
}
