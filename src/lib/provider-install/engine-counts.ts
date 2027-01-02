/**
 * How many engines the rows of Admin, Engines hold, in use or after a change, and what each is called: each engine once,
 * whatever number of packages names it. Type imports only, since the page counts with it in the browser and a save in
 * the server.
 */
import type { EngineOfRow, EngineRow } from "./engines-answer-types";

/** The distinct engines of `rows` that `has` holds for, in the order of the rows. */
export function enginesWhere(
  rows: readonly EngineRow[],
  has: (row: EngineRow, engine: EngineOfRow) => boolean,
): EngineOfRow[] {
  const found = new Map<string, EngineOfRow>();
  for (const row of rows) {
    for (const engine of row.engines) if (!found.has(engine.id) && has(row, engine)) found.set(engine.id, engine);
  }
  return [...found.values()];
}

/** How many engines are on this server. */
export const engineTotal = (rows: readonly EngineRow[]) => enginesWhere(rows, () => true).length;

/** How many of them this process offers. */
export const enginesInUse = (rows: readonly EngineRow[]) => enginesWhere(rows, (_row, { inUse }) => inUse).length;

/** Whether the package of a row can be used: no tick and no restart brings a refused one. */
export const canBeUsed = ({ state }: EngineRow) => state !== "refused";

/**
 * The display name of an engine of `rows`, by its id. A refused package has only the id to give, so the name is that of
 * the package that can be used where both name the engine.
 */
export function engineNames(rows: readonly EngineRow[]): (engine: string) => string {
  const inOrder = [...rows.filter((row) => !canBeUsed(row)), ...rows.filter(canBeUsed)];
  const names = new Map(inOrder.flatMap((row) => row.engines.map(({ id, name }) => [id, name] as const)));
  return (engine) => names.get(engine) ?? engine;
}
