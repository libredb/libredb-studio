/**
 * The plan view's one reader of a plan it is handed (src/lib/plan/read-plan.ts): the plan the query route drew, stored
 * on a tab, or carried by an agent artifact. It answers the value as handed where it is a plan, and null for any other
 * value, so the view is never handed a value it would fail to draw.
 */
import { describe, expect, test } from "bun:test";
import { readPlan } from "@/lib/plan/read-plan";

const STEP = { label: "Scan", children: [] };

describe("readPlan", () => {
  test("a plan is answered as handed: a tree plan, a costed plan, a costed plan with no root, an estimate", () => {
    const tree = { root: { label: "Join", detail: "hash", children: [STEP, { ...STEP, label: "Index" }] }, raw: "x" };
    const costed = {
      root: { ...STEP, role: "full-scan", metrics: { estRows: 3 } },
      raw: [{ Plan: {} }],
      costing: {
        executed: false,
        plannedRows: 3,
        executionTimeMs: 0,
        totalRows: 3,
        totalCost: 1,
        findings: [],
        insights: [],
      },
    };
    const unread = { ...costed, root: null };
    const estimate = { root: STEP, raw: [], processed: "1.2 GB" };
    for (const plan of [tree, costed, unread, estimate]) expect(readPlan(plan) as unknown).toBe(plan);
  });

  test("a value that is no plan is answered as null", () => {
    for (const value of [
      undefined,
      null,
      "Seq Scan",
      [STEP],
      // What a tab held before the server drew its plans: a format's name and the rows it read.
      { format: "postgres-json", raw: [{ Plan: {} }] },
      // A legacy tab value: the raw array of one engine's plan.
      [{ Plan: { "Node Type": "Seq Scan" } }],
      { root: STEP },
      { root: "Scan", raw: "" },
      { root: { children: [] }, raw: "" },
      { root: { label: "Scan" }, raw: "" },
      { root: { label: "Scan", children: [{ label: 1, children: [] }] }, raw: "" },
      { root: STEP, raw: "", costing: { findings: [] } },
      { root: STEP, raw: "", costing: "costed" },
      { root: STEP, raw: "", processed: 12 },
    ]) {
      expect(readPlan(value)).toBeNull();
    }
  });
});
