/**
 * The package's function table: by engine id, then by the name the manifest states at a function slot. Qdrant's one
 * engine exports the reader of qdrantapi's text request form (`language.ts`). Studio's host calls a function of the
 * table on its server, never through the record.
 */
import { readQdrantAgentRequest } from "./language";

export const QDRANT_FUNCTIONS = Object.freeze({
  qdrant: Object.freeze({
    qdrantAgentRequest: readQdrantAgentRequest,
  }),
});
