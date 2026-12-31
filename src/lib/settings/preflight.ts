/**
 * Boot-time check of `LIBREDB_STORED_SETTINGS` (./switch.ts), apart from its reader so that `process.exit` and the banner
 * never reach a module a route imports. The variable never holds a secret, so the banner quotes the value it got, through
 * `JSON.stringify`, so a control character cannot write a line.
 */
import { storedSettingsSwitch } from "./switch";

/**
 * Returns true when the variable is unset, empty or one of the accepted spellings; otherwise prints a banner, exits with
 * status 1 and returns false.
 */
export function verifyStoredSettingsSwitchAtBoot(): boolean {
  const setting = storedSettingsSwitch();
  if (!("invalid" in setting)) return true;
  console.error(
    [
      "",
      "============================================================",
      " LibreDB Studio cannot start: LIBREDB_STORED_SETTINGS is invalid",
      ` Got ${JSON.stringify(setting.invalid)}; it must be true, the default when unset, or false.`,
      " Studio cannot tell whether to use the settings saved in its store, so boot stops here.",
      "============================================================",
      "",
    ].join("\n"),
  );
  process.exit(1);
  return false;
}
