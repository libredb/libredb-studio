import { withBasePathEnv } from "../../helpers/base-path";
import "../../setup-dom";
import "../../helpers/mock-sonner";
import "../../helpers/mock-navigation";

import { mock } from "bun:test";
import { setupRechartssMock, setupFramerMotionMock } from "../../helpers/mock-monaco";

setupRechartssMock();
setupFramerMotionMock();

// Mock date-fns to avoid complex date computations in tests
mock.module("date-fns", () => ({
  // oxlint-disable-next-line no-unused-vars
  format: (date: Date, fmt: string) => "Mon",
  subDays: (date: Date, days: number) => new Date(date.getTime() - days * 86400000),
  startOfDay: (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()),
}));

const mockGetConnections = mock(() => [
  {
    id: "c1",
    name: "PG Dev",
    type: "postgres",
    host: "localhost",
    port: 5432,
    database: "dev",
    createdAt: new Date(),
  },
]);

const mockGetHistory = mock(() => [
  {
    id: "h1",
    query: "SELECT 1",
    executedAt: new Date(),
    executionTime: 10,
    rowCount: 1,
    status: "success",
    connectionId: "c1",
    connectionName: "PG Dev",
  },
]);

mock.module("@/lib/storage", () => ({
  storage: {
    getConnections: mockGetConnections,
    getHistory: mockGetHistory,
    getDismissedSeeds: mock(() => []),
  },
}));

mock.module("next/link", () => ({
  default: ({ children, href, ...props }: Record<string, unknown>) => {
    // oxlint-disable-next-line typescript/no-require-imports
    const React = require("react");
    return React.createElement("a", { href, ...props }, children);
  },
}));

import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { waitFor, act, cleanup, fireEvent } from "@testing-library/react";
import { renderWithEngineCatalog as render } from "../../helpers/engine-catalog";
import { publishedClientCatalog, publishedPlantedClientCatalog } from "../../helpers/planted-client-catalog";
import React from "react";

import { mockGlobalFetch, restoreGlobalFetch } from "../../helpers/mock-fetch";

import { OverviewTab, DB_TYPES_PREVIEW } from "@/components/admin/tabs/OverviewTab";
import { adminSectionPath } from "@/lib/admin-sections";
import type { ClientCatalog } from "@/lib/catalog/client-catalog";

// =============================================================================
// OverviewTab Tests
// =============================================================================

describe("OverviewTab", () => {
  afterEach(() => {
    cleanup();
  });

  let fetchMock: ReturnType<typeof mockGlobalFetch>;

  beforeEach(() => {
    mockGetConnections.mockClear();
    mockGetHistory.mockClear();

    // Reset to default return values
    mockGetConnections.mockImplementation(() => [
      {
        id: "c1",
        name: "PG Dev",
        type: "postgres",
        host: "localhost",
        port: 5432,
        database: "dev",
        createdAt: new Date(),
      },
    ]);

    mockGetHistory.mockImplementation(() => [
      {
        id: "h1",
        query: "SELECT 1",
        executedAt: new Date(),
        executionTime: 10,
        rowCount: 1,
        status: "success",
        connectionId: "c1",
        connectionName: "PG Dev",
      },
    ]);

    fetchMock = mockGlobalFetch({
      "/api/admin/audit": {
        json: { events: [] },
      },
      "/api/admin/fleet-health": {
        json: {
          results: [
            {
              connectionId: "c1",
              connectionName: "PG Dev",
              type: "postgres",
              status: "healthy",
              latencyMs: 15,
              databaseSize: "256 MB",
              activeConnections: 5,
            },
          ],
        },
      },
    });
  });

  afterEach(() => {
    restoreGlobalFetch();
  });

  test("fleet cards keep native anchor navigation inside the mount", async () => {
    await withBasePathEnv("/tools/libredb", async () => {
      const { container } = render(<OverviewTab user={{ username: "admin", role: "admin" }} />);
      await waitFor(() => {
        const link = Array.from(container.querySelectorAll("[href]")).find((element) =>
          element.textContent?.includes("PG Dev"),
        );
        expect(link?.getAttribute("href")).toBe("/tools/libredb/admin/monitoring");
        for (const [label, path] of [
          ["Maintenance", "/admin/operations"],
          ["Security & Masking", "/admin/security"],
          ["Real-time Monitoring", "/admin/monitoring"],
        ]) {
          const action = Array.from(container.querySelectorAll("[href]")).find((element) =>
            element.textContent?.includes(label),
          );
          expect(action?.getAttribute("href")).toBe(`/tools/libredb${path}`);
        }
      });
    });
  });

  test("renders when user provided", async () => {
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OverviewTab user={{ username: "admin", role: "admin" }} />);
    });
    const { queryByText } = renderResult!;

    // Should render content (not empty state) when connections exist
    await waitFor(() => {
      // Hero section should contain status text
      expect(queryByText("All Systems Operational")).not.toBeNull();
    });
    // An all-healthy fleet has nothing unchecked to count, so no such badge.
    expect(queryByText(/not checked/i)).toBeNull();
  });

  test("shows empty state when no connections", async () => {
    mockGetConnections.mockImplementation(() => []);

    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OverviewTab user={{ username: "admin", role: "admin" }} />);
    });
    const { queryByText } = renderResult!;

    // The empty state shows "Welcome to Command Center"
    expect(queryByText("Welcome to Command Center")).not.toBeNull();
  });

  /** The empty state rendered inside `catalog`. */
  async function renderEmptyState(catalog: ClientCatalog) {
    mockGetConnections.mockImplementation(() => []);
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OverviewTab user={{ username: "admin", role: "admin" }} />, { catalog });
    });
    return renderResult!;
  }

  /** The served external engines of `catalog`, and the display names of the previewed ids it serves, in order. */
  function cardFacts(catalog: ClientCatalog) {
    const external = catalog.engines.filter((engine) => engine.client.location === "external");
    const preview = DB_TYPES_PREVIEW.flatMap((id) => {
      const engine = catalog.engines.find((served) => served.id === id);
      return engine === undefined ? [] : [engine.client.displayName];
    });
    return { count: external.length, preview, hidden: external.length - preview.length };
  }

  /** The display name `catalog` serves engine `id` under; a previewed engine it does not serve fails by name. */
  function displayNameIn(catalog: ClientCatalog, id: string): string {
    const engine = catalog.engines.find((served) => served.id === id);
    if (engine === undefined) throw new Error(`the catalog serves no ${id}`);
    return engine.client.displayName;
  }

  test("the empty state's DB Types card is derived from the served catalog, not hand-typed", async () => {
    // The catalog GET /api/engines answers: the bundled engines and the provider packages Studio's build bundles.
    const catalog = publishedClientCatalog();
    const { queryByText } = await renderEmptyState(catalog);
    const { count, preview, hidden } = cardFacts(catalog);

    // The count is the served catalog's external engines, not a stale literal.
    expect(queryByText(`${count} DB Types`)).not.toBeNull();
    expect(queryByText("7 DB Types")).toBeNull();

    // The description previews every hand-picked DB_TYPES_PREVIEW engine, each served, by its declared display name,
    // and names the rest as "+N more".
    expect(preview).toEqual(DB_TYPES_PREVIEW.map((id) => displayNameIn(catalog, id)));
    expect(queryByText(`${preview.join(", ")}, +${hidden} more`)).not.toBeNull();
  });

  test("the empty state counts the served catalog's external engines, a package's included, and names the previewed engines it serves", async () => {
    const bundled = cardFacts(publishedClientCatalog());
    const catalog = publishedPlantedClientCatalog(["acmeview"]).client;
    const { queryByText } = await renderEmptyState(catalog);
    const { count, preview, hidden } = cardFacts(catalog);

    expect(count).toBe(bundled.count + 1);
    expect(preview).toEqual(bundled.preview);
    expect(hidden).toBe(bundled.hidden + 1);
    expect(queryByText(`${count} DB Types`)).not.toBeNull();
    expect(queryByText(`${preview.join(", ")}, +${hidden} more`)).not.toBeNull();
  });

  test("a previewed engine the served catalog does not serve is left out of the preview and of the count", async () => {
    const published = publishedClientCatalog();
    const left = DB_TYPES_PREVIEW[1];
    const catalog: ClientCatalog = { ...published, engines: published.engines.filter((engine) => engine.id !== left) };
    const { queryByText } = await renderEmptyState(catalog);
    const before = cardFacts(published);
    const { count, preview, hidden } = cardFacts(catalog);

    expect(count).toBe(before.count - 1);
    expect(preview).toHaveLength(DB_TYPES_PREVIEW.length - 1);
    expect(preview).not.toContain(displayNameIn(published, left));
    expect(hidden).toBe(before.hidden);
    expect(queryByText(`${count} DB Types`)).not.toBeNull();
    expect(queryByText(`${preview.join(", ")}, +${hidden} more`)).not.toBeNull();
  });

  test("the empty state names every engine in use while they are few, in the catalog's order, and never begins with a comma", async () => {
    const published = publishedClientCatalog();
    const external = published.engines.filter((engine) => engine.client.location === "external");
    const others = external.filter(({ id }) => !DB_TYPES_PREVIEW.includes(id));
    const names = (engines: ClientCatalog["engines"]) => engines.map(({ client }) => client.displayName).join(", ");
    const few = [others[0], ...external.filter(({ id }) => id === DB_TYPES_PREVIEW[0])];
    const most = DB_TYPES_PREVIEW.length;
    for (const [engines, label, description] of [
      [[], "0 DB Types", ""],
      [others.slice(0, 1), "1 DB Type", names(others.slice(0, 1))],
      [few, "2 DB Types", names(few)],
      [others.slice(0, 6), "6 DB Types", names(others.slice(0, 6))],
      [others.slice(0, most), `${most} DB Types`, names(others.slice(0, most))],
      [others.slice(0, most + 2), `${most + 2} DB Types`, `${names(others.slice(0, most))}, +2 more`],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one render at a time: each is unmounted before the next.
      const { getByText, unmount } = await renderEmptyState({ ...published, engines });
      expect(getByText(label).nextElementSibling?.textContent).toBe(description);
      unmount();
    }
  });

  test("shows hero section when connections exist", async () => {
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OverviewTab user={{ username: "admin", role: "admin" }} />);
    });
    const { queryByText } = renderResult!;

    await waitFor(() => {
      // Hero section contains health label and status
      expect(queryByText("Health")).not.toBeNull();
      expect(queryByText("Live")).not.toBeNull();
    });
  });

  test("fleet health section renders", async () => {
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OverviewTab user={{ username: "admin", role: "admin" }} />);
    });
    const { queryByText } = renderResult!;

    await waitFor(() => {
      expect(queryByText("Fleet Status")).not.toBeNull();
    });
  });

  test("quick actions section renders", async () => {
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OverviewTab user={{ username: "admin", role: "admin" }} />);
    });
    const { queryByText } = renderResult!;

    await waitFor(() => {
      expect(queryByText("Quick Actions")).not.toBeNull();
      expect(queryByText("Maintenance")).not.toBeNull();
      expect(queryByText("Security & Masking")).not.toBeNull();
      expect(queryByText("Real-time Monitoring")).not.toBeNull();
    });
  });

  test("fetches fleet health on mount", async () => {
    await act(async () => {
      render(<OverviewTab user={{ username: "admin", role: "admin" }} />);
    });

    await waitFor(() => {
      const calls = fetchMock.mock.calls;
      const fleetCall = calls.find((c: unknown[]) => {
        const url = typeof c[0] === "string" ? c[0] : "";
        return url.includes("/api/admin/fleet-health");
      });
      expect(fleetCall).not.toBeUndefined();
    });
  });

  /**
   * The manual Refresh button is the only fleet-health path a user drives, and it is
   * a distinct code path from the mount effect: the effect synchronises fleet health
   * against a request descriptor, while the button only mints a new refresh token.
   * Without this test that token updater is never executed by the suite.
   */
  test("the Refresh button re-requests fleet health", async () => {
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OverviewTab user={{ username: "admin", role: "admin" }} />);
    });
    const { getByText } = renderResult!;

    const fleetCallCount = () =>
      fetchMock.mock.calls.filter(
        (c: unknown[]) => typeof c[0] === "string" && c[0].includes("/api/admin/fleet-health"),
      ).length;

    await waitFor(() => {
      expect(fleetCallCount()).toBe(1);
    });

    await act(async () => {
      fireEvent.click(getByText("Refresh"));
    });

    await waitFor(() => {
      expect(fleetCallCount()).toBe(2);
    });
  });

  test("shows key metrics section", async () => {
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OverviewTab user={{ username: "admin", role: "admin" }} />);
    });
    const { queryByText, queryAllByText } = renderResult!;

    await waitFor(() => {
      expect(queryByText("Key Metrics")).not.toBeNull();
      expect(queryByText("Query Success")).not.toBeNull();
      expect(queryByText("Fleet Health")).not.toBeNull();
      expect(queryByText("Avg Response")).not.toBeNull();
      expect(queryAllByText("Total Queries").length).toBeGreaterThan(0);
    });
  });

  const gaugeOf = (label: string) => {
    const caption = Array.from(document.querySelectorAll("span")).find((el) => el.textContent === label);
    return caption!.parentElement as HTMLElement;
  };

  test("Query Success reads N/A in the neutral color before any query has run", async () => {
    mockGetHistory.mockImplementation(() => [] as never);
    await act(async () => {
      render(<OverviewTab user={{ username: "admin", role: "admin" }} />);
    });

    await waitFor(() => {
      const gauge = gaugeOf("Query Success");
      expect(gauge.textContent).toContain("N/A");
      expect(gauge.textContent).not.toContain("0");
      const value = Array.from(gauge.querySelectorAll("span")).find((el) => el.textContent === "N/A") as HTMLElement;
      expect(value.style.color).not.toBe("");
      expect(value.style.color).not.toBe("rgb(239, 68, 68)");
    });
  });

  test("Query Success reads 100% after one successful query", async () => {
    await act(async () => {
      render(<OverviewTab user={{ username: "admin", role: "admin" }} />);
    });

    await waitFor(
      () => {
        const gauge = gaugeOf("Query Success");
        expect(gauge.textContent).toContain("100");
        expect(gauge.textContent).not.toContain("N/A");
      },
      { timeout: 3000 },
    );
  });

  test("Avg Response reads N/A when no connection answered, and the latency when one did", async () => {
    await act(async () => {
      render(<OverviewTab user={{ username: "admin", role: "admin" }} />);
    });
    await waitFor(() => {
      expect(gaugeOf("Avg Response").textContent).toContain("15");
    });
    cleanup();

    restoreGlobalFetch();
    mockGlobalFetch({
      "/api/admin/audit": { json: { events: [] } },
      "/api/admin/fleet-health": {
        json: {
          results: [
            {
              connectionId: "c1",
              connectionName: "PG Dev",
              type: "postgres",
              status: "error",
              latencyMs: 0,
              databaseSize: "N/A",
              activeConnections: 0,
            },
          ],
        },
      },
    });
    await act(async () => {
      render(<OverviewTab user={{ username: "admin", role: "admin" }} />);
    });
    await waitFor(() => {
      expect(gaugeOf("Avg Response").textContent).toContain("N/A");
    });
  });

  test("shows user badge in hero section", async () => {
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OverviewTab user={{ username: "admin", role: "admin" }} />);
    });
    const { queryByText } = renderResult!;

    await waitFor(() => {
      expect(queryByText("admin (admin)")).not.toBeNull();
    });
  });

  test("maps audit events into the activity feed and formats their relative times", async () => {
    const now = Date.now();
    fetchMock = mockGlobalFetch({
      "/api/admin/audit": {
        json: {
          events: [
            {
              id: "a1",
              timestamp: new Date(now - 5 * 60 * 1000).toISOString(),
              type: "query_execution",
              action: "Executed query",
              target: "orders",
              connectionName: "PG Dev",
              user: "admin",
              result: "success",
            },
            {
              id: "a2",
              timestamp: new Date(now - 5 * 60 * 60 * 1000).toISOString(),
              type: "maintenance",
              action: "Ran VACUUM",
              target: "orders",
              connectionName: "PG Dev",
              user: "admin",
              result: "success",
            },
            {
              id: "a3",
              timestamp: new Date(now - 3 * 24 * 60 * 60 * 1000).toISOString(),
              type: "kill_session",
              action: "Killed session",
              target: "session-42",
              connectionName: "PG Dev",
              user: "admin",
              result: "failure",
            },
          ],
        },
      },
      "/api/admin/fleet-health": {
        json: {
          results: [
            {
              connectionId: "c1",
              connectionName: "PG Dev",
              type: "postgres",
              status: "healthy",
              latencyMs: 15,
              databaseSize: "256 MB",
              activeConnections: 5,
            },
          ],
        },
      },
    });

    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OverviewTab user={{ username: "admin", role: "admin" }} />);
    });
    const { queryByText, queryByTestId } = renderResult!;

    await waitFor(() => {
      // Audit events are mapped into the feed alongside query history
      expect(queryByText("Executed query orders")).not.toBeNull();
      expect(queryByText("Killed session session-42")).not.toBeNull();
      // formatRelativeTime: minutes / hours / days branches
      expect(queryByText("5m ago")).not.toBeNull();
      expect(queryByText("5h ago")).not.toBeNull();
      expect(queryByText("3d ago")).not.toBeNull();
      const auditLink = queryByTestId("overview-audit-link");
      expect(auditLink).not.toBeNull();
      expect(auditLink?.getAttribute("href")).toBe(adminSectionPath("audit"));
    });
  });

  test("Recent Activity uses an honest empty state and still links to Audit", async () => {
    mockGetHistory.mockImplementation(() => []);

    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OverviewTab user={{ username: "admin", role: "admin" }} />);
    });
    const { queryByText, queryByTestId } = renderResult!;

    await waitFor(() => {
      const auditLink = queryByTestId("overview-audit-link");
      expect(auditLink).not.toBeNull();
      expect(auditLink?.getAttribute("href")).toBe(adminSectionPath("audit"));
      expect(queryByTestId("overview-recent-activity-empty")).not.toBeNull();
      expect(
        queryByText("No recent activity here. The Audit tab explains what this feed does not capture."),
      ).not.toBeNull();
      expect(queryByText("No recent activity.")).toBeNull();
    });
  });

  test("computes the good-range avg latency gauge color and the kb database size branch", async () => {
    fetchMock = mockGlobalFetch({
      "/api/admin/audit": { json: { events: [] } },
      "/api/admin/fleet-health": {
        json: {
          results: [
            {
              connectionId: "c1",
              connectionName: "PG Dev",
              type: "postgres",
              status: "healthy",
              latencyMs: 150,
              databaseSize: "512 kb",
              databaseSizeBytes: 524288,
              activeConnections: 5,
            },
          ],
        },
      },
    });

    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OverviewTab user={{ username: "admin", role: "admin" }} />);
    });
    const { queryByText } = renderResult!;

    await waitFor(() => {
      // getGaugeColorReverse: value in (50, 200] -> "good" branch
      expect(queryByText("150")).not.toBeNull();
      // totalDBSize aggregation: "kb" branch
      expect(queryByText("512 KB")).not.toBeNull();
    });
  });

  // Issue #540: databaseSize's display string had no "tb" branch, so re-parsing it counted a
  // 1 TB database as 1 byte. totalDBSize now sums databaseSizeBytes directly - this pins a
  // TB-scale connection plus one with no byte figure at all, and asserts the total is correct
  // and the excluded connection is called out rather than silently zeroed into the sum.
  test("sums a TB-scale byte figure correctly and excludes a connection with none", async () => {
    fetchMock = mockGlobalFetch({
      "/api/admin/audit": { json: { events: [] } },
      "/api/admin/fleet-health": {
        json: {
          results: [
            {
              connectionId: "c1",
              connectionName: "Archive",
              type: "postgres",
              status: "healthy",
              latencyMs: 100,
              databaseSize: "1.00 TB",
              databaseSizeBytes: 1099511627776,
              activeConnections: 3,
            },
            {
              connectionId: "c2",
              connectionName: "ScyllaDB Node",
              type: "cassandra",
              status: "healthy",
              latencyMs: 90,
              activeConnections: 2,
            },
          ],
        },
      },
    });

    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OverviewTab user={{ username: "admin", role: "admin" }} />);
    });
    const { queryByText } = renderResult!;

    await waitFor(() => {
      // 1 TB correctly reflected as "1 TB" via the shared formatBytes ladder, not the old bug's
      // "1 B" (parseFloat("1 tb") falls through every gb/mb/kb branch to a bare byte read).
      expect(queryByText("1 TB")).not.toBeNull();
      // The connection with no databaseSizeBytes is excluded from the sum, not zeroed into it.
      expect(queryByText("(1 excluded)")).not.toBeNull();
    });
  });

  test("computes the warning-range avg latency gauge color", async () => {
    fetchMock = mockGlobalFetch({
      "/api/admin/audit": { json: { events: [] } },
      "/api/admin/fleet-health": {
        json: {
          results: [
            {
              connectionId: "c1",
              connectionName: "PG Dev",
              type: "postgres",
              status: "healthy",
              latencyMs: 300,
              databaseSize: "10 MB",
              activeConnections: 5,
            },
          ],
        },
      },
    });

    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OverviewTab user={{ username: "admin", role: "admin" }} />);
    });
    const { queryByText } = renderResult!;

    await waitFor(() => {
      // getGaugeColorReverse: value in (200, 500] -> "warning" branch
      expect(queryByText("300")).not.toBeNull();
    });
  });

  test("computes the critical-range avg latency gauge color", async () => {
    fetchMock = mockGlobalFetch({
      "/api/admin/audit": { json: { events: [] } },
      "/api/admin/fleet-health": {
        json: {
          results: [
            {
              connectionId: "c1",
              connectionName: "PG Dev",
              type: "postgres",
              status: "healthy",
              latencyMs: 600,
              databaseSize: "10 MB",
              activeConnections: 5,
            },
          ],
        },
      },
    });

    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OverviewTab user={{ username: "admin", role: "admin" }} />);
    });
    const { queryByText } = renderResult!;

    await waitFor(() => {
      // getGaugeColorReverse: value > 500 -> "critical" branch
      expect(queryByText("600")).not.toBeNull();
    });
  });

  test("fleet health section styles degraded and error status cards", async () => {
    fetchMock = mockGlobalFetch({
      "/api/admin/audit": { json: { events: [] } },
      "/api/admin/fleet-health": {
        json: {
          results: [
            {
              connectionId: "c1",
              connectionName: "PG Staging",
              type: "postgres",
              status: "degraded",
              latencyMs: 120,
              databaseSize: "10 MB",
            },
            {
              connectionId: "c2",
              connectionName: "PG Prod",
              type: "postgres",
              status: "error",
              latencyMs: 999,
              error: "Connection refused",
            },
          ],
        },
      },
    });

    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OverviewTab user={{ username: "admin", role: "admin" }} />);
    });
    const { queryByText } = renderResult!;

    await waitFor(() => {
      // "degraded" branch of getStatusColor
      expect(queryByText("PG Staging")).not.toBeNull();
      // default ("error") branch of getStatusColor
      expect(queryByText("PG Prod")).not.toBeNull();
      expect(queryByText("timeout")).not.toBeNull();
      expect(queryByText("Connection refused")).not.toBeNull();
      // one failing connection: singular badge
      expect(queryByText("1 error")).not.toBeNull();
    });
  });

  test("fleet status badge pluralizes the error count", async () => {
    fetchMock = mockGlobalFetch({
      "/api/admin/audit": { json: { events: [] } },
      "/api/admin/fleet-health": {
        json: {
          results: [
            {
              connectionId: "c1",
              connectionName: "PG Prod",
              type: "postgres",
              status: "error",
              latencyMs: 999,
              error: "Connection refused",
            },
            {
              connectionId: "c2",
              connectionName: "PG Prod Replica",
              type: "postgres",
              status: "error",
              latencyMs: 999,
              error: "Connection refused",
            },
          ],
        },
      },
    });

    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OverviewTab user={{ username: "admin", role: "admin" }} />);
    });
    const { queryByText } = renderResult!;

    await waitFor(() => {
      // two failing connections: plural badge, not the unpluralized singular text
      expect(queryByText("2 errors")).not.toBeNull();
      expect(queryByText("2 error")).toBeNull();
    });
  });

  test("a fleet with a degraded connection and no error reads Degraded Performance", async () => {
    fetchMock = mockGlobalFetch({
      "/api/admin/audit": { json: { events: [] } },
      "/api/admin/fleet-health": {
        json: {
          results: [
            {
              connectionId: "c1",
              connectionName: "PG Staging",
              type: "postgres",
              status: "degraded",
              latencyMs: 120,
              databaseSize: "10 MB",
            },
          ],
        },
      },
    });

    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OverviewTab user={{ username: "admin", role: "admin" }} />);
    });
    const { queryByText } = renderResult!;

    await waitFor(() => {
      const status = queryByText("Degraded Performance");
      expect(status).not.toBeNull();
      expect(status!.className).toContain("text-warning");
    });
    expect(queryByText("All Systems Operational")).toBeNull();
    expect(queryByText("Attention Required")).toBeNull();
  });

  test("a fleet card shows the connection's environment badge", async () => {
    fetchMock = mockGlobalFetch({
      "/api/admin/audit": { json: { events: [] } },
      "/api/admin/fleet-health": {
        json: {
          results: [
            {
              connectionId: "c1",
              connectionName: "PG Dev",
              type: "postgres",
              status: "healthy",
              latencyMs: 15,
              environment: "production",
            },
          ],
        },
      },
    });

    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OverviewTab user={{ username: "admin", role: "admin" }} />);
    });
    const { queryByText } = renderResult!;

    await waitFor(() => {
      expect(queryByText("PROD")).not.toBeNull();
    });
  });

  test("a fleet-health request that fails leaves no card and no spinner behind", async () => {
    fetchMock = mockGlobalFetch({
      "/api/admin/audit": { json: { events: [] } },
      "/api/admin/fleet-health": () => {
        throw new TypeError("Failed to fetch");
      },
    });

    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OverviewTab user={{ username: "admin", role: "admin" }} />);
    });
    const { queryByText, container } = renderResult!;

    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([input]) => String(input).includes("/api/admin/fleet-health"))).toBe(true);
      expect(queryByText("0 endpoints")).not.toBeNull();
      // The loading skeleton cards are gone once the failed request settled.
      expect(container.querySelectorAll(".rounded-xl.border.border-hairline.bg-panel.p-4").length).toBe(0);
    });
  });

  // A connection that resumes billed compute (a Databend Cloud warehouse) is answered
  // `not-checked` by the route, which sent it nothing: the card says why in one sentence, and
  // the row counts as neither healthy nor unhealthy, nor as a 0 ms answer in the average.
  test("a not-checked connection shows the billing sentence and stays out of the health counts", async () => {
    fetchMock = mockGlobalFetch({
      "/api/admin/audit": { json: { events: [] } },
      "/api/admin/fleet-health": {
        json: {
          results: [
            {
              connectionId: "c1",
              connectionName: "PG Dev",
              type: "postgres",
              status: "healthy",
              latencyMs: 15,
            },
            {
              connectionId: "c2",
              connectionName: "Cloud Warehouse",
              type: "postgres",
              status: "not-checked",
              latencyMs: 0,
            },
          ],
        },
      },
    });

    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OverviewTab user={{ username: "admin", role: "admin" }} />);
    });
    const { queryByText } = renderResult!;

    await waitFor(
      () => {
        expect(queryByText("Cloud Warehouse")).not.toBeNull();
        expect(
          queryByText("Not checked: this connection resumes billed compute, so Studio does not poll it."),
        ).not.toBeNull();
        expect(queryByText("not checked")).not.toBeNull();
        expect(queryByText("0ms")).toBeNull();
        expect(queryByText("1 healthy")).not.toBeNull();
        expect(queryByText("1 not checked")).not.toBeNull();
        expect(queryByText("All Systems Operational")).not.toBeNull();
        expect(gaugeOf("Fleet Health").textContent).toContain("100");
        expect(gaugeOf("Avg Response").textContent).toContain("15");
      },
      { timeout: 3000 },
    );
  });

  // A fleet whose every row is `not-checked` has no score: N/A in the neutral color, as Query
  // Success reads before any query, never a critical-red 0%. Nothing was checked, so the status
  // line is a neutral "Not checked", not a green "All Systems Operational".
  test("a fleet with only not-checked connections reads N/A in the neutral color", async () => {
    fetchMock = mockGlobalFetch({
      "/api/admin/audit": { json: { events: [] } },
      "/api/admin/fleet-health": {
        json: {
          results: [
            {
              connectionId: "c2",
              connectionName: "Cloud Warehouse",
              type: "postgres",
              status: "not-checked",
              latencyMs: 0,
            },
            {
              connectionId: "c3",
              connectionName: "Second Warehouse",
              type: "postgres",
              status: "not-checked",
              latencyMs: 0,
            },
          ],
        },
      },
    });
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OverviewTab user={{ username: "admin", role: "admin" }} />);
    });
    const { queryByText } = renderResult!;

    await waitFor(
      () => {
        expect(document.body.textContent).toContain("Cloud Warehouse");
        const gauge = gaugeOf("Fleet Health");
        expect(gauge.textContent).toContain("N/A");
        expect(gauge.textContent).not.toContain("0%");
        expect(gauge.innerHTML).not.toContain("#ef4444");
        const hero = gaugeOf("Health");
        expect(hero.textContent).toContain("N/A");
        expect(hero.textContent).not.toContain("0%");
        expect(hero.innerHTML).not.toContain("#ef4444");
        expect(queryByText("All Systems Operational")).toBeNull();
        const status = queryByText("Not checked") as HTMLElement;
        expect(status).not.toBeNull();
        expect(status.className).toContain("text-fg-muted");
        expect(status.className).not.toContain("text-success");
        expect(queryByText("2 not checked")).not.toBeNull();
      },
      { timeout: 3000 },
    );
  });

  // ── Fleet-health request race ──────────────────────────────────────────────

  /**
   * Two fleet-health requests can be in flight at once: the 60s auto-refresh (like a
   * changed connection list) supersedes a request that has not answered yet. These two
   * tests hold both responses open and settle them out of order, which is the only way
   * to observe that the superseded response neither overwrites the newer snapshot nor
   * clears the spinner that now belongs to the newer request.
   */
  const staleSnapshot = [
    {
      connectionId: "c1",
      connectionName: "Fleet A (stale)",
      type: "postgres",
      status: "healthy",
      latencyMs: 15,
    },
  ];
  const freshSnapshot = [
    {
      connectionId: "c1",
      connectionName: "Fleet B (fresh)",
      type: "postgres",
      status: "healthy",
      latencyMs: 20,
    },
  ];

  /** Serves each fleet-health call a snapshot only once the test opens its gate. */
  function heldFleetHealth(snapshots: Record<string, unknown>[][]) {
    const gates: Array<() => void> = [];
    let served = 0;
    mockGlobalFetch({
      "/api/admin/audit": { json: { events: [] } },
      "/api/admin/fleet-health": async () => {
        const index = served++;
        await new Promise<void>((resolve) => gates.push(resolve));
        return { json: { results: snapshots[index] } };
      },
    });
    return gates;
  }

  /**
   * Captures the component's own 60s auto-refresh so the test can fire it on demand.
   * Every other interval — testing-library's `waitFor` polls on one — must stay real.
   */
  function captureAutoRefresh() {
    const realSetInterval = globalThis.setInterval;
    const captured: { fire?: () => void } = {};
    globalThis.setInterval = ((handler: () => void, timeout?: number) => {
      if (timeout === 60000) {
        captured.fire = handler;
        return realSetInterval(() => {}, 100000);
      }
      return realSetInterval(handler, timeout);
    }) as unknown as typeof setInterval;
    return {
      captured,
      restore: () => {
        globalThis.setInterval = realSetInterval;
      },
    };
  }

  /** Resolves a held response and lets its continuation run inside `act`. */
  async function settle(open: () => void) {
    await act(async () => {
      open();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }

  test("the first load and Refresh open what is not open, and the 60 s auto-refresh reads only open sessions (#3534)", async () => {
    const modes: unknown[] = [];
    fetchMock = mockGlobalFetch({
      "/api/admin/audit": { json: { events: [] } },
      "/api/admin/fleet-health": async (request: Request) => {
        modes.push(((await request.json()) as { mode?: unknown }).mode);
        return {
          json: {
            results: [
              {
                connectionId: "c1",
                connectionName: "Idle DB",
                type: "postgres",
                status: "not-checked",
                reason: "no-open-session",
                latencyMs: 0,
              },
            ],
          },
        };
      },
    });
    const { captured, restore } = captureAutoRefresh();
    try {
      let renderResult: ReturnType<typeof render>;
      await act(async () => {
        renderResult = render(<OverviewTab user={{ username: "admin", role: "admin" }} />);
      });
      const { getByText, queryByText } = renderResult!;
      await waitFor(() => {
        expect(modes).toEqual(["open"]);
      });
      await waitFor(() => {
        expect(queryByText("no open session")).not.toBeNull();
        // Billed compute is another reason of a row that was not checked, and not this one's.
        expect(
          queryByText("Not checked: this connection resumes billed compute, so Studio does not poll it."),
        ).toBeNull();
      });

      await act(async () => {
        captured.fire!();
      });
      await waitFor(() => {
        expect(modes).toEqual(["open", "open-only"]);
      });

      await act(async () => {
        fireEvent.click(getByText("Refresh"));
      });
      await waitFor(() => {
        expect(modes).toEqual(["open", "open-only", "open"]);
      });
    } finally {
      restore();
    }
  });

  test("a fleet-health response that lost the race does not overwrite the newer snapshot", async () => {
    const gates = heldFleetHealth([staleSnapshot, freshSnapshot]);
    const { captured, restore } = captureAutoRefresh();

    try {
      let renderResult: ReturnType<typeof render>;
      await act(async () => {
        renderResult = render(<OverviewTab user={{ username: "admin", role: "admin" }} />);
      });
      const { queryByText } = renderResult!;

      // Request A is in flight and unanswered.
      await waitFor(() => {
        expect(gates.length).toBe(1);
      });

      // The auto-refresh supersedes it with request B, which answers first.
      await act(async () => {
        captured.fire!();
      });
      await waitFor(() => {
        expect(gates.length).toBe(2);
      });
      await settle(gates[1]);
      await waitFor(() => {
        expect(queryByText("Fleet B (fresh)")).not.toBeNull();
      });

      // A settles last; the rendered fleet must still be B's.
      await settle(gates[0]);
      expect(queryByText("Fleet B (fresh)")).not.toBeNull();
      expect(queryByText("Fleet A (stale)")).toBeNull();
    } finally {
      restore();
    }
  });

  test("a fleet-health response that lost the race does not clear the newer request's spinner", async () => {
    const gates = heldFleetHealth([staleSnapshot, freshSnapshot]);
    const { captured, restore } = captureAutoRefresh();

    try {
      let renderResult: ReturnType<typeof render>;
      await act(async () => {
        renderResult = render(<OverviewTab user={{ username: "admin", role: "admin" }} />);
      });
      const { getByText, queryByText } = renderResult!;
      const refreshButton = () => getByText("Refresh").closest("button") as HTMLButtonElement;

      await waitFor(() => {
        expect(gates.length).toBe(1);
      });
      await act(async () => {
        captured.fire!();
      });
      await waitFor(() => {
        expect(gates.length).toBe(2);
      });

      // Superseded request A answers while B is still loading: the spinner belongs to B.
      await settle(gates[0]);
      expect(refreshButton().disabled).toBe(true);
      expect(queryByText("Fleet A (stale)")).toBeNull();

      // Only B's own answer stops the spinner.
      await settle(gates[1]);
      await waitFor(() => {
        expect(queryByText("Fleet B (fresh)")).not.toBeNull();
      });
      expect(refreshButton().disabled).toBe(false);
    } finally {
      restore();
    }
  });

  // ── Gauge track ────────────────────────────────────────────────────────────

  /**
   * The unfilled part of a gauge is the ring its arc is read against. Both gauges painted
   * it in 4% white, which on a light panel is nothing at all, so the score read as an arc
   * floating on its own (#856). Recharts inline-styles it, so the palette has to be handed
   * over the same way the tooltip's is.
   */
  async function gaugeTracksUnderTheme(theme: "dark" | "light") {
    document.documentElement.classList.remove("dark", "light");
    document.documentElement.classList.add(theme);
    mockGlobalFetch({ "/api/admin/audit": { ok: true, json: { events: [] } } });

    let result: ReturnType<typeof render>;
    await act(async () => {
      result = render(<OverviewTab user={{ username: "admin", role: "admin" }} />);
    });
    return Array.from(result!.container.querySelectorAll("[data-testid='mock-radial-bar']")).map((el) =>
      el.getAttribute("data-track"),
    );
  }

  test("the gauge track is the palette's grid line in the dark theme", async () => {
    const tracks = await gaugeTracksUnderTheme("dark");
    expect(tracks.length).toBeGreaterThan(0);
    for (const track of tracks) expect(track).toBe("#222222");
  });

  test("and turns into the light theme's grid line, not an invisible white", async () => {
    const tracks = await gaugeTracksUnderTheme("light");
    expect(tracks.length).toBeGreaterThan(0);
    for (const track of tracks) {
      expect(track).toBe("#e4e4e7");
      expect(track).not.toContain("255, 255, 255");
    }
  });

  // ── Chart tooltip ──────────────────────────────────────────────────────────

  /**
   * Recharts inline-styles its tooltip, so it is one of the surfaces that cannot
   * read the CSS tokens and has to be handed a palette. Left hardcoded, the dark
   * card stayed dark on a light page — dark ink on a near-black box.
   */
  async function tooltipStyleUnderTheme(theme: "dark" | "light") {
    document.documentElement.classList.remove("dark", "light");
    document.documentElement.classList.add(theme);
    mockGlobalFetch({ "/api/admin/audit": { ok: true, json: { events: [] } } });

    let result: ReturnType<typeof render>;
    await act(async () => {
      result = render(<OverviewTab user={{ username: "admin", role: "admin" }} />);
    });
    const tooltip = result!.container.querySelector("[data-testid='mock-tooltip']");
    return { bg: tooltip?.getAttribute("data-bg"), color: tooltip?.getAttribute("data-color") };
  }

  test("the query-volume tooltip is dark-on-dark in the dark theme", async () => {
    const { bg, color } = await tooltipStyleUnderTheme("dark");
    expect(bg).toBe("#18181b");
    expect(color).toBe("#a1a1aa");
  });

  test("and light-on-white in the light theme", async () => {
    const { bg, color } = await tooltipStyleUnderTheme("light");
    expect(bg).toBe("#ffffff");
    expect(color).toBe("#3f3f46");
  });
});
