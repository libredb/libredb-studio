/**
 * The boot install of store mode (`LIBREDB_PROVIDER_INSTALL=store`, docs/PROVIDER_HOST.md, "Installing from the admin
 * screen"): register() (src/instrumentation.ts) runs `installStoredProviderSetAtBoot` once, after the preflights and the
 * host core and before boot admission, with what the preflight checked (./install-preflight.ts).
 *
 * 1. It takes the install directory for the life of the process, so it and every set in it are reserved against
 *    connection paths, and removes the `.boot-*` scratch directories an earlier boot left when it was killed, each
 *    named at warn.
 * 2. It reads the desired set version and the version history from the server store. A store that cannot be read is
 *    `install-store-unreadable`: the bundled packages are served alone and nothing on disk is removed.
 * 3. No set version, or one whose set names no package, installs nothing and adopts no operator directory.
 * 4. A stored set the strict reader refuses (./stored-set.ts) is never installed: each rule is the failure.
 * 5. The set's directory is `<install directory>/set-<digest>`, with `-<first 16 hex digits of the grants file's
 *    sha256>` after it when a grants file is set, since the grants are written into the lock, so a changed grants file
 *    installs again. A directory that exists is adopted as it is, with no registry read: the installer renames a whole
 *    directory into place or writes nothing, and boot admission verifies every file's digest.
 * 6. Otherwise the installer runs as a child (./installer-child.ts) in a new scratch directory `.boot-<random>` of the
 *    install directory: `install --set <scratch>/set.json --out <set directory> --owned-out --report
 *    <scratch>/report.json`, with `--grants` when a grants file is set and `--previous` naming the fallback below when
 *    it exists, so the downgrade rule is judged against the set this replica served last. `--owned-out` because no one
 *    else writes the install directory (one replica's), so the staging leftover of a boot killed mid-install is removed
 *    rather than refusing every later boot. Its environment is `installerEnvironment`'s, never the server's. The report
 *    decides: `written` for the stored set's digest is success; a report's refusals, a deadline (`install-timeout`), no
 *    readable report (`install-report-missing`) or a written report of another set (`install-report-mismatch`) is the
 *    failure. The child's output is logged at info on success and at error otherwise. The scratch directory is removed.
 * 7. A failure is the explicit `install-failed` state (./install-outcome.ts), never retried at boot: the replica serves
 *    the fallback, the highest lower set version in the history whose directory this install directory holds, or the
 *    bundled packages alone when none does, and logs the failed digest, every rule and sentence and what it serves at
 *    error.
 * 8. The set served is adopted as the operator providers directory (src/lib/provider-host/providers-dir.ts), and every
 *    `set-*` and `.providers-install.*` entry other than the set served and the fallback is removed, each named at
 *    info, so at most two sets stay on disk.
 *
 * Only a defect, an error none of these names, is thrown.
 */
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import path from "node:path";
import { logger } from "@/lib/logger";
import { adoptInstalledProvidersDirectory, takeProviderInstallDirectory } from "@/lib/provider-host/providers-dir";
import { getStorageProvider } from "@/lib/storage/factory";
import type { ProviderSetStore, ProviderSetVersion, ProviderSetVersionSummary } from "@/lib/storage/types";
import {
  type InstallRefusalLine,
  logInstallFailure,
  type ProviderInstallFailure,
  recordProviderInstallOutcome,
  type ServedProviderSet,
} from "./install-outcome";
import {
  INSTALLER_DEADLINE_MS,
  type InstallerChildRequest,
  type InstallerChildRun,
  installerEnvironment,
  runInstallerChild,
} from "./installer-child";
import { readInstallReport } from "./report";
import { readStoredSet } from "./stored-set";

/** What the preflight checked in store mode: every path absolute and present. */
export interface ProviderInstallConfig {
  /** The install directory, writable by this process. */
  readonly directory: string;
  /** The operator's grants file, or null. */
  readonly grantsFile: string | null;
  /** The built installer module. */
  readonly installer: string;
  /** The server's bundled providers directory. */
  readonly bundledDirectory: string;
}

/** What the boot install reads and runs; register() passes `BOOT_INSTALL_DEPENDENCIES`, a test its stand-ins. */
export interface BootInstallDependencies {
  readonly store: () => Promise<Pick<ProviderSetStore, "readDesiredProviderSet" | "listProviderSetVersions">>;
  readonly runInstaller: (request: InstallerChildRequest) => Promise<InstallerChildRun>;
  readonly now: () => Date;
}

/** The server store (the preflight refused store mode without one), the installer child and the clock. */
export const BOOT_INSTALL_DEPENDENCIES: BootInstallDependencies = {
  // The preflight refused store mode with STORAGE_PROVIDER local, the only setting that has no server store.
  store: async () => (await getStorageProvider()) as ProviderSetStore,
  runInstaller: (request) => runInstallerChild(request),
  now: () => new Date(),
};

const ROUTE = "provider-install";
const SCRATCH_PREFIX = ".boot-";

/** What the boot decided: the set served, the failure, and the set directories kept on disk, null to remove none. */
interface Decision {
  readonly served: ServedProviderSet | null;
  readonly failure: ProviderInstallFailure | null;
  readonly keep: readonly string[] | null;
}

/** Installs the stored provider set at boot and adopts the set served; see the module's docblock. */
export async function installStoredProviderSetAtBoot(
  config: ProviderInstallConfig,
  deps: BootInstallDependencies = BOOT_INSTALL_DEPENDENCIES,
): Promise<void> {
  const bootedAt = deps.now().toISOString();
  takeProviderInstallDirectory(config.directory);
  removeEntries(
    config.directory,
    (name) => name.startsWith(SCRATCH_PREFIX),
    (entry) => {
      logger.warn("A boot install's scratch directory an earlier boot left is removed", { route: ROUTE, path: entry });
    },
  );
  const decision = await decide(config, deps);
  const outcome = { bootedAt, served: decision.served, failure: decision.failure };
  recordProviderInstallOutcome(outcome);
  if (outcome.failure !== null) logInstallFailure({ ...outcome, failure: outcome.failure });
  if (outcome.served !== null) adoptInstalledProvidersDirectory(outcome.served.directory);
  const keep = decision.keep;
  if (keep === null) return;
  removeEntries(
    config.directory,
    (name) => (name.startsWith("set-") || name.startsWith(".providers-install.")) && !keep.includes(name),
    (entry) =>
      logger.info("A provider set directory this replica no longer serves is removed", { route: ROUTE, path: entry }),
  );
}

/** Steps 2 to 7 of the module's docblock. */
async function decide(config: ProviderInstallConfig, deps: BootInstallDependencies): Promise<Decision> {
  let desired: ProviderSetVersion | null;
  let history: ProviderSetVersionSummary[];
  try {
    const store = await deps.store();
    [desired, history] = await Promise.all([store.readDesiredProviderSet(), store.listProviderSetVersions()]);
  } catch (error) {
    const sentence = `the server store could not be read: ${error instanceof Error ? error.message : String(error)}`;
    return {
      served: null,
      failure: { failedDigest: null, refusals: [{ rule: "install-store-unreadable", sentence }] },
      keep: null,
    };
  }
  if (desired === null) return { served: null, failure: null, keep: [] };
  const keyOf = setKey(config.grantsFile);
  const below = desired.version;
  const fallback =
    history
      .filter(({ version, digest }) => version < below && fs.existsSync(path.join(config.directory, keyOf(digest))))
      .map(({ version, digest }) => ({ version, digest, directory: path.join(config.directory, keyOf(digest)) }))[0] ??
    null;
  const failed = (refusals: readonly InstallRefusalLine[]): Decision => ({
    served: fallback,
    failure: { failedDigest: desired.digest, refusals },
    keep: fallback === null ? [] : [path.basename(fallback.directory)],
  });
  const read = readStoredSet(desired);
  if (Array.isArray(read)) {
    return failed(
      read.map(({ rule, pointer, problem }) => ({
        rule,
        sentence: `stored set version ${desired.version} at ${pointer === "" ? "/" : pointer}: ${problem}`,
      })),
    );
  }
  if (read.set.packages.length === 0) return { served: null, failure: null, keep: [] };
  const directory = path.join(config.directory, keyOf(read.digest));
  if (!fs.existsSync(directory)) {
    const refusals = await install(config, deps, desired, directory, fallback?.directory ?? null);
    if (refusals !== null) return failed(refusals);
  }
  const keep = [path.basename(directory), ...(fallback === null ? [] : [path.basename(fallback.directory)])];
  return { served: { version: desired.version, digest: read.digest, directory }, failure: null, keep };
}

/** The name of a set's directory: `set-<digest>`, and the grants file's digest prefix after it when one is set. */
function setKey(grantsFile: string | null): (digest: string) => string {
  const suffix =
    grantsFile === null
      ? ""
      : `-${createHash("sha256").update(fs.readFileSync(grantsFile)).digest("hex").slice(0, 16)}`;
  return (digest) => `set-${digest}${suffix}`;
}

/** Step 6: runs the installer for `desired` into `directory`; answers null when it wrote the set, else the refusals. */
async function install(
  config: ProviderInstallConfig,
  deps: BootInstallDependencies,
  desired: ProviderSetVersion,
  directory: string,
  previous: string | null,
): Promise<readonly InstallRefusalLine[] | null> {
  const scratch = fs.mkdtempSync(path.join(config.directory, SCRATCH_PREFIX));
  try {
    const setFile = path.join(scratch, "set.json");
    const reportFile = path.join(scratch, "report.json");
    const temporary = path.join(scratch, "tmp");
    fs.writeFileSync(setFile, desired.document);
    fs.mkdirSync(temporary);
    const run = await deps.runInstaller({
      installer: config.installer,
      args: [
        "--set",
        setFile,
        "--out",
        directory,
        "--owned-out",
        "--report",
        reportFile,
        ...(config.grantsFile === null ? [] : ["--grants", config.grantsFile]),
        ...(previous === null ? [] : ["--previous", previous]),
      ],
      env: installerEnvironment(config.bundledDirectory, temporary),
    });
    const refusals = judged(run, reportFile, desired.digest);
    if (refusals === null) {
      logger.info("The provider installer installed the desired provider set", {
        route: ROUTE,
        version: desired.version,
        digest: desired.digest,
        output: run.stdout,
      });
    } else {
      logger.error("The provider installer did not install the desired provider set", undefined, {
        route: ROUTE,
        version: desired.version,
        digest: desired.digest,
        ended: String(run.signal ?? run.code),
        stdout: run.stdout,
        stderr: run.stderr,
      });
    }
    return refusals;
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

/** The refusals of `run`, judged by its report, or null when it wrote the set of `digest`. */
function judged(run: InstallerChildRun, reportFile: string, digest: string): readonly InstallRefusalLine[] | null {
  if (run.timedOut) {
    return [
      {
        rule: "install-timeout",
        sentence: `the installer did not finish within ${INSTALLER_DEADLINE_MS / 1000} s and was killed with its process group`,
      },
    ];
  }
  const ended = run.signal === null ? `exit code ${run.code}` : `signal ${run.signal}`;
  if (!fs.existsSync(reportFile)) {
    return [{ rule: "install-report-missing", sentence: `the installer ended with ${ended} and left no report` }];
  }
  const report = readInstallReport(fs.readFileSync(reportFile));
  if (Array.isArray(report)) {
    return [
      {
        rule: "install-report-missing",
        sentence: `the installer ended with ${ended} and left a report Studio cannot read`,
      },
    ];
  }
  if (report.refusals.length > 0) {
    return report.refusals.map(({ rule, subject, sentence }) => ({ rule, sentence: `${subject}: ${sentence}` }));
  }
  if (report.outcome === "written" && report.setDigest === `sha256:${digest}`) return null;
  return [
    {
      rule: "install-report-mismatch",
      sentence: `the installer reported ${report.outcome} for set ${report.setDigest}, not the stored set sha256:${digest}`,
    },
  ];
}

/** Removes each entry of `directory` whose name `chosen` picks, naming each to `named` first. */
function removeEntries(directory: string, chosen: (name: string) => boolean, named: (entry: string) => void): void {
  for (const name of fs.readdirSync(directory).filter(chosen).sort()) {
    const entry = path.join(directory, name);
    named(entry);
    fs.rmSync(entry, { recursive: true, force: true });
  }
}
