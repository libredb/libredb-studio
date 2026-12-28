import { type RefObject, useEffect, useRef, useState } from "react";
import { formatCellValue, renderContextFor } from "@/components/results-grid/utils";
import { Button } from "@/components/ui/button";
import { CARD_ROWS } from "@/lib/agent/run-answer";
import { type MaskingConfig, maskValueByPattern } from "@/lib/data-masking";
import { splitMaskedColumns } from "@/lib/db/masking-exemption";
import type { ProviderCapabilities } from "@/lib/db/types";
import { cellOf } from "@/lib/export/csv";
import type { QueryResult } from "@/lib/types";
import { cn } from "@/lib/utils";
import {
  BUTTONS,
  moreColumns,
  readAgainAt as readAgainSentence,
  READING_ROWS,
  RESULT_NAME,
  rowCount,
  ROWS_NOT_HELD,
  ROWS_UNREADABLE,
  showAllColumns,
  showAllRows,
} from "./copy";
import { Fold } from "./Fold";
import { FactLines } from "./Notice";
import { QueryButtons, QueryText } from "./QueryCard";
import { visibleColumns, WIDEST_COLUMN_PX } from "./result-columns";
import type { AgentTurnFact, AgentTurnResult } from "./turn-types";

/** Where the rows of a result are: the page reads them from the server, which holds them for a while only. */
export type AgentResultRows =
  | { readonly state: "reading" }
  | {
      readonly state: "held";
      readonly result: QueryResult;
      /** The columns the masking rules leave alone, as the server grants them to the engine that was read. */
      readonly maskingExemptColumns?: ProviderCapabilities["maskingExemptColumns"];
      /** The time of a second reading, by a press, after the first rows were gone. */
      readonly readAgainAt: string | null;
    }
  /** Nobody asked for them yet: an answer from further up, whose rows are read when the person wants them. */
  | { readonly state: "unasked" }
  | { readonly state: "released" }
  /** `sentence` is the server's own, where it said why. */
  | { readonly state: "unreadable"; readonly sentence: string | null };

/** The width of a card in a panel of 400 px, until the page has measured it. */
const ASSUMED_WIDTH_PX = 350;

function useWidth(element: RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(ASSUMED_WIDTH_PX);
  useEffect(() => {
    if (element.current === null) return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(element.current);
    return () => observer.disconnect();
  }, [element]);
  return width;
}

interface Cell {
  readonly text: string;
  readonly className: string;
}

/** The cells of the shown rows as the grid writes them, a masked column masked. */
function cellsOf(
  { rows, fields, vectorColumns }: QueryResult,
  exempt: ProviderCapabilities["maskingExemptColumns"],
  masking: MaskingConfig | null,
): Cell[][] {
  const masked = masking === null ? undefined : splitMaskedColumns(fields, masking, exempt).masked;
  return rows.slice(0, CARD_ROWS).map((row) =>
    fields.map((field): Cell => {
      const value = cellOf(row, field);
      const pattern = masked?.get(field);
      if (pattern !== undefined)
        return { text: maskValueByPattern(value, pattern), className: "italic text-fg-tertiary" };
      const { display, className } = formatCellValue(value, renderContextFor(vectorColumns, field));
      return { text: display, className: cn(className, typeof value === "number" && "text-right tabular-nums") };
    }),
  );
}

function Rows({
  rows: { result, maskingExemptColumns },
  masking,
  chart,
  onShowAll,
}: {
  readonly rows: Extract<AgentResultRows, { state: "held" }>;
  readonly masking: MaskingConfig | null;
  readonly chart: boolean;
  readonly onShowAll: (() => void) | undefined;
}) {
  const box = useRef<HTMLDivElement>(null);
  const width = useWidth(box);
  const { fields } = result;
  const total = result.rows.length;
  const cells = cellsOf(result, maskingExemptColumns, masking);
  const shown = visibleColumns(
    fields.map((field, column) => [field, ...cells.map((row) => row[column].text)]),
    width,
  );
  const hidden = fields.slice(shown);
  const showAll = total > CARD_ROWS ? showAllRows(total) : hidden.length > 0 ? showAllColumns(fields.length) : null;
  const buttons = [...(showAll === null ? [] : [showAll]), ...(chart ? [BUTTONS.showChart] : [])];

  return (
    <div ref={box} className="space-y-1.5">
      {total > 0 && (
        <table className="w-full text-xs text-fg">
          <thead>
            <tr className="border-b border-hairline-strong">
              {fields.slice(0, shown).map((field, column) => (
                <th
                  key={field}
                  scope="col"
                  title={field}
                  className={cn(
                    "truncate px-2 py-1 font-medium text-fg-secondary",
                    cells[0][column].className.includes("text-right") ? "text-right" : "text-left",
                  )}
                  style={{ maxWidth: WIDEST_COLUMN_PX }}
                >
                  {field}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {cells.map((row, index) => (
              <tr key={index} className="border-b border-hairline last:border-0">
                {row.slice(0, shown).map(({ text, className }, column) => (
                  <td
                    key={fields[column]}
                    title={text}
                    className={cn("truncate px-2 py-1", className)}
                    style={{ maxWidth: WIDEST_COLUMN_PX }}
                  >
                    {text}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {hidden.length > 0 && <p className="break-words px-2 text-xs text-fg-tertiary">{moreColumns(hidden)}</p>}
      <div className="flex flex-wrap items-center justify-between gap-2 px-2 text-xs text-fg-secondary">
        <span>{rowCount(cells.length, total)}</span>
        {onShowAll !== undefined && buttons.length > 0 && (
          <span className="flex gap-1.5">
            {buttons.map((label) => (
              <Button
                key={label}
                type="button"
                variant="outline"
                size="sm"
                className="h-7 px-2.5 text-xs"
                onClick={onShowAll}
              >
                {label}
              </Button>
            ))}
          </span>
        )}
      </div>
    </div>
  );
}

/** What stands where the rows would, and the button that brings them where one does. */
function NoRows({
  says,
  button,
  onPress,
}: {
  readonly says: string;
  readonly button: string;
  readonly onPress: (() => void) | undefined;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 px-2 text-xs text-fg-secondary">
      <span className="min-w-0 break-words">{says}</span>
      {onPress !== undefined && (
        <Button type="button" variant="outline" size="sm" className="h-7 px-2.5 text-xs" onClick={onPress}>
          {button}
        </Button>
      )}
    </div>
  );
}

/** The result an answer opens with: its first rows, what is known about them, and the query they came from. */
export function ResultCard({
  result,
  rows,
  facts,
  masking,
  onShowAll,
  onRead,
  onReadAgain,
  onOpenInTab,
}: {
  readonly result: AgentTurnResult;
  readonly rows: AgentResultRows;
  readonly facts: readonly AgentTurnFact[];
  /** The masking rules that hold for this person, null where none does. */
  readonly masking: MaskingConfig | null;
  readonly onShowAll?: () => void;
  /** Reads the held rows of an answer whose rows nobody asked for, or that could not be read. */
  readonly onRead?: () => void;
  /** Runs the query once more. Left out where the result has no query that can run again. */
  readonly onReadAgain?: () => void;
  readonly onOpenInTab?: (statement: string) => void;
}) {
  const { statement, chart } = result;
  return (
    <div className="space-y-1.5" data-testid="agent-result-card">
      <fieldset
        aria-label={RESULT_NAME}
        className="min-w-0 space-y-1.5 rounded-md border border-hairline-strong py-1.5"
      >
        {rows.state === "held" && <Rows rows={rows} masking={masking} chart={chart !== null} onShowAll={onShowAll} />}
        {rows.state === "held" && rows.readAgainAt !== null && (
          <p className="px-2 text-xs text-fg-secondary">{readAgainSentence(rows.readAgainAt)}</p>
        )}
        {rows.state === "reading" && <p className="px-2 text-xs text-fg-secondary">{READING_ROWS}</p>}
        {rows.state === "unasked" && (
          <NoRows says={rowCount(result.rowCount, result.rowCount)} button={BUTTONS.show} onPress={onRead} />
        )}
        {rows.state === "unreadable" && (
          <NoRows says={rows.sentence ?? ROWS_UNREADABLE} button={BUTTONS.show} onPress={onRead} />
        )}
        {rows.state === "released" && <NoRows says={ROWS_NOT_HELD} button={BUTTONS.readAgain} onPress={onReadAgain} />}
        {statement !== null && (
          <div className="px-2">
            <Fold label={BUTTONS.query}>
              <div className="space-y-1.5">
                <QueryText statement={statement} />
                {/* A statement the agent sent was let through as a read. */}
                <QueryButtons statement={statement} effect="read" onOpenInTab={onOpenInTab} />
              </div>
            </Fold>
          </div>
        )}
      </fieldset>
      <FactLines facts={facts} />
    </div>
  );
}
