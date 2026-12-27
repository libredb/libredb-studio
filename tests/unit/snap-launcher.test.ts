/**
 * Unit tests for the snap daemon's configuration defaults (issue #807).
 *
 * snap-exec applies an app's manifest `environment:` over the caller's
 * environment, so any key set there can never be overridden by the systemd
 * drop-in the docs recommend. The defaults therefore live in the launcher,
 * which is exercised here as a real subprocess against a stub "node" binary
 * that only echoes its environment - no real server ever starts.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MISSING_POSIX_FILE_MODES, describeIf, missingPosixShell, posixShell } from "../helpers/posix-tools";
import { DESKTOP_TERMINAL, NO_SYSTEMD, UNIT_THROUGH_A_SCRIPT } from "../helpers/systemd-environment";

const REPO_ROOT = join(import.meta.dir, "../..");
const LAUNCHER = join(REPO_ROOT, "snap/local/launch.sh");
/*
  Only the second describe runs anything: it executes the snap's own launcher against a stub `node`
  that is a `#!/bin/sh` file made runnable with chmod 0755. snapd is Linux-only, Windows has no exec
  bit and cannot exec an extension-less #! file, and `Bun.spawnSync(["sh", ...])` THROWS there
  ("Executable not found in $PATH", measured in this worktree). The manifest describe above it is
  YAML parsing and keeps running everywhere.
*/
const SHELL = posixShell("sh");
const CANNOT_RUN = missingPosixShell("sh") ?? MISSING_POSIX_FILE_MODES;

/** Every key the launcher defaults, and so an operator must be able to override. */
const DEFAULTED_KEYS = [
  "NODE_ENV",
  "NEXT_TELEMETRY_DISABLED",
  "STORAGE_PROVIDER",
  "STORAGE_SQLITE_PATH",
  "WORKFLOW_LOCAL_DATA_DIR",
  "PORT",
  "HOSTNAME",
] as const;

/**
 * The exit owner the launcher hands the server (docs/DISTRIBUTION.md, "Stopping the server"). Not a defaulted key:
 * those cases clear every key to empty, and an empty value of this one is the operator's choice of Next.js's handler,
 * so the launcher must keep it. The helper below removes it unless a case sets it.
 */
const MANUAL_SIGNAL_HANDLING = "NEXT_MANUAL_SIG_HANDLE";

/**
 * glibc's malloc tunables, which the launcher fixes to glibc's own initial mmap threshold (mallopt(3),
 * M_MMAP_THRESHOLD) when the operator set none; the snap's base is glibc. Not a defaulted key either, for the same
 * reason as the exit owner: an operator's empty value is kept. The helper below removes it unless a case sets it.
 */
const MALLOC_TUNABLES = "GLIBC_TUNABLES";
const FIXED_MMAP_THRESHOLD = "glibc.malloc.mmap_threshold=131072";

/**
 * V8's options, which the launcher starts with --max-semi-space-size=8 followed by the operator's own value (#3532).
 * Not a defaulted key: the flag is added to an empty value too, and an operator's value is kept after it. The helper
 * below removes it unless a case sets it.
 */
const NODE_OPTIONS = "NODE_OPTIONS";
const YOUNG_GENERATION_CAP = "--max-semi-space-size=8";

const SYSTEMD_INVOCATION_ID = "e7d6c5b4a3f2e1d0c9b8a7f6e5d4c3b2";
/** Looks like what Docker exports as HOSTNAME for every container process. */
const CONTAINER_ID = "3f9a1c2b4d5e";

describe("snap/snapcraft.yaml app environment (#807)", () => {
  const manifest = Bun.YAML.parse(readFileSync(join(REPO_ROOT, "snap/snapcraft.yaml"), "utf8")) as {
    apps: Record<string, { command: string; environment?: Record<string, string> }>;
  };
  const app = manifest.apps["libredb-studio"];

  test("the parsed app is the daemon the launcher serves", () => {
    expect(app.command).toBe("bin/libredb-studio-launch");
  });

  test.each([...DEFAULTED_KEYS, MANUAL_SIGNAL_HANDLING, MALLOC_TUNABLES, NODE_OPTIONS])(
    "does not set %s, which would shadow a systemd override",
    (key) => {
      expect(Object.keys(app.environment ?? {})).not.toContain(key);
    },
  );
});

describeIf(CANNOT_RUN, "snap/local/launch.sh defaults (#807)", () => {
  const fixtureRoots: string[] = [];

  afterEach(() => {
    for (const root of fixtureRoots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  /** Run the launcher and return the environment the stub node saw. Each defaulted key reaches the launcher empty. */
  function runLauncher(env: Record<string, string> = {}): { env: Record<string, string> } {
    const root = mkdtempSync(join(tmpdir(), "libredb-snap-launcher-"));
    fixtureRoots.push(root);
    const snap = join(root, "snap");
    mkdirSync(join(snap, "node/bin"), { recursive: true });
    const stubNode = join(snap, "node/bin/node");
    writeFileSync(
      stubNode,
      `#!/bin/sh\n${DEFAULTED_KEYS.map((k) => `echo "${k}=$${k}"`).join("\n")}\n` +
        `echo "${MANUAL_SIGNAL_HANDLING}=\${${MANUAL_SIGNAL_HANDLING}-<unset>}"\n` +
        `echo "${MALLOC_TUNABLES}=\${${MALLOC_TUNABLES}-<unset>}"\n` +
        `echo "${NODE_OPTIONS}=\${${NODE_OPTIONS}-<unset>}"\n`,
    );
    chmodSync(stubNode, 0o755);
    writeFileSync(join(snap, "server.js"), "");

    const cleared = { ...NO_SYSTEMD, ...Object.fromEntries([...DEFAULTED_KEYS, "LIBREDB_BIND"].map((k) => [k, ""])) };
    const childEnv: Record<string, string | undefined> = {
      ...process.env,
      ...cleared,
      SNAP: snap,
      SNAP_DATA: join(root, "data"),
      ...env,
    };
    if (!Object.hasOwn(env, MANUAL_SIGNAL_HANDLING)) delete childEnv[MANUAL_SIGNAL_HANDLING];
    if (!Object.hasOwn(env, MALLOC_TUNABLES)) delete childEnv[MALLOC_TUNABLES];
    if (!Object.hasOwn(env, NODE_OPTIONS)) delete childEnv[NODE_OPTIONS];
    const result = Bun.spawnSync([SHELL!, LAUNCHER], {
      env: childEnv,
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(result.exitCode).toBe(0);
    const seen = Object.fromEntries(
      result.stdout
        .toString()
        .trim()
        .split("\n")
        .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]),
    );
    return { env: seen };
  }

  test("applies the local-first defaults when systemd passes nothing", () => {
    const { env } = runLauncher({
      INVOCATION_ID: SYSTEMD_INVOCATION_ID,
      SNAP_DATA: "/var/snap/libredb-studio/69",
    });
    expect(env).toEqual({
      NODE_ENV: "production",
      NEXT_TELEMETRY_DISABLED: "1",
      STORAGE_PROVIDER: "sqlite",
      STORAGE_SQLITE_PATH: "/var/snap/libredb-studio/69/libredb-storage.db",
      WORKFLOW_LOCAL_DATA_DIR: "/var/snap/libredb-studio/69/workflow-data",
      PORT: "3000",
      HOSTNAME: "127.0.0.1",
      NEXT_MANUAL_SIG_HANDLE: "true",
      GLIBC_TUNABLES: FIXED_MMAP_THRESHOLD,
      NODE_OPTIONS: YOUNG_GENERATION_CAP,
    });
  });

  test("honours every value a systemd drop-in sets", () => {
    const overrides = {
      NODE_ENV: "test",
      NEXT_TELEMETRY_DISABLED: "0",
      STORAGE_PROVIDER: "postgres",
      STORAGE_SQLITE_PATH: "/var/snap/libredb-studio/common/other.db",
      WORKFLOW_LOCAL_DATA_DIR: "/var/snap/libredb-studio/common/agent-runs",
      PORT: "3999",
      HOSTNAME: "0.0.0.0",
      NEXT_MANUAL_SIG_HANDLE: "",
      GLIBC_TUNABLES: "",
      NODE_OPTIONS: "--no-warnings",
    };
    expect(runLauncher({ INVOCATION_ID: SYSTEMD_INVOCATION_ID, ...overrides }).env).toEqual({
      ...overrides,
      NODE_OPTIONS: `${YOUNG_GENERATION_CAP} --no-warnings`,
    });
  });

  test("keeps the agent's run history beside a storage database the operator moved", () => {
    expect(
      runLauncher({ STORAGE_SQLITE_PATH: "/var/snap/libredb-studio/common/other.db" }).env.WORKFLOW_LOCAL_DATA_DIR,
    ).toBe("/var/snap/libredb-studio/common/workflow-data");
  });

  test("forces loopback on a direct run that inherits HOSTNAME (e.g. Docker container ID)", () => {
    expect(runLauncher({ HOSTNAME: CONTAINER_ID }).env.HOSTNAME).toBe("127.0.0.1");
  });

  test("tells a terminal that hands on the variables of the desktop's own unit from the snap's unit", () => {
    const HOSTNAME = "workstation.lan";
    expect(runLauncher({ ...DESKTOP_TERMINAL, HOSTNAME }).env.HOSTNAME).toBe("127.0.0.1");
    expect(runLauncher({ ...UNIT_THROUGH_A_SCRIPT, HOSTNAME }).env.HOSTNAME).toBe(HOSTNAME);
  });

  test("honours LIBREDB_BIND as the opt-in on a direct run", () => {
    expect(runLauncher({ HOSTNAME: CONTAINER_ID, LIBREDB_BIND: "0.0.0.0" }).env.HOSTNAME).toBe("0.0.0.0");
  });

  test("hands the server NEXT_MANUAL_SIG_HANDLE=true on a direct run too", () => {
    expect(runLauncher().env.NEXT_MANUAL_SIG_HANDLE).toBe("true");
  });

  test("sets GLIBC_TUNABLES when the operator set none", () => {
    expect(runLauncher().env.GLIBC_TUNABLES).toBe(FIXED_MMAP_THRESHOLD);
  });

  test("keeps the operator's GLIBC_TUNABLES", () => {
    expect(runLauncher({ GLIBC_TUNABLES: "glibc.malloc.arena_max=2" }).env.GLIBC_TUNABLES).toBe(
      "glibc.malloc.arena_max=2",
    );
    expect(runLauncher({ INVOCATION_ID: SYSTEMD_INVOCATION_ID, GLIBC_TUNABLES: "" }).env.GLIBC_TUNABLES).toBe("");
  });

  test("caps V8's young generation when the operator set no NODE_OPTIONS, or an empty one", () => {
    expect(runLauncher().env.NODE_OPTIONS).toBe(YOUNG_GENERATION_CAP);
    expect(runLauncher({ INVOCATION_ID: SYSTEMD_INVOCATION_ID, NODE_OPTIONS: "" }).env.NODE_OPTIONS).toBe(
      YOUNG_GENERATION_CAP,
    );
  });

  test("keeps the operator's NODE_OPTIONS after the flag, so their own value wins", () => {
    expect(
      runLauncher({ INVOCATION_ID: SYSTEMD_INVOCATION_ID, NODE_OPTIONS: "--max-semi-space-size=16" }).env.NODE_OPTIONS,
    ).toBe(`${YOUNG_GENERATION_CAP} --max-semi-space-size=16`);
  });
});
