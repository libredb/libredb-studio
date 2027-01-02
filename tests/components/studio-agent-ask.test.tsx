import "../setup-dom";
import "../helpers/mock-sonner";
import "../helpers/mock-navigation";

import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { cleanup, act, fireEvent, waitFor } from "@testing-library/react";
import { renderWithEngineCatalog as render } from "../helpers/engine-catalog";
import React from "react";
import type { SelectedText } from "@/lib/agent/attach";
import { offsetsOf, rangeBetween } from "@/lib/editor/text-range";
import type { QueryTab } from "@/lib/types";
import { AgentConversationServer, closing, DRIVER, ended, event, json } from "../helpers/agent-conversation-server";
import { restoreGlobalFetch } from "../helpers/mock-fetch";

/**
 * Every place in Studio that leads to the agent, and the way back into the editor (#3892).
 *
 * tests/components/Studio.test.tsx mocks the palette, the tabs and the panel, for the whole of its process, so the path
 * through all of them is held here. Real: the palette and its item, `use-tab-manager`, the conversation and its panel,
 * and Studio's wiring. Mocked: `QueryEditor`, by a text with a selection whose `onContentChange` is where a keystroke
 * arrives, the shell's other children, whose handlers are pressed as they were given, and the data hooks.
 */

// ---- Prop capture ----
let capturedQueryEditorProps: Record<string, unknown> = {};
let bottomPanel: Record<string, unknown> = {};
let mobileHeader: Record<string, unknown> = {};
let sidebar: Record<string, unknown> = {};
let tabBar: Record<string, unknown> = {};
let sourceView: Record<string, unknown> = {};
/** What `useQueryExecution` was given, through which a test writes a run's outcome as the hook does. */
let execution: { setTabs: (update: (tabs: QueryTab[]) => QueryTab[]) => void } | null = null;
let selection: SelectedText | null = null;
let editorIsThere = true;
/** What the editor holds instead of what its tab was told. */
let editorText: string | null = null;
let focusedEditor = 0;
const toast = mock((_: { title: string; description?: string; variant?: string }) => {});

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
/** A connection of this browser alone, which the server was never told of. */
const LOCAL = { id: "local", type: "postgres", name: "local" };
let open: typeof SHOP | typeof LOCAL = SHOP;
mock.module("@/hooks/use-connection-manager", () => ({
  useConnectionManager: mock(() => ({
    connections: [open],
    servedSeeds: { loaded: true, seeds: [] },
    ownConnections: { state: "answered", availability: { available: false, unmet: ["SWITCH_OFF"] } },
    activeConnection: open,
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

const remember = (params: NonNullable<typeof execution>) => {
  execution = params;
  return {};
};
mock.module("@/hooks/use-query-execution", () => ({
  useQueryExecution: (params: NonNullable<typeof execution>) => ({
    ...remember(params),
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
  }),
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
  useToast: () => ({ toast }),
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

// ---- Children this path does not involve ----

mock.module("@/components/sidebar", () => {
  // oxlint-disable-next-line typescript/no-require-imports
  const React = require("react");
  return {
    Sidebar: (props: Record<string, unknown>) => {
      sidebar = props;
      return React.createElement("div", { "data-testid": "sidebar" });
    },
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

mock.module("@/components/object-source/ObjectSourceView", () => ({
  ObjectSourceView: (props: Record<string, unknown>) => {
    sourceView = props;
    return null;
  },
}));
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
    StudioMobileHeader: (props: Record<string, unknown>) => {
      mobileHeader = props;
      return React.createElement("div", { "data-testid": "mobile-header" });
    },
    StudioDesktopHeader: () => React.createElement("div", { "data-testid": "desktop-header" }),
    StudioTabBar: (props: Record<string, unknown>) => {
      tabBar = props;
      return React.createElement("div", { "data-testid": "tab-bar" });
    },
    QueryToolbar: () => React.createElement("div", { "data-testid": "query-toolbar" }),
    BottomPanel: (props: Record<string, unknown>) => {
      bottomPanel = props;
      return React.createElement("div", { "data-testid": "bottom-panel" });
    },
    BottomPanelMode: {},
  };
});

/** Monaco is not driven by any test, so the editor is a text: what it holds is what its tab holds. */
mock.module("@/components/QueryEditor", () => {
  // oxlint-disable-next-line typescript/no-require-imports
  const React = require("react");
  const QueryEditor = React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
    // oxlint-disable-next-line react/globals -- the stand-in records each render's props for the test to read
    capturedQueryEditorProps = props;
    const text = React.useRef("");
    React.useEffect(() => {
      // oxlint-disable-next-line react/immutability -- the stand-in holds the text that Monaco would
      text.current = props.value;
    }, [props.value, props.documentId]);
    React.useImperativeHandle(ref, () => ({
      getSelectedRange: () => selection,
      getValue: () => (editorIsThere ? (editorText ?? text.current) : ""),
      replaceRange: (range: SelectedText["range"], written: string) => {
        const { start, end } = offsetsOf(text.current, range)!;
        text.current = text.current.slice(0, start) + written + text.current.slice(end);
        (props.onContentChange as (value: string) => void)(text.current);
      },
      focus: () => {
        focusedEditor += 1;
      },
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

const TEXT = "SELECT 1;\nSELECT id, nme\nFROM users;\nSELECT 3;";
const QUERY = "SELECT id, nme\nFROM users";
const FIXED = "SELECT id, name\nFROM users";
const fenced = (query: string) => `Try this:\n\`\`\`sql\n${query}\n\`\`\``;

function selected(part: string): SelectedText {
  const start = TEXT.indexOf(part);
  return { text: part, range: rangeBetween(TEXT, start, start + part.length) };
}

let server: AgentConversationServer;

beforeEach(() => {
  localStorage.clear();
  window.sessionStorage.clear();
  selection = null;
  editorIsThere = true;
  editorText = null;
  focusedEditor = 0;
  open = SHOP;
  toast.mockClear();
  server = new AgentConversationServer();
  server.instead.set("GET /api/agent/config", () => json({ enabled: true }));
  server.instead.set("GET /api/agent/window", () =>
    json({ model: "qwen3.6", window: { total: 65_536, basis: "served", overflow: "error" } }),
  );
});
afterEach(() => {
  cleanup();
  restoreGlobalFetch();
});

/** Studio with `TEXT` typed in its tab. */
async function studio(text = TEXT) {
  const view = render(<Studio />);
  const box = (await view.findByTestId("agent-box")) as HTMLTextAreaElement;
  if (text !== "") type(text);
  return {
    ...view,
    box,
    /** The things beside the question, by name. */
    attached: () =>
      view
        .queryAllByRole("button", { name: /^Remove / })
        .map((button) => button.getAttribute("aria-label")!.slice("Remove ".length)),
    replaceButton: () => view.queryByRole("button", { name: /^Replace / }),
    press: async (name: string | RegExp) =>
      act(async () => {
        fireEvent.click(view.getByRole("button", { name }));
      }),
  };
}

const type = (text: string) => act(() => (capturedQueryEditorProps.onContentChange as (value: string) => void)(text));
const select = (part: string | null) =>
  act(() => {
    selection = part === null ? null : selected(part);
    (capturedQueryEditorProps.onSelectionChange as () => void)();
  });
const run = (outcome: Partial<QueryTab>) =>
  act(() => execution!.setTabs((tabs) => tabs.map((tab, index) => (index === 0 ? { ...tab, ...outcome } : tab))));
const call = (handler: unknown, ...values: unknown[]) =>
  act(async () => {
    (handler as (...all: unknown[]) => void)(...values);
  });
const answer = (text: string, runId = "arun_1") =>
  act(async () => server.record(runId, DRIVER, closing(text), ended()));
const said = () => toast.mock.calls.map(([{ title }]) => title);
const FAILED = { runError: "boom", failedRun: { statement: QUERY, text: TEXT, message: 'no column "nme"' } };

describe("into the conversation", () => {
  test("the palette's item takes the focus to the box, attaches nothing and leaves the text there", async () => {
    const { box, attached, findByText } = await studio();
    fireEvent.change(box, { target: { value: "Why is it slow?" } });
    fireEvent.keyDown(document, { key: "k", code: "KeyK", metaKey: true });
    fireEvent.click((await findByText("Ask the agent")).closest('[role="option"]')!);
    // The palette defers the action past its own close animation, so it lands a turn later than the click.
    await waitFor(() => expect(document.activeElement).toBe(box));
    expect(attached()).toEqual([]);
    expect(box.value).toBe("Why is it slow?");
    expect(server.questions).toEqual([]);
  });

  test.each<[string, () => unknown, readonly unknown[], string]>([
    ["the editor", () => capturedQueryEditorProps.onAskAgent, [], "Query 1, lines 2 to 3"],
    ["the mobile header", () => mobileHeader.onAskAgent, [], "Query 1"],
    ["the results", () => bottomPanel.onAskAboutResult, [], "the result of Query 1"],
    [
      "a row of the tree",
      () => (sidebar.objectActions as { onAskAgent: unknown }).onAskAgent,
      [{ path: ["public", "orders"], name: "orders", kind: "table" }, "table"],
      "the table public.orders",
    ],
  ])("%s attaches what it is about, once, and focuses the box", async (_name, handler, values, place) => {
    const { box, attached } = await studio();
    select(QUERY);
    run({ resultQuery: "SELECT 3" });
    await call(handler(), ...values);
    await call(handler(), ...values);
    expect(attached()).toEqual([place]);
    await waitFor(() => expect(document.activeElement).toBe(box));
    expect(server.questions).toEqual([]);
  });

  test("the button above the box names what it attaches, as the selection and the text are now", async () => {
    const { attached, press, queryByTestId } = await studio("");
    expect(queryByTestId("agent-attach")).toBeNull();
    type(TEXT);
    expect(queryByTestId("agent-attach")!.textContent).toBe("Attach Query 1");
    select(QUERY);
    expect(queryByTestId("agent-attach")!.textContent).toBe("Attach Query 1, lines 2 to 3");
    await press("Attach Query 1, lines 2 to 3");
    expect(attached()).toEqual(["Query 1, lines 2 to 3"]);
    select(null);
    expect(attached()).toEqual(["Query 1, lines 2 to 3"]);
  });

  describe("the button above the box beside what is attached already", () => {
    const offered = (view: Awaited<ReturnType<typeof studio>>) => view.queryByTestId("agent-attach")?.textContent;

    test("it is gone while the question carries the same text, and back when that is removed", async () => {
      const view = await studio();
      await view.press("Attach Query 1");
      expect(view.attached()).toEqual(["Query 1"]);
      expect(offered(view)).toBeUndefined();
      await view.press("Remove Query 1");
      expect(offered(view)).toBe("Attach Query 1");
    });

    test("it is there again once the text has changed, and gone after undo", async () => {
      const view = await studio();
      await view.press("Attach Query 1");
      type(`${TEXT} -- more`);
      expect(offered(view)).toBe("Attach Query 1");
      type(TEXT);
      expect(offered(view)).toBeUndefined();
    });

    test("it is there again once another part is selected", async () => {
      const view = await studio();
      select(QUERY);
      await view.press("Attach Query 1, lines 2 to 3");
      expect(offered(view)).toBeUndefined();
      select("SELECT 3");
      expect(offered(view)).toBe("Attach Query 1, line 4");
      select(null);
      expect(offered(view)).toBe("Attach Query 1");
      select(QUERY);
      expect(offered(view)).toBeUndefined();
    });

    test("it is there again once the text around the attached part has changed", async () => {
      const view = await studio();
      select(QUERY);
      await view.press("Attach Query 1, lines 2 to 3");
      type(`${TEXT} -- more`);
      expect(offered(view)).toBe("Attach Query 1, lines 2 to 3");
    });

    test("another tab with the same text is offered", async () => {
      const view = await studio();
      await view.press("Attach Query 1");
      act(() => (tabBar.onAddTab as () => void)());
      type(TEXT);
      expect(offered(view)).toBe("Attach Query 2");
    });

    test("the error of the same query does not hide it", async () => {
      const view = await studio("SELECT nme");
      run({ runError: "boom", failedRun: { statement: "SELECT nme", text: "SELECT nme", message: "no such column" } });
      fireEvent.change(view.box, { target: { value: "Why?" } });
      await call(bottomPanel.onFixWithAgent);
      expect(view.attached()).toEqual(["the error in Query 1, line 1"]);
      expect(offered(view)).toBe("Attach Query 1");
    });
  });

  test("a failed query is sent with its error, and a plan's query with the wish", async () => {
    const { box } = await studio();
    expect([bottomPanel.onFixWithAgent, bottomPanel.onMakeFaster]).toEqual([undefined, undefined]);
    run(FAILED);
    await call(bottomPanel.onFixWithAgent);
    expect(server.questions).toHaveLength(1);
    expect(server.questions[0]).toMatchObject({
      objective: "Fix this error.",
      permission: "read-data",
      attachments: [{ kind: "query-error", statement: QUERY, message: 'no column "nme"', range: { startLine: 2 } }],
    });
    await waitFor(() => expect(document.activeElement).toBe(box));
    await answer("It has no such column.");
    run({ explainedRun: { statement: QUERY, text: TEXT } });
    await call(bottomPanel.onMakeFaster);
    expect(server.questions[1]).toMatchObject({
      objective: "Make this query faster.",
      attachments: [{ kind: "editor-text", text: QUERY, whole: false }],
    });
  });

  test("a plan's query that moved in its tab is sent from where it stands now", async () => {
    await studio(`SELECT 0;\n${TEXT}`);
    run({ explainedRun: { statement: QUERY, text: TEXT } });
    await call(bottomPanel.onMakeFaster);
    expect(toast).not.toHaveBeenCalled();
    expect(server.questions).toMatchObject([
      { attachments: [{ kind: "editor-text", text: QUERY, range: { startLine: 3, endLine: 4 } }] },
    ]);
  });

  test("a whole request attaches only where text is in the box, and while an answer is written", async () => {
    const { box, attached } = await studio();
    run(FAILED);
    fireEvent.change(box, { target: { value: "only this year" } });
    await call(bottomPanel.onFixWithAgent);
    expect(attached()).toEqual(["the error in Query 1, lines 2 to 3"]);
    expect([box.value, server.questions.length]).toEqual(["only this year", 0]);
    fireEvent.keyDown(box, { key: "Enter" });
    await waitFor(() => expect(server.questions).toHaveLength(1));
    await call(bottomPanel.onFixWithAgent);
    expect(attached()).toEqual(["the error in Query 1, lines 2 to 3"]);
    expect(server.questions).toHaveLength(1);
  });

  test("a question the server refused is in the box, with what it was about", async () => {
    const { box, attached } = await studio();
    run(FAILED);
    server.instead.set("POST /api/agent/runs", () => json({ error: "Not now." }, 503));
    await call(bottomPanel.onFixWithAgent);
    await waitFor(() => expect(box.value).toBe("Fix this error."));
    expect(attached()).toEqual(["the error in Query 1, lines 2 to 3"]);
  });

  test("a text that is too long is not attached, and the person reads why", async () => {
    const { attached } = await studio("x".repeat(16_001));
    await call(capturedQueryEditorProps.onAskAgent);
    expect(attached()).toEqual([]);
    expect(toast.mock.calls[0][0]).toMatchObject({
      title: "Nothing was attached",
      description: expect.stringContaining("Query 1 has 16,001 characters."),
    });
  });

  test("a fifth thing is refused with a sentence, and the four stay", async () => {
    const { attached } = await studio();
    const { onAskAgent } = sidebar.objectActions as { onAskAgent: unknown };
    for (const name of ["a", "b", "c", "d", "e"]) await call(onAskAgent, { path: [name] }, "table");
    expect(attached()).toEqual(["the table a", "the table b", "the table c", "the table d"]);
    expect(toast.mock.calls.map(([{ description }]) => description)).toEqual([
      "A question can carry 4 things. Remove one to attach another.",
    ]);
  });

  test("a source tab in front attaches nothing", async () => {
    const { attached, queryByTestId, box } = await studio();
    run({ source: { path: ["f"], kind: "function" } });
    expect(queryByTestId("agent-attach")).toBeNull();
    await call(mobileHeader.onAskAgent);
    expect(attached()).toEqual([]);
    await waitFor(() => expect(document.activeElement).toBe(box));
  });

  test("no entry is there where the agent cannot open the connection", async () => {
    open = LOCAL;
    const { findByTestId } = render(<Studio />);
    await findByTestId("agent-panel");
    run({ ...FAILED, resultQuery: "SELECT 3", explainedRun: { statement: QUERY, text: TEXT } });
    expect([
      capturedQueryEditorProps.onAskAgent,
      mobileHeader.onAskAgent,
      bottomPanel.onFixWithAgent,
      bottomPanel.onMakeFaster,
      bottomPanel.onAskAboutResult,
      (sidebar.objectActions as { onAskAgent?: unknown }).onAskAgent,
    ]).toEqual(Array(6).fill(undefined));
  });
});

describe("back into the editor", () => {
  /** As many statements as the tab has. */
  const REWRITTEN = "SELECT 1;\nSELECT 2;\nSELECT 3;";
  const asked = async (part: string | null) => {
    const view = await studio();
    if (part !== null) select(part);
    await call(capturedQueryEditorProps.onAskAgent);
    fireEvent.change(view.box, { target: { value: "Fix it" } });
    fireEvent.keyDown(view.box, { key: "Enter" });
    await waitFor(() => expect(server.questions).toHaveLength(1));
    return view;
  };
  const text = () => capturedQueryEditorProps.value;

  test("the answer to a selection takes its place, and everything around it stays", async () => {
    const view = await asked(QUERY);
    expect(view.replaceButton()).toBeNull();
    await answer(fenced(FIXED));
    await view.press("Replace selection");
    expect(text()).toBe(TEXT.replace("nme", "name"));
    expect(said()).toEqual(["Replaced in Query 1. Undo brings the old text back."]);
    expect(focusedEditor).toBe(1);
    expect(view.replaceButton()).toBeNull();
  });

  test("nothing is offered while the answer is still being written", async () => {
    const drafted = event({
      kind: "plan-statement-drafted",
      sql: FIXED,
      dialect: "postgres",
      language: "sql",
      readOnly: true,
      guardApplicable: true,
      identifiers: { kind: "checked", unknownTables: [] },
    });
    const view = await asked(QUERY);
    await act(async () => server.record("arun_1", DRIVER, closing(fenced(FIXED)), drafted));
    await waitFor(() => expect(view.getByTestId("agent-query-card")).toBeTruthy());
    expect(view.getByTestId("agent-turn").textContent).toContain("Try this:");
    expect(view.replaceButton()).toBeNull();
    await act(async () => server.record("arun_1", ended()));
    await waitFor(() => expect(view.replaceButton()).not.toBeNull());
  });

  test("the button goes after one keystroke and comes back after undo", async () => {
    const view = await asked(null);
    await answer(fenced(REWRITTEN));
    expect(view.replaceButton()!.textContent).toBe("Replace my query");
    type(`${TEXT} `);
    expect(view.replaceButton()).toBeNull();
    type(TEXT);
    expect(view.replaceButton()).not.toBeNull();
  });

  test("one statement does not take the place of a tab of three", async () => {
    const view = await asked(null);
    await answer(fenced(FIXED));
    expect(view.replaceButton()).toBeNull();
  });

  test("only the failed statement of a tab is replaced", async () => {
    const view = await studio();
    run(FAILED);
    await call(bottomPanel.onFixWithAgent);
    await answer(fenced(FIXED));
    await view.press("Replace my query");
    expect(text()).toBe(TEXT.replace("nme", "name"));
  });

  test("its tab comes to the front first, and the edit waits for an editor that is still loading", async () => {
    const view = await asked(null);
    await answer(fenced(REWRITTEN));
    act(() => (tabBar.onAddTab as () => void)());
    expect(text()).toBe("");
    editorIsThere = false;
    await view.press("Replace my query");
    expect(text()).toBe(TEXT);
    expect(said()).toEqual([]);
    editorIsThere = true;
    act(() => (capturedQueryEditorProps.onSelectionChange as () => void)());
    expect(text()).toBe(REWRITTEN);
    expect(said()).toEqual(["Replaced in Query 1. Undo brings the old text back."]);
  });

  test("an apply that is on its way keeps its tab in front, and nothing is written", async () => {
    const view = await asked(null);
    await answer(fenced(REWRITTEN));
    act(() => (tabBar.onAddTab as () => void)());
    act(() =>
      execution!.setTabs(([first, second]) => [first, { ...second, source: { path: ["f"], kind: "function" } }]),
    );
    act(() => (sourceView.onApplyInFlightChange as (inFlight: boolean) => void)(true));
    await view.press("Replace my query");
    expect(said()).toEqual(["Waiting for the apply to answer"]);
    act(() => (sourceView.onApplyInFlightChange as (inFlight: boolean) => void)(false));
    act(() => (tabBar.onSetActiveTabId as (id: string) => void)("default"));
    expect(text()).toBe(TEXT);
  });

  test("a text that changed between the drawing and the press is not written over", async () => {
    const view = await asked(null);
    await answer(fenced(REWRITTEN));
    editorIsThere = false;
    await view.press("Replace my query");
    // Typed into the editor before the page heard of it.
    editorText = `${TEXT} -- mine`;
    editorIsThere = true;
    act(() => (capturedQueryEditorProps.onSelectionChange as () => void)());
    expect(text()).toBe(TEXT);
    expect(toast.mock.calls[0][0]).toMatchObject({
      title: "Query 1 has changed since you asked, so nothing was replaced. Open the query in a new tab instead.",
      variant: "destructive",
    });
  });

  test("an answer that has the text of the tab says so, and does not claim an edit", async () => {
    const view = await asked(null);
    await answer(fenced(TEXT));
    await view.press("Replace my query");
    expect(said()).toEqual(["Query 1 already has this text."]);
  });

  test("nothing is offered for a tab that is closed", async () => {
    const view = await asked(null);
    await answer(fenced(REWRITTEN));
    act(() => (tabBar.onAddTab as () => void)());
    expect(view.replaceButton()).not.toBeNull();
    act(() => execution!.setTabs((tabs) => tabs.slice(1)));
    expect(view.replaceButton()).toBeNull();
  });
});
