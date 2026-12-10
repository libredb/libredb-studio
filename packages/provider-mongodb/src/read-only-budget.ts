/**
 * The agent read's budget, its check and the sentences of its refusals, as Studio words them for every provider: copies
 * of Studio's (src/lib/db/read-only-budget.ts at 99045ca7a: `assertReadOnlyBudget`, `rowBudgetSentence`,
 * `byteBudgetSentence` and `MAX_STATEMENT_TIMEOUT_MS`), which the package holds since it imports nothing from Studio,
 * as the Redis and Milvus packages hold theirs.
 *
 * The budget is the read's time, rows and bytes in one record: the rows and bytes the read-only execute's budget names
 * (`ReadOnlyExecute.budget`), and the time the call has left, which the record reads from the call's deadline.
 */
import { QueryError } from "./kinds";

/** One agent read's bounds: its time in milliseconds, and the rows and UTF-8 JSON bytes its answer may hold. */
export interface ReadOnlyStatementBudget {
  readonly statementTimeoutMs: number;
  readonly maxResultRows: number;
  readonly maxResultBytes: number;
}

/**
 * The ceiling of a statement timeout: a 32-bit millisecond setting, the largest delay `setTimeout` accepts (a larger
 * one fires after 1 ms) and the largest `maxTimeMS` MongoDB takes, so a timer armed past the budget is clamped here.
 */
export const MAX_STATEMENT_TIMEOUT_MS = 2_147_483_647;

/** Refuses the whole read unless every field of the budget is a positive integer in range. */
export function assertReadOnlyBudget(budget: ReadOnlyStatementBudget): void {
  const fields: Array<[name: string, value: unknown, max: number]> = [
    ["statementTimeoutMs", budget?.statementTimeoutMs, MAX_STATEMENT_TIMEOUT_MS],
    ["maxResultRows", budget?.maxResultRows, Number.MAX_SAFE_INTEGER],
    ["maxResultBytes", budget?.maxResultBytes, Number.MAX_SAFE_INTEGER],
  ];
  for (const [name, value, max] of fields) {
    if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > max) {
      throw new QueryError(`Read-only execution budget field ${name} must be a positive integer <= ${max}`);
    }
  }
}

/** The opening of the row refusal, which every reader decides by the refusal's kind and never by these words. */
const ROW_BUDGET_PREFIX = "Read-only execution exceeded the row budget";

/** The opening of the byte refusal, the row prefix's twin. */
const BYTE_BUDGET_PREFIX = "Read-only execution exceeded the byte budget";

/** The refusal of a result past the row budget. */
export function rowBudgetSentence(rows: number, allowed: number): string {
  return `${ROW_BUDGET_PREFIX}: ${rows} rows > ${allowed} allowed`;
}

/** The refusal of a result past the byte budget, the row sentence's twin. */
export function byteBudgetSentence(bytes: number, allowed: number): string {
  return `${BYTE_BUDGET_PREFIX}: ${bytes} bytes > ${allowed} allowed`;
}
