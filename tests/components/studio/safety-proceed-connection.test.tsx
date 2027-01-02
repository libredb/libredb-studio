import "../../setup-dom";
import "../../helpers/mock-sonner";
import "../../helpers/mock-navigation";

import { describe, test, expect, afterEach, beforeEach, mock } from "bun:test";
import { cleanup, act, fireEvent, waitFor } from "@testing-library/react";
import { renderWithEngineCatalog as render } from "../../helpers/engine-catalog";
import { STAND_IN_TYPE, standInCatalog } from "../../helpers/stand-in-vocabulary";
import { CONFIRMATION_REFUSED_TITLE, confirmationRefusal, raisedOn } from "@/lib/confirmation-connection";
import type { DatabaseConnection } from "@/lib/types";
import React from "react";

/**
 * The standalone editor's safety dialog runs a statement only on the connection it was confirmed for (#2362, U211).
 *
 * The connection manager can move the active connection while the dialog is open without the person: another tab
 * deletes the connection, or a storage sync drops it, and the editor opens the next one. Proceed then must send
 * nothing, close the dialog and say why, instead of running the confirmed statement on the connection opened since.
 *
 * tests/components/Studio.test.tsx and tests/components/studio-agent-ask.test.tsx mock `useQueryExecution`, and
 * `mock.module` is process-wide, so neither can host this path. This file, derived from studio-agent-ask's harness,
 * mounts `Studio` with the REAL `useQueryExecution` and mocks:
 *
 *   - `use-connection-manager`, whose active connection a test replaces before a rerender, the way a storage sync
 *     replaces it;
 *   - `QuerySafetyDialog`, drawn as a Proceed button while open, with an `isDangerousQuery` that asks about a DROP,
 *     because the dialog's own reading of the statement is not this path;
 *   - `QueryToolbar`, whose `onExecuteQuery` is the Run button, and `QueryEditor`, whose imperative handle hands the
 *     run its statement;
 *   - `use-toast`, recording what is said;
 *   - and the shell's other children and data hooks, which this path does not involve.
 *
 * The two connections are of the planted stand-in engine, so the file names no engine Studio ships.
 */

// ---- Prop capture ----
let capturedToolbarProps: Record<string, unknown> = {};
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

// ---- The connections, and the manager that moves between them ----

const ORDERS: DatabaseConnection = {
  id: "orders-conn",
  name: "Orders",
  type: STAND_IN_TYPE,
  host: "h",
  port: 5432,
  database: "orders_db",
  createdAt: new Date(0),
  environment: "development",
};
const BILLING: DatabaseConnection = { ...ORDERS, id: "billing-conn", name: "Billing", database: "billing_db" };

/** The connection the manager reports active; a test replaces it before a rerender. */
let activeNow: DatabaseConnection | null = ORDERS;

mock.module("@/hooks/use-connection-manager", () => ({
  useConnectionManager: () => ({
    connections: [ORDERS, BILLING],
    servedSeeds: { loaded: true, seeds: [] },
    ownConnections: { state: "pending" },
    activeConnection: activeNow,
    schema: [],
    schemaContext: "[]",
    // A connection that names its own database lists none (#1530).
    catalogs: [],
    activeCatalog: undefined,
    setActiveCatalog: () => {},
    isLoadingSchema: false,
    setConnections: () => {},
    setActiveConnection: () => true,
    setSchema: () => {},
    fetchSchema: () => {},
    markActiveUsed: () => {},
    activeAwaitsUse: false,
  }),
}));

// ---- Data hooks this path does not involve ----

mock.module("@/hooks/use-auth", () => ({
  useAuth: mock(() => ({
    user: { username: "admin", role: "admin" },
    isAdmin: true,
    handleLogout: mock(() => {}),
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
  transactionGone: () => false,
  useTransactionControl: mock(() => ({
    transactionActive: false,
    playgroundMode: false,
    handleTransaction: mock(() => {}),
    setPlaygroundMode: mock(() => {}),
    resetTransactionState: mock(() => {}),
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

/** Every notification the editor raised, in order. */
const toasts: unknown[] = [];
mock.module("@/hooks/use-toast", () => ({
  useToast: () => ({
    toast: (shown: unknown) => {
      toasts.push(shown);
      return 1;
    },
  }),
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
    // Written by the real `useQueryExecution` after a run.
    addToHistory: mock(() => {}),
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
    roleSettings: {
      admin: { canToggle: true, canReveal: true },
      user: { canToggle: false, canReveal: false },
    },
  })),
  loadUserMaskingPreference: mock(() => null),
  saveUserMaskingPreference: mock(() => {}),
  setCachedMaskingPolicy: mock(() => {}),
  shouldMask: mock(() => false),
  maskingInForce: mock(() => false),
  canToggleMasking: mock(() => true),
  detectSensitiveColumnsFromConfig: mock(() => new Set()),
  applyMaskingToRows: mock((rows: unknown) => rows),
}));

// ---- Children: the safety dialog, the Run button and the editor are the path; the rest is not ----

mock.module("@/components/QuerySafetyDialog", () => ({
  isDangerousQuery: (query: string) => /\bdrop\b/i.test(query),
  QuerySafetyDialog: (props: { isOpen: boolean; onProceed: () => void }) => {
    // oxlint-disable-next-line typescript/no-require-imports
    const React = require("react");
    return props.isOpen
      ? React.createElement("button", { "data-testid": "proceed", onClick: () => props.onProceed() }, "Proceed")
      : null;
  },
}));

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
mock.module("@/components/DataProfiler", () => ({ DataProfiler: () => null }));
mock.module("@/components/CodeGenerator", () => ({ CodeGenerator: () => null }));
mock.module("@/components/TestDataGenerator", () => ({ TestDataGenerator: () => null }));
mock.module("@/components/CreateTableModal", () => ({ CreateTableModal: () => null }));
mock.module("@/components/SaveQueryModal", () => ({ SaveQueryModal: () => null }));
mock.module("@/components/agent/AgentPanel", () => ({ AgentPanel: () => null, AgentNotSetUp: () => null }));

mock.module("@/components/studio/index", () => {
  // oxlint-disable-next-line typescript/no-require-imports
  const React = require("react");
  return {
    StudioMobileHeader: () => React.createElement("div", { "data-testid": "mobile-header" }),
    StudioDesktopHeader: () => React.createElement("div", { "data-testid": "desktop-header" }),
    StudioTabBar: () => React.createElement("div", { "data-testid": "tab-bar" }),
    QueryToolbar: (props: Record<string, unknown>) => {
      capturedToolbarProps = props;
      return React.createElement("div", { "data-testid": "query-toolbar" });
    },
    BottomPanel: () => React.createElement("div", { "data-testid": "bottom-panel" }),
    BottomPanelMode: {},
  };
});

/** The statement the run reads from the editor, the one the safety dialog asks about. */
const STATEMENT = "DROP TABLE users";

mock.module("@/components/QueryEditor", () => {
  // oxlint-disable-next-line typescript/no-require-imports
  const React = require("react");
  const QueryEditor = React.forwardRef((_props: Record<string, unknown>, ref: unknown) => {
    React.useImperativeHandle(ref, () => ({
      getEffectiveQuery: () => STATEMENT,
      getEffectiveTarget: () => ({ query: STATEMENT, range: null }),
    }));
    return React.createElement("div", { "data-testid": "query-editor" });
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

/** The body of every request the editor sent to run a statement. */
let runBodies: { sql?: string; connection?: { id?: string } }[] = [];

describe("Studio: the safety dialog's Proceed and the connection the statement was confirmed for", () => {
  beforeEach(() => {
    capturedToolbarProps = {};
    toasts.length = 0;
    runBodies = [];
    activeNow = ORDERS;
    originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/db/query")) {
        runBodies.push(JSON.parse(String(init?.body)));
        return new Response(JSON.stringify({ rows: [], fields: [], rowCount: 0, executionTime: 1 }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    }) as unknown as typeof fetch;
  });

  afterEach(() => {
    cleanup();
    globalThis.fetch = originalFetch;
  });

  /** Mounts the editor on Orders and presses Run, which the safety dialog takes over. */
  async function raiseTheDialogOnOrders() {
    const view = render(<Studio />, { catalog: standInCatalog().client });
    await act(async () => {
      await (capturedToolbarProps.onExecuteQuery as () => Promise<unknown>)();
    });
    await view.findByTestId("proceed");
    expect(runBodies).toEqual([]);
    return view;
  }

  test("Proceed sends nothing, closes the dialog and says why once the editor has moved to another connection", async () => {
    const view = await raiseTheDialogOnOrders();

    activeNow = BILLING;
    await act(async () => {
      view.rerender(<Studio />);
    });
    await act(async () => {
      fireEvent.click(view.getByTestId("proceed"));
    });

    await waitFor(() => expect(view.queryByTestId("proceed")).toBeNull());
    expect(runBodies).toEqual([]);
    const sentence = confirmationRefusal(raisedOn(ORDERS), BILLING);
    expect(sentence).toContain("Orders");
    expect(sentence).toContain("Billing");
    expect(toasts).toContainEqual({ title: CONFIRMATION_REFUSED_TITLE, description: sentence, variant: "destructive" });
  });

  test("Proceed runs the statement on the connection it was confirmed for", async () => {
    const view = await raiseTheDialogOnOrders();

    await act(async () => {
      fireEvent.click(view.getByTestId("proceed"));
    });

    await waitFor(() => expect(runBodies).toHaveLength(1));
    expect(runBodies[0]?.connection?.id).toBe(ORDERS.id);
    expect(runBodies[0]?.sql).toBe(STATEMENT);
    expect(view.queryByTestId("proceed")).toBeNull();
  });
});
