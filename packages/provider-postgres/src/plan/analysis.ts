/**
 * The costed plan's analysis: the figures, findings and insights PostgreSQL's `postgres-json` plan carries beside its
 * step tree (`PlanCosting`), and the role the costed view draws a step by. Moved from Studio's `postgres-json` explain
 * strategy with its readings, thresholds and sentences unchanged.
 */
import {
  formatPlanNumber as formatNumber,
  formatPlanTime as formatTime,
  type PlanCosting,
  type PlanNodeRole,
} from "@libredb/provider-sdk/plan";

/** One node of the plan `EXPLAIN (FORMAT JSON)` answers, with the members this module reads. */
export type ExplainPlanNode = {
  Plan?: ExplainPlanNode;
  "Node Type"?: string;
  /** How a join node joins: "Inner", "Left", "Full", "Right", "Semi", "Anti", "Right Semi" or "Right Anti". */
  "Join Type"?: string;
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
export type ExplainPlanResult = {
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
export function roleOf(nodeType: string): PlanNodeRole | undefined {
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

/** The costing of the plan `EXPLAIN (FORMAT JSON)` answered, as the array it answered. */
export function planCostingOf(plan: ExplainPlanResult[]): PlanCosting {
  return costingOf(analyzePlan(plan));
}
