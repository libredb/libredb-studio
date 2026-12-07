import type { SqlGrammar } from "@libredb/provider-sdk/sql";
import type { ExplainFormat } from "@/lib/db/types";
import type { AgentPlanSummary } from "./plan-access";

export type ExplainMode = "estimate" | "analyze";

export type ExplainPlanNode = {
  Plan?: ExplainPlanNode;
  "Node Type"?: string;
  Strategy?: string;
  "Actual Rows"?: number;
  "Plan Rows"?: number;
  "Actual Total Time"?: number;
  "Total Cost"?: number;
  "Shared Hit Blocks"?: number;
  "Shared Read Blocks"?: number;
  "Relation Name"?: string;
  "Actual Loops"?: number;
  Filter?: string;
  "Index Name"?: string;
  Plans?: ExplainPlanNode[];
};

export type ExplainPlanResult = {
  Plan?: ExplainPlanNode;
  "Execution Time"?: number;
  "Planning Time"?: number;
};

export interface ExplainTreeNode {
  label: string;
  detail?: string;
  metrics?: { estRows?: number; estCost?: number; actualRows?: number; actualTimeMs?: number };
  children: ExplainTreeNode[];
}

/** How the costed view draws a step: its icon and its tint. */
export type PlanNodeRole = "full-scan" | "index-scan" | "scan" | "join" | "sort" | "limit" | "aggregate" | "hash";

interface PlanNodeMetrics {
  readonly estRows?: number;
  readonly estCost?: number;
  readonly actualRows?: number;
  readonly actualTimeMs?: number;
}

/** One step of a plan: a step with none of the optional members is drawn as the tree view draws it. */
export interface PlanNode {
  readonly label: string;
  /** What the step reads, drawn beside its label. */
  readonly target?: string;
  readonly detail?: string;
  readonly role?: PlanNodeRole;
  readonly metrics?: PlanNodeMetrics;
  readonly filter?: string;
  readonly index?: string;
  readonly cacheHits?: number;
  readonly diskReads?: number;
  readonly children: readonly PlanNode[];
}

interface PlanFinding {
  readonly severity: "critical" | "warning" | "info";
  readonly title: string;
  readonly description: string;
}

interface PlanInsight {
  readonly label: string;
  readonly value: string;
  readonly status: "good" | "warning" | "critical";
}

/** What a plan that reports costs or measurements adds: its presence selects the costed view. */
export interface PlanCosting {
  readonly executed: boolean;
  readonly plannedRows: number;
  readonly executionTimeMs: number;
  readonly totalRows: number;
  readonly totalCost: number;
  readonly findings: readonly PlanFinding[];
  readonly insights: readonly PlanInsight[];
}

/** One plan as every format answers it, whatever engine produced it: the one shape the plan view draws. */
export interface Plan {
  /** The plan's root step; null only beside `costing`, for a plan whose steps the renderer could not read. */
  readonly root: PlanNode | null;
  /** What the raw tab shows and the AI tab reads: a text as written, any other value as JSON. */
  readonly raw: unknown;
  readonly costing?: PlanCosting;
  /** What the statement would process when run, as the engine words the amount. */
  readonly processed?: string;
}

/** The plan of a tree render model: its root and its raw value, or null where the strategy drew none. */
export function treePlan(model: ExplainPlanInput | null): Plan | null {
  if (model === null) return null;
  if (model.kind !== "tree") throw new Error("treePlan reads a tree render model, not a costed one");
  return { root: model.root, raw: model.raw };
}

export type ExplainPlanInput =
  | { kind: "postgres-json"; plan: ExplainPlanResult[] }
  | { kind: "tree"; root: ExplainTreeNode; raw: unknown };

export interface StoredExplainPlan {
  format: ExplainFormat;
  raw: unknown;
}

/**
 * How the agent reads this format's estimating plan: the structural summary it compares and the auto-execute gate
 * weighs (`summarisePlan` in `src/lib/agent/plan-summary.ts`, `evaluateAutoExecute` in `src/lib/agent/auto-execute.ts`).
 *
 * A strategy carries one only once its reader has been verified against the engine's own grammar. Without one the
 * agent's summary is `unknown` and the gate refuses as an unverified dialect, which is the fail-closed answer: reading
 * a plan by another format's rule would be a claim about a plan nobody has looked at.
 */
export interface ExplainAgentReading {
  /**
   * Whether the summary carries a numeric cost for the WHOLE plan that the gate weighs against its ceiling, from an
   * engine that also preempts a statement that overruns. `true`: a plan reaching its rows through an index on at least
   * one side (`index` or `mixed`) passes when its cost is inside the ceiling, and a plan with no cost is refused.
   * `false`: the engine reports no cost, so `access` is the whole reading and only a wholly indexed plan passes.
   */
  readonly costed: boolean;
  /** Reads the rows the estimating plan answered into the summary. Never throws: the rows are an unchecked cast. */
  summarise(rows: readonly Record<string, unknown>[]): AgentPlanSummary;
}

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
   * `grammar` is the statement grammar of the engine the plan is asked of: the server hands its engine record's, the
   * browser the one its catalog entry serves. A strategy reads the statement's structure under it, never under a
   * grammar its module resolves. A strategy that reads none keeps its own reading: a format planned by request reads no
   * structure, and a strategy that reads the leading keyword with no grammar reads it under the SDK's
   * `DEFAULT_SQL_GRAMMAR`.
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
  /** Maps a raw /api/db/query result to the value stored on QueryTab.explainPlan. Never throws. */
  extractPlan(result: { rows?: Array<Record<string, unknown>> }): unknown;
  /** Maps the stored raw value to the VisualExplain render model. Never throws; null on foreign shapes. */
  toRenderModel(raw: unknown): ExplainPlanInput | null;
  /** Maps the stored raw value to the neutral plan. Never throws; null on foreign shapes. */
  toPlan(raw: unknown): Plan | null;
  /** The agent's reading of this format's estimating plan, once verified; absent reads as unverified. */
  readonly agentReading?: ExplainAgentReading;
}
