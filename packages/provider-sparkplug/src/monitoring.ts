/**
 * Health and the overview panel, each drawn from the session's last read: a broker publishes no version, uptime,
 * connection limit, size, cache or statistics a subscriber can read, so the only figures are the counts of what the
 * last read saw, and every other member is "unknown" or 0, never a figure filled in without asking the broker.
 */
import type { DatabaseOverview, HealthInfo } from "@libredb/provider-sdk/calls";
import type { SparkplugReadOutcome } from "./read";

/** Health after a read: the edge nodes and devices it saw, and "unknown" for the cache a broker does not have. */
export function healthFrom(read: SparkplugReadOutcome): HealthInfo {
  const summary = read.state.summary();
  return {
    databaseSize: `${summary.edgeNodes} edge nodes and ${summary.devices} devices seen in the last read`,
    // A broker has no cache a client can read, and saying so is the honest value.
    cacheHitRatio: "unknown",
    slowQueries: [],
    activeSessions: [],
  };
}

/** The overview after a read: the payload convention this provider decodes, and no table or index count. */
export function overviewFrom(read: SparkplugReadOutcome): DatabaseOverview {
  const summary = read.state.summary();
  return {
    // The payload convention this provider decodes, not a broker version: a broker publishes none
    // a subscriber can read.
    version: "Sparkplug B, specification 3.0.0",
    uptime: "unknown",
    maxConnections: 0,
    databaseSize:
      `${summary.edgeNodes} edge nodes, ${summary.devices} devices, ` +
      `${summary.birthsStored} stored and ${summary.birthsLive} live birth certificates`,
    // A group is not a table and an edge node is not a table, so counting them here would be a
    // different number wearing the word "table".
    tableCount: 0,
    indexCount: 0,
  };
}
