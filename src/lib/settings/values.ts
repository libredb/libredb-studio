/**
 * Where the value of a setting comes from, in this order:
 *
 * 1. its environment variable, where it is set and not blank, unchanged;
 * 2. the stored settings, where a service that holds them is installed;
 * 3. the default, which its reader keeps.
 *
 * A stored value the service cannot tell is `unknown` and never the default: the reader decides what that means for its
 * feature. The npm library, the VS Code extension and a server without stored settings install no service, so there the
 * environment and the defaults are all there is.
 *
 * It imports nothing at run time, because src/proxy.ts may reach it and must never load the store.
 */
import type { EditableSettingName } from "./definitions";

/** Why a stored value is not known: the store was not read yet, its record is not in force, or the value cannot be used. */
export type UnknownReason = "unread" | "refused" | "invalid";

export type SettingReading =
  | { readonly from: "environment" | "store"; readonly text: string }
  | { readonly from: "default" }
  | { readonly from: "unknown"; readonly reason: UnknownReason };

export type SettingSource = (name: EditableSettingName) => SettingReading;

/** What a reader needs of the service that holds the stored settings. */
export interface StoredSettingsReader {
  /** Answers from memory. */
  read: SettingSource;
  /**
   * Resolves once what `read` answers is recent enough to begin work on. It never rejects and waits only for a bounded
   * time, since it stands in front of every request.
   */
  upToDate(): Promise<void>;
}

/** Where the service stands on `globalThis`, since Next.js bundles the boot, which installs it, apart from the routes. */
export const STORED_SETTINGS_KEY: unique symbol = Symbol.for("libredb-studio.stored-settings");

function installed(): StoredSettingsReader | undefined {
  return (globalThis as { [STORED_SETTINGS_KEY]?: StoredSettingsReader })[STORED_SETTINGS_KEY];
}

/** The variable's text, unchanged, or undefined where it is not set or blank. */
export function environmentText(name: string): string | undefined {
  const text = process.env[name];
  return text === undefined || text.trim() === "" ? undefined : text;
}

/** The variable that keeps a stored value of `name` out of force, or null. */
export function lockedBy(name: EditableSettingName): string | null {
  return environmentText(name) === undefined ? null : name;
}

/** The order of precedence, with `stored` in the place of the stored settings. */
export function settingSource(stored: SettingSource | undefined): SettingSource {
  return (name) => {
    const text = environmentText(name);
    if (text !== undefined) return { from: "environment", text };
    return stored === undefined ? { from: "default" } : stored(name);
  };
}

/** The value in force of `name`. */
export const readSetting: SettingSource = (name) => settingSource(installed()?.read)(name);

/**
 * Has the stored settings checked where work begins, so that the readers of this request answer what is in force now.
 * tests/unit/settings-entry-points.test.ts holds the list of the places.
 */
export function settingsUpToDate(): Promise<void> {
  return installed()?.upToDate() ?? Promise.resolve();
}
