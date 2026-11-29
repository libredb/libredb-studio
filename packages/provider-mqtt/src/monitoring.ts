/**
 * Health and the overview panel, each drawn from the session's last read: a broker publishes no version, uptime,
 * connection limit, size, cache or statistics a subscriber can read, so the only figure is the number of topics the
 * last read saw, and every other member is "unknown" or 0, never a figure filled in without asking the broker.
 */
import type { DatabaseOverview, HealthInfo } from "@libredb/provider-sdk/calls";
import type { MqttReadOutcome } from "./session";

/** Health after a read: the topics it saw, and "unknown" for the cache a broker does not have. */
export function healthFrom(read: MqttReadOutcome): HealthInfo {
  const seen = read.topics.size;
  return {
    databaseSize: `${seen.toLocaleString("en-US")} ${seen === 1 ? "topic" : "topics"}`,
    cacheHitRatio: "unknown",
    slowQueries: [],
    activeSessions: [],
  };
}

/** The overview after a read: the protocol version, and no table or index count, since a topic is not a table. */
export function overviewFrom(read: MqttReadOutcome): DatabaseOverview {
  return {
    version: "MQTT 5.0",
    uptime: "unknown",
    maxConnections: 0,
    databaseSize: `${read.topics.size.toLocaleString("en-US")} topics seen in the last read`,
    tableCount: 0,
    indexCount: 0,
  };
}
