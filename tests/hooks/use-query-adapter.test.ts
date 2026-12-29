import "../setup-dom";
import "../helpers/mock-sonner";

import { describe, test, expect, mock, spyOn, beforeEach, afterEach } from "bun:test";
import { randomUUID } from "node:crypto";
import type { ProviderFunction } from "@libredb/provider-sdk/calls";
import { STAND_IN_TYPE, standInClientCatalog } from "../helpers/stand-in-vocabulary";
import { act } from "@testing-library/react";
import { renderHookWithEngineCatalog as renderHook } from "../helpers/engine-catalog";
import { PLANTED_GATE_IDS, plantedGateCatalog } from "../helpers/planted-gate-catalog";
import { consoleTextOverLimit } from "@/lib/db/statement-language-row";
import type { ClientCatalog } from "@/lib/catalog/client-catalog";
import type { StatementVerdict, TypedConfirmation } from "@/lib/editor/statement-analysis";
import {
  UNREADABLE_VERDICT_ANSWER,
  VERDICT_ELSEWHERE_SENTENCE,
  VERDICT_READER_FAILED,
} from "@/workspace/statement-verdict";
import { confirmationCatalog, DROP_CONFIRMATION } from "../helpers/planted-confirmation-readers";
import { defaultClientCatalog } from "../helpers/engine-catalog";
import { craftedCatalog, engineIn } from "../helpers/planted-editor-engine";
import { storage } from "@/lib/storage";

import {
  CONFIRMED_ELSEWHERE_SENTENCE,
  DIALOG_ELSEWHERE_SENTENCE,
  NO_CONNECTION_SENTENCE,
  useQueryAdapter,
} from "@/workspace/hooks/use-query-adapter";
import type { DatabaseConnection, QueryTab } from "@/lib/types";
import type { WorkspaceQueryResult, WorkspaceFeatures } from "@/workspace/types";
import { mockToastSuccess, mockToastError, mockToastDefault } from "../helpers/mock-sonner";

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
// useQueryAdapter Tests
// =============================================================================
describe("useQueryAdapter", () => {
  beforeEach(() => {
    mockToastSuccess.mockClear();
    mockToastError.mockClear();
  });

  // ── The two additive result channels reach the grid (#285) ────────────────
  //
  // The adapter built its tab result from an explicit five-key list, so anything
  // the host attached beyond those keys was dropped — which made the query
  // warnings and declared column types of #273 invisible in the npm-package
  // embedding while the standalone app showed them. `ResultsGridView` reads
  // `result.warnings` and `result.columnTypes`, so a passthrough is the whole fix.

  test("executeQuery carries host warnings through to the tab result", async () => {
    const params = makeHookParams({
      onQueryExecute: mock(() =>
        Promise.resolve(makeQueryResult({ warnings: [{ message: "1 document exceeded the limit", code: 3000 }] })),
      ),
    });
    const { result } = renderHook(() => useQueryAdapter(params as never));

    await act(async () => {
      await result.current.executeQuery("SELECT 1");
    });

    expect(params.tabs[0].result?.warnings).toEqual([{ message: "1 document exceeded the limit", code: 3000 }]);
  });

  test("executeQuery fills columnTypes from the contract's existing columns slot", async () => {
    // `WorkspaceQueryResult.columns[].type` was already declared and unused;
    // filling it beats inventing a second shape for the same information.
    const params = makeHookParams({
      onQueryExecute: mock(() =>
        Promise.resolve(
          makeQueryResult({
            columns: [{ name: "id", type: "BIGINT" }, { name: "name", type: "Nullable(String)" }, { name: "extra" }],
          }),
        ),
      ),
    });
    const { result } = renderHook(() => useQueryAdapter(params as never));

    await act(async () => {
      await result.current.executeQuery("SELECT 1");
    });

    // A column the host declared without a type contributes no entry, rather than
    // an undefined one the grid would have to test for.
    expect(params.tabs[0].result?.columnTypes).toEqual({ id: "BIGINT", name: "Nullable(String)" });
  });

  test("executeQuery leaves both channels absent when the host sent neither", async () => {
    const params = makeHookParams();
    const { result } = renderHook(() => useQueryAdapter(params as never));

    await act(async () => {
      await result.current.executeQuery("SELECT 1");
    });

    expect(params.tabs[0].result?.warnings).toBeUndefined();
    expect(params.tabs[0].result?.columnTypes).toBeUndefined();
  });

  test("forceExecuteQuery carries both channels too", async () => {
    // The confirm-and-run path builds its own result object, so it drops the same
    // keys unless it is fixed with the first one.
    const params = makeHookParams({
      onQueryExecute: mock(() =>
        Promise.resolve(
          makeQueryResult({
            warnings: [{ message: "truncated" }],
            columns: [{ name: "id", type: "INTEGER" }],
          }),
        ),
      ),
    });
    const { result } = renderHook(() => useQueryAdapter(params as never));

    await act(async () => {
      result.current.forceExecuteQuery("DELETE FROM users");
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(params.tabs[0].result?.warnings).toEqual([{ message: "truncated" }]);
    expect(params.tabs[0].result?.columnTypes).toEqual({ id: "INTEGER" });
  });

  // ── Vector columns reach the tab result on every path (vector-family spec 3.10) ──
  //
  // A host declares its vector columns on the result, and the grid draws a declared column's cells as vector
  // cells. The adapter builds the tab result at four sites, so the declaration has to survive each one.

  const VECTOR_COLUMNS: NonNullable<WorkspaceQueryResult["vectorColumns"]> = {
    embedding: { kind: "dense", dtype: "float32", dimension: 3 },
  };

  test("executeQuery carries the host's vector columns", async () => {
    const params = makeHookParams({
      onQueryExecute: mock(() => Promise.resolve(makeQueryResult({ vectorColumns: VECTOR_COLUMNS }))),
    });
    const { result } = renderHook(() => useQueryAdapter(params as never));

    await act(async () => {
      await result.current.executeQuery("SELECT 1");
    });

    expect(params.tabs[0].result?.vectorColumns).toEqual(VECTOR_COLUMNS);
  });

  test("forceExecuteQuery carries them too", async () => {
    const params = makeHookParams({
      onQueryExecute: mock(() => Promise.resolve(makeQueryResult({ vectorColumns: VECTOR_COLUMNS }))),
    });
    const { result } = renderHook(() => useQueryAdapter(params as never));

    await act(async () => {
      result.current.forceExecuteQuery("DELETE FROM users");
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(params.tabs[0].result?.vectorColumns).toEqual(VECTOR_COLUMNS);
  });

  test("a page that declares none keeps the rows' declaration, so Load More does not turn vectors back into JSON", async () => {
    const firstPage = makeTab({
      result: {
        rows: [{ id: 1, embedding: [0.1, 0.2, 0.3] }],
        fields: ["id", "embedding"],
        rowCount: 1,
        executionTime: 1,
        pagination: { limit: 1, offset: 0, hasMore: true, totalReturned: 1, wasLimited: true },
        vectorColumns: VECTOR_COLUMNS,
      },
    });
    const { tabs, setTabs } = createMutableTabs([firstPage]);
    const nextPage = makeQueryResult({
      rows: [{ id: 2, embedding: [0.4, 0.5, 0.6] }],
      fields: ["id", "embedding"],
      pagination: { limit: 1, offset: 1, hasMore: false, totalReturned: 2, wasLimited: false },
    });
    const params = makeHookParams({
      onQueryExecute: mock(() => Promise.resolve(nextPage)),
      tabs,
      setTabs,
      currentTab: firstPage,
    });
    const { result } = renderHook(() => useQueryAdapter(params));

    await act(async () => {
      result.current.handleLoadMore();
      await new Promise((r) => setTimeout(r, 10));
    });

    expect(tabs[0].result?.rows).toHaveLength(2);
    expect(tabs[0].result?.vectorColumns).toEqual(VECTOR_COLUMNS);
  });

  test("a page that names other columns adds them, and the rows' own columns keep their declarations", async () => {
    const firstPage = makeTab({
      result: {
        rows: [{ id: 1, email: "a@example.com" }],
        fields: ["id", "email"],
        rowCount: 1,
        executionTime: 1,
        pagination: { limit: 1, offset: 0, hasMore: true, totalReturned: 1, wasLimited: true },
        columnTypes: { id: "BIGINT", email: "String" },
      },
    });
    const { tabs, setTabs } = createMutableTabs([firstPage]);
    const nextPage = makeQueryResult({
      rows: [{ id: 2, total: 5 }],
      fields: ["id", "total"],
      columns: [
        { name: "id", type: "BIGINT" },
        { name: "total", type: "INTEGER" },
      ],
      pagination: { limit: 1, offset: 1, hasMore: false, totalReturned: 2, wasLimited: false },
    });
    const params = makeHookParams({
      onQueryExecute: mock(() => Promise.resolve(nextPage)),
      tabs,
      setTabs,
      currentTab: firstPage,
    });
    const { result } = renderHook(() => useQueryAdapter(params));

    await act(async () => {
      result.current.handleLoadMore();
      await new Promise((r) => setTimeout(r, 10));
    });

    expect(tabs[0].result?.fields).toEqual(["id", "email", "total"]);
    expect(tabs[0].result?.columnTypes).toEqual({ id: "BIGINT", email: "String", total: "INTEGER" });
  });

  test("a page that declares its own is believed", async () => {
    const pageColumns: NonNullable<WorkspaceQueryResult["vectorColumns"]> = {
      embedding: { kind: "dense", dtype: "float16", dimension: 3 },
    };
    const firstPage = makeTab({
      result: {
        rows: [{ id: 1 }],
        fields: ["id", "embedding"],
        rowCount: 1,
        executionTime: 1,
        pagination: { limit: 1, offset: 0, hasMore: true, totalReturned: 1, wasLimited: true },
        vectorColumns: VECTOR_COLUMNS,
      },
    });
    const { tabs, setTabs } = createMutableTabs([firstPage]);
    const nextPage = makeQueryResult({
      rows: [{ id: 2 }],
      fields: ["id", "embedding"],
      pagination: { limit: 1, offset: 1, hasMore: false, totalReturned: 2, wasLimited: false },
      vectorColumns: pageColumns,
    });
    const params = makeHookParams({
      onQueryExecute: mock(() => Promise.resolve(nextPage)),
      tabs,
      setTabs,
      currentTab: firstPage,
    });
    const { result } = renderHook(() => useQueryAdapter(params));

    await act(async () => {
      result.current.handleLoadMore();
      await new Promise((r) => setTimeout(r, 10));
    });

    expect(tabs[0].result?.vectorColumns).toEqual(pageColumns);
  });

  test("a result that declares no vector column leaves the field absent, never an empty object", async () => {
    const params = makeHookParams();
    const { result } = renderHook(() => useQueryAdapter(params as never));

    await act(async () => {
      await result.current.executeQuery("SELECT 1");
    });

    expect(params.tabs[0].result).not.toBeNull();
    expect(Object.hasOwn(params.tabs[0].result as object, "vectorColumns")).toBe(false);
  });

  // ── executeQuery calls onQueryExecute with correct connectionId and sql ────

  test("executeQuery calls onQueryExecute with correct connectionId and sql", async () => {
    const params = makeHookParams();

    const { result } = renderHook(() => useQueryAdapter(params));

    await act(async () => {
      await result.current.executeQuery("SELECT 1");
    });

    expect(params.onQueryExecute).toHaveBeenCalledTimes(1);
    expect(params.onQueryExecute).toHaveBeenCalledWith("conn-1", "SELECT 1");
  });

  // ── executeQuery uses tab query when no override provided ──────────────────

  test("executeQuery uses tab query when no override provided", async () => {
    const params = makeHookParams();

    const { result } = renderHook(() => useQueryAdapter(params));

    await act(async () => {
      await result.current.executeQuery();
    });

    expect(params.onQueryExecute).toHaveBeenCalledTimes(1);
    expect(params.onQueryExecute).toHaveBeenCalledWith("conn-1", "SELECT * FROM users");
  });

  // ── Returns error state when onQueryExecute throws ─────────────────────────

  test("returns error state when onQueryExecute throws (tab not stuck in executing)", async () => {
    const defaultTab = makeTab();
    const { tabs, setTabs } = createMutableTabs([defaultTab]);
    const onQueryExecute = mock(() => Promise.reject(new Error("Connection refused")));

    const params = makeHookParams({
      onQueryExecute,
      tabs,
      setTabs,
      currentTab: defaultTab,
    });

    const { result } = renderHook(() => useQueryAdapter(params));

    await act(async () => {
      await result.current.executeQuery("SELECT 1");
    });

    // Tab should NOT be stuck in isExecuting
    expect(tabs[0].isExecuting).toBe(false);

    // Error toast should have been called
    expect(mockToastError).toHaveBeenCalled();
  });

  // ── cancelQuery sets executing to false ────────────────────────────────────

  test("cancelQuery sets executing to false", () => {
    const defaultTab = makeTab({ isExecuting: true });
    const { tabs, setTabs } = createMutableTabs([defaultTab]);

    const params = makeHookParams({
      tabs,
      setTabs,
      currentTab: defaultTab,
    });

    const { result } = renderHook(() => useQueryAdapter(params));

    act(() => {
      result.current.cancelQuery();
    });

    expect(tabs[0].isExecuting).toBe(false);

    // Should show cancellation toast
    expect(mockToastSuccess).toHaveBeenCalled();
  });

  // ── bottomPanelMode defaults to 'results' ──────────────────────────────────

  test("bottomPanelMode defaults to results", () => {
    const params = makeHookParams();

    const { result } = renderHook(() => useQueryAdapter(params));

    expect(result.current.bottomPanelMode).toBe("results");
  });

  // ── historyKey increments after successful query ───────────────────────────

  test("historyKey increments after successful query", async () => {
    const params = makeHookParams();

    const { result } = renderHook(() => useQueryAdapter(params));

    expect(result.current.historyKey).toBe(0);

    await act(async () => {
      await result.current.executeQuery("SELECT 1");
    });

    expect(result.current.historyKey).toBe(1);

    await act(async () => {
      await result.current.executeQuery("SELECT 2");
    });

    expect(result.current.historyKey).toBe(2);
  });

  // ── executeQuery toasts error when no connection ───────────────────────────

  test("executeQuery toasts error when no connection", async () => {
    const params = makeHookParams({
      activeConnection: null,
    });

    const { result } = renderHook(() => useQueryAdapter(params));

    await act(async () => {
      await result.current.executeQuery("SELECT 1");
    });

    // onQueryExecute should NOT be called
    expect(params.onQueryExecute).not.toHaveBeenCalled();

    // Should toast error
    expect(mockToastError).toHaveBeenCalled();
    // And say so on the tab, since the embedded shell mounts no toaster: a modal's statement (Test Data) lands here.
    expect(params.tabs[0].runError).toBe(NO_CONNECTION_SENTENCE);
  });

  // ── executeQuery toasts error when query is empty ──────────────────────────

  test("executeQuery toasts error when query is empty", async () => {
    const defaultTab = makeTab({ query: "" });
    const params = makeHookParams({
      currentTab: defaultTab,
      tabs: [defaultTab],
    });

    const { result } = renderHook(() => useQueryAdapter(params));

    await act(async () => {
      await result.current.executeQuery();
    });

    expect(params.onQueryExecute).not.toHaveBeenCalled();
    expect(mockToastError).toHaveBeenCalled();
  });

  // ── executeQuery updates tab with result data ──────────────────────────────

  test("executeQuery updates tab with result data", async () => {
    const defaultTab = makeTab();
    const { tabs, setTabs } = createMutableTabs([defaultTab]);
    const queryResult = makeQueryResult();
    const onQueryExecute = mock(() => Promise.resolve(queryResult));

    const params = makeHookParams({
      onQueryExecute,
      tabs,
      setTabs,
      currentTab: defaultTab,
    });

    const { result } = renderHook(() => useQueryAdapter(params));

    await act(async () => {
      await result.current.executeQuery("SELECT * FROM users");
    });

    expect(tabs[0].result).not.toBeNull();
    expect(tabs[0].result!.rows).toEqual(queryResult.rows);
    expect(tabs[0].result!.fields).toEqual(queryResult.fields);
    expect(tabs[0].result!.rowCount).toBe(queryResult.rowCount);
    expect(tabs[0].isExecuting).toBe(false);
  });

  // ── setBottomPanelMode updates correctly ───────────────────────────────────

  test("setBottomPanelMode updates correctly", () => {
    const params = makeHookParams();

    const { result } = renderHook(() => useQueryAdapter(params));

    act(() => {
      result.current.setBottomPanelMode("history");
    });

    expect(result.current.bottomPanelMode).toBe("history");
  });

  // ── safetyCheckQuery and setter work ───────────────────────────────────────

  test("safetyCheckQuery defaults to null and can be set", () => {
    const params = makeHookParams();

    const { result } = renderHook(() => useQueryAdapter(params));

    expect(result.current.safetyCheckQuery).toBeNull();

    act(() => {
      result.current.setSafetyCheckQuery("DROP TABLE users");
    });

    expect(result.current.safetyCheckQuery).toBe("DROP TABLE users");
  });

  // ── forceExecuteQuery calls onQueryExecute bypassing safety ────────────────

  test("forceExecuteQuery calls onQueryExecute for dangerous queries", async () => {
    const params = makeHookParams();

    const { result } = renderHook(() => useQueryAdapter(params));

    // forceExecuteQuery should bypass safety check
    await act(async () => {
      result.current.forceExecuteQuery("DROP TABLE users");
      // Allow promise chain to resolve
      await new Promise((r) => setTimeout(r, 10));
    });

    expect(params.onQueryExecute).toHaveBeenCalledWith("conn-1", "DROP TABLE users");
  });

  // ── executeQuery triggers safety check for dangerous queries ───────────────

  test("executeQuery sets safetyCheckQuery for dangerous queries instead of executing", async () => {
    const params = makeHookParams();

    const { result } = renderHook(() => useQueryAdapter(params));

    await act(async () => {
      await result.current.executeQuery("DROP TABLE users");
    });

    expect(result.current.safetyCheckQuery).toBe("DROP TABLE users");
    expect(params.onQueryExecute).not.toHaveBeenCalled();
  });

  // A row's loosening claim counts only where the engine's register row grants it: the stand-in's part decides alone
  // and the stand-in's grants do not grant that claim, so its text is still read as SQL under the stand-in's grammar.
  test("asks about a statement a row's unlisted claim would spare", async () => {
    const params = makeHookParams({ activeConnection: makeConnection({ type: STAND_IN_TYPE }) });
    const { result } = renderHook(() => useQueryAdapter(params as never), { catalog: standInClientCatalog() });

    await act(async () => {
      await result.current.executeQuery("DROP TABLE t");
    });

    expect(result.current.safetyCheckQuery).toBe("DROP TABLE t");
    expect(params.onQueryExecute).not.toHaveBeenCalled();
  });

  // The confirmation is bound to the connection it was raised on (FND-1 slice 4 review). A host re-render can close or
  // replace the open connection while the dialog is open, and its Proceed used to run the statement on whatever was
  // open when it was pressed.
  describe("the safety confirmation and the connection it was raised on", () => {
    function confirmedOn(initial: DatabaseConnection | null) {
      const params = makeHookParams({ activeConnection: initial });
      const hook = renderHook(({ activeConnection }) => useQueryAdapter({ ...params, activeConnection } as never), {
        initialProps: { activeConnection: initial },
      });
      return { ...hook, params };
    }

    test("Proceed runs the statement on the connection it was confirmed for", async () => {
      const { result, params } = confirmedOn(makeConnection({ id: "p1" }));
      await act(async () => {
        await result.current.executeQuery("DROP TABLE users");
      });

      await act(async () => {
        result.current.proceedSafetyCheck();
      });

      expect(params.onQueryExecute).toHaveBeenCalledWith("p1", "DROP TABLE users");
      expect(result.current.safetyCheckQuery).toBeNull();
    });

    test("Proceed refuses, in a sentence on the tab, once another connection is open", async () => {
      const { result, params, rerender } = confirmedOn(makeConnection({ id: "p1" }));
      await act(async () => {
        await result.current.executeQuery("DROP TABLE users");
      });
      rerender({ activeConnection: makeConnection({ id: "p2", name: "DB Two" }) });

      await act(async () => {
        result.current.proceedSafetyCheck();
      });

      expect(params.onQueryExecute).not.toHaveBeenCalled();
      expect(result.current.safetyCheckQuery).toBeNull();
      expect(params.tabs[0].runError).toBe(CONFIRMED_ELSEWHERE_SENTENCE);
    });

    test("and once no connection is open", async () => {
      const { result, params, rerender } = confirmedOn(makeConnection({ id: "p1" }));
      await act(async () => {
        await result.current.executeQuery("DROP TABLE users");
      });
      rerender({ activeConnection: null });

      await act(async () => {
        result.current.proceedSafetyCheck();
      });

      expect(params.onQueryExecute).not.toHaveBeenCalled();
      expect(params.tabs[0].runError).toBe(CONFIRMED_ELSEWHERE_SENTENCE);
      // Worded for this case too: it asks for no run on the connection open now, since none is.
      expect(CONFIRMED_ELSEWHERE_SENTENCE).not.toContain("open now");
      expect(CONFIRMED_ELSEWHERE_SENTENCE).toContain("Open the connection it is meant for");
    });

    test("a confirmation the setter raises is bound to the connection open at that moment", async () => {
      const { result, params } = confirmedOn(makeConnection({ id: "p1" }));
      act(() => {
        result.current.setSafetyCheckQuery("DROP TABLE users");
      });

      await act(async () => {
        result.current.proceedSafetyCheck();
      });

      expect(params.onQueryExecute).toHaveBeenCalledWith("p1", "DROP TABLE users");
    });

    test("Proceed with no confirmation pending runs nothing", async () => {
      const { result, params } = confirmedOn(makeConnection({ id: "p1" }));

      await act(async () => {
        result.current.proceedSafetyCheck();
      });

      expect(params.onQueryExecute).not.toHaveBeenCalled();
      expect(params.tabs[0].runError).toBeUndefined();
    });
  });

  /**
   * The same gate with a note above the statement (#294).
   *
   * This file uses the REAL `isDangerousQuery`, and this is the packaged product's
   * execution path - a host application embedding studio runs every query through
   * this adapter - so the annotated statement has to reach the dialog here, not
   * only in the predicate's own unit tests.
   */
  test("executeQuery sets safetyCheckQuery for a destructive statement behind a comment", async () => {
    const params = makeHookParams();

    const { result } = renderHook(() => useQueryAdapter(params));

    const annotated = "-- cleanup\nDROP TABLE users";
    await act(async () => {
      await result.current.executeQuery(annotated);
    });

    expect(result.current.safetyCheckQuery).toBe(annotated);
    expect(params.onQueryExecute).not.toHaveBeenCalled();
  });

  /**
   * The gate reads the statement under the ACTIVE CONNECTION's dialect (#292).
   *
   * This file uses the real predicate, so it is where the embedded path's dialect
   * channel is provable end to end: the same text is a commented-out note under
   * one connection's grammar and a `DELETE` the statement operates under
   * another's, and only the connection says which.
   */
  test("executeQuery reads the statement under the active connection's dialect", async () => {
    // PostgreSQL nests block comments, so the `)` inside this one is comment text and the DELETE is the statement's.
    const hidden = "WITH t AS (\n  /* a /* b */ ) SELECT here */\n  SELECT id FROM logs\n) DELETE FROM users";

    const onPostgres = makeHookParams({ activeConnection: makeConnection({ type: "postgres" }) });
    const { result: postgres } = renderHook(() => useQueryAdapter(onPostgres));
    await act(async () => {
      await postgres.current.executeQuery(hidden);
    });

    expect(postgres.current.safetyCheckQuery).toBe(hidden);
    expect(onPostgres.onQueryExecute).not.toHaveBeenCalled();
  });

  /**
   * The embedded path's half of #300: the default connection here is PostgreSQL,
   * where block comments NEST, so a comment carrying a second opener runs past the
   * `*\/` a flat reading stops at. Read flat, the word after that marker answered
   * for the statement - one the operator commented out, never in the dangerous set -
   * so the `DROP` reached the host application's executor with no confirmation. The
   * two shapes ask for different reasons: the balanced one because the `DROP` is now
   * read, the unbalanced one because the text cannot be resolved at all.
   */
  test.each<[string, string]>([
    ["a balanced nested comment", "/* outer /* inner */ still a note */ DROP TABLE users"],
    ["a nested comment that never closes", "/* outer /* inner */ DROP TABLE users"],
  ])("executeQuery sets safetyCheckQuery for a destructive statement behind %s", async (_label, hidden) => {
    const params = makeHookParams();

    const { result } = renderHook(() => useQueryAdapter(params));

    await act(async () => {
      await result.current.executeQuery(hidden);
    });

    expect(result.current.safetyCheckQuery).toBe(hidden);
    expect(params.onQueryExecute).not.toHaveBeenCalled();
  });

  /**
   * The embedded path's half of #297: a write hidden behind a run the reader cannot
   * resolve reaches the dialog instead of the server.
   *
   * This file uses the REAL predicate, so this is where the new rule is provable on
   * the packaged execution path rather than only in the predicate's unit tests. The
   * script is two statements under PostgreSQL's reading of `'\'` and one under
   * MySQL's; the gate cannot tell which, and it is the second statement that writes.
   */
  test("executeQuery sets safetyCheckQuery for a write hidden behind an unresolvable literal", async () => {
    const params = makeHookParams();

    const { result } = renderHook(() => useQueryAdapter(params));

    const hidden = "SELECT '\\';\nUPDATE t SET x = 1";
    await act(async () => {
      await result.current.executeQuery(hidden);
    });

    expect(result.current.safetyCheckQuery).toBe(hidden);
    expect(params.onQueryExecute).not.toHaveBeenCalled();
  });

  /**
   * The other side of the same rule, on the same path: a statement whose runs all
   * resolve executes without a prompt even though it carries a backslash. The cost
   * of the rule above is a prompt for text that cannot be read, not for text that
   * contains an escape.
   */
  test("executeQuery runs a read whose literal resolves, backslash and all", async () => {
    const params = makeHookParams();

    const { result } = renderHook(() => useQueryAdapter(params));

    const escaped = "SELECT 'a\\nb' FROM t";
    await act(async () => {
      await result.current.executeQuery(escaped);
    });

    expect(result.current.safetyCheckQuery).toBeNull();
    expect(params.onQueryExecute).toHaveBeenCalledWith("conn-1", escaped);
  });

  // ── executeQuery leaves other tabs untouched ────────────────────────────────

  test("executeQuery updates only the target tab when multiple tabs exist", async () => {
    const targetTab = makeTab();
    const otherTab = makeTab({ id: "tab-2", name: "Query 2", query: "SELECT 2" });
    const { tabs, setTabs } = createMutableTabs([targetTab, otherTab]);

    const params = makeHookParams({
      tabs,
      setTabs,
      currentTab: targetTab,
    });

    const { result } = renderHook(() => useQueryAdapter(params));

    await act(async () => {
      await result.current.executeQuery("SELECT 1");
    });

    expect(tabs[0].result).not.toBeNull();
    expect(tabs[1].result).toBeNull();
    expect(tabs[1].isExecuting).toBe(false);
  });

  // ── executeQuery error leaves other tabs untouched ──────────────────────────

  test("executeQuery error resets only the target tab when multiple tabs exist", async () => {
    const targetTab = makeTab();
    const otherTab = makeTab({ id: "tab-2", name: "Query 2", query: "SELECT 2" });
    const { tabs, setTabs } = createMutableTabs([targetTab, otherTab]);
    const onQueryExecute = mock(() => Promise.reject(new Error("boom")));

    const params = makeHookParams({
      onQueryExecute,
      tabs,
      setTabs,
      currentTab: targetTab,
    });

    const { result } = renderHook(() => useQueryAdapter(params));

    await act(async () => {
      await result.current.executeQuery("SELECT 1");
    });

    expect(tabs[0].isExecuting).toBe(false);
    expect(tabs[1].result).toBeNull();
    expect(mockToastError).toHaveBeenCalled();
  });

  // ── forceExecuteQuery guards ────────────────────────────────────────────────

  test("forceExecuteQuery toasts error when no connection", () => {
    const params = makeHookParams({ activeConnection: null });

    const { result } = renderHook(() => useQueryAdapter(params));

    act(() => {
      result.current.forceExecuteQuery("DROP TABLE users");
    });

    expect(params.onQueryExecute).not.toHaveBeenCalled();
    expect(mockToastError).toHaveBeenCalled();
  });

  test("forceExecuteQuery toasts error when query is empty", () => {
    const params = makeHookParams();

    const { result } = renderHook(() => useQueryAdapter(params));

    act(() => {
      result.current.forceExecuteQuery("   ");
    });

    expect(params.onQueryExecute).not.toHaveBeenCalled();
    expect(mockToastError).toHaveBeenCalled();
  });

  // ── forceExecuteQuery updates only the active tab ───────────────────────────

  test("forceExecuteQuery updates only the active tab and increments historyKey", async () => {
    const activeTab = makeTab();
    const otherTab = makeTab({ id: "tab-2", name: "Query 2", query: "SELECT 2" });
    const { tabs, setTabs } = createMutableTabs([activeTab, otherTab]);
    const queryResult = makeQueryResult();
    const onQueryExecute = mock(() => Promise.resolve(queryResult));

    const params = makeHookParams({
      onQueryExecute,
      tabs,
      setTabs,
      currentTab: activeTab,
    });

    const { result } = renderHook(() => useQueryAdapter(params));

    await act(async () => {
      result.current.forceExecuteQuery("DROP TABLE users");
      await new Promise((r) => setTimeout(r, 10));
    });

    expect(tabs[0].result).not.toBeNull();
    expect(tabs[0].result!.rows).toEqual(queryResult.rows);
    expect(tabs[0].isExecuting).toBe(false);
    expect(tabs[1].result).toBeNull();
    expect(result.current.historyKey).toBe(1);
  });

  // ── forceExecuteQuery error handling ────────────────────────────────────────

  test("forceExecuteQuery error resets executing state and toasts", async () => {
    const activeTab = makeTab();
    const otherTab = makeTab({ id: "tab-2", name: "Query 2", query: "SELECT 2" });
    const { tabs, setTabs } = createMutableTabs([activeTab, otherTab]);
    const onQueryExecute = mock(() => Promise.reject(new Error("Connection refused")));

    const params = makeHookParams({
      onQueryExecute,
      tabs,
      setTabs,
      currentTab: activeTab,
    });

    const { result } = renderHook(() => useQueryAdapter(params));

    await act(async () => {
      result.current.forceExecuteQuery("DROP TABLE users");
      await new Promise((r) => setTimeout(r, 10));
    });

    expect(tabs[0].isExecuting).toBe(false);
    expect(tabs[1].result).toBeNull();
    expect(mockToastError).toHaveBeenCalled();
  });

  // ── cancelQuery leaves non-executing tabs untouched ─────────────────────────

  test("cancelQuery leaves non-executing tabs untouched", () => {
    const executingTab = makeTab({ isExecuting: true });
    const idleTab = makeTab({ id: "tab-2", name: "Query 2", isExecuting: false });
    const { tabs, setTabs } = createMutableTabs([executingTab, idleTab]);

    const params = makeHookParams({
      tabs,
      setTabs,
      currentTab: executingTab,
    });

    const { result } = renderHook(() => useQueryAdapter(params));

    act(() => {
      result.current.cancelQuery();
    });

    expect(tabs[0].isExecuting).toBe(false);
    expect(tabs[1].isExecuting).toBe(false);
    expect(mockToastSuccess).toHaveBeenCalled();
  });

  // ── handleLoadMore guards ───────────────────────────────────────────────────

  test("handleLoadMore returns early when there are no more pages", () => {
    const params = makeHookParams();

    const { result } = renderHook(() => useQueryAdapter(params));

    act(() => {
      result.current.handleLoadMore();
    });

    expect(params.onQueryExecute).not.toHaveBeenCalled();
  });

  test("handleLoadMore returns early when no connection", () => {
    const tabWithMore = makeTab({
      result: {
        rows: [{ id: 1 }],
        fields: ["id"],
        rowCount: 1,
        executionTime: 10,
        pagination: { limit: 500, offset: 0, hasMore: true, totalReturned: 1, wasLimited: true },
      },
    });
    const { tabs, setTabs } = createMutableTabs([tabWithMore]);

    const params = makeHookParams({
      activeConnection: null,
      tabs,
      setTabs,
      currentTab: tabWithMore,
    });

    const { result } = renderHook(() => useQueryAdapter(params));

    act(() => {
      result.current.handleLoadMore();
    });

    expect(params.onQueryExecute).not.toHaveBeenCalled();
  });

  /**
   * The guard restates the condition the rendered control already enforces: the button is
   * `disabled={isLoadingMore}` in `StatsBar` and the flag is wired end to end. It reads
   * render state, not a ref, so it is a second line behind that control rather than a
   * replacement for it - which is what this asserts, and all it asserts.
   */
  test("handleLoadMore returns early while a page is already in flight", () => {
    const tabLoading = makeTab({
      result: {
        rows: [{ id: 1 }],
        fields: ["id"],
        rowCount: 1,
        executionTime: 10,
        pagination: { limit: 50, offset: 0, hasMore: true, totalReturned: 1, wasLimited: true },
      },
      currentOffset: 50,
      isLoadingMore: true,
    });
    const { tabs, setTabs } = createMutableTabs([tabLoading]);
    const params = makeHookParams({ tabs, setTabs, currentTab: tabLoading });

    const { result } = renderHook(() => useQueryAdapter(params));

    act(() => {
      result.current.handleLoadMore();
    });

    expect(params.onQueryExecute).not.toHaveBeenCalled();
  });

  // ── handleLoadMore appends rows on success ──────────────────────────────────

  test("handleLoadMore appends rows to the current tab and preserves other tabs", async () => {
    const existingRows = [
      { id: 1, name: "Alice" },
      { id: 2, name: "Bob" },
    ];
    const tabWithMore = makeTab({
      result: {
        rows: existingRows,
        fields: ["id", "name"],
        rowCount: 2,
        executionTime: 42,
        pagination: { limit: 500, offset: 0, hasMore: true, totalReturned: 2, wasLimited: true },
      },
    });
    const otherTab = makeTab({ id: "tab-2", name: "Query 2" });
    const { tabs, setTabs } = createMutableTabs([tabWithMore, otherTab]);
    const nextPage = makeQueryResult({
      rows: [
        { id: 3, name: "Carol" },
        { id: 4, name: "Dave" },
      ],
      pagination: { limit: 500, offset: 2, hasMore: false, totalReturned: 4, wasLimited: false },
    });
    const onQueryExecute = mock(() => Promise.resolve(nextPage));

    const params = makeHookParams({
      onQueryExecute,
      tabs,
      setTabs,
      currentTab: tabWithMore,
    });

    const { result } = renderHook(() => useQueryAdapter(params));

    await act(async () => {
      result.current.handleLoadMore();
      await new Promise((r) => setTimeout(r, 10));
    });

    expect(onQueryExecute).toHaveBeenCalledWith("conn-1", "SELECT * FROM users", { limit: 500, offset: 2 });
    expect(tabs[0].result!.rows).toHaveLength(4);
    expect(tabs[0].result!.rowCount).toBe(4);
    expect(tabs[0].allRows).toHaveLength(4);
    expect(tabs[0].currentOffset).toBe(4);
    expect(tabs[0].isLoadingMore).toBe(false);
    expect(tabs[1].result).toBeNull();
  });

  // ── handleLoadMore error handling ───────────────────────────────────────────

  test("handleLoadMore error resets loading state and toasts", async () => {
    const tabWithMore = makeTab({
      result: {
        rows: [{ id: 1 }],
        fields: ["id"],
        rowCount: 1,
        executionTime: 10,
        pagination: { limit: 500, offset: 0, hasMore: true, totalReturned: 1, wasLimited: true },
      },
    });
    const otherTab = makeTab({ id: "tab-2", name: "Query 2" });
    const { tabs, setTabs } = createMutableTabs([tabWithMore, otherTab]);
    const onQueryExecute = mock(() => Promise.reject(new Error("timeout")));

    const params = makeHookParams({
      onQueryExecute,
      tabs,
      setTabs,
      currentTab: tabWithMore,
    });

    const { result } = renderHook(() => useQueryAdapter(params));

    await act(async () => {
      result.current.handleLoadMore();
      await new Promise((r) => setTimeout(r, 10));
    });

    expect(tabs[0].isLoadingMore).toBe(false);
    expect(tabs[1].result).toBeNull();
    expect(mockToastError).toHaveBeenCalled();
  });

  // ── result pagination (#816) ────────────────────────────────────────────────

  /**
   * Page two is the size of page one, in BOTH shells.
   *
   * `limit: 500` was hardcoded at this call site. A table preview now asks for 50, so a
   * hardcoded 500 made the second page ten times the first, and the footer's own label
   * said "500 rows" while claiming to continue a 50-row page. The size to reuse is the
   * one the result reports, which is the one the route applied.
   */
  test("handleLoadMore asks for the page size the first page came back with", async () => {
    const tabWithMore = makeTab({
      result: {
        rows: [{ id: 1 }],
        fields: ["id"],
        rowCount: 1,
        executionTime: 10,
        pagination: { limit: 50, offset: 0, hasMore: true, totalReturned: 50, wasLimited: true },
      },
      currentOffset: 50,
    });
    const { tabs, setTabs } = createMutableTabs([tabWithMore]);
    const onQueryExecute = mock(() => Promise.resolve(makeQueryResult()));

    const { result } = renderHook(() =>
      useQueryAdapter(makeHookParams({ onQueryExecute, tabs, setTabs, currentTab: tabWithMore })),
    );

    await act(async () => {
      result.current.handleLoadMore();
      await new Promise((r) => setTimeout(r, 10));
    });

    expect(onQueryExecute).toHaveBeenCalledWith("conn-1", "SELECT * FROM users", { limit: 50, offset: 50 });
  });

  /**
   * Criterion 8, the half a toast does not cover: a failed page must leave the rows and
   * the offset exactly as they were, so a retry asks for the same page rather than
   * skipping one. The standalone hook has the mirror of this test.
   */
  test("a failed page keeps the loaded rows and does not advance currentOffset", async () => {
    const tabWithMore = makeTab({
      result: {
        rows: [{ id: 1 }, { id: 2 }],
        fields: ["id"],
        rowCount: 2,
        executionTime: 10,
        pagination: { limit: 50, offset: 0, hasMore: true, totalReturned: 2, wasLimited: true },
      },
      allRows: [{ id: 1 }, { id: 2 }],
      currentOffset: 50,
    });
    const { tabs, setTabs } = createMutableTabs([tabWithMore]);
    const onQueryExecute = mock(() => Promise.reject(new Error("connection reset")));

    const { result } = renderHook(() =>
      useQueryAdapter(makeHookParams({ onQueryExecute, tabs, setTabs, currentTab: tabWithMore })),
    );

    await act(async () => {
      result.current.handleLoadMore();
      await new Promise((r) => setTimeout(r, 10));
    });

    expect(mockToastError).toHaveBeenCalled();
    expect(tabs[0].result!.rows).toHaveLength(2);
    expect(tabs[0].allRows).toHaveLength(2);
    expect(tabs[0].currentOffset).toBe(50);
    expect(tabs[0].isLoadingMore).toBe(false);
    // The page is what failed, so nothing is said inline over rows that are intact.
    expect(tabs[0].runError).toBeUndefined();
  });

  /**
   * A failed NEW run, on each of the three entry points that replace the grid, is the
   * mirror of the standalone test of the same name in `use-query-execution.test.ts`.
   * It matters more here: the embedded shell mounts no Toaster, so before this the
   * failure left the previous rows up and said nothing at all.
   */
  describe("a failed new run replaces the previous result with its error", () => {
    const shownTab = () =>
      makeTab({
        result: {
          rows: [{ id: 1 }],
          fields: ["id"],
          rowCount: 1,
          executionTime: 1,
          pagination: { limit: 500, offset: 0, hasMore: false, totalReturned: 1, wasLimited: false },
        },
        resultQuery: "SELECT * FROM users",
        allRows: [{ id: 1 }],
        currentOffset: 1,
      });

    /** One host that refuses `SELEC` and answers everything else. */
    const hostRefusingTypos = () =>
      mock((_id: string, sql: string) =>
        sql.startsWith("SELEC ")
          ? Promise.reject(new Error('near "SELEC": syntax error'))
          : Promise.resolve(makeQueryResult()),
      );

    function expectFailureShown(tab: QueryTab) {
      expect(tab.isExecuting).toBe(false);
      expect(tab.runError).toBe('near "SELEC": syntax error');
      expect(tab.result).toBeNull();
      expect(tab.resultQuery).toBeUndefined();
      expect(tab.allRows).toBeUndefined();
      expect(tab.currentOffset).toBe(0);
    }

    test("on executeQuery, and the next success clears it", async () => {
      const tab = shownTab();
      const { tabs, setTabs } = createMutableTabs([tab]);
      const params = makeHookParams({ onQueryExecute: hostRefusingTypos(), tabs, setTabs, currentTab: tab });
      const { result } = renderHook(() => useQueryAdapter(params));

      await act(async () => {
        await result.current.executeQuery("SELEC * FROM x");
      });
      expectFailureShown(tabs[0]);

      await act(async () => {
        await result.current.executeQuery("SELECT * FROM users");
      });
      expect(tabs[0].runError).toBeUndefined();
      expect(tabs[0].result?.rows).toHaveLength(2);
    });

    test("on forceExecuteQuery, and the next success clears it", async () => {
      const tab = shownTab();
      const { tabs, setTabs } = createMutableTabs([tab]);
      const params = makeHookParams({ onQueryExecute: hostRefusingTypos(), tabs, setTabs, currentTab: tab });
      const { result } = renderHook(() => useQueryAdapter(params));

      await act(async () => {
        result.current.forceExecuteQuery("SELEC * FROM x");
        await new Promise((r) => setTimeout(r, 10));
      });
      expectFailureShown(tabs[0]);

      await act(async () => {
        result.current.forceExecuteQuery("SELECT * FROM users");
        await new Promise((r) => setTimeout(r, 10));
      });
      expect(tabs[0].runError).toBeUndefined();
      expect(tabs[0].result?.rows).toHaveLength(2);
    });
  });

  /**
   * Run A fails, run B is cancelled: the pane must not show A's error as if it were B's
   * (#1294). Each run entry point claims the tab, so each one is checked.
   */
  describe("a cancelled run leaves no earlier run's error on the tab", () => {
    /** A host that refuses `SELEC` and never answers anything else, so the run is still in flight at the cancel. */
    const hostThatHangs = () =>
      mock((_id: string, sql: string) =>
        sql.startsWith("SELEC ")
          ? Promise.reject(new Error('near "SELEC": syntax error'))
          : new Promise<WorkspaceQueryResult>(() => {}),
      );

    test("on executeQuery", async () => {
      const { tabs, setTabs } = createMutableTabs([makeTab()]);
      const params = makeHookParams({ onQueryExecute: hostThatHangs(), tabs, setTabs, currentTab: tabs[0] });
      const { result } = renderHook(() => useQueryAdapter(params));

      await act(async () => {
        await result.current.executeQuery("SELEC * FROM x");
      });
      expect(tabs[0].runError).toBe('near "SELEC": syntax error');

      act(() => {
        void result.current.executeQuery("SELECT pg_sleep(30)");
      });
      act(() => {
        result.current.cancelQuery();
      });

      expect(tabs[0].isExecuting).toBe(false);
      expect(tabs[0].runError).toBeUndefined();
    });

    test("on forceExecuteQuery", async () => {
      const { tabs, setTabs } = createMutableTabs([makeTab()]);
      const params = makeHookParams({ onQueryExecute: hostThatHangs(), tabs, setTabs, currentTab: tabs[0] });
      const { result } = renderHook(() => useQueryAdapter(params));

      await act(async () => {
        result.current.forceExecuteQuery("SELEC * FROM x");
        await new Promise((r) => setTimeout(r, 10));
      });
      expect(tabs[0].runError).toBe('near "SELEC": syntax error');

      act(() => {
        result.current.forceExecuteQuery("DELETE FROM users");
      });
      act(() => {
        result.current.cancelQuery();
      });

      expect(tabs[0].isExecuting).toBe(false);
      expect(tabs[0].runError).toBeUndefined();
    });
  });

  /**
   * The channels a paged commit used to drop.
   *
   * The first-page commit spreads `carriedChannels(result)`; this one rebuilt the result
   * from five keys and did not, so appending a page silently removed the engine warnings
   * and the declared column types the first page had shown (#285's class, on the paging
   * path). Pre-existing, in the exact commit #816 rewrites, so it is fixed here.
   */
  test("a paged commit keeps the warnings and column types the page carries", async () => {
    const tabWithMore = makeTab({
      result: {
        rows: [{ id: 1 }],
        fields: ["id"],
        rowCount: 1,
        executionTime: 10,
        pagination: { limit: 50, offset: 0, hasMore: true, totalReturned: 1, wasLimited: true },
        warnings: [{ message: "one shard was unavailable" }],
        columnTypes: { id: "int4" },
      },
      currentOffset: 50,
    });
    const { tabs, setTabs } = createMutableTabs([tabWithMore]);
    const nextPage = makeQueryResult({
      rows: [{ id: 2 }],
      pagination: { limit: 50, offset: 50, hasMore: false, totalReturned: 1, wasLimited: true },
      warnings: [{ message: "one shard was unavailable" }],
      columns: [{ name: "id", type: "int4" }],
    });
    const onQueryExecute = mock(() => Promise.resolve(nextPage));

    const { result } = renderHook(() =>
      useQueryAdapter(makeHookParams({ onQueryExecute, tabs, setTabs, currentTab: tabWithMore })),
    );

    await act(async () => {
      result.current.handleLoadMore();
      await new Promise((r) => setTimeout(r, 10));
    });

    expect(tabs[0].result!.columnTypes).toEqual({ id: "int4" });
    expect(tabs[0].result!.warnings).toHaveLength(1);
  });

  /**
   * The channel the preview cap travels down in the EMBEDDED shell.
   *
   * This `executeQuery` took no execution options at all and called `onQueryExecute` with
   * none, so moving the preview bound out of the SQL text would have been a no-op here:
   * the tree click would have asked for the route's default 500 rows. The host contract
   * (`StudioWorkspaceProps.onQueryExecute`) has always accepted them.
   */
  test("executeQuery forwards its execution options to the host", async () => {
    const onQueryExecute = mock(() => Promise.resolve(makeQueryResult()));
    const { result } = renderHook(() => useQueryAdapter(makeHookParams({ onQueryExecute })));

    await act(async () => {
      await result.current.executeQuery("SELECT * FROM users", "tab-1", false, { limit: 50 });
    });

    expect(onQueryExecute).toHaveBeenCalledWith("conn-1", "SELECT * FROM users", { limit: 50 });
  });

  // ── No star invitation in the embedded mode ───────────────────────────────
  //
  // The package depends on `sonner`, so a host that mounts a sonner Toaster from the same
  // copy shows every toast this adapter raises. An invitation to star the project inside a
  // host's product is not the workspace's to make (#3744), so neither run path counts a
  // success or invites, at any count.

  describe("star prompt", () => {
    const COUNT_KEY = "libredb_star_prompt_query_count";
    const HANDLED_KEY = "libredb_star_prompt_handled";

    beforeEach(() => {
      mockToastDefault.mockClear();
      localStorage.setItem(COUNT_KEY, "9");
      localStorage.removeItem(HANDLED_KEY);
    });

    afterEach(() => {
      localStorage.removeItem(COUNT_KEY);
    });

    test("executeQuery's tenth successful query invites nothing and counts nothing", async () => {
      const params = makeHookParams();
      const { result } = renderHook(() => useQueryAdapter(params as never));

      await act(async () => {
        await result.current.executeQuery("SELECT 1");
      });

      expect(params.onQueryExecute).toHaveBeenCalled();
      expect(mockToastDefault).not.toHaveBeenCalled();
      expect(localStorage.getItem(COUNT_KEY)).toBe("9");
    });

    test("forceExecuteQuery's confirmed query invites nothing and counts nothing", async () => {
      const params = makeHookParams();
      const { result } = renderHook(() => useQueryAdapter(params as never));

      await act(async () => {
        result.current.forceExecuteQuery("DELETE FROM users");
        await new Promise((r) => setTimeout(r, 10));
      });

      expect(params.onQueryExecute).toHaveBeenCalled();
      expect(mockToastDefault).not.toHaveBeenCalled();
      expect(localStorage.getItem(COUNT_KEY)).toBe("9");
    });
  });

  // ── The statement a tab's rows came from (#881) ───────────────────────────
  //
  // `query` is the editor buffer and is rewritten on every keystroke, so it is not a safe
  // name for the rows on screen. The standalone app pairs the two on `QueryTab`; this
  // surface writes the same tab type and has to pair them too, or a tab ends up holding
  // rows from two tables while naming one.

  test("records the statement beside the result it fetched", async () => {
    const params = makeHookParams();
    const { result } = renderHook(() => useQueryAdapter(params as never));

    await act(async () => {
      await result.current.executeQuery("SELECT * FROM users WHERE id = 1");
    });

    expect(params.tabs[0].resultQuery).toBe("SELECT * FROM users WHERE id = 1");
  });

  test("records it on the force-execute path too", async () => {
    const params = makeHookParams();
    const { result } = renderHook(() => useQueryAdapter(params as never));

    await act(async () => {
      result.current.forceExecuteQuery("DELETE FROM users WHERE id = 1");
    });

    expect(params.tabs[0].resultQuery).toBe("DELETE FROM users WHERE id = 1");
  });

  test("Load More pages that statement, not whatever has been typed since", async () => {
    const paged = makeQueryResult({
      pagination: { limit: 500, offset: 0, hasMore: true, totalReturned: 2, wasLimited: false },
    });
    const tab = makeTab({
      query: "SELECT * FROM orders",
      resultQuery: "SELECT * FROM users",
      result: paged,
    });
    const { tabs, setTabs } = createMutableTabs([tab]);
    const params = makeHookParams({ tabs, setTabs, currentTab: tab });
    const { result } = renderHook(() => useQueryAdapter(params as never));

    await act(async () => {
      result.current.handleLoadMore();
    });

    expect(params.onQueryExecute).toHaveBeenCalledWith("conn-1", "SELECT * FROM users", {
      limit: 500,
      offset: 2,
    });
    // And the appended page is still that statement's, so the tab keeps naming it.
    expect(params.tabs[0].resultQuery).toBe("SELECT * FROM users");
  });

  test("names the statement on Load More for a tab that has no name for its rows yet", async () => {
    // A tab whose result was built before this field existed has rows and no statement, and
    // the page appended to it has to give the pair a name rather than leave the rows
    // anonymous.
    const paged = makeQueryResult({
      pagination: { limit: 500, offset: 0, hasMore: true, totalReturned: 2, wasLimited: false },
    });
    const tab = makeTab({ query: "SELECT * FROM users", result: paged });
    const { tabs, setTabs } = createMutableTabs([tab]);
    const params = makeHookParams({ tabs, setTabs, currentTab: tab });
    const { result } = renderHook(() => useQueryAdapter(params as never));

    await act(async () => {
      result.current.handleLoadMore();
    });

    expect(params.tabs[0].resultQuery).toBe("SELECT * FROM users");
  });
});

// =============================================================================
// A statement the connection type's editor refuses
// =============================================================================
//
// This shell mounts no Toaster, so `runError` is the signal; the host owns the fetch behind `onQueryExecute`, which
// is never called. `handleLoadMore` calls `onQueryExecute` itself and never re-enters `executeQuery`, so it makes the
// check on its own, on the statement it pages.
describe("a statement the connection type's editor refuses", () => {
  // The stand-in's entry bounds a statement at 16 bytes, so a longer text is refused by its size.
  const BOUND = 16;
  const REFUSED = '{"FORBIDDEN": true}';
  const REFUSAL = consoleTextOverLimit(REFUSED, BOUND) as string;
  const catalog = standInClientCatalog({ maxTextBytes: BOUND });

  beforeEach(() => {
    mockToastError.mockClear();
  });

  function mount(
    tab: QueryTab = makeTab({
      query: REFUSED,
      result: { rows: [{ id: 1 }], fields: ["id"], rowCount: 1, executionTime: 1 },
    }),
    onQueryExecute = mock(() => Promise.resolve(makeQueryResult())),
  ) {
    const { tabs, setTabs } = createMutableTabs([tab]);
    const params = makeHookParams({
      activeConnection: makeConnection({ type: STAND_IN_TYPE }),
      tabs,
      currentTab: tabs[0],
      setTabs,
      onQueryExecute,
    });
    const { result } = renderHook(() => useQueryAdapter(params as never), { catalog });
    return { result, tabs, onQueryExecute };
  }

  function expectRefused(tabs: QueryTab[], onQueryExecute: ReturnType<typeof mock>, sentence = REFUSAL) {
    expect(onQueryExecute).not.toHaveBeenCalled();
    expect(tabs[0].runError).toBe(sentence);
    expect(tabs[0].result).toBeNull();
    expect(tabs[0].isExecuting).toBe(false);
    expect(tabs[0].isLoadingMore).toBe(false);
  }

  test("executeQuery hands the host nothing and writes the sentence to the tab", async () => {
    const { result, tabs, onQueryExecute } = mount();
    await act(async () => {
      await result.current.executeQuery(REFUSED);
    });
    expectRefused(tabs, onQueryExecute);
    expect(mockToastError).toHaveBeenCalledWith("Statement Refused", { description: REFUSAL });
  });

  test("forceExecuteQuery, the dialog's Proceed, hands the host nothing either", async () => {
    const { result, tabs, onQueryExecute } = mount();
    await act(async () => {
      result.current.forceExecuteQuery(REFUSED);
    });
    expectRefused(tabs, onQueryExecute);
  });

  test("enters no history entry, on executeQuery or on the dialog's Proceed", async () => {
    storage.clearHistory();
    const { result, tabs, onQueryExecute } = mount();
    await act(async () => {
      await result.current.executeQuery(REFUSED);
    });
    await act(async () => {
      result.current.forceExecuteQuery(REFUSED);
    });
    expectRefused(tabs, onQueryExecute);
    expect(storage.getHistory()).toEqual([]);
  });

  test("Load More refuses the statement it pages", async () => {
    const tab = makeTab({
      query: "SELECT 1",
      resultQuery: REFUSED,
      result: {
        rows: [{ id: 1 }],
        fields: ["id"],
        rowCount: 1,
        executionTime: 1,
        pagination: { limit: 1, offset: 0, hasMore: true, totalReturned: 1, wasLimited: true },
      },
    });
    const { result, tabs, onQueryExecute } = mount(tab);
    await act(async () => {
      result.current.handleLoadMore();
    });
    expectRefused(tabs, onQueryExecute);
  });

  test("a text over the declared byte bound is refused with its size", async () => {
    const { result, tabs, onQueryExecute } = mount();
    await act(async () => {
      await result.current.executeQuery("x".repeat(17));
    });
    expectRefused(
      tabs,
      onQueryExecute,
      "The statement is 17 bytes in UTF-8, over the 16-byte limit for this connection type. Shorten it to run it.",
    );
  });

  test("an accepted statement still reaches the host once", async () => {
    const { result, tabs, onQueryExecute } = mount(makeTab({ query: "SELECT 1" }));
    await act(async () => {
      await result.current.executeQuery("SELECT 1");
    });
    expect(onQueryExecute).toHaveBeenCalledTimes(1);
    expect(tabs[0].runError).toBeUndefined();
  });

  test("a refusal disowns a run still in flight on the tab, so its late answer does not land over the sentence", async () => {
    let answerFirst: (result: WorkspaceQueryResult) => void = () => {};
    const onQueryExecute = mock(
      () =>
        new Promise<WorkspaceQueryResult>((resolve) => {
          answerFirst = resolve;
        }),
    );
    const { result, tabs } = mount(makeTab({ query: "SELECT 1" }), onQueryExecute);
    let first: Promise<unknown> | undefined;
    act(() => {
      first = result.current.executeQuery("SELECT 1");
    });
    await act(async () => {
      await result.current.executeQuery(REFUSED);
    });
    await act(async () => {
      answerFirst(makeQueryResult());
      await first;
    });
    expect(onQueryExecute).toHaveBeenCalledTimes(1);
    expect(tabs[0].runError).toBe(REFUSAL);
    expect(tabs[0].result).toBeNull();
  });

  test("a refusal leaves every other tab as it was", async () => {
    const other = makeTab({ id: "tab-2", name: "Query 2" });
    const onQueryExecute = mock(() => Promise.resolve(makeQueryResult()));
    const { tabs, setTabs } = createMutableTabs([makeTab({ query: REFUSED }), other]);
    const params = makeHookParams({
      activeConnection: makeConnection({ type: STAND_IN_TYPE }),
      tabs,
      currentTab: tabs[0],
      setTabs,
      onQueryExecute,
    });
    const { result } = renderHook(() => useQueryAdapter(params as never), { catalog });

    await act(async () => {
      await result.current.executeQuery(REFUSED);
    });

    expectRefused(tabs, onQueryExecute);
    expect(tabs[1]).toBe(other);
  });
});

// =============================================================================
// A planted package engine's connection
// =============================================================================
//
// The adapter's gate reads the connection's engine from the page's catalog, so a package engine's connection is gated
// by its entry and reaches the host's own execute: no per-engine table of Studio's is read for it.
describe("a planted package engine's connection", () => {
  test("a planted package engine's connection runs a read its granted language decides alone, and refuses a text past its bound", async () => {
    const planted = plantedGateCatalog();
    const params = makeHookParams({
      // A package engine's id, which a host hands as the connection's type.
      activeConnection: makeConnection({
        id: "conn-planted",
        type: PLANTED_GATE_IDS.language as DatabaseConnection["type"],
      }),
    });
    const { result } = renderHook(() => useQueryAdapter(params), { catalog: planted.client });

    // A text past the row's 4,096-byte bound is refused before the host is called.
    const over = "x".repeat(4097);
    await act(async () => {
      await result.current.executeQuery(over);
    });
    expect(params.tabs[0].runError).toBe(consoleTextOverLimit(over, 4096));
    expect(params.onQueryExecute).not.toHaveBeenCalled();

    // A read: the granted language's row decides alone and names no operation, so it runs with no confirmation.
    await act(async () => {
      await result.current.executeQuery("SELECT 1");
    });
    expect(result.current.safetyCheckQuery).toBeNull();
    expect(params.onQueryExecute).toHaveBeenCalledTimes(1);
    expect(params.onQueryExecute).toHaveBeenCalledWith("conn-planted", "SELECT 1");
  });
});

// =============================================================================
// The host's verdict on a statement of an engine whose package reads its confirmation
// =============================================================================
//
// The browser holds no package code, so the row it compiles for such an engine asks about every statement. A host that
// passes `onStatementVerdict` is asked once at Run, and the adapter refuses, asks with the verdict's typed ask, or runs
// as the verdict says; a failed or unreadable verdict runs nothing. A host that passes none keeps one click on every
// statement, and an engine whose statements the browser reads never asks the host.
describe("the host's statement verdict on an engine whose package reads its confirmation", () => {
  /** The browser never calls a package's confirmation reader, so the planted one only says so. */
  const browserNeverReads = (() => {
    throw new Error("the browser never calls a package's confirmation reader");
  }) as ProviderFunction;
  /** The page's catalog serving the planted engine's entry alone, with no declared text bound and with one of 16. */
  const unbounded = confirmationCatalog("acmeworkspaceverdict", browserNeverReads).entry;
  const bounded = confirmationCatalog("acmeworkspaceverdictbounded", browserNeverReads, {
    confirmation: { ...DROP_CONFIRMATION, maxTextBytes: 16 },
  }).entry;
  const catalogOf = (entry: typeof unbounded): ClientCatalog => ({ engines: [entry], unavailable: [] });

  const REFUSAL = `Send one statement per run (${randomUUID()}).`;
  const TYPED: TypedConfirmation = { type: "text", expected: "items" };
  const REFUSED = "get a\nget b";
  const ASKED = "drop items";
  const ADMITTED = "get items";

  /** The verdict the planted reader's text answers: refuse a second line, ask a `drop`, run anything else. */
  function verdictOf(statement: string): StatementVerdict {
    if (statement.includes("\n")) return { decision: "refuse", refusal: REFUSAL };
    if (statement.startsWith("drop")) return { decision: "confirm", unreadable: false, typedConfirmation: TYPED };
    return { decision: "run" };
  }

  /** A verdict that settles when the case says, and the calls it received. */
  function deferredVerdict() {
    const settles: ((answer: unknown) => void)[] = [];
    const verdict = mock<(connectionId: string, statement: string) => Promise<StatementVerdict>>(
      () =>
        new Promise<StatementVerdict>((resolve) => {
          settles.push(resolve as (answer: unknown) => void);
        }),
    );
    return { verdict, settle: (index: number, answer: unknown) => settles[index]?.(answer) };
  }

  /**
   * The adapter on `connection` (a connection of `entry`'s engine by default), its one tab `tab`, the host's verdict
   * `verdict` (none where it is undefined), in the catalog serving `entry`; every statement the safety dialog held is
   * recorded across renders, and a rerender hands another open connection.
   */
  function mount(
    options: {
      verdict?: (connectionId: string, statement: string) => unknown;
      entry?: typeof unbounded;
      catalog?: ClientCatalog;
      connection?: DatabaseConnection;
      tab?: QueryTab;
      onQueryExecute?: ReturnType<typeof mock>;
    } = {},
  ) {
    const entry = options.entry ?? unbounded;
    const connection =
      options.connection ?? makeConnection({ id: "conn-verdict", type: entry.id as DatabaseConnection["type"] });
    const { tabs, setTabs } = createMutableTabs([options.tab ?? makeTab({ query: "" })]);
    const onQueryExecute = options.onQueryExecute ?? mock(() => Promise.resolve(makeQueryResult()));
    const params = makeHookParams({
      activeConnection: connection,
      tabs,
      currentTab: tabs[0],
      setTabs,
      onQueryExecute,
      ...(options.verdict === undefined ? {} : { onStatementVerdict: options.verdict }),
    });
    const dialogs: (string | null)[] = [];
    const hook = renderHook(
      ({ activeConnection }: { activeConnection: DatabaseConnection | null }) => {
        const adapter = useQueryAdapter({ ...params, activeConnection } as never);
        dialogs.push(adapter.safetyCheckQuery);
        return adapter;
      },
      {
        catalog: options.catalog ?? catalogOf(entry),
        initialProps: { activeConnection: connection as DatabaseConnection | null },
      },
    );
    return { ...hook, tabs, onQueryExecute, dialogs, connection };
  }

  beforeEach(() => {
    mockToastError.mockClear();
  });

  test("a verdict of refuse refuses the statement before any dialog and before the host is called, in the verdict's sentence", async () => {
    const verdict = mock((_id: string, statement: string) => Promise.resolve(verdictOf(statement)));
    const { result, tabs, onQueryExecute, dialogs, connection } = mount({ verdict });

    await act(async () => {
      await result.current.executeQuery(REFUSED);
    });

    expect(verdict.mock.calls).toEqual([[connection.id, REFUSED]]);
    expect(onQueryExecute).not.toHaveBeenCalled();
    expect(dialogs.every((dialog) => dialog === null)).toBe(true);
    expect(tabs[0].runError).toBe(REFUSAL);
    expect(tabs[0].result).toBeNull();
    expect(tabs[0].isExecuting).toBe(false);
    expect(mockToastError).toHaveBeenCalledWith("Statement Refused", { description: REFUSAL });
  });

  test("a verdict of refuse enters no history entry", async () => {
    storage.clearHistory();
    const verdict = mock((_id: string, statement: string) => Promise.resolve(verdictOf(statement)));
    const { result, tabs } = mount({ verdict });

    await act(async () => {
      await result.current.executeQuery(REFUSED);
    });

    expect(tabs[0].runError).toBe(REFUSAL);
    expect(storage.getHistory()).toEqual([]);
  });

  test("a verdict of run calls the host with no dialog", async () => {
    const verdict = mock((_id: string, statement: string) => Promise.resolve(verdictOf(statement)));
    const { result, tabs, onQueryExecute, dialogs, connection } = mount({ verdict });

    await act(async () => {
      await result.current.executeQuery(ADMITTED);
    });

    expect(verdict).toHaveBeenCalledTimes(1);
    expect(onQueryExecute.mock.calls).toEqual([[connection.id, ADMITTED]]);
    expect(dialogs.every((dialog) => dialog === null)).toBe(true);
    expect(tabs[0].result?.rows).toEqual(makeQueryResult().rows);
    expect(tabs[0].resultQuery).toBe(ADMITTED);
    expect(tabs[0].isExecuting).toBe(false);
  });

  test("a verdict of confirm opens the dialog with its typed ask, and Proceed calls the host once without asking again", async () => {
    const verdict = mock((_id: string, statement: string) => Promise.resolve(verdictOf(statement)));
    const { result, tabs, onQueryExecute, connection } = mount({ verdict });

    await act(async () => {
      await result.current.executeQuery(ASKED);
    });

    expect(result.current.safetyCheckQuery).toBe(ASKED);
    expect(result.current.safetyCheckTypedConfirmation).toEqual(TYPED);
    expect(onQueryExecute).not.toHaveBeenCalled();
    expect(tabs[0].isExecuting).toBe(false);

    await act(async () => {
      result.current.proceedSafetyCheck();
    });

    expect(onQueryExecute.mock.calls).toEqual([[connection.id, ASKED]]);
    expect(verdict).toHaveBeenCalledTimes(1);
    expect(result.current.safetyCheckQuery).toBeNull();
    expect(tabs[0].resultQuery).toBe(ASKED);
  });

  test("the verdict is asked once at Run, with the open connection's id and the statement, and never on Proceed or a later page", async () => {
    const verdict = mock((_id: string, statement: string) => Promise.resolve(verdictOf(statement)));
    const paged = makeTab({
      query: ADMITTED,
      resultQuery: ADMITTED,
      result: {
        rows: [{ id: 1 }],
        fields: ["id"],
        rowCount: 1,
        executionTime: 1,
        pagination: { limit: 1, offset: 0, hasMore: true, totalReturned: 1, wasLimited: true },
      },
    });
    const { result, onQueryExecute, connection } = mount({ verdict, tab: paged });

    await act(async () => {
      await result.current.executeQuery(ADMITTED, undefined, false, { limit: 50 });
    });
    expect(verdict.mock.calls).toEqual([[connection.id, ADMITTED]]);
    expect(onQueryExecute.mock.calls).toEqual([[connection.id, ADMITTED, { limit: 50 }]]);

    await act(async () => {
      await result.current.executeQuery(ASKED);
    });
    expect(verdict.mock.calls).toEqual([
      [connection.id, ADMITTED],
      [connection.id, ASKED],
    ]);

    await act(async () => {
      result.current.proceedSafetyCheck();
    });
    await act(async () => {
      result.current.handleLoadMore();
    });

    expect(onQueryExecute.mock.calls).toEqual([
      [connection.id, ADMITTED, { limit: 50 }],
      [connection.id, ASKED],
      [connection.id, ADMITTED, { limit: 1, offset: 1 }],
    ]);
    expect(verdict).toHaveBeenCalledTimes(2);
  });

  const failure = randomUUID();
  /** Each failing verdict: its case, the prop, and the sentence the tab says. */
  const failingVerdicts: readonly (readonly [string, () => unknown, string])[] = [
    ["rejects with an Error", () => Promise.reject(new Error(failure)), failure],
    ["rejects with no Error", () => Promise.reject(), VERDICT_READER_FAILED],
    [
      "throws before returning",
      () => {
        throw new Error(failure);
      },
      failure,
    ],
    ["answers undefined", () => Promise.resolve(undefined), UNREADABLE_VERDICT_ANSWER],
    ["answers another decision", () => Promise.resolve({ decision: "ok" }), UNREADABLE_VERDICT_ANSWER],
    ["answers no promise", () => undefined, UNREADABLE_VERDICT_ANSWER],
    ["answers a refusal with no sentence", () => Promise.resolve({ decision: "refuse" }), UNREADABLE_VERDICT_ANSWER],
    [
      "answers an empty expected value",
      () =>
        Promise.resolve({ decision: "confirm", unreadable: false, typedConfirmation: { type: "text", expected: "" } }),
      UNREADABLE_VERDICT_ANSWER,
    ],
  ];
  test.each(failingVerdicts)(
    "a verdict that rejects, throws, answers no promise or answers another form runs nothing and says why on the tab: %s",
    async (_case, answer, sentence) => {
      const verdict = mock(answer as (connectionId: string, statement: string) => unknown);
      const { result, tabs, onQueryExecute, dialogs } = mount({ verdict });

      await act(async () => {
        await result.current.executeQuery(ADMITTED);
      });

      expect(verdict).toHaveBeenCalledTimes(1);
      expect(onQueryExecute).not.toHaveBeenCalled();
      expect(dialogs.every((dialog) => dialog === null)).toBe(true);
      expect(tabs[0].runError).toBe(sentence);
      expect(tabs[0].result).toBeNull();
      expect(tabs[0].isExecuting).toBe(false);
    },
  );

  test("with no verdict every statement of such an engine asks one click and nothing typed", async () => {
    const { result, onQueryExecute } = mount();

    for (const statement of [REFUSED, ASKED, ADMITTED]) {
      // oxlint-disable-next-line no-await-in-loop -- one statement at a time, each on the dialog the one before withdrew.
      await act(async () => {
        await result.current.executeQuery(statement);
      });
      expect(result.current.safetyCheckQuery).toBe(statement);
      expect(result.current.safetyCheckTypedConfirmation).toBeUndefined();
      act(() => {
        result.current.setSafetyCheckQuery(null);
      });
    }
    expect(onQueryExecute).not.toHaveBeenCalled();
  });

  test("an engine whose statements the browser reads never calls the verdict", async () => {
    const verdict = mock((_id: string, statement: string) => Promise.resolve(verdictOf(statement)));
    const onQueryExecute = mock<(connectionId: string, sql: string) => Promise<WorkspaceQueryResult>>(() =>
      Promise.resolve(makeQueryResult()),
    );
    const params = makeHookParams({
      activeConnection: makeConnection({ id: "conn-sql" }),
      onQueryExecute,
      onStatementVerdict: verdict,
    });
    // The published catalog's SQL engine, whose row the browser reads as the server does.
    const published = renderHook(() => useQueryAdapter(params as never));

    await act(async () => {
      await published.result.current.executeQuery("SELECT 1");
    });
    expect(onQueryExecute.mock.calls).toEqual([["conn-sql", "SELECT 1"]]);

    await act(async () => {
      await published.result.current.executeQuery("DROP TABLE users");
    });
    expect(published.result.current.safetyCheckQuery).toBe("DROP TABLE users");
    expect(published.result.current.safetyCheckTypedConfirmation).toBeUndefined();
    expect(onQueryExecute).toHaveBeenCalledTimes(1);
    expect(verdict).not.toHaveBeenCalled();
  });

  test("Cancel while the verdict is awaited runs nothing, and a newer run on the tab disowns an older verdict", async () => {
    const cancelled = deferredVerdict();
    const first = mount({ verdict: cancelled.verdict });
    let pending: Promise<unknown> = Promise.resolve();
    act(() => {
      pending = first.result.current.executeQuery(ADMITTED);
    });
    act(() => {
      first.result.current.cancelQuery();
    });
    await act(async () => {
      cancelled.settle(0, { decision: "run" });
      await pending;
    });
    expect(first.onQueryExecute).not.toHaveBeenCalled();
    expect(first.tabs[0].isExecuting).toBe(false);
    expect(first.tabs[0].runError).toBeUndefined();

    const overtaken = deferredVerdict();
    const second = mount({ verdict: overtaken.verdict });
    let older: Promise<unknown> = Promise.resolve();
    act(() => {
      older = second.result.current.executeQuery(ASKED);
    });
    let newer: Promise<unknown> = Promise.resolve();
    act(() => {
      newer = second.result.current.executeQuery(ADMITTED);
    });
    await act(async () => {
      overtaken.settle(1, { decision: "run" });
      await newer;
    });
    await act(async () => {
      overtaken.settle(0, { decision: "confirm", unreadable: false, typedConfirmation: TYPED });
      await older;
    });
    expect(second.onQueryExecute.mock.calls).toEqual([[second.connection.id, ADMITTED]]);
    expect(second.dialogs.every((dialog) => dialog === null)).toBe(true);
    expect(second.tabs[0].resultQuery).toBe(ADMITTED);
  });

  test("a text over the declared byte bound is refused in the browser and the verdict is not asked", async () => {
    const verdict = mock((_id: string, statement: string) => Promise.resolve(verdictOf(statement)));
    const { result, tabs, onQueryExecute } = mount({ verdict, entry: bounded });
    const over = "x".repeat(17);

    await act(async () => {
      await result.current.executeQuery(over);
    });

    expect(verdict).not.toHaveBeenCalled();
    expect(onQueryExecute).not.toHaveBeenCalled();
    expect(tabs[0].runError).toBe(consoleTextOverLimit(over, 16) as string);
  });

  test("the tab is shown executing while the verdict is awaited", async () => {
    const { verdict, settle } = deferredVerdict();
    const { result, tabs, onQueryExecute } = mount({
      verdict,
      tab: makeTab({ query: "", runError: "an earlier failure" }),
    });
    let pending: Promise<unknown> = Promise.resolve();
    act(() => {
      pending = result.current.executeQuery(ADMITTED);
    });

    expect(verdict).toHaveBeenCalledTimes(1);
    expect(tabs[0].isExecuting).toBe(true);
    expect(tabs[0].runError).toBeUndefined();
    expect(onQueryExecute).not.toHaveBeenCalled();

    await act(async () => {
      settle(0, { decision: "run" });
      await pending;
    });
    expect(onQueryExecute).toHaveBeenCalledTimes(1);
    expect(tabs[0].isExecuting).toBe(false);
  });

  /** The connection the host's list leaves open while the verdict is awaited: another one, or none. */
  const nextConnections: readonly (readonly [string, () => DatabaseConnection | null])[] = [
    [
      "replaced",
      () => makeConnection({ id: "conn-other", name: "Other", type: unbounded.id as DatabaseConnection["type"] }),
    ],
    ["closed", () => null],
  ];
  test.each(nextConnections)(
    "a verdict that lands after the host's list closed or replaced the open connection runs nothing and says why on the tab: %s",
    async (_case, next) => {
      for (const answer of [
        { decision: "run" },
        { decision: "confirm", unreadable: false, typedConfirmation: TYPED },
      ]) {
        const { verdict, settle } = deferredVerdict();
        const { result, tabs, onQueryExecute, dialogs, rerender } = mount({ verdict });
        let pending: Promise<unknown> = Promise.resolve();
        act(() => {
          pending = result.current.executeQuery(ADMITTED);
        });
        rerender({ activeConnection: next() });
        // oxlint-disable-next-line no-await-in-loop -- one verdict at a time, each case reading its own mount.
        await act(async () => {
          settle(0, answer);
          await pending;
        });
        expect(onQueryExecute).not.toHaveBeenCalled();
        expect(dialogs.every((dialog) => dialog === null)).toBe(true);
        expect(tabs[0].runError).toBe(VERDICT_ELSEWHERE_SENTENCE);
        expect(tabs[0].isExecuting).toBe(false);
      }
    },
  );

  test("a statement the host's verdict refuses hands its caller the reader's sentence", async () => {
    const verdict = mock((_id: string, statement: string) => Promise.resolve(verdictOf(statement)));
    const { result, onQueryExecute } = mount({ verdict });
    const onFailure = mock<(message: string) => void>(() => {});

    let answered: boolean | undefined;
    await act(async () => {
      answered = await result.current.executeQuery(REFUSED, undefined, false, undefined, onFailure);
    });

    expect(answered).toBe(false);
    expect(onFailure.mock.calls).toEqual([[REFUSAL]]);
    expect(onQueryExecute).not.toHaveBeenCalled();
  });
});

describe("what a run answers its caller", () => {
  // The import dialog keeps itself open only for a run that answers false and hands it a message, so every arm of
  // `executeQuery` answers its outcome the way `onFailure` in use-query-execution.ts states for the standalone shell.

  beforeEach(() => {
    mockToastError.mockClear();
  });

  /** The adapter on `params`, run once with `statement` and a recorded `onFailure`; the answer is awaited plainly. */
  async function runOnce(params: ReturnType<typeof makeHookParams>, statement: string, catalog?: ClientCatalog) {
    const { result } = renderHook(() => useQueryAdapter(params as never), catalog === undefined ? {} : { catalog });
    const onFailure = mock<(message: string) => void>(() => {});
    let answered: boolean | undefined;
    await act(async () => {
      answered = await result.current.executeQuery(statement, undefined, false, undefined, onFailure);
    });
    return { answered, onFailure, result };
  }

  test("a run the host answered resolves true and reports no failure", async () => {
    const params = makeHookParams();
    const { answered, onFailure } = await runOnce(params, "SELECT 1");

    expect(answered).toBe(true);
    expect(onFailure).not.toHaveBeenCalled();
    expect(params.tabs[0].resultQuery).toBe("SELECT 1");
  });

  test("a run the host failed resolves false and hands its caller the host's own words", async () => {
    const message = `The host failed the run (${randomUUID()}).`;
    const params = makeHookParams({ onQueryExecute: mock(() => Promise.reject(new Error(message))) });
    const { answered, onFailure } = await runOnce(params, "SELECT 1");

    expect(answered).toBe(false);
    expect(onFailure.mock.calls).toEqual([[message]]);
    expect(params.tabs[0].runError).toBe(message);
  });

  test("a refused statement resolves false and hands its caller the refusal", async () => {
    const bound = 16;
    const refused = '{"FORBIDDEN": true}';
    const params = makeHookParams({ activeConnection: makeConnection({ type: STAND_IN_TYPE }) });
    const { answered, onFailure } = await runOnce(params, refused, standInClientCatalog({ maxTextBytes: bound }));

    const refusal = consoleTextOverLimit(refused, bound) as string;
    expect(answered).toBe(false);
    expect(onFailure.mock.calls).toEqual([[refusal]]);
    expect(params.onQueryExecute).not.toHaveBeenCalled();
    expect(params.tabs[0].runError).toBe(refusal);
  });

  test("a run with no connection open resolves false and hands its caller the reason", async () => {
    const params = makeHookParams({ activeConnection: null });
    const { answered, onFailure } = await runOnce(params, "SELECT 1");

    expect(answered).toBe(false);
    expect(onFailure.mock.calls).toEqual([[NO_CONNECTION_SENTENCE]]);
    expect(params.tabs[0].runError).toBe(NO_CONNECTION_SENTENCE);
  });

  test("a run handed to the safety dialog resolves false and reports no failure", async () => {
    const params = makeHookParams();
    const { answered, onFailure, result } = await runOnce(params, "DROP TABLE users");

    expect(answered).toBe(false);
    expect(onFailure).not.toHaveBeenCalled();
    expect(result.current.safetyCheckQuery).toBe("DROP TABLE users");
    expect(params.onQueryExecute).not.toHaveBeenCalled();
  });

  test("a run a newer run superseded resolves false and reports no failure", async () => {
    const settles: ((result: WorkspaceQueryResult) => void)[] = [];
    const onQueryExecute = mock(
      () =>
        new Promise<WorkspaceQueryResult>((resolve) => {
          settles.push(resolve);
        }),
    );
    const params = makeHookParams({ onQueryExecute });
    const { result } = renderHook(() => useQueryAdapter(params as never));
    const olderFailure = mock<(message: string) => void>(() => {});
    let older: Promise<boolean> = Promise.resolve(true);
    act(() => {
      older = result.current.executeQuery("SELECT 1", undefined, false, undefined, olderFailure);
    });
    let newer: Promise<boolean> = Promise.resolve(false);
    act(() => {
      newer = result.current.executeQuery("SELECT 2");
    });

    let newerAnswer: boolean | undefined;
    await act(async () => {
      settles[1](makeQueryResult());
      newerAnswer = await newer;
    });
    let olderAnswer: boolean | undefined;
    await act(async () => {
      settles[0](makeQueryResult());
      olderAnswer = await older;
    });

    expect(newerAnswer).toBe(true);
    expect(olderAnswer).toBe(false);
    expect(olderFailure).not.toHaveBeenCalled();
    expect(params.tabs[0].resultQuery).toBe("SELECT 2");
  });
});

describe("a dialog's statement and the connection its dialog was opened on", () => {
  // The host owns the list, so it can close or replace the open connection while the Import or Test Data dialog is
  // open; the statement the dialog wrote then runs only on the connection the dialog was opened on (U212).

  /** The adapter over `initial`, rerendered with another open connection by the returned `rerender`. */
  function openedWith(initial: DatabaseConnection | null) {
    const params = makeHookParams({ activeConnection: initial });
    const hook = renderHook(({ activeConnection }) => useQueryAdapter({ ...params, activeConnection } as never), {
      initialProps: { activeConnection: initial },
    });
    return { ...hook, params };
  }

  /** Runs `statement` as the dialog opened on `openedOn` hands it over; the answer is awaited plainly. */
  async function runFromDialog(
    result: { current: ReturnType<typeof useQueryAdapter> },
    statement: string,
    openedOn: string | undefined,
  ) {
    const onFailure = mock<(message: string) => void>(() => {});
    let answered: boolean | undefined;
    await act(async () => {
      answered = await result.current.executeDialogStatement(statement, openedOn, onFailure);
    });
    return { answered, onFailure };
  }

  test("runs on the connection its dialog was opened on", async () => {
    const { result, params } = openedWith(makeConnection({ id: "p1" }));
    const { answered, onFailure } = await runFromDialog(result, "INSERT INTO users VALUES (1)", "p1");

    expect(answered).toBe(true);
    expect(onFailure).not.toHaveBeenCalled();
    expect(params.onQueryExecute.mock.calls).toEqual([["p1", "INSERT INTO users VALUES (1)"]] as never);
  });

  test("runs nothing once another connection is the open one, and says why on the tab and to its caller", async () => {
    const { result, params, rerender } = openedWith(makeConnection({ id: "p1" }));
    rerender({ activeConnection: makeConnection({ id: "p2", name: "DB Two" }) });

    const { answered, onFailure } = await runFromDialog(result, "INSERT INTO users VALUES (1)", "p1");

    expect(answered).toBe(false);
    expect(params.onQueryExecute).not.toHaveBeenCalled();
    expect(onFailure.mock.calls).toEqual([[DIALOG_ELSEWHERE_SENTENCE]]);
    expect(params.tabs[0].runError).toBe(DIALOG_ELSEWHERE_SENTENCE);
  });

  test("is refused as any run is while no connection is open", async () => {
    const { result, params, rerender } = openedWith(makeConnection({ id: "p1" }));
    rerender({ activeConnection: null });

    const { answered, onFailure } = await runFromDialog(result, "INSERT INTO users VALUES (1)", "p1");

    expect(answered).toBe(false);
    expect(params.onQueryExecute).not.toHaveBeenCalled();
    expect(onFailure.mock.calls).toEqual([[NO_CONNECTION_SENTENCE]]);
    expect(params.tabs[0].runError).toBe(NO_CONNECTION_SENTENCE);
  });

  test("a dialog opened with no connection open runs nothing on a connection opened since", async () => {
    const { result, params, rerender } = openedWith(null);
    rerender({ activeConnection: makeConnection({ id: "p1" }) });

    const { answered, onFailure } = await runFromDialog(result, "INSERT INTO users VALUES (1)", undefined);

    expect(answered).toBe(false);
    expect(params.onQueryExecute).not.toHaveBeenCalled();
    expect(onFailure.mock.calls).toEqual([[DIALOG_ELSEWHERE_SENTENCE]]);
    expect(params.tabs[0].runError).toBe(DIALOG_ELSEWHERE_SENTENCE);
  });
});

// =============================================================================
// The browser's query history
// =============================================================================
//
// The History tab reads `storage.getHistory()`. A run whose answer the workspace showed enters it, through the history
// mask of the connection's dialect; a cancelled run, a run a newer one superseded and a Load More page enter nothing.
describe("the browser's query history", () => {
  beforeEach(() => {
    storage.clearHistory();
    mockToastError.mockClear();
  });

  /** A host whose every call waits until the case settles it, and the settlers in call order. */
  function deferredHost() {
    const settlers: { resolve: (result: WorkspaceQueryResult) => void; reject: (error: Error) => void }[] = [];
    const onQueryExecute = mock(
      () =>
        new Promise<WorkspaceQueryResult>((resolve, reject) => {
          settlers.push({ resolve, reject });
        }),
    );
    return { onQueryExecute, settlers };
  }

  const settle = (
    settler: { resolve: (result: WorkspaceQueryResult) => void; reject: (error: Error) => void },
    outcome: "success" | "rejection",
  ) => (outcome === "success" ? settler.resolve(makeQueryResult()) : settler.reject(new Error("the host failed late")));

  for (const outcome of ["success", "rejection"] as const) {
    test(`a run on executeQuery cancelled before the host answers (${outcome}) enters nothing`, async () => {
      const { onQueryExecute, settlers } = deferredHost();
      const params = makeHookParams({ onQueryExecute });
      const { result } = renderHook(() => useQueryAdapter(params as never));

      let run: Promise<boolean> = Promise.resolve(true);
      act(() => {
        run = result.current.executeQuery("SELECT 1");
      });
      act(() => {
        result.current.cancelQuery();
      });
      await act(async () => {
        settle(settlers[0], outcome);
        await run;
      });

      expect(onQueryExecute).toHaveBeenCalledTimes(1);
      expect(storage.getHistory()).toEqual([]);
    });

    test(`a run on the dialog's Proceed cancelled before the host answers (${outcome}) enters nothing`, async () => {
      const { onQueryExecute, settlers } = deferredHost();
      const params = makeHookParams({ onQueryExecute });
      const { result } = renderHook(() => useQueryAdapter(params as never));

      act(() => {
        result.current.forceExecuteQuery("DELETE FROM users");
      });
      act(() => {
        result.current.cancelQuery();
      });
      await act(async () => {
        settle(settlers[0], outcome);
        await new Promise((r) => setTimeout(r, 10));
      });

      expect(onQueryExecute).toHaveBeenCalledTimes(1);
      expect(storage.getHistory()).toEqual([]);
    });
  }

  test("a run a newer run superseded enters nothing, and the newer one is listed", async () => {
    const { onQueryExecute, settlers } = deferredHost();
    const params = makeHookParams({ onQueryExecute });
    const { result } = renderHook(() => useQueryAdapter(params as never));

    let older: Promise<boolean> = Promise.resolve(true);
    let newer: Promise<boolean> = Promise.resolve(true);
    act(() => {
      older = result.current.executeQuery("SELECT 'older'");
    });
    act(() => {
      newer = result.current.executeQuery("SELECT 'newer'");
    });
    await act(async () => {
      settlers[0].resolve(makeQueryResult());
      settlers[1].resolve(makeQueryResult());
      await older;
      await newer;
    });

    expect(storage.getHistory().map((entry) => entry.query)).toEqual(["SELECT 'newer'"]);
  });

  test("a Load More page enters nothing", async () => {
    const tab = makeTab({
      resultQuery: "SELECT * FROM users",
      result: makeQueryResult({
        pagination: { limit: 2, offset: 0, hasMore: true, totalReturned: 2, wasLimited: true },
      }),
      currentOffset: 2,
    });
    const { tabs, setTabs } = createMutableTabs([tab]);
    const params = makeHookParams({ tabs, setTabs, currentTab: tab });
    const { result } = renderHook(() => useQueryAdapter(params as never));

    await act(async () => {
      result.current.handleLoadMore();
      await new Promise((r) => setTimeout(r, 10));
    });

    expect(params.onQueryExecute).toHaveBeenCalledTimes(1);
    expect(tabs[0].result?.rows).toHaveLength(4);
    expect(storage.getHistory()).toEqual([]);
  });

  test("an entry keeps none of the flags its engine's catalog entry masks, on every run path", async () => {
    // A crafted entry whose dialect row masks a flag no shipped row names: the statement and the host's error text,
    // which repeats it, are both stored without the flag's value.
    const flag = `--acme-${randomUUID()}`;
    const value = randomUUID();
    const catalog = craftedCatalog(defaultClientCatalog(), (copy) => {
      engineIn(copy, makeConnection().type).client.editor.dialect = {
        tabType: "sql",
        offersColumnProfiling: false,
        offersCodeGeneration: false,
        offersCountQuery: false,
        offersSqlExport: false,
        historyMask: { credentialFlags: [flag] },
        generators: null,
      };
    });
    const answered = `SELECT 1 ${flag} ${value}`;
    const failed = `SELECT 2 ${flag} ${value}`;
    const onQueryExecute = mock((_id: string, sql: string) =>
      sql === failed ? Promise.reject(new Error(`refused: ${sql}`)) : Promise.resolve(makeQueryResult()),
    );
    const params = makeHookParams({ onQueryExecute });
    const { result } = renderHook(() => useQueryAdapter(params as never), { catalog });

    await act(async () => {
      await result.current.executeQuery(answered);
    });
    await act(async () => {
      await result.current.executeQuery(failed);
    });
    await act(async () => {
      result.current.forceExecuteQuery(answered);
      await new Promise((r) => setTimeout(r, 10));
    });
    await act(async () => {
      result.current.forceExecuteQuery(failed);
      await new Promise((r) => setTimeout(r, 10));
    });

    const history = storage.getHistory();
    expect(history.map((entry) => entry.status)).toEqual(["error", "success", "error", "success"]);
    for (const entry of history) {
      expect(entry.query).toContain(flag);
      expect(entry.query).not.toContain(value);
    }
    const errors = history.flatMap((entry) => (entry.errorMessage === undefined ? [] : [entry.errorMessage]));
    expect(errors).toHaveLength(2);
    for (const error of errors) {
      expect(error).toContain(`refused: SELECT 2 ${flag}`);
      expect(error).not.toContain(value);
    }
  });

  test("a history store that throws still lets a failed run's toast and onFailure happen", async () => {
    // The store's failure is not caught: `executeQuery` rejects with it, after the failure's signals.
    const storeFailure = new Error(`the history store failed (${randomUUID()})`);
    const addToHistory = spyOn(storage, "addToHistory").mockImplementation(() => {
      throw storeFailure;
    });
    try {
      const params = makeHookParams({ onQueryExecute: mock(() => Promise.reject(new Error("the host failed"))) });
      const { result } = renderHook(() => useQueryAdapter(params as never));
      const onFailure = mock<(message: string) => void>(() => {});

      let thrown: unknown;
      await act(async () => {
        await result.current.executeQuery("SELECT 1", undefined, false, undefined, onFailure).catch((error) => {
          thrown = error;
        });
      });

      expect(thrown).toBe(storeFailure);
      expect(mockToastError).toHaveBeenCalledWith("Query Error", { description: "the host failed" });
      expect(onFailure.mock.calls).toEqual([["the host failed"]]);
      expect(params.tabs[0].runError).toBe("the host failed");
    } finally {
      addToHistory.mockRestore();
    }
  });
});
