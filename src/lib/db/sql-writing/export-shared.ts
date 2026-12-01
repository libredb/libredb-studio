/**
 * The engine-neutral helpers the result export's SQL forms share across engines: reading
 * a binary cell, writing a value as JSON text, the binary literal forms and the byte text
 * they cut their hex from, and the parsers the typed-literal grammars read a declared type
 * with. The binary literal forms and `binaryText` are the SDK's shared SQL writing functions
 * (`@libredb/provider-sdk/sql`), re-exported here by name.
 *
 * A leaf beside `./shared`: it takes values from the SDK's SQL entry and the non-finite words
 * alone, and types beside them, and nothing from the export path or any registry, so an
 * engine's own SQL writing module can import it first in a fresh process (spec 5.3).
 */
import { isNonFiniteWord, nonFiniteWord, type NonFiniteWord } from "@/lib/non-finite";

/**
 * A cell the dialect has no literal for: a composite whose value does not have the shape
 * its declared type says (a tuple of the wrong length, a scalar where a list belongs).
 * Thrown rather than written in the generic form, because that form is exactly what the
 * engine refuses on replay, and one refused statement stops the whole file; the caller
 * skips the row with a comment instead.
 */
export class UnwritableValue extends Error {}

function isByte(value: unknown): boolean {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 255;
}

/**
 * `value` as its bytes, or `undefined` when it is not a binary value.
 *
 * Two shapes, because two paths reach the grid: the HTTP path hands the JSON that
 * a `Buffer` serialized to, and the embeddable shell
 * (`src/workspace/StudioWorkspace.tsx`) hands the live object the host passed in.
 * A real `Buffer` IS a `Uint8Array`, so one check covers both live forms.
 *
 * Every element is checked rather than the first, because the whole point of the
 * shape test is that a user's own document may carry a `type` field: a row of
 * `{type: "Buffer", data: [1, "two"]}` is a document, and turning it into bytes
 * would lose it as surely as the defect this fixes.
 */
export function asBytes(value: unknown): Uint8Array | undefined {
  if (value instanceof Uint8Array) return value;
  if (value === null || typeof value !== "object") return undefined;
  const candidate = value as { type?: unknown; data?: unknown };
  if (candidate.type !== "Buffer" || !Array.isArray(candidate.data)) return undefined;
  if (!candidate.data.every(isByte)) return undefined;
  return Uint8Array.from(candidate.data as number[]);
}

/** What stands in for a value that contains itself. */
const CIRCULAR_PLACEHOLDER = "[Circular]";

/**
 * `value` rebuilt as something `JSON.stringify` cannot throw on.
 *
 * `ancestors` is the chain of containers this value sits INSIDE, not every container
 * already seen: the same object referenced twice under different keys is ordinary in
 * a result set, and reporting it as a cycle would corrupt the second copy.
 *
 * `toJSON` is honoured first and its result walked, which is how `JSON.stringify`
 * itself treats a `Date` or a BSON value — dropping it would turn a timestamp into
 * `{}`.
 */
function jsonSafe(value: unknown, ancestors: readonly object[]): unknown {
  if (typeof value === "bigint") return value.toString();
  // Not a throw but a silent change: `JSON.stringify` writes NaN and the infinities as
  // `null`, which the file's reader takes for SQL NULL. The word survives instead.
  if (typeof value === "number") return nonFiniteWord(value) ?? value;
  if (value === null || typeof value !== "object") return value;

  const custom = (value as { toJSON?: unknown }).toJSON;
  if (typeof custom === "function") return jsonSafe((custom as () => unknown).call(value), ancestors);

  if (ancestors.includes(value)) return CIRCULAR_PLACEHOLDER;
  const inside = [...ancestors, value];
  if (Array.isArray(value)) return value.map((item) => jsonSafe(item, inside));

  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) out[key] = jsonSafe(item, inside);
  return out;
}

/**
 * `value` as JSON text, for a value that may hold anything: the one JSON serializer the
 * export path uses.
 *
 * `JSON.stringify` THROWS on two values an export can genuinely be handed, and it
 * throws out of the click handler that started the export: no file, no toast, and
 * nothing in the UI to say why. Both arrive through the embeddable shell
 * (`src/workspace/StudioWorkspace.tsx`), where the rows are live JavaScript objects
 * the host passed in rather than a parsed HTTP response:
 *
 * 1. A `BigInt` anywhere inside a value — what `mysql2` with `supportBigNumbers`, a
 *    `bun:sqlite` with safe integers, or a Mongo `Long` can hand back. Written as its
 *    decimal digits in a string, which is lossless as text; a JSON number would not
 *    be past 2^53.
 * 2. A cycle. A document that references itself has no JSON form at all, so the cycle
 *    is named rather than followed, and every acyclic part of the value survives.
 *
 * An export that writes SOMETHING for a value it cannot represent exactly is worth
 * more than one that writes nothing and reports nothing — and a value this rare is
 * better labelled in the file than left to a stack trace in the console.
 *
 * `indent` is passed to `JSON.stringify`, so 0 (the default) is the compact form a
 * CSV cell or a SQL literal wants and 2 is the pretty form the JSON export writes.
 */
export function jsonText(value: unknown, indent = 0): string {
  return JSON.stringify(jsonSafe(value, []), null, indent);
}

export {
  binaryBinaryHex,
  binaryHexToRaw,
  binaryPgBytea,
  binaryStandardHex,
  binaryText,
  binaryTextBackslash,
  binaryUnhex,
  binaryZeroX,
} from "@libredb/provider-sdk/sql";

// The parsers the typed-literal grammars share.

/** A plain object: what JSON makes of a record, and not an array or a byte container. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) && asBytes(value) === undefined;
}

/** A declared type with its case and inner runs of spaces normalized, since both are engine output. */
export function normalized(declared: string | undefined): string {
  return declared?.trim().toLowerCase().replace(/\s+/g, " ") ?? "";
}

/** A ClickHouse type split into its name and its top-level arguments: `Map(String, Int32)`. */
export interface ClickHouseType {
  name: string;
  args: string[];
}

/**
 * The top-level comma-separated arguments of a type's argument list, with single- and
 * double-quoted runs and `()`/`<>` nesting respected (`Enum8('a,b' = 1)`, `STRUCT("a,b"
 * INTEGER)`, `map<int, set<text>>`).
 */
export function splitArguments(text: string): string[] {
  const args: string[] = [];
  let depth = 0;
  let quote: string | undefined;
  let start = 0;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (quote !== undefined) {
      if (char === quote) quote = undefined;
    } else if (char === "'" || char === '"') quote = char;
    else if (char === "(" || char === "<") depth++;
    else if (char === ")" || char === ">") depth--;
    else if (char === "," && depth === 0) {
      args.push(text.slice(start, index).trim());
      start = index + 1;
    }
  }
  args.push(text.slice(start).trim());
  return args;
}

/** `Name(args)` or `name<args>`, split into its name and its top-level arguments. */
export function parseTypeCall(declared: string, open = "(", close = ")"): ClickHouseType {
  const text = declared.trim();
  const at = text.indexOf(open);
  if (at <= 0 || !text.endsWith(close) || !/^[A-Za-z0-9_ ]+$/.test(text.slice(0, at))) return { name: text, args: [] };
  return { name: text.slice(0, at).trim(), args: splitArguments(text.slice(at + 1, -1)) };
}

/**
 * `declared` with the engine's numeric wrapper taken off for as long as the wrapper matches and its capture is a
 * strictly shorter type (docs/providers/CONTRACT.md, clause S-15).
 *
 * A declaration may state any one-group pattern as its wrapper, so matching alone cannot end the loop: a capture as long
 * as the type (`^(.*)$`) would match its own capture forever, and an absent capture is no type at all. Either ends the
 * unwrapping with the type as it stands.
 */
export function unwrappedNumericType(declared: string, wrapper: RegExp): string {
  let type = declared;
  for (let match = wrapper.exec(type); match !== null; match = wrapper.exec(type)) {
    const inner = match[1];
    if (inner === undefined || inner.length >= type.length) break;
    type = inner;
  }
  return type;
}

export const NUMERIC_TEXT = /^-?\d+(\.\d+)?$/;

/** A number, or the text of one (how a JSON result keeps a wide integer's digits), written bare. */
export function bareNumber(value: unknown): string | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return typeof value === "string" && NUMERIC_TEXT.test(value) ? value : undefined;
}

/**
 * NaN or an infinity, as the word it travels as (`src/lib/non-finite.ts`): a number from a
 * host that built its rows itself, or the word a result carried through JSON.
 */
export function floatWord(value: unknown): NonFiniteWord | undefined {
  if (typeof value === "number") return nonFiniteWord(value);
  return isNonFiniteWord(value) ? value : undefined;
}

/**
 * The type names with a space in them that a Trino `row(...)` field can be WITHOUT a field
 * name, so `timestamp(3) with time zone` is not read as a field `timestamp(3)` of type
 * `with time zone`.
 */
const MULTI_WORD_TYPE =
  /^((timestamp|time)(\(\d+\))? with(out)? time zone|double precision|interval (day to second|year to month))$/i;

/** A `name type` field of a Trino `row(...)` or a DuckDB `STRUCT(...)`, its name unquoted. */
export function namedField(arg: string): { name: string; type: string } | undefined {
  if (MULTI_WORD_TYPE.test(arg.trim())) return undefined;
  const match = /^("(?:[^"]|"")*"|[A-Za-z_][A-Za-z0-9_]*)\s+(\S.*)$/.exec(arg);
  if (match === null) return undefined;
  const name = match[1].startsWith('"') ? match[1].slice(1, -1).replace(/""/g, '"') : match[1];
  return { name, type: match[2] };
}
