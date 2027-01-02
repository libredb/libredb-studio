import "../setup-dom";

import { beforeEach, describe, expect, test } from "bun:test";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { WorkspaceOwnerGate } from "@/components/auth/WorkspaceOwnerGate";
import { useStorageSync } from "@/hooks/use-storage-sync";
import { holdWorkspaceOwner } from "@/lib/config/base-path";
import { storageHoldSentence } from "@/lib/storage/hold-sentences";
import { storage } from "@/lib/storage";
import { releaseAccountWorkspace } from "@/lib/storage/sign-out";
import type { MockFetchResponse } from "../helpers/mock-fetch";
import {
  approve,
  claim,
  down,
  heldCopy,
  load,
  MIGRATED_KEY,
  openOwnerServer,
  OWNER_KEY,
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

/**
 * A browser copy that has not pulled the rows its account has on the server (docs/STORAGE.md): it sends nothing until it
 * did, and then only adds to them.
 */
openOwnerServer();

const noAnswer = (): MockFetchResponse => {
  throw new Error("network down");
};
/** A refusal that is not sent again until the collection changes. */
const refused = (): MockFetchResponse => ({ status: 400, json: { error: "Value cannot be sealed" } });
const unsaved = () => JSON.parse(localStorage.getItem(UNSAVED_KEY) ?? "null") as unknown;
const puts = () => server.requests.filter((line) => line.startsWith("PUT "));
const untilRetried = (assertion: () => void) => waitFor(assertion, { timeout: 4000 });

/** Opens the page and answers before it is ready, for a load whose first requests are still out. */
function open() {
  cleanup();
  holdWorkspaceOwner(null);
  server.requests = [];
  return renderHook(() => useStorageSync(), { wrapper: WorkspaceOwnerGate }).result;
}

/** An answer that arrives once `release` is called. */
function late(answer: () => MockFetchResponse) {
  let release = () => {};
  const released = new Promise<void>((resolve) => (release = resolve));
  return { release: () => act(async () => release()), answer: () => released.then(answer) };
}

beforeEach(() => {
  server.owner = { state: "ready", claims: [] };
  server.rows = { saved_queries: [query("server")] };
});

describe("a copy that has not pulled the server's rows", () => {
  test("pulls before it sends, and what the server lacks is added to its rows", async () => {
    storage.saveQuery(query("local") as never);

    const result = await load();

    expect(server.requests).toEqual(["GET /api/storage/owner", "GET /api/storage", "PUT /api/storage/saved_queries"]);
    expect(serverIds()).toEqual(["server", "local"]);
    expect(savedIds()).toEqual(["server", "local"]);
    expect(result.current.hold).toBeNull();
    expect(result.current.isSyncing).toBe(false);
    expect(result.current.lastSyncedAt).not.toBeNull();
    expect(unsaved()).toBeNull();

    save("later");
    await pastDebounce();
    expect(serverIds()).toEqual(["server", "local", "later"]);
  });

  test("sends nothing when it holds nothing the server lacks", async () => {
    storage.saveQuery(query("server") as never);
    await load();
    expect(server.requests).toEqual(["GET /api/storage/owner", "GET /api/storage"]);
  });

  test("local-mode data is sent to an empty server, and again after a push the store failed", async () => {
    server.rows = {};
    server.pushAnswer = down;
    storage.saveQuery(query("local") as never);
    storage.setConnectionOrder(["c1"]);

    await load();
    expect(unsaved()).toEqual(["saved_queries", "connection_order"]);

    server.pushAnswer = null;
    await load();
    expect(server.rows).toMatchObject({ saved_queries: [{ id: "local" }], connection_order: ["c1"] });
    expect(unsaved()).toBeNull();
  });

  test("local-mode data is sent to an empty server at the load after a first pull that failed", async () => {
    server.rows = {};
    server.pullAnswer = down;
    storage.saveQuery(query("local") as never);
    await load();
    expect(serverIds()).toBeUndefined();

    server.pullAnswer = null;
    await load();
    expect(serverIds()).toEqual(["local"]);
  });

  test("a copy an earlier version left adds what it recorded as unsaved, and pulls the rest", async () => {
    localStorage.setItem(OWNER_KEY, USERNAME);
    localStorage.setItem(MIGRATED_KEY, "2026-12-01");
    storage.saveQuery(query("unsent") as never);
    storage.setConnectionOrder(["stale"]);
    localStorage.setItem(UNSAVED_KEY, JSON.stringify(["saved_queries"]));
    server.rows.connection_order = ["current"];

    await load();

    expect(server.requests).toEqual(["GET /api/storage/owner", "GET /api/storage", "PUT /api/storage/saved_queries"]);
    expect(serverIds()).toEqual(["server", "unsent"]);
    expect(storage.getConnectionOrder()).toEqual(["current"]);
  });

  test("a connection the server refuses is stated, and the other collections are saved", async () => {
    server.rows = {};
    server.pushAnswer = () =>
      server.requests.at(-1)?.endsWith("/connections")
        ? { status: 400, json: { error: "Value cannot be sealed" } }
        : { json: { ok: true } };
    storage.saveConnection({ id: "refused" } as never);
    storage.saveQuery(query("local") as never);

    const result = await load();

    expect(puts()).toHaveLength(2);
    expect(result.current.syncError).toBe("Value cannot be sealed");
    expect(unsaved()).toEqual(["connections", "connections:"]);
  });

  test("a copy another tab joined meanwhile is not joined again with older rows", async () => {
    const pull = late(() => ({ json: { saved_queries: [query("older")] } }));
    server.pullAnswer = pull.answer;
    const result = open();
    await waitFor(() => expect(server.requests).toContain("GET /api/storage"));
    // The other tab joined the rows and saved a query since.
    heldCopy();
    storage.saveQuery(query("newer") as never);
    await pull.release();
    await waitFor(() => expect(result.current.isReady).toBe(true));

    expect(savedIds()).toEqual(["newer"]);
    expect(result.current.hold).toBeNull();
  });

  test("rows that arrive after another account signed in on this page leave that account's copy as it is", async () => {
    const pull = late(() => ({ json: { saved_queries: [query("ada-private")] } }));
    server.pullAnswer = pull.answer;
    open();
    await waitFor(() => expect(server.requests).toContain("GET /api/storage"));
    expect(await signOut()).toMatchObject({ signedOut: true });

    server.username = "grace@example.com";
    server.pullAnswer = down;
    const result = await load();
    await pull.release();
    await pastDebounce();

    expect(savedIds()).toEqual([]);
    expect(localStorage.getItem(OWNER_KEY)).toBe("grace@example.com");
    expect(localStorage.getItem("libredb_server_rows_held")).toBeNull();
    expect(result.current.hold?.reason).toBe("unread");
  });

  test("moved rows another tab took meanwhile do not replace what it saved since", async () => {
    approve();
    const pull = late(() => ({ json: { saved_queries: [query("moved")] } }));
    server.pullAnswer = pull.answer;
    open();
    await waitFor(() => expect(server.requests).toContain("GET /api/storage"));
    heldCopy();
    localStorage.setItem("libredb_pulled_move", JSON.stringify([claim("moved").legacyKey, claim("moved").decidedAt]));
    storage.saveQuery(query("newer") as never);
    await pull.release();

    expect(savedIds()).toEqual(["newer"]);
  });
});

describe("a first pull that fails", () => {
  test.each([
    ["an error", down],
    ["no answer", noAnswer],
  ])("%s holds the copy, says so, and sends no change made meanwhile", async (_name, failure) => {
    server.pullAnswer = failure;
    const result = await load();
    expect(result.current.hold).toEqual({ reason: "unread", legacyKeys: [], addsOnly: true });
    expect(result.current.isSyncing).toBe(false);
    expect(result.current.syncError).toBeNull();

    save("added");
    await pastDebounce();

    expect(puts()).toEqual([]);
    expect(unsaved()).toEqual(["saved_queries"]);
    expect(serverIds()).toEqual(["server"]);
  });

  test("is asked again, and once the server answers the copy waits for a reload, unchanged", async () => {
    server.pullAnswer = down;
    const result = await load();
    save("added");
    server.pullAnswer = null;

    await untilRetried(() => expect(result.current.hold).toEqual({ reason: "ready", legacyKeys: [], addsOnly: true }));
    save("more");
    await pastDebounce();
    expect(puts()).toEqual([]);
    expect(savedIds()).toEqual(["added", "more"]);
    expect(await result.current.flush()).toEqual({
      ok: false,
      error: storageHoldSentence({ reason: "ready", legacyKeys: [], addsOnly: true }),
    });
    const asked = server.requests.length;
    await act(() => result.current.checkHold());
    expect(reload).toHaveBeenCalledTimes(1);
    expect(server.requests).toHaveLength(asked);

    await load();
    expect(serverIds()).toEqual(["server", "added", "more"]);
    expect(savedIds()).toEqual(["server", "added", "more"]);
  });

  test("is asked again until the server answers", async () => {
    server.pullAnswer = down;
    const result = await load();
    await act(() => result.current.checkHold());
    expect(result.current.hold?.reason).toBe("unread");
    expect(server.requests).toHaveLength(4);
    expect(reload).not.toHaveBeenCalled();
  });

  test("a first owner read that fails ends the same way: the server's rows stay", async () => {
    server.ownerAnswer = down;
    const result = await load();
    save("added");
    server.ownerAnswer = null;
    await untilRetried(() => expect(result.current.hold?.reason).toBe("ready"));
    await pastDebounce();
    expect(serverIds()).toEqual(["server"]);

    await load();
    expect(serverIds()).toEqual(["server", "added"]);
  });

  test("a refused earlier key is told at the load that opens the copy, not under the hold", async () => {
    server.owner = { state: "ready", claims: [claim("refused")] };
    server.pullAnswer = down;
    const result = await load();
    expect(result.current.refusedKeys).toEqual([]);
    server.pullAnswer = null;
    await act(() => result.current.checkHold());
    expect(result.current.hold?.reason).toBe("ready");

    expect((await load()).current.refusedKeys).toEqual([claim("refused").legacyKey]);
  });

  test("an open page that never read the rows is not opened by another tab that did", async () => {
    server.pullAnswer = down;
    const result = await load();
    // The other tab joined the rows; this page still shows what it read before.
    heldCopy();
    server.pullAnswer = null;

    await act(() => result.current.checkHold());

    expect(result.current.hold).toEqual({ reason: "ready", legacyKeys: [] });
    expect(puts()).toEqual([]);
  });
});

test("a copy that has held the server's rows is held as one whose changes are all sent afterwards", async () => {
  heldCopy();
  server.ownerAnswer = down;
  const result = await load();
  expect(result.current.hold).toEqual({ reason: "unread", legacyKeys: [] });
});

describe("whether the page has the server's rows", () => {
  test("a copy that has held them has them once they are pulled again, not once a push landed", async () => {
    heldCopy();
    storage.saveQuery(query("kept") as never);
    localStorage.setItem(UNSAVED_KEY, JSON.stringify(["saved_queries"]));
    server.pullAnswer = down;
    const failed = (await load()).current;
    expect(serverIds()).toEqual(["kept"]);
    expect(failed.lastSyncedAt).not.toBeNull();
    expect([failed.isReady, failed.hold, failed.hasServerRows]).toEqual([true, null, false]);

    server.pullAnswer = null;
    expect((await load()).current.hasServerRows).toBe(true);
  });

  test("a copy that never held them has them once it took them", async () => {
    server.pullAnswer = down;
    expect((await load()).current.hasServerRows).toBe(false);
    const pull = late(() => ({ json: server.rows }));
    server.pullAnswer = pull.answer;
    const result = open();
    await waitFor(() => expect(server.requests).toContain("GET /api/storage"));
    expect(result.current.hasServerRows).toBe(false);
    await pull.release();
    await waitFor(() => expect(result.current.isReady).toBe(true));
    expect(result.current.hasServerRows).toBe(true);
  });
});

describe("a pull whose answer is older than the copy", () => {
  /** Loads a copy that has held the rows, with the answer of its pull still out. */
  async function openHeld() {
    heldCopy();
    storage.saveQuery(query("server") as never);
    const older = { saved_queries: [query("server")] };
    const pull = late(() => ({ json: older }));
    server.pullAnswer = pull.answer;
    const result = open();
    await waitFor(() => expect(server.requests).toContain("GET /api/storage"));
    return { result, pull };
  }

  test("a collection changed and saved meanwhile keeps its change, and the next save keeps it on the server", async () => {
    const { result, pull } = await openHeld();
    save("first");
    await waitFor(() => expect(serverIds()).toEqual(["server", "first"]), { timeout: 2000 });

    await pull.release();
    await waitFor(() => expect(result.current.isReady).toBe(true));
    expect(savedIds()).toEqual(["server", "first"]);

    save("second");
    await pastDebounce();
    expect(serverIds()).toEqual(["server", "first", "second"]);
  });

  test("a collection set back to what it was meanwhile is not replaced by the value between", async () => {
    heldCopy();
    storage.setConnectionOrder(["a", "b"]);
    const pull = late(() => ({ json: { connection_order: ["b", "a"] } }));
    server.pullAnswer = pull.answer;
    const result = open();
    await waitFor(() => expect(server.requests).toContain("GET /api/storage"));
    act(() => storage.setConnectionOrder(["b", "a"]));
    act(() => storage.setConnectionOrder(["a", "b"]));
    await pastDebounce();

    await pull.release();
    await waitFor(() => expect(result.current.isReady).toBe(true));
    expect(storage.getConnectionOrder()).toEqual(["a", "b"]);
  });

  test("a collection another tab changed meanwhile keeps that change", async () => {
    const { result, pull } = await openHeld();
    localStorage.setItem("libredb_saved_queries", JSON.stringify([query("server"), query("other-tab")]));

    await pull.release();
    await waitFor(() => expect(result.current.isReady).toBe(true));
    expect(savedIds()).toEqual(["server", "other-tab"]);
  });

  test("a collection whose push was out when the pull was sent keeps its change", async () => {
    heldCopy();
    storage.saveQuery(query("server") as never);
    storage.setConnectionOrder(["c1"]);
    localStorage.setItem(UNSAVED_KEY, JSON.stringify(["connection_order"]));
    const saved = () => ({ json: { ok: true } });
    const pushes = { connection_order: late(saved), saved_queries: late(saved) };
    server.pushAnswer = () =>
      server.requests.at(-1)?.endsWith("/connection_order")
        ? pushes.connection_order.answer()
        : pushes.saved_queries.answer();
    const result = open();
    await waitFor(() => expect(puts()).toEqual(["PUT /api/storage/connection_order"]));
    save("added");
    await waitFor(() => expect(puts()).toContain("PUT /api/storage/saved_queries"), { timeout: 2000 });

    // The kept collection lands, and the pull goes out while the other push still is.
    await pushes.connection_order.release();
    await waitFor(() => expect(result.current.isReady).toBe(true));
    expect(server.requests).toContain("GET /api/storage");
    expect(savedIds()).toEqual(["server", "added"]);
    await pushes.saved_queries.release();
  });
});

describe("a push the server did not take", () => {
  test.each([
    ["an error", down],
    ["no answer", noAnswer],
    ["an ended session", () => ({ status: 401, json: { error: "Session expired", code: "AUTH_REQUIRED" } })],
  ])("%s: the open page sends it again, and the next load leaves another computer's row", async (_name, failure) => {
    heldCopy();
    await load();
    server.pushAnswer = failure;
    save("added");
    await pastDebounce();
    expect(savedIds()).toEqual(["server", "added"]);
    expect(unsaved()).toBeNull();
    await untilRetried(() => expect(puts().length).toBeGreaterThan(1));

    cleanup();
    server.pushAnswer = null;
    server.rows = { saved_queries: [query("server"), query("other-computer")] };
    await load();
    expect(serverIds()).toEqual(["server", "other-computer"]);
    expect(savedIds()).toEqual(["server", "other-computer"]);
  });

  test("a refusal: the change is sent by the next load, and is no longer recorded once it landed", async () => {
    heldCopy();
    await load();
    server.pushAnswer = refused;
    save("added");
    await pastDebounce();
    expect(unsaved()).toEqual(["saved_queries"]);

    server.pushAnswer = null;
    await load();
    expect(serverIds()).toEqual(["server", "added"]);
    expect(savedIds()).toEqual(["server", "added"]);
    expect(unsaved()).toBeNull();
  });

  test("what another tab recorded as unsent stays recorded when this tab's push is refused and then lands", async () => {
    heldCopy();
    await load();
    server.pushAnswer = refused;
    act(() => storage.toggleFavoriteConnection("c1"));
    await waitFor(() => expect(unsaved()).toEqual(["favorite_connections"]), { timeout: 2000 });
    // The other tab holds a change it may not send yet.
    localStorage.setItem(UNSAVED_KEY, JSON.stringify(["favorite_connections", "saved_queries"]));

    server.pushAnswer = null;
    act(() => storage.toggleFavoriteConnection("c2"));
    await untilRetried(() => expect(server.rows.favorite_connections).toEqual(["c1", "c2"]));
    await waitFor(() => expect(unsaved()).toEqual(["saved_queries"]));
  });

  test("what another tab recorded leaves the record once this tab's push of it lands, and a sign-out clears the copy", async () => {
    heldCopy();
    await load();
    // The other tab's push of its change was refused: the copy holds the change, and the record names it.
    localStorage.setItem("libredb_saved_queries", JSON.stringify([query("server"), query("other-tab")]));
    localStorage.setItem(UNSAVED_KEY, JSON.stringify(["saved_queries"]));

    save("added");
    await untilRetried(() => expect(serverIds()).toEqual(["server", "other-tab", "added"]));
    await waitFor(() => expect(unsaved()).toBeNull());
    expect(await signOut()).toMatchObject({ signedOut: true, changesKept: false });
    expect(localStorage.getItem("libredb_saved_queries")).toBeNull();
  });

  test("a collection another tab took out of the record is recorded again when this tab's next change is refused", async () => {
    heldCopy();
    await load();
    server.pushAnswer = refused;
    save("first");
    await waitFor(() => expect(unsaved()).toEqual(["saved_queries"]), { timeout: 2000 });
    // The other tab's push of the same copy landed.
    localStorage.removeItem(UNSAVED_KEY);

    save("second");
    await pastDebounce();
    expect(puts()).toHaveLength(2);
    expect(unsaved()).toEqual(["saved_queries"]);
  });

  test("a change another tab makes while the push is out stays recorded when the push lands", async () => {
    heldCopy();
    await load();
    server.pushAnswer = refused;
    save("first");
    await waitFor(() => expect(unsaved()).toEqual(["saved_queries"]), { timeout: 2000 });
    const push = late(() => ({ json: { ok: true } }));
    server.pushAnswer = push.answer;
    save("second");
    await untilRetried(() => expect(puts()).toHaveLength(2));
    localStorage.setItem(
      "libredb_saved_queries",
      JSON.stringify([query("server"), query("first"), query("second"), query("other-tab")]),
    );

    await push.release();
    await wait(50);
    expect(unsaved()).toEqual(["saved_queries"]);
  });

  test("a sign-out in a tab with nothing to send keeps what another tab recorded as unsent", async () => {
    heldCopy();
    storage.saveQuery(query("server") as never);
    await load();
    storage.saveQuery(query("other-tab") as never);
    await pastDebounce();
    localStorage.setItem(UNSAVED_KEY, JSON.stringify(["saved_charts"]));

    expect(await signOut()).toMatchObject({ signedOut: true, changesKept: true });
    expect(unsaved()).toEqual(["saved_charts"]);
    expect(savedIds()).toEqual(["server", "other-tab"]);
  });

  test("a change made while a sign-out pushes, which the server then refuses, is recorded only until it lands", async () => {
    heldCopy();
    await load();
    const push = late(() => ({ json: { ok: true } }));
    server.pushAnswer = push.answer;
    save("first");
    const signingOut = signOut(500);
    await waitFor(() => expect(puts()).toHaveLength(1));
    act(() => storage.toggleFavoriteConnection("c1"));
    server.pushAnswer = null;
    await push.release();

    expect(await signingOut).toMatchObject({ signedOut: false });
    expect(unsaved()).toEqual(["favorite_connections"]);
    await waitFor(() => expect(server.rows.favorite_connections).toEqual(["c1"]), { timeout: 2000 });
    await wait(50);
    expect(unsaved()).toBeNull();
  });

  test("a browser that cannot record a refused change says so until it can, or until the change is saved", async () => {
    heldCopy();
    const result = await load();
    const said =
      "Value cannot be sealed This browser could not record it for the next load: keep this page open until it is saved.";
    let full = true;
    const originalSetItem = localStorage.setItem;
    localStorage.setItem = (key: string, value: string) => {
      if (full && key === UNSAVED_KEY) throw new DOMException("quota exceeded", "QuotaExceededError");
      originalSetItem.call(localStorage, key, value);
    };
    try {
      server.pushAnswer = refused;
      save("first");
      await waitFor(() => expect(result.current.syncError).toBe(said), { timeout: 2000 });
      save("second");
      await pastDebounce();
      expect(puts()).toHaveLength(2);
      expect(result.current.syncError).toBe(said);

      // Another collection the server takes does not end the warning.
      server.pushAnswer = null;
      act(() => storage.toggleFavoriteConnection("c1"));
      await pastDebounce();
      expect(server.rows.favorite_connections).toEqual(["c1"]);
      expect(result.current.syncError).toBe(said);

      full = false;
      server.pushAnswer = refused;
      save("third");
      await pastDebounce();
      expect(result.current.syncError).toBe("Value cannot be sealed");
      expect(unsaved()).toEqual(["saved_queries"]);

      server.pushAnswer = null;
      save("fourth");
      await pastDebounce();
      expect(serverIds()).toEqual(["server", "first", "second", "third", "fourth"]);
      expect(result.current.syncError).toBeNull();
      expect(unsaved()).toBeNull();
    } finally {
      localStorage.setItem = originalSetItem;
    }
  });

  test("a kept collection another tab saves while this page asks for the owner is sent and read at the load", async () => {
    heldCopy();
    storage.setConnectionOrder(["a", "b"]);
    localStorage.setItem(UNSAVED_KEY, JSON.stringify(["connection_order"]));
    const owner = late(() => ({ json: server.owner }));
    server.ownerAnswer = owner.answer;
    const result = open();
    await waitFor(() => expect(server.requests).toEqual(["GET /api/storage/owner"]));
    // The other tab's push of the same copy landed.
    server.rows.connection_order = ["a", "b"];
    localStorage.removeItem(UNSAVED_KEY);

    await owner.release();
    await waitFor(() => expect(result.current.isReady).toBe(true));
    expect(puts()).toEqual(["PUT /api/storage/connection_order"]);
    // Nothing of it waits: a later save of something else sends that alone, over nobody's newer row.
    server.rows.connection_order = ["a", "b", "other-computer"];
    act(() => storage.toggleFavoriteConnection("c1"));
    await pastDebounce();
    expect(puts()).toEqual(["PUT /api/storage/connection_order", "PUT /api/storage/favorite_connections"]);
    expect(server.rows.connection_order).toEqual(["a", "b", "other-computer"]);
  });
});

describe("a sign-in after a sign-out", () => {
  test("whose first pull fails is held: what the account held here before does not count", async () => {
    heldCopy();
    await load();
    expect(await signOut()).toMatchObject({ signedOut: true, changesKept: false });

    server.pullAnswer = down;
    const result = await load();
    expect(result.current.hold).toEqual({ reason: "unread", legacyKeys: [], addsOnly: true });
    save("added");
    await pastDebounce();
    expect(serverIds()).toEqual(["server"]);

    server.pullAnswer = null;
    await load();
    expect(serverIds()).toEqual(["server", "added"]);
  });
});

describe("a sign-out before the first pull", () => {
  /** What an earlier sign-out could not push stays recorded in the copy. */
  function keptCopy() {
    heldCopy();
    storage.saveQuery(query("kept") as never);
    localStorage.setItem(UNSAVED_KEY, JSON.stringify(["saved_queries"]));
  }

  test("during the first owner read it keeps an earlier unsaved record", async () => {
    keptCopy();
    server.ownerAnswer = () => new Promise(() => {});
    open();
    await waitFor(() => expect(server.requests).toEqual(["GET /api/storage/owner"]));

    expect(await signOut()).toMatchObject({ signedOut: true, changesKept: true });

    expect(unsaved()).toEqual(["saved_queries"]);
    expect(savedIds()).toEqual(["kept"]);
    server.ownerAnswer = null;
    await load();
    expect(serverIds()).toContain("kept");
  });

  test("an owner read that answers after the sign-out sends nothing", async () => {
    keptCopy();
    const owner = late(() => ({ json: server.owner }));
    server.ownerAnswer = owner.answer;
    open();
    await waitFor(() => expect(server.requests).toHaveLength(1));

    expect(await signOut()).toMatchObject({ changesKept: true });
    await owner.release();
    await wait(1300);

    expect(server.requests).toEqual(["GET /api/storage/owner"]);
    expect(unsaved()).toEqual(["saved_queries"]);
  });

  test("during the first pull it keeps local-mode data, and the late answer sends nothing", async () => {
    storage.saveQuery(query("local") as never);
    const pull = late(() => ({ json: server.rows }));
    server.pullAnswer = pull.answer;
    open();
    await waitFor(() => expect(server.requests).toContain("GET /api/storage"));

    expect(await signOut()).toMatchObject({ signedOut: true, changesKept: true });
    await pull.release();
    await pastDebounce();

    expect(puts()).toEqual([]);
    expect(serverIds()).toEqual(["server"]);
    server.pullAnswer = null;
    await load();
    expect(serverIds()).toEqual(["server", "local"]);
  });

  test("one the server refused during the first pull goes on, and what the copy adds is sent", async () => {
    storage.saveQuery(query("local") as never);
    const pull = late(() => ({ json: server.rows }));
    server.pullAnswer = pull.answer;
    open();
    await waitFor(() => expect(server.requests).toContain("GET /api/storage"));

    expect(await signOut(500)).toMatchObject({ signedOut: false });
    await pull.release();
    await waitFor(() => expect(serverIds()).toEqual(["server", "local"]));
  });

  test("while the first pull has failed it keeps local-mode data", async () => {
    storage.saveQuery(query("local") as never);
    server.pullAnswer = down;
    await load();

    expect(await signOut()).toMatchObject({ signedOut: true, changesKept: true });
    expect(savedIds()).toEqual(["local"]);
  });

  test("one that begins while the rows are asked for again, and is refused, has them asked for once more", async () => {
    server.pullAnswer = down;
    const result = await load();
    save("added");
    const pull = late(() => ({ json: server.rows }));
    server.pullAnswer = pull.answer;
    let asked: Promise<void> = Promise.resolve();
    act(() => {
      asked = result.current.checkHold();
    });
    await waitFor(() => expect(server.requests).toHaveLength(4));

    let refuse = () => {};
    const refused = new Promise<Response>((resolve) => (refuse = () => resolve(new Response("{}", { status: 500 }))));
    const signingOut = releaseAccountWorkspace(() => refused);
    await wait(50);
    server.pullAnswer = null;
    await pull.release();
    await act(() => asked);
    expect(result.current.hold?.reason).toBe("unread");

    await act(async () => {
      refuse();
      expect(await signingOut).toMatchObject({ signedOut: false });
    });

    await untilRetried(() => expect(result.current.hold?.reason).toBe("ready"));
    expect(puts()).toEqual([]);
    expect(serverIds()).toEqual(["server"]);
  });
});
