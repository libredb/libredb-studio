import "../setup-dom";
import { mockToastError, mockToastSuccess } from "../helpers/mock-sonner";
import "../helpers/mock-navigation";

import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { useRef, useState } from "react";
import { act } from "@testing-library/react";
import { makeConnection } from "../helpers/inline-editing-harness";
import { renderHookWithEngineCatalog as renderHook } from "../helpers/engine-catalog";
import { mockGlobalFetch, restoreGlobalFetch } from "../helpers/mock-fetch";
import { useInlineEditing } from "@/hooks/use-inline-editing";
import { useQueryExecution } from "@/hooks/use-query-execution";
import { storage } from "@/lib/storage";
import type { DatabaseConnection, QueryTab } from "@/lib/types";

/**
 * Where an edit of the grid is written, and where the next page is read, over the two REAL hooks that share a tab:
 * `useQueryExecution` commits the rows and `useInlineEditing` writes them back, composed as `Studio.tsx` composes them.
 * An edit goes to the row, the table and the database its rows were read from, or it is refused and nothing is sent.
 */

interface Sent {
  readonly url: string;
  readonly sql: string;
  readonly params?: readonly unknown[];
  readonly catalog?: string;
  readonly offset?: number;
}

interface World {
  readonly connection: DatabaseConnection | null;
  readonly activeCatalog?: string;
  readonly transactionActive?: boolean;
}

const HANDED_OVER = "SELECT * FROM orders";
const connection = makeConnection();

const newTab = (id: string): QueryTab => ({ id, name: id, query: "", result: null, isExecuting: false, type: "sql" });

function useShell({ connection: activeConnection, activeCatalog, transactionActive = false }: World) {
  const [tabs, setTabs] = useState<QueryTab[]>([newTab("one"), newTab("two")]);
  const [activeTabId, setActiveTabId] = useState("one");
  const currentTab = tabs.find((tab) => tab.id === activeTabId)!;
  const queryEditorRef = useRef(null);
  const run = useQueryExecution({
    activeConnection,
    metadata: null,
    tabs,
    activeTabId,
    currentTab,
    setTabs,
    transactionActive,
    activeCatalog,
    playgroundMode: false,
    fetchSchema: async () => {},
    queryEditorRef,
  });
  const edit = useInlineEditing({
    activeConnection,
    currentTab,
    executeQuery: run.executeQuery,
    transactionActive,
    activeCatalog,
  });
  return { run, edit, currentTab, setTabs, setActiveTabId };
}

describe("an edit is written where its rows were read", () => {
  let sent: Sent[];
  /** What the run's hand-over route answers. */
  let handedOver: Record<string, unknown>;
  /** The rows a statement answers, by the statement and the database it was sent to. */
  let rowsOf: (sql: string, catalog: string | undefined, offset: number) => Record<string, unknown>[];
  /** What the answers of the next page and of the hand-over route wait for. */
  let pageHeld: Promise<void>;
  let handOverHeld: Promise<void>;

  beforeEach(() => {
    sent = [];
    handedOver = {
      runId: "arun_1",
      sql: HANDED_OVER,
      result: { rows: [{ id: 900, status: "open" }], fields: ["id", "status"], rowCount: 1, executionTime: 1 },
    };
    rowsOf = () => [{ id: 1, status: "active" }];
    pageHeld = Promise.resolve();
    handOverHeld = Promise.resolve();
    mockToastError.mockClear();
    mockToastSuccess.mockClear();
    const answer = (url: string) => async (request: Request) => {
      const body = (await request.json()) as {
        sql: string;
        params?: unknown[];
        catalog?: string;
        explain?: boolean;
        options?: { offset?: number };
      };
      if (body.explain) return { status: 400, json: { error: "no plan" } };
      const { sql, params, catalog } = body;
      const offset = body.options?.offset;
      sent.push({ url, sql, params, catalog, offset });
      if (sql.includes("key_rows")) return { json: { fields: ["id", "key_rows"], rows: [{ id: 1, key_rows: 1 }] } };
      if (offset) await pageHeld;
      const rows = sql.startsWith("UPDATE") ? [] : rowsOf(sql, catalog, offset ?? 0);
      return {
        json: {
          fields: Object.keys(rows[0] ?? { id: 1, status: "" }),
          rows,
          rowCount: rows.length,
          executionTime: 1,
          pagination: { limit: 1, offset: offset ?? 0, hasMore: true, totalReturned: rows.length, wasLimited: true },
        },
      };
    };
    mockGlobalFetch({
      "/api/db/query": answer("/api/db/query"),
      "/api/db/transaction": answer("/api/db/transaction"),
      "/api/agent/runs": async () => {
        await handOverHeld;
        return { json: handedOver };
      },
    });
  });

  afterEach(() => {
    restoreGlobalFetch();
  });

  function mount(world: World = { connection }) {
    const { result, rerender } = renderHook((props: World) => useShell(props), { initialProps: world });
    const run = (sql: string) => act(async () => void (await result.current.run.executeQuery(sql)));
    /** The grid's commit: the change it hands out for the first row it draws. */
    const edit = (newValue: string) =>
      act(() => {
        const row = result.current.currentTab.result!.rows[0];
        result.current.edit.handleCellChange({
          rowIndex: 0,
          columnId: "status",
          originalValue: row.status,
          newValue,
          row,
        });
      });
    const apply = () => act(async () => void (await result.current.edit.handleApplyChanges()));
    return { result, rerender, run, edit, apply };
  }

  const updates = () => sent.filter(({ sql }) => sql.startsWith("UPDATE")).map(({ sql, params }) => [sql, params]);

  /** Nothing was sent after `from`, the user was told `sentence`, and the edits are kept. */
  function expectRefused(from: number, sentence: string, kept: readonly unknown[]) {
    expect(sent.slice(from)).toEqual([]);
    expect(mockToastError).toHaveBeenCalledWith("Cannot Apply Changes", {
      description: expect.stringContaining(sentence),
    });
    expect(kept).not.toHaveLength(0);
  }

  test("a run that puts another row at the edited place ends in a refusal, though the cell holds the same value", async () => {
    const { result, run, edit, apply } = mount();
    await run("SELECT * FROM users");
    edit("blocked");
    rowsOf = () => [{ id: 77, status: "active" }];
    await run("SELECT * FROM users");

    const from = sent.length;
    await apply();

    expectRefused(from, "no longer on screen", result.current.edit.pendingChanges);
  });

  test.each([
    ["tenant_id", { tenant_id: 7, id: 100, status: "active" }, { tenant_id: 7, id: 101, status: "active" }],
    ["order_id", { order_id: 5, product_id: 11, status: "active" }, { order_id: 5, product_id: 12, status: "active" }],
  ])("another row under the same first %s ends in a refusal, though the cell is equal", async (_key, first, second) => {
    rowsOf = () => [first];
    const { result, run, edit, apply } = mount();
    await run("SELECT * FROM carts");
    edit("blocked");
    rowsOf = () => [second];
    await run("SELECT * FROM carts");

    const from = sent.length;
    await apply();

    expectRefused(from, "no longer on screen", result.current.edit.pendingChanges);
  });

  test("a run that reads the same row again keeps the edit applicable", async () => {
    const { run, edit, apply } = mount();
    await run("SELECT * FROM users");
    edit("blocked");
    await run("SELECT * FROM users");
    await apply();

    expect(updates()).toEqual([[`UPDATE users SET "status" = $1 WHERE "id" = $2`, ["blocked", 1]]]);
  });

  test("an edit typed in one tab is not written to another tab's table, even where the two rows are equal", async () => {
    const { result, run, edit, apply } = mount();
    await run("SELECT * FROM users");
    edit("blocked");
    act(() => result.current.setActiveTabId("two"));
    await run("SELECT * FROM orders");

    const from = sent.length;
    await apply();
    expectRefused(
      from,
      "The rows these edits were made on are no longer on screen as they were. " +
        "Run the statement they were made on again, or discard the edits.",
      result.current.edit.pendingChanges,
    );

    act(() => result.current.setActiveTabId("one"));
    await apply();
    expect(updates()).toEqual([[`UPDATE users SET "status" = $1 WHERE "id" = $2`, ["blocked", 1]]]);
  });

  test("an edit at the same place of another tab does not replace the first one unseen", async () => {
    const { result, run, edit, apply } = mount();
    await run("SELECT * FROM users");
    edit("blocked");
    act(() => result.current.setActiveTabId("two"));
    await run("SELECT * FROM orders");
    edit("paid");
    expect(result.current.edit.pendingChanges.map((change) => change.newValue)).toEqual(["blocked", "paid"]);

    const from = sent.length;
    await apply();

    expectRefused(
      from,
      "1 of your 2 edits was made on rows that are no longer on screen as they were. ",
      result.current.edit.pendingChanges,
    );

    // A third, on the row that takes the place of the second one's.
    rowsOf = () => [{ id: 2, status: "active" }];
    await run("SELECT * FROM orders");
    edit("open");
    const fromThird = sent.length;
    await apply();
    expectRefused(
      fromThird,
      "2 of your 3 edits were made on rows that are no longer on screen as they were. ",
      result.current.edit.pendingChanges,
    );
  });

  test("a value another writer changed in the edited cell since the read is not written over", async () => {
    const { result, run, edit, apply } = mount();
    await run("SELECT * FROM users");
    edit("blocked");
    rowsOf = () => [{ id: 1, status: "closed" }];
    await run("SELECT * FROM users");

    const from = sent.length;
    await apply();

    expectRefused(from, "no longer on screen as they were", result.current.edit.pendingChanges);
  });

  test("a cell typed again after another writer changed it takes the place of the earlier edit", async () => {
    const { result, run, edit, apply } = mount();
    await run("SELECT * FROM users");
    edit("blocked");
    rowsOf = () => [{ id: 1, status: "paid" }];
    await run("SELECT * FROM users");
    edit("closed");
    expect(result.current.edit.pendingChanges.map((change) => change.newValue)).toEqual(["closed"]);
    await apply();

    expect(updates()).toEqual([[`UPDATE users SET "status" = $1 WHERE "id" = $2`, ["closed", 1]]]);
  });

  test("another column of the row that moves between two reads leaves the edit applicable", async () => {
    let read = 0;
    rowsOf = () => [{ id: 1, status: "active", last_seen: `10:00:0${read++}` }];
    const { result, run, edit, apply } = mount();
    await run("SELECT * FROM users");
    edit("blocked");
    await run("SELECT * FROM users");
    edit("closed");
    expect(result.current.edit.pendingChanges).toHaveLength(1);
    await apply();

    expect(updates()).toEqual([[`UPDATE users SET "status" = $1 WHERE "id" = $2`, ["closed", 1]]]);
  });

  test("an edit of another row, or of another database's equal row, at the same place stands beside the first", async () => {
    const { result, rerender, run, edit } = mount({ connection, activeCatalog: "app1" });
    const values = () => result.current.edit.pendingChanges.map((change) => change.newValue);
    await run("SELECT * FROM users");
    edit("blocked");
    rerender({ connection, activeCatalog: "app2" });
    await run("SELECT * FROM users");
    edit("closed");
    expect(values()).toEqual(["blocked", "closed"]);

    rowsOf = () => [{ id: 77, status: "active" }];
    await run("SELECT * FROM users");
    edit("paid");
    expect(values()).toEqual(["blocked", "closed", "paid"]);
  });

  test("a change is bound to the row it names, not to the row the tab shows when it arrives", async () => {
    const { result, run, apply } = mount();
    await run("SELECT * FROM users");
    act(() =>
      result.current.edit.handleCellChange({
        rowIndex: 0,
        columnId: "status",
        originalValue: "active",
        newValue: "blocked",
        row: { id: 5, status: "active" },
      }),
    );
    const from = sent.length;
    await apply();

    expectRefused(from, "no longer on screen", result.current.edit.pendingChanges);
  });

  test("rows an agent run handed over are written to the table of the run's statement", async () => {
    const history = spyOn(storage, "addToHistory").mockImplementation(() => {});
    const { result, run, edit, apply } = mount();
    await run("SELECT * FROM users");
    act(() => result.current.setTabs((tabs) => tabs.map((tab) => ({ ...tab, runError: "an earlier script stopped" }))));
    await act(
      async () =>
        void (await result.current.run.executeHandedOverStatement(
          "arun_1",
          "the text the rail shows",
          result.current.currentTab,
        )),
    );
    // The statement the server ran, not the caller's copy of it.
    expect(result.current.currentTab.resultQuery).toBe(HANDED_OVER);
    // The failure of the run before is not these rows'.
    expect(result.current.currentTab.runError).toBeUndefined();
    edit("paid");
    rowsOf = () => [{ id: 900, status: "paid" }];
    await apply();

    expect(updates()).toEqual([[`UPDATE orders SET "status" = $1 WHERE "id" = $2`, ["paid", 900]]]);
    history.mockRestore();
  });

  test.each([
    ["lands while a page of the tab's earlier statement loads", true],
    ["was still running when that page was asked for", false],
  ])("a hand-over that %s takes no row and no name of it", async (_name, pageFirst) => {
    const history = spyOn(storage, "addToHistory").mockImplementation(() => {});
    const page = Promise.withResolvers<void>();
    const handOver = Promise.withResolvers<void>();
    pageHeld = page.promise;
    handOverHeld = handOver.promise;
    const { result, run, edit, apply } = mount();
    await run("SELECT * FROM users");

    const loadMore = () => act(async () => result.current.run.handleLoadMore());
    let handed: Promise<void> | undefined;
    const startHandOver = () =>
      act(async () => {
        handed = result.current.run.executeHandedOverStatement("arun_1", HANDED_OVER, result.current.currentTab);
      });
    if (pageFirst) await loadMore();
    await startHandOver();
    if (!pageFirst) await loadMore();
    expect(sent.at(-1)?.offset).toBe(1);
    await act(async () => {
      handOver.resolve();
      await handed;
    });
    await act(async () => {
      page.resolve();
      await new Promise((settled) => setTimeout(settled, 0));
    });

    const { currentTab } = result.current;
    expect(currentTab.result!.rows).toEqual([{ id: 900, status: "open" }]);
    expect(currentTab.resultQuery).toBe(HANDED_OVER);
    expect(currentTab.isLoadingMore).toBe(false);

    edit("paid");
    await apply();
    expect(updates()).toEqual([[`UPDATE orders SET "status" = $1 WHERE "id" = $2`, ["paid", 900]]]);
    history.mockRestore();
  });

  test("a page of the same statement is not appended to the rows a hand-over read in another database", async () => {
    const history = spyOn(storage, "addToHistory").mockImplementation(() => {});
    const page = Promise.withResolvers<void>();
    pageHeld = page.promise;
    handedOver = { ...handedOver, sql: "SELECT * FROM users", catalog: "app2" };
    const { result, run } = mount({ connection, activeCatalog: "app1" });
    await run("SELECT * FROM users");
    await act(async () => result.current.run.handleLoadMore());
    await act(
      async () =>
        void (await result.current.run.executeHandedOverStatement(
          "arun_1",
          "SELECT * FROM users",
          result.current.currentTab,
        )),
    );
    await act(async () => {
      page.resolve();
      await new Promise((settled) => setTimeout(settled, 0));
    });

    expect(result.current.currentTab.result!.rows).toEqual([{ id: 900, status: "open" }]);
    expect(result.current.currentTab.resultSource?.catalog).toBe("app2");
    history.mockRestore();
  });

  test("rows an agent run read in a database are written to that one, whichever is active", async () => {
    const { result, edit, apply } = mount({ connection, activeCatalog: "app2" });
    handedOver = { ...handedOver, catalog: "app1" };
    await act(
      async () =>
        void (await result.current.run.executeHandedOverStatement("arun_1", HANDED_OVER, result.current.currentTab)),
    );
    edit("paid");
    await apply();

    expect(sent.map(({ catalog }) => catalog)).toEqual(["app1", "app1", "app1"]);
  });

  test("a changed statement that still reads the row from the same table keeps the edit, and edits it once", async () => {
    const { result, run, edit, apply } = mount();
    await run("SELECT * FROM users");
    edit("blocked");
    await run("SELECT * FROM users LIMIT 10");
    edit("closed");
    expect(result.current.edit.pendingChanges).toHaveLength(1);
    await apply();

    expect(updates()).toEqual([[`UPDATE users SET "status" = $1 WHERE "id" = $2`, ["closed", 1]]]);
  });

  test("a database made active after the read takes none of the edit's requests, and none of the next page's", async () => {
    const { result, rerender, run, edit, apply } = mount({ connection, activeCatalog: "app1" });
    rowsOf = (_sql, catalog, offset) => [{ id: offset + 1, status: `read in ${catalog}` }];
    await run("SELECT * FROM users");
    rerender({ connection, activeCatalog: "app2" });

    await act(async () => result.current.run.handleLoadMore());
    expect(result.current.currentTab.result!.rows.map((row) => row.status)).toEqual(["read in app1", "read in app1"]);

    edit("blocked");
    const from = sent.length;
    await apply();

    const asked = sent.slice(from);
    expect(asked.map(({ sql }) => sql.split(" ")[0])).toEqual(["SELECT", "UPDATE", "SELECT"]);
    expect(asked.map(({ catalog }) => catalog)).toEqual(["app1", "app1", "app1"]);

    // The database is the read's and not the tab's: a new run goes to the active one.
    await run("SELECT * FROM users");
    expect(sent.at(-1)?.catalog).toBe("app2");
  });

  test("rows read before any database was active are not written to the one activated since", async () => {
    const { rerender, run, edit, apply } = mount();
    await run("SELECT * FROM users");
    rerender({ connection, activeCatalog: "app2" });
    edit("blocked");
    const from = sent.length;
    await apply();

    expect(sent.slice(from).map(({ catalog }) => catalog)).toEqual([undefined, undefined, undefined]);
    expect(updates()).toHaveLength(1);
  });

  test("a connection without server-level databases is sent no database at all", async () => {
    const { result, run, edit, apply } = mount();
    await run("SELECT * FROM users");
    await act(async () => result.current.run.handleLoadMore());
    edit("blocked");
    await apply();

    expect(sent).toHaveLength(5);
    expect(sent.every(({ catalog }) => catalog === undefined)).toBe(true);
  });

  test("an edit read in one database is not carried into the same statement's rows of another", async () => {
    const { result, rerender, run, edit, apply } = mount({ connection, activeCatalog: "app1" });
    await run("SELECT * FROM users");
    edit("blocked");
    rerender({ connection, activeCatalog: "app2" });
    await run("SELECT * FROM users");

    const from = sent.length;
    await apply();

    expectRefused(
      from,
      "The rows these edits were made on are no longer on screen as they were. " +
        "Run the statement they were made on again in app1, or discard the edits.",
      result.current.edit.pendingChanges,
    );
  });

  test("a stale edit read in the active database is told to run its statement again, with no database named", async () => {
    const { result, run, edit, apply } = mount({ connection, activeCatalog: "app1" });
    await run("SELECT * FROM users");
    edit("blocked");
    rowsOf = () => [{ id: 77, status: "active" }];
    await run("SELECT * FROM users");

    const from = sent.length;
    await apply();

    expectRefused(
      from,
      "The rows these edits were made on are no longer on screen as they were. " +
        "Run the statement they were made on again, or discard the edits.",
      result.current.edit.pendingChanges,
    );
  });

  test("an edit typed on the rows of the connection's earlier settings is not carried into the rows read since", async () => {
    const { result, rerender, run, edit, apply } = mount();
    await run("SELECT * FROM users");
    rerender({ connection: makeConnection({ host: "db.other.example" }) });
    edit("blocked");
    await run("SELECT * FROM users");

    const from = sent.length;
    await apply();

    // Running the statement again cannot bring those rows back, so the advice is the one that ends it.
    expectRefused(
      from,
      "The rows these edits were made on are no longer on screen as they were. " +
        "Discard the edits and run the query again.",
      result.current.edit.pendingChanges,
    );
  });

  test("an edit of rows read before any database was active is not told to read them there again", async () => {
    const { result, rerender, run, edit, apply } = mount();
    await run("SELECT * FROM users");
    edit("blocked");
    rerender({ connection, activeCatalog: "app1" });
    await run("SELECT * FROM users");

    const from = sent.length;
    await apply();

    expectRefused(from, "Discard the edits and run the query again.", result.current.edit.pendingChanges);
  });

  test("after the connection's settings changed, the rows refuse the editor until they are read again", async () => {
    const { result, rerender, run, edit, apply } = mount();
    expect(result.current.edit.rowsEditRefusal).toBeUndefined();
    await run("SELECT * FROM users");
    expect(result.current.edit.rowsEditRefusal).toBeUndefined();

    rerender({ connection: makeConnection({ ssl: { mode: "require" } }) });
    expect(result.current.edit.rowsEditRefusal).toBe(
      "These rows were read on another connection, or before this connection's settings changed. Run the query again.",
    );

    await run("SELECT * FROM users");
    expect(result.current.edit.rowsEditRefusal).toBeUndefined();
    edit("blocked");
    await apply();
    expect(updates()).toEqual([[`UPDATE users SET "status" = $1 WHERE "id" = $2`, ["blocked", 1]]]);
  });

  test("with no connection open the next page is refused in words and nothing is sent", async () => {
    const { result, rerender, run } = mount();
    await run("SELECT * FROM users");
    rerender({ connection: null });
    const from = sent.length;
    await act(async () => result.current.run.handleLoadMore());

    expect(sent.slice(from)).toEqual([]);
    expect(mockToastError).toHaveBeenCalledWith("No Connection", { description: "Select a connection first." });
  });

  test("a transaction open in another database refuses the edit and the next page, and sends neither", async () => {
    const { result, rerender, run, edit, apply } = mount({ connection, activeCatalog: "app1" });
    await run("SELECT * FROM users");
    edit("blocked");
    rerender({ connection, activeCatalog: "app2", transactionActive: true });

    const from = sent.length;
    await apply();
    expectRefused(from, "The open transaction is in app2", result.current.edit.pendingChanges);

    await act(async () => result.current.run.handleLoadMore());
    expect(sent.slice(from)).toEqual([]);
    expect(mockToastError).toHaveBeenCalledWith("Cannot Load More", {
      description: expect.stringContaining("The open transaction is in app2"),
    });
  });

  test.each([
    ["app1", undefined, "app1", "the connection's own database"],
    [undefined, "app2", "the connection's own database", "app2"],
  ])("a transaction in %s refuses rows read in %s, naming both", async (open, read, openName, readName) => {
    const { result, rerender, run, edit, apply } = mount({ connection, activeCatalog: read });
    await run("SELECT * FROM users");
    edit("blocked");
    rerender({ connection, activeCatalog: open, transactionActive: true });

    const from = sent.length;
    await apply();
    expectRefused(
      from,
      `The open transaction is in ${openName}, and these rows were read in ${readName}. Commit or roll it back first.`,
      result.current.edit.pendingChanges,
    );
  });

  test.each([
    ["another connection", makeConnection({ id: "conn-2" })],
    ["the same connection edited to reach another server", makeConnection({ host: "db.other.example" })],
  ])("rows read before the switch to %s are neither written nor paged there", async (_name, next) => {
    const { result, rerender, run, edit, apply } = mount();
    await run("SELECT * FROM users");
    edit("blocked");
    rerender({ connection: next });

    const from = sent.length;
    await apply();
    expectRefused(
      from,
      "These rows were read on another connection, or before this connection's settings changed. " +
        "Discard the edits and run the query again.",
      result.current.edit.pendingChanges,
    );

    await act(async () => result.current.run.handleLoadMore());
    expect(sent.slice(from)).toEqual([]);
    expect(mockToastError).toHaveBeenCalledWith("Cannot Load More", {
      description:
        "These rows were read on another connection, or before this connection's settings changed. Run the query again.",
    });
  });
});
