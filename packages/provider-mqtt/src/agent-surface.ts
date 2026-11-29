/**
 * What an MQTT session opened for an agent-mode profile answers outside the read-only execute.
 *
 * Metadata only, as the agent's reads are: topic names are stored values, so no surface of an agent-mode session names
 * a topic, and payloads are values, so none reads one. The open answers a refinement that withdraws the source, the key
 * scan and the overview panel, so Studio refuses each by its own sentence before any call. What is left to the package
 * is the console's statement sent without the read-only execute and the health reading, each refused with its reason:
 * a broker publishes no size, cache, query log or session list a subscriber can read, and the editor's figures for them
 * are Studio's own, so an agent-mode session answers the reason instead of a figure filled in without asking the broker.
 */
import { MQTT_AGENT_READS } from "./agent-statement";

/** Why topic names never reach agent mode, in the words the grounding and the refusals share. */
export const MQTT_TOPICS_WITHHELD_SENTENCE =
  "Topic names are withheld from agent mode, because a topic path names the people and devices behind it, and so are payloads, user properties, correlation data, response topics and content types: no topic is listed or named to agent mode, and a read answers counts and flags only.";

/** Each surface or reading an agent-mode session does not take, with its reason. No sentence names a broker value. */
export const MQTT_AGENT_WITHHELD = {
  query: `${MQTT_AGENT_READS} ${MQTT_TOPICS_WITHHELD_SENTENCE} An MQTT connection has no query console, and agent reads go through queryReadOnly.`,
  health: `${MQTT_AGENT_READS} An MQTT broker publishes no size, cache ratio, query log or session list a subscriber can read, so no health reading is taken; this is not a reading of none.`,
} as const;
