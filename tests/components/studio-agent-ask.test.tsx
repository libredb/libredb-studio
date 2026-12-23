import "../setup-dom";
import "../helpers/mock-sonner";
import "../helpers/mock-navigation";

import { describe, test, expect, afterEach, beforeEach, mock } from "bun:test";
import { cleanup, act, fireEvent, waitFor } from "@testing-library/react";
import { renderWithEngineCatalog as render } from "../helpers/engine-catalog";
import React from "react";

/**
 * Selecting the palette's agent item puts THE TEXT THE EDITOR HOLDS beside the question, and sends nothing.
 *
 * tests/components/Studio.test.tsx mocks the palette, the tabs and the panel, for the whole of its process, so the path
 * through all of them is held here. Real: the palette and its item, `use-tab-manager`, the conversation and its panel,
 * and Studio's wiring. Mocked: `QueryEditor`, whose `onContentChange` is where a keystroke arrives, and the shell's
 * other children and data hooks.
 */

// ---- Prop capture ----
let capturedQueryEditorProps: Record<string, unknown> = {};
let originalFetch: typeof globalThis.fetch;

// ---- The cmdk primitive, mocked as tests/components/CommandPalette.test.tsx mocks it:
//      a library that needs a real layout engine, not a decision of ours. ----
mock.module("cmdk", () => {
  // oxlint-disable-next-line typescript/no-require-imports
  const React = require("react");
  const Command = React.forwardRef(({ children, ...props }: Record<string, unknown>, ref: React.Ref<HTMLElement>) =>
    React.createElement("div", { ...props, ref, "data-testid": "command" }, children),
  );
  Command.displayName = "Command";

  const CommandInput = React.forwardRef((props: Record<string, unknown>, ref: React.Ref<HTMLElement>) =>
    React.createElement("input", { ...props, ref, "data-testid": "command-input" }),
  );
  CommandInput.displayName = "CommandInput";
  Command.Input = CommandInput;

  const CommandList = ({ children, ...props }: Record<string, unknown>) =>
    React.createElement("div", { ...props, "data-testid": "command-list" }, children);
  CommandList.displayName = "CommandList";
  Command.List = CommandList;

  const CommandEmpty = ({ children }: Record<string, unknown>) =>
    React.createElement("div", { "data-testid": "command-empty" }, children);
  CommandEmpty.displayName = "CommandEmpty";
  Command.Empty = CommandEmpty;

  const CommandGroup = ({ children, heading, ...props }: Record<string, unknown>) =>
    React.createElement(
      "div",
      { ...props, "data-testid": `command-group-${heading}` },
      React.createElement("div", null, heading),
      children,
    );
  CommandGroup.displayName = "CommandGroup";
  Command.Group = CommandGroup;

  const CommandItem = ({ children, onSelect, ...props }: Record<string, unknown>) =>
    React.createElement(
      "div",
      { ...props, onClick: onSelect, role: "option", "data-testid": "command-item" },
      children,
    );
  CommandItem.displayName = "CommandItem";
  Command.Item = CommandItem;

  const CommandSeparator = () => null;
  CommandSeparator.displayName = "CommandSeparator";
  Command.Separator = CommandSeparator;

  return { Command };
});

// ---- Data hooks this path does not involve ----

mock.module("@/hooks/use-auth", () => ({
  useAuth: mock(() => ({
    user: { username: "admin", role: "admin" },
    isAdmin: true,
    handleLogout: mock(() => {}),
  })),
}));

const SHOP = { id: "seed:shop", type: "postgres", name: "shop", managed: true, seedId: "shop" };
mock.module("@/hooks/use-connection-manager", () => ({
  useConnectionManager: mock(() => ({
    connections: [SHOP],
    servedSeeds: { loaded: true, seeds: [] },
    ownConnections: { state: "pending" },
    activeConnection: SHOP,
    schema: [],
    schemaContext: "[]",
    // A connection that names its own database lists none (#1530).
    catalogs: [],
    activeCatalog: undefined,
    setActiveCatalog: () => {},
    isLoadingSchema: false,
    setConnections: mock(() => {}),
    setActiveConnection: mock(() => {}),
    setSchema: mock(() => {}),
    fetchSchema: mock(() => {}),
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
      },
      labels: {
        entityName: "Table",
        entitiesName: "Tables",
        selectAction: "SELECT * FROM",
        searchPlaceholder: "Search...",
        editorLanguage: "sql",
      },
    },
  })),
}));

mock.module("@/hooks/use-transaction-control", () => ({
  useTransactionControl: mock(() => ({
    transactionActive: false,
    playgroundMode: false,
    handleTransaction: mock(() => {}),
    setPlaygroundMode: mock(() => {}),
    resetTransactionState: mock(() => {}),
  })),
}));

mock.module("@/hooks/use-query-execution", () => ({
  useQueryExecution: mock(() => ({
    bottomPanelMode: "results",
    setBottomPanelMode: mock(() => {}),
    historyKey: 0,
    executeQuery: mock(() => {}),
    cancelQuery: mock(() => {}),
    forceExecuteQuery: mock(() => {}),
    proceedSafetyCheck: mock(() => {}),
    safetyCheckQuery: null,
    setSafetyCheckQuery: mock(() => {}),
    handleLoadMore: mock(() => {}),
  })),
}));

mock.module("@/hooks/use-inline-editing", () => ({
  useInlineEditing: mock(() => ({
    editingEnabled: false,
    pendingChanges: [],
    setEditingEnabled: mock(() => {}),
    handleCellChange: mock(() => {}),
    handleApplyChanges: mock(() => {}),
    handleDiscardChanges: mock(() => {}),
  })),
}));

mock.module("@/hooks/use-toast", () => ({
  useToast: mock(() => ({ toast: mock(() => {}) })),
}));

mock.module("@/hooks/use-storage-sync", () => ({
  useStorageSync: mock(() => ({
    isServerMode: false,
    isSyncing: false,
    isReady: true,
    lastSyncedAt: null,
    syncError: null,
    hold: null,
    refusedKeys: [],
    checkHold: async () => {},
    flush: async () => ({ ok: true }),
  })),
}));

mock.module("@/lib/storage", () => ({
  storage: {
    saveConnection: mock(() => {}),
    getConnections: mock(() => [] as unknown[]),
    deleteConnection: mock(() => {}),
    saveQuery: mock(() => {}),
    getActiveConnectionId: mock(() => null),
    // Read by the REAL command palette when it opens.
    getSavedQueries: mock(() => [] as unknown[]),
    getHistory: mock(() => [] as unknown[]),
    getFavoriteConnectionIds: mock(() => [] as string[]),
    toggleFavoriteConnection: mock(() => [] as string[]),
    getConnectionOrder: mock(() => [] as string[]),
    setConnectionOrder: mock(() => {}),
    getConnectionGroups: mock(() => [] as unknown[]),
    setConnectionGroups: mock(() => {}),
  },
}));

mock.module("@/lib/data-masking", () => ({
  loadMaskingConfig: mock(() => ({
    enabled: false,
    patterns: [],
    roles: {
      admin: { canToggleMasking: true, canRevealValues: true },
      user: { canToggleMasking: false, canRevealValues: false },
    },
  })),
  saveMaskingConfig: mock(() => {}),
  shouldMask: mock(() => false),
  canToggleMasking: mock(() => true),
  detectSensitiveColumnsFromConfig: mock(() => new Set()),
  applyMaskingToRows: mock((rows: unknown) => rows),
}));

// ---- Children this path does not involve ----

mock.module("@/components/sidebar", () => {
  // oxlint-disable-next-line typescript/no-require-imports
  const React = require("react");
  return {
    Sidebar: () => React.createElement("div", { "data-testid": "sidebar" }),
    ConnectionsList: () => React.createElement("div", { "data-testid": "connections-list" }),
  };
});

mock.module("@/components/MobileNav", () => ({
  MobileNav: () => null,
}));

mock.module("@/components/schema-explorer", () => {
  // oxlint-disable-next-line typescript/no-require-imports
  const React = require("react");
  return { SchemaExplorer: () => React.createElement("div", { "data-testid": "schema-explorer" }) };
});

mock.module("@/components/ConnectionModal", () => ({ ConnectionModal: () => null }));
mock.module("@/components/SchemaDiagram", () => ({ SchemaDiagram: () => null }));
mock.module("@/components/DataImportModal", () => ({ DataImportModal: () => null }));
mock.module("@/components/QuerySafetyDialog", () => ({ QuerySafetyDialog: () => null }));
mock.module("@/components/DataProfiler", () => ({ DataProfiler: () => null }));
mock.module("@/components/CodeGenerator", () => ({ CodeGenerator: () => null }));
mock.module("@/components/TestDataGenerator", () => ({ TestDataGenerator: () => null }));
mock.module("@/components/CreateTableModal", () => ({ CreateTableModal: () => null }));
mock.module("@/components/SaveQueryModal", () => ({ SaveQueryModal: () => null }));

mock.module("@/components/studio/index", () => {
  // oxlint-disable-next-line typescript/no-require-imports
  const React = require("react");
  return {
    StudioMobileHeader: () => React.createElement("div", { "data-testid": "mobile-header" }),
    StudioDesktopHeader: () => React.createElement("div", { "data-testid": "desktop-header" }),
    StudioTabBar: () => React.createElement("div", { "data-testid": "tab-bar" }),
    QueryToolbar: () => React.createElement("div", { "data-testid": "query-toolbar" }),
    BottomPanel: () => React.createElement("div", { "data-testid": "bottom-panel" }),
    BottomPanelMode: {},
  };
});

/**
 * Monaco is not driven by any test, so the editor is a stub — but its
 * `onContentChange` prop is captured, because that is the seam a keystroke arrives on
 * and the one this path reads the statement through.
 */
mock.module("@/components/QueryEditor", () => {
  // oxlint-disable-next-line typescript/no-require-imports
  const React = require("react");
  const QueryEditor = React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
    capturedQueryEditorProps = props;
    return React.createElement("div", { "data-testid": "query-editor", ref });
  });
  QueryEditor.displayName = "QueryEditor";
  return { QueryEditor, QueryEditorRef: {} };
});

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

// Loaded after the registrations above, for the reason Studio.test.tsx records: a
// static import is hoisted and would resolve the real module tree first.
const { default: Studio } = await import("@/components/Studio");

const AGENT_ITEM = "Ask the agent about this query";

describe("Studio: the palette's agent item asks about the editor's text (#331 T3, #3891)", () => {
  beforeEach(() => {
    capturedQueryEditorProps = {};
    originalFetch = globalThis.fetch;
    globalThis.fetch = mock(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/agent/config")) {
        return new Response(JSON.stringify({ enabled: true }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    }) as unknown as typeof fetch;
  });

  afterEach(() => {
    cleanup();
    globalThis.fetch = originalFetch;
  });

  test("selecting it attaches the tab's text to the question in the box, and sends nothing", async () => {
    const view = render(<Studio />);
    const box = (await view.findByTestId("agent-box")) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "Why is it slow?" } });

    // What the person typed, arriving the way Monaco delivers it.
    act(() => {
      (capturedQueryEditorProps.onContentChange as (value: string) => void)("SELECT * FROM checkout WHERE id = 1");
    });
    fireEvent.keyDown(document, { key: "k", code: "KeyK", metaKey: true });
    const item = await view.findByText(AGENT_ITEM);
    fireEvent.click(item.closest('[role="option"]')!);

    // The palette defers the action past its own close animation, so it lands a turn later than the click.
    const attached = await view.findByRole("list", { name: "Attached to your question" });
    expect(attached.textContent).toContain("Query 1");
    expect(box.value).toBe("Why is it slow?");
    await waitFor(() => expect(document.activeElement).toBe(box));
    const asked = (globalThis.fetch as unknown as ReturnType<typeof mock>).mock.calls;
    expect(asked.filter(([url]) => String(url).includes("/api/agent/runs"))).toEqual([]);
  });
});
