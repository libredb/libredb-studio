/**
 * The markers a model points at a result with, `[r3]`, taken out of the text a person is shown (#3889): of a whole
 * answer on the server, and of one that is still being written in the panel. It imports nothing, so both can.
 */

/** A fence line, read as `plan-draft.ts` and `rich-text.tsx` read it: an info string holds no backtick. */
const FENCE_LINE = /^\s*```([^`]*)$/;

/**
 * `[r3]`, or several names in one pair of brackets. In lower case only, as the model is told it, and not before `(`,
 * where it is the text of a link.
 */
const NAMES = String.raw`\[r[1-9]\d*(?:\s*,\s*r[1-9]\d*)*\](?!\()`;

/** Several of them in a row. No spaces can be read in two ways here or below, or a long run of them takes seconds. */
const MARKERS = String.raw`${NAMES}(?:[ \t]*(?:,[ \t]*)?${NAMES})*`;

/** The same between stars that open there, which would be left with nothing in them. */
const STARRED = String.raw`(?<![^\s(])(\*{1,3})${MARKERS}\1`;

/**
 * What is taken out of a sentence: the markers with the space before them, and the round brackets or stars that hold
 * nothing else. Straight after a letter or a digit it is a subscript, `arr[r3]`, and stays.
 */
const MARKER = new RegExp(
  String.raw`(?<![ \t])[ \t]*(?:\((?:${STARRED}|${MARKERS})\)|${STARRED.replace(String.raw`\1`, String.raw`\2`)}|(?<![\p{L}\p{N}_])${MARKERS})`,
  "gu",
);

/** What a marker begins with at the end of a text that goes on: its bracket, or one around it that is not closed yet. */
const HALF = new RegExp(
  String.raw`(?<![ \t])[ \t]*(?<![\p{L}\p{N}_])(?:(?:\(\*{0,3}|(?<![^\s(])\*{1,3})?(?:${MARKERS}[ \t]*(?:,[ \t]*)?)?\[(?:r[\dr, \t]*)?|(?:\(\*{0,3}|(?<![^\s(])\*{1,3})${MARKERS}\**)$`,
  "u",
);

/** An inline code span, whose text is a query's and not the sentence's. */
const CODE_SPAN = /(`[^`]*`)/;
/** The same in a text that goes on, where the last one may not be closed yet. */
const OPEN_CODE_SPAN = /(`[^`]*(?:`|$))/;

interface Fence {
  readonly tag: string | undefined;
  readonly lines: string[];
  closed: boolean;
}

/** The text's lines outside every fence through `prose`, and its fences in order. */
export function readLines(
  text: string,
  prose: (line: string, isLast: boolean) => string,
): { readonly text: string; readonly fences: Fence[] } {
  const fences: Fence[] = [];
  let open: Fence | null = null;
  const lines = text.split("\n").map((line, index, all) => {
    const marker = FENCE_LINE.exec(line);
    if (open !== null) {
      if (marker === null) open.lines.push(line);
      else {
        open.closed = true;
        open = null;
      }
      return line;
    }
    if (marker === null) return prose(line, index === all.length - 1);
    const tag = marker[1].trim().toLowerCase();
    open = { tag: tag === "" ? undefined : tag, lines: [], closed: false };
    fences.push(open);
    return line;
  });
  return { text: lines.join("\n"), fences };
}

/** `line` without its markers, which `taken` is told of. A marker that opened it leaves the space that followed it. */
function withoutMarkers(line: string, codeSpan: RegExp, taken: (marker: string) => void): string {
  const read = line
    .split(codeSpan)
    .map((part, index) =>
      index % 2 === 1
        ? part
        : part.replace(MARKER, (marker: string) => {
            taken(marker);
            return "";
          }),
    )
    .join("");
  return read !== line && /^\S/.test(line) ? read.trimStart() : read;
}

/**
 * The text a person is shown, and the results it names in the order it names them. A marker inside a fenced block or
 * an inline code span is a part of a query and stays.
 */
export function readAnswerText(text: string): { readonly text: string; readonly named: readonly string[] } {
  const named: string[] = [];
  const read = readLines(text, (line) =>
    withoutMarkers(line, CODE_SPAN, (marker) => named.push(...(marker.match(/r\d+/g) ?? []))),
  );
  return { text: read.text.trim(), named };
}

/** The same of a text that is still being written, whose last marker may be there in part. */
export const readTextSoFar = (text: string): string =>
  readLines(text, (line, isLast) => {
    const inCode = (line.match(/`/g)?.length ?? 0) % 2 === 1;
    return withoutMarkers(isLast && !inCode ? line.replace(HALF, "") : line, OPEN_CODE_SPAN, () => {});
  }).text;
