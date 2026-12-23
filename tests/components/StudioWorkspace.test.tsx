import "../setup-dom";

import { mock } from "bun:test";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setupFramerMotionMock } from "../helpers/mock-monaco";
import { withSqlWritingFacts } from "../helpers/package-catalog";
import { plantedEditorEngine } from "../helpers/planted-editor-engine";
import { publishedLibraryPackageEngines } from "../helpers/planted-client-catalog";
import { plantedSqlEngine } from "../helpers/planted-sql-engine";

// Setup heavy library mocks before the component is imported
setupFramerMotionMock();

// The published library's build carries one planted package engine whose editor facts are its own (a query dialect,
// request templates and a tab editor's Monaco id generated at run time), as the library's stage step lists the package
// engines a build carries, so the catalog the workspace renders in serves it beside the bundled engines and the engines
// of the packages the distribution lists (PostgreSQL's among them, the type of this file's connections). The editor is
// mocked below, so the generated Monaco id is read and never registered.
const PLANTED = (() => {
  const { engine, capabilities } = plantedEditorEngine();
  const monacoId = `acme${randomUUID().replaceAll("-", "")}`;
  const tabEditor = { ...engine.client.editor.tabEditor, monacoId };
  const editor = { ...engine.client.editor, tabEditor };
  return { engine: { ...engine, client: { ...engine.client, editor } } as typeof engine, capabilities };
})();
// A second planted package engine, an SQL one whose package writes its typed cells (its own `export.typedLiteral`), so
// its SQL export is written by its host's server and never in the browser.
const WRITING = plantedSqlEngine({
  functions: { acmeTyped: () => null },
  edit: (engine) => {
    withSqlWritingFacts(engine).export.typedLiteral = "acmeTyped";
  },
});
mock.module("@/workspace/library-package-engines", () => ({
  LIBRARY_PACKAGE_ENGINES: Object.freeze([...publishedLibraryPackageEngines(), PLANTED.engine, WRITING.engine]),
}));

// ---- Module-level prop capture for child components ----
let capturedSidebarProps: Record<string, unknown> = {};
let capturedTabBarProps: Record<string, unknown> = {};
let capturedQueryToolbarProps: Record<string, unknown> = {};
let capturedQueryEditorProps: Record<string, unknown> = {};
let capturedBottomPanelProps: Record<string, unknown> = {};
let capturedSaveQueryModalProps: Record<string, unknown> = {};
let capturedDataImportModalProps: Record<string, unknown> = {};
let capturedSafetyDialogProps: Record<string, unknown> = {};
let capturedSchemaDiagramProps: Record<string, unknown> = {};
let capturedDataProfilerProps: Record<string, unknown> = {};
let capturedCodeGeneratorProps: Record<string, unknown> = {};
let capturedTestDataGeneratorProps: Record<string, unknown> = {};
// The arguments StudioWorkspace hands the shared tab manager. `metadata` used to
// be hardcoded `null` here, which made the whole of #427 inert in this surface.
let capturedTabManagerArgs: Record<string, unknown> = {};
// The arguments StudioWorkspace hands its query adapter, the host's statement verdict among them.
let capturedQueryAdapterArgs: Record<string, unknown> = {};

// ---- Trackable mock functions (shared across mocks + assertions) ----

// Connection adapter
const mockSetConnections = mock(() => {});
const mockSetActiveConnection = mock(() => {});
const mockSetSchema = mock(() => {});
const mockLoadObjects = mock(() => {});
const mockFetchSchema = mock(() => {});
const mockDismissConnectionRefusal = mock(() => {});
const mockClearSchema = mock(() => {});
// Tab manager
const mockSetTabs = mock((_next?: unknown) => {});
const mockUpdateCurrentTab = mock(() => {});
const mockUpdateTabById = mock(() => {});
const mockHandleTableClick = mock(() => {});
const mockHandleGenerateSelect = mock(() => {});
const mockHandleGenerateCount = mock(() => {});
// Query adapter
const mockExecuteQuery = mock(() => {});
const mockExecuteDialogStatement = mock(() => Promise.resolve(true));
const mockForceExecuteQuery = mock(() => {});
const mockProceedSafetyCheck = mock(() => {});
const mockCancelQuery = mock(() => {});
const mockSetSafetyCheckQuery = mock(() => {});
const mockSetBottomPanelMode = mock(() => {});
const mockHandleLoadMore = mock(() => {});
// Toast
const mockToast = mock((_args?: unknown) => {});
// URL (for export tests)
const mockCreateObjectURL = mock((_blob?: unknown) => "blob:mock-url");
const mockRevokeObjectURL = mock(() => {});

// ---- Hook override objects (spread into mock returns per-test) ----
let connAdapterOverride: Record<string, unknown> = {};
let tabMgrOverride: Record<string, unknown> = {};
let queryAdapterOverride: Record<string, unknown> = {};
/**
 * When set, the tab-manager double holds its tabs in React state and hands out a `setTabs` that
 * writes them, so a write this shell makes reaches the next render the way the real hook's does.
 * Off by default: every other test reads the fixed `baseTab` list.
 */
let tabManagerHoldsState = false;

// ---- Shared test data used inside mock factories ----

const dbConn = {
  id: "c1",
  name: "TestPG",
  type: "postgres" as const,
  createdAt: new Date("2026-01-01"),
  managed: true,
};

const baseTab = {
  id: "tab-1",
  name: "Query 1",
  query: "SELECT 1",
  result: null,
  isExecuting: false,
  type: "sql" as const,
};

const usersTable = { name: "users", path: ["app", "users"], columns: [{ name: "id", type: "integer" }] };
/**
 * The same LABEL in another container, which is what the live SQL Server holds and what a
 * find-by-name cannot tell apart (#789, Task 35). It is listed FIRST below, so a shell that
 * still resolves by name answers this one for every click.
 */
const otherUsersTable = {
  name: "users",
  path: ["shop", "dbo", "users"],
  columns: [{ name: "shop_id", type: "integer" }],
};

// ---- Mock the workspace adapter hooks ----

mock.module("@/workspace/hooks/use-connection-adapter", () => ({
  useConnectionAdapter: mock(() => ({
    connections: [dbConn],
    setConnections: mockSetConnections,
    activeConnection: dbConn,
    setActiveConnection: mockSetActiveConnection,
    schema: [usersTable],
    setSchema: mockSetSchema,
    clearSchema: mockClearSchema,
    isLoadingSchema: false,
    connectionPulse: null,
    fetchSchema: mockFetchSchema,
    objectScanDeferred: false,
    loadObjects: mockLoadObjects,
    schemaContext: JSON.stringify([usersTable]),
    metadata: null,
    connectionRefusal: null,
    dismissConnectionRefusal: mockDismissConnectionRefusal,
    ...connAdapterOverride,
  })),
}));

mock.module("@/workspace/hooks/use-query-adapter", () => ({
  useQueryAdapter: mock((args: Record<string, unknown>) => {
    capturedQueryAdapterArgs = args;
    return {
      executeQuery: mockExecuteQuery,
      executeDialogStatement: mockExecuteDialogStatement,
      forceExecuteQuery: mockForceExecuteQuery,
      proceedSafetyCheck: mockProceedSafetyCheck,
      cancelQuery: mockCancelQuery,
      handleLoadMore: mockHandleLoadMore,
      safetyCheckQuery: null,
      setSafetyCheckQuery: mockSetSafetyCheckQuery,
      historyKey: 0,
      bottomPanelMode: "results",
      setBottomPanelMode: mockSetBottomPanelMode,
      ...queryAdapterOverride,
    };
  }),
}));

// ---- Mock shared studio hooks ----

mock.module("@/hooks/use-tab-manager", () => ({
  // The shell draws this sentence for an engine whose requests its host cannot write; no case here reaches one.
  SERVER_REQUEST_UNAVAILABLE_SENTENCE: "the tab manager's request unavailable sentence",
  // Named as a hook because it is one: it holds state for the tests that set `tabManagerHoldsState`.
  useTabManager: mock(function useTabManagerDouble(args: Record<string, unknown>) {
    capturedTabManagerArgs = args;
    // oxlint-disable-next-line typescript/no-require-imports
    const { useState } = require("react") as typeof import("react");
    const [heldTabs, setHeldTabs] = useState<QueryTab[]>([baseTab]);
    const held = tabManagerHoldsState
      ? {
          tabs: heldTabs,
          currentTab: heldTabs[0],
          setTabs: (next: React.SetStateAction<QueryTab[]>) => {
            mockSetTabs(next);
            setHeldTabs(next);
          },
        }
      : {};
    return {
      tabs: [baseTab],
      activeTabId: "tab-1",
      currentTab: baseTab,
      setTabs: mockSetTabs,
      setActiveTabId: mock(() => {}),
      editingTabId: null,
      editingTabName: "",
      setEditingTabId: mock(() => {}),
      setEditingTabName: mock(() => {}),
      addTab: mock(() => {}),
      closeTab: mock(() => {}),
      updateCurrentTab: mockUpdateCurrentTab,
      updateTabById: mockUpdateTabById,
      handleTableClick: mockHandleTableClick,
      handleGenerateSelect: mockHandleGenerateSelect,
      handleGenerateCount: mockHandleGenerateCount,
      ...held,
      ...tabMgrOverride,
    };
  }),
}));

mock.module("@/hooks/use-toast", () => ({
  useToast: mock(() => ({
    toast: mockToast,
  })),
}));

// ---- Mock child components ----

mock.module("@/components/sidebar", () => {
  // oxlint-disable-next-line typescript/no-require-imports
  const React = require("react");
  return {
    Sidebar: (props: Record<string, unknown>) => {
      capturedSidebarProps = props;
      return React.createElement("div", { "data-testid": "sidebar" }, "Sidebar");
    },
    ConnectionsList: () => React.createElement("div", { "data-testid": "connections-list" }, "ConnectionsList"),
  };
});

mock.module("@/components/QueryEditor", () => {
  // oxlint-disable-next-line typescript/no-require-imports
  const React = require("react");
  const QueryEditor = React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
    // oxlint-disable-next-line react/globals -- the stand-in records each render's props for the test to read
    capturedQueryEditorProps = props;
    // The editor's run target, which the toolbar's RUN reads through the ref.
    React.useImperativeHandle(ref, () => ({ getEffectiveQuery: () => "SELECT at the caret" }));
    return React.createElement("div", { "data-testid": "query-editor" }, "QueryEditor");
  });
  QueryEditor.displayName = "QueryEditor";
  return { QueryEditor, QueryEditorRef: {} };
});

// Mock the three studio parts StudioWorkspace imports, each from its own module.
mock.module("@/components/studio/StudioTabBar", () => {
  // oxlint-disable-next-line typescript/no-require-imports
  const React = require("react");
  return {
    StudioTabBar: (props: Record<string, unknown>) => {
      capturedTabBarProps = props;
      return React.createElement("div", { "data-testid": "tab-bar" }, "TabBar");
    },
  };
});
mock.module("@/components/studio/QueryToolbar", () => {
  // oxlint-disable-next-line typescript/no-require-imports
  const React = require("react");
  return {
    QueryToolbar: (props: Record<string, unknown>) => {
      capturedQueryToolbarProps = props;
      return React.createElement("div", { "data-testid": "query-toolbar" }, "QueryToolbar");
    },
  };
});
mock.module("@/components/studio/BottomPanel", () => {
  // oxlint-disable-next-line typescript/no-require-imports
  const React = require("react");
  return {
    BottomPanel: (props: Record<string, unknown>) => {
      capturedBottomPanelProps = props;
      return React.createElement("div", { "data-testid": "bottom-panel" }, "BottomPanel");
    },
  };
});

mock.module("@/components/SchemaDiagram", () => ({
  SchemaDiagram: (props: Record<string, unknown>) => {
    // oxlint-disable-next-line typescript/no-require-imports
    const React = require("react");
    capturedSchemaDiagramProps = props;
    return React.createElement("div", { "data-testid": "schemadiagram" }, "SchemaDiagram");
  },
}));

mock.module("@/components/SaveQueryModal", () => ({
  SaveQueryModal: (props: Record<string, unknown>) => {
    // oxlint-disable-next-line typescript/no-require-imports
    const React = require("react");
    capturedSaveQueryModalProps = props;
    return props.isOpen ? React.createElement("div", { "data-testid": "savequerymodal" }, "SaveQueryModal") : null;
  },
}));

mock.module("@/components/DataImportModal", () => ({
  DataImportModal: (props: Record<string, unknown>) => {
    // oxlint-disable-next-line typescript/no-require-imports
    const React = require("react");
    capturedDataImportModalProps = props;
    return props.isOpen ? React.createElement("div", { "data-testid": "dataimportmodal" }, "DataImportModal") : null;
  },
}));

mock.module("@/components/QuerySafetyDialog", () => ({
  QuerySafetyDialog: (props: Record<string, unknown>) => {
    // oxlint-disable-next-line typescript/no-require-imports
    const React = require("react");
    capturedSafetyDialogProps = props;
    return props.isOpen
      ? React.createElement("div", { "data-testid": "querysafetydialog" }, "QuerySafetyDialog")
      : null;
  },
  isDangerousQuery: mock(() => false),
}));

mock.module("@/components/DataProfiler", () => ({
  DataProfiler: (props: Record<string, unknown>) => {
    // oxlint-disable-next-line typescript/no-require-imports
    const React = require("react");
    capturedDataProfilerProps = props;
    return props.isOpen ? React.createElement("div", { "data-testid": "dataprofiler" }, "DataProfiler") : null;
  },
}));

mock.module("@/components/CodeGenerator", () => ({
  CodeGenerator: (props: Record<string, unknown>) => {
    // oxlint-disable-next-line typescript/no-require-imports
    const React = require("react");
    capturedCodeGeneratorProps = props;
    return props.isOpen ? React.createElement("div", { "data-testid": "codegenerator" }, "CodeGenerator") : null;
  },
}));

mock.module("@/components/TestDataGenerator", () => ({
  TestDataGenerator: (props: Record<string, unknown>) => {
    // oxlint-disable-next-line typescript/no-require-imports
    const React = require("react");
    capturedTestDataGeneratorProps = props;
    return props.isOpen
      ? React.createElement("div", { "data-testid": "testdatagenerator" }, "TestDataGenerator")
      : null;
  },
}));

mock.module("@/components/ui/resizable", () => {
  // oxlint-disable-next-line typescript/no-require-imports
  const React = require("react");
  return {
    ResizablePanelGroup: ({ children }: Record<string, unknown>) =>
      React.createElement("div", { "data-testid": "resizable-group" }, children),
    ResizablePanel: ({ children }: Record<string, unknown>) =>
      React.createElement("div", { "data-testid": "resizable-panel" }, children),
    ResizableHandle: () => React.createElement("div", { "data-testid": "resizable-handle" }),
  };
});

// ---- Now import bun:test, testing-library, and the component ----
// StudioWorkspace is loaded via dynamic import AFTER all mock.module calls so
// that no real heavy child module evaluates in this process.

import { describe, test, expect, afterEach, beforeEach } from "bun:test";
import { render, cleanup, act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import React from "react";
import type { SavedQueryInput, StudioWorkspaceProps, WorkspaceFeatures } from "@/workspace/types";
import type { ProviderMetadata } from "@/hooks/use-provider-metadata";
import type { DatabaseObject, SqlWritingInput } from "@/lib/db/types";
import { SQL_WRITER_UNAVAILABLE_SENTENCE } from "@/lib/export/sql-export-chunks";
import { writeEngineSql } from "@/lib/provider-host/server-sql-writing";
import { servingCommittedPackagesWithFunctions } from "../helpers/committed-package-catalog";
import type { QueryTab } from "@/lib/types";
import type { TreeRowActionHandlers } from "@/components/object-tree";
import { generateTableQuery } from "@/lib/query-generators";
import { writtenRequest } from "@/lib/db/query-generators/request-template";

const { StudioWorkspace, IMPORT_WITHOUT_CONNECTION_SENTENCE } = await import("@/workspace/StudioWorkspace");

/**
 * The host's SQL writer for PostgreSQL, whose package writes its typed cells (its own `export.typedLiteral`), so the
 * workspace asks its host for the SQL export: the host answers as Studio's server writes it, over the package's served
 * record with its function table.
 */
const POSTGRES = (await servingCommittedPackagesWithFunctions("provider-postgres")).engines.get("postgres");
const postgresSqlWriter = async (_connection: unknown, input: SqlWritingInput) => {
  if (POSTGRES === undefined) throw new Error("the provider-postgres catalog serves no postgres");
  return writeEngineSql(POSTGRES, input);
};

// =============================================================================
// Test data + helpers
// =============================================================================

const workspaceConnections = [{ id: "c1", name: "TestPG", type: "postgres" as const }];

const exportResult = {
  rows: [
    { id: 1, name: "Alice", ratio: 0.5, active: true, created: new Date("2026-01-01"), deleted: null },
    { id: 2, name: "Bob's", ratio: 2, active: false, created: new Date("2026-01-02"), deleted: "yes" },
  ],
  fields: ["id", "name", "ratio", "active", "created", "deleted"],
  rowCount: 2,
  executionTime: 5,
};

const mockOnQueryExecute = mock(async () => ({ rows: [], fields: [], rowCount: 0, executionTime: 1 }));
const mockOnSchemaFetch = mock(async () => []);
const mockOnSaveQuery = mock(async (_query: SavedQueryInput) => {});
// The host's object reader (#789, B76). This file mocks the connection adapter away, so nothing
// here reaches it; `tests/components/studio/embedded-object-tree.test.tsx` is where it is driven.
const mockOnObjectsFetch = {
  listContainers: mock(async () => []),
  countObjects: mock(async () => ({})),
  listObjects: mock(async () => []),
};

function renderWorkspace(props: Partial<StudioWorkspaceProps> = {}) {
  return render(
    <StudioWorkspace
      connections={workspaceConnections}
      onQueryExecute={mockOnQueryExecute}
      onSchemaFetch={mockOnSchemaFetch}
      onObjectsFetch={mockOnObjectsFetch}
      onSaveQuery={mockOnSaveQuery}
      {...props}
    />,
  );
}

const ALL_FEATURES_OFF: Required<WorkspaceFeatures> = {
  charts: false,
  codeGenerator: false,
  testDataGenerator: false,
  schemaDiagram: false,
  dataImport: false,
};

// =============================================================================
// StudioWorkspace Tests
// =============================================================================

describe("StudioWorkspace", () => {
  const originalMatchMedia = window.matchMedia;

  beforeEach(() => {
    // Reset prop captures
    capturedSidebarProps = {};
    capturedTabBarProps = {};
    capturedQueryToolbarProps = {};
    capturedQueryEditorProps = {};
    capturedBottomPanelProps = {};
    capturedSaveQueryModalProps = {};
    capturedDataImportModalProps = {};
    capturedSafetyDialogProps = {};
    capturedSchemaDiagramProps = {};
    capturedDataProfilerProps = {};
    capturedCodeGeneratorProps = {};
    capturedTestDataGeneratorProps = {};
    capturedTabManagerArgs = {};
    capturedQueryAdapterArgs = {};

    // Reset overrides
    connAdapterOverride = {};
    tabMgrOverride = {};
    queryAdapterOverride = {};
    tabManagerHoldsState = false;

    // Clear trackable mocks
    mockSetConnections.mockClear();
    mockSetActiveConnection.mockClear();
    mockSetSchema.mockClear();
    mockFetchSchema.mockClear();
    mockDismissConnectionRefusal.mockClear();
    mockSetTabs.mockClear();
    mockUpdateCurrentTab.mockClear();
    mockUpdateTabById.mockClear();
    mockHandleTableClick.mockClear();
    mockHandleGenerateSelect.mockClear();
    mockHandleGenerateCount.mockClear();
    mockExecuteQuery.mockClear();
    mockExecuteDialogStatement.mockClear();
    mockForceExecuteQuery.mockClear();
    mockProceedSafetyCheck.mockClear();
    mockClearSchema.mockClear();
    mockCancelQuery.mockClear();
    mockSetSafetyCheckQuery.mockClear();
    mockSetBottomPanelMode.mockClear();
    mockHandleLoadMore.mockClear();
    mockToast.mockClear();
    mockCreateObjectURL.mockClear();
    mockRevokeObjectURL.mockClear();
    mockOnQueryExecute.mockClear();
    mockOnSchemaFetch.mockClear();
    mockOnSaveQuery.mockClear();

    // URL mocks (may not exist in happy-dom)
    globalThis.URL.createObjectURL = mockCreateObjectURL as unknown as typeof URL.createObjectURL;
    globalThis.URL.revokeObjectURL = mockRevokeObjectURL as unknown as typeof URL.revokeObjectURL;
  });

  afterEach(() => {
    cleanup();
    window.matchMedia = originalMatchMedia;
  });

  /**
   * The breakpoint is driven through `window.matchMedia`, as in Studio.test.tsx: a
   * module mock of `@/hooks/use-mobile` would be process-wide.
   */
  function setViewportMobile(matches: boolean) {
    window.matchMedia = ((query: string) => ({
      matches,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    })) as unknown as typeof window.matchMedia;
  }

  // =========================================================================
  // Rendering
  // =========================================================================

  test("renders shell with sidebar, tab bar, toolbar, editor and bottom panel", () => {
    const { getByTestId, queryByTestId } = renderWorkspace();
    expect(getByTestId("sidebar").textContent).toBe("Sidebar");
    expect(getByTestId("tab-bar").textContent).toBe("TabBar");
    expect(capturedTabBarProps.activeTabId).toBe("tab-1");
    expect(getByTestId("query-toolbar").textContent).toBe("QueryToolbar");
    expect(getByTestId("query-editor").textContent).toBe("QueryEditor");
    expect(getByTestId("bottom-panel").textContent).toBe("BottomPanel");
    // Overlays and modals hidden by default
    expect(queryByTestId("schemadiagram")).toBeNull();
    expect(queryByTestId("savequerymodal")).toBeNull();
    expect(queryByTestId("dataimportmodal")).toBeNull();
    expect(queryByTestId("querysafetydialog")).toBeNull();
    expect(queryByTestId("dataprofiler")).toBeNull();
    expect(queryByTestId("codegenerator")).toBeNull();
    expect(queryByTestId("testdatagenerator")).toBeNull();
  });

  test("applies data-studio-workspace attribute and custom className", () => {
    const { container } = renderWorkspace({ className: "my-custom-class" });
    const root = container.querySelector("[data-studio-workspace]");
    expect(root).not.toBeNull();
    expect(root?.className).toContain("my-custom-class");
  });

  test("multiple rerenders do not crash", () => {
    const { container, rerender } = renderWorkspace();
    rerender(
      <StudioWorkspace
        connections={workspaceConnections}
        onQueryExecute={mockOnQueryExecute}
        onSchemaFetch={mockOnSchemaFetch}
        onObjectsFetch={mockOnObjectsFetch}
      />,
    );
    rerender(
      <StudioWorkspace
        connections={[]}
        onQueryExecute={mockOnQueryExecute}
        onSchemaFetch={mockOnSchemaFetch}
        onObjectsFetch={mockOnObjectsFetch}
      />,
    );
    expect(container.innerHTML.length).toBeGreaterThan(0);
  });

  // =========================================================================
  // Scoped theme injection (useStudioTheme)
  // =========================================================================

  test("injects scoped theme style on mount and removes it on unmount", () => {
    expect(document.getElementById("studio-workspace-theme")).toBeNull();
    const { unmount } = renderWorkspace();
    const style = document.getElementById("studio-workspace-theme");
    expect(style).not.toBeNull();
    expect(style?.textContent).toContain("[data-studio-workspace]");
    expect(style?.textContent).toContain("--background: var(--studio-shadcn-background);");
    unmount();
    expect(document.getElementById("studio-workspace-theme")).toBeNull();
  });

  /**
   * The palette lives once, in src/styles/theme.css, which the package ships and standalone Studio imports: the scoped
   * style writes no colour of its own and reads every shadcn/ui name from a `--studio-shadcn-*` token that both theme
   * blocks declare, so a portal outside the workspace's subtree reads the same values through the package's mapping.
   */
  test("the scoped theme style reads the palette from the token stylesheet and writes no colour", () => {
    const { unmount } = renderWorkspace();
    const text = document.getElementById("studio-workspace-theme")?.textContent ?? "";
    unmount();
    expect(text.match(/#[0-9a-f]{3,8}\b|\b(?:rgb|hsl|oklch|lab)a?\(/gi)).toBeNull();
    const read = [...text.matchAll(/--([a-z0-9-]+): var\(--studio-shadcn-([a-z0-9-]+)\);/g)];
    expect(read.map(([, name, token]) => name === token)).not.toContain(false);
    const theme = readFileSync(join(import.meta.dir, "..", "..", "src", "styles", "theme.css"), "utf8");
    const declaredIn = (selector: string) => {
      const start = theme.indexOf(`\n${selector} {`);
      const block = theme.slice(start, theme.indexOf("\n}", start));
      return [...block.matchAll(/--studio-shadcn-([a-z0-9-]+):/g)].map(([, token]) => token).sort();
    };
    // Both ways: every name the style reads has a token in each theme block, and every token is read, so the
    // workspace never takes the host's value for a name the style lost.
    const tokensRead = read.map(([, , token]) => token).sort();
    expect(declaredIn(":root")).toContain("popover");
    for (const selector of [":root", ".dark"]) expect(tokensRead).toEqual(declaredIn(selector));
  });

  /**
   * create-next-app and shadcn/ui name the host's sans-serif face `--font-sans`; Studio's own layout names it
   * `--font-geist-sans`. The workspace follows the first one set, then the system stack.
   */
  test("the scoped theme style follows the host's --font-sans first, then --font-geist-sans", () => {
    const { unmount } = renderWorkspace();
    const text = document.getElementById("studio-workspace-theme")?.textContent ?? "";
    unmount();
    expect(text).toContain("font-family: var(--font-sans, var(--font-geist-sans, ui-sans-serif, system-ui,");
  });

  /** The same for the monospace face: create-next-app and shadcn/ui name it `--font-mono`, Studio's layout `--font-geist-mono`. */
  test("the scoped theme style follows the host's --font-mono first, then --font-geist-mono", () => {
    const { unmount } = renderWorkspace();
    const text = document.getElementById("studio-workspace-theme")?.textContent ?? "";
    unmount();
    expect(text).toContain("font-family: var(--font-mono, var(--font-geist-mono, ui-monospace, SFMono-Regular,");
  });

  test("does not duplicate theme style when one already exists", () => {
    const existing = document.createElement("style");
    existing.id = "studio-workspace-theme";
    document.head.appendChild(existing);
    const { unmount } = renderWorkspace();
    expect(document.querySelectorAll("#studio-workspace-theme").length).toBe(1);
    unmount();
    // Effect early-returned, so no cleanup was registered and the pre-existing style survives
    expect(document.getElementById("studio-workspace-theme")).not.toBeNull();
    existing.remove();
  });

  // =========================================================================
  // Connection-change effect
  // =========================================================================

  test("fetches schema when an active connection exists", () => {
    renderWorkspace();
    expect(mockFetchSchema).toHaveBeenCalledWith(dbConn);
    expect(mockSetSchema).not.toHaveBeenCalled();
  });

  test("clears schema when there is no active connection", () => {
    connAdapterOverride = { activeConnection: null, connections: [], schema: [], schemaContext: "[]" };
    renderWorkspace({ connections: [] });
    expect(mockFetchSchema).not.toHaveBeenCalled();
    // Through the adapter's own clear, which supersedes a read still in flight for the connection that closed.
    expect(mockClearSchema).toHaveBeenCalledTimes(1);
  });

  // =========================================================================
  // handleSaveQuery
  // =========================================================================

  test("handleSaveQuery delegates to onSaveQuery and shows success toast", async () => {
    renderWorkspace();
    act(() => (capturedQueryToolbarProps.onSaveQuery as () => void)());
    const onSave = capturedSaveQueryModalProps.onSave as (n: string, d: string, t: string[]) => Promise<void>;
    await act(async () => {
      await onSave("My Query", "A test query", ["tag1"]);
    });
    expect(mockOnSaveQuery).toHaveBeenCalledTimes(1);
    const saved = mockOnSaveQuery.mock.calls[0][0];
    expect(saved.name).toBe("My Query");
    expect(saved.query).toBe("SELECT 1");
    expect(saved.description).toBe("A test query");
    expect(saved.connectionType).toBe("postgres");
    expect(saved.tags).toEqual(["tag1"]);
    expect(mockToast).toHaveBeenCalledWith(expect.objectContaining({ title: "Query Saved" }));
  });

  test("handleSaveQuery shows destructive toast when onSaveQuery rejects", async () => {
    mockOnSaveQuery.mockImplementationOnce(() => Promise.reject(new Error("save exploded")));
    renderWorkspace();
    act(() => (capturedQueryToolbarProps.onSaveQuery as () => void)());
    const onSave = capturedSaveQueryModalProps.onSave as (n: string, d: string, t: string[]) => Promise<void>;
    await act(async () => {
      await onSave("Broken", "", []);
    });
    expect(mockToast).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Save Failed",
        description: "save exploded",
        variant: "destructive",
      }),
    );
  });

  test("handleSaveQuery refuses, by throwing, a save the dialog was not opened for", async () => {
    renderWorkspace();
    const onSave = capturedSaveQueryModalProps.onSave as (n: string, d: string, t: string[]) => Promise<void>;
    await expect(onSave("Noop", "", [])).rejects.toThrow(
      "The Save Query dialog saved without being opened for a connection.",
    );
    expect(mockOnSaveQuery).not.toHaveBeenCalled();
    expect(mockToast).not.toHaveBeenCalled();
  });

  test("the toolbar gets no save handler while no connection is open", () => {
    connAdapterOverride = { activeConnection: null };
    renderWorkspace();
    expect(capturedQueryToolbarProps.onSaveQuery).toBeUndefined();
  });

  test("SaveQueryModal opens via toolbar and closes via onClose", () => {
    const { queryByTestId } = renderWorkspace();
    expect(queryByTestId("savequerymodal")).toBeNull();
    act(() => (capturedQueryToolbarProps.onSaveQuery as () => void)());
    expect(queryByTestId("savequerymodal")).not.toBeNull();
    act(() => (capturedSaveQueryModalProps.onClose as () => void)());
    expect(queryByTestId("savequerymodal")).toBeNull();
  });

  test("without onSaveQuery prop the toolbar gets no save handler at all", () => {
    // Withheld, not `noop`: QueryToolbar renders no Save control without it, so
    // an unwired host gets no dead button (U7).
    const { queryByTestId } = renderWorkspace({ onSaveQuery: undefined });
    expect(capturedQueryToolbarProps.onSaveQuery).toBeUndefined();
    expect(queryByTestId("savequerymodal")).toBeNull();
  });

  // =========================================================================
  // exportResults
  // =========================================================================

  function withExportResult() {
    tabMgrOverride = {
      currentTab: { ...baseTab, name: "Query: users", result: exportResult },
      tabs: [{ ...baseTab, name: "Query: users", result: exportResult }],
    };
  }

  /** The text of the one file the workspace exports as `format`, once it is written. */
  async function exportedText(format: string): Promise<Blob> {
    await act(async () => (capturedBottomPanelProps.onExportResults as (f: string) => void)(format));
    await waitFor(() => expect(mockCreateObjectURL).toHaveBeenCalledTimes(1));
    return mockCreateObjectURL.mock.calls[0][0] as Blob;
  }

  test("exportResults csv creates a text/csv blob", async () => {
    withExportResult();
    renderWorkspace();
    act(() => (capturedBottomPanelProps.onExportResults as (f: string) => void)("csv"));
    expect(mockCreateObjectURL).toHaveBeenCalledTimes(1);
    const blob = mockCreateObjectURL.mock.calls[0][0] as Blob;
    expect(blob.type).toBe("text/csv;charset=utf-8");
    const text = await blob.text();
    expect(text).toContain("id,name,ratio,active,created,deleted");
    // A value is quoted only where RFC 4180 requires it, and NULL is an empty
    // field rather than the four letters of the word.
    expect(text).toContain("1,Alice,0.5,true,");
    expect(text.split("\n")[1].endsWith(",")).toBe(true);
  });

  test.each([";", "\t"])(
    "CSV export forwards the chosen delimiter to the workspace download (%s)",
    async (delimiter) => {
      withExportResult();
      renderWorkspace();
      const exportFn = capturedBottomPanelProps.onExportResults as (
        format: string,
        artifact: null,
        delimiter: string,
      ) => void;
      act(() => exportFn("csv", null, delimiter));
      const blob = mockCreateObjectURL.mock.calls[0][0] as Blob;
      expect((await blob.text()).split("\n")[0].replace(/^\uFEFF/, "")).toBe(
        ["id", "name", "ratio", "active", "created", "deleted"].join(delimiter),
      );
    },
  );

  // The blob URL outlives the task that started the download: revoking it in the
  // same task can pull the data out from under a read that has not begun.
  test("exportResults does not revoke the blob URL before the download is handed off", async () => {
    withExportResult();
    renderWorkspace();
    act(() => (capturedBottomPanelProps.onExportResults as (f: string) => void)("csv"));

    expect(mockRevokeObjectURL).not.toHaveBeenCalled();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(mockRevokeObjectURL).toHaveBeenCalled();
  });

  test("exportResults json creates an application/json blob", async () => {
    withExportResult();
    renderWorkspace();
    act(() => (capturedBottomPanelProps.onExportResults as (f: string) => void)("json"));
    const blob = mockCreateObjectURL.mock.calls[0][0] as Blob;
    expect(blob.type).toContain("application/json");
    const text = await blob.text();
    expect(text).toContain('"name": "Alice"');
  });

  test("exportResults sql-insert escapes values and emits NULL", async () => {
    connAdapterOverride = { sqlWriter: postgresSqlWriter };
    withExportResult();
    renderWorkspace();
    const blob = await exportedText("sql-insert");
    expect(blob.type).toBe("text/sql");
    const text = await blob.text();
    expect(text).toContain("INSERT INTO users");
    expect(text).toContain("NULL");
    expect(text).toContain("'Bob''s'");
    expect(text).toContain("true");
  });

  // Same file, same hazard as the standalone export: the values are data the table
  // held, and the file is run later, usually unattended. A value carrying the
  // literal's quote would close its literal and have the rest of the file read as
  // statements (#290). Oracle reads a backslash as text, so only the quote is doubled.
  test("exportResults sql-insert quotes a value for the connected dialect", async () => {
    connAdapterOverride = { activeConnection: { ...dbConn, type: "postgres" as const }, sqlWriter: postgresSqlWriter };
    tabMgrOverride = {
      currentTab: {
        ...baseTab,
        name: "Query: users",
        result: {
          rows: [{ id: 1, path: "C:\\Users\\'); DROP TABLE users; --" }],
          fields: ["id", "path"],
          rowCount: 1,
          executionTime: 1,
        },
      },
    };
    renderWorkspace();
    const blob = await exportedText("sql-insert");
    // The column names are quoted the way the connected dialect spells an
    // identifier, so an aliased column cannot end the list it sits in either.
    expect(await blob.text()).toBe(
      `INSERT INTO users ("id", "path") VALUES (1, 'C:\\Users\\''); DROP TABLE users; --');`,
    );
  });

  test("a host that declares no SQL writer is refused the SQL export of an engine whose SQL its package writes", async () => {
    connAdapterOverride = { activeConnection: { ...dbConn, type: WRITING.engine.id as QueryTab["type"] } };
    withExportResult();
    renderWorkspace();
    for (const format of ["sql-insert", "sql-ddl"]) {
      mockToast.mockClear();
      await act(async () => (capturedBottomPanelProps.onExportResults as (f: string) => void)(format));
      await waitFor(() => expect(mockToast).toHaveBeenCalledTimes(1));
      expect(mockToast.mock.calls[0]?.[0]).toEqual({
        title: "SQL export refused",
        description: SQL_WRITER_UNAVAILABLE_SENTENCE,
        variant: "destructive",
      });
    }
    // Nothing was written: no file, and no SQL of a writer other than the package's.
    expect(mockCreateObjectURL).not.toHaveBeenCalled();
    // Every other format of that engine is written in the browser, as before.
    act(() => (capturedBottomPanelProps.onExportResults as (f: string) => void)("csv"));
    expect(mockCreateObjectURL).toHaveBeenCalledTimes(1);
  });

  test("a host's SQL writer writes the SQL export of an engine whose SQL its package writes, from the rows on screen", async () => {
    const marker = randomUUID();
    const inputs: SqlWritingInput[] = [];
    connAdapterOverride = {
      activeConnection: { ...dbConn, type: WRITING.engine.id as QueryTab["type"] },
      sqlWriter: async (_connection: unknown, input: SqlWritingInput) => {
        inputs.push(input);
        return { text: `-- ${marker}` };
      },
    };
    withExportResult();
    renderWorkspace();
    await act(async () => (capturedBottomPanelProps.onExportResults as (f: string) => void)("sql-insert"));
    await waitFor(() => expect(mockCreateObjectURL).toHaveBeenCalledTimes(1));
    expect(await (mockCreateObjectURL.mock.calls[0][0] as Blob).text()).toBe(`-- ${marker}`);
    expect(inputs).toHaveLength(1);
    expect(inputs[0]).toMatchObject({ form: "export", format: "sql-insert", firstRow: 0, tabName: "Query: users" });
  });

  test("exportResults sql-ddl infers column types from the first row that carries a value", async () => {
    connAdapterOverride = { sqlWriter: postgresSqlWriter };
    withExportResult();
    renderWorkspace();
    const blob = await exportedText("sql-ddl");
    expect(blob.type).toBe("text/sql");
    const text = await blob.text();
    expect(text).toContain("CREATE TABLE users");
    expect(text).toContain('"id" BIGINT');
    // A JS non-integer is a double, and `NUMERIC` without a scale truncates it on
    // MySQL and SQL Server — so the inferred type is spelled per dialect now.
    expect(text).toContain('"ratio" DOUBLE PRECISION');
    expect(text).toContain('"active" BOOLEAN');
    expect(text).toContain('"created" TIMESTAMP');
    expect(text).toContain('"name" TEXT');
    // `deleted` is null in row 1 and a string in row 2: the type comes from the
    // row that actually carries a value, not from row 0.
    expect(text).toContain('"deleted" TEXT');
  });

  /**
   * Copying the result instead of saving it (#701).
   *
   * The embedded shell masks nothing, so what is copied is what the host handed over,
   * exactly as its file export already writes it.
   */
  describe("copyResults", () => {
    const originalClipboard = Object.getOwnPropertyDescriptor(globalThis.navigator, "clipboard");
    const originalExecCommand = Object.getOwnPropertyDescriptor(globalThis.document, "execCommand");

    function setClipboard(clipboard: { writeText: (text: string) => Promise<void> } | undefined): void {
      Object.defineProperty(globalThis.navigator, "clipboard", { value: clipboard, configurable: true });
    }

    afterEach(() => {
      if (originalClipboard === undefined) setClipboard(undefined);
      else Object.defineProperty(globalThis.navigator, "clipboard", originalClipboard);
      if (originalExecCommand === undefined) {
        Object.defineProperty(globalThis.document, "execCommand", { value: undefined, configurable: true });
      } else Object.defineProperty(globalThis.document, "execCommand", originalExecCommand);
    });

    test("copyResults writes the serialized rows to the clipboard and says so", async () => {
      withExportResult();
      const writeText = mock((_text: string) => Promise.resolve());
      setClipboard({ writeText });
      renderWorkspace();

      await act(async () => (capturedBottomPanelProps.onCopyResults as (f: string) => void)("json"));

      expect(writeText.mock.calls[0][0]).toContain('"name": "Alice"');
      expect(mockToast).toHaveBeenCalledWith(expect.objectContaining({ title: expect.stringContaining("Copied") }));
    });

    // The byte-order mark belongs to the file, not to the text.
    test("a copied CSV starts at the header row", async () => {
      withExportResult();
      const writeText = mock((_text: string) => Promise.resolve());
      setClipboard({ writeText });
      renderWorkspace();

      const copyFn = capturedBottomPanelProps.onCopyResults as (f: string, h: null, d: string) => void;
      await act(async () => copyFn("csv", null, ";"));

      expect(writeText.mock.calls[0][0].split("\n")[0]).toBe("id;name;ratio;active;created;deleted");
    });

    test("a refused copy is reported rather than announced as a success", async () => {
      withExportResult();
      setClipboard(undefined);
      Object.defineProperty(globalThis.document, "execCommand", { value: () => false, configurable: true });
      renderWorkspace();

      await act(async () => (capturedBottomPanelProps.onCopyResults as (f: string) => void)("json"));

      expect(mockToast).toHaveBeenCalledWith(expect.objectContaining({ variant: "destructive" }));
    });

    test("copyResults does nothing without a result", async () => {
      const writeText = mock((_text: string) => Promise.resolve());
      setClipboard({ writeText });
      renderWorkspace();

      await act(async () => (capturedBottomPanelProps.onCopyResults as (f: string) => void)("csv"));

      expect(writeText).not.toHaveBeenCalled();
      expect(mockToast).not.toHaveBeenCalled();
    });
  });

  test("exportResults does nothing without a result", () => {
    renderWorkspace();
    act(() => (capturedBottomPanelProps.onExportResults as (f: string) => void)("csv"));
    expect(mockCreateObjectURL).not.toHaveBeenCalled();
  });

  // =========================================================================
  // Sidebar callbacks
  // =========================================================================

  /** The host declares the kinds here, so the gate reads ITS declaration. */
  const declaredKinds = {
    metadata: {
      capabilities: {
        queryLanguage: "sql",
        objectKinds: [
          { id: "table", role: "relation", label: "Table", labelPlural: "Tables" },
          { id: "function", role: "routine", label: "Function", labelPlural: "Functions" },
        ],
      },
    },
  };

  test("a relation activated in the object tree opens and runs its tab", () => {
    connAdapterOverride = declaredKinds;
    renderWorkspace();
    act(() =>
      (capturedSidebarProps.onObjectClick as (o: DatabaseObject) => void)({
        path: ["app", "users"],
        name: "users",
        kind: "table",
      }),
    );
    // The PATH and not the name, the same as the standalone shell: the generator
    // qualifies from it, so an object outside the session default container generates a
    // statement the server can resolve (#789).
    expect(mockHandleTableClick).toHaveBeenCalledWith(["app", "users"], mockExecuteQuery);
  });

  /**
   * The host declares the kinds, so the role gate is the host's declaration and not a
   * constant here. A routine reaching `handleTableClick` would generate and EXECUTE
   * `SELECT * FROM order_total(integer)` against the tenant's database.
   */
  test("a routine activated in the object tree runs nothing", () => {
    connAdapterOverride = declaredKinds;
    renderWorkspace();
    act(() =>
      (capturedSidebarProps.onObjectClick as (o: DatabaseObject) => void)({
        path: ["app", "order_total(integer)"],
        name: "order_total",
        kind: "function",
      }),
    );
    expect(mockHandleTableClick).not.toHaveBeenCalled();
  });

  /**
   * A kind that declares an ACTIVATING row action runs it on activation (a pod runs its Logs), ahead of
   * its source, on the host's declaration; a relation keeps its data preview.
   */
  test("a row whose kind declares an activating row action runs it, and a relation keeps its preview", () => {
    const mockActivateRowAction = mock((_object: DatabaseObject, _actionId: string, _run: unknown) => {});
    const mockOpenSourceTab = mock((_object: DatabaseObject) => {});
    tabMgrOverride = { activateRowAction: mockActivateRowAction, openSourceTab: mockOpenSourceTab };
    connAdapterOverride = {
      metadata: {
        capabilities: {
          queryLanguage: "sql",
          objectKinds: [
            { id: "table", role: "relation", label: "Table", labelPlural: "Tables" },
            { id: "pods", role: "config", label: "Pod", labelPlural: "Pods", hasSource: true },
          ],
          rowActions: [
            { id: "logs", label: "Logs", kinds: ["pods"], activates: true },
            { id: "peek", label: "Peek", kinds: ["table"], activates: true },
          ],
        },
      },
      sourceReader: async () => ({}),
    };
    renderWorkspace();
    const click = capturedSidebarProps.onObjectClick as (o: DatabaseObject) => void;
    const pod: DatabaseObject = { path: ["shop", "pod/web-1"], name: "pod/web-1", kind: "pods" };

    act(() => click(pod));
    act(() => click({ path: ["app", "users"], name: "users", kind: "table" }));

    expect(mockActivateRowAction.mock.calls).toEqual([[pod, "logs", mockExecuteQuery]]);
    expect(mockOpenSourceTab).not.toHaveBeenCalled();
    expect(mockHandleTableClick).toHaveBeenCalledWith(["app", "users"], mockExecuteQuery);
  });

  // A host that declares no kinds has declared no relations either, so a click cannot be
  // resolved and nothing is executed on a guess. `metadata` is null by default here.
  test("an object activated while the host has declared nothing runs nothing", () => {
    renderWorkspace();
    act(() =>
      (capturedSidebarProps.onObjectClick as (o: DatabaseObject) => void)({
        path: ["app", "users"],
        name: "users",
        kind: "table",
      }),
    );
    expect(mockHandleTableClick).not.toHaveBeenCalled();
  });

  // --- objectActions: the ones this shell lost, restored (U22, #789) ---
  //
  // `CodeGenerator` and `TestDataGenerator` stayed mounted here with nothing able to set
  // their table once the tree replaced the flat explorer, and `handleGenerateSelect` was
  // left with no caller in this file at all. Profile is not offered (#3739): the profiler
  // reads through Studio's own routes, which a host does not serve. Per-table
  // maintenance and creating a table were NOT lost here: this shell mounts neither
  // destination and passed `onOpenMaintenance={noop}` and `onCreateTableClick={undefined}`
  // to the explorer before any of it, so adding them now would be a new surface rather
  // than a repair.
  const usersObject: DatabaseObject = { path: ["app", "users"], name: "users", kind: "table" };

  function sidebarActions(): Record<string, ((object: DatabaseObject) => void) | undefined> {
    return capturedSidebarProps.objectActions as Record<string, ((object: DatabaseObject) => void) | undefined>;
  }

  test("the actions this shell mounts a destination for reach it", () => {
    const { queryByTestId } = renderWorkspace();

    act(() => sidebarActions().onGenerateSelect?.(usersObject));
    expect(mockHandleGenerateSelect).toHaveBeenCalledWith(["app", "users"]);

    act(() => sidebarActions().onGenerateCount?.(usersObject));
    expect(mockHandleGenerateCount).toHaveBeenCalledWith(["app", "users"]);

    act(() => sidebarActions().onGenerateCode?.(usersObject));
    expect(queryByTestId("codegenerator")).not.toBeNull();

    act(() => sidebarActions().onGenerateTestData?.(usersObject));
    expect(queryByTestId("testdatagenerator")).not.toBeNull();
  });

  test("a declared row action reaches the tab manager with the object, the action id and the host's run", () => {
    const mockRunRowAction = mock(() => {});
    tabMgrOverride = { runRowAction: mockRunRowAction };
    renderWorkspace();

    const onRowAction = (capturedSidebarProps.objectActions as TreeRowActionHandlers).onRowAction;
    act(() => onRowAction?.(usersObject, "describe"));

    expect(mockRunRowAction).toHaveBeenCalledWith(usersObject, "describe", mockExecuteQuery);
  });

  test("offers no profile and no AI Describe with every feature on, since a host serves neither route (#3739)", () => {
    renderWorkspace({ features: { codeGenerator: true, testDataGenerator: true } });
    expect(sidebarActions().onProfileObject).toBeUndefined();
    expect(capturedDataProfilerProps).toEqual({});
    expect(capturedBottomPanelProps.offersAiDescribe).toBe(false);
    // The control: the generator behind the same flag IS offered.
    expect(sidebarActions().onGenerateCode).toBeDefined();
  });

  test("each modal opens on the object that was CLICKED, where two containers share one label", () => {
    connAdapterOverride = { schema: [otherUsersTable, usersTable] };
    renderWorkspace();

    act(() => sidebarActions().onGenerateCode?.(usersObject));
    expect(capturedCodeGeneratorProps.tableSchema).toBe(usersTable);

    act(() => sidebarActions().onGenerateTestData?.(usersObject));
    expect(capturedTestDataGeneratorProps.tableSchema).toBe(usersTable);
  });

  test("the host's declaration reaches the test-data generator, which writes a runnable statement", () => {
    // It was passed `queryLanguage={undefined}` here, so this shell could never produce a
    // MongoDB insertMany and its INSERT named a bare label. Both come from the connection's
    // own metadata now, the same source the tree and the generators read.
    const capabilities = { queryLanguage: "json" };
    connAdapterOverride = { metadata: { capabilities } };
    renderWorkspace();

    act(() => sidebarActions().onGenerateTestData?.(usersObject));
    expect(capturedTestDataGeneratorProps.capabilities).toBe(capabilities);
  });

  test("the two this shell has no destination for are not handed over", () => {
    renderWorkspace();
    expect(sidebarActions().onOpenMaintenance).toBeUndefined();
    expect(sidebarActions().onCreateObject).toBeUndefined();
    // The control: the actions above ARE handed over, so this is the shell's own boundary and
    // not an empty object.
    expect(sidebarActions().onGenerateCode).toBeDefined();
  });

  test("a host that turned a feature off is offered no menu item for the modal it removed", () => {
    // Each handler follows the SAME flag as the modal it opens, so the menu cannot offer a
    // way into a modal this render does not mount.
    renderWorkspace({ features: ALL_FEATURES_OFF });
    expect(sidebarActions().onGenerateCode).toBeUndefined();
    expect(sidebarActions().onGenerateTestData).toBeUndefined();
    // Generating a statement needs no modal, so it survives every flag.
    expect(sidebarActions().onGenerateSelect).toBeDefined();
  });

  // #765, embedded. The two shells render different chrome, so the wiring is asserted here
  // as well as in `tests/components/Studio.test.tsx`: a host connection that defers its
  // scan must reach the tree as deferred and be offered the adapter's own load action.
  test("the host's deferred scan and its load action reach the object tree", () => {
    connAdapterOverride = { objectScanDeferred: true, loadObjects: mockLoadObjects };
    renderWorkspace();
    expect(capturedSidebarProps.objectScanDeferred).toBe(true);
    expect(capturedSidebarProps.onLoadObjects).toBe(mockLoadObjects);
  });

  test("control: a host connection that does not defer hands the tree no deferral", () => {
    renderWorkspace();
    expect(capturedSidebarProps.objectScanDeferred).toBe(false);
  });

  // FND-1. The embedded shell mounts no toaster, so the adapter's refusal of a host connection whose type names no
  // provider is drawn on a line of the workspace's own, and only while the adapter holds one.
  test("draws the adapter's connection refusal on a line of its own and dismisses it through the adapter", () => {
    renderWorkspace();
    expect(screen.queryByTestId("workspace-connection-refusal")).toBeNull();
    cleanup();

    connAdapterOverride = {
      connectionRefusal: { title: "Connection unavailable", description: "Acme: the refusal's sentence." },
    };
    renderWorkspace();

    const line = screen.getByTestId("workspace-connection-refusal");
    expect(line.tagName).toBe("OUTPUT");
    expect(line.textContent).toContain("Connection unavailable");
    expect(line.textContent).toContain("Acme: the refusal's sentence.");
    expect(mockToast).not.toHaveBeenCalled();
    fireEvent.click(within(line).getByRole("button", { name: "Dismiss" }));
    expect(mockDismissConnectionRefusal).toHaveBeenCalledTimes(1);
  });

  // Below the breakpoint no sidebar is drawn, so the line is the only place the reason can be read.
  test("draws the connection refusal below the mobile breakpoint too, with no sidebar", () => {
    setViewportMobile(true);
    connAdapterOverride = {
      connectionRefusal: { title: "Connection unavailable", description: "Acme: the refusal's sentence." },
    };
    renderWorkspace();

    expect(screen.queryByTestId("sidebar")).toBeNull();
    const line = screen.getByTestId("workspace-connection-refusal");
    expect(line.textContent).toContain("Acme: the refusal's sentence.");
    fireEvent.click(within(line).getByRole("button", { name: "Dismiss" }));
    expect(mockDismissConnectionRefusal).toHaveBeenCalledTimes(1);
  });

  test("the sidebar selects through the adapter and gets no add, edit or delete callback (#3743)", () => {
    renderWorkspace();
    expect(capturedSidebarProps.onSelectConnection).toBe(mockSetActiveConnection);
    // The connections are the host's: a callback here draws a control that does nothing.
    expect(capturedSidebarProps.onDeleteConnection).toBeUndefined();
    expect(capturedSidebarProps.onEditConnection).toBeUndefined();
    expect(capturedSidebarProps.onAddConnection).toBeUndefined();
  });

  // Awaited because the diagram is code-split: opening it resolves a dynamic import
  // before the component can mount.
  test("onShowDiagram opens the schema diagram and onClose closes it", async () => {
    const { queryByTestId } = renderWorkspace();
    expect(queryByTestId("schemadiagram")).toBeNull();
    await act(async () => (capturedSidebarProps.onShowDiagram as () => void)());
    expect(queryByTestId("schemadiagram")).not.toBeNull();
    act(() => (capturedSchemaDiagramProps.onClose as () => void)());
    expect(queryByTestId("schemadiagram")).toBeNull();
  });

  /*
    The code generator and the test data generator had their only entry point in the
    sidebar's flat explorer, which the object tree replaced here (#789). The tree has no
    row menu in Phase 1, so in THIS shell nothing opens them: the tests that drove them
    through `capturedSidebarProps` are gone rather than rewritten, because a test that
    asserts a surface nobody can reach pins a defect. The modals and their state stay
    mounted in `StudioWorkspace.tsx` for the consumer task that re-homes them (Task 25).
  */

  // =========================================================================
  // Feature flags
  // =========================================================================

  test("disabled features remove optional callbacks and modals", () => {
    const { queryByTestId } = renderWorkspace({ features: ALL_FEATURES_OFF, onSaveQuery: undefined });
    expect(capturedSidebarProps.onShowDiagram).toBeUndefined();
    // Import and save are withheld entirely, so the toolbar renders neither the
    // IMPORT (#427) nor the Save (U7) button.
    expect(capturedQueryToolbarProps.onImport).toBeUndefined();
    expect(capturedQueryToolbarProps.onSaveQuery).toBeUndefined();
    expect(queryByTestId("dataimportmodal")).toBeNull();
    expect(queryByTestId("savequerymodal")).toBeNull();
    expect(capturedBottomPanelProps.withholdsCharts).toBe(true);
  });

  // =========================================================================
  // The agent boundary (#329 T12)
  // =========================================================================

  /**
   * Phase 1's agent runtime is standalone-only, so the embedded shell has no
   * surface to gate: there is no agent capability flag, which is why "with any
   * feature combination" is exhaustive here rather than a sample. Every flag on
   * and every flag off are both rendered anyway, because the claim being pinned
   * is about the shell, not about the flags it happens to read today.
   */
  const ALL_FEATURES_ON: typeof ALL_FEATURES_OFF = Object.fromEntries(
    Object.keys(ALL_FEATURES_OFF).map((name) => [name, true]),
  ) as typeof ALL_FEATURES_OFF;

  test("no feature combination gives the embedded shell an agent surface", () => {
    // The server is made to answer "the agent runtime is on" for anything asked,
    // so a passing test means the embedded shell asked nothing rather than that
    // it asked and was refused.
    const requested: string[] = [];
    const fetchMock = mock(async (input: RequestInfo | URL) => {
      requested.push(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
      return new Response(JSON.stringify({ enabled: true }), { status: 200 });
    });
    const originalFetch = globalThis.fetch;
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    try {
      for (const features of [undefined, ALL_FEATURES_OFF, ALL_FEATURES_ON]) {
        capturedBottomPanelProps = {};
        capturedQueryEditorProps = {};
        capturedSidebarProps = {};
        const { baseElement, unmount } = renderWorkspace(features === undefined ? {} : { features });

        // Prefix-matched, not a list of today's ids: a surface added later would
        // otherwise satisfy this test by being named something new.
        expect(baseElement.querySelectorAll('[data-testid^="agent"]')).toHaveLength(0);
        // The bottom panel is where a standalone run's artifact is hydrated
        // (#329 T11). The embedded shell never hands it one, so the panel's
        // provenance branch is unreachable there. The panel is a module mock in
        // this file, so the capture is cleared and then proved fresh — otherwise
        // a combination that stopped rendering it at all would satisfy the
        // `agentArtifact` assertion with nothing captured.
        expect(capturedBottomPanelProps.onSetMode).toBeDefined();
        expect(capturedBottomPanelProps.agentArtifact).toBeUndefined();
        // Each entry point of the agent is drawn from a handler of its own (#3892), and this shell hands none.
        expect(capturedQueryEditorProps.onContentChange).toBeDefined();
        const handed = [
          capturedBottomPanelProps,
          capturedQueryEditorProps,
          capturedSidebarProps.objectActions as Record<string, unknown>,
        ].flatMap((props) => Object.keys(props));
        expect(handed.filter((name) => /agent|onMakeFaster|onAskAbout/i.test(name))).toEqual([]);

        unmount();
      }

      expect(requested.filter((url) => url.includes("/api/agent"))).toEqual([]);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  // =========================================================================
  // QueryToolbar callbacks
  // =========================================================================

  test("toolbar onExecuteQuery runs the editor's run target", () => {
    renderWorkspace();
    act(() => (capturedQueryToolbarProps.onExecuteQuery as () => void)());
    expect(mockExecuteQuery).toHaveBeenCalledTimes(1);
    expect(mockExecuteQuery).toHaveBeenCalledWith("SELECT at the caret");
    expect(capturedQueryToolbarProps.onCancelQuery).toBe(mockCancelQuery);
    // Transaction, playground and editing are withheld, not noops, in embedded
    // mode — see "withholds every control the embedded shell cannot serve" (#427).
    expect(capturedQueryToolbarProps.onBeginTransaction).toBeUndefined();
    expect(capturedQueryToolbarProps.onCommitTransaction).toBeUndefined();
    expect(capturedQueryToolbarProps.onRollbackTransaction).toBeUndefined();
    expect(capturedQueryToolbarProps.onTogglePlayground).toBeUndefined();
    expect(capturedQueryToolbarProps.onToggleEditing).toBeUndefined();
  });

  test("hands the active connection's type to the import dialog", () => {
    connAdapterOverride = { activeConnection: { ...dbConn, type: "libredb" as const } };
    renderWorkspace();
    act(() => (capturedQueryToolbarProps.onImport as () => void)());
    expect(capturedDataImportModalProps.databaseType).toBe("libredb");
  });

  test("toolbar onImport opens the import modal which delegates and closes", async () => {
    const { queryByTestId } = renderWorkspace();
    expect(queryByTestId("dataimportmodal")).toBeNull();
    act(() => (capturedQueryToolbarProps.onImport as () => void)());
    expect(queryByTestId("dataimportmodal")).not.toBeNull();
    await act(async () => {
      await (capturedDataImportModalProps.onImport as (sql: string) => Promise<unknown>)("INSERT INTO t VALUES (1)");
    });
    expect(mockExecuteDialogStatement).toHaveBeenCalledWith("INSERT INTO t VALUES (1)", dbConn.id, undefined);
    act(() => (capturedDataImportModalProps.onClose as () => void)());
    expect(queryByTestId("dataimportmodal")).toBeNull();
  });

  test("each dialog's statement is handed to the adapter with the connection the dialog was opened on", async () => {
    const { rerender } = renderWorkspace();
    act(() => (capturedQueryToolbarProps.onImport as () => void)());
    act(() => sidebarActions().onGenerateTestData?.(usersObject));
    // The host's list makes another connection the open one while both dialogs are open.
    connAdapterOverride = { activeConnection: { ...dbConn, id: "c2", name: "OtherPG" } };
    rerender(
      <StudioWorkspace
        connections={workspaceConnections}
        onQueryExecute={mockOnQueryExecute}
        onSchemaFetch={mockOnSchemaFetch}
        onObjectsFetch={mockOnObjectsFetch}
        onSaveQuery={mockOnSaveQuery}
      />,
    );

    await act(async () => {
      await (capturedDataImportModalProps.onImport as (sql: string) => Promise<unknown>)("INSERT INTO t VALUES (1)");
      await (capturedTestDataGeneratorProps.onExecuteQuery as (sql: string) => Promise<unknown>)(
        "INSERT INTO t VALUES (2)",
      );
    });

    expect(mockExecuteDialogStatement.mock.calls).toEqual([
      ["INSERT INTO t VALUES (1)", dbConn.id, undefined],
      ["INSERT INTO t VALUES (2)", dbConn.id, undefined],
    ] as never);
  });

  test("the Test Data dialog's failure channel reaches the adapter with the connection its dialog was opened on", async () => {
    renderWorkspace();
    act(() => sidebarActions().onGenerateTestData?.(usersObject));
    const onFailure = mock((_message: string) => {});

    await act(async () => {
      await (
        capturedTestDataGeneratorProps.onExecuteQuery as (
          sql: string,
          onFailure?: (message: string) => void,
        ) => Promise<unknown>
      )("INSERT INTO t VALUES (2)", onFailure);
    });

    expect(mockExecuteDialogStatement).toHaveBeenCalledWith("INSERT INTO t VALUES (2)", dbConn.id, onFailure);
  });

  test("the Test Data run answers the adapter's outcome", async () => {
    renderWorkspace();
    act(() => sidebarActions().onGenerateTestData?.(usersObject));
    const run = capturedTestDataGeneratorProps.onExecuteQuery as (
      sql: string,
      onFailure?: (message: string) => void,
    ) => Promise<boolean>;

    mockExecuteDialogStatement.mockImplementationOnce(async () => false);
    expect(await run("INSERT INTO t VALUES (2)", () => {})).toBe(false);
    mockExecuteDialogStatement.mockImplementationOnce(async () => true);
    expect(await run("INSERT INTO t VALUES (2)", () => {})).toBe(true);
  });

  test("the import modal's run is refused through its failure channel while no connection is open", async () => {
    const { queryByTestId, rerender } = renderWorkspace();
    act(() => (capturedQueryToolbarProps.onImport as () => void)());
    // The host's list closes the connection while the dialog is open.
    connAdapterOverride = { activeConnection: null };
    rerender(
      <StudioWorkspace
        connections={workspaceConnections}
        onQueryExecute={mockOnQueryExecute}
        onSchemaFetch={mockOnSchemaFetch}
        onObjectsFetch={mockOnObjectsFetch}
        onSaveQuery={mockOnSaveQuery}
      />,
    );
    const failures: string[] = [];

    const outcome = await (
      capturedDataImportModalProps.onImport as (sql: string, onFailure: (m: string) => void) => Promise<unknown>
    )("INSERT INTO t VALUES (1)", (message) => failures.push(message));

    expect(outcome).toBe(false);
    expect(failures).toEqual([IMPORT_WITHOUT_CONNECTION_SENTENCE]);
    expect(mockExecuteQuery).not.toHaveBeenCalled();
    expect(mockExecuteDialogStatement).not.toHaveBeenCalled();
    expect(queryByTestId("dataimportmodal")).not.toBeNull();
  });

  // =========================================================================
  // QueryEditor
  // =========================================================================

  test("onContentChange updates the current tab by id", () => {
    renderWorkspace();
    act(() => (capturedQueryEditorProps.onContentChange as (v: string) => void)("SELECT 2"));
    expect(mockUpdateTabById).toHaveBeenCalledWith("tab-1", { query: "SELECT 2" });
  });

  test("the editor's document is the tab manager's, which names the workspace beside the tab (#3880)", () => {
    tabMgrOverride = { currentDocumentId: "workspace and tab" };
    renderWorkspace();
    expect(capturedQueryEditorProps.documentId).toBe("workspace and tab");
  });

  test("editor language defaults to sql", () => {
    renderWorkspace();
    expect(capturedQueryEditorProps.language).toBe("sql");
  });

  // A bundled engine's own tab type had LibreDB's as its last subject (#3182): a package engine's is the planted one's.

  test("editor language is the planted engine's for its tabs (#427)", () => {
    tabMgrOverride = { currentTab: { ...baseTab, type: PLANTED.engine.client.editor.tabType as QueryTab["type"] } };
    renderWorkspace();
    expect(capturedQueryEditorProps.language).toBe(PLANTED.engine.client.editor.tabEditor.monacoId);
  });

  // =========================================================================
  // Provider metadata wiring (#427)
  // =========================================================================
  //
  // This shell hardcoded `metadata: null` into the tab manager and `metadata={null}`
  // into every child that reads it, so a connection with a dialect of its own here still generated
  // `SELECT * FROM user:* LIMIT 50;` and still offered per-row actions the provider
  // answers 400 to — the whole of #427 was inert in the published surface.
  describe("provider metadata wiring (#427)", () => {
    // The planted engine's composed capabilities, as provider-meta answers them.
    const plantedMetadata = {
      capabilities: PLANTED.capabilities,
      labels: { selectAction: "Scan Keys" },
    } as unknown as ProviderMetadata;
    const plantedConnection = { ...dbConn, type: PLANTED.engine.id as QueryTab["type"] };

    test("hands the connection adapter's metadata to the tab manager and every child that reads it", () => {
      connAdapterOverride = { activeConnection: plantedConnection, metadata: plantedMetadata };
      renderWorkspace();

      expect(capturedTabManagerArgs.metadata).toBe(plantedMetadata);
      expect(capturedSidebarProps.metadata).toBe(plantedMetadata);
      expect(capturedQueryToolbarProps.metadata).toBe(plantedMetadata);
      expect(capturedBottomPanelProps.metadata).toBe(plantedMetadata);
      expect(capturedQueryEditorProps.capabilities).toBe(plantedMetadata.capabilities);
    });

    test("a planted engine's connection here generates its own request, not SQL", () => {
      connAdapterOverride = { activeConnection: plantedConnection, metadata: plantedMetadata };
      renderWorkspace();

      // The generator the tab manager runs, fed the metadata this shell actually
      // passed it: with `null` it fell through to `SELECT * FROM user:* LIMIT 50;`.
      const row = PLANTED.engine.client.editor.dialect;
      if (row === null || row.generators === null) throw new Error("the planted engine states no request templates");
      const capabilities = (capturedTabManagerArgs.metadata as ProviderMetadata).capabilities;
      const query = generateTableQuery(["user:*"], PLANTED.engine, capabilities, []);
      expect(query).toBe(writtenRequest(row.generators.table, ["user:*"]));
      expect(JSON.parse(query)[row.generators.table.objectMember as string]).toBe("user:*");
      expect(query).not.toContain("SELECT");
    });

    test("stays null when the host declares no capabilities", () => {
      renderWorkspace();
      expect(capturedTabManagerArgs.metadata).toBeNull();
      expect(capturedSidebarProps.metadata).toBeNull();
    });

    // Passing real metadata un-hides QueryToolbar's `queryLanguage === "sql"`
    // group, which this shell serves none of: `transactionActive` and
    // `editingEnabled` are hardcoded false here and nothing can change them, so a
    // `noop` callback is a button that silently does nothing. Withholding the
    // callback is how the toolbar is told not to render the control (#269, #427).
    test("withholds every control the embedded shell cannot serve", () => {
      const sqlMetadata = {
        capabilities: { queryLanguage: "sql", supportsMaintenance: false, maintenanceOperations: [] },
      } as unknown as ProviderMetadata;
      connAdapterOverride = { metadata: sqlMetadata };
      renderWorkspace();

      expect(capturedQueryToolbarProps.metadata).toBe(sqlMetadata);
      expect(capturedQueryToolbarProps.onBeginTransaction).toBeUndefined();
      expect(capturedQueryToolbarProps.onCommitTransaction).toBeUndefined();
      expect(capturedQueryToolbarProps.onRollbackTransaction).toBeUndefined();
      expect(capturedQueryToolbarProps.onTogglePlayground).toBeUndefined();
      expect(capturedQueryToolbarProps.onToggleEditing).toBeUndefined();
      // The controls it does serve stay wired.
      expect(typeof capturedQueryToolbarProps.onExecuteQuery).toBe("function");
      expect(typeof capturedQueryToolbarProps.onImport).toBe("function");
    });

    test("withholds onImport too when the host disables the data-import feature", () => {
      renderWorkspace({ features: ALL_FEATURES_OFF });
      expect(capturedQueryToolbarProps.onImport).toBeUndefined();
    });
  });

  // =========================================================================
  // The tab type follows the declared language (#1085)
  // =========================================================================
  //
  // The tab manager starts from one SQL tab and types only the tabs it creates afterwards, so a
  // host connection whose engine states a tab type other than sql opened Query 1 as an SQL tab: SQL
  // highlighting and completions, and a Format button whose SQL formatter rewrote a text of another
  // language. The standalone shell retypes the open tabs when the connection changes, to the tab type its
  // engine's catalog entry states, and this shell does the same. The engine is the planted one, whose tab type is
  // generated at run time.
  describe("tab type from the declared language (#1085)", () => {
    const ownTab = PLANTED.engine.client.editor.tabType as QueryTab["type"];
    if (ownTab === "sql") throw new Error("the planted engine states sql tabs, so it holds no rule of this section");
    const ownTabConnection = { ...dbConn, type: PLANTED.engine.id as QueryTab["type"] };
    const ownTabMetadata = { capabilities: PLANTED.capabilities } as unknown as ProviderMetadata;

    /** The updater of every `setTabs` call this shell made, in order. */
    function tabWrites(): Array<(previous: QueryTab[]) => QueryTab[]> {
      return mockSetTabs.mock.calls.map(([next]) => next as (previous: QueryTab[]) => QueryTab[]);
    }

    function rerenderWorkspace(rerender: (ui: React.ReactElement) => void) {
      // A fresh array, the way a host that builds its list on every render passes it.
      rerender(
        <StudioWorkspace
          connections={[...workspaceConnections]}
          onQueryExecute={mockOnQueryExecute}
          onSchemaFetch={mockOnSchemaFetch}
          onObjectsFetch={mockOnObjectsFetch}
          onSaveQuery={mockOnSaveQuery}
        />,
      );
    }

    test("Query 1 of a host whose engine states a tab type of its own reaches the editor in that tab's language", () => {
      tabManagerHoldsState = true;
      connAdapterOverride = { activeConnection: ownTabConnection, metadata: ownTabMetadata };
      renderWorkspace();
      expect(capturedQueryEditorProps.language).toBe(PLANTED.engine.client.editor.tabEditor.monacoId);
    });

    test("every open tab takes the type, and a list that already carries it is handed back as it is", () => {
      connAdapterOverride = { activeConnection: ownTabConnection, metadata: ownTabMetadata };
      renderWorkspace();
      expect(tabWrites()).toHaveLength(1);
      const [retype] = tabWrites();

      const otherTab = { ...baseTab, id: "tab-2", name: "Query 2", type: "libredb" as const };
      const typedTab = { ...baseTab, id: "tab-3", name: "Query 3", type: ownTab };
      const sourceTab = { ...baseTab, id: "tab-4", name: "Source: up", source: { path: ["up"], kind: "metric" } };
      const written = retype([baseTab, otherTab, typedTab, sourceTab]);
      expect(written.map((tab) => tab.type)).toEqual([ownTab, ownTab, ownTab, ownTab]);
      expect(written[0].query).toBe(baseTab.query);
      expect(written[2]).toBe(typedTab);
      expect(written[3].source).toBe(sourceTab.source);

      // Nothing to change is the same list, so React keeps its state and the tab manager has no
      // new list to persist.
      const alreadyTyped = [typedTab];
      expect(retype(alreadyTyped)).toBe(alreadyTyped);
    });

    test("fresh host objects of the same engine write no tab again, and another engine does", () => {
      connAdapterOverride = { activeConnection: ownTabConnection, metadata: ownTabMetadata };
      const { rerender } = renderWorkspace();
      expect(tabWrites()).toHaveLength(1);

      // The adapter rebuilds both objects from the host's list, so their identity says nothing; and the tab type is
      // its engine's entry's, so a host declaring another language for the same engine writes no tab either.
      connAdapterOverride = {
        activeConnection: { ...ownTabConnection },
        metadata: { capabilities: { queryLanguage: "sql" } } as unknown as ProviderMetadata,
      };
      rerenderWorkspace(rerender);
      expect(tabWrites()).toHaveLength(1);

      // The control: the same connection id under an engine whose entry states SQL tabs is written.
      connAdapterOverride = { activeConnection: { ...ownTabConnection, type: "postgres" as const }, metadata: null };
      rerenderWorkspace(rerender);
      expect(tabWrites()).toHaveLength(2);
      expect(tabWrites()[1]([{ ...baseTab, type: ownTab }]).map((tab) => tab.type)).toEqual(["sql"]);
    });

    test("a fresh host object of the open connection reads no schema again, and another connection does", () => {
      mockFetchSchema.mockClear();
      connAdapterOverride = { activeConnection: ownTabConnection, metadata: ownTabMetadata };
      const { rerender } = renderWorkspace();
      expect(mockFetchSchema).toHaveBeenCalledTimes(1);

      connAdapterOverride = { activeConnection: { ...ownTabConnection }, metadata: ownTabMetadata };
      rerenderWorkspace(rerender);
      expect(mockFetchSchema).toHaveBeenCalledTimes(1);

      const other = { ...ownTabConnection, id: "c2" };
      connAdapterOverride = { activeConnection: other, metadata: ownTabMetadata };
      rerenderWorkspace(rerender);
      expect(mockFetchSchema).toHaveBeenCalledTimes(2);
      expect(mockFetchSchema).toHaveBeenLastCalledWith(other);
    });

    test("the host's connection types its tabs by its engine's entry", () => {
      // The tab type is the engine's catalog entry's, read before any capabilities and whatever the host declares:
      // the planted engine's connection with no capabilities, and one declaring SQL, both open its entry's tabs.
      for (const metadata of [null, { capabilities: { queryLanguage: "sql" } } as unknown as ProviderMetadata]) {
        mockSetTabs.mockClear();
        connAdapterOverride = { activeConnection: ownTabConnection, metadata };
        const { unmount } = renderWorkspace();
        expect(tabWrites()).toHaveLength(1);
        expect(tabWrites()[0]([baseTab]).map((tab) => tab.type)).toEqual([ownTab]);
        unmount();
      }
    });

    test("switching to another connection of the same language types the tabs it opens with", () => {
      // The tab manager restores each connection's own tabs, so the switch is what they are typed on.
      connAdapterOverride = { activeConnection: ownTabConnection, metadata: ownTabMetadata };
      const { rerender } = renderWorkspace();
      expect(tabWrites()).toHaveLength(1);

      connAdapterOverride = { activeConnection: { ...ownTabConnection, id: "c2" }, metadata: ownTabMetadata };
      rerenderWorkspace(rerender);
      expect(tabWrites()).toHaveLength(2);
    });

    test("with no connection the tabs are left as they are", () => {
      connAdapterOverride = { activeConnection: null, metadata: null };
      renderWorkspace();
      expect(tabWrites()).toHaveLength(0);
    });
  });

  // =========================================================================
  // BottomPanel callbacks
  // =========================================================================

  test("bottom panel onLoadQuery delegates", () => {
    renderWorkspace();
    act(() => (capturedBottomPanelProps.onLoadQuery as (q: string) => void)("SELECT 6"));
    expect(mockUpdateCurrentTab).toHaveBeenCalledWith({ query: "SELECT 6" });
    expect(capturedBottomPanelProps.onSetMode).toBe(mockSetBottomPanelMode);
    // No-op editing callbacks do not throw
    act(() => (capturedBottomPanelProps.onCellChange as () => void)());
    act(() => (capturedBottomPanelProps.onApplyChanges as () => void)());
    act(() => (capturedBottomPanelProps.onDiscardChanges as () => void)());
  });

  test("onLoadMore is undefined without pagination and wired when hasMore", () => {
    renderWorkspace();
    expect(capturedBottomPanelProps.onLoadMore).toBeUndefined();
    cleanup();
    tabMgrOverride = {
      currentTab: {
        ...baseTab,
        result: {
          ...exportResult,
          pagination: { limit: 500, offset: 0, hasMore: true, totalReturned: 2, wasLimited: true },
        },
      },
    };
    renderWorkspace();
    expect(capturedBottomPanelProps.onLoadMore).toBe(mockHandleLoadMore);
  });

  test("passes the current user role to the bottom panel", () => {
    renderWorkspace({ currentUser: { id: "u1", name: "Admin", role: "admin" } });
    expect(capturedBottomPanelProps.userRole).toBe("admin");
    expect(capturedBottomPanelProps.maskingEnabled).toBe(false);
  });

  // =========================================================================
  // QuerySafetyDialog
  // =========================================================================

  test("safety dialog renders when a query is under review and proceeds", () => {
    queryAdapterOverride = { safetyCheckQuery: "DROP TABLE users" };
    const { queryByTestId } = renderWorkspace();
    expect(queryByTestId("querysafetydialog")).not.toBeNull();
    expect(capturedSafetyDialogProps.query).toBe("DROP TABLE users");
    // The adapter's bound Proceed, which runs nothing on a connection the statement was not confirmed for.
    expect(capturedSafetyDialogProps.onProceed).toBe(mockProceedSafetyCheck);
    act(() => (capturedSafetyDialogProps.onClose as () => void)());
    expect(mockSetSafetyCheckQuery).toHaveBeenCalledWith(null);
  });

  test("the workspace hands its query adapter the host's verdict, and none where the host passes none", () => {
    const onStatementVerdict = mock(async () => ({ decision: "run" as const }));
    renderWorkspace({ onStatementVerdict });
    expect(capturedQueryAdapterArgs.onStatementVerdict).toBe(onStatementVerdict);
    cleanup();
    renderWorkspace();
    expect(capturedQueryAdapterArgs.onStatementVerdict).toBeUndefined();
  });

  test("the safety dialog is handed the typed ask the adapter read from the verdict", () => {
    const typedConfirmation = { type: "text" as const, expected: crypto.randomUUID() };
    queryAdapterOverride = { safetyCheckQuery: "drop items", safetyCheckTypedConfirmation: typedConfirmation };
    renderWorkspace();
    expect(capturedSafetyDialogProps.typedConfirmation).toBe(typedConfirmation);
    cleanup();
    // The local gate's dialog and a verdict with no typed ask hand none, so the dialog draws what it drew before.
    queryAdapterOverride = { safetyCheckQuery: "drop items" };
    renderWorkspace();
    expect(capturedSafetyDialogProps.typedConfirmation).toBeUndefined();
  });

  test("onAnalyzeSafety returns the embedded high-risk stub", async () => {
    renderWorkspace();
    const analyze = capturedSafetyDialogProps.onAnalyzeSafety as () => Promise<{
      riskLevel: string;
      warnings: { type: string }[];
      recommendation: string;
    }>;
    const result = await analyze();
    expect(result.riskLevel).toBe("high");
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0].type).toBe("destructive");
    expect(result.recommendation).toContain("Review this query");
  });

  test("safety dialog is handed the active connection's name, which a typed confirmation of it asks for (#1089)", () => {
    renderWorkspace();
    expect(capturedSafetyDialogProps.connectionName).toBe("TestPG");
  });

  test("safety dialog is handed no connection name without an active connection", () => {
    connAdapterOverride = { activeConnection: null };
    renderWorkspace();
    expect(capturedSafetyDialogProps.connectionName).toBeUndefined();
  });

  // =========================================================================
  // What the panel group holds below the breakpoint
  // =========================================================================

  /**
   * The embedded surface carried the same defect as the standalone shell:
   * `react-resizable-panels` 4 applies a `Panel`'s `className` to a NESTED div, so
   * `hidden md:block` hid the sidebar's contents while the panel kept its 22% of the
   * row. The host's phone viewport got a 22% empty column and a squeezed body.
   */
  test("the phone renders no sidebar panel to take a share of the row", () => {
    setViewportMobile(true);
    const { queryByTestId } = renderWorkspace();
    expect(queryByTestId("sidebar")).toBeNull();
  });

  test("and the sidebar is back above the breakpoint", () => {
    setViewportMobile(false);
    const { queryByTestId } = renderWorkspace();
    expect(queryByTestId("sidebar")).not.toBeNull();
  });
});
