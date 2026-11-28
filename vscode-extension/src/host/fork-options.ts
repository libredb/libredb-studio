import type { ForkOptions } from "node:child_process";

/**
 * The child's environment: this process's own without `LIBREDB_ENABLED_PROVIDERS` in any case, so a value in the
 * person's environment never reaches the backend, which sets its own enabled set in process and refuses to start beside
 * a set variable (`setEnabledProviders` in src/lib/db/enabled-providers.ts). The key is matched whatever its case: on
 * Windows a copy keeps the key as the person cased it, and the child's environment reads it under every case.
 */
function childEnvironment(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.toUpperCase() === "LIBREDB_ENABLED_PROVIDERS") delete env[key];
  }
  return env;
}

/**
 * The options the supervisor forks the child with (part 1, "Starting the child"); the integration and e2e legs fork
 * with these too. The host passes no engine list: the backend decides which engines it enables from the catalog it
 * serves.
 * Without an execPath, fork() uses this process's own, which inside an extension host is VS Code's binary.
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
    },
    cwd: extensionRoot,
    stdio: ["ignore", "pipe", "pipe", "ipc"],
    serialization: "json",
    windowsHide: true,
  };
}
