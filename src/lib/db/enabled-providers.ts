/**
 * The enabled-provider allowlist, read in one place for every reader: the open check, which refuses a type the list
 * leaves out before anything is built, loaded or dialled (`assertProviderEnabled` in ./open-check), and the SQLite
 * sample, which is neither seeded nor listed when the factory could never open it.
 *
 * It has two sources. A process that sets its enabled set in process (`setEnabledProviders`) reads that list: the VS
 * Code backend child sets it once at its start, from the engines its catalog serves less the channel's held-back ones
 * (vscode-extension/src/backend/main.ts). Every other process reads `LIBREDB_ENABLED_PROVIDERS`, which the web app,
 * Docker, Helm, npx and the desktop launchers leave unset. The two never meet: a set variable refuses the in-process
 * set by name, and the VS Code host forks its backend without the variable.
 *
 * The in-process list lives in a global under a registered symbol, as the host core does
 * (src/lib/provider-host/instance.ts), so every module instance of one process reads one slot.
 */

import { DatabaseConfigError } from "./errors";
import { isDatabaseType } from "./type-id";

/**
 * The enabled set as it stands: `listed` with the in-process list where one is set, its engine ids as set. Otherwise
 * what `LIBREDB_ENABLED_PROVIDERS` says: `every` when it is unset or blank, which enables every provider; `listed` with
 * the connection types it names, trimmed, with empty entries dropped and each type kept once in first-seen order; or
 * `refused` with the `DatabaseConfigError` that names why the value cannot be read, an entry that is not a connection
 * type id or a set value that lists none.
 */
export type EnabledProviders =
  | { readonly kind: "every" }
  | { readonly kind: "listed"; readonly types: readonly string[] }
  | { readonly kind: "refused"; readonly error: DatabaseConfigError };

/** The registered symbol the in-process enabled set is kept under. */
const ENABLED_PROVIDERS_KEY = Symbol.for("libredb-studio.enabled-providers");

type EnabledProvidersHolder = { [ENABLED_PROVIDERS_KEY]?: readonly string[] };

function holder(): EnabledProvidersHolder {
  return globalThis as EnabledProvidersHolder;
}

/**
 * Sets `engines`, served engine ids, as this process's enabled set, read by every later `readEnabledProviders`. Its one
 * caller is the VS Code backend child's entry (vscode-extension/src/backend/main.ts), once, before it serves.
 *
 * @throws {Error} A composition defect, by name: for a second call, which keeps the first list; while
 * `LIBREDB_ENABLED_PROVIDERS` is set and not blank, since two sources would disagree with no one to tell; and for an
 * empty list, which would enable nothing.
 */
export function setEnabledProviders(engines: readonly string[]): void {
  if (holder()[ENABLED_PROVIDERS_KEY] !== undefined) {
    throw new Error(
      "The enabled providers are already set in this process: the VS Code backend's start sets them once.",
    );
  }
  const raw = process.env.LIBREDB_ENABLED_PROVIDERS;
  if (raw !== undefined && raw.trim() !== "") {
    throw new Error(
      "LIBREDB_ENABLED_PROVIDERS is set in this process, so its enabled providers cannot also be set in process. Unset it: the VS Code backend decides its own.",
    );
  }
  if (engines.length === 0) {
    throw new Error("The enabled providers set in process lists no engine, so no connection could open.");
  }
  holder()[ENABLED_PROVIDERS_KEY] = Object.freeze([...engines]);
}

/** Forgets the in-process enabled set: a test seam, as `forgetServerCatalog` is; no process calls it. */
export function forgetEnabledProviders(): void {
  delete holder()[ENABLED_PROVIDERS_KEY];
}

/** The enabled set as it stands, read on every call and never cached. */
export function readEnabledProviders(): EnabledProviders {
  const set = holder()[ENABLED_PROVIDERS_KEY];
  if (set !== undefined) return { kind: "listed", types: set };
  const raw = process.env.LIBREDB_ENABLED_PROVIDERS;
  if (raw === undefined || raw.trim() === "") return { kind: "every" };
  const entries = [
    ...new Set(
      raw
        .split(",")
        .map((entry) => entry.trim())
        .filter((entry) => entry !== ""),
    ),
  ];
  if (entries.length === 0) {
    return {
      kind: "refused",
      error: new DatabaseConfigError(
        "LIBREDB_ENABLED_PROVIDERS is set but lists no connection type id. Leave it unset to enable every provider.",
      ),
    };
  }
  const unknown = entries.find((entry) => !isDatabaseType(entry));
  if (unknown !== undefined) {
    return {
      kind: "refused",
      error: new DatabaseConfigError(
        `LIBREDB_ENABLED_PROVIDERS names ${JSON.stringify(unknown)}, which is not a connection type id. List type ids such as postgres, separated by commas.`,
      ),
    };
  }
  return { kind: "listed", types: entries };
}

/**
 * The engine ids this process may open, or `null` when every provider is enabled (`readEnabledProviders`).
 *
 * @throws DatabaseConfigError naming the entry when an entry is not a connection type id, or when a set value lists none.
 */
export function enabledProviderTypes(): readonly string[] | null {
  const enabled = readEnabledProviders();
  if (enabled.kind === "refused") throw enabled.error;
  return enabled.kind === "every" ? null : enabled.types;
}
