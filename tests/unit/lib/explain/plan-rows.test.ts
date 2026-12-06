/**
 * The engine-neutral plan-rows format (src/lib/explain/plan-rows.ts): the statement is sent unchanged with the execute
 * request field `plan`, and the rows the engine answers for its plan are drawn as they came, each row a node, a nested
 * record or list a node beneath it and every scalar member a line of its node's detail. Every value here is made up.
 */
import { describe, expect, test } from "bun:test";
import { DEFAULT_SQL_GRAMMAR } from "@libredb/provider-sdk/sql";
import { getExplainStrategy, resolveExplainPlan } from "@/lib/explain";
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

  test("draws each row as a node, a nested record or list beneath it, and every scalar member in its detail", () => {
    const raw = [
      {
        indexesUsed: [{ properties: "(a ASC, __name__ ASC)", query_scope: "Collection" }],
        executionStats: null,
      },
      { step: "limit", rows: 3 },
    ];
    const model = resolveExplainPlan({ format: "plan-rows", raw });
    expect(model).toEqual({
      kind: "tree",
      raw,
      root: {
        label: "Query plan",
        detail: "2 rows",
        children: [
          {
            label: "Row 1",
            detail: "executionStats: null",
            children: [
              {
                label: "indexesUsed (1)",
                children: [
                  { label: "1", detail: "properties: (a ASC, __name__ ASC); query_scope: Collection", children: [] },
                ],
              },
            ],
          },
          { label: "Row 2", detail: "step: limit; rows: 3", children: [] },
        ],
      },
    });
  });

  test("a plan that is no list of records is drawn as nothing, and a nesting past the bound is drawn as its text", () => {
    for (const raw of [null, {}, "plan", [1], [null], [[]]]) expect(planRowsStrategy.toRenderModel(raw)).toBeNull();
    let deep: unknown = { leaf: 1 };
    for (let depth = 0; depth < 40; depth += 1) deep = { inner: deep };
    const model = planRowsStrategy.toRenderModel([deep]);
    if (model === null || model.kind !== "tree") throw new Error("a deep plan row was drawn as nothing");
    let node = model.root.children[0];
    let levels = 0;
    while (node !== undefined && node.children.length > 0) {
      node = node.children[0];
      levels += 1;
    }
    expect(levels).toBeLessThanOrEqual(32);
    expect(node?.detail).toContain('"leaf":1');
  });
});
