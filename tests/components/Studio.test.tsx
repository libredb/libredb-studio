import "../setup-dom";
import "../helpers/mock-sonner";
import { mockRouterPush } from "../helpers/mock-navigation";

import { describe, test, expect, afterEach, beforeEach, mock } from "bun:test";
import { cleanup, act, fireEvent, waitFor, within } from "@testing-library/react";
import { defaultClientCatalog, renderWithEngineCatalog as render } from "../helpers/engine-catalog";
import { craftedCatalog, engineIn, plantedEditorEngine } from "../helpers/planted-editor-engine";
import { plantedClientCatalog, publishedPlantedClientCatalog } from "../helpers/planted-client-catalog";
import { plantedEngineId } from "../helpers/generator-engine";
import { plantedSqlEngine, withBacktickSqlWriting } from "../helpers/planted-sql-engine";
import { withSqlWritingFacts } from "../helpers/package-catalog";
import { IDLE, IDLE_SENTENCE, withNotInUse } from "../helpers/engine-not-in-use";
import { engineOfRow, enginesAnswer, savedVersion, unusedRow } from "../helpers/engines-page-ui";
import React from "react";
// What `lazyRetry` throws when a split view's chunk never arrives, so the fixtures below fail the way production does.
import { ChunkLoadError } from "@/lib/lazy";
import { setupMonacoMock, setupRechartssMock, setupXYFlowMock, setupFramerMotionMock } from "../helpers/mock-monaco";

// Setup heavy library mocks before any component imports
setupMonacoMock();
setupRechartssMock();
setupXYFlowMock();
setupFramerMotionMock();

// ---- Module-level prop capture for child components ----
let capturedSidebarProps: Record<string, unknown> = {};
let capturedQueryExecParams: Record<string, unknown> = {};
let capturedBottomPanelProps: Record<string, unknown> = {};
let capturedQueryToolbarProps: Record<string, unknown> = {};
let capturedConnectionModalProps: Record<string, unknown> = {};
let capturedSaveQueryModalProps: Record<string, unknown> = {};
let capturedCommandPaletteProps: Record<string, unknown> = {};
let capturedSafetyDialogProps: Record<string, unknown> = {};
let capturedMobileHeaderProps: Record<string, unknown> = {};
let capturedDesktopHeaderProps: Record<string, unknown> = {};
let capturedTabBarProps: Record<string, unknown> = {};
let capturedSchemaExplorerProps: Record<string, unknown> = {};
let capturedConnectionsListProps: Record<string, unknown> = {};
let capturedQueryEditorProps: Record<string, unknown> = {};
let capturedMobileNavProps: Record<string, unknown> = {};
let capturedAgentPanelProps: Record<string, unknown> = {};
let setUpIsHidden: boolean | undefined;
// The three modals the row menu opens. What they were HANDED is the whole of Task 35: the
// shell used to hand them a label and resolve it with a find-by-name (#789).
let capturedProfilerProps: Record<string, unknown> = {};
let capturedCodeGenProps: Record<string, unknown> = {};
let capturedTestDataProps: Record<string, unknown> = {};
let capturedCreateTableProps: Record<string, unknown> = {};
let originalFetch: typeof globalThis.fetch;
let originalMatchMedia: typeof window.matchMedia;

// ---- Trackable mock functions (shared across mocks + assertions) ----

// Auth
const mockHandleLogout = mock(() => {});
// Connection Manager
const mockSetConnections = mock(() => {});
/** The hook's setter answers whether it selected: true for every pick here unless a test refuses one (FND-1). */
const mockSetActiveConnection = mock<(next: unknown) => boolean>(() => true);
const mockFetchSchema = mock(() => {});
const mockLoadObjects = mock(() => {});
const mockMarkActiveUsed = mock(() => {});
const mockReadRunControls = mock(() => Promise.resolve());
const mockActivateFallback = mock(() => {});
// Tab Manager
const mockSetTabs = mock(() => {});
const mockSetActiveTabId = mock(() => {});
const mockSetEditingTabId = mock(() => {});
const mockSetEditingTabName = mock(() => {});
const mockAddTab = mock(() => {});
const mockCloseTab = mock(() => {});
const mockUpdateCurrentTab = mock(() => {});
const mockUpdateTabById = mock(() => {});
const mockHandleTableClick = mock(() => {});
const mockHandleGenerateSelect = mock(() => {});
const mockHandleGenerateCount = mock(() => {});
// Transaction Control
const mockResetTransactionState = mock(() => {});
const mockSetPlaygroundMode = mock(() => {});
// Query Execution
const mockExecuteQuery = mock(() => {});
const mockRunEditorStatement = mock((_query: string) => {});
const mockForceExecuteQuery = mock(() => {});
const mockProceedSafetyCheck = mock(() => {});
const mockCancelQuery = mock(() => {});
const mockSetSafetyCheckQuery = mock(() => {});
const mockSetBottomPanelMode = mock(() => {});
const mockHandleLoadMore = mock(() => {});
// Inline Editing
const mockSetEditingEnabled = mock(() => {});
const mockHandleCellChange = mock(() => {});
const mockHandleApplyChanges = mock(() => {});
const mockHandleDiscardChanges = mock(() => {});
// Toast
const mockToast = mock((_params?: unknown) => {});
// Named rather than inline in the module mock below, because one test turns masking ON
// for the length of that test: an inline `mock(() => false)` has no handle to do it.
const mockShouldMask = mock(() => false);
const NO_MASKING = {
  enabled: false,
  patterns: [] as MaskingPattern[],
  roles: {
    admin: { canToggleMasking: true, canRevealValues: true },
    user: { canToggleMasking: false, canRevealValues: false },
  },
};
const mockLoadMaskingConfig = mock(() => NO_MASKING);
const mockApplyMaskingToRows = mock((rows: unknown, _fields?: unknown, _masked?: unknown) => rows);
const mockDetectSensitiveColumns = mock(() => new Map<string, unknown>());
// Storage
const mockStorageSaveConnection = mock(() => {});
const mockStorageGetConnections = mock(() => [] as unknown[]);
const mockStorageDeleteConnection = mock(() => {});
const mockStorageSaveQuery = mock(() => {});
const mockStorageGetFavoriteConnectionIds = mock(() => [] as string[]);
const mockStorageToggleFavoriteConnection = mock(() => [] as string[]);
const mockStorageGetConnectionOrder = mock(() => [] as string[]);
const mockStorageSetConnectionOrder = mock(() => {});
const mockStorageGetConnectionGroups = mock(() => [] as unknown[]);
const mockStorageSetConnectionGroups = mock((_groups: unknown[]) => {});
// Data Masking
const mockSaveMaskingConfig = mock(() => {});
const mockRefreshMaskingPolicy = mock(async () => {});
let maskingPolicyReady = true;
let maskingPolicyFailed = false;
// URL (for export tests)
const mockCreateObjectURL = mock(() => "blob:mock-url");
const mockRevokeObjectURL = mock(() => {});
// Stable defaults the stubs hand back every render. The REAL hooks hold these in `useState`,
// so their identity survives a keystroke; a fresh literal here would make the X5 keystroke
// test read a changed prop that no real render produces.
const STABLE_USER = { username: "admin", role: "admin" };
const EMPTY_SCHEMA: unknown[] = [];
const NO_UNAVAILABLE_SAMPLES: unknown[] = [];
const EMPTY_PENDING_CHANGES: unknown[] = [];

// ---- Hook override objects (spread into mock returns per-test) ----
let connMgrOverride: Record<string, unknown> = {};
let tabMgrOverride: Record<string, unknown> = {};
let queryExecOverride: Record<string, unknown> = {};
let authOverride: Record<string, unknown> = {};
let editingOverride: Record<string, unknown> = {};
let capabilitiesOverride: Record<string, unknown> = {};
let metadataOverride: Record<string, unknown> = {};
let txnOverride: Record<string, unknown> = {};
let storageSyncOverride: Record<string, unknown> = {};
// The split views whose stub throws on render (X5). A throw from the lazy component lands
// where a rejected import does, at the lazy element, so it reaches the same boundary.
const failingSplitViews = new Set<"diagram" | "connection-dialog" | "schema-explorer">();

// ---- Mock all hooks ----

mock.module("@/hooks/use-auth", () => ({
  useAuth: mock(() => ({
    user: STABLE_USER,
    isAdmin: true,
    handleLogout: mockHandleLogout,
    ...authOverride,
  })),
}));

const mockSetActiveCatalog = mock((_: string) => {});
const mockStorageSetActiveCatalog = mock((_id: string, _catalog: string) => {});
/** Stable, as the hook's own are, so the memoized panel keeps its props. */
const OWN_CONNECTIONS_PENDING = { state: "pending" } as const;
const mockStorageFlush = mock(async () => ({ ok: true }) as const);

mock.module("@/hooks/use-connection-manager", () => ({
  useConnectionManager: mock(() => ({
    connections: [],
    servedSeeds: { loaded: true, seeds: [] },
    activeConnection: null,
    schema: EMPTY_SCHEMA,
    schemaContext: "[]",
    // A connection that names its own database lists none (#1530). Stable references, as the
    // hook's own are, so a keystroke hands the sidebar the props it already had.
    activeCatalog: undefined,
    setActiveCatalog: mockSetActiveCatalog,
    isLoadingSchema: false,
    setConnections: mockSetConnections,
    setActiveConnection: mockSetActiveConnection,
    fetchSchema: mockFetchSchema,
    objectScanDeferred: false,
    loadObjects: mockLoadObjects,
    activeAwaitsUse: false,
    markActiveUsed: mockMarkActiveUsed,
    activateFallback: mockActivateFallback,
    customConnections: true,
    ownConnections: OWN_CONNECTIONS_PENDING,
    unavailableSamples: NO_UNAVAILABLE_SAMPLES,
    ...connMgrOverride,
  })),
}));

mock.module("@/hooks/use-provider-metadata", () => ({
  useProviderMetadata: mock(() => ({
    metadata: {
      capabilities: {
        queryLanguage: "sql",
        supportsExplain: true,
        supportsTransactions: true,
        maintenanceOperations: ["vacuum"],
        schemaRefreshPattern: "^(CREATE|DROP)\\b",
        supportsInlineRowEdit: true,
        ...capabilitiesOverride,
      },
      labels: {
        entityName: "Table",
        entitiesName: "Tables",
        selectAction: "SELECT * FROM",
        searchPlaceholder: "Search...",
        editorLanguage: "sql",
      },
    },
    readRunControls: mockReadRunControls,
    ...metadataOverride,
  })),
}));

// The pulse's own behaviour is pinned in tests/hooks/use-connection-pulse.test.ts; here only what
// Studio hands it and what Studio does with its answer.
const mockUseConnectionPulse = mock((_connection: unknown, _metadata: unknown) => "not-checked");
mock.module("@/hooks/use-connection-pulse", () => ({ useConnectionPulse: mockUseConnectionPulse }));

mock.module("@/hooks/use-tab-manager", () => ({
  useTabManager: mock(() => ({
    tabs: [{ id: "tab-1", name: "Query 1", query: "SELECT 1", result: null, isExecuting: false, type: "sql" }],
    activeTabId: "tab-1",
    currentTab: { id: "tab-1", name: "Query 1", query: "SELECT 1", result: null, isExecuting: false, type: "sql" },
    setTabs: mockSetTabs,
    setActiveTabId: mockSetActiveTabId,
    editingTabId: null,
    editingTabName: "",
    setEditingTabId: mockSetEditingTabId,
    setEditingTabName: mockSetEditingTabName,
    addTab: mockAddTab,
    closeTab: mockCloseTab,
    updateCurrentTab: mockUpdateCurrentTab,
    updateTabById: mockUpdateTabById,
    handleTableClick: mockHandleTableClick,
    handleGenerateSelect: mockHandleGenerateSelect,
    handleGenerateCount: mockHandleGenerateCount,
    ...tabMgrOverride,
  })),
}));

const mockHandleTransaction = mock(() => {});

// The dry-run estimate's own fetch is pinned in tests/hooks/use-dry-run-estimate.test.ts; here only whether Studio
// turns it on.
const mockUseDryRunEstimate = mock((_connection: unknown, _sql: string, _enabled: boolean) => ({
  state: "idle" as const,
}));
mock.module("@/hooks/use-dry-run-estimate", () => ({ useDryRunEstimate: mockUseDryRunEstimate }));

mock.module("@/hooks/use-transaction-control", () => ({
  useTransactionControl: mock(() => ({
    transactionActive: false,
    playgroundMode: false,
    handleTransaction: mockHandleTransaction,
    setPlaygroundMode: mockSetPlaygroundMode,
    resetTransactionState: mockResetTransactionState,
    ...txnOverride,
  })),
}));

mock.module("@/hooks/use-query-execution", () => ({
  useQueryExecution: mock((params: Record<string, unknown>) => ({
    bottomPanelMode: "results",
    setBottomPanelMode: mockSetBottomPanelMode,
    historyKey: 0,
    executeQuery: mockExecuteQuery,
    runEditorStatement: mockRunEditorStatement,
    cancelQuery: mockCancelQuery,
    forceExecuteQuery: mockForceExecuteQuery,
    proceedSafetyCheck: mockProceedSafetyCheck,
    safetyCheckQuery: null,
    setSafetyCheckQuery: mockSetSafetyCheckQuery,
    handleLoadMore: mockHandleLoadMore,
    ...((capturedQueryExecParams = params), queryExecOverride),
  })),
}));

mock.module("@/hooks/use-inline-editing", () => ({
  useInlineEditing: mock(() => ({
    editingEnabled: false,
    pendingChanges: EMPTY_PENDING_CHANGES,
    setEditingEnabled: mockSetEditingEnabled,
    handleCellChange: mockHandleCellChange,
    handleApplyChanges: mockHandleApplyChanges,
    handleDiscardChanges: mockHandleDiscardChanges,
    ...editingOverride,
  })),
}));

mock.module("@/hooks/use-toast", () => ({
  useToast: mock(() => ({
    toast: mockToast,
  })),
}));

mock.module("@/hooks/use-storage-sync", () => ({
  useStorageSync: mock(() => ({
    isServerMode: false,
    isSyncing: false,
    isReady: true,
    hasServerRows: true,
    lastSyncedAt: null,
    syncError: null,
    hold: null,
    refusedKeys: [],
    refusedConnections: [],
    checkHold: async () => {},
    flush: mockStorageFlush,
    ...storageSyncOverride,
  })),
}));

// ---- Mock utility modules ----

mock.module("@/lib/storage", () => ({
  storage: {
    saveConnection: mockStorageSaveConnection,
    getConnections: mockStorageGetConnections,
    deleteConnection: mockStorageDeleteConnection,
    saveQuery: mockStorageSaveQuery,
    getActiveConnectionId: mock(() => null),
    getFavoriteConnectionIds: mockStorageGetFavoriteConnectionIds,
    toggleFavoriteConnection: mockStorageToggleFavoriteConnection,
    getConnectionOrder: mockStorageGetConnectionOrder,
    setConnectionOrder: mockStorageSetConnectionOrder,
    getConnectionGroups: mockStorageGetConnectionGroups,
    setConnectionGroups: mockStorageSetConnectionGroups,
    setActiveCatalog: mockStorageSetActiveCatalog,
  },
}));

mock.module("@/hooks/use-masking-policy", () => ({
  useMaskingPolicy: () => ({
    policy: mockLoadMaskingConfig(),
    ready: maskingPolicyReady,
    failed: maskingPolicyFailed,
    refresh: mockRefreshMaskingPolicy,
  }),
}));

mock.module("@/lib/data-masking", () => ({
  DEFAULT_MASKING_CONFIG: NO_MASKING,
  loadMaskingConfig: mockLoadMaskingConfig,
  loadUserMaskingPreference: mock(() => null),
  saveUserMaskingPreference: mockSaveMaskingConfig,
  setCachedMaskingPolicy: mock(() => {}),
  shouldMask: mockShouldMask,
  maskingInForce: mockShouldMask,
  canToggleMasking: mock(() => true),
  detectSensitiveColumnsFromConfig: mockDetectSensitiveColumns,
  applyMaskingToRows: mockApplyMaskingToRows,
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
    ConnectionsList: (props: Record<string, unknown>) => {
      capturedConnectionsListProps = props;
      return React.createElement("div", { "data-testid": "connections-list" }, "ConnectionsList");
    },
  };
});

mock.module("@/components/MobileNav", () => ({
  MobileNav: (props: Record<string, unknown>) => {
    capturedMobileNavProps = props;
    return null;
  },
}));

mock.module("@/components/schema-explorer", () => {
  // oxlint-disable-next-line typescript/no-require-imports
  const React = require("react");
  return {
    SchemaExplorer: (props: Record<string, unknown>) => {
      if (failingSplitViews.has("schema-explorer")) throw new ChunkLoadError("Loading chunk 9 failed");
      capturedSchemaExplorerProps = props;
      return React.createElement("div", { "data-testid": "schema-explorer" }, "SchemaExplorer");
    },
  };
});

mock.module("@/components/ConnectionModal", () => ({
  ConnectionModal: (props: Record<string, unknown>) => {
    if (failingSplitViews.has("connection-dialog")) throw new ChunkLoadError("Loading chunk 8 failed");
    // oxlint-disable-next-line typescript/no-require-imports
    const React = require("react");
    capturedConnectionModalProps = props;
    return props.isOpen ? React.createElement("div", { "data-testid": "connection-modal" }, "ConnectionModal") : null;
  },
}));

mock.module("@/components/QueryEditor", () => {
  // oxlint-disable-next-line typescript/no-require-imports
  const React = require("react");
  const QueryEditor = React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
    capturedQueryEditorProps = props;
    return React.createElement("div", { "data-testid": "query-editor", ref }, "QueryEditor");
  });
  QueryEditor.displayName = "QueryEditor";
  return { QueryEditor, QueryEditorRef: {} };
});

// Mock the studio sub-components barrel.
// Studio.tsx imports from '@/components/studio/index' to avoid ambiguity with
// the Studio.tsx file itself (bun resolves '@/components/studio' to Studio.tsx).
mock.module("@/components/studio/index", () => {
  // oxlint-disable-next-line typescript/no-require-imports
  const React = require("react");
  return {
    StudioMobileHeader: (props: Record<string, unknown>) => {
      capturedMobileHeaderProps = props;
      return React.createElement("div", { "data-testid": "mobile-header" }, "MobileHeader");
    },
    StudioDesktopHeader: (props: Record<string, unknown>) => {
      capturedDesktopHeaderProps = props;
      return React.createElement("div", { "data-testid": "desktop-header" }, "DesktopHeader");
    },
    StudioTabBar: (props: Record<string, unknown>) => {
      capturedTabBarProps = props;
      return React.createElement("div", { "data-testid": "tab-bar" }, "TabBar");
    },
    QueryToolbar: (props: Record<string, unknown>) => {
      capturedQueryToolbarProps = props;
      return React.createElement("div", { "data-testid": "query-toolbar" }, "QueryToolbar");
    },
    BottomPanel: (props: Record<string, unknown>) => {
      capturedBottomPanelProps = props;
      return React.createElement("div", { "data-testid": "bottom-panel" }, "BottomPanel");
    },
    BottomPanelMode: {},
  };
});

mock.module("@/components/CommandPalette", () => ({
  CommandPalette: (props: Record<string, unknown>) => {
    // oxlint-disable-next-line typescript/no-require-imports
    const React = require("react");
    capturedCommandPaletteProps = props;
    return React.createElement("div", { "data-testid": "command-palette" }, "CommandPalette");
  },
}));

let capturedSchemaDiagramProps: Record<string, unknown> = {};
mock.module("@/components/SchemaDiagram", () => ({
  SchemaDiagram: (props: Record<string, unknown>) => {
    if (failingSplitViews.has("diagram")) throw new ChunkLoadError("Loading chunk 7 failed");
    capturedSchemaDiagramProps = props;
    // oxlint-disable-next-line typescript/no-require-imports
    const React = require("react");
    return React.createElement("div", { "data-testid": "schemadiagram" }, "SchemaDiagram");
  },
}));

let capturedDataImportProps: Record<string, unknown> = {};
mock.module("@/components/DataImportModal", () => ({
  DataImportModal: (props: { isOpen?: boolean }) => {
    capturedDataImportProps = props;
    // oxlint-disable-next-line typescript/no-require-imports
    const React = require("react");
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
}));

mock.module("@/components/DataProfiler", () => ({
  DataProfiler: (props: { isOpen?: boolean }) => {
    // oxlint-disable-next-line typescript/no-require-imports
    const React = require("react");
    capturedProfilerProps = props;
    return props.isOpen ? React.createElement("div", { "data-testid": "dataprofiler" }, "DataProfiler") : null;
  },
}));

mock.module("@/components/CodeGenerator", () => ({
  CodeGenerator: (props: { isOpen?: boolean }) => {
    // oxlint-disable-next-line typescript/no-require-imports
    const React = require("react");
    capturedCodeGenProps = props;
    return props.isOpen ? React.createElement("div", { "data-testid": "codegenerator" }, "CodeGenerator") : null;
  },
}));

mock.module("@/components/TestDataGenerator", () => ({
  TestDataGenerator: (props: { isOpen?: boolean }) => {
    // oxlint-disable-next-line typescript/no-require-imports
    const React = require("react");
    capturedTestDataProps = props;
    return props.isOpen
      ? React.createElement("div", { "data-testid": "testdatagenerator" }, "TestDataGenerator")
      : null;
  },
}));

mock.module("@/components/CreateTableModal", () => ({
  CreateTableModal: (props: { isOpen?: boolean; container?: readonly string[] }) => {
    // oxlint-disable-next-line typescript/no-require-imports
    const React = require("react");
    capturedCreateTableProps = props;
    return props.isOpen
      ? React.createElement(
          "div",
          { "data-testid": "createtablemodal", "data-container": JSON.stringify(props.container ?? null) },
          "CreateTableModal",
        )
      : null;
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

// The agent's panel, mocked like every other child: this file holds what the SHELL decides, tests/components/agent/ what
// the panel does. The capability hook and the store of the conversation are the real ones.
mock.module("@/components/agent/AgentPanel", () => ({
  AgentPanel: (props: Record<string, unknown>) => {
    // oxlint-disable-next-line typescript/no-require-imports
    const React = require("react");
    capturedAgentPanelProps = props;
    return React.createElement("div", { "data-testid": "agent-panel" });
  },
  AgentNotSetUp: ({ cause, details, side }: { cause: string; details: string; side?: { isHidden: boolean } }) => {
    // oxlint-disable-next-line typescript/no-require-imports
    const React = require("react");
    setUpIsHidden = side?.isHidden;
    return React.createElement("div", { "data-testid": "agent-not-set-up" }, `${cause}: ${details}`);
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

// ---- Load the component under test AFTER all mock.module registrations ----
// A static import would be hoisted and evaluate the real module tree (QueryEditor,
// sidebar, schema-explorer, BottomPanel, monaco, ...) before the mocks apply,
// poisoning coverage with zero-hit phantom lines for modules that never execute.
// The dynamic import resolves against the mock registry instead.

const { default: Studio } = await import("@/components/Studio");
// After the mocks, as Studio: it imports none of the modules mocked above.
const { PLANTED_CAPABILITY_ENGINES, packageEngineCapabilities } =
  await import("../helpers/package-engine-capabilities");
const { SQL_EXPORT_REFUSED_SENTENCE } = await import("@/lib/export/result-export");
import type { ConversationStore } from "@/components/agent/conversation-store";
import type { MaskingPattern } from "@/lib/data-masking";
import type { DatabaseConnection } from "@/lib/types";
import type { DatabaseObject } from "@/lib/db/types";
import type { MigrationControl } from "@/lib/schema-diff/apply-migration";
import { migrationPlan, migrationResult } from "../fixtures/migrations";
import type { TreeRowActionHandlers } from "@/components/object-tree/row-actions";
import type { CreateTableNames } from "@/components/CreateTableModal";

// =============================================================================
// Test data
// =============================================================================

/**
 * The one line the editor shows while the query log records statements in full
 * (docs/GOVERNANCE.md#grants-and-the-connection-list).
 */
const CAPTURE_NOTICE = "Statements you run are recorded in full in this server's query log.";

const pgConn = {
  id: "c1",
  type: "postgres" as const,
  name: "TestPG",
  host: "localhost",
  port: 5432,
  database: "test",
  user: "admin",
  password: "pass",
};

const testResult = {
  rows: [
    { id: 1, name: "Alice", salary: 50000 },
    { id: 2, name: "Bob's", salary: 60000, active: true },
  ],
  fields: ["id", "name", "salary", "active"],
  rowCount: 2,
  executionTime: 10,
};

// =============================================================================
// Studio Tests
// =============================================================================

describe("Studio", () => {
  beforeEach(() => {
    // Reset prop captures
    capturedSidebarProps = {};
    capturedBottomPanelProps = {};
    capturedQueryToolbarProps = {};
    capturedConnectionModalProps = {};
    capturedSaveQueryModalProps = {};
    capturedCommandPaletteProps = {};
    capturedSafetyDialogProps = {};
    capturedMobileHeaderProps = {};
    capturedDesktopHeaderProps = {};
    capturedTabBarProps = {};
    capturedSchemaExplorerProps = {};
    capturedConnectionsListProps = {};
    capturedQueryEditorProps = {};
    capturedMobileNavProps = {};
    capturedAgentPanelProps = {};
    capturedProfilerProps = {};
    capturedCodeGenProps = {};
    capturedTestDataProps = {};
    capturedCreateTableProps = {};

    // Reset overrides
    connMgrOverride = {};
    tabMgrOverride = {};
    queryExecOverride = {};
    authOverride = {};
    editingOverride = {};
    capabilitiesOverride = {};
    metadataOverride = {};
    txnOverride = {};
    storageSyncOverride = {};
    // The question a test left in the agent's box.
    window.sessionStorage.clear();
    failingSplitViews.clear();

    // Clear trackable mocks
    mockHandleLogout.mockClear();
    mockSetConnections.mockClear();
    mockUseConnectionPulse.mockClear();
    mockMarkActiveUsed.mockClear();
    mockActivateFallback.mockClear();
    mockSetActiveConnection.mockClear();
    mockFetchSchema.mockClear();
    mockSetTabs.mockClear();
    mockUpdateCurrentTab.mockClear();
    mockUpdateTabById.mockClear();
    mockHandleTableClick.mockClear();
    mockHandleGenerateSelect.mockClear();
    mockHandleGenerateCount.mockClear();
    mockResetTransactionState.mockClear();
    mockHandleTransaction.mockClear();
    mockSetPlaygroundMode.mockClear();
    mockExecuteQuery.mockClear();
    mockRunEditorStatement.mockClear();
    mockForceExecuteQuery.mockClear();
    mockProceedSafetyCheck.mockClear();
    mockSetActiveCatalog.mockClear();
    mockStorageSetActiveCatalog.mockClear();
    mockRouterPush.mockClear();
    mockCancelQuery.mockClear();
    mockSetSafetyCheckQuery.mockClear();
    mockSetBottomPanelMode.mockClear();
    mockHandleLoadMore.mockClear();
    mockSetEditingEnabled.mockClear();
    mockHandleCellChange.mockClear();
    mockHandleApplyChanges.mockClear();
    mockHandleDiscardChanges.mockClear();
    mockToast.mockClear();
    mockStorageSaveConnection.mockClear();
    mockStorageGetConnections.mockClear();
    mockStorageGetConnections.mockReturnValue([]);
    mockStorageDeleteConnection.mockClear();
    mockStorageSaveQuery.mockClear();
    mockStorageGetFavoriteConnectionIds.mockClear();
    mockStorageGetFavoriteConnectionIds.mockReturnValue([]);
    mockStorageToggleFavoriteConnection.mockClear();
    mockStorageGetConnectionOrder.mockClear();
    mockStorageGetConnectionOrder.mockReturnValue([]);
    mockStorageSetConnectionOrder.mockClear();
    mockStorageGetConnectionGroups.mockClear();
    mockStorageGetConnectionGroups.mockReturnValue([]);
    mockStorageSetConnectionGroups.mockClear();
    mockSaveMaskingConfig.mockClear();
    mockRefreshMaskingPolicy.mockClear();
    maskingPolicyReady = true;
    maskingPolicyFailed = false;
    // Set rather than restored: one test turns masking on, and `mockRestore` in bun
    // drops the implementation entirely instead of returning it to this default.
    mockShouldMask.mockImplementation(() => false);
    mockLoadMaskingConfig.mockImplementation(() => NO_MASKING);
    mockApplyMaskingToRows.mockImplementation((rows: unknown) => rows);
    mockDetectSensitiveColumns.mockImplementation(() => new Map());
    mockCreateObjectURL.mockClear();
    mockRevokeObjectURL.mockClear();
    mockRouterPush.mockClear();

    // URL mocks (may not exist in happy-dom)
    originalFetch = globalThis.fetch;
    originalMatchMedia = window.matchMedia;
    globalThis.URL.createObjectURL = mockCreateObjectURL as unknown as typeof URL.createObjectURL;
    globalThis.URL.revokeObjectURL = mockRevokeObjectURL as unknown as typeof URL.revokeObjectURL;
  });

  afterEach(() => {
    cleanup();
    globalThis.fetch = originalFetch;
    window.matchMedia = originalMatchMedia;
  });

  // =========================================================================
  // Rendering tests (existing)
  // =========================================================================

  test("renders without crashing", () => {
    const { container } = render(<Studio />);
    expect(container.innerHTML.length).toBeGreaterThan(0);
  });

  test("shows sidebar", () => {
    const { getByTestId } = render(<Studio />);
    const sidebar = getByTestId("sidebar");
    expect(sidebar).not.toBeNull();
    expect(sidebar.textContent).toBe("Sidebar");
  });

  test("shows desktop header", () => {
    const { getByTestId } = render(<Studio />);
    const header = getByTestId("desktop-header");
    expect(header).not.toBeNull();
    expect(header.textContent).toBe("DesktopHeader");
  });

  test("shows tab bar", () => {
    const { getByTestId } = render(<Studio />);
    const tabBar = getByTestId("tab-bar");
    expect(tabBar).not.toBeNull();
    expect(tabBar.textContent).toBe("TabBar");
  });

  test("shows query editor", () => {
    const { getByTestId } = render(<Studio />);
    const editor = getByTestId("query-editor");
    expect(editor).not.toBeNull();
    expect(editor.textContent).toBe("QueryEditor");
  });

  test("shows the storage sync error", () => {
    storageSyncOverride = { syncError: "Value cannot be sealed" };
    const { getByTestId } = render(<Studio />);
    expect(getByTestId("storage-sync-error").textContent).toContain("Value cannot be sealed");
  });

  test("shows no storage sync error without one", () => {
    const { queryByTestId } = render(<Studio />);
    expect(queryByTestId("storage-sync-error")).toBeNull();
  });

  test("shows the masking policy error when the server rules could not be read", () => {
    maskingPolicyFailed = true;
    const { getByTestId } = render(<Studio />);
    expect(getByTestId("masking-policy-error").textContent).toBe(
      "The masking rules of this server could not be read. Results are masked by the built-in rules only.",
    );
  });

  test("shows no masking policy error when the server rules loaded", () => {
    const { queryByTestId } = render(<Studio />);
    expect(queryByTestId("masking-policy-error")).toBeNull();
  });

  test("shows why the saved work is held, above the editor, and asks again on request", async () => {
    const checkHold = mock(async () => {});
    storageSyncOverride = { hold: { reason: "pending", legacyKeys: ["ada@example.com"] }, checkHold };
    const { getByTestId, getByRole, queryByTestId } = render(<Studio />);
    expect(getByTestId("storage-owner-hold").textContent).toContain("ada@example.com");
    expect(queryByTestId("storage-sync-error")).toBeNull();
    await act(async () => {
      fireEvent.click(getByRole("button", { name: "Check again" }));
    });
    expect(checkHold).toHaveBeenCalledTimes(1);
  });

  test("shows the earlier key that belongs to another account", () => {
    storageSyncOverride = { refusedKeys: ["ada@example.com"] };
    const { getByTestId } = render(<Studio />);
    expect(getByTestId("storage-owner-refused").textContent).toContain("belongs to another account");
  });

  test("names a connection the server did not store, above the editor, and not as an error of the whole list", () => {
    const message = '"Archive" was not stored on the server: this server does not serve its engine acmeaway.';
    storageSyncOverride = { refusedConnections: [{ id: "s31", reason: "engine-unserved", stored: false, message }] };
    const { getByTestId, queryByTestId } = render(<Studio />);
    expect(getByTestId("storage-refused-connections").textContent).toBe(message);
    expect(queryByTestId("storage-sync-error")).toBeNull();
  });

  test("shows query toolbar", () => {
    const { getByTestId } = render(<Studio />);
    const toolbar = getByTestId("query-toolbar");
    expect(toolbar).not.toBeNull();
    expect(toolbar.textContent).toBe("QueryToolbar");
  });

  test("shows bottom panel", () => {
    const { getByTestId } = render(<Studio />);
    const panel = getByTestId("bottom-panel");
    expect(panel).not.toBeNull();
    expect(panel.textContent).toBe("BottomPanel");
  });

  test("hands the bottom panel offersAiDescribe, so its Docs tab offers AI Describe", () => {
    render(<Studio />);
    expect(capturedBottomPanelProps.offersAiDescribe).toBe(true);
  });

  test("shows command palette", () => {
    const { getByTestId } = render(<Studio />);
    const palette = getByTestId("command-palette");
    expect(palette).not.toBeNull();
    expect(palette.textContent).toBe("CommandPalette");
  });

  test("connection modal hidden by default", () => {
    const { queryByTestId } = render(<Studio />);
    const modal = queryByTestId("connection-modal");
    expect(modal).toBeNull();
  });

  test("create table modal hidden by default", () => {
    const { queryByTestId } = render(<Studio />);
    const modal = queryByTestId("createtablemodal");
    expect(modal).toBeNull();
  });

  test("data import modal hidden by default", () => {
    const { queryByTestId } = render(<Studio />);
    expect(queryByTestId("dataimportmodal")).toBeNull();
  });

  test("data profiler hidden by default", () => {
    const { queryByTestId } = render(<Studio />);
    expect(queryByTestId("dataprofiler")).toBeNull();
  });

  test("code generator hidden by default", () => {
    const { queryByTestId } = render(<Studio />);
    expect(queryByTestId("codegenerator")).toBeNull();
  });

  test("test data generator hidden by default", () => {
    const { queryByTestId } = render(<Studio />);
    expect(queryByTestId("testdatagenerator")).toBeNull();
  });

  test("save query modal hidden by default", () => {
    const { queryByTestId } = render(<Studio />);
    expect(queryByTestId("savequerymodal")).toBeNull();
  });

  test("schema diagram hidden by default", () => {
    const { queryByTestId } = render(<Studio />);
    expect(queryByTestId("schemadiagram")).toBeNull();
  });

  test("query safety dialog hidden by default", () => {
    const { queryByTestId } = render(<Studio />);
    expect(queryByTestId("querysafetydialog")).toBeNull();
  });

  test("resizable panels render", () => {
    const { container } = render(<Studio />);
    const groups = container.querySelectorAll('[data-testid="resizable-group"]');
    expect(groups.length).toBeGreaterThanOrEqual(1);
  });

  test("resizable handles render", () => {
    const { container } = render(<Studio />);
    const handles = container.querySelectorAll('[data-testid="resizable-handle"]');
    expect(handles.length).toBeGreaterThanOrEqual(1);
  });

  test("multiple renders do not crash", () => {
    const { container, rerender } = render(<Studio />);
    rerender(<Studio />);
    rerender(<Studio />);
    expect(container.innerHTML.length).toBeGreaterThan(0);
  });

  // =========================================================================
  // Callback + logic tests
  // =========================================================================

  // --- openMaintenance ---
  //
  // Reached here through the mobile schema tab, which still renders the flat explorer
  // (#789). The desktop sidebar reaches the same handler through the object tree's row
  // menu, which is asserted further down under `objectActions` (U22).
  // The schema explorer is `React.lazy` (X5), so its props arrive one async tick
  // after the tab is opened; `waitFor` settles that before the handler is read.
  async function openSchemaTab(): Promise<void> {
    act(() => (capturedMobileNavProps.onTabChange as (tab: string) => void)("schema"));
    await waitFor(() => expect(capturedSchemaExplorerProps.onOpenMaintenance).toBeDefined());
  }

  test("statementCapture full shows the capture notice", () => {
    connMgrOverride = { governance: true, statementCapture: "full" };
    const { getByText } = render(<Studio />);
    expect(getByText(CAPTURE_NOTICE).getAttribute("role")).toBe("note");
  });

  test("any other statementCapture, and no governance, shows no capture notice", () => {
    for (const override of [
      {},
      { governance: true, statementCapture: "none" },
      { governance: true, statementCapture: "redacted" },
    ]) {
      connMgrOverride = override;
      const { queryByText, unmount } = render(<Studio />);
      expect(queryByText(CAPTURE_NOTICE)).toBeNull();
      unmount();
    }
  });

  test("openMaintenance navigates to admin operations when admin", async () => {
    connMgrOverride = { activeConnection: pgConn };
    render(<Studio />);
    await openSchemaTab();
    const fn = capturedSchemaExplorerProps.onOpenMaintenance as () => void;
    act(() => fn());
    expect(mockRouterPush).toHaveBeenCalledWith("/admin/operations");
  });

  // The Explorer's row items call this with the row's ADDRESS; it rides the admin route's
  // query string, one `path` parameter per segment, so the Operations tab lands on that row
  // (#459) and a segment with a space, a dot or a slash survives the trip (#789).
  test("openMaintenance carries the named row's address to the operations tab", async () => {
    connMgrOverride = { activeConnection: pgConn };
    render(<Studio />);
    await openSchemaTab();
    const fn = capturedSchemaExplorerProps.onOpenMaintenance as (tab?: string, path?: readonly string[]) => void;
    act(() => fn("tables", ["sales.2026", "order items"]));
    expect(mockRouterPush).toHaveBeenCalledWith("/admin/operations?path=sales.2026&path=order+items");
  });

  test("openMaintenance navigates to monitoring when not admin", async () => {
    authOverride = { isAdmin: false };
    connMgrOverride = { activeConnection: pgConn };
    render(<Studio />);
    await openSchemaTab();
    const fn = capturedSchemaExplorerProps.onOpenMaintenance as () => void;
    act(() => fn());
    expect(mockRouterPush).toHaveBeenCalledWith("/monitoring");
  });

  // --- handleSaveQuery ---
  test("handleSaveQuery saves query and shows toast", () => {
    connMgrOverride = { activeConnection: pgConn };
    render(<Studio />);
    const onSave = capturedSaveQueryModalProps.onSave as (name: string, desc: string, tags: string[]) => void;
    act(() => onSave("My Query", "A test query", ["test"]));
    expect(mockStorageSaveQuery).toHaveBeenCalledTimes(1);
    const saved = (mockStorageSaveQuery.mock.calls[0] as unknown[])[0] as Record<string, unknown>;
    expect(saved.name).toBe("My Query");
    expect(saved.connectionType).toBe("postgres");
    expect(mockToast).toHaveBeenCalledTimes(1);
  });

  test("handleSaveQuery returns early without activeConnection", () => {
    render(<Studio />);
    const onSave = capturedSaveQueryModalProps.onSave as (name: string, desc: string, tags: string[]) => void;
    act(() => onSave("Noop", "", []));
    expect(mockStorageSaveQuery).not.toHaveBeenCalled();
  });

  /**
   * MAJOR 1, #789. The wire between the two halves that are pinned separately: the DDL
   * detection in `use-query-execution` calls `onObjectsChanged`, and the object tree acts on a
   * token it has not seen before. Studio is the only thing that joins them.
   */
  test("a catalog-changing statement bumps the token the sidebar hands the tree", () => {
    connMgrOverride = { activeConnection: pgConn, connections: [pgConn] };
    render(<Studio />);

    const before = capturedSidebarProps.objectRefreshToken as number;
    expect(typeof before).toBe("number");

    const objectsChanged = capturedQueryExecParams.onObjectsChanged as () => void;
    act(() => objectsChanged());

    expect(capturedSidebarProps.objectRefreshToken).toBe(before + 1);
  });

  // --- handleDeleteConnection ---
  test("onDeleteConnection asks for confirmation instead of deleting immediately", () => {
    connMgrOverride = { activeConnection: pgConn, connections: [pgConn] };
    render(<Studio />);
    const requestDelete = capturedSidebarProps.onDeleteConnection as (id: string) => void;
    act(() => requestDelete("c1"));
    expect(mockStorageDeleteConnection).not.toHaveBeenCalled();
    const dialog = within(document.body as HTMLElement);
    expect(dialog.getByText("Delete connection?")).toBeTruthy();
    expect(dialog.getByText(pgConn.name)).toBeTruthy();
  });

  test("confirming the delete dialog removes connection and updates list", () => {
    const remaining = [{ id: "c2", type: "libredb", name: "Oracle" }];
    mockStorageGetConnections.mockReturnValue(remaining);
    connMgrOverride = { activeConnection: pgConn, connections: [pgConn, remaining[0]] };
    render(<Studio />);
    const requestDelete = capturedSidebarProps.onDeleteConnection as (id: string) => void;
    act(() => requestDelete("c1"));
    const dialog = within(document.body as HTMLElement);
    fireEvent.click(dialog.getByText("Delete"));
    expect(mockStorageDeleteConnection).toHaveBeenCalledWith("c1");
    expect(mockSetConnections).toHaveBeenCalledWith(remaining);
    expect(mockActivateFallback).toHaveBeenCalledWith(remaining[0]);
    expect(dialog.queryByText("Delete connection?")).toBeNull();
  });

  // Without governance the server removes only the providers the caller's own record names (docs/SECURITY_CONTROLS.md, control 0.9),
  // so a connection of the user's own, which has no seed id, reaches it as its record and never as a bare id.
  test("deleting a custom connection posts its record to /api/db/disconnect", () => {
    const fetchMock = mock(async () => new Response(JSON.stringify({ success: true }), { status: 200 }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    connMgrOverride = { activeConnection: pgConn, connections: [pgConn] };
    render(<Studio />);

    act(() => (capturedSidebarProps.onDeleteConnection as (id: string) => void)("c1"));
    fireEvent.click(within(document.body as HTMLElement).getByText("Delete"));

    const disconnects = (fetchMock.mock.calls as unknown as [RequestInfo | URL, RequestInit?][]).filter(([input]) =>
      String(input).endsWith("/api/db/disconnect"),
    );
    expect(disconnects).toHaveLength(1);
    const [, init] = disconnects[0];
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({ connection: pgConn });
  });

  // CL-CORE-2: the connection a delete leaves active is the page's choice, not the person's, so it is made active
  // through the fallback, which does not count as using it; the person's setter would read a connection whose requests
  // resume billed compute with no click.
  test("deleting the open connection makes the first one left active as a fallback, never as a pick", () => {
    const remaining = [{ id: "c2", type: "libredb", name: "Cloud" }];
    mockStorageGetConnections.mockReturnValue(remaining);
    connMgrOverride = { activeConnection: pgConn, connections: [pgConn, remaining[0]] };
    render(<Studio />);

    act(() => (capturedSidebarProps.onDeleteConnection as (id: string) => void)("c1"));
    fireEvent.click(within(document.body as HTMLElement).getByText("Delete"));

    expect(mockActivateFallback).toHaveBeenCalledWith(remaining[0]);
    expect(mockSetActiveConnection).not.toHaveBeenCalled();
  });

  // FND-1: a connection whose type names no provider is never made active by the page, so the fallback skips it.
  test("deleting the active connection falls back past a connection whose type names no provider", () => {
    const unknown = { id: "u1", type: "acmefoo", name: "Acme" };
    const next = { id: "c2", type: "libredb", name: "Oracle" };
    mockStorageGetConnections.mockReturnValue([unknown, next]);
    connMgrOverride = { activeConnection: pgConn, connections: [pgConn, unknown, next] };
    render(<Studio />);

    act(() => (capturedSidebarProps.onDeleteConnection as (id: string) => void)("c1"));
    fireEvent.click(within(document.body as HTMLElement).getByText("Delete"));

    expect(mockActivateFallback).toHaveBeenCalledWith(next);
    expect(mockActivateFallback).not.toHaveBeenCalledWith(unknown);
  });

  // The page's engine catalog decides the fallback, legacy or package alike: a served package engine's connection is
  // made active, and one of an engine only refused packages name is skipped as an unknown one is.
  test("deleting the active connection falls back to a connection of a served package engine listed first", () => {
    const gone = { id: "g1", type: "acmegone", name: "Acme Gone" };
    const served = { id: "s1", type: "acmebrowse", name: "Acme Browse" };
    const next = { id: "c2", type: "libredb", name: "Oracle" };
    mockStorageGetConnections.mockReturnValue([gone, served, next]);
    connMgrOverride = { activeConnection: pgConn, connections: [pgConn, gone, served, next] };
    // Planted beside the published engines, so the active PostgreSQL connection is one the catalog serves.
    render(<Studio />, { catalog: publishedPlantedClientCatalog(["acmebrowse"], ["acmegone"]).client });

    act(() => (capturedSidebarProps.onDeleteConnection as (id: string) => void)("c1"));
    fireEvent.click(within(document.body as HTMLElement).getByText("Delete"));

    expect(mockActivateFallback).toHaveBeenCalledWith(served);
    expect(mockActivateFallback).not.toHaveBeenCalledWith(gone);
  });

  /**
   * Studio mounts the connections list twice: the desktop `Sidebar` above the breakpoint and the
   * mobile database tab below it. Both were wired to the confirmation, but reverting only the mobile
   * one to `handleDeleteConnection` left every test above green, so nothing held that half. The
   * crowded-sidebar misclick this dialog exists for is likeliest on a phone.
   */
  test("the mobile connections list asks for confirmation too", () => {
    connMgrOverride = { activeConnection: pgConn, connections: [pgConn] };
    render(<Studio />);
    const onTabChange = capturedMobileNavProps.onTabChange as (tab: string) => void;
    act(() => onTabChange("database"));
    const requestDelete = capturedConnectionsListProps.onDeleteConnection as (id: string) => void;
    act(() => requestDelete("c1"));
    expect(mockStorageDeleteConnection).not.toHaveBeenCalled();
    expect(within(document.body as HTMLElement).getByText("Delete connection?")).toBeTruthy();
  });

  test("cancelling the delete dialog leaves the connection untouched", () => {
    connMgrOverride = { activeConnection: pgConn, connections: [pgConn] };
    render(<Studio />);
    const requestDelete = capturedSidebarProps.onDeleteConnection as (id: string) => void;
    act(() => requestDelete("c1"));
    const dialog = within(document.body as HTMLElement);
    fireEvent.click(dialog.getByText("Cancel"));
    expect(mockStorageDeleteConnection).not.toHaveBeenCalled();
    expect(dialog.queryByText("Delete connection?")).toBeNull();
  });

  // The dialog opens from state, with no AlertDialogTrigger for Radix to return to (#1198). The
  // sidebar is mocked, so a button appended to the body stands in for its "Delete connection".
  test("closing the delete dialog with Escape puts focus back where it was", async () => {
    connMgrOverride = { activeConnection: pgConn, connections: [pgConn] };
    render(<Studio />);
    const opener = document.createElement("button");
    opener.textContent = "Delete connection";
    document.body.appendChild(opener);
    try {
      opener.focus();
      const requestDelete = capturedSidebarProps.onDeleteConnection as (id: string) => void;
      act(() => requestDelete("c1"));
      const dialog = within(document.body as HTMLElement);
      await waitFor(() => expect(dialog.queryByText("Delete connection?")).not.toBeNull());

      fireEvent.keyDown(document, { key: "Escape" });

      await waitFor(() => expect(dialog.queryByText("Delete connection?")).toBeNull());
      await waitFor(() => expect(document.activeElement).toBe(opener));
      expect(mockStorageDeleteConnection).not.toHaveBeenCalled();
    } finally {
      opener.remove();
    }
  });

  // --- onObjectClick ---
  test("a relation activated in the object tree opens and runs its tab", () => {
    capabilitiesOverride = {
      objectKinds: [
        { id: "table", role: "relation", label: "Table", labelPlural: "Tables" },
        { id: "function", role: "routine", label: "Function", labelPlural: "Functions" },
      ],
    };
    render(<Studio />);
    const fn = capturedSidebarProps.onObjectClick as (object: DatabaseObject) => void;
    act(() => fn({ path: ["app", "users"], name: "users", kind: "table" }));
    // The PATH and not the name: the generator qualifies from it, so an object outside
    // the session default container generates a statement the server can resolve (#789).
    expect(mockHandleTableClick).toHaveBeenCalledWith(["app", "users"], mockExecuteQuery);
  });

  /**
   * The tree lists every kind the object surface enumerates (`enumerableKinds`), and the
   * click EXECUTES what it generates, so a routine reaching `handleTableClick` would run
   * `SELECT * FROM order_total(integer)` against the database. The gate reads the kind's
   * declared ROLE, never its id.
   */
  // The gate reads `role`, not the kind id: a view is a relation on every engine that
  // declares one, and `kind === "table"` would refuse it while passing the two tests
  // either side of this one.
  test("a view activated in the object tree opens and runs its tab", () => {
    capabilitiesOverride = {
      objectKinds: [
        { id: "table", role: "relation", label: "Table", labelPlural: "Tables" },
        { id: "view", role: "relation", label: "View", labelPlural: "Views" },
      ],
    };
    render(<Studio />);
    const fn = capturedSidebarProps.onObjectClick as (object: DatabaseObject) => void;
    act(() => fn({ path: ["app", "order_summary"], name: "order_summary", kind: "view" }));
    expect(mockHandleTableClick).toHaveBeenCalledWith(["app", "order_summary"], mockExecuteQuery);
  });

  test("a routine activated in the object tree runs nothing", () => {
    capabilitiesOverride = {
      objectKinds: [
        { id: "table", role: "relation", label: "Table", labelPlural: "Tables" },
        { id: "function", role: "routine", label: "Function", labelPlural: "Functions" },
      ],
    };
    render(<Studio />);
    const fn = capturedSidebarProps.onObjectClick as (object: DatabaseObject) => void;
    act(() => fn({ path: ["app", "order_total(integer)"], name: "order_total", kind: "function" }));
    expect(mockHandleTableClick).not.toHaveBeenCalled();
  });

  /**
   * A row whose kind declares an ACTIVATING row action runs it (a pod runs its Logs), even where the kind
   * also declares source: one gesture, one behaviour per row, and the declaration decides which. A kind
   * that declares source and no activating action keeps its Source tab, and a relation keeps its preview.
   */
  describe("a kind that declares an activating row action", () => {
    const POD_KINDS = [
      { id: "table", role: "relation", label: "Table", labelPlural: "Tables" },
      { id: "pods", role: "config", label: "Pod", labelPlural: "Pods", hasSource: true, sourceLanguage: "yaml" },
      {
        id: "deployments",
        role: "config",
        label: "Deployment",
        labelPlural: "Deployments",
        hasSource: true,
        sourceLanguage: "yaml",
      },
      { id: "function", role: "routine", label: "Function", labelPlural: "Functions", hasSource: true },
    ];
    const ROW_ACTIONS = [
      { id: "describe", label: "Describe", kinds: ["pods", "deployments", "table"] },
      { id: "logs", label: "Logs", kinds: ["pods"], activates: true },
      // Declared on a relation too, to pin that the data preview still wins.
      { id: "peek", label: "Peek", kinds: ["table"], activates: true },
    ];
    const pod: DatabaseObject = { path: ["shop", "pod/web-1"], name: "pod/web-1", kind: "pods" };

    function mountWithActivation() {
      const mockActivateRowAction = mock((_object: DatabaseObject, _actionId: string, _run: unknown) => {});
      const mockOpenSourceTab = mock((_object: DatabaseObject) => {});
      tabMgrOverride = { activateRowAction: mockActivateRowAction, openSourceTab: mockOpenSourceTab };
      capabilitiesOverride = { objectKinds: POD_KINDS, rowActions: ROW_ACTIONS };
      render(<Studio />);
      const fn = capturedSidebarProps.onObjectClick as (object: DatabaseObject) => void;
      return { fn, mockActivateRowAction, mockOpenSourceTab };
    }

    test("a pod row runs its Logs row action through this shell's run, and opens no Source tab", () => {
      const { fn, mockActivateRowAction, mockOpenSourceTab } = mountWithActivation();
      act(() => fn(pod));
      expect(mockActivateRowAction).toHaveBeenCalledWith(pod, "logs", mockExecuteQuery);
      expect(mockOpenSourceTab).not.toHaveBeenCalled();
      expect(mockHandleTableClick).not.toHaveBeenCalled();
    });

    test("a deployment row and a routine row still open their Source tabs", () => {
      const { fn, mockActivateRowAction, mockOpenSourceTab } = mountWithActivation();
      const deployment: DatabaseObject = {
        path: ["shop", "deployment/web"],
        name: "deployment/web",
        kind: "deployments",
      };
      const routine: DatabaseObject = { path: ["app", "order_total(integer)"], name: "order_total", kind: "function" };
      act(() => fn(deployment));
      act(() => fn(routine));
      expect(mockOpenSourceTab.mock.calls).toEqual([[deployment], [routine]]);
      expect(mockActivateRowAction).not.toHaveBeenCalled();
    });

    test("a relation keeps its data preview even where an action on its kind activates", () => {
      const { fn, mockActivateRowAction } = mountWithActivation();
      act(() => fn({ path: ["app", "users"], name: "users", kind: "table" }));
      expect(mockHandleTableClick).toHaveBeenCalledWith(["app", "users"], mockExecuteQuery);
      expect(mockActivateRowAction).not.toHaveBeenCalled();
    });
  });

  /**
   * A key activated in the key browser.
   *
   * The TYPE arrives with the key, from the page that described it, so what this opens is a READ —
   * no probe, and no request of its own. The carrier column travels through `handleTableClick`'s
   * override because a key is not a schema node: the cache that hook looks objects up in holds prefix
   * groups, and there is no key in it to read a type off.
   */
  test("a key activated in the key browser opens the read its type calls for", () => {
    render(<Studio />);
    const fn = capturedSidebarProps.onOpenKey as (key: string, type: string | null, database: number | null) => void;

    act(() => fn("videobackend:login:refreshToken:1", "hash", null));

    // The fifth argument says the path names a key, so a key named like a prefix group reads the key.
    expect(mockHandleTableClick).toHaveBeenCalledWith(
      ["videobackend:login:refreshToken:1"],
      mockExecuteQuery,
      [{ name: "type", type: "hash", nullable: false, isPrimary: false }],
      undefined,
      true,
    );
  });

  /**
   * The walked database, handed over with the key (the #1095 review).
   *
   * The panel walked ONE numbered database, and the statement that reads the key cannot say which:
   * a key-space walk has no database-qualified key syntax, so `GET report:daily` run on the session's database
   * answers `(nil)` for a key that was just on screen. The number must therefore reach the TAB, and
   * the fourth argument is where this shell hands it over - the third stays the type carrier, and an
   * activation that walked nothing passes no number.
   */
  test("a key from a walked database opens its tab in that database", () => {
    render(<Studio />);
    const fn = capturedSidebarProps.onOpenKey as (key: string, type: string | null, database: number | null) => void;

    act(() => fn("report:daily", "string", 3));

    expect(mockHandleTableClick).toHaveBeenCalledWith(
      ["report:daily"],
      mockExecuteQuery,
      [{ name: "type", type: "string", nullable: false, isPrimary: false }],
      3,
      true,
    );
  });

  /**
   * `null` is the panel saying "the engine's own session database", which is not a database to
   * override: that activation hands over no number.
   */
  test("a key from the session's own database carries no override", () => {
    render(<Studio />);
    const fn = capturedSidebarProps.onOpenKey as (key: string, type: string | null, database: number | null) => void;

    act(() => fn("report:daily", "string", null));

    expect(mockHandleTableClick).toHaveBeenCalledWith(
      ["report:daily"],
      mockExecuteQuery,
      [{ name: "type", type: "string", nullable: false, isPrimary: false }],
      undefined,
      true,
    );
  });

  test("a key named like a prefix group is handed over as a key", () => {
    render(<Studio />);
    const fn = capturedSidebarProps.onOpenKey as (key: string, type: string | null, database: number | null) => void;

    act(() => fn("cache:*", "string", null));

    expect(mockHandleTableClick).toHaveBeenCalledWith(
      ["cache:*"],
      mockExecuteQuery,
      [{ name: "type", type: "string", nullable: false, isPrimary: false }],
      undefined,
      true,
    );
  });

  test("a key no page described is handed over with no type at all", () => {
    render(<Studio />);
    const fn = capturedSidebarProps.onOpenKey as (key: string, type: string | null, database: number | null) => void;

    act(() => fn("videobackend:login:refreshToken:1", null, null));

    // Not a guess and not the commonest type: NO columns is what sends the generator to its own
    // unknown branch, and the editor opens on `TYPE <key>` — a command that reports what the key is
    // rather than opening a read nobody chose.
    expect(mockHandleTableClick).toHaveBeenCalledWith(
      ["videobackend:login:refreshToken:1"],
      mockExecuteQuery,
      [],
      undefined,
      true,
    );
  });

  /**
   * A key activated where the engine declares a key kind (spec 4.6).
   *
   * A `key` kind declared `enumeratedBy: "key-browser"` (#1089) has its value and metadata read through the
   * object surface, so activating a key opens that kind's Source tab, addressed by the key alone, and
   * generates and runs nothing. Review Focus 1: every key a path strains reaches the tab as its string.
   */
  test("a key activated where the engine declares a key kind opens its Source tab and runs nothing", () => {
    const mockOpenSourceTab = mock((_object: DatabaseObject) => {});
    tabMgrOverride = { openSourceTab: mockOpenSourceTab };
    capabilitiesOverride = {
      objectKinds: [
        { id: "prefix", role: "relation", label: "Key Prefix", labelPlural: "Key Prefixes" },
        {
          id: "key",
          role: "config",
          label: "Key",
          labelPlural: "Keys",
          enumeratedBy: "key-browser",
          hasSource: true,
          sourceLanguage: "json",
        },
      ],
    };
    render(<Studio />);
    const fn = capturedSidebarProps.onOpenKey as (key: string, type: string | null, database: number | null) => void;
    const keys = [
      "/app/cfg",
      "/a//b",
      "/app/",
      "/",
      "/sp ace/k",
      "/q'uo\"te/k",
      "/nl\nx/k",
      "/#h/k",
      "/$d/k",
      "/-lead/k",
      "-top",
      "plain",
      // A space at either end is a byte of the key, and a trimmed address would open a different key.
      " /lead-space",
      "/trail-space ",
    ];

    for (const key of keys) act(() => fn(key, null, null));

    expect(mockOpenSourceTab.mock.calls.map((call) => call[0])).toEqual(
      keys.map((key) => ({ path: [key], kind: "key", name: key })),
    );
    expect(mockHandleTableClick).not.toHaveBeenCalled();
    expect(mockExecuteQuery).not.toHaveBeenCalled();
  });

  test("the Source tab a key opens is addressed by the declared kind's own id", () => {
    // The id is the declaration's, read through `keyBrowserKind`: an engine whose key-browser kind is
    // called something else has its keys opened under that name, never under a literal "key".
    const mockOpenSourceTab = mock((_object: DatabaseObject) => {});
    tabMgrOverride = { openSourceTab: mockOpenSourceTab };
    capabilitiesOverride = {
      objectKinds: [
        {
          id: "entry",
          role: "config",
          label: "Entry",
          labelPlural: "Entries",
          enumeratedBy: "key-browser",
          hasSource: true,
          sourceLanguage: "json",
        },
      ],
    };
    render(<Studio />);
    const fn = capturedSidebarProps.onOpenKey as (key: string, type: string | null, database: number | null) => void;

    act(() => fn("/app/cfg", null, null));

    expect(mockOpenSourceTab.mock.calls.map((call) => call[0])).toEqual([
      { path: ["/app/cfg"], kind: "entry", name: "/app/cfg" },
    ]);
  });

  test("before the metadata read answers, a key activation keeps the read it has always opened", () => {
    metadataOverride = { metadata: null };
    render(<Studio />);
    const fn = capturedSidebarProps.onOpenKey as (key: string, type: string | null, database: number | null) => void;

    act(() => fn("report:daily", "string", null));

    expect(mockHandleTableClick).toHaveBeenCalledWith(
      ["report:daily"],
      mockExecuteQuery,
      [{ name: "type", type: "string", nullable: false, isPrimary: false }],
      undefined,
      true,
    );
  });

  // --- objectActions: the row menu's six, restored (U22, #789) ---
  //
  // WHICH of them a row is offered is the provider's declaration and is asserted against
  // the real tree in `tests/components/object-tree/row-menu.test.tsx`. What is asserted
  // here is the other half: that this shell can actually perform each one, since that is
  // what was lost when the sidebar stopped rendering the explorer.
  const usersObject: DatabaseObject = { path: ["app", "users"], name: "users", kind: "table" };

  function sidebarActions(): TreeRowActionHandlers {
    return capturedSidebarProps.objectActions as TreeRowActionHandlers;
  }

  test("every row-menu action reaches this shell's own destination", () => {
    connMgrOverride = { activeConnection: pgConn };
    const { queryByTestId } = render(<Studio />);
    const actions = sidebarActions();

    act(() => actions.onGenerateSelect?.(usersObject));
    expect(mockHandleGenerateSelect).toHaveBeenCalledWith(["app", "users"]);

    act(() => actions.onGenerateCount?.(usersObject));
    expect(mockHandleGenerateCount).toHaveBeenCalledWith(["app", "users"]);

    act(() => actions.onProfileObject?.(usersObject));
    expect(queryByTestId("dataprofiler")).not.toBeNull();

    act(() => actions.onGenerateCode?.(usersObject));
    expect(queryByTestId("codegenerator")).not.toBeNull();

    act(() => actions.onGenerateTestData?.(usersObject));
    expect(queryByTestId("testdatagenerator")).not.toBeNull();

    act(() => actions.onOpenMaintenance?.(usersObject));
    expect(mockRouterPush).toHaveBeenCalledWith("/admin/operations?path=app&path=users");

    // The folder's container reaches the modal, so the table lands where it was asked for (#1391).
    act(() => actions.onCreateObject?.(["app"]));
    expect(queryByTestId("createtablemodal")?.getAttribute("data-container")).toBe('["app"]');
  });

  test("a declared row action reaches the tab manager with the object, the action id and this shell's run", () => {
    const mockRunRowAction = mock(() => {});
    tabMgrOverride = { runRowAction: mockRunRowAction };
    connMgrOverride = { activeConnection: pgConn };
    render(<Studio />);

    act(() => sidebarActions().onRowAction?.(usersObject, "describe"));

    expect(mockRunRowAction).toHaveBeenCalledWith(usersObject, "describe", mockExecuteQuery);
  });

  test("a non-admin is handed no maintenance action, because the page it opens is the admin one", () => {
    authOverride = { isAdmin: false };
    connMgrOverride = { activeConnection: pgConn };
    render(<Studio />);
    expect(sidebarActions().onOpenMaintenance).toBeUndefined();
    // The control: the other five are still handed over, so this is the role gate and not
    // an empty object.
    expect(sidebarActions().onProfileObject).toBeDefined();
  });

  /**
   * The collision, which is the defect (#789, Task 35).
   *
   * Two objects share the label `customers` in two different containers - measured live on
   * SQL Server, where `libredb_objects.app.customers` and `shop.dbo.customers` both exist -
   * and the action is taken on the SECOND. The shell used to hand each modal `object.name`
   * and resolve it with `schema.find((t) => t.name === label)`, which answers the FIRST: the
   * operator profiled a table they did not click, with no error. A fixture holding ONE
   * object cannot see this, which is why it shipped.
   */
  const firstCustomers = {
    name: "customers",
    kind: "table",
    path: ["libredb_objects", "app", "customers"],
    columns: [{ name: "customer_id", type: "int", nullable: false }],
    indexes: [],
  };
  const secondCustomers = {
    name: "customers",
    kind: "table",
    path: ["shop", "dbo", "customers"],
    columns: [{ name: "shop_customer_id", type: "int", nullable: false }],
    indexes: [],
  };
  const collisionSchema = [firstCustomers, secondCustomers];

  test("each modal opens on the object that was CLICKED, where two containers share one label", () => {
    connMgrOverride = { activeConnection: pgConn, schema: collisionSchema };
    render(<Studio />);
    const actions = sidebarActions();
    const clicked: DatabaseObject = { path: ["shop", "dbo", "customers"], name: "customers", kind: "table" };

    act(() => actions.onProfileObject?.(clicked));
    expect(capturedProfilerProps.tablePath).toEqual(["shop", "dbo", "customers"]);
    expect(capturedProfilerProps.tableSchema).toBe(secondCustomers);
    expect(capturedProfilerProps.tableSchema).not.toBe(firstCustomers);

    act(() => actions.onGenerateCode?.(clicked));
    expect(capturedCodeGenProps.tablePath).toEqual(["shop", "dbo", "customers"]);
    expect(capturedCodeGenProps.tableSchema).toBe(secondCustomers);

    act(() => actions.onGenerateTestData?.(clicked));
    expect(capturedTestDataProps.tablePath).toEqual(["shop", "dbo", "customers"]);
    expect(capturedTestDataProps.tableSchema).toBe(secondCustomers);

    act(() => actions.onOpenMaintenance?.(clicked));
    expect(mockRouterPush).toHaveBeenCalledWith("/admin/operations?path=shop&path=dbo&path=customers");
  });

  test("on a server-level connection everything runs in the active database, and an object elsewhere moves it (#1530)", async () => {
    const mockSetActiveCatalog = mock((_catalog: string) => {});
    connMgrOverride = {
      activeConnection: pgConn,
      schema: collisionSchema,
      activeCatalog: "libredb_objects",
      setActiveCatalog: mockSetActiveCatalog,
    };
    capabilitiesOverride = {
      catalogSessions: true,
      containerLevels: [{ id: "catalog" }, { id: "schema" }],
      objectKinds: [{ id: "table", role: "relation", label: "Table", labelPlural: "Tables" }],
    };
    const view = render(<Studio />);
    expect(capturedBottomPanelProps.activeCatalog).toBe("libredb_objects");
    const click = (path: string[]) =>
      act(() =>
        (capturedSidebarProps.onObjectClick as (object: DatabaseObject) => void)({ path, name: "t", kind: "table" }),
      );

    // An object in another database makes that one active, and its statement runs there.
    click(["shop", "dbo", "customers"]);
    expect(mockSetActiveCatalog).toHaveBeenCalledWith("shop");
    const run = (mockHandleTableClick.mock.calls.at(-1) as unknown[])[1] as (q: string, id: string) => unknown;
    run("SELECT 1", "tab-1");
    expect(mockExecuteQuery).toHaveBeenLastCalledWith("SELECT 1", "tab-1", undefined, { catalog: "shop" });

    act(() => sidebarActions().onGenerateTestData?.({ path: ["shop", "dbo", "customers"], name: "t", kind: "table" }));
    await act(async () => {
      await (capturedTestDataProps.onExecuteQuery as (sql: string) => unknown)("INSERT 1");
    });
    expect(mockExecuteQuery).toHaveBeenLastCalledWith("INSERT 1", undefined, false, {
      catalog: "shop",
      onFailure: undefined,
    });

    // A table created from a folder in another database is created there too, not where the
    // test data above went.
    act(() => sidebarActions().onCreateObject?.(["archive", "dbo"]));
    await act(async () => {
      await (capturedCreateTableProps.onTableCreated as (sql: string) => unknown)("CREATE TABLE t (id int)");
    });
    expect(mockExecuteQuery).toHaveBeenLastCalledWith("CREATE TABLE t (id int)", undefined, false, {
      catalog: "archive",
    });

    // The tree is where the database is chosen and shown: activating a database or anything inside
    // one makes it active, the active one again changes nothing, and its row is the current one.
    const activate = (path: string[]) =>
      act(() => (capturedSidebarProps.onContainerActivate as (path: readonly string[]) => void)(path));
    expect(capturedSidebarProps.currentContainer).toEqual(["libredb_objects"]);
    mockSetActiveCatalog.mockClear();
    activate(["shop", "dbo"]);
    expect(mockSetActiveCatalog).toHaveBeenCalledWith("shop");
    mockSetActiveCatalog.mockClear();
    activate(["libredb_objects"]);
    expect(mockSetActiveCatalog).not.toHaveBeenCalled();

    // During a transaction the active database stays where it is, from the tree or from an object,
    // and the reader is told why, since the click itself changed nothing.
    txnOverride = { transactionActive: true };
    view.rerender(<Studio />);
    mockToast.mockClear();
    activate(["shop"]);
    click(["shop", "dbo", "customers"]);
    expect(mockSetActiveCatalog).not.toHaveBeenCalled();
    expect(mockToast).toHaveBeenCalledWith({
      title: "The open transaction stays in libredb_objects",
      description: "Commit or roll it back to work in shop.",
    });
    mockToast.mockClear();
    activate(["libredb_objects", "dbo"]);
    expect(mockToast).not.toHaveBeenCalled();
  });

  test("a connection with no active database marks no container and moves nothing (#1530)", () => {
    const mockSetActiveCatalog = mock((_catalog: string) => {});
    connMgrOverride = { activeConnection: pgConn, schema: collisionSchema, setActiveCatalog: mockSetActiveCatalog };
    render(<Studio />);

    expect(capturedSidebarProps.currentContainer).toBeUndefined();
    act(() => (capturedSidebarProps.onContainerActivate as (path: readonly string[]) => void)(["public"]));
    expect(mockSetActiveCatalog).not.toHaveBeenCalled();
  });

  test("the other object in the collision is still reachable, so the address is what decides", () => {
    connMgrOverride = { activeConnection: pgConn, schema: collisionSchema };
    render(<Studio />);
    act(() =>
      sidebarActions().onProfileObject?.({
        path: ["libredb_objects", "app", "customers"],
        name: "customers",
        kind: "table",
      }),
    );
    expect(capturedProfilerProps.tableSchema).toBe(firstCustomers);
  });

  test("a modal is handed the ADDRESS, which is not the label wherever an engine disambiguates", () => {
    // A PostgreSQL routine is addressed `order_total(integer)` and labelled `order_total`
    // (standing ruling 2), so the two are different strings even without a collision.
    connMgrOverride = { activeConnection: pgConn };
    render(<Studio />);
    act(() =>
      sidebarActions().onOpenMaintenance?.({
        path: ["app", "order_total(integer)"],
        name: "order_total",
        kind: "table",
      }),
    );
    expect(mockRouterPush).toHaveBeenCalledWith("/admin/operations?path=app&path=order_total%28integer%29");
  });

  // #765: the connection owns the answer, so both halves reach the tree from the hook
  // that holds it rather than from anything the sidebar decides.
  test("the deferred scan and its load action reach the object tree", () => {
    connMgrOverride = { activeConnection: pgConn, objectScanDeferred: true, loadObjects: mockLoadObjects };
    render(<Studio />);
    expect(capturedSidebarProps.objectScanDeferred).toBe(true);
    expect(capturedSidebarProps.onLoadObjects).toBe(mockLoadObjects);
    expect(capturedSidebarProps.deferredForBilledCompute).toBe(false);
  });

  // The live bytes-processed estimate runs only where the engine's catalog entry states its plan request a free dry run
  // (`ClientFactsEntry.editor.plan.liveEstimate`), for a connection that answers an explain format, and only for a SQL
  // tab. The PostgreSQL entry's offer is crafted, so the entry decides, never the engine's type id or a format's name.
  describe("the live dry-run estimate", () => {
    const lastEnabled = () => mockUseDryRunEstimate.mock.calls.at(-1)?.[2];
    /** The published catalog with the PostgreSQL entry's plan asked while the person types where `liveEstimate`. */
    const liveCatalog = (liveEstimate: boolean) =>
      craftedCatalog(defaultClientCatalog(), (catalog) => {
        engineIn(catalog, "postgres").client.editor.plan = { asked: "request", background: false, liveEstimate };
      });
    const format = () => `format-${crypto.randomUUID()}`;

    test("is turned on where the engine's entry states a live estimate and the connection answers a format", () => {
      mockUseDryRunEstimate.mockClear();
      connMgrOverride = { activeConnection: pgConn };
      capabilitiesOverride = { explainFormat: format() };
      render(<Studio />, { catalog: liveCatalog(true) });
      expect(lastEnabled()).toBe(true);
    });

    test("control: stays off for an entry with no live estimate, a connection with no format, and a tab that is not SQL", () => {
      for (const [catalog, explainFormat] of [
        [liveCatalog(false), format()],
        [defaultClientCatalog(), format()],
        [liveCatalog(true), undefined],
      ] as const) {
        cleanup();
        mockUseDryRunEstimate.mockClear();
        connMgrOverride = { activeConnection: pgConn };
        capabilitiesOverride = { explainFormat };
        render(<Studio />, { catalog });
        expect(lastEnabled()).toBe(false);
      }
      cleanup();
      mockUseDryRunEstimate.mockClear();
      connMgrOverride = { activeConnection: pgConn };
      capabilitiesOverride = { explainFormat: format() };
      tabMgrOverride = {
        currentTab: { id: "tab-1", name: "Query 1", query: "{}", result: null, isExecuting: false, type: "mongodb" },
      };
      render(<Studio />, { catalog: liveCatalog(true) });
      expect(lastEnabled()).toBe(false);
    });
  });

  // CL-CORE-2: the manager holds the inventory of a connection the page opened by itself whose requests resume billed
  // compute; the tree reads the same declaration here, so it is held before its first read.
  describe("a connection the page opened by itself, whose requests resume billed compute", () => {
    test("reaches the tree held, with its reason and the load action", () => {
      connMgrOverride = { activeConnection: pgConn, activeAwaitsUse: true };
      capabilitiesOverride = { resumesBilledCompute: true };
      render(<Studio />);

      expect(capturedSidebarProps.objectScanDeferred).toBe(true);
      expect(capturedSidebarProps.deferredForBilledCompute).toBe(true);
      expect(capturedSidebarProps.onLoadObjects).toBe(mockLoadObjects);
    });

    test("control: once used, or where requests bill nothing, the tree is not held", () => {
      connMgrOverride = { activeConnection: pgConn, activeAwaitsUse: false };
      capabilitiesOverride = { resumesBilledCompute: true };
      const used = render(<Studio />);
      expect(capturedSidebarProps.objectScanDeferred).toBe(false);
      expect(capturedSidebarProps.deferredForBilledCompute).toBe(false);
      used.unmount();

      connMgrOverride = { activeConnection: pgConn, activeAwaitsUse: true };
      capabilitiesOverride = {};
      render(<Studio />);
      expect(capturedSidebarProps.objectScanDeferred).toBe(false);
      expect(capturedSidebarProps.deferredForBilledCompute).toBe(false);
    });

    test("a connection that defers its own scan as well keeps that sentence", () => {
      connMgrOverride = { activeConnection: pgConn, activeAwaitsUse: true, objectScanDeferred: true };
      capabilitiesOverride = { resumesBilledCompute: true };
      render(<Studio />);

      expect(capturedSidebarProps.objectScanDeferred).toBe(true);
      expect(capturedSidebarProps.deferredForBilledCompute).toBe(false);
    });

    test("a statement the person runs uses the connection and refreshes the masking policy", () => {
      connMgrOverride = { activeConnection: pgConn };
      render(<Studio />);

      (capturedQueryExecParams.onStatementSent as () => void)();
      expect(mockMarkActiveUsed).toHaveBeenCalledTimes(1);
      expect(mockRefreshMaskingPolicy).toHaveBeenCalledTimes(1);
    });

    test("a run is handed the metadata hook's controls read", () => {
      connMgrOverride = { activeConnection: pgConn };
      render(<Studio />);

      expect(capturedQueryExecParams.readRunControls).toBe(mockReadRunControls);
    });

    test("opening the mobile Schema tab, the tree of the phone layout, uses the connection, and no other tab does", () => {
      connMgrOverride = { activeConnection: pgConn };
      render(<Studio />);
      const onTabChange = capturedMobileNavProps.onTabChange as (tab: string) => void;

      act(() => onTabChange("database"));
      act(() => onTabChange("editor"));
      expect(mockMarkActiveUsed).not.toHaveBeenCalled();
      act(() => onTabChange("schema"));
      expect(mockMarkActiveUsed).toHaveBeenCalledTimes(1);
    });
  });

  // --- onEditConnection ---
  test("onEditConnection opens connection modal with connection", async () => {
    render(<Studio />);
    const fn = capturedSidebarProps.onEditConnection as (c: unknown) => void;
    act(() => fn(pgConn));
    await waitFor(() => expect(capturedConnectionModalProps.isOpen).toBe(true));
    expect(capturedConnectionModalProps.editConnection).toEqual(pgConn);
  });

  // #3632: the standalone shell hands the dialog its AI access panel, over what the browser knows of the policy.
  test("the connection dialog is handed the AI access panel, with the policy answer and the seed provenance", async () => {
    const answered = { state: "answered", availability: { available: false, unmet: ["SWITCH_OFF"] } } as const;
    connMgrOverride = { ownConnections: answered };
    render(<Studio />);
    const fn = capturedSidebarProps.onEditConnection as (c: unknown) => void;
    act(() => fn(pgConn));
    await waitFor(() => expect(capturedConnectionModalProps.isOpen).toBe(true));
    const panel = capturedConnectionModalProps.aiAccessPanel as (
      form: unknown,
      edited: Partial<DatabaseConnection> | null,
    ) => React.ReactElement<{ fromSeedFile: boolean; ownConnections: unknown }>;
    const form = {};
    const own = panel(form, pgConn);
    expect([own.props.fromSeedFile, own.props.ownConnections]).toEqual([false, answered]);
    expect(panel(form, { ...pgConn, seedId: "sample" }).props.fromSeedFile).toBe(true);
    // A stored record whose seedId is null or empty is the user's own, as the rail reads it: the panel's own boxes.
    expect(panel(form, { ...pgConn, seedId: null as unknown as string }).props.fromSeedFile).toBe(false);
    expect(panel(form, { ...pgConn, seedId: "" }).props.fromSeedFile).toBe(false);
    expect(panel(form, null).props.fromSeedFile).toBe(false);
  });

  test.each(["desktop", "mobile"] as const)(
    "hands the hook's unavailable samples to the %s connections list",
    (surface) => {
      const unavailableSamples = [
        {
          seedId: "sqlite-embedded-sample",
          name: "Sample (Employees)",
          reason: "asset-missing",
          sentence: "This sample's file is not in its provider package, so it was not copied.",
        },
      ];
      connMgrOverride = { unavailableSamples };
      render(<Studio />);
      if (surface === "mobile") {
        act(() => (capturedMobileNavProps.onTabChange as (tab: string) => void)("database"));
      }
      const props = surface === "mobile" ? capturedConnectionsListProps : capturedSidebarProps;
      expect(props.unavailableSamples).toBe(unavailableSamples);
    },
  );

  // --- onAddConnection ---
  test.each(["desktop", "mobile"])("duplicate opens a detached copy in the %s connection editor", (surface) => {
    const source: DatabaseConnection = {
      ...pgConn,
      type: "postgres",
      createdAt: new Date(0),
      managed: false,
      seedId: "sample",
      host: "db.example.test",
      port: 5432,
      user: "fixture_user",
      password: "fixture_password",
      database: "app",
      color: "#123456",
      environment: "development",
      group: "team",
      agentUser: "agent_ro",
      agentPassword: "fixture_agent",
      mcp: true,
      agentColumnValues: true,
      ssl: { mode: "verify-full", caCert: "fixture-ca" },
      sshTunnel: {
        enabled: true,
        host: "bastion.example.test",
        port: 22,
        username: "ops",
        authMethod: "password",
        password: "fixture_ssh",
      },
    };
    const original = structuredClone(source);
    render(<Studio />);
    if (surface === "mobile") {
      act(() => (capturedMobileNavProps.onTabChange as (tab: string) => void)("database"));
    }
    const props = surface === "mobile" ? capturedConnectionsListProps : capturedSidebarProps;
    act(() => (props.onDuplicateConnection as (conn: DatabaseConnection) => void)(source));
    const copy = capturedConnectionModalProps.editConnection as DatabaseConnection;
    expect(capturedConnectionModalProps.isOpen).toBe(true);
    expect(copy.id).not.toBe(source.id);
    expect(copy).toEqual({
      ...source,
      id: copy.id,
      name: `${source.name} (copy)`,
      createdAt: copy.createdAt,
      seedId: undefined,
      managed: false,
      mcp: undefined,
      agentColumnValues: undefined,
    });
    // A copy starts unexposed: exposing a connection to MCP is a deliberate act on that one connection.
    expect(copy.mcp).toBeUndefined();
    expect(copy.createdAt.getTime()).toBeGreaterThan(source.createdAt.getTime());
    expect(copy.ssl).not.toBe(source.ssl);
    expect(copy.sshTunnel).not.toBe(source.sshTunnel);
    expect(mockStorageSaveConnection).not.toHaveBeenCalled();
    act(() => (capturedConnectionModalProps.onClose as () => void)());
    expect(mockStorageSaveConnection).not.toHaveBeenCalled();
    act(() => (props.onDuplicateConnection as (conn: DatabaseConnection) => void)(source));
    const secondCopy = capturedConnectionModalProps.editConnection as DatabaseConnection;
    expect(secondCopy.id).not.toBe(copy.id);
    act(() => (capturedConnectionModalProps.onConnect as (conn: DatabaseConnection) => void)(secondCopy));
    expect(mockStorageSaveConnection).toHaveBeenCalledWith(secondCopy);
    expect(source).toEqual(original);
  });

  test("loads favoriteConnectionIds from storage and forwards them to Sidebar", () => {
    mockStorageGetFavoriteConnectionIds.mockReturnValue(["fav-1", "fav-2"]);

    render(<Studio />);

    expect(mockStorageGetFavoriteConnectionIds).toHaveBeenCalled();
    const favoriteIds = capturedSidebarProps.favoriteConnectionIds as Set<string>;
    expect(favoriteIds.has("fav-1")).toBe(true);
    expect(favoriteIds.has("fav-2")).toBe(true);
  });

  test.each(["desktop", "mobile"] as const)(
    "onToggleFavoriteConnection (%s) calls storage.toggleFavoriteConnection with the connection id",
    (surface) => {
      render(<Studio />);
      if (surface === "mobile") {
        act(() => (capturedMobileNavProps.onTabChange as (tab: string) => void)("database"));
      }
      const props = surface === "mobile" ? capturedConnectionsListProps : capturedSidebarProps;

      act(() => (props.onToggleFavoriteConnection as (id: string) => void)("conn-1"));

      expect(mockStorageToggleFavoriteConnection).toHaveBeenCalledWith("conn-1");
    },
  );

  test("loads connectionOrder from storage and forwards it to Sidebar", () => {
    mockStorageGetConnectionOrder.mockReturnValue(["conn-2", "conn-1"]);

    render(<Studio />);

    expect(mockStorageGetConnectionOrder).toHaveBeenCalled();
    expect(capturedSidebarProps.connectionOrder).toEqual(["conn-2", "conn-1"]);
  });

  test.each(["desktop", "mobile"] as const)(
    "onReorderConnections (%s) calls storage.setConnectionOrder with the new order",
    (surface) => {
      render(<Studio />);
      if (surface === "mobile") {
        act(() => (capturedMobileNavProps.onTabChange as (tab: string) => void)("database"));
      }
      const props = surface === "mobile" ? capturedConnectionsListProps : capturedSidebarProps;

      act(() => (props.onReorderConnections as (order: string[]) => void)(["conn-2", "conn-1"]));

      expect(mockStorageSetConnectionOrder).toHaveBeenCalledWith(["conn-2", "conn-1"]);
    },
  );

  test("loads connection groups from storage and forwards them to Sidebar", () => {
    const groups = [{ id: "g1", name: "Prod", collapsed: false, connectionIds: ["conn-1"] }];
    mockStorageGetConnectionGroups.mockReturnValue(groups);

    render(<Studio />);

    expect(capturedSidebarProps.connectionGroups).toEqual(groups);
  });

  test.each(["desktop", "mobile"] as const)(
    "group actions (%s) write through storage.setConnectionGroups",
    (surface) => {
      mockStorageGetConnectionGroups.mockReturnValue([
        { id: "g1", name: "Prod", collapsed: false, connectionIds: ["conn-1"] },
      ]);
      render(<Studio />);
      if (surface === "mobile") {
        act(() => (capturedMobileNavProps.onTabChange as (tab: string) => void)("database"));
      }
      const props = surface === "mobile" ? capturedConnectionsListProps : capturedSidebarProps;
      const lastWrite = () =>
        mockStorageSetConnectionGroups.mock.calls[mockStorageSetConnectionGroups.mock.calls.length - 1][0];

      act(() => (props.onToggleGroupCollapsed as (id: string) => void)("g1"));
      expect(lastWrite()).toEqual([{ id: "g1", name: "Prod", collapsed: true, connectionIds: ["conn-1"] }]);

      act(() => (props.onRenameGroup as (id: string, name: string) => void)("g1", "Live"));
      expect((lastWrite() as { name: string }[])[0].name).toBe("Live");

      act(() => (props.onMoveConnectionToGroup as (id: string, groupId: string | null) => void)("conn-1", null));
      expect((lastWrite() as { connectionIds: string[] }[])[0].connectionIds).toEqual([]);

      act(() => (props.onDeleteGroup as (id: string) => void)("g1"));
      expect(lastWrite()).toEqual([]);

      act(() => {
        (props.onCreateGroup as (name: string) => string | null)("Staging");
      });
      expect((lastWrite() as { name: string }[]).map((g) => g.name)).toContain("Staging");
    },
  );

  test("onAddConnection opens connection modal", async () => {
    render(<Studio />);
    const fn = capturedSidebarProps.onAddConnection as () => void;
    act(() => fn());
    await waitFor(() => expect(capturedConnectionModalProps.isOpen).toBe(true));
  });

  // --- ConnectionModal onConnect ---
  test("ConnectionModal onConnect saves and activates connection", async () => {
    const newConns = [pgConn];
    mockStorageGetConnections.mockReturnValue(newConns);
    render(<Studio />);
    // Open the modal first: it is `React.lazy`, so it only mounts once asked for.
    act(() => (capturedSidebarProps.onAddConnection as () => void)());
    await waitFor(() => expect(capturedConnectionModalProps.onConnect).toBeDefined());
    const onConnect = capturedConnectionModalProps.onConnect as (c: unknown) => void;
    act(() => onConnect(pgConn));
    expect(mockStorageSaveConnection).toHaveBeenCalledWith(pgConn);
    expect(mockSetConnections).toHaveBeenCalledWith(newConns);
    expect(mockSetActiveConnection).toHaveBeenCalledWith(pgConn);
  });

  // --- ConnectionModal onClose ---
  test("ConnectionModal onClose resets editing and closes modal", async () => {
    render(<Studio />);
    // Open in EDIT mode, so there is an edit to reset.
    act(() => (capturedSidebarProps.onEditConnection as (c: unknown) => void)(pgConn));
    await waitFor(() => expect(capturedConnectionModalProps.isOpen).toBe(true));
    expect(capturedConnectionModalProps.editConnection).toEqual(pgConn);
    // Close it: this unmounts the lazy modal (isOpen && edit both become false/null).
    act(() => (capturedConnectionModalProps.onClose as () => void)());
    // Reopen on a plain add: the edit must have been cleared, so it is not carried over.
    act(() => (capturedSidebarProps.onAddConnection as () => void)());
    await waitFor(() => expect(capturedConnectionModalProps.isOpen).toBe(true));
    expect(capturedConnectionModalProps.editConnection).toBeNull();
  });

  // --- exportResults ---
  test.each([";", "\t"])("CSV export forwards the chosen delimiter (%s)", async (delimiter) => {
    tabMgrOverride = {
      currentTab: {
        id: "tab-1",
        name: "Users",
        query: "SELECT 1",
        result: testResult,
        isExecuting: false,
        type: "sql",
      },
    };
    render(<Studio />);
    const exportFn = capturedBottomPanelProps.onExportResults as (
      format: string,
      artifact: null,
      delimiter: string,
    ) => void;
    act(() => exportFn("csv", null, delimiter));
    const blob = (mockCreateObjectURL.mock.calls[0] as unknown[])[0] as Blob;
    expect((await blob.text()).split("\n")[0].replace(/^\uFEFF/, "")).toBe(testResult.fields.join(delimiter));
  });
  test("exportResults CSV creates text/csv blob", () => {
    tabMgrOverride = {
      currentTab: {
        id: "tab-1",
        name: "Users",
        query: "SELECT 1",
        result: testResult,
        isExecuting: false,
        type: "sql",
      },
    };
    render(<Studio />);
    const exportFn = capturedBottomPanelProps.onExportResults as (format: string) => void;
    act(() => exportFn("csv"));
    expect(mockCreateObjectURL).toHaveBeenCalledTimes(1);
    const blob = (mockCreateObjectURL.mock.calls[0] as unknown[])[0] as Blob;
    // The charset is stated on the type as well as written as a BOM in the bytes.
    expect(blob.type).toBe("text/csv;charset=utf-8");
  });

  test("the results grid is told why the tab's rows cannot be edited", () => {
    editingOverride = { rowsEditRefusal: "Run the query again." };
    render(<Studio />);
    expect(capturedBottomPanelProps.rowsEditRefusal).toBe("Run the query again.");
  });

  // The grid masks by the exemptions the metadata states now, so the file must too: the metadata can arrive after the
  // result did, and picking another connection takes it away until that one's is read (#3835).
  test("an export masks by the exemptions the metadata states now, as the grid does", async () => {
    connMgrOverride = { activeConnection: pgConn };
    tabMgrOverride = {
      currentTab: {
        id: "tab-1",
        name: "Users",
        query: "SELECT 1",
        result: testResult,
        isExecuting: false,
        type: "sql",
      },
    };
    mockShouldMask.mockImplementation(() => true);
    mockDetectSensitiveColumns.mockImplementation(() => new Map([["name", {}]]));
    mockApplyMaskingToRows.mockImplementation((rows, _fields, masked) =>
      (rows as Record<string, unknown>[]).map((row) =>
        Object.fromEntries(
          Object.entries(row).map(([field, value]) => [
            field,
            (masked as Map<string, unknown>).has(field) ? "***" : value,
          ]),
        ),
      ),
    );
    const exportedNames = async () => {
      mockCreateObjectURL.mockClear();
      act(() => (capturedBottomPanelProps.onExportResults as (format: string) => void)("json"));
      const blob = (mockCreateObjectURL.mock.calls[0] as unknown[])[0] as Blob;
      return (JSON.parse(await blob.text()) as { name: string }[]).map(({ name }) => name);
    };

    metadataOverride = { metadata: null };
    const { rerender } = render(<Studio />);
    expect(await exportedNames()).toEqual(["***", "***"]);

    metadataOverride = {};
    capabilitiesOverride = { maskingExemptColumns: { column: "^name$", reason: "A register's name." } };
    rerender(<Studio />);
    expect(await exportedNames()).toEqual(["Alice", "Bob's"]);

    metadataOverride = { metadata: null };
    rerender(<Studio />);
    expect(await exportedNames()).toEqual(["***", "***"]);
  });

  // The blob URL outlives the task that started the download: revoking it in the
  // same task can pull the data out from under a read that has not begun.
  test("exportResults revokes the blob URL only after the download is handed off", async () => {
    tabMgrOverride = {
      currentTab: {
        id: "tab-1",
        name: "Users",
        query: "SELECT 1",
        result: testResult,
        isExecuting: false,
        type: "sql",
      },
    };
    render(<Studio />);
    const exportFn = capturedBottomPanelProps.onExportResults as (format: string) => void;
    act(() => exportFn("csv"));

    expect(mockRevokeObjectURL).not.toHaveBeenCalled();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(mockRevokeObjectURL).toHaveBeenCalled();
  });

  test("exportResults JSON creates application/json blob", () => {
    tabMgrOverride = {
      currentTab: {
        id: "tab-1",
        name: "Users",
        query: "SELECT 1",
        result: testResult,
        isExecuting: false,
        type: "sql",
      },
    };
    render(<Studio />);
    const exportFn = capturedBottomPanelProps.onExportResults as (format: string) => void;
    act(() => exportFn("json"));
    expect(mockCreateObjectURL).toHaveBeenCalledTimes(1);
    const blob = (mockCreateObjectURL.mock.calls[0] as unknown[])[0] as Blob;
    expect(blob.type).toContain("application/json");
  });

  test("exportResults sql-insert creates text/sql blob", () => {
    tabMgrOverride = {
      currentTab: {
        id: "tab-1",
        name: "Users",
        query: "SELECT 1",
        result: testResult,
        isExecuting: false,
        type: "sql",
      },
    };
    render(<Studio />);
    const exportFn = capturedBottomPanelProps.onExportResults as (format: string) => void;
    act(() => exportFn("sql-insert"));
    expect(mockCreateObjectURL).toHaveBeenCalledTimes(1);
    const blob = (mockCreateObjectURL.mock.calls[0] as unknown[])[0] as Blob;
    expect(blob.type).toBe("text/sql");
  });

  // The exported file is SQL that will be run somewhere later, usually
  // unattended, and every value in it is data the table held. A cell ending in a
  // backslash would close its literal on a dialect that escapes with one and have
  // the rest of the file read as statements (#290).
  test("exportResults sql-insert quotes a cell for the connected dialect", async () => {
    // A planted package engine that quotes names in backticks and escapes a literal's backslash.
    const planted = plantedSqlEngine({ edit: withBacktickSqlWriting });
    connMgrOverride = { activeConnection: { ...pgConn, type: planted.engine.id } };
    tabMgrOverride = {
      currentTab: {
        id: "tab-1",
        name: "Users",
        query: "SELECT 1",
        result: {
          rows: [{ id: 1, path: "C:\\Users\\'); DROP TABLE users; --" }],
          fields: ["id", "path"],
          rowCount: 1,
          executionTime: 1,
        },
        isExecuting: false,
        type: "sql",
      },
    };
    render(<Studio />, { catalog: planted.catalog });
    const exportFn = capturedBottomPanelProps.onExportResults as (format: string) => void;
    act(() => exportFn("sql-insert"));

    const blob = (mockCreateObjectURL.mock.calls[0] as unknown[])[0] as Blob;
    // The column names are quoted the way the connected dialect spells an
    // identifier, so an aliased column cannot end the list it sits in either.
    expect(await blob.text()).toBe(
      "INSERT INTO Users (`id`, `path`) VALUES (1, 'C:\\\\Users\\\\''); DROP TABLE users; --');",
    );
  });

  // The table name is GUESSED from the tab title, so it is never quoted — quoting
  // would pin a case the database may not use. What a guess must not do is carry
  // statement text, so a title that is not an identifier is refused outright.
  test("exportResults sql-insert refuses a tab name that is not an identifier", async () => {
    tabMgrOverride = {
      currentTab: {
        id: "tab-1",
        name: "users; DROP TABLE secrets",
        query: "SELECT 1",
        result: { rows: [{ id: 1 }], fields: ["id"], rowCount: 1, executionTime: 1 },
        isExecuting: false,
        type: "sql",
      },
    };
    render(<Studio />);
    const exportFn = capturedBottomPanelProps.onExportResults as (format: string) => void;
    act(() => exportFn("sql-insert"));

    const blob = (mockCreateObjectURL.mock.calls[0] as unknown[])[0] as Blob;
    expect(await blob.text()).toBe('INSERT INTO table_name ("id") VALUES (1);');
  });

  test("exportResults sql-ddl creates text/sql blob", () => {
    tabMgrOverride = {
      currentTab: {
        id: "tab-1",
        name: "Users",
        query: "SELECT 1",
        result: testResult,
        isExecuting: false,
        type: "sql",
      },
    };
    render(<Studio />);
    const exportFn = capturedBottomPanelProps.onExportResults as (format: string) => void;
    act(() => exportFn("sql-ddl"));
    expect(mockCreateObjectURL).toHaveBeenCalledTimes(1);
    const blob = (mockCreateObjectURL.mock.calls[0] as unknown[])[0] as Blob;
    expect(blob.type).toBe("text/sql");
  });

  test("exportResults with no result does nothing", () => {
    render(<Studio />);
    const exportFn = capturedBottomPanelProps.onExportResults as (format: string) => void;
    act(() => exportFn("csv"));
    expect(mockCreateObjectURL).not.toHaveBeenCalled();
  });

  /** A planted package engine's connection active in a catalog serving it, with one row of `users` on screen. */
  function plantedExport(statesSqlWriting: boolean) {
    const type = plantedEngineId();
    const edits = statesSqlWriting
      ? {}
      : {
          [type]: (engine: object) => {
            delete (engine as Record<string, unknown>).sqlWriting;
            delete (engine as Record<string, unknown>).migrationDdl;
          },
        };
    const catalog = plantedClientCatalog([type], [], edits).client;
    const connection = { id: `conn-${type}`, type, name: "Acme", createdAt: new Date("2026-01-01") };
    connMgrOverride = { activeConnection: connection, connections: [connection] };
    tabMgrOverride = {
      currentTab: {
        id: "tab-1",
        name: "users",
        query: "SELECT 1",
        result: { rows: [{ id: 1, name: "it's" }], fields: ["id", "name"], rowCount: 1, executionTime: 1 },
        isExecuting: false,
        type: "sql",
      },
    };
    render(<Studio />, { catalog });
  }

  /** The text of the `index`th blob the export handed the browser, its byte-order mark taken off. */
  async function blobText(index: number): Promise<string> {
    const blob = (mockCreateObjectURL.mock.calls[index] as unknown[])[0] as Blob;
    return (await blob.text()).replace(/^\uFEFF/, "");
  }

  test("a provider package engine's results export downloads every format, written from its entry's SQL writing", async () => {
    plantedExport(true);
    const exportFn = capturedBottomPanelProps.onExportResults as (format: string) => void;
    for (const format of ["markdown", "html", "json", "csv", "sql-insert", "sql-ddl"]) act(() => exportFn(format));
    expect(mockCreateObjectURL).toHaveBeenCalledTimes(6);
    expect(await blobText(0)).toContain("it's");
    expect(await blobText(1)).toContain("<table");
    expect(JSON.parse(await blobText(2))).toEqual([{ id: 1, name: "it's" }]);
    expect(await blobText(3)).toBe("id,name\n1,it's");
    expect(await blobText(4)).toBe(`INSERT INTO users ("id", "name") VALUES (1, 'it''s');`);
    expect(await blobText(5)).toBe(`CREATE TABLE users (\n  "id" BIGINT,\n  "name" TEXT\n);`);
    expect(mockToast).not.toHaveBeenCalled();
  });

  test("an engine whose entry states no SQL writing is refused its SQL export with Studio's sentence, and no file is written", async () => {
    const writeText = mock((_text: string) => Promise.resolve());
    const originalClipboard = Object.getOwnPropertyDescriptor(globalThis.navigator, "clipboard");
    Object.defineProperty(globalThis.navigator, "clipboard", { value: { writeText }, configurable: true });
    try {
      plantedExport(false);
      const exportFn = capturedBottomPanelProps.onExportResults as (format: string) => void;
      const copyFn = capturedBottomPanelProps.onCopyResults as (format: string) => void;
      act(() => exportFn("sql-insert"));
      await act(async () => copyFn("sql-ddl"));
      expect(mockCreateObjectURL).not.toHaveBeenCalled();
      expect(writeText).not.toHaveBeenCalled();
      const refusal = { title: "SQL export refused", description: SQL_EXPORT_REFUSED_SENTENCE, variant: "destructive" };
      expect(mockToast.mock.calls).toEqual([[refusal], [refusal]]);
      act(() => exportFn("csv"));
      expect(mockCreateObjectURL).toHaveBeenCalledTimes(1);
      expect(await blobText(0)).toBe("id,name\n1,it's");
    } finally {
      if (originalClipboard === undefined) Reflect.deleteProperty(globalThis.navigator, "clipboard");
      else Object.defineProperty(globalThis.navigator, "clipboard", originalClipboard);
    }
  });

  /**
   * A planted package engine whose package names its own typed literal, so its SQL export is written by Studio's server,
   * its connection active with one row of `users` on screen, and the SQL writing route answering `status` and `body`.
   */
  function serverWrittenExport(status: number, body: unknown) {
    const writing = plantedSqlEngine({
      functions: { acmeTyped: () => null },
      edit: (engine) => {
        withSqlWritingFacts(engine).export.typedLiteral = "acmeTyped";
      },
    });
    const posted: Record<string, unknown>[] = [];
    globalThis.fetch = mock(async (url: string, init?: RequestInit) => {
      if (!String(url).endsWith("/api/db/sql-writing")) return originalFetch(url, init);
      posted.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return new Response(JSON.stringify(body), { status });
    }) as unknown as typeof fetch;
    const connection = { id: "conn-writes", type: writing.engine.id, name: "Acme", createdAt: new Date("2026-01-01") };
    connMgrOverride = { activeConnection: connection, connections: [connection] };
    tabMgrOverride = {
      currentTab: {
        id: "tab-1",
        name: "users",
        query: "SELECT 1",
        result: { rows: [{ id: 1, name: "Ada" }], fields: ["id", "name"], rowCount: 1, executionTime: 1 },
        isExecuting: false,
        type: "sql",
      },
    };
    render(<Studio />, { catalog: writing.catalog });
    return posted;
  }

  test("an engine whose package writes its SQL export downloads the text Studio's server wrote from the rows on screen", async () => {
    const marker = crypto.randomUUID();
    const posted = serverWrittenExport(200, { text: `-- ${marker}` });
    const exportFn = capturedBottomPanelProps.onExportResults as (format: string) => void;
    await act(async () => exportFn("sql-insert"));
    await waitFor(() => expect(mockCreateObjectURL).toHaveBeenCalledTimes(1));
    expect(await blobText(0)).toBe(`-- ${marker}`);
    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({ form: "export", format: "sql-insert", rows: [{ id: 1, name: "Ada" }] });
    expect(mockToast).not.toHaveBeenCalled();
  });

  test("an SQL export Studio's server refuses writes no file and toasts the server's sentence", async () => {
    const sentence = `refused ${crypto.randomUUID()}`;
    serverWrittenExport(422, { error: sentence });
    const exportFn = capturedBottomPanelProps.onExportResults as (format: string) => void;
    await act(async () => exportFn("sql-ddl"));
    await waitFor(() => expect(mockToast).toHaveBeenCalledTimes(1));
    expect(mockToast.mock.calls[0]?.[0]).toEqual({
      title: "SQL export refused",
      description: sentence,
      variant: "destructive",
    });
    expect(mockCreateObjectURL).not.toHaveBeenCalled();
  });

  /**
   * Copying the result instead of saving it (#701).
   *
   * The same writers and the same rows; only the destination differs. What differs
   * with it is the ending: a clipboard write can be refused — no secure context, no
   * permission, an unfocused document — so nothing here announces a copy it has not
   * been told happened.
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

    function withResult() {
      tabMgrOverride = {
        currentTab: {
          id: "tab-1",
          name: "Users",
          query: "SELECT 1",
          result: testResult,
          isExecuting: false,
          type: "sql" as const,
        },
      };
    }

    test("copyResults writes the serialized rows to the clipboard", async () => {
      withResult();
      const writeText = mock((_text: string) => Promise.resolve());
      setClipboard({ writeText });
      render(<Studio />);

      const copyFn = capturedBottomPanelProps.onCopyResults as (format: string) => void;
      await act(async () => copyFn("json"));

      expect(writeText).toHaveBeenCalledTimes(1);
      expect(writeText.mock.calls[0][0]).toContain('"name": "Alice"');
    });

    // The byte-order mark belongs to the FILE, not to the text: `downloadText` adds it
    // for a spreadsheet reading bytes off disk, and a paste that carried it would
    // start with an invisible character in whatever the user pasted into.
    test("a copied CSV starts at the header row, with no byte-order mark", async () => {
      withResult();
      const writeText = mock((_text: string) => Promise.resolve());
      setClipboard({ writeText });
      render(<Studio />);

      const copyFn = capturedBottomPanelProps.onCopyResults as (format: string) => void;
      await act(async () => copyFn("csv"));

      expect(writeText.mock.calls[0][0].startsWith("id,name,salary,active")).toBe(true);
    });

    test("copyResults forwards the chosen CSV delimiter", async () => {
      withResult();
      const writeText = mock((_text: string) => Promise.resolve());
      setClipboard({ writeText });
      render(<Studio />);

      const copyFn = capturedBottomPanelProps.onCopyResults as (
        format: string,
        artifact: null,
        delimiter: string,
      ) => void;
      await act(async () => copyFn("csv", null, ";"));

      expect(writeText.mock.calls[0][0].split("\n")[0]).toBe("id;name;salary;active");
    });

    test("a successful copy is announced once the write has reported one", async () => {
      withResult();
      setClipboard({ writeText: mock((_text: string) => Promise.resolve()) });
      render(<Studio />);

      const copyFn = capturedBottomPanelProps.onCopyResults as (format: string) => void;
      await act(async () => copyFn("json"));

      expect(mockToast).toHaveBeenCalledTimes(1);
      const params = mockToast.mock.calls[0][0] as { title: string; variant?: string };
      expect(params.variant).toBeUndefined();
      expect(params.title).toContain("Copied");
    });

    // Both routes gone: no async clipboard, and no editing command either. There is
    // nothing left for the product to do but say so, because the alternative is the
    // user discovering an empty clipboard at the far end of a paste.
    test("a refused copy is reported rather than announced as a success", async () => {
      withResult();
      setClipboard(undefined);
      Object.defineProperty(globalThis.document, "execCommand", { value: () => false, configurable: true });
      render(<Studio />);

      const copyFn = capturedBottomPanelProps.onCopyResults as (format: string) => void;
      await act(async () => copyFn("json"));

      const params = mockToast.mock.calls[0][0] as { title: string; variant?: string };
      expect(params.variant).toBe("destructive");
    });

    test("copyResults with no result copies nothing and says nothing", async () => {
      tabMgrOverride = {
        currentTab: {
          id: "tab-1",
          name: "Users",
          query: "SELECT 1",
          result: null,
          isExecuting: false,
          type: "sql" as const,
        },
      };
      const writeText = mock((_text: string) => Promise.resolve());
      setClipboard({ writeText });
      render(<Studio />);

      const copyFn = capturedBottomPanelProps.onCopyResults as (format: string) => void;
      await act(async () => copyFn("json"));

      expect(writeText).not.toHaveBeenCalled();
      expect(mockToast).not.toHaveBeenCalled();
    });

    // B34: a run's rows are not the tab's rows, and the clipboard has no file name to
    // carry the difference — so the one thing that must hold is that the rows copied
    // are the ones on screen.
    test("copyResults writes the run's rows, not the tab's, when it is given the artifact", async () => {
      withResult();
      const writeText = mock((_text: string) => Promise.resolve());
      setClipboard({ writeText });
      render(<Studio />);

      const copyFn = capturedBottomPanelProps.onCopyResults as (format: string, artifact: unknown) => void;
      await act(async () =>
        copyFn("json", {
          runId: "arun_1",
          correlationId: "corr_9",
          operationId: "sql.query.read",
          surface: "results",
          result: { rows: [{ id: 7 }], fields: ["id"], rowCount: 1, executionTime: 1 },
          explainPlan: null,
        }),
      );

      const text = writeText.mock.calls[0][0];
      expect(text).toContain('"id": 7');
      expect(text).not.toContain("Alice");
    });

    // The file export masks; the clipboard is not a way around that.
    test("a copy of a masked result carries the masked values", async () => {
      withResult();
      mockShouldMask.mockImplementation(() => true);
      mockApplyMaskingToRows.mockImplementation(() => [{ id: 1, name: "***", salary: "***", active: null }]);
      const writeText = mock((_text: string) => Promise.resolve());
      setClipboard({ writeText });
      render(<Studio />);

      const copyFn = capturedBottomPanelProps.onCopyResults as (format: string) => void;
      await act(async () => copyFn("json"));

      const text = writeText.mock.calls[0][0];
      expect(text).toContain('"name": "***"');
      expect(text).not.toContain("Alice");
    });
  });

  // --- exportResults over an agent run's rows (B34) ---
  //
  // The panel hands the artifact to the export rather than the export reading the tab
  // back, so what leaves the product is what was on screen — and the file says which
  // run produced it.
  const withCapturedDownloadName = async (run: () => void): Promise<string[]> => {
    const names: string[] = [];
    const originalClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
      names.push(this.download);
    };
    try {
      run();
      // The revoke is scheduled a task later; drain it so nothing leaks into the next test.
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    } finally {
      HTMLAnchorElement.prototype.click = originalClick;
    }
    return names;
  };

  const hydratedArtifact = {
    runId: "arun_42",
    correlationId: "corr_1",
    operationId: "sql.query.read",
    surface: "results" as const,
    result: {
      rows: [{ id: 9, city: "Ankara" }],
      fields: ["id", "city"],
      rowCount: 1,
      executionTime: 3,
      columnTypes: { id: "bigint", city: "text" },
    },
    explainPlan: null,
    chartSpec: null,
  };

  test("exportResults writes the run's rows, not the tab's, when it is given the artifact", async () => {
    tabMgrOverride = {
      currentTab: {
        id: "tab-1",
        name: "Users",
        query: "SELECT 1",
        result: testResult,
        isExecuting: false,
        type: "sql",
      },
    };
    render(<Studio />);
    const exportFn = capturedBottomPanelProps.onExportResults as (
      format: string,
      hydrated: typeof hydratedArtifact | null,
    ) => void;

    const names = await withCapturedDownloadName(() => act(() => exportFn("json", hydratedArtifact)));

    const blob = (mockCreateObjectURL.mock.calls[0] as unknown[])[0] as Blob;
    expect(JSON.parse(await blob.text())).toEqual([{ id: 9, city: "Ankara" }]);
    // Named after the run, so the file is not indistinguishable from one the user ran.
    expect(names).toEqual(["agent_run_arun_42_export.json"]);
  });

  test("a run's rows take the neutral table name, not the tab's", async () => {
    tabMgrOverride = {
      currentTab: {
        id: "tab-1",
        name: "Users",
        query: "SELECT 1",
        result: testResult,
        isExecuting: false,
        type: "sql",
      },
    };
    render(<Studio />);
    const exportFn = capturedBottomPanelProps.onExportResults as (
      format: string,
      hydrated: typeof hydratedArtifact | null,
    ) => void;

    await withCapturedDownloadName(() => act(() => exportFn("sql-ddl", hydratedArtifact)));

    const blob = (mockCreateObjectURL.mock.calls[0] as unknown[])[0] as Blob;
    const content = await blob.text();
    // The rows came from a run, so naming the tab's table would attribute them to a
    // table that never produced them. The declared types are the artifact's own.
    expect(content).toContain("CREATE TABLE table_name (");
    expect(content).toContain("bigint");
  });

  test("the tab's own export is unchanged and keeps its own file name", async () => {
    tabMgrOverride = {
      currentTab: {
        id: "tab-1",
        name: "Users",
        query: "SELECT 1",
        result: testResult,
        isExecuting: false,
        type: "sql",
      },
    };
    render(<Studio />);
    const exportFn = capturedBottomPanelProps.onExportResults as (
      format: string,
      hydrated: typeof hydratedArtifact | null,
    ) => void;

    const names = await withCapturedDownloadName(() => act(() => exportFn("csv", null)));

    expect(names).toEqual(["query_result_export.csv"]);
  });

  // --- CommandPalette callbacks ---
  test("CommandPalette onLoadSavedQuery loads query and switches to results", () => {
    render(<Studio />);
    const fn = capturedCommandPaletteProps.onLoadSavedQuery as (q: string) => void;
    act(() => fn("SELECT * FROM orders"));
    expect(mockUpdateCurrentTab).toHaveBeenCalledWith({ query: "SELECT * FROM orders" });
    expect(mockSetBottomPanelMode).toHaveBeenCalledWith("results");
  });

  test("CommandPalette onLoadHistoryQuery loads query and switches to results", () => {
    render(<Studio />);
    const fn = capturedCommandPaletteProps.onLoadHistoryQuery as (q: string) => void;
    act(() => fn("SELECT 1"));
    expect(mockUpdateCurrentTab).toHaveBeenCalledWith({ query: "SELECT 1" });
    expect(mockSetBottomPanelMode).toHaveBeenCalledWith("results");
  });

  test("CommandPalette onNavigateMonitoring pushes /monitoring", () => {
    render(<Studio />);
    const fn = capturedCommandPaletteProps.onNavigateMonitoring as () => void;
    act(() => fn());
    expect(mockRouterPush).toHaveBeenCalledWith("/monitoring");
  });

  test("CommandPalette onShowShortcuts opens the shortcuts dialog", () => {
    const { getByText, queryByText } = render(<Studio />);
    expect(queryByText("Keyboard Shortcuts")).toBeNull();

    const fn = capturedCommandPaletteProps.onShowShortcuts as () => void;
    act(() => fn());

    expect(getByText("Keyboard Shortcuts")).not.toBeNull();
  });

  // Awaited because the diagram is code-split: opening it resolves a dynamic import
  // before the component can mount.
  test("CommandPalette onShowDiagram opens diagram", async () => {
    const { queryByTestId } = render(<Studio />);
    expect(queryByTestId("schemadiagram")).toBeNull();
    const fn = capturedCommandPaletteProps.onShowDiagram as () => void;
    await act(async () => fn());
    expect(queryByTestId("schemadiagram")).not.toBeNull();
  });

  test("CommandPalette receives provider labels through StudioOverlays (#3866)", () => {
    render(<Studio />);
    expect(capturedCommandPaletteProps.labels).toEqual({
      entityName: "Table",
      entitiesName: "Tables",
      selectAction: "SELECT * FROM",
      searchPlaceholder: "Search...",
      editorLanguage: "sql",
    });
  });

  // --- QueryToolbar callbacks ---
  test("QueryToolbar onToggleEditing enables editing", () => {
    render(<Studio />);
    const fn = capturedQueryToolbarProps.onToggleEditing as () => void;
    act(() => fn());
    // editingEnabled is false by default → setEditingEnabled(true)
    expect(mockSetEditingEnabled).toHaveBeenCalledWith(true);
    expect(mockHandleDiscardChanges).not.toHaveBeenCalled();
  });

  test("QueryToolbar onToggleEditing disables editing and discards changes", () => {
    editingOverride = { editingEnabled: true };
    render(<Studio />);
    const fn = capturedQueryToolbarProps.onToggleEditing as () => void;
    act(() => fn());
    expect(mockSetEditingEnabled).toHaveBeenCalledWith(false);
    expect(mockHandleDiscardChanges).toHaveBeenCalled();
  });

  test("with no active connection the form is handed no names", () => {
    connMgrOverride = { activeConnection: null };
    render(<Studio />);
    expect(capturedCreateTableProps.names).toBeUndefined();
  });

  // --- Inline-edit capability gate (#269) ---
  test("asks the connection pulse about the active connection once its metadata answers, and shows its answer in both headers", () => {
    connMgrOverride = { activeConnection: pgConn };
    render(<Studio />);

    const [connection, metadata] = mockUseConnectionPulse.mock.calls.at(-1)!;
    expect(connection).toBe(pgConn);
    expect((metadata as { capabilities: { queryLanguage: string } }).capabilities.queryLanguage).toBe("sql");
    expect(capturedMobileHeaderProps.connectionPulse).toBe("not-checked");
    expect(capturedDesktopHeaderProps.connectionPulse).toBe("not-checked");
  });

  // CL-CORE-4: the sidebar footer drew a pulsing "Connected" under a header that read "Not checked".
  test("hands the sidebar the pulse both headers read, so its footer claims no more than they do", () => {
    connMgrOverride = { activeConnection: pgConn };
    render(<Studio />);

    expect(capturedSidebarProps.connectionPulse).toBe("not-checked");
  });

  test("withholds every editing affordance when supportsInlineRowEdit is false", () => {
    capabilitiesOverride = { supportsInlineRowEdit: false };
    // Even with editing already switched on in the hook, no editable cell wiring
    // may reach the grid — the gate is not just the toggle.
    editingOverride = { editingEnabled: true };
    render(<Studio />);

    expect(capturedQueryToolbarProps.onToggleEditing).toBeUndefined();
    expect(capturedMobileHeaderProps.onToggleEditing).toBeUndefined();
    expect(capturedQueryToolbarProps.editingEnabled).toBe(false);
    expect(capturedMobileHeaderProps.editingEnabled).toBe(false);
    expect(capturedBottomPanelProps.editingEnabled).toBe(false);
  });

  test("withholds every editing affordance when the capability is absent entirely", () => {
    // The flag is optional on the published `ProviderCapabilities` (PR #289
    // review: making it required broke every external implementer of the type),
    // so a capability set that omits it must read as unsupported rather than
    // inheriting the base provider's default.
    capabilitiesOverride = { supportsInlineRowEdit: undefined };
    editingOverride = { editingEnabled: true };
    render(<Studio />);

    expect(capturedQueryToolbarProps.onToggleEditing).toBeUndefined();
    expect(capturedQueryToolbarProps.editingEnabled).toBe(false);
    expect(capturedBottomPanelProps.editingEnabled).toBe(false);
  });

  test("tells the mobile header to offer no Format where the provider withholds the SQL formatter", () => {
    capabilitiesOverride = { supportsSqlFormat: false };
    render(<Studio />);

    expect(capturedMobileHeaderProps.offersFormat).toBe(false);
  });

  test("tells the mobile header to offer Format where the capability is absent", () => {
    render(<Studio />);

    expect(capturedMobileHeaderProps.offersFormat).toBe(true);
  });

  test("passes the editing affordance through when supportsInlineRowEdit is true", () => {
    editingOverride = { editingEnabled: true };
    render(<Studio />);

    expect(typeof capturedQueryToolbarProps.onToggleEditing).toBe("function");
    expect(typeof capturedMobileHeaderProps.onToggleEditing).toBe("function");
    expect(capturedQueryToolbarProps.editingEnabled).toBe(true);
    expect(capturedMobileHeaderProps.editingEnabled).toBe(true);
    expect(capturedBottomPanelProps.editingEnabled).toBe(true);
  });

  // --- Transaction capability gate (#464) ---
  test("passes the transaction trio and the sandbox toggle through when supportsTransactions is true", () => {
    // The positive first: the default mock declares the capability, so both shells
    // must receive all four callbacks and they must reach the hook.
    render(<Studio />);

    for (const props of [capturedQueryToolbarProps, capturedMobileHeaderProps]) {
      expect(typeof props.onBeginTransaction).toBe("function");
      expect(typeof props.onCommitTransaction).toBe("function");
      expect(typeof props.onRollbackTransaction).toBe("function");
      expect(typeof props.onTogglePlayground).toBe("function");
    }

    act(() => (capturedQueryToolbarProps.onBeginTransaction as () => void)());
    expect(mockHandleTransaction).toHaveBeenCalledWith("begin");
    act(() => (capturedMobileHeaderProps.onRollbackTransaction as () => void)());
    expect(mockHandleTransaction).toHaveBeenCalledWith("rollback");
    act(() => (capturedQueryToolbarProps.onTogglePlayground as () => void)());
    expect(mockSetPlaygroundMode).toHaveBeenCalledWith(true);
  });

  test("withholds the trio and the sandbox toggle when supportsTransactions is false", () => {
    // POST /api/db/transaction answers 400 "Transaction control is not supported for
    // this database type" on these engines; measured 2026-08-19 on OpenSearch.
    capabilitiesOverride = { supportsTransactions: false };
    render(<Studio />);

    for (const props of [capturedQueryToolbarProps, capturedMobileHeaderProps]) {
      expect(props.onBeginTransaction).toBeUndefined();
      expect(props.onCommitTransaction).toBeUndefined();
      expect(props.onRollbackTransaction).toBeUndefined();
      expect(props.onTogglePlayground).toBeUndefined();
      // The shell still rendered — the assertions above are about these four props
      // and not about a component that failed to mount.
      expect(typeof props.onExecuteQuery).toBe("function");
    }
  });

  test("withholds them when the capability is absent entirely", () => {
    // Optional on the published `ProviderCapabilities`, so an absent flag must read
    // as unsupported rather than inheriting a permissive default.
    capabilitiesOverride = { supportsTransactions: undefined };
    render(<Studio />);

    expect(capturedQueryToolbarProps.onBeginTransaction).toBeUndefined();
    expect(capturedQueryToolbarProps.onTogglePlayground).toBeUndefined();
    expect(capturedMobileHeaderProps.onCommitTransaction).toBeUndefined();
    expect(typeof capturedQueryToolbarProps.onExecuteQuery).toBe("function");
  });

  test("withholds them while provider metadata is unresolved", () => {
    metadataOverride = { metadata: null };
    render(<Studio />);

    expect(capturedQueryToolbarProps.onBeginTransaction).toBeUndefined();
    expect(capturedQueryToolbarProps.onTogglePlayground).toBeUndefined();
    expect(capturedMobileHeaderProps.onRollbackTransaction).toBeUndefined();
    expect(typeof capturedQueryToolbarProps.onExecuteQuery).toBe("function");
  });

  test("an active connection of a provider package's engine offers the transaction controls its session declares, and no Explain, Format or inline edit", () => {
    const { transaction, tree } = PLANTED_CAPABILITY_ENGINES;
    const catalog = plantedClientCatalog([transaction, tree]).client;
    // Editing already switched on in the hook: the gate is the composed answer, not the toggle.
    editingOverride = { editingEnabled: true };
    for (const [type, offersTransactions] of [
      [transaction, true],
      [tree, false],
    ] as const) {
      const connection = { id: `conn-${type}`, type, name: "Acme", createdAt: new Date("2026-01-01") };
      connMgrOverride = { activeConnection: connection, connections: [connection] };
      metadataOverride = { metadata: { capabilities: packageEngineCapabilities(type) } };
      const { unmount } = render(<Studio />, { catalog });

      for (const props of [capturedQueryToolbarProps, capturedMobileHeaderProps]) {
        const handlers = [
          props.onBeginTransaction,
          props.onCommitTransaction,
          props.onRollbackTransaction,
          props.onTogglePlayground,
        ].map((handler) => typeof handler);
        expect([type, handlers]).toEqual([type, Array(4).fill(offersTransactions ? "function" : "undefined")]);
        expect(props.onToggleEditing).toBeUndefined();
        expect(props.editingEnabled).toBe(false);
        expect(typeof props.onExecuteQuery).toBe("function");
      }
      expect(capturedQueryEditorProps.onExplain).toBeUndefined();
      expect(capturedMobileHeaderProps.offersFormat).toBe(false);
      expect(capturedBottomPanelProps.editingEnabled).toBe(false);
      unmount();
    }
  });

  test("withholds the editing affordance while provider metadata is unresolved", () => {
    // metadata is also null when /api/db/provider-meta fails, so unknown must
    // hide the control rather than fall open (the T3 precedent).
    metadataOverride = { metadata: null };
    render(<Studio />);

    expect(capturedQueryToolbarProps.onToggleEditing).toBeUndefined();
    expect(capturedBottomPanelProps.editingEnabled).toBe(false);
  });

  test("QueryToolbar onImport opens import modal", () => {
    const { queryByTestId } = render(<Studio />);
    expect(queryByTestId("dataimportmodal")).toBeNull();
    const fn = capturedQueryToolbarProps.onImport as () => void;
    act(() => fn());
    expect(queryByTestId("dataimportmodal")).not.toBeNull();
  });

  test("the import dialog's run hands the failure back to it (#1396)", async () => {
    render(<Studio />);
    const onFailure = () => {};
    const run = capturedDataImportProps.onImport as (sql: string, onFailure: (m: string) => void) => unknown;
    await act(async () => {
      await run("CREATE TABLE t (a INT)", onFailure);
    });
    expect(mockExecuteQuery).toHaveBeenCalledWith("CREATE TABLE t (a INT)", undefined, false, { onFailure });
  });

  test("QueryToolbar onSaveQuery opens save query modal", () => {
    const { queryByTestId } = render(<Studio />);
    expect(queryByTestId("savequerymodal")).toBeNull();
    const fn = capturedQueryToolbarProps.onSaveQuery as () => void;
    act(() => fn());
    expect(queryByTestId("savequerymodal")).not.toBeNull();
  });

  // --- BottomPanel callbacks ---
  test("BottomPanel onToggleMasking toggles per-user masking preference when deployment masking is enabled", () => {
    mockLoadMaskingConfig.mockImplementation(() => ({ ...NO_MASKING, enabled: true }));
    render(<Studio />);
    const fn = capturedBottomPanelProps.onToggleMasking as () => void;
    expect(fn).toBeDefined();
    act(() => fn());
    expect(mockSaveMaskingConfig).toHaveBeenCalledTimes(1);
    expect(mockSaveMaskingConfig).toHaveBeenCalledWith(false);
  });

  test("BottomPanel onLoadQuery updates current tab query", () => {
    render(<Studio />);
    const fn = capturedBottomPanelProps.onLoadQuery as (q: string) => void;
    act(() => fn("SELECT * FROM products"));
    expect(mockUpdateCurrentTab).toHaveBeenCalledWith({ query: "SELECT * FROM products" });
  });

  describe("Schema Diff's Apply Migration (#3595)", () => {
    const connection = {
      id: "pg-studio",
      name: "Studio PG",
      type: "postgres",
      host: "localhost",
      port: 5432,
      database: "appdb",
      createdAt: new Date(0),
    };
    const markTransactionOpened = mock(() => {});
    const origFetch = globalThis.fetch;
    let answer = migrationResult();

    beforeEach(() => {
      connMgrOverride = { activeConnection: connection };
      txnOverride = { markTransactionOpened };
      markTransactionOpened.mockClear();
      globalThis.fetch = mock(async (url: RequestInfo | URL, init?: RequestInit) => {
        if (!String(url).endsWith("/api/db/schema-migration")) return Response.json({ enabled: false });
        const asks = String(init?.body).includes("ask-as-result");
        const question = { outcome: "confirmation-required", confirmation: { token: "t" }, strategy: "transactional" };
        return Response.json(asks ? question : answer);
      }) as unknown as typeof fetch;
    });
    afterEach(() => {
      globalThis.fetch = origFetch;
    });

    const control = () => capturedBottomPanelProps.migration as MigrationControl;

    test("a migration that ended reads the explorer's schema and its open branches again", async () => {
      answer = migrationResult();
      render(<Studio />);
      const before = capturedSidebarProps.objectRefreshToken as number;
      mockFetchSchema.mockClear();
      await act(async () => control().apply(migrationPlan()));
      expect(control().run?.outcome).toEqual({ kind: "result", result: answer });
      expect(mockFetchSchema.mock.calls as unknown[][]).toEqual([[connection]]);
      expect(capturedSidebarProps.objectRefreshToken).toBe(before + 1);
      expect(markTransactionOpened).not.toHaveBeenCalled();
    });

    test("a transaction it could not roll back is offered to the person, above the editor", async () => {
      answer = migrationResult({ status: "rollback_failed", appliedStatements: [] });
      render(<Studio />);
      await act(async () => control().apply(migrationPlan()));
      expect(markTransactionOpened).toHaveBeenCalledTimes(1);
    });
  });

  // --- QuerySafetyDialog ---
  test("QuerySafetyDialog onProceed calls proceedSafetyCheck, which holds the run to its connection", () => {
    queryExecOverride = { safetyCheckQuery: "DROP TABLE users" };
    render(<Studio />);
    const fn = capturedSafetyDialogProps.onProceed as () => void;
    act(() => fn());
    // A dialog that asked for no typed value hands none on.
    expect(mockProceedSafetyCheck).toHaveBeenCalledTimes(1);
    expect(mockProceedSafetyCheck).toHaveBeenCalledWith();
    expect(mockForceExecuteQuery).not.toHaveBeenCalled();
  });

  test("QuerySafetyDialog is handed the safety check's typed confirmation, and its typed value reaches proceedSafetyCheck", () => {
    const name = crypto.randomUUID();
    const typedConfirmation = { type: "connection-name", expected: name, targets: [] };
    queryExecOverride = { safetyCheckQuery: "DROP TABLE users", safetyCheckTypedConfirmation: typedConfirmation };
    render(<Studio />);
    expect(capturedSafetyDialogProps.typedConfirmation).toEqual(typedConfirmation);
    const fn = capturedSafetyDialogProps.onProceed as (typed?: string) => void;
    act(() => fn(name));
    expect(mockProceedSafetyCheck).toHaveBeenCalledWith(name);
    expect(mockForceExecuteQuery).not.toHaveBeenCalled();
  });

  test("QuerySafetyDialog is handed the active connection's name, which a typed confirmation of it asks for (#1089)", () => {
    connMgrOverride = { activeConnection: pgConn };
    render(<Studio />);
    expect(capturedSafetyDialogProps.connectionName).toBe("TestPG");
  });

  test("QuerySafetyDialog is handed no connection name while no connection is active", () => {
    render(<Studio />);
    expect(capturedSafetyDialogProps.connectionName).toBeUndefined();
  });

  // --- Connection-change effect ---
  test("connection-change effect resets state and fetches schema", () => {
    connMgrOverride = { activeConnection: pgConn };
    render(<Studio />);
    expect(mockResetTransactionState).toHaveBeenCalled();
    expect(mockSetEditingEnabled).toHaveBeenCalledWith(false);
    expect(mockHandleDiscardChanges).toHaveBeenCalled();
    expect(mockFetchSchema).toHaveBeenCalledWith(pgConn);
    expect(mockSetTabs).toHaveBeenCalled();
  });

  test("connection-change effect fetches schema once even after metadata arrives late (#1402)", () => {
    connMgrOverride = { activeConnection: pgConn };
    metadataOverride = { metadata: null };
    const { rerender } = render(<Studio />);
    expect(mockFetchSchema).toHaveBeenCalledTimes(1);

    // Simulates `useProviderMetadata` resolving after the connection is already set, with the
    // connection itself unchanged: before the fix this re-ran the connection-change effect and
    // issued a second, identical schema read.
    metadataOverride = {};
    rerender(<Studio />);
    expect(mockFetchSchema).toHaveBeenCalledTimes(1);
  });

  test("connection-change effect re-reads schema when an edit keeps the same id (#1402)", () => {
    connMgrOverride = { activeConnection: pgConn };
    const { rerender } = render(<Studio />);
    expect(mockFetchSchema).toHaveBeenCalledTimes(1);
    expect(mockResetTransactionState).toHaveBeenCalledTimes(1);

    // Editing a connection keeps its `id` (use-connection-form.ts) but produces a new object:
    // keying the effect on the id alone would miss this and leave the old schema/transaction
    // state in place after a save.
    connMgrOverride = { activeConnection: { ...pgConn, database: "other" } };
    rerender(<Studio />);
    expect(mockFetchSchema).toHaveBeenCalledTimes(2);
    expect(mockResetTransactionState).toHaveBeenCalledTimes(2);
  });

  // --- profiler/codegen/testdata callbacks ---
  //
  // On the mobile schema tab since the sidebar became the object tree: these four are
  // reachable from one surface only until something re-homes them.
  test("onProfileTable opens profiler", () => {
    connMgrOverride = { activeConnection: pgConn };
    const { queryByTestId } = render(<Studio />);
    expect(queryByTestId("dataprofiler")).toBeNull();
    act(() => (capturedMobileNavProps.onTabChange as (tab: string) => void)("schema"));
    const fn = capturedSchemaExplorerProps.onProfileTable as (path: readonly string[]) => void;
    act(() => fn(["app", "users"]));
    expect(queryByTestId("dataprofiler")).not.toBeNull();
  });

  test("onGenerateCode opens code generator", () => {
    connMgrOverride = { activeConnection: pgConn };
    const { queryByTestId } = render(<Studio />);
    expect(queryByTestId("codegenerator")).toBeNull();
    act(() => (capturedMobileNavProps.onTabChange as (tab: string) => void)("schema"));
    const fn = capturedSchemaExplorerProps.onGenerateCode as (path: readonly string[]) => void;
    act(() => fn(["app", "users"]));
    expect(queryByTestId("codegenerator")).not.toBeNull();
  });

  test("onGenerateTestData opens test data generator", () => {
    connMgrOverride = { activeConnection: pgConn };
    const { queryByTestId } = render(<Studio />);
    expect(queryByTestId("testdatagenerator")).toBeNull();
    act(() => (capturedMobileNavProps.onTabChange as (tab: string) => void)("schema"));
    const fn = capturedSchemaExplorerProps.onGenerateTestData as (path: readonly string[]) => void;
    act(() => fn(["app", "users"]));
    expect(queryByTestId("testdatagenerator")).not.toBeNull();
  });

  test("onCreateTableClick opens create table modal", () => {
    connMgrOverride = { activeConnection: pgConn };
    const { queryByTestId } = render(<Studio />);
    expect(queryByTestId("createtablemodal")).toBeNull();
    act(() => (capturedMobileNavProps.onTabChange as (tab: string) => void)("schema"));
    const fn = capturedSchemaExplorerProps.onCreateTableClick as () => void;
    act(() => fn());
    // The flat explorer names no container, so the statement stays unqualified (#1391).
    expect(queryByTestId("createtablemodal")?.getAttribute("data-container")).toBe("[]");
  });

  test("Sidebar onShowDiagram opens schema diagram", async () => {
    const { queryByTestId } = render(<Studio />);
    expect(queryByTestId("schemadiagram")).toBeNull();
    const fn = capturedSidebarProps.onShowDiagram as () => void;
    await act(async () => fn());
    expect(queryByTestId("schemadiagram")).not.toBeNull();
  });

  // A failed catalog read empties the schema the diagram draws, so the diagram is handed the
  // read's error and a way to ask again, and does not wait on a read that already ended.
  test("the diagram is handed the catalog read's error, its loading state and a retry of the read", async () => {
    connMgrOverride = { activeConnection: pgConn, schemaError: "database is locked", isLoadingSchema: false };
    render(<Studio />);
    await act(async () => (capturedSidebarProps.onShowDiagram as () => void)());
    mockFetchSchema.mockClear();

    expect(capturedSchemaDiagramProps.schemaError).toBe("database is locked");
    expect(capturedSchemaDiagramProps.isLoadingSchema).toBe(false);
    act(() => (capturedSchemaDiagramProps.onRetrySchema as () => void)());
    expect(mockFetchSchema).toHaveBeenCalledTimes(1);
    expect(mockFetchSchema).toHaveBeenCalledWith(pgConn);
  });

  test("the panel's Docs tab, the Import dialog and the generators are handed the catalog read's error (#3749)", () => {
    connMgrOverride = { activeConnection: pgConn, schemaError: "database is locked", isLoadingSchema: false };
    render(<Studio />);
    expect(capturedBottomPanelProps.schemaError).toBe("database is locked");
    expect(capturedDataImportProps.schemaError).toBe("database is locked");
    expect(capturedCodeGenProps.schemaError).toBe("database is locked");
    expect(capturedTestDataProps.schemaError).toBe("database is locked");
  });

  test("with no connection active, the diagram's retry reads nothing", async () => {
    connMgrOverride = { schemaError: "database is locked" };
    render(<Studio />);
    await act(async () => (capturedSidebarProps.onShowDiagram as () => void)());
    mockFetchSchema.mockClear();

    act(() => (capturedSchemaDiagramProps.onRetrySchema as () => void)());
    expect(mockFetchSchema).not.toHaveBeenCalled();
  });

  // A split view whose chunk never arrives must not take the shell down with it (X5).
  describe("a split view that cannot be loaded", () => {
    test("the diagram says so in place, and Close takes it away", async () => {
      failingSplitViews.add("diagram");
      const { findByText, getByText, getByTestId, queryByTestId } = render(<Studio />);
      await act(async () => (capturedSidebarProps.onShowDiagram as () => void)());

      expect(await findByText("The diagram could not be loaded.")).toBeTruthy();
      expect(getByTestId("sidebar")).toBeTruthy();
      expect(getByTestId("query-editor")).toBeTruthy();

      fireEvent.click(getByText("Close"));
      expect(queryByTestId("chunk-error")).toBeNull();
    });

    test("the connection dialog says so over the shell, and Close takes it away", async () => {
      failingSplitViews.add("connection-dialog");
      const { findByText, getByText, getByTestId, queryByTestId } = render(<Studio />);
      act(() => (capturedSidebarProps.onAddConnection as () => void)());

      expect(await findByText("The connection dialog could not be loaded.")).toBeTruthy();
      expect(getByTestId("chunk-error").className).toContain("fixed");
      expect(getByTestId("sidebar")).toBeTruthy();

      fireEvent.click(getByText("Close"));
      expect(queryByTestId("chunk-error")).toBeNull();
    });

    test("the schema explorer says so inside its tab", async () => {
      failingSplitViews.add("schema-explorer");
      connMgrOverride = { activeConnection: pgConn };
      const { findByText, getByTestId } = render(<Studio />);
      act(() => (capturedMobileNavProps.onTabChange as (tab: string) => void)("schema"));

      expect(await findByText("The schema explorer could not be loaded.")).toBeTruthy();
      expect(getByTestId("sidebar")).toBeTruthy();
    });
  });

  // --- MobileHeader callbacks ---
  test("MobileHeader onSaveQuery opens save modal", () => {
    const { queryByTestId } = render(<Studio />);
    expect(queryByTestId("savequerymodal")).toBeNull();
    const fn = capturedMobileHeaderProps.onSaveQuery as () => void;
    act(() => fn());
    expect(queryByTestId("savequerymodal")).not.toBeNull();
  });

  test("MobileHeader onClearQuery clears current tab query", () => {
    render(<Studio />);
    const fn = capturedMobileHeaderProps.onClearQuery as () => void;
    act(() => fn());
    expect(mockUpdateCurrentTab).toHaveBeenCalledWith({ query: "" });
  });

  test("MobileHeader onExecuteQuery delegates to executeQuery", () => {
    render(<Studio />);
    const fn = capturedMobileHeaderProps.onExecuteQuery as () => void;
    act(() => fn());
    expect(mockExecuteQuery).toHaveBeenCalled();
  });

  test('MobileHeader onBeginTransaction calls handleTransaction("begin")', () => {
    render(<Studio />);
    const fn = capturedMobileHeaderProps.onBeginTransaction as () => void;
    act(() => fn());
    expect(mockHandleTransaction).toHaveBeenCalledWith("begin");
  });

  test('MobileHeader onCommitTransaction calls handleTransaction("commit")', () => {
    render(<Studio />);
    const fn = capturedMobileHeaderProps.onCommitTransaction as () => void;
    act(() => fn());
    expect(mockHandleTransaction).toHaveBeenCalledWith("commit");
  });

  test('MobileHeader onRollbackTransaction calls handleTransaction("rollback")', () => {
    render(<Studio />);
    const fn = capturedMobileHeaderProps.onRollbackTransaction as () => void;
    act(() => fn());
    expect(mockHandleTransaction).toHaveBeenCalledWith("rollback");
  });

  test("MobileHeader onTogglePlayground toggles playground mode", () => {
    render(<Studio />);
    const fn = capturedMobileHeaderProps.onTogglePlayground as () => void;
    act(() => fn());
    // playgroundMode is false by default → setPlaygroundMode(!false) = setPlaygroundMode(true)
    expect(mockSetPlaygroundMode).toHaveBeenCalledWith(true);
  });

  test("MobileHeader onToggleEditing enables editing when disabled", () => {
    render(<Studio />);
    const fn = capturedMobileHeaderProps.onToggleEditing as () => void;
    act(() => fn());
    expect(mockSetEditingEnabled).toHaveBeenCalledWith(true);
    expect(mockHandleDiscardChanges).not.toHaveBeenCalled();
  });

  test("MobileHeader onToggleEditing disables editing and discards changes when enabled", () => {
    editingOverride = { editingEnabled: true };
    render(<Studio />);
    const fn = capturedMobileHeaderProps.onToggleEditing as () => void;
    act(() => fn());
    expect(mockSetEditingEnabled).toHaveBeenCalledWith(false);
    expect(mockHandleDiscardChanges).toHaveBeenCalled();
  });

  test("MobileHeader onImport opens import modal", () => {
    const { queryByTestId } = render(<Studio />);
    expect(queryByTestId("dataimportmodal")).toBeNull();
    const fn = capturedMobileHeaderProps.onImport as () => void;
    act(() => fn());
    expect(queryByTestId("dataimportmodal")).not.toBeNull();
  });

  test("MobileHeader onExplain calls executeQuery with explain flag", () => {
    render(<Studio />);
    const fn = capturedMobileHeaderProps.onExplain as () => void;
    act(() => fn());
    expect(mockExecuteQuery).toHaveBeenCalledWith(undefined, undefined, true);
  });

  // --- Connection-change effect: setTabs updater ---
  test("connection-change effect retypes existing tabs via setTabs updater", () => {
    connMgrOverride = { activeConnection: pgConn };
    render(<Studio />);
    expect(mockSetTabs).toHaveBeenCalled();
    const updater = (mockSetTabs.mock.calls[0] as unknown[])[0] as (prev: unknown[]) => Array<{ type: string }>;
    const result = updater([
      { id: "tab-1", name: "Query 1", query: "SELECT 1", result: null, isExecuting: false, type: "mongodb" },
    ]);
    expect(result).toHaveLength(1);
    expect(result[0].type).toBe("sql");
  });

  test("an edit that keeps the connection's id and type writes no tab again", () => {
    connMgrOverride = { activeConnection: pgConn };
    const { rerender } = render(<Studio />);
    const writes = mockSetTabs.mock.calls.length;
    connMgrOverride = { activeConnection: { ...pgConn, database: "other" } };
    rerender(<Studio />);
    expect(mockSetTabs).toHaveBeenCalledTimes(writes);
  });

  test("connection-change effect retypes tabs to a planted engine's tab type when its provider declares that dialect (#427)", () => {
    // The engine declares queryLanguage "json" with a dialect of its own; before #427 the json rung matched
    // first and the dialect's arm below it was unreachable dead code.
    const planted = plantedEditorEngine();
    connMgrOverride = { activeConnection: { ...pgConn, type: planted.engine.id } };
    capabilitiesOverride = { queryLanguage: "json", queryDialect: planted.capabilities.queryDialect };
    render(<Studio />, { catalog: planted.catalog });
    const updater = (mockSetTabs.mock.calls[0] as unknown[])[0] as (prev: unknown[]) => Array<{ type: string }>;
    const result = updater([
      { id: "tab-1", name: "Query 1", query: "GET k", result: null, isExecuting: false, type: "sql" },
    ]);
    expect(result[0].type).toBe(planted.engine.client.editor.tabType);
  });

  test("a planted package engine's active connection renders Studio, its tabs typed and rendered by its entry", () => {
    // The tab type and the editor's Monaco language are read from the served engine's catalog entry, whatever the
    // declared capabilities say: the SQL capabilities of this file's metadata stub stay as they are.
    const planted = plantedEditorEngine();
    // The engine has no row in any table of bundled rows: Studio and its editor draw it from its entry alone.
    const { tabType } = planted.engine.client.editor;
    connMgrOverride = { activeConnection: { ...pgConn, id: "p1", type: planted.engine.id } };
    tabMgrOverride = {
      currentTab: { id: "tab-1", name: "Query 1", query: "{}", result: null, isExecuting: false, type: tabType },
    };
    render(<Studio />, { catalog: planted.catalog });

    const updater = (mockSetTabs.mock.calls[0] as unknown[])[0] as (prev: unknown[]) => Array<{ type: string }>;
    const retyped = updater([
      { id: "tab-1", name: "Query 1", query: "SELECT 1", result: null, isExecuting: false, type: "sql" },
    ]);
    expect(retyped[0]?.type).toBe(tabType);
    expect(capturedQueryEditorProps.language).toBe(planted.engine.client.editor.tabEditor.monacoId);
    expect(capturedQueryEditorProps.language).toBe("json");
    expect(capturedQueryEditorProps.databaseType).toBe(planted.engine.id);
  });

  // --- exportResults sql-ddl type mapping ---
  test("exportResults sql-ddl maps boolean and date sample values", async () => {
    tabMgrOverride = {
      currentTab: {
        id: "tab-1",
        name: "Users",
        query: "SELECT 1",
        result: {
          rows: [{ active: true, created: new Date("2026-01-01T00:00:00Z") }],
          fields: ["active", "created"],
          rowCount: 1,
          executionTime: 5,
        },
        isExecuting: false,
        type: "sql",
      },
    };
    render(<Studio />);
    const exportFn = capturedBottomPanelProps.onExportResults as (format: string) => void;
    act(() => exportFn("sql-ddl"));
    expect(mockCreateObjectURL).toHaveBeenCalledTimes(1);
    const blob = (mockCreateObjectURL.mock.calls[0] as unknown[])[0] as Blob;
    const content = await blob.text();
    expect(content).toContain('"active" BOOLEAN');
    expect(content).toContain('"created" TIMESTAMP');
  });

  // --- Mobile: database tab ---
  test("mobile database tab lists connections and selecting one returns to editor", () => {
    connMgrOverride = { connections: [pgConn] };
    const { queryByTestId } = render(<Studio />);
    expect(queryByTestId("connections-list")).toBeNull();
    const onTabChange = capturedMobileNavProps.onTabChange as (tab: string) => void;
    act(() => onTabChange("database"));
    expect(queryByTestId("connections-list")).not.toBeNull();
    const addFn = capturedConnectionsListProps.onAddConnection as () => void;
    act(() => addFn());
    expect(capturedConnectionModalProps.isOpen).toBe(true);
    const selectFn = capturedConnectionsListProps.onSelectConnection as (c: unknown) => void;
    act(() => selectFn(pgConn));
    expect(mockSetActiveConnection).toHaveBeenCalledWith(pgConn);
    expect(queryByTestId("connections-list")).toBeNull();
  });

  test("a refused pick keeps the mobile connections list open", () => {
    const unknown = { id: "u1", type: "acmefoo", name: "Acme" };
    connMgrOverride = { connections: [pgConn, unknown] };
    const { queryByTestId } = render(<Studio />);
    act(() => (capturedMobileNavProps.onTabChange as (tab: string) => void)("database"));
    mockSetActiveConnection.mockImplementationOnce(() => false);

    act(() => (capturedConnectionsListProps.onSelectConnection as (c: unknown) => void)(unknown));

    expect(mockSetActiveConnection).toHaveBeenCalledWith(unknown);
    expect(queryByTestId("connections-list")).not.toBeNull();
  });

  const idle = { ...pgConn, id: "i1", type: IDLE.id, name: "Events" };
  /** The server has the engine of `idle` and a choice without it. */
  function answeringIdle(): void {
    const engines = [engineOfRow(IDLE.id, { name: IDLE.name, inUse: false })];
    globalThis.fetch = mock(async (url: string, init?: RequestInit) =>
      String(url).endsWith("/api/admin/engines")
        ? Response.json(enginesAnswer([unusedRow(IDLE.id, { saved: false, engines })], savedVersion(1)))
        : originalFetch(url, init),
    ) as unknown as typeof fetch;
  }

  test("an administrator's pick of a connection of an engine not in use opens New Connection at that engine", async () => {
    answeringIdle();
    connMgrOverride = { connections: [pgConn, idle] };
    const { queryByTestId } = render(<Studio />, { catalog: withNotInUse(defaultClientCatalog()) });
    act(() => (capturedMobileNavProps.onTabChange as (tab: string) => void)("database"));

    const surfaces = {
      sidebar: () => capturedSidebarProps,
      "mobile header": () => capturedMobileHeaderProps,
      "mobile list": () => capturedConnectionsListProps,
      palette: () => capturedCommandPaletteProps,
    };
    for (const [surface, props] of Object.entries(surfaces)) {
      mockToast.mockClear();
      mockSetActiveConnection.mockClear();
      act(() => void (props().onSelectConnection as (c: unknown) => void)(idle));
      await waitFor(() => expect({ surface, calls: mockToast.mock.calls.length }).toEqual({ surface, calls: 1 }));
      expect(mockSetActiveConnection).not.toHaveBeenCalled();
      expect(queryByTestId("connections-list")).not.toBeNull();
      const [[params]] = mockToast.mock.calls as [[{ action: { label: string; onClick: () => void } }]];
      const { action } = params;
      expect(action.label).toBe("Add engine");
      act(() => action.onClick());
      expect(capturedConnectionModalProps).toMatchObject({ isOpen: true, initialSearch: "Acme Idle" });
      expect(capturedConnectionModalProps.unusedEngines).toBeDefined();
      act(() => (capturedConnectionModalProps.onClose as () => void)());
      expect(queryByTestId("connection-modal")).toBeNull();
    }

    act(() => (capturedSidebarProps.onAddConnection as () => void)());
    expect(capturedConnectionModalProps.isOpen).toBe(true);
    expect(capturedConnectionModalProps.initialSearch).toBeUndefined();
  });

  test("with custom connections off, such a pick offers no dialog", async () => {
    answeringIdle();
    connMgrOverride = { customConnections: false, connections: [pgConn, idle] };
    render(<Studio />, { catalog: withNotInUse(defaultClientCatalog()) });
    act(() => void (capturedSidebarProps.onSelectConnection as (c: unknown) => void)(idle));
    await waitFor(() => expect(mockToast).toHaveBeenCalledTimes(1));
    const [[{ description, action }]] = mockToast.mock.calls as unknown as [
      [{ description: string; action?: unknown }],
    ];
    expect(description).toBe(`Events: ${IDLE_SENTENCE}`);
    expect(action).toBeUndefined();
  });

  test("a user's connection dialog is handed nothing that adds an engine", () => {
    authOverride = { isAdmin: false };
    render(<Studio />, { catalog: withNotInUse(defaultClientCatalog()) });
    act(() => (capturedSidebarProps.onAddConnection as () => void)());
    expect(capturedConnectionModalProps.isOpen).toBe(true);
    expect(capturedConnectionModalProps.unusedEngines).toBeUndefined();
  });

  /*
    ALLOW_CUSTOM_CONNECTIONS off: every control that creates or repoints a connection of the user's own
    is withheld, on the desktop sidebar, the mobile header, the mobile database tab and the command
    palette, so no surface offers what the server answers with 403. Delete stays: on an unmanaged
    seed's copy it dismisses the seed and makes no connection.
  */
  test("with custom connections off, no surface offers to add, edit or duplicate a connection", () => {
    connMgrOverride = { customConnections: false, activeConnection: pgConn, connections: [pgConn] };
    const { queryByText } = render(<Studio />);

    expect(capturedSidebarProps.onAddConnection).toBeUndefined();
    expect(capturedSidebarProps.onEditConnection).toBeUndefined();
    expect(capturedSidebarProps.onDuplicateConnection).toBeUndefined();
    expect(capturedSidebarProps.onDeleteConnection).toBeDefined();
    expect(capturedMobileHeaderProps.onAddConnection).toBeUndefined();
    expect(capturedCommandPaletteProps.onAddConnection).toBeUndefined();

    act(() => (capturedMobileNavProps.onTabChange as (tab: string) => void)("database"));

    expect(capturedConnectionsListProps.onAddConnection).toBeUndefined();
    expect(capturedConnectionsListProps.onDuplicateConnection).toBeUndefined();
    expect(capturedConnectionsListProps.onDeleteConnection).toBeDefined();
    expect(queryByText(/Add/)).toBeNull();
  });

  /*
    ALLOW_CUSTOM_CONNECTIONS off: the lists show the seeds alone, so a drag hands back their order
    only. The user's own connections, hidden meanwhile, keep their places in the saved order: the
    full order [own-a, seed:b, own-c, seed:d] with the two seeds reordered gives
    [own-a, seed:d, own-c, seed:b], and not the seeds alone, which would move both hidden
    connections to the bottom once the switch is on again. seed:b is an unmanaged seed whose
    editable copy is in storage too, and it is counted once.
  */
  test.each(["desktop", "mobile"] as const)(
    "with custom connections off, a reorder (%s) keeps every hidden connection where it was",
    (surface) => {
      const seedB = { id: "seed:b", seedId: "b", type: "postgres", name: "B", managed: false };
      const seedD = { id: "seed:d", seedId: "d", type: "postgres", name: "D", managed: true };
      mockStorageGetConnections.mockReturnValue([
        { id: "own-a", type: "postgres", name: "Own A" },
        seedB,
        { id: "own-c", type: "postgres", name: "Own C" },
      ]);
      mockStorageGetConnectionOrder.mockReturnValue(["own-a", "seed:b", "own-c", "seed:d"]);
      connMgrOverride = { customConnections: false, activeConnection: seedB, connections: [seedB, seedD] };
      render(<Studio />);
      if (surface === "mobile") {
        act(() => (capturedMobileNavProps.onTabChange as (tab: string) => void)("database"));
      }
      const props = surface === "mobile" ? capturedConnectionsListProps : capturedSidebarProps;

      act(() => (props.onReorderConnections as (order: string[]) => void)(["seed:d", "seed:b"]));

      expect(mockStorageSetConnectionOrder).toHaveBeenCalledWith(["own-a", "seed:d", "own-c", "seed:b"]);
    },
  );

  // The saved order predates seed:d and own-c, so the lists would show [seed:b, own-a, seed:d, own-c]
  // with every connection: that is the full order the hidden connections keep their places in.
  test("with custom connections off, a reorder keeps in place a hidden connection the saved order never named", () => {
    const seedB = { id: "seed:b", seedId: "b", type: "postgres", name: "B", managed: true };
    const seedD = { id: "seed:d", seedId: "d", type: "postgres", name: "D", managed: true };
    mockStorageGetConnections.mockReturnValue([
      { id: "own-a", type: "postgres", name: "Own A" },
      { id: "own-c", type: "postgres", name: "Own C" },
    ]);
    mockStorageGetConnectionOrder.mockReturnValue(["seed:b", "own-a"]);
    connMgrOverride = { customConnections: false, activeConnection: seedB, connections: [seedB, seedD] };
    render(<Studio />);

    act(() => (capturedSidebarProps.onReorderConnections as (order: string[]) => void)(["seed:d", "seed:b"]));

    expect(mockStorageSetConnectionOrder).toHaveBeenCalledWith(["seed:d", "own-a", "seed:b", "own-c"]);
  });

  /*
    ALLOW_CUSTOM_CONNECTIONS off: the list the shell rebuilds after a delete comes from storage,
    which still holds the user's own connections. The next selection is the first connection the
    lists show, never a hidden one, which the hook would report as no connection at all.
  */
  test("with custom connections off, deleting the open connection selects the first one listed, never a hidden one", () => {
    const own = { id: "own-1", type: "postgres", name: "My own" };
    const sandbox = { id: "seed:sandbox", seedId: "sandbox", type: "postgres", name: "Sandbox", managed: false };
    const reports = { id: "seed:reports", seedId: "reports", type: "postgres", name: "Reports", managed: false };
    mockStorageGetConnections.mockReturnValue([own, reports]);
    connMgrOverride = { customConnections: false, activeConnection: sandbox, connections: [sandbox, reports] };
    render(<Studio />);

    act(() => (capturedSidebarProps.onDeleteConnection as (id: string) => void)("seed:sandbox"));
    fireEvent.click(within(document.body as HTMLElement).getByText("Delete"));

    expect(mockStorageDeleteConnection).toHaveBeenCalledWith("seed:sandbox");
    expect(mockSetConnections).toHaveBeenCalledWith([own, reports]);
    expect(mockActivateFallback).toHaveBeenCalledWith(reports);
    expect(mockActivateFallback).not.toHaveBeenCalledWith(own);
  });

  test("mobile database tab Add button opens connection modal", () => {
    const { getByText, queryByTestId } = render(<Studio />);
    const onTabChange = capturedMobileNavProps.onTabChange as (tab: string) => void;
    act(() => onTabChange("database"));
    fireEvent.click(getByText(/Add/));
    expect(queryByTestId("connection-modal")).not.toBeNull();
  });

  // --- Mobile: schema tab ---
  test("mobile schema tab shows empty state without a connection", () => {
    const { queryByTestId, getByText } = render(<Studio />);
    const onTabChange = capturedMobileNavProps.onTabChange as (tab: string) => void;
    act(() => onTabChange("schema"));
    expect(queryByTestId("schema-explorer")).toBeNull();
    expect(getByText("Select a connection first")).not.toBeNull();
  });

  test("mobile schema tab table click returns to editor", () => {
    connMgrOverride = { activeConnection: pgConn, connections: [pgConn] };
    const { queryByTestId } = render(<Studio />);
    const onTabChange = capturedMobileNavProps.onTabChange as (tab: string) => void;
    act(() => onTabChange("schema"));
    expect(queryByTestId("schema-explorer")).not.toBeNull();
    const tableClick = capturedSchemaExplorerProps.onTableClick as (name: string) => void;
    act(() => tableClick("users"));
    expect(mockHandleTableClick).toHaveBeenCalledWith("users", mockExecuteQuery);
    expect(queryByTestId("schema-explorer")).toBeNull();
  });

  test("mobile schema tab generate select returns to editor", () => {
    connMgrOverride = { activeConnection: pgConn };
    const { queryByTestId } = render(<Studio />);
    act(() => (capturedMobileNavProps.onTabChange as (tab: string) => void)("schema"));
    const genFn = capturedSchemaExplorerProps.onGenerateSelect as (name: string) => void;
    act(() => genFn("users"));
    expect(mockHandleGenerateSelect).toHaveBeenCalledWith("users");
    expect(queryByTestId("schema-explorer")).toBeNull();
  });

  test("mobile schema count returns to the editor with the complete object address", () => {
    connMgrOverride = { activeConnection: pgConn };
    const { queryByTestId } = render(<Studio />);
    act(() => (capturedMobileNavProps.onTabChange as (tab: string) => void)("schema"));
    act(() => (capturedSchemaExplorerProps.onGenerateCount as (path: readonly string[]) => void)(["app", "users"]));
    expect(mockHandleGenerateCount).toHaveBeenCalledWith(["app", "users"]);
    expect(mockExecuteQuery).not.toHaveBeenCalled();
    expect(queryByTestId("schema-explorer")).toBeNull();
  });

  test("mobile schema tab table tool callbacks open modals and maintenance", () => {
    connMgrOverride = { activeConnection: pgConn };
    const { queryByTestId } = render(<Studio />);
    act(() => (capturedMobileNavProps.onTabChange as (tab: string) => void)("schema"));
    act(() => (capturedSchemaExplorerProps.onCreateTableClick as () => void)());
    expect(queryByTestId("createtablemodal")).not.toBeNull();
    act(() => (capturedSchemaExplorerProps.onProfileTable as (p: readonly string[]) => void)(["app", "users"]));
    expect(queryByTestId("dataprofiler")).not.toBeNull();
    act(() => (capturedSchemaExplorerProps.onGenerateCode as (p: readonly string[]) => void)(["app", "users"]));
    expect(queryByTestId("codegenerator")).not.toBeNull();
    act(() => (capturedSchemaExplorerProps.onGenerateTestData as (p: readonly string[]) => void)(["app", "users"]));
    expect(queryByTestId("testdatagenerator")).not.toBeNull();
    act(() => (capturedSchemaExplorerProps.onOpenMaintenance as () => void)());
    expect(mockRouterPush).toHaveBeenCalledWith("/admin/operations");
  });

  // --- QueryToolbar execution/transaction callbacks ---
  test("QueryToolbar onExecuteQuery delegates to executeQuery", () => {
    render(<Studio />);
    const fn = capturedQueryToolbarProps.onExecuteQuery as () => void;
    act(() => fn());
    expect(mockExecuteQuery).toHaveBeenCalled();
  });

  test("QueryToolbar onCancelQuery delegates to cancelQuery", () => {
    render(<Studio />);
    const fn = capturedQueryToolbarProps.onCancelQuery as () => void;
    act(() => fn());
    expect(mockCancelQuery).toHaveBeenCalled();
  });

  /*
   * Both cancel handlers are wired straight to a button's `onClick`, and React
   * hands a click handler its MouseEvent as the first argument. `cancelQuery`
   * reads that first slot as a tab id, and an event object is truthy, so it
   * names a tab that holds no run: the fetch is never aborted, `/api/db/cancel`
   * is never sent, and the button reports nothing. TypeScript cannot catch it —
   * an optional parameter still satisfies `() => void`.
   *
   * So what these call sites owe is ARITY, not merely delegation. Calling the
   * captured prop with no arguments — as the delegation tests above do — passes
   * either way; the argument has to be supplied here for the assertion to mean
   * anything.
   */
  test("cancel handlers forward no arguments to cancelQuery", () => {
    render(<Studio />);
    const clickEvent = { type: "click", preventDefault: () => {} };

    act(() => (capturedQueryToolbarProps.onCancelQuery as (e: unknown) => void)(clickEvent));
    expect(mockCancelQuery.mock.calls.at(-1)).toEqual([]);

    act(() => (capturedMobileHeaderProps.onCancelQuery as (e: unknown) => void)(clickEvent));
    expect(mockCancelQuery.mock.calls.at(-1)).toEqual([]);
  });

  // SF-023: closing a tab stops its run as Stop does; a tab the manager keeps open (the last one) is not cancelled.
  test("closing a tab cancels that tab's run, and only when the tab closed", () => {
    const closeTab = mock((_id: string, _e: unknown) => true);
    tabMgrOverride = { closeTab };
    render(<Studio />);
    const event = { stopPropagation: () => {} };

    act(() => (capturedTabBarProps.onCloseTab as (id: string, e: unknown) => void)("tab-1", event));
    expect(closeTab).toHaveBeenCalledWith("tab-1", event);
    // Silently: the close's own Undo toast must stay the one on top.
    expect(mockCancelQuery.mock.calls.at(-1) as unknown[]).toEqual(["tab-1", { silent: true }]);

    mockCancelQuery.mockClear();
    closeTab.mockImplementation(() => false);
    act(() => (capturedTabBarProps.onCloseTab as (id: string, e: unknown) => void)("tab-1", event));
    expect(mockCancelQuery).not.toHaveBeenCalled();
  });

  test("QueryToolbar transaction callbacks delegate to handleTransaction", () => {
    render(<Studio />);
    act(() => (capturedQueryToolbarProps.onBeginTransaction as () => void)());
    expect(mockHandleTransaction).toHaveBeenCalledWith("begin");
    act(() => (capturedQueryToolbarProps.onCommitTransaction as () => void)());
    expect(mockHandleTransaction).toHaveBeenCalledWith("commit");
    act(() => (capturedQueryToolbarProps.onRollbackTransaction as () => void)());
    expect(mockHandleTransaction).toHaveBeenCalledWith("rollback");
  });

  test("QueryToolbar onTogglePlayground toggles playground mode", () => {
    render(<Studio />);
    const fn = capturedQueryToolbarProps.onTogglePlayground as () => void;
    act(() => fn());
    expect(mockSetPlaygroundMode).toHaveBeenCalledWith(true);
  });

  // --- QueryEditor callbacks ---
  test("QueryEditor onContentChange updates the owning tab by id", () => {
    render(<Studio />);
    const fn = capturedQueryEditorProps.onContentChange as (val: string) => void;
    act(() => fn("SELECT 2"));
    expect(mockUpdateTabById).toHaveBeenCalledWith("tab-1", { query: "SELECT 2" });
  });

  test("QueryEditor's document is the open tab (#3880)", () => {
    render(<Studio />);
    expect(capturedQueryEditorProps.documentId).toBe("tab-1");
  });

  test("QueryEditor, the Test Data dialog and the import dialog are handed the active connection's type, which picks an SQL engine's quoting", () => {
    connMgrOverride = { activeConnection: { ...pgConn, type: "libredb" } };
    render(<Studio />);
    expect(capturedQueryEditorProps.databaseType).toBe("libredb");
    expect(capturedTestDataProps.databaseType).toBe("libredb");
    expect(capturedDataImportProps.databaseType).toBe("libredb");
  });

  test("QueryEditor receives provider labels (#3866)", () => {
    render(<Studio />);
    expect(capturedQueryEditorProps.labels).toEqual({
      entityName: "Table",
      entitiesName: "Tables",
      selectAction: "SELECT * FROM",
      searchPlaceholder: "Search...",
      editorLanguage: "sql",
    });
  });

  test("the Test Data dialog is handed a writer that asks this application's route for the whole insert request of the active connection", async () => {
    const text = `insert ${crypto.randomUUID()}`;
    const posted: Array<{ url: string; body: Record<string, unknown> }> = [];
    globalThis.fetch = mock(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/api/db/objects/request")) {
        posted.push({ url, body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown> });
        return Response.json({ text });
      }
      return Response.json({});
    }) as unknown as typeof fetch;
    connMgrOverride = { activeConnection: pgConn };
    render(<Studio />);

    const write = capturedTestDataProps.writeTestDataRequest as
      | ((
          path: readonly string[],
          columns: ReadonlyArray<{ name: string; type: string }>,
          options: { rows: number; unique: readonly string[] },
        ) => Promise<string>)
      | undefined;
    expect(typeof write).toBe("function");
    const answered = await write?.(["app", "orders"], [{ name: "ref", type: "string" }], { rows: 10, unique: ["ref"] });

    expect(answered).toBe(text);
    expect(posted).toHaveLength(1);
    const body = posted[0]?.body;
    expect({
      connection: body?.connection,
      form: body?.form,
      path: body?.path,
      columns: body?.columns,
      rows: body?.rows,
      unique: body?.unique,
    }).toEqual({
      connection: pgConn,
      form: "insert",
      path: ["app", "orders"],
      columns: [{ name: "ref", type: "string" }],
      rows: 10,
      unique: ["ref"],
    });
  });

  test("with no active connection the Test Data dialog is handed no writer", () => {
    connMgrOverride = { activeConnection: null };
    render(<Studio />);
    expect(Object.hasOwn(capturedTestDataProps, "writeTestDataRequest")).toBe(true);
    expect(capturedTestDataProps.writeTestDataRequest).toBeUndefined();
  });

  test("runTestData hands the Test Data dialog's failure channel to the run", async () => {
    connMgrOverride = { activeConnection: pgConn };
    render(<Studio />);
    act(() => sidebarActions().onGenerateTestData?.({ path: ["app", "users"], name: "users", kind: "table" }));
    const onFailure = mock((_message: string) => {});

    await act(async () => {
      await (capturedTestDataProps.onExecuteQuery as (sql: string, onFailure?: (message: string) => void) => unknown)(
        "INSERT 1",
        onFailure,
      );
    });

    const options = (mockExecuteQuery.mock.calls.at(-1) as unknown[])[3] as { onFailure?: unknown };
    expect(options.onFailure).toBe(onFailure);
  });

  test("runTestData answers the run's outcome, so a refusal reaches the dialog", async () => {
    connMgrOverride = { activeConnection: pgConn };
    render(<Studio />);
    act(() => sidebarActions().onGenerateTestData?.({ path: ["app", "users"], name: "users", kind: "table" }));
    const failures: string[] = [];
    const onFailure = (message: string) => failures.push(message);
    const run = capturedTestDataProps.onExecuteQuery as (
      sql: string,
      onFailure?: (message: string) => void,
    ) => Promise<boolean | void> | void;

    // The mock is declared `() => void`; the run hands it the shell's four arguments, so it is read
    // through the slot that receives them.
    const executeMock = mockExecuteQuery as unknown as {
      mockImplementationOnce: (fn: (...args: unknown[]) => unknown) => void;
    };
    executeMock.mockImplementationOnce(async (_sql: unknown, _tab: unknown, _explain: unknown, options: unknown) => {
      (options as { onFailure?: (message: string) => void }).onFailure?.("The engine refused the rows.");
      return false;
    });
    const refused = await run("INSERT 1", onFailure);
    expect(refused).toBe(false);
    expect(failures).toEqual(["The engine refused the rows."]);

    executeMock.mockImplementationOnce(async () => true);
    const landed = await run("INSERT 1", onFailure);
    expect(landed).toBe(true);
  });

  test("QueryEditor onExecute is the editor's run, called once per command", () => {
    render(<Studio />);
    const fn = capturedQueryEditorProps.onExecute as (query: string) => void;
    act(() => fn("SELECT 7"));
    expect(mockRunEditorStatement).toHaveBeenCalledTimes(1);
    expect(mockRunEditorStatement).toHaveBeenCalledWith("SELECT 7");
  });

  test("QueryEditor onExplain executes explain query", () => {
    render(<Studio />);
    const fn = capturedQueryEditorProps.onExplain as () => void;
    act(() => fn());
    expect(mockExecuteQuery).toHaveBeenCalledWith(undefined, undefined, true);
  });

  // =========================================================================
  // The agent (#329 T10a, #3891)
  // =========================================================================

  /**
   * The gate is the whole point of this group: with the runtime off — which is the
   * default, and what every existing deployment is — the shell must contain no agent
   * surface and must ask the agent routes for nothing. The capability hook is real
   * here; only the server's answer is stubbed.
   */
  function mockAgentConfig(enabled: boolean) {
    const fetchMock = mock(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/agent/config")) {
        return new Response(JSON.stringify({ enabled }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    return fetchMock;
  }

  const managedConn = { ...pgConn, id: "seed:sales", name: "Sales", managed: true, seedId: "sales" };

  test("with the agent runtime off there is no panel and no agent run is asked for", async () => {
    const fetchMock = mockAgentConfig(false);
    const { queryByTestId } = render(<Studio />);

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalled();
    });

    expect(queryByTestId("agent-panel")).toBeNull();
    // Every agent URL, not just today's run routes: a leak to a route added later
    // would otherwise pass this test vacuously. The discovery probe is the one
    // agent request a disabled server is allowed to receive.
    const requested = fetchMock.mock.calls.map(([input]) => String(input));
    expect(requested.filter((url) => url.includes("/api/agent/") && !url.includes("/api/agent/config"))).toEqual([]);
    expect(capturedMobileNavProps.onOpenAgent).toBeUndefined();
  });

  test.each([
    ["NO_MODEL_CONFIGURED", "model-not-set-up", true],
    ["SETTINGS_UNKNOWN", "settings-unknown", false],
  ])("%s is said to an administrator and nobody else is shown anything", async (reason, cause, beginsHidden) => {
    const answer = { enabled: false, reason, detail: "LLM_PROVIDER is not known." };
    const fetchMock = mock(async () => new Response(JSON.stringify(answer), { status: 200 }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const { findByTestId, queryByTestId, unmount } = render(<Studio />);
    expect((await findByTestId("agent-not-set-up")).textContent).toBe(`${cause}: LLM_PROVIDER is not known.`);
    expect(setUpIsHidden).toBe(beginsHidden);
    expect(queryByTestId("agent-panel")).toBeNull();
    expect(capturedCommandPaletteProps.onAskAgent).toBeUndefined();
    expect(capturedMobileNavProps.onOpenAgent).toBeDefined();
    unmount();

    authOverride = { isAdmin: false };
    fetchMock.mockClear();
    const other = render(<Studio />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await act(async () => {});
    expect(other.queryByTestId("agent-not-set-up")).toBeNull();
    expect(capturedMobileNavProps.onOpenAgent).toBeUndefined();
  });

  const agentTargetName = () => (capturedAgentPanelProps.target as { name: string } | null)?.name;
  const agentRefusals = () => (capturedAgentPanelProps.target as { refusals: string[] }).refusals;

  test("the panel is handed the open connection by the id the server knows, with its database", async () => {
    mockAgentConfig(true);
    connMgrOverride = { activeConnection: managedConn, connections: [managedConn], activeCatalog: "eu" };
    const { findByTestId } = render(<Studio />);
    await findByTestId("agent-panel");

    expect(capturedAgentPanelProps.place).toEqual({ connectionId: "seed:sales", catalog: "eu" });
    expect(capturedAgentPanelProps.open).toEqual({ connectionId: "seed:sales", catalog: "eu" });
    expect(agentTargetName()).toBe("Sales, database eu");
    expect(agentRefusals()).toEqual([]);
    expect((capturedAgentPanelProps.nameOf as (id: string) => string | null)("seed:sales")).toBe("Sales");
    expect((capturedAgentPanelProps.nameOf as (id: string) => string | null)("seed:gone")).toBeNull();
  });

  test("two people an identity provider gives one username share nothing the agent remembers", async () => {
    mockAgentConfig(true);
    connMgrOverride = { activeConnection: managedConn, connections: [managedConn] };
    const idpIssuer = "https://login.example.test";
    const signedInAs = (idpSubject: string) => {
      authOverride = { user: { ...STABLE_USER, idpSubject, idpIssuer } };
    };
    const conversation = () => capturedAgentPanelProps.conversation as ConversationStore;
    signedInAs("subject-1");
    const first = render(<Studio />);
    await first.findByTestId("agent-panel");
    act(() => conversation().writeDraft({ text: "unsent" }));
    first.unmount();
    signedInAs("subject-2");
    const second = render(<Studio />);
    await second.findByTestId("agent-panel");
    expect(conversation().draft().text).toBe("");
    second.unmount();
    signedInAs("subject-1");
    await render(<Studio />).findByTestId("agent-panel");
    expect(conversation().draft().text).toBe("unsent");
  });

  test("the schemas chosen on one connection stay with it while another one is open", async () => {
    mockAgentConfig(true);
    // Its engine has two levels, so a choice there is a schema in a database.
    const other = { ...managedConn, id: "m2", seedId: "other", name: "Other", type: "mssql" as const };
    const opened = (activeConnection: typeof managedConn | typeof other) => {
      connMgrOverride = { activeConnection, connections: [managedConn, other] };
    };
    const conversation = () => capturedAgentPanelProps.conversation as ConversationStore;
    opened(managedConn);
    const view = render(<Studio />);
    await view.findByTestId("agent-panel");
    act(() => conversation().chooseContainers([["erp"]]));
    expect(conversation().containers()).toEqual([["erp"]]);
    opened(other);
    view.rerender(<Studio />);
    await waitFor(() => expect(capturedAgentPanelProps.place).toEqual({ connectionId: "seed:other" }));
    expect(conversation().containers()).toBeNull();
    act(() => conversation().chooseContainers([["Sales", "erp"]]));
    expect(conversation().containers()).toEqual([["Sales", "erp"]]);
    opened(managedConn);
    view.rerender(<Studio />);
    await waitFor(() => expect(capturedAgentPanelProps.place).toEqual({ connectionId: "seed:sales" }));
    expect(conversation().containers()).toEqual([["erp"]]);
  });

  // A connection of the user's own is opened by the server from the copy it stores (#3632).
  test("a user's own connection is asked about by its own: id while the server offers it, else with what keeps it off", async () => {
    mockAgentConfig(true);
    const own = (availability: unknown) => ({
      activeConnection: pgConn,
      connections: [pgConn],
      ownConnections: { state: "answered", availability },
    });
    connMgrOverride = own({ available: true, unmet: [] });
    const { findByTestId, unmount } = render(<Studio />);
    await findByTestId("agent-panel");
    expect(capturedAgentPanelProps.place).toEqual({ connectionId: "own:c1" });
    unmount();

    connMgrOverride = own({ available: false, unmet: ["SWITCH_OFF"] });
    await render(<Studio />).findByTestId("agent-panel");
    expect(capturedAgentPanelProps.place).toBeNull();
    expect(agentRefusals()).toHaveLength(1);
    // Its conversation can still be read there, and nothing else in Studio leads to the agent.
    expect(capturedAgentPanelProps.open).toEqual({ connectionId: "own:c1" });
    expect(capturedCommandPaletteProps.onAskAgent).toBeUndefined();
  });

  // The deployment rule `nickname`, with masking switched on or off.
  test.each([
    ["the name of the deployment rule", true, true, { except: ["nickname"] }],
    ["the name of the deployment rule, also with masking switched off", false, true, { except: ["nickname"] }],
    ["no values before the deployment masking policy has loaded", true, false, undefined],
  ])("a question on a connection that sends column values goes with %s", async (_, enabled, ready, columnValues) => {
    const fetchMock = mockAgentConfig(true);
    const rule = { id: "custom-1", name: "Nick", columnPatterns: ["nickname"], enabled: true, isBuiltin: false };
    mockShouldMask.mockImplementation(() => enabled);
    maskingPolicyReady = ready;
    mockLoadMaskingConfig.mockImplementation(() => ({
      ...NO_MASKING,
      enabled,
      patterns: [{ ...rule, maskType: "full" }],
    }));
    const sending = { ...managedConn, agentColumnValues: true };
    connMgrOverride = { activeConnection: sending, connections: [sending] };
    await render(<Studio />).findByTestId("agent-panel");
    // The panel's notice asks for the same as the question.
    expect((capturedAgentPanelProps.columnValues as () => unknown)()).toEqual(columnValues ?? null);
    const conversation = capturedAgentPanelProps.conversation as ConversationStore;
    await act(() => conversation.send({ question: "Who?", permission: "read-data", attachments: [] }));
    const calls = fetchMock.mock.calls as unknown as [string, RequestInit?][];
    const sent = calls.flatMap(([url, init]) => (String(url).endsWith("/api/agent/runs") ? [String(init?.body)] : []));
    expect(sent.map((body) => JSON.parse(body).columnValues)).toEqual([columnValues]);
  });

  // The two connections a default deployment ships are editable seed copies, so this is the path that decides whether
  // the agent can be asked anything out of the box.
  const servedSeed = {
    ...pgConn,
    id: "seed:sample",
    name: "Sample",
    managed: false,
    seedId: "sample",
    createdAt: "1970-01-01T00:00:00.000Z",
  };
  const seedCopy = { ...servedSeed, createdAt: new Date(0) };

  test("an untouched copy of an editable seed can be asked about, one edited to reach another database cannot", async () => {
    mockAgentConfig(true);
    const servedSeeds = { loaded: true, seeds: [servedSeed] };
    connMgrOverride = { activeConnection: seedCopy, connections: [seedCopy], servedSeeds };
    const { findByTestId, unmount } = render(<Studio />);
    await findByTestId("agent-panel");
    expect(capturedAgentPanelProps.place).toEqual({ connectionId: "seed:sample" });
    unmount();

    const edited = { ...seedCopy, database: "somewhere-else" };
    connMgrOverride = { activeConnection: edited, connections: [edited], servedSeeds };
    await render(<Studio />).findByTestId("agent-panel");
    expect(capturedAgentPanelProps.place).toBeNull();
    // The server's id names another database than the open one.
    expect(capturedAgentPanelProps.open).toBeNull();
    expect(agentRefusals()[0]).toContain("The server does not have Sample");
  });

  test("the panel is told when it could not be read who is signed in", async () => {
    mockAgentConfig(true);
    connMgrOverride = { activeConnection: managedConn, connections: [managedConn] };
    authOverride = { user: null, isUserUnread: true };
    await render(<Studio />).findByTestId("agent-panel");
    expect(capturedAgentPanelProps.isPersonUnread).toBe(true);
  });

  test("with no connection selected there is nothing to ask about", async () => {
    mockAgentConfig(true);
    connMgrOverride = { activeConnection: null, connections: [] };
    await render(<Studio />).findByTestId("agent-panel");

    expect(capturedAgentPanelProps.target).toBeNull();
    expect(capturedAgentPanelProps.place).toBeNull();
  });

  const openPlace = (place: unknown) => {
    const answers: (string | null)[] = [];
    act(() => {
      answers.push((capturedAgentPanelProps.openPlace as (place: unknown) => string | null)(place));
    });
    return answers[0];
  };
  const leftMoved = () =>
    [mockSetActiveCatalog, mockSetActiveConnection, mockStorageSetActiveCatalog].some(
      ({ mock }) => mock.calls.length > 0,
    );
  const WHOLE_SERVER = { catalogSessions: true, containerLevels: [{ id: "catalog" }, { id: "schema" }] };

  /** Reaches a whole server: it names no database of its own. */
  const serverConn = { ...pgConn, id: "server", name: "Server", database: "" };

  test("a conversation's connection becomes the open one, in the conversation's database", async () => {
    mockAgentConfig(true);
    capabilitiesOverride = WHOLE_SERVER;
    connMgrOverride = { activeConnection: managedConn, connections: [managedConn, serverConn] };
    await render(<Studio />).findByTestId("agent-panel");
    expect(openPlace({ connectionId: "own:server", catalog: "eu" })).toBeNull();
    expect(mockSetActiveConnection.mock.calls).toEqual([[serverConn, "eu"]] as never);
    // Whether the server still has it is known only once it is open, so what it remembers stays until then.
    expect(mockStorageSetActiveCatalog).not.toHaveBeenCalled();
    mockSetActiveConnection.mockClear();
    mockMarkActiveUsed.mockClear();
    expect(openPlace({ connectionId: "seed:sales", catalog: "us" })).toBeNull();
    expect(mockSetActiveCatalog.mock.calls).toEqual([["us"]]);
    // A connection that waits for its first use reads its databases now.
    expect(mockMarkActiveUsed).toHaveBeenCalledTimes(1);
    expect(mockSetActiveConnection).not.toHaveBeenCalled();
  });

  test.each([
    ["names its own database now", pgConn],
    ["names it in a connection string", { ...serverConn, id: "c1", connectionString: "postgres://localhost/test" }],
    ["is of an engine without a server level", { ...serverConn, id: "c1", type: "sqlite" }],
  ])("a conversation of one of a server's databases leaves alone a connection that %s", async (_, named) => {
    mockAgentConfig(true);
    connMgrOverride = { activeConnection: managedConn, connections: [managedConn, named] };
    // Nothing would open, so nothing has to be ended for it either.
    txnOverride = { transactionActive: true };
    await render(<Studio />).findByTestId("agent-panel");
    expect(openPlace({ connectionId: "own:c1", catalog: "eu" })).toBeNull();
    expect(leftMoved()).toBe(false);
  });

  test("a transaction and rows that are not applied keep the open database, with the reason", async () => {
    mockAgentConfig(true);
    capabilitiesOverride = WHOLE_SERVER;
    connMgrOverride = { activeConnection: managedConn, connections: [managedConn, pgConn], activeCatalog: "eu" };
    editingOverride = { pendingChanges: [{ rowIndex: 0 }] };
    const { findByTestId, rerender } = render(<Studio />);
    await findByTestId("agent-panel");
    const elsewhere = [{ connectionId: "own:c1" }, { connectionId: "seed:sales", catalog: "us" }];
    const rows =
      "Rows you changed on Sales, database eu are not applied yet. Apply or discard them, then open this conversation.";
    expect(elsewhere.map(openPlace)).toEqual([rows, rows]);
    txnOverride = { transactionActive: true };
    rerender(<Studio />);
    const transaction =
      "A transaction is open on Sales, database eu. Commit or roll it back, then open this conversation.";
    expect(elsewhere.map(openPlace)).toEqual([transaction, transaction]);
    // One that cannot be opened ends neither, so it can be read.
    expect(openPlace({ connectionId: "own:gone" })).toBeNull();
    expect(leftMoved()).toBe(false);
  });

  test("a conversation that no connection here opens moves nothing", async () => {
    mockAgentConfig(true);
    const own = { ...pgConn, id: "acme", type: "acme-db" };
    const edited = { ...seedCopy, database: "somewhere-else" };
    connMgrOverride = {
      activeConnection: managedConn,
      connections: [managedConn, edited, own],
      servedSeeds: { loaded: true, seeds: [servedSeed] },
    };
    await render(<Studio />).findByTestId("agent-panel");
    for (const place of [
      { connectionId: "own:gone" },
      // A copy that reaches another database under the server's id.
      { connectionId: "seed:sample" },
      { connectionId: "own:acme" },
      // The open connection: a conversation that names no database, and one of when it reached a whole server.
      { connectionId: "seed:sales" },
      { connectionId: "seed:sales", catalog: "eu" },
    ])
      expect(openPlace(place)).toBeNull();
    expect(leftMoved()).toBe(false);
  });

  test("of two connections that open the database the open one stays, else the server's own is taken", async () => {
    mockAgentConfig(true);
    capabilitiesOverride = WHOLE_SERVER;
    const managed = { ...servedSeed, id: "managed", managed: true };
    const both = { connections: [pgConn, seedCopy, managed], servedSeeds: { loaded: true, seeds: [servedSeed] } };
    connMgrOverride = { activeConnection: seedCopy, ...both };
    const { findByTestId, unmount } = render(<Studio />);
    await findByTestId("agent-panel");
    openPlace({ connectionId: "seed:sample", catalog: "eu" });
    expect(mockSetActiveConnection).not.toHaveBeenCalled();
    expect(mockSetActiveCatalog).toHaveBeenCalledWith("eu");
    unmount();
    connMgrOverride = { activeConnection: pgConn, ...both };
    await render(<Studio />).findByTestId("agent-panel");
    openPlace({ connectionId: "seed:sample" });
    expect(mockSetActiveConnection.mock.calls).toEqual([[managed, undefined]] as never);
  });

  test("signing in again comes back to this page", async () => {
    mockAgentConfig(true);
    await render(<Studio />).findByTestId("agent-panel");
    act(() => (capturedAgentPanelProps.onSignIn as () => void)());
    expect(mockRouterPush).toHaveBeenCalledWith(expect.stringMatching(/^\/login/));
  });

  const agentHost = () =>
    capturedAgentPanelProps.host as {
      onOpenInTab: (sql: string) => void;
      onShowRows: (result: unknown, question: string) => void;
    };

  test("a query of the agent opens in a tab of its own and is not run", async () => {
    setViewportMobile(true);
    mockAgentConfig(true);
    const openQueryTab = mock((_: string) => {});
    tabMgrOverride = { openQueryTab };
    await render(<Studio />).findByTestId("agent-panel");
    act(() => (capturedMobileNavProps.onOpenAgent as () => void)());
    act(() => agentHost().onOpenInTab("SELECT 2"));

    expect(openQueryTab.mock.calls).toEqual([["SELECT 2"]]);
    expect(mockUpdateCurrentTab).not.toHaveBeenCalled();
    expect(mockExecuteQuery).not.toHaveBeenCalled();
    // The sheet covers the editor the query went to.
    expect(sheetOpen()).toBe(false);
    expect(capturedMobileNavProps.activeTab).toBe("editor");
  });

  /**
   * X5: a keystroke writes the tab and nothing else, so a memoized child that does not
   * show the query must not be handed a new prop because of it. The hooks are stubbed
   * here, so the stub does what the real ones do on a keystroke: new `tabs` and
   * `currentTab`, and a new identity for each hook function whose dependencies include
   * the tabs (`handleTableClick`, `openSourceTab`, `handleLoadMore`). `closeTab` is NOT among
   * them: it is stable (`useStableCallback`), which is what this test pins on the bar.
   */
  test("a keystroke hands the bar, the panel and the mobile header the props they already had", async () => {
    mockAgentConfig(true);
    // `servedSeeds` is state in the real hook; the stub would mint one per call.
    connMgrOverride = {
      activeConnection: managedConn,
      connections: [managedConn],
      servedSeeds: { loaded: true, seeds: [] },
    };
    const typed = (query: string) => {
      const tab = { id: "tab-1", name: "Query 1", query, result: null, isExecuting: false, type: "sql" };
      tabMgrOverride = {
        tabs: [tab],
        currentTab: tab,
        handleTableClick: (...args: unknown[]) => (mockHandleTableClick as (...a: unknown[]) => void)(...args),
        openSourceTab: () => {},
      };
      queryExecOverride = {
        handleLoadMore: () => {},
      };
    };
    const changed = (a: Record<string, unknown>, b: Record<string, unknown>) =>
      Object.keys({ ...a, ...b }).filter((key) => !Object.is(a[key], b[key]));

    typed("SELECT 1");
    const { findByTestId, rerender } = render(<Studio />);
    await findByTestId("agent-panel");
    const sidebar = { ...capturedSidebarProps };
    const agentPanel = { ...capturedAgentPanelProps };
    const toolbar = { ...capturedQueryToolbarProps };
    const tabBar = { ...capturedTabBarProps };
    const bottomPanel = { ...capturedBottomPanelProps };
    const mobileHeader = { ...capturedMobileHeaderProps };

    typed("SELECT 12");
    // The real hook holds metadata in state; this stub mints a new object per call.
    metadataOverride = { metadata: sidebar.metadata };
    rerender(<Studio />);

    // The control: the shell did re-render with the new text.
    expect(capturedQueryEditorProps.value).toBe("SELECT 12");
    expect(changed(sidebar, capturedSidebarProps)).toEqual([]);
    expect(changed(agentPanel, capturedAgentPanelProps)).toEqual([]);
    expect(changed(toolbar, capturedQueryToolbarProps)).toEqual([]);
    // The three children the shell hands the keystroke's own state to: the bar receives a
    // summary array keyed on the fields it draws, the panel receives granular fields and no
    // statement outside the explain view, and the header receives stable handlers (X5). A keystroke
    // that only rewrites the query must hand all three the SAME props.
    expect(changed(tabBar, capturedTabBarProps)).toEqual([]);
    expect(changed(bottomPanel, capturedBottomPanelProps)).toEqual([]);
    expect(changed(mobileHeader, capturedMobileHeaderProps)).toEqual([]);
  });

  /*
   * The explain view pairs the editor's statement with the plan it shows, so the panel is
   * handed the statement while that view is open, and only then: outside it the statement
   * would be a prop that changes on every keystroke and re-renders the memoized panel (X5).
   */
  test("the panel is handed the tab's statement in the explain view and not in any other", async () => {
    const tab = { id: "tab-1", name: "Query 1", query: "SELECT 7", result: null, isExecuting: false, type: "sql" };
    tabMgrOverride = { tabs: [tab], currentTab: tab };
    queryExecOverride = { bottomPanelMode: "explain" };
    const { rerender } = render(<Studio />);
    await waitFor(() => expect(capturedBottomPanelProps.explainQuery).toBe("SELECT 7"));

    queryExecOverride = { bottomPanelMode: "results" };
    rerender(<Studio />);
    expect(capturedBottomPanelProps.mode).toBe("results");
    expect(capturedBottomPanelProps.explainQuery).toBeUndefined();
  });

  const sheetOpen = () => (capturedAgentPanelProps.sheet as { open: boolean } | undefined)?.open;

  test("below md the mobile nav opens the panel as a sheet, and a wider window ends it", async () => {
    mockAgentConfig(true);
    const viewport = setViewportMobile(true);
    await render(<Studio />).findByTestId("agent-panel");

    expect(sheetOpen()).toBe(false);
    act(() => (capturedMobileNavProps.onOpenAgent as () => void)());
    expect(sheetOpen()).toBe(true);
    act(() => (capturedAgentPanelProps.sheet as { onOpenChange: (open: boolean) => void }).onOpenChange(false));
    expect(sheetOpen()).toBe(false);

    act(() => (capturedMobileNavProps.onOpenAgent as () => void)());
    const conversation = capturedAgentPanelProps.conversation;
    act(() => viewport.become(false));
    expect(sheetOpen()).toBeUndefined();
    act(() => viewport.become(true));
    expect(sheetOpen()).toBe(false);
    // What the panel shows is held above both of its places.
    expect(capturedAgentPanelProps.conversation).toBe(conversation);
  });

  // =========================================================================
  // The two entries that ask the agent about the open tab
  // =========================================================================

  /** `window.matchMedia` rather than a mock of `@/hooks/use-mobile`, whose hook and function both ask it. */
  function setViewportMobile(matches: boolean) {
    const state = { matches, listeners: new Set<() => void>() };
    window.matchMedia = ((query: string) => ({
      get matches() {
        return state.matches;
      },
      media: query,
      addEventListener: (_: string, listener: () => void) => state.listeners.add(listener),
      removeEventListener: (_: string, listener: () => void) => state.listeners.delete(listener),
    })) as unknown as typeof window.matchMedia;
    return {
      become: (next: boolean) => {
        state.matches = next;
        for (const listener of state.listeners) listener();
      },
    };
  }

  async function renderWithAgent(query: string) {
    mockAgentConfig(true);
    connMgrOverride = { activeConnection: managedConn, connections: [managedConn] };
    tabMgrOverride = {
      currentTab: { id: "tab-1", name: "Query 1", query, result: null, isExecuting: false, type: "sql" },
    };
    const view = render(<Studio />);
    await view.findByTestId("agent-panel");
    return view;
  }
  const agentDraft = () => (capturedAgentPanelProps.conversation as ConversationStore).draft();

  // What the panel does with it is held in studio-agent-ask.test.tsx, where the panel is real.
  test("the palette asks the panel about nothing and the mobile header about the tab, both for the box", async () => {
    await renderWithAgent("SELECT *\nFROM checkout");
    const ask = mock((_entry: string, _attachment: unknown) => null);
    (capturedAgentPanelProps.ref as { current: unknown }).current = { ask };

    act(() => (capturedCommandPaletteProps.onAskAgent as () => void)());
    expect(capturedAgentPanelProps.asks).toBe(1);
    act(() => (capturedMobileHeaderProps.onAskAgent as () => void)());
    expect(capturedAgentPanelProps.asks).toBe(2);
    expect(ask.mock.calls).toEqual([
      ["ask", null],
      ["ask", expect.objectContaining({ kind: "editor-text", whole: true, text: "SELECT *\nFROM checkout" })],
    ]);
    // Beside the editor there is no sheet, and none that would open once the window is narrow.
    expect(sheetOpen()).toBeUndefined();
  });

  test("an empty editor attaches nothing, and below md the sheet opens all the same", async () => {
    setViewportMobile(true);
    await renderWithAgent("  \n ");
    act(() => (capturedMobileHeaderProps.onAskAgent as () => void)());

    expect(agentDraft().attachments).toEqual([]);
    expect(sheetOpen()).toBe(true);
  });

  test("with the agent runtime off neither shortcut is offered", async () => {
    const fetchMock = mockAgentConfig(false);
    render(<Studio />);
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalled();
    });

    expect(capturedCommandPaletteProps.onAskAgent).toBeUndefined();
    expect(capturedMobileHeaderProps.onAskAgent).toBeUndefined();
  });

  // =========================================================================
  // Agent artifact hydration (#329 T11)
  // =========================================================================

  /** The rows of an answer go to the bottom panel, which draws rows already, and only when the person asks. */
  function mockAgentArtifactFetch(status: number, body: unknown) {
    const fetchMock = mock(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/agent/config")) return new Response(JSON.stringify({ enabled: true }), { status: 200 });
      if (url.includes("/artifacts/")) return new Response(JSON.stringify(body), { status });
      return new Response(JSON.stringify({}), { status: 200 });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    return fetchMock;
  }

  const ARTIFACT_BODY = {
    runId: "arun_1",
    correlationId: "corr_9",
    operationId: "sql.query.read",
    summary: { rowCount: 1, columnNames: ["id"], elapsedMs: 4 },
    result: { rows: [{ id: 7 }], fields: ["id"], rowCount: 1, executionTime: 4 },
  };

  const agentResult = (over: Record<string, unknown> = {}) => ({
    runId: "arun_1",
    correlationId: "corr_9",
    resultId: null,
    kind: "query",
    statement: "SELECT id FROM t",
    rowCount: 1,
    columns: ["id"],
    elapsedMs: 4,
    chart: null,
    ...over,
  });
  const showAgentRows = (over: Record<string, unknown> = {}) =>
    act(async () => agentHost().onShowRows(agentResult(over), "Which ids?"));

  test("nothing is hydrated until the user asks for a result", async () => {
    const fetchMock = mockAgentArtifactFetch(200, ARTIFACT_BODY);
    const { findByTestId } = render(<Studio />);
    await findByTestId("agent-panel");

    expect(capturedBottomPanelProps.agentArtifact ?? null).toBeNull();
    expect(fetchMock.mock.calls.map(([input]) => String(input)).filter((url) => url.includes("/artifacts/"))).toEqual(
      [],
    );
  });

  test("showing a result hydrates the bottom panel and switches to the surface it belongs in", async () => {
    const fetchMock = mockAgentArtifactFetch(200, ARTIFACT_BODY);
    const { findByTestId } = render(<Studio />);
    await findByTestId("agent-panel");

    await showAgentRows();

    const requested = fetchMock.mock.calls.map(([input]) => String(input));
    expect(requested).toContain("/api/agent/runs/arun_1/artifacts/corr_9");
    const hydrated = capturedBottomPanelProps.agentArtifact as {
      result: { rows: unknown[] };
      runId: string;
      provenance: string;
    };
    expect(hydrated.runId).toBe("arun_1");
    expect(hydrated.result.rows).toEqual([{ id: 7 }]);
    expect(hydrated.provenance).toBe('Rows from the agent\'s answer to "Which ids?". Read-only.');
    expect(mockSetBottomPanelMode).toHaveBeenCalledWith("results");
  });

  // The rows can stay on screen, or be shown, after another connection was opened, whose engine never answered them.
  test("a run's rows are exported by the exemption of the run's own engine, not of the open connection's", async () => {
    const exemption = { column: "^id$", reason: "A register's id." };
    mockShouldMask.mockImplementation(() => true);
    mockDetectSensitiveColumns.mockImplementation(() => new Map([["id", {}]]));
    const maskedOf = async (own: typeof exemption | undefined, open: typeof exemption | undefined) => {
      capabilitiesOverride = { maskingExemptColumns: open };
      mockAgentArtifactFetch(200, { ...ARTIFACT_BODY, ...(own !== undefined && { maskingExemptColumns: own }) });
      const { findByTestId, unmount } = render(<Studio />);
      await findByTestId("agent-panel");
      await showAgentRows();
      mockApplyMaskingToRows.mockClear();
      act(() =>
        (capturedBottomPanelProps.onExportResults as (format: string, hydrated: unknown) => void)(
          "json",
          capturedBottomPanelProps.agentArtifact,
        ),
      );
      unmount();
      return [...(mockApplyMaskingToRows.mock.calls[0][2] as Map<string, unknown>).keys()];
    };

    expect(await maskedOf(undefined, exemption)).toEqual(["id"]);
    expect(await maskedOf(exemption, undefined)).toEqual([]);
  });

  test("an answer composed as a chart opens the charts surface, carrying the run's own chart", async () => {
    // The panel hands over the presentation the run RECORDED, and the shell switches
    // to the surface the hydration named. Nothing in this path looks at the rows to
    // decide that a chart would suit them.
    const spec = { type: "bar", x: "id", y: ["total"], caption: "Total by id." };
    mockAgentArtifactFetch(200, ARTIFACT_BODY);
    const { findByTestId } = render(<Studio />);
    await findByTestId("agent-panel");

    await showAgentRows({ chart: spec });

    expect(mockSetBottomPanelMode).toHaveBeenCalledWith("charts");
    const hydrated = capturedBottomPanelProps.agentArtifact as { surface: string; chartSpec: unknown };
    expect(hydrated.surface).toBe("charts");
    expect(hydrated.chartSpec).toEqual(spec);
  });

  test("a released result is reported to the user rather than hydrated as empty", async () => {
    mockAgentArtifactFetch(410, { error: "This result is no longer held.", reason: "released" });
    const { findByTestId } = render(<Studio />);
    await findByTestId("agent-panel");

    await showAgentRows();

    expect(capturedBottomPanelProps.agentArtifact ?? null).toBeNull();
    expect(mockToast).toHaveBeenCalled();
    const reported = mockToast.mock.calls.at(-1) as unknown as [{ description?: string }] | undefined;
    expect(String(reported?.[0]?.description)).toContain("no longer held");
  });

  test("the result shown is the one asked for last, not the one that answered last", async () => {
    let releaseSlow: (() => void) | null = null;
    const fetchMock = mock(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/agent/config")) return new Response(JSON.stringify({ enabled: true }), { status: 200 });
      if (url.includes("corr_slow")) {
        await new Promise<void>((resolve) => {
          releaseSlow = resolve;
        });
        return new Response(JSON.stringify({ ...ARTIFACT_BODY, correlationId: "corr_slow" }), { status: 200 });
      }
      return new Response(JSON.stringify(ARTIFACT_BODY), { status: 200 });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const { findByTestId } = render(<Studio />);
    await findByTestId("agent-panel");
    await showAgentRows({ correlationId: "corr_slow" });
    await showAgentRows();
    await act(async () => (releaseSlow as unknown as () => void)());

    expect((capturedBottomPanelProps.agentArtifact as { correlationId: string }).correlationId).toBe("corr_9");
  });

  test("a result dismissed while it was still being fetched does not arrive afterwards", async () => {
    // The ordinary sequence that produces this: click Show, then run a query. The
    // query's result dismisses, and the answer to the earlier click lands after it.
    let releaseSlow: (() => void) | null = null;
    const fetchMock = mock(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/agent/config")) return new Response(JSON.stringify({ enabled: true }), { status: 200 });
      await new Promise<void>((resolve) => {
        releaseSlow = resolve;
      });
      return new Response(JSON.stringify(ARTIFACT_BODY), { status: 200 });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const { findByTestId } = render(<Studio />);
    await findByTestId("agent-panel");
    await showAgentRows();
    act(() => (capturedBottomPanelProps.onDismissAgentArtifact as () => void)());

    await act(async () => (releaseSlow as unknown as () => void)());

    expect(capturedBottomPanelProps.agentArtifact ?? null).toBeNull();
    // And the panel is not switched under the user by an answer they walked away from.
    expect(mockSetBottomPanelMode).not.toHaveBeenCalledWith("results");
  });

  test("running an explain takes the panel back too", async () => {
    // An explain run stores its plan and deliberately leaves `result` alone
    // (`use-query-execution.ts`), so the tab's result identity does not change and the
    // plan is the only thing that says the user has done something of their own.
    mockAgentArtifactFetch(200, ARTIFACT_BODY);
    const { findByTestId, rerender } = render(<Studio />);
    await findByTestId("agent-panel");

    await showAgentRows();
    expect(capturedBottomPanelProps.agentArtifact).not.toBeNull();

    tabMgrOverride = {
      currentTab: {
        id: "tab-1",
        name: "Query 1",
        query: "SELECT 1",
        result: null,
        explainPlan: { format: "postgres-json", raw: [{ Plan: { "Node Type": "Seq Scan" } }] },
        isExecuting: false,
        type: "sql",
      },
    };
    await act(async () => {
      rerender(<Studio />);
    });

    expect(capturedBottomPanelProps.agentArtifact ?? null).toBeNull();
  });

  test("dismissing a hydrated result takes it away again", async () => {
    mockAgentArtifactFetch(200, ARTIFACT_BODY);
    const { findByTestId } = render(<Studio />);
    await findByTestId("agent-panel");

    await showAgentRows();
    expect(capturedBottomPanelProps.agentArtifact).not.toBeNull();

    act(() => (capturedBottomPanelProps.onDismissAgentArtifact as () => void)());
    expect(capturedBottomPanelProps.agentArtifact ?? null).toBeNull();
  });

  /*
    A hydrated artifact is a view of somebody else's result, and it must not survive
    the user doing their own work: without this, running a query would store rows the
    panel never showed, because the agent's rows would still be what it renders.
  */
  test("the user's own result takes the panel back", async () => {
    mockAgentArtifactFetch(200, ARTIFACT_BODY);
    const { findByTestId, rerender } = render(<Studio />);
    await findByTestId("agent-panel");

    await showAgentRows();
    expect(capturedBottomPanelProps.agentArtifact).not.toBeNull();

    // What the execution hook does when a query finishes: the tab carries a new result.
    tabMgrOverride = {
      currentTab: {
        id: "tab-1",
        name: "Query 1",
        query: "SELECT 1",
        result: { rows: [{ id: 1 }], fields: ["id"], rowCount: 1, executionTime: 3 },
        isExecuting: false,
        type: "sql",
      },
    };
    await act(async () => {
      rerender(<Studio />);
    });

    expect(capturedBottomPanelProps.agentArtifact ?? null).toBeNull();
  });

  test.each([
    ["another connection", { activeConnection: { ...managedConn, id: "seed:other" } }],
    ["another database of the open connection", { activeConnection: managedConn, activeCatalog: "us" }],
  ])("%s takes it away, though its first tab has the same id", async (_, next) => {
    mockAgentArtifactFetch(200, ARTIFACT_BODY);
    connMgrOverride = { activeConnection: managedConn, activeCatalog: "eu", connections: [managedConn] };
    const { findByTestId, rerender } = render(<Studio />);
    await findByTestId("agent-panel");
    await showAgentRows();
    expect(capturedBottomPanelProps.agentArtifact).not.toBeNull();

    connMgrOverride = { ...connMgrOverride, ...next };
    await act(async () => rerender(<Studio />));
    expect(capturedBottomPanelProps.agentArtifact ?? null).toBeNull();
  });

  test("switching tabs takes it away too", async () => {
    mockAgentArtifactFetch(200, ARTIFACT_BODY);
    const { findByTestId, rerender } = render(<Studio />);
    await findByTestId("agent-panel");

    await showAgentRows();
    expect(capturedBottomPanelProps.agentArtifact).not.toBeNull();

    tabMgrOverride = { activeTabId: "tab-2" };
    await act(async () => {
      rerender(<Studio />);
    });

    expect(capturedBottomPanelProps.agentArtifact ?? null).toBeNull();
  });

  // ===========================================================================
  // What the panel group holds below the breakpoint
  // ===========================================================================

  /**
   * `react-resizable-panels` 4 applies a `Panel`'s `className` to a NESTED div —
   * "Class is applied to nested HTMLDivElement to avoid styles that interfere with
   * Flex layout", its own types say — so `hidden md:block` on a panel never hid the
   * panel. It hid the panel's CONTENTS and left the panel itself holding its desktop
   * share of the row: at 390px the sidebar kept 22% and the agent 24%, which is
   * why the studio body was 211px wide and its header overlapped itself.
   *
   * No class can fix that, on either element. A panel the viewport cannot show must
   * not be in the group at all.
   */
  test("the phone renders no sidebar panel to take a share of the row", () => {
    setViewportMobile(true);
    const { queryByTestId } = render(<Studio />);
    expect(queryByTestId("sidebar")).toBeNull();
  });

  test("and the sidebar is back above the breakpoint", () => {
    setViewportMobile(false);
    const { queryByTestId } = render(<Studio />);
    expect(queryByTestId("sidebar")).not.toBeNull();
  });

  test("the agent's panel leaves the panel group on a phone but keeps rendering", async () => {
    setViewportMobile(true);
    mockAgentConfig(true);
    const { findByTestId, container } = render(<Studio />);

    const panel = await findByTestId("agent-panel");
    expect(panel.closest('[data-testid="resizable-panel"]')).toBeNull();
    expect(container.querySelector('[data-testid="agent-panel"]')).not.toBeNull();
  });

  test("a panel hidden beside the editor comes back when something in Studio asks the agent", async () => {
    setViewportMobile(false);
    mockAgentConfig(true);
    connMgrOverride = { activeConnection: managedConn, connections: [managedConn] };
    const { findByTestId } = render(<Studio />);
    await findByTestId("agent-panel");
    const side = () => capturedAgentPanelProps.side as { isHidden: boolean; onHiddenChange: (to: boolean) => void };
    expect(capturedAgentPanelProps.sheet).toBeUndefined();
    act(() => side().onHiddenChange(true));
    expect(side().isHidden).toBe(true);
    act(() => (capturedCommandPaletteProps.onAskAgent as () => void)());
    expect(side().isHidden).toBe(false);
  });

  test("and above the breakpoint it is a panel of the group again", async () => {
    setViewportMobile(false);
    mockAgentConfig(true);
    const { findByTestId } = render(<Studio />);

    const panel = await findByTestId("agent-panel");
    expect(panel.closest('[data-testid="resizable-panel"]')).not.toBeNull();
  });
});
