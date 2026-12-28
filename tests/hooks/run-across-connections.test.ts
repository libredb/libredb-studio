import "../setup-dom";
import "../helpers/mock-sonner";
import "../helpers/mock-navigation";

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { act, waitFor } from "@testing-library/react";
import { renderHookWithEngineCatalog as renderHook } from "../helpers/engine-catalog";
import { mockGlobalFetch, restoreGlobalFetch } from "../helpers/mock-fetch";
import { useQueryExecution } from "@/hooks/use-query-execution";
import { useTabManager } from "@/hooks/use-tab-manager";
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
  answer: (rows: Record<string, unknown>[]) => void;
  fail: (message: string) => void;
}
const asked = new Map<string, Asked>();

const resultOf = (rows: Record<string, unknown>[]) => ({
  rows,
  fields: Object.keys(rows[0]),
  rowCount: rows.length,
  executionTime: 1,
});

function useTabs(id: string) {
  const activeConnection = connections.get(id)!;
  const { tabs, activeTabId, currentTab, setTabs } = useTabManager({
    activeConnection,
    metadata: null,
    schema: [],
    persistWorkspace: true,
  });
  return { activeConnection, tabs, activeTabId, currentTab, setTabs, fetchSchema: async () => {} };
}

function useStandaloneShell({ id }: { id: string }) {
  const page = useTabs(id);
  const { executeQuery } = useQueryExecution({
    ...page,
    metadata: null,
    transactionActive: false,
    playgroundMode: false,
    queryEditorRef: { current: null },
  });
  return { ...page, run: executeQuery };
}

function useEmbeddedShell({ id }: { id: string }) {
  const page = useTabs(id);
  const { executeQuery } = useQueryAdapter({
    ...page,
    features: {},
    onQueryExecute: (_connectionId, sql) =>
      new Promise((resolve, reject) => {
        asked.set(sql, {
          answer: (rows) => resolve(resultOf(rows)),
          fail: (message) => reject(new Error(message)),
        });
      }),
  });
  return { ...page, run: executeQuery };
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
            answer: (rows) => resolve({ json: resultOf(rows) }),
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
      const tabs = [{ id: "default", name: "Query 1", query: `SELECT '${id}'`, type: "sql" }];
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

      expect(result.current.tabs.map((tab) => tab.result)).toEqual([null]);
    });

    test("does not write its failure into the other connection's tab", async () => {
      const { result, open } = await pageThatAsked("SELECT 1");
      open("second");
      await settle(() => asked.get("SELECT 1")!.fail("relation of first does not exist"));

      expect(result.current.tabs.map((tab) => tab.runError)).toEqual([undefined]);
    });

    test("goes on beside a run there, and its rows are in its own tab when the person is back", async () => {
      const { result, run, open } = await pageThatAsked("SELECT 1");
      const own = result.current.currentTab.id;
      await waitFor(() => expect(localStorage.getItem(recordKey("first"))).toContain(own), { timeout: 2_000 });

      open("second");
      await run("SELECT 2");
      expect(asked.get("SELECT 1")!.signal?.aborted).not.toBe(true);
      open("first");
      await settle(() => {
        asked.get("SELECT 2")!.answer([{ of: "second" }]);
        asked.get("SELECT 1")!.answer([{ of: "first" }]);
      });

      expect(result.current.tabs.map((tab) => tab.result?.rows)).toEqual([[{ of: "first" }]]);
    });
  });
});
