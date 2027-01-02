import "../setup-dom";

import { describe, test, expect, mock, spyOn, beforeEach, afterEach } from "bun:test";
import { renderHook, waitFor, act, cleanup } from "@testing-library/react";
import { type MockFetchResponse, mockGlobalFetch, restoreGlobalFetch } from "../helpers/mock-fetch";
import { useEffect } from "react";

// ── Mock storage module ─────────────────────────────────────────────────────

const mockStorage = {
  getConnections: mock(() => [{ id: "c1" }]),
  getHistory: mock(() => []),
  getSavedQueries: mock(() => []),
  getSchemaSnapshots: mock(() => []),
  getSavedCharts: mock(() => []),
  getActiveConnectionId: mock((): string | null => null),
  getAuditLog: mock(() => []),
  getThresholdConfig: mock(() => []),
  getDismissedSeeds: mock(() => ["seed-1"]),
  getFavoriteConnectionIds: mock(() => ["fav-1"]),
  getConnectionOrder: mock(() => ["c1"]),
  getConnectionGroups: mock(() => [{ id: "g1", name: "Prod", collapsed: false, connectionIds: ["c1"] }]),
};

const ALL_COLLECTIONS = [
  "connections",
  "history",
  "saved_queries",
  "schema_snapshots",
  "saved_charts",
  "active_connection_id",
  "audit_log",
  "threshold_config",
  "dismissed_seeds",
  "favorite_connections",
  "connection_order",
  "connection_groups",
];

mock.module("@/lib/storage", () => ({
  storage: mockStorage,
  STORAGE_COLLECTIONS: ALL_COLLECTIONS,
}));

import {
  type StorageFlushResult,
  type StorageHold,
  type StorageSyncState,
  useStorageSync,
} from "@/hooks/use-storage-sync";
import { storageHoldSentence } from "@/lib/storage/hold-sentences";
import { releaseAccountWorkspace } from "@/lib/storage/sign-out";
import { workspaceTabsKey } from "@/lib/storage/local-storage";
import { holdWorkspaceOwner } from "@/lib/config/base-path";
import { createErrorResponse } from "@/lib/api/errors";
import { logger } from "@/lib/logger";
import {
  type RefusedConnection,
  STORED_CONNECTIONS_UNREADABLE_SENTENCE,
  StoredConnectionsUnreadable,
} from "@/lib/storage/types";
import { decryptConnections, encryptConnections, type StoredFieldClassesOf } from "@/lib/storage/connection-secrets";
import { resetStorageEncryptionKey } from "@/lib/storage/encryption";
import { WorkspaceOwnerGate } from "@/components/auth/WorkspaceOwnerGate";

// ── Helpers ─────────────────────────────────────────────────────────────────

/** Mounts the hook as the page does: inside the gate that reads the storage mode and claims the copy first. */
const renderSync = () => renderHook(() => useStorageSync(), { wrapper: WorkspaceOwnerGate });

const USERNAME = "user@libredb.org";

/** What the hook shows for a store failure (5xx) and for a push that got no answer. */
const STORE_FAILURE_MESSAGE = "The storage server could not save the change. It is retried.";
const UNREACHABLE_MESSAGE = "The storage server could not be reached. The change is retried.";
/** Makes the browser copy one that has already pulled the account's server rows, as an earlier load left it. */
function heldCopy() {
  localStorage.setItem("libredb_workspace_owner", USERNAME);
  localStorage.setItem("libredb_server_migrated", "2026-12-01");
  localStorage.setItem("libredb_server_rows_held", USERNAME);
}

/**
 * GET /api/auth/me for the signed-in account, whose earlier rows do not wait for a decision; every server-mode route
 * map carries both. tests/isolated/use-storage-sync-owner.test.ts covers rows that wait.
 */
const SIGNED_IN = {
  "/api/auth/me": { ok: true, status: 200, json: { authenticated: true, user: { username: USERNAME, role: "user" } } },
  "/api/storage/owner": { ok: true, status: 200, json: { state: "ready", claims: [] } },
};

function setupLocalMode() {
  return mockGlobalFetch({
    "/api/storage/config": { ok: true, status: 200, json: { provider: "local", serverMode: false } },
  });
}

function setupServerMode(extraRoutes: Record<string, unknown> = {}) {
  return mockGlobalFetch({
    "/api/storage/config": { ok: true, status: 200, json: { provider: "postgres", serverMode: true } },
    ...SIGNED_IN,
    "/api/storage": { ok: true, status: 200, json: { connections: [{ id: "server-c1" }] } },
    ...extraRoutes,
  });
}

type FetchMock = ReturnType<typeof mockGlobalFetch>;

function calledPaths(fetchMock: FetchMock): string[] {
  return (fetchMock.mock.calls as unknown[][]).map((c) => {
    const url = typeof c[0] === "string" ? c[0] : "";
    return new URL(url, "http://localhost:3000").pathname;
  });
}

// ── Tests ───────────────────────────────────────────────────────────────────

describe("useStorageSync", () => {
  beforeEach(() => {
    localStorage.clear();
    Object.values(mockStorage).forEach((fn) => fn.mockClear());
  });

  afterEach(() => {
    restoreGlobalFetch();
    cleanup();
    holdWorkspaceOwner(null);
  });

  // ── Mode discovery ──────────────────────────────────────────────────────

  describe("mode discovery", () => {
    test("starts with isServerMode=false", async () => {
      setupLocalMode();
      const { result } = renderSync();
      await waitFor(() => expect(result.current).not.toBeNull());
      expect(result.current.isServerMode).toBe(false);
    });

    test("stays in local mode when config returns serverMode=false", async () => {
      setupLocalMode();
      const { result } = renderSync();

      // Wait for config fetch to resolve
      await waitFor(() => {
        expect(result.current.isSyncing).toBe(false);
      });

      expect(result.current.isServerMode).toBe(false);
    });

    test("switches to server mode when config returns serverMode=true", async () => {
      setupServerMode();
      localStorage.setItem("libredb_server_migrated", "true");

      const { result } = renderSync();

      await waitFor(() => {
        expect(result.current.isServerMode).toBe(true);
      });
    });
  });

  // ── One storage mode read for the page (#3780) ──────────────────────────

  describe("the storage mode is read once, by the page's gate", () => {
    const OWNER_HEADER = "x-libredb-workspace-owner";
    const QUOTA_MESSAGE = "The quota has been exceeded.";
    const PENDING = {
      state: "pending",
      claims: [{ legacyKey: USERNAME, state: "pending", offeredAt: "2026-12-16T09:00:00.000Z", decidedAt: null }],
    };
    /** The storage requests sent, `METHOD /path`, with ` [owner]` when the request named the workspace owner. */
    let requests: string[];
    /** How GET /api/storage/config answers a request; the default says server mode. */
    let configAnswer: (req: Request) => MockFetchResponse;
    /** How GET /api/storage/owner answers; the default says the account's storage is ready. */
    let ownerAnswer: () => MockFetchResponse | Promise<MockFetchResponse>;
    const originalSetItem = localStorage.setItem;
    const originalReload = window.location.reload;
    let reload: ReturnType<typeof mock>;

    async function answer(req: Request): Promise<MockFetchResponse> {
      const { pathname } = new URL(req.url);
      requests.push(`${req.method} ${pathname}${req.headers.get(OWNER_HEADER) === null ? "" : " [owner]"}`);
      if (pathname === "/api/storage/config") return configAnswer(req);
      if (pathname === "/api/auth/me") return { json: { user: { username: USERNAME, role: "user" } } };
      if (pathname === "/api/storage/owner") return ownerAnswer();
      if (pathname === "/api/storage") return { json: {} };
      return { json: { ok: true } };
    }

    const SERVER_MODE_ANSWER = { json: { provider: "postgres", serverMode: true } };
    const storageRequests = () => requests.filter((line) => !line.startsWith("GET /api/auth/me"));
    const configReads = () => requests.filter((line) => line.startsWith("GET /api/storage/config"));
    const puts = () => requests.filter((line) => line.startsWith("PUT /api/storage/connections"));
    const change = (collection: string) =>
      act(() => {
        window.dispatchEvent(new CustomEvent("libredb-storage-change", { detail: { collection } }));
      });
    const pastDebounce = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 700)));
    const unsaved = () => JSON.parse(localStorage.getItem("libredb_unsaved_collections") ?? "null") as unknown;

    /** A browser that refuses to write `refused`, as one whose storage quota is spent does. */
    function refuseWrites(refused: string) {
      localStorage.setItem = (key: string, value: string) => {
        if (key === refused) throw new DOMException(QUOTA_MESSAGE, "QuotaExceededError");
        originalSetItem.call(localStorage, key, value);
      };
    }

    /** A copy this account already used in server mode. */
    function boundCopy() {
      heldCopy();
      localStorage.setItem("libredb_connections", JSON.stringify([{ id: "c1" }]));
    }

    beforeEach(() => {
      requests = [];
      configAnswer = () => SERVER_MODE_ANSWER;
      ownerAnswer = () => ({ json: { state: "ready", claims: [] } });
      reload = mock(() => {});
      Object.defineProperty(window.location, "reload", { value: reload, configurable: true });
      mockGlobalFetch({ "/api/": answer });
    });

    afterEach(() => {
      localStorage.setItem = originalSetItem;
      Object.defineProperty(window.location, "reload", { value: originalReload, configurable: true });
    });

    test.each([
      ["answers an error", (): MockFetchResponse => ({ status: 500, json: { error: "down" } })],
      [
        "is not answered",
        (): MockFetchResponse => {
          throw new Error("connection reset");
        },
      ],
    ])(
      "the editor asks for the storage mode once, so a request that names the owner and %s cannot fail it",
      async (_what, failure) => {
        boundCopy();
        configAnswer = (req) => (req.headers.get(OWNER_HEADER) === null ? SERVER_MODE_ANSWER : failure());

        const { result } = renderSync();
        await waitFor(() => expect(result.current?.isReady).toBe(true));
        expect(result.current.isServerMode).toBe(true);
        expect(result.current.hold).toBeNull();

        change("connections");
        await waitFor(() => expect(puts()).toHaveLength(1));
        expect(configReads()).toEqual(["GET /api/storage/config"]);
      },
    );

    test.each([
      ["answers an error", (): MockFetchResponse => ({ status: 500, json: { error: "down" } })],
      [
        "is not answered",
        (): MockFetchResponse => {
          throw new Error("connection reset");
        },
      ],
    ])(
      "a copy bound to a server account is not opened while the storage mode %s, and its record is pushed once it is read",
      async (_what, failure) => {
        boundCopy();
        localStorage.setItem("libredb_unsaved_collections", JSON.stringify(["connections", "connections:"]));
        configAnswer = failure;

        const first = renderSync();
        await waitFor(() => expect(document.querySelector('[role="alert"]')).not.toBeNull());
        await act(async () => await new Promise((resolve) => setTimeout(resolve, 300)));

        expect(first.result.current).toBeNull();
        expect(localStorage.getItem("libredb_connections")).toBe(JSON.stringify([{ id: "c1" }]));
        expect(unsaved()).toEqual(["connections", "connections:"]);
        expect(requests).toEqual(["GET /api/storage/config"]);

        cleanup();
        holdWorkspaceOwner(null);
        requests = [];
        configAnswer = () => SERVER_MODE_ANSWER;
        const again = renderSync();
        await waitFor(() => expect(again.result.current?.isReady).toBe(true));
        expect(storageRequests()).toEqual([
          "GET /api/storage/config",
          "GET /api/storage/owner [owner]",
          "PUT /api/storage/connections [owner]",
          "GET /api/storage [owner]",
        ]);
      },
    );

    test("a change made as the editor mounts is recorded, and pushed once the owner answers", async () => {
      boundCopy();
      let answerOwner: () => void = () => {};
      ownerAnswer = () =>
        new Promise((resolve) => {
          answerOwner = () => resolve({ json: { state: "ready", claims: [] } });
        });

      const { result } = renderHook(
        () => {
          const sync = useStorageSync();
          useEffect(() => {
            window.dispatchEvent(new CustomEvent("libredb-storage-change", { detail: { collection: "connections" } }));
          }, []);
          return sync;
        },
        { wrapper: WorkspaceOwnerGate },
      );
      await waitFor(() => expect(requests).toContain("GET /api/storage/owner [owner]"));

      expect(unsaved()).toEqual(["connections", "connections:"]);
      expect(puts()).toEqual([]);

      await act(async () => answerOwner());
      await waitFor(() => expect(result.current.isReady).toBe(true));
      expect(puts()).toHaveLength(1);
      expect(unsaved()).toBeNull();
    });

    test("a browser that cannot record a waiting account's hold says the copy could not be opened and sends nothing", async () => {
      boundCopy();
      ownerAnswer = () => ({ json: PENDING });
      refuseWrites("libredb_owner_hold");

      const { result } = renderSync();
      await waitFor(() => expect(result.current?.isReady).toBe(true));

      const failed = { reason: "failed", error: QUOTA_MESSAGE, storageFull: true } as const;
      expect(result.current.hold).toEqual(failed);
      expect(result.current.syncError).toBeNull();
      let flushed: StorageFlushResult | undefined;
      await act(async () => {
        flushed = await result.current.flush();
      });
      expect(flushed).toEqual({ ok: false, error: storageHoldSentence(failed) });

      change("connections");
      await pastDebounce();
      expect(storageRequests()).toEqual(["GET /api/storage/config", "GET /api/storage/owner [owner]"]);
    });

    test("Reload is the way out of a copy that could not be opened", async () => {
      boundCopy();
      ownerAnswer = () => ({ json: PENDING });
      refuseWrites("libredb_owner_hold");
      const { result } = renderSync();
      await waitFor(() => expect(result.current?.hold?.reason).toBe("failed"));
      const before = requests.length;

      await act(async () => {
        await result.current.checkHold();
      });

      expect(reload).toHaveBeenCalledTimes(1);
      expect(requests).toHaveLength(before);
    });

    // The last is the final write of the first pull: the rows are in the copy, and no room is left to say so.
    test.each(["libredb_server_migrated", "libredb_server_rows_held"])(
      "a start that fails to write %s sends nothing afterwards",
      async (key) => {
        refuseWrites(key);

        const { result } = renderSync();
        await waitFor(() => expect(result.current?.isReady).toBe(true));
        expect(result.current.hold).toEqual({ reason: "failed", error: QUOTA_MESSAGE, storageFull: true });

        change("connections");
        await pastDebounce();

        expect(puts()).toEqual([]);
        expect(unsaved()).toEqual(["connections", "connections:"]);
      },
    );

    test("an ask that fails while it opens the copy ends in the same notice", async () => {
      boundCopy();
      localStorage.setItem("libredb_unsaved_collections", JSON.stringify(["connections", "connections:"]));
      let ownerReads = 0;
      ownerAnswer = () =>
        ownerReads++ === 0 ? { status: 503, json: { error: "down" } } : { json: { state: "ready", claims: [] } };

      const { result } = renderSync();
      await waitFor(() => expect(result.current?.hold?.reason).toBe("unread"));
      refuseWrites("libredb_unsaved_collections");
      await waitFor(
        () => expect(result.current.hold).toEqual({ reason: "failed", error: QUOTA_MESSAGE, storageFull: true }),
        {
          timeout: 4000,
        },
      );
      const before = requests.length;
      await act(async () => await new Promise((resolve) => setTimeout(resolve, 1500)));

      expect(requests).toHaveLength(before);
    });

    test.each([
      ["QuotaExceededError", true],
      ["NS_ERROR_DOM_QUOTA_REACHED", true],
      ["SecurityError", false],
    ])(
      "a step that fails with %s gives the browser's message, and says whether the storage is full",
      async (name, storageFull) => {
        localStorage.setItem = (key: string, value: string) => {
          if (key === "libredb_server_migrated") throw new DOMException("Refused.", name);
          originalSetItem.call(localStorage, key, value);
        };

        const { result } = renderSync();
        await waitFor(() => expect(result.current?.hold).toEqual({ reason: "failed", error: "Refused.", storageFull }));
      },
    );

    test("a sign-out from a copy that could not be opened keeps the changes for this account", async () => {
      refuseWrites("libredb_server_migrated");
      const { result } = renderSync();
      await waitFor(() => expect(result.current?.hold?.reason).toBe("failed"));
      localStorage.setItem("libredb_connections", JSON.stringify([{ id: "added" }]));
      change("connections");

      let signedOut: Awaited<ReturnType<typeof releaseAccountWorkspace>> | undefined;
      await act(async () => {
        signedOut = await releaseAccountWorkspace(async () => new Response("{}", { status: 200 }));
      });

      expect(signedOut?.changesKept).toBe(true);
      expect(localStorage.getItem("libredb_connections")).toBe(JSON.stringify([{ id: "added" }]));
      expect(unsaved()).toEqual(["connections", "connections:"]);
      expect(puts()).toEqual([]);
    });
  });

  // ── First pull ──────────────────────────────────────────────────────────

  describe("first pull of a copy that has not held the server's rows", () => {
    /** One entry of each collection, as local mode leaves it in the browser. */
    const LOCAL_MODE_DATA: Record<string, unknown> = {
      connections: [{ id: "c1" }],
      history: [{ id: "h1", executedAt: "2026-12-01T00:00:00.000Z" }],
      saved_queries: [{ id: "q1" }],
      schema_snapshots: [{ id: "s1" }],
      saved_charts: [{ id: "chart1" }],
      audit_log: [{ id: "a1" }],
      threshold_config: [{ metric: "m" }],
      dismissed_seeds: ["seed-1"],
      favorite_connections: ["fav-1"],
      connection_order: ["c1"],
      connection_groups: [{ id: "g1", name: "Prod", collapsed: false, connectionIds: ["c1"] }],
    };
    const storageCalls = (fetchMock: FetchMock) =>
      calledPaths(fetchMock).filter((path) => path.startsWith("/api/storage") && path !== "/api/storage/config");

    test("local-mode data is sent after the pull, joined with the server's rows", async () => {
      localStorage.setItem("libredb_connections", JSON.stringify([{ id: "test", name: "Test DB" }]));
      const fetchMock = setupServerMode();

      const { result } = renderSync();
      await waitFor(() => expect(result.current?.isReady).toBe(true));

      expect(storageCalls(fetchMock)).toEqual(["/api/storage/owner", "/api/storage", "/api/storage/connections"]);
      expect(JSON.parse(localStorage.getItem("libredb_connections")!)).toEqual([
        { id: "server-c1" },
        { id: "test", name: "Test DB" },
      ]);
      expect(localStorage.getItem("libredb_server_migrated")).not.toBeNull();
    });

    test.each([
      ["a fresh browser", null],
      ["a browser a sign-out cleared", "2026-01-01"],
    ])("%s only pulls", async (_what, migrated) => {
      if (migrated !== null) localStorage.setItem("libredb_server_migrated", migrated);
      const fetchMock = setupServerMode();

      const { result } = renderSync();
      await waitFor(() => expect(result.current?.isReady).toBe(true));

      expect(storageCalls(fetchMock)).toEqual(["/api/storage/owner", "/api/storage"]);
      expect(localStorage.getItem("libredb_server_migrated")).not.toBeNull();
    });

    test("a first pull that gets no answer leaves local-mode data to be sent at the next load", async () => {
      localStorage.setItem("libredb_connections", JSON.stringify([{ id: "test" }]));
      setupServerMode({
        "/api/storage": () => {
          throw new Error("pull down");
        },
      });
      const first = renderSync();
      await waitFor(() => expect(first.result.current?.isReady).toBe(true));
      expect(localStorage.getItem("libredb_server_migrated")).toBeNull();
      expect(first.result.current.isServerMode).toBe(true);

      cleanup();
      holdWorkspaceOwner(null);
      const fetchMock = setupServerMode();
      const second = renderSync();
      await waitFor(() => expect(second.result.current?.isReady).toBe(true));
      expect(storageCalls(fetchMock)).toContain("/api/storage/connections");
    });

    test("every collection is read through the storage facade and sent to a server that holds none", async () => {
      for (const [collection, value] of Object.entries(LOCAL_MODE_DATA)) {
        localStorage.setItem(`libredb_${collection}`, JSON.stringify(value));
      }
      localStorage.setItem("libredb_active_connection_id", "c1");
      const fetchMock = setupServerMode({ "/api/storage": { ok: true, status: 200, json: {} } });

      const { result } = renderSync();
      await waitFor(() => expect(result.current?.isReady).toBe(true));

      expect(storageCalls(fetchMock).slice(2).sort()).toEqual(ALL_COLLECTIONS.map((c) => `/api/storage/${c}`).sort());
      for (const getter of Object.values(mockStorage)) expect(getter).toHaveBeenCalled();
    });
  });

  // ── Pull from server ──────────────────────────────────────────────────

  describe("pull from server", () => {
    test("pulls data from server on mount in server mode", async () => {
      localStorage.setItem("libredb_server_migrated", "true");
      const fetchMock = setupServerMode();

      const { result } = renderSync();

      await waitFor(() => {
        expect(result.current.isServerMode).toBe(true);
      });

      // /api/storage was called for pull
      const calls = (fetchMock.mock.calls as unknown[][]).map((c) => {
        const url = typeof c[0] === "string" ? c[0] : "";
        return new URL(url, "http://localhost:3000").pathname;
      });
      expect(calls).toContain("/api/storage");
    });

    test("writes server data to localStorage on pull", async () => {
      localStorage.setItem("libredb_server_migrated", "true");
      setupServerMode();

      const { result } = renderSync();

      await waitFor(() => {
        expect(result.current.lastSyncedAt).not.toBeNull();
      });

      // Server returned connections: [{ id: 'server-c1' }]
      const stored = localStorage.getItem("libredb_connections");
      expect(stored).not.toBeNull();
      expect(JSON.parse(stored!)).toEqual([{ id: "server-c1" }]);
    });

    test("sets syncError on pull failure", async () => {
      localStorage.setItem("libredb_server_migrated", "true");
      mockGlobalFetch({
        "/api/storage/config": { ok: true, status: 200, json: { provider: "postgres", serverMode: true } },
        ...SIGNED_IN,
        "/api/storage": { ok: false, status: 500, json: { error: "DB error" } },
      });

      const { result } = renderSync();

      await waitFor(() => {
        expect(result.current.isServerMode).toBe(true);
      });

      // Pull failed but no syncError for non-ok response (graceful degradation)
      // The hook just returns early without setting error for non-ok
      expect(result.current.isSyncing).toBe(false);
    });

    test("sets syncError when pull fetch throws", async () => {
      heldCopy();
      mockGlobalFetch({
        "/api/storage/config": { ok: true, status: 200, json: { provider: "postgres", serverMode: true } },
        ...SIGNED_IN,
        "/api/storage": () => {
          throw new Error("pull down");
        },
      });

      const { result } = renderSync();

      await waitFor(() => {
        expect(result.current.syncError).not.toBeNull();
      });

      expect(result.current.isSyncing).toBe(false);
    });

    test("writes string active_connection_id to localStorage on pull", async () => {
      localStorage.setItem("libredb_server_migrated", "true");
      setupServerMode({
        "/api/storage": { ok: true, status: 200, json: { active_connection_id: "conn-1" } },
      });

      const { result } = renderSync();

      await waitFor(() => {
        expect(result.current.lastSyncedAt).not.toBeNull();
      });

      expect(localStorage.getItem("libredb_active_connection_id")).toBe("conn-1");
    });

    test("writes favorite_connections to localStorage on pull", async () => {
      localStorage.setItem("libredb_server_migrated", "true");
      setupServerMode({
        "/api/storage": { ok: true, status: 200, json: { favorite_connections: ["fav-1", "fav-2"] } },
      });

      const { result } = renderSync();

      await waitFor(() => {
        expect(result.current.lastSyncedAt).not.toBeNull();
      });

      const stored = localStorage.getItem("libredb_favorite_connections");
      expect(stored).not.toBeNull();
      expect(JSON.parse(stored!)).toEqual(["fav-1", "fav-2"]);
    });

    test("writes connection_order to localStorage on pull", async () => {
      localStorage.setItem("libredb_server_migrated", "true");
      setupServerMode({
        "/api/storage": { ok: true, status: 200, json: { connection_order: ["c2", "c1"] } },
      });

      const { result } = renderSync();

      await waitFor(() => {
        expect(result.current.lastSyncedAt).not.toBeNull();
      });

      const stored = localStorage.getItem("libredb_connection_order");
      expect(stored).not.toBeNull();
      expect(JSON.parse(stored!)).toEqual(["c2", "c1"]);
    });

    test("writes connection_groups to localStorage on pull", async () => {
      localStorage.setItem("libredb_server_migrated", "true");
      const groups = [{ id: "g1", name: "Prod", collapsed: true, connectionIds: ["c1"] }];
      setupServerMode({
        "/api/storage": { ok: true, status: 200, json: { connection_groups: groups } },
      });

      const { result } = renderSync();

      await waitFor(() => {
        expect(result.current.lastSyncedAt).not.toBeNull();
      });

      const stored = localStorage.getItem("libredb_connection_groups");
      expect(stored).not.toBeNull();
      expect(JSON.parse(stored!)).toEqual(groups);
    });

    test("stops writing once another tab hands the copy to a different account mid-pull", async () => {
      const write = localStorage.setItem.bind(localStorage);
      // Another tab's claim lands between two of this pull's writes.
      const setItem = spyOn(localStorage, "setItem").mockImplementation((key: string, value: string) => {
        write(key, value);
        if (key === "libredb_connections") write("libredb_workspace_owner", "admin@libredb.org");
      });
      try {
        setupServerMode({
          "/api/storage": {
            ok: true,
            status: 200,
            json: { connections: [{ id: "server-c1" }], history: [{ id: "server-h1" }] },
          },
        });

        const { result } = renderSync();
        await waitFor(() => {
          expect(result.current.isReady).toBe(true);
        });
      } finally {
        setItem.mockRestore();
      }

      expect(localStorage.getItem("libredb_connections")).toBe(JSON.stringify([{ id: "server-c1" }]));
      expect(localStorage.getItem("libredb_history")).toBeNull();
      expect(localStorage.getItem("libredb_workspace_owner")).toBe("admin@libredb.org");
    });

    test("removes active_connection_id from localStorage when server returns null", async () => {
      localStorage.setItem("libredb_server_migrated", "true");
      localStorage.setItem("libredb_active_connection_id", "stale");
      setupServerMode({
        "/api/storage": { ok: true, status: 200, json: { active_connection_id: null } },
      });

      const { result } = renderSync();

      await waitFor(() => {
        expect(result.current.lastSyncedAt).not.toBeNull();
      });

      expect(localStorage.getItem("libredb_active_connection_id")).toBeNull();
    });
  });

  // ── Push to server (debounced) ────────────────────────────────────────

  describe("push to server", () => {
    test("pushes collection to server on storage-change event", async () => {
      localStorage.setItem("libredb_server_migrated", "true");
      const fetchMock = mockGlobalFetch({
        "/api/storage/config": { ok: true, status: 200, json: { provider: "postgres", serverMode: true } },
        ...SIGNED_IN,
        "/api/storage": { ok: true, status: 200, json: {} },
        "/api/storage/connections": { ok: true, status: 200, json: { ok: true } },
      });

      const { result } = renderSync();

      await waitFor(() => {
        expect(result.current.isServerMode).toBe(true);
      });

      // Dispatch storage change event
      act(() => {
        window.dispatchEvent(
          new CustomEvent("libredb-storage-change", {
            detail: { collection: "connections", data: [{ id: "c1" }] },
          }),
        );
      });

      // Wait for debounce (500ms) + push
      await waitFor(
        () => {
          const calls = (fetchMock.mock.calls as unknown[][]).map((c) => {
            const url = typeof c[0] === "string" ? c[0] : "";
            return new URL(url, "http://localhost:3000").pathname;
          });
          return calls.includes("/api/storage/connections");
        },
        { timeout: 2000 },
      );
    });

    /**
     * A push is the ONLY thing that moves a local mutation to the server. Dropping
     * a failed one means the write survives in localStorage and nowhere else —
     * silently, until the user happens to touch that same collection again. The
     * queue must therefore outlive the failure.
     */
    test("retries a collection whose push failed instead of dropping it", async () => {
      localStorage.setItem("libredb_server_migrated", "true");
      let attempts = 0;
      const fetchMock = mockGlobalFetch({
        "/api/storage/config": { ok: true, status: 200, json: { provider: "postgres", serverMode: true } },
        ...SIGNED_IN,
        "/api/storage/connections": () => {
          attempts += 1;
          return attempts === 1
            ? { ok: false, status: 500, json: { error: "Write failed" } }
            : { ok: true, status: 200, json: { ok: true } };
        },
        "/api/storage": { ok: true, status: 200, json: {} },
      });

      const { result } = renderSync();
      await waitFor(() => {
        expect(result.current.isServerMode).toBe(true);
      });

      act(() => {
        window.dispatchEvent(new CustomEvent("libredb-storage-change", { detail: { collection: "connections" } }));
      });

      await waitFor(
        () => {
          expect(result.current.syncError).not.toBeNull();
        },
        { timeout: 3000 },
      );

      // No further mutation is dispatched: the retry has to come from the hook.
      await waitFor(
        () => {
          expect(attempts).toBeGreaterThanOrEqual(2);
        },
        { timeout: 5000 },
      );
      await waitFor(
        () => {
          expect(result.current.syncError).toBeNull();
        },
        { timeout: 3000 },
      );
      expect(calledPaths(fetchMock).filter((p) => p === "/api/storage/connections").length).toBeGreaterThanOrEqual(2);
    });

    test("stops retrying once the push lands", async () => {
      localStorage.setItem("libredb_server_migrated", "true");
      let attempts = 0;
      mockGlobalFetch({
        "/api/storage/config": { ok: true, status: 200, json: { provider: "postgres", serverMode: true } },
        ...SIGNED_IN,
        "/api/storage/connections": () => {
          attempts += 1;
          return { ok: true, status: 200, json: { ok: true } };
        },
        "/api/storage": { ok: true, status: 200, json: {} },
      });

      const { result } = renderSync();
      await waitFor(() => {
        expect(result.current.isServerMode).toBe(true);
      });

      act(() => {
        window.dispatchEvent(new CustomEvent("libredb-storage-change", { detail: { collection: "connections" } }));
      });

      await waitFor(
        () => {
          expect(attempts).toBe(1);
        },
        { timeout: 3000 },
      );

      // A successful push empties the queue: nothing schedules a second attempt.
      await act(async () => await new Promise((r) => setTimeout(r, 1600)));
      expect(attempts).toBe(1);
    });

    /**
     * The retry timer and the debounce timer are different clocks.
     *
     * A push takes as long as the network does, and the user keeps working while
     * it is in flight, so when a failure comes back, the debounce slot usually
     * holds a fresh timer for an edit that has nothing to do with it. Sharing one
     * ref meant the retry replaced that timer with its own backoff, and a single
     * failed push held a later, healthy write off the server for as long as the
     * backoff ran.
     *
     * The tell is WHEN that write lands. On its own debounce it goes out ~500ms
     * after the edit; hostage to the backoff it cannot go out before the first
     * retry step, which is a full second after the failure.
     *
     * HOW THAT IS WATCHED, and it is not the wall clock. This used to read
     * `historyAt - editedAt < 800`, two `Date.now()` samples and a budget, which
     * says "the machine got from here to there in under 800ms" and not "the write
     * kept its own debounce": a loaded box that spends 900ms of that window
     * descheduled reports a hook defect that is not there. The reference is now a
     * TIMER this test arms itself, due at 800ms, between the 500ms debounce and
     * the 1000ms first retry step, and the question is only which of the two fired
     * first. Timers fire in deadline order however slow the machine is, so a stall
     * delays both and can never swap them, and the fetch double records the answer
     * synchronously inside the flush the debounce fired, so nothing interleaves.
     *
     * The wait on the reference timer afterwards is the control. Without it,
     * `false` would also be the reading when the timer never ran at all.
     *
     * MEASURED, AND ONE OBVIOUS REFERENCE IS THE WRONG ONE. Comparing the history
     * write against the connections RETRY does not discriminate: the failed
     * collection is requeued, so the debounce flush at +500ms carries connections
     * too and IS connections attempt 2. Both landed at +500ms. Moving this
     * deadline to 200ms makes the test fail with the edit landing at +501ms, which
     * is what proves the 800ms reading is a measurement rather than a formality.
     */
    test("a failed push does not swallow a later edit's debounce", async () => {
      localStorage.setItem("libredb_server_migrated", "true");
      let connectionsAttempts = 0;
      /**
       * True when the history write went out before the reference timer, null until it goes out.
       *
       * Held on an object rather than in a bare `let` so the reads below keep the union: the
       * only assignment is inside the fetch double, and the compiler narrows a `let` that is
       * never assigned in this flow back to `null`, which makes `toBe(true)` a type error
       * rather than a question.
       */
      const race: { historyBeatReference: boolean | null } = { historyBeatReference: null };
      let referencePassed = false;

      mockGlobalFetch({
        "/api/storage/config": { ok: true, status: 200, json: { provider: "postgres", serverMode: true } },
        ...SIGNED_IN,
        "/api/storage/connections": async () => {
          connectionsAttempts += 1;
          // Long enough that the next edit is dispatched while this is in flight,
          // short enough that it fails BEFORE that edit's own debounce fires.
          await new Promise((r) => setTimeout(r, 100));
          return { ok: false, status: 500, json: { error: "Write failed" } };
        },
        "/api/storage/history": () => {
          race.historyBeatReference = !referencePassed;
          return { ok: true, status: 200, json: { ok: true } };
        },
        "/api/storage": { ok: true, status: 200, json: {} },
      });

      const { result } = renderSync();
      await waitFor(() => {
        expect(result.current.isServerMode).toBe(true);
      });

      act(() => {
        window.dispatchEvent(new CustomEvent("libredb-storage-change", { detail: { collection: "connections" } }));
      });
      // The failing push has STARTED but not resolved: this is the window in which
      // the user's next edit arms the debounce the retry used to steal.
      await waitFor(() => {
        expect(connectionsAttempts).toBe(1);
      });
      // Armed with the edit, so the two deadlines start together.
      const reference = setTimeout(() => {
        referencePassed = true;
      }, 800);
      act(() => {
        window.dispatchEvent(new CustomEvent("libredb-storage-change", { detail: { collection: "history" } }));
      });

      await waitFor(
        () => {
          expect(race.historyBeatReference).not.toBeNull();
        },
        { timeout: 5000 },
      );
      // The control: the reference timer really does fire, so `false` above can only
      // mean the write lost the race and never "the timer was never scheduled".
      await waitFor(
        () => {
          expect(referencePassed).toBe(true);
        },
        { timeout: 5000 },
      );
      clearTimeout(reference);

      expect(race.historyBeatReference).toBe(true);
    });

    /**
     * A push in flight when the user navigates away resolves after teardown. Its
     * failure branch used to arm a retry then — a timer no cleanup could reach,
     * on a hook that no longer exists, backing off to one request every 30s for
     * the life of the page.
     */
    test("a push that fails after unmount does not leave a timer running", async () => {
      localStorage.setItem("libredb_server_migrated", "true");
      let attempts = 0;

      mockGlobalFetch({
        "/api/storage/config": { ok: true, status: 200, json: { provider: "postgres", serverMode: true } },
        ...SIGNED_IN,
        "/api/storage/connections": async () => {
          attempts += 1;
          await new Promise((r) => setTimeout(r, 150));
          return { ok: false, status: 500, json: { error: "Write failed" } };
        },
        "/api/storage": { ok: true, status: 200, json: {} },
      });

      const { result, unmount } = renderSync();
      await waitFor(() => {
        expect(result.current.isServerMode).toBe(true);
      });

      act(() => {
        window.dispatchEvent(new CustomEvent("libredb-storage-change", { detail: { collection: "connections" } }));
      });
      await waitFor(() => {
        expect(attempts).toBe(1);
      });

      unmount();

      // Past the first backoff step (1s) with room to spare: a re-armed retry
      // would have fired by now.
      await new Promise((r) => setTimeout(r, 2000));
      expect(attempts).toBe(1);
    });

    test("sets syncError on push failure", async () => {
      localStorage.setItem("libredb_server_migrated", "true");

      // Use a request handler that returns 500 specifically for PUT /connections
      mockGlobalFetch({
        "/api/storage/config": { ok: true, status: 200, json: { provider: "postgres", serverMode: true } },
        ...SIGNED_IN,
        "/api/storage/connections": { ok: false, status: 500, json: { error: "Write failed" } },
        "/api/storage": { ok: true, status: 200, json: {} },
      });

      const { result } = renderSync();

      await waitFor(() => {
        expect(result.current.isServerMode).toBe(true);
      });

      // Ensure isSyncing is done before triggering push
      await waitFor(() => {
        expect(result.current.isSyncing).toBe(false);
      });

      act(() => {
        window.dispatchEvent(
          new CustomEvent("libredb-storage-change", {
            detail: { collection: "connections", data: [{ id: "c1" }] },
          }),
        );
      });

      // Wait for debounce (500ms) + push to complete and set syncError
      await waitFor(
        () => {
          expect(result.current.syncError).not.toBeNull();
        },
        { timeout: 3000 },
      );
    });

    test("does not retry a refused 4xx push until the collection changes again", async () => {
      localStorage.setItem("libredb_server_migrated", "true");
      let attempts = 0;
      let refuse = true;
      mockGlobalFetch({
        "/api/storage/config": { ok: true, status: 200, json: { provider: "postgres", serverMode: true } },
        ...SIGNED_IN,
        "/api/storage/connections": () => {
          attempts += 1;
          return refuse
            ? { ok: false, status: 400, json: { error: "Value cannot be sealed" } }
            : { ok: true, status: 200, json: { ok: true } };
        },
        "/api/storage": { ok: true, status: 200, json: {} },
      });

      const { result } = renderSync();
      await waitFor(() => {
        expect(result.current.isServerMode).toBe(true);
        expect(result.current.isSyncing).toBe(false);
      });

      act(() => {
        window.dispatchEvent(new CustomEvent("libredb-storage-change", { detail: { collection: "connections" } }));
      });
      await waitFor(
        () => {
          expect(result.current.syncError).toBe("Value cannot be sealed");
        },
        { timeout: 3000 },
      );

      await act(async () => await new Promise((r) => setTimeout(r, 1600)));
      expect(attempts).toBe(1);

      refuse = false;
      act(() => {
        window.dispatchEvent(new CustomEvent("libredb-storage-change", { detail: { collection: "connections" } }));
      });
      await waitFor(
        () => {
          expect(attempts).toBe(2);
        },
        { timeout: 3000 },
      );
      await waitFor(() => {
        expect(result.current.syncError).toBeNull();
      });
    });

    test("retries a push that fails on the network and clears syncError when it succeeds", async () => {
      localStorage.setItem("libredb_server_migrated", "true");
      let attempts = 0;
      let fail = true;
      mockGlobalFetch({
        "/api/storage/config": { ok: true, status: 200, json: { provider: "postgres", serverMode: true } },
        ...SIGNED_IN,
        "/api/storage/connections": () => {
          attempts += 1;
          if (fail) throw new Error("Network down");
          return { ok: true, status: 200, json: { ok: true } };
        },
        "/api/storage": { ok: true, status: 200, json: {} },
      });

      const { result } = renderSync();
      await waitFor(() => {
        expect(result.current.isServerMode).toBe(true);
        expect(result.current.isSyncing).toBe(false);
      });

      act(() => {
        window.dispatchEvent(new CustomEvent("libredb-storage-change", { detail: { collection: "connections" } }));
      });
      await waitFor(
        () => {
          expect(result.current.syncError).toBe(UNREACHABLE_MESSAGE);
        },
        { timeout: 3000 },
      );
      expect(attempts).toBe(1);

      fail = false;
      await waitFor(
        () => {
          expect(attempts).toBe(2);
        },
        { timeout: 3000 },
      );
      await waitFor(() => {
        expect(result.current.syncError).toBeNull();
      });
    });

    test("keeps a refused collection's message while another collection syncs", async () => {
      localStorage.setItem("libredb_server_migrated", "true");
      let historyPushes = 0;
      let connectionPushes = 0;
      mockGlobalFetch({
        "/api/storage/config": { ok: true, status: 200, json: { provider: "postgres", serverMode: true } },
        ...SIGNED_IN,
        "/api/storage/connections": () => {
          connectionPushes += 1;
          return { ok: false, status: 400, json: { error: "Value cannot be sealed" } };
        },
        "/api/storage/history": () => {
          historyPushes += 1;
          return { ok: true, status: 200, json: { ok: true } };
        },
        "/api/storage": { ok: true, status: 200, json: {} },
      });

      const { result } = renderSync();
      await waitFor(() => {
        expect(result.current.isServerMode).toBe(true);
        expect(result.current.isSyncing).toBe(false);
      });

      act(() => {
        window.dispatchEvent(new CustomEvent("libredb-storage-change", { detail: { collection: "connections" } }));
      });
      await waitFor(() => {
        expect(result.current.syncError).toBe("Value cannot be sealed");
      });

      act(() => {
        window.dispatchEvent(new CustomEvent("libredb-storage-change", { detail: { collection: "history" } }));
      });
      await waitFor(() => {
        expect(historyPushes).toBe(1);
      });
      expect(result.current.syncError).toBe("Value cannot be sealed");
      // The history push carries only history: the refused collection is not sent again with it.
      await act(async () => await new Promise((r) => setTimeout(r, 1200)));
      expect(connectionPushes).toBe(1);
    });

    test("keeps a refused collection's local edit across a reload, pushes it first and shows the refusal", async () => {
      localStorage.setItem("libredb_server_migrated", "true");
      const order: string[] = [];
      mockGlobalFetch({
        "/api/storage/config": { ok: true, status: 200, json: { provider: "postgres", serverMode: true } },
        ...SIGNED_IN,
        "/api/storage/connections": () => {
          order.push("push");
          return { ok: false, status: 400, json: { error: "Value cannot be sealed" } };
        },
        "/api/storage": () => {
          order.push("pull");
          return { ok: true, status: 200, json: { connections: [{ id: "server-copy" }] } };
        },
      });

      const first = renderSync();
      await waitFor(() => expect(first.result.current.isReady).toBe(true));
      localStorage.setItem("libredb_connections", JSON.stringify([{ id: "local-edit" }]));
      act(() => {
        window.dispatchEvent(new CustomEvent("libredb-storage-change", { detail: { collection: "connections" } }));
      });
      await waitFor(() => expect(first.result.current.syncError).toBe("Value cannot be sealed"), { timeout: 3000 });
      first.unmount();
      // A reload starts the page's owner check afresh.
      holdWorkspaceOwner(null);
      order.length = 0;

      const second = renderSync();
      await waitFor(() => expect(second.result.current.isReady).toBe(true));

      expect(order).toEqual(["push", "pull"]);
      expect(JSON.parse(localStorage.getItem("libredb_connections")!)).toEqual([{ id: "local-edit" }]);
      expect(second.result.current.syncError).toBe("Value cannot be sealed");
    });

    test("drops a refused collection from the kept record once its push lands", async () => {
      localStorage.setItem("libredb_server_migrated", "true");
      let refuse = true;
      mockGlobalFetch({
        "/api/storage/config": { ok: true, status: 200, json: { provider: "postgres", serverMode: true } },
        ...SIGNED_IN,
        "/api/storage/connections": () =>
          refuse
            ? { ok: false, status: 400, json: { error: "Value cannot be sealed" } }
            : { ok: true, status: 200, json: { ok: true } },
        "/api/storage": { ok: true, status: 200, json: {} },
      });

      const { result } = renderSync();
      await waitFor(() => expect(result.current.isReady).toBe(true));
      act(() => {
        window.dispatchEvent(new CustomEvent("libredb-storage-change", { detail: { collection: "connections" } }));
      });
      await waitFor(() => expect(result.current.syncError).toBe("Value cannot be sealed"), { timeout: 3000 });
      expect(JSON.parse(localStorage.getItem("libredb_unsaved_collections")!)).toEqual(["connections", "connections:"]);

      refuse = false;
      act(() => {
        window.dispatchEvent(new CustomEvent("libredb-storage-change", { detail: { collection: "connections" } }));
      });
      await waitFor(() => expect(result.current.syncError).toBeNull(), { timeout: 3000 });
      expect(localStorage.getItem("libredb_unsaved_collections")).toBeNull();
    });

    test("shows a refusal of a kept unsaved collection at sign-in", async () => {
      heldCopy();
      localStorage.setItem("libredb_unsaved_collections", JSON.stringify(["connections", "connections:"]));
      let attempts = 0;
      mockGlobalFetch({
        "/api/storage/config": { ok: true, status: 200, json: { provider: "postgres", serverMode: true } },
        ...SIGNED_IN,
        "/api/storage/connections": () => {
          attempts += 1;
          return { ok: false, status: 400, json: { error: "Value cannot be sealed" } };
        },
        "/api/storage": { ok: true, status: 200, json: {} },
      });

      const { result } = renderSync();
      await waitFor(() => expect(result.current.isReady).toBe(true));
      expect(result.current.syncError).toBe("Value cannot be sealed");
      await act(async () => await new Promise((r) => setTimeout(r, 1200)));
      expect(attempts).toBe(1);
      expect(result.current.syncError).toBe("Value cannot be sealed");
    });

    test("keeps a kept unsaved collection recorded while its push at sign-in fails on the store", async () => {
      heldCopy();
      localStorage.setItem("libredb_unsaved_collections", JSON.stringify(["connections", "connections:"]));
      mockGlobalFetch({
        "/api/storage/config": { ok: true, status: 200, json: { provider: "postgres", serverMode: true } },
        ...SIGNED_IN,
        "/api/storage/connections": { ok: false, status: 503, json: { error: "Storage unreachable" } },
        "/api/storage": { ok: true, status: 200, json: { connections: [{ id: "server-copy" }] } },
      });

      const { result } = renderSync();
      await waitFor(() => expect(result.current.isReady).toBe(true));
      expect(JSON.parse(localStorage.getItem("libredb_unsaved_collections")!)).toEqual(["connections", "connections:"]);
      expect(localStorage.getItem("libredb_connections")).toBeNull();
    });

    test("retries a push refused for a missing session once the session is back", async () => {
      localStorage.setItem("libredb_server_migrated", "true");
      let attempts = 0;
      let expired = true;
      mockGlobalFetch({
        "/api/storage/config": { ok: true, status: 200, json: { provider: "postgres", serverMode: true } },
        ...SIGNED_IN,
        "/api/storage/connections": () => {
          attempts += 1;
          return expired
            ? { ok: false, status: 401, json: { error: "Authentication required", code: "SESSION_REQUIRED" } }
            : { ok: true, status: 200, json: { ok: true } };
        },
        "/api/storage": { ok: true, status: 200, json: {} },
      });

      const { result } = renderSync();
      await waitFor(() => expect(result.current.isServerMode).toBe(true));
      act(() => {
        window.dispatchEvent(new CustomEvent("libredb-storage-change", { detail: { collection: "connections" } }));
      });
      await waitFor(() => expect(result.current.syncError).toBe("Authentication required"), { timeout: 3000 });
      expired = false;

      // No further edit: the retry comes from the hook.
      await waitFor(() => expect(attempts).toBe(2), { timeout: 3000 });
      await waitFor(() => expect(result.current.syncError).toBeNull());
      expect(localStorage.getItem("libredb_unsaved_collections")).toBeNull();
    });

    test("a save refused over stored connections that do not parse is final: shown whole, once, and never retried", async () => {
      localStorage.setItem("libredb_server_migrated", "true");
      // What PUT /api/storage/connections answers for the refusal, from the route's own error mapping.
      const quiet = (["error", "warn"] as const).map((level) => spyOn(logger, level).mockImplementation(() => {}));
      const answered = createErrorResponse(new StoredConnectionsUnreadable(USERNAME), {
        route: "PUT /api/storage/[collection]",
      });
      const refusal = { ok: answered.ok, status: answered.status, json: await answered.json() };
      let attempts = 0;
      mockGlobalFetch({
        "/api/storage/config": { ok: true, status: 200, json: { provider: "postgres", serverMode: true } },
        ...SIGNED_IN,
        "/api/storage/connections": () => {
          attempts += 1;
          return refusal;
        },
        "/api/storage": { ok: true, status: 200, json: {} },
      });

      try {
        const { result } = renderSync();
        await waitFor(() => {
          expect(result.current.isServerMode).toBe(true);
          expect(result.current.isSyncing).toBe(false);
        });
        act(() => {
          window.dispatchEvent(new CustomEvent("libredb-storage-change", { detail: { collection: "connections" } }));
        });
        await waitFor(() => expect(result.current.syncError).not.toBeNull(), { timeout: 3000 });
        // Past the first retry delay of a retried failure (1000 ms).
        await act(async () => await new Promise((r) => setTimeout(r, 1600)));
        // Sent once and never again, and the whole sentence shown: not the store-failure line, and not a cut one.
        expect({ attempts, shown: result.current.syncError }).toEqual({
          attempts: 1,
          shown: STORED_CONNECTIONS_UNREADABLE_SENTENCE,
        });
      } finally {
        for (const spy of quiet) spy.mockRestore();
      }
    });

    test("shows a fixed sentence, never the server's text, for a failure of the store", async () => {
      localStorage.setItem("libredb_server_migrated", "true");
      mockGlobalFetch({
        "/api/storage/config": { ok: true, status: 200, json: { provider: "postgres", serverMode: true } },
        ...SIGNED_IN,
        "/api/storage/connections": {
          ok: false,
          status: 500,
          json: { error: 'connect ECONNREFUSED store.internal:5432 for role "studio_owner"' },
        },
        "/api/storage": { ok: true, status: 200, json: {} },
      });

      const { result } = renderSync();
      await waitFor(() => expect(result.current.isServerMode).toBe(true));
      act(() => {
        window.dispatchEvent(new CustomEvent("libredb-storage-change", { detail: { collection: "connections" } }));
      });
      await waitFor(() => expect(result.current.syncError).not.toBeNull(), { timeout: 3000 });
      expect(result.current.syncError).toBe(STORE_FAILURE_MESSAGE);
    });

    test("bounds the length of a refusal's message", async () => {
      localStorage.setItem("libredb_server_migrated", "true");
      const long = `Refused: ${"x".repeat(2000)}`;
      mockGlobalFetch({
        "/api/storage/config": { ok: true, status: 200, json: { provider: "postgres", serverMode: true } },
        ...SIGNED_IN,
        "/api/storage/connections": { ok: false, status: 400, json: { error: long } },
        "/api/storage": { ok: true, status: 200, json: {} },
      });

      const { result } = renderSync();
      await waitFor(() => expect(result.current.isServerMode).toBe(true));
      act(() => {
        window.dispatchEvent(new CustomEvent("libredb-storage-change", { detail: { collection: "connections" } }));
      });
      await waitFor(() => expect(result.current.syncError).not.toBeNull(), { timeout: 3000 });
      const shown = result.current.syncError!;
      expect(shown.length).toBeLessThanOrEqual(300);
      expect(shown.startsWith("Refused: xxx")).toBe(true);
      expect(shown.endsWith("...")).toBe(true);
    });

    test("updates lastSyncedAt after successful push", async () => {
      localStorage.setItem("libredb_server_migrated", "true");
      setupServerMode();

      const { result } = renderSync();

      await waitFor(() => {
        expect(result.current.lastSyncedAt).not.toBeNull();
      });
      const pulledAt = result.current.lastSyncedAt;

      act(() => {
        window.dispatchEvent(
          new CustomEvent("libredb-storage-change", {
            detail: { collection: "connections", data: [{ id: "c1" }] },
          }),
        );
      });

      // Push success creates a fresh Date instance and clears syncError
      await waitFor(
        () => {
          expect(result.current.lastSyncedAt).not.toBe(pulledAt);
        },
        { timeout: 3000 },
      );
      expect(result.current.syncError).toBeNull();
    });

    test("coalesces rapid changes into a single debounced flush", async () => {
      localStorage.setItem("libredb_server_migrated", "true");
      const fetchMock = setupServerMode();

      const { result } = renderSync();

      await waitFor(() => {
        expect(result.current.isServerMode).toBe(true);
      });

      // Second event lands inside the debounce window and resets the timer
      act(() => {
        window.dispatchEvent(new CustomEvent("libredb-storage-change", { detail: { collection: "history" } }));
        window.dispatchEvent(new CustomEvent("libredb-storage-change", { detail: { collection: "saved_queries" } }));
      });

      await waitFor(
        () => {
          const paths = calledPaths(fetchMock);
          expect(paths).toContain("/api/storage/history");
          expect(paths).toContain("/api/storage/saved_queries");
        },
        { timeout: 3000 },
      );
    });

    test("pushes null data for an unknown collection", async () => {
      localStorage.setItem("libredb_server_migrated", "true");
      const fetchMock = setupServerMode();

      const { result } = renderSync();

      await waitFor(() => {
        expect(result.current.isServerMode).toBe(true);
      });

      act(() => {
        window.dispatchEvent(new CustomEvent("libredb-storage-change", { detail: { collection: "bogus" } }));
      });

      await waitFor(
        () => {
          expect(calledPaths(fetchMock)).toContain("/api/storage/bogus");
        },
        { timeout: 3000 },
      );

      const bogusCall = (fetchMock.mock.calls as unknown[][]).find((c) => {
        const url = typeof c[0] === "string" ? c[0] : "";
        return new URL(url, "http://localhost:3000").pathname === "/api/storage/bogus";
      });
      expect(bogusCall).toBeDefined();
      expect((bogusCall![1] as RequestInit).body).toBe(JSON.stringify({ data: null }));
    });
  });

  // ── Flush: what a start on a user's own connection waits for ─────────────

  describe("flush", () => {
    /** Server mode with the collection routes ahead of the catch-all `/api/storage` pull. */
    function setupFlush(routes: Parameters<typeof mockGlobalFetch>[0] = {}) {
      localStorage.setItem("libredb_server_migrated", "true");
      return mockGlobalFetch({
        "/api/storage/config": { ok: true, status: 200, json: { provider: "postgres", serverMode: true } },
        ...SIGNED_IN,
        ...routes,
        "/api/storage": { ok: true, status: 200, json: {} },
      });
    }

    function change(collection: string) {
      act(() => {
        window.dispatchEvent(new CustomEvent("libredb-storage-change", { detail: { collection } }));
      });
    }

    async function flushOf(result: { current: StorageSyncState }): Promise<StorageFlushResult> {
      let answer: StorageFlushResult | undefined;
      await act(async () => {
        answer = await result.current.flush();
      });
      return answer as StorageFlushResult;
    }

    const puts = (fetchMock: FetchMock) => calledPaths(fetchMock).filter((p) => p === "/api/storage/connections");

    test("flush pushes a pending change at once and answers ok once it is accepted", async () => {
      const fetchMock = setupFlush({ "/api/storage/connections": { ok: true, status: 200, json: { ok: true } } });
      const { result } = renderSync();
      await waitFor(() => expect(result.current.isReady).toBe(true));

      change("connections");
      expect(puts(fetchMock)).toEqual([]);
      expect(await flushOf(result)).toEqual({ ok: true });
      expect(puts(fetchMock)).toHaveLength(1);

      // The debounce the change armed was cleared: nothing is pushed twice.
      await new Promise((r) => setTimeout(r, 700));
      expect(puts(fetchMock)).toHaveLength(1);
    });

    test("flush answers the push's error when the server refuses it", async () => {
      setupFlush({ "/api/storage/connections": { ok: false, status: 500, json: { error: "Write failed" } } });
      const { result } = renderSync();
      await waitFor(() => expect(result.current.isReady).toBe(true));

      change("connections");
      expect(await flushOf(result)).toEqual({ ok: false, error: STORE_FAILURE_MESSAGE });
    });

    test("flush waits for a push in flight, then pushes the newer change", async () => {
      const events: string[] = [];
      let pushes = 0;
      const fetchMock = setupFlush({
        "/api/storage/connections": async () => {
          pushes += 1;
          const push = pushes;
          events.push(`start ${push}`);
          await new Promise((r) => setTimeout(r, 150));
          events.push(`landed ${push}`);
          return { ok: true, status: 200, json: { ok: true } };
        },
      });
      const { result } = renderSync();
      await waitFor(() => expect(result.current.isReady).toBe(true));

      change("connections");
      await waitFor(() => expect(pushes).toBe(1), { timeout: 2000 });
      change("connections");
      expect(await flushOf(result)).toEqual({ ok: true });

      expect(events).toEqual(["start 1", "landed 1", "start 2", "landed 2"]);
      expect(puts(fetchMock)).toHaveLength(2);
    });

    test("flush on hold answers the hold and sends nothing", async () => {
      const claims = [{ legacyKey: "ada", state: "pending" }];
      const fetchMock = setupFlush({
        "/api/storage/owner": { ok: true, status: 200, json: { state: "pending", claims } },
      });
      const { result } = renderSync();
      await waitFor(() => expect(result.current.hold).not.toBeNull());

      change("connections");
      expect(await flushOf(result)).toEqual({
        ok: false,
        error: storageHoldSentence({ reason: "pending", legacyKeys: ["ada"] }),
      });
      expect(puts(fetchMock)).toEqual([]);
    });

    test("flush after a push in flight was refused into a hold answers the hold and pushes nothing more", async () => {
      let pushes = 0;
      const fetchMock = setupFlush({
        "/api/storage/connections": async () => {
          pushes += 1;
          await new Promise((r) => setTimeout(r, 150));
          return { ok: false, status: 409, json: { error: "Waits for confirmation", code: "STORAGE_OWNER_PENDING" } };
        },
      });
      const { result } = renderSync();
      await waitFor(() => expect(result.current.isReady).toBe(true));

      change("connections");
      await waitFor(() => expect(pushes).toBe(1), { timeout: 2000 });
      expect(await flushOf(result)).toEqual({
        ok: false,
        error: storageHoldSentence({ reason: "pending", legacyKeys: [] }),
      });
      expect(puts(fetchMock)).toHaveLength(1);
    });

    // The flush's own push is the one refused into a hold: it answers that push's message, and the hold stands after it.
    test("flush whose own push is refused into a hold answers that push's message", async () => {
      const fetchMock = setupFlush({
        "/api/storage/connections": {
          ok: false,
          status: 409,
          json: { error: "Waits for confirmation", code: "STORAGE_OWNER_PENDING" },
        },
      });
      const { result } = renderSync();
      await waitFor(() => expect(result.current.isReady).toBe(true));

      change("connections");
      expect(await flushOf(result)).toEqual({ ok: false, error: "Waits for confirmation" });
      expect(puts(fetchMock)).toHaveLength(1);
      expect(result.current.hold).toEqual({ reason: "pending", legacyKeys: [] });
    });

    test("flush before the owner read answers holds as an unread copy does and sends nothing", async () => {
      let answerOwner: () => void = () => {};
      const fetchMock = setupFlush({
        "/api/storage/owner": () =>
          new Promise((resolve) => {
            answerOwner = () => resolve({ ok: true, status: 200, json: { state: "ready", claims: [] } });
          }),
      });
      const { result } = renderSync();
      await waitFor(() => expect(calledPaths(fetchMock)).toContain("/api/storage/owner"));

      expect(await flushOf(result)).toEqual({
        ok: false,
        error: storageHoldSentence({ reason: "unread", legacyKeys: [], addsOnly: true }),
      });
      expect(puts(fetchMock)).toEqual([]);
      answerOwner();
      await waitFor(() => expect(result.current.isReady).toBe(true));
    });

    test("flush outside server mode answers ok and sends nothing", async () => {
      const fetchMock = setupLocalMode();
      const { result } = renderSync();
      await waitFor(() => expect(result.current.isReady).toBe(true));

      expect(await flushOf(result)).toEqual({ ok: true });
      expect(calledPaths(fetchMock)).toEqual(["/api/storage/config"]);
    });
  });

  // ── A connection the server cannot store ────────────────────────────────

  describe("a connection of the list the server cannot store", () => {
    /** The stored list as the server holds it, or null for none: sealed and opened by the server's own code. */
    let row: unknown[] | null;
    /** Whether the server serves the engine of `S3`. */
    let served: boolean;
    /** What was asked of GET /api/storage ("pull") and PUT /api/storage/connections ("push"), in order. */
    let order: string[];
    let sent: Connection[][];
    /** 200, a status the read fails with, or 0 for no answer. */
    let pullStatus: number;
    /** Settles when the read may be answered. */
    let pullReleased: Promise<void>;
    let ownerAnswer: MockFetchResponse;
    /** Answers a save in place of the server, when set. */
    let saveAnswer: (() => MockFetchResponse | Promise<MockFetchResponse>) | null;
    /** The answer to a save of any other collection. */
    let otherAnswer: MockFetchResponse;
    const originalSetItem = localStorage.setItem;
    const originalGetConnections = mockStorage.getConnections.getMockImplementation()!;
    const key = process.env.JWT_SECRET;

    type Connection = { id?: string; name?: string; type?: string; password?: string; region?: string };
    const RECORD = "libredb_unsaved_collections";
    const ENGINE = "acmeaway";
    const PG: Connection = { id: "pg1", name: "Orders", type: "postgres", password: "pg-secret" };
    const PG2: Connection = { id: "pg2", name: "From another computer", type: "postgres", password: "pg2-secret" };
    const S3: Connection = { id: "s31", name: "Archive", type: ENGINE, region: "eu-1", password: "s3-secret" };
    const NOT_RECORDED = "This browser could not record it for the next load: keep this page open until it is saved.";
    const UNSERVED =
      '"Archive" was not stored on the server: this server does not serve its engine acmeaway. It stays in this browser and is sent again each time Studio opens, so it is stored once the server serves that engine.';

    const classesOf: StoredFieldClassesOf = (type) =>
      type === ENGINE && served ? { classes: [{ field: "region", class: "identity" }], served } : null;
    const plain = <T>(value: T) => JSON.parse(JSON.stringify(value)) as T;
    /** Saves `list` on the server, as a request of any computer does, and answers what it refused. */
    function save(list: readonly Connection[]): readonly RefusedConnection[] {
      const sealed = encryptConnections(USERNAME, plain(list) as never, "v1-retired", classesOf, row);
      row = plain(sealed.connections);
      return sealed.refused;
    }
    const opened = () =>
      plain(decryptConnections(USERNAME, (row ?? []) as never, "v1-retired", classesOf).connections) as Connection[];
    const browser = () => JSON.parse(localStorage.getItem("libredb_connections") ?? "[]") as Connection[];
    const keepInBrowser = (list: readonly Connection[]) =>
      localStorage.setItem("libredb_connections", JSON.stringify(list));
    const record = () => JSON.parse(localStorage.getItem(RECORD) ?? "null") as unknown;
    const names = (list: readonly Connection[]) => list.map(({ name }) => name);

    async function answer(req: Request): Promise<MockFetchResponse> {
      const { pathname } = new URL(req.url);
      if (pathname === "/api/storage/config") return { json: { provider: "sqlite", serverMode: true } };
      if (pathname === "/api/auth/me") return SIGNED_IN["/api/auth/me"];
      if (pathname === "/api/storage/owner") return ownerAnswer;
      if (pathname === "/api/storage") {
        order.push("pull");
        await pullReleased;
        if (pullStatus === 0) throw new Error("no answer");
        if (pullStatus !== 200) return { ok: false, status: pullStatus, json: {} };
        return { json: row === null ? {} : { connections: opened() } };
      }
      if (pathname !== "/api/storage/connections") return otherAnswer;
      order.push("push");
      const { data } = (await req.json()) as { data: Connection[] };
      sent.push(data);
      if (saveAnswer !== null) return saveAnswer();
      return saved(data);
    }

    /** Saves `list` on the server and answers as it does. */
    function saved(list: readonly Connection[]): MockFetchResponse {
      const refused = save(list);
      if (refused.length === 0) return { json: { ok: true } };
      const json = { error: refused[0]?.message, code: "CONNECTIONS_PARTLY_STORED", statusCode: 422, refused };
      return { ok: false, status: 422, json };
    }

    /** A load of the page, after the one before it is gone. */
    async function load() {
      cleanup();
      holdWorkspaceOwner(null);
      order = [];
      sent = [];
      const { result } = renderSync();
      await waitFor(() => expect(result.current?.isReady).toBe(true), { timeout: 3000 });
      return result;
    }

    /** A change of the list on the open page, and its push. */
    async function change(list: readonly Connection[]) {
      const before = order.length;
      keepInBrowser(list);
      act(() => {
        window.dispatchEvent(new CustomEvent("libredb-storage-change", { detail: { collection: "connections" } }));
      });
      await waitFor(() => expect(order.length).toBeGreaterThan(before), { timeout: 2000 });
      await act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)));
    }

    /** A change of another collection on the open page, and its push, which the server takes. */
    async function changeHistory() {
      act(() => {
        window.dispatchEvent(new CustomEvent("libredb-storage-change", { detail: { collection: "history" } }));
      });
      await act(() => new Promise<void>((resolve) => setTimeout(resolve, 600)));
    }

    const signOut = (status: number) => releaseAccountWorkspace(async () => new Response("{}", { status }));

    /** Refuses a write of the record `refused` accepts, as a browser whose storage is full does. */
    function refuseRecord(refused: (value: string) => boolean) {
      localStorage.setItem = (name: string, value: string) => {
        if (name === RECORD && refused(value)) throw new DOMException("quota exceeded", "QuotaExceededError");
        originalSetItem.call(localStorage, name, value);
      };
    }

    /** Refuses a write of the list that holds `PG2`, as a browser with no room for it does. */
    function refuseOtherComputers() {
      localStorage.setItem = (name: string, value: string) => {
        if (name === "libredb_connections" && value.includes("pg2")) {
          throw new DOMException("quota exceeded", "QuotaExceededError");
        }
        originalSetItem.call(localStorage, name, value);
      };
    }

    beforeEach(() => {
      process.env.JWT_SECRET = crypto.randomUUID();
      resetStorageEncryptionKey();
      row = null;
      served = false;
      order = [];
      sent = [];
      pullStatus = 200;
      ownerAnswer = SIGNED_IN["/api/storage/owner"];
      saveAnswer = null;
      pullReleased = Promise.resolve();
      otherAnswer = { json: { ok: true } };
      mockStorage.getConnections.mockImplementation(() => browser() as { id: string }[]);
      mockGlobalFetch({ "/api/": answer });
    });

    afterEach(() => {
      localStorage.setItem = originalSetItem;
      mockStorage.getConnections.mockImplementation(originalGetConnections);
      if (key === undefined) delete process.env.JWT_SECRET;
      else process.env.JWT_SECRET = key;
      resetStorageEncryptionKey();
    });

    test("is named while the rest of the list counts as saved, and a later edit of another connection is sent and lands", async () => {
      heldCopy();
      const result = await load();

      await change([PG, S3]);

      expect(names(opened())).toEqual(["Orders"]);
      expect(result.current.syncError).toBeNull();
      expect(result.current.refusedConnections).toEqual([
        { id: "s31", reason: "engine-unserved", stored: false, message: UNSERVED },
      ]);
      expect(result.current.lastSyncedAt).toBeInstanceOf(Date);
      expect(record()).toEqual(["connections", "connections:s31"]);
      expect(browser()).toEqual([PG, S3]);

      await change([{ ...PG, name: "Orders 2" }, S3]);
      expect(names(opened())).toEqual(["Orders 2"]);
      expect(browser()[1]).toEqual(S3);

      // Deleted here, it is refused no more and nothing of it is left to send.
      await change([PG]);
      expect(result.current.refusedConnections).toEqual([]);
      expect(record()).toBeNull();
    });

    test("does not keep the save of the others from being the last one the page tells of", async () => {
      heldCopy();
      const result = await load();
      const read = result.current.lastSyncedAt!.getTime();

      await change([PG, S3]);

      expect(result.current.lastSyncedAt!.getTime()).toBeGreaterThan(read);
    });

    test("is put into the server's list at the next load, which keeps what another computer saved", async () => {
      heldCopy();
      await load();
      await change([PG, S3]);
      save([PG, PG2]);

      const result = await load();

      expect(order).toEqual(["pull", "push"]);
      expect(sent).toEqual([[PG, PG2, S3]]);
      expect(browser()).toEqual([PG, PG2, S3]);
      expect(names(opened())).toEqual(["Orders", "From another computer"]);
      expect(result.current.refusedConnections.map(({ id }) => id)).toEqual(["s31"]);
      expect(record()).toEqual(["connections", "connections:s31"]);
    });

    test("holds a load that cannot write the server's list into a full browser, and is sent once there is room", async () => {
      heldCopy();
      await load();
      await change([PG, S3]);
      save([PG, PG2]);
      refuseOtherComputers();

      const held = await load();

      expect(held.current.hold).toEqual({ reason: "failed", error: "quota exceeded", storageFull: true });
      expect(order).toEqual(["pull"]);
      expect(browser()).toEqual([PG, S3]);
      expect(record()).toEqual(["connections", "connections:s31"]);

      localStorage.setItem = originalSetItem;
      const next = await load();
      expect(next.current.hold).toBeNull();
      expect(sent).toEqual([[PG, PG2, S3]]);
      expect(browser()).toEqual([PG, PG2, S3]);
      expect(record()).toEqual(["connections", "connections:s31"]);
    });

    test.each([
      ["records", () => false, ["history", "connections", "connections:s31"]],
      ["holds in the copy alone", (value: string) => value.includes("history"), ["connections", "connections:s31"]],
    ] as const)(
      "%s what was changed before such a load is held, where the browser may refuse the record too",
      async (_, refusesRecord, recorded) => {
        heldCopy();
        await load();
        await change([PG, S3]);
        save([PG, PG2]);
        refuseRecord(refusesRecord);
        const setItem = localStorage.setItem;
        localStorage.setItem = (name: string, value: string) => {
          if (name === "libredb_connections") throw new DOMException("quota exceeded", "QuotaExceededError");
          setItem.call(localStorage, name, value);
        };
        let answerPull = () => {};
        pullReleased = new Promise<void>((resolve) => (answerPull = resolve));

        const loading = load();
        await waitFor(() => expect(order).toEqual(["pull"]));
        act(() => {
          window.dispatchEvent(new CustomEvent("libredb-storage-change", { detail: { collection: "history" } }));
        });
        answerPull();
        const held = await loading;

        expect(held.current.hold).toEqual({ reason: "failed", error: "quota exceeded", storageFull: true });
        expect(record()).toEqual(recorded);
      },
    );

    test("is what a full browser holds a load for: a page with none recorded stays open and saves", async () => {
      heldCopy();
      keepInBrowser([PG]);
      save([PG, PG2]);
      refuseOtherComputers();

      const result = await load();

      expect(order).toEqual(["pull"]);
      expect(result.current.hold).toBeNull();
      expect(result.current.lastSyncedAt).toBeNull();
      await changeHistory();
      expect(result.current.lastSyncedAt).toBeInstanceOf(Date);
    });

    test("is stored at the load after its engine is served, and nothing says it was refused", async () => {
      heldCopy();
      await load();
      await change([PG, S3]);
      served = true;

      const result = await load();

      expect(order).toEqual(["pull", "push", "pull"]);
      expect(opened()).toEqual([PG, S3]);
      expect(browser()).toEqual([PG, S3]);
      expect(result.current.refusedConnections).toEqual([]);
      expect(record()).toBeNull();
    });

    test("that the page kept as sealed text is read again once it is stored, so the page holds the opened password", async () => {
      heldCopy();
      served = true;
      save([S3]);
      served = false;
      await load();
      expect(browser()[0]?.password).toStartWith("v2:");
      localStorage.setItem(RECORD, '["connections","connections:s31"]');
      served = true;

      await load();

      expect(browser()).toEqual([S3]);
      expect(record()).toBeNull();
    });

    /** How the page is held once the server answers again: a load sends what is recorded, and nothing else does. */
    const READY: StorageHold = { reason: "ready", legacyKeys: [] };
    const DOWN = { ok: false, status: 503, json: {} };

    test.each([
      "the read of the server's list",
      "the read of the server's list, which broke off",
      "the read of the storage owner",
    ])("is not sent by a page whose load got no answer to %s, which waits for the next load", async (what) => {
      heldCopy();
      await load();
      await change([PG, S3]);
      if (what === "the read of the server's list") pullStatus = 500;
      else if (what === "the read of the server's list, which broke off") pullStatus = 0;
      else ownerAnswer = DOWN;

      const result = await load();
      expect(result.current.hold).toEqual({ reason: "unread", legacyKeys: [] });
      expect(await result.current.flush("s31")).toEqual({
        ok: false,
        error: storageHoldSentence({ reason: "unread", legacyKeys: [] }),
      });
      await act(() => result.current.checkHold());
      expect(result.current.hold?.reason).toBe("unread");

      pullStatus = 200;
      ownerAnswer = SIGNED_IN["/api/storage/owner"];
      await waitFor(() => expect(result.current.hold).toEqual(READY), { timeout: 4000 });
      expect(await result.current.flush("s31")).toEqual({ ok: false, error: storageHoldSentence(READY) });
      expect(order).not.toContain("push");
      expect(browser()).toEqual([PG, S3]);
      expect(record()).toEqual(["connections", "connections:s31"]);

      const next = await load();
      expect(order).toEqual(["pull", "push"]);
      expect(next.current.hold).toBeNull();
      expect(next.current.refusedConnections.map(({ id }) => id)).toEqual(["s31"]);
    });

    test("in a list an earlier version recorded, is held by a page the server did not answer, so what another computer saved stays", async () => {
      heldCopy();
      save([PG, PG2]);
      keepInBrowser([PG, S3]);
      localStorage.setItem(RECORD, '["connections"]');
      ownerAnswer = DOWN;
      const result = await load();
      ownerAnswer = SIGNED_IN["/api/storage/owner"];

      await act(() => result.current.checkHold());
      expect(result.current.hold).toEqual(READY);
      expect(order).toEqual(["pull"]);

      await load();
      expect(names(browser())).toEqual(["Orders", "From another computer", "Archive"]);
      await change(browser().map((connection) => (connection.id === "pg1" ? { ...PG, name: "Renamed" } : connection)));
      expect(names(opened())).toEqual(["Renamed", "From another computer"]);
    });

    test("is not sent by a load once a sign-out began, and waits for the next load when that one does not happen", async () => {
      heldCopy();
      await load();
      await change([PG, S3]);
      cleanup();
      holdWorkspaceOwner(null);
      order = [];
      let answerPull = () => {};
      pullReleased = new Promise<void>((resolve) => (answerPull = resolve));
      const { result } = renderSync();
      await waitFor(() => expect(order).toEqual(["pull"]));

      let endSession = () => {};
      const ended = new Promise<Response>((resolve) => {
        endSession = () => resolve(new Response("{}", { status: 500 }));
      });
      let sessionAsked = false;
      const signingOut = releaseAccountWorkspace(() => {
        sessionAsked = true;
        return ended;
      });
      await waitFor(() => expect(sessionAsked).toBe(true));
      await act(async () => answerPull());
      await waitFor(() => expect(result.current.isReady).toBe(true));
      expect(result.current.hold).toEqual({ reason: "unread", legacyKeys: [] });
      expect(order).toEqual(["pull"]);
      endSession();
      await act(async () => expect((await signingOut).signedOut).toBe(false));

      await waitFor(() => expect(result.current.hold).toEqual(READY), { timeout: 4000 });
      expect(order).toEqual(["pull", "pull"]);
      expect(record()).toEqual(["connections", "connections:s31"]);
    });

    test("is not recorded when the server holds an earlier version, which the next load takes", async () => {
      heldCopy();
      served = true;
      save([PG, S3]);
      served = false;
      const stored = opened()[1];
      const result = await load();

      for (const [changed, reason] of [
        [{ ...S3, region: "us-1" }, "engine-unserved"],
        [{ ...PG, id: "s31", password: "v2:AAAAAAAAAAAAAAAA:AAAAAAAAAAAAAAAAAAAAAAAA" }, "sealed-value"],
      ] as const) {
        // oxlint-disable-next-line no-await-in-loop -- one save and its answer per case, in order.
        await change([PG, changed]);
        expect(result.current.refusedConnections.map(({ id, reason, stored }) => ({ id, reason, stored }))).toEqual([
          { id: "s31", reason, stored: true },
        ]);
        expect(record()).toBeNull();
      }

      const next = await load();
      expect(order).toEqual(["pull"]);
      expect(browser()).toEqual([PG, stored as Connection]);
      expect(next.current.refusedConnections).toEqual([]);
    });

    test("stays in the copy when a list recorded whole is sent before the read", async () => {
      heldCopy();
      save([PG, PG2]);
      keepInBrowser([PG, S3]);
      localStorage.setItem(RECORD, '["connections","connections:"]');

      const result = await load();

      expect(order).toEqual(["push", "pull"]);
      expect(names(opened())).toEqual(["Orders"]);
      expect(browser()).toEqual([PG, S3]);
      expect(result.current.refusedConnections.map(({ id }) => id)).toEqual(["s31"]);
      expect(record()).toEqual(["connections", "connections:s31"]);
    });

    test("in a list an earlier version recorded, is joined with what another computer saved meanwhile", async () => {
      heldCopy();
      save([PG, PG2]);
      keepInBrowser([{ ...PG, name: "Renamed here" }, S3]);
      localStorage.setItem(RECORD, '["connections"]');

      await load();

      expect(order[0]).toBe("pull");
      expect(names(opened())).toEqual(["Renamed here", "From another computer"]);
      expect(names(browser())).toEqual(["Renamed here", "From another computer", "Archive"]);
      expect(record()).toEqual(["connections", "connections:s31"]);
    });

    test("an empty list an earlier version recorded takes the server's, and the record is gone", async () => {
      heldCopy();
      save([PG]);
      keepInBrowser([]);
      localStorage.setItem(RECORD, '["connections"]');

      await load();

      expect(order).toEqual(["pull", "push"]);
      expect(browser()).toEqual([PG]);
      expect(opened()).toEqual([PG]);
      expect(record()).toBeNull();
    });

    test("whose stored version this browser never changed brings nothing old back when its engine returns", async () => {
      heldCopy();
      served = true;
      save([PG, S3]);
      await load();
      expect(browser()).toEqual([PG, S3]);

      // The engine goes away under the open page, which still holds the opened password.
      served = false;
      const renamed = { ...PG, name: "Orders 2" };
      await change([renamed, S3]);
      expect(record()).toBeNull();
      expect(names(opened())).toEqual(["Orders 2", "Archive"]);

      served = true;
      const newer = { ...S3, password: "s3-newer" };
      save([renamed, newer]);
      await load();
      expect(opened()).toEqual([renamed, newer]);
      expect(browser()).toEqual([renamed, newer]);

      served = false;
      await change([renamed, newer]);
      save([renamed]);
      served = true;
      await load();
      expect(names(opened())).toEqual(["Orders 2"]);
      expect(names(browser())).toEqual(["Orders 2"]);
    });

    test("is still in the browser after a move from local mode and a reload when the browser cannot record it", async () => {
      keepInBrowser([PG, S3]);
      refuseRecord((value) => value.includes("connections:s31"));

      const result = await load();

      expect(result.current.syncError).toBe(NOT_RECORDED);
      expect(result.current.refusedConnections.map(({ id }) => id)).toEqual(["s31"]);
      expect(browser()).toEqual([PG, S3]);
      expect(names(opened())).toEqual(["Orders"]);

      for (let reloads = 0; reloads < 2; reloads++) {
        // oxlint-disable-next-line no-await-in-loop -- one load after the other, as a person reloads the page.
        await load();
        expect(browser()).toEqual([PG, S3]);
      }
      localStorage.setItem = originalSetItem;
      const next = await load();
      expect(next.current.syncError).toBeNull();
      expect(record()).toEqual(["connections", "connections:s31"]);
    });

    test("that the browser could not record stays told until it could, whatever else is saved meanwhile", async () => {
      heldCopy();
      const result = await load();
      refuseRecord((value) => value.includes("connections:s31"));
      await change([PG, S3]);
      expect(result.current.syncError).toBe(NOT_RECORDED);

      await changeHistory();
      expect(result.current.syncError).toBe(NOT_RECORDED);
      expect(record()).toBeNull();

      localStorage.setItem = originalSetItem;
      await changeHistory();
      expect(result.current.syncError).toBeNull();
      expect(record()).toEqual(["connections", "connections:s31"]);
    });

    test("is recorded once, so a later save here brings nothing back that another tab settled", async () => {
      heldCopy();
      await load();
      await change([PG, S3]);
      expect(record()).toEqual(["connections", "connections:s31"]);
      // Another tab deleted the connection, and its push emptied the record.
      localStorage.removeItem(RECORD);

      await changeHistory();

      expect(record()).toBeNull();
    });

    test("that the browser could not record and another tab deleted is not recorded by a later save, and the other one is", async () => {
      heldCopy();
      const result = await load();
      refuseRecord((value) => value.includes("connections:s31") || value.includes("connections:s32"));
      await change([PG, S3, { ...S3, id: "s32" }]);
      expect(result.current.syncError).toBe(NOT_RECORDED);
      // Another tab deleted one of the two, and its push dispatched no event here.
      keepInBrowser([PG, { ...S3, id: "s32" }]);
      localStorage.setItem = originalSetItem;

      await changeHistory();

      expect(result.current.syncError).toBeNull();
      expect(record()).toEqual(["connections", "connections:s32"]);
    });

    test("that the browser could not record and another tab deleted does not keep the copy at a sign-out", async () => {
      heldCopy();
      await load();
      refuseRecord((value) => value.includes("connections:s31"));
      await change([PG, S3]);
      keepInBrowser([PG]);

      expect((await signOut(200)).changesKept).toBe(false);
      expect(localStorage.getItem("libredb_connections")).toBeNull();
      expect(record()).toBeNull();
    });

    test("that the browser could not record is told no more once it was deleted", async () => {
      heldCopy();
      const result = await load();
      refuseRecord((value) => value.includes("connections:s31"));
      await change([PG, S3]);
      expect(result.current.syncError).toBe(NOT_RECORDED);

      await change([PG]);

      expect(result.current.syncError).toBeNull();
      expect(record()).toBeNull();
    });

    test("that the browser could not record is told whatever the read after its push answers", async () => {
      heldCopy();
      keepInBrowser([PG, S3]);
      refuseRecord((value) => value.includes("connections:s31"));

      for (const status of [200, 500, 0]) {
        localStorage.setItem(RECORD, '["connections","connections:"]');
        pullStatus = status;
        // oxlint-disable-next-line no-await-in-loop -- one load per answer of the read, in order.
        const result = await load();
        expect(order).toEqual(["push", "pull"]);
        expect(result.current.syncError).toBe(NOT_RECORDED);
      }
    });

    test("that the browser could not record is recorded beside what another tab recorded", async () => {
      heldCopy();
      const result = await load();
      refuseRecord((value) => value.includes("connections:s31"));
      await change([PG, S3]);
      localStorage.setItem = originalSetItem;
      localStorage.setItem(RECORD, '["connections","connections:s32"]');

      await changeHistory();

      expect(result.current.syncError).toBeNull();
      expect(record()).toEqual(["connections", "connections:s32", "connections:s31"]);
    });

    test("that the browser could not record stays told on a copy that is held, and is recorded with the hold once it can be", async () => {
      heldCopy();
      const result = await load();
      refuseRecord((value) => value.includes("connections:s31"));
      await change([PG, S3]);
      otherAnswer = { ok: false, status: 409, json: { error: "x", code: "STORAGE_OWNER_ISSUER" } };

      await changeHistory();
      expect(result.current.hold?.reason).toBe("issuer");
      expect(result.current.syncError).toBe(NOT_RECORDED);

      localStorage.setItem = originalSetItem;
      ownerAnswer = { json: { state: "issuer", claims: [] } };
      await act(() => result.current.checkHold());
      expect(result.current.hold?.reason).toBe("issuer");
      expect(result.current.syncError).toBeNull();
      expect(record()).toEqual(["history", "connections", "connections:s31"]);
    });

    test("that the browser could not record stays told when a step of opening the copy throws", async () => {
      heldCopy();
      const result = await load();
      refuseRecord((value) => value.includes("connections:s31"));
      await change([PG, S3]);
      otherAnswer = { ok: false, status: 409, json: { error: "x", code: "STORAGE_OWNER_ISSUER" } };
      await changeHistory();
      localStorage.setItem = () => {
        throw new DOMException("quota exceeded", "QuotaExceededError");
      };
      ownerAnswer = { json: { state: "issuer", claims: [] } };

      await act(() => result.current.checkHold());

      expect(result.current.hold?.reason).toBe("failed");
      expect(result.current.syncError).toBe(NOT_RECORDED);
    });

    test("keeps the copy at a sign-out also when the browser still cannot record it", async () => {
      heldCopy();
      await load();
      refuseRecord((value) => value.includes("connections:s31"));
      await change([PG, S3]);

      expect((await signOut(200)).changesKept).toBe(true);
      expect(browser()).toEqual([PG, S3]);
      expect(record()).toBeNull();
    });

    test("is recorded by a sign-out once the browser has room, and told no more when that sign-out does not happen", async () => {
      heldCopy();
      const result = await load();
      refuseRecord((value) => value.includes("connections:s31"));
      await change([PG, S3]);
      localStorage.setItem = originalSetItem;

      let signedOut: boolean | undefined;
      await act(async () => {
        signedOut = (await signOut(500)).signedOut;
      });

      expect(signedOut).toBe(false);
      expect(record()).toEqual(["connections", "connections:s31"]);
      expect(result.current.syncError).toBeNull();
    });

    /** Two changes of the list, whose first answer arrives after the second one. */
    async function answeredInReverse(first: readonly Connection[], second: readonly Connection[]) {
      let answerFirst = () => {};
      const released = new Promise<void>((resolve) => (answerFirst = resolve));
      saveAnswer = () => {
        saveAnswer = null;
        const answered = saved(first);
        return released.then(() => answered);
      };
      await change(first);
      await change(second);
      await act(async () => answerFirst());
      await act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)));
    }

    test("stays named when an older list without it is answered after the one that held it", async () => {
      heldCopy();
      const result = await load();

      await answeredInReverse([PG], [PG, S3]);

      expect(result.current.refusedConnections.map(({ id }) => id)).toEqual(["s31"]);
      expect(await result.current.flush("s31")).toEqual({ ok: false, error: UNSERVED });
      expect(record()).toEqual(["connections", "connections:s31"]);
    });

    test("and deleted meanwhile is not named again by the answer to the older list that held it", async () => {
      heldCopy();
      const result = await load();

      await answeredInReverse([PG, S3], [PG]);

      expect(result.current.refusedConnections).toEqual([]);
      expect(record()).toBeNull();
    });

    test("leaves the record of a list that changed while its push was out to the push of that change", async () => {
      heldCopy();
      const result = await load();
      saveAnswer = () => {
        // Another tab changed the copy while this push was out.
        keepInBrowser([PG, S3, PG2]);
        saveAnswer = null;
        const refused = save([PG, S3]);
        return { ok: false, status: 422, json: { error: "x", code: "CONNECTIONS_PARTLY_STORED", refused } };
      };

      await change([PG, S3]);

      expect(result.current.refusedConnections.map(({ id }) => id)).toEqual(["s31"]);
      expect(record()).toEqual(["connections", "connections:s31"]);
    });

    test("with an answer that does not name it, the whole list counts as refused", async () => {
      heldCopy();
      const result = await load();

      for (const json of [
        { error: "Refused", refused: [] },
        { error: "Refused", code: "CONNECTIONS_PARTLY_STORED", refused: "s31" },
      ]) {
        saveAnswer = () => ({ ok: false, status: 422, json });
        // oxlint-disable-next-line no-await-in-loop -- one save and its answer per case, in order.
        await change([PG, S3]);
        expect(result.current.syncError).toBe("Refused");
        expect(result.current.refusedConnections).toEqual([]);
        expect(record()).toEqual(["connections", "connections:"]);
      }
    });

    test("fails a flush that asks for it with its own message, and no other flush", async () => {
      heldCopy();
      const result = await load();
      await change([PG, S3]);

      const flush = async (connectionId?: string) => {
        let answered: StorageFlushResult | undefined;
        await act(async () => {
          answered = await result.current.flush(connectionId);
        });
        return answered;
      };

      expect(await flush()).toEqual({ ok: true });
      expect(await flush("pg1")).toEqual({ ok: true });
      expect(await flush("s31")).toEqual({ ok: false, error: UNSERVED });
    });

    test("keeps the copy for its account at a sign-out", async () => {
      heldCopy();
      await load();
      await change([PG, S3]);

      const signedOut = await releaseAccountWorkspace(async () => new Response("{}", { status: 200 }));

      expect(signedOut.changesKept).toBe(true);
      expect(browser()).toEqual([PG, S3]);
      expect(record()).toEqual(["connections", "connections:s31"]);
    });
  });

  // ── Event listener lifecycle ──────────────────────────────────────────

  describe("event listener lifecycle", () => {
    test("does not listen for events in local mode", async () => {
      setupLocalMode();
      const spy = mock(() => {});
      const origAdd = window.addEventListener.bind(window);
      window.addEventListener = mock((...args: Parameters<typeof window.addEventListener>) => {
        if (args[0] === "libredb-storage-change") spy();
        origAdd(...args);
      }) as typeof window.addEventListener;

      renderSync();

      await waitFor(() => {
        // Give time for init to complete
      });

      // Event listener for storage change should not be added in local mode
      expect(spy).not.toHaveBeenCalled();

      window.addEventListener = origAdd;
    });
  });

  // ── Initial state ─────────────────────────────────────────────────────

  describe("initial state", () => {
    test("returns correct initial state shape", async () => {
      setupLocalMode();
      const { result } = renderSync();
      await waitFor(() => expect(result.current).not.toBeNull());

      expect(result.current).toEqual({
        isServerMode: false,
        isSyncing: false,
        // Outside server mode nothing is read before the copy is used.
        isReady: true,
        hasServerRows: true,
        lastSyncedAt: null,
        syncError: null,
        hold: null,
        refusedKeys: [],
        refusedConnections: [],
        checkHold: expect.any(Function),
        flush: expect.any(Function),
      });
    });

    test("updates lastSyncedAt after successful pull", async () => {
      localStorage.setItem("libredb_server_migrated", "true");
      setupServerMode();

      const { result } = renderSync();

      await waitFor(() => {
        expect(result.current.lastSyncedAt).not.toBeNull();
      });

      expect(result.current.lastSyncedAt).toBeInstanceOf(Date);
    });
  });

  // ── The browser copy belongs to the signed-in account ─────────────────

  describe("the browser copy belongs to the signed-in account", () => {
    const PREVIOUS = "admin@libredb.org";
    const FORM_CONNECTION = { id: "form-1", name: "Warehouse", password: "previous-account-password" };

    /** The previous account's browser copy, as a sign-in on this browser finds it. */
    function seedPreviousCopy(owner: string | null, migrated: boolean) {
      localStorage.setItem("libredb_connections", JSON.stringify([FORM_CONNECTION]));
      localStorage.setItem("libredb_history", JSON.stringify([{ id: "h1", query: "SELECT 1" }]));
      localStorage.setItem("libredb_active_connection_id", FORM_CONNECTION.id);
      localStorage.setItem(workspaceTabsKey(FORM_CONNECTION.id), JSON.stringify([{ id: "t1", query: "SELECT 2" }]));
      if (owner !== null) localStorage.setItem("libredb_workspace_owner", owner);
      if (migrated) localStorage.setItem("libredb_server_migrated", "2026-10-01");
    }

    /** Every request body the hook sent. */
    function sentBodies(fetchMock: FetchMock): string[] {
      return (fetchMock.mock.calls as unknown[][])
        .map((c) => (c[1] as RequestInit | undefined)?.body)
        .filter((body): body is string => typeof body === "string");
    }

    beforeEach(() => {
      // The facade reads the browser copy itself, so a push carries exactly what is stored.
      mockStorage.getConnections.mockImplementation(() =>
        JSON.parse(localStorage.getItem("libredb_connections") ?? "[]"),
      );
    });

    afterEach(() => {
      mockStorage.getConnections.mockImplementation(() => [{ id: "c1" }]);
    });

    test("signing in as a different account starts from that account's server data", async () => {
      seedPreviousCopy(PREVIOUS, true);
      const fetchMock = setupServerMode({ "/api/storage": { ok: true, status: 200, json: {} } });

      const { result } = renderSync();
      await waitFor(() => {
        expect(result.current.isReady).toBe(true);
      });

      expect(localStorage.getItem("libredb_connections")).toBeNull();
      expect(localStorage.getItem("libredb_history")).toBeNull();
      expect(localStorage.getItem("libredb_active_connection_id")).toBeNull();
      expect(localStorage.getItem(workspaceTabsKey(FORM_CONNECTION.id))).toBeNull();
      expect(localStorage.getItem("libredb_workspace_owner")).toBe(USERNAME);

      // A change after the sign-in pushes this account's copy, never the previous one.
      act(() => {
        window.dispatchEvent(new CustomEvent("libredb-storage-change", { detail: { collection: "connections" } }));
      });
      await waitFor(
        () => {
          expect(calledPaths(fetchMock)).toContain("/api/storage/connections");
        },
        { timeout: 3000 },
      );
      expect(sentBodies(fetchMock).some((body) => body.includes(FORM_CONNECTION.password))).toBe(false);
    });

    test("a copy with no owner that was already handed to a server account is cleared", async () => {
      seedPreviousCopy(null, true);
      const fetchMock = setupServerMode({ "/api/storage": { ok: true, status: 200, json: {} } });

      const { result } = renderSync();
      await waitFor(() => {
        expect(result.current.isReady).toBe(true);
      });

      expect(localStorage.getItem("libredb_connections")).toBeNull();
      expect(localStorage.getItem("libredb_history")).toBeNull();
      expect(localStorage.getItem("libredb_active_connection_id")).toBeNull();
      expect(localStorage.getItem(workspaceTabsKey(FORM_CONNECTION.id))).toBeNull();
      expect(localStorage.getItem("libredb_workspace_owner")).toBe(USERNAME);
      expect(sentBodies(fetchMock).some((body) => body.includes(FORM_CONNECTION.password))).toBe(false);
    });

    test("a local-mode copy never handed to a server account is sent to the signed-in account", async () => {
      seedPreviousCopy(null, false);
      const fetchMock = setupServerMode({ "/api/storage": { ok: true, status: 200, json: {} } });

      const { result } = renderSync();
      await waitFor(() => {
        expect(result.current.isReady).toBe(true);
      });

      expect(calledPaths(fetchMock)).toContain("/api/storage/connections");
      expect(sentBodies(fetchMock).some((body) => body.includes(FORM_CONNECTION.id))).toBe(true);
      expect(JSON.parse(localStorage.getItem("libredb_connections")!)).toEqual([FORM_CONNECTION]);
      expect(localStorage.getItem(workspaceTabsKey(FORM_CONNECTION.id))).not.toBeNull();
      expect(localStorage.getItem("libredb_workspace_owner")).toBe(USERNAME);
    });

    test("the same account keeps its copy, and a collection the server lacks stays local", async () => {
      seedPreviousCopy(USERNAME, true);
      const fetchMock = setupServerMode({
        "/api/storage": { ok: true, status: 200, json: { history: [{ id: "server-h1", query: "SELECT 3" }] } },
      });

      const { result } = renderSync();
      await waitFor(() => {
        expect(result.current.isReady).toBe(true);
      });

      expect(JSON.parse(localStorage.getItem("libredb_connections")!)).toEqual([FORM_CONNECTION]);
      expect(JSON.parse(localStorage.getItem("libredb_history")!)).toEqual([{ id: "server-h1", query: "SELECT 3" }]);
      expect(localStorage.getItem("libredb_active_connection_id")).toBe(FORM_CONNECTION.id);
      expect(localStorage.getItem(workspaceTabsKey(FORM_CONNECTION.id))).not.toBeNull();
      expect(localStorage.getItem("libredb_workspace_owner")).toBe(USERNAME);
    });

    for (const [what, account] of [
      ["an unreadable signed-in account never starts the sync", { status: 503, json: { error: "down" } }],
      [
        "a signed-in answer without a username holds the page the same way",
        { status: 200, json: { authenticated: true, user: {} } },
      ],
    ] as const) {
      test(what, async () => {
        seedPreviousCopy(PREVIOUS, true);
        const fetchMock = mockGlobalFetch({
          "/api/storage/config": { ok: true, status: 200, json: { provider: "postgres", serverMode: true } },
          "/api/auth/me": account,
          "/api/storage": { ok: true, status: 200, json: {} },
        });

        const { result } = renderSync();
        await waitFor(() => expect(document.querySelector('[role="alert"]')).not.toBeNull());

        act(() => {
          window.dispatchEvent(new CustomEvent("libredb-storage-change", { detail: { collection: "connections" } }));
        });
        await act(async () => await new Promise((r) => setTimeout(r, 700)));

        expect(result.current).toBeNull();
        expect(calledPaths(fetchMock).filter((p) => p.startsWith("/api/storage"))).toEqual(["/api/storage/config"]);
        expect(localStorage.getItem("libredb_workspace_owner")).toBe(PREVIOUS);
      });
    }

    test("a start whose first request names another account than the session's reloads and sends nothing", async () => {
      const original = window.location.reload;
      const reload = mock(() => {});
      Object.defineProperty(window.location, "reload", { value: reload, configurable: true });
      try {
        seedPreviousCopy(USERNAME, true);
        // Another tab signed in as someone else after this page's gate claimed the copy: the proxy refuses every
        // request that names the account this tab claimed for, and the tab reloads on that refusal.
        const fetchMock = setupServerMode({
          "/api/storage/owner": {
            status: 409,
            json: { error: "Another account is signed in", code: "WORKSPACE_OWNER_MISMATCH", statusCode: 409 },
          },
        });

        renderSync();
        await waitFor(() => {
          expect(reload).toHaveBeenCalledTimes(1);
        });

        expect(localStorage.getItem("libredb_workspace_owner")).toBe(USERNAME);
        expect(calledPaths(fetchMock).filter((p) => p.startsWith("/api/storage"))).toEqual([
          "/api/storage/config",
          "/api/storage/owner",
        ]);
      } finally {
        Object.defineProperty(window.location, "reload", { value: original, configurable: true });
      }
    });

    test("local mode clears nothing and records no owner", async () => {
      seedPreviousCopy(PREVIOUS, true);
      setupLocalMode();

      const { result } = renderSync();
      await waitFor(() => {
        expect(result.current.isReady).toBe(true);
      });

      expect(JSON.parse(localStorage.getItem("libredb_connections")!)).toEqual([FORM_CONNECTION]);
      expect(localStorage.getItem(workspaceTabsKey(FORM_CONNECTION.id))).not.toBeNull();
      expect(localStorage.getItem("libredb_workspace_owner")).toBe(PREVIOUS);
    });

    test("local mode on a fresh browser writes no owner", async () => {
      setupLocalMode();

      const { result } = renderSync();
      await waitFor(() => {
        expect(result.current.isReady).toBe(true);
      });

      expect(localStorage.getItem("libredb_workspace_owner")).toBeNull();
    });
  });

  // ── Sign-out ──────────────────────────────────────────────────────────

  describe("sign-out", () => {
    /** Server mode with the collection routes ahead of the catch-all `/api/storage` pull. */
    function setupSignOut(collectionRoutes: Parameters<typeof mockGlobalFetch>[0]) {
      return mockGlobalFetch({
        "/api/storage/config": { ok: true, status: 200, json: { provider: "postgres", serverMode: true } },
        ...SIGNED_IN,
        ...collectionRoutes,
      });
    }

    /** POST /api/auth/logout as the sign-out paths send it; `status` is what the server answers. */
    function signOutAnswering(status: number, during: () => void = () => {}) {
      return async () => {
        during();
        return new Response(JSON.stringify({ success: status === 200 }), { status });
      };
    }

    test("pushes a pending change, then ends the session, then clears the browser copy", async () => {
      localStorage.setItem("libredb_workspace_owner", USERNAME);
      localStorage.setItem("libredb_server_migrated", "2026-10-01");
      const order: string[] = [];
      setupSignOut({
        "/api/storage/history": () => {
          order.push(`push:${localStorage.getItem("libredb_workspace_owner")}`);
          return { ok: true, status: 200, json: { ok: true } };
        },
        "/api/storage": { ok: true, status: 200, json: {} },
      });

      const { result } = renderSync();
      await waitFor(() => {
        expect(result.current.isReady).toBe(true);
      });

      act(() => {
        window.dispatchEvent(new CustomEvent("libredb-storage-change", { detail: { collection: "history" } }));
      });
      // Inside the debounce window: the push is still pending when the sign-out starts.
      await act(async () => {
        await releaseAccountWorkspace(
          signOutAnswering(200, () => order.push(`sign-out:${localStorage.getItem("libredb_workspace_owner")}`)),
        );
      });
      order.push(`cleared:${localStorage.getItem("libredb_workspace_owner")}`);

      expect(order).toEqual([`push:${USERNAME}`, `sign-out:${USERNAME}`, "cleared:null"]);
    });

    test("waits for a push already in flight before the session ends", async () => {
      localStorage.setItem("libredb_workspace_owner", USERNAME);
      localStorage.setItem("libredb_server_migrated", "2026-10-01");
      let started = false;
      let landed = false;
      let landedAtSignOut = null as boolean | null;
      setupSignOut({
        "/api/storage/history": async () => {
          started = true;
          await new Promise((r) => setTimeout(r, 150));
          landed = true;
          return { ok: true, status: 200, json: { ok: true } };
        },
        "/api/storage": { ok: true, status: 200, json: {} },
      });

      const { result } = renderSync();
      await waitFor(() => {
        expect(result.current.isReady).toBe(true);
      });

      act(() => {
        window.dispatchEvent(new CustomEvent("libredb-storage-change", { detail: { collection: "history" } }));
      });
      await waitFor(() => {
        expect(started).toBe(true);
      });
      await act(async () => {
        await releaseAccountWorkspace(signOutAnswering(200, () => (landedAtSignOut = landed)));
      });

      expect(landedAtSignOut).toBe(true);
      expect(localStorage.getItem("libredb_workspace_owner")).toBeNull();
    });

    test("a pending push that does not land still ends the session and keeps the copy for this account", async () => {
      localStorage.setItem("libredb_workspace_owner", USERNAME);
      localStorage.setItem("libredb_server_migrated", "2026-10-01");
      let signedOut = false;
      setupSignOut({
        "/api/storage/history": { ok: false, status: 500, json: { error: "Write failed" } },
        "/api/storage": { ok: true, status: 200, json: {} },
      });

      const { result } = renderSync();
      await waitFor(() => {
        expect(result.current.isReady).toBe(true);
      });

      act(() => {
        window.dispatchEvent(new CustomEvent("libredb-storage-change", { detail: { collection: "history" } }));
      });
      let outcome: Awaited<ReturnType<typeof releaseAccountWorkspace>> | null = null;
      await act(async () => {
        outcome = await releaseAccountWorkspace(signOutAnswering(200, () => (signedOut = true)));
      });

      expect(outcome).toMatchObject({ signedOut: true, changesKept: true });
      expect(signedOut).toBe(true);
      expect(localStorage.getItem("libredb_workspace_owner")).toBe(USERNAME);
    });

    /** Signs out of a mounted sync whose pending `history` push does not land; the copy is kept. */
    async function signOutKeepingHistory() {
      localStorage.setItem("libredb_workspace_owner", USERNAME);
      localStorage.setItem("libredb_server_migrated", "2026-10-01");
      localStorage.setItem("libredb_history", JSON.stringify([{ id: "kept", query: "SELECT 'kept'" }]));
      setupSignOut({
        "/api/storage/history": { ok: false, status: 503, json: { error: "Storage unreachable" } },
        "/api/storage": { ok: true, status: 200, json: {} },
      });
      const first = renderSync();
      await waitFor(() => {
        expect(first.result.current.isReady).toBe(true);
      });
      act(() => {
        window.dispatchEvent(new CustomEvent("libredb-storage-change", { detail: { collection: "history" } }));
      });
      let outcome: Awaited<ReturnType<typeof releaseAccountWorkspace>> | null = null;
      await act(async () => {
        outcome = await releaseAccountWorkspace(signOutAnswering(200));
      });
      expect(outcome).toMatchObject({ signedOut: true, changesKept: true });
      first.unmount();
      restoreGlobalFetch();
      // The next sign-in loads a new page, which holds no claim yet.
      holdWorkspaceOwner(null);
    }

    test("changes a sign-out could not push are pushed at the same account's next sign-in, before the pull", async () => {
      mockStorage.getHistory.mockImplementation(() => JSON.parse(localStorage.getItem("libredb_history") ?? "[]"));
      try {
        await signOutKeepingHistory();

        const order: string[] = [];
        const fetchMock = setupSignOut({
          "/api/storage/history": async (req: Request) => {
            order.push(`push:${await req.text()}`);
            return { ok: true, status: 200, json: { ok: true } };
          },
          "/api/storage": () => {
            order.push("pull");
            return { ok: true, status: 200, json: { history: [{ id: "server", query: "SELECT 'server'" }] } };
          },
        });
        const second = renderSync();
        await waitFor(() => {
          expect(second.result.current.isReady).toBe(true);
        });

        expect(order).toHaveLength(2);
        expect(order[0]).toContain("kept");
        expect(order[1]).toBe("pull");
        // Pushed once: nothing is left to push at a later sign-in.
        expect(localStorage.getItem("libredb_unsaved_collections")).toBeNull();
      } finally {
        mockStorage.getHistory.mockImplementation(() => []);
      }
    });

    test("kept changes that still cannot be pushed at the next sign-in are not replaced by the pull", async () => {
      await signOutKeepingHistory();

      setupSignOut({
        "/api/storage/history": { ok: false, status: 503, json: { error: "Storage unreachable" } },
        "/api/storage": { ok: true, status: 200, json: { history: [{ id: "server", query: "SELECT 'server'" }] } },
      });
      const second = renderSync();
      await waitFor(() => {
        expect(second.result.current.isReady).toBe(true);
      });

      expect(localStorage.getItem("libredb_history")).toContain("kept");
    });

    test("a different account signing in drops the kept changes with the rest of the copy", async () => {
      await signOutKeepingHistory();

      const fetchMock = mockGlobalFetch({
        "/api/storage/config": { ok: true, status: 200, json: { provider: "postgres", serverMode: true } },
        "/api/auth/me": { ok: true, status: 200, json: { user: { username: "other@libredb.org" } } },
        "/api/storage": { ok: true, status: 200, json: {} },
      });
      const second = renderSync();
      await waitFor(() => {
        expect(second.result.current.isReady).toBe(true);
      });

      expect(calledPaths(fetchMock)).not.toContain("/api/storage/history");
      expect(localStorage.getItem("libredb_history")).toBeNull();
      expect(localStorage.getItem("libredb_unsaved_collections")).toBeNull();
    });

    test("a sign-out the server refused after a push that did not land keeps the change recorded until it lands", async () => {
      localStorage.setItem("libredb_workspace_owner", USERNAME);
      localStorage.setItem("libredb_server_migrated", "2026-10-01");
      let storeDown = true;
      setupSignOut({
        "/api/storage/history": () =>
          storeDown
            ? { ok: false, status: 503, json: { error: "Storage unreachable" } }
            : { ok: true, status: 200, json: { ok: true } },
        "/api/storage": { ok: true, status: 200, json: {} },
      });
      const { result } = renderSync();
      await waitFor(() => {
        expect(result.current.isReady).toBe(true);
      });

      act(() => {
        window.dispatchEvent(new CustomEvent("libredb-storage-change", { detail: { collection: "history" } }));
      });
      let outcome: Awaited<ReturnType<typeof releaseAccountWorkspace>> | null = null;
      await act(async () => {
        outcome = await releaseAccountWorkspace(signOutAnswering(500));
      });

      // The session goes on, and this page pushes the change itself; closed before that, the next load does.
      expect(outcome).toMatchObject({ signedOut: false });
      expect(localStorage.getItem("libredb_unsaved_collections")).toBe(JSON.stringify(["history"]));

      storeDown = false;
      await waitFor(() => expect(localStorage.getItem("libredb_unsaved_collections")).toBeNull(), { timeout: 4000 });
    });

    test("a pending push refused because the session had ended keeps the copy for this account", async () => {
      localStorage.setItem("libredb_workspace_owner", USERNAME);
      localStorage.setItem("libredb_server_migrated", "2026-10-01");
      localStorage.setItem("libredb_connections", JSON.stringify([{ id: "c1", password: "pw" }]));
      let sessionEnded = false;
      let signedOut = false;
      setupSignOut({
        "/api/auth/me": () =>
          sessionEnded ? { ok: false, status: 401, json: { authenticated: false } } : SIGNED_IN["/api/auth/me"],
        "/api/storage/history": () => {
          sessionEnded = true;
          return { ok: false, status: 401, json: { error: "Session expired. Sign in again.", code: "AUTH_REQUIRED" } };
        },
        "/api/storage": { ok: true, status: 200, json: {} },
      });

      const { result } = renderSync();
      await waitFor(() => {
        expect(result.current.isReady).toBe(true);
      });

      act(() => {
        window.dispatchEvent(new CustomEvent("libredb-storage-change", { detail: { collection: "history" } }));
      });
      let outcome: Awaited<ReturnType<typeof releaseAccountWorkspace>> | null = null;
      await act(async () => {
        outcome = await releaseAccountWorkspace(signOutAnswering(200, () => (signedOut = true)));
      });

      expect(outcome).toMatchObject({ signedOut: true, changesKept: true });
      expect(signedOut).toBe(false);
      expect(localStorage.getItem("libredb_connections")).not.toBeNull();
      expect(localStorage.getItem("libredb_workspace_owner")).toBe(USERNAME);
      expect(localStorage.getItem("libredb_unsaved_collections")).toBe(JSON.stringify(["history"]));
    });

    test("a retry armed while the sign-out waited for a failing push sends nothing afterwards", async () => {
      localStorage.setItem("libredb_workspace_owner", USERNAME);
      localStorage.setItem("libredb_server_migrated", "2026-10-01");
      let pushes = 0;
      let started = false;
      setupSignOut({
        "/api/storage/history": async () => {
          pushes += 1;
          started = true;
          await new Promise((r) => setTimeout(r, 100));
          return { ok: false, status: 503, json: { error: "Storage unreachable" } };
        },
        "/api/storage": { ok: true, status: 200, json: {} },
      });

      const { result } = renderSync();
      await waitFor(() => {
        expect(result.current.isReady).toBe(true);
      });

      act(() => {
        window.dispatchEvent(new CustomEvent("libredb-storage-change", { detail: { collection: "history" } }));
      });
      await waitFor(() => {
        expect(started).toBe(true);
      });
      await act(async () => {
        await releaseAccountWorkspace(signOutAnswering(200));
      });
      const atSignOut = pushes;
      await act(async () => await new Promise((r) => setTimeout(r, 2500)));

      expect(atSignOut).toBe(2);
      expect(pushes).toBe(atSignOut);
    });

    test("pushes nothing after the browser copy is cleared", async () => {
      localStorage.setItem("libredb_workspace_owner", USERNAME);
      localStorage.setItem("libredb_server_migrated", "2026-10-01");
      const fetchMock = setupServerMode({ "/api/storage": { ok: true, status: 200, json: {} } });

      const { result } = renderSync();
      await waitFor(() => {
        expect(result.current.isReady).toBe(true);
      });

      await act(async () => {
        await releaseAccountWorkspace(signOutAnswering(200));
      });
      act(() => {
        window.dispatchEvent(new CustomEvent("libredb-storage-change", { detail: { collection: "connections" } }));
      });
      await act(async () => await new Promise((r) => setTimeout(r, 700)));

      expect(calledPaths(fetchMock)).not.toContain("/api/storage/connections");
    });

    test("a sign-out the server refused keeps the copy and pushes the changes made meanwhile", async () => {
      localStorage.setItem("libredb_workspace_owner", USERNAME);
      localStorage.setItem("libredb_server_migrated", "2026-10-01");
      const pushed: string[] = [];
      setupSignOut({
        "/api/storage/history": () => {
          pushed.push("history");
          return { ok: true, status: 200, json: { ok: true } };
        },
        "/api/storage/connections": () => {
          pushed.push("connections");
          return { ok: true, status: 200, json: { ok: true } };
        },
        "/api/storage": { ok: true, status: 200, json: {} },
      });

      const { result } = renderSync();
      await waitFor(() => {
        expect(result.current.isReady).toBe(true);
      });

      // A change made while the sign-out request is out is held, not pushed and not dropped.
      await act(async () => {
        await releaseAccountWorkspace(
          signOutAnswering(500, () => {
            window.dispatchEvent(new CustomEvent("libredb-storage-change", { detail: { collection: "history" } }));
          }),
        );
      });
      expect(localStorage.getItem("libredb_workspace_owner")).toBe(USERNAME);
      await waitFor(
        () => {
          expect(pushed).toContain("history");
        },
        { timeout: 3000 },
      );

      // And the session goes on syncing as before.
      act(() => {
        window.dispatchEvent(new CustomEvent("libredb-storage-change", { detail: { collection: "connections" } }));
      });
      await waitFor(
        () => {
          expect(pushed).toContain("connections");
        },
        { timeout: 3000 },
      );
    });

    test("a sign-out the server refused keeps a refused collection recorded for a reload", async () => {
      localStorage.setItem("libredb_workspace_owner", USERNAME);
      localStorage.setItem("libredb_server_migrated", "2026-10-01");
      setupSignOut({
        "/api/storage/connections": { ok: false, status: 400, json: { error: "Value cannot be sealed" } },
        "/api/storage": { ok: true, status: 200, json: {} },
      });

      const { result } = renderSync();
      await waitFor(() => expect(result.current.isReady).toBe(true));
      act(() => {
        window.dispatchEvent(new CustomEvent("libredb-storage-change", { detail: { collection: "connections" } }));
      });
      await waitFor(() => expect(result.current.syncError).toBe("Value cannot be sealed"), { timeout: 3000 });

      await act(async () => {
        await releaseAccountWorkspace(signOutAnswering(500));
      });

      expect(localStorage.getItem("libredb_workspace_owner")).toBe(USERNAME);
      expect(JSON.parse(localStorage.getItem("libredb_unsaved_collections")!)).toEqual(["connections", "connections:"]);
    });

    test("a sign-out the server refused, with nothing held, pushes nothing", async () => {
      localStorage.setItem("libredb_workspace_owner", USERNAME);
      localStorage.setItem("libredb_server_migrated", "2026-10-01");
      const fetchMock = setupServerMode({ "/api/storage": { ok: true, status: 200, json: {} } });

      const { result } = renderSync();
      await waitFor(() => {
        expect(result.current.isReady).toBe(true);
      });

      await act(async () => {
        await releaseAccountWorkspace(signOutAnswering(500));
      });
      await act(async () => await new Promise((r) => setTimeout(r, 700)));

      expect(
        calledPaths(fetchMock).filter(
          (p) => p.startsWith("/api/storage/") && p !== "/api/storage/config" && p !== "/api/storage/owner",
        ),
      ).toEqual([]);
    });

    test("a sign-out while the first pull is out leaves the browser copy cleared", async () => {
      localStorage.setItem("libredb_workspace_owner", USERNAME);
      localStorage.setItem("libredb_server_migrated", "2026-10-01");
      let pullStarted = false;
      let answerPull: () => void = () => {};
      setupSignOut({
        "/api/storage": () =>
          new Promise((resolve) => {
            pullStarted = true;
            answerPull = () => resolve({ ok: true, status: 200, json: { connections: [{ id: "server-c1" }] } });
          }),
      });

      const { result } = renderSync();
      await waitFor(() => {
        expect(result.current.isServerMode).toBe(true);
        expect(pullStarted).toBe(true);
      });
      await act(async () => {
        await releaseAccountWorkspace(signOutAnswering(200));
      });
      await act(async () => {
        answerPull();
        await new Promise((r) => setTimeout(r, 10));
      });

      expect(result.current.isReady).toBe(true);
      expect(localStorage.getItem("libredb_connections")).toBeNull();
      expect(localStorage.getItem("libredb_workspace_owner")).toBeNull();
    });

    test("whatever is written after a sign-out never reaches the next account", async () => {
      const PREVIOUS = "admin@libredb.org";
      localStorage.setItem("libredb_workspace_owner", PREVIOUS);
      localStorage.setItem("libredb_server_migrated", "2026-10-01");
      mockGlobalFetch({
        "/api/storage/config": { ok: true, status: 200, json: { provider: "postgres", serverMode: true } },
        "/api/auth/me": { ok: true, status: 200, json: { user: { username: PREVIOUS } } },
        "/api/storage": { ok: true, status: 200, json: {} },
      });
      const first = renderSync();
      await waitFor(() => {
        expect(first.result.current.isReady).toBe(true);
      });
      await act(async () => {
        await releaseAccountWorkspace(signOutAnswering(200));
      });

      // A query that finishes after the sign-out, in this tab or one still open, writes the copy.
      localStorage.setItem("libredb_history", JSON.stringify([{ id: "h1", query: "SELECT * FROM prior_account" }]));
      first.unmount();
      // The next sign-in loads a new page, which holds no claim yet.
      holdWorkspaceOwner(null);

      const bodies: string[] = [];
      const fetchMock = mockGlobalFetch({
        "/api/storage/config": { ok: true, status: 200, json: { provider: "postgres", serverMode: true } },
        ...SIGNED_IN,
        "/api/storage/": async (req: Request) => {
          bodies.push(await req.text());
          return { ok: true, status: 200, json: { ok: true } };
        },
        "/api/storage": { ok: true, status: 200, json: {} },
      });
      const second = renderSync();
      await waitFor(() => {
        expect(second.result.current.isReady).toBe(true);
      });

      expect(bodies.some((body) => body.includes("prior_account"))).toBe(false);
      expect(localStorage.getItem("libredb_history")).toBeNull();
      expect(localStorage.getItem("libredb_workspace_owner")).toBe(USERNAME);
    });
  });
});
