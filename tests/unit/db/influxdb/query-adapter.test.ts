/**
 * InfluxDB's embedded workspace run cases: describe "the real influxdb row in the embedded workspace", with its banner
 * and comment, moved out of the shared test tests/hooks/use-query-adapter.test.ts with its titles, inputs and
 * assertions kept. The harness is the least of that file's that loads and that these cases read: the DOM, the shared
 * sonner mock, the engine catalog's hook renderer, and copies of its `makeConnection`, `makeTab`, `makeQueryResult`,
 * `createMutableTabs` and `makeHookParams`. The rule over every engine stays in that file on describe "a statement the
 * connection type's editor refuses", whose stand-in vocabulary refuses a text on the same four paths (the run, Proceed,
 * the unlimited run and Load More); these cases pin the pair's own fact, that the InfluxQL read policy is the influxdb
 * row's refusal. The pair's switch ports or removes tests/unit/db/influxdb/ and names each title here in its case
 * table.
 */
import "../../../setup-dom";
import "../../../helpers/mock-sonner";

import { describe, test, expect, mock } from "bun:test";
import { influxqlRefusal } from "@/lib/languages/influxql/policy";
import { act } from "@testing-library/react";
import { renderHookWithEngineCatalog as renderHook } from "../../../helpers/engine-catalog";

import { useQueryAdapter } from "@/workspace/hooks/use-query-adapter";
import type { DatabaseConnection, QueryTab } from "@/lib/types";
import type { WorkspaceQueryResult, WorkspaceFeatures } from "@/workspace/types";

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

function createMutableTabs(initial: QueryTab[]) {
  const tabs = [...initial];
  const setTabs = (fn: (prev: QueryTab[]) => QueryTab[]) => {
    const updated = fn(tabs);
    tabs.splice(0, tabs.length, ...updated);
  };
  return { tabs, setTabs: setTabs as unknown as React.Dispatch<React.SetStateAction<QueryTab[]>> };
}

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
// The real influxdb row in the embedded workspace (InfluxDB spec E2)
// =============================================================================
//
// The InfluxQL policy is the influxdb row's `refuse`, so the embedded surface must stop a refused statement before
// the host's fetch on the four paths a host's user can take; influxdb3 is SQL and its provider refuses it.
describe("the real influxdb row in the embedded workspace", () => {
  const REFUSED = 'SHOW DATABASES DROP MEASUREMENT "home"';
  const sentence = influxqlRefusal(REFUSED);

  function mount(tab: QueryTab = makeTab({ query: REFUSED, type: "influxql" })) {
    const onQueryExecute = mock(() => Promise.resolve(makeQueryResult()));
    const { tabs, setTabs } = createMutableTabs([tab]);
    const params = makeHookParams({
      activeConnection: makeConnection({ type: "influxdb" }),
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
        if (run === "executeQuery") await result.current.executeQuery(REFUSED);
        else if (run === "forceExecuteQuery") result.current.forceExecuteQuery(REFUSED);
        else {
          result.current.setUnlimitedWarningOpen(true);
          result.current.setPendingUnlimitedQuery({ query: REFUSED, tabId: "tab-1" });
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

  test("Load More refuses the statement it pages", async () => {
    const { result, tabs, onQueryExecute } = mount(
      makeTab({
        query: "SHOW DATABASES",
        resultQuery: REFUSED,
        type: "influxql",
        result: {
          rows: [{ name: "home" }],
          fields: ["name"],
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
