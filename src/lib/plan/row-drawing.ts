/**
 * Studio's row drawing: the plan Studio's server draws from the rows a plan request answered, where the engine's package
 * names no renderer (`editor.plan.render` left out). The rows are drawn as they came, whatever their members: each row
 * a node, a nested record or list a node beneath it, and every scalar member a line of its node's detail. It reads no
 * member by name and names no engine and no format. Server only: the browser receives the drawn plan.
 */
import type { Plan, PlanNodeDraft } from "@libredb/provider-sdk/plan";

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
function valueNode(label: string, value: unknown, depth: number): PlanNodeDraft {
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
 * The plan of `rows`, the rows a plan request answered, drawn as they came: a root naming how many rows there are, one
 * node per row beneath it, and `rows` as the plan's raw value; null for a value that is no list of records.
 */
export function drawPlanRows(rows: unknown): Plan | null {
  if (!Array.isArray(rows) || !rows.every((row) => isRecord(row))) return null;
  return {
    root: {
      label: "Query plan",
      detail: `${rows.length} ${rows.length === 1 ? "row" : "rows"}`,
      children: rows.map((row, index) => valueNode(`Row ${index + 1}`, row, 1)),
    },
    raw: rows,
  };
}
