/**
 * LLM Configuration Utilities
 * The model settings, from the environment and then the stored settings, and the default configuration
 */

import type { EditableSettingName } from "@/lib/settings/definitions";
import { ADDRESS_BEHIND_GUARD, unknownOnThePage, unknownSettingSentence } from "@/lib/settings/unknown";
import { lockedBy, lockOnThePage, readSetting, type SettingSource } from "@/lib/settings/values";
import {
  DEFAULT_API_URLS,
  DEFAULT_MODELS,
  DEFAULT_PROVIDER,
  httpAddress,
  providerOf,
  PROVIDERS,
} from "../model-defaults";
import { type LLMConfig, type LLMModelEffort, type LLMProviderType, LLM_MODEL_EFFORTS, LLMConfigError } from "../types";

export { DEFAULT_API_URLS, DEFAULT_MODELS, DEFAULT_PROVIDER, httpAddress };

// ============================================================================
// Reading the settings
// ============================================================================

/**
 * The text of a model setting, or undefined where its default applies.
 *
 * @throws LLMConfigError with the reason `settings_unknown` where a stored value is not known. A default in its place
 *         could send a question, or the key, to a server nobody chose.
 */
function settingText(source: SettingSource, name: EditableSettingName): string | undefined {
  const reading = source(name);
  if (reading.from === "unknown") {
    const { reason } = reading;
    const sentence = unknownSettingSentence(name, reason);
    throw new LLMConfigError(sentence, undefined, "settings_unknown", unknownOnThePage(name, reason));
  }
  return reading.from === "default" ? undefined : reading.text;
}

/** The provider that is set, for display only: the default while it is not known. A call goes through `resolveConfig`. */
export function providerInEffect(source: SettingSource = readSetting): LLMProviderType {
  const reading = source("LLM_PROVIDER");
  return providerOf("text" in reading ? reading.text : undefined);
}

/** The provider `text` names, with an error line for a name Studio does not know. Admin, Settings shows the name itself. */
function resolveProvider(text: string | undefined): LLMProviderType {
  const provider = providerOf(text);
  const named = text?.toLowerCase();
  if (named !== undefined && named !== provider) {
    console.error(`[LLM] LLM_PROVIDER names no provider Studio knows, falling back to "${DEFAULT_PROVIDER}"`);
  }
  return provider;
}

// ============================================================================
// Configuration Resolution
// ============================================================================

/**
 * Resolve the LLM configuration from its settings, with optional overrides. An overridden setting is not read.
 *
 * A provider that is named counts as named also where it is misspelled: whoever wrote it meant to use AI, and
 * `resolveProvider` falls back, so the sentence about the missing key is the only thing left to tell them.
 *
 * @param source - where the settings are read, in place of the ones in force
 * @throws LLMConfigError with the reason `settings_unknown` for the first setting that is not known
 */
export function resolveConfig(overrides: Partial<LLMConfig> = {}, source: SettingSource = readSetting): LLMConfig {
  const providerText = overrides.provider ?? settingText(source, "LLM_PROVIDER");
  const provider = overrides.provider ?? resolveProvider(providerText);
  const apiUrl = overrides.apiUrl ?? settingText(source, "LLM_API_URL") ?? DEFAULT_API_URLS[provider];
  const apiKey = overrides.apiKey ?? settingText(source, "LLM_API_KEY");
  const model = overrides.model ?? settingText(source, "LLM_MODEL") ?? DEFAULT_MODELS[provider];
  const modelEffort = overrides.modelEffort ?? settingText(source, "LLM_MODEL_EFFORT")?.trim().toLowerCase();
  const contextWindow = overrides.contextWindow ?? settingText(source, "LLM_CONTEXT_WINDOW")?.trim();

  return {
    provider,
    providerExplicit: providerText !== undefined,
    apiKey,
    model,
    apiUrl,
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

/** A part the provider cannot do without, and what is said of it on a server without stored settings. */
interface MissingPart {
  readonly provider: LLMProviderType;
  readonly name: EditableSettingName;
  readonly missing: string;
  readonly withoutPage: string;
  readonly reason?: LLMConfigError["reason"];
}

/** Says where the part can be set on this server: on the page too, unless a variable keeps it off there. */
function missingPart({ provider, name, missing, withoutPage, reason }: MissingPart): LLMConfigError {
  const lock = lockOnThePage(name);
  if (lock === undefined) return new LLMConfigError(withoutPage, provider, reason);
  if (lock === null) {
    const how = `An administrator sets it on Admin, Settings, or as ${name} in the environment of the server.`;
    return new LLMConfigError(`${missing} ${how}`, provider, reason, missing);
  }
  // What the page does not take although no variable of the model says so, the private network guard holds.
  if (lockedBy(name) === null) return new LLMConfigError(ADDRESS_BEHIND_GUARD, provider, reason);
  return new LLMConfigError(`${missing} Set ${name} in the environment of the server.`, provider, reason);
}

const NAMED_IN_ENVIRONMENT = "and LLM_API_KEY where it needs a key, in the environment of the server.";
const CHOSEN_ON_PAGE = `An administrator chooses one on Admin, Settings, or with LLM_PROVIDER, ${NAMED_IN_ENVIRONMENT}`;
const CHOSEN_IN_ENVIRONMENT = `Set LLM_PROVIDER to ${PROVIDERS.slice(0, -1).join(", ")} or ${PROVIDERS.at(-1)}, ${NAMED_IN_ENVIRONMENT}`;

/**
 * The refusal where nobody named a provider. It does not name the default one, which reads as a choice somebody made;
 * the page shows that default in its own field, so it alone is told what the default lacks.
 */
function noProvider(missing: string): LLMConfigError {
  const hasPage = lockOnThePage("LLM_PROVIDER") !== undefined;
  const sentence = `No AI provider is chosen. ${hasPage ? CHOSEN_ON_PAGE : CHOSEN_IN_ENVIRONMENT}`;
  return new LLMConfigError(sentence, DEFAULT_PROVIDER, "missing_credentials", hasPage ? missing : undefined);
}

const missingKey = (provider: LLMProviderType, label: string, config: LLMConfig): LLMConfigError => {
  const missing = `${label} API key is required.`;
  if (!config.providerExplicit && provider === DEFAULT_PROVIDER) return noProvider(missing);
  return missingPart({
    provider,
    name: "LLM_API_KEY",
    missing,
    withoutPage: `${missing} Set LLM_API_KEY environment variable.`,
    reason: unconfiguredReason(config),
  });
};

/** The refusal of a custom provider without an address, which has none of its own. */
export const missingAddress = (): LLMConfigError =>
  missingPart({
    provider: "custom",
    name: "LLM_API_URL",
    missing: "Custom provider requires an API address.",
    withoutPage: "Custom provider requires LLM_API_URL environment variable.",
  });

/**
 * Validate LLM configuration
 * @throws LLMConfigError if configuration is invalid
 */
export function validateConfig(config: LLMConfig): void {
  // Validate provider
  if (!PROVIDERS.includes(config.provider)) {
    throw new LLMConfigError(
      `Invalid provider: ${config.provider}. Valid options: ${PROVIDERS.join(", ")}`,
      config.provider,
    );
  }

  // Validate API key requirements
  if (config.provider === "gemini" && !config.apiKey) {
    throw missingKey("gemini", "Gemini", config);
  }

  if (config.provider === "openai" && !config.apiKey) {
    throw missingKey("openai", "OpenAI", config);
  }

  // Validate API URL for custom provider
  if (config.provider === "custom" && !config.apiUrl) {
    throw missingAddress();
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
