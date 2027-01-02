/**
 * Which of the engines on this server are in use, and what decided it: worked out once at boot (./boot.ts) from the
 * environment and the newest version of the provider set the start read (src/lib/provider-install/newest-set.ts), and
 * read from here by every later reader, so no two readers answer the question from two readings.
 *
 * Every source but `variable` and `stored` puts every engine in use. Two of those are failures and no choice,
 * `store-unreadable` and `choice-unreadable`: each says what happened, and is logged at error (./admission-log.ts).
 *
 * A source that narrows the engines carries `types`, the ids in use on this server, worked out once at boot; a source
 * without `types` puts every engine in use. `types` holds only ids a provider package on this server names, those of a
 * refused package among them: such an engine is named, and stays unavailable for its package's refusal. What is in use
 * is read from `types` alone (`inUse`, and `readEnabledProviders` in src/lib/db/enabled-providers.ts).
 *
 * The record lives on `globalThis` under a registered symbol, since Next.js bundles the instrumentation, which writes
 * it, apart from the route handlers, which read it. A process that runs no server boot (the published library) has none.
 */

import type { NewestSet } from "@/lib/provider-install/newest-set";
import type { EngineEntry } from "@/lib/provider-install/set";

/** Why the engines in use are the ones in use, decided once at boot. */
export type EngineChoice =
  | {
      /** `LIBREDB_ENABLED_PROVIDERS` is set and not blank. */
      readonly source: "variable";
      readonly types: readonly string[];
      /** The entries no provider package on this server names, in the order given. */
      readonly unknown: readonly string[];
    }
  /** `GOVERNANCE_SOURCE` is set: its catalog of connections decides, not a choice of engines. */
  | { readonly source: "governance" }
  /** The server keeps no store, so nobody can have saved a choice. */
  | { readonly source: "browser-storage" }
  | {
      /** The newest version of the provider set holds a choice. */
      readonly source: "stored";
      readonly version: number;
      readonly digest: string;
      readonly types: readonly string[];
      /** The engines not in use because their package came with this Studio after the choice was saved. */
      readonly newEngines: readonly string[];
      /** The packages the choice puts in use that are not on this server. */
      readonly absent: readonly string[];
    }
  /** Nobody chose: the store holds no version, or one of the form without a choice. */
  | { readonly source: "none" }
  /** The store did not answer within the start's wait. */
  | { readonly source: "store-unreadable"; readonly sentence: string; readonly attempts: number }
  | {
      /** The newest version was read and refused. */
      readonly source: "choice-unreadable";
      readonly version: number;
      /** The row's digest, or null where the row was refused before it. */
      readonly digest: string | null;
      readonly refusals: readonly { readonly rule: string; readonly sentence: string }[];
    };

/** A package one of the providers directories' locks names, verified or refused, with its engine ids. */
export interface PackageOnServer {
  readonly directory: "bundled" | "operator";
  readonly name: string;
  readonly engines: readonly string[];
}

/** Decides the engines in use among the packages on the server. */
export type DecideEngines = (packages: readonly PackageOnServer[]) => EngineChoice;

/**
 * The engines `entries`, a saved choice, puts in use among `packages`. The name of a package decides, not its
 * directory. Without an entry a bundled package is new and not in use, since a later Studio brought it, and one of the
 * operator's is in use, since the operator put it there. An operator's package adds only engines no bundled package
 * names: the others are the bundled package's, whose own entry decides.
 */
export function enginesOfEntries(
  entries: readonly EngineEntry[],
  packages: readonly PackageOnServer[],
): { readonly types: readonly string[]; readonly newEngines: readonly string[]; readonly absent: readonly string[] } {
  const chosen = new Map(entries.map((entry) => [entry.package, entry.inUse]));
  const names = new Set(packages.map(({ name }) => name));
  const bundled = packages.filter(({ directory }) => directory === "bundled");
  const bundledEngines = new Set(bundled.flatMap(({ engines }) => engines));
  const types = packages.flatMap(({ directory, name, engines }) => {
    if (directory === "bundled") return chosen.get(name) === true ? engines : [];
    return chosen.get(name) === false ? [] : engines.filter((engine) => !bundledEngines.has(engine));
  });
  return {
    types: [...new Set(types)],
    newEngines: bundled.filter(({ name }) => !chosen.has(name)).flatMap(({ engines }) => engines),
    absent: entries.filter((entry) => entry.inUse && !names.has(entry.package)).map((entry) => entry.package),
  };
}

/**
 * The choice the start's `facts` make, the first that applies: the variable's list, governance, browser storage, then
 * what the store answered. `newest` is null where the start did not ask the store.
 */
export function decideEngines(facts: {
  readonly listed: readonly string[] | null;
  readonly governed: boolean;
  readonly browserStorage: boolean;
  readonly newest: NewestSet | null;
}): DecideEngines {
  const { listed, governed, browserStorage, newest } = facts;
  return (packages) => {
    if (listed !== null) {
      const known = new Set(packages.flatMap(({ engines }) => engines));
      return {
        source: "variable",
        types: listed.filter((entry) => known.has(entry)),
        unknown: listed.filter((entry) => !known.has(entry)),
      };
    }
    if (governed) return { source: "governance" };
    if (browserStorage) return { source: "browser-storage" };
    if (newest?.kind === "unreadable") {
      return { source: "store-unreadable", sentence: newest.sentence, attempts: newest.attempts };
    }
    if (newest?.kind === "refused") {
      const { version, digest, refusals } = newest;
      return { source: "choice-unreadable", version, digest, refusals };
    }
    if (newest?.kind !== "read" || newest.content.choice === null) return { source: "none" };
    const { version, digest } = newest.row;
    return { source: "stored", version, digest, ...enginesOfEntries(newest.content.choice, packages) };
  };
}

/** Whether `choice` puts `engine` in use. */
export function inUse(choice: EngineChoice, engine: string): boolean {
  return !("types" in choice) || choice.types.includes(engine);
}

const CHOICE_KEY = Symbol.for("libredb-studio.engine-choice");

type ChoiceHolder = { [CHOICE_KEY]?: EngineChoice };

/** Records `choice` as this process's, in place of an earlier one. */
export function recordEngineChoice(choice: EngineChoice): void {
  (globalThis as ChoiceHolder)[CHOICE_KEY] = Object.freeze(choice);
}

/** This process's choice, or null before a server boot made one and in a process that runs none. */
export function engineChoice(): EngineChoice | null {
  return (globalThis as ChoiceHolder)[CHOICE_KEY] ?? null;
}

/** Test seam: forgets this process's choice. */
export function forgetEngineChoice(): void {
  delete (globalThis as ChoiceHolder)[CHOICE_KEY];
}
