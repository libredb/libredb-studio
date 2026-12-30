import { servedClientCatalog } from "@/lib/catalog/served-client-catalog";
import { rowsWithNonFiniteWords } from "@/lib/api/non-finite-rows";
import type { QueryResult } from "@/lib/types";

/**
 * The rows of a run's result as its routes send them, stored ones and ones read again, with what a grid needs to mask
 * them.
 *
 * NaN and the infinities go as words, as on `/api/db/query`: left to `JSON.stringify` they would read as SQL NULL in
 * the grid while the model's text said NaN.
 *
 * `maskingExemptColumns` are the columns the masking rules leave alone in these rows, as Studio grants them to the
 * engine that answered them. The browser's own copy is the open connection's, which can be another engine's. Absent for
 * an engine granted none and for a run that records no engine.
 */
export function agentResultRows(engine: string | undefined, result: QueryResult) {
  const exemption =
    servedClientCatalog().catalog.engines.find((served) => served.id === engine)?.grants.maskingExemptColumns ?? null;
  return {
    result: { ...result, rows: rowsWithNonFiniteWords(result.rows) },
    ...(exemption !== null && { maskingExemptColumns: exemption }),
  };
}
