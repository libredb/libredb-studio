/**
 * Apache Spark's typed literal for the SQL INSERT export (`sparkLiteral`, which the manifest names at
 * `sqlWriting.export.typedLiteral` and the record's function table (./functions) serves): the cells that need their column's
 * declared type to be written back as something Spark reads. Studio calls it on its server only, once per cell that is
 * not null, handed the cell, its column's declared type or null, and Studio's generic writer; an answer of null leaves
 * the cell to that writer. Ported from Studio's legacy writer (`sparkLiteral` in
 * src/lib/db/providers/sql/spark/typed-literals.ts at fd6431523) with its answers unchanged; the helpers it read from
 * Studio's export module are written here.
 */
import type { TypedLiteralAnswer, TypedLiteralFunction } from "@libredb/provider-sdk/calls";
import { literalBackslash } from "@libredb/provider-sdk/sql";

/** A declared type with its case and inner runs of spaces normalized, since both are engine output. */
function normalized(declared: string): string {
  return declared.trim().toLowerCase().replace(/\s+/g, " ");
}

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

/**
 * Spark's typed literals for the texts the Spark provider's decoder writes: a date, a timestamp with its `+00:00`, a
 * timestamp without a zone and a time, each checked against that text before it is quoted, so a cell in another form
 * is refused rather than left to Spark's string casts. Strings, booleans, plain numbers and bytes are the generic
 * writer's (the engine's `escapeLiteral` and `export.binaryLiteral`).
 */
const SPARK_TEMPORAL: ReadonlyArray<{ readonly declared: RegExp; readonly keyword: string; readonly shape: RegExp }> = [
  { declared: /^date$/, keyword: "DATE", shape: /^[+-]?\d{4,}-\d{2}-\d{2}$/ },
  {
    declared: /^timestamp$/,
    keyword: "TIMESTAMP_LTZ",
    shape: /^[+-]?\d{4,}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d{1,6})?\+00:00$/,
  },
  {
    declared: /^timestamp_ntz$/,
    keyword: "TIMESTAMP_NTZ",
    shape: /^[+-]?\d{4,}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d{1,6})?$/,
  },
  { declared: /^time(\(\d\))?$/, keyword: "TIME", shape: /^\d{2}:\d{2}:\d{2}(\.\d{1,9})?$/ },
];
const SPARK_DIGITS_TYPE = /^(bigint|decimal\(\d+,\s*-?\d+\))$/;
const SPARK_DIGITS = /^-?\d+(\.\d+)?$/;
const SPARK_ANSI_INTERVAL_TYPE = /^interval (year|month|day|hour|minute|second)( to (month|hour|minute|second))?$/;
/** The ANSI literal the decoder renders: a quoted run of digits, signs, spaces, colons and points, then its fields. */
const SPARK_ANSI_INTERVAL =
  /^INTERVAL '-?\d[\d :.-]*' (YEAR|MONTH|DAY|HOUR|MINUTE|SECOND)( TO (MONTH|HOUR|MINUTE|SECOND))?$/;
const SPARK_NESTED_TYPE = /^(array|map|struct)</;
/** How much of a declared type a refusal quotes; every type Spark prints is far shorter. */
const TYPE_NAME_CHARS = 1_000;

/**
 * A Spark type name with the article it is read with, "an array<int>", "an interval year to month", "a map<...>", for
 * the refusals the skipped-row line quotes; a Spark type name is ASCII, so its first letter decides. The type is the
 * server's own text, so everything outside printable ASCII is replaced, as Studio replaces it in the skipped row's
 * comment, and it is cut to a bound, so the sentence is one Studio admits.
 */
function withArticle(typeName: string): string {
  const printable = typeName.replace(/[^\x20-\x7e]/g, "?");
  const cut = printable.length > TYPE_NAME_CHARS ? `${printable.slice(0, TYPE_NAME_CHARS)}...` : printable;
  return `${/^[aeiou]/i.test(cut) ? "an" : "a"} ${cut}`;
}

/**
 * The type names inside an array, map or struct that FROM_JSON does not read back from the text the decoder writes,
 * each with the words its refused cell is reported in. Spark 4.2.0's JSON reader takes a binary value only as base64,
 * where the decoder writes `\x<hex>`; makes a JSON string under VARIANT a string VARIANT, where the decoder writes a
 * variant's JSON text as a string; and has no reader for a geospatial type (`JacksonParser.scala` at v4.2.0). A CHAR or
 * VARCHAR anywhere in a FROM_JSON schema fails the statement with UNSUPPORTED_CHAR_OR_VARCHAR_AS_STRING. Measured on
 * 4.2.0: the binary cell stored NULL, the variant cell a string, and the CHAR and VARCHAR schemas failed.
 */
const SPARK_NESTED_REFUSALS: ReadonlyMap<string, string> = new Map([
  ["binary", "binary inside (FROM_JSON reads it only as base64)"],
  ["variant", "a VARIANT inside (FROM_JSON would store it as a string)"],
  ["geometry", "a geospatial value inside (FROM_JSON reads none)"],
  ["geography", "a geospatial value inside (FROM_JSON reads none)"],
  ["char", "a CHAR or VARCHAR inside (a FROM_JSON schema takes neither)"],
  ["varchar", "a CHAR or VARCHAR inside (a FROM_JSON schema takes neither)"],
]);
/**
 * FROM_JSON's options. Its default mode, PERMISSIVE, stores NULL for a whole value when one element does not parse (a
 * nested bigint past 2^53, which the decoder writes as digit text, is one); FAILFAST fails the INSERT instead, so no
 * row is stored (measured on 4.2.0).
 */
const SPARK_FROM_JSON_OPTIONS = "MAP('mode', 'FAILFAST')";

/**
 * Why FROM_JSON cannot write a cell of the nested type `type`, or undefined when it can. A word is a type name unless
 * a colon follows it, which makes it a struct field's name, and a backquoted name is skipped whole. Spark refuses a
 * FROM_JSON schema holding a map whose key is not a STRING, at any depth (INVALID_JSON_MAP_KEY_TYPE), and reads a
 * STRING key with a collation (both measured on 4.2.0).
 */
function sparkNestedRefusal(type: string): string | undefined {
  const tokens = type.replace(/`(?:[^`]|``)*`/g, " ").match(/[a-z0-9_]+|[^\sa-z0-9_]/g) ?? [];
  for (const [index, token] of tokens.entries()) {
    if (tokens[index + 1] === ":") continue;
    const refusal = SPARK_NESTED_REFUSALS.get(token);
    if (refusal !== undefined) return refusal;
    if (token !== "map" || tokens[index + 1] !== "<") continue;
    const afterKey = tokens[index + 3];
    if (tokens[index + 2] !== "string" || (afterKey !== "," && afterKey !== "collate")) {
      return "a map whose keys are not strings (FROM_JSON reads none)";
    }
  }
  return undefined;
}

function sparkValue(value: unknown, declared: string): TypedLiteralAnswer {
  const type = normalized(declared);
  for (const temporal of SPARK_TEMPORAL) {
    if (!temporal.declared.test(type)) continue;
    if (typeof value !== "string" || !temporal.shape.test(value)) {
      return { unwritable: `${withArticle(type)} value that is not in the form Studio reads from Spark` };
    }
    return `${temporal.keyword} ${literalBackslash(value)}`;
  }
  if (SPARK_DIGITS_TYPE.test(type)) {
    if (typeof value !== "string") return null;
    // Not quoted instead: Spark's default store assignment (ANSI) refuses a string into a BIGINT or DECIMAL column
    // with CANNOT_SAFELY_CAST (measured on 4.2.0).
    if (!SPARK_DIGITS.test(value)) return { unwritable: `${withArticle(type)} value that is not digit text` };
    return value;
  }
  if (type === "interval") return { unwritable: "a calendar interval (no Spark table column stores one)" };
  if (SPARK_ANSI_INTERVAL_TYPE.test(type)) {
    if (typeof value !== "string" || !SPARK_ANSI_INTERVAL.test(value)) {
      return { unwritable: `${withArticle(type)} value that is not an ANSI interval literal` };
    }
    return value;
  }
  if (type === "variant") {
    if (typeof value !== "string") return { unwritable: "a VARIANT value that is not JSON text" };
    return `PARSE_JSON(${literalBackslash(value)})`;
  }
  if (type.startsWith("geometry") || type.startsWith("geography")) {
    return { unwritable: `${withArticle(type)} value (Studio does not write one back to Spark in this version)` };
  }
  if (SPARK_NESTED_TYPE.test(type)) {
    const refusal = sparkNestedRefusal(type);
    if (refusal !== undefined) return { unwritable: `${withArticle(type)} value with ${refusal}` };
    const json = literalBackslash(jsonText(value));
    return `FROM_JSON(${json}, ${literalBackslash(declared.trim())}, ${SPARK_FROM_JSON_OPTIONS})`;
  }
  return null;
}

/**
 * Spark's typed literal: every declared cell but bytes, which the generic writer spells with the engine's
 * `export.binaryLiteral`. A date, timestamp, timestamp_ntz or time cell as its type keyword before the quoted text, a
 * bigint or decimal cell of digit text unquoted, an ANSI interval as its literal, a variant as PARSE_JSON of its text
 * and an array, map or struct through FROM_JSON in FAILFAST mode; a cell it cannot write back is a skipped row named
 * by its type.
 */
export const sparkLiteral: TypedLiteralFunction = (value, declared) =>
  declared === null || isBytes(value) ? null : sparkValue(value, declared);
