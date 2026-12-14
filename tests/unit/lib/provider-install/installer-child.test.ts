/**
 * The installer child (src/lib/provider-install/installer-child.ts): the installer module run as a program in a child
 * of its own, with a bounded heap, an environment Studio names (never the server's), the tail of its output kept, and
 * killed with its process group at the deadline. Each case runs the stub installer
 * (tests/fixtures/provider-install-boot/stub-installer.mjs), never the real one, so nothing reaches the registry; the
 * hanging stub runs under a deadline of its own, never in this process.
 */
import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import path from "node:path";
import {
  INSTALLER_DEADLINE_MS,
  INSTALLER_HEAP_MIB,
  INSTALLER_OUTPUT_CAP,
  type InstallerChildRun,
  installerEnvironment,
  runInstallerChild,
} from "@/lib/provider-install/installer-child";
import { logger } from "@/lib/logger";
import { resetShutdownHooks, runShutdownHooks } from "@/lib/shutdown";
import { removeScratch, scratchDirectory } from "../../../helpers/provider-artifacts";

const FIXTURES = path.resolve(import.meta.dir, "..", "..", "..", "fixtures", "provider-install-boot");
const STUB = path.join(FIXTURES, "stub-installer.mjs");
const RUNNER = path.join(FIXTURES, "run-installer-child.ts");
const scratch = scratchDirectory("libredb-installer-child-");

afterAll(() => {
  removeScratch(scratch);
});

/** Whether the process `pid` still runs. */
function running(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
    throw error;
  }
}

describe("the limits", () => {
  test("are the measured ones: a 256 MiB heap, a 120 s deadline and 256 KiB of each stream kept", () => {
    expect([INSTALLER_HEAP_MIB, INSTALLER_DEADLINE_MS, INSTALLER_OUTPUT_CAP]).toEqual([256, 120_000, 256 * 1024]);
  });
});

describe("the installer's environment", () => {
  const KEYS = [
    "PATH",
    "NODE_EXTRA_CA_CERTS",
    "HTTPS_PROXY",
    "HTTP_PROXY",
    "NO_PROXY",
    "https_proxy",
    "http_proxy",
    "no_proxy",
    "NODE_USE_ENV_PROXY",
    "JWT_SECRET",
  ];

  test("holds PATH, the proxy and CA variables that are set, the bundled directory and TMPDIR, and nothing else", () => {
    const saved = Object.fromEntries(KEYS.map((key) => [key, process.env[key]]));
    try {
      for (const key of KEYS) delete process.env[key];
      process.env.PATH = "/usr/bin";
      process.env.HTTPS_PROXY = "http://proxy:3128";
      process.env.NODE_EXTRA_CA_CERTS = "/etc/ca.pem";
      process.env.JWT_SECRET = "a-secret-the-child-must-not-see";
      expect(installerEnvironment("/app/providers", "/install/.boot-x")).toEqual({
        PATH: "/usr/bin",
        NODE_EXTRA_CA_CERTS: "/etc/ca.pem",
        HTTPS_PROXY: "http://proxy:3128",
        LIBREDB_BUNDLED_PROVIDERS_DIR: "/app/providers",
        TMPDIR: "/install/.boot-x",
      });
      process.env.HTTP_PROXY = "http://p:1";
      process.env.NO_PROXY = "localhost";
      process.env.NODE_USE_ENV_PROXY = "1";
      // The lowercase spellings, which curl and many proxies' documentation use, pass as the uppercase ones do.
      process.env.https_proxy = "http://lower:3128";
      process.env.http_proxy = "http://lower:1";
      process.env.no_proxy = "internal";
      expect(Object.keys(installerEnvironment("/b", "/t")).sort()).toEqual([
        "HTTPS_PROXY",
        "HTTP_PROXY",
        "LIBREDB_BUNDLED_PROVIDERS_DIR",
        "NODE_EXTRA_CA_CERTS",
        "NODE_USE_ENV_PROXY",
        "NO_PROXY",
        "PATH",
        "TMPDIR",
        "http_proxy",
        "https_proxy",
        "no_proxy",
      ]);
    } finally {
      for (const key of KEYS) {
        if (saved[key] === undefined) delete process.env[key];
        else process.env[key] = saved[key];
      }
    }
  });
});

describe("a run", () => {
  test("runs `<runtime> --max-old-space-size=256 <module> install <arguments>` with exactly the environment given, and answers its exit code and output", async () => {
    const run = await runInstallerChild({ installer: STUB, args: ["echo", "3"], env: { ONLY: "this" } });
    expect([run.code, run.signal, run.timedOut]).toEqual([3, null, false]);
    const echoed = JSON.parse(run.stdout) as { argv: string[]; env: Record<string, string>; execArgv: string[] };
    expect(echoed.argv).toEqual(["install", "echo", "3"]);
    expect(echoed.env.ONLY).toBe("this");
    expect(echoed.env.PATH).toBeUndefined();
    expect(echoed.execArgv).toContain(`--max-old-space-size=${INSTALLER_HEAP_MIB}`);
    expect(run.stderr).toBe("stub: a line on stderr\n");
  });

  test("keeps only the last 256 KiB of a stream", async () => {
    const run = await runInstallerChild({ installer: STUB, args: ["flood", String(1024 * 1024)], env: {} });
    expect(run.code).toBe(0);
    expect(run.stdout.length).toBe(INSTALLER_OUTPUT_CAP);
    expect(run.stdout.endsWith("\n")).toBe(true);
    expect(run.stdout).not.toContain("line 0\n");
  });

  test("a run past its deadline is killed with its process group, its grandchild included, and answered as timed out", async () => {
    const pidFile = path.join(scratch, "grandchild.pid");
    const started = Date.now();
    const run = await runInstallerChild({ installer: STUB, args: ["hang", pidFile], env: {} }, { deadlineMs: 1000 });
    expect(Date.now() - started).toBeLessThan(4000);
    expect([run.code, run.signal, run.timedOut]).toEqual([null, "SIGKILL", true]);
    const grandchild = Number(fs.readFileSync(pidFile, "utf8"));
    const deadline = Date.now() + 2000;
    while (running(grandchild) && Date.now() < deadline) await Bun.sleep(20);
    expect(running(grandchild)).toBe(false);
  });

  test("an installer that exits while a descendant in a group of its own holds its output is answered as timed out at the deadline, and the gone group is no error", () => {
    // In a process of its own under a timeout: before the fix the deadline's group kill threw ESRCH from the timer.
    const probe = Bun.spawnSync([process.execPath, RUNNER, STUB, "1000", "escape", "3"], {
      stdout: "pipe",
      stderr: "pipe",
      timeout: 15_000,
    });
    const output = probe.stdout.toString();
    expect(output, probe.stderr.toString()).toStartWith("RESOLVED ");
    expect(probe.exitCode).toBe(0);
    const run = JSON.parse(output.slice("RESOLVED ".length)) as InstallerChildRun & { elapsedMs: number };
    expect([run.code, run.signal, run.timedOut]).toEqual([0, null, true]);
    // Answered at the deadline, not once the descendant let the output go three seconds in.
    expect(run.elapsedMs).toBeLessThan(2500);
  });

  test("a runtime that cannot be started is raised", async () => {
    await expect(
      runInstallerChild(
        { installer: STUB, args: ["echo", "0"], env: {} },
        { runtime: path.join(scratch, "no-such-runtime") },
      ),
    ).rejects.toThrow("ENOENT");
  });
});

describe("the server's shutdown", () => {
  beforeEach(() => {
    resetShutdownHooks();
  });

  afterEach(() => {
    resetShutdownHooks();
  });

  test("kills a running installer with its process group, its grandchild included", async () => {
    const pidFile = path.join(scratch, "shutdown-grandchild.pid");
    const pending = runInstallerChild({ installer: STUB, args: ["hang", pidFile], env: {} }, { deadlineMs: 30_000 });
    const until = Date.now() + 5000;
    while (!fs.existsSync(pidFile) && Date.now() < until) await Bun.sleep(20);
    const grandchild = Number(fs.readFileSync(pidFile, "utf8"));
    const started = Date.now();
    expect(await runShutdownHooks()).toEqual({ cut: [], failed: [] });
    const run = await pending;
    expect(Date.now() - started).toBeLessThan(4000);
    expect([run.code, run.signal, run.timedOut]).toEqual([null, "SIGKILL", false]);
    const deadline = Date.now() + 2000;
    while (running(grandchild) && Date.now() < deadline) await Bun.sleep(20);
    expect(running(grandchild)).toBe(false);
  });

  test("signals nothing once the run has ended, so a reused process group id is never killed", async () => {
    await runInstallerChild({ installer: STUB, args: ["echo", "0"], env: {} });
    const kill = spyOn(process, "kill");
    try {
      expect(await runShutdownHooks()).toEqual({ cut: [], failed: [] });
      expect(kill).not.toHaveBeenCalled();
    } finally {
      kill.mockRestore();
    }
  });

  test("a kill refused for a reason other than a gone group is raised, never swallowed", async () => {
    const pidFile = path.join(scratch, "refused-grandchild.pid");
    const run = runInstallerChild({ installer: STUB, args: ["hang", pidFile], env: {} }, { deadlineMs: 30_000 });
    const until = Date.now() + 5000;
    while (!fs.existsSync(pidFile) && Date.now() < until) await Bun.sleep(20);
    const error = spyOn(logger, "error").mockImplementation(() => {});
    const kill = spyOn(process, "kill").mockImplementation(() => {
      throw Object.assign(new Error("kill EPERM"), { code: "EPERM" });
    });
    try {
      expect(await runShutdownHooks()).toEqual({ cut: [], failed: ["provider-installer-child"] });
      expect(error.mock.calls[0]?.[0]).toBe("Shutdown hook failed");
    } finally {
      kill.mockRestore();
      error.mockRestore();
    }
    // The installer leads its process group, so killing that group ends it and its grandchild with the test.
    process.kill(-Number(fs.readFileSync(`${pidFile}.installer`, "utf8")), "SIGKILL");
    expect((await run).signal).toBe("SIGKILL");
  }, 40_000);
});
