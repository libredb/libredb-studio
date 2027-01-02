/**
 * The newest version of the provider set, read from the server store once at start and before the provider packages
 * are, for everything the start decides from it: the installer (./boot-install.ts) and the engines in use. None of them
 * asks the store again, so no two of them answer from two readings.
 *
 * - The start waits for the store for `STORE_WAIT_MS` in all, since pods of a fresh install can start before the store
 *   accepts connections. One timer, armed before the first attempt, ends the wait, a read that never settles included.
 * - An attempt that fails is logged at warn with its number and error and repeated after a wait that doubles from 1 s up
 *   to 8 s: attempts at 0, 1, 3, 7, 15 and 23 s. None starts once the timer fired.
 * - An attempt still out when the timer fires is left alone: what it answers later is not taken, and its failure is
 *   nobody's. A store file another process keeps locked blocks this process inside its driver, so there the timer fires
 *   when the driver gives up.
 * - A version that was read and cannot be understood is `refused` at once, with its rules: the store answered, and asking
 *   again changes nothing. A store that does not answer and a version that cannot be read are two answers, since only
 *   the first ends by itself.
 */
import { enabledProvidersListed } from "@/lib/db/enabled-providers";
import { governanceEnabled } from "@/lib/governance/config";
import { logger } from "@/lib/logger";
import { getStorageProvider } from "@/lib/storage/factory";
import { getStorageProviderType } from "@/lib/storage/provider-type";
import { ProviderSetRowError, type ProviderSetStore, type ProviderSetVersion } from "@/lib/storage/types";
import type { InstallRefusalLine } from "./install-outcome";
import type { SetVersionContent } from "./set";
import { readStoredSet } from "./stored-set";

/**
 * How long the start waits for the server store. It fits the chart's startup budget, 60 s, and with the install screen
 * on 180 s at least (docs/HELM_CHART.md, "17. Provider install screen"): this wait, 30 s, plus the installer's deadline,
 * `INSTALLER_DEADLINE_MS` (120 s), is 150 s, which leaves 30 s of the budget for the rest of the server's boot.
 */
export const STORE_WAIT_MS = 30_000;
const FIRST_PAUSE_MS = 1000;
const LONGEST_PAUSE_MS = 8000;

const ROUTE = "provider-boot";

/** What the start learned of the newest version. */
export type NewestSet =
  /** The store answered and holds none. */
  | { readonly kind: "none" }
  | { readonly kind: "read"; readonly row: ProviderSetVersion; readonly content: SetVersionContent }
  /** The store answered with a row that cannot be read. `digest` is the row's, null for a row refused before it. */
  | {
      readonly kind: "refused";
      readonly version: number;
      readonly digest: string | null;
      readonly refusals: readonly InstallRefusalLine[];
    }
  /** The store did not answer in `STORE_WAIT_MS`. */
  | { readonly kind: "unreadable"; readonly attempts: number; readonly sentence: string };

/** What the wait reads and runs; the start passes `NEWEST_SET_DEPENDENCIES`, a test its stand-ins. */
export interface NewestSetDependencies {
  readonly store: () => Promise<Pick<ProviderSetStore, "readDesiredProviderSet">>;
  /** Runs `run` once after `ms` milliseconds; answers the cancel. */
  readonly after: (ms: number, run: () => void) => () => void;
}

const NEWEST_SET_DEPENDENCIES: NewestSetDependencies = {
  // Asked only with a server store: `newestSetAtBoot` leaves STORAGE_PROVIDER local out, and the install preflight
  // refuses store mode with it.
  store: async () => (await getStorageProvider()) as ProviderSetStore,
  after: (ms, run) => {
    const timer = setTimeout(run, ms);
    return () => clearTimeout(timer);
  },
};

/** A timer of `ms`: `over` settles when it fires and never once it is cancelled. */
function timer(
  deps: NewestSetDependencies,
  ms: number,
): { readonly over: Promise<"over">; readonly cancel: () => void } {
  const { promise, resolve } = Promise.withResolvers<"over">();
  return { over: promise, cancel: deps.after(ms, () => resolve("over")) };
}

/** One read of the newest version. It never rejects, so an attempt nobody waits for any longer leaves no rejection. */
async function attemptRead(
  deps: NewestSetDependencies,
): Promise<{ readonly row: ProviderSetVersion | null } | { readonly error: unknown }> {
  try {
    return { row: await (await deps.store()).readDesiredProviderSet() };
  } catch (error) {
    return { error };
  }
}

/** What `row` holds, or its refusal. */
function newestOf(row: ProviderSetVersion | null): NewestSet {
  if (row === null) return { kind: "none" };
  const read = readStoredSet(row);
  if (!Array.isArray(read)) return { kind: "read", row, content: read.set };
  const refusals = read.map(({ rule, pointer, problem }) => ({
    rule,
    sentence: `stored set version ${row.version} at ${pointer === "" ? "/" : pointer}: ${problem}`,
  }));
  return { kind: "refused", version: row.version, digest: row.digest, refusals };
}

/** The newest version of the provider set, waited for; see the module's docblock. */
export async function readNewestSet(deps: NewestSetDependencies = NEWEST_SET_DEPENDENCIES): Promise<NewestSet> {
  const bound = timer(deps, STORE_WAIT_MS);
  let lastError = "it did not answer";
  const unreadable = (attempts: number): NewestSet => ({
    kind: "unreadable",
    attempts,
    sentence: `the server store could not be read in ${STORE_WAIT_MS / 1000} s, over ${attempts} ${attempts === 1 ? "attempt" : "attempts"}: ${lastError}`,
  });
  try {
    let pauseMs = FIRST_PAUSE_MS;
    for (let attempt = 1; ; attempt += 1) {
      // oxlint-disable-next-line no-await-in-loop -- an attempt starts once the one before it failed.
      const answer = await Promise.race([attemptRead(deps), bound.over]);
      if (answer === "over") return unreadable(attempt);
      if ("row" in answer) return newestOf(answer.row);
      const { error } = answer;
      if (error instanceof ProviderSetRowError) {
        const refusals = [{ rule: "set-row", sentence: error.message }];
        return { kind: "refused", version: error.version, digest: null, refusals };
      }
      lastError = error instanceof Error ? error.message : String(error);
      logger.warn("The server store could not be read at start", { route: ROUTE, attempt, error: lastError });
      const pause = timer(deps, pauseMs);
      // oxlint-disable-next-line no-await-in-loop -- the pause between two attempts.
      const ended = await Promise.race([pause.over.then(() => "again" as const), bound.over]);
      pause.cancel();
      if (ended === "over") return unreadable(attempt);
      pauseMs = Math.min(pauseMs * 2, LONGEST_PAUSE_MS);
    }
  } finally {
    bound.cancel();
  }
}

/**
 * The newest version for the start, or null where the start does not ask the store: with the installer off when
 * something else decides the engines in use, `LIBREDB_ENABLED_PROVIDERS` or governance, and with browser storage, which
 * has no store. With the installer on it is always asked, since the installer needs the version.
 */
export async function newestSetAtBoot(isInstallerOn: true): Promise<NewestSet>;
export async function newestSetAtBoot(isInstallerOn: boolean): Promise<NewestSet | null>;
export async function newestSetAtBoot(isInstallerOn: boolean): Promise<NewestSet | null> {
  const isDecided = enabledProvidersListed() !== null || governanceEnabled() || getStorageProviderType() === "local";
  return isDecided && !isInstallerOn ? null : readNewestSet();
}
