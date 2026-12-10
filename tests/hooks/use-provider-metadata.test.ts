import "../setup-dom";
import "../helpers/mock-sonner";
import "../helpers/mock-navigation";

import { describe, test, expect, mock, beforeEach, afterEach } from "bun:test";
import { act, waitFor } from "@testing-library/react";
import {
  renderHookWithEngineCatalog as renderHook,
  renderWithEngineCatalog as render,
} from "../helpers/engine-catalog";
import React from "react";
import { type MockFetchResponse, mockGlobalFetch, restoreGlobalFetch } from "../helpers/mock-fetch";

import { useProviderMetadata } from "@/hooks/use-provider-metadata";
import type { ProviderMetadata } from "@/hooks/use-provider-metadata";
import type { DatabaseConnection } from "@/lib/types";

function makeConnection(overrides: Partial<DatabaseConnection> = {}): DatabaseConnection {
  return {
    id: "conn-1",
    name: "Test DB",
    type: "postgres",
    host: "localhost",
    port: 5432,
    database: "testdb",
    createdAt: new Date(),
    ...overrides,
  };
}

const mockMetadata: ProviderMetadata = {
  capabilities: {
    queryLanguage: "sql",
    supportsExplain: true,
    supportsExternalQueryLimiting: true,
    supportsInlineRowEdit: true,
    supportsMaintenance: true,
    maintenanceOperations: [],
    supportsConnectionString: true,
    schemaRefreshPattern: "CREATE|ALTER|DROP",
    defaultPort: 5432,
  },
  labels: {
    entityName: "Table",
    entityNamePlural: "Tables",
    rowName: "Row",
    rowNamePlural: "Rows",
    selectAction: "SELECT",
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

describe("useProviderMetadata", () => {
  beforeEach(() => {
    // Suppress console.error from the hook's catch block
    mock.module("console", () => ({
      ...console,
    }));
  });

  afterEach(() => {
    restoreGlobalFetch();
  });

  test("returns null metadata when connection is null", () => {
    const { result } = renderHook(() => useProviderMetadata(null));

    expect(result.current.metadata).toBeNull();
    expect(result.current.isLoading).toBe(false);
  });

  test("fetches metadata on connection change", async () => {
    const connection = makeConnection();
    const fetchMock = mockGlobalFetch({
      "/api/db/provider-meta": { ok: true, status: 200, json: mockMetadata },
    });

    const { result } = renderHook(() => useProviderMetadata(connection));

    await waitFor(() => {
      expect(result.current.metadata).not.toBeNull();
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, options] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/db/provider-meta");
    expect(options?.method).toBe("POST");
    const body = JSON.parse(options?.body as string);
    expect(body.connection.id).toBe("conn-1");
  });

  test("sets isLoading true during fetch", async () => {
    const connection = makeConnection();

    // Use a delayed response to observe isLoading
    let resolveResponse!: (value: Response) => void;
    globalThis.fetch = mock(async () => {
      return new Promise<Response>((resolve) => {
        resolveResponse = resolve;
      });
    }) as unknown as typeof fetch;

    const { result } = renderHook(() => useProviderMetadata(connection));

    // isLoading should become true
    await waitFor(() => {
      expect(result.current.isLoading).toBe(true);
    });

    // Now resolve the fetch
    resolveResponse(
      new Response(JSON.stringify(mockMetadata), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );

    // isLoading should become false after resolution
    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });
  });

  test("sets isLoading false after fetch completes", async () => {
    const connection = makeConnection();
    mockGlobalFetch({
      "/api/db/provider-meta": { ok: true, status: 200, json: mockMetadata },
    });

    const { result } = renderHook(() => useProviderMetadata(connection));

    // Wait for fetch to complete
    await waitFor(() => {
      expect(result.current.metadata).not.toBeNull();
    });

    expect(result.current.isLoading).toBe(false);
  });

  test("sets metadata from successful response", async () => {
    const connection = makeConnection();
    mockGlobalFetch({
      "/api/db/provider-meta": { ok: true, status: 200, json: mockMetadata },
    });

    const { result } = renderHook(() => useProviderMetadata(connection));

    await waitFor(() => {
      expect(result.current.metadata).not.toBeNull();
    });

    expect(result.current.metadata!.capabilities.queryLanguage).toBe("sql");
    expect(result.current.metadata!.capabilities.supportsExplain).toBe(true);
    // `/api/db/provider-meta` always answers with labels; the field is optional on
    // `ProviderMetadata` only because the embedded shell's host may omit it (#427).
    expect(result.current.metadata!.labels?.entityName).toBe("Table");
  });

  test("sets metadata to null on fetch error", async () => {
    const connection = makeConnection();
    mockGlobalFetch({
      "/api/db/provider-meta": { ok: false, status: 500, json: { error: "Internal error" } },
    });

    const { result } = renderHook(() => useProviderMetadata(connection));

    // Wait for the fetch to settle — metadata should remain null
    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(result.current.metadata).toBeNull();
  });

  test("does not refetch for same connection ID", async () => {
    const connection = makeConnection();
    const fetchMock = mockGlobalFetch({
      "/api/db/provider-meta": { ok: true, status: 200, json: mockMetadata },
    });

    const { result, rerender } = renderHook(({ conn }) => useProviderMetadata(conn), {
      initialProps: { conn: connection },
    });

    // Wait for first fetch
    await waitFor(() => {
      expect(result.current.metadata).not.toBeNull();
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Re-render with the same connection (same id)
    const sameConnection = makeConnection({ name: "Different Name But Same ID" });
    rerender({ conn: sameConnection });

    // Give it time to potentially refetch
    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    // Should still only have been called once
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test("reads the declaration again when an edit changes where the same connection reaches", async () => {
    const connection = makeConnection();
    const fetchMock = mockGlobalFetch({
      "/api/db/provider-meta": { ok: true, status: 200, json: mockMetadata },
    });

    const { result, rerender } = renderHook(({ conn }) => useProviderMetadata(conn), {
      initialProps: { conn: connection },
    });
    await waitFor(() => {
      expect(result.current.metadata).not.toBeNull();
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // The same id, edited to reach another host: a declaration may depend on any field that decides where a read
    // goes, so the old one is not kept for the new settings, not even for the render the edit lands on.
    rerender({ conn: makeConnection({ host: "replica.internal" }) });
    expect(result.current.metadata).toBeNull();

    await waitFor(() => {
      expect(result.current.metadata).not.toBeNull();
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  test("resets metadata when connection becomes null", async () => {
    const connection = makeConnection();
    mockGlobalFetch({
      "/api/db/provider-meta": { ok: true, status: 200, json: mockMetadata },
    });

    const { result, rerender } = renderHook(({ conn }) => useProviderMetadata(conn), {
      initialProps: { conn: connection as DatabaseConnection | null },
    });

    // Wait for metadata to load
    await waitFor(() => {
      expect(result.current.metadata).not.toBeNull();
    });

    // Set connection to null
    rerender({ conn: null });

    await waitFor(() => {
      expect(result.current.metadata).toBeNull();
    });
  });
  // ── Capability gates must never see another connection's answer (PR #289) ──
  //
  // Studio gates the inline-edit affordance and MonitoringDashboard gates the
  // maintenance controls on these capabilities, so answering for connection B
  // with connection A's capabilities offers a control the engine will reject.

  test("clears metadata immediately when the connection changes", async () => {
    const first = makeConnection();
    const second = makeConnection({ id: "conn-2", type: "clickhouse" });

    let resolveSecond!: (value: Response) => void;
    let call = 0;
    globalThis.fetch = mock(async () => {
      call += 1;
      if (call === 1) {
        return new Response(JSON.stringify(mockMetadata), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Promise<Response>((resolve) => {
        resolveSecond = resolve;
      });
    }) as unknown as typeof fetch;

    const { result, rerender } = renderHook(({ conn }) => useProviderMetadata(conn), {
      initialProps: { conn: first as DatabaseConnection | null },
    });

    await waitFor(() => {
      expect(result.current.metadata).not.toBeNull();
    });

    rerender({ conn: second });

    // The second connection's answer has not arrived, so there is nothing to
    // report - the first connection's capabilities must not stand in for it.
    await waitFor(() => {
      expect(result.current.metadata).toBeNull();
    });

    resolveSecond(
      new Response(JSON.stringify(mockMetadata), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );

    await waitFor(() => {
      expect(result.current.metadata).not.toBeNull();
    });
  });

  // A React state update made from an effect commits one render later than the prop
  // change that triggered it. Between those two renders, a consumer that reads this
  // hook's `metadata` alongside the `connection` prop directly (as `Sidebar` does for
  // `ObjectTree`) sees the NEW connection paired with the PREVIOUS one's capabilities -
  // and `useTreeNodes` derives the shape of its very first read from `capabilities`
  // alone, so that one committed render is enough to send a read built for the wrong
  // engine (#846). This asserts on what a CHILD actually gets rendered with, not on
  // `result.current` after the effects settle - `renderHook`/`waitFor` only observe
  // state once React has already caught up, which is exactly the render this bug lives
  // in and disappears from.
  test("a rendered child never sees one connection's id paired with another's capabilities (#846)", async () => {
    const first = makeConnection();
    const second = makeConnection({ id: "conn-2", type: "clickhouse" });
    const secondMetadata: ProviderMetadata = {
      ...mockMetadata,
      capabilities: { ...mockMetadata.capabilities, supportsInlineRowEdit: false },
    };

    let call = 0;
    globalThis.fetch = mock(async () => {
      call += 1;
      const body = call === 1 ? mockMetadata : secondMetadata;
      return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch;

    const observed: Array<{ connectionId: string; supportsInlineRowEdit: boolean | undefined }> = [];

    function Probe({
      connectionId,
      metadata,
    }: {
      connectionId: string;
      metadata: ProviderMetadata | null;
    }): React.JSX.Element | null {
      observed.push({ connectionId, supportsInlineRowEdit: metadata?.capabilities.supportsInlineRowEdit });
      return null;
    }

    function Consumer({ connection }: { connection: DatabaseConnection }): React.JSX.Element {
      const { metadata } = useProviderMetadata(connection);
      return React.createElement(Probe, { connectionId: connection.id, metadata });
    }

    const { rerender } = render(React.createElement(Consumer, { connection: first }));

    await waitFor(() => {
      expect(observed.some((entry) => entry.connectionId === "conn-1" && entry.supportsInlineRowEdit === true)).toBe(
        true,
      );
    });

    rerender(React.createElement(Consumer, { connection: second }));

    await waitFor(() => {
      expect(observed.some((entry) => entry.connectionId === "conn-2" && entry.supportsInlineRowEdit === false)).toBe(
        true,
      );
    });

    // The gate a "conn-2" render offered must never have come from "conn-1"'s answer.
    const mismatched = observed.filter(
      (entry) => entry.connectionId === "conn-2" && entry.supportsInlineRowEdit === true,
    );
    expect(mismatched).toEqual([]);
  });

  test("ignores a response that arrives after its connection was replaced", async () => {
    const first = makeConnection();
    const second = makeConnection({ id: "conn-2", type: "clickhouse" });
    const secondMetadata: ProviderMetadata = {
      ...mockMetadata,
      capabilities: { ...mockMetadata.capabilities, supportsInlineRowEdit: false },
    };

    let resolveFirst!: (value: Response) => void;
    let call = 0;
    globalThis.fetch = mock(async () => {
      call += 1;
      if (call === 1) {
        return new Promise<Response>((resolve) => {
          resolveFirst = resolve;
        });
      }
      return new Response(JSON.stringify(secondMetadata), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;

    const { result, rerender } = renderHook(({ conn }) => useProviderMetadata(conn), {
      initialProps: { conn: first as DatabaseConnection | null },
    });

    rerender({ conn: second });

    await waitFor(() => {
      expect(result.current.metadata?.capabilities.supportsInlineRowEdit).toBe(false);
    });

    // The first connection's request lands late. It must not overwrite the answer
    // for the connection actually selected.
    resolveFirst(
      new Response(JSON.stringify(mockMetadata), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });
    expect(result.current.metadata?.capabilities.supportsInlineRowEdit).toBe(false);
  });
  // A managed (seed) connection reaches the browser with every credential stripped:
  // `GET /api/connections/managed` serves the descriptor, not the secrets. A seed
  // defined by `connectionString` alone - the MongoDB seed is one - therefore has
  // NOTHING left that identifies a database, so posting the object answers 400
  // ("Host or connection string is required for MongoDB") and the hook holds null
  // capabilities: the schema tree then offers SQL labels and "Select Top 50" writes
  // `SELECT * FROM customers LIMIT 50;` against MongoDB. Every other consumer of a
  // managed connection sends `{ connectionId: "seed:<id>" }` and lets the server
  // resolve it (`buildConnectionPayload`); this one must too.
  test("sends connectionId for a managed seed connection rather than the redacted object", async () => {
    const connection = makeConnection({
      id: "seed:mongo-local",
      type: "mongodb",
      host: undefined,
      port: undefined,
      database: undefined,
      managed: true,
      seedId: "mongo-local",
    });
    const fetchMock = mockGlobalFetch({
      "/api/db/provider-meta": { ok: true, status: 200, json: mockMetadata },
    });

    const { result } = renderHook(() => useProviderMetadata(connection));

    await waitFor(() => {
      expect(result.current.metadata).not.toBeNull();
    });

    const [, options] = fetchMock.mock.calls[0];
    const body = JSON.parse(options?.body as string);
    expect(body.connectionId).toBe("seed:mongo-local");
    expect(body.connection).toBeUndefined();
  });

  test("sends the connection object for a user connection", async () => {
    const connection = makeConnection();
    const fetchMock = mockGlobalFetch({
      "/api/db/provider-meta": { ok: true, status: 200, json: mockMetadata },
    });

    const { result } = renderHook(() => useProviderMetadata(connection));

    await waitFor(() => {
      expect(result.current.metadata).not.toBeNull();
    });

    const [, options] = fetchMock.mock.calls[0];
    const body = JSON.parse(options?.body as string);
    expect(body.connection?.id).toBe("conn-1");
    expect(body.connectionId).toBeUndefined();
  });
});

// =============================================================================
// A failed read is a fact the reader is owed (#789)
// =============================================================================
//
// Absence used to be the only thing a failure produced: the hook logged a warning, set the
// metadata to null, and the sidebar renders its pending spinner whenever metadata is absent.
// A reader whose provider-meta read failed then watched "Reading the connection..." for ever,
// with no message and nothing to retry. This epic's rule everywhere else is that a refusal is
// shown in the engine's own words rather than as an absence.
describe("useProviderMetadata reporting a failed read", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    restoreGlobalFetch();
  });

  test("reports the route's own sentence when the read is refused", async () => {
    mockGlobalFetch({
      "/api/db/provider-meta": {
        ok: false,
        status: 502,
        json: { error: "The MySQL server is not reachable from this host" },
      },
    });

    const { result } = renderHook(() => useProviderMetadata(makeConnection()));

    await waitFor(() => {
      expect(result.current.error).not.toBeNull();
    });
    expect(result.current.error).toBe("The MySQL server is not reachable from this host");
    expect(result.current.metadata).toBeNull();
    expect(result.current.isLoading).toBe(false);
  });

  test("falls back to the status when the body names no error", async () => {
    mockGlobalFetch({
      "/api/db/provider-meta": { ok: false, status: 503, json: {} },
    });

    const { result } = renderHook(() => useProviderMetadata(makeConnection()));

    await waitFor(() => {
      expect(result.current.error).not.toBeNull();
    });
    expect(result.current.error).toBe("The connection could not be read (HTTP 503)");
  });

  test("a successful read carries no error", async () => {
    mockGlobalFetch({
      "/api/db/provider-meta": { ok: true, status: 200, json: mockMetadata },
    });

    const { result } = renderHook(() => useProviderMetadata(makeConnection()));

    await waitFor(() => {
      expect(result.current.metadata).not.toBeNull();
    });
    expect(result.current.error).toBeNull();
  });

  test("retry reads the same connection again and clears the error on success", async () => {
    let attempts = 0;
    const fetchMock = mockGlobalFetch({
      "/api/db/provider-meta": () => {
        attempts += 1;
        return attempts === 1
          ? { ok: false, status: 500, json: { error: "Connection refused" } }
          : { ok: true, status: 200, json: mockMetadata };
      },
    });

    const { result } = renderHook(() => useProviderMetadata(makeConnection()));

    await waitFor(() => {
      expect(result.current.error).toBe("Connection refused");
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    act(() => result.current.retry());

    await waitFor(() => {
      expect(result.current.metadata).not.toBeNull();
    });
    expect(result.current.error).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  test("a failure for the connection left behind is not reported under the new one", async () => {
    let releaseFirst: (() => void) | null = null;
    const gate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let calls = 0;

    mockGlobalFetch({
      "/api/db/provider-meta": async () => {
        calls += 1;
        if (calls === 1) {
          await gate;
          return { ok: false, status: 500, json: { error: "Connection refused" } };
        }
        return { ok: true, status: 200, json: mockMetadata };
      },
    });

    const { result, rerender } = renderHook(({ conn }) => useProviderMetadata(conn), {
      initialProps: { conn: makeConnection({ id: "conn-a" }) },
    });

    rerender({ conn: makeConnection({ id: "conn-b" }) });

    await waitFor(() => {
      expect(result.current.metadata).not.toBeNull();
    });

    await act(async () => {
      releaseFirst?.();
      await Promise.resolve();
    });

    expect(result.current.error).toBeNull();
  });
});

describe("useProviderMetadata reading an opened session's run controls", () => {
  afterEach(() => {
    restoreGlobalFetch();
  });

  /** A package engine's body: the declared calls offer cancel, under `runControls`, with `controls` over them. */
  function packageBody(
    runControls: "declared" | "session" | undefined,
    controls: Partial<ProviderMetadata["capabilities"]> = {},
  ): ProviderMetadata & { runControls?: string } {
    return {
      capabilities: { ...mockMetadata.capabilities, supportsQueryCancel: true, ...controls },
      ...(runControls === undefined ? {} : { runControls }),
    };
  }

  /** A fetch that answers each provider-meta post with the next body of `answers`, recording each. */
  function answering(...answers: (() => MockFetchResponse | Promise<MockFetchResponse>)[]) {
    let at = 0;
    return mockGlobalFetch({
      "/api/db/provider-meta": () => {
        const next = answers[Math.min(at, answers.length - 1)] as () => MockFetchResponse;
        at += 1;
        return next();
      },
    });
  }
  const ok = (json: unknown) => () => ({ ok: true, status: 200, json });

  /** The hook over `connection`, once its first read answered. */
  async function heldFor(connection: DatabaseConnection | null) {
    const hook = renderHook(({ conn }) => useProviderMetadata(conn), { initialProps: { conn: connection } });
    if (connection !== null) await waitFor(() => expect(hook.result.current.metadata).not.toBeNull());
    return hook;
  }

  test("a declared answer is read again before a run, and the session's controls are taken", async () => {
    const connection = makeConnection();
    const fetchMock = answering(
      ok(packageBody("declared")),
      ok(packageBody("session", { supportsQueryCancel: false, blocksServerWhileRunning: true })),
    );
    const { result } = await heldFor(connection);
    const labelsBefore = result.current.metadata?.labels;

    await act(async () => {
      await result.current.readRunControls();
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(JSON.parse(fetchMock.mock.calls[1]?.[1]?.body as string)).toEqual(
      JSON.parse(fetchMock.mock.calls[0]?.[1]?.body as string),
    );
    expect(result.current.metadata?.runControls).toBe("session");
    expect(result.current.metadata?.capabilities.supportsQueryCancel).toBe(false);
    expect(result.current.metadata?.capabilities.blocksServerWhileRunning).toBe(true);
    expect(result.current.metadata?.capabilities.queryLanguage).toBe("sql");
    expect(result.current.metadata?.labels).toBe(labelsBefore);

    // Once the session's answer is held, nothing more is sent.
    await act(async () => {
      await result.current.readRunControls();
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  test("a re-read takes the plan the opened session stated, its format or Explain withdrawn", async () => {
    const declared = { supportsExplain: true, explainFormat: "postgres-json" } as const;
    const measuredFetch = answering(
      ok(packageBody("declared", declared)),
      ok(packageBody("session", { supportsExplain: true, explainFormat: "postgres-text" })),
    );
    const measured = await heldFor(makeConnection());
    expect(measured.result.current.metadata?.capabilities.explainFormat).toBe("postgres-json");
    await act(async () => {
      await measured.result.current.readRunControls();
    });
    expect(measuredFetch).toHaveBeenCalledTimes(2);
    expect(measured.result.current.metadata?.capabilities.supportsExplain).toBe(true);
    expect(measured.result.current.metadata?.capabilities.explainFormat).toBe("postgres-text");
    measured.unmount();
    restoreGlobalFetch();

    answering(ok(packageBody("declared", declared)), ok(packageBody("session", { supportsExplain: false })));
    const withdrawn = await heldFor(makeConnection());
    await act(async () => {
      await withdrawn.result.current.readRunControls();
    });
    expect(withdrawn.result.current.metadata?.capabilities.supportsExplain).toBe(false);
    expect(Object.hasOwn(withdrawn.result.current.metadata?.capabilities ?? {}, "explainFormat")).toBe(false);
  });

  test("a re-read that changes neither control keeps the capabilities object, and one that changes nothing keeps the answer", async () => {
    const fetchMock = answering(ok(packageBody("declared")), ok(packageBody("declared")), ok(packageBody("session")));
    const { result } = await heldFor(makeConnection());
    const held = result.current.metadata;
    const readFor = result.current.readRunControls;

    await act(async () => {
      await result.current.readRunControls();
    });
    expect(result.current.metadata).toBe(held);

    await act(async () => {
      await result.current.readRunControls();
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(result.current.metadata?.runControls).toBe("session");
    expect(result.current.metadata?.capabilities).toBe(held?.capabilities);
    expect(result.current.readRunControls).toBe(readFor);
  });

  test("nothing is sent for a session's answer, a body with no source, or no connection", async () => {
    for (const body of [packageBody("session"), packageBody(undefined)]) {
      const fetchMock = answering(ok(body));
      // oxlint-disable-next-line no-await-in-loop -- one hook at a time, each on its own fetch.
      const { result, unmount } = await heldFor(makeConnection());
      // oxlint-disable-next-line no-await-in-loop -- as above.
      await act(async () => {
        await result.current.readRunControls();
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      unmount();
    }
    const fetchMock = answering(ok(packageBody("declared")));
    const { result } = await heldFor(null);
    await act(async () => {
      await result.current.readRunControls();
    });
    expect(fetchMock).toHaveBeenCalledTimes(0);
  });

  test("a failed re-read keeps the held answer, sets no error, and the next call reads again", async () => {
    const fetchMock = answering(
      ok(packageBody("declared")),
      () => ({ ok: false, status: 500, json: { error: "Connection refused" } }),
      () => Promise.reject(new TypeError("Failed to fetch")),
      ok(packageBody("session", { supportsQueryCancel: false })),
    );
    const { result } = await heldFor(makeConnection());
    const held = result.current.metadata;

    for (let attempt = 0; attempt < 2; attempt += 1) {
      // oxlint-disable-next-line no-await-in-loop -- each read after the one before.
      await act(async () => {
        await result.current.readRunControls();
      });
      expect(result.current.metadata).toBe(held);
      expect(result.current.error).toBeNull();
    }

    await act(async () => {
      await result.current.readRunControls();
    });
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(result.current.metadata?.capabilities.supportsQueryCancel).toBe(false);
  });

  test("an answer for a connection left behind changes nothing", async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fetchMock = answering(
      ok(packageBody("declared")),
      async () => {
        await held;
        return { ok: true, status: 200, json: packageBody("session", { supportsQueryCancel: false }) };
      },
      ok(packageBody("declared")),
    );
    const { result, rerender } = await heldFor(makeConnection({ id: "conn-a" }));

    let reading!: Promise<void>;
    act(() => {
      reading = result.current.readRunControls();
    });
    rerender({ conn: makeConnection({ id: "conn-b" }) });
    await waitFor(() => expect(result.current.metadata).not.toBeNull());
    await act(async () => {
      release();
      await reading;
    });

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(result.current.metadata?.runControls).toBe("declared");
    expect(result.current.metadata?.capabilities.supportsQueryCancel).toBe(true);
  });

  test("two calls while a re-read is in flight share one request", async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fetchMock = answering(ok(packageBody("declared")), async () => {
      await held;
      return { ok: true, status: 200, json: packageBody("session") };
    });
    const { result } = await heldFor(makeConnection());

    let first!: Promise<void>;
    let second!: Promise<void>;
    act(() => {
      first = result.current.readRunControls();
      second = result.current.readRunControls();
    });
    expect(second).toBe(first);
    await act(async () => {
      release();
      await first;
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.current.metadata?.runControls).toBe("session");
  });
});
