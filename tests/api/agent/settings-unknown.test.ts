/**
 * What the agent's routes answer while a setting of its model is not known: 503 with the sentence, to whoever is signed
 * in and before anything is looked up, so a conversation is not called gone and nobody learns whether one exists.
 *
 * Every route handler is the real one. Replaced: the session read, which needs a request scope, and the ledger's world,
 * which no route may ask for here.
 */
import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { AGENT_ENABLED_ENV } from "@/lib/agent/config";
import * as realRunStore from "@/lib/agent/run-store";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import * as realAuth from "@/lib/auth";
import { unknownSettingSentence } from "@/lib/settings/unknown";
import { configureAgentModel, restoreAgentModel } from "../../helpers/agent-model-env";
import { createMockRequest } from "../../helpers/mock-next";
import { NOTHING_FOR_THE_MODEL, useStoredSettings } from "../../helpers/stored-settings";

let session: { username: string; role: "admin" | "user" } | null = null;
const resolveAgentLedgerWorld = mock(async () => {
  throw new Error("the ledger was opened");
});

mock.module("@/lib/agent/run-store", () => ({ ...realRunStore, resolveAgentLedgerWorld }));
mock.module("@/lib/auth", () => ({
  ...realAuth,
  getSession: async () => session,
  readSession: async () => (session === null ? { kind: "anonymous" } : { kind: "authenticated", session }),
}));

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
  ["DELETE runs/[runId]", () => run.DELETE(send("runs/arun_1", "DELETE"), params({ runId: "arun_1" }))],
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
  resolveAgentLedgerWorld.mockClear();
  // The provider and the key are in the environment, and only the model's name is not known.
  remove = useStoredSettings({ ...NOTHING_FOR_THE_MODEL, LLM_MODEL: { unknown: "refused" } });
  asked = spyOn(globalThis, "fetch");
});
afterEach(() => {
  asked.mockRestore();
  remove();
  restoreAgentModel();
  if (savedFlag === undefined) delete process.env[AGENT_ENABLED_ENV];
  else process.env[AGENT_ENABLED_ENV] = savedFlag;
});

describe.each(ROUTES)("%s while a setting of the model is unknown", (_, call) => {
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
