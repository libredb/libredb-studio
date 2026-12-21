/**
 * The plan view's one reader of a plan it is handed: the plan the query route drew from the rows its plan request
 * answered, stored on a tab as it arrived, or the plan an agent artifact carries. The browser reads no row of a plan: the
 * server drew it (src/lib/plan/server-plan.ts), so this module only tells a plan from any other value.
 */
import type { Plan } from "@libredb/provider-sdk/plan";

/** Whether `value` is a non-null object that is not an array. */
function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Whether `root` and every step beneath it is a step the view draws: an object with a text `label` and a list of
 * `children`. Walked with a list rather than by recursion, so no depth of a handed value can overflow the stack.
 */
function isStepTree(root: unknown): boolean {
  const pending: unknown[] = [root];
  while (pending.length > 0) {
    const step = pending.pop();
    if (!isObject(step) || typeof step.label !== "string" || !Array.isArray(step.children)) return false;
    for (const child of step.children) pending.push(child);
  }
  return true;
}

/**
 * `value` where it is a plan, or null: an object holding `raw`, whose `root` is null or a step tree, whose `costing`,
 * where present, holds its `findings` and `insights` lists, and whose `processed`, where present, is text. Any other
 * value is no plan, so the view draws none: a value a tab held before the server drew its plans (a format's name with
 * the rows it read) among them.
 */
export function readPlan(value: unknown): Plan | null {
  if (!isObject(value) || !("raw" in value) || !("root" in value)) return null;
  if (value.root !== null && !isStepTree(value.root)) return null;
  if (value.costing !== undefined) {
    const costing = value.costing;
    if (!isObject(costing) || !Array.isArray(costing.findings) || !Array.isArray(costing.insights)) return null;
  }
  if (value.processed !== undefined && typeof value.processed !== "string") return null;
  return value as unknown as Plan;
}
