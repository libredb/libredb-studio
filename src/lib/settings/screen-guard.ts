/**
 * Whether this server keeps settings of its own. The boot asks before it starts the service that holds them
 * (./stored.ts), and Admin, Settings before it offers to save one, so a page that can save always has a service behind it.
 * The reason names the first thing in the way: governance, then a server without a store, then the switch.
 */
import { governanceEnabled } from "@/lib/governance/config";
import { getStorageProviderType } from "@/lib/storage/provider-type";
import type { SettingsReadOnlyReason } from "./screen-sentences";
import { storedSettingsSwitch } from "./switch";

/** Null where settings are stored; otherwise why they are read-only. */
export function settingsReadOnly(): SettingsReadOnlyReason | null {
  if (governanceEnabled()) return "settings-governance";
  if (getStorageProviderType() === "local") return "settings-local-storage";
  const setting = storedSettingsSwitch();
  return "on" in setting && setting.on ? null : "settings-switched-off";
}
