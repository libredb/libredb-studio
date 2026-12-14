/**
 * The installer child (src/lib/provider-install/installer-child.ts): the installer module run as a program in a child
 * of its own, with a bounded heap, an environment Studio names (never the server's), the tail of its output kept, and
 * killed with its process group at the deadline. Each case runs the stub installer
 * (tests/fixtures/provider-install-boot/stub-installer.mjs), never the real one, so nothing reaches the registry; the
 * hanging stub runs under a deadline of its own, never in this process.
 */
import { afterAll, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import path from "node:path";
import {
  INSTALLER_DEADLINE_MS,
  INSTALLER_HEAP_MIB,
  INSTALLER_OUTPUT_CAP,
  installerEnvironment,
  runInstallerChild,
} from "@/lib/provider-install/installer-child";
import { removeScratch, scratchDirectory } from "../../../helpers/provider-artifacts";

const STUB = path.resolve(import.meta.dir, "..", "..", "..", "fixtures", "provider-install-boot", "stub-installer.mjs");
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
      expect(Object.keys(installerEnvironment("/b", "/t")).sort()).toEqual([
        "HTTPS_PROXY",
        "HTTP_PROXY",
        "LIBREDB_BUNDLED_PROVIDERS_DIR",
        "NODE_EXTRA_CA_CERTS",
        "NODE_USE_ENV_PROXY",
        "NO_PROXY",
        "PATH",
        "TMPDIR",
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

  test("a runtime that cannot be started is raised", async () => {
    await expect(
      runInstallerChild(
        { installer: STUB, args: ["echo", "0"], env: {} },
        { runtime: path.join(scratch, "no-such-runtime") },
      ),
    ).rejects.toThrow("ENOENT");
  });
});
