/**
 * RabbitMQ's own posture: the describe "the posture on RabbitMQ" of the shared test
 * tests/unit/lib/agent/posture.test.ts, moved here with its title, describe path, inputs and assertions kept, and that
 * file's `CATALOG` and `STATEMENT_BUDGETS` copied. The rule over every engine (a language pack's posture is the one rendered) stays in that
 * file, on the other engines' posture describes and its golden walk. RabbitMQ's switch ports or removes
 * tests/unit/db/rabbitmq/ whole and names the title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import { AGENT_WORKFLOW_BUDGETS } from "@/lib/agent/execution-policy";
import { agentPosture } from "@/lib/agent/posture";
import { bundledClientCatalog } from "../../../helpers/engine-catalog";

const CATALOG = bundledClientCatalog();

const STATEMENT_BUDGETS = AGENT_WORKFLOW_BUDGETS.investigation.policy.budgets;

describe("the posture on RabbitMQ", () => {
  const posture = agentPosture({
    catalog: CATALOG,
    mode: "agent",
    engine: "rabbitmq",
    engineLabel: "RabbitMQ",
    handover: false,
  });

  test("names exactly what the agent reads: each message's offset and body size, never a value", () => {
    expect(posture.qualifier).toBe(
      `metadata only, ${STATEMENT_BUDGETS.maxResultRows} rows and ${STATEMENT_BUDGETS.statementTimeoutMs / 1000} s per read, over a client that cannot take a message`,
    );
    expect(posture.body).toContain(
      "answers each message's offset and body size, never its body, headers, properties or routing key",
    );
    expect(posture.body).toContain("refuses a classic or quorum queue before any frame");
    expect(posture.body).not.toMatch(/payload|headers are shown|message cells/);
  });
});
