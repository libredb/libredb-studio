/**
 * The agent read-only profile's budget on a search cluster: the bounds an agent statement is sent under, and the
 * mapping of a transport failure to the budget refusal it is.
 *
 * Budgets refuse rather than truncate: the transport asks for one row past the row bound per page, follows the cursor
 * only while the rows and their bytes stay inside both bounds, and closes the cursor before refusing
 * (`SearchTransport.queryBounded`). Where the product cuts an answer at its result limit, an answer that reaches the
 * limit cannot be told from a cut one, so the row bound stops one row short of it and the refusal names the limit. The
 * sentences are Studio's own for every provider, copied here as the other packages copy them, since a package imports
 * nothing from Studio; the cut sentence is the legacy provider's.
 *
 * What the two products' read query forms rest on, moved here from Studio's comments: on 2026-11-01 Elasticsearch
 * 9.1.4, through this path, ran a `SELECT` reading at most one index expression and an `EXPLAIN` of one; the grammar
 * refused `VALUES`, `TABLE` and `EXPLAIN ANALYZE`; and there is no `OFFSET`, so it pages by key, a `WHERE` on a sort
 * key past the last value read answering the next rows. On 2026-11-02 OpenSearch 3.8.0 ran a `SELECT` of one index
 * expression paged with `LIMIT n OFFSET m`, and its plugin refused `WITH`, `VALUES`, `TABLE` and `EXPLAIN`, each a
 * statement that must start with SELECT, DELETE, SHOW or DESCRIBE. Elasticsearch answers a trailing `;` with
 * `extraneous input ';'` (#1414), which is why a selection is sent without one.
 *
 * Measured 2026-08-19 on Elasticsearch 9.1.4: the generated table read with a trailing `;` answered
 * `parsing_exception`, "line 1:30: extraneous input ';' expecting <EOF>", and the same text without it returned the
 * rows; OpenSearch 3.8.0 accepts both. On OpenSearch 3.8.0 a double-quoted identifier is a string literal, so `SELECT
 * customer FROM probe_orders WHERE "customer" = 'acme'` answers HTTP 200 with `total: 0`, while backticks return the
 * row.
 */
import type { ReadBudget } from "@libredb/provider-sdk/calls";
import { SearchBudgetRefusal } from "./errors";
import type { SearchProduct } from "./products";
import { SearchBoundsError, type SearchQueryBounds, SearchTransportError } from "./transport";

/** The opening of the row refusal, which every reader decides by the refusal's kind and never by these words. */
const ROW_BUDGET_PREFIX = "Read-only execution exceeded the row budget";

/** The opening of the byte refusal, the row prefix's twin. */
const BYTE_BUDGET_PREFIX = "Read-only execution exceeded the byte budget";

/** The opening of the time refusal. */
const TIME_BUDGET_PREFIX = "Read-only execution exceeded the time budget";

/** The product's result limit, as the transport reads it: the setting's name and its rows. */
export interface SearchResultLimit {
  readonly setting: string;
  readonly rows: number;
}

/**
 * The bounds an agent statement is sent under: the budget's rows, or one row short of a result limit the product cuts
 * at where that limit is not above the budget's rows, and the budget's bytes. Answers the limit it bounded by, or null.
 */
export function agentBounds(
  budget: ReadBudget,
  limit: SearchResultLimit | null,
): { bounds: SearchQueryBounds; cut: SearchResultLimit | null } {
  const cut = limit !== null && limit.rows <= budget.maxRows ? limit : null;
  return {
    bounds: { maxRows: cut === null ? budget.maxRows : cut.rows - 1, maxBytes: budget.maxBytes },
    cut,
  };
}

/**
 * A failure of an agent statement as the budget refusal it is, or null for one that is not: a bound the answer went
 * past is the row or byte refusal, the row refusal naming the result limit where the statement was bounded by it
 * (`cut`), and a deadline is the time refusal, naming the time the call had, `timeMs`.
 */
export function agentBudgetFailure(
  error: unknown,
  product: SearchProduct,
  cut: SearchResultLimit | null,
  timeMs: number,
): SearchBudgetRefusal | null {
  if (error instanceof SearchBoundsError) {
    if (error.bound === "byte") {
      return new SearchBudgetRefusal(
        `${BYTE_BUDGET_PREFIX}: ${error.measured} bytes > ${error.allowed} allowed`,
        "byte-budget-refusal",
      );
    }
    if (cut === null) {
      return new SearchBudgetRefusal(
        `${ROW_BUDGET_PREFIX}: ${error.measured} rows > ${error.allowed} allowed`,
        "row-budget-refusal",
      );
    }
    return new SearchBudgetRefusal(
      `${ROW_BUDGET_PREFIX}: ${product.label} answers at most ${cut.rows} rows (${cut.setting}) and cuts the rest without saying so, so an answer that reaches it is refused`,
      "row-budget-refusal",
    );
  }
  if (error instanceof SearchTransportError && error.category === "timeout") {
    return new SearchBudgetRefusal(`${TIME_BUDGET_PREFIX}: no answer within ${timeMs}ms`, "time-budget-refusal");
  }
  return null;
}
