/**
 * MySQL's plans, in the two explain formats its manifest states: `mysql-json` (`editor.explainFormat`) and its
 * alternative `mysql-text` (`editor.explainFormatAlternatives`), the plain `EXPLAIN` a session states where its server
 * refuses the JSON form. These are the two functions the manifest names under `editor.plan`, served in the record's
 * function table (`MYSQL_FUNCTIONS`, ../overlay), which Studio's server calls to build the statement that asks a plan
 * and to draw the plan from the rows it answered.
 *
 * Neither format's `EXPLAIN` runs what it explains, so both modes build the same statement and the manifest asks an
 * estimate beside a run (`background`).
 *
 * The statement is read under the SDK's default grammar (`classifySelectPrefix` with no grammar), as Studio's
 * strategies read it, and the grammar Studio hands is not read: measured over Studio's plan statement corpus, MySQL's
 * own grammar reads the leading keyword of none of its 342 texts differently, and both formats only describe, so a
 * reading that differs could at most offer or withhold the Explain button.
 */
import type { PlanRenderFunction, PlanStatementFunction } from "@libredb/provider-sdk/calls";
import type { Plan } from "@libredb/provider-sdk/plan";
import { buildJsonPlanStatement, renderJsonPlan } from "./json";
import { buildTextPlanStatement, renderTextPlan } from "./text";

/** How one format's plan is asked and drawn. */
interface PlanFormat {
  /** The statement that asks the plan, or null where the statement is not one the format explains. */
  build(sql: string): string | null;
  /** The plan drawn from the rows the statement answered; null for rows it cannot read. */
  render(rows: readonly Record<string, unknown>[]): Plan | null;
}

/** The formats the manifest states, in its order: the declared format, then its alternative. */
const FORMATS: Readonly<Record<string, PlanFormat>> = Object.freeze({
  "mysql-json": { build: buildJsonPlanStatement, render: renderJsonPlan },
  "mysql-text": { build: buildTextPlanStatement, render: renderTextPlan },
});

/** @throws {TypeError} Naming the format, for a format the manifest does not state. */
function formatOf(format: string): PlanFormat {
  const found = Object.hasOwn(FORMATS, format) ? FORMATS[format] : undefined;
  if (found === undefined) {
    throw new TypeError(`MySQL's plan functions read the explain formats mysql-json and mysql-text, not ${format}`);
  }
  return found;
}

/**
 * The statement that asks MySQL's plan of `statement` in `format`: the statement behind the format's prefix in both
 * modes, or a decline with no sentence where the statement leads with neither SELECT nor WITH.
 *
 * @throws {TypeError} For a format the manifest does not state.
 */
export const planStatement: PlanStatementFunction = (format, statement) => {
  const built = formatOf(format).build(statement);
  return built === null ? { declined: null } : { statement: built };
};

/**
 * The plan drawn from the rows the format's statement answered: the step tree of either JSON shape, or the printed
 * tree; null for rows the format cannot read.
 *
 * @throws {TypeError} For a format the manifest does not state.
 */
export const renderPlan: PlanRenderFunction = (format, rows) => formatOf(format).render(rows);
