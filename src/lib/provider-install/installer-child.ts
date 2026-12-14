/**
 * The installer child of the boot install (./boot-install.ts): Studio's built installer module
 * (`LIBREDB_PROVIDER_INSTALLER`, scripts/build-install-module.mjs) run as a program, never imported, so the server
 * process holds no installer, Sigstore or tarball code, and the child admission the installer runs, which runs package
 * code, is a grandchild of the server.
 *
 * - The command is `<runtime> --max-old-space-size=256 <module> install <arguments>`, the runtime the server's own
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
 * - The server's shutdown kills a run still going the same way, through a shutdown hook (src/lib/shutdown.ts) that
 *   signals nothing once the run was answered, so a process group id the system reused is never killed.
 * - A runtime that cannot be started is raised.
 *
 * The limits are measured (docs/PROVIDER_HOST.md, "Installing from the admin screen"): over the 38 installable packages of
 * catalog 1.1.0 the installer's heap peaked at 76 MiB used and 105 MiB committed and a run took at most 33.0 s, so the
 * heap is bounded at 256 MiB and the deadline is 120 s, each more than twice the peak.
 */
import { type ChildProcess, type ChildProcessByStdio, spawn } from "node:child_process";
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

/** The name of the shutdown hook that kills a run still going. */
const SHUTDOWN_HOOK = "provider-installer-child";

/**
 * The installer's environment: each of `PASSED_VARIABLES` that is set, `LIBREDB_BUNDLED_PROVIDERS_DIR` as
 * `bundledDirectory`, the server's own, so a set is checked against the packages this server admits, and `TMPDIR` as
 * `temporaryDirectory`.
 */
export function installerEnvironment(bundledDirectory: string, temporaryDirectory: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of PASSED_VARIABLES) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  env.LIBREDB_BUNDLED_PROVIDERS_DIR = bundledDirectory;
  env.TMPDIR = temporaryDirectory;
  return env;
}

/** One run to make: the installer module, the arguments after `install`, and the whole environment. */
export interface InstallerChildRequest {
  readonly installer: string;
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
}

/** How a run ended: its exit code or signal, whether the deadline ended it, and the tail of each stream. */
export interface InstallerChildRun {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly timedOut: boolean;
  readonly stdout: string;
  readonly stderr: string;
}

/** Runs one installer child; see the module's docblock. `options` is the test seam for the deadline and runtime. */
export function runInstallerChild(
  request: InstallerChildRequest,
  options: { readonly deadlineMs?: number; readonly runtime?: string } = {},
): Promise<InstallerChildRun> {
  const { deadlineMs = INSTALLER_DEADLINE_MS, runtime = process.execPath } = options;
  return new Promise((resolve, reject) => {
    // Next.js declares NODE_ENV a required member of ProcessEnv, and the child's environment holds only the allowlist
    // above, so the type is asserted rather than a NODE_ENV the installer does not read being added.
    const env = { ...request.env } as NodeJS.ProcessEnv;
    const child: ChildProcessByStdio<null, Readable, Readable> = spawn(
      runtime,
      [`--max-old-space-size=${INSTALLER_HEAP_MIB}`, request.installer, "install", ...request.args],
      { env, stdio: ["ignore", "pipe", "pipe"], detached: process.platform !== "win32" },
    );
    let stdout = "";
    let stderr = "";
    let timedOut = false;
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
      child.stdout.destroy();
      child.stderr.destroy();
      resolve({ code, signal, timedOut, stdout, stderr });
    };
    const kill = () => {
      killed = true;
      killGroup(child);
      if (exited !== null) answer(exited.code, exited.signal);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, deadlineMs);
    onShutdown(SHUTDOWN_HOOK, async () => {
      if (!answered) kill();
    });
    child.on("error", (error) => {
      answered = true;
      clearTimeout(timer);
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

/** Kills `child` with SIGKILL: its process group on POSIX, where a group already gone is no error; the child alone on Windows. */
function killGroup(child: ChildProcess): void {
  if (process.platform === "win32") child.kill("SIGKILL");
  else killPosixGroup(child.pid as number);
}

/** Kills the process group `pid` leads; `ESRCH`, the group already gone, is no error, and any other refusal is raised. */
function killPosixGroup(pid: number): void {
  try {
    process.kill(-pid, "SIGKILL");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
  }
}
