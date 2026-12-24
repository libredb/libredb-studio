/**
 * Keeps what the model's server is called with, the key and the user name, the password and the query of its address,
 * out of the texts of a failed call. Some servers repeat them, and a runtime that refuses an address quotes it.
 *
 * Every function takes the configuration of the call it reads the text of. The chat providers pass theirs
 * (`BaseLLMProvider.streamWithRetry`), the agent the one its drive began with (`src/lib/agent/model-error.ts`).
 */

import { inspect } from "node:util";
import { type ProviderTextScrub, scrubProviderText, secretsTextScrub } from "@/lib/db/operations/provider-text";
import {
  isContextLengthError,
  LLMAuthError,
  type LLMConfig,
  LLMConfigError,
  LLMContextLengthError,
  LLMError,
  LLMOwnStreamError,
  LLMRateLimitError,
  LLMSafetyError,
  LLMStreamError,
} from "../types";
import { httpAddress, PART_OF_KEY, partsOfKey, percentRead, shownAddress } from "./config";
import { API_VERSION_SUFFIX } from "./gemini-endpoint";

/** The text in place of one that holds the key or a secret part of the address. */
export const MODEL_KEY_WITHHELD =
  "(Studio withheld this text because it contained the key of the model server, or the user name, the password or the query of its address. One that is also a word of the text causes this too)";

/** Three or more stars or bullets, or dots: what a server writes in place of the part of a key it hides. */
const MASK = /[*\u2022\u25cf]{3,}|\.{3,}|\u2026/g;

/** A word of a text. A quote or a separator ends it, so that a body of JSON keeps the words around a masked key. */
const WORD = /[^\s"'`\u2018\u2019\u201c\u201d,:;=()[\]{}<>]+/g;
const INSIDE_A_WORD = /[^\s"'`\u2018\u2019\u201c\u201d,:;=()[\]{}<>]/;

/** So many are a part of it beside dots. Fewer count only where they are all that stands on that side of the dots. */
const PART_BESIDE_DOTS = 4;

/** What stands before the last `@`: of the host's part where the address can be read, otherwise of all of it. */
const USER_INFO = /^[^/]*\/\/([^/?#]*)@/;
const USER_INFO_UNREAD = /^(?:[a-z][a-z\d+.-]*:\/\/)?([^]*)@/i;

/** A part of an address with its %XX read, or as it is where they cannot be. */
function unescaped(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

/**
 * The user name and the password of an address, as they were typed, as a URL writes them and as they are sent: an error
 * can quote any of the three.
 */
function addressCredentials(address: string): readonly string[] {
  const url = httpAddress(address);
  if (url !== null && url.username === "" && url.password === "") return [];
  const typed = (url === null ? USER_INFO_UNREAD : USER_INFO).exec(address)?.[1] ?? "";
  const [name, ...password] = typed.split(":");
  const parts = [name, password.join(":"), ...(url === null ? [] : [url.username, url.password])];
  return parts.flatMap((part) => [part, unescaped(part)]);
}

/** The key as it is sent: a request drops the blanks around it. Empty where there is none. */
const sentKey = ({ apiKey = "" }: LLMConfig): string => apiKey.trim();

/** The address without blanks around it and slashes at its end, which not every provider sends. */
const sentAddress = ({ apiUrl = "" }: LLMConfig): string => withoutSlashesAtEnd(apiUrl.trim());

const withoutSlashesAtEnd = (address: string): string => address.replace(/(?<!\/)\/+$/, "");

/** The query of an address as a request writes it, with its question mark. Empty where there is none. */
const sentQuery = (address: string): string => httpAddress(address)?.search ?? "";

/** The forms of the key, and of a user name, a password and a query in the address, that no text may hold. */
function modelTextScrub(config: LLMConfig): ProviderTextScrub {
  const address = sentAddress(config);
  const query = sentQuery(address);
  // A server can name the query without its question mark. Without a "=" that may be any word.
  const queries = query.includes("=") ? [query.slice(1)] : [query];
  const secrets = [...addressCredentials(address), ...queries, ...queries.map(unescaped)];
  return secretsTextScrub([sentKey(config), ...secrets.filter((secret) => secret.trim() !== "")]);
}

function holdsModelSecret(text: string, config: LLMConfig): boolean {
  const scrub = modelTextScrub(config);
  const holds = (read: string): boolean => scrubProviderText(scrub, read) !== read;
  const read = percentRead(text);
  return holds(text) || (read !== text && holds(read));
}

/** A text with the address as a log line shows it, and without its user name, password and query where they stand alone. */
function withShownAddress(text: string, config: LLMConfig): string {
  const address = sentAddress(config);
  if (address === "") return text;
  const url = httpAddress(address);
  const query = sentQuery(address);
  // An SDK can put another version, or another path, behind the host, so that the text holds the address in part.
  const base = url === null ? address : address.replace(API_VERSION_SUFFIX, "");
  const named = text.replaceAll(base, () => withoutSlashesAtEnd(shownAddress(base, config.apiKey)));
  const userInfo = url === null ? undefined : USER_INFO.exec(address)?.[1];
  const anonymous = userInfo === undefined ? named : named.replaceAll(`//${userInfo}@`, "//");
  return query === "" ? anonymous : anonymous.replaceAll(query, "");
}

/**
 * A text with `***` for each word that shows a part of a key: one with stars or bullets, whoever's key it is, one with
 * dots beside the start or the end of this key, and one with `PART_OF_KEY` characters of this key in a row.
 *
 * It takes one pass over the text for each rule and no expression made from the key, because a server chooses the text.
 */
function withoutPartsOfKey(text: string, key: string): string {
  const inWord = (at: number): boolean => INSIDE_A_WORD.test(text.charAt(at));
  // The longest first. A longer part of the key is found without a mask beside it.
  const lengths = [7, 6, 5, 4, 3, 2, 1].filter((length) => length <= key.length);
  const starts = lengths.map((length) => key.slice(0, length));
  const ends = lengths.map((length) => key.slice(-length));
  const ofKey = new Uint8Array(text.length);
  for (const mask of text.matchAll(MASK)) {
    const [from, to] = [mask.index, mask.index + mask[0].length];
    const [follows, precedes] = [inWord(to), inWord(from - 1)];
    const start = starts.find(
      (part) =>
        part.length <= from &&
        text.startsWith(part, from - part.length) &&
        (part.length >= PART_BESIDE_DOTS || (follows && !inWord(from - part.length - 1))),
    );
    const end = ends.find(
      (part) =>
        text.startsWith(part, to) && (part.length >= PART_BESIDE_DOTS || (precedes && !inWord(to + part.length))),
    );
    const dots = /[.\u2026]/.test(mask[0]);
    if (!dots || start !== undefined || end !== undefined) {
      ofKey.fill(1, from - (start?.length ?? 0), to + (end?.length ?? 0));
    }
  }
  const parts = partsOfKey(key);
  for (let at = 0; parts.size > 0 && at + PART_OF_KEY <= text.length; at += 1) {
    if (parts.has(text.slice(at, at + PART_OF_KEY))) ofKey.fill(1, at, at + PART_OF_KEY);
  }
  return text.replace(WORD, (word, at: number) => (ofKey.subarray(at, at + word.length).includes(1) ? "***" : word));
}

/**
 * A text of the model's server, or of a failed connection to it, as it may be shown: with the address as a log line
 * shows it, and with `***` for a word that shows a part of a key. A text that still holds the key or a secret part of
 * the address is `MODEL_KEY_WITHHELD`. docs/API_DOCS.md says which forms of a key are not known.
 */
export function withoutModelSecrets(text: string, config: LLMConfig): string {
  const shown = withShownAddress(text, config);
  return holdsModelSecret(shown, config) ? MODEL_KEY_WITHHELD : withoutPartsOfKey(shown, sentKey(config));
}

/** A text of `withoutModelSecrets` with the status the server answered in front, where the text itself is withheld. */
export const withStatusOfWithheld = (shown: string, status: number | undefined): string =>
  shown === MODEL_KEY_WITHHELD && status !== undefined ? `HTTP ${status}: ${shown}` : shown;

/** The errors whose sentence is Studio's own, whatever the server said. */
const OWN_SENTENCES = [LLMAuthError, LLMConfigError, LLMOwnStreamError, LLMRateLimitError, LLMSafetyError];

/**
 * A failure of a chat provider as it may be thrown: the same value where neither its message nor anything a log would
 * print of it holds a secret of the call, otherwise a stream error with the text that may be shown and nothing else.
 */
export function failureWithoutModelSecrets(error: unknown, config: LLMConfig): unknown {
  if (OWN_SENTENCES.some((own) => error instanceof own)) return error;
  const said = error instanceof Error ? error.message : String(error);
  // What is printed of an error holds its message, unless that was set later, so a clean one is mostly read once.
  const printed = inspect(error);
  const clean = (text: string): boolean => withoutModelSecrets(text, config) === text;
  if (clean(printed) && (printed.includes(said) || clean(said))) return error;
  const status = error instanceof LLMError ? error.stated?.status : undefined;
  const message = withStatusOfWithheld(withoutModelSecrets(said, config), status);
  // A caller reads a request that was too large from the server's sentence, which is gone here.
  const Failure = isContextLengthError(error) ? LLMContextLengthError : LLMStreamError;
  const failure = new Failure(message, config.provider);
  if (status !== undefined) failure.stated = { status };
  return failure;
}
