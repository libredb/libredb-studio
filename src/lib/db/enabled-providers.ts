/**
 * The enabled-provider allowlist, read in one place for every reader: the open check, which refuses a type the list
 * leaves out before anything is built, loaded or dialled (`assertProviderEnabled` in ./open-check), and the built-in
 * sample, which is neither seeded nor listed when the factory could never open it.
 *
 * It has three sources, asked in this order. A process that sets its enabled set in process (`setEnabledProviders`)
 * reads that list: the VS Code backend child sets it once at its start, after its admission installed its catalog, from
 * the engines that catalog serves less the channel's held-back ones (`admitChannelEngines` in
 * vscode-extension/src/backend/channel.ts). A server reads the choice its boot recorded
 * (src/lib/provider-host/engine-choice.ts), which parted the entries of `LIBREDB_ENABLED_PROVIDERS` once into the
 * engines its packages name and the entries none names: an entry none names refuses nothing while another is known, and
 * the boot's log and the admin page name it; with none known every open is refused. Without the variable that record
 * may hold a choice saved in the server store, whose engines are the list. Every other process, the published
 * library's, reads the variable itself on each call, as the rest of this docblock says. The in-process list and the
 * variable never meet: a set variable refuses the in-process set by name, and the VS Code host forks its backend
 * without the variable.
 *
 * Without a recorded choice each entry of a set variable is checked against the engines the installed catalog knows, so
 * an operator names an engine the catalog serves, from an admitted provider package, or one it knows only as
 * unavailable, an id only refused packages name. Such an id is a known name, not a typo, so it stays in the list and
 * its connections answer `PROVIDER_UNAVAILABLE` naming the codes, as with no list; one refused package never refuses
 * every other engine's open. An entry naming nothing the catalog knows refuses the whole list by name. With nothing
 * installed and no boot begun (a unit test, the library) no engine is served and none is unavailable, as
 * `servedEngines` in ./server-catalog answers then, so every entry names nothing and the list is refused; the published
 * library's open guard therefore admits its provider packages before an open when the variable is set
 * (`enabledProvidersListed`), and the list is then read against the catalog they compose. The catalog is read from the
 * process's slot (./server-catalog-slot), which loads no engine code, since the built-in samples read this list at
 * boot. The check reads the boot's state first, as every composition from the catalog does: a read while boot has begun
 * and not installed the catalog is a defect of Studio's own composition order (`EnabledProvidersOrderError`), and a
 * read after a boot that ended unfinished is that boot's failure (`EnabledProvidersBootUnfinishedError`), never an
 * answer read without a catalog.
 *
 * The in-process list lives in a global under a registered symbol, as the host core does
 * (src/lib/provider-host/instance.ts), so every module instance of one process reads one slot.
 */

import { engineChoice } from "@/lib/provider-host/engine-choice";
import { DatabaseConfigError } from "./errors";
import { installedServerCatalog, serverCatalogBooting, serverCatalogBootUnfinished } from "./server-catalog-slot";

/**
 * The enabled set as it stands: `listed` with the in-process list where one is set, its engine ids as set. Otherwise
 * what the boot's recorded choice says, or with none what `LIBREDB_ENABLED_PROVIDERS` says: `every` when it is unset or
 * blank, which enables every provider; `listed` with the engine ids it names, served or unavailable, trimmed, with
 * empty entries dropped and each id kept once in first-seen order; or `refused` with the `DatabaseConfigError` that
 * names why the value cannot be read, an entry that names no engine the server's catalog knows (under a recorded
 * choice, only when no entry names one), a set value that lists none, or a saved choice that leaves no engine on this
 * server.
 */
export type EnabledProviders =
  | { readonly kind: "every" }
  | { readonly kind: "listed"; readonly types: readonly string[] }
  | { readonly kind: "refused"; readonly error: DatabaseConfigError };

/**
 * A read of `LIBREDB_ENABLED_PROVIDERS` while boot has begun and not yet installed the server's engine catalog: a defect
 * of Studio's own composition order, never an answer composed without the catalog.
 */
export class EnabledProvidersOrderError extends Error {
  constructor() {
    super(
      "LIBREDB_ENABLED_PROVIDERS was read while the server's engine catalog was still being composed at boot. Boot installs the catalog before the server serves any request, so this read is a defect of Studio's own composition order.",
    );
    this.name = "EnabledProvidersOrderError";
  }
}

/**
 * A read of `LIBREDB_ENABLED_PROVIDERS` after the server's engine catalog's boot ended by an error before it installed
 * the catalog: the boot's failure, never an answer composed without the catalog.
 */
export class EnabledProvidersBootUnfinishedError extends Error {
  constructor() {
    super(
      "LIBREDB_ENABLED_PROVIDERS was read after the server's engine catalog's boot began and did not finish: the boot ended by an error before it installed the catalog, so no engine is served.",
    );
    this.name = "EnabledProvidersBootUnfinishedError";
  }
}

/** The registered symbol the in-process enabled set is kept under. */
const ENABLED_PROVIDERS_KEY = Symbol.for("libredb-studio.enabled-providers");

type EnabledProvidersHolder = { [ENABLED_PROVIDERS_KEY]?: readonly string[] };

function holder(): EnabledProvidersHolder {
  return globalThis as EnabledProvidersHolder;
}

/**
 * Sets `engines`, served engine ids, as this process's enabled set, read by every later `readEnabledProviders`. Its one
 * caller is the VS Code backend child's admission step (`admitChannelEngines` in vscode-extension/src/backend/channel.ts),
 * once, before it serves.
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

/**
 * The ids `LIBREDB_ENABLED_PROVIDERS` lists, as written: trimmed, with empty entries dropped and each id kept once in
 * first-seen order, an empty list for a set value that lists none; null when the variable is unset or blank. It reads
 * neither the in-process set nor any catalog, so an id no engine serves is listed as written. Besides
 * `readEnabledProviders` its callers are the server's boot, which makes the recorded choice from it
 * (`admitProvidersAtBoot` in src/lib/provider-host/boot.ts) and asks the server store for a choice only without a list
 * (`newestSetAtBoot` in src/lib/provider-install/newest-set.ts), and the published library's open guard (`libraryAdmission` in
 * src/lib/provider-host/library-admission.ts), which admits the library's provider packages first when the list names
 * an id no engine is served under, which with no catalog installed is every id, since only the catalog their admission
 * installs knows it.
 */
export function enabledProvidersListed(): readonly string[] | null {
  const raw = process.env.LIBREDB_ENABLED_PROVIDERS;
  if (raw === undefined || raw.trim() === "") return null;
  return [
    ...new Set(
      raw
        .split(",")
        .map((entry) => entry.trim())
        .filter((entry) => entry !== ""),
    ),
  ];
}

/** The refusal of a list whose entries `unknown` name no engine: by the first of them, or of a list with no entry. */
function listRefusal(unknown: readonly string[]): DatabaseConfigError {
  return new DatabaseConfigError(
    unknown.length === 0
      ? "LIBREDB_ENABLED_PROVIDERS is set but lists no connection type id. Leave it unset to enable every provider."
      : `LIBREDB_ENABLED_PROVIDERS names ${JSON.stringify(unknown[0])}, which names no engine this LibreDB Studio knows, from an admitted provider package or from a refused one. List the ids of served engines, separated by commas.`,
  );
}

/** The refusal of a saved choice none of whose packages is on this server, with none of the operator's in use. */
function choiceRefusal(): DatabaseConfigError {
  return new DatabaseConfigError(
    "No engine of the saved choice is on this server, so no connection can be opened. An administrator chooses the engines under Admin, Engines.",
  );
}

/**
 * The enabled set as it stands, read on every call and never cached.
 *
 * @throws {EnabledProvidersOrderError} For a set variable read while boot has begun and not yet installed the server's
 *   engine catalog.
 * @throws {EnabledProvidersBootUnfinishedError} For a set variable read after a boot that ended by an error before it
 *   installed the catalog.
 */
export function readEnabledProviders(): EnabledProviders {
  const set = holder()[ENABLED_PROVIDERS_KEY];
  if (set !== undefined) return { kind: "listed", types: set };
  const choice = engineChoice();
  if (choice !== null) {
    if (!("types" in choice)) return { kind: "every" };
    if (choice.types.length === 0) {
      return { kind: "refused", error: choice.source === "stored" ? choiceRefusal() : listRefusal(choice.unknown) };
    }
    return { kind: "listed", types: choice.types };
  }
  const entries = enabledProvidersListed();
  if (entries === null) return { kind: "every" };
  if (entries.length === 0) return { kind: "refused", error: listRefusal(entries) };
  if (serverCatalogBootUnfinished()) throw new EnabledProvidersBootUnfinishedError();
  if (serverCatalogBooting()) throw new EnabledProvidersOrderError();
  const catalog = installedServerCatalog();
  // With no catalog installed Studio knows no engine, so the first entry names nothing.
  const unknown = entries.filter(
    (entry) => catalog === undefined || (!catalog.engines.has(entry) && !catalog.unavailable.has(entry)),
  );
  if (unknown.length > 0) return { kind: "refused", error: listRefusal(unknown) };
  return { kind: "listed", types: entries };
}

/**
 * The engine ids this process may open, or `null` when every provider is enabled (`readEnabledProviders`).
 *
 * @throws DatabaseConfigError Where `readEnabledProviders` answers `refused`, its error.
 * @throws {EnabledProvidersOrderError} As `readEnabledProviders` does, while boot has begun and not installed the
 *   catalog.
 * @throws {EnabledProvidersBootUnfinishedError} As `readEnabledProviders` does, after a boot that ended unfinished.
 */
export function enabledProviderTypes(): readonly string[] | null {
  const enabled = readEnabledProviders();
  if (enabled.kind === "refused") throw enabled.error;
  return enabled.kind === "every" ? null : enabled.types;
}
