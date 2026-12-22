import type { QueryResult, QueryTab, ResultSource } from "@/lib/types";

/**
 * What a tab's rows were read with, in one place: the statement (`QueryTab.resultQuery`) and the connection and the
 * database it was sent to (`QueryTab.resultSource`). The standalone shell's hooks commit the three beside the rows
 * through `rowsRead`, and read them back to write an edit or to ask for the next page, so neither reaches a table or a
 * database that merely became the open one since.
 */

/** The fields of a tab that hold rows and what they were read with. */
type ReadFields = Required<Pick<QueryTab, "result" | "allRows" | "currentOffset">> &
  Pick<QueryTab, "resultQuery" | "resultSource">;

/** The tab's fields once `result`, read by `statement` from `source`, is on screen; `nextOffset` is the next page's. */
export function rowsRead(
  result: QueryResult,
  statement: string,
  source: ResultSource,
  nextOffset: number = result.rows.length,
): ReadFields {
  return { result, resultQuery: statement, resultSource: source, allRows: result.rows, currentOffset: nextOffset };
}

/** The same fields where a failure takes the place of the rows. */
export const NO_ROWS_READ = {
  result: null,
  resultQuery: undefined,
  resultSource: undefined,
  allRows: undefined,
  currentOffset: 0,
} as const;

export function sameSource(a: ResultSource | undefined, b: ResultSource | undefined): boolean {
  return a?.connection === b?.connection && a?.catalog === b?.catalog;
}

/** Where a request goes now: the open connection, its active database and whether a transaction is open there. */
export interface OpenTarget extends ResultSource {
  readonly transactionActive: boolean;
}

/**
 * Why rows read from `source` cannot be reached through the open connection, whose `connectionReadKey` is `connection`,
 * or undefined where they can. `advice` is what ends it: running the query again reads the rows anew.
 */
export function otherConnectionRefusal(
  source: ResultSource | undefined,
  connection: string,
  advice = "Run the query again.",
): string | undefined {
  if (source?.connection === connection) return undefined;
  return `These rows were read on another connection, or before this connection's settings changed. ${advice}`;
}

/**
 * How a request about rows read from `source` reaches where they were read, or the sentence that refuses it, which ends
 * in `advice` where they were read through another connection.
 *
 * `catalog` is the run option that names their database: absent where it is the active one, whose requests are then
 * what they always were, and null where the rows were read with none named. A transaction lives in one database, so
 * rows of another cannot be reached while it is open.
 */
export function reachSource(
  source: ResultSource | undefined,
  open: OpenTarget,
  advice?: string,
): { readonly refused: string } | { readonly refused?: undefined; readonly catalog?: string | null } {
  const refused = otherConnectionRefusal(source, open.connection, advice);
  if (refused !== undefined) return { refused };
  if (source?.catalog === open.catalog) return {};
  if (open.transactionActive) {
    return {
      refused:
        `The open transaction is in ${open.catalog ?? "the connection's own database"}, and these rows were read in ` +
        `${source?.catalog ?? "the connection's own database"}. Commit or roll it back first.`,
    };
  }
  return { catalog: source?.catalog ?? null };
}
