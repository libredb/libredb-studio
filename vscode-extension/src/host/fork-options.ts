import type { ForkOptions } from "node:child_process";
import { join } from "node:path";

/** The variable naming Studio's bundled providers directory, which the extension sets for its backend. */
const BUNDLED_DIRECTORY_VARIABLE = "LIBREDB_BUNDLED_PROVIDERS_DIR";

/**
 * The variable naming Studio's storage file, whose folder is Studio's data directory (`storageLocation` in
 * src/lib/data-dir.ts), which the extension sets for its backend.
 */
const STORAGE_PATH_VARIABLE = "STORAGE_SQLITE_PATH";

/** The sentence refusing a start whose host environment holds the bundled directory's variable, under `key`. */
export function inheritedBundledDirectoryRefusal(key: string): string {
  return `The LibreDB backend cannot start: ${key} is set in VS Code's environment, and the extension sets it for its backend to the providers directory it ships; unset it and restart VS Code.`;
}

/**
 * The child's environment: this process's own without `LIBREDB_ENABLED_PROVIDERS` in any case, so a value in the
 * person's environment never reaches the backend, which sets its own enabled set in process and refuses to start beside
 * a set variable (`setEnabledProviders` in src/lib/db/enabled-providers.ts); and without `STORAGE_SQLITE_PATH` in any
 * case, which the extension sets itself, as the desktop app does, so a value meant for a Studio server never places the
 * extension's state. The key is matched whatever its case: on Windows a copy keeps the key as the person cased it, and
 * the child's environment reads it under every case.
 * `LIBREDB_BUNDLED_PROVIDERS_DIR` in any case is refused, naming it, before anything is forked: the extension is the
 * launcher of its channel and sets it itself, as every launcher of Studio refuses an inherited one (docs/DISTRIBUTION.md,
 * "Bundled providers directory").
 */
function childEnvironment(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.toUpperCase() === "LIBREDB_ENABLED_PROVIDERS" || key.toUpperCase() === STORAGE_PATH_VARIABLE)
      delete env[key];
    if (key.toUpperCase() === BUNDLED_DIRECTORY_VARIABLE) throw new Error(inheritedBundledDirectoryRefusal(key));
  }
  return env;
}

/**
 * The options the supervisor forks the child with (part 1, "Starting the child"); the integration and e2e legs fork
 * with these too. The host passes no engine list: the backend decides which engines it enables from the catalog it
 * serves. It names the providers directory the extension ships, `dist/providers` under `extensionRoot`, in
 * `LIBREDB_BUNDLED_PROVIDERS_DIR`, which the backend admits before it serves and reads no other directory from. It
 * names `dataDirectory`, outside the extension's folder that an update replaces, as Studio's data directory through
 * `STORAGE_SQLITE_PATH` (a file the backend never creates, since it keeps no store), so a provider package's state
 * directory, such as a client certificate a provider generated, survives an update (src/host/data-directory.ts).
 * Without an execPath, fork() uses this process's own, which inside an extension host is VS Code's binary.
 *
 * @throws {Error} `inheritedBundledDirectoryRefusal`'s sentence, when this process's environment sets that variable.
 */
export function backendForkOptions(extensionRoot: string, dataDirectory: string, execPath?: string): ForkOptions {
  return {
    ...(execPath !== undefined && { execPath }),
    execArgv: [],
    env: {
      ...childEnvironment(),
      ELECTRON_RUN_AS_NODE: "1",
      ELECTRON_NO_ASAR: "1",
      NODE_ENV: "production",
      [BUNDLED_DIRECTORY_VARIABLE]: join(extensionRoot, "dist", "providers"),
      [STORAGE_PATH_VARIABLE]: join(dataDirectory, "libredb-storage.db"),
    },
    cwd: extensionRoot,
    stdio: ["ignore", "pipe", "pipe", "ipc"],
    serialization: "json",
    windowsHide: true,
  };
}
