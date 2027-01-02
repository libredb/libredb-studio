/**
 * The statements of a script's answer, which POST /api/db/multi-query and POST /api/db/transaction give one shape.
 *
 * Each statement answers a page of its own, at most `PAGE_MAX_BYTES` of rows, and the answer holds them all until the
 * last one ran, so without a bound over them a script of a hundred statements would hold a hundred pages. Between them
 * they hold what one page may, the texts of the newest one's documents included: where the rows of the next statement
 * would pass that, the rows of the earliest ones give way, one statement after another, and are let go of.
 *
 * While the script runs its next statement, the rows of any before it also give way to the large page of another answer
 * that finds no room for it (`HeldRows.spare`), so a script holds up nobody's result for as long as it runs, nor waits
 * for itself. The rows of its last statement never do.
 *
 * A statement whose rows gave way keeps its count and says why its rows are not there.
 */
import { PAGE_MAX_BYTES } from "@libredb/provider-sdk/calls";
import type { HeldRows } from "@/lib/api/held-rows";
import { withoutJsonTexts } from "@/lib/api/json-texts";
import type { JsonCellText, QueryPagination, QueryStat, QueryWarning } from "@/lib/types";

/** Studio's word on a statement whose rows gave way to the ones of the statements after it. */
const SCRIPT_IS_FULL: QueryWarning = {
  message:
    "This statement ran, but the rows of the statements after it fill what the answer of a script may hold, so its own are not in it. Run it alone to see them.",
};

/** Studio's word on a statement whose rows gave way to another answer. */
const NEEDED_ELSEWHERE: QueryWarning = {
  message:
    "This statement ran, but before the script ended the server needed the memory its rows took, so they are not in the answer. Run it alone to see them.",
};

/** One statement's entry in a script's answer. */
export interface StatementResult {
  readonly index: number;
  readonly sql: string;
  readonly startLine: number;
  readonly status: "success" | "error";
  /** Its rows, or none where they gave way. */
  readonly rows?: HeldRows | readonly never[];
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
  /** The engine's figures for the statement (`QueryResult.stats`); absent when the engine reported none. */
  readonly stats?: readonly QueryStat[];
}

/** The entry of a statement that answered. */
export type AnsweredStatement = StatementResult &
  Required<Pick<StatementResult, "fields" | "rowCount" | "pagination">> & { readonly rows: HeldRows };

/** What a script answers of its statements. */
export interface ScriptResult {
  /** Each of them, in the script's order, none with the texts of its rows' documents. */
  readonly entries: readonly StatementResult[];
  /** The one that answered last, which is the script's own result, with those texts. */
  readonly shown?: StatementResult;
}

/** The statements of a script's answer, gathered as they answer. */
export interface ScriptStatements {
  /** Says that the script runs its next statement: until `end` the rows of the ones before it may give way. */
  next(): void;
  /** Adds the statement that answered last, the texts of whose rows' documents take `textBytes`. */
  answered(statement: AnsweredStatement, textBytes: number): void;
  /** Adds the statement that failed. */
  failed(statement: StatementResult): void;
  /** What the script answers, once it has run its last statement: no rows of it give way from then on. */
  end(): ScriptResult;
}

/** The statements of one script's answer, none yet. */
export function scriptStatements(): ScriptStatements {
  const entries: StatementResult[] = [];
  /** The statements whose rows are held, the earliest first, by the index of their entry. */
  const holding = new Map<number, AnsweredStatement>();
  let held = 0;
  /** The statement that answered last: the index of its entry, and the texts of its rows' documents. */
  let last: (Pick<StatementResult, "jsonTexts"> & { readonly at: number }) | undefined;

  /** Lets go of the rows of `statement`, whose entry at `at` says so in `warning`. */
  function giveWay(at: number, statement: AnsweredStatement, warning: QueryWarning): void {
    holding.delete(at);
    held -= statement.rows.bytes;
    statement.rows.drop();
    entries[at] = {
      ...statement,
      rows: [],
      pagination: { ...statement.pagination, totalReturned: 0, wasLimited: true },
      warnings: [...(statement.warnings ?? []), warning],
    };
    if (last?.at === at) last = { at };
  }

  return {
    next() {
      if (last === undefined) return;
      const { at } = last;
      const statement = holding.get(at);
      statement?.rows.spare(() => giveWay(at, statement, NEEDED_ELSEWHERE));
    },
    answered(answered, textBytes) {
      const { rows, jsonTexts } = answered;
      for (const [at, earliest] of holding) {
        if (held + rows.bytes + textBytes <= PAGE_MAX_BYTES) break;
        giveWay(at, earliest, SCRIPT_IS_FULL);
      }
      // The texts of the one before it are let go of here.
      if (last?.jsonTexts !== undefined) holding.get(last.at)?.rows.alone();
      const statement = withoutJsonTexts(answered);
      const at = entries.push(statement) - 1;
      last = { at, jsonTexts };
      if (rows.bytes === 0) return;
      holding.set(at, statement);
      held += rows.bytes;
    },
    failed(statement) {
      entries.push(statement);
    },
    end() {
      for (const { rows } of holding.values()) rows.spare(undefined);
      if (last === undefined) return { entries };
      const shown = entries[last.at] as StatementResult;
      return { entries, shown: last.jsonTexts === undefined ? shown : { ...shown, jsonTexts: last.jsonTexts } };
    },
  };
}
