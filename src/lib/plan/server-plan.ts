/**
 * The one place Studio's server asks how an engine's plan is asked, builds or declines a plan statement, and draws a
 * plan from the rows that statement answered. Server only: the browser receives the drawn plan, never a reader.
 *
 * Every function reads the explain strategy Studio holds for the format (`getExplainStrategy` in src/lib/explain), and
 * the callers do not change when a format's functions move to the package that serves it.
 */
import type { SqlGrammar } from "@libredb/provider-sdk/sql";
import { recordExplainSupport } from "@/lib/db/client-capabilities";
import type { EngineRecord } from "@/lib/db/server-catalog";
import type { ExplainFormat } from "@/lib/db/types";
import { EXPLAIN_FORMATS, type ExplainMode, type ExplainStrategy, getExplainStrategy } from "@/lib/explain";
import type { Plan } from "@/lib/explain/types";
import { readLeadingKeyword } from "@/lib/sql/leading-keyword";
import { countCodeStatements } from "@/lib/sql/statement-splitter";

/**
 * How many UTF-8 bytes a built plan statement may add to the statement it plans: the longest prefix a builder adds is
 * 40 bytes (measured 2026-12-07 over 1,824 built statements of every built format, both modes), so 256 leaves room for
 * any prefix and refuses a statement that carries more than one.
 */
const PLAN_STATEMENT_SLACK_BYTES = 256;

/**
 * How an engine's plan is asked and when: `asked` is `statement` where the server builds a plan statement of the
 * engine's own language and `request` where the editor's statement is sent with the execute request field `plan`;
 * `background` is whether the editor asks an estimate beside every run, and `liveEstimate` whether it asks one while
 * the person types.
 */
interface PlanOffer {
  readonly asked: "statement" | "request";
  readonly background: boolean;
  readonly liveEstimate: boolean;
}

/** A plan statement built of a statement, or a decline with the sentence a person reads, null where it has none. */
type PlanStatementAnswer = { readonly statement: string } | { readonly declined: string | null };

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
 * The strategy Studio holds for `format`.
 *
 * @throws {Error} A host defect, naming the engine and the format, for a format Studio holds no strategy for, which
 * admission refuses for every format an engine declares and a session states.
 */
function heldStrategy(engine: EngineRecord, format: string): ExplainStrategy {
  const held = EXPLAIN_FORMATS.find((candidate): candidate is ExplainFormat => candidate === format);
  const strategy = getExplainStrategy(held);
  if (strategy === null) {
    throw new Error(
      `The engine record ${engine.id} asked a plan in the format ${JSON.stringify(format)}, which LibreDB Studio holds no explain strategy for: a host defect`,
    );
  }
  return strategy;
}

/** How `engine`'s plan is asked and when, from the format its record declares, or null where its record offers none. */
export function planOfferOf(engine: EngineRecord): PlanOffer | null {
  const format = recordExplainSupport(engine).explainFormat;
  if (format === undefined) return null;
  const strategy = heldStrategy(engine, format);
  return {
    asked: strategy.planByRequest === true ? "request" : "statement",
    background: strategy.backgroundPlan !== false,
    liveEstimate: strategy.liveEstimate === true,
  };
}

/**
 * The statement that asks `format`'s plan of `statement` in `mode` on `engine`, read under the engine record's
 * grammar, or the decline with its sentence. The caller hands only a text that leads with SELECT or WITH under that
 * grammar.
 *
 * A built statement is held to three checks before it is answered, so a statement that is not a plan of the one
 * statement asked is never sent: it reads as exactly one statement under the engine's grammar, it leads with
 * `EXPLAIN` under it, and it adds at most `PLAN_STATEMENT_SLACK_BYTES` UTF-8 bytes to the statement.
 *
 * @throws {Error} Naming the engine and the format, for a format planned by request (no statement is built for one),
 * and for a built statement that fails a check: each a host defect, and the request ends with nothing sent.
 */
export function planStatementOf(
  engine: EngineRecord,
  format: string,
  statement: string,
  mode: ExplainMode,
): PlanStatementAnswer {
  const strategy = heldStrategy(engine, format);
  if (strategy.planByRequest === true) {
    throw new Error(
      `The engine record ${engine.id} asked a plan statement in the format ${format}, which is planned by request and builds none`,
    );
  }
  const grammar = planGrammar(engine);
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
 * The plan `format`'s reader draws from `rows`, the rows its plan request answered on `engine`, or null for rows it
 * cannot read. The reader is handed the rows as their JSON text reads, the rows the response carries to the browser,
 * so it reads what a reader in the browser read of the same response.
 *
 * @throws {Error} A host defect, naming the engine and the format, for a format Studio holds no strategy for.
 */
export function planOf(
  engine: EngineRecord,
  format: string,
  rows: readonly Readonly<Record<string, unknown>>[],
): Plan | null {
  const strategy = heldStrategy(engine, format);
  const answered: Record<string, unknown>[] = JSON.parse(JSON.stringify(rows));
  return strategy.toPlan(strategy.extractPlan({ rows: answered }));
}
