/**
 * ClickHouse's plan, in its explain format `clickhouse-json`: the two functions its manifest names under
 * `editor.plan`, served in the record's function table (`CLICKHOUSE_FUNCTIONS`, ./overlay), which Studio's server
 * calls to build the statement that asks a plan and to draw the plan from the rows it answered. Moved from Studio's
 * `clickhouse-json` explain strategy with its readings unchanged.
 *
 * ClickHouse's `EXPLAIN` never executes the statement, so a plan asked as an estimate and one asked as an analyze are
 * built alike, and the manifest asks one beside a run (`background`). The statement is read under the grammar handed,
 * the engine's own.
 */
import type { PlanRenderFunction, PlanStatementFunction } from "@libredb/provider-sdk/calls";
import { isPlanRecord as isRecord, type Plan, type PlanNodeDraft } from "@libredb/provider-sdk/plan";
import { classifySelectPrefix, type SqlGrammar } from "@libredb/provider-sdk/sql";

/** The explain format the manifest states (`editor.explainFormat`), the one format these functions read. */
const FORMAT = "clickhouse-json";

/** @throws {TypeError} Naming the format, for a format other than the one the manifest states. */
function assertFormat(format: string): void {
  if (format !== FORMAT) {
    throw new TypeError(`ClickHouse's plan functions read the explain format ${FORMAT}, not ${format}`);
  }
}

/**
 * `FORMAT <Name>` where nothing but a `SETTINGS` clause or a semicolon follows it.
 *
 * The tail is a lookahead rather than part of the match, so only the FORMAT clause
 * is removed. `SETTINGS` is deliberately kept: it applies to the inner statement and
 * carries real meaning (`max_execution_time` and friends), whereas FORMAT would
 * reformat the EXPLAIN output itself and leave no JSON cell to parse.
 *
 * The tail is also why this is not simply anchored to the end: `... FORMAT TSV;` and
 * `... FORMAT TSV SETTINGS max_threads=1` both carry a trailing FORMAT, so an
 * end-anchored pattern would leave the clause in place and the plan unparseable.
 *
 * It still cannot match `formatDateTime(...)` (no whitespace after the word) or the
 * words inside a string literal (a quote is not an accepted tail). The manifest
 * states a related pattern as data for another reading, the endings Studio's paging
 * leaves unpaged (`sqlText.paging.unpagedEndings`), since a LIMIT must not be
 * appended past this clause; the two are kept apart because each answers its own
 * question.
 */
const TRAILING_FORMAT =
  /\s*\bFORMAT\s+[A-Za-z][A-Za-z0-9_]*(?=\s*(?:SETTINGS\s+[A-Za-z_][A-Za-z0-9_]*\s*=[\s\S]*?)?;?\s*$)/i;

/** The one column of the one row EXPLAIN returns; its value is the plan as JSON text. */
const EXPLAIN_COLUMN = "explain";

/**
 * How many wrapper layers toPlanRoot peels before giving up. The deepest legitimate
 * chain is four hops - cell text, the outer array, the { Plan } member, then the node
 * itself - so the extra layer only keeps a pathological chain from looping.
 */
const MAX_UNWRAP_DEPTH = 5;

/**
 * A node of a ClickHouse EXPLAIN plan. "Node Type" is the discriminator and children
 * always live under "Plans" as an array, so there is no single-child form to walk.
 */
interface ClickHousePlanNode {
  "Node Type": string;
  [key: string]: unknown;
}

function isPlanNode(value: unknown): value is ClickHousePlanNode {
  return isRecord(value) && typeof value["Node Type"] === "string";
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function parseJsonText(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * The statement that asks ClickHouse's plan of `statement`: `EXPLAIN json = 1, indexes = 1` in front of it in both
 * modes, less a trailing FORMAT clause and the white space at its end, or a decline with no sentence where the
 * statement is no SELECT under the grammar handed.
 *
 * @throws {TypeError} For a format other than `clickhouse-json`.
 */
export const planStatement: PlanStatementFunction = (format, statement, _mode, grammar) => {
  assertFormat(format);
  const built = buildSql(statement, grammar);
  return built === null ? { declined: null } : { statement: built };
};

/**
 * The plan drawn from the rows ClickHouse's EXPLAIN answered: the step tree of the plan its one `explain` cell holds,
 * the parsed plan as the raw value; null for rows that hold no ClickHouse plan.
 *
 * @throws {TypeError} For a format other than `clickhouse-json`.
 */
export const renderPlan: PlanRenderFunction = (format, rows) => {
  assertFormat(format);
  return toPlan(extractPlan(rows));
};

// json = 1 for the tree, indexes = 1 for what the primary key and skip indexes
// pruned. actions = 1 is left out on purpose: it grew a two-table join plan roughly
// tenfold with expression internals the tree model cannot show.
//
// ClickHouse EXPLAIN never executes the statement, so there is nothing different to
// build for analyze. Declining that mode would disable the feature instead of
// narrowing it - the direct Explain action always asks with mode "analyze"
// (`useQueryExecution` in Studio's use-query-execution.ts), and the server declines it when the function declines -
// so both modes return the estimate, as SQLite's and Couchbase's plans do.
function buildSql(sql: string, grammar: SqlGrammar): string | null {
  // ClickHouse's `EXPLAIN` describes without running, so a CTE is safe to explain. A CTE and a SELECT behind a
  // comment were both live-verified as accepted on ClickHouse 26.7 through this prefix.
  // The statement is read under the engine's own grammar, the one handed, all the same
  // (#300): block comments nest in ClickHouse, so a flat reading reports a keyword written inside one, and
  // an Explain built for a statement whose real keyword is a write is a dishonest
  // classification even where nothing executes.
  if (classifySelectPrefix(sql, grammar) === null) return null;
  // A trailing FORMAT would reformat the PLAN, not the statement's rows: live, a
  // wrapped `... FORMAT TSV` comes back as TSV text and the tree can never be
  // built. The clause describes the statement's own result, which an EXPLAIN never
  // produces, so dropping it is what makes the intent survive.
  // trimEnd because the tail above is a lookahead: whitespace that sat between the
  // format name and the end of the statement is not part of the match.
  return `EXPLAIN json = 1, indexes = 1 ${sql.replace(TRAILING_FORMAT, "").trimEnd()}`;
}

// The envelope parse leaves the cell as a String whose value is JSON, so the plan
// needs a second parse. It happens here rather than at render time so the stored
// value feeds the raw JSON and AI tabs as a structure instead of one escaped blob.
function extractPlan(rows: readonly Record<string, unknown>[]): unknown {
  const cell = rows[0]?.[EXPLAIN_COLUMN];
  if (typeof cell !== "string") return rows;
  return parseJsonText(cell) ?? cell;
}

/**
 * Accepts the node itself, the { Plan } member, the outer array and - because the
 * result cell is a String holding JSON - the still-unparsed plan text, in any nesting
 * up to MAX_UNWRAP_DEPTH.
 */
function toPlanRoot(raw: unknown): ClickHousePlanNode | null {
  let current = raw;
  for (let depth = 0; depth < MAX_UNWRAP_DEPTH; depth++) {
    if (isPlanNode(current)) return current;
    if (typeof current === "string") {
      current = parseJsonText(current);
    } else if (Array.isArray(current)) {
      current = current[0];
    } else if (isRecord(current) && "Plan" in current) {
      current = current.Plan;
    } else {
      return null;
    }
  }
  return null;
}

/**
 * "Description" carries what distinguishes two nodes of the same type - the read
 * table, "preliminary LIMIT", the WHERE it folded in - and the plan view renders only
 * the label, so it belongs there rather than in detail.
 */
function buildLabel(node: ClickHousePlanNode): string {
  const description = node.Description;
  return isNonEmptyString(description) ? `${node["Node Type"]}: ${description}` : node["Node Type"];
}

function toStringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter(isNonEmptyString) : [];
}

function buildRatio(unit: string, selected: unknown, initial: unknown): string | undefined {
  return isCount(selected) && isCount(initial) ? `${unit} ${selected}/${initial}` : undefined;
}

/** Selected-over-initial is the whole point of indexes = 1: it is what the index pruned. */
function buildIndexSelection(entry: Record<string, unknown>): string | undefined {
  const ratios = [
    buildRatio("parts", entry["Selected Parts"], entry["Initial Parts"]),
    buildRatio("granules", entry["Selected Granules"], entry["Initial Granules"]),
  ].filter(isNonEmptyString);
  return ratios.length > 0 ? ratios.join(", ") : undefined;
}

function buildIndexLabel(entry: Record<string, unknown>): string {
  // "Name" is present on data-skipping entries only; "Type" alone identifies the rest.
  const head = ["Index", entry.Type, entry.Name].filter(isNonEmptyString).join(" ");
  const keys = toStringList(entry.Keys);
  const named = keys.length > 0 ? `${head} (${keys.join(", ")})` : head;
  const selection = buildIndexSelection(entry);
  return selection === undefined ? named : `${named}: ${selection}`;
}

function buildIndexDetail(entry: Record<string, unknown>): string | undefined {
  const parts: string[] = [];
  if (isNonEmptyString(entry.Condition)) parts.push(`condition: ${entry.Condition}`);
  if (isNonEmptyString(entry["Search Algorithm"])) parts.push(`search: ${entry["Search Algorithm"]}`);
  // On a data-skipping entry "Description" is the index definition, e.g. "set GRANULARITY 4".
  if (isNonEmptyString(entry.Description)) parts.push(`definition: ${entry.Description}`);
  return parts.length > 0 ? parts.join(" | ") : undefined;
}

/**
 * Index usage becomes child rows rather than one detail string: a MergeTree read
 * reports up to four entries (Min-Max, Partition, PrimaryKey and each skip index) and
 * each deserves its own line.
 */
function collectIndexNodes(node: ClickHousePlanNode): PlanNodeDraft[] {
  const indexes = node.Indexes;
  if (!Array.isArray(indexes)) return [];
  return indexes.filter(isRecord).map((entry) => {
    const indexNode: PlanNodeDraft = { label: buildIndexLabel(entry), children: [] };
    const detail = buildIndexDetail(entry);
    if (detail !== undefined) indexNode.detail = detail;
    return indexNode;
  });
}

function toTreeNode(node: ClickHousePlanNode): PlanNodeDraft {
  const plans = node.Plans;
  const children = Array.isArray(plans) ? plans.filter(isPlanNode).map(toTreeNode) : [];
  return { label: buildLabel(node), children: [...children, ...collectIndexNodes(node)] };
}

function toPlan(raw: unknown): Plan | null {
  const root = toPlanRoot(raw);
  if (!root) return null;
  return { root: toTreeNode(root), raw };
}
