/**
 * The replica's report in store mode: register() (src/instrumentation.ts) runs `startProviderReplicaReports` once, after
 * boot admission, so the row says what this process serves once admission had its say (./install-outcome.ts).
 *
 * - One row per replica in the server store's `provider_replicas` (docs/STORAGE.md), keyed by the host name: on
 *   a cluster the pod name, so a container restart keeps its row and a new pod is a new row; in a container the
 *   container id unless the runtime names its host. Two hosts that share a name write one row.
 * - The row (`replicaRow`): the set version and digest served, both null for the bundled packages alone; `state`
 *   `serving`, or `install-failed` with `detail` the JSON `{ failedDigest, refusals: [{ rule, sentence }], serving:
 *   { version, digest } | null }`; when this process booted; when it was last seen.
 * - At boot the row is written and the rows not seen for 24 hours are pruned; a store that fails either is logged at
 *   error and the boot goes on.
 * - Every 60 s the row is written again with a new `seenAt`, read afresh from the outcome, on a timer that does not
 *   hold the process open; a failing write is logged at warn once per run of failures, and at info when it is written
 *   again. A shutdown hook stops the timer; the row stays, so the rollout view shows when the replica was last seen.
 */
import * as os from "node:os";
import { logger } from "@/lib/logger";
import { onShutdown } from "@/lib/shutdown";
import { getStorageProvider } from "@/lib/storage/factory";
import type { ProviderSetStore, StoredReplica } from "@/lib/storage/types";
import { type ProviderInstallOutcome, providerInstallOutcome } from "./install-outcome";

/** How often the row is written again, in milliseconds. */
export const REPLICA_REPORT_INTERVAL_MS = 60_000;

/** How long a row may go unseen before a boot prunes it, in milliseconds. */
export const REPLICA_PRUNE_AFTER_MS = 24 * 60 * 60 * 1000;

const ROUTE = "provider-replica";
const WRITE_FAILED =
  "The replica's report could not be written to the server store; the next report, in 60 s, tries again";

/** What the reports read and run; register() passes `REPLICA_REPORT_DEPENDENCIES`, a test its stand-ins. */
export interface ReplicaReportDependencies {
  readonly store: () => Promise<Pick<ProviderSetStore, "reportReplica" | "pruneReplicas">>;
  readonly hostname: () => string;
  readonly now: () => Date;
  /** Runs `tick` every `ms` milliseconds without holding the process open; answers the stop. */
  readonly every: (ms: number, tick: () => Promise<void>) => () => void;
}

/** The server store (the preflight refused store mode without one), the host name, the clock and an unref'd interval. */
export const REPLICA_REPORT_DEPENDENCIES: ReplicaReportDependencies = {
  // The preflight refused store mode with STORAGE_PROVIDER local, the only setting that has no server store.
  store: async () => (await getStorageProvider()) as ProviderSetStore,
  hostname: () => os.hostname(),
  now: () => new Date(),
  every: (ms, tick) => {
    const interval = setInterval(() => void tick(), ms);
    interval.unref();
    return () => clearInterval(interval);
  },
};

/** The row of `outcome` for the replica `replica`, seen at `seenAt`. */
export function replicaRow(outcome: ProviderInstallOutcome, replica: string, seenAt: string): StoredReplica {
  const { served, failure } = outcome;
  return {
    replica,
    runningVersion: served?.version ?? null,
    runningDigest: served?.digest ?? null,
    state: failure === null ? "serving" : "install-failed",
    detail:
      failure === null
        ? null
        : JSON.stringify({
            failedDigest: failure.failedDigest,
            refusals: failure.refusals,
            serving: served === null ? null : { version: served.version, digest: served.digest },
          }),
    bootedAt: outcome.bootedAt,
    seenAt,
  };
}

/** The outcome the boot install recorded; reporting before it is a boot order defect. */
function recordedOutcome(): ProviderInstallOutcome {
  const outcome = providerInstallOutcome();
  if (outcome === null) throw new Error("The replica's report started before the boot install recorded its outcome");
  return outcome;
}

/** Writes the row at boot, prunes, and starts the timer; see the module's docblock. */
export async function startProviderReplicaReports(
  deps: ReplicaReportDependencies = REPLICA_REPORT_DEPENDENCIES,
): Promise<void> {
  recordedOutcome();
  const replica = deps.hostname();
  const write = async () => {
    const store = await deps.store();
    await store.reportReplica(replicaRow(recordedOutcome(), replica, deps.now().toISOString()));
  };
  try {
    await write();
  } catch (error) {
    logger.error(WRITE_FAILED, error, { route: ROUTE });
  }
  try {
    const store = await deps.store();
    const pruned = await store.pruneReplicas(new Date(deps.now().getTime() - REPLICA_PRUNE_AFTER_MS).toISOString());
    logger.info("Rows of replicas not seen for 24 hours are pruned", { route: ROUTE, pruned });
  } catch (error) {
    logger.error("Rows of replicas not seen for 24 hours could not be pruned", error, { route: ROUTE });
  }
  let failing = false;
  const stop = deps.every(REPLICA_REPORT_INTERVAL_MS, async () => {
    try {
      await write();
      if (failing) logger.info("The replica's report is written again", { route: ROUTE });
      failing = false;
    } catch (error) {
      if (!failing)
        logger.warn(WRITE_FAILED, { route: ROUTE, error: error instanceof Error ? error.message : String(error) });
      failing = true;
    }
  });
  onShutdown("provider-replica-report", async () => stop());
}
