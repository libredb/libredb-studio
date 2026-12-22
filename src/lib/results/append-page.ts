import type { QueryResult } from "@/lib/types";

/**
 * The Load More append rule, in one place for its three callers: `executeQuery` in `src/hooks/use-query-execution.ts`,
 * the embedded adapter's `handleLoadMore` in `src/workspace/hooks/use-query-adapter.ts`, and the VS Code extension's
 * results webview reducer.
 *
 * The module imports nothing but types, so the webview can bundle it with no Node, React or Next
 * code behind it.
 */

/** The rows on screen and the shape they are rendered under. */
export type ShownResult = Pick<QueryResult, "rows" | "fields" | "columnTypes" | "vectorColumns">;

/**
 * What a merged page declares per column: the page's own word, and for a field in `kept`, which only the rows on
 * screen name, theirs. Undefined where neither declares anything.
 */
function mergedDeclarations<T>(
  shown: Readonly<Record<string, T>> | undefined,
  page: Readonly<Record<string, T>> | undefined,
  kept: ReadonlySet<string>,
): Record<string, T> | undefined {
  const carried = Object.entries(shown ?? {}).filter(([field]) => kept.has(field));
  return page === undefined && carried.length === 0 ? undefined : { ...Object.fromEntries(carried), ...page };
}

/**
 * The result a page leaves once it is appended to the rows on screen: the rows concatenated, every field either side
 * names, `rowCount` the merged count, and every other key from the newest page. Neither input is changed.
 */
export function appendResultPage(shown: ShownResult, page: QueryResult): QueryResult {
  const rows = [...shown.rows, ...page.rows];
  const named = new Set(page.fields);
  const kept = new Set(shown.fields.filter((field) => !named.has(field)));
  const columnTypes = mergedDeclarations(shown.columnTypes, page.columnTypes, kept);
  // A page that declares no vector column at all keeps the declaration of the rows on screen, which it describes too.
  const vectorColumns =
    page.vectorColumns === undefined
      ? shown.vectorColumns
      : mergedDeclarations(shown.vectorColumns, page.vectorColumns, kept);
  return {
    ...page,
    // EVERY FIELD EITHER SIDE NAMES, THE ROWS' OWN FIRST.
    //
    // Masking, and every surface that draws or writes the rows, reads their columns from this list, so a value whose
    // column is not in it is in the rows with no rule over it. A document engine can derive a page's columns from that
    // page's rows, so two pages of one statement can name different ones, and an empty page often names none at all:
    // an embedded engine answers `... LIMIT 50 OFFSET 100` on a hundred-row table with `rows: 0, fields: []`.
    fields: [...new Set([...shown.fields, ...page.fields])],
    ...(columnTypes !== undefined && { columnTypes }),
    ...(vectorColumns !== undefined && { vectorColumns }),
    rows,
    rowCount: rows.length,
  };
}

/**
 * Whether `next` holds everything `shown` does and only adds to it: every row on screen is the same object at the same
 * place, and every field is still named. `appendResultPage` keeps the row objects on screen, while a run answers new
 * row objects even where their values are equal, so this tells a page from a run by the data alone.
 */
export function onlyAppendsTo(
  shown: Pick<QueryResult, "rows" | "fields">,
  next: Pick<QueryResult, "rows" | "fields">,
): boolean {
  const named = new Set(next.fields);
  return shown.fields.every((field) => named.has(field)) && shown.rows.every((row, index) => next.rows[index] === row);
}
