/**
 * The plan tree: the one shape a plan reader answers and Studio's plan view draws, whatever engine produced the plan.
 * A plan reader builds its steps as drafts, `PlanNodeDraft`, and answers a `Plan` whose root is a `PlanNode`.
 */

/** Which plan is asked: the engine's estimate alone, or a plan of a run that measures what it did. */
export type PlanMode = "estimate" | "analyze";

/** How the costed view draws a step: its icon and its tint. */
export type PlanNodeRole = "full-scan" | "index-scan" | "scan" | "join" | "sort" | "limit" | "aggregate" | "hash";

/** The figures a step reports, each only where the engine reports it. */
export interface PlanNodeMetrics {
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

/**
 * A step of a plan while a reader builds it, before the plan is answered: the members of {@link PlanNode} a tree reader
 * sets, each still open to setting, and its children still open to appending to. A finished draft is a `PlanNode`.
 */
export interface PlanNodeDraft {
  label: string;
  detail?: string;
  metrics?: { estRows?: number; estCost?: number; actualRows?: number; actualTimeMs?: number };
  children: PlanNodeDraft[];
}

/** One thing a costed plan's reader found worth saying, with how much it matters. */
export interface PlanFinding {
  readonly severity: "critical" | "warning" | "info";
  readonly title: string;
  readonly description: string;
}

/** One figure a costed plan's reader shows, with how it reads. */
export interface PlanInsight {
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
