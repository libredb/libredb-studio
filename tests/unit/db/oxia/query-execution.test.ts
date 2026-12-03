/**
 * Oxia's row of the browser's statement gate through the real execution hook: the describe "the real oxia row" moved
 * whole out of the shared test tests/hooks/use-query-execution.test.ts, with its title, its tests' titles, inputs and
 * assertions and its source comment kept, and the file's `mock.module` of `@/components/QuerySafetyDialog`, the sonner
 * and navigation helpers, `createTab`, `createDefaultParams`, `mockConnection` (its password generated at run time),
 * `mockMetadata` and `mockQueryResult` copied. The rule over every engine, that a statement the connection type's
 * editor refuses is refused in the browser with zero fetch and zero history entries, stays in that file on its stand-in
 * describe ("a statement the connection type's editor refuses"). Oxia's switch ports or retires each title here
 * through its case table.
 */
import "../../../setup-dom";
import "../../../helpers/mock-sonner";
import "../../../helpers/mock-navigation";

import { describe, test, expect, beforeEach, afterEach, mock, spyOn } from "bun:test";
import { act } from "@testing-library/react";
import { randomUUID } from "node:crypto";
import { renderHookWithEngineCatalog as renderHook } from "../../../helpers/engine-catalog";
import { mockGlobalFetch, restoreGlobalFetch, type MockFetchResponse } from "../../../helpers/mock-fetch";
import { storage } from "@/lib/storage";

// ── Mock QuerySafetyDialog ──────────────────────────────────────────────────
// The stub is deliberately more permissive than the real predicate - it answers for
// DROP/DELETE/TRUNCATE only - which is what lets the UPDATE and DDL tests further
// down execute without a confirmation. It is a spy so the gate test can assert WHICH
// text the hook asks about; what the real predicate ANSWERS for that text is pinned
// in tests/components/QuerySafetyDialog.test.tsx.
const isDangerousQueryMock = mock(
  (q: string) =>
    q.toUpperCase().includes("DROP") || q.toUpperCase().includes("DELETE") || q.toUpperCase().includes("TRUNCATE"),
);
mock.module("@/components/QuerySafetyDialog", () => ({
  isDangerousQuery: isDangerousQueryMock,
}));

import { useQueryExecution } from "@/hooks/use-query-execution";
import { oxiaRefusal } from "@/lib/languages/oxiacli/guard";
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
// The real oxia row (SB2-4.2)
// =============================================================================
//
// A write is refused by guard.ts, which the real vocabulary row applies in the browser: nothing is posted to any
// route and no history is written. A read asks nothing and runs.
describe("the real oxia row", () => {
  const oxiaConnection: DatabaseConnection = { ...mockConnection, id: "qe-oxia", name: "Metadata", type: "oxia" };
  let history: ReturnType<typeof spyOn>;

  beforeEach(() => {
    history = spyOn(storage, "addToHistory").mockImplementation(() => {});
    isDangerousQueryMock.mockClear();
  });

  afterEach(() => {
    history.mockRestore();
    restoreGlobalFetch();
  });

  function mount(route: MockFetchResponse) {
    const tabs = [createTab({ result: { ...mockQueryResult } })];
    const setTabs = mock((fn: unknown) => {
      if (typeof fn === "function") tabs.splice(0, tabs.length, ...(fn as (prev: QueryTab[]) => QueryTab[])(tabs));
    });
    const fetchMock = mockGlobalFetch({ "/api/": route });
    const params = createDefaultParams({ activeConnection: oxiaConnection, tabs, currentTab: tabs[0], setTabs });
    const { result } = renderHook(() => useQueryExecution(params));
    return { result, tabs, fetchMock };
  }

  test("put /a b is refused in the browser with guard.ts's sentence, before any request", async () => {
    const sentence = oxiaRefusal("put /a b");
    expect(sentence).toBeDefined();
    const { result, tabs, fetchMock } = mount({ json: mockQueryResult });
    let returned: boolean | undefined;
    await act(async () => {
      returned = await result.current.executeQuery("put /a b");
    });
    expect(returned).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(history).not.toHaveBeenCalled();
    expect(isDangerousQueryMock).not.toHaveBeenCalled();
    expect(tabs[0].runError).toBe(sentence);
  });

  test("get /a runs with no prompt", async () => {
    const { result, fetchMock } = mount({ json: mockQueryResult });
    await act(async () => {
      await result.current.executeQuery("get /a");
    });
    expect(result.current.safetyCheckQuery).toBeNull();
    expect(fetchMock.mock.calls.map(([input]) => new URL(String(input), "http://localhost:3000").pathname)).toEqual([
      "/api/db/query",
    ]);
  });
});
