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
 *
 * The words alone stand here, for the grid and the exports. The walk that writes them into rows is the server's
 * (src/lib/api/non-finite-rows.ts): it builds its copies with the SDK's values entry, which no browser code needs.
 */
export type NonFiniteWord = "NaN" | "Infinity" | "-Infinity";

/** The word for a number JSON cannot carry, or `undefined` for a finite one. */
export function nonFiniteWord(value: number): NonFiniteWord | undefined {
  if (Number.isFinite(value)) return undefined;
  if (Number.isNaN(value)) return "NaN";
  return value > 0 ? "Infinity" : "-Infinity";
}

/** Whether `value` is one of the three words, the way a cell that crossed JSON carries it. */
export function isNonFiniteWord(value: unknown): value is NonFiniteWord {
  return value === "NaN" || value === "Infinity" || value === "-Infinity";
}
