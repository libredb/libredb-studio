/**
 * The child tests/integration/tunnel-tls-identity.test.ts starts with `NODE_EXTRA_CA_CERTS` naming its run-time
 * authority, which the runtime reads only when it starts, so the mode that verifies against the runtime's own store
 * (verify-system) meets that authority. It opens one session (`failedOpen`) over the connection it is handed and
 * prints the error's message as one line of JSON.
 *
 * Usage: bun tls-trust-child.ts '<JSON of the connection>'
 */
import type { MongoConnection } from "../../src/session";
import { failedOpen } from "./tls-dial";

/** The three seconds the child's open waits for a server, as the parent's opens do. */
const OPEN_MS = 3_000;

/** What the parent hands the child: the connection its one open is made over. */
export type TrustChildConnection = MongoConnection;

const connection = JSON.parse(process.argv[2] ?? "{}") as TrustChildConnection;
const error = await failedOpen(connection, OPEN_MS);
console.log(JSON.stringify({ message: error.message }));
