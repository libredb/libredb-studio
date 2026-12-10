/**
 * libSQL's plan, in its explain format `sqlite-queryplan`: the three functions its manifest names under `editor.plan`
 * and `agent.overlay.dialect.planReading`, served in the record's function table (`LIBSQL_FUNCTIONS`, ./overlay), which
 * Studio's server calls to build the statement that asks a plan, to draw the plan from the rows it answered, and to
 * read the access an agent run weighs. libSQL embeds SQLite, so these are SQLite's plan functions, copied as the
 * package's other files shared with SQLite's package are.
 *
 * `EXPLAIN QUERY PLAN` (not bare `EXPLAIN`, which dumps VDBE opcodes) never executes the statement, so a plan asked as
 * an estimate and one asked as an analyze are built alike, and the manifest asks one beside a run (`background`). A
 * CTE and a SELECT behind a comment were both live-verified as accepted on SQLite through this prefix.
 */
import {
  type AgentPlanSummary,
  type PlanAccessTally as AccessTally,
  planAccessOf as accessOf,
} from "@libredb/provider-sdk/agent";
import type { PlanRenderFunction, PlanStatementFunction, PlanSummaryFunction } from "@libredb/provider-sdk/calls";
import type { Plan, PlanNodeDraft } from "@libredb/provider-sdk/plan";
import { classifySelectPrefix } from "@libredb/provider-sdk/sql";

/** The explain format the manifest states (`editor.explainFormat`), the one format these functions read. */
const FORMAT = "sqlite-queryplan";

/** @throws {TypeError} Naming the format, for a format other than the one the manifest states. */
function assertFormat(format: string): void {
  if (format !== FORMAT) {
    throw new TypeError(`libSQL's plan functions read the explain format ${FORMAT}, not ${format}`);
  }
}

interface QueryPlanRow {
  id: number;
  parent: number;
  detail: string;
}

function isQueryPlanRow(row: unknown): row is QueryPlanRow {
  return (
    typeof row === "object" &&
    row !== null &&
    typeof (row as QueryPlanRow).id === "number" &&
    typeof (row as QueryPlanRow).parent === "number" &&
    typeof (row as QueryPlanRow).detail === "string"
  );
}

/**
 * The statement that asks SQLite's plan of `statement`: `EXPLAIN QUERY PLAN` in front of it in both modes, since it
 * describes without running, so a CTE is safe to explain. The statement is read under the grammar handed, the
 * engine's own, and a statement that is no SELECT under it is declined with no sentence.
 *
 * @throws {TypeError} For a format other than `sqlite-queryplan`.
 */
export const planStatement: PlanStatementFunction = (format, statement, _mode, grammar) => {
  assertFormat(format);
  if (classifySelectPrefix(statement, grammar) === null) return { declined: null };
  return { statement: `EXPLAIN QUERY PLAN ${statement}` };
};

/**
 * The plan drawn from the rows `EXPLAIN QUERY PLAN` answered: each row a step under its parent, every step under a
 * synthetic root, and the rows themselves as the plan's raw value; null for rows that are not query plan rows.
 *
 * @throws {TypeError} For a format other than `sqlite-queryplan`.
 */
export const renderPlan: PlanRenderFunction = (format, rows) => {
  assertFormat(format);
  return toPlan(rows);
};

function toPlan(raw: readonly unknown[]): Plan | null {
  if (raw.length === 0 || !raw.every(isQueryPlanRow)) return null;
  const nodes = new Map<number, PlanNodeDraft>();
  for (const row of raw) {
    nodes.set(row.id, { label: row.detail, children: [] });
  }
  const root: PlanNodeDraft = { label: "Query Plan", children: [] };
  const attached = new Set<number>();
  for (const row of raw) {
    const node = nodes.get(row.id);
    if (!node || attached.has(row.id)) continue;
    const parent = row.parent !== row.id ? nodes.get(row.parent) : undefined;
    // Cycle/orphan guard: anything without a resolvable acyclic parent hangs off the root.
    if (parent && !isAncestor(node, parent)) {
      parent.children.push(node);
    } else {
      root.children.push(node);
    }
    attached.add(row.id);
  }
  return { root, raw };
}

function isAncestor(candidate: PlanNodeDraft, of: PlanNodeDraft): boolean {
  if (candidate === of) return true;
  return candidate.children.some((child) => isAncestor(child, of));
}

// ─── the agent's reading ────────────────────────────────────────────────────

/**
 * `EXPLAIN QUERY PLAN` answers one row per step, and everything it says is in the
 * free-text `detail` column: `SCAN employee`, `SEARCH t USING INDEX ix (a=?)`,
 * `USE TEMP B-TREE FOR ORDER BY`. There is no cost and no row estimate anywhere in
 * it, which is why this returns neither.
 */
/**
 * `SEARCH` versus `SCAN` is the distinction, and matching on the word `INDEX` was
 * the wrong one, found by review on #344.
 *
 * SQLite reports several indexed seeks that never say "USING INDEX": a rowid lookup
 * (`SEARCH t USING INTEGER PRIMARY KEY`), a WITHOUT ROWID table's key
 * (`USING PRIMARY KEY`), and the transient index it builds for itself
 * (`USING AUTOMATIC COVERING INDEX`). Reading only `USING [COVERING] INDEX` filed
 * every one of them as `unknown`, the summary saying it could not tell, about a
 * plan that had said so plainly. `SEARCH` means a subset of rows was sought;
 * `SCAN` means a table was read whole. That is the engine's own vocabulary.
 */
const INDEX_STEP = /^SEARCH\b/;
const SCAN_STEP = /^SCAN\b/;

/**
 * Every step is either read or COUNTED AS UNREAD, found by review on #373.
 *
 * `EXPLAIN QUERY PLAN` answers one row per step and this reading recognises two of
 * them, so a plan of `SEARCH t USING INDEX ix` plus `USE TEMP B-TREE FOR ORDER BY`
 * used to summarise as a flat `index`: a claim that every relation is reached through
 * an index, made about a plan half of which had not been looked at. The auto-execute
 * gate takes that word as its entire condition 2 on this engine, so the unread step was
 * handed to a user's editor to run without a timeout on the strength of it.
 *
 * The flag rides beside `access` rather than collapsing it to `unknown`, because what
 * the recognised steps said is still true and a comparison still wants it.
 *
 * Uncosted: SQLite reports no cost and no row estimate, does not preempt, and a read that runs long blocks writers, so
 * the access reading is the gate's whole evidence, and the manifest's `planReading` states no `costed`.
 */
export const summarisePlan: PlanSummaryFunction = (rows): AgentPlanSummary => {
  const tally: AccessTally = { scanned: false, indexed: false, uninterpreted: false };
  for (const row of rows) {
    const detail = typeof row.detail === "string" ? row.detail.trim() : "";
    if (INDEX_STEP.test(detail)) tally.indexed = true;
    else if (SCAN_STEP.test(detail)) tally.scanned = true;
    // Anything else, INCLUDING a row carrying no readable detail at all: a step this
    // build has never seen and a row that is not a query-plan row are the same thing
    // to a gate: something happened here that nobody weighed.
    else tally.uninterpreted = true;
  }
  return { access: accessOf(tally), ...(tally.uninterpreted ? { uninterpretedStep: true } : {}) };
};
