"use client";

import React, { useState } from "react";
import {
  Table2,
  Search,
  TriangleAlert,
  LoaderCircle,
  RefreshCw,
  Zap,
  Wrench,
  ShieldCheck,
  type LucideIcon,
} from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import {
  declaredEntityOperations,
  maintenanceControl,
  type MaintenanceOperation,
  type MaintenanceType,
  type MonitoringData,
  type ProviderCapabilities,
  type ProviderLabels,
} from "@/lib/db/types";
import { type EntityWords, entityWords } from "@/lib/db/entity-words";
import { formatBytes } from "@libredb/provider-sdk/values";
import {
  MaintenanceEntityDialog,
  READ_ONLY_MAINTENANCE,
  closedEntityDialog,
  entityRequest,
  type EntityDialogOpening,
  type LoadMaintenancePreview,
} from "@/components/maintenance-entity-dialog";
import { PanelUnavailable } from "../PanelUnavailable";

/**
 * The per-row maintenance controls this tab can render, each keyed to the
 * `MaintenanceType` vocabulary a provider declares in `maintenanceOperations`
 * rather than to a loose string — a typo would then be a type error instead of
 * a silently missing control.
 *
 * `label` is only the fallback for a provider that declares no
 * `maintenanceOperationSpecs`: where one exists, `maintenanceControl()` replaces the
 * generic verb with the engine's own name for it, so an engine titles its buttons
 * "Optimize Table" and "Check Table" rather than borrowing another engine's vocabulary.
 * `optimize` and `check` are candidates at all because the operations exist on five
 * providers and had no per-table control anywhere; the ones whose statement takes no
 * object (a whole-database integrity check) declare
 * `perEntity: false` and are filtered out here (#496).
 */
const MAINTENANCE_ACTIONS: { type: MaintenanceType; label: string; Icon: LucideIcon; className: string }[] = [
  { type: "analyze", label: "Analyze", Icon: Search, className: "h-6 w-6 sm:h-8 sm:w-8" },
  { type: "vacuum", label: "Vacuum", Icon: RefreshCw, className: "h-6 w-6 sm:h-8 sm:w-8" },
  { type: "optimize", label: "Optimize", Icon: Wrench, className: "h-6 w-6 sm:h-8 sm:w-8" },
  { type: "reindex", label: "Reindex", Icon: Zap, className: "h-6 w-6 sm:h-8 sm:w-8 hidden sm:inline-flex" },
  { type: "check", label: "Check", Icon: ShieldCheck, className: "h-6 w-6 sm:h-8 sm:w-8 hidden sm:inline-flex" },
];

/** One per-row control: a `MAINTENANCE_ACTIONS` entry, or a declared operation outside `MaintenanceType` (spec 3.11). */
interface RowAction {
  type: MaintenanceOperation;
  label: string;
  Icon: LucideIcon;
  className: string;
}

/**
 * Pure formatters, at module scope rather than re-created inside `TablesTab` on every
 * render. They also keep the component's own cognitive complexity to the decisions it
 * actually makes about absence, which is what this panel is about.
 *
 * `formatBytes` is NOT one of them and is imported instead: this tab and `StorageTab`
 * each carried a byte-identical threshold cascade that stopped at GB and had no guard,
 * so a negative rendered as "-1 B", a non-finite as "NaN B" and an exabyte as
 * "1073741824.00 GB" - a non-magnitude drawn as a figure, in the panel whose whole
 * subject is telling a reading from an absence. The shared one refuses a negative or a
 * non-finite with "N/A" and spells PB and EB.
 */
function formatNumber(n: number): string {
  if (n >= 1000000) return `${(n / 1000000).toFixed(1)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}K`;
  return n.toString();
}

/**
 * `lastVacuum` is optional, and its absence means two different things. On an engine with
 * vacuum a NULL last-vacuum time really does mean the table has never been vacuumed, so "Never" is a
 * measurement; on an engine with no vacuum at all the same word claims a history for an
 * operation that does not exist. Only an engine that declares vacuum gets the word - the
 * rest get the dash this table already uses for a cell it cannot fill (`indexSize`).
 */
function formatVacuumDate(date: Date | undefined, vacuumSupported: boolean): string {
  if (!date) return vacuumSupported ? "Never" : "-";
  return new Date(date).toLocaleDateString();
}

/**
 * Three states, not two, which is why this is a function and not the nested ternary it
 * replaces: no table is bloated, some are, or it is unknown because the engine published
 * no table statistics at all. The unknown case must not borrow the green of a healthy reading.
 */
function bloatIconClass(stateKnown: boolean, bloated: number): string {
  if (!stateKnown) return "text-muted-foreground";
  if (bloated > 0) return "text-hue-yellow";
  return "text-hue-green";
}

/** The same three states, as the note under the figure. `null` is the unknown case. */
function BloatNote({
  stateKnown,
  bloated,
  overNote,
}: Readonly<{ stateKnown: boolean; bloated: number; overNote: string }>) {
  if (!stateKnown) return null;
  return <p className="text-xs sm:text-xs text-muted-foreground mt-1">{bloated > 0 ? overNote : "OK"}</p>;
}

/**
 * Why a per-table maintenance control is nowhere on this page.
 *
 * The two maintenance items in the schema explorer (`src/components/schema-explorer/TableItem.tsx`)
 * are DEEP LINKS into a maintenance surface, and they are gated on what the OPERATION declares -
 * `maintenanceControl(..., "perEntity")` - which is a different question from whether the surface
 * has a ROW to hang the control on. Per-table buttons are rendered for rows of `data.tables` only,
 * so both absence paths in this panel render none of them, and an operator who arrived asking for
 * one operation was shown an empty list that said nothing about it (U22).
 *
 * The operations are named and the table is not: nothing passes the deep link's table name into
 * this panel - `MonitoringDashboard` renders it with no search params - so naming a table here
 * would be an invention. What can be stated honestly is which controls the engine declares per
 * table and why none of them appears.
 *
 * Two things the note deliberately does NOT say:
 *  - No page to go to instead. The clause was dropped while the only caller (`MonitoringDashboard`)
 *    passed no `isAdmin` and the prop's default of true left this component unable to tell an admin
 *    from the non-admin that /monitoring is the route for - and `src/proxy.ts` denies a non-admin
 *    /admin/operations. The dashboard has passed the signed-in role since #1424, and the note renders
 *    for an admin only (`maintenanceUnattachable` requires `isAdmin`), so the clause could now be
 *    written; that change gated the controls and left this note's wording alone.
 *  - One cause for two inputs. `refused` is the `errors.tables` branch, where `PanelUnavailable` is
 *    already showing the engine's own reason - a permission or catalog failure as often as a missing
 *    statistic - so that branch says only what was measured here: nothing could be read.
 */
function MaintenanceUnattachableNote({
  actions,
  refused,
  entity,
}: Readonly<{ actions: string[]; refused: boolean; entity: string }>) {
  const cause = refused ? `no ${entity} statistics could be read` : `this database published no ${entity} statistics`;
  return (
    <p className="text-xs text-muted-foreground text-center px-4 pb-6" data-testid="tables-maintenance-unattachable">
      {`Per-${entity} maintenance (${actions.join(", ")}) is run from a row of this list, and ${cause} - so there is no row to run it on.`}
    </p>
  );
}

/**
 * Why the list shows no row. Three causes, which is why this is a function: no statistics at all,
 * a search that matched none of the rows a provider says are only part of the database, and a
 * whole list with no match. The middle one must not say no table was found: the search saw only
 * the listed rows, and a table outside them may match.
 */
function emptyListNote(statsAbsent: boolean, searchMissedAPartialList: boolean, words: EntityWords): string {
  if (statsAbsent) return `No ${words.entity} statistics available.`;
  if (searchMissedAPartialList) return `No listed ${words.entity} matches the search.`;
  return `No ${words.entities} found.`;
}

function bloatBadgeVariant(ratio: number): "destructive" | "outline" | "secondary" {
  if (ratio > 20) return "destructive";
  if (ratio > 10) return "outline";
  return "secondary";
}

interface TablesTabProps {
  data: MonitoringData | null;
  loading: boolean;
  onRunMaintenance: (type: string, target?: string, container?: string) => Promise<boolean>;
  isAdmin?: boolean;
  /**
   * The connected provider's declared capabilities (issue #272). Undefined while
   * the provider metadata is still resolving, and if that request fails — no
   * maintenance control renders until a provider has declared what it supports,
   * matching how `Studio.tsx` gates Explain on `supportsExplain`. Failing open
   * here would put the dead buttons back on exactly the connections this gate
   * exists for whenever `/api/db/provider-meta` errors.
   */
  capabilities?: ProviderCapabilities;
  /**
   * The connected provider's own labels, read here for `tableStatsCaption` and for what the engine
   * calls the listed objects and their rows (`entityWords`). Absent while /api/db/provider-meta is in
   * flight or after it failed, and then the tab speaks of tables and rows, with no caption.
   */
  labels?: ProviderLabels;
  /**
   * Reads a per-row operation's preview (spec 3.11), from `useMonitoringData`. Absent, a control whose spec asks for
   * a preview is not offered: the tab would have no way to show what it does before it runs.
   */
  onPreviewMaintenance?: LoadMaintenancePreview;
  /**
   * The connection is marked read-only (#1418). Its provider refuses every maintenance operation, so no row draws a
   * control: the rule the Operations tab follows, read from the same public field by the one caller.
   */
  readOnly?: boolean;
}

export function TablesTab({
  data,
  loading,
  onRunMaintenance,
  onPreviewMaintenance,
  isAdmin = true,
  capabilities,
  labels,
  readOnly = false,
}: TablesTabProps) {
  const [searchQuery, setSearchQuery] = useState("");
  const [actionLoading, setActionLoading] = useState<string | null>(null);
  // A per-row operation's dialog, and the count that keys each opening, as the Operations tab keeps its own (spec 3.11).
  const [entityDialog, setEntityDialog] = useState<EntityDialogOpening | null>(null);
  const [entityDialogOpenings, setEntityDialogOpenings] = useState(0);

  // Whether the engine HAS vacuum is a capability question, not a data question, so it is
  // read from what the provider declares instead of inferred from the rows. Computed before
  // the loading skeleton so both the skeleton and the Vacuum column follow the same rule.
  const vacuumSupported =
    capabilities?.supportsMaintenance === true && capabilities.maintenanceOperations.includes("vacuum");
  const showVacuum = capabilities === undefined || vacuumSupported;

  if (loading && !data) {
    return <TablesSkeleton cards={showVacuum ? 3 : 2} />;
  }

  const tables = data?.tables ?? [];

  const filteredTables = tables.filter((t) => t.tableName.toLowerCase().includes(searchQuery.toLowerCase()));

  // Calculate totals
  const totalRows = tables.reduce((sum, t) => sum + (t.rowCount ?? 0), 0);
  const totalSize = tables.reduce((sum, t) => sum + t.totalSizeBytes, 0);
  // The same gate StorageTab has carried since #469: `tableSizeBytes` is what says whether
  // this engine publishes per-table bytes at all, and `totalSizeBytes` is a required field
  // that has to carry SOMETHING when it does not - a 0 beside the "N/A" its own `totalSize`
  // spells. Summing those zeros drew "0 B / Total" for LibreDB over a database with bytes
  // on disk (measured 2026-08-25: 1,878 file bytes, five namespaces), and an embedded engine
  // sits in the same shape wherever its page-count table is missing. `every()` keeps a genuine "no tables"
  // answer at 0 B, because there is nothing there to be unknown.
  const bloatedTables = tables.filter((t) => (t.bloatRatio ?? 0) > 10).length;

  // A panel whose read failed is absent from the payload with its own message under
  // `errors`, and that is a different fact from an empty answer: rendering it as data
  // would claim a measurement the engine refused to make. The whole-dashboard error state
  // is not right either - the other panels answered - so this panel alone carries the
  // engine's own sentence. See MonitoringData in src/lib/db/types.ts.
  const tablesUnavailable = data?.tables === undefined ? data?.errors?.tables : undefined;

  // ABSENCE and ZERO are different inputs - the rule #448 settled for StorageTab, which
  // this panel was still breaking one component over. A provider that publishes no table
  // statistics can still answer `[]` (one engine returns an empty array as a documented
  // refusal, and so does a catalog whose tables partly publish statistics), and
  // `BaseProvider` assigns that array whenever `includeTables` is set, so `tables` alone
  // cannot tell a refusal from an empty database. The required `overview.tableCount` can:
  // one engine populated it from its schema catalog and it read 6 in the very frame these
  // cards read 0 (measured 2026-08-21 in Chrome). Tables
  // the engine knows about but reports no statistics for means the figures are not
  // knowable, so the cards say so rather than publishing a confident zero the engine
  // never measured. A provider that reports a genuine 0 keeps today's arithmetic and
  // today's rendering. Those engines and a wholly unmeasurable catalog no longer reach
  // this heuristic at all: since 2026-08-25 they REJECT with their own sentence and land
  // on `tablesUnavailable` above, which is the reading this approximation exists for.
  //
  // A list nobody has read is absent the same way: the dashboard hands no payload while the connection's
  // declaration loads or after it failed, and "0 tables, 0 B" would then be a reading nobody took (#3865).
  const statsAbsent = data?.tables === undefined || (tables.length === 0 && (data.overview?.tableCount ?? 0) > 0);
  const sizeAbsent = statsAbsent || !tables.every((t) => t.tableSizeBytes !== undefined);
  // The same gate for the row counts, which `rowCount` became optional for: an engine may list
  // its tables from a catalog whose `reltuples` it answers NULL, and summing those to "0 rows"
  // reported an empty database over tables with rows in them (#1540). One unknown count makes
  // the total unknown, which is why this is `every()` rather than a per-row concern.
  const rowsAbsent = statsAbsent || !tables.every((t) => t.rowCount !== undefined);

  // What the rows are, when the provider says they are only part of the database (#1085 6.2). A
  // metrics engine's list is the metrics with the most head series, so a count of it titled "Tables" and a
  // sum of it read as the database's own figures, beside an Overview that counts every metric. With
  // a caption the cards count the rows listed instead (see `ProviderLabels.tableStatsCaption`). Only
  // over a list that is there: an absent or refused one has nothing to scope and keeps the absence
  // rendering above.
  const listScope = statsAbsent ? undefined : labels?.tableStatsCaption;
  const words = entityWords(labels);

  // An engine that declares its maintenance and no vacuum gets no Vacuum card (#3851): a green "OK" there is a
  // clean bill of health for an operation that does not exist. What the card counts is a reading
  // all the same where a row measured its bloat, so such an engine gets the count under the word
  // the list's own column has. Undefined capabilities mean the provider metadata has not resolved
  // or could not be read, which is not a denial, and that path keeps the card and column as they were.
  // An engine that vacuums and measures no bloat has no count to give, so its card says N/A (#3865). One measured row
  // is enough for the count, unlike the size and the row count: a table that was never analyzed may have no ratio.
  const bloatMeasured = tables.some((t) => t.bloatRatio !== undefined);
  const bloatKnown = !statsAbsent && (tables.length === 0 || bloatMeasured);
  const bloatCard = showVacuum
    ? { title: "Vacuum", overNote: "Need" }
    : bloatMeasured
      ? { title: "Bloat", overNote: "Over 10%" }
      : undefined;

  // `schemaName` travels beside the table name because the table's namespace is not the same
  // thing to every engine: a schema on one, the database on another, an owner on a
  // third. The row already renders `${schemaName}.${tableName}`, so the value was one
  // property away and was being dropped here (#772).
  const runRowMaintenance = async (type: MaintenanceOperation, tableName: string, container?: string) => {
    setActionLoading(`${type}-${tableName}`);
    await onRunMaintenance(type, tableName, container);
    setActionLoading(null);
  };

  // A row control whose spec asks for the row's own name or for a preview opens the per-row dialog, which sends
  // through `runRowMaintenance` once confirmed (spec 3.11); every other control sends with one click, as before.
  const handleMaintenance = async (type: MaintenanceOperation, tableName: string, container?: string) => {
    const entity = entityRequest(capabilities, type, tableName, container);
    if (entity !== null) {
      setEntityDialog({ request: entity, open: true, key: entityDialogOpenings });
      setEntityDialogOpenings(entityDialogOpenings + 1);
      return;
    }
    await runRowMaintenance(type, tableName, container);
  };

  // Offer only the maintenance a provider declares it can perform HERE: /api/db/maintenance
  // rejects an undeclared operation with 400, and a declared one whose target is not a table
  // rejects the table name the button sends - one engine's VACUUM ignores it and rewrote the
  // whole database from a control that named one table, another's index rebuild answered an
  // error for every table name there is. `maintenanceControl` reads the provider's own
  // `perEntity` declaration for each, and hands back the engine's own wording with it (#496).
  //
  // Every declared operation outside `MaintenanceType` that runs on one row follows the tab's own, in declaration
  // order and under a generic icon (spec 3.11). One whose spec asks for a preview is offered only where this tab was
  // handed a way to read one.
  const declaredActions: RowAction[] = [
    ...MAINTENANCE_ACTIONS.flatMap((action) => {
      const control = maintenanceControl(capabilities, action.type, "perEntity");
      return control.offered ? [{ ...action, label: control.label ?? action.label }] : [];
    }),
    ...declaredEntityOperations(capabilities).map((operation) => ({
      type: operation.type,
      label: operation.label,
      Icon: Wrench,
      className: "h-6 w-6 sm:h-8 sm:w-8",
    })),
  ].filter(
    (action) =>
      onPreviewMaintenance !== undefined || maintenanceControl(capabilities, action.type, "perEntity").preview !== true,
  );
  // Withheld on a read-only connection, where each would end in the provider's refusal (#1418). The placeholder a row
  // with no control draws then says why, and says nothing where there was never a control to withhold.
  const availableActions = readOnly ? [] : declaredActions;
  const withheldForReadOnly = readOnly && isAdmin && declaredActions.length > 0;

  // Both halves have to be true for the dead end U22 names: the engine declares a control
  // that takes ONE table, and this panel has no table to offer it on. `statsAbsent` covers
  // both readings of that absence - the refusal recorded under `errors.tables` and the empty
  // list an engine returns while its own overview counts tables - and is false for a database
  // that genuinely holds none, where there is nothing to maintain and nothing to explain. A list
  // nobody has read yet is neither, and the note would say the database published no statistics.
  const listAnswered = data?.tables !== undefined || tablesUnavailable !== undefined;
  const maintenanceUnattachable = isAdmin && availableActions.length > 0 && statsAbsent && listAnswered;

  return (
    <div className="p-3 sm:p-6 space-y-4 sm:space-y-6">
      {/* Above the cards, so it heads every figure on the tab and the list below them. */}
      {listScope !== undefined && (
        <p className="text-xs text-muted-foreground" data-testid="tables-list-scope">
          {listScope}
        </p>
      )}

      {/* Stats Cards */}
      <div className={`grid gap-2 sm:gap-4 ${bloatCard === undefined ? "grid-cols-2" : "grid-cols-3"}`}>
        <Card className="p-0">
          <CardHeader className="flex flex-row items-center justify-between space-y-0 p-2 sm:p-4 pb-1 sm:pb-2">
            <CardTitle className="text-xs sm:text-xs font-medium text-muted-foreground">
              {listScope === undefined ? words.title : "Listed"}
            </CardTitle>
            <Table2 strokeWidth={1.5} className="h-3 w-3 sm:h-4 sm:w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent className="p-2 sm:p-4 pt-0">
            <div className="text-lg sm:text-2xl font-medium" data-testid="tables-stat-count">
              {statsAbsent ? "N/A" : tables.length}
            </div>
            {!rowsAbsent && (
              <p className="text-xs sm:text-xs text-muted-foreground mt-1">
                {formatNumber(totalRows)} {totalRows === 1 ? words.row : words.rows}
              </p>
            )}
          </CardContent>
        </Card>

        <Card className="p-0">
          <CardHeader className="flex flex-row items-center justify-between space-y-0 p-2 sm:p-4 pb-1 sm:pb-2">
            <CardTitle className="text-xs sm:text-xs font-medium text-muted-foreground">Size</CardTitle>
            <Search strokeWidth={1.5} className="h-3 w-3 sm:h-4 sm:w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent className="p-2 sm:p-4 pt-0">
            <div className="text-lg sm:text-2xl font-medium" data-testid="tables-stat-size">
              {sizeAbsent ? "N/A" : formatBytes(totalSize)}
            </div>
            {!sizeAbsent && (
              <p className="text-xs sm:text-xs text-muted-foreground mt-1">
                {listScope === undefined ? "Total" : "Across the list"}
              </p>
            )}
          </CardContent>
        </Card>

        {bloatCard !== undefined && (
          <Card className="p-0">
            <CardHeader className="flex flex-row items-center justify-between space-y-0 p-2 sm:p-4 pb-1 sm:pb-2">
              <CardTitle className="text-xs sm:text-xs font-medium text-muted-foreground">{bloatCard.title}</CardTitle>
              <TriangleAlert className={`h-3 w-3 sm:h-4 sm:w-4 ${bloatIconClass(bloatKnown, bloatedTables)}`} />
            </CardHeader>
            <CardContent className="p-2 sm:p-4 pt-0">
              <div className="text-lg sm:text-2xl font-medium" data-testid="tables-stat-bloat">
                {bloatKnown ? bloatedTables : "N/A"}
              </div>
              <BloatNote stateKnown={bloatKnown} bloated={bloatedTables} overNote={bloatCard.overNote} />
            </CardContent>
          </Card>
        )}
      </div>

      {/* Tables List */}
      <Card className="p-0">
        <CardHeader className="p-3 sm:p-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 sm:gap-4">
            <CardTitle className="text-xs sm:text-xs font-medium flex items-center gap-2">
              <Table2 strokeWidth={1.5} className="h-3 w-3 sm:h-4 sm:w-4" />
              {words.entityTitle} Statistics
            </CardTitle>
            <Input
              placeholder="Search..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full sm:w-[200px] h-8 text-xs"
            />
          </div>
        </CardHeader>
        <CardContent className="p-0 sm:p-4 sm:pt-0">
          {tablesUnavailable ? (
            <PanelUnavailable message={tablesUnavailable} />
          ) : filteredTables.length === 0 ? (
            <div className="text-center py-8 text-muted-foreground">
              <Table2 strokeWidth={1.5} className="h-8 w-8 mx-auto mb-2 opacity-50" />
              <p className="text-xs">
                {emptyListNote(statsAbsent, listScope !== undefined && tables.length > 0, words)}
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="text-xs">{words.entityTitle}</TableHead>
                    <TableHead className="text-right text-xs">{words.rowsTitle}</TableHead>
                    <TableHead className="text-right text-xs">Size</TableHead>
                    <TableHead className="text-right text-xs hidden md:table-cell">Index size</TableHead>
                    <TableHead className="text-right text-xs hidden sm:table-cell">Bloat</TableHead>
                    {showVacuum && <TableHead className="text-xs hidden lg:table-cell">Vacuum</TableHead>}
                    <TableHead className="text-right text-xs w-20">Act</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredTables.map((table) => (
                    <TableRow key={`${table.schemaName}.${table.tableName}`}>
                      <TableCell className="py-2">
                        <div className="flex flex-col">
                          <span className="font-medium text-xs sm:text-xs truncate max-w-[100px] sm:max-w-[200px]">
                            {table.tableName}
                          </span>
                          <span className="text-xs sm:text-xs text-muted-foreground">{table.schemaName}</span>
                        </div>
                      </TableCell>
                      <TableCell className="text-right font-mono text-xs py-2" data-testid="table-row-count">
                        {table.rowCount === undefined ? "-" : formatNumber(table.rowCount)}
                        {table.deadRowCount ? (
                          <span className="text-xs text-muted-foreground block">
                            {formatNumber(table.deadRowCount)} dead
                          </span>
                        ) : null}
                      </TableCell>
                      <TableCell className="text-right text-xs py-2" data-testid="table-row-size">
                        {table.tableSize ?? "-"}
                      </TableCell>
                      <TableCell className="text-right text-xs hidden md:table-cell py-2">
                        {table.indexSize || "-"}
                      </TableCell>
                      <TableCell className="text-right hidden sm:table-cell py-2">
                        {table.bloatRatio === undefined ? (
                          // No bloat figure published: a "0.0%" badge in the healthy
                          // variant would report a measurement the engine never made.
                          <span className="text-xs text-muted-foreground">-</span>
                        ) : (
                          <Badge variant={bloatBadgeVariant(table.bloatRatio)} className="text-xs sm:text-xs">
                            {table.bloatRatio.toFixed(1)}%
                          </Badge>
                        )}
                      </TableCell>
                      {showVacuum && (
                        <TableCell className="text-xs text-muted-foreground hidden lg:table-cell py-2">
                          {formatVacuumDate(table.lastVacuum, vacuumSupported)}
                        </TableCell>
                      )}
                      <TableCell className="text-right py-2">
                        {isAdmin && availableActions.length > 0 ? (
                          <div className="flex justify-end gap-0.5">
                            {availableActions.map(({ type, label, Icon, className }) => (
                              <Button
                                key={type}
                                variant="ghost"
                                size="icon"
                                className={className}
                                onClick={() => handleMaintenance(type, table.tableName, table.schemaName)}
                                disabled={!!actionLoading}
                                title={label}
                              >
                                {actionLoading === `${type}-${table.tableName}` ? (
                                  <LoaderCircle strokeWidth={1.5} className="h-3 w-3 animate-spin" />
                                ) : (
                                  <Icon strokeWidth={1.5} className="h-3 w-3" />
                                )}
                              </Button>
                            ))}
                          </div>
                        ) : (
                          <span
                            className="text-xs text-muted-foreground"
                            title={withheldForReadOnly ? READ_ONLY_MAINTENANCE : undefined}
                          >
                            -
                          </span>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
          {maintenanceUnattachable && (
            <MaintenanceUnattachableNote
              actions={availableActions.map((a) => a.label)}
              refused={tablesUnavailable !== undefined}
              entity={words.entity}
            />
          )}
        </CardContent>
      </Card>

      {/* A per-row operation's typed target or preview (spec 3.11). */}
      {entityDialog && (
        <MaintenanceEntityDialog
          key={entityDialog.key}
          open={entityDialog.open}
          onOpenChange={(open) => !open && setEntityDialog(closedEntityDialog)}
          request={entityDialog.request}
          loadPreview={onPreviewMaintenance}
          onConfirm={async () => {
            const { type, target, container } = entityDialog.request;
            await runRowMaintenance(type, target, container);
            return null;
          }}
        />
      )}
    </div>
  );
}

function TablesSkeleton({ cards }: Readonly<{ cards: 2 | 3 }>) {
  return (
    <div className="p-3 sm:p-6 space-y-4 sm:space-y-6">
      <div className={`grid gap-2 sm:gap-4 ${cards === 2 ? "grid-cols-2" : "grid-cols-3"}`}>
        {[...Array(cards)].map((_, i) => (
          <Card key={i} className="p-0">
            <CardHeader className="p-2 sm:p-4 pb-1 sm:pb-2">
              <Skeleton className="h-3 sm:h-4 w-12 sm:w-20" />
            </CardHeader>
            <CardContent className="p-2 sm:p-4 pt-0">
              <Skeleton className="h-5 sm:h-8 w-10 sm:w-16" />
            </CardContent>
          </Card>
        ))}
      </div>
      <Card className="p-0">
        <CardHeader className="p-3 sm:p-4">
          <Skeleton className="h-4 sm:h-5 w-24 sm:w-32" />
        </CardHeader>
        <CardContent className="p-3 sm:p-4 pt-0">
          <div className="space-y-2">
            {[...Array(5)].map((_, i) => (
              <Skeleton key={i} className="h-10 sm:h-12 w-full" />
            ))}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
