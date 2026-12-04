/**
 * InfluxDB's plan draft cases: describe "the drafted statement is read out of the closing prose" > "an InfluxQL block
 * is the deliverable of an InfluxDB run, and of no other engine's", with the comment above it, and describe "an engine
 * whose statements are not SQL is not judged by a SQL reader (#414)" > "an InfluxQL draft is declined the same way: the
 * reader speaks SQL and nothing else (InfluxDB spec 6.5)", moved out of the shared test
 * tests/unit/lib/agent/plan-statement.test.ts with their titles, describe paths, inputs, assertions and comments kept
 * (the PostgreSQL inventory copied). The rules over every engine stay in that file: a block under a language tag one
 * type-id runs is the deliverable of that engine's run and of no other's on "a Cypher block is the deliverable of a
 * Neo4j run, and of no other engine's", and a language the guard cannot read is declined on the MongoDB and Cypher
 * titles. The pair's switch ports or removes tests/unit/db/influxdb/ and names each title here in its case table.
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
    InfluxDB spec 6.5. `influxql` is a language tag that names one engine, `influxdb` (the rule of a
    language tag one type-id runs): its block is the deliverable of an InfluxDB run and of no other
    engine's, and an InfluxDB 3 run, whose language is DataFusion SQL, is another engine.
  */
  test("an InfluxQL block is the deliverable of an InfluxDB run, and of no other engine's", () => {
    const statement = 'SELECT * FROM "home".."cpu" WHERE time > now() - 1h';
    const influxql = ["```influxql", statement, "```"].join("\n");
    const influxdb = ["```influxdb", statement, "```"].join("\n");

    expect(readPlanStatement(influxql, BUNDLED_FENCE_TAGS, bundledDraftConnection("postgres"))).toEqual({
      kind: "absent",
    });
    expect(readPlanStatement(influxql, BUNDLED_FENCE_TAGS, bundledDraftConnection("influxdb3"))).toEqual({
      kind: "absent",
    });
    expect(readPlanStatement(influxql, BUNDLED_FENCE_TAGS, bundledDraftConnection("influxdb"))).toEqual({
      kind: "statement",
      sql: statement,
      tag: "influxql",
    });
    expect(readPlanStatement(influxdb, BUNDLED_FENCE_TAGS, bundledDraftConnection("influxdb"))).toEqual({
      kind: "statement",
      sql: statement,
      tag: "influxdb",
    });
    expect(readPlanStatement(influxdb, BUNDLED_FENCE_TAGS, bundledDraftConnection("influxdb3"))).toEqual({
      kind: "absent",
    });
  });
});

describe("an engine whose statements are not SQL is not judged by a SQL reader (#414)", () => {
  test("an InfluxQL draft is declined the same way: the reader speaks SQL and nothing else (InfluxDB spec 6.5)", () => {
    // Correct as a fall-through (`plan-statement.ts`, `language !== "sql"`): the draft meets the InfluxQL read
    // policy when the user runs it. A regex holding `\/` is the text the SQL guard would misread.
    const INFLUXQL = 'SELECT mean("temp") FROM "home".."cpu" WHERE "room" =~ /kitchen\\/a/ AND time > now() - 1h';

    expect(validatePlanStatement(INFLUXQL, INVENTORY, "influxql")).toEqual({
      readOnly: false,
      guardApplicable: false,
      identifiers: { kind: "not-applicable" },
    });
    expect(validatePlanStatement(INFLUXQL, null, "influxql").identifiers).toEqual({ kind: "not-applicable" });
  });
});
