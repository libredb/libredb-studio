/**
 * The agent read's budget and the three sentences of its refusals, as Studio words them for every provider: a copy of
 * Studio core's sentences and of its byte measure, which the package holds since it imports nothing from Studio, as
 * the InfluxDB package's agent read holds its own.
 *
 * The budget is the read's time, rows and bytes in one record: the rows and bytes the read-only execute's budget names
 * (`ReadOnlyExecute.budget`), and the time the call has left, in milliseconds, which the record reads from the call's
 * deadline.
 */

/** One agent read's bounds: its time in milliseconds, and the rows and UTF-8 JSON bytes its answer may hold. */
export interface FirestoreAgentBudget {
  readonly statementTimeoutMs: number;
  readonly maxResultRows: number;
  readonly maxResultBytes: number;
}

/**
 * The opening of the row refusal, which every reader decides by the refusal's kind and never by these words; the
 * count's own row refusal (`agent-metadata-read.ts`) opens with it too.
 */
export const ROW_BUDGET_PREFIX = "Read-only execution exceeded the row budget";

/** The opening of the byte refusal, the row prefix's twin. */
const BYTE_BUDGET_PREFIX = "Read-only execution exceeded the byte budget";

/** The opening of the time refusal. */
export const TIME_BUDGET_PREFIX = "Read-only execution exceeded the time budget";

/** The refusal of a result past the row budget. */
export function rowBudgetSentence(rows: number, allowed: number): string {
  return `${ROW_BUDGET_PREFIX}: ${rows} rows > ${allowed} allowed`;
}

/** The refusal of a result past the byte budget, the row sentence's twin. */
export function byteBudgetSentence(bytes: number, allowed: number): string {
  return `${BYTE_BUDGET_PREFIX}: ${bytes} bytes > ${allowed} allowed`;
}

/**
 * The bytes the rows take as the caller receives them, as Studio's shared measure counts a result: the UTF-8 length
 * of their JSON, a BigInt counted as its decimal text.
 */
export function measureResultBytes(rows: readonly unknown[]): number {
  return Buffer.byteLength(
    JSON.stringify(rows, (_key, value: unknown) => (typeof value === "bigint" ? value.toString() : value)),
  );
}
