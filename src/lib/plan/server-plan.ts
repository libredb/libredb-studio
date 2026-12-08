/**
 * The one place Studio's server asks how an engine's plan is asked, builds or declines a plan statement, and draws a
 * plan from the rows that statement answered. Server only: the browser receives the drawn plan, never a reader or a
 * function name.
 *
 * A format the registry holds an explain strategy for (`getExplainStrategy` in src/lib/explain) is read by that
 * strategy, whatever the engine declares. Any other format is read by the engine's declaration (`editor.plan`, composed
 * by `composeEditorFacts`): its plan statement is built by the function its package names
 * (`/editor/plan/statement`, called through `callPackageFunction`), and asked by request where it names none; its plan
 * is drawn by the renderer its package names (`/editor/plan/render`, through `readPackagePlan`), and by Studio's own
 * neutral row drawing (`planRowsStrategy`) where it names none. Each function is package code called in Studio's
 * process, handed frozen copies, its answer held to its slot's form by the SDK. The callers do not change when a
 * format's functions move to the package that serves it.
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
import { type ExplainMode, getExplainStrategy, heldPlanOffer } from "@/lib/explain";
import { planRowsStrategy } from "@/lib/explain/plan-rows";
import type { Plan } from "@libredb/provider-sdk/plan";
import { callPackageFunction, readPackagePlan } from "@/lib/provider-host/package-functions";
import { readLeadingKeyword } from "@/lib/sql/leading-keyword";
import { countCodeStatements } from "@/lib/sql/statement-splitter";

/**
 * How many UTF-8 bytes a built plan statement may add to the statement it plans: the longest prefix a builder adds is
 * 40 bytes (measured 2026-12-07 over 1,824 built statements of every built format, both modes), so 256 leaves room for
 * any prefix and refuses a statement that carries more than one.
 */
const PLAN_STATEMENT_SLACK_BYTES = 256;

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
 * How a plan in `format` is asked and when (`PlanOffer`): as the registry's strategy states it for a format the
 * registry holds (`heldPlanOffer`), and as `plan`, the engine's composed declaration, states it otherwise
 * (`declaredPlanOffer`). The server catalog's composer hands it to the client facts projection, so an engine's catalog
 * entry serves the offer and never a function name.
 */
export function formatPlanOffer(format: string, plan: ComposedEditorPlan): PlanOffer {
  return getExplainStrategy(format) === null ? declaredPlanOffer(plan) : heldPlanOffer(format);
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
 * How `engine`'s plan is asked and when (`PlanOffer`), from the format its record declares, the offer its catalog entry
 * serves the browser (`formatPlanOffer`), or null where its record offers none.
 */
export function planOfferOf(engine: EngineRecord): PlanOffer | null {
  const format = recordExplainSupport(engine).explainFormat;
  return format === undefined ? null : formatPlanOffer(format, declaredPlan(engine));
}

/**
 * The statement that asks `format`'s plan of `statement` in `mode` on `engine`, read under the engine record's
 * grammar, or the decline with its sentence. The caller hands only a text that leads with SELECT or WITH under that
 * grammar.
 *
 * A format the registry holds is built by its strategy, and the built statement is held to three checks before it is
 * answered, so a statement that is not a plan of the one statement asked is never sent: it reads as exactly one
 * statement under the engine's grammar, it leads with `EXPLAIN` under it, and it adds at most
 * `PLAN_STATEMENT_SLACK_BYTES` UTF-8 bytes to the statement. Any other format is built by the plan statement function
 * the engine's package names, handed the format, the statement, the mode and a frozen copy of the grammar, whose answer
 * the SDK's `plan-statement` form holds to the same three checks.
 *
 * @throws {Error} Naming the engine and the format, for a format planned by request (no statement is built for one),
 * and for a statement the registry's strategy built that fails a check: each a host defect, and the request ends with
 * nothing sent.
 * @throws {PackageFunctionError} For a package's function that throws or answers outside its form, and the request ends
 * with nothing sent.
 * @throws {AgentComposedSqlError} Of the code a package's function threw as its own `reasonCode`.
 */
export function planStatementOf(
  engine: EngineRecord,
  format: string,
  statement: string,
  mode: ExplainMode,
): PlanStatementAnswer {
  const strategy = getExplainStrategy(format);
  const byRequest = strategy === null ? declaredPlan(engine).statement === null : strategy.planByRequest === true;
  if (byRequest) {
    throw new Error(
      `The engine record ${engine.id} asked a plan statement in the format ${format}, which is planned by request and builds none`,
    );
  }
  const grammar = planGrammar(engine);
  if (strategy === null) {
    return callPackageFunction(engine, "/editor/plan/statement", [format, statement, mode, grammar]);
  }
  const built = strategy.buildSql(statement, mode, grammar);
  if (built === null) return { declined: strategy.declineReason?.(statement, mode, grammar) ?? null };
  const refused = builtStatementRefusal(statement, built, grammar);
  if (refused !== null) {
    throw new Error(`The plan statement built in the format ${format} on ${engine.id} ${refused}, so it is not sent`);
  }
  return { statement: built };
}

/** Which check `built`, the plan statement of `statement`, fails under `grammar`, or null where it passes all three. */
function builtStatementRefusal(statement: string, built: string, grammar: SqlGrammar): string | null {
  if (countCodeStatements(built, grammar) !== 1) return "is not exactly one statement";
  if (readLeadingKeyword(built, grammar)?.keyword !== "EXPLAIN") return "does not lead with EXPLAIN";
  if (Buffer.byteLength(built, "utf8") > Buffer.byteLength(statement, "utf8") + PLAN_STATEMENT_SLACK_BYTES) {
    return `adds more than ${PLAN_STATEMENT_SLACK_BYTES} bytes to the statement`;
  }
  return null;
}

/**
 * The plan drawn from `rows`, the rows `format`'s plan request answered on `engine`, or null for rows it cannot read:
 * by the registry's strategy for a format the registry holds, by the renderer the engine's package names for any other
 * format (`readPackagePlan`, which answers null for a renderer that throws or answers outside the SDK's `plan` form),
 * and by Studio's neutral row drawing where it names none. The reader is handed the rows as their JSON text reads, the
 * rows the response carries to the browser, so it reads what a reader in the browser read of the same response.
 */
export function planOf(
  engine: EngineRecord,
  format: string,
  rows: readonly Readonly<Record<string, unknown>>[],
): Plan | null {
  const answered: Record<string, unknown>[] = JSON.parse(JSON.stringify(rows));
  const strategy = getExplainStrategy(format);
  if (strategy !== null) return strategy.toPlan(strategy.extractPlan({ rows: answered }));
  if (declaredPlan(engine).render !== null) return readPackagePlan(engine, format, answered);
  return planRowsStrategy.toPlan(planRowsStrategy.extractPlan({ rows: answered }));
}

/**
 * The plan drawn from `rows`, the rows a plan operation of an agent run on the engine `engine` stored, by the reader of
 * the format the engine's record declares, the format the agent reads its plans by; null for a run that records no
 * engine (a run header written before runs recorded one), for an engine whose record declares no format, and for rows
 * the reader cannot read: the registry's strategy, the renderer the engine's package names, or Studio's neutral row
 * drawing, as `planOf` reads them. The agent's artifact route answers it beside the rows.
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
