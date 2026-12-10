/**
 * One open of a MongoDB session through the package's door (src/wire.ts) and the real driver from the workspace
 * install, for the TLS identity tests: the session is built over the connection it is handed, with the official
 * client constructor, and its connect runs once within `queryTimeout`.
 *
 * Every listener the tests dial closes a connection once the client sends application data, so an open that reaches a
 * server fails; one that does not fail is a fault of the test. The answer is the error the open failed with, which
 * names the refusal the driver's monitoring saw (a refused certificate's "Host:" sentence). The session is
 * disconnected either way, so no client outlives the call.
 */
import type { MongoConnection } from "../../src/session";
import { MongoDBSession, mongodbDriver } from "../../src/wire";

/** The pool of every open here: the legacy provider's defaults. */
const POOL = { min: 2, max: 10, idleTimeout: 30_000, acquireTimeout: 60_000 };

/** Opens a session over `connection` once, waiting at most `queryTimeout`, and answers the error the open failed with. */
export async function failedOpen(connection: MongoConnection, queryTimeout: number): Promise<Error> {
  const session = new MongoDBSession(connection, { pool: POOL, queryTimeout }, {}, mongodbDriver);
  try {
    await session.connect();
  } catch (error) {
    return error as Error;
  } finally {
    await session.disconnect();
  }
  throw new Error("expected the open to fail: every listener closes the connection after the handshake");
}
