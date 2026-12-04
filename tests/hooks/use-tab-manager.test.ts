import "../setup-dom";

import { describe, test, expect, mock, beforeEach } from "bun:test";
import { act, waitFor } from "@testing-library/react";
import { bundledClientCatalog, renderHookWithEngineCatalog as renderHook } from "../helpers/engine-catalog";
import {
  craftedCatalog,
  engineIn,
  PLANTED_ROW_ACTION_MODEL,
  plantedEditorEngine,
} from "../helpers/planted-editor-engine";
import { generateSelectQuery, generateTableQuery } from "@/lib/query-generators";

// Shared mocks — process-wide singletons (no contamination)
import { mockToastDefault, mockToastDismiss, mockToastError } from "../helpers/mock-sonner";
import "../helpers/mock-navigation";

import {
  useTabManager,
  PREVIEW_PAGE_SIZE,
  SERVER_REQUEST_UNAVAILABLE_SENTENCE,
  type ServerRequestWriter,
  type ServerRowActionWriter,
} from "@/hooks/use-tab-manager";
import { holdWorkspaceOwner } from "@/lib/config/base-path";
import type { DatabaseConnection, QueryTab } from "@/lib/types";

type QueryTabType = QueryTab["type"];
import type { DetailedObject } from "@/lib/db/detailed-object";
import type { DatabaseObject, ObjectSourceDocument } from "@/lib/db/types";
import type { ProviderMetadata } from "@/hooks/use-provider-metadata";
import { Neo4jProvider } from "@/lib/db/providers/graph/neo4j/index";
import { graphObjectSegment } from "@/lib/db/graph/objects";
import { InfluxDB3Provider, InfluxDBProvider } from "@/lib/db/providers/timeseries/influxdb/index";
import { evaluateInfluxql } from "@/lib/languages/influxql/policy";
import { CypherNameError } from "@/lib/db/graph/cypher/quote";
import type { generateRowActionQuery } from "@/lib/query-generators";
import { DIALECT_GENERATORS_REFUSED_SENTENCE, SQL_GENERATORS_REFUSED_SENTENCE } from "@/lib/db/query-generators";
import { writtenRequest } from "@/lib/db/query-generators/request-template";
import { offersCountQuery } from "@/lib/db/types";
import { plantedSqlEngines } from "../helpers/generator-engine";

// Helper to create a minimal connection
function makeConnection(overrides: Partial<DatabaseConnection> = {}): DatabaseConnection {
  return {
    id: "conn-1",
    name: "Test DB",
    type: "postgres",
    host: "localhost",
    port: 5432,
    database: "testdb",
    createdAt: new Date(),
    ...overrides,
  };
}

// Helper metadata
const defaultMetadata: ProviderMetadata = {
  capabilities: {
    queryLanguage: "sql" as const,
    supportsExplain: true,
    supportsExternalQueryLimiting: true,
    supportsInlineRowEdit: true,
    supportsMaintenance: true,
    maintenanceOperations: [],
    supportsConnectionString: true,
    schemaRefreshPattern: "CREATE|ALTER|DROP",
    defaultPort: 5432,
  },
  labels: {
    entityName: "Table",
    entityNamePlural: "Tables",
    rowName: "Row",
    rowNamePlural: "Rows",
    selectAction: "SELECT",
    generateAction: "Generate SELECT",
    analyzeAction: "Analyze",
    vacuumAction: "Vacuum",
    searchPlaceholder: "Search tables...",
    analyzeGlobalLabel: "Analyze All",
    analyzeGlobalTitle: "Analyze All Tables",
    analyzeGlobalDesc: "Analyze all tables in the database",
    vacuumGlobalLabel: "Vacuum All",
    vacuumGlobalTitle: "Vacuum All Tables",
    vacuumGlobalDesc: "Vacuum all tables in the database",
  },
};

// Helper schema
const testSchema: DetailedObject[] = [
  {
    name: "users",
    kind: "table",
    path: ["users"],
    columns: [
      { name: "id", type: "integer", nullable: false, isPrimary: true },
      { name: "name", type: "varchar", nullable: true, isPrimary: false },
    ],
    indexes: [],
  },
];

type ToastOptions = { action: { label: string; onClick: () => void } };

function lastToastCall() {
  const call = mockToastDefault.mock.calls.at(-1) as unknown as [string, ToastOptions];
  return { message: call[0], options: call[1] };
}

describe("useTabManager", () => {
  beforeEach(() => {
    localStorage.clear();
    mockToastDefault.mockClear();
    mockToastDismiss.mockClear();
  });

  test("a count query opens and activates an editable tab without executing it", () => {
    const { result } = renderHook(() =>
      useTabManager({ activeConnection: makeConnection(), metadata: defaultMetadata, schema: [] }),
    );
    act(() => result.current.handleGenerateCount(["app", "Order.Items"]));
    const tab = result.current.tabs[1];
    expect(tab.name).toBe("Count: Order.Items");
    expect(tab.query).toBe('SELECT COUNT(*) AS row_count\nFROM app."Order.Items";');
    expect(tab.type).toBe("sql");
    expect(tab.isExecuting).toBe(false);
    expect(tab.result).toBeNull();
    expect(result.current.activeTabId).toBe(tab.id);
  });

  test("a MongoDB count opens in the correct editor language", () => {
    const metadata = {
      ...defaultMetadata,
      capabilities: {
        ...defaultMetadata.capabilities,
        queryLanguage: "json" as const,
        containerLevels: [{ id: "schema", label: "Database", labelPlural: "Databases" }] as const,
      },
    };
    const { result } = renderHook(() =>
      useTabManager({ activeConnection: makeConnection({ type: "mongodb" }), metadata, schema: [] }),
    );
    act(() => result.current.handleGenerateCount(["shop", "orders"]));
    expect(result.current.tabs[1].type).toBe("mongodb");
    // The database rides as its own key (#843), or the count answers for the connected one.
    expect(JSON.parse(result.current.tabs[1].query)).toEqual({
      database: "shop",
      collection: "orders",
      operation: "count",
      filter: {},
    });
  });

  test.each([null, "declared"] as const)("unresolved or unsupported metadata never creates a count tab (%#)", (row) => {
    // A planted engine whose entry states a dialect of its own that offers no count, the dialect the second case's
    // capabilities name.
    const planted = plantedEditorEngine();
    const metadata =
      row === null
        ? null
        : {
            ...defaultMetadata,
            capabilities: { ...defaultMetadata.capabilities, queryDialect: planted.capabilities.queryDialect },
          };
    const activeConnection = makeConnection({ type: planted.engine.id as DatabaseConnection["type"] });
    const { result } = renderHook(() => useTabManager({ activeConnection, metadata, schema: [] }), {
      catalog: planted.catalog,
    });
    act(() => result.current.handleGenerateCount(["user:*"]));
    expect(result.current.tabs).toHaveLength(1);
    expect(result.current.activeTabId).toBe("default");
  });

  test("starts with one default tab", () => {
    const { result } = renderHook(() =>
      useTabManager({
        activeConnection: null,
        metadata: null,
        schema: [],
      }),
    );

    expect(result.current.tabs).toHaveLength(1);
    expect(result.current.tabs[0].id).toBe("default");
    expect(result.current.tabs[0].name).toBe("Query 1");
    expect(result.current.tabs[0].type).toBe("sql");
    expect(result.current.activeTabId).toBe("default");
  });

  test("currentTab returns the active tab", () => {
    const { result } = renderHook(() =>
      useTabManager({
        activeConnection: null,
        metadata: null,
        schema: [],
      }),
    );

    expect(result.current.currentTab).toBeDefined();
    expect(result.current.currentTab.id).toBe("default");
    expect(result.current.currentTab.id).toBe(result.current.activeTabId);
  });

  test("addTab creates a new tab and sets it active", () => {
    const connection = makeConnection();
    const { result } = renderHook(() =>
      useTabManager({
        activeConnection: connection,
        metadata: defaultMetadata,
        schema: [],
      }),
    );

    act(() => {
      result.current.addTab();
    });

    expect(result.current.tabs).toHaveLength(2);
    // The new tab should be the active one
    const newTab = result.current.tabs[1];
    expect(result.current.activeTabId).toBe(newTab.id);
    expect(newTab.name).toBe("Query 2");
    expect(newTab.query).toBe("");
    expect(newTab.result).toBeNull();
    expect(newTab.isExecuting).toBe(false);
  });

  test("closeTab removes a tab when more than 1 tab exists", () => {
    const { result } = renderHook(() =>
      useTabManager({
        activeConnection: null,
        metadata: null,
        schema: [],
      }),
    );

    // Add a second tab first
    act(() => {
      result.current.addTab();
    });
    expect(result.current.tabs).toHaveLength(2);

    const secondTabId = result.current.tabs[1].id;

    // Close the second tab (not the active one in this case; active is second tab)
    // Active is now the second tab, close the first
    act(() => {
      result.current.closeTab("default", { stopPropagation: () => {} } as React.MouseEvent);
    });

    expect(result.current.tabs).toHaveLength(1);
    expect(result.current.tabs[0].id).toBe(secondTabId);
  });

  test("closeTab switches active tab if closing the active one", () => {
    const { result } = renderHook(() =>
      useTabManager({
        activeConnection: null,
        metadata: null,
        schema: [],
      }),
    );

    // Add a second tab
    act(() => {
      result.current.addTab();
    });

    const secondTabId = result.current.tabs[1].id;
    // Active is now the second tab
    expect(result.current.activeTabId).toBe(secondTabId);

    // Close the active (second) tab
    act(() => {
      result.current.closeTab(secondTabId, { stopPropagation: () => {} } as React.MouseEvent);
    });

    expect(result.current.tabs).toHaveLength(1);
    // Should switch to the remaining tab (the default one)
    expect(result.current.activeTabId).toBe("default");
  });

  // X5: the shell hands `closeTab` to the memoized tab bar and `updateCurrentTab` to the
  // memoized mobile header, so a keystroke, which writes the query into the tabs, must not
  // mint either of them anew. `closeTab` must still close against the tabs as they are now.
  test("a query write keeps closeTab and updateCurrentTab, and closeTab reads the latest tabs", () => {
    const { result } = renderHook(() => useTabManager({ activeConnection: null, metadata: null, schema: [] }));
    act(() => {
      result.current.addTab();
    });
    const closeTab = result.current.closeTab;
    const updateCurrentTab = result.current.updateCurrentTab;

    act(() => {
      result.current.updateCurrentTab({ query: "SELECT 1" });
    });
    expect(result.current.closeTab).toBe(closeTab);
    expect(result.current.updateCurrentTab).toBe(updateCurrentTab);

    const secondTabId = result.current.tabs[1].id;
    act(() => {
      closeTab(secondTabId, { stopPropagation: () => {} } as React.MouseEvent);
    });
    expect(result.current.tabs.map((tab) => tab.id)).toEqual(["default"]);
    expect(result.current.activeTabId).toBe("default");
  });

  test("closeTab does nothing when only 1 tab remains", () => {
    const { result } = renderHook(() =>
      useTabManager({
        activeConnection: null,
        metadata: null,
        schema: [],
      }),
    );

    expect(result.current.tabs).toHaveLength(1);

    act(() => {
      result.current.closeTab("default", { stopPropagation: () => {} } as React.MouseEvent);
    });

    // Still one tab, nothing changed
    expect(result.current.tabs).toHaveLength(1);
    expect(result.current.tabs[0].id).toBe("default");
  });

  test("closeTab does not toast when it can't close the only remaining tab", () => {
    const { result } = renderHook(() =>
      useTabManager({
        activeConnection: null,
        metadata: null,
        schema: [],
      }),
    );

    act(() => {
      result.current.closeTab("default", { stopPropagation: () => {} } as React.MouseEvent);
    });

    expect(mockToastDefault).not.toHaveBeenCalled();
  });

  // SF-023: the shell cancels a closed tab's run, so it has to know whether the tab closed at all.
  test("closeTab answers whether it closed the tab", () => {
    const { result } = renderHook(() => useTabManager({ activeConnection: null, metadata: null, schema: [] }));
    let closed: boolean | undefined;
    act(() => {
      closed = result.current.closeTab("default", { stopPropagation: () => {} } as React.MouseEvent);
    });
    expect(closed).toBe(false);

    act(() => {
      result.current.addTab();
    });
    act(() => {
      closed = result.current.closeTab("missing", { stopPropagation: () => {} } as React.MouseEvent);
    });
    expect(closed).toBe(false);
    act(() => {
      closed = result.current.closeTab("default", { stopPropagation: () => {} } as React.MouseEvent);
    });
    expect(closed).toBe(true);
  });

  // SF-023: closing a running tab cancels its run, so Undo brings back its text, not a spinner nothing will clear.
  test("Undo reopens a tab closed while running as a tab that is not running", () => {
    const { result } = renderHook(() => useTabManager({ activeConnection: null, metadata: null, schema: [] }));
    act(() => {
      result.current.updateTabById("default", { query: "SELECT 1", isExecuting: true, isLoadingMore: true });
      result.current.addTab();
    });
    act(() => {
      result.current.closeTab("default", { stopPropagation: () => {} } as React.MouseEvent);
    });
    act(() => {
      lastToastCall().options.action.onClick();
    });
    const reopened = result.current.tabs.find((t) => t.id === "default");
    expect(reopened?.query).toBe("SELECT 1");
    expect(reopened?.isExecuting).toBe(false);
    expect(reopened?.isLoadingMore).toBe(false);
  });

  test("closeTab offers an Undo toast naming the closed tab", () => {
    const { result } = renderHook(() =>
      useTabManager({
        activeConnection: null,
        metadata: null,
        schema: [],
      }),
    );

    act(() => {
      result.current.addTab();
    });

    act(() => {
      result.current.closeTab("default", { stopPropagation: () => {} } as React.MouseEvent);
    });

    const { message, options } = lastToastCall();
    expect(message).toContain("Query 1");
    expect(options.action.label).toBe("Undo");
  });

  test("Undo restores the closed tab's query, name and original position", () => {
    const { result } = renderHook(() =>
      useTabManager({
        activeConnection: null,
        metadata: null,
        schema: [],
      }),
    );

    act(() => {
      result.current.updateTabById("default", { query: "SELECT 1;" });
      result.current.addTab();
    });
    const secondTabId = result.current.tabs[1].id;

    act(() => {
      result.current.closeTab("default", { stopPropagation: () => {} } as React.MouseEvent);
    });
    expect(result.current.tabs).toHaveLength(1);

    act(() => {
      lastToastCall().options.action.onClick();
    });

    expect(result.current.tabs).toHaveLength(2);
    expect(result.current.tabs[0].id).toBe("default");
    expect(result.current.tabs[0].query).toBe("SELECT 1;");
    expect(result.current.tabs[1].id).toBe(secondTabId);
    expect(result.current.activeTabId).toBe("default");
  });

  test("Undo re-activates the closed tab even if another tab is active by then", () => {
    const { result } = renderHook(() =>
      useTabManager({
        activeConnection: null,
        metadata: null,
        schema: [],
      }),
    );

    act(() => {
      result.current.addTab();
    });
    const secondTabId = result.current.tabs[1].id;

    act(() => {
      result.current.closeTab(secondTabId, { stopPropagation: () => {} } as React.MouseEvent);
    });
    // closeTab fell back to the only remaining tab.
    expect(result.current.activeTabId).toBe("default");

    act(() => {
      lastToastCall().options.action.onClick();
    });

    expect(result.current.activeTabId).toBe(secondTabId);
  });

  test("each Undo restores the tab its own toast names, whichever is clicked first", () => {
    const { result } = renderHook(() =>
      useTabManager({
        activeConnection: null,
        metadata: null,
        schema: [],
      }),
    );

    act(() => {
      result.current.updateTabById("default", { query: "SELECT 1;" });
      result.current.addTab();
      result.current.addTab();
    });
    const [first, second, third] = result.current.tabs.map((t) => t.id);

    act(() => {
      result.current.closeTab(first, { stopPropagation: () => {} } as React.MouseEvent);
    });
    const firstToast = lastToastCall();
    act(() => {
      result.current.closeTab(second, { stopPropagation: () => {} } as React.MouseEvent);
    });
    const secondToast = lastToastCall();
    expect(firstToast.message).toContain("Query 1");
    expect(secondToast.message).toContain("Query 2");

    // The OLDER toast, clicked while the newer one is still on screen, brings back Query 1.
    act(() => {
      firstToast.options.action.onClick();
    });
    expect(result.current.tabs.map((t) => t.id)).toEqual([first, third]);
    expect(result.current.tabs[0].query).toBe("SELECT 1;");
    expect(result.current.activeTabId).toBe(first);

    act(() => {
      secondToast.options.action.onClick();
    });
    expect(result.current.tabs.map((t) => t.id)).toEqual([first, second, third]);
    expect(result.current.activeTabId).toBe(second);
  });

  test("Undo clicked twice restores the tab once", () => {
    const { result } = renderHook(() =>
      useTabManager({
        activeConnection: null,
        metadata: null,
        schema: [],
      }),
    );

    act(() => {
      result.current.addTab();
    });
    act(() => {
      result.current.closeTab("default", { stopPropagation: () => {} } as React.MouseEvent);
    });
    const { options } = lastToastCall();

    act(() => {
      options.action.onClick();
    });
    act(() => {
      options.action.onClick();
    });

    expect(result.current.tabs.map((t) => t.id).filter((id) => id === "default")).toHaveLength(1);
    expect(result.current.tabs).toHaveLength(2);
  });

  test("Undo focuses a Source tab reopened since, rather than adding a second with its id", () => {
    const routine: DatabaseObject = { path: ["app", "order_total(integer)"], name: "order_total", kind: "function" };
    const { result } = renderHook(() =>
      useTabManager({ activeConnection: makeConnection(), metadata: defaultMetadata, schema: [] }),
    );

    act(() => {
      result.current.openSourceTab(routine);
    });
    const sourceId = result.current.activeTabId;
    act(() => {
      result.current.closeTab(sourceId, { stopPropagation: () => {} } as React.MouseEvent);
    });
    const { options } = lastToastCall();
    // A Source tab's id is derived from its address, so opening the object again mints the same id.
    act(() => {
      result.current.openSourceTab(routine);
    });
    act(() => {
      result.current.setActiveTabId("default");
    });

    act(() => {
      options.action.onClick();
    });

    expect(result.current.tabs.filter((t) => t.id === sourceId)).toHaveLength(1);
    expect(result.current.activeTabId).toBe(sourceId);
  });

  test("a connection switch dismisses outstanding Undo toasts, and a late click cannot cross", async () => {
    localStorage.setItem(
      "libredb_workspace_tabs_v1:conn-a",
      JSON.stringify({
        activeTabId: "a-1",
        tabs: [
          { id: "a-1", name: "A One", query: "SELECT alpha_only_secret;", type: "sql" },
          { id: "a-2", name: "A Two", query: "SELECT 2;", type: "sql" },
        ],
      }),
    );
    const connA = makeConnection({ id: "conn-a" });
    const connB = makeConnection({ id: "conn-b" });
    const { result, rerender } = renderHook(
      ({ conn }) => useTabManager({ activeConnection: conn, metadata: null, schema: [], persistWorkspace: true }),
      { initialProps: { conn: connA } },
    );
    await waitFor(() => {
      expect(result.current.tabs).toHaveLength(2);
    });

    mockToastDefault.mockImplementationOnce((() => "closed-a-1") as unknown as () => void);
    act(() => {
      result.current.closeTab("a-1", { stopPropagation: () => {} } as React.MouseEvent);
    });
    const { options } = lastToastCall();

    rerender({ conn: connB });
    await waitFor(() => {
      expect(result.current.tabs.map((t) => t.id)).toEqual(["default"]);
    });
    expect(mockToastDismiss).toHaveBeenCalledWith("closed-a-1");

    act(() => {
      options.action.onClick();
    });
    expect(result.current.tabs.map((t) => t.id)).toEqual(["default"]);

    await new Promise((r) => setTimeout(r, 700));
    const parsedB = JSON.parse(localStorage.getItem("libredb_workspace_tabs_v1:conn-b")!) as { tabs: unknown[] };
    expect(parsedB.tabs).toEqual([{ id: "default", name: "Query 1", query: "", type: "sql" }]);
  });

  test("two closes batched into one commit still leave the last tab open", () => {
    const { result } = renderHook(() =>
      useTabManager({
        activeConnection: null,
        metadata: null,
        schema: [],
      }),
    );

    act(() => {
      result.current.addTab();
    });
    const secondTabId = result.current.tabs[1].id;

    act(() => {
      result.current.closeTab("default", { stopPropagation: () => {} } as React.MouseEvent);
      result.current.closeTab(secondTabId, { stopPropagation: () => {} } as React.MouseEvent);
    });

    expect(result.current.tabs).toHaveLength(1);
    expect(result.current.currentTab).toBeDefined();
  });

  test("updateCurrentTab updates the active tab properties", () => {
    const { result } = renderHook(() =>
      useTabManager({
        activeConnection: null,
        metadata: null,
        schema: [],
      }),
    );

    act(() => {
      result.current.updateCurrentTab({ query: "SELECT 1;", name: "Renamed Tab" });
    });

    expect(result.current.currentTab.query).toBe("SELECT 1;");
    expect(result.current.currentTab.name).toBe("Renamed Tab");
  });

  test("updateTabById updates only the targeted tab query", () => {
    const { result } = renderHook(() =>
      useTabManager({
        activeConnection: null,
        metadata: null,
        schema: [],
      }),
    );

    act(() => {
      result.current.updateCurrentTab({ query: "SELECT 1;" });
      result.current.addTab();
    });

    const [firstTab, secondTab] = result.current.tabs;
    expect(firstTab.query).toBe("SELECT 1;");
    expect(secondTab.query).toBe("");

    act(() => {
      result.current.updateTabById(firstTab.id, { query: "SELECT 42;" });
    });

    expect(result.current.tabs[0].query).toBe("SELECT 42;");
    expect(result.current.tabs[1].query).toBe("");
  });

  test("handleTableClick creates new tab with query and calls executeQueryFn", () => {
    const connection = makeConnection();
    const executeFn = mock(() => {});

    const { result } = renderHook(() =>
      useTabManager({
        activeConnection: connection,
        metadata: defaultMetadata,
        schema: testSchema,
      }),
    );

    act(() => {
      result.current.handleTableClick(["users"], executeFn);
    });

    // New tab should be added
    expect(result.current.tabs).toHaveLength(2);
    const newTab = result.current.tabs[1];
    expect(newTab.name).toBe("users");
    // No row bound in the TEXT (#816): the preview cap rides the execution option below,
    // so nothing downstream has to guess whether a bound in the statement was ours.
    expect(newTab.query).toBe("SELECT * FROM users;");
    expect(newTab.type).toBe("sql");

    // Active tab should be the new one
    expect(result.current.activeTabId).toBe(newTab.id);

    // executeQueryFn should be called via setTimeout — we need to advance timers
    // The hook uses setTimeout(..., 100), so we wait for it
    return new Promise<void>((resolve) => {
      setTimeout(() => {
        expect(executeFn).toHaveBeenCalledWith("SELECT * FROM users;", newTab.id, false, {
          limit: PREVIEW_PAGE_SIZE,
        });
        expect(PREVIEW_PAGE_SIZE).toBe(50);
        resolve();
      }, 150);
    });
  });

  test("handleGenerateSelect creates new tab with SELECT query", () => {
    const connection = makeConnection();
    const { result } = renderHook(() =>
      useTabManager({
        activeConnection: connection,
        metadata: defaultMetadata,
        schema: testSchema,
      }),
    );

    act(() => {
      result.current.handleGenerateSelect(["users"]);
    });

    expect(result.current.tabs).toHaveLength(2);
    const newTab = result.current.tabs[1];
    expect(newTab.name).toBe("Query: users");
    expect(newTab.query).toContain("SELECT");
    expect(newTab.query).toContain("users");
    expect(newTab.query).toContain("LIMIT 100");
    expect(newTab.type).toBe("sql");
    expect(result.current.activeTabId).toBe(newTab.id);
  });

  test("setActiveTabId changes the active tab", () => {
    const { result } = renderHook(() =>
      useTabManager({
        activeConnection: null,
        metadata: null,
        schema: [],
      }),
    );

    // Add a second tab
    act(() => {
      result.current.addTab();
    });

    const secondTabId = result.current.tabs[1].id;
    expect(result.current.activeTabId).toBe(secondTabId);

    // Switch back to the default tab
    act(() => {
      result.current.setActiveTabId("default");
    });

    expect(result.current.activeTabId).toBe("default");
    expect(result.current.currentTab.id).toBe("default");
  });

  test("editingTabId and editingTabName work for tab rename", () => {
    const { result } = renderHook(() =>
      useTabManager({
        activeConnection: null,
        metadata: null,
        schema: [],
      }),
    );

    // Initially null / empty
    expect(result.current.editingTabId).toBeNull();
    expect(result.current.editingTabName).toBe("");

    // Set editing state
    act(() => {
      result.current.setEditingTabId("default");
      result.current.setEditingTabName("My Custom Query");
    });

    expect(result.current.editingTabId).toBe("default");
    expect(result.current.editingTabName).toBe("My Custom Query");

    // Clear editing state
    act(() => {
      result.current.setEditingTabId(null);
      result.current.setEditingTabName("");
    });

    expect(result.current.editingTabId).toBeNull();
    expect(result.current.editingTabName).toBe("");
  });

  test("addTab uses mongodb type when queryLanguage is json", () => {
    const connection = makeConnection({ type: "mongodb" });
    const mongoMetadata: ProviderMetadata = {
      capabilities: {
        ...defaultMetadata.capabilities,
        queryLanguage: "json" as const,
      },
      labels: defaultMetadata.labels,
    } as ProviderMetadata;

    const { result } = renderHook(() =>
      useTabManager({
        activeConnection: connection,
        metadata: mongoMetadata,
        schema: [],
      }),
    );

    act(() => {
      result.current.addTab();
    });

    const newTab = result.current.tabs[1];
    expect(newTab.type).toBe("mongodb");
  });

  // ─── Persistence: Load Effect ───

  test("save in server mode: tabs are not written once another tab hands the copy to a different account", async () => {
    holdWorkspaceOwner("ana@libredb.org");
    localStorage.setItem("libredb_workspace_owner", "ana@libredb.org");
    try {
      const { result } = renderHook(() =>
        useTabManager({ activeConnection: null, metadata: null, schema: [], persistWorkspace: true }),
      );
      await waitFor(() => {
        expect(result.current.tabs).toHaveLength(1);
      });
      act(() => {
        result.current.addTab();
      });
      await waitFor(
        () => {
          expect(localStorage.getItem("libredb_workspace_tabs_v1:default")).not.toBeNull();
        },
        { timeout: 2000 },
      );

      localStorage.removeItem("libredb_workspace_tabs_v1:default");
      localStorage.setItem("libredb_workspace_owner", "bob@libredb.org");
      act(() => {
        result.current.addTab();
      });
      await new Promise((r) => setTimeout(r, 700));

      expect(localStorage.getItem("libredb_workspace_tabs_v1:default")).toBeNull();
    } finally {
      holdWorkspaceOwner(null);
      localStorage.removeItem("libredb_workspace_owner");
    }
  });

  test("load — empty storage with persistWorkspace defaults to DEFAULT_TAB", async () => {
    // No data in localStorage for this key
    const { result } = renderHook(() =>
      useTabManager({
        activeConnection: null,
        metadata: null,
        schema: [],
        persistWorkspace: true,
      }),
    );

    await waitFor(() => {
      expect(result.current.tabs).toHaveLength(1);
      expect(result.current.tabs[0].id).toBe("default");
      expect(result.current.activeTabId).toBe("default");
    });
  });

  test("load — corrupted JSON falls back to DEFAULT_TAB", async () => {
    localStorage.setItem("libredb_workspace_tabs_v1:default", "<<<INVALID JSON>>>");

    const { result } = renderHook(() =>
      useTabManager({
        activeConnection: null,
        metadata: null,
        schema: [],
        persistWorkspace: true,
      }),
    );

    await waitFor(() => {
      expect(result.current.tabs).toHaveLength(1);
      expect(result.current.tabs[0].id).toBe("default");
      expect(result.current.activeTabId).toBe("default");
    });
  });

  test("load — empty tabs array falls back to DEFAULT_TAB", async () => {
    localStorage.setItem("libredb_workspace_tabs_v1:default", JSON.stringify({ activeTabId: "x", tabs: [] }));

    const { result } = renderHook(() =>
      useTabManager({
        activeConnection: null,
        metadata: null,
        schema: [],
        persistWorkspace: true,
      }),
    );

    await waitFor(() => {
      expect(result.current.tabs).toHaveLength(1);
      expect(result.current.tabs[0].id).toBe("default");
    });
  });

  test("load — stored activeTabId not in tabs falls back to first tab", async () => {
    localStorage.setItem(
      "libredb_workspace_tabs_v1:default",
      JSON.stringify({
        activeTabId: "non-existent-id",
        tabs: [
          { id: "tab-a", name: "A", query: "SELECT 1;", type: "sql" },
          { id: "tab-b", name: "B", query: "SELECT 2;", type: "sql" },
        ],
      }),
    );

    const { result } = renderHook(() =>
      useTabManager({
        activeConnection: null,
        metadata: null,
        schema: [],
        persistWorkspace: true,
      }),
    );

    await waitFor(() => {
      expect(result.current.tabs).toHaveLength(2);
      expect(result.current.activeTabId).toBe("tab-a");
    });
  });

  test("restores tabs and active tab from workspace storage", async () => {
    localStorage.setItem(
      "libredb_workspace_tabs_v1:default",
      JSON.stringify({
        activeTabId: "tab-2",
        tabs: [
          { id: "tab-1", name: "Query 1", query: "SELECT 1;", type: "sql" },
          { id: "tab-2", name: "Query 2", query: "SELECT 2;", type: "sql" },
        ],
      }),
    );

    const { result } = renderHook(() =>
      useTabManager({
        activeConnection: null,
        metadata: null,
        schema: [],
        persistWorkspace: true,
      }),
    );

    await waitFor(() => {
      expect(result.current.tabs).toHaveLength(2);
      expect(result.current.activeTabId).toBe("tab-2");
      expect(result.current.currentTab.query).toBe("SELECT 2;");
    });
  });

  test("persists query updates into workspace storage after debounce", async () => {
    const { result } = renderHook(() =>
      useTabManager({
        activeConnection: makeConnection({ id: "persist-conn" }),
        metadata: null,
        schema: [],
        persistWorkspace: true,
      }),
    );

    act(() => {
      result.current.updateCurrentTab({ query: "SELECT now();" });
    });

    // Save is debounced by 500ms — wait for it to flush
    await waitFor(
      () => {
        const raw = localStorage.getItem("libredb_workspace_tabs_v1:persist-conn");
        expect(raw).toBeTruthy();

        const parsed = JSON.parse(raw || "{}") as {
          activeTabId: string;
          tabs: Array<{ query: string }>;
        };

        expect(parsed.activeTabId).toBe(result.current.activeTabId);
        expect(parsed.tabs[0].query).toBe("SELECT now();");
      },
      { timeout: 2000 },
    );
  });

  test("debounce — rapid updates only persist final state", async () => {
    const { result } = renderHook(() =>
      useTabManager({
        activeConnection: makeConnection({ id: "debounce-conn" }),
        metadata: null,
        schema: [],
        persistWorkspace: true,
      }),
    );

    // Rapid-fire 3 updates within debounce window
    act(() => {
      result.current.updateCurrentTab({ query: "first" });
    });
    act(() => {
      result.current.updateCurrentTab({ query: "second" });
    });
    act(() => {
      result.current.updateCurrentTab({ query: "third" });
    });

    await waitFor(
      () => {
        const raw = localStorage.getItem("libredb_workspace_tabs_v1:debounce-conn");
        expect(raw).toBeTruthy();
        const parsed = JSON.parse(raw!) as { tabs: Array<{ query: string }> };
        expect(parsed.tabs[0].query).toBe("third");
      },
      { timeout: 2000 },
    );
  });

  test("connection switch race — old tabs not saved to new connection key", async () => {
    // Seed connection A with tabs
    localStorage.setItem(
      "libredb_workspace_tabs_v1:conn-a",
      JSON.stringify({
        activeTabId: "a-tab",
        tabs: [{ id: "a-tab", name: "A Tab", query: "SELECT a;", type: "sql" }],
      }),
    );

    const connA = makeConnection({ id: "conn-a" });
    const connB = makeConnection({ id: "conn-b" });

    // Start with connection A
    const { result, rerender } = renderHook(
      ({ conn }) =>
        useTabManager({
          activeConnection: conn,
          metadata: null,
          schema: [],
          persistWorkspace: true,
        }),
      { initialProps: { conn: connA } },
    );

    // Wait for load to finish
    await waitFor(() => {
      expect(result.current.tabs).toHaveLength(1);
      expect(result.current.tabs[0].query).toBe("SELECT a;");
    });

    // Switch to connection B (which has no saved workspace)
    rerender({ conn: connB });

    // Wait for load to set defaults for B
    await waitFor(() => {
      expect(result.current.tabs[0].id).toBe("default");
    });

    // Wait for any potential debounced saves to flush
    await new Promise((r) => setTimeout(r, 700));

    // Connection B's storage should only have the default tab, not A's tabs
    const rawB = localStorage.getItem("libredb_workspace_tabs_v1:conn-b");
    expect(rawB).toBeTruthy();
    const parsedB = JSON.parse(rawB!) as { tabs: Array<{ query: string }> };
    expect(parsedB.tabs[0].query).toBe("");

    // Connection A's storage should still be intact
    const rawA = localStorage.getItem("libredb_workspace_tabs_v1:conn-a");
    expect(rawA).toBeTruthy();
    const parsedA = JSON.parse(rawA!) as { tabs: Array<{ query: string }> };
    expect(parsedA.tabs[0].query).toBe("SELECT a;");
  });

  // ─── Functionality: Fallback & Edge Cases ───

  test("currentTab falls back to tabs[0] when activeTabId is stale", () => {
    const { result } = renderHook(() =>
      useTabManager({
        activeConnection: null,
        metadata: null,
        schema: [],
      }),
    );

    // Force a stale activeTabId via setActiveTabId
    act(() => {
      result.current.setActiveTabId("non-existent-id");
    });

    // currentTab should fall back to tabs[0]
    expect(result.current.currentTab).toBeDefined();
    expect(result.current.currentTab.id).toBe("default");
  });

  test("handleTableClick without metadata uses fallback query", () => {
    const executeFn = mock(() => {});
    const { result } = renderHook(() =>
      useTabManager({
        activeConnection: makeConnection(),
        metadata: null,
        schema: testSchema,
      }),
    );

    act(() => {
      result.current.handleTableClick(["users"], executeFn);
    });

    const newTab = result.current.tabs[1];
    // The fallback statement loses its bound with the generated ones (#816).
    expect(newTab.query).toBe("SELECT * FROM users;");
    expect(newTab.type).toBe("sql");
    expect(newTab.name).toBe("users");
  });

  test("handleTableClick with MongoDB metadata creates mongodb tab", () => {
    const executeFn = mock(() => {});
    const mongoMetadata: ProviderMetadata = {
      capabilities: {
        ...defaultMetadata.capabilities,
        queryLanguage: "json" as const,
      },
      labels: defaultMetadata.labels,
    } as ProviderMetadata;

    const { result } = renderHook(() =>
      useTabManager({
        activeConnection: makeConnection({ type: "mongodb" }),
        metadata: mongoMetadata,
        schema: [],
      }),
    );

    act(() => {
      result.current.handleTableClick(["users"], executeFn);
    });

    const newTab = result.current.tabs[1];
    expect(newTab.type).toBe("mongodb");
    expect(newTab.query).toContain('"collection": "users"');
    expect(newTab.query).toContain('"operation": "find"');
  });

  test("handleGenerateSelect without metadata uses fallback SELECT", () => {
    const { result } = renderHook(() =>
      useTabManager({
        activeConnection: makeConnection(),
        metadata: null,
        schema: testSchema,
      }),
    );

    act(() => {
      result.current.handleGenerateSelect(["users"]);
    });

    const newTab = result.current.tabs[1];
    expect(newTab.query).toContain("SELECT");
    expect(newTab.query).toContain("id");
    expect(newTab.query).toContain("name");
    expect(newTab.query).toContain("LIMIT 100;");
    expect(newTab.type).toBe("sql");
  });

  test("handleGenerateSelect for unknown table uses * for columns", () => {
    const { result } = renderHook(() =>
      useTabManager({
        activeConnection: makeConnection(),
        metadata: null,
        schema: [], // empty schema — table not found
      }),
    );

    act(() => {
      result.current.handleGenerateSelect(["unknown_table"]);
    });

    const newTab = result.current.tabs[1];
    expect(newTab.query).toContain("  *");
    expect(newTab.query).toContain("FROM unknown_table");
  });

  test("handleGenerateSelect with MongoDB metadata creates mongodb tab", () => {
    const mongoMetadata: ProviderMetadata = {
      capabilities: {
        ...defaultMetadata.capabilities,
        queryLanguage: "json" as const,
      },
      labels: defaultMetadata.labels,
    } as ProviderMetadata;

    const { result } = renderHook(() =>
      useTabManager({
        activeConnection: makeConnection({ type: "mongodb" }),
        metadata: mongoMetadata,
        schema: testSchema,
      }),
    );

    act(() => {
      result.current.handleGenerateSelect(["users"]);
    });

    const newTab = result.current.tabs[1];
    expect(newTab.type).toBe("mongodb");
    expect(newTab.query).toContain('"collection": "users"');
    expect(newTab.query).toContain('"operation": "find"');
  });
});

// ============================================================================
// InfluxDB: a measurement opens an influxql tab, an InfluxDB 3 table an sql tab, both time-windowed (InfluxDB spec 6.6)
// ============================================================================

describe("useTabManager on the two InfluxDB types (InfluxDB spec 6.6, 6.7)", () => {
  // The real providers' declarations; nothing is connected, and neither constructor opens anything.
  const influxqlProvider = new InfluxDBProvider(makeConnection({ type: "influxdb", port: 8086, database: "home" }));
  const influxqlMetadata: ProviderMetadata = {
    capabilities: influxqlProvider.getCapabilities(),
    labels: influxqlProvider.getLabels(),
  };
  const sqlProvider = new InfluxDB3Provider(makeConnection({ type: "influxdb3", port: 8181, database: "home" }));
  const sqlMetadata: ProviderMetadata = {
    capabilities: sqlProvider.getCapabilities(),
    labels: sqlProvider.getLabels(),
  };

  // A hostile measurement name, as the tree lists it under its database.
  const hostile = 'we"ird name;x';
  const measurementSchema: DetailedObject[] = [
    {
      name: hostile,
      kind: "measurement",
      path: ["home", hostile],
      columns: [
        { name: "room", type: "tag", nullable: true, isPrimary: false },
        { name: "temp", type: "float", nullable: true, isPrimary: false },
      ],
      indexes: [],
    },
  ];
  const tableSchema: DetailedObject[] = [
    {
      name: "cpu",
      kind: "table",
      path: ["cpu"],
      columns: [
        { name: "time", type: "timestamp", nullable: false, isPrimary: false },
        { name: "usage", type: "float", nullable: true, isPrimary: false },
      ],
      indexes: [],
    },
  ];

  beforeEach(() => {
    localStorage.clear();
  });

  test("a new tab on an InfluxDB (InfluxQL) connection is an influxql tab, and on InfluxDB 3 an sql tab", () => {
    const influxql = renderHook(() =>
      useTabManager({
        activeConnection: makeConnection({ type: "influxdb" }),
        metadata: influxqlMetadata,
        schema: measurementSchema,
      }),
    );
    act(() => influxql.result.current.addTab());
    expect(influxql.result.current.tabs[1].type).toBe("influxql");

    localStorage.clear();
    const sql = renderHook(() =>
      useTabManager({
        activeConnection: makeConnection({ type: "influxdb3" }),
        metadata: sqlMetadata,
        schema: tableSchema,
      }),
    );
    act(() => sql.result.current.addTab());
    expect(sql.result.current.tabs[1].type).toBe("sql");
  });

  test("a tree click on a hostile measurement opens an influxql tab whose text the read policy allows", () => {
    const executeFn = mock(() => {});
    const { result } = renderHook(() =>
      useTabManager({
        activeConnection: makeConnection({ type: "influxdb" }),
        metadata: influxqlMetadata,
        schema: measurementSchema,
      }),
    );

    act(() => {
      result.current.handleTableClick(["home", hostile], executeFn);
    });

    const newTab = result.current.tabs[1];
    expect(newTab.name).toBe(hostile);
    expect(newTab.type).toBe("influxql");
    expect(newTab.query).toContain(
      'SELECT * FROM "home".."we\\"ird name;x" WHERE time > now() - 1h ORDER BY time DESC',
    );
    expect(evaluateInfluxql(newTab.query)).toMatchObject({ allowed: true });

    return new Promise<void>((resolve) => {
      setTimeout(() => {
        expect(executeFn).toHaveBeenCalledWith(newTab.query, newTab.id, false, { limit: PREVIEW_PAGE_SIZE });
        resolve();
      }, 150);
    });
  });

  test("Generate Query on a measurement opens an influxql tab with its example lines as comments", () => {
    const { result } = renderHook(() =>
      useTabManager({
        activeConnection: makeConnection({ type: "influxdb" }),
        metadata: influxqlMetadata,
        schema: measurementSchema,
      }),
    );

    act(() => {
      result.current.handleGenerateSelect(["home", hostile]);
    });

    const newTab = result.current.tabs[1];
    expect(newTab.type).toBe("influxql");
    expect(newTab.query).toContain('mean("temp")');
    expect(newTab.query).not.toContain("LIMIT 100");
    expect(evaluateInfluxql(newTab.query)).toMatchObject({ allowed: true });
  });

  test("a tree click on an InfluxDB 3 table opens an sql tab on the newest hour, newest first, unqualified", () => {
    const executeFn = mock(() => {});
    const { result } = renderHook(() =>
      useTabManager({
        activeConnection: makeConnection({ type: "influxdb3" }),
        metadata: sqlMetadata,
        schema: tableSchema,
      }),
    );

    act(() => {
      result.current.handleTableClick(["cpu"], executeFn);
    });

    const newTab = result.current.tabs[1];
    expect(newTab.type).toBe("sql");
    expect(newTab.query).toContain(
      'SELECT * FROM "cpu" WHERE "time" >= now() - INTERVAL \'1 hour\' ORDER BY "time" DESC',
    );
    expect(newTab.query).not.toContain("home");

    return new Promise<void>((resolve) => {
      setTimeout(() => {
        expect(executeFn).toHaveBeenCalledWith(newTab.query, newTab.id, false, { limit: PREVIEW_PAGE_SIZE });
        resolve();
      }, 150);
    });
  });
});

// ============================================================================
// The click path is addressed by PATH (#789, Task 30)
// ============================================================================

describe("useTabManager on a Neo4j connection refuses a name the Cypher quoting refuses (#1295)", () => {
  // The real provider's declaration; its constructor opens no connection.
  const neo4jProvider = new Neo4jProvider(makeConnection({ type: "neo4j", port: 7687, database: "neo4j" }));
  const neo4jMetadata: ProviderMetadata = {
    capabilities: neo4jProvider.getCapabilities(),
    labels: neo4jProvider.getLabels(),
  };
  // A label whose name is the literal text Caf\u00e9, the backslash and the u as written.
  const escapedLabel = ["neo4j", graphObjectSegment("label", String.raw`Caf\u00e9`)];
  const plainLabel = ["neo4j", graphObjectSegment("label", "Person")];
  const firstToastErrorText = () => String((mockToastError.mock.calls[0] as unknown[])[0]);

  const hook = () =>
    renderHook(() =>
      useTabManager({
        activeConnection: makeConnection({ type: "neo4j", port: 7687, database: "neo4j" }),
        metadata: neo4jMetadata,
        schema: [],
      }),
    );

  beforeEach(() => {
    localStorage.clear();
    mockToastDefault.mockClear();
    mockToastError.mockClear();
  });

  test("a click on the label opens no tab, runs nothing, and one toast carries the name refusal", async () => {
    const executeFn = mock(() => {});
    const { result } = hook();

    act(() => {
      result.current.handleTableClick(escapedLabel, executeFn);
    });

    expect(result.current.tabs).toHaveLength(1);
    expect(mockToastError).toHaveBeenCalledTimes(1);
    expect(firstToastErrorText()).toContain("cannot be written as a Cypher identifier");
    expect(mockToastDefault).not.toHaveBeenCalled();
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(executeFn).not.toHaveBeenCalled();
  });

  test("Generate on the label opens no tab, and one toast carries the name refusal", () => {
    const { result } = hook();

    act(() => {
      result.current.handleGenerateSelect(escapedLabel);
    });

    expect(result.current.tabs).toHaveLength(1);
    expect(mockToastError).toHaveBeenCalledTimes(1);
    expect(firstToastErrorText()).toContain("cannot be written as a Cypher identifier");
  });

  test("a label the quoting accepts still opens its tab, with no toast", () => {
    const { result } = hook();

    act(() => {
      result.current.handleTableClick(
        plainLabel,
        mock(() => {}),
      );
      result.current.handleGenerateSelect(plainLabel);
    });

    expect(result.current.tabs.map((tab) => tab.query)).toEqual([
      "",
      "MATCH (n:`Person`) RETURN n LIMIT 100",
      "MATCH (n:`Person`) RETURN n LIMIT 100",
    ]);
    expect(mockToastError).not.toHaveBeenCalled();
  });
});

describe("useTabManager addresses an object by its path", () => {
  /**
   * Two objects called `customers`, one in each schema, with DIFFERENT columns. A lookup
   * by name cannot tell them apart and takes the first; a lookup by path takes the one
   * that was clicked. The columns are what makes the two answers visibly different.
   */
  const twoSchemas: DetailedObject[] = [
    {
      name: "customers",
      kind: "table",
      path: ["dbo", "customers"],
      columns: [{ name: "dbo_only", type: "int", nullable: false, isPrimary: true }],
      indexes: [],
    },
    {
      name: "customers",
      kind: "table",
      path: ["app", "customers"],
      columns: [{ name: "app_only", type: "int", nullable: false, isPrimary: true }],
      indexes: [],
    },
  ];

  test("a table outside the default container generates a QUALIFIED statement", () => {
    const executeFn = mock(() => {});
    const { result } = renderHook(() =>
      useTabManager({
        activeConnection: makeConnection({ type: "mssql", port: 1433 }),
        metadata: { ...defaultMetadata, capabilities: { ...defaultMetadata.capabilities, defaultPort: 1433 } },
        schema: twoSchemas,
      }),
    );

    act(() => {
      result.current.handleTableClick(["libredb_objects", "app", "customers"], executeFn);
    });

    const newTab = result.current.tabs[1];
    expect(newTab.query).toBe("SELECT * FROM libredb_objects.app.customers;");
    // The tab is still LABELLED with the object's own segment.
    expect(newTab.name).toBe("customers");
  });

  test("the columns are joined on the PATH, so two same-named tables do not collide", () => {
    const { result } = renderHook(() =>
      useTabManager({
        activeConnection: makeConnection(),
        metadata: defaultMetadata,
        schema: twoSchemas,
      }),
    );

    act(() => {
      result.current.handleGenerateSelect(["app", "customers"]);
    });

    const newTab = result.current.tabs[1];
    expect(newTab.query).toContain("app_only");
    expect(newTab.query).not.toContain("dbo_only");
    expect(newTab.query).toContain("FROM app.customers");
  });

  /**
   * The tree click's columns, on a planted SQL package engine stating no forms of its own, whose capabilities declare a
   * preview projection: the one SQL tree click that reads its columns, so its statement names each column it was
   * handed. No engine is named: the rules below are the hook's, over any generator that reads columns.
   */
  describe("the tree click hands its generator the columns", () => {
    const { catalog, shared } = plantedSqlEngines();
    const projected: ProviderMetadata = {
      capabilities: {
        ...shared.capabilities,
        previewProjection: {
          rules: [],
          omittedNote: "Not projected.",
          unprojectedNote: "The columns are not loaded.",
        },
      },
      labels: defaultMetadata.labels,
    };
    const openOn = (schema: DetailedObject[]) =>
      renderHook(
        () =>
          useTabManager({
            activeConnection: makeConnection({ type: shared.engine.id as DatabaseConnection["type"] }),
            metadata: projected,
            schema,
          }),
        { catalog },
      );

    test("from the columns the caller supplies, for an object the schema does not hold", () => {
      const { result } = openOn(twoSchemas);

      act(() => {
        result.current.handleTableClick(["app", "orders"], () => {}, [
          { name: "handed_in", type: "int", nullable: false, isPrimary: false },
        ]);
      });

      expect(result.current.tabs[1].query).toBe("SELECT handed_in FROM app.orders;");
    });

    test("from the columns of the object at the clicked path, never a same-named one", () => {
      const { result } = openOn(twoSchemas);

      act(() => {
        result.current.handleTableClick(["app", "customers"], () => {});
      });

      expect(result.current.tabs[1].query).toBe("SELECT app_only FROM app.customers;");
    });

    /**
     * The key browser's mark counts only where it changes the statement. No generator here reads it, so the marked
     * activation shares the tree click's tab, records no mark, and a third activation focuses that tab again.
     */
    test("and shares one tab with a marked activation the mark does not change", () => {
      const { result } = openOn(twoSchemas);

      act(() => {
        result.current.handleTableClick(["app", "customers"], () => {});
      });
      act(() => {
        result.current.handleTableClick(["app", "customers"], () => {}, undefined, undefined, true);
      });
      act(() => {
        result.current.handleTableClick(["app", "customers"], () => {});
      });

      expect(result.current.tabs.map((tab) => tab.query)).toEqual([
        expect.any(String),
        "SELECT app_only FROM app.customers;",
      ]);
      expect(result.current.tabs[1].origin?.namesKey).toBeUndefined();
      expect(result.current.activeTabId).toBe(result.current.tabs[1].id);
    });
  });

  test("without capabilities the fallback statement is qualified too", () => {
    const executeFn = mock(() => {});
    const { result } = renderHook(() =>
      useTabManager({ activeConnection: makeConnection(), metadata: null, schema: twoSchemas }),
    );

    act(() => {
      result.current.handleTableClick(["app", "customers"], executeFn);
    });

    expect(result.current.tabs[1].query).toBe("SELECT * FROM app.customers;");
  });
});

/**
 * The Source tab (#789 Phase 2).
 *
 * A Source tab carries an ADDRESS and never the text. The reason is arithmetic rather than
 * taste: `PersistedTabState` is one `JSON.stringify` of the whole workspace written by a
 * `setItem` with no `try`/`catch` inside a 500 ms timer, against an origin quota of about
 * 5 MiB that ten other collections already share. A definition the user did not type, put
 * into a persisted text field, is a `QuotaExceededError` waiting for a large enough object,
 * and the observable symptom is not a broken Source tab: it is that tab persistence silently
 * stops for EVERYTHING. So a restored Source tab re-reads, and the assertions below pin the
 * address travelling and the document not.
 */
describe("useTabManager opens a Source tab", () => {
  const orderTotal: DatabaseObject = {
    path: ["app", "order_total(integer)"],
    name: "order_total",
    kind: "function",
  };

  test("opens a tab carrying the ADDRESS and nothing else, and activates it", () => {
    const { result } = renderHook(() =>
      useTabManager({ activeConnection: makeConnection(), metadata: defaultMetadata, schema: [] }),
    );

    act(() => {
      result.current.openSourceTab(orderTotal);
    });

    expect(result.current.tabs).toHaveLength(2);
    const tab = result.current.tabs[1];
    expect(result.current.activeTabId).toBe(tab.id);
    expect(tab.source).toEqual({ path: ["app", "order_total(integer)"], kind: "function" });
    // The whole address and the whole label: the tab is named after the QUALIFIED path,
    // because two containers may hold a routine of the same name and the tab strip is the
    // only place a reader can tell two open Source tabs apart.
    expect(tab.name).toBe("Source: app.order_total(integer)");
    // No document, no failure, no read token: the viewer is what reads, and it reads because
    // the tab carries neither a document nor a failure.
    expect(tab.source?.document).toBeUndefined();
    expect(tab.source?.failure).toBeUndefined();
    expect(tab.source?.readAtToken).toBeUndefined();
    expect(tab.query).toBe("");
    expect(tab.result).toBeNull();
  });

  test("a second View Source on the same object FOCUSES the open tab instead of minting one", () => {
    const { result } = renderHook(() =>
      useTabManager({ activeConnection: makeConnection(), metadata: defaultMetadata, schema: [] }),
    );

    act(() => {
      result.current.openSourceTab(orderTotal);
    });
    const first = result.current.tabs[1].id;
    act(() => {
      result.current.setActiveTabId("default");
    });
    act(() => {
      result.current.openSourceTab({ ...orderTotal, name: "a different label entirely" });
    });

    expect(result.current.tabs).toHaveLength(2);
    expect(result.current.activeTabId).toBe(first);
  });

  const definitionDocument: ObjectSourceDocument = {
    path: orderTotal.path,
    kind: "function",
    parts: [
      {
        id: "definition",
        label: "Function",
        text: "CREATE FUNCTION order_total(integer) RETURNS numeric AS $$ SELECT 1 $$;",
        language: "sql",
        form: "complete",
        origin: "regenerated",
      },
    ],
  };

  test("a second View Source clears the document so the viewer re-reads it (#1407)", () => {
    // A change from another client between the two activations trips nothing the tab already
    // tracks: the stale banner fires only on a DDL this SESSION ran, and before this fix the
    // only way back was to close the tab and reopen it.
    const { result } = renderHook(() =>
      useTabManager({ activeConnection: makeConnection(), metadata: defaultMetadata, schema: [] }),
    );

    act(() => {
      result.current.openSourceTab(orderTotal);
    });
    const tabId = result.current.tabs[1].id;
    act(() => {
      result.current.updateTabById(tabId, {
        source: { path: orderTotal.path, kind: "function", document: definitionDocument, readAtToken: 2 },
      });
    });
    act(() => {
      result.current.setActiveTabId("default");
    });

    act(() => {
      result.current.openSourceTab(orderTotal);
    });

    expect(result.current.tabs).toHaveLength(2);
    expect(result.current.activeTabId).toBe(tabId);
    expect(result.current.tabs[1].source?.document).toBeUndefined();
    expect(result.current.tabs[1].source?.readAtToken).toBeUndefined();
  });

  test("a second View Source on a tab whose read FAILED clears the failure, so the viewer reads again (#1407)", () => {
    const { result } = renderHook(() =>
      useTabManager({ activeConnection: makeConnection(), metadata: defaultMetadata, schema: [] }),
    );

    act(() => {
      result.current.openSourceTab(orderTotal);
    });
    const tabId = result.current.tabs[1].id;
    act(() => {
      result.current.updateTabById(tabId, {
        source: { path: orderTotal.path, kind: "function", failure: "connection reset" },
      });
    });
    act(() => {
      result.current.setActiveTabId("default");
    });

    act(() => {
      result.current.openSourceTab(orderTotal);
    });

    expect(result.current.activeTabId).toBe(tabId);
    expect(result.current.tabs[1].source?.failure).toBeUndefined();
    expect(result.current.tabs[1].source?.document).toBeUndefined();
  });

  test("a second View Source on a DIRTY tab marks it stale instead of clearing it, so an unsaved edit is never replaced (#1407)", () => {
    const { result } = renderHook(() =>
      useTabManager({ activeConnection: makeConnection(), metadata: defaultMetadata, schema: [] }),
    );

    act(() => {
      result.current.openSourceTab(orderTotal);
    });
    const tabId = result.current.tabs[1].id;
    act(() => {
      result.current.updateTabById(tabId, {
        source: {
          path: orderTotal.path,
          kind: "function",
          document: definitionDocument,
          readAtToken: 2,
          dirty: true,
        },
      });
    });
    act(() => {
      result.current.setActiveTabId("default");
    });

    act(() => {
      result.current.openSourceTab(orderTotal);
    });

    expect(result.current.activeTabId).toBe(tabId);
    expect(result.current.tabs[1].source?.document).toEqual(definitionDocument);
    expect(result.current.tabs[1].source?.dirty).toBe(true);
    // `-1`: `objectRefreshToken` only ever counts up from 0, so this can never equal it and the
    // viewer's stale banner shows - the way back for a reader who does not want to lose a draft
    // by letting the refresh button (disabled while dirty) or a re-read clear it outright.
    expect(result.current.tabs[1].source?.readAtToken).toBe(-1);
  });

  test("the match is on the path and the KIND, so one name in two roles opens two tabs", () => {
    // Measured on MySQL, MariaDB and DuckDB: one name addresses more than one object of
    // different kinds in one container. Matching on the path alone would show a reader the
    // procedure's definition when they asked for the table's.
    const { result } = renderHook(() =>
      useTabManager({ activeConnection: makeConnection(), metadata: defaultMetadata, schema: [] }),
    );

    act(() => {
      result.current.openSourceTab({ path: ["app", "audit"], name: "audit", kind: "table" });
    });
    act(() => {
      result.current.openSourceTab({ path: ["app", "audit"], name: "audit", kind: "procedure" });
    });

    expect(result.current.tabs).toHaveLength(3);
    expect(result.current.tabs.map((tab) => tab.source?.kind)).toEqual([undefined, "table", "procedure"]);
  });

  test("the match is on pathKey and never on a joined string, so two depths cannot collide", () => {
    // Standing ruling 5g. `["a.b"]` and `["a", "b"]` are different objects on every engine
    // that admits a dot in an identifier, and a key built by joining on "." says they are one.
    const { result } = renderHook(() =>
      useTabManager({ activeConnection: makeConnection(), metadata: defaultMetadata, schema: [] }),
    );

    act(() => {
      result.current.openSourceTab({ path: ["a.b"], name: "a.b", kind: "view" });
    });
    act(() => {
      result.current.openSourceTab({ path: ["a", "b"], name: "b", kind: "view" });
    });

    expect(result.current.tabs).toHaveLength(3);
    expect(result.current.tabs[2].source?.path).toEqual(["a", "b"]);
  });

  test("a tab that is NOT a Source tab is never matched, whatever it is called", () => {
    const { result } = renderHook(() =>
      useTabManager({ activeConnection: makeConnection(), metadata: defaultMetadata, schema: [] }),
    );

    act(() => {
      result.current.updateCurrentTab({ name: "Source: app.order_total(integer)" });
    });
    act(() => {
      result.current.openSourceTab(orderTotal);
    });

    expect(result.current.tabs).toHaveLength(2);
    expect(result.current.tabs[1].source).toBeDefined();
  });

  test("persists the ADDRESS and never the document", async () => {
    const { result } = renderHook(() =>
      useTabManager({
        activeConnection: makeConnection({ id: "source-persist" }),
        metadata: defaultMetadata,
        schema: [],
        persistWorkspace: true,
      }),
    );

    act(() => {
      result.current.openSourceTab(orderTotal);
    });
    const tabId = result.current.tabs[1].id;
    // A document the size of a real definition, put on the tab the way the viewer puts it.
    act(() => {
      result.current.updateTabById(tabId, {
        source: {
          path: orderTotal.path,
          kind: "function",
          activePartId: "definition",
          readAtToken: 3,
          document: {
            path: orderTotal.path,
            kind: "function",
            parts: [
              {
                id: "definition",
                label: "Function",
                text: "CREATE FUNCTION order_total(integer) RETURNS numeric AS $$ SELECT 1 $$;",
                language: "sql",
                form: "complete",
                origin: "regenerated",
              },
            ],
          },
        },
      });
    });

    await waitFor(
      () => {
        const raw = localStorage.getItem("libredb_workspace_tabs_v1:source-persist");
        expect(raw).toBeTruthy();
        const parsed = JSON.parse(raw ?? "{}") as { tabs: Array<Record<string, unknown>> };
        const persisted = parsed.tabs[1];
        expect(persisted.source).toEqual({ path: ["app", "order_total(integer)"], kind: "function" });
        // The whole record, so a field added to `SourceTabState` later cannot ride along
        // into storage unnoticed: the text is what the quota cannot take.
        expect(raw).not.toContain("CREATE FUNCTION");
        expect(raw).not.toContain("activePartId");
        expect(raw).not.toContain("readAtToken");
      },
      { timeout: 2000 },
    );
  });

  test("a restored Source tab carries the address and NO document, so it re-reads", async () => {
    localStorage.setItem(
      "libredb_workspace_tabs_v1:source-restore",
      JSON.stringify({
        activeTabId: "tab-src",
        tabs: [
          { id: "tab-1", name: "Query 1", query: "SELECT 1;", type: "sql" },
          {
            id: "tab-src",
            name: "Source: app.order_total(integer)",
            query: "",
            type: "sql",
            source: { path: ["app", "order_total(integer)"], kind: "function" },
          },
        ],
      }),
    );

    const { result } = renderHook(() =>
      useTabManager({
        activeConnection: makeConnection({ id: "source-restore" }),
        metadata: defaultMetadata,
        schema: [],
        persistWorkspace: true,
      }),
    );

    await waitFor(() => {
      expect(result.current.tabs).toHaveLength(2);
      expect(result.current.currentTab.id).toBe("tab-src");
    });
    expect(result.current.currentTab.source).toEqual({ path: ["app", "order_total(integer)"], kind: "function" });
    expect(result.current.currentTab.source?.document).toBeUndefined();
    // The control: an ordinary tab beside it restores exactly as it always did, with no
    // `source` key invented for it.
    expect(result.current.tabs[0].source).toBeUndefined();
    expect(result.current.tabs[0].query).toBe("SELECT 1;");
  });

  test("two opens of the SAME object inside one batch mint one tab, not two", () => {
    // Round 1 finding 3. The dedup used to read the `tabs` of the render that installed the
    // callback and append with `setTabs(prev => ...)`, so two calls inside ONE React batch
    // both saw the pre-batch list, both missed, and both appended: the tab strip then held
    // two tabs with identical names, the first orphaned and read by nothing. Two separate
    // DOM events flush between them, which is why no gesture in the shell could reach it and
    // why the dedup test above, which switches tabs in between, cannot see it either. Task
    // 20's embedded adapter calls this same function from a host callback, where a batch of
    // two is not exotic.
    const { result } = renderHook(() =>
      useTabManager({ activeConnection: makeConnection(), metadata: defaultMetadata, schema: [] }),
    );

    act(() => {
      result.current.openSourceTab(orderTotal);
      result.current.openSourceTab(orderTotal);
    });

    expect(result.current.tabs.map((tab) => tab.name)).toEqual(["Query 1", "Source: app.order_total(integer)"]);
    expect(result.current.activeTabId).toBe(result.current.tabs[1].id);
  });

  test("two opens of two DIFFERENT objects inside one batch mint both, and the last is active", () => {
    // The control for the test above: the fix must not turn a batch into a single append.
    const { result } = renderHook(() =>
      useTabManager({ activeConnection: makeConnection(), metadata: defaultMetadata, schema: [] }),
    );

    act(() => {
      result.current.openSourceTab(orderTotal);
      result.current.openSourceTab({ path: ["app", "order_summary"], name: "order_summary", kind: "view" });
    });

    expect(result.current.tabs.map((tab) => tab.name)).toEqual([
      "Query 1",
      "Source: app.order_total(integer)",
      "Source: app.order_summary",
    ]);
    expect(result.current.activeTabId).toBe(result.current.tabs[2].id);
  });

  test("a stored tab whose source key is missing restores as an ordinary tab", async () => {
    // Every record written before this field existed is this case, and there is no migration:
    // the absence has to read as "not a Source tab" rather than as an empty address.
    localStorage.setItem(
      "libredb_workspace_tabs_v1:source-legacy",
      JSON.stringify({ activeTabId: "old", tabs: [{ id: "old", name: "Query 1", query: "SELECT 1;", type: "sql" }] }),
    );

    const { result } = renderHook(() =>
      useTabManager({
        activeConnection: makeConnection({ id: "source-legacy" }),
        metadata: defaultMetadata,
        schema: [],
        persistWorkspace: true,
      }),
    );

    await waitFor(() => expect(result.current.currentTab.id).toBe("old"));
    expect(result.current.currentTab.source).toBeUndefined();
  });

  test("View Source on an object whose RESTORED tab is already open focuses it and mints nothing", async () => {
    /*
     * The id a Source tab gets from this hook is derived from its address, and this is the
     * one case where the open tab's id was NOT chosen by this hook: a workspace restored from
     * `localStorage` keeps whatever id the record carried, including one written before the
     * id was derived at all. Without the find against the committed list, the open tab is
     * matched by nothing, the derived id names no tab, and the reader lands on `tabs[0]`.
     */
    localStorage.setItem(
      "libredb_workspace_tabs_v1:source-focus",
      JSON.stringify({
        activeTabId: "tab-1",
        tabs: [
          { id: "tab-1", name: "Query 1", query: "", type: "sql" },
          {
            id: "a-minted-id-from-an-older-record",
            name: "Source: app.order_total(integer)",
            query: "",
            type: "sql",
            source: { path: ["app", "order_total(integer)"], kind: "function" },
          },
        ],
      }),
    );

    const { result } = renderHook(() =>
      useTabManager({
        activeConnection: makeConnection({ id: "source-focus" }),
        metadata: defaultMetadata,
        schema: [],
        persistWorkspace: true,
      }),
    );

    await waitFor(() => expect(result.current.tabs).toHaveLength(2));
    act(() => {
      result.current.openSourceTab(orderTotal);
    });

    expect(result.current.tabs).toHaveLength(2);
    expect(result.current.activeTabId).toBe("a-minted-id-from-an-older-record");
    expect(result.current.currentTab.id).toBe("a-minted-id-from-an-older-record");
  });

  test("a stored source that is not an ADDRESS is dropped, and the tab restores as an ordinary one", async () => {
    /*
     * Round 1 finding 2, and it is a crash class this field introduced rather than a
     * tightening of one that already existed.
     *
     * The other persisted fields are strings that nothing dereferences, so a hand-edited or
     * truncated `name` is at worst a wrong label. `source` is the first persisted field that
     * is DEREFERENCED: the shell branches its whole editor pane on it, and the viewer
     * computes `pathKey(path)` at the top of its body. MEASURED before the check existed: a
     * stored `source: {}` restored as a tab whose `source` was `{}`, the pane took the source
     * arm, and `pathKey(undefined)` threw "undefined is not an object (evaluating
     * path.join)". There is no error boundary around that pane, so the whole shell
     * white-screens and the reader cannot reach the tab strip to close the offending tab.
     *
     * `source: null` was safe only by accident: it throws inside the LOAD effect's own
     * try/catch and degrades to one empty tab, which loses every OTHER tab in the workspace.
     * All five shapes below are now dropped key by key, so the rest of the record survives.
     */
    localStorage.setItem(
      "libredb_workspace_tabs_v1:source-shapes",
      JSON.stringify({
        activeTabId: "keep",
        tabs: [
          { id: "empty", name: "A", query: "", type: "sql", source: {} },
          { id: "null", name: "B", query: "", type: "sql", source: null },
          { id: "string-path", name: "C", query: "", type: "sql", source: { path: "app.f", kind: "function" } },
          { id: "no-kind", name: "D", query: "", type: "sql", source: { path: ["app", "f"] } },
          { id: "kind-number", name: "E", query: "", type: "sql", source: { path: ["app", "f"], kind: 7 } },
          {
            id: "keep",
            name: "Source: app.order_total(integer)",
            query: "",
            type: "sql",
            source: { path: ["app", "order_total(integer)"], kind: "function" },
          },
        ],
      }),
    );

    const { result } = renderHook(() =>
      useTabManager({
        activeConnection: makeConnection({ id: "source-shapes" }),
        metadata: defaultMetadata,
        schema: [],
        persistWorkspace: true,
      }),
    );

    await waitFor(() => expect(result.current.tabs).toHaveLength(6));
    // Every malformed address is gone, and the tab it was attached to is still here: a bad
    // key costs its own tab's source arm and nothing else in the workspace.
    expect(result.current.tabs.filter((tab) => tab.source !== undefined).map((tab) => tab.id)).toEqual(["keep"]);
    expect(result.current.tabs.map((tab) => tab.name)).toEqual([
      "A",
      "B",
      "C",
      "D",
      "E",
      "Source: app.order_total(integer)",
    ]);
    // The control, in the same record: a well-formed address survives untouched, so the
    // assertion above cannot pass by dropping every source key.
    expect(result.current.currentTab.source).toEqual({ path: ["app", "order_total(integer)"], kind: "function" });
  });

  test("a stored source carrying EXTRA keys restores as the address alone", async () => {
    // A record written by a future version, or hand-edited: the document is exactly what this
    // field refuses to carry, so restoring one would put a text nobody re-read back on screen
    // under a caption claiming it was read from the server.
    localStorage.setItem(
      "libredb_workspace_tabs_v1:source-extra",
      JSON.stringify({
        activeTabId: "t",
        tabs: [
          {
            id: "t",
            name: "Source: app.f",
            query: "",
            type: "sql",
            source: {
              path: ["app", "f"],
              kind: "function",
              document: { path: ["app", "f"], kind: "function", parts: [] },
              failure: "stale",
              activePartId: "definition",
              readAtToken: 3,
            },
          },
        ],
      }),
    );

    const { result } = renderHook(() =>
      useTabManager({
        activeConnection: makeConnection({ id: "source-extra" }),
        metadata: defaultMetadata,
        schema: [],
        persistWorkspace: true,
      }),
    );

    await waitFor(() => expect(result.current.currentTab.id).toBe("t"));
    expect(result.current.currentTab.source).toEqual({ path: ["app", "f"], kind: "function" });
  });
});

/**
 * The walked database, carried onto the tab (the #1095 review).
 *
 * A key activation happens in ONE numbered database, and the statement that reads the key cannot
 * name it: a key-space walk has no database-qualified key syntax, so the database is a property of the
 * connection and `GET report:daily` reads whichever one the connection sits in. The number
 * therefore has to outlive the call that opened the tab - the Run after this one, a selection, an
 * inline edit and the next page are all about the same key - so it goes ON the tab. These tests pin
 * the fact landing there and the control that an ordinary activation carries nothing at all.
 */
describe("useTabManager carries the walked database", () => {
  // A planted engine with a dialect of its own, its capabilities stating a container level: the engine a key walk names a
  // database on.
  const planted = plantedEditorEngine();
  const plantedType = planted.engine.id as DatabaseConnection["type"];
  const walkMetadata: ProviderMetadata = {
    capabilities: {
      ...planted.capabilities,
      containerLevels: [{ id: "schema", label: "Database", labelPlural: "Databases" }],
    },
    labels: defaultMetadata.labels,
  };
  const row = planted.engine.client.editor.dialect;
  if (row === null || row.generators === null) throw new Error("the planted engine states no request templates");
  /** The statement the planted engine's tree click writes for the key. */
  const keyRead = writtenRequest(row.generators.table, ["report:daily"]);

  /** A key activation: the key, its known type, and the database the panel walked. */
  const openKey = (handleTableClick: ReturnType<typeof useTabManager>["handleTableClick"], database?: number): void => {
    handleTableClick(
      ["report:daily"],
      () => {},
      [{ name: "type", type: "string", nullable: false, isPrimary: false }],
      database,
    );
  };

  test("puts the walked database on the tab it opens", () => {
    const { result } = renderHook(
      () =>
        useTabManager({ activeConnection: makeConnection({ type: plantedType }), metadata: walkMetadata, schema: [] }),
      { catalog: planted.catalog },
    );

    act(() => openKey(result.current.handleTableClick, 3));

    expect(result.current.tabs).toHaveLength(2);
    expect(result.current.tabs[1].databaseOverride).toBe(3);
    // The statement itself is untouched: the database is not something the engine's request says, which is
    // the whole reason the tab has to carry the fact.
    expect(result.current.tabs[1].query).toBe(keyRead);
  });

  test("an ordinary activation carries no override at all", () => {
    const executeFn = mock(() => {});
    const { result } = renderHook(() =>
      useTabManager({ activeConnection: makeConnection(), metadata: defaultMetadata, schema: testSchema }),
    );

    act(() => {
      result.current.handleTableClick(["users"], executeFn);
    });

    // Absent, not `undefined`: an ordinary tab is the record it has always been, so nothing
    // downstream can read a number nobody walked.
    expect("databaseOverride" in result.current.tabs[1]).toBe(false);
  });

  test("a key tab's override survives the persisted record, so a reload still reads its own database", async () => {
    /*
     * The gap the review left: the field landed on the tab, but a tab is restored from
     * `localStorage`, and this record did not carry the number. A reload therefore restored a
     * key tab with no override, and every run after it read the session's database - the
     * reviewer's `(nil)`, back in a form nobody would notice, because the tab looks and reads
     * exactly like the one that was working before the reload.
     *
     * The whole record is asserted rather than the one field, so the field's presence in
     * storage is pinned as an exact shape: it rides beside the four fields `PersistedTabState`
     * has always written and adds nothing else.
     */
    const storageKey = "libredb_workspace_tabs_v1:override-persist";
    const connection = makeConnection({ id: "override-persist", type: plantedType });
    const first = renderHook(
      () => useTabManager({ activeConnection: connection, metadata: walkMetadata, schema: [], persistWorkspace: true }),
      { catalog: planted.catalog },
    );

    act(() => openKey(first.result.current.handleTableClick, 3));
    await waitFor(
      () => {
        expect(localStorage.getItem(storageKey)).toBeTruthy();
      },
      { timeout: 2000 },
    );

    const persisted = JSON.parse(localStorage.getItem(storageKey) ?? "{}") as {
      tabs: Array<Record<string, unknown>>;
    };
    expect(persisted.tabs[1]).toEqual({
      id: first.result.current.tabs[1].id,
      name: "report:daily",
      query: keyRead,
      type: planted.engine.client.editor.tabType,
      databaseOverride: 3,
    });

    // The reload itself: the same stored record read by a fresh hook, which is what a page
    // reload is to this hook.
    first.unmount();
    const second = renderHook(
      () => useTabManager({ activeConnection: connection, metadata: walkMetadata, schema: [], persistWorkspace: true }),
      { catalog: planted.catalog },
    );

    await waitFor(() => expect(second.result.current.tabs).toHaveLength(2));
    expect(second.result.current.tabs[1].databaseOverride).toBe(3);
  });

  test("a tab with no stored override restores with no key, which is not `null` and not `0`", async () => {
    /*
     * The absence half, and it is the one that costs a wrong ANSWER rather than an error:
     * `0` and `null` are both databases a restored tab would select, and the ordinary tab
     * beside the key tab is the case that makes the assertion non-vacuous - a restore that
     * invented a default would have to invent it here too.
     *
     * Both tabs in the record are key-looking (names and database-less statements) and both
     * carry no override, because the record a version before this field wrote is exactly this
     * shape and has to keep meaning "the connection's own database".
     */
    localStorage.setItem(
      "libredb_workspace_tabs_v1:override-absent",
      JSON.stringify({
        activeTabId: "key",
        tabs: [
          { id: "ordinary", name: "Query 1", query: "SELECT 1;", type: "sql" },
          { id: "key", name: "report:daily", query: keyRead, type: planted.engine.client.editor.tabType },
        ],
      }),
    );

    const { result } = renderHook(
      () =>
        useTabManager({
          activeConnection: makeConnection({ id: "override-absent", type: plantedType }),
          metadata: walkMetadata,
          schema: [],
          persistWorkspace: true,
        }),
      { catalog: planted.catalog },
    );

    await waitFor(() => expect(result.current.tabs).toHaveLength(2));
    expect(result.current.tabs[1].databaseOverride).toBeUndefined();
    // Absent, not present-but-undefined: `"databaseOverride" in tab` is what the rest of the
    // shell would branch on, and a key holding `undefined` is a field somebody has to remember
    // to test for. The control is the tab beside it, which never had one either.
    expect(result.current.tabs.some((tab) => "databaseOverride" in tab)).toBe(false);
  });
});

// ─── A second activation of the same object focuses its tab ───

describe("useTabManager reuses an object's unedited data tab", () => {
  /** Long enough for the deferred run `handleTableClick` schedules. */
  const settle = () => new Promise((r) => setTimeout(r, 150));

  function renderManager(schema: DetailedObject[] = testSchema) {
    return renderHook(() => useTabManager({ activeConnection: makeConnection(), metadata: defaultMetadata, schema }));
  }

  beforeEach(() => {
    localStorage.clear();
  });

  test("two activations of the same object give one data tab, focused, run once", async () => {
    const executeFn = mock(() => {});
    const { result } = renderManager();

    act(() => result.current.handleTableClick(["users"], executeFn));
    const opened = result.current.activeTabId;
    // Away and back, so the second activation has something to focus.
    act(() => result.current.setActiveTabId("default"));
    act(() => result.current.handleTableClick(["users"], executeFn));
    await settle();

    expect(result.current.tabs.map((t) => t.name)).toEqual(["Query 1", "users"]);
    expect(result.current.activeTabId).toBe(opened);
    expect(executeFn).toHaveBeenCalledTimes(1);
  });

  test("a matched tab whose last run failed is focused and run again, in that tab", async () => {
    const executeFn = mock(() => {});
    const { result } = renderManager();

    act(() => result.current.handleTableClick(["users"], executeFn));
    const opened = result.current.activeTabId;
    await settle();
    // The shape a failed run leaves: no rows, and the reason in their place.
    act(() => result.current.updateTabById(opened, { runError: "connection reset" }));
    act(() => result.current.setActiveTabId("default"));
    executeFn.mockClear();
    act(() => result.current.handleTableClick(["users"], executeFn));
    await settle();

    expect(result.current.tabs.map((t) => t.name)).toEqual(["Query 1", "users"]);
    expect(result.current.activeTabId).toBe(opened);
    expect(executeFn).toHaveBeenCalledTimes(1);
    const query = result.current.tabs[1].query;
    expect(executeFn).toHaveBeenCalledWith(query, opened, false, { limit: PREVIEW_PAGE_SIZE });
  });

  test("a tab opened on one connection is not reused on another holding the same path", async () => {
    const executeFn = mock(() => {});
    const { result, rerender } = renderHook(
      ({ connectionId }: { connectionId: string }) =>
        useTabManager({
          activeConnection: makeConnection({ id: connectionId }),
          metadata: defaultMetadata,
          schema: testSchema,
        }),
      { initialProps: { connectionId: "conn-a" } },
    );

    act(() => result.current.handleTableClick(["users"], executeFn));
    const onA = result.current.activeTabId;
    // Same connection: the control, reused.
    act(() => result.current.handleTableClick(["users"], executeFn));
    expect(result.current.activeTabId).toBe(onA);
    expect(result.current.tabs).toHaveLength(2);

    rerender({ connectionId: "conn-b" });
    act(() => result.current.handleTableClick(["users"], executeFn));
    await settle();

    expect(result.current.tabs).toHaveLength(3);
    expect(result.current.activeTabId).not.toBe(onA);
    expect(executeFn).toHaveBeenCalledTimes(2);
  });

  test("a different object opens its own tab", async () => {
    const executeFn = mock(() => {});
    const { result } = renderManager();

    act(() => result.current.handleTableClick(["users"], executeFn));
    act(() => result.current.handleTableClick(["orders"], executeFn));
    await settle();

    expect(result.current.tabs.map((t) => t.name)).toEqual(["Query 1", "users", "orders"]);
    expect(executeFn).toHaveBeenCalledTimes(2);
  });

  test("a tab whose query the user edited is never captured", async () => {
    const executeFn = mock(() => {});
    const { result } = renderManager();

    act(() => result.current.handleTableClick(["users"], executeFn));
    const edited = result.current.activeTabId;
    act(() => result.current.updateTabById(edited, { query: "SELECT id FROM users WHERE id > 10;" }));
    act(() => result.current.handleTableClick(["users"], executeFn));
    await settle();

    expect(result.current.tabs).toHaveLength(3);
    expect(result.current.activeTabId).not.toBe(edited);
    expect(executeFn).toHaveBeenCalledTimes(2);
    // The edit is the reader's work, and it is left exactly as they wrote it.
    expect(result.current.tabs.find((t) => t.id === edited)?.query).toBe("SELECT id FROM users WHERE id > 10;");
  });

  test("the same key in another numbered database is another tab", async () => {
    const executeFn = mock(() => {});
    const { result } = renderManager([]);
    const type = [{ name: "type", type: "string", nullable: false, isPrimary: false }];

    act(() => result.current.handleTableClick(["report:daily"], executeFn, type, 3));
    act(() => result.current.handleTableClick(["report:daily"], executeFn, type, 4));
    act(() => result.current.handleTableClick(["report:daily"], executeFn, type, 3));
    await settle();

    expect(result.current.tabs.map((t) => t.databaseOverride)).toEqual([undefined, 3, 4]);
    expect(result.current.activeTabId).toBe(result.current.tabs[1].id);
    expect(executeFn).toHaveBeenCalledTimes(2);
  });

  test("a tab with the same name and query but no recorded origin is not captured", async () => {
    // The shape a tab restored from storage has: its origin is never persisted.
    const executeFn = mock(() => {});
    const { result } = renderManager();

    act(() =>
      result.current.setTabs((prev) => [
        ...prev,
        { id: "restored", name: "users", query: "SELECT * FROM users;", result: null, isExecuting: false, type: "sql" },
      ]),
    );
    act(() => result.current.handleTableClick(["users"], executeFn));
    await settle();

    expect(result.current.tabs).toHaveLength(3);
    expect(executeFn).toHaveBeenCalledTimes(1);
  });
});

/**
 * A declared row action (Describe, Logs) opens a NEW tab and runs, every time: never the path-keyed
 * focus `handleTableClick` keeps, so Logs after Describe on one pod runs, and a second Describe reads
 * again. The generator is injected, because no dialect shipped beside the hook writes a row action yet. The connection
 * is the planted editor engine's, served by its catalog, whose tabs open under its own dialect's tab type.
 */
describe("runRowAction", () => {
  const planted = plantedEditorEngine();
  const rowActionMetadata: ProviderMetadata = {
    ...defaultMetadata,
    capabilities: {
      ...defaultMetadata.capabilities,
      queryLanguage: "json",
      queryDialect: planted.engine.client.editor.queryDialect as never,
      rowActions: [
        { id: "describe", label: "Describe", kinds: ["pods"] },
        { id: "logs", label: "Logs", kinds: ["pods"] },
      ],
    },
  };
  const webPod: DatabaseObject = { path: ["shop", "pod/web-1"], name: "pod/web-1", kind: "pods" };
  const written: Parameters<typeof generateRowActionQuery>[] = [];
  const writer: typeof generateRowActionQuery = (...args) => {
    written.push(args);
    return `${args[1]} ${args[0][args[0].length - 1]}`;
  };

  function mountWith(
    generateRowAction: typeof generateRowActionQuery,
    metadata: ProviderMetadata | null = rowActionMetadata,
  ) {
    return renderHook(
      () =>
        useTabManager({
          activeConnection: makeConnection({
            readOnly: true,
            type: planted.engine.id as DatabaseConnection["type"],
          }),
          metadata,
          schema: [],
          generateRowAction,
        }),
      { catalog: planted.catalog },
    );
  }

  beforeEach(() => {
    written.length = 0;
  });

  test("opens a tab named after the action and the object, and runs it with the preview bound", async () => {
    const executeFn = mock(() => {});
    const { result } = mountWith(writer);

    act(() => result.current.runRowAction(webPod, "describe", executeFn));

    const tab = result.current.tabs[1];
    expect(tab).toMatchObject({
      name: "Describe: pod/web-1",
      query: "describe pod/web-1",
      type: planted.engine.client.editor.tabType,
    });
    expect(result.current.activeTabId).toBe(tab.id);
    expect(written).toEqual([
      [["shop", "pod/web-1"], "describe", planted.engine, rowActionMetadata.capabilities, { kind: "pods" }],
    ]);
    await waitFor(() =>
      expect(executeFn).toHaveBeenCalledWith("describe pod/web-1", tab.id, false, { limit: PREVIEW_PAGE_SIZE }),
    );
  });

  test("Logs after Describe on one object opens a second tab and runs it", async () => {
    const executeFn = mock(() => {});
    const { result } = mountWith(writer);

    act(() => result.current.runRowAction(webPod, "describe", executeFn));
    act(() => result.current.runRowAction(webPod, "logs", executeFn));

    expect(result.current.tabs.map((tab) => tab.name)).toEqual(["Query 1", "Describe: pod/web-1", "Logs: pod/web-1"]);
    await waitFor(() => expect(executeFn).toHaveBeenCalledTimes(2));
  });

  test("the same action twice opens two tabs and runs twice, so the second reads the object as it is now", async () => {
    const executeFn = mock(() => {});
    const { result } = mountWith(writer);

    act(() => result.current.runRowAction(webPod, "describe", executeFn));
    act(() => result.current.runRowAction(webPod, "describe", executeFn));

    expect(result.current.tabs).toHaveLength(3);
    expect(result.current.tabs[1].id).not.toBe(result.current.tabs[2].id);
    await waitFor(() => expect(executeFn).toHaveBeenCalledTimes(2));
  });

  test("raises for an action the provider did not declare on the object's kind", () => {
    const { result } = mountWith(writer);
    expect(() =>
      result.current.runRowAction(
        webPod,
        "exec",
        mock(() => {}),
      ),
    ).toThrow('no row action "exec" is declared for the kind "pods"');
    expect(() =>
      result.current.runRowAction(
        { ...webPod, kind: "nodes" },
        "logs",
        mock(() => {}),
      ),
    ).toThrow('no row action "logs" is declared for the kind "nodes"');
    expect(result.current.tabs).toHaveLength(1);
  });

  test("a name the generator refuses is answered by a toast and opens nothing", () => {
    mockToastError.mockClear();
    const { result } = mountWith(() => {
      throw new CypherNameError("a\\u0041", "it holds a unicode escape");
    });

    act(() =>
      result.current.runRowAction(
        webPod,
        "describe",
        mock(() => {}),
      ),
    );

    expect(result.current.tabs).toHaveLength(1);
    expect(mockToastError).toHaveBeenCalledTimes(1);
  });

  test("does nothing before the provider's declaration has arrived", () => {
    const { result } = mountWith(writer, null);
    act(() =>
      result.current.runRowAction(
        webPod,
        "describe",
        mock(() => {}),
      ),
    );
    expect(result.current.tabs).toHaveLength(1);
    expect(written).toEqual([]);
  });

  /**
   * A row ACTIVATION (a click, Enter or Space on a row whose kind declares an activating action) runs the
   * same statement as the menu item, but keeps the focus rule a table click keeps: a second activation of
   * the same object focuses the tab the first one opened. The menu's items keep a new tab every time.
   */
  describe("activateRowAction", () => {
    const settle = () => new Promise((r) => setTimeout(r, 150));

    test("opens and runs the action's tab, recording the activation that opened it", async () => {
      const executeFn = mock(() => {});
      const { result } = mountWith(writer);

      act(() => result.current.activateRowAction(webPod, "logs", executeFn));

      const tab = result.current.tabs[1];
      expect(tab).toMatchObject({
        name: "Logs: pod/web-1",
        query: "logs pod/web-1",
        type: planted.engine.client.editor.tabType,
      });
      expect(tab.origin).toEqual({
        path: ["shop", "pod/web-1"],
        connectionId: "conn-1",
        query: "logs pod/web-1",
        rowAction: "logs",
      });
      expect(result.current.activeTabId).toBe(tab.id);
      await waitFor(() =>
        expect(executeFn).toHaveBeenCalledWith("logs pod/web-1", tab.id, false, { limit: PREVIEW_PAGE_SIZE }),
      );
    });

    test("a second activation of the same object focuses that tab and does not run it again", async () => {
      const executeFn = mock(() => {});
      const { result } = mountWith(writer);

      act(() => result.current.activateRowAction(webPod, "logs", executeFn));
      const opened = result.current.activeTabId;
      act(() => result.current.setActiveTabId("default"));
      act(() => result.current.activateRowAction(webPod, "logs", executeFn));
      await settle();

      expect(result.current.tabs.map((tab) => tab.name)).toEqual(["Query 1", "Logs: pod/web-1"]);
      expect(result.current.activeTabId).toBe(opened);
      expect(executeFn).toHaveBeenCalledTimes(1);
    });

    test("a focused tab whose last run failed is run again, in that tab", async () => {
      const executeFn = mock(() => {});
      const { result } = mountWith(writer);

      act(() => result.current.activateRowAction(webPod, "logs", executeFn));
      const opened = result.current.activeTabId;
      await settle();
      act(() => result.current.updateTabById(opened, { runError: "connection reset" }));
      executeFn.mockClear();
      act(() => result.current.activateRowAction(webPod, "logs", executeFn));
      await settle();

      expect(result.current.tabs).toHaveLength(2);
      expect(executeFn).toHaveBeenCalledTimes(1);
      expect(executeFn).toHaveBeenCalledWith("logs pod/web-1", opened, false, { limit: PREVIEW_PAGE_SIZE });
    });

    test("another object, another action, an edited tab and another connection each open their own tab", async () => {
      const executeFn = mock(() => {});
      const { result, rerender } = renderHook(
        ({ connectionId }: { connectionId: string }) =>
          useTabManager({
            activeConnection: makeConnection({ id: connectionId }),
            metadata: rowActionMetadata,
            schema: [],
            generateRowAction: writer,
          }),
        { initialProps: { connectionId: "conn-a" } },
      );

      act(() => result.current.activateRowAction(webPod, "logs", executeFn));
      act(() => result.current.activateRowAction({ ...webPod, path: ["shop", "pod/web-2"] }, "logs", executeFn));
      act(() => result.current.activateRowAction(webPod, "describe", executeFn));
      expect(result.current.tabs).toHaveLength(4);

      const edited = result.current.tabs[1].id;
      act(() => result.current.updateTabById(edited, { query: "logs pod/web-1 --tail=5" }));
      act(() => result.current.activateRowAction(webPod, "logs", executeFn));
      expect(result.current.tabs).toHaveLength(5);
      expect(result.current.activeTabId).not.toBe(edited);

      rerender({ connectionId: "conn-b" });
      act(() => result.current.activateRowAction(webPod, "logs", executeFn));
      await settle();
      expect(result.current.tabs).toHaveLength(6);
      expect(executeFn).toHaveBeenCalledTimes(5);
    });

    test("the menu's item still opens a new tab beside an activation's, and is never the tab an activation focuses", async () => {
      const executeFn = mock(() => {});
      const { result } = mountWith(writer);

      act(() => result.current.runRowAction(webPod, "logs", executeFn));
      expect(result.current.tabs[1].origin).toBeUndefined();
      act(() => result.current.activateRowAction(webPod, "logs", executeFn));
      const activated = result.current.activeTabId;
      act(() => result.current.runRowAction(webPod, "logs", executeFn));
      act(() => result.current.activateRowAction(webPod, "logs", executeFn));
      await settle();

      expect(result.current.tabs).toHaveLength(4);
      expect(result.current.activeTabId).toBe(activated);
      expect(executeFn).toHaveBeenCalledTimes(3);
    });

    test("a table click on the same path never focuses a row action's tab", async () => {
      const executeFn = mock(() => {});
      const { result } = mountWith(writer);

      act(() => result.current.activateRowAction(webPod, "logs", executeFn));
      const activated = result.current.activeTabId;
      act(() => result.current.handleTableClick(webPod.path, executeFn));
      await settle();

      expect(result.current.tabs).toHaveLength(3);
      expect(result.current.activeTabId).not.toBe(activated);
    });

    test("raises for an action the provider did not declare on the object's kind", () => {
      const { result } = mountWith(writer);
      expect(() =>
        result.current.activateRowAction(
          webPod,
          "exec",
          mock(() => {}),
        ),
      ).toThrow('no row action "exec" is declared for the kind "pods"');
    });
  });
});

describe("the generators follow the active connection's type, never the port its declaration names", () => {
  // `defaultMetadata` declares PostgreSQL's port, 5432, so only the connection's type can write another engine's forms.
  const orderItems: DetailedObject[] = [
    {
      name: "Order Items",
      kind: "table",
      path: ["app", "Order Items"],
      columns: [{ name: "Order Date", type: "date", nullable: true, isPrimary: false }],
      indexes: [],
    },
  ];

  beforeEach(() => {
    localStorage.clear();
  });

  test("a tree click", () => {
    const { result } = renderHook(() =>
      useTabManager({ activeConnection: makeConnection({ type: "mysql" }), metadata: defaultMetadata, schema: [] }),
    );
    act(() =>
      result.current.handleTableClick(
        ["app", "Order Items"],
        mock(() => {}),
      ),
    );
    expect(result.current.tabs[1].query).toBe("SELECT * FROM app.`Order Items`;");
  });

  test("Generate Query", () => {
    const { result } = renderHook(() =>
      useTabManager({
        activeConnection: makeConnection({ type: "mysql" }),
        metadata: defaultMetadata,
        schema: orderItems,
      }),
    );
    act(() => result.current.handleGenerateSelect(["app", "Order Items"]));
    expect(result.current.tabs[1].query).toBe("SELECT\n  `Order Date`\nFROM app.`Order Items`\nWHERE 1=1\nLIMIT 100;");
  });

  test("Generate Count Query", () => {
    const { result } = renderHook(() =>
      useTabManager({ activeConnection: makeConnection({ type: "mssql" }), metadata: defaultMetadata, schema: [] }),
    );
    act(() => result.current.handleGenerateCount(["app", "Order Items"]));
    expect(result.current.tabs[1].query).toBe("SELECT COUNT_BIG(*) AS row_count\nFROM app.[Order Items];");
  });
});

/**
 * The tab type every tab opens under is read from the active engine's entry in the page's catalog (C-116), never from
 * the declared capabilities: a planted package engine's tabs take its entry's tab type, and a crafted entry's tab type
 * reaches each of the five places a tab is opened.
 */
describe("the tab type from the engine catalog", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  test("a package engine's tabs open under its entry's tab type", async () => {
    const planted = plantedEditorEngine();
    const { result } = renderHook(
      () =>
        useTabManager({
          activeConnection: makeConnection({ type: planted.engine.id as DatabaseConnection["type"] }),
          metadata: defaultMetadata,
          schema: [],
        }),
      { catalog: planted.catalog },
    );
    act(() => result.current.addTab());
    expect(result.current.tabs[1]?.type).toBe(planted.engine.client.editor.tabType as QueryTabType);

    // Each place a tab is opened reads the entry: a crafted bundled entry whose tab type is another engine's, under a
    // connection whose capabilities declare SQL.
    const bundled = bundledClientCatalog();
    const other = bundled.engines.find((engine) => engine.client.editor.tabType !== "sql");
    if (other === undefined) throw new Error("every bundled engine opens sql tabs");
    const crafted = craftedCatalog(bundled, (copy) => {
      engineIn(copy, "postgres").client.editor.tabType = other.client.editor.tabType;
    });
    const metadata: ProviderMetadata = {
      ...defaultMetadata,
      capabilities: {
        ...defaultMetadata.capabilities,
        rowActions: [{ id: "describe", label: "Describe", kinds: ["table"] }],
      },
    };
    const executeFn = mock(() => {});
    const opened = renderHook(
      () =>
        useTabManager({
          activeConnection: makeConnection(),
          metadata,
          schema: testSchema,
          generateRowAction: (path, actionId) => `${actionId} ${path.join(".")}`,
        }),
      { catalog: crafted },
    );
    act(() => opened.result.current.addTab());
    act(() => opened.result.current.handleTableClick(["users"], executeFn));
    act(() => opened.result.current.handleGenerateSelect(["users"]));
    act(() => opened.result.current.handleGenerateCount(["users"]));
    act(() =>
      opened.result.current.runRowAction({ path: ["users"], name: "users", kind: "table" }, "describe", executeFn),
    );
    expect(opened.result.current.tabs.map((tab): string => tab.type)).toEqual([
      "sql",
      ...Array.from({ length: 5 }, () => other.client.editor.tabType),
    ]);
    await waitFor(() => expect(executeFn).toHaveBeenCalledTimes(2));
  });
});

/**
 * The generators read the active engine's catalog entry, never its type (#2677): a package engine's dialect writes its
 * request templates whatever SQL forms its entry states, and an engine whose forms name functions Studio does not run
 * opens no tab, and one toast carries Studio's sentence.
 */
describe("the generators read the active engine's catalog entry", () => {
  beforeEach(() => {
    localStorage.clear();
    mockToastDefault.mockClear();
    mockToastError.mockClear();
  });

  test("a package engine's tree click and Generate Query write its dialect's template", async () => {
    const planted = plantedEditorEngine();
    const row = planted.engine.client.editor.dialect;
    if (row === null || row.generators === null) throw new Error("the planted engine states no request templates");
    const executeFn = mock(() => {});
    const { result } = renderHook(
      () =>
        useTabManager({
          activeConnection: makeConnection({ type: planted.engine.id as DatabaseConnection["type"] }),
          metadata: { capabilities: planted.capabilities },
          schema: [],
        }),
      { catalog: planted.catalog },
    );
    act(() => result.current.handleTableClick(["c0", "orders"], executeFn));
    act(() => result.current.handleGenerateSelect(["c0", "orders"]));
    expect(result.current.tabs.slice(1).map((tab) => tab.query)).toEqual([
      writtenRequest(row.generators.table, ["c0", "orders"]),
      writtenRequest(row.generators.select, ["c0", "orders"]),
    ]);
    expect(mockToastError).not.toHaveBeenCalled();
    await waitFor(() => expect(executeFn).toHaveBeenCalledTimes(1));
  });

  test("an own dialect stating no request templates opens no tab, and says why", async () => {
    const planted = plantedEditorEngine({ templates: false });
    const executeFn = mock(() => {});
    const { result } = renderHook(
      () =>
        useTabManager({
          activeConnection: makeConnection({ type: planted.engine.id as DatabaseConnection["type"] }),
          metadata: { capabilities: planted.capabilities },
          schema: [],
        }),
      { catalog: planted.catalog },
    );
    act(() => result.current.handleTableClick(["c0", "orders"], executeFn));
    act(() => result.current.handleGenerateSelect(["c0", "orders"]));
    expect(result.current.tabs).toHaveLength(1);
    expect(mockToastError.mock.calls.map((call) => (call as unknown[])[0])).toEqual([
      DIALECT_GENERATORS_REFUSED_SENTENCE,
      DIALECT_GENERATORS_REFUSED_SENTENCE,
    ]);
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(executeFn).not.toHaveBeenCalled();
  });

  test("an engine whose SQL forms Studio does not run opens no tab, and says why", async () => {
    const { catalog, named } = plantedSqlEngines();
    const executeFn = mock(() => {});
    const { result } = renderHook(
      () =>
        useTabManager({
          activeConnection: makeConnection({ type: named.engine.id as DatabaseConnection["type"] }),
          metadata: { capabilities: named.capabilities },
          schema: [],
        }),
      { catalog },
    );
    // Vacuity: the composed capabilities offer Generate Count Query, so the count reaches the forms as well.
    expect(offersCountQuery(named.capabilities, named.engine.client.editor.dialect)).toBe(true);
    act(() => result.current.handleTableClick(["app", "Orders"], executeFn));
    act(() => result.current.handleGenerateSelect(["app", "Orders"]));
    act(() => result.current.handleGenerateCount(["app", "Orders"]));
    expect(result.current.tabs).toHaveLength(1);
    expect(mockToastError.mock.calls.map((call) => (call as unknown[])[0])).toEqual([
      SQL_GENERATORS_REFUSED_SENTENCE,
      SQL_GENERATORS_REFUSED_SENTENCE,
      SQL_GENERATORS_REFUSED_SENTENCE,
    ]);
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(executeFn).not.toHaveBeenCalled();
  });
});

/**
 * A package engine whose dialect row names request functions writes its tree click and Generate Query on Studio's
 * server: the hook asks the shell's `writeServerRequest` for the text, opens the tab it answered, and runs a tree
 * click's as any other; a refused request opens nothing and says why, an answer that arrives after the connection
 * changed opens nothing, and a shell that hands no writer refuses the click in a fixed sentence. Every other engine
 * writes in the browser and calls no writer. Each double answers a promise the case settles with a plain await.
 */
describe("a package engine whose requests its package writes on the server", () => {
  beforeEach(() => {
    localStorage.clear();
    mockToastError.mockClear();
  });

  const settle = () => new Promise((resolve) => setTimeout(resolve, 150));

  /** The planted engine whose row names request functions; its functions are never called in the browser. */
  function requestEngine() {
    return plantedEditorEngine({
      requests: {
        table: () => {
          throw new Error("a package's function ran in the browser");
        },
        select: () => {
          throw new Error("a package's function ran in the browser");
        },
      },
    });
  }

  /** The scope of a tree click and Generate Query, whose path names no single key. */
  const NO_KEY = { namesKey: false } as const;

  /** A writer double whose every call answers a promise the case resolves or rejects. */
  function pendingWriter() {
    const pending: PromiseWithResolvers<string>[] = [];
    const writer = mock<ServerRequestWriter>(() => {
      const next = Promise.withResolvers<string>();
      pending.push(next);
      return next.promise;
    });
    return { writer, pending };
  }

  test("a tree click on an engine whose package writes its requests opens and runs the text the server wrote", async () => {
    const planted = requestEngine();
    const { writer, pending } = pendingWriter();
    const executeFn = mock(() => {});
    const text = `walk ${crypto.randomUUID()}`;
    const { result } = renderHook(
      () =>
        useTabManager({
          activeConnection: makeConnection({ type: planted.engine.id as DatabaseConnection["type"] }),
          metadata: { capabilities: planted.capabilities },
          schema: [],
          writeServerRequest: writer,
        }),
      { catalog: planted.catalog },
    );

    act(() => result.current.handleTableClick(["u1", "coil"], executeFn));
    expect(writer.mock.calls).toEqual([["table", ["u1", "coil"], [], NO_KEY]]);
    expect(result.current.tabs).toHaveLength(1);
    await act(async () => {
      pending[0]?.resolve(text);
      await pending[0]?.promise;
    });
    const tab = result.current.tabs[1];
    expect(tab?.query).toBe(text);
    expect(tab?.name).toBe("coil");
    expect<string | undefined>(tab?.type).toBe(planted.engine.client.editor.tabType);
    expect(result.current.activeTabId).toBe(tab?.id);
    await waitFor(() => expect(executeFn).toHaveBeenCalledWith(text, tab?.id, false, { limit: PREVIEW_PAGE_SIZE }));

    // A second click while that tab is unedited focuses it and asks the server for nothing.
    act(() => result.current.handleTableClick(["u1", "coil"], executeFn));
    expect(writer).toHaveBeenCalledTimes(1);
    expect(result.current.tabs).toHaveLength(2);
    expect(mockToastError).not.toHaveBeenCalled();
  });

  test("a second click while the first request is in flight asks nothing and opens one tab", async () => {
    const planted = requestEngine();
    const { writer, pending } = pendingWriter();
    const executeFn = mock(() => {});
    const text = `walk ${crypto.randomUUID()}`;
    const { result } = renderHook(
      () =>
        useTabManager({
          activeConnection: makeConnection({ type: planted.engine.id as DatabaseConnection["type"] }),
          metadata: { capabilities: planted.capabilities },
          schema: [],
          writeServerRequest: writer,
        }),
      { catalog: planted.catalog },
    );

    act(() => result.current.handleTableClick(["u1", "coil"], executeFn));
    act(() => result.current.handleTableClick(["u1", "coil"], executeFn));
    expect(writer).toHaveBeenCalledTimes(1);
    await act(async () => {
      pending[0]?.resolve(text);
      await pending[0]?.promise;
    });
    expect(result.current.tabs.slice(1).map((tab) => tab.query)).toEqual([text]);
    await waitFor(() => expect(executeFn).toHaveBeenCalledTimes(1));
    await settle();
    expect(executeFn).toHaveBeenCalledTimes(1);
  });

  test("a click after a refused request asks the server again", async () => {
    const planted = requestEngine();
    const { writer, pending } = pendingWriter();
    const executeFn = mock(() => {});
    const { result } = renderHook(
      () =>
        useTabManager({
          activeConnection: makeConnection({ type: planted.engine.id as DatabaseConnection["type"] }),
          metadata: { capabilities: planted.capabilities },
          schema: [],
          writeServerRequest: writer,
        }),
      { catalog: planted.catalog },
    );

    act(() => result.current.handleTableClick(["u1", "coil"], executeFn));
    await act(async () => {
      pending[0]?.reject(new Error(`refused ${crypto.randomUUID()}`));
      await pending[0]?.promise.catch(() => undefined);
    });
    act(() => result.current.handleTableClick(["u1", "coil"], executeFn));
    expect(writer).toHaveBeenCalledTimes(2);
  });

  test("Generate Query on such an engine opens an unrun tab with the text the server wrote", async () => {
    const planted = requestEngine();
    const { writer, pending } = pendingWriter();
    const text = `{\n  "read": ["${crypto.randomUUID()}"]\n}`;
    const { result } = renderHook(
      () =>
        useTabManager({
          activeConnection: makeConnection({ type: planted.engine.id as DatabaseConnection["type"] }),
          metadata: { capabilities: planted.capabilities },
          schema: [],
          writeServerRequest: writer,
        }),
      { catalog: planted.catalog },
    );

    act(() => result.current.handleGenerateSelect(["u1", "coil"]));
    expect(writer.mock.calls).toEqual([["select", ["u1", "coil"], [], NO_KEY]]);
    await act(async () => {
      pending[0]?.resolve(text);
      await pending[0]?.promise;
    });
    expect(result.current.tabs.slice(1).map((tab) => [tab.name, tab.query, tab.isExecuting])).toEqual([
      ["Query: coil", text, false],
    ]);
  });

  /** A schema entry for `["u1", name]` holding two columns, each with more members than a request reads. */
  function entryOf(name: string): DetailedObject {
    return {
      name,
      kind: "table",
      path: ["u1", name],
      columns: [
        { name: `v${name}`, type: "Vector(3)", nullable: true, isPrimary: false, provenance: "sampled" },
        { name: "id", type: "text", nullable: false, isPrimary: true },
      ],
      indexes: [],
    };
  }

  test("Generate Query hands a package's request function the columns the tree holds", async () => {
    const planted = requestEngine();
    const { writer, pending } = pendingWriter();
    const marker = crypto.randomUUID();
    const entry = entryOf(marker);
    const { result } = renderHook(
      () =>
        useTabManager({
          activeConnection: makeConnection({ type: planted.engine.id as DatabaseConnection["type"] }),
          metadata: { capabilities: planted.capabilities },
          schema: [entry],
          writeServerRequest: writer,
        }),
      { catalog: planted.catalog },
    );

    act(() => result.current.handleGenerateSelect(["u1", marker]));
    expect(writer.mock.calls).toEqual([["select", ["u1", marker], entry.columns, NO_KEY]]);
    await act(async () => {
      pending[0]?.resolve(`walk ${marker}`);
      await pending[0]?.promise;
    });
  });

  test("a tree click hands the server writer the object's columns, the key browser's override, or none", async () => {
    const planted = requestEngine();
    const { writer, pending } = pendingWriter();
    const executeFn = mock(() => {});
    const marker = crypto.randomUUID();
    const entry = entryOf(marker);
    const override = [{ name: "type", type: `hash${marker}`, nullable: false, isPrimary: false }];
    const { result } = renderHook(
      () =>
        useTabManager({
          activeConnection: makeConnection({ type: planted.engine.id as DatabaseConnection["type"] }),
          metadata: { capabilities: planted.capabilities },
          schema: [entry],
          writeServerRequest: writer,
        }),
      { catalog: planted.catalog },
    );

    act(() => result.current.handleTableClick(["u1", marker], executeFn));
    act(() => result.current.handleTableClick(["u1", "unheld"], executeFn));
    act(() => result.current.handleTableClick(["u1", "key"], executeFn, override, 0, true));
    // A key the key browser opens is asked for twice, as a key and as the tree's object, to read whether the mark
    // changes the text.
    expect(writer.mock.calls).toEqual([
      ["table", ["u1", marker], entry.columns, NO_KEY],
      ["table", ["u1", "unheld"], [], NO_KEY],
      ["table", ["u1", "key"], override, { namesKey: true }],
      ["table", ["u1", "key"], override, NO_KEY],
    ]);
    await act(async () => {
      for (const next of pending) next.reject(new Error("refused"));
      await Promise.all(pending.map((next) => next.promise.catch(() => undefined)));
    });
  });

  test("a tree click and Generate Query on a server-written engine state the object's readable pieces, and never the connection's mode", async () => {
    const planted = requestEngine();
    const { writer, pending } = pendingWriter();
    const executeFn = mock(() => {});
    const marker = crypto.randomUUID();
    const readRanges = [{ prefix: `${marker}/a/` }, { start: `${marker}/b`, end: `${marker}/c` }];
    const pieced: DetailedObject = { ...entryOf(`p${marker}`), readRanges };
    const none: DetailedObject = { ...entryOf(`n${marker}`), readRanges: [] };
    const whole = entryOf(`w${marker}`);
    const { result } = renderHook(
      () =>
        useTabManager({
          // A read-only connection: its mode is the server's to read, so no scope the browser states carries it.
          activeConnection: makeConnection({ type: planted.engine.id as DatabaseConnection["type"], readOnly: true }),
          metadata: { capabilities: planted.capabilities },
          schema: [pieced, none, whole],
          writeServerRequest: writer,
        }),
      { catalog: planted.catalog },
    );

    for (const entry of [pieced, none, whole]) {
      act(() => result.current.handleTableClick(entry.path, executeFn));
      act(() => result.current.handleGenerateSelect(entry.path));
    }
    const scopes = writer.mock.calls.map((call) => [call[0], call[1].at(-1), call[3]]);
    expect(scopes).toEqual([
      ["table", `p${marker}`, { namesKey: false, readRanges }],
      ["select", `p${marker}`, { namesKey: false, readRanges }],
      ["table", `n${marker}`, { namesKey: false, readRanges: [] }],
      ["select", `n${marker}`, { namesKey: false, readRanges: [] }],
      ["table", `w${marker}`, NO_KEY],
      ["select", `w${marker}`, NO_KEY],
    ]);
    // An entry the tree listed no pieces for states no such member, and no scope states the mode.
    expect(writer.mock.calls.map((call) => Object.keys(call[3]))).toEqual([
      ["namesKey", "readRanges"],
      ["namesKey", "readRanges"],
      ["namesKey", "readRanges"],
      ["namesKey", "readRanges"],
      ["namesKey"],
      ["namesKey"],
    ]);
    await act(async () => {
      for (const next of pending) next.reject(new Error("refused"));
      await Promise.all(pending.map((next) => next.promise.catch(() => undefined)));
    });
  });

  test("a key opened on a server-written engine states the same pieces on both asks", async () => {
    const planted = requestEngine();
    const { writer, pending } = pendingWriter();
    const executeFn = mock(() => {});
    const marker = crypto.randomUUID();
    const readRanges = [{ key: `${marker}:*` }];
    const entry: DetailedObject = { ...entryOf(`${marker}:*`), path: ["0", `${marker}:*`], readRanges };
    const { result } = renderHook(
      () =>
        useTabManager({
          activeConnection: makeConnection({ type: planted.engine.id as DatabaseConnection["type"] }),
          metadata: { capabilities: planted.capabilities },
          schema: [entry],
          writeServerRequest: writer,
        }),
      { catalog: planted.catalog },
    );

    act(() => result.current.handleTableClick(entry.path, executeFn, [], undefined, true));
    expect(writer.mock.calls.map((call) => call[3])).toEqual([
      { namesKey: true, readRanges },
      { namesKey: false, readRanges },
    ]);
    await act(async () => {
      for (const next of pending) next.reject(new Error("refused"));
      await Promise.all(pending.map((next) => next.promise.catch(() => undefined)));
    });
  });

  /**
   * A writer double that answers at once: for a path ending in a key named like a prefix group (`*`), a read of the key
   * where the scope names one and a scan of the group otherwise; for any other path, one text whatever the scope.
   */
  function scopedWriter() {
    return mock<ServerRequestWriter>((_form, path, _columns, scope) => {
      const name = path[path.length - 1] ?? "";
      if (!name.endsWith("*")) return Promise.resolve(`read ${name}`);
      return Promise.resolve(scope.namesKey ? `read ${name}` : `scan ${name}`);
    });
  }

  test("a key the key browser opens on a server-written engine is marked only where the mark changes the text the server wrote", async () => {
    const planted = requestEngine();
    const writer = scopedWriter();
    const executeFn = mock(() => {});
    const plain = `plain${crypto.randomUUID()}`;
    const { result } = renderHook(
      () =>
        useTabManager({
          activeConnection: makeConnection({ type: planted.engine.id as DatabaseConnection["type"] }),
          metadata: { capabilities: planted.capabilities },
          schema: [],
          writeServerRequest: writer,
        }),
      { catalog: planted.catalog },
    );

    // The tree's tab of a plain key, then the key browser's activation of the same key: one text, so one tab, unmarked.
    act(() => result.current.handleTableClick(["0", plain], executeFn));
    await waitFor(() => expect(result.current.tabs).toHaveLength(2));
    act(() => result.current.handleTableClick(["0", plain], executeFn, [], undefined, true));
    await waitFor(() => expect(writer).toHaveBeenCalledTimes(3));
    await settle();
    expect(result.current.tabs).toHaveLength(2);
    expect(result.current.tabs[1]?.origin?.namesKey).toBeUndefined();
    expect(writer.mock.calls.map((call) => call[3])).toEqual([NO_KEY, { namesKey: true }, NO_KEY]);

    // A key named like a group: the mark changes the text, so the key's tab is its own, marked, and runs the key's read.
    act(() => result.current.handleTableClick(["0", "cache:*"], executeFn, [], undefined, true));
    await waitFor(() => expect(result.current.tabs).toHaveLength(3));
    const keyTab = result.current.tabs[2];
    expect([keyTab?.query, keyTab?.origin?.namesKey, keyTab?.origin?.query]).toEqual([
      "read cache:*",
      true,
      "read cache:*",
    ]);
    expect(result.current.activeTabId).toBe(keyTab?.id);
    await waitFor(() =>
      expect(executeFn).toHaveBeenCalledWith("read cache:*", keyTab?.id, false, { limit: PREVIEW_PAGE_SIZE }),
    );
    expect(mockToastError).not.toHaveBeenCalled();
  });

  test("a marked key's tab is focused by a second activation and never captured by the group's", async () => {
    const planted = requestEngine();
    const writer = scopedWriter();
    const executeFn = mock(() => {});
    const { result } = renderHook(
      () =>
        useTabManager({
          activeConnection: makeConnection({ type: planted.engine.id as DatabaseConnection["type"] }),
          metadata: { capabilities: planted.capabilities },
          schema: [],
          writeServerRequest: writer,
        }),
      { catalog: planted.catalog },
    );

    act(() => result.current.handleTableClick(["0", "cache:*"], executeFn, [], undefined, true));
    await waitFor(() => expect(result.current.tabs).toHaveLength(2));
    const keyTab = result.current.tabs[1];
    await waitFor(() => expect(executeFn).toHaveBeenCalledTimes(1));

    // The tree's group activation is a tab of its own, never the key's.
    act(() => result.current.handleTableClick(["0", "cache:*"], executeFn));
    await waitFor(() => expect(result.current.tabs).toHaveLength(3));
    const groupTab = result.current.tabs[2];
    expect([groupTab?.query, groupTab?.origin?.namesKey]).toEqual(["scan cache:*", undefined]);
    await waitFor(() => expect(executeFn).toHaveBeenCalledTimes(2));

    // A second key activation focuses the key's tab and runs nothing; a second group activation focuses the group's.
    act(() => result.current.handleTableClick(["0", "cache:*"], executeFn, [], undefined, true));
    await waitFor(() => expect(result.current.activeTabId).toBe(keyTab?.id));
    act(() => result.current.handleTableClick(["0", "cache:*"], executeFn));
    expect(result.current.activeTabId).toBe(groupTab?.id);
    await settle();
    expect(result.current.tabs).toHaveLength(3);
    expect(executeFn).toHaveBeenCalledTimes(2);
  });

  test("a refused server request opens nothing and says why", async () => {
    const planted = requestEngine();
    const { writer, pending } = pendingWriter();
    const executeFn = mock(() => {});
    const sentence = `refused ${crypto.randomUUID()}`;
    const { result } = renderHook(
      () =>
        useTabManager({
          activeConnection: makeConnection({ type: planted.engine.id as DatabaseConnection["type"] }),
          metadata: { capabilities: planted.capabilities },
          schema: [],
          writeServerRequest: writer,
        }),
      { catalog: planted.catalog },
    );

    act(() => result.current.handleTableClick(["u1", "coil"], executeFn));
    act(() => result.current.handleGenerateSelect(["u1", "coil"]));
    await act(async () => {
      for (const call of pending) call.reject(new Error(sentence));
      await Promise.all(pending.map((call) => call.promise.catch(() => undefined)));
    });
    expect(result.current.tabs).toHaveLength(1);
    expect(mockToastError.mock.calls.map((call) => (call as unknown[])[0])).toEqual([sentence, sentence]);
    await settle();
    expect(executeFn).not.toHaveBeenCalled();
  });

  test("an answer the server wrote after the active connection changed opens nothing", async () => {
    const planted = requestEngine();
    const { writer, pending } = pendingWriter();
    const executeFn = mock(() => {});
    const type = planted.engine.id as DatabaseConnection["type"];
    const { result, rerender } = renderHook(
      ({ connectionId }: { connectionId: string }) =>
        useTabManager({
          activeConnection: makeConnection({ id: connectionId, type }),
          metadata: { capabilities: planted.capabilities },
          schema: [],
          writeServerRequest: writer,
        }),
      { catalog: planted.catalog, initialProps: { connectionId: "conn-a" } },
    );

    act(() => result.current.handleTableClick(["u1", "coil"], executeFn));
    rerender({ connectionId: "conn-b" });
    await act(async () => {
      pending[0]?.resolve("walk coil");
      await pending[0]?.promise;
    });
    expect(result.current.tabs).toHaveLength(1);
    await settle();
    expect(executeFn).not.toHaveBeenCalled();
  });

  test("a shell that hands no server writer refuses the click and Generate Query in a fixed sentence", async () => {
    const planted = requestEngine();
    const executeFn = mock(() => {});
    const { result } = renderHook(
      () =>
        useTabManager({
          activeConnection: makeConnection({ type: planted.engine.id as DatabaseConnection["type"] }),
          metadata: { capabilities: planted.capabilities },
          schema: [],
        }),
      { catalog: planted.catalog },
    );

    act(() => result.current.handleTableClick(["u1", "coil"], executeFn));
    act(() => result.current.handleGenerateSelect(["u1", "coil"]));
    expect(result.current.tabs).toHaveLength(1);
    expect(mockToastError.mock.calls.map((call) => (call as unknown[])[0])).toEqual([
      SERVER_REQUEST_UNAVAILABLE_SENTENCE,
      SERVER_REQUEST_UNAVAILABLE_SENTENCE,
    ]);
    await settle();
    expect(executeFn).not.toHaveBeenCalled();
  });

  test("an engine whose requests are written in the browser writes them there and calls no server writer", async () => {
    const templated = plantedEditorEngine();
    const executeFn = mock(() => {});
    const { writer } = pendingWriter();
    const { result } = renderHook(
      () =>
        useTabManager({
          activeConnection: makeConnection({ type: templated.engine.id as DatabaseConnection["type"] }),
          metadata: { capabilities: templated.capabilities },
          schema: [],
          writeServerRequest: writer,
        }),
      { catalog: templated.catalog },
    );
    act(() => result.current.handleTableClick(["c0", "orders"], executeFn));
    act(() => result.current.handleGenerateSelect(["c0", "orders"]));
    expect(result.current.tabs.slice(1).map((tab) => tab.query)).toEqual([
      generateTableQuery(["c0", "orders"], templated.engine, templated.capabilities, []),
      generateSelectQuery(["c0", "orders"], [], templated.engine, templated.capabilities),
    ]);
    expect(writer).not.toHaveBeenCalled();
    await waitFor(() => expect(executeFn).toHaveBeenCalledTimes(1));
  });

  /**
   * The planted engine declaring `PLANTED_ROW_ACTION_MODEL`'s row actions, its row names the three request functions;
   * its functions are never called in the browser.
   */
  function rowActionEngine() {
    const browser = () => {
      throw new Error("a package's function ran in the browser");
    };
    return plantedEditorEngine({
      model: PLANTED_ROW_ACTION_MODEL,
      requests: { table: browser, select: browser, rowAction: browser },
    });
  }

  /** A row action writer double whose every call answers a promise the case resolves or rejects. */
  function pendingRowActionWriter() {
    const pending: PromiseWithResolvers<string>[] = [];
    const writer = mock<ServerRowActionWriter>(() => {
      const next = Promise.withResolvers<string>();
      pending.push(next);
      return next.promise;
    });
    return { writer, pending };
  }

  /** A row of the planted model's kind that declares row actions. */
  const widget: DatabaseObject = { path: ["shelf", "widget-1"], name: "widget-1", kind: "widgets" };

  /** The tab manager on a connection of `planted`'s engine, handed `writeServerRowAction`. */
  function mountRowActions(
    planted: ReturnType<typeof rowActionEngine>,
    writeServerRowAction: ServerRowActionWriter | undefined,
  ) {
    return renderHook(
      ({ connectionId }: { connectionId: string }) =>
        useTabManager({
          activeConnection: makeConnection({ id: connectionId, type: planted.engine.id as DatabaseConnection["type"] }),
          metadata: { capabilities: planted.capabilities },
          schema: [],
          writeServerRowAction,
        }),
      { catalog: planted.catalog, initialProps: { connectionId: "conn-a" } },
    );
  }

  test("a package engine's row action opens the request its package writes", async () => {
    const planted = rowActionEngine();
    const { writer, pending } = pendingRowActionWriter();
    const executeFn = mock(() => {});
    const text = `inspect ${crypto.randomUUID()}`;
    const { result } = mountRowActions(planted, writer);

    act(() => result.current.runRowAction(widget, "inspect", executeFn));
    expect(writer.mock.calls).toEqual([[["shelf", "widget-1"], { id: "inspect", kind: "widgets" }]]);
    expect(result.current.tabs).toHaveLength(1);
    await act(async () => {
      pending[0]?.resolve(text);
      await pending[0]?.promise;
    });
    const tab = result.current.tabs[1];
    expect(tab).toMatchObject({ name: "Inspect: widget-1", query: text, isExecuting: false });
    expect<string | undefined>(tab?.type).toBe(planted.engine.client.editor.tabType);
    // A menu press records no origin, so no later activation focuses its tab.
    expect(tab?.origin).toBeUndefined();
    expect(result.current.activeTabId).toBe(tab?.id);
    await waitFor(() => expect(executeFn).toHaveBeenCalledWith(text, tab?.id, false, { limit: PREVIEW_PAGE_SIZE }));

    // Each menu press asks again and opens its own tab, as the browser path does; an undeclared id still raises.
    act(() => result.current.runRowAction(widget, "inspect", executeFn));
    expect(writer).toHaveBeenCalledTimes(2);
    expect(() => result.current.runRowAction(widget, "undeclared", executeFn)).toThrow(
      'no row action "undeclared" is declared for the kind "widgets"',
    );
    expect(writer).toHaveBeenCalledTimes(2);
    await act(async () => {
      pending[1]?.resolve(text);
      await pending[1]?.promise;
    });
    expect(result.current.tabs.map((each) => each.name)).toEqual(["Query 1", "Inspect: widget-1", "Inspect: widget-1"]);
    expect(mockToastError).not.toHaveBeenCalled();
  });

  test("a package engine's row activation opens the written request once, focuses that tab after, and asks nothing while the first request is in flight", async () => {
    const planted = rowActionEngine();
    const { writer, pending } = pendingRowActionWriter();
    const executeFn = mock(() => {});
    const text = `trace ${crypto.randomUUID()}`;
    const { result } = mountRowActions(planted, writer);

    act(() => result.current.activateRowAction(widget, "trace", executeFn));
    act(() => result.current.activateRowAction(widget, "trace", executeFn));
    expect(writer.mock.calls).toEqual([[["shelf", "widget-1"], { id: "trace", kind: "widgets" }]]);
    await act(async () => {
      pending[0]?.resolve(text);
      await pending[0]?.promise;
    });
    const tab = result.current.tabs[1];
    expect(result.current.tabs).toHaveLength(2);
    expect(tab).toMatchObject({
      name: "Trace: widget-1",
      query: text,
      origin: { path: ["shelf", "widget-1"], connectionId: "conn-a", query: text, rowAction: "trace" },
    });
    await waitFor(() => expect(executeFn).toHaveBeenCalledTimes(1));

    // Activated again once its tab is open, the tab is focused and the server is not asked.
    act(() => result.current.setActiveTabId("default"));
    act(() => result.current.activateRowAction(widget, "trace", executeFn));
    expect(writer).toHaveBeenCalledTimes(1);
    expect(result.current.activeTabId).toBe(tab?.id);
    expect(result.current.tabs).toHaveLength(2);
    await settle();
    expect(executeFn).toHaveBeenCalledTimes(1);
  });

  test("a refused row action request opens nothing and says why", async () => {
    const planted = rowActionEngine();
    const { writer, pending } = pendingRowActionWriter();
    const executeFn = mock(() => {});
    const sentence = `refused ${crypto.randomUUID()}`;
    const { result } = mountRowActions(planted, writer);

    act(() => result.current.runRowAction(widget, "inspect", executeFn));
    act(() => result.current.activateRowAction(widget, "trace", executeFn));
    await act(async () => {
      for (const call of pending) call.reject(new Error(sentence));
      await Promise.all(pending.map((call) => call.promise.catch(() => undefined)));
    });
    expect(result.current.tabs).toHaveLength(1);
    expect(mockToastError.mock.calls.map((call) => (call as unknown[])[0])).toEqual([sentence, sentence]);
    // The refused activation left nothing in flight: activating again asks again.
    act(() => result.current.activateRowAction(widget, "trace", executeFn));
    expect(writer).toHaveBeenCalledTimes(3);
    await settle();
    expect(executeFn).not.toHaveBeenCalled();
  });

  test("a row action answer written after the active connection changed opens nothing", async () => {
    const planted = rowActionEngine();
    const { writer, pending } = pendingRowActionWriter();
    const executeFn = mock(() => {});
    const { result, rerender } = mountRowActions(planted, writer);

    act(() => result.current.runRowAction(widget, "inspect", executeFn));
    act(() => result.current.activateRowAction(widget, "trace", executeFn));
    rerender({ connectionId: "conn-b" });
    await act(async () => {
      for (const call of pending) call.resolve("inspect widget-1");
      await Promise.all(pending.map((call) => call.promise));
    });
    expect(result.current.tabs).toHaveLength(1);
    await settle();
    expect(executeFn).not.toHaveBeenCalled();
  });

  test("a shell that hands no row action writer refuses a package engine's row action in the fixed sentence", async () => {
    const planted = rowActionEngine();
    const executeFn = mock(() => {});
    const { result } = mountRowActions(planted, undefined);

    act(() => result.current.runRowAction(widget, "inspect", executeFn));
    act(() => result.current.activateRowAction(widget, "trace", executeFn));
    expect(result.current.tabs).toHaveLength(1);
    expect(mockToastError.mock.calls.map((call) => (call as unknown[])[0])).toEqual([
      SERVER_REQUEST_UNAVAILABLE_SENTENCE,
      SERVER_REQUEST_UNAVAILABLE_SENTENCE,
    ]);
    await settle();
    expect(executeFn).not.toHaveBeenCalled();
  });

  test("an engine whose requests are written in the browser writes its row action there and asks no row action writer", async () => {
    const templated = plantedEditorEngine();
    const { writer } = pendingRowActionWriter();
    const executeFn = mock(() => {});
    const capabilities = {
      ...templated.capabilities,
      rowActions: [{ id: "inspect", label: "Inspect", kinds: ["widgets"] }],
    };
    const { result } = renderHook(
      () =>
        useTabManager({
          activeConnection: makeConnection({ type: templated.engine.id as DatabaseConnection["type"] }),
          metadata: { capabilities },
          schema: [],
          generateRowAction: (path, actionId, _engine, _capabilities, scope) =>
            `${actionId} ${path.at(-1)} ${scope.kind}`,
          writeServerRowAction: writer,
        }),
      { catalog: templated.catalog },
    );

    act(() => result.current.runRowAction(widget, "inspect", executeFn));
    expect(result.current.tabs.slice(1).map((tab) => [tab.name, tab.query])).toEqual([
      ["Inspect: widget-1", "inspect widget-1 widgets"],
    ]);
    expect(writer).not.toHaveBeenCalled();
    await waitFor(() => expect(executeFn).toHaveBeenCalledTimes(1));
  });
});
