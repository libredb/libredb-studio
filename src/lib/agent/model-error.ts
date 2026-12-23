/**
 * What the model's server said when it failed a run, as the run's ending records it for an administrator (#3891).
 *
 * What the server answered, or how the connection to it failed, which may name its address: never a header, and no text
 * that repeats what was sent (`sent-text.ts`). The message and the code pass the scrub of the run's connection, as every
 * text of a provider and of a model does, and before it that of the model's own key, which some servers repeat.
 * `readerEvent` (streamed-entry.ts) hands the record to an administrator only.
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

const REPEATS_WITHHELD = "(Studio withheld this text because it repeated part of the question or of the rows.)";

/** A word a server masked in part, as in "sk-ab****wxyz" and "sk-...wxyz": what it left readable is of the key. */
const MASKED = /\*{3}|(?:\.{3}|\u2026)\w/;

/** A word that ends in dots, with what stands before them. The start of a key is masked from this length. */
const CUT_SHORT = /([\w-]{4,})(?:\.{3}|\u2026)/;

/** The forms of the model's key, and of a user name and a password in the address of its server. */
function modelScrub(): ProviderTextScrub {
  const { apiKey, apiUrl } = resolveConfig();
  const address = apiUrl !== undefined && URL.canParse(apiUrl) ? new URL(apiUrl) : null;
  return secretsTextScrub([apiKey ?? "", ...(address === null ? [] : [address.username, address.password])]);
}

function withoutMaskedWords(message: string): string {
  const key = resolveConfig().apiKey ?? "";
  const startsTheKey = (word: string): boolean => {
    const stem = CUT_SHORT.exec(word)?.[1];
    return stem !== undefined && key.startsWith(stem);
  };
  return message
    .split(/(\s+)/)
    .map((word) => (MASKED.test(word) || startsTheKey(word) ? "***" : word))
    .join("");
}

/** A text of the model's server without its key, a credential of the connection, and what the request held. */
function withoutSecrets(message: string, connection: ProviderTextScrub, { repeatsSent }: LLMError): string {
  if (repeatsSent === true) return REPEATS_WITHHELD;
  return scrubProviderText(modelScrub(), message) === message
    ? withoutMaskedWords(scrubProviderText(connection, message))
    : KEY_WITHHELD;
}

/**
 * A failure as a log line may hold it (#3891): the same value where its text holds no secret, otherwise an error of the
 * same name whose message and stack are the scrubbed text. The failure given is never changed.
 */
export function loggedModelFailure(error: unknown, connection: ProviderTextScrub): unknown {
  if (!(error instanceof LLMError)) return error;
  const message = withoutSecrets(error.message, connection, error);
  if (message === error.message) return error;
  const logged = new Error(message);
  logged.name = error.name;
  return logged;
}

/**
 * The record of a failure the model's server caused, undefined for any other. A setting Studio refused is another:
 * no server was asked.
 */
export function modelErrorOf(error: unknown, connection: ProviderTextScrub): AgentModelError | undefined {
  if (!(error instanceof LLMError) || error instanceof LLMConfigError) return undefined;
  const { status, code, message = error.message } = error.stated ?? {};
  const kept = recordedProviderCode(connection, recordedProviderCode(modelScrub(), code));
  return {
    ...(status === undefined ? {} : { status }),
    ...(kept === undefined ? {} : { code: bounded(kept) }),
    // Scrubbed whole and cut after it: a key the cut goes through would no longer be found.
    message: bounded(withoutSecrets(message, connection, error)),
  };
}

const bounded = (text: string): string =>
  text.length > MODEL_ERROR_CHARACTERS ? `${text.slice(0, MODEL_ERROR_CHARACTERS)}${CUT}` : text;
