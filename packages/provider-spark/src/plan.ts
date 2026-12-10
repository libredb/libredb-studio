/**
 * Apache Spark's plan, in its explain format `spark-text`: the plan functions its manifest names under `editor.plan`,
 * served in the record's function table (`SPARK_FUNCTIONS`, ./functions), which Studio's server calls to build the
 * statement that asks a plan and to draw the plan from the rows it answered. Moved from Studio's `spark-text` explain
 * strategy with its readings unchanged.
 *
 * The plan is `EXPLAIN FORMATTED`, which plans without running and starts no Spark job, in both modes; no plan is asked
 * for beside an ordinary run (the manifest states no `editor.plan.background`). The statement is read under the grammar
 * handed, the engine's own; a statement that is no SELECT or WITH is declined with no sentence, since Studio's own
 * sentence that only a query can be explained says why.
 */
import type { PlanRenderFunction, PlanStatementFunction } from "@libredb/provider-sdk/calls";
import {
  buildPlanTree as buildTree,
  isPlanRecord as isRecord,
  type Plan,
  type PlanLine,
  type PlanNodeDraft,
  planCellText as cellText,
  withPlanRoot as withRoot,
} from "@libredb/provider-sdk/plan";
import { classifySelectPrefix } from "@libredb/provider-sdk/sql";

/** The explain format the manifest states (`editor.explainFormat`), the only format these functions read. */
const FORMAT = "spark-text";

/** @throws {TypeError} Naming the format, for a format other than the one the manifest states. */
function assertFormat(format: string): void {
  if (format !== FORMAT) {
    throw new TypeError(`Apache Spark's plan functions read the explain format ${FORMAT}, not ${format}`);
  }
}

const PHYSICAL_PLAN = "== Physical Plan ==";

/**
 * The leading run that means "deeper": spaces and the glyphs Spark draws its trees with, `+-`, `:-`, `:` and `|`.
 * The SDK's `PLAN_INDENT` is not reused: it covers the box glyphs other engines draw, not these.
 */
const TREE_PREFIX = /^(?: |:-|\+-|:|\|)*/;

/** A numbered section's header, `(n) Name`. */
const SECTION_HEADER = /^\((\d+)\) /;

/** The number a tree line's label ends with, `Name (n)`. */
const NODE_NUMBER = /\((\d+)\)$/;

/** The numbered sections below the tree: each `(n) Name` and its `Key: value` lines up to a blank line, by number. */
function sectionDetails(lines: readonly string[]): Map<string, string> {
  const details = new Map<string, string>();
  let number: string | undefined;
  let body: string[] = [];
  const close = () => {
    if (number !== undefined) details.set(number, body.join("\n"));
    number = undefined;
    body = [];
  };
  for (const line of lines) {
    const header = SECTION_HEADER.exec(line);
    if (header !== null) {
      close();
      number = header[1];
    } else if (line.trim() === "") {
      close();
    } else if (number !== undefined) {
      body.push(line);
    }
  }
  close();
  return details;
}

/**
 * The tree of an `EXPLAIN FORMATTED` answer: the first column of its one row is the plan text, the lines between
 * `== Physical Plan ==` and the first blank line are the tree, each line's depth the length of its glyph run, and a
 * numbered section becomes the detail of the node whose label ends with its number. `null` on any other shape; it
 * never throws.
 */
function sparkPlanTree(raw: unknown): Plan | null {
  if (!Array.isArray(raw) || raw.length === 0 || !isRecord(raw[0])) return null;
  const text = cellText(Object.values(raw[0])[0]);
  const lines = text.split("\n");
  const start = lines.indexOf(PHYSICAL_PLAN);
  if (start === -1) return null;
  let end = start + 1;
  while (end < lines.length && lines[end].trim() !== "") end++;
  const details = sectionDetails(lines.slice(end));
  const planLines: PlanLine[] = lines.slice(start + 1, end).map((line) => {
    const indent = TREE_PREFIX.exec(line)?.[0].length ?? 0;
    const label = line.slice(indent).trimEnd();
    const number = NODE_NUMBER.exec(label)?.[1];
    const detail = number === undefined ? undefined : details.get(number);
    const node: PlanNodeDraft = detail === undefined ? { label, children: [] } : { label, detail, children: [] };
    return { indent, text: label, node };
  });
  if (planLines.length === 0) return null;
  // The raw tab shows the plan as Spark printed it.
  return { root: withRoot(buildTree(planLines)), raw: text };
}

/**
 * The statement that asks Apache Spark's plan of `statement`: `EXPLAIN FORMATTED` in front of it in both modes where it
 * is led by SELECT or WITH under the grammar handed, or a decline with no sentence.
 *
 * @throws {TypeError} For a format other than `spark-text`.
 */
export const planStatement: PlanStatementFunction = (format, statement, _mode, grammar) => {
  assertFormat(format);
  return classifySelectPrefix(statement, grammar) === null
    ? { declined: null }
    : { statement: `EXPLAIN FORMATTED ${statement}` };
};

/**
 * The plan drawn from the rows Apache Spark's `EXPLAIN FORMATTED` answered; null for rows that hold no plan.
 *
 * @throws {TypeError} For a format other than `spark-text`.
 */
export const renderPlan: PlanRenderFunction = (format, rows) => {
  assertFormat(format);
  return sparkPlanTree(rows);
};
