/**
 * The install screen's installer children (docs/PROVIDER_HOST.md, "Installing from the admin screen"), each run through
 * the boot install's runner (./installer-child.ts): never imported, its environment the installer's own, its heap and
 * deadline the measured ones. Each runs in a new scratch directory of this replica's install directory, which only this
 * replica writes and every boot empties, removed after the run (a failed removal is raised).
 *
 * - `readCatalog`: `catalog --report <scratch>/catalog.json`, the newest catalog verified as an install verifies it.
 *   A read is kept five minutes per replica and concurrent readers share one run; a failed read is never kept: a
 *   deadline is 504 `catalog-timeout`, no readable report 502 `catalog-report-missing`, and a report of another outcome
 *   502 `catalog-<outcome>` with its refusals, Studio's installer text.
 * - `runTrial`: `install --trial --set <scratch>/set.json --out <scratch>/set --report <scratch>/report.json`, with
 *   `--grants` when the operator's grants file is set, so the trial meets the grants the boot will. One trial at a time
 *   per replica: a second while one runs is `busy`, never queued. A deadline is `timeout`, and no readable report is
 *   `no-report` with how the run ended. The caller's `signal`, the plans request's, goes to the child, which is killed
 *   when it aborts: `cancelled`; a signal already aborted runs no child.
 *
 * The cache and the trial's flag live on `globalThis` under a registered symbol, since Next.js bundles each route
 * handler apart and the catalog and plans routes share them.
 */
import * as fs from "node:fs";
import path from "node:path";
import type { ProviderInstallConfig } from "./boot-install";
import { type InstallerChildRequest, type InstallerChildRun, installerEnvironment } from "./installer-child";
import {
  type CatalogPin,
  type CatalogReport,
  type InstallReport,
  readCatalogReport,
  readInstallReport,
  type RunRefusal,
} from "./report";

/** How long a catalog read is kept, in milliseconds. */
export const CATALOG_CACHE_MS = 5 * 60 * 1000;

/** What the runs read and run; the routes pass the server's, a test its stand-ins. */
export interface ScreenRunDependencies {
  readonly runInstaller: (request: InstallerChildRequest) => Promise<InstallerChildRun>;
  readonly now: () => Date;
  /** This replica's id, the name of its own directory under the install directory. */
  readonly replica: () => string;
}

/** A verified catalog read, or why there is none. */
export type CatalogRead =
  | { readonly ok: true; readonly report: CatalogReport & { readonly catalog: CatalogPin }; readonly readAt: string }
  | {
      readonly ok: false;
      readonly status: 502 | 504;
      readonly reason: string;
      readonly refusals: readonly RunRefusal[];
    };

/** A trial's result. */
export type TrialRun =
  | { readonly kind: "report"; readonly report: InstallReport }
  | { readonly kind: "busy" }
  | { readonly kind: "timeout" }
  | { readonly kind: "cancelled" }
  | { readonly kind: "no-report"; readonly ended: string; readonly stderr: string };

interface RunsState {
  kept?: { readonly read: CatalogRead & { readonly ok: true }; readonly at: number };
  pending?: Promise<CatalogRead>;
  trialRunning: boolean;
}

const STATE_KEY = Symbol.for("libredb-studio.provider-install-screen-runs");

type StateHolder = { [STATE_KEY]?: RunsState };

function state(): RunsState {
  const holder = globalThis as StateHolder;
  holder[STATE_KEY] ??= { trialRunning: false };
  return holder[STATE_KEY];
}

/** Test seam: forgets the kept catalog and the trial's flag. */
export function forgetScreenRuns(): void {
  delete (globalThis as StateHolder)[STATE_KEY];
}

// Every path below is under the operator's install directory, never a file of the build's project, so each `path.join`
// carries `turbopackIgnore`, as the boot install's do (./boot-install.ts): unmarked, Turbopack's file tracing copies the
// project files its pattern matches into .next/standalone.

/** Runs `run` in a new scratch directory `<prefix><random>` of this replica's directory, removed afterwards. */
async function inScratch<T>(
  config: ProviderInstallConfig,
  deps: ScreenRunDependencies,
  prefix: string,
  run: (scratch: string) => Promise<T>,
): Promise<T> {
  const scratch = fs.mkdtempSync(path.join(/* turbopackIgnore: true */ config.directory, deps.replica(), prefix));
  try {
    fs.mkdirSync(path.join(/* turbopackIgnore: true */ scratch, "tmp"));
    return await run(scratch);
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

/** The report at `file` read by `read`, or null when there is none or the reader refuses it. */
function reportAt<T>(file: string, read: (bytes: Uint8Array) => T | unknown[]): T | null {
  if (!fs.existsSync(file)) return null;
  const report = read(fs.readFileSync(file));
  return Array.isArray(report) ? null : (report as T);
}

/** How `run` ended, for a sentence. */
function ended(run: InstallerChildRun): string {
  return run.signal === null ? `exit code ${run.code}` : `signal ${run.signal}`;
}

async function runCatalog(config: ProviderInstallConfig, deps: ScreenRunDependencies): Promise<CatalogRead> {
  return inScratch(config, deps, ".catalog-", async (scratch) => {
    const file = path.join(/* turbopackIgnore: true */ scratch, "catalog.json");
    const run = await deps.runInstaller({
      installer: config.installer,
      command: "catalog",
      args: ["--report", file],
      env: installerEnvironment(config.bundledDirectory, path.join(/* turbopackIgnore: true */ scratch, "tmp")),
    });
    if (run.timedOut) return { ok: false, status: 504, reason: "catalog-timeout", refusals: [] };
    const report = reportAt(file, readCatalogReport);
    if (report === null) return { ok: false, status: 502, reason: "catalog-report-missing", refusals: [] };
    if (report.outcome !== "read") {
      return { ok: false, status: 502, reason: `catalog-${report.outcome}`, refusals: report.refusals };
    }
    // The reader holds a read report to a catalog.
    const read = report as CatalogReport & { readonly catalog: CatalogPin };
    return { ok: true, report: read, readAt: deps.now().toISOString() };
  });
}

/** The newest verified catalog, kept five minutes; see the module's docblock. */
export async function readCatalog(config: ProviderInstallConfig, deps: ScreenRunDependencies): Promise<CatalogRead> {
  const runs = state();
  const now = deps.now().getTime();
  if (runs.kept !== undefined && now - runs.kept.at < CATALOG_CACHE_MS) return runs.kept.read;
  if (runs.pending === undefined) {
    runs.pending = runCatalog(config, deps).finally(() => {
      runs.pending = undefined;
    });
  }
  const read = await runs.pending;
  if (read.ok) runs.kept = { read, at: now };
  return read;
}

/** Tries `document` in a trial; see the module's docblock. */
export async function runTrial(
  config: ProviderInstallConfig,
  document: string,
  deps: ScreenRunDependencies,
  signal?: AbortSignal,
): Promise<TrialRun> {
  const runs = state();
  if (runs.trialRunning) return { kind: "busy" };
  if (signal?.aborted === true) return { kind: "cancelled" };
  runs.trialRunning = true;
  try {
    return await inScratch(config, deps, ".plan-", async (scratch) => {
      const setFile = path.join(/* turbopackIgnore: true */ scratch, "set.json");
      const file = path.join(/* turbopackIgnore: true */ scratch, "report.json");
      fs.writeFileSync(setFile, document);
      const run = await deps.runInstaller({
        installer: config.installer,
        command: "install",
        args: [
          "--trial",
          "--set",
          setFile,
          "--out",
          path.join(/* turbopackIgnore: true */ scratch, "set"),
          "--report",
          file,
          ...(config.grantsFile === null ? [] : ["--grants", config.grantsFile]),
        ],
        env: installerEnvironment(config.bundledDirectory, path.join(/* turbopackIgnore: true */ scratch, "tmp")),
        ...(signal === undefined ? {} : { signal }),
      });
      if (run.timedOut) return { kind: "timeout" };
      if (run.cancelled) return { kind: "cancelled" };
      const report = reportAt(file, readInstallReport);
      return report === null
        ? { kind: "no-report", ended: ended(run), stderr: run.stderr }
        : { kind: "report", report };
    });
  } finally {
    runs.trialRunning = false;
  }
}
