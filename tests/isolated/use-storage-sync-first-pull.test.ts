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
    expect(unsaved()).toEqual(["connections"]);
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
    expect(result.current.hold).toEqual({ reason: "unread", legacyKeys: [] });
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

    await untilRetried(() => expect(result.current.hold).toEqual({ reason: "ready", legacyKeys: [] }));
    save("more");
    await pastDebounce();
    expect(puts()).toEqual([]);
    expect(savedIds()).toEqual(["added", "more"]);
    expect(await result.current.flush()).toEqual({
      ok: false,
      error: storageHoldSentence({ reason: "ready", legacyKeys: [] }),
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

    expect(result.current.hold?.reason).toBe("ready");
    expect(puts()).toEqual([]);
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
