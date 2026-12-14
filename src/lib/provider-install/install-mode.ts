/**
 * The provider install switch (docs/PROVIDER_HOST.md, "Installing from the admin screen"), the only reader of its
 * variables:
 *
 * - `LIBREDB_PROVIDER_INSTALL`: `store` keeps the deployment's provider set in the server store, where the admin screen
 *   writes it and each boot installs it; unset, empty, blank, `off`, `false` and `0` are off, where the set, if any,
 *   comes from values (the chart's `providers.install`, a derived image or a mounted directory). Trimmed, any letter
 *   case. Any other value, `true` and `on` included, since neither says store or values, is invalid, and the boot
 *   preflight (./install-preflight.ts) refuses it by name.
 * - `LIBREDB_PROVIDER_INSTALL_DIR`: the directory the boot installs each set into, as `set-<digest>/`.
 * - `LIBREDB_PROVIDER_GRANTS_FILE`: the operator's grants file, passed to the installer as `--grants`.
 * - `LIBREDB_PROVIDER_INSTALLER`: the built installer module, set by Studio's launchers, never by an operator.
 *
 * The three are answered raw; the preflight checks them in store mode and hands the boot step what it checked.
 * The module reads nothing but the environment.
 */

/** Off, or store. */
export type ProviderInstallMode = "off" | "store";

/** The switch as read: a mode, or the raw value no spelling matches. */
export type ProviderInstallSetting = { readonly mode: ProviderInstallMode } | { readonly invalid: string };

const OFF = new Set(["", "off", "false", "0"]);

/** `LIBREDB_PROVIDER_INSTALL` as the module's docblock spells it. */
export function providerInstallSetting(): ProviderInstallSetting {
  const raw = process.env.LIBREDB_PROVIDER_INSTALL;
  const value = (raw ?? "").trim().toLowerCase();
  if (OFF.has(value)) return { mode: "off" };
  if (value === "store") return { mode: "store" };
  return { invalid: raw as string };
}

/** The raw values of the variables store mode reads, each undefined when unset. */
export interface ProviderInstallVariables {
  readonly directory: string | undefined;
  readonly grantsFile: string | undefined;
  readonly installer: string | undefined;
}

/** The variables store mode reads, as set. */
export function providerInstallVariables(): ProviderInstallVariables {
  return {
    directory: process.env.LIBREDB_PROVIDER_INSTALL_DIR,
    grantsFile: process.env.LIBREDB_PROVIDER_GRANTS_FILE,
    installer: process.env.LIBREDB_PROVIDER_INSTALLER,
  };
}
