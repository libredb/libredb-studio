/**
 * The form an answer holds the rows of its pages in.
 *
 * Whoever runs a statement for a caller names it: records, for a caller in this process that reads them (`VALUE_ROWS`),
 * the VS Code extension's backend, the published library and the reader of a plan among them; or text, for a client the
 * rows are only sent to (`RowAnswer.rows` in ./row-answer.ts). A page of records is kept as values by the host core,
 * under its large-page slot, and one of text is taken from the core batch by batch, so that no page of it ever stands
 * in memory as values.
 */
import type { Column, ResultSource } from "@libredb/provider-sdk/calls";
import { packageRowBytes, packageRows } from "@/lib/api/package-rows";
import { rowsWithNonFiniteWords } from "@/lib/api/non-finite-rows";
import type { PageRecord } from "@/lib/provider-host/core/console";
import type { PageTaker } from "@/lib/provider-host/core/page-budget";
import type { QueryResult } from "@/lib/types";

/** Rows as records keyed by the names of their columns. */
export type ValueRows = QueryResult["rows"];

/** The rows read of one page, from which its answer takes the ones it holds. */
export interface PageRows<Rows> {
  /** How many were read. */
  readonly length: number;
  /**
   * What each of them takes of the bytes a page may hold, from the first, in the form the answer holds them in: records
   * as the host's pump counts them, text no more than that. So a page cut by its JSON texts (./json-texts) may hold a
   * few rows more as text.
   */
  sizes(): Iterable<number>;
  /** The first `count` of them, which the answer holds with `beside` bytes of something else; taken once. */
  first(count: number, beside: number): Rows;
}

/**
 * The columns of the page `record` is of: `columns`, the first result's as the package answered them, and after them the
 * ones the page's rows brought.
 */
export function pageColumns(columns: readonly Column[], { page }: Pick<PageRecord, "page">): readonly Column[] {
  return page.newColumns === undefined ? columns : [...columns, ...page.newColumns];
}

/** What a page was read of: its columns (`pageColumns`) and its rows. */
export interface ReadPage<Rows> {
  readonly columns: readonly Column[];
  readonly rows: PageRows<Rows>;
}

/** One page of a result, while it is read and after. */
export interface PageReading<Rows> {
  /** What takes its rows as they are read (`PageLimits.into`); absent where the page's record keeps them. */
  readonly into?: PageTaker;
  /** Its rows, once the host core answered `record` of it. */
  rows(record: PageRecord): PageRows<Rows>;
}

/** The form an answer holds the rows of its pages in. */
export interface RowForm<Rows> {
  /** Reads a page of `source`, an execute's first result where it has one, of which the answer holds `holds` rows at most. */
  reading(source: ResultSource | undefined, holds: number): PageReading<Rows>;
}

/**
 * Rows as records, each cell in Studio's row form (`packageRows` in ./package-rows) and each non-finite number as its
 * word (`rowsWithNonFiniteWords`).
 */
export const VALUE_ROWS: RowForm<ValueRows> = {
  reading: (source) => ({
    rows: (record) => ({
      length: record.page.rows.length,
      *sizes() {
        for (const cells of record.page.rows) yield packageRowBytes(cells);
      },
      first(count) {
        const fields = pageColumns(source?.columns ?? [], record).map(({ name }) => name);
        return rowsWithNonFiniteWords(
          packageRows(fields, record.page.rows.slice(0, count), { sparseRows: record.sparseRows === true }),
        );
      },
    }),
  }),
};
