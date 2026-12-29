/**
 * The body a browser holds of a provider package's page (`packageBody`) and its rows (`packageBodyRows`), built by the
 * real body builder of the editor's page (`packagePageBody` in src/lib/api/editor-query.ts) and passed through the JSON
 * text a route answers, as `fetch` hands them, beside the cell values of ./package-cell-values, which it answers too, so a repository test
 * reads both from one module. The module imports nothing of Bun.
 */
import type { Column, ResultSource } from "@libredb/provider-sdk/calls";
import { packagePageBody } from "@/lib/api/editor-query";
import { type ReadPage, VALUE_ROWS, type ValueRows } from "@/lib/api/page-rows";
import type { PageRecord } from "@/lib/provider-host/core/console";

export * from "./package-cell-values";

/** A page record holding `rows`, every row the package answered, released by no one. */
function pageRecord(rows: readonly (readonly unknown[])[]): PageRecord {
  return {
    kind: "page",
    page: { rows, bytes: 0, end: "done" },
    resultCount: 1,
    rowCount: rows.length,
    pageApplied: false,
    executionTimeMs: 1,
    warnings: [],
    release: () => {},
  };
}

/** The page `record` holds as values, read of a result of `columns`, as its answer reads it. */
export function valuePage(record: PageRecord, columns: readonly Column[]): ReadPage<ValueRows> {
  return { columns, rows: VALUE_ROWS.reading({ columns } as ResultSource, Infinity).rows(record) };
}

/**
 * The body a browser holds of a provider package's page of `rows` under `columns`: the real editor page body, through
 * the JSON text the route answers.
 */
export function packageBody(
  columns: readonly Column[],
  rows: readonly (readonly unknown[])[],
): Record<string, unknown> {
  const record = pageRecord(rows);
  const { body } = packagePageBody(
    record,
    valuePage(record, columns),
    { limit: rows.length, offset: 0, holds: rows.length, nextPage: false },
    "code-only",
    { type: undefined, forms: [] },
    "/api/db/query",
  );
  return JSON.parse(JSON.stringify(body)) as Record<string, unknown>;
}

/** The rows a browser holds of a provider package's page of `rows` under `columns` (`packageBody`'s `rows`). */
export function packageBodyRows(
  columns: readonly Column[],
  rows: readonly (readonly unknown[])[],
): Record<string, unknown>[] {
  return packageBody(columns, rows).rows as Record<string, unknown>[];
}
