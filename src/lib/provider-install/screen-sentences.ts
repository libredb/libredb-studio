/**
 * Why the provider install screen is read-only, and the sentence each reason is answered with (docs/PROVIDER_HOST.md,
 * "Installing from the admin screen"). A module of data alone, imported by the server's mode check (./screen-guard.ts)
 * and by the admin screen's components, so the browser bundle holds the sentences without the server modules the check
 * reads.
 */
import { SERVER_STORE_PROVIDERS } from "@/lib/storage/provider-type";

/** Why the screen cannot write the set here. */
export type InstallUnavailableReason = "install-governance" | "install-local-storage" | "install-switch-off";

/** The sentence each reason is answered with. */
export const INSTALL_UNAVAILABLE_SENTENCES: Readonly<Record<InstallUnavailableReason, string>> = Object.freeze({
  "install-governance":
    "Installing providers is off while governance is on: GOVERNANCE_SOURCE is set, so its values decide which providers Studio serves.",
  "install-local-storage": `Installing providers needs a server store. Set STORAGE_PROVIDER to ${SERVER_STORE_PROVIDERS.join(" or ")}, then LIBREDB_PROVIDER_INSTALL=store with LIBREDB_PROVIDER_INSTALL_DIR, and restart Studio.`,
  "install-switch-off":
    "Installing providers is off. Set LIBREDB_PROVIDER_INSTALL=store with LIBREDB_PROVIDER_INSTALL_DIR, and restart Studio.",
});

/**
 * The installer's rule refusing a package whose name the bundled providers directory holds
 * (./package-rules.ts): the admin screen shows such a catalog row as bundled, not as refused.
 */
export const BUNDLED_NAME_RULE = "install-bundled-name";
