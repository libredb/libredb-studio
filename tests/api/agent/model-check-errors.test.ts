/**
 * What `POST /api/agent/runs` answers and logs when the model's server refuses the check before a run. The route, the
 * check and the server are real; the session, the connection and what opens and drives a run are stand-ins.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { resetAgentCapabilityCache } from "@/lib/agent/capability-gate";
import { AGENT_ENABLED_ENV } from "@/lib/agent/config";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import * as realAuth from "@/lib/auth";
import { forgetServerCatalog, installServerCatalog } from "@/lib/db/server-catalog";
import { MODEL_KEY_WITHHELD } from "@/lib/llm/utils/model-secrets";
import * as realSeed from "@/lib/seed/resolve-connection";
import { configureAgentModel, restoreAgentModel } from "../../helpers/agent-model-env";
import { type AnsweringModelServer, refusal, startAnsweringModelServer } from "../../helpers/answering-model-server";
import { servingCommittedPackages } from "../../helpers/committed-package-catalog";
import { captureConsole } from "../../helpers/console-lines";
import { createMockRequest } from "../../helpers/mock-next";
import { servedResolveOver } from "../../helpers/served-resolve";

const session = { role: "user", username: "ada" };
const CONNECTION = { id: "seed:sales", name: "Sales", type: "postgres", database: "sales" };
const start = mock(async (input: object) => ({ ...input, runId: "arun_new", status: "queued" }));
mock.module("@/lib/auth", () => ({ ...realAuth, readSession: async () => ({ kind: "authenticated", session }) }));
mock.module("@/lib/seed/resolve-connection", () => ({
  ...realSeed,
  resolveServedConnection: servedResolveOver(async () => CONNECTION as never),
}));
mock.module("@/lib/agent/runtime", () => ({
  getAgentRunService: async () => ({ start }),
  driveAgentRun: async () => undefined,
}));

const { POST } = await import("@/app/api/agent/runs/route");

const savedFlag = process.env[AGENT_ENABLED_ENV];
let server: AnsweringModelServer;
let logged: ReturnType<typeof captureConsole>;
let key = "";
let asked = 0;

beforeAll(async () => {
  installServerCatalog(servingCommittedPackages("provider-postgres"));
  server = await startAnsweringModelServer();
});
afterAll(async () => {
  forgetServerCatalog();
  await server.stop();
});

beforeEach(() => {
  delete process.env[AGENT_ENABLED_ENV];
  clearRateLimitState();
  resetAgentCapabilityCache();
  configureAgentModel();
  key = `sk-${randomUUID()}`;
  process.env.LLM_PROVIDER = "custom";
  process.env.LLM_MODEL = "m";
  process.env.LLM_API_KEY = key;
  process.env.LLM_API_URL = `http://${server.host}/v1`;
  start.mockClear();
  asked = 0;
  logged = captureConsole();
});
afterEach(() => {
  logged.restore();
  restoreAgentModel();
  if (savedFlag === undefined) delete process.env[AGENT_ENABLED_ENV];
  else process.env[AGENT_ENABLED_ENV] = savedFlag;
});

/** Asks a question of a server that gives this answer. */
async function ask(answer: AnsweringModelServer["answer"], permission = "read-data") {
  server.answer = (response, request) => {
    asked += 1;
    answer(response, request);
  };
  const body = { permission, objective: "which orders are late", connectionId: CONNECTION.id };
  const response = await POST(createMockRequest("/api/agent/runs", { method: "POST", body }));
  return { status: response.status, text: await response.text() };
}

const saying = (message: string, status = 400) => refusal(status, { error: { message } });

describe("a server that refuses the check before a run", () => {
  test.each([400, 422])("a %i that repeats the key", async (status) => {
    const answered = await ask(saying(`Cannot serve ${key}`, status));

    expect(answered.status).toBe(422);
    expect(JSON.parse(answered.text).error).toContain(`with HTTP ${status}: ${MODEL_KEY_WITHHELD}`);
    expect(logged.text()).toContain("Model refused an agent run");
    expect(`${answered.text}\n${logged.text()}`).not.toContain(key);
    expect(start).not.toHaveBeenCalled();
  });

  test("a key that the cut of a long text goes through", async () => {
    const { text } = await ask(saying(`${"x".repeat(190)} ${key}`));

    expect(JSON.parse(text).error).toContain(MODEL_KEY_WITHHELD);
    expect(text).not.toContain(key.slice(0, 8));
  });

  test.each(["user name", "password"])("a %s of the address", async (which) => {
    const [user, password] = [randomUUID(), randomUUID()];
    process.env.LLM_API_URL = `http://${user}:${password}@${server.host}/v1`;
    const { status, text } = await ask(saying(`No access for ${which === "password" ? password : user}`));

    expect(status).toBe(422);
    expect(JSON.parse(text).error).toContain(MODEL_KEY_WITHHELD);
    for (const secret of [user, password]) expect(`${text}\n${logged.text()}`).not.toContain(secret);
  });

  test("a key the server masked keeps the rest of its sentence", async () => {
    const { text } = await ask(saying(`The key sk-...${key.slice(-4)} may not use tools.`));

    expect(JSON.parse(text).error).toContain("with HTTP 400: The key *** may not use tools. Configure");
  });

  test("the server's own words stay", async () => {
    const { status, text } = await ask(saying("m does not support tools"));

    expect(status).toBe(422);
    expect(JSON.parse(text).error).toContain("with HTTP 400: m does not support tools. Configure");
  });
});

describe("a check that lets the run start", () => {
  test("a model that is asked in prose: what it called is in no answer, no log line and no run", async () => {
    const call = { index: 0, id: "c1", type: "function", function: { name: `tool_${key}`, arguments: "{}" } };
    const chunk = (delta: object, finish: string | null) =>
      `data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", created: 1, model: "m", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
    const { status, text } = await ask((response) => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end(
        `${chunk({ role: "assistant", tool_calls: [call] }, null)}${chunk({}, "tool_calls")}data: [DONE]\n\n`,
      );
    });

    expect(status).toBe(202);
    expect(start.mock.calls).toEqual([[expect.objectContaining({ toolProtocol: "prompted" })]]);
    expect(logged.text()).toContain("ask for them in prose instead");
    expect(`${text}\n${logged.text()}\n${JSON.stringify(start.mock.calls)}`).not.toContain(key);
  });

  test("a check that decided nothing logs the kind of the failure only", async () => {
    const { status, text } = await ask(saying(`Overloaded for ${key}`, 503));

    expect(status).toBe(202);
    expect(logged.text()).toContain("error=LLMStreamError");
    expect(`${text}\n${logged.text()}`).not.toContain(key);
  });

  test("a question that only gets suggestions asks the server nothing", async () => {
    const { status, text } = await ask(saying(`Cannot serve ${key}`), "suggest-only");

    expect(status).toBe(202);
    expect(asked).toBe(0);
    expect(`${text}\n${logged.text()}`).not.toContain(key);
  });
});
