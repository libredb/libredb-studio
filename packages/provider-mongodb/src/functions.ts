/**
 * The package's function table: by engine id, then by the name the manifest states at a function slot. MongoDB's one
 * engine exports its command redaction reader (`redaction.ts`) under `redactionReader`, the name its
 * `sqlText.redaction.reader` and its granted redaction state, and mongo's two readers under the names its statement
 * language data states: the confirmation reader (`confirmation.ts`) under `mongoConfirmation`, and the agent request
 * reader (`agent-request.ts`) under `mongoAgentRequest`; and the dialect's request functions, the tree click under
 * `mongodbTable`, Generate Query under `mongodbSelect` and Generate Count Query under `mongodbCount` (`generators.ts`),
 * and Generate Test Data under `mongodbInsert` (`test-data.ts`);
 * and its paste reader (`paste.ts`) under `pasteReader`, the name its `connection.connectionString.paste.reader`
 * states; and the check of mongo's recommendation card (`card.ts`) under `mongoIndexCardCheck`, the name its
 * `agent.card.check` states; and its container discovery function (`discovery.ts`) under `discoveredConnection`, the
 * name its `discovery.connection` states; and its inventory check (`inventory-check.ts`) under `inventoryCheck`, the
 * name its `agent.request.inventoryCheck` states; and its resource discovery function (`resource-discovery.ts`) under
 * `resourceConnection`, the name its `resourceDiscovery.connection` states. The SDK refuses a table holding a name the manifest states at no slot.
 * Studio's host calls a function of the table on its server, never through the record.
 */
import { readMongoAgentRequest } from "./agent-request";
import { mongoIndexCardCheck } from "./card";
import { mongoConfirmation } from "./confirmation";
import { discoveredConnection } from "./discovery";
import { mongodbCount, mongodbSelect, mongodbTable } from "./generators";
import { mongoInventoryCheck } from "./inventory-check";
import { pasteReader } from "./paste";
import { redactMongoCommand } from "./redaction";
import { resourceConnection } from "./resource-discovery";
import { mongodbInsert } from "./test-data";

export const MONGODB_FUNCTIONS = Object.freeze({
  mongodb: Object.freeze({
    redactionReader: redactMongoCommand,
    mongoConfirmation,
    mongoAgentRequest: readMongoAgentRequest,
    mongodbTable,
    mongodbSelect,
    pasteReader,
    mongoIndexCardCheck,
    mongodbCount,
    mongodbInsert,
    discoveredConnection,
    inventoryCheck: mongoInventoryCheck,
    resourceConnection,
  }),
});
