/**
 * The skip helpers and the POSIX shell resolution the package's compose fixture test uses for its object-fixture guard
 * script: Spark's package copy (packages/provider-spark/tests/helpers/posix.ts at 367669a4c) of Studio's
 * tests/helpers/posix-tools.ts (`resolveUnixTool` for a shell, `posixShell`, `missingPosixShell`,
 * `MISSING_POSIX_FILE_MODES`, `describeIf`), unchanged but for this docblock, so that a test of this package reaches no
 * file of Studio's by path.
 *
 * Spawning `bash` by bare name is a bet on PATH, and on Windows a bet that loses twice: Git for Windows puts only its
 * `cmd` directory on PATH, and with WSL installed `bash` resolves to System32's bash.exe, a Linux shell that cannot stat
 * the Win32 temp path a test hands it. So the shell is resolved to an absolute path from the Git for Windows
 * installation the clone already needed, and when there is none the describe is skipped with the reason in its title.
 */
import { describe } from "bun:test";
import { existsSync } from "node:fs";

/** Where Git for Windows keeps its shells: `bin` holds the wrappers that put `usr/bin` on the shell's own PATH. */
const GIT_TOOL_DIRS = ["bin", "usr/bin"];

/** System-wide Git for Windows installs, for a machine whose PATH does not carry git at all. */
const DEFAULT_GIT_ROOTS = ["C:/Program Files/Git", "C:/Program Files (x86)/Git"];

const forwardSlashes = (candidate: string): string => candidate.replaceAll("\\", "/");

/** WSL's bash.exe lives in %SystemRoot%\System32, and it is a Linux shell, not a Windows one. */
const isSystem32 = (candidate: string): boolean => /\/windows\/system32\//i.test(forwardSlashes(candidate));

/** Installation roots to search, most specific first. */
function gitForWindowsRoots(): string[] {
  const roots: string[] = [];
  const git = Bun.which("git");
  if (git !== null) {
    const run = Bun.spawnSync([git, "--exec-path"], { stdout: "pipe", stderr: "pipe" });
    // `git --exec-path` prints <root>/mingw64/libexec/git-core, so the installation root is three levels up.
    if (run.exitCode === 0) {
      const segments = forwardSlashes(run.stdout.toString().trim()).split("/");
      if (segments.length > 3) roots.push(segments.slice(0, -3).join("/"));
    }
  }
  const localAppData = process.env.LOCALAPPDATA;
  if (localAppData !== undefined) roots.push(`${forwardSlashes(localAppData)}/Programs/Git`);
  roots.push(...DEFAULT_GIT_ROOTS);
  return roots;
}

/** The absolute path of the POSIX shell `name`, or null when this machine has none. */
export function posixShell(name: "sh" | "bash" = "bash"): string | null {
  const onPath = Bun.which(name);
  if (process.platform !== "win32") return onPath;
  if (onPath !== null && !isSystem32(onPath)) return onPath;
  for (const root of gitForWindowsRoots()) {
    for (const dir of GIT_TOOL_DIRS) {
      const candidate = `${root}/${dir}/${name}.exe`;
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}

/** Null when the shell is there, else the sentence that goes in the skipped title. */
export function missingPosixShell(name: "sh" | "bash" = "bash"): string | null {
  return posixShell(name) === null
    ? `no POSIX ${name}: none on PATH and no Git for Windows installation carries one`
    : null;
}

/**
 * Null on Linux and macOS, a reason on Windows. NTFS carries no POSIX mode bits (chmod there only toggles the
 * read-only flag, and stat reads back 0o666 or 0o444), and CreateProcess cannot exec an extension-less `#!` script.
 * Platform rather than a probe on purpose: a probe that answers "no" on Linux would turn a real regression into a skip.
 */
export const MISSING_POSIX_FILE_MODES: string | null =
  process.platform === "win32"
    ? "POSIX file modes: NTFS has no exec bit and Windows cannot exec an extension-less #! stub"
    : null;

/** `describe` when `missing` is null, else a skipped describe whose title carries the reason. */
export function describeIf(missing: string | null, title: string, body: () => void): void {
  if (missing === null) {
    describe(title, body);
    return;
  }
  // bun prints a skipped test's title nowhere, so a reader of one file's run gets the reason from this line.
  console.warn(`posix: skipping "${title}" - ${missing}`);
  describe.skip(`${title} [skipped: ${missing}]`, body);
}
