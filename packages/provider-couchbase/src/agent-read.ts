/**
 * The agent read-only execution profile's budget on Couchbase: the cap on the bytes an agent statement's answer may
 * carry on the wire, the reading of an answer against the row and byte budgets, and the mapping of a transport failure
 * to the budget refusal it is.
 *
 * Budgets refuse rather than truncate: an answer past twice the byte budget and its envelope is not read further, and
 * a result past the row or the byte budget is refused. The sentences are Studio's own for every provider, copied here
 * as the other packages copy them, since a package imports nothing from Studio.
 *
 * On 2026-11-02 Couchbase Server 8.0.2 Enterprise, through this path, ran a `SELECT` (a `WITH` before it too) paged
 * with `LIMIT n OFFSET m`, and SQL++ has no bare `VALUES` or `TABLE` statement; the manifest's read query forms follow
 * it. Couchbase numbers its warnings where other engines label them with a string, so a warning's code is kept
 * verbatim.
 */
import type { ReadBudget } from "@libredb/provider-sdk/calls";
import { CouchbaseBudgetRefusal } from "./errors";
import { CouchbaseError, type CouchbaseRow } from "./transport";

/**
 * Bytes an agent statement's answer may hold past twice its byte budget: the envelope around the rows (signature,
 * status, metrics) and the server's own whitespace. Past this cap the transport stops reading and the call is refused
 * on the byte budget; under it, the rows themselves are measured against the budget.
 */
const AGENT_ENVELOPE_BYTES = 65536;

/** The SQL++ code of a statement the server stopped at its own `timeout`. */
const REQUEST_TIMEOUT_CODE = 1080;

/** The opening of the row refusal, which every reader decides by the refusal's kind and never by these words. */
const ROW_BUDGET_PREFIX = "Read-only execution exceeded the row budget";

/** The opening of the byte refusal, the row prefix's twin. */
const BYTE_BUDGET_PREFIX = "Read-only execution exceeded the byte budget";

/** The opening of the time refusal. */
const TIME_BUDGET_PREFIX = "Read-only execution exceeded the time budget";

/** The refusal of a result past the row budget. */
function rowBudgetSentence(rows: number, allowed: number): string {
  return `${ROW_BUDGET_PREFIX}: ${rows} rows > ${allowed} allowed`;
}

/** The refusal of a result past the byte budget, the row sentence's twin. */
function byteBudgetSentence(bytes: number, allowed: number): string {
  return `${BYTE_BUDGET_PREFIX}: ${bytes} bytes > ${allowed} allowed`;
}

/**
 * The bytes the rows take as the caller receives them, as Studio's shared measure counts a result: the UTF-8 length
 * of their JSON, a BigInt counted as its decimal text.
 */
function measureResultBytes(rows: readonly unknown[]): number {
  return Buffer.byteLength(
    JSON.stringify(rows, (_key, value: unknown) => (typeof value === "bigint" ? value.toString() : value)),
  );
}

/** The most bytes an agent statement's answer may carry on the wire: twice the byte budget plus the envelope. */
export function agentBodyCap(budget: ReadBudget): number {
  return 2 * budget.maxBytes + AGENT_ENVELOPE_BYTES;
}

/** Refuses a result whose rows pass the row budget, before they are shaped into the answer. */
export function assertRowBudget(rows: readonly CouchbaseRow[], budget: ReadBudget): void {
  if (rows.length > budget.maxRows) {
    throw new CouchbaseBudgetRefusal(rowBudgetSentence(rows.length, budget.maxRows), "row-budget-refusal");
  }
}

/** Refuses an answer whose rows, keyed as the caller receives them, pass the byte budget. */
export function assertByteBudget(rows: readonly Record<string, unknown>[], budget: ReadBudget): void {
  const bytes = measureResultBytes(rows);
  if (bytes > budget.maxBytes) {
    throw new CouchbaseBudgetRefusal(byteBudgetSentence(bytes, budget.maxBytes), "byte-budget-refusal");
  }
}

/**
 * A failure of an agent statement as the budget refusal it is, or null for one that is not: a deadline the call's
 * signal reached or a statement the server stopped at its own timeout is the time refusal, naming the time the call
 * had, `timeMs`; an answer the transport stopped reading at the wire cap `cap` is the byte refusal, which names the cap,
 * since the transport stops at it without reading on to count.
 */
export function agentBudgetFailure(
  error: unknown,
  budget: ReadBudget,
  timeMs: number,
  cap: number,
): CouchbaseBudgetRefusal | null {
  if (!(error instanceof CouchbaseError)) return null;
  if (error.failure === "timeout" || error.code === REQUEST_TIMEOUT_CODE) {
    return new CouchbaseBudgetRefusal(`${TIME_BUDGET_PREFIX}: no answer within ${timeMs}ms`, "time-budget-refusal");
  }
  if (error.failure === "too-large") {
    return new CouchbaseBudgetRefusal(
      `${byteBudgetSentence(cap, budget.maxBytes)}; the server's answer passed that many bytes and was not read further`,
      "byte-budget-refusal",
    );
  }
  return null;
}
