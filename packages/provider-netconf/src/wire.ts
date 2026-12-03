/**
 * The only module the record reaches the driver through, by one literal relative `import("./wire")` when a session
 * opens, so esbuild writes this module and everything only it reaches, ssh2 and the dial among them, into a chunk of
 * its own, and importing the entry loads no driver (build-steps.mjs holds it).
 *
 * It binds the composition root to the node port, the only importer of ssh2 and `node:net`.
 */
import type { NetconfConnection } from "./connection-options";
import { nodeSocketPort, nodeSshPort } from "./node-ports";
import { type OpenCall, openNetconfSession } from "./open";

/** One session over a real socket and a real SSH handshake, nothing read on it. */
export function openSession(connection: NetconfConnection, call: OpenCall): ReturnType<typeof openNetconfSession> {
  return openNetconfSession(connection, call, { ssh: nodeSshPort, socket: nodeSocketPort });
}
