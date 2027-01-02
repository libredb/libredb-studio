/**
 * Why no choice of engines can be saved now, as Admin, Engines says it and as a save is refused. Data and type imports
 * alone, so the browser bundle holds the sentences without the server's modules.
 */
import { SERVER_STORES } from "@/lib/storage/provider-type";
import { enginesInUse, engineTotal } from "./engine-counts";
import type { EnginesAccess, EnginesAnswer } from "./engines-answer-types";

/** What keeps a choice from being saved. */
export type ReadOnlyAccess = Extract<EnginesAccess, { readonly writable: false }>;

/** The facts the sentences are written from. */
export type ReadOnlyFacts = Pick<EnginesAnswer, "rows" | "running" | "newest">;

/** The sentence of `access`. */
export function readOnlySentence(access: ReadOnlyAccess, { rows, running, newest }: ReadOnlyFacts): string {
  switch (access.reason) {
    case "variable": {
      const decides = `LIBREDB_ENABLED_PROVIDERS decides which engines are in use: ${enginesInUse(rows)} of ${engineTotal(rows)}.`;
      return access.savesWithout
        ? `${decides} To choose them here, remove it from the environment of the server and restart Studio.`
        : `${decides} To use others, change it in the environment of the server and restart Studio.`;
    }
    case "governance":
      return "Every engine is in use, because GOVERNANCE_SOURCE is set and the deployment decides what Studio does. To use fewer, set LIBREDB_ENABLED_PROVIDERS and restart Studio.";
    case "browser-storage":
      return `Every engine is in use. This server keeps connections in each person's browser, so it has no place to store a choice. Set STORAGE_PROVIDER to ${SERVER_STORES}, or name the engines in LIBREDB_ENABLED_PROVIDERS, and restart Studio.`;
    case "choice-unreadable": {
      // A copy that started with a choice goes on with it, also when its own version was damaged afterwards.
      const until =
        running.version === newest ? "the engines chosen before are" : `version ${running.version} is in use`;
      const effect =
        running.source === "stored"
          ? `so every engine is in use after the next restart; until then ${until}`
          : "so every engine is in use";
      return `Version ${newest} of the choice cannot be read, ${effect}. A newer Studio wrote it, or it was changed by hand. Go back to an earlier version below.`;
    }
  }
}
