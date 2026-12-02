/**
 * The package's function table: by engine id, then by the name the manifest states at a function slot. Weaviate's one
 * engine exports the reader of weaviateapi's text request form (`language.ts`) and its dialect's two request functions
 * (`generators.ts`): the tree click's and Generate Request's. Studio's host calls a function of the table on its server,
 * never through the record.
 */
import { weaviateSelectQuery, weaviateTableQuery } from "./generators";
import { readWeaviateAgentRequest } from "./language";

export const WEAVIATE_FUNCTIONS = Object.freeze({
  weaviate: Object.freeze({
    weaviateAgentRequest: readWeaviateAgentRequest,
    weaviateTableQuery,
    weaviateSelectQuery,
  }),
});
