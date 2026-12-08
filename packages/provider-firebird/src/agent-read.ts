/**
 * The agent's read-only statement path on Firebird: what holds a read-only execute's answer to its budget, and the
 * refusals of the path, each in the words Studio's providers use for them.
 *
 * THE BOUNDARY is the transaction's and the attachment's. The session (./session) runs each read-only execute on an
 * attachment of its own, outside the pool, in a transaction started read-only, which Firebird refuses every write to a
 * persistent table in (`read_only_trans`), then rolls the transaction back and ends the attachment, so what a
 * statement leaves on its attachment (a global temporary table's rows, a role it set, a context variable) ends with
 * it. Whether a statement can still leave a change another attachment sees, a sequence advanced by `GEN_ID` or `NEXT
 * VALUE FOR` among them, is what live check L3 measures before the grant states agent execution.
 *
 * THE BUDGET. Studio asks for one row past the row budget, so the page itself never cuts the answer: the source
 * counts the rows it answers and their bytes by the pull's own measure, and refuses the result whole once either
 * passes its budget, its run ended first. A statement the call's deadline stopped is refused as the time budget.
 *
 * NO PLAN. Firebird has no EXPLAIN statement, and node-firebird's public interface cannot ask the server for a
 * statement's plan, so the `estimate-plan` mode is refused before anything is sent.
 */
import type { ReadBudget, ResultSource } from "@libredb/provider-sdk/calls";
import { FirebirdError } from "./errors";

/** The head of every time budget refusal, as Studio's providers word it. */
const TIME_BUDGET_PREFIX = "Read-only execution exceeded its time budget";

/** The refusal of a plain execute on a session opened for the agent's read-only statements. */
export const READ_ONLY_SESSION_TAKES_READ_ONLY =
  "This Firebird session was opened for the agent's read-only statements, so it runs only a read-only execute.";

/** The refusal of a read-only execute on a session opened for anything else. */
export const READ_ONLY_EXECUTE_NEEDS_PROFILE =
  "Firebird runs a read-only execute only on a session opened under the agent's read-only profile, which this session was not.";

/** The refusal of the `estimate-plan` mode. */
export const NO_ESTIMATED_PLAN =
  "Firebird answers no estimated plan: node-firebird's public interface cannot ask the server for one, so the agent's plan estimate is refused.";

/** The refusal of a result past its row budget. */
function rowBudgetSentence(rows: number, allowed: number): string {
  return `Read-only execution exceeded the row budget: ${rows} rows > ${allowed} allowed`;
}

/** The refusal of a result past its byte budget. */
function byteBudgetSentence(bytes: number, allowed: number): string {
  return `Read-only execution exceeded the byte budget: ${bytes} bytes > ${allowed} allowed`;
}

/** `error` as the read-only path raises it: a stop at the call's deadline as the time budget, any other unchanged. */
export function asTimeBudget(error: unknown): unknown {
  if (!(error instanceof FirebirdError) || error.kind !== "timeout") return error;
  return new FirebirdError(`${TIME_BUDGET_PREFIX}. ${error.message}`, "time-budget-refusal", error.engineCode);
}

/**
 * `source`, held to `budget`: each pull's rows counted, and their bytes by the pull's measure, and the result refused
 * whole, after `source` was closed, once either passes its budget, with the close's own failure in its words where
 * the close failed too. A failure of a pull is raised as `asTimeBudget` reads it.
 */
export function budgetedSource(source: ResultSource, budget: ReadBudget): ResultSource {
  let rows = 0;
  let bytes = 0;
  return {
    columns: source.columns,
    async next(pull) {
      let batch: Awaited<ReturnType<ResultSource["next"]>>;
      try {
        batch = await source.next(pull);
      } catch (error) {
        throw asTimeBudget(error);
      }
      rows += batch.rows.length;
      for (const row of batch.rows) bytes += pull.measure(row);
      let refusal: FirebirdError | undefined;
      if (rows > budget.maxRows) {
        refusal = new FirebirdError(rowBudgetSentence(rows, budget.maxRows), "row-budget-refusal");
      } else if (bytes > budget.maxBytes) {
        refusal = new FirebirdError(byteBudgetSentence(bytes, budget.maxBytes), "byte-budget-refusal");
      }
      if (refusal === undefined) return batch;
      try {
        await source.close();
      } catch (closeFailure) {
        const words = closeFailure instanceof Error ? closeFailure.message : String(closeFailure);
        throw new FirebirdError(`${refusal.message}. Then ending its run failed too: ${words}`, refusal.kind);
      }
      throw refusal;
    },
    close: () => source.close(),
  };
}
