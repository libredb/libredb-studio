import "../../setup-dom";

import React from "react";
import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { type AgentResultRows, ResultCard } from "@/components/agent/ResultCard";
import { visibleColumns } from "@/components/agent/result-columns";
import type { AgentTurnFact, AgentTurnResult } from "@/components/agent/turn-types";
import { DEFAULT_MASKING_CONFIG } from "@/lib/data-masking";
import { turnResult } from "../../helpers/agent-turn";

afterEach(cleanup);

const held = (rows: Record<string, unknown>[], over: Partial<Extract<AgentResultRows, { state: "held" }>> = {}) =>
  ({
    state: "held",
    result: { rows, fields: Object.keys(rows[0] ?? { name: 1, total: 1 }), rowCount: rows.length, executionTime: 1 },
    readAgainAt: null,
    ...over,
  }) as AgentResultRows;

const TWO = [
  { name: "Acme", total: 48210 },
  { name: "Birch Ltd", total: 39004 },
];

const card = (
  rows: AgentResultRows,
  over: {
    result?: Partial<AgentTurnResult>;
    facts?: readonly AgentTurnFact[];
    onShowAll?: () => void;
    onReadAgain?: () => void;
    onOpenInTab?: (statement: string) => void;
  } = {},
) =>
  render(
    <ResultCard
      result={turnResult(over.result)}
      rows={rows}
      facts={over.facts ?? []}
      masking={DEFAULT_MASKING_CONFIG}
      onShowAll={over.onShowAll}
      onReadAgain={over.onReadAgain}
      onOpenInTab={over.onOpenInTab}
    />,
  );
const cells = (container: Element) => [...container.querySelectorAll("td")].map((cell) => cell.textContent);

describe("the rows of an answer", () => {
  test("a table shows its rows and says how many", () => {
    const { container, queryByRole } = card(held(TWO), { onShowAll: () => {} });
    expect([...container.querySelectorAll("th")].map((head) => head.textContent)).toEqual(["name", "total"]);
    expect(cells(container)).toEqual(["Acme", "48210", "Birch Ltd", "39004"]);
    expect(container.textContent).toContain("2 rows");
    expect(queryByRole("button", { name: /^Show all/ })).toBeNull();
  });

  test("five rows are shown of more, and Show all opens the rest", () => {
    const onShowAll = mock(() => {});
    const ten = Array.from({ length: 10 }, (_, index) => ({ name: `c${index}`, total: index }));
    const { container, getByRole } = card(held(ten), { result: { rowCount: 10 }, onShowAll });
    expect(container.querySelectorAll("tbody tr")).toHaveLength(5);
    expect(container.textContent).toContain("5 of 10 rows shown");
    fireEvent.click(getByRole("button", { name: "Show all 10 rows" }));
    expect(onShowAll).toHaveBeenCalledTimes(1);
  });

  test("columns that do not fit are named, and Show all opens them too", () => {
    const wide = Object.fromEntries(Array.from({ length: 12 }, (_, index) => [`column_${index}`, "some longer value"]));
    const { container, getByRole } = card(held([wide]), { result: { rowCount: 1 }, onShowAll: () => {} });
    const shown = container.querySelectorAll("th").length;
    expect(shown).toBeLessThan(12);
    expect(container.textContent).toContain(`${12 - shown} more columns: column_${shown}, `);
    expect(getByRole("button", { name: "Show all 12 columns" })).toBeTruthy();
  });

  test("a card that is measured narrower shows fewer columns", () => {
    const measured = spyOn(globalThis, "ResizeObserver").mockImplementation(function (
      this: unknown,
      report: ResizeObserverCallback,
    ) {
      const observer = {
        observe: () => report([{ contentRect: { width: 60 } } as ResizeObserverEntry], observer as never),
        disconnect: () => {},
      };
      return observer;
    } as never);
    try {
      const { container } = card(held(TWO), { onShowAll: () => {} });
      expect([...container.querySelectorAll("th")].map((head) => head.textContent)).toEqual(["name"]);
      expect(container.textContent).toContain("1 more column: total");
    } finally {
      measured.mockRestore();
    }
  });

  test("a chart the answer asked for is offered", () => {
    const chart = { type: "bar", x: "name", y: ["total"] } as never;
    expect(
      card(held(TWO), { result: { chart }, onShowAll: () => {} }).getByRole("button", { name: "Show chart" }),
    ).toBeTruthy();
  });

  test("a cell its row does not have is empty when its column is called constructor", () => {
    const { container } = card(held([{ id: 1, constructor: "Lotus" }, { id: 2 }]));
    expect(cells(container)).toEqual(["1", "Lotus", "2", "NULL"]);
  });

  test("a masked column is masked", () => {
    const { container } = card(held([{ name: "Acme", email: "ada@example.com" }]), { result: { rowCount: 1 } });
    expect(container.textContent).not.toContain("ada@example.com");
    expect(cells(container)[0]).toBe("Acme");
  });

  test("a column the server exempts keeps its value, and one shown to somebody who may see all does too", () => {
    const rows = [{ email: "ada@example.com" }];
    const exempt = held(rows, { maskingExemptColumns: { column: "^email$", reason: "generated" } });
    expect(cells(card(exempt).container)).toEqual(["ada@example.com"]);
    cleanup();
    const { container } = render(<ResultCard result={turnResult()} rows={held(rows)} facts={[]} masking={null} />);
    expect(cells(container)).toEqual(["ada@example.com"]);
  });

  test("a value the database sent is text", () => {
    const { container } = card(held([{ name: "<img src=x>" }]));
    expect(container.querySelector("img")).toBeNull();
  });

  test("a query that found nothing says so and draws no table", () => {
    const { container } = card(held([]), { result: { rowCount: 0 } });
    expect(container.querySelector("table")).toBeNull();
    expect(container.textContent).toContain("The query ran and found no rows.");
  });

  test("a fact about the rows stands under them, not in a fold", () => {
    const { container } = card(held(TWO), { facts: [{ kind: "part-read", shown: 40, rowCount: 200 }] });
    expect(container.textContent).toContain("The model read 40 of these 200 rows.");
  });

  test("the query is in a fold that says whether it is open, with its buttons", () => {
    const onOpenInTab = mock((_: string) => {});
    const { container, getByRole } = card(held(TWO), { onOpenInTab });
    const fold = getByRole("button", { name: "Query" });
    expect(fold.getAttribute("aria-expanded")).toBe("false");
    expect(container.querySelector("pre")).toBeNull();
    fireEvent.click(fold);
    expect(fold.getAttribute("aria-expanded")).toBe("true");
    expect(container.querySelector("pre")?.textContent).toBe("select name, total from orders");
    fireEvent.click(getByRole("button", { name: "Open in new tab" }));
    expect(onOpenInTab).toHaveBeenCalledWith("select name, total from orders");
    expect(getByRole("button", { name: "Copy" })).toBeTruthy();
  });

  test("a reading without a query has no fold and no buttons for one", () => {
    const { queryByRole } = card(held(TWO), { result: { statement: null, kind: "activity" }, onOpenInTab: () => {} });
    expect(queryByRole("button")).toBeNull();
  });
});

describe("rows that are not on the page", () => {
  test("they are being read, or could not be read", () => {
    expect(card({ state: "reading" }).container.textContent).toContain("Reading the rows.");
    cleanup();
    expect(card({ state: "unreadable", sentence: null }).container.textContent).toContain(
      "The rows could not be read.",
    );
    cleanup();
    const sentence = 'relation "orders" does not exist';
    expect(card({ state: "unreadable", sentence }).container.textContent).toContain(sentence);
  });

  test("rows that are gone are read again only by a press", () => {
    const onReadAgain = mock(() => {});
    const { container, getByRole } = card({ state: "released" }, { onReadAgain });
    expect(container.textContent).toContain("The rows are no longer held.");
    expect(onReadAgain).not.toHaveBeenCalled();
    fireEvent.click(getByRole("button", { name: "Read the rows again" }));
    expect(onReadAgain).toHaveBeenCalledTimes(1);
    cleanup();
    expect(card({ state: "released" }).queryByRole("button", { name: "Read the rows again" })).toBeNull();
  });

  test("rows that were read again say when", () => {
    expect(card(held(TWO, { readAgainAt: "14:02" })).container.textContent).toContain(
      "Read again at 14:02. They may differ from the answer above.",
    );
  });
});

describe("the columns that fit", () => {
  test("as many as the width holds, and always one", () => {
    const columns = [
      ["id", "1"],
      ["name", "Acme"],
      ["note", "a".repeat(80)],
    ];
    expect(visibleColumns(columns, 1_000)).toBe(3);
    expect(visibleColumns(columns, 150)).toBe(2);
    expect(visibleColumns(columns, 10)).toBe(1);
    expect(visibleColumns([], 100)).toBe(0);
  });
});
