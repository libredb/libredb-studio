import type { PlanNodeDraft } from "./types";

/**
 * What every engine that answers EXPLAIN as text has in common: indentation is the nesting, and the tree glyphs drawn
 * in front of a line are decoration on top of it.
 *
 * A reader of a text plan, whether its engine answers one row per plan line or the whole plan in a single cell, cuts
 * each line's indent with `PLAN_INDENT`, builds the tree with `buildPlanTree` and answers one root with
 * `withPlanRoot`. None of them needs to know which engine it is talking to: each reads the shape of what came back,
 * which is what keeps one reader per format from becoming one branch per engine.
 */

/**
 * The leading run that means "deeper", not "content": whitespace and the box glyphs these engines draw their trees
 * with. Engines draw a branch two glyphs wide (`└─`, `├─`, `│`) or three (`└──`, `├──`, `│`), which is why the class
 * covers both widths: its length is the indent, and what follows it is the label, so `└──•scan` reads as `•scan` at
 * indent 4.
 */
export const PLAN_INDENT = /^[\s│├└─]*/u;

/** One line of a text plan: its indent, its text past the indent, and the step it drafts. */
export interface PlanLine {
  readonly indent: number;
  readonly text: string;
  readonly node: PlanNodeDraft;
}

/** Whether `value` is a plain record: an object, not null and not a list. */
export function isPlanRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Absent and null cells render as nothing rather than as the words "null"/"undefined". */
export function planCellText(value: unknown): string {
  return value === null || value === undefined ? "" : String(value);
}

/**
 * Indentation is the only nesting these engines publish, so a stack turns it into a tree: a line is a child of the
 * nearest line above it that is less indented.
 */
export function buildPlanTree(lines: readonly PlanLine[]): PlanNodeDraft[] {
  const roots: PlanNodeDraft[] = [];
  const stack: PlanLine[] = [];
  for (const line of lines) {
    while (stack.length > 0 && stack[stack.length - 1].indent >= line.indent) stack.pop();
    const parent = stack[stack.length - 1];
    if (parent === undefined) roots.push(line.node);
    else parent.node.children.push(line.node);
    stack.push(line);
  }
  return roots;
}

/**
 * One tree to render.
 *
 * Several engines print more than one fragment at indent 0 and none of them is the parent of the others: plan
 * fragments side by side, a line above the plan that says where it runs, sections below it that name its source and
 * its target. A synthetic root is the only honest way to show all of them.
 */
export function withPlanRoot(roots: readonly PlanNodeDraft[]): PlanNodeDraft {
  return roots.length === 1 ? roots[0] : { label: "EXPLAIN", children: [...roots] };
}
