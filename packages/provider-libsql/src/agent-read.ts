/**
 * The agent read-only execution profile's statement path on libSQL: the cap on what an answer may carry, and the
 * reading of an answer against the budget.
 *
 * The boundary is the token's, proven at open (`agent-boundary.ts`). Each call is one statement in one request that
 * closes its own stream, so nothing a statement opens outlives it: sqld refuses a second statement in the same text
 * (`SQL_MANY_STATEMENTS`, measured), and the transport sends exactly one statement step per request. Hrana has no
 * server-side row or byte bound, so the transport stops reading at the cap below and the parsed rows are held to the
 * budget again; every refusal is Studio's shared sentence for its budget, copied here as the three other packages copy
 * it, since a package imports nothing from Studio.
 */
import type { ReadBudget } from "@libredb/provider-sdk/calls";
import { LibSQLBudgetRefusal } from "./errors";
import type { LibSQLStatementResult } from "./transport";

/** The opening of the row refusal, which every provider's row sentence starts with. */
const ROW_BUDGET_PREFIX = "Read-only execution exceeded the row budget";

/** The opening of the byte refusal, the row prefix's twin. */
const BYTE_BUDGET_PREFIX = "Read-only execution exceeded the byte budget";

/** The opening of the time refusal. */
export const TIME_BUDGET_PREFIX = "Read-only execution exceeded the time budget";

/** The refusal of a result past the row budget. */
function rowBudgetSentence(rows: number, allowed: number): string {
  return `${ROW_BUDGET_PREFIX}: ${rows} rows > ${allowed} allowed`;
}

/** The refusal of a result past the byte budget, the row sentence's twin. */
export function byteBudgetSentence(bytes: number, allowed: number): string {
  return `${BYTE_BUDGET_PREFIX}: ${bytes} bytes > ${allowed} allowed`;
}

/**
 * How many wire bytes one byte of the answer, as the caller receives it, may take. The caller's row carries each value
 * under its column name, at least `"a":0,` (six bytes); the wire carries it positionally in a typed wrapper, at most
 * `{"type":"integer","value":"0"},` for a value of the same digits, which is five times as many. Six covers that with
 * room, so a result within the byte budget is never stopped on the wire. A value of a type this build does not decode
 * reads as null and can make the wire larger still, which only stops the read sooner: the fail-closed direction.
 */
export const AGENT_WIRE_EXPANSION = 6;

/** The answer's envelope beside its rows: the column list and the per-request results, once. */
export const AGENT_ENVELOPE_ALLOWANCE_BYTES = 1024 * 1024;

/** The most bytes an agent answer may carry on the wire. */
export function agentBodyCap(budget: ReadBudget): number {
  return budget.maxBytes * AGENT_WIRE_EXPANSION + AGENT_ENVELOPE_ALLOWANCE_BYTES;
}

/**
 * The bytes the rows take as the caller receives them, each keyed under its column name, as Studio's shared measure
 * counts a result: its JSON's UTF-8 length.
 */
function measureResultBytes(rows: readonly unknown[]): number {
  return Buffer.byteLength(JSON.stringify(rows));
}

/** The transport's answer within the budget, or the refusal: the row bound first, then the byte bound. */
export function readAgentAnswer(answer: LibSQLStatementResult, budget: ReadBudget): LibSQLStatementResult {
  const rows = answer.rows;
  if (rows.length > budget.maxRows) {
    throw new LibSQLBudgetRefusal(rowBudgetSentence(rows.length, budget.maxRows), "row-budget-refusal");
  }
  const bytes = measureResultBytes(rows);
  if (bytes > budget.maxBytes) {
    throw new LibSQLBudgetRefusal(byteBudgetSentence(bytes, budget.maxBytes), "byte-budget-refusal");
  }
  return answer;
}
