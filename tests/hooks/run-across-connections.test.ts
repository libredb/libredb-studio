import "../setup-dom";
import "../helpers/mock-sonner";
import "../helpers/mock-navigation";

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { act, waitFor } from "@testing-library/react";
import { renderHookWithEngineCatalog as renderHook } from "../helpers/engine-catalog";
import { mockGlobalFetch, restoreGlobalFetch } from "../helpers/mock-fetch";
import { useQueryExecution } from "@/hooks/use-query-execution";
import { useTabManager } from "@/hooks/use-tab-manager";
import type { DatabaseObject } from "@/lib/db/types";
import type { DatabaseConnection } from "@/lib/types";
import { useQueryAdapter } from "@/workspace/hooks/use-query-adapter";

/*
 * A person runs a statement on one connection and opens another one before the answer is there. Both shells find the tab
 * an answer belongs to by the tab's id alone, and the tabs on screen are another connection's by then.
 */

const recordKey = (id: string) => `libredb_workspace_tabs_v1:${id}`;
const connections = new Map<string, DatabaseConnection>(
  ["first", "second"].map((id) => [id, { id, name: id, type: "postgres", host: "localhost", createdAt: new Date() }]),
);

/** A statement that was sent and has no answer yet. */
interface Asked {
  signal?: AbortSignal;
  answer: (rows: Record<string, unknown>[], hasMore?: boolean) => void;
  fail: (message: string) => void;
}
const asked = new Map<string, Asked>();

const resultOf = (rows: Record<string, unknown>[], hasMore = false) => ({
  rows,
  fields: Object.keys(rows[0]),
  rowCount: rows.length,
  executionTime: 1,
  pagination: { limit: rows.length, offset: 0, hasMore, totalReturned: rows.length, wasLimited: hasMore },
});

const orders: DatabaseObject = { path: ["public", "orders"], name: "orders", kind: "table" };

function useTabs(id: string) {
  const activeConnection = connections.get(id)!;
  const { tabs, activeTabId, currentTab, setTabs, openSourceTab } = useTabManager({
    activeConnection,
    metadata: null,
    schema: [],
    persistWorkspace: true,
  });
  return { activeConnection, tabs, activeTabId, currentTab, setTabs, openSourceTab, fetchSchema: async () => {} };
}

function useStandaloneShell({ id }: { id: string }) {
  const page = useTabs(id);
  const { executeQuery, handleLoadMore } = useQueryExecution({
    ...page,
    metadata: null,
    transactionActive: false,
    playgroundMode: false,
    queryEditorRef: { current: null },
  });
  return { ...page, run: executeQuery, loadMore: handleLoadMore };
}

function useEmbeddedShell({ id }: { id: string }) {
  const page = useTabs(id);
  const { executeQuery, handleLoadMore } = useQueryAdapter({
    ...page,
    features: {},
    onQueryExecute: (_connectionId, sql) =>
      new Promise((resolve, reject) => {
        asked.set(sql, {
          answer: (rows, hasMore) => resolve(resultOf(rows, hasMore)),
          fail: (message) => reject(new Error(message)),
        });
      }),
  });
  return { ...page, run: executeQuery, loadMore: handleLoadMore };
}

describe.each([
  ["standalone", useStandaloneShell],
  ["embedded", useEmbeddedShell],
])("a statement still running on a connection the person has left, %s", (_shell, useShell) => {
  beforeEach(() => {
    localStorage.clear();
    asked.clear();
    mockGlobalFetch({
      "/api/db/query": async (request) => {
        const { sql } = (await request.json()) as { sql: string };
        return new Promise((resolve) => {
          asked.set(sql, {
            signal: request.signal,
            answer: (rows, hasMore) => resolve({ json: resultOf(rows, hasMore) }),
            fail: (error) => resolve({ status: 400, json: { error } }),
          });
        });
      },
    });
  });
  afterEach(restoreGlobalFetch);

  /** A page with `first` open, whose run of `sql` was sent and not answered. */
  async function pageThatAsked(sql: string) {
    const { result, rerender } = renderHook(useShell, { initialProps: { id: "first" } });
    const run = async (statement: string) => {
      act(() => void result.current.run(statement));
      await waitFor(() => expect(asked.has(statement)).toBe(true));
    };
    await run(sql);
    return { result, run, open: (id: string) => rerender({ id }) };
  }
  const settle = (deliver: () => void) =>
    act(async () => {
      deliver();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

  // The tabs of a browser that Studio was open in before, and of one it was not.
  const byAnEarlierVersion = () => {
    for (const id of connections.keys()) {
      const tabs = [
        { id: "default", name: "Query 1", query: `SELECT '${id}'`, type: "sql" },
        {
          id: "source:table:public%1Forders",
          name: "Source: public.orders",
          query: "",
          type: "sql",
          source: { path: orders.path, kind: orders.kind },
        },
      ];
      localStorage.setItem(recordKey(id), JSON.stringify({ activeTabId: "default", tabs }));
    }
  };
  describe.each([
    ["with no tabs stored", () => {}],
    ["with the tabs an earlier version stored", byAnEarlierVersion],
  ])("%s", (_tabs, storeTabs) => {
    beforeEach(storeTabs);

    test("does not write its rows into the other connection's tab", async () => {
      const { result, open } = await pageThatAsked("SELECT 1");
      open("second");
      await settle(() => asked.get("SELECT 1")!.answer([{ of: "first" }]));

      expect(result.current.tabs.filter((tab) => tab.result !== null)).toEqual([]);
    });

    test("does not write its failure into the other connection's tab", async () => {
      const { result, open } = await pageThatAsked("SELECT 1");
      open("second");
      await settle(() => asked.get("SELECT 1")!.fail("relation of first does not exist"));

      expect(result.current.tabs.filter((tab) => tab.runError !== undefined)).toEqual([]);
    });

    test("does not write its rows into the other connection's Source tab of the same object", async () => {
      const { result, run, open } = await pageThatAsked("SELECT 1");
      act(() => result.current.openSourceTab(orders));
      const inFront = result.current.currentTab;
      expect(inFront.source).toEqual({ path: orders.path, kind: orders.kind });
      await run("INSERT INTO orders VALUES (1)");
      open("second");
      act(() => result.current.openSourceTab(orders));
      await settle(() => asked.get("INSERT INTO orders VALUES (1)")!.answer([{ of: "first" }]));

      expect(result.current.currentTab.source).toEqual({ path: orders.path, kind: orders.kind });
      expect(result.current.tabs.filter((tab) => tab.result !== null)).toEqual([]);
    });

    // At once: nothing of the first connection's tabs has been stored on this page by then.
    test("goes on beside a run there, and its rows are in its own tab when the person is back", async () => {
      const { result, run, open } = await pageThatAsked("SELECT 1");
      open("second");
      await run("SELECT 2");
      expect(asked.get("SELECT 1")!.signal?.aborted).not.toBe(true);
      open("first");
      await settle(() => {
        asked.get("SELECT 2")!.answer([{ of: "second" }]);
        asked.get("SELECT 1")!.answer([{ of: "first" }]);
      });

      expect(result.current.tabs.flatMap((tab) => tab.result?.rows ?? [])).toEqual([{ of: "first" }]);
      expect(result.current.currentTab.result?.rows).toEqual([{ of: "first" }]);
    });
  });

  test("a further page is not shown as the whole result where the rows before it are gone", async () => {
    const { result, open } = await pageThatAsked("SELECT 1");
    await settle(() => asked.get("SELECT 1")!.answer([{ n: 1 }, { n: 2 }], true));
    asked.clear();
    act(() => result.current.loadMore());
    await waitFor(() => expect(asked.has("SELECT 1")).toBe(true));

    open("second");
    open("first");
    await settle(() => asked.get("SELECT 1")!.answer([{ n: 3 }, { n: 4 }]));

    expect(result.current.currentTab.result).toBeNull();
    expect(result.current.currentTab.isExecuting || result.current.currentTab.isLoadingMore).toBeFalsy();
  });
});
