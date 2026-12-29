import "../setup-dom";
import "../helpers/mock-sonner";
import "../helpers/mock-navigation";

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { act, waitFor } from "@testing-library/react";
import { randomUUID } from "node:crypto";
import { useEffect } from "react";
import { useConnectionManager } from "@/hooks/use-connection-manager";
import type { ProviderMetadata } from "@/hooks/use-provider-metadata";
import { useQueryExecution } from "@/hooks/use-query-execution";
import { useStableCallback } from "@/hooks/use-stable-callback";
import { storage } from "@/lib/storage";
import type { DatabaseConnection, QueryTab } from "@/lib/types";
import { renderHookWithEngineCatalog as renderHook } from "../helpers/engine-catalog";
import { mockGlobalFetch, restoreGlobalFetch } from "../helpers/mock-fetch";

const connection = (overrides: Partial<DatabaseConnection> = {}): DatabaseConnection => ({
  id: "conn-1",
  name: "Sales",
  type: "postgres",
  host: "old-host",
  database: "sales",
  createdAt: new Date("2026-01-01"),
  ...overrides,
});

const capabilities = {
  queryLanguage: "sql",
  schemaRefreshPattern: "^CREATE\\b",
  containerLevels: [{ id: "schema" }],
  objectKinds: [{ id: "table", role: "relation", label: "Table", labelPlural: "Tables" }],
};
const metadata = { capabilities, labels: {} } as unknown as ProviderMetadata;

const tab: QueryTab = { id: "tab-1", name: "Query 1", query: "", result: null, isExecuting: false, type: "sql" };
const noEditor = { current: null };
const setTabs = () => {};

/** The manager and the runner wired as `Studio.tsx` wires them, the effect that reads each opened connection included. */
function useShell() {
  const conn = useConnectionManager(true);
  const { activeConnection, fetchSchema } = conn;
  const startOnConnection = useStableCallback((opened: DatabaseConnection) => void fetchSchema(opened));
  useEffect(() => {
    if (activeConnection) startOnConnection(activeConnection);
  }, [activeConnection, startOnConnection]);
  const { executeQuery } = useQueryExecution({
    activeConnection,
    metadata,
    tabs: [tab],
    activeTabId: tab.id,
    currentTab: tab,
    setTabs,
    transactionActive: false,
    playgroundMode: false,
    fetchSchema,
    queryEditorRef: noEditor,
  });
  return { ...conn, executeQuery };
}

function held() {
  let release: () => void = () => {};
  const until = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { until, release };
}

/** The refresh a schema-changing statement starts when it ends, after the user moved on from what it ran on (#3811). */
describe("the schema refresh after a statement", () => {
  /** The host of each inventory read, in the order they were sent. */
  let reads: string[] = [];
  let statement = held();
  /** Holds the inventory of `new-host`; released unless a test replaces it. */
  let newHostRead = held();
  /** The one object every host holds, or undefined for one named after the host. */
  let objectName: string | undefined;

  beforeEach(() => {
    objectName = undefined;
    localStorage.clear();
    reads = [];
    statement = held();
    newHostRead = held();
    storage.saveConnection(connection());
    storage.setActiveConnectionId("conn-1");
    mockGlobalFetch({
      "/api/db/provider-meta": { ok: true, json: { capabilities, labels: {} } },
      "/api/db/query": async () => {
        await statement.until;
        return { ok: true, json: { rows: [], fields: [], rowCount: 0, executionTime: 1 } };
      },
      "/api/db/objects/inventory": async (req: Request) => {
        const { host } = ((await req.json()) as { connection: { host: string } }).connection;
        reads.push(host);
        if (host === "new-host") await newHostRead.until;
        const name = objectName ?? `${host}-table`;
        return { ok: true, json: { objects: [{ name, kind: "table", path: ["public", name] }] } };
      },
    });
  });

  afterEach(() => {
    restoreGlobalFetch();
    localStorage.clear();
  });

  async function openAndRunStatement() {
    const { result } = renderHook(() => useShell());
    await waitFor(() => expect(result.current.schema.map((object) => object.name)).toEqual(["old-host-table"]));
    let run: Promise<unknown> = Promise.resolve();
    await act(async () => {
      run = result.current.executeQuery("CREATE TABLE t (id int)");
      await Promise.resolve();
    });
    const endStatement = () =>
      act(async () => {
        statement.release();
        await run;
      });
    return { result, endStatement };
  }

  const moves = [
    ["switched to another connection", connection({ id: "conn-2", name: "Archive", host: "new-host" }), []],
    // The refresh of an edited connection reads it as it is now: an edit does not say whether the database moved.
    ["edited the connection to reach another host", connection({ host: "new-host" }), ["new-host"]],
  ] as const;

  for (const [move, next, refreshed] of moves) {
    test(`keeps the open connection's objects when the user ${move}`, async () => {
      const { result, endStatement } = await openAndRunStatement();
      newHostRead.release();
      await act(async () => {
        result.current.setActiveConnection(next);
      });
      await waitFor(() => expect(result.current.schema.map((object) => object.name)).toEqual(["new-host-table"]));

      await endStatement();
      await waitFor(() => expect(reads).toEqual(["old-host", "new-host", ...refreshed]));
      await waitFor(() => expect(result.current.isLoadingSchema).toBe(false));
      expect(result.current.schema.map((object) => object.name)).toEqual(["new-host-table"]);
    });

    test(`ends the read in flight with the open connection's objects when the user ${move}`, async () => {
      const { result, endStatement } = await openAndRunStatement();
      await act(async () => {
        result.current.setActiveConnection(next);
      });
      await waitFor(() => expect(reads).toEqual(["old-host", "new-host"]));

      await endStatement();
      expect(result.current.isLoadingSchema).toBe(true);
      await act(async () => {
        newHostRead.release();
      });
      await waitFor(() => expect(result.current.isLoadingSchema).toBe(false));
      expect(result.current.schema.map((object) => object.name)).toEqual(["new-host-table"]);
      expect(reads).toEqual(["old-host", "new-host", ...refreshed]);
    });
  }

  test("reads the new object when only the password was edited while the statement ran", async () => {
    const { result, endStatement } = await openAndRunStatement();
    await act(async () => {
      result.current.setActiveConnection(connection({ password: randomUUID() }));
    });
    await waitFor(() => expect(reads).toHaveLength(2));
    await waitFor(() => expect(result.current.isLoadingSchema).toBe(false));

    objectName = "created-table";
    await endStatement();
    await waitFor(() => expect(result.current.schema.map((object) => object.name)).toEqual(["created-table"]));
    expect(result.current.isLoadingSchema).toBe(false);
    expect(reads).toHaveLength(3);
  });

  test("reads again when the connection was only renamed, or not touched", async () => {
    const { result, endStatement } = await openAndRunStatement();
    await act(async () => {
      result.current.setActiveConnection(connection({ name: "Renamed" }));
    });
    await waitFor(() => expect(reads).toEqual(["old-host", "old-host"]));
    await waitFor(() => expect(result.current.isLoadingSchema).toBe(false));

    await endStatement();
    await waitFor(() => expect(reads).toEqual(["old-host", "old-host", "old-host"]));

    await act(async () => {
      await result.current.executeQuery("CREATE TABLE u (id int)");
    });
    await waitFor(() => expect(reads).toHaveLength(4));
    await waitFor(() => expect(result.current.isLoadingSchema).toBe(false));
  });

  test("reads the connection as it is open now, its deferred scan switched off while the statement ran", async () => {
    storage.saveConnection(connection({ skipObjectScan: true }));
    const { result } = renderHook(() => useShell());
    await waitFor(() => expect(result.current.objectScanDeferred).toBe(true));
    let run: Promise<unknown> = Promise.resolve();
    await act(async () => {
      run = result.current.executeQuery("CREATE TABLE t (id int)");
      await Promise.resolve();
    });
    await act(async () => {
      result.current.setActiveConnection(connection());
    });
    await waitFor(() => expect(result.current.schema).toHaveLength(1));

    await act(async () => {
      statement.release();
      await run;
    });
    await waitFor(() => expect(reads).toEqual(["old-host", "old-host"]));
    await waitFor(() => expect(result.current.isLoadingSchema).toBe(false));
    expect(result.current.schema.map((object) => object.name)).toEqual(["old-host-table"]);
  });

  test("keeps the objects the user loaded on a deferred connection while the statement ran", async () => {
    storage.saveConnection(connection({ skipObjectScan: true }));
    const { result } = renderHook(() => useShell());
    await waitFor(() => expect(result.current.objectScanDeferred).toBe(true));
    let run: Promise<unknown> = Promise.resolve();
    await act(async () => {
      run = result.current.executeQuery("CREATE TABLE t (id int)");
      await Promise.resolve();
    });
    await act(async () => {
      result.current.loadObjects();
    });
    await waitFor(() => expect(result.current.schema).toHaveLength(1));
    expect(reads).toHaveLength(1);

    await act(async () => {
      statement.release();
      await run;
    });
    await waitFor(() => expect(reads).toHaveLength(2));
    await waitFor(() => expect(result.current.isLoadingSchema).toBe(false));
    expect(result.current.schema).toHaveLength(1);
  });
});
