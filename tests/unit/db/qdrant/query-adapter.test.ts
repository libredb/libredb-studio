/**
 * The real qdrant row in the embedded workspace: the describe moved whole out of the shared test
 * tests/hooks/use-query-adapter.test.ts, with its comment, title, its tests' titles, inputs and assertions kept, and the
 * file-local builders it reads (`makeConnection`, `makeTab`, `makeQueryResult`, `createMutableTabs`, `makeHookParams`)
 * copied. The rule over every engine, that a statement the connection type's editor refuses never reaches the host's
 * fetch, stays in that file on its stand-in describe and the real influxdb row. Qdrant's switch removes
 * tests/unit/db/qdrant/ whole and names each title here in its case table.
 */
import "../../../setup-dom";
import "../../../helpers/mock-sonner";

import { describe, test, expect, mock } from "bun:test";
import qdrantDocs from "../../../fixtures/vector/corpus/qdrant-docs.json";
import { qdrantRefusal } from "@/lib/db/providers/vector/qdrant/guard";
import { act } from "@testing-library/react";
import { renderHookWithEngineCatalog as renderHook } from "../../../helpers/engine-catalog";

import { useQueryAdapter } from "@/workspace/hooks/use-query-adapter";
import type { DatabaseConnection, QueryTab } from "@/lib/types";
import type { WorkspaceQueryResult, WorkspaceFeatures } from "@/workspace/types";

// ── Test Data ───────────────────────────────────────────────────────────────

const makeConnection = (overrides: Partial<DatabaseConnection> = {}): DatabaseConnection => ({
  id: "conn-1",
  name: "Test DB",
  type: "postgres",
  createdAt: new Date(),
  managed: true,
  ...overrides,
});

const makeTab = (overrides: Partial<QueryTab> = {}): QueryTab => ({
  id: "tab-1",
  name: "Query 1",
  query: "SELECT * FROM users",
  result: null,
  isExecuting: false,
  type: "sql",
  ...overrides,
});

const makeQueryResult = (overrides: Partial<WorkspaceQueryResult> = {}): WorkspaceQueryResult => ({
  rows: [
    { id: 1, name: "Alice" },
    { id: 2, name: "Bob" },
  ],
  fields: ["id", "name"],
  rowCount: 2,
  executionTime: 42,
  pagination: {
    limit: 500,
    offset: 0,
    hasMore: false,
    totalReturned: 2,
    wasLimited: false,
  },
  ...overrides,
});

// ── Helper for mutable tabs array ────────────────────────────────────────────

function createMutableTabs(initial: QueryTab[]) {
  const tabs = [...initial];
  const setTabs = (fn: (prev: QueryTab[]) => QueryTab[]) => {
    const updated = fn(tabs);
    tabs.splice(0, tabs.length, ...updated);
  };
  return { tabs, setTabs: setTabs as unknown as React.Dispatch<React.SetStateAction<QueryTab[]>> };
}

// ── Default hook params factory ──────────────────────────────────────────────

function makeHookParams(overrides: Record<string, unknown> = {}) {
  const defaultTab = makeTab();
  const { tabs, setTabs } = createMutableTabs([defaultTab]);
  const onQueryExecute = mock(() => Promise.resolve(makeQueryResult()));
  const fetchSchema = mock(() => Promise.resolve());

  return {
    activeConnection: makeConnection(),
    onQueryExecute,
    tabs,
    activeTabId: "tab-1",
    currentTab: defaultTab,
    setTabs,
    fetchSchema,
    features: {} as Partial<WorkspaceFeatures>,
    ...overrides,
  };
}

// =============================================================================
// The real qdrant row in the embedded workspace (vector-family spec 4.2)
// =============================================================================
//
// The host owns the fetch behind `onQueryExecute`, so a refused statement must never reach it, on any of the four
// paths a host's user can take.
describe("the real qdrant row in the embedded workspace", () => {
  const NON_LOCAL_MODEL = /"model"\s*:\s*"(?!(?:qdrant\/bm25|bm25)")/;
  const HOSTED = (qdrantDocs as { blocks: { text: string }[] }).blocks.find(
    (block) => NON_LOCAL_MODEL.test(block.text) && /^\s*POST /.test(block.text),
  )?.text;
  if (HOSTED === undefined) throw new Error("the corpus holds no hosted-model request");
  const sentence = qdrantRefusal(HOSTED);

  function mount(tab: QueryTab = makeTab({ query: HOSTED, type: "qdrant" })) {
    const onQueryExecute = mock(() => Promise.resolve(makeQueryResult()));
    const { tabs, setTabs } = createMutableTabs([tab]);
    const params = makeHookParams({
      activeConnection: makeConnection({ type: "qdrant" }),
      tabs,
      currentTab: tabs[0],
      setTabs,
      onQueryExecute,
    });
    const { result } = renderHook(() => useQueryAdapter(params as never));
    return { result, tabs, onQueryExecute };
  }

  test.each(["executeQuery", "forceExecuteQuery", "unlimited"] as const)(
    "%s hands the host nothing and writes Studio's sentence to the tab",
    async (run) => {
      expect(sentence).toBeDefined();
      const { result, tabs, onQueryExecute } = mount();
      await act(async () => {
        if (run === "executeQuery") await result.current.executeQuery(HOSTED);
        else if (run === "forceExecuteQuery") result.current.forceExecuteQuery(HOSTED);
        else {
          result.current.setUnlimitedWarningOpen(true);
          result.current.setPendingUnlimitedQuery({ query: HOSTED, tabId: "tab-1" });
        }
      });
      if (run === "unlimited") {
        await act(async () => {
          result.current.handleUnlimitedQuery();
        });
      }
      expect(onQueryExecute).not.toHaveBeenCalled();
      expect(tabs[0].runError).toBe(sentence);
    },
  );

  test("Load More refuses the request it pages", async () => {
    const { result, tabs, onQueryExecute } = mount(
      makeTab({
        query: "GET /collections",
        resultQuery: HOSTED,
        type: "qdrant",
        result: {
          rows: [{ id: 1 }],
          fields: ["id"],
          rowCount: 1,
          executionTime: 1,
          pagination: { limit: 50, offset: 0, hasMore: true, totalReturned: 50, wasLimited: true },
        },
        currentOffset: 50,
      }),
    );
    await act(async () => {
      result.current.handleLoadMore();
    });
    expect(onQueryExecute).not.toHaveBeenCalled();
    expect(tabs[0].runError).toBe(sentence);
  });
});
