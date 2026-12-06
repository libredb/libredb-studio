/**
 * The driver's side of the package's lazy boundary, the one module the record reaches it by: the record imports this
 * module by one literal relative `import("./wire")` when a call needs a connection, so the package's entry holds the
 * record, the manifest and the function table, and the session, the agent's reads and proof, the Extended JSON reader
 * and the driver load on the first open (build-steps.mjs, `refuseEntryClosure` and `requireDriverChunk`).
 *
 * It hands the record the session class and the real driver's client constructor (`mongodbDriver`), which the session
 * builds every client with unless a test hands its own.
 */
import { MongoClient } from "mongodb";
import type { MongoDriver } from "./session";

export { MongoDBSession } from "./session";

/** The official driver's client constructor, the driver every session of the package is built on. */
export const mongodbDriver: MongoDriver = { MongoClient };
