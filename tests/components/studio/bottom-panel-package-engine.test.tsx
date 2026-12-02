/**
 * The standalone results panel renders a provider package engine's rows: `BottomPanel` reads the grammar its grid reads
 * the result's statement under from the connection's served engine's catalog entry (`sqlTextOf`), which serves the
 * engine's declared SQL text only where a register row reviewed its grammar (docs/providers/CONTRACT.md, C-116). So a
 * package engine whose entry serves its grammar is told when a paged result has no order, as a bundled engine is, and
 * the grid claims no row order for one whose entry serves none, where the published by-type `ResultsGrid` refused its
 * type.
 *
 * The real panel and the real grid render here. Beyond the DOM, the toasts and navigation, only the virtualizer is
 * replaced, by one that lays out every row, since the test DOM measures no size and the real one would render none.
 */
import "../../setup-dom";
import "../../helpers/mock-sonner";
import "../../helpers/mock-navigation";

import { afterEach, describe, expect, mock, test } from "bun:test";
import React from "react";
import { cleanup } from "@testing-library/react";
import type { ClientCatalog } from "@/lib/catalog/client-catalog";
import type { ProviderCapabilities } from "@/lib/db/types";
import type { DatabaseConnection, QueryResult } from "@/lib/types";
import { renderWithEngineCatalog } from "../../helpers/engine-catalog";
import { plantedSqlEngine } from "../../helpers/planted-sql-engine";

mock.module("@tanstack/react-virtual", () => ({
  useVirtualizer: (opts: { count: number }) => ({
    getVirtualItems: () =>
      Array.from({ length: opts.count }, (_, i) => ({ index: i, start: i * 36, size: 36, key: i })),
    getTotalSize: () => opts.count * 36,
    measureElement: () => {},
    measure: () => {},
    scrollToIndex: () => {},
  }),
}));

const { BottomPanel } = await import("@/components/studio/BottomPanel");

/** The order notice's sentence, as the grid's stats bar prints it for a screen reader. */
const ORDER_NOTICE = /Without an ORDER BY the engine may return rows that repeat or are skipped between pages/;

/** One full page of rows, with a next page on offer. */
const PAGED_RESULT: QueryResult = {
  rows: Array.from({ length: 3 }, (_, i) => ({ id: i + 1, name: `planted row ${i + 1}` })),
  fields: ["id", "name"],
  rowCount: 3,
  executionTime: 1,
  pagination: { limit: 3, offset: 0, hasMore: true, totalReturned: 3, wasLimited: true },
};

const CAPABILITIES: ProviderCapabilities = {
  queryLanguage: "json",
  supportsExplain: false,
  supportsExternalQueryLimiting: false,
  supportsInlineRowEdit: false,
  supportsMaintenance: false,
  maintenanceOperations: [],
  supportsConnectionString: false,
  schemaRefreshPattern: "",
  defaultPort: null,
  supportsResultPagination: true,
};

/** The results panel over `PAGED_RESULT` from a statement with no ORDER BY, on a connection of type `type`. */
function renderResults(type: string, catalog?: ClientCatalog) {
  const connection = {
    id: `bp-${type}`,
    name: `Connection ${type}`,
    type,
    createdAt: new Date("2025-01-01T00:00:00Z"),
  } as unknown as DatabaseConnection;
  const props = {
    mode: "results",
    onSetMode: mock(() => {}),
    result: PAGED_RESULT,
    explainPlan: undefined,
    explainQuery: "",
    resultQuery: "SELECT * FROM items",
    runError: undefined,
    schema: [],
    schemaContext: "[]",
    activeConnection: connection,
    metadata: { capabilities: CAPABILITIES },
    historyKey: 0,
    savedKey: 0,
    maskingEnabled: false,
    onToggleMasking: undefined,
    userRole: "user",
    maskingConfig: {
      enabled: false,
      patterns: [],
      roleSettings: {
        admin: { canToggle: true, canReveal: true },
        user: { canToggle: false, canReveal: false },
      },
    },
    editingEnabled: false,
    pendingChanges: [],
    onCellChange: mock(() => {}),
    onApplyChanges: mock(() => {}),
    onDiscardChanges: mock(() => {}),
    onLoadQuery: mock(() => {}),
    onLoadMore: mock(() => {}),
    isLoadingMore: false,
    onExportResults: mock(() => {}),
    onCopyResults: mock(() => {}),
  };
  return renderWithEngineCatalog(
    <BottomPanel {...(props as unknown as React.ComponentProps<typeof BottomPanel>)} />,
    catalog === undefined ? {} : { catalog },
  );
}

afterEach(() => cleanup());

describe("the results panel on a provider package engine's connection", () => {
  test("a package engine whose entry serves its grammar is told when a paged result has no order, and one whose entry serves none is claimed nothing", () => {
    const reviewed = plantedSqlEngine();
    expect(reviewed.engine.sqlText).not.toBeNull();
    const served = renderResults(reviewed.engine.id, reviewed.catalog);
    expect(served.getAllByText("planted row 1").length).toBeGreaterThan(0);
    expect(served.queryAllByText(ORDER_NOTICE).length).toBeGreaterThan(0);
    cleanup();

    const unreviewed = plantedSqlEngine({ reviewed: false });
    expect(unreviewed.engine.sqlText).toBeNull();
    const none = renderResults(unreviewed.engine.id, unreviewed.catalog);
    expect(none.getAllByText("planted row 1").length).toBeGreaterThan(0);
    expect(none.queryAllByText(ORDER_NOTICE)).toHaveLength(0);
  });

  test("a bundled engine's result keeps its order notice, read under Studio's grammar row", () => {
    const { getAllByText, queryAllByText } = renderResults("postgres");
    expect(getAllByText("planted row 1").length).toBeGreaterThan(0);
    expect(queryAllByText(ORDER_NOTICE).length).toBeGreaterThan(0);
  });
});
