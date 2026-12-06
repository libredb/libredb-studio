/**
 * Trino's typed literal for the SQL INSERT export (`trinoLiteral`, which the manifest names at
 * `sqlWriting.export.typedLiteral` and the record's function table serves). Studio calls it on its server only, handed a
 * cell, its column's declared type or null, and Studio's generic writer, and asks it first for each element inside an
 * array, map or row too, which the manifest's composite literal forms write; an answer of null leaves the value to
 * those forms or the generic writer. Ported from Studio's legacy writer (`trinoValue` in
 * src/lib/db/providers/sql/trino/typed-literals.ts at 543ead32f) with its answers unchanged: its scalar forms, and the
 * refusal of a container cell whose value is not the container's kind; the containers themselves are the manifest's
 * forms.
 */
import type { TypedLiteralFunction } from "@libredb/provider-sdk/calls";
import { literalStandard } from "@libredb/provider-sdk/sql";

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

/** A plain object: what JSON makes of a record, and not an array or a byte container. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) && !isBytes(value);
}

/** The word of a non-finite number, or the word itself as a cell that crossed JSON carries it; undefined otherwise. */
function floatWord(value: unknown): string | undefined {
  if (typeof value === "number") {
    if (Number.isFinite(value)) return undefined;
    return Number.isNaN(value) ? "NaN" : value > 0 ? "Infinity" : "-Infinity";
  }
  return value === "NaN" || value === "Infinity" || value === "-Infinity" ? value : undefined;
}

const NUMERIC_TEXT = /^-?\d+(\.\d+)?$/;

/** A number, or the text of one (how a JSON result keeps a wide integer's digits), written bare. */
function bareNumber(value: unknown): string | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return typeof value === "string" && NUMERIC_TEXT.test(value) ? value : undefined;
}

/** The finite numbers, a bigint and a non-finite as their words, a cycle named, for a value written as JSON text. */
function jsonSafe(value: unknown, ancestors: readonly object[]): unknown {
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "number") return floatWord(value) ?? value;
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
 * The number of top-level comma-separated arguments of `name(args)`, with quoted runs and `()`/`<>` nesting respected,
 * and the name; zero arguments where `declared` is not such a call.
 */
function typeCall(declared: string): { readonly name: string; readonly args: number } {
  const text = declared.trim();
  const at = text.indexOf("(");
  if (at <= 0 || !text.endsWith(")") || !/^[A-Za-z0-9_ ]+$/.test(text.slice(0, at))) return { name: text, args: 0 };
  const inner = text.slice(at + 1, -1);
  let args = 1;
  let depth = 0;
  let quote: string | undefined;
  for (const char of inner) {
    if (quote !== undefined) {
      if (char === quote) quote = undefined;
    } else if (char === "'" || char === '"') quote = char;
    else if (char === "(" || char === "<") depth++;
    else if (char === ")" || char === ">") depth--;
    else if (char === "," && depth === 0) args++;
  }
  return { name: text.slice(0, at).trim().toLowerCase(), args };
}

/** The Trino types that read a bare number, the wide integers included. */
const TRINO_BARE_NUMBER = /^(tinyint|smallint|integer|int|bigint|double)$/;

/**
 * The Trino types written as `<KEYWORD> '<text>'`, the type-prefixed literal Trino reads for each. A quoted string
 * alone is a `varchar`, and INSERT does not coerce a `varchar` into any of these. The keyword comes from this table,
 * never from the declared text.
 */
const TRINO_KEYWORD: ReadonlyArray<readonly [RegExp, string]> = [
  [/^decimal(\(.*\))?$/, "DECIMAL"],
  [/^real$/, "REAL"],
  [/^date$/, "DATE"],
  [/^timestamp(\(\d+\))?( with time zone)?$/, "TIMESTAMP"],
  [/^time(\(\d+\))?( with time zone)?$/, "TIME"],
  [/^json$/, "JSON"],
  [/^uuid$/, "UUID"],
  [/^ipaddress$/, "IPADDRESS"],
];

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

/** The base64 text a `varbinary` crosses Trino's JSON wire as, as its hex digits. */
function base64Hex(text: string): string {
  return Buffer.from(text, "base64").toString("hex");
}

/**
 * Trino's typed literal. A container cell whose value is not the container's kind is refused, so its row is skipped
 * (an array that is not a list, a map that is not an object, a row that is not a list of its declared length), and a
 * container of the right kind is left to the manifest's forms. A scalar is written by its declared type: a `double` or
 * `real` NaN or infinity as a typed word, a number type bare, a `varbinary`'s base64 text as `X'<hex>'`, and a decimal,
 * real, date, timestamp, time, json, uuid or ipaddress cell as its keyword before the quoted text; null for every
 * other value.
 *
 * Trino's INSERT coerces almost nothing from a quoted string: measured on 483, a `bigint`, `decimal`, `date`,
 * `timestamp`, `json`, `array`, `map`, `uuid`, `varbinary` and `row` each answered `Insert query has mismatched column
 * types`. Trino's JSON wire format answers a `varbinary` as base64, a `row` as a JSON array, a `map` as an object and a
 * `json` column as its text, and those are the shapes read here.
 */
export const trinoLiteral: TypedLiteralFunction = (value, declared, scalar) => {
  if (declared === null) return null;
  const call = typeCall(declared);
  if (call.name === "array" && call.args === 1) {
    return Array.isArray(value) ? null : { unwritable: "an array that is not a list" };
  }
  if (call.name === "map" && call.args === 2)
    return isRecord(value) ? null : { unwritable: "a map that is not an object" };
  if (call.name === "row" && call.args > 0) {
    // Measured on Trino 483: `ROW(7, 'x')` goes into a `row(a integer, b varchar)` column by position.
    return Array.isArray(value) && value.length === call.args
      ? null
      : { unwritable: "a row that does not have its declared fields" };
  }
  const lower = normalized(declared);
  // Measured on Trino 483: `DOUBLE 'NaN'`, `DOUBLE 'Infinity'` and `DOUBLE '-Infinity'` replay into a `double` column,
  // and `REAL 'NaN'` into a `real` one, where the quoted word alone is a `varchar` the INSERT refuses.
  const word = lower === "double" || lower === "real" ? floatWord(value) : undefined;
  if (word !== undefined) return `${lower.toUpperCase()} '${word}'`;
  if (TRINO_BARE_NUMBER.test(lower)) return bareNumber(value) ?? scalar(value);
  if (lower === "varbinary" && typeof value === "string" && BASE64.test(value)) return `X'${base64Hex(value)}'`;
  const keyword = TRINO_KEYWORD.find(([pattern]) => pattern.test(lower))?.[1];
  if (keyword === undefined) return null;
  return `${keyword} ${literalStandard(typeof value === "string" ? value : jsonText(value))}`;
};
