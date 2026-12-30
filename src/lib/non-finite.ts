/**
 * NaN, Infinity and -Infinity in a result, written as words.
 *
 * `JSON.stringify` has no form for the three: it writes each as `null`, with no error,
 * so a value the engine stored arrived in the grid, the exports and the agent's view as
 * SQL NULL. Measured on one shipped engine, `SELECT 'NaN'::float8, 'Infinity'::real,
 * '-infinity'::timestamptz` answered `null` in all three cells of `/api/db/query`, while
 * the engine's own client showed `NaN | Infinity | -infinity`. The drivers are not at fault: a
 * driver reads a float with `parseFloat` and an infinite timestamp as the number, and
 * every other driver that hands back a JavaScript number does the same.
 *
 * So every surface that serialises rows writes such a number as its word, the way a
 * 64-bit integer already travels as its digits in a string. The words are the ones
 * `String(n)` gives, which is also how several engines spell them, and
 * which such an engine reads back from a quoted literal into a float or a timestamp column.
 */
import { compactRecord } from "@libredb/provider-sdk/values";

export type NonFiniteWord = "NaN" | "Infinity" | "-Infinity";

/** The word for a number JSON cannot carry, or `undefined` for a finite one. */
export function nonFiniteWord(value: number): NonFiniteWord | undefined {
  if (Number.isFinite(value)) return undefined;
  if (Number.isNaN(value)) return "NaN";
  return value > 0 ? "Infinity" : "-Infinity";
}

function isPlainObject(value: object): value is Record<string, unknown> {
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * `value` with every non-finite number replaced by its word, inside arrays and plain
 * objects at any depth (a `float8[]`, a document's sub-document).
 *
 * Nothing is written to `value`, and the same reference comes back when there was
 * nothing to replace, so a result with no such number is walked but never copied; when
 * a number is replaced, only the containers on its path are. The walk uses plain `for`
 * and `for...in` loops, so it adds one stack frame per level of nesting and builds a
 * key array only of an object that is copied. A Date, a Buffer or a driver's class
 * instance is left whole, because it serialises through its own `toJSON` and a plain
 * copy would lose that.
 */
export function withNonFiniteWords(value: unknown): unknown {
  if (typeof value === "number") return nonFiniteWord(value) ?? value;
  if (Array.isArray(value)) {
    let copy: unknown[] | undefined;
    for (let index = 0; index < value.length; index++) {
      const item: unknown = value[index];
      const next = withNonFiniteWords(item);
      if (next === item) continue;
      copy ??= value.slice();
      copy[index] = next;
    }
    return copy ?? value;
  }
  if (typeof value !== "object" || value === null || !isPlainObject(value)) return value;
  let entries: [string, unknown][] | undefined;
  let index = 0;
  // A plain object's prototype is Object.prototype or null, neither of which holds an
  // enumerable key, so every key `for...in` visits here is the object's own.
  for (const key in value) {
    const item = value[key];
    const next = withNonFiniteWords(item);
    if (next !== item) {
      entries ??= Object.entries(value);
      entries[index] = [key, next];
    }
    index += 1;
  }
  // Under `compactRecord` a column named `__proto__` stays a column, and one that is a
  // number takes no more memory than in the parsed document.
  return entries === undefined ? value : compactRecord(entries);
}

/** Whether `value` is one of the three words, the way a cell that crossed JSON carries it. */
export function isNonFiniteWord(value: unknown): value is NonFiniteWord {
  return value === "NaN" || value === "Infinity" || value === "-Infinity";
}

/** The rows of a result, ready for `JSON.stringify`. */
export function rowsWithNonFiniteWords(rows: Record<string, unknown>[]): Record<string, unknown>[] {
  return withNonFiniteWords(rows) as Record<string, unknown>[];
}
