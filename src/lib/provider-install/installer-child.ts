/**
 * The installer child of the boot install (./boot-install.ts): Studio's built installer module
 * (`LIBREDB_PROVIDER_INSTALLER`, scripts/build-install-module.mjs) run as a program, never imported, so the server
 * process holds no installer, Sigstore or tarball code, and the child admission the installer runs, which runs package
 * code, is a grandchild of the server.
 *
 * - The command is `<runtime> --max-old-space-size=256 <module> <command> <arguments>`, the command `install` (the boot
 *   install and the admin screen's trial) or `catalog` (the admin screen's catalog read), the runtime the server's own
 *   (`process.execPath`).
 * - The environment is the one the caller names, built by `installerEnvironment`: `PATH`, the proxy and CA variables that
 *   are set, the server's bundled providers directory and a `TMPDIR`; never the server's own, so `JWT_SECRET`, the
 *   storage key and database URLs stay out of a process that runs package code.
 * - The last `INSTALLER_OUTPUT_CAP` characters of each of stdout and stderr are kept.
 * - A run still going at its deadline is killed with SIGKILL, with its process group on POSIX (it is started as the
 *   leader of a group of its own), so the child admission dies with it; on Windows the child alone. A group already
 *   gone (`ESRCH`) is no error: an installer that ended while a descendant it put in a group of its own still holds its
 *   output. Any other refusal of the kill is raised. A run the deadline ended is answered once the installer exits,
 *   never waiting on output a descendant may hold open; any other run once its output streams close.
 * - A run whose request names a `signal` is killed the same way when it aborts, and answered as cancelled: the plans
 *   route passes the HTTP request's signal, which the server aborts when the client stops waiting (measured on the
 *   standalone server, docs/API_DOCS.md). An abort once the run is answered signals nothing.
 * - The server's shutdown kills a run still going the same way, through a shutdown hook (src/lib/shutdown.ts) of the
 *   run's own, named by a random UUID so runs at once each keep theirs, even from copies of this module that two route
 *   bundles hold, removed once the run is answered, so a process group id the system
 *   reused is never killed.
 * - A runtime that cannot be started is raised.
 *
 * The limits are measured (docs/PROVIDER_HOST.md, "Installing from the admin screen"): over the 38 installable packages of
 * catalog 1.1.0 the installer's heap peaked at 76 MiB used and 105 MiB committed and a run took at most 33.0 s, so the
 * heap is bounded at 256 MiB and the deadline is 120 s, each more than twice the peak.
 */
import { type ChildProcess, type ChildProcessByStdio, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { Readable } from "node:stream";
import { onShutdown } from "@/lib/shutdown";

/** The installer process's V8 old-space bound, in MiB. */
export const INSTALLER_HEAP_MIB = 256;

/** How long one installer run may take, in milliseconds. */
export const INSTALLER_DEADLINE_MS = 120_000;

/** How many characters of the end of each output stream a run keeps. */
export const INSTALLER_OUTPUT_CAP = 256 * 1024;

/**
 * The server's variables the installer is handed when they are set: the search path, the registry's CA and proxy, the
 * proxy variables in both spellings that are in use.
 */
const PASSED_VARIABLES = [
  "PATH",
  "NODE_EXTRA_CA_CERTS",
  "HTTPS_PROXY",
  "HTTP_PROXY",
  "NO_PROXY",
  "https_proxy",
  "http_proxy",
  "no_proxy",
  "NODE_USE_ENV_PROXY",
];

/** The prefix of the name of each run's shutdown hook, which kills the run while it is still going. */
const SHUTDOWN_HOOK = "provider-installer-child";

/**
 * The installer's environment: each of `PASSED_VARIABLES` that `source` holds under that exact name,
 * `LIBREDB_BUNDLED_PROVIDERS_DIR` as `bundledDirectory`, the server's own, so a set is checked against the packages this
 * server admits, and `TMPDIR` as `temporaryDirectory`.
 *
 * The source's own keys are walked rather than each name looked up: on Windows `process.env` answers a lookup in any
 * letter case, so a lookup of `https_proxy` would hand the child `HTTPS_PROXY`'s value under a second name. A Windows
 * environment holds each name once, in one letter case, and spells its search path `Path`, so on `win32` the search
 * path passes under the spelling the source holds, whatever its letter case; every other name, and the search path on
 * every other platform, passes only under its exact name.
 */
export function installerEnvironment(
  bundledDirectory: string,
  temporaryDirectory: string,
  source: Readonly<Record<string, string | undefined>> = process.env,
  platform: NodeJS.Platform = process.platform,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(source)) {
    const searchPath = platform === "win32" && name.toUpperCase() === "PATH";
    if (value !== undefined && (searchPath || PASSED_VARIABLES.includes(name))) env[name] = value;
  }
  env.LIBREDB_BUNDLED_PROVIDERS_DIR = bundledDirectory;
  env.TMPDIR = temporaryDirectory;
  return env;
}

/**
 * One run to make: the installer module, its command, the arguments after it, the whole environment, and the signal that
 * cancels it, if any.
 */
export interface InstallerChildRequest {
  readonly installer: string;
  readonly command: "install" | "catalog";
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly signal?: AbortSignal;
}

/**
 * How a run ended: its exit code or signal, whether the deadline ended it, whether its request's signal cancelled it,
 * and the tail of each stream.
 */
export interface InstallerChildRun {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly timedOut: boolean;
  readonly cancelled: boolean;
  readonly stdout: string;
  readonly stderr: string;
}

/** How `killInstaller` signals a process group: `process.kill`'s shape. */
type KillProcess = (pid: number, signal: NodeJS.Signals) => void;

/**
 * Runs one installer child; see the module's docblock. `options` is the test seam for the deadline, the runtime, the
 * platform (which decides whether the child leads a process group of its own and how it is killed) and the process kill.
 */
export function runInstallerChild(
  request: InstallerChildRequest,
  options: {
    readonly deadlineMs?: number;
    readonly runtime?: string;
    readonly platform?: NodeJS.Platform;
    readonly killProcess?: KillProcess;
  } = {},
): Promise<InstallerChildRun> {
  const {
    deadlineMs = INSTALLER_DEADLINE_MS,
    runtime = process.execPath,
    platform = process.platform,
    killProcess = (pid, signal) => process.kill(pid, signal),
  } = options;
  return new Promise((resolve, reject) => {
    // Next.js declares NODE_ENV a required member of ProcessEnv, and the child's environment holds only the allowlist
    // above, so the type is asserted rather than a NODE_ENV the installer does not read being added.
    const env = { ...request.env } as NodeJS.ProcessEnv;
    // `turbopackIgnore` keeps Turbopack's file tracing off this spawn, whose installer path is an absolute path the
    // launcher names and never a file of the build's project; storageLocation (src/lib/data-dir.ts) says why. Turbopack
    // reads the comment before the call's first argument.
    const child: ChildProcessByStdio<null, Readable, Readable> = spawn(
      /* turbopackIgnore: true */ runtime,
      [`--max-old-space-size=${INSTALLER_HEAP_MIB}`, request.installer, request.command, ...request.args],
      { env, stdio: ["ignore", "pipe", "pipe"], detached: platform !== "win32" },
    );
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let cancelled = false;
    let killed = false;
    let exited: { code: number | null; signal: NodeJS.Signals | null } | null = null;
    let answered = false;
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      stdout = (stdout + chunk).slice(-INSTALLER_OUTPUT_CAP);
    });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      stderr = (stderr + chunk).slice(-INSTALLER_OUTPUT_CAP);
    });
    const answer = (code: number | null, signal: NodeJS.Signals | null) => {
      if (answered) return;
      answered = true;
      clearTimeout(timer);
      removeHook();
      request.signal?.removeEventListener("abort", cancel);
      child.stdout.destroy();
      child.stderr.destroy();
      resolve({ code, signal, timedOut, cancelled, stdout, stderr });
    };
    const kill = () => {
      killed = true;
      killInstaller(child, platform, killProcess);
      if (exited !== null) answer(exited.code, exited.signal);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, deadlineMs);
    const cancel = () => {
      cancelled = true;
      kill();
    };
    request.signal?.addEventListener("abort", cancel);
    // Named by a UUID, never a module counter: Next.js bundles each route handler apart, so two copies of this module
    // would number their runs alike and the second hook would replace the first in the shared registry. Removed once
    // the run is answered, so it runs only for a run still going.
    const removeHook = onShutdown(`${SHUTDOWN_HOOK}-${randomUUID()}`, async () => {
      kill();
    });
    child.on("error", (error) => {
      answered = true;
      clearTimeout(timer);
      removeHook();
      request.signal?.removeEventListener("abort", cancel);
      reject(error);
    });
    child.on("exit", (code, signal) => {
      exited = { code, signal };
      if (killed) answer(code, signal);
    });
    child.on("close", (code, signal) => {
      answer(code, signal);
    });
  });
}

/**
 * Kills an installer child with SIGKILL, per platform. On POSIX the child leads a process group of its own, which is
 * killed whole so the child admission dies with it; a group already gone (`ESRCH`) is no error, and any other refusal
 * is raised. On Windows the child leads no group and the child alone is killed.
 */
export function killInstaller(
  child: Pick<ChildProcess, "pid" | "kill">,
  platform: NodeJS.Platform,
  killProcess: KillProcess,
): void {
  if (platform === "win32") {
    child.kill("SIGKILL");
    return;
  }
  try {
    killProcess(-(child.pid as number), "SIGKILL");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
  }
}
