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
 * Whether `made` and `now` are one row by every column of `fields` that says which row it is: the UPDATE's key, which
 * need not be the row's own, beside a column called exactly `id`, and every `*_id` where there is no `id`. Where the key
 * or the `id` holds no value, only the whole row tells it from another.
 *
 * One case stays open: a table whose only `*_id` column is not its own key, such as sessions read as `user_id, device`.
 * Another row under the same `user_id` counts as the same row here.
 */
export function sameKeyedRow(made: Row, now: Row, fields: readonly string[]): boolean {
  const key = keyColumnOf(fields);
  if (key === undefined) return sameRow(made, now);
  const own = fields.find((field) => field.toLowerCase() === "id");
  if ([key, own ?? key].some((name) => (now[name] ?? null) === null)) return sameRow(made, now);
  const identity = own === undefined ? fields.filter((field) => field.toLowerCase().endsWith("_id")) : [key, own];
  return identity.every((name) => sameCell(made[name], now[name]));
}

/**
 * Whether an edit of `column` made on the row `made` is still an edit of `now`, the row at its place in a result of
 * `fields`: the two are one row (`sameKeyedRow`) and hold the same value in the edited cell. Another column may have
 * moved between two reads, as a `last_seen` does.
 */
export function sameEditedRow(made: Row, now: Row, column: string, fields: readonly string[]): boolean {
  return sameKeyedRow(made, now, fields) && sameCell(made[column], now[column]);
}
