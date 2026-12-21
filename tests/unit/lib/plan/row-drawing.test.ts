/**
 * Studio's row drawing (src/lib/plan/row-drawing.ts): what the server's plan seam draws for an engine whose package names
 * no renderer. The rows the engine answered for its plan are drawn as they came, each row a node, a nested record or list
 * a node beneath it and every scalar member a line of its node's detail. Every value here is made up.
 */
import { describe, expect, test } from "bun:test";
import { drawPlanRows } from "@/lib/plan/row-drawing";

describe("Studio's row drawing", () => {
  test("draws every row the plan answered, and no row as a plan of no step", () => {
    const rows = [{ step: "scan" }, { step: "filter" }];
    expect(drawPlanRows(rows)).toEqual({
      raw: rows,
      root: {
        label: "Query plan",
        detail: "2 rows",
        children: [
          { label: "Row 1", detail: "step: scan", children: [] },
          { label: "Row 2", detail: "step: filter", children: [] },
        ],
      },
    });
    expect(drawPlanRows([])).toEqual({ raw: [], root: { label: "Query plan", detail: "0 rows", children: [] } });
  });

  test("draws each row as a node, a nested record or list beneath it, and every scalar member in its detail", () => {
    const raw = [
      {
        indexesUsed: [{ properties: "(a ASC, __name__ ASC)", query_scope: "Collection" }],
        executionStats: null,
      },
      { step: "limit", rows: 3 },
    ];
    expect(drawPlanRows(raw)).toEqual({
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

  test("a value that is no list of records is drawn as nothing, and a nesting past the bound is drawn as its text", () => {
    for (const raw of [null, {}, "plan", [1], [null], [[]]]) expect(drawPlanRows(raw)).toBeNull();
    let deep: unknown = { leaf: 1 };
    for (let depth = 0; depth < 40; depth += 1) deep = { inner: deep };
    const model = drawPlanRows([deep]);
    if (model === null || model.root === null) throw new Error("a deep plan row was drawn as nothing");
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
