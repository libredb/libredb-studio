/**
 * The grid's renderers and the row detail on the cells of a provider package's page, as the browser holds them: the
 * rows the real editor page body answers, through the route's JSON (`packageBodyRows` in
 * tests/helpers/package-cells.ts). Each cell draws as the same data from a legacy provider draws.
 */
import "../../setup-dom";
import "../../helpers/mock-sonner";
import "../../helpers/mock-navigation";

import React from "react";
import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, render } from "@testing-library/react";
import { RowDetailSheet } from "@/components/results-grid/RowDetailSheet";
import { classifyValue } from "@/components/results-grid/renderers/classify";
import { getRenderer } from "@/components/results-grid/renderers/registry";
import {
  CELL_BIG_DIGITS,
  CELL_BYTES_HEX,
  CELL_INSTANT_TEXT,
  packageBodyRows,
  TAGGED_COLUMNS,
  taggedRow,
} from "../../helpers/package-cells";

mock.module("@/components/ui/sheet", () => ({
  Sheet: ({ open, children }: { open: boolean; children: React.ReactNode }) =>
    open ? React.createElement("div", { "data-testid": "sheet" }, children) : null,
  SheetContent: ({ children }: { children: React.ReactNode }) =>
    React.createElement("div", { "data-testid": "sheet-content" }, children),
  SheetHeader: ({ children }: { children: React.ReactNode }) => React.createElement("div", {}, children),
  SheetTitle: ({ children }: { children: React.ReactNode }) => React.createElement("h2", {}, children),
}));

mock.module("@/components/ui/scroll-area", () => ({
  ScrollArea: ({ children }: { children: React.ReactNode }) => React.createElement("div", {}, children),
}));

/** The one row a browser holds of a package's page of `taggedRow`. */
const browserRow = (): Record<string, unknown> => packageBodyRows(TAGGED_COLUMNS, [taggedRow()])[0] ?? {};

/** The grid cell's text of `value`, by the renderer its kind selects. */
const cellText = (value: unknown): string => getRenderer(classifyValue(value)).renderCompact(value).display;

afterEach(() => {
  cleanup();
});

describe("a provider package's cells in the results grid", () => {
  test("a package engine's blob draws as binary, never as an object", () => {
    const row = browserRow();
    expect(classifyValue(row.blob)).toBe("binary");
    expect(cellText(row.blob)).toBe(CELL_BYTES_HEX);

    const { queryByText } = render(
      <RowDetailSheet
        row={row}
        fields={TAGGED_COLUMNS.map((column) => column.name)}
        isOpen
        onClose={mock(() => {})}
        rowIndex={0}
      />,
    );
    expect(queryByText(CELL_BYTES_HEX)).not.toBeNull();
  });

  test("a package engine's non-finite number, 64-bit integer and instant draw as their text", () => {
    const row = browserRow();
    expect([row.nan, row.inf, row.ninf, row.big, row.at].map((value) => classifyValue(value))).toEqual([
      "scalar",
      "scalar",
      "scalar",
      "scalar",
      "scalar",
    ]);
    expect([row.nan, row.inf, row.ninf, row.big, row.at].map(cellText)).toEqual([
      "NaN",
      "Infinity",
      "-Infinity",
      CELL_BIG_DIGITS,
      CELL_INSTANT_TEXT,
    ]);
    // The object whose keys are exactly $ and v is a JSON value of the engine's, drawn as JSON.
    expect(classifyValue(row.doc)).toBe("json");
    expect(cellText(row.doc)).toBe('{"$":"bytes","v":"3q2+7w=="}');
  });
});
