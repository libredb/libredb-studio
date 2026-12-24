import { describe, test, expect, mock, beforeEach, afterEach, spyOn } from "bun:test";
import { LLMConfigError } from "@/lib/llm/types";
import { unknownSettingSentence } from "@/lib/settings/unknown";
import { useStoredSettings } from "../../helpers/stored-settings";

// ============================================================================
// Environment Variable Management
// ============================================================================

let savedEnv: Record<string, string | undefined>;

const LLM_ENV_KEYS = [
  "LLM_PROVIDER",
  "LLM_API_KEY",
  "LLM_MODEL",
  "LLM_API_URL",
  "LLM_MODEL_EFFORT",
  "LLM_CONTEXT_WINDOW",
];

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

// ============================================================================
// Import module under test (after mocks)
// ============================================================================

const { logger } = await import("@/lib/logger");
const { createLLMProvider, getDefaultProvider, resetDefaultProvider } = await import("@/lib/llm/factory");

// ============================================================================
// Tests
// ============================================================================

describe("LLM Factory", () => {
  test("building a provider with an unknown setting asks no server", async () => {
    const asked = spyOn(globalThis, "fetch");
    const remove = useStoredSettings("refused");
    try {
      await expect(createLLMProvider()).rejects.toMatchObject({
        reason: "settings_unknown",
        message: unknownSettingSentence("LLM_PROVIDER", "refused"),
      });
      expect(asked).not.toHaveBeenCalled();
    } finally {
      remove();
      asked.mockRestore();
    }
  });

  beforeEach(() => {
    savedEnv = {};
    for (const key of LLM_ENV_KEYS) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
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
    test("creates GeminiProvider for gemini type", async () => {
      const provider = await createLLMProvider({
        provider: "gemini",
        apiKey: "test-gemini-key",
        model: "gemini-2.0-flash",
      });
      expect(provider.name).toBe("gemini");
    });

    test("logs an address whose path holds the key as its origin", async () => {
      const apiKey = crypto.randomUUID();
      const info = spyOn(logger, "info").mockImplementation(() => undefined);
      try {
        await createLLMProvider({ provider: "custom", model: "m", apiKey, apiUrl: `http://gateway.test/${apiKey}/v1` });
        expect(info.mock.calls[0]?.[1]).toMatchObject({ apiUrl: "http://gateway.test" });
        expect(JSON.stringify(info.mock.calls)).not.toContain(apiKey);
      } finally {
        info.mockRestore();
      }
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

    test("logs provider creation as a single line via structured logger with masked apiKey", async () => {
      const savedLogLevel = process.env.LOG_LEVEL;
      delete process.env.LOG_LEVEL;
      const consoleLog = spyOn(console, "log").mockImplementation(() => {});
      const consoleInfo = spyOn(console, "info").mockImplementation(() => {});
      const loggerInfo = spyOn(logger, "info");

      try {
        await createLLMProvider({
          provider: "gemini",
          apiKey: "sk-raw-secret-token",
          model: "gemini-2.0-flash",
        });

        expect(consoleLog).not.toHaveBeenCalled();
        expect(loggerInfo).toHaveBeenCalledTimes(1);
        expect(consoleInfo).toHaveBeenCalledTimes(1);

        const line = consoleInfo.mock.calls[0]?.[0] as string;
        expect(line).toContain("[INFO ]");
        expect(line).not.toContain("\n");
        expect(line).toContain("route=llm/factory");
        expect(line).toContain("Creating LLM provider");
        expect(line).not.toContain("[LLM]");
        expect(line).toContain("provider=gemini");
        expect(line).toContain("model=gemini-2.0-flash");
        expect(line).toContain("apiKey=***");
        expect(line).not.toContain("sk-raw-secret-token");
      } finally {
        consoleLog.mockRestore();
        consoleInfo.mockRestore();
        loggerInfo.mockRestore();
        if (savedLogLevel !== undefined) {
          process.env.LOG_LEVEL = savedLogLevel;
        } else {
          delete process.env.LOG_LEVEL;
        }
      }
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
