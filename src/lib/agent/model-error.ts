/**
 * What the model's server said when it failed a run, as the run's ending records it for an administrator (#3891).
 *
 * What the server answered, or how the connection to it failed, which may name its address: never a header, and no text
 * that repeats what was sent (`sent-text.ts`). The message and the code pass the scrub of the run's connection, as every
 * text of a provider and of a model does, and before it that of the model's own key, which some servers repeat.
 * `readerEvent` (streamed-entry.ts) hands the record to an administrator only.
 *
 * Both functions take the configuration the failed drive ran with, because the settings may have changed since. It is
 * undefined for a failure from before it was resolved: no server was asked then, so none said anything.
 */
import { type ProviderTextScrub, recordedProviderCode, scrubProviderText } from "@/lib/db/operations/provider-text";
import { type LLMConfig, LLMConfigError, LLMError } from "@/lib/llm/types";
import { MODEL_KEY_WITHHELD, withoutModelSecrets, withStatusOfWithheld } from "@/lib/llm/utils/model-secrets";
import type { AgentModelError } from "./types";

/** The length a message is cut at. */
export const MODEL_ERROR_CHARACTERS = 512;

const CUT = " (cut here by Studio)";

const REPEATS_WITHHELD = "(Studio withheld this text because it repeated part of the question or of the rows.)";

/** A text of the model's server without its key, a credential of the connection, and what the request held. */
function withoutSecrets(
  message: string,
  connection: ProviderTextScrub,
  { repeatsSent }: LLMError,
  config: LLMConfig | undefined,
): string {
  if (repeatsSent === true) return REPEATS_WITHHELD;
  const shown = config === undefined ? message : withoutModelSecrets(message, config);
  if (shown === MODEL_KEY_WITHHELD) return shown;
  // Read from the text itself: a word that is masked in `shown` may be the one that holds the credential.
  const scrubbed = scrubProviderText(connection, message);
  return scrubbed === message ? shown : scrubbed;
}

/**
 * A failure as a log line may hold it (#3891): the same value where its text holds no secret, otherwise an error of the
 * same name whose message and stack are the scrubbed text. The failure given is never changed.
 */
export function loggedModelFailure(
  error: unknown,
  connection: ProviderTextScrub,
  config: LLMConfig | undefined,
): unknown {
  if (!(error instanceof LLMError)) return error;
  const message = withoutSecrets(error.message, connection, error, config);
  if (message === error.message) return error;
  const logged = new Error(withStatusOfWithheld(message, error.stated?.status));
  logged.name = error.name;
  return logged;
}

/**
 * The record of a failure the model's server caused, undefined for any other. A setting Studio refused is another:
 * no server was asked.
 */
export function modelErrorOf(
  error: unknown,
  connection: ProviderTextScrub,
  config: LLMConfig | undefined,
): AgentModelError | undefined {
  if (config === undefined || !(error instanceof LLMError) || error instanceof LLMConfigError) return undefined;
  const { status, code, message = error.message } = error.stated ?? {};
  // A code is kept as the server wrote it or not at all.
  const free = code === undefined || withoutModelSecrets(code, config) !== code ? undefined : code;
  const kept = recordedProviderCode(connection, free);
  return {
    ...(status === undefined ? {} : { status }),
    ...(kept === undefined ? {} : { code: bounded(kept) }),
    // Scrubbed whole and cut after it: a key the cut goes through would no longer be found.
    message: bounded(withoutSecrets(message, connection, error, config)),
  };
}

const bounded = (text: string): string =>
  text.length > MODEL_ERROR_CHARACTERS ? `${text.slice(0, MODEL_ERROR_CHARACTERS)}${CUT}` : text;
