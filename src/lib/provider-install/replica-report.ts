/**
 * The replica's report: register() (src/instrumentation.ts) runs `startProviderReplicaReports` once, after boot
 * admission, where the start asked the server store, so the row says what this process serves once admission had its say.
 *
 * - One row per replica in the server store's `provider_replicas` (docs/STORAGE.md), keyed by the host name: on
 *   a cluster the pod name, so a container restart keeps its row and a new pod is a new row; in a container the
 *   container id unless the runtime names its host. Two hosts that share a name write one row.
 * - The row (`replicaRow`): the set version and digest this process follows, what the installer applied
 *   (./install-outcome.ts) or without an installer the saved choice of engines (src/lib/provider-host/engine-choice.ts),
 *   both null for neither; `state` `serving`, or `install-failed` with `detail` the JSON `{ failedDigest,
 *   refusals: [{ rule, sentence }], serving: "bundled" }` for a failed install, and for a store that did not answer and
 *   a version that cannot be read; when this process booted; when it was last seen.
 * - Behind the start, which waits for none of it, the row is written and then the rows not seen for 24 hours are pruned;
 *   a store that fails either is logged at error. After a store that did not answer neither is done, since a locked
 *   store file would hold the process still once more, and the timer writes the row.
 * - Every 60 s the row is written again with a new `seenAt`, read afresh from the outcome and the choice, on a timer that
 *   does not hold the process open; a failing write is logged at warn once per run of failures, and at info when it is
 *   written again. No two writes of this process are out at once: a tick that finds one still out is skipped.
 * - At shutdown the hook stops the timer, waits for what is still being written, and writes the row once more with
 *   `state` `stopped`, no detail and `seenAt` the shutdown, keeping the set version and digest it ran, so the rollout
 *   view still lists it and no longer counts it as running. A store that refuses that write is logged at error and the
 *   shutdown goes on. A replica killed without its hooks keeps its last row, which counts as running until it is ten
 *   minutes unseen.
 */
import * as os from "node:os";
import { logger } from "@/lib/logger";
import { type EngineChoice, engineChoice } from "@/lib/provider-host/engine-choice";
import { onShutdown } from "@/lib/shutdown";
import { getStorageProvider } from "@/lib/storage/factory";
import type { ProviderSetStore, StoredReplica } from "@/lib/storage/types";
import { isJsonObject } from "./document-forms";
import { type ProviderInstallFailure, type ProviderInstallOutcome, providerInstallOutcome } from "./install-outcome";

/** How often the row is written again, in milliseconds. */
export const REPLICA_REPORT_INTERVAL_MS = 60_000;

/** How long a row may go unseen before a boot prunes it, in milliseconds. */
export const REPLICA_PRUNE_AFTER_MS = 24 * 60 * 60 * 1000;

const ROUTE = "provider-replica";
const WRITE_FAILED =
  "The replica's report could not be written to the server store; the next report, in 60 s, tries again";
const STOPPED_WRITE_FAILED =
  "The replica's stopped row could not be written to the server store; the rollout view counts this replica until it is ten minutes unseen";

/** What the reports read and run; register() passes `REPLICA_REPORT_DEPENDENCIES`, a test its stand-ins. */
export interface ReplicaReportDependencies {
  readonly store: () => Promise<Pick<ProviderSetStore, "reportReplica" | "pruneReplicas">>;
  readonly hostname: () => string;
  readonly now: () => Date;
  /** Runs `tick` every `ms` milliseconds without holding the process open; answers the stop. */
  readonly every: (ms: number, tick: () => Promise<void>) => () => void;
}

/** The server store (the start reports only where it asked one), the host name, the clock and an unref'd interval. */
export const REPLICA_REPORT_DEPENDENCIES: ReplicaReportDependencies = {
  // With STORAGE_PROVIDER local, the only setting that has no server store, the start asks none and reports nothing.
  store: async () => (await getStorageProvider()) as ProviderSetStore,
  hostname: () => os.hostname(),
  now: () => new Date(),
  every: (ms, tick) => {
    const interval = setInterval(() => void tick(), ms);
    interval.unref();
    return () => clearInterval(interval);
  },
};

/** The rule of a server store that did not answer the start, as the boot install states it too. */
const STORE_UNREADABLE = "install-store-unreadable";

/** What a row is read from. */
export interface ReplicaFacts {
  /** What the boot install decided, null where no installer runs. */
  readonly outcome: ProviderInstallOutcome | null;
  /** What decided the engines in use, null before a boot did. */
  readonly choice: EngineChoice | null;
  /** When this process booted, where no boot install says so. */
  readonly bootedAt: string;
}

/** Why this process follows no version of the set although it should, or null: the installer's word, else the choice's. */
function failureOf({ outcome, choice }: ReplicaFacts): ProviderInstallFailure | null {
  if (outcome !== null) return outcome.failure;
  if (choice?.source === "store-unreadable") {
    return { failedDigest: null, refusals: [{ rule: STORE_UNREADABLE, sentence: choice.sentence }] };
  }
  if (choice?.source === "choice-unreadable") return { failedDigest: choice.digest, refusals: choice.refusals };
  return null;
}

/** The row of `facts` for the replica `replica`, seen at `seenAt`. */
export function replicaRow(facts: ReplicaFacts, replica: string, seenAt: string): StoredReplica {
  const { outcome, choice } = facts;
  const failure = failureOf(facts);
  const followed = outcome === null ? (choice?.source === "stored" ? choice : null) : outcome.applied;
  return {
    replica,
    runningVersion: followed?.version ?? null,
    runningDigest: followed?.digest ?? null,
    state: failure === null ? "serving" : "install-failed",
    detail:
      failure === null
        ? null
        : JSON.stringify({
            failedDigest: failure.failedDigest,
            refusals: failure.refusals,
            serving: "bundled",
          }),
    bootedAt: outcome?.bootedAt ?? facts.bootedAt,
    seenAt,
  };
}

/** Whether `value` is one refusal line of a row's detail: exactly a rule and a sentence, each text. */
function isRefusalLine(value: unknown): boolean {
  return (
    isJsonObject(value) &&
    Object.keys(value).sort().join() === "rule,sentence" &&
    typeof value.rule === "string" &&
    typeof value.sentence === "string"
  );
}

/**
 * The failed install a row states, read back in the form `replicaRow` writes it: null for a `serving` or `stopped` row,
 * which holds no detail, and for an `install-failed` row its failed digest and refusals. A row whose state and detail disagree, or
 * whose detail is not that form, is raised naming the replica: the rollout view never shows such a row as served.
 */
export function replicaFailure(
  row: Pick<StoredReplica, "replica" | "state" | "detail">,
): ProviderInstallFailure | null {
  if ((row.state === "serving" || row.state === "stopped") && row.detail === null) return null;
  let detail: unknown = null;
  if (row.state === "install-failed" && row.detail !== null) {
    try {
      detail = JSON.parse(row.detail);
    } catch {
      detail = null;
    }
  }
  if (
    !isJsonObject(detail) ||
    Object.keys(detail).sort().join() !== "failedDigest,refusals,serving" ||
    detail.serving !== "bundled" ||
    !(detail.failedDigest === null || typeof detail.failedDigest === "string") ||
    !Array.isArray(detail.refusals) ||
    !detail.refusals.every(isRefusalLine)
  ) {
    throw new Error(
      `The row of replica ${row.replica} in the server store states no failed install in the form Studio writes`,
    );
  }
  return { failedDigest: detail.failedDigest, refusals: detail.refusals as ProviderInstallFailure["refusals"] };
}

/** Starts the timer and the first write behind the start, and answers at once; see the module's docblock. */
export function startProviderReplicaReports(deps: ReplicaReportDependencies = REPLICA_REPORT_DEPENDENCIES): void {
  const replica = deps.hostname();
  const bootedAt = deps.now().toISOString();
  const facts = (): ReplicaFacts => ({ outcome: providerInstallOutcome(), choice: engineChoice(), bootedAt });
  const row = () => replicaRow(facts(), replica, deps.now().toISOString());
  const write = async () => {
    const store = await deps.store();
    await store.reportReplica(row());
  };
  const first = async () => {
    try {
      await write();
    } catch (error) {
      logger.error(WRITE_FAILED, error, { route: ROUTE });
    }
    try {
      const store = await deps.store();
      const pruned = await store.pruneReplicas(new Date(deps.now().getTime() - REPLICA_PRUNE_AFTER_MS).toISOString());
      if (pruned > 0) logger.info("Rows of replicas not seen for 24 hours are pruned", { route: ROUTE, pruned });
    } catch (error) {
      logger.error("Rows of replicas not seen for 24 hours could not be pruned", error, { route: ROUTE });
    }
  };
  let failing = false;
  const again = async () => {
    try {
      await write();
      if (failing) logger.info("The replica's report is written again", { route: ROUTE });
      failing = false;
    } catch (error) {
      if (!failing)
        logger.warn(WRITE_FAILED, { route: ROUTE, error: error instanceof Error ? error.message : String(error) });
      failing = true;
    }
  };
  // What is being written, null while nothing is. Both writers catch their own failures, so waiting for it never throws.
  let out: Promise<void> | null = null;
  const start = async (writer: () => Promise<void>) => {
    out = writer();
    await out;
    out = null;
  };
  const isStoreSilent = failureOf(facts())?.refusals.some(({ rule }) => rule === STORE_UNREADABLE) ?? false;
  if (!isStoreSilent) void start(first);
  const stop = deps.every(REPLICA_REPORT_INTERVAL_MS, async () => {
    if (out === null) await start(again);
  });
  onShutdown("provider-replica-report", async () => {
    stop();
    await out;
    try {
      const store = await deps.store();
      await store.reportReplica({ ...row(), state: "stopped", detail: null });
    } catch (error) {
      logger.error(STOPPED_WRITE_FAILED, error, { route: ROUTE });
    }
  });
}
