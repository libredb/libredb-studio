/**
 * The package's function table: by engine id, then by the name the manifest states at a function slot. Milvus's one
 * engine exports the reader of milvusrpc's text request form (`language.ts`) and its dialect's two request functions
 * (`generators.ts`): the tree click's and Generate Command's. Studio's host calls a function of the table on its
 * server, never through the record.
 */
import { milvusSelectQuery, milvusTableQuery } from "./generators";
import { readMilvusAgentRequest } from "./language";

export const MILVUS_FUNCTIONS = Object.freeze({
  milvus: Object.freeze({
    milvusAgentRequest: readMilvusAgentRequest,
    milvusTableQuery,
    milvusSelectQuery,
  }),
});
