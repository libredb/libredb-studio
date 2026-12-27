/**
 * Unit tests for the local-first bind-address fix in the deb/rpm and
 * Homebrew direct-run wrappers (issue #134). Each wrapper is exercised as a
 * real subprocess against a stub "node" binary that only echoes the
 * HOSTNAME it was started with - no real server ever starts.
 */
import { afterEach, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MISSING_POSIX_FILE_MODES, describeIf, missingPosixShell, posixShell } from "../helpers/posix-tools";
import {
  asTheUnitsProcess,
  DESKTOP_TERMINAL,
  NO_SYSTEMD,
  UNIT_OF_AN_OLDER_SYSTEMD,
  UNIT_THROUGH_A_SCRIPT,
} from "../helpers/systemd-environment";

/*
  Both wrappers are /bin/sh files shipped in the .deb/.rpm and in the Homebrew formula, and each is
  exercised against a stub `node` that is itself a `#!/bin/sh` script made runnable with chmod 0755.
  Windows has neither: the shell is not on a PowerShell PATH (`Bun.spawnSync(["sh", ...])` THROWS
  "Executable not found in $PATH", measured in this worktree), NTFS carries no exec bit, and
  CreateProcess cannot exec an extension-less #! file. There is no Windows artifact behind these
  tests, so the skip names that rather than pretending the suite covered it.
*/
const SH = posixShell("sh");
const BASH = posixShell("bash");
const NO_SH = missingPosixShell("sh") ?? MISSING_POSIX_FILE_MODES;
const NO_BASH = missingPosixShell("bash") ?? MISSING_POSIX_FILE_MODES;

const STUB_NODE_SCRIPT = '#!/bin/sh\necho "HOSTNAME=$HOSTNAME"\n';
/** Looks like what Docker exports as HOSTNAME for every container process. */
const CONTAINER_ID = "3f9a1c2b4d5e";

function writeStubNode(binDir: string): string {
  mkdirSync(binDir, { recursive: true });
  const nodePath = join(binDir, "node");
  writeFileSync(nodePath, STUB_NODE_SCRIPT);
  chmodSync(nodePath, 0o755);
  return nodePath;
}

describeIf(NO_SH, "packaging/linux/libredb-studio bind address (#134)", () => {
  const WRAPPER = join(import.meta.dir, "../../packaging/linux/libredb-studio");
  const fixtureRoots: string[] = [];

  afterEach(() => {
    for (const root of fixtureRoots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  function runWrapper(env: Record<string, string> = {}, command = [SH!, WRAPPER]) {
    const home = mkdtempSync(join(tmpdir(), "libredb-deb-wrapper-"));
    fixtureRoots.push(home);
    writeStubNode(join(home, "node/bin"));
    writeFileSync(join(home, "server.js"), "");
    return Bun.spawnSync(command, {
      env: {
        ...process.env,
        ...NO_SYSTEMD,
        LIBREDB_STUDIO_HOME: home,
        HOME: home,
        HOSTNAME: "",
        LIBREDB_BIND: "",
        ...env,
      },
      stdout: "pipe",
      stderr: "pipe",
    });
  }

  test("defaults to loopback when HOSTNAME is unset", () => {
    const result = runWrapper();
    expect(result.stdout.toString()).toContain("HOSTNAME=127.0.0.1");
  });

  test("forces loopback even when HOSTNAME is inherited (e.g. Docker container ID)", () => {
    const result = runWrapper({ HOSTNAME: CONTAINER_ID });
    expect(result.stdout.toString()).toContain("HOSTNAME=127.0.0.1");
  });

  test("honors LIBREDB_BIND as an explicit opt-in", () => {
    const result = runWrapper({ HOSTNAME: CONTAINER_ID, LIBREDB_BIND: "0.0.0.0" });
    expect(result.stdout.toString()).toContain("HOSTNAME=0.0.0.0");
  });

  test("a terminal that hands on the variables of the desktop's own unit is a direct run", () => {
    for (const HOSTNAME of ["", "workstation.lan"]) {
      expect(runWrapper({ ...DESKTOP_TERMINAL, HOSTNAME }).stdout.toString()).toBe("HOSTNAME=127.0.0.1\n");
    }
    const opened = runWrapper({ ...DESKTOP_TERMINAL, HOSTNAME: "workstation.lan", LIBREDB_BIND: "0.0.0.0" });
    expect(opened.stdout.toString()).toBe("HOSTNAME=0.0.0.0\n");
  });

  test("leaves HOSTNAME untouched under a unit, in each way a unit runs it", () => {
    // The unit's own Environment=/EnvironmentFile= lines already resolved HOSTNAME (default or an operator override).
    const HOSTNAME = "0.0.0.0";
    for (const result of [
      runWrapper({ HOSTNAME }, asTheUnitsProcess(SH!, WRAPPER)),
      runWrapper({ HOSTNAME, ...UNIT_THROUGH_A_SCRIPT }),
      runWrapper({ HOSTNAME, ...UNIT_OF_AN_OLDER_SYSTEMD }),
    ]) {
      expect(result.stdout.toString()).toBe("HOSTNAME=0.0.0.0\n");
    }
  });
});

describeIf(NO_BASH, "packaging/homebrew/libredb-studio.rb.tmpl bind address (#134)", () => {
  const template = readFileSync(join(import.meta.dir, "../../packaging/homebrew/libredb-studio.rb.tmpl"), "utf8");
  const heredocMatch = /\(bin\/"libredb-studio"\)\.write <<~SCRIPT\n([\s\S]*?)\n\s*SCRIPT\b/.exec(template);
  if (!heredocMatch) throw new Error('could not locate the bin/"libredb-studio" heredoc in the Homebrew template');
  const rawScript = heredocMatch[1];

  const fixtureRoots: string[] = [];

  afterEach(() => {
    for (const root of fixtureRoots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  function runWrapper(env: Record<string, string> = {}) {
    const dir = mkdtempSync(join(tmpdir(), "libredb-brew-wrapper-"));
    fixtureRoots.push(dir);
    const nodePath = writeStubNode(dir);
    const serverPath = join(dir, "server.js");
    writeFileSync(serverPath, "");
    const script = rawScript
      .replaceAll('#{Formula["node@24"].opt_bin}/node', nodePath)
      .replaceAll("#{libexec}/server.js", serverPath);
    return Bun.spawnSync([BASH!, "-c", script], {
      env: { ...process.env, HOME: dir, HOSTNAME: "", LIBREDB_BIND: "", ...env },
      stdout: "pipe",
      stderr: "pipe",
    });
  }

  test("defaults to loopback when HOSTNAME is unset", () => {
    const result = runWrapper();
    expect(result.stdout.toString()).toContain("HOSTNAME=127.0.0.1");
  });

  test("forces loopback even when HOSTNAME is inherited (e.g. Docker container ID)", () => {
    const result = runWrapper({ HOSTNAME: CONTAINER_ID });
    expect(result.stdout.toString()).toContain("HOSTNAME=127.0.0.1");
  });

  test("honors LIBREDB_BIND as an explicit opt-in", () => {
    const result = runWrapper({ HOSTNAME: CONTAINER_ID, LIBREDB_BIND: "0.0.0.0" });
    expect(result.stdout.toString()).toContain("HOSTNAME=0.0.0.0");
  });
});
