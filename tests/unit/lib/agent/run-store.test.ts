import { afterEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import type { LocalWorld } from "@workflow/world-local";
import { type AgentDeclaredLanguageId, type AgentStatementLanguageId } from "@/lib/agent/agent-manifest";
import { AGENT_ENABLED_ENV, AGENT_WORLD_TARGET_ENV, AgentConfigError } from "@/lib/agent/config";
import { historyStreamName } from "@/lib/agent/history";
import type { AgentLedgerEntry, AgentLedgerWorld } from "@/lib/agent/run-store";
import {
  AGENT_RUN_INDEX_STREAM,
  AgentRunStore,
  AgentRunStoreError,
  AgentRunUnavailableError,
  ledgerStreamName,
  resolveAgentLedgerWorld,
} from "@/lib/agent/run-store";
import type { AgentGoalVerifierId } from "@/lib/agent/goal-verifier";
import { statementFamilyOf } from "@/lib/agent/languages/client";
import { AgentStateError } from "@/lib/agent/state-guard";
import type { AgentRunActor, AgentRunEvent } from "@/lib/agent/types";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { AGENT_WORKFLOW_VARIANTS } from "../../../helpers/bundled-agent-registry";
import { agentPackageLanguageCatalog, mcpPackageLanguageCatalog } from "../../../helpers/agent-package-catalog";
import { acmereadData, acmereadReadingData } from "../../../helpers/declared-agent-language";
import { admittedFor, admittedManifest, withCatalog } from "../../../helpers/package-catalog";
import { closeWorld, ledgerFolder, localWorldAt, releaseLedgerFolders } from "../../../helpers/local-world";

/**
 * These tests run against a REAL `@workflow/world-local` instance over a real
 * temporary data directory — the durable backend T1 selects by default — because
 * the properties under test are durability properties. A mock world would prove
 * that the store calls the methods it calls; it could not prove that a second
 * process reads back what the first one wrote, which is the whole point of the
 * ledger (and the invariant T7b's restart proof rests on).
 */

const ACTOR: AgentRunActor = { sessionId: "sess_1", role: "admin" };

const OPEN_INPUT = {
  mode: "agent",
  actor: ACTOR,
  connectionId: "conn_1",
  objective: "Why is the orders report slow?",
} as const;

function freshDataDir(): string {
  return ledgerFolder("agent-run-store-");
}

function worldAt(dataDir: string): LocalWorld {
  return localWorldAt(dataDir);
}

/** A store plus the data directory behind it, so a test can open a second one on the same files. */
function storeAt(dataDir = freshDataDir(), clock?: () => number): { store: AgentRunStore; dataDir: string } {
  return { store: new AgentRunStore({ world: worldAt(dataDir), clock }), dataDir };
}

/** A settable epoch clock. Every timestamp in the ledger is driven explicitly. */
function fakeClock(startAt = 1_700_000_000_000): { read: () => number; set: (value: number) => void } {
  let current = startAt;
  return {
    read: () => current,
    set: (value: number) => {
      current = value;
    },
  };
}

function event(kind: AgentRunEvent["kind"], atMs: number, extra: Record<string, unknown> = {}): AgentRunEvent {
  return { kind, atMs, ...extra } as AgentRunEvent;
}

function artifactFor(runId: string, correlationId: string) {
  return {
    correlationId,
    runId,
    operationId: "sql.query.read",
    summary: { rowCount: 3, columnNames: ["id"], elapsedMs: 12 },
  };
}

async function captureStoreError(fn: () => Promise<unknown>): Promise<AgentRunStoreError> {
  try {
    await fn();
  } catch (error) {
    expect(error).toBeInstanceOf(AgentRunStoreError);
    return error as AgentRunStoreError;
  }
  throw new Error("expected the store to refuse");
}

/** Reads a live stream to the point where `count` entries have arrived, then releases it. */
async function takeEntries(
  stream: ReadableStream<AgentLedgerEntry>,
  count: number,
): Promise<readonly AgentLedgerEntry[]> {
  const reader = stream.getReader();
  const entries: AgentLedgerEntry[] = [];
  try {
    while (entries.length < count) {
      const next = await reader.read();
      if (next.done) break;
      entries.push(next.value);
    }
  } finally {
    await reader.cancel();
  }
  return entries;
}

afterEach(async () => {
  expect(await releaseLedgerFolders()).toEqual([]);
});

// ─── opening a run ──────────────────────────────────────────────────────────

describe("AgentRunStore — opening a run", () => {
  test("mints a run id and records the header as the run's first ledger entry", async () => {
    const clock = fakeClock();
    const { store } = storeAt(undefined, clock.read);

    const record = await store.openRun(OPEN_INPUT);

    expect(record.runId).toMatch(/^arun_[0-9a-f]{32}$/);
    expect(record).toMatchObject({
      mode: "agent",
      status: "queued",
      actor: ACTOR,
      connectionId: "conn_1",
      objective: "Why is the orders report slow?",
      createdAtMs: 1_700_000_000_000,
      updatedAtMs: 1_700_000_000_000,
      events: [],
    });
  });

  test("persists the conversation in the header, so a resumed drive is told the same thing", async () => {
    const { store } = storeAt();
    const thread = {
      threadId: "arun_prev",
      steps: [{ runId: "arun_prev", objective: "Compare salaries" }],
      text: "Step 1: Compare salaries\nClaim 1: 41k",
    };

    const record = await store.openRun({ ...OPEN_INPUT, thread });

    expect(record.thread).toEqual(thread);
    expect((await store.read(record.runId))?.record.thread).toEqual(thread);
  });

  test("a declined conversation round-trips, and is named after THIS run rather than the one refused", async () => {
    /*
      The route writes no `threadId` for a refused continuation, and the fold supplies
      this run's own — the same rule that lets a header with no thread at all fold to a
      thread of one. It matters one link later: naming the thread after the run it was
      refused would hand a follow-up of THIS run a root that was never in the
      conversation, and the derivation would carry it forward as the thread id.
    */
    const { store } = storeAt();
    const thread = { steps: [], text: "", declined: "unavailable" as const };

    const record = await store.openRun({ ...OPEN_INPUT, thread });

    const folded = (await store.read(record.runId))?.record.thread;
    expect(folded?.declined).toBe("unavailable");
    expect(folded?.threadId).toBe(record.runId);
  });

  test("a run opened on a declared language carries its language and verifier, and a run opened without reads as neither", async () => {
    // The planted package engine's own declared language, served while its catalog is installed.
    await withCatalog(agentPackageLanguageCatalog(), async () => {
      const { store, dataDir } = storeAt();
      const declared = await store.openRun({
        ...OPEN_INPUT,
        statementLanguage: "acmeread" as AgentDeclaredLanguageId,
        verifier: "agent-investigation.1",
      });
      const plain = await store.openRun({ ...OPEN_INPUT });

      // Read back through a second store on the same files: a resumed drive in a fresh process has the ledger and
      // nothing else, so the language and the verifier must come back from it alone.
      const { store: resumed } = storeAt(dataDir);
      expect((await resumed.read(declared.runId))?.record).toMatchObject({
        statementLanguage: "acmeread",
        verifier: "agent-investigation.1",
      });
      const folded = (await resumed.read(plain.runId))?.record;
      expect(folded && "statementLanguage" in folded).toBe(false);
      expect(folded && "verifier" in folded).toBe(false);
    });
  });

  test("a run that continues nothing folds to a thread of one named after itself", async () => {
    const { store } = storeAt();

    const record = await store.openRun(OPEN_INPUT);

    // The same answer a header written before the field existed folds to, which is
    // what makes the compatibility story and the ordinary case one code path.
    expect(record.thread).toEqual({ threadId: record.runId, steps: [], text: "" });
    expect((await store.read(record.runId))?.record.thread.threadId).toBe(record.runId);
  });

  test("accepts a caller-supplied run id, so a workflow run and its ledger can share one identity", async () => {
    const { store } = storeAt();

    const record = await store.openRun({ ...OPEN_INPUT, runId: "run_01K5ZQ7BW9EXAMPLE" });

    expect(record.runId).toBe("run_01K5ZQ7BW9EXAMPLE");
    expect((await store.read("run_01K5ZQ7BW9EXAMPLE"))?.record.runId).toBe("run_01K5ZQ7BW9EXAMPLE");
  });

  test.each([
    ["", "empty"],
    ["arun-1234", "a dash, which would let one run's ledger read another's"],
    ["arun.1234", "a dot, which the backend refuses as a path component"],
    ["arun/1234", "a path separator"],
    ["arun 1234", "a space"],
    ["arun_\u0000", "a null byte"],
    ["a".repeat(65), "longer than the bound"],
  ])("refuses the run id %p (%s)", async (runId) => {
    const { store } = storeAt();
    const error = await captureStoreError(() => store.openRun({ ...OPEN_INPUT, runId }));
    expect(error.reasonCode).toBe("INVALID_RUN_ID");
  });

  test("refuses to open a run twice over the same id", async () => {
    const { store } = storeAt();
    const record = await store.openRun(OPEN_INPUT);

    const error = await captureStoreError(() => store.openRun({ ...OPEN_INPUT, runId: record.runId }));

    expect(error.reasonCode).toBe("RUN_ALREADY_OPEN");
    expect(error.message).toContain(record.runId);
  });

  test("opens with auto-execute off when nothing asked for it", async () => {
    const { store } = storeAt();

    const record = await store.openRun(OPEN_INPUT);

    // Absent means off, which is the only safe reading: the setting gives away the
    // editor's time limit, and a caller that said nothing has asked for nothing.
    expect(record.autoExecute).toBe(false);
  });

  test("records the auto-execute setting on the run, where nothing later can widen it", async () => {
    const dataDir = freshDataDir();
    const { store } = storeAt(dataDir);

    const record = await store.openRun({ ...OPEN_INPUT, autoExecute: true });

    expect(record.autoExecute).toBe(true);
    // Re-read through a second store over the same files: a resumed drive reads the
    // value the drive that died was opened with, like `mode` and `workflowType`.
    expect((await storeAt(dataDir).store.read(record.runId))?.record.autoExecute).toBe(true);
  });

  test("opens as an explicitly chosen workflow when nothing said where the workflow came from", async () => {
    const { store } = storeAt();

    const record = await store.openRun(OPEN_INPUT);

    // Absent means chosen, and that is a reading rather than a fallback: a caller
    // that sends a workflow without saying otherwise sent the one it was told.
    expect(record.workflowSource).toBe("chosen");
  });

  test.each(["inferred", "chosen"] as const)(
    "records the workflow source %p on the run, where a resumed drive reads it back",
    async (workflowSource) => {
      const dataDir = freshDataDir();
      const { store } = storeAt(dataDir);

      const record = await store.openRun({ ...OPEN_INPUT, workflowSource });

      expect(record.workflowSource).toBe(workflowSource);
      // Re-read through a second store over the same files: the "change" affordance
      // is keyed on this, and it must survive the process that opened the run.
      expect((await storeAt(dataDir).store.read(record.runId))?.record.workflowSource).toBe(workflowSource);
    },
  );

  test("records no classifier outcome when nothing said how the workflow was read", async () => {
    const { store } = storeAt();

    const record = await store.openRun(OPEN_INPUT);

    // `"unrecorded"` rather than either of the other two, and it is the only answer
    // the header supports: a caller that named its own workflow ran no classifier, so
    // there is no outcome — which is a different fact from one that ran and succeeded
    // and from one that ran and fell back.
    expect(record.workflowReading).toBe("unrecorded");
  });

  test.each(["classified", "unclassified", "unrecorded"] as const)(
    "records the workflow reading %p on the run, where a resumed drive reads it back",
    async (workflowReading) => {
      const dataDir = freshDataDir();
      const { store } = storeAt(dataDir);

      const record = await store.openRun({ ...OPEN_INPUT, workflowReading });

      expect(record.workflowReading).toBe(workflowReading);
      // Re-read through a second store over the same files. This is the whole reason
      // the field exists: the sentence the rail owes about a run it did not open is
      // read from here, and a rail that reloaded has no other source for it.
      expect((await storeAt(dataDir).store.read(record.runId))?.record.workflowReading).toBe(workflowReading);
    },
  );

  test("reads back nothing for a run that was never opened", async () => {
    const { store } = storeAt();
    expect(await store.read("arun_00000000000000000000000000000000")).toBeNull();
  });

  test.each(["", "arun-1234", "arun.1234"])("refuses to read the malformed run id %p", async (runId) => {
    const { store } = storeAt();
    expect((await captureStoreError(() => store.read(runId))).reasonCode).toBe("INVALID_RUN_ID");
  });
});

// ─── the fold: status and history are derived, never stored twice ────────────

describe("AgentRunStore — folding the ledger into a record", () => {
  test("a started run reads as running and carries its events in order", async () => {
    const clock = fakeClock();
    const { store } = storeAt(undefined, clock.read);
    const { runId } = await store.openRun(OPEN_INPUT);

    clock.set(1_700_000_001_000);
    await store.appendEvent(runId, event("run-started", 1_700_000_001_000, { mode: "agent" }));
    clock.set(1_700_000_002_000);
    await store.appendEvent(
      runId,
      event("statement-drafted", 1_700_000_002_000, { stepId: "s1", sql: "SELECT 1", rationale: "smoke" }),
    );

    const view = await store.read(runId);

    expect(view?.record.status).toBe("running");
    expect(view?.record.events.map((entry) => entry.kind)).toEqual(["run-started", "statement-drafted"]);
    expect(view?.record.updatedAtMs).toBe(1_700_000_002_000);
    expect(view?.record.createdAtMs).toBe(1_700_000_000_000);
  });

  test.each(["succeeded", "failed", "cancelled"] as const)("a %s run reads as that terminal status", async (status) => {
    const { store } = storeAt();
    const { runId } = await store.openRun(OPEN_INPUT);

    await store.appendEvent(runId, event("run-started", 1, { mode: "agent" }));
    await store.appendEvent(runId, event("run-finished", 2, { status }));

    const view = await store.read(runId);
    expect(view?.record.status).toBe(status);
    expect(view?.terminal).toBe(true);
  });

  test("keeps entry order across the backend's pagination boundary", async () => {
    const { store } = storeAt();
    const { runId } = await store.openRun(OPEN_INPUT);

    // The backend pages snapshot reads (default 100 chunks per page), so a run
    // longer than one page is the case where a naive single-page read silently
    // truncates the history a resumed run replays.
    for (let index = 0; index < 150; index++) {
      await store.appendEvent(runId, event("tool-invoked", index, { stepId: `s${index}`, tool: "run_read_query" }));
    }

    const view = await store.read(runId);
    expect(view?.record.events).toHaveLength(150);
    expect(view?.record.events.map((entry) => (entry as { stepId: string }).stepId)).toEqual(
      Array.from({ length: 150 }, (_unused, index) => `s${index}`),
    );
  });

  test("a ledger holding a resources recommendation folds", async () => {
    const { store } = storeAt();
    const { runId } = await store.openRun(OPEN_INPUT);
    await store.appendEvent(runId, event("run-started", 1, { mode: "agent" }));
    await store.appendEvent(
      runId,
      event("recommendation", 2, {
        change: "resources",
        namespace: "shop",
        ownerKind: "Deployment",
        ownerName: "web",
        container: "web",
        current: { requests: { cpu: "500m", memory: "256Mi" }, limits: { cpu: "1", memory: "512Mi" } },
        proposed: { requests: { cpu: "150m", memory: "128Mi" }, limits: { cpu: "500m", memory: "256Mi" } },
        rationale: "r",
        evidence: [{ source: "artifact", correlationId: "u1" }],
      }),
    );

    const view = await store.read(runId);
    expect(view?.record.events.map((entry) => entry.kind)).toEqual(["run-started", "recommendation"]);
    expect(view?.record.events[1]).toMatchObject({ change: "resources", container: "web" });
    expect(view?.record.status).toBe("running");
  });

  test("a cancellation request is visible in the view but is not one of the run's events", async () => {
    const clock = fakeClock();
    const { store } = storeAt(undefined, clock.read);
    const { runId } = await store.openRun(OPEN_INPUT);
    await store.appendEvent(runId, event("run-started", 1, { mode: "agent" }));

    clock.set(1_700_000_009_000);
    await store.requestCancellation(runId, { sessionId: "sess_2", role: "admin" });

    const view = await store.read(runId);
    expect(view?.cancellationRequestedAtMs).toBe(1_700_000_009_000);
    // T2 pinned `AgentRunEvent` closed. A cancellation REQUEST is not one of
    // those semantic events: the run is still running until its loop finishes it.
    expect(view?.record.events.map((entry) => entry.kind)).toEqual(["run-started"]);
    expect(view?.record.status).toBe("running");
  });

  test("a repeated cancellation request keeps the first instant", async () => {
    const clock = fakeClock();
    const { store } = storeAt(undefined, clock.read);
    const { runId } = await store.openRun(OPEN_INPUT);

    clock.set(1_700_000_005_000);
    await store.requestCancellation(runId, ACTOR);
    clock.set(1_700_000_006_000);
    await store.requestCancellation(runId, ACTOR);

    expect((await store.read(runId))?.cancellationRequestedAtMs).toBe(1_700_000_005_000);
  });
});

// ─── step settlement, the half T7b's idempotency rests on ───────────────────

describe("AgentRunStore — step settlement", () => {
  test("classifies a completed step as settled and an invoked-only step as unsettled", async () => {
    const { store } = storeAt();
    const { runId } = await store.openRun(OPEN_INPUT);

    await store.appendEvent(runId, event("tool-invoked", 1, { stepId: "done", tool: "run_read_query" }));
    await store.appendEvent(
      runId,
      event("tool-completed", 2, { stepId: "done", artifact: artifactFor(runId, "corr_1") }),
    );
    await store.appendEvent(runId, event("tool-invoked", 3, { stepId: "hanging", tool: "run_read_query" }));

    const view = await store.read(runId);
    expect([...(view?.settledSteps.keys() ?? [])]).toEqual(["done"]);
    expect(view?.settledSteps.get("done")?.kind).toBe("tool-completed");
    expect(view?.unsettledStepIds).toEqual(["hanging"]);
  });

  test("a refused step is settled too — the run asked, the boundary answered", async () => {
    const { store } = storeAt();
    const { runId } = await store.openRun(OPEN_INPUT);

    await store.appendEvent(runId, event("tool-invoked", 1, { stepId: "s1", tool: "run_read_query" }));
    await store.appendEvent(
      runId,
      event("tool-refused", 2, { stepId: "s1", refusal: { class: "policy-denied", reasonCode: "ROLE_FORBIDDEN" } }),
    );

    const view = await store.read(runId);
    expect(view?.settledSteps.get("s1")?.kind).toBe("tool-refused");
    expect(view?.unsettledStepIds).toEqual([]);
  });
});

// ─── durability ─────────────────────────────────────────────────────────────

describe("AgentRunStore — durability", () => {
  test("a second store over the same data directory reads the whole run back", async () => {
    const { store, dataDir } = storeAt();
    const { runId } = await store.openRun(OPEN_INPUT);
    await store.appendEvent(runId, event("run-started", 1, { mode: "agent" }));
    await store.appendEvent(runId, event("tool-invoked", 2, { stepId: "s1", tool: "inspect_schema" }));

    // A fresh world instance over the same files is what a restarted process gets.
    const restarted = new AgentRunStore({ world: worldAt(dataDir) });
    const view = await restarted.read(runId);

    expect(view?.record.status).toBe("running");
    expect(view?.record.objective).toBe(OPEN_INPUT.objective);
    expect(view?.unsettledStepIds).toEqual(["s1"]);
  });

  test("an answer survives the fold and a second store's re-read, presentation and all", async () => {
    // The kind has to be in `EVENT_KINDS` or the line is refused as unknown on the
    // way back in — the fold is where an event the writer knew about and the reader
    // did not becomes a malformed ledger rather than a missing entry.
    const { store, dataDir } = storeAt();
    const { runId } = await store.openRun(OPEN_INPUT);
    const answer = event("answer-composed", 4, {
      sql: "SELECT region, SUM(net_total) AS net_total FROM orders GROUP BY region",
      artifact: artifactFor(runId, "corr_answer"),
      presentation: {
        kind: "chart",
        spec: { type: "bar", x: "id", y: ["net_total"], caption: "Net total by region." },
      },
      handover: "none",
    });

    await store.appendEvent(runId, event("run-started", 1, { mode: "agent" }));
    await store.appendEvent(runId, answer);

    const restarted = new AgentRunStore({ world: worldAt(dataDir) });
    const view = await restarted.read(runId);

    expect(view?.record.events).toEqual([event("run-started", 1, { mode: "agent" }), answer]);
  });

  test("two runs whose ids share a prefix never read each other's entries", async () => {
    const { store } = storeAt();
    const shorter = await store.openRun({ ...OPEN_INPUT, runId: "arun_aaa" });
    const longer = await store.openRun({ ...OPEN_INPUT, runId: "arun_aaabbb", objective: "other run" });

    await store.appendEvent(longer.runId, event("run-started", 1, { mode: "agent" }));

    expect((await store.read(shorter.runId))?.record.events).toEqual([]);
    expect((await store.read(shorter.runId))?.record.objective).toBe(OPEN_INPUT.objective);
    expect((await store.read(longer.runId))?.record.events).toHaveLength(1);
    expect(ledgerStreamName(shorter.runId)).not.toBe(ledgerStreamName(longer.runId));
  });

  test("a stream whose name extends a run's ledger name is not that run's, and the charset still refuses a dash", async () => {
    // The 4.x local backend selected a stream's chunk files by the prefix `<streamName>-`, so the ledger of a run
    // called `arun_x-y` landed in files run `arun_x`'s own read matched. The 5.x backend matches a stream name
    // exactly; this writes to exactly the stream that run id would have used and shows it stays apart. The charset
    // keeps refusing the dash, because the ids already written have this shape.
    const dataDir = freshDataDir();
    const world = worldAt(dataDir);
    const store = new AgentRunStore({ world });
    const { runId } = await store.openRun({ ...OPEN_INPUT, runId: "arun_x" });

    await world.streams.write(
      "arun_x",
      `${ledgerStreamName(runId)}-y`,
      `${JSON.stringify({ kind: "event", event: event("run-started", 9, { mode: "agent" }) })}\n`,
    );

    const view = await store.read(runId);
    expect(view?.record.events).toEqual([]);
    expect(view?.record.status).toBe("queued");
    expect((await captureStoreError(() => store.openRun({ ...OPEN_INPUT, runId: "arun_x-y" }))).reasonCode).toBe(
      "INVALID_RUN_ID",
    );
  });
});

// ─── the persistence guard ──────────────────────────────────────────────────

describe("AgentRunStore — refuses to persist anything that is not inert", () => {
  test("refuses an event carrying a raw result set, and writes nothing", async () => {
    const { store } = storeAt();
    const { runId } = await store.openRun(OPEN_INPUT);

    const hostile = event("tool-completed", 1, {
      stepId: "s1",
      artifact: { ...artifactFor(runId, "corr_1"), rows: [{ id: 1 }] },
    });

    await expect(store.appendEvent(runId, hostile)).rejects.toBeInstanceOf(AgentStateError);
    expect((await store.read(runId))?.record.events).toEqual([]);
  });

  test("refuses an event carrying a live client handle", async () => {
    const { store } = storeAt();
    const { runId } = await store.openRun(OPEN_INPUT);
    class FakePool {
      readonly connect = () => undefined;
    }

    const hostile = event("tool-invoked", 1, { stepId: "s1", tool: "run_read_query", pool: new FakePool() });

    await expect(store.appendEvent(runId, hostile)).rejects.toBeInstanceOf(AgentStateError);
    expect((await store.read(runId))?.record.events).toEqual([]);
  });

  test("refuses a header carrying a credential-shaped field before the run exists at all", async () => {
    const { store } = storeAt();

    await expect(
      store.openRun({ ...OPEN_INPUT, actor: { ...ACTOR, password: "hunter2" } as unknown as AgentRunActor }),
    ).rejects.toBeInstanceOf(AgentStateError);
  });
});

// ─── a ledger that does not read back as a ledger ───────────────────────────

describe("AgentRunStore — refuses a ledger it cannot trust", () => {
  test("refuses a run whose ledger does not open with a header", async () => {
    const dataDir = freshDataDir();
    const world = worldAt(dataDir);
    const runId = "arun_headerless";
    await world.streams.write(
      runId,
      ledgerStreamName(runId),
      `${JSON.stringify({ kind: "event", event: event("run-started", 1, { mode: "agent" }) })}\n`,
    );

    const store = new AgentRunStore({ world });
    const error = await captureStoreError(() => store.read(runId));

    expect(error.reasonCode).toBe("MALFORMED_LEDGER");
    expect(error.message).toContain(runId);
  });

  test("refuses a ledger line that is not a ledger entry", async () => {
    const dataDir = freshDataDir();
    const world = worldAt(dataDir);
    const store = new AgentRunStore({ world });
    const { runId } = await store.openRun(OPEN_INPUT);

    await world.streams.write(runId, ledgerStreamName(runId), "{not json}\n");

    expect((await captureStoreError(() => store.read(runId))).reasonCode).toBe("MALFORMED_LEDGER");
  });

  test("refuses a ledger that carries a second run header", async () => {
    const dataDir = freshDataDir();
    const world = worldAt(dataDir);
    const store = new AgentRunStore({ world });
    const { runId } = await store.openRun(OPEN_INPUT);

    const header = {
      kind: "run-opened",
      atMs: 2,
      runId,
      mode: "agent",
      actor: ACTOR,
      connectionId: "conn_1",
      objective: "second",
    };
    await world.streams.write(runId, ledgerStreamName(runId), `${JSON.stringify(header)}\n`);

    expect((await captureStoreError(() => store.read(runId))).reasonCode).toBe("MALFORMED_LEDGER");
  });

  test("refuses a header that names a different run", async () => {
    const dataDir = freshDataDir();
    const world = worldAt(dataDir);
    const store = new AgentRunStore({ world });
    const { runId } = await store.openRun({ ...OPEN_INPUT, runId: "arun_first" });
    const foreign = {
      kind: "run-opened",
      atMs: 2,
      runId: "arun_second",
      mode: "agent",
      actor: ACTOR,
      connectionId: "conn_1",
      objective: "elsewhere",
    };

    await world.streams.write(runId, ledgerStreamName(runId), `${JSON.stringify(foreign)}\n`);

    const error = await captureStoreError(() => store.read(runId));
    expect(error.reasonCode).toBe("MALFORMED_LEDGER");
    expect(error.message).toContain("arun_second");
  });

  test("refuses a ledger entry whose kind it does not know", async () => {
    const dataDir = freshDataDir();
    const world = worldAt(dataDir);
    const store = new AgentRunStore({ world });
    const { runId } = await store.openRun(OPEN_INPUT);

    await world.streams.write(runId, ledgerStreamName(runId), `${JSON.stringify({ kind: "who-knows" })}\n`);

    expect((await captureStoreError(() => store.read(runId))).reasonCode).toBe("MALFORMED_LEDGER");
  });

  test("a stored flat evidence line whose kind a served declared language states is read back as that reading's evidence", async () => {
    // A ledger line a module language wrote before its language moved into a provider package: the event's kind is the
    // spelling and its values sit beside `kind`, `atMs` and `artifact`. The package's language states the spellings,
    // so the store reads each line as the core's `declared-evidence`, its values by the reading's field names.
    const data = acmereadReadingData("acmeflat", "run_acmeflat_read");
    await withCatalog(mcpPackageLanguageCatalog({ id: "acmeflatstore", data }), async () => {
      const dataDir = freshDataDir();
      const world = worldAt(dataDir);
      const store = new AgentRunStore({ world });
      const { runId } = await store.openRun({
        ...OPEN_INPUT,
        statementLanguage: "acmeflat" as AgentDeclaredLanguageId,
      });
      const artifact = { ...artifactFor(runId, "corr-flat"), operationId: "acmeflat.sample.read" };
      const lines = [
        { kind: "widgets-sampled", atMs: 2, artifact, space: "w1", filter: "big" },
        { kind: "widgets-sampled", atMs: 3, artifact, space: "w2" },
        { kind: "sampler-offline", atMs: 4, space: "w3" },
      ];
      for (const line of lines) {
        // oxlint-disable-next-line no-await-in-loop -- a ledger is ordered: each line lands after the one before it.
        await world.streams.write(
          runId,
          ledgerStreamName(runId),
          `${JSON.stringify({ kind: "event", event: line })}\n`,
        );
      }
      const expected = [
        {
          kind: "declared-evidence",
          atMs: 2,
          event: "widgets-sampled",
          artifact,
          values: { space: "w1", filter: "big" },
        },
        { kind: "declared-evidence", atMs: 3, event: "widgets-sampled", artifact, values: { space: "w2" } },
        { kind: "declared-evidence", atMs: 4, event: "sampler-offline", values: { space: "w3" } },
      ];

      // Read back through a second store on the same files, as a fresh process reads it, and streamed.
      const { store: resumed } = storeAt(dataDir);
      expect<unknown>((await resumed.read(runId))?.record.events).toEqual(expected);
      const streamed = await takeEntries(await resumed.stream(runId), 4);
      expect<unknown>(streamed.slice(1).map((entry) => (entry.kind === "event" ? entry.event : entry))).toEqual(
        expected,
      );
    });
  });

  test("a flat evidence line a served declared language states refuses a member no field of its reading names, a value that is not text, and the other role", async () => {
    const data = acmereadReadingData("acmeflat", "run_acmeflat_read");
    await withCatalog(mcpPackageLanguageCatalog({ id: "acmeflatstore", data }), async () => {
      const artifact = artifactFor("arun_flat", "corr-flat");
      for (const [line, detail] of [
        [
          { kind: "widgets-sampled", atMs: 2, artifact, space: "w1", other: "x" },
          'its event "widgets-sampled" holds the member "other", which no curated reading that states it names',
        ],
        [
          { kind: "widgets-sampled", atMs: 2, artifact, space: 7 },
          'its event "widgets-sampled" holds the member "space", which is not text',
        ],
        [{ kind: "widgets-sampled", atMs: 2, space: "w1" }, 'a ledger line carries the unknown kind "event"'],
        [{ kind: "sampler-offline", atMs: 2, artifact, space: "w1" }, 'a ledger line carries the unknown kind "event"'],
      ] as const) {
        const dataDir = freshDataDir();
        const world = worldAt(dataDir);
        const store = new AgentRunStore({ world });
        // oxlint-disable-next-line no-await-in-loop -- one case at a time, each on its own ledger.
        const { runId } = await store.openRun({
          ...OPEN_INPUT,
          statementLanguage: "acmeflat" as AgentDeclaredLanguageId,
        });
        // oxlint-disable-next-line no-await-in-loop -- one case at a time, each on its own ledger.
        await world.streams.write(
          runId,
          ledgerStreamName(runId),
          `${JSON.stringify({ kind: "event", event: line })}\n`,
        );
        // oxlint-disable-next-line no-await-in-loop -- one case at a time, each on its own ledger.
        const error = await captureStoreError(() => store.read(runId));
        expect(error.reasonCode, detail).toBe("MALFORMED_LEDGER");
        expect(error.message).toBe(`agent run "${runId}" has an unreadable ledger: ${detail}`);
      }
    });
  });

  test("refuses a header naming a statement language this build does not hold, by name, with the run's persisted actor", async () => {
    const { store } = storeAt();
    const actor: AgentRunActor = { sessionId: "sess_owner", role: "user" };
    const { runId } = await store.openRun({ ...OPEN_INPUT, actor, statementLanguage: "cobol" as never });

    const error = await captureStoreError(() => store.read(runId));

    expect(error).toBeInstanceOf(AgentRunUnavailableError);
    const unavailable = error as AgentRunUnavailableError;
    expect(unavailable.reasonCode).toBe("RUN_UNAVAILABLE");
    expect(unavailable.runId).toBe(runId);
    expect(unavailable.actor).toEqual(actor);
    expect(unavailable.refusal).toMatchObject({ field: "statementLanguage", reason: "unknown", id: "cobol" });
    expect(unavailable.message).toBe(
      `agent run "${runId}" names the statement language "cobol", which this LibreDB Studio does not have`,
    );
  });

  test("refuses a header naming a retired verifier as retired", async () => {
    const { store } = storeAt();
    const { runId } = await store.openRun({ ...OPEN_INPUT, verifier: "agent-operations.1" });

    const error = await captureStoreError(() => store.read(runId));

    expect(error).toBeInstanceOf(AgentRunUnavailableError);
    expect((error as AgentRunUnavailableError).refusal).toMatchObject({
      field: "verifier",
      reason: "retired",
      id: "agent-operations.1",
    });
    expect(error.message).toBe(
      `agent run "${runId}" names the goal rule "agent-operations.1", which this LibreDB Studio has retired`,
    );
  });

  test("refuses an agent-mode header whose workflow has no variant on its language, naming both", async () => {
    const { store } = storeAt();
    // A planted package's declared language, whose pack offers no query-optimization workflow, one this build holds (the
    // SQL pack offers it): every bundled language offers it since LibreDB's libredbkv became its provider package's data
    // (#3182).
    const language = acmereadData().name as AgentStatementLanguageId;
    const { runId, error } = await withCatalog(agentPackageLanguageCatalog(), async () => {
      const opened = await store.openRun({
        ...OPEN_INPUT,
        workflowType: "query-optimization",
        statementLanguage: language,
      });
      return { runId: opened.runId, error: await captureStoreError(() => store.read(opened.runId)) };
    });

    expect(error).toBeInstanceOf(AgentRunUnavailableError);
    expect((error as AgentRunUnavailableError).refusal).toMatchObject({
      field: "workflowType",
      reason: "unknown",
      id: "query-optimization",
    });
    expect(error.message).toBe(
      `agent run "${runId}" names the workflow "query-optimization" in the statement language "${language}", which this LibreDB Studio does not have`,
    );
  });

  test("refuses a header whose workflow this build does not hold", async () => {
    const { store } = storeAt();
    const { runId } = await store.openRun({ ...OPEN_INPUT, mode: "planning", workflowType: "schema-review" as never });

    const error = await captureStoreError(() => store.read(runId));

    expect(error.message).toBe(
      `agent run "${runId}" names the workflow "schema-review", which this LibreDB Studio does not have`,
    );
  });

  test("reads a planning header that names the planning verifier, which judges every plan", async () => {
    const { store } = storeAt();
    const { runId } = await store.openRun({ ...OPEN_INPUT, mode: "planning", verifier: "agent-planning.1" });

    expect((await store.read(runId))?.record).toMatchObject({ mode: "planning", verifier: "agent-planning.1" });
  });

  test("names the header's language before an event kind no pack declares", async () => {
    const dataDir = freshDataDir();
    const world = worldAt(dataDir);
    const store = new AgentRunStore({ world });
    const { runId } = await store.openRun({ ...OPEN_INPUT, statementLanguage: "cobol" as never });
    await world.streams.write(
      runId,
      ledgerStreamName(runId),
      `${JSON.stringify({ kind: "event", event: event("cobol-evidence" as never, 2) })}\n`,
    );

    const error = await captureStoreError(() => store.read(runId));

    expect(error.reasonCode).toBe("RUN_UNAVAILABLE");
    expect((error as AgentRunUnavailableError).refusal.id).toBe("cobol");
  });

  test.each([
    ["statementLanguage", 5],
    ["statementLanguage", null],
    ["statementLanguage", {}],
    ["statementLanguage", []],
    ["workflowType", 5],
    ["workflowType", null],
    ["verifier", 5],
    ["verifier", null],
    ["verifier", {}],
    ["verifier", []],
    ["engine", null],
    ["engine", {}],
  ] as const)("refuses a header whose %s is %p, not text, as malformed", async (field, value) => {
    const dataDir = freshDataDir();
    const world = worldAt(dataDir);
    const runId = "arun_nottext";
    const header = {
      kind: "run-opened",
      atMs: 1,
      runId,
      mode: "agent",
      actor: ACTOR,
      connectionId: "conn_1",
      objective: "Why?",
      [field]: value,
    };
    await world.streams.write(runId, ledgerStreamName(runId), `${JSON.stringify(header)}\n`);

    const error = await captureStoreError(() => new AgentRunStore({ world }).read(runId));

    expect(error.reasonCode).toBe("MALFORMED_LEDGER");
    expect(error.message).toBe(`agent run "${runId}" has an unreadable ledger: its header's ${field} is not text`);
  });

  test("folds a ledger whose ending records a verdict under a retired verifier", async () => {
    const { store } = storeAt();
    const { runId } = await store.openRun(OPEN_INPUT);
    await store.appendEvent(runId, event("run-started", 1, { mode: "agent" }));
    await store.appendEvent(
      runId,
      event("run-finished", 2, {
        status: "succeeded",
        goalVerdict: { outcome: "answered", verifier: "agent-query-optimization.1", unmet: [] },
      }),
    );

    // Only the header is checked: nothing interprets the verdict's verifier, and 0.x ledgers carry retired ids there.
    expect((await store.read(runId))?.record.status).toBe("succeeded");
  });

  test("every statement language and every verifier goalOf judges round-trips through openRun and read", async () => {
    const { store } = storeAt();
    const languages = Object.keys(AGENT_WORKFLOW_VARIANTS) as AgentStatementLanguageId[];
    const verifiers: readonly AgentGoalVerifierId[] = [
      "agent-investigation.1",
      "agent-query-optimization.3",
      "agent-database-assessment.1",
      "agent-operations.2",
      "agent-data-analysis.1",
    ];
    for (const statementLanguage of languages) {
      const { runId } = await store.openRun({ ...OPEN_INPUT, statementLanguage });
      expect((await store.read(runId))?.record.statementLanguage).toBe(statementLanguage);
    }
    for (const verifier of verifiers) {
      const { runId } = await store.openRun({ ...OPEN_INPUT, verifier });
      expect((await store.read(runId))?.record.verifier).toBe(verifier);
    }
  });

  test("openRun writes the engine and the fold reads it back", async () => {
    // A planted package engine this build serves through the installed catalog.
    const engine = "acmerunengine";
    const catalog = composeServerCatalog(
      [admittedFor("acme-run-engine", admittedManifest(engine))],
      [],
      STUDIO_GRANT_REGISTER,
    );
    await withCatalog(catalog, async () => {
      const { store, dataDir } = storeAt();
      const opened = await store.openRun({ ...OPEN_INPUT, engine: engine as never });

      expect(opened.engine).toBe(engine);
      const { store: resumed } = storeAt(dataDir);
      expect((await resumed.read(opened.runId))?.record.engine).toBe(engine);
    });
  });

  test("a header written before the engine field folds without one", async () => {
    const { store } = storeAt();
    const { runId } = await store.openRun(OPEN_INPUT);

    const record = (await store.read(runId))?.record;

    expect(record && "engine" in record).toBe(false);
  });

  test("a header whose engine is not text is malformed", async () => {
    const dataDir = freshDataDir();
    const world = worldAt(dataDir);
    const runId = "arun_engine5";
    const header = {
      kind: "run-opened",
      atMs: 1,
      runId,
      mode: "agent",
      actor: ACTOR,
      connectionId: "conn_1",
      objective: "Why?",
      engine: 5,
    };
    await world.streams.write(runId, ledgerStreamName(runId), `${JSON.stringify(header)}\n`);

    const error = await captureStoreError(() => new AgentRunStore({ world }).read(runId));

    expect(error.reasonCode).toBe("MALFORMED_LEDGER");
    expect(error.message).toBe(`agent run "${runId}" has an unreadable ledger: its header's engine is not text`);
  });

  test("a header naming an engine this build has no provider for is unavailable by name", async () => {
    const { store } = storeAt();
    const { runId } = await store.openRun({ ...OPEN_INPUT, engine: "acmefoo" as never });

    const error = await captureStoreError(() => store.read(runId));

    expect(error.reasonCode).toBe("RUN_UNAVAILABLE");
    expect((error as AgentRunUnavailableError).refusal).toMatchObject({
      field: "engine",
      reason: "unknown",
      id: "acmefoo",
    });
  });

  test("a header with no language folds without one, and reads as sql", async () => {
    const { store } = storeAt();
    const { runId } = await store.openRun(OPEN_INPUT);

    const record = (await store.read(runId))?.record;

    expect(record && "statementLanguage" in record).toBe(false);
    expect(statementFamilyOf(record?.statementLanguage)).toBe("sql");
  });

  test("tolerates a chunk boundary that splits an entry in two", async () => {
    // The store writes one newline-terminated entry per chunk, but a backend is
    // free to coalesce or split chunks, so the reader is framed on newlines
    // rather than on chunk boundaries.
    const dataDir = freshDataDir();
    const world = worldAt(dataDir);
    const store = new AgentRunStore({ world });
    const { runId } = await store.openRun(OPEN_INPUT);
    const line = JSON.stringify({ kind: "event", event: event("run-started", 7, { mode: "agent" }) });

    await world.streams.write(runId, ledgerStreamName(runId), line.slice(0, 12));
    await world.streams.write(runId, ledgerStreamName(runId), `${line.slice(12)}\n`);

    expect((await store.read(runId))?.record.status).toBe("running");
  });
});

// ─── the live stream ────────────────────────────────────────────────────────

describe("AgentRunStore — streaming a run", () => {
  test("replays the ledger from the start and then follows it live", async () => {
    const { store } = storeAt();
    const { runId } = await store.openRun(OPEN_INPUT);

    const stream = await store.stream(runId);
    const pending = takeEntries(stream, 2);
    await store.appendEvent(runId, event("run-started", 1, { mode: "agent" }));

    const entries = await pending;
    expect(entries.map((entry) => entry.kind)).toEqual(["run-opened", "event"]);
    expect(entries[1]).toMatchObject({ kind: "event", event: { kind: "run-started" } });
  });

  test("ends when the run is closed", async () => {
    const { store } = storeAt();
    const { runId } = await store.openRun(OPEN_INPUT);
    await store.appendEvent(runId, event("run-finished", 1, { status: "succeeded" }));

    const stream = await store.stream(runId);
    await store.close(runId);

    const reader = stream.getReader();
    const seen: AgentLedgerEntry[] = [];
    let next = await reader.read();
    while (!next.done) {
      seen.push(next.value);
      next = await reader.read();
    }
    expect(seen).toHaveLength(2);
  });

  test("starts from a given index, so a reconnecting reader need not replay the whole ledger", async () => {
    const { store } = storeAt();
    const { runId } = await store.openRun(OPEN_INPUT);
    await store.appendEvent(runId, event("run-started", 1, { mode: "agent" }));
    await store.appendEvent(runId, event("run-finished", 2, { status: "succeeded" }));

    const entries = await takeEntries(await store.stream(runId, { startIndex: 2 }), 1);

    expect(entries[0]).toMatchObject({ kind: "event", event: { kind: "run-finished" } });
  });

  test("refuses to stream a malformed run id", async () => {
    const { store } = storeAt();
    expect((await captureStoreError(() => store.stream("arun-nope"))).reasonCode).toBe("INVALID_RUN_ID");
  });

  test("refuses to close a malformed run id", async () => {
    const { store } = storeAt();
    expect((await captureStoreError(() => store.close("arun.nope"))).reasonCode).toBe("INVALID_RUN_ID");
  });
});

// ─── the world seam ─────────────────────────────────────────────────────────

describe("AgentRunStore — the world seam", () => {
  test("needs nothing from the backend beyond the four stream methods it declares", async () => {
    // The seam is structural on purpose: the store depends on the four `streams`
    // methods every sanctioned world implements, not on a concrete world class.
    const calls: string[] = [];
    const world: AgentLedgerWorld = {
      streams: {
        write: async (runId, name, chunk) => {
          calls.push(`write:${name}:${runId}:${String(chunk).trim().slice(0, 12)}`);
        },
        getChunks: async () => ({ data: [], cursor: null, hasMore: false }),
        get: async () => new ReadableStream<Uint8Array>({ start: (controller) => controller.close() }),
        close: async (_runId, name) => {
          calls.push(`close:${name}`);
        },
      },
    };
    const store = new AgentRunStore({ world });

    const record = await store.openRun({ ...OPEN_INPUT, runId: "arun_seam" });
    await store.close(record.runId);

    // The run index first, holding the run id alone, then the actor's history index, then the header: a crash between
    // them leaves an id with no ledger, which a read answers as null, never a ledger no index names.
    expect(calls).toEqual([
      "write:agent-runs:arun_seam:arun_seam",
      `write:${historyStreamName(OPEN_INPUT.actor.sessionId)}:arun_seam:{"kind":"his`,
      `write:agent-ledger-arun_seam:arun_seam:{"kind":"run`,
      // The answer's text ends before the ledger does: whoever is told that the run is over finds all of it.
      "close:agent-text-arun_seam",
      "close:agent-ledger-arun_seam",
    ]);
  });
});

// ─── binding to the backend T1 selected ─────────────────────────────────────

// The LLM keys are in this list because #331 T5 derives availability from them:
// `resolveAgentLedgerWorld` builds a world only when the agent is available, and
// `bun` loads a checkout's `.env`, so leaving them alone would make this suite
// answer one way locally and the other in CI.
const WORLD_ENV_KEYS = [
  AGENT_ENABLED_ENV,
  AGENT_WORLD_TARGET_ENV,
  "WORKFLOW_LOCAL_DATA_DIR",
  "VERCEL_DEPLOYMENT_ID",
  "LLM_PROVIDER",
  "LLM_API_KEY",
  "LLM_MODEL",
  "LLM_API_URL",
  "LLM_MODEL_EFFORT",
] as const;

/** The model configuration that makes the runtime available. */
const MODEL_ENV = { LLM_PROVIDER: "gemini", LLM_API_KEY: "test-key" };

/**
 * Restores both the environment and the SDK's process-global world cache. The
 * cache matters: `getWorld()` memoises into a `Symbol.for` slot on `globalThis`,
 * so a world built here over a temporary directory would otherwise be handed to
 * every later test in this process.
 */
async function withWorldEnv(env: Record<string, string | undefined>, body: () => Promise<void>): Promise<void> {
  const saved = new Map<string, string | undefined>();
  for (const key of WORLD_ENV_KEYS) {
    saved.set(key, process.env[key]);
    delete process.env[key];
  }
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined) process.env[key] = value;
  }
  try {
    await body();
  } finally {
    const { setWorld } = await import("workflow/runtime");
    setWorld(undefined);
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

describe("resolveAgentLedgerWorld", () => {
  test("refuses when no model is configured, so an AI-less server builds no world", async () => {
    await withWorldEnv({}, async () => {
      const error = await captureStoreError(() => resolveAgentLedgerWorld());
      expect(error.reasonCode).toBe("RUNTIME_DISABLED");
    });
  });

  test.each(["off", "false"])("refuses while the off-switch reads %p", async (flag) => {
    await withWorldEnv({ ...MODEL_ENV, [AGENT_ENABLED_ENV]: flag }, async () => {
      expect((await captureStoreError(() => resolveAgentLedgerWorld())).reasonCode).toBe("RUNTIME_DISABLED");
    });
  });

  test("builds the zero-config local backend and a run written through it reads back", async () => {
    const dataDir = freshDataDir();
    await withWorldEnv({ ...MODEL_ENV, WORKFLOW_LOCAL_DATA_DIR: dataDir }, async () => {
      const world = await resolveAgentLedgerWorld();
      try {
        const store = new AgentRunStore({ world });

        const record = await store.openRun(OPEN_INPUT);

        expect((await store.read(record.runId))?.record.objective).toBe(OPEN_INPUT.objective);
        // The ledger really landed in the configured backend's data directory,
        // rather than in whatever default the SDK would have picked.
        expect(fs.existsSync(path.join(dataDir, "world.db"))).toBe(true);
      } finally {
        // The world the runtime built and holds, closed so its folder can be removed.
        const { getWorld } = await import("workflow/runtime");
        await closeWorld(await getWorld());
      }
    });
  });

  test("refuses an unsanctioned backend before any world is built", async () => {
    await withWorldEnv({ ...MODEL_ENV, [AGENT_WORLD_TARGET_ENV]: "@evil/world" }, async () => {
      await expect(resolveAgentLedgerWorld()).rejects.toBeInstanceOf(AgentConfigError);
    });
  });
});

describe("AgentRunStore: the run index", () => {
  function indexedStore(): { store: AgentRunStore; world: LocalWorld } {
    const world = worldAt(freshDataDir());
    return { store: new AgentRunStore({ world }), world };
  }

  test("lists every opened run once, in the order they were opened", async () => {
    const { store, world } = indexedStore();
    const first = await store.openRun({ ...OPEN_INPUT, runId: "arun_one" });
    const second = await store.openRun({ ...OPEN_INPUT, runId: "arun_two" });
    // A crash between the index line and the header, then the same id opened again, writes the id twice.
    await world.streams.write("arun_one", AGENT_RUN_INDEX_STREAM, "arun_one\n");

    expect(await store.listRunIds()).toEqual([first.runId, second.runId]);
  });

  test("an open refused as RUN_ALREADY_OPEN writes no second index line", async () => {
    const { store, world } = indexedStore();
    await store.openRun({ ...OPEN_INPUT, runId: "arun_once" });
    expect((await captureStoreError(() => store.openRun({ ...OPEN_INPUT, runId: "arun_once" }))).reasonCode).toBe(
      "RUN_ALREADY_OPEN",
    );

    const page = await world.streams.getChunks("", AGENT_RUN_INDEX_STREAM, { limit: 1000 });
    expect(page.data.map((chunk) => new TextDecoder().decode(chunk.data))).toEqual(["arun_once\n"]);
  });

  test("refuses an index line that is not a run id, naming the index", async () => {
    const { store, world } = indexedStore();
    await store.openRun({ ...OPEN_INPUT, runId: "arun_fine" });
    await world.streams.write("arun_fine", AGENT_RUN_INDEX_STREAM, "not a run id\n");

    const error = await captureStoreError(() => store.listRunIds());
    expect(error.reasonCode).toBe("MALFORMED_LEDGER");
    expect(error.message).toContain(AGENT_RUN_INDEX_STREAM);
  });
});

describe("AgentRunStore — a closed run refuses further appends", () => {
  test("an append after close is refused, never silently lost", async () => {
    const { store } = storeAt();
    const run = await store.openRun(OPEN_INPUT);
    await store.close(run.runId);

    const error = await captureStoreError(() =>
      store.appendEvent(run.runId, event("tool-invoked", 2, { stepId: "s1", tool: "run_read_query" })),
    );
    expect(error.reasonCode).toBe("RUN_ALREADY_CLOSED");
  });

  test("the backend itself accepts a write to a closed stream and drops it, which is why the store refuses one", async () => {
    const world = worldAt(freshDataDir());
    const store = new AgentRunStore({ world });
    const run = await store.openRun(OPEN_INPUT);
    await store.close(run.runId);

    const late = `${JSON.stringify({ kind: "event", event: event("run-started", 2, { mode: "agent" }) })}\n`;
    await world.streams.write(run.runId, ledgerStreamName(run.runId), late);

    expect((await store.read(run.runId))?.record.events).toEqual([]);
  });

  test("the run is still readable after close; only appends are refused", async () => {
    const { store } = storeAt();
    const run = await store.openRun(OPEN_INPUT);
    await store.close(run.runId);

    expect((await store.read(run.runId))?.record.runId).toBe(run.runId);
  });
});

// ─── drive claims (B5) ──────────────────────────────────────────────────────

describe("AgentRunStore — drive claims", () => {
  test("the first claim on a run succeeds and is folded back", async () => {
    const clock = fakeClock();
    const { store } = storeAt(undefined, clock.read);
    const run = await store.openRun(OPEN_INPUT);

    const result = await store.tryClaimDrive(run.runId, "drive_1", clock.read() + 300_000);

    expect(result).toEqual({ claimed: true, driveId: "drive_1" });
    expect((await store.read(run.runId))?.driveClaim).toEqual({
      driveId: "drive_1",
      expiresAtMs: 1_700_000_300_000,
    });
  });

  test("a second, unexpired claim on the same run is refused", async () => {
    const clock = fakeClock();
    const { store } = storeAt(undefined, clock.read);
    const run = await store.openRun(OPEN_INPUT);
    await store.tryClaimDrive(run.runId, "drive_1", clock.read() + 300_000);

    const second = await store.tryClaimDrive(run.runId, "drive_2", clock.read() + 300_000);

    expect(second).toEqual({ claimed: false, reason: "RUN_ALREADY_DRIVEN" });
  });

  test("an expired claim is no claim, so a new drive takes over", async () => {
    const clock = fakeClock();
    const { store } = storeAt(undefined, clock.read);
    const run = await store.openRun(OPEN_INPUT);
    await store.tryClaimDrive(run.runId, "drive_1", clock.read() + 60_000);

    clock.set(clock.read() + 60_001);
    const second = await store.tryClaimDrive(run.runId, "drive_2", clock.read() + 60_000);

    expect(second).toEqual({ claimed: true, driveId: "drive_2" });
  });

  test("releasing a claim lets the next drive take it", async () => {
    const clock = fakeClock();
    const { store } = storeAt(undefined, clock.read);
    const run = await store.openRun(OPEN_INPUT);
    await store.tryClaimDrive(run.runId, "drive_1", clock.read() + 300_000);

    await store.releaseDrive(run.runId, "drive_1");

    expect((await store.read(run.runId))?.driveClaim).toBeNull();
    expect(await store.tryClaimDrive(run.runId, "drive_2", clock.read() + 300_000)).toEqual({
      claimed: true,
      driveId: "drive_2",
    });
  });

  test("a release from a different drive does not clear the live claim", async () => {
    const clock = fakeClock();
    const { store } = storeAt(undefined, clock.read);
    const run = await store.openRun(OPEN_INPUT);
    await store.tryClaimDrive(run.runId, "drive_1", clock.read() + 300_000);

    await store.releaseDrive(run.runId, "drive_other");

    expect((await store.read(run.runId))?.driveClaim).toEqual({
      driveId: "drive_1",
      expiresAtMs: 1_700_000_300_000,
    });
  });

  test("claiming a run that does not exist refuses with RUN_NOT_FOUND", async () => {
    const { store } = storeAt();

    const error = await captureStoreError(() => store.tryClaimDrive("arun_missing", "drive_1", 1));

    expect(error.reasonCode).toBe("RUN_NOT_FOUND");
  });

  test("claiming a terminal run is refused with RUN_ALREADY_TERMINAL", async () => {
    const { store } = storeAt();
    const run = await store.openRun(OPEN_INPUT);
    await store.appendEvent(run.runId, event("run-started", 2, { mode: "agent" }));
    await store.appendEvent(run.runId, event("run-finished", 3, { status: "succeeded" }));

    const result = await store.tryClaimDrive(run.runId, "drive_1", 4);

    expect(result).toEqual({ claimed: false, reason: "RUN_ALREADY_TERMINAL" });
  });

  test("two concurrent claims in one process: exactly one wins", async () => {
    const clock = fakeClock();
    const { store } = storeAt(undefined, clock.read);
    const run = await store.openRun(OPEN_INPUT);

    const [a, b] = await Promise.all([
      store.tryClaimDrive(run.runId, "drive_a", clock.read() + 300_000),
      store.tryClaimDrive(run.runId, "drive_b", clock.read() + 300_000),
    ]);

    expect([a, b].filter((result) => result.claimed).length).toBe(1);
  });

  test("a ledger written before claims existed folds to no claim", async () => {
    const { store } = storeAt();
    const run = await store.openRun(OPEN_INPUT);
    await store.appendEvent(run.runId, event("run-started", 2, { mode: "agent" }));

    expect((await store.read(run.runId))?.driveClaim).toBeNull();
  });

  test("fifty concurrent claims in one process: exactly one wins", async () => {
    const clock = fakeClock();
    const { store } = storeAt(undefined, clock.read);
    const run = await store.openRun(OPEN_INPUT);

    const results = await Promise.all(
      Array.from({ length: 50 }, (_, index) =>
        store.tryClaimDrive(run.runId, `drive_${index}`, clock.read() + 300_000),
      ),
    );

    const winners = results.filter((result) => result.claimed);
    expect(winners).toHaveLength(1);
    expect(winners[0]?.driveId).toBeTruthy();
  });
});
