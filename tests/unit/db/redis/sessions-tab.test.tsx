/**
 * The monitoring Sessions tab's cards over Redis's session words: Redis's case moved out of the shared test
 * tests/components/monitoring/SessionsTab.test.tsx, with its title, describe path, inputs and assertions kept, and the
 * file-local `makeData`, `listedSession` and `cards` and the tooltip mock it reads copied (the data trimmed to what the
 * cards read). The rule over every engine, that the cards count the classified activity and never the engine's own
 * word, stays in that file on the other engines' rows. Redis's switch removes tests/unit/db/redis/ whole and names this
 * title in its case table.
 */
import "../../../setup-dom";
import "../../../helpers/mock-sonner";
import "../../../helpers/mock-navigation";

import { afterEach, describe, expect, mock, test } from "bun:test";
import React from "react";
import { cleanup, render } from "@testing-library/react";
import { SessionsTab } from "@/components/monitoring/tabs/SessionsTab";
import type { MonitoringData } from "@/lib/db/types";

mock.module("@/components/ui/tooltip", () => ({
  TooltipProvider: ({ children }: { children: React.ReactNode }) => React.createElement("div", {}, children),
  Tooltip: ({ children }: { children: React.ReactNode }) => React.createElement("div", {}, children),
  TooltipTrigger: ({ children }: { children: React.ReactNode }) => React.createElement("div", {}, children),
  TooltipContent: ({ children }: { children: React.ReactNode }) => React.createElement("div", {}, children),
}));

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
    slowQueries: [],
    activeSessions: [],
  } as unknown as MonitoringData;
}

function listedSession(state: string, activity?: string): MonitoringData["activeSessions"] {
  return [
    {
      pid: 1,
      user: "u",
      database: "db",
      state,
      ...(activity === undefined ? {} : { activity }),
      query: "",
      duration: "1s",
      durationMs: 1000,
    },
  ] as MonitoringData["activeSessions"];
}

describe("session cards count the classified activity, not the engine's own word", () => {
  afterEach(() => {
    cleanup();
  });

  function cards(sessions: MonitoringData["activeSessions"]) {
    const data = { ...makeData(), activeSessions: sessions } as MonitoringData;
    const view = render(<SessionsTab data={data} loading={false} onKillSession={async () => true} />);
    return {
      active: view.getByTestId("session-stat-active").textContent,
      idle: view.getByTestId("session-stat-idle").textContent,
      inTx: view.getByTestId("session-stat-in-tx").textContent,
      wait: view.getByTestId("session-stat-wait").textContent,
      text: view.container.textContent ?? "",
    };
  }

  test("Redis flag N counts as idle and a blocked client as waiting", () => {
    const result = cards([...listedSession("N", "idle")!, ...listedSession("b", "waiting")!]);
    expect(result).toMatchObject({ active: "0", idle: "1", inTx: "0", wait: "1" });
  });
});
