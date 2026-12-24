/** What a person is told while a feature cannot go on because the value of a setting is not known. */
import type { SettingName } from "./definitions";
import type { UnknownReason } from "./values";

/** Why the page takes no address of the model, and where it goes. */
export const ADDRESS_BEHIND_GUARD =
  "DB_HTTP_BLOCK_PRIVATE_HOSTS is on, so the address of the model has to be in the environment of the server, as LLM_API_URL.";

const NOT_IN_FORCE = (names: string) => `The stored settings are not in force, so Studio does not know ${names}.`;

const SENTENCES: Readonly<Record<UnknownReason, (names: string, several: boolean) => string>> = {
  unread: (names) => `Studio could not read its stored settings, so it does not know ${names}. Try again in a moment.`,
  refused: (names) => `${NOT_IN_FORCE(names)} An administrator decides about them on Admin, Settings.`,
  invalid: (names, several) =>
    several
      ? `The stored values of ${names} cannot be used. An administrator can change them on Admin, Settings.`
      : `The stored value of ${names} cannot be used. An administrator can change it on Admin, Settings.`,
  "key-elsewhere": () =>
    "The saved key was typed for another provider or address, so Studio does not send it. An administrator can type it again or remove it on Admin, Settings.",
  "key-gone": () =>
    "The saved key is not the one that was saved with these settings, so Studio does not send it. An administrator can type it again or remove it on Admin, Settings.",
  "address-held": () =>
    `${ADDRESS_BEHIND_GUARD} With gemini or openai, an administrator can clear the stored address on Admin, Settings instead.`,
};

/** The sentence for one setting, or for several that are not known for the same reason. */
export function unknownSettingSentence(name: SettingName | readonly SettingName[], reason: UnknownReason): string {
  const names = [name].flat();
  const listed = names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names.join();
  return SENTENCES[reason](listed, names.length > 1);
}

/** The same for Admin, Settings itself, where it is shorter there: the decision stands on that page. */
export function unknownOnThePage(name: SettingName, reason: UnknownReason): string | undefined {
  return reason === "refused" ? NOT_IN_FORCE(name) : undefined;
}
