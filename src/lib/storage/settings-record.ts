import { createHash } from "node:crypto";
import { openSecret, sealSecret, settingsRecordHolds, signSettingsRecord } from "./encryption";
import { type SettingDestination, settingBinding } from "./envelope-binding";

/**
 * The one module between the settings and the storage key: src/lib/settings/ signs and checks its records here, seals and
 * opens its secrets here, and never imports the key code itself.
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

/**
 * Seals a secret setting so that it opens only under this name and for this destination. The record holds the digest.
 *
 * Name and value are both texts, so each is given by its name. It also keeps CodeQL right (js/insufficient-password-hash):
 * a call with the text "LLM_API_KEY" as an argument counts as one that answers a password, and what it answers is signed.
 */
export function sealSetting({
  name,
  value,
  destination,
}: {
  readonly name: string;
  readonly value: string;
  readonly destination: SettingDestination;
}): { readonly sealed: string; readonly digest: string } {
  const sealed = sealSecret(value, settingBinding(name, destination));
  return { sealed, digest: sealedDigest(sealed) };
}

/**
 * The value, or null when `sealed` does not open under this name and destination. A setting was never stored unsealed or
 * as version 1, so neither is read, whatever the store accepts for credentials.
 */
export function openSetting(name: string, sealed: string, destination: SettingDestination): string | null {
  const read = openSecret(sealed, settingBinding(name, destination));
  return read.kind === "v2" ? read.value : null;
}

/** What a record holds of a sealed secret: the unpadded base64url SHA-256 of the sealed text. */
export function sealedDigest(sealed: string): string {
  return createHash("sha256").update(sealed, "utf8").digest("base64url");
}
