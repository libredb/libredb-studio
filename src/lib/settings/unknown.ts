/** What a person is told while a feature cannot go on because the value of a setting is not known. */
import type { StoredSettingName } from "./definitions";
import type { UnknownReason } from "./values";

const SENTENCES: Readonly<Record<UnknownReason, (name: StoredSettingName) => string>> = {
  unread: (name) => `Studio could not read its stored settings, so it does not know ${name}. Try again in a moment.`,
  refused: (name) =>
    `The stored settings are not in force, so Studio does not know ${name}. An administrator decides about them on Admin, Settings.`,
  invalid: (name) => `The stored value of ${name} cannot be used. An administrator can change it on Admin, Settings.`,
  "key-elsewhere": () =>
    "The saved key was typed for another provider or address, so Studio does not send it. An administrator can type it again or remove it on Admin, Settings.",
  "key-gone": () =>
    "The saved key is not the one that was saved with these settings, so Studio does not send it. An administrator can type it again or remove it on Admin, Settings.",
  "address-held": () =>
    "DB_HTTP_BLOCK_PRIVATE_HOSTS is on, so the address of the model has to be in the environment of the server, as LLM_API_URL.",
};

export function unknownSettingSentence(name: StoredSettingName, reason: UnknownReason): string {
  return SENTENCES[reason](name);
}
