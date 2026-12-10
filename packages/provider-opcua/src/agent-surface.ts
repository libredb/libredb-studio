/**
 * What an OPC UA session opened under a read-only policy answers outside the read-only execute, the agent's read.
 *
 * Every reading below would answer, on an agent-mode session, either with a figure the package fills in without asking
 * the server (an empty session list, a size of "unknown", a zero table count) or through a session held open, which
 * reads any node beyond the connection's read roots. So each answers its reason instead, and the model is told what it
 * was not shown rather than reading an absence as the server's own answer. The console, the Source document and the
 * Keys panel, which read any node, are refused. The editor's sessions keep every surface. The table holds a sentence for
 * each call the manifest offers (health, the console, the Source document and the Keys panel's reads, and the overview
 * panel); a reading the manifest offers no call for is never asked of the package, so it holds no sentence here.
 */

const AGENT_READS =
  'Agent mode on OPC UA reads the server through run_read_query alone, one session per read: {"read": [...]} for current values with their engineering units, {"history": "..."} for one node\'s raw history, and {"browse": "<node id>"} for one level beneath the read roots, which {"browse": "i=85"} lists.';

/** Each reading an agent-mode session does not take, with its reason. No sentence names a value the server holds. */
export const OPCUA_AGENT_WITHHELD = {
  query: `${AGENT_READS} The console reads beyond this connection's read roots, and holds the connection's session open, so it is refused on an agent-mode handle.`,
  keys: `${AGENT_READS} The Keys panel's level reads browse beyond this connection's read roots, so they are refused on an agent-mode handle; browse a level with run_read_query.`,
  overview: `${AGENT_READS} An OPC UA server reports no size, table count or index count, so no overview is taken; its product, version, state and start time are Server.ServerStatus (i=2256), read with run_read_query where an operator declared it a read root.`,
  health: `${AGENT_READS} An OPC UA server reports no database size, cache ratio or query log, and its session list is never read by agent mode, so no health reading is taken; this is not a reading of none.`,
} as const;
