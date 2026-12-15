/**
 * The provider installer's package rules (#3538): what a verified tarball's own files may hold, and how a set package
 * stands against the catalog, the bundled packages and the directory it replaces. Each rule answers refusals named by
 * its rule id, the package version and one sentence; the installer collects every one before it writes anything.
 *
 * - `install-dependencies`: a package.json that is not a JSON object, or one that states `dependencies`,
 *   `optionalDependencies`, `peerDependencies`, `bundleDependencies` or `bundledDependencies`, empty or not: nothing
 *   installs a dependency of an installed package.
 * - `install-scripts`: a `scripts` value that is not an object, or one naming a lifecycle script npm runs by itself.
 * - `install-contract`: a manifest, `libredb-provider.json`, that is not a JSON object or whose `engines` are not a list
 *   of objects with a string `id`, or one stating a contract other than `INSTALL_CONTRACT`; or a catalog row stating
 *   another contract.
 * - `install-native`: a manifest declaring `runtime.native`, a file whose name ends in `.node` in any letter case, or a
 *   catalog row stating `native` (owner rule of 2026-12-05: a native addon only in a bundled package).
 * - `install-state-directory`: a manifest stating `runtime.stateDirectory`, or a catalog row stating one: a package
 *   served from outside the distribution is never given a state directory (src/lib/db/claim-grants.ts).
 * - `install-not-in-catalog`: no row in the pinned catalog for the version, a row of another integrity, or a row whose
 *   engines are not the manifest's.
 * - `install-withdrawn`: a row withdrawn in the pinned catalog or in the newest one.
 * - `install-bundled-name`, `install-bundled-engine`: a name or an engine id the bundled lock holds.
 * - `install-downgrade`: a version below the one the replaced directory's lock holds, unless the set says
 *   `"downgrade": true` for it.
 *
 * Pure: it reads no file, fetches nothing and runs nothing; the files are the tar reader's entries in memory.
 */
import { decodeJson } from "@/lib/provider-host/provider-artifact";
import { isRecord } from "@/lib/is-record";
import type { CatalogRow, ProviderCatalog } from "./catalog";
import { BUNDLED_NAME_RULE } from "./screen-sentences";
import type { ProviderSetPackage } from "./set";
import type { TarEntry } from "./tarball";

/**
 * The provider contract an installed package must state: the host's (`HOST_CONTRACT`,
 * src/lib/provider-host/admission-record.ts), stated again here since that module brings the provider SDK and its
 * schema validator into the installer's module; tests/unit/lib/provider-install/package-rules.test.ts holds the two
 * equal.
 */
export const INSTALL_CONTRACT = "0.1";

/** The npm package of the provider catalog. */
export const CATALOG_PACKAGE = "@libredb/provider-catalog";

/** One package version, as the set names it. */
export interface InstallPackage {
  readonly name: string;
  readonly version: string;
}

/** A refusal of the installer: its rule id, the package version it refused and one sentence saying why. */
export interface InstallRefusal extends InstallPackage {
  readonly rule: string;
  readonly reason: string;
}

/** What a package's own files state, read once its tarball was verified. */
export interface PackageFacts {
  readonly engines: readonly string[];
  readonly native: boolean;
  readonly stateDirectory: boolean;
}

/** A catalog read, named by the version of the catalog package it came from. */
export interface VersionedCatalog {
  readonly version: string;
  readonly catalog: ProviderCatalog;
}

/** A package a lock holds, by name and version. */
export interface LockedPackage {
  readonly name: string;
  readonly version: string;
}

/** A package of the bundled lock, with the engine ids it serves. */
export interface BundledPackageIds {
  readonly name: string;
  readonly engines: readonly string[];
}

const DEPENDENCY_KEYS = [
  "dependencies",
  "optionalDependencies",
  "peerDependencies",
  "bundleDependencies",
  "bundledDependencies",
] as const;

/** The scripts npm runs by itself around install, pack, publish, version and uninstall (docs.npmjs.com, "Scripts"). */
const LIFECYCLE_SCRIPTS: readonly string[] = [
  "preinstall",
  "install",
  "postinstall",
  "prepublish",
  "preprepare",
  "prepare",
  "postprepare",
  "prepack",
  "postpack",
  "prepublishOnly",
  "publish",
  "postpublish",
  "preversion",
  "version",
  "postversion",
  "preuninstall",
  "uninstall",
  "postuninstall",
  "dependencies",
];

/** `<rule-id>: <name>@<version>: <sentence>`, the line the installer prints for a refusal. */
export function formatRefusal(refusal: InstallRefusal): string {
  return `${refusal.rule}: ${refusal.name}@${refusal.version}: ${refusal.reason}`;
}

function refusal(rule: string, id: InstallPackage, reason: string): InstallRefusal {
  return { rule, name: id.name, version: id.version, reason };
}

/** The JSON object in the file at `file` of `entries`, or null when there is none or it is not one. */
function jsonObject(entries: readonly TarEntry[], file: string): Record<string, unknown> | null {
  const entry = entries.find((candidate) => candidate.kind === "file" && candidate.path === file);
  if (entry === undefined || entry.kind !== "file") return null;
  const decoded = decodeJson(entry.bytes);
  return decoded !== undefined && isRecord(decoded.value) ? decoded.value : null;
}

/** The refusals of the package.json in `entries`. */
function packageJsonRefusals(id: InstallPackage, entries: readonly TarEntry[]): InstallRefusal[] {
  const manifest = jsonObject(entries, "package.json");
  if (manifest === null) {
    return [refusal("install-dependencies", id, "it holds no package.json that reads as a JSON object")];
  }
  const refusals = DEPENDENCY_KEYS.filter((key) => Object.hasOwn(manifest, key)).map((key) =>
    refusal(
      "install-dependencies",
      id,
      `its package.json states ${key}, and an installed package may depend on nothing`,
    ),
  );
  if (Object.hasOwn(manifest, "scripts")) {
    const scripts = manifest.scripts;
    if (!isRecord(scripts)) {
      refusals.push(refusal("install-scripts", id, "its package.json states scripts that are not an object of names"));
    } else {
      const lifecycle = Object.keys(scripts).filter((name) => LIFECYCLE_SCRIPTS.includes(name));
      if (lifecycle.length > 0) {
        refusals.push(
          refusal(
            "install-scripts",
            id,
            `its package.json states the lifecycle scripts ${lifecycle.join(", ")}, which npm runs by itself`,
          ),
        );
      }
    }
  }
  return refusals;
}

/** The engine ids of a manifest's `engines`, or null when it is not a list of objects each with a string id. */
function engineIds(engines: unknown): string[] | null {
  if (!Array.isArray(engines)) return null;
  const ids = engines.map((engine) => (isRecord(engine) && typeof engine.id === "string" ? engine.id : null));
  return ids.every((engineId) => engineId !== null) ? (ids as string[]) : null;
}

/**
 * The refusals of a verified package's own files, and the facts they state: null when its manifest cannot be read.
 * @param id the package version the set names
 * @param entries its tarball's files and directories, as the strict tar reader read them
 */
export function packageFacts(
  id: InstallPackage,
  entries: readonly TarEntry[],
): { readonly refusals: InstallRefusal[]; readonly facts: PackageFacts | null } {
  const refusals = packageJsonRefusals(id, entries);
  const manifest = jsonObject(entries, "libredb-provider.json");
  if (manifest === null) {
    refusals.push(refusal("install-contract", id, "it holds no libredb-provider.json that reads as a JSON object"));
    return { refusals, facts: null };
  }
  const engines = engineIds(manifest.engines);
  if (engines === null) {
    refusals.push(
      refusal("install-contract", id, "its manifest's engines are not a list of objects each with a string id"),
    );
  }
  if (manifest.contract !== INSTALL_CONTRACT) {
    refusals.push(
      refusal(
        "install-contract",
        id,
        `its manifest states the contract ${JSON.stringify(manifest.contract)}, and this Studio serves ${INSTALL_CONTRACT}`,
      ),
    );
  }
  const runtime = isRecord(manifest.runtime) ? manifest.runtime : {};
  const declaredNative = Object.hasOwn(runtime, "native");
  const nativeFile = entries.find((entry) => entry.kind === "file" && entry.path.toLowerCase().endsWith(".node"));
  if (declaredNative) {
    refusals.push(
      refusal(
        "install-native",
        id,
        "its manifest declares a native addon (runtime.native), and only a bundled package may carry one",
      ),
    );
  } else if (nativeFile !== undefined) {
    refusals.push(
      refusal(
        "install-native",
        id,
        `it holds the native addon file ${nativeFile.path}, and only a bundled package may carry one`,
      ),
    );
  }
  const stateDirectory = Object.hasOwn(runtime, "stateDirectory");
  if (stateDirectory) {
    refusals.push(
      refusal(
        "install-state-directory",
        id,
        "its manifest states a state directory (runtime.stateDirectory), which a package served from outside the distribution cannot be given",
      ),
    );
  }
  if (engines === null) return { refusals, facts: null };
  return { refusals, facts: { engines, native: declaredNative || nativeFile !== undefined, stateDirectory } };
}

function catalogName(catalog: VersionedCatalog | string): string {
  return `the catalog ${CATALOG_PACKAGE}@${typeof catalog === "string" ? catalog : catalog.version}`;
}

/**
 * The refusals of a set package against the pinned catalog and the newest one, and its pinned row when it has one
 * with the set's integrity.
 * @param pkg the set's package
 * @param pinned the catalog the set pins
 * @param newest the registry's newest catalog, the pinned one when it is the newest
 */
export function catalogRefusals(
  pkg: ProviderSetPackage,
  pinned: VersionedCatalog,
  newest: VersionedCatalog,
): { readonly refusals: InstallRefusal[]; readonly row: CatalogRow | null } {
  const row = pinned.catalog.packages[pkg.name]?.[pkg.version];
  if (row === undefined) {
    return {
      refusals: [refusal("install-not-in-catalog", pkg, `${catalogName(pinned)} holds no row for this version`)],
      row: null,
    };
  }
  if (row.integrity !== pkg.integrity) {
    const reason = `${catalogName(pinned)} states the integrity ${row.integrity}, not the set's ${pkg.integrity}`;
    return { refusals: [refusal("install-not-in-catalog", pkg, reason)], row: null };
  }
  const refusals: InstallRefusal[] = [];
  if (row.contract !== INSTALL_CONTRACT) {
    refusals.push(
      refusal(
        "install-contract",
        pkg,
        `${catalogName(pinned)} states the contract ${row.contract}, and this Studio serves ${INSTALL_CONTRACT}`,
      ),
    );
  }
  for (const catalog of pinned === newest ? [pinned] : [pinned, newest]) {
    const withdrawn = catalog.catalog.packages[pkg.name]?.[pkg.version]?.withdrawn;
    if (withdrawn !== null && withdrawn !== undefined) {
      refusals.push(
        refusal(
          "install-withdrawn",
          pkg,
          `${catalogName(catalog)} withdraws this version: ${withdrawn.reason} (advisory ${withdrawn.advisory})`,
        ),
      );
    }
  }
  return { refusals, row };
}

/**
 * The refusals of a package's own facts against its catalog row: the row must state the manifest's engines, and a row
 * stating a native addon or a state directory is refused under that rule.
 * @param id the package version
 * @param facts what its files state
 * @param row its row in the pinned catalog
 * @param catalogVersion the pinned catalog's version
 */
export function rowRefusals(
  id: InstallPackage,
  facts: PackageFacts,
  row: CatalogRow,
  catalogVersion: string,
): InstallRefusal[] {
  const refusals: InstallRefusal[] = [];
  const stated = [...row.engines].sort();
  const served = [...facts.engines].sort();
  if (stated.join(",") !== served.join(",")) {
    refusals.push(
      refusal(
        "install-not-in-catalog",
        id,
        `${catalogName(catalogVersion)} states the engines ${stated.join(", ")}, and the manifest serves ${served.join(", ")}`,
      ),
    );
  }
  if (row.native) {
    refusals.push(
      refusal("install-native", id, `${catalogName(catalogVersion)} states a native addon for this version`),
    );
  }
  if (row.stateDirectory) {
    refusals.push(
      refusal(
        "install-state-directory",
        id,
        `${catalogName(catalogVersion)} states a state directory for this version`,
      ),
    );
  }
  return refusals;
}

/**
 * The refusals of a package against the bundled lock: its name, else each engine id a bundled package serves.
 * @param id the package version
 * @param engines its manifest's engine ids, or null when they could not be read
 * @param bundled the packages of the bundled lock
 */
export function bundledRefusals(
  id: InstallPackage,
  engines: readonly string[] | null,
  bundled: readonly BundledPackageIds[],
): InstallRefusal[] {
  if (bundled.some((pkg) => pkg.name === id.name)) {
    return [refusal(BUNDLED_NAME_RULE, id, "the bundled providers directory holds a package of this name")];
  }
  return (engines ?? []).flatMap((engine) =>
    bundled
      .filter((pkg) => pkg.engines.includes(engine))
      .map((pkg) =>
        refusal("install-bundled-engine", id, `the bundled package ${pkg.name} serves its engine id ${engine}`),
      ),
  );
}

function compareIdentifiers(a: string, b: string): number {
  const numericA = /^[0-9]+$/.test(a);
  const numericB = /^[0-9]+$/.test(b);
  if (numericA && numericB) return Math.sign(Number(a) - Number(b));
  if (numericA !== numericB) return numericA ? -1 : 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * The precedence of two exact versions (semver.org, item 11): -1, 0 or 1. Both are in the lock's exact form
 * (`PACKAGE_VERSION_FORM`): three numbers and an optional pre-release, no build metadata.
 */
export function compareVersions(a: string, b: string): number {
  const [coreA = "", preA] = splitVersion(a);
  const [coreB = "", preB] = splitVersion(b);
  const numbersA = coreA.split(".").map(Number);
  const numbersB = coreB.split(".").map(Number);
  for (let index = 0; index < 3; index += 1) {
    const order = Math.sign((numbersA[index] as number) - (numbersB[index] as number));
    if (order !== 0) return order;
  }
  if (preA === undefined || preB === undefined) return preA === preB ? 0 : preA === undefined ? 1 : -1;
  const idsA = preA.split(".");
  const idsB = preB.split(".");
  for (let index = 0; index < Math.min(idsA.length, idsB.length); index += 1) {
    const order = compareIdentifiers(idsA[index] as string, idsB[index] as string);
    if (order !== 0) return order;
  }
  return Math.sign(idsA.length - idsB.length);
}

function splitVersion(version: string): [string, string | undefined] {
  const dash = version.indexOf("-");
  return dash === -1 ? [version, undefined] : [version.slice(0, dash), version.slice(dash + 1)];
}

/**
 * The downgrade refusal of a set package, or null: its version is below the one the replaced directory's lock holds
 * for its name, and the set does not confirm the downgrade.
 * @param pkg the set's package
 * @param previous the packages of the replaced directory's lock, none when no `--previous` was given
 */
export function downgradeRefusal(pkg: ProviderSetPackage, previous: readonly LockedPackage[]): InstallRefusal | null {
  const replaced = previous.find((entry) => entry.name === pkg.name);
  if (replaced === undefined || pkg.downgrade || compareVersions(pkg.version, replaced.version) >= 0) return null;
  return refusal(
    "install-downgrade",
    pkg,
    `the directory it replaces holds ${replaced.version}; set "downgrade": true on this package to install an older version`,
  );
}
