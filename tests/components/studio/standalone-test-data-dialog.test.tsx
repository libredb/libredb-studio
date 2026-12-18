import "../../setup-dom";
import "../../helpers/mock-sonner";
import "../../helpers/mock-navigation";

import { describe, test, expect, afterEach, beforeEach, mock } from "bun:test";
import { cleanup, act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { randomUUID } from "node:crypto";
import { renderWithEngineCatalog as render } from "../../helpers/engine-catalog";
import { plantedSqlEngine, withPlantedSqlWriting } from "../../helpers/planted-sql-engine";
import type { DatabaseConnection } from "@/lib/types";
import type { DetailedObject } from "@/lib/db/detailed-object";
import React from "react";

/**
 * The standalone editor's Test Data dialog: Execute waits for the run and the dialog stays open when the run is
 * refused with a sentence or fails (#3316).
 *
 * tests/components/Studio.test.tsx mocks `TestDataGenerator`, and `mock.module` is process-wide, so it cannot host
 * this path. This file, derived from safety-proceed-connection.test.tsx, mounts `Studio` with the REAL
 * `TestDataGenerator` and the REAL `useQueryExecution`, and mocks:
 *
 *   - `use-connection-manager`, whose schema holds the table the dialog is opened on;
 *   - `use-provider-metadata`, whose capabilities are the planted engine's;
 *   - the shell's other children and data hooks, which this path does not involve;
 *   - `fetch`, whose `/api/db/query` answer a test sets to a refusal or a result.
 *
 * The engine is the planted SQL one (tests/helpers/planted-sql-engine.ts with its SQL writing rows), so the file names
 * no engine Studio ships, and the refusal sentence is generated at run time.
 */

// ---- Prop capture ----
let capturedSidebarProps: Record<string, unknown> = {};
let originalFetch: typeof globalThis.fetch;

/** The connection the mocked connection manager has open; a test moves it while the dialog is open. */
let activeConn: DatabaseConnection;

/** Every body the editor sent to run a statement. */
let runBodies: { sql?: string; connection?: { id?: string } }[] = [];
/** The refusal sentence `/api/db/query` answers with this test, or null for a result. */
let refusedMessage: string | null = null;

// ---- The planted engine and its schema ----

const PLANTED = plantedSqlEngine({ edit: withPlantedSqlWriting });

const CAPABILITIES = {
  ...PLANTED.capabilities,
  supportsExplain: true,
  supportsTransactions: true,
  maintenanceOperations: ["vacuum"],
  schemaRefreshPattern: "^(CREATE|DROP)\\b",
  supportsInlineRowEdit: true,
  supportsTestDataGeneration: true,
  objectKinds: [{ id: "table", role: "relation", label: "Table", labelPlural: "Tables", acceptsRowWrites: true }],
};

const CONN: DatabaseConnection = {
  id: "orders-conn",
  name: "Orders",
  type: PLANTED.engine.id,
  host: "h",
  port: 5432,
  database: "orders_db",
  createdAt: new Date(0),
  environment: "development",
};

/** The connection a managed refresh falls back to, of the same engine, so the dialog still has its table. */
const OTHER: DatabaseConnection = { ...CONN, id: "billing-conn", name: "Billing", database: "billing_db" };

const USERS = {
  name: "users",
  kind: "table",
  path: ["app", "users"],
  columns: [
    { name: "id", type: "integer", nullable: false, isPrimary: true },
    { name: "name", type: "text", nullable: true, isPrimary: false },
  ],
  indexes: [],
} as unknown as DetailedObject;

// ---- The cmdk primitive, mocked as tests/components/CommandPalette.test.tsx mocks it ----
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

// ---- The connection manager and the data hooks this path does not involve ----

mock.module("@/hooks/use-connection-manager", () => ({
  useConnectionManager: () => ({
    connections: [CONN, OTHER],
    servedSeeds: { loaded: true, seeds: [] },
    activeConnection: activeConn,
    schema: [USERS],
    schemaContext: JSON.stringify([USERS]),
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
      capabilities: CAPABILITIES,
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

mock.module("@/hooks/use-toast", () => ({
  useToast: () => ({
    toast: () => 1,
  }),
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
  })),
}));

mock.module("@/lib/storage", () => ({
  storage: {
    saveConnection: mock(() => {}),
    getConnections: mock(() => [] as unknown[]),
    deleteConnection: mock(() => {}),
    saveQuery: mock(() => {}),
    getActiveConnectionId: mock(() => null),
    getSavedQueries: mock(() => [] as unknown[]),
    getHistory: mock(() => [] as unknown[]),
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

// ---- Children: the sidebar captures the object actions; the Test Data dialog and the shell are real ----

mock.module("@/components/sidebar", () => {
  // oxlint-disable-next-line typescript/no-require-imports
  const React = require("react");
  return {
    Sidebar: (props: Record<string, unknown>) => {
      capturedSidebarProps = props;
      return React.createElement("div", { "data-testid": "sidebar" });
    },
    ConnectionsList: () => React.createElement("div", { "data-testid": "connections-list" }),
  };
});

mock.module("@/components/MobileNav", () => ({ MobileNav: () => null }));
mock.module("@/components/schema-explorer", () => ({
  SchemaExplorer: () => null,
}));
mock.module("@/components/QuerySafetyDialog", () => ({
  isDangerousQuery: () => false,
  QuerySafetyDialog: () => null,
}));
mock.module("@/components/ConnectionModal", () => ({ ConnectionModal: () => null }));
mock.module("@/components/SchemaDiagram", () => ({ SchemaDiagram: () => null }));
mock.module("@/components/DataImportModal", () => ({ DataImportModal: () => null }));
mock.module("@/components/DataProfiler", () => ({ DataProfiler: () => null }));
mock.module("@/components/CodeGenerator", () => ({ CodeGenerator: () => null }));
mock.module("@/components/CreateTableModal", () => ({ CreateTableModal: () => null }));
mock.module("@/components/SaveQueryModal", () => ({ SaveQueryModal: () => null }));
mock.module("@/components/agent/AgentRail", () => ({ AgentRail: () => null }));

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

mock.module("@/components/QueryEditor", () => {
  // oxlint-disable-next-line typescript/no-require-imports
  const React = require("react");
  const QueryEditor = React.forwardRef((_props: Record<string, unknown>, _ref: unknown) =>
    React.createElement("div", { "data-testid": "query-editor" }),
  );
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

// Loaded after the registrations above: a static import is hoisted and would resolve the real module tree first.
const { default: Studio } = await import("@/components/Studio");
const { DIALOG_ELSEWHERE_SENTENCE } = await import("@/lib/editor/dialog-elsewhere");

/** Opens Generate Test Data for the table at `path` through the sidebar's own object actions. */
function openTestData(path: readonly string[] = ["app", "users"], name = "users") {
  const actions = capturedSidebarProps.objectActions as {
    onGenerateTestData?: (object: { path: readonly string[]; name: string; kind: string }) => void;
  };
  act(() => actions.onGenerateTestData?.({ path, name, kind: "table" }));
}

describe("Studio: the Test Data dialog waits for the run and stays open on a refusal (#3316)", () => {
  beforeEach(() => {
    activeConn = CONN;
    capturedSidebarProps = {};
    runBodies = [];
    refusedMessage = null;
    originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/db/query")) {
        runBodies.push(JSON.parse(String(init?.body)) as { sql?: string; connection?: { id?: string } });
        if (refusedMessage !== null) {
          return new Response(JSON.stringify({ error: refusedMessage }), { status: 400 });
        }
        return new Response(JSON.stringify({ rows: [], fields: [], rowCount: 0, executionTime: 1 }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    }) as unknown as typeof fetch;
  });

  afterEach(() => {
    cleanup();
    globalThis.fetch = originalFetch;
  });

  test("a refused statement keeps the Test Data dialog open with the engine's message", async () => {
    refusedMessage = `The engine refused the rows (${randomUUID()}).`;
    render(<Studio />, { catalog: PLANTED.catalog });
    openTestData();

    await act(async () => {
      fireEvent.click(screen.getByText("Execute"));
    });

    const dialog = await screen.findByRole("dialog");
    expect((await within(dialog).findByRole("alert")).textContent).toContain(refusedMessage);
    expect(runBodies).toHaveLength(1);
    expect(runBodies[0]?.sql).toContain("INSERT INTO");
    expect(runBodies[0]?.connection?.id).toBe(CONN.id);
  });

  test("a landed statement closes the dialog and ran once in its object's database", async () => {
    render(<Studio />, { catalog: PLANTED.catalog });
    openTestData();

    await act(async () => {
      fireEvent.click(screen.getByText("Execute"));
    });

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(runBodies).toHaveLength(1);
    expect(runBodies[0]?.sql).toContain("INSERT INTO");
    expect(runBodies[0]?.connection?.id).toBe(CONN.id);
  });

  test("while the editor's answer is awaited, Execute is disabled and says Running...", async () => {
    let settle!: (response: Response) => void;
    const answer = new Promise<Response>((resolve) => {
      settle = resolve;
    });
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/db/query")) {
        runBodies.push(JSON.parse(String(init?.body)) as { sql?: string; connection?: { id?: string } });
        return answer;
      }
      return new Response(JSON.stringify({}), { status: 200 });
    }) as unknown as typeof fetch;

    render(<Studio />, { catalog: PLANTED.catalog });
    openTestData();

    await act(async () => {
      fireEvent.click(screen.getByText("Execute"));
    });

    const button = (await screen.findByText("Running...")).closest("button") as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(runBodies).toHaveLength(1);

    await act(async () => {
      settle(new Response(JSON.stringify({ rows: [], fields: [], rowCount: 0, executionTime: 1 }), { status: 200 }));
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  test("a run after the open connection changed runs nothing and keeps the dialog open with the reason (#3616)", async () => {
    const view = render(<Studio />, { catalog: PLANTED.catalog });
    openTestData();

    // A managed refresh that no longer lists the connection the dialog was opened on falls back to another one.
    activeConn = OTHER;
    view.rerender(<Studio />);

    await act(async () => {
      fireEvent.click(screen.getByText("Execute"));
    });

    const dialog = await screen.findByRole("dialog");
    expect((await within(dialog).findByRole("alert")).textContent).toContain(DIALOG_ELSEWHERE_SENTENCE);
    expect(runBodies).toHaveLength(0);
  });

  test("the dialog offers no Execute when the object carries no statement", async () => {
    render(<Studio />, { catalog: PLANTED.catalog });
    openTestData(["app", "missing"], "missing");

    const button = screen.getByText("Execute").closest("button") as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
    await act(async () => {});
    expect(runBodies).toHaveLength(0);
  });
});
