import "../../setup-dom";
import "../../helpers/mock-sonner";
import "../../helpers/mock-navigation";

import { mock } from "bun:test";
import React from "react";
import { setupFramerMotionMock, setupRechartssMock } from "../../helpers/mock-monaco";
import { DEFAULT_THRESHOLDS } from "@/lib/monitoring-thresholds";
import type { DatabaseConnection } from "@/lib/types";

setupRechartssMock();
setupFramerMotionMock();

/*
 * The monitoring dashboard's connection picker and a connection whose type names no provider (FND-1). The real
 * `@/components/ui/select` is rendered here: a closed Radix select still renders its items, so a type that is not text
 * threw in render while the picker was closed, which `MonitoringDashboard.test.tsx` never saw because it replaces
 * `SelectContent` with nothing.
 */

let listedConnections: DatabaseConnection[] = [];
let savedActiveId: string | null = null;
const metadataConnections: (DatabaseConnection | null)[] = [];
const monitoredConnections: (DatabaseConnection | null)[] = [];

mock.module("@/hooks/use-all-connections", () => ({
  useAllConnections: () => ({ connections: listedConnections, loading: false }),
}));

mock.module("@/hooks/use-provider-metadata", () => ({
  useProviderMetadata: (connection: DatabaseConnection | null) => {
    metadataConnections.push(connection);
    return { metadata: connection === null ? null : { capabilities: {}, labels: {} }, isLoading: false, error: null };
  },
}));

mock.module("@/hooks/use-monitoring-data", () => ({
  useMonitoringData: (connection: DatabaseConnection | null) => {
    monitoredConnections.push(connection);
    return {
      data: null,
      loading: false,
      error: null,
      lastUpdated: null,
      autoRefresh: false,
      refreshInterval: 10000,
      history: [],
      setAutoRefresh: () => {},
      setRefreshInterval: () => {},
      refresh: () => {},
      killSession: async () => true,
      runMaintenance: async () => true,
      previewMaintenance: async () => null,
    };
  },
}));

mock.module("@/hooks/use-auth", () => ({
  useAuth: () => ({ user: { role: "admin" }, isAdmin: true, handleLogout: async () => {} }),
}));

mock.module("@/lib/storage", () => ({
  storage: {
    getActiveConnectionId: () => savedActiveId,
    getThresholdConfig: () => DEFAULT_THRESHOLDS,
    getActiveCatalog: () => null,
    setActiveCatalog: () => {},
  },
}));

// The tabs draw a selected connection's data, which this file does not test.
for (const tab of [
  "OverviewTab",
  "PerformanceTab",
  "QueriesTab",
  "SessionsTab",
  "TablesTab",
  "StorageTab",
  "PoolTab",
] as const) {
  mock.module(`@/components/monitoring/tabs/${tab}`, () => ({ [tab]: () => null }));
}

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, within } from "@testing-library/react";
import { renderWithEngineCatalog as render } from "../../helpers/engine-catalog";
import { IDLE, IDLE_SENTENCE, IDLE_TITLE, withNotInUse } from "../../helpers/engine-not-in-use";
import { ABSENT_TYPE_SENTENCE, MALFORMED_TYPE_SENTENCE, unknownTypeSentence } from "@/lib/db/type-id-sentences";
import { mockToastError } from "../../helpers/mock-sonner";
import { randomUUID } from "node:crypto";
import type { ClientCatalog } from "@/lib/catalog/client-catalog";
import { unavailableTypeSentence } from "@/lib/db/type-id-sentences";

// Imported after the mocks, as `MonitoringDashboard.test.tsx` does.
const { MonitoringDashboard } = await import("@/components/monitoring/MonitoringDashboard");
const { PLANTED_REFUSAL_CODE, publishedPlantedClientCatalog } = await import("../../helpers/planted-client-catalog");

const P: DatabaseConnection = {
  id: "p",
  name: "Orders",
  type: "postgres",
  host: "localhost",
  port: 5432,
  createdAt: new Date("2026-11-21T10:00:00.000Z"),
};
const P2: DatabaseConnection = { ...P, id: "p2", name: "Billing" };
const U = { ...P, id: "u", name: "Acme", type: "acmefoo" } as unknown as DatabaseConnection;
const N = { ...P, id: "n", name: "Untyped", type: undefined } as unknown as DatabaseConnection;
const M = { ...P, id: "m", name: "Malformed", type: { id: "postgres" } } as unknown as DatabaseConnection;
/** An engine only a refused package names: neutral, served by no package and named by no bundled engine. */
const GONE = "acmemongone";

function renderDashboard(connections: DatabaseConnection[], savedId: string | null = null, catalog?: ClientCatalog) {
  listedConnections = connections;
  savedActiveId = savedId;
  const view = render(<MonitoringDashboard />, catalog === undefined ? {} : { catalog });
  // The header's selects in document order: the refresh interval, then the connection.
  const connectionTrigger = () => view.getAllByRole("combobox")[1];
  const openConnections = () => fireEvent.keyDown(connectionTrigger(), { key: "ArrowDown" });
  return { ...view, connectionTrigger, openConnections };
}

const handed = (calls: (DatabaseConnection | null)[]) => calls.map((connection) => connection?.id ?? null);

beforeEach(() => {
  metadataConnections.length = 0;
  monitoredConnections.length = 0;
  mockToastError.mockClear();
});

afterEach(() => {
  cleanup();
});

describe("the monitoring dashboard and a connection whose type names no provider (FND-1)", () => {
  test("never opens on it when it is listed first", () => {
    const { connectionTrigger } = renderDashboard([U, P]);

    expect(connectionTrigger().textContent).toContain("Orders");
    expect(handed(metadataConnections)).not.toContain("u");
    expect(handed(monitoredConnections)).not.toContain("u");
    expect(handed(monitoredConnections)).toContain("p");
  });

  test("never opens on it when it is the editor's saved active connection, and says so once", () => {
    const { connectionTrigger, rerender } = renderDashboard([P, U], "u");

    expect(connectionTrigger().textContent).toContain("Orders");
    expect(handed(metadataConnections)).not.toContain("u");
    expect(mockToastError).toHaveBeenCalledTimes(1);
    expect(mockToastError).toHaveBeenCalledWith("Connection unavailable", {
      description: `Acme: ${unknownTypeSentence("acmefoo")}`,
      id: "saved-connection-unavailable",
    });

    listedConnections = [P, U, P2];
    rerender(<MonitoringDashboard />);
    expect(mockToastError).toHaveBeenCalledTimes(1);
  });

  test("says nothing about a saved active connection that is available or not listed", () => {
    renderDashboard([P, U], "p");
    cleanup();
    renderDashboard([P, U], "gone");

    expect(mockToastError).not.toHaveBeenCalled();
  });

  test("says so when the saved active connection is unavailable and nothing else can be opened", () => {
    const { getByText } = renderDashboard([U], "u");

    expect(getByText("No Connection Selected")).toBeTruthy();
    expect(mockToastError).toHaveBeenCalledWith("Connection unavailable", {
      description: `Acme: ${unknownTypeSentence("acmefoo")}`,
      id: "saved-connection-unavailable",
    });
  });

  test("lists it as Unavailable, with the reason, and renders a type that is not text", () => {
    const { openConnections, getByRole } = renderDashboard([U, N, M, P], "p");

    openConnections();

    for (const [option, sentence] of [
      ["Acme", unknownTypeSentence("acmefoo")],
      ["Untyped", ABSENT_TYPE_SENTENCE],
      ["Malformed", MALFORMED_TYPE_SENTENCE],
    ] as const) {
      const marker = within(getByRole("option", { name: new RegExp(`^${option}`) })).getByTitle(sentence);
      expect(marker.textContent).toBe(`Unavailable: ${sentence}`);
    }
    expect(getByRole("option", { name: /^Orders/ }).textContent).toContain("(PostgreSQL)");
  });

  test("a pick of it is refused by name and the selection stays", () => {
    const { openConnections, getByRole, connectionTrigger } = renderDashboard([U, P]);

    openConnections();
    fireEvent.keyDown(getByRole("option", { name: /^Acme/ }), { key: "Enter" });

    expect(mockToastError).toHaveBeenCalledWith("Connection unavailable", {
      description: `Acme: ${unknownTypeSentence("acmefoo")}`,
    });
    expect(connectionTrigger().textContent).toContain("Orders");
    expect(handed(metadataConnections)).not.toContain("u");
  });

  test("with no available connection nothing is selected", () => {
    const { getByText, connectionTrigger } = renderDashboard([U, N]);

    expect(getByText("No Connection Selected")).toBeTruthy();
    expect(connectionTrigger().textContent).toBe("Select connection");
    expect(handed(metadataConnections).every((id) => id === null)).toBe(true);
    expect(handed(monitoredConnections).every((id) => id === null)).toBe(true);
  });

  test("a connection the reader chose stays chosen when a later list names no provider for its type", () => {
    const { openConnections, getByRole, connectionTrigger, rerender } = renderDashboard([P, P2]);
    openConnections();
    fireEvent.keyDown(getByRole("option", { name: /^Billing/ }), { key: "Enter" });
    expect(connectionTrigger().textContent).toContain("Billing");

    listedConnections = [P, { ...P2, type: "acmefoo" } as unknown as DatabaseConnection];
    rerender(<MonitoringDashboard />);

    const trigger = connectionTrigger();
    expect(trigger.textContent).toContain("Billing");
    expect(trigger.textContent).not.toContain("(acmefoo)");
    expect(within(trigger).getByTitle(unknownTypeSentence("acmefoo")).textContent).toContain("Unavailable");
  });

  test("the connection it opened on stays shown when a later list names no provider for its type", () => {
    const { connectionTrigger, rerender, getByText, queryByTitle } = renderDashboard([P2, P], "p");
    expect(connectionTrigger().textContent).toContain("Orders");
    expect(queryByTitle("Overview")).not.toBeNull();

    listedConnections = [P2, { ...P, type: "acmefoo" } as unknown as DatabaseConnection];
    rerender(<MonitoringDashboard />);

    const trigger = connectionTrigger();
    expect(trigger.textContent).toContain("Orders");
    expect(within(trigger).getByTitle(unknownTypeSentence("acmefoo")).textContent).toContain("Unavailable");
    expect(handed(monitoredConnections)).not.toContain("p2");
    expect(handed(metadataConnections)).not.toContain("p2");
    // The refusal is drawn in place of the tabs, so nothing read before it is shown as current.
    expect(getByText("Connection Unavailable")).toBeTruthy();
    expect(getByText(unknownTypeSentence("acmefoo"))).toBeTruthy();
    expect(queryByTitle("Overview")).toBeNull();
  });

  test("the first connection it opened on, with no saved one, stays shown when a later list names no provider for it", () => {
    const { connectionTrigger, rerender } = renderDashboard([P, P2]);
    expect(connectionTrigger().textContent).toContain("Orders");

    listedConnections = [{ ...P, type: "acmefoo" } as unknown as DatabaseConnection, P2];
    rerender(<MonitoringDashboard />);

    expect(connectionTrigger().textContent).toContain("Orders");
    expect(handed(monitoredConnections)).not.toContain("p2");
  });

  test("the connection it opened on falls to an available one when it leaves the list", () => {
    const { connectionTrigger, rerender } = renderDashboard([P, P2], "p");
    expect(connectionTrigger().textContent).toContain("Orders");

    listedConnections = [U, P2];
    rerender(<MonitoringDashboard />);

    expect(connectionTrigger().textContent).toContain("Billing");
    expect(handed(monitoredConnections)).not.toContain("u");
  });

  test("the trigger draws the Unavailable marker at every width, and the type of an available one only from sm up", () => {
    const { connectionTrigger, rerender } = renderDashboard([P, P2], "p");
    expect(within(connectionTrigger()).getByText("(PostgreSQL)").className).toContain("hidden");

    listedConnections = [{ ...P, type: "acmefoo" } as unknown as DatabaseConnection, P2];
    rerender(<MonitoringDashboard />);

    expect(within(connectionTrigger()).getByTitle(unknownTypeSentence("acmefoo")).className).not.toContain("hidden");
  });

  test("a pick of a connection whose engine only refused packages name is refused with the server's sentence, never that no provider is installed", () => {
    // Refused beside the published engines, so the PostgreSQL connection the tab holds is one the catalog serves.
    const catalog = publishedPlantedClientCatalog([], [GONE]).client;
    const name = `Acme ${randomUUID()}`;
    const gone = { ...P, id: "g", name, type: GONE } as unknown as DatabaseConnection;
    const { openConnections, getByRole, connectionTrigger } = renderDashboard([gone, P], null, catalog);

    openConnections();
    fireEvent.keyDown(getByRole("option", { name: new RegExp(`^${name}`) }), { key: "Enter" });

    expect(mockToastError).toHaveBeenCalledWith("Connection unavailable", {
      description: `${name}: ${unavailableTypeSentence(GONE, [PLANTED_REFUSAL_CODE])}`,
    });
    expect(connectionTrigger().textContent).toContain("Orders");
    expect(handed(metadataConnections)).not.toContain("g");
  });
});

test("a connection of an engine not in use is marked and refused by name, and one shown draws the sentence under its own title", () => {
  const catalog = withNotInUse(publishedPlantedClientCatalog([]).client);
  const idle = { ...P, id: "i", name: "Events", type: IDLE.id } as unknown as DatabaseConnection;
  const { openConnections, getByRole, getByText, connectionTrigger, rerender } = renderDashboard(
    [idle, P],
    null,
    catalog,
  );

  openConnections();
  const option = getByRole("option", { name: /^Events/ });
  expect(within(option).getByTitle(IDLE_SENTENCE).textContent).toBe(`Not in use: ${IDLE_SENTENCE}`);
  fireEvent.keyDown(option, { key: "Enter" });
  expect(mockToastError).toHaveBeenCalledWith(IDLE_TITLE, { description: `Events: ${IDLE_SENTENCE}` });
  expect(connectionTrigger().textContent).toContain("Orders");

  listedConnections = [{ ...P, type: IDLE.id } as unknown as DatabaseConnection];
  rerender(<MonitoringDashboard />);
  expect(getByText(IDLE_TITLE)).toBeTruthy();
  expect(getByText(IDLE_SENTENCE)).toBeTruthy();
});
