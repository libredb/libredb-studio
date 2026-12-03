/**
 * A cell is data in the results area: markup in a text cell or inside an object cell renders as text in the grid's
 * card, in the desktop grid's cell function and in the row detail, whichever engine answered the row. The row here is
 * planted and names no engine.
 *
 * The desktop grid lays its rows out through a virtualizer that renders none in happy-dom unless the module is replaced;
 * each of its cells renders `formatCellValue(value, renderContextFor(...)).display` as a React text child, so the grid's
 * cell is held at that function, and ResultCard renders the same function into the DOM.
 */
import "../../setup-dom";
import "../../helpers/mock-sonner";
import "../../helpers/mock-navigation";

import React from "react";
import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, render } from "@testing-library/react";
import { ResultCard } from "@/components/results-grid/ResultCard";
import { RowDetailSheet } from "@/components/results-grid/RowDetailSheet";
import { formatCellValue, renderContextFor } from "@/components/results-grid/utils";

const MARKUP = "<img src=x onerror=alert(1)>";
const FIELDS = ["position", "body", "attributes"];

/** A planted row: a text cell and an object cell each holding markup. */
const markupRow = (): Record<string, unknown> => ({ position: "42", body: MARKUP, attributes: { note: MARKUP } });

afterEach(() => {
  cleanup();
});

describe("markup in a cell renders as text", () => {
  test("in the grid's card, as the primary value and as a preview field", () => {
    const { container } = render(
      <ResultCard
        row={markupRow()}
        fields={FIELDS}
        primaryColumn="body"
        idColumn="position"
        index={0}
        onSelect={mock(() => {})}
      />,
    );
    expect(container.querySelector("img")).toBeNull();
    expect(container.textContent).toContain(MARKUP);
  });

  test("in the desktop grid's cell function, a text cell and an object cell alike", () => {
    const row = markupRow();
    for (const field of ["body", "attributes"]) {
      const { display } = formatCellValue(row[field], renderContextFor(undefined, field));
      expect({ field, holds: display.includes(MARKUP) }).toEqual({ field, holds: true });
    }
  });

  test("in the row detail, a text cell and an object cell alike", () => {
    render(<RowDetailSheet row={markupRow()} fields={FIELDS} isOpen onClose={mock(() => {})} rowIndex={0} />);
    expect(document.body.querySelector("img")).toBeNull();
    expect(document.body.textContent).toContain(MARKUP);
    // The object cell is shown as its JSON, so its markup is the escaped string of it.
    expect(document.body.textContent).toContain(JSON.stringify({ note: MARKUP }, null, 2).split("\n")[1]?.trim());
  });
});
