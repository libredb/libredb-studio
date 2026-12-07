import { type ExplainPlanInput, type ExplainStrategy, type ExplainTreeNode, treePlan } from "./types";

/**
 * How deep a plan row is drawn: a record or list nested deeper is drawn as its JSON text in its node's detail, so a
 * plan of any shape draws a bounded tree.
 */
const PLAN_ROW_MAX_DEPTH = 32;

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Whether `value` is drawn as a node of its own: a record or a list. */
const isNested = (value: unknown): boolean => typeof value === "object" && value !== null;

/** A scalar as its node's detail reads it: a text as written, anything else as JSON. */
const scalarText = (value: unknown): string => (typeof value === "string" ? value : JSON.stringify(value));

/**
 * The node of `value` under `label`, at `depth` below the plan's root: a list as a node naming its length with one
 * node per item, numbered from one; a record as a node whose detail holds its scalar members, `key: value` in member
 * order, with one node per nested member; a scalar as a node whose detail is its text; and a record or list past
 * `PLAN_ROW_MAX_DEPTH` as a node whose detail is its JSON text.
 */
function valueNode(label: string, value: unknown, depth: number): ExplainTreeNode {
  if (isNested(value) && depth >= PLAN_ROW_MAX_DEPTH) return { label, detail: JSON.stringify(value), children: [] };
  if (Array.isArray(value)) {
    return {
      label: `${label} (${value.length})`,
      children: value.map((item, index) => valueNode(String(index + 1), item, depth + 1)),
    };
  }
  if (!isRecord(value)) return { label, detail: scalarText(value), children: [] };
  const entries = Object.entries(value);
  const details = entries
    .filter(([, member]) => !isNested(member))
    .map(([key, member]) => `${key}: ${scalarText(member)}`);
  return {
    label,
    ...(details.length > 0 && { detail: details.join("; ") }),
    children: entries
      .filter(([, member]) => isNested(member))
      .map(([key, member]) => valueNode(key, member, depth + 1)),
  };
}

/**
 * The plan of an engine whose session plans a statement when it is sent with the execute request field `plan`
 * (`planByRequest`), drawn as the rows it answered, whatever their members: Studio reads no member by name, so the format
 * names no engine. The statement is the editor's own, sent unchanged, and the engine plans it without running it.
 */
export const planRowsStrategy: ExplainStrategy = {
  format: "plan-rows",
  // An engine may bill a plan request like a query, so an ordinary run sends none; the Explain button still does.
  backgroundPlan: false,
  planByRequest: true,
  // The statement is planned, never run, in either mode, so estimate equals analyze.
  buildSql(sql) {
    return sql;
  },
  extractPlan(result) {
    return result.rows ?? [];
  },
  toPlan: (raw) => treePlan(planRowsStrategy.toRenderModel(raw)),
  toRenderModel(raw): ExplainPlanInput | null {
    if (!Array.isArray(raw) || !raw.every(isRecord)) return null;
    return {
      kind: "tree",
      root: {
        label: "Query plan",
        detail: `${raw.length} ${raw.length === 1 ? "row" : "rows"}`,
        children: raw.map((row, index) => valueNode(`Row ${index + 1}`, row, 1)),
      },
      raw,
    };
  },
};
