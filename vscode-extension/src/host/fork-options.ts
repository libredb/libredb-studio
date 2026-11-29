import type { ForkOptions } from "node:child_process";
import { join } from "node:path";

/** The variable naming Studio's bundled providers directory, which the extension sets for its backend. */
const BUNDLED_DIRECTORY_VARIABLE = "LIBREDB_BUNDLED_PROVIDERS_DIR";

/** The sentence refusing a start whose host environment holds the bundled directory's variable, under `key`. */
export function inheritedBundledDirectoryRefusal(key: string): string {
  return `The LibreDB backend cannot start: ${key} is set in VS Code's environment, and the extension sets it for its backend to the providers directory it ships; unset it and restart VS Code.`;
}

/**
 * The child's environment: this process's own without `LIBREDB_ENABLED_PROVIDERS` in any case, so a value in the
 * person's environment never reaches the backend, which sets its own enabled set in process and refuses to start beside
 * a set variable (`setEnabledProviders` in src/lib/db/enabled-providers.ts). The key is matched whatever its case: on
 * Windows a copy keeps the key as the person cased it, and the child's environment reads it under every case.
 * `LIBREDB_BUNDLED_PROVIDERS_DIR` in any case is refused, naming it, before anything is forked: the extension is the
 * launcher of its channel and sets it itself, as every launcher of Studio refuses an inherited one (docs/DISTRIBUTION.md,
 * "Bundled providers directory").
 */
function childEnvironment(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.toUpperCase() === "LIBREDB_ENABLED_PROVIDERS") delete env[key];
    if (key.toUpperCase() === BUNDLED_DIRECTORY_VARIABLE) throw new Error(inheritedBundledDirectoryRefusal(key));
  }
  return env;
}

/**
 * The options the supervisor forks the child with (part 1, "Starting the child"); the integration and e2e legs fork
 * with these too. The host passes no engine list: the backend decides which engines it enables from the catalog it
 * serves. It names the providers directory the extension ships, `dist/providers` under `extensionRoot`, in
 * `LIBREDB_BUNDLED_PROVIDERS_DIR`, which the backend admits before it serves and reads no other directory from.
 * Without an execPath, fork() uses this process's own, which inside an extension host is VS Code's binary.
 *
 * @throws {Error} `inheritedBundledDirectoryRefusal`'s sentence, when this process's environment sets that variable.
 */
export function backendForkOptions(extensionRoot: string, execPath?: string): ForkOptions {
  return {
    ...(execPath !== undefined && { execPath }),
    execArgv: [],
    env: {
      ...childEnvironment(),
      ELECTRON_RUN_AS_NODE: "1",
      ELECTRON_NO_ASAR: "1",
      NODE_ENV: "production",
      [BUNDLED_DIRECTORY_VARIABLE]: join(extensionRoot, "dist", "providers"),
    },
    cwd: extensionRoot,
    stdio: ["ignore", "pipe", "pipe", "ipc"],
    serialization: "json",
    windowsHide: true,
  };
}
