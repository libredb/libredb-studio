import {
  type AgentPlanSummary,
  type PlanAccessTally as AccessTally,
  planAccessOf as accessOf,
  reportedPlanNumber as reportedNumber,
} from "@libredb/provider-sdk/agent";
import {
  formatPlanNumber as formatNumber,
  formatPlanTime as formatTime,
  type Plan,
  type PlanCosting,
  type PlanNode,
  type PlanNodeRole,
} from "@libredb/provider-sdk/plan";
import { classifySelectPrefix, hasDataModifyingStatement, type SqlGrammar } from "@libredb/provider-sdk/sql";
import { isRecord } from "@/lib/is-record";
import type { ExplainAgentReading, ExplainStrategy } from "./types";

/**
 * The one strategy that cannot simply take the shared classification, because it is
 * the one whose EXPLAIN **executes** what it explains.
 *
 * `EXPLAIN (ANALYZE, ...)` runs the statement to report actual rows and timings, and a
 * data-modifying CTE is a write wearing a `WITH`. Live-verified on PostgreSQL 18:
 *
 *     EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
 *       WITH t AS (INSERT INTO probe(id) VALUES (42) RETURNING id) SELECT * FROM t
 *
 *     -> 0 rows in the table before, 1 row (42) after. Explaining performed the insert.
 *
 * The SDK's write screen, `hasDataModifyingStatement`, names exactly the four keywords
 * that can carry such a write, each measured here on PostgreSQL 18: `MERGE` is a real
 * carrier, since `EXPLAIN (ANALYZE, FORMAT JSON) WITH t AS (MERGE INTO probe ...
 * RETURNING id) SELECT * FROM t` really inserted the row; `TRUNCATE` cannot be one,
 * since `WITH t AS (TRUNCATE probe) SELECT 1` is a syntax error. A CTE and a SELECT
 * behind a comment are both accepted through this prefix, live-verified on the same
 * server.
 *
 * So a `WITH` is explainable here only when nothing in it writes. A statement leading
 * with `SELECT` needs no such screen and deliberately does not get one: PostgreSQL
 * refuses a data-modifying CTE anywhere but the top level ("WITH clause containing a
 * data-modifying statement must be at the top level", verified), so one cannot hide
 * behind a leading `SELECT` - and screening those too would strip the Explain button
 * off queries that merely mention a keyword, such as `SELECT 'insert'`, which explains
 * fine today.
 *
 * The screen holds for both modes even though only `analyze` executes: the estimate
 * and the Explain button must refuse the same statements, or the background plan would
 * appear for a statement the button then refuses.
 *
 * The classification is read under the engine's own grammar, and that is load-bearing
 * rather than tidiness: block comments NEST in PostgreSQL, so read flat,
 * `/* a /* b *\/ SELECT 1 *\/ DELETE FROM users` leads with `SELECT` - the `DELETE`
 * hides behind text a flat reader thinks is code - and this path has no other screen,
 * because a `SELECT` prefix skips `hasDataModifyingStatement` by the paragraph above
 * and an explain run skips the confirmation dialog entirely
 * (`use-query-execution.ts`, `!isExplain`). Live-verified on PostgreSQL 18:
 * `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)` over that statement against a three-row
 * table left zero rows. Under the grammar of the engine the plan is asked of, which the
 * caller hands, the comment is read whole, the statement leads with `DELETE`, and nothing
 * is built (#300).
 */
export function isExplainableUnderGrammar(sql: string, grammar: SqlGrammar): boolean {
  const prefix = classifySelectPrefix(sql, grammar);
  if (prefix === null) return false;

  return prefix === "select" || !hasDataModifyingStatement(sql);
}

// ─── the agent's reading ────────────────────────────────────────────────────

/**
 * `EXPLAIN (FORMAT JSON)` answers one row, one column named `QUERY PLAN`, holding
 * an array whose first element carries the root `Plan`. The driver parses the JSON
 * itself, so this reads values rather than text.
 */
function planRoot(rows: readonly Record<string, unknown>[]): Record<string, unknown> | null {
  const column = rows[0]?.["QUERY PLAN"];
  if (!Array.isArray(column)) return null;
  const first = column[0];
  if (!isRecord(first)) return null;
  const plan = first.Plan;
  return isRecord(plan) ? plan : null;
}

/** Node types that reach rows through an index, and the one that reads a relation whole. */
const INDEX_NODE = /Index (Only )?Scan|Bitmap Index Scan/;
const SCAN_NODE = /^(Seq Scan|Parallel Seq Scan)$/;

function tallyNode(node: Record<string, unknown>, tally: AccessTally): void {
  const nodeType = typeof node["Node Type"] === "string" ? node["Node Type"] : "";
  if (INDEX_NODE.test(nodeType)) tally.indexed = true;
  else if (SCAN_NODE.test(nodeType)) tally.scanned = true;
  const children = node.Plans;
  if (!Array.isArray(children)) return;
  for (const child of children) if (isRecord(child)) tallyNode(child, tally);
}

/**
 * PostgreSQL sets NO `uninterpretedStep`, and the omission is a decision (#373 review).
 *
 * A PG plan is mostly nodes this reading does not tally — `Sort`, `Hash Join`,
 * `Aggregate`, `Gather`, `Materialize` — and none of them is a relation access, so
 * flagging them would mean flagging nearly every plan the engine can produce. What
 * makes that trade different from SQLite's is that the two engines give the gate
 * different things to hold on to: PostgreSQL reports a numeric `Total Cost` for the
 * WHOLE plan, which the gate already weighs against a ceiling, and it preempts a
 * statement that overruns `statement_timeout`. So an unrecognised node there is
 * covered by a bound that is already enforced. SQLite reports no cost at all, does not
 * preempt, and blocks writers while a read runs, which leaves the access reading as
 * the gate's entire evidence — and a reading that skipped a step is not evidence.
 */
function summarise(rows: readonly Record<string, unknown>[]): AgentPlanSummary {
  const root = planRoot(rows);
  if (root === null) return { access: "unknown" };
  const tally: AccessTally = { scanned: false, indexed: false, uninterpreted: false };
  tallyNode(root, tally);
  // The ROOT's estimates: they describe the whole plan, and a child's would describe
  // one step of it while reading as though it were the answer.
  const estimatedRows = reportedNumber(root["Plan Rows"]);
  const estimatedCost = reportedNumber(root["Total Cost"]);
  return {
    access: accessOf(tally),
    ...(estimatedRows === undefined ? {} : { estimatedRows }),
    ...(estimatedCost === undefined ? {} : { estimatedCost }),
  };
}

/** Costed: the root's `Total Cost` covers the whole plan, and the engine preempts an overrun. */
const AGENT_READING: ExplainAgentReading = Object.freeze({ costed: true, summarise });

// ─── the costed plan's analysis ─────────────────────────────────────────────

/** One node of the plan `EXPLAIN (FORMAT JSON)` answers, with the members this module reads. */
type ExplainPlanNode = {
  Plan?: ExplainPlanNode;
  "Node Type"?: string;
  Strategy?: string;
  "Actual Rows"?: number;
  "Plan Rows"?: number;
  "Actual Total Time"?: number;
  "Total Cost"?: number;
  "Shared Hit Blocks"?: number;
  "Shared Read Blocks"?: number;
  "Relation Name"?: string;
  "Actual Loops"?: number;
  Filter?: string;
  "Index Name"?: string;
  Plans?: ExplainPlanNode[];
};

/** One element of the array `EXPLAIN (FORMAT JSON)` answers: the root node and the statement's times. */
type ExplainPlanResult = {
  Plan?: ExplainPlanNode;
  "Execution Time"?: number;
  "Planning Time"?: number;
};

/**
 * Whether this plan node reports what really happened (`EXPLAIN (ANALYZE ...)`) or
 * only what the planner expects (`EXPLAIN (FORMAT JSON)`). An estimate carries no
 * `Actual *` field at all, and reading it as a run would show every node as zero rows
 * in zero time. The background plan beside every run is an estimate since #1311,
 * because the ANALYZE form executed the user's statement a second time.
 */
function wasExecuted(node: ExplainPlanNode): boolean {
  return node["Actual Rows"] !== undefined;
}

interface PlanAnalysis {
  /** False for an estimated plan: the figures below are the planner's, nothing ran. */
  executed: boolean;
  /** The planner's row estimate for the statement's result (the root node's). */
  plannedRows: number;
  totalTime: number;
  planningTime: number;
  executionTime: number;
  totalRows: number;
  totalCost: number;
  bufferHits: number;
  bufferReads: number;
  nodeCount: number;
  warnings: Warning[];
  insights: Insight[];
}

interface Warning {
  type: "critical" | "warning" | "info";
  title: string;
  description: string;
  node?: string;
}

interface Insight {
  label: string;
  value: string;
  status: "good" | "warning" | "critical";
}

function analyzePlan(plan: ExplainPlanResult[]): PlanAnalysis {
  const warnings: Warning[] = [];
  const insights: Insight[] = [];
  let totalRows = 0;
  let nodeCount = 0;
  let bufferHits = 0;
  let bufferReads = 0;

  const rootPlan = plan?.[0]?.Plan;
  const executionTime = plan?.[0]?.["Execution Time"] || rootPlan?.["Actual Total Time"] || 0;
  const planningTime = plan?.[0]?.["Planning Time"] || 0;
  const totalCost = rootPlan?.["Total Cost"] || 0;
  const executed = rootPlan !== undefined && wasExecuted(rootPlan);

  // Recursive node analysis
  function analyzeNode(node: ExplainPlanNode, depth: number = 0, stoppedByLimit: boolean = false) {
    if (!node) return;
    nodeCount++;

    const nodeType = node["Node Type"] || "";
    const actualRows = node["Actual Rows"] || 0;
    const planRows = node["Plan Rows"] || 0;
    const actualTime = node["Actual Total Time"] || 0;

    totalRows += actualRows;
    bufferHits += node["Shared Hit Blocks"] || 0;
    bufferReads += node["Shared Read Blocks"] || 0;

    // Check for Sequential Scan on large tables. An estimated plan has no actual rows,
    // so the planner's count stands in: a scan it expects to be large is the finding.
    const scannedRows = executed ? actualRows : planRows;
    if (nodeType.includes("Seq Scan") && scannedRows > 10000) {
      warnings.push({
        type: "warning",
        title: "Sequential Scan",
        description: `Full table scan on "${node["Relation Name"] || "table"}" (${formatNumber(scannedRows)} rows). Consider adding an index.`,
        node: nodeType,
      });
    }

    // Check for row estimate mismatch
    if (planRows > 0 && actualRows > 0) {
      const ratio = actualRows / planRows;
      if (ratio > 10 || (ratio < 0.1 && !stoppedByLimit)) {
        warnings.push({
          type: "info",
          title: "Estimate Mismatch",
          description: `Expected ${formatNumber(planRows)} rows, got ${formatNumber(actualRows)}. Statistics may be outdated.`,
          node: nodeType,
        });
      }
    }

    // Check for expensive sorts
    if (nodeType.includes("Sort") && actualTime > 100) {
      warnings.push({
        type: "warning",
        title: "Expensive Sort",
        description: `Sort operation took ${formatTime(actualTime)}. Consider adding an index for ordered access.`,
        node: nodeType,
      });
    }

    // Check for nested loops with high iterations
    const actualLoops = node["Actual Loops"] ?? 1;
    if (nodeType.includes("Nested Loop") && actualLoops > 1000) {
      warnings.push({
        type: "critical",
        title: "High Loop Count",
        description: `Nested loop executed ${formatNumber(actualLoops)} times. This could indicate an N+1 problem.`,
        node: nodeType,
      });
    }

    // A Limit can stop streaming descendants early. Blocking nodes still consume
    // their whole input, even when the Limit stops reading their output. A Hashed
    // SetOp (EXCEPT, INTERSECT) builds its table from every input row first.
    const blocksInput =
      nodeType === "Sort" ||
      nodeType === "Hash" ||
      (nodeType === "Aggregate" && (node.Strategy === "Plain" || node.Strategy === "Hashed")) ||
      (nodeType === "SetOp" && node.Strategy === "Hashed");
    const childrenStoppedByLimit = nodeType === "Limit" || (stoppedByLimit && !blocksInput);
    (node["Plans"] || []).forEach((child) => analyzeNode(child, depth + 1, childrenStoppedByLimit));
  }

  if (rootPlan) {
    analyzeNode(rootPlan);
  }

  // Build insights
  insights.push({
    label: "Cache Hit Rate",
    value: bufferHits + bufferReads > 0 ? `${((bufferHits / (bufferHits + bufferReads)) * 100).toFixed(1)}%` : "N/A",
    status: bufferHits / (bufferHits + bufferReads || 1) > 0.95 ? "good" : "warning",
  });

  insights.push({
    label: "Operations",
    value: nodeCount.toString(),
    status: nodeCount > 20 ? "warning" : "good",
  });

  insights.push({
    label: "Execution",
    value: executed ? formatTime(executionTime) : "Not executed",
    status: executionTime > 1000 ? "critical" : executionTime > 100 ? "warning" : "good",
  });

  return {
    executed,
    plannedRows: rootPlan?.["Plan Rows"] || 0,
    totalTime: executionTime + planningTime,
    planningTime,
    executionTime,
    totalRows,
    totalCost,
    bufferHits,
    bufferReads,
    nodeCount,
    warnings,
    insights,
  };
}

/**
 * How the costed view draws a step of this plan, read from its node type in this order: a sequential scan reads a
 * relation whole, an index or index-only scan reaches rows through an index, then any other scan, join, sort, limit,
 * aggregate or grouping, and hash. A node type matching none has no role.
 */
function roleOf(nodeType: string): PlanNodeRole | undefined {
  if (nodeType.includes("Seq Scan")) return "full-scan";
  if (nodeType.includes("Index Scan") || nodeType.includes("Index Only")) return "index-scan";
  if (nodeType.includes("Scan")) return "scan";
  if (nodeType.includes("Join")) return "join";
  if (nodeType.includes("Sort")) return "sort";
  if (nodeType.includes("Limit")) return "limit";
  if (nodeType.includes("Aggregate") || nodeType.includes("Group")) return "aggregate";
  if (nodeType.includes("Hash")) return "hash";
  return undefined;
}

/** One plan node as the neutral step: its node type, the relation it reads, its figures and its children. */
function planNodeOf(node: ExplainPlanNode): PlanNode {
  const nodeType = node["Node Type"] || "Unknown";
  const role = roleOf(nodeType);
  const metrics = {
    ...(node["Plan Rows"] !== undefined && { estRows: node["Plan Rows"] }),
    ...(node["Total Cost"] !== undefined && { estCost: node["Total Cost"] }),
    ...(node["Actual Rows"] !== undefined && { actualRows: node["Actual Rows"] }),
    ...(node["Actual Total Time"] !== undefined && { actualTimeMs: node["Actual Total Time"] }),
  };
  return {
    label: nodeType,
    ...(node["Relation Name"] !== undefined && { target: node["Relation Name"] }),
    ...(role !== undefined && { role }),
    ...(Object.keys(metrics).length > 0 && { metrics }),
    ...(node.Filter !== undefined && { filter: node.Filter }),
    ...(node["Index Name"] !== undefined && { index: node["Index Name"] }),
    ...(node["Shared Hit Blocks"] !== undefined && { cacheHits: node["Shared Hit Blocks"] }),
    ...(node["Shared Read Blocks"] !== undefined && { diskReads: node["Shared Read Blocks"] }),
    children: (node.Plans || []).map((child) => planNodeOf(child)),
  };
}

/** What the analysis adds to the plan: its figures, its findings and its insights. */
function costingOf(analysis: PlanAnalysis): PlanCosting {
  return {
    executed: analysis.executed,
    plannedRows: analysis.plannedRows,
    executionTimeMs: analysis.executionTime,
    totalRows: analysis.totalRows,
    totalCost: analysis.totalCost,
    findings: analysis.warnings.map(({ type, title, description }) => ({ severity: type, title, description })),
    insights: analysis.insights,
  };
}

/**
 * The plan `EXPLAIN (FORMAT JSON)` answered, as the array `extractPlan` stores: its root `Plan` as the neutral tree, null
 * where the first element holds none, the analysis as its costing, and the array itself as its raw value.
 */
function toPlan(raw: unknown): Plan | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const plan = raw as ExplainPlanResult[];
  const rootPlan = plan[0]?.Plan;
  return { root: rootPlan ? planNodeOf(rootPlan) : null, raw, costing: costingOf(analyzePlan(plan)) };
}

export const postgresJsonStrategy: ExplainStrategy = {
  format: "postgres-json",
  /**
   * The mode decides whether the statement RUNS. `estimate` is what the editor sends in
   * the background beside every run of a SELECT, so it must only plan: without
   * `ANALYZE`, PostgreSQL plans and executes nothing. It used to build the ANALYZE form
   * for both modes, and every SELECT ran twice. Measured on PostgreSQL 18.6, one RUN of
   * `SELECT nextval('my_seq')` left `last_value` at 2; on Citus 14.2 and TimescaleDB
   * 2.30 the hidden request ran `create_distributed_table` / `create_hypertable` before
   * the user's own call, which then failed as "already distributed" (#1311).
   *
   * `BUFFERS` goes with `ANALYZE`: a plan that ran nothing has no buffer counts.
   */
  buildSql(sql, mode, grammar) {
    if (!isExplainableUnderGrammar(sql, grammar)) return null;
    return mode === "analyze" ? `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${sql}` : `EXPLAIN (FORMAT JSON) ${sql}`;
  },
  extractPlan(result) {
    return result.rows?.[0]?.["QUERY PLAN"] || result.rows;
  },
  toPlan,
  agentReading: AGENT_READING,
};
