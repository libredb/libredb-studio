import "../../setup-dom";
import "../../helpers/mock-sonner";
import { resetMockSearchParams, setMockSearchParams } from "../../helpers/mock-navigation";
import { mockGlobalFetch, restoreGlobalFetch } from "../../helpers/mock-fetch";

import { mock } from "bun:test";
import { setupRechartssMock, setupFramerMotionMock } from "../../helpers/mock-monaco";

setupRechartssMock();
setupFramerMotionMock();

// ---- Trackable mock functions ----
const mockRefresh = mock(() => {});
const mockKillSession = mock(() => true);
const mockRunMaintenance = mock(() => true);

// ---- Override objects ----
let monitoringOverride: Record<string, unknown> = {};
let mockConnectionsList: Record<string, unknown>[] = [
  {
    id: "c1",
    name: "PG Dev",
    type: "postgres",
    host: "localhost",
    port: 5432,
    database: "dev",
    createdAt: new Date(),
  },
];
let mockActiveConnectionId: string | null = "c1";

// The capabilities the selected connection's provider declares. `null` is the
// state before `/api/db/provider-meta` answers, and the state it stays in when
// that request fails (#282).
let mockMetadata: { capabilities: Record<string, unknown>; labels?: Record<string, string> } | null = {
  capabilities: { supportsMaintenance: true, maintenanceOperations: ["analyze", "vacuum", "reindex", "kill"] },
};

const defaultSessions = [
  {
    pid: 1234,
    user: "admin",
    state: "active",
    activity: "active",
    query: "SELECT 1",
    duration: "00:01:00",
    durationMs: 60000,
    database: "dev",
  },
];

const defaultTables = [
  {
    tableName: "users",
    schemaName: "public",
    rowCount: 1000,
    tableSize: "16 MB",
    totalSize: "20 MB",
    bloatRatio: 5,
  },
];

// The options the tab asked for, so a test can assert that a provider whose rows
// are derived groupings never requests tables at all (#459).
let lastMonitoringOptions: Record<string, unknown> | undefined;
// The declaration read's failure, when a case makes it fail.
let mockMetadataError: string | null = null;
// The connection and database the tab monitors, so a server-level connection's database is asserted (#1530), and
// whether it asks the hook to read the monitoring panels.
let lastMonitored: { connection: unknown; catalog?: string; readsPanels?: boolean } | undefined;
// Every one of them in order, so a case can assert that nothing was read before the database was known.
const monitoredCalls: { connection: unknown; catalog?: string; readsPanels?: boolean }[] = [];

// The databases a server-level connection lists, and the one the studio chose last (#1530). The real
// hook is kept before the module is mocked, so one case can drive it against a refused list.
import * as realCatalogs from "@/hooks/use-catalogs";
const realUseCatalogs = realCatalogs.useCatalogs;
let mockCatalogs: { catalogs: string[]; catalog?: string } = { catalogs: [] };
const mockSetCatalog = mock((_catalog: string) => {});
const mockedCatalogs = () => ({ ...mockCatalogs, error: null, retry: () => {}, setCatalog: mockSetCatalog });
const mockUseCatalogs = mock(mockedCatalogs as (...args: Parameters<typeof realUseCatalogs>) => unknown);
mock.module("@/hooks/use-catalogs", () => ({ useCatalogs: mockUseCatalogs }));

mock.module("@/hooks/use-monitoring-data", () => ({
  useMonitoringData: mock(
    (_conn: unknown, options?: Record<string, unknown>, catalog?: string, readsPanels?: boolean) => {
      lastMonitoringOptions = options;
      lastMonitored = { connection: _conn, catalog, readsPanels };
      monitoredCalls.push(lastMonitored);
      return {
        data: {
          activeSessions: defaultSessions,
          tables: defaultTables,
        },
        loading: false,
        error: null,
        refresh: mockRefresh,
        killSession: mockKillSession,
        runMaintenance: mockRunMaintenance,
        // The tab reads the outcome (#1418). Derived from the boolean mock above, so every case that drives or asserts
        // on `mockRunMaintenance` reads as before; a case that needs a reason overrides this through `monitoringOverride`.
        runMaintenanceOutcome: async (...args: unknown[]) => ({
          success: await (mockRunMaintenance as unknown as (...call: unknown[]) => boolean)(...args),
        }),
        maintenanceReport: null,
        ...monitoringOverride,
      };
    },
  ),
}));

mock.module("@/hooks/use-provider-metadata", () => ({
  useProviderMetadata: mock(() => ({ metadata: mockMetadata, isLoading: false, error: mockMetadataError })),
}));

mock.module("@/lib/storage", () => ({
  storage: {
    getConnections: mock(() => mockConnectionsList),
    getActiveConnectionId: mock(() => mockActiveConnectionId),
    getDismissedSeeds: mock(() => []),
    // Read by the real useCatalogs on a server-level connection (#1530).
    getActiveCatalog: mock(() => null),
    setActiveCatalog: mock(() => {}),
  },
}));

import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { act, cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { renderWithEngineCatalog as render } from "../../helpers/engine-catalog";
import React from "react";

import { OperationsTab } from "@/components/admin/tabs/OperationsTab";
import { randomUUID } from "node:crypto";
import { packageEngineCapabilities } from "../../helpers/package-engine-capabilities";
import { plantedClientCatalog, publishedClientCatalog, publishedEngine } from "../../helpers/planted-client-catalog";
import {
  SYNTHETIC_ENTITY_CAPABILITIES,
  SYNTHETIC_PREVIEW,
  SYNTHETIC_REFUSED_PREVIEW,
} from "../../fixtures/maintenance-entity-operations";

/**
 * Confirm a whole-database run in its dialog (#1438). The dialog's own button carries the card's
 * name, and nothing is sent before it is pressed.
 */
async function confirmWholeDatabaseRun(view: ReturnType<typeof render>, name: string) {
  expect(mockRunMaintenance).not.toHaveBeenCalled();
  const dialog = view.getByRole("alertdialog");
  await act(async () => {
    fireEvent.click(within(dialog).getByRole("button", { name }));
  });
}

// =============================================================================
// Test data
// =============================================================================

const multiSessions = [
  {
    pid: 100,
    user: "admin",
    state: "active",
    activity: "active",
    query: "SELECT 1",
    duration: "00:00:05",
    durationMs: 5000,
    database: "dev",
  },
  {
    pid: 101,
    user: "user1",
    state: "idle",
    activity: "idle",
    query: "",
    duration: "00:00:10",
    durationMs: 10000,
    database: "dev",
  },
  {
    pid: 102,
    user: "user2",
    state: "idle in transaction",
    activity: "idle-in-transaction",
    query: "UPDATE users SET x=1",
    duration: "00:02:00",
    durationMs: 120000,
    database: "dev",
  },
  {
    pid: 103,
    user: "user3",
    state: "idle in transaction (aborted)",
    activity: "idle-in-transaction",
    query: "INSERT INTO t",
    duration: "00:00:30",
    durationMs: 30000,
    database: "dev",
  },
  {
    pid: 104,
    user: "user4",
    state: "fastpath function call",
    activity: "other",
    query: "",
    duration: "00:00:01",
    durationMs: 1000,
    database: "dev",
    waitEventType: "Lock",
  },
];

const multiTables = [
  { tableName: "users", schemaName: "public", rowCount: 1000, tableSize: "16 MB", totalSize: "20 MB", bloatRatio: 5 },
  {
    tableName: "orders",
    schemaName: "public",
    rowCount: 50000,
    tableSize: "128 MB",
    totalSize: "200 MB",
    bloatRatio: 25,
  },
  { tableName: "products", schemaName: "public", rowCount: 200, tableSize: "2 MB", totalSize: "3 MB", bloatRatio: 0 },
];

// =============================================================================
// OperationsTab Tests
// =============================================================================

describe("OperationsTab", () => {
  beforeEach(() => {
    // Reset overrides
    monitoringOverride = {};
    mockConnectionsList = [
      {
        id: "c1",
        name: "PG Dev",
        type: "postgres",
        host: "localhost",
        port: 5432,
        database: "dev",
        createdAt: new Date(),
      },
    ];
    mockActiveConnectionId = "c1";
    mockMetadata = {
      capabilities: { supportsMaintenance: true, maintenanceOperations: ["analyze", "vacuum", "reindex", "kill"] },
    };

    // Clear mocks
    mockRefresh.mockClear();
    mockKillSession.mockClear();
    mockKillSession.mockImplementation(() => true);
    mockRunMaintenance.mockClear();
    mockRunMaintenance.mockImplementation(() => true);
    lastMonitoringOptions = undefined;
    lastMonitored = undefined;
    monitoredCalls.length = 0;
    mockMetadataError = null;
    mockCatalogs = { catalogs: [] };
    mockUseCatalogs.mockImplementation(mockedCatalogs);
    mockSetCatalog.mockClear();
    resetMockSearchParams();
  });

  afterEach(() => {
    cleanup();
    resetMockSearchParams();
  });

  // =========================================================================
  // Existing rendering tests
  // =========================================================================

  test("renders connection selector", async () => {
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OperationsTab />);
    });
    const { queryByText } = renderResult!;
    expect(queryByText("PG Dev")).not.toBeNull();
  });

  test("shows global operations section", async () => {
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OperationsTab />);
    });
    const { queryByText } = renderResult!;
    expect(queryByText("Global Operations")).not.toBeNull();
    expect(queryByText("Update Statistics")).not.toBeNull();
    expect(queryByText("Reclaim Space")).not.toBeNull();
    expect(queryByText("Rebuild Indexes")).not.toBeNull();
  });

  test("shows tables panel with table list", async () => {
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OperationsTab />);
    });
    const { queryByText } = renderResult!;
    expect(queryByText("Tables (1)")).not.toBeNull();
    expect(queryByText("users")).not.toBeNull();
  });

  test("shows sessions panel with session list", async () => {
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OperationsTab />);
    });
    const { queryByText } = renderResult!;
    expect(queryByText("Sessions (1)")).not.toBeNull();
    expect(queryByText("1234")).not.toBeNull();
  });

  test("maintenance buttons present", async () => {
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OperationsTab />);
    });
    const { queryByText } = renderResult!;
    expect(queryByText("Run Analyze")).not.toBeNull();
    expect(queryByText("Run Vacuum")).not.toBeNull();
    expect(queryByText("Run Reindex")).not.toBeNull();
  });

  // ── Maintenance controls are gated on declared capability (#282) ──────────
  //
  // `/api/db/maintenance` short-circuits on the capability, so an ungated button
  // can only ever answer HTTP 400. This is the same gate #272 put on the
  // monitoring Tables tab; this tab is its untouched twin, and the affected set is
  // broad — Druid and the embedded engine declare no maintenance at all, and
  // MySQL, MSSQL, ClickHouse, Oracle and Redis declare neither vacuum nor reindex.

  test("renders only the operations the provider declares", async () => {
    mockMetadata = { capabilities: { supportsMaintenance: true, maintenanceOperations: ["analyze"] } };
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OperationsTab />);
    });
    const { queryByText } = renderResult!;

    expect(queryByText("Run Analyze")).not.toBeNull();
    expect(queryByText("Run Vacuum")).toBeNull();
    expect(queryByText("Run Reindex")).toBeNull();
  });

  test("hides the whole maintenance group when the provider declares none", async () => {
    mockMetadata = { capabilities: { supportsMaintenance: false, maintenanceOperations: [] } };
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OperationsTab />);
    });
    const { queryByText } = renderResult!;

    expect(queryByText("Global Operations")).toBeNull();
    expect(queryByText("Run Analyze")).toBeNull();
    expect(queryByText("Run Vacuum")).toBeNull();
    expect(queryByText("Run Reindex")).toBeNull();
  });

  test("hides the controls while the capabilities are unknown", async () => {
    // Undefined covers both the moment before /api/db/provider-meta answers and
    // the case where it failed. Failing open would put the dead buttons back on
    // exactly the connections this gate exists for, which is how #272 reasoned.
    mockMetadata = null;
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OperationsTab />);
    });
    const { queryByText } = renderResult!;

    expect(queryByText("Run Analyze")).toBeNull();
    expect(queryByText("Global Operations")).toBeNull();
  });

  test("hides the per-table maintenance buttons the provider does not declare", async () => {
    mockMetadata = { capabilities: { supportsMaintenance: true, maintenanceOperations: ["analyze"] } };
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OperationsTab />);
    });
    const { container } = renderResult!;

    const titles = Array.from(container.querySelectorAll("button")).map((b) => b.getAttribute("title"));
    expect(titles).toContain("Analyze");
    expect(titles).not.toContain("Vacuum");
  });

  // ── Global maintenance cards speak the provider's language (#427) ─────────
  //
  // The six analyze/vacuum global ProviderLabels fields were declared in the type,
  // set by four providers, and read by no component: Redis rendered Postgres's
  // "Update Statistics / Updates query planner statistics for all tables".

  test("renders the provider's own global maintenance wording", async () => {
    mockMetadata = {
      capabilities: { supportsMaintenance: true, maintenanceOperations: ["analyze", "vacuum"] },
      labels: {
        analyzeGlobalLabel: "Run Info",
        analyzeGlobalTitle: "Server Info",
        analyzeGlobalDesc: "Get Redis server information and statistics.",
        vacuumGlobalLabel: "Run Memory Doctor",
        vacuumGlobalTitle: "Memory Doctor",
        vacuumGlobalDesc: "Analyzes memory usage and reports issues.",
      },
    };
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OperationsTab />);
    });
    const { queryByText } = renderResult!;

    expect(queryByText("Run Info")).not.toBeNull();
    expect(queryByText("Server Info")).not.toBeNull();
    expect(queryByText("Get Redis server information and statistics.")).not.toBeNull();
    expect(queryByText("Run Memory Doctor")).not.toBeNull();
    expect(queryByText("Memory Doctor")).not.toBeNull();
    expect(queryByText("Analyzes memory usage and reports issues.")).not.toBeNull();

    // The Postgres wording must be gone, not merely joined.
    expect(queryByText("Run Analyze")).toBeNull();
    expect(queryByText("Update Statistics")).toBeNull();
    expect(queryByText("Reclaim Space")).toBeNull();
  });

  test("renders the rows a maintenance result carried", async () => {
    monitoringOverride = {
      maintenanceReport: {
        fields: ["section", "key", "value"],
        rows: [
          { section: "Server", key: "redis_version", value: "7.2.4" },
          { section: "Clients", key: "connected_clients", value: "12" },
        ],
      },
    };
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OperationsTab />);
    });
    const { queryByText, getByTestId } = renderResult!;
    const table = getByTestId("maintenance-result");

    expect(queryByText("Result (2)")).not.toBeNull();
    expect(within(table).queryByText("Section")).not.toBeNull();
    expect(within(table).queryByText("Key")).not.toBeNull();
    expect(within(table).queryByText("Value")).not.toBeNull();
    expect(within(table).queryByText("redis_version")).not.toBeNull();
    expect(within(table).queryByText("7.2.4")).not.toBeNull();
    expect(within(table).queryByText("connected_clients")).not.toBeNull();
    expect(within(table).queryByText("12")).not.toBeNull();
  });

  test("a maintenance row without a column called constructor leaves its cell empty", async () => {
    monitoringOverride = {
      maintenanceReport: { fields: ["id", "constructor"], rows: [{ id: 1, constructor: "Lotus" }, { id: 2 }] },
    };
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OperationsTab />);
    });
    const cells = [...renderResult!.getByTestId("maintenance-result").querySelectorAll("td")];

    expect(cells.map((cell) => cell.textContent)).toEqual(["1", "Lotus", "2", ""]);
  });

  test("falls back to the generic wording when the provider ships no labels", async () => {
    mockMetadata = {
      capabilities: { supportsMaintenance: true, maintenanceOperations: ["analyze", "vacuum"] },
    };
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OperationsTab />);
    });
    const { queryByText } = renderResult!;

    expect(queryByText("Run Analyze")).not.toBeNull();
    expect(queryByText("Update Statistics")).not.toBeNull();
    expect(queryByText("Updates query planner statistics for all tables.")).not.toBeNull();
    expect(queryByText("Run Vacuum")).not.toBeNull();
    expect(queryByText("Reclaim Space")).not.toBeNull();
    expect(queryByText("Removes dead rows and returns space to the OS.")).not.toBeNull();
  });

  test("renders the provider's own global reindex wording (#464)", async () => {
    // Couchbase's `reindex` builds deferred GSI indexes for one keyspace, which the
    // hardcoded PostgreSQL copy described in none of its three strings.
    mockMetadata = {
      capabilities: { supportsMaintenance: true, maintenanceOperations: ["reindex"] },
      labels: {
        reindexGlobalLabel: "Build Indexes",
        reindexGlobalTitle: "Build Deferred GSI Indexes",
        reindexGlobalDesc: "Runs BUILD INDEX for the deferred global secondary indexes of one collection.",
      },
    };
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OperationsTab />);
    });
    const { queryByText } = renderResult!;

    expect(queryByText("Build Indexes")).not.toBeNull();
    expect(queryByText("Build Deferred GSI Indexes")).not.toBeNull();
    expect(queryByText("Runs BUILD INDEX for the deferred global secondary indexes of one collection.")).not.toBeNull();

    // The Postgres wording must be gone, not merely joined.
    expect(queryByText("Run Reindex")).toBeNull();
    expect(queryByText("Rebuild Indexes")).toBeNull();
    expect(queryByText("Reconstructs all indexes in the database.")).toBeNull();
  });

  test("falls back to the generic reindex wording when the provider declares no triad", async () => {
    // The triad is optional on the published `ProviderLabels`, and `metadata` can
    // carry capabilities with no labels at all, so both cases keep the old strings.
    mockMetadata = {
      capabilities: { supportsMaintenance: true, maintenanceOperations: ["reindex"] },
      labels: { analyzeGlobalLabel: "Run Analyze" },
    };
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OperationsTab />);
    });
    const { queryByText } = renderResult!;

    expect(queryByText("Run Reindex")).not.toBeNull();
    expect(queryByText("Rebuild Indexes")).not.toBeNull();
    expect(queryByText("Reconstructs all indexes in the database.")).not.toBeNull();
  });

  test("warning card present", async () => {
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OperationsTab />);
    });
    const { queryByText } = renderResult!;
    expect(queryByText("Warning")).not.toBeNull();
    expect(queryByText(/resource-intensive/)).not.toBeNull();
  });

  test("shows table size information", async () => {
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OperationsTab />);
    });
    const { queryByText } = renderResult!;
    expect(queryByText("16 MB")).not.toBeNull();
  });

  test("shows session user info", async () => {
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OperationsTab />);
    });
    const { queryByText } = renderResult!;
    expect(queryByText("admin")).not.toBeNull();
  });

  test("shows session query info", async () => {
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OperationsTab />);
    });
    const { container } = renderResult!;
    expect(container.textContent).toContain("SELECT 1");
  });

  test("shows session duration", async () => {
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OperationsTab />);
    });
    const { container } = renderResult!;
    expect(container.textContent).toContain("00:01:00");
  });

  test("shows row count for tables", async () => {
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OperationsTab />);
    });
    const { container } = renderResult!;
    expect(container.textContent).toMatch(/1,?000/);
  });

  test("shows connection type in selector", async () => {
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OperationsTab />);
    });
    const { container } = renderResult!;
    expect(container.textContent).toContain("(PostgreSQL)");
  });

  test("shows session state as Active badge", async () => {
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OperationsTab />);
    });
    const { container } = renderResult!;
    expect(container.textContent).toContain("Active");
  });

  // =========================================================================
  // Empty state: no connections
  // =========================================================================

  test("shows empty state when no connections", async () => {
    mockConnectionsList = [];
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OperationsTab />);
    });
    const { queryByText } = renderResult!;
    expect(queryByText("No Database Connections")).not.toBeNull();
    expect(queryByText(/add a database connection/i)).not.toBeNull();
  });

  // =========================================================================
  // Error state
  // =========================================================================

  test("shows error message when error and no data", async () => {
    monitoringOverride = { data: null, error: "Connection refused" };
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OperationsTab />);
    });
    const { queryByText } = renderResult!;
    expect(queryByText("Connection refused")).not.toBeNull();
  });

  // =========================================================================
  // Loading state
  // =========================================================================

  test("shows loading skeletons when loading with no data", async () => {
    monitoringOverride = {
      data: { activeSessions: [], tables: [] },
      loading: true,
    };
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OperationsTab />);
    });
    const { container } = renderResult!;
    // At minimum, the component renders skeleton placeholders when loading
    expect(container.textContent).toContain("Tables (0)");
    expect(container.textContent).toContain("Sessions (0)");
  });

  // =========================================================================
  // Empty sessions / empty tables
  // =========================================================================

  test("shows no sessions message when empty", async () => {
    monitoringOverride = {
      data: { activeSessions: [], tables: defaultTables },
    };
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OperationsTab />);
    });
    const { queryByText } = renderResult!;
    expect(queryByText("No active sessions found.")).not.toBeNull();
  });

  // =========================================================================
  // Table search filter
  // =========================================================================

  test("filters tables by search input", async () => {
    monitoringOverride = {
      data: { activeSessions: defaultSessions, tables: multiTables },
    };
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OperationsTab />);
    });
    const { container, queryByText } = renderResult!;

    // All 3 tables visible initially
    expect(queryByText("Tables (3)")).not.toBeNull();
    expect(queryByText("users")).not.toBeNull();
    expect(queryByText("orders")).not.toBeNull();
    expect(queryByText("products")).not.toBeNull();

    // Type in filter input
    const filterInput = container.querySelector('input[placeholder="Filter..."]') as HTMLInputElement;
    expect(filterInput).not.toBeNull();
    await act(async () => {
      fireEvent.change(filterInput, { target: { value: "ord" } });
    });

    // Only 'orders' should match
    expect(queryByText("orders")).not.toBeNull();
    expect(queryByText("users")).toBeNull();
    expect(queryByText("products")).toBeNull();
  });

  test("shows no tables found when filter matches nothing", async () => {
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OperationsTab />);
    });
    const { container, queryByText } = renderResult!;

    const filterInput = container.querySelector('input[placeholder="Filter..."]') as HTMLInputElement;
    await act(async () => {
      fireEvent.change(filterInput, { target: { value: "zzz_nonexistent" } });
    });
    expect(queryByText("No tables found.")).not.toBeNull();
  });

  // =========================================================================
  // Bloat ratio badge
  // =========================================================================

  test("shows bloat ratio badge for high-bloat tables", async () => {
    monitoringOverride = {
      data: { activeSessions: defaultSessions, tables: multiTables },
    };
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OperationsTab />);
    });
    const { container } = renderResult!;

    // 'orders' table has 25% bloat (>10%) — should show badge
    expect(container.textContent).toContain("25% bloat");
    // 'products' table has 0% bloat — no bloat badge (only one bloat badge total)
    const bloatBadges = container.textContent!.match(/\d+% bloat/g) || [];
    expect(bloatBadges).toEqual(["25% bloat"]);
  });

  // =========================================================================
  // Session state badge variants
  // =========================================================================

  test("renders correct badges for different session states", async () => {
    monitoringOverride = {
      data: { activeSessions: multiSessions, tables: defaultTables },
    };
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OperationsTab />);
    });
    const { container } = renderResult!;
    const text = container.textContent || "";

    expect(text).toContain("Active");
    expect(text).toContain("Idle");
    expect(text).toContain("Idle TX");
    expect(text).toContain("Abort");
    // Default state — 'fastpath function call'
    expect(text).toContain("fastpath function call");
  });

  // =========================================================================
  // Session summary counts
  // =========================================================================

  test("shows correct session summary counts", async () => {
    monitoringOverride = {
      data: { activeSessions: multiSessions, tables: defaultTables },
    };
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OperationsTab />);
    });
    const { container } = renderResult!;
    const text = container.textContent || "";

    // multiSessions: 1 active, 1 idle, 2 idle in tx, and the fastpath row is other, so Wait stays 0.
    // Its Lock wait is not a wait: the session is not active (#1426).
    expect(text).toContain("Sessions (5)");
    expect(renderResult!.getByTestId("operations-session-stat-active").textContent).toBe("1");
    expect(renderResult!.getByTestId("operations-session-stat-idle").textContent).toBe("1");
    expect(renderResult!.getByTestId("operations-session-stat-in-tx").textContent).toBe("2");
    expect(renderResult!.getByTestId("operations-session-stat-wait").textContent).toBe("0");
  });

  test("MySQL, Oracle, SQL Server and Redis shaped rows count from activity", async () => {
    monitoringOverride = {
      data: {
        activeSessions: [
          {
            pid: 1,
            user: "u",
            database: "db",
            state: "Query",
            activity: "active",
            query: "",
            duration: "1s",
            durationMs: 1,
          },
          {
            pid: 2,
            user: "u",
            database: "db",
            state: "Sleep",
            activity: "idle",
            query: "",
            duration: "1s",
            durationMs: 1,
          },
          {
            pid: 3,
            user: "u",
            database: "db",
            state: "ACTIVE",
            activity: "waiting",
            query: "",
            duration: "1s",
            durationMs: 1,
          },
          {
            pid: 4,
            user: "u",
            database: "db",
            state: "running",
            activity: "active",
            query: "",
            duration: "1s",
            durationMs: 1,
          },
          { pid: 5, user: "u", database: "db", state: "N", activity: "idle", query: "", duration: "1s", durationMs: 1 },
        ],
        tables: defaultTables,
      },
    };
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OperationsTab />);
    });
    expect(renderResult!.getByTestId("operations-session-stat-active").textContent).toBe("2");
    expect(renderResult!.getByTestId("operations-session-stat-idle").textContent).toBe("2");
    expect(renderResult!.getByTestId("operations-session-stat-in-tx").textContent).toBe("0");
    expect(renderResult!.getByTestId("operations-session-stat-wait").textContent).toBe("1");
  });

  test("a session list the engine did not classify reads N/A", async () => {
    monitoringOverride = {
      data: {
        activeSessions: [
          { pid: 1, user: "u", database: "db", state: "Sleep", query: "", duration: "1s", durationMs: 1 },
        ],
        tables: defaultTables,
      },
    };
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OperationsTab />);
    });
    expect(renderResult!.getByTestId("operations-session-stat-active").textContent).toBe("N/A");
    expect(renderResult!.getByTestId("operations-session-stat-wait").textContent).toBe("N/A");
  });

  // =========================================================================
  // Refresh button
  // =========================================================================

  test("refresh button calls refresh", async () => {
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OperationsTab />);
    });
    const { queryByText } = renderResult!;

    const refreshBtn = queryByText("Refresh");
    expect(refreshBtn).not.toBeNull();
    await act(async () => {
      fireEvent.click(refreshBtn!.closest("button")!);
    });
    expect(mockRefresh).toHaveBeenCalledTimes(1);
  });

  // =========================================================================
  // handleRunMaintenance — success
  // =========================================================================

  test("handleRunMaintenance success adds success log entry", async () => {
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OperationsTab />);
    });
    const { queryByText } = renderResult!;

    // Click "Run Analyze"
    const analyzeBtn = queryByText("Run Analyze");
    expect(analyzeBtn).not.toBeNull();
    await act(async () => {
      fireEvent.click(analyzeBtn!.closest("button")!);
    });
    await confirmWholeDatabaseRun(renderResult!, "Run Analyze");

    expect(mockRunMaintenance).toHaveBeenCalledWith("analyze", undefined, undefined);
    // Operation log should appear with success
    expect(queryByText("Operation Log (this session)")).not.toBeNull();
    expect(queryByText("ANALYZE")).not.toBeNull();
  });

  test("handleRunMaintenance vacuum", async () => {
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OperationsTab />);
    });
    const { queryByText } = renderResult!;

    const vacuumBtn = queryByText("Run Vacuum");
    await act(async () => {
      fireEvent.click(vacuumBtn!.closest("button")!);
    });
    await confirmWholeDatabaseRun(renderResult!, "Run Vacuum");
    expect(mockRunMaintenance).toHaveBeenCalledWith("vacuum", undefined, undefined);
    expect(queryByText("VACUUM")).not.toBeNull();
  });

  test("handleRunMaintenance reindex", async () => {
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OperationsTab />);
    });
    const { queryByText } = renderResult!;

    const reindexBtn = queryByText("Run Reindex");
    await act(async () => {
      fireEvent.click(reindexBtn!.closest("button")!);
    });
    await confirmWholeDatabaseRun(renderResult!, "Run Reindex");
    expect(mockRunMaintenance).toHaveBeenCalledWith("reindex", undefined, undefined);
    expect(queryByText("REINDEX")).not.toBeNull();
  });

  // =========================================================================
  // handleRunMaintenance — failure (returns false)
  // =========================================================================

  test("handleRunMaintenance failure shows failure in log", async () => {
    mockRunMaintenance.mockImplementation(() => false);
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OperationsTab />);
    });
    const { queryByText, container } = renderResult!;

    const analyzeBtn = queryByText("Run Analyze");
    await act(async () => {
      fireEvent.click(analyzeBtn!.closest("button")!);
    });
    await confirmWholeDatabaseRun(renderResult!, "Run Analyze");

    expect(queryByText("ANALYZE")).not.toBeNull();
    // The log entry should show — the component uses XCircle icon for failure
    // We verify the log appears
    expect(queryByText("Operation Log (this session)")).not.toBeNull();
    // Target is 'all' for global operation
    expect(container.textContent).toContain("all");
  });

  // =========================================================================
  // handleRunMaintenance — exception (catch block)
  // =========================================================================

  test("handleRunMaintenance exception adds failure log entry", async () => {
    mockRunMaintenance.mockImplementation(() => {
      throw new Error("DB error");
    });
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OperationsTab />);
    });
    const { queryByText } = renderResult!;

    const analyzeBtn = queryByText("Run Analyze");
    await act(async () => {
      fireEvent.click(analyzeBtn!.closest("button")!);
    });
    await confirmWholeDatabaseRun(renderResult!, "Run Analyze");

    // Log should appear with failure entry
    expect(queryByText("Operation Log (this session)")).not.toBeNull();
    expect(queryByText("ANALYZE")).not.toBeNull();
  });

  // =========================================================================
  // Whole-database confirmation (#1438)
  // =========================================================================

  test.each([
    ["Run Analyze", "ANALYZE"],
    ["Run Vacuum", "VACUUM"],
    ["Run Reindex", "REINDEX"],
  ])("%s asks first, naming the operation, the connection and the database, and sends nothing", async (label, verb) => {
    let view: ReturnType<typeof render>;
    await act(async () => {
      view = render(<OperationsTab />);
    });
    await act(async () => {
      fireEvent.click(view!.getByRole("button", { name: label }));
    });

    const dialog = view!.getByRole("alertdialog");
    expect(dialog.textContent).toContain(`${label}?`);
    expect(dialog.textContent).toContain(verb);
    expect(dialog.textContent).toContain("PG Dev");
    expect(dialog.textContent).toContain("Database: dev");
    expect(mockRunMaintenance).not.toHaveBeenCalled();
  });

  test("cancelling the whole-database confirmation sends nothing", async () => {
    let view: ReturnType<typeof render>;
    await act(async () => {
      view = render(<OperationsTab />);
    });
    await act(async () => {
      fireEvent.click(view!.getByRole("button", { name: "Run Reindex" }));
    });
    await act(async () => {
      fireEvent.click(within(view!.getByRole("alertdialog")).getByRole("button", { name: "Cancel" }));
    });

    expect(view!.queryByRole("alertdialog")).toBeNull();
    expect(mockRunMaintenance).not.toHaveBeenCalled();
  });

  test("confirming sends exactly one request for the whole database", async () => {
    let view: ReturnType<typeof render>;
    await act(async () => {
      view = render(<OperationsTab />);
    });
    await act(async () => {
      fireEvent.click(view!.getByRole("button", { name: "Run Vacuum" }));
    });
    await confirmWholeDatabaseRun(view!, "Run Vacuum");

    expect(mockRunMaintenance).toHaveBeenCalledTimes(1);
    expect(mockRunMaintenance).toHaveBeenCalledWith("vacuum", undefined, undefined);
  });

  test("a connection with no database names none in the confirmation", async () => {
    mockConnectionsList = [{ ...mockConnectionsList[0], database: undefined }];
    let view: ReturnType<typeof render>;
    await act(async () => {
      view = render(<OperationsTab />);
    });
    await act(async () => {
      fireEvent.click(view!.getByRole("button", { name: "Run Analyze" }));
    });

    expect(view!.getByRole("alertdialog").textContent).not.toContain("Database:");
  });

  // =========================================================================
  // The connected server's maintenance (#1387)
  // =========================================================================

  test("the monitoring payload's maintenance replaces the declared set, so a refused operation has no control", async () => {
    // CockroachDB v26.3.2 as the connected provider measured it: a per-row Analyze and nothing else.
    monitoringOverride = {
      data: {
        activeSessions: defaultSessions,
        tables: defaultTables,
        maintenance: {
          maintenanceOperations: ["analyze", "kill"],
          maintenanceOperationSpecs: {
            analyze: { label: "Analyze Table", perEntity: true, global: false },
            kill: { label: "Terminate Backend", perEntity: false, global: false },
          },
        },
      },
    };
    let view: ReturnType<typeof render>;
    await act(async () => {
      view = render(<OperationsTab />);
    });

    expect(view!.queryByText("Run Analyze")).toBeNull();
    expect(view!.queryByText("Run Vacuum")).toBeNull();
    expect(view!.queryByText("Run Reindex")).toBeNull();
    const titles = [...view!.container.querySelectorAll("button[title]")].map((b) => b.getAttribute("title"));
    expect(titles).toContain("Analyze Table");
    expect(titles).not.toContain("Vacuum Table");
  });

  // =========================================================================
  // handleRunMaintenance — per-table operation
  // =========================================================================

  test("handleRunMaintenance for specific table", async () => {
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OperationsTab />);
    });
    const { container } = renderResult!;

    // Find the table row for 'users' and click its analyze button (first icon button)
    const tableRows = container.querySelectorAll(".divide-y > div");
    const usersRow = Array.from(tableRows).find((row) => row.textContent?.includes("users"));
    expect(usersRow).not.toBeNull();

    const buttons = usersRow!.querySelectorAll("button");
    // First button is Analyze, second is Vacuum
    expect(buttons.length).toBeGreaterThanOrEqual(2);
    await act(async () => {
      fireEvent.click(buttons[0]!);
    });

    expect(mockRunMaintenance).toHaveBeenCalledWith("analyze", "users", "public");
  });

  test("per-table vacuum button calls runMaintenance with table name", async () => {
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OperationsTab />);
    });
    const { container } = renderResult!;

    const tableRows = container.querySelectorAll(".divide-y > div");
    const usersRow = Array.from(tableRows).find((row) => row.textContent?.includes("users"));
    const buttons = usersRow!.querySelectorAll("button");
    await act(async () => {
      fireEvent.click(buttons[1]!);
    });

    expect(mockRunMaintenance).toHaveBeenCalledWith("vacuum", "users", "public");
  });

  // =========================================================================
  // Kill session flow
  // =========================================================================

  test("kill button opens confirmation dialog", async () => {
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OperationsTab />);
    });
    const { container, baseElement } = renderResult!;

    // Find the session row by PID 1234
    const cells = container.querySelectorAll("td");
    const pidCell = Array.from(cells).find((td) => td.textContent?.includes("1234"));
    expect(pidCell).not.toBeNull();
    const row = pidCell!.closest("tr");
    const killBtn = row!.querySelector("td:last-child button");
    expect(killBtn).not.toBeNull();

    await act(async () => {
      fireEvent.click(killBtn!);
    });

    // Confirmation dialog should appear (may be portaled)
    const dialogText = baseElement.textContent || "";
    expect(dialogText).toContain("Terminate Session?");
    expect(dialogText).toContain("1234");
  });

  test("confirming kill calls killSession and adds log entry", async () => {
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OperationsTab />);
    });
    const { getByRole, baseElement } = renderResult!;

    const killBtn = getByRole("button", { name: "Terminate session 1234" });
    await act(async () => {
      fireEvent.click(killBtn!);
    });

    // Find and click "Terminate" button in the dialog
    const allButtons = baseElement.querySelectorAll("button");
    const terminateBtn = Array.from(allButtons).find((btn) => btn.textContent?.trim() === "Terminate");
    expect(terminateBtn).not.toBeNull();
    await act(async () => {
      fireEvent.click(terminateBtn!);
    });

    expect(mockKillSession).toHaveBeenCalledWith(1234);
    // Log entry should appear
    expect(baseElement.textContent).toContain("KILL");
    expect(baseElement.textContent).toContain("PID:1234");
  });

  test("cancel kill dialog does not call killSession", async () => {
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OperationsTab />);
    });
    const { container, baseElement } = renderResult!;

    // Click kill button
    const cells = container.querySelectorAll("td");
    const pidCell = Array.from(cells).find((td) => td.textContent?.includes("1234"));
    const row = pidCell!.closest("tr");
    const killBtn = row!.querySelector("td:last-child button");
    await act(async () => {
      fireEvent.click(killBtn!);
    });

    // Find and click "Cancel" button
    const allButtons = baseElement.querySelectorAll("button");
    const cancelBtn = Array.from(allButtons).find((btn) => btn.textContent?.trim() === "Cancel");
    expect(cancelBtn).not.toBeNull();
    await act(async () => {
      fireEvent.click(cancelBtn!);
    });

    expect(mockKillSession).not.toHaveBeenCalled();
  });

  // The package reads the sender from the statement's own comment; the card shows it, as text nobody verified.
  test("a session whose statement names its sender has it on a line of its own, and the others have none", async () => {
    const tags = [{ key: "application", value: "shop" }];
    const sender = { name: "shop", part: "orders#show", tags };
    monitoringOverride = {
      data: {
        activeSessions: [
          { ...defaultSessions[0], sender },
          { ...defaultSessions[0], pid: 1235, state: "idle", activity: "idle", sender },
          { ...defaultSessions[0], pid: 1236 },
        ],
        tables: defaultTables,
      },
    };
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OperationsTab />);
    });
    const { getByText, getByTestId } = renderResult!;

    const rows = Array.from(getByText("1234").closest("tbody")!.querySelectorAll("tr"), (row) => row.textContent ?? "");
    expect(rows).toHaveLength(5);
    expect(rows[1]).toStartWith("Sender: shop / orders#show");
    expect(rows[3]).toStartWith("Sender of last statement: shop / orders#show");
    expect(rows[4]).toStartWith("1236");
    expect(getByText("Sessions (3)")).not.toBeNull();
    expect(getByTestId("operations-session-stat-active").textContent).toBe("2");
  });

  test("the kill dialog names the sender and the application, and a session without a sender has neither", async () => {
    const sender = { name: "shop", part: "orders#show", tags: [{ key: "application", value: "shop" }] };
    monitoringOverride = {
      data: {
        activeSessions: [
          { ...defaultSessions[0], applicationName: "puma", sender },
          { ...defaultSessions[0], pid: 1235, applicationName: "puma" },
        ],
        tables: defaultTables,
      },
    };
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OperationsTab />);
    });
    const { getByRole } = renderResult!;
    const said = async (pid: number): Promise<string> => {
      await act(async () => {
        fireEvent.click(getByRole("button", { name: `Terminate session ${pid}` }));
      });
      const text = getByRole("alertdialog").textContent ?? "";
      await act(async () => {
        fireEvent.click(getByRole("button", { name: "Cancel" }));
      });
      return text;
    };

    expect(await said(1234)).toContain(
      "State: activeSender: shop / orders#showApplication name: pumaThe statement names its sender itself, and this is " +
        "not verified. The session may run another statement by now.This action",
    );
    expect(await said(1235)).toContain("State: activeThis action will forcefully end the connection");
  });

  // The dialog opens from state, with no AlertDialogTrigger for Radix to return to (#1198).
  test("cancelling the kill dialog puts focus back on the row's kill button", async () => {
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OperationsTab />);
    });
    const { getByRole, baseElement } = renderResult!;

    const killBtn = getByRole("button", { name: "Terminate session 1234" });
    killBtn.focus();
    await act(async () => {
      fireEvent.click(killBtn);
    });

    const cancelBtn = Array.from(baseElement.querySelectorAll("button")).find(
      (btn) => btn.textContent?.trim() === "Cancel",
    );
    expect(cancelBtn).not.toBeUndefined();
    await act(async () => {
      fireEvent.click(cancelBtn!);
    });

    await waitFor(() => expect(baseElement.textContent).not.toContain("Terminate Session?"));
    await waitFor(() => expect(document.activeElement).toBe(getByRole("button", { name: "Terminate session 1234" })));
    expect(mockKillSession).not.toHaveBeenCalled();
  });

  // =========================================================================
  // Session duration badge variants
  // =========================================================================

  test("session with >60s shows destructive duration badge", async () => {
    monitoringOverride = {
      data: {
        activeSessions: [
          {
            pid: 200,
            user: "u1",
            state: "active",
            query: "Q",
            duration: "00:02:00",
            durationMs: 120000,
            database: "dev",
          },
          { pid: 201, user: "u2", state: "idle", query: "", duration: "00:00:05", durationMs: 5000, database: "dev" },
        ],
        tables: defaultTables,
      },
    };
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OperationsTab />);
    });
    const { container } = renderResult!;
    const text = container.textContent || "";
    expect(text).toContain("00:02:00");
    expect(text).toContain("00:00:05");
  });

  // =========================================================================
  // Connection selection with saved active ID
  // =========================================================================

  test("selects saved active connection on mount", async () => {
    mockConnectionsList = [
      {
        id: "c1",
        name: "PG Dev",
        type: "postgres",
        host: "localhost",
        port: 5432,
        database: "dev",
        createdAt: new Date(),
      },
      {
        id: "c2",
        name: "Oracle Prod",
        type: "postgres",
        host: "localhost",
        port: 50000,
        database: "prod",
        createdAt: new Date(),
      },
    ];
    mockActiveConnectionId = "c2";
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OperationsTab />);
    });
    const { queryByText } = renderResult!;
    // Should show Oracle Prod as selected (savedId matches c2)
    expect(queryByText("Oracle Prod")).not.toBeNull();
  });

  test("falls back to first connection when savedId not found", async () => {
    mockActiveConnectionId = "nonexistent";
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OperationsTab />);
    });
    const { queryByText } = renderResult!;
    expect(queryByText("PG Dev")).not.toBeNull();
  });

  test("falls back to first connection when no savedId", async () => {
    mockActiveConnectionId = null;
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OperationsTab />);
    });
    const { queryByText } = renderResult!;
    expect(queryByText("PG Dev")).not.toBeNull();
  });

  // =========================================================================
  // Session with no query shows dash
  // =========================================================================

  test("session with no query shows dash", async () => {
    monitoringOverride = {
      data: {
        activeSessions: [
          {
            pid: 300,
            user: "admin",
            state: "idle",
            query: "",
            duration: "00:00:01",
            durationMs: 1000,
            database: "dev",
          },
        ],
        tables: defaultTables,
      },
    };
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OperationsTab />);
    });
    const { container } = renderResult!;
    // When query is empty, component shows '-'
    const cells = container.querySelectorAll("td");
    const queryCell = Array.from(cells).find((td) => td.textContent?.trim() === "-");
    expect(queryCell).not.toBeNull();
  });

  // =========================================================================
  // Loading skeletons — tables panel
  // =========================================================================

  test("shows loading skeletons in tables panel when loading=true and tables empty", async () => {
    monitoringOverride = {
      data: { activeSessions: defaultSessions, tables: [] },
      loading: true,
    };
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OperationsTab />);
    });
    const { container } = renderResult!;

    // The tables panel shows 5 Skeleton divs when loading && tables.length === 0
    const allSkeletons = container.querySelectorAll('[data-slot="skeleton"]');
    // Tables panel renders 5 skeletons; sessions panel has data so no skeletons there
    expect(allSkeletons.length).toBe(5);
    // Tables count header still shows 0
    expect(container.textContent).toContain("Tables (0)");
    // Sessions should render normally (not skeletons) since sessions have data
    expect(container.textContent).toContain("Sessions (1)");
  });

  // =========================================================================
  // Loading skeletons — sessions panel
  // =========================================================================

  test("shows loading skeletons in sessions panel when loading=true and sessions empty", async () => {
    monitoringOverride = {
      data: { activeSessions: [], tables: defaultTables },
      loading: true,
    };
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OperationsTab />);
    });
    const { container } = renderResult!;

    // The sessions panel shows 4 Skeleton divs when loading && sessions.length === 0
    const allSkeletons = container.querySelectorAll('[data-slot="skeleton"]');
    expect(allSkeletons.length).toBe(4);
    // Sessions count header still shows 0
    expect(container.textContent).toContain("Sessions (0)");
    // Tables should render normally since tables have data
    expect(container.textContent).toContain("Tables (1)");
    expect(container.textContent).toContain("users");
  });

  // =========================================================================
  // handleConnectionChange with non-existent connection id (guard)
  // =========================================================================

  test("handleConnectionChange with non-existent id does not change selection", async () => {
    // Use a non-existent savedId to test the guard in handleConnectionChange
    // When savedId doesn't match any connection, it falls back to first connection
    mockConnectionsList = [
      {
        id: "c1",
        name: "PG Dev",
        type: "postgres",
        host: "localhost",
        port: 5432,
        database: "dev",
        createdAt: new Date(),
      },
      {
        id: "c2",
        name: "Oracle Prod",
        type: "postgres",
        host: "localhost",
        port: 50000,
        database: "prod",
        createdAt: new Date(),
      },
    ];
    // Set savedId to a non-existent id
    mockActiveConnectionId = "nonexistent-id";
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OperationsTab />);
    });
    const { container } = renderResult!;

    // Since savedId doesn't match any connection, the guard falls back to first connection (PG Dev)
    expect(container.textContent).toContain("PG Dev");
    expect(container.textContent).toContain("(PostgreSQL)");

    // The component should not crash and should still render the monitoring data
    expect(container.textContent).toContain("Global Operations");
    expect(container.textContent).toContain("Sessions");
    expect(container.textContent).toContain("Tables");
  });

  // =========================================================================
  // handleConnectionChange via connection selector
  // =========================================================================

  test("changing connection in selector updates selection", async () => {
    mockConnectionsList = [
      {
        id: "c1",
        name: "PG Dev",
        type: "postgres",
        host: "localhost",
        port: 5432,
        database: "dev",
        createdAt: new Date(),
      },
      {
        id: "c2",
        name: "Oracle Prod",
        type: "libredb",
        host: "localhost",
        port: 50000,
        database: "prod",
        createdAt: new Date(),
      },
    ];
    mockActiveConnectionId = "c1";
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OperationsTab />);
    });
    const { container, baseElement } = renderResult!;

    // Initially the saved connection (PG Dev) is selected
    expect(container.textContent).toContain("(PostgreSQL)");

    // Open the connection select via keyboard (happy-dom lacks full pointer support)
    const selectTrigger = container.querySelector('[data-slot="select-trigger"]') as HTMLElement;
    expect(selectTrigger).not.toBeNull();
    await act(async () => {
      fireEvent.keyDown(selectTrigger, { key: "ArrowDown" });
    });

    // Pick the Oracle Prod option from the portaled listbox
    const options = Array.from(baseElement.querySelectorAll('[role="option"]'));
    const oracleOption = options.find((o) => o.textContent?.includes("Oracle Prod")) as HTMLElement;
    expect(oracleOption).not.toBeNull();
    await act(async () => {
      fireEvent.keyDown(oracleOption, { key: "Enter" });
    });

    // handleConnectionChange found c2 and updated the selection
    expect(container.textContent).toContain("Oracle Prod");
    expect(container.textContent).toContain("(LibreDB)");
  });

  // =========================================================================
  // Session duration badge outline variant (10s-60s range)
  // =========================================================================

  test("session with 10s-60s duration shows outline variant badge", async () => {
    monitoringOverride = {
      data: {
        activeSessions: [
          {
            pid: 400,
            user: "u1",
            state: "active",
            query: "SELECT slow()",
            duration: "00:00:30",
            durationMs: 30000,
            database: "dev",
          },
          { pid: 401, user: "u2", state: "idle", query: "", duration: "00:00:05", durationMs: 5000, database: "dev" },
          {
            pid: 402,
            user: "u3",
            state: "active",
            query: "SELECT very_slow()",
            duration: "00:02:00",
            durationMs: 120000,
            database: "dev",
          },
        ],
        tables: defaultTables,
      },
    };
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OperationsTab />);
    });
    const { container } = renderResult!;

    // Duration badge variant logic:
    // PID 400: durationMs=30000 (>10000, <=60000) -> variant="outline"
    // PID 401: durationMs=5000 (<=10000) -> variant="secondary"
    // PID 402: durationMs=120000 (>60000) -> variant="destructive"

    // Badge component renders as <span data-slot="badge">
    const allBadges = Array.from(container.querySelectorAll('span[data-slot="badge"]'));

    // Find the badge containing '00:00:30' (outline variant for 10s-60s range)
    const durationBadge400 = allBadges.find((badge) => badge.textContent?.includes("00:00:30"));
    expect(durationBadge400).toBeDefined();
    // Outline variant: does NOT have bg-destructive or bg-secondary
    expect(durationBadge400!.className).not.toContain("bg-destructive");
    expect(durationBadge400!.className).not.toContain("bg-secondary");

    // Find the badge containing '00:02:00' (destructive variant for >60s)
    const durationBadge402 = allBadges.find((badge) => badge.textContent?.includes("00:02:00"));
    expect(durationBadge402).toBeDefined();
    expect(durationBadge402!.className).toContain("bg-destructive");

    // Find the badge containing '00:00:05' (secondary variant for <=10s)
    const durationBadge401 = allBadges.find((badge) => badge.textContent?.includes("00:00:05"));
    expect(durationBadge401).toBeDefined();
    expect(durationBadge401!.className).toContain("bg-secondary");
  });

  // =========================================================================
  // Kill dialog shows user and state in description
  // =========================================================================

  test("kill dialog shows user and state in description", async () => {
    monitoringOverride = {
      data: {
        activeSessions: [
          {
            pid: 500,
            user: "db_admin",
            state: "idle in transaction",
            query: "UPDATE t SET x=1",
            duration: "00:05:00",
            durationMs: 300000,
            database: "dev",
          },
        ],
        tables: defaultTables,
      },
    };
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OperationsTab />);
    });
    const { container, baseElement } = renderResult!;

    // Find and click the kill button for PID 500
    const cells = container.querySelectorAll("td");
    const pidCell = Array.from(cells).find((td) => td.textContent?.includes("500"));
    expect(pidCell).not.toBeNull();
    const row = pidCell!.closest("tr");
    const killBtn = row!.querySelector("td:last-child button");
    expect(killBtn).not.toBeNull();

    await act(async () => {
      fireEvent.click(killBtn!);
    });

    // Dialog should be open and show user and state info
    const dialogText = baseElement.textContent || "";
    expect(dialogText).toContain("Terminate Session?");
    expect(dialogText).toContain("500");
    // User is shown in the description
    expect(dialogText).toContain("db_admin");
    // State is shown in the description
    expect(dialogText).toContain("idle in transaction");
    // Also verify the warning about uncommitted transactions
    expect(dialogText).toContain("uncommitted transactions");
  });

  // =========================================================================
  // Terminate only where the server accepts kill (#1424)
  // =========================================================================

  const terminateLabels = async () => {
    let view: ReturnType<typeof render>;
    await act(async () => {
      view = render(<OperationsTab />);
    });
    return view!
      .queryAllByRole("button", { name: /^Terminate session/ })
      .map((button) => button.getAttribute("aria-label"));
  };

  test("a session row offers Terminate where the provider declares kill", async () => {
    expect(await terminateLabels()).toEqual(["Terminate session 1234"]);
  });

  test("no session row offers Terminate where the provider does not declare kill", async () => {
    // Redis's own declaration: `analyze` and nothing else, so the route answers 400 to `kill`.
    mockMetadata = { capabilities: { supportsMaintenance: true, maintenanceOperations: ["analyze"] } };
    expect(await terminateLabels()).toEqual([]);
  });

  test("no session row offers Terminate where the provider declares no maintenance at all", async () => {
    // Druid's own declaration.
    mockMetadata = { capabilities: { supportsMaintenance: false, maintenanceOperations: [] } };
    expect(await terminateLabels()).toEqual([]);
  });

  test("no session row offers Terminate before the capabilities arrive", async () => {
    mockMetadata = null;
    expect(await terminateLabels()).toEqual([]);
  });

  test("the connected provider's maintenance decides, so a server that refused kill offers none", async () => {
    monitoringOverride = {
      data: {
        activeSessions: defaultSessions,
        tables: defaultTables,
        maintenance: { maintenanceOperations: ["analyze"] },
      },
    };
    expect(await terminateLabels()).toEqual([]);
  });

  test("a row the engine says it cannot end offers none, and the others keep theirs", async () => {
    monitoringOverride = {
      data: {
        activeSessions: [
          ...defaultSessions,
          { pid: "N/A", user: "N/A", state: "idle", query: "{}", duration: "0ms", durationMs: 0, terminable: false },
        ],
        tables: defaultTables,
      },
    };
    expect(await terminateLabels()).toEqual(["Terminate session 1234"]);
  });

  // =========================================================================
  // Error hidden when both error AND data present
  // =========================================================================

  test("error message is hidden when both error and data are present", async () => {
    monitoringOverride = {
      data: { activeSessions: defaultSessions, tables: defaultTables },
      error: "Intermittent connection error",
    };
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OperationsTab />);
    });
    const { queryByText, container } = renderResult!;

    // The error message should NOT be displayed because data is present
    // (source code: `error && !data` — data is truthy, so error div is skipped)
    expect(queryByText("Intermittent connection error")).toBeNull();

    // But data should still render normally
    expect(queryByText("Sessions (1)")).not.toBeNull();
    expect(queryByText("Tables (1)")).not.toBeNull();
    expect(container.textContent).toContain("users");
    expect(container.textContent).toContain("1234");
  });
  // ── Derived groupings have no Tables panel (#459) ──────────────────────────
  //
  // Redis and the embedded engine declare `tablesAreDerivedGroupings`: their rows
  // are prefix/namespace groupings, not addressable tables, so the panel could
  // only ever say "Tables (0)". The PANEL hangs off that one capability - the same
  // one TableItem already reads.
  //
  // The REQUEST deliberately does not: useMonitoringData fetches once per connection
  // through an options ref, so its single request is issued while `metadata` is still
  // null and no later option change reaches it. Asserting `includeTables: false` here
  // would pass on this file's synchronous metadata mock and be false in the browser -
  // the vacuous-assertion class this repo has been bitten by before.

  test("renders no Tables panel for a derived-groupings provider", async () => {
    mockMetadata = {
      capabilities: { supportsMaintenance: true, maintenanceOperations: ["analyze"], tablesAreDerivedGroupings: true },
    };
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OperationsTab />);
    });
    const { queryByText } = renderResult!;

    expect(queryByText("Tables (0)")).toBeNull();
    expect(queryByText("Tables (1)")).toBeNull();
    // The sessions half of the split is untouched.
    expect(queryByText("Sessions (1)")).not.toBeNull();
  });

  test("keeps the Tables panel while the capabilities are unknown", async () => {
    // `metadata` is null before /api/db/provider-meta answers and when it fails.
    // Every provider but two has addressable rows, so the panel stays — the same
    // way TableItem treats an unknown capability as addressable.
    mockMetadata = null;
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OperationsTab />);
    });
    const { queryByText } = renderResult!;

    expect(queryByText("Tables (1)")).not.toBeNull();
    // The request is unconditional, so the tab's one fetch always asks for tables.
    expect(lastMonitoringOptions?.includeTables).toBe(true);
  });

  // ── A deep link from an Explorer row arrives selected (#459) ───────────────

  test("a deep-linked address arrives filtered and selected", async () => {
    monitoringOverride = { data: { activeSessions: defaultSessions, tables: multiTables } };
    setMockSearchParams(new URLSearchParams("path=public&path=orders"));
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OperationsTab />);
    });
    const { queryByText, container } = renderResult!;

    expect(queryByText("orders")).not.toBeNull();
    expect(queryByText("users")).toBeNull();
    const selected = container.querySelectorAll('[data-selected="true"]');
    expect(selected.length).toBe(1);
    expect(selected[0]?.textContent).toContain("orders");
  });

  /**
   * The collision the deep link used to be blind to (#789, Task 35).
   *
   * `?table=orders` named a LABEL, and two schemas holding an `orders` each got a marked
   * row - or the wrong one did. The link now carries the whole address, so the container
   * decides which row is the one the operator clicked.
   */
  test("marks the row in the container the link named, where two schemas share a label", async () => {
    const collidingTables = [
      { tableName: "orders", schemaName: "public", rowCount: 10, tableSize: "1 MB", totalSize: "1 MB", bloatRatio: 0 },
      { tableName: "orders", schemaName: "archive", rowCount: 20, tableSize: "2 MB", totalSize: "2 MB", bloatRatio: 0 },
    ];
    monitoringOverride = { data: { activeSessions: defaultSessions, tables: collidingTables } };
    setMockSearchParams(new URLSearchParams("path=archive&path=orders"));
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OperationsTab />);
    });
    const { container } = renderResult!;

    // Both rows are listed - the filter is by label - and exactly ONE is marked.
    const selected = container.querySelectorAll('[data-selected="true"]');
    expect(selected.length).toBe(1);
    // The row prints its schema (#977), and the row COUNT is a second signal:
    // 20 rows is the `archive` one, 10 is `public`.
    expect(selected[0]?.textContent).toContain("20 rows");
    expect(selected[0]?.textContent).not.toContain("10 rows");
  });

  // `TableStats.rowCount` went optional with #1540: CockroachDB lists its tables from pg_class,
  // whose `reltuples` it answers NULL. This list printed "0 rows" for every one of them, which
  // reads as a measurement. The figure and its separator are dropped together instead.
  test("a table whose row count the catalog does not publish prints no row figure", async () => {
    monitoringOverride = {
      data: {
        activeSessions: defaultSessions,
        tables: [{ tableName: "from_pg_class", schemaName: "public", tableSize: "64 KB", totalSize: "96 KB" }],
      },
    };
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OperationsTab />);
    });
    const { container } = renderResult!;

    expect(container.textContent).toContain("from_pg_class");
    // The size it DID publish is still there, so this is an absent figure and not a dropped row.
    expect(container.textContent).toContain("64 KB");
    expect(container.textContent).not.toContain("0 rows");
  });

  // ── The row names its schema, so two schemas holding one label are told apart (#977) ──
  //
  // Two tables that share a name in different schemas rendered as identical rows, so an
  // operator choosing between them could not tell which was which. The deep link carries the
  // whole address, but the ROW still has to say which address it is.

  test("prints the schema on the row, so two schemas sharing a label are distinguishable", async () => {
    const collidingTables = [
      { tableName: "orders", schemaName: "public", rowCount: 10, tableSize: "1 MB", totalSize: "1 MB", bloatRatio: 0 },
      { tableName: "orders", schemaName: "archive", rowCount: 20, tableSize: "2 MB", totalSize: "2 MB", bloatRatio: 0 },
    ];
    monitoringOverride = { data: { activeSessions: defaultSessions, tables: collidingTables } };
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OperationsTab />);
    });
    const { queryAllByText, queryByText } = renderResult!;

    // The shared label is on both rows...
    expect(queryAllByText("orders").length).toBe(2);
    // ...and each row names its own schema, which is what tells them apart. This assertion
    // goes red the moment the schema is dropped from the row again.
    expect(queryByText("public")).not.toBeNull();
    expect(queryByText("archive")).not.toBeNull();
  });

  test("keeps the long-name truncation on the table name", async () => {
    const longName = "a".repeat(120);
    monitoringOverride = {
      data: {
        activeSessions: defaultSessions,
        tables: [
          {
            tableName: longName,
            schemaName: "public",
            rowCount: 1,
            tableSize: "1 MB",
            totalSize: "1 MB",
            bloatRatio: 0,
          },
        ],
      },
    };
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OperationsTab />);
    });
    const { queryByText } = renderResult!;

    // The schema sits outside the truncating span, so it survives a long table name.
    const nameSpan = queryByText(longName);
    expect(nameSpan).not.toBeNull();
    expect(nameSpan!.className).toContain("truncate");
    expect(nameSpan!.className).toContain("max-w-[160px]");
    expect(queryByText("public")).not.toBeNull();
  });

  test("a link naming a container this engine does not report marks nothing", async () => {
    // The honest answer where the alternative is marking a row the operator did not ask
    // for. The control is the test above: the same list with the container that does match.
    monitoringOverride = { data: { activeSessions: defaultSessions, tables: multiTables } };
    setMockSearchParams(new URLSearchParams("path=warehouse&path=orders"));
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OperationsTab />);
    });
    const { container } = renderResult!;

    expect(container.querySelectorAll('[data-selected="true"]').length).toBe(0);
  });

  test("a one-segment address marks by the object's own name, with no container to check", async () => {
    // SQLite and the engines that declare no container levels: the address IS the label.
    monitoringOverride = { data: { activeSessions: defaultSessions, tables: multiTables } };
    setMockSearchParams(new URLSearchParams("path=orders"));
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OperationsTab />);
    });
    const { container } = renderResult!;

    const selected = container.querySelectorAll('[data-selected="true"]');
    expect(selected.length).toBe(1);
    expect(selected[0]?.textContent).toContain("orders");
  });

  test("marks no row selected without a deep link", async () => {
    monitoringOverride = { data: { activeSessions: defaultSessions, tables: multiTables } };
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OperationsTab />);
    });
    const { container } = renderResult!;

    expect(container.querySelectorAll('[data-selected="true"]').length).toBe(0);
  });

  // =========================================================================
  // A refused monitoring read costs its own panel, and the engine's own
  // sentence reaches the user in place of the empty-state copy.
  // =========================================================================

  test("a refused activeSessions read shows the engine's own sentence", async () => {
    monitoringOverride = {
      data: { tables: defaultTables, errors: { activeSessions: "Unknown table 'information_schema.PROCESSLIST'." } },
    };
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OperationsTab />);
    });
    const { getByTestId } = renderResult!;

    expect(getByTestId("operations-sessions-empty").textContent).toBe(
      "Unknown table 'information_schema.PROCESSLIST'.",
    );
    // The card title must not publish a count it does not have either.
    expect(renderResult!.getByText("Sessions")).not.toBeNull();
  });

  // The sentence above reads `sessionsUnavailable` itself. The four cards read it only through the
  // boolean passed to `sessionActivityFigure`. `activeSessions` stays off this payload so N/A depends
  // on that argument: a list of unclassified rows would read N/A with the flag false.
  test("a refused activeSessions read leaves the four cards at N/A", async () => {
    monitoringOverride = {
      data: { tables: defaultTables, errors: { activeSessions: "Unknown table 'information_schema.PROCESSLIST'." } },
    };
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OperationsTab />);
    });

    expect(renderResult!.getByTestId("operations-session-stat-active").textContent).toBe("N/A");
    expect(renderResult!.getByTestId("operations-session-stat-idle").textContent).toBe("N/A");
    expect(renderResult!.getByTestId("operations-session-stat-in-tx").textContent).toBe("N/A");
    expect(renderResult!.getByTestId("operations-session-stat-wait").textContent).toBe("N/A");
  });

  test("an answered empty session list keeps the empty-state copy", async () => {
    monitoringOverride = { data: { activeSessions: [], tables: defaultTables } };
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OperationsTab />);
    });
    const { getByTestId } = renderResult!;

    expect(getByTestId("operations-sessions-empty").textContent).toBe("No active sessions found.");
  });

  // #D48. The default sentence reads as "no session is open right now", which misleads
  // on an engine whose offered list is something else, such as one that lists running statements.
  // Both branches are pinned so the fallback cannot quietly become the only path again.
  test("an engine declaring sessionsEmptyState replaces the empty-state copy", async () => {
    const declared = `No statement is running (${randomUUID()}).`;
    mockMetadata = {
      capabilities: { supportsMaintenance: true, maintenanceOperations: ["analyze"] },
      labels: { sessionsEmptyState: declared },
    };
    monitoringOverride = { data: { activeSessions: [], tables: defaultTables } };
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OperationsTab />);
    });

    expect(renderResult!.getByTestId("operations-sessions-empty").textContent).toBe(declared);
  });

  test("a refused read outranks the label, because a refusal is not an absence", async () => {
    mockMetadata = {
      capabilities: { supportsMaintenance: true, maintenanceOperations: ["analyze"] },
      labels: { sessionsEmptyState: `No statement is running (${randomUUID()}).` },
    };
    monitoringOverride = {
      data: { tables: defaultTables, errors: { activeSessions: "permission denied" } },
    };
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OperationsTab />);
    });

    expect(renderResult!.getByTestId("operations-sessions-empty").textContent).toBe("permission denied");
  });

  test("a refused tables read shows the engine's own sentence", async () => {
    monitoringOverride = {
      data: { activeSessions: defaultSessions, errors: { tables: "permission denied for relation pg_class" } },
    };
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OperationsTab />);
    });
    const { getByTestId } = renderResult!;

    expect(getByTestId("operations-tables-empty").textContent).toBe("permission denied for relation pg_class");
    expect(renderResult!.getByText("Tables")).not.toBeNull();
  });

  test("an answered empty table list keeps the empty-state copy", async () => {
    monitoringOverride = { data: { activeSessions: defaultSessions, tables: [] } };
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OperationsTab />);
    });
    const { getByTestId } = renderResult!;

    expect(getByTestId("operations-tables-empty").textContent).toBe("No tables found.");
  });
  // ── Every control is gated and titled by the provider's own declaration (#496) ─
  //
  // #427 reverted a generic label-to-operation mapping, and the reason is here: two
  // engines that declare the same `MaintenanceType` take different kinds of target,
  // so only the provider can say what a control may be pointed at. These tests use
  // the shapes the real providers declare.

  const render_ = async () => {
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<OperationsTab />);
    });
    return renderResult!;
  };

  const titlesIn = (container: HTMLElement) =>
    Array.from(container.querySelectorAll("button"))
      .map((b) => b.getAttribute("title"))
      .filter((t): t is string => t !== null);

  test("MySQL renders its own maintenance words and never 'Vacuum Table'", async () => {
    // MySQL has no VACUUM at all: the base default put "Run Vacuum / Reclaim Space"
    // on this tab and "Vacuum" on every table row for an engine whose operations are
    // analyze/optimize/check/kill.
    mockMetadata = {
      capabilities: {
        supportsMaintenance: true,
        maintenanceOperations: ["analyze", "optimize", "check", "kill"],
        maintenanceOperationSpecs: {
          analyze: { label: "Analyze Table", perEntity: true, global: true },
          optimize: { label: "Optimize Table", perEntity: true, global: true },
          check: { label: "Check Table", perEntity: true, global: true },
          kill: { label: "Kill Connection", perEntity: false, global: false },
        },
      },
      labels: {
        analyzeGlobalLabel: "Run Analyze",
        analyzeGlobalTitle: "Update Statistics",
        analyzeGlobalDesc: "Runs ANALYZE TABLE over every table.",
        vacuumActionOperation: "optimize",
        vacuumGlobalLabel: "Run Optimize",
        vacuumGlobalTitle: "Optimize Tables",
        vacuumGlobalDesc: "Runs OPTIMIZE TABLE over every table in the database.",
      },
    };

    const { queryByText, container } = await render_();

    // The global card the provider's wording was written for now renders...
    expect(queryByText("Run Optimize")).not.toBeNull();
    expect(queryByText("Optimize Tables")).not.toBeNull();
    // ...and the words for an operation MySQL does not have are gone.
    expect(queryByText("Run Vacuum")).toBeNull();
    expect(queryByText("Reclaim Space")).toBeNull();

    const titles = titlesIn(container);
    expect(titles).toContain("Analyze Table");
    expect(titles).toContain("Optimize Table");
    expect(titles).toContain("Check Table");
    expect(titles).not.toContain("Vacuum");
    expect(titles).not.toContain("Vacuum Table");
    // `kill` declares neither placement: its target is a connection id, which only
    // the Sessions panel below can supply.
    expect(titles).not.toContain("Kill Connection");
  });

  test("the global card whose label was redirected SENDS the redirected operation", async () => {
    // Sending `vacuum` to SQL Server, Oracle, MySQL or ClickHouse is a 400 from
    // /api/db/maintenance: none of them declares it.
    mockMetadata = {
      capabilities: {
        supportsMaintenance: true,
        maintenanceOperations: ["analyze", "optimize", "kill"],
        maintenanceOperationSpecs: {
          analyze: { label: "Gather Statistics", perEntity: true, global: true },
          optimize: { label: "Rebuild Indexes", perEntity: true, global: true },
          kill: { label: "Kill Session", perEntity: false, global: false },
        },
      },
      labels: { vacuumActionOperation: "optimize", vacuumGlobalLabel: "Rebuild Indexes" },
    };

    const view = await render_();
    const button = view.queryByText("Rebuild Indexes");
    expect(button).not.toBeNull();

    await act(async () => {
      fireEvent.click(button!);
    });
    await confirmWholeDatabaseRun(view, "Rebuild Indexes");

    expect(mockRunMaintenance).toHaveBeenCalledWith("optimize", undefined, undefined);
  });

  test("an operation with no whole-database form gets no global card", async () => {
    // ClickHouse: OPTIMIZE names one table, so the "Merge Parts" card would always
    // have answered *"The optimize operation requires a target"*. Its analyze does
    // take both, so the section itself still renders - which is what makes the
    // absence of the optimize card a gate rather than a blanket denial.
    mockMetadata = {
      capabilities: {
        supportsMaintenance: true,
        maintenanceOperations: ["optimize", "analyze", "kill"],
        maintenanceOperationSpecs: {
          optimize: { label: "Optimize Table", perEntity: true, global: false },
          analyze: { label: "Table Statistics", perEntity: true, global: true },
          kill: { label: "Cancel Query", perEntity: false, global: false },
        },
      },
      labels: {
        vacuumActionOperation: "optimize",
        vacuumGlobalLabel: "Optimize",
        vacuumGlobalTitle: "Merge Parts",
        analyzeGlobalLabel: "Table Statistics",
      },
    };

    const { queryByText, container } = await render_();

    expect(queryByText("Global Operations")).not.toBeNull();
    expect(queryByText("Table Statistics")).not.toBeNull();
    expect(queryByText("Optimize")).toBeNull();
    expect(queryByText("Merge Parts")).toBeNull();
    // The per-table control is the one that CAN succeed, so it stays.
    expect(titlesIn(container)).toContain("Optimize Table");
  });

  test("Couchbase's global Reindex card is withheld and the per-collection item carries the target", async () => {
    // The #U6 card rendered for every provider declaring `reindex` and answered
    // *"The reindex operation requires a target"* on Couchbase, whose BUILD INDEX
    // names one keyspace and has no whole-bucket form.
    mockMetadata = {
      capabilities: {
        supportsMaintenance: true,
        maintenanceOperations: ["analyze", "reindex", "kill"],
        maintenanceOperationSpecs: {
          analyze: { label: "Update Statistics", perEntity: true, global: false },
          reindex: { label: "Build Deferred Indexes", perEntity: true, global: false },
          kill: { label: "Cancel Request", perEntity: false, global: false },
        },
      },
      labels: {
        reindexGlobalLabel: "Build Indexes",
        reindexGlobalTitle: "Build Deferred GSI Indexes",
        analyzeGlobalLabel: "Update Statistics",
      },
    };

    const { queryByText, container } = await render_();

    // Not one global control can succeed here, so the whole section is absent.
    expect(queryByText("Global Operations")).toBeNull();
    expect(queryByText("Build Indexes")).toBeNull();
    expect(queryByText("Update Statistics")).toBeNull();

    const titles = titlesIn(container);
    expect(titles).toContain("Build Deferred Indexes");
    expect(titles).toContain("Update Statistics");

    await act(async () => {
      fireEvent.click(container.querySelector('button[title="Build Deferred Indexes"]')!);
    });

    // The target is what made this control honest: "users" is the collection row.
    expect(mockRunMaintenance).toHaveBeenCalledWith("reindex", "users", "public");
  });

  test("an operation that ignores its target gets no per-row control", async () => {
    // Redis: `runMaintenance(type)` takes no target parameter at all, so a per-row
    // "Key Info" answered with server-wide metrics for one key prefix (#427). Rows
    // here are addressable, so nothing but the declaration withholds the control.
    mockMetadata = {
      capabilities: {
        supportsMaintenance: true,
        maintenanceOperations: ["analyze"],
        maintenanceOperationSpecs: { analyze: { label: "Server Info", perEntity: false, global: true } },
      },
      labels: { analyzeGlobalLabel: "Run Info", analyzeGlobalTitle: "Server Info" },
    };

    const { queryByText, container } = await render_();

    expect(queryByText("Run Info")).not.toBeNull();
    expect(titlesIn(container)).not.toContain("Server Info");
  });

  test("a provider that declares no specs keeps the pre-#U9 controls", async () => {
    // `maintenanceOperationSpecs` is optional on the published interface, so an
    // implementation that declares nothing must behave exactly as it did.
    mockMetadata = {
      capabilities: { supportsMaintenance: true, maintenanceOperations: ["analyze", "vacuum", "reindex"] },
    };

    const { queryByText, container } = await render_();

    expect(queryByText("Run Analyze")).not.toBeNull();
    expect(queryByText("Run Vacuum")).not.toBeNull();
    expect(queryByText("Run Reindex")).not.toBeNull();
    const titles = titlesIn(container);
    expect(titles).toContain("Analyze");
    expect(titles).toContain("Vacuum");
  });
  // =========================================================================
  // U22: the per-table operation a deep link asked for, with no row to run it on.
  //
  // The schema explorer's two maintenance items are DEEP LINKS: an admin clicking
  // "Optimize Table" lands here (Studio.tsx `openMaintenance` pushes
  // /admin/operations?table=...), and this page renders a per-table control only for
  // a ROW it has statistics for. Every empty branch of the Tables panel therefore said
  // nothing at all about the operation the operator arrived asking for.
  // =========================================================================

  /** MySQL's declaration: three per-table operations under the engine's own wording. */
  const perTableSpecs = {
    capabilities: {
      supportsMaintenance: true,
      maintenanceOperations: ["analyze", "optimize", "check", "kill"],
      maintenanceOperationSpecs: {
        analyze: { label: "Analyze Table", perEntity: true, global: true },
        optimize: { label: "Optimize Table", perEntity: true, global: true },
        check: { label: "Check Table", perEntity: true, global: true },
        kill: { label: "Kill Connection", perEntity: false, global: false },
      },
    },
  };

  test("offers a runnable row for a deep-linked table the statistics list does not contain", async () => {
    // MySQL declares each of these per object, so the address the link already carried
    // is a target the page can run, rather than a name in the refusal (#1412).
    mockMetadata = perTableSpecs;
    monitoringOverride = { data: { activeSessions: defaultSessions, tables: multiTables } };
    setMockSearchParams(new URLSearchParams("path=public&path=archived_events"));

    const { queryByTestId, container } = await render_();

    const selected = container.querySelector('[data-selected="true"]');
    expect(selected?.textContent).toContain("public");
    expect(selected?.textContent).toContain("archived_events");
    expect(queryByTestId("operations-maintenance-unreachable")).toBeNull();
    const titles = titlesIn(container);
    expect(titles).toContain("Analyze Table");
    expect(titles).toContain("Optimize Table");
    expect(titles).toContain("Check Table");
    // A connection id comes from the Sessions panel, so it was never on offer per table.
    expect(titles).not.toContain("Kill Connection");

    await act(async () => {
      fireEvent.click(container.querySelector('button[title="Analyze Table"]')!);
    });
    expect(mockRunMaintenance).toHaveBeenCalledWith("analyze", "archived_events", "public");
  });

  test("names the operations and the table when the engine refused the read", async () => {
    mockMetadata = perTableSpecs;
    monitoringOverride = {
      data: { activeSessions: defaultSessions, errors: { tables: "permission denied for relation pg_class" } },
    };
    setMockSearchParams(new URLSearchParams("path=public&path=orders"));

    const { getByTestId } = await render_();

    // The engine's own refusal still carries the panel; the note adds what it costs.
    expect(getByTestId("operations-tables-empty").textContent).toBe("permission denied for relation pg_class");
    const note = getByTestId("operations-maintenance-unreachable").textContent ?? "";
    expect(note).toContain("Optimize Table");
    expect(note).toContain("orders");
  });

  test("names the operations without a table when no deep link carried one", async () => {
    mockMetadata = perTableSpecs;
    monitoringOverride = {
      data: { activeSessions: defaultSessions, errors: { tables: "permission denied for relation pg_class" } },
    };

    const { getByTestId } = await render_();

    const note = getByTestId("operations-maintenance-unreachable").textContent ?? "";
    expect(note).toContain("Optimize Table");
    expect(note).toContain("no row to run it on");
    // Nothing named a table, so the sentence must not claim one was asked for.
    expect(note).not.toContain("no row for");
  });

  test("says nothing on a database that genuinely holds no tables", async () => {
    mockMetadata = perTableSpecs;
    monitoringOverride = { data: { activeSessions: defaultSessions, tables: [], overview: { tableCount: 0 } } };

    const { queryByTestId, getByTestId } = await render_();

    expect(getByTestId("operations-tables-empty").textContent).toBe("No tables found.");
    // Nothing to maintain is not a dead end, so the note would only be noise.
    expect(queryByTestId("operations-maintenance-unreachable")).toBeNull();
  });

  test("says nothing where the engine declares no per-table maintenance", async () => {
    mockMetadata = {
      capabilities: {
        supportsMaintenance: true,
        maintenanceOperations: ["vacuum"],
        maintenanceOperationSpecs: { vacuum: { label: "Vacuum Database", perEntity: false, global: true } },
      },
    };
    monitoringOverride = {
      data: { activeSessions: defaultSessions, errors: { tables: "permission denied for relation pg_class" } },
    };
    setMockSearchParams(new URLSearchParams("path=public&path=orders"));

    const { queryByTestId } = await render_();

    // Nothing was ever offered per table, so there is no per-table dead end to explain.
    expect(queryByTestId("operations-maintenance-unreachable")).toBeNull();
  });

  test("says nothing once the operator's own filter is what empties the list", async () => {
    mockMetadata = perTableSpecs;
    monitoringOverride = { data: { activeSessions: defaultSessions, tables: multiTables } };
    setMockSearchParams(new URLSearchParams("path=public&path=orders"));

    const { queryByTestId, getByPlaceholderText } = await render_();

    await act(async () => {
      fireEvent.change(getByPlaceholderText("Filter..."), { target: { value: "zzz" } });
    });

    // The rows and their controls are there; the operator's own filter hid them.
    expect(queryByTestId("operations-maintenance-unreachable")).toBeNull();
  });

  // =========================================================================
  // #1412. A collection menu deep-links here with the collection's path, and
  // Couchbase's statistics list is one bucket row, so the path never matches
  // and the action could not run. A provider that declares the operation per
  // object (`perEntity`, the flag the tree menu asks) is offered a row for
  // that path. One that does not keeps the refusal.
  // =========================================================================

  /** Couchbase's declaration: both collection operations are per object, and neither is global. */
  const perObjectSpecs = {
    capabilities: {
      supportsMaintenance: true,
      maintenanceOperations: ["analyze", "reindex", "kill"],
      maintenanceOperationSpecs: {
        analyze: { label: "Update Statistics", perEntity: true, global: false },
        reindex: { label: "Build Deferred Indexes", perEntity: true, global: false },
        kill: { label: "Cancel Request", perEntity: false, global: false },
      },
    },
  };

  /** The one row `getTableStats()` returns for a Couchbase bucket. */
  const bucketStatsRow = {
    tableName: "travel",
    schemaName: "travel",
    rowCount: 128,
    tableSize: "16 MB",
    totalSize: "16 MB",
    totalSizeBytes: 16_777_216,
  };

  test("a deep link to a collection the bucket row does not name offers a runnable row", async () => {
    mockMetadata = perObjectSpecs;
    monitoringOverride = { data: { activeSessions: defaultSessions, tables: [bucketStatsRow] } };
    setMockSearchParams(new URLSearchParams("path=travel&path=inventory&path=hotel"));

    const { getByTestId, queryByTestId, container } = await render_();

    // The path's scope is the container a click sends, and the collection is the target.
    const selected = container.querySelector('[data-selected="true"]');
    expect(selected?.textContent).toContain("inventory");
    expect(selected?.textContent).toContain("hotel");
    // The page did not count the collection, so the row must not claim the bucket's 128.
    expect(getByTestId("operations-addressed-unmeasured").textContent).toBe("Not measured");
    expect(selected?.textContent).not.toContain("128 rows");
    expect(queryByTestId("operations-maintenance-unreachable")).toBeNull();

    await act(async () => {
      fireEvent.click(container.querySelector('button[title="Update Statistics"]')!);
    });
    expect(mockRunMaintenance).toHaveBeenCalledWith("analyze", "hotel", "inventory");

    await act(async () => {
      fireEvent.click(container.querySelector('button[title="Build Deferred Indexes"]')!);
    });
    expect(mockRunMaintenance).toHaveBeenCalledWith("reindex", "hotel", "inventory");
  });

  test("a provider that does not declare per-object maintenance still refuses the deep link", async () => {
    // No specs: the legacy per-row buttons still render on a measured row, which is
    // not a declaration that an address outside the list can be run. `perEntity: false`
    // is the same refusal, and it draws no per-row control at all (covered above).
    mockMetadata = {
      capabilities: { supportsMaintenance: true, maintenanceOperations: ["analyze", "vacuum", "reindex"] },
    };
    monitoringOverride = { data: { activeSessions: defaultSessions, tables: [bucketStatsRow] } };
    setMockSearchParams(new URLSearchParams("path=travel&path=inventory&path=hotel"));

    const { getByTestId, queryByTestId } = await render_();

    const note = getByTestId("operations-maintenance-unreachable").textContent ?? "";
    expect(note).toContain("hotel");
    expect(note).toContain("Analyze");
    expect(queryByTestId("operations-addressed-unmeasured")).toBeNull();
  });

  test("the bucket row still runs maintenance for the default collection", async () => {
    // `getTableStats()` names the bucket in both fields. The provider reads that pair as
    // `_default`.`_default` (`maintenanceKeyspace`); this page's job is to keep sending it.
    mockMetadata = perObjectSpecs;
    monitoringOverride = { data: { activeSessions: defaultSessions, tables: [bucketStatsRow] } };

    const { getByText, queryByTestId, container } = await render_();

    expect(getByText("128 rows")).not.toBeNull();
    expect(queryByTestId("operations-addressed-unmeasured")).toBeNull();
    expect(queryByTestId("operations-maintenance-unreachable")).toBeNull();

    await act(async () => {
      fireEvent.click(container.querySelector('button[title="Update Statistics"]')!);
    });
    expect(mockRunMaintenance).toHaveBeenCalledWith("analyze", "travel", "travel");
  });

  // =========================================================================
  // A provider whose list is a ranked subset of what the database holds says
  // which subset (#1085 6.2), and this list then heads its rows with it and
  // titles them as listed, as the monitoring Tables tab does over the same rows.
  // On the compose Prometheus (2026-09-23) the list holds 50 of 344 metrics, so
  // this panel read "Tables (50)" and answered a filter for prometheus_build_info,
  // a metric outside the 50, with "No tables found.".
  // =========================================================================

  const LIST_CAPTION = "The metrics with the most head series, at most 50";

  /** The Prometheus declaration: no maintenance of any kind, and the caption its labels carry. */
  const captionedList = {
    capabilities: { supportsMaintenance: false, maintenanceOperations: [] },
    labels: { tableStatsCaption: LIST_CAPTION },
  };

  /** Rows of the Prometheus shape: one per metric, its head series as the row count, no schema and no size. */
  const listedMetrics = [
    {
      tableName: "prometheus_http_request_duration_seconds_bucket",
      schemaName: "",
      rowCount: 180,
      totalSize: "N/A",
      totalSizeBytes: 0,
    },
    { tableName: "go_gc_duration_seconds", schemaName: "", rowCount: 5, totalSize: "N/A", totalSizeBytes: 0 },
  ];

  /** A metric no listed name contains, so a filter for it matches no row. */
  const UNLISTED_METRIC = "prometheus_build_info";

  const filterFor = async (result: ReturnType<typeof render>, value: string) => {
    await act(async () => {
      fireEvent.change(result.getByPlaceholderText("Filter..."), { target: { value } });
    });
  };

  test("a declared caption heads the list, and its rows are titled as listed, not as the database's tables", async () => {
    mockMetadata = captionedList;
    monitoringOverride = { data: { activeSessions: [], tables: listedMetrics } };

    const { getByTestId, queryByText } = await render_();

    expect(getByTestId("operations-tables-list-scope").textContent).toBe(LIST_CAPTION);
    expect(queryByText("Listed (2)")).not.toBeNull();
    expect(queryByText("Tables (2)")).toBeNull();
  });

  test("a filter that matches none of the listed rows does not say the table does not exist", async () => {
    mockMetadata = captionedList;
    monitoringOverride = { data: { activeSessions: [], tables: listedMetrics } };

    const result = await render_();
    await filterFor(result, UNLISTED_METRIC);

    // The metric can exist outside the list, so "No tables found." would be false.
    expect(result.getByTestId("operations-tables-empty").textContent).toBe("No listed table matches the filter.");
  });

  test("an engine that declares no caption keeps the Tables title and the empty-state copy", async () => {
    // The control for the two tests above: labels without the caption, over the same rows.
    mockMetadata = { capabilities: captionedList.capabilities, labels: {} };
    monitoringOverride = { data: { activeSessions: [], tables: listedMetrics } };

    const result = await render_();

    expect(result.queryByText("Tables (2)")).not.toBeNull();
    expect(result.queryByText("Listed (2)")).toBeNull();
    expect(result.queryByTestId("operations-tables-list-scope")).toBeNull();
    await filterFor(result, UNLISTED_METRIC);
    expect(result.getByTestId("operations-tables-empty").textContent).toBe("No tables found.");
  });

  test("the list, its counts and its empty states are in the engine's own words (#3851)", async () => {
    const words = { entityName: "Collection", entityNamePlural: "Collections", rowNamePlural: "Documents" };
    const rows = [{ tableName: "users", schemaName: "", rowCount: 180, tableSize: "1 MB", totalSizeBytes: 1 }];
    mockMetadata = { capabilities: captionedList.capabilities, labels: words };
    monitoringOverride = { data: { activeSessions: [], tables: rows } };
    const whole = await render_();
    expect(whole.queryByText("Collections (1)")).not.toBeNull();
    expect(whole.queryByText("180 documents")).not.toBeNull();
    await filterFor(whole, "nothing-of-the-name");
    expect(whole.getByTestId("operations-tables-empty").textContent).toBe("No collections found.");
    cleanup();

    mockMetadata = { capabilities: captionedList.capabilities, labels: { ...words, tableStatsCaption: LIST_CAPTION } };
    const scoped = await render_();
    await filterFor(scoped, "nothing-of-the-name");
    expect(scoped.getByTestId("operations-tables-empty").textContent).toBe("No listed collection matches the filter.");
    cleanup();

    // The read failed, and the engine still declares an operation that takes one of them.
    mockMetadata = {
      capabilities: { supportsMaintenance: true, maintenanceOperations: ["analyze"] },
      labels: words,
    };
    monitoringOverride = { data: { activeSessions: [], errors: { tables: "refused" } } };
    const refused = await render_();
    expect(refused.getByText("Collections")).not.toBeNull();
    expect(refused.getByTestId("operations-maintenance-unreachable").textContent).toStartWith(
      "Per-collection maintenance (",
    );
  });

  test("a refused read carries no caption, and keeps its own sentence under the plain title", async () => {
    // No list means nothing to scope: the refusal is the panel's whole answer.
    const refusal = "the TSDB status could not be read";
    mockMetadata = captionedList;
    monitoringOverride = { data: { activeSessions: [], errors: { tables: refusal } } };

    const { getByTestId, getByText, queryByTestId, queryByText } = await render_();

    expect(queryByTestId("operations-tables-list-scope")).toBeNull();
    expect(getByText("Tables")).not.toBeNull();
    expect(queryByText(/^Listed/)).toBeNull();
    expect(getByTestId("operations-tables-empty").textContent).toBe(refusal);
  });

  test("an empty list keeps its empty-state copy under a caption, and one beside a counted overview carries none", async () => {
    mockMetadata = captionedList;

    // Nothing listed and nothing counted: there is no row for a filter to have missed.
    monitoringOverride = { data: { activeSessions: [], tables: [], overview: { tableCount: 0 } } };
    const empty = await render_();
    expect(empty.getByTestId("operations-tables-empty").textContent).toBe("No tables found.");
    cleanup();

    // No rows beside an overview that counts tables means the statistics are absent, not a list to scope.
    monitoringOverride = { data: { activeSessions: [], tables: [], overview: { tableCount: 344 } } };
    const absent = await render_();
    expect(absent.queryByTestId("operations-tables-list-scope")).toBeNull();
    expect(absent.queryByText("Tables (0)")).not.toBeNull();
    expect(absent.getByTestId("operations-tables-empty").textContent).toBe("No tables found.");
  });

  test("a row with no schema prints its bare name, and a row with one keeps the schema before it", async () => {
    // A metric has no schema, so a separator before it separates nothing: it read ".go_gc_duration_seconds".
    mockMetadata = captionedList;
    const inSchema = {
      tableName: "orders",
      schemaName: "public",
      rowCount: 1,
      totalSize: "8 kB",
      totalSizeBytes: 8192,
    };
    monitoringOverride = { data: { activeSessions: [], tables: [...listedMetrics, inSchema] } };

    const { getByText } = await render_();
    const printedName = (name: string) => getByText(name).parentElement?.textContent;

    expect(printedName("go_gc_duration_seconds")).toBe("go_gc_duration_seconds");
    // The control: a row that has a schema still prints it, joined by the separator.
    expect(printedName("orders")).toBe("public.orders");
  });

  // =========================================================================
  // A read-only connection (#1089)
  // =========================================================================

  describe("a read-only connection", () => {
    const readOnlyConnection = {
      id: "c1",
      name: "Guarded",
      type: "postgres",
      host: "localhost",
      port: 5432,
      database: "dev",
      readOnly: true,
      createdAt: new Date(),
    };
    const line = "This connection is read-only: use a read-write connection for maintenance";

    test("shows the one line in place of every global card the section would draw", async () => {
      mockConnectionsList = [readOnlyConnection];
      let renderResult: ReturnType<typeof render>;
      await act(async () => {
        renderResult = render(<OperationsTab />);
      });
      const { queryByText, getByTestId } = renderResult!;

      const section = getByTestId("operations-read-only");
      expect(section.textContent).toContain("Global Operations");
      expect(section.textContent).toContain(line);
      for (const card of [
        "Run Analyze",
        "Run Vacuum",
        "Run Reindex",
        "Update Statistics",
        "Reclaim Space",
        "Rebuild Indexes",
      ]) {
        expect({ card, drawn: queryByText(card) !== null }).toEqual({ card, drawn: false });
      }
      expect(
        queryByText("These operations can be resource-intensive. Avoid running them during peak traffic hours."),
      ).toBeNull();
    });

    test("says nothing where the engine offers no global operation", async () => {
      mockConnectionsList = [readOnlyConnection];
      mockMetadata = { capabilities: { supportsMaintenance: false, maintenanceOperations: [] } };
      let renderResult: ReturnType<typeof render>;
      await act(async () => {
        renderResult = render(<OperationsTab />);
      });
      const { queryByText, queryByTestId } = renderResult!;

      expect(queryByTestId("operations-read-only")).toBeNull();
      expect(queryByText("Global Operations")).toBeNull();
    });

    test("a read-write connection keeps its cards and draws no line", async () => {
      // The file's default connection carries no readOnly.
      let absentView: ReturnType<typeof render>;
      await act(async () => {
        absentView = render(<OperationsTab />);
      });

      expect(absentView!.queryByTestId("operations-read-only")).toBeNull();
      expect(absentView!.queryByText("Run Analyze")).not.toBeNull();
      cleanup();

      // `false` is the same mode as absent, so it keeps the cards too.
      mockConnectionsList = [{ ...readOnlyConnection, readOnly: false }];
      let falseView: ReturnType<typeof render>;
      await act(async () => {
        falseView = render(<OperationsTab />);
      });

      expect(falseView!.queryByTestId("operations-read-only")).toBeNull();
      expect(falseView!.queryByText("Run Analyze")).not.toBeNull();
    });

    // #1418: the section above was gated and the rows were not, so a read-only connection offered Load on a row,
    // the route refused it, and the dialog closed with nothing said.
    const rowTitles = (container: HTMLElement) =>
      Array.from(container.querySelectorAll("button[title]")).map((button) => button.getAttribute("title"));

    test("draws no per-row maintenance control, where the same connection read-write draws them", async () => {
      mockConnectionsList = [{ ...readOnlyConnection, readOnly: false }];
      let writable: ReturnType<typeof render>;
      await act(async () => {
        writable = render(<OperationsTab />);
      });
      const offered = rowTitles(writable!.container);
      expect(offered.length).toBeGreaterThan(0);
      cleanup();

      mockConnectionsList = [readOnlyConnection];
      let guarded: ReturnType<typeof render>;
      await act(async () => {
        guarded = render(<OperationsTab />);
      });
      // The row is still listed: only its controls are withheld.
      expect(guarded!.queryByText("users")).not.toBeNull();
      expect(rowTitles(guarded!.container)).toEqual([]);
      // The section above already says why, so the rows do not say it a second time.
      expect(guarded!.queryByTestId("operations-rows-read-only")).toBeNull();
    });

    test("says why beside the rows when the engine's only operations are per-row ones", async () => {
      // Milvus-shaped: Load and Release run on one collection and nothing runs on the whole database, so the
      // Global Operations section draws nothing and its read-only line is not there to explain the missing controls.
      mockMetadata = {
        capabilities: {
          supportsMaintenance: true,
          maintenanceOperations: ["disarm"],
          maintenanceOperationSpecs: { disarm: { label: "Release Object", perEntity: true, global: false } },
        },
      };
      mockConnectionsList = [readOnlyConnection];
      let guarded: ReturnType<typeof render>;
      await act(async () => {
        guarded = render(<OperationsTab />);
      });
      expect(guarded!.queryByTestId("operations-read-only")).toBeNull();
      expect(guarded!.getByTestId("operations-rows-read-only").textContent).toBe(line);
      expect(rowTitles(guarded!.container)).toEqual([]);
      cleanup();

      mockConnectionsList = [{ ...readOnlyConnection, readOnly: false }];
      let writable: ReturnType<typeof render>;
      await act(async () => {
        writable = render(<OperationsTab />);
      });
      expect(writable!.queryByTestId("operations-rows-read-only")).toBeNull();
      expect(rowTitles(writable!.container)).toEqual(["Release Object"]);
    });
  });

  // =========================================================================
  // A refusal says why (#1418)
  //
  // The route's sentence reached a toast and nothing else: the operation log recorded a red icon with no reason,
  // and a per-row dialog closed as though the run had been sent.
  // =========================================================================

  describe("a refused run", () => {
    const sentence = "This connection is read-only: turn off Read-only in its settings to write.";
    const refuse = () => {
      monitoringOverride = {
        runMaintenanceOutcome: mock(async () => ({ success: false, error: sentence })),
      };
    };

    /** The `users` row's vacuum control, the second of its two: a one-click run, with no dialog between. */
    const clickVacuumOnUsers = async (view: ReturnType<typeof render>) => {
      const rows = view.container.querySelectorAll(".divide-y > div");
      const users = Array.from(rows).find((row) => row.textContent?.includes("users"));
      await act(async () => {
        fireEvent.click(users!.querySelectorAll("button")[1]!);
      });
    };

    test("writes the reason into the operation log entry of a one-click row control", async () => {
      refuse();
      let view: ReturnType<typeof render>;
      await act(async () => {
        view = render(<OperationsTab />);
      });
      await clickVacuumOnUsers(view!);

      await waitFor(() => expect(view!.queryByText("VACUUM")).not.toBeNull());
      expect(view!.getByTestId("operation-log-error").textContent).toBe(sentence);
    });

    test("keeps the per-row dialog open on the reason instead of closing as though it was sent", async () => {
      mockMetadata = { capabilities: SYNTHETIC_ENTITY_CAPABILITIES };
      refuse();
      let view: ReturnType<typeof render>;
      await act(async () => {
        view = render(<OperationsTab />);
      });
      await act(async () => {
        fireEvent.click(view!.container.querySelector('button[title="Release Object"]') as HTMLButtonElement);
      });
      const dialog = view!.getByRole("alertdialog", { name: "Release Object" });
      fireEvent.change(within(dialog).getByLabelText("Type users to confirm"), { target: { value: "users" } });
      await act(async () => {
        fireEvent.click(within(dialog).getByRole("button", { name: "Release Object" }));
      });

      await waitFor(() => expect(within(dialog).queryByText(sentence)).not.toBeNull());
      expect(view!.queryByRole("alertdialog", { name: "Release Object" })).not.toBeNull();
      expect(view!.getByTestId("operation-log-error").textContent).toBe(sentence);
    });

    test("a run that worked writes no reason", async () => {
      let view: ReturnType<typeof render>;
      await act(async () => {
        view = render(<OperationsTab />);
      });
      await clickVacuumOnUsers(view!);

      await waitFor(() => expect(view!.queryByText("VACUUM")).not.toBeNull());
      expect(view!.queryByTestId("operation-log-error")).toBeNull();
    });
  });

  // =========================================================================
  // Declared cards (#1089, section 7.2)
  //
  // An operation the gate offers globally with a `title` gets one card of its own, in
  // the provider's words, in place of the card worded from ProviderLabels; a card
  // declared with `confirmation: "typed"` sends nothing until the connection's name is
  // typed exactly. No shipped provider declared a title before #1089, so every existing
  // page renders as the tests above pin it.
  // =========================================================================

  const COMPACT_DESCRIPTION =
    "Removes every revision before the current one. History reads before it fail, and a watch from an older revision is cancelled.";
  const DEFRAGMENT_DESCRIPTION =
    "Rebuilds the database file of the member this connection reaches, and only that member. That member blocks reads and writes while it runs.";
  const DISARM_DESCRIPTION =
    "Clears every raised alarm. Defragment every member that alarm list names first: a NOSPACE alarm comes back on the next write if the database is still over its quota.";
  const UNNAMED =
    "This operation is confirmed by typing the connection's name, and this connection has none. Give it a name in its connection settings first.";

  /** Three whole-database operations, each declared with a card of its own (#1089 7.2). */
  const declaredCardsMetadata = {
    capabilities: {
      supportsMaintenance: true,
      maintenanceOperations: ["compact", "defragment", "disarm"],
      maintenanceOperationSpecs: {
        compact: {
          label: "Compact history",
          title: "Compact history",
          description: COMPACT_DESCRIPTION,
          global: true,
          perEntity: false,
          confirmation: "typed",
        },
        defragment: {
          label: "Defragment",
          title: "Defragment the member",
          description: DEFRAGMENT_DESCRIPTION,
          global: true,
          perEntity: false,
          confirmation: "typed",
        },
        disarm: {
          label: "Disarm alarms",
          title: "Disarm alarms",
          description: DISARM_DESCRIPTION,
          global: true,
          perEntity: false,
          confirmation: "typed",
        },
      },
      tablesAreDerivedGroupings: true,
    },
  };

  /** Clicks a card's button and returns the typed dialog it opened, found by the dialog's title. */
  const openTypedDialog = async (view: ReturnType<typeof render>, label: string, title: string) => {
    await act(async () => {
      fireEvent.click(view.getByRole("button", { name: label }));
    });
    return view.getByRole("alertdialog", { name: title });
  };

  test("draws one card per declared operation, in declaration order and in the provider's own words", async () => {
    mockMetadata = declaredCardsMetadata;
    const view = await render_();

    expect(view.queryByText("Global Operations")).not.toBeNull();
    expect(Array.from(view.container.querySelectorAll("h4")).map((heading) => heading.textContent)).toEqual([
      "Compact history",
      "Defragment the member",
      "Disarm alarms",
    ]);
    for (const label of ["Compact history", "Defragment", "Disarm alarms"]) {
      expect(view.getByRole("button", { name: label })).toBeTruthy();
    }
    for (const description of [COMPACT_DESCRIPTION, DEFRAGMENT_DESCRIPTION, DISARM_DESCRIPTION]) {
      expect(view.queryByText(description)).not.toBeNull();
    }
    // None of the three is an operation the ProviderLabels cards send, so none of those renders.
    for (const legacy of [
      "Run Analyze",
      "Run Vacuum",
      "Run Reindex",
      "Update Statistics",
      "Reclaim Space",
      "Rebuild Indexes",
    ]) {
      expect({ legacy, drawn: view.queryByText(legacy) !== null }).toEqual({ legacy, drawn: false });
    }
    expect(
      view.queryByText("These operations can be resource-intensive. Avoid running them during peak traffic hours."),
    ).not.toBeNull();
    expect(mockRunMaintenance).not.toHaveBeenCalled();
  });

  test.each<[string, string, string, string]>([
    ["compact", "Compact history", "Compact history", COMPACT_DESCRIPTION],
    ["defragment", "Defragment", "Defragment the member", DEFRAGMENT_DESCRIPTION],
    ["disarm", "Disarm alarms", "Disarm alarms", DISARM_DESCRIPTION],
  ])(
    "%s sends nothing until the connection's name is typed exactly, then sends once",
    async (type, label, title, description) => {
      mockMetadata = declaredCardsMetadata;
      const view = await render_();

      const dialog = await openTypedDialog(view, label, title);
      expect(dialog.textContent).toContain(description);
      expect(mockRunMaintenance).not.toHaveBeenCalled();

      const input = within(dialog).getByLabelText("Type PG Dev to confirm") as HTMLInputElement;
      const confirm = within(dialog).getByRole("button", { name: title }) as HTMLButtonElement;
      expect(confirm.className).toContain("bg-danger-solid");
      expect(confirm.disabled).toBe(true);
      for (const wrong of ["pg dev", "PG DEV", " PG Dev", "PG Dev "]) {
        fireEvent.change(input, { target: { value: wrong } });
        expect({ wrong, disabled: confirm.disabled }).toEqual({ wrong, disabled: true });
      }
      // Enter submits the form even while the button is disabled, and still sends nothing.
      fireEvent.submit(dialog.querySelector("form") as HTMLFormElement);
      expect(mockRunMaintenance).not.toHaveBeenCalled();

      fireEvent.change(input, { target: { value: "PG Dev" } });
      expect(confirm.disabled).toBe(false);
      await act(async () => {
        fireEvent.click(confirm);
      });

      await waitFor(() => expect(view.queryByRole("alertdialog")).toBeNull());
      expect(mockRunMaintenance).toHaveBeenCalledTimes(1);
      expect(mockRunMaintenance).toHaveBeenCalledWith(type, undefined, undefined);
      expect(view.queryByText(type.toUpperCase())).not.toBeNull();
    },
  );

  test("Cancel sends nothing, and focus goes back to the card's button", async () => {
    mockMetadata = declaredCardsMetadata;
    const view = await render_();
    view.getByRole("button", { name: "Disarm alarms" }).focus();

    const dialog = await openTypedDialog(view, "Disarm alarms", "Disarm alarms");
    fireEvent.change(within(dialog).getByLabelText("Type PG Dev to confirm"), { target: { value: "PG Dev" } });
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    });

    await waitFor(() => expect(view.queryByRole("alertdialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(view.getByRole("button", { name: "Disarm alarms" })));
    expect(mockRunMaintenance).not.toHaveBeenCalled();
  });

  test("a dialog confirmed once and opened again starts empty, its confirm button disabled", async () => {
    mockMetadata = declaredCardsMetadata;
    const view = await render_();

    const first = await openTypedDialog(view, "Compact history", "Compact history");
    fireEvent.change(within(first).getByLabelText("Type PG Dev to confirm"), { target: { value: "PG Dev" } });
    await act(async () => {
      fireEvent.click(within(first).getByRole("button", { name: "Compact history" }));
    });
    await waitFor(() => expect(view.queryByRole("alertdialog")).toBeNull());
    expect(mockRunMaintenance).toHaveBeenCalledTimes(1);

    const second = await openTypedDialog(view, "Compact history", "Compact history");
    expect((within(second).getByLabelText("Type PG Dev to confirm") as HTMLInputElement).value).toBe("");
    expect((within(second).getByRole("button", { name: "Compact history" }) as HTMLButtonElement).disabled).toBe(true);
    expect(mockRunMaintenance).toHaveBeenCalledTimes(1);
  });

  test("a connection whose name is empty gets the name sentence in place of the field, and nothing is sent", async () => {
    mockMetadata = declaredCardsMetadata;
    mockConnectionsList = [{ ...mockConnectionsList[0], name: "" }];
    const view = await render_();

    const dialog = await openTypedDialog(view, "Compact history", "Compact history");
    expect(dialog.textContent).toContain(UNNAMED);
    expect(within(dialog).queryByRole("textbox")).toBeNull();
    expect((within(dialog).getByRole("button", { name: "Compact history" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.submit(dialog.querySelector("form") as HTMLFormElement);
    expect(mockRunMaintenance).not.toHaveBeenCalled();
  });

  test.each<[string, string, string]>([
    ["analyze", "Run Analyze", "Update Statistics"],
    ["vacuum", "Run Vacuum", "Reclaim Space"],
    ["reindex", "Run Reindex", "Rebuild Indexes"],
  ])(
    "a title on %s draws its declared card in place of the card worded from ProviderLabels",
    async (type, legacyLabel, legacyTitle) => {
      mockMetadata = {
        capabilities: {
          supportsMaintenance: true,
          maintenanceOperations: ["analyze", "vacuum", "reindex"],
          maintenanceOperationSpecs: {
            [type]: {
              label: `Declared ${type}`,
              title: `The declared ${type} card`,
              description: `Runs ${type} over the whole database.`,
              global: true,
              perEntity: false,
            },
          },
        },
      };
      const view = await render_();

      expect(view.queryByText(legacyLabel)).toBeNull();
      expect(view.queryByText(legacyTitle)).toBeNull();
      expect(view.getAllByText(`The declared ${type} card`)).toHaveLength(1);
      // The other two keep their worded cards: one operation never has two cards, and none loses its only one.
      for (const other of ["Run Analyze", "Run Vacuum", "Run Reindex"].filter((label) => label !== legacyLabel)) {
        expect({ other, drawn: view.queryByText(other) !== null }).toEqual({ other, drawn: true });
      }

      // No typed confirmation is declared, so the card asks the plain whole-database question every
      // card on the tab asks (#1438), under its own label, and sends once that is answered.
      await act(async () => {
        fireEvent.click(view.getByRole("button", { name: `Declared ${type}` }));
      });
      expect(within(view.getByRole("alertdialog")).queryByRole("textbox")).toBeNull();
      await confirmWholeDatabaseRun(view, `Declared ${type}`);
      expect(mockRunMaintenance).toHaveBeenCalledWith(type, undefined, undefined);
    },
  );

  // The probe of `engines[].facets.maintenanceSpecs[].title` in the stamped members of the contract ratchet (libredb/libredb-studio-plugins#21 item 2): at its none,
  // null, Studio draws its own card and the engine's own warning text is dropped.
  test("a whole-database operation with no title is drawn on Studio's own card, and its stated description is not drawn", async () => {
    const description = `Runs analyze over the whole database (${crypto.randomUUID()}).`;
    mockMetadata = {
      capabilities: {
        supportsMaintenance: true,
        maintenanceOperations: ["analyze"],
        maintenanceOperationSpecs: {
          analyze: { label: "Declared analyze", description, global: true, perEntity: false },
        },
      },
    };
    const view = await render_();

    expect(view.queryByText("Run Analyze")).not.toBeNull();
    expect(view.queryByText("Update Statistics")).not.toBeNull();
    expect(view.queryByText(description)).toBeNull();
  });

  test("a title on the operation a redirected vacuum slot names withholds that slot", async () => {
    // MySQL's shape: the vacuum wording names `optimize`, so the vacuum card sends optimize, and a declared
    // optimize card takes its place rather than standing beside it.
    mockMetadata = {
      capabilities: {
        supportsMaintenance: true,
        maintenanceOperations: ["analyze", "optimize"],
        maintenanceOperationSpecs: {
          analyze: { label: "Analyze Table", perEntity: true, global: true },
          optimize: {
            label: "Optimize now",
            title: "Optimize every table",
            description: "Runs OPTIMIZE TABLE over every table.",
            perEntity: false,
            global: true,
          },
        },
      },
      labels: {
        vacuumActionOperation: "optimize",
        vacuumGlobalLabel: "Run Optimize",
        vacuumGlobalTitle: "Optimize Tables",
        vacuumGlobalDesc: "Runs OPTIMIZE TABLE over every table in the database.",
      },
    };
    const view = await render_();

    expect(view.queryByText("Run Optimize")).toBeNull();
    expect(view.queryByText("Optimize Tables")).toBeNull();
    expect(view.getAllByText("Optimize every table")).toHaveLength(1);
    expect(view.queryByText("Run Analyze")).not.toBeNull();
  });

  test("a title the gate does not offer globally draws no card", async () => {
    mockMetadata = {
      capabilities: {
        supportsMaintenance: true,
        maintenanceOperations: ["compact"],
        maintenanceOperationSpecs: {
          // Declared with no whole-database form.
          compact: {
            label: "Compact history",
            title: "Compact history",
            description: COMPACT_DESCRIPTION,
            global: false,
            perEntity: false,
          },
          // Worded, but not an operation the provider declares: the route would answer 400.
          disarm: {
            label: "Disarm alarms",
            title: "Disarm alarms",
            description: DISARM_DESCRIPTION,
            global: true,
            perEntity: false,
          },
        },
      },
    };
    const view = await render_();

    expect(view.queryByText("Compact history")).toBeNull();
    expect(view.queryByText("Disarm alarms")).toBeNull();
    expect(view.queryByText("Global Operations")).toBeNull();
  });

  test("an operation listed twice still draws one card", async () => {
    mockMetadata = {
      capabilities: { ...declaredCardsMetadata.capabilities, maintenanceOperations: ["disarm", "disarm"] },
    };
    const view = await render_();

    expect(view.getAllByRole("button", { name: "Disarm alarms" })).toHaveLength(1);
  });

  test("the three new operations get no per-row control", async () => {
    // TABLE_ACTIONS is not a reader of them: rows here are addressable, so only that list withholds them.
    mockMetadata = {
      capabilities: { ...declaredCardsMetadata.capabilities, tablesAreDerivedGroupings: false },
    };
    const { container } = await render_();

    expect(titlesIn(container)).toEqual([]);
  });

  test("a per-row control sends with one click, even for an operation whose global card asks for the name", async () => {
    // Not a shape any provider may declare: tests/unit/db/maintenance-confirmation-capability.test.ts refuses
    // `confirmation` beside `perEntity: true`. It pins that the per-row controls read neither the new fields
    // nor the typed dialog.
    mockMetadata = {
      capabilities: {
        supportsMaintenance: true,
        maintenanceOperations: ["analyze"],
        maintenanceOperationSpecs: {
          analyze: {
            label: "Analyze Table",
            title: "Analyze the database",
            description: "Runs ANALYZE over the whole database.",
            perEntity: true,
            global: true,
            confirmation: "typed",
          },
        },
      },
    };
    const view = await render_();

    await act(async () => {
      fireEvent.click(view.container.querySelector('button[title="Analyze Table"]') as HTMLButtonElement);
    });
    expect(view.queryByRole("alertdialog")).toBeNull();
    expect(mockRunMaintenance).toHaveBeenCalledWith("analyze", "users", "public");

    // The same operation's card asks.
    await act(async () => {
      fireEvent.click(view.getByText("Analyze Table", { selector: "button" }));
    });
    expect(view.getByRole("alertdialog", { name: "Analyze the database" })).toBeTruthy();
    expect(mockRunMaintenance).toHaveBeenCalledTimes(1);
  });

  test("a read-only connection draws the one line in place of the declared cards, and no card of theirs", async () => {
    // Declared cards are the section's only global operations here, as they are on a key-value store's declaration
    // (#1089 Task 6 beside Task 7).
    mockMetadata = declaredCardsMetadata;
    mockConnectionsList = [
      {
        id: "c1",
        name: "Guarded",
        type: "postgres",
        host: "localhost",
        port: 5432,
        database: "dev",
        readOnly: true,
        createdAt: new Date(),
      },
    ];
    const view = await render_();

    const section = view.getByTestId("operations-read-only");
    expect(section.textContent).toContain("Global Operations");
    expect(section.textContent).toContain("This connection is read-only: use a read-write connection for maintenance");
    for (const label of ["Compact history", "Defragment", "Disarm alarms"]) {
      expect({ label, drawn: view.queryByRole("button", { name: label }) !== null }).toEqual({ label, drawn: false });
    }
    for (const description of [COMPACT_DESCRIPTION, DEFRAGMENT_DESCRIPTION, DISARM_DESCRIPTION]) {
      expect(view.queryByText(description)).toBeNull();
    }
  });

  // =========================================================================
  // Declared per-row operations, the typed target and the preview (spec 3.11)
  //
  // The synthetic declaration of tests/fixtures/maintenance-entity-operations.ts: two per-row operations outside
  // MaintenanceType, "Release Object" (typed target) and "Load Object" (typed target and preview), declared in that
  // order. No shipped provider declares either; the census suite pins that.
  // =========================================================================

  const mockPreview = mock(async (): Promise<typeof SYNTHETIC_PREVIEW> => SYNTHETIC_PREVIEW);

  /** Clicks a row's control, found by its title, and returns the dialog it opened, found by the dialog's title. */
  const openRowDialog = async (view: ReturnType<typeof render>, title: string) => {
    await act(async () => {
      fireEvent.click(view.container.querySelector(`button[title="${title}"]`) as HTMLButtonElement);
    });
    return view.getByRole("alertdialog", { name: title });
  };

  const withPreview = (preview: () => Promise<typeof SYNTHETIC_PREVIEW>) => {
    mockPreview.mockClear();
    mockPreview.mockImplementation(preview);
    monitoringOverride = { previewMaintenance: mockPreview };
  };

  test("draws one row control per declared per-row operation, after the tab's own, in declaration order", async () => {
    mockMetadata = { capabilities: SYNTHETIC_ENTITY_CAPABILITIES };
    const { container } = await render_();

    expect(titlesIn(container)).toEqual(["Analyze Table", "Release Object", "Load Object"]);
    expect(mockRunMaintenance).not.toHaveBeenCalled();
  });

  test("a typed-target control sends nothing until the row's own name is typed exactly, then sends once", async () => {
    mockMetadata = { capabilities: SYNTHETIC_ENTITY_CAPABILITIES };
    const view = await render_();

    const dialog = await openRowDialog(view, "Release Object");
    expect(dialog.textContent).toContain("Release Object runs on users only.");
    const input = within(dialog).getByLabelText("Type users to confirm") as HTMLInputElement;
    const confirm = within(dialog).getByRole("button", { name: "Release Object" }) as HTMLButtonElement;
    for (const wrong of ["drop", "USERS", "Users", "PG Dev", " users", "users "]) {
      fireEvent.change(input, { target: { value: wrong } });
      expect({ wrong, disabled: confirm.disabled }).toEqual({ wrong, disabled: true });
    }
    fireEvent.submit(dialog.querySelector("form") as HTMLFormElement);
    expect(mockRunMaintenance).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: "users" } });
    await act(async () => {
      fireEvent.click(confirm);
    });

    await waitFor(() => expect(view.queryByRole("alertdialog")).toBeNull());
    expect(mockRunMaintenance).toHaveBeenCalledTimes(1);
    expect(mockRunMaintenance).toHaveBeenCalledWith("disarm", "users", "public");
    expect(view.queryByText("DISARM")).not.toBeNull();
  });

  test("a preview control reads the preview, shows it, and asks for the row's name before it sends", async () => {
    mockMetadata = { capabilities: SYNTHETIC_ENTITY_CAPABILITIES };
    withPreview(async () => SYNTHETIC_PREVIEW);
    const view = await render_();

    const dialog = await openRowDialog(view, "Load Object");
    await waitFor(() => expect(within(dialog).queryByText(SYNTHETIC_PREVIEW.summary)).not.toBeNull());
    expect(mockPreview).toHaveBeenCalledTimes(1);
    expect(mockPreview).toHaveBeenCalledWith("compact", "users", "public");
    for (const fact of SYNTHETIC_PREVIEW.facts) {
      expect(dialog.textContent).toContain(fact.label);
      expect(dialog.textContent).toContain(fact.value);
    }
    expect(dialog.textContent).toContain("as reported by the server, possibly several seconds old");

    const confirm = within(dialog).getByRole("button", { name: "Load Object" }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    fireEvent.change(within(dialog).getByLabelText("Type users to confirm"), { target: { value: "users" } });
    await act(async () => {
      fireEvent.click(confirm);
    });

    await waitFor(() => expect(view.queryByRole("alertdialog")).toBeNull());
    expect(mockRunMaintenance).toHaveBeenCalledTimes(1);
    expect(mockRunMaintenance).toHaveBeenCalledWith("compact", "users", "public");
  });

  test("a refused preview shows the refusal, with no confirm button, and sends nothing", async () => {
    mockMetadata = { capabilities: SYNTHETIC_ENTITY_CAPABILITIES };
    withPreview(async () => SYNTHETIC_REFUSED_PREVIEW);
    const view = await render_();

    const dialog = await openRowDialog(view, "Load Object");
    await waitFor(() => expect(within(dialog).queryByText(SYNTHETIC_REFUSED_PREVIEW.refusal as string)).not.toBeNull());
    expect(within(dialog).queryByRole("button", { name: "Load Object" })).toBeNull();
    expect(within(dialog).queryByLabelText("Type users to confirm")).toBeNull();
    expect(mockRunMaintenance).not.toHaveBeenCalled();
  });

  test("a preview the route refuses shows the route's sentence, with no confirm button", async () => {
    mockMetadata = { capabilities: SYNTHETIC_ENTITY_CAPABILITIES };
    withPreview(async () => {
      throw new Error("This operation has no preview");
    });
    const view = await render_();

    const dialog = await openRowDialog(view, "Load Object");
    await waitFor(() => expect(within(dialog).queryByText("This operation has no preview")).not.toBeNull());
    expect(within(dialog).queryByRole("button", { name: "Load Object" })).toBeNull();
    expect(mockRunMaintenance).not.toHaveBeenCalled();
  });

  test("a preview dialog opened again starts empty and reads the preview again", async () => {
    mockMetadata = { capabilities: SYNTHETIC_ENTITY_CAPABILITIES };
    withPreview(async () => SYNTHETIC_PREVIEW);
    const view = await render_();

    const first = await openRowDialog(view, "Load Object");
    await waitFor(() => expect(within(first).queryByText(SYNTHETIC_PREVIEW.summary)).not.toBeNull());
    fireEvent.change(within(first).getByLabelText("Type users to confirm"), { target: { value: "users" } });
    await act(async () => {
      fireEvent.click(within(first).getByRole("button", { name: "Cancel" }));
    });
    await waitFor(() => expect(view.queryByRole("alertdialog")).toBeNull());

    const second = await openRowDialog(view, "Load Object");
    await waitFor(() => expect(within(second).queryByText(SYNTHETIC_PREVIEW.summary)).not.toBeNull());
    expect((within(second).getByLabelText("Type users to confirm") as HTMLInputElement).value).toBe("");
    expect(mockPreview).toHaveBeenCalledTimes(2);
    expect(mockRunMaintenance).not.toHaveBeenCalled();
  });

  test("a whole-database card with a typed confirmation still asks for the connection's name, not a row's", async () => {
    mockMetadata = { capabilities: SYNTHETIC_ENTITY_CAPABILITIES };
    const view = await render_();

    const dialog = await openTypedDialog(view, "Defragment", "Defragment the member");
    expect(within(dialog).getByLabelText("Type PG Dev to confirm")).toBeTruthy();
    expect(mockRunMaintenance).not.toHaveBeenCalled();
  });

  // A server-level connection is monitored one database at a time (#1530).
  test("a deep link's database is monitored until the operator picks another, and none before one is known", async () => {
    mockMetadata = {
      capabilities: {
        ...mockMetadata!.capabilities,
        catalogSessions: true,
        containerLevels: [{ id: "catalog" }, { id: "schema" }],
      },
    };
    await act(async () => {
      render(<OperationsTab />);
    });
    expect(lastMonitored).toEqual({ connection: null, catalog: undefined, readsPanels: true });
    cleanup();

    mockCatalogs = { catalogs: ["analytics", "shop"], catalog: "analytics" };
    // Listed beside it, a connection whose type names no provider, whose pick is refused below (FND-1).
    mockConnectionsList = [
      ...mockConnectionsList,
      { ...mockConnectionsList[0], id: "u", name: "Acme", type: "acmefoo" },
    ];
    setMockSearchParams(
      new URLSearchParams([
        ["path", "shop"],
        ["path", "public"],
        ["path", "users"],
      ]),
    );
    let view: ReturnType<typeof render>;
    await act(async () => {
      view = render(<OperationsTab />);
    });
    expect(lastMonitored?.catalog).toBe("shop");
    await act(async () => {
      fireEvent.keyDown(view!.getByRole("combobox", { name: "Database" }), { key: "ArrowDown" });
    });
    await act(async () => {
      fireEvent.keyDown(view!.getByRole("option", { name: "analytics" }), { key: "Enter" });
    });
    expect(mockSetCatalog).toHaveBeenCalledWith("analytics");
    expect(lastMonitored?.catalog).toBe("analytics");

    // A refused pick changes nothing: the picked database stays, rather than the linked one coming back.
    await act(async () => {
      fireEvent.keyDown(view!.getAllByRole("combobox")[0], { key: "ArrowDown" });
    });
    await act(async () => {
      fireEvent.keyDown(view!.getByRole("option", { name: /^Acme/ }), { key: "Enter" });
    });
    expect(lastMonitored?.catalog).toBe("analytics");
  });

  test("a declaration that failed to read does not hold the tab: it monitors the connection as before", async () => {
    mockMetadata = null;
    mockMetadataError = "provider-meta refused";
    await act(async () => {
      render(<OperationsTab />);
    });
    expect(monitoredCalls.some((call) => call.connection !== null)).toBe(true);
    expect(lastMonitored?.catalog).toBeUndefined();
  });

  test("nothing is read while the declaration is pending, and the first read names the database", async () => {
    const serverLevel = {
      capabilities: {
        ...mockMetadata!.capabilities,
        catalogSessions: true,
        containerLevels: [{ id: "catalog" }, { id: "schema" }],
      },
    };
    mockMetadata = null;
    await act(async () => {
      render(<OperationsTab />);
    });
    expect(monitoredCalls.length).toBeGreaterThan(0);
    expect(monitoredCalls.every((call) => call.connection === null)).toBe(true);
    cleanup();

    mockMetadata = serverLevel;
    mockCatalogs = { catalogs: ["analytics", "shop"], catalog: "analytics" };
    monitoredCalls.length = 0;
    await act(async () => {
      render(<OperationsTab />);
    });
    expect(monitoredCalls.find((call) => call.connection !== null)?.catalog).toBe("analytics");
  });

  test("a database list the server refuses is shown, nothing is read, and Refresh lists it again", async () => {
    mockMetadata = {
      capabilities: {
        ...mockMetadata!.capabilities,
        catalogSessions: true,
        containerLevels: [{ id: "catalog" }, { id: "schema" }],
      },
    };
    mockUseCatalogs.mockImplementation(realUseCatalogs);
    // Held, the real monitoring hook has no data to show.
    monitoringOverride = { data: null };
    mockGlobalFetch({
      "/api/db/objects/containers": { ok: false, status: 503, json: { error: "permission denied to list databases" } },
    });
    try {
      let view: ReturnType<typeof render>;
      await act(async () => {
        view = render(<OperationsTab />);
      });
      expect(await view!.findByText("permission denied to list databases")).toBeTruthy();
      expect(monitoredCalls.every((call) => call.connection === null)).toBe(true);

      mockGlobalFetch({
        "/api/db/objects/containers": { ok: true, json: [{ path: ["analytics"], name: "analytics", level: 0 }] },
      });
      await act(async () => {
        fireEvent.click(view!.getByRole("button", { name: /Refresh/ }));
      });
      await waitFor(() => expect(lastMonitored?.catalog).toBe("analytics"));
    } finally {
      restoreGlobalFetch();
    }
  });

  // =========================================================================
  // Monitoring panels the engine does not offer (FND-4)
  // =========================================================================

  const connectionOfType = (type: string) => ({
    id: "c-facets",
    name: `${type} facets`,
    type,
    host: "localhost",
    port: 1,
    database: "dev",
    createdAt: new Date(),
  });

  test("draws no Sessions card where the engine does not offer sessions", async () => {
    expect(publishedEngine("libredb").record.client.monitoring.activeSessions).toBe("not-offered");
    expect(publishedEngine("libredb").record.client.monitoring.tables).toBe("offered");
    mockConnectionsList = [connectionOfType("libredb")];
    mockActiveConnectionId = "c-facets";
    let view: ReturnType<typeof render>;
    await act(async () => {
      view = render(<OperationsTab />);
    });
    expect(view!.queryByText("Tables (1)")).not.toBeNull();
    expect(view!.queryByText(/^Sessions/)).toBeNull();
    expect(view!.queryByText("1234")).toBeNull();
    expect(view!.queryByTestId("operations-nothing-offered")).toBeNull();
  });

  test("draws no Tables card where the engine does not offer table statistics", async () => {
    // No engine Studio bundles offers sessions without table statistics, so a planted package engine's entry does.
    savedConnectionOf(SESSIONS_ID);
    mockMetadata = { capabilities: packageEngineCapabilities() as unknown as Record<string, unknown> };
    let view: ReturnType<typeof render>;
    await act(async () => {
      view = render(<OperationsTab />, { catalog: plantedCatalog() });
    });
    expect(view!.queryByText("Sessions (1)")).not.toBeNull();
    expect(view!.queryByText(/^Tables/)).toBeNull();
    expect(view!.queryByText("users")).toBeNull();
    expect(view!.queryByTestId("operations-nothing-offered")).toBeNull();
  });

  test("says the same of an engine whose rows are derived groupings and which offers no table statistics", async () => {
    savedConnectionOf(NONE_ID);
    mockMetadata = {
      capabilities: { supportsMaintenance: false, maintenanceOperations: [], tablesAreDerivedGroupings: true },
    };
    let view: ReturnType<typeof render>;
    await act(async () => {
      view = render(<OperationsTab />, { catalog: plantedCatalog() });
    });
    expect(view!.getByTestId("operations-nothing-offered").textContent).toBe(
      "This engine offers no maintenance, no session list and no table statistics in LibreDB Studio.",
    );
  });

  test("never says an engine whose rows are derived groupings offers no table statistics", async () => {
    // LibreDB's entry in the published catalog, served from its provider package since #3182: it offers the tables
    // panel and no session list, and its rows are derived groupings.
    const published = publishedClientCatalog();
    const panels = published.engines.find((engine) => engine.id === "libredb")?.client.monitoring;
    expect(panels).toMatchObject({ tables: "offered", activeSessions: "not-offered" });
    mockConnectionsList = [connectionOfType("libredb")];
    mockActiveConnectionId = "c-facets";
    mockMetadata = {
      capabilities: { supportsMaintenance: false, maintenanceOperations: [], tablesAreDerivedGroupings: true },
      labels: { entityName: "Key Prefix", entityNamePlural: "Key Prefixes" },
    };
    let view: ReturnType<typeof render>;
    await act(async () => {
      view = render(<OperationsTab />, { catalog: published });
    });
    expect(view!.queryByTestId("operations-nothing-offered")).toBeNull();
    expect(view!.queryByText(/no table statistics/)).toBeNull();
    expect(view!.getByTestId("operations-derived-tables-only").textContent).toBe(
      "This engine offers no maintenance and no session list in LibreDB Studio. Its table statistics group keys rather than name tables, so they are drawn on the Monitoring dashboard's Key Prefixes tab and not here.",
    );
    expect(view!.queryByText(/^Tables/)).toBeNull();
    expect(view!.queryByText(/^Sessions/)).toBeNull();
  });

  test("claims nothing while the engine's capabilities are unknown", async () => {
    savedConnectionOf(NONE_ID);
    mockMetadata = null;
    let view: ReturnType<typeof render>;
    await act(async () => {
      view = render(<OperationsTab />, { catalog: plantedCatalog() });
    });
    expect(view!.queryByTestId("operations-nothing-offered")).toBeNull();
    expect(view!.queryByTestId("operations-derived-tables-only")).toBeNull();
  });

  test("draws the Tables card and no sentence for an engine that offers table statistics on addressable rows", async () => {
    expect(publishedEngine("libredb").record.client.monitoring.tables).toBe("offered");
    expect(publishedEngine("libredb").record.client.monitoring.activeSessions).toBe("not-offered");
    mockConnectionsList = [connectionOfType("libredb")];
    mockActiveConnectionId = "c-facets";
    mockMetadata = {
      capabilities: { supportsMaintenance: false, maintenanceOperations: [], tablesAreDerivedGroupings: false },
    };
    let view: ReturnType<typeof render>;
    await act(async () => {
      view = render(<OperationsTab />);
    });
    expect(view!.queryByText("Tables (1)")).not.toBeNull();
    expect(view!.queryByTestId("operations-derived-tables-only")).toBeNull();
    expect(view!.queryByTestId("operations-nothing-offered")).toBeNull();
  });

  test("names a failed capabilities read, and what the engine's row says it does not offer", async () => {
    savedConnectionOf(NONE_ID);
    mockMetadata = null;
    mockMetadataError = "provider-meta refused";
    let view: ReturnType<typeof render>;
    await act(async () => {
      view = render(<OperationsTab />, { catalog: plantedCatalog() });
    });
    expect(view!.getByTestId("operations-capabilities-unavailable").textContent).toBe(
      "Maintenance is withheld because this engine's capabilities could not be read.provider-meta refused",
    );
    expect(view!.getByTestId("operations-capabilities-unavailable-message").textContent).toBe("provider-meta refused");
    expect(view!.getByTestId("operations-no-panels-offered").textContent).toBe(
      "This engine offers no session list and no table statistics in LibreDB Studio.",
    );
    expect(view!.queryByTestId("operations-nothing-offered")).toBeNull();
  });

  test("names a failed capabilities read beside the panels an engine offers, and claims no absent panel", async () => {
    mockConnectionsList = [connectionOfType("postgres")];
    mockActiveConnectionId = "c-facets";
    mockMetadata = null;
    mockMetadataError = "provider-meta refused";
    let view: ReturnType<typeof render>;
    await act(async () => {
      view = render(<OperationsTab />);
    });
    expect(view!.getByTestId("operations-capabilities-unavailable-message").textContent).toBe("provider-meta refused");
    expect(view!.queryByTestId("operations-no-panels-offered")).toBeNull();
    expect(view!.queryByText("Tables (1)")).not.toBeNull();
  });

  test("draws no nothing-offered sentence where the engine offers maintenance", async () => {
    savedConnectionOf(NONE_ID);
    let view: ReturnType<typeof render>;
    await act(async () => {
      view = render(<OperationsTab />, { catalog: plantedCatalog() });
    });
    expect(view!.queryByText("Global Operations")).not.toBeNull();
    expect(view!.queryByTestId("operations-nothing-offered")).toBeNull();
  });

  // =========================================================================
  // A served provider package's engine, read from its entry in the served catalog
  // =========================================================================

  /** The planted engine that offers overview, active sessions and table statistics. */
  const CARDS_ID = "acmeopscards";
  /** The planted engine whose declaration offers no monitoring panel. */
  const NONE_ID = "acmemonnone";
  /** The planted engine that offers overview and active sessions, and no table statistics. */
  const SESSIONS_ID = "acmeopssessions";
  const offering =
    (offered: readonly string[]) =>
    (engine: Record<string, Record<string, unknown>>): void => {
      const monitoring = engine.facets.monitoring as Record<string, string>;
      for (const panel of Object.keys(monitoring)) {
        monitoring[panel] = offered.includes(panel) ? "offered" : "not-offered";
      }
    };
  const plantedCatalog = () =>
    plantedClientCatalog([CARDS_ID, NONE_ID, SESSIONS_ID], [], {
      [CARDS_ID]: offering(["overview", "activeSessions", "tables"]),
      [NONE_ID]: offering([]),
      [SESSIONS_ID]: offering(["overview", "activeSessions"]),
    }).client;
  /** One saved connection of engine `type`, named with a marker generated at run time, the active one. */
  const savedConnectionOf = (type: string) => {
    const connection = { ...connectionOfType(type), id: randomUUID(), name: `acme ${randomUUID()}` };
    mockConnectionsList = [connection];
    mockActiveConnectionId = connection.id;
    return connection;
  };

  test("a connection of a served package engine is drawn available, with the cards its catalog entry's panels offer", async () => {
    const connection = savedConnectionOf(CARDS_ID);
    mockMetadata = { capabilities: packageEngineCapabilities() as unknown as Record<string, unknown> };
    let view: ReturnType<typeof render>;
    await act(async () => {
      view = render(<OperationsTab />, { catalog: plantedCatalog() });
    });
    expect(view!.queryByText("Connection Unavailable")).toBeNull();
    expect(view!.queryByText("Sessions (1)")).not.toBeNull();
    expect(view!.queryByText("Tables (1)")).not.toBeNull();
    expect(monitoredCalls.some(({ connection: read }) => (read as { id?: string } | null)?.id === connection.id)).toBe(
      true,
    );
  });

  test("a connection whose engine's entry offers no monitoring panel reads no monitoring data and says what it offers", async () => {
    /** Draws a saved connection of engine `type` inside `catalog` and checks it. */
    const readsNothingFor = async (type: string, catalog: ReturnType<typeof plantedCatalog>) => {
      savedConnectionOf(type);
      mockMetadata = { capabilities: { supportsMaintenance: false, maintenanceOperations: [] } };
      monitoredCalls.length = 0;
      let view: ReturnType<typeof render>;
      await act(async () => {
        view = render(<OperationsTab />, { catalog });
      });
      expect([type, view!.queryByText("Connection Unavailable") === null]).toEqual([type, true]);
      expect([type, monitoredCalls.length > 0]).toEqual([type, true]);
      expect([
        type,
        monitoredCalls.filter(({ connection, readsPanels }) => connection !== null && readsPanels !== false),
      ]).toEqual([type, []]);
      expect([type, view!.getByTestId("operations-nothing-offered").textContent]).toEqual([
        type,
        "This engine offers no maintenance, no session list and no table statistics in LibreDB Studio.",
      ]);
      cleanup();
    };
    await readsNothingFor(NONE_ID, plantedCatalog());
  });

  test("a connection whose engine's entry offers no monitoring panel and declares maintenance keeps its maintenance runs, and draws no session to terminate", async () => {
    const connection = savedConnectionOf(NONE_ID);
    let view: ReturnType<typeof render>;
    await act(async () => {
      view = render(<OperationsTab />, { catalog: plantedCatalog() });
    });
    const handed = monitoredCalls.filter(({ connection: read }) => read !== null);
    expect(handed.length > 0).toBe(true);
    expect(handed.map(({ connection: read, readsPanels }) => [(read as { id: string }).id, readsPanels])).toEqual(
      handed.map(() => [connection.id, false]),
    );
    expect(view!.queryByRole("button", { name: /^Terminate session/ })).toBeNull();

    await act(async () => {
      fireEvent.click(view!.getByRole("button", { name: "Run Vacuum" }));
    });
    await confirmWholeDatabaseRun(view!, "Run Vacuum");
    expect(mockRunMaintenance).toHaveBeenCalledTimes(1);
    expect(mockRunMaintenance).toHaveBeenCalledWith("vacuum", undefined, undefined);
  });
});
