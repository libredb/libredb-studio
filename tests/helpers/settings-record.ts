/**
 * One row of `settings_versions` as Studio writes it: signed with the key the test has set (STORAGE_ENCRYPTION_KEY, then
 * `resetStorageEncryptionKey()`). Version 1 was saved an hour before `now` and each later one a second after the last.
 */
import { signDocument } from "@/lib/storage/settings-record";
import type { SettingsDocument } from "@/lib/settings/document";
import type { SettingsVersionRow } from "@/lib/storage/types";

export function settingsRecord(
  version: number,
  fields: Partial<Omit<SettingsDocument, "v">> & { readonly v?: unknown } = {},
): SettingsVersionRow {
  const document = JSON.stringify({
    v: 1,
    version,
    at: fields.at ?? settingsRecordTime(version),
    by: "ada@example.com",
    action: "save",
    changed: [],
    values: {},
    secrets: {},
    ...fields,
  });
  return { version, document, signature: signDocument(document) };
}

const started = Date.now();

export function settingsRecordTime(version: number): string {
  return new Date(started - 3_600_000 + version * 1000).toISOString();
}

/** `row` with `from` changed to `to` in its document as SQL would, its signature left as it was. */
export function changedOutsideStudio(row: SettingsVersionRow, from: string, to: string): SettingsVersionRow {
  if (!row.document.includes(from)) throw new Error(`The document does not hold ${from}.`);
  return { ...row, document: row.document.replace(from, to) };
}
