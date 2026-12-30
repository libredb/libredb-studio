/**
 * The rows of a result with each non-finite number as its word (src/lib/non-finite.ts), as a surface that serialises
 * rows sends them.
 */
import { compactRecord } from "@libredb/provider-sdk/values";
import { nonFiniteWord } from "@/lib/non-finite";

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

/** The rows of a result, ready for `JSON.stringify`. */
export function rowsWithNonFiniteWords(rows: Record<string, unknown>[]): Record<string, unknown>[] {
  return withNonFiniteWords(rows) as Record<string, unknown>[];
}
