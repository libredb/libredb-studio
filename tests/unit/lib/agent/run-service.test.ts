import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { AgentRunService, AgentRunServiceError } from "@/lib/agent/run-service";
import type { AgentRunStepSettlement } from "@/lib/agent/run-service";
import { AgentRunStore, AgentRunStoreError } from "@/lib/agent/run-store";
import { logger } from "@/lib/logger";
import type { AgentRunActor } from "@/lib/agent/types";
import { ExecutionArtifactStore } from "@/lib/db/operations/artifacts";
import { ExecutionBudgetTracker } from "@/lib/db/operations/budgets";
import type { QueryResult } from "@/lib/types";
import { ledgerFolder, localWorldAt, releaseLedgerFolders } from "../../../helpers/local-world";

/**
 * As in `run-store.test.ts`, the backend here is a REAL `@workflow/world-local`
 * over a temporary data directory. Two properties this suite asserts are only
 * meaningful against a real one: that a tool invocation is durably readable by a
 * SECOND store instance before the effect it announces has happened, and that a
 * cancellation recorded by one caller is honoured by the run loop's own
 * checkpoint rather than by a driver cancel propagating.
 */

const ACTOR: AgentRunActor = { sessionId: "sess_1", role: "admin" };
const OTHER_ACTOR: AgentRunActor = { sessionId: "sess_2", role: "user" };

const START_INPUT = {
  mode: "agent",
  actor: ACTOR,
  connectionId: "conn_1",
  objective: "Why is the orders report slow?",
} as const;

interface Harness {
  readonly service: AgentRunService;
  readonly store: AgentRunStore;
  readonly dataDir: string;
  readonly tracker: ExecutionBudgetTracker;
  readonly artifacts: ExecutionArtifactStore<QueryResult>;
  /** A second store over the same files — what a restarted process, or a reader, sees. */
  readonly reader: () => AgentRunStore;
}

function harness(clock?: () => number): Harness {
  const dataDir = ledgerFolder("agent-run-service-");
  const store = new AgentRunStore({ world: localWorldAt(dataDir), clock });
  const tracker = new ExecutionBudgetTracker();
  const artifacts = new ExecutionArtifactStore<QueryResult>({ ttlMs: 60_000, maxArtifacts: 20 });
  return {
    service: new AgentRunService({ store, resources: { tracker, artifacts }, clock }),
    store,
    dataDir,
    tracker,
    artifacts,
    reader: () => new AgentRunStore({ world: localWorldAt(dataDir), clock }),
  };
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

function artifactReference(runId: string, correlationId = "corr_1") {
  return {
    correlationId,
    runId,
    operationId: "sql.query.read",
    summary: { rowCount: 2, columnNames: ["id"], elapsedMs: 7 },
  };
}

const COMPLETED = (runId: string): AgentRunStepSettlement => ({
  kind: "completed",
  artifact: artifactReference(runId),
});

/** Gives the run something to lose: one accounted statement and one stored artifact. */
function spendRunResources(h: Harness, runId: string): void {
  h.tracker.beginExecution(runId);
  h.tracker.endExecution(runId, { statements: 1, elapsedMs: 25 });
  h.artifacts.put(
    {
      correlationId: "corr_1",
      runId,
      operationId: "sql.query.read",
      createdAtMs: 1_000,
      value: { rows: [{ id: 1 }], fields: ["id"], rowCount: 1, executionTime: 25 },
    },
    1_000,
  );
}

async function captureServiceError(fn: () => Promise<unknown>): Promise<AgentRunServiceError> {
  try {
    await fn();
  } catch (error) {
    expect(error).toBeInstanceOf(AgentRunServiceError);
    return error as AgentRunServiceError;
  }
  throw new Error("expected the service to refuse");
}

/** Settles once something waits on `tracker.whenIdle`, so a test acts while that wait is pending. */
function whenTrackerWaits(tracker: ExecutionBudgetTracker): Promise<void> {
  const whenIdle = tracker.whenIdle.bind(tracker);
  return new Promise((reached) => {
    spyOn(tracker, "whenIdle").mockImplementation((runId: string) => {
      const idle = whenIdle(runId);
      reached();
      return idle;
    });
  });
}

afterEach(async () => {
  expect(await releaseLedgerFolders()).toEqual([]);
});

// ─── the lifecycle ──────────────────────────────────────────────────────────

describe("AgentRunService — starting and reporting a run", () => {
  test("a started run is queued, and its status report says so", async () => {
    const h = harness();
    const record = await h.service.start(START_INPUT);

    const report = await h.service.status(record.runId);

    expect(report).toMatchObject({
      record: { runId: record.runId, status: "queued", mode: "agent", actor: ACTOR },
      cancellationRequested: false,
    });
  });

  test("a run the loop has picked up reads as running", async () => {
    const h = harness();
    const { runId } = await h.service.start(START_INPUT);

    await h.service.markRunning(runId);

    const report = await h.service.status(runId);
    expect(report?.record.status).toBe("running");
    expect(report?.record.events.map((entry) => entry.kind)).toEqual(["run-started"]);
  });

  test("the run-started event records the run's persisted mode, not a caller's claim", async () => {
    const h = harness();
    const { runId } = await h.service.start({ ...START_INPUT, mode: "planning" });

    const record = await h.service.markRunning(runId);

    expect(record.events[0]).toMatchObject({ kind: "run-started", mode: "planning" });
  });

  test("a run opened without a workflow type is an investigation, decided in one place", async () => {
    const h = harness();
    const { runId } = await h.service.start(START_INPUT);

    // The default lives in the store, so a caller that says nothing and a ledger
    // written before the field existed reach the same answer by the same route.
    expect((await h.service.status(runId))?.record.workflowType).toBe("investigation");
  });

  test("the workflow type a run was opened with is the one it keeps", async () => {
    const h = harness();
    const { runId } = await h.service.start({ ...START_INPUT, workflowType: "database-assessment" });

    const record = (await h.service.status(runId))?.record;

    expect(record?.workflowType).toBe("database-assessment");
    // And it survives a restart, because it is on the ledger rather than in memory.
    expect((await h.reader().read(runId))?.record.workflowType).toBe("database-assessment");
  });

  test("a run opened inside a conversation keeps it on the record", async () => {
    const h = harness();
    const thread = {
      threadId: "arun_prev",
      steps: [{ runId: "arun_prev", objective: "Compare salaries" }],
      text: "Step 1: Compare salaries\nClaim 1: 41k",
    };

    const record = await h.service.start({ ...START_INPUT, thread });

    expect(record.thread).toEqual(thread);
    expect((await h.reader().read(record.runId))?.record.thread).toEqual(thread);
  });

  test("reports nothing for a run that does not exist", async () => {
    const h = harness();
    expect(await h.service.status("arun_00000000000000000000000000000000")).toBeNull();
  });

  test("refuses to start a run twice on one id, and refuses to re-start a running one", async () => {
    const h = harness();
    const { runId } = await h.service.start(START_INPUT);
    await h.service.markRunning(runId);

    expect((await captureServiceError(() => h.service.markRunning(runId))).reasonCode).toBe("RUN_NOT_STARTABLE");
  });

  test("refuses to mark an unknown run as running", async () => {
    const h = harness();
    expect((await captureServiceError(() => h.service.markRunning("arun_ff"))).reasonCode).toBe("RUN_NOT_FOUND");
  });
});

// ─── narrated entries ───────────────────────────────────────────────────────

/**
 * `recordEvent` is what the run loop uses to say what it DECIDED, as opposed to
 * what happened to a tool. The investigation suite drives it end to end; these
 * pin the method's own contract, which is where a later reader would look for it.
 */
describe("AgentRunService — recording what a run narrated", () => {
  test("a narrative entry lands in the ledger, stamped from the injected clock", async () => {
    const clock = fakeClock();
    const h = harness(clock.read);
    const { runId } = await h.service.start(START_INPUT);
    await h.service.markRunning(runId);

    clock.set(1_700_000_123_000);
    await h.service.recordEvent(runId, { kind: "context-captured", fingerprint: "fp_1", tableCount: 3 });

    const view = await h.store.read(runId);
    expect(view?.record.events.at(-1)).toEqual({
      kind: "context-captured",
      fingerprint: "fp_1",
      tableCount: 3,
      // The caller supplies no timestamp, so a run's history cannot be dated from
      // a clock other than the one every other entry uses.
      atMs: 1_700_000_123_000,
    });
  });

  test("refuses a run the loop has not picked up yet, and writes nothing", async () => {
    const h = harness();
    const { runId } = await h.service.start(START_INPUT);

    const error = await captureServiceError(() =>
      h.service.recordEvent(runId, { kind: "report-composed", claims: [] }),
    );

    expect(error.reasonCode).toBe("RUN_NOT_RUNNING");
    expect((await h.store.read(runId))?.record.events).toEqual([]);
  });

  test("refuses a run that has already ended", async () => {
    const h = harness();
    const { runId } = await h.service.start(START_INPUT);
    await h.service.markRunning(runId);
    await h.service.finish(runId, "succeeded");

    const error = await captureServiceError(() =>
      h.service.recordEvent(runId, { kind: "statement-drafted", stepId: "s1", sql: "SELECT 1", rationale: "why" }),
    );

    expect(error.reasonCode).toBe("RUN_NOT_RUNNING");
  });

  test("refuses a run that does not exist", async () => {
    const h = harness();
    const error = await captureServiceError(() =>
      h.service.recordEvent("arun_ff", { kind: "context-captured", fingerprint: "fp_1", tableCount: 0 }),
    );

    expect(error.reasonCode).toBe("RUN_NOT_FOUND");
  });
});

describe("AgentRunService — what drove the run", () => {
  /*
    A finished run used to say nothing about what produced it: no model id anywhere in the record
    or the ledger, and nothing about where the model's settings came from. So "these settings were
    measured", which is the product's whole claim about a model, was not checkable from the run —
    and once a tuning document can arrive from an operator's disk, neither was "which settings".

    Its own method rather than `recordEvent`, on that method's own rule: the narrative type is the
    access control, and what drove a run is a lifecycle fact rather than something the run
    narrated. Called once per DRIVE rather than once per run, because a resume can pick up a
    different model — so a resumed run carries one entry per stretch and each says what that
    stretch ran on.
  */
  test("the model and the tuning it resolved through land in the ledger", async () => {
    const clock = fakeClock();
    const h = harness(clock.read);
    const { runId } = await h.service.start(START_INPUT);
    await h.service.markRunning(runId);

    clock.set(1_700_000_500_000);
    await h.service.recordDriver(runId, {
      modelId: "qwen3:8b",
      provider: "ollama",
      tuning: { origin: "operator", digest: "a".repeat(64) },
    });

    expect((await h.store.read(runId))?.record.events.at(-1)).toEqual({
      kind: "driver-resolved",
      modelId: "qwen3:8b",
      provider: "ollama",
      tuning: { origin: "operator", digest: "a".repeat(64) },
      atMs: 1_700_000_500_000,
    });
  });

  test("a run driven by the shipped measurements says so, with no path to explain", async () => {
    // `bundled` is the absence of an operator document, and it is written rather than left out:
    // a ledger silent about provenance and one that says "the shipped ones" are different claims,
    // and only the second is checkable.
    const h = harness();
    const { runId } = await h.service.start(START_INPUT);
    await h.service.markRunning(runId);

    await h.service.recordDriver(runId, {
      modelId: "granite4.1:8b",
      provider: "ollama",
      tuning: { origin: "bundled" },
    });

    const event = (await h.store.read(runId))?.record.events.at(-1);
    expect(event).toMatchObject({ kind: "driver-resolved", tuning: { origin: "bundled" } });
  });

  test("a document that was IGNORED is recorded as ignored, not as bundled", async () => {
    /*
      The distinction the whole fail-open policy rests on. A run driven by the shipped settings
      because nobody configured a document, and one driven by them because the operator's document
      could not be read, behave identically and mean opposite things — the second is a
      misconfiguration nobody has noticed yet.
    */
    const h = harness();
    const { runId } = await h.service.start(START_INPUT);
    await h.service.markRunning(runId);

    await h.service.recordDriver(runId, {
      modelId: "qwen3:4b",
      provider: "ollama",
      tuning: { origin: "operator-ignored" },
    });

    expect((await h.store.read(runId))?.record.events.at(-1)).toMatchObject({
      tuning: { origin: "operator-ignored" },
    });
  });

  test("refuses a run the loop has not picked up yet, and writes nothing", async () => {
    // The same rule every other write here obeys: a queued run's ledger is not open for entries.
    const h = harness();
    const { runId } = await h.service.start(START_INPUT);

    const error = await captureServiceError(() =>
      h.service.recordDriver(runId, { modelId: "qwen3:8b", provider: "ollama", tuning: { origin: "bundled" } }),
    );

    expect(error.reasonCode).toBe("RUN_NOT_RUNNING");
    expect((await h.store.read(runId))?.record.events).toEqual([]);
  });
});

describe("AgentRunService — finishing a run", () => {
  test("a finished run is terminal and releases its budget, and an artifact no step recorded as its result", async () => {
    const h = harness();
    const { runId } = await h.service.start(START_INPUT);
    await h.service.markRunning(runId);
    spendRunResources(h, runId);

    expect(h.tracker.usage(runId).executedStatements).toBe(1);
    expect(h.artifacts.size).toBe(1);

    const record = await h.service.finish(runId, "succeeded");

    expect(record.status).toBe("succeeded");
    expect(h.tracker.usage(runId)).toEqual({ activeExecutions: 0, executedStatements: 0, totalElapsedMs: 0 });
    expect(h.artifacts.get("corr_1", 1_000)).toBeUndefined();
    expect(h.artifacts.size).toBe(0);
  });

  test("says in the server log whether the run answered, not only that it ended", async () => {
    // #330 T1. Nine live runs (#341) ended with every gate green and nothing said;
    // the operator's first instrument is the server log, and until this line the log
    // could tell you a run had FINISHED but not whether it had ANSWERED. Reported
    // rather than persisted: the status vocabulary is B24's, and the owner's.
    // Spied on the logger OBJECT, not on `console.info`: the assertion reads the call the code
    // makes, whatever the logger then writes.
    const info = spyOn(logger, "info").mockImplementation(() => {});
    try {
      const h = harness();
      const { runId } = await h.service.start(START_INPUT);
      await h.service.markRunning(runId);

      await h.service.finish(runId, "succeeded", { stopReason: "model-stopped" });

      const line = info.mock.calls.map((call) => String(call[0])).join("\n");
      expect(line).toContain("unanswered");
      expect(line).toContain("agent-investigation.1");
      expect(line).toContain("no-report");
    } finally {
      info.mockRestore();
    }
  });

  test("a run that composed a cited report is logged as answered", async () => {
    const info = spyOn(logger, "info").mockImplementation(() => {});
    try {
      const h = harness();
      const { runId } = await h.service.start(START_INPUT);
      await h.service.markRunning(runId);
      // Through the store: `recordEvent` takes only the narrative kinds, because a
      // settlement is `runStep`'s to write.
      await h.store.appendEvent(runId, {
        kind: "tool-completed",
        atMs: 1,
        stepId: "step_1",
        artifact: {
          correlationId: "corr_1",
          runId,
          operationId: "sql.query.read",
          summary: { rowCount: 4, columnNames: ["department"], elapsedMs: 3 },
        },
      });
      await h.service.recordEvent(runId, {
        kind: "report-composed",
        claims: [{ claim: "Engineering is largest.", evidence: [{ source: "artifact", correlationId: "corr_1" }] }],
      });

      await h.service.finish(runId, "succeeded", { stopReason: "report-composed" });

      expect(info.mock.calls.map((call) => String(call[0])).join("\n")).toContain("answered");
    } finally {
      info.mockRestore();
    }
  });

  test("a run that never entered the loop is given no verdict at all", async () => {
    // `runtime.ts`'s `recordDriveFailure` shape: the drive died resolving the
    // connection or building the model, so the run is still `queued` and finishes
    // without a `run-started` ever having been written. Judging that run "did not
    // answer" would judge one that was never given the chance to. Found by review
    // on #347.
    const h = harness();
    const { runId } = await h.service.start(START_INPUT);

    const record = await h.service.finish(runId, "failed", { reason: "connection-unresolvable" });

    expect(record.status).toBe("failed");
    const finished = (await h.service.status(runId))?.record.events.at(-1);
    if (finished?.kind !== "run-finished") throw new Error("expected an ending");
    expect(finished.goalVerdict).toBeUndefined();
    // And the reason it DOES have is untouched — the verdict's absence replaces
    // nothing the caller needs to see.
    expect(finished.reason).toBe("connection-unresolvable");
  });

  test("finish records the package's sentence beside the reason, and an ending without one writes no such member", async () => {
    const h = harness();
    const spoke = await h.service.start(START_INPUT);
    const silent = await h.service.start(START_INPUT);
    const sentence = `The profile needs another edition ${crypto.randomUUID()}.`;

    await h.service.finish(spoke.runId, "failed", { reason: "profile-target-unsupported", packageSentence: sentence });
    await h.service.finish(silent.runId, "failed", { reason: "profile-target-unsupported" });

    const spokeEnding = (await h.service.status(spoke.runId))?.record.events.at(-1);
    if (spokeEnding?.kind !== "run-finished") throw new Error("expected an ending");
    expect(spokeEnding).toMatchObject({
      status: "failed",
      reason: "profile-target-unsupported",
      packageSentence: sentence,
    });
    const silentEnding = (await h.service.status(silent.runId))?.record.events.at(-1);
    if (silentEnding?.kind !== "run-finished") throw new Error("expected an ending");
    expect(silentEnding.reason).toBe("profile-target-unsupported");
    expect("packageSentence" in silentEnding).toBe(false);
  });

  test("finish records the model's window beside the reason, and an ending without one writes no such member", async () => {
    const h = harness();
    const stated = await h.service.start(START_INPUT);
    const silent = await h.service.start(START_INPUT);
    const modelWindow = { limitTokens: 32_768, requestedTokens: 40_012 };

    await h.service.finish(stated.runId, "failed", { reason: "context-overflow", modelWindow });
    await h.service.finish(silent.runId, "failed", { reason: "context-overflow" });

    const statedEnding = (await h.service.status(stated.runId))?.record.events.at(-1);
    expect(statedEnding).toMatchObject({ kind: "run-finished", reason: "context-overflow", modelWindow });
    const silentEnding = (await h.service.status(silent.runId))?.record.events.at(-1);
    if (silentEnding?.kind !== "run-finished") throw new Error("expected an ending");
    expect("modelWindow" in silentEnding).toBe(false);
  });

  test("finish records what the last request took of the window", async () => {
    const h = harness();
    const { runId } = await h.service.start(START_INPUT);
    const contextUse = { usedTokens: 21_400, windowTokens: 32_768, measured: true };
    await h.service.finish(runId, "succeeded", { contextUse });
    expect((await h.service.status(runId))?.record.events.at(-1)).toMatchObject({ kind: "run-finished", contextUse });
  });

  test("the log says a run ended before it began, rather than that it failed to answer", async () => {
    const info = spyOn(logger, "info").mockImplementation(() => {});
    try {
      const h = harness();
      const { runId } = await h.service.start(START_INPUT);

      await h.service.finish(runId, "failed", { reason: "internal" });

      const line = info.mock.calls.map((call) => String(call[0])).join("\n");
      expect(line).toContain("ended before it began");
      expect(line).not.toContain("unanswered");
    } finally {
      info.mockRestore();
    }
  });

  test("refuses to finish a run that has already finished", async () => {
    const h = harness();
    const { runId } = await h.service.start(START_INPUT);
    await h.service.finish(runId, "failed");

    const error = await captureServiceError(() => h.service.finish(runId, "succeeded"));
    expect(error.reasonCode).toBe("RUN_ALREADY_TERMINAL");
    expect((await h.service.status(runId))?.record.status).toBe("failed");
  });

  test("refuses to finish a run that does not exist", async () => {
    const h = harness();
    expect((await captureServiceError(() => h.service.finish("arun_ff", "succeeded"))).reasonCode).toBe(
      "RUN_NOT_FOUND",
    );
  });

  test("waits to end a run until its live execution is released", async () => {
    // A statement Studio stopped waiting for at its timeout keeps the run's execution live until the provider's call
    // settles (`executeAuditedOperation`), so the run's end waits for that call, as it waits for every statement.
    const h = harness();
    const { runId } = await h.service.start(START_INPUT);
    await h.service.markRunning(runId);
    spendRunResources(h, runId);
    h.tracker.beginExecution(runId);

    const waiting = whenTrackerWaits(h.tracker);
    let ended = false;
    const finished = h.service.finish(runId, "succeeded").then((record) => {
      ended = true;
      return record;
    });
    await waiting;
    expect(ended).toBe(false);
    expect((await h.service.status(runId))?.record.status).toBe("running");
    expect(h.artifacts.size).toBe(1);

    h.tracker.endExecution(runId, { statements: 1, elapsedMs: 5 });
    expect((await finished).status).toBe("succeeded");
    expect(h.artifacts.size).toBe(0);
  });

  test("refuses to end a run when an execution begins while it waited, and persists nothing", async () => {
    // The accounting refuses to release a run with a statement in flight, and it
    // refuses AFTER the ledger would have been written. So the check has to come
    // first: a run recorded as finished whose budget and artifacts were never
    // released is unrecoverable — `finish` then refuses it as already terminal,
    // and its stream never closes. Only a second writer on the run can begin an
    // execution between the wait and the check (backlog B5).
    const h = harness();
    const { runId } = await h.service.start(START_INPUT);
    await h.service.markRunning(runId);
    spendRunResources(h, runId);
    h.tracker.beginExecution(runId);

    const waiting = whenTrackerWaits(h.tracker);
    const error = captureServiceError(() => h.service.finish(runId, "succeeded"));
    await waiting;
    h.tracker.endExecution(runId, { statements: 1, elapsedMs: 5 });
    h.tracker.beginExecution(runId);

    expect((await error).reasonCode).toBe("RUN_HAS_LIVE_EXECUTION");
    expect((await h.service.status(runId))?.record.status).toBe("running");
    expect(h.artifacts.size).toBe(1);

    // And the run is still finishable once the statement lands, which is what
    // "persists nothing" buys.
    h.tracker.endExecution(runId, { statements: 1, elapsedMs: 5 });
    expect((await h.service.finish(runId, "succeeded")).status).toBe("succeeded");
    expect(h.artifacts.size).toBe(0);
  });

  test("ending a run closes its timeline, so a live reader completes instead of hanging", async () => {
    const h = harness();
    const { runId } = await h.service.start(START_INPUT);
    await h.service.markRunning(runId);
    const reader = (await h.service.follow(runId)).getReader();

    await h.service.finish(runId, "succeeded");

    // Drains to `done`. If the ending did not close the stream this never
    // terminates, which is exactly the hang an SSE reader of a finished run would
    // see — the failure mode the ordering in `finalize` exists to avoid.
    const kinds: string[] = [];
    let next = await reader.read();
    while (!next.done) {
      kinds.push(next.value.kind);
      next = await reader.read();
    }
    expect(kinds).toEqual(["run-opened", "event", "event"]);
  });

  test("closes the timeline even when releasing the run's resources fails", async () => {
    // The release is the step that can refuse. Whatever it does, a run whose
    // ending is already durable must not leave readers waiting forever.
    const h = harness();
    const { runId } = await h.service.start(START_INPUT);
    await h.service.markRunning(runId);
    const reader = (await h.service.follow(runId)).getReader();
    const boom = new Error("accounting is corrupt");
    spyOn(h.tracker, "endRun").mockImplementation(() => {
      throw boom;
    });

    await expect(h.service.finish(runId, "succeeded")).rejects.toBe(boom);

    let next = await reader.read();
    while (!next.done) next = await reader.read();
    expect(next.done).toBe(true);
  });
});

// ─── cancellation ───────────────────────────────────────────────────────────

describe("AgentRunService — cancellation", () => {
  test("cancelling a run that no loop has picked up ends it immediately", async () => {
    // Nothing is executing, so there is no checkpoint to wait for: leaving the
    // run queued with a pending request would mean a cancel that never lands.
    const h = harness();
    const { runId } = await h.service.start(START_INPUT);

    const report = await h.service.cancel(runId, OTHER_ACTOR);

    expect(report.record.status).toBe("cancelled");
    expect(report.record.events.map((entry) => entry.kind)).toEqual(["run-finished"]);
  });

  test("cancelling a running run records the request and leaves the run for its own loop to end", async () => {
    const h = harness();
    const { runId } = await h.service.start(START_INPUT);
    await h.service.markRunning(runId);

    const report = await h.service.cancel(runId, OTHER_ACTOR);

    expect(report.record.status).toBe("running");
    expect(report.cancellationRequested).toBe(true);
  });

  test("the run loop honours the request at its next step, and releases its budget and what no step recorded", async () => {
    const h = harness();
    const { runId } = await h.service.start(START_INPUT);
    await h.service.markRunning(runId);
    spendRunResources(h, runId);
    await h.service.cancel(runId, OTHER_ACTOR);

    let executed = false;
    const result = await h.service.runStep(runId, { stepId: "s1", tool: "run_read_query" }, async () => {
      executed = true;
      return COMPLETED(runId);
    });

    expect(result.kind).toBe("cancelled");
    expect(executed).toBe(false);
    const report = await h.service.status(runId);
    expect(report?.record.status).toBe("cancelled");
    expect(report?.record.events.at(-1)).toMatchObject({ kind: "run-finished", status: "cancelled" });
    expect(h.tracker.usage(runId)).toEqual({ activeExecutions: 0, executedStatements: 0, totalElapsedMs: 0 });
    expect(h.artifacts.size).toBe(0);
  });

  test("a cancellation requested in another process is honoured by this one", async () => {
    // The request is durable state, not an in-memory flag, which is what makes
    // it work across the loopback transport and across a restart.
    const h = harness();
    const { runId } = await h.service.start(START_INPUT);
    await h.service.markRunning(runId);

    await h.reader().requestCancellation(runId, OTHER_ACTOR);

    const result = await h.service.runStep(runId, { stepId: "s1", tool: "run_read_query" }, async () =>
      COMPLETED(runId),
    );
    expect(result.kind).toBe("cancelled");
  });

  test("a run that was asked to stop ends as stopped, also where its drive reports a failure afterwards", async () => {
    const h = harness();
    const { runId } = await h.service.start(START_INPUT);
    await h.service.markRunning(runId);
    await h.service.cancel(runId, OTHER_ACTOR);

    const ended = await h.service.finish(runId, "failed", { reason: "model-unavailable" });

    expect(ended.status).toBe("cancelled");
    const ending = ended.events.at(-1);
    expect(ending).toMatchObject({ kind: "run-finished", status: "cancelled", stopReason: "cancelled" });
    expect(ending).not.toHaveProperty("reason");
  });

  test("a stop reaches the drive that claimed the run, also through another service, and no drive after it", async () => {
    const h = harness();
    const { runId } = await h.service.start(START_INPUT);
    await h.service.markRunning(runId);
    const first = await h.service.claimDrive(runId);
    await h.service.releaseDrive(runId);
    const second = await h.service.claimDrive(runId);

    await new AgentRunService({ store: h.store, resources: h }).cancel(runId, OTHER_ACTOR);

    expect(first.aborted).toBe(false);
    expect(second.aborted).toBe(true);
    expect((await h.service.status(runId))?.cancellationRequested).toBe(true);
  });

  test("cancelling a terminal run changes nothing and writes nothing at all", async () => {
    const h = harness();
    const { runId } = await h.service.start(START_INPUT);
    await h.service.finish(runId, "succeeded");
    // Asserted on the store's writes, not on a later read: the backend stops a
    // snapshot read at the stream's end marker, so an append after `close` lands
    // on disk and is invisible to `read()`. A read-side assertion would therefore
    // pass even if a second ending HAD been appended.
    const appendEvent = spyOn(h.store, "appendEvent");
    const requestCancellation = spyOn(h.store, "requestCancellation");

    const report = await h.service.cancel(runId, OTHER_ACTOR);

    expect(appendEvent).not.toHaveBeenCalled();
    expect(requestCancellation).not.toHaveBeenCalled();
    expect(report.record.status).toBe("succeeded");
    expect(report.record.events.filter((entry) => entry.kind === "run-finished")).toHaveLength(1);
  });

  test("refuses to cancel a run that does not exist", async () => {
    const h = harness();
    expect((await captureServiceError(() => h.service.cancel("arun_ff", ACTOR))).reasonCode).toBe("RUN_NOT_FOUND");
  });

  test("cancelling a run another writer finished mid-cancel answers with its terminal view", async () => {
    // The race `cancel` tolerates, built the way it actually happens: its read sees a
    // live run, another writer finalizes it — `run-finished` appended, then the stream
    // closed — and only then does `requestCancellation` reach `run-store`'s guard. The
    // refusal must not escape as a 500: the run IS ended, which is what the caller
    // asked for. The stubbed read hands `cancel` the stale view it would have won.
    const h = harness();
    const { runId } = await h.service.start(START_INPUT);
    await h.service.markRunning(runId);

    const read = h.store.read.bind(h.store);
    spyOn(h.store, "read").mockImplementationOnce(async (id: string) => {
      const stale = await read(id);
      await h.service.finish(runId, "failed", { reason: "internal" });
      return stale;
    });

    const cancelled = await h.service.cancel(runId, OTHER_ACTOR);
    expect(cancelled.record.status).toBe("failed");
  });

  test("a closed stream over a run the ledger does not show as ended refuses rather than reporting success", async () => {
    // The other side of the same guard. A closed stream is only ever produced by
    // `finalize`, which appends `run-finished` first — so a closed stream over a run
    // still queued means the cancellation was LOST. Answering with that view would be
    // a 200 on a run nothing cancelled: the silent loss this whole change exists to
    // make loud. It refuses instead.
    const h = harness();
    const { runId } = await h.service.start(START_INPUT);

    await h.store.close(runId);

    await expect(h.service.cancel(runId, OTHER_ACTOR)).rejects.toThrow(AgentRunStoreError);
  });
});

// ─── the write-ahead invariant ──────────────────────────────────────────────

describe("AgentRunService: two endings at the same moment", () => {
  test.each(["queued", "paused"] as const)("two stops of a %s run write one ending, and both see it", async (state) => {
    const h = harness();
    const { runId } = await h.service.start(START_INPUT);
    if (state === "paused") {
      await h.service.markRunning(runId);
      await h.service.pause(runId);
    }
    // A service is built for each request, so the second stop comes from another one.
    const other = new AgentRunService({ store: h.store, resources: { tracker: h.tracker, artifacts: h.artifacts } });
    const reports = await Promise.all([h.service.cancel(runId, ACTOR), other.cancel(runId, ACTOR)]);
    expect(reports.map(({ record }) => record.status)).toEqual(["cancelled", "cancelled"]);
    const events = (await h.reader().read(runId))!.record.events;
    expect(events.filter(({ kind }) => kind === "run-finished")).toHaveLength(1);
  });
});

describe("AgentRunService — a tool execution is in the ledger before its effect", () => {
  test("a reader sees the invocation before the effect happens, and the outcome only after", async () => {
    const h = harness();
    const { runId } = await h.service.start(START_INPUT);
    await h.service.markRunning(runId);
    const reader = h.reader();

    let seenDuringEffect: readonly string[] = [];
    const result = await h.service.runStep(
      runId,
      { stepId: "s1", tool: "run_read_query", operationId: "sql.query.read" },
      async () => {
        // Read the ledger from a SECOND store, over its own world instance: this
        // is the assertion on the store rather than on the service's intentions.
        const view = await reader.read(runId);
        seenDuringEffect = (view?.record.events ?? []).map((entry) => entry.kind);
        return COMPLETED(runId);
      },
    );

    expect(seenDuringEffect).toEqual(["run-started", "tool-invoked"]);
    expect(result).toMatchObject({ kind: "performed", settlement: { kind: "completed" } });
    const after = await reader.read(runId);
    expect(after?.record.events.map((entry) => entry.kind)).toEqual(["run-started", "tool-invoked", "tool-completed"]);
    expect(after?.settledSteps.get("s1")?.kind).toBe("tool-completed");
  });

  test("records the operation a tool drove, so an artifact reference joins the audit trail", async () => {
    const h = harness();
    const { runId } = await h.service.start(START_INPUT);
    await h.service.markRunning(runId);

    await h.service.runStep(
      runId,
      { stepId: "s1", tool: "inspect_plan", operationId: "sql.explain.estimate" },
      async () => COMPLETED(runId),
    );

    const view = await h.store.read(runId);
    expect(view?.record.events[1]).toMatchObject({
      kind: "tool-invoked",
      tool: "inspect_plan",
      operationId: "sql.explain.estimate",
    });
  });

  test("a refusal settles the step as a refusal, with no engine text attached to it", async () => {
    const h = harness();
    const { runId } = await h.service.start(START_INPUT);
    await h.service.markRunning(runId);

    const result = await h.service.runStep(runId, { stepId: "s1", tool: "run_read_query" }, async () => ({
      kind: "refused",
      refusal: { class: "policy-denied", reasonCode: "ROLE_FORBIDDEN" },
    }));

    expect(result).toMatchObject({ kind: "performed", settlement: { kind: "refused" } });
    const view = await h.store.read(runId);
    expect(view?.record.events.at(-1)).toEqual({
      kind: "tool-refused",
      atMs: expect.any(Number),
      stepId: "s1",
      refusal: { class: "policy-denied", reasonCode: "ROLE_FORBIDDEN" },
    });
  });

  /**
   * The write half of the duration (#513). `elapsedMs` is OPTIONAL on
   * both refusal variants that carry it (`types.ts`), and it crosses this layer as a
   * whole-object pass-through: `settlementEvent` puts `settlement.refusal` on the event
   * and the store's `append` JSON.stringifies the entry, so a projection that dropped
   * the field would COMPILE, would pass every parse-side test — the fold reads what the
   * bytes carry — and would silently take the rail's database-time gauge below the bound
   * the tracker is already enforcing on the run.
   *
   * Read back through a SECOND store over the same files, so the figure comes off the
   * ledger bytes on disk rather than out of the object this process still holds. Those
   * bytes are one framed JSON entry per stream chunk, not NDJSON: `run-store.append`
   * newline-terminates each entry and hands it to the world's stream, and the reader
   * concatenates the chunks and splits on newlines again. NDJSON is what
   * `GET /api/agent/runs/{runId}/stream` serves (`application/x-ndjson`), which is a
   * different layer from this one. `toEqual`,
   * not `toMatchObject`: a dropped field and an added one both have to fail.
   */
  test("a database-error refusal's elapsedMs reaches the ledger bytes, not only the parser that accepts it", async () => {
    const h = harness();
    const { runId } = await h.service.start(START_INPUT);
    await h.service.markRunning(runId);

    await h.service.runStep(runId, { stepId: "s1", tool: "run_read_query" }, async () => ({
      kind: "refused",
      refusal: {
        class: "database-error",
        statementFingerprint: "fp1",
        message: 'relation "custmers" does not exist',
        elapsedMs: 30,
      },
    }));

    const view = await h.reader().read(runId);

    expect(view?.record.events.at(-1)).toEqual({
      kind: "tool-refused",
      atMs: expect.any(Number),
      stepId: "s1",
      refusal: {
        class: "database-error",
        statementFingerprint: "fp1",
        message: 'relation "custmers" does not exist',
        elapsedMs: 30,
      },
    });
  });

  test("a call the layer never attempted leaves no outcome event to replay", async () => {
    // `not-attempted` is the run loop's own outcome (a deadline, a repair-ledger
    // refusal, a toolless mode): nothing was asked of the database, so there is
    // no policy answer and no database error to record. T2's event union has no
    // variant for it and this task does not widen that union.
    const h = harness();
    const { runId } = await h.service.start(START_INPUT);
    await h.service.markRunning(runId);

    const result = await h.service.runStep(runId, { stepId: "s1", tool: "run_read_query" }, async () => ({
      kind: "not-attempted",
    }));

    expect(result).toMatchObject({ kind: "performed", settlement: { kind: "not-attempted" } });
    const view = await h.store.read(runId);
    expect(view?.record.events.map((entry) => entry.kind)).toEqual(["run-started", "tool-invoked"]);
    expect(view?.unsettledStepIds).toEqual(["s1"]);
  });

  test("an executor that throws leaves the invocation recorded and the step unsettled", async () => {
    const h = harness();
    const { runId } = await h.service.start(START_INPUT);
    await h.service.markRunning(runId);

    const boom = new Error("the pool went away");
    await expect(
      h.service.runStep(runId, { stepId: "s1", tool: "run_read_query" }, async () => {
        throw boom;
      }),
    ).rejects.toBe(boom);

    const view = await h.store.read(runId);
    expect(view?.unsettledStepIds).toEqual(["s1"]);
    expect(view?.record.status).toBe("running");
  });

  test("refuses a step on a run that is already terminal", async () => {
    const h = harness();
    const { runId } = await h.service.start(START_INPUT);
    await h.service.finish(runId, "succeeded");

    let executed = false;
    const error = await captureServiceError(() =>
      h.service.runStep(runId, { stepId: "s1", tool: "run_read_query" }, async () => {
        executed = true;
        return COMPLETED(runId);
      }),
    );
    expect(error.reasonCode).toBe("RUN_ALREADY_TERMINAL");
    expect(executed).toBe(false);
  });

  test("refuses a step on a run no loop has marked running", async () => {
    // Without this, "a queued run has nothing in flight" would be an assumption
    // rather than a fact — and `cancel` ends a queued run on the spot, precisely
    // because it believes nothing is executing.
    const h = harness();
    const { runId } = await h.service.start(START_INPUT);

    let executed = false;
    const error = await captureServiceError(() =>
      h.service.runStep(runId, { stepId: "s1", tool: "run_read_query" }, async () => {
        executed = true;
        return COMPLETED(runId);
      }),
    );

    expect(error.reasonCode).toBe("RUN_NOT_RUNNING");
    expect(executed).toBe(false);
    expect((await h.store.read(runId))?.record.events).toEqual([]);
  });

  test("refuses a step on a run that does not exist", async () => {
    const h = harness();
    expect(
      (
        await captureServiceError(() =>
          h.service.runStep("arun_ff", { stepId: "s1", tool: "run_read_query" }, async () => COMPLETED("arun_ff")),
        )
      ).reasonCode,
    ).toBe("RUN_NOT_FOUND");
  });
});

// ─── replay ─────────────────────────────────────────────────────────────────

describe("AgentRunService — replaying a step instead of re-performing it", () => {
  test("a step already settled in the ledger is replayed, not executed again", async () => {
    const h = harness();
    const { runId } = await h.service.start(START_INPUT);
    await h.service.markRunning(runId);
    await h.service.runStep(runId, { stepId: "s1", tool: "run_read_query" }, async () => COMPLETED(runId));

    let executed = false;
    const result = await h.service.runStep(runId, { stepId: "s1", tool: "run_read_query" }, async () => {
      executed = true;
      return COMPLETED(runId);
    });

    expect(executed).toBe(false);
    expect(result).toMatchObject({ kind: "replayed", event: { kind: "tool-completed", stepId: "s1" } });
    const view = await h.store.read(runId);
    expect(view?.record.events.filter((entry) => entry.kind === "tool-invoked")).toHaveLength(1);
    expect(view?.record.events.filter((entry) => entry.kind === "tool-completed")).toHaveLength(1);
  });

  test("a step whose invocation was recorded but never settled is not executed again either", async () => {
    // This is the state a process death between the ledger write and the effect
    // leaves behind. Whether the statement ran cannot be known from here, so the
    // only honest answers are "do not repeat it" and "say the result is unknown".
    const h = harness();
    const { runId } = await h.service.start(START_INPUT);
    await h.service.markRunning(runId);
    await h.store.appendEvent(runId, {
      kind: "tool-invoked",
      atMs: 5,
      stepId: "s1",
      tool: "run_read_query",
    });

    let executed = false;
    const result = await h.service.runStep(runId, { stepId: "s1", tool: "run_read_query" }, async () => {
      executed = true;
      return COMPLETED(runId);
    });

    expect(executed).toBe(false);
    expect(result).toEqual({ kind: "indeterminate", stepId: "s1" });
    const view = await h.store.read(runId);
    expect(view?.record.events.filter((entry) => entry.kind === "tool-invoked")).toHaveLength(1);
  });
});

// ─── resume ─────────────────────────────────────────────────────────────────

describe("AgentRunService — resuming a run", () => {
  test("reports what the ledger already settled, so a resumed run re-derives instead of re-running", async () => {
    const h = harness();
    const { runId } = await h.service.start(START_INPUT);
    await h.service.markRunning(runId);
    await h.service.runStep(runId, { stepId: "settled", tool: "run_read_query" }, async () => COMPLETED(runId));
    await h.store.appendEvent(runId, { kind: "tool-invoked", atMs: 9, stepId: "hanging", tool: "inspect_schema" });

    // A restarted process reads the run through its own store instance.
    const restarted = new AgentRunService({
      store: h.reader(),
      resources: { tracker: h.tracker, artifacts: h.artifacts },
    });
    const report = await restarted.resume(runId);

    expect(report.record.status).toBe("running");
    expect(report.settledStepIds).toEqual(["settled"]);
    expect(report.indeterminateStepIds).toEqual(["hanging"]);
    expect(report.cancellationRequested).toBe(false);
  });

  test("refuses to resume a terminal run", async () => {
    const h = harness();
    const { runId } = await h.service.start(START_INPUT);
    await h.service.finish(runId, "succeeded");

    expect((await captureServiceError(() => h.service.resume(runId))).reasonCode).toBe("RUN_NOT_RESUMABLE");
  });

  test("refuses to resume a run that does not exist", async () => {
    const h = harness();
    expect((await captureServiceError(() => h.service.resume("arun_ff"))).reasonCode).toBe("RUN_NOT_FOUND");
  });

  test("a resumed run whose cancellation was requested reports it", async () => {
    const h = harness();
    const { runId } = await h.service.start(START_INPUT);
    await h.service.markRunning(runId);
    await h.service.cancel(runId, OTHER_ACTOR);

    const report = await h.service.resume(runId);
    expect(report.cancellationRequested).toBe(true);
  });
});

// ─── the stream ─────────────────────────────────────────────────────────────

describe("AgentRunService — streaming a run's timeline", () => {
  test("streams the run's entries as they are appended", async () => {
    const h = harness();
    const { runId } = await h.service.start(START_INPUT);

    const stream = await h.service.follow(runId);
    const reader = stream.getReader();
    try {
      expect((await reader.read()).value).toMatchObject({ kind: "run-opened", mode: "agent" });
      await h.service.markRunning(runId);
      expect((await reader.read()).value).toMatchObject({ kind: "event", event: { kind: "run-started" } });
    } finally {
      await reader.cancel();
    }
  });

  test("refuses to stream a run that does not exist", async () => {
    const h = harness();
    expect((await captureServiceError(() => h.service.follow("arun_ff"))).reasonCode).toBe("RUN_NOT_FOUND");
  });
});

// ─── clock discipline ───────────────────────────────────────────────────────

describe("AgentRunService — timestamps", () => {
  test("every event it appends is stamped from the injected clock", async () => {
    const clock = fakeClock();
    const h = harness(clock.read);
    const { runId } = await h.service.start(START_INPUT);

    clock.set(1_700_000_050_000);
    await h.service.markRunning(runId);
    clock.set(1_700_000_060_000);
    await h.service.runStep(runId, { stepId: "s1", tool: "run_read_query" }, async () => COMPLETED(runId));
    clock.set(1_700_000_070_000);
    await h.service.finish(runId, "succeeded");

    const view = await h.store.read(runId);
    expect(view?.record.events.map((entry) => entry.atMs)).toEqual([
      1_700_000_050_000, 1_700_000_060_000, 1_700_000_060_000, 1_700_000_070_000,
    ]);
    expect(view?.record.createdAtMs).toBe(1_700_000_000_000);
  });
});

// ─── one drive per run, in this process ────────────────────────────────────

describe("AgentRunService — drive ownership", () => {
  test("a second claim on a run already being driven refuses, and release makes it claimable again", async () => {
    const h = harness();
    const { runId } = await h.service.start(START_INPUT);

    await h.service.claimDrive(runId);
    expect((await captureServiceError(async () => h.service.claimDrive(runId))).reasonCode).toBe("RUN_ALREADY_DRIVEN");

    await h.service.releaseDrive(runId);
    await h.service.claimDrive(runId);
    await h.service.releaseDrive(runId);
  });

  test("a claim is durable: a second store over the same files folds it back", async () => {
    const h = harness();
    const { runId } = await h.service.start(START_INPUT);

    await h.service.claimDrive(runId);

    // Observed through the ledger, not through the process-local guard: a fresh
    // store over the same files folds the same claim back.
    const view = await h.reader().read(runId);
    expect(view?.driveClaim?.driveId).toBeTruthy();
    expect(view?.driveClaim?.expiresAtMs).toEqual(expect.any(Number));
  });

  test("a release is durable too: the folded claim is gone", async () => {
    const h = harness();
    const { runId } = await h.service.start(START_INPUT);

    await h.service.claimDrive(runId);
    await h.service.releaseDrive(runId);

    expect((await h.reader().read(runId))?.driveClaim).toBeNull();
  });

  test("a claim another process holds durably refuses here, though this process holds none", async () => {
    const h = harness();
    const { runId } = await h.service.start(START_INPUT);
    // Another process's drive, written to the same ledger and not yet expired.
    expect(await h.reader().tryClaimDrive(runId, "drive-elsewhere", Date.now() + 60_000)).toMatchObject({
      claimed: true,
    });

    const refusal = await captureServiceError(async () => h.service.claimDrive(runId));
    expect(refusal.reasonCode).toBe("RUN_ALREADY_DRIVEN");
    expect(refusal.message).toBe(`agent run "${runId}" is already being driven`);
  });

  test("a release the ledger cannot record is logged, and the next claim in this process records it", async () => {
    const h = harness();
    const { runId } = await h.service.start(START_INPUT);
    await h.service.claimDrive(runId);
    const failure = new Error("ledger write failed");
    const release = spyOn(h.store, "releaseDrive").mockImplementation(async () => {
      throw failure;
    });
    const error = spyOn(logger, "error").mockImplementation(() => {});
    try {
      await h.service.releaseDrive(runId);

      expect(error).toHaveBeenCalledWith(
        `agent run ${runId}: failed to record the drive release; the next claim here records it, or it lapses`,
        failure,
        { runId },
      );
      // The durable claim is still there, and a next drive cannot take it while the ledger is not written.
      expect((await h.reader().read(runId))?.driveClaim).not.toBeNull();
      await expect(h.service.claimDrive(runId)).rejects.toBe(failure);

      release.mockRestore();
      await h.service.claimDrive(runId);
      await h.service.releaseDrive(runId);
      expect((await h.reader().read(runId))?.driveClaim).toBeNull();
    } finally {
      release.mockRestore();
      error.mockRestore();
    }
  });
});

// ─── run history (#830) ────────────────────────────────────────────────────

describe("AgentRunService — run history", () => {
  test("finishing a run indexes it for the actor, and the service lists it back", async () => {
    const h = harness();
    const { runId } = await h.service.start(START_INPUT);
    await h.service.markRunning(runId);
    await h.service.finish(runId, "succeeded");

    const page = await h.service.listConversations(ACTOR.sessionId);

    expect(page.conversations).toHaveLength(1);
    expect(page.conversations[0]?.threadId).toBe(runId);
    expect(page.conversations[0]?.steps[0]).toMatchObject({ runId, status: "succeeded" });
    expect(page.nextCursor).toBeNull();
  });

  test("a finished run is indexed with the database it read", async () => {
    const h = harness();
    const recorded = spyOn(h.store, "recordHistoryFinish");
    for (const over of [{ catalog: "sales" }, {}]) {
      const { runId } = await h.service.start({ ...START_INPUT, ...over });
      await h.service.markRunning(runId);
      await h.service.finish(runId, "succeeded");
    }
    const [named, unnamed] = recorded.mock.calls.map(([line]) => line);
    expect(named?.catalog).toBe("sales");
    expect(unnamed).not.toHaveProperty("catalog");
    recorded.mockRestore();
  });

  test("a history-index write that fails is logged, not fatal to the finish", async () => {
    const h = harness();
    const { runId } = await h.service.start(START_INPUT);
    await h.service.markRunning(runId);

    const errorSpy = spyOn(logger, "error");
    const historySpy = spyOn(h.store, "recordHistoryFinish");
    historySpy.mockRejectedValue(new Error("disk full"));
    try {
      const finished = await h.service.finish(runId, "succeeded");
      expect(finished.status).toBe("succeeded");
      expect(errorSpy).toHaveBeenCalled();
    } finally {
      errorSpy.mockRestore();
      historySpy.mockRestore();
    }
  });
});

// ─── pause and resume ─────────────────────────────────────────────────────

describe("AgentRunService — pause and resume", () => {
  test("pauses a running run and records the pause in the ledger", async () => {
    const h = harness();
    const { runId } = await h.service.start(START_INPUT);
    await h.service.markRunning(runId);

    const record = await h.service.pause(runId);

    expect(record.status).toBe("paused");
    expect(record.events.map((entry) => entry.kind)).toEqual(["run-started", "run-paused"]);
  });

  test("a paused run still records narrative the model already composed", async () => {
    const h = harness();
    const { runId } = await h.service.start(START_INPUT);
    await h.service.markRunning(runId);
    await h.service.pause(runId);

    await h.service.recordEvent(runId, {
      kind: "statement-drafted",
      stepId: "s1",
      sql: "SELECT 1",
      rationale: "inspect",
    });

    const report = await h.service.status(runId);
    expect(report?.record.status).toBe("paused");
    expect(report?.record.events.map((entry) => entry.kind)).toEqual([
      "run-started",
      "run-paused",
      "statement-drafted",
    ]);
  });

  test("finishing a paused run refuses rather than advancing it", async () => {
    const h = harness();
    const { runId } = await h.service.start(START_INPUT);
    await h.service.markRunning(runId);
    await h.service.pause(runId);

    const error = await captureServiceError(() => h.service.finish(runId, "failed"));

    expect(error.reasonCode).toBe("RUN_NOT_RUNNING");
    const report = await h.service.status(runId);
    expect(report?.record.status).toBe("paused");
  });

  test("resumes a paused run back to running", async () => {
    const h = harness();
    const { runId } = await h.service.start(START_INPUT);
    await h.service.markRunning(runId);
    await h.service.pause(runId);

    const record = await h.service.unpause(runId);

    expect(record.status).toBe("running");
    expect(record.events.map((entry) => entry.kind)).toEqual(["run-started", "run-paused", "run-resumed"]);
  });

  test("pausing a queued run refuses", async () => {
    const h = harness();
    const { runId } = await h.service.start(START_INPUT);

    expect((await captureServiceError(() => h.service.pause(runId))).reasonCode).toBe("RUN_NOT_RUNNING");
  });

  test("resuming a run that is not paused refuses", async () => {
    const h = harness();
    const { runId } = await h.service.start(START_INPUT);
    await h.service.markRunning(runId);

    expect((await captureServiceError(() => h.service.unpause(runId))).reasonCode).toBe("RUN_NOT_PAUSED");
  });

  test("cancelling a paused run ends it immediately, with no pending request", async () => {
    const h = harness();
    const { runId } = await h.service.start(START_INPUT);
    await h.service.markRunning(runId);
    await h.service.pause(runId);

    const report = await h.service.cancel(runId, OTHER_ACTOR);

    expect(report.record.status).toBe("cancelled");
    expect(report.cancellationRequested).toBe(false);
    expect(report.record.events.at(-1)).toMatchObject({ kind: "run-finished", status: "cancelled" });
  });

  test("pausing a run with a pending cancellation refuses", async () => {
    const h = harness();
    const { runId } = await h.service.start(START_INPUT);
    await h.service.markRunning(runId);
    await h.service.cancel(runId, OTHER_ACTOR);

    const error = await captureServiceError(() => h.service.pause(runId));

    expect(error.reasonCode).toBe("RUN_CANCELLATION_PENDING");
  });

  test("pausing a run that just ended answers its current state", async () => {
    const h = harness();
    const { runId } = await h.service.start(START_INPUT);
    await h.service.markRunning(runId);
    await h.service.finish(runId, "succeeded", { stopReason: "model-stopped" });

    const record = await h.service.pause(runId);

    expect(record.status).toBe("succeeded");
  });

  test("pausing a run another writer finished mid-pause answers with its terminal record", async () => {
    // The same race `cancel` tolerates, on the pause path: the read sees a running
    // run, another writer finalizes it (append + close), and only then does the
    // `run-paused` append reach the closed stream. The refusal must not escape as a
    // 500 — the run IS ended, which is the answer the caller asked for.
    const h = harness();
    const { runId } = await h.service.start(START_INPUT);
    await h.service.markRunning(runId);

    const read = h.store.read.bind(h.store);
    spyOn(h.store, "read").mockImplementationOnce(async (id: string) => {
      const stale = await read(id);
      await h.service.finish(runId, "failed", { reason: "internal" });
      return stale;
    });

    const record = await h.service.pause(runId);

    expect(record.status).toBe("failed");
  });

  test("unpausing a run another writer cancelled mid-unpause answers with its terminal record", async () => {
    const h = harness();
    const { runId } = await h.service.start(START_INPUT);
    await h.service.markRunning(runId);
    await h.service.pause(runId);

    const read = h.store.read.bind(h.store);
    spyOn(h.store, "read").mockImplementationOnce(async (id: string) => {
      const stale = await read(id);
      await h.service.cancel(runId, OTHER_ACTOR);
      return stale;
    });

    const record = await h.service.unpause(runId);

    expect(record.status).toBe("cancelled");
  });

  test("a paused run is not terminal, and the next step reads the pause checkpoint", async () => {
    const h = harness();
    const { runId } = await h.service.start(START_INPUT);
    await h.service.markRunning(runId);
    await h.service.pause(runId);

    const report = await h.service.status(runId);
    expect(report?.record.status).toBe("paused");

    let executed = false;
    const result = await h.service.runStep(runId, { stepId: "s2", tool: "run_read_query" }, async () => {
      executed = true;
      return COMPLETED(runId);
    });

    expect(result.kind).toBe("paused");
    expect(executed).toBe(false);
    const after = await h.service.status(runId);
    expect(after?.record.status).toBe("paused");
    expect(after?.record.events.some((entry) => entry.kind === "run-finished")).toBe(false);
  });

  test("a pause that lands mid-step keeps the run paused for the step after it", async () => {
    // The pause arrives while a tool is executing: the step in flight completes (its
    // effect was already allowed), and the NEXT step reads the checkpoint and stops,
    // instead of throwing RUN_NOT_RUNNING and letting the drive end the run as failed.
    const h = harness();
    const { runId } = await h.service.start(START_INPUT);
    await h.service.markRunning(runId);

    const first = await h.service.runStep(runId, { stepId: "s1", tool: "run_read_query" }, async () => {
      await h.service.pause(runId);
      return COMPLETED(runId);
    });
    expect(first.kind).toBe("performed");

    let executed = false;
    const second = await h.service.runStep(runId, { stepId: "s2", tool: "run_read_query" }, async () => {
      executed = true;
      return COMPLETED(runId);
    });

    expect(second.kind).toBe("paused");
    expect(executed).toBe(false);
    const report = await h.service.status(runId);
    expect(report?.record.status).toBe("paused");
    expect(report?.record.events.some((entry) => entry.kind === "run-finished")).toBe(false);
  });
});
