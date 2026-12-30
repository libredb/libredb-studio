/**
 * The host core instance (src/lib/provider-host/core/host-core.ts): what a composition root installs once per process
 * holds the core's console calls on a page budget of its own and a description budget, frozen, and nothing else, so a
 * caller in any bundle reaches the same plain functions and no class or port of the bundle that created it, and the
 * process holds one budget of each as it holds one core.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { getHeapStatistics } from "node:v8";
import { envReader, PAGE_MAX_BYTES, type ResultSource } from "@libredb/provider-sdk/calls";
import {
  cancelCall,
  type ConsoleSession,
  endScopeCall,
  type ExecuteRecord,
  type PageRecord,
  transactionCall,
} from "@/lib/provider-host/core/console";
import { objectsAtOnce } from "@/lib/provider-host/core/description-budget";
import { createHostCore, type HostCore } from "@/lib/provider-host/core/host-core";
import { maintenancePreviewCall, maintenanceRunCall } from "@/lib/provider-host/core/maintenance";
import { healthCall, panelCall, poolStatsCall } from "@/lib/provider-host/core/monitoring";
import { contentCall, editCall, keyScanCall, sourceCall, treeCall, uploadCall } from "@/lib/provider-host/core/objects";
import { testConnectionCheckCall } from "@/lib/provider-host/core/test-connection";
import { agentReadingCall } from "@/lib/provider-host/core/curated-reading";

/** Lets every callback already queued run: one turn of the event loop, never a timer an assertion waits on. */
const turn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/** Waits, one turn at a time, until `condition` holds; one that never holds within 200 turns fails by name. */
async function until(what: string, condition: () => boolean): Promise<void> {
  for (let turns = 0; turns < 200; turns += 1) {
    if (condition()) return;
    // oxlint-disable-next-line no-await-in-loop -- one turn at a time until the condition holds, bounded.
    await turn();
  }
  throw new Error(`Waited 200 turns and ${what} never held.`);
}

/** A source of three batches of one row each that counts its pulls. */
function largePage() {
  const seen = { pulls: 0 };
  const source: ResultSource = {
    columns: [{ name: "v" }],
    next: async () => {
      seen.pulls += 1;
      return { rows: [[seen.pulls]], done: seen.pulls >= 3 };
    },
    close: async () => {},
  };
  return { source, seen };
}

/** One execute of `source` on `core`, under a signal that never aborts; a row of one digit is a full batch of it. */
function runOn(core: HostCore, source: ResultSource): Promise<ExecuteRecord> {
  const session: ConsoleSession = {
    calls: {
      console: { execute: { honours: [] }, cancel: "not-offered", endScope: "not-offered", transaction: "not-offered" },
      objects: { tree: "not-offered", source: "not-offered" },
      maintenance: { run: "not-offered", preview: "not-offered" },
      monitoring: { panel: "not-offered", poolStats: "not-offered" },
    },
    readOnlyStatements: false,
    execute: async () => ({ results: [source], warnings: [], executionTimeMs: 1, pageApplied: true }),
  };
  return core.executeCall(
    session,
    { statement: `select ${randomUUID()}`, page: { limit: 10, offset: 0 } },
    { deadline: Date.now() + 3_600_000, signal: new AbortController().signal, env: envReader([], () => undefined) },
    () => ({ maxRows: 10, maxBytes: PAGE_MAX_BYTES, batchMaxBytes: 3 }),
    { late: () => {}, cancelFailed: () => {} },
  );
}

function pageOf(record: ExecuteRecord): PageRecord {
  if (record.kind !== "page") throw new Error(`The call answered ${record.kind}, not a page.`);
  return record;
}

describe("the host core instance", () => {
  test("the host core holds the console calls on a page budget of its own, the tree, source, key scan, edit, content and upload calls, the maintenance calls, the monitoring calls, the health call, the Test Connection check call, the agent reading call, a description budget of its own and the budget of the answers held as text, frozen, and nothing else", () => {
    const roomBefore = objectsAtOnce(getHeapStatistics().heap_size_limit);
    const core = createHostCore();
    const roomAfter = objectsAtOnce(getHeapStatistics().heap_size_limit);

    expect(Object.keys(core).sort()).toEqual([
      "agentReadingCall",
      "answerBudget",
      "cancelCall",
      "contentCall",
      "descriptions",
      "editCall",
      "endScopeCall",
      "executeCall",
      "healthCall",
      "keyScanCall",
      "maintenancePreviewCall",
      "maintenanceRunCall",
      "panelCall",
      "poolStatsCall",
      "rowBudget",
      "sourceCall",
      "testConnectionCheckCall",
      "transactionCall",
      "treeCall",
      "uploadCall",
    ]);
    expect(core.cancelCall).toBe(cancelCall);
    expect(core.treeCall).toBe(treeCall);
    expect(core.sourceCall).toBe(sourceCall);
    expect(core.keyScanCall).toBe(keyScanCall);
    expect(core.editCall).toBe(editCall);
    expect(core.contentCall).toBe(contentCall);
    expect(core.uploadCall).toBe(uploadCall);
    expect(core.maintenanceRunCall).toBe(maintenanceRunCall);
    expect(core.maintenancePreviewCall).toBe(maintenancePreviewCall);
    expect(core.panelCall).toBe(panelCall);
    expect(core.poolStatsCall).toBe(poolStatsCall);
    expect(core.healthCall).toBe(healthCall);
    expect(core.testConnectionCheckCall).toBe(testConnectionCheckCall);
    expect(core.agentReadingCall).toBe(agentReadingCall);
    expect(core.endScopeCall).toBe(endScopeCall);
    expect(core.transactionCall).toBe(transactionCall);
    expect(typeof core.executeCall).toBe("function");
    expect(Object.isFrozen(core)).toBe(true);
    const other = createHostCore();
    expect(other).not.toBe(core);
    expect(other.executeCall).not.toBe(core.executeCall);
    expect(other.descriptions).not.toBe(core.descriptions);
    // As many objects as this process's heap had room for when the core was made. The limit Bun reports follows the
    // memory in use and only grows, so it is read on both sides of that moment.
    const { objects, ...taken } = core.descriptions.state().large;
    expect(objects).toBeGreaterThanOrEqual(roomBefore);
    expect(objects).toBeLessThanOrEqual(roomAfter);
    expect(taken).toEqual({ described: 0, waiting: 0 });
    expect(other.answerBudget).not.toBe(core.answerBudget);
    // Three pages of 32 MiB.
    expect(core.answerBudget.state()).toEqual({ bytes: 100_663_296, held: 0, waiting: 0 });
    expect(other.rowBudget).not.toBe(core.rowBudget);
    // One of them.
    expect(core.rowBudget.state()).toEqual({ bytes: 33_554_432, held: 0, waiting: 0 });
  });

  test("each host core holds one large-page slot of its own", async () => {
    const coreA = createHostCore();
    const coreB = createHostCore();
    const held = pageOf(await runOn(coreA, largePage().source));

    const other = pageOf(await runOn(coreB, largePage().source));
    expect(other.page.rows).toEqual([[1], [2], [3]]);
    other.release();

    const waiting = largePage();
    const next = runOn(coreA, waiting.source);
    await until("the waiting page's first pull", () => waiting.seen.pulls === 1);
    // The page asks for the slot in the microtasks after its first batch; one more turn would be its second pull.
    await turn();
    expect(waiting.seen.pulls).toBe(1);
    held.release();
    const after = pageOf(await next);
    expect(after.page.rows).toEqual([[1], [2], [3]]);
    after.release();
  });
});
