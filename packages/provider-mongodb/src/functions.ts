/**
 * The package's function table: by engine id, then by the name the manifest states at a function slot. MongoDB's one
 * engine exports its command redaction reader (`redaction.ts`) under `redactionReader`, the name its
 * `sqlText.redaction.reader` and its granted redaction state, and mongo's two readers under the names its statement
 * language data states: the confirmation reader (`confirmation.ts`) under `mongoConfirmation`, and the agent request
 * reader (`agent-request.ts`) under `mongoAgentRequest`; and the dialect's request functions (`generators.ts`), the
 * tree click under `mongodbTable` and Generate Query under `mongodbSelect`. The SDK refuses a table holding a name the
 * manifest states at no slot. Studio's host calls a function of the table on its server, never through the record.
 */
import { readMongoAgentRequest } from "./agent-request";
import { mongoConfirmation } from "./confirmation";
import { mongodbSelect, mongodbTable } from "./generators";
import { redactMongoCommand } from "./redaction";

export const MONGODB_FUNCTIONS = Object.freeze({
  mongodb: Object.freeze({
    redactionReader: redactMongoCommand,
    mongoConfirmation,
    mongoAgentRequest: readMongoAgentRequest,
    mongodbTable,
    mongodbSelect,
  }),
});
