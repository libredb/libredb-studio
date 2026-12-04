/**
 * Kubernetes' own posture: the describe "the posture on Kubernetes" of the shared test
 * tests/unit/lib/agent/posture.test.ts, moved here with its titles, describe path, inputs and assertions kept, and that
 * file's `CATALOG` and `STATEMENT_BUDGETS` copied. The rule over every engine (a language pack's posture is the one
 * rendered) stays in that file, on the other engines' posture describes and its golden walk. Kubernetes' switch ports
 * or removes tests/unit/db/kubernetes/ and names each title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import { AGENT_WORKFLOW_BUDGETS } from "@/lib/agent/execution-policy";
import { agentPosture, autoExecuteTerms } from "@/lib/agent/posture";
import { bundledClientCatalog } from "../../../helpers/engine-catalog";

const CATALOG = bundledClientCatalog();
const STATEMENT_BUDGETS = AGENT_WORKFLOW_BUDGETS.investigation.policy.budgets;

describe("the posture on Kubernetes", () => {
  const posture = agentPosture({
    catalog: CATALOG,
    mode: "agent",
    engine: "kubernetes",
    engineLabel: "Kubernetes",
    handover: false,
  });
  const rows = STATEMENT_BUDGETS.maxResultRows;
  const seconds = STATEMENT_BUDGETS.statementTimeoutMs / 1000;

  test("says Studio's request allowlist and RBAC bound it, never that the engine or the database does", () => {
    expect(posture.tone).toBe("reads");
    expect(posture.body).toContain("request allowlist");
    expect(posture.body).toContain("RBAC");
    expect(posture.body).not.toMatch(/database-enforced|database-native|refused by the engine|the database enforces/);
  });

  test("names both identities the agent may run as, and recommends a view token", () => {
    expect(posture.body).toContain("agent token");
    expect(posture.body).toContain("view");
  });

  test("states the reviewed wording, with the figures read from the policy row", () => {
    expect(posture.headline).toBe("Reads only");
    expect(posture.qualifier).toBe(
      `${rows} rows and ${seconds} s per statement, enforced by Studio's request allowlist`,
    );
    expect(posture.title).toBe("Agent mode reads, under a boundary Studio enforces");
    expect(posture.body).toBe(
      `Agent mode runs kubectl reads it wrote itself, bounded to ${rows} rows and ${seconds} seconds each. Studio's request allowlist admits reads only, checked on the final request before it is sent, and the identity's RBAC decides what is visible: the agent runs on the connection's agent token when one is set, and on the connection's own token otherwise, so give it a token bound to view. Values Studio masks, such as env values, annotation values, ConfigMap data and Secret names and values, never reach the model. Nothing reaches your editor.`,
    );
  });

  test("a hand-over tick widens nothing, because no hand-over is offered on this engine", () => {
    const ticked = agentPosture({
      catalog: CATALOG,
      mode: "agent",
      engine: "kubernetes",
      engineLabel: "Kubernetes",
      handover: true,
    });

    expect(ticked).toEqual(posture);
  });

  test("the SQL posture is unchanged", () => {
    const sql = agentPosture({
      catalog: CATALOG,
      mode: "agent",
      engine: "postgres",
      engineLabel: "PostgreSQL",
      handover: false,
    });
    expect(sql.body).toContain("in a read-only session the database enforces");
  });

  test("the engine-less arms no longer call every listed engine database-native", () => {
    const unsupported = agentPosture({
      catalog: CATALOG,
      mode: "agent",
      engine: "spark",
      engineLabel: "Apache Spark",
      handover: false,
    });
    expect(unsupported.body).not.toContain("database-native");
    expect(unsupported.body).toContain("Kubernetes");
    const unresolved = agentPosture({
      catalog: CATALOG,
      mode: "agent",
      engine: null,
      engineLabel: "",
      handover: false,
    });
    expect(unresolved.body).not.toContain("database-native");
    expect(unresolved.body).toContain("Kubernetes");
  });

  test("autoExecuteTerms on kubectl says no hand-over runs there", () => {
    expect(autoExecuteTerms("data-analysis", "kubectl")).toContain("never run in your editor");
    expect(autoExecuteTerms("data-analysis", "kubectl")).toBe(
      "A kubectl answer is never run in your editor: the hand-over is not offered on this engine, so the run produces its answer on its own read-only path only.",
    );
  });
});
