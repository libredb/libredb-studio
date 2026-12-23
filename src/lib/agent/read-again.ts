/**
 * The rows of an earlier answer, read again (#3890).
 *
 * The statement is the one the run's ledger holds for the result. It goes the way a statement of a run goes
 * (`executeAgentOperation`): the statement guard, the read-only session, the time, rows and bytes one statement may
 * take, and an audit entry of its own. What differs is the accounting. The run has ended, so its budget is not asked
 * and its results are not touched: this reading has a tracker, a read allowance and a result store of its own, which
 * go with it.
 */
import { ExecutionArtifactStore } from "@/lib/db/operations/artifacts";
import { ExecutionBudgetTracker } from "@/lib/db/operations/budgets";
import { createCanonicalOperationRegistry } from "@/lib/db/operations/descriptors";
import { createTargetScope } from "@/lib/db/operations/policy";
import { RunReadAllowance } from "@/lib/db/read-allowance";
import type { EngineConnection, EngineRecord } from "@/lib/db/server-catalog";
import type { QueryResult } from "@/lib/types";
import { AgentRunDeadline } from "./deadline";
import { agentEngineDeclarations } from "./engine-view";
import { AGENT_WORKFLOW_BUDGETS } from "./execution-policy";
import { statementFamilyOf } from "./languages/client";
import { languageServer, serverLanguageClientPack } from "./languages/server";
import { AgentRepairLedger } from "./repair-ledger";
import { runSessions } from "./run-sessions";
import { type AgentToolOutcome, executeAgentOperation } from "./tools";
import type { AgentRunActor, AgentRunRecord } from "./types";

export type AgentReadAgainOutcome =
  | { readonly kind: "read"; readonly result: QueryResult }
  | { readonly kind: "not-read"; readonly outcome: Exclude<AgentToolOutcome, { kind: "completed" }> };

/** Whether `operationId` is the run's own reading of a statement: no plan, profile or curated reading is one. */
export function readsStatement(run: Pick<AgentRunRecord, "statementLanguage">, operationId: string): boolean {
  return languageServer(statementFamilyOf(run.statementLanguage)).readOperation === operationId;
}

/**
 * Runs `statement` again for `actor`, who is the person as they are signed in now.
 *
 * @throws what opening the session throws; a failure of the statement itself is answered.
 */
export async function readStatementAgain(
  run: Pick<AgentRunRecord, "runId" | "workflowType" | "statementLanguage" | "engine" | "connectionId">,
  statement: string,
  { actor, connection, engine }: { actor: AgentRunActor; connection: EngineConnection; engine: EngineRecord },
): Promise<AgentReadAgainOutcome> {
  const language = statementFamilyOf(run.statementLanguage);
  const { policy, runDeadlineMs } = AGENT_WORKFLOW_BUDGETS[run.workflowType];
  const artifacts = new ExecutionArtifactStore<QueryResult>({ ttlMs: runDeadlineMs, maxArtifacts: 1 });
  const outcome = await executeAgentOperation(
    {
      runId: run.runId,
      // No model reads this answer.
      modelId: "",
      mode: "agent",
      workflowType: run.workflowType,
      ...(run.statementLanguage === undefined ? {} : { statementLanguage: run.statementLanguage }),
      ...(run.engine === undefined ? {} : { engine: run.engine }),
      actor,
      connection,
      ...agentEngineDeclarations(engine),
      registry: createCanonicalOperationRegistry(),
      scope: createTargetScope(run.connectionId),
      tracker: new ExecutionBudgetTracker(),
      artifacts,
      deadline: new AgentRunDeadline(runDeadlineMs),
      repairs: new AgentRepairLedger(),
      sessions: runSessions(actor.role, connection, engine),
      // Twice the rows, as an MCP call and a replay have: the rows, and what the engine bills beside them.
      readAllowance: new RunReadAllowance(2 * policy.budgets.maxResultRows, { scope: "call" }),
    },
    {
      operationId: languageServer(language).readOperation,
      sql: statement,
      argument: serverLanguageClientPack(language).copy.argument,
    },
  );
  if (outcome.kind !== "completed") return { kind: "not-read", outcome };
  const stored = artifacts.get(outcome.artifact.correlationId, Date.now());
  if (stored === undefined) throw new Error("the result of a reading was not kept until it was answered");
  return { kind: "read", result: stored.value };
}
