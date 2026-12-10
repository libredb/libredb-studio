/**
 * The agent read's budget check and the sentences of its row, byte and time refusals, as Studio words them for every
 * provider: a copy of SQL Server's package module (packages/provider-mssql/src/read-only-budget.ts at 1689df5c3), itself
 * a copy of the members of Studio's module the legacy providers read (src/lib/db/read-only-budget.ts:
 * `assertReadOnlyBudget`, `rowBudgetSentence`, `byteBudgetSentence`, `measureResultBytes` and `TIME_BUDGET_PREFIX`),
 * which the package holds since it imports nothing from Studio or from another package.
 *
 * The check is fail-closed: the whole call is refused unless every field is a positive integer in range.
 */
import { QueryError } from "./errors";

/** The opening words of a read-only statement past its time budget, Studio's for every provider. */
export const TIME_BUDGET_PREFIX = "Read-only execution exceeded the time budget";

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
 * Byte size of a result set as it would be serialized to the caller. BigInt values have no JSON representation, so
 * they are measured as their decimal text.
 */
export function measureResultBytes(rows: unknown[]): number {
  return Buffer.byteLength(
    JSON.stringify(rows, (_key, value: unknown) => (typeof value === "bigint" ? value.toString() : value)),
  );
}
