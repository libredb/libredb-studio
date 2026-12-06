/**
 * What a NETCONF session opened under a read-only policy answers outside the agent's read.
 *
 * The object tree (its containers, counts, lists and descriptions) answers names on every session and never a value,
 * and the Keys panel's levels are element names too, so both stay, and so does health, which the record answers from
 * the facts the open read. The manifest offers no other monitoring panel, so Studio's host answers every other reading
 * as not offered before the record is called. What an agent-mode session refuses with its reason are the three
 * surfaces that would pass a device's answer, or a figure the record filled in without asking, past the withheld-node
 * check: the console, a node's source or a key's raw XML, and the overview's zeros. The editor's sessions keep every
 * surface.
 */
import { NETCONF_WITHHELD_TEXT } from "./agent-withheld";

const AGENT_READS =
  "Agent mode on NETCONF reads through Studio's read-only execute, which reads the device's YANG modules before every read and withholds what they mark.";

/** Each surface an agent-mode handle does not answer, with its reason. No sentence names a value the device holds. */
export const NETCONF_AGENT_WITHHELD = {
  query: `${AGENT_READS} The console reads any path and answers every value, the withheld nodes included, so it is refused on an agent-mode handle. ${NETCONF_WITHHELD_TEXT}`,
  source: `${AGENT_READS} A node's source and a key's raw XML are answered as the device sent them, past that check, so neither is read on an agent-mode handle.`,
  overview: `${AGENT_READS} The overview's connection, table and index figures are not figures a NETCONF device reports, so no overview is taken; this is not a reading of none.`,
} as const;
