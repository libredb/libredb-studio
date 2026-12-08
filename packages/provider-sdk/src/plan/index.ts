/**
 * `@libredb/provider-sdk/plan`: the plan tree a provider package's plan reader answers and Studio's plan view draws
 * (`Plan`, its steps `PlanNode` and their drafts `PlanNodeDraft`, a costed plan's `PlanCosting`, and the mode a plan is
 * asked in, `PlanMode`); the pieces a reader of a text plan builds its tree with (`PLAN_INDENT`, `buildPlanTree`,
 * `withPlanRoot`, `isPlanRecord` and `planCellText`); and the two formatters of a plan's amounts, `formatPlanNumber`
 * and `formatPlanTime`, which the view and a reader's findings word one amount with.
 * Each is pure and names no engine, and the entry imports nothing outside its own directory, so it loads in a browser
 * as on a server. The package root re-exports it.
 */
export { formatPlanNumber, formatPlanTime } from "./format";
export { buildPlanTree, isPlanRecord, PLAN_INDENT, type PlanLine, planCellText, withPlanRoot } from "./text-plan";
export type {
  Plan,
  PlanCosting,
  PlanFinding,
  PlanInsight,
  PlanMode,
  PlanNode,
  PlanNodeDraft,
  PlanNodeMetrics,
  PlanNodeRole,
} from "./types";
