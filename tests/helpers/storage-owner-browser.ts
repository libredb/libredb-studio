/**
 * A browser and a storage server for the tests of `useStorageSync` around rows filed under an earlier key: the real
 * hook and storage facade over a server that answers as the storage routes do, 409 while the rows wait and the moved
 * rows once they moved. Call `openOwnerServer` once per test file.
 */
import { afterEach, beforeEach, expect, mock } from "bun:test";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { WorkspaceOwnerGate } from "@/components/auth/WorkspaceOwnerGate";
import { useStorageSync } from "@/hooks/use-storage-sync";
import { holdWorkspaceOwner } from "@/lib/config/base-path";
import { storage } from "@/lib/storage";
import { releaseAccountWorkspace } from "@/lib/storage/sign-out";
import type { SessionOwnerClaim, SessionOwnerState } from "@/lib/storage/session-owner";
import { mockGlobalFetch, restoreGlobalFetch, type MockFetchResponse } from "./mock-fetch";

export const USERNAME = "ada@example.com";
export const EARLIER_KEY = "ada@example.com";
export const HELD_KEY = "libredb_owner_hold";
export const UNSAVED_KEY = "libredb_unsaved_collections";
export const MIGRATED_KEY = "libredb_server_migrated";
export const OWNER_KEY = "libredb_workspace_owner";

/** Makes the browser copy one that has already pulled the account's server rows, as an earlier load left it. */
export function heldCopy(username = USERNAME): void {
  localStorage.setItem(OWNER_KEY, username);
  localStorage.setItem(MIGRATED_KEY, "2026-12-01");
  localStorage.setItem("libredb_server_rows_held", username);
}

export const query = (id: string) => ({
  id,
  name: id,
  query: `SELECT '${id}'`,
  createdAt: "2026-12-01",
  updatedAt: "2026-12-01",
});

/** Longer than the sync's debounce, so a push it armed would have been sent. */
export const pastDebounce = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 700)));

export const claim = (state: SessionOwnerClaim["state"], legacyKey = EARLIER_KEY): SessionOwnerClaim => ({
  legacyKey,
  state,
  offeredAt: "2026-12-16T09:00:00.000Z",
  decidedAt: state === "pending" ? null : "2026-12-16T10:00:00.000Z",
});

interface Server {
  owner: SessionOwnerState;
  /** What GET /api/storage/owner answers in place of `owner`, such as a failure. */
  ownerAnswer: (() => MockFetchResponse | Promise<MockFetchResponse>) | null;
  /** What PUT /api/storage/<collection> answers in place of saving. */
  pushAnswer: (() => MockFetchResponse | Promise<MockFetchResponse>) | null;
  /** What GET /api/storage answers in place of the rows. */
  pullAnswer: (() => MockFetchResponse | Promise<MockFetchResponse>) | null;
  username: string;
  rows: Record<string, unknown>;
  /** The seed connections GET /api/connections/managed serves. */
  seeds: unknown[];
  /** The storage requests it was sent, in order. */
  requests: string[];
}

export let server: Server;
export const MOVE_KEY = "libredb_pulled_move";
export const reload = mock(() => {});
const originalReload = window.location.reload;

async function answer(req: Request): Promise<MockFetchResponse> {
  const { pathname } = new URL(req.url);
  if (pathname === "/api/storage/config") return { json: { provider: "sqlite", serverMode: true } };
  if (pathname === "/api/auth/me") return { json: { user: { username: server.username, role: "user" } } };
  if (pathname === "/api/connections/managed") return { json: { connections: server.seeds } };
  if (pathname === "/api/db/health") return { json: { status: "healthy" } };
  server.requests.push(`${req.method} ${pathname}`);
  if (pathname === "/api/storage/owner") return server.ownerAnswer?.() ?? { json: server.owner };
  if (server.owner.state !== "ready") {
    const code = server.owner.state === "pending" ? "STORAGE_OWNER_PENDING" : "STORAGE_OWNER_ISSUER";
    return { status: 409, json: { error: "Refused", code, statusCode: 409 } };
  }
  if (pathname === "/api/storage" && server.pullAnswer !== null) return server.pullAnswer();
  if (pathname === "/api/storage") return { json: server.rows };
  if (server.pushAnswer !== null) return server.pushAnswer();
  const { data } = (await req.json()) as { data: unknown };
  server.rows[pathname.slice("/api/storage/".length)] = data;
  return { json: { ok: true } };
}

export const savedIds = () => storage.getSavedQueries().map(({ id }) => id);
export const serverIds = () => (server.rows.saved_queries as { id: string }[] | undefined)?.map(({ id }) => id);

/** Loads the page: a new tab holds no claim of its own yet. */
export async function load() {
  cleanup();
  holdWorkspaceOwner(null);
  server.requests = [];
  const { result } = renderHook(() => useStorageSync(), { wrapper: WorkspaceOwnerGate });
  await waitFor(() => expect(result.current.isReady).toBe(true));
  return result;
}

export const save = (id: string) => act(() => storage.saveQuery(query(id) as never));

/** Signs out as the editor and the admin dashboard do. */
export async function signOut(status = 200) {
  let result!: Awaited<ReturnType<typeof releaseAccountWorkspace>>;
  await act(async () => {
    result = await releaseAccountWorkspace(async () => new Response("{}", { status }));
  });
  return result;
}

/** The decision for the caller: the earlier rows are served from now on. */
export function approve() {
  server.owner = { state: "ready", claims: [claim("moved")] };
  server.rows = { saved_queries: [query("moved")] };
}

export function openOwnerServer(): void {
  beforeEach(() => {
    localStorage.clear();
    reload.mockClear();
    Object.defineProperty(window.location, "reload", { value: reload, configurable: true });
    server = {
      owner: { state: "pending", claims: [claim("pending")] },
      ownerAnswer: null,
      pullAnswer: null,
      pushAnswer: null,
      username: USERNAME,
      rows: {},
      seeds: [],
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
}

/** Lets `ms` pass, so a timer due in it has fired. */
export const wait = (ms: number) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));

export const down = (): MockFetchResponse => ({ status: 503, json: { error: "down" } });
