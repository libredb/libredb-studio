import { describe, expect, test } from "bun:test";
import { endsInText, goalRuleOf, UNWRITTEN_GOAL_RULES } from "@/lib/agent/goal-rule-of-run";
import { type AgentGoalVerifierId, verifyRunGoal } from "@/lib/agent/goal-verifier";
import { type AgentToolName, offeredTools, selectAgentTools } from "@/lib/agent/tools";
import type { AgentRunEvent, AgentRunRecord, AgentRunWorkflowType } from "@/lib/agent/types";
import { BUNDLED_CLIENT_PACKS } from "../../../helpers/bundled-agent-registry";

/**
 * The goal rule of a run decides how it ends and which tools it holds (#3889): `agent-investigation.2` ends in text,
 * and every other rule files what it always filed.
 */

const run = { mode: "agent", workflowType: "investigation" } as const;
const namesOf = (record: Parameters<typeof selectAgentTools>[0]) => selectAgentTools(record).map(({ name }) => name);

describe("a header without a rule", () => {
  test("means the rule that judged such a run on the day the rule was left out", () => {
    expect(UNWRITTEN_GOAL_RULES).toEqual({
      investigation: "agent-investigation.1",
      "query-optimization": "agent-query-optimization.3",
      "database-assessment": "agent-database-assessment.1",
      operations: "agent-operations.2",
      "data-analysis": "agent-data-analysis.1",
    });
    expect(Object.isFrozen(UNWRITTEN_GOAL_RULES)).toBe(true);
    expect(goalRuleOf(run)).toBe("agent-investigation.1");
    expect(goalRuleOf({ ...run, verifier: "agent-investigation.2" })).toBe("agent-investigation.2");
  });

  test("only an agent run under the new rule ends in text", () => {
    expect(endsInText({ ...run, verifier: "agent-investigation.2" })).toBe(true);
    expect(endsInText(run)).toBe(false);
    expect(endsInText({ ...run, mode: "planning", verifier: "agent-investigation.2" })).toBe(false);
  });
});

describe("a run's tools follow its rule", () => {
  test("a run that ends in text holds no tool that files a report", () => {
    expect(namesOf({ ...run, verifier: "agent-investigation.2" })).toEqual([
      "inspect_schema",
      "run_read_query",
      "inspect_plan",
    ]);
  });

  test("a run opened under the old rule holds the report tool, written or not, in its old place", () => {
    const before: AgentToolName[] = ["inspect_schema", "run_read_query", "inspect_plan", "compose_report"];
    expect(namesOf(run)).toEqual(before);
    expect(namesOf({ ...run, verifier: "agent-investigation.1" })).toEqual(before);
    expect(offeredTools(run, null).map(({ name }) => name)).toEqual([
      "run_read_query",
      "inspect_plan",
      "compose_report",
      "read_result",
    ]);
    // One frozen list for every turn of the run, as every other workflow has.
    expect(selectAgentTools(run)).toBe(selectAgentTools({ ...run, verifier: "agent-investigation.1" }));
    expect(Object.isFrozen(selectAgentTools(run))).toBe(true);
  });

  test("the other workflows hold the same tools whether or not their rule is written", () => {
    for (const workflowType of Object.keys(UNWRITTEN_GOAL_RULES) as AgentRunWorkflowType[]) {
      const verifier: AgentGoalVerifierId = UNWRITTEN_GOAL_RULES[workflowType];
      const other = { mode: "agent", workflowType } as const;
      expect(selectAgentTools({ ...other, verifier })).toBe(selectAgentTools(other));
      expect(namesOf(other)).toContain("compose_report");
    }
  });
});

describe("agent-investigation.2", () => {
  const judged = (events: readonly AgentRunEvent[], status: AgentRunRecord["status"] = "succeeded") =>
    verifyRunGoal({ ...run, verifier: "agent-investigation.2", status, events }, BUNDLED_CLIENT_PACKS);
  const ending = (fields: object, status: "succeeded" | "failed" | "cancelled" = "succeeded"): AgentRunEvent => ({
    kind: "run-finished",
    atMs: 2,
    status,
    ...fields,
  });

  test("a run that ended with text of its own is answered, whatever it read", () => {
    expect(judged([ending({ answerText: "It holds employees and their salaries." })])).toEqual({
      outcome: "answered",
      verifier: "agent-investigation.2",
      unmet: [],
    });
  });

  test("a run without a text, or with a blank one, is not answered", () => {
    for (const fields of [{}, { answerText: "" }, { answerText: " \n\t" }]) {
      expect(judged([ending(fields)]).unmet).toEqual(["no-answer"]);
    }
    expect(judged([]).unmet).toEqual(["no-answer"]);
  });

  test("a run that failed or was stopped is not answered by what it said on the way", () => {
    expect(
      judged([{ kind: "closing-statement", atMs: 1, text: "So far I have" }, ending({}, "failed")], "failed").unmet,
    ).toEqual(["no-answer"]);
    expect(judged([ending({}, "cancelled")], "cancelled").unmet).toEqual(["cancelled"]);
  });
});
