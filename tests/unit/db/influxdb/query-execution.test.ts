/**
 * InfluxDB's and InfluxDB 3's console run cases: describe "the real influxdb row and the influxdb3 split", with its
 * banner and comment, moved out of the shared test tests/hooks/use-query-execution.test.ts with its titles, inputs and
 * assertions kept, but the connection's password, which is generated at run time and asserted on nowhere. The harness
 * is the least of that file's that loads and that these cases read: the DOM, the shared sonner and navigation mocks,
 * the engine catalog's hook renderer, the fetch mock, that file's mock of `@/components/QuerySafetyDialog` with its
 * export list exactly (the cases assert the confirmation gate is never asked), and copies of its `mockConnection`,
 * `mockMetadata`, `createTab`, `mockQueryResult` and `createDefaultParams`. The rules over every engine stay in that
 * file on describe "a statement the connection type's editor refuses", whose stand-in vocabulary refuses a text and
 * declares a text bound; these cases pin the pair's own facts: the InfluxQL read policy's refusals, InfluxQL's
 * one-statement run under its declared bound, and InfluxDB 3's SQL split under the DataFusion grammar row. The pair's
 * switch ports or removes tests/unit/db/influxdb/ and names each title here in its case table.
 */
import "../../../setup-dom";
import { mockToastError } from "../../../helpers/mock-sonner";
import "../../../helpers/mock-navigation";

import { describe, test, expect, beforeEach, afterEach, mock, spyOn } from "bun:test";
import { act } from "@testing-library/react";
import { randomUUID } from "node:crypto";
import { renderHookWithEngineCatalog as renderHook } from "../../../helpers/engine-catalog";
import { mockGlobalFetch, restoreGlobalFetch } from "../../../helpers/mock-fetch";
import { storage } from "@/lib/storage";

// The shared file's mock of QuerySafetyDialog, copied with its export list: a spy the cases assert is never asked.
const isDangerousQueryMock = mock(
  (q: string) =>
    q.toUpperCase().includes("DROP") || q.toUpperCase().includes("DELETE") || q.toUpperCase().includes("TRUNCATE"),
);
mock.module("@/components/QuerySafetyDialog", () => ({
  isDangerousQuery: isDangerousQueryMock,
}));

import { useQueryExecution } from "@/hooks/use-query-execution";
import { statementRefusal } from "../../../helpers/browser-gate-by-type";
import { resolveSqlGrammar } from "@/lib/sql/grammar";
import { isMultiStatement } from "@/lib/sql/statement-splitter";
import type { DatabaseConnection, QueryTab } from "@/lib/types";
import type { ProviderMetadata } from "@/hooks/use-provider-metadata";

const mockConnection: DatabaseConnection = {
  id: "qe-pg-1",
  name: "Test PostgreSQL",
  type: "postgres",
  host: "localhost",
  port: 5432,
  user: "testuser",
  password: randomUUID(),
  database: "testdb",
  createdAt: new Date("2025-01-01T00:00:00Z"),
  environment: "development",
};

const mockMetadata: ProviderMetadata = {
  capabilities: {
    queryLanguage: "sql" as const,
    supportsExplain: true,
    explainFormat: "postgres-json" as const,
    supportsExternalQueryLimiting: true,
    supportsInlineRowEdit: true,
    supportsMaintenance: true,
    maintenanceOperations: ["vacuum", "analyze"],
    supportsConnectionString: true,
    defaultPort: 5432,
    schemaRefreshPattern: "^(CREATE|DROP|ALTER)\\b",
  },
  labels: {
    entityName: "Table",
    entityNamePlural: "Tables",
    rowName: "Row",
    rowNamePlural: "Rows",
    selectAction: "SELECT * FROM",
    generateAction: "Generate SELECT",
    analyzeAction: "Analyze",
    vacuumAction: "Vacuum",
    searchPlaceholder: "Search tables...",
    analyzeGlobalLabel: "Analyze All",
    analyzeGlobalTitle: "Analyze All Tables",
    analyzeGlobalDesc: "Analyze all tables in the database",
    vacuumGlobalLabel: "Vacuum All",
    vacuumGlobalTitle: "Vacuum All Tables",
    vacuumGlobalDesc: "Vacuum all tables in the database",
  },
};

const createTab = (overrides?: Partial<QueryTab>): QueryTab => ({
  id: "tab-1",
  name: "Query 1",
  query: "SELECT * FROM users",
  result: null,
  isExecuting: false,
  type: "sql",
  ...overrides,
});

const mockQueryResult = {
  rows: [
    { id: 1, name: "Alice" },
    { id: 2, name: "Bob" },
  ],
  fields: ["id", "name"],
  rowCount: 2,
  executionTime: 15,
  pagination: { limit: 500, offset: 0, hasMore: false, totalReturned: 2, wasLimited: false },
};

function createDefaultParams(overrides?: Record<string, unknown>) {
  const tab = createTab();
  const setTabsMock = mock((fn: unknown) => {
    // Apply function if it's a function (for state updater pattern)
    if (typeof fn === "function") {
      fn([tab]);
    }
  });

  return {
    activeConnection: mockConnection,
    metadata: mockMetadata,
    tabs: [tab],
    activeTabId: "tab-1",
    currentTab: tab,
    setTabs: setTabsMock,
    transactionActive: false,
    playgroundMode: false,
    fetchSchema: mock(async () => {}),
    queryEditorRef: { current: null },
    ...overrides,
  };
}

// =============================================================================
// The real influxdb row and the influxdb3 split (InfluxDB spec E2, A.11)
// =============================================================================
//
// What the InfluxQL read policy refuses, the editor refuses before anything is sent: no route is posted, the
// confirmation gate is never asked, and no history is written (E2). An allowed InfluxQL text is one statement and goes
// to /api/db/query whole, because the type's vocabulary row declares a text bound, which keeps the SQL splitter off even
// while metadata is loading. An InfluxDB 3 text is SQL, split by the SQL splitter under the DataFusion grammar row.
describe("the real influxdb row and the influxdb3 split", () => {
  const influxdbConnection: DatabaseConnection = {
    ...mockConnection,
    id: "qe-influxdb",
    name: "Telegraf",
    type: "influxdb",
    port: 8086,
  };
  const influxdb3Connection: DatabaseConnection = {
    ...mockConnection,
    id: "qe-influxdb3",
    name: "Edge",
    type: "influxdb3",
    port: 8181,
  };
  // No background plan request: neither type declares an explain format, so every request below is the run's own.
  const influxqlMetadata: ProviderMetadata = {
    ...mockMetadata,
    capabilities: {
      ...mockMetadata.capabilities,
      queryLanguage: "influxql",
      supportsExplain: false,
      explainFormat: undefined,
    },
  };
  const influxdb3Metadata: ProviderMetadata = {
    ...mockMetadata,
    capabilities: {
      ...mockMetadata.capabilities,
      queryLanguage: "sql",
      supportsExplain: false,
      explainFormat: undefined,
    },
  };
  let history: ReturnType<typeof spyOn>;

  beforeEach(() => {
    history = spyOn(storage, "addToHistory").mockImplementation(() => {});
    isDangerousQueryMock.mockClear();
    mockToastError.mockClear();
  });

  afterEach(() => {
    history.mockRestore();
    restoreGlobalFetch();
  });

  function mount(connection: DatabaseConnection, metadata: ProviderMetadata | null) {
    const tabs = [createTab({ result: { ...mockQueryResult } })];
    const setTabs = mock((fn: unknown) => {
      if (typeof fn === "function") tabs.splice(0, tabs.length, ...(fn as (prev: QueryTab[]) => QueryTab[])(tabs));
    });
    const fetchMock = mockGlobalFetch({
      "/api/db/multi-query": { ok: true, json: mockQueryResult },
      "/api/db/query": { ok: true, json: mockQueryResult },
    });
    const params = createDefaultParams({ activeConnection: connection, metadata, tabs, currentTab: tabs[0], setTabs });
    const { result } = renderHook(() => useQueryExecution(params));
    return { result, tabs, fetchMock };
  }

  test.each([
    ["a write", "DROP DATABASE telegraf"],
    ["a second statement after a semicolon", "SHOW DATABASES; DROP DATABASE telegraf"],
    ["a second statement after a carriage return ends a comment", "SHOW DATABASES -- c\r; DROP DATABASE telegraf"],
    ["INTO", "SELECT temp INTO other..x FROM home"],
    ["a control character", "SELECT * FROM cpu WHERE host = 'a\u0001'"],
    ["an unterminated regex", "SELECT * FROM cpu WHERE host =~ /web"],
    ["Flux", 'from(bucket: "telegraf") |> range(start: -1h)'],
    ["65,537 bytes of text", `SELECT * FROM cpu -- ${"x".repeat(65_537 - 21)}`],
  ])("refuses %s in the browser, with zero fetch and zero history entries", async (_label, text) => {
    const sentence = statementRefusal(text, "influxdb");
    expect(sentence).toBeDefined();
    const { result, tabs, fetchMock } = mount(influxdbConnection, influxqlMetadata);
    let returned: boolean | undefined;
    await act(async () => {
      returned = await result.current.executeQuery(text);
    });
    expect(returned).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(history).not.toHaveBeenCalled();
    expect(isDangerousQueryMock).not.toHaveBeenCalled();
    expect(tabs[0].runError).toBe(sentence);
    expect(mockToastError).toHaveBeenCalledWith("Statement Refused", { description: sentence });
  });

  test("Proceed and an explain run refuse it the same way, with zero fetch and zero history entries", async () => {
    const { result, fetchMock } = mount(influxdbConnection, influxqlMetadata);
    await act(async () => {
      result.current.forceExecuteQuery("DROP DATABASE telegraf");
    });
    await act(async () => {
      await result.current.executeQuery("DROP DATABASE telegraf", undefined, true);
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(history).not.toHaveBeenCalled();
  });

  test.each([
    ["declared", influxqlMetadata],
    ["still loading", null],
  ] as const)(
    "an allowed InfluxQL text goes to /api/db/query whole with metadata %s, and is written to history once",
    async (_label, metadata) => {
      // A `;` inside a regex: the lexer reads one statement, and the SQL splitter would cut it in two.
      const buffer = "SELECT * FROM cpu WHERE host =~ /a;b/";
      expect(statementRefusal(buffer, "influxdb")).toBeUndefined();
      expect(isMultiStatement(buffer, resolveSqlGrammar("postgres"))).toBe(true);
      const { result, fetchMock } = mount(influxdbConnection, metadata);
      let returned: boolean | undefined;
      await act(async () => {
        returned = await result.current.executeQuery(buffer);
      });
      expect(returned).toBe(true);
      const paths = fetchMock.mock.calls.map(([input]) => new URL(String(input), "http://localhost:3000").pathname);
      expect(paths).toEqual(["/api/db/query"]);
      expect(JSON.parse((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body as string).sql).toBe(
        buffer,
      );
      expect(history).toHaveBeenCalledTimes(1);
    },
  );

  test("an InfluxDB 3 text is split by the SQL splitter under the DataFusion row and goes to /api/db/multi-query", async () => {
    const buffer = "SELECT * FROM cpu LIMIT 1;\nSELECT * FROM mem LIMIT 1";
    expect(statementRefusal(buffer, "influxdb3")).toBeUndefined();
    expect(isMultiStatement(buffer, resolveSqlGrammar("influxdb3"))).toBe(true);
    const { result, fetchMock } = mount(influxdb3Connection, influxdb3Metadata);
    await act(async () => {
      await result.current.executeQuery(buffer);
    });
    const paths = fetchMock.mock.calls.map(([input]) => new URL(String(input), "http://localhost:3000").pathname);
    expect(paths).toEqual(["/api/db/multi-query"]);
  });

  test("an InfluxDB 3 text with a semicolon only inside a comment stays one statement on /api/db/query", async () => {
    const buffer = "-- newest; then oldest\nSELECT * FROM cpu LIMIT 1";
    expect(isMultiStatement(buffer, resolveSqlGrammar("influxdb3"))).toBe(false);
    const { result, fetchMock } = mount(influxdb3Connection, influxdb3Metadata);
    await act(async () => {
      await result.current.executeQuery(buffer);
    });
    const paths = fetchMock.mock.calls.map(([input]) => new URL(String(input), "http://localhost:3000").pathname);
    expect(paths).toEqual(["/api/db/query"]);
  });
});
