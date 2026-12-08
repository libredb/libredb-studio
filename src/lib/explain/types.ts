import type { Plan, PlanMode } from "@libredb/provider-sdk/plan";
import type { SqlGrammar } from "@libredb/provider-sdk/sql";
import type { ExplainFormat } from "@/lib/db/types";

/** The mode a plan is asked in, as the SDK's plan entry names it (`PlanMode`). */
export type ExplainMode = PlanMode;

/**
 * One strategy per ExplainFormat (registered in ./index.ts). Strategies are
 * pure and per-dialect-isolated: a change for one dialect must never touch
 * another dialect's file.
 */
export interface ExplainStrategy {
  readonly format: ExplainFormat;
  /**
   * `false` where the editor sends no plan beside an ordinary run, because the engine bills every plan request. Absent
   * means the editor asks for an estimate plan in the background beside every run of a statement the strategy explains.
   */
  readonly backgroundPlan?: false;
  /**
   * `true` where the plan request is a free dry run that prices the statement without running or billing it, so the
   * editor asks for it while the person types and shows what the statement would process. Absent means the plan is
   * asked for only on demand.
   */
  readonly liveEstimate?: true;
  /**
   * `true` where the plan is asked by sending the editor's statement unchanged with the execute request field `plan`,
   * which a session whose execute honours `plan` plans without running: `buildSql` answers the caller's text as written,
   * for every statement kind, and Studio offers the format only to an engine whose execute honours `plan`. Absent means
   * the statement is one of the engine's own language, built only for a text that leads with SELECT or WITH, and sent as
   * an ordinary statement.
   */
  readonly planByRequest?: true;
  /**
   * Dialect EXPLAIN SQL for a SELECT statement, or null when not explainable.
   *
   * `grammar` is the statement grammar of the engine the plan is asked of: the server hands its engine record's. A
   * strategy reads the statement's structure under it, never under a grammar its module resolves. A strategy that reads
   * none keeps its own reading: a format planned by request reads no structure, and a strategy that reads the leading
   * keyword with no grammar reads it under the SDK's `DEFAULT_SQL_GRAMMAR`.
   */
  buildSql(sql: string, mode: ExplainMode, grammar: SqlGrammar): string | null;
  /**
   * Why `buildSql` declines this statement in this mode under `grammar`, as the sentence a person reads, or null when it does not
   * decline it, or declines it only for not being a SELECT, which the caller says in its own words.
   *
   * Optional: a strategy that declines by the statement's kind alone has nothing to add, and the caller's sentence
   * stands. One that declines a SELECT-shaped statement too implements it, or the person is told that a SELECT is not
   * one.
   */
  declineReason?(sql: string, mode: ExplainMode, grammar: SqlGrammar): string | null;
  /** Maps the rows the format's plan request answered to the value `toPlan` reads. Never throws. */
  extractPlan(result: { rows?: Array<Record<string, unknown>> }): unknown;
  /** Maps that value to the neutral plan the plan view draws. Never throws; null on foreign shapes. */
  toPlan(raw: unknown): Plan | null;
}
