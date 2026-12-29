/**
 * Unit tests for scripts/ci-install.sh - the retrying `bun install` every CI
 * job goes through, followed in the same attempt by the bundled provider set's
 * install (`bun run bundled:install`).
 *
 * `bun install` has no retry of its own, and "error: Fail extracting tarball
 * for <package>" killed three runs on 2026-07-29, one of them the 0.9.61 npm
 * publish. The script is exercised against a stub `bun` on PATH that fails a
 * chosen number of times, so the retry policy is verified without a network.
 *
 * Before any install the script holds the Bun on PATH to package.json's
 * `packageManager` pin: oven-sh/setup-bun installs the latest Bun, with only a
 * warning, when it cannot read the file its `bun-version-file` names. The stub
 * answers `--version`, and each case gets a workspace with its own package.json.
 */
import { afterEach, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MISSING_POSIX_FILE_MODES, describeIf, missingPosixShell, posixShell } from "../helpers/posix-tools";

const SCRIPT = join(import.meta.dir, "../../scripts/ci-install.sh");
/*
  The script itself is not POSIX-only - .github/actions/bun-install runs it under Git Bash on
  windows-latest too - but this fixture is: it replaces PATH with `<stub dir>:/usr/bin:/bin` and puts
  two `#!/usr/bin/env bash` stubs there, made runnable with chmod 0755. Windows has no exec bit, no
  shebang dispatch for an extension-less file, and no /usr/bin to fall back on, and
  `Bun.spawnSync(["bash", ...])` THROWS there ("Executable not found in $PATH", measured in this
  worktree) or resolves to WSL's Linux bash, which cannot see the Win32 stub directory. So the
  retry policy is measured on Linux and macOS and the skip says so by name.
*/
const SHELL = posixShell("bash");
const CANNOT_RUN = missingPosixShell("bash") ?? MISSING_POSIX_FILE_MODES;
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const PINNED = "9.8.7";

/**
 * A fake `bun` that answers `--version` with the line `version` (fails it when null), records every other
 * invocation and fails the first `failuresBeforeSuccess` of the invocations
 * whose arguments contain `failing` (every invocation when it is empty). `never`
 * makes those fail every time. Beside it, a workspace whose package.json holds
 * `packageJson`, which pins {@link PINNED} unless a case says otherwise.
 */
function stubBun(
  failuresBeforeSuccess: number | "never",
  failing = "",
  { version = PINNED as string | null, packageJson = { packageManager: `bun@${PINNED}` } as object } = {},
) {
  const root = mkdtempSync(join(tmpdir(), "ci-install-"));
  roots.push(root);
  const bin = join(root, "bin");
  mkdirSync(bin, { recursive: true });
  const workspace = join(root, "workspace");
  mkdirSync(workspace);
  writeFileSync(join(workspace, "package.json"), `${JSON.stringify(packageJson, null, 2)}\n`);
  const log = join(root, "calls.log");
  const fail = failuresBeforeSuccess === "never" ? "always" : String(failuresBeforeSuccess);
  writeFileSync(
    join(bin, "bun"),
    `#!/usr/bin/env bash
if [ "$*" = "--version" ]; then ${version === null ? "exit 127" : `printf '%b\\n' ${JSON.stringify(version)}; exit 0`}; fi
echo "$@" >> ${JSON.stringify(log)}
case "$*" in *${JSON.stringify(failing)}*) ;; *) exit 0 ;; esac
calls=$(grep -cF -- ${JSON.stringify(failing)} ${JSON.stringify(log)})
if [ "${fail}" = "always" ]; then exit 1; fi
if [ "$calls" -le "${fail}" ]; then echo "error: Fail extracting tarball for next" >&2; exit 1; fi
exit 0
`,
  );
  chmodSync(join(bin, "bun"), 0o755);
  /*
    A fake `sleep` beside it, recording how long it was asked to wait.

    The backoff used to be checked by timing the script: two attempts with a 1s backoff had
    to finish under 1900ms, on the reasoning that a second backoff would push it past 2000.
    That is a proxy for the claim, and it measures the MACHINE as much as the script -- it
    failed at 1907ms on a loaded laptop, with nothing wrong. `bin` is first on the replaced
    PATH, so stubbing `sleep` the same way `bun` is stubbed turns the claim into something
    counted rather than timed: exact, instant, and true regardless of load.
  */
  const sleeps = join(root, "sleeps.log");
  writeFileSync(
    join(bin, "sleep"),
    `#!/usr/bin/env bash
echo "$1" >> ${JSON.stringify(sleeps)}
exit 0
`,
  );
  chmodSync(join(bin, "sleep"), 0o755);
  return { bin, log, sleeps, workspace };
}

function run({ bin, workspace }: { bin: string; workspace: string }, env: Record<string, string> = {}) {
  return Bun.spawnSync([SHELL!, SCRIPT], {
    // PATH is replaced, not prepended: the stub must be the only bun in reach.
    env: { PATH: `${bin}:/usr/bin:/bin`, GITHUB_WORKSPACE: workspace, CI_INSTALL_BACKOFF_SECONDS: "0", ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
}

function calls(log: string): string[] {
  return readFileSync(log, "utf8").trimEnd().split("\n").filter(Boolean);
}

function callCount(log: string): number {
  try {
    return readFileSync(log, "utf8").trimEnd().split("\n").filter(Boolean).length;
  } catch {
    return 0;
  }
}

describeIf(CANNOT_RUN, "scripts/ci-install.sh", () => {
  test("installs the root and then the bundled provider set once when the first attempt succeeds", () => {
    const stub = stubBun(0);
    const result = run(stub);
    expect(result.exitCode).toBe(0);
    expect(calls(stub.log)).toEqual(["install --frozen-lockfile", "run bundled:install"]);
  });

  test("retries and succeeds after a transient failure", () => {
    const stub = stubBun(1);
    const result = run(stub);
    expect(result.exitCode).toBe(0);
    expect(calls(stub.log)).toEqual(["install --frozen-lockfile", "install --frozen-lockfile", "run bundled:install"]);
    // The retry is visible in the job log; a silent retry would hide a
    // registry that is degrading rather than broken.
    expect(result.stdout.toString()).toContain(
      "::warning::bun install --frozen-lockfile failed (attempt 1/3); retrying in 0s",
    );
  });

  test("gives up after the configured attempts and fails the step", () => {
    const stub = stubBun("never");
    const result = run(stub, { CI_INSTALL_ATTEMPTS: "3" });
    expect(result.exitCode).toBe(1);
    expect(callCount(stub.log)).toBe(3);
    expect(result.stdout.toString()).toContain(
      "::error::bun install --frozen-lockfile failed after 3 attempts - see the attempt logs above",
    );
  });

  test("retries the whole attempt when the bundled install fails, and reports it", () => {
    const stub = stubBun(1, "bundled:install");
    const result = run(stub);
    expect(result.exitCode).toBe(0);
    expect(calls(stub.log)).toEqual([
      "install --frozen-lockfile",
      "run bundled:install",
      "install --frozen-lockfile",
      "run bundled:install",
    ]);
    expect(result.stdout.toString()).toContain(
      "::warning::bun run bundled:install failed (attempt 1/3); retrying in 0s",
    );
  });

  test("fails the step when the bundled install fails every attempt", () => {
    const stub = stubBun("never", "bundled:install");
    const result = run(stub, { CI_INSTALL_ATTEMPTS: "2" });
    expect(result.exitCode).toBe(1);
    expect(calls(stub.log).filter((call) => call === "run bundled:install")).toHaveLength(2);
    expect(result.stdout.toString()).toContain(
      "::error::bun run bundled:install failed after 2 attempts - see the attempt logs above",
    );
  });

  test("honours a custom attempt count", () => {
    const stub = stubBun("never");
    expect(run(stub, { CI_INSTALL_ATTEMPTS: "5" }).exitCode).toBe(1);
    expect(callCount(stub.log)).toBe(5);
  });

  test("does not sleep after the final attempt", () => {
    // A backoff after the last failure is pure dead time in a red job.
    const stub = stubBun("never");

    run(stub, { CI_INSTALL_ATTEMPTS: "2", CI_INSTALL_BACKOFF_SECONDS: "1" });

    // One backoff BETWEEN the two attempts and none after the second: the waits are read
    // off the stub rather than inferred from how long the run took.
    expect(readFileSync(stub.sleeps, "utf8").trimEnd().split("\n").filter(Boolean)).toEqual(["1"]);
  });

  test("fails at once, installing nothing, when the Bun on PATH is not the one package.json pins", () => {
    // What a setup-bun step that could not read package.json leaves behind: the latest Bun, here a newer patch, so a
    // comparison that accepted any patch of the pinned minor would not pass.
    const stub = stubBun(0, "", { version: "9.8.8" });
    const result = run(stub);
    expect(result.exitCode).toBe(1);
    expect(result.stdout.toString()).toContain("::error::bun 9.8.8 is on PATH but package.json pins 9.8.7");
    expect(callCount(stub.log)).toBe(0);
    expect(callCount(stub.sleeps)).toBe(0);
  });

  test("accepts the pinned Bun when its version line ends in a carriage return, as bun.exe's does under Git Bash", () => {
    const stub = stubBun(0, "", { version: "9.8.7\r" });
    const result = run(stub);
    expect(result.exitCode).toBe(0);
    expect(calls(stub.log)).toEqual(["install --frozen-lockfile", "run bundled:install"]);
  });

  test("fails, installing nothing, when package.json pins no Bun in packageManager", () => {
    const stub = stubBun(0, "", { packageJson: { name: "x", packageManager: "npm@11.0.0" } });
    const result = run(stub);
    expect(result.exitCode).toBe(1);
    expect(result.stdout.toString()).toContain(
      `::error::${join(stub.workspace, "package.json")} has no "packageManager": "bun@<version>" pin`,
    );
    expect(callCount(stub.log)).toBe(0);
  });

  test("fails, installing nothing, when the workspace has no package.json", () => {
    const stub = stubBun(0);
    rmSync(join(stub.workspace, "package.json"));
    const result = run(stub);
    expect(result.exitCode).toBe(1);
    expect(result.stdout.toString()).toContain(`::error::no package.json at ${join(stub.workspace, "package.json")}`);
    expect(callCount(stub.log)).toBe(0);
  });

  test("fails, installing nothing, when bun --version fails", () => {
    const stub = stubBun(0, "", { version: null });
    const result = run(stub);
    expect(result.exitCode).toBe(1);
    expect(result.stdout.toString()).toContain("::error::bun --version failed; no runnable bun is on PATH");
    expect(callCount(stub.log)).toBe(0);
  });

  test("reads package.json from the working directory when GITHUB_WORKSPACE is unset", () => {
    const stub = stubBun(0, "", { version: "9.9.0" });
    const result = Bun.spawnSync([SHELL!, SCRIPT], {
      cwd: stub.workspace,
      env: { PATH: `${stub.bin}:/usr/bin:/bin`, CI_INSTALL_BACKOFF_SECONDS: "0" },
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(result.exitCode).toBe(1);
    expect(result.stdout.toString()).toContain("::error::bun 9.9.0 is on PATH but package.json pins 9.8.7");
  });
});
