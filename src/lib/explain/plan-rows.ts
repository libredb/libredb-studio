import { drawPlanRows } from "@/lib/plan/row-drawing";
import type { ExplainStrategy } from "./types";

/**
 * The plan of an engine whose session plans a statement when it is sent with the execute request field `plan`
 * (`planByRequest`), drawn as the rows it answered by Studio's row drawing (`drawPlanRows`), whatever their members:
 * Studio reads no member by name, so the format names no engine. The statement is the editor's own, sent unchanged,
 * and the engine plans it without running it.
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
  toPlan: drawPlanRows,
};
