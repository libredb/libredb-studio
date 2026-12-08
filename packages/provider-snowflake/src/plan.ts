/**
 * Snowflake's plan, in its explain format `snowflake-json`: the plan functions its manifest names under `editor.plan`,
 * served in the record's function table (`SNOWFLAKE_FUNCTIONS`, ./connection), which Studio's server calls to build the
 * statement that asks a plan and to draw the plan from the rows it answered. Moved from Studio's `snowflake-json`
 * explain strategy with its readings unchanged.
 *
 * The statement is read under the grammar handed, the engine's own. A statement that calls a procedure, runs dynamic
 * SQL or opens a Scripting block, and one the confirmation gate's code forms find, are declined with the sentence that
 * names why; any other statement that is no query is declined with none.
 */
import type { PlanRenderFunction, PlanStatementFunction } from "@libredb/provider-sdk/calls";
import type { Plan, PlanNodeDraft } from "@libredb/provider-sdk/plan";
import {
  classifySelectPrefix,
  findCodeWord,
  hasConfirmCodeForm,
  readOperativeKeyword,
  type SqlGrammar,
} from "@libredb/provider-sdk/sql";

/** The explain format the manifest states (`editor.explainFormat`), the only format these functions read. */
const FORMAT = "snowflake-json";

/** @throws {TypeError} Naming the format, for a format other than the one the manifest states. */
function assertFormat(format: string): void {
  if (format !== FORMAT) {
    throw new TypeError(`Snowflake's plan functions read the explain format ${FORMAT}, not ${format}`);
  }
}

/**
 * The prefix, and the decision behind it.
 *
 * `EXPLAIN USING JSON` compiles a statement and returns its plan without running its query; Snowflake has no executing
 * EXPLAIN, so the Explain button, which always asks for "analyze" and skips the confirmation gate, gets this form.
 * Compiling is not inert, though: the compiler evaluates a `SYSTEM$` function, so a statement naming one is declined
 * (see `SNOWFLAKE_EXPLAIN_GATED_DECLINE`).
 * The background estimate the editor sends beside each SELECT gets the same form with the same declines: on the trial
 * (Snowflake 10.37.100, 2026-10-12) it left a suspended warehouse suspended, so it bills cloud services only.
 */
const EXPLAIN_PREFIX = "EXPLAIN USING JSON ";

/** The operative keywords whose statement is a procedure call, dynamic SQL or a Scripting block, not a query. */
const SCRIPTING_KEYWORDS: ReadonlySet<string> = new Set(["CALL", "EXECUTE", "BEGIN", "DECLARE"]);

/** What the Explain button says for a statement `SCRIPTING_KEYWORDS` or an anonymous procedure declines. */
const SNOWFLAKE_EXPLAIN_DECLINE =
  "Snowflake explains a query only; this statement calls a procedure, runs dynamic SQL or opens a Scripting block.";

/**
 * What the Explain button says for a statement the confirmation gate's code forms find: a `SYSTEM$` function, or an
 * anonymous procedure the scripting decline above already names.
 *
 * Measured on the trial (Snowflake 10.37.100, SF-001): `EXPLAIN USING JSON SELECT SYSTEM$WAIT(5)` took 6.5 s, and
 * `EXPLAIN USING JSON SELECT SYSTEM$CANCEL_QUERY('<id>')` really cancelled the other statement. The Explain button and
 * the background estimate skip the gate, so either would perform, unconfirmed, what RUN asks about. Declining here
 * covers both and every caller of `POST /api/db/query` that asks for a plan, since Studio's route builds the statement
 * through `planStatement`. Routing Explain through the gate instead was rejected: a confirmed Explain would still
 * perform the call, which is not what a person asking for a plan expects.
 */
const SNOWFLAKE_EXPLAIN_GATED_DECLINE =
  "Snowflake runs a SYSTEM$ function while it explains a statement, so Studio does not explain one. Run it instead; the confirmation gate asks first.";

/** How deep the operation tree may go before it stops, far past any plan a compiler writes. */
const MAX_PLAN_DEPTH = 64;

/**
 * The statement that asks Snowflake's plan of `statement`: `EXPLAIN USING JSON` in front of it in both modes, or a
 * decline, with the sentence that names why where the statement is a call, dynamic SQL, a Scripting block or names a
 * form the confirmation gate asks about, and with none where it is no query under the grammar handed.
 *
 * @throws {TypeError} For a format other than `snowflake-json`.
 */
export const planStatement: PlanStatementFunction = (format, statement, _mode, grammar) => {
  assertFormat(format);
  const built = buildSql(statement, grammar);
  return built === null ? { declined: declineReason(statement, grammar) } : { statement: built };
};

/**
 * The plan drawn from the rows Snowflake's `EXPLAIN USING JSON` answered: the operations tree of the plan its one row
 * carries as JSON text in its first column, that plan as the raw value; null for rows that hold no readable plan.
 *
 * @throws {TypeError} For a format other than `snowflake-json`.
 */
export const renderPlan: PlanRenderFunction = (format, rows) => {
  assertFormat(format);
  return toPlan(extractPlan(rows));
};

// Both modes build the one form.
function buildSql(sql: string, grammar: SqlGrammar): string | null {
  if (isScripting(sql, grammar) || !isQuery(sql, grammar) || hasConfirmCodeForm(sql, grammar)) return null;
  return `${EXPLAIN_PREFIX}${sql}`;
}

function declineReason(sql: string, grammar: SqlGrammar): string | null {
  if (isScripting(sql, grammar)) return SNOWFLAKE_EXPLAIN_DECLINE;
  return hasConfirmCodeForm(sql, grammar) ? SNOWFLAKE_EXPLAIN_GATED_DECLINE : null;
}

// The plan arrives as one row whose first column is the JSON text; an unreadable plan is null.
function extractPlan(rows: readonly Record<string, unknown>[]): unknown {
  const first = rows[0];
  const cell = first === undefined ? undefined : Object.values(first)[0];
  if (typeof cell !== "string") return null;
  try {
    return JSON.parse(cell) as unknown;
  } catch {
    return null;
  }
}

function toPlan(raw: unknown): Plan | null {
  const steps = readSteps(raw);
  if (steps === null || !isRecord(raw)) return null;
  const children =
    steps.length === 1
      ? stepRoots(steps[0])
      : steps.map((step, index) => ({ label: `Step ${index + 1}`, children: stepRoots(step) }));
  const root: PlanNodeDraft = { label: "Snowflake plan", children };
  const stats = isRecord(raw.GlobalStats) ? partitionText(raw.GlobalStats, "partitions", " assigned") : undefined;
  if (stats !== undefined) root.detail = stats;
  return { root, raw };
}

/**
 * Whether the statement is a call, dynamic SQL or a Scripting block.
 *
 * A `WITH` that declares an anonymous procedure (`WITH p AS PROCEDURE () ... CALL p()`) is one too: the operative
 * keyword reader cannot read past the procedure's body, so the code word `PROCEDURE` after the `WITH` names it.
 */
function isScripting(sql: string, grammar: SqlGrammar): boolean {
  const operative = readOperativeKeyword(sql, grammar);
  if (operative !== null && SCRIPTING_KEYWORDS.has(operative.keyword)) return true;
  return classifySelectPrefix(sql, grammar) === "with" && findCodeWord(sql, "PROCEDURE", 0, grammar) !== null;
}

/** Whether the statement is a query `planStatement` builds for: a SELECT, or a WITH whose operative keyword is SELECT. */
function isQuery(sql: string, grammar: SqlGrammar): boolean {
  const prefix = classifySelectPrefix(sql, grammar);
  if (prefix === "select") return true;
  return prefix === "with" && readOperativeKeyword(sql, grammar)?.keyword === "SELECT";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** One operation of a step; `id` and `operation` are what make it one. */
interface SnowflakeOperation {
  id: number;
  operation: string;
  [key: string]: unknown;
}

function isOperation(value: unknown): value is SnowflakeOperation {
  return isRecord(value) && isFiniteNumber(value.id) && typeof value.operation === "string";
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

/** `3 of 12 partitions, 4,096 bytes`, from the fields present, or undefined when none is. */
function partitionText(record: Record<string, unknown>, noun: string, suffix: string): string | undefined {
  const parts: string[] = [];
  if (isFiniteNumber(record.partitionsAssigned) && isFiniteNumber(record.partitionsTotal)) {
    parts.push(
      `${record.partitionsAssigned.toLocaleString("en-US")} of ${record.partitionsTotal.toLocaleString("en-US")} ${noun}${suffix}`,
    );
  }
  if (isFiniteNumber(record.bytesAssigned))
    parts.push(`${record.bytesAssigned.toLocaleString("en-US")} bytes${suffix}`);
  return parts.length > 0 ? parts.join(", ") : undefined;
}

function operationNode(
  operation: SnowflakeOperation,
  byParent: ReadonlyMap<number, SnowflakeOperation[]>,
  drawn: Set<number>,
  depth: number,
): PlanNodeDraft {
  drawn.add(operation.id);
  const objects = strings(operation.objects);
  const details = [...strings(operation.expressions)];
  const partitions = partitionText(operation, "partitions", "");
  if (partitions !== undefined) details.push(partitions);
  const node: PlanNodeDraft = {
    label: objects.length > 0 ? `${operation.operation} ${objects.join(", ")}` : operation.operation,
    children: [],
  };
  if (details.length > 0) node.detail = details.join(" | ");
  if (depth < MAX_PLAN_DEPTH) {
    for (const child of byParent.get(operation.id) ?? []) {
      // A plan is a tree; an operation drawn already is never drawn again, so a cycle cannot loop.
      if (!drawn.has(child.id)) node.children.push(operationNode(child, byParent, drawn, depth + 1));
    }
  }
  return node;
}

/**
 * The roots of one step: its operations with no parent, each with the operations that name it as a parent.
 * A parent counts only when it names an operation of the step: Snowflake gives the top operation the parent -1.
 */
function stepRoots(step: readonly SnowflakeOperation[]): PlanNodeDraft[] {
  const ids = new Set(step.map((operation) => operation.id));
  const parentsOf = (operation: SnowflakeOperation): number[] =>
    (Array.isArray(operation.parentOperators) ? operation.parentOperators : []).filter(
      (parent): parent is number => isFiniteNumber(parent) && ids.has(parent),
    );
  const byParent = new Map<number, SnowflakeOperation[]>();
  for (const operation of step) {
    for (const parent of parentsOf(operation)) byParent.set(parent, [...(byParent.get(parent) ?? []), operation]);
  }
  const drawn = new Set<number>();
  return step
    .filter((operation) => parentsOf(operation).length === 0)
    .map((operation) => operationNode(operation, byParent, drawn, 0));
}

function readSteps(raw: unknown): SnowflakeOperation[][] | null {
  if (!isRecord(raw) || !Array.isArray(raw.Operations)) return null;
  const steps = raw.Operations.filter(Array.isArray).map((step: unknown[]) => step.filter(isOperation));
  return steps.some((step) => step.length > 0) ? steps.filter((step) => step.length > 0) : null;
}
