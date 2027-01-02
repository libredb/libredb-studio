/**
 * The replica's report (src/lib/provider-install/replica-report.ts): one row per host name in the store, written behind
 * the start from the boot install's outcome and the choice of the engines in use, rewritten every 60 s with a new
 * `seenAt`, the rows not seen for 24 hours pruned after the first write, and the timer stopped at shutdown. Each case
 * runs against a fake store and an injected timer.
 */
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { logger } from "@/lib/logger";
import { type EngineChoice, forgetEngineChoice, recordEngineChoice } from "@/lib/provider-host/engine-choice";
import {
  forgetProviderInstallOutcome,
  type ProviderInstallOutcome,
  recordProviderInstallOutcome,
} from "@/lib/provider-install/install-outcome";
import {
  REPLICA_PRUNE_AFTER_MS,
  REPLICA_REPORT_INTERVAL_MS,
  replicaFailure,
  replicaRow,
  type ReplicaReportDependencies,
  startProviderReplicaReports,
} from "@/lib/provider-install/replica-report";
import { resetShutdownHooks, runShutdownHooks } from "@/lib/shutdown";
import type { StoredReplica } from "@/lib/storage/types";

const DIGEST = "a".repeat(64);
const BOOTED = "2026-12-15T10:00:00.000Z";

let logs: { info: ReturnType<typeof spyOn>; warn: ReturnType<typeof spyOn>; error: ReturnType<typeof spyOn> };

beforeEach(() => {
  forgetProviderInstallOutcome();
  forgetEngineChoice();
  resetShutdownHooks();
  logs = {
    info: spyOn(logger, "info").mockImplementation(() => {}),
    warn: spyOn(logger, "warn").mockImplementation(() => {}),
    error: spyOn(logger, "error").mockImplementation(() => {}),
  };
});

afterEach(() => {
  logs.info.mockRestore();
  logs.warn.mockRestore();
  logs.error.mockRestore();
  forgetProviderInstallOutcome();
  forgetEngineChoice();
  resetShutdownHooks();
});

/** A fake store whose writes fail while `failing.on` is true, and an injected timer that runs only when asked. */
function harness(failing = { on: false }, pruned = 2) {
  const rows: StoredReplica[] = [];
  const prunes: string[] = [];
  /** What the store does, in order, and the wait each of its calls makes first. */
  const calls: string[] = [];
  const gate: { held: Promise<void> | null } = { held: null };
  const timer: { every?: number; tick?: () => Promise<void>; stopped: boolean } = { stopped: false };
  let clock = Date.parse(BOOTED) + 5000;
  const deps: ReplicaReportDependencies = {
    store: async () => ({
      async reportReplica(row: StoredReplica) {
        calls.push(row.state);
        if (gate.held !== null) await gate.held;
        if (failing.on) throw new Error("store down");
        rows.push(row);
      },
      async pruneReplicas(seenBefore: string) {
        calls.push("prune");
        if (gate.held !== null) await gate.held;
        if (failing.on) throw new Error("store down");
        prunes.push(seenBefore);
        return pruned;
      },
    }),
    hostname: () => "studio-7d9f-abcde",
    now: () => new Date(clock),
    every: (ms, tick) => {
      timer.every = ms;
      timer.tick = tick;
      return () => {
        timer.stopped = true;
      };
    },
  };
  return { rows, prunes, calls, gate, timer, deps, advance: (ms: number) => (clock += ms) };
}

/** Lets everything go on that waits for no timer. */
const settled = () => new Promise<void>((go) => void setImmediate(go));

/** The row of `outcome` where nobody chose engines. */
const rowOf = (
  outcome: ProviderInstallOutcome | null,
  replica: string,
  seenAt: string,
  choice: EngineChoice | null = null,
) => replicaRow({ outcome, choice, bootedAt: BOOTED }, replica, seenAt);

describe("the row", () => {
  test("serving a set: its version and digest, no detail", () => {
    const outcome: ProviderInstallOutcome = {
      bootedAt: BOOTED,
      served: { version: 3, digest: DIGEST, directory: "/i/set-a" },
      applied: { version: 3, digest: DIGEST },
      failure: null,
    };
    expect(rowOf(outcome, "h", "2026-12-15T10:01:00.000Z")).toEqual({
      replica: "h",
      runningVersion: 3,
      runningDigest: DIGEST,
      state: "serving",
      detail: null,
      bootedAt: BOOTED,
      seenAt: "2026-12-15T10:01:00.000Z",
    });
  });

  test("install-failed: no set served, and the detail names the failed digest, each rule and sentence, and the bundled packages served", () => {
    const failure = { failedDigest: DIGEST, refusals: [{ rule: "install-timeout", sentence: "late" }] };
    const row = rowOf({ bootedAt: BOOTED, served: null, applied: null, failure }, "h", BOOTED);
    expect([row.state, row.runningVersion, row.runningDigest]).toEqual(["install-failed", null, null]);
    expect(JSON.parse(row.detail as string)).toEqual({
      failedDigest: DIGEST,
      refusals: [{ rule: "install-timeout", sentence: "late" }],
      serving: "bundled",
    });
  });
});

describe("the row of a server that runs no installer", () => {
  const STORED = {
    source: "stored",
    version: 5,
    digest: DIGEST,
    types: ["acmeone"],
    newEngines: [],
    absent: [],
  } as const;
  const row = (choice: EngineChoice) => rowOf(null, "h", BOOTED, choice);
  const serving = { replica: "h", state: "serving", detail: null, bootedAt: BOOTED, seenAt: BOOTED };

  test("names the version of the choice it follows, and none where nobody chose", () => {
    expect(row(STORED)).toEqual({ ...serving, runningVersion: 5, runningDigest: DIGEST } as never);
    expect(row({ source: "none" })).toEqual({ ...serving, runningVersion: null, runningDigest: null } as never);
  });

  test("states a store that did not answer and a version that cannot be read as a failed install does, each with its rule", () => {
    const sentence = "the server store could not be read in 35 s, over 1 attempt: it did not answer";
    const refusals = [
      { rule: "set-shape", sentence: "stored set version 5 at /choice: too-few" },
      { rule: "set-digest", sentence: "stored set version 5 at /: value-not-allowed" },
    ];
    const silent = row({ source: "store-unreadable", sentence, attempts: 1 });
    const damaged = row({ source: "choice-unreadable", version: 5, digest: DIGEST, refusals });
    const unread = row({ source: "choice-unreadable", version: 5, digest: null, refusals });
    for (const each of [silent, damaged, unread]) {
      expect([each.state, each.runningVersion, each.runningDigest]).toEqual(["install-failed", null, null]);
      expect(JSON.parse(each.detail as string).serving).toBe("bundled");
    }
    expect(replicaFailure(silent)).toEqual({
      failedDigest: null,
      refusals: [{ rule: "install-store-unreadable", sentence }],
    });
    expect(replicaFailure(damaged)).toEqual({ failedDigest: DIGEST, refusals });
    expect(replicaFailure(unread)).toEqual({ failedDigest: null, refusals });
  });

  test("with the installer on the row says what the installer applied, whatever decided the engines", () => {
    const applied = { version: 6, digest: "b".repeat(64) };
    const outcome: ProviderInstallOutcome = {
      bootedAt: "2026-12-15T09:59:00.000Z",
      served: null,
      applied,
      failure: null,
    };
    for (const choice of [STORED, { source: "variable", types: ["acmeone"], unknown: [] }] as const) {
      const read = rowOf(outcome, "h", BOOTED, choice);
      expect([read.runningVersion, read.runningDigest, read.state]).toEqual([6, applied.digest, "serving"]);
      expect(read.bootedAt).toBe(outcome.bootedAt);
    }
    const failure = { failedDigest: DIGEST, refusals: [{ rule: "install-timeout", sentence: "late" }] };
    const failed = rowOf({ bootedAt: BOOTED, served: null, applied: null, failure }, "h", BOOTED, STORED);
    expect([failed.runningVersion, failed.runningDigest, failed.state]).toEqual([null, null, "install-failed"]);
    expect(replicaFailure(failed)).toEqual(failure);
  });
});

describe("the row's failure, read back", () => {
  const failure = { failedDigest: DIGEST, refusals: [{ rule: "install-timeout", sentence: "late" }] };

  test("reads back what the writer wrote: the failure of an install-failed row, null for a serving one", () => {
    expect(replicaFailure(rowOf({ bootedAt: BOOTED, served: null, applied: null, failure }, "h", BOOTED))).toEqual(
      failure,
    );
    const unread = rowOf(
      { bootedAt: BOOTED, served: null, applied: null, failure: { failedDigest: null, refusals: [] } },
      "h",
      BOOTED,
    );
    expect(replicaFailure(unread)).toEqual({ failedDigest: null, refusals: [] });
    const serving = rowOf({ bootedAt: BOOTED, served: null, applied: null, failure: null }, "h", BOOTED);
    expect(replicaFailure(serving)).toBeNull();
    expect(replicaFailure({ ...serving, state: "stopped" })).toBeNull();
  });

  test("a row whose state and detail disagree, or whose detail is not the writer's form, is raised naming the replica", () => {
    const row = rowOf({ bootedAt: BOOTED, served: null, applied: null, failure }, "studio-0", BOOTED);
    const refused = [
      { ...row, detail: null },
      { ...row, state: "serving" as const },
      { ...row, detail: "not json" },
      { ...row, detail: JSON.stringify({ ...failure, serving: "set" }) },
      { ...row, detail: JSON.stringify({ ...failure, serving: "bundled", extra: 1 }) },
      { ...row, detail: JSON.stringify({ failedDigest: 1, refusals: [], serving: "bundled" }) },
      { ...row, detail: JSON.stringify({ failedDigest: null, refusals: {}, serving: "bundled" }) },
      { ...row, detail: JSON.stringify({ failedDigest: null, refusals: [{ rule: "r" }], serving: "bundled" }) },
      {
        ...row,
        detail: JSON.stringify({ failedDigest: null, refusals: [{ rule: "r", sentence: 2 }], serving: "bundled" }),
      },
      { ...row, detail: JSON.stringify([]) },
      // A stopped row holds no detail: what a stopped replica served is answered by no one.
      { ...row, state: "stopped" as const },
    ];
    for (const bad of refused) expect(() => replicaFailure(bad)).toThrow("studio-0");
  });
});

describe("the reports", () => {
  const SILENT = { source: "store-unreadable", sentence: "down", attempts: 1 } as const;

  test("starting them waits for no store: a store that never answers holds only what runs behind the start", async () => {
    recordEngineChoice({ source: "none" });
    const h = harness();
    h.gate.held = new Promise(() => {});
    expect(startProviderReplicaReports(h.deps)).toBeUndefined();
    expect(h.timer.every).toBe(REPLICA_REPORT_INTERVAL_MS);
    await settled();
    expect([h.calls, h.rows]).toEqual([["serving"], []]);
  });

  test("the first write comes before the prune, and a tick that finds either still out is skipped", async () => {
    recordEngineChoice({ source: "none" });
    const h = harness();
    let release = () => {};
    const hold = () => {
      h.gate.held = new Promise<void>((resolve) => void (release = resolve));
    };
    hold();
    startProviderReplicaReports(h.deps);
    await settled();
    await h.timer.tick?.();
    expect(h.calls).toEqual(["serving"]);
    const first = release;
    hold();
    first();
    await settled();
    await h.timer.tick?.();
    expect(h.calls).toEqual(["serving", "prune"]);
    h.gate.held = null;
    release();
    await settled();
    await h.timer.tick?.();
    expect(h.calls).toEqual(["serving", "prune", "serving"]);
  });

  test("after a store that did not answer the start writes and prunes nothing, and the timer writes the row", async () => {
    const failure = { failedDigest: null, refusals: [{ rule: "install-store-unreadable", sentence: "down" }] };
    const starts: readonly (() => void)[] = [
      () => recordEngineChoice(SILENT),
      // The installer asked the same store, where the variable decides the engines.
      () => {
        recordEngineChoice({ source: "variable", types: ["acmeone"], unknown: [] });
        recordProviderInstallOutcome({ bootedAt: BOOTED, served: null, applied: null, failure });
      },
    ];
    for (const record of starts) {
      forgetProviderInstallOutcome();
      record();
      const h = harness();
      startProviderReplicaReports(h.deps);
      // oxlint-disable-next-line no-await-in-loop -- one start after the other.
      await settled();
      expect(h.calls).toEqual([]);
      // oxlint-disable-next-line no-await-in-loop -- as above.
      await h.timer.tick?.();
      expect(h.calls).toEqual(["install-failed"]);
      expect(replicaFailure(h.rows[0] as StoredReplica)).toEqual(failure);
    }
  });

  test("without the installer the row was booted when the reports began", async () => {
    recordEngineChoice({ source: "none" });
    const h = harness();
    startProviderReplicaReports(h.deps);
    h.advance(60_000);
    await settled();
    await h.timer.tick?.();
    expect(h.rows.map(({ bootedAt }) => bootedAt)).toEqual(["2026-12-15T10:00:05.000Z", "2026-12-15T10:00:05.000Z"]);
  });

  test("the shutdown waits for the first write and its prune before it writes the row as stopped", async () => {
    recordEngineChoice({ source: "none" });
    const h = harness();
    let release = () => {};
    h.gate.held = new Promise<void>((resolve) => void (release = resolve));
    startProviderReplicaReports(h.deps);
    await settled();
    const shutdown = runShutdownHooks();
    await settled();
    expect([h.calls, h.timer.stopped]).toEqual([["serving"], true]);
    h.gate.held = null;
    release();
    await shutdown;
    expect(h.calls).toEqual(["serving", "prune", "stopped"]);
  });

  test("behind the start the row is written, rows unseen for 24 hours are pruned, and a timer of 60 s rewrites it with a new seenAt, read afresh", async () => {
    recordProviderInstallOutcome({
      bootedAt: BOOTED,
      served: { version: 1, digest: DIGEST, directory: "/x" },
      applied: { version: 1, digest: DIGEST },
      failure: null,
    });
    const h = harness();
    startProviderReplicaReports(h.deps);
    await settled();
    expect(h.rows.map((row) => [row.replica, row.state, row.runningVersion, row.seenAt])).toEqual([
      ["studio-7d9f-abcde", "serving", 1, "2026-12-15T10:00:05.000Z"],
    ]);
    expect(h.prunes).toEqual([new Date(Date.parse("2026-12-15T10:00:05.000Z") - REPLICA_PRUNE_AFTER_MS).toISOString()]);
    expect([REPLICA_REPORT_INTERVAL_MS, REPLICA_PRUNE_AFTER_MS]).toEqual([60_000, 24 * 60 * 60 * 1000]);
    expect(h.timer.every).toBe(60_000);
    // Boot admission may change the outcome after the install (an adopted set refused), and each report reads it afresh.
    recordProviderInstallOutcome({
      bootedAt: BOOTED,
      served: null,
      applied: null,
      failure: { failedDigest: DIGEST, refusals: [] },
    });
    h.advance(60_000);
    await h.timer.tick?.();
    expect(h.rows.at(-1)).toMatchObject({
      state: "install-failed",
      runningVersion: null,
      seenAt: "2026-12-15T10:01:05.000Z",
    });
    expect(logs.info.mock.calls).toContainEqual([
      "Rows of replicas not seen for 24 hours are pruned",
      { route: "provider-replica", pruned: 2 },
    ]);
  });

  test("where no row was old enough to prune, the start logs nothing of it", async () => {
    const h = harness({ on: false }, 0);
    startProviderReplicaReports(h.deps);
    await settled();
    expect(h.prunes.length).toBe(1);
    expect(logs.info).not.toHaveBeenCalled();
  });

  test("a store that fails at boot is logged at error and the timer still starts; a failing tick warns once per run of failures and says when it recovers", async () => {
    recordProviderInstallOutcome({ bootedAt: BOOTED, served: null, applied: null, failure: null });
    const failing = { on: true };
    const h = harness(failing);
    startProviderReplicaReports(h.deps);
    await settled();
    expect(logs.error.mock.calls.map(([message]: unknown[]) => message)).toEqual([
      "The replica's report could not be written to the server store; the next report, in 60 s, tries again",
      "Rows of replicas not seen for 24 hours could not be pruned",
    ]);
    await h.timer.tick?.();
    await h.timer.tick?.();
    expect(logs.warn.mock.calls.map(([message]: unknown[]) => message)).toEqual([
      "The replica's report could not be written to the server store; the next report, in 60 s, tries again",
    ]);
    failing.on = false;
    await h.timer.tick?.();
    await h.timer.tick?.();
    expect(h.rows.length).toBe(2);
    expect(
      logs.info.mock.calls.filter(([message]: unknown[]) => message === "The replica's report is written again"),
    ).toEqual([["The replica's report is written again", { route: "provider-replica" }]]);
    failing.on = true;
    await h.timer.tick?.();
    expect(logs.warn.mock.calls.length).toBe(2);
  });

  test("the shutdown hooks stop the timer and mark the row stopped, keeping what it ran, seen at the shutdown", async () => {
    recordProviderInstallOutcome({
      bootedAt: BOOTED,
      served: { version: 2, digest: DIGEST, directory: "/x" },
      applied: { version: 2, digest: DIGEST },
      failure: null,
    });
    const h = harness();
    startProviderReplicaReports(h.deps);
    await settled();
    expect(h.timer.stopped).toBe(false);
    h.advance(30_000);
    await runShutdownHooks();
    expect(h.timer.stopped).toBe(true);
    expect(h.rows).toEqual([
      expect.objectContaining({ state: "serving" }),
      {
        replica: "studio-7d9f-abcde",
        runningVersion: 2,
        runningDigest: DIGEST,
        state: "stopped",
        detail: null,
        bootedAt: BOOTED,
        seenAt: "2026-12-15T10:00:35.000Z",
      },
    ]);
  });

  test("a replica whose boot install failed stops with no detail, so its stopped row reads back as no failure", async () => {
    recordProviderInstallOutcome({
      bootedAt: BOOTED,
      served: null,
      applied: null,
      failure: { failedDigest: DIGEST, refusals: [{ rule: "install-timeout", sentence: "late" }] },
    });
    const h = harness();
    startProviderReplicaReports(h.deps);
    await settled();
    await runShutdownHooks();
    const stopped = h.rows.at(-1) as StoredReplica;
    expect([stopped.state, stopped.detail]).toEqual(["stopped", null]);
    expect(replicaFailure(stopped)).toBeNull();
  });

  test("a report still being written when the server stops lands before the stopped row, never after it", async () => {
    recordProviderInstallOutcome({ bootedAt: BOOTED, served: null, applied: null, failure: null });
    const h = harness();
    const writes: string[] = [];
    const gate: { held: Promise<void> | null } = { held: null };
    const base = h.deps.store;
    h.deps = {
      ...h.deps,
      store: async () => {
        const store = await base();
        return {
          ...store,
          async reportReplica(row: StoredReplica) {
            if (row.state === "serving" && gate.held !== null) await gate.held;
            writes.push(row.state);
            await store.reportReplica(row);
          },
        };
      },
    };
    startProviderReplicaReports(h.deps);
    await settled();
    let release = () => {};
    gate.held = new Promise<void>((resolve) => {
      release = resolve;
    });
    writes.length = 0;
    const tick = h.timer.tick?.();
    const shutdown = runShutdownHooks();
    await Promise.resolve();
    release();
    await Promise.all([tick, shutdown]);
    expect(writes).toEqual(["serving", "stopped"]);
  });

  test("a stopped row the store refuses is logged at error, and the shutdown goes on", async () => {
    recordProviderInstallOutcome({ bootedAt: BOOTED, served: null, applied: null, failure: null });
    const failing = { on: false };
    const h = harness(failing);
    startProviderReplicaReports(h.deps);
    await settled();
    failing.on = true;
    const outcome = await runShutdownHooks();
    expect(outcome).toEqual({ cut: [], failed: [] });
    expect(logs.error.mock.calls.map(([message]: unknown[]) => message)).toEqual([
      "The replica's stopped row could not be written to the server store; the rollout view counts this replica until it is ten minutes unseen",
    ]);
  });
});
