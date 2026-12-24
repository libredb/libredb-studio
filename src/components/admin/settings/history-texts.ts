/** What the page says about the versions of the stored settings, and about going back to one. */
import type { HistoryLine, SettingRow, SettingsRecord } from "@/lib/settings/answer";
import type { SettingTexts } from "./SettingsDrafts";

/** The id of the card's heading, which the page links to and which gets the keyboard where a button went away. */
export const HISTORY_HEADING = "settings-history";
/** The id of the button that opens the preview of `version`: that of its line, or that of the panel. */
export const goBackId = (from: "history" | "panel", version: number) => `settings-go-back-${from}-${version}`;

/** How many versions the server lists at most. */
const LISTED = 20;

export const HISTORY_UNREAD = "The history could not be read this time, so it is not shown here.";
export const HISTORY_UNOFFERED = "The history could not be read this time, so no earlier version is offered here.";

const DONE: SettingTexts = {
  copy: "Copied from the environment by",
  "start-over": "Put in force after a change outside Studio by",
  discard: "Discarded by",
};

/** What was done, up to the name of the person; an action this Studio does not know reads as a save. */
export function doneText({ action, wentBackTo }: HistoryLine): string {
  if (action === "revert")
    return `Went back to ${wentBackTo === null ? "an earlier version" : `version ${wentBackTo}`} by`;
  return action !== null && Object.hasOwn(DONE, action) ? DONE[action] : "Saved by";
}

/** Which versions the list holds, or null where it holds every one. */
export function listedText(history: readonly HistoryLine[]): string | null {
  return history.length < LISTED ? null : `These are the newest ${LISTED} versions.`;
}

/**
 * Whether this Studio uses the values of `line`. A record that is refused can stand under the number of the one held
 * here, and is another one then.
 */
export function isLineInForce({ version, state }: HistoryLine, record: SettingsRecord): boolean {
  const isReplaced = record.state === "refused" && record.version === version;
  return state === "genuine" && version === record.heldVersion && !isReplaced;
}

/** The newest version that can be gone back to, or null. */
export function newestGenuine(history: readonly HistoryLine[]): HistoryLine | null {
  return history.find(({ state }) => state === "genuine") ?? null;
}

/** Why there is no version to go back to. */
export function noneGenuineText(history: readonly HistoryLine[]): string {
  const which = history.length < LISTED ? "None of the versions in the store" : `None of the newest ${LISTED} versions`;
  return `${which} is as this Studio saved it, so there is none to go back to.`;
}

/** The labels of the settings by their names. */
export function labelsOf(settings: readonly SettingRow[]): SettingTexts {
  return Object.fromEntries(settings.map(({ name, label }) => [name, label]));
}
