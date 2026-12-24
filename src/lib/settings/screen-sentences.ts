/**
 * What Admin, Settings says: why it is read-only, and what is the matter with the stored settings. A module without a
 * run-time import, so the server's check (./screen-guard.ts) and the page both take the sentences from it, and the
 * browser bundle holds none of what the check reads.
 */
import type { RefusedReason } from "./stored";

export type SettingsReadOnlyReason = "settings-governance" | "settings-local-storage" | "settings-switched-off";

export const SETTINGS_READ_ONLY_SENTENCES: Readonly<Record<SettingsReadOnlyReason, string>> = Object.freeze({
  "settings-governance": "Settings are read-only here while governance is on: GOVERNANCE_SOURCE is set.",
  "settings-local-storage":
    "Settings are read-only here because Studio keeps no data on the server. To edit settings on this page, set STORAGE_PROVIDER to sqlite, or to postgres with STORAGE_POSTGRES_URL, keep the data directory on a persistent volume, and restart Studio.",
  "settings-switched-off": "Settings are read-only here because LIBREDB_STORED_SETTINGS is false.",
});

export const STORE_UNREAD =
  "The settings store has not answered since Studio started, so Studio does not know what is saved in it.";

export const STORE_FAILING = "The settings store did not answer the last check. These are the last values Studio read.";

/** Why a record is not in force: `held` is the version this Studio holds, 0 for none, and `newest` the store's. */
export function refusedSentence(reason: RefusedReason, held: number, newest: number): string {
  switch (reason) {
    case "changed":
      return "The stored settings were changed outside Studio, or Studio's encryption key changed since they were saved.";
    case "deleted":
      return `Versions of the stored settings were deleted outside Studio: this Studio holds version ${held}, ${
        newest === 0 ? "and the store holds none" : `the newest in the store is ${newest}`
      }.`;
    case "older":
      return "The stored settings were replaced outside Studio by an older version than the one this Studio holds.";
    case "newer":
      return "The stored settings were saved by a newer Studio that this version cannot read. They are not in force.";
  }
}
