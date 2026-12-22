import "../setup-dom";

import { beforeEach, describe, expect, test } from "bun:test";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { WorkspaceOwnerGate } from "@/components/auth/WorkspaceOwnerGate";
import { useStorageSync } from "@/hooks/use-storage-sync";
import { holdWorkspaceOwner } from "@/lib/config/base-path";
import {
  approve,
  claim,
  down,
  EARLIER_KEY,
  HELD_KEY,
  load,
  MIGRATED_KEY,
  MOVE_KEY,
  openOwnerServer,
  pastDebounce,
  query,
  reload,
  save,
  savedIds,
  server,
  serverIds,
  signOut,
  UNSAVED_KEY,
  USERNAME,
  wait,
} from "../helpers/storage-owner-browser";

/** Which move a browser copy was pulled after, and a server that does not say (docs/STORAGE.md). */
openOwnerServer();

/** Waits for a retry of the owner read, the first of which comes after one second. */
const untilRetried = (assertion: () => void) => waitFor(assertion, { timeout: 4000 });
const sorted = (ids: string[] | undefined) => [...(ids ?? [])].sort();

describe("a user whose rows moved before", () => {
  beforeEach(async () => {
    approve();
    await load();
  });

  test("the copy names the move its rows were pulled after", () => {
    expect(JSON.parse(localStorage.getItem(MOVE_KEY)!)).toEqual([EARLIER_KEY, "2026-12-16T10:00:00.000Z"]);
  });

  test("an edit made over one failed owner read is pushed without a reload", async () => {
    server.ownerAnswer = down;
    const result = await load();
    save("edit");
    expect(result.current.hold?.reason).toBe("unread");

    server.ownerAnswer = null;
    await untilRetried(() => expect(sorted(serverIds())).toEqual(["edit", "moved"]));
    await waitFor(() => expect(localStorage.getItem(UNSAVED_KEY)).toBeNull());
    expect(result.current.hold).toBeNull();
    expect(server.requests).not.toContain("GET /api/storage");
    expect(reload).not.toHaveBeenCalled();

    save("later");
    await pastDebounce();
    expect(sorted(serverIds())).toEqual(["edit", "later", "moved"]);
  });

  test("an edit made over a failed owner read survives a reload", async () => {
    server.ownerAnswer = down;
    await load();
    save("edit");

    server.ownerAnswer = null;
    await load();
    expect(server.requests).toEqual(["GET /api/storage/owner", "PUT /api/storage/saved_queries", "GET /api/storage"]);
    expect(sorted(serverIds())).toEqual(["edit", "moved"]);
  });

  test("an edit of a page closed before the owner answered is pushed at the next load", async () => {
    server.ownerAnswer = () => new Promise(() => {});
    cleanup();
    holdWorkspaceOwner(null);
    const { result } = renderHook(() => useStorageSync(), { wrapper: WorkspaceOwnerGate });
    await waitFor(() => expect(result.current.isServerMode).toBe(true));
    save("edit");

    server.ownerAnswer = null;
    await load();
    expect(sorted(serverIds())).toEqual(["edit", "moved"]);
  });

  test("a fresh browser only pulls, and what it held before replaces nothing", async () => {
    localStorage.clear();
    localStorage.setItem("libredb_saved_queries", JSON.stringify([query("local")]));
    await load();
    expect(server.requests).toEqual(["GET /api/storage/owner", "GET /api/storage"]);
    await pastDebounce();

    expect(savedIds()).toEqual(["moved"]);
    expect(serverIds()).toEqual(["moved"]);
  });

  test("a later move than the one the copy names is pulled first", async () => {
    server.owner = { state: "ready", claims: [{ ...claim("moved"), decidedAt: "2026-12-18T10:00:00.000Z" }] };
    server.rows = { saved_queries: [query("second")] };
    localStorage.setItem(UNSAVED_KEY, JSON.stringify(["saved_queries"]));
    await load();
    expect(server.requests).toEqual(["GET /api/storage/owner", "GET /api/storage"]);
    expect(savedIds()).toEqual(["second"]);
  });

  describe("in a fresh browser whose first owner read failed", () => {
    async function untilMoved() {
      localStorage.clear();
      server.ownerAnswer = down;
      const result = await load();
      save("edit");
      server.ownerAnswer = null;
      await untilRetried(() => expect(result.current.hold?.reason).toBe("moved"));
      return result;
    }

    test("nothing is written under the open page, and a reload brings the rows", async () => {
      const result = await untilMoved();
      save("more");
      await pastDebounce();
      expect(sorted(savedIds())).toEqual(["edit", "more"]);
      expect(serverIds()).toEqual(["moved"]);
      expect(server.requests).toEqual(["GET /api/storage/owner", "GET /api/storage/owner"]);

      await act(() => result.current.checkHold());
      expect(reload).toHaveBeenCalledTimes(1);
      expect(server.requests).toHaveLength(2);

      await load();
      expect(savedIds()).toEqual(["moved"]);
      expect(serverIds()).toEqual(["moved"]);
    });

    test("a sign-out sends nothing and clears the copy", async () => {
      await untilMoved();
      expect(await signOut()).toMatchObject({ signedOut: true, changesKept: false });
      expect(savedIds()).toEqual([]);
      expect(localStorage.getItem(HELD_KEY)).toBeNull();
      expect(serverIds()).toEqual(["moved"]);
    });
  });

  test("a sign-out clears the named move with the copy", async () => {
    expect(await signOut()).toMatchObject({ signedOut: true });
    expect(localStorage.getItem(MOVE_KEY)).toBeNull();
  });
});

test("a tab open over the move, never held, pulls first at its next load", async () => {
  server.owner = { state: "ready", claims: [] };
  await load();
  // The server refuses this write for good, so the change stays named as unsaved in the copy.
  server.pushAnswer = () => ({ status: 400, json: { error: "Refused" } });
  save("unsent");
  await pastDebounce();
  expect(JSON.parse(localStorage.getItem(UNSAVED_KEY)!)).toEqual(["saved_queries"]);
  server.pushAnswer = null;

  approve();
  await load();
  await pastDebounce();
  expect(server.requests).toEqual(["GET /api/storage/owner", "GET /api/storage"]);
  expect(savedIds()).toEqual(["moved"]);
  expect(serverIds()).toEqual(["moved"]);
});

describe("a server that does not say is asked again", () => {
  // Governance, openshift and any user without earlier rows are answered `ready` with no claims.
  beforeEach(() => {
    server.owner = { state: "ready", claims: [] };
    server.ownerAnswer = down;
    localStorage.setItem(MIGRATED_KEY, "2026-12-01");
    localStorage.setItem("libredb_workspace_owner", USERNAME);
  });

  test("a user with no claims recovers without a reload, and the edit is pushed", async () => {
    const result = await load();
    save("edit");
    server.ownerAnswer = null;

    await untilRetried(() => expect(serverIds()).toEqual(["edit"]));
    expect(result.current.hold).toBeNull();
    expect(server.requests).toEqual([
      "GET /api/storage/owner",
      "GET /api/storage/owner",
      "PUT /api/storage/saved_queries",
    ]);
  });

  test("it waits longer after each failure", async () => {
    await load();
    await wait(2500);
    // At the load and one second later; the next one is due two seconds after that.
    expect(server.requests).toHaveLength(2);
    await wait(1000);
    expect(server.requests).toHaveLength(3);
  });

  test("it stops with the page", async () => {
    await load();
    cleanup();
    await wait(1300);
    expect(server.requests).toHaveLength(1);
  });

  test("an answer that arrives after the page is left sends nothing", async () => {
    const result = await load();
    save("edit");
    let release = () => {};
    server.ownerAnswer = async () => {
      await new Promise<void>((resolve) => (release = resolve));
      return { json: server.owner };
    };
    const asked = result.current.checkHold();
    await waitFor(() => expect(server.requests).toHaveLength(2));
    cleanup();
    release();
    await asked;
    expect(server.requests).toHaveLength(2);
  });

  test("a sign-out stops it", async () => {
    await load();
    save("edit");
    expect(await signOut()).toMatchObject({ signedOut: true, changesKept: true });
    await wait(1300);
    expect(server.requests).toHaveLength(1);
  });

  test("it goes on after a sign-out the server refused", async () => {
    const result = await load();
    save("edit");
    expect(await signOut(500)).toMatchObject({ signedOut: false });
    server.ownerAnswer = null;
    await untilRetried(() => expect(serverIds()).toEqual(["edit"]));
    expect(result.current.hold).toBeNull();
  });

  test.each(["pending", "issuer"] as const)("it gives way to %s", async (state) => {
    const result = await load();
    save("edit");
    server.ownerAnswer = null;
    server.owner = { state, claims: [] };
    await untilRetried(() => expect(result.current.hold?.reason).toBe(state));
    await wait(1300);

    expect(server.requests).toHaveLength(2);
    expect(localStorage.getItem(HELD_KEY)).toBe(state);
    expect(await signOut()).toMatchObject({ signedOut: true, changesKept: false });
  });

  test("Check again asks at once and goes on in place", async () => {
    const result = await load();
    save("edit");
    server.ownerAnswer = null;
    await act(() => result.current.checkHold());
    expect(result.current.hold).toBeNull();
    expect(reload).not.toHaveBeenCalled();
    expect(serverIds()).toEqual(["edit"]);
  });
});
