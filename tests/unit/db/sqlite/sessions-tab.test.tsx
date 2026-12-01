/**
 * The sessions tab's Terminate button on SQLite's declaration: SQLite's cases moved out of the shared test
 * tests/components/monitoring/SessionsTab.test.tsx, each with its title, describe path, inputs and assertions kept, the
 * capabilities read from SQLite's provider and the monitoring data built as that file builds it. The tab's rules over
 * every engine stay in that file, where other engines that declare no kill keep the case. SQLite's switch removes
 * tests/unit/db/sqlite/ whole and names each title here in its case table.
 */
import "../../../setup-dom";
import "../../../helpers/mock-sonner";
import "../../../helpers/mock-navigation";

import { afterEach, describe, expect, mock, test } from "bun:test";
import React from "react";
import { cleanup, render } from "@testing-library/react";
import { SessionsTab } from "@/components/monitoring/tabs/SessionsTab";
import type { MonitoringData, ProviderCapabilities } from "@/lib/db/types";
import { SQLiteProvider } from "@/lib/db/providers/sql/sqlite";

mock.module("@/components/ui/tooltip", () => ({
  TooltipProvider: ({ children }: { children: React.ReactNode }) => React.createElement("div", {}, children),
  Tooltip: ({ children }: { children: React.ReactNode }) => React.createElement("div", {}, children),
  TooltipTrigger: ({ children }: { children: React.ReactNode }) => React.createElement("div", {}, children),
  TooltipContent: ({ children }: { children: React.ReactNode }) => React.createElement("div", {}, children),
}));

// SQLite's own declaration, read from its provider rather than written here (#1424).
const config = { name: "t", host: "localhost", port: 1, database: "app", createdAt: new Date(0) };
const sqliteCaps = new SQLiteProvider({
  ...config,
  id: "sqlite",
  type: "sqlite",
  database: ":memory:",
}).getCapabilities();
const enginesWithoutKill: [string, ProviderCapabilities][] = [["SQLite", sqliteCaps]];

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
      tableCount: 0,
      indexCount: 0,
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
    activeSessions: [
      {
        pid: 101,
        user: "admin",
        database: "db",
        state: "active",
        query: "SELECT * FROM users",
        duration: "1.2s",
        durationMs: 1200,
      },
      {
        pid: 202,
        user: "app",
        database: "db",
        state: "idle in transaction",
        query: "UPDATE users SET active = true",
        duration: "65s",
        durationMs: 65000,
        waitEventType: "Lock",
      },
    ],
  } as unknown as MonitoringData;
}

// The route refuses `kill` wherever the provider does not declare it, so the button is drawn only where it can
// work: for an admin, on an engine that declares `kill`, on a row the engine can end (#1424).
describe("Terminate is offered only where the server accepts it", () => {
  afterEach(() => {
    cleanup();
  });

  const terminateLabels = (capabilities: ProviderCapabilities | undefined, data: MonitoringData = makeData()) =>
    render(
      <SessionsTab
        data={data}
        loading={false}
        onKillSession={mock(async () => true)}
        isAdmin
        capabilities={capabilities}
      />,
    )
      .queryAllByRole("button", { name: /^Terminate session/ })
      .map((button) => button.getAttribute("aria-label"));

  for (const [engine, capabilities] of enginesWithoutKill) {
    test(`${engine} declares no kill, so no row gets one`, () => {
      expect(capabilities.maintenanceOperations).not.toContain("kill");
      expect(terminateLabels(capabilities)).toEqual([]);
    });
  }

  test("the Studio process SQLite lists as its one session gets none", () => {
    const data = {
      ...makeData(),
      activeSessions: [
        { pid: 4242, user: "sqlite", database: "app.db", state: "active", query: "", duration: "N/A", durationMs: 0 },
      ],
    } as MonitoringData;
    expect(terminateLabels(sqliteCaps, data)).toEqual([]);
  });
});
