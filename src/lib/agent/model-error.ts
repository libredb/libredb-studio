/**
 * What the model's server said when it failed a run, as the run's ending records it for an administrator (#3891).
 *
 * Only what the server answered: never the request, a header or an address. The message and the code pass the scrub of
 * the run's connection, as every text of a provider and of a model does, and before it that of the model's own key,
 * which some servers repeat. `readerEvent` (streamed-entry.ts) hands the record to an administrator only.
 */
import {
  type ProviderTextScrub,
  recordedProviderCode,
  scrubProviderText,
  secretsTextScrub,
} from "@/lib/db/operations/provider-text";
import { LLMConfigError, LLMError } from "@/lib/llm/types";
import { resolveConfig } from "@/lib/llm/utils/config";
import type { AgentModelError } from "./types";

/** The length a message is cut at. */
export const MODEL_ERROR_CHARACTERS = 512;

const CUT = " (cut here by Studio)";

const KEY_WITHHELD =
  "(Studio withheld this text because it contained the key of the model server. A key that is also a word of the text causes this too)";

/** A word a server masked in part, as in "sk-ab****wxyz" and "sk-...wxyz": what it left readable is of the key. */
const MASKED = /\*{3}|(?:\.{3}|\u2026)\w/;

/** The forms of the model's key, and of a password in the address of its server. */
function modelScrub(): ProviderTextScrub {
  const { apiKey, apiUrl } = resolveConfig();
  const password = apiUrl !== undefined && URL.canParse(apiUrl) ? new URL(apiUrl).password : "";
  return secretsTextScrub([apiKey ?? "", password]);
}

const withoutMaskedWords = (message: string): string =>
  message
    .split(/(\s+)/)
    .map((word) => (MASKED.test(word) ? "***" : word))
    .join("");

/**
 * The record of a failure the model's server caused, undefined for any other. A setting Studio refused is another:
 * no server was asked.
 */
export function modelErrorOf(error: unknown, connection: ProviderTextScrub): AgentModelError | undefined {
  if (!(error instanceof LLMError) || error instanceof LLMConfigError) return undefined;
  const { status, code, message = error.message } = error.stated ?? {};
  const model = modelScrub();
  // Scrubbed whole and cut after it: a key the cut goes through would no longer be found.
  const scrubbed =
    scrubProviderText(model, message) === message
      ? withoutMaskedWords(scrubProviderText(connection, message))
      : KEY_WITHHELD;
  const kept = recordedProviderCode(connection, recordedProviderCode(model, code));
  return {
    ...(status === undefined ? {} : { status }),
    ...(kept === undefined ? {} : { code: bounded(kept) }),
    message: bounded(scrubbed),
  };
}

const bounded = (text: string): string =>
  text.length > MODEL_ERROR_CHARACTERS ? `${text.slice(0, MODEL_ERROR_CHARACTERS)}${CUT}` : text;
