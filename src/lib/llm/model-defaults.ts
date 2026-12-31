/**
 * The facts of the model providers: their names, the model and the address each one uses when none is set, and when two
 * addresses are the same. It reads no setting, so what decides about a stored key can use it without a reader.
 */
import type { LLMProviderType } from "./types";
import { GEMINI_DEFAULT_BASE_URL } from "./utils/gemini-endpoint";

export const DEFAULT_PROVIDER: LLMProviderType = "gemini";

export const DEFAULT_MODELS: Record<LLMProviderType, string> = {
  gemini: "gemini-2.5-flash",
  openai: "gpt-4o",
  ollama: "llama3.2",
  custom: "gpt-3.5-turbo",
};

export const PROVIDERS = Object.keys(DEFAULT_MODELS) as readonly LLMProviderType[];

/** The addresses a configuration names itself. Gemini's is left to its SDKs, and `custom` has none. */
export const DEFAULT_API_URLS: Record<string, string> = {
  ollama: "http://localhost:11434/v1",
  openai: "https://api.openai.com/v1",
};

/** The provider `text` names, in any letter case. Any other text, and none, is the default. */
export function providerOf(text: string | undefined): LLMProviderType {
  const named = text?.toLowerCase();
  return PROVIDERS.find((provider) => provider === named) ?? DEFAULT_PROVIDER;
}

/** The address a provider is asked at when none is set, or null for `custom` and for a name Studio does not know. */
export function ownAddress(provider: string): string | null {
  if (provider === "gemini") return GEMINI_DEFAULT_BASE_URL;
  return Object.hasOwn(DEFAULT_API_URLS, provider) ? DEFAULT_API_URLS[provider] : null;
}

/** The address as a URL, or null where it is none that a model's server can be called at. */
export function httpAddress(address: string): URL | null {
  const url = URL.canParse(address) ? new URL(address) : null;
  return url !== null && /^https?:$/.test(url.protocol) ? url : null;
}

/** The address without the slashes it ends in. One with a query or a fragment is left alone: a slash there is part of it. */
export function withoutTrailingSlashes(address: string): string {
  if (/[?#]/.test(address)) return address;
  let end = address.length;
  while (address[end - 1] === "/") end -= 1;
  return address.slice(0, end);
}

/**
 * The server a key is sent to: scheme, host, port and path, without the slashes and blanks at the end. It is not the
 * exact path that is called, which can keep such an end. The letter case of the host and a default port do not count,
 * and the provider's own address is the same as none (""). A user name and a query count as they stand, and a text that
 * is no http address is itself.
 *
 * This is a final format. It decides which stored keys open in later versions, so a change here asks for keys again.
 */
export function addressIdentity(address: string, provider: string): string {
  const typed = address.trim();
  const url = httpAddress(typed);
  const identity = url === null ? typed : withoutTrailingSlashes(url.href);
  return identity === ownAddress(provider) ? "" : identity;
}
