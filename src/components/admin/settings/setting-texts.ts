/** The texts of the fields of Admin, Settings: what is saved for a setting, and what is typed over it. */
import type { SettingRow, SettingsAnswer } from "@/lib/settings/answer";

/** Texts of settings, by the name of the setting. */
export type SettingTexts = Readonly<Record<string, string>>;

/** Whether `answer` says which values are in force: a store that was not read, and a refused record, leave that open. */
export function saysWhatIsInForce({ record }: SettingsAnswer): boolean {
  return record.state !== "unread" && record.state !== "refused";
}

/** The text of a setting's field before anybody types: what Studio holds for it, empty where that is nothing. */
export function savedText(setting: SettingRow | undefined): string {
  return setting?.stored?.held ?? "";
}

/** The same to compare with: null for a stored text the page does not show, which an empty field is not. */
export function comparedText(setting: SettingRow | undefined): string | null {
  const isHidden = setting !== undefined && !setting.secret && setting.stored !== null && setting.stored.held === null;
  return isHidden ? null : savedText(setting);
}

/** `typed` with one text more: null takes it back, and so does the text the field had, unless a request runs. */
export function withText(
  typed: SettingTexts,
  { name, text, saved, isRunning }: { name: string; text: string | null; saved: string | null; isRunning: boolean },
): SettingTexts {
  const { [name]: _before, ...others } = typed;
  return text === null || (text === saved && !isRunning) ? others : { ...others, [name]: text };
}
