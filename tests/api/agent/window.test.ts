/**
 * GET /api/agent/window (#3883): how many tokens the configured model is served with, for the panel's model line.
 */
import { afterAll, afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { AGENT_ENABLED_ENV } from "@/lib/agent/config";
import * as realAuth from "@/lib/auth";
import * as answers from "../../fixtures/agent/window/server-answers";
import { configureAgentModel, restoreAgentModel } from "../../helpers/agent-model-env";
import { parseResponseJSON } from "../../helpers/mock-next";
import {
  type StandInModelServer,
  type StandInOptions,
  startStandInModelServer,
} from "../../helpers/stand-in-model-server";
import { NOTHING_FOR_THE_AGENT, settingsChecks, useStoredSettings } from "../../helpers/stored-settings";

const mockGetSession = mock(async (): Promise<{ role: string; username: string } | null> => null);
mock.module("@/lib/auth", () => ({ ...realAuth, getSession: mockGetSession }));

const { GET } = await import("@/app/api/agent/window/route");

const asked: string[] = [];
let inMemory: unknown = answers.OLLAMA_NOTHING_LOADED;
const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch(request) {
    const route = `${request.method} ${new URL(request.url).pathname}`;
    asked.push(route);
    if (route === "GET /api/ps") return Response.json(inMemory);
    if (route === "GET /v1/models") return Response.json(answers.VLLM_MODELS);
    return Response.json({}, { status: 404 });
  },
});
const origin = `http://127.0.0.1:${server.port}`;
afterAll(() => server.stop(true));

const savedFlag = process.env[AGENT_ENABLED_ENV];

beforeEach(() => {
  asked.length = 0;
  delete process.env[AGENT_ENABLED_ENV];
  configureAgentModel();
  process.env.LLM_PROVIDER = "custom";
  process.env.LLM_MODEL = "tiny";
  process.env.LLM_API_URL = `${origin}/v1`;
  mockGetSession.mockResolvedValue({ role: "user", username: "ada" });
});

afterEach(() => {
  restoreAgentModel();
  if (savedFlag === undefined) delete process.env[AGENT_ENABLED_ENV];
  else process.env[AGENT_ENABLED_ENV] = savedFlag;
});

describe("GET /api/agent/window", () => {
  test("without a session it is 401 and no server is asked", async () => {
    mockGetSession.mockResolvedValue(null);

    const response = await GET();

    expect(response.status).toBe(401);
    expect(asked).toEqual([]);
  });

  test("has the stored settings checked after the session, before it reads any", async () => {
    const remove = useStoredSettings(NOTHING_FOR_THE_AGENT, () => {
      process.env[AGENT_ENABLED_ENV] = "false";
    });
    try {
      mockGetSession.mockResolvedValue(null);
      expect((await GET()).status).toBe(401);
      expect(settingsChecks()).toBe(0);
      mockGetSession.mockResolvedValue({ role: "user", username: "ada" });
      expect((await GET()).status).toBe(404);
      expect(settingsChecks()).toBe(1);
      expect(asked).toEqual([]);
    } finally {
      remove();
    }
  });

  test("without an agent there is nothing to say about its model", async () => {
    process.env[AGENT_ENABLED_ENV] = "false";

    expect((await GET()).status).toBe(404);
    expect(asked).toEqual([]);
  });

  test("a user reads the model and its window, and not where it was asked", async () => {
    const response = await GET();

    expect(response.status).toBe(200);
    expect(await parseResponseJSON<unknown>(response)).toEqual({
      model: "tiny",
      window: { total: 32_768, basis: "served", overflow: "error" },
    });
  });

  test("an administrator also reads the address and the paths that were asked", async () => {
    mockGetSession.mockResolvedValue({ role: "admin", username: "root" });

    expect(await parseResponseJSON<unknown>(await GET())).toEqual({
      model: "tiny",
      window: { total: 32_768, basis: "served", overflow: "error" },
      asked: { address: origin, paths: ["/v1/models"] },
    });
  });

  test("a path that holds the key is not shown", async () => {
    mockGetSession.mockResolvedValue({ role: "admin", username: "root" });
    const key = randomUUID();
    process.env.LLM_API_KEY = key;
    process.env.LLM_API_URL = `${origin}/${key}/v1`;
    const text = await (await GET()).text();
    expect(asked).toContain(`GET /${key}/v1/models`);
    expect(JSON.parse(text).asked.address).toBe(origin);
    expect(JSON.parse(text).asked.paths).toContain("***");
    expect(text).not.toContain(key);
  });

  test.each(["", "http://"])(
    "an address that is no URL shows none of its user name and password: %p",
    async (scheme) => {
      mockGetSession.mockResolvedValue({ role: "admin", username: "root" });
      const [user, password] = [randomUUID(), randomUUID()];
      process.env.LLM_API_URL = `${scheme}${user}:${password}@model.internal:port/v1`;

      const text = await (await GET()).text();

      expect(JSON.parse(text).asked.address).toBe("(an address Studio cannot read)");
      for (const secret of [user, password]) expect(text).not.toContain(secret);
    },
  );

  test("an Ollama model that is not in memory is reported as that, and never loaded", async () => {
    process.env.LLM_PROVIDER = "ollama";
    process.env.LLM_MODEL = "qwen3:0.6b";
    inMemory = answers.OLLAMA_NOTHING_LOADED;

    expect(await parseResponseJSON<unknown>(await GET())).toEqual({ model: "qwen3:0.6b", notLoaded: true });
    expect(asked).toEqual(["GET /api/ps"]);
  });
});

/** The table of fixes of #3884, each row through the route, because the role and the server are known only there. */
describe("how to fix a window under 32,768", () => {
  let standIn: StandInModelServer;

  afterEach(async () => {
    await standIn.stop();
  });

  async function fixOf(options: StandInOptions, role = "admin", provider = "custom"): Promise<unknown> {
    standIn = await startStandInModelServer({ window: 4_096, ...options });
    process.env.LLM_PROVIDER = provider;
    process.env.LLM_MODEL = standIn.model;
    process.env.LLM_API_URL = standIn.baseUrl;
    mockGetSession.mockResolvedValue({ role, username: "ada" });
    return (await parseResponseJSON<{ fix?: unknown }>(await GET())).fix;
  }

  test("a user is sent to an administrator", async () => {
    expect(await fixOf({ states: "ollama" }, "user")).toBe("Ask your administrator to raise it.");
  });

  test("the setting is named where it decided", async () => {
    process.env.LLM_CONTEXT_WINDOW = "16384";
    expect(await fixOf({ states: "ollama", window: 65_536 })).toBe(
      "Raise LLM_CONTEXT_WINDOW or remove it, and restart Studio.",
    );
  });

  test("a setting saved on the page is raised on the page", async () => {
    const remove = useStoredSettings({ ...NOTHING_FOR_THE_AGENT, LLM_CONTEXT_WINDOW: "16384" });
    try {
      expect(await fixOf({ states: "ollama", window: 65_536 })).toBe(
        "Raise the context window on Admin, Settings, or clear it there.",
      );
    } finally {
      remove();
    }
  });

  test.each(["ollama", "custom"])("an Ollama configured as %s is told as an Ollama", async (provider) => {
    expect(await fixOf({ states: "ollama" }, "admin", provider)).toBe(
      "Set OLLAMA_CONTEXT_LENGTH=32768 on the Ollama server and restart it.",
    );
  });

  test("a llama.cpp is told its own switch", async () => {
    expect(await fixOf({ states: "llama.cpp" })).toBe(
      "Start llama.cpp with -c 32768, or with 32768 for each slot where you set -np.",
    );
  });

  test("any other server is told the size", async () => {
    expect(await fixOf({ states: "vllm" })).toBe(
      "Start the model server with a context window of at least 32,768 tokens.",
    );
  });

  test("nothing is to be fixed from 32,768 on, for a window that is not stated, and for a model not in memory", async () => {
    expect(await fixOf({ states: "vllm", window: 32_768 })).toBeUndefined();
    await standIn.stop();
    expect(await fixOf({ states: "nothing" })).toBeUndefined();
    await standIn.stop();
    expect(await fixOf({ states: "ollama", loaded: false })).toBeUndefined();
  });

  test("which server answered is not said to anyone", async () => {
    standIn = await startStandInModelServer({ window: 4_096 });
    process.env.LLM_MODEL = standIn.model;
    process.env.LLM_API_URL = standIn.baseUrl;
    mockGetSession.mockResolvedValue({ role: "admin", username: "root" });

    expect(Object.keys(await parseResponseJSON<object>(await GET())).sort()).toEqual([
      "asked",
      "fix",
      "model",
      "window",
    ]);
  });
});
