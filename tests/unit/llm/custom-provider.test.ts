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
import { NOTHING_FOR_THE_MODEL, useStoredSettings } from "../../helpers/stored-settings";

// ============================================================================
// Import module under test (no mock.module needed — Custom uses globalThis.fetch)
// ============================================================================

const { CustomProvider } = await import("@/lib/llm/providers/custom");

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
    provider: "custom",
    apiKey: "custom-api-key",
    apiUrl: "https://my-llm-proxy.example.com/v1",
    model: "my-custom-model",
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

describe("CustomProvider", () => {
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
    test("creates with valid config including apiUrl", () => {
      const provider = new CustomProvider(makeConfig(), NO_BACKOFF);
      expect(provider.name).toBe("custom");
      expect(provider.config.model).toBe("my-custom-model");
      expect(provider.config.apiUrl).toBe("https://my-llm-proxy.example.com/v1");
    });

    test("throws LLMConfigError without apiUrl", () => {
      expect(() => new CustomProvider(makeConfig({ apiUrl: undefined }), NO_BACKOFF)).toThrow(LLMConfigError);
    });

    test("a missing address is said as the configuration says it", () => {
      const create = () => new CustomProvider(makeConfig({ apiUrl: " " }), NO_BACKOFF);
      expect(create).toThrow("Custom provider requires LLM_API_URL environment variable.");
      const uninstall = useStoredSettings(NOTHING_FOR_THE_MODEL);
      try {
        expect(create).toThrow("Custom provider requires an API address. An administrator sets it on Admin, Settings,");
      } finally {
        uninstall();
      }
    });

    test("throws LLMConfigError without model", () => {
      expect(() => new CustomProvider(makeConfig({ model: undefined as unknown as string }), NO_BACKOFF)).toThrow(
        LLMConfigError,
      );
    });

    test("refuses LLM_MODEL_EFFORT, which only the openai provider sends", () => {
      expect(() => new CustomProvider(makeConfig({ modelEffort: "low" }), NO_BACKOFF)).toThrow(
        "LLM_MODEL_EFFORT applies to LLM_PROVIDER=openai only; unset it for the custom provider.",
      );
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
          await new CustomProvider(makeConfig({ apiUrl })).stream(makeStreamOptions());
        }
        expect(new Set(fetched.mock.calls.map(([url]) => url))).toEqual(
          new Set(["http://llm.test/v1/chat/completions"]),
        );
      } finally {
        fetched.mockRestore();
      }
    });

    test("sends Bearer token when apiKey provided", async () => {
      const sseData = [makeSSEChunk("Hi"), "data: [DONE]\n\n"];
      fetchSpy.mockResolvedValueOnce(createSSEResponse(sseData));

      const provider = new CustomProvider(makeConfig({ apiKey: "my-secret-key" }), NO_BACKOFF);
      await provider.stream(makeStreamOptions());

      expect(fetchSpy).toHaveBeenCalledTimes(1);
      const [, opts] = fetchSpy.mock.calls[0] as [string, RequestInit];
      const headers = opts.headers as Record<string, string>;
      expect(headers.Authorization).toBe("Bearer my-secret-key");
    });

    test("omits Authorization when no apiKey", async () => {
      const sseData = [makeSSEChunk("Hi"), "data: [DONE]\n\n"];
      fetchSpy.mockResolvedValueOnce(createSSEResponse(sseData));

      const provider = new CustomProvider(makeConfig({ apiKey: undefined }), NO_BACKOFF);
      await provider.stream(makeStreamOptions());

      expect(fetchSpy).toHaveBeenCalledTimes(1);
      const [, opts] = fetchSpy.mock.calls[0] as [string, RequestInit];
      const headers = opts.headers as Record<string, string>;
      expect(headers.Authorization).toBeUndefined();
    });

    test("returns parsed stream content", async () => {
      const sseData = [makeSSEChunk("Custom"), makeSSEChunk(" response"), "data: [DONE]\n\n"];
      fetchSpy.mockResolvedValueOnce(createSSEResponse(sseData));

      const provider = new CustomProvider(makeConfig(), NO_BACKOFF);
      const stream = await provider.stream(makeStreamOptions());

      expect(stream).toBeInstanceOf(ReadableStream);
      const text = await readStream(stream);
      expect(text).toBe("Custom response");
    });
  });

  // --------------------------------------------------------------------------
  // validateResponse()
  // --------------------------------------------------------------------------

  describe("validateResponse()", () => {
    test("401 throws LLMAuthError", async () => {
      fetchSpy.mockImplementation(async () => createJsonResponse({ error: { message: "Unauthorized" } }, 401));

      const provider = new CustomProvider(makeConfig(), NO_BACKOFF);
      await expect(provider.stream(makeStreamOptions())).rejects.toBeInstanceOf(LLMAuthError);
    });

    test("403 throws LLMAuthError", async () => {
      fetchSpy.mockImplementation(async () => createJsonResponse({ error: { message: "Forbidden" } }, 403));

      const provider = new CustomProvider(makeConfig(), NO_BACKOFF);
      await expect(provider.stream(makeStreamOptions())).rejects.toBeInstanceOf(LLMAuthError);
    });

    test("429 throws LLMRateLimitError", async () => {
      fetchSpy.mockImplementation(async () => createJsonResponse({ error: { message: "Rate limited" } }, 429));

      const provider = new CustomProvider(makeConfig(), NO_BACKOFF);
      await expect(provider.stream(makeStreamOptions())).rejects.toBeInstanceOf(LLMRateLimitError);
    });

    test("500 throws LLMStreamError", async () => {
      fetchSpy.mockImplementation(async () => createJsonResponse({ error: { message: "Server error" } }, 500));

      const provider = new CustomProvider(makeConfig(), NO_BACKOFF);
      await expect(provider.stream(makeStreamOptions())).rejects.toBeInstanceOf(LLMStreamError);
    });

    test("a non-JSON error body falls back to the HTTP status", async () => {
      // A proxy in front of the endpoint answers with an HTML page, not the API's JSON error.
      fetchSpy.mockImplementation(async () => new Response("<html>Bad Gateway</html>", { status: 502 }));

      const provider = new CustomProvider(makeConfig(), NO_BACKOFF);
      const error = await provider.stream(makeStreamOptions()).catch((err: unknown) => err);
      expect(error).toBeInstanceOf(LLMStreamError);
      expect((error as Error).message).toBe("Custom API error: HTTP 502");
    });
  });

  // --------------------------------------------------------------------------
  // error mapping
  // --------------------------------------------------------------------------

  describe("error mapping", () => {
    test("ECONNREFUSED maps to connection error", async () => {
      fetchSpy.mockImplementation(async () => {
        throw new Error("connect ECONNREFUSED 127.0.0.1:8080");
      });

      const provider = new CustomProvider(makeConfig(), NO_BACKOFF);
      try {
        await provider.stream(makeStreamOptions());
        expect(true).toBe(false);
      } catch (err) {
        expect(err).toBeInstanceOf(LLMStreamError);
        expect((err as Error).message).toContain("Cannot connect to custom endpoint");
      }
    });

    test("LLMStreamError passes through", async () => {
      fetchSpy.mockImplementation(async () => createJsonResponse({ error: { message: "stream broken" } }, 500));

      const provider = new CustomProvider(makeConfig(), NO_BACKOFF);
      await expect(provider.stream(makeStreamOptions())).rejects.toBeInstanceOf(LLMStreamError);
    });

    test("generic error maps to LLMStreamError", async () => {
      fetchSpy.mockImplementation(async () => {
        throw new Error("Something unexpected");
      });

      const provider = new CustomProvider(makeConfig(), NO_BACKOFF);
      await expect(provider.stream(makeStreamOptions())).rejects.toBeInstanceOf(LLMStreamError);
    });

    test("non-Error maps to LLMStreamError", async () => {
      fetchSpy.mockImplementation(async () => {
        throw "string error";
      });

      const provider = new CustomProvider(makeConfig(), NO_BACKOFF);
      await expect(provider.stream(makeStreamOptions())).rejects.toBeInstanceOf(LLMStreamError);
    });

    test("LLMAuthError passes through in stream()", async () => {
      fetchSpy.mockImplementation(async () => createJsonResponse({ error: { message: "bad key" } }, 401));

      const provider = new CustomProvider(makeConfig(), NO_BACKOFF);
      await expect(provider.stream(makeStreamOptions())).rejects.toBeInstanceOf(LLMAuthError);
    });
  });
});

// A caller that bounds its wait (the query safety route does) hands a signal in, and a signal that never
// reaches fetch bounds nothing: the request would keep the endpoint busy after the caller gave up.
describe("CustomProvider abort signal", () => {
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
    await new CustomProvider(makeConfig(), NO_BACKOFF).stream(makeStreamOptions({ signal: controller.signal }));
    expect((fetchSpy.mock.calls[0][1] as RequestInit).signal).toBe(controller.signal);
  });

  test("a request whose signal already aborted is never sent", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      new CustomProvider(makeConfig(), NO_BACKOFF).stream(makeStreamOptions({ signal: controller.signal })),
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
      new CustomProvider(makeConfig()).stream(makeStreamOptions({ signal: controller.signal })),
    ).rejects.toThrow();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(Date.now() - started).toBeLessThan(900);
  });
});
