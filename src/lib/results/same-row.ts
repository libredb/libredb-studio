import { jsonText } from "@/lib/export/json";
import { engineText } from "@/lib/results/json-texts";

type Row = Readonly<Record<string, unknown>>;

/** Whether two cells hold the same value: a document by the engine's text where one was kept, and by its JSON else. */
function sameCell(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  return (engineText(a) ?? jsonText(a)) === (engineText(b) ?? jsonText(b));
}

/** Whether `b` holds, column by column, what `a` does: the same row object, or the same row read again. */
export function sameRow(a: Row, b: Row): boolean {
  if (a === b) return true;
  const columns = Object.keys(a);
  return (
    columns.length === Object.keys(b).length &&
    columns.every((column) => Object.hasOwn(b, column) && sameCell(a[column], b[column]))
  );
}

/** The column whose value names a result's row in an UPDATE: the first called `id` or `*_id`. Undefined where none is. */
export function keyColumnOf(fields: readonly string[]): string | undefined {
  return fields.find((field) => field.toLowerCase() === "id" || field.toLowerCase().endsWith("_id"));
}

/**
 * Whether an edit of `column` made on the row `made` is still an edit of `now`, the row at its place in a result of
 * `fields`: the two hold the same key and the same value in the edited cell, which is what its UPDATE relies on. Another
 * column may have moved between two reads, as a `last_seen` does. Where the row has no key value, only the whole row
 * tells it from another.
 */
export function sameEditedRow(made: Row, now: Row, column: string, fields: readonly string[]): boolean {
  const key = keyColumnOf(fields);
  if (key === undefined || (now[key] ?? null) === null) return sameRow(made, now);
  return sameCell(made[key], now[key]) && sameCell(made[column], now[column]);
}
