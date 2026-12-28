import "../setup-dom";

import { describe, test, expect, mock, beforeEach } from "bun:test";
import { createElement, Suspense, use, useEffect, useLayoutEffect, useState, type ReactNode } from "react";
import { act, cleanup, waitFor } from "@testing-library/react";
import { defaultClientCatalog, renderHookWithEngineCatalog as renderHook } from "../helpers/engine-catalog";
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
import { useStableCallback } from "@/hooks/use-stable-callback";
import { holdWorkspaceOwner } from "@/lib/config/base-path";
import type { ColumnSchema, DatabaseConnection, QueryTab } from "@/lib/types";

type QueryTabType = QueryTab["type"];
import type { DetailedObject } from "@/lib/db/detailed-object";
import type { DatabaseObject, ObjectSourceDocument } from "@/lib/db/types";
import type { ProviderMetadata } from "@/hooks/use-provider-metadata";
import { DIALECT_GENERATORS_REFUSED_SENTENCE } from "@/lib/db/query-generators";
import { writtenRequest } from "@/lib/db/query-generators/request-template";
import { offersCountQuery } from "@/lib/db/types";
import { plantedSqlEngines } from "../helpers/generator-engine";
import { withSqlStatements } from "../helpers/package-catalog";
import { plantedSqlEngine } from "../helpers/planted-sql-engine";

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
    const blank = [{ id: result.current.activeTabId, name: "Query 1", query: "", type: "sql" }];
    expect(result.current.tabs).toMatchObject(blank);
    expect(mockToastDismiss).toHaveBeenCalledWith("closed-a-1");

    act(() => {
      options.action.onClick();
    });
    expect(result.current.tabs).toMatchObject(blank);

    await new Promise((r) => setTimeout(r, 700));
    const parsedB = JSON.parse(localStorage.getItem("libredb_workspace_tabs_v1:conn-b")!) as { tabs: unknown[] };
    expect(parsedB.tabs).toEqual(blank);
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
          expect(localStorage.getItem("libredb_workspace_tabs_v1")).not.toBeNull();
        },
        { timeout: 2000 },
      );

      localStorage.removeItem("libredb_workspace_tabs_v1");
      localStorage.setItem("libredb_workspace_owner", "bob@libredb.org");
      act(() => {
        result.current.addTab();
      });
      await new Promise((r) => setTimeout(r, 700));

      expect(localStorage.getItem("libredb_workspace_tabs_v1")).toBeNull();
    } finally {
      holdWorkspaceOwner(null);
      localStorage.removeItem("libredb_workspace_owner");
    }
  });

  test("load: empty storage with persistWorkspace is one blank tab", async () => {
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
      expect(result.current.tabs).toMatchObject([{ name: "Query 1", query: "" }]);
      expect(result.current.activeTabId).toBe(result.current.tabs[0].id);
    });
  });

  test("load: corrupted JSON falls back to one blank tab", async () => {
    localStorage.setItem("libredb_workspace_tabs_v1", "<<<INVALID JSON>>>");

    const { result } = renderHook(() =>
      useTabManager({
        activeConnection: null,
        metadata: null,
        schema: [],
        persistWorkspace: true,
      }),
    );

    await waitFor(() => {
      expect(result.current.tabs).toMatchObject([{ name: "Query 1", query: "" }]);
      expect(result.current.activeTabId).toBe(result.current.tabs[0].id);
    });
  });

  test("load: empty tabs array falls back to one blank tab", async () => {
    localStorage.setItem("libredb_workspace_tabs_v1", JSON.stringify({ activeTabId: "x", tabs: [] }));

    const { result } = renderHook(() =>
      useTabManager({
        activeConnection: null,
        metadata: null,
        schema: [],
        persistWorkspace: true,
      }),
    );

    await waitFor(() => {
      expect(result.current.tabs).toMatchObject([{ name: "Query 1", query: "" }]);
    });
  });

  test("load — stored activeTabId not in tabs falls back to first tab", async () => {
    localStorage.setItem(
      "libredb_workspace_tabs_v1",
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
      expect(result.current.currentTab.name).toBe("A");
      expect(result.current.activeTabId).toBe(result.current.currentTab.id);
    });
  });

  test("restores tabs and active tab from workspace storage", async () => {
    localStorage.setItem(
      "libredb_workspace_tabs_v1",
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
      expect(result.current.activeTabId).toBe(result.current.tabs[1].id);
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

    // Wait for load to set a blank tab for B
    await waitFor(() => {
      expect(result.current.tabs).toMatchObject([{ name: "Query 1", query: "" }]);
    });

    // Wait for any potential debounced saves to flush
    await new Promise((r) => setTimeout(r, 700));

    // Connection B's storage should only have the blank tab, not A's tabs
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

  // The tabs are written once the typing has paused for half a second, and a connection or the page can be left sooner.
  describe("what was typed within the last half second", () => {
    const key = (id: string) => `libredb_workspace_tabs_v1:${id}`;
    const storedTexts = (id: string) => {
      const raw = localStorage.getItem(key(id));
      return raw === null ? null : (JSON.parse(raw) as { tabs: QueryTab[] }).tabs.map((tab) => tab.query);
    };
    const pageOn = (connection: string | null, persistWorkspace = true) =>
      renderHook(
        ({ id }) =>
          useTabManager({
            activeConnection: id === null ? null : makeConnection({ id }),
            metadata: null,
            schema: [],
            persistWorkspace,
          }),
        { initialProps: { id: connection } },
      );
    const typedOnA = () => {
      const page = pageOn("conn-a");
      act(() => page.result.current.updateCurrentTab({ query: "SELECT 42" }));
      expect(storedTexts("conn-a")).toBeNull();
      return page;
    };
    /** What `work` answers while the browser refuses each call of `method` of its storage. */
    const whileRefused = <T>(method: "getItem" | "setItem", work: () => T): T => {
      const own = localStorage[method];
      localStorage[method] = () => {
        throw new DOMException("refused", method === "setItem" ? "QuotaExceededError" : "SecurityError");
      };
      try {
        return work();
      } finally {
        Object.assign(localStorage, { [method]: own });
      }
    };
    /** A page on connection A whose tabs are stored, as `SELECT 1`. */
    const storedOnA = async () => {
      const page = pageOn("conn-a");
      act(() => page.result.current.updateCurrentTab({ query: "SELECT 1" }));
      await waitFor(() => expect(storedTexts("conn-a")).toEqual(["SELECT 1"]), { timeout: 2000 });
      return page;
    };

    test("is there when the connection is opened again", () => {
      const { result, rerender } = typedOnA();
      rerender({ id: "conn-b" });
      expect(result.current.tabs.map((tab) => tab.query)).toEqual([""]);
      rerender({ id: "conn-a" });
      expect(result.current.tabs.map((tab) => tab.query)).toEqual(["SELECT 42"]);
      // Nothing was typed on the other one, so nothing is written over what another browser tab may have stored of it.
      expect(storedTexts("conn-b")).toBeNull();
    });

    test("is stored when the page is closed or loaded again", () => {
      typedOnA();
      window.dispatchEvent(new Event("pagehide"));
      expect(storedTexts("conn-a")).toEqual(["SELECT 42"]);
    });

    test("is stored when another page of the application takes this one's place", () => {
      typedOnA().unmount();
      expect(storedTexts("conn-a")).toEqual(["SELECT 42"]);
    });

    test("is stored when it is the tab in front that changed", async () => {
      const { result, rerender } = await storedOnA();
      act(() => result.current.addTab());
      await waitFor(() => expect(storedTexts("conn-a")).toEqual(["SELECT 1", ""]), { timeout: 2000 });
      const [first] = result.current.tabs;
      act(() => result.current.setActiveTabId(first.id));
      rerender({ id: "conn-b" });
      rerender({ id: "conn-a" });
      expect(result.current.currentTab.query).toBe("SELECT 1");
    });

    // A deletion and a sign-out remove what is stored first, and the page leaves the connection after that.
    test.each<[string, (page: Awaited<ReturnType<typeof storedOnA>>) => void]>([
      ["another connection is opened", ({ rerender }) => rerender({ id: "conn-b" })],
      ["no connection is left", ({ rerender }) => rerender({ id: null })],
      ["the page is closed", () => void window.dispatchEvent(new Event("pagehide"))],
      ["another page takes its place", ({ unmount }) => unmount()],
    ])("does not come back once the stored tabs were removed, when %s", async (_how, leave) => {
      const page = await storedOnA();
      act(() => page.result.current.updateCurrentTab({ query: "SELECT 42" }));
      localStorage.removeItem(key("conn-a"));
      leave(page);
      expect(storedTexts("conn-a")).toBeNull();
    });

    test("does not come back when the page had only read the tabs that were removed", async () => {
      (await storedOnA()).unmount();
      const { result, rerender } = pageOn("conn-a");
      act(() => result.current.updateCurrentTab({ query: "SELECT 42" }));
      localStorage.removeItem(key("conn-a"));
      rerender({ id: "conn-b" });
      expect(storedTexts("conn-a")).toBeNull();
    });

    test("does not come back when it was typed before the connection opened, and stored with it", () => {
      const { result, rerender } = pageOn(null);
      act(() => result.current.updateCurrentTab({ query: "SELECT 42" }));
      rerender({ id: "conn-a" });
      expect(storedTexts("conn-a")).toEqual(["SELECT 42"]);
      localStorage.removeItem(key("conn-a"));
      rerender({ id: "conn-b" });
      expect(storedTexts("conn-a")).toBeNull();
    });

    test("does not come back when it reaches the page together with the removal", async () => {
      const { result, rerender } = await storedOnA();
      act(() => {
        result.current.updateCurrentTab({ query: "SELECT 42" });
        localStorage.removeItem(key("conn-a"));
        rerender({ id: "conn-b" });
      });
      expect(storedTexts("conn-a")).toBeNull();
    });

    test("is all that is stored: an answer writes nothing over what another browser tab stored since", async () => {
      const { result, rerender } = await storedOnA();
      const elsewhere = localStorage.getItem(key("conn-a"))!.replace("SELECT 1", "SELECT 2");
      localStorage.setItem(key("conn-a"), elsewhere);
      act(() => result.current.updateCurrentTab({ isExecuting: true }));
      rerender({ id: "conn-b" });
      expect(localStorage.getItem(key("conn-a"))).toBe(elsewhere);
    });

    test("is not stored by a page that keeps no tabs", () => {
      const { result, unmount } = pageOn("conn-a", false);
      act(() => result.current.updateCurrentTab({ query: "SELECT 42" }));
      const before = Object.keys(localStorage);
      unmount();
      expect(Object.keys(localStorage)).toEqual(before);
    });

    test("is not written once another tab hands the copy to a different account", () => {
      holdWorkspaceOwner("ana@libredb.org");
      localStorage.setItem("libredb_workspace_owner", "ana@libredb.org");
      try {
        const { rerender } = typedOnA();
        localStorage.setItem("libredb_workspace_owner", "bob@libredb.org");
        rerender({ id: "conn-b" });
        expect(storedTexts("conn-a")).toBeNull();
      } finally {
        holdWorkspaceOwner(null);
        localStorage.removeItem("libredb_workspace_owner");
      }
    });

    test("does not hold the next connection back when the browser refuses to store it", () => {
      const { result, rerender } = typedOnA();
      whileRefused("setItem", () => rerender({ id: "conn-b" }));
      expect(result.current.tabs.map((tab) => tab.query)).toEqual([""]);
      expect(storedTexts("conn-a")).toBeNull();
    });

    test("is stored as the connection is left when the browser refused to store it as that one opened", () => {
      const { result, rerender } = pageOn(null);
      act(() => result.current.updateCurrentTab({ query: "SELECT 42" }));
      whileRefused("setItem", () => rerender({ id: "conn-a" }));
      expect(storedTexts("conn-a")).toBeNull();
      rerender({ id: "conn-b" });
      expect(storedTexts("conn-a")).toEqual(["SELECT 42"]);
    });

    test("is stored too on a page that could not read its storage as the connection opened, and began blank", async () => {
      (await storedOnA()).unmount();
      const { result, rerender } = whileRefused("getItem", () => pageOn("conn-a"));
      expect(result.current.tabs.map((tab) => tab.query)).toEqual([""]);
      act(() => result.current.updateCurrentTab({ query: "SELECT 42" }));
      rerender({ id: "conn-b" });
      expect(storedTexts("conn-a")).toEqual(["SELECT 42"]);
    });

    test("has nobody listen for it once Studio has left the screen", () => {
      const listeners = new Set<unknown>();
      const { addEventListener, removeEventListener } = window;
      window.addEventListener = ((type: string, listener: EventListener) => {
        if (type === "pagehide") listeners.add(listener);
        addEventListener.call(window, type, listener);
      }) as typeof addEventListener;
      window.removeEventListener = ((type: string, listener: EventListener) => {
        if (type === "pagehide") listeners.delete(listener);
        removeEventListener.call(window, type, listener);
      }) as typeof removeEventListener;
      try {
        const { unmount } = pageOn("conn-a");
        expect(listeners.size).toBe(1);
        unmount();
        expect(listeners.size).toBe(0);
      } finally {
        Object.assign(window, { addEventListener, removeEventListener });
      }
    });
  });

  // A run finds the tab for its answer by the id alone, and the editor keeps one undo history per id (#3880).
  describe("the first tab of a workspace", () => {
    const connection = (id: string) => makeConnection({ id });

    test("has an id no other connection's tab has, in every render, whatever was stored", () => {
      localStorage.setItem("libredb_workspace_tabs_v1:conn-broken", "<<<INVALID JSON>>>");
      localStorage.setItem("libredb_workspace_tabs_v1:conn-none", JSON.stringify({ activeTabId: "x", tabs: [] }));
      localStorage.setItem(
        "libredb_workspace_tabs_v1:conn-stored",
        JSON.stringify({
          activeTabId: "default",
          tabs: [{ id: "default", name: "Query 1", query: "SELECT stored", type: "sql" }],
        }),
      );
      const shown: { conn: string; query: string; tab: string }[] = [];
      const { result, rerender } = renderHook(
        ({ conn }) => {
          const manager = useTabManager({
            activeConnection: conn,
            metadata: null,
            schema: [],
            persistWorkspace: true,
          });
          shown.push({ conn: conn.id, query: manager.currentTab.query, tab: manager.currentTab.id });
          return manager;
        },
        { initialProps: { conn: connection("conn-first") } },
      );
      const first = result.current.currentTab.id;
      act(() => result.current.updateCurrentTab({ query: "SELECT first" }));
      expect(result.current.currentTab.id).toBe(first);

      const ids = [first];
      for (const id of ["conn-empty", "conn-broken", "conn-none", "conn-stored"]) {
        rerender({ conn: connection(id) });
        expect(result.current.activeTabId).toBe(result.current.currentTab.id);
        ids.push(result.current.currentTab.id);
      }
      expect(result.current.currentTab.query).toBe("SELECT stored");
      expect(new Set(ids).size).toBe(5);

      // The render right after a switch still holds the old tabs, under their old ids.
      const stale = shown.filter((render) => render.query === "SELECT first");
      expect(stale.some((render) => render.conn === "conn-empty")).toBe(true);
      expect(new Set(stale.map((render) => render.tab))).toEqual(new Set([first]));
    });

    test.each([
      ["nothing is stored", null],
      [
        "an earlier version stored it",
        JSON.stringify({ activeTabId: "default", tabs: [{ id: "default", query: "" }] }),
      ],
      ["the record cannot be read", "<<<INVALID JSON>>>"],
    ])("has the same id for whoever comes back at once, and in another browser tab, where %s", (_case, record) => {
      if (record !== null) localStorage.setItem("libredb_workspace_tabs_v1:conn-1", record);
      const page = () =>
        renderHook(
          ({ conn }) => useTabManager({ activeConnection: conn, metadata: null, schema: [], persistWorkspace: true }),
          { initialProps: { conn: connection("conn-1") } },
        );
      const { result, rerender } = page();
      const { id } = result.current.currentTab;
      rerender({ conn: connection("conn-2") });
      expect(result.current.currentTab.id).not.toBe(id);
      rerender({ conn: connection("conn-1") });
      expect(result.current.currentTab.id).toBe(id);
      expect(page().result.current.currentTab.id).toBe(id);
    });

    test("is in front again where an earlier version stored it behind another one", () => {
      localStorage.setItem(
        "libredb_workspace_tabs_v1:conn-1",
        JSON.stringify({
          activeTabId: "default",
          tabs: [
            { id: "own-2", name: "Report", query: "SELECT report", type: "sql" },
            { id: "default", name: "Query 1", query: "SELECT first", type: "sql" },
          ],
        }),
      );
      const { result } = renderHook(() =>
        useTabManager({ activeConnection: connection("conn-1"), metadata: null, schema: [], persistWorkspace: true }),
      );
      expect(result.current.currentTab.query).toBe("SELECT first");
      expect(result.current.activeTabId).toBe(result.current.currentTab.id);
    });

    test("stays on screen across a connection switch when workspaces are not kept", () => {
      const { result, rerender } = renderHook(
        ({ conn }) => useTabManager({ activeConnection: conn, metadata: null, schema: [], persistWorkspace: false }),
        { initialProps: { conn: connection("conn-1") } },
      );
      act(() => result.current.updateCurrentTab({ query: "SELECT kept" }));
      const { id } = result.current.currentTab;
      rerender({ conn: connection("conn-2") });
      expect(result.current.currentTab).toMatchObject({ id, query: "SELECT kept" });
    });
  });

  // ─── What is written before a connection is open ───

  describe("tabs written while no connection is open", () => {
    const recordKey = (id: string | null) => `libredb_workspace_tabs_v1${id === null ? "" : `:${id}`}`;
    const NO_CONNECTION = recordKey(null);
    const storedTabs = (key: string) =>
      (JSON.parse(localStorage.getItem(key) ?? "null") as { activeTabId: string; tabs: PersistedTab[] } | null) ?? null;
    type PersistedTab = { id: string; name: string; query: string; type: string };
    const store = (id: string | null, activeTabId: string, tabs: PersistedTab[]) =>
      localStorage.setItem(recordKey(id), JSON.stringify({ activeTabId, tabs }));
    const ownTabs: PersistedTab[] = [
      { id: "default", name: "Query 1", query: "SELECT own", type: "sql" },
      { id: "own-2", name: "Report", query: "SELECT report", type: "sql" },
    ];

    /** A page with no connection open yet; `open` opens one, or none again. */
    function pageWithoutConnection() {
      const { result, rerender } = renderHook(
        ({ id }: { id: string | null }) =>
          useTabManager({
            activeConnection: id === null ? null : makeConnection({ id }),
            metadata: null,
            schema: [],
            persistWorkspace: true,
          }),
        { initialProps: { id: null } as { id: string | null } },
      );
      return { result, open: (id: string | null) => rerender({ id }) };
    }
    const queries = (tabs: readonly { name: string; query: string }[]) => tabs.map(({ name, query }) => [name, query]);

    test("go along to a connection that has none of its own, under the ids they were written under", () => {
      store("conn-blank", "default", [{ id: "default", name: "Query 1", query: "", type: "sql" }]);
      for (const id of ["conn-new", "conn-blank"]) {
        const { result, open } = pageWithoutConnection();
        act(() => result.current.updateCurrentTab({ query: "SELECT 42" }));
        act(() => result.current.addTab());
        act(() => result.current.updateCurrentTab({ query: "SELECT 43" }));
        const written = result.current.tabs.map((tab) => tab.id);

        open(id);

        expect(queries(result.current.tabs)).toEqual([
          ["Query 1", "SELECT 42"],
          ["Query 2", "SELECT 43"],
        ]);
        expect(result.current.tabs.map((tab) => tab.id)).toEqual(written);
        expect(result.current.activeTabId).toBe(written[1]);
        cleanup();
      }
    });

    test("stand after the connection's own tabs, numbered by their place, and stay in front", () => {
      store("conn-own", "own-2", ownTabs);
      const { result, open } = pageWithoutConnection();
      const { activeTabId } = result.current;
      act(() => result.current.updateCurrentTab({ query: "SELECT 42" }));
      act(() => result.current.addTab());
      act(() => result.current.updateTabById(result.current.activeTabId, { name: "Mine", query: "SELECT 43" }));
      act(() => result.current.setActiveTabId(activeTabId));

      open("conn-own");

      expect(queries(result.current.tabs)).toEqual([
        ["Query 1", "SELECT own"],
        ["Report", "SELECT report"],
        ["Query 3", "SELECT 42"],
        ["Mine", "SELECT 43"],
      ]);
      expect(result.current.currentTab).toMatchObject({ id: activeTabId, query: "SELECT 42" });
    });

    test("take a keystroke that was on its way when the connection opened", () => {
      store("conn-own", "default", ownTabs);
      const { result, open } = pageWithoutConnection();
      act(() => result.current.updateCurrentTab({ query: "SELECT 4" }));
      const beforeTheSwitch = result.current.updateCurrentTab;

      open("conn-own");
      act(() => beforeTheSwitch({ query: "SELECT 42" }));

      expect(result.current.tabs.map((tab) => tab.query)).toEqual(["SELECT own", "SELECT report", "SELECT 42"]);
    });

    test("take a keystroke handled once the connection is open and before the next render", () => {
      store("conn-own", "default", ownTabs);
      const { result, rerender } = renderHook(
        ({ id }: { id: string | null }) => {
          const manager = useTabManager({
            activeConnection: id === null ? null : makeConnection({ id }),
            metadata: null,
            schema: [],
            persistWorkspace: true,
          });
          // A layout effect stands for the event: the browser can hand one over as soon as the switch is committed.
          const typeOneMore = useStableCallback(() => manager.updateCurrentTab({ query: "SELECT 42" }));
          useLayoutEffect(() => {
            if (id !== null) typeOneMore();
          }, [id, typeOneMore]);
          return manager;
        },
        { initialProps: { id: null } as { id: string | null } },
      );
      act(() => result.current.updateCurrentTab({ query: "SELECT 4" }));

      rerender({ id: "conn-own" });

      expect(result.current.tabs.map((tab) => tab.query)).toEqual(["SELECT own", "SELECT report", "SELECT 42"]);
    });

    test("are stored with the connection at once, and no longer without one", () => {
      store("conn-own", "own-2", ownTabs);
      store(null, "default", [{ id: "default", name: "Query 1", query: "SELECT earlier visit", type: "sql" }]);
      const { result, open } = pageWithoutConnection();
      expect(result.current.currentTab.query).toBe("SELECT earlier visit");

      open("conn-own");

      const record = storedTabs(recordKey("conn-own"));
      expect(queries(record!.tabs)).toEqual([
        ["Query 1", "SELECT own"],
        ["Report", "SELECT report"],
        ["Query 3", "SELECT earlier visit"],
      ]);
      expect(record!.activeTabId).toBe(result.current.activeTabId);
      expect(localStorage.getItem(NO_CONNECTION)).toBeNull();
    });

    test("bring nothing where nobody wrote or added a tab", () => {
      store("conn-own", "own-2", ownTabs);
      const { result, open } = pageWithoutConnection();
      act(() => result.current.updateCurrentTab({ query: " \n" }));
      open("conn-own");
      expect(queries(result.current.tabs)).toEqual([
        ["Query 1", "SELECT own"],
        ["Report", "SELECT report"],
      ]);
      expect(result.current.activeTabId).toBe("own-2");
    });

    test("bring a tab that was added and is still empty, without the untouched first one", () => {
      store("conn-own", "own-2", ownTabs);
      const { result, open } = pageWithoutConnection();
      act(() => result.current.addTab());
      const added = result.current.activeTabId;
      open("conn-own");
      expect(queries(result.current.tabs)).toEqual([
        ["Query 1", "SELECT own"],
        ["Report", "SELECT report"],
        ["Query 3", ""],
      ]);
      expect(result.current.activeTabId).toBe(added);
    });

    test("bring the first one while it is empty, once somebody has named it", () => {
      store("conn-own", "own-2", ownTabs);
      const { result, open } = pageWithoutConnection();
      act(() => result.current.updateCurrentTab({ name: "Mine" }));
      open("conn-own");
      expect(queries(result.current.tabs)).toEqual([
        ["Query 1", "SELECT own"],
        ["Report", "SELECT report"],
        ["Mine", ""],
      ]);
    });

    test("leave the connection's own tab in front while the untouched first one was", () => {
      store("conn-own", "own-2", ownTabs);
      const { result, open } = pageWithoutConnection();
      const { activeTabId } = result.current;
      act(() => result.current.openQueryTab("SELECT 42"));
      act(() => result.current.setActiveTabId(activeTabId));
      open("conn-own");
      expect(result.current.tabs.map((tab) => tab.query)).toEqual(["SELECT own", "SELECT report", "SELECT 42"]);
      expect(result.current.activeTabId).toBe("own-2");
    });

    test("belong to that connection from then on: neither another one nor a page without one shows them", () => {
      const { result, open } = pageWithoutConnection();
      act(() => result.current.updateCurrentTab({ query: "SELECT 42" }));
      const written = result.current.activeTabId;
      open("conn-1");
      open("conn-2");
      expect(queries(result.current.tabs)).toEqual([["Query 1", ""]]);
      open("conn-1");
      expect(queries(result.current.tabs)).toEqual([["Query 1", "SELECT 42"]]);
      open(null);
      expect(queries(result.current.tabs)).toEqual([["Query 1", ""]]);
      // Another tab, so that an undo in it does not bring the written one's text back.
      expect(result.current.activeTabId).not.toBe(written);
    });

    test("have ids of their own in every browser tab, so two connections never get the same one", () => {
      store(null, "written", [{ id: "written", name: "Query 1", query: "SELECT 42", type: "sql" }]);
      const pages = [pageWithoutConnection(), pageWithoutConnection()];
      pages.forEach(({ open }, index) => open(`conn-${index}`));
      expect(pages.map(({ result }) => result.current.currentTab.query)).toEqual(["SELECT 42", "SELECT 42"]);
      const [first, second] = pages.map(({ result }) => result.current.currentTab.id);
      expect(first).not.toBe(second);
      expect(storedTabs(recordKey("conn-0"))!.tabs[0].id).toBe(first);
      expect(storedTabs(recordKey("conn-1"))!.tabs[0].id).toBe(second);
    });

    test("stand beside a stored copy of themselves under ids of their own", () => {
      // What a page leaves that could store its tabs with the connection only after the browser had refused it once.
      const both: PersistedTab[] = [{ id: "moved", name: "Mine", query: "SELECT 42", type: "sql" }];
      store(null, "moved", both);
      store("conn-own", "moved", both);
      const { result, open } = pageWithoutConnection();
      open("conn-own");
      act(() => result.current.updateCurrentTab({ query: "SELECT 43" }));
      expect(queries(result.current.tabs)).toEqual([
        ["Mine", "SELECT 42"],
        ["Mine", "SELECT 43"],
      ]);
    });

    test("are not those of a connection a host named `default`, which keeps its own", () => {
      store("default", "own-2", ownTabs);
      const { result, open } = pageWithoutConnection();
      expect(queries(result.current.tabs)).toEqual([["Query 1", ""]]);
      open("default");
      expect(result.current.currentTab.query).toBe("SELECT report");
      open("conn-b");
      expect(queries(result.current.tabs)).toEqual([["Query 1", ""]]);
      expect(storedTabs(recordKey("default"))!.tabs).toEqual(ownTabs);
    });

    test("are left alone in a copy that belongs to another account by now", () => {
      holdWorkspaceOwner("ana@libredb.org");
      localStorage.setItem("libredb_workspace_owner", "ana@libredb.org");
      try {
        store(null, "default", [{ id: "default", name: "Query 1", query: "SELECT 42", type: "sql" }]);
        const { result, open } = pageWithoutConnection();
        localStorage.setItem("libredb_workspace_owner", "bob@libredb.org");
        open("conn-new");
        expect(result.current.currentTab.query).toBe("SELECT 42");
        expect(localStorage.getItem(recordKey("conn-new"))).toBeNull();
        expect(localStorage.getItem(NO_CONNECTION)).not.toBeNull();
      } finally {
        holdWorkspaceOwner(null);
        localStorage.removeItem("libredb_workspace_owner");
      }
    });

    test("stay stored without a connection when the browser refuses to store them with one", () => {
      store(null, "written", [{ id: "written", name: "Query 1", query: "SELECT 42", type: "sql" }]);
      const { result, open } = pageWithoutConnection();
      const setItem = localStorage.setItem;
      localStorage.setItem = () => {
        throw new DOMException("quota exceeded", "QuotaExceededError");
      };
      try {
        open("conn-new");
      } finally {
        localStorage.setItem = setItem;
      }
      expect(result.current.currentTab.query).toBe("SELECT 42");
      expect(storedTabs(NO_CONNECTION)!.tabs[0].query).toBe("SELECT 42");
      // They are then shown on both, as two tabs: an answer for the one, or an undo in it, does not reach the other.
      const { activeTabId } = result.current;
      open(null);
      expect(result.current.currentTab.query).toBe("SELECT 42");
      expect(result.current.activeTabId).not.toBe(activeTabId);
    });
  });

  test("a page that is hidden while something beside it loads shows the same tabs again", async () => {
    let load: (what: Promise<void>) => void = () => {};
    let loaded = () => {};
    function Beside() {
      const [what, setWhat] = useState<Promise<void> | null>(null);
      useEffect(() => {
        load = setWhat;
      }, []);
      if (what !== null) use(what);
      return null;
    }
    const { result } = renderHook(
      () => useTabManager({ activeConnection: makeConnection(), metadata: null, schema: [], persistWorkspace: true }),
      {
        wrapper: ({ children }: { children: ReactNode }) =>
          createElement(Suspense, { fallback: null }, children, createElement(Beside)),
      },
    );
    act(() => result.current.updateCurrentTab({ query: "SELECT 42", isExecuting: true }));
    const { id } = result.current.currentTab;

    await act(async () => load(new Promise((resolve) => (loaded = resolve))));
    await act(async () => loaded());

    expect(result.current.currentTab).toMatchObject({ id, query: "SELECT 42", isExecuting: true });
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
});

// ============================================================================
// The click path is addressed by PATH (#789, Task 30)
// ============================================================================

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
        activeConnection: makeConnection({ type: "postgres", port: 5432 }),
        metadata: defaultMetadata,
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
   * The key browser's mark counts only where it changes the statement. A planted SQL package engine stating no forms of
   * its own writes no text that reads it, so the marked activation shares the tree click's tab, records no mark, and a
   * third activation focuses that tab again.
   */
  test("a marked activation the mark does not change shares one tab with the tree click", () => {
    const { catalog, shared } = plantedSqlEngines();
    const { result } = renderHook(
      () =>
        useTabManager({
          activeConnection: makeConnection({ type: shared.engine.id as DatabaseConnection["type"] }),
          metadata: { capabilities: shared.capabilities, labels: defaultMetadata.labels },
          schema: twoSchemas,
        }),
      { catalog },
    );

    act(() => {
      result.current.handleTableClick(["app", "customers"], () => {});
    });
    act(() => {
      result.current.handleTableClick(["app", "customers"], () => {}, undefined, undefined, true);
    });
    act(() => {
      result.current.handleTableClick(["app", "customers"], () => {});
    });

    expect(result.current.tabs.map((tab) => tab.query)).toEqual([expect.any(String), "SELECT * FROM app.customers;"]);
    expect(result.current.tabs[1].origin?.namesKey).toBeUndefined();
    expect(result.current.activeTabId).toBe(result.current.tabs[1].id);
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
    expect(new Set(result.current.tabs.map((tab) => tab.id)).size).toBe(3);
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
      expect(result.current.activeTabId).toBe(result.current.tabs[1].id);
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
    localStorage.setItem(
      "libredb_workspace_tabs_v1:source-focus",
      JSON.stringify({
        activeTabId: "tab-1",
        tabs: [
          { id: "tab-1", name: "Query 1", query: "", type: "sql" },
          {
            id: "source:function:app%1Forder_total(integer)",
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
    expect(result.current.activeTabId).toBe(result.current.tabs[1].id);
  });

  test("the Source tab of one object has an id of its own on each connection, and the same one each time", () => {
    // Earlier versions named a Source tab by its object alone, so two connections stored the same id.
    const record = JSON.stringify({
      activeTabId: "source:function:app%1Forder_total(integer)",
      tabs: [
        {
          id: "source:function:app%1Forder_total(integer)",
          name: "Source: app.order_total(integer)",
          query: "",
          type: "sql",
          source: { path: ["app", "order_total(integer)"], kind: "function" },
        },
      ],
    });
    for (const id of ["stored-1", "stored-2"]) localStorage.setItem(`libredb_workspace_tabs_v1:${id}`, record);
    const { result, rerender } = renderHook(
      ({ id }) =>
        useTabManager({ activeConnection: makeConnection({ id }), metadata: null, schema: [], persistWorkspace: true }),
      { initialProps: { id: "stored-1" } },
    );
    const idOn = (id: string) => {
      rerender({ id });
      act(() => result.current.openSourceTab(orderTotal));
      expect(result.current.currentTab.source).toBeDefined();
      return result.current.currentTab.id;
    };

    const connections = ["stored-1", "stored-2", "new-1", "new-2"];
    const ids = connections.map(idOn);
    expect(new Set(ids).size).toBe(connections.length);
    expect(connections.map(idOn)).toEqual(ids);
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
    expect(result.current.tabs.filter((tab) => tab.source !== undefined).map((tab) => tab.name)).toEqual([
      "Source: app.order_total(integer)",
    ]);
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

    await waitFor(() => expect(result.current.currentTab.name).toBe("Source: app.f"));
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
 * A declared row action (Inspect, Trace) opens a NEW tab and runs, every time: never the path-keyed
 * focus `handleTableClick` keeps, so Trace after Inspect on one widget runs, and a second Inspect reads
 * again. A row action is written on the server by the engine's provider package (admission refuses an engine declaring
 * row actions with no function to write them), so the connection is the planted editor engine's whose dialect row names
 * request functions, served by its catalog, and the writer double answers at once; each case awaits every answer it
 * asked for before asserting. A refused, late or unasked request is held by the server describe below.
 */
describe("runRowAction", () => {
  const browser = () => {
    throw new Error("a package's function ran in the browser");
  };
  const planted = plantedEditorEngine({
    model: PLANTED_ROW_ACTION_MODEL,
    requests: { table: browser, select: browser, rowAction: browser },
  });
  const widget: DatabaseObject = { path: ["shelf", "widget-1"], name: "widget-1", kind: "widgets" };
  /** Every answer a writer double gave, so a case awaits the tabs they open. */
  const answers: Promise<string>[] = [];
  const writeRowAction = mock<ServerRowActionWriter>((path, action) => {
    const answer = Promise.resolve(`${action.id} ${path.at(-1)}`);
    answers.push(answer);
    return answer;
  });
  const writeRequest = mock<ServerRequestWriter>((form, path) => {
    const answer = Promise.resolve(`${form} ${path.at(-1)}`);
    answers.push(answer);
    return answer;
  });

  function mountWith(metadata: ProviderMetadata | null = { capabilities: planted.capabilities }) {
    return renderHook(
      ({ connectionId }: { connectionId: string }) =>
        useTabManager({
          activeConnection: makeConnection({
            id: connectionId,
            readOnly: true,
            type: planted.engine.id as DatabaseConnection["type"],
          }),
          metadata,
          schema: [],
          writeServerRequest: writeRequest,
          writeServerRowAction: writeRowAction,
        }),
      { catalog: planted.catalog, initialProps: { connectionId: "conn-1" } },
    );
  }

  /** Runs `gesture` and awaits every answer asked so far, so each tab an answer opens is there. */
  async function answered(gesture: () => void) {
    await act(async () => {
      gesture();
      await Promise.all(answers);
    });
  }

  const settle = () => new Promise((r) => setTimeout(r, 150));

  beforeEach(() => {
    localStorage.clear();
    answers.length = 0;
    writeRowAction.mockClear();
    writeRequest.mockClear();
    mockToastError.mockClear();
  });

  test("Trace after Inspect on one object opens a second tab and runs it", async () => {
    const executeFn = mock(() => {});
    const { result } = mountWith();

    await answered(() => result.current.runRowAction(widget, "inspect", executeFn));
    await answered(() => result.current.runRowAction(widget, "trace", executeFn));

    expect(result.current.tabs.map((tab) => tab.name)).toEqual(["Query 1", "Inspect: widget-1", "Trace: widget-1"]);
    await waitFor(() => expect(executeFn).toHaveBeenCalledTimes(2));
  });

  test("the same action twice opens two tabs and runs twice, so the second reads the object as it is now", async () => {
    const executeFn = mock(() => {});
    const { result } = mountWith();

    await answered(() => result.current.runRowAction(widget, "inspect", executeFn));
    await answered(() => result.current.runRowAction(widget, "inspect", executeFn));

    expect(result.current.tabs).toHaveLength(3);
    expect(result.current.tabs[1].id).not.toBe(result.current.tabs[2].id);
    expect(writeRowAction).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(executeFn).toHaveBeenCalledTimes(2));
  });

  test("raises for an action the provider did not declare on the object's kind", () => {
    const { result } = mountWith();
    expect(() =>
      result.current.runRowAction(
        widget,
        "exec",
        mock(() => {}),
      ),
    ).toThrow('no row action "exec" is declared for the kind "widgets"');
    expect(() =>
      result.current.runRowAction(
        { ...widget, kind: "gadgets" },
        "trace",
        mock(() => {}),
      ),
    ).toThrow('no row action "trace" is declared for the kind "gadgets"');
    expect(result.current.tabs).toHaveLength(1);
    expect(writeRowAction).not.toHaveBeenCalled();
  });

  test("does nothing before the provider's declaration has arrived", async () => {
    const { result } = mountWith(null);
    await answered(() =>
      result.current.runRowAction(
        widget,
        "inspect",
        mock(() => {}),
      ),
    );
    expect(result.current.tabs).toHaveLength(1);
    expect(writeRowAction).not.toHaveBeenCalled();
  });

  /**
   * A row ACTIVATION (a click, Enter or Space on a row whose kind declares an activating action) runs the
   * same statement as the menu item, but keeps the focus rule a table click keeps: a second activation of
   * the same object focuses the tab the first one opened. The menu's items keep a new tab every time.
   */
  describe("activateRowAction", () => {
    test("opens and runs the action's tab, recording the activation that opened it", async () => {
      const executeFn = mock(() => {});
      const { result } = mountWith();

      await answered(() => result.current.activateRowAction(widget, "trace", executeFn));

      const tab = result.current.tabs[1];
      expect(tab).toMatchObject({
        name: "Trace: widget-1",
        query: "trace widget-1",
        type: planted.engine.client.editor.tabType,
      });
      expect(tab.origin).toEqual({
        path: ["shelf", "widget-1"],
        connectionId: "conn-1",
        query: "trace widget-1",
        rowAction: "trace",
      });
      expect(result.current.activeTabId).toBe(tab.id);
      await waitFor(() =>
        expect(executeFn).toHaveBeenCalledWith("trace widget-1", tab.id, false, { limit: PREVIEW_PAGE_SIZE }),
      );
    });

    test("a focused tab whose last run failed is run again, in that tab", async () => {
      const executeFn = mock(() => {});
      const { result } = mountWith();

      await answered(() => result.current.activateRowAction(widget, "trace", executeFn));
      const opened = result.current.activeTabId;
      await settle();
      act(() => result.current.updateTabById(opened, { runError: "connection reset" }));
      executeFn.mockClear();
      act(() => result.current.activateRowAction(widget, "trace", executeFn));
      await settle();

      expect(result.current.tabs).toHaveLength(2);
      expect(writeRowAction).toHaveBeenCalledTimes(1);
      expect(executeFn).toHaveBeenCalledTimes(1);
      expect(executeFn).toHaveBeenCalledWith("trace widget-1", opened, false, { limit: PREVIEW_PAGE_SIZE });
    });

    test("another object, another action, an edited tab and another connection each open their own tab", async () => {
      const executeFn = mock(() => {});
      const { result, rerender } = mountWith();

      await answered(() => result.current.activateRowAction(widget, "trace", executeFn));
      await answered(() =>
        result.current.activateRowAction({ ...widget, path: ["shelf", "widget-2"] }, "trace", executeFn),
      );
      await answered(() => result.current.activateRowAction(widget, "inspect", executeFn));
      expect(result.current.tabs).toHaveLength(4);

      const edited = result.current.tabs[1].id;
      act(() => result.current.updateTabById(edited, { query: "trace widget-1 --tail=5" }));
      await answered(() => result.current.activateRowAction(widget, "trace", executeFn));
      expect(result.current.tabs).toHaveLength(5);
      expect(result.current.activeTabId).not.toBe(edited);

      rerender({ connectionId: "conn-2" });
      await answered(() => result.current.activateRowAction(widget, "trace", executeFn));
      await settle();
      expect(result.current.tabs).toHaveLength(6);
      expect(executeFn).toHaveBeenCalledTimes(5);
    });

    test("the menu's item still opens a new tab beside an activation's, and is never the tab an activation focuses", async () => {
      const executeFn = mock(() => {});
      const { result } = mountWith();

      await answered(() => result.current.runRowAction(widget, "trace", executeFn));
      expect(result.current.tabs[1].origin).toBeUndefined();
      await answered(() => result.current.activateRowAction(widget, "trace", executeFn));
      const activated = result.current.activeTabId;
      await answered(() => result.current.runRowAction(widget, "trace", executeFn));
      await answered(() => result.current.activateRowAction(widget, "trace", executeFn));
      await settle();

      expect(result.current.tabs).toHaveLength(4);
      expect(result.current.activeTabId).toBe(activated);
      expect(executeFn).toHaveBeenCalledTimes(3);
    });

    test("a table click on the same path never focuses a row action's tab", async () => {
      const executeFn = mock(() => {});
      const { result } = mountWith();

      await answered(() => result.current.activateRowAction(widget, "trace", executeFn));
      const activated = result.current.activeTabId;
      await answered(() => result.current.handleTableClick(widget.path, executeFn));
      await settle();

      expect(result.current.tabs).toHaveLength(3);
      expect(result.current.activeTabId).not.toBe(activated);
    });

    test("raises for an action the provider did not declare on the object's kind", () => {
      const { result } = mountWith();
      expect(() =>
        result.current.activateRowAction(
          widget,
          "exec",
          mock(() => {}),
        ),
      ).toThrow('no row action "exec" is declared for the kind "widgets"');
    });
  });
});

describe("the generators follow the active connection's type, never the port its declaration names", () => {
  // `defaultMetadata` declares PostgreSQL's port, 5432, so only the connection's type can write another engine's forms:
  // Oracle quotes the lower-case schema it would fold to upper case, which PostgreSQL leaves bare.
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
});

/**
 * The tab type every tab opens under is read from the active engine's entry in the page's catalog, never from
 * the declared capabilities: a planted package engine's tabs take its entry's tab type, and a crafted entry's tab type
 * reaches each of the four places a tab is opened in the browser. A row action's tab, opened from the text the server
 * wrote, takes its engine's entry's tab type too (describe "runRowAction").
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

    // Each place a tab is opened reads the entry: a crafted PostgreSQL entry of the published catalog whose tab type is
    // another engine's, under a connection whose capabilities declare SQL.
    const published = defaultClientCatalog();
    const other = published.engines.find((engine) => engine.client.editor.tabType !== "sql");
    if (other === undefined) throw new Error("every published engine opens sql tabs");
    const crafted = craftedCatalog(published, (copy) => {
      engineIn(copy, "postgres").client.editor.tabType = other.client.editor.tabType;
    });
    const executeFn = mock(() => {});
    const opened = renderHook(
      () =>
        useTabManager({
          activeConnection: makeConnection(),
          metadata: defaultMetadata,
          schema: testSchema,
        }),
      { catalog: crafted },
    );
    act(() => opened.result.current.addTab());
    act(() => opened.result.current.handleTableClick(["users"], executeFn));
    act(() => opened.result.current.handleGenerateSelect(["users"]));
    act(() => opened.result.current.handleGenerateCount(["users"]));
    expect(opened.result.current.tabs.map((tab): string => tab.type)).toEqual([
      "sql",
      ...Array.from({ length: 4 }, () => other.client.editor.tabType),
    ]);
    await waitFor(() => expect(executeFn).toHaveBeenCalledTimes(1));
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

  /**
   * The tree click hands the writer the columns its package's function reads: the ones the caller supplies, else those
   * of the object at the clicked path, never those of a same-named object in another container.
   */
  describe("the tree click hands the writer the columns", () => {
    const sameNamed: DetailedObject[] = [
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
    const clickOn = (path: string[], handed?: ColumnSchema[]) => {
      const planted = requestEngine();
      const { writer } = pendingWriter();
      const { result } = renderHook(
        () =>
          useTabManager({
            activeConnection: makeConnection({ type: planted.engine.id as DatabaseConnection["type"] }),
            metadata: { capabilities: planted.capabilities },
            schema: sameNamed,
            writeServerRequest: writer,
          }),
        { catalog: planted.catalog },
      );
      act(() => result.current.handleTableClick(path, () => {}, handed));
      return writer.mock.calls;
    };

    test("the columns the caller supplies, for an object the schema does not hold", () => {
      const handed = [{ name: "handed_in", type: "int", nullable: false, isPrimary: false }];
      expect(clickOn(["app", "orders"], handed)).toEqual([["table", ["app", "orders"], handed, NO_KEY]]);
    });

    test("the columns of the object at the clicked path, never a same-named one", () => {
      expect(clickOn(["app", "customers"])).toEqual([["table", ["app", "customers"], sameNamed[1].columns, NO_KEY]]);
    });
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

  test("Generate Count Query on an engine whose package writes its count opens the text the server wrote, not run", async () => {
    const browserRan = () => {
      throw new Error("a package's function ran in the browser");
    };
    const planted = plantedEditorEngine({ requests: { table: browserRan, select: browserRan, count: browserRan } });
    const { writer, pending } = pendingWriter();
    const text = `count ${crypto.randomUUID()}`;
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
    expect(offersCountQuery(planted.capabilities, planted.engine.client.editor.dialect)).toBe(true);

    act(() => result.current.handleGenerateCount(["u1", "coil"]));
    expect(writer.mock.calls).toEqual([["count", ["u1", "coil"], [], NO_KEY]]);
    await act(async () => {
      pending[0]?.resolve(text);
      await pending[0]?.promise;
    });
    const tab = result.current.tabs[1];
    expect([tab?.name, tab?.query]).toEqual(["Count: coil", text]);
    expect(result.current.activeTabId).toBe(tab?.id);
    expect(mockToastError).not.toHaveBeenCalled();
  });

  test("an SQL engine whose package writes its requests asks the server for the click and Generate Query and writes the count itself", async () => {
    const planted = plantedSqlEngine({
      edit: withSqlStatements({
        identifierQuoting: null,
        terminator: "semicolon",
        previewTimeWindow: null,
        selectRowBound: "limit",
        constantPredicate: true,
        multiRowInsert: true,
        countExpression: "COUNT(*)",
        requestFunctions: { table: "acmeTreeClick", select: "acmeGenerateQuery" },
      }),
      functions: {
        acmeTreeClick: () => {
          throw new Error("a package's function ran in the browser");
        },
        acmeGenerateQuery: () => {
          throw new Error("a package's function ran in the browser");
        },
      },
    });
    const { writer, pending } = pendingWriter();
    const executeFn = mock(() => {});
    const text = `SELECT ${crypto.randomUUID().replaceAll("-", "")}`;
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

    act(() => result.current.handleTableClick(["s", "orders"], executeFn));
    expect(writer.mock.calls).toEqual([["table", ["s", "orders"], [], NO_KEY]]);
    await act(async () => {
      pending[0]?.resolve(text);
      await pending[0]?.promise;
    });
    expect(result.current.tabs[1]?.query).toBe(text);
    act(() => result.current.handleGenerateSelect(["s", "orders"]));
    expect(writer.mock.calls[1]).toEqual(["select", ["s", "orders"], [], NO_KEY]);
    await act(async () => {
      pending[1]?.resolve(`${text} 2`);
      await pending[1]?.promise;
    });
    act(() => result.current.handleGenerateCount(["s", "orders"]));
    expect(writer).toHaveBeenCalledTimes(2);
    expect(result.current.tabs.slice(2).map((tab) => tab.query)).toEqual([
      `${text} 2`,
      "SELECT COUNT(*) AS row_count\nFROM s.orders;",
    ]);
    expect(mockToastError).not.toHaveBeenCalled();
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

  test("an engine whose requests are written in the browser raises for a declared row action, which admission refuses", async () => {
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
          writeServerRowAction: writer,
        }),
      { catalog: templated.catalog },
    );

    const sentence = `the row action "inspect" is written only on the server, and the engine "${templated.engine.id}" names no request functions`;
    expect(() => result.current.runRowAction(widget, "inspect", executeFn)).toThrow(sentence);
    expect(() => result.current.activateRowAction(widget, "inspect", executeFn)).toThrow(sentence);
    expect(result.current.tabs).toHaveLength(1);
    expect(writer).not.toHaveBeenCalled();
    await settle();
    expect(executeFn).not.toHaveBeenCalled();
  });

  test("openQueryTab adds an active tab with the given SQL and sends no query", () => {
    const { result } = renderHook(() =>
      useTabManager({
        activeConnection: makeConnection({ type: "postgres" }),
        metadata: null,
        schema: [],
      }),
    );

    const sql = "CREATE TABLE new_table (id integer);";
    act(() => {
      result.current.openQueryTab(sql);
    });

    expect(result.current.tabs).toHaveLength(2);
    expect(result.current.activeTabId).toBe(result.current.tabs[1].id);
    expect(result.current.tabs[1].query).toBe(sql);
    expect(result.current.tabs[1].type).toBe("sql");
    expect(result.current.tabs[1].isExecuting).toBe(false);
    expect(result.current.tabs[1].name).toBe("Query 2");
  });

  test("tabs opened in one tick, and after one was closed, are named by their place as before", () => {
    const { result } = renderHook(() =>
      useTabManager({ activeConnection: makeConnection({ type: "postgres" }), metadata: null, schema: [] }),
    );

    act(() => {
      result.current.openQueryTab("SELECT 1");
      result.current.openQueryTab("SELECT 2");
    });
    expect(result.current.tabs.map(({ name }) => name)).toEqual(["Query 1", "Query 2", "Query 3"]);

    act(() => void result.current.closeTab(result.current.tabs[2].id, { stopPropagation: () => {} } as never));
    act(() => result.current.openQueryTab("SELECT 3"));
    expect(result.current.tabs.map(({ name }) => name)).toEqual(["Query 1", "Query 2", "Query 3"]);
  });
});
