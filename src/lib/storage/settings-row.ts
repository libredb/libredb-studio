import { HIGHEST_SETTINGS_VERSION, type SettingsVersionRow, type StoredSettings } from "./types";

/**
 * The rows of the two settings tables as both drivers return them, and the numbers a read and a save take. Nothing here
 * judges a row: the document is signed, so whoever reads it checks it (./settings-record.ts).
 */

/**
 * The most bytes of a document, of a signature, and of all sealed values together that leave the store, far above what
 * Studio writes. Whoever checks a record has to read it whole first, so the store hands over no text of any other size.
 */
export const SETTINGS_TEXT_MAX_BYTES = 1024 * 1024;

/**
 * `text`, by default the column itself, or an empty text where `column` is longer than that: no key signed an empty
 * document, so its record is refused like any other that was changed. SQL that both engines read.
 */
export function boundedColumn(column: "document" | "signature", text: string = column): string {
  return `CASE WHEN octet_length(${column}) <= ${SETTINGS_TEXT_MAX_BYTES} THEN ${text} ELSE '' END AS ${column}`;
}

/** Whether a text that was read already is within that bound, for a store without SQL. */
export function isBoundedText(text: string): boolean {
  return Buffer.byteLength(text) <= SETTINGS_TEXT_MAX_BYTES;
}

/**
 * The sealed values of `table` as the text `object` makes of its rows, or `{}` where that is too long. The raw lengths
 * are added up first, so an object that would be far too long is never built.
 */
export function boundedSealed(object: string, table: string): string {
  return `(SELECT CASE WHEN octet_length(sealed) <= ${SETTINGS_TEXT_MAX_BYTES} THEN sealed ELSE '{}' END FROM (
         SELECT ${object} AS sealed FROM ${table}
         WHERE (SELECT SUM(octet_length(name)) + SUM(octet_length(sealed)) FROM ${table}) <= ${SETTINGS_TEXT_MAX_BYTES}
       ) one_object)`;
}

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
