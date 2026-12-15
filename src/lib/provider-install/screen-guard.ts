/**
 * Whether the provider install screen may write the deployment's provider set (docs/PROVIDER_HOST.md, "Installing from
 * the admin screen"). In store mode, which the boot install records (./install-outcome.ts), it may: the preflight
 * refused store mode under governance, without a server store and beside `LIBREDB_PROVIDERS_DIR`, so a running store
 * mode has none of them. In off mode the screen is read-only, and the reason names the first thing keeping it so, in
 * the order an operator would meet it: governance, then a deployment with no server store, then the switch itself.
 */
import { governanceEnabled } from "@/lib/governance/config";
import { getStorageProviderType } from "@/lib/storage/provider-type";
import { providerInstallConfig } from "./install-outcome";

/** Why the screen cannot write the set here. */
export type InstallUnavailableReason = "install-governance" | "install-local-storage" | "install-switch-off";

/** The sentence each reason is answered with. */
export const INSTALL_UNAVAILABLE_SENTENCES: Readonly<Record<InstallUnavailableReason, string>> = Object.freeze({
  "install-governance":
    "Under governance the provider set comes from values, never from the admin screen, so the screen is read-only.",
  "install-local-storage":
    "STORAGE_PROVIDER keeps no server store, and the provider set is kept in the server store, so the screen is read-only.",
  "install-switch-off":
    "The provider install switch is off: set LIBREDB_PROVIDER_INSTALL=store, with its install directory, to install from the admin screen.",
});

/** Null in store mode; otherwise the reason the screen is read-only. */
export function installUnavailable(): InstallUnavailableReason | null {
  if (providerInstallConfig() !== null) return null;
  if (governanceEnabled()) return "install-governance";
  if (getStorageProviderType() === "local") return "install-local-storage";
  return "install-switch-off";
}
