import { HIGHEST_SETTINGS_VERSION, type SettingsVersionRow, type StoredSettings } from "./types";

/**
 * The rows of the two settings tables as both drivers return them, and the version a save writes. Nothing here judges a
 * row: the document is signed, so whoever reads it checks it (./settings-record.ts).
 */

/** The newest version beside one sealed row, or beside nulls when there is none. */
export interface NewestSettingsRow extends SettingsVersionRow {
  name: string | null;
  sealed: string | null;
}

export function versionFromRow(row: SettingsVersionRow): SettingsVersionRow {
  return { version: Number(row.version), document: row.document, signature: row.signature };
}

/** The rows of the one statement that reads the newest version with every sealed row; null when it returned none. */
export function newestFromRows(rows: readonly NewestSettingsRow[]): StoredSettings | null {
  if (rows.length === 0) return null;
  const sealed = rows.flatMap((row) => (row.name === null || row.sealed === null ? [] : [[row.name, row.sealed]]));
  return { ...versionFromRow(rows[0]), sealed: Object.fromEntries(sealed) };
}

/** The version a save on `base` writes. Throws a RangeError when there is none, before the store is asked anything. */
export function versionAfter(base: number): number {
  if (base >= HIGHEST_SETTINGS_VERSION) {
    throw new RangeError(`No settings version follows ${base}: the highest one is ${HIGHEST_SETTINGS_VERSION}`);
  }
  return base + 1;
}
