import "../setup-dom";

import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { useStorageSync } from "@/hooks/use-storage-sync";
import { holdWorkspaceOwner } from "@/lib/config/base-path";
import { storage } from "@/lib/storage";
import { releaseAccountWorkspace } from "@/lib/storage/sign-out";
import type { SessionOwnerClaim, SessionOwnerState } from "@/lib/storage/session-owner";
import { mockGlobalFetch, restoreGlobalFetch, type MockFetchResponse } from "../helpers/mock-fetch";

/**
 * The sync of a browser whose user's earlier rows wait for a decision, over the real storage facade and a server that
 * answers as the storage routes do: 409 while they wait, the moved rows once they moved (docs/STORAGE.md, While saved
 * work waits for a decision).
 */

const USERNAME = "ada@example.com";
const EARLIER_KEY = "ada@example.com";
const HELD_KEY = "libredb_owner_hold";
const UNSAVED_KEY = "libredb_unsaved_collections";
const MIGRATED_KEY = "libredb_server_migrated";

const query = (id: string) => ({
  id,
  name: id,
  query: `SELECT '${id}'`,
  createdAt: "2026-12-01",
  updatedAt: "2026-12-01",
});

/** Longer than the sync's debounce, so a push it armed would have been sent. */
const pastDebounce = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 700)));

const claim = (state: SessionOwnerClaim["state"], legacyKey = EARLIER_KEY): SessionOwnerClaim => ({
  legacyKey,
  state,
  offeredAt: "2026-12-16T09:00:00.000Z",
  decidedAt: state === "pending" ? null : "2026-12-16T10:00:00.000Z",
});

interface Server {
  owner: SessionOwnerState;
  /** What GET /api/storage/owner answers in place of `owner`, such as a failure. */
  ownerAnswer: (() => MockFetchResponse | Promise<MockFetchResponse>) | null;
  /** What GET /api/storage answers in place of the rows. */
  pullAnswer: (() => MockFetchResponse | Promise<MockFetchResponse>) | null;
  username: string;
  rows: Record<string, unknown>;
  /** The storage requests it was sent, in order. */
  requests: string[];
}

let server: Server;
const reload = mock(() => {});
const originalReload = window.location.reload;

async function answer(req: Request): Promise<MockFetchResponse> {
  const { pathname } = new URL(req.url);
  if (pathname === "/api/storage/config") return { json: { provider: "sqlite", serverMode: true } };
  if (pathname === "/api/auth/me") return { json: { user: { username: server.username, role: "user" } } };
  server.requests.push(`${req.method} ${pathname}`);
  if (pathname === "/api/storage/owner") return server.ownerAnswer?.() ?? { json: server.owner };
  if (server.owner.state !== "ready") {
    const code = server.owner.state === "pending" ? "STORAGE_OWNER_PENDING" : "STORAGE_OWNER_ISSUER";
    return { status: 409, json: { error: "Refused", code, statusCode: 409 } };
  }
  if (pathname === "/api/storage" && server.pullAnswer !== null) return server.pullAnswer();
  if (pathname === "/api/storage") return { json: server.rows };
  if (pathname === "/api/storage/migrate") {
    Object.assign(server.rows, await req.json());
    return { json: { ok: true } };
  }
  const { data } = (await req.json()) as { data: unknown };
  server.rows[pathname.slice("/api/storage/".length)] = data;
  return { json: { ok: true } };
}

const savedIds = () => storage.getSavedQueries().map(({ id }) => id);
const serverIds = () => (server.rows.saved_queries as { id: string }[] | undefined)?.map(({ id }) => id);

/** Loads the page: a new tab holds no claim of its own yet. */
async function load() {
  cleanup();
  holdWorkspaceOwner(null);
  server.requests = [];
  const { result } = renderHook(() => useStorageSync());
  await waitFor(() => expect(result.current.isReady).toBe(true));
  return result;
}

const save = (id: string) => act(() => storage.saveQuery(query(id) as never));

/** Signs out as the editor and the admin dashboard do. */
async function signOut(status = 200) {
  let result!: Awaited<ReturnType<typeof releaseAccountWorkspace>>;
  await act(async () => {
    result = await releaseAccountWorkspace(async () => new Response("{}", { status }));
  });
  return result;
}

/** The decision for the caller: the earlier rows are served from now on. */
function approve() {
  server.owner = { state: "ready", claims: [claim("moved")] };
  server.rows = { saved_queries: [query("moved")] };
}

beforeEach(() => {
  localStorage.clear();
  reload.mockClear();
  Object.defineProperty(window.location, "reload", { value: reload, configurable: true });
  server = {
    owner: { state: "pending", claims: [claim("pending")] },
    ownerAnswer: null,
    pullAnswer: null,
    username: USERNAME,
    rows: {},
    requests: [],
  };
  mockGlobalFetch({ "/api/": answer });
});

afterEach(() => {
  cleanup();
  restoreGlobalFetch();
  holdWorkspaceOwner(null);
  Object.defineProperty(window.location, "reload", { value: originalReload, configurable: true });
});

describe("useStorageSync while the user's earlier rows wait for a decision", () => {
  test("a change made while waiting never replaces the rows that come back", async () => {
    await load();
    save("held");
    await pastDebounce();

    approve();
    await load();
    await pastDebounce();

    expect(serverIds()).toEqual(["moved"]);
    expect(savedIds()).toEqual(["moved"]);
  });

  test("a browser copy that was never migrated does not replace the rows that come back", async () => {
    storage.saveQuery(query("local") as never);
    await load();
    await pastDebounce();

    approve();
    await load();
    await pastDebounce();

    expect(serverIds()).toEqual(["moved"]);
    expect(savedIds()).toEqual(["moved"]);
  });

  test("only the owner is asked for, the notice names the key, and no error is shown", async () => {
    const result = await load();
    save("held");
    await pastDebounce();

    expect(server.requests).toEqual(["GET /api/storage/owner"]);
    expect(result.current.hold).toEqual({ reason: "pending", legacyKeys: [EARLIER_KEY] });
    expect(result.current.syncError).toBeNull();
    expect(result.current.isSyncing).toBe(false);
    expect(localStorage.getItem(HELD_KEY)).toBe("pending");
    expect(savedIds()).toEqual(["held"]);
  });

  test("once the rows moved, the pull runs alone, replaces the copy, and later changes are pushed", async () => {
    await load();
    save("held");
    act(() => storage.setConnectionOrder(["held"]));
    localStorage.removeItem(MIGRATED_KEY);

    approve();
    const result = await load();

    expect(server.requests).toEqual(["GET /api/storage/owner", "GET /api/storage"]);
    expect(result.current.hold).toBeNull();
    expect(savedIds()).toEqual(["moved"]);
    // A collection the server does not hold was changed while held, so it is dropped as well.
    expect(storage.getConnectionOrder()).toEqual([]);
    expect(localStorage.getItem(HELD_KEY)).toBeNull();
    expect(localStorage.getItem(UNSAVED_KEY)).toBeNull();
    expect(localStorage.getItem(MIGRATED_KEY)).not.toBeNull();

    save("later");
    await pastDebounce();
    expect([...serverIds()!].sort()).toEqual(["later", "moved"]);
  });

  test("a change made before the moved rows arrive is replaced by them", async () => {
    await load();
    approve();
    server.pullAnswer = () => {
      storage.saveQuery(query("early") as never);
      return { json: server.rows };
    };
    await load();
    await pastDebounce();

    expect(savedIds()).toEqual(["moved"]);
    expect(serverIds()).toEqual(["moved"]);
  });

  test("with every claim refused the copy is migrated, pushed and pulled, and the user is told once", async () => {
    storage.saveQuery(query("local") as never);
    await load();
    save("held");

    server.owner = { state: "ready", claims: [claim("refused")] };
    const result = await load();

    expect(server.requests).toEqual([
      "GET /api/storage/owner",
      "POST /api/storage/migrate",
      "PUT /api/storage/saved_queries",
      "GET /api/storage",
    ]);
    expect([...serverIds()!].sort()).toEqual(["held", "local"]);
    expect(localStorage.getItem(HELD_KEY)).toBeNull();
    expect(localStorage.getItem(UNSAVED_KEY)).toBeNull();
    expect(result.current.refusedKeys).toEqual([EARLIER_KEY]);

    expect((await load()).current.refusedKeys).toEqual([]);
    // A later refusal of another key is told too.
    server.owner.claims.push({ ...claim("refused", "ada"), decidedAt: "2026-12-17T10:00:00.000Z" });
    expect((await load()).current.refusedKeys).toEqual(["ada"]);
  });

  test("a copy already handed to the server is pushed too once every claim is refused", async () => {
    localStorage.setItem(MIGRATED_KEY, "2026-12-01");
    localStorage.setItem("libredb_workspace_owner", USERNAME);
    await load();
    save("held");

    server.owner = { state: "ready", claims: [claim("refused")] };
    await load();

    expect(server.requests).not.toContain("POST /api/storage/migrate");
    expect(serverIds()).toEqual(["held"]);
  });

  test("an account of another issuer sends nothing, and its copy never replaces rows that come back", async () => {
    server.owner = { state: "issuer", claims: [] };
    const result = await load();
    save("held");
    await pastDebounce();

    expect(server.requests).toEqual(["GET /api/storage/owner"]);
    expect(result.current.hold).toEqual({ reason: "issuer", legacyKeys: [] });
    expect(localStorage.getItem(HELD_KEY)).toBe("issuer");

    approve();
    await load();
    await pastDebounce();
    expect(serverIds()).toEqual(["moved"]);
  });

  test("another account signing in clears the copy and its record", async () => {
    await load();
    save("held");

    server.username = "grace@example.com";
    server.owner = { state: "ready", claims: [] };
    await load();

    expect(savedIds()).toEqual([]);
    expect(localStorage.getItem(HELD_KEY)).toBeNull();
    expect(serverIds()).toBeUndefined();
  });

  test("a user with no claims gets one read before the usual order", async () => {
    storage.saveQuery(query("local") as never);
    server.owner = { state: "ready", claims: [] };
    const result = await load();

    expect(server.requests).toEqual(["GET /api/storage/owner", "POST /api/storage/migrate", "GET /api/storage"]);
    expect(result.current.hold).toBeNull();
    expect(result.current.refusedKeys).toEqual([]);
  });

  test("a change made while the owner is asked for is sent only after the answer", async () => {
    server.owner = { state: "ready", claims: [] };
    let release = () => {};
    server.ownerAnswer = async () => {
      await new Promise<void>((resolve) => (release = resolve));
      return { json: server.owner };
    };
    const { result } = renderHook(() => useStorageSync());
    await waitFor(() => expect(result.current.isServerMode).toBe(true));
    save("early");
    await pastDebounce();

    expect(server.requests).toEqual(["GET /api/storage/owner"]);
    // Recorded, so a reload before the answer does not push it over rows that came back.
    expect(localStorage.getItem(HELD_KEY)).toBe("unread");

    release();
    await waitFor(() => expect(result.current.isReady).toBe(true));
    expect(serverIds()).toEqual(["early"]);
    expect(localStorage.getItem(HELD_KEY)).toBeNull();
  });

  test("a page left while the owner is asked for sends nothing more", async () => {
    let release = () => {};
    server.ownerAnswer = async () => {
      await new Promise<void>((resolve) => (release = resolve));
      return { json: { state: "ready", claims: [] } };
    };
    const { unmount } = renderHook(() => useStorageSync());
    await waitFor(() => expect(server.requests).toHaveLength(1));
    unmount();
    release();
    await pastDebounce();

    expect(server.requests).toEqual(["GET /api/storage/owner"]);
  });

  describe("when the server does not say", () => {
    const failures: [string, () => MockFetchResponse][] = [
      ["an error", () => ({ status: 500, json: { error: "down" } })],
      [
        "no answer",
        () => {
          throw new Error("network down");
        },
      ],
      ["a state this version does not know", () => ({ json: { state: "paused", claims: [] } })],
    ];
    test.each(failures)("%s holds the copy", async (_name, failure) => {
      server.ownerAnswer = failure;
      const result = await load();
      save("held");
      await pastDebounce();

      expect(server.requests).toEqual(["GET /api/storage/owner"]);
      expect(result.current.hold).toEqual({ reason: "unread", legacyKeys: [] });
      expect(localStorage.getItem(HELD_KEY)).toBe("unread");

      server.ownerAnswer = null;
      approve();
      await load();
      expect(serverIds()).toEqual(["moved"]);
      expect(savedIds()).toEqual(["moved"]);
    });

    test("the changes are pushed at the next load of a user with no claims", async () => {
      server.ownerAnswer = () => ({ status: 503 });
      await load();
      save("held");

      server.ownerAnswer = null;
      server.owner = { state: "ready", claims: [] };
      server.rows = { saved_queries: [query("server")] };
      localStorage.setItem(MIGRATED_KEY, "2026-12-01");
      await load();

      expect(server.requests).toEqual(["GET /api/storage/owner", "PUT /api/storage/saved_queries", "GET /api/storage"]);
      expect(serverIds()).toEqual(["held"]);
    });

    test("a sign-out sends nothing and keeps the changes for this account", async () => {
      server.ownerAnswer = () => ({ status: 503 });
      await load();
      save("held");
      // A reload keeps what the page before it recorded.
      await load();

      expect(await signOut()).toMatchObject({ signedOut: true, changesKept: true });
      expect(server.requests).toEqual(["GET /api/storage/owner"]);
      expect(savedIds()).toEqual(["held"]);
      expect(localStorage.getItem(HELD_KEY)).toBe("unread");
    });

    test.each([
      ["an error", () => ({ status: 500, json: { error: "down" } })],
      [
        "no answer",
        () => {
          throw new Error("network down");
        },
      ],
    ] as [string, () => MockFetchResponse][])(
      "the moved rows answering %s keep the copy held",
      async (_name, failure) => {
        await load();
        save("held");
        approve();
        server.pullAnswer = failure;
        const result = await load();
        save("more");
        await pastDebounce();

        expect(server.requests).toEqual(["GET /api/storage/owner", "GET /api/storage"]);
        expect(result.current.hold).toEqual({ reason: "unread", legacyKeys: [] });
        expect(result.current.syncError).toBeNull();
        expect(serverIds()).toEqual(["moved"]);

        server.pullAnswer = null;
        await load();
        expect(savedIds()).toEqual(["moved"]);
      },
    );

    test("the moved rows arriving after the copy was cleared write nothing", async () => {
      await load();
      approve();
      server.pullAnswer = () => {
        localStorage.clear();
        return { json: server.rows };
      };
      await load();

      expect(savedIds()).toEqual([]);
      expect(localStorage.getItem(HELD_KEY)).toBeNull();
    });
  });

  describe("sign-out", () => {
    test("while held it sends nothing, reports no unsaved change and clears the copy", async () => {
      await load();
      save("held");

      expect(await signOut()).toMatchObject({ signedOut: true, changesKept: false });
      expect(server.requests).toEqual(["GET /api/storage/owner"]);
      expect(savedIds()).toEqual([]);
      expect(localStorage.getItem(HELD_KEY)).toBeNull();
      expect(localStorage.getItem(UNSAVED_KEY)).toBeNull();
    });

    test("one the server refused leaves the copy held", async () => {
      await load();
      save("held");

      expect(await signOut(500)).toMatchObject({ signedOut: false });
      save("more");
      await pastDebounce();

      expect(server.requests).toEqual(["GET /api/storage/owner"]);
      expect(localStorage.getItem(HELD_KEY)).toBe("pending");
      expect(JSON.parse(localStorage.getItem(UNSAVED_KEY)!)).toEqual(["saved_queries"]);
    });

    test("from a page with no sync it clears a held copy", async () => {
      await load();
      save("held");
      cleanup();

      expect(await signOut()).toMatchObject({ signedOut: true, changesKept: false });
      expect(savedIds()).toEqual([]);
      expect(localStorage.getItem(HELD_KEY)).toBeNull();
    });

    test("a push it makes that finds the rows waiting does not stop it", async () => {
      server.owner = { state: "ready", claims: [] };
      await load();
      save("pending");
      server.owner = { state: "pending", claims: [claim("pending")] };

      expect(await signOut()).toMatchObject({ signedOut: true, changesKept: false });
      expect(savedIds()).toEqual([]);
    });
  });

  test.each(["pending", "issuer"] as const)("a push answered %s holds an open tab, with no retry", async (state) => {
    server.owner = { state: "ready", claims: [] };
    const result = await load();
    server.owner = { state, claims: [] };
    save("late");
    await pastDebounce();

    expect(result.current.hold).toEqual({ reason: state, legacyKeys: [] });
    expect(result.current.syncError).toBeNull();
    const sent = server.requests.length;
    save("more");
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 1300)));
    expect(server.requests).toHaveLength(sent);

    approve();
    await load();
    expect(serverIds()).toEqual(["moved"]);
  });

  test("a push of the first load that finds the rows waiting keeps the copy held", async () => {
    await load();
    save("held");
    localStorage.setItem(MIGRATED_KEY, "2026-12-01");
    // The answer of a server that has not seen the offer another one just recorded.
    server.ownerAnswer = () => ({ json: { state: "ready", claims: [] } });
    const result = await load();

    expect(result.current.hold).toEqual({ reason: "pending", legacyKeys: [] });
    expect(localStorage.getItem(HELD_KEY)).toBe("pending");
  });

  describe("asking again", () => {
    test("stays held while the decision is out", async () => {
      const result = await load();
      await act(() => result.current.checkHold());

      expect(reload).not.toHaveBeenCalled();
      expect(result.current.hold?.reason).toBe("pending");
      expect(server.requests).toEqual(["GET /api/storage/owner", "GET /api/storage/owner"]);
    });

    test("says when the server no longer answers", async () => {
      const result = await load();
      server.ownerAnswer = () => ({ status: 500 });
      await act(() => result.current.checkHold());

      expect(reload).not.toHaveBeenCalled();
      expect(result.current.hold?.reason).toBe("unread");
    });

    test("reloads the page once it is decided, with the copy still held for that load", async () => {
      const result = await load();
      save("held");
      approve();
      await act(() => result.current.checkHold());

      expect(reload).toHaveBeenCalledTimes(1);
      expect(localStorage.getItem(HELD_KEY)).toBe("pending");
      expect(server.requests).not.toContain("GET /api/storage");
    });
  });
});
