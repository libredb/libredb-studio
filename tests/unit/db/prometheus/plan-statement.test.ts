/**
 * Prometheus's plan draft cases: describe "the drafted statement is read out of the closing prose" > "a PromQL block is
 * not the deliverable of a run on another engine" and "a PromQL block is still the deliverable of a Prometheus run",
 * with the comment above them, and describe "an engine whose statements are not SQL is not judged by a SQL reader
 * (#414)" > "a PromQL draft is declined the same way: the reader speaks SQL and nothing else (#1085)", moved out of the
 * shared test tests/unit/lib/agent/plan-statement.test.ts with their titles, describe paths, inputs, assertions and
 * comments kept (the PostgreSQL inventory copied). The rules over every engine stay in that file: a block under a
 * language tag one type-id runs is the deliverable of that engine's run and of no other's on "a Cypher block is the
 * deliverable of a Neo4j run, and of no other engine's", and a language the guard cannot read is declined on the
 * MongoDB and Cypher titles. Prometheus's switch ports or removes tests/unit/db/prometheus/ and names each title here in
 * its case table.
 */
import { describe, expect, test } from "bun:test";
import { readPlanStatement } from "@/lib/agent/plan-draft";
import { validatePlanStatement } from "@/lib/agent/plan-statement";
import type { AgentInventory } from "@/lib/agent/types";
import { BUNDLED_FENCE_TAGS, bundledDraftConnection } from "../../../helpers/bundled-fence-tags";

/** The shared file's PostgreSQL capture: the inventory the run HAS, which the identifier check still declines. */
const INVENTORY: AgentInventory = {
  objects: [
    { name: "public.film", kind: "table", columns: [], indexes: [] },
    { name: "public.actor", kind: "table", columns: [], indexes: [] },
    { name: "public.film_ratings", kind: "view", columns: [], indexes: [] },
  ],
  kinds: [
    { id: "table", role: "relation", label: "Table", labelPlural: "Tables" },
    { id: "view", role: "relation", label: "View", labelPlural: "Views" },
  ],
};

describe("the drafted statement is read out of the closing prose", () => {
  /*
    #1085. `promql` is a language tag, and it still names one engine: every PromQL server this
    product reaches, VictoriaMetrics included, connects through the `prometheus` type-id. So a
    PromQL block on any other connection is the shared file's `mysql` case, and a monitoring question
    invites exactly that shape: the exporter metric first, then the SQL that answers the question.
    Read as naming no engine, the PromQL was filed as this run's PostgreSQL statement.
  */
  test("a PromQL block is not the deliverable of a run on another engine", () => {
    const promql = ["```promql", "pg_replication_lag_seconds > 30", "```"].join("\n");
    const sql = ["```postgres", "SELECT client_addr, replay_lag FROM pg_stat_replication;", "```"].join("\n");

    expect(readPlanStatement(promql, BUNDLED_FENCE_TAGS, bundledDraftConnection("postgres"))).toEqual({
      kind: "absent",
    });
    expect(
      readPlanStatement([promql, "", sql].join("\n"), BUNDLED_FENCE_TAGS, bundledDraftConnection("postgres")),
    ).toEqual({
      kind: "statement",
      sql: "SELECT client_addr, replay_lag FROM pg_stat_replication;",
      tag: "postgres",
    });
  });

  test("a PromQL block is still the deliverable of a Prometheus run", () => {
    const expression = "sum by (job) (rate(prometheus_http_requests_total[5m]))";
    const promql = ["```promql", expression, "```"].join("\n");

    expect(readPlanStatement(promql, BUNDLED_FENCE_TAGS, bundledDraftConnection("prometheus"))).toEqual({
      kind: "statement",
      sql: expression,
      tag: "promql",
    });
    // With no connection to contradict, a named engine rejects nothing, the rule every tag follows.
    expect(readPlanStatement(promql, BUNDLED_FENCE_TAGS)).toEqual({
      kind: "statement",
      sql: expression,
      tag: "promql",
    });
  });
});

describe("an engine whose statements are not SQL is not judged by a SQL reader (#414)", () => {
  test("a PromQL draft is declined the same way: the reader speaks SQL and nothing else (#1085)", () => {
    const PROMQL = "sum by (job) (rate(prometheus_http_requests_total[5m]))";

    expect(validatePlanStatement(PROMQL, INVENTORY, "promql")).toEqual({
      readOnly: false,
      guardApplicable: false,
      identifiers: { kind: "not-applicable" },
    });
    expect(validatePlanStatement(PROMQL, null, "promql").identifiers).toEqual({ kind: "not-applicable" });
    // The control: the same text on a SQL engine is judged, and the guard objects to it.
    expect(validatePlanStatement(PROMQL, INVENTORY, "sql").guardViolation).toBe("NON_READ_STATEMENT");
  });
});
