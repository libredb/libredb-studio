/**
 * Which of the engines on this server are in use, and what decided it: worked out once at boot (./boot.ts), and read
 * from here by every later reader, so no two readers answer the question from two readings.
 *
 * A source that narrows the engines carries `types`, the ids in use on this server, worked out once at boot; a source
 * without `types` puts every engine in use. `types` holds only ids a provider package on this server names, those of a
 * refused package among them: such an engine is named, and stays unavailable for its package's refusal. What is in use
 * is read from `types` alone (`inUse`, and `readEnabledProviders` in src/lib/db/enabled-providers.ts).
 *
 * The record lives on `globalThis` under a registered symbol, since Next.js bundles the instrumentation, which writes
 * it, apart from the route handlers, which read it. A process that runs no server boot (the published library) has none.
 */

/** Why the engines in use are the ones in use, decided once at boot. */
export type EngineChoice =
  | {
      /** `LIBREDB_ENABLED_PROVIDERS` is set and not blank. */
      readonly source: "variable";
      readonly types: readonly string[];
      /** The entries no provider package on this server names, in the order given. */
      readonly unknown: readonly string[];
    }
  | { readonly source: "none" };

/**
 * The choice a list of engine ids makes among `known`, the ids the provider packages on this server name; null, the
 * variable unset or blank, narrows nothing.
 */
export function engineChoiceOf(listed: readonly string[] | null, known: ReadonlySet<string>): EngineChoice {
  if (listed === null) return { source: "none" };
  return {
    source: "variable",
    types: listed.filter((entry) => known.has(entry)),
    unknown: listed.filter((entry) => !known.has(entry)),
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
