/**
 * The engine-neutral plan-rows format (src/lib/explain/plan-rows.ts): the statement is sent unchanged with the execute
 * request field `plan`, and the rows the engine answers for its plan are drawn by Studio's row drawing, whose own tests
 * are tests/unit/lib/plan/row-drawing.test.ts. Every value here is made up.
 */
import { describe, expect, test } from "bun:test";
import { DEFAULT_SQL_GRAMMAR } from "@libredb/provider-sdk/sql";
import { getExplainStrategy } from "@/lib/explain";
import { planRowsStrategy } from "@/lib/explain/plan-rows";

describe("the plan-rows format", () => {
  test("sends the statement as written, asks no plan beside a run, and keeps every row the plan answered", () => {
    expect(getExplainStrategy("plan-rows")).toBe(planRowsStrategy);
    expect(planRowsStrategy.planByRequest).toBe(true);
    expect(planRowsStrategy.backgroundPlan).toBe(false);
    expect(planRowsStrategy.liveEstimate).toBeUndefined();
    for (const mode of ["estimate", "analyze"] as const) {
      expect(planRowsStrategy.buildSql('db.collection("a").where("b", "==", 1)', mode, DEFAULT_SQL_GRAMMAR)).toBe(
        'db.collection("a").where("b", "==", 1)',
      );
    }
    const rows = [{ step: "scan" }, { step: "filter" }];
    expect(planRowsStrategy.extractPlan({ rows })).toEqual(rows);
    expect(planRowsStrategy.extractPlan({})).toEqual([]);
  });
});
