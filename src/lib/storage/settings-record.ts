import { settingsRecordHolds, signSettingsRecord } from "./encryption";

/**
 * The one module between the settings and the storage key: src/lib/settings/ signs and checks its records here and never
 * imports the key code itself.
 *
 * A record is signed as the exact text that is stored, so a document that is parsed and written again no longer holds.
 */

export function signDocument(document: string): string {
  return signSettingsRecord(document);
}

/** Whether a Studio with this server's storage key signed exactly this text. */
export function documentIsGenuine(document: string, signature: string): boolean {
  return settingsRecordHolds(document, signature);
}
