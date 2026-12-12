/**
 * The files of a planted bundled list (scripts/bundled-set.mjs): `distribution/bundled/package.json`, whose
 * `dependencies` name each planted package at its exact version, the install's lockfile beside it, and
 * `distribution/bundled-providers.json`, whose `variants` name packages by their npm names; and the files of a planted
 * package in the bundled install, `distribution/bundled/node_modules/<name>/`, where the bundled set reads each listed
 * package.
 *
 * The lockfile is a placeholder: no planted root runs a real install, and a test of the bundled step hands the step an
 * install that copies a planted tree instead. Keys are written in the order given, so a planted list reads in it.
 */
import { BUNDLED_INSTALL_ROOT, BUNDLED_LIST, BUNDLED_LOCKFILE, BUNDLED_VARIANTS } from "../../scripts/bundled-set.mjs";

/** A planted list entry: a package name at version 1.0.0, or a name with its version. */
export type PlantedEntry = string | { readonly name: string; readonly version: string };

/** The version a planted entry given by name alone is listed at. */
export const PLANTED_VERSION = "1.0.0";

/** The list's `dependencies` value for `packages`, in their order. */
export function plantedDependencies(packages: readonly PlantedEntry[]): Record<string, string> {
  return Object.fromEntries(
    packages.map((entry) => (typeof entry === "string" ? [entry, PLANTED_VERSION] : [entry.name, entry.version])),
  );
}

/** The files of a bundled list naming `packages`, each variant of `variants` naming its `withoutNative` packages. */
export function plantedBundledList(
  packages: readonly PlantedEntry[],
  variants: Readonly<Record<string, readonly string[]>> = {},
): Record<string, string> {
  return {
    [BUNDLED_LIST]: `${JSON.stringify({ private: true, dependencies: plantedDependencies(packages) }, null, 2)}\n`,
    [BUNDLED_LOCKFILE]: "planted lockfile, never installed\n",
    [BUNDLED_VARIANTS]: `${JSON.stringify(
      {
        variants: Object.fromEntries(
          Object.entries(variants).map(([name, withoutNative]) => [name, { withoutNative }]),
        ),
      },
      null,
      2,
    )}\n`,
  };
}

/** The entry a planted installed package's manifest states as its `runtime.entry`, unless the manifest states one. */
export const PLANTED_ENTRY = "dist/index.mjs";

/** The directory of the installed package `name` in a planted bundled install, relative to the root. */
export function installedDirectory(name: string): string {
  return `${BUNDLED_INSTALL_ROOT}/node_modules/${name}`;
}

/**
 * The files of the package `name` at `version` as the bundled install holds it: its package.json stating `name`,
 * `version` and the fields of `packageJson`, and its manifest. A manifest given as an object is written with
 * `runtime.entry` {@link PLANTED_ENTRY} unless it states a `runtime` of its own; one given as text is written as is.
 */
export function plantedInstalledPackage(
  name: string,
  manifest: Readonly<Record<string, unknown>> | string,
  version: string = PLANTED_VERSION,
  packageJson: Readonly<Record<string, unknown>> = {},
): Record<string, string> {
  const directory = installedDirectory(name);
  const manifestText =
    typeof manifest === "string"
      ? manifest
      : `${JSON.stringify("runtime" in manifest ? manifest : { ...manifest, runtime: { entry: PLANTED_ENTRY } })}\n`;
  return {
    [`${directory}/package.json`]: `${JSON.stringify({ name, version, ...packageJson })}\n`,
    [`${directory}/libredb-provider.json`]: manifestText,
  };
}
