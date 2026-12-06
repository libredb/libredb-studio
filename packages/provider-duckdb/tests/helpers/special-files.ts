/**
 * The file fixtures the package's open checks are tested on, the skip helpers for a case a platform cannot stand, and
 * the child process a case that hands the session a FIFO runs in.
 *
 * Opening a FIFO for reading waits for a writer that never comes, synchronously, on the thread that asked: code that
 * regressed to opening one would block the test process itself, where no per-test timeout can fire. So such a case runs
 * its open in a child Bun process killed at a hard limit, and reads what the child reported, or how it ended when it
 * never did.
 *
 * The package's own copy of Studio's helpers (tests/helpers/special-files.ts and tests/helpers/posix-tools.ts at
 * 1689df5c3, by way of SQLite's package copy, packages/provider-sqlite/tests/helpers/special-files.ts), since a
 * package's tests import nothing of Studio's: `MISSING_POSIX_SPECIAL_FILES`, `MISSING_POSIX_FILE_MODES`,
 * `describeIf`, `testIf`, `makeFifo` and `runInChild`.
 */
import { describe, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Null on Linux and macOS, a reason on Windows, which has no FIFO in its filesystem (a Windows named pipe lives in its
 * own namespace), no socket file Node or Bun listens on, and no file symlink without a privilege a standard account
 * lacks. Platform rather than a probe: a probe that answered "no" on Linux would turn a real regression into a skip.
 */
export const MISSING_POSIX_SPECIAL_FILES: string | null =
  process.platform === "win32"
    ? "FIFOs, socket files and file symlinks: Windows has no mkfifo, and a file symlink needs a privilege"
    : null;

/**
 * Null on Linux and macOS, a reason on Windows: NTFS carries no POSIX mode bits (chmod there only toggles the read-only
 * flag, and stat reads back 0o666 or 0o444). Platform rather than a probe, for the reason above.
 */
export const MISSING_POSIX_FILE_MODES: string | null =
  process.platform === "win32" ? "POSIX file modes: NTFS carries no POSIX mode bits" : null;

/** `describe` when `missing` is null, else a skipped describe whose title carries the reason. */
export function describeIf(missing: string | null, title: string, body: () => void): void {
  if (missing === null) {
    describe(title, body);
    return;
  }
  // Bun prints a skipped test's title nowhere but in its junit report, so the reason is printed here as well.
  console.warn(`special-files: skipping "${title}" - ${missing}`);
  describe.skip(`${title} [skipped: ${missing}]`, body);
}

/** `test` when `missing` is null, else a skipped test whose title carries the reason. */
export function testIf(missing: string | null, title: string, body: () => void | Promise<unknown>): void {
  if (missing === null) {
    test(title, body);
    return;
  }
  console.warn(`special-files: skipping "${title}" - ${missing}`);
  test.skip(`${title} [skipped: ${missing}]`, body);
}

/**
 * The child's hard limit. A child that opens the package's session and is refused at once reports in well under a
 * second, so only a blocked open comes near it, even on a loaded CI machine.
 */
const CHILD_HARD_TIMEOUT_MS = 15_000;

/** The per-test timeout of a case that waits on such a child: above the hard limit, so the kill is what reports. */
export const CHILD_TEST_TIMEOUT_MS = CHILD_HARD_TIMEOUT_MS + 5_000;

/** Marks the child's report among whatever else it prints. */
const REPORT_MARKER = "duckdb-special-files-report ";

/** Make a FIFO at `target` with mkfifo(1), since neither Node nor Bun has a call for it. */
export function makeFifo(target: string, mode = "644"): void {
  const made = Bun.spawnSync(["mkfifo", "-m", mode, target], { stdout: "pipe", stderr: "pipe" });
  if (made.exitCode !== 0) throw new Error(`mkfifo ${target} exited ${made.exitCode}: ${made.stderr.toString()}`);
}

/** What a child reported, or how it ended without a report. */
export interface ChildOutcome {
  /** The value the child passed to `report`, or null when it never did. */
  readonly report: unknown;
  /** Null when the child reported, else how it ended (the kill at the hard limit included) and its stderr. */
  readonly failure: string | null;
}

/**
 * Run `body`, the text of a module that calls `report(value)` once, in a child Bun process killed with SIGKILL at the
 * hard limit. A case asserts the whole outcome, so a child that hung reads as a `failure` naming the kill rather than as
 * a missing value.
 */
export async function runInChild(body: string): Promise<ChildOutcome> {
  const dir = mkdtempSync(join(tmpdir(), "duckdb-special-files-child-"));
  try {
    const script = join(dir, "child.ts");
    const report = `const report = (value: unknown) => console.log(${JSON.stringify(REPORT_MARKER)} + JSON.stringify(value));`;
    writeFileSync(script, `${report}\n${body}\nprocess.exit(0);\n`);
    const child = Bun.spawn([process.execPath, script], {
      stdout: "pipe",
      stderr: "pipe",
      timeout: CHILD_HARD_TIMEOUT_MS,
      killSignal: "SIGKILL",
    });
    const [stdout, stderr] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
    await child.exited;
    const line = stdout.split("\n").find((entry) => entry.startsWith(REPORT_MARKER));
    return {
      report: line === undefined ? null : JSON.parse(line.slice(REPORT_MARKER.length)),
      failure:
        line === undefined
          ? `exit ${child.exitCode}, signal ${child.signalCode ?? "none"} (hard limit ${CHILD_HARD_TIMEOUT_MS} ms): ${stderr}`
          : null,
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The package's served-record helper, by its absolute path, for a child's `import`. */
export const SERVED_MODULE = join(import.meta.dir, "served.ts");

/** The package's session module, by its absolute path, for a child's `import`. */
export const SESSION_MODULE = join(import.meta.dir, "..", "..", "src", "session.ts");
