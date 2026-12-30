/**
 * What a question does with its own record on a wide schema, in a Node child whose heap is too small for a record that
 * lists the schema plainly (src/lib/agent/packed-snapshot.ts, src/lib/agent/run-store.ts).
 *
 * The child runs the run store over a world that keeps the written bytes outside the heap, as a database or a file does.
 * It records the capture of 5,000 tables of 60 columns, takes the schema back from the record once, ranks it and writes
 * its text, and then reads the record as often as a question of ten statements does while the schema is in use.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import path from "node:path";
import type { contextBudget } from "@/lib/agent/context/budget";
import type { schemaBlock } from "@/lib/agent/context/schema-block";
import type { fingerprintInventory, reusableSnapshot } from "@/lib/agent/context-snapshot";
import type { packSnapshot } from "@/lib/agent/packed-snapshot";
import type { AgentRunStore } from "@/lib/agent/run-store";
import type { AgentContextSnapshot } from "@/lib/agent/types";
import { boundedChild } from "../../../helpers/bounded-node-child";

interface ChildDeps {
  readonly AgentRunStore: typeof AgentRunStore;
  readonly contextBudget: typeof contextBudget;
  readonly fingerprintInventory: typeof fingerprintInventory;
  readonly packSnapshot: typeof packSnapshot;
  readonly reusableSnapshot: typeof reusableSnapshot;
  readonly schemaBlock: typeof schemaBlock;
}

interface Report {
  readonly reads: number;
  readonly tables: number;
  readonly described: number;
}

const SOURCE = path.join(import.meta.dir, "..", "..", "..", "..", "src", "lib", "agent");

const child = boundedChild({
  label: "wide-schema-record",
  imports: [
    { from: path.join(SOURCE, "context", "budget.ts"), names: ["contextBudget"] },
    { from: path.join(SOURCE, "context", "schema-block.ts"), names: ["schemaBlock"] },
    { from: path.join(SOURCE, "context-snapshot.ts"), names: ["fingerprintInventory", "reusableSnapshot"] },
    { from: path.join(SOURCE, "packed-snapshot.ts"), names: ["packSnapshot"] },
    { from: path.join(SOURCE, "run-store.ts"), names: ["AgentRunStore"] },
  ],
  runCase: async (deps: ChildDeps): Promise<Report> => {
    const written = new Map<string, { index: number; data: Buffer }[]>();
    const world = {
      streams: {
        write: async (_run: string, name: string, text: string) => {
          const chunks = written.get(name) ?? [];
          written.set(name, [...chunks, { index: chunks.length, data: Buffer.from(text) }]);
        },
        getChunks: async (_run: string, name: string) => ({
          data: written.get(name) ?? [],
          cursor: null,
          hasMore: false,
        }),
      },
    };
    const store = new deps.AgentRunStore({ world: world as never });
    const { runId } = await store.openRun({
      mode: "agent",
      workflowType: "investigation",
      actor: { sessionId: "sess_1", role: "user" },
      connectionId: "conn_1",
      objective: "Which customers have no order?",
    });

    // In a function of its own, so the captured objects are let go before the record is read.
    const capture = async (): Promise<void> => {
      const words = ["customer", "order", "invoice", "stock", "ledger", "payment", "address", "region"];
      const objects = Array.from({ length: 5_000 }, (_, table) => ({
        name: `erp.${words[table % 8]}_${table}`,
        path: ["erp", `${words[table % 8]}_${table}`],
        kind: "table",
        columns: Array.from({ length: 60 }, (_column, at) => ({
          name: `${words[(table + at) % 8]}_${words[at % 7]}_${at}`,
          type: ["int", "nvarchar(255)", "datetime2", "decimal(18,2)"][at % 4],
          nullable: at > 0,
          isPrimary: at === 0,
        })),
        indexes: [],
        foreignKeys: [],
      }));
      const fingerprint = deps.fingerprintInventory({ objects });
      const snapshot: AgentContextSnapshot = { connectionId: "conn_1", fingerprint, capturedAtMs: 1, objects };
      await store.appendEvent(runId, {
        kind: "context-captured",
        atMs: 1,
        fingerprint,
        tableCount: objects.length,
        packedSnapshot: await deps.packSnapshot(snapshot),
      });
    };
    await capture();

    const kept = await deps.reusableSnapshot((await store.read(runId))?.record.events ?? [], "conn_1");
    if (kept === null) throw new Error("the record gave no schema back");
    const { described } = deps.schemaBlock(
      kept.snapshot,
      { text: "Which customers have no order?" },
      {
        budget: deps.contextBudget(32_768),
        relayedBy: "Example provider",
        noun: { singular: "table", plural: "tables" },
        tools: true,
      },
    );
    // A question of ten statements was counted to read its record 60 times, and a step still uses the record it read
    // first when it reads the next one.
    let reads = 0;
    let inUse = await store.read(runId);
    for (; reads < 60; reads += 1) {
      const next = await store.read(runId);
      if (next?.record.events.length !== inUse?.record.events.length) throw new Error("the record changed");
      inUse = next;
    }
    return { reads, tables: kept.snapshot.objects.length, described: described.length };
  },
  // Measured with node 24.24.0 on linux-x64: this case needs 72 MiB (64 is too little), and with the schema listed in the
  // record as `snapshot`, as releases up to 2.7.0 wrote it, 176 MiB (160 is too little).
  heapLimitMiB: 120,
  caseBudgetMs: 30_000,
});

beforeAll(() => child.build());
afterAll(() => child.remove());

test("a question on a wide schema reads its record again and again in a bounded heap", async () => {
  const { reads, tables, described } = await child.run<Report>("wide-schema");
  expect({ reads, tables }).toEqual({ reads: 60, tables: 5_000 });
  expect(described).toBeGreaterThan(0);
}, 45_000);
