/**
 * How a result of the driver reads as the contract's columns and cells.
 *
 * A column is named by its alias, the name the statement gave it (the driver's `alias`, which is the column's own name
 * where the statement gave none), and typed by Firebird's own spelling of the type the server described
 * (`columnTypeName`): an integer type with a scale or a NUMERIC or DECIMAL sub-type is that exact type, a BLOB of
 * sub-type 1 a text BLOB. The type carries no length or precision, which the description does not state for every
 * type, so a reader of it never takes a width the server did not report.
 *
 * Rows are read positionally, as the driver fetched them, so two columns of one name each keep their own cell, and
 * every value is answered exact (`cellsOf`):
 * - an exact numeric is its decimal text: the driver answers a BIGINT, an INT128 and their NUMERIC and DECIMAL as text
 *   already (`numericMode: "string"`), and a scaled SMALLINT or INTEGER as a number divided by its scale's power of
 *   ten, which is the double nearest the decimal and is written back as the decimal with its scale's digits;
 * - a zoneless DATE, TIME or TIMESTAMP is its wall time as text, `YYYY-MM-DD`, `HH:MM:SS.mmm` and both with a space
 *   between. The driver decodes one into a Date by setting the wall time's milliseconds on `new Date(0)` through the
 *   local setter with the zone's offset at 1970 added, which lands on the instant whose local wall time it is, so the
 *   local getters read the wall time back in every zone the process runs in. Two limits are the driver's and stay:
 *   the fourth fractional digit is dropped by its decode, and a wall time that falls in a daylight saving gap of the
 *   process's zone is decoded as the hour after it, the same instant as that hour's own value;
 * - a TIMESTAMP WITH TIME ZONE is the instant the driver decodes, a Date; a TIME WITH TIME ZONE is its UTC time as text
 *   with `+00:00` written, since the driver decodes it as that time on 1970-01-01 in UTC and reads no zone of it;
 * - a BLOB is the text or the bytes ./driver read it into, and every other value the driver's own.
 */
import type { Column } from "@libredb/provider-sdk/calls";
import type { FirebirdColumn } from "./driver";
import { QueryError } from "./errors";

/**
 * The driver's SQL type codes the package reads, each under the name the driver exports it by (`SQL_TYPES`;
 * tests/unit/values.test.ts holds every value equal to the driver's). The package keeps its own copy so this module,
 * which the session reads, loads no driver.
 */
export const SQL_TYPE_CODES = Object.freeze({
  SQL_TEXT: 452,
  SQL_VARYING: 448,
  SQL_SHORT: 500,
  SQL_LONG: 496,
  SQL_FLOAT: 482,
  SQL_DOUBLE: 480,
  SQL_D_FLOAT: 530,
  SQL_TIMESTAMP: 510,
  SQL_BLOB: 520,
  SQL_ARRAY: 540,
  SQL_TYPE_TIME: 560,
  SQL_TYPE_DATE: 570,
  SQL_INT64: 580,
  SQL_INT128: 32752,
  SQL_TIMESTAMP_TZ: 32754,
  SQL_TIMESTAMP_TZ_EX: 32748,
  SQL_TIME_TZ: 32756,
  SQL_TIME_TZ_EX: 32750,
  SQL_DEC16: 32760,
  SQL_DEC34: 32762,
  SQL_BOOLEAN: 32764,
  SQL_NULL: 32766,
});

const C = SQL_TYPE_CODES;

/** The integer types, each by its code, whose NUMERIC or DECIMAL sub-type makes it an exact numeric. */
const INTEGER_TYPES: ReadonlyMap<number, string> = new Map([
  [C.SQL_SHORT, "SMALLINT"],
  [C.SQL_LONG, "INTEGER"],
  [C.SQL_INT64, "BIGINT"],
  [C.SQL_INT128, "INT128"],
]);

/** Every other type the server describes, by its code, as Firebird spells it. */
const PLAIN_TYPES: ReadonlyMap<number, string> = new Map([
  [C.SQL_TEXT, "CHAR"],
  [C.SQL_VARYING, "VARCHAR"],
  [C.SQL_FLOAT, "FLOAT"],
  [C.SQL_DOUBLE, "DOUBLE PRECISION"],
  [C.SQL_D_FLOAT, "DOUBLE PRECISION"],
  [C.SQL_TIMESTAMP, "TIMESTAMP"],
  [C.SQL_TYPE_DATE, "DATE"],
  [C.SQL_TYPE_TIME, "TIME"],
  [C.SQL_ARRAY, "ARRAY"],
  [C.SQL_BOOLEAN, "BOOLEAN"],
  [C.SQL_DEC16, "DECFLOAT(16)"],
  [C.SQL_DEC34, "DECFLOAT(34)"],
  [C.SQL_TIMESTAMP_TZ, "TIMESTAMP WITH TIME ZONE"],
  [C.SQL_TIMESTAMP_TZ_EX, "TIMESTAMP WITH TIME ZONE"],
  [C.SQL_TIME_TZ, "TIME WITH TIME ZONE"],
  [C.SQL_TIME_TZ_EX, "TIME WITH TIME ZONE"],
  [C.SQL_NULL, "NULL"],
]);

/** The BLOB sub-type that holds text. */
const TEXT_BLOB = 1;

/**
 * Firebird's spelling of the type `column` was described with.
 *
 * @throws {QueryError} For a type code the package does not know, naming the code.
 */
export function columnTypeName(column: FirebirdColumn): string {
  const integer = INTEGER_TYPES.get(column.type);
  if (integer !== undefined) {
    if (column.subType === 1) return "NUMERIC";
    if (column.subType === 2) return "DECIMAL";
    return column.scale < 0 ? "NUMERIC" : integer;
  }
  if (column.type === C.SQL_BLOB) return column.subType === TEXT_BLOB ? "BLOB SUB_TYPE TEXT" : "BLOB";
  const plain = PLAIN_TYPES.get(column.type);
  if (plain === undefined) {
    throw new QueryError(`Firebird described a column of type code ${column.type}, which this provider does not read.`);
  }
  return plain;
}

/**
 * The name a result column is answered under: its alias, which the server sets to the column's own name or to the
 * name it gives an expression where the statement gave none.
 *
 * @throws {QueryError} For a column the server described with no alias, naming its position.
 */
function columnName(column: FirebirdColumn, index: number): string {
  if (column.alias === undefined || column.alias === "") {
    throw new QueryError(`Firebird described column ${index + 1} of this result with no name.`);
  }
  return column.alias;
}

/** A prepared statement's output as the contract's columns, each with its Firebird type. */
export function columnsOf(output: readonly FirebirdColumn[]): Column[] {
  return output.map((column, index) => ({ name: columnName(column, index), type: columnTypeName(column) }));
}

/** `value` written with at least `width` digits. */
function digits(value: number, width = 2): string {
  return String(value).padStart(width, "0");
}

/** The local date of `value`, `YYYY-MM-DD`. */
function wallDate(value: Date): string {
  return `${digits(value.getFullYear(), 4)}-${digits(value.getMonth() + 1)}-${digits(value.getDate())}`;
}

/** The local time of `value`, `HH:MM:SS.mmm`. */
function wallTime(value: Date): string {
  return `${digits(value.getHours())}:${digits(value.getMinutes())}:${digits(value.getSeconds())}.${digits(value.getMilliseconds(), 3)}`;
}

/** The UTC time of `value`, `HH:MM:SS.mmm`. */
function utcTime(value: Date): string {
  return `${digits(value.getUTCHours())}:${digits(value.getUTCMinutes())}:${digits(value.getUTCSeconds())}.${digits(value.getUTCMilliseconds(), 3)}`;
}

/** The integer types whose scaled value the driver answers as a number. */
const NUMBER_SCALED = new Set<number>([C.SQL_SHORT, C.SQL_LONG]);

/** One cell of `column` as the contract's value: see the module's docblock for each type. */
function cellOf(cell: unknown, column: FirebirdColumn | undefined): unknown {
  if (cell === null || column === undefined) return cell;
  if (typeof cell === "number" && NUMBER_SCALED.has(column.type) && column.scale < 0) {
    return cell.toFixed(-column.scale);
  }
  if (!(cell instanceof Date)) return cell;
  switch (column.type) {
    case C.SQL_TYPE_DATE:
      return wallDate(cell);
    case C.SQL_TYPE_TIME:
      return wallTime(cell);
    case C.SQL_TIMESTAMP:
      return `${wallDate(cell)} ${wallTime(cell)}`;
    case C.SQL_TIME_TZ:
    case C.SQL_TIME_TZ_EX:
      return `${utcTime(cell)} +00:00`;
    default:
      return cell;
  }
}

/** One fetched row, its BLOBs read, as the contract's cells under the statement's `output`, each exact. */
export function cellsOf(row: readonly unknown[], output: readonly FirebirdColumn[]): unknown[] {
  return row.map((cell, index) => cellOf(cell, output[index]));
}
