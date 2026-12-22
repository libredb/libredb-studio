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
