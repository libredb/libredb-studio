/**
 * One agent statement on a session of the agent read-only profile: the legacy `Neo4jProvider.queryReadOnly` at
 * 99045ca7a, answered as the record's read-only execute.
 *
 * The statement is read by `readNeo4jAgentStatement` (`agent-statement.ts`) and refused before anything is sent when it
 * is not an agent read; then the user is proved again under the call's time, with no verdict kept from the open or the
 * call before (`agent-boundary.ts`); then the statement takes the editor's road (the statement gate, one READ run on
 * the connection's database), except that the gate classifies an allowed SHOW form too, so the database forms, which
 * the server classifies as administration, are refused. One row past the row budget is read, so a result the budget
 * cannot hold is known to be one: it is refused, never cut, and so is a result past the byte budget.
 */
import type { ExecuteAnswer } from "@libredb/provider-sdk/calls";
import { proveNeo4jAgentPrincipal } from "./agent-boundary";
import { readNeo4jAgentStatement } from "./agent-statement";
import { ByteBudgetRefusal, RefusedBeforeSendError, RowBudgetRefusal } from "./kinds";
import { byteBudgetSentence, measureResultBytes, type Neo4jAgentBudget, rowBudgetSentence } from "./read-only-budget";
import { mapped, type Neo4jSession, runVerdict, toExecuteAnswer } from "./session";

/** Studio's own refusals on the agent's statement path, made before anything is sent. */
const PROFILE_REQUIRED = "Read-only execution requires a provider opened under the agent read-only profile";
const NO_ESTIMATE = "Neo4j composes no estimating plan for the agent";

/** One agent statement (see the file comment), under the call's `signal`. */
export async function runNeo4jAgentRead(
  session: Neo4jSession,
  statement: string,
  budget: Neo4jAgentBudget,
  mode: "execute" | "estimate-plan",
  signal: AbortSignal,
): Promise<ExecuteAnswer> {
  if (!session.readOnlyProfile) throw new RefusedBeforeSendError(PROFILE_REQUIRED);
  if (mode !== "execute") throw new RefusedBeforeSendError(NO_ESTIMATE);
  const reading = readNeo4jAgentStatement(statement);
  if (!reading.ok) throw new RefusedBeforeSendError(reading.message);
  const { database } = session;
  await mapped(() =>
    proveNeo4jAgentPrincipal(session.client, { database, timeoutMs: budget.statementTimeoutMs, signal }),
  );
  const { result, executionTimeMs } = await runVerdict(
    session,
    reading.verdict,
    { database, timeoutMs: budget.statementTimeoutMs, maxRows: budget.maxResultRows, signal },
    true,
  );
  if (result.truncated) {
    const atLeast = budget.maxResultRows + 1;
    throw new RowBudgetRefusal(
      `${rowBudgetSentence(atLeast, budget.maxResultRows)}; the read stops one row past the budget, so at least ${atLeast} rows match and the total is not known: narrow the statement`,
    );
  }
  const bytes = measureResultBytes([...result.rows]);
  if (bytes > budget.maxResultBytes) throw new ByteBudgetRefusal(byteBudgetSentence(bytes, budget.maxResultBytes));
  return toExecuteAnswer(result, executionTimeMs);
}
