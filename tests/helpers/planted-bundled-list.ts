/**
 * The files of a planted bundled list (scripts/bundled-set.mjs): `distribution/bundled/package.json`, whose
 * `dependencies` name each planted package at its exact version, the install's lockfile beside it, and
 * `distribution/bundled-providers.json`, whose `variants` name packages by their npm names.
 *
 * The lockfile is a placeholder: no planted root runs a real install, and a test of the bundled step hands the step an
 * install that copies a planted tree instead. Keys are written in the order given, so a planted list reads in it.
 */
import { BUNDLED_LIST, BUNDLED_LOCKFILE, BUNDLED_VARIANTS } from "../../scripts/bundled-set.mjs";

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
