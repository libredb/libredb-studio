import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { LocalWorld } from "@workflow/world-local";
import { logger } from "@/lib/logger";
import { agentResumeSweepIntervalMs, agentStaleRunAfterMs } from "@/lib/agent/config";
import { AgentRunService } from "@/lib/agent/run-service";
import { AGENT_RUN_INDEX_STREAM, AgentRunStore, AgentRunStoreError, ledgerStreamName } from "@/lib/agent/run-store";
import {
  isStaleRun,
  listLocalAgentRunIds,
  runResumeSweepOnce,
  startAgentResumeSweep,
  sweepOnce,
  sweepStaleRuns,
} from "@/lib/agent/resume-sweep";
import { ExecutionArtifactStore } from "@/lib/db/operations/artifacts";
import { ExecutionBudgetTracker } from "@/lib/db/operations/budgets";
import type { QueryResult } from "@/lib/types";
import { ledgerFolder, localWorldAt, releaseLedgerFolders } from "../../../helpers/local-world";
import { NOTHING_FOR_THE_AGENT, settingsChecks, useStoredSettings } from "../../../helpers/stored-settings";

const RUNS = { available: true, ledgerVerified: false } as const;

const ACTOR = { sessionId: "sess_1", role: "admin" } as const;

const START_INPUT = {
  mode: "agent",
  actor: ACTOR,
  connectionId: "conn_1",
  objective: "Why is the orders report slow?",
} as const;

function freshDataDir(): string {
  return ledgerFolder("agent-resume-sweep-");
}

function fakeClock(startAt = 1_700_000_000_000): { read: () => number; set: (value: number) => void } {
  let current = startAt;
  return {
    read: () => current,
    set: (value: number) => {
      current = value;
    },
  };
}

function harness(clock?: () => number): { service: AgentRunService; dataDir: string; world: LocalWorld } {
  const dataDir = freshDataDir();
  const world = localWorldAt(dataDir);
  const store = new AgentRunStore({ world, clock });
  const tracker = new ExecutionBudgetTracker();
  const artifacts = new ExecutionArtifactStore<QueryResult>({ ttlMs: 60_000, maxArtifacts: 20 });
  return { service: new AgentRunService({ store, resources: { tracker, artifacts }, clock }), dataDir, world };
}

afterEach(async () => {
  expect(await releaseLedgerFolders()).toEqual([]);
});

describe("isStaleRun", () => {
  test("only a running run whose ledger activity is old enough is stale", async () => {
    const clock = fakeClock();
    const h = harness(clock.read);
    const { runId } = await h.service.start(START_INPUT);

    const queued = await h.service.status(runId);
    expect(isStaleRun(queued!, clock.read(), 60_000)).toBe(false);

    await h.service.markRunning(runId);
    const running = await h.service.status(runId);
    expect(isStaleRun(running!, clock.read(), 60_000)).toBe(false);

    clock.set(clock.read() + 60_001);
    expect(isStaleRun(running!, clock.read(), 60_000)).toBe(true);
  });
});

describe("listLocalAgentRunIds", () => {
  const WORLD_ENV = ["WORKFLOW_TARGET_WORLD", "VERCEL_DEPLOYMENT_ID"] as const;

  async function withWorldTarget(target: string | undefined, body: () => Promise<void>): Promise<void> {
    const saved = WORLD_ENV.map((key) => [key, process.env[key]] as const);
    for (const key of WORLD_ENV) delete process.env[key];
    if (target !== undefined) process.env.WORKFLOW_TARGET_WORLD = target;
    try {
      await body();
    } finally {
      for (const [key, value] of saved) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  }

  test("a real local world's runs are discoverable through the store's run index", async () => {
    const h = harness();
    const first = await h.service.start(START_INPUT);
    const second = await h.service.start({ ...START_INPUT, objective: "And the invoices report?" });

    await withWorldTarget(undefined, async () => {
      expect(await listLocalAgentRunIds(h.service)).toEqual([first.runId, second.runId]);
    });
  });

  test("lists nothing on the world-postgres backend, which the sweep does not cover", async () => {
    const h = harness();
    await h.service.start(START_INPUT);

    await withWorldTarget("@workflow/world-postgres", async () => {
      expect(await listLocalAgentRunIds(h.service)).toEqual([]);
    });
  });

  test("an index entry whose run has no ledger is skipped by the sweep, and the run beside it is driven", async () => {
    const clock = fakeClock();
    const h = harness(clock.read);
    // What a crash between the index line and the header leaves behind.
    await h.world.streams.write("arun_ghost", AGENT_RUN_INDEX_STREAM, "arun_ghost\n");
    const { runId } = await h.service.start(START_INPUT);
    await h.service.markRunning(runId);
    clock.set(clock.read() + 60_001);

    const driven: string[] = [];
    await withWorldTarget(undefined, async () => {
      const outcome = await sweepOnce({
        service: h.service,
        drive: async (id) => {
          driven.push(id);
        },
        now: clock.read,
        staleAfterMs: 60_000,
      });
      expect(outcome).toEqual({ claimed: 1, skipped: 0, unavailable: 0 });
    });
    expect(driven).toEqual([runId]);
  });
});

describe("sweepStaleRuns", () => {
  test("drives a stale running run through the drive's own claim", async () => {
    const clock = fakeClock();
    const h = harness(clock.read);
    const { runId } = await h.service.start(START_INPUT);
    await h.service.markRunning(runId);
    clock.set(clock.read() + 60_001);

    const driven: string[] = [];
    const outcome = await sweepStaleRuns({
      service: h.service,
      // The real drive claims before it steps (`runInvestigation`), so the mock
      // does too: the sweep must NOT hold a claim of its own, or this refuses.
      drive: async (id) => {
        await h.service.claimDrive(id);
        try {
          driven.push(id);
        } finally {
          await h.service.releaseDrive(id);
        }
      },
      runIds: [runId],
      now: clock.read,
      staleAfterMs: 60_000,
    });

    expect(outcome).toEqual({ claimed: 1, skipped: 0, unavailable: 0 });
    expect(driven).toEqual([runId]);
    // The drive released durably: a fresh claim succeeds after the sweep.
    await h.service.claimDrive(runId);
    await h.service.releaseDrive(runId);
  });

  test("skips a stale run whose claim is held elsewhere", async () => {
    const clock = fakeClock();
    const h = harness(clock.read);
    const { runId } = await h.service.start(START_INPUT);
    await h.service.markRunning(runId);
    clock.set(clock.read() + 60_001);
    // A live drive already holds the claim.
    await h.service.claimDrive(runId);

    const outcome = await sweepStaleRuns({
      service: h.service,
      // The drive's own claim is refused because another drive holds it.
      drive: async () => {
        await h.service.claimDrive(runId);
      },
      runIds: [runId],
      now: clock.read,
      staleAfterMs: 60_000,
    });

    expect(outcome).toEqual({ claimed: 0, skipped: 1, unavailable: 0 });
    await h.service.releaseDrive(runId);
  });

  test("a run whose drive throws does not prevent a later run from being swept", async () => {
    const clock = fakeClock();
    const h = harness(clock.read);
    const { runId: first } = await h.service.start(START_INPUT);
    await h.service.markRunning(first);
    const { runId: second } = await h.service.start({ ...START_INPUT, objective: "another question" });
    await h.service.markRunning(second);
    clock.set(clock.read() + 60_001);

    const driven: string[] = [];
    const outcome = await sweepStaleRuns({
      service: h.service,
      drive: async (id) => {
        if (id === first) throw new Error("boom");
        driven.push(id);
      },
      runIds: [first, second],
      now: clock.read,
      staleAfterMs: 60_000,
    });

    expect(outcome).toEqual({ claimed: 1, skipped: 1, unavailable: 0 });
    expect(driven).toEqual([second]);
  });

  test("a run whose ledger names an id this build does not hold is counted unavailable, never driven, and a later run is still swept", async () => {
    const clock = fakeClock();
    const h = harness(clock.read);
    const { runId: unreadable } = await h.service.start({ ...START_INPUT, statementLanguage: "cobol" as never });
    const { runId: stale } = await h.service.start({ ...START_INPUT, objective: "another question" });
    await h.service.markRunning(stale);
    clock.set(clock.read() + 60_001);

    const driven: string[] = [];
    const outcome = await sweepStaleRuns({
      service: h.service,
      drive: async (id) => {
        driven.push(id);
      },
      runIds: [unreadable, stale],
      now: clock.read,
      staleAfterMs: 60_000,
    });

    expect(outcome).toEqual({ claimed: 1, skipped: 0, unavailable: 1 });
    expect(driven).toEqual([stale]);
  });

  test("a run this build cannot read is reported at warn once per process, however many passes leave it", async () => {
    const h = harness();
    const { runId } = await h.service.start({ ...START_INPUT, statementLanguage: "cobol" as never });
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      const pass = () =>
        sweepStaleRuns({
          service: h.service,
          drive: async () => {
            throw new Error("an unavailable run must not be driven");
          },
          runIds: [runId],
          staleAfterMs: 60_000,
        });
      expect(await pass()).toEqual({ claimed: 0, skipped: 0, unavailable: 1 });
      expect(await pass()).toEqual({ claimed: 0, skipped: 0, unavailable: 1 });

      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0]).toEqual([
        "agent resume sweep left a run it cannot read as it is",
        { route: "agent-resume-sweep", runId, field: "statementLanguage", reason: "unknown" },
      ]);
    } finally {
      warn.mockRestore();
    }
  });

  test("any other refusal of a status read still ends the pass, and nothing is driven (B174)", async () => {
    const clock = fakeClock();
    const h = harness(clock.read);
    const { runId: broken } = await h.service.start(START_INPUT);
    await h.world.streams.write(broken, ledgerStreamName(broken), "not json\n");
    const { runId: stale } = await h.service.start({ ...START_INPUT, objective: "another question" });
    await h.service.markRunning(stale);
    clock.set(clock.read() + 60_001);

    const driven: string[] = [];
    let caught: unknown;
    try {
      await sweepStaleRuns({
        service: h.service,
        drive: async (id) => {
          driven.push(id);
        },
        runIds: [broken, stale],
        now: clock.read,
        staleAfterMs: 60_000,
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(AgentRunStoreError);
    expect((caught as AgentRunStoreError).reasonCode).toBe("MALFORMED_LEDGER");
    expect(driven).toEqual([]);
  });

  test("ignores run ids it does not know", async () => {
    const h = harness();

    const outcome = await sweepStaleRuns({
      service: h.service,
      drive: async () => {},
      runIds: ["arun_missing"],
      staleAfterMs: 60_000,
    });

    expect(outcome).toEqual({ claimed: 0, skipped: 0, unavailable: 0 });
  });

  test("a terminal run is never swept, even with a claim still recorded", async () => {
    const h = harness();
    const { runId } = await h.service.start(START_INPUT);
    await h.service.markRunning(runId);
    // The claim is recorded but never released: the run ends first, and
    // `releaseDrive` skips the durable release for a terminal run.
    await h.service.claimDrive(runId);
    await h.service.finish(runId, "succeeded");

    const driven: string[] = [];
    const outcome = await sweepStaleRuns({
      service: h.service,
      drive: async (id) => {
        driven.push(id);
      },
      runIds: [runId],
      staleAfterMs: 1,
    });

    expect(outcome).toEqual({ claimed: 0, skipped: 0, unavailable: 0 });
    expect(driven).toEqual([]);
  });
});

describe("sweepOnce", () => {
  test("lists ids through the injected source and sweeps with the injected drive", async () => {
    const clock = fakeClock();
    const h = harness(clock.read);
    const { runId } = await h.service.start(START_INPUT);
    await h.service.markRunning(runId);
    clock.set(clock.read() + 60_001);

    const driven: string[] = [];
    const outcome = await sweepOnce({
      service: h.service,
      drive: async (id) => {
        driven.push(id);
      },
      now: clock.read,
      staleAfterMs: 60_000,
      listRunIds: async () => [runId],
    });

    expect(outcome).toEqual({ claimed: 1, skipped: 0, unavailable: 0 });
    expect(driven).toEqual([runId]);
  });
});

describe("startAgentResumeSweep", () => {
  test("runs once immediately and schedules on the configured interval", () => {
    const saved = process.env.LIBREDB_AGENT_RESUME_SWEEP_INTERVAL_MS;
    delete process.env.LIBREDB_AGENT_RESUME_SWEEP_INTERVAL_MS;
    try {
      const scheduled: { fn: () => void; ms: number }[] = [];
      const timer = startAgentResumeSweep((fn, ms) => {
        scheduled.push({ fn, ms });
        return "timer";
      });

      expect(timer).toBe("timer");
      expect(scheduled).toHaveLength(1);
      expect(scheduled[0]?.ms).toBe(60_000);
    } finally {
      if (saved !== undefined) process.env.LIBREDB_AGENT_RESUME_SWEEP_INTERVAL_MS = saved;
    }
  });
});

describe("runResumeSweepOnce", () => {
  test("does nothing while the runtime is disabled", async () => {
    const outcome = await runResumeSweepOnce(
      async () => {
        throw new Error("the runtime must not be touched");
      },
      () => ({ available: false, reason: "OPERATOR_DISABLED", detail: "off" }),
      async () => {
        throw new Error("the sweep must not run");
      },
    );

    expect(outcome).toEqual({ claimed: 0, skipped: 0, unavailable: 0 });
  });

  test("drives a sweep and logs when something was claimed or skipped", async () => {
    const h = harness();
    const info = spyOn(logger, "info");
    try {
      const outcome = await runResumeSweepOnce(
        async () => ({ driveAgentRun: async () => {}, getAgentRunService: async () => h.service }),
        () => RUNS,
        async () => ({ claimed: 1, skipped: 1, unavailable: 0 }),
      );

      expect(outcome).toEqual({ claimed: 1, skipped: 1, unavailable: 0 });
      expect(info).toHaveBeenCalledWith("agent resume sweep finished", {
        route: "agent-resume-sweep",
        claimed: 1,
        skipped: 1,
        unavailable: 0,
      });
    } finally {
      info.mockRestore();
    }
  });

  test("stays quiet for a sweep that found nothing to do", async () => {
    const h = harness();
    const info = spyOn(logger, "info");
    try {
      const outcome = await runResumeSweepOnce(
        async () => ({ driveAgentRun: async () => {}, getAgentRunService: async () => h.service }),
        () => RUNS,
        async () => ({ claimed: 0, skipped: 0, unavailable: 0 }),
      );

      expect(outcome).toEqual({ claimed: 0, skipped: 0, unavailable: 0 });
      expect(info).not.toHaveBeenCalled();
    } finally {
      info.mockRestore();
    }
  });

  test("stays quiet for a sweep that only left unavailable runs, which each run reports once on its own", async () => {
    const info = spyOn(logger, "info");
    try {
      const outcome = await runResumeSweepOnce(
        async () => ({ driveAgentRun: async () => {}, getAgentRunService: async () => harness().service }),
        () => RUNS,
        async () => ({ claimed: 0, skipped: 0, unavailable: 2 }),
      );

      expect(outcome).toEqual({ claimed: 0, skipped: 0, unavailable: 2 });
      expect(info).not.toHaveBeenCalled();
    } finally {
      info.mockRestore();
    }
  });

  test("reports a failure and keeps the sweep claimable instead of throwing", async () => {
    const error = spyOn(logger, "error");
    try {
      const outcome = await runResumeSweepOnce(
        async () => {
          throw new Error("world unavailable");
        },
        () => RUNS,
        async () => ({ claimed: 0, skipped: 0, unavailable: 0 }),
      );

      expect(outcome).toEqual({ claimed: 0, skipped: 0, unavailable: 0 });
      expect(error).toHaveBeenCalled();
    } finally {
      error.mockRestore();
    }
  });
});

describe("a sweep on a server that nobody asks anything of", () => {
  const NOTHING = { ...NOTHING_FOR_THE_AGENT, LIBREDB_AI_ON_USER_CONNECTIONS: null };
  const NAMES = Object.keys(NOTHING);
  const saved = new Map(NAMES.map((name) => [name, process.env[name]]));
  let remove = () => {};

  beforeEach(() => {
    for (const name of NAMES) delete process.env[name];
    process.env.LLM_API_KEY = randomUUID();
  });
  afterEach(() => {
    remove();
    remove = () => {};
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  /** One pass with the real gate; answers whether it came to look for runs. */
  async function looked(): Promise<boolean> {
    let swept = false;
    await runResumeSweepOnce(
      async () => ({ driveAgentRun: async () => {}, getAgentRunService: async () => harness().service }),
      undefined,
      async () => {
        swept = true;
        return { claimed: 0, skipped: 0, unavailable: 0 };
      },
    );
    return swept;
  }

  test.each(["LIBREDB_AGENT_ENABLED", "LLM_MODEL"] as const)(
    "has the stored settings checked while %s is not known, and goes on once it is",
    async (name) => {
      const stored: Record<string, null | { readonly unknown: "unread" }> = {
        ...NOTHING_FOR_THE_AGENT,
        [name]: { unknown: "unread" },
      };
      let answers = false;
      remove = useStoredSettings(stored, () => {
        if (answers) stored[name] = null;
      });
      expect(await looked()).toBe(false);
      expect(settingsChecks()).toBe(1);
      answers = true;
      expect(await looked()).toBe(true);
      expect(settingsChecks()).toBe(2);
      // From here on the settings are known, and an idle store is left alone.
      expect(await looked()).toBe(true);
      expect(settingsChecks()).toBe(2);
    },
  );

  /** One pass with the real gate over a ledger that holds a run on each connection, begun long ago or just now. */
  async function drivenOf(
    begun: "long ago" | "just now",
    {
      connections = ["seed:one", "seed:two"],
      whileDriven = () => {},
    }: { readonly connections?: readonly string[]; readonly whileDriven?: () => void } = {},
  ): Promise<{ driven: string[]; runIds: string[] }> {
    const h = harness(() => (begun === "long ago" ? 1_700_000_000_000 : Date.now()));
    const runIds: string[] = [];
    for (const connectionId of connections) {
      const { runId } = await h.service.start({ ...START_INPUT, connectionId });
      await h.service.markRunning(runId);
      runIds.push(runId);
    }
    const driven: string[] = [];
    await runResumeSweepOnce(
      async () => ({
        driveAgentRun: async (runId) => {
          driven.push(runId);
          whileDriven();
        },
        getAgentRunService: async () => h.service,
      }),
      undefined,
      (options) => sweepOnce({ ...options, listRunIds: async () => runIds }),
    );
    return { driven, runIds };
  }

  test.each([
    ["is no longer known", { unknown: "refused" }],
    ["now switches the agent off", "false"],
  ] as const)("leaves a stale run as it is when the check before its drive finds that a setting %s", async (_, now) => {
    const stored: Record<string, null | string | { readonly unknown: "refused" }> = { ...NOTHING };
    remove = useStoredSettings(stored, () => {
      stored.LIBREDB_AGENT_ENABLED = now;
    });
    expect((await drivenOf("long ago")).driven).toEqual([]);
    expect(settingsChecks()).toBe(1);

    remove();
    remove = useStoredSettings(NOTHING);
    const later = await drivenOf("long ago");
    expect(later.driven).toEqual(later.runIds);
  });

  test.each([
    ["is no longer known", { unknown: "refused" }],
    ["now switches the agent off", "false"],
  ] as const)("has the settings checked before every drive: during the first one a setting %s", async (_, now) => {
    const stored: Record<string, null | string | { readonly unknown: "refused" }> = { ...NOTHING };
    remove = useStoredSettings(stored);
    const { driven, runIds } = await drivenOf("long ago", {
      whileDriven: () => {
        stored.LIBREDB_AGENT_ENABLED = now;
      },
    });
    expect(driven).toEqual(runIds.slice(0, 1));
    expect(settingsChecks()).toBe(2);
  });

  test("leaves only the runs on own connections while it is not known whether they may be used", async () => {
    const connections = ["own:mine", "seed:shop"];
    remove = useStoredSettings({ ...NOTHING, LIBREDB_AI_ON_USER_CONNECTIONS: { unknown: "invalid" } });
    const unknown = await drivenOf("long ago", { connections });
    expect(unknown.driven).toEqual(unknown.runIds.slice(1));

    remove();
    // A switch that is known to be off ends the run, which is the drive's to record.
    remove = useStoredSettings({ ...NOTHING, LIBREDB_AI_ON_USER_CONNECTIONS: "false" });
    const known = await drivenOf("long ago", { connections });
    expect(known.driven).toEqual(known.runIds);
  });

  test.each(["LIBREDB_AGENT_ENABLED", "LLM_PROVIDER"])("names a typo in %s once for a pass", async (name) => {
    delete process.env.LLM_API_KEY;
    process.env[name] = "maybe";
    const printed = (["warn", "error"] as const).map((level) => spyOn(console, level).mockImplementation(() => {}));
    try {
      expect(await looked()).toBe(false);
      const lines = printed.flatMap(({ mock }) => mock.calls.map(([line]) => String(line)));
      expect(lines.filter((line) => line.includes("maybe"))).toHaveLength(1);
    } finally {
      for (const spy of printed) spy.mockRestore();
    }
  });

  test("leaves the store alone while no run is stale", async () => {
    remove = useStoredSettings(NOTHING);
    expect((await drivenOf("just now")).driven).toEqual([]);
    expect(settingsChecks()).toBe(0);
  });

  test("leaves the store alone while the agent is off for a reason that is known", async () => {
    remove = useStoredSettings({ ...NOTHING_FOR_THE_AGENT, LIBREDB_AGENT_ENABLED: "false" });
    expect(await looked()).toBe(false);
    remove();
    remove = useStoredSettings("unread");
    process.env.LIBREDB_AGENT_ENABLED = "false";
    expect(await looked()).toBe(false);
    expect(settingsChecks()).toBe(0);
  });
});

describe("the sweep env knobs", () => {
  afterEach(() => {
    delete process.env.LIBREDB_AGENT_RESUME_SWEEP_INTERVAL_MS;
    delete process.env.LIBREDB_AGENT_STALE_RUN_AFTER_MS;
  });

  test("the interval falls back to the default for a non-positive-whole value and honours a valid one", () => {
    process.env.LIBREDB_AGENT_RESUME_SWEEP_INTERVAL_MS = "not-a-number";
    expect(agentResumeSweepIntervalMs()).toBe(60_000);
    process.env.LIBREDB_AGENT_RESUME_SWEEP_INTERVAL_MS = "0";
    expect(agentResumeSweepIntervalMs()).toBe(60_000);
    process.env.LIBREDB_AGENT_RESUME_SWEEP_INTERVAL_MS = "4321";
    expect(agentResumeSweepIntervalMs()).toBe(4321);
  });

  test("the stale threshold falls back to its default and honours a valid one", () => {
    delete process.env.LIBREDB_AGENT_STALE_RUN_AFTER_MS;
    const defaultMs = agentStaleRunAfterMs();

    process.env.LIBREDB_AGENT_STALE_RUN_AFTER_MS = "garbage";
    expect(agentStaleRunAfterMs()).toBe(defaultMs);
    process.env.LIBREDB_AGENT_STALE_RUN_AFTER_MS = "4321";
    expect(agentStaleRunAfterMs()).toBe(4321);
  });
});
