import { describe, expect, test } from "bun:test";
import { agentPlanReading, summarisePlan } from "@/lib/agent/plan-summary";
import type { ExplainFormat } from "@/lib/db/types";
import { getExplainStrategy } from "@/lib/explain";

/**
 * The agent reads a plan in a format Studio holds a strategy for only through that strategy's reading
 * (`ExplainStrategy.agentReading`, resolved by `agentPlanReading` in src/lib/agent/plan-summary.ts), so which formats
 * carry a reading, and which of the gate's two rules each one asks for, is pinned here. A format gains a reading only
 * in the change that verifies its reader against the engine's grammar, and that change moves this table on purpose.
 */
const READINGS: Readonly<Record<ExplainFormat, { costed: boolean } | null>> = {
  "postgres-json": { costed: true },
  "postgres-text": null,
  "postgres-text-analyze": null,
  "mysql-json": null,
  "mysql-text": null,
  "sqlite-queryplan": { costed: false },
  "couchbase-json": null,
  "clickhouse-json": null,
  "druid-native": null,
  "trino-json": null,
  "duckdb-json": null,
  "databend-text": null,
  "bigquery-dryrun": null,
  "snowflake-json": null,
  "spark-text": null,
  "plan-rows": null,
};

const FORMATS = Object.keys(READINGS) as ExplainFormat[];

describe("the agent's plan readings live in the explain strategies", () => {
  test("only the verified formats carry a reading, each with its rule", () => {
    for (const format of FORMATS) {
      const reading = getExplainStrategy(format)?.agentReading;
      expect(reading === undefined ? null : { costed: reading.costed }, format).toEqual(READINGS[format]);
    }
  });

  test("the reading a run on a held format weighs is the format's own, and summarisePlan answers what it answers", () => {
    const rows: Record<string, unknown>[][] = [
      [{ "QUERY PLAN": [{ Plan: { "Node Type": "Index Scan", "Plan Rows": 3, "Total Cost": 8.3 } }] }],
      [{ id: 2, parent: 0, notused: 0, detail: "SEARCH t USING INDEX ix (a=?)" }],
      [{ id: 2, parent: 0, notused: 0, detail: "SCAN t" }, { nothing: true }],
      [],
    ];
    for (const format of FORMATS) {
      const reading = getExplainStrategy(format)?.agentReading;
      // A held format is read by its strategy and never by the engine's record, so the engine id is one no catalog serves.
      const weighed = agentPlanReading("an-engine-no-catalog-serves", format);
      expect(weighed, format).toBe(reading ?? "unverified");
      for (const plan of rows) {
        expect(summarisePlan(weighed, plan), format).toEqual(
          reading === undefined ? { access: "unknown" } : reading.summarise(plan),
        );
      }
    }
  });

  test("each reading object is frozen, so no caller can change a reading's rule in place", () => {
    for (const format of FORMATS) {
      const reading = getExplainStrategy(format)?.agentReading;
      if (reading !== undefined) expect(Object.isFrozen(reading), format).toBe(true);
    }
  });
});
