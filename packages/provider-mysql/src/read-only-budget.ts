/**
 * The agent read's budget check and the two sentences of its row and byte refusals, as Studio words them for every
 * provider: a copy of the four members of Studio's module the legacy MySQL provider read
 * (src/lib/db/read-only-budget.ts at a3e79b594: `assertReadOnlyBudget`, `rowBudgetSentence`, `byteBudgetSentence`
 * and `measureRowBytes`), which the package holds since it imports nothing from Studio.
 *
 * The check is fail-closed: the whole call is refused unless every field is a positive integer in range.
 */
import { QueryError } from "./errors";

/** One read-only statement's bounds: its time in milliseconds, and the rows and UTF-8 JSON bytes its answer may hold. */
export interface ReadOnlyStatementBudget {
  readonly statementTimeoutMs: number;
  readonly maxResultRows: number;
  readonly maxResultBytes: number;
}

/**
 * The ceiling of a statement timeout: a timeout beyond about 24 days is not a budget, and it is also the largest delay
 * `setTimeout` accepts (a larger one fires after 1 ms), so a deadline armed from it never fires early.
 */
const MAX_STATEMENT_TIMEOUT_MS = 2_147_483_647;

/**
 * Refuses a budget any field of which is not a positive integer in range.
 *
 * @throws {QueryError} Naming the first field out of range and its ceiling.
 */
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

/** The refusal of a result past the row budget, which every reader decides by its kind and never by these words. */
export function rowBudgetSentence(rows: number, allowed: number): string {
  return `Read-only execution exceeded the row budget: ${rows} rows > ${allowed} allowed`;
}

/** The refusal of a result past the byte budget, the row sentence's twin. */
export function byteBudgetSentence(bytes: number, allowed: number): string {
  return `Read-only execution exceeded the byte budget: ${bytes} bytes > ${allowed} allowed`;
}

/**
 * One row's share of the byte budget: the JSON size of that row as it would be serialized to the caller, taken per row
 * because the MySQL profile reads its results as a stream and refuses on the row that crosses the budget rather than
 * on a completed result. BigInt values have no JSON representation, so they are measured as their decimal text.
 */
export function measureRowBytes(row: unknown): number {
  return Buffer.byteLength(
    JSON.stringify(row, (_key, value: unknown) => (typeof value === "bigint" ? value.toString() : value)),
  );
}
