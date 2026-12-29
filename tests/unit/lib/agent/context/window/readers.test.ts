import { afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  readCompatibleWindow,
  readGeminiWindow,
  readOllamaWindow,
  readOpenAIWindow,
  type WindowEndpoint,
} from "@/lib/agent/context/window/readers";
import * as answers from "../../../../../fixtures/agent/window/server-answers";

/**
 * Every reader against a real HTTP server on the loopback address, answering what the servers of #3883's table answer
 * (`tests/fixtures/agent/window/server-answers.ts`).
 */

interface Asked {
  readonly method: string;
  readonly path: string;
  readonly authorization: string | null;
  readonly body: string;
}

type Answer = unknown | ((asked: Asked) => Response | Promise<Response>);

const stops: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

/** A server that answers `"GET /path"` with the given body as JSON, or with what the function builds, and 404 otherwise. */
function serving(routes: Record<string, Answer>): { origin: string; asked: Asked[] } {
  const asked: Asked[] = [];
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      const entry: Asked = {
        method: request.method,
        path: new URL(request.url).pathname,
        authorization: request.headers.get("authorization"),
        body: await request.text(),
      };
      asked.push(entry);
      const answer = routes[`${entry.method} ${entry.path}`];
      if (answer === undefined) return Response.json({ detail: "Not Found" }, { status: 404 });
      return typeof answer === "function" ? (answer(entry) as Response) : Response.json(answer);
    },
  });
  stops.push(() => server.stop(true));
  return { origin: `http://127.0.0.1:${server.port}`, asked };
}

const endpoint = (origin: string, model: string, headers: Record<string, string> = {}): WindowEndpoint => ({
  model,
  baseUrl: `${origin}/v1`,
  headers,
});

const paths = (asked: readonly Asked[]): string[] => asked.map((entry) => `${entry.method} ${entry.path}`);

describe("an OpenAI-compatible server", () => {
  test.each([
    ["llama.cpp", answers.LLAMA_CPP_MODELS, "qwen3.6:35b", { tokens: 32_768, basis: "served" }],
    ["llama.cpp, asked by an alias", answers.LLAMA_CPP_MODELS, "qwen36", { tokens: 32_768, basis: "served" }],
    ["vLLM", answers.VLLM_MODELS, "tiny", { tokens: 32_768, basis: "served" }],
    ["SGLang", answers.SGLANG_MODELS, "tiny", { tokens: 32_768, basis: "served" }],
    [
      "OpenRouter, the smaller of the two",
      answers.OPENROUTER_MODELS,
      "qwen/qwen4-35b-a3b",
      { tokens: 500_000, basis: "declared" },
    ],
    ["context_window", answers.CONTEXT_WINDOW_MODELS, "hosted", { tokens: 131_072, basis: "declared" }],
    ["max_context_length", answers.MAX_CONTEXT_LENGTH_MODELS, "hosted", { tokens: 262_144, basis: "declared" }],
    [
      "max_input_tokens, which is an input limit too",
      answers.MAX_INPUT_TOKENS_MODELS,
      "hosted",
      { tokens: 200_000, basis: "declared", input: 200_000 },
    ],
  ])("%s", async (name, body, model, stated) => {
    const { origin, asked } = serving({ "GET /v1/models": body });

    const reading = await readCompatibleWindow(endpoint(origin, model), {});

    expect(reading).toEqual({
      address: origin,
      asked: ["/v1/models"],
      overflow: "error",
      outcome: stated as never,
      // Only a server whose answer tells it apart is named.
      ...(name.startsWith("llama.cpp") ? { server: "llama.cpp" } : {}),
    });
    expect(paths(asked)).toEqual(["GET /v1/models"]);
  });

  test("a context_length with no top provider is taken as it is", async () => {
    const { origin } = serving({ "GET /v1/models": { data: [{ id: "m", context_length: 65_536 }] } });

    expect((await readCompatibleWindow(endpoint(origin, "m"), {})).outcome).toEqual({
      tokens: 65_536,
      basis: "declared",
    });
  });

  test("the trained length alone is not a window", async () => {
    const { origin } = serving({ "GET /v1/models": answers.LLAMA_CPP_MODELS_TRAINED_ONLY });

    expect(await readCompatibleWindow(endpoint(origin, "qwen3.6:35b"), {})).toEqual({
      address: origin,
      asked: ["/v1/models", "/api/ps", "/api/v1/models"],
      overflow: "error",
      outcome: "not-stated",
    });
  });

  test("a llama.cpp router states nothing before the model is loaded, though it lists the trained length", async () => {
    const { origin } = serving({ "GET /v1/models": answers.LLAMA_CPP_ROUTER_UNLOADED });

    expect((await readCompatibleWindow(endpoint(origin, "DeepSeek-R1-0528-Qwen3-8B-Q8_0"), {})).outcome).toBe(
      "not-stated",
    );
  });

  test("a llama.cpp router's loaded model states what it is served with, and not the length beside it", async () => {
    const { origin } = serving({ "GET /v1/models": answers.LLAMA_CPP_ROUTER_LOADED });

    expect((await readCompatibleWindow(endpoint(origin, "DeepSeek-R1-0528-Qwen3-8B-Q8_0"), {})).outcome).toEqual({
      tokens: 4_096,
      basis: "served",
    });
  });

  test.each([
    ["vLLM", answers.VLLM_ADAPTER_MODELS],
    ["SGLang", answers.SGLANG_ADAPTER_MODELS],
  ])("%s: an adapter is served with the window of its base model", async (_server, list) => {
    const { origin } = serving({ "GET /v1/models": list });

    expect((await readCompatibleWindow(endpoint(origin, "adapter"), {})).outcome).toEqual({
      tokens: 8_192,
      basis: "served",
    });
  });

  test("a parent that states nothing is not followed to its own parent", async () => {
    const { origin } = serving({
      "GET /v1/models": {
        data: [
          { id: "adapter", parent: "middle" },
          { id: "middle", parent: "base" },
          { id: "base", max_model_len: 8_192 },
        ],
      },
    });

    expect((await readCompatibleWindow(endpoint(origin, "adapter"), {})).outcome).toBe("not-stated");
  });

  test("another model's entry is not this model's window", async () => {
    const { origin } = serving({ "GET /v1/models": answers.VLLM_MODELS });

    expect((await readCompatibleWindow(endpoint(origin, "tiny-2"), {})).outcome).toBe("not-stated");
  });

  test.each([0, -1, 1.5, "32768", null])("max_model_len %p is not a number of tokens", async (value) => {
    const { origin } = serving({ "GET /v1/models": { data: [{ id: "m", max_model_len: value }] } });

    expect((await readCompatibleWindow(endpoint(origin, "m"), {})).outcome).toBe("not-stated");
  });

  test.each([[[]], ["text"], [{ data: "text" }], [{ data: [null, "m"] }], [null]])(
    "a list of another shape is no answer: %p",
    async (body) => {
      const { origin } = serving({ "GET /v1/models": () => Response.json(body) });

      expect((await readCompatibleWindow(endpoint(origin, "m"), {})).outcome).toBe("not-stated");
    },
  );

  test("LM Studio: the smallest window the model is loaded with", async () => {
    const { origin, asked } = serving({
      "GET /v1/models": { data: [{ id: "qwen/qwen3-8b", object: "model" }] },
      "GET /api/ps": answers.LM_STUDIO_UNKNOWN_PATH,
      "GET /api/v1/models": answers.LM_STUDIO_MODELS,
    });

    const reading = await readCompatibleWindow(endpoint(origin, "qwen/qwen3-8b"), {});

    expect(reading.outcome).toEqual({ tokens: 8_192, basis: "served" });
    expect(reading.overflow).toBe("error");
    expect(paths(asked)).toEqual(["GET /v1/models", "GET /api/ps", "GET /api/v1/models"]);
  });

  test("LM Studio: a loaded instance is found by its own id", async () => {
    const { origin } = serving({ "GET /api/v1/models": answers.LM_STUDIO_MODELS });

    expect((await readCompatibleWindow(endpoint(origin, "qwen/qwen3-8b:2"), {})).outcome).toEqual({
      tokens: 8_192,
      basis: "served",
    });
  });

  test("LM Studio: a model that is only on disk has no window, whatever its maximum is", async () => {
    const { origin } = serving({ "GET /api/v1/models": answers.LM_STUDIO_MODELS });

    expect((await readCompatibleWindow(endpoint(origin, "openai/gpt-oss-20b"), {})).outcome).toBe("not-stated");
  });

  test("an Ollama behind this kind is read as Ollama, and loses text without an error", async () => {
    const { origin, asked } = serving({
      "GET /v1/models": answers.OLLAMA_OPENAI_MODELS,
      "GET /api/ps": answers.ollamaLoaded("qwen3:0.6b", 4_096),
    });

    expect(await readCompatibleWindow(endpoint(origin, "qwen3:0.6b"), {})).toEqual({
      address: origin,
      asked: ["/v1/models", "/api/ps"],
      overflow: "silent",
      outcome: { tokens: 4_096, basis: "served" },
      server: "ollama",
    });
    expect(paths(asked)).toEqual(["GET /v1/models", "GET /api/ps"]);
  });

  test("the base URL keeps its path for the list, and the server's own routes start at the origin", async () => {
    const { origin, asked } = serving({});

    await readCompatibleWindow({ model: "m", baseUrl: `${origin}/gateway/v1/`, headers: {} }, {});

    expect(paths(asked)).toEqual(["GET /gateway/v1/models", "GET /api/ps", "GET /api/v1/models"]);
  });
});

describe("Ollama", () => {
  /** An Ollama whose model is in memory only after `/api/generate` was asked for it. */
  function ollama(loadedWith: number, name = "qwen3:0.6b") {
    let loaded = false;
    return serving({
      "GET /api/ps": () =>
        Response.json(loaded ? answers.ollamaLoaded(name, loadedWith) : answers.OLLAMA_NOTHING_LOADED),
      "POST /api/generate": () => {
        loaded = true;
        return Response.json(answers.OLLAMA_LOAD_DONE);
      },
    });
  }

  test("a model that is not in memory is loaded for a question, and then read", async () => {
    const { origin, asked } = ollama(4_096);

    const reading = await readOllamaWindow(endpoint(origin, "qwen3:0.6b"), { loadTimeoutMs: 5_000 });

    expect(reading).toEqual({
      address: origin,
      asked: ["/api/ps", "/api/generate", "/api/ps"],
      overflow: "silent",
      outcome: { tokens: 4_096, basis: "served" },
      server: "ollama",
    });
    // The model and nothing else: no prompt, and no `num_ctx`, which the interface Studio uses ignores.
    expect(JSON.parse(asked[1].body)).toEqual({ model: "qwen3:0.6b" });
  });

  test("without a time to load in, nothing is loaded and the answer says so", async () => {
    const { origin, asked } = ollama(4_096);

    const reading = await readOllamaWindow(endpoint(origin, "qwen3:0.6b"), {});

    expect(reading.outcome).toBe("not-loaded");
    expect(reading.overflow).toBe("silent");
    expect(reading.server).toBe("ollama");
    expect(paths(asked)).toEqual(["GET /api/ps"]);
  });

  test("the kind `custom` loads it the same way", async () => {
    const { origin, asked } = ollama(4_096);

    const reading = await readCompatibleWindow(endpoint(origin, "qwen3:0.6b"), { loadTimeoutMs: 5_000 });

    expect(reading.outcome).toEqual({ tokens: 4_096, basis: "served" });
    expect(paths(asked)).toEqual(["GET /v1/models", "GET /api/ps", "POST /api/generate", "GET /api/ps"]);
  });

  test.each([
    ["llama3.2", "llama3.2:latest"],
    ["llama3.2:latest", "llama3.2"],
    ["registry.local:5000/team/llama3.2", "registry.local:5000/team/llama3.2:latest"],
  ])("%s is the loaded %s", async (configured, loaded) => {
    const { origin } = serving({ "GET /api/ps": answers.ollamaLoaded(loaded, 8_192) });

    expect((await readOllamaWindow(endpoint(origin, configured), {})).outcome).toEqual({
      tokens: 8_192,
      basis: "served",
    });
  });

  test("another tag of the same model is another model", async () => {
    const { origin } = serving({ "GET /api/ps": answers.ollamaLoaded("llama3.2:1b", 8_192) });

    expect((await readOllamaWindow(endpoint(origin, "llama3.2"), {})).outcome).toBe("not-loaded");
  });

  test("a model another program loaded with its own size is loaded for a question all the same, and then read", async () => {
    let size = 32_768;
    const { origin, asked } = serving({
      "GET /api/ps": () => Response.json(answers.ollamaLoaded("qwen3:0.6b", size)),
      "POST /api/generate": () => {
        size = 4_096;
        return Response.json(answers.OLLAMA_LOAD_DONE);
      },
    });

    expect((await readOllamaWindow(endpoint(origin, "qwen3:0.6b"), {})).outcome).toEqual({
      tokens: 32_768,
      basis: "served",
    });
    expect(paths(asked)).toEqual(["GET /api/ps"]);

    const forQuestion = await readOllamaWindow(endpoint(origin, "qwen3:0.6b"), { loadTimeoutMs: 5_000 });
    expect(forQuestion.outcome).toEqual({ tokens: 4_096, basis: "served" });
    expect(forQuestion.asked).toEqual(["/api/ps", "/api/generate", "/api/ps"]);
  });

  test("a loaded model whose entry has no window states none", async () => {
    const { origin } = serving({
      "GET /api/ps": answers.ollamaLoaded("qwen3:0.6b"),
      "POST /api/generate": answers.OLLAMA_LOAD_DONE,
    });

    const reading = await readOllamaWindow(endpoint(origin, "qwen3:0.6b"), { loadTimeoutMs: 5_000 });

    expect(reading.outcome).toBe("not-stated");
  });

  test("a load that is refused leaves the window unknown", async () => {
    const { origin } = serving({
      "GET /api/ps": answers.OLLAMA_NOTHING_LOADED,
      "POST /api/generate": () => Response.json({ error: "model 'x' not found" }, { status: 404 }),
    });

    const reading = await readOllamaWindow(endpoint(origin, "x"), { loadTimeoutMs: 5_000 });

    expect(reading.outcome).toBe("not-stated");
    expect(reading.overflow).toBe("silent");
  });

  // A gateway in front of Ollama can pass the list on and refuse the load. Without the listed number the drive would
  // count on the assumed window, on a server that drops what does not fit without an error.
  test.each([
    ["is refused", () => Response.json({ error: "forbidden" }, { status: 403 })],
    ["takes too long", () => Bun.sleep(300).then(() => Response.json(answers.OLLAMA_LOAD_DONE))],
  ])("a load that %s leaves the window the server lists", async (_name, load) => {
    const { origin, asked } = serving({
      "GET /api/ps": answers.ollamaLoaded("qwen3:0.6b", 4_096),
      "POST /api/generate": load,
    });

    const reading = await readOllamaWindow(endpoint(origin, "qwen3:0.6b"), { loadTimeoutMs: 50 });

    expect(reading.outcome).toEqual({ tokens: 4_096, basis: "served" });
    expect(reading.overflow).toBe("silent");
    expect(paths(asked)).toEqual(["GET /api/ps", "POST /api/generate", "GET /api/ps"]);
  });

  test("a load is bounded by the time it is given and not by the 3 seconds of the other requests", async () => {
    let loaded = false;
    const slow = serving({
      "GET /api/ps": () => Response.json(loaded ? answers.ollamaLoaded("m", 4_096) : answers.OLLAMA_NOTHING_LOADED),
      "POST /api/generate": async () => {
        await Bun.sleep(400);
        loaded = true;
        return Response.json(answers.OLLAMA_LOAD_DONE);
      },
    });

    expect((await readOllamaWindow(endpoint(slow.origin, "m"), { loadTimeoutMs: 50 })).outcome).toBe("not-stated");
    expect((await readOllamaWindow(endpoint(slow.origin, "m"), { loadTimeoutMs: 5_000 })).outcome).toEqual({
      tokens: 4_096,
      basis: "served",
    });
  });

  test("a server that does not answer is still taken for one that drops text silently", async () => {
    const { origin } = serving({});

    expect(await readOllamaWindow(endpoint(origin, "m"), { loadTimeoutMs: 5_000 })).toEqual({
      address: origin,
      asked: ["/api/ps"],
      overflow: "silent",
      outcome: "not-stated",
    });
  });
});

describe("Ollama Cloud", () => {
  const at = (baseUrl: string, model = "gpt-oss:120b"): WindowEndpoint => ({
    model,
    baseUrl,
    headers: { authorization: "Bearer secret" },
  });
  /** What stands in for the network: it answers `answer` to everything and keeps what it was asked. */
  function network(answer: unknown, status = 200) {
    const asked: { method?: string; url: string; body: unknown }[] = [];
    const fetch = async (url: string, init: RequestInit) => {
      asked.push({ method: init.method, url, body: init.body });
      return Response.json(answer, { status });
    };
    return { asked, fetch };
  }

  test.each([
    ["ollama", readOllamaWindow],
    ["custom", readCompatibleWindow],
    ["openai", readOpenAIWindow],
  ])("configured as `%s`, a model has the window the service states for it", async (_kind, read) => {
    const { asked, fetch } = network(answers.OLLAMA_CLOUD_MODEL);

    expect(await read(at("https://ollama.com/v1"), { fetch, loadTimeoutMs: 5_000 })).toEqual({
      address: "https://ollama.com",
      asked: ["/api/show"],
      overflow: "error",
      outcome: { tokens: 131_072, basis: "declared" },
    });
    // One request, and nothing is loaded: the service has every model it lists ready.
    expect(asked).toEqual([
      { method: "POST", url: "https://ollama.com/api/show", body: JSON.stringify({ model: "gpt-oss:120b" }) },
    ]);
  });

  test.each(["https://ollama.com/v1/", "https://Ollama.com/v1", "https://ollama.com:443/v1"])(
    "%s is the same service",
    async (baseUrl) => {
      const { fetch } = network(answers.OLLAMA_CLOUD_MODEL);

      const reading = await readOllamaWindow(at(baseUrl), { fetch });

      expect(reading.asked).toEqual(["/api/show"]);
      expect(reading.outcome).toEqual({ tokens: 131_072, basis: "declared" });
    },
  );

  test("a model whose architecture has no name has its window all the same", async () => {
    const { fetch } = network(answers.OLLAMA_CLOUD_UNNAMED_MODEL);

    const reading = await readOllamaWindow(at("https://ollama.com/v1", "nemotron-3-ultra"), { fetch });

    expect(reading.outcome).toEqual({ tokens: 262_144, basis: "declared" });
  });

  test("a model the service does not know has no window", async () => {
    const { fetch } = network({ error: "model 'gpt-oss:1b' not found" }, 404);

    const reading = await readOllamaWindow(at("https://ollama.com/v1", "gpt-oss:1b"), { fetch });

    expect(reading.outcome).toBe("not-stated");
    expect(reading.overflow).toBe("error");
  });

  test.each(["https://ollama.com.gateway.internal/v1", "https://notollama.com/v1", "http://ollama.com/v1"])(
    "%s is not the service, so it is read as a server of one's own",
    async (baseUrl) => {
      const { fetch } = network(answers.OLLAMA_CLOUD_MODEL);

      const reading = await readOllamaWindow(at(baseUrl), { fetch });

      expect(reading.asked).toEqual(["/api/ps"]);
      expect(reading.overflow).toBe("silent");
    },
  );
});

describe("Gemini", () => {
  test("the input limit is the total and the input limit, asked with the key header of the model call", async () => {
    const key = randomUUID();
    let sent: string | null = null;
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch(request) {
        sent = request.headers.get("x-goog-api-key");
        const known = new URL(request.url).pathname === "/v1beta/models/gemini-2.5-flash";
        return known ? Response.json(answers.GEMINI_MODEL) : new Response("", { status: 404 });
      },
    });
    stops.push(() => server.stop(true));
    const origin = `http://127.0.0.1:${server.port}`;

    const reading = await readGeminiWindow(
      { model: "gemini-2.5-flash", baseUrl: `${origin}/v1beta`, headers: { "x-goog-api-key": key } },
      {},
    );

    expect(reading).toEqual({
      address: origin,
      asked: ["/v1beta/models/gemini-2.5-flash"],
      overflow: "error",
      outcome: { tokens: 1_048_576, basis: "declared", input: 1_048_576 },
    });
    expect(sent as string | null).toBe(key);
  });

  test("a model id that is already a path is used as it is, as the SDK does", async () => {
    const { origin, asked } = serving({});

    const reading = await readGeminiWindow(endpoint(origin, "tunedModels/mine"), {});

    expect(paths(asked)).toEqual(["GET /v1/tunedModels/mine"]);
    expect(reading.outcome).toBe("not-stated");
  });
});

describe("OpenAI", () => {
  const openai = (model: string): WindowEndpoint => ({
    model,
    baseUrl: "https://api.openai.com/v1",
    headers: {},
  });
  const refused = async (): Promise<Response> => {
    throw new Error("no request may leave for api.openai.com");
  };

  test("the window and the input limit come from the vendored list, with no request", async () => {
    expect(await readOpenAIWindow(openai("gpt-6-luna"), { fetch: refused })).toEqual({
      address: "https://api.openai.com",
      asked: [],
      overflow: "error",
      outcome: { tokens: 1_050_000, basis: "declared", input: 922_000 },
    });
  });

  test("a model the list gives no input limit for has none", async () => {
    expect((await readOpenAIWindow(openai("gpt-4o"), { fetch: refused })).outcome).toEqual({
      tokens: 128_000,
      basis: "declared",
    });
  });

  test.each(["gpt-6-luna-2099-01-01", "GPT-4o", "gpt-4", "constructor"])(
    "%s is not in the list, so its window is unknown",
    async (model) => {
      expect((await readOpenAIWindow(openai(model), { fetch: refused })).outcome).toBe("not-stated");
    },
  );

  test.each(["https://eu.api.openai.com/v1", "https://us.api.openai.com/v1"])(
    "%s is OpenAI's own, and asked nothing",
    async (baseUrl) => {
      const reading = await readOpenAIWindow({ model: "gpt-6-luna", baseUrl, headers: {} }, { fetch: refused });

      expect(reading.asked).toEqual([]);
      expect(reading.outcome).toEqual({ tokens: 1_050_000, basis: "declared", input: 922_000 });
    },
  );

  test.each([
    "https://x.openai.azure.com/openai/v1",
    "https://notapi.openai.com/v1",
    "https://api.openai.com.gateway.internal/v1",
    "http://api.openai.com/v1",
  ])("%s is not, so it is asked and the vendored list is not read", async (baseUrl) => {
    const asked: string[] = [];
    const fetch = async (input: string) => {
      asked.push(input);
      return Response.json({}, { status: 404 });
    };

    expect((await readOpenAIWindow({ model: "gpt-6-luna", baseUrl, headers: {} }, { fetch })).outcome).toBe(
      "not-stated",
    );
    expect(asked[0]).toBe(`${baseUrl}/models`);
  });

  test("on another host the server is asked, as for a custom endpoint", async () => {
    const { origin } = serving({ "GET /v1/models": answers.VLLM_MODELS });

    expect((await readOpenAIWindow(endpoint(origin, "tiny"), {})).outcome).toEqual({
      tokens: 32_768,
      basis: "served",
    });
  });
});

describe("the rules of every request", () => {
  test("the credential of the model call goes with each one", async () => {
    const authorization = `Bearer ${randomUUID()}`;
    const { origin, asked } = serving({ "GET /api/ps": answers.OLLAMA_NOTHING_LOADED });

    await readCompatibleWindow(endpoint(origin, "m", { Authorization: authorization }), { loadTimeoutMs: 1_000 });

    expect(paths(asked)).toEqual(["GET /v1/models", "GET /api/ps", "POST /api/generate", "GET /api/ps"]);
    expect(new Set(asked.map((entry) => entry.authorization))).toEqual(new Set([authorization]));
  });

  test("a redirect is not followed, on the same origin or to another", async () => {
    const elsewhere = serving({ "GET /v1/models": answers.VLLM_MODELS });
    const { origin, asked } = serving({
      "GET /v1/models": () => Response.redirect(`${elsewhere.origin}/v1/models`, 302),
      "GET /api/ps": () => new Response(null, { status: 307, headers: { location: "/moved" } }),
      "GET /moved": answers.ollamaLoaded("tiny", 4_096),
    });

    expect((await readCompatibleWindow(endpoint(origin, "tiny"), {})).outcome).toBe("not-stated");
    expect(elsewhere.asked).toEqual([]);
    expect(paths(asked)).toEqual(["GET /v1/models", "GET /api/ps", "GET /api/v1/models"]);
  });

  const loadedElsewhere = { "GET /api/ps": answers.ollamaLoaded("m", 4_096) };
  const nextSource = { tokens: 4_096, basis: "served" } as const;

  test.each([401, 403, 404, 500])("a %d leads to the next source", async (status) => {
    const { origin } = serving({
      ...loadedElsewhere,
      "GET /v1/models": () => Response.json({ data: [{ id: "m", max_model_len: 1 }] }, { status }),
    });

    expect((await readCompatibleWindow(endpoint(origin, "m"), {})).outcome).toEqual(nextSource);
  });

  test("a body over 4 MiB leads to the next source, and one just under it is read", async () => {
    const padded = (bytes: number) =>
      JSON.stringify({ data: [{ id: "m", max_model_len: 9_000 }], pad: "x".repeat(bytes) });
    const big = serving({ ...loadedElsewhere, "GET /v1/models": () => new Response(padded(5 * 1024 * 1024)) });
    const fits = serving({ ...loadedElsewhere, "GET /v1/models": () => new Response(padded(4 * 1024 * 1024 - 100)) });

    expect((await readCompatibleWindow(endpoint(big.origin, "m"), {})).outcome).toEqual(nextSource);
    expect((await readCompatibleWindow(endpoint(fits.origin, "m"), {})).outcome).toEqual({
      tokens: 9_000,
      basis: "served",
    });
  });

  test("a body that is not JSON leads to the next source", async () => {
    const { origin } = serving({ ...loadedElsewhere, "GET /v1/models": () => new Response("<html>") });

    expect((await readCompatibleWindow(endpoint(origin, "m"), {})).outcome).toEqual(nextSource);
  });

  test("a server that does not answer in 3 seconds leads to the next source, the body included", async () => {
    const { origin } = serving({
      ...loadedElsewhere,
      // The headers arrive at once and the body never ends.
      "GET /v1/models": () => new Response(new ReadableStream({ pull: () => Bun.sleep(60_000) })),
    });
    const started = performance.now();

    expect((await readCompatibleWindow(endpoint(origin, "m"), {})).outcome).toEqual(nextSource);

    const waited = performance.now() - started;
    expect(waited).toBeGreaterThan(2_900);
    expect(waited).toBeLessThan(10_000);
  }, 20_000);

  test("an address that is no URL answers nothing instead of failing", async () => {
    expect(await readCompatibleWindow({ model: "m", baseUrl: "localhost:11434/v1", headers: {} }, {})).toEqual({
      address: "localhost:11434/v1",
      asked: ["/models", "/api/ps", "/api/v1/models"],
      overflow: "error",
      outcome: "not-stated",
    });
  });
});
