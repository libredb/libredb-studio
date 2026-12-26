/**
 * LIBREDB_STORED_SETTINGS: whether the settings an administrator saved in the server store are used. On when unset. Off,
 * Studio takes its settings from the environment alone, and what is stored stays there for the day it is on again.
 *
 * Read on every call. A value outside the spellings of `switchValue` is told apart, and the boot refuses it
 * (./preflight.ts).
 */
import { switchValue } from "@/lib/config/switch-value";

export function storedSettingsSwitch(): { readonly on: boolean } | { readonly invalid: string } {
  const raw = process.env.LIBREDB_STORED_SETTINGS;
  const value = switchValue(raw);
  return value === "unrecognized" ? { invalid: raw as string } : { on: value !== "off" };
}
