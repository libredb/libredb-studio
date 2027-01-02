/**
 * How many engines the rows of Admin, Engines hold, in use or after a change: each engine once, whatever number of
 * packages names it. Type imports only, since the page counts with it in the browser and a save in the server.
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
