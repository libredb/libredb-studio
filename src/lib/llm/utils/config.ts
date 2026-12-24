/**
 * LLM Configuration Utilities
 * Environment variable resolution and default configuration
 */

import { type LLMConfig, type LLMModelEffort, type LLMProviderType, LLM_MODEL_EFFORTS, LLMConfigError } from "../types";

// ============================================================================
// Default Configuration
// ============================================================================

export const DEFAULT_PROVIDER: LLMProviderType = "gemini";

export const DEFAULT_MODELS: Record<LLMProviderType, string> = {
  gemini: "gemini-2.5-flash",
  openai: "gpt-4o",
  ollama: "llama3.2",
  custom: "gpt-3.5-turbo",
};

const VALID_PROVIDERS = Object.keys(DEFAULT_MODELS) as LLMProviderType[];

export const DEFAULT_API_URLS: Record<string, string> = {
  ollama: "http://localhost:11434/v1",
  openai: "https://api.openai.com/v1",
};

// ============================================================================
// Environment Resolution
// ============================================================================

/**
 * Whether the operator named a provider at all. A misspelling still counts: they meant to use AI,
 * and `resolveProvider` silently falls back, so the key error is the only thing left to tell them.
 */
function isProviderNamed(): boolean {
  return (process.env.LLM_PROVIDER ?? "").trim() !== "";
}

/** The provider `LLM_PROVIDER` selects, without a word about a value it does not know: `resolveProvider` reports that. */
export function providerInEffect(): LLMProviderType {
  const provider = process.env.LLM_PROVIDER?.toLowerCase() as LLMProviderType;
  return VALID_PROVIDERS.includes(provider) ? provider : DEFAULT_PROVIDER;
}

function resolveProvider(): LLMProviderType {
  const provider = process.env.LLM_PROVIDER?.toLowerCase();
  const inEffect = providerInEffect();

  if (provider && provider !== inEffect) {
    console.error(`[LLM] Invalid provider "${provider}", falling back to "${DEFAULT_PROVIDER}"`);
  }

  return inEffect;
}

function resolveApiKey(provider: LLMProviderType): string | undefined {
  const apiKey = process.env.LLM_API_KEY;

  // Ollama doesn't require API key
  if (!apiKey && provider === "ollama") {
    return undefined;
  }

  return apiKey;
}

function resolveModel(provider: LLMProviderType): string {
  const model = process.env.LLM_MODEL;
  return model || DEFAULT_MODELS[provider];
}

function resolveApiUrl(provider: LLMProviderType): string | undefined {
  // Primary: LLM_API_URL
  const apiUrl = process.env.LLM_API_URL;
  if (apiUrl) {
    return apiUrl;
  }

  // Default URLs for specific providers
  if (provider === "ollama") {
    return DEFAULT_API_URLS.ollama;
  }

  if (provider === "openai") {
    return DEFAULT_API_URLS.openai;
  }

  // Custom provider requires explicit URL
  if (provider === "custom") {
    return undefined;
  }

  return undefined;
}

/** `LLM_MODEL_EFFORT`, trimmed and lower-cased; unset or blank leaves the provider's default. */
function resolveModelEffort(): string | undefined {
  const effort = (process.env.LLM_MODEL_EFFORT ?? "").trim().toLowerCase();
  return effort === "" ? undefined : effort;
}

/** `LLM_CONTEXT_WINDOW`, trimmed; unset or blank means that there is no setting. */
function resolveContextWindow(): string | undefined {
  const tokens = (process.env.LLM_CONTEXT_WINDOW ?? "").trim();
  return tokens === "" ? undefined : tokens;
}

// ============================================================================
// Configuration Resolution
// ============================================================================

/**
 * Resolve LLM configuration from environment variables with optional overrides
 */
export function resolveConfig(overrides?: Partial<LLMConfig>): LLMConfig {
  const provider = overrides?.provider ?? resolveProvider();
  const modelEffort = overrides?.modelEffort ?? resolveModelEffort();
  const contextWindow = overrides?.contextWindow ?? resolveContextWindow();

  return {
    provider,
    providerExplicit: overrides?.provider !== undefined || isProviderNamed(),
    apiKey: overrides?.apiKey ?? resolveApiKey(provider),
    model: overrides?.model ?? resolveModel(provider),
    apiUrl: overrides?.apiUrl ?? resolveApiUrl(provider),
    // Absent rather than undefined when unset, so a configuration without it is the same object
    // it was before the variable existed.
    ...(modelEffort === undefined ? {} : { modelEffort }),
    ...(contextWindow === undefined ? {} : { contextWindow }),
  };
}

// ============================================================================
// Configuration Validation
// ============================================================================

/**
 * Why credentials are absent: switched off, or a setup someone started and did not finish. Only the
 * first is silent to the caller, so a named provider never hides its own missing key.
 */
export function unconfiguredReason(config: LLMConfig): "missing_credentials" | undefined {
  return config.providerExplicit ? undefined : "missing_credentials";
}

/**
 * The configured reasoning effort, narrowed, or undefined when none is configured.
 *
 * OpenAI only, because it is the one provider whose every surface sends the value: its chat
 * surface as `reasoning_effort`, its agent surface as the Responses API's `reasoning.effort`.
 * Gemini, Ollama and a custom endpoint have no such field on either surface, so accepting the
 * variable for them would be a setting that silently does nothing.
 *
 * Exported separately from `validateConfig` because the Ollama and custom chat providers replace
 * the base validation with their own and must still refuse it.
 *
 * @throws LLMConfigError for a value outside `LLM_MODEL_EFFORTS`, or any value with a provider
 *         other than openai
 */
export function validModelEffort(config: LLMConfig): LLMModelEffort | undefined {
  const effort = config.modelEffort;
  if (effort === undefined) return undefined;
  if (!isModelEffort(effort)) throw new LLMConfigError(unknownEffortMessage(effort), config.provider);
  if (config.provider !== "openai") throw new LLMConfigError(effortProviderMessage(config.provider), config.provider);
  return effort;
}

function isModelEffort(value: string): value is LLMModelEffort {
  return (LLM_MODEL_EFFORTS as readonly string[]).includes(value);
}

// Built on one line each: bun's line coverage under-counts the continuation lines of multi-line
// string concatenation.
const unknownEffortMessage = (effort: string): string =>
  `Unknown LLM_MODEL_EFFORT "${effort}". Allowed values: ${LLM_MODEL_EFFORTS.join(", ")}.`;

const effortProviderMessage = (provider: string): string =>
  `LLM_MODEL_EFFORT applies to LLM_PROVIDER=openai only; unset it for the ${provider} provider.`;

/**
 * The number of tokens `LLM_CONTEXT_WINDOW` names, or undefined when it is not set.
 *
 * Read by the agent alone, which is why `validateConfig` does not call it: the chat surface sends no
 * window and fits nothing into one, so a wrong value stops the agent and not the chat.
 *
 * @throws LLMConfigError for anything but a whole number above zero
 */
export function validContextWindow(config: LLMConfig): number | undefined {
  const tokens = config.contextWindow;
  if (tokens === undefined) return undefined;
  if (!/^[1-9]\d*$/.test(tokens) || !Number.isSafeInteger(Number(tokens))) {
    throw new LLMConfigError(contextWindowMessage(tokens), config.provider);
  }
  return Number(tokens);
}

const contextWindowMessage = (tokens: string): string =>
  `LLM_CONTEXT_WINDOW is "${tokens}". It must be a whole number of tokens above zero, such as 32768.`;

/**
 * Validate LLM configuration
 * @throws LLMConfigError if configuration is invalid
 */
export function validateConfig(config: LLMConfig): void {
  // Validate provider
  if (!VALID_PROVIDERS.includes(config.provider)) {
    throw new LLMConfigError(
      `Invalid provider: ${config.provider}. Valid options: ${VALID_PROVIDERS.join(", ")}`,
      config.provider,
    );
  }

  // Validate API key requirements
  if (config.provider === "gemini" && !config.apiKey) {
    throw new LLMConfigError(
      "Gemini API key is required. Set LLM_API_KEY environment variable.",
      "gemini",
      unconfiguredReason(config),
    );
  }

  if (config.provider === "openai" && !config.apiKey) {
    throw new LLMConfigError(
      "OpenAI API key is required. Set LLM_API_KEY environment variable.",
      "openai",
      unconfiguredReason(config),
    );
  }

  // Validate API URL for custom provider
  if (config.provider === "custom" && !config.apiUrl) {
    throw new LLMConfigError("Custom provider requires LLM_API_URL environment variable.", "custom");
  }

  // Validate model
  if (!config.model || config.model.trim() === "") {
    throw new LLMConfigError(`Model name is required for ${config.provider} provider.`, config.provider);
  }

  validModelEffort(config);
}

// ============================================================================
// Utility Functions
// ============================================================================

/** The address as a URL, or null where it is none that a model's server can be called at. */
export function httpAddress(address: string): URL | null {
  const url = URL.canParse(address) ? new URL(address) : null;
  return url !== null && /^https?:$/.test(url.protocol) ? url : null;
}

/** So many characters of the key in a row are a part of it wherever they stand. */
export const PART_OF_KEY = 8;

/** Every part of the key of `PART_OF_KEY` characters. None for a shorter key. */
export function partsOfKey(key: string): ReadonlySet<string> {
  const parts = new Set<string>();
  for (let at = 0; at + PART_OF_KEY <= key.length; at += 1) parts.add(key.slice(at, at + PART_OF_KEY));
  return parts;
}

/** A text with every %XX of an ASCII character read, whichever characters its writer escaped and in either case. */
export const percentRead = (text: string): string =>
  text.replace(/%([0-7][0-9a-f])/gi, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)));

/** Whether a path holds a part of the key, as it is or percent-encoded. */
export function pathHoldsKey(path: string, key = ""): boolean {
  const parts = [...partsOfKey(key)];
  return [path, percentRead(path)].some((read) => parts.some((part) => read.includes(part)));
}

/** The scheme and the host of an address, whether it can be read as a URL or not. */
const BEFORE_PATH = /^(?:[^/]*\/\/)?[^/]*/;

/**
 * The address as a log line or a sentence shows it: without a user name, a password, a query and a fragment, and as its
 * origin alone where its path holds the key. The host is not looked at: a key is often the word a server is named by.
 */
export function shownAddress(address: string, key: string | undefined): string {
  const holdsKey = pathHoldsKey(address.replace(BEFORE_PATH, ""), key);
  if (!holdsKey && !/[@?#]/.test(address)) return address;
  const url = httpAddress(address);
  // Which part of it is a password cannot be told, so none of it is shown.
  if (url === null) return "(an address Studio cannot read)";
  if (holdsKey) return url.origin;
  url.username = "";
  url.password = "";
  url.search = "";
  url.hash = "";
  return url.href;
}

/**
 * Get safe config for logging (API key masked, the address as `shownAddress` gives it)
 */
export function getSafeConfigForLogging(config: LLMConfig): Record<string, string | undefined> {
  return {
    provider: config.provider,
    model: config.model,
    apiUrl: config.apiUrl === undefined ? undefined : shownAddress(config.apiUrl, config.apiKey),
    apiKey: config.apiKey ? "***" : undefined,
    modelEffort: config.modelEffort,
    contextWindow: config.contextWindow,
  };
}
