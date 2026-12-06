/**
 * Snowflake's own SQL writing functions for the result export, which its manifest names and the record's function
 * table serves: the SQL INSERT export's typed literal (`snowflakeLiteral`, at `sqlWriting.export.typedLiteral`) and a
 * VECTOR column's declaration from its first value (`snowflakeDeclareFromSample`, at
 * `sqlWriting.export.declareFromSample`). Studio calls each on its server only. Ported from Studio's legacy writers
 * (`snowflakeLiteral` and `snowflakeVectorDeclaration` in src/lib/db/providers/sql/snowflake/typed-literals.ts, and
 * `SNOWFLAKE_DECLARE_FROM_SAMPLE` in src/lib/db/providers/sql/snowflake/sql-writing.ts, at fd6431523) with their
 * answers unchanged.
 */
import type { DeclareFromSampleFunction, TypedLiteralAnswer, TypedLiteralFunction } from "@libredb/provider-sdk/calls";
import { literalDoubleAndBackslash } from "@libredb/provider-sdk/sql";

function isByte(value: unknown): boolean {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 255;
}

/** Whether `value` is binary: a `Uint8Array`, or the JSON a `Buffer` serializes to. */
function isBytes(value: unknown): boolean {
  if (value instanceof Uint8Array) return true;
  if (value === null || typeof value !== "object") return false;
  const candidate = value as { type?: unknown; data?: unknown };
  return candidate.type === "Buffer" && Array.isArray(candidate.data) && candidate.data.every(isByte);
}

/** The word of a number JSON cannot carry, or the number itself. */
function finiteOrWord(value: number): number | string {
  if (Number.isFinite(value)) return value;
  if (Number.isNaN(value)) return "NaN";
  return value > 0 ? "Infinity" : "-Infinity";
}

/** `value` rebuilt as something `JSON.stringify` cannot throw on, a cycle named. */
function jsonSafe(value: unknown, ancestors: readonly object[]): unknown {
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "number") return finiteOrWord(value);
  if (value === null || typeof value !== "object") return value;
  const custom = (value as { toJSON?: unknown }).toJSON;
  if (typeof custom === "function") return jsonSafe((custom as () => unknown).call(value), ancestors);
  if (ancestors.includes(value)) return "[Circular]";
  const inside = [...ancestors, value];
  if (Array.isArray(value)) return value.map((item) => jsonSafe(item, inside));
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) out[key] = jsonSafe(item, inside);
  return out;
}

/** `value` as compact JSON text, for a value that may hold anything. */
function jsonText(value: unknown): string {
  return JSON.stringify(jsonSafe(value, []));
}

/** The semi-structured types, each written through `PARSE_JSON`; a structured spelling of one is also cast. */
const SNOWFLAKE_SEMI_STRUCTURED = /^(VARIANT|OBJECT|ARRAY|MAP)$/;
/**
 * A declared type a cast may name: a type name and an argument list of names, digits, commas, spaces and parentheses.
 * The declaration is data, so nothing that could close a literal, start a comment or end the statement passes.
 */
const SNOWFLAKE_CAST_TYPE = /^[A-Z_]+\([A-Z0-9_, ()]*\)$/i;
/** One element of a VECTOR's text: a number, or a non-finite word, which only a FLOAT vector holds. */
const SNOWFLAKE_VECTOR_ELEMENT = /^-?(?:(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?|inf|infinity|nan)$/i;
/** A NUMBER text written bare, and a DECFLOAT text quoted and cast, as the decoder hands over its exact text. */
const SNOWFLAKE_NUMERIC_TEXT = /^-?\d+(\.\d+)?(e[+-]?\d+)?$/i;
/** How much of a declared type name a refusal quotes; every name Snowflake prints is far shorter. */
const TYPE_NAME_CHARS = 1_000;

/**
 * The decoder's text for each temporal type, its conversion function, and its mask without the fraction. A year has at
 * least four digits and a `-` before year 0 (SF-008), as the decoder writes any year Snowflake stores.
 */
const SNOWFLAKE_TEMPORAL: Readonly<Record<string, { shape: RegExp; convert: string; mask: string; zoned: boolean }>> = {
  DATE: { shape: /^-?\d{4,}-\d{2}-\d{2}$/, convert: "TO_DATE", mask: "YYYY-MM-DD", zoned: false },
  TIME: { shape: /^\d{2}:\d{2}:\d{2}(?:\.(\d{1,9}))?$/, convert: "TO_TIME", mask: "HH24:MI:SS", zoned: false },
  TIMESTAMP_NTZ: {
    shape: /^-?\d{4,}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.(\d{1,9}))?$/,
    convert: "TO_TIMESTAMP_NTZ",
    mask: "YYYY-MM-DD HH24:MI:SS",
    zoned: false,
  },
  TIMESTAMP_LTZ: {
    shape: /^-?\d{4,}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.(\d{1,9}))?[+-]\d{2}:\d{2}$/,
    convert: "TO_TIMESTAMP_LTZ",
    mask: "YYYY-MM-DD HH24:MI:SS",
    zoned: true,
  },
  TIMESTAMP_TZ: {
    shape: /^-?\d{4,}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.(\d{1,9}))?[+-]\d{2}:\d{2}$/,
    convert: "TO_TIMESTAMP_TZ",
    mask: "YYYY-MM-DD HH24:MI:SS",
    zoned: true,
  },
};

/** A year before 1, as the decoder writes it: a `-` and the year's digits. */
const SNOWFLAKE_YEAR_BEFORE_ONE = /^-(\d+)/;
/** The years of one era of the proleptic Gregorian calendar, which repeats exactly after it, and its days. */
const YEARS_PER_ERA = BigInt(400);
const DAYS_PER_ERA = BigInt(146_097);

/**
 * A declared type name as a refusal quotes it: the type is the server's own text, so everything outside printable
 * ASCII is replaced, as Studio replaces it in the skipped row's comment, and it is cut to a bound, so the sentence is
 * one Studio admits.
 */
function quotedName(name: string): string {
  const printable = name.replace(/[^\x20-\x7e]/g, "?");
  return printable.length > TYPE_NAME_CHARS ? `${printable.slice(0, TYPE_NAME_CHARS)}...` : printable;
}

/**
 * A temporal cell through its `TO_*` function and mask. The mask reads a year of any length but not a sign (measured on
 * the trial on 2026-10-14: `TO_DATE('252026-01-01', 'YYYY-MM-DD')` is read, `'-0002-06-01'` is refused with 100097, and
 * a cast refuses a timestamp before year 1 with 100035), so a year before 1 is written as many whole 400-year eras later
 * as bring it to 0 or after, and moved back by the eras' exact day count with `DATEADD(DAY, ...)`, which keeps the clock
 * and the offset (`DATEADD(YEAR, ...)` moves a February 29 to the 28th). An LTZ cell, a UTC instant, is moved as a
 * TIMESTAMP_TZ at `+00:00` and cast back, so the session's zone never takes part.
 */
function snowflakeTemporalLiteral(text: string, convert: string, mask: string): string {
  const before = SNOWFLAKE_YEAR_BEFORE_ONE.exec(text);
  if (before === null) return `${convert}(${literalDoubleAndBackslash(text)}, '${mask}')`;
  const year = BigInt(before[1]);
  const eras = (year + YEARS_PER_ERA - BigInt(1)) / YEARS_PER_ERA;
  const shifted = `${(eras * YEARS_PER_ERA - year).toString().padStart(4, "0")}${text.slice(before[0].length)}`;
  const ltz = convert === "TO_TIMESTAMP_LTZ";
  const converted = `${ltz ? "TO_TIMESTAMP_TZ" : convert}(${literalDoubleAndBackslash(shifted)}, '${mask}')`;
  return `DATEADD(DAY, -${eras * DAYS_PER_ERA}, ${converted})${ltz ? "::TIMESTAMP_LTZ" : ""}`;
}

/**
 * The VECTOR type a cell's own text spells, for a column whose result metadata carries no dimension, as the trial's
 * did: as many elements as the value holds, FLOAT when any is not an integer, else INT; undefined where the text is not
 * an array of numbers.
 */
function snowflakeVectorType(text: string): string | undefined {
  const inner = /^\s*\[([\s\S]*)\]\s*$/.exec(text)?.[1];
  const elements = inner === undefined ? [] : inner.split(",").map((element) => element.trim());
  if (elements.length === 0 || !elements.every((element) => SNOWFLAKE_VECTOR_ELEMENT.test(element))) return undefined;
  const float = elements.some((element) => !/^-?\d+$/.test(element));
  return `VECTOR(${float ? "FLOAT" : "INT"}, ${elements.length})`;
}

/**
 * A Snowflake cell by its declared type, in the catalog spelling the provider's decoder reports.
 *
 * A semi-structured, structured or VECTOR cell is `PARSE_JSON` of its JSON text, which `INSERT ... VALUES` refuses, so
 * the export writes Snowflake's rows as `INSERT ... SELECT`; a VECTOR or a structured type is cast to its declaration,
 * and a VECTOR without its dimension to the type its value spells. A date, a time or a timestamp goes through its `TO_*`
 * function with a mask matching the decoder's text, the fraction digits as the text carries them, so no account input
 * format moves the value, and a year before 1 through `snowflakeTemporalLiteral`'s era shift; a cell not in that text
 * is refused rather than left to an input format.
 */
function snowflakeValue(value: unknown, declared: string, scalar: (value: unknown) => string): TypedLiteralAnswer {
  const spelled = declared.trim().replace(/\s+/g, " ");
  const name = spelled.split("(")[0].trim().toUpperCase();
  const structured = spelled.includes("(");
  if (SNOWFLAKE_SEMI_STRUCTURED.test(name) || name === "VECTOR") {
    const text = typeof value === "string" ? value : jsonText(value);
    const parsed = `PARSE_JSON(${literalDoubleAndBackslash(text)})`;
    if (!structured) {
      if (name !== "VECTOR") return parsed;
      const vector = snowflakeVectorType(text);
      return vector === undefined
        ? { unwritable: "a VECTOR whose value is not an array of numbers" }
        : `${parsed}::${vector}`;
    }
    if (!SNOWFLAKE_CAST_TYPE.test(spelled))
      return { unwritable: `a ${quotedName(name)} whose declared type is not a type` };
    return `${parsed}::${spelled}`;
  }
  const temporal = Object.hasOwn(SNOWFLAKE_TEMPORAL, name) ? SNOWFLAKE_TEMPORAL[name] : undefined;
  if (temporal !== undefined) {
    const match = typeof value === "string" ? temporal.shape.exec(value) : null;
    if (match === null) return { unwritable: `a ${name} that is not in the form Studio reads` };
    const fraction = match[1] === undefined ? "" : `.FF${match[1].length}`;
    const mask = `${temporal.mask}${fraction}${temporal.zoned ? "TZH:TZM" : ""}`;
    return snowflakeTemporalLiteral(value as string, temporal.convert, mask);
  }
  if (name === "NUMBER" && typeof value === "string") {
    return SNOWFLAKE_NUMERIC_TEXT.test(value) ? value : scalar(value);
  }
  // A bare numeric literal is a NUMBER or a FLOAT before it is a DECFLOAT, which Snowflake's own numeric-types page warns
  // about: replayed on 2026-10-14, `1.23e40` came back `1.22999999999999995e40`, `-4.2e-5432` came back 0 and `1e16384`
  // failed as `TO_DECFLOAT(inf)`. A quoted text cast to DECFLOAT is parsed by DECFLOAT itself, exactly.
  if (name === "DECFLOAT" && typeof value === "string") {
    return SNOWFLAKE_NUMERIC_TEXT.test(value) ? `${literalDoubleAndBackslash(value)}::DECFLOAT` : scalar(value);
  }
  return null;
}

/** Snowflake's typed literal: every declared cell but bytes, which the generic writer spells with its binary literal. */
export const snowflakeLiteral: TypedLiteralFunction = (value, declared, scalar) =>
  declared === null || isBytes(value) ? null : snowflakeValue(value, declared, scalar);

/**
 * A Snowflake VECTOR column's declaration from its first value; null for every other declared type, which Studio's
 * bare-name completion declares.
 *
 * Snowflake reports a VECTOR result column as `vector` with no element type and no dimension, and `CREATE TABLE t (v
 * VECTOR)` is a syntax error (001003), so the declaration is the one the first non-null cell spells, as the SQL INSERT
 * export casts each cell. Every cell of a VECTOR column has the same element type and dimension, so one cell decides. A
 * column with no value to read, or whose value is not an array of numbers, is declared `ARRAY`, which holds the NULLs
 * the file inserts and is the semi-structured type the cell's JSON text belongs to.
 */
export const snowflakeDeclareFromSample: DeclareFromSampleFunction = (declared, sample) => {
  if (declared.trim().toUpperCase() !== "VECTOR") return null;
  if (sample === undefined) return "ARRAY";
  return snowflakeVectorType(typeof sample === "string" ? sample : jsonText(sample)) ?? "ARRAY";
};
