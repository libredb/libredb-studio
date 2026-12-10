/**
 * PostgreSQL's plans, in the three explain formats its manifest states: `postgres-json` (`editor.explainFormat`) and its
 * two alternatives `postgres-text-analyze` and `postgres-text` (`editor.explainFormatAlternatives`), the plain `EXPLAIN`
 * a session states where its server refuses the JSON form. These are the three functions the manifest names under
 * `editor.plan` and `agent.overlay.dialect.planReading`, served in the record's function table (`POSTGRES_FUNCTIONS`,
 * ../overlay), which Studio's server calls to build the statement that asks a plan, to draw the plan from the rows it
 * answered, and to read the access an agent run weighs.
 *
 * Every format reads the statement under the grammar Studio hands, the engine's own, through one screen
 * (`isExplainableUnderGrammar`, ./json), so the Explain button appears for the same statements whichever format a
 * session states. An estimate never holds `ANALYZE`, which is what makes PostgreSQL run what it explains, so the
 * manifest asks one beside a run (`background`).
 */
import type { PlanRenderFunction, PlanStatementFunction, PlanSummaryFunction } from "@libredb/provider-sdk/calls";
import type { Plan, PlanMode } from "@libredb/provider-sdk/plan";
import type { SqlGrammar } from "@libredb/provider-sdk/sql";
import { buildJsonPlanStatement, renderJsonPlan, summarise } from "./json";
import { buildTextAnalyzePlanStatement, buildTextPlanStatement, renderTextPlan } from "./text";

/** How one format's plan is asked and drawn. */
interface PlanFormat {
  /** The statement that asks the plan, or null where the statement is not one the format explains. */
  build(sql: string, mode: PlanMode, grammar: SqlGrammar): string | null;
  /** The plan drawn from the rows the statement answered; null for rows it cannot read. */
  render(rows: readonly Record<string, unknown>[]): Plan | null;
}

/** The formats the manifest states, in its order: the declared format, then its alternatives. */
const FORMATS: Readonly<Record<string, PlanFormat>> = Object.freeze({
  "postgres-json": { build: buildJsonPlanStatement, render: renderJsonPlan },
  "postgres-text-analyze": { build: buildTextAnalyzePlanStatement, render: renderTextPlan },
  "postgres-text": { build: buildTextPlanStatement, render: renderTextPlan },
});

/** @throws {TypeError} Naming the format, for a format the manifest does not state. */
function formatOf(format: string): PlanFormat {
  const found = Object.hasOwn(FORMATS, format) ? FORMATS[format] : undefined;
  if (found === undefined) {
    throw new TypeError(
      `PostgreSQL's plan functions read the explain formats postgres-json, postgres-text-analyze and postgres-text, not ${format}`,
    );
  }
  return found;
}

/**
 * The statement that asks PostgreSQL's plan of `statement` in `format`: the statement behind the format's and the
 * mode's prefix, or a decline with no sentence where the statement is no SELECT under the grammar handed, or a `WITH`
 * that may write.
 *
 * @throws {TypeError} For a format the manifest does not state.
 */
export const planStatement: PlanStatementFunction = (format, statement, mode, grammar) => {
  const built = formatOf(format).build(statement, mode, grammar);
  return built === null ? { declined: null } : { statement: built };
};

/**
 * The plan drawn from the rows the format's statement answered: the costed step tree for `postgres-json`, the printed
 * tree for the two text formats; null for rows the format cannot read.
 *
 * @throws {TypeError} For a format the manifest does not state.
 */
export const renderPlan: PlanRenderFunction = (format, rows) => formatOf(format).render(rows);

/**
 * The access, rows and cost an agent run weighs, read from the rows of an estimating `postgres-json` plan, the format
 * the overlay's plan estimate asks (`EXPLAIN (FORMAT JSON)`).
 */
export const summarisePlan: PlanSummaryFunction = (rows) => summarise(rows);
