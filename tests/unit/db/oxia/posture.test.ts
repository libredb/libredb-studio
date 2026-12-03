/**
 * Oxia's own posture: the describe "the posture on Oxia" of the shared test tests/unit/lib/agent/posture.test.ts, moved
 * here with its title, describe path, inputs and assertions kept, and that file's `CATALOG` and `STATEMENT_BUDGETS`
 * copied. The rule over every engine (a language pack's posture is the one rendered) stays in that file, on the other
 * engines' posture describes and its golden walk. Oxia's switch ports or retires the title here through its case table.
 */
import { describe, expect, test } from "bun:test";
import { AGENT_WORKFLOW_BUDGETS } from "@/lib/agent/execution-policy";
import { agentPosture } from "@/lib/agent/posture";
import { bundledClientCatalog } from "../../../helpers/engine-catalog";

const CATALOG = bundledClientCatalog();

const STATEMENT_BUDGETS = AGENT_WORKFLOW_BUDGETS.investigation.policy.budgets;

describe("the posture on Oxia", () => {
  const posture = agentPosture({
    catalog: CATALOG,
    mode: "agent",
    engine: "oxia",
    engineLabel: "Oxia",
    handover: false,
  });
  const rows = STATEMENT_BUDGETS.maxResultRows;

  test("claims the count of every key in the namespace, never a count over a range a command names", () => {
    // A count over a named range or prefix is refused before the network, so the rail may not offer it.
    expect(posture.body).not.toMatch(/keys in a range a command names|a range holding more than/);
    expect(posture.body).toContain("the count of every key in the namespace, never their names");
    expect(posture.body).toContain(`a namespace holding more than ${rows} keys is refused rather than counted in part`);
  });
});
