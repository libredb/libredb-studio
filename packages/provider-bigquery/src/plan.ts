/**
 * BigQuery's plan, in its explain format `bigquery-dryrun`: the plan renderer its manifest names under `editor.plan`,
 * served in the record's function table (`BIGQUERY_FUNCTIONS`, ./functions), which Studio's server calls to draw the
 * plan from the rows the dry run answered. Moved from Studio's `bigquery-dryrun` explain strategy with its reading
 * unchanged.
 *
 * BigQuery has no EXPLAIN statement. Its plan is asked by request: the statement is sent unchanged with the execute
 * request field `plan`, and the package sends it as a dry-run job, which validates it and reports the bytes it would
 * scan without running or billing anything, answering one row of those bytes (./provider). The manifest names no plan
 * statement function, so Studio asks the plan by request, and it states `background` and `liveEstimate`: a dry run is
 * free, so the plan is asked beside every run and the editor prices the statement while it is typed.
 */
import type { PlanRenderFunction } from "@libredb/provider-sdk/calls";
import type { Plan } from "@libredb/provider-sdk/plan";

/** The explain format the manifest states (`editor.explainFormat`), the only format this function reads. */
const FORMAT = "bigquery-dryrun";

/** @throws {TypeError} Naming the format, for a format other than the one the manifest states. */
function assertFormat(format: string): void {
  if (format !== FORMAT) {
    throw new TypeError(`BigQuery's plan functions read the explain format ${FORMAT}, not ${format}`);
  }
}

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

// The dry run's plan carries what it would process, as BigQuery words the amount, for the editor's live estimate.
function toPlan(raw: unknown): Plan | null {
  if (!isDryRunRow(raw)) return null;
  return {
    root: {
      label: `Dry run: ${raw.bytes_processed_human} would be processed`,
      detail: `${raw.bytes_processed.toLocaleString("en-US")} bytes`,
      children: [],
    },
    raw,
    processed: raw.bytes_processed_human,
  };
}

/**
 * The plan drawn from the one row the dry run answered; null for rows that hold no dry run row.
 *
 * @throws {TypeError} For a format other than `bigquery-dryrun`.
 */
export const renderPlan: PlanRenderFunction = (format, rows) => {
  assertFormat(format);
  return toPlan(rows[0] ?? null);
};
