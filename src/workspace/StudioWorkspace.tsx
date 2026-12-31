"use client";

import type { CsvDelimiter } from "@/lib/export/csv";

import React, { useState, useEffect, useImperativeHandle, useRef, useMemo, useCallback } from "react";
import { createPortal } from "react-dom";
import { TriangleAlert } from "lucide-react";
import { SchemaReadFailure } from "@/components/SchemaReadFailure";
import { Sidebar } from "@/components/sidebar";
import { Button } from "@/components/ui/button";
import { type TreeRowActionHandlers } from "@/components/object-tree";
import { ObjectSourceView, type ObjectSourcePatch } from "@/components/object-source";
// MobileNav and mobile tab panels excluded in embedded mode — platform provides its own navigation
import { QueryEditor, QueryEditorRef } from "@/components/QueryEditor";
// Each from its own module, not the `@/components/studio/index` barrel, which also re-exports the standalone
// headers: they import `next/navigation`, which Node's ESM loader cannot resolve, so the workspace entry would not load.
import { StudioTabBar } from "@/components/studio/StudioTabBar";
import { QueryToolbar } from "@/components/studio/QueryToolbar";
import { BottomPanel } from "@/components/studio/BottomPanel";
import { StudioModals } from "@/components/studio/StudioModals";
import type { TestDataRequestWriter } from "@/lib/test-data/values";
import type { MaskingConfig } from "@/lib/data-masking";
import type { DatabaseObject, ObjectRequestInput, SqlWritingInput } from "@/lib/db/types";
import type { DatabaseConnection } from "@/lib/types";
import { activationRowActionForKind, findKind, kindHasSource, relationKindIds } from "@/lib/db/object-kinds";
import { objectPathLabel } from "@/lib/db/object-path";
import { useToast } from "@/hooks/use-toast";
import {
  SERVER_REQUEST_UNAVAILABLE_SENTENCE,
  type ServerRequestWriter,
  type ServerRowActionWriter,
  useTabManager,
} from "@/hooks/use-tab-manager";
import { useTabSummaries } from "@/hooks/use-tab-summaries";
import { useStableCallback } from "@/hooks/use-stable-callback";
import { useConnectionAdapter } from "@/workspace/hooks/use-connection-adapter";
import { LIBRARY_CATALOG } from "@/workspace/library-catalog";
import { EngineCatalogValue, useEngineCatalog } from "@/hooks/use-client-catalog";
import { type ClientCatalog, servedEngine } from "@/lib/catalog/client-catalog";
import type { SchemaDiffSource } from "@/components/SchemaDiff";
import type { SavedQueriesSource } from "@/components/SavedQueries";
import { generatorRefusalFor } from "@/lib/query-generators";
import { requestWrittenOnServer } from "@/lib/db/query-generators";
import { useQueryAdapter } from "@/workspace/hooks/use-query-adapter";
import { schemaDescriberOf } from "@/workspace/schema-description";
import { type StudioWorkspaceProps, DEFAULT_WORKSPACE_FEATURES } from "@/workspace/types";
import { cn } from "@/lib/utils";
import { useIsMobile } from "@/hooks/use-mobile";
import { ChunkBoundary, ViewLoading } from "@/components/LazyView";
import { lazyRetry } from "@/lib/lazy";
import { editorLanguageOfTabType, tabTypeOf } from "@/lib/catalog/editor-facts";
import {
  buildResultExport,
  type ResultExportFile,
  type ResultExportFormat,
  type ResultExportSource,
} from "@/lib/export/result-export";
import {
  buildResultFileWith,
  SQL_WRITING_BODY_MAX_BYTES,
  type ServerSqlWriter,
  sqlExportWrittenOnServer,
  withResultFile,
} from "@/lib/export/sql-export-chunks";
import { writeToClipboard } from "@/components/copy-button";
import { downloadText } from "@/lib/export/download";

// The ERD is the largest thing this shell can mount (`@xyflow/react` + the elk layout
// engine + the snapdom capture), and it is mounted only while `showDiagram` is true.
// Split for the same reason the bottom panel's heavy views are, and through the same
// `React.lazy` seam — this shell imports nothing from `next` by construction.
const SchemaDiagram = React.lazy(
  lazyRetry(() => import("@/components/SchemaDiagram").then((m) => ({ default: m.SchemaDiagram }))),
);

/**
 * Scoped CSS for the shadcn token set studio's primitives read.
 *
 * A host app may express these in a different format (OKLCH rather than hex), so
 * studio restates them for its own subtree, scoped by `data-studio-workspace` to
 * get the specificity without touching the host.
 *
 * The values are the `--studio-shadcn-*` tokens of src/styles/theme.css, the one
 * place the palette is written, which the package's stylesheet ships and
 * standalone studio imports. Its `:root` block holds the light values and its
 * `.dark` block the dark ones, so the workspace follows the same `dark` class
 * everything else here follows: a host that has not opted into dark gets a light
 * studio, matching what `useEffectiveTheme()` reports.
 */
const STUDIO_SCOPED_CSS = `
[data-studio-workspace] {
  --background: var(--studio-shadcn-background);
  --foreground: var(--studio-shadcn-foreground);
  --card: var(--studio-shadcn-card);
  --card-foreground: var(--studio-shadcn-card-foreground);
  --popover: var(--studio-shadcn-popover);
  --popover-foreground: var(--studio-shadcn-popover-foreground);
  --primary: var(--studio-shadcn-primary);
  --primary-foreground: var(--studio-shadcn-primary-foreground);
  --secondary: var(--studio-shadcn-secondary);
  --secondary-foreground: var(--studio-shadcn-secondary-foreground);
  --muted: var(--studio-shadcn-muted);
  --muted-foreground: var(--studio-shadcn-muted-foreground);
  --accent: var(--studio-shadcn-accent);
  --accent-foreground: var(--studio-shadcn-accent-foreground);
  --destructive: var(--studio-shadcn-destructive);
  --destructive-foreground: var(--studio-shadcn-destructive-foreground);
  --border: var(--studio-shadcn-border);
  --input: var(--studio-shadcn-input);
  --ring: var(--studio-shadcn-ring);
  --radius: 0.5rem;
  --chart-1: var(--studio-shadcn-chart-1);
  --chart-2: var(--studio-shadcn-chart-2);
  --chart-3: var(--studio-shadcn-chart-3);
  --chart-4: var(--studio-shadcn-chart-4);
  --chart-5: var(--studio-shadcn-chart-5);

  /* Font: the host's sans-serif face, named --font-sans by create-next-app and shadcn/ui and --font-geist-sans by
     studio's own layout, or the system stack */
  font-family: var(--font-sans, var(--font-geist-sans, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif));
  -webkit-font-smoothing: antialiased;
  -moz-osx-font-smoothing: grayscale;
  font-feature-settings: "rlig" 1, "calt" 1;
  letter-spacing: -0.011em;
}
[data-studio-workspace] *,
[data-studio-workspace] *::before,
[data-studio-workspace] *::after {
  font-family: inherit;
}
[data-studio-workspace] code,
[data-studio-workspace] pre,
[data-studio-workspace] kbd,
[data-studio-workspace] .font-mono {
  /* The host's monospace face, named --font-mono by create-next-app and shadcn/ui and --font-geist-mono by studio's
     own layout, or the system stack */
  font-family: var(--font-mono, var(--font-geist-mono, ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace));
}
`;

function useStudioTheme() {
  useEffect(() => {
    const id = "studio-workspace-theme";
    if (document.getElementById(id)) return;
    const style = document.createElement("style");
    style.id = id;
    style.textContent = STUDIO_SCOPED_CSS;
    document.head.appendChild(style);
    return () => {
      document.getElementById(id)?.remove();
    };
  }, []);
}
import { ResizablePanelGroup, ResizablePanel, ResizableHandle } from "@/components/ui/resizable";
import { AnimatePresence } from "framer-motion";

// No-op masking config for embedded mode (masking disabled)
const NOOP_MASKING_CONFIG: MaskingConfig = {
  enabled: false,
  patterns: [],
  roleSettings: {
    admin: { canToggle: false, canReveal: false },
    user: { canToggle: false, canReveal: false },
  },
};

/**
 * Why a request the host answered opened no tab: an object apply was in flight when the answer arrived, and opening a
 * tab would close its dialog before the apply reports (D82). The shell draws its apply refusal line for it.
 */
const REQUEST_ANSWERED_WHILE_APPLYING_SENTENCE =
  "The request was answered while an object apply was in flight, so no tab was opened.";

/**
 * Which database Schema Diff's read of `target` reaches in this shell: the connection's id, because the host's
 * `onSchemaFetch` is addressed by nothing else, and two host connections of one engine differ in nothing else that
 * addresses a database. Module-level because the panel calls it during render.
 */
function diffTargetKey(target: DatabaseConnection): string {
  return target.id;
}

/** Why the import dialog ran nothing: no connection is open. Shown in the dialog, which stays open with its mapping. */
export const IMPORT_WITHOUT_CONNECTION_SENTENCE =
  "Nothing was imported: no connection is open. Open the connection the data is meant for and import it again.";

/**
 * The embedded workspace a host renders: `StudioWorkspaceView` inside the engine catalog the library serves
 * (`LIBRARY_CATALOG`, the bundled catalog and the packages its build carries), so every reader under it decides a connection's engine
 * with the same store the standalone Studio reads from GET /api/engines.
 */
export function StudioWorkspace(props: StudioWorkspaceProps) {
  return (
    <EngineCatalogValue catalog={LIBRARY_CATALOG}>
      <StudioWorkspaceView {...props} />
    </EngineCatalogValue>
  );
}

function StudioWorkspaceView({
  connections: externalConnections,
  currentUser,
  onQueryExecute,
  onStatementVerdict,
  onDescribeSchema,
  onSchemaFetch,
  onObjectsFetch,
  onSaveQuery: onSaveQueryProp,
  onLoadSavedQueries,
  features: featuresProp,
  className,
  ref,
}: StudioWorkspaceProps) {
  const queryEditorRef = useRef<QueryEditorRef>(null);
  const { toast } = useToast();
  const engineCatalog = useEngineCatalog();

  // Merge feature flags with defaults
  const features = useMemo(() => ({ ...DEFAULT_WORKSPACE_FEATURES, ...featuresProp }), [featuresProp]);

  // 1. Connection Adapter (platform-managed connections)
  const conn = useConnectionAdapter({
    connections: externalConnections,
    onSchemaFetch,
    onObjectsFetch,
  });

  /**
   * What the Docs tab's AI Describe and the profiler's AI summary ask, or undefined where the host gave no
   * `onDescribeSchema`: both are then withheld, since they would otherwise post Studio's own `/api/ai/describe-schema`,
   * which a host does not serve (#3739, #3750).
   */
  const describeSchema = useMemo(
    () => (onDescribeSchema === undefined ? undefined : schemaDescriberOf(onDescribeSchema)),
    [onDescribeSchema],
  );

  /**
   * Whether the Source pane has an apply in flight: sent, and no answer back yet (D82).
   *
   * The pane publishes it and this shell only mirrors it, because the shell cannot see it: the
   * plan, the round trip and the dialog all live inside the pane. `src/components/Studio.tsx`
   * mirrors the same callback into the same shape, and the two are deliberately one spelling.
   *
   * Declared HERE, above the tab manager and the handlers that read it, rather than beside the
   * mirror below: every tab-opening gesture is refused on it, the request writer handed to the tab
   * manager included, and a `const` cannot be read before it is bound.
   */
  const [applyInFlight, setApplyInFlight] = useState(false);
  /**
   * The same window as of the latest change, read when a request the host answered arrives: the
   * writer was built in an earlier render, so its own `applyInFlight` is the one of that render.
   */
  const applyInFlightNow = useRef(false);
  /** Whether a tab-opening gesture was refused in the window that is still open (D82). */
  const [refusedWhileApplying, setRefusedWhileApplying] = useState(false);

  /**
   * Why the last request of a provider package engine's object opened nothing, on the connection it
   * was asked on: the host's sentence for a refused request, the seam's own for an answer it could
   * not read, or `SERVER_REQUEST_UNAVAILABLE_SENTENCE` for a host that writes none. Drawn by this
   * shell, since no toast is (the NO TOAST paragraph at `handleApplied`). Cleared by its Dismiss, by
   * the next request, and by a connection change, below.
   */
  const [requestRefusal, setRequestRefusal] = useState<{ connectionId: string; sentence: string } | null>(null);
  const openConnectionId = conn.activeConnection?.id;
  /*
   * A line about any connection but the open one is dropped, adjusted during render as React documents for state that
   * follows a prop: so a connection change clears it, and a refusal that settles after the host's list switched the
   * open connection is never drawn.
   */
  if (requestRefusal !== null && requestRefusal.connectionId !== openConnectionId) setRequestRefusal(null);

  /**
   * What the tab manager asks for the text of a request on an engine whose provider package writes
   * its requests (`requestWrittenOnServer`): the host's `writeObjectRequest`, through the adapter's
   * `requestWriter`, for the open connection, with no read-only mode, which the host's server reads
   * from the connection it passes. `writeServerRequest` asks a tree click's or Generate Query's, with
   * the scope's `namesKey` and readable pieces as the input states them; `writeServerRowAction` asks a
   * row action's, with the `rowAction` form, the object's path, the action's id and the object's kind,
   * which the host's server checks against the engine's object model before the package is called.
   * Both are `undefined` where no connection is open or the host declares none; the shell then refuses
   * those gestures itself, below. Built in one memo, around the one `ask` both share.
   *
   * A refusal is drawn as `requestRefusal`, keyed to the connection that asked, so it is drawn only
   * while that connection is the open one, and rethrown, so the tab manager opens nothing. An answer that arrives while an object apply is
   * in flight raises the apply refusal and rejects, so no tab is opened or activated under the
   * dialog: the gesture was taken before the apply began, and only its answer is late (D82).
   */
  const { requestWriter, profileReader } = conn;
  const requestingConnection = conn.activeConnection;
  const { writeServerRequest, writeServerRowAction, writeTestDataRequest } = useMemo<{
    readonly writeServerRequest?: ServerRequestWriter;
    readonly writeServerRowAction?: ServerRowActionWriter;
    readonly writeTestDataRequest?: TestDataRequestWriter;
  }>(() => {
    if (requestingConnection === null || requestWriter === undefined) return {};
    const ask = async (input: ObjectRequestInput): Promise<string> => {
      setRequestRefusal(null);
      let text: string;
      try {
        text = await requestWriter(requestingConnection, input);
      } catch (error) {
        // The seam rejects with an `Error` only; anything else is raised as it came.
        if (!(error instanceof Error)) throw error;
        setRequestRefusal({ connectionId: requestingConnection.id, sentence: error.message });
        throw error;
      }
      if (applyInFlightNow.current) {
        setRefusedWhileApplying(true);
        throw new Error(REQUEST_ANSWERED_WHILE_APPLYING_SENTENCE);
      }
      return text;
    };
    return {
      writeServerRequest: (form, path, columns, scope) =>
        ask({
          form,
          path,
          columns,
          ...(scope.namesKey ? { namesKey: true as const } : {}),
          ...(scope.readRanges === undefined ? {} : { readRanges: scope.readRanges }),
        }),
      writeServerRowAction: (path, action) => ask({ form: "rowAction", path, action: action.id, kind: action.kind }),
      // Generate Test Data's whole request, asked of the host; the dialog draws its own refusal and opens no tab, so
      // neither the workspace's refusal line nor the apply guard stands between.
      writeTestDataRequest: (path, columns, { rows, unique }) =>
        requestWriter(requestingConnection, {
          form: "insert",
          path,
          columns: columns.map(({ name, type }) => ({ name, type })),
          rows,
          unique,
        }),
    };
  }, [requestingConnection, requestWriter]);

  // 2. Tab Manager (pure UI state, reused as-is)
  const tabMgr = useTabManager({
    activeConnection: conn.activeConnection,
    metadata: conn.metadata,
    schema: conn.schema,
    writeServerRequest,
    writeServerRowAction,
  });

  // 3. Query Adapter (platform-delegated execution)
  const queryExec = useQueryAdapter({
    activeConnection: conn.activeConnection,
    onQueryExecute,
    onStatementVerdict,
    tabs: tabMgr.tabs,
    activeTabId: tabMgr.activeTabId,
    currentTab: tabMgr.currentTab,
    setTabs: tabMgr.setTabs,
    fetchSchema: conn.fetchSchema,
    features,
  });

  // === Inject scoped dark theme CSS ===
  useStudioTheme();

  // === Connection change effect ===
  const readOpenSchema = useStableCallback(() => {
    if (conn.activeConnection) {
      conn.fetchSchema(conn.activeConnection);
    } else {
      // Supersedes the read in flight too, so the closed connection's late answer cannot land while nothing is open.
      conn.clearSchema();
    }
  });
  useEffect(() => {
    readOpenSchema();
    // Keyed on the ID, not the object: `activeConnection` is derived from the
    // host's `connections` prop, so a host that passes a fresh array on every
    // render would otherwise re-fetch the schema on every render. The ID is the
    // trigger this effect always meant — the active connection actually changing.
  }, [openConnectionId, readOpenSchema]);

  /*
   * Every open tab takes the tab type the connection's engine entry in the page's catalog states (#1085),
   * whatever capabilities the host declares, so the tabs are typed before any capabilities arrive.
   *
   * The tab manager starts from one SQL tab and types only the tabs it creates afterwards, so a
   * host connection declaring a metrics query language opened Query 1 as an SQL tab: SQL
   * highlighting, SQL completions, and a Format button whose SQL formatter rewrote `up == 0` as
   * `up = = 0`. The same SQL Query 1 met every key-value and document engine host.
   * `src/components/Studio.tsx` retypes the open tabs from its active engine's entry in an effect
   * of its own, and this is the same rule.
   *
   * Keyed on the id and the entry's type, not on the objects, for the reason the effect above
   * gives: both are rebuilt from the host's `connections` prop, so a host passing a fresh array
   * on every render would otherwise write the tabs on every render. Declared after
   * `useTabManager`, so a connection switch types the tabs that hook restores for the new
   * connection. And the updater hands back the same list when no tab differs, so a connection
   * whose tabs already carry its type costs no state change and nothing to persist.
   */
  const activeEngine = useMemo(
    () => (conn.activeConnection === null ? null : servedEngine(engineCatalog, conn.activeConnection.type)),
    [engineCatalog, conn.activeConnection],
  );
  const tabType = tabTypeOf(activeEngine);
  /**
   * Whether the open engine's requests are written by its provider package and the host declares no
   * request writer: B76's rule then offers no Generate Query and answers a tree click and a row action
   * with the reason, rather than asking a method that is not there.
   */
  const requestUnavailable = requestWrittenOnServer(activeEngine ?? undefined) && requestWriter === undefined;
  const { setTabs } = tabMgr;
  useEffect(() => {
    if (openConnectionId === undefined) return;
    setTabs((previous) =>
      previous.some((tab) => tab.type !== tabType)
        ? previous.map((tab) => (tab.type === tabType ? tab : { ...tab, type: tabType }))
        : previous,
    );
  }, [openConnectionId, tabType, setTabs]);

  // === Modal / overlay state ===
  const [showDiagram, setShowDiagram] = useState(false);
  /**
   * What the Save Query dialog was opened on: the open connection's type and the current tab's text; null while it is
   * closed. Both are taken when the dialog opens, and the dialog shows and saves these and not what is open when Save
   * Query is pressed, since the host's list can close or retype the open connection while the dialog is open. Closing
   * it loads another connection's workspace into the tabs, so the current tab is then another text.
   */
  const [saveQueryDraft, setSaveQueryDraft] = useState<{ type: string; query: string } | null>(null);
  /** The open connection's type, which the toolbar's Save hands the dialog; undefined while none is open. */
  const activeType = conn.activeConnection?.type;
  const [savedKey, setSavedKey] = useState(0);
  /**
   * What the Import dialog was opened on: the id of the connection open then, undefined where none was; null while it is
   * closed. Its statement runs only on that connection (`executeDialogStatement`), since the host's list can close or
   * replace the open connection while the dialog is open and the shell then falls back to another one.
   */
  const [importOpenedOn, setImportOpenedOn] = useState<{ connectionId: string | undefined } | null>(null);
  // ADDRESSES, not labels, for the reason `src/components/Studio.tsx` gives at the same
  // three lines: a label is not unique within a connection (#789, Task 35).
  /**
   * How many catalog-changing statements THIS SHELL has run (#789 Phase 3, discussion #778).
   *
   * A counter this shell owns, and it counts exactly one thing: an object apply that this
   * workspace issued and that came back applied. It is deliberately NOT moved by anything the
   * host ran through `onQueryExecute`, because nothing reports back what those statements
   * changed, which is the same absence `refreshToken={0}` used to state by being a constant.
   *
   * See the mount below for what a reader is told as a result, and what they are not.
   */
  const [objectRefreshToken, setObjectRefreshToken] = useState(0);

  /**
   * The counter, moved by whoever moved the catalog: this shell, or the HOST saying so (D79).
   *
   * One writer for both, so the banner keeps a single meaning. `handleApplied` below calls it for
   * an apply this workspace issued and clears the tab that applied as well, because that one is
   * addressed; `catalogChanged` on the published handle calls it and clears nothing, because an
   * announcement is not.
   */
  const catalogChanged = useCallback(() => setObjectRefreshToken((previous) => previous + 1), []);

  /**
   * What a host can ASK this workspace to do (D79).
   *
   * The reasoning for a handle rather than a field on the `onQueryExecute` answer is on
   * `StudioWorkspaceHandle` in `src/workspace/types.ts`, where a host reads the contract. What
   * belongs here is why the shell needs one at all: every statement leaves through
   * `onQueryExecute`, that callback answers a result set and never says what the statement
   * changed, so a `CREATE OR REPLACE` a person runs in the query editor, or a migration the host
   * runs somewhere this package cannot see, was invisible to the counter below.
   *
   * `useImperativeHandle` with no ref is a no-op, so a host that passes none is unchanged.
   */
  useImperativeHandle(ref, () => ({ catalogChanged }), [catalogChanged]);
  const [codeGenPath, setCodeGenPath] = useState<readonly string[] | null>(null);
  /**
   * What the data profiler is open on: the object's path and the id of the connection open then, or null while it is
   * closed; it opens only where the host reads profiles.
   */
  const [profilerOpenedOn, setProfilerOpenedOn] = useState<{
    path: readonly string[];
    connectionId: string | undefined;
  } | null>(null);
  // A path belongs to its connection, so the profiler closes when another one becomes the open one. While rendering and
  // not in an effect: the profiler's own effect would run first and ask the new connection for the old one's object,
  // with the old one's columns, which `conn.schema` still holds until the new reading answers.
  if (profilerOpenedOn !== null && profilerOpenedOn.connectionId !== openConnectionId) setProfilerOpenedOn(null);
  /**
   * What the Test Data dialog was opened on: the object's path and the id of the connection open then, undefined where
   * none was; null while it is closed. Its statement runs only on that connection, for the reason `importOpenedOn` gives.
   */
  const [testDataDraft, setTestDataDraft] = useState<{
    path: readonly string[];
    connectionId: string | undefined;
  } | null>(null);

  // === Save query handler ===
  const handleSaveQuery = useStableCallback(async (name: string, description: string, tags: string[]) => {
    // The dialog is drawn only while it holds what it was opened on, so this is a caller that bypassed it.
    if (saveQueryDraft === null) throw new Error("The Save Query dialog saved without being opened for a connection.");

    if (onSaveQueryProp) {
      try {
        await onSaveQueryProp({
          name,
          query: saveQueryDraft.query,
          description,
          connectionType: saveQueryDraft.type,
          tags,
        });
        setSavedKey((prev) => prev + 1);
        toast({ title: "Query Saved", description: `"${name}" has been added to your saved queries.` });
      } catch (error) {
        const msg = error instanceof Error ? error.message : "Failed to save query";
        toast({ title: "Save Failed", description: msg, variant: "destructive" });
      }
    }
  });

  /**
   * The Saved tab's list: the host's where it passes either save prop, read through `onLoadSavedQueries` and read again
   * after each save (`savedKey`), since a query saved through `onSaveQuery` never reaches the browser's store; the
   * browser's store only where it passes neither.
   */
  const savesHostQueries = onSaveQueryProp !== undefined;
  const savedQueriesSource = useMemo<SavedQueriesSource | undefined>(
    () => (savesHostQueries || onLoadSavedQueries !== undefined ? { load: onLoadSavedQueries } : undefined),
    [savesHostQueries, onLoadSavedQueries],
  );

  // === Modal handlers (handed to `StudioModals`) ===
  const closeSaveQuery = useCallback(() => setSaveQueryDraft(null), []);
  const closeImport = useCallback(() => setImportOpenedOn(null), []);
  const { setSafetyCheckQuery, executeDialogStatement } = queryExec;
  const closeSafety = useCallback(() => setSafetyCheckQuery(null), [setSafetyCheckQuery]);
  // Bound to the connection the statement was confirmed for: the adapter runs nothing on another one.
  const proceedSafety = queryExec.proceedSafetyCheck;
  const closeCodeGen = useCallback(() => setCodeGenPath(null), []);
  const closeProfiler = useCallback(() => setProfilerOpenedOn(null), []);
  const closeTestData = useCallback(() => setTestDataDraft(null), []);
  /**
   * The import dialog's run. While no connection is open, the host's list having closed the one the dialog was opened
   * on, the import is refused through the dialog's failure channel, so the dialog stays open and says why rather than
   * closing as if the rows landed. Otherwise the adapter runs it only on the connection the dialog was opened on and
   * answers its outcome: a run the host failed or the adapter refused, another connection being the open one included,
   * hands the dialog its sentence through `onFailure`, so the dialog stays open with the words and the mapping, and any
   * other run closes it.
   */
  const runImport = useCallback(
    async (sql: string, onFailure: (message: string) => void) => {
      // The dialog is drawn only while it holds what it was opened on, so this is a caller that bypassed it.
      if (importOpenedOn === null) throw new Error("The Import dialog ran a statement without being opened.");
      if (conn.activeConnection === null) {
        onFailure(IMPORT_WITHOUT_CONNECTION_SENTENCE);
        return false;
      }
      return executeDialogStatement(sql, importOpenedOn.connectionId, onFailure);
    },
    [importOpenedOn, conn.activeConnection, executeDialogStatement],
  );
  /**
   * The Test Data dialog's run, only on the connection the dialog was opened on. It answers as the import dialog's run
   * does (#1396, #3316): a run the host failed or the adapter refused, another connection being the open one included,
   * hands the dialog its sentence through `onFailure`, so the dialog stays open with the statement, the row count and
   * the words, and any other run closes it.
   */
  const runTestData = useCallback(
    (sql: string, onFailure?: (message: string) => void) => {
      // The dialog is drawn only while it holds what it was opened on, so this is a caller that bypassed it.
      if (testDataDraft === null) throw new Error("The Test Data dialog ran a statement without being opened.");
      return executeDialogStatement(sql, testDataDraft.connectionId, onFailure);
    },
    [testDataDraft, executeDialogStatement],
  );
  // The embedded shell never talks to the AI safety route; it answers its own analysis.
  const analyzeSafety = useCallback(
    async () => ({
      riskLevel: "high" as const,
      summary: "Potentially dangerous query detected",
      warnings: [
        {
          type: "destructive",
          severity: "high",
          message: "This query may modify or delete data",
          detail: "Review carefully before proceeding.",
        },
      ],
      affectedRows: "unknown",
      cascadeEffects: "unknown",
      recommendation: "Review this query carefully before proceeding.",
    }),
    [],
  );

  // === Export results (shared writers; this shell applies no masking) ===
  const buildExportSource = useCallback((): ResultExportSource | null => {
    if (!tabMgr.currentTab.result) return null;
    return {
      rows: tabMgr.currentTab.result.rows,
      fields: tabMgr.currentTab.result.fields,
      tabName: tabMgr.currentTab.name,
      // The statement that fetched these rows names their table when it reads exactly one (#1386).
      query: tabMgr.currentTab.resultQuery,
      // Was missing from this callback's dependencies, so a SQL export written
      // after the host switched connections quoted its literals for whichever
      // engine happened to be active on the first render. A SQL form of an engine
      // whose package writes its SQL is asked of the host's server, or refused
      // where the host declares no SQL writer (`buildResultFile` below).
      engine: activeEngine ?? undefined,
      // The host's own declared column types (`use-query-adapter` carries them),
      // which the DDL form prefers over a type guessed from a value.
      columnTypes: tabMgr.currentTab.result.columnTypes,
    };
  }, [tabMgr.currentTab, activeEngine]);

  const { sqlWriter } = conn;
  /**
   * The writer of `connection`'s SQL through the host's `writeEngineSql` (the adapter's `sqlWriter`), or undefined where
   * the host declares none. Its `inputBytes`, `SQL_WRITING_BODY_MAX_BYTES` of JSON, is the budget the result export's
   * chunker splits its inputs to; Schema Diff hands its whole diff to `write`. Stable, so a host that rebuilds
   * `onObjectsFetch` on each render does not have Schema Diff ask it for the same migration again.
   */
  const hostSqlWriter = useStableCallback((connection: DatabaseConnection): ServerSqlWriter | undefined =>
    sqlWriter === undefined
      ? undefined
      : {
          write: <I extends SqlWritingInput>(input: I) => sqlWriter(connection, input),
          inputBytes: SQL_WRITING_BODY_MAX_BYTES,
        },
  );
  /**
   * The file `format` writes of the tab's rows, or null where there is none. A SQL form of an engine whose provider
   * package writes its typed cells or column types (`sqlExportWrittenOnServer`) is asked of the host's server through
   * its `writeEngineSql` (the adapter's `sqlWriter`), in row chunks of at most `SQL_WRITING_BODY_MAX_BYTES` of JSON
   * each, and answered as a promise; where the host declares no SQL writer, or its server refuses, the toast carries
   * the sentence and nothing is written. Every other file is written in the browser at once, as before.
   */
  const buildResultFile = useCallback(
    (
      format: ResultExportFormat,
      csvDelimiter?: CsvDelimiter,
    ): ResultExportFile | null | Promise<ResultExportFile | null> => {
      const source = buildExportSource();
      if (source === null) return null;
      if (!sqlExportWrittenOnServer(format, source)) return buildResultExport(format, { ...source, csvDelimiter });
      const connection = conn.activeConnection;
      const writer = connection === null ? undefined : hostSqlWriter(connection);
      return buildResultFileWith(format, { ...source, csvDelimiter }, writer).catch((error: unknown) => {
        toast({
          title: "SQL export refused",
          description: error instanceof Error ? error.message : String(error),
          variant: "destructive",
        });
        return null;
      });
    },
    [buildExportSource, hostSqlWriter, conn.activeConnection, toast],
  );

  const exportResults = useCallback(
    (format: ResultExportFormat, _hydrated?: unknown, csvDelimiter?: CsvDelimiter) => {
      withResultFile(buildResultFile(format, csvDelimiter), (file) =>
        downloadText(file.content, file.mimeType, `query_result_export.${file.extension}`),
      );
    },
    [buildResultFile],
  );

  /**
   * The same rows, in the same format, onto the clipboard (#701).
   *
   * Built from the same function as the file above, so the two cannot come to disagree
   * about what a format means. The byte-order mark is the one thing they do not share:
   * `downloadText` adds it for a spreadsheet reading bytes off disk, and a paste
   * carrying it would open with an invisible character wherever it landed.
   *
   * The outcome is reported only once the write has one (B43). `writeToClipboard` falls
   * back to the editing command where there is no secure context, and when both routes
   * are gone the user is told rather than left to find an empty clipboard mid-paste.
   */
  const copyResults = useCallback(
    (format: ResultExportFormat, _hydrated?: unknown, csvDelimiter?: CsvDelimiter) => {
      withResultFile(buildResultFile(format, csvDelimiter), (file) => {
        void writeToClipboard(file.content).then((copied) => {
          if (copied) toast({ title: `Copied ${file.extension.toUpperCase()} to clipboard` });
          else
            toast({
              title: "Could not copy to clipboard",
              description: "Select the text and copy it yourself, or export the result as a file.",
              variant: "destructive",
            });
        });
      });
    },
    [buildResultFile, toast],
  );

  /**
   * The one rule every tab-opening gesture in this shell is refused by, in one place (D82).
   *
   * Five handlers below ask it and there is no sixth spelling of the answer, which is the point:
   * the defect this guard exists for was one funnel guarded and its neighbour on the same tree
   * left open, and five copies of `if (applyInFlight) { setRefusedWhileApplying(true); return; }`
   * is that defect waiting to be written again. `true` means the caller must return without doing
   * anything; the caller does the returning, because a guard that swallowed the gesture itself
   * would have to know what each one returns.
   */
  const refuseWhileApplying = useCallback((): boolean => {
    if (!applyInFlight) return false;
    setRefusedWhileApplying(true);
    return true;
  }, [applyInFlight]);

  /**
   * The refusal of a tree click, of Generate Query and of a row action on an engine whose requests
   * the host cannot write (`requestUnavailable`): drawn in the request line, and `true` means the
   * caller returns without doing anything, as `refuseWhileApplying` does.
   */
  const refuseUnwritableRequest = useCallback((): boolean => {
    if (!requestUnavailable || openConnectionId === undefined) return false;
    setRequestRefusal({ connectionId: openConnectionId, sentence: SERVER_REQUEST_UNAVAILABLE_SENTENCE });
    return true;
  }, [openConnectionId, requestUnavailable]);

  // === Table click handler ===
  /**
   * Open and run the statement for one object, addressed by its PATH (#789).
   *
   * REFUSED while an object apply is in flight, on the same rule and through the same surface as
   * the new-tab shortcut below (D82). `handleTableClick` ends with `setActiveTabId(newId)` and this
   * shell renders the Source pane only for an ACTIVE Source tab, so an unguarded activation
   * unmounts the pane and takes the dialog with it after the host's statement has been sent, which
   * is the loss D82 records.
   *
   * THE GUARD IS HERE BECAUSE THE REACHABILITY ARGUMENT IS A COVERING OVERLAY AND NOT AN ABSENCE.
   * Measured: no reader can take this gesture in that window today, because this shell renders no
   * command palette (the standalone shell's second door, enumerated below) and the Radix modal
   * covers and aria-hides the object tree. But a cover is a fact about one render of one host's
   * page, not about this handler: the host owns `className` and every wrapper above this box, and
   * an unmeasured "nothing else can reach this" is the class D82 was filed over. The standalone
   * shell guards its equivalent door in `src/components/Studio.tsx`, and one funnel refusing on two
   * different rules in two shells is the drift the guard prevents.
   */
  const onTableClick = useCallback(
    (path: readonly string[]) => {
      if (refuseUnwritableRequest()) return;
      if (refuseWhileApplying()) return;
      tabMgr.handleTableClick(path, queryExec.executeQuery);
    },
    [refuseUnwritableRequest, refuseWhileApplying, tabMgr, queryExec.executeQuery],
  );

  /**
   * A row activated in the object tree (#789), gated on the kind's declared ROLE for the
   * reason `src/components/Studio.tsx` gives: the click generates a query and executes
   * it, and a routine is not a thing to select from.
   *
   * The host declares the capabilities per connection here, so `metadata` is null
   * whenever it declared none, and a tree is not rendered at all in that case.
   */
  const onObjectClick = useCallback(
    (object: DatabaseObject) => {
      const capabilities = conn.metadata?.capabilities;
      if (capabilities === undefined) return;
      if (relationKindIds(capabilities).includes(object.kind)) {
        onTableClick(object.path);
        return;
      }
      /*
       * A NON-RELATION row whose kind declares an ACTIVATING row action runs it, ahead of its source,
       * as `src/components/Studio.tsx` does: a pod row runs its Logs. Refused on the same rules
       * as the menu's row action, because it opens and activates a tab too.
       */
      const activation = activationRowActionForKind(capabilities, object.kind);
      if (activation !== undefined) {
        if (refuseUnwritableRequest()) return;
        if (refuseWhileApplying()) return;
        tabMgr.activateRowAction(object, activation.id, queryExec.executeQuery);
        return;
      }
      /*
       * A NON-RELATION row whose kind declares source opens its Source tab (#789 Phase 2).
       *
       * The same arms `src/components/Studio.tsx` writes, with ONE conjunct this
       * shell adds: the host must have declared a source read. Without one the viewer would
       * fall through to its default, which is this application's own route, and this package
       * ships none - which is B76 exactly, an action that cannot succeed on any connection.
       * So a host that implements nothing keeps the Phase 1 behaviour, where activating a
       * routine row does nothing at all.
       *
       * The gate is the DECLARATION and never the kind id, exactly as the branch above is.
       */
      if (conn.sourceReader !== undefined && kindHasSource(capabilities, object.kind)) {
        // REFUSED on the same rule as the relation branch above, and this is the branch that
        // carries the sharper loss: `openSourceTab` FOCUSES a Source tab already open for another
        // object, so the pane does not merely unmount, it re-addresses under a dialog whose
        // statement has already gone out.
        if (refuseWhileApplying()) return;
        tabMgr.openSourceTab(object);
      }
    },
    [
      conn.metadata,
      conn.sourceReader,
      onTableClick,
      queryExec.executeQuery,
      refuseUnwritableRequest,
      refuseWhileApplying,
      tabMgr,
    ],
  );

  /**
   * The active tab's source address, whether or not this shell can still READ one (#789).
   *
   * THIS OVERTURNS THE FIRST ANSWER, which conjoined `conn.sourceReader !== undefined` and read
   * the tab as an ORDINARY one when the host stopped declaring `readObjectSource`. Half of that
   * reasoning was right and is kept: the viewer's own default reader posts to
   * `/api/db/objects/source`, this package ships no routes, so the pane must never fall through
   * to it. What it got wrong is what a person then SAW. A Source tab's text is never persisted,
   * only its address, so the tab came back named `Source: app.order_total(integer)` holding an
   * EMPTY, EDITABLE editor with a live Run button, which is the empty-editor hazard this whole
   * phase exists to prevent: an empty editor reads as "there is no source", and a user who types
   * over it deletes the object.
   *
   * So the address stands on its own and the pane stays a pane. Every consumer below is still
   * consistent, because they all read THIS value: no Run button, no toolbar and no statement
   * loader on a Source tab, whatever the host currently declares. What the host's absence
   * changes is the one thing it really means, which is that there is nothing to read with, and
   * `sourceFailure` below says so in the viewer's own grammar.
   */
  const sourceTab = tabMgr.currentTab.source;

  /**
   * What the pane shows when the host has stopped reading definitions (#789).
   *
   * The tab's OWN failure first, because it is the engine's or the host's sentence about a read
   * that really happened, and ours would overwrite a fact with a circumstance.
   *
   * Ours only when there is NOTHING TO SHOW, which is also what makes this load-bearing rather
   * than cosmetic: with no document, no failure and no reader, the viewer would issue its read
   * through `httpSourceReader` and ask a route that does not exist in this package. A failure
   * makes `needsRead` false, so no read is issued at all and the pane refuses instead.
   *
   * A definition ALREADY IN HAND is left on screen. It was read from the engine a moment ago and
   * a host handing a new reader object on a render is not a reason to throw a real definition
   * away; what it must not become is an editor with a Run button, and it does not.
   *
   * THE PATH THIS COVERS THAT NOTHING USED TO REACH, and it is now the second load-bearing
   * reason for the conjunction rather than a note about a later change: a tab holding a document
   * whose state is CLEARED while the host declares no reader would send the viewer's default
   * `httpSourceReader` at `/api/db/objects/source`, which this package does not ship. The only
   * control that clears one is the viewer's stale banner, and until this phase this shell passed
   * a hardcoded `refreshToken={0}`, so nothing was ever marked stale and the banner was never
   * drawn. It counts its OWN applies now, so the banner is reachable and so is its control. What
   * makes the clear safe is that this failure is non-undefined in the SAME render: `needsRead` in
   * `ObjectSourceView` is `document === undefined && failure === undefined`, so no read is issued
   * at all and the pane refuses instead. `tests/components/studio/embedded-source.test.tsx`
   * drives clear-then-withdraw and asserts that not one request left this shell.
   */
  const sourceFailure =
    sourceTab?.failure ??
    (conn.sourceReader === undefined && sourceTab?.document === undefined
      ? "This host no longer reads object definitions, so this definition cannot be read here."
      : undefined);

  /**
   * What every statement entry point OUTSIDE the editor pane is handed while a Source tab is
   * active (#789 Phase 2).
   *
   * The pane below branches around the toolbar AND the editor together, so a Source tab draws
   * no Run button. That covers the editor and nothing else, and this shell has exactly one
   * other entry point in the class, which is an entry point that reads or WRITES the active
   * tab's statement: `BottomPanel`'s `onLoadQuery`, which is rendered outside that branch and
   * is wired inside the panel to both `QueryHistory`'s and `SavedQueries`' `onSelectQuery`.
   * Without this, opening History over a Source tab and clicking a past query wrote a statement
   * onto a tab whose pane shows a read-only definition, and `use-tab-manager` persists it.
   *
   * `DataImportModal` and `TestDataGenerator` are deliberately NOT gated, on the same reasoning
   * the standalone shell states: they run THEIR OWN statement aimed at an object the reader
   * picked, through the adapter's `executeDialogStatement`, which never writes the tab's `query`,
   * and the result lands in the panel below the definition.
   */
  const runsTheActiveTab = sourceTab === undefined;

  const { activeTabId } = tabMgr;
  /**
   * What the source viewer writes back onto the tab it is mounted in (#789 Phase 2).
   *
   * MERGED BY SPREAD, so an explicitly-undefined key in the patch is a CLEAR rather than a
   * no-op, which is how the stale banner's re-read control puts the tab back into the state the
   * viewer reads from. STABLE across renders, because the viewer's read effect lists it among
   * its dependencies. Addressed by tab ID and not by `currentTab`, because an answer can land
   * after the reader has switched tabs and the patch belongs to the tab that asked for it.
   *
   * MEASURED, because a mutation asked the question: the tab this addresses is always the tab
   * that ASKED, even for an answer that lands after a switch, since the viewer holds the
   * `onChange` it was handed when it issued the read and that closure captured the then-active
   * id. So the `tab.source !== undefined` half is a shape guard the shell cannot currently make
   * false, and deleting it fails no test. It is kept rather than trimmed because it is what
   * makes the spread safe if a later patch ever reaches a tab that is not a Source tab, and
   * because `src/components/Studio.tsx` writes this identically: one writer shape across both
   * shells is worth more than one conjunct removed from one of them (#789).
   */
  const onSourceChange = useCallback(
    (patch: ObjectSourcePatch) => {
      setTabs((previous) =>
        previous.map((tab) =>
          tab.id === activeTabId && tab.source !== undefined ? { ...tab, source: { ...tab.source, ...patch } } : tab,
        ),
      );
    },
    [setTabs, activeTabId],
  );

  /**
   * What this shell does after an apply that CHANGED the addressed object (#789 Phase 3).
   *
   * IT MOVES ITS OWN COUNTER AND CLEARS THE TAB, in one handler, which is what
   * `src/components/Studio.tsx` does for the same gesture. React commits both writes together, so
   * the pane re-renders once with `refreshToken = n+1` AND `document === undefined`, its read
   * effect issues a fresh read recording `tokenAtRead = n+1`, and the landed read writes
   * `readAtToken = n+1`. The tab that applied is therefore NOT marked stale, while every other open
   * Source tab is: the tab that applied knows what happened, the others know only that something
   * did.
   *
   * THIS OVERTURNS THE FIRST ANSWER, WHICH CLEARED NOTHING, and the reason it gave is written out
   * here because the reason is what was wrong rather than the taste. It said an automatic clear
   * "would leave a tab with no document, no failure and no reader, which is the one state that
   * would send the viewer's default reader at a route this package does not ship", and then said
   * `sourceFailure` above closes that door in the same render. It does, and a reason discharged
   * three lines below itself decides nothing. What the old behaviour actually produced is what
   * decided it: the reader was left looking at the definition the object NO LONGER HOLDS, under an
   * invitation to press "Read again", because a moved counter re-reads nothing on its own.
   * `needsRead` in `ObjectSourceView` is `document === undefined && failure === undefined`, so the
   * counter alone only makes `stale` true and draws the banner over stale bytes.
   *
   * THE WITHDRAWAL PATH IS DRIVEN AND NOT ARGUED. `tests/components/studio/embedded-source.test.tsx`
   * applies successfully and has the host withdraw `readObjectSource` in the same act the answer
   * lands: `sourceFailure` answers its sentence, `needsRead` is false, the pane refuses in the
   * viewer's own grammar, and not one request leaves this shell. That is the hazard the old reason
   * named, measured rather than reasoned about.
   *
   * NO TOAST, which is the one place the two shells still differ, and it is a measurement rather
   * than an omission. `src/components/Studio.tsx` announces the re-read with
   * `toast({ title: "Applied. Reading the definition again." })`, and `useToast` is a wrapper over
   * `sonner`, whose toasts render only into a mounted `<Toaster />`. That component is mounted in
   * `src/app/layout.tsx`, which belongs to the standalone application; `src/exports/` re-exports no
   * Toaster and this shell mounts none. The package depends on `sonner` `^2`, though, so a host that
   * mounts a sonner `<Toaster />` shows this shell's toasts when its `sonner` resolves to the same
   * copy as the package's (sonner keeps its toasts in one module-level state, so two copies are two
   * states), and a host that mounts none shows nothing. A toast is therefore never the only signal
   * here: the same call in this file would reach only some hosts. MEASURED: added here, it killed zero tests in
   * `tests/components/studio/embedded-source.test.tsx` while deleting the clear killed three and
   * deleting the counter killed one. What announces the re-read here is the pane's own
   * `object-source-loading` region, which is an `output` element carrying an implicit
   * `role="status"`, so a screen reader is told the same thing by the surface that knows it.
   * A failed query run follows the same rule: `useQueryAdapter` still raises its toast, and what
   * every host's user sees is the results panel's own `run-failure` block, rendered from the
   * tab's `runError` in place of the previous run's rows. Because a host's Toaster shows what this
   * shell raises, the adapter raises no invitation to star the project (#3744).
   *
   * The DRAFT is not dropped here either. The pane drops it itself, keyed on the part its plan
   * was built for, which is a key this shell does not hold and must not guess.
   */
  const handleApplied = useCallback(() => {
    catalogChanged();
    onSourceChange({ document: undefined, failure: undefined, readAtToken: undefined, readAt: undefined });
  }, [catalogChanged, onSourceChange]);

  /**
   * The mirror, which also RETIRES the sentence the refusal left on screen (D82).
   *
   * The pane calls this with `false` both when the answer lands and when it unmounts, so the
   * refusal cannot outlive the window that raised it, and a reader who pressed the shortcut while
   * waiting is not left reading advice about a dialog that is gone.
   */
  const onApplyInFlightChange = useCallback((inFlight: boolean) => {
    applyInFlightNow.current = inFlight;
    setApplyInFlight(inFlight);
    if (!inFlight) setRefusedWhileApplying(false);
  }, []);

  const { addTab, openQueryTab } = tabMgr;

  /**
   * The new-tab shortcut, REFUSED while an object apply is in flight, and answered out loud (D82).
   *
   * MEASURED on THIS shell and not carried over from the standalone one. `StudioTabBar` registers
   * the shortcut on `document` on purpose, so it works while Monaco owns focus (#745), and a
   * keydown from a control inside the apply dialog reaches that listener even though Radix has
   * aria-hidden and covered the strip. `addTab` ends with `setActiveTabId(newId)` and this shell
   * renders the Source pane only for an ACTIVE Source tab, so the new Query tab unmounted the pane
   * and took the dialog with it after the host's statement had been sent: the held `conflict` then
   * rendered nothing at all, and the one outcome that still reached the reader was `applied`,
   * through `onApplied`, which is the outcome they did not need to be told about.
   *
   * WHAT ELSE IS REACHABLE IN THIS WINDOW, ENUMERATED BY MEASUREMENT, because an unmeasured
   * "nothing else can reach this" is the mistake D82 was filed over. The dialog refuses every exit
   * it owns while `applying`: no close button, no Escape, no press outside. Everything else is
   * enumerated in two passes, KEYDOWN and CLICK, because the first pass alone answered a narrower
   * question than the paragraph claimed and a click moves the active tab here too.
   *
   * THE CLICK PASS first, since it is the larger one. Every mover of the active tab is a
   * `setActiveTabId` in `src/hooks/use-tab-manager.ts`, and `grep -n "setActiveTabId(" ` there
   * answers eleven calls: the four that restore a workspace at mount, which no gesture reaches,
   * `reopenClosedTab`, which is reached only from the Undo toast and this shell mounts no
   * `<Toaster />` for the reason `handleApplied` records, and SIX gestures. Those six are `addTab`,
   * `handleTableClick`, `handleGenerateSelect`, `openSourceTab` (twice, mint and focus), `closeTab`
   * and the setter `StudioTabBar` is handed directly. Four are refused here, all through
   * `refuseWhileApplying` above: this handler, `onTableClick`, and the row menu's
   * `onGenerateSelect` and `onViewSource`, the last of which the tree activation in
   * `onObjectClick` shares. Each is driven under the overlay in
   * `tests/components/studio/embedded-source.test.tsx`, by a DOM click on a row the Radix modal
   * has aria-hidden and covered, which is the one path that still reaches them.
   *
   * ONE OPEN IS DEFERRED PAST ITS GESTURE: on an engine whose provider package writes its requests,
   * `handleTableClick`, `handleGenerateSelect` and the row actions open their tab only when the host's
   * request writer answers, which can be after an apply began. That answer is refused by the same rule,
   * in `writeServerRequest` and `writeServerRowAction` above, which raise this refusal and open nothing;
   * `tests/components/studio/embedded-object-request.test.tsx` drives it.
   *
   * THE TAB STRIP'S OWN TWO ARE DELIBERATELY NOT REFUSED, and this is a decision with a cost
   * rather than a door nobody looked at. `onSetActiveTabId` and `onCloseTab` on `StudioTabBar`
   * below both move the active tab and both unmount this pane with the host's statement already
   * sent. They are left open because they are the reader's only way out of an apply that never
   * answers: the dialog refuses every exit it owns while `applying`, so a host whose `apply`
   * never settles would otherwise leave a shell in which no gesture works at all. The four
   * refusals above are gestures that open or focus ANOTHER tab, which is a loss the reader did not
   * ask for; the strip is the one place they say "leave this". The cost if that is the wrong call:
   * a reader who presses a tab under an overlay that stopped covering it loses the dialog and the
   * outcome of a statement already sent, exactly as D82 describes. `src/components/Studio.tsx`
   * leaves the same two open, so the two shells do not disagree.
   *
   * THE KEYDOWN PASS. What the dialog cannot refuse is a global listener, and
   * `grep -rE 'addEventListener\(\s*"keydown' src` answers six, of which exactly one can move
   * the active tab here:
   *
   * - `StudioTabBar` in `src/components/studio/StudioTabBar.tsx`, on `document`: the new-tab shortcut, which is
   *   the one this handler guards. It opens a tab and `addTab` activates it.
   * - `src/components/DataProfiler.tsx` (its Escape effect), on `document`, and MOUNTED BY THIS SHELL below only where
   *   the host declared `readObjectProfile`. It is bound only while the profiler is open, answers an unhandled Escape
   *   alone, closes only the profiler and moves no tab.
   * - `src/components/CodeGenerator.tsx`, on `document`, and MOUNTED BY THIS SHELL below. It is
   *   bound only while the generator is open, answers an unhandled Escape alone, closes only that
   *   modal and moves no tab (#879).
   * - `src/components/TestDataGenerator.tsx`, on `document`, and MOUNTED BY THIS SHELL when the host
   *   turns on `testDataGenerator`. It is bound only while the generator is open, answers an
   *   unhandled Escape alone, closes only that modal and moves no tab (#3748).
   * - `ShortcutsDialog` in `src/components/ShortcutsDialog.tsx`, on `document` (#746), mounted by the standalone
   *   shell (`StudioOverlays.tsx`) and by `DataProfiler.tsx` while it is open, which this shell mounts only as above.
   *   It answers `?` alone, opens a dialog of shortcut labels, and moves no tab.
   * - `CommandPalette` in `src/components/CommandPalette.tsx`, on `document`, whose table rows call
   *   `handleTableClick` and DO move the active tab. That is the standalone shell's second gesture
   *   in D82, and this shell renders no palette. It is still the reason `onTableClick` above now
   *   carries the same guard: what keeps that door shut here is a covering overlay and a component
   *   this shell happens not to render, and neither is an absence.
   *
   * REFUSED IS NOT SWALLOWED, and on this shell that costs a surface rather than a toast. A
   * keystroke that does nothing and says nothing reads as a broken shortcut. `useToast` wraps
   * `sonner`, whose toasts render only into a mounted `<Toaster />`; this package re-exports none
   * and this shell mounts none, for the reason `handleApplied` above records, so the standalone
   * shell's toast would reach only a host that mounts its own. The refusal is therefore rendered by
   * this shell itself, as a live region, below.
   *
   * WHY REFUSE THE KEYSTROKE RATHER THAN KEEP THE PANE MOUNTED, chosen and not defaulted into, and
   * it is the same choice `src/components/Studio.tsx` made for the same seam: this shell renders
   * one pane, `onSourceChange` addresses `activeTabId`, and a second mounted pane would need its
   * own per-tab patch channel and a second live read, while the dialog it kept alive would be
   * drawn over a Query tab the reader had just asked for.
   *
   * The `+` button takes the same handler. It is covered by the modal and cannot be pressed in
   * this window, so the guard is unreachable through it, but one gesture and its keyboard twin
   * refusing on different rules is the drift this handler exists to prevent.
   */
  const handleAddTab = useCallback(() => {
    if (refuseWhileApplying()) return;
    addTab();
  }, [addTab, refuseWhileApplying]);

  /**
   * Schema Diff's source in this shell: the host's connections, a connection's objects through the host's
   * `onSchemaFetch`, and a migration Studio's server writes through the host's `writeEngineSql`, because a host serves
   * none of the routes standalone Studio's diff goes through. A connection whose engine the catalog does not serve is
   * refused by name first, as the standalone read refuses it. The reader is stable, so a host that rebuilds
   * `onSchemaFetch` on each render starts no new read.
   */
  const readSchemaForDiff = useStableCallback(async (target: DatabaseConnection, catalog: ClientCatalog) => {
    servedEngine(catalog, target.type);
    return { objects: [...(await onSchemaFetch(target.id))] };
  });
  const schemaDiffSource = useMemo<SchemaDiffSource>(
    () => ({
      connections: conn.connections,
      read: readSchemaForDiff,
      targetKey: diffTargetKey,
      sqlWriter: hostSqlWriter,
    }),
    [conn.connections, readSchemaForDiff, hostSqlWriter],
  );

  /** Schema Diff's "Open in Editor" (#3592). It opens and activates a tab, so it is refused on the same rule. */
  const openMigrationInEditor = useCallback(
    (sql: string) => {
      if (refuseWhileApplying()) return;
      openQueryTab(sql);
    },
    [openQueryTab, refuseWhileApplying],
  );

  /**
   * The row menu's actions in THIS shell (U22, #789).
   *
   * The two modals below are mounted here and had nothing able to set their table once
   * the tree replaced the flat explorer, and `handleGenerateSelect` had no caller left in
   * this file at all. Each one follows the SAME feature flag as the modal it opens, so a
   * host that turned a feature off is not offered a menu item that opens nothing.
   *
   * Profile is offered only where the host declared `readObjectProfile` (#3750): without it the
   * profiler would read through Studio's own `/api/db/profile`, which a host does not serve
   * (#3739). Its AI summary is asked of the host's `onDescribeSchema`, and withheld without it
   * (`describeSchema` above).
   *
   * Per-table maintenance and creating a table are deliberately absent: this shell mounts
   * neither destination, and passed `onOpenMaintenance={noop}` and
   * `onCreateTableClick={undefined}` to the flat explorer before any of this. An absent
   * handler is an item the tree does not draw.
   *
   * Built inline, the same way `src/components/Studio.tsx` builds its own, so the two shells
   * do not disagree about one prop. A `useMemo` stood here and held nothing: `useTabManager`
   * returns a fresh object literal on every render, so `tabMgr` in the dependency list made
   * the memo recompute every time and the identity it was supposed to preserve changed
   * anyway. Memoising this for real means memoising what it closes over first, in both
   * shells, which is a change to those hooks rather than to this line.
   */
  const objectActions: TreeRowActionHandlers = {
    // Why Studio writes no generated statement for the active engine's objects, or null: the row menu draws Generate
    // Query and Generate Count Query disabled with it.
    statementsRefused: requestUnavailable
      ? SERVER_REQUEST_UNAVAILABLE_SENTENCE
      : generatorRefusalFor(activeEngine, conn.metadata?.capabilities),
    /*
     * REFUSED while an apply is in flight, like every other gesture that moves the active tab
     * (D82). `handleGenerateSelect` mints a `Query: <object>` tab and activates it, and this row
     * menu hangs off the SAME tree rows the activation above does, so it is reachable by exactly
     * the path that one is. The two modal openers below move no tab and are not guarded: they
     * set a path this shell renders a modal from, and the Source pane stays mounted behind it.
     */
    onGenerateSelect: (object) => {
      if (refuseUnwritableRequest()) return;
      if (refuseWhileApplying()) return;
      tabMgr.handleGenerateSelect(object.path);
    },
    onGenerateCount: (object) => {
      if (refuseWhileApplying()) return;
      tabMgr.handleGenerateCount(object.path);
    },
    onGenerateCode: features.codeGenerator ? (object) => setCodeGenPath(object.path) : undefined,
    onProfileObject:
      profileReader === undefined
        ? undefined
        : (object) => setProfilerOpenedOn({ path: object.path, connectionId: openConnectionId }),
    onGenerateTestData: features.testDataGenerator
      ? (object) => setTestDataDraft({ path: object.path, connectionId: conn.activeConnection?.id })
      : undefined,
    /*
     * Passed ONLY where the host declared a source read (#789 Phase 2). An absent handler is an
     * item the tree does not draw, which is the rule the two handlers above this file already
     * withholds follow, and here it is what keeps a host that implements nothing from being
     * offered an action no route in this package can serve.
     */
    onViewSource:
      conn.sourceReader === undefined
        ? undefined
        : (object) => {
            if (refuseWhileApplying()) return;
            tabMgr.openSourceTab(object);
          },
    /*
     * A row action the provider declared on the row's kind (Describe, Logs) runs in a tab of its own
     * through the host's query callback, like a tree click. It moves the active tab, so it is refused
     * while an apply is in flight, as the two gestures above are; and, as a tree click is, on an
     * engine whose requests the host cannot write (`refuseUnwritableRequest`).
     */
    onRowAction: (object, actionId) => {
      if (refuseUnwritableRequest()) return;
      if (refuseWhileApplying()) return;
      tabMgr.runRowAction(object, actionId, queryExec.executeQuery);
    },
  };

  /** Reads the open connection's schema again, from the schema-error line and from the diagram's failed state. */
  const retrySchemaRead = () => {
    if (conn.activeConnection) void conn.fetchSchema(conn.activeConnection);
  };

  // === No-op callbacks for disabled features ===
  /** What the panel group may hold: below the breakpoint, only the body panel. */
  const isMobile = useIsMobile();

  const noop = useCallback(() => {}, []);

  const { updateCurrentTab } = tabMgr;
  // Stable across keystrokes (X5): the loader gates on a boolean and writes through
  // `updateCurrentTab`, whose identity depends only on the active tab id.
  const handleLoadQuery = useCallback(
    (q: string) => {
      if (!runsTheActiveTab) return;
      updateCurrentTab({ query: q });
    },
    [runsTheActiveTab, updateCurrentTab],
  );

  const tabBarTabs = useTabSummaries(tabMgr.tabs);

  return (
    <div
      data-studio-workspace=""
      // No `dark` class here. The host owns the theme — its <html> carries the
      // class, `useEffectiveTheme()` reads it, and the tokens resolve from it.
      // Pinning it here made the chrome dark while everything that consults the
      // host went light, in a light host only.
      className={cn("flex h-full w-full bg-canvas text-fg overflow-hidden font-sans select-none", className)}
    >
      <ResizablePanelGroup id="workspace-main" orientation="horizontal" className="h-full">
        {/* Sizes are strings on purpose: react-resizable-panels 4 reads a bare
            number as pixels and a unitless string as a percentage. */}
        {/*
          Out of the group below the breakpoint rather than hidden inside it:
          react-resizable-panels 4 applies a `Panel`'s `className` to a NESTED div,
          so `hidden md:block` hid the sidebar's CONTENTS while the panel itself kept
          its 22% of the row — an empty column beside a squeezed body on a host's
          phone viewport. `src/components/Studio.tsx` carries the same guard.
        */}
        {!isMobile && (
          <>
            <ResizablePanel id="workspace-sidebar" defaultSize="22" minSize="15" maxSize="35">
              <Sidebar
                connections={conn.connections}
                activeConnection={conn.activeConnection}
                onSelectConnection={conn.setActiveConnection}
                // No add, edit or delete: the connections are the host's `connections` prop, and a control this
                // shell cannot act on is not drawn (U7).
                onObjectClick={onObjectClick}
                objectActions={objectActions}
                onShowDiagram={features.schemaDiagram ? () => setShowDiagram(true) : undefined}
                metadata={conn.metadata}
                objectScanDeferred={conn.objectScanDeferred}
                onLoadObjects={conn.loadObjects}
                objectSource={conn.objectSource}
                objectReadsColumns={conn.readsColumns}
              />
            </ResizablePanel>
            <ResizableHandle className="w-1 bg-transparent hover:bg-brand-tint/30 transition-colors" />
          </>
        )}
        <ResizablePanel id="workspace-body" defaultSize="78">
          <div className="flex-1 flex flex-col min-w-0 h-full bg-surface">
            {/* No desktop/mobile headers — platform provides its own */}

            {/*
              The adapter's refusal of a host connection whose type names no provider (FND-1): a pick of
              one, a host list that gave the open connection such a type, or a host list with nothing a
              provider can open while it holds such a connection. Drawn here and not toasted,
              because this shell mounts no Toaster (the NO TOAST paragraph above), in the style of the
              Saved tab's import line. In the body rather than the sidebar, so it is shown below the
              mobile breakpoint too, where no sidebar is drawn and only a host list can raise it.
            */}
            {conn.connectionRefusal !== null && (
              <output
                data-testid="workspace-connection-refusal"
                className="flex items-start gap-2 border-b border-hairline bg-warning-tint/10 px-3 py-1.5 text-warning"
              >
                <TriangleAlert strokeWidth={1.5} className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                <span className="min-w-0 text-xs break-words">
                  <span className="font-medium">{conn.connectionRefusal.title}</span>
                  <span className="block text-fg-muted">{conn.connectionRefusal.description}</span>
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-5 px-1.5 ml-auto text-xs text-warning hover:text-fg-bright"
                  onClick={conn.dismissConnectionRefusal}
                >
                  Dismiss
                </Button>
              </output>
            )}

            {/*
              Why the last request of a provider package engine's object opened nothing (`requestRefusal`
              above), drawn here and not toasted for the same reason as the line above it, and in its style.
            */}
            {requestRefusal !== null && (
              <output
                data-testid="workspace-request-refusal"
                className="flex items-start gap-2 border-b border-hairline bg-warning-tint/10 px-3 py-1.5 text-warning"
              >
                <TriangleAlert strokeWidth={1.5} className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                <span className="min-w-0 text-xs break-words">{requestRefusal.sentence}</span>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-5 px-1.5 ml-auto text-xs text-warning hover:text-fg-bright"
                  onClick={() => setRequestRefusal(null)}
                >
                  Dismiss
                </Button>
              </output>
            )}

            {/*
              Why the open connection's schema read was rejected (#3749): the host's `onSchemaFetch` message, which
              standalone Studio raises as a "Schema Error" toast. Drawn here and not toasted for the same reason as the
              lines above, and in their style, so it is stated at every width without the diagram being opened. The
              adapter withdraws it when the next read of that connection starts or another connection is opened, and
              never hands over a message about a connection other than the open one, so this line has no Dismiss. In its
              place is Try again, the only way to ask for the read where no diagram is offered (#3765).
            */}
            {conn.schemaError !== null && (
              <output
                data-testid="workspace-schema-error"
                className="flex items-start gap-2 border-b border-hairline bg-warning-tint/10 px-3 py-1.5 text-warning"
              >
                <SchemaReadFailure message={conn.schemaError} />
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-5 px-1.5 ml-auto text-xs text-warning hover:text-fg-bright"
                  onClick={retrySchemaRead}
                >
                  Try again
                </Button>
              </output>
            )}

            <StudioTabBar
              tabs={tabBarTabs}
              activeTabId={tabMgr.activeTabId}
              editingTabId={tabMgr.editingTabId}
              editingTabName={tabMgr.editingTabName}
              onSetActiveTabId={tabMgr.setActiveTabId}
              onSetEditingTabId={tabMgr.setEditingTabId}
              onSetEditingTabName={tabMgr.setEditingTabName}
              onSetTabs={tabMgr.setTabs}
              onCloseTab={tabMgr.closeTab}
              onAddTab={handleAddTab}
            />

            <main className="flex-1 overflow-hidden relative">
              {/* Schema Diagram overlay */}
              {features.schemaDiagram && (
                <AnimatePresence>
                  {showDiagram && (
                    // A visible fallback and a boundary, for the reason spelled out at
                    // the same mount in `src/components/Studio.tsx`: this is the
                    // heaviest chunk, and it is fetched from whatever base the
                    // embedding host serves the package's assets from.
                    <ChunkBoundary label="The diagram">
                      <React.Suspense
                        fallback={<ViewLoading label="Loading the diagram" className="absolute inset-0 z-20" />}
                      >
                        <SchemaDiagram
                          schema={conn.schema}
                          capabilities={conn.metadata?.capabilities}
                          schemaError={conn.schemaError}
                          isLoadingSchema={conn.isLoadingSchema}
                          onRetrySchema={retrySchemaRead}
                          onClose={() => setShowDiagram(false)}
                        />
                      </React.Suspense>
                    </ChunkBoundary>
                  )}
                </AnimatePresence>
              )}

              {/* Editor area — no mobile database/schema tab panels in embedded mode (no MobileNav to switch to them) */}
              <div className="h-full">
                <div className="h-full">
                  <ResizablePanelGroup id="workspace-editor" orientation="vertical">
                    <ResizablePanel id="workspace-editor-top" defaultSize="40" minSize="20">
                      <div className="h-full flex flex-col">
                        {/*
                          One branch around the toolbar AND the editor together, so a Source tab
                          shows no Run button rather than a disabled one: there is nothing on a
                          definition to run, and a control that is present and refuses is a worse
                          answer than a control that is not there (#789 Phase 2).

                          THE CONNECTION IS NO LONGER PART OF THIS BRANCH, and that conjunct was
                          the third door onto the same hazard (#789 fix round 1). It read
                          `|| conn.activeConnection === null`, on a docblock arguing the state
                          was admitted by the type and not reached by the product. It is
                          reached: a null active connection is a host that handed an empty
                          connections array, which a host does when a person deletes the last
                          connection in its own UI while a Source tab is open, and, since FND-1,
                          also a list in which no connection's type names a provider, or one that
                          retyped the open connection (`use-connection-adapter.ts`).
                          The tab then came back labelled `Source: <name>` over an EMPTY,
                          EDITABLE buffer with a live Run button. The viewer now takes a
                          nullable connection and refuses in its own grammar, so the pane stays
                          a pane and no read is issued for a connection that is gone.
                        */}
                        {sourceTab === undefined ? (
                          <>
                            <QueryToolbar
                              activeConnection={conn.activeConnection}
                              metadata={conn.metadata}
                              isExecuting={tabMgr.currentTab.isExecuting}
                              playgroundMode={false}
                              transactionActive={false}
                              editingEnabled={false}
                              // Withheld, not `noop`: a host that wired no save has
                              // nowhere to save to, and `noop` put a dead Save button
                              // on every embedded surface (U7).
                              // Withheld too while no connection is open, as RUN is disabled then:
                              // a saved query records its connection's type.
                              onSaveQuery={
                                onSaveQueryProp && activeType !== undefined
                                  ? () => setSaveQueryDraft({ type: activeType, query: tabMgr.currentTab.query })
                                  : undefined
                              }
                              // The editor's run target, as the standalone RUN reads it: the selection,
                              // else the statement at the caret, else the whole text.
                              onExecuteQuery={() => queryExec.executeQuery(queryEditorRef.current?.getEffectiveQuery())}
                              onCancelQuery={queryExec.cancelQuery}
                              // Withheld, not `noop`: this shell runs no transaction,
                              // no sandbox and no inline editing, so `transactionActive`
                              // and `editingEnabled` are hardcoded false above and
                              // nothing here can change them. While it passed
                              // `metadata={null}` the group never rendered and `noop`
                              // was invisible; passing the host's real metadata (#427)
                              // would have put three dead buttons on any host that
                              // declares `queryLanguage: "sql"`, with no disabled state
                              // and no tooltip. A withheld callback hides its control.
                              onBeginTransaction={undefined}
                              onCommitTransaction={undefined}
                              onRollbackTransaction={undefined}
                              onTogglePlayground={undefined}
                              onToggleEditing={undefined}
                              onImport={
                                features.dataImport
                                  ? () => setImportOpenedOn({ connectionId: conn.activeConnection?.id })
                                  : undefined
                              }
                            />

                            <div className="flex-1 relative min-h-0">
                              <QueryEditor
                                ref={queryEditorRef}
                                value={tabMgr.currentTab.query}
                                documentId={tabMgr.currentTab.id}
                                onContentChange={(val) => tabMgr.updateTabById(tabMgr.currentTab.id, { query: val })}
                                // RUN's path, handed the statement the editor resolved at the caret.
                                onExecute={(query) => queryExec.executeQuery(query)}
                                language={editorLanguageOfTabType(engineCatalog, tabMgr.currentTab.type)}
                                databaseType={conn.activeConnection?.type}
                                schemaContext={conn.schemaContext}
                                capabilities={conn.metadata?.capabilities}
                                labels={conn.metadata?.labels}
                              />
                            </div>
                          </>
                        ) : (
                          <div className="flex-1 relative min-h-0">
                            <ObjectSourceView
                              connection={conn.activeConnection}
                              path={sourceTab.path}
                              kind={sourceTab.kind}
                              /*
                                The kind's own word from the DECLARATION, falling back to the id:
                                the viewer never derives a label from an id, and in this shell the
                                declaration is the host's, per connection. Both arms are
                                reachable - a host that declared no capabilities renders no tree
                                at all but can still restore a Source tab, and a declaration that
                                does not carry this tab's kind makes `findKind` answer undefined.
                              */
                              kindLabel={
                                (conn.metadata === null
                                  ? undefined
                                  : findKind(conn.metadata.capabilities, sourceTab.kind)?.label) ?? sourceTab.kind
                              }
                              displayName={objectPathLabel(sourceTab.path)}
                              document={sourceTab.document}
                              failure={sourceFailure}
                              activePartId={sourceTab.activePartId}
                              /*
                                A COUNTER THIS SHELL OWNS, and it counts TWO things: an object
                                apply this workspace issued that came back applied (#789 Phase 3),
                                and every `catalogChanged()` the host announces on the published
                                handle (D79). It was the constant zero until this phase, and that
                                was a DECISION and not a stub: the standalone shell increments a
                                catalog-change counter for everything it runs, and this shell runs
                                nothing, because every statement goes out through the host's
                                `onQueryExecute` and nothing reports back what it changed.

                                An apply broke the first half of that premise, because an apply
                                THIS shell issues IS a DDL this shell knows about, and D79 broke
                                the rest of it: the host can now say so itself. So the sentence
                                this block used to carry, that a stale banner means "this
                                workspace changed something" and its absence never means "nothing
                                changed", is REPLACED rather than kept, because it is no longer
                                what the counter counts.

                                WHAT IT COUNTS NOW, and it is still not "everything": an object
                                apply this workspace issued, plus every announcement the host
                                made. The host is the only party that can see a statement it ran
                                through `onQueryExecute` or outside this package altogether, so
                                the absence of a banner means "nothing this workspace ran changed
                                anything, and the host announced nothing" - which is the whole
                                truth for a host that calls the handle, and reads exactly as it
                                did before for a host that does not.
                              */
                              refreshToken={objectRefreshToken}
                              readAtToken={sourceTab.readAtToken}
                              readAt={sourceTab.readAt}
                              readFor={sourceTab.readFor}
                              reader={conn.sourceReader}
                              editingPartId={sourceTab.editingPartId}
                              dirty={sourceTab.dirty}
                              /*
                                WHO performs the apply, and `undefined` for a host that declared
                                no `objectEditor` (#789 Phase 3, discussion #778). Withholding it
                                is what keeps an existing adopter unchanged: with no `onApply` the
                                pane is exactly Phase 2, no bar and no sentence.

                                NOTHING HERE CONSULTS `conn.metadata.capabilities` for the edit
                                gate, and on this shell that matters more than on the standalone
                                one: this shell's declaration is the HOST's own, per connection,
                                and nothing type-checks a host. MEASURED with a stub host during
                                this phase's browser probe: the host declared `package`, the shell
                                drew a `Packages 1` folder for it, and the connected server had
                                no such thing. The affordance travels with the READ instead, on
                                the part, from whoever answered it.
                              */
                              onApply={conn.sourceApplier}
                              /*
                                The window D82 is about, published by the only party that can see
                                it (D82). The pane sends the statement and waits, and the shell
                                mirrors that into `applyInFlight` so `handleAddTab` above can
                                refuse the one document-level gesture that would unmount this pane
                                mid apply. Optional on the pane, so the standalone shell and this
                                one pass the same prop rather than each growing their own.
                              */
                              onApplyInFlightChange={onApplyInFlightChange}
                              onApplied={handleApplied}
                              onChange={onSourceChange}
                            />
                          </div>
                        )}
                      </div>
                    </ResizablePanel>
                    <ResizableHandle className="h-1 bg-fill hover:bg-brand-tint/20" />
                    <ResizablePanel id="workspace-editor-bottom" defaultSize="60" minSize="20">
                      <BottomPanel
                        mode={queryExec.bottomPanelMode}
                        onSetMode={queryExec.setBottomPanelMode}
                        result={tabMgr.currentTab.result}
                        explainPlan={tabMgr.currentTab.explainPlan}
                        explainQuery={queryExec.bottomPanelMode === "explain" ? tabMgr.currentTab.query : undefined}
                        resultQuery={tabMgr.currentTab.resultQuery}
                        runError={tabMgr.currentTab.runError}
                        schema={conn.schema}
                        schemaContext={conn.schemaContext}
                        schemaError={conn.schemaError}
                        activeConnection={conn.activeConnection}
                        metadata={conn.metadata}
                        // Withheld, as the editor is handed no `onExplain`: a plan is built and drawn by Studio's
                        // server, and the host's `onQueryExecute` carries no plan request (#3741).
                        withholdsExplain
                        // Withheld where the host turned charts off (`features.charts`): the Charts tab and the
                        // Dashboard tab, which draws the charts saved from it.
                        withholdsCharts={!features.charts}
                        historyKey={queryExec.historyKey}
                        savedKey={savedKey}
                        maskingEnabled={false}
                        onToggleMasking={undefined}
                        userRole={currentUser?.role}
                        maskingConfig={NOOP_MASKING_CONFIG}
                        offersAiDescribe={describeSchema !== undefined}
                        onDescribeSchema={
                          describeSchema === undefined
                            ? undefined
                            : (input) => describeSchema({ mode: "full", ...input })
                        }
                        editingEnabled={false}
                        pendingChanges={[]}
                        onCellChange={noop as never}
                        onApplyChanges={noop}
                        onDiscardChanges={noop}
                        onLoadQuery={handleLoadQuery}
                        onLoadMore={
                          tabMgr.currentTab.result?.pagination?.hasMore ? queryExec.handleLoadMore : undefined
                        }
                        isLoadingMore={tabMgr.currentTab.isLoadingMore}
                        onExportResults={exportResults}
                        onCopyResults={copyResults}
                        onOpenMigrationInEditor={openMigrationInEditor}
                        schemaDiffSource={schemaDiffSource}
                        savedQueriesSource={savedQueriesSource}
                      />
                    </ResizablePanel>
                  </ResizablePanelGroup>
                </div>
              </div>
            </main>
          </div>
        </ResizablePanel>
      </ResizablePanelGroup>

      {/* Modals — only render those that are feature-enabled. */}
      <StudioModals
        activeConnection={conn.activeConnection}
        schema={conn.schema}
        schemaContext={conn.schemaContext}
        schemaError={conn.schemaError}
        capabilities={conn.metadata?.capabilities}
        databaseType={conn.activeConnection?.type}
        connectionName={conn.activeConnection?.name}
        showSaveQuery={!!onSaveQueryProp}
        saveQueryModalOpen={saveQueryDraft !== null}
        onCloseSaveQuery={closeSaveQuery}
        onSaveQuery={handleSaveQuery}
        defaultQuery={saveQueryDraft?.query ?? ""}
        showImport={features.dataImport}
        importModalOpen={importOpenedOn !== null}
        onCloseImport={closeImport}
        onImport={runImport}
        safetyCheckQuery={queryExec.safetyCheckQuery}
        safetyCheckTypedConfirmation={queryExec.safetyCheckTypedConfirmation}
        onCloseSafety={closeSafety}
        onProceedSafety={proceedSafety}
        onAnalyzeSafety={analyzeSafety}
        showCodeGenerator={features.codeGenerator}
        codeGenPath={codeGenPath}
        onCloseCodeGen={closeCodeGen}
        showTestDataGenerator={features.testDataGenerator}
        testDataPath={testDataDraft?.path ?? null}
        onCloseTestData={closeTestData}
        onExecuteTestData={runTestData}
        writeTestDataRequest={writeTestDataRequest}
        profiler={
          profileReader === undefined
            ? undefined
            : {
                path: profilerOpenedOn?.path ?? null,
                onClose: closeProfiler,
                // The masking the shell hands its results grid, so the profiler masks the columns the grid masks.
                masking: { config: NOOP_MASKING_CONFIG, enabled: false, role: currentUser?.role },
                onProfile: ({ connectionId, tablePath, columns }) =>
                  profileReader(connectionId, { path: tablePath, columns }),
                offersAiSummary: describeSchema !== undefined,
                onDescribeSchema:
                  describeSchema === undefined
                    ? undefined
                    : ({ schemaContext }) =>
                        describeSchema({
                          mode: "table",
                          schemaContext,
                          databaseType: conn.activeConnection?.type,
                        }),
              }
        }
      />

      {/*
        The refusal, said where an adopter can actually read it AND where it can be announced (D82).

        `output` rather than a div with `role="status"`: it carries the live region natively, the
        same choice `LazyView` and the pane's own loading region make.

        PORTALED TO `document.body`, and that is what makes the live region real. Radix's modal
        calls `hideOthers`, which `aria-hidden`s everything outside the dialog, and this shell's own
        box is outside it. MEASURED with the refusal rendered inside the box, the apply dialog open:
        `ancestors-with-aria-hidden` answered `["DIV[aria-hidden=true]"]` and `queryAllByRole
        ("status")` answered the pane's `applying` region alone, so the sentence was on screen for a
        sighted reader and invisible to assistive technology. `hideOthers` marks the nodes that
        exist when the dialog opens and installs no observer (`node_modules/aria-hidden` carries no
        `MutationObserver`), so a body child created afterwards - which is exactly when this renders
        - is not marked: portaled, the same measurement answers `[]` and the region IS returned by
        `byRole("status")`. A portal is NOT this shell's house style for a float of its own:
        `DataProfiler`, which standalone Studio mounts, is an in-place `fixed inset-0 z-50` div, and its Escape
        docblock in `src/components/DataProfiler.tsx` records staying inside the subtree as a
        deliberate choice, while `QuerySafetyDialog`, mounted above too, portals only because it has
        been the Radix alert dialog since #1191, whose `AlertDialogContent` renders through
        `AlertDialogPortal` (`src/components/ui/alert-dialog.tsx`). This one leaves the box because
        the live region needs it to, and for nothing else.

        FIXED, and that is a cost paid on purpose in an embeddable surface. This is the only
        viewport-fixed element the shell renders itself, so it paints in the HOST's chrome rather
        than in the workspace box, with no way for the host to place or style it.

        The alternative is not "put it in the box", but NOT because a sentence in the box cannot be
        seen. MEASURED in Chromium with the two layers reproduced - shell root static with
        `overflow-hidden` and no `transform`, an in-box child at `fixed z-[60]`, the dialog's
        body-level `fixed inset-0 z-50` overlay beside it - `elementFromPoint` at the child's centre
        answers the CHILD. The root builds no stacking context and does not clip a fixed descendant,
        so 7fe83dcc's in-box placement did paint over the overlay; what it cost was the live region,
        not the pixels. The same probe with a `transform` on that root answers the OVERLAY instead,
        because the box then becomes both the containing block and a stacking context. The host owns
        `className` and every wrapper above it, so that arm is theirs to reach and not ours to rule
        out, and being a body child removes it by construction: both layers are then in the root
        stacking context, and no `transform`, `filter` or `contain` on the host's side can become
        this element's containing block. The one placement that would cost the host nothing is
        inside the dialog, and that belongs to `ApplyPreviewDialog`, whose window this shell only
        observes.

        The cost the portal does pay is the FONT, and the colours are not part of it.
        `STUDIO_SCOPED_CSS` above scopes the font stack, `font-feature-settings` and
        `letter-spacing` to `[data-studio-workspace]` and re-asserts the family on every descendant,
        so a `document.body` child falls outside all of it: measured, the identical node renders in
        the workspace face at `letter-spacing: -0.011em` inside the box and in the HOST page's face
        at `letter-spacing: normal` on the body. The `--studio-*` colour tokens are declared on
        `:root` and `.dark` in `src/styles/theme.css`, which `build:lib` ships, so `bg-overlay`,
        `border-hairline` and `text-fg` read the same either side. That font hazard is the one
        the Escape docblock in `DataProfiler.tsx` weighs the other way; here two sentences of chrome in the host's
        own font is the smaller loss against a refusal no screen reader is told about.

        Rendered only while the refusal is live: the mirror above clears it the moment the apply
        answers or the pane goes away, so it cannot linger over a dialog that is gone.
      */}
      {refusedWhileApplying &&
        createPortal(
          <output
            data-testid="workspace-apply-refusal"
            className="fixed bottom-4 right-4 z-[60] max-w-sm rounded-lg border border-hairline bg-overlay px-4 py-3 shadow-lg"
          >
            <span className="block text-xs font-medium text-fg">Waiting for the apply to answer</span>
            <span className="mt-1 block text-xs leading-relaxed text-fg-muted">
              Opening a tab would close this dialog before the apply reports. Try again once you have read the answer.
            </span>
          </output>,
          document.body,
        )}

      {/* Mobile Navigation — hidden in embedded mode, platform provides its own */}
    </div>
  );
}
