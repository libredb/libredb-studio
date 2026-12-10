/**
 * Couchbase's plan, in its explain format `couchbase-json`: the two functions its manifest names under `editor.plan`,
 * served in the record's function table (`COUCHBASE_FUNCTIONS`, ./overlay), which Studio's server calls to build the
 * statement that asks a plan and to draw the plan from the rows it answered. Moved from Studio's `couchbase-json`
 * explain strategy with its readings unchanged.
 *
 * Couchbase's `EXPLAIN` never executes the statement, so a plan asked as an estimate and one asked as an analyze are
 * built alike, and the manifest asks one beside a run (`background`).
 *
 * The statement's leading keyword is read under the SDK's default grammar, as Studio's strategy read it, and the
 * grammar handed is not read. Measured over Studio's plan statement corpus of 342 texts (2026-12-08): the two readings
 * differ on 20 texts, each a statement behind a line comment that a lone carriage return ends, which Couchbase's
 * grammar ends there and the default one does not. Studio's route refuses each of them first, as more than one
 * statement under the engine's grammar, so the reading changes no request's answer.
 */
import type { PlanRenderFunction, PlanStatementFunction } from "@libredb/provider-sdk/calls";
import { isPlanRecord as isRecord, type Plan, type PlanNodeDraft } from "@libredb/provider-sdk/plan";
import { classifySelectPrefix } from "@libredb/provider-sdk/sql";

/** The explain format the manifest states (`editor.explainFormat`), the one format these functions read. */
const FORMAT = "couchbase-json";

/** @throws {TypeError} Naming the format, for a format other than the one the manifest states. */
function assertFormat(format: string): void {
  if (format !== FORMAT) {
    throw new TypeError(`Couchbase's plan functions read the explain format ${FORMAT}, not ${format}`);
  }
}

/** How many wrapper layers toPlanRoot peels before giving up. */
const MAX_UNWRAP_DEPTH = 4;

/** Keys whose values compose the qualified keyspace path, in path order. */
const KEYSPACE_PATH_KEYS = ["bucket", "scope", "keyspace"] as const;

/**
 * A node of a Couchbase EXPLAIN plan. "#operator" is the discriminator; child
 * operators hang off tilde-prefixed keys - "~children" (array) on Sequence and
 * friends, "~child" (single operator) on Parallel - so both forms are walked.
 */
interface CouchbaseOperator {
  "#operator": string;
  [key: string]: unknown;
}

function isOperator(value: unknown): value is CouchbaseOperator {
  return isRecord(value) && typeof value["#operator"] === "string";
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

/** Couchbase writes -1 where the optimizer produced no estimate; that is not a metric. */
function isEstimate(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

/**
 * The statement that asks Couchbase's plan of `statement`: `EXPLAIN` in front of it in both modes, or a decline with no
 * sentence where the statement is no SELECT under the SDK's default grammar; the grammar handed is not read.
 *
 * @throws {TypeError} For a format other than `couchbase-json`.
 */
export const planStatement: PlanStatementFunction = (format, statement) => {
  assertFormat(format);
  const built = buildSql(statement);
  return built === null ? { declined: null } : { statement: built };
};

/**
 * The plan drawn from the rows Couchbase's EXPLAIN answered: the operator tree of the plan its one row carries in its
 * `plan` member, that plan as the raw value; null for rows that hold no Couchbase plan.
 *
 * @throws {TypeError} For a format other than `couchbase-json`.
 */
export const renderPlan: PlanRenderFunction = (format, rows) => {
  assertFormat(format);
  return toPlan(extractPlan(rows));
};

// EXPLAIN produces the plan without executing the statement. SQL++ has no
// EXPLAIN ANALYZE - real timings come only from the request-level profile
// parameter, which a plan function cannot set because it writes a statement only - so
// both modes return the estimate, exactly as SQLite's plan statement function does for
// EXPLAIN QUERY PLAN. Declining analyze instead would disable the feature
// entirely rather than narrow it: the direct Explain action always asks with
// mode "analyze" (`useQueryExecution` in Studio's use-query-execution.ts), and the server declines it when the
// function declines.
function buildSql(sql: string): string | null {
  // Couchbase's `EXPLAIN` describes without running, so a `WITH` binding is safe to explain. A CTE and a SELECT
  // behind a comment were both live-verified as accepted on Couchbase 8.0.2 through this prefix.
  if (classifySelectPrefix(sql) === null) return null;
  return `EXPLAIN ${sql}`;
}

function extractPlan(rows: readonly Record<string, unknown>[]): unknown {
  const plan = rows[0]?.plan;
  return plan === undefined ? rows : plan;
}

/** Accepts the plan itself, the EXPLAIN row ({ plan }) and the row array, in any nesting up to MAX_UNWRAP_DEPTH. */
function toPlanRoot(raw: unknown): CouchbaseOperator | null {
  let current = raw;
  for (let depth = 0; depth < MAX_UNWRAP_DEPTH; depth++) {
    if (isOperator(current)) return current;
    if (Array.isArray(current)) {
      current = current[0];
    } else if (isRecord(current) && "plan" in current) {
      current = current.plan;
    } else {
      return null;
    }
  }
  return null;
}

/**
 * Enterprise's cost-based optimizer reports estimates either flat on the operator
 * or grouped under "optimizer_estimates", depending on server version.
 */
function readEstimate(op: CouchbaseOperator, key: "cost" | "cardinality"): number | undefined {
  const flat = op[key];
  if (isEstimate(flat)) return flat;
  const grouped = op.optimizer_estimates;
  if (!isRecord(grouped)) return undefined;
  const nested = grouped[key];
  return isEstimate(nested) ? nested : undefined;
}

function buildMetrics(op: CouchbaseOperator): PlanNodeDraft["metrics"] {
  const estCost = readEstimate(op, "cost");
  const estRows = readEstimate(op, "cardinality");
  if (estCost === undefined && estRows === undefined) return undefined;
  const metrics: NonNullable<PlanNodeDraft["metrics"]> = {};
  if (estCost !== undefined) metrics.estCost = estCost;
  if (estRows !== undefined) metrics.estRows = estRows;
  return metrics;
}

function buildDetail(op: CouchbaseOperator): string | undefined {
  const parts: string[] = [];
  const keyspacePath = KEYSPACE_PATH_KEYS.map((key) => op[key])
    .filter(isNonEmptyString)
    .join(".");
  if (keyspacePath.length > 0) parts.push(keyspacePath);
  if (isNonEmptyString(op.index)) parts.push(`index: ${op.index}`);
  return parts.length > 0 ? parts.join(" ") : undefined;
}

function collectChildren(op: CouchbaseOperator): CouchbaseOperator[] {
  const children: CouchbaseOperator[] = [];
  for (const [key, value] of Object.entries(op)) {
    if (!key.startsWith("~")) continue;
    if (Array.isArray(value)) {
      for (const item of value) {
        if (isOperator(item)) children.push(item);
      }
    } else if (isOperator(value)) {
      children.push(value);
    }
  }
  return children;
}

function toTreeNode(op: CouchbaseOperator): PlanNodeDraft {
  const node: PlanNodeDraft = {
    label: op["#operator"],
    children: collectChildren(op).map((child) => toTreeNode(child)),
  };
  const detail = buildDetail(op);
  if (detail !== undefined) node.detail = detail;
  const metrics = buildMetrics(op);
  if (metrics !== undefined) node.metrics = metrics;
  return node;
}

function toPlan(raw: unknown): Plan | null {
  const root = toPlanRoot(raw);
  if (!root) return null;
  return { root: toTreeNode(root), raw };
}
