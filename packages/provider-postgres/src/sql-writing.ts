/**
 * PostgreSQL's typed literal for the SQL INSERT export (`postgresLiteral`, which the manifest names at
 * `sqlWriting.export.typedLiteral` and the record's function table serves): the cells that need their column's
 * declared type to be written back as something PostgreSQL reads. Studio calls it on its server only, once per cell
 * that is not null, handed the cell, its column's declared type or null, and Studio's generic writer; an answer of null
 * leaves the cell to that writer. Ported from Studio's legacy writer (src/lib/db/providers/sql/postgres-typed-literals.ts
 * at 704cd08d5) with its answers unchanged; the helpers it read from Studio's export module are written here.
 */
import type { TypedLiteralFunction } from "@libredb/provider-sdk/calls";
import { binaryText, literalStandard } from "@libredb/provider-sdk/sql";

/** A declared type with its case and inner runs of spaces normalized, since both are engine output. */
function normalized(declared: string | null): string {
  return declared?.trim().toLowerCase().replace(/\s+/g, " ") ?? "";
}

function isByte(value: unknown): boolean {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 255;
}

/** `value` as its bytes, a `Uint8Array` or the JSON a `Buffer` serializes to, or undefined when it is neither. */
function asBytes(value: unknown): Uint8Array | undefined {
  if (value instanceof Uint8Array) return value;
  if (value === null || typeof value !== "object") return undefined;
  const candidate = value as { type?: unknown; data?: unknown };
  if (candidate.type !== "Buffer" || !Array.isArray(candidate.data)) return undefined;
  if (!candidate.data.every(isByte)) return undefined;
  return Uint8Array.from(candidate.data as number[]);
}

/** A plain object: what JSON makes of a record, and not an array or a byte container. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) && asBytes(value) === undefined;
}

/** The word of a number JSON cannot carry, or the number itself. */
function finiteOrWord(value: number): number | string {
  if (Number.isFinite(value)) return value;
  if (Number.isNaN(value)) return "NaN";
  return value > 0 ? "Infinity" : "-Infinity";
}

/**
 * `value` rebuilt as something `JSON.stringify` cannot throw on: a bigint as its digits, a non-finite number as its
 * word, a `toJSON` honoured first, and a value inside itself as `[Circular]`, `ancestors` being the containers it sits
 * inside.
 */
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
 * The parts `pg` (through `postgres-interval`) splits an interval into, each of which is also a unit PostgreSQL's
 * interval input reads: measured on 18.6, `'-1 years -2 months 3 days -1 seconds -500 milliseconds'::interval` answers
 * `-1 years -2 mons +3 days -00:00:01.5`, and a fractional `1.5 milliseconds` keeps its microseconds.
 */
const INTERVAL_PARTS = ["years", "months", "days", "hours", "minutes", "seconds", "milliseconds"] as const;

/**
 * An interval object as PostgreSQL interval text, or undefined when it is not one. JSON drops a zero part, so a zero
 * interval arrives as `{}` and is `0 seconds`. Anything with a key outside the parts, or a part that is not a finite
 * number, is not an interval this module recognizes and falls back to the generic writer.
 */
function pgIntervalText(value: Record<string, unknown>): string | undefined {
  const parts: string[] = [];
  for (const [key, amount] of Object.entries(value)) {
    if (!(INTERVAL_PARTS as readonly string[]).includes(key)) return undefined;
    if (typeof amount !== "number" || !Number.isFinite(amount)) return undefined;
    parts.push(`${amount} ${key}`);
  }
  return parts.length === 0 ? "0 seconds" : parts.join(" ");
}

/** A finite number, which is all a geometric coordinate can be. */
function isCoordinate(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/**
 * The two geometric types `pg` parses into objects, `point` as `{x, y}` and `circle` as `{x, y, radius}`, back in
 * their input syntax. The other geometric types arrive as the engine's own text and need nothing.
 */
function pgGeometryText(value: Record<string, unknown>, base: string): string | undefined {
  const { x, y, radius } = value;
  if (!isCoordinate(x) || !isCoordinate(y)) return undefined;
  if (base === "point") return `(${x},${y})`;
  return base === "circle" && isCoordinate(radius) ? `<(${x},${y}),${radius}>` : undefined;
}

/** A Postgres value in the text form its type's input function reads, for an array element. */
function pgElementText(value: unknown, base: string): string {
  if (typeof value === "string") return value;
  const bytes = asBytes(value);
  if (bytes !== undefined) return binaryText(bytes);
  if (isRecord(value)) {
    const text = base === "interval" ? pgIntervalText(value) : pgGeometryText(value, base);
    if (text !== undefined) return text;
  }
  // A number, a boolean, a JSON document: `jsonText` spells each the way its type reads it (`true`, `1.5`, `{"a":1}`),
  // and it does not throw on a bigint or a cycle.
  return jsonText(value);
}

/**
 * A JS array as the body of a Postgres array literal, `{...}`.
 *
 * Every element is double-quoted with `"` and `\` backslash-escaped, which is the one element form every element
 * type's input accepts, including text that holds a comma, a brace or the word `NULL`; a SQL NULL is the bare `NULL`.
 * A nested JS array is a further dimension (`pg` reports `integer[]` for every dimension count), except for a JSON
 * element type, whose element may itself be a JSON array.
 *
 * A JSON element is written as JSON whatever it holds, a string included: `pg` runs every `json[]`/`jsonb[]` element
 * through `JSON.parse`, so the document `"hello"` arrives as the JS string `hello`, and writing that raw would replay as
 * invalid JSON.
 */
function pgArrayText(values: readonly unknown[], base: string): string {
  const json = base === "json" || base === "jsonb";
  const elements = values.map((element) => {
    if (element === null || element === undefined) return "NULL";
    if (Array.isArray(element) && !json) return pgArrayText(element, base);
    const text = json ? jsonText(element) : pgElementText(element, base);
    return `"${text.replace(/[\\"]/g, "\\$&")}"`;
  });
  return `{${elements.join(",")}}`;
}

/**
 * PostgreSQL's typed literal: an array cell in PostgreSQL's array text, an interval as its units, a point as `(x,y)`
 * and a circle as `<(x,y),r>`, each a quoted literal; null for every other cell.
 *
 * Measured on PostgreSQL 18.6: the `'{...}'` literal replays into `integer[]`, `text[]`, `boolean[]`, `jsonb[]`,
 * `timestamp with time zone[]` and a two-dimensional `integer[]`, and Materialize 26.44.1 takes it where it refused
 * `'[1,2,3]'` with `Specifying array lower bounds is not supported`. It is untyped text, so the column's own type
 * decides the element type, which `ARRAY[...]` would not: an empty `ARRAY[]` needs a cast to parse.
 */
export const postgresLiteral: TypedLiteralFunction = (value, declared) => {
  const type = normalized(declared);
  if (type.endsWith("[]") && Array.isArray(value)) {
    return literalStandard(pgArrayText(value, type.replace(/(\[\])+$/, "")));
  }
  if (!isRecord(value)) return null;
  const text = type === "interval" ? pgIntervalText(value) : pgGeometryText(value, type);
  return text === undefined ? null : literalStandard(text);
};
