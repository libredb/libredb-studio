/**
 * What the three AI routes answer and log when the model's server fails. The providers and the server are real; only the
 * session is a stand-in.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import { MODEL_KEY_WITHHELD } from "@/lib/llm/utils/model-secrets";
import { configureAgentModel, restoreAgentModel } from "../../helpers/agent-model-env";
import { type AnsweringModelServer, refusal, startAnsweringModelServer } from "../../helpers/answering-model-server";
import { captureConsole } from "../../helpers/console-lines";
import { createMockRequest } from "../../helpers/mock-next";

const session = { role: "user", username: "ada" };
mock.module("@/lib/auth", () => ({
  getSession: mock(async () => session),
  readSession: mock(async () => ({ kind: "authenticated", session })),
}));

const { POST: explain } = await import("@/app/api/ai/explain/route");
const { POST: describeSchema } = await import("@/app/api/ai/describe-schema/route");
const { POST: querySafety } = await import("@/app/api/ai/query-safety/route");

const ROUTES = [
  ["explain", explain, { query: "SELECT 1", explainPlan: {} }],
  ["describe-schema", describeSchema, { schemaContext: "orders(id)" }],
  ["query-safety", querySafety, { query: "SELECT 1", databaseType: "sql" }],
] as const;

const realSetTimeout = globalThis.setTimeout;
let server: AnsweringModelServer;
let logged: ReturnType<typeof captureConsole>;
let backoff: ReturnType<typeof spyOn>;
let key = "";

beforeAll(async () => {
  server = await startAnsweringModelServer();
});
afterAll(() => server.stop());

beforeEach(() => {
  clearRateLimitState();
  configureAgentModel();
  key = `sk-${randomUUID()}`;
  process.env.LLM_PROVIDER = "custom";
  process.env.LLM_API_KEY = key;
  process.env.LLM_API_URL = `http://${server.host}/v1`;
  // The routes wait one and two seconds before they ask again; the other timers keep their time.
  backoff = spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, ms?: number) =>
    realSetTimeout(run, ms === 1_000 || ms === 2_000 ? 0 : ms)) as unknown as typeof setTimeout);
  logged = captureConsole();
});
afterEach(() => {
  logged.restore();
  backoff.mockRestore();
  restoreAgentModel();
});

describe.each(ROUTES)("POST /api/ai/%s", (name, route, body) => {
  async function answered(): Promise<{ status: number; text: string }> {
    const response = await route(createMockRequest(`/api/ai/${name}`, { method: "POST", body }) as never);
    return { status: response.status, text: await response.text() };
  }

  test.each([
    ["a 400", 400, (said: string) => ({ error: { message: said } })],
    ["a 500", 500, (said: string) => ({ error: { message: said } })],
    ["a JSON body of another shape", 400, (said: string) => ({ detail: [{ msg: "refused", input: said }] })],
  ])("%s that repeats the key", async (_, status, bodyOf) => {
    server.answer = refusal(status, bodyOf(`Cannot serve ${key}`));
    const { status: answeredStatus, text } = await answered();
    expect(answeredStatus).toBe(502);
    expect(JSON.parse(text)).toMatchObject({
      error: `HTTP ${status}: ${MODEL_KEY_WITHHELD}`,
      code: "LLM_STREAM",
      retryable: true,
    });
    expect(logged.text()).toContain("LLM stream error");
    expect(`${text}\n${logged.text()}`).not.toContain(key);
  });

  test("a key the server masked keeps the rest of its sentence", async () => {
    server.answer = refusal(400, { error: { message: `The key sk-...${key.slice(-4)} may not use m.` } });
    const { text } = await answered();
    expect(JSON.parse(text).error).toBe("Custom API error: The key *** may not use m.");
    expect(`${text}\n${logged.text()}`).not.toContain(`...${key.slice(-4)}`);
  });

  test("a server that repeats the path it was asked for", async () => {
    const token = randomUUID();
    process.env.LLM_API_URL = `http://${server.host}/v1?api_key=${token}`;
    server.answer = (response, request) =>
      refusal(404, { message: `Route ${request.method}:${request.url} not found` })(response, request);
    const { status, text } = await answered();
    expect(status).toBe(502);
    expect(JSON.parse(text).error).toContain("Route POST:/v1/chat/completions not found");
    expect(`${text}\n${logged.text()}`).not.toContain(token);
  });

  test("an address with a user name and a password", async () => {
    const [user, password] = [randomUUID(), `p@ss${randomUUID()}`];
    process.env.LLM_API_URL = `http://${user}:${password}@${server.host}/v1`;
    // Node's fetch refuses such an address with this sentence. Bun's sends the request.
    const refused = spyOn(globalThis, "fetch").mockImplementation((async (input: string | URL | Request) => {
      throw new TypeError(`Request cannot be constructed from a URL that includes credentials: ${String(input)}`);
    }) as unknown as typeof fetch);
    try {
      const { status, text } = await answered();
      expect(status).toBe(502);
      expect(JSON.parse(text).error).toBe(
        `Request cannot be constructed from a URL that includes credentials: http://${server.host}/v1/chat/completions`,
      );
      expect(logged.text()).toContain(`apiUrl=http://${server.host}/v1`);
      for (const secret of [user, password]) expect(`${text}\n${logged.text()}`).not.toContain(secret);
    } finally {
      refused.mockRestore();
    }
  });
});
