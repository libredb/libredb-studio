/**
 * The text plan reader's pieces (`@libredb/provider-sdk/plan`): a text plan's indentation is its nesting, the tree
 * glyphs in front of a line are decoration, and fragments printed side by side at the outermost indent hang under one
 * root. The lines here are planted, so no engine is named.
 */
import { describe, expect, test } from "bun:test";
import {
  buildPlanTree,
  isPlanRecord,
  PLAN_INDENT,
  type PlanLine,
  type PlanNodeDraft,
  planCellText,
  withPlanRoot,
} from "@libredb/provider-sdk/plan";

/** A plan line of `label` at `indent`, with no child yet. */
function line(indent: number, label: string): PlanLine {
  return { indent, text: label, node: { label, children: [] } };
}

/** The labels of a drafted tree, each with its children's, for a comparison that ignores nothing else. */
function shape(node: PlanNodeDraft): unknown {
  return node.children.length === 0 ? node.label : { [node.label]: node.children.map(shape) };
}

describe("the text plan reader", () => {
  test("a line is a child of the nearest line above it that is less indented", () => {
    const roots = buildPlanTree([
      line(0, "join"),
      line(2, "scan a"),
      line(4, "filter"),
      line(2, "scan b"),
      line(0, "sort"),
    ]);

    expect(roots.map(shape)).toEqual([{ join: [{ "scan a": ["filter"] }, "scan b"] }, "sort"]);
  });

  test("several fragments at indent 0 hang under one root, and one fragment is its own root", () => {
    const fragments = buildPlanTree([line(0, "fragment 1"), line(2, "scan"), line(0, "fragment 2")]);
    const single = buildPlanTree([line(0, "only"), line(3, "child")]);

    expect(shape(withPlanRoot(fragments))).toEqual({ EXPLAIN: [{ "fragment 1": ["scan"] }, "fragment 2"] });
    expect(withPlanRoot(single)).toBe(single[0] as PlanNodeDraft);
    expect(shape(withPlanRoot(single))).toEqual({ only: ["child"] });
  });

  test("an absent or null cell reads as an empty text", () => {
    expect([
      planCellText(undefined),
      planCellText(null),
      planCellText(0),
      planCellText("x"),
      planCellText(false),
    ]).toEqual(["", "", "0", "x", "false"]);
    expect([isPlanRecord({}), isPlanRecord([]), isPlanRecord(null), isPlanRecord("x")]).toEqual([
      true,
      false,
      false,
      false,
    ]);
  });

  test("the indent run covers blanks and both glyph widths", () => {
    const narrow = "  └─scan";
    const wide = "│ └──•scan";
    const branch = "├── join";

    expect([narrow, wide, branch, "\tscan", "scan"].map((text) => text.match(PLAN_INDENT)?.[0].length)).toEqual([
      4, 5, 4, 1, 0,
    ]);
    expect(wide.slice(wide.match(PLAN_INDENT)?.[0].length)).toBe("•scan");
  });
});
