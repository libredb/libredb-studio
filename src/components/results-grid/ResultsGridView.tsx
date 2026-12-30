"use client";

import React, { useMemo, useState, useRef, useCallback, useEffect } from "react";
import { QueryResult } from "@/lib/types";
import {
  type CellSelectionRange,
  type ColumnDef,
  type Row,
  type SortFn,
  type SortingState,
  cellSelectionFeature,
  columnResizingFeature,
  columnSizingFeature,
  columnVisibilityFeature,
  constructSortFn,
  createSortedRowModel,
  flexRender,
  rowSortingFeature,
  tableFeatures,
  useTable,
} from "@tanstack/react-table";
import { useVirtualizer } from "@tanstack/react-virtual";
import { cn } from "@/lib/utils";
import { ArrowUpDown, ArrowUp, ArrowDown, Eye, Funnel, Grid3x3, Lock, LockOpen, Rows3 } from "lucide-react";
import { toast } from "sonner";
import {
  type MaskingConfig,
  maskValueByPattern,
  maskingInForce,
  canToggleMasking,
  canReveal,
  loadMaskingConfig,
} from "@/lib/data-masking";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from "@/components/ui/context-menu";
import { writeToClipboard } from "@/components/copy-button";
import { ResultCard } from "@/components/results-grid/ResultCard";
import { RowDetailSheet } from "@/components/results-grid/RowDetailSheet";
import { AskAgentButton } from "@/components/ask-agent-button";
import { ASK_ABOUT_RESULT, StatsBar } from "@/components/results-grid/StatsBar";
import {
  describeWarning,
  foldFilterCase,
  formatCellCopy,
  formatCellValue,
  generatedFieldNames,
  renderContextFor,
} from "@/components/results-grid/utils";
import {
  getContentFitColumnSize,
  RESULT_COLUMN_MIN_SIZE,
  RESULT_COLUMN_RESIZE_MAX_SIZE,
} from "@/components/results-grid/column-sizing";
import { type ClipboardRegion, selectionClipboardText } from "@/components/results-grid/clipboard";
import { gridKeyCommand, gridKeyTarget, type GridPoint } from "@/components/results-grid/keyboard";
import { isNumericColumn, numericCellComparator } from "@/components/results-grid/numeric-sort";
import { type ShownValue, textCellOrder } from "@/components/results-grid/text-sort";
import { hasResultOrder } from "@/lib/sql/result-order";
import type { SqlSpanGrammar } from "@/lib/sql/spans";
import { pageOfferFor } from "@/components/results-grid/page-offer";
import { useDismissOnOutsideClick } from "@/hooks/use-dismiss-on-outside-click";
import { useStableCallback } from "@/hooks/use-stable-callback";
import type { ProviderCapabilities } from "@/lib/db/types";
import { onlyAppendsTo } from "@/lib/results/append-page";
import { splitMaskedColumns } from "@/lib/db/masking-exemption";
import { cellOf } from "@/lib/export/csv";
import { binaryCellsAsHex, jsonText } from "@/lib/export/json";
import { exactJson } from "@/lib/results/json-texts";
import { sameEditedRow } from "@/lib/results/same-row";

export interface CellChange {
  rowIndex: number;
  columnId: string;
  originalValue: unknown;
  newValue: string;
  /**
   * The row the edit was made on, set on every change the grid hands out. A change that carries it is drawn only while
   * its place holds that row with the edited cell unchanged (`sameEditedRow`); one without it is drawn at its place,
   * whatever row is there.
   */
  row?: Record<string, unknown>;
}

const CLEAR_FILTER_LABEL = "Clear filter";
const GENERATED_FIELD_EDIT_REASON =
  "This column's name was given by the result, not the table: it is not a column of the table, so it cannot be edited here. Edit the SQL manually.";
const EMPTY_RESULT_HINT = "The operation was successful, but the result set is currently empty.";
/**
 * What a write statement answers: no columns, no rows, and the count of rows it changed. The
 * grid used to draw its empty state for it, which read as "nothing happened" next to a count
 * the API had already returned (#1425). A zero count stays on the empty state: an engine that
 * reports none and a write that matched nothing cannot be told apart from here.
 */
function affectedRowsLabel(result: QueryResult | undefined): string | undefined {
  if (!result || result.fields.length > 0 || result.rows.length > 0 || !(result.rowCount > 0)) return undefined;
  const noun = result.rowCount === 1 ? "row" : "rows";
  return `${result.rowCount} ${noun} affected${result.rolledBack === true ? ", rolled back" : ""}`;
}
/**
 * The empty state's headline. A result Studio or the provider bounded (`pagination.wasLimited`) that kept no row was
 * cut before its first one - a row past an engine's per-row byte budget - so "no data" would call held-back rows absent.
 */
function emptyHeadline(result: QueryResult | undefined): string {
  return result?.pagination?.wasLimited === true
    ? "No row is shown: the result was cut before its first row"
    : "Query returned no data";
}
const ENGINE_WARNINGS_LABEL = "The engine reported:";
const ROW_DETAIL_COLUMN_ID = "__libredb_row_detail__";
const ROW_DETAIL_HEADER_TITLE = "Show a row field by field";
const SELECT_ALL_LABEL = "Select all cells";
const DESKTOP_ROW_HEIGHT = 36;
/**
 * How many rows an initial column width is read from. The first rows are what the reader sees
 * when the grid opens, and a fixed sample keeps a width from jumping when Load More appends.
 */
const CONTENT_FIT_SAMPLE_ROWS = 200;
/** How much of a value its tooltip carries; enough to read, short of a megabyte in the DOM. */
const VALUE_TOOLTIP_MAX_LENGTH = 1000;
// The row-number column: the detail control, its padding, and one 12px monospace digit per place.
const ROW_GUTTER_CONTROL_WIDTH = 36;
const ROW_GUTTER_DIGIT_WIDTH = 7.2;
const ROW_GUTTER_PADDING = 8;

function rowGutterWidth(rowCount: number): number {
  return Math.ceil(ROW_GUTTER_CONTROL_WIDTH + ROW_GUTTER_PADDING + String(rowCount).length * ROW_GUTTER_DIGIT_WIDTH);
}

function valueTooltip(text: string): string {
  return text.length > VALUE_TOOLTIP_MAX_LENGTH ? `${text.slice(0, VALUE_TOOLTIP_MAX_LENGTH)}…` : text;
}

/**
 * A column id for the row detail control that no field of this result already carries.
 *
 * A column name is arbitrary SQL output and `SELECT 1 AS "__libredb_row_detail__"` is a
 * legal statement, so a fixed id would collide with it and the table would hold two
 * columns under one id - TanStack keys rows and cells by it.
 */
function rowDetailColumnId(fields: string[]): string {
  let id = ROW_DETAIL_COLUMN_ID;
  while (fields.includes(id)) id = `_${id}`;
  return id;
}

interface CellEditorProps {
  value: string;
  onChange: (value: string) => void;
  /** Enter and a blur: the grid hands the text on and closes the editor. */
  onCommit: () => void;
  /** Escape: the grid closes the editor and drops the text. */
  onCancel: () => void;
}

/**
 * The inline editor of one cell, which the grid renders in place of the cell's content rather than through the
 * column's `cell` function: the column definitions are memoized, and holding the edit state in them built new ones on
 * every keystroke, which flexRender mounted as new component types, replacing this input each time (#3698).
 */
function CellEditor({ value, onChange, onCommit, onCancel }: CellEditorProps) {
  return (
    <div role="presentation" className="flex items-center gap-1 w-full" onClick={(e) => e.stopPropagation()}>
      <input
        autoFocus
        className="w-full bg-overlay border border-brand-tint rounded px-1 py-0.5 text-fg outline-none"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") onCommit();
          if (e.key === "Escape") onCancel();
        }}
        onBlur={onCommit}
      />
    </div>
  );
}

interface ColumnFilterProps {
  field: string;
  /** The column's filter text, "" for none. */
  value: string;
  open: boolean;
  /** The funnel: opens this column's panel, or closes it when it is the one open. */
  onToggle: () => void;
  /** A typed value, "" when the input is emptied. */
  onChange: (value: string) => void;
  /** Escape, Enter and the clear button close the panel. */
  onClose: () => void;
}

/**
 * A column's filter funnel and its panel, which the grid renders beside the column's header rather than through its
 * `header` function: the column definitions are memoized, and holding the filter state in them built new ones on
 * every keystroke, which flexRender mounted as new component types, replacing this input each time (#3700).
 */
function ColumnFilter({ field, value, open, onToggle, onChange, onClose }: ColumnFilterProps) {
  const hasFilter = value !== "";
  return (
    <>
      <button
        className={cn(
          "shrink-0 p-0.5 rounded transition-colors",
          hasFilter ? "text-brand" : "opacity-0 group-hover/header:opacity-100 text-fg-muted hover:text-fg-secondary",
        )}
        onClick={(e) => {
          e.stopPropagation();
          onToggle();
        }}
        title="Filter column"
      >
        <Funnel strokeWidth={1.5} className="w-3 h-3" />
      </button>
      {open && (
        <div
          role="presentation"
          className="absolute top-full left-0 mt-1 z-30 bg-overlay border border-hairline-strong rounded-lg shadow-xl p-2 w-48"
          onClick={(e) => e.stopPropagation()}
        >
          <input
            autoFocus
            placeholder={`Filter ${field}...`}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape" || e.key === "Enter") onClose();
            }}
            className="w-full bg-canvas border border-hairline-strong rounded px-2 py-1 text-xs text-fg outline-none focus:border-brand-tint/30"
          />
          {hasFilter && (
            <button
              className="mt-1 text-xs text-danger hover:text-danger-bright"
              onClick={() => {
                onChange("");
                onClose();
              }}
            >
              {CLEAR_FILTER_LABEL}
            </button>
          )}
        </div>
      )}
    </>
  );
}

/**
 * TanStack Table 9 does not ship every feature to every table: each one is
 * opted into here, and only the opted-in features contribute code, state slices
 * and typed options. That is the point of the v8 -> v9 redesign, so this grid
 * declares exactly what it uses and nothing else:
 *
 * - `rowSortingFeature` + `sortedRowModel` - the sortable column headers
 * - `columnSizingFeature` + `columnResizingFeature` - the drag-to-resize handles
 *   (resizing builds on sizing, and the library validates that pairing)
 * - `columnVisibilityFeature` - `row.getVisibleCells()` in the row renderer
 * - `cellSelectionFeature` - press, Shift, Ctrl and drag selection of cell rectangles,
 *   the spreadsheet behaviour the grid's readers bring from Excel and DataGrip; the
 *   clipboard text and the keyboard map stay here, since what a copied cell reads as
 *   (its mask, its whole value) is this grid's decision
 *
 * Declared at module scope rather than inside the component because the object
 * is the table's static shape: rebuilding it per render would rebuild the
 * feature set on every keystroke.
 */
const tableFeatureSet = tableFeatures({
  cellSelectionFeature,
  columnResizingFeature,
  columnSizingFeature,
  columnVisibilityFeature,
  rowSortingFeature,
  sortedRowModel: createSortedRowModel(),
});

type GridSortFn = SortFn<typeof tableFeatureSet, Record<string, unknown>>;

/** The table turns the answer of a descending comparison round, so the place of a NULL needs the direction. */
function sortsDescending(row: Row<typeof tableFeatureSet, Record<string, unknown>>, columnId: string): boolean {
  return row.table.atoms.sorting?.get().some((sort) => sort.id === columnId && sort.desc) === true;
}

/** Orders a column by what `shown` answers for its cells. The whole column is read for that, so only once it is sorted. */
function shownSortFn(
  rows: readonly Record<string, unknown>[],
  field: string,
  shown: (value: unknown) => ShownValue,
): GridSortFn {
  let read: ReturnType<typeof textCellOrder> | undefined;
  const order = () => (read ??= textCellOrder(rows, field, shown));
  return constructSortFn<typeof tableFeatureSet, Record<string, unknown>>({
    resolveDataValue: (value) => order().key(value),
    sort: (a, b, row, _other, columnId) => order().compare(a, b, sortsDescending(row, columnId)),
  });
}

export interface ResultsGridViewProps {
  result: QueryResult;
  /** Asks the agent about this result (#3892). Absent, nothing is drawn. */
  onAskAgent?: () => void;
  onLoadMore?: () => void;
  isLoadingMore?: boolean;
  /**
   * Whether the provider these rows came from can be asked for the page AFTER this one
   * (`ProviderCapabilities.supportsResultPagination`, #816).
   *
   * Gated on `=== true`, so an absent flag hides the control: five providers cannot page
   * at all (two throw and three answer a page request with page one), and a control that
   * can only re-fetch what is already on screen is worse than no control (#269's rule).
   */
  supportsResultPagination?: boolean;
  /**
   * The statement that produced these rows, for the ordering notice only.
   *
   * The tab's `resultQuery` and not the editor buffer: the buffer is rewritten on every
   * keystroke, and the condition being stated is about the rows on screen. Absent when
   * the surface cannot name the statement, and then nothing is claimed either way.
   */
  resultQuery?: string;
  /**
   * The grammar `resultQuery` is read under, as data: the span facts of the connection's engine's grammar; `#` and
   * `[…]` mean different things (#292). null where the surface holds none for the engine (an engine that states no SQL
   * text), and then nothing is claimed about order either way, as with no `resultQuery`; the grid reads no type.
   */
  resultGrammar: SqlSpanGrammar | null;
  maskingEnabled?: boolean;
  onToggleMasking?: () => void;
  userRole?: string;
  maskingConfig?: MaskingConfig;
  // Inline editing props
  editingEnabled?: boolean;
  /** Why no cell of these rows can be edited, shown on each as a refused column's reason is; absent where they can. */
  rowsEditRefusal?: string;
  /** The provider's columns the editor must not write (`ProviderCapabilities.inlineEditRefusedColumns`). */
  inlineEditRefusedColumns?: ProviderCapabilities["inlineEditRefusedColumns"];
  /** The provider's columns the masking rules must leave alone (`ProviderCapabilities.maskingExemptColumns`). */
  maskingExemptColumns?: ProviderCapabilities["maskingExemptColumns"];
  pendingChanges?: CellChange[];
  onCellChange?: (change: CellChange) => void;
  onDiscardChanges?: () => void;
  onApplyChanges?: () => void;
}

// Detect primary column (first text-like column that's not an ID)
/**
 * The type the source declared for `field`, or undefined when it declared none.
 *
 * Own-key check rather than a direct lookup: a column name is arbitrary SQL output
 * and `SELECT 1 AS constructor` is legal, so `columnTypes[field]` would otherwise
 * answer from `Object.prototype` - handing React a function as header content.
 */
function declaredTypeOf(columnTypes: Record<string, string> | undefined, field: string): string | undefined {
  return columnTypes !== undefined && Object.hasOwn(columnTypes, field) ? columnTypes[field] : undefined;
}

function detectPrimaryColumn(fields: string[], rows: Record<string, unknown>[]): string {
  const preferredNames = ["name", "title", "label", "username", "email", "description"];

  for (const name of preferredNames) {
    if (fields.some((f) => f.toLowerCase().includes(name))) {
      return fields.find((f) => f.toLowerCase().includes(name))!;
    }
  }

  // Find first string column that's not an ID
  if (rows.length > 0) {
    for (const field of fields) {
      const value = rows[0][field];
      if (typeof value === "string" && !field.toLowerCase().includes("id")) {
        return field;
      }
    }
  }

  return fields[0];
}

// Get ID column if exists
function detectIdColumn(fields: string[]): string | null {
  return fields.find((f) => f.toLowerCase() === "id" || f.toLowerCase().endsWith("_id")) || null;
}

/**
 * `useVirtualizer`, called here alone, for the three scroll containers of the grid.
 *
 * The React Compiler rules stop at a function that calls it and check nothing else there, so a call in the component
 * would leave the whole component unchecked. The disable is scoped to this one call, so a new incompatible library still
 * fails the lint.
 */
function useScrollVirtualizer(options: Parameters<typeof useVirtualizer<HTMLDivElement, Element>>[0]) {
  // oxlint-disable-next-line react/incompatible-library -- a property of @tanstack/react-virtual, not of this hook: useVirtualizer returns functions React Compiler cannot memoize, and only dropping the virtualizer, which keeps large result sets renderable, would fix that.
  return useVirtualizer(options);
}

/**
 * The results grid drawn from data alone: the rows, the provider's capabilities and the grammar a result's statement is
 * read under (`resultGrammar`), with no type and no engine catalog read. The published `ResultsGrid`
 * (src/components/ResultsGrid.tsx) renders it under its type's grammar, the standalone results panel (`BottomPanel`)
 * under the grammar Studio holds for its connection's served engine, and the VS Code Results webview from the grid
 * context the host builds from the connection's open answer.
 */
export function ResultsGridView({
  result,
  onAskAgent,
  onLoadMore,
  isLoadingMore,
  supportsResultPagination,
  resultQuery,
  resultGrammar,
  maskingEnabled,
  onToggleMasking,
  userRole,
  maskingConfig,
  editingEnabled,
  rowsEditRefusal,
  inlineEditRefusedColumns,
  maskingExemptColumns,
  pendingChanges,
  onCellChange,
  onDiscardChanges,
  onApplyChanges,
}: ResultsGridViewProps) {
  const [sorting, setSorting] = useState<SortingState>([]);
  /** The cell the editor is open on, by its row's place in `result.rows`, which no filter moves. */
  const [editingCell, setEditingCell] = useState<{ rowIndex: number; columnId: string } | null>(null);
  const [editValue, setEditValue] = useState<string>("");
  const [viewMode, setViewMode] = useState<"card" | "table">("card");
  const [wrapText, setWrapText] = useState(false);
  const [selectedRow, setSelectedRow] = useState<{ row: Record<string, unknown>; index: number } | null>(null);
  const [typedFilters, setColumnFilters] = useState<Map<string, string>>(new Map());
  const [activeFilterCol, setActiveFilterCol] = useState<string | null>(null);
  /**
   * Which fields are hidden, as TanStack's own visibility map (#870).
   *
   * `columnVisibilityFeature` has been in `tableFeatureSet` since the grid was written and
   * nothing ever wrote to it, so `row.getVisibleCells()` could only ever return them all.
   * The writer is the column count in the stats strip; this is the state it writes.
   *
   * Held as the feature's map rather than as a set of hidden names so the table is handed
   * the shape it already understands, and derived back to a set for the strip, which
   * should not have to know TanStack's convention that absent means visible.
   */
  const [columnVisibility, setColumnVisibility] = useState<Record<string, boolean>>({});
  /*
    The filter panel closes on a press outside it. The ref lands on the header cell that is
    currently showing one, which holds the funnel that opened it as well as the panel, so
    pressing the funnel again still reaches its own toggle rather than being dismissed here
    and reopened by the click that follows.
  */
  const filterPanelRef = useDismissOnOutsideClick<HTMLDivElement>(activeFilterCol !== null, () =>
    setActiveFilterCol(null),
  );
  const [revealedCells, setRevealedCells] = useState<Set<string>>(new Set());
  const [contextCell, setContextCell] = useState<{ rowIndex: number; field: string } | null>(null);

  // Resolve config
  const resolvedConfig = useMemo(() => maskingConfig ?? loadMaskingConfig(), [maskingConfig]);

  // Effective masking state (RBAC-aware)
  const effectiveMaskingEnabled = useMemo(() => {
    return maskingInForce(userRole, resolvedConfig, maskingEnabled);
  }, [userRole, resolvedConfig, maskingEnabled]);

  const userCanToggle = useMemo(() => canToggleMasking(userRole, resolvedConfig), [userRole, resolvedConfig]);
  const userCanReveal = useMemo(() => canReveal(userRole, resolvedConfig), [userRole, resolvedConfig]);

  /**
   * What is masked here, and what this engine excused.
   *
   * The exempt map is kept rather than simply dropped: both header rows draw their lock from the
   * masked set, so an exempt column would otherwise look like a column no rule ever matched, and
   * the reader would have no way to tell the two apart. The reason travels with it and is shown
   * in that same slot.
   */
  const { masked: sensitiveColumns, exempt: maskingExempt } = useMemo(
    () => splitMaskedColumns(result.fields, resolvedConfig, maskingExemptColumns),
    [result.fields, resolvedConfig, maskingExemptColumns],
  );

  const hasSensitive = sensitiveColumns.size > 0;

  /**
   * A filter belongs to the run it was typed against (#1409).
   *
   * A column the rows lack reads as "", so a filter carried into a different query matched nothing
   * and hid every row while the strip still counted them. Two things end a filter, both decided
   * during render so no frame draws the stale one:
   *
   * - A different RUN clears them all. The run is the statement that produced the rows
   *   (`resultQuery`, unchanged by Load More, which only appends a page to the same run); with none
   *   given, as for a hydrated result, the column set stands in for it.
   * - Within one run a changed column set (a document engine derives it from the rows, so the same statement run
   *   again can answer another) only drops the filters whose column is gone. Load More only adds columns, so every
   *   filter survives the page.
   *
   * The same statement re-run keeps its filter on purpose: it is the same question asked again.
   */
  const fieldsKey = JSON.stringify(result.fields);
  const runKey = resultQuery === undefined ? `fields:${fieldsKey}` : `query:${resultQuery}`;
  const [seenRun, setSeenRun] = useState(runKey);
  const [seenFields, setSeenFields] = useState(fieldsKey);
  if (seenRun !== runKey) {
    setSeenRun(runKey);
    setSeenFields(fieldsKey);
    setColumnFilters(new Map());
    setActiveFilterCol(null);
  } else if (seenFields !== fieldsKey) {
    setSeenFields(fieldsKey);
    const present = new Set(result.fields);
    setColumnFilters((prev) => new Map([...prev].filter(([col]) => present.has(col))));
    if (activeFilterCol !== null && !present.has(activeFilterCol)) setActiveFilterCol(null);
  }
  const columnFilters = typedFilters;

  /**
   * A reveal and the copy menu's cell name a position in one result, whatever the sort and the filters, so a new result
   * ends both. During render, as the filters above do: ended in an effect, one frame drew the new result's masked value
   * in clear at a position revealed in the old one (#3835).
   *
   * The open row sheet shows one row of the result under that result's fields and masks, so it ends with the result
   * too, unless the new one only appends to it (Load More), where its row is still on screen under every field it had.
   * So does the open cell editor, whose text was typed for the row at its place in the old result.
   */
  const [seenResult, setSeenResult] = useState(result);
  if (seenResult !== result) {
    setSeenResult(result);
    setContextCell(null);
    setRevealedCells(new Set());
    if (!onlyAppendsTo(seenResult, result)) {
      setSelectedRow(null);
      setEditingCell(null);
    }
  }

  // Per-cell reveal with auto-hide
  const revealCell = useCallback((key: string) => {
    setRevealedCells((prev) => new Set(prev).add(key));
    setTimeout(() => {
      setRevealedCells((prev) => {
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
    }, 10000);
  }, []);

  const primaryColumn = useMemo(() => detectPrimaryColumn(result.fields, result.rows), [result.fields, result.rows]);

  const idColumn = useMemo(() => detectIdColumn(result.fields), [result.fields]);

  const detailColumnId = useMemo(() => rowDetailColumnId(result.fields), [result.fields]);

  /**
   * Filter rows based on column filters.
   *
   * A masked column is matched against the masked text the grid displays, not the clear value
   * under it (#1477). Matching the clear value let anyone who may not lift masking read a masked
   * value one typed prefix at a time off the row count. A per-cell reveal does not change this:
   * it shows one cell for ten seconds, while the filter runs over every row.
   */
  const filteredRows = useMemo(() => {
    if (columnFilters.size === 0) return result.rows;
    // Folded once here, not once per row.
    const wanted = [...columnFilters]
      .filter(([, filterVal]) => filterVal)
      .map(
        ([col, filterVal]) =>
          [col, foldFilterCase(filterVal), effectiveMaskingEnabled ? sensitiveColumns.get(col) : undefined] as const,
      );
    return result.rows.filter((row) => {
      for (const [col, folded, maskPattern] of wanted) {
        const value = cellOf(row, col);
        const shown =
          maskPattern && value !== null && value !== undefined ? maskValueByPattern(value, maskPattern) : value;
        if (foldFilterCase(String(shown ?? "")).includes(folded)) continue;
        // An array is drawn with the engine's own digits where it arrived with them, which its elements may not hold.
        const drawn = Array.isArray(shown) ? exactJson(shown) : undefined;
        if (drawn === undefined || !foldFilterCase(drawn).includes(folded)) return false;
      }
      return true;
    });
  }, [result.rows, columnFilters, effectiveMaskingEnabled, sensitiveColumns]);

  /**
   * Where each visible row sits in `result.rows`.
   *
   * The table below is built over `filteredRows`, so TanStack's `row.index` is a position
   * in the FILTERED array. A `CellChange` carries that number out of this component, and
   * `useInlineEditing` uses it to read the row's primary key out of `result.rows`, so with
   * a column filter on, an edit was keyed to whatever row happened to sit at the same
   * position in the unfiltered result. The engine accepted it and nothing said a word.
   *
   * Filtering keeps the row objects themselves, so their identity is the map back. A row
   * that sits at its table index in `result.rows` too is answered from there, which is every
   * row when no filter is on, as the table's data then holds the same rows at the same
   * positions: the map is built only for the first row that does not, once per result, as it
   * is O(rows) on the thread that draws them and this grid advertises smooth scrolling
   * through millions.
   *
   * Keyed on the rows alone and not on the filter, so the column definitions, whose cells
   * read it, are not built again on every keystroke in a filter, which mounted the filter's
   * input again with them (#3700).
   */
  const resolveSourceIndex = useMemo(() => {
    const sourceRows = result.rows;
    const byRow = new Map<Record<string, unknown>, number>();
    return (row: Record<string, unknown>, tableIndex: number): number => {
      if (sourceRows[tableIndex] === row) return tableIndex;
      if (byRow.size === 0) sourceRows.forEach((sourceRow, index) => byRow.set(sourceRow, index));
      return byRow.get(row) ?? -1;
    };
  }, [result.rows]);

  const activeFilterCount = useMemo(() => {
    let count = 0;
    for (const [, v] of columnFilters) {
      if (v) count++;
    }
    return count;
  }, [columnFilters]);

  // The pending change of a cell: one made on the row now at its place, not on the row an earlier result had there.
  const getCellChange = useCallback(
    (rowIndex: number, columnId: string): CellChange | undefined => {
      return pendingChanges?.find((c) => {
        if (c.rowIndex !== rowIndex || c.columnId !== columnId) return false;
        const row = result.rows[rowIndex];
        return c.row === undefined || (row !== undefined && sameEditedRow(c.row, row, columnId, result.fields));
      });
    },
    [pendingChanges, result.rows, result.fields],
  );

  const getDisplayedCellValue = useCallback(
    (rowIndex: number, row: Record<string, unknown>, field: string): { value: unknown; isMasked: boolean } => {
      const value = cellOf(row, field);
      const pattern = sensitiveColumns.get(field);
      const isRevealed = revealedCells.has(`${rowIndex}:${field}`);

      if (effectiveMaskingEnabled && pattern && value !== null && value !== undefined && !isRevealed) {
        return { value: maskValueByPattern(value, pattern), isMasked: true };
      }

      const pendingChange = getCellChange(rowIndex, field);
      return { value: isRevealed ? value : (pendingChange?.newValue ?? value), isMasked: false };
    },
    [effectiveMaskingEnabled, getCellChange, revealedCells, sensitiveColumns],
  );

  const getCopyCellValue = useCallback(
    (rowIndex: number, row: Record<string, unknown>, field: string): string => {
      return formatCellCopy(
        getDisplayedCellValue(rowIndex, row, field).value,
        renderContextFor(result.vectorColumns, field),
      );
    },
    [getDisplayedCellValue, result.vectorColumns],
  );

  const copyToClipboard = useCallback((text: string, label: string) => {
    void writeToClipboard(text).then((copied) => {
      if (copied) toast.success(`${label} copied to clipboard`);
      else toast.error(`Could not copy ${label} — select the text and copy it yourself`);
    });
  }, []);

  const copyCell = useCallback(
    (row: Record<string, unknown>, rowIndex: number, field: string) => {
      copyToClipboard(getCopyCellValue(rowIndex, row, field), "Cell");
    },
    [copyToClipboard, getCopyCellValue],
  );

  const copyRow = useCallback(
    (row: Record<string, unknown>, rowIndex: number) => {
      if (effectiveMaskingEnabled && sensitiveColumns.size > 0) {
        const maskedRow = { ...row };
        for (const field of result.fields) {
          const value = cellOf(row, field);
          const pattern = sensitiveColumns.get(field);
          if (pattern && value !== null && value !== undefined && !revealedCells.has(`${rowIndex}:${field}`)) {
            maskedRow[field] = maskValueByPattern(value, pattern);
          }
        }
        copyToClipboard(jsonText(binaryCellsAsHex(maskedRow), 2), "Row");
        return;
      }

      // A binary cell as the hex the cell shows, not the Buffer form it arrived in (#1381).
      copyToClipboard(jsonText(binaryCellsAsHex(row), 2), "Row");
    },
    [copyToClipboard, effectiveMaskingEnabled, result.fields, revealedCells, sensitiveColumns],
  );

  const renderCopyMenu = (row: Record<string, unknown>, rowIndex: number, selectionItems?: React.ReactNode) => {
    const field = contextCell?.rowIndex === rowIndex ? contextCell.field : null;

    return (
      <ContextMenuContent>
        {field !== null && <ContextMenuItem onClick={() => copyCell(row, rowIndex, field)}>Copy Cell</ContextMenuItem>}
        {selectionItems}
        <ContextMenuItem onClick={() => copyRow(row, rowIndex)}>Copy Row as JSON</ContextMenuItem>
      </ContextMenuContent>
    );
  };

  const handleSetViewMode = useCallback((mode: "card" | "table") => {
    setContextCell(null);
    setViewMode(mode);
  }, []);

  /** One column's filter text; "" removes that column's filter. */
  const setFilterValue = (field: string, value: string) => {
    setColumnFilters((current) => {
      const next = new Map(current);
      if (value) next.set(field, value);
      else next.delete(field);
      return next;
    });
  };

  const handleClearFilters = useCallback(() => {
    setColumnFilters(new Map());
    setActiveFilterCol(null);
  }, []);

  // The reason a column cannot be edited inline, keyed by field, for the columns whose declared
  // type the provider refuses (K24), and for the columns the result had to name itself:
  // an edit writes the field name into `UPDATE ... SET`, and `name (2)` or `(No column name)` is
  // no column of the table. Such a cell opens no editor and shows the reason. Rows that cannot be
  // edited at all refuse in every column.
  const editRefusals = useMemo(() => {
    if (rowsEditRefusal !== undefined) return new Map(result.fields.map((field) => [field, rowsEditRefusal]));
    const refusals = new Map<string, string>();
    for (const field of generatedFieldNames(result.fields)) refusals.set(field, GENERATED_FIELD_EDIT_REASON);
    if (inlineEditRefusedColumns === undefined) return refusals;
    const refused = new RegExp(inlineEditRefusedColumns.type);
    for (const field of result.fields) {
      const declared = declaredTypeOf(result.columnTypes, field);
      if (declared !== undefined && refused.test(declared)) refusals.set(field, inlineEditRefusedColumns.reason);
    }
    return refusals;
  }, [rowsEditRefusal, inlineEditRefusedColumns, result.fields, result.columnTypes]);

  // One sort function per column, built once per result rather than on every render or edit
  // keystroke. A numeric column sorts as numbers, not as the strings it travels as (#1384), each
  // with its own parse cache, and every other column by what its cells show.
  const valueSortFns = useMemo(() => {
    const sortFns = new Map<string, GridSortFn>();
    for (const field of result.fields) {
      if (isNumericColumn(declaredTypeOf(result.columnTypes, field), result.rows, field)) {
        const compare = numericCellComparator();
        sortFns.set(field, (rowA, rowB, columnId) =>
          compare(rowA.getValue(columnId), rowB.getValue(columnId), sortsDescending(rowA, columnId)),
        );
        continue;
      }
      const context = renderContextFor(result.vectorColumns, field);
      sortFns.set(
        field,
        shownSortFn(result.rows, field, (value) =>
          typeof value === "string" || typeof value === "number" || typeof value === "bigint"
            ? value
            : formatCellValue(value, context).display,
        ),
      );
    }
    return sortFns;
  }, [result.fields, result.columnTypes, result.vectorColumns, result.rows]);

  /**
   * One comparator per masked column while masking is in force, ordering by the masked text
   * the grid displays (#1491). Sorting on the clear value under the mask let anyone who may
   * not lift masking read the rank of the hidden values off the row order, the same leak the
   * column filter had (#1477). It replaces the numeric comparison too, since that one orders
   * the very numbers the mask hides; identical masks tie and keep the source order. A
   * per-cell reveal does not change this: it shows one cell, while the sort ranks every row.
   */
  const maskedSortFns = useMemo(() => {
    const sortFns = new Map<string, GridSortFn>();
    if (!effectiveMaskingEnabled) return sortFns;
    for (const [field, pattern] of sensitiveColumns) {
      sortFns.set(
        field,
        shownSortFn(result.rows, field, (value) => maskValueByPattern(value, pattern)),
      );
    }
    return sortFns;
  }, [effectiveMaskingEnabled, sensitiveColumns, result.rows]);

  /**
   * The text each of `rows` shows in `field`, for measuring a column.
   *
   * A masked column is measured by its mask, as it is filtered and sorted (#1477, #1491): a width
   * read off the clear value would tell the length of what the mask hides.
   */
  const cellDisplayTexts = useCallback(
    (rows: readonly Record<string, unknown>[], field: string): string[] => {
      const pattern = effectiveMaskingEnabled ? sensitiveColumns.get(field) : undefined;
      const context = renderContextFor(result.vectorColumns, field);
      return rows.map((row) => {
        const value = Object.hasOwn(row, field) ? row[field] : undefined;
        if (pattern && value !== null && value !== undefined) return maskValueByPattern(value, pattern);
        return formatCellValue(value, context).display;
      });
    },
    [effectiveMaskingEnabled, sensitiveColumns, result.vectorColumns],
  );

  /** The width each field opens at: its header or its widest sampled value, whichever is wider. */
  const initialColumnSizes = useMemo(() => {
    const sample = result.rows.slice(0, CONTENT_FIT_SAMPLE_ROWS);
    const sizes = new Map<string, number>();
    for (const field of result.fields) {
      sizes.set(
        field,
        getContentFitColumnSize(
          field,
          declaredTypeOf(result.columnTypes, field),
          effectiveMaskingEnabled && sensitiveColumns.has(field),
          cellDisplayTexts(sample, field),
        ),
      );
    }
    return sizes;
  }, [result.rows, result.fields, result.columnTypes, effectiveMaskingEnabled, sensitiveColumns, cellDisplayTexts]);

  const tableContainerRef = useRef<HTMLDivElement>(null);

  const columns = useMemo<ColumnDef<typeof tableFeatureSet, Record<string, unknown>>[]>(() => {
    // `truncate` carries its own `white-space: nowrap`, so wrapping has to replace it here,
    // on the element holding the value, not only on the cell around it.
    const valueFlow = wrapText ? "whitespace-pre-wrap break-words" : "truncate h-full";

    /**
     * The field-by-field view of one row, reachable from the desktop grid (#800).
     *
     * It ships as a column rather than as an overlay on the row so it scrolls, sizes
     * and aligns with the header the way every other cell does, and so no breakpoint
     * decides whether it is there: the vertical view already existed and was reachable
     * only below `md`, which is the whole of the reported defect. Wide results are
     * exactly where it is wanted, so it is sticky at the left edge and stays reachable
     * after the grid has been scrolled across 200 columns.
     */
    const detailColumn: ColumnDef<typeof tableFeatureSet, Record<string, unknown>> = {
      id: detailColumnId,
      // The corner of the grid selects everything, as the corner of a spreadsheet does.
      header: ({ table }) => (
        <button
          type="button"
          aria-label={SELECT_ALL_LABEL}
          title={SELECT_ALL_LABEL}
          className="p-1 rounded text-fg-muted hover:text-brand hover:bg-brand-tint/10 transition-colors"
          onClick={() => table.selectAllCells()}
        >
          <Grid3x3 strokeWidth={1.5} aria-hidden="true" className="w-3.5 h-3.5" />
        </button>
      ),
      cell: ({ row }) => (
        <button
          type="button"
          data-row-detail=""
          // Named after the row, so a screen reader hears which row it opens rather
          // than one of N identically named buttons.
          aria-label={`Show row ${row.index + 1} field by field`}
          title={ROW_DETAIL_HEADER_TITLE}
          className="p-1 rounded text-fg-muted hover:text-brand hover:bg-brand-tint/10 transition-colors"
          onClick={() => setSelectedRow({ row: row.original, index: row.index })}
        >
          <Rows3 strokeWidth={1.5} className="w-3.5 h-3.5" />
        </button>
      ),
      size: rowGutterWidth(result.rows.length),
      minSize: rowGutterWidth(result.rows.length),
      maxSize: rowGutterWidth(result.rows.length),
      enableResizing: false,
      enableSorting: false,
      // The row number and its control are not data: a selection or a copy never includes them.
      enableCellSelection: false,
    };

    const fieldColumns = result.fields.map<ColumnDef<typeof tableFeatureSet, Record<string, unknown>>>((field) => ({
      // `id` + `accessorFn`, never `accessorKey`: TanStack reads a DOT in an
      // accessorKey as a path into the row, so `shipping.city` was fetched as
      // `row.shipping.city` while the row carries the flat key `"shipping.city"` -
      // and the cell rendered NULL over a value the API had returned. Measured in
      // the browser on 2026-08-19 against a search engine, where every object
      // field in a mapping flattens to exactly that shape, so most of a search
      // cluster's columns were affected; the CSV export, which reads `row[column]`
      // (`src/lib/export/csv.ts`), wrote the right value the whole time.
      //
      // `Object.hasOwn` for the same reason that export path has it: a column may
      // legally be named `constructor`, and a bare lookup would answer with
      // something off the prototype chain.
      id: field,
      accessorFn: (row: Record<string, unknown>) => (Object.hasOwn(row, field) ? row[field] : undefined),
      // A masked column sorts by its masked text (#1491), every other one by its values. A row
      // without the field shows NULL, so the sort function places it as one: the table's own rule
      // would put it first in descending order.
      sortFn: maskedSortFns.get(field) ?? valueSortFns.get(field),
      sortUndefined: false,
      header: ({ column }) => {
        const isSensitive = effectiveMaskingEnabled && sensitiveColumns.has(field);
        const exemptReason = effectiveMaskingEnabled ? maskingExempt.get(field) : undefined;
        // The type the wire format declared for THIS result - the only source for a
        // computed column, which has no catalog entry the schema tree could answer with.
        const declaredType = declaredTypeOf(result.columnTypes, field);
        // The filter's funnel and panel follow this in the grid's header cell, not here: see `ColumnFilter`.
        return (
          <>
            {/* The name is outside the sort control: pressing it selects the column, as a
                spreadsheet's column letter does (the header cell's press handler). */}
            <span className="flex items-center gap-1 flex-1 min-w-0 cursor-default">
              <span className="truncate" title={field}>
                {field}
              </span>
              {declaredType && (
                <span className="text-[0.625rem] normal-case truncate" title={declaredType}>
                  {declaredType}
                </span>
              )}
              {isSensitive && (
                <span title="Masked column">
                  <Lock strokeWidth={1.5} className="w-3 h-3 text-hue-purple shrink-0" />
                </span>
              )}
              {/* Shown where the lock would have been, so "why is this one not masked" is
                  answered where the reader already looks for whether it is. */}
              {exemptReason !== undefined && (
                <span title={exemptReason}>
                  <LockOpen strokeWidth={1.5} className="w-3 h-3 text-fg-muted shrink-0" />
                </span>
              )}
            </span>
            <button
              type="button"
              aria-label={`${field}${declaredType ? `, ${declaredType}` : ""}${
                column.getIsSorted() ? `, sorted ${column.getIsSorted() === "asc" ? "ascending" : "descending"}` : ""
              }`}
              title="Sort"
              className={cn(
                "shrink-0 p-0.5 rounded transition-colors hover:text-fg-secondary",
                column.getIsSorted()
                  ? "text-brand"
                  : "opacity-0 group-hover/header:opacity-100 focus-visible:opacity-100",
              )}
              onClick={() => column.toggleSorting(column.getIsSorted() === "asc")}
            >
              {column.getIsSorted() === "asc" && <ArrowUp className="w-3 h-3" />}
              {column.getIsSorted() === "desc" && <ArrowDown strokeWidth={1.5} className="w-3 h-3" />}
              {!column.getIsSorted() && <ArrowUpDown strokeWidth={1.5} className="w-3 h-3" />}
            </button>
          </>
        );
      },
      cell: ({ row, column, getValue }) => {
        const val = getValue();
        // A pending change is addressed by its position in `result.rows`, not by the one
        // the filtered table is iterating, so the lookup here and the edit `commitEdit`
        // emits both go through the map rather than through `row.index`.
        // `row.index` only where `result.rows` holds this very row at that index, which is
        // every row with no filter; the map answers the rest. Under a filter `row.index` is
        // the position the map exists to stop using, and trusting it without that check would
        // restore the wrong-row write in the one path that reaches the database. Filtering keeps
        // the row objects, so a miss cannot happen, and if it ever did, -1 addresses no row and the
        // apply refuses rather than writing somewhere.
        const sourceIndex = resolveSourceIndex(row.original, row.index);
        const pendingChange = getCellChange(sourceIndex, column.id);

        // Apply masking if enabled
        const sensitivePattern = sensitiveColumns.get(column.id);
        // Addressed through the map for the same reason a pending change is: a reveal
        // keyed by the filtered position was handed to whichever row later sat there, so
        // changing a filter inside the 10s window put another row's sensitive value on
        // screen unmasked.
        const cellKey = `${sourceIndex}:${column.id}`;
        const isRevealed = revealedCells.has(cellKey);
        const { value: displayValue, isMasked } = getDisplayedCellValue(sourceIndex, row.original, column.id);

        if (isMasked) {
          return (
            <div className={cn("w-full flex gap-1 group/cell", valueFlow, wrapText ? "items-start" : "items-center")}>
              <span className="text-fg-muted italic">{String(displayValue)}</span>
              {userCanReveal && (
                <button
                  className="opacity-0 group-hover/cell:opacity-100 transition-opacity p-0.5 rounded hover:bg-hue-purple-tint/10"
                  onClick={(e) => {
                    e.stopPropagation();
                    revealCell(cellKey);
                  }}
                  title="Reveal value (10s)"
                >
                  <Eye className="w-3 h-3 text-hue-purple" />
                </button>
              )}
            </div>
          );
        }

        // Show revealed cell with lock indicator
        if (effectiveMaskingEnabled && sensitivePattern && isRevealed) {
          const { display, className } = formatCellValue(
            displayValue,
            renderContextFor(result.vectorColumns, column.id),
          );
          return (
            <div className={cn("w-full flex gap-1", valueFlow, wrapText ? "items-start" : "items-center")}>
              <span className={className}>{display}</span>
              <Lock strokeWidth={1.5} className="w-2.5 h-2.5 text-hue-purple/50 shrink-0" />
            </div>
          );
        }

        // Show pending change value
        const { display, className } = formatCellValue(displayValue, renderContextFor(result.vectorColumns, column.id));
        // The whole value, for a cell its width cuts short; the copy form, so a binary or vector
        // preview reads in full here too.
        const tooltip = valueTooltip(formatCellCopy(displayValue, renderContextFor(result.vectorColumns, column.id)));

        // No editor is opened unless editing is on: the commit paths above already
        // required it, so without this a cell offered an input whose edit was
        // silently discarded, including where the provider declares no inline row
        // editing at all (issue #269).
        const editRefusal = editRefusals.get(column.id);
        if (!editingEnabled || editRefusal !== undefined) {
          return (
            <div
              className={cn("w-full", valueFlow, pendingChange && "bg-warning-tint/10 rounded px-0.5")}
              title={editingEnabled ? editRefusal : undefined}
            >
              {/* A refused cell's tooltip is the reason it cannot be edited; the value's own
                  would sit on top of it wherever the pointer is over the text. */}
              <span
                className={cn(className, pendingChange && "text-warning")}
                title={editingEnabled ? undefined : tooltip}
              >
                {display}
              </span>
            </div>
          );
        }

        return (
          <div
            className={cn("w-full cursor-text", valueFlow, pendingChange && "bg-warning-tint/10 rounded px-0.5")}
            onDoubleClick={() => {
              setEditingCell({ rowIndex: sourceIndex, columnId: column.id });
              setEditValue(pendingChange ? pendingChange.newValue : String(val ?? ""));
            }}
          >
            <span className={cn(className, pendingChange && "text-warning")} title={tooltip}>
              {display}
            </span>
          </div>
        );
      },
      size: initialColumnSizes.get(field),
      minSize: RESULT_COLUMN_MIN_SIZE,
      maxSize: RESULT_COLUMN_RESIZE_MAX_SIZE,
    }));

    return [detailColumn, ...fieldColumns];
  }, [
    detailColumnId,
    initialColumnSizes,
    result.rows.length,
    wrapText,
    result.fields,
    maskedSortFns,
    valueSortFns,
    result.columnTypes,
    result.vectorColumns,
    effectiveMaskingEnabled,
    sensitiveColumns,
    maskingExempt,
    editingEnabled,
    editRefusals,
    getCellChange,
    getDisplayedCellValue,
    resolveSourceIndex,
    revealedCells,
    userCanReveal,
    revealCell,
  ]);

  /**
   * The hidden fields, for the strip. `false` is hidden and anything else is visible,
   * which is TanStack's convention and the reason this is derived here rather than in
   * the strip: the strip asks "which are hidden", not "what does the table store".
   */
  const hiddenColumns = useMemo(
    () => new Set(Object.keys(columnVisibility).filter((field) => columnVisibility[field] === false)),
    [columnVisibility],
  );

  /**
   * The fields every view that does NOT go through the table instance renders (#870).
   *
   * Three readers: the mobile table's header and body loops, which map fields directly,
   * and the card view, which picks its preview fields from the list it is handed. All
   * three used `result.fields`, so column visibility reached the desktop grid alone and
   * one hidden column meant two different answers on one result depending on the
   * breakpoint or the view toggle. They read this instead, which also makes the
   * sticky-first-column rule at `idx === 0` follow the first column that is there.
   */
  const visibleFields = useMemo(
    () => result.fields.filter((field) => !hiddenColumns.has(field)),
    [result.fields, hiddenColumns],
  );

  const toggleColumn = useCallback((field: string) => {
    setColumnVisibility((current) => ({ ...current, [field]: current[field] === false }));
  }, []);

  /**
   * The rows handed to the table: the rows themselves while no comparator is masked, and a fresh
   * array for each set of masked comparators.
   * TanStack caches the sorted rows on the sorting state and the rows it was given, never on
   * a column's sort function, so turning masking on under an active sort kept the clear-value
   * order on screen (#1491). Same row objects in the same order, so `row.index` and
   * `row.original` mean what they did.
   */
  const tableData = useMemo(
    () => (maskedSortFns.size === 0 ? filteredRows : filteredRows.slice()),
    [filteredRows, maskedSortFns],
  );

  const table = useTable({
    features: tableFeatureSet,
    data: tableData,
    columns,
    state: {
      sorting,
      columnVisibility,
    },
    onSortingChange: setSorting,
    onColumnVisibilityChange: setColumnVisibility,
    columnResizeMode: "onChange",
  });

  const cardContainerRef = useRef<HTMLDivElement>(null);
  const mobileTableContainerRef = useRef<HTMLDivElement>(null);

  const { rows } = table.getRowModel();

  const rowVirtualizer = useScrollVirtualizer({
    count: rows.length,
    getScrollElement: () => tableContainerRef.current,
    estimateSize: () => 36,
    overscan: 10,
  });

  const cardVirtualizer = useScrollVirtualizer({
    count: result.rows.length,
    getScrollElement: () => cardContainerRef.current,
    estimateSize: () => 160,
    overscan: 5,
  });

  const mobileTableVirtualizer = useScrollVirtualizer({
    count: result.rows.length,
    getScrollElement: () => mobileTableContainerRef.current,
    estimateSize: () => 48,
    overscan: 5,
  });

  // A range is stored by its corner ids and drawn over the rows in display order, so new rows, a
  // sort or a hidden column would redraw the same corners around different cells. The selection
  // ends with any of them. The table's own `autoResetCellSelection` covers new rows too, but only
  // on its next row-model pass, which can leave the old range drawn over the new result.
  // Through a stable callback on purpose: the React adapter hands back a new `table` wrapper on
  // every render, so naming `table` in the list would clear the selection on every render.
  const resetSelection = useStableCallback(() => table.resetCellSelection(true));
  useEffect(() => {
    resetSelection();
  }, [tableData, sorting, columnVisibility, resetSelection]);

  /*
    The cell editor unmounts on Enter or Escape and leaves focus on the page body, where the
    arrows would stop moving the selection until the grid is clicked again. Focus is handed
    back only from there: an edit committed by clicking somewhere else leaves focus where the
    click put it. Not done in the editor's key handler, because moving focus there blurs the
    input first, and its blur commits the edit a second time.
  */
  const wasEditing = useRef(false);
  useEffect(() => {
    if (editingCell !== null) {
      wasEditing.current = true;
      return;
    }
    if (wasEditing.current && document.activeElement === document.body) tableContainerRef.current?.focus();
    wasEditing.current = false;
  }, [editingCell]);

  const rowIndexById = useMemo(() => new Map(rows.map((row, index) => [row.id, index])), [rows]);

  /** Where a range corner sits on screen, as a row position and a position among the visible fields. */
  const pointOf = (rowId: string, columnId: string): GridPoint | undefined => {
    const row = rowIndexById.get(rowId);
    const column = visibleFields.indexOf(columnId);
    return row === undefined || column < 0 ? undefined : { row, column };
  };

  const activeRange = (): CellSelectionRange | undefined => table.state.cellSelection.at(-1);

  const rangeBetween = (anchor: GridPoint, focus: GridPoint): CellSelectionRange => ({
    anchorRowId: rows[anchor.row].id,
    anchorColumnId: visibleFields[anchor.column],
    focusRowId: rows[focus.row].id,
    focusColumnId: visibleFields[focus.column],
  });

  /**
   * The selection's rectangles as the text a copy writes, in the order the reader sees.
   *
   * Each cell reads through `getCopyCellValue`, the reading Copy Cell has always used: the mask
   * of a masked cell, a pending edit's new value, and the whole of a binary or vector value
   * rather than its preview.
   */
  const selectionRegions = (withHeaders: boolean): ClipboardRegion[] => {
    const columnsInOrder = table.getVisibleLeafColumns();
    return table.getCellSelectionBounds().map((bound) => {
      const fields = columnsInOrder
        .slice(bound.minColumnIndex, bound.maxColumnIndex + 1)
        .map((column) => column.id)
        .filter((id) => id !== detailColumnId);
      const regionRows = rows.slice(bound.minRowIndex, bound.maxRowIndex + 1).map((row) => {
        const sourceIndex = resolveSourceIndex(row.original, row.index);
        return fields.map((field) => getCopyCellValue(sourceIndex, row.original, field));
      });
      return withHeaders ? { headers: fields, rows: regionRows } : { rows: regionRows };
    });
  };

  const copySelection = (withHeaders: boolean) => {
    copyToClipboard(selectionClipboardText(selectionRegions(withHeaders)), "Selection");
  };

  /**
   * Ctrl+C / Cmd+C, through the browser's own copy event rather than `navigator.clipboard`:
   * the event's clipboard works over plain HTTP too, where the API is undefined (#389).
   * A text box inside the grid (a filter, the cell editor) keeps the browser's copy.
   */
  const handleGridCopy = (event: React.ClipboardEvent<HTMLDivElement>) => {
    if ((event.target as HTMLElement).closest("input, textarea")) return;
    const count = table.getSelectedCellCount();
    if (count === 0) return;
    event.clipboardData.setData("text/plain", selectionClipboardText(selectionRegions(false)));
    event.preventDefault();
    toast.success(count === 1 ? "Cell copied to clipboard" : `${count} cells copied to clipboard`);
  };

  const scrollCellIntoView = (point: GridPoint) => {
    rowVirtualizer.scrollToIndex(point.row);
    const container = tableContainerRef.current;
    const column = table.getColumn(visibleFields[point.column]);
    if (!container || !column) return;
    // The row-number column is sticky, so a cell under it is as hidden as one past the edge.
    const start = column.getStart() - rowGutterWidth(result.rows.length);
    const end = column.getStart() + column.getSize();
    if (start < container.scrollLeft) container.scrollLeft = start;
    else if (end > container.scrollLeft + container.clientWidth) container.scrollLeft = end - container.clientWidth;
  };

  /** Opens the cell editor where a double-click would have: editing on, the column writable, the cell unmasked. */
  const startEditing = (row: (typeof rows)[number], field: string) => {
    if (!editingEnabled || editRefusals.has(field)) return;
    const sourceIndex = resolveSourceIndex(row.original, row.index);
    if (getDisplayedCellValue(sourceIndex, row.original, field).isMasked) return;
    const pendingChange = getCellChange(sourceIndex, field);
    const value = Object.hasOwn(row.original, field) ? row.original[field] : undefined;
    setEditingCell({ rowIndex: sourceIndex, columnId: field });
    setEditValue(pendingChange ? pendingChange.newValue : String(value ?? ""));
  };

  /**
   * Hands the editor's text to the pending changes when it differs from the cell's value, or from an edit pending there,
   * which the cell's own value typed back takes away, then closes the editor.
   * `sourceIndex` is the row's place in `result.rows`, for the reason the cell's own pending-change lookup uses it.
   */
  const commitEdit = (sourceIndex: number, columnId: string, originalValue: unknown) => {
    const changed = editValue !== String(originalValue ?? "") || getCellChange(sourceIndex, columnId) !== undefined;
    if (changed && onCellChange && editingEnabled) {
      onCellChange({
        rowIndex: sourceIndex,
        columnId,
        originalValue,
        newValue: editValue,
        row: result.rows[sourceIndex],
      });
    }
    setEditingCell(null);
  };

  const handleGridKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    // Keys typed into a filter or the cell editor belong to that box.
    if (event.target !== event.currentTarget) return;
    const command = gridKeyCommand(event);
    if (command === null || rows.length === 0 || visibleFields.length === 0) return;
    event.preventDefault();

    const active = activeRange();
    const anchor = active && pointOf(active.anchorRowId, active.anchorColumnId);
    const focus = active && pointOf(active.focusRowId, active.focusColumnId);

    switch (command.kind) {
      case "move": {
        if (!anchor || !focus) {
          // Nothing selected yet: the first move lands on the first cell, as in a spreadsheet.
          table.setFocusedCell(rows[0].id, visibleFields[0]);
          scrollCellIntoView({ row: 0, column: 0 });
          return;
        }
        const page = Math.max(1, Math.floor((tableContainerRef.current?.clientHeight ?? 0) / DESKTOP_ROW_HEIGHT) - 1);
        const size = { rows: rows.length, columns: visibleFields.length, page };
        const target = gridKeyTarget(command.step, command.extend ? focus : anchor, size);
        if (command.extend) {
          const { focusRowId, focusColumnId } = rangeBetween(anchor, target);
          table.setCellSelection((old) => [...old.slice(0, -1), { ...old[old.length - 1], focusRowId, focusColumnId }]);
        } else {
          table.setFocusedCell(rows[target.row].id, visibleFields[target.column]);
        }
        scrollCellIntoView(target);
        return;
      }
      case "selectAll":
        table.selectAllCells();
        return;
      case "selectRows":
        if (anchor && focus) {
          table.selectCellRange(
            rangeBetween({ row: anchor.row, column: 0 }, { row: focus.row, column: visibleFields.length - 1 }),
          );
        }
        return;
      case "selectColumns":
        if (anchor && focus) {
          table.selectCellRange(
            rangeBetween({ row: 0, column: anchor.column }, { row: rows.length - 1, column: focus.column }),
          );
        }
        return;
      case "edit":
        if (anchor) startEditing(rows[anchor.row], visibleFields[anchor.column]);
        return;
      case "clear":
        table.resetCellSelection(true);
        return;
    }
  };

  /**
   * A press on a column's name selects the column, and on a row number the row: Shift extends
   * from the active range's anchor and Ctrl or Cmd adds a rectangle, as a press on a cell does.
   * A press on a control inside the header (sort, filter, the detail button, a resize handle)
   * is that control's.
   */
  const selectLine = (event: React.MouseEvent, line: { column: number } | { row: number }) => {
    if (event.button !== 0 || rows.length === 0) return;
    if ((event.target as HTMLElement).closest("button, input, [data-resize-handle]")) return;
    event.preventDefault();
    tableContainerRef.current?.focus();
    const active = activeRange();
    const from = event.shiftKey && active ? pointOf(active.anchorRowId, active.anchorColumnId) : undefined;
    const lastRow = rows.length - 1;
    const lastColumn = visibleFields.length - 1;
    const range =
      "column" in line
        ? rangeBetween({ row: 0, column: from?.column ?? line.column }, { row: lastRow, column: line.column })
        : rangeBetween({ row: from?.row ?? line.row, column: 0 }, { row: line.row, column: lastColumn });
    table.selectCellRange(range, { mode: event.ctrlKey || event.metaKey ? "include" : "replace" });
  };

  /** Double-click on a resize handle: as wide as the header and the loaded values need, as in a spreadsheet. */
  const fitColumnToContent = (field: string) => {
    const width = getContentFitColumnSize(
      field,
      declaredTypeOf(result.columnTypes, field),
      effectiveMaskingEnabled && sensitiveColumns.has(field),
      cellDisplayTexts(
        rows.map((row) => row.original),
        field,
      ),
      RESULT_COLUMN_RESIZE_MAX_SIZE,
    );
    table.setColumnSizing((old) => ({ ...old, [field]: width }));
  };

  const selectedCellCount = table.getSelectedCellCount();
  const selectedColumnIds = new Set(table.getCellSelectionColumnIds());
  const selectedRowIds = new Set(table.getCellSelectionRowIds());

  const selectionMenuItems =
    selectedCellCount > 0 ? (
      <>
        {selectedCellCount > 1 && (
          <ContextMenuItem onClick={() => copySelection(false)}>Copy Selection</ContextMenuItem>
        )}
        <ContextMenuItem onClick={() => copySelection(true)}>
          {selectedCellCount > 1 ? "Copy Selection with Headers" : "Copy with Headers"}
        </ContextMenuItem>
      </>
    ) : undefined;

  /**
   * THE PAGE-TWO OFFER, or undefined where there is none (#816).
   *
   * One value rather than the same three-way conjunction written out at each use, and
   * that is the whole point: the control and the ordering notice below are two statements
   * about the SAME offer, and written separately they drift. The notice is the one that
   * goes wrong quietly: an auto-limited unordered result that fits in a single page
   * announces that order across pages is not guaranteed, beside no control, about a page
   * that does not exist.
   *
   * `pageOfferFor` and not an inline conjunction because the export dialog asks the same
   * question one layer up (`src/lib/export/scope.ts`), about the same rows.
   */
  const pageOffer = pageOfferFor(result.pagination, supportsResultPagination, onLoadMore);

  /**
   * Whether to state, once, that order across pages is not guaranteed.
   *
   * Studio will not inject, require or suggest an `ORDER BY` to paginate: on a table of
   * millions of rows a sort can be fatal, and paying for it is the user's call. Without
   * one the engine may return rows that repeat or are skipped between pages. That is
   * accepted, not blocked, but it must not pretend to be the ordered case.
   *
   * Unknown statement or grammar, no claim: with no `resultQuery`, or no `resultGrammar` to
   * read it under, the surface cannot read the order, and staying quiet is the guess that
   * does not reassure.
   */
  const orderAcrossPagesUnspecified =
    pageOffer !== undefined &&
    resultQuery !== undefined &&
    resultGrammar !== null &&
    !hasResultOrder(resultQuery, resultGrammar);

  if (!result || result.rows.length === 0) {
    // A warning here is the whole story: an engine can answer 200 with every
    // segment unavailable, and the stats bar that normally carries the badge is
    // not rendered in this state - so the notices are shown outright.
    const emptyWarnings = result?.warnings ?? [];
    const affected = affectedRowsLabel(result);
    return (
      <div className="h-full flex flex-col items-center justify-center p-8 text-center text-fg-subtle animate-in fade-in zoom-in-95 duration-500">
        <div className="w-16 h-16 rounded-2xl bg-panel flex items-center justify-center mb-6 border border-hairline shadow-2xl">
          <span className="text-2xl text-fg-muted">&#x2205;</span>
        </div>
        <p className="text-xs font-medium text-fg-tertiary">{affected ?? emptyHeadline(result)}</p>
        {emptyWarnings.length > 0 && (
          <div className="mt-3 max-w-[280px] text-xs text-warning leading-relaxed">
            <p className="font-medium">{ENGINE_WARNINGS_LABEL}</p>
            <ul className="mt-1 space-y-1">
              {emptyWarnings.map((warning, idx) => (
                <li key={idx}>{describeWarning(warning)}</li>
              ))}
            </ul>
          </div>
        )}
        {/*
          NOT BESIDE A WARNING, because the two contradict each other. The panel above may be the
          engine's own account of why there are no rows - that a node keeps no history, for
          example - and "the operation was
          successful" under it tells the reader the opposite of what they just read. Measured in a
          browser on a history read of a node that keeps none, in both themes. The hint is for the
          case it was written for: an answer with nothing to say about itself.
        */}
        {affected === undefined && emptyWarnings.length === 0 && (
          <p className="text-xs text-fg-subtle mt-2 max-w-[280px] leading-relaxed">{EMPTY_RESULT_HINT}</p>
        )}
        {onAskAgent && <AskAgentButton label={ASK_ABOUT_RESULT} onPress={onAskAgent} className="mt-3" />}
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full bg-sunken">
      <StatsBar
        result={result}
        filteredRowCount={filteredRows.length}
        activeFilterCount={activeFilterCount}
        onClearFilters={handleClearFilters}
        viewMode={viewMode}
        onSetViewMode={handleSetViewMode}
        wrapText={wrapText}
        onToggleWrapText={() => {
          // Both virtualizers cache every row they measured. Dropping the cache on each
          // toggle is what lets rows grown while wrapping shrink back once it is off.
          rowVirtualizer.measure();
          mobileTableVirtualizer.measure();
          setWrapText((value) => !value);
        }}
        hasSensitive={hasSensitive}
        effectiveMaskingEnabled={effectiveMaskingEnabled}
        userCanToggle={userCanToggle}
        onToggleMasking={onToggleMasking}
        editingEnabled={editingEnabled}
        pendingChanges={pendingChanges}
        onApplyChanges={onApplyChanges}
        onDiscardChanges={onDiscardChanges}
        orderAcrossPagesUnspecified={orderAcrossPagesUnspecified}
        pageOffer={pageOffer}
        isLoadingMore={isLoadingMore}
        hiddenColumns={hiddenColumns}
        onToggleColumn={toggleColumn}
        onAskAgent={onAskAgent}
      />

      <div ref={cardContainerRef} className={cn("flex-1 overflow-auto p-4 md:hidden", viewMode !== "card" && "hidden")}>
        <div style={{ height: `${cardVirtualizer.getTotalSize()}px`, position: "relative" }}>
          {cardVirtualizer.getVirtualItems().map((virtualRow) => (
            <ContextMenu key={virtualRow.index}>
              <ContextMenuTrigger asChild>
                <div
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    right: 0,
                    height: `${virtualRow.size}px`,
                    transform: `translateY(${virtualRow.start}px)`,
                    padding: "4px 0",
                  }}
                  onContextMenu={() => setContextCell(null)}
                >
                  <ResultCard
                    row={result.rows[virtualRow.index]}
                    fields={visibleFields}
                    primaryColumn={primaryColumn}
                    idColumn={idColumn}
                    index={virtualRow.index}
                    onSelect={() => setSelectedRow({ row: result.rows[virtualRow.index], index: virtualRow.index })}
                    maskingActive={effectiveMaskingEnabled}
                    sensitiveColumns={sensitiveColumns}
                    vectorColumns={result.vectorColumns}
                  />
                </div>
              </ContextMenuTrigger>
              {renderCopyMenu(result.rows[virtualRow.index], virtualRow.index)}
            </ContextMenu>
          ))}
        </div>
      </div>

      <div
        ref={mobileTableContainerRef}
        className={cn("flex-1 overflow-auto md:hidden", viewMode !== "table" && "hidden")}
      >
        <div className="min-w-max">
          <div className="sticky top-0 z-20 bg-raised flex">
            {visibleFields.map((field, idx) => {
              const isSensitive = effectiveMaskingEnabled && sensitiveColumns.has(field);
              const exemptReason = effectiveMaskingEnabled ? maskingExempt.get(field) : undefined;
              const declaredType = declaredTypeOf(result.columnTypes, field);
              return (
                <div
                  key={field}
                  // The type stays a tooltip here: this table sizes header and body cells
                  // from their own content, so visible type text would push the header out
                  // of step with the rows below it. The desktop table shares one measured
                  // width and can afford the visible span.
                  title={declaredType}
                  className={cn(
                    "h-10 px-4 flex items-center gap-1 border-r border-b border-hairline text-xs uppercase font-mono text-fg-muted bg-raised whitespace-nowrap",
                    idx === 0 && "sticky left-0 z-30 bg-raised shadow-[2px_0_8px_rgba(0,0,0,0.3)]",
                    "min-w-[120px]",
                  )}
                >
                  {field}
                  {/* A title on a non-focusable element is unreachable by touch and
                      unreliable for assistive tech, so the type also ships as
                      screen-reader text - same treatment as the warnings badge. */}
                  {declaredType && <span className="sr-only">, {declaredType}</span>}
                  {isSensitive && <Lock strokeWidth={1.5} className="w-2.5 h-2.5 text-hue-purple" />}
                  {exemptReason !== undefined && (
                    <>
                      <LockOpen strokeWidth={1.5} className="w-2.5 h-2.5 text-fg-muted" />
                      <span className="sr-only">, {exemptReason}</span>
                    </>
                  )}
                </div>
              );
            })}
          </div>

          <div
            style={{
              height: `${mobileTableVirtualizer.getTotalSize()}px`,
              position: "relative",
            }}
          >
            {mobileTableVirtualizer.getVirtualItems().map((virtualRow) => {
              const row = result.rows[virtualRow.index];
              return (
                <ContextMenu key={virtualRow.index}>
                  <ContextMenuTrigger asChild>
                    <button
                      type="button"
                      data-index={virtualRow.index}
                      style={{
                        position: "absolute",
                        top: 0,
                        left: 0,
                        right: 0,
                        ...(wrapText ? { minHeight: "48px" } : { height: `${virtualRow.size}px` }),
                        transform: `translateY(${virtualRow.start}px)`,
                      }}
                      ref={wrapText ? mobileTableVirtualizer.measureElement : undefined}
                      className="flex hover:bg-brand-tint/[0.03] transition-colors border-b border-hairline cursor-pointer text-left"
                      onClick={() => setSelectedRow({ row, index: virtualRow.index })}
                      onContextMenu={(event) => {
                        if (event.target === event.currentTarget) setContextCell(null);
                      }}
                    >
                      {visibleFields.map((field, idx) => {
                        const { value: cellValue, isMasked } = getDisplayedCellValue(virtualRow.index, row, field);
                        const { display: displayValue, className: formattedClassName } = formatCellValue(
                          cellValue,
                          renderContextFor(result.vectorColumns, field),
                        );
                        const className = isMasked ? "text-fg-muted italic" : formattedClassName;

                        return (
                          <div
                            key={field}
                            className={cn(
                              "px-4 py-3 border-r border-hairline text-xs font-mono overflow-hidden flex min-w-[120px]",
                              wrapText
                                ? "whitespace-pre-wrap break-words items-start"
                                : "h-full whitespace-nowrap items-center",
                              idx === 0 && "sticky left-0 z-10 bg-sunken shadow-[2px_0_8px_rgba(0,0,0,0.3)]",
                            )}
                            onContextMenu={() => setContextCell({ rowIndex: virtualRow.index, field })}
                          >
                            <span className={className}>{displayValue}</span>
                          </div>
                        );
                      })}
                    </button>
                  </ContextMenuTrigger>
                  {renderCopyMenu(row, virtualRow.index)}
                </ContextMenu>
              );
            })}
          </div>
        </div>
      </div>

      {/* One keyboard stop for the whole grid, as in a spreadsheet: the arrows move the
          active cell inside it, and Tab leaves it rather than walking every cell. */}
      <div
        ref={tableContainerRef}
        data-desktop-grid=""
        role="grid"
        tabIndex={0}
        aria-multiselectable="true"
        aria-rowcount={rows.length + 1}
        aria-colcount={visibleFields.length + 1}
        className="hidden md:block flex-1 overflow-auto editor-scrollbar outline-none"
        onKeyDown={handleGridKeyDown}
        onCopy={handleGridCopy}
      >
        <div className="min-w-max">
          {/* oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- the rows are virtualized: absolutely placed, transformed flex rows that table layout cannot hold, so the WAI-ARIA grid roles go on divs. */}
          <div role="row" aria-rowindex={1} className="sticky top-0 z-20 bg-raised flex">
            {table.getHeaderGroups().map((headerGroup) =>
              headerGroup.headers.map((header) => {
                const isRowDetail = header.column.id === detailColumnId;
                const isSelectedColumn = !isRowDetail && selectedColumnIds.has(header.column.id);
                return (
                  <div
                    key={header.id}
                    // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- see the header row above.
                    role="columnheader"
                    // Focusable as the grid pattern asks, but never focused by a press: the press
                    // handler keeps focus on the grid, where the keyboard is read.
                    tabIndex={-1}
                    {...(isRowDetail ? { "data-row-detail-header": "" } : { "aria-selected": isSelectedColumn })}
                    style={{ width: header.getSize(), minWidth: header.getSize() }}
                    className={cn(
                      "h-10 flex items-center border-r border-b border-hairline text-xs uppercase font-mono text-fg-muted bg-raised relative group shrink-0 select-none",
                      isRowDetail ? "px-2 justify-center sticky left-0 z-10" : "px-4",
                      isSelectedColumn && "text-fg bg-brand-tint/10",
                    )}
                    onMouseDown={
                      isRowDetail
                        ? undefined
                        : (event) => selectLine(event, { column: visibleFields.indexOf(header.column.id) })
                    }
                  >
                    {header.isPlaceholder ? null : isRowDetail ? (
                      flexRender(header.column.columnDef.header, header.getContext())
                    ) : (
                      <div
                        className="flex items-center gap-1 select-none group/header w-full"
                        ref={activeFilterCol === header.column.id ? filterPanelRef : undefined}
                      >
                        {flexRender(header.column.columnDef.header, header.getContext())}
                        <ColumnFilter
                          field={header.column.id}
                          value={columnFilters.get(header.column.id) ?? ""}
                          open={activeFilterCol === header.column.id}
                          onToggle={() =>
                            setActiveFilterCol(activeFilterCol === header.column.id ? null : header.column.id)
                          }
                          onChange={(value) => setFilterValue(header.column.id, value)}
                          onClose={() => setActiveFilterCol(null)}
                        />
                      </div>
                    )}

                    {/* A column pinned to one width has no handle to drag: rendering one
                        would offer a drag that `enableResizing: false` then refuses. */}
                    {header.column.getCanResize() && (
                      <div
                        aria-hidden="true"
                        data-resize-handle=""
                        onMouseDown={header.getResizeHandler()}
                        onTouchStart={header.getResizeHandler()}
                        onDoubleClick={(event) => {
                          event.preventDefault();
                          event.stopPropagation();
                          fitColumnToContent(header.column.id);
                        }}
                        className={cn(
                          "absolute right-0 top-0 h-full w-1 cursor-col-resize hover:bg-brand-tint/50 transition-colors",
                          header.column.getIsResizing() ? "bg-brand-tint w-1" : "bg-transparent",
                        )}
                      />
                    )}
                  </div>
                );
              }),
            )}
          </div>

          {/* `select-none`: a drag here selects cells, and the browser's text highlight on top
              of it would show a second, different selection. */}
          <div className="select-none" style={{ height: `${rowVirtualizer.getTotalSize()}px`, position: "relative" }}>
            {rowVirtualizer.getVirtualItems().map((virtualRow) => {
              const row = rows[virtualRow.index];
              const sourceIndex = resolveSourceIndex(row.original, row.index);
              const isSelectedRow = selectedRowIds.has(row.id);
              return (
                <ContextMenu key={row.id}>
                  <ContextMenuTrigger asChild>
                    <div
                      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- see the header row above.
                      role="row"
                      aria-rowindex={virtualRow.index + 2}
                      data-index={virtualRow.index}
                      ref={wrapText ? rowVirtualizer.measureElement : undefined}
                      style={{
                        // A fixed height is all measureElement would ever read back, so a
                        // wrapping row sizes to its content and reports that instead.
                        ...(wrapText ? { minHeight: "36px" } : { height: `${virtualRow.size}px` }),
                        transform: `translateY(${virtualRow.start}px)`,
                        position: "absolute",
                        top: 0,
                        left: 0,
                      }}
                      className="flex group hover:bg-brand-tint/[0.03] transition-colors border-b border-hairline"
                      onContextMenu={(event) => {
                        if (event.target === event.currentTarget) setContextCell(null);
                      }}
                    >
                      {row.getVisibleCells().map((cell) => {
                        const isRowDetail = cell.column.id === detailColumnId;
                        const isSelected = !isRowDetail && cell.getIsSelected();
                        const startSelection = cell.getSelectionStartHandler();
                        return (
                          // oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- the role is gridcell or rowheader, chosen per column; the rule cannot read a conditional role.
                          <div
                            key={cell.id}
                            role={isRowDetail ? "rowheader" : "gridcell"}
                            aria-selected={isRowDetail ? isSelectedRow : isSelected}
                            style={{ width: cell.column.getSize(), minWidth: cell.column.getSize() }}
                            className={cn(
                              "py-2 border-r border-hairline text-xs font-mono overflow-hidden group-hover:border-hairline-strong flex shrink-0",
                              wrapText
                                ? "whitespace-pre-wrap break-words items-start"
                                : "h-full whitespace-nowrap items-center",
                              // Sticky with the header above it, so the control is still
                              // there once a wide result has been scrolled sideways.
                              isRowDetail
                                ? cn(
                                    "px-1 justify-between gap-1 sticky left-0 z-10 bg-sunken",
                                    isSelectedRow && "bg-brand-tint/10",
                                  )
                                : "px-4",
                              isSelected && "bg-brand-tint/15",
                              !isRowDetail && cell.getIsFocused() && "ring-1 ring-inset ring-brand",
                            )}
                            onMouseDown={(event) => {
                              if (isRowDetail) {
                                selectLine(event, { row: virtualRow.index });
                                return;
                              }
                              // A right press opens the menu over the selection it is in, and a
                              // press on a control or in the editor is that control's.
                              if (event.button !== 0) return;
                              if ((event.target as HTMLElement).closest("button, input")) return;
                              startSelection(event);
                            }}
                            onMouseEnter={isRowDetail ? undefined : cell.getSelectionExtendHandler()}
                            // The detail control is not a value, so right-clicking it offers
                            // the row and nothing to copy out of that column.
                            onContextMenu={() => {
                              setContextCell(isRowDetail ? null : { rowIndex: sourceIndex, field: cell.column.id });
                              // Outside the selection, a right-click moves it here first, so the
                              // menu's Copy Selection means the cell the pointer is on.
                              if (!isRowDetail && !isSelected) table.setFocusedCell(row.id, cell.column.id);
                            }}
                          >
                            {isRowDetail && (
                              <span data-row-number="" className="text-[0.625rem] text-fg-muted tabular-nums">
                                {virtualRow.index + 1}
                              </span>
                            )}
                            {editingCell?.rowIndex === sourceIndex && editingCell.columnId === cell.column.id ? (
                              <CellEditor
                                value={editValue}
                                onChange={setEditValue}
                                onCommit={() => commitEdit(sourceIndex, cell.column.id, cell.getValue())}
                                onCancel={() => setEditingCell(null)}
                              />
                            ) : (
                              flexRender(cell.column.columnDef.cell, cell.getContext())
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </ContextMenuTrigger>
                  {renderCopyMenu(row.original, sourceIndex, selectionMenuItems)}
                </ContextMenu>
              );
            })}
          </div>
        </div>
      </div>

      {selectedRow && (
        <RowDetailSheet
          row={selectedRow.row}
          fields={result.fields}
          isOpen={!!selectedRow}
          onClose={() => setSelectedRow(null)}
          rowIndex={selectedRow.index}
          maskingActive={effectiveMaskingEnabled}
          sensitiveColumns={sensitiveColumns}
          allowReveal={userCanReveal}
          vectorColumns={result.vectorColumns}
        />
      )}
    </div>
  );
}
