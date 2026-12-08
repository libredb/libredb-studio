/**
 * The structural plan reading the agent weighs, and the pieces every reader of an estimating plan shares (#330 T3).
 *
 * A plan reader verified against its engine's grammar answers an `AgentPlanSummary` from the rows its estimating plan
 * answered, and Studio's agent reads a plan only through such a reader, so the agent names no format and no engine. A
 * plan with no verified reader is `unknown` there, never read by a neighbour's rule.
 */

/** How the engine gets to the rows. Deliberately coarse: this is a comparison, not a plan viewer. */
export type AgentPlanAccess =
  /** At least one relation is read end to end, and none by an index. */
  | "full-scan"
  /** Every relation the plan names is reached through an index. */
  | "index"
  /** Both appear: an index on one side, a full read on another. */
  | "mixed"
  /** The plan says nothing this reading can interpret, or the dialect is unverified. */
  | "unknown";

export interface AgentPlanSummary {
  readonly access: AgentPlanAccess;
  /** The whole plan's estimate, when the engine reports one. Absent, never zero. */
  readonly estimatedRows?: number;
  readonly estimatedCost?: number;
  /**
   * At least one step of the plan said something this reading does not interpret, so `access` describes the steps
   * that WERE read and not the whole plan (#373 review).
   *
   * Set only by a reading that claims to read every step (the uncosted ones), and read by Studio's auto-execute gate
   * alone. It is a companion to `access` rather than a value of it because the two answer different questions:
   * `full-scan` beside this flag still means a table is read end to end, and folding the flag into `unknown` would
   * throw away the part the reading did establish.
   *
   * Absent when every step was read, the way the estimates are absent when the engine reports none: an explicit `false`
   * on a plan nobody flagged would read as a measurement of completeness, and this is only ever a measurement of
   * incompleteness.
   *
   * NOT read by the agent's comparison of two plans or by the timeline's wording of a plan's access, and that is
   * deliberate. A comparison is about how two statements differ in the access they were read to have; whether one of
   * them also sorted is not a difference this reading claims to have measured, so a comparison says exactly what it
   * said before this field existed.
   */
  readonly uninterpretedStep?: boolean;
}

/** What one step contributed: whether it scanned, whether it used an index, and whether it was read at all. */
export interface PlanAccessTally {
  scanned: boolean;
  indexed: boolean;
  /** A step that matched neither rule. Tallied only where a reading claims to read every step. */
  uninterpreted: boolean;
}

/** The access a tally of a plan's steps reads as: a scan and an index mixed, either alone itself, neither unknown. */
export function planAccessOf(tally: PlanAccessTally): AgentPlanAccess {
  if (tally.scanned && tally.indexed) return "mixed";
  if (tally.indexed) return "index";
  return tally.scanned ? "full-scan" : "unknown";
}

/** A number the engine reported, or nothing. `Number.isFinite` excludes NaN and Infinity alike. */
export function reportedPlanNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}
