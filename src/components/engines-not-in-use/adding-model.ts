import { changeAtRestart, isInSaved } from "@/components/admin/engines/engines-model";
import { engineNames } from "@/lib/provider-install/engine-counts";
import type { EngineNotInUse } from "@/lib/catalog/client-catalog";
import type { EnginesAnswer } from "@/lib/provider-install/engines-answer-types";

/** What the server says of an engine the page's catalog lists as not in use. */
export type UnusedLine =
  /** Saved as in use with the engines `names` of its package, and waiting for the restart. */
  | { readonly kind: "waits"; readonly names: readonly string[] }
  /** In use since the page was read. */
  | { readonly kind: "running" }
  | { readonly kind: "addable"; readonly package: string }
  /** Nothing can be done for it here: the choice is read-only, or this server has no such package. */
  | { readonly kind: "none" };

export function lineOf(answer: EnginesAnswer, engine: string): UnusedLine {
  const row = answer.rows.find(({ state, engines }) => state !== "refused" && engines.some(({ id }) => id === engine));
  if (row === undefined) return { kind: "none" };
  if (row.engines.some(({ id, inUse }) => id === engine && inUse)) return { kind: "running" };
  if (!answer.access.writable) return { kind: "none" };
  if (!isInSaved(answer, row)) return { kind: "addable", package: row.package };
  return { kind: "waits", names: row.engines.filter(({ inUse }) => !inUse).map(({ name }) => name) };
}

/** The names of those of `unused`, the engines the page's catalog lists as not in use, that the server uses by now. */
export const inUseByNow = (answer: EnginesAnswer, unused: readonly EngineNotInUse[]): string[] =>
  unused.filter(({ id }) => lineOf(answer, id).kind === "running").map(({ name }) => name);

/** What the next restart of this server takes out of use, by name, and the connections it stops with them. */
export interface RestartStops {
  readonly goes: readonly string[];
  /** `owner` is null for one of the operator's. */
  readonly connections: readonly { readonly name: string; readonly owner: string | null }[];
}

export function restartStops(answer: EnginesAnswer): RestartStops {
  const { goes } = changeAtRestart(answer);
  const { stored, seeded } = answer.connections;
  const stops = ({ engine }: { readonly engine: string }) => goes.includes(engine);
  return {
    goes: goes.map(engineNames(answer.rows)),
    connections: [
      ...stored.filter(stops).map(({ name, id, owner }) => ({ name: name ?? id ?? "Without a name", owner })),
      ...seeded.filter(stops).map(({ name }) => ({ name, owner: null })),
    ],
  };
}
