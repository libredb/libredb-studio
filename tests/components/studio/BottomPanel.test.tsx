import "../../setup-dom";
import "../../helpers/mock-sonner";
import "../../helpers/mock-navigation";

import { mock } from "bun:test";
import { setupRechartssMock } from "../../helpers/mock-monaco";

// Setup recharts mock before component imports
setupRechartssMock();

// ---- Mock all child components rendered by BottomPanel ----

// Captured rather than merely rendered: the agent-hydration tests assert WHICH
// result the grid was handed, which a bare marker element cannot show.
let capturedResultsGridProps: Record<string, unknown> = {};

mock.module("@/components/results-grid/ResultsGridView", () => ({
  ResultsGridView: (props: Record<string, unknown>) => {
    // oxlint-disable-next-line typescript/no-require-imports
    const React = require("react");
    capturedResultsGridProps = props;
    // The grid throwing while it builds its columns, the way TanStack Table's production
    // build does for a column with an empty id: no message at all.
    if ((props.result as { fields?: string[] } | undefined)?.fields?.includes("__grid_throws__")) throw new Error("");
    return React.createElement("div", { "data-testid": "resultsgrid" }, "ResultsGrid");
  },
}));

let capturedVisualExplainProps: Record<string, unknown> = {};

mock.module("@/components/VisualExplain", () => ({
  VisualExplainView: ({ onLoadQuery, ...rest }: Record<string, unknown>) => {
    // oxlint-disable-next-line typescript/no-require-imports
    const React = require("react");
    capturedVisualExplainProps = { onLoadQuery, ...rest };
    return React.createElement(
      "div",
      { "data-testid": "visualexplain" },
      "VisualExplain",
      React.createElement(
        "button",
        {
          "data-testid": "visualexplain-load-btn",
          onClick: () => (onLoadQuery as ((query: string) => void) | undefined)?.("SELECT 5"),
        },
        "Load",
      ),
    );
  },
}));

mock.module("@/components/QueryHistory", () => ({
  QueryHistory: ({ onSelectQuery }: Record<string, unknown>) => {
    // oxlint-disable-next-line typescript/no-require-imports
    const React = require("react");
    return React.createElement(
      "div",
      { "data-testid": "queryhistory" },
      "QueryHistory",
      React.createElement(
        "button",
        {
          "data-testid": "queryhistory-select-btn",
          onClick: () => (onSelectQuery as (query: string) => void)("SELECT 3"),
        },
        "Select",
      ),
    );
  },
}));

mock.module("@/components/SavedQueries", () => ({
  SavedQueries: ({ onSelectQuery }: Record<string, unknown>) => {
    // oxlint-disable-next-line typescript/no-require-imports
    const React = require("react");
    return React.createElement(
      "div",
      { "data-testid": "savedqueries" },
      "SavedQueries",
      React.createElement(
        "button",
        {
          "data-testid": "savedqueries-select-btn",
          onClick: () => (onSelectQuery as (query: string) => void)("SELECT 4"),
        },
        "Select",
      ),
    );
  },
}));

// Captured for the same reason the grid's props are: the charts view can be handed
// the tab's own result or a run's, with or without the chart the run composed, and
// only the props say which.
let capturedDataChartsProps: Record<string, unknown> = {};
// Every render, not only the last: the Dashboard draws one DataCharts per saved chart,
// and each card's props have to be checked on their own (#2281).
const dataChartsRenders: Record<string, unknown>[] = [];

mock.module("@/components/DataCharts", () => ({
  DataCharts: (props: Record<string, unknown>) => {
    // oxlint-disable-next-line typescript/no-require-imports
    const React = require("react");
    capturedDataChartsProps = props;
    dataChartsRenders.push(props);
    return React.createElement("div", { "data-testid": "datacharts" }, "DataCharts");
  },
}));

let capturedPivotTableProps: Record<string, unknown> = {};

mock.module("@/components/PivotTable", () => ({
  PivotTable: (props: Record<string, unknown>) => {
    // oxlint-disable-next-line typescript/no-require-imports
    const React = require("react");
    capturedPivotTableProps = props;
    const onLoadQuery = props.onLoadQuery as ((query: string) => void) | undefined;
    return React.createElement(
      "div",
      { "data-testid": "pivottable" },
      "PivotTable",
      React.createElement(
        "button",
        {
          "data-testid": "pivottable-load-btn",
          onClick: () => (onLoadQuery as ((query: string) => void) | undefined)?.("SELECT 2"),
        },
        "Load",
      ),
    );
  },
}));

/** A schema, and a connection type, the docs and diff views throw on: input one of them cannot draw. */
const SCHEMA_THROWS = "__schema_throws__";
const throwsOnSchema = (schema: unknown) =>
  Array.isArray(schema) && schema.some((object) => (object as { name?: string }).name === SCHEMA_THROWS);
const TYPE_THROWS = "__type_throws__";

let capturedDatabaseDocsProps: Record<string, unknown> = {};

mock.module("@/components/DatabaseDocs", () => ({
  DatabaseDocs: (props: Record<string, unknown>) => {
    capturedDatabaseDocsProps = props;
    // oxlint-disable-next-line typescript/no-require-imports
    const React = require("react");
    if (throwsOnSchema(props.schema) || props.databaseType === TYPE_THROWS) throw new Error("");
    return React.createElement(
      "div",
      { "data-testid": "databasedocs", "data-offers-ai-describe": String(props.offersAiDescribe) },
      "DatabaseDocs",
    );
  },
}));

let capturedSchemaDiffProps: Record<string, unknown> = {};

mock.module("@/components/SchemaDiff", () => ({
  SchemaDiff: (props: Record<string, unknown>) => {
    capturedSchemaDiffProps = props;
    // oxlint-disable-next-line typescript/no-require-imports
    const React = require("react");
    if (throwsOnSchema(props.schema) || (props.connection as { type?: string } | null)?.type === TYPE_THROWS) {
      throw new Error("");
    }
    return React.createElement("div", { "data-testid": "schemadiff" }, "SchemaDiff");
  },
}));

// Captured: the graph tests assert the masking inputs reach it exactly as they reach
// the grid. Its own behaviour is tested against a headless canvas in GraphView.test.tsx.
// A recorded exception to the graph view spec's "no mock.module() in new tests": the
// panel gives no way to hand GraphView its injectable canvas factory, and the real one
// needs a canvas happy-dom lacks, so the real view cannot render here. This file
// already replaces every other lazy view the same way, and runs in its own process.
let capturedGraphViewProps: Record<string, unknown> = {};

mock.module("@/components/results-graph/GraphView", () => ({
  GraphView: (props: Record<string, unknown>) => {
    // oxlint-disable-next-line typescript/no-require-imports
    const React = require("react");
    capturedGraphViewProps = props;
    return React.createElement("div", { "data-testid": "graphview" }, "GraphView");
  },
}));

// ---- Mock storage so the ChartDashboardLazy saved-charts grid is controllable ----

const mockGetSavedCharts = mock(() => [] as SavedChartConfig[]);

mock.module("@/lib/storage", () => ({
  storage: {
    getSavedCharts: mockGetSavedCharts,
  },
}));

// ---- Now import bun:test, testing-library, and the component ----

import { describe, test, expect, afterEach, beforeAll, spyOn } from "bun:test";
import { fireEvent, cleanup, act, within } from "@testing-library/react";
import { defaultClientCatalog, renderWithEngineCatalog as render } from "../../helpers/engine-catalog";
import { craftedCatalog } from "../../helpers/planted-editor-engine";
import userEvent from "@testing-library/user-event";
import React from "react";

import { BottomPanel } from "@/components/studio/BottomPanel";
import type { BottomPanelMode } from "@/components/studio/BottomPanel";
import type { SavedChartConfig } from "@/lib/types";
import { servedEngine } from "@/lib/catalog/client-catalog";
import { sqlTextOf } from "@/lib/db/sql-grammar";
import { sqlWritingOf } from "@/lib/db/sql-writing";

// =============================================================================
// BottomPanel Tests
// =============================================================================

function makeSavedChart(overrides: Partial<SavedChartConfig> = {}): SavedChartConfig {
  return {
    id: "chart-1",
    name: "Revenue Chart",
    chartType: "bar",
    xAxis: "month",
    yAxis: ["revenue"],
    createdAt: new Date("2026-01-01"),
    ...overrides,
  };
}

function createDefaultProps(overrides: Partial<Record<string, unknown>> = {}) {
  // The panel no longer receives the whole tab (X5), so a `currentTab` override is
  // unpacked into the granular fields the panel reads; the rest is spread untouched.
  const { currentTab, ...rest } = overrides;
  const tab = (currentTab ?? {}) as {
    query?: string;
    result?: unknown;
    runError?: string;
    resultQuery?: string;
    explainPlan?: unknown;
  };
  return {
    mode: "results" as BottomPanelMode,
    onSetMode: mock(() => {}),
    result: tab.result ?? null,
    explainPlan: tab.explainPlan,
    // The shell hands the statement only while the explain view is open (X5); a fixture
    // passes it regardless, since the panel reads it only in that view.
    explainQuery: tab.query ?? "SELECT 1",
    resultQuery: tab.resultQuery,
    runError: tab.runError,
    schema: [],
    schemaContext: "[]",
    activeConnection: null,
    metadata: null,
    offersAiDescribe: true,
    historyKey: 0,
    savedKey: 0,
    maskingEnabled: false,
    onToggleMasking: undefined,
    userRole: "admin",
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
    onLoadMore: undefined,
    isLoadingMore: false,
    onExportResults: mock(() => {}),
    onCopyResults: mock(() => {}),
    ...rest,
  };
}

const GRAPH_RESULT = {
  rows: [{ n: { "~graph": "node", elementId: "4:a", labels: ["Person"], properties: { name: "Alice" } } }],
  fields: ["n"],
  rowCount: 1,
  executionTime: 2,
};

describe("BottomPanel", () => {
  /*
    The panel's heavy views are code-split (`React.lazy` in BottomPanel.tsx), so the
    FIRST render of each one suspends while its dynamic import resolves. `React.lazy`
    caches that resolution on the lazy component itself, so mounting each one once here
    — inside an awaited `act` — is what lets the assertions below stay synchronous and,
    more importantly, stay independent of the order the tests happen to run in.
  */
  beforeAll(async () => {
    for (const mode of ["charts", "pivot", "docs", "schemadiff", "explain", "graph"] as const) {
      const props = createDefaultProps({ mode, currentTab: { result: GRAPH_RESULT } });
      await act(async () => {
        render(<BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />);
      });
    }
    cleanup();
  });

  afterEach(() => {
    cleanup();
    // ChartDashboard reads the saved charts through useSavedCharts, whose snapshot React
    // re-reads on every render (#2281). A persistent mockReturnValue reset here is what
    // keeps a populated fixture from silently becoming empty.
    mockGetSavedCharts.mockReturnValue([]);
  });

  test("renders tab buttons for all modes", () => {
    const props = createDefaultProps({
      metadata: { capabilities: { explainFormat: "postgres-json", supportsExplain: true } },
    });
    const { getByText, queryByText } = render(<BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />);

    const expectedLabels = ["Results", "Explain", "History", "Saved", "Charts", "Pivot", "Docs", "Diff", "Dashboard"];
    for (const label of expectedLabels) {
      const btn = getByText(label);
      expect(btn).not.toBeNull();
    }

    /*
      The ABSENCE is the assertion, and it is why this test names labels that should
      never appear again (#331 T2). Listing only what survives passes just as well when
      a removed tab is left behind or added back, which is the one thing this test is
      here to catch — the milestone's gate asks for the removal to be asserted rather
      than eyeballed. Found by review on #349.
    */
    for (const removed of ["NL2SQL", "Autopilot"]) {
      expect(queryByText(removed)).toBeNull();
    }
  });

  test("Explain tab is hidden when provider metadata lacks explainFormat", () => {
    const props = createDefaultProps(); // metadata: null
    const { queryByText } = render(<BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />);
    expect(queryByText("Explain")).toBeNull();
  });

  test("Explain tab is visible when provider declares explainFormat", () => {
    const props = createDefaultProps({
      metadata: { capabilities: { explainFormat: "postgres-json", supportsExplain: true } },
    });
    const { getByText } = render(<BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />);
    expect(getByText("Explain")).not.toBeNull();
  });

  test('Results tab is active by default when mode="results"', () => {
    const props = createDefaultProps({ mode: "results" });
    const { getByText } = render(<BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />);

    const resultsButton = getByText("Results").closest("button");
    expect(resultsButton).not.toBeNull();
    // Active tab should have the active class (the blue identity hue for results)
    expect(resultsButton!.className).toContain("text-hue-blue");
  });

  test("shows empty state placeholder when currentTab.result is null", () => {
    const props = createDefaultProps({ mode: "results" });
    const { getByText } = render(<BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />);

    // The empty state shows "Execute a query or check history"
    const emptyText = getByText("Execute a query or check history");
    expect(emptyText).not.toBeNull();
  });

  /**
   * A failed run shows its failure where the rows were, and in both shells: in a host that
   * mounts no Toaster this block is the only failure signal the embedded workspace's user
   * gets. It replaces the empty state too, which would otherwise read as "nothing ran".
   */
  test("a failed run renders its error in place of the grid", () => {
    const props = createDefaultProps({
      mode: "results",
      currentTab: {
        id: "tab-1",
        name: "Query 1",
        query: "SELEC * FROM x",
        result: null,
        runError: 'near "SELEC": syntax error',
        isExecuting: false,
        type: "sql" as const,
      },
    });
    const { getByTestId, queryByTestId, queryByText } = render(
      <BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />,
    );

    expect(getByTestId("run-failure").textContent).toContain("The query failed.");
    expect(getByTestId("run-failure-message").textContent).toBe('near "SELEC": syntax error');
    expect(queryByTestId("resultsgrid")).toBeNull();
    expect(queryByText("Execute a query or check history")).toBeNull();
    // Nothing to export: the rows that were on screen belonged to another statement.
    expect(queryByText("Export")).toBeNull();
  });

  /**
   * An engine's message can span lines with a caret under the failing name (Databend's `--> SQL:1:15` excerpt), and a
   * centred block would centre each line on its own, so the caret would point at another column. The block stays in
   * the middle of the panel; its lines start at one edge.
   */
  test("a multi-line error keeps its columns: its lines start at one edge, not each centred", () => {
    const runError =
      "Unknown table no_such_table\n--> SQL:1:15\n  |\n1 | SELECT * FROM no_such_table\n  |               ^^^^^^^^^^^^^";
    const props = createDefaultProps({
      mode: "results",
      currentTab: {
        id: "tab-1",
        name: "Query 1",
        query: "SELECT * FROM no_such_table",
        result: null,
        runError,
        isExecuting: false,
        type: "sql" as const,
      },
    });
    const { getByTestId } = render(<BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />);
    const message = getByTestId("run-failure-message");
    expect(message.textContent).toBe(runError);
    expect(message.className).toContain("text-left");
    expect(message.className).toContain("whitespace-pre-wrap");
  });

  /**
   * A script that stopped on a failing statement keeps the earlier statements' result AND says it
   * stopped (#1385). With no rows to show, the grid is left out: its "The operation was
   * successful" would contradict the failure.
   */
  describe("a script that stopped on a failing statement", () => {
    const scriptTab = (rows: Record<string, unknown>[]) => ({
      id: "tab-1",
      name: "Query 1",
      query: "SELECT 1 AS a; SELECT * FROM nope",
      result: { rows, fields: ["a"], rowCount: rows.length, executionTime: 5 },
      runError: "Statement 2 of 3 failed: unknown catalog item 'nope'\nSELECT * FROM nope",
      isExecuting: false,
      type: "sql" as const,
    });

    test("shows the failure above the earlier statement's rows", () => {
      const props = createDefaultProps({ mode: "results", currentTab: scriptTab([{ a: 1 }]) });
      const { getByTestId, queryByTestId } = render(
        <BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />,
      );

      expect(getByTestId("script-failure").textContent).toContain("The script stopped at a failing statement.");
      expect(getByTestId("script-failure-message").textContent).toContain("Statement 2 of 3 failed");
      expect(getByTestId("resultsgrid")).toBeTruthy();
      expect(queryByTestId("run-failure")).toBeNull();
    });

    test("leaves out an empty grid, so nothing says the operation was successful", () => {
      const props = createDefaultProps({ mode: "results", currentTab: scriptTab([]) });
      const { getByTestId, queryByTestId } = render(
        <BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />,
      );

      expect(getByTestId("script-failure-message").textContent).toContain("unknown catalog item");
      expect(queryByTestId("resultsgrid")).toBeNull();
    });

    test("a result without a run error shows no banner", () => {
      const tab = { ...scriptTab([{ a: 1 }]), runError: undefined };
      const props = createDefaultProps({ mode: "results", currentTab: tab });
      const { queryByTestId, getByTestId } = render(
        <BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />,
      );

      expect(queryByTestId("script-failure")).toBeNull();
      expect(getByTestId("resultsgrid")).toBeTruthy();
    });
  });

  test("tab click fires onSetMode with correct mode", () => {
    const onSetMode = mock(() => {});
    const props = createDefaultProps({ onSetMode });
    const { getByText } = render(<BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />);

    // Click the History tab
    const historyButton = getByText("History").closest("button");
    expect(historyButton).not.toBeNull();
    fireEvent.click(historyButton!);

    expect(onSetMode).toHaveBeenCalledTimes(1);
    expect(onSetMode).toHaveBeenCalledWith("history");
  });

  test('ResultsGrid renders when mode="results" and result exists', () => {
    const props = createDefaultProps({
      mode: "results",
      currentTab: {
        id: "tab-1",
        name: "Query 1",
        query: "SELECT 1",
        result: {
          rows: [{ id: 1, name: "test" }],
          fields: ["id", "name"],
          rowCount: 1,
          executionTime: 42,
        },
        isExecuting: false,
        type: "sql" as const,
      },
    });
    const { queryByTestId } = render(<BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />);

    const grid = queryByTestId("resultsgrid");
    expect(grid).not.toBeNull();
    expect(grid!.textContent).toBe("ResultsGrid");
  });

  /*
    One boundary holds every panel mode, and Studio renders one panel for every tab, so a
    result the grid cannot draw used to leave the chunk notice up for every later result,
    every mode and every tab until a reload (measured live with a SQL Server COUNT(*)).
  */
  describe("a result the grid cannot draw", () => {
    const BAD_RESULT = { rows: [{ x: 1 }], fields: ["__grid_throws__"], rowCount: 1, executionTime: 1 };
    const GOOD_RESULT = { rows: [{ id: 1 }], fields: ["id"], rowCount: 1, executionTime: 1 };

    test("is named a render error, then the next result is drawn", () => {
      const quiet = spyOn(console, "error").mockImplementation(() => {});
      try {
        const props = createDefaultProps({ mode: "results", currentTab: { result: BAD_RESULT } });
        const { getByTestId, queryByTestId, queryByText, rerender } = render(
          <BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />,
        );
        expect(getByTestId("render-error").textContent).toContain("This view could not be displayed.");
        expect(queryByTestId("chunk-error")).toBeNull();
        expect(queryByText("Reload")).toBeNull();

        const next = createDefaultProps({ mode: "results", currentTab: { result: GOOD_RESULT } });
        rerender(<BottomPanel {...(next as React.ComponentProps<typeof BottomPanel>)} />);
        expect(queryByTestId("render-error")).toBeNull();
        expect(getByTestId("resultsgrid")).toBeTruthy();
      } finally {
        quiet.mockRestore();
      }
    });

    test("another panel mode on the same result is drawn", () => {
      const quiet = spyOn(console, "error").mockImplementation(() => {});
      try {
        const props = createDefaultProps({ mode: "results", currentTab: { result: BAD_RESULT } });
        const { getByTestId, queryByTestId, rerender } = render(
          <BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />,
        );
        expect(getByTestId("render-error")).toBeTruthy();

        const history = createDefaultProps({ mode: "history", currentTab: { result: BAD_RESULT } });
        rerender(<BottomPanel {...(history as React.ComponentProps<typeof BottomPanel>)} />);
        expect(queryByTestId("render-error")).toBeNull();
        expect(getByTestId("queryhistory")).toBeTruthy();
      } finally {
        quiet.mockRestore();
      }
    });
  });

  /*
    The docs and diff views draw the schema, not the result, so a schema one of them cannot
    draw must not leave the notice up after the schema is refreshed or the connection changes.
  */
  describe.each([
    ["docs", "databasedocs"],
    ["schemadiff", "schemadiff"],
  ])("a schema the %s view cannot draw", (mode, testId) => {
    const BAD_SCHEMA = [{ name: SCHEMA_THROWS }];

    test("is followed by the refreshed schema", () => {
      const quiet = spyOn(console, "error").mockImplementation(() => {});
      try {
        const props = createDefaultProps({ mode, schema: BAD_SCHEMA });
        const { getByTestId, queryByTestId, rerender } = render(
          <BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />,
        );
        expect(getByTestId("render-error")).toBeTruthy();

        const next = createDefaultProps({ mode, schema: [{ name: "orders" }] });
        rerender(<BottomPanel {...(next as React.ComponentProps<typeof BottomPanel>)} />);
        expect(queryByTestId("render-error")).toBeNull();
        expect(getByTestId(testId)).toBeTruthy();
      } finally {
        quiet.mockRestore();
      }
    });

    test("is followed by another connection over the same schema", () => {
      const quiet = spyOn(console, "error").mockImplementation(() => {});
      try {
        const schema = [{ name: "orders" }];
        const broken = { id: "c1", name: "broken", type: TYPE_THROWS, createdAt: new Date(0) };
        const props = createDefaultProps({ mode, schema, activeConnection: broken });
        // The panel reads the active engine's catalog entry, so the catalog serves the broken type: a copy of a bundled
        // engine's entry under it, in the published catalog, which serves the other connection's PostgreSQL.
        const catalog = craftedCatalog(defaultClientCatalog(), (copy) => {
          const [first] = copy.engines;
          if (first === undefined) throw new Error("the bundled catalog serves no engine");
          copy.engines.push({ ...structuredClone(first), id: TYPE_THROWS });
        });
        const { getByTestId, queryByTestId, rerender } = render(
          <BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />,
          { catalog },
        );
        expect(getByTestId("render-error")).toBeTruthy();

        const other = { id: "c2", name: "other", type: "postgres", createdAt: new Date(0) };
        const next = createDefaultProps({ mode, schema, activeConnection: other });
        rerender(<BottomPanel {...(next as React.ComponentProps<typeof BottomPanel>)} />);
        expect(queryByTestId("render-error")).toBeNull();
        expect(getByTestId(testId)).toBeTruthy();
      } finally {
        quiet.mockRestore();
      }
    });
  });

  /**
   * THE PAGINATION SEAM (#816).
   *
   * This panel is the single place where a provider's `supportsResultPagination`, the
   * statement the rows came from and the dialect it is read under reach `ResultsGrid`,
   * and both shells go through it: `Studio` and `StudioWorkspace` each render this
   * component. Every other test in this change measures one side of the seam — the
   * providers declare the flag, `ResultsGridView` gates on a prop it is handed, `StatsBar`
   * renders an offer it is handed — and none of them can see the wiring between them.
   *
   * Measured: with `supportsResultPagination` replaced by a literal `false` at
   * `BottomPanel` in `BottomPanel.tsx` the whole suite stayed green, 18678 tests, because those lines
   * execute either way and 100% line coverage cannot tell a right value from a wrong one.
   * The Load More control could be dead on every engine, or offered on Cassandra, and
   * nothing would say so. That is acceptance criteria 1 and 4, so they are asserted here.
   */
  describe("what the grid is told about paging these rows (#816)", () => {
    const PAGED_RESULT = {
      rows: [{ id: 1 }],
      fields: ["id"],
      rowCount: 1,
      executionTime: 3,
      pagination: { limit: 50, offset: 0, hasMore: true, totalReturned: 1, wasLimited: true },
    };

    function pagedProps(capabilities: Record<string, unknown>, overrides: Record<string, unknown> = {}) {
      return createDefaultProps({
        mode: "results",
        activeConnection: { id: "c1", name: "conn", type: "postgres", createdAt: new Date(0) },
        metadata: { capabilities },
        currentTab: {
          id: "tab-1",
          name: "Query 1",
          query: "SELECT * FROM orders WHERE id > 5",
          resultQuery: "SELECT * FROM orders",
          result: PAGED_RESULT,
          isExecuting: false,
          type: "sql" as const,
        },
        onLoadMore: mock(() => {}),
        ...overrides,
      });
    }

    test("the flag the grid gates on is the provider's own", () => {
      const props = pagedProps({ supportsResultPagination: true });
      render(<BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />);

      expect(capturedResultsGridProps.supportsResultPagination).toBe(true);
    });

    test("the columns the editor must not write are the provider's own (K24)", () => {
      const refused = { type: "^(CLOB|DBCLOB|BLOB)$", reason: "not written" };
      const props = pagedProps({ supportsResultPagination: true, inlineEditRefusedColumns: refused });
      render(<BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />);

      expect(capturedResultsGridProps.inlineEditRefusedColumns).toBe(refused);
    });

    test("a provider that cannot page hands down its false, not an absent flag", () => {
      // Criterion 4. `false` and `undefined` render identically — the grid gates on
      // `=== true` — so only reading the value back tells a provider that declared it
      // cannot page from a panel that forgot to ask.
      const props = pagedProps({ supportsResultPagination: false });
      render(<BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />);

      expect(capturedResultsGridProps.supportsResultPagination).toBe(false);
    });

    test("the ordering notice is read from the statement THESE rows came from, in its dialect", () => {
      // `resultQuery` and not `query`: the editor buffer is rewritten on every keystroke,
      // and the condition being stated is about the rows on screen (#881's rule).
      const props = pagedProps({ supportsResultPagination: true });
      const catalog = defaultClientCatalog();
      render(<BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />, { catalog });

      expect(capturedResultsGridProps.resultQuery).toBe("SELECT * FROM orders");
      // The grammar of the row the rendered catalog's entry composes.
      expect(capturedResultsGridProps.resultGrammar).toBe(sqlTextOf(servedEngine(catalog, "postgres"))!.grammar);
    });

    /**
     * The export dialog and the grid speak about the SAME offer.
     *
     * `hasMore` alone is not it. On a 50-row table preview on Cassandra or Elasticsearch
     * the route answers `hasMore: true` when its probe found a row past the bound, while
     * those providers declare `supportsResultPagination: false` and the grid offers no
     * control. Without a page to offer, the menu says the result was cut instead of
     * telling the user to load rows nothing can load.
     */
    test.each([
      [true, "More rows are still on the server — load them first to include them."],
      [false, "The result was cut, so the file is not the whole result."],
    ])("with paging %p the export dialog's shortfall follows the grid's offer", async (supported, shortfall) => {
      const props = pagedProps({ supportsResultPagination: supported });
      const { getByText } = render(<BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />);

      await userEvent.click(getByText("Export"));
      const scope = within(document.body as HTMLElement).getByTestId("export-scope");

      expect(capturedResultsGridProps.supportsResultPagination).toBe(supported);
      expect(scope.textContent).toContain(shortfall);
      if (!supported) expect(scope.textContent).toContain("Writes the 1 row shown.");
    });

    test.each([true, false])(
      "a provider-cut result with paging %p reads as the rows shown, names no load, and counts 3",
      async (supported) => {
        const props = pagedProps(
          { supportsResultPagination: supported },
          {
            currentTab: {
              id: "tab-1",
              name: "Query 1",
              query: "SELECT * FROM orders",
              resultQuery: "SELECT * FROM orders",
              result: {
                rows: [{ id: 1 }, { id: 2 }, { id: 3 }],
                fields: ["id"],
                rowCount: 3,
                executionTime: 3,
                pagination: { limit: 500, offset: 0, hasMore: false, totalReturned: 3, wasLimited: true },
              },
              isExecuting: false,
              type: "sql" as const,
            },
          },
        );
        const { getByText } = render(<BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />);

        await userEvent.click(getByText("Export"));
        const body = within(document.body as HTMLElement);
        const scope = body.getByTestId("export-scope");

        expect(scope.textContent).toContain("Writes the 3 rows shown.");
        expect(scope.textContent).toContain("The result was cut, so the file is not the whole result.");
        expect(scope.textContent).not.toContain("Writes all");
        expect(scope.textContent).not.toContain("load them first");
        expect(body.getByTestId("export-row-count").textContent).toBe("3");
      },
    );
  });

  describe("the Graph tab (graph view spec)", () => {
    const PLAIN_RESULT = { rows: [{ id: 1 }], fields: ["id"], rowCount: 1, executionTime: 1 };

    test("is offered only when the result holds a graph value", () => {
      const plain = createDefaultProps({ currentTab: { result: PLAIN_RESULT } });
      const { queryByText, rerender } = render(
        <BottomPanel {...(plain as React.ComponentProps<typeof BottomPanel>)} />,
      );
      expect(queryByText("Graph")).toBeNull();

      const empty = createDefaultProps();
      rerender(<BottomPanel {...(empty as React.ComponentProps<typeof BottomPanel>)} />);
      expect(queryByText("Graph")).toBeNull();

      // Found at any depth, here a node inside a list.
      const nested = createDefaultProps({
        currentTab: { result: { ...GRAPH_RESULT, rows: [{ n: [GRAPH_RESULT.rows[0].n] }] } },
      });
      rerender(<BottomPanel {...(nested as React.ComponentProps<typeof BottomPanel>)} />);
      expect(queryByText("Graph")).not.toBeNull();
    });

    test("sits right after Results, and a click asks for the graph mode", () => {
      const onSetMode = mock(() => {});
      const props = createDefaultProps({ onSetMode, currentTab: { result: GRAPH_RESULT } });
      const { getByText, getAllByRole } = render(
        <BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />,
      );
      expect(
        getAllByRole("button")
          .map((button) => button.textContent?.trim())
          .slice(0, 2),
      ).toEqual(["Results", "Graph"]);
      fireEvent.click(getByText("Graph"));
      expect(onSetMode).toHaveBeenCalledWith("graph");
    });

    test("draws the tab's result with the grid's own masking inputs", () => {
      const maskingConfig = { ...createDefaultProps().maskingConfig, enabled: true };
      const props = createDefaultProps({
        mode: "graph",
        currentTab: { result: GRAPH_RESULT },
        maskingEnabled: true,
        userRole: "user",
        maskingConfig,
      });
      const { getByTestId, getByText, queryByTestId } = render(
        <BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />,
      );
      expect(getByTestId("graphview")).not.toBeNull();
      expect(queryByTestId("resultsgrid")).toBeNull();
      expect(getByText("Graph").closest("button")?.className).toContain("text-hue-green");
      expect(capturedGraphViewProps.result).toBe(GRAPH_RESULT);
      expect(capturedGraphViewProps.maskingEnabled).toBe(true);
      expect(capturedGraphViewProps.userRole).toBe("user");
      expect(capturedGraphViewProps.maskingConfig).toBe(maskingConfig);
      // The result's own export menu belongs to the grid; the graph has its own.
      expect(queryByTestId("export-row-count")).toBeNull();
    });

    test("a graph mode left over from a graph result shows the grid for a result without one", () => {
      const props = createDefaultProps({ mode: "graph", currentTab: { result: PLAIN_RESULT } });
      const { getByTestId, queryByTestId, getByText } = render(
        <BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />,
      );
      expect(queryByTestId("graphview")).toBeNull();
      expect(getByTestId("resultsgrid")).not.toBeNull();
      expect(getByText("Results").closest("button")?.className).toContain("text-hue-blue");
      expect(queryByTestId("export-row-count")).not.toBeNull();
    });
  });

  test('History tab renders QueryHistory component when mode="history"', () => {
    const props = createDefaultProps({ mode: "history" });
    const { queryByTestId } = render(<BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />);

    const history = queryByTestId("queryhistory");
    expect(history).not.toBeNull();
    expect(history!.textContent).toContain("QueryHistory");
  });

  test('Saved tab renders SavedQueries when mode="saved"', () => {
    const props = createDefaultProps({ mode: "saved" });
    const { queryByTestId } = render(<BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />);
    expect(queryByTestId("savedqueries")).not.toBeNull();
  });

  test('Charts tab renders DataCharts when mode="charts"', () => {
    const props = createDefaultProps({ mode: "charts" });
    const { queryByTestId } = render(<BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />);
    expect(queryByTestId("datacharts")).not.toBeNull();
  });

  test('Pivot tab renders PivotTable when mode="pivot"', () => {
    const props = createDefaultProps({ mode: "pivot" });
    const { queryByTestId } = render(<BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />);
    expect(queryByTestId("pivottable")).not.toBeNull();
  });

  test("the pivot view offers generated SQL only where the engine reads SQL, and says nothing before it knows", () => {
    const offerFor = (metadata: unknown) => {
      const props = createDefaultProps({ mode: "pivot", metadata });
      render(<BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />);
      const offer = capturedPivotTableProps.offersGeneratedSql;
      cleanup();
      return offer;
    };
    expect(offerFor({ capabilities: { queryLanguage: "sql" } })).toBe(true);
    expect(offerFor({ capabilities: { queryLanguage: "json" } })).toBe(false);
    expect(offerFor(null)).toBeUndefined();
  });

  test("the pivot is handed the active engine's SQL writing from its catalog entry", () => {
    // The published catalog, where PostgreSQL is served from its provider package (#3177).
    const catalog = defaultClientCatalog();
    const activeConnection = { id: "pivot-c", name: "pivot", type: "postgres", createdAt: new Date(0) };
    const props = createDefaultProps({ mode: "pivot", activeConnection });
    render(<BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />, { catalog });
    expect(capturedPivotTableProps.sqlWriting).toBe(sqlWritingOf(servedEngine(catalog, "postgres")));
    expect(capturedPivotTableProps.sqlWriting).not.toBeNull();
    cleanup();
    // No connection: no writing is handed, so the pivot writes Studio's no-connection writing.
    const none = createDefaultProps({ mode: "pivot", activeConnection: null });
    render(<BottomPanel {...(none as React.ComponentProps<typeof BottomPanel>)} />, { catalog });
    expect(capturedPivotTableProps.sqlWriting).toBeUndefined();
  });

  test("the pivot is handed the one statement that produced its rows, read under the result's grammar (#3748)", () => {
    const sourceFor = (resultQuery: string | undefined) => {
      const props = createDefaultProps({ mode: "pivot", currentTab: { resultQuery } });
      render(<BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />);
      const source = capturedPivotTableProps.sourceStatement;
      cleanup();
      return source;
    };
    expect(sourceFor("SELECT dept FROM employees;")).toBe("SELECT dept FROM employees");
    expect(sourceFor("SELECT 1; SELECT 2")).toBeUndefined();
    expect(sourceFor(undefined)).toBeUndefined();
  });

  test("the pivot's source statement is read under the connected engine's own grammar (#3825)", () => {
    // `#` starts a comment with no connection, and is an operator in PostgreSQL, where the `;` after it ends a statement.
    const resultQuery = "SELECT dept FROM employees # one; two";
    const sourceOn = (activeConnection: unknown) => {
      const props = createDefaultProps({ mode: "pivot", currentTab: { resultQuery }, activeConnection });
      render(<BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />, {
        catalog: defaultClientCatalog(),
      });
      const source = capturedPivotTableProps.sourceStatement;
      cleanup();
      return source;
    };
    expect(sourceOn(null)).toBe(resultQuery);
    expect(sourceOn({ id: "pivot-g", name: "pivot", type: "postgres", createdAt: new Date(0) })).toBeUndefined();
  });

  test('Docs tab renders DatabaseDocs when mode="docs"', () => {
    const props = createDefaultProps({ mode: "docs" });
    const { queryByTestId } = render(<BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />);
    expect(queryByTestId("databasedocs")).not.toBeNull();
  });

  test("the Docs tab offers AI Describe exactly as the shell says (#3739)", () => {
    for (const offersAiDescribe of [true, false]) {
      const props = createDefaultProps({ mode: "docs", offersAiDescribe });
      const { getByTestId } = render(<BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />);
      expect(getByTestId("databasedocs").getAttribute("data-offers-ai-describe")).toBe(String(offersAiDescribe));
      cleanup();
    }
  });

  test("the Docs tab forwards provider labels to DatabaseDocs (#3866)", () => {
    const labels = {
      entityName: "Collection",
      entityNamePlural: "Collections",
      rowName: "document",
      rowNamePlural: "documents",
    };
    capturedDatabaseDocsProps = {};
    const props = createDefaultProps({ mode: "docs", metadata: { capabilities: {}, labels } });
    render(<BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />);
    expect(capturedDatabaseDocsProps.labels).toEqual(labels);
  });

  test('Diff tab renders SchemaDiff when mode="schemadiff"', () => {
    const props = createDefaultProps({ mode: "schemadiff" });
    const { queryByTestId } = render(<BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />);
    expect(queryByTestId("schemadiff")).not.toBeNull();
  });

  test("Diff tab hands SchemaDiff the active database (#3811)", () => {
    const props = createDefaultProps({ mode: "schemadiff", activeCatalog: "shop" });
    render(<BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />);
    expect(capturedSchemaDiffProps.activeCatalog).toBe("shop");
  });

  test("Diff tab forwards onOpenMigrationInEditor to SchemaDiff as onOpenInEditor", () => {
    const onOpenMigrationInEditor = mock(() => {});
    const props = createDefaultProps({ mode: "schemadiff", onOpenMigrationInEditor });
    render(<BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />);
    expect(capturedSchemaDiffProps.onOpenInEditor).toBe(onOpenMigrationInEditor);
  });

  test("Diff tab forwards what the shell applies a migration through (#3595)", () => {
    const migration = { run: null, changes: 0, apply: mock(() => {}), dismiss: mock(() => {}) };
    const props = createDefaultProps({ mode: "schemadiff", migration });
    render(<BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />);
    expect(capturedSchemaDiffProps.migration).toBe(migration);
  });

  test('Explain tab renders VisualExplain when mode="explain" even with result=null (real explain-run shape)', () => {
    const props = createDefaultProps({
      mode: "explain",
      currentTab: {
        id: "tab-1",
        name: "Q",
        query: "SELECT 1",
        result: null, // executeQuery(isExplain=true) always nulls result (bug B1 regression guard)
        isExecuting: false,
        type: "sql" as const,
        explainPlan: { root: { label: "Seq Scan", children: [] }, raw: "Seq Scan" },
      },
    });
    const { queryByTestId } = render(<BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />);
    expect(queryByTestId("visualexplain")).not.toBeNull();
    expect(capturedVisualExplainProps.plan).toEqual({ root: { label: "Seq Scan", children: [] }, raw: "Seq Scan" });
  });

  // The tab stores the plan the query route answered, and the view is handed it as stored. A value that is no plan,
  // such as the format and raw rows a tab held before the server drew its plans, is handed as none.
  test("the tab's plan is handed to the view as the server drew it, and a value that is no plan as none", () => {
    const explainOf = (explainPlan: unknown) => {
      cleanup();
      capturedVisualExplainProps = {};
      const props = createDefaultProps({
        mode: "explain",
        currentTab: {
          id: "tab-1",
          name: "Q",
          query: "SELECT 1",
          result: null,
          isExecuting: false,
          type: "sql",
          explainPlan,
        },
      });
      render(<BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />);
      return capturedVisualExplainProps.plan;
    };
    const plan = { root: { label: "Scan", detail: "t", children: [{ label: "Filter", children: [] }] }, raw: ["Scan"] };
    expect(explainOf(plan)).toEqual(plan);
    expect(explainOf({ format: "postgres-json", raw: [{ Plan: { "Node Type": "Seq Scan" } }] })).toBeNull();
    expect(explainOf([{ Plan: { "Node Type": "Seq Scan" } }])).toBeNull();
    expect(explainOf(undefined)).toBeNull();
  });

  test("Export dropdown shows when results exist and mode is results", () => {
    const props = createDefaultProps({
      mode: "results",
      currentTab: {
        id: "tab-1",
        name: "Q",
        query: "SELECT 1",
        result: { rows: [{ id: 1 }], fields: ["id"], rowCount: 1, executionTime: 42 },
        isExecuting: false,
        type: "sql" as const,
      },
    });
    const { queryByText } = render(<BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />);
    expect(queryByText("Export")).not.toBeNull();
  });

  // A masked result is exported masked, and the menu says so (#1433). The notice names only the
  // columns the file builder will actually mask, and SQL INSERT is withheld while there are any.
  describe("export of a masked result (#1433)", () => {
    const EMAIL_RESULT = {
      rows: [{ id: 1, email: "a@b.co" }],
      fields: ["id", "email"],
      rowCount: 1,
      executionTime: 3,
    };
    const emailMasking = {
      enabled: true,
      patterns: [
        {
          id: "p-email",
          name: "Email",
          columnPatterns: ["email"],
          maskType: "email" as const,
          enabled: true,
          isBuiltin: true,
        },
      ],
      roleSettings: {
        admin: { canToggle: true, canReveal: true },
        user: { canToggle: false, canReveal: false },
      },
    };
    const maskedProps = (overrides: Record<string, unknown>) =>
      createDefaultProps({
        mode: "results",
        currentTab: { result: EMAIL_RESULT },
        maskingConfig: emailMasking,
        ...overrides,
      });

    test("names the masked columns and withholds SQL INSERT in both lists", async () => {
      const props = maskedProps({ maskingEnabled: true });
      const { getByText } = render(<BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />);

      await userEvent.click(getByText("Export"));
      const menu = within(document.body as HTMLElement);

      expect(menu.getByTestId("export-masked").textContent).toContain("Masked columns (email)");
      expect(menu.queryByText("Export as SQL INSERT")).toBeNull();
      expect(menu.queryByText("Copy as SQL INSERT")).toBeNull();
      expect(menu.queryByText("Export as CSV")).not.toBeNull();
      expect(menu.queryByText("Export as DDL (CREATE TABLE)")).not.toBeNull();
    });

    test("says nothing of a column the engine's exemption leaves unmasked", async () => {
      const exemption = { column: "^email$", reason: "a register name" };
      const props = maskedProps({
        maskingEnabled: true,
        metadata: { capabilities: { maskingExemptColumns: exemption } },
      });
      const { getByText } = render(<BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />);

      await userEvent.click(getByText("Export"));
      const menu = within(document.body as HTMLElement);

      expect(menu.queryByTestId("export-masked")).toBeNull();
      expect(menu.queryByText("Export as SQL INSERT")).not.toBeNull();
    });

    test("says nothing while masking is off", async () => {
      const props = maskedProps({ maskingEnabled: false });
      const { getByText } = render(<BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />);

      await userEvent.click(getByText("Export"));
      const menu = within(document.body as HTMLElement);

      expect(menu.queryByTestId("export-masked")).toBeNull();
      expect(menu.queryByText("Export as SQL INSERT")).not.toBeNull();
    });

    test("says nothing when masking is on but no column of the result matches a pattern", async () => {
      const props = maskedProps({
        maskingEnabled: true,
        currentTab: { result: { ...EMAIL_RESULT, rows: [{ id: 1 }], fields: ["id"] } },
      });
      const { getByText } = render(<BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />);

      await userEvent.click(getByText("Export"));
      const menu = within(document.body as HTMLElement);

      expect(menu.queryByTestId("export-masked")).toBeNull();
      expect(menu.queryByText("Copy as SQL INSERT")).not.toBeNull();
    });
  });

  // An export writes the rows the grid HOLDS, and the grid holds one page. The count
  // is on the button because a file of 500 rows off a table of two million is
  // indistinguishable from a complete answer once it has left the product.
  test("Export button carries the number of rows the file will contain", () => {
    const props = createDefaultProps({
      mode: "results",
      currentTab: {
        id: "tab-1",
        name: "Q",
        query: "SELECT 1",
        result: {
          rows: Array.from({ length: 1234 }, (_, i) => ({ id: i })),
          fields: ["id"],
          rowCount: 1234,
          executionTime: 42,
        },
        isExecuting: false,
        type: "sql" as const,
      },
    });
    const { getByTestId } = render(<BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />);
    expect(getByTestId("export-row-count").textContent).toBe("1,234");
  });

  test("Export button counts the loaded rows, not the number the run reported", () => {
    const props = createDefaultProps({
      mode: "results",
      currentTab: {
        id: "tab-1",
        name: "Q",
        query: "SELECT 1",
        result: {
          rows: [{ id: 1 }, { id: 2 }],
          fields: ["id"],
          // An engine can report a different count than the rows it handed back;
          // only the rows are written to the file.
          rowCount: 900,
          executionTime: 42,
          pagination: { limit: 2, offset: 0, hasMore: true, totalReturned: 2, wasLimited: true },
        },
        isExecuting: false,
        type: "sql" as const,
      },
    });
    const { getByTestId } = render(<BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />);
    expect(getByTestId("export-row-count").textContent).toBe("2");
  });

  test("Export dropdown is hidden when result is null", () => {
    const props = createDefaultProps({ mode: "results" });
    const { queryByText } = render(<BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />);
    expect(queryByText("Export")).toBeNull();
  });

  test("Export dropdown is hidden when mode is not results", () => {
    const props = createDefaultProps({
      mode: "charts",
      currentTab: {
        id: "tab-1",
        name: "Q",
        query: "SELECT 1",
        result: { rows: [{ id: 1 }], fields: ["id"], rowCount: 1, executionTime: 42 },
        isExecuting: false,
        type: "sql" as const,
      },
    });
    const { queryByText } = render(<BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />);
    expect(queryByText("Export")).toBeNull();
  });

  test("row count and execution time shown in results mode with data", () => {
    const props = createDefaultProps({
      mode: "results",
      currentTab: {
        id: "tab-1",
        name: "Q",
        query: "SELECT 1",
        result: { rows: [{ id: 1 }], fields: ["id"], rowCount: 5, executionTime: 123 },
        isExecuting: false,
        type: "sql" as const,
      },
    });
    const { queryByText } = render(<BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />);
    expect(queryByText(/5 rows/)).not.toBeNull();
    expect(queryByText(/123ms/)).not.toBeNull();
  });

  test('Dashboard tab renders chart dashboard when mode="dashboard"', () => {
    const props = createDefaultProps({ mode: "dashboard" });
    const { queryByText } = render(<BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />);
    // ChartDashboardLazy shows empty state with no saved charts
    expect(queryByText("No saved charts yet")).not.toBeNull();
  });

  test("clicking Charts tab fires onSetMode with charts", () => {
    const onSetMode = mock(() => {});
    const props = createDefaultProps({ onSetMode });
    const { getByText } = render(<BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />);
    fireEvent.click(getByText("Charts").closest("button")!);
    expect(onSetMode).toHaveBeenCalledWith("charts");
  });

  test("clicking Pivot tab fires onSetMode with pivot", () => {
    const onSetMode = mock(() => {});
    const props = createDefaultProps({ onSetMode });
    const { getByText } = render(<BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />);
    fireEvent.click(getByText("Pivot").closest("button")!);
    expect(onSetMode).toHaveBeenCalledWith("pivot");
  });

  test("clicking Diff tab fires onSetMode with schemadiff", () => {
    const onSetMode = mock(() => {});
    const props = createDefaultProps({ onSetMode });
    const { getByText } = render(<BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />);
    fireEvent.click(getByText("Diff").closest("button")!);
    expect(onSetMode).toHaveBeenCalledWith("schemadiff");
  });

  test("clicking Docs tab fires onSetMode with docs", () => {
    const onSetMode = mock(() => {});
    const props = createDefaultProps({ onSetMode });
    const { getByText } = render(<BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />);
    fireEvent.click(getByText("Docs").closest("button")!);
    expect(onSetMode).toHaveBeenCalledWith("docs");
  });

  test("Dashboard renders saved chart cards with DataCharts when result exists", () => {
    mockGetSavedCharts.mockReturnValue([
      makeSavedChart({ id: "chart-1", name: "Revenue", chartType: "bar", xAxis: "month", yAxis: ["revenue"] }),
    ]);
    const props = createDefaultProps({
      mode: "dashboard",
      currentTab: {
        id: "tab-1",
        name: "Query 1",
        query: "SELECT 1",
        result: { rows: [{ id: 1 }], fields: ["id"], rowCount: 1, executionTime: 10 },
        isExecuting: false,
        type: "sql" as const,
      },
    });
    const { getByText, queryByTestId } = render(
      <BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />,
    );

    expect(getByText("Revenue")).not.toBeNull();
    expect(getByText("bar")).not.toBeNull();
    expect(getByText(/X: month/)).not.toBeNull();
    expect(getByText(/Y: revenue/)).not.toBeNull();
    expect(queryByTestId("datacharts")).not.toBeNull();
  });

  test("each Dashboard card hands DataCharts its own saved chart, drawn chart-only (#2281)", () => {
    const pie = makeSavedChart({ id: "chart-pie", name: "Share", chartType: "pie", xAxis: "id", yAxis: ["n"] });
    const line = makeSavedChart({ id: "chart-line", name: "Trend", chartType: "line", xAxis: "id", yAxis: ["n"] });
    mockGetSavedCharts.mockReturnValue([pie, line]);
    dataChartsRenders.length = 0;
    const props = createDefaultProps({
      mode: "dashboard",
      currentTab: {
        id: "tab-1",
        name: "Query 1",
        query: "SELECT id, n FROM t",
        result: { rows: [{ id: "a", n: 1 }], fields: ["id", "n"], rowCount: 1, executionTime: 10 },
        isExecuting: false,
        type: "sql" as const,
      },
    });
    render(<BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />);

    const savedOf = (p: Record<string, unknown>) => p.saved as SavedChartConfig | undefined;
    expect(new Set(dataChartsRenders.map((p) => savedOf(p)?.id))).toEqual(new Set(["chart-pie", "chart-line"]));
    expect(dataChartsRenders.every((p) => p.chartOnly === true)).toBe(true);
    expect(savedOf(dataChartsRenders.find((p) => savedOf(p)?.id === "chart-pie")!)).toMatchObject({
      chartType: "pie",
      xAxis: "id",
      yAxis: ["n"],
    });
    expect(savedOf(dataChartsRenders.find((p) => savedOf(p)?.id === "chart-line")!)).toMatchObject({
      chartType: "line",
    });
  });

  test("a chart saved while the Dashboard is open shows up without reopening it (#2281)", () => {
    mockGetSavedCharts.mockReturnValue([]);
    const props = createDefaultProps({ mode: "dashboard" });
    const { queryByText } = render(<BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />);
    expect(queryByText("No saved charts yet")).not.toBeNull();

    const fresh = makeSavedChart({ id: "chart-fresh", name: "Fresh" });
    mockGetSavedCharts.mockReturnValue([fresh]);
    act(() => {
      window.dispatchEvent(
        new CustomEvent("libredb-storage-change", { detail: { collection: "saved_charts", data: [fresh] } }),
      );
    });

    expect(queryByText("Fresh")).not.toBeNull();
    expect(queryByText("No saved charts yet")).toBeNull();
  });

  test("the Dashboard ignores changes to other stored collections (#2281)", () => {
    mockGetSavedCharts.mockReturnValue([]);
    const props = createDefaultProps({ mode: "dashboard" });
    const { queryByText } = render(<BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />);

    mockGetSavedCharts.mockReturnValue([makeSavedChart({ name: "Unrelated" })]);
    act(() => {
      window.dispatchEvent(
        new CustomEvent("libredb-storage-change", { detail: { collection: "favorite_connections", data: [] } }),
      );
    });

    expect(queryByText("Unrelated")).toBeNull();
    expect(queryByText("No saved charts yet")).not.toBeNull();
  });

  test("Dashboard shows placeholder on saved chart card when result is null", () => {
    mockGetSavedCharts.mockReturnValue([makeSavedChart()]);
    const props = createDefaultProps({ mode: "dashboard" });
    const { getByText, queryByTestId } = render(
      <BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />,
    );

    expect(getByText("Execute a query to see chart")).not.toBeNull();
    expect(queryByTestId("datacharts")).toBeNull();
  });

  /*
    One wrapper, three panels. Each of these modes hands the panel a callback that
    loads a statement into the editor and then switches the bottom panel back to
    results, and the three differ only in which panel raises it. Written as one
    parameterized test so that a fourth panel gaining the same wrapper is a row here
    rather than a fourth near-identical copy — `explain` below stays separate because
    it needs a tab carrying a result, which is a different fixture and not a row.
  */
  test.each<[string, string, string]>([
    ["pivot", "pivottable-load-btn", "SELECT 2"],
    ["history", "queryhistory-select-btn", "SELECT 3"],
    ["saved", "savedqueries-select-btn", "SELECT 4"],
  ])("%s load wrapper loads the query and switches to results mode", (mode, testId, expectedQuery) => {
    const onLoadQuery = mock(() => {});
    const onSetMode = mock(() => {});
    const props = createDefaultProps({ mode, onLoadQuery, onSetMode });
    const { getByTestId } = render(<BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />);

    fireEvent.click(getByTestId(testId));

    expect(onLoadQuery).toHaveBeenCalledWith(expectedQuery);
    expect(onSetMode).toHaveBeenCalledWith("results");
  });

  test("Explain onLoadQuery wrapper loads the query and switches to results mode", () => {
    const onLoadQuery = mock(() => {});
    const onSetMode = mock(() => {});
    const props = createDefaultProps({
      mode: "explain",
      onLoadQuery,
      onSetMode,
      currentTab: {
        id: "tab-1",
        name: "Q",
        query: "SELECT 1",
        result: { rows: [{ id: 1 }], fields: ["id"], rowCount: 1, executionTime: 10 },
        isExecuting: false,
        type: "sql" as const,
      },
    });
    const { getByTestId } = render(<BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />);

    fireEvent.click(getByTestId("visualexplain-load-btn"));

    expect(onLoadQuery).toHaveBeenCalledWith("SELECT 5");
    expect(onSetMode).toHaveBeenCalledWith("results");
  });

  /**
   * Agent artifact hydration (#329 T11).
   *
   * A run's result is an ordinary result, so it is rendered by the surfaces that
   * already render results — with a badge saying where it came from, and without the
   * affordances that would write it back. The tab's own result is never replaced;
   * dismissing the artifact leaves it exactly as it was.
   */
  describe("agent artifact hydration", () => {
    test.each([
      ["semicolon", ";"],
      ["tab", "\t"],
    ])("CSV delimiter option %s carries the selected artifact", async (label, delimiter) => {
      const onExportResults = mock(() => {});
      const props = hydratedProps({ onExportResults }) as React.ComponentProps<typeof BottomPanel>;
      const { getByText } = render(<BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />);
      await userEvent.click(getByText("Export"));
      await userEvent.click(within(document.body as HTMLElement).getByText(`Export as CSV (${label})`));
      expect(onExportResults).toHaveBeenCalledWith("csv", props.agentArtifact, delimiter);
    });
    const TAB_RESULT = { rows: [{ id: 1 }], fields: ["id"], rowCount: 1, executionTime: 10 };
    const ARTIFACT_RESULT = {
      rows: [
        { id: 7, total: 70 },
        { id: 8, total: 80 },
      ],
      fields: ["id", "total"],
      rowCount: 2,
      executionTime: 4,
    };

    const RESULTS_ARTIFACT = {
      runId: "arun_1",
      correlationId: "corr_9",
      operationId: "sql.query.read",
      surface: "results",
      result: ARTIFACT_RESULT,
      explainPlan: null,
    };

    function hydratedProps(overrides: Record<string, unknown> = {}) {
      return createDefaultProps({
        mode: "results",
        currentTab: {
          id: "tab-1",
          name: "Q",
          query: "SELECT 1",
          result: TAB_RESULT,
          isExecuting: false,
          type: "sql" as const,
        },
        agentArtifact: RESULTS_ARTIFACT,
        onDismissAgentArtifact: mock(() => {}),
        ...overrides,
      });
    }

    test("the grid renders the run's rows behind a badge naming the run it came from", () => {
      const props = hydratedProps();
      const { getByTestId } = render(<BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />);

      const badge = getByTestId("agent-provenance");
      expect(badge.textContent).toContain("arun_1");
      expect(badge.textContent).toContain("sql.query.read");
      // The audit correlation id, so what is on screen can be joined to the audit
      // line for the statement that produced it.
      expect(badge.textContent).toContain("corr_9");
      expect(getByTestId("resultsgrid")).toBeTruthy();
      expect(capturedResultsGridProps.result).toEqual(ARTIFACT_RESULT);
    });

    test("rows of an answer in the conversation are named by their question, without the run's ids", () => {
      const provenance = 'Rows from the agent\'s answer to "Who?". Read-only.';
      const props = hydratedProps({ agentArtifact: { ...RESULTS_ARTIFACT, provenance } });
      const { getByTestId } = render(<BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />);
      expect(getByTestId("agent-provenance").textContent).toContain(provenance);
      expect(getByTestId("agent-provenance").textContent).not.toContain("arun_1");
    });

    test("a hydrated result still wins over the tab's own failed run", () => {
      const props = hydratedProps({
        currentTab: {
          id: "tab-1",
          name: "Q",
          query: "SELEC 1",
          result: null,
          runError: "syntax error",
          isExecuting: false,
          type: "sql" as const,
        },
      });
      const { getByTestId, queryByTestId } = render(
        <BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />,
      );

      expect(getByTestId("resultsgrid")).toBeTruthy();
      expect(capturedResultsGridProps.result).toEqual(ARTIFACT_RESULT);
      expect(queryByTestId("run-failure")).toBeNull();
    });

    test("a hydrated result is read-only: nothing offers to edit it or page it", () => {
      const props = hydratedProps({ editingEnabled: true });
      render(<BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />);

      expect(capturedResultsGridProps.editingEnabled).toBe(false);
      expect(capturedResultsGridProps.onLoadMore).toBeUndefined();
      // And the ordering notice is withheld with the control: these rows are an agent
      // run's, and the tab's own statement did not produce them, so naming it here would
      // state a fact about the wrong statement (#816).
      expect(capturedResultsGridProps.resultQuery).toBeUndefined();
    });

    // B34: the menu used to be hidden here, because the export serialized the tab's
    // own rows. It is now retargeted — the artifact travels with the format, so the
    // file is the rows on screen and is named after the run that produced them.
    test("the export menu is offered over a hydrated result and carries the artifact", async () => {
      const onExportResults = mock(() => {});
      const artifact = {
        runId: "arun_1",
        correlationId: "corr_9",
        operationId: "sql.query.read",
        surface: "results",
        result: ARTIFACT_RESULT,
        explainPlan: null,
      };
      const props = hydratedProps({ onExportResults, agentArtifact: artifact });
      const { getByText, getByTestId } = render(
        <BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />,
      );

      // The count is the artifact's rows, not the tab's — two, not one.
      expect(getByTestId("export-row-count").textContent).toBe("2");
      // The menu's items are portalled into the body, so they are queried there.
      await userEvent.click(getByText("Export"));
      const menu = within(document.body as HTMLElement);
      // Said in the menu as well as in the name, because the name is the only part of
      // a file that survives being renamed by whoever receives it. Read while the menu
      // is still open: choosing a format closes it.
      expect(menu.getByTestId("export-provenance").textContent).toContain("arun_1");
      await userEvent.click(menu.getByText("Export as CSV"));

      expect(onExportResults).toHaveBeenCalledWith("csv", artifact);
    });

    test("without an artifact the export menu carries none, and stays the tab's own", async () => {
      const onExportResults = mock(() => {});
      const props = hydratedProps({ agentArtifact: null, onExportResults });
      const { getByText } = render(<BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />);

      await userEvent.click(getByText("Export"));
      const menu = within(document.body as HTMLElement);
      await userEvent.click(menu.getByText("Export as JSON"));

      expect(onExportResults).toHaveBeenCalledWith("json", null);
      expect(menu.queryByTestId("export-provenance")).toBeNull();
    });

    test("dismissing it is a user action, and the tab's own result is what returns", () => {
      const onDismissAgentArtifact = mock(() => {});
      const props = hydratedProps({ onDismissAgentArtifact });
      const { getByTestId, rerender } = render(
        <BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />,
      );

      fireEvent.click(getByTestId("agent-provenance-dismiss"));
      expect(onDismissAgentArtifact).toHaveBeenCalled();

      const cleared = hydratedProps({ agentArtifact: null });
      rerender(<BottomPanel {...(cleared as React.ComponentProps<typeof BottomPanel>)} />);
      expect(capturedResultsGridProps.result).toEqual(TAB_RESULT);
    });

    /** The plan the server drew for a plan artifact: one costed step. */
    const HYDRATED_PLAN = {
      root: { label: "Seq Scan", role: "full-scan", children: [] },
      raw: [{ step: "Seq Scan" }],
      costing: {
        executed: false,
        plannedRows: 0,
        executionTimeMs: 0,
        totalRows: 0,
        totalCost: 0,
        findings: [],
        insights: [],
      },
    };

    test("a plan artifact hydrates the explain view rather than the grid", () => {
      const props = hydratedProps({
        mode: "explain",
        metadata: { capabilities: { explainFormat: "postgres-json", supportsExplain: true } },
        agentArtifact: {
          runId: "arun_1",
          correlationId: "corr_plan",
          operationId: "sql.explain.estimate",
          surface: "explain",
          result: ARTIFACT_RESULT,
          explainPlan: HYDRATED_PLAN,
        },
      });
      const { getByTestId } = render(<BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />);

      expect(getByTestId("agent-provenance").textContent).toContain("sql.explain.estimate");
      // The view is handed the plan the server drew for the artifact, as the hydration carries it.
      expect(capturedVisualExplainProps.plan).toEqual(HYDRATED_PLAN);
      // The plan came from the run, so the editor's statement is NOT sent with it:
      // the explain view's AI analysis posts query + plan together, and pairing them
      // would attribute a run's plan to a statement that never produced it.
      expect(capturedVisualExplainProps.query).toBeUndefined();
    });

    test("a hydrated grid leaves the explain view's own statement alone", () => {
      const props = hydratedProps({
        mode: "explain",
        metadata: { capabilities: { explainFormat: "postgres-json", supportsExplain: true } },
      });
      render(<BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />);

      expect(capturedVisualExplainProps.query).toBe("SELECT 1");
    });

    test("an answer composed as a chart is drawn from the run's rows, as the run said to draw it", () => {
      const spec = { type: "bar", x: "id", y: ["total"], caption: "Total by id." };
      const props = hydratedProps({
        mode: "charts",
        agentArtifact: {
          runId: "arun_1",
          correlationId: "corr_answer",
          operationId: "sql.query.read",
          surface: "charts",
          result: ARTIFACT_RESULT,
          explainPlan: null,
          chartSpec: spec,
        },
      });
      const { getByTestId } = render(<BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />);

      // The same provenance the grid carries: these rows came from a run, not from
      // the statement in the editor above them.
      expect(getByTestId("agent-provenance").textContent).toContain("arun_1");
      expect(capturedDataChartsProps.result).toEqual(ARTIFACT_RESULT);
      expect(capturedDataChartsProps.spec).toEqual(spec);
    });

    test("a hydrated result reaches only the surface it was hydrated into", () => {
      // A result hydrated into the grid is not charted behind the user's back: the
      // charts view keeps showing the tab's own result, with no specification.
      const props = hydratedProps({ mode: "charts" });
      const { queryByTestId } = render(<BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />);

      expect(queryByTestId("agent-provenance")).toBeNull();
      expect(queryByTestId("datacharts")).toBeTruthy();
      expect(capturedDataChartsProps.result).toEqual(TAB_RESULT);
      expect(capturedDataChartsProps.spec).toBeNull();
    });

    test("a run's rows are masked by the exemption of the run's own engine, not of the open connection's", () => {
      const open = { column: "^id$", reason: "the open connection's key" };
      const own = { column: "^total$", reason: "the run engine's total" };
      const shown = (mode: BottomPanelMode, surface: string, exemption: typeof own | undefined) => {
        const props = hydratedProps({
          mode,
          metadata: { capabilities: { maskingExemptColumns: open } },
          agentArtifact: { ...RESULTS_ARTIFACT, surface, maskingExemptColumns: exemption },
        });
        render(<BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />);
        const drawn = mode === "charts" ? capturedDataChartsProps : capturedResultsGridProps;
        cleanup();
        return drawn.maskingExemptColumns;
      };

      for (const surface of ["results", "charts"] as const) {
        expect(shown(surface, surface, own)).toEqual(own);
        expect(shown(surface, surface, undefined)).toBeUndefined();
      }
      // The tab's own rows, on the surface the artifact is not on.
      expect(shown("results", "charts", own)).toEqual(open);
      expect(shown("charts", "results", own)).toEqual(open);
    });

    test("the export menu names a run's masked columns by the exemption of the run's own engine", async () => {
      const pattern = { maskType: "full" as const, enabled: true, isBuiltin: false };
      const props = hydratedProps({
        maskingEnabled: true,
        maskingConfig: {
          enabled: true,
          patterns: [
            { ...pattern, id: "p-id", name: "Id", columnPatterns: ["id"] },
            { ...pattern, id: "p-total", name: "Total", columnPatterns: ["total"] },
          ],
          roleSettings: {
            admin: { canToggle: true, canReveal: true },
            user: { canToggle: false, canReveal: false },
          },
        },
        metadata: { capabilities: { maskingExemptColumns: { column: "^id$", reason: "the open connection's key" } } },
        agentArtifact: {
          ...RESULTS_ARTIFACT,
          maskingExemptColumns: { column: "^total$", reason: "the run engine's total" },
        },
      });
      const { getByText } = render(<BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />);

      await userEvent.click(getByText("Export"));

      const menu = within(document.body as HTMLElement);
      expect(menu.getByTestId("export-masked").textContent).toContain("Masked columns (id)");
    });

    test("the tab's pending edits are not drawn over a run's rows", () => {
      const pendingChanges = [
        { rowIndex: 0, columnId: "id", originalValue: 7, newValue: "9", row: ARTIFACT_RESULT.rows[0] },
      ];
      const { rerender } = render(
        <BottomPanel {...(hydratedProps({ pendingChanges }) as React.ComponentProps<typeof BottomPanel>)} />,
      );
      expect(capturedResultsGridProps.pendingChanges).toBeUndefined();

      const own = hydratedProps({ pendingChanges, agentArtifact: null });
      rerender(<BottomPanel {...(own as React.ComponentProps<typeof BottomPanel>)} />);
      expect(capturedResultsGridProps.pendingChanges).toBe(pendingChanges);
    });

    test("the grid is told why the tab's rows cannot be edited", () => {
      const props = hydratedProps({ agentArtifact: null, rowsEditRefusal: "Run the query again." });
      render(<BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />);
      expect(capturedResultsGridProps.rowsEditRefusal).toBe("Run the query again.");
    });

    test("without an artifact nothing about the panel changes", () => {
      const props = hydratedProps({ agentArtifact: null });
      const { queryByTestId } = render(<BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />);

      expect(queryByTestId("agent-provenance")).toBeNull();
      expect(capturedResultsGridProps.result).toEqual(TAB_RESULT);
    });
  });
  /**
   * Copying the result instead of saving it (#701).
   *
   * The same writers, the same scope line, a different destination. The menu offers
   * every format it already offers as a file, because a format that is worth a file is
   * worth a paste, and a menu that carried a subset would only raise the question of
   * which subset.
   */
  describe("copy to clipboard", () => {
    const COPY_RESULT = { rows: [{ id: 1 }], fields: ["id"], rowCount: 1, executionTime: 42 };

    function copyProps(overrides: Record<string, unknown> = {}) {
      return createDefaultProps({
        mode: "results",
        currentTab: {
          id: "tab-1",
          name: "Q",
          query: "SELECT 1",
          result: COPY_RESULT,
          isExecuting: false,
          type: "sql" as const,
        },
        ...overrides,
      });
    }

    test.each([
      ["Copy as CSV", "csv", undefined],
      ["Copy as CSV (semicolon)", "csv", ";"],
      ["Copy as CSV (tab)", "csv", "\t"],
      ["Copy as JSON", "json", undefined],
      ["Copy as SQL INSERT", "sql-insert", undefined],
      ["Copy as DDL (CREATE TABLE)", "sql-ddl", undefined],
    ])("%s asks for that format on the clipboard", async (label, format, delimiter) => {
      const onCopyResults = mock(() => {});
      const props = copyProps({ onCopyResults });
      const { getByText } = render(<BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />);

      await userEvent.click(getByText("Export"));
      await userEvent.click(within(document.body as HTMLElement).getByText(label));

      // The delimiter is passed only where the entry has one: "CSV" means the
      // writer's own default, and an explicit `undefined` would be a different call
      // for the same choice.
      if (delimiter === undefined) expect(onCopyResults).toHaveBeenCalledWith(format, null);
      else expect(onCopyResults).toHaveBeenCalledWith(format, null, delimiter);
    });

    // The scope line says the file holds one page of rows, and a paste looks even more
    // like a complete answer than a file does. So it is read before the copy items,
    // not only before the export ones.
    test("the scope line is stated above the copy items", async () => {
      const props = copyProps();
      const { getByText } = render(<BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />);

      await userEvent.click(getByText("Export"));
      const menu = within(document.body as HTMLElement);
      const scope = menu.getByTestId("export-scope");
      const copy = menu.getByText("Copy as JSON");

      expect(scope.compareDocumentPosition(copy) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    test("a copy over a hydrated result carries the run it came from", async () => {
      const onCopyResults = mock(() => {});
      const artifact = {
        runId: "arun_1",
        correlationId: "corr_9",
        operationId: "sql.query.read",
        surface: "results",
        result: COPY_RESULT,
        explainPlan: null,
      };
      const props = copyProps({ onCopyResults, agentArtifact: artifact, onDismissAgentArtifact: mock(() => {}) });
      const { getByText } = render(<BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />);

      await userEvent.click(getByText("Export"));
      await userEvent.click(within(document.body as HTMLElement).getByText("Copy as JSON"));

      expect(onCopyResults).toHaveBeenCalledWith("json", artifact);
    });
  });
});

describe("masking inputs to the pivot, charts and dashboard views (#1939)", () => {
  const MASK_RESULT = {
    rows: [{ id: 1, email: "a@b.co" }],
    fields: ["id", "email"],
    rowCount: 1,
    executionTime: 3,
  };
  const EXEMPTION = { column: "^id$", reason: "the engine's key" };

  beforeAll(async () => {
    mockGetSavedCharts.mockReturnValue([makeSavedChart()]);
    for (const mode of ["charts", "pivot", "dashboard"] as const) {
      const props = createDefaultProps({ mode, currentTab: { result: MASK_RESULT } });
      await act(async () => {
        render(<BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />);
      });
    }
    cleanup();
    mockGetSavedCharts.mockReturnValue([]);
  });

  afterEach(() => {
    cleanup();
    mockGetSavedCharts.mockReturnValue([]);
  });

  const maskedPanelProps = (mode: BottomPanelMode) =>
    createDefaultProps({
      mode,
      currentTab: { result: MASK_RESULT },
      maskingEnabled: true,
      userRole: "user",
      maskingConfig: { ...createDefaultProps().maskingConfig, enabled: true },
      metadata: { capabilities: { maskingExemptColumns: EXEMPTION } },
    });

  test("the pivot view receives the grid's masking inputs", () => {
    const props = maskedPanelProps("pivot");
    render(<BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />);
    expect(capturedPivotTableProps.maskingEnabled).toBe(true);
    expect(capturedPivotTableProps.userRole).toBe("user");
    expect(capturedPivotTableProps.maskingConfig).toBe(props.maskingConfig);
    expect(capturedPivotTableProps.maskingExemptColumns).toEqual(EXEMPTION);
  });

  test("the charts view receives the grid's masking inputs", () => {
    const props = maskedPanelProps("charts");
    render(<BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />);
    expect(capturedDataChartsProps.maskingEnabled).toBe(true);
    expect(capturedDataChartsProps.userRole).toBe("user");
    expect(capturedDataChartsProps.maskingConfig).toBe(props.maskingConfig);
    expect(capturedDataChartsProps.maskingExemptColumns).toEqual(EXEMPTION);
  });

  test("each saved chart on the dashboard receives the grid's masking inputs", () => {
    mockGetSavedCharts.mockReturnValue([makeSavedChart()]);
    const props = maskedPanelProps("dashboard");
    render(<BottomPanel {...(props as React.ComponentProps<typeof BottomPanel>)} />);
    expect(capturedDataChartsProps.maskingEnabled).toBe(true);
    expect(capturedDataChartsProps.userRole).toBe("user");
    expect(capturedDataChartsProps.maskingConfig).toBe(props.maskingConfig);
    expect(capturedDataChartsProps.maskingExemptColumns).toEqual(EXEMPTION);
  });
});
