/**
 * The pieces a test of `useInlineEditing` (src/hooks/use-inline-editing.ts) renders the hook with: a connection, a
 * result and a tab to edit, the engine's answer to the key check an apply makes before it writes, an engine that
 * records each key check it is asked, and one edit applied to a row keyed by a given value.
 * tests/hooks/use-inline-editing.test.ts reads them.
 *
 * A test file imports tests/setup-dom.ts before this module, as every hook test does.
 */
import { randomUUID } from "node:crypto";
import { mock } from "bun:test";
import { act } from "@testing-library/react";
import { useEngineCatalog } from "@/hooks/use-client-catalog";
import { connectionReadKey } from "@/hooks/use-connection-payload";
import { useInlineEditing } from "@/hooks/use-inline-editing";
import { declaredFieldNames } from "@/lib/catalog/client-catalog";
import type { DatabaseConnection, QueryResult, QueryTab } from "@/lib/types";
import { renderHookWithEngineCatalog as renderHook } from "./engine-catalog";

/**
 * `useInlineEditing` over a tab whose rows were read where the hook writes now: on its active connection, in its active
 * database, which is what every test but those of the read's own place is about. A tab that states its `resultSource`
 * keeps it.
 */
export function useInlineEditingOfRowsReadHere(params: Parameters<typeof useInlineEditing>[0]) {
  const { activeConnection, activeCatalog, currentTab } = params;
  const catalog = useEngineCatalog();
  const resultSource =
    activeConnection === null
      ? undefined
      : {
          connection: connectionReadKey(activeConnection, declaredFieldNames(catalog, activeConnection.type)),
          catalog: activeCatalog,
        };
  return useInlineEditing({ ...params, currentTab: { resultSource, ...currentTab } });
}

/** The connection's password, generated once per process so two connections compare equal. */
const secret = randomUUID();

export const makeConnection = (overrides: Partial<DatabaseConnection> = {}): DatabaseConnection => ({
  id: "conn-1",
  name: "Test DB",
  type: "postgres",
  host: "localhost",
  port: 5432,
  database: "testdb",
  user: "admin",
  password: secret,
  createdAt: new Date("2026-01-01"),
  ...overrides,
});

export const makeResult = (overrides: Partial<QueryResult> = {}): QueryResult => ({
  rows: [
    { id: 1, name: "Alice", email: "alice@test.com" },
    { id: 2, name: "Bob", email: "bob@test.com" },
  ],
  fields: ["id", "name", "email"],
  rowCount: 2,
  executionTime: 12,
  ...overrides,
});

export const makeTab = (overrides: Partial<QueryTab> = {}): QueryTab => ({
  id: "tab-1",
  name: "users",
  query: "SELECT * FROM users",
  result: makeResult(),
  isExecuting: false,
  type: "sql",
  ...overrides,
});

/**
 * The key check an apply now makes before it writes anything: one `COUNT(*)` over the
 * keys about to be updated, which has to come back equal to how many there are. By
 * default it does, so every test below is about what it was about before. The tests that
 * are about the check answer it themselves.
 */
export function answerKeyCheck(matched?: number) {
  globalThis.fetch = mock((_url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}"));
    void body;
    // The shape the product actually answers with: `/api/db/query` returns rows as
    // OBJECTS, the count comes back under the name the statement gives it, and PostgreSQL
    // reports it as the string "1". A mock returning `[[1]]` would exercise a branch the
    // product never takes, and line coverage would not notice.
    //
    // One group per key, each holding one row, which is the shape that passes. Pass
    // `matched` to answer a single group of that many rows instead - the key that does
    // not tell its rows apart.
    const body2 = JSON.parse(String(init?.body ?? "{}"));
    // Where the dialect has no positional bind form the values are written into the
    // statement instead, so there is no `params` to count: one group is the right answer
    // for the single key those tests edit.
    const bound = (body2.params ?? [1]) as unknown[];
    const answer =
      matched === undefined
        ? bound.map((key) => ({ id: key, key_rows: "1" }))
        : matched === 0
          ? []
          : [{ id: bound[0], key_rows: String(matched) }];
    return Promise.resolve({
      ok: true,
      json: () => Promise.resolve({ rows: answer, fields: ["id", "key_rows"], rowCount: answer.length }),
    });
  }) as unknown as typeof fetch;
}

/** What the engine is asked, and whether it was asked at all. */
export function countAsks(): { readonly length: number } {
  const seen: unknown[] = [];
  globalThis.fetch = mock((_url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}"));
    seen.push(body);
    const bound = (body.params ?? [1]) as unknown[];
    return Promise.resolve({
      ok: true,
      json: () =>
        Promise.resolve({
          rows: bound.map((key) => ({ id: key, key_rows: "1" })),
          fields: ["id", "key_rows"],
          rowCount: bound.length,
        }),
    });
  }) as unknown as typeof fetch;
  return seen;
}

/**
 * `applyKeyedBy` over the `executeQuery` mock `executeQuery` answers when it is called, so a test file that replaces
 * its mock before each test applies through the current one.
 *
 * `applyKeyedBy(key, type, declaredKeyType)` renders one row on screen whose key is `key`, with its `note` edited.
 *
 * `declaredKeyType` is what the engine called the `id` column in the very response that
 * carried the row - `QueryResult.columnTypes`, which `/api/db/query` answers beside the
 * rows. Left out, the result declares nothing, which is the state a driver with no type
 * metadata leaves it in.
 */
export function keyedApplier(executeQuery: () => (sql: string) => void) {
  return async function applyKeyedBy(
    key: unknown,
    type: DatabaseConnection["type"] = "postgres",
    declaredKeyType?: string,
  ) {
    const { result } = renderHook(() =>
      useInlineEditingOfRowsReadHere({
        activeConnection: makeConnection({ type }),
        currentTab: makeTab({
          result: makeResult({
            rows: [{ id: key, note: "first" }],
            fields: ["id", "note"],
            rowCount: 1,
            ...(declaredKeyType !== undefined && { columnTypes: { id: declaredKeyType, note: "text" } }),
          }),
          resultQuery: "SELECT id, note FROM keyed",
        }),
        executeQuery: executeQuery(),
      }),
    );

    act(() => {
      result.current.handleCellChange({ rowIndex: 0, columnId: "note", originalValue: "first", newValue: "changed" });
    });
    await act(async () => {
      await result.current.handleApplyChanges();
    });
    return result;
  };
}
