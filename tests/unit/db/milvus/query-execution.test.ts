/**
 * Milvus's row of the browser's statement gate through the real execution hook: the describe moved whole out of the
 * shared test tests/hooks/use-query-execution.test.ts, with its title, its tests' titles, inputs and assertions and its
 * source comment kept, and the file's `mock.module` of `@/components/QuerySafetyDialog`, the sonner and navigation
 * helpers, `createTab`, `createDefaultParams`, `mockConnection` (its password generated at run time), `mockMetadata` and
 * `mockQueryResult` copied. The rule over every engine, that a statement the connection type's editor refuses is refused
 * in the browser with zero fetch and zero history entries, stays in that file on its stand-in describe ("a statement the
 * connection type's editor refuses"). Milvus's switch removes tests/unit/db/milvus/ whole and names each title here in
 * its case table.
 */
import "../../../setup-dom";
import { mockToastError } from "../../../helpers/mock-sonner";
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
import { milvusRefusal } from "@/lib/db/providers/vector/milvus/guard";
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
// The real milvus row (vector-family E10, E34, VF9)
// =============================================================================
//
// A request that could make the server call another service is a phase 0 refusal of guard.ts, which the real
// vocabulary row applies in the browser: nothing is posted to any route, the query-safety route included, and no
// history is written. A phase 1 refusal needs the schema, so it reaches the route once and is written to history as
// an error carrying Studio's sentence.
describe("the real milvus row", () => {
  const milvusConnection: DatabaseConnection = { ...mockConnection, id: "qe-milvus", name: "Vectors", type: "milvus" };
  const ENDPOINT = "http://127.0.0.1:9/";
  const E34_CORPUS: readonly (readonly [string, string])[] = [
    [
      "a model ranker in functionScore on search",
      `POST /v2/vectordb/entities/search\n{"collectionName": "docs_int64", "annsField": "vec", "data": [[0.1, 0.2]], "limit": 5, "functionScore": {"functions": [{"name": "r", "type": "Rerank", "inputFieldNames": ["title"], "params": {"reranker": "model", "provider": "tei", "endpoint": "${ENDPOINT}"}}]}}`,
    ],
    [
      "a model ranker in functionScore on hybrid search",
      `POST /v2/vectordb/entities/hybrid_search\n{"collectionName": "docs_varchar", "search": [{"annsField": "f16", "data": [[0.1, 0.2]], "limit": 10}], "rerank": {"strategy": "rrf", "params": {"k": 60}}, "limit": 5, "functionScore": {"functions": [{"name": "m", "type": "Rerank", "params": {"reranker": "model", "endpoint": "${ENDPOINT}"}}]}}`,
    ],
    [
      "functionChains with an endpoint parameter",
      `POST /v2/vectordb/entities/search\n{"collectionName": "docs_int64", "annsField": "vec", "data": [[0.1, 0.2]], "limit": 5, "functionChains": [{"params": {"endpoint": "${ENDPOINT}"}}]}`,
    ],
    [
      "an endpoint key nested in searchParams",
      `POST /v2/vectordb/entities/search\n{"collectionName": "docs_int64", "annsField": "vec", "data": [[0.1, 0.2]], "limit": 5, "searchParams": {"params": {"ef": 64, "endpoint": "${ENDPOINT}"}}}`,
    ],
    [
      "a url key in rerank.params",
      `POST /v2/vectordb/entities/hybrid_search\n{"collectionName": "docs_varchar", "search": [{"annsField": "f16", "data": [[0.1, 0.2]], "limit": 10}], "rerank": {"strategy": "rrf", "params": {"k": 60, "url": "${ENDPOINT}"}}, "limit": 5}`,
    ],
    ["a write route", 'POST /v2/vectordb/entities/insert\n{"collectionName": "docs_int64", "data": [{"seq": 1}]}'],
  ];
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

  function mount(route: MockFetchResponse) {
    const tabs = [createTab({ result: { ...mockQueryResult } })];
    const setTabs = mock((fn: unknown) => {
      if (typeof fn === "function") tabs.splice(0, tabs.length, ...(fn as (prev: QueryTab[]) => QueryTab[])(tabs));
    });
    const fetchMock = mockGlobalFetch({ "/api/": route });
    const params = createDefaultParams({ activeConnection: milvusConnection, tabs, currentTab: tabs[0], setTabs });
    const { result } = renderHook(() => useQueryExecution(params));
    return { result, tabs, fetchMock };
  }

  test.each(E34_CORPUS)("refuses %s in the browser, with zero fetch and zero history entries", async (_label, text) => {
    const sentence = milvusRefusal(text);
    expect(sentence).toBeDefined();
    const { result, tabs, fetchMock } = mount({ json: mockQueryResult });
    let returned: boolean | undefined;
    await act(async () => {
      returned = await result.current.executeQuery(text);
    });
    expect(returned).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(history).not.toHaveBeenCalled();
    expect(isDangerousQueryMock).not.toHaveBeenCalled();
    expect(tabs[0].runError).toBe(sentence);
  });

  test.each(E34_CORPUS)("Proceed and an explain run refuse %s, with zero fetch", async (_label, text) => {
    const { result, fetchMock } = mount({ json: mockQueryResult });
    await act(async () => {
      result.current.forceExecuteQuery(text);
    });
    await act(async () => {
      await result.current.executeQuery(text, undefined, true);
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(history).not.toHaveBeenCalled();
  });

  test("a phase 1 refusal reaches the route once and is written to history as an error with Studio's sentence", async () => {
    // Text aimed at a field an embedding function produces passes guard.ts, which cannot see the schema; the
    // provider refuses it after its metadata read, and the route answers with Studio's sentence (VF9).
    const text =
      'POST /v2/vectordb/entities/search\n{"collectionName": "docs_semantic", "annsField": "embedding", "data": ["what is a vector index"], "limit": 5}';
    expect(milvusRefusal(text)).toBeUndefined();
    const SENTENCE = "Studio refuses this request before running it.";
    const { result, fetchMock } = mount({ status: 400, json: { error: SENTENCE } });
    await act(async () => {
      await result.current.executeQuery(text);
    });
    expect(fetchMock.mock.calls.map(([input]) => new URL(String(input), "http://localhost:3000").pathname)).toEqual([
      "/api/db/query",
    ]);
    expect(history).toHaveBeenCalledTimes(1);
    expect(history.mock.calls[0][0]).toMatchObject({ status: "error", errorMessage: SENTENCE, query: text });
  });
});
