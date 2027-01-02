"use client";

import type { CsvDelimiter } from "@/lib/export/csv";

import { appFetch, currentAppPath } from "@/lib/config/base-path";
import React, { useState, useEffect, useRef, useCallback, useMemo } from "react";
import { Sidebar, ConnectionsList } from "@/components/sidebar";
import { type TreeRowActionHandlers } from "@/components/object-tree";
import { objectPathLabel, objectPathQuery } from "@/lib/db/object-path";
import { QueryEditor, QueryEditorRef } from "@/components/QueryEditor";
import type { ShortcutsDialogRef } from "@/components/ShortcutsDialog";
import {
  StudioMobileHeader,
  StudioDesktopHeader,
  StudioTabBar,
  QueryToolbar,
  BottomPanel,
} from "@/components/studio/index";
import { cancelControlMode } from "@/components/studio/QueryToolbar";
import { StudioModals } from "@/components/studio/StudioModals";
import { RefusedConnectionsNotice } from "@/components/studio/RefusedConnectionsNotice";
import { StorageOwnerNotice } from "@/components/studio/StorageOwnerNotice";
import { StudioOverlays } from "@/components/studio/StudioOverlays";
import { AgentColumn } from "@/components/agent/AgentColumn";
import { AgentNotSetUp, AgentPanel } from "@/components/agent/AgentPanel";
import { DatabaseConnection, type ColumnSchema, SavedQuery } from "@/lib/types";
import type { DatabaseObject } from "@/lib/db/types";
import type { MaskingRules } from "@/lib/agent/column-values-masking";
import { splitMaskedColumns } from "@/lib/db/masking-exemption";
import {
  activationRowActionForKind,
  catalogOfPath,
  declaresCatalogSessions,
  findKind,
  keyBrowserKind,
  kindHasContent,
  kindTakesUpload,
  kindHasSource,
  relationKindIds,
} from "@/lib/db/object-kinds";
import { httpSourceApplier, ObjectSourceView, type ObjectSourcePatch } from "@/components/object-source";
import { downloadObject } from "@/components/object-source/download-object";
import type { ObjectUploadRequest } from "@/components/object-upload";
import { ChunkBoundary, ViewLoading } from "@/components/LazyView";
import { lazyRetry } from "@/lib/lazy";
import { useStableCallback } from "@/hooks/use-stable-callback";
import { useReturnFocus } from "@/hooks/use-return-focus";
import { editorLanguageOfTabType, planOfferOf, tabTypeOf } from "@/lib/catalog/editor-facts";
import {
  buildResultExport,
  FALLBACK_TABLE_NAME,
  resultExportFileName,
  type ResultExportFile,
  type ResultExportFormat,
  type ResultExportSource,
  SqlExportRefusedError,
} from "@/lib/export/result-export";
import { buildResultFileWith, sqlExportWrittenOnServer, withResultFile } from "@/lib/export/sql-export-chunks";
import { downloadText } from "@/lib/export/download";
import { writeToClipboard } from "@/components/copy-button";
import { newLocalId } from "@/lib/ids";
import { buildConnectionPayload, catalogField, resolveAgentRunConnectionId } from "@/hooks/use-connection-payload";
import { useStudioMigration } from "@/hooks/use-studio-migration";
import { useIsMobile } from "@/hooks/use-mobile";
import { useAgentCapability } from "@/hooks/use-agent-capability";
import type { AgentArtifactHydration } from "@/components/agent/hydration";
import { useAgentArtifact } from "@/components/agent/use-agent-artifact";
import { namesOwnDatabase, serverIdOf } from "@/components/agent/agent-target";
import type { ConversationPlace } from "@/components/agent/conversation-wire";
import { rowsNotAppliedOn, transactionOpenOn } from "@/components/agent/copy";
import type { AgentTurnResult } from "@/components/agent/turn-types";
import { useAgentEntries } from "@/components/agent/use-agent-entries";
import { useAgentShell } from "@/components/agent/use-agent-shell";
import { signInPath } from "@/lib/api/session-ended";
import { relationObjects } from "@/lib/db/detailed-object";
import { useToast } from "@/hooks/use-toast";
import { useProviderMetadata } from "@/hooks/use-provider-metadata";
import { useConnectionPulse } from "@/hooks/use-connection-pulse";
import { useConnectionOrder } from "@/hooks/use-connection-order";
import { useConnectionGroups } from "@/hooks/use-connection-groups";
import { useAuth } from "@/hooks/use-auth";
import { useConnectionPick } from "@/hooks/use-connection-pick";
import { useConnectionManager } from "@/hooks/use-connection-manager";
import {
  type RunTabStatement,
  type ServerRequestWriter,
  type ServerRowActionWriter,
  useTabManager,
} from "@/hooks/use-tab-manager";
import {
  httpServerRequestWriter,
  httpServerRowActionWriter,
  httpServerTestDataWriter,
  httpSqlWriter,
} from "@/hooks/server-request";
import { useTabSummaries } from "@/hooks/use-tab-summaries";
import { useTransactionControl } from "@/hooks/use-transaction-control";
import { useQueryExecution } from "@/hooks/use-query-execution";
import { useInlineEditing } from "@/hooks/use-inline-editing";
import { useStorageSync } from "@/hooks/use-storage-sync";
import { useMaskingPolicy } from "@/hooks/use-masking-policy";
import { useFavoriteConnections } from "@/hooks/use-favorite-connections";
import { sessionPrincipal } from "@/lib/session-principal";
import { storage } from "@/lib/storage";
import { applyConnectionOrder } from "@/lib/connection-order";
import { connectionAllowed, connectionsUnderPolicy, mergeVisibleOrder } from "@/lib/connection-policy";
import { declaredFieldNames, engineRefusal, servedEngine } from "@/lib/catalog/client-catalog";
import { useEngineCatalog } from "@/hooks/use-client-catalog";
import { generatorRefusalFor } from "@/lib/query-generators";
import {
  maskingInForce,
  canToggleMasking,
  loadUserMaskingPreference,
  saveUserMaskingPreference,
  applyMaskingToRows,
} from "@/lib/data-masking";
import { useRouter } from "next/navigation";
import { cn } from "@/lib/utils";
import { Database, Plus, TriangleAlert } from "lucide-react";
import { DryRunBadge } from "@/components/studio/DryRunBadge";
import { useDryRunEstimate } from "@/hooks/use-dry-run-estimate";
import { ResizablePanelGroup, ResizablePanel, ResizableHandle } from "@/components/ui/resizable";
import { Button } from "@/components/ui/button";
/*
  The ERD, split out of the first load.

  It is the largest thing in this tree — `@xyflow/react`, the elk layout engine and the
  snapdom capture used for its export — and it is mounted only while `showDiagram` is
  true, which for most sessions is never. `React.lazy`, not `next/dynamic`, to keep the
  same seam the bottom panel uses; the diagram is reached from the embeddable shell too.

  No `AnimatePresence` around it (X5): the diagram declares an entrance and no exit, so
  the wrapper animated nothing and only kept framer-motion in the shell's first load.
*/
const SchemaDiagram = React.lazy(
  lazyRetry(() => import("@/components/SchemaDiagram").then((m) => ({ default: m.SchemaDiagram }))),
);

// The schema explorer (and its `TableItem`/`ColumnList` children) own `framer-motion`,
// so it too leaves the first load and is fetched only when the mobile Schema tab opens (X5).
const SchemaExplorer = React.lazy(
  lazyRetry(() => import("@/components/schema-explorer").then((m) => ({ default: m.SchemaExplorer }))),
);

/** The line the editor shows while the server's query log records statements in full (`queryLog.statementCapture`). */
const STATEMENT_CAPTURE_NOTICE = "Statements you run are recorded in full in this server's query log.";

/**
 * Why a package engine's request the server answered opened no tab: an object apply was in flight when the answer
 * arrived, and opening a tab would close its dialog before the apply reports (D82).
 */
const REQUEST_ANSWERED_WHILE_APPLYING_SENTENCE =
  "The request was answered while an object apply was in flight, so no tab was opened.";

export default function Studio() {
  const queryEditorRef = useRef<QueryEditorRef>(null);
  const shortcutsDialogRef = useRef<ShortcutsDialogRef>(null);
  const router = useRouter();
  const { toast } = useToast();

  // 1. Auth
  const { user, isUserUnread, isAdmin, handleLogout } = useAuth();

  // 1.5. Storage sync (write-through cache for server mode)
  const {
    isReady: storageReady,
    syncError: storageSyncError,
    hold: storageHold,
    refusedKeys,
    refusedConnections,
    checkHold,
    flush: flushStorage,
  } = useStorageSync();

  // 2. Connection Manager + Provider Metadata
  const conn = useConnectionManager(storageReady);
  const engineCatalog = useEngineCatalog();
  const {
    metadata,
    error: metadataError,
    retry: retryMetadata,
    readRunControls,
  } = useProviderMetadata(conn.activeConnection);
  // After the metadata, because the declaration decides whether a health check may be sent at all.
  const connectionPulse = useConnectionPulse(conn.activeConnection, metadata);
  // A connection the page opened by itself reads nothing while every request to it can resume billed compute, until
  // the person uses it (CL-CORE-2): the manager holds the inventory, and the tree and a restored Source tab are held
  // here, with the declaration that decides when the tree is drawn at all, so each is held before its first read.
  const billedComputeHold = conn.activeAwaitsUse && metadata?.capabilities.resumesBilledCompute === true;
  const { favoriteIds, toggleFavorite } = useFavoriteConnections(storageReady);
  const { order: connectionOrder, setOrder: setConnectionOrder } = useConnectionOrder(storageReady);
  const { groups: connectionGroups, ...groupActions } = useConnectionGroups(storageReady);
  const connectionGroupProps = {
    connectionGroups,
    onCreateGroup: groupActions.createGroup,
    onRenameGroup: groupActions.renameGroup,
    onDeleteGroup: groupActions.deleteGroup,
    onToggleGroupCollapsed: groupActions.toggleCollapsed,
    onMoveConnectionToGroup: groupActions.moveConnection,
  };

  // 3. Tab Manager
  /**
   * Whether the Source pane has an apply in flight, as of its latest change: the request writer below reads it when an
   * answer arrives, since it was built in an earlier render. `applyInFlight` below is the same window as state.
   */
  const applyInFlightNow = useRef(false);
  /**
   * A package engine whose requests its package writes on Studio's server: the tab manager fetches them, a tree click's
   * and Generate Query's here and a row action's in `writeServerRowAction` below, from this shell's own route for the
   * active connection. An answer that arrives while an object apply is in flight is refused, so no tab is opened or
   * activated under the apply dialog (D82): the click was taken before the apply began, and only its answer is late.
   * The tab manager toasts the refusal's sentence.
   */
  const writeServerRequest = useMemo<ServerRequestWriter | undefined>(() => {
    if (conn.activeConnection === null) return undefined;
    const write = httpServerRequestWriter(conn.activeConnection);
    return async (form, path, columns, scope) => {
      const text = await write(form, path, columns, scope);
      if (applyInFlightNow.current) throw new Error(REQUEST_ANSWERED_WHILE_APPLYING_SENTENCE);
      return text;
    };
  }, [conn.activeConnection]);
  const writeServerRowAction = useMemo<ServerRowActionWriter | undefined>(() => {
    if (conn.activeConnection === null) return undefined;
    const write = httpServerRowActionWriter(conn.activeConnection);
    return async (path, action) => {
      const text = await write(path, action);
      if (applyInFlightNow.current) throw new Error(REQUEST_ANSWERED_WHILE_APPLYING_SENTENCE);
      return text;
    };
  }, [conn.activeConnection]);
  // Generate Test Data's whole request on an engine whose package writes it, asked of this shell's route. The dialog
  // draws its own refusal and opens no tab, so no apply guard stands between.
  const writeTestDataRequest = useMemo(
    () => (conn.activeConnection === null ? undefined : httpServerTestDataWriter(conn.activeConnection)),
    [conn.activeConnection],
  );
  const tabMgr = useTabManager({
    activeConnection: conn.activeConnection,
    metadata,
    schema: conn.schema,
    writeServerRequest,
    writeServerRowAction,
  });

  // The active connection's engine entry in the page's catalog: every connection the page makes active is one it serves.
  const activeEngine = useMemo(
    () => (conn.activeConnection === null ? null : servedEngine(engineCatalog, conn.activeConnection.type)),
    [engineCatalog, conn.activeConnection],
  );

  // A live scan estimate, only where the engine's entry states its plan request a free dry run, asked while the person
  // types (`planOfferOf`), for a connection that answers an explain format.
  const dryRun = useDryRunEstimate(
    conn.activeConnection,
    tabMgr.currentTab.query,
    metadata?.capabilities.explainFormat !== undefined &&
      planOfferOf(activeEngine)?.liveEstimate === true &&
      tabMgr.currentTab.type === "sql",
  );

  // 4. Transaction Control
  const txn = useTransactionControl({
    activeConnection: conn.activeConnection,
    // A BEGIN opens in a server-level connection's active database (#1530).
    catalog: conn.activeCatalog,
  });

  /**
   * How many catalog-changing statements this session has run (#789).
   *
   * The object tree holds its own lazy cache and nothing outside it can reach it, so a DDL
   * statement has to TELL it. A counter rather than a boolean or a timestamp: it is monotonic,
   * it needs no clearing, and the tree acts on a value it has not seen before.
   */
  const [objectRefreshToken, setObjectRefreshToken] = useState(0);
  const objectsChanged = useCallback(() => setObjectRefreshToken((previous) => previous + 1), []);

  /**
   * What the source viewer writes back onto the tab it is mounted in (#789 Phase 2).
   *
   * MERGED BY SPREAD, and an explicitly-undefined key in the patch is therefore a CLEAR
   * rather than a no-op: that is how the stale banner's re-read control works, sending
   * `{ document: undefined, failure: undefined, readAtToken: undefined, readAt: undefined }` to
   * put the tab back into the state the viewer reads from.
   *
   * STABLE across renders, which is a requirement rather than an optimisation: the viewer's
   * read effect lists `onChange` among its dependencies, so a fresh identity every render
   * re-runs it, and while its own address guard would still refuse to re-issue, a shell that
   * re-rendered on every answer and re-ran the effect on every render is one guard away from
   * hammering the route. The dependencies are `setTabs`, which `useState` guarantees is
   * stable, and the active tab id, which changes only when the reader changes tabs.
   *
   * Addressed by ID and not by `currentTab`, because an answer can land after the reader has
   * switched tabs: the patch belongs to the tab that asked for it, so the read a reader
   * started before switching away is there when they switch back.
   */
  /** Present exactly when the active tab is a Source tab, and it is what the pane branches on. */
  const sourceTab = tabMgr.currentTab.source;

  /**
   * What every statement entry point OUTSIDE the editor pane is handed while a Source tab is
   * active (#789 Phase 2, round 1 finding 1, completed in round 2).
   *
   * The pane below branches around the toolbar AND the editor together, so a Source tab draws
   * no Run button. That covers the desktop editor and NOTHING else, and the population is
   * larger than it looks, because "outside the editor pane" includes two surfaces that are
   * rendered outside the branch rather than merely mounted elsewhere. Every one of these
   * addresses `currentTab` and every one was live over a Source tab. The list is exhaustive as
   * of round 2, taken by reading each `updateCurrentTab` and each execute call in this file
   * rather than from the five the first round happened to name:
   *
   * - the command palette's "Run Query", and its saved-query and history loaders;
   * - the mobile header's RUN and its EXPLAIN, which is the same execution by another name;
   * - the BOTTOM PANEL's `onLoadQuery`. `BottomPanel` is rendered below the editor pane and
   *   outside its branch, and `BottomPanel.tsx` wires that one prop to both `QueryHistory`'s
   *   and `SavedQueries`' `onSelectQuery`. That makes it the plainest desktop gesture in the
   *   class: open a Source tab, open History in the bottom panel, click a past query.
   *
   * The AGENT was on this list and is not any more (#3881): its queries open tabs of their
   * own, so they address no tab that is open and work over a Source tab too.
   *
   * MEASURED before this existed: `updateCurrentTab({ query })` leaves a Source tab a Source
   * tab, so a statement loaded from the palette landed on a tab whose pane shows a read-only
   * definition and displays no query at all, and Run then executed it. With nothing loaded the
   * same Run executed the empty string, because `use-query-execution` has no empty-query guard
   * and `queryEditorRef.current` is null while `QueryEditor` is unmounted. The write is not
   * transient either: `use-tab-manager`'s SAVE effect persists `query` per tab, so the
   * statement outlived the session on a tab that never showed it.
   *
   * What this predicate deliberately does NOT gate, so the next reader does not reopen it. The
   * class is an entry point that addresses the ACTIVE TAB'S STATEMENT: it reads the tab's query
   * to run it, or writes a statement into the tab. Three groups fall outside that and each stays
   * live over a Source tab on purpose:
   *
   * - `CreateTableModal`, `DataImportModal` and `TestDataGenerator` call `executeQuery(sql)` with
   *   THEIR OWN statement, aimed at an object the reader picked in the tree, and the tab is only
   *   where the answer lands. `executeQuery` with an override never writes `query`, so nothing is
   *   put on the tab, and `BottomPanel` draws the result below the definition. Gating these would
   *   take away a working action because an unrelated tab happens to be open.
   * - `QuerySafetyDialog`'s Proceed continues an execution that is already under way, so it is
   *   reachable only through something already allowed.
   * - the mobile header's `onClearQuery` writes the EMPTY string, which is the value a Source tab
   *   already holds: `openSourceTab` appends with `query: ""` and, with the entry points above
   *   closed, nothing can put a statement there. A gate here would be a line no mutation could
   *   kill, and on a workspace persisted by an older build it would preserve the stale statement
   *   this predicate exists to keep out.
   *
   * A no-op rather than an absent control, because every component that draws these takes them
   * as REQUIRED props and none of those files is this task's to change. That is the smaller
   * half of the answer: the item should not be drawn at all, on the same argument the pane
   * already makes, and hiding it is filed for the shells that own those files (#789). What is
   * closed here is the half that matters, which is that nothing runs and nothing is written
   * onto a tab that cannot show it.
   */
  const runsTheActiveTab = sourceTab === undefined;

  const { setTabs, activeTabId } = tabMgr;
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
   * MEASURED, and it is the reason this handler exists at all: the Source pane NEVER re-reads
   * after a change made elsewhere in the same app. A new body was applied to
   * `p3probe.order_total` through `POST /api/db/query` while its Source tab was open, and the tab
   * kept showing the pre-apply text with no stale banner. `objectRefreshToken` above is a counter
   * this shell increments for what IT ran, and a raw query is not one of them, so an apply that
   * did not move it would leave the reader looking at the definition they just replaced.
   *
   * TWO WRITES IN ONE HANDLER, and the batching is the point rather than an optimisation. React
   * commits both together, so the pane re-renders exactly once, with `refreshToken = n+1` AND
   * `document === undefined`. Its read effect then issues a fresh read recording `tokenAtRead =
   * n+1`, and the landed read writes `readAtToken = n+1`, which EQUALS the counter. So the tab
   * that applied is NOT marked stale, while every other open Source tab is: the tab that applied
   * knows exactly what happened, and the others know only that something did. Split into two
   * commits, with the clear first, the read goes out at token n and comes back stale on the one
   * tab whose reader is certain about what changed.
   *
   * The CLEAR is `onSourceChange`'s explicit-undefined form, which is a clear and not a no-op,
   * and it addresses the ACTIVE tab. It reaches the right tab, and the reason written here first
   * was NOT the reason, which is worth the space because the wrong reason survives a refactor the
   * right one would not.
   *
   * The wrong reason: "the pane that performed the apply is mounted in the active tab, because it
   * is the only Source pane this shell renders". MEASURED FALSE at the moment that matters. With
   * the apply in flight and a direct DOM click moving the strip to another tab, the apply landed,
   * the toast fired, and the tab that was active THEN was not cleared.
   *
   * The real reason is a STALE CLOSURE, and it is load-bearing rather than incidental:
   * `onSourceChange` here is bound to the `activeTabId` of the render at CONFIRM time, and the
   * pane captures it through `onApplied`, so the clear addresses the tab that was active when the
   * reader pressed Confirm. That is the tab that applied, which is what this is for.
   *
   * Reachability of the disagreement, MEASURED AGAIN AND THE OTHER WAY (D82). An earlier reading
   * here said the strip cannot be moved while the dialog is open, because Radix's modal aria-hides
   * it, and that `setActiveTabId` has no caller outside the strip and the sidebar tree. Both halves
   * were wrong. Aria-hidden is not removed: the strip stays in the tree, and `StudioTabBar`
   * registers the new-tab shortcut on `document` on purpose, so it works while Monaco owns focus
   * (#745), and a keydown from a control INSIDE the dialog reaches that listener. `addTab` ends
   * with `setActiveTabId(newId)`, so `setActiveTabId` does have a caller the modal does not cover,
   * and `handleTableClick` is a SECOND one, reachable in the same window through the palette's own
   * document listener. Both are named where they are refused, in `refuseWhileApplying` below.
   *
   * What follows from that is worse than a mis-addressed clear and is answered in `handleAddTab`
   * below: the new Query tab unmounts the Source pane, and the dialog with it, mid apply. The
   * stale closure above is still the reason the clear reaches the right tab; it is now the reason
   * on a path where the two readings CAN disagree, rather than one where nothing could tell.
   *
   * The DRAFT is not dropped here. The pane drops it itself, keyed on the part its PLAN was built
   * for, which is a key this shell does not hold and must not guess.
   */
  const handleApplied = useCallback(() => {
    objectsChanged();
    onSourceChange({ document: undefined, failure: undefined, readAtToken: undefined, readAt: undefined });
    toast({ title: "Applied. Reading the definition again." });
  }, [objectsChanged, onSourceChange, toast]);

  /**
   * Whether the Source pane has an apply in flight: sent, and no answer back yet (D82).
   *
   * The pane publishes it and this shell only mirrors it, because the shell cannot see it: the
   * plan, the round trip and the dialog all live inside the pane.
   */
  const [applyInFlight, setApplyInFlight] = useState(false);
  /** The pane's mirror of the window, into both of its readers. */
  const onApplyInFlightChange = useCallback((inFlight: boolean) => {
    applyInFlightNow.current = inFlight;
    setApplyInFlight(inFlight);
  }, []);

  const { addTab, openQueryTab } = tabMgr;

  /**
   * The one refusal both tab-opening gestures share while an apply is in flight (D82).
   *
   * WHAT IS ACTUALLY REACHABLE IN THIS WINDOW, ENUMERATED BY MEASUREMENT and not by argument,
   * because an unmeasured "nothing else can reach this" is the mistake D82 was filed over. The
   * dialog refuses every exit IT owns: while `applying` it withholds its close button and prevents
   * Escape, a press outside and every other interaction outside. What it cannot refuse is a global
   * listener, and `grep -rE 'addEventListener\(\s*"keydown' src` answers six, of which TWO can
   * move the active tab here:
   *
   * - `src/components/studio/StudioTabBar.tsx`, on `document`: the new-tab shortcut (#745).
   * - `src/components/CommandPalette.tsx`, on `document`: Cmd/Ctrl+K, whose table rows reach
   *   `handleTableClick`. Both fire from a control inside the modal, and both are refused below.
   * - `src/components/DataProfiler.tsx`, on `document`, and MOUNTED BY THIS SHELL. It is bound only
   *   while the profiler is open, it answers Escape alone, and all it does is call the profiler's
   *   own `onClose`. It moves no tab. An earlier form of this paragraph said there were two
   *   listeners and missed it, which is the unmeasured-absence mistake D82 was filed over, so it is
   *   named here rather than left out for being harmless.
   * - `src/components/CodeGenerator.tsx`, on `document`, and MOUNTED BY THIS SHELL. It is bound only
   *   while the generator is open, answers an unhandled Escape alone, closes only that modal and
   *   moves no tab (#879).
   * - `src/components/ShortcutsDialog.tsx`, on `document` (#746), and MOUNTED BY THIS SHELL. It
   *   answers `?` alone (guarded against the editor and every text input), opens a dialog that
   *   reads shortcut labels and closes itself, and moves no tab.
   * - `src/components/TestDataGenerator.tsx`, on `document`, and MOUNTED BY THIS SHELL. It is bound
   *   only while the generator is open, answers an unhandled Escape alone, closes only that modal
   *   and moves no tab (#3748).
   *
   * The palette door was measured item by item, with the real palette rendered over a held apply:
   * Cmd/Ctrl+K opens it, focus moves into its input, and of the ten entries it offered exactly one
   * moved the active tab. Run Query, Format Query, Save Current Query, New Connection, the ERD and
   * the connection row all left the dialog standing and the conflict still rendered. A TABLE row
   * calls this shell's `onTableClick` -> `handleTableClick`, which ends with `setActiveTabId(newId)`
   * exactly as `addTab` does, and that unmounted the pane and lost the answer. Health Dashboard,
   * Monitoring and Logout were not measurable here: they call `router.push` and `handleLogout`, and
   * the router is a double in the harness. They leave the page rather than reshuffle it, which is
   * an act with its own confirmation and is not this guard's to intercept.
   *
   * The AGENT opens tabs too (#3881). Its button takes this refusal.
   *
   * So the guard is bound to the handlers that OPEN AND ACTIVATE A TAB, and the message is one
   * string for all: a gesture and its keyboard twin refusing on different words is the drift this
   * helper exists to prevent.
   *
   * REFUSED IS NOT SWALLOWED, which is the cost of this shape and is paid rather than accepted.
   * A keystroke that does nothing and says nothing reads as a broken shortcut, so the refusal
   * toasts, and it says what the reader is waiting for and what to do. Deferring the tab until the
   * answer lands was considered and rejected: a tab that opens by itself some seconds later is a
   * gesture the reader no longer connects to anything they did.
   *
   * "Once you have READ the answer" and not "once it is on screen", which the first wording said.
   * The refusal ends the moment `applying` ends, which is the moment the conflict, the refusal or
   * the failure renders, so a reader who takes the earlier wording literally opens the tab, unmounts
   * the pane and throws the answer away. Nothing was applied in that case and the copy in the
   * conflict says so, but advice that discards what the reader was waiting for is not advice.
   */
  const refuseWhileApplying = useCallback(() => {
    toast({
      title: "Waiting for the apply to answer",
      description:
        "Opening a tab would close this dialog before the apply reports. Try again once you have read the answer.",
    });
  }, [toast]);

  /**
   * The new-tab shortcut, REFUSED while an object apply is in flight, and answered out loud (D82).
   *
   * MEASURED: the shortcut is registered on `document`, the aria-hidden strip is still in the tree,
   * and `addTab` ends with `setActiveTabId`. This shell renders the Source pane only while the
   * ACTIVE tab is a Source tab, so the new Query tab unmounted the pane and took the apply dialog
   * with it after the statement had been sent. A `conflict` landing into that left the reader with
   * nothing at all: no dialog, no banner, no throw. Only `applied` survives, through `onApplied`,
   * so the one outcome the reader could still see was the one they did not need to be told about.
   *
   * WHY REFUSE THE KEYSTROKE RATHER THAN KEEP THE PANE MOUNTED, chosen and not defaulted into.
   * Keeping the pane mounted for the tab that owns it costs the reader nothing and is the larger
   * change: the shell renders one pane, `onSourceChange` addresses `activeTabId`, and a second
   * mounted pane would need its own per-tab patch channel and a second live read, while the dialog
   * it kept alive would be drawn over a Query tab the reader had just asked for. That is a wider
   * seam than the defect. Refusing is the smaller change and it matches what the dialog ALREADY
   * does with every exit it owns, and `refuseWhileApplying` above enumerates what it does not.
   *
   * The `+` button takes the same handler. It is covered by the modal and cannot be pressed in this
   * window, so the guard is unreachable through it, but one gesture and its keyboard twin refusing
   * on different rules is the drift this handler exists to prevent.
   */
  const handleAddTab = useCallback(() => {
    if (applyInFlight) {
      refuseWhileApplying();
      return;
    }
    addTab();
  }, [addTab, applyInFlight, refuseWhileApplying]);

  /**
   * Schema Diff's "Open in Editor" (#3592) and the agent's "Open in new tab" (#3881). It opens and activates a tab, so
   * it is refused on the same rule. Answers whether the tab was opened.
   */
  const openInNewTab = useCallback(
    (sql: string): boolean => {
      if (applyInFlight) {
        refuseWhileApplying();
        return false;
      }
      openQueryTab(sql);
      return true;
    },
    [openQueryTab, applyInFlight, refuseWhileApplying],
  );

  /** Schema Diff's Apply Migration (#3595). */
  const migration = useStudioMigration({
    connection: conn.activeConnection,
    activeCatalog: conn.activeCatalog,
    onSchemaChanged: (changed) => {
      void conn.fetchSchema(changed);
      objectsChanged();
    },
    onTransactionLeftOpen: txn.markTransactionOpened,
  });

  // Deployment-wide display masking policy (served by GET /api/masking-policy).
  const {
    policy: maskingConfig,
    ready: maskingPolicyReady,
    failed: maskingPolicyFailed,
    refresh: refreshMaskingPolicy,
  } = useMaskingPolicy();
  const markConnectionActiveUsed = conn.markActiveUsed;
  const handleStatementSent = useCallback(() => {
    markConnectionActiveUsed();
    void refreshMaskingPolicy();
  }, [markConnectionActiveUsed, refreshMaskingPolicy]);

  // 5. Query Execution
  const queryExec = useQueryExecution({
    activeConnection: conn.activeConnection,
    metadata,
    tabs: tabMgr.tabs,
    activeTabId: tabMgr.activeTabId,
    currentTab: tabMgr.currentTab,
    setTabs: tabMgr.setTabs,
    transactionActive: txn.transactionActive,
    activeCatalog: conn.activeCatalog,
    playgroundMode: txn.playgroundMode,
    fetchSchema: conn.fetchSchema,
    onObjectsChanged: objectsChanged,
    onTransactionEnded: txn.markTransactionEnded,
    onStatementSent: handleStatementSent,
    readRunControls,
    queryEditorRef,
  });
  const { executeQuery, cancelQuery, setBottomPanelMode, setSafetyCheckQuery } = queryExec;
  const runEditorQuery = useCallback(() => executeQuery(), [executeQuery]);
  const cancelEditorQuery = useCallback(() => cancelQuery(), [cancelQuery]);
  // Closing a tab stops its run as Stop does (SF-023): the tab's Stop button goes with it, and the statement used to
  // run on, billed on a cloud warehouse, until the browser closed. `cancelQuery` does nothing for a tab with no run in flight,
  // and a tab the manager keeps open (the last one) keeps its run. Stable, so a keystroke leaves the bar's props alone.
  // Silent: the close's Undo toast is the one to click, and a cancel toast raised a moment later covered it.
  const closeTabAndCancel = useStableCallback((id: string, e: React.MouseEvent) => {
    if (tabMgr.closeTab(id, e)) void cancelQuery(id, { silent: true });
  });

  const { updateCurrentTab } = tabMgr;
  // The mobile header is drawn OUTSIDE the query/source branch below, so its RUN, EXPLAIN and
  // clear gate on the active tab themselves; the toolbar's counterparts are inside the branch
  // and the branch is the gate. Each is a `useCallback` over values that do not change on a
  // keystroke (`runsTheActiveTab` is a boolean, `executeQuery` reads refs, `updateCurrentTab`
  // depends only on the active tab id), so the memoized header is handed the SAME handlers a
  // keystroke later (X5).
  const handleClearQuery = useCallback(() => updateCurrentTab({ query: "" }), [updateCurrentTab]);
  const handleMobileExecuteQuery = useCallback(() => {
    if (!runsTheActiveTab) return;
    executeQuery();
  }, [runsTheActiveTab, executeQuery]);
  const handleMobileExplain = useCallback(() => {
    if (!runsTheActiveTab) return;
    executeQuery(undefined, undefined, true);
  }, [runsTheActiveTab, executeQuery]);

  // 6. Inline Editing
  const editing = useInlineEditing({
    activeConnection: conn.activeConnection,
    currentTab: tabMgr.currentTab,
    executeQuery: queryExec.executeQuery,
    transactionActive: txn.transactionActive,
    activeCatalog: conn.activeCatalog,
  });

  // Inline row editing is offered only where the provider declares the row-update
  // statement it needs (issue #269). Unknown hides it, like Explain below: metadata
  // is also null when /api/db/provider-meta fails, and offering a control that can
  // only error is the defect this gate exists to fix.
  const canEditRows = metadata?.capabilities.supportsInlineRowEdit === true;
  const editingEnabled = canEditRows && editing.editingEnabled;
  const { editingEnabled: rowEditingOn, setEditingEnabled, handleDiscardChanges } = editing;
  const handleToggleEditing = useCallback(() => {
    setEditingEnabled(!rowEditingOn);
    if (rowEditingOn) handleDiscardChanges();
  }, [rowEditingOn, setEditingEnabled, handleDiscardChanges]);
  const onToggleEditing = canEditRows ? handleToggleEditing : undefined;

  // The transaction trio and the sandbox toggle are offered only where the provider
  // declares it holds a transaction session (#464). The server's gate is the session's
  // offer of `console.transaction`, once a legacy provider's
  // `isTransactionProvider(provider)` — a runtime shape check no client can read — so
  // both shells used to supply all four unconditionally and POST /api/db/transaction
  // answered 400 "Transaction control is not supported for this database type"
  // (measured 2026-08-19 on one shipped engine, for both begin and rollback). Unknown hides
  // them, like the row-edit gate above: metadata is also null when
  // /api/db/provider-meta fails.
  //
  // Supplied as one bundle because SANDBOX auto-rolls-back through the same route,
  // and because QueryToolbar's contract is that the three arrive together or not at
  // all.
  const canRunTransactions = metadata?.capabilities.supportsTransactions === true;
  const { handleTransaction, setPlaygroundMode, playgroundMode } = txn;
  const transactionHandlers = useMemo(
    () =>
      canRunTransactions
        ? {
            onBeginTransaction: () => handleTransaction("begin"),
            onCommitTransaction: () => handleTransaction("commit"),
            onRollbackTransaction: () => handleTransaction("rollback"),
            onTogglePlayground: () => setPlaygroundMode(!playgroundMode),
          }
        : {},
    [canRunTransactions, handleTransaction, setPlaygroundMode, playgroundMode],
  );

  // === Cross-hook orchestration: connection-change effect ===
  // Keyed on `activeConnection`, not `metadata`: `metadata` arrives after the connection is set,
  // so keying on it too re-ran this effect a second time for the same connection and issued a
  // second identical schema read (#1402). Editing a connection keeps its `id` but produces a new
  // object (use-connection-form.ts), and that edit must still re-read the schema, so the id alone
  // is not enough here. The tab-type update below reads the active engine's catalog entry and is
  // keyed on the connection's id and that entry's tab type, so it is its own effect, as in
  // `StudioWorkspace.tsx`.
  const { activeConnection } = conn;
  const startOnConnection = useStableCallback((connection: DatabaseConnection) => {
    txn.resetTransactionState();
    editing.setEditingEnabled(false);
    editing.handleDiscardChanges();
    conn.fetchSchema(connection);
  });
  useEffect(() => {
    // With no connection open there is nothing to clear: the hook hands out only the open connection's objects (#3762).
    if (activeConnection) startOnConnection(activeConnection);
  }, [activeConnection, startOnConnection]);

  // The tab type the active engine's catalog entry states, so a tab is typed before provider-meta answers.
  const tabType = tabTypeOf(activeEngine);
  const activeConnectionId = activeConnection?.id;
  useEffect(() => {
    if (activeConnectionId === undefined) return;
    setTabs((prev) =>
      prev.some((t) => t.type !== tabType) ? prev.map((t) => (t.type === tabType ? t : { ...t, type: tabType })) : prev,
    );
  }, [activeConnectionId, tabType, setTabs]);

  // === Modal state ===
  const [isConnectionModalOpen, setIsConnectionModalOpen] = useState(false);
  const [editingConnection, setEditingConnection] = useState<DatabaseConnection | null>(null);
  const handleDuplicateConnection = useCallback((source: DatabaseConnection) => {
    setEditingConnection({
      ...structuredClone(source),
      id: newLocalId(),
      name: `${source.name} (copy)`,
      createdAt: new Date(),
      // A new local connection must not be merged back into its source seed on reload.
      seedId: undefined,
      managed: false,
      // A copy starts unexposed: exposing a connection to MCP is a deliberate act on that one connection.
      mcp: undefined,
      // Sending values to the model is such an act too.
      agentColumnValues: undefined,
    });
    setIsConnectionModalOpen(true);
  }, []);

  const handleEditConnection = useCallback((connection: DatabaseConnection) => {
    setEditingConnection(connection);
    setIsConnectionModalOpen(true);
  }, []);

  const [connectionSearch, setConnectionSearch] = useState<string>();
  const handleAddEngine = useCallback((name: string) => {
    setConnectionSearch(name);
    setIsConnectionModalOpen(true);
  }, []);
  const handleAddConnection = useCallback(() => setIsConnectionModalOpen(true), []);
  const closeConnectionModal = useCallback(() => {
    setConnectionSearch(undefined);
    setIsConnectionModalOpen(false);
    setEditingConnection(null);
  }, []);

  /*
    The three controls that create or repoint a connection of the user's own, withheld together
    while the server refuses custom connections (`ALLOW_CUSTOM_CONNECTIONS`, read once by
    `useConnectionManager`). Undefined rather than a no-op: every surface below draws such a
    control only when it is handed one, so a withheld handler is an absent control and not a
    button that does nothing. The server refuses the connection either way; this stops the editor
    offering what the server would answer with 403.
  */
  const addConnectionAction = conn.customConnections ? handleAddConnection : undefined;
  const pickConnection = useConnectionPick({
    select: conn.setActiveConnection,
    isAdmin,
    onAddEngine: conn.customConnections ? handleAddEngine : undefined,
  });
  const editConnectionAction = conn.customConnections ? handleEditConnection : undefined;
  const duplicateConnectionAction = conn.customConnections ? handleDuplicateConnection : undefined;

  /*
    A drag hands back the order of the connections the list shows. While the server refuses
    custom connections that is the seeds alone, and saved as it is the order would lose every
    hidden connection, which would come back at the bottom once custom connections are allowed
    again (`applyConnectionOrder` sorts an id the order does not name after every id it does).
    So the saved order is rebuilt from the order the lists would show with every connection: each
    hidden connection keeps its index there and the reordered ones fill the indices they held.
    With nothing hidden that is the list's own order.
  */
  const handleReorderConnections = useCallback(
    (visibleIds: string[]) => {
      const policy = { customConnections: conn.customConnections };
      const hidden = storage.getConnections().filter((stored) => !connectionAllowed(stored, policy));
      const previous = applyConnectionOrder([...conn.connections, ...hidden], connectionOrder).map((c) => c.id);
      setConnectionOrder(mergeVisibleOrder(previous, visibleIds));
    },
    [conn.customConnections, conn.connections, connectionOrder, setConnectionOrder],
  );

  const [pendingDeleteConnectionId, setPendingDeleteConnectionId] = useState<string | null>(null);
  const deleteConnectionReturnFocus = useReturnFocus();
  const [showDiagram, setShowDiagram] = useState(false);
  const handleShowDiagram = useCallback(() => setShowDiagram(true), []);
  const handleHideDiagram = useCallback(() => setShowDiagram(false), []);
  // The diagram draws a failed catalog read with Try again, which reads the active connection again.
  const { fetchSchema } = conn;
  const handleRetrySchema = useCallback(() => {
    if (activeConnection) void fetchSchema(activeConnection);
  }, [activeConnection, fetchSchema]);
  const [isSaveQueryModalOpen, setIsSaveQueryModalOpen] = useState(false);
  const openSaveQuery = useCallback(() => setIsSaveQueryModalOpen(true), []);
  const [savedKey, setSavedKey] = useState(0);
  const [activeMobileTab, setActiveMobileTab] = useState<"database" | "schema" | "editor">("editor");
  // The Schema tab is the phone layout's object tree, so opening it uses the connection as loading the tree does.
  const { markActiveUsed } = conn;
  const changeMobileTab = useCallback(
    (tab: "database" | "schema" | "editor") => {
      if (tab === "schema") markActiveUsed();
      setActiveMobileTab(tab);
    },
    [markActiveUsed],
  );
  /** What the panel group may hold: below the breakpoint, only the body panel. */
  const isMobile = useIsMobile();
  // The three modal targets are ADDRESSES, not labels (#789, Task 35). A label is not
  // unique - two containers hold one `customers` on the server this was measured on -
  // so a target spelled as a name opened whichever object the flat list held first.
  /** What the data profiler is open on: the object's path and the id of the connection open then, or null while closed. */
  const [profilerOpenedOn, setProfilerOpenedOn] = useState<{
    path: readonly string[];
    connectionId: string | undefined;
  } | null>(null);
  /** What the code generator is open on, as the profiler's. */
  const [codeGenOpenedOn, setCodeGenOpenedOn] = useState<{
    path: readonly string[];
    connectionId: string | undefined;
  } | null>(null);
  /** What the Test Data dialog is open on, as the profiler's. */
  const [testDataOpenedOn, setTestDataOpenedOn] = useState<{
    path: readonly string[];
    connectionId: string | undefined;
  } | null>(null);
  /**
   * What Create Table is open on: the container it was asked for in, `[]` when it was asked for nowhere in particular
   * (the flat explorer's button), which leaves the statement unqualified (#1391), and the id of the connection open then.
   */
  const [createTableOpenedOn, setCreateTableOpenedOn] = useState<{
    container: readonly string[];
    connectionId: string | undefined;
  } | null>(null);
  /** What Import was opened on: the id of the connection open then, undefined where none was; null while it is closed. */
  const [importOpenedOn, setImportOpenedOn] = useState<{ connectionId: string | undefined } | null>(null);
  // What a dialog was opened for belongs to its connection, so each of these closes when another one becomes the open
  // one: the command palette opens over a dialog, and a managed refresh can withdraw the open connection. Left open,
  // Test Data and Import would run their statements on the new connection (#3805). While rendering and not in an effect:
  // the profiler's own effect would run first and ask the new connection for the old one's object, with the old one's
  // columns, which `conn.schema` still holds until the new reading answers, and Create Table would render before the new
  // connection's capabilities are read, which it refuses with a throw.
  const openConnectionId = conn.activeConnection?.id;
  if (profilerOpenedOn !== null && profilerOpenedOn.connectionId !== openConnectionId) setProfilerOpenedOn(null);
  if (codeGenOpenedOn !== null && codeGenOpenedOn.connectionId !== openConnectionId) setCodeGenOpenedOn(null);
  if (testDataOpenedOn !== null && testDataOpenedOn.connectionId !== openConnectionId) setTestDataOpenedOn(null);
  if (createTableOpenedOn !== null && createTableOpenedOn.connectionId !== openConnectionId) {
    setCreateTableOpenedOn(null);
  }
  if (importOpenedOn !== null && importOpenedOn.connectionId !== openConnectionId) setImportOpenedOn(null);
  const openCreateTable = useCallback(
    (container: readonly string[]) => setCreateTableOpenedOn({ container, connectionId: openConnectionId }),
    [openConnectionId],
  );
  const openImport = useCallback(() => setImportOpenedOn({ connectionId: openConnectionId }), [openConnectionId]);

  // === The agent ===
  // Discovered at runtime the way the storage mode is: the pages are statically prerendered, so a build-time read would
  // answer for the build rather than for the operator's container. Off, and absent, until it answers. Without a model, or
  // while its settings are not known, an administrator is told so, and nobody else sees anything (#3891).
  const agentCapability = useAgentCapability();
  const agentEnabled = agentCapability.enabled;
  const agentMissing = isAdmin ? agentCapability.missing : null;
  const showsAgent = agentEnabled || agentMissing !== null;

  // The rows of an answer open in the bottom panel that already draws rows, always by a press. Which of its surfaces is
  // the hydration's answer, from what was recorded and never from the shape of the rows.
  const agentArtifact = useAgentArtifact({
    onShown: (surface) => queryExec.setBottomPanelMode(surface),
    onError: (message) => toast({ title: "The agent result could not be shown", description: message }),
  });

  /*
    A hydrated artifact is a view of what a RUN produced, so the user's own work takes
    the panel back: a new result on this tab, a new plan on it, or a different tab
    altogether ends the view, and so does another connection or another database, which can
    leave the same tab in front.

    Keyed on the identity of what a run PRODUCES rather than on the calls that produce
    it, because the paths that execute a statement — the toolbar, the command palette,
    an import, a generated statement — are many and wrapping them one at a time would
    miss one. Both outputs are watched because they are written separately: an explain
    run stores a plan and deliberately leaves `result` untouched
    (`use-query-execution.ts`), so a tab whose result is still null would otherwise
    keep showing the run's plan after the user asked for their own.
  */
  const agentArtifactDismiss = agentArtifact.dismiss;
  useEffect(() => {
    agentArtifactDismiss();
  }, [
    conn.activeConnection?.id,
    conn.activeCatalog,
    tabMgr.activeTabId,
    tabMgr.currentTab.result,
    tabMgr.currentTab.explainPlan,
    agentArtifactDismiss,
  ]);

  // A run persists a connection ID and no credential, so the process that resumes it
  // re-resolves the connection server-side. Only a connection the server can rebuild
  // to the SAME database has an id that survives that, which is why anything else
  // reaches the panel as null: the panel says why instead of posting a request the route
  // could only refuse — or, worse, accept while meaning a different database.
  //
  // Memoized because the resolver answers a new object on every call, and the panel is
  // memoized: a fresh one per keystroke re-rendered the whole panel (X5).
  const agentConnectionOf = useCallback(
    (connection: DatabaseConnection) =>
      resolveAgentRunConnectionId(
        connection,
        conn.servedSeeds,
        declaredFieldNames(engineCatalog, connection.type),
        conn.ownConnections,
      ),
    [conn.servedSeeds, engineCatalog, conn.ownConnections],
  );
  const agentConnectionId = useMemo(
    () => (conn.activeConnection === null ? null : agentConnectionOf(conn.activeConnection)),
    [conn.activeConnection, agentConnectionOf],
  );

  // Fail closed for the agent until the deployment masking policy has been read from the server.
  const readMasking = useCallback((): MaskingRules => {
    if (!maskingPolicyReady) return "unread";
    return maskingConfig;
  }, [maskingPolicyReady, maskingConfig]);

  const agent = useAgentShell({
    enabled: agentEnabled,
    lacksModel: agentMissing?.cause === "model-not-set-up",
    person: user?.username === undefined ? null : sessionPrincipal({ ...user, username: user.username }),
    connection: conn.activeConnection,
    resolved: agentConnectionId,
    catalog: conn.activeCatalog,
    connections: conn.connections,
    engineCatalog,
    saveOwnConnections: flushStorage,
    readMasking,
  });

  const setAgentSheetOpen = agent.sheet.onOpenChange;
  const { setActiveTabId } = tabMgr;
  /** The tab an answer is written into, with the editor in view: on a phone the sheet covers it. */
  const bringTabToFront = useStableCallback((tabId: string) => {
    if (applyInFlight) {
      refuseWhileApplying();
      return;
    }
    setActiveTabId(tabId);
    setAgentSheetOpen(false);
    setActiveMobileTab("editor");
  });
  // What leads to the agent from everywhere else, absent where it cannot open the connection (#3892).
  const agentEntries = useAgentEntries({
    offered: agent.place !== null,
    tabs: tabMgr.tabs,
    currentTab: tabMgr.currentTab,
    engine: activeEngine,
    catalog: engineCatalog,
    editor: queryEditorRef,
    toast,
    show: agent.show,
    bringToFront: bringTabToFront,
  });
  const { askAboutObject, panel: agentPanelRef } = agentEntries;

  // Data Masking: deployment policy comes from GET /api/masking-policy; the user's own
  // on/off preference stays local and applies only when the policy enables masking and
  // grants this role `canToggle`.
  const [userMaskingPref, setUserMaskingPref] = useState<boolean | null>(() => loadUserMaskingPreference());
  const effectiveMasking = maskingInForce(user?.role, maskingConfig, userMaskingPref ?? undefined);
  const userCanToggle = maskingConfig.enabled && canToggleMasking(user?.role, maskingConfig);

  const handleToggleMasking = useCallback(() => {
    setUserMaskingPref((prev) => {
      const next = !(prev ?? true);
      saveUserMaskingPreference(next);
      return next;
    });
  }, []);
  const toggleMasking = userCanToggle ? handleToggleMasking : undefined;
  // The grid's three masking inputs, handed to the profiler as one value it can memoize on.
  const profilerMasking = useMemo(
    () => ({ config: maskingConfig, enabled: effectiveMasking, role: user?.role }),
    [maskingConfig, effectiveMasking, user?.role],
  );

  const handleLoadQuery = useCallback(
    (q: string) => {
      if (!runsTheActiveTab) return;
      updateCurrentTab({ query: q });
    },
    [runsTheActiveTab, updateCurrentTab],
  );

  /*
    The Explorer's per-row items call this with the row's ADDRESS; without carrying it the
    tab opened with nothing selected (#459). The address rides the query string - the admin
    section is routed, so a param is what a section page can read - as one `path` parameter
    per SEGMENT (`objectPathQuery`), which is the shape that survives the round trip: the URL
    grammar escapes each segment, so a dot, a space or a `/` inside a name reaches the
    destination as itself, and the depth is the parameter count rather than a separator the
    reader has to guess at. `?table=<label>` did none of that and named a label two objects
    can share (#789, Task 35).

    The non-admin /monitoring route has no such reader, so it keeps the bare path.
  */
  const openMaintenance = useCallback(
    (_tab?: "global" | "tables" | "sessions", path?: readonly string[]) => {
      if (isAdmin) {
        router.push(path === undefined ? "/admin/operations" : `/admin/operations?${objectPathQuery(path)}`);
      } else {
        router.push("/monitoring");
      }
    },
    [isAdmin, router],
  );

  // One identity for the memoized surface this reaches (X5): the statement is read at the point
  // of use, the save, rather than captured from the tab on every keystroke.
  const handleSaveQuery = useStableCallback((name: string, description: string, tags: string[]) => {
    if (!conn.activeConnection) return;
    const newSavedQuery: SavedQuery = {
      id: newLocalId(),
      name,
      query: tabMgr.currentTab.query,
      description,
      connectionType: conn.activeConnection.type,
      tags,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    storage.saveQuery(newSavedQuery);
    setSavedKey((prev) => prev + 1);
    toast({ title: "Query Saved", description: `"${name}" has been added to your saved queries.` });
  });

  // === Modal and overlay handlers (handed to `StudioModals`) ===
  // Each is a trivial `useCallback` so the extracted surface keeps one identity where it can
  // (X5); the dialogs themselves are closed by default and render nothing, so the stabilisation
  // is hygiene, not a keystroke budget item.
  const closeCreateTable = useCallback(() => setCreateTableOpenedOn(null), []);
  const closeSaveQuery = useCallback(() => setIsSaveQueryModalOpen(false), []);
  const closeImport = useCallback(() => setImportOpenedOn(null), []);
  const closeSafety = useCallback(() => setSafetyCheckQuery(null), [setSafetyCheckQuery]);
  // Bound to the connection the statement was confirmed for: the hook runs nothing on another one.
  const proceedSafety = queryExec.proceedSafetyCheck;
  const closeProfiler = useCallback(() => setProfilerOpenedOn(null), []);
  const closeCodeGen = useCallback(() => setCodeGenOpenedOn(null), []);
  const closeTestData = useCallback(() => setTestDataOpenedOn(null), []);
  // A modal's statement runs in its object's database (#1530); an import runs in the active one.
  const catalogOfObject = useCallback(
    (path: readonly string[] | null) =>
      path === null || metadata === null ? undefined : catalogOfPath(metadata.capabilities, path),
    [metadata],
  );
  // Both dialogs stay open on a failure and show its message (#1396, #3316), so each is handed the failure channel.
  const runTestData = useCallback(
    (sql: string, onFailure?: (message: string) => void) =>
      executeQuery(sql, undefined, false, {
        ...catalogField(catalogOfObject(testDataOpenedOn?.path ?? null)),
        onFailure,
      }),
    [executeQuery, catalogOfObject, testDataOpenedOn],
  );
  const runCreateTable = useCallback(
    (sql: string) =>
      executeQuery(sql, undefined, false, catalogField(catalogOfObject(createTableOpenedOn?.container ?? null))),
    [executeQuery, catalogOfObject, createTableOpenedOn],
  );
  // The import dialog stays open on a failure and shows its message (#1396), so it is handed both.
  const runImport = useCallback(
    (sql: string, onFailure: (message: string) => void) => executeQuery(sql, undefined, false, { onFailure }),
    [executeQuery],
  );

  const { connections, setConnections, setActiveConnection } = conn;
  const handleConnect = useCallback(
    (c: DatabaseConnection) => {
      storage.saveConnection(c);
      const userConns = storage.getConnections();
      const managedConns = connections.filter((mc) => mc.managed && !userConns.some((uc) => uc.id === mc.id));
      setConnections([...managedConns, ...userConns]);
      setActiveConnection(c);
      closeConnectionModal();
    },
    [connections, setConnections, setActiveConnection, closeConnectionModal],
  );

  const handleNavigateMonitoring = useCallback(() => router.push("/monitoring"), [router]);
  const handleFormatQuery = useCallback(() => queryEditorRef.current?.format(), []);
  const handleShowShortcuts = useCallback(() => shortcutsDialogRef.current?.open(), []);
  const handleLoadSavedQuery = useCallback(
    (q: string) => {
      if (!runsTheActiveTab) return;
      updateCurrentTab({ query: q });
      setBottomPanelMode("results");
    },
    [runsTheActiveTab, updateCurrentTab, setBottomPanelMode],
  );
  const handleLoadHistoryQuery = useCallback(
    (q: string) => {
      if (!runsTheActiveTab) return;
      updateCurrentTab({ query: q });
      setBottomPanelMode("results");
    },
    [runsTheActiveTab, updateCurrentTab, setBottomPanelMode],
  );

  const maskingExemptColumns = metadata?.capabilities.maskingExemptColumns;
  /**
   * Write what is on screen to a file.
   *
   * `hydrated` is the agent artifact the bottom panel is showing, or null when the
   * tab's own rows are what the user is looking at. It is passed in rather than read
   * back off the tab because the two disagree exactly when it matters (B34): a run's
   * result is hydrated into the grid without touching the tab, so an export that read
   * `currentTab.result` wrote rows nobody was looking at. That is why the menu used to
   * be hidden over a hydrated view instead of retargeted.
   */
  const buildExportSource = useCallback(
    (hydrated: AgentArtifactHydration | null): ResultExportSource | null => {
      const source = hydrated?.result ?? tabMgr.currentTab.result;
      if (!source) return null;
      // The columns the engine declared for THIS result. The writers read every row by
      // these names rather than by whatever keys row 0 happens to carry, so a row with
      // a different key order — or a document store's row missing a field entirely —
      // lands in the right column instead of shifting the rest.
      const fields = source.fields;
      // The same split the grid makes, from the same function: a column this engine excused must
      // not arrive starred out in the rows a run is handed, or the grid would draw it open over
      // values that are already asterisks.
      // A run's rows are read by the exemption of the engine that answered them, not of the open connection's.
      const exemption = hydrated === null ? maskingExemptColumns : hydrated.maskingExemptColumns;
      const { masked: sensitiveColumns } = splitMaskedColumns(fields, maskingConfig, exemption);
      const rows = effectiveMasking ? applyMaskingToRows(source.rows, fields, sensitiveColumns) : source.rows;
      return {
        rows,
        fields,
        // A run's rows did not come from this tab, so the SQL forms take the neutral
        // fallback name: naming the tab's table would attribute them to a table that
        // never produced them.
        tabName: hydrated === null ? tabMgr.currentTab.name : FALLBACK_TABLE_NAME,
        // The statement that fetched the tab's own rows names their table when it reads
        // exactly one (#1386); a run's rows were fetched by no statement of this tab.
        query: hydrated === null ? tabMgr.currentTab.resultQuery : undefined,
        engine: activeEngine ?? undefined,
        // The types the engine declared for THIS result, which is what the DDL form
        // writes when they are there — the only source for a computed column.
        columnTypes: source.columnTypes,
      };
    },
    [
      tabMgr.currentTab.result,
      tabMgr.currentTab.name,
      tabMgr.currentTab.resultQuery,
      maskingConfig,
      maskingExemptColumns,
      effectiveMasking,
      activeEngine,
    ],
  );

  /**
   * The file `format` writes of the rows on screen, or null where there is none: no result, or a SQL form of an engine
   * whose catalog entry states no SQL writing, which is refused with a toast carrying Studio's sentence so neither
   * Export nor Copy writes anything. Any other error is raised. A SQL form of an engine whose provider package writes
   * its typed cells or column types is written by Studio's server (`sqlExportWrittenOnServer`): the file is answered
   * as a promise of the text the server wrote from the rows on screen, masked as they are drawn, sent in row chunks
   * through `httpSqlWriter` (src/lib/export/sql-export-chunks.ts), and a refusal on that path is the same toast with
   * the server's sentence.
   */
  const buildResultFile = useCallback(
    (
      format: ResultExportFormat,
      hydrated: AgentArtifactHydration | null,
      csvDelimiter?: CsvDelimiter,
    ): ResultExportFile | null | Promise<ResultExportFile | null> => {
      const source = buildExportSource(hydrated);
      if (source === null) return null;
      if (sqlExportWrittenOnServer(format, source)) {
        const writer = conn.activeConnection === null ? undefined : httpSqlWriter(conn.activeConnection);
        return buildResultFileWith(format, { ...source, csvDelimiter }, writer).catch((error: unknown) => {
          toast({
            title: "SQL export refused",
            description: error instanceof Error ? error.message : String(error),
            variant: "destructive",
          });
          return null;
        });
      }
      try {
        return buildResultExport(format, { ...source, csvDelimiter });
      } catch (error) {
        if (!(error instanceof SqlExportRefusedError)) throw error;
        toast({ title: "SQL export refused", description: error.message, variant: "destructive" });
        return null;
      }
    },
    [buildExportSource, toast, conn.activeConnection],
  );

  const exportResults = useCallback(
    (format: ResultExportFormat, hydrated: AgentArtifactHydration | null = null, csvDelimiter?: CsvDelimiter) => {
      const fileName = (extension: string) => resultExportFileName(extension, hydrated?.runId);
      withResultFile(buildResultFile(format, hydrated, csvDelimiter), (file) =>
        downloadText(file.content, file.mimeType, fileName(file.extension)),
      );
    },
    [buildResultFile],
  );

  /**
   * The same rows, in the same format, onto the clipboard (#701).
   *
   * Two things this shares with the export above, and both are the reason it is built
   * from the same function rather than beside it: the masking, so the clipboard is not
   * a way around a masked column, and the rows, so a hydrated run's result is copied
   * as what is on screen rather than as the tab's own.
   *
   * What it does NOT share is the byte-order mark. That is added by `downloadText` for
   * a spreadsheet reading bytes off disk; a paste carrying it would open with an
   * invisible character wherever it landed.
   *
   * The outcome is reported only once the write has one (B43). `writeToClipboard`
   * falls back to the editing command where there is no secure context — several
   * distribution channels serve plain HTTP — and when both routes are gone the user is
   * told, because the alternative is discovering an empty clipboard mid-paste.
   */
  const copyResults = useCallback(
    (format: ResultExportFormat, hydrated: AgentArtifactHydration | null = null, csvDelimiter?: CsvDelimiter) => {
      withResultFile(buildResultFile(format, hydrated, csvDelimiter), (file) => {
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
   * Every tab-opening gesture, and the ONE refusal they share (D82).
   *
   * REFUSED while an object apply is in flight, on the same rule and with the same words as the
   * new-tab shortcut (D82). This is the second door into that window and the only palette entry
   * that was measured to reach it: `handleTableClick` ends with `setActiveTabId(newId)`, the shell
   * renders the Source pane only for an active Source tab, and the palette's Cmd/Ctrl+K listener is
   * on `document`, so a reader inside the apply dialog can press it, search, and take the pane and
   * the dialog down with the statement already sent. The reasoning is in `refuseWhileApplying`.
   *
   * ONE FUNNEL IS THE POINT rather than tidiness. The guard's value is that nothing can reach the
   * window around it, so a second copy of it is a second place for it to be forgotten. The object
   * tree, the mobile explorer and the key browser all arrive here, and the two gestures that are
   * covered and aria-hidden by the modal are that same case: one funnel, one rule, no drift.
   *
   * The DATABASE is the one gesture-specific fact that outlives this call. A key belongs to the
   * numbered database its panel walked, and the runs that come after this one - the next Run, a
   * selection, an inline edit, the next page - are all about that same key, so the number goes onto
   * the TAB rather than into this request. `undefined`/`null` is the panel saying "the engine's own
   * session database", which is not an override at all: that activation opens the tab it always did.
   *
   * The path and that database are also the tab's ORIGIN, and it is what makes one rule hold for every
   * gesture that arrives here: `handleTableClick` focuses a tab already open for the same object in
   * the same database while its statement is unedited, rather than opening a second and reading the
   * same rows again.
   *
   * STABLE, and read at call time (X5): `handleTableClick` depends on the tabs, so it is a new
   * function after every keystroke, and every handler below that reaches the memoized sidebar
   * comes through here.
   */
  /**
   * Makes the database `path` sits in the active one (#1530), except during a transaction, whose
   * database must stay active. The tree is where a server-level connection's database is chosen:
   * activating a database, a schema, a folder or an object inside one all land here.
   */
  const activateCatalogOf = useStableCallback((path: readonly string[]) => {
    const catalog = metadata === null ? undefined : catalogOfPath(metadata.capabilities, path);
    if (catalog === undefined || catalog === conn.activeCatalog) return catalog;
    if (txn.transactionActive) {
      // The click changed nothing, and the row it marks may be scrolled out of view.
      toast({
        title: `The open transaction stays in ${conn.activeCatalog}`,
        description: `Commit or roll it back to work in ${catalog}.`,
      });
    } else {
      conn.setActiveCatalog(catalog);
    }
    return catalog;
  });
  const currentContainer = useMemo(
    () => (conn.activeCatalog === undefined ? undefined : [conn.activeCatalog]),
    [conn.activeCatalog],
  );

  const openTabFor = useStableCallback(
    (
      path: readonly string[],
      key?: { readonly columns: readonly ColumnSchema[]; readonly database?: number | null },
    ) => {
      if (applyInFlight) {
        refuseWhileApplying();
        return;
      }
      // An object in another database makes that one active and runs there (#1530).
      const catalog = activateCatalogOf(path);
      const run: RunTabStatement =
        catalog === undefined
          ? queryExec.executeQuery
          : (query, tabId, isExplain, options) =>
              queryExec.executeQuery(query, tabId, isExplain, { ...options, catalog });
      if (key === undefined) {
        // An object activation stays the two-argument call its readers and its tests describe.
        tabMgr.handleTableClick(path, run);
        return;
      }
      // A key from the key browser: its columns are the type the page carried, or none for a key no
      // page described, and the last argument says the path names a key, so a key named like the
      // prefix group the tree draws (`cache:*`) is read rather than scanned.
      tabMgr.handleTableClick(path, run, key.columns, key.database ?? undefined, true);
    },
  );

  // A Source tab opener with one identity, for the same reason: `openSourceTab` depends on the tabs.
  const openSourceTab = useStableCallback((object: DatabaseObject) => tabMgr.openSourceTab(object));

  /** Save an object's bytes as a file (#3855): the reader's own use of the connection, and no tab. */
  const onDownloadObject = useStableCallback((object: DatabaseObject) => {
    if (conn.activeConnection === null) return;
    conn.markActiveUsed();
    void downloadObject(conn.activeConnection, object);
  });

  /**
   * The upload whose dialog is open (#3874), on the connection it was asked for. Once its file is stored, or may be,
   * every open Source tab is told that something changed, and the place that asked shows what is there now.
   */
  const [uploadRequest, setUploadRequest] = useState<ObjectUploadRequest | null>(null);
  /** The object a file last took the place of, for the row of the Keys panel that shows it. */
  const [replacedObject, setReplacedObject] = useState<React.ComponentProps<typeof Sidebar>["replacedObject"]>();
  const onUploadObject = useStableCallback(({ onWritten, ...upload }: Omit<ObjectUploadRequest, "connection">) => {
    if (conn.activeConnection === null) return;
    conn.markActiveUsed();
    const connection = conn.activeConnection;
    setUploadRequest({
      ...upload,
      connection,
      onWritten: (name) => {
        objectsChanged();
        if ("path" in upload.target) {
          setReplacedObject({ connectionId: connection.id, kind: upload.kind, path: upload.target.path });
        }
        onWritten(name);
      },
    });
  });

  /**
   * Run a row action the provider declared on the row's kind (Describe, Logs), in a tab of its own.
   * It opens and activates a tab, so it is refused while an apply is in flight on the rule and with the
   * words every other tab-opening gesture here uses (`openTabFor`).
   */
  const runRowAction = useStableCallback((object: DatabaseObject, actionId: string) => {
    if (applyInFlight) {
      refuseWhileApplying();
      return;
    }
    tabMgr.runRowAction(object, actionId, queryExec.executeQuery);
  });

  /**
   * Run the row action an object's kind declares for activation (`KindRowAction.activates`), focusing
   * the tab an earlier activation of it opened. Refused while an apply is in flight on the same rule
   * and with the same words as the menu's row action above, because it opens and activates a tab too.
   */
  const activateRowAction = useStableCallback((object: DatabaseObject, actionId: string) => {
    if (applyInFlight) {
      refuseWhileApplying();
      return;
    }
    tabMgr.activateRowAction(object, actionId, queryExec.executeQuery);
  });
  const { handleGenerateSelect, handleGenerateCount } = tabMgr;

  /** Open and run the statement for one object, addressed by its PATH (#789). See `openTabFor`. */
  const onTableClick = useCallback((path: readonly string[]) => openTabFor(path), [openTabFor]);

  /**
   * A key activated in the key browser.
   *
   * THE TYPE IS THE PAGE'S, so this asks the server for nothing before it opens a tab. The panel drew
   * the row from a batch that described it, and re-reading it here would be a second opinion about a
   * value between two requests — the same reason the panel's rows carry types at all.
   *
   * A key is NOT A SCHEMA NODE: the cache `handleTableClick` looks objects up in holds prefix groups,
   * so the type is handed to it instead of looked up. That is also why a key no page described is
   * passed as no columns at all — the generator's own unknown branch then opens the editor on
   * `TYPE <key>`, which reports what the key is rather than opening a read nobody chose.
   *
   * The same refusal as every other tab-opening gesture, because a key activation ends in
   * `setActiveTabId` too — and it is `openTabFor`'s rather than a second copy of it.
   *
   * THE WALKED DATABASE TRAVELS WITH THE TAB. The panel walked ONE numbered database, and an engine of
   * numbered databases may have no database-qualified key syntax: the database is a property of the connection (`SELECT n`), so
   * `GET report:daily` cannot name the one it means. Running this statement on the session's
   * database is what answered `(nil)` for a key that had just been listed, which is why the number
   * is handed over. `null` is the panel saying "the engine's own session database" - nothing to
   * override - so that activation is the call it has always been.
   *
   * A DECLARED KEY KIND OPENS THE KEY'S SOURCE TAB INSTEAD (spec 4.6). An engine whose key kind is
   * `enumeratedBy: "key-browser"` (`keyBrowserKind`) shows a key's value and metadata through the
   * object surface, addressed by the key alone, so nothing is generated and nothing runs where the
   * call below would write a read and execute it. The same refusal comes first, because this opens a
   * tab too and ends in `setActiveTabId` (D82). An engine that declares no such kind keeps the call below.
   * STABLE, and read at call time (X5), as `openTabFor` is: the metadata and the apply latch it reads
   * change while the sidebar it is handed to is memoized.
   */
  const onOpenKey = useStableCallback((key: string, type: string | null, database?: number | null) => {
    const keyKind = metadata === null ? undefined : keyBrowserKind(metadata.capabilities);
    if (keyKind === undefined) {
      openTabFor([key], {
        columns: type === null ? [] : [{ name: "type", type, nullable: false, isPrimary: false }],
        database,
      });
      return;
    }
    if (applyInFlight) {
      refuseWhileApplying();
      return;
    }
    openSourceTab({ path: [key], kind: keyKind.id, name: key });
  });

  /**
   * A row activated in the object tree (#789).
   *
   * Gated on the kind's declared ROLE, never on its id: `handleTableClick` generates a
   * query and EXECUTES it, so handing it a routine or a trigger would run
   * `SELECT * FROM order_total(integer) LIMIT 50` against the database. The old flat
   * explorer could not reach that state because it only ever listed relations; the tree
   * lists every kind the object surface enumerates (`enumerableKinds`: every declared kind
   * but one only the Keys panel enumerates, such as a key-value engine's `key`), so the gate is what keeps
   * a click on a function from being a failed statement in the reader's history.
   *
   * The PATH and not the name. `name` is the label and `path` is the address (standing
   * ruling 2), and the generator now takes segments, so an object outside the session
   * default container generates a QUALIFIED statement instead of a bare identifier the
   * server cannot resolve.
   *
   * THREE ARMS, in this order, each gated on a declaration: a relation kind previews its rows; else
   * a kind with an activating row action runs it; else a kind with source opens its Source tab.
   * A key space root the first two arms would not take never arrives: the sidebar opens its keys
   * (`activationBrowsesKeys`).
   */
  const onObjectClick = useCallback(
    (object: DatabaseObject) => {
      if (metadata === null) return;
      if (relationKindIds(metadata.capabilities).includes(object.kind)) {
        onTableClick(object.path);
        return;
      }
      /*
       * A NON-RELATION row whose kind declares an ACTIVATING row action runs it: a cluster engine's pod
       * runs its Logs for the last 50 lines, the way a table previews 50 rows. It comes before the
       * source arm below, so a pod, whose kind also declares source, does not open its YAML; that
       * stays one menu item away as View Source.
       *
       * The gate is the DECLARATION (`KindRowAction.activates`) and never the kind id, exactly as
       * the branch above and the one below are.
       */
      const activation = activationRowActionForKind(metadata.capabilities, object.kind);
      if (activation !== undefined) {
        activateRowAction(object, activation.id);
        return;
      }
      /*
       * A NON-RELATION row whose kind declares source opens its Source tab (#789 Phase 2).
       *
       * One gesture, one behaviour per row, never two on one row. A relation that ALSO has
       * source, a view or a table whose engine serves its definition, took the branch above and keeps its data
       * preview; its definition is one menu item away. The alternative, activating both, would
       * open two tabs from one press, and the alternative to THIS arm is the state Phase 1 left
       * every routine, trigger and package in: a row that does nothing at all on click, on
       * Enter and on Space.
       *
       * The gate is the DECLARATION and never the kind id, exactly as the branch above is.
       */
      if (kindHasSource(metadata.capabilities, object.kind)) openSourceTab(object);
    },
    [activateRowAction, metadata, onTableClick, openSourceTab],
  );

  /**
   * The row menu's actions, all six of them (U22, #789).
   *
   * This shell is the one that has every destination: the modals below, the create-table
   * modal, and the admin Operations page the maintenance items deep-link to. WHICH of them
   * a given row is offered is not decided here - `rowActions` reads the provider's
   * declaration for that row's kind - so this object is only the list of what the shell can
   * do at all.
   *
   * Every one of them carries `object.path`. An object is TARGETED by its address and
   * RESOLVED by its address (#789, Task 35): the narrowing to `object.name` that used to
   * stand here handed a label on, and the modals resolved it with a find-by-name that
   * answers the first object carrying that label, so Profile on one `customers` opened the
   * other one's columns with no error.
   *
   * Maintenance is withheld from a non-admin because the page it opens is the admin one; the
   * other five are the same for every role, exactly as the flat explorer had them.
   */
  // Why Studio writes no generated statement for the active engine's objects, or null: the row menus draw Generate Query
  // and Generate Count Query disabled with it.
  const statementsRefused = generatorRefusalFor(activeEngine, metadata?.capabilities);
  const objectActions = useMemo<TreeRowActionHandlers>(
    () => ({
      statementsRefused,
      onGenerateSelect: (object) => handleGenerateSelect(object.path),
      onGenerateCount: (object) => handleGenerateCount(object.path),
      onProfileObject: (object) => setProfilerOpenedOn({ path: object.path, connectionId: openConnectionId }),
      onGenerateCode: (object) => setCodeGenOpenedOn({ path: object.path, connectionId: openConnectionId }),
      onGenerateTestData: (object) => setTestDataOpenedOn({ path: object.path, connectionId: openConnectionId }),
      onOpenMaintenance: isAdmin ? (object) => openMaintenance("tables", object.path) : undefined,
      onCreateObject: openCreateTable,
      onViewSource: openSourceTab,
      onRowAction: runRowAction,
      onAskAgent: askAboutObject,
    }),
    [
      askAboutObject,
      statementsRefused,
      handleGenerateSelect,
      handleGenerateCount,
      openConnectionId,
      openSourceTab,
      runRowAction,
      isAdmin,
      openMaintenance,
      openCreateTable,
    ],
  );

  const requestDeleteConnection = useCallback((id: string) => {
    setPendingDeleteConnectionId(id);
  }, []);

  const handleDeleteConnection = (id: string) => {
    // Clean up the server-side provider cache and close connections and tunnels, best effort. The connection is sent as
    // every route is sent one, a connection of the user's own as its record: without governance the server removes only
    // the providers that record's own key names, and refuses a bare id outside the seed namespace.
    const deleted = conn.connections.find((c) => c.id === id);
    if (deleted) {
      appFetch("/api/db/disconnect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(buildConnectionPayload(deleted)),
      }).catch(() => {
        /* best-effort cleanup */
      });
    }

    storage.deleteConnection(id);
    // Preserve managed (seed) connections that aren't in localStorage
    const userConns = storage.getConnections();
    const managedConns = conn.connections.filter((c) => c.managed && !userConns.some((uc) => uc.id === c.id));
    const updated = [...managedConns, ...userConns];
    conn.setConnections(updated);
    // Rebuilt from storage, `updated` still holds the connections the server refuses while custom
    // connections are off, so the next selection is the first connection the lists show. The page
    // chooses it, not the person, so it is not counted as used: one whose requests resume billed
    // compute is held until the person uses it (CL-CORE-2). A connection whose type names no engine the page's catalog
    // serves is listed but never made active (FND-1), so the fallback is the first one listed whose engine is served.
    const listed = connectionsUnderPolicy(updated, { customConnections: conn.customConnections });
    const fallback = listed.find((c) => engineRefusal(engineCatalog, c.type) === null) ?? null;
    if (conn.activeConnection?.id === id) conn.activateFallback(fallback);
  };

  const confirmDeleteConnection = () => {
    if (!pendingDeleteConnectionId) return;
    handleDeleteConnection(pendingDeleteConnectionId);
    setPendingDeleteConnectionId(null);
  };

  /** The agent's query in a tab of its own, where the person reads it and runs it. */
  const handleApplyStatement = useCallback(
    (sql: string) => {
      if (!openInNewTab(sql)) return;
      // On a phone the sheet covers the editor, and the editor may not be the view under it.
      setAgentSheetOpen(false);
      setActiveMobileTab("editor");
    },
    [openInNewTab, setAgentSheetOpen],
  );

  const showAgentRows = useStableCallback(async (result: AgentTurnResult, question: string) => {
    if (!(await agentArtifact.show(agent.rows.forPanel(result, question)))) return;
    setAgentSheetOpen(false);
    setActiveMobileTab("editor");
  });

  /**
   * Makes the database of a conversation the open one, as a click on it does, and answers null. Where that would end
   * something the person began, it answers what they have to do first. Where no connection here opens that database, the
   * open one stays and the conversation can only be read.
   */
  const openAgentPlace = useStableCallback(({ connectionId, catalog }: ConversationPlace): string | null => {
    // More than one can open it: the server's own connection and a copy of it that nobody changed.
    const opening = conn.connections.filter(
      (connection) =>
        engineRefusal(engineCatalog, connection.type) === null &&
        serverIdOf(connection, agentConnectionOf(connection)) === connectionId,
    );
    const openId = conn.activeConnection?.id;
    const connection =
      opening.find(({ id }) => id === openId) ?? opening.find(({ managed }) => managed) ?? opening.at(0);
    if (connection === undefined) return null;
    const isOpen = connection.id === openId;
    if (isOpen) {
      // The conversation names none of its databases, or the connection names its own now.
      if (catalog === undefined) return null;
      if (metadata !== null && !declaresCatalogSessions(metadata.capabilities)) return null;
    } else if (catalog !== undefined && namesOwnDatabase(connection, engineCatalog)) return null;

    const open = agent.target?.name;
    if (open !== undefined && txn.transactionActive) return transactionOpenOn(open);
    if (open !== undefined && editing.pendingChanges.length > 0) return rowsNotAppliedOn(open);
    if (!isOpen) conn.setActiveConnection(connection, catalog);
    else if (catalog !== undefined) {
      conn.setActiveCatalog(catalog);
      // A connection the page opened by itself may wait for its first use before it reads anything.
      conn.markActiveUsed();
    }
    return null;
  });
  const signInAgain = useCallback(() => router.push(signInPath(currentAppPath())), [router]);

  const agentDesk = agentEntries.desk;
  const agentHost = useMemo(
    () => ({
      editor: agentDesk,
      masking: effectiveMasking ? maskingConfig : null,
      onOpenInTab: handleApplyStatement,
      onShowRows: (result: AgentTurnResult, question: string) => void showAgentRows(result, question),
    }),
    [agentDesk, effectiveMasking, maskingConfig, handleApplyStatement, showAgentRows],
  );
  const agentTable = useMemo(
    () => relationObjects(conn.schema, metadata?.capabilities)[0]?.name ?? null,
    [conn.schema, metadata?.capabilities],
  );

  /** One panel, two places: beside the editor, and under 768 px a sheet. What it holds is above both. */
  const agentPlace = isMobile ? { sheet: agent.sheet } : { side: agent.side };
  const agentPanel =
    agentMissing === null ? (
      <AgentPanel
        conversation={agent.conversation}
        rows={agent.rows}
        target={agent.target}
        open={agent.open}
        place={agent.place}
        table={agentTable}
        host={agentHost}
        nameOf={agent.nameOf}
        ref={agentPanelRef}
        asks={agentEntries.asks}
        columnValues={agent.columnValues}
        onAttach={agentEntries.askAboutEditor}
        {...agentPlace}
        isPersonUnread={isUserUnread}
        openPlace={openAgentPlace}
        onSignIn={signInAgain}
      />
    ) : (
      <AgentNotSetUp cause={agentMissing.cause} details={agentMissing.details} {...agentPlace} />
    );

  const tabBarTabs = useTabSummaries(tabMgr.tabs);

  return (
    <div className="flex h-screen w-full bg-canvas text-fg overflow-hidden font-sans select-none">
      <ResizablePanelGroup id="studio-main" orientation="horizontal" className="h-full">
        {/* A stable `id` is what keeps the layout attached to the right panel once
            a sibling is conditional (the agent); it replaces v3's `order`,
            since v4 keys its layout by panel id. Sizes are strings on purpose:
            v4 reads a bare number as pixels and a unitless string as a percentage. */}
        {/*
          Not merely hidden: `react-resizable-panels` 4 puts a `Panel`'s `className`
          on a NESTED div ("Class is applied to nested HTMLDivElement to avoid styles
          that interfere with Flex layout"), so `hidden md:block` hid the sidebar's
          CONTENTS while the panel itself kept its 22% of the row. At 390px that left
          the studio body 211px wide with its own header overlapping. A panel the
          viewport cannot show has to be out of the group, not styled out of sight.
        */}
        {!isMobile && (
          <>
            <ResizablePanel id="studio-sidebar" defaultSize="22" minSize="15" maxSize="35">
              <Sidebar
                connections={conn.connections}
                activeConnection={conn.activeConnection}
                onSelectConnection={pickConnection}
                onDeleteConnection={requestDeleteConnection}
                onEditConnection={editConnectionAction}
                onDuplicateConnection={duplicateConnectionAction}
                favoriteConnectionIds={favoriteIds}
                onToggleFavoriteConnection={toggleFavorite}
                connectionOrder={connectionOrder}
                onReorderConnections={handleReorderConnections}
                {...connectionGroupProps}
                onAddConnection={addConnectionAction}
                governed={conn.governance}
                connectionAccessUnavailable={conn.connectionAccessUnavailable}
                unavailableSamples={conn.unavailableSamples}
                onObjectClick={onObjectClick}
                onOpenKey={onOpenKey}
                onDownloadObject={onDownloadObject}
                onUploadObject={onUploadObject}
                replacedObject={replacedObject}
                objectActions={objectActions}
                onShowDiagram={handleShowDiagram}
                metadata={metadata}
                metadataError={metadataError}
                onRetryMetadata={retryMetadata}
                objectScanDeferred={conn.objectScanDeferred || billedComputeHold}
                deferredForBilledCompute={billedComputeHold && !conn.objectScanDeferred}
                onLoadObjects={conn.loadObjects}
                objectRefreshToken={objectRefreshToken}
                connectionPulse={connectionPulse}
                currentContainer={currentContainer}
                onContainerActivate={activateCatalogOf}
              />
            </ResizablePanel>
            <ResizableHandle className="w-1 bg-transparent hover:bg-brand-tint/30 transition-colors" />
          </>
        )}
        <ResizablePanel id="studio-body" defaultSize={showsAgent ? undefined : "78"}>
          <div className="flex-1 flex flex-col min-w-0 h-full bg-surface pb-16 md:pb-0">
            <StudioMobileHeader
              connections={conn.connections}
              activeConnection={conn.activeConnection}
              connectionPulse={connectionPulse}
              user={user}
              isAdmin={isAdmin}
              activeMobileTab={activeMobileTab}
              isExecuting={tabMgr.currentTab.isExecuting}
              queryEditorRef={queryEditorRef}
              transactionActive={txn.transactionActive}
              playgroundMode={txn.playgroundMode}
              editingEnabled={editingEnabled}
              onSelectConnection={pickConnection}
              onAddConnection={addConnectionAction}
              onLogout={handleLogout}
              onSaveQuery={openSaveQuery}
              onClearQuery={handleClearQuery}
              onExecuteQuery={handleMobileExecuteQuery}
              onCancelQuery={cancelEditorQuery}
              cancelMode={cancelControlMode(metadata)}
              {...transactionHandlers}
              onToggleEditing={onToggleEditing}
              onImport={openImport}
              onExplain={metadata?.capabilities.supportsExplain ? handleMobileExplain : undefined}
              offersFormat={metadata?.capabilities.supportsSqlFormat !== false}
              // Absent while the runtime is off, so the header carries no control
              // that would open a panel that does not exist.
              onAskAgent={agentEntries.askAboutTab}
            />

            <StudioDesktopHeader
              activeConnection={conn.activeConnection}
              connectionPulse={connectionPulse}
              user={user}
              isAdmin={isAdmin}
              onLogout={handleLogout}
            />

            <StudioTabBar
              tabs={tabBarTabs}
              activeTabId={tabMgr.activeTabId}
              editingTabId={tabMgr.editingTabId}
              editingTabName={tabMgr.editingTabName}
              onSetActiveTabId={tabMgr.setActiveTabId}
              onSetEditingTabId={tabMgr.setEditingTabId}
              onSetEditingTabName={tabMgr.setEditingTabName}
              onSetTabs={tabMgr.setTabs}
              onCloseTab={closeTabAndCancel}
              onAddTab={handleAddTab}
            />

            {conn.statementCapture === "full" && (
              // One line, never a dialog: the server's query log records every statement in full
              // (docs/GOVERNANCE.md#grants-and-the-connection-list).
              <p role="note" className="px-3 py-1 text-xs text-fg-secondary border-b border-hairline bg-sunken">
                {STATEMENT_CAPTURE_NOTICE}
              </p>
            )}

            <StorageOwnerNotice hold={storageHold} refusedKeys={refusedKeys} onCheck={checkHold} />

            <RefusedConnectionsNotice refused={refusedConnections} />

            {storageSyncError !== null && (
              <div
                data-testid="storage-sync-error"
                role="alert"
                className="flex items-start gap-2 border-b border-hairline bg-danger-tint/10 px-3 py-1.5 text-danger"
              >
                <TriangleAlert strokeWidth={1.5} className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                <span className="min-w-0 text-xs break-words">
                  <span className="font-medium">Changes could not be saved.</span> {storageSyncError}
                </span>
              </div>
            )}

            {maskingPolicyFailed && (
              <div
                data-testid="masking-policy-error"
                role="alert"
                className="flex items-start gap-2 border-b border-hairline bg-warning-tint/10 px-3 py-1.5 text-warning"
              >
                <TriangleAlert strokeWidth={1.5} className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                <span className="min-w-0 text-xs break-words">
                  The masking rules of this server could not be read. Results are masked by the built-in rules only.
                </span>
              </div>
            )}

            <main className="flex-1 overflow-hidden relative">
              {showDiagram && (
                /*
                  A visible fallback, not `null`: this is the heaviest chunk in the
                  tree (`@xyflow/react` + elk + snapdom), so the wait is the one the
                  user is most likely to see — and a click that shows nothing at all
                  reads as a broken button, which is answered by clicking it again.
                  The boundary sits ABOVE the lazy element, which is where a chunk that
                  never arrives throws; below it, the failure reaches the app's error page.
                */
                <ChunkBoundary label="The diagram" className="absolute inset-0 z-20" onDismiss={handleHideDiagram}>
                  <React.Suspense
                    fallback={<ViewLoading label="Loading the diagram" className="absolute inset-0 z-20" />}
                  >
                    <SchemaDiagram
                      schema={conn.schema}
                      capabilities={metadata?.capabilities}
                      schemaError={conn.schemaError}
                      isLoadingSchema={conn.isLoadingSchema}
                      onRetrySchema={handleRetrySchema}
                      onClose={handleHideDiagram}
                    />
                  </React.Suspense>
                </ChunkBoundary>
              )}

              {/* Mobile: Database Tab */}
              {activeMobileTab === "database" && (
                <div className="md:hidden h-full bg-sunken overflow-auto p-4">
                  <div className="mb-4 flex items-center justify-between">
                    <h2 className="text-xs font-medium text-fg-secondary">Connections</h2>
                    {addConnectionAction && (
                      <Button
                        variant="outline"
                        size="sm"
                        className="h-8 text-xs border-hairline-strong dark:border-hairline-strong hover:bg-fill dark:hover:bg-fill"
                        onClick={addConnectionAction}
                      >
                        <Plus strokeWidth={1.5} className="w-3 h-3 mr-1" /> Add
                      </Button>
                    )}
                  </div>
                  <ConnectionsList
                    connections={conn.connections}
                    activeConnection={conn.activeConnection}
                    onSelectConnection={(c) => {
                      // A refused pick (FND-1) leaves the list open, where the refusal was made.
                      if (pickConnection(c)) setActiveMobileTab("editor");
                    }}
                    onDeleteConnection={requestDeleteConnection}
                    onDuplicateConnection={duplicateConnectionAction}
                    favoriteConnectionIds={favoriteIds}
                    onToggleFavoriteConnection={toggleFavorite}
                    connectionOrder={connectionOrder}
                    onReorderConnections={handleReorderConnections}
                    {...connectionGroupProps}
                    onAddConnection={addConnectionAction}
                    governed={conn.governance}
                    accessUnavailable={conn.connectionAccessUnavailable}
                    unavailableSamples={conn.unavailableSamples}
                  />
                </div>
              )}

              {/* Mobile: Schema Tab */}
              {activeMobileTab === "schema" && (
                <div className="md:hidden h-full bg-sunken overflow-auto p-4">
                  {conn.activeConnection ? (
                    <ChunkBoundary label="The schema explorer">
                      <React.Suspense
                        fallback={<ViewLoading label="Loading the schema" className="absolute inset-0 z-20" />}
                      >
                        <SchemaExplorer
                          schema={conn.schema}
                          isLoadingSchema={conn.isLoadingSchema}
                          schemaError={conn.schemaError}
                          onTableClick={(path) => {
                            onTableClick(path);
                            setActiveMobileTab("editor");
                          }}
                          onGenerateSelect={(path) => {
                            tabMgr.handleGenerateSelect(path);
                            setActiveMobileTab("editor");
                          }}
                          onGenerateCount={(path) => {
                            tabMgr.handleGenerateCount(path);
                            setActiveMobileTab("editor");
                          }}
                          statementsRefused={statementsRefused}
                          onCreateTableClick={() => openCreateTable([])}
                          isAdmin={isAdmin}
                          onOpenMaintenance={openMaintenance}
                          databaseType={conn.activeConnection?.type}
                          metadata={metadata}
                          onProfileTable={(path) => setProfilerOpenedOn({ path, connectionId: openConnectionId })}
                          onGenerateCode={(path) => setCodeGenOpenedOn({ path, connectionId: openConnectionId })}
                          onGenerateTestData={(path) => setTestDataOpenedOn({ path, connectionId: openConnectionId })}
                        />
                      </React.Suspense>
                    </ChunkBoundary>
                  ) : (
                    <div className="flex flex-col items-center justify-center h-full text-fg-muted">
                      <Database strokeWidth={1.5} className="w-12 h-12 mb-4 opacity-30" />
                      <p className="text-xs">Select a connection first</p>
                    </div>
                  )}
                </div>
              )}

              {/* Desktop & Mobile Editor Tab */}
              <div className={cn("h-full", activeMobileTab !== "editor" && "hidden md:block")}>
                <div className="h-full">
                  <ResizablePanelGroup id="studio-editor" orientation="vertical">
                    <ResizablePanel id="studio-editor-top" defaultSize="40" minSize="20">
                      <div className="h-full flex flex-col">
                        {/*
                          One branch around the toolbar AND the editor together, so a Source
                          tab shows no Run button rather than a disabled one: there is nothing
                          on a definition to run, and a control that is present and refuses is
                          a worse answer than a control that is not there (#789 Phase 2).

                          THE CONNECTION IS NO LONGER PART OF THIS BRANCH, and that conjunct
                          was the third door onto the same hazard (#789 fix round 1). It read
                          `|| conn.activeConnection === null` on a docblock arguing the state
                          was admitted by the type and not reached by the product. It is
                          reached: a Source tab outlives the connection that opened it, so a
                          person who deletes the active connection with one open got a tab
                          labelled `Source: <name>` over an EMPTY, EDITABLE buffer with a live
                          Run button, which is the composition this whole surface exists to
                          prevent. The viewer takes a nullable connection and refuses in its
                          own grammar, so the pane stays a pane and asks the route nothing.
                        */}
                        {sourceTab === undefined ? (
                          <>
                            <QueryToolbar
                              activeConnection={conn.activeConnection}
                              metadata={metadata}
                              isExecuting={tabMgr.currentTab.isExecuting}
                              playgroundMode={txn.playgroundMode}
                              transactionActive={txn.transactionActive}
                              editingEnabled={editingEnabled}
                              onSaveQuery={openSaveQuery}
                              onExecuteQuery={runEditorQuery}
                              onCancelQuery={cancelEditorQuery}
                              {...transactionHandlers}
                              onToggleEditing={onToggleEditing}
                              onImport={openImport}
                            />

                            <div className="flex-1 relative min-h-0">
                              <QueryEditor
                                ref={queryEditorRef}
                                value={tabMgr.currentTab.query}
                                documentId={tabMgr.currentTab.id}
                                onContentChange={(val) => tabMgr.updateTabById(tabMgr.currentTab.id, { query: val })}
                                onExecute={queryExec.runEditorStatement}
                                onAskAgent={agentEntries.askAboutEditor}
                                onSelectionChange={agentDesk.changed}
                                onExplain={
                                  metadata?.capabilities.supportsExplain
                                    ? () => queryExec.executeQuery(undefined, undefined, true)
                                    : undefined
                                }
                                language={editorLanguageOfTabType(engineCatalog, tabMgr.currentTab.type)}
                                databaseType={conn.activeConnection?.type}
                                schemaContext={conn.schemaContext}
                                defaultContainer={conn.defaultContainer}
                                capabilities={metadata?.capabilities}
                                labels={metadata?.labels}
                              />
                              <DryRunBadge estimate={dryRun} />
                            </div>
                          </>
                        ) : (
                          <div className="flex-1 relative min-h-0">
                            <ObjectSourceView
                              connection={conn.activeConnection}
                              readHeld={billedComputeHold}
                              onUse={conn.markActiveUsed}
                              onDownload={
                                metadata !== null && kindHasContent(metadata.capabilities, sourceTab.kind)
                                  ? () =>
                                      onDownloadObject({
                                        path: sourceTab.path,
                                        kind: sourceTab.kind,
                                        name: objectPathLabel(sourceTab.path),
                                      })
                                  : undefined
                              }
                              onReplace={
                                metadata !== null && kindTakesUpload(metadata.capabilities, sourceTab.kind)
                                  ? () =>
                                      onUploadObject({
                                        kind: sourceTab.kind,
                                        target: { path: sourceTab.path },
                                        // As `handleApplied` clears it: the tab that asked, whichever is active by then.
                                        onWritten: () =>
                                          onSourceChange({
                                            document: undefined,
                                            failure: undefined,
                                            readAtToken: undefined,
                                            readAt: undefined,
                                          }),
                                      })
                                  : undefined
                              }
                              path={sourceTab.path}
                              kind={sourceTab.kind}
                              /*
                                The kind's own word from the DECLARATION, falling back to the
                                id: the viewer never derives a label from an id, and this shell
                                is where the declaration is held.

                                Both arms of the fallback are reachable and each has its own
                                test. `metadata` is null until the provider answers, and a
                                restored Source tab mounts this pane before then; and a
                                declaration that does not carry the tab's kind, which a
                                workspace restored against an edited connection produces,
                                makes `findKind` answer undefined. A blank caption over a
                                definition is the one thing this line refuses to draw. The
                                dead `metadata === undefined` half that stood here in round 1
                                is gone: `useProviderMetadata` answers `ProviderMetadata |
                                null`, so that arm narrowed nothing (#789 round 1 finding 4).
                              */
                              kindLabel={
                                (metadata === null
                                  ? undefined
                                  : findKind(metadata.capabilities, sourceTab.kind)?.label) ?? sourceTab.kind
                              }
                              displayName={objectPathLabel(sourceTab.path)}
                              document={sourceTab.document}
                              failure={sourceTab.failure}
                              activePartId={sourceTab.activePartId}
                              refreshToken={objectRefreshToken}
                              readAtToken={sourceTab.readAtToken}
                              readAt={sourceTab.readAt}
                              readFor={sourceTab.readFor}
                              editingPartId={sourceTab.editingPartId}
                              dirty={sourceTab.dirty}
                              /*
                                WHO performs the apply, passed EXPLICITLY rather than defaulted
                                inside the pane (#789 Phase 3). That is the difference that lets
                                the embedded shell withhold it, and withholding it is what keeps
                                an existing adopter unchanged: with no `onApply` the pane is
                                exactly Phase 2, no bar and no sentence.

                                NOTHING HERE CONSULTS `metadata.capabilities` for the edit gate,
                                and that is D57 closed by construction. The kind lookup above
                                resolves a LABEL and nothing else. MEASURED end to end on a live
                                wire-compatible server: `provider-meta` answered the six kinds
                                of the engine it is compatible with, for a server whose
                                connected provider serves `package` in full, so this
                                shell's copy of a declaration is a statement about some server
                                and not necessarily the connected one. The affordance travels
                                with the read instead, on the part, from the provider that
                                answered it.
                              */
                              onApply={httpSourceApplier}
                              onApplied={handleApplied}
                              onApplyInFlightChange={onApplyInFlightChange}
                              onChange={onSourceChange}
                            />
                          </div>
                        )}
                      </div>
                    </ResizablePanel>
                    <ResizableHandle className="h-1 bg-fill hover:bg-brand-tint/20" />
                    <ResizablePanel id="studio-editor-bottom" defaultSize="60" minSize="20">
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
                        activeCatalog={conn.activeCatalog}
                        metadata={metadata}
                        offersAiDescribe
                        historyKey={queryExec.historyKey}
                        savedKey={savedKey}
                        maskingEnabled={effectiveMasking}
                        onToggleMasking={toggleMasking}
                        userRole={user?.role}
                        maskingConfig={maskingConfig}
                        editingEnabled={editingEnabled}
                        rowsEditRefusal={editing.rowsEditRefusal}
                        pendingChanges={editing.pendingChanges}
                        onCellChange={editing.handleCellChange}
                        onApplyChanges={editing.handleApplyChanges}
                        onDiscardChanges={editing.handleDiscardChanges}
                        onLoadQuery={handleLoadQuery}
                        onLoadMore={
                          tabMgr.currentTab.result?.pagination?.hasMore ? queryExec.handleLoadMore : undefined
                        }
                        isLoadingMore={tabMgr.currentTab.isLoadingMore}
                        onExportResults={exportResults}
                        onCopyResults={copyResults}
                        agentArtifact={agentArtifact.artifact}
                        onDismissAgentArtifact={agentArtifact.dismiss}
                        onOpenMigrationInEditor={openInNewTab}
                        onFixWithAgent={agentEntries.fixError}
                        onMakeFaster={agentEntries.makeFaster}
                        onAskAboutResult={agentEntries.askAboutResult}
                        migration={migration}
                      />
                    </ResizablePanel>
                  </ResizablePanelGroup>
                </div>
              </div>
            </main>
          </div>
        </ResizablePanel>

        {/* The agent, absent and not only hidden while this server has none to show. No request but the discovery is
            made then. */}
        {showsAgent && !isMobile && <AgentColumn side={agent.side}>{agentPanel}</AgentColumn>}
      </ResizablePanelGroup>

      {/* Under the breakpoint the panel is a sheet that `MobileNav` opens. */}
      {showsAgent && isMobile && agentPanel}

      {/* The modal surface both shells draw, in `StudioModals`. */}
      <StudioModals
        activeConnection={conn.activeConnection}
        schema={conn.schema}
        schemaContext={conn.schemaContext}
        schemaError={conn.schemaError}
        capabilities={metadata?.capabilities}
        databaseType={conn.activeConnection?.type}
        connectionName={conn.activeConnection?.name}
        showSaveQuery
        saveQueryModalOpen={isSaveQueryModalOpen}
        onCloseSaveQuery={closeSaveQuery}
        onSaveQuery={handleSaveQuery}
        defaultQuery={tabMgr.currentTab.query}
        showImport
        importModalOpen={importOpenedOn !== null}
        onCloseImport={closeImport}
        onImport={runImport}
        safetyCheckQuery={queryExec.safetyCheckQuery}
        safetyCheckTypedConfirmation={queryExec.safetyCheckTypedConfirmation}
        onCloseSafety={closeSafety}
        onProceedSafety={proceedSafety}
        profiler={{ path: profilerOpenedOn?.path ?? null, onClose: closeProfiler, masking: profilerMasking }}
        showCodeGenerator
        codeGenPath={codeGenOpenedOn?.path ?? null}
        onCloseCodeGen={closeCodeGen}
        showTestDataGenerator
        testDataPath={testDataOpenedOn?.path ?? null}
        onCloseTestData={closeTestData}
        onExecuteTestData={runTestData}
        writeTestDataRequest={writeTestDataRequest}
      />

      {/* The standalone-only overlays, in `StudioOverlays`, imported by this shell alone. */}
      <StudioOverlays
        connections={conn.connections}
        activeConnection={conn.activeConnection}
        schema={conn.schema}
        capabilities={metadata?.capabilities}
        labels={metadata?.labels}
        connectionModalOpen={isConnectionModalOpen}
        editingConnection={editingConnection}
        onCloseConnectionModal={closeConnectionModal}
        isAdmin={isAdmin}
        connectionSearch={connectionSearch}
        onConnectConnection={handleConnect}
        ownConnections={conn.ownConnections}
        readMasking={readMasking}
        createTableModalOpen={createTableOpenedOn !== null}
        createTableContainer={createTableOpenedOn?.container}
        onCloseCreateTable={closeCreateTable}
        onTableCreated={runCreateTable}
        pendingDeleteConnectionId={pendingDeleteConnectionId}
        onDeleteDialogOpenChange={(open) => {
          if (!open) setPendingDeleteConnectionId(null);
        }}
        deleteReturnFocus={deleteConnectionReturnFocus}
        onConfirmDelete={confirmDeleteConnection}
        onSelectConnection={pickConnection}
        onTableClick={onTableClick}
        onAddConnection={addConnectionAction}
        onExecuteQuery={handleMobileExecuteQuery}
        onLoadSavedQuery={handleLoadSavedQuery}
        onLoadHistoryQuery={handleLoadHistoryQuery}
        onNavigateMonitoring={handleNavigateMonitoring}
        onShowDiagram={handleShowDiagram}
        onFormatQuery={handleFormatQuery}
        onOpenSaveQuery={openSaveQuery}
        onAskAgent={agentEntries.ask}
        onShowShortcuts={handleShowShortcuts}
        onLogout={handleLogout}
        shortcutsDialogRef={shortcutsDialogRef}
        activeMobileTab={activeMobileTab}
        onMobileTabChange={changeMobileTab}
        hasResult={!!tabMgr.currentTab.result}
        onOpenAgent={showsAgent ? agent.show : undefined}
        uploadRequest={uploadRequest}
        onCloseObjectUpload={() => setUploadRequest(null)}
      />
    </div>
  );
}
