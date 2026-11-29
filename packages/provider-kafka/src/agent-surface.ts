/**
 * What a Kafka session opened under a read-only policy answers outside the read-only execute: the object tree the
 * grounding walk and MCP `inspect_schema` read, and health. Every read here goes through the agent's client
 * (`KafkaAgentReadClient`), which holds the Metadata and ListOffsets reads alone.
 *
 * Metadata only, as the agent's reads are: topics are listed by name and status and described by the agent read's
 * columns, never a record cell; a broker is named by its node id, never its advertised host and port; consumer groups,
 * topic and broker configs and log directories are not read, and each kind or figure that needs one is answered by
 * its reason, never by an empty answer or a zero, so the model is told what it was not shown rather than reading an
 * absence as the broker's own answer. The source and the panels are not offered on such a session at all (the open's
 * refinement in `provider.ts`), and Studio holds every tree request to the manifest's object model before the call, so
 * a container or an undeclared kind never reaches these functions. A session opened under the editor's policy keeps
 * every surface.
 */
import type { DatabaseObject, HealthInfo, KindCount } from "@libredb/provider-sdk/calls";
import type { KafkaAgentReadClient } from "./client";
import { thrownFailure } from "./errors";
import { KAFKA_OBJECT_KINDS, listTopicObjects, TOPIC_CAP_SENTENCE } from "./objects";

const AGENT_READS =
  "Agent mode on Kafka reads metadata only, through the Metadata and ListOffsets requests: topic names, partitions, broker node ids and racks, the cluster id, and each partition's earliest and end offsets.";

/** Each kind or figure an agent-mode session does not read, with its reason. No sentence names a broker value. */
export const KAFKA_AGENT_WITHHELD = {
  groups: `${AGENT_READS} Consumer groups (their ids, members, client ids and hosts, committed offsets and lag) are not read in agent mode, so none is listed or counted.`,
  logDirs: `${AGENT_READS} The size on disk is read from the brokers' log directories, which agent mode does not read, so it is not reported.`,
  query: `${AGENT_READS} A record's key, value, headers and timestamp are stored values, so the editor's read request, which fetches records, is refused on a session opened for agent mode; agent mode reads through its read-only statement session.`,
} as const;

/** The refusal of a kind an agent-mode session does not read, as the read's failure. */
const refusal = (sentence: string) => thrownFailure({ kind: "query", message: sentence });

/** The live brokers, named by node id alone. */
async function brokerObjects(client: KafkaAgentReadClient): Promise<DatabaseObject[]> {
  const { brokers } = await client.metadata([]);
  return [...brokers]
    .sort((a, b) => a.nodeId - b.nodeId)
    .map((b) => ({ path: [String(b.nodeId)], name: String(b.nodeId), kind: "broker" }));
}

/**
 * One kind's listing on an agent-mode session; a consumer group is refused with its reason. A topic is described by the
 * agent read's columns (`KAFKA_AGENT_TOPIC_COLUMNS`), which `provider.ts` hands the editor's describe functions.
 */
export async function agentListObjects(client: KafkaAgentReadClient, kind: string): Promise<DatabaseObject[]> {
  switch (kind) {
    case "topic":
      return (await listTopicObjects(client)).rows;
    case "broker":
      return brokerObjects(client);
    case "consumer_group":
      throw refusal(KAFKA_AGENT_WITHHELD.groups);
    default:
      // Studio holds a listing to the manifest's object model before the call, so another kind is a defect.
      throw new Error(`Kafka declares no object kind ${JSON.stringify(kind)}`);
  }
}

/**
 * Every kind's count on an agent-mode session: topics and brokers as their listings, and the consumer groups by the
 * reason they are withheld, which the grounding walk carries to the model since the kind declares `countIsListing`.
 */
export async function agentCountObjects(client: KafkaAgentReadClient): Promise<Record<string, KindCount>> {
  const topics = await listTopicObjects(client);
  const brokers = await brokerObjects(client);
  const counts: Record<string, KindCount> = {
    topic: topics.capped
      ? { count: topics.rows.length, sampledFrom: TOPIC_CAP_SENTENCE }
      : { count: topics.rows.length },
    consumer_group: { unavailable: KAFKA_AGENT_WITHHELD.groups },
    broker: { count: brokers.length },
  };
  // In the declared order, so a reader walks the kinds as the editor's session answers them.
  return Object.fromEntries(KAFKA_OBJECT_KINDS.map((kind) => [kind.id, counts[kind.id]]));
}

/**
 * Health on an agent-mode session: one forced Metadata read proves a broker answers, and the size on disk, which needs
 * the log directories, is its reason rather than a figure.
 */
export async function agentHealth(client: KafkaAgentReadClient): Promise<HealthInfo> {
  await client.metadata([]);
  return { databaseSize: KAFKA_AGENT_WITHHELD.logDirs, cacheHitRatio: "N/A", slowQueries: [], activeSessions: [] };
}
