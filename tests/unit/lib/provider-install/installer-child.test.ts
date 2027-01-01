/**
 * The installer child (src/lib/provider-install/installer-child.ts): the installer module run as a program in a child
 * of its own, with a bounded heap, an environment Studio names (never the server's), the tail of its output kept, and
 * killed with its process group at the deadline. Each case runs the stub installer
 * (tests/fixtures/provider-install-boot/stub-installer.mjs), never the real one, so nothing reaches the registry; the
 * hanging stub runs under a deadline of its own, never in this process.
 */
import { afterAll, afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import path from "node:path";
import {
  INSTALLER_DEADLINE_MS,
  INSTALLER_HEAP_MIB,
  INSTALLER_OUTPUT_CAP,
  type InstallerChildRun,
  installerEnvironment,
  killInstaller,
  runInstallerChild,
} from "@/lib/provider-install/installer-child";
import { logger } from "@/lib/logger";
import { resetShutdownHooks, runShutdownHooks } from "@/lib/shutdown";
import { removeScratch, scratchDirectory } from "../../../helpers/provider-artifacts";
import { assertOwnExit } from "../../../helpers/spawn-outcome";

const FIXTURES = path.resolve(import.meta.dir, "..", "..", "..", "fixtures", "provider-install-boot");
const STUB = path.join(FIXTURES, "stub-installer.mjs");
const RUNNER = path.join(FIXTURES, "run-installer-child.ts");
const scratch = scratchDirectory("libredb-installer-child-");

afterAll(() => {
  removeScratch(scratch);
});

/** The state `ps` gives the process `pid`, such as `S`, or `T` for a stopped one; empty when there is no such process. */
function processState(pid: number): string {
  const ps = Bun.spawnSync(["ps", "-o", "stat=", "-p", String(pid)]);
  assertOwnExit(ps, "ps");
  // No such process is exit 1 with nothing said; words on stderr mean ps did not answer the question.
  if (ps.stderr.length > 0) throw new Error(`ps did not answer for ${pid}: ${ps.stderr.toString().trim()}`);
  return ps.stdout.toString().trim();
}

/**
 * Whether the process `pid` still runs. One that has ended keeps its pid, and answers a signal 0, until its parent
 * reads its exit. After a run's own kill the grandchild's parent is the system's process manager, which may take
 * seconds (#4102), so the state decides: `Z` and `X` have ended. Windows has no such state.
 */
function running(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return process.platform === "win32" || /^[^ZX]/.test(processState(pid));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
    throw error;
  }
}

/**
 * Ends what a `hang` run of the stub started, whatever the test's outcome: the installer and the grandchild, the only
 * two processes a `hang` run starts, each by pid, a process already gone no error, and asserts the grandchild is gone,
 * so no test leaves it running.
 *
 * Each is killed by pid, never through the installer's process group: once the run's own kill has ended both, the
 * group can be left holding only the grandchild as a zombie that launchd has not reaped yet, and Darwin answers a
 * group kill that finds only zombies with EPERM rather than ESRCH (`killpg1` in XNU's bsd/kern/kern_sig.c skips
 * `SZOMB` members and returns EPERM when it found none), where a kill of a zombie's own pid succeeds (`kill` there,
 * the POSIX rationale for kill(2)).
 */
async function endHang(pidFile: string): Promise<void> {
  const end = (pid: number) => {
    try {
      process.kill(pid, "SIGKILL");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
    }
  };
  const installer = `${pidFile}.installer`;
  if (fs.existsSync(installer)) end(Number(fs.readFileSync(installer, "utf8")));
  if (!fs.existsSync(pidFile)) return;
  const grandchild = Number(fs.readFileSync(pidFile, "utf8"));
  end(grandchild);
  const deadline = Date.now() + 2000;
  while (running(grandchild) && Date.now() < deadline) await Bun.sleep(20);
  expect(running(grandchild)).toBe(false);
}

describe("whether a process still runs", () => {
  test.skipIf(process.platform === "win32")(
    "one that has ended does not, though its parent has not read its exit",
    async () => {
      const pidFile = path.join(scratch, "unread-grandchild.pid");
      const pending = runInstallerChild(
        { installer: STUB, command: "install", args: ["hang", pidFile], env: {} },
        { deadlineMs: 30_000 },
      );
      try {
        const until = Date.now() + 5000;
        while (!fs.existsSync(pidFile) && Date.now() < until) await Bun.sleep(20);
        const grandchild = Number(fs.readFileSync(pidFile, "utf8"));
        const installer = Number(fs.readFileSync(`${pidFile}.installer`, "utf8"));
        // A stopped parent reads no exit, so the killed grandchild keeps its pid for as long as the test looks.
        process.kill(installer, "SIGSTOP");
        while (!processState(installer).startsWith("T") && Date.now() < until) await Bun.sleep(20);
        expect(running(grandchild)).toBe(true);
        process.kill(grandchild, "SIGKILL");
        const deadline = Date.now() + 2000;
        while (running(grandchild) && Date.now() < deadline) await Bun.sleep(20);
        expect(running(grandchild)).toBe(false);
        expect(processState(grandchild)).toStartWith("Z");
      } finally {
        await endHang(pidFile);
        await pending;
      }
    },
  );
});

describe("the limits", () => {
  test("are the measured ones: a 256 MiB heap, a 120 s deadline and 256 KiB of each stream kept", () => {
    expect([INSTALLER_HEAP_MIB, INSTALLER_DEADLINE_MS, INSTALLER_OUTPUT_CAP]).toEqual([256, 120_000, 256 * 1024]);
  });
});

describe("the installer's environment", () => {
  test("holds PATH, the proxy and CA variables that are set, the bundled directory and TMPDIR, and nothing else", () => {
    const source = {
      PATH: "/usr/bin",
      HTTPS_PROXY: "http://proxy:3128",
      NODE_EXTRA_CA_CERTS: "/etc/ca.pem",
      JWT_SECRET: "a-secret-the-child-must-not-see",
      HOME: "/home/studio",
    };
    expect(installerEnvironment("/app/providers", "/install/.boot-x", source, "linux")).toEqual({
      PATH: "/usr/bin",
      NODE_EXTRA_CA_CERTS: "/etc/ca.pem",
      HTTPS_PROXY: "http://proxy:3128",
      LIBREDB_BUNDLED_PROVIDERS_DIR: "/app/providers",
      TMPDIR: "/install/.boot-x",
    });
  });

  test("each variable passes under the exact name the source holds, the lowercase proxy spellings as their own", () => {
    const source = {
      PATH: "/usr/bin",
      HTTPS_PROXY: "http://upper:3128",
      HTTP_PROXY: "http://upper:1",
      NO_PROXY: "localhost",
      https_proxy: "http://lower:3128",
      http_proxy: "http://lower:1",
      no_proxy: "internal",
      NODE_USE_ENV_PROXY: "1",
      Https_Proxy: "a spelling no tool reads",
      Path: "a second search path only Windows would read",
      UNSET: undefined,
    };
    expect(installerEnvironment("/b", "/t", source, "linux")).toEqual({
      PATH: "/usr/bin",
      HTTPS_PROXY: "http://upper:3128",
      HTTP_PROXY: "http://upper:1",
      NO_PROXY: "localhost",
      https_proxy: "http://lower:3128",
      http_proxy: "http://lower:1",
      no_proxy: "internal",
      NODE_USE_ENV_PROXY: "1",
      LIBREDB_BUNDLED_PROVIDERS_DIR: "/b",
      TMPDIR: "/t",
    });
  });

  test("on Windows the search path passes under the spelling the source holds, such as Path, and a proxy once", () => {
    // A Windows environment holds each name once, in one letter case; its own spelling of the search path is Path.
    const source = { Path: "C:\\Windows\\system32", HTTPS_PROXY: "http://proxy:3128", SystemRoot: "C:\\Windows" };
    expect(installerEnvironment("C:\\b", "C:\\t", source, "win32")).toEqual({
      Path: "C:\\Windows\\system32",
      HTTPS_PROXY: "http://proxy:3128",
      LIBREDB_BUNDLED_PROVIDERS_DIR: "C:\\b",
      TMPDIR: "C:\\t",
    });
  });

  test("reads the server's own environment by default", () => {
    const saved = process.env.NODE_USE_ENV_PROXY;
    try {
      process.env.NODE_USE_ENV_PROXY = "1";
      expect(installerEnvironment("/b", "/t").NODE_USE_ENV_PROXY).toBe("1");
    } finally {
      if (saved === undefined) delete process.env.NODE_USE_ENV_PROXY;
      else process.env.NODE_USE_ENV_PROXY = saved;
    }
  });
});

describe("a run", () => {
  test("runs `<runtime> --max-old-space-size=256 <module> install <arguments>` with exactly the environment given, and answers its exit code and output", async () => {
    process.env.LIBREDB_INSTALLER_CHILD_TEST_MARKER = "the server's";
    let run: InstallerChildRun;
    try {
      run = await runInstallerChild({
        installer: STUB,
        command: "install",
        args: ["echo", "3"],
        env: { ONLY: "this" },
      });
    } finally {
      delete process.env.LIBREDB_INSTALLER_CHILD_TEST_MARKER;
    }
    expect([run.code, run.signal, run.timedOut, run.cancelled]).toEqual([3, null, false, false]);
    const echoed = JSON.parse(run.stdout) as { argv: string[]; env: Record<string, string>; execArgv: string[] };
    expect(echoed.argv).toEqual(["install", "echo", "3"]);
    expect(echoed.env.ONLY).toBe("this");
    // None of the server's own environment, which this marker stands for; a runtime may add variables of its own, as
    // bun's spawn adds PATH on Windows.
    expect(echoed.env.LIBREDB_INSTALLER_CHILD_TEST_MARKER).toBeUndefined();
    expect(echoed.execArgv).toContain(`--max-old-space-size=${INSTALLER_HEAP_MIB}`);
    expect(run.stderr).toBe("stub: a line on stderr\n");
  });

  test("runs the catalog command as `<module> catalog <arguments>`", async () => {
    const run = await runInstallerChild({ installer: STUB, command: "catalog", args: ["echo", "0"], env: {} });
    expect(run.code).toBe(0);
    expect((JSON.parse(run.stdout) as { argv: string[] }).argv).toEqual(["catalog", "echo", "0"]);
  });

  test("keeps only the last 256 KiB of a stream", async () => {
    const run = await runInstallerChild({
      installer: STUB,
      command: "install",
      args: ["flood", String(1024 * 1024)],
      env: {},
    });
    expect(run.code).toBe(0);
    expect(run.stdout.length).toBe(INSTALLER_OUTPUT_CAP);
    expect(run.stdout.endsWith("\n")).toBe(true);
    expect(run.stdout).not.toContain("line 0\n");
  });

  test("a run past its deadline is killed with its process group, its grandchild included, and answered as timed out", async () => {
    const pidFile = path.join(scratch, "grandchild.pid");
    try {
      const started = Date.now();
      const run = await runInstallerChild(
        { installer: STUB, command: "install", args: ["hang", pidFile], env: {} },
        { deadlineMs: 1000 },
      );
      expect(Date.now() - started).toBeLessThan(4000);
      expect([run.code, run.signal, run.timedOut]).toEqual([null, "SIGKILL", true]);
      const grandchild = Number(fs.readFileSync(pidFile, "utf8"));
      const deadline = Date.now() + 2000;
      while (running(grandchild) && Date.now() < deadline) await Bun.sleep(20);
      expect(running(grandchild)).toBe(false);
    } finally {
      await endHang(pidFile);
    }
  });

  test("an installer that exits while a descendant in a group of its own holds its output is answered as timed out at the deadline, and the gone group is no error", () => {
    // In a process of its own under a timeout: before the fix the deadline's group kill threw ESRCH from the timer.
    const probe = Bun.spawnSync([process.execPath, RUNNER, STUB, "1000", "escape", "3"], {
      stdout: "pipe",
      stderr: "pipe",
      timeout: 15_000,
    });
    assertOwnExit(probe, "the runner");
    const output = probe.stdout.toString();
    expect(output, probe.stderr.toString()).toStartWith("RESOLVED ");
    expect(probe.exitCode).toBe(0);
    const run = JSON.parse(output.slice("RESOLVED ".length)) as InstallerChildRun & { elapsedMs: number };
    expect([run.code, run.signal, run.timedOut]).toEqual([0, null, true]);
    // Answered at the deadline, not once the descendant let the output go three seconds in.
    expect(run.elapsedMs).toBeLessThan(2500);
  }, 60_000);

  test("a run whose request's signal aborts is killed with its process group, its grandchild included, and answered as cancelled", async () => {
    const pidFile = path.join(scratch, "cancel-grandchild.pid");
    try {
      const cancel = new AbortController();
      const pending = runInstallerChild(
        { installer: STUB, command: "install", args: ["hang", pidFile], env: {}, signal: cancel.signal },
        { deadlineMs: 30_000 },
      );
      const until = Date.now() + 5000;
      while (!fs.existsSync(pidFile) && Date.now() < until) await Bun.sleep(20);
      const grandchild = Number(fs.readFileSync(pidFile, "utf8"));
      const started = Date.now();
      cancel.abort();
      const run = await pending;
      expect(Date.now() - started).toBeLessThan(4000);
      expect([run.code, run.signal, run.timedOut, run.cancelled]).toEqual([null, "SIGKILL", false, true]);
      const deadline = Date.now() + 2000;
      while (running(grandchild) && Date.now() < deadline) await Bun.sleep(20);
      expect(running(grandchild)).toBe(false);
    } finally {
      await endHang(pidFile);
    }
  });

  test("a signal that aborts once the run has ended signals nothing, and a run with no signal is never cancelled", async () => {
    const cancel = new AbortController();
    const killProcess = mock(() => {});
    const run = await runInstallerChild(
      { installer: STUB, command: "install", args: ["echo", "0"], env: {}, signal: cancel.signal },
      { platform: "linux", killProcess },
    );
    cancel.abort();
    expect([run.code, run.cancelled]).toEqual([0, false]);
    expect(killProcess).not.toHaveBeenCalled();
    const unsignalled = await runInstallerChild({ installer: STUB, command: "install", args: ["echo", "0"], env: {} });
    expect(unsignalled.cancelled).toBe(false);
  });

  test("a runtime that cannot be started is raised", async () => {
    await expect(
      runInstallerChild(
        { installer: STUB, command: "install", args: ["echo", "0"], env: {} },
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
    try {
      const pending = runInstallerChild(
        { installer: STUB, command: "install", args: ["hang", pidFile], env: {} },
        { deadlineMs: 30_000 },
      );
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
    } finally {
      await endHang(pidFile);
    }
  });

  test("kills every run still going, each under a shutdown hook of its own, so a second run does not replace the first's", async () => {
    const pidFiles = ["first", "second"].map((name) => path.join(scratch, `${name}-grandchild.pid`));
    const pending = pidFiles.map((pidFile) =>
      // A deadline of 3 s, so a run the shutdown missed ends at it, answered as timed out, inside the test's time.
      runInstallerChild(
        { installer: STUB, command: "install", args: ["hang", pidFile], env: {} },
        { deadlineMs: 3000 },
      ),
    );
    try {
      const until = Date.now() + 5000;
      while (!pidFiles.every((file) => fs.existsSync(file)) && Date.now() < until) await Bun.sleep(20);
      expect(await runShutdownHooks()).toEqual({ cut: [], failed: [] });
      const runs = await Promise.all(pending);
      expect(runs.map((run) => [run.signal, run.timedOut])).toEqual([
        ["SIGKILL", false],
        ["SIGKILL", false],
      ]);
    } finally {
      for (const pidFile of pidFiles) await endHang(pidFile);
    }
  });

  test("kills the runs of two copies of the module, as Next.js bundles each route handler apart, each under a hook of its own", async () => {
    // Two fresh copies of the module, each with module state of its own, as two route bundles hold.
    const copies = (await Promise.all(
      ["a", "b"].map((copy) => import(`@/lib/provider-install/installer-child?copy=${copy}`)),
    )) as { runInstallerChild: typeof runInstallerChild }[];
    const pidFiles = ["copy-a", "copy-b"].map((name) => path.join(scratch, `${name}-grandchild.pid`));
    const pending = copies.map(({ runInstallerChild: run }, index) =>
      run(
        { installer: STUB, command: "install", args: ["hang", pidFiles[index] as string], env: {} },
        { deadlineMs: 3000 },
      ),
    );
    try {
      const until = Date.now() + 5000;
      while (!pidFiles.every((file) => fs.existsSync(file)) && Date.now() < until) await Bun.sleep(20);
      expect(await runShutdownHooks()).toEqual({ cut: [], failed: [] });
      const runs = await Promise.all(pending);
      expect(runs.map((run) => [run.signal, run.timedOut])).toEqual([
        ["SIGKILL", false],
        ["SIGKILL", false],
      ]);
    } finally {
      for (const pidFile of pidFiles) await endHang(pidFile);
    }
  });

  test("signals nothing once the run has ended, so a reused process group id is never killed", async () => {
    await runInstallerChild({ installer: STUB, command: "install", args: ["echo", "0"], env: {} });
    const kill = spyOn(process, "kill");
    try {
      expect(await runShutdownHooks()).toEqual({ cut: [], failed: [] });
      expect(kill).not.toHaveBeenCalled();
    } finally {
      kill.mockRestore();
    }
  });

  test("a kill the platform refuses for a reason other than a gone group fails the hook, never swallowed", async () => {
    const error = spyOn(logger, "error").mockImplementation(() => {});
    const killProcess = mock(() => {
      throw Object.assign(new Error("kill EPERM"), { code: "EPERM" });
    });
    try {
      // A child that ends by itself, so the refused kill leaves nothing running.
      const run = runInstallerChild(
        { installer: STUB, command: "install", args: ["wait", "1500"], env: {} },
        { deadlineMs: 30_000, platform: "linux", killProcess },
      );
      await Bun.sleep(300);
      const outcome = await runShutdownHooks();
      expect(outcome.cut).toEqual([]);
      expect(outcome.failed).toHaveLength(1);
      expect(outcome.failed[0]).toMatch(/^provider-installer-child-[0-9a-f-]{36}$/);
      expect(error.mock.calls[0]?.[0]).toBe("Shutdown hook failed");
      expect(killProcess).toHaveBeenCalledTimes(1);
      expect((await run).code).toBe(0);
    } finally {
      error.mockRestore();
    }
  });
});

describe("killing an installer, per platform", () => {
  const gone = () => {
    throw Object.assign(new Error("kill ESRCH"), { code: "ESRCH" });
  };

  test("on POSIX its process group is killed, a group already gone is no error, and any other refusal is raised", () => {
    const child = { pid: 4321, kill: mock((_signal?: NodeJS.Signals | number) => true) };
    const killProcess = mock((_pid: number, _signal: NodeJS.Signals) => {});
    killInstaller(child, "linux", killProcess);
    expect(killProcess.mock.calls).toEqual([[-4321, "SIGKILL"]]);
    expect(child.kill).not.toHaveBeenCalled();
    expect(() => killInstaller(child, "darwin", gone)).not.toThrow();
    expect(() =>
      killInstaller(child, "linux", () => {
        throw Object.assign(new Error("kill EPERM"), { code: "EPERM" });
      }),
    ).toThrow("kill EPERM");
  });

  test("on Windows, where the child leads no group, the child alone is killed and no process kill is made", () => {
    const child = { pid: 4321, kill: mock((_signal?: NodeJS.Signals | number) => true) };
    const killProcess = mock((_pid: number, _signal: NodeJS.Signals) => {});
    killInstaller(child, "win32", killProcess);
    expect(child.kill.mock.calls).toEqual([["SIGKILL"]]);
    expect(killProcess).not.toHaveBeenCalled();
  });
});
