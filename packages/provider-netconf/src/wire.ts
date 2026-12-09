/**
 * The only module the record reaches the driver through, by one literal relative `import("./wire")` when a session
 * opens, so esbuild writes this module and everything only it reaches, ssh2 and the dial among them, into a chunk of
 * its own, and importing the entry loads no driver (build-steps.mjs holds it).
 *
 * It binds the composition root to the node port, the only importer of ssh2 and `node:net`, and to the package's XML
 * reader.
 */
import { createNetconfAgentClient, type NetconfAgentClient } from "./agent-client";
import type { NetconfConnection } from "./connection-options";
import { nodeSocketPort, nodeSshPort } from "./node-ports";
import { type OpenCall, openNetconfReader, openNetconfSession } from "./open";
import { netconfXmlPort } from "./xml";

/** One session over a real socket and a real SSH handshake, nothing read on it. */
export function openSession(connection: NetconfConnection, call: OpenCall): ReturnType<typeof openNetconfSession> {
  return openNetconfSession(connection, call, { ssh: nodeSshPort, socket: nodeSocketPort });
}

/**
 * The console's reader over a real socket and a real SSH handshake, the device's YANG library read once, with whether
 * its session has ended.
 */
export function openReader(connection: NetconfConnection, call: OpenCall): ReturnType<typeof openNetconfReader> {
  return openNetconfReader(connection, call, { ssh: nodeSshPort, socket: nodeSocketPort }, netconfXmlPort);
}

/**
 * One agent read's own session over a real socket and a real SSH handshake, and the agent's closed client over it,
 * every request of it on the call the read serves.
 */
export async function openAgent(connection: NetconfConnection, call: OpenCall): Promise<NetconfAgentClient> {
  const { session } = await openSession(connection, call);
  return createNetconfAgentClient(session, netconfXmlPort, call.time);
}
