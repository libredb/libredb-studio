/**
 * The package's function table: by engine id, then by the name the manifest states at a function slot. Qdrant's one
 * engine exports the reader of qdrantapi's text request form (`language.ts`) and its dialect's two request functions
 * (`generators.ts`): the tree click's and Generate Command's. Studio's host calls a function of the table on its
 * server, never through the record.
 */
import { qdrantSelectQuery, qdrantTableQuery } from "./generators";
import { readQdrantAgentRequest } from "./language";

export const QDRANT_FUNCTIONS = Object.freeze({
  qdrant: Object.freeze({
    qdrantAgentRequest: readQdrantAgentRequest,
    qdrantTableQuery,
    qdrantSelectQuery,
  }),
});
