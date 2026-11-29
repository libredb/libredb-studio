/**
 * What a Sparkplug B session opened for an agent-mode profile answers outside the read-only execute.
 *
 * Metadata only, as the agent's reads are: group, edge node, device and host application ids are stored values, so no
 * surface of an agent-mode session names one, and metric names, values, properties and the stored certificates are
 * values, so none reads one. The open answers a refinement that withdraws the source and the overview panel, so Studio
 * refuses each by its own sentence before any call. The tree stays offered and answers no container and no object, its
 * top-level listing with the reason nothing is listed; describing an object is refused with its reason. What is left
 * to the package is the console's request sent without the read-only execute and the health reading, each refused with
 * its reason: a broker publishes no size, cache, query log or session list a subscriber can read, and the editor's
 * figures for them are Studio's own or counts of the last read's tree, so an agent-mode session answers the reason
 * instead.
 */
import { SPARKPLUG_AGENT_READS } from "./agent-statement";

/** Why ids never reach agent mode, in the words the grounding and the refusals share. */
export const SPARKPLUG_IDS_WITHHELD_SENTENCE =
  "Group, edge node, device and host application ids are withheld from agent mode, because they name the plants, machines and people behind them, and so are metric names, metric values, properties, datasets, templates, aliases and the birth certificates a broker stores: no id is listed or named to agent mode, and a read answers counts and flags only.";

/** Each surface or reading an agent-mode session does not take, with its reason. No sentence names a broker value. */
export const SPARKPLUG_AGENT_WITHHELD = {
  query: `${SPARKPLUG_AGENT_READS} ${SPARKPLUG_IDS_WITHHELD_SENTENCE} The console's request reads metric values, so it is refused on an agent-mode session, whose reads are the read-only execute's.`,
  /**
   * Why an agent-mode session's tree lists nothing, the top-level listing's `needsConfiguration`: it completes the
   * grounding's "could be listed:", so it ends with no full stop.
   */
  inventory:
    "Sparkplug has no command that lists groups, edge nodes or devices, and their ids are withheld from agent mode, so an agent-mode session lists none of them: a read names a group, edge node or device in full, as the question writes it",
  tree: `${SPARKPLUG_IDS_WITHHELD_SENTENCE} The tree lists groups, edge nodes, devices and metrics by id and name, so on an agent-mode session it answers no container and no object, and describing one is refused. ${SPARKPLUG_AGENT_READS}`,
  health: `${SPARKPLUG_AGENT_READS} A broker publishes no size, cache ratio, query log or session list a subscriber can read, so no health reading is taken; this is not a reading of none.`,
} as const;
