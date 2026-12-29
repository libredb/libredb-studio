/**
 * Which goal rule a run is held to, and how a run under it ends (#3889).
 *
 * The rule is fixed when the run opens and is written on its header. A header without one was written while the rule
 * was left out wherever it was the SQL workflow's, so its absence means the rule of that day, and never the rule its
 * workflow has now: a run of then is judged as it was then, and an unfinished one still gets the tools its rule needs.
 *
 * A client-safe leaf with type imports only.
 */
import type { AgentGoalVerifierId } from "./goal-verifier";
import type { AgentRunRecord, AgentRunWorkflowType } from "./types";

/** What a header without a rule means. No row ever changes: every header written since names its rule. */
export const UNWRITTEN_GOAL_RULES = Object.freeze({
  investigation: "agent-investigation.1",
  "query-optimization": "agent-query-optimization.3",
  "database-assessment": "agent-database-assessment.1",
  operations: "agent-operations.2",
  "data-analysis": "agent-data-analysis.1",
}) satisfies Readonly<Record<AgentRunWorkflowType, AgentGoalVerifierId>>;

/** The rule an agent run is held to. */
export const goalRuleOf = (run: Pick<AgentRunRecord, "workflowType" | "verifier">): AgentGoalVerifierId =>
  run.verifier ?? UNWRITTEN_GOAL_RULES[run.workflowType];

/** Whether the run ends when its model answers in text. Every other agent run files a report. */
export const endsInText = (run: Pick<AgentRunRecord, "mode" | "workflowType" | "verifier">): boolean =>
  run.mode === "agent" && goalRuleOf(run) === "agent-investigation.2";
