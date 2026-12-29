/**
 * The state of one question as a conversation shows it, and whether it keeps the conversation busy (#3890).
 *
 * Both are read off the run's own ledger against a clock, because no other record can tell a run that works from one
 * whose process is gone: the claim of a drive expires, and a run nobody claimed counts for `UNCLAIMED_RUN_MS` only.
 */
import type { AgentRunLedgerView } from "./run-store";
import type { AgentRunTerminalStatus } from "./types";

export type AgentQuestionState = "working" | "answered" | "not-answered" | "failed" | "stopped";

/** A state, with the sentence that explains it where the run's own entries do not. */
export interface AgentQuestionStanding {
  readonly state: AgentQuestionState;
  readonly stateReason?: string;
}

/** How long a run that was opened or resumed counts as working before a drive has claimed it. */
const UNCLAIMED_RUN_MS = 60_000;

export const INTERRUPTED_ANSWER = "Studio stopped while this answer was being written.";

/**
 * Whether the run keeps its conversation busy: it has not ended, a drive holds it or is about to, nobody asked for
 * Stop, and it is not paused. So Stop frees a conversation also where the run's process is gone.
 */
export function isWorking(view: AgentRunLedgerView, nowMs: number): boolean {
  if (view.terminal || view.record.status === "paused" || view.cancellationRequestedAtMs !== null) return false;
  if (view.driveClaim !== null) return view.driveClaim.expiresAtMs > nowMs;
  const resumed = view.record.events.findLast((event) => event.kind === "run-resumed");
  return nowMs - (resumed?.atMs ?? view.record.createdAtMs) < UNCLAIMED_RUN_MS;
}

/** The state of a run that ended. `answered` is the goal rule's verdict, null where no rule judged the run. */
export function stateOfEnding(status: AgentRunTerminalStatus, answered: boolean | null): AgentQuestionState {
  if (status === "cancelled") return "stopped";
  if (status === "failed") return "failed";
  return answered === true ? "answered" : "not-answered";
}

/** The state of a run, read from its ledger. */
export function stateOfRun(view: AgentRunLedgerView, nowMs: number): AgentQuestionStanding {
  const ending = view.record.events.findLast((event) => event.kind === "run-finished");
  if (ending?.kind === "run-finished") {
    const verdict = ending.goalVerdict;
    return { state: stateOfEnding(ending.status, verdict === undefined ? null : verdict.outcome === "answered") };
  }
  if (isWorking(view, nowMs)) return { state: "working" };
  if (view.record.status === "paused" || view.cancellationRequestedAtMs !== null) return { state: "stopped" };
  return { state: "failed", stateReason: INTERRUPTED_ANSWER };
}
