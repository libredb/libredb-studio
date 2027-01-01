import { randomUUID } from "node:crypto";
import { describe, test, expect, beforeEach, afterEach, spyOn } from "bun:test";
import {
  resolveConfig,
  validateConfig,
  getSafeConfigForLogging,
  providerInEffect,
  validContextWindow,
  validModelEffort,
  DEFAULT_MODELS,
  DEFAULT_API_URLS,
} from "@/lib/llm/utils/config";
import type { OpenAILanguageModelChatOptions } from "@ai-sdk/openai";
import {
  LLM_MODEL_EFFORTS,
  LLMConfigError,
  type LLMConfig,
  type LLMModelEffort,
  type LLMProviderType,
} from "@/lib/llm/types";
import { unknownSettingSentence } from "@/lib/settings/unknown";
import { type SettingReading, settingSource, type UnknownReason } from "@/lib/settings/values";
import { type ModelSettingName, NOTHING_FOR_THE_MODEL, useStoredSettings } from "../../helpers/stored-settings";

// ============================================================================
// Environment Variable Helpers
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

beforeEach(() => {
  savedEnv = {};
  for (const key of LLM_ENV_KEYS) {
    savedEnv[key] = process.env[key];
    delete process.env[key];
  }
});

afterEach(() => {
  for (const key of LLM_ENV_KEYS) {
    if (savedEnv[key] !== undefined) {
      process.env[key] = savedEnv[key];
    } else {
      delete process.env[key];
    }
  }
});

// ============================================================================
// resolveConfig
// ============================================================================

describe("resolveConfig", () => {
  test("defaults to gemini provider with default model when no env vars set", () => {
    const config = resolveConfig();
    expect(config.provider).toBe("gemini");
    expect(config.model).toBe(DEFAULT_MODELS.gemini);
  });

  test("reads provider from LLM_PROVIDER env var", () => {
    process.env.LLM_PROVIDER = "openai";
    const config = resolveConfig();
    expect(config.provider).toBe("openai");
  });

  test("reads apiKey from LLM_API_KEY env var", () => {
    process.env.LLM_API_KEY = "sk-test-key";
    const config = resolveConfig();
    expect(config.apiKey).toBe("sk-test-key");
  });

  test("reads model from LLM_MODEL env var", () => {
    process.env.LLM_MODEL = "gpt-4-turbo";
    const config = resolveConfig();
    expect(config.model).toBe("gpt-4-turbo");
  });

  test("reads apiUrl from LLM_API_URL env var", () => {
    process.env.LLM_API_URL = "https://custom.api.com/v1";
    const config = resolveConfig();
    expect(config.apiUrl).toBe("https://custom.api.com/v1");
  });

  test("overrides take precedence over env vars", () => {
    process.env.LLM_PROVIDER = "openai";
    process.env.LLM_API_KEY = "env-key";
    process.env.LLM_MODEL = "env-model";

    const config = resolveConfig({
      provider: "ollama",
      apiKey: "override-key",
      model: "override-model",
    });

    expect(config.provider).toBe("ollama");
    expect(config.apiKey).toBe("override-key");
    expect(config.model).toBe("override-model");
  });

  test("invalid provider falls back to default (gemini)", () => {
    process.env.LLM_PROVIDER = "invalid-provider";
    // Suppress console.error for this test
    const originalError = console.error;
    console.error = () => {};
    const config = resolveConfig();
    console.error = originalError;

    expect(config.provider).toBe("gemini");
  });

  test("ollama gets default URL when LLM_API_URL is not set", () => {
    process.env.LLM_PROVIDER = "ollama";
    const config = resolveConfig();
    expect(config.apiUrl).toBe(DEFAULT_API_URLS.ollama);
  });

  test("openai gets default URL when LLM_API_URL is not set", () => {
    process.env.LLM_PROVIDER = "openai";
    const config = resolveConfig();
    expect(config.apiUrl).toBe(DEFAULT_API_URLS.openai);
  });

  test("provider-specific default model is used when LLM_MODEL is not set", () => {
    process.env.LLM_PROVIDER = "ollama";
    const config = resolveConfig();
    expect(config.model).toBe(DEFAULT_MODELS.ollama);
  });

  test("custom provider gets undefined apiUrl when LLM_API_URL is not set", () => {
    process.env.LLM_PROVIDER = "custom";
    const config = resolveConfig();
    expect(config.provider).toBe("custom");
    expect(config.apiUrl).toBeUndefined();
  });
});

// ============================================================================
// The environment, then the stored settings
// ============================================================================

/** The six settings in the order they are read, with the part of the configuration each one gives. */
const PARTS = {
  LLM_PROVIDER: "provider",
  LLM_API_URL: "apiUrl",
  LLM_API_KEY: "apiKey",
  LLM_MODEL: "model",
  LLM_MODEL_EFFORT: "modelEffort",
  LLM_CONTEXT_WINDOW: "contextWindow",
} as const satisfies Record<ModelSettingName, keyof LLMConfig>;
const NAMES = Object.keys(PARTS) as ModelSettingName[];

const REASONS: readonly UnknownReason[] = ["unread", "refused", "invalid", "key-elsewhere", "key-gone", "address-held"];

/** A source that holds nothing but the readings given, where the environment is silent. */
const sourceOf = (readings: Partial<Record<ModelSettingName, SettingReading>>) =>
  settingSource((name) => readings[name as ModelSettingName] ?? { from: "default" });

function thrownBy(work: () => unknown): LLMConfigError {
  try {
    work();
  } catch (error) {
    if (error instanceof LLMConfigError) return error;
    throw error;
  }
  throw new Error("nothing was thrown");
}

describe("the model settings from the environment and from the store", () => {
  const stored = {
    LLM_PROVIDER: "openai",
    LLM_API_URL: "https://stored.test/v1",
    LLM_API_KEY: randomUUID(),
    LLM_MODEL: "stored-model",
    LLM_MODEL_EFFORT: "low",
    LLM_CONTEXT_WINDOW: "65536",
  } satisfies Record<ModelSettingName, string>;
  let remove = () => {};
  afterEach(() => {
    remove();
    remove = () => {};
  });

  test("every setting comes from the store when the environment is silent", () => {
    remove = useStoredSettings(stored);
    expect(resolveConfig()).toEqual({
      provider: "openai",
      providerExplicit: true,
      apiKey: stored.LLM_API_KEY,
      model: "stored-model",
      apiUrl: "https://stored.test/v1",
      modelEffort: "low",
      contextWindow: "65536",
    });
    expect(providerInEffect()).toBe("openai");
  });

  test.each([
    ["LLM_PROVIDER", "custom"],
    ["LLM_API_URL", "https://environment.test/v1"],
    ["LLM_API_KEY", randomUUID()],
    ["LLM_MODEL", "environment-model"],
    ["LLM_MODEL_EFFORT", "high"],
    ["LLM_CONTEXT_WINDOW", "32768"],
  ] as const)("the environment wins over the store: %s", (name, text) => {
    remove = useStoredSettings(stored);
    process.env[name] = text;
    expect(resolveConfig()[PARTS[name]]).toBe(text);
  });

  test("a key in the environment is never sent to a stored address", () => {
    remove = useStoredSettings(stored);
    process.env.LLM_API_KEY = randomUUID();
    expect(resolveConfig()).toMatchObject({
      provider: "gemini",
      providerExplicit: false,
      apiKey: process.env.LLM_API_KEY,
      apiUrl: undefined,
    });
  });

  test.each(NAMES)("an unknown setting stops the configuration: %s", (name) => {
    for (const reason of REASONS) {
      const error = thrownBy(() => resolveConfig(undefined, sourceOf({ [name]: { from: "unknown", reason } })));
      expect(error.reason).toBe("settings_unknown");
      expect(error.message).toBe(unknownSettingSentence(name, reason));
    }
  });

  test("of several unknown settings the first in the order of reading is named", () => {
    const readings: Partial<Record<ModelSettingName, SettingReading>> = {};
    for (const name of [...NAMES].reverse()) {
      readings[name] = { from: "unknown", reason: "invalid" };
      const error = thrownBy(() => resolveConfig(undefined, sourceOf(readings)));
      expect(error.message).toBe(unknownSettingSentence(name, "invalid"));
    }
  });

  test("an override is not read", () => {
    const unknown: SettingReading = { from: "unknown", reason: "refused" };
    for (const name of NAMES) {
      const config = resolveConfig(
        { [PARTS[name]]: name === "LLM_PROVIDER" ? "ollama" : "typed" },
        sourceOf({ [name]: unknown }),
      );
      expect(config[PARTS[name]]).toBe(name === "LLM_PROVIDER" ? "ollama" : "typed");
    }
  });

  test("the provider that is shown while it is unknown is the default", () => {
    expect(providerInEffect(sourceOf({ LLM_PROVIDER: { from: "unknown", reason: "invalid" } }))).toBe("gemini");
  });

  test("a value of only spaces is not set", () => {
    for (const name of NAMES) process.env[name] = "   ";
    const errors = spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(resolveConfig()).toEqual({
        provider: "gemini",
        providerExplicit: false,
        apiKey: undefined,
        model: DEFAULT_MODELS.gemini,
        apiUrl: undefined,
      });
      process.env.LLM_PROVIDER = "ollama";
      expect(resolveConfig()).toMatchObject({ model: DEFAULT_MODELS.ollama, apiUrl: DEFAULT_API_URLS.ollama });
      expect(errors).not.toHaveBeenCalled();
    } finally {
      errors.mockRestore();
    }
  });

  test("a provider Studio does not know is gemini, and one error line says so without the text", () => {
    const errors = spyOn(console, "error").mockImplementation(() => {});
    try {
      for (const text of [" openai ", "opnai"]) {
        errors.mockClear();
        process.env.LLM_PROVIDER = text;
        expect(resolveConfig()).toMatchObject({ provider: "gemini", providerExplicit: true });
        expect(errors.mock.calls).toEqual([
          ['[LLM] LLM_PROVIDER names no provider Studio knows, falling back to "gemini"'],
        ]);
      }
    } finally {
      errors.mockRestore();
    }
  });
});

// ============================================================================
// validateConfig
// ============================================================================

describe("validateConfig", () => {
  test("accepts every provider in DEFAULT_MODELS and rejects an unknown provider", () => {
    for (const provider of Object.keys(DEFAULT_MODELS) as LLMProviderType[]) {
      expect(() =>
        validateConfig({
          provider,
          model: DEFAULT_MODELS[provider],
          apiKey: "test-key",
          apiUrl: "https://example.test/v1",
        }),
      ).not.toThrow();
    }
    expect(() => validateConfig({ provider: "unknown-provider" as LLMProviderType, model: "test-model" })).toThrow(
      LLMConfigError,
    );
  });

  test("valid gemini config with key passes", () => {
    expect(() =>
      validateConfig({
        provider: "gemini",
        apiKey: "test-key",
        model: "gemini-2.5-flash",
      }),
    ).not.toThrow();
  });

  test("gemini without apiKey throws LLMConfigError", () => {
    expect(() =>
      validateConfig({
        provider: "gemini",
        model: "gemini-2.5-flash",
      }),
    ).toThrow(LLMConfigError);
  });

  test("openai without apiKey throws LLMConfigError", () => {
    expect(() =>
      validateConfig({
        provider: "openai",
        model: "gpt-4o",
      }),
    ).toThrow(LLMConfigError);
  });

  describe("the sentence about a missing part", () => {
    const missing = (provider: LLMProviderType) => () =>
      validateConfig({ provider, providerExplicit: true, model: "m" });
    /** What is refused where nobody named a provider: the default one without a key. */
    const unnamed = (): LLMConfigError => {
      try {
        validateConfig(resolveConfig());
      } catch (error) {
        return error as LLMConfigError;
      }
      throw new Error("The configuration was not refused.");
    };

    test("names the variable where this server stores no settings", () => {
      expect(missing("gemini")).toThrow("Gemini API key is required. Set LLM_API_KEY environment variable.");
      expect(missing("openai")).toThrow("OpenAI API key is required. Set LLM_API_KEY environment variable.");
      expect(missing("custom")).toThrow("Custom provider requires LLM_API_URL environment variable.");
    });

    test("names the page first where it does", () => {
      const uninstall = useStoredSettings(NOTHING_FOR_THE_MODEL);
      const how = (name: string) =>
        `An administrator sets it on Admin, Settings, or as ${name} in the environment of the server.`;
      try {
        expect(missing("gemini")).toThrow(`Gemini API key is required. ${how("LLM_API_KEY")}`);
        expect(missing("openai")).toThrow(`OpenAI API key is required. ${how("LLM_API_KEY")}`);
        expect(missing("custom")).toThrow(`Custom provider requires an API address. ${how("LLM_API_URL")}`);
      } finally {
        uninstall();
      }
    });

    test("does not name the default provider where nobody chose one", () => {
      const { message, missing: onThePage, reason } = unnamed();
      expect(message).toBe(
        "No AI provider is chosen. Set LLM_PROVIDER to gemini, openai, ollama or custom, and LLM_API_KEY where it needs a key, in the environment of the server.",
      );
      expect(onThePage).toBeUndefined();
      expect(reason).toBe("missing_credentials");
    });

    test("leads to the page where nobody chose one, and tells the page, which shows the default, what that one lacks", () => {
      const uninstall = useStoredSettings(NOTHING_FOR_THE_MODEL);
      try {
        const { message, missing: onThePage, reason } = unnamed();
        expect(message).toBe(
          "No AI provider is chosen. An administrator chooses one on Admin, Settings, or with LLM_PROVIDER, and LLM_API_KEY where it needs a key, in the environment of the server.",
        );
        expect(onThePage).toBe("Gemini API key is required.");
        expect(reason).toBe("missing_credentials");
      } finally {
        uninstall();
      }
    });

    test("names the environment alone where a variable keeps the page from setting it", () => {
      process.env.LLM_API_KEY = randomUUID();
      const uninstall = useStoredSettings(NOTHING_FOR_THE_MODEL);
      try {
        expect(missing("custom")).toThrow(
          /^Custom provider requires an API address\. Set LLM_API_URL in the environment of the server\.$/,
        );
      } finally {
        uninstall();
      }
    });
  });

  test("custom without apiUrl throws LLMConfigError", () => {
    expect(() =>
      validateConfig({
        provider: "custom",
        model: "my-model",
      }),
    ).toThrow(LLMConfigError);
  });

  test("invalid provider throws LLMConfigError", () => {
    expect(() =>
      validateConfig({
        provider: "invalid" as unknown as "gemini",
        model: "some-model",
      }),
    ).toThrow(LLMConfigError);
  });

  test("empty model throws LLMConfigError", () => {
    expect(() =>
      validateConfig({
        provider: "ollama",
        model: "",
      }),
    ).toThrow(LLMConfigError);
  });

  test("whitespace-only model throws LLMConfigError", () => {
    expect(() =>
      validateConfig({
        provider: "ollama",
        model: "   ",
      }),
    ).toThrow(LLMConfigError);
  });

  test("ollama without apiKey passes validation", () => {
    expect(() =>
      validateConfig({
        provider: "ollama",
        model: "llama3.2",
      }),
    ).not.toThrow();
  });

  test("custom with apiUrl passes validation", () => {
    expect(() =>
      validateConfig({
        provider: "custom",
        model: "my-model",
        apiUrl: "https://custom.api.com/v1",
      }),
    ).not.toThrow();
  });
});

// ============================================================================
// getSafeConfigForLogging
// ============================================================================

describe("getSafeConfigForLogging", () => {
  test('masks apiKey with "***"', () => {
    const safe = getSafeConfigForLogging({
      provider: "openai",
      apiKey: "sk-super-secret-key",
      model: "gpt-4o",
      apiUrl: "https://api.openai.com/v1",
    });

    expect(safe.provider).toBe("openai");
    expect(safe.model).toBe("gpt-4o");
    expect(safe.apiUrl).toBe("https://api.openai.com/v1");
    expect(safe.apiKey).toBe("***");
  });

  test("undefined apiKey stays undefined", () => {
    const safe = getSafeConfigForLogging({
      provider: "ollama",
      model: "llama3.2",
    });

    expect(safe.apiKey).toBeUndefined();
  });

  test("the address is shown without its user, its query and its fragment", () => {
    const apiKey = `team+${crypto.randomUUID()}`;
    const withKey = (apiUrl: string) =>
      getSafeConfigForLogging({ provider: "custom", model: "m", apiUrl, apiKey }).apiUrl;
    for (const part of [apiKey, encodeURIComponent(apiKey), apiKey.slice(0, 8), apiKey.slice(-8)]) {
      expect(withKey(`https://gateway.test:81/a/${part}/v1`)).toBe("https://gateway.test:81");
      expect(withKey(`gateway.test/a/${part}/v1`)).toBe("(an address Studio cannot read)");
    }
    // Escaped so often that no 8 characters in a row stay as they are.
    const escaped = { provider: "custom", model: "m", apiKey: "a+b+c+d+e+f" } as const;
    expect(
      getSafeConfigForLogging({ ...escaped, apiUrl: "https://gateway.test/a%2bb%2Bc%2bd%2be%2bf/v1" }).apiUrl,
    ).toBe("https://gateway.test");
    expect(withKey(`https://gateway.test/${apiKey.slice(0, 7)}/v1`)).toEndWith("/v1");
    // A host is no secret of the call: a server is often named by the word its key is.
    for (const address of [`https://${apiKey.slice(-12)}.test/v1`, `${apiKey.slice(-12)}.test/v1`]) {
      expect(withKey(address)).toBe(address);
    }

    const shown = (apiUrl: string) => getSafeConfigForLogging({ provider: "custom", model: "m", apiUrl }).apiUrl;
    const secret = randomUUID();

    expect(shown("http://localhost:11434")).toBe("http://localhost:11434");
    expect(shown(`https://studio:${secret}@gateway.test:8443/v1`)).toBe("https://gateway.test:8443/v1");
    expect(shown(`https://${secret}@gateway.test/v1?token=${secret}#${secret}`)).toBe("https://gateway.test/v1");
    // A host that cannot be read is still shown, so a typing error can be found.
    expect(shown("gateway.test/v1")).toBe("gateway.test/v1");
    for (const address of [
      `https://studio:${secret}@gate way.test/v1`,
      `studio:${secret}@gateway.test/v1`,
      `gateway.test/v1?token=${secret}`,
    ]) {
      expect(shown(address)).toBe("(an address Studio cannot read)");
    }
  });
});

// ============================================================================
// Absent credentials vs an unfinished setup
// ============================================================================

/** Runs validateConfig and hands back the LLMConfigError it raised. */
function configErrorFrom(config: LLMConfig): LLMConfigError {
  try {
    validateConfig(config);
  } catch (error) {
    if (error instanceof LLMConfigError) {
      return error;
    }
    throw error;
  }
  throw new Error("validateConfig accepted a config it should have rejected");
}

describe("naming a provider is a statement of intent", () => {
  test("no LLM_PROVIDER leaves the provider implicit", () => {
    expect(resolveConfig().providerExplicit).toBe(false);
  });

  test("LLM_PROVIDER marks the provider explicit", () => {
    process.env.LLM_PROVIDER = "gemini";
    expect(resolveConfig().providerExplicit).toBe(true);
  });

  test("a blank LLM_PROVIDER is not a choice", () => {
    process.env.LLM_PROVIDER = "   ";
    expect(resolveConfig().providerExplicit).toBe(false);
  });

  test("a provider override is explicit even with no env var", () => {
    expect(resolveConfig({ provider: "openai" }).providerExplicit).toBe(true);
  });

  test("a misspelled LLM_PROVIDER still counts as intent, though the provider falls back", () => {
    process.env.LLM_PROVIDER = "gemni";
    const originalError = console.error;
    console.error = () => {};
    const config = resolveConfig();
    console.error = originalError;

    expect(config.provider).toBe("gemini");
    expect(config.providerExplicit).toBe(true);
  });
});

describe("validateConfig separates absent credentials from an unfinished setup", () => {
  test("gemini without a key is unconfigured when no provider was named", () => {
    const error = configErrorFrom({ provider: "gemini", model: DEFAULT_MODELS.gemini });
    expect(error.reason).toBe("missing_credentials");
  });

  test("gemini without a key is an unfinished setup once the provider is named", () => {
    const error = configErrorFrom({ provider: "gemini", model: DEFAULT_MODELS.gemini, providerExplicit: true });
    expect(error.reason).toBeUndefined();
  });

  test("openai without a key is unconfigured when no provider was named", () => {
    const error = configErrorFrom({ provider: "openai", model: DEFAULT_MODELS.openai });
    expect(error.reason).toBe("missing_credentials");
  });

  test("openai without a key is an unfinished setup once the provider is named", () => {
    const error = configErrorFrom({ provider: "openai", model: DEFAULT_MODELS.openai, providerExplicit: true });
    expect(error.reason).toBeUndefined();
  });
});

// ============================================================================
// LLM_MODEL_EFFORT
// ============================================================================

/*
  The allowed set is the one the installed `@ai-sdk/openai` declares for `reasoningEffort`, and
  this pins it at compile time: an SDK upgrade that adds or drops a value stops `bun run
  typecheck` until the list in `src/lib/llm/types.ts` follows it.
*/
type SdkEffort = NonNullable<OpenAILanguageModelChatOptions["reasoningEffort"]>;
const everySdkEffortIsAllowed: [SdkEffort] extends [LLMModelEffort] ? true : false = true;
const everyAllowedEffortIsTheSdks: [LLMModelEffort] extends [SdkEffort] ? true : false = true;

describe("LLM_MODEL_EFFORT", () => {
  test("the allowed set is the SDK's own, compile-time pinned above", () => {
    expect(everySdkEffortIsAllowed && everyAllowedEffortIsTheSdks).toBe(true);
    expect([...LLM_MODEL_EFFORTS].sort()).toEqual(["high", "low", "max", "medium", "minimal", "none", "xhigh"]);
  });

  test("unset leaves the effort undefined, so nothing is sent", () => {
    process.env.LLM_PROVIDER = "openai";
    expect(resolveConfig().modelEffort).toBeUndefined();
    expect("modelEffort" in resolveConfig()).toBe(false);
  });

  test("an empty or blank value is the same as unset", () => {
    process.env.LLM_PROVIDER = "openai";
    process.env.LLM_MODEL_EFFORT = "   ";
    expect(resolveConfig().modelEffort).toBeUndefined();
  });

  test("the value is trimmed and lower-cased", () => {
    process.env.LLM_PROVIDER = "openai";
    process.env.LLM_MODEL_EFFORT = "  High ";
    expect(resolveConfig().modelEffort).toBe("high");
  });

  test("an override wins over the environment", () => {
    process.env.LLM_MODEL_EFFORT = "high";
    expect(resolveConfig({ provider: "openai", modelEffort: "low" }).modelEffort).toBe("low");
  });

  test.each([...LLM_MODEL_EFFORTS])("%s is accepted for openai", (effort) => {
    const config: LLMConfig = { provider: "openai", apiKey: "sk", model: "gpt-6-luna", modelEffort: effort };
    expect(() => validateConfig(config)).not.toThrow();
    expect(validModelEffort(config)).toBe(effort);
  });

  test("an unknown value is refused with the allowed set named", () => {
    const error = configErrorFrom({ provider: "openai", apiKey: "sk", model: "gpt-6-luna", modelEffort: "turbo" });
    expect(error.message).toBe(
      'Unknown LLM_MODEL_EFFORT "turbo". Allowed values: none, minimal, low, medium, high, xhigh, max.',
    );
    expect(error.provider).toBe("openai");
  });

  test.each(["gemini", "ollama", "custom"] as const)("is refused for %s, which never sends it", (provider) => {
    const error = configErrorFrom({
      provider,
      apiKey: "k",
      apiUrl: "https://llm.internal/v1",
      model: "m",
      modelEffort: "low",
    });
    expect(error.message).toBe(
      `LLM_MODEL_EFFORT applies to LLM_PROVIDER=openai only; unset it for the ${provider} provider.`,
    );
    expect(error.provider).toBe(provider);
  });

  test("unset passes validation for every provider exactly as before", () => {
    for (const provider of Object.keys(DEFAULT_MODELS) as LLMProviderType[]) {
      expect(validModelEffort({ provider, model: "m" })).toBeUndefined();
    }
  });

  test("the effort is part of the logged configuration", () => {
    const safe = getSafeConfigForLogging({ provider: "openai", apiKey: "sk", model: "gpt-6-luna", modelEffort: "low" });
    expect(safe.modelEffort).toBe("low");
  });
});

// ============================================================================
// LLM_CONTEXT_WINDOW
// ============================================================================

const PROVIDERS = Object.keys(DEFAULT_MODELS) as LLMProviderType[];

describe("LLM_CONTEXT_WINDOW", () => {
  test.each(PROVIDERS)("a positive whole number is a setting for %s", (provider) => {
    process.env.LLM_CONTEXT_WINDOW = " 65536 ";
    expect(validContextWindow(resolveConfig({ provider }))).toBe(65_536);
  });

  test.each(PROVIDERS)("unset or blank is no setting for %s", (provider) => {
    expect("contextWindow" in resolveConfig({ provider })).toBe(false);
    process.env.LLM_CONTEXT_WINDOW = "   ";
    expect("contextWindow" in resolveConfig({ provider })).toBe(false);
    expect(validContextWindow(resolveConfig({ provider }))).toBeUndefined();
  });

  for (const provider of PROVIDERS) {
    test.each(["0", "-1", "32k", "1.5", "1e5", "9007199254740993"])(`%s is refused for ${provider}`, (value) => {
      process.env.LLM_CONTEXT_WINDOW = value;
      let caught: unknown;
      try {
        validContextWindow(resolveConfig({ provider }));
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(LLMConfigError);
      expect((caught as LLMConfigError).message).toBe(
        `LLM_CONTEXT_WINDOW is "${value}". It must be a whole number of tokens above zero, such as 32768.`,
      );
      expect((caught as LLMConfigError).provider).toBe(provider);
    });
  }

  test("an override wins over the environment", () => {
    process.env.LLM_CONTEXT_WINDOW = "65536";
    expect(resolveConfig({ contextWindow: "16384" }).contextWindow).toBe("16384");
  });

  test("the chat surface has no use for it, so a wrong value does not stop it", () => {
    expect(() => validateConfig({ provider: "ollama", model: "m", contextWindow: "32k" })).not.toThrow();
  });

  test("it is part of the logged configuration", () => {
    expect(getSafeConfigForLogging({ provider: "ollama", model: "m", contextWindow: "32k" }).contextWindow).toBe("32k");
  });
});
