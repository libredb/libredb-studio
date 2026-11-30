/**
 * The bundled catalog's fence tags: `clientFenceTags` of the browser's copy of the bundled client catalog, the one
 * GET /api/engines answers with nothing installed. Every shipped type id names itself and every bundled alias names its
 * engine, which is what the fence tag readers answered before they read a catalog's map.
 */
import type { PlanDraftConnection } from "@/lib/agent/plan-draft";
import { clientFenceTags } from "@/lib/catalog/client-fence-tags";
import { servedEngineRecord } from "@/lib/db/server-catalog";
import type { FenceTags } from "@/lib/sql/fence-tags";
import type { DatabaseType } from "@/lib/types";
import { bundledClientCatalog } from "./engine-catalog";

/** The bundled catalog's fence tags. */
export const BUNDLED_FENCE_TAGS: FenceTags = clientFenceTags(bundledClientCatalog());

/**
 * The connection a plan draft reader is handed for bundled engine `id`: the engine's id and the grammar its record reads
 * statements under, as `readServedPlanStatement` hands it.
 *
 * @throws {Error} Naming the engine, for a record that holds no grammar.
 */
export function bundledDraftConnection(id: DatabaseType): PlanDraftConnection {
  const grammar = servedEngineRecord(id).statementGrammar;
  if (grammar === null) throw new Error(`the bundled record of ${id} holds no statement grammar`);
  return { engine: id, grammar };
}
