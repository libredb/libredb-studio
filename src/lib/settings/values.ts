/**
 * Where the value of a setting comes from, in this order:
 *
 * 1. its environment variable, where it is set and not blank, unchanged;
 * 2. the default, where another variable of the environment locks the setting (`lockedBy`);
 * 3. the stored settings, where a service that holds them is installed;
 * 4. for the MCP address, the one the npx launcher gave this start (`launcherMcpUrl`);
 * 5. the default, which its reader keeps.
 *
 * A stored value the service cannot tell is `unknown` and never the default: the reader decides what that means for its
 * feature. The npm library, the VS Code extension and a server without stored settings install no service, so there the
 * environment and the defaults are all there is.
 *
 * It imports nothing at run time, because src/proxy.ts may reach it and must never load the store.
 */
import type { EditableSettingName } from "./definitions";

/** Why a stored value is not known. */
export type UnknownReason =
  /** The store was not read yet. */
  | "unread"
  /** The record is not in force. */
  | "refused"
  /** This version cannot use the value. */
  | "invalid"
  /** The key was typed for another provider or address. */
  | "key-elsewhere"
  /** The key is missing, or is not the one saved with the record. */
  | "key-gone"
  /** DB_HTTP_BLOCK_PRIVATE_HOSTS is on, so a stored address is not used. */
  | "address-held";

export type SettingReading =
  | { readonly from: "environment" | "store" | "launcher"; readonly text: string }
  | { readonly from: "default" }
  | { readonly from: "unknown"; readonly reason: UnknownReason };

export type SettingSource = (name: EditableSettingName) => SettingReading;

/** What a reader needs of the service that holds the stored settings. */
export interface StoredSettingsReader {
  /** Answers from memory. */
  read: SettingSource;
  /** The variable that is asked before a value saved on Admin, Settings, or null. */
  variableBefore(name: EditableSettingName): string | null;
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

/**
 * What keeps an administrator from setting `name` on Admin, Settings: a variable, or nothing (null). Undefined where
 * this server has no page that saves settings.
 */
export function lockOnThePage(name: EditableSettingName): string | null | undefined {
  return installed()?.variableBefore(name);
}

/** The variable's text, unchanged, or undefined where it is not set or blank. */
export function environmentText(name: string): string | undefined {
  const text = process.env[name];
  return text === undefined || text.trim() === "" ? undefined : text;
}

/**
 * Every variable set in the environment that keeps a stored value of `name` out of force, its own first. Where the
 * model's key is in the environment, the provider and the address it is sent to come from there too, or are the defaults.
 */
export function lockingVariables(name: EditableSettingName): readonly EditableSettingName[] {
  const asked: EditableSettingName[] = [name];
  if (name === "LLM_PROVIDER" || name === "LLM_API_URL") asked.push("LLM_API_KEY");
  return asked.filter((variable) => environmentText(variable) !== undefined);
}

/** The first of them, or null. */
export function lockedBy(name: EditableSettingName): string | null {
  return lockingVariables(name)[0] ?? null;
}

/**
 * The variable the npx launcher states the MCP address of its start in; Studio's own, not an operator setting. The
 * launcher holds a copy of the name (bin/lib/launcher-utils.mjs), which tests/unit/launcher-utils.test.ts holds equal.
 */
export const MCP_DEFAULT_URL_ENV = "LIBREDB_MCP_DEFAULT_URL";

/** The address the launcher gave, or null when it gave none or a blank one. */
export function launcherMcpUrl(): string | null {
  return process.env[MCP_DEFAULT_URL_ENV]?.trim() || null;
}

/** The order of precedence, with `stored` in the place of the stored settings. */
export function settingSource(stored: SettingSource | undefined): SettingSource {
  return (name) => {
    const text = environmentText(name);
    if (text !== undefined) return { from: "environment", text };
    const reading: SettingReading =
      stored === undefined || lockedBy(name) !== null ? { from: "default" } : stored(name);
    const given = reading.from === "default" && name === "LIBREDB_MCP_URL" ? launcherMcpUrl() : null;
    return given === null ? reading : { from: "launcher", text: given };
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
