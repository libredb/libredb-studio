/**
 * etcd's Tables cards: describe "a provider that declares what its list holds" > "etcd's Tables cards render under its
 * tableStatsCaption, titled Listed", moved out of the shared test tests/components/monitoring/TablesTab.test.tsx with
 * its title, describe path, inputs, assertions and comment kept. The parts of that file the case reads are copied as
 * it writes them: its three side-effect imports, `makeData`, and the describe's `afterEach(cleanup)`. The rules over
 * every engine stay in the shared file on planted labels and rows: the caption and the "Listed" count are held by
 * describe "a provider that declares what its list holds" > "renders the caption, and counts the rows it lists rather
 * than the database's tables", and the unknown size by describe "tables that carry no per-table bytes" > "the Size card
 * says N/A rather than summing the placeholder to 0 B". etcd's switch removes tests/unit/db/etcd/ whole and names each
 * title here in its case table.
 */
import "../../../setup-dom";
import "../../../helpers/mock-sonner";
import "../../../helpers/mock-navigation";

import React from "react";
import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, render } from "@testing-library/react";
import { TablesTab } from "@/components/monitoring/tabs/TablesTab";
import { EtcdProvider } from "@/lib/db/providers/keyvalue/etcd/index";
import { toTableStats } from "@/lib/db/providers/keyvalue/etcd/monitoring";
import type { MonitoringData } from "@/lib/db/types";
import { censusConnection } from "../../../helpers/census-connection";

function makeData(): MonitoringData {
  return {
    timestamp: new Date("2026-02-15T12:00:00Z"),
    overview: {
      version: "16.3",
      uptime: "1s",
      activeConnections: 3,
      maxConnections: 100,
      databaseSize: "1 GB",
      databaseSizeBytes: 1024 * 1024 * 1024,
      tableCount: 2,
      indexCount: 2,
    },
    performance: {
      queriesPerSecond: 12,
      avgQueryTime: 7,
      cacheHitRatio: 98,
      cpuUsage: 15,
      memoryUsage: 40,
      memoryTotal: 100,
      memoryUsed: 40,
      diskUsage: 33,
      diskTotal: 100,
      diskUsed: 33,
      swapUsage: 0,
      loadAverage: [0.2, 0.3, 0.4],
      networkRx: 1,
      networkTx: 2,
      transactionsPerSecond: 8,
      commitsPerSecond: 7,
      rollbacksPerSecond: 1,
      tempFilesPerSecond: 0,
      deadlocksPerSecond: 0,
      replicationLag: 0,
      checkpointWriteTime: 0,
    },
    slowQueries: [],
    activeSessions: [],
    tables: [
      {
        schemaName: "public",
        tableName: "users",
        rowCount: 1200,
        deadRowCount: 10,
        tableSize: "100 MB",
        tableSizeBytes: 104857600,
        indexSize: "20 MB",
        indexSizeBytes: 20971520,
        totalSize: "120 MB",
        totalSizeBytes: 125829120,
        bloatRatio: 5,
        lastVacuum: new Date("2026-02-01T00:00:00Z"),
      },
      {
        schemaName: "public",
        tableName: "events",
        rowCount: 500000,
        deadRowCount: 30000,
        tableSize: "600 MB",
        tableSizeBytes: 629145600,
        indexSize: "100 MB",
        indexSizeBytes: 104857600,
        totalSize: "700 MB",
        totalSizeBytes: 734003200,
        bloatRatio: 25,
      },
    ],
  } as unknown as MonitoringData;
}

describe("a provider that declares what its list holds", () => {
  afterEach(() => {
    cleanup();
  });

  // etcd spec 7.1 and 6.3: the rows are the key-prefix groups, and a key in no group is counted in the
  // Overview alone, so the cards count the groups listed, under etcd's caption. The labels and the
  // capabilities are the ones the provider answers /api/db/provider-meta with, read unconnected.
  test("etcd's Tables cards render under its tableStatsCaption, titled Listed", () => {
    const etcd = new EtcdProvider(censusConnection("etcd"));
    const base = makeData();
    const data = {
      ...base,
      overview: { ...base.overview, tableCount: 7 },
      tables: toTableStats([
        { group: "/apisix/routes/*", count: "2" },
        { group: "/config/app/*", count: "3" },
      ]),
    } as MonitoringData;
    const { getByTestId, queryByText } = render(
      <TablesTab
        data={data}
        loading={false}
        onRunMaintenance={mock(async () => true)}
        capabilities={etcd.getCapabilities()}
        labels={etcd.getLabels()}
      />,
    );

    expect(getByTestId("tables-list-scope").textContent).toBe(
      "The key-prefix groups; a key in no group is counted in the Overview and not here",
    );
    expect(queryByText("Listed")).not.toBeNull();
    expect(queryByText("Tables")).toBeNull();
    // Two groups listed, five keys between them: never the Overview's seven, which count the ungrouped keys too.
    expect(getByTestId("tables-stat-count").textContent).toBe("2");
    expect(queryByText("5 rows")).not.toBeNull();
    // No RPC reports a group's bytes, so the size is unknown rather than a sum of zeros.
    expect(getByTestId("tables-stat-size").textContent).toBe("N/A");
  });
});
