/**
 * The package's function table: by engine id, then by the name the manifest states at a function slot. Neo4j's one
 * engine exports the two requests the tree click and Generate Query write (`generators.ts`), named at the dialect
 * row's request function slots, and the reader of Cypher's text request form (`language.ts`). Studio's host calls a
 * function of the table on its server, never through the record.
 */
import { cypherSelectQuery, cypherTableQuery } from "./generators";
import { readCypherAgentRequest } from "./language";

export const NEO4J_FUNCTIONS = Object.freeze({
  neo4j: Object.freeze({
    cypherTableQuery,
    cypherSelectQuery,
    cypherAgentRequest: readCypherAgentRequest,
  }),
});
