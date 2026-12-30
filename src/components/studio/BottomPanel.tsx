"use client";

import type { CsvDelimiter } from "@/lib/export/csv";

import React, { useMemo } from "react";
import type { DatabaseConnection, QueryResult } from "@/lib/types";
import type { ProviderCapabilities } from "@/lib/db/types";
import type { DetailedObject } from "@/lib/db/detailed-object";
import type { ProviderMetadata } from "@/hooks/use-provider-metadata";
import type { MigrationControl } from "@/lib/schema-diff/apply-migration";
import type { MaskingConfig } from "@/lib/data-masking";
import { splitMaskedColumns } from "@/lib/db/masking-exemption";
import type { AgentArtifactHydration } from "@/components/agent/hydration";
import { AskAgentButton } from "@/components/ask-agent-button";
import type { SchemaDiffSource } from "@/components/SchemaDiff";
import { type CellChange, ResultsGridView } from "@/components/results-grid/ResultsGridView";
import { QueryHistory } from "@/components/QueryHistory";
import { SavedQueries, type SavedQueriesSource } from "@/components/SavedQueries";
import { ChunkBoundary, ViewLoading } from "@/components/LazyView";
import { lazyRetry } from "@/lib/lazy";
import { describeExportScope } from "@/lib/export/scope";
import { pageOfferFor } from "@/components/results-grid/page-offer";
import type { ResultExportFormat } from "@/lib/export/result-export";

import { readPlan } from "@/lib/plan/read-plan";
import { hasGraphValues } from "@/lib/db/graph/result-graph";
import { cn } from "@/lib/utils";
import {
  ChartColumn,
  Bookmark,
  Clock,
  Columns3,
  Download,
  FileText,
  GitCompare,
  LayoutDashboard,
  LayoutGrid,
  Network,
  Terminal,
  TriangleAlert,
  X,
  Zap,
} from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Button } from "@/components/ui/button";
import { useSavedCharts } from "@/hooks/use-saved-charts";
import { offersSqlExport } from "@/lib/db/types";
import { type ClientCatalog, servedEngine } from "@/lib/catalog/client-catalog";
import { useEngineCatalog } from "@/hooks/use-client-catalog";
import { NO_CONNECTION_SQL_GRAMMAR } from "@/lib/db/sql-grammar/no-connection";
import { sqlTextOf } from "@/lib/db/sql-grammar";
import { pivotSourceStatement } from "@/lib/sql/pivot-source";
import type { SqlGrammar } from "@libredb/provider-sdk/sql";
import { sqlWritingOf } from "@/lib/db/sql-writing";

/**
 * Every form a result can leave this panel in, in the order the menu offers them.
 *
 * ONE list, read by both destinations (#701). The file items and the clipboard items
 * are the same formats by construction rather than by two lists that agree today: the
 * drift between two spellings of one list is what put the delimiter options out of
 * step with the writers before.
 */
export type ResultFormatEntry = {
  readonly format: ResultExportFormat;
  readonly label: string;
  readonly csvDelimiter?: CsvDelimiter;
};

export const RESULT_FORMATS: readonly ResultFormatEntry[] = [
  { format: "csv", label: "CSV" },
  { format: "csv", label: "CSV (semicolon)", csvDelimiter: ";" },
  { format: "csv", label: "CSV (tab)", csvDelimiter: "\t" },
  { format: "json", label: "JSON" },
  { format: "markdown", label: "Markdown" },
  { format: "html", label: "HTML" },
  { format: "sql-insert", label: "SQL INSERT" },
  { format: "sql-ddl", label: "DDL (CREATE TABLE)" },
];

/** On a failed query and on a script that stopped (#3892). */
const FIX_WITH_AGENT = "Fix with agent";

/**
 * The two formats that write a SQL table, offered only where the active engine's dialect row, as its catalog entry
 * states it, says they apply (`offersSqlExport`, backlog U69).
 */
const SQL_TABLE_FORMATS: ReadonlySet<ResultExportFormat> = new Set<ResultExportFormat>(["sql-insert", "sql-ddl"]);

export type BottomPanelMode =
  "results" | "graph" | "explain" | "history" | "saved" | "charts" | "pivot" | "docs" | "schemadiff" | "dashboard";

/*
  The panel's heavy views, split out of the first load.

  Each one is already gated on `mode`, so only one of them can be on screen and most
  sessions never open the others — but a static import puts every one of them, and the
  libraries they pull in, into the bundle that has to arrive before the editor can be
  typed in. `DataCharts` alone brings recharts; `VisualExplainView` and `SchemaDiff` bring
  their own trees.

  `React.lazy` rather than `next/dynamic`: this file is reached from BOTH shells, and
  the embeddable one (`src/workspace/StudioWorkspace.tsx`) deliberately imports nothing
  from `next` — a `next/dynamic` here would put the framework into the published
  package's module graph. Next's bundler splits on the dynamic `import()` either way.

  Not split: `ResultsGrid` is the default view and would only trade a chunk for a
  flash, and `QueryHistory`/`SavedQueries` are small and pull in nothing heavy.

  Each loader is wrapped in `lazyRetry`, and the whole switch sits in a
  `ChunkBoundary`: a view that is no longer in the first load is a request that can
  fail, and this product runs where those fail — behind proxies, air-gapped, and
  across an upgrade that renames every chunk under an open tab.
*/
const PivotTable = React.lazy(
  lazyRetry(() => import("@/components/PivotTable").then((m) => ({ default: m.PivotTable }))),
);
const DatabaseDocs = React.lazy(
  lazyRetry(() => import("@/components/DatabaseDocs").then((m) => ({ default: m.DatabaseDocs }))),
);
const VisualExplainView = React.lazy(
  lazyRetry(() => import("@/components/VisualExplain").then((m) => ({ default: m.VisualExplainView }))),
);
const DataCharts = React.lazy(
  lazyRetry(() => import("@/components/DataCharts").then((m) => ({ default: m.DataCharts }))),
);
const SchemaDiff = React.lazy(
  lazyRetry(() => import("@/components/SchemaDiff").then((m) => ({ default: m.SchemaDiff }))),
);
const SchemaDiffPanel = React.lazy(
  lazyRetry(() => import("@/components/SchemaDiff").then((m) => ({ default: m.SchemaDiffPanel }))),
);
// The canvas library itself is a further dynamic import inside the view, so this
// chunk is the view's own code and the library arrives only once the tab is opened.
const GraphView = React.lazy(
  lazyRetry(() => import("@/components/results-graph/GraphView").then((m) => ({ default: m.GraphView }))),
);

/**
 * The grammar the grid reads its result's statement under: the no-connection grammar with no connection open, and
 * otherwise the grammar of the row the connection's served engine's catalog entry composes (`sqlTextOf`), none where
 * the entry serves no SQL text, whose grid then claims no row order (`ResultsGridView`).
 *
 * @throws `servedEngine`'s refusal, for a connection whose type the catalog does not serve.
 */
function resultGrammarOf(catalog: ClientCatalog, connection: DatabaseConnection | null): SqlGrammar | null {
  if (connection === null) return NO_CONNECTION_SQL_GRAMMAR.grammar;
  return sqlTextOf(servedEngine(catalog, connection.type))?.grammar ?? null;
}

/**
 * The statement the pivot's Generate SQL reads FROM as a derived table (#3748): the tab's `resultQuery`, read under the
 * grammar the grid reads it under, where it is one SELECT or WITH statement (`pivotSourceStatement`); none where the
 * statement is not known or the engine serves no SQL text, and the pivot then offers no Generate SQL.
 *
 * @throws `servedEngine`'s refusal, for a connection whose type the catalog does not serve.
 */
function pivotSourceOf(
  catalog: ClientCatalog,
  connection: DatabaseConnection | null,
  resultQuery: string | undefined,
): string | undefined {
  const grammar = resultGrammarOf(catalog, connection);
  if (resultQuery === undefined || grammar === null) return undefined;
  return pivotSourceStatement(resultQuery, grammar) ?? undefined;
}

// The saved-chart dashboard. Its module is split at the import above, along with the
// `DataCharts` this renders; its data is read when it renders and kept current after.
function ChartDashboard({
  result,
  maskingEnabled,
  userRole,
  maskingConfig,
  maskingExemptColumns,
}: {
  result: QueryResult | null;
  maskingEnabled: boolean;
  userRole: string | undefined;
  maskingConfig: MaskingConfig;
  maskingExemptColumns: ProviderCapabilities["maskingExemptColumns"];
}) {
  // The saved-chart list, kept current: a chart saved or deleted while the dashboard is
  // open shows up without reopening it (#2281). Nothing here writes it back.
  const savedCharts = useSavedCharts();

  if (savedCharts.length === 0) {
    return (
      <div className="h-full flex flex-col items-center justify-center bg-sunken text-fg-muted gap-2">
        <LayoutDashboard strokeWidth={1.5} className="w-10 h-10 opacity-30" />
        <p className="text-xs">No saved charts yet</p>
        <p className="text-xs text-fg-subtle">Save charts from the Charts tab to display them here</p>
      </div>
    );
  }

  return (
    <div className="h-full overflow-auto bg-sunken p-4">
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {savedCharts.map((chart) => (
          <div key={chart.id} className="bg-raised border border-hairline-strong rounded-lg p-3">
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-medium text-fg-secondary">{chart.name}</span>
              <span className="text-xs text-fg-subtle">{chart.chartType}</span>
            </div>
            <div className="text-xs text-fg-muted">
              {chart.xAxis && <span>X: {chart.xAxis}</span>}
              {chart.yAxis?.length > 0 && <span className="ml-2">Y: {chart.yAxis.join(", ")}</span>}
            </div>
            {result ? (
              // Each card draws its own saved chart and nothing else: no toolbar to fill
              // the card, and no guess from the data in place of what was saved (#2281).
              <div className="mt-2 h-[240px]">
                <DataCharts
                  result={result}
                  saved={chart}
                  chartOnly
                  maskingEnabled={maskingEnabled}
                  userRole={userRole}
                  maskingConfig={maskingConfig}
                  maskingExemptColumns={maskingExemptColumns}
                />
              </div>
            ) : (
              <div className="mt-2 h-[100px] flex items-center justify-center text-fg-subtle text-xs">
                Execute a query to see chart
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

interface BottomPanelProps {
  mode: BottomPanelMode;
  onSetMode: (mode: BottomPanelMode) => void;
  // What the panel draws of the tab, and nothing else (X5). The panel used to be handed
  // the whole `QueryTab`, whose identity changes on every keystroke because
  // `onContentChange` rewrites the query into the tab; these are the fields it reads.
  result: QueryResult | null;
  explainPlan: unknown;
  // The statement the explain view pairs with its plan. The shells hand it only while that
  // view is open: anywhere else it would be a prop that changes on every keystroke and
  // re-renders this memoized panel for a view that is not on screen (X5).
  explainQuery?: string;
  resultQuery: string | undefined;
  runError: string | undefined;
  schema: readonly DetailedObject[];
  schemaContext: string;
  /** Why the read behind `schema` failed, or null: the Docs tab says so in place of an empty reference. */
  schemaError?: string | null;
  activeConnection: DatabaseConnection | null;
  /** The active database of a server-level connection (#1530), which the standalone schema diff reads. */
  activeCatalog?: string;
  metadata: ProviderMetadata | null;
  /**
   * True for a shell that has no way to ask a plan, so the Explain tab is not drawn whatever the connection answers:
   * the embedded workspace, whose host's `onQueryExecute` carries no plan request. Absent in the standalone shell.
   */
  withholdsExplain?: boolean;
  /**
   * True for a shell whose host turned charts off, so neither the Charts tab nor the Dashboard tab, which draws only the
   * charts saved from it, is drawn: the embedded workspace under `features.charts: false`. Absent in the standalone shell.
   */
  withholdsCharts?: boolean;
  /**
   * Whether the Docs tab offers AI Describe: true in the standalone shell, whose server serves
   * `/api/ai/describe-schema`, and in the embedded one only where its host gave a description to ask for through
   * `onDescribeSchema` (#3739, #3750). Required, so each shell decides it.
   */
  offersAiDescribe: boolean;
  /** Who AI Describe asks in place of Studio's own route: the embedded shell's host. Absent in the standalone shell. */
  onDescribeSchema?: React.ComponentProps<typeof DatabaseDocs>["onDescribeSchema"];
  historyKey: number;
  savedKey: number;
  // Masking
  maskingEnabled: boolean;
  onToggleMasking: (() => void) | undefined;
  userRole: string | undefined;
  maskingConfig: MaskingConfig;
  // Editing
  editingEnabled: boolean;
  /** Why none of the tab's rows can be edited (`useInlineEditing`); absent in the embedded shell, which edits none. */
  rowsEditRefusal?: string;
  pendingChanges: CellChange[];
  onCellChange: (change: CellChange) => void;
  onApplyChanges: () => void;
  onDiscardChanges: () => void;
  // Actions
  onLoadQuery: (query: string) => void;
  onLoadMore: (() => void) | undefined;
  isLoadingMore: boolean | undefined;
  // The writer's own type, so a format added there cannot silently fail to reach this
  // menu — the drift between two spellings of one list is what this PR is about.
  //
  // The second argument is the artifact the rows on screen came from, or null when
  // they are the tab's own: the export writes what it is GIVEN rather than reading the
  // tab back, which is what lets the menu stay open over a hydrated result (B34).
  onExportResults: (
    format: ResultExportFormat,
    hydrated: AgentArtifactHydration | null,
    csvDelimiter?: CsvDelimiter,
  ) => void;
  /**
   * The same rows, in the same formats, onto the clipboard instead of into a file
   * (#701).
   *
   * Its own prop rather than a destination argument on the one above, because the two
   * do not end the same way: a download either starts or the browser says so, while a
   * clipboard write can be refused — no secure context, no permission, an unfocused
   * document — and the shell has to report that outcome once it has one.
   */
  onCopyResults: (
    format: ResultExportFormat,
    hydrated: AgentArtifactHydration | null,
    csvDelimiter?: CsvDelimiter,
  ) => void;
  /**
   * A result an agent run stored, shown in the surface that already renders that
   * kind of result (#329 T11). Optional so every other caller — the embedded shell
   * included — is unchanged, and null whenever nothing is hydrated.
   */
  agentArtifact?: AgentArtifactHydration | null;
  /**
   * The ways from here to the agent (#3892): the query that failed, the plan on screen and the rows on screen. Each entry
   * is drawn only where its handler is handed, and never over rows or a plan that the agent itself read.
   */
  onFixWithAgent?: () => void;
  onMakeFaster?: () => void;
  onAskAboutResult?: () => void;
  onDismissAgentArtifact?: () => void;
  onOpenMigrationInEditor?: (sql: string) => void;
  /**
   * Where the schema diff reads objects, finds connections to compare and has a migration written. Absent, it goes
   * through Studio's own routes, which only standalone Studio serves; the embedded workspace passes its host's.
   */
  schemaDiffSource?: SchemaDiffSource;
  /**
   * Where the Saved tab lists saved queries. Absent, the browser's store, which standalone Studio saves to; the embedded
   * workspace passes its host's where the host passes a save prop. A change of its kind (none, saves only, lists) while
   * the tab is open mounts the tab afresh, so it never keeps the earlier kind's list or read state.
   */
  savedQueriesSource?: SavedQueriesSource;
  /** What the Diff tab applies a migration through, in standalone Studio alone. */
  migration?: MigrationControl;
}

export const BottomPanel = React.memo(function BottomPanel({
  mode: requestedMode,
  onSetMode,
  result,
  explainPlan,
  explainQuery,
  resultQuery,
  runError,
  schema,
  schemaContext,
  schemaError,
  activeConnection,
  activeCatalog,
  metadata,
  withholdsExplain = false,
  withholdsCharts = false,
  offersAiDescribe,
  onDescribeSchema,
  historyKey,
  savedKey,
  maskingEnabled,
  onToggleMasking,
  userRole,
  maskingConfig,
  editingEnabled,
  rowsEditRefusal,
  pendingChanges,
  onCellChange,
  onApplyChanges,
  onDiscardChanges,
  onLoadQuery,
  onLoadMore,
  isLoadingMore,
  onExportResults,
  onCopyResults,
  agentArtifact = null,
  onFixWithAgent,
  onMakeFaster,
  onAskAboutResult,
  onDismissAgentArtifact,
  onOpenMigrationInEditor,
  schemaDiffSource,
  savedQueriesSource,
  migration,
}: BottomPanelProps) {
  const engineCatalog = useEngineCatalog();
  // The active engine's dialect row, as its catalog entry states it: whether the export menus offer the SQL formats.
  // Every connection a shell makes active is one its catalog serves.
  const dialect =
    activeConnection === null ? null : servedEngine(engineCatalog, activeConnection.type).client.editor.dialect;
  // The tab stores the plan the query route drew as it arrived; a value that is no plan is drawn as none.
  const explainInput = useMemo(() => readPlan(explainPlan), [explainPlan]);
  /*
    The Graph tab is offered by the result's shape, not by the engine: only a result
    that holds a node, a relationship or a path at any depth has anything to draw.
    The mode is shell state and outlives the result it was chosen for (switching to a
    tab whose result has none keeps it), so it is read as Results until a graph is
    back, rather than leaving the panel on a tab the strip no longer shows.
  */
  const offersGraph = useMemo(() => hasGraphValues(result?.rows ?? [], result?.fields ?? []), [result]);
  // A shell can withhold the two chart tabs while one of them is the open mode; it is read as Results then, too.
  const chartModeWithheld = withholdsCharts && (requestedMode === "charts" || requestedMode === "dashboard");
  const mode = (requestedMode === "graph" && !offersGraph) || chartModeWithheld ? "results" : requestedMode;

  /*
    An agent artifact is shown in ONE surface — the one the RUN's own record names,
    which is its operation for a read or a plan and its composed answer for a chart —
    and the tab's own state is never overwritten to do it. So the grid, the explain
    view and the charts view each ask whether this artifact is theirs, every other
    view keeps showing the tab's own result, and dismissing the artifact restores the
    tab with nothing to undo.

    While one is shown the view is read-only: inline editing writes rows back through
    the tab's connection and pagination continues the tab's own query, so neither
    means anything for a stored result. Export is the exception, and used to be hidden
    with them: it is retargeted instead (B34), handed the artifact so it writes the
    rows on screen into a file named after the run.
  */
  const hydratedResult = agentArtifact?.surface === "results" ? agentArtifact.result : null;
  const hydratedPlan = agentArtifact?.surface === "explain" ? agentArtifact.explainPlan : null;
  /*
    The run's own rows, drawn as the run said to draw them. `DataCharts` validates the
    specification against the result it was actually given and falls back to its own
    inference if it cannot be drawn, so a chart here is never a confident picture of
    columns these rows do not have.
  */
  const hydratedChart = agentArtifact?.surface === "charts" ? agentArtifact.result : null;
  /** Null unless the run's own rows are what the charts view is showing. */
  const hydratedChartSpec = hydratedChart === null ? null : (agentArtifact?.chartSpec ?? null);
  const hydratedHere =
    agentArtifact !== null &&
    ((mode === "results" && hydratedResult !== null) ||
      (mode === "explain" && hydratedPlan !== null) ||
      (mode === "charts" && hydratedChart !== null));
  const displayedResult = hydratedResult ?? result;
  /**
   * The columns the masking rules leave alone, per surface: a run's rows by the grant of the engine the run read, the
   * tab's own by the open connection's.
   */
  const tabExemption = metadata?.capabilities.maskingExemptColumns;
  const gridExemption = hydratedResult === null ? tabExemption : agentArtifact?.maskingExemptColumns;
  const chartExemption = hydratedChart === null ? tabExemption : agentArtifact?.maskingExemptColumns;
  /**
   * What an export must be attributed to: the artifact when the run's rows are the
   * ones on screen, null when they are the tab's own. Only the results surface has an
   * export, so this is the grid's artifact and no other's.
   */
  const exportArtifact = mode === "results" && hydratedResult !== null ? agentArtifact : null;
  /**
   * The next-page offer these rows carry, which is what the grid gates its control on.
   *
   * Computed here as well as in `ResultsGridView` because two surfaces speak about the same
   * offer and must not disagree: the export dialog's "load them first" names an action
   * only this offer makes available. Both call `pageOfferFor`, so there is one definition
   * of the condition and not two (#816).
   */
  const gridPageOffer = pageOfferFor(
    displayedResult?.pagination,
    metadata?.capabilities.supportsResultPagination,
    hydratedHere ? undefined : onLoadMore,
  );
  // How much of the result an export would write — the count the button carries and
  // the shortfall the menu states. Derived here so both read the same numbers.
  const exportScope = describeExportScope(displayedResult ?? { rows: [] }, gridPageOffer !== undefined);
  /**
   * The columns an export writes masked: the same split the file builder applies, exemption included, so the
   * menu says exactly what the file will hold (#1433). Empty when masking is off or no column
   * of this result matches a pattern, and then nothing is claimed.
   */
  const maskedColumns =
    maskingEnabled && displayedResult
      ? [...splitMaskedColumns(displayedResult.fields, maskingConfig, gridExemption).masked.keys()]
      : [];
  // One list for both menus, filtered once, so the file items and the clipboard items cannot disagree (#701).
  // SQL INSERT is withheld while a column is masked: its mask text would be written as the
  // column's VALUE, and replaying the file would store it or be refused by a typed column (#1433).
  const resultFormats = (
    offersSqlExport(dialect) ? RESULT_FORMATS : RESULT_FORMATS.filter((entry) => !SQL_TABLE_FORMATS.has(entry.format))
  ).filter((entry) => !(maskedColumns.length > 0 && entry.format === "sql-insert"));

  /**
   * Hands one format entry to whichever destination the user chose.
   *
   * The delimiter is passed only where the entry carries one, rather than as an
   * explicit `undefined`: "CSV" means the writer's own default, and a call that spells
   * the absence out is a different call for the same choice.
   */
  const runResultFormat = (
    run: (format: ResultExportFormat, hydrated: AgentArtifactHydration | null, csvDelimiter?: CsvDelimiter) => void,
    entry: (typeof RESULT_FORMATS)[number],
  ) => {
    if (entry.csvDelimiter === undefined) run(entry.format, exportArtifact);
    else run(entry.format, exportArtifact, entry.csvDelimiter);
  };

  const tabs: { key: BottomPanelMode; label: string; icon: React.ReactNode; activeClass: string }[] = [
    {
      key: "results",
      label: "Results",
      icon: <LayoutGrid strokeWidth={1.5} className="w-3 h-3" />,
      activeClass: "text-hue-blue border-hue-blue-tint bg-fill",
    },
    {
      key: "graph",
      label: "Graph",
      icon: <Network strokeWidth={1.5} className="w-3 h-3" />,
      activeClass: "text-hue-green border-hue-green-tint bg-fill",
    },
    {
      key: "explain",
      label: "Explain",
      icon: <Zap strokeWidth={1.5} className="w-3 h-3" />,
      activeClass: "text-hue-amber border-hue-amber-tint bg-fill",
    },
    {
      key: "history",
      label: "History",
      icon: <Clock strokeWidth={1.5} className="w-3 h-3" />,
      activeClass: "text-hue-emerald border-hue-emerald-tint bg-fill",
    },
    {
      key: "saved",
      label: "Saved",
      icon: <Bookmark strokeWidth={1.5} className="w-3 h-3" />,
      activeClass: "text-hue-purple border-hue-purple-tint bg-fill",
    },
    {
      key: "charts",
      label: "Charts",
      icon: <ChartColumn strokeWidth={1.5} className="w-3 h-3" />,
      activeClass: "text-hue-cyan border-hue-cyan-tint bg-fill",
    },
    {
      key: "pivot",
      label: "Pivot",
      icon: <Columns3 strokeWidth={1.5} className="w-3 h-3" />,
      activeClass: "text-hue-orange border-hue-orange-tint bg-fill",
    },
    {
      key: "docs",
      label: "Docs",
      icon: <FileText strokeWidth={1.5} className="w-3 h-3" />,
      activeClass: "text-hue-teal border-hue-teal-tint bg-fill",
    },
    {
      key: "schemadiff",
      label: "Diff",
      icon: <GitCompare strokeWidth={1.5} className="w-3 h-3" />,
      activeClass: "text-hue-rose border-hue-rose-tint bg-fill",
    },
    {
      key: "dashboard",
      label: "Dashboard",
      icon: <LayoutDashboard strokeWidth={1.5} className="w-3 h-3" />,
      activeClass: "text-hue-indigo border-hue-indigo-tint bg-fill",
    },
  ];

  const explainTabs =
    metadata?.capabilities.explainFormat && !withholdsExplain ? tabs : tabs.filter((tab) => tab.key !== "explain");
  // The Graph tab is offered only for a result that holds a graph value (U72); every other tab is unaffected.
  const graphTabs = offersGraph ? explainTabs : explainTabs.filter((tab) => tab.key !== "graph");
  const visibleTabs = withholdsCharts
    ? graphTabs.filter((tab) => tab.key !== "charts" && tab.key !== "dashboard")
    : graphTabs;

  return (
    /*
      A container, not the viewport: everything in this header is sized against the
      PANEL's width, and the panel loses width to things the viewport knows nothing
      about: the agent panel opening, the sidebar staying open, a narrowed window.
    */
    <div className="h-full flex flex-col bg-sunken @container/panel">
      <div className="h-9 bg-surface border-b border-hairline flex items-center justify-between gap-2 px-2">
        {/*
          The tab strip is the part that yields. It scrolls (without a visible bar in
          a 36px-tall row) rather than pushing the export group out of the header:
          nine mode tabs plus a panel plus a sidebar is enough to clip the right-hand
          side entirely, and what got clipped was the only way to save a result.
        */}
        <div className="flex items-center h-full gap-1 min-w-0 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {visibleTabs.map((tab) => (
            <button
              key={tab.key}
              data-testid={tab.key === "explain" ? "bottom-panel-tab-explain" : undefined}
              onClick={() => onSetMode(tab.key)}
              className={cn(
                "h-full px-3 text-xs font-medium transition-all border-b-2 flex items-center gap-2",
                mode === tab.key ? tab.activeClass : "text-fg-muted border-transparent hover:text-fg-secondary",
              )}
            >
              {tab.icon} {tab.label}
            </button>
          ))}
        </div>

        {displayedResult && mode === "results" && (
          // Never shrinks: Export is the only way a result leaves the product, so it
          // is the last thing that may be given up for width.
          <div className="flex items-center gap-1 shrink-0">
            {/*
              Dropped first when the panel is narrow, because it is the only thing here
              that is said twice — the stats bar directly below carries the row count,
              and EXEC TIME carries the duration.
            */}
            <span className="hidden @4xl/panel:inline text-xs font-mono text-fg-muted mr-2">
              {displayedResult.rowCount} rows • {displayedResult.executionTime}ms
            </span>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 text-xs font-medium text-fg-muted hover:text-fg-bright gap-2"
                >
                  {/*
                    The count belongs ON the button because it is what the button
                    does: an export writes the rows the grid HOLDS, which is one
                    page, and a file of 500 rows off a table of two million looks
                    exactly like a complete answer once it has left the product.
                  */}
                  <Download strokeWidth={1.5} className="w-3 h-3" /> Export
                  <span data-testid="export-row-count" className="font-mono text-fg-subtle">
                    {exportScope.countLabel}
                  </span>
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="bg-raised border-hairline-strong text-fg-secondary">
                <div data-testid="export-scope" className="px-2 py-1.5 text-xs text-fg-muted max-w-[15rem]">
                  {exportScope.summary}
                  {exportScope.shortfall !== null && (
                    <span className="block mt-1 text-warning/80">{exportScope.shortfall}</span>
                  )}
                </div>
                {exportArtifact !== null && (
                  // Stated before the formats, because it changes what the file IS:
                  // these are a run's rows, and the name will say so.
                  <div data-testid="export-provenance" className="px-2 pb-1.5 text-xs text-hue-blue-alt/90">
                    Saved as agent run <span className="font-mono text-[0.625rem]">{exportArtifact.runId}</span>&apos;s
                    own file.
                  </div>
                )}
                {maskedColumns.length > 0 && (
                  // Said once for both destinations: the file and the clipboard write the
                  // same masked text, and nothing in the file itself says so.
                  <div data-testid="export-masked" className="px-2 pb-1.5 text-xs text-warning/80 max-w-[15rem]">
                    Masked columns ({maskedColumns.join(", ")}) are exported and copied masked. SQL INSERT is not
                    offered, as it would store the mask as data.
                  </div>
                )}
                <DropdownMenuSeparator className="bg-hairline" />
                {resultFormats.map((entry) => (
                  <DropdownMenuItem
                    key={`export-${entry.label}`}
                    onClick={() => runResultFormat(onExportResults, entry)}
                    className="text-xs cursor-pointer"
                  >
                    Export as {entry.label}
                  </DropdownMenuItem>
                ))}
                <DropdownMenuSeparator className="bg-hairline" />
                {/*
                  Below the scope line and below the files, because it is the same rows
                  under the same shortfall: a paste reads even more like a complete
                  answer than a file does, having no name to carry a caveat.
                */}
                <DropdownMenuLabel className="text-xs font-normal text-fg-muted">To clipboard</DropdownMenuLabel>
                {resultFormats.map((entry) => (
                  <DropdownMenuItem
                    key={`copy-${entry.label}`}
                    onClick={() => runResultFormat(onCopyResults, entry)}
                    className="text-xs cursor-pointer"
                  >
                    Copy as {entry.label}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        )}
      </div>

      {/*
        Provenance, stated where the rows are read rather than only in the panel: these
        rows were produced by a run, not by the statement in the editor above them.
      */}
      {hydratedHere && agentArtifact !== null && (
        <div
          data-testid="agent-provenance"
          className="flex items-center justify-between gap-2 px-3 py-1 border-b border-hue-blue-tint/20 bg-hue-blue-tint/5"
        >
          {agentArtifact.provenance === undefined ? (
            <span className="text-xs text-hue-blue-alt/90">
              Stored by agent run <span className="font-mono text-[0.625rem]">{agentArtifact.runId}</span> via{" "}
              <span className="font-mono text-[0.625rem]">{agentArtifact.operationId}</span>{" "}
              {/* The audit correlation id: what joins these rows to the audit line for
                  the statement that produced them. */}
              <span className="font-mono text-[0.625rem] text-fg-muted">{agentArtifact.correlationId}</span>, read-only
            </span>
          ) : (
            <span className="min-w-0 truncate text-xs text-hue-blue-alt/90" title={agentArtifact.provenance}>
              {agentArtifact.provenance}
            </span>
          )}
          <button
            type="button"
            data-testid="agent-provenance-dismiss"
            onClick={onDismissAgentArtifact}
            className="p-1 rounded text-fg-tertiary hover:bg-fill hover:text-fg transition-colors"
            aria-label="Dismiss the agent result"
          >
            <X strokeWidth={1.5} className="w-3 h-3" />
          </button>
        </div>
      )}

      <div className="flex-1 overflow-hidden relative">
        {/* One pair of boundaries for the whole switch: only one view is ever mounted,
            so the fallback is what the user sees while a split chunk is in flight and
            the error boundary is what they see when it never arrives or a view throws.
            The boundary outlives every result, mode and tab, so it is reset by what it
            shows: one result a view cannot draw must not fail every later one. The docs
            and diff views draw the schema and the connection, so those reset it too. */}
        <ChunkBoundary
          label="This view"
          resetKeys={[mode, result, agentArtifact, explainPlan, schema, activeConnection]}
        >
          <React.Suspense fallback={<ViewLoading label="Loading the panel" />}>
            {mode === "pivot" ? (
              <PivotTable
                result={result}
                maskingEnabled={maskingEnabled}
                userRole={userRole}
                maskingConfig={maskingConfig}
                maskingExemptColumns={tabExemption}
                onLoadQuery={(q) => {
                  onLoadQuery(q);
                  onSetMode("results");
                }}
                // The active engine's SQL writing from its catalog entry, null where it states none.
                sqlWriting={
                  activeConnection === null
                    ? undefined
                    : sqlWritingOf(servedEngine(engineCatalog, activeConnection.type))
                }
                // The statement the rows came from, which Generate SQL reads FROM (#3748).
                sourceStatement={pivotSourceOf(engineCatalog, activeConnection, resultQuery)}
                // Only where the engine says it reads SQL: on a JSON engine the generated statement
                // replaces the reader's own request with something that cannot run.
                offersGeneratedSql={
                  metadata?.capabilities.queryLanguage === undefined
                    ? undefined
                    : metadata.capabilities.queryLanguage === "sql"
                }
              />
            ) : mode === "docs" ? (
              <DatabaseDocs
                // A description, drawn or still awaited, belongs to the connection it was asked for.
                key={activeConnection?.id}
                schema={schema}
                schemaContext={schemaContext}
                databaseType={activeConnection?.type}
                capabilities={metadata?.capabilities}
                labels={metadata?.labels}
                offersAiDescribe={offersAiDescribe}
                onDescribeSchema={onDescribeSchema}
                schemaError={schemaError}
              />
            ) : mode === "history" ? (
              <QueryHistory
                refreshTrigger={historyKey}
                activeConnectionId={activeConnection?.id}
                onSelectQuery={(q) => {
                  onLoadQuery(q);
                  onSetMode("results");
                }}
              />
            ) : mode === "saved" ? (
              <SavedQueries
                key={
                  savedQueriesSource === undefined ? "store" : savedQueriesSource.load === undefined ? "saves" : "lists"
                }
                refreshTrigger={savedKey}
                source={savedQueriesSource}
                connectionType={activeConnection?.type}
                onSelectQuery={(q) => {
                  onLoadQuery(q);
                  onSetMode("results");
                }}
              />
            ) : mode === "charts" ? (
              <DataCharts
                result={hydratedChart ?? result}
                spec={hydratedChartSpec}
                maskingEnabled={maskingEnabled}
                userRole={userRole}
                maskingConfig={maskingConfig}
                maskingExemptColumns={chartExemption}
              />
            ) : mode === "graph" && result ? (
              <GraphView
                result={result}
                maskingEnabled={maskingEnabled}
                userRole={userRole}
                maskingConfig={maskingConfig}
              />
            ) : mode === "schemadiff" ? (
              schemaDiffSource === undefined ? (
                <SchemaDiff
                  schema={schema}
                  connection={activeConnection}
                  activeCatalog={activeCatalog}
                  onOpenInEditor={onOpenMigrationInEditor}
                  migration={migration}
                />
              ) : (
                <SchemaDiffPanel
                  schema={schema}
                  connection={activeConnection}
                  onOpenInEditor={onOpenMigrationInEditor}
                  source={schemaDiffSource}
                />
              )
            ) : mode === "dashboard" ? (
              <ChartDashboard
                result={result}
                maskingEnabled={maskingEnabled}
                userRole={userRole}
                maskingConfig={maskingConfig}
                maskingExemptColumns={tabExemption}
              />
            ) : mode === "explain" ? (
              <VisualExplainView
                plan={hydratedPlan ?? explainInput}
                /*
              A run's plan travels without the editor's statement. The AI analysis in
              this view posts the query and the plan together, so pairing a hydrated
              plan with whatever happens to be in the editor would ask for an
              explanation of a statement that never produced it; with no query the view
              says so itself instead.
            */
                query={hydratedPlan === null ? explainQuery : undefined}
                schemaContext={schemaContext}
                databaseType={activeConnection?.type}
                onLoadQuery={(q) => {
                  onLoadQuery(q);
                  onSetMode("results");
                }}
                onMakeFaster={hydratedPlan === null ? onMakeFaster : undefined}
              />
            ) : displayedResult ? (
              <div className="h-full flex flex-col">
                {/*
                  A result AND a run error on the same tab is a script that stopped on a failing
                  statement (#1385): the earlier statements' rows stay, the failure stands above
                  them, and a grid with no rows is left out because its "The operation was
                  successful" would contradict the banner. A hydrated result is another run's.
                */}
                {runError !== undefined && !hydratedHere && (
                  <div
                    role="alert"
                    // The same token swap as the failure block below, for the same measurement: the
                    // text is the engine's own sentence and `--destructive` is a surface red.
                    className="shrink-0 px-3 py-2 border-b border-danger/30 bg-danger/10 text-danger"
                    data-testid="script-failure"
                  >
                    <p className="text-xs font-medium">The script stopped at a failing statement.</p>
                    <p
                      className="mt-1 break-words whitespace-pre-wrap font-mono text-xs"
                      data-testid="script-failure-message"
                    >
                      {runError}
                    </p>
                    {onFixWithAgent && (
                      <AskAgentButton label={FIX_WITH_AGENT} onPress={onFixWithAgent} className="mt-1 -ml-3" />
                    )}
                  </div>
                )}
                {(runError === undefined || hydratedHere || displayedResult.rows.length > 0) && (
                  <div className="flex-1 min-h-0">
                    <ResultsGridView
                      result={displayedResult}
                      onLoadMore={hydratedHere ? undefined : onLoadMore}
                      isLoadingMore={isLoadingMore}
                      supportsResultPagination={metadata?.capabilities.supportsResultPagination}
                      // The statement these ROWS came from, for the ordering notice. Withheld
                      // for a hydrated result for the same reason `onLoadMore` is: those rows
                      // are an agent run's, and the tab's own statement did not produce them.
                      resultQuery={hydratedHere ? undefined : resultQuery}
                      // What is attached is the query of these rows, so rows without a known one are not asked about.
                      onAskAgent={hydratedHere || resultQuery === undefined ? undefined : onAskAboutResult}
                      resultGrammar={resultGrammarOf(engineCatalog, activeConnection)}
                      maskingEnabled={maskingEnabled}
                      onToggleMasking={onToggleMasking}
                      userRole={userRole}
                      maskingConfig={maskingConfig}
                      editingEnabled={hydratedHere ? false : editingEnabled}
                      rowsEditRefusal={rowsEditRefusal}
                      inlineEditRefusedColumns={metadata?.capabilities.inlineEditRefusedColumns}
                      maskingExemptColumns={gridExemption}
                      // The tab's edits are not edits of a run's rows, not even where the two rows are equal.
                      pendingChanges={hydratedHere ? undefined : pendingChanges}
                      onCellChange={onCellChange}
                      onApplyChanges={onApplyChanges}
                      onDiscardChanges={onDiscardChanges}
                    />
                  </div>
                )}
              </div>
            ) : runError !== undefined ? (
              /*
                The tab's last run failed, and its failure stands where its rows would.
                After the grid, so a hydrated result keeps its precedence, and before the
                empty state, which would read as "nothing ran". Rendered here rather than
                left to the toast: the embedded shell shows a toast only when its host mounts
                a sonner Toaster, so in a host without one this block is the only failure signal.
              */
              <div
                role="alert"
                className="h-full flex flex-col items-center justify-center px-3 text-center bg-surface"
                data-testid="run-failure"
              >
                {/*
                  `danger` RATHER THAN `destructive`, and that is a contrast measurement, not taste:
                  in the dark theme `--destructive` is `#7f1d1d`, a SURFACE red, and this block drew
                  the whole failure in it at 1.98:1 against the panel - the engine's own sentence,
                  which is the only thing a reader has when a query is refused, was effectively
                  unreadable. `--studio-danger` is the foreground red the rest of the product uses
                  for the same job (#ff6467 in dark, 6.85:1 here; #9f0712 in light). Measured in a
                  browser on a refusal from an engine whose request shape is stated nowhere
                  else.
                */}
                <TriangleAlert aria-hidden="true" strokeWidth={1.5} className="mb-2 h-8 w-8 text-danger opacity-50" />
                <p className="text-xs font-medium text-danger">The query failed.</p>
                {/*
                  Left-aligned inside the centred block: an engine's message can span lines with a caret under
                  the failing name, and centring each line on its own moves the caret off its column.
                */}
                <p
                  className="mt-1 max-w-xl break-words whitespace-pre-wrap text-left font-mono text-xs text-danger"
                  data-testid="run-failure-message"
                >
                  {runError}
                </p>
                {onFixWithAgent && <AskAgentButton label={FIX_WITH_AGENT} onPress={onFixWithAgent} className="mt-3" />}
              </div>
            ) : (
              <div className="h-full flex flex-col items-center justify-center opacity-20 bg-surface">
                <Terminal strokeWidth={1.5} className="w-12 h-12 mb-4" />
                <p className="text-xs font-medium">Execute a query or check history</p>
                <p className="text-xs mt-2">Ready to query</p>
              </div>
            )}
          </React.Suspense>
        </ChunkBoundary>
      </div>
    </div>
  );
});
