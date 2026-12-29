/**
 * `GET /api/agent/runs/[runId]/stream` with the text of the answer beside the ledger (#3890), through the real route,
 * service and store over a real `@workflow/world-local`: followed live, read again after a reload, and ended in every
 * way a run ends. Replaced: the session read and the resolution of the ledger world.
 */

import { afterAll, afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { configureAgentModel, restoreAgentModel } from "../../helpers/agent-model-env";
import { ledgerFolder, localWorldAt, releaseLedgerFolders } from "../../helpers/local-world";
import { createMockRequest } from "../../helpers/mock-next";
import { AgentRunService } from "@/lib/agent/run-service";
import * as realRunStore from "@/lib/agent/run-store";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import * as realAuth from "@/lib/auth";
import { ExecutionArtifactStore } from "@/lib/db/operations/artifacts";
import { ExecutionBudgetTracker } from "@/lib/db/operations/budgets";
import type { QueryResult } from "@/lib/types";

const world = localWorldAt(ledgerFolder("agent-answer-text-"));
let sessionUser = "ada";

mock.module("@/lib/agent/run-store", () => ({ ...realRunStore, resolveAgentLedgerWorld: async () => world }));
mock.module("@/lib/auth", () => ({
  ...realAuth,
  readSession: async () => ({ kind: "authenticated", session: { username: sessionUser, role: "user" } }),
}));

const { GET } = await import("@/app/api/agent/runs/[runId]/stream/route");

const store = new realRunStore.AgentRunStore({ world });
const service = new AgentRunService({
  store,
  resources: {
    tracker: new ExecutionBudgetTracker(),
    artifacts: new ExecutionArtifactStore<QueryResult>({ ttlMs: 1_000, maxArtifacts: 5 }),
  },
});
const ADA = { sessionId: "ada", role: "user" } as const;

async function running(): Promise<string> {
  const { runId } = await service.start({
    mode: "planning",
    actor: ADA,
    connectionId: "seed:sales",
    objective: "What is in this database?",
  });
  await service.markRunning(runId);
  return runId;
}

const say = (runId: string, turn: number, text: string) =>
  store.appendAnswerText(runId, { kind: "answer-text", turn, text });

const request = (runId: string) =>
  GET(createMockRequest(`/api/agent/runs/${runId}/stream`), { params: Promise.resolve({ runId }) });

/** The kinds of the lines, an event by its own kind and a text by what it says. */
function shown(line: string): string {
  const entry = JSON.parse(line) as { kind: string; event?: { kind: string }; text?: string; turn?: number };
  if (entry.kind === "answer-text") return `${entry.turn}: ${entry.text}`;
  return entry.event?.kind ?? entry.kind;
}

async function replay(runId: string): Promise<string[]> {
  return (await (await request(runId)).text()).trimEnd().split("\n").map(shown);
}

/** Follows the stream line by line, as the browser does. */
async function follower(runId: string) {
  const reader = ((await request(runId)).body as ReadableStream<Uint8Array>).getReader();
  const decoder = new TextDecoder();
  const lines: string[] = [];
  let rest = "";
  const next = async (): Promise<string | null> => {
    while (lines.length === 0) {
      const { done, value } = await reader.read();
      if (done) return null;
      const parts = (rest + decoder.decode(value, { stream: true })).split("\n");
      rest = parts.pop() ?? "";
      lines.push(...parts);
    }
    return shown(lines.shift() as string);
  };
  return { next, reader };
}

beforeEach(() => {
  configureAgentModel();
  clearRateLimitState();
  sessionUser = "ada";
});
afterEach(restoreAgentModel);
afterAll(async () => {
  expect(await releaseLedgerFolders()).toEqual([]);
});

describe("the text of an answer on the run's stream", () => {
  test("arrives while it is written, and the response ends when the run does", async () => {
    const runId = await running();
    const { next } = await follower(runId);
    expect(await next()).toBe("run-opened");
    expect(await next()).toBe("run-started");

    await say(runId, 1, "Let me ");
    expect(await next()).toBe("1: Let me ");
    await say(runId, 1, "look.");
    expect(await next()).toBe("1: look.");
    await store.appendAnswerText(runId, { kind: "answer-text-end", turn: 1, final: false });
    expect(await next()).toBe("answer-text-end");
    await service.recordEvent(runId, { kind: "guidance-issued", reason: "report-reserve" } as never);
    expect(await next()).toBe("guidance-issued");

    await say(runId, 2, "Orders.");
    await service.finish(runId, "succeeded", { stopReason: "model-stopped" });
    expect([await next(), await next(), await next()]).toEqual(["2: Orders.", "run-finished", null]);
  });

  test("is there from the beginning after a reload, and all of it before the ending", async () => {
    const runId = await running();
    await say(runId, 1, "Orders ");
    const reloaded = await follower(runId);
    const first = [await reloaded.next(), await reloaded.next(), await reloaded.next()];
    expect(first.toSorted()).toEqual(["1: Orders ", "run-opened", "run-started"]);
    await reloaded.reader.cancel();

    for (let part = 0; part < 50; part += 1) await say(runId, 1, `${part},`);
    await service.finish(runId, "succeeded", { stopReason: "model-stopped" });
    for (let read = 0; read < 5; read += 1) {
      const lines = await replay(runId);
      expect(lines.at(-1)).toBe("run-finished");
      expect(lines.filter((line) => line.startsWith("1: "))).toEqual([
        "1: Orders ",
        ...Array.from({ length: 50 }, (_, part) => `1: ${part},`),
      ]);
    }
  });

  test("the notes on the work come between the lines, live and after a reload, and none after the ending", async () => {
    const runId = await running();
    const { next } = await follower(runId);
    expect([await next(), await next()]).toEqual(["run-opened", "run-started"]);
    const before = Date.now();
    await service.recordNote(runId, { kind: "text-before-call", text: "I look first." });
    expect(await next()).toBe("text-before-call");
    await service.recordNote(runId, { kind: "request-shortened", results: 2, steps: 0 });
    expect(await next()).toBe("request-shortened");
    const [said, short] = await store.readNotes(runId);
    expect(said).toEqual({ kind: "text-before-call", atMs: expect.any(Number) as never, text: "I look first." });
    expect(said?.atMs).toBeGreaterThanOrEqual(before);
    expect(short).toMatchObject({ results: 2, steps: 0 });

    await say(runId, 1, "Orders.");
    await service.finish(runId, "succeeded", { stopReason: "model-stopped" });
    expect([await next(), await next(), await next()]).toEqual(["1: Orders.", "run-finished", null]);
    await service.recordNote(runId, { kind: "text-before-call", text: "Too late." });
    const lines = await replay(runId);
    expect(lines.filter((line) => line === "text-before-call")).toHaveLength(1);
    expect(lines.at(-1)).toBe("run-finished");
  });

  test.each([
    ["fails", (runId: string) => service.finish(runId, "failed", { reason: "model-unavailable" as never })],
    [
      "is stopped",
      async (runId: string) => {
        await service.pause(runId);
        await service.cancel(runId, ADA);
      },
    ],
  ])("keeps what was written when the run %s in the middle", async (_, end) => {
    const runId = await running();
    const live = replay(runId);
    await say(runId, 1, "Orders and");
    await end(runId);
    const lines = await live;
    expect(lines.at(-1)).toBe("run-finished");
    expect(lines).toContain("1: Orders and");
    expect((await replay(runId)).toSorted()).toEqual(lines.toSorted());
    // A drive that is still there writes nothing more: nobody can be waiting for it.
    await say(runId, 1, " customers");
    expect(await replay(runId)).toHaveLength(lines.length);
  });

  test("a run of an earlier release, which has no such stream, sends its ledger and ends", async () => {
    const runId = await running();
    // As that release ends a run: the ending, and the ledger's stream alone closed.
    await store.appendEvent(runId, { kind: "run-finished", atMs: Date.now(), status: "succeeded" });
    await world.streams.close(runId, realRunStore.ledgerStreamName(runId));
    expect(await replay(runId)).toEqual(["run-opened", "run-started", "run-finished"]);
  });

  test("a line of a kind that a later release added is left out, and the rest is read", async () => {
    const runId = await running();
    const { next } = await follower(runId);
    expect([await next(), await next()]).toEqual(["run-opened", "run-started"]);
    await say(runId, 1, "Orders ");
    await world.streams.write(runId, `agent-text-${runId}`, `{"kind":"something-new","turn":1}\n`);
    await say(runId, 1, "and customers.");
    expect([await next(), await next()]).toEqual(["1: Orders ", "1: and customers."]);
    await service.recordNote(runId, { kind: "text-before-call", text: "I look first." });
    expect((await store.readNotes(runId)).map(({ kind }) => kind)).toEqual(["text-before-call"]);

    // The next drive ends the text the last one left open, also with a line it does not know after that text.
    await world.streams.write(runId, `agent-text-${runId}`, `{"kind":"something-new","turn":9}\n`);
    await service.openAnswerText(runId, { type: undefined, forms: [] });
    await service.finish(runId, "succeeded", { stopReason: "model-stopped" });
    const rest = ["text-before-call", "answer-text-end", "run-finished"];
    expect([await next(), await next(), await next(), await next()]).toEqual([...rest, null]);
    const lines = await replay(runId);
    expect(lines.filter((line) => !line.startsWith("run-"))).toEqual([
      "1: Orders ",
      "1: and customers.",
      "text-before-call",
      "answer-text-end",
    ]);
    expect(lines.at(-1)).toBe("run-finished");
  });

  test.each([`"text"`, "null", "[]", "{}", `{"kind":7}`, "{"])("the line %s breaks the response", async (line) => {
    const runId = await running();
    await world.streams.write(runId, `agent-text-${runId}`, `${line}\n`);
    await expect(replay(runId)).rejects.toThrow("a line of its answer's text is not an object with a kind");
    await expect(store.readNotes(runId)).rejects.toMatchObject({ reasonCode: "MALFORMED_LEDGER" });
  });

  test("another person follows nothing, and learns nothing", async () => {
    const runId = await running();
    await say(runId, 1, "Orders.");
    sessionUser = "grace";
    const bytes = async (id: string) => {
      const response = await request(id);
      return { status: response.status, headers: [...response.headers], body: await response.text() };
    };
    const foreign = await bytes(runId);
    expect(foreign.status).toBe(404);
    expect(foreign).toEqual(await bytes("arun_nobody"));
  });
});
