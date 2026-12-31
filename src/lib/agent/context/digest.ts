/**
 * How a stored result is written for the model (#3886).
 *
 * A result is stored whole or refused. The model sees a stated part of a whole stored result, and is told how much it
 * does not see. The rows of a data read are lines with tabs between the cells, under facts that are computed over every
 * stored row, so that a lowest value is never the last one the model happened to see. A model still took the last row
 * it was shown for the last one of the result, so a read that is shown in part ends with its real last row. Every other
 * result, a plan or a reading, keeps its JSON, because a plan is often one row with one long cell.
 *
 * Plain functions with no input or output. Everything a database wrote is returned as `body`, which the caller fences,
 * and everything else is `head`, which is the server's own voice. Both together with the fence stay inside the share.
 */
import { neutraliseUntrustedMarkers } from "@/lib/ai/untrusted-content";
import { asBytes, binaryText } from "@/lib/export/binary";
import { cellOf } from "@/lib/export/csv";
import { isNonFiniteWord, nonFiniteWord } from "@/lib/non-finite";
import { budgetTokens, tokenWeight, weightWithin } from "./estimate";

/** Longer cells are cut, with the number of characters that were left out. */
const CELL_MAX_CHARACTERS = 200;
/** A name is repeated in the facts, in the header line and in the list of columns left out. */
const COLUMN_NAME_MAX_CHARACTERS = 100;
/** The start of a binary value names its format. */
const BINARY_HEAD_BYTES = 16;
/** The facts and the names of columns left out take at most this part of the room each, so rows always follow them. */
const SIDE_LIST_DIVISOR = 4;
/** The most one character weighs, and the most tokens the mark of a cut text costs. */
const OUTSIDE_ASCII_WEIGHT = tokenWeight("\u00e9");
const CUT_MARK_TOKENS = 12;
/** What one line end weighs. */
const LINE_END = tokenWeight("\n");

type Row = Readonly<Record<string, unknown>>;

export interface StoredRows {
  readonly rows: readonly Row[];
  /** The columns as the engine named them, in their order. */
  readonly fields: readonly string[];
}

export interface DigestOptions {
  /** What the model calls this result: `r7`. */
  readonly id: string;
  /** The most tokens the text may take, its fence included. */
  readonly share: number;
  /** Puts the server's sentences before the fenced database text. */
  readonly compose: (head: readonly string[], body: string) => string;
  /** Whether the run holds `read_result`. A run is never told to call what it does not have. */
  readonly readsMore: boolean;
  /** One more sentence of the server, for example how to cite the result. */
  readonly note?: string;
  /**
   * The first row to show, counted from 1. Without it, `rows` and `columns` this is the text of the read itself, which
   * shows the last row too where the rows before it do not all fit. A part that was asked for shows that part alone.
   */
  readonly from?: number;
  /** The most rows to show. */
  readonly rows?: number;
  /** The columns to show, each one of the result's own. */
  readonly columns?: readonly string[];
}

export interface Digest {
  readonly text: string;
  /** How many rows the model was shown whole, a last row that stands apart from the first ones counted. */
  readonly rowsShown: number;
}

const count = (value: number): string => value.toLocaleString("en-US");
const counted = (value: number, noun: string): string => `${count(value)} ${noun}${value === 1 ? "" : "s"}`;

/** The first `max` characters, with a mark that says how many follow. A character is never split. */
function cut(text: string, max: number): string {
  // Fewer code units than `max` are never more characters, and most cells end here.
  if (text.length <= max) return text;
  const characters = [...text];
  if (characters.length <= max) return text;
  return `${characters.slice(0, max).join("")}[+${count(characters.length - max)} characters]`;
}

/** Text that cannot end a line, start a cell or close the fence. */
const oneCell = (text: string, max: number): string =>
  neutraliseUntrustedMarkers(cut(text.toWellFormed(), max).replace(/\r\n|[\p{Cc}\p{Zl}\p{Zp}]/gu, " "));

const columnName = (name: string, max = COLUMN_NAME_MAX_CHARACTERS): string => oneCell(name, max);

const binaryHead = (bytes: Uint8Array): string =>
  bytes.length <= BINARY_HEAD_BYTES
    ? `${binaryText(bytes)} (${counted(bytes.length, "byte")})`
    : `${binaryText(bytes.subarray(0, BINARY_HEAD_BYTES))}... (${counted(bytes.length, "byte")})`;

/** The values JSON has no form for, as every surface of this application writes them. */
const jsonValue =
  (binary: (bytes: Uint8Array) => string) =>
  (_key: string, value: unknown): unknown => {
    if (typeof value === "bigint") return value.toString();
    // NaN and the infinities as words: left to `JSON.stringify` they read as SQL NULL.
    if (typeof value === "number") return nonFiniteWord(value) ?? value;
    const bytes = asBytes(value);
    return bytes === undefined ? value : binary(bytes);
  };

/** One value as text, whole. A column the row does not have is empty, and a NULL is said. */
function valueText(value: unknown, binary: (bytes: Uint8Array) => string): string {
  if (value === undefined) return "";
  if (value === null) return "NULL";
  if (typeof value === "string") return value;
  if (typeof value !== "object") return String(value);
  const bytes = asBytes(value);
  if (bytes !== undefined) return binary(bytes);
  // A date's JSON is its ISO text in quotes; an invalid one is `null`, which would read as a NULL.
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? "invalid date" : value.toISOString();
  return JSON.stringify(value, jsonValue(binary));
}

const cellText = (value: unknown, max = CELL_MAX_CHARACTERS): string => oneCell(valueText(value, binaryHead), max);

// ============================================================================
// Facts
// ============================================================================

/** A number as it is written: a leading zero marks a code, such as a postal code, and not a number. */
const NUMBER = /^(-?)(0|[1-9]\d*)(?:\.(\d+))?(?:e([+-]?\d{1,3}))?$/i;

interface Decimal {
  readonly digits: bigint;
  readonly exponent: number;
}

/** The longest text that is read as a number, so that comparing two of them stays cheap. */
const NUMBER_MAX_CHARACTERS = 1_000;

/** A number of any size, exactly: a 64 bit integer or a decimal arrives as text and does not fit a JavaScript number. */
function decimalOf(text: string): Decimal | null {
  const match = text.length > NUMBER_MAX_CHARACTERS ? null : NUMBER.exec(text);
  if (match === null) return null;
  const [, sign, whole, fraction = "", exponent = "0"] = match;
  return { digits: BigInt(`${sign}${whole}${fraction}`), exponent: Number(exponent) - fraction.length };
}

function compareDecimals(left: Decimal, right: Decimal): number {
  const exponent = Math.min(left.exponent, right.exponent);
  const a = left.digits * BigInt(10) ** BigInt(left.exponent - exponent);
  const b = right.digits * BigInt(10) ** BigInt(right.exponent - exponent);
  return a < b ? -1 : a > b ? 1 : 0;
}

const DATE = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}(?::\d{2})?)(?:\.(\d+))?(Z|[+-]\d{2}(?::?\d{2})?)?)?$/;

interface Instant {
  readonly seconds: number;
  /** The digits after the second, which can be finer than a JavaScript date holds. */
  readonly fraction: string;
}

/** A date as the moment it names, and whether it states its offset. Null where the text is no date. */
function instantOf(text: string): { readonly key: Instant; readonly zoned: boolean } | null {
  const match = DATE.exec(text);
  if (match === null) return null;
  const [, day, time = "00:00", fraction = "", offset] = match;
  const zone =
    offset === undefined || offset === "Z" ? "Z" : `${offset.slice(0, 3)}:${offset.slice(3).replace(":", "") || "00"}`;
  const seconds = Date.parse(`${day}T${time}${zone}`);
  return Number.isNaN(seconds) ? null : { key: { seconds, fraction }, zoned: offset !== undefined };
}

const compareInstants = (left: Instant, right: Instant): number =>
  left.seconds - right.seconds || (left.fraction < right.fraction ? -1 : left.fraction > right.fraction ? 1 : 0);

function range<T>(values: readonly { readonly text: string; readonly key: T }[], compare: (a: T, b: T) => number) {
  let [lowest] = values;
  let highest = lowest;
  for (const value of values) {
    if (compare(value.key, lowest.key) < 0) lowest = value;
    if (compare(value.key, highest.key) > 0) highest = value;
  }
  const [low, high] = [lowest.text, highest.text].map((text) => oneCell(text, CELL_MAX_CHARACTERS));
  // Two values can differ after the part that is shown, so the values are compared and not the texts.
  return lowest === highest ? `only ${low}` : `${low} to ${high}`;
}

/** The smallest and the largest number, or null where one value is no number. */
function numberRange(texts: readonly string[]): string | null {
  const words = new Set(texts.filter(isNonFiniteWord));
  const numbers: { text: string; key: Decimal }[] = [];
  for (const text of texts) {
    if (isNonFiniteWord(text)) continue;
    const key = decimalOf(text);
    if (key === null) return null;
    numbers.push({ text, key });
  }
  if (numbers.length === 0) return null;
  return [range(numbers, compareDecimals), ...words].join(", also ");
}

/** The earliest and the latest date, or null where one value is no date or only some of them state their offset. */
function dateRange(texts: readonly string[]): string | null {
  const dates: { text: string; key: Instant }[] = [];
  const zoned = instantOf(texts[0])?.zoned;
  for (const text of texts) {
    const instant = instantOf(text);
    if (instant === null || instant.zoned !== zoned) return null;
    dates.push({ text, key: instant.key });
  }
  return range(dates, compareInstants);
}

interface ColumnValues {
  readonly texts: readonly string[];
  /** How many different values it holds. */
  readonly different: number;
  /** What of it holds no value, in words. */
  readonly missing: readonly string[];
}

/** The values of one column as text. */
function columnValues(rows: readonly Row[], column: string): ColumnValues {
  const texts: string[] = [];
  /** By type and text: the number 1 and the text "1" are two values. */
  const different = new Set<string>();
  let nulls = 0;
  let absent = 0;
  let blank = 0;
  for (const row of rows) {
    const value = cellOf(row, column);
    if (value === null) nulls += 1;
    else if (value === undefined) absent += 1;
    else if (value === "") blank += 1;
    else {
      // Two binary values with one start are two values, so here they are read whole.
      const text = valueText(value, binaryText);
      texts.push(text);
      different.add(`${typeof value}:${text}`);
    }
  }
  const empty = [
    [nulls, "NULL"],
    [absent, "absent"],
    [blank, "empty text"],
  ] as const;
  const missing = empty.flatMap(([number, word]) =>
    number === 0 ? [] : [number === rows.length ? `all ${word}` : `${count(number)} ${word}`],
  );
  return { texts, different: different.size, missing };
}

/** What one column holds over every stored row. */
function columnFact(rows: readonly Row[], column: string): string {
  const { texts, different, missing } = columnValues(rows, column);
  if (texts.length === 0) return missing.join(", ");
  const held = numberRange(texts) ?? dateRange(texts) ?? counted(different, "different value");
  return [held, ...missing].join(", ");
}

/**
 * The lowest and the highest value of every column of numbers or dates, over all stored rows: `amount: 83290 to 136004.`
 * It is what an earlier result is told by where its rows are not shown. Empty where no column has a range.
 */
export function rangesLine(stored: StoredRows, tokens: number): string {
  const ranges = resultColumns(stored).flatMap((column) => {
    const { texts, missing } = columnValues(stored.rows, column);
    const held = texts.length === 0 ? null : (numberRange(texts) ?? dateRange(texts));
    return held === null ? [] : [`${columnName(column)}: ${[held, ...missing].join(", ")}`];
  });
  return listWithin("", ranges, "; ", "column", weightWithin(tokens));
}

/**
 * The facts line, held to `weight`: the columns it has no room for are counted, and where not even the first one fits
 * the line says that. One row is its own facts.
 */
function factsLine(rows: readonly Row[], columns: readonly string[], weight: number): string {
  if (rows.length === 1) return "";
  const facts = columns.map((column) => `${columnName(column)}: ${columnFact(rows, column)}`);
  const all = `all ${counted(rows.length, "row")}`;
  return listWithin(`Over ${all}: `, facts, "; ", "column", weight) || `The facts over ${all} do not fit here.`;
}

/** As many of `items` as fit `weight` behind `start`, with the number of those left out. Empty where none fits. */
function listWithin(start: string, items: readonly string[], separator: string, noun: string, weight: number): string {
  const line = (shown: number): string => {
    const left = items.length - shown;
    const rest = left === 0 ? "." : `${separator}and ${count(left)} more ${noun}${left === 1 ? "" : "s"}.`;
    return `${start}${items.slice(0, shown).join(separator)}${rest}`;
  };
  // Weighed item by item, because a result can have more columns than a line could be tried with one by one.
  const rest = tokenWeight(`${separator}and ${count(items.length)} more ${noun}s.`);
  let left = weight - tokenWeight(start) - rest;
  let shown = 0;
  while (shown < items.length) {
    left -= tokenWeight(items[shown]) + tokenWeight(separator);
    if (left < 0) break;
    shown += 1;
  }
  return shown === 0 ? "" : line(shown);
}

// ============================================================================
// The rows of a data read
// ============================================================================

/**
 * Every column of the result once: the engine's own list, and after it what a row holds beside it, because a value that
 * is stored and not shown would be missing without a word.
 */
export function resultColumns(stored: StoredRows): readonly string[] {
  const columns = new Set(stored.fields);
  for (const row of stored.rows) for (const key of Object.keys(row)) columns.add(key);
  return [...columns];
}

/** The column a model asked for: by its name, or by the name as a digest wrote it. */
export function columnCalled(columns: readonly string[], asked: string): string | undefined {
  return columns.includes(asked) ? asked : columns.find((column) => columnName(column) === asked);
}

/** `value` as an argument of a call the model copies. */
const quoted = (value: string): string => JSON.stringify(value);

/** The line that stands where rows are left out between the first ones and the last one. */
const gapLine = (from: number, to: number): string =>
  from === to ? `(row ${count(from)} is not shown)` : `(rows ${count(from)} to ${count(to)} are not shown)`;

/** Fewer first rows than this beside the last one say too little of the result, so then they are shown alone. */
const FIRST_ROWS_BESIDE_LAST = 2;

/** Which of the rows are shown, in words. `apart` names a last row that does not follow the others. */
function shownSentence(id: string, total: number, columns: number, first: number, last: number, apart: string): string {
  const size = `${id}: ${counted(total, "row")}, ${counted(columns, "column")}.`;
  if (first === 1 && last === total) return `${size} All rows are shown.`;
  return first === last
    ? `${size} Row ${count(first)} is shown.`
    : `${size} Rows ${count(first)} to ${count(last)}${apart} are shown.`;
}

export const NO_ROWS_SENTENCE = "The query ran and found no rows.";

/**
 * The rows of a data read as the model sees them.
 *
 * Rows are added until the text reaches its share. Where not even the first of them fits, the columns that fit are
 * shown and the others are named, so a page always holds at least one row and reading page by page ends.
 *
 * The text of the read itself shows the last stored row after the first ones that fit. Shown only the first rows of a
 * sorted list, a model named the last of them as the lowest of all, whatever the text said about it (#3886).
 *
 * @param options.rowLimit The most rows one read returns. A result that holds exactly so many may have been cut by the
 *   statement's own limit or by nothing, and nobody can tell from the rows.
 */
export function rowsDigest(stored: StoredRows, options: DigestOptions & { readonly rowLimit: number }): Digest {
  const { id, compose, readsMore } = options;
  const { rows } = stored;
  const all = resultColumns(stored);
  const columns = options.columns ?? all;
  const total = rows.length;
  const first = options.from ?? 1;
  const last = Math.min(total, options.rows === undefined ? total : first + options.rows - 1);
  const note = options.note === undefined ? [] : [options.note];
  const limited =
    total === options.rowLimit
      ? [
          `${count(total)} rows is the most one read returns. There may be more. Use a query to count or sum over all of them.`,
        ]
      : [];
  const names = columns.map((column) => columnName(column));
  if (total === 0) {
    const room = weightWithin(options.share);
    const head = [`${id}: 0 rows, ${counted(all.length, "column")}. ${NO_ROWS_SENTENCE}`, ...note];
    const list = listWithin("Columns: ", names, ", ", "column", room - tokenWeight(compose(head, "")));
    return { text: compose(head, list), rowsShown: 0 };
  }

  const head = (end: number, partOfColumns: boolean, apart = ""): readonly string[] => {
    const whole = first === 1 && end === total && !partOfColumns;
    return [
      shownSentence(id, total, all.length, first, end, apart),
      ...limited,
      ...(whole ? [] : ["Do not count, sum or rank from this part: run a query that does it."]),
      ...(readsMore && end < total
        ? [
            `Read more with read_result({ result: ${quoted(id)}, from: ${end + 1} })${options.columns === undefined ? "" : " and the same columns"}.`,
          ]
        : []),
      ...(readsMore && partOfColumns
        ? [`Read other columns with read_result({ result: ${quoted(id)}, from: ${first}, columns: [...] }).`]
        : []),
      ...note,
    ];
  };

  // The longest head there can be is paid for first: the last row's number has the most digits.
  const headWeight = Math.max(
    tokenWeight(compose(head(Math.max(first, last - 1), true), "")),
    tokenWeight(compose(head(last, true), "")),
  );
  const room = weightWithin(options.share) - headWeight;
  const facts = factsLine(rows, columns, Math.floor(room / SIDE_LIST_DIVISOR));
  const factsWeight = facts === "" ? 0 : tokenWeight(facts) + LINE_END;

  const lineWeight = (line: readonly string[]): number => tokenWeight(line.join("\t")) + LINE_END;
  const cells = rows.slice(first - 1, last).map((row) => columns.map((column) => cellText(cellOf(row, column))));
  const composed = (end: number, lines: readonly (readonly string[])[], sides: readonly string[]): Digest => ({
    text: compose(
      head(end, lines[0].length < columns.length),
      [...sides.filter((side) => side !== ""), ...lines.map((line) => line.join("\t"))].join("\n"),
    ),
    rowsShown: end - first + 1,
  });
  // Tried first, because the head of a result that is shown whole is the shortest one.
  const requested = composed(last, [names, ...cells], [facts]);
  if (budgetTokens(requested.text) <= options.share) return requested;

  let shown = [names, ...cells];
  let namedColumns = "";
  const wide = lineWeight(names) + lineWeight(cells[0]) > room - factsWeight;
  if (wide) {
    const named = Math.floor(room / SIDE_LIST_DIVISOR);
    const space = room - factsWeight - named - 3 * LINE_END;
    let left = space;
    let fitting = 0;
    while (fitting < columns.length) {
      left -= tokenWeight(names[fitting]) + tokenWeight(cells[0][fitting]) + 2 * LINE_END;
      if (left < 0) break;
      fitting += 1;
    }
    if (fitting === 0) {
      // Not even one column fits, so its name and its cells are cut further, to what fits whatever they are written in.
      const max = Math.floor((space / OUTSIDE_ASCII_WEIGHT - 2 * CUT_MARK_TOKENS) / 2);
      shown = [
        [columnName(columns[0], max)],
        ...rows.slice(first - 1, last).map((row) => [cellText(row[columns[0]], max)]),
      ];
      fitting = 1;
    } else {
      shown = shown.map((line) => line.slice(0, fitting));
    }
    if (fitting < columns.length) {
      namedColumns =
        listWithin("Columns not shown: ", names.slice(fitting), ", ", "column", named) ||
        `Columns not shown: ${count(columns.length - fitting)}.`;
    }
  }

  /** The header line and the rows that fit `space` under it, at least one. */
  const linesWithin = (space: number): readonly (readonly string[])[] => {
    const lines = [shown[0]];
    let left = space - lineWeight(shown[0]);
    for (const line of shown.slice(1)) {
      left -= lineWeight(line);
      if (left < 0 && lines.length > 1) break;
      lines.push(line);
    }
    return lines;
  };
  const space = room - factsWeight - (namedColumns === "" ? 0 : tokenWeight(namedColumns) + LINE_END);
  const readItself = options.from === undefined && options.rows === undefined && options.columns === undefined;
  if (readItself && !wide) {
    const lastRow = cells[total - 1];
    const apart = ` and row ${count(total)}`;
    // Paid with the longest line between the parts there can be. All rows together did not fit, so some are left out.
    const lines = linesWithin(
      space - tokenWeight(apart) - lineWeight([gapLine(total - 2, total - 1)]) - lineWeight(lastRow),
    );
    const end = lines.length - 1;
    if (end >= FIRST_ROWS_BESIDE_LAST) {
      const body = [facts, ...lines.map((line) => line.join("\t")), gapLine(end + 1, total - 1), lastRow.join("\t")];
      return { text: compose(head(end, false, apart), body.join("\n")), rowsShown: end + 1 };
    }
  }
  const lines = linesWithin(space);
  return composed(first + lines.length - 2, lines, [facts, namedColumns]);
}

/**
 * Every row of a small result as a read shows them, the names of the columns first: how an earlier result is told where
 * all of it fits `tokens` (#3886). Empty where it does not, where a cell or a name would be cut, and where there are no
 * rows, so what is shown is always the whole result.
 */
export function wholeTable(stored: StoredRows, tokens: number): string {
  const columns = resultColumns(stored);
  let whole = stored.rows.length > 0;
  const binary = (bytes: Uint8Array): string => {
    whole &&= bytes.length <= BINARY_HEAD_BYTES;
    return binaryHead(bytes);
  };
  const uncut = (text: string, max: number): string => {
    whole &&= cut(text, max) === text;
    return oneCell(text, max);
  };
  const lines = [
    columns.map((column) => uncut(column, COLUMN_NAME_MAX_CHARACTERS)),
    ...stored.rows.map((row) =>
      columns.map((column) => uncut(valueText(cellOf(row, column), binary), CELL_MAX_CHARACTERS)),
    ),
  ];
  const text = lines.map((line) => line.join("\t")).join("\n");
  return whole && budgetTokens(text) <= tokens ? text : "";
}

/**
 * The first `most` rows of a result as a read shows them, with as many of its first columns as fit `tokens`: what an
 * earlier result is told with where not all of it fits (#3888). A person points at these rows, and a model that was told
 * only the ranges took their two ends for the keys of "the first two". Empty where not even one column fits.
 */
export function firstRowsTable(stored: StoredRows, most: number, tokens: number): string {
  const rows = stored.rows.slice(0, most);
  if (rows.length === 0) return "";
  const title = `Its first ${rows.length === 1 ? "row" : counted(rows.length, "row")}:`;
  let table = "";
  let lines: readonly string[] = [];
  // Column by column, so of a result with a thousand columns only those that fit are written.
  for (const column of resultColumns(stored)) {
    const cells = [columnName(column), ...rows.map((row) => cellText(cellOf(row, column)))];
    lines = cells.map((cell, at) => (table === "" ? cell : `${lines[at]}\t${cell}`));
    const wider = [title, ...lines].join("\n");
    if (budgetTokens(wider) > tokens) break;
    table = wider;
  }
  return table;
}

// ============================================================================
// Every other result
// ============================================================================

/** Where the text of a result may end: after a line, also one inside a quoted text, and before a key of the JSON. */
const ENDS = /\n|\\n|,(?=\\*"(?:[^"\\]|\\[^"])*\\*"\s*:)/g;

const leftOut = (characters: number): string => `[+${count(characters)} characters not shown]`;

/**
 * `text` whole where it weighs at most `weight`. Otherwise it ends at a line or before a key of its JSON, with the
 * number of characters that are not shown. Only a text that has neither within `weight` is cut where the room ends.
 */
export function textWithin(text: string, weight: number): { readonly text: string; readonly kept: number } {
  if (tokenWeight(text) <= weight) return { text, kept: text.length };
  let left = weight - tokenWeight(leftOut(text.length)) - LINE_END;
  let end = 0;
  for (const character of text) {
    left -= tokenWeight(character);
    if (left < 0) break;
    end += character.length;
  }
  let kept = end;
  for (const match of text.matchAll(ENDS)) {
    if (match.index > end) break;
    if (match.index > 0) kept = match.index;
  }
  return { text: `${text.slice(0, kept)}\n${leftOut(text.length - kept)}`, kept };
}

/**
 * A plan or a reading: one JSON object for each row, with its binary values whole. The text ends early only where it
 * would pass its share, and then it says so.
 */
export function jsonDigest(stored: Pick<StoredRows, "rows">, options: DigestOptions): Digest {
  const { id, compose, readsMore, columns } = options;
  const total = stored.rows.length;
  const first = options.from ?? 1;
  const last = Math.min(total, options.rows === undefined ? total : first + options.rows - 1);
  const note = options.note === undefined ? [] : [options.note];
  const lines = stored.rows.slice(first - 1, last).map((row) => {
    const shown =
      columns === undefined
        ? row
        : Object.fromEntries(
            columns.filter((column) => Object.hasOwn(row, column)).map((column) => [column, row[column]]),
          );
    return neutraliseUntrustedMarkers(JSON.stringify(shown, jsonValue(binaryText)));
  });
  const head = (rows: number, part: boolean): readonly string[] => [
    `${id}: ${counted(total, "row")}.${first === 1 && last === total ? "" : ` From row ${count(first)}.`}${part ? ` ${counted(rows, "row")} shown whole, and the text is cut.` : ""}`,
    ...(readsMore && first + Math.max(rows, 1) <= total && (part || last < total)
      ? [`Read more with read_result({ result: ${quoted(id)}, from: ${first + Math.max(rows, 1)} }).`]
      : []),
    ...note,
  ];
  const body = lines.join("\n");
  const whole = compose(head(lines.length, false), body);
  if (budgetTokens(whole) <= options.share) return { text: whole, rowsShown: lines.length };
  // The line that says how to read on is there only while a row is left, so the longest of the heads is paid for.
  const headWeight = Math.max(
    ...[0, lines.length - 1, lines.length].map((rows) => tokenWeight(compose(head(rows, true), ""))),
  );
  const room = weightWithin(options.share) - headWeight;
  const cutText = textWithin(body, room);
  let rowsShown = 0;
  let end = -1;
  for (const line of lines) {
    end += line.length + 1;
    if (end > cutText.kept) break;
    rowsShown += 1;
  }
  return { text: compose(head(rowsShown, true), cutText.text), rowsShown };
}
