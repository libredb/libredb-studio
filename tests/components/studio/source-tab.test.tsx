import "../../setup-dom";
import "../../helpers/mock-sonner";
import "../../helpers/mock-navigation";

import { mock } from "bun:test";
import React from "react";

/**
 * The standalone shell's half of the object source seam (#789 Phase 2).
 *
 * The contract, the route, the viewer and twelve providers landed before this, and none of
 * them was reachable by a person. This file drives the four things that make one: the row
 * menu's handler, the ACTIVATION split, the tab that carries the address, and the pane that
 * hands a document from the route to the viewer.
 *
 * What is REAL here and why. `useTabManager` is real, because the tab is the subject: a stub
 * would make every assertion below a statement about the stub, and Phase 1's own lesson is
 * that the seam between two mocked halves is exactly where a feature fails in a browser.
 * `StudioTabBar` is real for the same reason, reached by its own path so the mocked barrel
 * cannot replace it. `ObjectSourceView` is real, over a `@monaco-editor/react` double that
 * surfaces the value and the language, so the definition a reader would SEE is what is
 * asserted. And `globalThis.fetch` answers the source route, so the read is a real round trip
 * through `httpSourceReader` rather than an injected reader nothing in production uses.
 *
 * What is mocked is everything the shell mounts BESIDE this: the sidebar, the modals, the
 * bottom panel and the query editor. Their own suites cover them, and Studio's own suite
 * covers this shell's other decisions.
 */

let sourceReads: Array<{ path: unknown; kind: unknown }> = [];
let sourceAnswer: { status: number; body: unknown } = { status: 200, body: {} };
/** A source read that never settles, so a pane can be caught with NOTHING in hand. */
let sourceHangs = false;
/** The Source tab's document, once per Monaco render, in order, for the clear the apply writes. */
const sourceDocuments: string[] = [];

const DEFINITION = "CREATE OR REPLACE FUNCTION app.order_total(integer)\n  RETURNS numeric AS $$ SELECT 1 $$;";

/**
 * The editor's own `onChange`, captured so a test can move the buffer.
 *
 * The textarea below is `readOnly` whenever the pane is, and jsdom's own change on a controlled
 * textarea does not reach a handler this double installs, so a test that wants to type calls
 * `editorProbe.change` instead. That is the same call Monaco makes. `ObjectSourceView.test.tsx`
 * and `tests/components/studio/embedded-source.test.tsx` capture it the same way and for the same
 * reason: without it nothing in this file could move the buffer, which is how `dirty` went
 * undefended here (#789 Phase 3).
 */
const editorProbe: { change?: (value: string | undefined) => void } = {};

mock.module("@monaco-editor/react", () => ({
  default: function MockEditor(props: {
    value?: string;
    language?: string;
    options?: Record<string, unknown>;
    onChange?: (value: string | undefined) => void;
  }) {
    editorProbe.change = props.onChange;
    sourceDocuments.push(props.value ?? "");
    return (
      <textarea
        data-testid="source-editor"
        data-language={props.language}
        readOnly={props.options?.readOnly === true}
        value={props.value ?? ""}
        onChange={() => {}}
      />
    );
  },
  // `QueryEditor` configures the loader at module scope, and this file mocks that component
  // rather than the loader, so the export still has to exist for the module graph to resolve.
  loader: { init: () => Promise.resolve(), config: () => {}, __getMonacoInstance: () => null },
  // `DiffEditor` is the apply preview's surface (#789 Phase 3). A double that omits an export the
  // real module HAS does not degrade, it throws: bun answers `SyntaxError: Export named 'DiffEditor'
  // not found` and fails the WHOLE FILE, so this suite dies the moment the pane's module graph
  // reaches the preview, without this suite rendering a diff at all. Measured 2026-09-14.
  DiffEditor: function MockDiffEditor(props: { original?: string; modified?: string; language?: string }) {
    return (
      <div
        data-testid="mock-monaco-diff-editor"
        data-language={props.language}
        data-original={props.original ?? ""}
        data-modified={props.modified ?? ""}
      />
    );
  },
}));

/**
 * The viewer's own props, captured while the REAL viewer still renders underneath, for the clear
 * the apply writes (#789 Phase 3). The barrel is doubled rather than the module, and the real
 * `ObjectSourceView` is reached by its own path, so the mocked barrel cannot replace the one thing
 * this file needs to be real — the same trick `embedded-source.test.tsx` uses for `refreshToken`.
 */
let capturedSourceViewProps: Record<string, unknown> = {};
/** The ACTIVE Source tab's source state, once per viewer render, keyed by its address. */
const sourceViewStates: Array<{ path: unknown; document: unknown; failure: unknown; readAtToken: unknown }> = [];
mock.module("@/components/object-source", () => {
  /* oxlint-disable typescript/no-require-imports */
  const React = require("react");
  const { ObjectSourceView } = require("@/components/object-source/ObjectSourceView");
  const applier = require("@/components/object-source/source-applier");
  const reader = require("@/components/object-source/source-reader");
  /* oxlint-enable typescript/no-require-imports */
  return {
    ...applier,
    ...reader,
    ObjectSourceView: (props: Record<string, unknown>) => {
      capturedSourceViewProps = props;
      sourceViewStates.push({
        path: props.path,
        document: props.document,
        failure: props.failure,
        readAtToken: props.readAtToken,
      });
      return React.createElement(ObjectSourceView, props);
    },
  };
});

let capturedSidebarProps: Record<string, unknown> = {};
let capturedPaletteProps: Record<string, unknown> = {};
let capturedMobileHeaderProps: Record<string, unknown> = {};
let capturedBottomPanelProps: Record<string, unknown> = {};
let capturedAgentPanelProps: Record<string, unknown> = {};

/*
 * The agent's panel is absent unless the server says that it answers questions, so the answer is turned on for the tests
 * that open one of its queries and left off everywhere else.
 */
let agentCapabilityAnswer = false;
mock.module("@/hooks/use-agent-capability", () => ({
  useAgentCapability: () => ({ enabled: agentCapabilityAnswer, missing: null }),
}));

mock.module("@/hooks/use-auth", () => ({
  useAuth: () => ({ user: { username: "admin", role: "admin" }, isAdmin: true, handleLogout: () => {} }),
}));

let capabilitiesOverride: Record<string, unknown> = {};

/*
 * Every mocked hook answers ONE object for the whole test, rebuilt in `beforeEach` and never
 * per render. A fresh object per render is not a detail here: `Studio` and `useTabManager`
 * both hold effects and memos keyed on `metadata` and on `schema`, and a new identity every
 * render turns those into an update loop that never settles. Measured while writing this
 * file: returning a fresh capabilities object made React report "Maximum update depth
 * exceeded" and the suite never finished.
 */
let metadataAnswer: { metadata: unknown } = { metadata: null };

mock.module("@/hooks/use-provider-metadata", () => ({
  useProviderMetadata: () => metadataAnswer,
}));

function buildMetadata(): void {
  metadataAnswer = {
    metadata: {
      capabilities: {
        queryLanguage: "sql",
        supportsExplain: true,
        supportsInlineRowEdit: true,
        maintenanceOperations: [],
        containerLevels: [{ id: "schema", label: "Schema", labelPlural: "Schemas" }],
        ...capabilitiesOverride,
      },
      labels: { entityName: "Table", entityNamePlural: "Tables", selectAction: "SELECT", searchPlaceholder: "Search" },
    },
  };
}

const pgConn = { id: "c1", type: "postgres" as const, name: "TestPG", host: "localhost", port: 5432, database: "test" };

const connectionManagerAnswer = {
  connections: [pgConn],
  servedSeeds: { loaded: true, seeds: [] },
  ownConnections: { state: "pending" },
  /*
   * Typed nullable and RESET in `beforeEach`, because one test deletes the active connection
   * out from under an open Source tab. The object identity has to stay the same across renders
   * for the reason the file records above, so the field is mutated rather than the object
   * replaced.
   */
  activeConnection: pgConn as typeof pgConn | null,
  schema: [],
  schemaContext: "[]",
  // A connection that names its own database lists none (#1530).
  catalogs: [],
  activeCatalog: undefined,
  setActiveCatalog: () => {},
  isLoadingSchema: false,
  setConnections: () => {},
  setActiveConnection: () => {},
  setSchema: () => {},
  fetchSchema: () => {},
  objectScanDeferred: false,
  loadObjects: () => {},
  /** The page opened this connection by itself and the person has not used it yet (CL-CORE-2). */
  activeAwaitsUse: false,
  markActiveUsed: mock(() => {}),
};

mock.module("@/hooks/use-connection-manager", () => ({
  useConnectionManager: () => connectionManagerAnswer,
}));

const mockExecuteQuery = mock(() => {});

const queryExecutionAnswer = {
  bottomPanelMode: "results",
  setBottomPanelMode: () => {},
  historyKey: 0,
  executeQuery: mockExecuteQuery,
  cancelQuery: () => {},
  forceExecuteQuery: () => {},
  proceedSafetyCheck: () => {},
  safetyCheckQuery: null,
  setSafetyCheckQuery: () => {},
  handleLoadMore: () => {},
};

mock.module("@/hooks/use-query-execution", () => ({ useQueryExecution: () => queryExecutionAnswer }));

const transactionAnswer = {
  transactionActive: false,
  playgroundMode: false,
  handleTransaction: () => {},
  setPlaygroundMode: () => {},
  resetTransactionState: () => {},
};

mock.module("@/hooks/use-transaction-control", () => ({ useTransactionControl: () => transactionAnswer }));

const inlineEditingAnswer = {
  editingEnabled: false,
  pendingChanges: [],
  setEditingEnabled: () => {},
  handleCellChange: () => {},
  handleApplyChanges: () => {},
  handleDiscardChanges: () => {},
};

mock.module("@/hooks/use-inline-editing", () => ({ useInlineEditing: () => inlineEditingAnswer }));

const mockToast = mock((_argument: unknown) => {});
const toastAnswer = { toast: mockToast };
mock.module("@/hooks/use-toast", () => ({ useToast: () => toastAnswer }));

const storageSyncAnswer = {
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
};
mock.module("@/hooks/use-storage-sync", () => ({ useStorageSync: () => storageSyncAnswer }));

mock.module("@/lib/storage", () => ({
  storage: {
    saveConnection: () => {},
    getConnections: () => [],
    deleteConnection: () => {},
    saveQuery: () => {},
    getActiveConnectionId: () => null,
    getFavoriteConnectionIds: () => [] as string[],
    toggleFavoriteConnection: () => [] as string[],
    getConnectionOrder: () => [] as string[],
    setConnectionOrder: () => {},
    getConnectionGroups: () => [] as unknown[],
    setConnectionGroups: () => {},
  },
}));

mock.module("@/lib/data-masking", () => ({
  loadMaskingConfig: () => ({
    enabled: false,
    patterns: [],
    roleSettings: { admin: { canToggle: true, canReveal: true }, user: { canToggle: false, canReveal: false } },
  }),
  loadUserMaskingPreference: () => null,
  saveUserMaskingPreference: () => {},
  setCachedMaskingPolicy: () => {},
  shouldMask: () => false,
  maskingInForce: () => false,
  canToggleMasking: () => true,
  detectSensitiveColumnsFromConfig: () => new Set(),
  applyMaskingToRows: (rows: unknown) => rows,
}));

mock.module("@/components/sidebar", () => ({
  Sidebar: (props: Record<string, unknown>) => {
    capturedSidebarProps = props;
    return <div data-testid="sidebar">Sidebar</div>;
  },
  ConnectionsList: () => <div data-testid="connections-list" />,
}));

mock.module("@/components/MobileNav", () => ({ MobileNav: () => null }));
mock.module("@/components/schema-explorer", () => ({ SchemaExplorer: () => <div data-testid="schema-explorer" /> }));
mock.module("@/components/ConnectionModal", () => ({ ConnectionModal: () => null }));
/*
 * The palette and the mobile header are captured rather than stubbed away, because round 1's
 * finding 1 is about the props this shell hands them: both hold a Run entry point that is
 * live over the ACTIVE TAB, and neither is inside the editor pane the Source branch replaces.
 */
mock.module("@/components/CommandPalette", () => ({
  CommandPalette: (props: Record<string, unknown>) => {
    capturedPaletteProps = props;
    return null;
  },
}));
mock.module("@/components/SchemaDiagram", () => ({ SchemaDiagram: () => null }));
mock.module("@/components/DataImportModal", () => ({ DataImportModal: () => null }));
mock.module("@/components/QuerySafetyDialog", () => ({ QuerySafetyDialog: () => null }));
mock.module("@/components/DataProfiler", () => ({ DataProfiler: () => null }));
mock.module("@/components/CodeGenerator", () => ({ CodeGenerator: () => null }));
mock.module("@/components/TestDataGenerator", () => ({ TestDataGenerator: () => null }));
mock.module("@/components/CreateTableModal", () => ({ CreateTableModal: () => null }));
/** The Save dialog's `defaultQuery`, which the shell hands the ACTIVE tab's query on every render. */
let savedDefaultQuery: string | undefined;
mock.module("@/components/SaveQueryModal", () => ({
  SaveQueryModal: (props: { defaultQuery?: string }) => {
    savedDefaultQuery = props.defaultQuery;
    return null;
  },
}));
mock.module("@/components/agent/AgentPanel", () => ({
  AgentNotSetUp: () => null,
  AgentPanel: (props: Record<string, unknown>) => {
    capturedAgentPanelProps = props;
    return null;
  },
}));

mock.module("@/components/QueryEditor", () => {
  const Editor = React.forwardRef((props: Record<string, unknown>, ref: React.Ref<HTMLDivElement>) => (
    <div data-testid="query-editor" data-value={String(props.value ?? "")} ref={ref}>
      QueryEditor
    </div>
  ));
  Editor.displayName = "QueryEditor";
  return { QueryEditor: Editor, QueryEditorRef: {} };
});

// The barrel, with the REAL tab bar in it. Everything else in it is a stub, but the icon
// ladder is one of the four things this file exists to check, and a stubbed tab bar draws no
// icon at all: the mutation that removes the Source arm would then kill nothing.
mock.module("@/components/studio/index", () => {
  // oxlint-disable-next-line typescript/no-require-imports
  const { StudioTabBar } = require("@/components/studio/StudioTabBar");
  return {
    StudioMobileHeader: (props: Record<string, unknown>) => {
      capturedMobileHeaderProps = props;
      return <div data-testid="mobile-header" />;
    },
    StudioDesktopHeader: () => <div data-testid="desktop-header" />,
    StudioTabBar,
    QueryToolbar: () => <div data-testid="query-toolbar">QueryToolbar</div>,
    /*
     * Captured, not stubbed away: `onLoadQuery` is wired to QueryHistory's and SavedQueries'
     * `onSelectQuery` inside this panel, and the panel is rendered OUTSIDE the branch the
     * Source pane replaces, so it is a statement entry point that survives a Source tab.
     */
    BottomPanel: (props: Record<string, unknown>) => {
      capturedBottomPanelProps = props;
      return <div data-testid="bottom-panel" />;
    },
    BottomPanelMode: {},
  };
});

mock.module("@/components/ui/resizable", () => ({
  ResizablePanelGroup: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  ResizablePanel: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  ResizableHandle: () => <div />,
}));

const { default: Studio } = await import("@/components/Studio");
const { PREVIEW_PAGE_SIZE } = await import("@/hooks/use-tab-manager");
const { SOURCE_BILLED_COMPUTE_HOLD } = await import("@/components/object-source/ObjectSourceView");

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { defaultClientCatalog, renderWithEngineCatalog as render } from "../../helpers/engine-catalog";
import { craftedCatalog, engineIn, plantedEditorEngine } from "../../helpers/planted-editor-engine";
import { mockToastError } from "../../helpers/mock-sonner";
import type { DatabaseObject } from "@/lib/db/types";
import { StudioTabBar } from "@/components/studio/StudioTabBar";
import type { StudioTabSummary } from "@/hooks/use-tab-summaries";
import type { TreeRowActionHandlers } from "@/components/object-tree/row-actions";

const ROUTINE: DatabaseObject = { path: ["app", "order_total(integer)"], name: "order_total", kind: "function" };
const TABLE: DatabaseObject = { path: ["app", "orders"], name: "orders", kind: "table" };

/** PostgreSQL-shaped: a view has BOTH a data preview and a source, a function has source only. */
const KINDS = [
  { id: "table", role: "relation", label: "Table", labelPlural: "Tables", acceptsRowWrites: true },
  { id: "view", role: "relation", label: "View", labelPlural: "Views", hasSource: true, sourceLanguage: "sql" },
  {
    id: "function",
    role: "routine",
    label: "Function",
    labelPlural: "Functions",
    hasSource: true,
    sourceLanguage: "sql",
  },
  { id: "sequence", role: "group", label: "Sequence", labelPlural: "Sequences" },
];

const readableDocument = {
  path: ROUTINE.path,
  kind: "function",
  parts: [
    {
      id: "definition",
      label: "Function",
      text: DEFINITION,
      language: "sql",
      form: "complete",
      origin: "regenerated",
    },
  ],
};

/**
 * The APPLY fixtures (#789 Phase 3).
 *
 * The plan is what a provider issues and what `isObjectEditPlanShape` accepts. Its single user
 * segment spans the whole of the step's text on purpose: `spansTheText` in
 * `src/lib/api/object-edit-wire.ts` refuses a plan whose segments laid end to end fall short of
 * `text.length`, and a short segment makes every preview test below silently exercise the pane's
 * UNREADABLE arm while reading as if it drove the happy path. Measured against the shipped
 * predicate while wave 8 was written, and repeated here because the same fixture is being built
 * a second time in a second suite.
 */
const STEP_TEXT = "CREATE OR REPLACE FUNCTION app.order_total(integer)\n  RETURNS numeric AS $$ SELECT 2 $$;";

const PLAN = {
  planVersion: 1,
  planId: "plan-1",
  issuedAt: "2026-09-14T00:00:00.000Z",
  connectionFingerprint: "fingerprint",
  type: "postgres",
  path: [...ROUTINE.path],
  kind: "function",
  partId: "definition",
  strategy: "guarded-atomic-batch",
  unit: {
    medium: "statement",
    steps: [{ text: STEP_TEXT, language: "sql", segments: [{ from: "user", start: 0, end: STEP_TEXT.length }] }],
  },
  session: [],
  revision: { check: "compared", token: "t1", basis: "pg_proc.xmin", scope: "connection" },
  consequences: [],
};

const BUILT = { built: true, plan: PLAN, preimage: { text: DEFINITION, language: "sql" }, planToken: "token-1" };
const APPLIED = { outcome: "applied", revision: PLAN.revision, duration: 3 };

/** The two edit routes' request bodies, in the order the pane sent them. */
let editRequests: Array<{ url: string; body: unknown }> = [];
let applyAnswer: { status: number; body: unknown } = { status: 200, body: APPLIED };
/**
 * Whether the apply route HOLDS its answer, so a test can act with the statement already sent
 * and nothing back yet (D82).
 *
 * That window is the whole of D82 and it cannot be reached with a route that answers at once:
 * the pane leaves `applying` in the same promise continuation the answer arrives in, so there is
 * no frame in between for a keystroke to land in. `releaseApply` hands the answer over when the
 * test is ready.
 */
let applyHangs = false;
let releaseApply: (() => void) | undefined;
/**
 * The object request route's answer, HELD until a test hands it over: the text a package engine's request function
 * wrote, for the one case that answers a tree click's request after an apply began.
 */
let releaseRequest: ((text: string) => void) | undefined;
/** The bodies the shell posted to the object request route, in order. */
let requestBodies: Record<string, unknown>[] = [];
/** What the shell asked the content route for, in order. */
let downloads: Record<string, unknown>[] = [];
/** What the page asked of an object's content without taking it: whether it is an image. */
let contentAsks: Record<string, unknown>[] = [];
/** What the upload route was asked, a file's bytes left out. */
let uploads: Record<string, unknown>[] = [];

const realFetch = globalThis.fetch;

function installFetch(): void {
  globalThis.fetch = mock(async (url: string | URL, init?: RequestInit) => {
    const text = String(url);
    if (text.includes("/api/db/objects/edit-plan")) {
      editRequests.push({ url: text, body: JSON.parse(String(init?.body ?? "{}")) });
      return Response.json(BUILT);
    }
    if (text.includes("/api/db/objects/edit-apply")) {
      editRequests.push({ url: text, body: JSON.parse(String(init?.body ?? "{}")) });
      const answer = () =>
        new Response(JSON.stringify(applyAnswer.body), {
          status: applyAnswer.status,
          headers: { "Content-Type": "application/json" },
        });
      if (!applyHangs) return answer();
      return new Promise<Response>((resolve) => {
        releaseApply = () => resolve(answer());
      });
    }
    if (text.includes("/api/db/objects/request")) {
      requestBodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
      return new Promise<Response>((resolve) => {
        releaseRequest = (answer) => resolve(Response.json({ text: answer }));
      });
    }
    if (text.includes("/api/db/objects/content")) {
      const { path, kind, action } = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      (action === "stat" ? contentAsks : downloads).push({ path, kind, action });
      return Response.json({ error: "No such object." }, { status: 409 });
    }
    if (text.includes("/api/db/objects/upload")) {
      const { body } = init ?? {};
      const asked = JSON.parse(String(body instanceof FormData ? body.get("request") : body)) as Record<
        string,
        unknown
      >;
      uploads.push(asked);
      if (asked.action === "whole") return Response.json({ size: asked.size, notices: [] });
      return Response.json({ token: "look-1", there: null, maxBytes: 1024, partBytes: 1024 });
    }
    if (text.includes("/api/db/objects/source")) {
      const body = JSON.parse(String(init?.body ?? "{}")) as { path?: unknown; kind?: unknown };
      sourceReads.push({ path: body.path, kind: body.kind });
      if (sourceHangs) return new Promise<Response>(() => {});
      return new Response(JSON.stringify(sourceAnswer.body), {
        status: sourceAnswer.status,
        headers: { "Content-Type": "application/json" },
      });
    }
    return Response.json({});
  }) as never;
}

function sidebarActions(): TreeRowActionHandlers {
  return capturedSidebarProps.objectActions as TreeRowActionHandlers;
}

function activate(object: DatabaseObject): void {
  (capturedSidebarProps.onObjectClick as (target: DatabaseObject) => void)(object);
}

/** The lucide icon a tab (or the row holding the rename input) is drawing, by its own class. */
function iconOf(element: HTMLElement): string {
  const svg = element.querySelector("svg");
  return [...(svg?.classList ?? [])].find((name) => name.startsWith("lucide-")) ?? "none";
}

/** The agent's "Open in new tab". */
function openFromAgent(sql: string): void {
  (capturedAgentPanelProps.host as { onOpenInTab: (statement: string) => void }).onOpenInTab(sql);
}

function tabNames(): string[] {
  return screen.getAllByRole("tab").map((tab) => tab.textContent ?? "");
}

/**
 * Resolves once the data preview that opening a relation's tab schedules has run.
 *
 * `handleTableClick` runs the new tab's statement on a 100 ms timer that nothing clears, and
 * `mockExecuteQuery` is one mock for the whole file, so a test that ends first hands its run to
 * whichever test is on when the timer fires. A test that opens a data tab waits here for its own.
 * The wait is ORDERED rather than timed: this timer is set after that one with a longer delay, so
 * it fires after it however starved the process is, and a count read after it is final. The hook's
 * own suite waits for the same run the same way (`settle` in `tests/hooks/use-tab-manager.test.ts`).
 */
function afterPreviewRuns(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 150));
}

beforeEach(() => {
  savedDefaultQuery = undefined;
  localStorage.clear();
  capturedSidebarProps = {};
  capturedPaletteProps = {};
  capturedMobileHeaderProps = {};
  capturedBottomPanelProps = {};
  capturedAgentPanelProps = {};
  capturedSourceViewProps = {};
  agentCapabilityAnswer = false;
  capabilitiesOverride = { objectKinds: KINDS };
  buildMetadata();
  sourceReads = [];
  sourceAnswer = { status: 200, body: readableDocument };
  sourceHangs = false;
  sourceDocuments.length = 0;
  sourceViewStates.length = 0;
  editRequests = [];
  applyAnswer = { status: 200, body: APPLIED };
  applyHangs = false;
  releaseApply = undefined;
  releaseRequest = undefined;
  requestBodies = [];
  downloads = [];
  contentAsks = [];
  uploads = [];
  mockToast.mockClear();
  connectionManagerAnswer.activeConnection = pgConn;
  connectionManagerAnswer.activeAwaitsUse = false;
  connectionManagerAnswer.markActiveUsed.mockClear();
  mockExecuteQuery.mockClear();
  installFetch();
});

afterEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
});

describe("View Source opens a tab that reads the definition", () => {
  test("the row menu's handler opens a Source tab and the pane shows what the route answered", async () => {
    render(<Studio />);
    act(() => sidebarActions().onViewSource?.(ROUTINE));

    // The tab, named after the QUALIFIED path.
    await waitFor(() => expect(tabNames()).toEqual(["Query 1", "Source: app.order_total(integer)"]));
    // The read went out with the ADDRESS the row carried, and came back into the editor.
    await waitFor(() => expect(screen.getByTestId("source-editor")).toBeTruthy());
    expect(sourceReads).toEqual([{ path: ["app", "order_total(integer)"], kind: "function" }]);
    expect((screen.getByTestId("source-editor") as HTMLTextAreaElement).value).toBe(DEFINITION);
    expect(screen.getByTestId("source-editor").getAttribute("data-language")).toBe("sql");
    expect((screen.getByTestId("source-editor") as HTMLTextAreaElement).readOnly).toBe(true);
  });

  test("a Source tab shows no Run toolbar and no query editor, rather than a disabled one", async () => {
    render(<Studio />);
    // The control, before anything is opened: the ordinary tab has both.
    expect(screen.getByTestId("query-toolbar")).toBeTruthy();
    expect(screen.getByTestId("query-editor")).toBeTruthy();

    act(() => sidebarActions().onViewSource?.(ROUTINE));
    await waitFor(() => expect(screen.getByTestId("source-editor")).toBeTruthy());
    expect(screen.queryByTestId("query-toolbar")).toBeNull();
    expect(screen.queryByTestId("query-editor")).toBeNull();
  });

  test("deleting the last connection refuses in the pane rather than opening an editable one", async () => {
    /*
     * THE THIRD DOOR onto the empty-editor hazard, named in round 1 and left open (#789 fix
     * round 1). This shell's pane branch was `sourceTab === undefined || conn.activeConnection
     * === null`, on a docblock arguing the second half was a state the type admits and the
     * product does not reach. It reaches it: a Source tab outlives the connection that opened
     * it, and a person who deletes the active connection with one open got a tab still labelled
     * `Source: app.order_total(integer)` holding an EMPTY, EDITABLE query editor with a live Run
     * toolbar, which is the composition this whole surface exists to prevent.
     *
     * NOTHING IN HAND is the state that matters, because a definition already read stays on
     * screen by design, so the route's answer is held in flight while the connection goes.
     */
    sourceHangs = true;
    const view = render(<Studio />);
    act(() => sidebarActions().onViewSource?.(ROUTINE));
    await waitFor(() => expect(screen.getByTestId("object-source-loading")).toBeTruthy());

    connectionManagerAnswer.activeConnection = null;
    view.rerender(<Studio />);

    expect(tabNames()).toEqual(["Query 1", "Source: app.order_total(integer)"]);
    await waitFor(() => expect(screen.getByTestId("object-source-failure")).toBeTruthy());
    expect(screen.getByTestId("object-source-failure-message").textContent).toBe(
      "This connection is no longer open, so this definition cannot be read here.",
    );
    // The two halves of the hazard, asserted separately, and the tab still names the object.
    expect(screen.queryByTestId("query-editor")).toBeNull();
    expect(screen.queryByTestId("query-toolbar")).toBeNull();
    expect(screen.queryByTestId("source-editor")).toBeNull();
    expect(screen.getByTestId("object-source-name").textContent).toBe("app.order_total(integer)");
    // And no second read went out for a connection that is gone.
    expect(sourceReads).toHaveLength(1);
  });

  test("switching back to the query tab brings the toolbar and the editor back", async () => {
    render(<Studio />);
    act(() => sidebarActions().onViewSource?.(ROUTINE));
    await waitFor(() => expect(screen.getByTestId("source-editor")).toBeTruthy());

    act(() => {
      screen.getAllByRole("tab")[0].click();
    });
    await waitFor(() => expect(screen.getByTestId("query-toolbar")).toBeTruthy());
    expect(screen.queryByTestId("source-editor")).toBeNull();
  });

  test("a second View Source on the same object focuses the open tab AND re-reads it (#1407)", async () => {
    render(<Studio />);
    act(() => sidebarActions().onViewSource?.(ROUTINE));
    await waitFor(() => expect(screen.getByTestId("source-editor")).toBeTruthy());
    expect((screen.getByTestId("source-editor") as HTMLTextAreaElement).value).toBe(DEFINITION);

    act(() => {
      screen.getAllByRole("tab")[0].click();
    });
    // A change by another client between the two activations: the second read answers with
    // DIFFERENT text, and that is the fact this test exists to show on screen rather than
    // merely count.
    const CHANGED_DEFINITION = `${DEFINITION}\n-- changed by another client`;
    sourceAnswer = {
      status: 200,
      body: { ...readableDocument, parts: [{ ...readableDocument.parts[0], text: CHANGED_DEFINITION }] },
    };
    act(() => sidebarActions().onViewSource?.(ROUTINE));
    await waitFor(() =>
      expect((screen.getByTestId("source-editor") as HTMLTextAreaElement).value).toBe(CHANGED_DEFINITION),
    );

    expect(tabNames()).toEqual(["Query 1", "Source: app.order_total(integer)"]);
    // No second tab minted, but a second read DID go out: a change made by another client
    // between the two activations trips neither the stale banner nor a failure, and before
    // this fix the only way to see it was to close the tab and reopen it.
    expect(sourceReads).toHaveLength(2);
  });

  test("three further renders of the shell issue no second read", async () => {
    /*
     * What this pins, and what it does NOT, measured rather than claimed.
     *
     * The shell hands the viewer an `onChange` built with `useCallback`, because the viewer's
     * read effect lists it among its dependencies and a fresh identity every render re-runs
     * that effect. MEASURED: dropping the `useCallback` and handing over a fresh closure every
     * render leaves this file at 14 pass 0 fail, because the guard that actually stops a
     * second read is the viewer's own address ref, which returns early when the effect re-runs
     * against an address it has already asked for. So the memo is defence in depth and this
     * test cannot tell it from a fresh closure; what it does pin is the property a reader
     * would notice, that re-rendering the shell does not hammer the route.
     */
    const { rerender } = render(<Studio />);
    act(() => sidebarActions().onViewSource?.(ROUTINE));
    await waitFor(() => expect(screen.getByTestId("source-editor")).toBeTruthy());

    rerender(<Studio />);
    rerender(<Studio />);
    rerender(<Studio />);
    await waitFor(() => expect(screen.getByTestId("source-editor")).toBeTruthy());
    expect(sourceReads).toHaveLength(1);
  });

  test("two different objects get two tabs, each reading its own address", async () => {
    render(<Studio />);
    act(() => sidebarActions().onViewSource?.(ROUTINE));
    await waitFor(() => expect(sourceReads).toHaveLength(1));
    sourceAnswer = {
      status: 200,
      body: {
        path: ["app", "order_summary"],
        kind: "view",
        parts: [
          {
            id: "definition",
            label: "View",
            text: "CREATE VIEW app.order_summary AS SELECT 1;",
            language: "sql",
            form: "complete",
            origin: "regenerated",
          },
        ],
      },
    };
    act(() => sidebarActions().onViewSource?.({ path: ["app", "order_summary"], name: "order_summary", kind: "view" }));

    await waitFor(() => expect(tabNames()).toHaveLength(3));
    await waitFor(() =>
      expect((screen.getByTestId("source-editor") as HTMLTextAreaElement).value).toContain("order_summary"),
    );
    expect(sourceReads.map((read) => read.kind)).toEqual(["function", "view"]);

    // Back to the FIRST Source tab, which still holds its own definition. This is the half a
    // count cannot see: a patch handler that wrote to every Source tab rather than to the one
    // that asked would have put the view's text under the function's name here, which is one
    // object's definition attributed to another - the failure this whole phase exists around -
    // and every count and length assertion above would still pass.
    act(() => {
      screen.getAllByRole("tab")[1].click();
    });
    await waitFor(() => expect((screen.getByTestId("source-editor") as HTMLTextAreaElement).value).toBe(DEFINITION));
    expect(sourceReads).toHaveLength(2);
  });

  test("a refused read draws the route's own sentence and NO editor to type into", async () => {
    // The rule this whole phase exists for, at the seam that could break it: an unreadable
    // source must never open an empty editor, because an empty editor reads as "there is no
    // source" and a reader who types over it deletes the object. The viewer refuses that
    // shape; what is asserted here is that this shell hands it the failure rather than
    // inventing a second way into the editor that skips its checks.
    sourceAnswer = { status: 400, body: { error: "This engine cannot read a definition for that kind." } };
    render(<Studio />);
    act(() => sidebarActions().onViewSource?.(ROUTINE));

    await waitFor(() => expect(screen.getByText("This engine cannot read a definition for that kind.")).toBeTruthy());
    expect(screen.queryByTestId("source-editor")).toBeNull();
    expect(screen.queryByTestId("query-editor")).toBeNull();
  });
});

/**
 * Every OTHER way to run a statement, while the tab on screen is a definition (#789 Phase 2,
 * round 1 finding 1).
 *
 * The editor pane branches, so a Source tab draws no Run button. Three entry points are
 * outside that pane and every one of them addressed `currentTab` and stayed live over a
 * Source tab: the command palette's "Run Query", its two query loaders, and the mobile
 * header's RUN. MEASURED before the gate existed: `updateCurrentTab({ query })` leaves a
 * Source tab a Source tab, so the pane still showed the read-only definition while the tab
 * held a statement nothing on screen displayed, and Run then executed it. With no statement
 * loaded the same Run executed the empty string, because `use-query-execution` has no
 * empty-query guard and `queryEditorRef.current` is null while the editor is unmounted.
 *
 * Every test here writes its CONTROL on the ordinary tab first, so a gate that simply broke
 * the entry point for everyone could not pass.
 */
describe("a Source tab restored on a connection held for billed compute", () => {
  const realNodeEnv = process.env.NODE_ENV;

  /** The page reload's state: this Source tab persisted as the active one, restored on mount. */
  function persistSourceTab(): void {
    localStorage.setItem(
      `libredb_workspace_tabs_v1:${pgConn.id}`,
      JSON.stringify({
        activeTabId: "src-1",
        tabs: [
          { id: "q-1", name: "Query 1", query: "", type: "sql" },
          {
            id: "src-1",
            name: "Source: app.order_total(integer)",
            query: "",
            type: "sql",
            source: { path: ROUTINE.path, kind: "function" },
          },
        ],
      }),
    );
  }

  beforeEach(() => {
    // The tab manager restores tabs only outside tests; the restore is the subject here.
    (process.env as Record<string, string | undefined>).NODE_ENV = "development";
    persistSourceTab();
  });

  afterEach(() => {
    (process.env as Record<string, string | undefined>).NODE_ENV = realNodeEnv;
  });

  test("reads nothing until the person asks, then reads once and marks the connection used", async () => {
    capabilitiesOverride = { objectKinds: KINDS, resumesBilledCompute: true };
    buildMetadata();
    connectionManagerAnswer.activeAwaitsUse = true;
    const { rerender } = render(<Studio />);

    await waitFor(() => expect(screen.getByTestId("object-source-held")).toBeTruthy());
    expect(screen.getByTestId("object-source-held").textContent).toContain(SOURCE_BILLED_COMPUTE_HOLD);
    expect(tabNames()).toEqual(["Query 1", "Source: app.order_total(integer)"]);
    await afterPreviewRuns();
    expect(sourceReads).toEqual([]);
    expect(screen.queryByTestId("object-source-loading")).toBeNull();

    fireEvent.click(screen.getByTestId("object-source-held-read"));
    expect(connectionManagerAnswer.markActiveUsed).toHaveBeenCalledTimes(1);
    // The manager answers the use by lifting the hold, which is a new render of the shell.
    connectionManagerAnswer.activeAwaitsUse = false;
    rerender(<Studio />);
    await waitFor(() => expect(screen.getByTestId("source-editor")).toBeTruthy());
    expect(sourceReads).toEqual([{ path: ["app", "order_total(integer)"], kind: "function" }]);
  });

  test("a restored connection whose requests bill nothing reads the tab at once", async () => {
    connectionManagerAnswer.activeAwaitsUse = true;
    render(<Studio />);
    await waitFor(() => expect(screen.getByTestId("source-editor")).toBeTruthy());
    expect(screen.queryByTestId("object-source-held")).toBeNull();
    expect(sourceReads).toEqual([{ path: ["app", "order_total(integer)"], kind: "function" }]);
  });
});

describe("no statement runs while the tab on screen is a definition", () => {
  /** One captured prop, called the way its own component calls it. */
  function fire(props: Record<string, unknown>, name: string, argument?: string): void {
    act(() => (props[name] as (value?: string) => void)(argument));
  }

  async function openSourceTab(): Promise<void> {
    act(() => sidebarActions().onViewSource?.(ROUTINE));
    await waitFor(() => expect(screen.getByTestId("source-editor")).toBeTruthy());
  }

  test("the palette's Run Query executes on a query tab and does nothing on a Source tab", async () => {
    render(<Studio />);
    fire(capturedPaletteProps, "onExecuteQuery");
    expect(mockExecuteQuery).toHaveBeenCalledTimes(1);

    await openSourceTab();
    fire(capturedPaletteProps, "onExecuteQuery");
    expect(mockExecuteQuery).toHaveBeenCalledTimes(1);

    // And the pane is untouched by the attempt: still the definition, still no query editor.
    expect((screen.getByTestId("source-editor") as HTMLTextAreaElement).value).toBe(DEFINITION);
    expect(screen.queryByTestId("query-editor")).toBeNull();
  });

  test("the palette's saved and history loaders write into a query tab and never into a Source tab", async () => {
    render(<Studio />);
    // The control, on the ordinary tab: both loaders reach the editor.
    fire(capturedPaletteProps, "onLoadSavedQuery", "SELECT 1;");
    await waitFor(() => expect(screen.getByTestId("query-editor").getAttribute("data-value")).toBe("SELECT 1;"));
    fire(capturedPaletteProps, "onLoadHistoryQuery", "SELECT 2;");
    await waitFor(() => expect(screen.getByTestId("query-editor").getAttribute("data-value")).toBe("SELECT 2;"));

    await openSourceTab();
    fire(capturedPaletteProps, "onLoadSavedQuery", "DROP TABLE app.orders;");
    fire(capturedPaletteProps, "onLoadHistoryQuery", "DROP TABLE app.customers;");

    /*
     * `query` is the active tab's query, which is the only place a reader of this suite can
     * see what a Source tab is holding: the pane deliberately does not display it. An empty
     * string here is the statement never arriving, which is the half that makes the Run
     * assertion below more than a statement about Run.
     */
    expect(activeQuery()).toBe("");
    fire(capturedPaletteProps, "onExecuteQuery");
    expect(mockExecuteQuery).not.toHaveBeenCalled();
    expect((screen.getByTestId("source-editor") as HTMLTextAreaElement).value).toBe(DEFINITION);
  });

  test("the mobile header's RUN executes on a query tab and does nothing on a Source tab", async () => {
    render(<Studio />);
    fire(capturedMobileHeaderProps, "onExecuteQuery");
    expect(mockExecuteQuery).toHaveBeenCalledTimes(1);
    // EXPLAIN is the same execution by another name, and the same header draws it.
    fire(capturedMobileHeaderProps, "onExplain");
    expect(mockExecuteQuery).toHaveBeenCalledTimes(2);

    await openSourceTab();
    fire(capturedMobileHeaderProps, "onExecuteQuery");
    fire(capturedMobileHeaderProps, "onExplain");
    expect(mockExecuteQuery).toHaveBeenCalledTimes(2);
  });

  test("the bottom panel's history and saved loaders write into a query tab and never into a Source tab", async () => {
    /*
     * The plainest desktop gesture in this whole class, and the one the editor pane's branch
     * cannot cover: `BottomPanel` is rendered OUTSIDE it, and `BottomPanel.tsx` wires this one
     * prop to `QueryHistory`'s and `SavedQueries`' `onSelectQuery`. So a reader with a Source
     * tab on screen who opens History in the bottom panel and clicks a past query wrote that
     * statement onto a tab that displays nothing, and the tab persistence then stored it.
     */
    render(<Studio />);
    // The control, on the ordinary tab: the loader reaches the editor.
    fire(capturedBottomPanelProps, "onLoadQuery", "SELECT 4;");
    await waitFor(() => expect(screen.getByTestId("query-editor").getAttribute("data-value")).toBe("SELECT 4;"));

    await openSourceTab();
    fire(capturedBottomPanelProps, "onLoadQuery", "DROP TABLE app.orders;");

    expect(activeQuery()).toBe("");
    expect((screen.getByTestId("source-editor") as HTMLTextAreaElement).value).toBe(DEFINITION);
    expect(screen.queryByTestId("query-editor")).toBeNull();
  });

  test("a migration opened from Schema Diff adds one active query tab and runs nothing (#3592)", async () => {
    // From a Source tab too: the migration gets a tab of its own, so the definition on screen is not written over.
    render(<Studio />);
    await openSourceTab();
    fire(capturedBottomPanelProps, "onOpenMigrationInEditor", "DROP TABLE app.orders;");

    await waitFor(() =>
      expect(screen.getByTestId("query-editor").getAttribute("data-value")).toBe("DROP TABLE app.orders;"),
    );
    expect(screen.getAllByRole("tab")).toHaveLength(3);
    expect(mockExecuteQuery).not.toHaveBeenCalled();
  });

  test("a query of the agent opens in a tab of its own, over a query tab and over a Source tab, changes neither and is not run", async () => {
    agentCapabilityAnswer = true;
    render(<Studio />);
    fire(capturedPaletteProps, "onLoadSavedQuery", "SELECT typed;");
    await waitFor(() => expect(screen.getByTestId("query-editor").getAttribute("data-value")).toBe("SELECT typed;"));

    act(() => openFromAgent("SELECT 5;"));
    await waitFor(() => expect(screen.getByTestId("query-editor").getAttribute("data-value")).toBe("SELECT 5;"));
    expect(tabNames()).toEqual(["Query 1", "Query 2"]);

    await openSourceTab();
    const sourceTabName = tabNames()[2];
    act(() => openFromAgent("SELECT 6;"));
    await waitFor(() => expect(screen.getByTestId("query-editor").getAttribute("data-value")).toBe("SELECT 6;"));
    expect(tabNames()).toEqual(["Query 1", "Query 2", sourceTabName, "Query 4"]);

    act(() => screen.getAllByRole("tab")[2].click());
    await waitFor(() => expect((screen.getByTestId("source-editor") as HTMLTextAreaElement).value).toBe(DEFINITION));
    act(() => screen.getAllByRole("tab")[0].click());
    await waitFor(() => expect(screen.getByTestId("query-editor").getAttribute("data-value")).toBe("SELECT typed;"));
    expect(mockExecuteQuery).not.toHaveBeenCalled();
  });

  test("switching back to the query tab makes every one of them live again", async () => {
    // The gate is on the ACTIVE TAB and not on the session: a shell that latched would take
    // the Run button away for the rest of the session and no assertion above would notice.
    render(<Studio />);
    await openSourceTab();
    act(() => {
      screen.getAllByRole("tab")[0].click();
    });
    await waitFor(() => expect(screen.getByTestId("query-toolbar")).toBeTruthy());

    fire(capturedPaletteProps, "onLoadSavedQuery", "SELECT 3;");
    await waitFor(() => expect(screen.getByTestId("query-editor").getAttribute("data-value")).toBe("SELECT 3;"));
    fire(capturedBottomPanelProps, "onLoadQuery", "SELECT 4;");
    await waitFor(() => expect(screen.getByTestId("query-editor").getAttribute("data-value")).toBe("SELECT 4;"));
    fire(capturedPaletteProps, "onExecuteQuery");
    fire(capturedMobileHeaderProps, "onExecuteQuery");
    expect(mockExecuteQuery).toHaveBeenCalledTimes(2);
  });
});

/**
 * The tab STRIP's keyboard, over a Source tab whose id is derived from the object's address.
 */
describe("the tab strip's arrow keys work over a Source tab", () => {
  test("an object whose name carries a double quote still hands the strip a usable id", async () => {
    /*
     * `StudioTabBar.activateTabAt` moves focus with
     * `querySelector('[role="tab"][data-tab-id="<id>"]')`, so a tab id carrying a double
     * quote or a backslash is not a wrong selector, it is an INVALID one: `querySelector`
     * throws a SyntaxError and the arrow key takes the whole strip down. Tab ids used to be
     * random, and a Source tab's id is now derived from its address, so an object name is
     * suddenly inside that selector. Oracle quotes reserved-word routine names, which is the
     * measured case standing ruling 2 already records (`"char"(integer)`).
     */
    render(<Studio />);
    act(() => sidebarActions().onViewSource?.({ path: ["app", '"char"(integer)'], name: "char", kind: "function" }));
    await waitFor(() => expect(screen.getAllByRole("tab")).toHaveLength(2));

    const [query, source] = screen.getAllByRole("tab");
    act(() => {
      query.focus();
      fireEvent.keyDown(query, { key: "ArrowLeft" });
    });

    // ArrowLeft from the first tab wraps onto the LAST, which is the Source tab: the id being
    // moved to is the one that goes into the selector, so this is the direction that reaches
    // it. Measured in this environment: happy-dom's `querySelector` throws a DOMException on
    // an invalid selector exactly as a browser does.
    expect(document.activeElement).toBe(source);
    expect(source.getAttribute("aria-selected")).toBe("true");
  });
});

/**
 * The kind's LABEL, which comes from the declaration and falls back to the id.
 */
describe("the pane captions a Source tab with the kind's own word", () => {
  test("the declaration's label is what is shown", async () => {
    render(<Studio />);
    act(() => sidebarActions().onViewSource?.(ROUTINE));
    await waitFor(() => expect(screen.getByTestId("object-source-kind").textContent).toBe("Function"));
  });

  test("a kind the declaration does not carry falls back to the kind id, never to a blank", async () => {
    // The row menu cannot produce this row, and a persisted tab can: a workspace restored
    // against a provider whose declaration has since lost the kind, or a connection edited to
    // a different engine, reaches the pane with a kind nothing declares. A blank caption over
    // a definition is the one thing this surface refuses to draw.
    render(<Studio />);
    act(() =>
      sidebarActions().onViewSource?.({ path: ["app", "mystery"], name: "mystery", kind: "materialized-view" }),
    );
    await waitFor(() => expect(screen.getByTestId("object-source-kind").textContent).toBe("materialized-view"));
  });

  test("before the metadata read answers, the caption is the kind id rather than a crash", async () => {
    // `metadata` is null until the provider answers, and a restored Source tab mounts the
    // pane before then. Reading `metadata.capabilities` here without the null arm throws.
    metadataAnswer = { metadata: null };
    render(<Studio />);
    act(() => sidebarActions().onViewSource?.(ROUTINE));
    await waitFor(() => expect(screen.getByTestId("object-source-kind").textContent).toBe("function"));
  });
});

/**
 * The ACTIVATION split, which is one gesture and one behaviour per row.
 *
 * A relation keeps opening its data preview, because that is what a click on a table has
 * always done and taking it away to show text would be a regression a reader did not ask for.
 * A non-relation that declares source opens its Source tab, because the alternative is the
 * state Phase 1 left every routine in: a row that does nothing at all on click, Enter or
 * Space. A relation that ALSO has source keeps the preview and reaches its source through the
 * menu; two behaviours on one row is worse than one behaviour per row.
 */
describe("activation splits by what the row IS", () => {
  test("a routine that declares source opens its Source tab", async () => {
    render(<Studio />);
    act(() => activate(ROUTINE));
    await waitFor(() => expect(tabNames()).toEqual(["Query 1", "Source: app.order_total(integer)"]));
    expect(mockExecuteQuery).not.toHaveBeenCalled();
  });

  test("a relation keeps opening and running its data preview, source or no source", async () => {
    render(<Studio />);
    act(() => activate(TABLE));
    await waitFor(() => expect(tabNames()).toEqual(["Query 1", "orders"]));

    // The view is the case that decides the split: it is a relation AND it declares source.
    act(() => activate({ path: ["app", "order_summary"], name: "order_summary", kind: "view" }));
    await waitFor(() => expect(tabNames()).toEqual(["Query 1", "orders", "order_summary"]));
    // Neither opened a Source tab, and neither read the source route.
    expect(sourceReads).toEqual([]);

    /*
     * And both RAN, each on the tab it opened: the half of this test's name nothing asserted.
     *
     * MEASURED before the wait existed: these two runs were still pending when this test ended,
     * and with this file pinned to one core beside three, six or ten busy loops they fired inside
     * the key browser's "nothing runs" below, which failed 39 runs in 40. The wait is what keeps
     * them this test's.
     */
    await afterPreviewRuns();
    const [, ordersTab, viewTab] = screen.getAllByRole("tab").map((tab) => tab.getAttribute("data-tab-id"));
    expect(mockExecuteQuery).toHaveBeenCalledTimes(2);
    expect(mockExecuteQuery).toHaveBeenNthCalledWith(1, "SELECT * FROM app.orders;", ordersTab, false, {
      limit: PREVIEW_PAGE_SIZE,
    });
    expect(mockExecuteQuery).toHaveBeenNthCalledWith(2, "SELECT * FROM app.order_summary;", viewTab, false, {
      limit: PREVIEW_PAGE_SIZE,
    });
  });

  test("a kind with neither a data preview nor a source still does nothing", async () => {
    render(<Studio />);
    act(() => activate({ path: ["app", "order_seq"], name: "order_seq", kind: "sequence" }));
    expect(tabNames()).toEqual(["Query 1"]);
    expect(sourceReads).toEqual([]);
  });

  test("a kind the provider never declared does nothing either", async () => {
    render(<Studio />);
    act(() => activate({ path: ["app", "mystery"], name: "mystery", kind: "not-declared" }));
    expect(tabNames()).toEqual(["Query 1"]);
    expect(sourceReads).toEqual([]);
  });
});

/**
 * Keys-panel activation on an engine that declares a key kind (spec 4.6).
 *
 * What is real here is what `tests/components/Studio.test.tsx` stubs: the tab manager, the pane and the
 * source route. The key's tab is the declared kind's Source tab, addressed by the key alone, and
 * nothing runs; and it is refused while an apply is in flight, as every gesture that opens a tab is
 * (D82, the last describe of this file).
 */
const KEY_KIND = {
  id: "key",
  role: "config",
  label: "Key",
  labelPlural: "Keys",
  enumeratedBy: "key-browser",
  hasSource: true,
  sourceLanguage: "json",
};
const ETCD_SCAN = {
  defaultCount: 500,
  maxCount: 1000,
  separator: "/",
  cursor: "opaque",
  pattern: "prefix",
  totalScope: "walk",
};
const KEY_DOCUMENT = {
  path: ["/app/cfg"],
  kind: "key",
  parts: [
    { id: "value", label: "Value", text: '{"mode":"on"}', language: "json", form: "complete", origin: "rendered" },
  ],
};

/** A key activated in the key browser, as the sidebar hands it to this shell. */
function openKey(key: string): void {
  (capturedSidebarProps.onOpenKey as (key: string, type: string | null, database: number | null) => void)(
    key,
    null,
    null,
  );
}

describe("a key activated in the key browser on an engine whose package writes its requests", () => {
  test("asks the shell's route for the key's text and the tree's, the first saying the path names one key", async () => {
    const dialect = plantedEditorEngine({ requests: { table: () => null, select: () => null } }).engine.client.editor
      .dialect;
    const catalog = craftedCatalog(defaultClientCatalog(), (crafted) => {
      engineIn(crafted, "postgres").client.editor.dialect = dialect as never;
    });
    capabilitiesOverride = { objectKinds: KINDS, keyScan: ETCD_SCAN };
    buildMetadata();
    render(<Studio />, { catalog });

    act(() => openKey("cache:*"));
    await waitFor(() => expect(requestBodies).toHaveLength(2));
    expect(requestBodies.map(({ form, path, namesKey }) => ({ form, path, namesKey }))).toEqual([
      { form: "table", path: ["cache:*"], namesKey: true },
      { form: "table", path: ["cache:*"], namesKey: undefined },
    ]);
    expect(Object.hasOwn(requestBodies[1] ?? {}, "namesKey")).toBe(false);
  });
});

describe("a row action on an engine whose package writes its requests", () => {
  test("a package engine's row action from the tree posts its request and opens the text the server wrote", async () => {
    /*
     * The connection's engine is given the dialect row of a planted package engine that names request functions, so
     * the tab manager asks this shell's route for the row action's request; the route's answer is held until handed.
     */
    const dialect = plantedEditorEngine({ requests: { table: () => null, select: () => null } }).engine.client.editor
      .dialect;
    const catalog = craftedCatalog(defaultClientCatalog(), (crafted) => {
      engineIn(crafted, "postgres").client.editor.dialect = dialect as never;
    });
    capabilitiesOverride = {
      objectKinds: KINDS,
      rowActions: [{ id: "inspect", label: "Inspect", kinds: ["sequence"] }],
    };
    buildMetadata();
    mockToastError.mockClear();
    render(<Studio />, { catalog });
    const sequence: DatabaseObject = { path: ["app", "order_seq"], name: "order_seq", kind: "sequence" };
    const text = `inspect ${crypto.randomUUID()}`;

    act(() => sidebarActions().onRowAction?.(sequence, "inspect"));
    await waitFor(() => expect(requestBodies).toHaveLength(1));
    const [body] = requestBodies;
    expect({ form: body?.form, path: body?.path, action: body?.action, kind: body?.kind }).toEqual({
      form: "rowAction",
      path: ["app", "order_seq"],
      action: "inspect",
      kind: "sequence",
    });
    expect(["columns", "namesKey", "readRanges", "readOnly"].filter((key) => Object.hasOwn(body ?? {}, key))).toEqual(
      [],
    );
    expect(tabNames()).toEqual(["Query 1"]);

    await act(async () => {
      releaseRequest?.(text);
      await Promise.resolve();
    });
    await waitFor(() => expect(tabNames()).toEqual(["Query 1", "Inspect: order_seq"]));
    await waitFor(() => expect(mockExecuteQuery).toHaveBeenCalled());
    expect((mockExecuteQuery.mock.calls[0] as unknown[])[0]).toBe(text);
    expect(mockToastError).not.toHaveBeenCalled();
  });
});

describe("a tree click on an engine whose package writes its requests", () => {
  test("posts the click's request to the shell's route and runs the text the server wrote in a new tab", async () => {
    const dialect = plantedEditorEngine({ requests: { table: () => null, select: () => null } }).engine.client.editor
      .dialect;
    const catalog = craftedCatalog(defaultClientCatalog(), (crafted) => {
      engineIn(crafted, "postgres").client.editor.dialect = dialect as never;
    });
    capabilitiesOverride = { objectKinds: KINDS };
    buildMetadata();
    mockToastError.mockClear();
    render(<Studio />, { catalog });
    const text = `walk ${crypto.randomUUID()}`;

    act(() => activate(TABLE));
    await waitFor(() => expect(requestBodies).toHaveLength(1));
    expect({ form: requestBodies[0]?.form, path: requestBodies[0]?.path }).toEqual({
      form: "table",
      path: ["app", "orders"],
    });
    expect(tabNames()).toEqual(["Query 1"]);

    await act(async () => {
      releaseRequest?.(text);
      await Promise.resolve();
    });
    await waitFor(() => expect(tabNames()).toHaveLength(2));
    await waitFor(() => expect(mockExecuteQuery).toHaveBeenCalled());
    expect((mockExecuteQuery.mock.calls[0] as unknown[])[0]).toBe(text);
    expect(mockToastError).not.toHaveBeenCalled();
  });
});

describe("a key activated in the key browser opens its Source tab", () => {
  beforeEach(() => {
    capabilitiesOverride = { objectKinds: [...KINDS, KEY_KIND], keyScan: ETCD_SCAN };
    buildMetadata();
    sourceAnswer = { status: 200, body: KEY_DOCUMENT };
  });

  test("the key's value is read into a Source tab named after it, and nothing runs", async () => {
    render(<Studio />);
    act(() => openKey("/app/cfg"));

    await waitFor(() => expect(tabNames()).toEqual(["Query 1", "Source: /app/cfg"]));
    await waitFor(() => expect(sourceReads).toEqual([{ path: ["/app/cfg"], kind: "key" }]));
    await waitFor(() =>
      expect((screen.getByTestId("source-editor") as HTMLTextAreaElement).value).toBe('{"mode":"on"}'),
    );
    expect(mockExecuteQuery).not.toHaveBeenCalled();
  });

  test("a kind that states content offers its download, from the pane and from the panel, and no other does", async () => {
    render(<Studio />);
    act(() => openKey("/app/cfg"));
    await waitFor(() => expect(screen.getByTestId("source-editor")).toBeTruthy());
    expect(screen.queryByTestId("object-source-download")).toBeNull();
    expect(contentAsks).toEqual([]);
    cleanup();

    capabilitiesOverride = { objectKinds: [...KINDS, { ...KEY_KIND, hasContent: true }], keyScan: ETCD_SCAN };
    buildMetadata();
    render(<Studio />);
    act(() => openKey("/app/cfg"));
    fireEvent.click(await screen.findByTestId("object-source-download"));
    await waitFor(() => expect(downloads).toEqual([{ path: ["/app/cfg"], kind: "key", action: "download" }]));
    act(() =>
      (capturedSidebarProps.onDownloadObject as (object: DatabaseObject) => void)({
        path: ["/app/other"],
        kind: "key",
        name: "/app/other",
      }),
    );
    await waitFor(() => expect(downloads).toHaveLength(2));
    expect(downloads[1]).toEqual({ path: ["/app/other"], kind: "key", action: "download" });
    // The page asked once what the object is, and the panel's download asked nothing beside itself.
    expect(contentAsks).toEqual([{ path: ["/app/cfg"], kind: "key", action: "stat" }]);
    // The reader asked for it, so it is their use of the connection, and it opens no tab and runs nothing.
    expect(connectionManagerAnswer.markActiveUsed).toHaveBeenCalledTimes(2);
    expect(tabNames()).toEqual(["Query 1", "Source: /app/cfg"]);
    expect(mockExecuteQuery).not.toHaveBeenCalled();
  });

  test("a kind that takes a file offers to replace the object, and the tab then reads it again", async () => {
    render(<Studio />);
    act(() => openKey("/app/cfg"));
    await waitFor(() => expect(screen.getByTestId("source-editor")).toBeTruthy());
    expect(screen.queryByTestId("object-source-replace")).toBeNull();
    cleanup();

    capabilitiesOverride = {
      objectKinds: [...KINDS, { ...KEY_KIND, takesUpload: { maxBytes: 1024 } }],
      keyScan: ETCD_SCAN,
    };
    buildMetadata();
    sourceReads = [];
    render(<Studio />);
    act(() => openKey("/app/cfg"));
    fireEvent.click(await screen.findByTestId("object-source-replace"));
    expect(connectionManagerAnswer.markActiveUsed).toHaveBeenCalledTimes(1);
    const dialog = await screen.findByRole("dialog", { name: "Replace with a file" });
    expect(dialog.textContent).toContain("Choose the file that takes the place of /app/cfg.");
    fireEvent.change(screen.getByTestId("object-upload-file"), { target: { files: [new File(["{}"], "cfg.json")] } });
    fireEvent.click(screen.getByRole("button", { name: "Upload" }));
    await screen.findByText("Stored, 2 B.");
    expect(uploads.map(({ action, path, kind }) => ({ action, path, kind }))).toEqual([
      { action: "look", path: ["/app/cfg"], kind: "key" },
      { action: "whole", path: undefined, kind: undefined },
    ]);
    await waitFor(() => expect(sourceReads).toHaveLength(2));
    // The panel beside it is told which object it was, so its row says what stands there now.
    expect(capturedSidebarProps.replacedObject).toEqual({
      connectionId: connectionManagerAnswer.activeConnection?.id,
      kind: "key",
      path: ["/app/cfg"],
    });
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    // From the panel the dialog is the same, and the one that asked is told the new object's name.
    const told: string[] = [];
    act(() =>
      (capturedSidebarProps.onUploadObject as (upload: unknown) => void)({
        kind: "key",
        target: { folder: "/app/" },
        onWritten: (name: string) => told.push(name),
      }),
    );
    fireEvent.change(await screen.findByTestId("object-upload-file"), {
      target: { files: [new File(["{}"], "new.json")] },
    });
    fireEvent.click(screen.getByRole("button", { name: "Upload" }));
    await screen.findByText("Stored, 2 B.");
    expect(told).toEqual(["/app/new.json"]);
    // The open tab shows an object that may have changed, and says so rather than reading by itself.
    expect(sourceReads).toHaveLength(2);
    expect(screen.getByTestId("object-source-stale")).toBeTruthy();
    expect(mockExecuteQuery).not.toHaveBeenCalled();
  });

  test("a second activation of the same key focuses its tab AND re-reads it (#1407)", async () => {
    render(<Studio />);
    act(() => openKey("/app/cfg"));
    await waitFor(() => expect(tabNames()).toEqual(["Query 1", "Source: /app/cfg"]));
    await waitFor(() =>
      expect((screen.getByTestId("source-editor") as HTMLTextAreaElement).value).toBe('{"mode":"on"}'),
    );

    // Another client wrote the key between the two activations: the second read answers with a
    // different value, and that is the fact this test exists to show on screen rather than
    // merely count.
    sourceAnswer = {
      status: 200,
      body: { ...KEY_DOCUMENT, parts: [{ ...KEY_DOCUMENT.parts[0], text: '{"mode":"off"}' }] },
    };
    act(() => openKey("/app/cfg"));

    expect(tabNames()).toEqual(["Query 1", "Source: /app/cfg"]);
    await waitFor(() => expect(sourceReads).toHaveLength(2));
    await waitFor(() =>
      expect((screen.getByTestId("source-editor") as HTMLTextAreaElement).value).toBe('{"mode":"off"}'),
    );
  });
});

/**
 * The tab bar's icon ladder.
 *
 * Nothing errors if the Source arm is missing: a Source tab silently takes `FileBraces` and
 * becomes indistinguishable from a MongoDB or a Redis tab in the one place a reader picks a
 * tab from. That is exactly why it is written down and pinned here, in both the rendered
 * shell and the component on its own, where all three arms can be driven at once.
 */
describe("the tab bar tells a Source tab apart", () => {
  test("the Source tab the shell opened carries the source icon, and the query tab does not", async () => {
    render(<Studio />);
    act(() => sidebarActions().onViewSource?.(ROUTINE));
    await waitFor(() => expect(screen.getAllByRole("tab")).toHaveLength(2));

    const [query, source] = screen.getAllByRole("tab");
    expect(source.querySelector("svg.lucide-file-code")).not.toBeNull();
    expect(query.querySelector("svg.lucide-hash")).not.toBeNull();
  });

  test("all three arms, driven at once: source, sql, and every other dialect", () => {
    const base: StudioTabSummary = { id: "t", name: "n", type: "sql", isSource: false, dirty: false };
    render(
      <StudioTabBar
        tabs={[
          { ...base, id: "sql", name: "A query" },
          { ...base, id: "json", name: "A document query", type: "mongodb" },
          { ...base, id: "src", name: "Source: app.f", isSource: true },
          // A Source tab whose dialect is NOT sql: the first arm has to win over the second,
          // or a Redis or MongoDB connection's Source tab takes the document icon.
          {
            ...base,
            id: "src-json",
            name: "Source: db.view",
            type: "mongodb",
            isSource: true,
          },
        ]}
        activeTabId="sql"
        editingTabId={null}
        editingTabName=""
        onSetActiveTabId={() => {}}
        onSetEditingTabId={() => {}}
        onSetEditingTabName={() => {}}
        onSetTabs={() => {}}
        onCloseTab={() => {}}
        onAddTab={() => {}}
      />,
    );

    const icons = screen.getAllByRole("tab").map((tab) => iconOf(tab));
    expect(icons).toEqual(["lucide-hash", "lucide-file-braces", "lucide-file-code", "lucide-file-code"]);
  });

  test("the ladder is the same one the rename input draws, so the icon does not change under a rename", () => {
    const base: StudioTabSummary = { id: "t", name: "n", type: "sql", isSource: false, dirty: false };
    render(
      <StudioTabBar
        tabs={[{ ...base, id: "src", name: "Source: app.f", isSource: true }]}
        activeTabId="src"
        editingTabId="src"
        editingTabName="Source: app.f"
        onSetActiveTabId={() => {}}
        onSetEditingTabId={() => {}}
        onSetEditingTabName={() => {}}
        onSetTabs={() => {}}
        onCloseTab={() => {}}
        onAddTab={() => {}}
      />,
    );
    const row = screen.getByRole("textbox").parentElement as HTMLElement;
    expect(iconOf(row)).toBe("lucide-file-code");
  });
});

/**
 * The APPLY, wired into the standalone shell (#789 Phase 3, discussion #778).
 *
 * MEASURED before this task existed: the Source pane NEVER re-reads after a change made
 * elsewhere in the same app. A new body was applied to `p3probe.order_total` through
 * `POST /api/db/query` while its Source tab was open, and the tab kept showing the old text with
 * no stale banner. This shell's `objectRefreshToken` is a counter it increments for what IT ran,
 * and a raw query is not one of them, so the pane had nothing to notice.
 *
 * What is REAL here: the pane, the preview dialog, `httpSourceApplier`, `useTabManager` and the
 * tab strip. `globalThis.fetch` answers the two edit routes, so the apply is a round trip through
 * the shipped applier rather than an injected double, which is the half `ObjectSourceView`'s own
 * suite cannot reach: it hands the pane an applier object and never the URL.
 */
const EDITABLE_PART = { ...readableDocument.parts[0], edit: { offered: true } };
const EDITABLE_DOCUMENT = { ...readableDocument, parts: [EDITABLE_PART] };

const OTHER_VIEW = {
  path: ["app", "order_summary"],
  kind: "view",
  parts: [
    {
      id: "definition",
      label: "View",
      text: "CREATE VIEW app.order_summary AS SELECT 1;",
      language: "sql",
      form: "complete",
      origin: "regenerated",
    },
  ],
};

/** The kind list WITHOUT the shell-side declaration, which is what a real `provider-meta` sends. */
const WITHOUT_EDIT_DECLARATION = KINDS;
/** The same list with the function kind declared editable, for the negative half's control. */
const WITH_EDIT_DECLARATION = KINDS.map((kind) =>
  kind.id === "function" ? { ...kind, acceptsSourceEdits: true } : kind,
);

/**
 * The active tab's query, read off the Save dialog's `defaultQuery`: the shell hands that
 * prop the active tab's query on every render, and it is a prop the product already has, so
 * reading it adds no seam. The panel is no longer handed the statement outside the explain
 * view (X5), and the mobile header no longer receives it at all.
 */
function activeQuery(): string {
  if (savedDefaultQuery === undefined) throw new Error("the Save dialog was never rendered");
  return savedDefaultQuery;
}

/** The states the addressed Source tab's `source` passed through, in viewer-render order. */
function statesForPath(path: readonly string[]): Array<{ document: unknown; failure: unknown; readAtToken: unknown }> {
  return sourceViewStates
    .filter((entry) => JSON.stringify(entry.path) === JSON.stringify(path))
    .map(({ document, failure, readAtToken }) => ({ document, failure, readAtToken }));
}

async function click(testId: string): Promise<void> {
  await act(async () => {
    (screen.getByTestId(testId) as HTMLElement).click();
    await Promise.resolve();
  });
}

/** Open the function's Source tab and wait for the definition to be on screen. */
async function openFunctionTab(): Promise<void> {
  act(() => sidebarActions().onViewSource?.(ROUTINE));
  await waitFor(() => expect(screen.getByTestId("source-editor")).toBeTruthy());
}

/**
 * Edit, Preview, confirm. Every step is the gesture a reader makes, in that order.
 *
 * The last poll asks `=== null` instead of asserting `toBeNull()` on the node, and so does every
 * other absence poll in this file. On a FAILING poll bun pretty-prints the received value, and
 * for a happy-dom node that means walking its whole object graph: 301 ms for a 260-node subtree,
 * measured. Four such polls and waitFor's 5 s budget is gone, so a briefly busy machine fails a
 * test whose subject is fine. The boolean costs 0 ms and asserts the same removal.
 */
async function applySuccessfully(): Promise<void> {
  await click("object-source-edit");
  await waitFor(() => expect(screen.getByTestId("object-source-preview")).toBeTruthy());
  await click("object-source-preview");
  await waitFor(() => expect(screen.getByTestId("object-source-apply-confirm")).toBeTruthy());
  await click("object-source-apply-confirm");
  await waitFor(() => expect(screen.queryByTestId("object-source-apply-dialog") === null).toBe(true));
}

describe("a successful apply in the standalone shell", () => {
  test("moves the catalog token, clears THIS tab and drops the draft, in ONE commit", async () => {
    /*
     * The order is safe and it is TRACED rather than asserted: both writes batch into ONE commit,
     * so the viewer re-renders with `refreshToken = n+1` and `document === undefined`;
     * `needsRead` in `ObjectSourceView` becomes true; the address was removed from `asked.current`
     * when the previous read landed; so the effect issues a fresh read with `tokenAtRead = n+1`
     * and the landed read writes `readAtToken = n+1`, which EQUALS `refreshToken`.
     *
     * WHAT THIS ASSERTS AND WHY IT IS NOT THE BRIEF'S `patchesFor`. The clear is a write this
     * shell makes onto its own tab through the same callback the pane holds, so there is no
     * boundary a test can watch a PATCH cross without a seam the product does not have. The tab's
     * STATE is watchable, through `currentTab`, and the clear's whole content is the state it
     * produces. Non-vacuity is the reason the two indices are separate assertions: the tab's
     * source state is ALSO all-undefined before the first read has landed, so an assertion that
     * merely found a cleared state would pass over a shell that cleared nothing.
     */
    sourceAnswer = { status: 200, body: EDITABLE_DOCUMENT };
    render(<Studio />);
    await openFunctionTab();

    // The second Source tab, read at token 0, so it is a real other tab and not a hypothetical.
    sourceAnswer = { status: 200, body: OTHER_VIEW };
    act(() => sidebarActions().onViewSource?.({ path: ["app", "order_summary"], name: "order_summary", kind: "view" }));
    await waitFor(() => expect(sourceReads).toHaveLength(2));
    await waitFor(() =>
      expect((screen.getByTestId("source-editor") as HTMLTextAreaElement).value).toContain("order_summary"),
    );

    act(() => {
      screen.getAllByRole("tab")[1].click();
    });
    await waitFor(() => expect((screen.getByTestId("source-editor") as HTMLTextAreaElement).value).toBe(DEFINITION));

    sourceAnswer = { status: 200, body: EDITABLE_DOCUMENT };
    await applySuccessfully();

    // The clear landed on the tab, AFTER that tab had a document in hand.
    const states = statesForPath([...ROUTINE.path]);
    const held = states.findIndex((state) => state.document !== undefined && state.readAtToken !== undefined);
    expect(held).toBeGreaterThanOrEqual(0);
    const cleared = states.findIndex(
      (state, index) =>
        index > held && state.document === undefined && state.failure === undefined && state.readAtToken === undefined,
    );
    expect(cleared).toBeGreaterThan(held);

    // The token moved, so the pane re-read: a third read for the SAME address.
    await waitFor(() => expect(sourceReads).toHaveLength(3));
    expect(sourceReads[2]).toEqual({ path: [...ROUTINE.path], kind: "function" });
    await waitFor(() => expect((screen.getByTestId("source-editor") as HTMLTextAreaElement).value).toBe(DEFINITION));

    /*
     * The tab that applied is NOT marked stale while every OTHER open Source tab is, which is the
     * honest split: the tab that applied knows exactly what happened, the others know only that
     * something did.
     */
    expect(screen.queryByTestId("object-source-stale")).toBeNull();

    act(() => {
      screen.getAllByRole("tab")[2].click();
    });
    await waitFor(() => expect(screen.getByTestId("object-source-stale")).toBeTruthy());
  });

  test("the pane falls to its loading state for one round trip and SAYS so", async () => {
    // The region the reader was looking at is replaced, so the loading line plus a success toast
    // carry the fact. The re-read is held in flight here, which is the only way the loading state
    // is observable at all: with a route that answers at once it is one render wide.
    sourceAnswer = { status: 200, body: EDITABLE_DOCUMENT };
    render(<Studio />);
    await openFunctionTab();

    sourceHangs = true;
    await applySuccessfully();

    await waitFor(() => expect(screen.getByTestId("object-source-loading")).toBeTruthy());
    expect(screen.getByTestId("object-source-loading").textContent).toContain("Reading the definition...");
    expect(mockToast).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Applied. Reading the definition again." }),
    );
  });

  test("the apply goes out over THIS application's own two routes, with the plan it was given", async () => {
    // What the pane's own suite cannot see: it is handed an applier object and never a URL, so
    // the standalone shell is the only place the wiring of `httpSourceApplier` to the mount is
    // observable. Both bodies are asserted, because a build that reached the route and an apply
    // that did not is a preview nothing can act on.
    sourceAnswer = { status: 200, body: EDITABLE_DOCUMENT };
    render(<Studio />);
    await openFunctionTab();
    await applySuccessfully();

    expect(editRequests.map((request) => request.url)).toEqual([
      "/api/db/objects/edit-plan",
      "/api/db/objects/edit-apply",
    ]);
    expect(editRequests[0].body).toMatchObject({
      path: [...ROUTINE.path],
      kind: "function",
      partId: "definition",
      text: DEFINITION,
    });
    expect(editRequests[1].body).toMatchObject({ plan: PLAN, planToken: "token-1", acknowledged: [] });
  });

  test("an apply that FAILED moves nothing: no token, no clear, no re-read", async () => {
    /*
     * The control for the three assertions above, over the population the shell must not act on.
     * `onApplied` is called by the pane only for an outcome in `APPLIED_OUTCOMES`, so a shell that
     * moved the token on every dialog close would throw away a definition the reader is still
     * looking at and send them round a read they did not need.
     */
    sourceAnswer = { status: 200, body: EDITABLE_DOCUMENT };
    applyAnswer = {
      status: 200,
      body: {
        outcome: "failed",
        committed: "no",
        sentence: 'ERROR: syntax error at or near "SELCT"',
        duration: 2,
      },
    };
    render(<Studio />);
    await openFunctionTab();

    await click("object-source-edit");
    await waitFor(() => expect(screen.getByTestId("object-source-preview")).toBeTruthy());
    await click("object-source-preview");
    await waitFor(() => expect(screen.getByTestId("object-source-apply-confirm")).toBeTruthy());
    await click("object-source-apply-confirm");

    await waitFor(() => expect(screen.getByTestId("object-source-apply-outcome")).toBeTruthy());
    expect(sourceReads).toHaveLength(1);
    expect(mockToast).not.toHaveBeenCalled();
    expect(statesForPath([...ROUTINE.path]).at(-1)?.document).toBeDefined();
  });
});

/**
 * D57, closed by construction rather than by a comment.
 *
 * MEASURED end to end on a live MariaDB 12.3.2: `provider-meta` answered the MySQL six for a
 * server whose connected provider serves `package` in full. This shell's copy of a declaration is
 * therefore a statement about SOME server and not necessarily the connected one, so it may decide
 * a label and it may not decide whether a definition can be replaced. Editability comes from the
 * PART, which travelled with the read from the connected provider.
 *
 * DRIVEN, and not asserted over a source string. An earlier draft of this test was
 * `expect(source(Studio)).not.toContain("acceptsSourceEdits")` over a helper the plan never
 * defined, which passes when `source()` answers `""` and is therefore an uncontrolled negative
 * over a population it cannot prove non-empty.
 */
describe("the kind lookup does NOT grow a writable arm, and the edit gate reads the PART", () => {
  test("a part that offers the edit shows the control even where the shell's copy withholds it", async () => {
    capabilitiesOverride = { objectKinds: WITHOUT_EDIT_DECLARATION };
    buildMetadata();
    sourceAnswer = { status: 200, body: EDITABLE_DOCUMENT };
    render(<Studio />);
    await openFunctionTab();

    // The label still comes from the declaration, which is the ONE thing this copy decides.
    expect(screen.getByTestId("object-source-kind").textContent).toBe("Function");
    expect(screen.queryByTestId("object-source-edit")).not.toBeNull();
  });

  test("a part with no edit shows no control even where the shell's copy declares the kind editable", async () => {
    // The declaration flipped the other way. If the shell consulted its own copy, exactly one of
    // these two tests would fail, which is what makes the pair a control rather than two halves
    // of the same assertion.
    capabilitiesOverride = { objectKinds: WITH_EDIT_DECLARATION };
    buildMetadata();
    sourceAnswer = { status: 200, body: readableDocument };
    render(<Studio />);
    await openFunctionTab();

    expect(screen.getByTestId("object-source-kind").textContent).toBe("Function");
    expect(screen.queryByTestId("object-source-edit")).toBeNull();
    // And the pane says WHY, in the words the predicate owns, rather than drawing nothing.
    expect(screen.getByTestId("object-source-edit-refusal").getAttribute("data-refusal")).toBe("not-offered");
  });
});

describe("the tab strip's dirty mark survives a remount and still clears", () => {
  test("a tab remounted inside an unsaved edit still clears its dirty mark when the buffer is reverted", async () => {
    /*
     * WHAT `dirty={sourceTab.dirty}` IN `Studio.tsx` IS FOR (#789 Phase 3, discussion #778).
     *
     * `ObjectSourceView` seeds `dirtyRef` from that prop and writes the flag onto the tab only
     * when the boolean FLIPS. A tab switch unmounts the pane, because the pane is rendered for
     * the active tab alone. So without the prop a pane remounted inside an unsaved edit starts
     * from `false`, reverting the buffer to the engine's own text compares `false` against a
     * `false` that was never true, the flip guard returns early, no patch is written, and the
     * strip keeps a dirty dot over a tab holding exactly what the database holds.
     *
     * MEASURED: this file is 32 pass 0 fail without this test and 33 pass 0 fail with it, and
     * deleting the prop from `Studio.tsx` takes it to 32 pass 1 fail, the one failure being this
     * test. Before this test existed the same deletion left all 46 component groups green.
     *
     * `tests/components/studio/embedded-source.test.tsx` carries the same test for the embedded
     * shell. A tab RESTORED from `localStorage`, which is the production population, cannot be
     * built in a component test at all: `use-tab-manager.ts` computes `shouldPersistWorkspace`
     * from `process.env.NODE_ENV !== "test"`. A tab SWITCH unmounts the pane the same way, and
     * that is the population this drives.
     */
    sourceAnswer = { status: 200, body: EDITABLE_DOCUMENT };
    render(<Studio />);
    await openFunctionTab();
    await click("object-source-edit");

    await act(async () => {
      editorProbe.change?.(
        "CREATE OR REPLACE FUNCTION app.order_total(integer)\n  RETURNS numeric AS $$ SELECT 99 $$;",
      );
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByTestId("tab-dirty-dot")).toBeTruthy());

    // The tab switch is the remount: the pane is mounted for the active tab only.
    act(() => {
      screen.getAllByRole("tab")[0].click();
    });
    await waitFor(() => expect(screen.queryByTestId("source-editor") === null).toBe(true));
    act(() => {
      screen.getAllByRole("tab")[1].click();
    });
    await waitFor(() => expect(screen.getByTestId("source-editor")).toBeTruthy());
    // The mark survived the remount, which is the state this test is about.
    expect(screen.getByTestId("tab-dirty-dot")).toBeTruthy();

    await act(async () => {
      editorProbe.change?.(DEFINITION);
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.queryByTestId("tab-dirty-dot") === null).toBe(true));
  });
});

describe("a second View Source on a tab holding an unsaved edit (#1407)", () => {
  test("keeps the draft, shows the stale banner, and holds its Read again until the edit is resolved", async () => {
    const DRAFT = "CREATE OR REPLACE FUNCTION app.order_total(integer)\n  RETURNS numeric AS $$ SELECT 99 $$;";
    sourceAnswer = { status: 200, body: EDITABLE_DOCUMENT };
    render(<Studio />);
    await openFunctionTab();
    await click("object-source-edit");
    await act(async () => {
      editorProbe.change?.(DRAFT);
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByTestId("tab-dirty-dot")).toBeTruthy());
    expect(screen.queryByTestId("object-source-stale")).toBeNull();
    // Past the draft debounce, so the remounted pane has a stored draft to restore.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 620));
    });

    act(() => {
      screen.getAllByRole("tab")[0].click();
    });
    act(() => sidebarActions().onViewSource?.(ROUTINE));

    await waitFor(() => expect(screen.getByTestId("object-source-stale")).toBeTruthy());
    expect(screen.getByTestId("object-source-stale").textContent).toContain("Save or discard your edit");
    expect((screen.getByTestId("object-source-stale-reread") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId("object-source-refresh") as HTMLButtonElement).disabled).toBe(true);
    // The draft is still there to restore, and no read went out to replace it.
    expect(screen.getByTestId("tab-dirty-dot")).toBeTruthy();
    expect(screen.getByTestId("object-source-draft-restore")).toBeTruthy();
    expect(sourceReads).toHaveLength(1);

    // Reverting the buffer resolves the edit, and the banner's control is live again.
    await act(async () => {
      editorProbe.change?.(DEFINITION);
      await Promise.resolve();
    });
    await waitFor(() =>
      expect((screen.getByTestId("object-source-stale-reread") as HTMLButtonElement).disabled).toBe(false),
    );
  });
});

/**
 * D82: the new-tab shortcut, pressed between Confirm and the answer.
 *
 * MEASURED before this suite existed, and the comment in `Studio.tsx` said the opposite. The
 * strip is aria-hidden and covered while the dialog is open, not REMOVED, and `StudioTabBar`
 * registers the new-tab shortcut on `document` on purpose (#745), so the keystroke reaches the
 * handler from a control inside the dialog. `addTab` ends with `setActiveTabId(newId)`, the shell
 * renders the Source pane only for an active Source tab, and the pane took the dialog down with
 * it mid apply: the statement was already sent and the reader was never told what it answered.
 *
 * Each test drives the shortcut from the DIALOG's own element, which is the population the entry
 * is about: an event dispatched from inside the modal, bubbling to the document listener.
 *
 * The shortcut is not the only document-level listener that reaches this window. `CommandPalette`
 * registers a second one for Cmd/Ctrl+K, and its table items call this shell's `onTableClick`,
 * which opens and activates a Query tab exactly as `addTab` does. The last two tests drive that
 * second door through the captured palette prop; the palette itself is stubbed in this file, so
 * the reachability of the keystroke was measured against the REAL palette outside the suite and
 * is recorded in `Studio.tsx`.
 */
describe("the new-tab shortcut cannot unmount an apply that is in flight", () => {
  const CONFLICT = {
    outcome: "conflict",
    conflict: "object-changed",
    current: { text: `${DEFINITION}\n-- somebody else got there first`, language: "sql" },
    duration: 5,
  };

  /** Edit, Preview, Confirm, and STOP with the apply in flight and the dialog on `applying`. */
  async function confirmAndHold(): Promise<void> {
    sourceAnswer = { status: 200, body: EDITABLE_DOCUMENT };
    applyHangs = true;
    render(<Studio />);
    await openFunctionTab();
    await click("object-source-edit");
    await waitFor(() => expect(screen.getByTestId("object-source-preview")).toBeTruthy());
    await click("object-source-preview");
    await waitFor(() => expect(screen.getByTestId("object-source-apply-confirm")).toBeTruthy());
    await click("object-source-apply-confirm");
    await waitFor(() =>
      expect(screen.getByTestId("object-source-apply-dialog").textContent).toContain("Applying this definition"),
    );
  }

  /**
   * The tab strip read from the DOM, which is the only way to read it while the dialog is open.
   *
   * `getAllByRole` applies the accessibility filter, and Radix aria-hides everything outside the
   * modal, so the role query answers NOTHING here. That is the entry's first measurement in one
   * line: the strip is aria-hidden and covered, and it is still in the tree.
   */
  function tabNamesInDom(): string[] {
    return [...document.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent ?? "");
  }

  /** The shortcut as a reader presses it, from the control the dialog has focus in. */
  function pressNewTab(target: HTMLElement): void {
    act(() => {
      fireEvent.keyDown(target, { key: "X", code: "KeyX", ctrlKey: true, shiftKey: true });
    });
  }

  test("the shortcut is refused while the apply is in flight, and the answer still reaches the reader", async () => {
    applyAnswer = { status: 200, body: CONFLICT };
    await confirmAndHold();

    pressNewTab(screen.getByTestId("object-source-apply-dialog"));

    // No tab was opened, so nothing moved the active tab off the Source tab that is applying.
    expect(tabNamesInDom()).toEqual(["Query 1", "Source: app.order_total(integer)"]);
    expect(screen.getByTestId("object-source-apply-dialog")).toBeTruthy();
    // And the keystroke is ANSWERED rather than swallowed: the reader is told why.
    expect(mockToast).toHaveBeenCalledWith({
      title: "Waiting for the apply to answer",
      description:
        "Opening a tab would close this dialog before the apply reports. Try again once you have read the answer.",
    });

    await act(async () => {
      releaseApply?.();
      await Promise.resolve();
    });

    // The half the reader lost before: the conflict lands on a dialog that is still mounted.
    await waitFor(() => expect(screen.getByTestId("object-source-apply-conflict")).toBeTruthy());
    expect(screen.getByTestId("mock-monaco-diff-editor").getAttribute("data-original")).toContain(
      "somebody else got there first",
    );
  });

  test("the refusal lasts exactly as long as the apply: the shortcut opens a tab once the answer is on screen", async () => {
    /*
     * The control for the test above. Without it the refusal could be "the shortcut never works
     * over a Source tab", which would close D82 by breaking #745 instead of by guarding it.
     */
    applyAnswer = { status: 200, body: CONFLICT };
    await confirmAndHold();
    await act(async () => {
      releaseApply?.();
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByTestId("object-source-apply-conflict")).toBeTruthy());

    pressNewTab(screen.getByTestId("object-source-apply-dialog"));

    await waitFor(() => expect(tabNames()).toEqual(["Query 1", "Source: app.order_total(integer)", "Query 3"]));
  });

  test("the refusal does not outlive the pane that raised it", async () => {
    /*
     * The latch is the pane's state and the shell only mirrors it, so a pane that goes away with
     * an apply still in flight has to take the refusal with it. Otherwise the shortcut would be
     * dead for the rest of the session, which is a worse defect than the one D82 reports.
     *
     * The tab click is a DIRECT DOM click, which is how the strip is reachable under an aria-hidden
     * modal at all. It is not a gesture a reader can make; it is the one path that can still
     * unmount the pane mid apply, and it is here to prove the flag is released rather than held.
     */
    applyAnswer = { status: 200, body: CONFLICT };
    await confirmAndHold();

    act(() => {
      (document.querySelectorAll('[role="tab"]')[0] as HTMLElement).click();
    });
    await waitFor(() => expect(screen.queryByTestId("object-source-apply-dialog")).toBeNull());

    pressNewTab(document.body);

    await waitFor(() => expect(tabNames()).toEqual(["Query 1", "Source: app.order_total(integer)", "Query 3"]));
  });

  test("opening a migration from Schema Diff is refused in the same window, and opens once the answer is on screen", async () => {
    applyAnswer = { status: 200, body: CONFLICT };
    await confirmAndHold();
    const openMigration = () =>
      act(() => {
        (capturedBottomPanelProps.onOpenMigrationInEditor as (sql: string) => void)("DROP TABLE app.orders;");
      });

    openMigration();

    expect(tabNamesInDom()).toEqual(["Query 1", "Source: app.order_total(integer)"]);
    expect(screen.getByTestId("object-source-apply-dialog")).toBeTruthy();
    expect(mockToast).toHaveBeenCalledWith({
      title: "Waiting for the apply to answer",
      description:
        "Opening a tab would close this dialog before the apply reports. Try again once you have read the answer.",
    });

    await act(async () => {
      releaseApply?.();
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByTestId("object-source-apply-conflict")).toBeTruthy());

    openMigration();
    await waitFor(() => expect(tabNames()).toEqual(["Query 1", "Source: app.order_total(integer)", "Query 3"]));
  });

  /** A table opened from the palette, addressed the way the palette addresses it (#789). */
  function openTableFromPalette(): void {
    act(() => {
      (capturedPaletteProps.onTableClick as (path: readonly string[]) => void)(["app", "orders"]);
    });
  }

  test("the palette's table item is refused in the same window, and the answer still reaches the reader", async () => {
    /*
     * The second door into this window, and the reason the handler above cannot be the whole
     * answer. Cmd/Ctrl+K is a document listener too, so it fires from inside the modal, the
     * palette takes focus, and selecting a table runs `handleTableClick`, which ends with
     * `setActiveTabId(newId)` and unmounts the pane the dialog lives in. Measured against the
     * real palette before this test was written: the dialog went away and the conflict never
     * rendered.
     */
    applyAnswer = { status: 200, body: CONFLICT };
    await confirmAndHold();

    openTableFromPalette();

    expect(tabNamesInDom()).toEqual(["Query 1", "Source: app.order_total(integer)"]);
    expect(screen.getByTestId("object-source-apply-dialog")).toBeTruthy();
    expect(mockToast).toHaveBeenCalledWith({
      title: "Waiting for the apply to answer",
      description:
        "Opening a tab would close this dialog before the apply reports. Try again once you have read the answer.",
    });

    await act(async () => {
      releaseApply?.();
      await Promise.resolve();
    });

    await waitFor(() => expect(screen.getByTestId("object-source-apply-conflict")).toBeTruthy());
  });

  test("the palette's table item works again once the answer is on screen", async () => {
    /*
     * The control for the test above, on the same argument: the refusal has to be the apply
     * window and not "a table cannot be opened from a Source tab", which would break #789 to
     * close D82.
     */
    applyAnswer = { status: 200, body: CONFLICT };
    await confirmAndHold();
    await act(async () => {
      releaseApply?.();
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByTestId("object-source-apply-conflict")).toBeTruthy());

    openTableFromPalette();

    await waitFor(() => expect(tabNames()).toEqual(["Query 1", "Source: app.order_total(integer)", "orders"]));
    // The table's preview ran too, and waiting for it keeps that run this test's (`afterPreviewRuns`).
    await afterPreviewRuns();
    expect(mockExecuteQuery).toHaveBeenCalledTimes(1);
  });

  test("a declared row action is refused in the same window, and the answer still reaches the reader", async () => {
    /*
     * The fourth door: a row action (Describe, Logs) opens and activates a tab of its own, so it would
     * unmount the pane the dialog lives in exactly as the palette's table item would.
     */
    applyAnswer = { status: 200, body: CONFLICT };
    await confirmAndHold();

    act(() => sidebarActions().onRowAction?.({ path: ["app", "orders"], name: "orders", kind: "table" }, "describe"));

    expect(tabNamesInDom()).toEqual(["Query 1", "Source: app.order_total(integer)"]);
    expect(screen.getByTestId("object-source-apply-dialog")).toBeTruthy();
    expect(mockToast).toHaveBeenCalledWith({
      title: "Waiting for the apply to answer",
      description:
        "Opening a tab would close this dialog before the apply reports. Try again once you have read the answer.",
    });

    await act(async () => {
      releaseApply?.();
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByTestId("object-source-apply-conflict")).toBeTruthy());
  });

  test("a row whose kind declares an activating row action is refused in the same window", async () => {
    /*
     * The fifth door: activating such a row (a pod, whose click runs its Logs) opens and activates a tab
     * exactly as the menu's row action does.
     */
    capabilitiesOverride = {
      objectKinds: KINDS,
      rowActions: [{ id: "logs", label: "Logs", kinds: ["sequence"], activates: true }],
    };
    buildMetadata();
    applyAnswer = { status: 200, body: CONFLICT };
    await confirmAndHold();

    act(() => activate({ path: ["app", "order_seq"], name: "order_seq", kind: "sequence" }));

    expect(tabNamesInDom()).toEqual(["Query 1", "Source: app.order_total(integer)"]);
    expect(mockToast).toHaveBeenCalledWith({
      title: "Waiting for the apply to answer",
      description:
        "Opening a tab would close this dialog before the apply reports. Try again once you have read the answer.",
    });

    await act(async () => {
      releaseApply?.();
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByTestId("object-source-apply-conflict")).toBeTruthy());
  });

  test("a tree click's request answered after the apply began opens no tab, and says why", async () => {
    /*
     * The deferred door. On an engine whose provider package writes its requests, a tree click asks this shell's route
     * for the text and opens its tab only when the answer lands, which can be after an apply began: the click was taken
     * outside the window and only its answer is inside it. The connection's engine is given the dialect row of a
     * planted package engine that names request functions, so the tab manager asks the route.
     */
    const dialect = plantedEditorEngine({ requests: { table: () => null, select: () => null } }).engine.client.editor
      .dialect;
    const catalog = craftedCatalog(defaultClientCatalog(), (crafted) => {
      engineIn(crafted, "postgres").client.editor.dialect = dialect as never;
    });
    sourceAnswer = { status: 200, body: EDITABLE_DOCUMENT };
    applyAnswer = { status: 200, body: CONFLICT };
    applyHangs = true;
    mockToastError.mockClear();
    render(<Studio />, { catalog });

    act(() => activate(TABLE));
    await waitFor(() => expect(releaseRequest).toBeDefined());

    await openFunctionTab();
    await click("object-source-edit");
    await waitFor(() => expect(screen.getByTestId("object-source-preview")).toBeTruthy());
    await click("object-source-preview");
    await waitFor(() => expect(screen.getByTestId("object-source-apply-confirm")).toBeTruthy());
    await click("object-source-apply-confirm");
    await waitFor(() =>
      expect(screen.getByTestId("object-source-apply-dialog").textContent).toContain("Applying this definition"),
    );

    await act(async () => {
      releaseRequest?.("walk orders");
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(mockToastError).toHaveBeenCalledWith(
        "The request was answered while an object apply was in flight, so no tab was opened.",
      ),
    );
    expect(tabNamesInDom()).toEqual(["Query 1", "Source: app.order_total(integer)"]);
    expect(screen.getByTestId("object-source-apply-dialog")).toBeTruthy();
    expect(mockExecuteQuery).not.toHaveBeenCalled();
  });

  test("a row action's request answered after the apply began opens no tab, and says why", async () => {
    /*
     * The deferred door of a row action: on an engine whose provider package writes its requests, the row menu's
     * action asks this shell's route for the text, and its answer can land after an apply began.
     */
    const dialect = plantedEditorEngine({ requests: { table: () => null, select: () => null } }).engine.client.editor
      .dialect;
    const catalog = craftedCatalog(defaultClientCatalog(), (crafted) => {
      engineIn(crafted, "postgres").client.editor.dialect = dialect as never;
    });
    capabilitiesOverride = {
      objectKinds: KINDS,
      rowActions: [{ id: "inspect", label: "Inspect", kinds: ["sequence"] }],
    };
    buildMetadata();
    sourceAnswer = { status: 200, body: EDITABLE_DOCUMENT };
    applyAnswer = { status: 200, body: CONFLICT };
    applyHangs = true;
    mockToastError.mockClear();
    render(<Studio />, { catalog });

    act(() =>
      sidebarActions().onRowAction?.({ path: ["app", "order_seq"], name: "order_seq", kind: "sequence" }, "inspect"),
    );
    await waitFor(() => expect(releaseRequest).toBeDefined());

    await openFunctionTab();
    await click("object-source-edit");
    await waitFor(() => expect(screen.getByTestId("object-source-preview")).toBeTruthy());
    await click("object-source-preview");
    await waitFor(() => expect(screen.getByTestId("object-source-apply-confirm")).toBeTruthy());
    await click("object-source-apply-confirm");
    await waitFor(() =>
      expect(screen.getByTestId("object-source-apply-dialog").textContent).toContain("Applying this definition"),
    );

    await act(async () => {
      releaseRequest?.("inspect order_seq");
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(mockToastError).toHaveBeenCalledWith(
        "The request was answered while an object apply was in flight, so no tab was opened.",
      ),
    );
    expect(tabNamesInDom()).toEqual(["Query 1", "Source: app.order_total(integer)"]);
    expect(screen.getByTestId("object-source-apply-dialog")).toBeTruthy();
    expect(mockExecuteQuery).not.toHaveBeenCalled();
  });

  test("a key activated in the key browser is refused in the same window, and opens once the answer is on screen", async () => {
    /*
     * The third door into this window (spec 4.6). On an engine that declares a key kind, a key's
     * activation opens that kind's Source tab, which ends in `setActiveTabId` exactly as a table's
     * activation does, and so would unmount the pane the dialog lives in with the statement sent.
     */
    capabilitiesOverride = { objectKinds: [...KINDS, KEY_KIND], keyScan: ETCD_SCAN };
    buildMetadata();
    applyAnswer = { status: 200, body: CONFLICT };
    await confirmAndHold();

    act(() => openKey("/app/cfg"));

    expect(tabNamesInDom()).toEqual(["Query 1", "Source: app.order_total(integer)"]);
    expect(screen.getByTestId("object-source-apply-dialog")).toBeTruthy();
    expect(mockToast).toHaveBeenCalledWith({
      title: "Waiting for the apply to answer",
      description:
        "Opening a tab would close this dialog before the apply reports. Try again once you have read the answer.",
    });

    await act(async () => {
      releaseApply?.();
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByTestId("object-source-apply-conflict")).toBeTruthy());

    // The control: the refusal is the apply window, not "a key cannot be opened from a Source tab".
    act(() => openKey("/app/cfg"));
    await waitFor(() =>
      expect(tabNamesInDom()).toEqual(["Query 1", "Source: app.order_total(integer)", "Source: /app/cfg"]),
    );
  });

  test("the agent opens no tab in the same window: and the button says why", async () => {
    agentCapabilityAnswer = true;
    applyAnswer = { status: 200, body: CONFLICT };
    await confirmAndHold();
    const open = ["Query 1", "Source: app.order_total(integer)"];
    const refusal = {
      title: "Waiting for the apply to answer",
      description:
        "Opening a tab would close this dialog before the apply reports. Try again once you have read the answer.",
    };

    const press = () => act(() => openFromAgent("SELECT 5;"));
    press();
    expect(mockToast).toHaveBeenCalledWith(refusal);
    expect(tabNamesInDom()).toEqual(open);
    expect(screen.getByTestId("object-source-apply-dialog")).toBeTruthy();

    await act(async () => {
      releaseApply?.();
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByTestId("object-source-apply-conflict")).toBeTruthy());

    // The control: with the answer on screen the same button opens its tab.
    press();
    await waitFor(() => expect(tabNamesInDom()).toEqual([...open, "Query 3"]));
  });
});
