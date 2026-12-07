import { type ExplainStrategy, treePlan } from "./types";

/**
 * BigQuery has no EXPLAIN statement. Its plan is asked by request: the statement is sent unchanged with the execute
 * request field `plan`, and the package sends it as a dry-run job, which validates it and reports the bytes it would
 * scan without running or billing anything, answering one row of those bytes.
 */

interface DryRunRow {
  bytes_processed: number;
  bytes_processed_human: string;
}

function isDryRunRow(value: unknown): value is DryRunRow {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as DryRunRow).bytes_processed === "number" &&
    typeof (value as DryRunRow).bytes_processed_human === "string"
  );
}

export const bigqueryDryRunStrategy: ExplainStrategy = {
  format: "bigquery-dryrun",
  // A dry run is free, so the editor prices the statement while it is typed.
  liveEstimate: true,
  // The statement is the caller's text, sent with the execute request field plan.
  planByRequest: true,
  // A dry run never executes, so every statement kind is safe and estimate equals analyze.
  buildSql(sql) {
    return sql;
  },
  extractPlan(result) {
    return result.rows?.[0] ?? null;
  },
  // The dry run's plan carries what it would process, as BigQuery words the amount, for the editor's live estimate.
  toPlan(raw) {
    const plan = treePlan(bigqueryDryRunStrategy.toRenderModel(raw));
    return plan === null || !isDryRunRow(raw) ? plan : { ...plan, processed: raw.bytes_processed_human };
  },
  toRenderModel(raw) {
    if (!isDryRunRow(raw)) return null;
    return {
      kind: "tree",
      root: {
        label: `Dry run: ${raw.bytes_processed_human} would be processed`,
        detail: `${raw.bytes_processed.toLocaleString("en-US")} bytes`,
        children: [],
      },
      raw,
    };
  },
};
