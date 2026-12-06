/**
 * The driver's side of the package's lazy boundary, the one module the record reaches it by: the record imports this
 * module by one literal relative `import("./wire")` when a call needs a session, so the package's entry holds the
 * record, the manifest and the function table, and the Bolt client, neo4j-driver-lite and every read that runs on a
 * client load on the first open (build-steps.mjs, `refuseEntryClosure` and `requireDriverChunk`).
 *
 * `bolt-client.ts` and `record-values.ts` are the only modules that value-import the driver. The session, the tree, the
 * monitoring panels and the agent's read are reached by the record through this module alone.
 */
export { runNeo4jAgentRead } from "./agent-read";
export { createBoltClient } from "./bolt-client";
export { neo4jCatalog } from "./catalog";
export { readNeo4jHealth, readNeo4jPanel } from "./monitoring-panels";
export { neo4jTree } from "./objects";
export { cancelNeo4jRun, closeNeo4jSession, executeNeo4j, openNeo4jSession } from "./session";
export { neo4jStatementGate } from "./statement-gate";
