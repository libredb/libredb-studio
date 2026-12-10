/**
 * What an SNMP session opened under a read-only policy answers outside the agent's read.
 *
 * The object tree is the bundled catalog on every session, and it sends nothing. On an agent-mode session an object
 * inside a withheld subtree is left out of it and refused by name with its reason: of the bundled modules, only
 * HOST-RESOURCES-MIB defines one, `hrSWRun`'s table and scalar group, so the inventory offers no read the reader
 * withholds. Health is the console's own Get of `sysDescr.0` and `sysUpTime.0`, the same read an agent may send. The
 * overview, whose connection and size figures the record fills in without asking the agent, answers its reason
 * instead, so the model is told what it was not shown rather than reading an absence as the device's own answer; the
 * console, which reads any subtree, is refused. The editor's sessions keep every surface. The manifest offers no other
 * monitoring panel, so Studio's host answers every other reading as not offered before the record is called.
 */

const AGENT_READS =
  "Agent mode on SNMP reads the agent with get, next, walk and table, and the object tree from the bundled MIB modules, which send nothing.";

/** Each reading an agent-mode session does not take, with its reason. No sentence names a value the agent holds. */
export const SNMP_AGENT_WITHHELD = {
  query: `${AGENT_READS} The console reads any subtree, the withheld security modules included, so it is refused on an agent-mode session; agent mode reads through Studio's read-only execute.`,
  overview: `${AGENT_READS} The overview's connection and size figures are not figures an SNMP agent reports, so no overview is taken.`,
} as const;
