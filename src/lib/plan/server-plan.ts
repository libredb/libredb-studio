/**
 * The one place Studio's server asks how an engine's plan is asked, builds or declines a plan statement, and draws a
 * plan from the rows that statement answered. Server only: the browser receives the drawn plan, never a reader or a
 * function name.
 *
 * Every format is read by the engine's one declaration (`editor.plan`, composed by `composeEditorFacts`), whatever the
 * format's name: its plan statement is built by the function its package names
 * (`/editor/plan/statement`, called through `callPackageFunction`), and asked by request where it names none; its plan
 * is drawn by the renderer its package names (`/editor/plan/render`, through `readPackagePlan`), and by Studio's own
 * neutral row drawing (`drawPlanRows` in src/lib/plan/row-drawing.ts) where it names none. Each function is package
 * code called in Studio's process, handed frozen copies, its answer held to its slot's form by the SDK. The callers do
 * not change when a format's functions move to the package that serves it.
 */
import type { SqlGrammar } from "@libredb/provider-sdk/sql";
import type { PlanStatementAnswer } from "@libredb/provider-sdk/calls";
import { recordExplainSupport } from "@/lib/db/client-capabilities";
import {
  type ComposedEditorPlan,
  composeEditorFacts,
  declaredPlanOffer,
  type PlanOffer,
} from "@/lib/db/engine-catalog/projection";
import { type EngineRecord, servedEngineRecord } from "@/lib/db/server-catalog";
import type { Plan, PlanMode } from "@libredb/provider-sdk/plan";
import { callPackageFunction, readPackagePlan } from "@/lib/provider-host/package-functions";
import { drawPlanRows } from "@/lib/plan/row-drawing";

/**
 * The statement grammar a plan of `engine`'s statement is read under: its record's, the one its count and its builder
 * read. A record that offers a plan holds one, so none is a host defect.
 *
 * @throws {Error} Naming the engine, for a record that offers a plan and holds no statement grammar.
 */
export function planGrammar(engine: EngineRecord): SqlGrammar {
  if (engine.statementGrammar === null) {
    throw new Error(`The engine record ${engine.id} offers a plan and holds no statement grammar`);
  }
  return engine.statementGrammar;
}

/**
 * The plan `engine` declares (`editor.plan`), composed at its absent readings where it leaves members out.
 *
 * @throws {Error} A host defect, naming the engine, for a record whose package's manifest declares no engine of its id.
 */
function declaredPlan(engine: EngineRecord): ComposedEditorPlan {
  const declaration = engine.source.package.record.manifest.engines.find(({ id }) => id === engine.id);
  if (declaration === undefined) {
    throw new Error(`The engine record ${engine.id} is served by a package whose manifest declares no such engine`);
  }
  return composeEditorFacts(declaration.editor).plan;
}

/**
 * How `engine`'s plan is asked and when (`PlanOffer`), as its composed declaration states it (`declaredPlanOffer`), the
 * offer its catalog entry serves the browser, or null where its record offers none.
 */
export function planOfferOf(engine: EngineRecord): PlanOffer | null {
  const format = recordExplainSupport(engine).explainFormat;
  return format === undefined ? null : declaredPlanOffer(declaredPlan(engine));
}

/**
 * The statement that asks `format`'s plan of `statement` in `mode` on `engine`, read under the engine record's
 * grammar, or the decline with its sentence. The caller hands only a text that leads with SELECT or WITH under that
 * grammar.
 *
 * The statement is built by the plan statement function the engine's package names, handed the format, the statement,
 * the mode and a frozen copy of the grammar, whose answer the SDK's `plan-statement` form holds to three checks, so a
 * statement that is not a plan of the one statement asked is never sent: it reads as exactly one statement under the
 * engine's grammar, it leads with `EXPLAIN` under it, and it adds at most the SDK's `PLAN_STATEMENT_SLACK_BYTES` UTF-8
 * bytes to the statement.
 *
 * @throws {Error} Naming the engine and the format, for an engine whose plan is asked by request (it names no statement
 * function, so no statement is built for it): a host defect, and the request ends with nothing sent.
 * @throws {PackageFunctionError} For a package's function that throws or answers outside its form, and the request ends
 * with nothing sent.
 * @throws {AgentComposedSqlError} Of the code a package's function threw as its own `reasonCode`.
 */
export function planStatementOf(
  engine: EngineRecord,
  format: string,
  statement: string,
  mode: PlanMode,
): PlanStatementAnswer {
  if (declaredPlan(engine).statement === null) {
    throw new Error(
      `The engine record ${engine.id} asked a plan statement in the format ${format}, which is planned by request and builds none`,
    );
  }
  return callPackageFunction(engine, "/editor/plan/statement", [format, statement, mode, planGrammar(engine)]);
}

/**
 * The plan drawn from `rows`, the rows `format`'s plan request answered on `engine`, or null for rows it cannot read:
 * by the renderer the engine's package names (`readPackagePlan`, which answers null for a renderer that throws or
 * answers outside the SDK's `plan` form), and by Studio's neutral row drawing (`drawPlanRows`) where it names none. The reader is handed the rows as their JSON text reads, the
 * rows the response carries to the browser, so it reads what a reader in the browser read of the same response.
 */
export function planOf(
  engine: EngineRecord,
  format: string,
  rows: readonly Readonly<Record<string, unknown>>[],
): Plan | null {
  const answered: Record<string, unknown>[] = JSON.parse(JSON.stringify(rows));
  if (declaredPlan(engine).render !== null) return readPackagePlan(engine, format, answered);
  return drawPlanRows(answered);
}

/**
 * The plan drawn from `rows`, the rows a plan operation of an agent run on the engine `engine` stored, by the reader of
 * the format the engine's record declares, the format the agent reads its plans by; null for a run that records no
 * engine (a run header written before runs recorded one), for an engine whose record declares no format, and for rows
 * the reader cannot read: the renderer the engine's package names, or Studio's neutral row drawing, as `planOf` reads
 * them. The agent's artifact route answers it beside the rows.
 *
 * @throws {ProviderUnavailableError | UnknownProviderError} For an engine the catalog does not serve, which reading the
 *   run's ledger refuses first (`runHeaderRefusal`).
 */
export function storedPlanOf(
  engine: string | undefined,
  rows: readonly Readonly<Record<string, unknown>>[],
): Plan | null {
  if (engine === undefined) return null;
  const record = servedEngineRecord(engine);
  const format = recordExplainSupport(record).explainFormat;
  return format === undefined ? null : planOf(record, format, rows);
}
