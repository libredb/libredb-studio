/**
 * Why Admin, Settings is read-only, and the sentence for each reason. A module of data alone, imported by the server's
 * check (./screen-guard.ts) and by the page, so the browser bundle holds the sentences without what the check reads.
 */

export type SettingsReadOnlyReason = "settings-governance" | "settings-local-storage" | "settings-switched-off";

export const SETTINGS_READ_ONLY_SENTENCES: Readonly<Record<SettingsReadOnlyReason, string>> = Object.freeze({
  "settings-governance": "Settings are read-only here while governance is on: GOVERNANCE_SOURCE is set.",
  "settings-local-storage":
    "Settings are read-only here because Studio keeps no data on the server. To edit settings on this page, set STORAGE_PROVIDER to sqlite, or to postgres with STORAGE_POSTGRES_URL, keep the data directory on a persistent volume, and restart Studio.",
  "settings-switched-off": "Settings are read-only here because LIBREDB_STORED_SETTINGS is false.",
});
