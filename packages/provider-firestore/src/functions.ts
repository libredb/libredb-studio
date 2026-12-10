/**
 * The package's function table: by engine id, then by the name the manifest states at a function slot. Firestore's one
 * engine names the two readers of fsquery's language data (`language.ts`), the agent's request reader and the
 * confirmation reader, and its dialect's three request functions (`console/generators.ts`), the tree click's,
 * Generate Query's and Generate Count Query's, and fsquery's inventory check (`inventory-check.ts`) under
 * `inventoryCheck`, the name its `agent.request.inventoryCheck` states. Studio's host calls a function of the table on its server, never through the record.
 */
import { firestoreCountQuery, firestoreSelectQuery, firestoreTableQuery } from "./console/generators";
import { fsqueryInventoryCheck } from "./inventory-check";
import { fsqueryConfirmation, readFsqueryAgentRequest } from "./language";

export const FIRESTORE_FUNCTIONS = Object.freeze({
  firestore: Object.freeze({
    fsqueryAgentRequest: readFsqueryAgentRequest,
    fsqueryConfirmation,
    firestoreTableQuery,
    firestoreSelectQuery,
    firestoreCountQuery,
    inventoryCheck: fsqueryInventoryCheck,
  }),
});
