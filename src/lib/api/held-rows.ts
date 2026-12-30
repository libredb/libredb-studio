/**
 * The rows of an answer, held as text from the moment they are read.
 *
 * A page is at most `PAGE_MAX_BYTES` as the host counts it, and takes several times that as values: each row is an array
 * of its own, then a record, and the JSON it is sent as names every column again in every row. So `rowWriter` writes each
 * batch as text as the host reads it, without the names, into buffers that lie outside the JavaScript heap, and the names
 * come back as the rows are sent, a piece at a time (`HeldRows.json`). What is sent is the JSON of the same rows as
 * records (`packageRows` in ./package-rows), a non-finite number as its word.
 *
 * THE FORM. A cell is its JSON text, ended by `CELL`, or by `ROW` where it is its row's last. A cell its sparse row lacks
 * is empty, which no JSON text is. A binary value, a cell or one inside it, is its base64 between `BYTES` and `BYTES_END`,
 * since its JSON names each byte as a number, which takes three times the room. Neither JSON nor a longer character of
 * UTF-8 ever holds one of the four bytes. So a row held takes no more than the host counts it as (`encodedRowBytes`).
 */
import type { Column, ResultSource } from "@libredb/provider-sdk/calls";
import { MAX_VALUE_DEPTH } from "@libredb/provider-sdk/values";
import { HeldJson } from "@/lib/api/json-answer";
import { isDataObject, packageCell } from "@/lib/api/package-rows";
import { withNonFiniteWords } from "@/lib/api/non-finite-rows";

const CELL = 1;
const ROW = 2;
const BYTES = 3;
const BYTES_END = 4;

const [CELL_MARK, ROW_MARK, BYTES_MARK, BYTES_END_MARK] = [CELL, ROW, BYTES, BYTES_END].map((byte) =>
  String.fromCharCode(byte),
);

/** What a buffer of held rows is filled to, and what one piece of their JSON holds at most. */
const PIECE_BYTES = 65_536;

/** How much of a long text or binary value is written at a time: groups of three bytes, which base64 writes whole. */
const SLICE = 49_152;

/**
 * `value` in slices of `SLICE` characters, longer where one would end within a character of two halves: JSON escapes a
 * half that stands alone.
 */
function* slicesOf(value: string): Generator<string, void, undefined> {
  for (let at = 0, end = SLICE; at < value.length; at = end, end += SLICE) {
    while ((value.charCodeAt(end - 1) & 0xfc00) === 0xd800) end += 1;
    yield value.slice(at, end);
  }
}

/**
 * `text` followed by the text of the cell `value`, or of a value inside `depth` of its arrays and objects.
 *
 * All of it passes through `spill` on the way, which takes what has the length of a piece and answers what is still to be
 * written. So the text of a long value is never one string: made at once, the text of 30 MB stood in memory three times.
 *
 * @throws {Error} As `packageCell` does, for a value no package may answer.
 */
function withValue(text: string, value: unknown, spill: (text: string) => string, depth = 0): string {
  if (typeof value === "string") {
    if (value.length <= SLICE) return text + JSON.stringify(value);
    let written = `${text}"`;
    for (const slice of slicesOf(value)) written = spill(written + JSON.stringify(slice).slice(1, -1));
    return `${written}"`;
  }
  if (value === null) return `${text}null`;
  if (typeof value === "object" && depth < MAX_VALUE_DEPTH) {
    if (value instanceof Uint8Array) {
      const binary = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
      let written = text + BYTES_MARK;
      for (let at = 0; at < binary.length; at += SLICE) {
        written = spill(written + binary.toString("base64", at, at + SLICE));
      }
      return written + BYTES_END_MARK;
    }
    if (Array.isArray(value)) {
      let written = `${text}[`;
      for (let index = 0; index < value.length; index += 1) {
        written = spill(withValue(index === 0 ? written : `${written},`, value[index], spill, depth + 1));
      }
      return `${written}]`;
    }
    if (isDataObject(value)) {
      let written = `${text}{`;
      let separator = "";
      for (const [key, member] of Object.entries(value)) {
        if (member === undefined) continue;
        written = spill(withValue(`${written}${separator}${JSON.stringify(key)}:`, member, spill, depth + 1));
        separator = ",";
      }
      return `${written}}`;
    }
  }
  return text + JSON.stringify(withNonFiniteWords(packageCell(value, depth)));
}

/** The two texts that stand before a cell: its column's name, and that name after an earlier member of the record. */
interface CellNames {
  readonly first: Uint8Array;
  readonly later: Uint8Array;
}

/** The value of each letter of base64, by its byte; the padding has none. */
const SIX_BITS = new Uint8Array(256);
for (const [value, letter] of [..."ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"].entries()) {
  SIX_BITS[letter.charCodeAt(0)] = value;
}
const PADDING = "=".charCodeAt(0);

/** Each byte as the list of a binary cell's JSON names it, after an earlier one. */
const NUMBERS = Array.from({ length: 256 }, (_, byte) => Buffer.from(`,${byte}`));

const [LIST_START, LIST_END, RECORD_START, RECORD_END, COMMA] = Buffer.from("[]{},");
const BINARY_START = Buffer.from('{"type":"Buffer","data":[');

/** The most one byte of held rows adds to their JSON besides a name. */
const SPARE_BYTES = 32;

/** The JSON of `parts`, `length` whole rows, as a list of records under `names`, in pieces of `PIECE_BYTES` at most. */
function* recordsJson(
  parts: readonly Uint8Array[],
  length: number,
  names: readonly CellNames[],
): Generator<Uint8Array, void, undefined> {
  let piece = Buffer.allocUnsafe(PIECE_BYTES);
  let size = 0;
  let row = 0;
  let column = 0;
  /** How many members the record has so far. */
  let members = 0;
  /** Whether the next byte is the first of its cell, whose name is not written yet. */
  let fresh = true;
  /** Whether the bytes are a binary value's; of its base64, the bits that make no whole byte yet, and how many they are. */
  let binary = false;
  let bits = 0;
  let bitCount = 0;
  let firstNumber = true;

  piece[size++] = LIST_START;
  if (length > 0) piece[size++] = RECORD_START;
  for (const part of parts) {
    for (let at = 0; at < part.length; at += 1) {
      const byte = part[at] as number;
      if (size > PIECE_BYTES - SPARE_BYTES) {
        yield piece.subarray(0, size);
        piece = Buffer.allocUnsafe(PIECE_BYTES);
        size = 0;
      }
      if (byte === CELL || byte === ROW) {
        fresh = true;
        column += 1;
        if (byte === CELL) continue;
        column = 0;
        members = 0;
        row += 1;
        piece[size++] = RECORD_END;
        if (row === length) continue;
        piece[size++] = COMMA;
        piece[size++] = RECORD_START;
        continue;
      }
      if (fresh) {
        fresh = false;
        const { first, later } = names[column] as CellNames;
        const name = members === 0 ? first : later;
        members += 1;
        if (size + name.length > PIECE_BYTES - SPARE_BYTES) {
          yield piece.subarray(0, size);
          piece = Buffer.allocUnsafe(PIECE_BYTES);
          size = 0;
        }
        if (name.length > PIECE_BYTES - SPARE_BYTES) yield name;
        else for (let index = 0; index < name.length; index += 1) piece[size++] = name[index] as number;
      }
      if (byte === BYTES) {
        size += BINARY_START.copy(piece, size);
        binary = true;
        bits = 0;
        bitCount = 0;
        firstNumber = true;
        continue;
      }
      if (!binary) {
        piece[size++] = byte;
        continue;
      }
      if (byte === BYTES_END) {
        piece[size++] = LIST_END;
        piece[size++] = RECORD_END;
        binary = false;
        continue;
      }
      if (byte === PADDING) continue;
      bits = ((bits << 6) | (SIX_BITS[byte] as number)) & 0xfff;
      bitCount += 6;
      if (bitCount < 8) continue;
      bitCount -= 8;
      const number = NUMBERS[(bits >> bitCount) & 0xff] as Uint8Array;
      for (let index = firstNumber ? 1 : 0; index < number.length; index += 1) piece[size++] = number[index] as number;
      firstNumber = false;
    }
  }
  piece[size++] = LIST_END;
  yield piece.subarray(0, size);
}

/**
 * Gives the memory of `part` back at once, for the next page that takes the room it had. A buffer that nothing refers to
 * any more keeps its memory until the next full garbage collection, for which the runtime lets tens of megabytes of
 * them pile up.
 */
function free(part: Uint8Array<ArrayBuffer>): void {
  part.buffer.transfer(0);
}

/** What the answer that holds rows does with them. */
export interface RowsHolder {
  /** Lets go of them, once nothing sends them any more. */
  readonly drop: () => void;
  /** Says that what stood beside them, such as the texts of their documents, was let go of: they are counted alone. */
  readonly alone: () => void;
  /**
   * Says that the answer can do without them: `giveWay`, which lets go of them, is called once their memory is needed;
   * undefined says that it needs them after all.
   */
  readonly spare: (giveWay: (() => void) | undefined) => void;
}

/** Rows an answer holds as text. */
export class HeldRows extends HeldJson implements RowsHolder {
  readonly length: number;
  /** What they take. */
  readonly bytes: number;
  readonly drop: RowsHolder["drop"];
  readonly alone: RowsHolder["alone"];
  readonly spare: RowsHolder["spare"];
  private readonly parts: readonly Uint8Array[];
  private readonly names: readonly CellNames[];

  constructor(
    { length, bytes, drop, alone, spare }: RowsHolder & Pick<HeldRows, "length" | "bytes">,
    parts: readonly Uint8Array[],
    names: readonly CellNames[],
  ) {
    super();
    this.length = length;
    this.bytes = bytes;
    this.drop = drop;
    this.alone = alone;
    this.spare = spare;
    this.parts = parts;
    this.names = names;
  }

  /** The JSON of the rows as a list of records, in pieces of 64 KiB at most, a longer column name aside. */
  override json(): Iterable<Uint8Array> {
    return recordsJson(this.parts, this.length, this.names);
  }
}

/** The rows of a page as they are read, written as text. */
export interface RowWriter {
  /** How many rows it was given, the ones it did not hold among them. */
  readonly length: number;
  /**
   * Writes `rows`, which follow the ones before them, and holds none of them past as many as it was asked to. They and
   * every later one have a cell for each of `newColumns` after those of the columns before, each a name of its own.
   */
  write(rows: readonly (readonly unknown[])[], newColumns: readonly Column[]): void;
  /** What each row it holds takes, from the first. */
  sizes(): Iterable<number>;
  /** The first `count` rows it holds, which it holds alone from then on, for `holder`. */
  first(count: number, holder: RowsHolder): HeldRows;
  /** Lets go of every row it holds. */
  drop(): void;
}

/**
 * A writer of the rows of `source`, of which it holds the first `holds`: under the names of its columns and of those its
 * rows bring, and with a member left out where its rows are sparse and one lacks it.
 */
export function rowWriter(
  { columns, sparseRows }: Pick<ResultSource, "columns" | "sparseRows">,
  holds: number,
): RowWriter {
  /**
   * The members of a record, each a name and its column: a name that is an array index stands before the others, as
   * JavaScript orders them, and the last of the columns of one name stands for all of them. The columns that rows
   * brought stand after them all, whatever their names, so a row written before one of them ends without it.
   */
  const members = Object.entries(Object.fromEntries(columns.map(({ name }, column) => [name, column])));
  const cellAt = members.map(([, column]) => column);
  let width = columns.length;
  /** Each a buffer of its own, which only this writer frees. */
  const parts: Uint8Array<ArrayBuffer>[] = [];
  let bytes = 0;
  let pending = "";
  let length = 0;

  /** What is still to be written of `text`: all of it, or nothing once it is long enough for a buffer, which it has then. */
  function spill(text: string): string {
    if (text.length < PIECE_BYTES) return text;
    hold(text);
    return "";
  }

  function hold(text: string): void {
    const part = Buffer.allocUnsafeSlow(Buffer.byteLength(text));
    part.write(text);
    parts.push(part);
    bytes += part.length;
  }

  function flush(): void {
    if (pending === "") return;
    hold(pending);
    pending = "";
  }

  function* sizes(): Generator<number, void, undefined> {
    flush();
    let size = 0;
    for (const part of parts) {
      let from = 0;
      for (let end = part.indexOf(ROW); end !== -1; end = part.indexOf(ROW, from)) {
        yield size + end + 1 - from;
        size = 0;
        from = end + 1;
      }
      size += part.length - from;
    }
  }

  /** What the first `count` rows take. */
  function bytesOf(count: number): number {
    flush();
    if (count >= Math.min(length, holds)) return bytes;
    let taken = 0;
    let left = count;
    for (const size of sizes()) {
      if (left === 0) break;
      left -= 1;
      taken += size;
    }
    return taken;
  }

  return {
    get length() {
      return length;
    },
    write(rows, newColumns) {
      for (const { name } of newColumns) {
        members.push([name, width]);
        cellAt.push(width);
        width += 1;
      }
      // Kept in `pending` as well, what the batch before left over would live as long as this batch is written.
      let text = pending;
      pending = "";
      for (const row of rows) {
        length += 1;
        if (length > holds) continue;
        for (let member = 0; member < cellAt.length; member += 1) {
          const cell = row[cellAt[member] as number];
          if (member > 0) text += CELL_MARK;
          if (cell !== undefined || sparseRows !== true) text = withValue(text, cell, spill);
        }
        text = spill(text + ROW_MARK);
      }
      pending = text;
    },
    sizes,
    first(count, holder) {
      const names = members.map(([name]) => {
        const first = Buffer.from(`${JSON.stringify(name)}:`);
        return { first, later: Buffer.concat([Buffer.from(","), first]) };
      });
      const taken = bytesOf(count);
      let left = taken;
      for (const part of parts.splice(0)) {
        if (part.length <= left) {
          parts.push(part);
          left -= part.length;
          continue;
        }
        // Of the part the last row ends in, what is past it goes with the parts after it.
        if (left > 0) {
          const start = Buffer.allocUnsafeSlow(left);
          start.set(part.subarray(0, left));
          parts.push(start);
          left = 0;
        }
        free(part);
      }
      return new HeldRows({ length: count, bytes: taken, ...holder }, parts, names);
    },
    drop() {
      for (const part of parts.splice(0)) free(part);
      pending = "";
    },
  };
}
