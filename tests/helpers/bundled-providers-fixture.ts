/**
 * A bundled providers directory for the discovery exporters' tests (docker/discover.mjs and
 * docker/discover-kubernetes.mjs), in the layout the image's bundled-providers stage builds: the lock
 * `providers.lock.json` and each package's manifest at `<name>/<version>/libredb-provider.json`.
 *
 * The lock written holds each entry's `name` and `version` only, the two members the exporters read; the other members
 * of a real lock (scripts/providers-lock.ts) are Studio's admission's, which no exporter performs. A package is either
 * one of the committed bundled packages (`committedBundledPackages`: each package `distribution/bundled-providers.json`
 * lists, in the list's order, named and versioned by its package.json, with its committed manifest) or a planted one a
 * test writes out.
 *
 * Every call writes a new directory under the system's temporary directory and answers its path; the caller removes it.
 */
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { bundledProviderPackages } from "../../scripts/bundled-providers";

const REPOSITORY_ROOT = path.resolve(import.meta.dir, "..", "..");

/** The lock's file name in a bundled providers directory. */
export const BUNDLED_LOCK_FILE = "providers.lock.json";

/** One package of a bundled providers directory: its package name, its exact version and its manifest. */
export interface BundledPackage {
  readonly name: string;
  readonly version: string;
  /** The manifest's content, written as JSON; a string is written as it is, so a test can plant a broken file. */
  readonly manifest: unknown;
}

/** The parsed JSON of a repository file, or an error naming the file. */
function readRepositoryJson(file: string): Record<string, unknown> {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
  } catch (error) {
    throw new Error(`${file} is not readable JSON: ${(error as Error).message}`, { cause: error });
  }
}

/**
 * The committed bundled packages, in `distribution/bundled-providers.json`'s order.
 *
 * @throws {Error} With the list's refusal, or naming a package.json without a string name and version.
 */
export function committedBundledPackages(): readonly BundledPackage[] {
  const listed = bundledProviderPackages(REPOSITORY_ROOT);
  if (!listed.ok) throw new Error(listed.refusal);
  return listed.packages.map((directory) => {
    const packageDirectory = path.join(REPOSITORY_ROOT, ...directory.split("/"));
    const packageFile = path.join(packageDirectory, "package.json");
    const { name, version } = readRepositoryJson(packageFile);
    if (typeof name !== "string" || typeof version !== "string") {
      throw new Error(`${packageFile} states no string name and version`);
    }
    return { name, version, manifest: readRepositoryJson(path.join(packageDirectory, "libredb-provider.json")) };
  });
}

/** The path of `pkg`'s manifest in the bundled providers directory `directory`. */
export function bundledManifestPath(directory: string, pkg: Pick<BundledPackage, "name" | "version">): string {
  return path.join(directory, ...pkg.name.split("/"), pkg.version, "libredb-provider.json");
}

/**
 * A new bundled providers directory holding `packages` (the committed bundled packages by default), listed in the lock
 * in the order given. Answers the directory's path.
 */
export function writeBundledProviders(packages: readonly BundledPackage[] = committedBundledPackages()): string {
  const directory = mkdtempSync(path.join(tmpdir(), "libredb-bundled-"));
  const entries = packages.map(({ name, version }) => ({ name, version }));
  writeFileSync(path.join(directory, BUNDLED_LOCK_FILE), JSON.stringify({ lockVersion: 2, entries }));
  for (const pkg of packages) {
    const file = bundledManifestPath(directory, pkg);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, typeof pkg.manifest === "string" ? pkg.manifest : JSON.stringify(pkg.manifest));
  }
  return directory;
}
