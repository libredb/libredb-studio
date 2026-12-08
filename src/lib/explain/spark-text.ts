import { classifySelectPrefix } from "@libredb/provider-sdk/sql";
import {
  buildPlanTree as buildTree,
  isPlanRecord as isRecord,
  type Plan,
  type PlanLine,
  type PlanNodeDraft,
  planCellText as cellText,
  withPlanRoot as withRoot,
} from "@libredb/provider-sdk/plan";
import type { ExplainStrategy } from "./types";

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
 * Apache Spark's plan: `EXPLAIN FORMATTED`, which plans without running and starts no Spark job, in both modes; no
 * plan is asked for beside an ordinary run.
 */
export const sparkTextStrategy: ExplainStrategy = {
  format: "spark-text",
  backgroundPlan: false,
  buildSql: (sql, _mode, grammar) => (classifySelectPrefix(sql, grammar) === null ? null : `EXPLAIN FORMATTED ${sql}`),
  extractPlan: (result) => result.rows ?? [],
  toPlan: (raw) => sparkPlanTree(raw),
};
