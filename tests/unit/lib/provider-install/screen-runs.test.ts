/**
 * The install screen's installer children (src/lib/provider-install/screen-runs.ts): the catalog read, cached per
 * replica for five minutes and shared by concurrent readers, and the trial of a planned set, one at a time per replica.
 * Each runs in a scratch directory of this replica's install directory that is removed after the run, with the
 * installer's own environment, never the server's. A fake runner stands in for the child and writes the report the
 * installer would; nothing is spawned.
 */
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import path from "node:path";
import type { ProviderInstallConfig } from "@/lib/provider-install/boot-install";
import type { InstallerChildRequest, InstallerChildRun } from "@/lib/provider-install/installer-child";
import { CATALOG_REPORT_SCHEMA, INSTALL_REPORT_SCHEMA } from "@/lib/provider-install/report";
import {
  CATALOG_CACHE_MS,
  forgetScreenRuns,
  readCatalog,
  runTrial,
  type ScreenRunDependencies,
} from "@/lib/provider-install/screen-runs";
import { removeScratch, scratchDirectory } from "../../../helpers/provider-artifacts";

const scratch = scratchDirectory("libredb-screen-runs-");
const REPLICA = "studio-0";
const INTEGRITY = `sha512-${"A".repeat(86)}==`;
let config: ProviderInstallConfig;
let counter = 0;

beforeEach(() => {
  counter += 1;
  const directory = path.join(scratch, `install-${counter}`);
  fs.mkdirSync(path.join(directory, REPLICA), { recursive: true });
  config = { directory, grantsFile: null, installer: "/opt/installer.mjs", bundledDirectory: "/app/providers" };
  forgetScreenRuns();
});

afterEach(() => {
  forgetScreenRuns();
});

afterAll(() => {
  removeScratch(scratch);
});

function catalogReport(outcome = "read") {
  return {
    schema: CATALOG_REPORT_SCHEMA,
    outcome,
    catalog: outcome === "read" ? { version: "1.3.1", sequence: 15, integrity: INTEGRITY } : null,
    rows: [],
    refusals:
      outcome === "read"
        ? []
        : [{ rule: "install-registry", subject: "https://registry.npmjs.org/x", sentence: "HTTP 503" }],
    timing: { startedAt: "2026-12-15T00:00:00.000Z", durationMs: 1 },
  };
}

function trialReport(outcome = "would-write") {
  return {
    schema: INSTALL_REPORT_SCHEMA,
    mode: "trial",
    outcome,
    set: "/s",
    out: "/o",
    setDigest: `sha256:${"0".repeat(64)}`,
    catalog: { pinned: null, newest: null },
    packages: [],
    refusals: outcome === "would-write" ? [] : [{ rule: "install-native", subject: "x", sentence: "y" }],
    timing: { startedAt: "2026-12-15T00:00:00.000Z", durationMs: 8000, admissionMs: 100 },
  };
}

const flag = (request: InstallerChildRequest, name: string) => request.args[request.args.indexOf(name) + 1] as string;

/** Dependencies whose runner writes `report` (or nothing, or a deadline) and records each request and set it saw. */
function deps(answer: (request: InstallerChildRequest) => { report?: unknown; run?: Partial<InstallerChildRun> }) {
  const requests: InstallerChildRequest[] = [];
  const sets: string[] = [];
  let now = new Date("2026-12-15T10:00:00.000Z");
  const value: ScreenRunDependencies & { advance(ms: number): void } = {
    runInstaller: async (request) => {
      requests.push(request);
      if (request.command === "install") sets.push(fs.readFileSync(flag(request, "--set"), "utf8"));
      const { report, run } = answer(request);
      if (report !== undefined) fs.writeFileSync(flag(request, "--report"), JSON.stringify(report));
      return { code: 0, signal: null, timedOut: false, cancelled: false, stdout: "", stderr: "", ...run };
    },
    now: () => now,
    replica: () => REPLICA,
    advance(ms) {
      now = new Date(now.getTime() + ms);
    },
  };
  return { value, requests, sets };
}

describe("readCatalog", () => {
  test("runs the catalog command in a scratch directory of this replica's, with the installer's environment, and removes it", async () => {
    const { value, requests } = deps(() => ({ report: catalogReport() }));
    const read = await readCatalog(config, value);
    expect(read).toMatchObject({ ok: true, readAt: "2026-12-15T10:00:00.000Z" });
    const [request] = requests as [InstallerChildRequest];
    expect([request.installer, request.command]).toEqual(["/opt/installer.mjs", "catalog"]);
    const report = flag(request, "--report");
    expect(path.dirname(path.dirname(report))).toBe(path.join(config.directory, REPLICA));
    expect(path.basename(path.dirname(report)).startsWith(".catalog-")).toBe(true);
    expect(request.env.LIBREDB_BUNDLED_PROVIDERS_DIR).toBe("/app/providers");
    expect(request.env.JWT_SECRET).toBeUndefined();
    expect(fs.readdirSync(path.join(config.directory, REPLICA))).toEqual([]);
  });

  test("a read is kept five minutes, concurrent readers share one run, and a stale read runs again", async () => {
    const { value, requests } = deps(() => ({ report: catalogReport() }));
    const [first, second] = await Promise.all([readCatalog(config, value), readCatalog(config, value)]);
    expect(second).toBe(first);
    value.advance(CATALOG_CACHE_MS - 1);
    await readCatalog(config, value);
    expect(requests.length).toBe(1);
    value.advance(1);
    await readCatalog(config, value);
    expect(requests.length).toBe(2);
  });

  test("a failed read is answered with its status, reason and refusals, and never kept", async () => {
    const failed = deps(() => ({ report: catalogReport("registry-failed"), run: { code: 3 } }));
    expect(await readCatalog(config, failed.value)).toEqual({
      ok: false,
      status: 502,
      reason: "catalog-registry-failed",
      refusals: [{ rule: "install-registry", subject: "https://registry.npmjs.org/x", sentence: "HTTP 503" }],
    });
    await readCatalog(config, failed.value);
    expect(failed.requests.length).toBe(2);
    const slow = deps(() => ({ run: { code: null, signal: "SIGKILL", timedOut: true } }));
    expect(await readCatalog(config, slow.value)).toEqual({
      ok: false,
      status: 504,
      reason: "catalog-timeout",
      refusals: [],
    });
    const silent = deps(() => ({ run: { code: 2 } }));
    expect(await readCatalog(config, silent.value)).toEqual({
      ok: false,
      status: 502,
      reason: "catalog-report-missing",
      refusals: [],
    });
    const garbled = deps((request) => {
      fs.writeFileSync(flag(request, "--report"), "{");
      return {};
    });
    expect(await readCatalog(config, garbled.value)).toMatchObject({ ok: false, reason: "catalog-report-missing" });
  });
});

describe("runTrial", () => {
  test("runs install --trial of the document into a scratch directory, with --grants when set, and removes it", async () => {
    const { value, requests, sets } = deps(() => ({ report: trialReport() }));
    const grantsConfig = { ...config, grantsFile: "/etc/grants.json" };
    const run = await runTrial(grantsConfig, '{"set":1}\n', value);
    expect(run.kind === "report" ? run.report.outcome : run.kind).toBe("would-write");
    const [request] = requests as [InstallerChildRequest];
    const setFile = flag(request, "--set");
    const scratchDir = path.dirname(setFile);
    expect(path.dirname(scratchDir)).toBe(path.join(config.directory, REPLICA));
    expect(path.basename(scratchDir).startsWith(".plan-")).toBe(true);
    expect(request.command).toBe("install");
    expect(request.args).toEqual([
      "--trial",
      "--set",
      setFile,
      "--out",
      path.join(scratchDir, "set"),
      "--report",
      path.join(scratchDir, "report.json"),
      "--grants",
      "/etc/grants.json",
    ]);
    expect(sets).toEqual(['{"set":1}\n']);
    expect(request.env.TMPDIR).toBe(path.join(scratchDir, "tmp"));
    expect(fs.existsSync(scratchDir)).toBe(false);
  });

  test("one trial at a time per replica: a second while one runs is busy, and the next after it runs", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { value, requests } = deps(() => ({ report: trialReport() }));
    const slow = {
      ...value,
      runInstaller: async (request: InstallerChildRequest) => {
        await gate;
        return value.runInstaller(request);
      },
    };
    const first = runTrial(config, "{}", slow);
    expect(await runTrial(config, "{}", slow)).toEqual({ kind: "busy" });
    release();
    expect((await first).kind).toBe("report");
    expect((await runTrial(config, "{}", value)).kind).toBe("report");
    expect(requests.length).toBe(2);
  });

  test("the request's signal goes to the child; a run it cancelled is cancelled, and a signal aborted before the trial runs no child", async () => {
    const cancel = new AbortController();
    const cancelled = deps(() => ({ run: { code: null, signal: "SIGKILL", cancelled: true } }));
    expect(await runTrial(config, "{}", cancelled.value, cancel.signal)).toEqual({ kind: "cancelled" });
    expect(cancelled.requests[0]?.signal).toBe(cancel.signal);
    cancel.abort();
    const never = deps(() => ({ report: trialReport() }));
    expect(await runTrial(config, "{}", never.value, cancel.signal)).toEqual({ kind: "cancelled" });
    expect(never.requests).toEqual([]);
    expect(fs.readdirSync(path.join(config.directory, REPLICA))).toEqual([]);
    expect((await runTrial(config, "{}", never.value)).kind).toBe("report");
  });

  test("a deadline is a timeout, a missing or unreadable report names the exit, and a thrown run frees the replica", async () => {
    const slow = deps(() => ({ run: { code: null, signal: "SIGKILL", timedOut: true } }));
    expect(await runTrial(config, "{}", slow.value)).toEqual({ kind: "timeout" });
    const silent = deps(() => ({ run: { code: 2, stderr: "Error: no admission\n" } }));
    expect(await runTrial(config, "{}", silent.value)).toEqual({
      kind: "no-report",
      ended: "exit code 2",
      stderr: "Error: no admission\n",
    });
    const garbled = deps((request) => {
      fs.writeFileSync(flag(request, "--report"), "{");
      return { run: { code: null, signal: "SIGTERM" } };
    });
    expect(await runTrial(config, "{}", garbled.value)).toEqual({
      kind: "no-report",
      ended: "signal SIGTERM",
      stderr: "",
    });
    const broken = deps(() => {
      throw new Error("spawn ENOENT");
    });
    await expect(runTrial(config, "{}", broken.value)).rejects.toThrow("spawn ENOENT");
    expect((await runTrial(config, "{}", deps(() => ({ report: trialReport() })).value)).kind).toBe("report");
  });
});
