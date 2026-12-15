/**
 * Why the provider install screen is read-only, and the sentence each reason is answered with (docs/PROVIDER_HOST.md,
 * "Installing from the admin screen"). A module of data alone, imported by the server's mode check (./screen-guard.ts)
 * and by the admin screen's components, so the browser bundle holds the sentences without the server modules the check
 * reads.
 */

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
