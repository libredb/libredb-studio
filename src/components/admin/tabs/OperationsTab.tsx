"use client";

import React, { Fragment, useState, useMemo, useCallback, useEffect } from "react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { SessionSenderLine, SessionSenderNotice } from "@/components/monitoring/SessionSender";
import { TypedConfirmDialog } from "@/components/typed-confirm";
import {
  MaintenanceEntityDialog,
  READ_ONLY_MAINTENANCE,
  closedEntityDialog,
  entityRequest,
  type EntityDialogOpening,
} from "@/components/maintenance-entity-dialog";
import {
  RefreshCw,
  Zap,
  HardDrive,
  Search,
  Clock,
  Users,
  Skull,
  Database,
  ShieldAlert,
  LoaderCircle,
  Wrench,
  ShieldCheck,
  CircleCheck,
  CircleX,
  Table2,
  type LucideIcon,
} from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useMonitoringData } from "@/hooks/use-monitoring-data";
import { useReturnFocus } from "@/hooks/use-return-focus";
import { storage } from "@/lib/storage";
import { useAllConnections } from "@/hooks/use-all-connections";
import {
  declaredEntityOperations,
  maintenanceControl,
  offersSessionTermination,
  type ActiveSessionDetails,
  type MaintenanceOperation,
  type MaintenanceResult,
  type MaintenanceType,
  type ProviderCapabilities,
  type TableStats,
} from "@/lib/db/types";
import { entityWords } from "@/lib/db/entity-words";
import { readObjectPathParam } from "@/lib/db/object-path";
import { withConnectedMaintenance } from "@/lib/db/types";
import { useProviderMetadata } from "@/hooks/use-provider-metadata";
import { useCatalogs } from "@/hooks/use-catalogs";
import { catalogOfPath, declaresCatalogSessions } from "@/lib/db/object-kinds";
import { cellOf } from "@/lib/export/csv";
import { sessionActivityFigure } from "@/lib/session-activity";
import { cn } from "@/lib/utils";
import { CatalogSelect } from "@/components/catalog-select";
import { ConnectionTypeLabel } from "@/components/connection-type-label";
import { engineRefusal, servedEngine } from "@/lib/catalog/client-catalog";
import { useEngineCatalog } from "@/hooks/use-client-catalog";
import {
  savedConnectionNotice,
  shownConnection,
  ENGINE_NOT_IN_USE_TITLE,
  unavailableConnectionNotice,
  type UnavailableNotice,
} from "@/lib/connection-availability";
import { useToast } from "@/hooks/use-toast";
import {
  CONFIRMATION_REFUSED_TITLE,
  confirmationRefusal,
  raisedOn,
  type RaisedOn,
} from "@/lib/confirmation-connection";

/**
 * The per-row maintenance controls this tab can render, in display order, with the
 * generic verb each one falls back to where the provider declares no
 * `maintenanceOperationSpecs`.
 *
 * `optimize` and `check` are candidates because five providers declare those
 * operations and no per-row control anywhere offered them; each is filtered out again
 * wherever the provider says its statement takes no object (a whole-database
 * check, a whole-file vacuum) - see `maintenanceControl` (#496).
 */
const TABLE_ACTIONS: { type: MaintenanceType; label: string; Icon: LucideIcon; hover: string }[] = [
  { type: "analyze", label: "Analyze", Icon: Search, hover: "hover:text-hue-yellow" },
  { type: "vacuum", label: "Vacuum", Icon: HardDrive, hover: "hover:text-hue-blue" },
  { type: "optimize", label: "Optimize", Icon: Wrench, hover: "hover:text-hue-blue" },
  { type: "reindex", label: "Reindex", Icon: RefreshCw, hover: "hover:text-hue-purple" },
  { type: "check", label: "Check", Icon: ShieldCheck, hover: "hover:text-hue-green" },
];

/** One per-row control: a `TABLE_ACTIONS` entry, or a declared operation outside `MaintenanceType` (spec 3.11). */
interface TableAction {
  type: MaintenanceOperation;
  label: string;
  Icon: LucideIcon;
  hover: string;
}

/** A statistics row, or the deep-linked object this page offered because the list did not contain it. */
type OperationsTableRow = TableStats & { addressed?: true };

/**
 * Whether any declared operation runs on one object.
 *
 * `perEntity` is the flag the tree menu asks (`maintenanceControl(..., "perEntity")` in
 * `row-actions.ts`). A missing spec is not that declaration: `maintenanceControl` still
 * offers the legacy per-row buttons, and those stay on measured rows only.
 */
function declaresPerObjectMaintenance(capabilities: ProviderCapabilities | undefined): boolean {
  if (capabilities?.supportsMaintenance !== true) return false;
  for (const type of capabilities.maintenanceOperations ?? []) {
    if (capabilities.maintenanceOperationSpecs?.[type]?.perEntity === true) return true;
  }
  return false;
}

/**
 * A row for the object a maintenance deep link named, when the statistics rows do not
 * contain it and the provider declares the operation per object (#1412).
 *
 * A document engine's `getTableStats()` may return one bucket row, so a collection path
 * (`bucket`, `scope`, `collection`) never matches and the page used to refuse an
 * action the tree had already offered. The path's last segment is the target a click
 * sends and the segment above it is the container (`schemaName`), which is the pair
 * `maintenanceKeyspace` already resolves. Nothing on the row is a measurement: item
 * counts stay on the statistics rows.
 *
 * An empty statistics list is left alone. A failed read and a database that holds no
 * tables both arrive as none, and a row here would hide that.
 */
function addressedMaintenanceRow(
  capabilities: ProviderCapabilities | undefined,
  path: readonly string[] | null,
  tables: readonly TableStats[],
  filter: string,
): OperationsTableRow | null {
  if (!declaresPerObjectMaintenance(capabilities) || path === null || path.length === 0) return null;
  const tableName = path[path.length - 1] ?? "";
  if (tableName === "" || filter !== tableName || tables.length === 0) return null;
  const schemaName = path.length >= 2 ? (path[path.length - 2] ?? "") : "";
  const contained = path.length >= 2;
  const present = tables.some(
    (table) => table.tableName === tableName && (!contained || table.schemaName === schemaName),
  );
  if (present) return null;
  // No figure is a measurement: `rowCount` is omitted the same way #1540 omits an
  // unpublished catalog estimate, and the row's copy says so rather than printing 0.
  return {
    schemaName,
    tableName,
    totalSize: "N/A",
    totalSizeBytes: 0,
    addressed: true,
  };
}

/**
 * Why no per-table maintenance control is anywhere on this page.
 *
 * The schema explorer's maintenance items are deep links, and for an admin they land
 * here (`openMaintenance` in src/components/Studio.tsx pushes `/admin/operations?path=...`).
 * The controls render per row, so an empty list used to say nothing about the operation
 * the operator arrived asking for (U22).
 *
 * A provider that declares the operation per object is offered a row for the address
 * instead (`addressedMaintenanceRow`, #1412). This note is what remains where that
 * declaration is absent, or where the statistics read itself failed. The table is
 * named only while the filter still holds the deep link: once the operator types
 * something else, that table is no longer why the list is empty.
 */
function TableMaintenanceUnreachableNote({
  actions,
  missingTable,
  entity,
}: Readonly<{ actions: string[]; missingTable: string | null; entity: string }>) {
  const where = missingTable === null ? "no row to run it on" : `no row for "${missingTable}" to run it on`;
  return (
    <p className="px-4 pb-4 text-xs text-fg-muted leading-relaxed" data-testid="operations-maintenance-unreachable">
      {`Per-${entity} maintenance (${actions.join(", ")}) is run from a row of this list, and this page has ${where}.`}
    </p>
  );
}

/** The Global Operations heading, shared by the section's cards and by the line that replaces them. */
function GlobalOperationsHeading() {
  return (
    <div className="flex items-center gap-2 mb-3">
      <ShieldAlert className="h-4 w-4 text-brand" />
      <h3 className="text-sm font-bold text-fg-secondary">Global Operations</h3>
    </div>
  );
}

interface OperationLogEntry {
  id: string;
  timestamp: Date;
  type: string;
  target: string;
  result: "success" | "failure";
  duration: number;
  error?: string;
}

/**
 * A whole-database card the provider words itself (#1089, section 7.2): an operation `maintenanceControl` offers
 * globally with a `title`, drawn with the spec's `label` on its button, the `title` as its heading and the
 * `description` as its body.
 */
interface DeclaredCard {
  type: MaintenanceOperation;
  label?: string;
  title: string;
  description?: string;
  /** The spec's `confirmation: "typed"`: the card asks for the connection's name before it sends anything. */
  typed: boolean;
}

/** One opening of a declared card's typed dialog, keyed so that every opening mounts a fresh dialog. */
interface TypedDialogOpening {
  card: DeclaredCard;
  /** The connection shown when it opened: the name the dialog asks for, and the only connection it runs on. */
  raisedOn: RaisedOn | null;
  /** False keeps the dialog in place while it animates out. */
  open: boolean;
  key: number;
}

/** The same opening, closed. */
function closedDialog(current: TypedDialogOpening | null): TypedDialogOpening | null {
  return current ? { ...current, open: false } : current;
}

/**
 * Said in a declared card's typed dialog in place of the field, for a stored connection whose name is empty
 * (#1089, section 3.4): the name is what the dialog asks for, and there is nothing to type.
 */
const UNNAMED_CONNECTION =
  "This operation is confirmed by typing the connection's name, and this connection has none. Give it a name in its connection settings first.";

/**
 * The table a maintenance call handed back. A key-value engine's Run Info is the one that has rows:
 * each server metric is one row, and the panel scrolls because a full reply is a
 * couple of hundred of them (#1453).
 */
function MaintenanceResultTable({ report }: { report: Pick<MaintenanceResult, "rows" | "fields"> }) {
  const rows = report.rows ?? [];
  const fields = report.fields ?? [];
  return (
    <div className="rounded-xl border border-hairline bg-panel" data-testid="maintenance-result">
      <div className="p-4 border-b border-hairline">
        <span className="text-xs font-bold text-fg-secondary">Result ({rows.length})</span>
      </div>
      <div className="max-h-[360px] overflow-y-auto">
        <Table>
          <TableHeader>
            <TableRow className="border-hairline hover:bg-transparent">
              {fields.map((field) => (
                <TableHead key={field} className="text-xs text-fg-muted font-bold uppercase">
                  {field.charAt(0).toUpperCase() + field.slice(1)}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => (
              <TableRow
                key={fields.map((field) => String(cellOf(row, field) ?? "")).join("\u001f")}
                className="border-hairline hover:bg-fill"
              >
                {fields.map((field) => (
                  <TableCell key={field} className="font-mono text-xs text-fg-secondary py-2 align-top break-all">
                    {String(cellOf(row, field) ?? "")}
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}

export function OperationsTab() {
  // The id of the connection shown is state (`shownId` below: the operator's pick, or the
  // connection the tab opened on); the list and the selected object are both calculated
  // during render from it. `useAllConnections` is read here, above the
  // hooks that take `selectedConnection` as an argument, because the derivation has
  // to happen before they run.
  const { connections } = useAllConnections();
  // The stored active connection is read once, at mount, and seeds the default.
  const [savedId] = useState(() => storage.getActiveConnectionId());
  // The id of the connection the tab shows, whether the operator picked it or the tab opened on it. It is held while
  // that connection is listed, whatever its type: a later list that names no provider for it draws it as unavailable
  // with the refusal (FND-1), so the tab never moves the maintenance target to another database by itself. Only a
  // connection that leaves the list is replaced, by `defaultConnection`, which skips any whose type names no provider.
  const [shownId, setShownId] = useState<string | null>(null);
  const engineCatalog = useEngineCatalog();
  const selectedConnection = shownConnection(engineCatalog, connections, shownId, savedId);
  // Adjusting state during render, as SavedQueries does for its refresh trigger: the id recorded is the one drawn.
  if (selectedConnection !== null && selectedConnection.id !== shownId) setShownId(selectedConnection.id);
  const selectedRefusal = selectedConnection === null ? null : engineRefusal(engineCatalog, selectedConnection.type);
  // The monitoring panels the connection's engine offers (FND-4), read from its entry in the served catalog: its
  // package's declared panels. Read only for a served engine: the refusal above answers any
  // other. A Sessions or Tables card is drawn only for a panel the engine offers.
  const monitoringOffer =
    selectedConnection !== null && selectedRefusal === null
      ? servedEngine(engineCatalog, selectedConnection.type).client.monitoring
      : null;
  // An engine that offers no panel has nothing for the monitoring read to fetch, and a package whose session offers no
  // panel call refuses the read by name, so the hook below is told not to read the panels. It still holds the
  // connection: the manifest validator and `defineProvider` admit an engine that lists maintenance with no panel, and
  // its whole-database cards run through the hook. Its kill needs no guard here, since the Terminate control is drawn
  // only on the session list, a panel.
  const offersNoPanel =
    monitoringOffer !== null && Object.values(monitoringOffer).every((state) => state === "not-offered");
  // The saved active connection, when the first list names no provider for its type, is not replaced in silence: the
  // notice is decided once, on the first list, and raised by the effect below (FND-1).
  const [savedNotice, setSavedNotice] = useState<UnavailableNotice | null | undefined>(undefined);
  if (savedNotice === undefined && connections.length > 0)
    setSavedNotice(savedConnectionNotice(engineCatalog, connections, savedId));
  const [operationLog, setOperationLog] = useState<OperationLogEntry[]>([]);
  // Each pending confirmation below records the connection shown when it opened (`raisedOn`), and its confirm handler
  // sends nothing when the tab shows another one by then: a held connection that leaves the list is replaced during
  // render with no act of the operator, so the dialog's answer was given about the first (U203).
  const [confirmKill, setConfirmKill] = useState<{ session: ActiveSessionDetails; raisedOn: RaisedOn | null } | null>(
    null,
  );
  const confirmKillReturnFocus = useReturnFocus();
  const [killingPid, setKillingPid] = useState<number | string | null>(null);
  const [actionLoading, setActionLoading] = useState<string | null>(null);
  // A declared card's typed dialog, and the count that keys each opening: the dialog keeps its match and any refusal
  // in its own state, so every opening mounts a fresh one, as the account dialogs do (#1089, section 7.2).
  const [typedDialog, setTypedDialog] = useState<TypedDialogOpening | null>(null);
  const [typedDialogOpenings, setTypedDialogOpenings] = useState(0);
  // A whole-database run waiting for its confirmation (#1438), with the name its card gave it.
  const [confirmGlobal, setConfirmGlobal] = useState<{
    type: MaintenanceOperation;
    name: string;
    raisedOn: RaisedOn | null;
  } | null>(null);
  const confirmGlobalReturnFocus = useReturnFocus();
  // A per-row operation's dialog, keyed per opening the same way (spec 3.11).
  const [entityDialog, setEntityDialog] = useState<(EntityDialogOpening & { raisedOn: RaisedOn | null }) | null>(null);
  const [entityDialogOpenings, setEntityDialogOpenings] = useState(0);
  // A confirmation asks about the connection it was opened on. When the tab draws no sections, with no connection or
  // with one whose type names no provider (FND-1), the dialogs are not drawn either, so each pending confirmation is
  // dropped here, during render as for `shownId`: kept, it would open again over the next connection picked. One still
  // drawn over another connection is refused when it is confirmed (`refusedConfirmation`).
  const drawsSections = selectedConnection !== null && selectedRefusal === null;
  if (
    !drawsSections &&
    (confirmKill !== null || confirmGlobal !== null || typedDialog !== null || entityDialog !== null)
  ) {
    setConfirmKill(null);
    setConfirmGlobal(null);
    setTypedDialog(null);
    setEntityDialog(null);
  }

  /*
    The object an Explorer deep link named (`onOpenMaintenance("tables", object.path)` →
    /admin/operations?path=…&path=…). It seeds the filter and marks the row, so the named
    row is the one the operator lands on (#459).

    The link carries the ADDRESS, one parameter per segment, and it is read back with
    `getAll` - the writer's inverse and nothing else, so no character inside a segment has to
    be escaped by a rule the two could implement differently (#789, Task 35). It used to
    carry `?table=<label>`, and a label is not unique: two containers holding one `customers`
    marked both rows.

    The list this page renders is per schema and per table, so the LAST segment is the row's
    name and the one above it is the container the row declares as `schemaName` - the schema
    on some engines, the database on others. A row is marked only when
    both agree; an address whose container this engine spells differently marks nothing,
    which is the honest answer where the alternative is marking a row the operator did not
    ask for.
  */
  const deepLinkedPath = readObjectPathParam(useSearchParams());
  const deepLinkedTable = deepLinkedPath === null ? null : (deepLinkedPath[deepLinkedPath.length - 1] ?? null);
  const deepLinkedContainer = deepLinkedPath === null ? undefined : deepLinkedPath[deepLinkedPath.length - 2];
  const isDeepLinkedRow = (table: TableStats): boolean =>
    deepLinkedTable !== null &&
    table.tableName === deepLinkedTable &&
    (deepLinkedContainer === undefined || table.schemaName === deepLinkedContainer);

  // Offer only the maintenance the connected provider declares it can perform:
  // /api/db/maintenance rejects everything else with 400, so an ungated control can
  // only produce an error (#282, the twin of the #272 gate on the monitoring Tables
  // tab). Unknown capabilities hide the controls rather than showing them —
  // `metadata` is also null when /api/db/provider-meta fails, and failing open
  // would put the dead buttons back on exactly the connections this gate is for.
  const { metadata, error: metadataError } = useProviderMetadata(selectedConnection);

  // An engine that declares `tablesAreDerivedGroupings`: their rows
  // are key-prefix/namespace groupings, not addressable tables, so a Tables panel
  // there could only ever read "Tables (0)". Both the request and the panel hang
  // off that one capability — the same one TableItem reads — rather than a new
  // flag. An unknown capability counts as addressable: every provider but those
  // two has real tables, and metadata is also null while provider-meta is in
  // flight.
  const rowsAreAddressable = metadata?.capabilities.tablesAreDerivedGroupings !== true;

  // `includeTables` is NOT gated on the flag above, and that is measured rather than an oversight.
  // useMonitoringData fetches once per CONNECTION (its effect depends on [connection, fetchData],
  // and fetchData reads its options through a ref), autoRefresh is off here, so the one request
  // this tab makes is issued once and no later option change can reach it. That request now waits
  // for `metadata` (#1530), so gating it has become possible, and is left to a change of its own.
  // The PANEL below is gated instead: that is where
  // the empty "Tables (0)" a key-value provider used to render actually came from, and rendering
  // is reactive so it settles as soon as the capability arrives.
  const monitoringOptions = useMemo(() => ({ includeTables: true, includeIndexes: false, includeStorage: false }), []);

  // On a server-level connection this panel is one database's (#1530): the one a deep link's path
  // names, until the operator picks another, else the one the studio chose last.
  const {
    catalogs,
    catalog: storedCatalog,
    setCatalog,
    error: catalogsError,
    retry: retryCatalogs,
  } = useCatalogs(selectedConnection, metadata?.capabilities);
  // The database the operator picked, with the connection it was picked on. It is read only while that connection is
  // shown: a held connection that leaves the list is replaced during render, and the replacement reads its own
  // database, never one of the connection before it (U206). Read by id, so no render computes another connection's
  // database, not even one React discards while `shownId` is adjusted.
  const [pickedCatalog, setPickedCatalog] = useState<{ connectionId: string; catalog: string } | null>(null);
  const pickedHere =
    pickedCatalog !== null && pickedCatalog.connectionId === selectedConnection?.id ? pickedCatalog.catalog : undefined;
  const linkedCatalog =
    metadata === null || deepLinkedPath === null ? undefined : catalogOfPath(metadata.capabilities, deepLinkedPath);
  const catalog =
    pickedHere ?? (linkedCatalog !== undefined && catalogs.includes(linkedCatalog) ? linkedCatalog : storedCatalog);
  const chooseCatalog = (connectionId: string, next: string) => {
    setPickedCatalog({ connectionId, catalog: next });
    setCatalog(next);
  };
  // Nothing is read before the database is known, nor while the declaration that says whether
  // there is one is still being read; a failed declaration reads as before.
  const waitingForCatalog =
    selectedConnection !== null &&
    (metadata === null
      ? metadataError === null
      : declaresCatalogSessions(metadata.capabilities) && catalog === undefined);

  const { data, loading, error, refresh, killSession, runMaintenanceOutcome, maintenanceReport, previewMaintenance } =
    useMonitoringData(waitingForCatalog ? null : selectedConnection, monitoringOptions, catalog, !offersNoPanel);
  // Both maintenance surfaces ask ONE question - `maintenanceControl` in
  // src/lib/db/types.ts - so that neither can offer a control the other's engine
  // rejects. `capabilities` may be undefined here (provider-meta in flight, or its
  // request failed), which that helper reads as a denial.
  //
  // The maintenance half comes from the monitoring payload when it carries one (#1387): that is
  // read off the CONNECTED provider, which measured what this server accepts, where provider-meta
  // answers the type id's declaration and so offered an engine's whole set to every
  // wire-compatible server that connects through it.
  const declaredCapabilities = metadata?.capabilities;
  const connectedMaintenance = data?.maintenance;
  const capabilities = useMemo(
    () => withConnectedMaintenance(declaredCapabilities, connectedMaintenance),
    [declaredCapabilities, connectedMaintenance],
  );
  const offers = (type: MaintenanceType, placement: "perEntity" | "global") =>
    maintenanceControl(capabilities, type, placement).offered;
  // A session row's Terminate sends `kill`, which the route refuses wherever it is not declared (#1424).
  const offersTerminate = offersSessionTermination(capabilities);
  // The six analyze/vacuum global ProviderLabels fields were declared, set by
  // seven providers, and read by no component, so every engine rendered
  // one engine's query-planner copy (#427).
  //
  // Which card each provider's wording reaches follows from the gates below, not from
  // the labels: the analyze card renders wherever `analyze` has a whole-database form,
  // so each engine's own analyze wording shows there, while the vacuum card follows
  // `vacuumActionOperation` and now reaches the engines that point that wording at
  // another operation too.
  //
  // The `??` fallbacks stay: `metadata` may carry capabilities without labels.
  const labels = metadata?.labels;
  // The vacuum CARD is the provider's vacuum wording, and four engines point that
  // wording at an operation that is not `vacuum` (`vacuumActionOperation`, #U9). It is
  // the operation - not the label - that decides whether the card renders and what the
  // button sends: gating the card on the literal `vacuum` is what kept those four
  // engines' own words written and never shown, and sending
  // `vacuum` to any of those four is a 400 from /api/db/maintenance.
  const vacuumOperation = labels?.vacuumActionOperation ?? "vacuum";
  const words = entityWords(labels);
  // One card per operation the gate offers globally with a `title`, in declaration order and in the provider's own
  // words (#1089, section 7.2). Keyed on the title, not on "offered globally with no card of its own": that rule
  // would give cards to one engine's optimize and to the global check of four others, and a
  // kill card with no target to every engine on the base default, none of which asked for one.
  const declaredCards = [...new Set(capabilities?.maintenanceOperations ?? [])].flatMap((type): DeclaredCard[] => {
    const control = maintenanceControl(capabilities, type, "global");
    if (!control.offered || control.title === undefined) return [];
    return [
      {
        type,
        label: control.label,
        title: control.title,
        description: control.description,
        typed: control.confirmation === "typed",
      },
    ];
  });
  // A declared operation's card is its only one: the card worded from ProviderLabels that would send it is withheld.
  const declared = new Set(declaredCards.map((card) => card.type));
  const globalAnalyze = !declared.has("analyze") && offers("analyze", "global");
  const globalVacuum = !declared.has(vacuumOperation) && offers(vacuumOperation, "global");
  // Never twice: where the vacuum slot already names `reindex`, this card would send
  // the same operation under a second set of words.
  const globalReindex = vacuumOperation !== "reindex" && !declared.has("reindex") && offers("reindex", "global");
  // What each whole-database card's button says, so the confirmation names the run the way the card did.
  const globalNames: Partial<Record<MaintenanceOperation, string>> = {
    analyze: labels?.analyzeGlobalLabel ?? "Run Analyze",
    reindex: labels?.reindexGlobalLabel ?? "Run Reindex",
    [vacuumOperation]: labels?.vacuumGlobalLabel ?? "Run Vacuum",
    ...Object.fromEntries(declaredCards.map((card) => [card.type, card.label ?? card.title])),
  };
  // Declared cards count: an engine may offer none of the operations the three worded cards send.
  const anyMaintenance = globalAnalyze || globalVacuum || globalReindex || declaredCards.length > 0;
  const drawsTablesCard = rowsAreAddressable && monitoringOffer?.tables === "offered";
  const drawsSessionsCard = monitoringOffer?.activeSessions === "offered";
  // With no maintenance and neither card the page would hold only the connection picker, so it says why. Each claim is
  // read from what decides it: "no maintenance" from known capabilities (`metadata` is null while provider-meta is in
  // flight or has failed, and then nothing is claimed), "no session list" and "no table statistics" from the engine's
  // offer. An engine that offers table statistics whose rows are derived groupings gets its own sentence, because the
  // Tables card is withheld there for that reason and not because the engine offers none.
  const noMaintenanceKnown = metadata !== null && !anyMaintenance && !drawsSessionsCard;
  const nothingOffered = noMaintenanceKnown && monitoringOffer?.tables === "not-offered";
  const derivedTablesOnly = noMaintenanceKnown && monitoringOffer?.tables === "offered" && !rowsAreAddressable;
  // A failed provider-meta read (`metadata` is then null) withholds every maintenance control, so the page names that
  // failure; what the engine's catalog entry says it does not offer still holds, since provider-meta does not answer
  // it.
  const capabilitiesFailed = metadataError !== null;
  const noPanelsOffered = !drawsSessionsCard && monitoringOffer?.tables === "not-offered";

  // The per-row controls, in the provider's own words: the tab's own candidates, then every declared operation outside
  // `MaintenanceType` that runs on one row, in declaration order and under a generic icon (spec 3.11).
  const declaredTableActions: TableAction[] = [
    ...TABLE_ACTIONS.flatMap((action) => {
      const control = maintenanceControl(capabilities, action.type, "perEntity");
      return control.offered ? [{ ...action, label: control.label ?? action.label }] : [];
    }),
    ...declaredEntityOperations(capabilities).map((operation) => ({
      type: operation.type,
      label: operation.label,
      Icon: Wrench,
      hover: "hover:text-brand",
    })),
  ];
  // A read-only connection's provider refuses these as it refuses the whole-database ones, so a row draws none of
  // them: the same rule the Global Operations section follows, read from the same public field (#1418). Offered, each
  // one led to a refusal the route had to make.
  const readOnly = selectedConnection?.readOnly === true;
  const tableActions = readOnly ? [] : declaredTableActions;
  // The section's own line already explains the missing controls wherever it is drawn. An engine whose only
  // operations run on one row (a vector engine's Load and Release) draws no such section, so the rows say it themselves.
  const rowsSayReadOnly = readOnly && !anyMaintenance && declaredTableActions.length > 0;

  const { toast } = useToast();

  // The id makes a second run of this effect, as React's development mode does, replace the notice instead of adding one.
  useEffect(() => {
    if (savedNotice) toast({ ...savedNotice, variant: "destructive", id: "saved-connection-unavailable" });
  }, [savedNotice, toast]);

  // The connection a confirmation opened now is raised on. The confirmation controls are drawn only with the sections,
  // so a connection is shown whenever one opens; the type still allows none, and `confirmationRefusal` answers that.
  const shownRaisedOn = (): RaisedOn | null => (selectedConnection === null ? null : raisedOn(selectedConnection));
  // Why a confirmation raised on `raised` must not run on the connection shown now, or null when it may.
  const refusedConfirmation = (raised: RaisedOn | null): string | null =>
    confirmationRefusal(raised, selectedConnection);

  const handleConnectionChange = (id: string) => {
    const conn = connections.find((c) => c.id === id);
    // A pick of a connection whose type names no provider is refused by name and changes
    // nothing, with the notice the editor raises for the same pick (FND-1).
    const refusal = conn === undefined ? null : engineRefusal(engineCatalog, conn.type);
    if (conn !== undefined && refusal !== null) {
      toast({ ...unavailableConnectionNotice(conn, refusal), variant: "destructive" });
      return;
    }
    if (conn) setShownId(conn.id);
    // A database picked for one connection is not a database of the next. The pick is also read only on its own
    // connection (`pickedHere`), which covers a replacement the operator did not make.
    setPickedCatalog(null);
  };

  const addLogEntry = useCallback(
    (type: string, target: string, result: "success" | "failure", duration: number, error?: string) => {
      setOperationLog((prev) =>
        [
          {
            id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            timestamp: new Date(),
            type,
            target,
            result,
            duration,
            error,
          },
          ...prev,
        ].slice(0, 50),
      );
    },
    [],
  );

  // Same reason as TablesTab: `table.schemaName` is the namespace for every engine, and the
  // row keys on it already. The log entry keeps naming the table alone, since that is what an
  // operator reads back (#772).
  //
  // Answers the reason a run was refused for, or null once it was sent: the per-row dialog shows it in place of
  // closing, and the log entry carries it, so a refusal is read where the operator is looking (#1418).
  const runMaintenanceNow = async (
    type: MaintenanceOperation,
    target?: string,
    container?: string,
  ): Promise<string | null> => {
    const actionId = `${type}-${target || "global"}`;
    setActionLoading(actionId);
    const start = Date.now();
    try {
      const outcome = await runMaintenanceOutcome(type, target, container);
      const duration = Date.now() - start;
      addLogEntry(
        type.toUpperCase(),
        target || "all",
        outcome.success ? "success" : "failure",
        duration,
        outcome.error,
      );
      return outcome.success ? null : (outcome.error ?? `${type} failed`);
    } catch {
      const duration = Date.now() - start;
      addLogEntry(type.toUpperCase(), target || "all", "failure", duration);
      return `${type} failed`;
    } finally {
      setActionLoading(null);
    }
  };

  // The handler every maintenance control on this tab calls (#1089, section 7.2). A declared card whose spec asks
  // for a typed confirmation opens the typed dialog here instead, and the dialog sends the operation only once the
  // connection's name matches. Every other whole-database call opens the plain confirmation (#1438). A per-row call
  // whose spec asks for the row's own name or for a preview opens the per-row dialog instead (spec 3.11); every other
  // per-row call sends with one click, as before.
  const handleRunMaintenance = async (type: MaintenanceOperation, target?: string, container?: string) => {
    const typedCard = target === undefined ? declaredCards.find((card) => card.type === type && card.typed) : undefined;
    if (typedCard !== undefined) {
      setTypedDialog({ card: typedCard, open: true, key: typedDialogOpenings, raisedOn: shownRaisedOn() });
      setTypedDialogOpenings(typedDialogOpenings + 1);
      return;
    }
    // A whole-database run asks first (#1438). The cards warn that these operations are
    // resource-intensive, and on one engine "Run Reindex" is REINDEX DATABASE, which locks every
    // table; terminating one session already asked, and these sent on the first click.
    if (target === undefined) {
      setConfirmGlobal({ type, name: globalNames[type] ?? type.toUpperCase(), raisedOn: shownRaisedOn() });
      return;
    }
    const entity = entityRequest(capabilities, type, target, container);
    if (entity !== null) {
      setEntityDialog({ request: entity, open: true, key: entityDialogOpenings, raisedOn: shownRaisedOn() });
      setEntityDialogOpenings(entityDialogOpenings + 1);
      return;
    }
    await runMaintenanceNow(type, target, container);
  };

  // A plain confirmation closes on its own button, so a refusal is said in a notification, and the Operation Log
  // records nothing, since nothing was sent.
  const raiseRefusal = (refusal: string) => {
    toast({ title: CONFIRMATION_REFUSED_TITLE, description: refusal, variant: "destructive" });
  };

  // The whole-database confirmation's own button (#1438): the run it was opened for, once, and only on the connection
  // it was opened on.
  const handleConfirmGlobal = async () => {
    if (!confirmGlobal) return;
    setConfirmGlobal(null);
    const refusal = refusedConfirmation(confirmGlobal.raisedOn);
    if (refusal !== null) {
      raiseRefusal(refusal);
      return;
    }
    await runMaintenanceNow(confirmGlobal.type);
  };

  const handleKillClick = (session: ActiveSessionDetails) => {
    setConfirmKill({ session, raisedOn: shownRaisedOn() });
  };

  const handleConfirmKill = async () => {
    if (!confirmKill) return;
    const { session } = confirmKill;
    setConfirmKill(null);
    const refusal = refusedConfirmation(confirmKill.raisedOn);
    if (refusal !== null) {
      raiseRefusal(refusal);
      return;
    }
    setKillingPid(session.pid);
    const start = Date.now();
    const success = await killSession(session.pid);
    const duration = Date.now() - start;
    addLogEntry("KILL", `PID:${session.pid}`, success ? "success" : "failure", duration);
    setKillingPid(null);
  };

  const sessions = data?.activeSessions ?? [];
  const tables = data?.tables ?? [];

  // A panel whose read failed is absent from the payload with its own message under
  // `errors`, and that is a different fact from an empty answer: rendering it as data
  // would claim a measurement the engine refused to make. The whole-dashboard error state
  // is not right either - the other panels answered - so this panel alone carries the
  // engine's own sentence. See MonitoringData in src/lib/db/types.ts.
  const sessionsUnavailable = data?.activeSessions === undefined ? data?.errors?.activeSessions : undefined;
  const tablesUnavailable = data?.tables === undefined ? data?.errors?.tables : undefined;
  const [tableSearch, setTableSearch] = useState(deepLinkedTable ?? "");
  const filteredTables = tables.filter((t) => t.tableName.toLowerCase().includes(tableSearch.toLowerCase()));
  // #1412. A deep link to an object the statistics rows do not contain, on a provider that
  // declares the operation per object, is offered as its own row. The measured rows stay
  // what the filter matched; the addressed row is not one of them.
  const addressedRow = addressedMaintenanceRow(capabilities, deepLinkedPath, tables, tableSearch);
  const visibleTables: OperationsTableRow[] = addressedRow ? [addressedRow, ...filteredTables] : filteredTables;

  // U22. Both halves have to be true for the dead end: the engine declares a control
  // that takes ONE table, and this page has no row to offer it on. Which absence it is
  // decides what the note may say:
  //  - the deep link named a table and no row here matches it, so the name can be stated;
  //  - or the read was refused / the engine published no statistics while its own
  //    overview counts tables - the same reading `TablesTab` uses - and no name is known.
  // A database that genuinely holds no tables is neither: there is nothing to maintain
  // and nothing to explain. An empty list the operator's OWN filter produced is neither
  // either, which is why the deep-link arm requires the filter to still hold the param.
  const deepLinkRowMissing =
    deepLinkedTable !== null &&
    deepLinkedTable !== "" &&
    tableSearch === deepLinkedTable &&
    filteredTables.length === 0;
  const tableStatsAbsent =
    tablesUnavailable !== undefined || (tables.length === 0 && (data?.overview?.tableCount ?? 0) > 0);

  // What the rows are, when the provider says they are only part of the database (#1085 6.2), read
  // the way the monitoring `TablesTab` reads it. A metrics engine's list is the metrics with the most head
  // series, so "Tables (50)" read as the database's own count, and a filter for a metric outside the
  // list said no table was found. Only over a list that is there: a refused read, or an empty list
  // beside a counted overview, has nothing to scope and keeps the rendering below.
  const listScope = tableStatsAbsent ? undefined : labels?.tableStatsCaption;
  const listNoun = listScope === undefined ? words.title : "Listed";
  const maintenanceUnreachable =
    tableActions.length > 0 && visibleTables.length === 0 && (deepLinkRowMissing || tableStatsAbsent);

  const activeCount = sessionActivityFigure(sessions, "active", sessionsUnavailable !== undefined);
  const idleCount = sessionActivityFigure(sessions, "idle", sessionsUnavailable !== undefined);
  const idleInTxCount = sessionActivityFigure(sessions, "idle-in-transaction", sessionsUnavailable !== undefined);
  const waitingCount = sessionActivityFigure(sessions, "waiting", sessionsUnavailable !== undefined);
  const highlighted = (figure: string): boolean => {
    const count = Number(figure);
    return Number.isFinite(count) && count > 0;
  };

  const getStateBadge = (state: string) => {
    switch (state) {
      case "active":
        return (
          <Badge className="bg-hue-green-tint/10 text-hue-green border border-hue-green-tint/20 text-[0.625rem]">
            Active
          </Badge>
        );
      case "idle":
        return (
          <Badge variant="secondary" className="text-[0.625rem]">
            Idle
          </Badge>
        );
      case "idle in transaction":
        return (
          <Badge className="bg-hue-yellow-tint/10 text-hue-yellow border border-hue-yellow-tint/20 text-[0.625rem]">
            Idle TX
          </Badge>
        );
      case "idle in transaction (aborted)":
        return (
          <Badge className="bg-hue-red-tint/10 text-hue-red border border-hue-red-tint/20 text-[0.625rem]">Abort</Badge>
        );
      default:
        return (
          <Badge variant="outline" className="text-[0.625rem]">
            {state}
          </Badge>
        );
    }
  };

  // The connection picker, drawn above the sections, and alone above the states that draw no section: no connection can
  // be selected, or the one shown names no provider. Refresh and the database select act on a connection that can be
  // read, so they are drawn only with the sections.
  const connectionPicker = (
    <Select value={selectedConnection?.id || ""} onValueChange={handleConnectionChange}>
      <SelectTrigger className="w-full sm:w-[280px] bg-panel dark:bg-panel border-hairline-strong text-fg-secondary">
        <SelectValue placeholder="Select connection">
          {selectedConnection && (
            <div className="flex items-center gap-2">
              <Database className="h-4 w-4 flex-shrink-0" />
              <span className="truncate">{selectedConnection.name}</span>
              <ConnectionTypeLabel type={selectedConnection.type} className="text-fg-muted hidden sm:inline" />
            </div>
          )}
        </SelectValue>
      </SelectTrigger>
      <SelectContent>
        {connections.map((conn) => (
          <SelectItem key={conn.id} value={conn.id}>
            <div className="flex items-center gap-2">
              <Database className="h-4 w-4" />
              <span>{conn.name}</span>
              <ConnectionTypeLabel type={conn.type} />
            </div>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );

  if (connections.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center p-12 text-center">
        <Database className="h-12 w-12 text-fg-faint mb-4" />
        <h3 className="text-lg font-semibold text-fg-secondary mb-2">No Database Connections</h3>
        <p className="text-fg-muted text-sm">Please add a database connection from the editor first.</p>
      </div>
    );
  }

  // Connections are listed, and a provider can open none of them (FND-1): the picker lists them as unavailable, and no
  // section is drawn for a connection that was never read.
  if (selectedConnection === null) {
    return (
      <div className="space-y-6">
        <div className="flex items-center">{connectionPicker}</div>
        <div className="flex flex-col items-center justify-center p-12 text-center">
          <Database className="h-12 w-12 text-fg-faint mb-4" />
          <h3 className="text-lg font-semibold text-fg-secondary mb-2">No Connection Selected</h3>
          <p className="text-fg-muted text-sm">No listed connection can be opened in this Studio.</p>
        </div>
      </div>
    );
  }

  // The connection shown names no provider since a later list (FND-1): its refusal is drawn in place of the sections,
  // so no data read before it, and no action, is offered for it.
  if (selectedRefusal !== null) {
    return (
      <div className="space-y-6">
        <div className="flex items-center">{connectionPicker}</div>
        <div className="flex flex-col items-center justify-center p-12 text-center">
          <Database className="h-12 w-12 text-fg-faint mb-4" />
          <h3 className="text-lg font-semibold text-fg-secondary mb-2">
            {selectedRefusal.reason === "not-in-use" ? ENGINE_NOT_IN_USE_TITLE : "Connection Unavailable"}
          </h3>
          <p className="text-fg-muted text-sm">{selectedRefusal.sentence}</p>
        </div>
      </div>
    );
  }

  // Built here, where a connection is shown, so a database picked is recorded with the connection it was picked on.
  const connectionSelector = (
    <div className="flex items-center justify-between">
      {connectionPicker}
      <CatalogSelect
        catalogs={catalogs}
        value={catalog}
        onChange={(next) => chooseCatalog(selectedConnection.id, next)}
        className="h-9 w-full sm:w-[220px] ml-2 bg-panel dark:bg-panel border-hairline-strong text-fg-secondary"
      />
      <Button
        variant="ghost"
        size="sm"
        className="h-8 text-fg-muted hover:text-fg-secondary"
        // A refused database list holds every read, so Refresh lists the databases again (#1530).
        onClick={catalogsError === null ? refresh : retryCatalogs}
        disabled={loading}
      >
        <RefreshCw className={`w-3.5 h-3.5 mr-1.5 ${loading ? "animate-spin" : ""}`} />
        Refresh
      </Button>
    </div>
  );

  return (
    <div className="space-y-6">
      {/* Connection Selector */}
      {connectionSelector}

      {(catalogsError ?? error) && !data && (
        <div className="rounded-xl border border-danger-tint/20 bg-danger-tint/5 p-4 text-danger text-sm">
          {catalogsError ?? error}
        </div>
      )}

      {/* Global Operations — hidden entirely where not one operation has a
          whole-database form. Where every operation needs a keyspace, this
          section is absent rather than three cards that answer "requires a
          target" (#496). */}
      {anyMaintenance && selectedConnection?.readOnly !== true && (
        <div>
          <GlobalOperationsHeading />
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
            {/* Analyze */}
            {globalAnalyze && (
              <div className="p-4 rounded-xl border border-hairline bg-fill-subtle hover:bg-fill transition-colors">
                <div className="flex items-start justify-between mb-3">
                  <div className="w-8 h-8 rounded-lg bg-hue-yellow-tint/10 border border-hue-yellow-tint/20 flex items-center justify-center">
                    <Zap className="w-4 h-4 text-hue-yellow" />
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-7 text-xs border-hairline-strong dark:border-hairline-strong hover:bg-hue-yellow-tint/10 dark:hover:bg-hue-yellow-tint/10 hover:text-hue-yellow"
                    onClick={() => handleRunMaintenance("analyze")}
                    disabled={!!actionLoading || !selectedConnection}
                  >
                    {actionLoading === "analyze-global" ? <RefreshCw className="w-3 h-3 animate-spin mr-1" /> : null}
                    {globalNames.analyze}
                  </Button>
                </div>
                <h4 className="text-sm font-bold text-fg mb-1">{labels?.analyzeGlobalTitle ?? "Update Statistics"}</h4>
                <p className="text-xs text-fg-muted leading-relaxed">
                  {labels?.analyzeGlobalDesc ?? "Updates query planner statistics for all tables."}
                </p>
              </div>
            )}

            {/* Vacuum */}
            {globalVacuum && (
              <div className="p-4 rounded-xl border border-hairline bg-fill-subtle hover:bg-fill transition-colors">
                <div className="flex items-start justify-between mb-3">
                  <div className="w-8 h-8 rounded-lg bg-hue-blue-tint/10 border border-hue-blue-tint/20 flex items-center justify-center">
                    <HardDrive className="w-4 h-4 text-hue-blue" />
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-7 text-xs border-hairline-strong dark:border-hairline-strong hover:bg-hue-blue-tint/10 dark:hover:bg-hue-blue-tint/10 hover:text-hue-blue"
                    onClick={() => handleRunMaintenance(vacuumOperation)}
                    disabled={!!actionLoading || !selectedConnection}
                  >
                    {actionLoading === `${vacuumOperation}-global` ? (
                      <RefreshCw className="w-3 h-3 animate-spin mr-1" />
                    ) : null}
                    {globalNames[vacuumOperation]}
                  </Button>
                </div>
                <h4 className="text-sm font-bold text-fg mb-1">{labels?.vacuumGlobalTitle ?? "Reclaim Space"}</h4>
                <p className="text-xs text-fg-muted leading-relaxed">
                  {labels?.vacuumGlobalDesc ?? "Removes dead rows and returns space to the OS."}
                </p>
              </div>
            )}

            {/* Reindex — the triad is OPTIONAL on ProviderLabels (only the three
                providers that declare the `reindex` operation set it), so the
                hardcoded strings below stay as the fallback (#464). Withheld where the
                vacuum slot above already names `reindex`: one operation, two sets of
                words, is a second card that does the same thing (#496). */}
            {globalReindex && (
              <div className="p-4 rounded-xl border border-hairline bg-fill-subtle hover:bg-fill transition-colors">
                <div className="flex items-start justify-between mb-3">
                  <div className="w-8 h-8 rounded-lg bg-hue-purple-tint/10 border border-hue-purple-tint/20 flex items-center justify-center">
                    <RefreshCw className="w-4 h-4 text-hue-purple" />
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-7 text-xs border-hairline-strong dark:border-hairline-strong hover:bg-hue-purple-tint/10 dark:hover:bg-hue-purple-tint/10 hover:text-hue-purple"
                    onClick={() => handleRunMaintenance("reindex")}
                    disabled={!!actionLoading || !selectedConnection}
                  >
                    {actionLoading === "reindex-global" ? <RefreshCw className="w-3 h-3 animate-spin mr-1" /> : null}
                    {globalNames.reindex}
                  </Button>
                </div>
                <h4 className="text-sm font-bold text-fg mb-1">{labels?.reindexGlobalTitle ?? "Rebuild Indexes"}</h4>
                <p className="text-xs text-fg-muted leading-relaxed">
                  {labels?.reindexGlobalDesc ?? "Reconstructs all indexes in the database."}
                </p>
              </div>
            )}

            {/* The provider's own cards (#1089, section 7.2), one per operation it declares a title for, in its order. */}
            {declaredCards.map((card) => (
              <div
                key={card.type}
                className="p-4 rounded-xl border border-hairline bg-fill-subtle hover:bg-fill transition-colors"
              >
                <div className="flex items-start justify-between mb-3">
                  <div className="w-8 h-8 rounded-lg bg-brand-tint/10 border border-brand-tint/20 flex items-center justify-center">
                    <Wrench className="w-4 h-4 text-brand" />
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-7 text-xs border-hairline-strong dark:border-hairline-strong hover:bg-brand-tint/10 dark:hover:bg-brand-tint/10 hover:text-brand"
                    onClick={() => handleRunMaintenance(card.type)}
                    disabled={!!actionLoading || !selectedConnection}
                  >
                    {actionLoading === `${card.type}-global` ? (
                      <RefreshCw className="w-3 h-3 animate-spin mr-1" />
                    ) : null}
                    {card.label}
                  </Button>
                </div>
                <h4 className="text-sm font-bold text-fg mb-1">{card.title}</h4>
                <p className="text-xs text-fg-muted leading-relaxed">{card.description}</p>
              </div>
            ))}

            {/* Warning Card */}
            <div className="p-4 rounded-xl border border-danger-tint/10 bg-danger-tint/5 flex flex-col justify-center">
              <div className="flex items-center gap-2 text-danger mb-2">
                <ShieldAlert className="w-4 h-4" />
                <span className="text-xs font-bold uppercase tracking-wider">Warning</span>
              </div>
              <p className="text-xs text-danger/70 leading-relaxed italic">
                These operations can be resource-intensive. Avoid running them during peak traffic hours.
              </p>
            </div>
          </div>
        </div>
      )}

      {/* A read-only connection's provider refuses every maintenance operation (#1089), so the section
          says so in one line in place of every card it would draw. Read from the public field, with no
          type branch. */}
      {anyMaintenance && selectedConnection?.readOnly === true && (
        <div data-testid="operations-read-only">
          <GlobalOperationsHeading />
          <p className="text-xs text-fg-muted leading-relaxed">{READ_ONLY_MAINTENANCE}</p>
        </div>
      )}

      {maintenanceReport && <MaintenanceResultTable report={maintenanceReport} />}

      {nothingOffered && (
        <p className="text-sm text-fg-muted" data-testid="operations-nothing-offered">
          This engine offers no maintenance, no session list and no table statistics in LibreDB Studio.
        </p>
      )}

      {capabilitiesFailed && (
        <div className="text-sm text-fg-muted" data-testid="operations-capabilities-unavailable">
          <p>Maintenance is withheld because this engine&apos;s capabilities could not be read.</p>
          <p className="text-xs break-words" data-testid="operations-capabilities-unavailable-message">
            {metadataError}
          </p>
        </div>
      )}

      {capabilitiesFailed && noPanelsOffered && (
        <p className="text-sm text-fg-muted" data-testid="operations-no-panels-offered">
          This engine offers no session list and no table statistics in LibreDB Studio.
        </p>
      )}

      {derivedTablesOnly && (
        <p className="text-sm text-fg-muted" data-testid="operations-derived-tables-only">
          This engine offers no maintenance and no session list in LibreDB Studio. Its table statistics group keys
          rather than name tables, so they are drawn on the Monitoring dashboard&apos;s {words.title} tab and not here.
        </p>
      )}

      {/* Tables + Sessions Split */}
      {(drawsTablesCard || drawsSessionsCard) && (
        <div className="grid gap-6 md:grid-cols-2">
          {/* Table Operations: absent where the provider's rows are derived groupings, or the engine offers no table
            statistics */}
          {drawsTablesCard && (
            <div className="rounded-xl border border-hairline bg-panel">
              <div className="p-4 border-b border-hairline flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Table2 className="w-4 h-4 text-brand" />
                  <span className="text-xs font-bold text-fg-secondary">
                    {tablesUnavailable ? words.title : `${listNoun} (${tables.length})`}
                  </span>
                </div>
                <Input
                  placeholder="Filter..."
                  value={tableSearch}
                  onChange={(e) => setTableSearch(e.target.value)}
                  className="w-[140px] h-7 text-xs bg-raised dark:bg-raised border-hairline-strong"
                />
              </div>
              {/* Outside the scrolling list, so it heads every row however far the list is scrolled. */}
              {listScope !== undefined && (
                <p
                  className="px-4 py-2 border-b border-hairline text-xs text-fg-muted"
                  data-testid="operations-tables-list-scope"
                >
                  {listScope}
                </p>
              )}
              <div className="max-h-[350px] overflow-y-auto">
                {loading && tables.length === 0 ? (
                  <div className="p-4 space-y-2">
                    {[...Array(5)].map((_, i) => (
                      <Skeleton key={i} className="h-10 w-full bg-overlay" />
                    ))}
                  </div>
                ) : visibleTables.length === 0 ? (
                  <div className="p-8 text-center text-fg-subtle text-sm" data-testid="operations-tables-empty">
                    {/* A filter that matched none of a partial list saw only the listed rows, and a
                      table outside them may match, so it must not say no table was found. */}
                    {tablesUnavailable ??
                      (listScope !== undefined && tables.length > 0
                        ? `No listed ${words.entity} matches the filter.`
                        : `No ${words.entities} found.`)}
                  </div>
                ) : (
                  <div className="divide-y divide-hairline">
                    {visibleTables.map((table) => (
                      <div
                        key={`${table.schemaName}.${table.tableName}`}
                        data-selected={isDeepLinkedRow(table) ? "true" : undefined}
                        className={`group flex items-center justify-between px-4 py-2 hover:bg-fill transition-colors ${
                          isDeepLinkedRow(table) ? "bg-fill" : ""
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="flex items-baseline min-w-0 text-sm font-medium text-fg-secondary">
                            {/* A row with no schema (a metric, a search index) prints its bare name. */}
                            {table.schemaName !== "" && (
                              <>
                                <span className="shrink-0 text-fg-muted">{table.schemaName}</span>
                                <span className="shrink-0 text-fg-subtle">.</span>
                              </>
                            )}
                            <span className="truncate max-w-[160px]">{table.tableName}</span>
                          </div>
                          <div className="flex items-center gap-2 text-xs text-fg-muted">
                            {table.addressed ? (
                              <span data-testid="operations-addressed-unmeasured">Not measured</span>
                            ) : (
                              <>
                                {/* Dropped whole, separator included, where the catalog published no
                                  estimate - a NULL `reltuples` (#1540). */}
                                {table.rowCount !== undefined && (
                                  <>
                                    <span className="font-mono">
                                      {table.rowCount.toLocaleString()} {words.rows}
                                    </span>
                                    <span>-</span>
                                  </>
                                )}
                                <span className="font-mono">{table.tableSize}</span>
                                {(table.bloatRatio ?? 0) > 10 && (
                                  <Badge
                                    variant="outline"
                                    className="text-[0.625rem] text-hue-yellow border-hue-yellow-tint/20 h-4"
                                  >
                                    {(table.bloatRatio ?? 0).toFixed(0)}% bloat
                                  </Badge>
                                )}
                              </>
                            )}
                          </div>
                        </div>
                        <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity">
                          {tableActions.map(({ type, label, Icon, hover }) => (
                            <Button
                              key={type}
                              size="icon"
                              variant="ghost"
                              className={`w-7 h-7 text-fg-muted ${hover}`}
                              title={label}
                              onClick={() => handleRunMaintenance(type, table.tableName, table.schemaName)}
                              disabled={!!actionLoading}
                            >
                              {actionLoading === `${type}-${table.tableName}` ? (
                                <LoaderCircle className="w-3 h-3 animate-spin" />
                              ) : (
                                <Icon className="w-3 h-3" />
                              )}
                            </Button>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
              {rowsSayReadOnly && (
                <p className="px-4 pb-4 text-xs text-fg-muted leading-relaxed" data-testid="operations-rows-read-only">
                  {READ_ONLY_MAINTENANCE}
                </p>
              )}
              {maintenanceUnreachable && (
                <TableMaintenanceUnreachableNote
                  actions={tableActions.map((a) => a.label)}
                  missingTable={deepLinkRowMissing ? deepLinkedTable : null}
                  entity={words.entity}
                />
              )}
            </div>
          )}

          {/* Session Manager: absent where the engine offers no session list */}
          {drawsSessionsCard && (
            <div className="rounded-xl border border-hairline bg-panel">
              <div className="p-4 border-b border-hairline">
                <div className="flex items-center gap-2 mb-3">
                  <Users className="w-4 h-4 text-hue-green" />
                  <span className="text-xs font-bold text-fg-secondary">
                    {sessionsUnavailable ? "Sessions" : `Sessions (${sessions.length})`}
                  </span>
                </div>
                <div className="grid grid-cols-4 gap-2">
                  <div className="rounded-lg bg-fill p-2 text-center">
                    <div
                      className="text-lg font-bold text-fg tabular-nums"
                      data-testid="operations-session-stat-active"
                    >
                      {activeCount}
                    </div>
                    <div className="text-[0.625rem] text-fg-muted uppercase font-bold">Active</div>
                  </div>
                  <div className="rounded-lg bg-fill p-2 text-center">
                    <div className="text-lg font-bold text-fg tabular-nums" data-testid="operations-session-stat-idle">
                      {idleCount}
                    </div>
                    <div className="text-[0.625rem] text-fg-muted uppercase font-bold">Idle</div>
                  </div>
                  <div className="rounded-lg bg-fill p-2 text-center">
                    <div
                      className={`text-lg font-bold tabular-nums ${highlighted(idleInTxCount) ? "text-hue-yellow" : "text-fg"}`}
                      data-testid="operations-session-stat-in-tx"
                    >
                      {idleInTxCount}
                    </div>
                    <div className="text-[0.625rem] text-fg-muted uppercase font-bold">In TX</div>
                  </div>
                  <div className="rounded-lg bg-fill p-2 text-center">
                    <div
                      className={`text-lg font-bold tabular-nums ${highlighted(waitingCount) ? "text-hue-orange" : "text-fg"}`}
                      data-testid="operations-session-stat-wait"
                    >
                      {waitingCount}
                    </div>
                    <div className="text-[0.625rem] text-fg-muted uppercase font-bold">Wait</div>
                  </div>
                </div>
              </div>
              <div className="max-h-[280px] overflow-y-auto">
                {loading && sessions.length === 0 ? (
                  <div className="p-4 space-y-2">
                    {[...Array(4)].map((_, i) => (
                      <Skeleton key={i} className="h-10 w-full bg-overlay" />
                    ))}
                  </div>
                ) : sessions.length === 0 ? (
                  <div className="p-8 text-center text-fg-subtle text-sm" data-testid="operations-sessions-empty">
                    {/* The order is deliberate: `sessionsUnavailable` is set only when the
                    READ failed, while `sessionsEmptyState` says what an empty answer of
                    the engine's offered list means. */}
                    {sessionsUnavailable ?? labels?.sessionsEmptyState ?? "No active sessions found."}
                  </div>
                ) : (
                  <Table>
                    <TableHeader>
                      <TableRow className="border-hairline hover:bg-transparent">
                        <TableHead className="text-xs text-fg-muted font-bold uppercase w-[60px]">PID</TableHead>
                        <TableHead className="text-xs text-fg-muted font-bold uppercase">User</TableHead>
                        <TableHead className="text-xs text-fg-muted font-bold uppercase">State</TableHead>
                        <TableHead className="text-xs text-fg-muted font-bold uppercase hidden md:table-cell">
                          Query
                        </TableHead>
                        <TableHead className="text-xs text-fg-muted font-bold uppercase">Time</TableHead>
                        <TableHead className="text-right text-xs text-fg-muted font-bold uppercase w-10">Act</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {sessions.map((session) => (
                        <Fragment key={session.pid}>
                          <TableRow
                            className={cn("group border-hairline hover:bg-fill", session.sender && "border-b-0")}
                          >
                            <TableCell className="font-mono text-xs text-fg-tertiary py-2">{session.pid}</TableCell>
                            <TableCell className="py-2">
                              <span className="text-xs text-fg-secondary truncate max-w-[80px] block">
                                {session.user}
                              </span>
                            </TableCell>
                            <TableCell className="py-2">{getStateBadge(session.state)}</TableCell>
                            <TableCell className="font-mono text-xs text-fg-muted hidden md:table-cell py-2">
                              <TooltipProvider>
                                <Tooltip>
                                  <TooltipTrigger asChild>
                                    <div className="max-w-[120px] truncate cursor-help">{session.query || "-"}</div>
                                  </TooltipTrigger>
                                  <TooltipContent side="bottom" className="max-w-lg">
                                    <pre className="text-xs whitespace-pre-wrap">{session.query || "No query"}</pre>
                                  </TooltipContent>
                                </Tooltip>
                              </TooltipProvider>
                            </TableCell>
                            <TableCell className="py-2">
                              <Badge
                                variant={
                                  session.durationMs > 60000
                                    ? "destructive"
                                    : session.durationMs > 10000
                                      ? "outline"
                                      : "secondary"
                                }
                                className="text-[0.625rem]"
                              >
                                {session.duration}
                              </Badge>
                            </TableCell>
                            <TableCell className="text-right py-2">
                              {offersTerminate && session.terminable !== false && (
                                <Button
                                  variant="ghost"
                                  size="icon"
                                  className="h-6 w-6 text-fg-subtle hover:text-danger hover:bg-danger-tint/10 dark:hover:bg-danger-tint/10 opacity-0 group-hover:opacity-100 transition-all"
                                  onClick={() => handleKillClick(session)}
                                  aria-label={`Terminate session ${session.pid}`}
                                  disabled={killingPid === session.pid}
                                >
                                  {killingPid === session.pid ? (
                                    <LoaderCircle className="h-3 w-3 animate-spin" />
                                  ) : (
                                    <Skull className="h-3 w-3" />
                                  )}
                                </Button>
                              )}
                            </TableCell>
                          </TableRow>
                          {session.sender && (
                            <TableRow className="border-hairline hover:bg-fill">
                              <TableCell colSpan={6} className="max-w-0 pt-0 pb-2">
                                <SessionSenderLine session={session} />
                              </TableCell>
                            </TableRow>
                          )}
                        </Fragment>
                      ))}
                    </TableBody>
                  </Table>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Operation Log */}
      {operationLog.length > 0 && (
        <div className="rounded-xl border border-hairline bg-panel">
          <div className="p-4 border-b border-hairline flex items-center gap-2">
            <Clock className="w-4 h-4 text-fg-muted" />
            <span className="text-xs font-bold text-fg-secondary">Operation Log (this session)</span>
          </div>
          <div className="max-h-[200px] overflow-y-auto divide-y divide-hairline">
            {operationLog.map((entry) => (
              <div key={entry.id} className="flex items-center gap-3 px-4 py-2 text-xs hover:bg-fill transition-colors">
                <span className="text-fg-subtle font-mono text-xs w-[50px] shrink-0">
                  {entry.timestamp.toLocaleTimeString([], {
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
                </span>
                <Badge
                  variant="outline"
                  className="text-[0.625rem] font-bold w-[70px] justify-center shrink-0 border-hairline-strong"
                >
                  {entry.type}
                </Badge>
                <span className="text-fg-tertiary font-mono truncate">{entry.target}</span>
                {entry.error !== undefined && (
                  <span className="text-danger truncate" title={entry.error} data-testid="operation-log-error">
                    {entry.error}
                  </span>
                )}
                <div className="ml-auto flex items-center gap-2 shrink-0">
                  {entry.result === "success" ? (
                    <CircleCheck className="w-3 h-3 text-success" />
                  ) : (
                    <CircleX className="w-3 h-3 text-danger" />
                  )}
                  <span className="text-fg-subtle font-mono text-xs">{entry.duration}ms</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Kill Session Confirmation Dialog */}
      <AlertDialog open={!!confirmKill} onOpenChange={() => setConfirmKill(null)}>
        <AlertDialogContent className="bg-surface border-hairline-strong" {...confirmKillReturnFocus}>
          <AlertDialogHeader>
            <AlertDialogTitle className="text-fg">Terminate Session?</AlertDialogTitle>
            <AlertDialogDescription className="text-fg-tertiary">
              Are you sure you want to terminate session{" "}
              <span className="font-mono font-bold text-fg">{confirmKill?.session.pid}</span>
              ?
              <br />
              <br />
              User: <span className="font-medium text-fg-secondary">{confirmKill?.session.user}</span>
              <br />
              State: <span className="font-medium text-fg-secondary">{confirmKill?.session.state}</span>
              <SessionSenderNotice session={confirmKill?.session} valueClassName="font-medium text-fg-secondary" />
              <br />
              <br />
              This action will forcefully end the connection and may cause data loss if the session has uncommitted
              transactions.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="border-hairline-strong dark:border-hairline-strong text-fg-tertiary">
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={handleConfirmKill}
              className="bg-danger-solid text-white hover:bg-danger-solid-hover"
            >
              Terminate
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* A whole-database run's confirmation (#1438): the operation, and the connection and database it was opened on,
          as the Terminate dialog above names the session it will end. */}
      <AlertDialog open={!!confirmGlobal} onOpenChange={() => setConfirmGlobal(null)}>
        <AlertDialogContent className="bg-surface border-hairline-strong" {...confirmGlobalReturnFocus}>
          <AlertDialogHeader>
            <AlertDialogTitle className="text-fg">{confirmGlobal?.name}?</AlertDialogTitle>
            <AlertDialogDescription className="text-fg-tertiary">
              This runs <span className="font-mono font-bold text-fg">{confirmGlobal?.type.toUpperCase()}</span> over
              the whole database.
              <br />
              <br />
              Connection: <span className="font-medium text-fg-secondary">{confirmGlobal?.raisedOn?.name}</span>
              {confirmGlobal?.raisedOn?.database ? (
                <>
                  <br />
                  Database: <span className="font-medium text-fg-secondary">{confirmGlobal.raisedOn.database}</span>
                </>
              ) : null}
              <br />
              <br />
              These operations can be resource-intensive. Avoid running them during peak traffic hours.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="border-hairline-strong dark:border-hairline-strong text-fg-tertiary">
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction onClick={handleConfirmGlobal}>{confirmGlobal?.name}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* A declared card's typed confirmation (#1089, section 7.2): the name of the connection it was opened on, typed
          exactly. A refusal is shown in the dialog, as every other refusal it answers. */}
      {typedDialog && (
        <TypedConfirmDialog
          key={typedDialog.key}
          open={typedDialog.open}
          onOpenChange={(open) => !open && setTypedDialog(closedDialog)}
          title={typedDialog.card.title}
          description={typedDialog.card.description}
          expected={typedDialog.raisedOn?.name ?? ""}
          match="exact"
          unavailable={typedDialog.raisedOn?.name ? undefined : UNNAMED_CONNECTION}
          confirmLabel={typedDialog.card.title}
          destructive
          onConfirm={async () => {
            const refusal = refusedConfirmation(typedDialog.raisedOn);
            if (refusal !== null) return refusal;
            // The outcome is the notification and the operation log, as for every other control on this tab, so
            // the dialog closes once the request has answered, whatever it answered.
            await runMaintenanceNow(typedDialog.card.type);
            return null;
          }}
        />
      )}

      {/* A per-row operation's typed target or preview (spec 3.11): the row's own name, typed exactly, and the
          provider's preview before the confirm button where the spec asks for one. */}
      {entityDialog && (
        <MaintenanceEntityDialog
          key={entityDialog.key}
          open={entityDialog.open}
          onOpenChange={(open) => !open && setEntityDialog(closedEntityDialog)}
          request={entityDialog.request}
          loadPreview={previewMaintenance}
          onConfirm={async () => {
            // A confirmation raised on another connection is refused in the dialog, which stays open on the sentence.
            const refusal = refusedConfirmation(entityDialog.raisedOn);
            if (refusal !== null) return refusal;
            // A run that was sent closes the dialog on the notification and the operation log, as every other control
            // on this tab ends. A refused one keeps it open on the route's own sentence.
            const { type, target, container } = entityDialog.request;
            return runMaintenanceNow(type, target, container);
          }}
        />
      )}
    </div>
  );
}
