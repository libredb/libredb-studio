/**
 * Whether the provider install screen may write the deployment's provider set (docs/PROVIDER_HOST.md, "Installing from
 * the admin screen"). In store mode, which the boot install records (./install-outcome.ts), it may: the preflight
 * refused store mode under governance, without a server store and beside `LIBREDB_PROVIDERS_DIR`, so a running store
 * mode has none of them. In off mode the screen is read-only, and the reason names the first thing keeping it so, in
 * the order an operator would meet it: governance, then a deployment with no server store, then the switch itself. Each
 * reason's sentence is in ./screen-sentences.ts, which the browser imports too.
 */
import { governanceEnabled } from "@/lib/governance/config";
import { getStorageProviderType } from "@/lib/storage/provider-type";
import { providerInstallConfig } from "./install-outcome";
import type { InstallUnavailableReason } from "./screen-sentences";

/** Null in store mode; otherwise the reason the screen is read-only. */
export function installUnavailable(): InstallUnavailableReason | null {
  if (providerInstallConfig() !== null) return null;
  if (governanceEnabled()) return "install-governance";
  if (getStorageProviderType() === "local") return "install-local-storage";
  return "install-switch-off";
}
