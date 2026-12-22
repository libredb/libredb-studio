/**
 * The providers directories: where an operator puts the provider packages Studio may take in, each as
 * `<name>/<version>/` (a scoped name as `@scope/<name>/<version>/`), beside their lock, `providers.lock.json`.
 * `LIBREDB_PROVIDERS_DIR` names the operator's. The lock's file name,
 * `LOCK_FILE_NAME`, is the lock format's (`./providers-lock-format`).
 *
 * Studio's bundled providers directory has the same layout and holds the packages a distribution ships
 * (`distribution/bundled/package.json`, installed and locked by `scripts/bundled-providers.ts`).
 * `LIBREDB_BUNDLED_PROVIDERS_DIR` names it; it is Studio's own, set by the launcher of each channel to its payload's
 * `providers/`, not an operator setting (docs/DISTRIBUTION.md, "Bundled providers directory"). Boot admits its packages
 * before the operator's (`./boot`).
 *
 * This module is the only code that reads `LIBREDB_PROVIDERS_DIR` and `LIBREDB_BUNDLED_PROVIDERS_DIR`;
 * `tests/unit/lib/db/provider-environment-scan.test.ts` holds it, and holds that no provider module reaches this one.
 *
 * Each directory is taken once per process (`providersDirectory`, `bundledProvidersDirectory`): at boot on a standalone server, right after Studio's
 * storage location (`src/instrumentation.ts`); in the VS Code backend, the bundled one at its boot
 * (`admitBundledProvidersAtBoot` in ./boot) and the operator's, which that boot never reads, at the first reservation
 * check; and in the published package, each at the first reservation check, where neither is set: the published
 * library reads no providers directory, since it admits the packages its build composed (./library-admission). The
 * value is trimmed;
 * unset, empty or blank is no providers directory; a relative value is resolved against the working directory at that moment, so an operator sets an absolute one (a standalone
 * Next.js server changes into its own directory before it boots). The outcome lives on `globalThis` under a registered
 * symbol, not in a module-level variable, because Next.js bundles the instrumentation apart from the route handlers, so
 * one server process holds this module twice (`src/lib/data-dir.ts` keeps the storage location the same way).
 *
 * In provider install store mode (`src/lib/provider-install/install-mode.ts`), the boot install takes the install
 * directory (`takeProviderInstallDirectory`) and, when it installed or found a set, adopts that set's directory as the
 * operator's (`adoptInstalledProvidersDirectory`), before boot admission reads it; the preflight refuses store mode with
 * `LIBREDB_PROVIDERS_DIR` set, so the operator directory has one source.
 *
 * Each directory, everything in it and its lock are reserved: no connection's database file or host path may name them
 * (`providersDirectoryCheck`, read by `src/lib/db/provider-files.ts`), as Studio's own storage files are reserved; so
 * is the install directory, every set in it included.
 */
import * as path from "node:path";
import { canonicalPath, directoryTreeCheck, foldPathKey, identityOf, sameFile } from "@/lib/data-dir";
import { logger } from "@/lib/logger";
import { LOCK_FILE_NAME } from "./providers-lock-format";

const DIRECTORY_KEY = Symbol.for("libredb-studio.providers-directory");
const BUNDLED_DIRECTORY_KEY = Symbol.for("libredb-studio.bundled-providers-directory");
const INSTALL_DIRECTORY_KEY = Symbol.for("libredb-studio.provider-install-directory");

type DirectoryHolder = {
  [DIRECTORY_KEY]?: { readonly directory: string | null };
  [BUNDLED_DIRECTORY_KEY]?: { readonly directory: string | null };
  [INSTALL_DIRECTORY_KEY]?: { readonly directory: string };
};

/** A variable's value trimmed and resolved against the working directory, or null when it is unset, empty or blank. */
function directoryOf(value: string | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed === "" ? null : path.resolve(trimmed);
}

/**
 * The providers directory for the life of the process, an absolute path, or null when none is set. The first call reads
 * `LIBREDB_PROVIDERS_DIR`, keeps the outcome and logs it once at info; every later call returns the kept outcome.
 */
export function providersDirectory(): string | null {
  const holder = globalThis as DirectoryHolder;
  const kept = holder[DIRECTORY_KEY];
  if (kept !== undefined) return kept.directory;
  const directory = directoryOf(process.env.LIBREDB_PROVIDERS_DIR);
  holder[DIRECTORY_KEY] = Object.freeze({ directory });
  if (directory === null) {
    logger.info("No operator providers directory is set for this process, so no operator provider package is read", {
      route: "providers-directory",
    });
  } else {
    logger.info("Studio's providers directory is taken for this process", {
      route: "providers-directory",
      providersDirectory: directory,
    });
  }
  return directory;
}

/**
 * Studio's bundled providers directory for the life of the process, an absolute path, or null when none is set. The
 * first call reads `LIBREDB_BUNDLED_PROVIDERS_DIR`, keeps the outcome and logs it once at info under a route of its
 * own; every later call returns the kept outcome. The operator's variable never feeds it.
 */
export function bundledProvidersDirectory(): string | null {
  const holder = globalThis as DirectoryHolder;
  const kept = holder[BUNDLED_DIRECTORY_KEY];
  if (kept !== undefined) return kept.directory;
  const directory = directoryOf(process.env.LIBREDB_BUNDLED_PROVIDERS_DIR);
  holder[BUNDLED_DIRECTORY_KEY] = Object.freeze({ directory });
  if (directory === null) {
    logger.info("No bundled providers directory is set for this process, so no provider package is read from one", {
      route: "bundled-providers-directory",
    });
  } else {
    logger.info("Studio's bundled providers directory is taken for this process", {
      route: "bundled-providers-directory",
      bundledProvidersDirectory: directory,
    });
  }
  return directory;
}

/**
 * Takes the provider install directory `directory`, an absolute path, for the life of the process, so it and every set
 * in it are reserved; the boot install calls it in store mode before it writes there.
 */
export function takeProviderInstallDirectory(directory: string): void {
  (globalThis as DirectoryHolder)[INSTALL_DIRECTORY_KEY] = Object.freeze({ directory });
}

/**
 * Makes `directory`, the installed provider set's, the operator providers directory for the life of the process, and
 * logs it once at info. Throws when the operator directory is already one, set by `LIBREDB_PROVIDERS_DIR` or adopted
 * before, so a process has one operator directory from one source.
 */
export function adoptInstalledProvidersDirectory(directory: string): void {
  const taken = providersDirectory();
  if (taken !== null) {
    throw new Error(
      `The operator providers directory is already ${taken}, so the installed provider set ${directory} cannot be adopted`,
    );
  }
  (globalThis as DirectoryHolder)[DIRECTORY_KEY] = Object.freeze({ directory });
  logger.info("Studio's installed provider set is taken as this process's operator providers directory", {
    route: "providers-directory",
    providersDirectory: directory,
  });
}

/**
 * Test seam: forgets this process's providers directory, bundled providers directory and install directory, so the next
 * read of each takes it as a new process would.
 */
export function forgetProvidersDirectory(): void {
  delete (globalThis as DirectoryHolder)[DIRECTORY_KEY];
  delete (globalThis as DirectoryHolder)[BUNDLED_DIRECTORY_KEY];
  delete (globalThis as DirectoryHolder)[INSTALL_DIRECTORY_KEY];
}

/**
 * The check of a connection's path against the providers directory, the bundled providers directory and the provider
 * install directory: with none, nothing is reserved. Otherwise `candidate`, resolved
 * against the working directory and canonicalized (`canonicalize`, `canonicalPath` by default), is reserved when, for
 * any of them:
 *
 * - its folded key (`foldPathKey`: letter case and Unicode normalization folded) is the lock's, as configured or as its
 *   real path, or is the directory's or lies inside it, as configured or as its real path; or
 * - it exists and is the lock's file (device and inode), so a hard link to the lock elsewhere is reserved too; or
 * - it, or one of its existing ancestors, is the providers directory's file (device and inode).
 *
 * The directory's two rules are the shared directory tree check (`directoryTreeCheck` in `@/lib/data-dir`), read
 * around the lock's identity in the order above.
 *
 * The identity of an ancestor reserves a spelling the folded key cannot see: Node's JavaScript real-path read keeps the
 * given spelling of a component that is not a link, so on Windows a short 8.3 name of the directory, and anywhere a bind
 * mount, names it under another key. `canonicalize` is a parameter so a test can stand for that read.
 *
 * The providers directories and their locks are read here, and an error reading their identity other than "nothing
 * there" is the server's and is thrown here. The check this returns reads only the candidate, so what it throws is about the
 * candidate's path. A hard link made elsewhere to a file inside an artifact is not recognised.
 */
export function providersDirectoryCheck(
  canonicalize: (file: string) => string = canonicalPath,
): (candidate: string) => boolean {
  const install = (globalThis as DirectoryHolder)[INSTALL_DIRECTORY_KEY]?.directory ?? null;
  const checks = [bundledProvidersDirectory(), providersDirectory(), install]
    .filter((directory): directory is string => directory !== null)
    .map((directory) => directoryCheck(directory, canonicalize));
  return (candidate) => checks.some((isReserved) => isReserved(candidate));
}

/** The check of a connection's path against one providers directory, as `providersDirectoryCheck` states it. */
function directoryCheck(directory: string, canonicalize: (file: string) => string): (candidate: string) => boolean {
  const lock = path.join(directory, LOCK_FILE_NAME);
  const lockKeys = new Set([lock, canonicalize(lock)].map((key) => foldPathKey(key)));
  const tree = directoryTreeCheck(directory, canonicalize);
  const lockIdentity = identityOf(lock);
  return (candidate) => {
    const resolved = canonicalize(path.resolve(candidate));
    if (lockKeys.has(foldPathKey(resolved))) return true;
    if (tree.byKey(resolved)) return true;
    if (sameFile(identityOf(resolved), lockIdentity)) return true;
    return tree.byIdentity(resolved);
  };
}
