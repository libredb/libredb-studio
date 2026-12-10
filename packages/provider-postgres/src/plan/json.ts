/**
 * PostgreSQL's `postgres-json` plan: the statement screen every PostgreSQL format applies, the statement
 * `EXPLAIN (FORMAT JSON)` asks, the rows it answers read into the costed step tree, and the agent's summary of an
 * estimating plan. Moved from Studio's `postgres-json` explain strategy with its readings unchanged; the costing is
 * ./analysis.
 */
import {
  type AgentPlanSummary,
  type PlanAccessTally as AccessTally,
  planAccessOf as accessOf,
  reportedPlanNumber as reportedNumber,
} from "@libredb/provider-sdk/agent";
import { isPlanRecord as isRecord, type Plan, type PlanNode, type PlanMode } from "@libredb/provider-sdk/plan";
import { classifySelectPrefix, hasDataModifyingStatement, type SqlGrammar } from "@libredb/provider-sdk/sql";
import { type ExplainPlanNode, type ExplainPlanResult, planCostingOf, roleOf } from "./analysis";

/**
 * The one format family that cannot simply take the shared classification, because it is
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
 * and an explain run skips Studio's confirmation dialog entirely. Live-verified on
 * PostgreSQL 18: `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)` over that statement against
 * a three-row table left zero rows. Under the grammar of the engine the plan is asked
 * of, which Studio hands, the comment is read whole, the statement leads with `DELETE`,
 * and nothing is built (#300).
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
 * A PG plan is mostly nodes this reading does not tally, `Sort`, `Hash Join`,
 * `Aggregate`, `Gather`, `Materialize`, and none of them is a relation access, so
 * flagging them would mean flagging nearly every plan the engine can produce. What
 * makes that trade different from SQLite's is that the two engines give the gate
 * different things to hold on to: PostgreSQL reports a numeric `Total Cost` for the
 * WHOLE plan, which the gate already weighs against a ceiling, and it preempts a
 * statement that overruns `statement_timeout`. So an unrecognised node there is
 * covered by a bound that is already enforced. SQLite reports no cost at all, does not
 * preempt, and blocks writers while a read runs, which leaves the access reading as
 * the gate's entire evidence, and a reading that skipped a step is not evidence.
 *
 * Costed: the root's `Total Cost` covers the whole plan, and the engine preempts an overrun, so the manifest's
 * `planReading` states `costed`.
 */
export function summarise(rows: readonly Record<string, unknown>[]): AgentPlanSummary {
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

// ─── the costed plan ────────────────────────────────────────────────────────

/**
 * A node's label as PostgreSQL's text plan writes it (explain.c): the JSON plan names the join method in "Node Type"
 * and the join type in "Join Type", and the text plan joins the two, so a Hash Join of type Anti is "Hash Anti Join",
 * a Nested Loop of type Left "Nested Loop Left Join" and a Merge Join of type Semi "Merge Semi Join". An inner join is
 * its node type alone ("Hash Join", "Nested Loop"), and so is a node with no join type or one that is no text. Read
 * from "Node Type" alone, the anti join of a `NOT IN` was drawn as a plain "Hash Join".
 */
function labelOf(nodeType: string, joinType: unknown): string {
  if (typeof joinType !== "string" || joinType === "" || joinType === "Inner") return nodeType;
  return `${nodeType.replace(/ Join$/, "")} ${joinType} Join`;
}

/** One plan node as the neutral step: its label, the relation it reads, its figures and its children. */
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
    label: labelOf(nodeType, node["Join Type"]),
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

/**
 * The plan `EXPLAIN (FORMAT JSON)` answered, as the array `extractPlan` stores: its root `Plan` as the neutral tree, null
 * where the first element holds none, the analysis as its costing, and the array itself as its raw value.
 */
function toPlan(raw: unknown): Plan | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const plan = raw as ExplainPlanResult[];
  const rootPlan = plan[0]?.Plan;
  return { root: rootPlan ? planNodeOf(rootPlan) : null, raw, costing: planCostingOf(plan) };
}

/** The value `toPlan` reads: the array the `QUERY PLAN` cell of the first row holds, or the rows where it holds none. */
function extractPlan(rows: readonly Record<string, unknown>[]): unknown {
  return rows[0]?.["QUERY PLAN"] || rows;
}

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
export function buildJsonPlanStatement(sql: string, mode: PlanMode, grammar: SqlGrammar): string | null {
  if (!isExplainableUnderGrammar(sql, grammar)) return null;
  return mode === "analyze" ? `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${sql}` : `EXPLAIN (FORMAT JSON) ${sql}`;
}

/** The costed plan drawn from the rows `EXPLAIN (FORMAT JSON)` answered. */
export function renderJsonPlan(rows: readonly Record<string, unknown>[]): Plan | null {
  return toPlan(extractPlan(rows));
}
