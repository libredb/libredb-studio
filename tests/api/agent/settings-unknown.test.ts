/**
 * What the agent's routes answer while its switch or a setting of its model is not known: 503 with the sentence, to
 * whoever is signed in and before anything is looked up, so a conversation is not called gone and nobody learns whether
 * one exists. Stop is the exception: it asks no model, and the ledger is there.
 *
 * Every route handler is the real one. Replaced: the session read, which needs a request scope, and the ledger's world,
 * which no route but Stop may ask for here.
 */
import { afterAll, afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { AGENT_ENABLED_ENV } from "@/lib/agent/config";
import * as realRunStore from "@/lib/agent/run-store";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import * as realAuth from "@/lib/auth";
import { unknownSettingSentence } from "@/lib/settings/unknown";
import { configureAgentModel, restoreAgentModel } from "../../helpers/agent-model-env";
import { ledgerFolder, localWorldAt, releaseLedgerFolders } from "../../helpers/local-world";
import { createMockRequest } from "../../helpers/mock-next";
import { NOTHING_FOR_THE_AGENT, useStoredSettings } from "../../helpers/stored-settings";

let session: { username: string; role: "admin" | "user" } | null = null;
const NO_LEDGER = async (): Promise<realRunStore.AgentLedgerWorld> => {
  throw new Error("the ledger was opened");
};
const resolveAgentLedgerWorld = mock(NO_LEDGER);

mock.module("@/lib/agent/run-store", () => ({ ...realRunStore, resolveAgentLedgerWorld }));
mock.module("@/lib/auth", () => ({
  ...realAuth,
  getSession: async () => session,
  readSession: async () => (session === null ? { kind: "anonymous" } : { kind: "authenticated", session }),
}));

const { getAgentRunService } = await import("@/lib/agent/runtime");
const runs = await import("@/app/api/agent/runs/route");
const run = await import("@/app/api/agent/runs/[runId]/route");
const stream = await import("@/app/api/agent/runs/[runId]/stream/route");
const artifact = await import("@/app/api/agent/runs/[runId]/artifacts/[correlationId]/route");
const readAgain = await import("@/app/api/agent/runs/[runId]/results/[resultId]/read/route");
const conversations = await import("@/app/api/agent/conversations/route");
const conversation = await import("@/app/api/agent/conversations/[conversationId]/route");
const modelWindow = await import("@/app/api/agent/window/route");

const params = <P>(value: P) => ({ params: Promise.resolve(value) });
const get = (path: string) => createMockRequest(`/api/agent/${path}`);
const send = (path: string, method: string, body: Record<string, unknown> = {}) =>
  createMockRequest(`/api/agent/${path}`, { method, body });

const ROUTES: readonly (readonly [string, () => Promise<Response>])[] = [
  ["GET runs", () => runs.GET(get("runs"))],
  ["POST runs", () => runs.POST(send("runs", "POST", { permission: "read-data", objective: "How many?" }))],
  ["GET runs/[runId]", () => run.GET(get("runs/arun_1"), params({ runId: "arun_1" }))],
  [
    "PATCH runs/[runId]",
    () => run.PATCH(send("runs/arun_1", "PATCH", { action: "resume" }), params({ runId: "arun_1" })),
  ],
  ["GET runs/[runId]/stream", () => stream.GET(get("runs/arun_1/stream"), params({ runId: "arun_1" }))],
  [
    "GET runs/[runId]/artifacts/[correlationId]",
    () => artifact.GET(get("runs/arun_1/artifacts/c1"), params({ runId: "arun_1", correlationId: "c1" })),
  ],
  [
    "POST runs/[runId]/results/[resultId]/read",
    () => readAgain.POST(send("runs/arun_1/results/r1/read", "POST"), params({ runId: "arun_1", resultId: "r1" })),
  ],
  ["GET conversations", () => conversations.GET(get("conversations"))],
  [
    "GET conversations/[conversationId]",
    () => conversation.GET(get("conversations/c1"), params({ conversationId: "c1" })),
  ],
  ["GET window", () => modelWindow.GET()],
];

const savedFlag = process.env[AGENT_ENABLED_ENV];
let remove = () => {};
let asked: ReturnType<typeof spyOn>;

beforeEach(() => {
  configureAgentModel();
  delete process.env[AGENT_ENABLED_ENV];
  clearRateLimitState();
  session = { username: "ada", role: "user" };
  resolveAgentLedgerWorld.mockReset();
  resolveAgentLedgerWorld.mockImplementation(NO_LEDGER);
  // The provider and the key are in the environment, and only the model's name is not known.
  remove = useStoredSettings({ ...NOTHING_FOR_THE_AGENT, LLM_MODEL: { unknown: "refused" } });
  asked = spyOn(globalThis, "fetch");
});
afterEach(() => {
  asked.mockRestore();
  remove();
  restoreAgentModel();
  if (savedFlag === undefined) delete process.env[AGENT_ENABLED_ENV];
  else process.env[AGENT_ENABLED_ENV] = savedFlag;
});

describe.each(ROUTES)("%s while a setting of the agent is unknown", (_, call) => {
  test("answers 503 with the sentence of the switch, where that is the unknown one", async () => {
    remove();
    remove = useStoredSettings({ ...NOTHING_FOR_THE_AGENT, LIBREDB_AGENT_ENABLED: { unknown: "unread" } });
    const response = await call();
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      error: unknownSettingSentence("LIBREDB_AGENT_ENABLED", "unread"),
      code: "LLM_CONFIG",
      statusCode: 503,
    });
    expect(resolveAgentLedgerWorld).not.toHaveBeenCalled();
    expect(asked).not.toHaveBeenCalled();
  });

  test("answers 503 with the sentence to everyone who is signed in, and asks nobody", async () => {
    for (const person of [
      { username: "ada", role: "user" },
      { username: "bob", role: "user" },
      { username: "root", role: "admin" },
    ] as const) {
      session = person;
      const response = await call();
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({
        error: unknownSettingSentence("LLM_MODEL", "refused"),
        code: "LLM_CONFIG",
        statusCode: 503,
      });
    }
    expect(resolveAgentLedgerWorld).not.toHaveBeenCalled();
    expect(asked).not.toHaveBeenCalled();
  });

  test("answers 401 without a session", async () => {
    session = null;
    expect((await call()).status).toBe(401);
  });

  test("answers 404 where the agent is switched off", async () => {
    process.env[AGENT_ENABLED_ENV] = "false";
    expect((await call()).status).toBe(404);
  });
});

describe("DELETE runs/[runId] while a setting of the model is unknown", () => {
  const stop = (runId: string) => run.DELETE(send(`runs/${runId}`, "DELETE"), params({ runId }));

  afterAll(async () => {
    expect(await releaseLedgerFolders()).toEqual([]);
  });

  /** A run of ada's that is being answered. */
  async function runningRun(): Promise<string> {
    const world = localWorldAt(ledgerFolder("agent-stop-settings-unknown-"));
    resolveAgentLedgerWorld.mockImplementation(async () => world);
    const service = await getAgentRunService();
    const { runId } = await service.start({
      mode: "planning",
      workflowType: "investigation",
      actor: { sessionId: "ada", role: "user" },
      connectionId: "seed:orders",
      objective: "How many?",
    });
    await service.markRunning(runId);
    return runId;
  }

  test("stops the answer for the person who asked, and is not found by anyone else", async () => {
    const runId = await runningRun();
    const signal = await (await getAgentRunService()).claimDrive(runId);
    try {
      for (const role of ["user", "admin"] as const) {
        session = { username: "bob", role };
        expect((await stop(runId)).status).toBe(404);
      }
      expect(signal.aborted).toBe(false);

      session = { username: "ada", role: "user" };
      const response = await stop(runId);
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ cancellationRequested: true });
      expect(signal.aborted).toBe(true);
      expect(asked).not.toHaveBeenCalled();
    } finally {
      await (await getAgentRunService()).releaseDrive(runId);
    }
  });

  test("answers 401 without a session", async () => {
    session = null;
    expect((await stop("arun_1")).status).toBe(401);
  });

  test("stays closed while the agent is off for another reason", async () => {
    const runId = await runningRun();
    process.env[AGENT_ENABLED_ENV] = "false";
    expect((await stop(runId)).status).toBe(404);
    delete process.env[AGENT_ENABLED_ENV];
    remove();
    remove = useStoredSettings({ ...NOTHING_FOR_THE_AGENT, LLM_CONTEXT_WINDOW: "abc" });
    expect((await stop(runId)).status).toBe(404);
  });
});

test("a request to an agent that is off prints the line about a misspelled provider once", async () => {
  remove();
  remove = useStoredSettings(NOTHING_FOR_THE_AGENT);
  process.env.LLM_PROVIDER = "opnai";
  delete process.env.LLM_API_KEY;
  const printed = spyOn(console, "error").mockImplementation(() => {});
  try {
    expect((await conversations.GET(get("conversations"))).status).toBe(404);
    expect(printed.mock.calls.filter(([line]) => String(line).includes("Invalid provider"))).toHaveLength(1);
  } finally {
    printed.mockRestore();
  }
});
