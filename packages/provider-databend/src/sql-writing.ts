/**
 * Databend's typed literal for the SQL INSERT export (`databendLiteral`, which the manifest names at
 * `sqlWriting.export.typedLiteral` and the record's function table (./functions) serves): the cells that need their column's
 * declared type to be written back as something Databend reads. Studio calls it on its server only, once per cell that
 * is not null, handed the cell, its column's declared type or null, and Studio's generic writer; an answer of null
 * leaves the cell to that writer. Ported from Studio's legacy writer (`databendLiteral` in
 * src/lib/db/providers/sql/databend/typed-literals.ts at fd6431523) with its answers unchanged; the helpers it read from
 * Studio's export module are written here.
 */
import type { TypedLiteralAnswer, TypedLiteralFunction } from "@libredb/provider-sdk/calls";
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

/** The word of a non-finite number, or the word itself as a cell that crossed JSON carries it; undefined otherwise. */
function floatWord(value: unknown): string | undefined {
  if (typeof value === "number") {
    if (Number.isFinite(value)) return undefined;
    return Number.isNaN(value) ? "NaN" : value > 0 ? "Infinity" : "-Infinity";
  }
  return value === "NaN" || value === "Infinity" || value === "-Infinity" ? value : undefined;
}

/** `value` rebuilt as something `JSON.stringify` cannot throw on, a cycle named. */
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
 * A type's name and its top-level arguments, `Map(String, Int32)` as `Map` and its two, with quoted runs and `()`/`<>`
 * nesting respected; no arguments where `declared` is not such a call.
 */
function parseTypeCall(declared: string): { readonly name: string; readonly args: readonly string[] } {
  const text = declared.trim();
  const at = text.indexOf("(");
  if (at <= 0 || !text.endsWith(")") || !/^[A-Za-z0-9_ ]+$/.test(text.slice(0, at))) return { name: text, args: [] };
  const inner = text.slice(at + 1, -1);
  const args: string[] = [];
  let depth = 0;
  let quote: string | undefined;
  let start = 0;
  for (let index = 0; index < inner.length; index++) {
    const char = inner[index];
    if (quote !== undefined) {
      if (char === quote) quote = undefined;
    } else if (char === "'" || char === '"') quote = char;
    else if (char === "(" || char === "<") depth++;
    else if (char === ")" || char === ">") depth--;
    else if (char === "," && depth === 0) {
      args.push(inner.slice(start, index).trim());
      start = index + 1;
    }
  }
  args.push(inner.slice(start).trim());
  return { name: text.slice(0, at).trim(), args };
}

/** `Nullable(T)` changes nothing about how a `T` is spelled. */
function unwrappedName(declared: string): string {
  let type = parseTypeCall(declared);
  while (type.name === "Nullable" && type.args.length === 1) type = parseTypeCall(type.args[0]);
  return type.name;
}

/** The Databend integer, float and decimal types, each of which M08b inserted as a bare number. */
const DATABEND_NUMBER = /^(U?Int(8|16|32|64)|Float(32|64)|Decimal)$/;
/** A number as Databend prints one and reads one back bare: M08b inserted `1e308` and `-1e-10`. */
const DATABEND_NUMERIC_TEXT = /^-?\d+(\.\d+)?(e[+-]?\d+)?$/i;
/** The types the generic writer's quoted text is the inserted form of: M08b inserted each as a quoted string. */
const DATABEND_QUOTED = /^(String|Date|Timestamp|Timestamp_Tz)$/;
/** A Boolean prints as `1` or `0`; M08b inserted `true` and `false`. */
const DATABEND_BOOLEAN: Readonly<Record<string, string>> = { "1": "true", "0": "false", true: "true", false: "false" };
/** Whole bytes of hex, which is all `binary_output_format` HEX prints and all `unhex` reads. */
const HEX_BYTES = /^(?:[0-9A-Fa-f]{2})*$/;
/** How much of a refused type's name the skipped row's comment carries; every name Databend prints is far shorter. */
const DATABEND_TYPE_NAME_CHARS = 64;

/**
 * A refused type's name as the skipped row's comment carries it. The type is the server's own text, kept verbatim from
 * the wire, so it is cut to a bound and everything outside printable ASCII is replaced: a line break in it would end
 * the comment and put the rest of the type in the file as a statement.
 */
function databendTypeName(name: string): string {
  const printable = name.replace(/[^\x20-\x7e]/g, "?");
  return printable.length > DATABEND_TYPE_NAME_CHARS ? `${printable.slice(0, DATABEND_TYPE_NAME_CHARS)}...` : printable;
}

/**
 * A Databend cell by its declared type, the forms M08b inserted on the pinned image (design 7.2, X01).
 *
 * A Binary cell is hex text, which the generic writer would quote and Databend would read through
 * `binary_input_format` (utf-8 by default) as six characters instead of three bytes, silently; `unhex` reads it back
 * as the bytes. A Variant is JSON text, read back through `parse_json`. A Bitmap prints as the placeholder
 * `<bitmap binary>`, and an Array, a Map or a Tuple prints a bare `NULL` inside it that is not JSON, so those, and every
 * other type the every-type replay has not proven, are refused rather than written in a form that might replay as
 * something else.
 */
function databendValue(value: unknown, declared: string, scalar: (value: unknown) => string): TypedLiteralAnswer {
  const name = unwrappedName(declared);
  if (name === "Binary") {
    if (typeof value !== "string" || !HEX_BYTES.test(value)) return { unwritable: "a Binary that is not hex" };
    return `unhex('${value}')`;
  }
  if (name === "Variant") {
    return `parse_json(${literalDoubleAndBackslash(typeof value === "string" ? value : jsonText(value))})`;
  }
  if (name === "Boolean") {
    return Object.hasOwn(DATABEND_BOOLEAN, String(value)) ? DATABEND_BOOLEAN[String(value)] : scalar(value);
  }
  // The generic writer spells a non-finite number with the engine's `export.nonFinite`.
  const word = name.startsWith("Float") ? floatWord(value) : undefined;
  if (word !== undefined) return scalar(Number(word));
  if (DATABEND_NUMBER.test(name)) {
    return typeof value === "number" || (typeof value === "string" && DATABEND_NUMERIC_TEXT.test(value))
      ? String(value)
      : scalar(value);
  }
  if (DATABEND_QUOTED.test(name)) return scalar(value);
  return { unwritable: `a value of type ${databendTypeName(name)}` };
}

/**
 * Databend's typed literal: every declared cell but bytes from a host, which the generic writer spells with its
 * `export.binaryLiteral`. A Binary cell's hex text through `unhex`, a Variant through `parse_json`, a Boolean given as
 * 1 or 0 as true or false and a number bare; a cell of any other declared type is a skipped row named by its type.
 */
export const databendLiteral: TypedLiteralFunction = (value, declared, scalar) =>
  declared === null || isBytes(value) ? null : databendValue(value, declared, scalar);
