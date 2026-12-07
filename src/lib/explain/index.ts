import type { PlanOffer } from "@/lib/db/engine-catalog/projection";
import type { ExplainFormat } from "@/lib/db/types";
import type { ExplainStrategy, Plan, StoredExplainPlan } from "./types";
import { postgresJsonStrategy } from "./postgres-json";
import { postgresTextAnalyzeStrategy, postgresTextStrategy } from "./postgres-text";
import { mysqlJsonStrategy } from "./mysql-json";
import { mysqlTextStrategy } from "./mysql-text";
import { sqliteQueryplanStrategy } from "./sqlite-queryplan";
import { couchbaseJsonStrategy } from "./couchbase-json";
import { clickhouseJsonStrategy } from "./clickhouse-json";
import { druidNativeStrategy } from "./druid-native";
import { trinoJsonStrategy } from "./trino-json";
import { duckdbJsonStrategy } from "./duckdb-json";
import { databendTextStrategy } from "./databend-text";
import { bigqueryDryRunStrategy } from "./bigquery-dryrun";
import { snowflakeJsonStrategy } from "./snowflake-json";
import { sparkTextStrategy } from "./spark-text";
import { planRowsStrategy } from "./plan-rows";

export type { ExplainMode, ExplainStrategy } from "./types";

// Exhaustive by construction: adding an ExplainFormat member without a
// registry entry is a compile error.
const registry: Record<ExplainFormat, ExplainStrategy> = {
  "postgres-json": postgresJsonStrategy,
  "postgres-text": postgresTextStrategy,
  "postgres-text-analyze": postgresTextAnalyzeStrategy,
  "mysql-json": mysqlJsonStrategy,
  "mysql-text": mysqlTextStrategy,
  "sqlite-queryplan": sqliteQueryplanStrategy,
  "couchbase-json": couchbaseJsonStrategy,
  "clickhouse-json": clickhouseJsonStrategy,
  "druid-native": druidNativeStrategy,
  "trino-json": trinoJsonStrategy,
  "duckdb-json": duckdbJsonStrategy,
  "databend-text": databendTextStrategy,
  "bigquery-dryrun": bigqueryDryRunStrategy,
  "snowflake-json": snowflakeJsonStrategy,
  "spark-text": sparkTextStrategy,
  "plan-rows": planRowsStrategy,
};

/**
 * The formats Studio holds an explain strategy for, each strategy's own format in the registry's order, frozen: the
 * names admission holds a declared explain format to (src/lib/db/studio-held-names.ts).
 */
export const EXPLAIN_FORMATS: readonly ExplainFormat[] = Object.freeze(
  Object.values(registry).map((strategy) => strategy.format),
);

/** The strategy Studio holds for `format`, or null for no format and for a format Studio holds none for. */
export function getExplainStrategy(format: string | undefined): ExplainStrategy | null {
  return format !== undefined && Object.hasOwn(registry, format) ? registry[format as ExplainFormat] : null;
}

/**
 * How a plan in `format` is asked and when, as the strategy Studio holds for it states: a statement of the engine's own
 * language its server builds, or the editor's statement sent with the execute request field `plan`
 * (`ExplainStrategy.planByRequest`); beside every run unless the strategy states `backgroundPlan: false`; and while the
 * person types only where it states `liveEstimate`. The engine catalog serves it in each engine's entry
 * (`ClientFactsEntry.editor.plan` in src/lib/db/engine-catalog/projection.ts), and the query route reads it of the
 * format the engine's record declares (`planOfferOf` in src/lib/plan/server-plan.ts).
 *
 * @throws {Error} A host defect, naming the format, for a format Studio holds no strategy for, which admission refuses.
 */
export function heldPlanOffer(format: string): PlanOffer {
  const strategy = getExplainStrategy(format);
  if (strategy === null) {
    throw new Error(
      `LibreDB Studio holds no explain strategy for the explain format ${JSON.stringify(format)}, which admission refuses: a host defect.`,
    );
  }
  return Object.freeze({
    asked: strategy.planByRequest === true ? "request" : "statement",
    background: strategy.backgroundPlan !== false,
    liveEstimate: strategy.liveEstimate === true,
  });
}

function isStoredExplainPlan(value: unknown): value is StoredExplainPlan {
  if (typeof value !== "object" || value === null || !("raw" in value)) return false;
  const format = (value as { format?: unknown }).format;
  return typeof format === "string" && Object.hasOwn(registry, format);
}

/**
 * Render boundary: QueryTab.explainPlan (unknown) -> the neutral plan the plan view draws, or null. Tolerates legacy raw
 * postgres arrays, read as the postgres-json format's stored value.
 */
export function resolveExplainPlan(value: unknown): Plan | null {
  if (isStoredExplainPlan(value)) return registry[value.format].toPlan(value.raw);
  if (Array.isArray(value)) return postgresJsonStrategy.toPlan(value);
  return null;
}
