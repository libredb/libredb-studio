import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { modelWindowAnswer, WINDOW_ANSWER_TTL_MS, windowForQuestion } from "@/lib/agent/model-window";
import { resolveAgentProviderAdapter } from "@/lib/agent/provider-registry";
import { LLMConfigError } from "@/lib/llm/types";
import { resolveConfig } from "@/lib/llm/utils/config";
import * as answers from "../../../fixtures/agent/window/server-answers";
import { configureAgentModel, restoreAgentModel } from "../../../helpers/agent-model-env";

/**
 * When the window is read again and when it is kept (#3883): a served one at every question, a declared one once in the
 * life of the process, a failure never, and the panel's answer for five seconds.
 */

let server: ReturnType<typeof Bun.serve>;
let asked: string[];
let routes: Record<string, () => unknown>;

beforeEach(() => {
  asked = [];
  routes = {};
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(request) {
      const key = `${request.method} ${new URL(request.url).pathname}`;
      asked.push(key);
      const answer = routes[key]?.();
      return answer === undefined ? Response.json({}, { status: 404 }) : Response.json(answer);
    },
  });
  configureAgentModel();
  // A port of its own for every test, so nothing kept for one server answers for another.
  configure("custom", "m");
});

afterEach(async () => {
  restoreAgentModel();
  await server.stop(true);
});

function configure(provider: string, model: string): void {
  process.env.LLM_PROVIDER = provider;
  process.env.LLM_MODEL = model;
  process.env.LLM_API_URL = `http://127.0.0.1:${server.port}/v1`;
}

const list = (entry: Record<string, unknown>) => () => ({ data: [{ id: "m", ...entry }] });

describe("the window a question starts with", () => {
  test("a served window is read again for every question", async () => {
    let served = 32_768;
    routes["GET /v1/models"] = () => list({ max_model_len: served })();

    expect(await windowForQuestion(resolveConfig(), 1_000)).toEqual({
      total: 32_768,
      basis: "served",
      overflow: "error",
    });
    served = 8_192;
    expect((await windowForQuestion(resolveConfig(), 1_000)).total).toBe(8_192);
  });

  test("an Ollama model loaded with another size between two questions is seen", async () => {
    configure("ollama", "qwen3:0.6b");
    let size = 4_096;
    routes["GET /api/ps"] = () => answers.ollamaLoaded("qwen3:0.6b", size);
    routes["POST /api/generate"] = () => answers.OLLAMA_LOAD_DONE;

    expect(await windowForQuestion(resolveConfig(), 1_000)).toEqual({
      total: 4_096,
      basis: "served",
      overflow: "silent",
    });
    size = 32_768;
    expect((await windowForQuestion(resolveConfig(), 1_000)).total).toBe(32_768);
  });

  test("a declared window is asked for once", async () => {
    routes["GET /v1/models"] = list({ context_window: 131_072 });

    await windowForQuestion(resolveConfig(), 1_000);
    expect(await windowForQuestion(resolveConfig(), 1_000)).toEqual({
      total: 131_072,
      basis: "declared",
      overflow: "error",
    });
    expect(asked).toEqual(["GET /v1/models"]);
  });

  test("a declared window is kept for its own model alone", async () => {
    routes["GET /v1/models"] = () => ({
      data: [
        { id: "m", context_window: 131_072 },
        { id: "n", context_window: 65_536 },
      ],
    });

    await windowForQuestion(resolveConfig(), 1_000);
    configure("custom", "n");
    expect((await windowForQuestion(resolveConfig(), 1_000)).total).toBe(65_536);
  });

  test("a llama.cpp router's window is read once its model is loaded, and the trained length never", async () => {
    configure("custom", "DeepSeek-R1-0528-Qwen3-8B-Q8_0");
    routes["GET /v1/models"] = () => answers.LLAMA_CPP_ROUTER_UNLOADED;
    expect(await windowForQuestion(resolveConfig(), 1_000)).toEqual({
      total: 32_768,
      basis: "assumed",
      overflow: "error",
    });

    routes["GET /v1/models"] = () => answers.LLAMA_CPP_ROUTER_LOADED;
    expect(await windowForQuestion(resolveConfig(), 1_000)).toEqual({
      total: 4_096,
      basis: "served",
      overflow: "error",
    });
  });

  test("a server that did not answer is asked again", async () => {
    expect(await windowForQuestion(resolveConfig(), 1_000)).toEqual({
      total: 32_768,
      basis: "assumed",
      overflow: "error",
    });
    routes["GET /v1/models"] = list({ context_window: 131_072 });
    expect((await windowForQuestion(resolveConfig(), 1_000)).total).toBe(131_072);
  });

  test("LLM_CONTEXT_WINDOW takes part, and a value that is no number of tokens is refused before anything is asked", async () => {
    routes["GET /v1/models"] = list({ max_model_len: 32_768 });
    process.env.LLM_CONTEXT_WINDOW = "16384";
    expect(await windowForQuestion(resolveConfig(), 1_000)).toEqual({
      total: 16_384,
      basis: "setting",
      stated: 32_768,
      statedBasis: "served",
      overflow: "error",
    });

    asked.length = 0;
    process.env.LLM_CONTEXT_WINDOW = "32k";
    await expect(windowForQuestion(resolveConfig(), 1_000)).rejects.toThrow(LLMConfigError);
    expect(asked).toEqual([]);
  });
});

test("a question reads the window of the configuration it is handed, whatever is configured by then", async () => {
  routes["GET /v1/models"] = () => ({
    data: [
      { id: "m", max_model_len: 32_768 },
      { id: "n", max_model_len: 8_192 },
    ],
  });
  const began = resolveConfig();
  configure("custom", "n");
  process.env.LLM_CONTEXT_WINDOW = "4096";

  expect(await windowForQuestion(began, 1_000)).toEqual({ total: 32_768, basis: "served", overflow: "error" });
});

describe("the window the panel asks for", () => {
  test("names the server where its answer tells which one it is", async () => {
    routes["GET /v1/models"] = list({ meta: { n_ctx: 8_192 } });
    expect(await modelWindowAnswer()).toMatchObject({ window: { total: 8_192 }, server: "llama.cpp" });
  });

  test("answers the model, its window and what was asked", async () => {
    routes["GET /v1/models"] = list({ max_model_len: 32_768 });

    expect(await modelWindowAnswer()).toEqual({
      model: "m",
      window: { total: 32_768, basis: "served", overflow: "error" },
      asked: { address: `http://127.0.0.1:${server.port}`, paths: ["/v1/models"] },
    });
  });

  test("an Ollama model that is not in memory is not loaded by asking", async () => {
    configure("ollama", "qwen3:0.6b");
    routes["GET /api/ps"] = () => answers.OLLAMA_NOTHING_LOADED;

    expect(await modelWindowAnswer()).toEqual({
      model: "qwen3:0.6b",
      notLoaded: true,
      asked: { address: `http://127.0.0.1:${server.port}`, paths: ["/api/ps"] },
      server: "ollama",
    });
    expect(asked).toEqual(["GET /api/ps"]);
  });

  test("callers at the same moment share one answer, and it is kept for five seconds", async () => {
    let served = 32_768;
    routes["GET /v1/models"] = () => list({ max_model_len: served })();
    const realNow = Date.now;
    try {
      await Promise.all([modelWindowAnswer(), modelWindowAnswer(), modelWindowAnswer()]);
      served = 8_192;
      await modelWindowAnswer();
      expect(asked).toEqual(["GET /v1/models"]);

      Date.now = () => realNow() + WINDOW_ANSWER_TTL_MS + 1;
      expect(await modelWindowAnswer()).toMatchObject({ window: { total: 8_192 } });
    } finally {
      Date.now = realNow;
    }
    expect(WINDOW_ANSWER_TTL_MS).toBe(5_000);
  });

  test("callers share a failed reading, and it is kept for five seconds as an answer is", async () => {
    routes["GET /v1/models"] = list({ max_model_len: 32_768 });
    const failure = new Error("window read failed");
    const read = spyOn(resolveAgentProviderAdapter("custom"), "readWindow").mockRejectedValueOnce(failure);
    try {
      const results = await Promise.allSettled([modelWindowAnswer(), modelWindowAnswer()]);
      expect(results).toEqual([
        { status: "rejected", reason: failure },
        { status: "rejected", reason: failure },
      ]);
      await expect(modelWindowAnswer()).rejects.toBe(failure);
      expect(read).toHaveBeenCalledTimes(1);
    } finally {
      read.mockRestore();
    }

    const realNow = Date.now;
    try {
      Date.now = () => realNow() + WINDOW_ANSWER_TTL_MS + 1;
      expect(await modelWindowAnswer()).toMatchObject({ window: { total: 32_768 } });
    } finally {
      Date.now = realNow;
    }
    expect(asked).toEqual(["GET /v1/models"]);
  });

  test("a late failure leaves the newer configuration's answer in place", async () => {
    const pending = Promise.withResolvers<never>();
    const read = spyOn(resolveAgentProviderAdapter("custom"), "readWindow").mockReturnValueOnce(pending.promise);
    const older = modelWindowAnswer();
    read.mockRestore();

    configure("custom", "newer");
    routes["GET /v1/models"] = () => ({ data: [{ id: "newer", max_model_len: 8_192 }] });
    const newer = await modelWindowAnswer();
    pending.reject(new Error("older read failed"));
    await expect(older).rejects.toThrow("older read failed");
    expect(await modelWindowAnswer()).toBe(newer);
    expect(asked).toEqual(["GET /v1/models"]);
  });

  test("a question that read the window ends the kept answer, so a model it loaded is not called unloaded", async () => {
    configure("ollama", "qwen3:0.6b");
    routes["GET /api/ps"] = () => answers.OLLAMA_NOTHING_LOADED;
    expect(await modelWindowAnswer()).toMatchObject({ notLoaded: true });

    routes["GET /api/ps"] = () => answers.ollamaLoaded("qwen3:0.6b", 4_096);
    await windowForQuestion(resolveConfig(), 1_000);
    expect(await modelWindowAnswer()).toMatchObject({ window: { total: 4_096 } });
  });

  test("a changed configuration is not answered from the kept one", async () => {
    routes["GET /v1/models"] = list({ max_model_len: 32_768 });
    await modelWindowAnswer();
    process.env.LLM_CONTEXT_WINDOW = "16384";
    expect(await modelWindowAnswer()).toMatchObject({ window: { total: 16_384, basis: "setting" } });
  });

  test("an answer that arrives after the configuration changed does not take the place of the newer one", async () => {
    let release = (): void => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await server.stop(true);
    server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch() {
        asked.push("slow");
        await gate;
        return Response.json({ data: [{ id: "m", max_model_len: 32_768 }] });
      },
    });
    configure("custom", "m");
    const older = modelWindowAnswer();
    process.env.LLM_CONTEXT_WINDOW = "16384";
    const newer = modelWindowAnswer();
    release();
    await Promise.all([older, newer]);

    asked.length = 0;
    expect(await modelWindowAnswer()).toMatchObject({ window: { total: 16_384 } });
    expect(asked).toEqual([]);
  });
});
