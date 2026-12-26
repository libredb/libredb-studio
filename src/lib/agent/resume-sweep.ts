/**
 * The producer backlog B9 asked for: a sweep that finds runs a dead
 * process left `running` and drives each one again, in-process.
 *
 * A run is driven exactly once, by the process that opened it; if that process
 * dies mid-run the run stays `running` with nobody to pick it up. This module
 * closes the loop for the local, single-instance backend: at boot and then on a
 * timer it lists the runs the store's run index names, finds the ones that are stale, and drives
 * them through the same `driveAgentRun` the start route uses.
 *
 * Single-flight is the drive's own durable claim (backlog B5), not a
 * sweep bookkeeping flag: the sweep holds no claim, so `runInvestigation`'s
 * `claimDrive` is what refuses a run another drive already owns.
 *
 * **Scope:** automatic resume is guaranteed for the `local` backend only. The
 * multi-replica world is absent from the shipped artifacts (backlog B16), so no cross-replica sweep exists yet;
 * stating "the run is picked up automatically" must not be read as a promise on every
 * backend this application supports.
 *
 * **Resume latency:** a run orphaned by a crash is picked up only AFTER its
 * claim expires (run deadline plus grace) — this is EVENTUAL resume, not
 * immediate. The sweep's staleness threshold is wider than the claim expiry,
 * so a still-live drive always refuses the sweep's drive at claim time first.
 */

import { logger } from "@/lib/logger";
import { settingsUpToDate } from "@/lib/settings/values";
import {
  type AgentAvailability,
  agentResumeSweepIntervalMs,
  agentStaleRunAfterMs,
  availabilityWithoutIO,
  resolveAgentDurableBackend,
} from "./config";
import { AgentRunUnavailableError } from "./run-store";
import type { AgentRunService, AgentRunStatusReport } from "./run-service";
import { unknownSwitch } from "./switches";

/** The outcome of one sweep pass, for the operator's log line. */
export interface ResumeSweepOutcome {
  readonly claimed: number;
  readonly skipped: number;
  /**
   * Runs whose ledger names a statement language, workflow or goal rule this build does not have: left as they are and
   * never driven, on this pass and every later one, since the ledger is what names them and nothing here changes it.
   */
  readonly unavailable: number;
}

/**
 * Whether a run is a candidate for the sweep: still `running`, and its last
 * ledger activity is old enough that the process which drove it is gone.
 * "Unclaimed" is deliberately NOT decided here — the claim attempt is the
 * authority, so a still-live drive refuses the sweep at `claimDrive` instead of
 * a staleness reading being asked to outguess it.
 */
export function isStaleRun(report: AgentRunStatusReport, nowMs: number, staleAfterMs: number): boolean {
  if (report.record.status !== "running") return false;
  // The last EVENT's timestamp, not `updatedAtMs`: a drive claim is a control
  // record, and taking it would let a claim refresh a run's staleness — the
  // sweep must ask "did the run DO anything recently", not "did the ledger move".
  const events = report.record.events;
  const lastActivityMs = events.length > 0 ? events[events.length - 1].atMs : report.record.createdAtMs;
  return lastActivityMs + staleAfterMs <= nowMs;
}

/**
 * Lists the run ids the sweep considers: the store's run index on the `local` backend, and none on any other.
 *
 * The scope is the one the sweep has always had: the drive claim serializes drives within one process only (backlog
 * B5), so a sweep on the multi-replica backend could drive one run from two replicas. Before the run index, the list
 * came from the 4.x local world's own files, which a server on the multi-replica backend never had, so it found nothing
 * there. The backend check states that scope instead of leaving it to a directory's absence.
 */
export async function listLocalAgentRunIds(service: AgentRunService): Promise<string[]> {
  if (resolveAgentDurableBackend() !== "local") return [];
  return [...(await service.listRunIds())];
}

/**
 * The ids of the runs this process has already reported as unavailable to the sweep. Such a run stays `running` on its
 * ledger and is met again on every pass, while no history list or panel names it, so the first meeting is logged at warn
 * and later passes stay quiet: one line per stranded run per process, not one per pass. Process memory on purpose: a
 * restarted process reports each such run again, once.
 */
const REPORTED_UNAVAILABLE_RUNS = new Set<string>();

function reportUnavailableRun(error: AgentRunUnavailableError): void {
  if (REPORTED_UNAVAILABLE_RUNS.has(error.runId)) return;
  REPORTED_UNAVAILABLE_RUNS.add(error.runId);
  logger.warn("agent resume sweep left a run it cannot read as it is", {
    route: "agent-resume-sweep",
    runId: error.runId,
    field: error.refusal.field,
    reason: error.refusal.reason,
  });
}

/**
 * One pass over the candidate run ids: stale running runs are driven, and the
 * drive is the single-flight — `runInvestigation` claims the run before it
 * steps, so a run another drive already owns refuses with `RUN_ALREADY_DRIVEN`
 * and is skipped, not failed. The sweep holds no claim of its own: holding one
 * here would make the drive refuse itself. Each drive is tried in its own
 * `try/catch`, so one run's throw never prevents a later run id from being
 * reached. A run whose ledger the store refuses as naming an id this build does
 * not have (`AgentRunUnavailableError`) is counted as `unavailable` and left as
 * it is, with one warn line the first time this process meets it
 * (`REPORTED_UNAVAILABLE_RUNS`). Any other refusal of a status read still ends
 * the pass (B174).
 *
 * `mayDrive` is asked before each drive, once a stale run is found. While it says no the
 * pass ends and the run stays as it is: a drive would end it as failed, and a later pass
 * can still have it answered. A run on a person's own connection waits alone for the same
 * reason, while it is not known whether the agent may use such connections.
 */
export async function sweepStaleRuns(options: {
  readonly service: AgentRunService;
  readonly drive: (runId: string) => Promise<unknown>;
  readonly runIds: readonly string[];
  readonly now?: () => number;
  readonly staleAfterMs: number;
  readonly mayDrive?: () => Promise<boolean>;
}): Promise<ResumeSweepOutcome> {
  const now = options.now ?? Date.now;
  const staleAfterMs = options.staleAfterMs;
  let claimed = 0;
  let skipped = 0;
  let unavailable = 0;

  for (const runId of options.runIds) {
    let report: AgentRunStatusReport | null;
    try {
      report = await options.service.status(runId);
    } catch (error) {
      if (!(error instanceof AgentRunUnavailableError)) throw error;
      reportUnavailableRun(error);
      unavailable += 1;
      continue;
    }
    if (report === null || !isStaleRun(report, now(), staleAfterMs)) continue;
    if (options.mayDrive !== undefined && !(await options.mayDrive())) break;
    if (unknownSwitch(report.record.connectionId) !== null) continue;

    try {
      await options.drive(runId);
      claimed += 1;
    } catch {
      skipped += 1;
    }
  }

  return { claimed, skipped, unavailable };
}

/**
 * One full sweep against the real service and drive. Exported so a test can
 * drive it once; `startAgentResumeSweep` is the timer around it.
 */
/**
 * One sweep against injected dependencies — the seam a test drives without a
 * real model, connection or world. `runResumeSweepOnce` supplies the real ones.
 */
export async function sweepOnce(options: {
  readonly service: AgentRunService;
  readonly drive: (runId: string) => Promise<unknown>;
  readonly now?: () => number;
  readonly staleAfterMs?: number;
  readonly mayDrive?: () => Promise<boolean>;
  readonly listRunIds?: () => Promise<string[]>;
}): Promise<ResumeSweepOutcome> {
  const runIds = await (options.listRunIds ?? (() => listLocalAgentRunIds(options.service)))();
  return sweepStaleRuns({
    service: options.service,
    drive: options.drive,
    runIds,
    now: options.now,
    staleAfterMs: options.staleAfterMs ?? agentStaleRunAfterMs(),
    mayDrive: options.mayDrive,
  });
}

/**
 * The pieces `runResumeSweepOnce` needs from the real runtime, kept as one seam
 * so a test can drive the glue without a model, a connection or a world.
 */
export interface ResumeSweepRuntime {
  readonly driveAgentRun: (runId: string) => Promise<unknown>;
  readonly getAgentRunService: () => Promise<AgentRunService>;
}

/**
 * One full sweep against the real service and drive. Every dependency is
 * injectable: `runtime` supplies the drive and the service, `availability` is
 * the gate, and `sweep` is the pass itself. `startAgentResumeSweep` is
 * the timer around the real version.
 *
 * It works with the settings read last, so an idle server leaves the store alone. It has them checked in two places
 * only: while the agent is off because a setting is not known, since a process whose first read failed would otherwise
 * resume nothing until somebody sends it a request, and before it drives a stale run it has found. So an idle server
 * that knows the agent to be off learns only with its next request that it was switched on again.
 */
export async function runResumeSweepOnce(
  runtime: () => Promise<ResumeSweepRuntime> = () => import("./runtime"),
  availability: () => AgentAvailability = availabilityWithoutIO,
  sweep: typeof sweepOnce = sweepOnce,
): Promise<ResumeSweepOutcome> {
  // Read once and again only after a check, because a reading prints a line for a value it does not know.
  let gate = availability();
  if (!gate.available && gate.reason === "SETTINGS_UNKNOWN") {
    await settingsUpToDate();
    gate = availability();
  }
  if (!gate.available) return { claimed: 0, skipped: 0, unavailable: 0 };
  try {
    const { driveAgentRun, getAgentRunService } = await runtime();
    const service = await getAgentRunService();
    const outcome = await sweep({
      service,
      drive: driveAgentRun,
      mayDrive: async () => {
        await settingsUpToDate();
        return availability().available;
      },
    });
    // Only a claim or a skip makes the line: an unavailable run is left as it is on
    // every pass by design and reports itself once (`REPORTED_UNAVAILABLE_RUNS`), so
    // counting it alone would log the same line forever.
    if (outcome.claimed > 0 || outcome.skipped > 0) {
      logger.info("agent resume sweep finished", { route: "agent-resume-sweep", ...outcome });
    }
    return outcome;
  } catch (error) {
    logger.error("agent resume sweep failed", error, { route: "agent-resume-sweep" });
    return { claimed: 0, skipped: 0, unavailable: 0 };
  }
}

/**
 * Starts the resume sweep: once now, then on the configured interval. The
 * scheduler is injectable so the test can assert both halves without waiting.
 * Returns the timer handle, or `undefined` when the interval is disabled.
 */
export function startAgentResumeSweep(
  schedule: (run: () => void, intervalMs: number) => unknown = (run, intervalMs) => {
    const timer = setInterval(run, intervalMs);
    // The sweep must never hold the process open on its own: a ref'd timer
    // would keep a test worker (and a short-lived CLI process) alive after its
    // work is done.
    timer.unref?.();
    return timer;
  },
): unknown {
  const intervalMs = agentResumeSweepIntervalMs();
  const run = (): void => {
    void runResumeSweepOnce();
  };
  void run();
  return schedule(run, intervalMs);
}
