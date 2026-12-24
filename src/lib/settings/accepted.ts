/**
 * What the page takes as a new value of a setting, and the sentence for what it does not take.
 *
 * It is stricter than the setting's reader, which stays as tolerant towards the environment as it is: a text saved here
 * is one every reader of this version reads the same way.
 */
import type { SettingControl } from "./answer";
import { controlOf, type EditableSettingName } from "./definitions";
import { SETTING_TEXT_MAX } from "./document";

export { SETTING_TEXT_MAX };

const CONTROL_CHARACTER = /[\p{Cc}\p{Zl}\p{Zp}]/u;

/** Whether `text` is a whole number in the range of `control`, or its 0. */
function isNumberFor(control: SettingControl, text: string): boolean {
  if (!/^\d+$/.test(text)) return false;
  const number = Number(text);
  if (number === 0 && control.zero !== null) return true;
  return number >= control.min && number <= (control.max ?? Number.MAX_SAFE_INTEGER);
}

/** `text` as it is stored, the space around it left out, or what is wrong with it. */
export function acceptedText(
  name: EditableSettingName,
  text: string,
): { readonly text: string } | { readonly problem: string } {
  const typed = text.trim();
  if (typed === "") return { problem: "Type a value, or use the default." };
  if (typed.length > SETTING_TEXT_MAX) {
    return { problem: `A value is at most ${SETTING_TEXT_MAX} characters long.` };
  }
  if (CONTROL_CHARACTER.test(typed)) {
    return { problem: "A value cannot hold a line break or another control character." };
  }
  const control = controlOf(name);
  if (isNumberFor(control, typed)) return { text: typed };
  return {
    problem: `Type a whole number of ${control.unit}${control.zero === null ? "" : `, or 0: ${control.zero}`}.`,
  };
}
