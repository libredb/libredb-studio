/**
 * The bundled catalog's fence tags: `clientFenceTags` of the browser's copy of the bundled client catalog, the one
 * GET /api/engines answers with nothing installed. Every shipped type id names itself and every bundled alias names its
 * engine, which is what the fence tag readers answered before they read a catalog's map.
 */
import { clientFenceTags } from "@/lib/catalog/client-fence-tags";
import type { FenceTags } from "@/lib/sql/fence-tags";
import { bundledClientCatalog } from "./engine-catalog";

/** The bundled catalog's fence tags. */
export const BUNDLED_FENCE_TAGS: FenceTags = clientFenceTags(bundledClientCatalog());
