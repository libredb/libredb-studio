import type { ExplainFormat } from "@/lib/db/types";
import type { ExplainPlanInput, ExplainStrategy, StoredExplainPlan } from "./types";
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
export type { ExplainPlanInput } from "./types";
/** The costed plan's analysis the plan view draws, read where the costed format's strategy reads it. */
export { analyzePlan, type PlanAnalysis, wasExecuted } from "./postgres-json";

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

export function getExplainStrategy(format: ExplainFormat | undefined): ExplainStrategy | null {
  return format ? registry[format] : null;
}

function isStoredExplainPlan(value: unknown): value is StoredExplainPlan {
  if (typeof value !== "object" || value === null || !("raw" in value)) return false;
  const format = (value as { format?: unknown }).format;
  return typeof format === "string" && Object.hasOwn(registry, format);
}

/** Render boundary: QueryTab.explainPlan (unknown) -> tagged render model. Tolerates legacy raw postgres arrays. */
export function resolveExplainPlan(value: unknown): ExplainPlanInput | null {
  if (isStoredExplainPlan(value)) return registry[value.format].toRenderModel(value.raw);
  if (Array.isArray(value)) return postgresJsonStrategy.toRenderModel(value);
  return null;
}
