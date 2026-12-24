/** What a person is told while a feature cannot go on because the value of a setting is not known. */
import type { EditableSettingName } from "./definitions";
import type { UnknownReason } from "./values";

const SENTENCES: Readonly<Record<UnknownReason, (name: EditableSettingName) => string>> = {
  unread: (name) => `Studio could not read its stored settings, so it does not know ${name}. Try again in a moment.`,
  refused: (name) =>
    `The stored settings are not in force, so Studio does not know ${name}. An administrator decides about them on Admin, Settings.`,
  invalid: (name) => `The stored value of ${name} cannot be used. An administrator can change it on Admin, Settings.`,
};

export function unknownSettingSentence(name: EditableSettingName, reason: UnknownReason): string {
  return SENTENCES[reason](name);
}
