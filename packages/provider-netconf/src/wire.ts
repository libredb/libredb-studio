/**
 * The only module the record reaches the driver through, by one literal relative `import("./wire")` when a session
 * opens, so esbuild writes this module and everything only it reaches, ssh2 and the dial among them, into a chunk of
 * its own, and importing the entry loads no driver (build-steps.mjs holds it).
 *
 * It binds the composition root to the node port, the only importer of ssh2 and `node:net`, and to the package's XML
 * reader.
 */
import type { NetconfConnection } from "./connection-options";
import { nodeSocketPort, nodeSshPort } from "./node-ports";
import { type OpenCall, openNetconfReader, openNetconfSession } from "./open";
import { netconfXmlPort } from "./xml";

/** One session over a real socket and a real SSH handshake, nothing read on it. */
export function openSession(connection: NetconfConnection, call: OpenCall): ReturnType<typeof openNetconfSession> {
  return openNetconfSession(connection, call, { ssh: nodeSshPort, socket: nodeSocketPort });
}

/** The console's reader over a real socket and a real SSH handshake, the device's YANG library read once. */
export function openReader(connection: NetconfConnection, call: OpenCall): ReturnType<typeof openNetconfReader> {
  return openNetconfReader(connection, call, { ssh: nodeSshPort, socket: nodeSocketPort }, netconfXmlPort);
}
