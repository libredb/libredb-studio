import { describe, test, expect, mock, spyOn, beforeEach, afterEach } from "bun:test";
import { LLMConfigError } from "@/lib/llm/types";

// ============================================================================
// Environment Variable Management
// ============================================================================

let savedEnv: Record<string, string | undefined>;

const LLM_ENV_KEYS = ["LLM_PROVIDER", "LLM_API_KEY", "LLM_MODEL", "LLM_API_URL", "LLM_MODEL_EFFORT"];

// ============================================================================
// Module Mocks (must be before await import)
// Mocking provider constructors to avoid real SDK initialization
// ============================================================================

mock.module("@google/generative-ai", () => ({
  GoogleGenerativeAI: function (apiKey: string) {
    // Sentinel key lets tests exercise the factory's non-config error wrapping
    if (apiKey === "throw-plain-error") {
      throw new Error("SDK exploded");
    }
    return {
      getGenerativeModel: () => ({
        // The SDK's result carries `response`, the aggregate of the stream's chunks, beside `stream`.
        generateContentStream: async () => ({ stream: (async function* () {})(), response: Promise.resolve({}) }),
      }),
    };
  },
}));
const mockLogger = { debug: mock(() => {}), info: mock(() => {}), warn: mock(() => {}), error: mock(() => {}) };
mock.module("@/lib/logger", () => ({ logger: mockLogger }));

// ============================================================================
// Import module under test (after mocks)
// ============================================================================

const { createLLMProvider, getDefaultProvider, resetDefaultProvider } = await import("@/lib/llm/factory");

// ============================================================================
// Tests
// ============================================================================

describe("LLM Factory", () => {
  beforeEach(() => {
    savedEnv = {};
    for (const key of LLM_ENV_KEYS) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
    mockLogger.debug.mockClear();
    mockLogger.info.mockClear();
    mockLogger.warn.mockClear();
    mockLogger.error.mockClear();
    resetDefaultProvider();
  });

  afterEach(() => {
    for (const key of LLM_ENV_KEYS) {
      if (savedEnv[key] !== undefined) {
        process.env[key] = savedEnv[key];
      } else {
        delete process.env[key];
      }
    }
    resetDefaultProvider();
  });

  // --------------------------------------------------------------------------
  // createLLMProvider()
  // --------------------------------------------------------------------------

  describe("createLLMProvider()", () => {
    test("logs provider creation via logger.debug without console.log", async () => { const consoleSpy = spyOn(console, "log").mockImplementation(() => {}); try { await createLLMProvider({ provider: "gemini", apiKey: "test-gemini-key", model: "gemini-2.0-flash" }); expect(consoleSpy).not.toHaveBeenCalled(); expect(mockLogger.debug).toHaveBeenCalledTimes(1); expect(mockLogger.debug.mock.calls[0]?.[0]).toBe("Creating LLM provider"); expect(mockLogger.debug.mock.calls[0]?.[1]).toMatchObject({ route: "llm/factory", provider: "gemini", model: "gemini-2.0-flash" }); } finally { consoleSpy.mockRestore(); } });
    test("creates GeminiProvider for gemini type", async () => {
      const provider = await createLLMProvider({
        provider: "gemini",
        apiKey: "test-gemini-key",
        model: "gemini-2.0-flash",
      });
      expect(provider.name).toBe("gemini");
    });

    test("creates OpenAIProvider for openai type", async () => {
      const provider = await createLLMProvider({
        provider: "openai",
        apiKey: "sk-test-key",
        model: "gpt-4o",
      });
      expect(provider.name).toBe("openai");
    });

    test("creates OllamaProvider for ollama type", async () => {
      const provider = await createLLMProvider({
        provider: "ollama",
        model: "llama3.2",
      });
      expect(provider.name).toBe("ollama");
    });

    test("creates CustomProvider for custom type", async () => {
      const provider = await createLLMProvider({
        provider: "custom",
        apiUrl: "https://my-endpoint.com/v1",
        model: "custom-model",
      });
      expect(provider.name).toBe("custom");
    });

    test("throws LLMConfigError for unknown provider", async () => {
      await expect(
        createLLMProvider({
          provider: "nonexistent" as "gemini",
          model: "some-model",
        }),
      ).rejects.toThrow(LLMConfigError);
    });

    test("created gemini provider can stream via the mocked SDK", async () => {
      const provider = await createLLMProvider({
        provider: "gemini",
        apiKey: "test-gemini-key",
        model: "gemini-2.0-flash",
      });

      const stream = await provider.stream({ messages: [{ role: "user", content: "hello" }] });
      const reader = stream.getReader();
      const { done } = await reader.read();
      expect(done).toBe(true);
    });

    test("wraps non-config provider errors in LLMConfigError", async () => {
      const promise = createLLMProvider({
        provider: "gemini",
        apiKey: "throw-plain-error",
        model: "gemini-2.0-flash",
      });

      await expect(promise).rejects.toThrow(LLMConfigError);
      await expect(promise).rejects.toThrow("Failed to load gemini provider: SDK exploded");
    });
  });

  // --------------------------------------------------------------------------
  // getDefaultProvider()
  // --------------------------------------------------------------------------

  describe("getDefaultProvider()", () => {
    test("returns singleton instance", async () => {
      process.env.LLM_PROVIDER = "gemini";
      process.env.LLM_API_KEY = "test-key-for-singleton";
      process.env.LLM_MODEL = "gemini-2.0-flash";

      const provider = await getDefaultProvider();
      expect(provider).toBeDefined();
      expect(provider.name).toBe("gemini");
    });

    test("returns same instance on second call", async () => {
      process.env.LLM_PROVIDER = "gemini";
      process.env.LLM_API_KEY = "test-key-for-singleton";
      process.env.LLM_MODEL = "gemini-2.0-flash";

      const first = await getDefaultProvider();
      const second = await getDefaultProvider();
      expect(first).toBe(second);
    });
  });

  // --------------------------------------------------------------------------
  // resetDefaultProvider()
  // --------------------------------------------------------------------------

  describe("resetDefaultProvider()", () => {
    test("clears singleton so next call creates new", async () => {
      process.env.LLM_PROVIDER = "gemini";
      process.env.LLM_API_KEY = "test-key-for-singleton";
      process.env.LLM_MODEL = "gemini-2.0-flash";

      const first = await getDefaultProvider();

      resetDefaultProvider();

      const second = await getDefaultProvider();
      // They should be different object references
      expect(first).not.toBe(second);
    });
  });
});
