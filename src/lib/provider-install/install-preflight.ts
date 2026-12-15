/**
 * Boot-time check of the provider install switch (./install-mode.ts), the last of register()'s preflights.
 *
 * Off checks nothing and answers null. A value outside the switch's spellings refuses the boot by name. In store mode it
 * refuses, every line at once: a storage provider that keeps no server store, since the set is kept in the server
 * store; governance mode, where the set comes from values; `LIBREDB_PROVIDERS_DIR` set, the values form of an
 * operator directory (the chart's `providers.install` sets it), so the operator directory has one source; an install
 * directory that is unset, not absolute, missing, not a directory or not writable by this process (a probe directory
 * made and removed in it; `EACCES`, `EPERM` and `EROFS` are named, any other error is raised); a grants file or an
 * installer module that is not an absolute path to a file, or an installer with no admission module beside it
 * (./installer-files.ts); no bundled providers directory, which the installer checks a
 * set against; a `LIBREDB_DATA_PERSISTENCE` outside its spellings. Otherwise it hands back what it checked, which the boot install takes (./boot-install.ts).
 *
 * Each refusal prints the banner the other preflights print, exits with 1 and answers false. It lives apart from the
 * readers so that `process.exit` and the banner never reach a module a route imports. A value is quoted through
 * `JSON.stringify`, so a control character cannot write a line.
 */
import * as fs from "node:fs";
import path from "node:path";
import { governanceEnabled } from "@/lib/governance/config";
import { bundledProvidersDirectory, providersDirectory } from "@/lib/provider-host/providers-dir";
import { getStorageProviderType } from "@/lib/storage/provider-type";
import type { ProviderInstallConfig } from "./boot-install";
import { dataPersistenceSetting, providerInstallSetting, providerInstallVariables } from "./install-mode";
import { ADMISSION_MODULE, installerProblem } from "./installer-files";

/** The codes of a directory this process may not write. */
const UNWRITABLE = new Set(["EACCES", "EPERM", "EROFS"]);

/** Prints the banner of `headline` and `lines`, exits with 1, and answers false. */
function refuse(headline: string, lines: readonly string[]): false {
  console.error(
    [
      "",
      "============================================================",
      ` LibreDB Studio cannot start: ${headline}`,
      ...lines.map((line) => ` ${line}`),
      "============================================================",
      "",
    ].join("\n"),
  );
  process.exit(1);
  return false;
}

/** The refusal of the install directory `raw`, or null when it is an absolute directory this process may write. */
function directoryProblem(raw: string | undefined): string | null {
  if (raw === undefined || raw.trim() === "") {
    return "LIBREDB_PROVIDER_INSTALL_DIR is unset: name the directory each boot installs the provider set into, an absolute path this process may write.";
  }
  if (!path.isAbsolute(raw)) return `LIBREDB_PROVIDER_INSTALL_DIR is not an absolute path: got ${JSON.stringify(raw)}.`;
  if (fs.statSync(raw, { throwIfNoEntry: false })?.isDirectory() !== true) {
    return `LIBREDB_PROVIDER_INSTALL_DIR ${JSON.stringify(raw)} does not exist or is not a directory.`;
  }
  try {
    // turbopackIgnore: an operator's directory, not a project file; storageLocation (src/lib/data-dir.ts) says why.
    fs.rmdirSync(fs.mkdtempSync(path.join(/* turbopackIgnore: true */ raw, ".probe-")));
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? "";
    if (!UNWRITABLE.has(code)) throw error;
    return `LIBREDB_PROVIDER_INSTALL_DIR ${JSON.stringify(raw)} is not writable by this process (${code}).`;
  }
  return null;
}

/** Whether `raw` is an absolute path to a file. */
function isAbsoluteFile(raw: string): boolean {
  return path.isAbsolute(raw) && fs.statSync(raw, { throwIfNoEntry: false })?.isFile() === true;
}

/** The installer's problem as a line of the banner, or null. */
function installerSentence(installer: string): string | null {
  const problem = installerProblem(installer);
  if (problem === "not-a-file") {
    return `LIBREDB_PROVIDER_INSTALLER is not an absolute path to a file: got ${JSON.stringify(installer)}.`;
  }
  return problem === null
    ? null
    : `LIBREDB_PROVIDER_INSTALLER ${JSON.stringify(installer)} has no ${ADMISSION_MODULE} beside it, the module its child admission runs: install Studio's installer with both modules (in a checkout, node scripts/build-admit-module.mjs writes it).`;
}

/**
 * Reads the provider install switch; answers null when it is off, what it checked in store mode, and otherwise prints a
 * banner, exits with 1 and answers false. See the module's docblock.
 */
export function verifyProviderInstallEnvAtBoot(): ProviderInstallConfig | null | false {
  const setting = providerInstallSetting();
  if ("invalid" in setting) {
    return refuse("LIBREDB_PROVIDER_INSTALL is invalid", [
      `Got ${JSON.stringify(setting.invalid)}; it must be store, or off, false, 0 or unset.`,
    ]);
  }
  if (setting.mode === "off") return null;
  const { directory, grantsFile, installer } = providerInstallVariables();
  const bundledDirectory = bundledProvidersDirectory();
  const persistence = dataPersistenceSetting();
  const problems = [
    getStorageProviderType() === "local"
      ? "STORAGE_PROVIDER is local, which keeps no server store: the provider set is kept in the server store, so set STORAGE_PROVIDER to a server store (docs/STORAGE.md), or unset LIBREDB_PROVIDER_INSTALL."
      : null,
    governanceEnabled()
      ? "GOVERNANCE_SOURCE is set: under governance the provider set comes from values, never from the admin screen, so unset LIBREDB_PROVIDER_INSTALL."
      : null,
    providersDirectory() === null
      ? null
      : "LIBREDB_PROVIDERS_DIR is set: the operator providers directory comes from values (the chart's providers.install, a derived image or a mounted directory) or from the admin screen, never both, so unset one of them.",
    directoryProblem(directory),
    grantsFile === undefined || isAbsoluteFile(grantsFile)
      ? null
      : `LIBREDB_PROVIDER_GRANTS_FILE is not an absolute path to a file: got ${JSON.stringify(grantsFile)}.`,
    installer === undefined
      ? "LIBREDB_PROVIDER_INSTALLER is unset: this distribution ships no provider installer (Studio's image and npm package do), so unset LIBREDB_PROVIDER_INSTALL."
      : installerSentence(installer),
    bundledDirectory === null
      ? "LIBREDB_BUNDLED_PROVIDERS_DIR is unset: the installer checks each set against Studio's bundled providers directory, which Studio's launcher names."
      : null,
    "invalid" in persistence
      ? `LIBREDB_DATA_PERSISTENCE is invalid: got ${JSON.stringify(persistence.invalid)}; it must be persistent, ephemeral or unset, which the restart cost reads as undeclared.`
      : null,
  ].filter((problem): problem is string => problem !== null);
  if (problems.length > 0) return refuse("LIBREDB_PROVIDER_INSTALL=store cannot be used here", problems);
  return {
    directory: directory as string,
    grantsFile: grantsFile ?? null,
    installer: installer as string,
    bundledDirectory: bundledDirectory as string,
  };
}
