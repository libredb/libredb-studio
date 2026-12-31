import { describe, test, expect, beforeEach, afterEach, spyOn } from "bun:test";
import {
  LLMAuthError,
  LLMRateLimitError,
  LLMStreamError,
  LLMConfigError,
  type LLMConfig,
  type LLMStreamOptions,
} from "@/lib/llm/types";
import { NO_BACKOFF } from "../../helpers/llm-no-backoff";

// ============================================================================
// Import module under test (no mock.module needed — OpenAI uses globalThis.fetch)
// ============================================================================

const { OpenAIProvider } = await import("@/lib/llm/providers/openai");

// ============================================================================
// Helpers
// ============================================================================

function makeSSEChunk(content: string): string {
  return `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`;
}

function createSSEResponse(chunks: string[], status = 200): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(new TextEncoder().encode(chunk));
      }
      controller.close();
    },
  });
  return new Response(body, {
    status,
    headers: { "Content-Type": "text/event-stream" },
  });
}

function createJsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

async function readStream(stream: ReadableStream<Uint8Array>): Promise<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let result = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    result += decoder.decode(value);
  }
  return result;
}

function makeConfig(overrides?: Partial<LLMConfig>): LLMConfig {
  return {
    provider: "openai",
    apiKey: "sk-test-openai-key",
    model: "gpt-4o",
    ...overrides,
  };
}

function makeStreamOptions(overrides?: Partial<LLMStreamOptions>): LLMStreamOptions {
  return {
    messages: [{ role: "user", content: "Hello" }],
    ...overrides,
  };
}

// ============================================================================
// Tests
// ============================================================================

describe("OpenAIProvider", () => {
  let fetchSpy: ReturnType<typeof spyOn>;

  beforeEach(() => {
    fetchSpy = spyOn(globalThis, "fetch");
  });

  afterEach(() => {
    fetchSpy.mockRestore();
  });

  // --------------------------------------------------------------------------
  // constructor
  // --------------------------------------------------------------------------

  describe("constructor", () => {
    test("creates with valid config", () => {
      const provider = new OpenAIProvider(makeConfig(), NO_BACKOFF);
      expect(provider.name).toBe("openai");
      expect(provider.config.model).toBe("gpt-4o");
    });

    test("uses default OpenAI URL", () => {
      const provider = new OpenAIProvider(makeConfig(), NO_BACKOFF);
      expect(provider.config.apiUrl).toBeUndefined();
    });

    test("uses custom apiUrl when provided", () => {
      const provider = new OpenAIProvider(makeConfig({ apiUrl: "https://custom.openai.com/v1" }), NO_BACKOFF);
      expect(provider.config.apiUrl).toBe("https://custom.openai.com/v1");
    });

    test("throws without apiKey", () => {
      expect(() => new OpenAIProvider(makeConfig({ apiKey: undefined }), NO_BACKOFF)).toThrow(LLMConfigError);
    });
  });

  // --------------------------------------------------------------------------
  // stream()
  // --------------------------------------------------------------------------

  describe("stream()", () => {
    test("an address that ends in slashes is called without them", async () => {
      const fetched = spyOn(globalThis, "fetch").mockImplementation((async () =>
        createSSEResponse(["data: [DONE]\n\n"])) as unknown as typeof fetch);
      try {
        for (const apiUrl of ["http://llm.test/v1", "http://llm.test/v1/", "http://llm.test/v1//"]) {
          await new OpenAIProvider(makeConfig({ apiUrl })).stream(makeStreamOptions());
        }
        expect(new Set(fetched.mock.calls.map(([url]) => url))).toEqual(
          new Set(["http://llm.test/v1/chat/completions"]),
        );
      } finally {
        fetched.mockRestore();
      }
    });

    test("sends correct request to /chat/completions", async () => {
      const sseData = [makeSSEChunk("Hi"), "data: [DONE]\n\n"];
      fetchSpy.mockResolvedValueOnce(createSSEResponse(sseData));

      const provider = new OpenAIProvider(makeConfig(), NO_BACKOFF);
      await provider.stream(makeStreamOptions());

      expect(fetchSpy).toHaveBeenCalledTimes(1);
      const [url, opts] = fetchSpy.mock.calls[0] as [string, RequestInit];
      expect(url).toContain("/chat/completions");
      expect(opts.method).toBe("POST");

      const headers = opts.headers as Record<string, string>;
      expect(headers["Content-Type"]).toBe("application/json");
      expect(headers.Authorization).toBe("Bearer sk-test-openai-key");

      const body = JSON.parse(opts.body as string);
      expect(body.model).toBe("gpt-4o");
      expect(body.stream).toBe(true);
      expect(body.messages).toHaveLength(1);
      expect(body.messages[0].role).toBe("user");
    });

    test("sends LLM_MODEL_EFFORT as reasoning_effort when one is configured", async () => {
      fetchSpy.mockResolvedValueOnce(createSSEResponse([makeSSEChunk("Hi"), "data: [DONE]\n\n"]));

      const provider = new OpenAIProvider(makeConfig({ modelEffort: "high" }), NO_BACKOFF);
      await provider.stream(makeStreamOptions());

      const [url, opts] = fetchSpy.mock.calls[0] as [string, RequestInit];
      // Still Chat Completions: this surface offers no tools, so nothing about it needs Responses.
      expect(url).toContain("/chat/completions");
      expect(JSON.parse(opts.body as string).reasoning_effort).toBe("high");
    });

    test("sends no reasoning_effort at all when none is configured", async () => {
      fetchSpy.mockResolvedValueOnce(createSSEResponse([makeSSEChunk("Hi"), "data: [DONE]\n\n"]));

      const provider = new OpenAIProvider(makeConfig(), NO_BACKOFF);
      await provider.stream(makeStreamOptions());

      const [, opts] = fetchSpy.mock.calls[0] as [string, RequestInit];
      expect(Object.keys(JSON.parse(opts.body as string))).not.toContain("reasoning_effort");
    });

    test("an unknown effort is refused when the provider is built, before any request", () => {
      expect(() => new OpenAIProvider(makeConfig({ modelEffort: "turbo" }), NO_BACKOFF)).toThrow(LLMConfigError);
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    test("returns ReadableStream with SSE parsed content", async () => {
      const sseData = [makeSSEChunk("Hello"), makeSSEChunk(" World"), "data: [DONE]\n\n"];
      fetchSpy.mockResolvedValueOnce(createSSEResponse(sseData));

      const provider = new OpenAIProvider(makeConfig(), NO_BACKOFF);
      const stream = await provider.stream(makeStreamOptions());

      expect(stream).toBeInstanceOf(ReadableStream);
      const text = await readStream(stream);
      expect(text).toBe("Hello World");
    });

    test("passes temperature and maxTokens", async () => {
      const sseData = [makeSSEChunk("ok"), "data: [DONE]\n\n"];
      fetchSpy.mockResolvedValueOnce(createSSEResponse(sseData));

      const provider = new OpenAIProvider(makeConfig(), NO_BACKOFF);
      await provider.stream(makeStreamOptions({ temperature: 0.7, maxTokens: 1000 }));

      const body = JSON.parse(fetchSpy.mock.calls[0][1]!.body as string);
      expect(body.temperature).toBe(0.7);
      expect(body.max_tokens).toBe(1000);
    });

    test("uses model from options over config", async () => {
      const sseData = [makeSSEChunk("ok"), "data: [DONE]\n\n"];
      fetchSpy.mockResolvedValueOnce(createSSEResponse(sseData));

      const provider = new OpenAIProvider(makeConfig(), NO_BACKOFF);
      await provider.stream(makeStreamOptions({ model: "gpt-3.5-turbo" }));

      const body = JSON.parse(fetchSpy.mock.calls[0][1]!.body as string);
      expect(body.model).toBe("gpt-3.5-turbo");
    });
  });

  // --------------------------------------------------------------------------
  // validateResponse()
  // --------------------------------------------------------------------------

  describe("validateResponse()", () => {
    test("401 throws LLMAuthError", async () => {
      // Use mockImplementation so every retry also gets 401
      fetchSpy.mockImplementation(async () => createJsonResponse({ error: { message: "Invalid key" } }, 401));

      const provider = new OpenAIProvider(makeConfig(), NO_BACKOFF);
      await expect(provider.stream(makeStreamOptions())).rejects.toBeInstanceOf(LLMAuthError);
    });

    test("403 throws LLMAuthError", async () => {
      fetchSpy.mockImplementation(async () => createJsonResponse({ error: { message: "Forbidden" } }, 403));

      const provider = new OpenAIProvider(makeConfig(), NO_BACKOFF);
      await expect(provider.stream(makeStreamOptions())).rejects.toBeInstanceOf(LLMAuthError);
    });

    test("429 throws LLMRateLimitError", async () => {
      fetchSpy.mockImplementation(async () => createJsonResponse({ error: { message: "Rate limit" } }, 429));

      const provider = new OpenAIProvider(makeConfig(), NO_BACKOFF);
      await expect(provider.stream(makeStreamOptions())).rejects.toBeInstanceOf(LLMRateLimitError);
    });

    test("500 throws LLMStreamError", async () => {
      fetchSpy.mockImplementation(async () => createJsonResponse({ error: { message: "Internal Server Error" } }, 500));

      const provider = new OpenAIProvider(makeConfig(), NO_BACKOFF);
      await expect(provider.stream(makeStreamOptions())).rejects.toBeInstanceOf(LLMStreamError);
    });

    test("a non-JSON error body falls back to the HTTP status", async () => {
      // A proxy in front of the endpoint answers with an HTML page, not the API's JSON error.
      fetchSpy.mockImplementation(async () => new Response("<html>Bad Gateway</html>", { status: 502 }));

      const provider = new OpenAIProvider(makeConfig(), NO_BACKOFF);
      const error = await provider.stream(makeStreamOptions()).catch((err: unknown) => err);
      expect(error).toBeInstanceOf(LLMStreamError);
      expect((error as Error).message).toBe("OpenAI API error: HTTP 502");
    });

    test("error body parsed as JSON", async () => {
      fetchSpy.mockImplementation(async () => createJsonResponse({ error: { message: "Custom error detail" } }, 500));

      const provider = new OpenAIProvider(makeConfig(), NO_BACKOFF);
      try {
        await provider.stream(makeStreamOptions());
        expect(true).toBe(false); // should not reach here
      } catch (err) {
        expect(err).toBeInstanceOf(LLMStreamError);
        expect((err as Error).message).toContain("Custom error detail");
      }
    });
  });

  // --------------------------------------------------------------------------
  // error mapping
  // --------------------------------------------------------------------------

  describe("error mapping", () => {
    test("fetch error maps to network error", async () => {
      fetchSpy.mockImplementation(async () => {
        throw new TypeError("fetch failed");
      });

      const provider = new OpenAIProvider(makeConfig(), NO_BACKOFF);
      try {
        await provider.stream(makeStreamOptions());
        expect(true).toBe(false);
      } catch (err) {
        expect(err).toBeInstanceOf(LLMStreamError);
        expect((err as Error).message).toContain("Network error");
      }
    });

    test("generic Error maps to LLMStreamError", async () => {
      fetchSpy.mockImplementation(async () => {
        throw new Error("Something unexpected");
      });

      const provider = new OpenAIProvider(makeConfig(), NO_BACKOFF);
      await expect(provider.stream(makeStreamOptions())).rejects.toBeInstanceOf(LLMStreamError);
    });

    test("non-Error maps to LLMStreamError", async () => {
      fetchSpy.mockImplementation(async () => {
        throw "string error";
      });

      const provider = new OpenAIProvider(makeConfig(), NO_BACKOFF);
      await expect(provider.stream(makeStreamOptions())).rejects.toBeInstanceOf(LLMStreamError);
    });
  });

  // --------------------------------------------------------------------------
  // buildMessages()
  // --------------------------------------------------------------------------

  describe("buildMessages()", () => {
    test("maps messages to role/content format", async () => {
      const sseData = [makeSSEChunk("ok"), "data: [DONE]\n\n"];
      fetchSpy.mockResolvedValueOnce(createSSEResponse(sseData));

      const provider = new OpenAIProvider(makeConfig(), NO_BACKOFF);
      await provider.stream(
        makeStreamOptions({
          messages: [
            { role: "system", content: "Be helpful" },
            { role: "user", content: "Hello" },
            { role: "assistant", content: "Hi there!" },
            { role: "user", content: "How are you?" },
          ],
        }),
      );

      const body = JSON.parse(fetchSpy.mock.calls[0][1]!.body as string);
      expect(body.messages).toHaveLength(4);
      expect(body.messages[0]).toEqual({ role: "system", content: "Be helpful" });
      expect(body.messages[1]).toEqual({ role: "user", content: "Hello" });
      expect(body.messages[2]).toEqual({ role: "assistant", content: "Hi there!" });
      expect(body.messages[3]).toEqual({ role: "user", content: "How are you?" });
    });
  });
});

// A caller that bounds its wait (the query safety route does) hands a signal in, and a signal that never
// reaches fetch bounds nothing: the request would keep the endpoint busy after the caller gave up.
describe("OpenAIProvider abort signal", () => {
  let fetchSpy: ReturnType<typeof spyOn>;

  beforeEach(() => {
    fetchSpy = spyOn(globalThis, "fetch");
  });

  afterEach(() => {
    fetchSpy.mockRestore();
  });

  test("hands the caller's signal to fetch", async () => {
    fetchSpy.mockResolvedValueOnce(createSSEResponse([makeSSEChunk("Hi"), "data: [DONE]\n\n"]));
    const controller = new AbortController();
    await new OpenAIProvider(makeConfig(), NO_BACKOFF).stream(makeStreamOptions({ signal: controller.signal }));
    expect((fetchSpy.mock.calls[0][1] as RequestInit).signal).toBe(controller.signal);
  });

  test("a request whose signal already aborted is never sent", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      new OpenAIProvider(makeConfig(), NO_BACKOFF).stream(makeStreamOptions({ signal: controller.signal })),
    ).rejects.toThrow();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test("an abort during the retry backoff sends no second request", async () => {
    // THE ONE CASE HERE THAT KEEPS THE REAL BACKOFF, because the backoff is what it asserts: the
    // abort has to land inside the wait, and `NO_BACKOFF` leaves no wait to land in. With a zero
    // delay the second attempt goes out before the 10 ms abort and `toHaveBeenCalledTimes(1)`
    // reads 3 (MEASURED - all four provider files failed exactly this case).
    const controller = new AbortController();
    fetchSpy.mockImplementation(async () => {
      setTimeout(() => controller.abort(), 10);
      throw new TypeError("fetch failed");
    });
    const started = Date.now();
    await expect(
      new OpenAIProvider(makeConfig()).stream(makeStreamOptions({ signal: controller.signal })),
    ).rejects.toThrow();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(Date.now() - started).toBeLessThan(900);
  });
});
