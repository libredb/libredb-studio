/**
 * The boot install of store mode (`LIBREDB_PROVIDER_INSTALL=store`, docs/PROVIDER_HOST.md, "Installing from the admin
 * screen"): register() (src/instrumentation.ts) runs `installStoredProviderSetAtBoot` once, after the preflights and the
 * host core and before boot admission, with what the preflight checked (./install-preflight.ts) and what the start read
 * of the server store (./newest-set.ts). It asks the store nothing itself.
 *
 * No directory this boot's installer did not write is trusted: package code runs as the server's user in the
 * installer's child admission and could have rewritten any set an earlier boot left. So every boot installs afresh.
 *
 * 0. It records the config the preflight checked (./install-outcome.ts), which the admin routes read.
 * 1. It takes the install directory for the life of the process, so it and everything in it are reserved against
 *    connection paths. This replica's own directory is `<install directory>/<replica id>`, the host name, so replicas
 *    sharing a volume never touch each other's; a replica id that is not one path segment is raised. Every entry an
 *    earlier boot left in it is removed, each named at info.
 * 2. A store that did not answer within the start's wait is `install-store-unreadable`, naming the bound, the attempts
 *    and the last error.
 * 3. No set version, or one that names no package, installs nothing and adopts no operator directory.
 * 4. A version that was read and refused (./stored-set.ts) is never installed: each rule is the failure.
 * 5. Otherwise the installer runs as a child (./installer-child.ts) in a new scratch directory `.boot-<random>` of
 *    this replica's directory. It is handed the stored document byte for byte, or of a version that holds a choice
 *    the set of its packages alone, since the installer knows no choice: `install --set <scratch>/set.json --out
 *    <replica directory>/set-<digest> --owned-out --report <scratch>/report.json`, with `--grants` when a grants
 *    file is set. `--owned-out` because no one else writes this replica's directory. Its environment is
 *    `installerEnvironment`'s, never the server's. The report decides: `written` for the digest of the set handed
 *    over is success; a report's refusals, a deadline (`install-timeout`), no readable report
 *    (`install-report-missing`) or a written report of another set (`install-report-mismatch`) is the failure. The
 *    child's output is logged at info on success and at error otherwise. Each package of the set the report states
 *    as `bundled`, which Studio ships and serves from its own directory, is logged at warn with the version the set
 *    pins and the one Studio ships; the stored set keeps it, since an older Studio of a rolling upgrade needs it.
 *    The scratch directory is removed.
 * 6. A failure is the explicit `install-failed` state (./install-outcome.ts), never retried at boot: the replica serves
 *    the bundled packages alone and logs the failed digest and every rule and sentence at error.
 * 7. The set installed is adopted as the operator providers directory (src/lib/provider-host/providers-dir.ts).
 *
 * Only a defect, an error none of these names, is thrown.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import path from "node:path";
import { logger } from "@/lib/logger";
import { adoptInstalledProvidersDirectory, takeProviderInstallDirectory } from "@/lib/provider-host/providers-dir";
import type { ProviderSetVersion } from "@/lib/storage/types";
import {
  type InstallRefusalLine,
  logInstallFailure,
  type ProviderInstallOutcome,
  recordProviderInstallConfig,
  recordProviderInstallOutcome,
} from "./install-outcome";
import {
  INSTALLER_DEADLINE_MS,
  type InstallerChildRequest,
  type InstallerChildRun,
  installerEnvironment,
  runInstallerChild,
} from "./installer-child";
import { type InstallReportPackage, readInstallReport } from "./report";
import { installDocument } from "./set";
import type { NewestSet } from "./stored-set";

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
  readonly runInstaller: (request: InstallerChildRequest) => Promise<InstallerChildRun>;
  readonly now: () => Date;
  /** This replica's id, the name of its own directory under the install directory. */
  readonly replica: () => string;
}

/** The installer child, the clock and the host name. */
export const BOOT_INSTALL_DEPENDENCIES: BootInstallDependencies = {
  runInstaller: (request) => runInstallerChild(request),
  now: () => new Date(),
  // The id the replica's row in the store has too (./replica-report.ts).
  replica: () => os.hostname(),
};

const ROUTE = "provider-install";
const SCRATCH_PREFIX = ".boot-";

// Every path below is under the operator's install directory, never a file of the build's project, so each `path.join`
// carries `turbopackIgnore`: unmarked, Turbopack's file tracing copies the project files its pattern matches (the
// `set-<digest>` join matched the charts' provider-set-configmap.yaml) into .next/standalone; storageLocation
// (src/lib/data-dir.ts) says why that is refused.

/** Installs the stored provider set at boot and adopts it; see the module's docblock. */
export async function installStoredProviderSetAtBoot(
  config: ProviderInstallConfig,
  newest: NewestSet,
  deps: BootInstallDependencies = BOOT_INSTALL_DEPENDENCIES,
): Promise<void> {
  const bootedAt = deps.now().toISOString();
  recordProviderInstallConfig(config);
  takeProviderInstallDirectory(config.directory);
  const directory = replicaDirectory(config.directory, deps.replica());
  fs.mkdirSync(directory, { recursive: true });
  for (const name of fs.readdirSync(directory).sort()) {
    const entry = path.join(/* turbopackIgnore: true */ directory, name);
    logger.info("An entry an earlier boot left in this replica's install directory is removed", {
      route: ROUTE,
      path: entry,
    });
    fs.rmSync(entry, { recursive: true, force: true });
  }
  const outcome = await decide(config, newest, directory, deps, bootedAt);
  recordProviderInstallOutcome(outcome);
  if (outcome.failure !== null) logInstallFailure(outcome.failure);
  if (outcome.served !== null) adoptInstalledProvidersDirectory(outcome.served.directory);
}

/** This replica's directory under `installDirectory`; a replica id that is not one path segment is raised. */
function replicaDirectory(installDirectory: string, replica: string): string {
  if (replica === "" || replica === "." || replica === ".." || /[/\\\0]/.test(replica)) {
    throw new Error(
      `The replica id ${JSON.stringify(replica)} is not one path segment, so it cannot name this replica's install directory`,
    );
  }
  return path.join(/* turbopackIgnore: true */ installDirectory, replica);
}

/** Steps 2 to 6 of the module's docblock for what the start read, into this replica's `directory`. */
async function decide(
  config: ProviderInstallConfig,
  newest: NewestSet,
  directory: string,
  deps: BootInstallDependencies,
  bootedAt: string,
): Promise<ProviderInstallOutcome> {
  if (newest.kind === "unreadable") {
    const refusals = [{ rule: "install-store-unreadable", sentence: newest.sentence }];
    return { bootedAt, served: null, applied: null, failure: { failedDigest: null, refusals } };
  }
  if (newest.kind === "refused") {
    const { digest: failedDigest, refusals } = newest;
    return { bootedAt, served: null, applied: null, failure: { failedDigest, refusals } };
  }
  if (newest.kind === "none") return { bootedAt, served: null, applied: null, failure: null };
  const { row, content } = newest;
  const applied = { version: row.version, digest: row.digest };
  const { catalog, packages, choice } = content;
  if (catalog === null || packages.length === 0) {
    return { bootedAt, served: null, applied: choice === null ? null : applied, failure: null };
  }
  // The installer reads the first form alone, and a set of that form is handed over as the store holds it.
  const handed: HandedSet = choice === null ? row : installDocument({ ...content, catalog });
  const out = path.join(/* turbopackIgnore: true */ directory, `set-${handed.digest}`);
  const refusals = await install(config, directory, deps, row, handed, out);
  if (refusals !== null) {
    return { bootedAt, served: null, applied: null, failure: { failedDigest: row.digest, refusals } };
  }
  return { bootedAt, served: { ...applied, directory: out }, applied, failure: null };
}

/** The set the child is handed: its document, and the digest its report must state. */
type HandedSet = Pick<ProviderSetVersion, "document" | "digest">;

/**
 * Step 5: runs the installer for `handed`, the set of the `desired` version, into `out`; answers null when it wrote the
 * set, else the refusals.
 */
async function install(
  config: ProviderInstallConfig,
  directory: string,
  deps: BootInstallDependencies,
  desired: ProviderSetVersion,
  handed: HandedSet,
  out: string,
): Promise<readonly InstallRefusalLine[] | null> {
  const scratch = fs.mkdtempSync(path.join(/* turbopackIgnore: true */ directory, SCRATCH_PREFIX));
  try {
    const setFile = path.join(/* turbopackIgnore: true */ scratch, "set.json");
    const reportFile = path.join(/* turbopackIgnore: true */ scratch, "report.json");
    const temporary = path.join(/* turbopackIgnore: true */ scratch, "tmp");
    fs.writeFileSync(setFile, handed.document);
    fs.mkdirSync(temporary);
    const run = await deps.runInstaller({
      installer: config.installer,
      command: "install",
      args: [
        "--set",
        setFile,
        "--out",
        out,
        "--owned-out",
        "--report",
        reportFile,
        ...(config.grantsFile === null ? [] : ["--grants", config.grantsFile]),
      ],
      env: installerEnvironment(config.bundledDirectory, temporary),
    });
    const { refusals, bundled } = judged(run, reportFile, handed.digest);
    for (const pkg of bundled) {
      logger.warn(
        "Studio ships a package of the desired provider set, so Studio's own package is served and the set's is not installed",
        { route: ROUTE, package: pkg.name, setVersion: pkg.version, bundledVersion: pkg.bundledVersion },
      );
    }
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

/** What `judged` finds of a run. */
interface JudgedRun {
  /** Why the run did not write the set, or null when it did. */
  readonly refusals: readonly InstallRefusalLine[] | null;
  /** The packages of the set its report states as ones Studio ships. */
  readonly bundled: readonly InstallReportPackage[];
}

/** `run` judged by its report: whether it wrote the set of `digest`, and the packages of the set Studio ships. */
function judged(run: InstallerChildRun, reportFile: string, digest: string): JudgedRun {
  const unreported = (rule: string, sentence: string): JudgedRun => ({ refusals: [{ rule, sentence }], bundled: [] });
  if (run.timedOut) {
    return unreported(
      "install-timeout",
      `the installer did not finish within ${INSTALLER_DEADLINE_MS / 1000} s and was killed with its process group`,
    );
  }
  const ended = run.signal === null ? `exit code ${run.code}` : `signal ${run.signal}`;
  if (!fs.existsSync(reportFile)) {
    return unreported("install-report-missing", `the installer ended with ${ended} and left no report`);
  }
  const report = readInstallReport(fs.readFileSync(reportFile));
  if (Array.isArray(report)) {
    return unreported(
      "install-report-missing",
      `the installer ended with ${ended} and left a report Studio cannot read`,
    );
  }
  const bundled = report.packages.filter(({ outcome }) => outcome === "bundled");
  if (report.refusals.length > 0) {
    const refusals = report.refusals.map(({ rule, subject, sentence }) => ({
      rule,
      sentence: `${subject}: ${sentence}`,
    }));
    return { refusals, bundled };
  }
  if (report.outcome === "written" && report.setDigest === `sha256:${digest}`) return { refusals: null, bundled };
  const sentence = `the installer reported ${report.outcome} for set ${report.setDigest}, not the stored set sha256:${digest}`;
  return { refusals: [{ rule: "install-report-mismatch", sentence }], bundled };
}
