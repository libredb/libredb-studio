/**
 * The statements of a script's answer, which POST /api/db/multi-query and POST /api/db/transaction give one shape.
 *
 * Each statement answers a page of its own, at most `PAGE_MAX_BYTES` of rows, and the answer holds them all until the
 * last one ran, so without a bound over them a script of a hundred statements would hold a hundred pages. Between them
 * they hold what one page may, the texts of the newest one's documents included: where the rows of the next statement
 * would pass that, the rows of the earliest ones give way, one statement after another, each keeping its count and
 * saying so. The newest is the script's result, so its rows never do.
 */
import { PAGE_MAX_BYTES } from "@libredb/provider-sdk/calls";
import type { PageSize } from "@/lib/api/editor-query";
import { withoutJsonTexts } from "@/lib/api/json-texts";
import type { JsonCellText, QueryPagination, QueryWarning } from "@/lib/types";

/** Studio's word, on a statement of a script, that the answer goes without its rows. */
const ROWS_GAVE_WAY: QueryWarning = {
  message:
    "This statement ran, but the rows of the statements after it fill what the answer of a script may hold, so its own are not in it. Run it alone to see them.",
};

/** One statement's entry in a script's answer. */
export interface StatementResult {
  readonly index: number;
  readonly sql: string;
  readonly startLine: number;
  readonly status: "success" | "error";
  readonly rows?: Record<string, unknown>[];
  readonly fields?: string[];
  /** The rows the statement returned or changed, which may be more than `rows` holds; `pagination` says whether it is. */
  readonly rowCount?: number;
  /** The page `rows` is: the request's for the last statement, the first rows for any other. A script has no next page. */
  readonly pagination?: QueryPagination;
  readonly executionTime: number;
  readonly error?: string;
  /**
   * The two additive channels #273 gave the shared result, carried per statement
   * because that is where they are attributable: a notice belongs to the run that
   * produced it, and a declared type describes that run's own projection. Absent
   * when the engine reported none, never empty: the grid decides whether to
   * render anything from the field's presence alone (#285).
   */
  readonly warnings?: readonly QueryWarning[];
  readonly columnTypes?: Record<string, string>;
  /** The texts of its rows' JSON documents (`QueryResult.jsonTexts`), which the answer states in its main result alone. */
  readonly jsonTexts?: readonly JsonCellText[];
}

/** The entry of a statement that answered. */
export type AnsweredStatement = StatementResult &
  Required<Pick<StatementResult, "rows" | "fields" | "rowCount" | "pagination">>;

/** The statements of a script's answer, gathered as they answer. */
export interface ScriptStatements {
  /** The statements in the script's order, none with the texts of its rows' documents. */
  readonly entries: readonly StatementResult[];
  /** Adds the statement that answered last, whose rows and texts take `size`. */
  answered(statement: AnsweredStatement, size: PageSize): void;
  /** Adds the statement that failed. */
  failed(statement: StatementResult): void;
}

/** The statements of one script's answer, none yet. */
export function scriptStatements(): ScriptStatements {
  const entries: StatementResult[] = [];
  /** The entries whose rows are held, the earliest first: where each is, what its rows take, and it without them. */
  const holding: { readonly at: number; readonly rowBytes: number; readonly emptied: StatementResult }[] = [];
  let held = 0;
  return {
    entries,
    answered(statement, { rowBytes, textBytes }) {
      while (holding.length > 0 && held + rowBytes + textBytes > PAGE_MAX_BYTES) {
        const [earliest] = holding.splice(0, 1);
        entries[earliest.at] = earliest.emptied;
        held -= earliest.rowBytes;
      }
      const entry = withoutJsonTexts(statement);
      if (rowBytes > 0) {
        const pagination = { ...statement.pagination, totalReturned: 0, wasLimited: true };
        const warnings = [...(statement.warnings ?? []), ROWS_GAVE_WAY];
        holding.push({ at: entries.length, rowBytes, emptied: { ...entry, rows: [], pagination, warnings } });
        held += rowBytes;
      }
      entries.push(entry);
    },
    failed(statement) {
      entries.push(statement);
    },
  };
}
