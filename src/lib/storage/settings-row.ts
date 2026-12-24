import { HIGHEST_SETTINGS_VERSION, type SettingsVersionRow, type StoredSettings } from "./types";

/**
 * The rows of the two settings tables as both drivers return them, and the numbers a read and a save take. Nothing here
 * judges a row: the document is signed, so whoever reads it checks it (./settings-record.ts).
 */

/**
 * The one row that shows both tables: the newest version, or nulls when there is none, beside every sealed value as the
 * text of one JSON object. A row for each sealed value would repeat the document in every one of them.
 */
export type StoredSettingsRow = (SettingsVersionRow | { readonly version: null }) & { readonly sealed: string };

export function versionFromRow(row: SettingsVersionRow): SettingsVersionRow {
  return { version: Number(row.version), document: row.document, signature: row.signature };
}

export function settingsFromRow(row: StoredSettingsRow): StoredSettings {
  return {
    newest: row.version === null ? null : versionFromRow(row),
    sealed: JSON.parse(row.sealed) as Record<string, string>,
  };
}

/** `value`, the limit or the version a read was given. Throws a RangeError when it is out of range or no whole number. */
export function versionNumber(what: "limit" | "version", value: number): number {
  if (!Number.isInteger(value) || value < 1 || value > HIGHEST_SETTINGS_VERSION) {
    throw new RangeError(`The ${what} of a settings read is a whole number from 1 to ${HIGHEST_SETTINGS_VERSION}`);
  }
  return value;
}

/** The version a save on `base` writes. Throws a RangeError when there is none, before the store is asked anything. */
export function versionAfter(base: number): number {
  if (base >= HIGHEST_SETTINGS_VERSION) {
    throw new RangeError(`No settings version follows ${base}: the highest one is ${HIGHEST_SETTINGS_VERSION}`);
  }
  return base + 1;
}
