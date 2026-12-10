/**
 * The package's entry: the provider record over Neo4j's manifest, its implementation, which runs one read-only Cypher
 * statement per run over Bolt and the agent's reads on a session of the agent read-only profile, the driver loaded only
 * when a call needs a session (`wire.ts`), and its function table (`functions.ts`): the tree click's and Generate
 * Query's requests and the reader of Cypher's agent request.
 */
import { defineProvider } from "@libredb/provider-sdk/calls";
import manifest from "../libredb-provider.json" with { type: "json" };
import { NEO4J_FUNCTIONS } from "./functions";
import { neo4jProviderImpl } from "./provider";

export default defineProvider(manifest, neo4jProviderImpl(), NEO4J_FUNCTIONS);
