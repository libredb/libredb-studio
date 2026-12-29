import "../setup-dom";
import "../helpers/mock-sonner";
import "../helpers/mock-navigation";

import { describe, test, expect, afterEach } from "bun:test";
import { act, renderHook, waitFor } from "@testing-library/react";
import { mockGlobalFetch, restoreGlobalFetch, type MockFetchResponse } from "../helpers/mock-fetch";

import { useKeyScan, HELD_KEY_LIMIT, SCAN_ALL_MAX_KEYS } from "@/components/key-browser/use-key-scan";
import { pathKey } from "@/components/key-browser/tree";
import { capabilityKeyScan } from "@/lib/db/client-capabilities";
import type { DatabaseConnection } from "@/lib/types";

/**
 * The walk a keys panel drives.
 *
 * EVERY ASSERTION BELOW IS ABOUT THE CURSOR, because the cursor is the contract. A hook that ignored
 * the position it was given and restarted from `"0"` would answer a plausible first page, accumulate
 * a plausible set of keys, and pass any suite that read only `keys` — so the request bodies are
 * asserted, and the failure case checks the position is RETAINED rather than advanced.
 */

/** A type no engine owns: KeyBrowser, use-key-scan and use-key-databases never read the connection's type. */
const KEY_STORE_TYPE: string = "acmekeys";

const CONNECTION: DatabaseConnection = {
  id: "keys-1",
  name: "Local key store",
  type: KEY_STORE_TYPE,
  host: "127.0.0.1",
  port: 6380,
  createdAt: new Date(0),
};

const CAPABILITY = { defaultCount: 500, maxCount: 1000 };

/**
 * The connection as it crosses the wire.
 *
 * `createdAt` is a `Date` in memory and a string once `JSON.stringify` has been through it, so an
 * expectation built from the live object can never equal the body that was actually sent.
 */
const WIRE_CONNECTION = JSON.parse(JSON.stringify(CONNECTION)) as Record<string, unknown>;

function hook() {
  return renderHook(() => useKeyScan({ connection: CONNECTION, capability: CAPABILITY, pattern: "" }));
}

/** The cursor the request carried. The helper hands a real `Request`, so the body is read once. */
async function cursorOf(req: Request): Promise<string> {
  const body = (await req.json().catch(() => ({}))) as { cursor?: string };
  return body.cursor ?? "0";
}

/** Every request body the hook sent, as the route would have received it. */
function bodiesOf(fetchMock: { mock: { calls: unknown[][] } }): Record<string, unknown>[] {
  return fetchMock.mock.calls.map(
    (call) => JSON.parse(String((call[1] as RequestInit).body)) as Record<string, unknown>,
  );
}

/**
 * A page, in the shape the route answers with.
 *
 * `types` is optional here because most of these tests are about the WALK; the ones that are about
 * types pass it, and an absent map is the honest default — a page that described none.
 */
function page(keys: string[], cursor: string, total = 31, types: Record<string, string> = {}): MockFetchResponse {
  return { json: { keys, cursor, total, types } };
}

/**
 * A key space larger than every bound the hook keeps: each page hands back a full batch of keys no
 * page has named before, under the pattern it was asked for, and a cursor that is never `"0"`.
 */
function endlessKeys(name: (pattern: string, index: number) => string) {
  const served = new Map<string, number>();
  return async (req: Request): Promise<MockFetchResponse> => {
    const body = (await req.json()) as { pattern?: string; count: number };
    const pattern = body.pattern ?? "";
    const from = served.get(pattern) ?? 0;
    served.set(pattern, from + body.count);
    const keys = Array.from({ length: body.count }, (_, offset) => name(pattern, from + offset));
    return page(keys, String(from + body.count), 1_000_000);
  };
}

/**
 * Whether a run ends on its own, counted in microtask turns rather than in time.
 *
 * A loop that awaits a promise that has already resolved never hands the thread back, so no timer
 * fires while it runs, a test's own timeout included, and a test that waited for it would hang the
 * suite rather than fail. The watchdog's turns are taken on the same microtask queue, so they keep
 * passing while such a loop spins. Whichever ends first answers; then `stop` sets the flag the loop
 * reads between pages, which ends it either way.
 */
async function endsUnaided(run: () => Promise<void>, stop: () => void): Promise<boolean> {
  const running = run().then(() => true);
  const watchdog = (async () => {
    for (let turn = 0; turn < 10_000; turn += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one turn of the microtask queue is the unit this counts in.
      await Promise.resolve();
    }
    return false;
  })();
  const unaided = await Promise.race([running, watchdog]);
  stop();
  await running;
  return unaided;
}

describe("useKeyScan", () => {
  afterEach(() => {
    restoreGlobalFetch();
  });

  test("starts with nothing walked and no total", () => {
    mockGlobalFetch({});

    const { result } = hook();

    expect(result.current.keys).toEqual([]);
    expect(result.current.scanned).toBe(0);
    // Null rather than 0: the denominator is the SERVER's count and nothing local can stand in for
    // it, so "not asked yet" and "the database holds nothing" must not render identically.
    expect(result.current.total).toBeNull();
    expect(result.current.busy).toBe(false);
    expect(result.current.exhausted).toBe(false);
    expect(result.current.error).toBeNull();
    expect(result.current.stoppedBy).toBeNull();
  });

  test("takes one page, records the total, and asks with the declared batch size", async () => {
    const fetchMock = mockGlobalFetch({ "/api/db/keys/scan": page(["app:env", "app:cache:ttl"], "9") });
    const { result } = hook();

    await act(async () => {
      await result.current.scanMore();
    });

    expect(result.current.keys).toEqual(["app:env", "app:cache:ttl"]);
    expect(result.current.scanned).toBe(2);
    expect(result.current.total).toBe(31);

    // No `pattern` key at all rather than an empty one: `MATCH ""` is a pattern no key satisfies, so
    // forwarding an absent pattern as an empty string would turn "every key" into "no key".
    expect(bodiesOf(fetchMock)).toEqual([{ connection: WIRE_CONNECTION, cursor: "0", count: 500 }]);
  });

  test("forwards a pattern when there is one", async () => {
    const fetchMock = mockGlobalFetch({ "/api/db/keys/scan": page(["app:env"], "0") });
    const { result } = renderHook(() =>
      useKeyScan({ connection: CONNECTION, capability: CAPABILITY, pattern: "app:*" }),
    );

    await act(async () => {
      await result.current.scanMore();
    });

    expect(bodiesOf(fetchMock)).toEqual([{ connection: WIRE_CONNECTION, cursor: "0", pattern: "app:*", count: 500 }]);
  });

  test("walks the database it was pointed at, and leaves the choice to the engine when it is not", async () => {
    const fetchMock = mockGlobalFetch({ "/api/db/keys/scan": page(["app:env"], "0") });
    const { result } = renderHook(() =>
      useKeyScan({ connection: CONNECTION, capability: CAPABILITY, pattern: "", database: 3 }),
    );

    await act(async () => {
      await result.current.scanMore();
    });

    // Absent `database` is a different request from `database: 0` — it is the engine's own session
    // database, which a panel that has not been asked to move must not move off.
    expect(bodiesOf(fetchMock)).toEqual([{ connection: WIRE_CONNECTION, cursor: "0", count: 500, database: 3 }]);
  });

  test("counts a repeat the walk was handed but hands the tree one of it", async () => {
    // `SCAN` may return a key twice while the table rehashes, and the two answers are for two
    // readers. `scanned` is what the walk has been through — the number the progress line is measured
    // against, so a repeat counts — while `keys` is the tree's input, and a tree cannot draw one key
    // twice. Deduplicating at the source is also what keeps that list bounded: with a scoped Load
    // more appending whole batches, an undeduped list grows until the search feeding the tree is the
    // slowest thing on screen.
    let call = 0;
    mockGlobalFetch({
      "/api/db/keys/scan": () => {
        call += 1;
        return call === 1 ? page(["a", "b"], "1") : page(["b", "c"], "0");
      },
    });
    const { result } = hook();

    await act(async () => {
      await result.current.scanMore();
    });
    await act(async () => {
      await result.current.scanMore();
    });

    expect(result.current.keys).toEqual(["a", "b", "c"]);
    expect(result.current.scanned).toBe(4);
  });

  test("records each key's type as the page describes it", async () => {
    mockGlobalFetch({
      "/api/db/keys/scan": page(["session:abc", "app:env"], "0", 31, { "session:abc": "hash", "app:env": "string" }),
    });
    const { result } = hook();

    await act(async () => {
      await result.current.scanMore();
    });

    // The type arrives WITH the key it describes, which is the reason it is on the page at all: a row
    // drawn now can never be drawn beside a type that is still on its way.
    expect(result.current.types.get("session:abc")).toBe("hash");
    expect(result.current.types.get("app:env")).toBe("string");
  });

  test("accumulates types across pages, and throws them away with the walk", async () => {
    let call = 0;
    mockGlobalFetch({
      "/api/db/keys/scan": () => {
        call += 1;
        return call === 1 ? page(["a"], "1", 31, { a: "string" }) : page(["b"], "0", 31, { b: "list" });
      },
    });
    const { result } = hook();

    await act(async () => {
      await result.current.scanMore();
    });
    await act(async () => {
      await result.current.scanMore();
    });
    // The second page described only `b`, and `a` keeps what the first page said: the map is the
    // server's answers accumulated, not the newest answer alone.
    expect(result.current.types.get("a")).toBe("string");
    expect(result.current.types.get("b")).toBe("list");

    act(() => {
      result.current.reset();
    });
    // A discarded walk's types describe keys that are no longer in the tree, and a stale type beside a
    // fresh key of the same name would be a claim about the wrong value.
    expect(result.current.types.size).toBe(0);
  });

  test("reports that the counts are one node's, and claims nothing when the server did not say", async () => {
    // The cluster-shaped page: `SCAN` and `DBSIZE` answer for one node, so the panel's denominator is
    // one node's and the reader has to be told that rather than discovering a third of the key space.
    mockGlobalFetch({
      "/api/db/keys/scan": { json: { keys: ["a"], cursor: "0", total: 333_249, types: {}, clustered: true } },
    });
    const { result } = hook();
    await act(async () => {
      await result.current.scanMore();
    });
    expect(result.current.clustered).toBe(true);

    // A server that says `cluster_enabled:0` is an ordinary one: FALSE is an answer, and the panel
    // draws no node warning for it. `undefined` is a reply that could not be read at all - covered by
    // the provider suite - and it claims nothing either.
    mockGlobalFetch({
      "/api/db/keys/scan": { json: { keys: ["b"], cursor: "0", total: 42, types: {}, clustered: false } },
    });
    // Its OWN walk: the one above came back on cursor `0`, and a spent walk refuses a second page -
    // the state would never be written and the assertion would be true for the wrong reason.
    const plain = hook();
    await act(async () => {
      await plain.result.current.scanMore();
    });
    expect(plain.result.current.clustered).toBe(false);

    // Thrown away with the walk: a fresh walk of an unknown server starts from not knowing.
    act(() => {
      result.current.reset();
    });
    expect(result.current.clustered).toBeUndefined();
  });

  test("advances the cursor between pages", async () => {
    const fetchMock = mockGlobalFetch({
      "/api/db/keys/scan": async (req) => ((await cursorOf(req)) === "0" ? page(["a"], "7") : page(["b"], "0")),
    });
    const { result } = hook();

    await act(async () => {
      await result.current.scanMore();
    });
    await act(async () => {
      await result.current.scanMore();
    });

    expect(bodiesOf(fetchMock)).toMatchObject([{ cursor: "0" }, { cursor: "7" }]);
  });

  test("refuses a second page while one is in flight", async () => {
    /*
     * The gate is built FIRST and its opener assigned inside the executor, rather than the handler
     * creating the promise it waits on. An assignment made inside a callback is one TypeScript
     * cannot see, so `release` would narrow to `null` and `release?.()` would stop compiling — the
     * shape `tests/hooks/use-provider-metadata.test.ts` already uses for the same reason.
     */
    // A no-op default rather than `| null`: the executor below replaces it before anything waits,
    // and a nullable declaration narrows to `null` at the call site, where `release?.()` then has
    // type `never`. `release` is reassigned inside the promise's executor, which TypeScript cannot
    // see, so the declared type is what the call site has to be callable from.
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fetchMock = mockGlobalFetch({
      "/api/db/keys/scan": async () => {
        await gate;
        return page(["a"], "0");
      },
    });
    const { result } = hook();

    let first: Promise<unknown> = Promise.resolve();
    act(() => {
      first = result.current.scanMore();
    });
    // The second press reads the SAME cursor the first one is still holding, so letting it through
    // would advance from a position neither answer has earned.
    await act(async () => {
      await result.current.scanMore();
    });
    expect(fetchMock.mock.calls.length).toBe(1);

    release();
    await act(async () => {
      await first;
    });
  });

  test("stops at the spent cursor and refuses to walk past it", async () => {
    const fetchMock = mockGlobalFetch({ "/api/db/keys/scan": page(["only"], "0") });
    const { result } = hook();

    await act(async () => {
      await result.current.scanMore();
    });
    expect(result.current.exhausted).toBe(true);

    // Cursor "0" means the walk saw everything there was, so asking again would re-walk it.
    await act(async () => {
      await result.current.scanMore();
    });
    expect(fetchMock.mock.calls.length).toBe(1);
  });

  test("absorbs an empty page without disturbing the keys already held", async () => {
    let call = 0;
    mockGlobalFetch({
      "/api/db/keys/scan": () => {
        call += 1;
        // `SCAN MATCH` can answer an empty batch and a non-zero cursor at once, which is a real
        // reply and not an end-of-walk signal.
        return call === 1 ? page(["a"], "4") : page([], "0");
      },
    });
    const { result } = hook();

    await act(async () => {
      await result.current.scanMore();
    });
    await act(async () => {
      await result.current.scanMore();
    });

    expect(result.current.keys).toEqual(["a"]);
    expect(result.current.scanned).toBe(1);
    expect(result.current.exhausted).toBe(true);
  });

  test("reports the route's own sentence on a failure and keeps the last acknowledged cursor", async () => {
    let fail = true;
    const fetchMock = mockGlobalFetch({
      "/api/db/keys/scan": () => (fail ? { status: 500, json: { error: "NOPERM no scan for you" } } : page(["a"], "5")),
    });
    const { result } = hook();

    await act(async () => {
      await result.current.scanMore();
    });
    expect(result.current.error).toBe("NOPERM no scan for you");

    // Retrying re-asks the batch that failed rather than skipping it: the cursor is still where the
    // server last acknowledged it, because an error is not progress.
    fail = false;
    await act(async () => {
      await result.current.scanMore();
    });

    expect(bodiesOf(fetchMock)).toMatchObject([{ cursor: "0" }, { cursor: "0" }]);
    expect(result.current.error).toBeNull();
    expect(result.current.keys).toEqual(["a"]);
  });

  test("names the HTTP status when a failure carries no sentence", async () => {
    mockGlobalFetch({ "/api/db/keys/scan": { status: 502, text: "bad gateway" } });
    const { result } = hook();

    await act(async () => {
      await result.current.scanMore();
    });

    expect(result.current.error).toBe("The key walk failed with HTTP 502");
  });

  test("Scan all pages until the walk is spent", async () => {
    const fetchMock = mockGlobalFetch({
      "/api/db/keys/scan": async (req) => {
        const cursor = await cursorOf(req);
        if (cursor === "0") return page(["a", "b"], "1");
        if (cursor === "1") return page(["c"], "2");
        return page(["d"], "0");
      },
    });
    const { result } = hook();

    await act(async () => {
      await result.current.scanAll();
    });

    expect(fetchMock.mock.calls.length).toBe(3);
    expect(result.current.keys).toEqual(["a", "b", "c", "d"]);
    expect(result.current.exhausted).toBe(true);
    expect(result.current.scanningAll).toBe(false);
    // A walk that reached the end was not "stopped": there is nothing it failed to reach.
    expect(result.current.stoppedBy).toBeNull();
    expect(result.current.error).toBeNull();
  });

  test("Scan all stops at the cap and says so in its own words", async () => {
    const fetchMock = mockGlobalFetch({
      "/api/db/keys/scan": async (req) => {
        // Full pages that never spend the cursor, so only the client's own cap can end this walk.
        const index = Number(await cursorOf(req)) / CAPABILITY.defaultCount;
        const keys = Array.from({ length: CAPABILITY.defaultCount }, (_, offset) => `bulk:${index * 500 + offset}`);
        return page(keys, String((index + 1) * CAPABILITY.defaultCount));
      },
    });
    const { result } = hook();

    await act(async () => {
      await result.current.scanAll();
    });

    expect(result.current.scanned).toBe(SCAN_ALL_MAX_KEYS);
    expect(result.current.exhausted).toBe(false);
    // A cap nobody can see is the defect this sentence exists to prevent: without it, a walk that
    // gave up reads as a database holding exactly that many keys.
    expect(result.current.stoppedBy).toBe("Stopped after 10,000 keys. Narrow the pattern to walk a smaller key space.");
    expect(fetchMock.mock.calls.length).toBe(SCAN_ALL_MAX_KEYS / CAPABILITY.defaultCount);
  });

  test("Stop ends a running Scan all after the page in flight", async () => {
    // A no-op default rather than `| null`: the executor below replaces it before anything waits,
    // and a nullable declaration narrows to `null` at the call site, where `release?.()` then has
    // type `never`. `release` is reassigned inside the promise's executor, which TypeScript cannot
    // see, so the declared type is what the call site has to be callable from.
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fetchMock = mockGlobalFetch({
      "/api/db/keys/scan": async (req) => {
        if ((await cursorOf(req)) !== "0") return page(["b"], "2");
        await gate;
        return page(["a"], "1");
      },
    });
    const { result } = hook();

    let running: Promise<void> = Promise.resolve();
    act(() => {
      running = result.current.scanAll();
    });
    await waitFor(() => {
      expect(fetchMock.mock.calls.length).toBe(1);
    });

    act(() => {
      result.current.stop();
    });
    release();
    await act(async () => {
      await running;
    });

    // The page already in flight lands and is counted — it is not a request that can be recalled —
    // and it is the last one, which is what "stop" can honestly mean here.
    expect(fetchMock.mock.calls.length).toBe(1);
    expect(result.current.keys).toEqual(["a"]);
    expect(result.current.stoppedBy).toBe("Stopped.");
    expect(result.current.scanningAll).toBe(false);
  });

  test("Scan all ends a failed walk rather than re-asking the same page forever", async () => {
    let call = 0;
    const fetchMock = mockGlobalFetch({
      "/api/db/keys/scan": () => {
        call += 1;
        return call === 1 ? page(["a"], "1") : { status: 500, json: { error: "boom" } };
      },
    });
    const { result } = hook();

    await act(async () => {
      await result.current.scanAll();
    });

    expect(fetchMock.mock.calls.length).toBe(2);
    expect(result.current.error).toBe("boom");
    expect(result.current.scanningAll).toBe(false);
    // Not "stopped": the walk did not choose to end, it failed, and the panel shows the sentence.
    expect(result.current.stoppedBy).toBeNull();
  });

  test("Scan all refuses a second press while one is running", async () => {
    // A no-op default rather than `| null`: the executor below replaces it before anything waits,
    // and a nullable declaration narrows to `null` at the call site, where `release?.()` then has
    // type `never`. `release` is reassigned inside the promise's executor, which TypeScript cannot
    // see, so the declared type is what the call site has to be callable from.
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    mockGlobalFetch({
      "/api/db/keys/scan": async () => {
        await gate;
        return page(["a"], "0");
      },
    });
    const { result } = hook();

    let running: Promise<void> = Promise.resolve();
    act(() => {
      running = result.current.scanAll();
    });
    await act(async () => {
      await result.current.scanAll();
    });

    release();
    await act(async () => {
      await running;
    });

    expect(result.current.keys).toEqual(["a"]);
  });

  test("reset throws the walk away and starts again at cursor zero", async () => {
    const fetchMock = mockGlobalFetch({ "/api/db/keys/scan": page(["a"], "3") });
    const { result } = hook();

    await act(async () => {
      await result.current.scanMore();
    });
    act(() => {
      result.current.reset();
    });

    expect(result.current.keys).toEqual([]);
    expect(result.current.scanned).toBe(0);
    expect(result.current.total).toBeNull();
    expect(result.current.exhausted).toBe(false);

    await act(async () => {
      await result.current.scanMore();
    });
    expect(bodiesOf(fetchMock)).toMatchObject([{ cursor: "0" }, { cursor: "0" }]);
  });

  test("ignores a page that lands after unmount", async () => {
    /*
     * There is no session to close, because a cursor is a position rather than a handle — but a
     * response still arrives, and setting state on an unmounted hook is the one thing the cleanup
     * has to prevent. Both arms are exercised: a late ANSWER and a late FAILURE, which are two
     * different `return`s in the hook.
     */
    const releases: Array<() => void> = [];
    let mode: "ok" | "fail" = "ok";
    mockGlobalFetch({
      "/api/db/keys/scan": async () => {
        await new Promise<void>((resolve) => {
          releases.push(resolve);
        });
        if (mode === "fail") throw new Error("late failure");
        return page(["late"], "0");
      },
    });

    const first = hook();
    let ok: Promise<unknown> = Promise.resolve();
    act(() => {
      ok = first.result.current.scanMore();
    });
    await waitFor(() => {
      expect(releases.length).toBe(1);
    });
    first.unmount();
    releases[0]();
    await act(async () => {
      await ok;
    });
    expect(first.result.current.keys).toEqual([]);

    mode = "fail";
    const second = hook();
    let bad: Promise<unknown> = Promise.resolve();
    act(() => {
      bad = second.result.current.scanMore();
    });
    await waitFor(() => {
      expect(releases.length).toBe(2);
    });
    second.unmount();
    releases[1]();
    await act(async () => {
      await bad;
    });
    expect(second.result.current.error).toBeNull();
  });

  /**
   * WHAT A WALK THAT WAS THROWN AWAY MAY STILL DO: nothing.
   *
   * `reset` is what a new pattern, a new database and the panel's refresh all run, and the page in
   * the air at that moment belongs to the question that was just abandoned. Letting it land would
   * append another database's keys to a fresh tree and move the cursor to a position in a walk nobody
   * is taking — a sample mixed from two walks, which is the one state the panel cannot explain.
   *
   * The old code got this wrong in a way only a mid-walk reset could show, so each of the three places
   * a late answer used to write is checked on its own: the page, its failure, and a scoped page.
   */
  describe("a page whose walk was discarded", () => {
    /** A gate the test opens to decide when a held page lands. */
    function gate() {
      // A no-op default rather than `| null`: the executor below replaces it before anything waits,
      // and a nullable declaration narrows to `null` at the call site, where `release?.()` then has
      // type `never`.
      let release: () => void = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      return { held, release: () => release() };
    }

    test("does not land its keys, its cursor or its total", async () => {
      const held = gate();
      let call = 0;
      mockGlobalFetch({
        "/api/db/keys/scan": async () => {
          call += 1;
          if (call === 1) {
            await held.held;
            return page(["stale"], "5", 900);
          }
          return page(["fresh"], "0", 31);
        },
      });
      const { result } = hook();

      let stale: Promise<unknown> = Promise.resolve();
      act(() => {
        stale = result.current.scanMore();
      });
      act(() => {
        result.current.reset();
      });
      // The new walk is not blocked by the abandoned page: it belongs to a walk that is gone, and
      // waiting for it would leave a freshly reset panel showing nothing until an answer it has
      // already decided not to use comes back.
      await act(async () => {
        await result.current.scanMore();
      });
      held.release();
      await act(async () => {
        await stale;
      });

      expect(result.current.keys).toEqual(["fresh"]);
      expect(result.current.scanned).toBe(1);
      expect(result.current.total).toBe(31);
      expect(result.current.busy).toBe(false);
    });

    test("does not report its failure against the walk that replaced it", async () => {
      const held = gate();
      let call = 0;
      mockGlobalFetch({
        "/api/db/keys/scan": async () => {
          call += 1;
          if (call === 1) {
            await held.held;
            return { status: 500, json: { error: "NOPERM no scan for you" } };
          }
          return page(["fresh"], "0");
        },
      });
      const { result } = hook();

      let stale: Promise<unknown> = Promise.resolve();
      act(() => {
        stale = result.current.scanMore();
      });
      act(() => {
        result.current.reset();
      });
      await act(async () => {
        await result.current.scanMore();
      });
      held.release();
      await act(async () => {
        await stale;
      });

      // The refusal describes a read the panel has already replaced: shown against the new walk it
      // would be a sentence about a question nobody is asking.
      expect(result.current.error).toBeNull();
      expect(result.current.keys).toEqual(["fresh"]);
    });

    test("a folder page landing after a reset leaves the new walk's page for that folder in flight", async () => {
      const gates = [gate(), gate()];
      let call = 0;
      const fetchMock = mockGlobalFetch({
        "/api/db/keys/scan": async () => {
          const mine = gates[call];
          call += 1;
          await mine?.held;
          return page(["a:x"], "7");
        },
      });
      const { result } = hook();

      let stale: Promise<unknown> = Promise.resolve();
      act(() => {
        stale = result.current.loadMoreUnder(["a"]);
      });
      act(() => {
        result.current.reset();
      });
      let current: Promise<unknown> = Promise.resolve();
      act(() => {
        current = result.current.loadMoreUnder(["a"]);
      });
      gates[0]?.release();
      await act(async () => {
        await stale;
      });

      // The discarded page owned the slot of a walk that is gone: freeing the folder here would let a
      // second page of the CURRENT walk start from the same cursor as the one still in the air.
      expect(result.current.nodeLoading.has(pathKey(["a"]))).toBe(true);
      await act(async () => {
        await result.current.loadMoreUnder(["a"]);
      });
      expect(fetchMock.mock.calls.length).toBe(2);

      gates[1]?.release();
      await act(async () => {
        await current;
      });
      expect(result.current.nodeLoading.size).toBe(0);
    });
  });

  /**
   * The walk scoped to ONE PREFIX, which is the only thing that can answer "is there more under
   * here" about a prefix the global sample happened to miss.
   *
   * The assertions are on the REQUEST as much as on the answer, because the two things that make
   * this different from the global walk are exactly the two fields it sends: a pattern built from the
   * prefix, and a cursor that belongs to that prefix rather than to the walk.
   */
  describe("loadMoreUnder()", () => {
    const APP = ["app", "cache"];
    const APP_PATTERN = "app:cache:*";

    /** The body of the nth request, as the route would have received it. */
    const bodyAt = (fetchMock: { mock: { calls: unknown[][] } }, index: number) =>
      JSON.parse(String((fetchMock.mock.calls[index][1] as RequestInit).body)) as Record<string, unknown>;

    test("asks about the prefix itself, starting where that prefix's walk starts", async () => {
      const fetchMock = mockGlobalFetch({
        "/api/db/keys/scan": (req) => {
          void req;
          return page(["app:cache:ttl"], "17");
        },
      });
      const { result } = hook();

      // The global walk is not started here on purpose: a scoped load must work without it, since the
      // panel's first page may have failed while a folder is still worth asking about.
      await act(async () => {
        await result.current.loadMoreUnder(APP);
      });

      // The batch is the LARGEST the engine declares rather than the global walk's default: a scoped
      // walk is asked in PRESSES, and `MATCH` is not indexed, so a smaller batch does not make one
      // press cheaper — it makes more of them for the same answer.
      expect(bodyAt(fetchMock, 0)).toMatchObject({ cursor: "0", pattern: APP_PATTERN, count: 1000 });
      expect(result.current.keys).toEqual(["app:cache:ttl"]);
      expect(result.current.nodeCursors.get(pathKey(APP))).toBe("17");
    });

    test("continues that prefix's own walk on the next press", async () => {
      const fetchMock = mockGlobalFetch({
        "/api/db/keys/scan": () => page(["app:cache:a"], "17"),
      });
      const { result } = hook();

      await act(async () => {
        await result.current.loadMoreUnder(APP);
      });
      await act(async () => {
        await result.current.loadMoreUnder(APP);
      });

      // The SECOND request carries this prefix's cursor, not the global walk's and not `"0"` again: a
      // row that restarted the prefix every press would re-read the same first page forever.
      expect(bodyAt(fetchMock, 0)).toMatchObject({ cursor: "0" });
      expect(bodyAt(fetchMock, 1)).toMatchObject({ cursor: "17" });
    });

    test("records a spent prefix so the row can stop offering itself", async () => {
      mockGlobalFetch({ "/api/db/keys/scan": page(["app:cache:ttl"], "0") });
      const { result } = hook();

      await act(async () => {
        await result.current.loadMoreUnder(APP);
      });

      expect(result.current.nodeCursors.get(pathKey(APP))).toBe("0");
    });

    test("drops names the server returned that are not under the prefix", async () => {
      // `MATCH` is an unescaped glob and a real key segment can contain `*`, so a scoped answer can
      // carry keys from outside the prefix. They are the server's answer to a question that was not
      // asked, and letting them in would put a key under a folder it does not belong to.
      mockGlobalFetch({
        "/api/db/keys/scan": page(["app:cache:ttl", "app:cached:other", "app:envelope", "elsewhere:x"], "0"),
      });
      const { result } = hook();

      await act(async () => {
        await result.current.loadMoreUnder(APP);
      });

      expect(result.current.keys).toEqual(["app:cache:ttl"]);
    });

    test("escapes the prefix half of the pattern, and ONLY that half", async () => {
      // `[` opens a character class in a Redis glob, so an unescaped prefix would ask the server for
      // a different set of keys entirely. The escaping is the repository's shared `escapeGlob` rule
      // (#427) rather than a copy of it, so this walk and the object surface's own prefix listing
      // cannot drift apart.
      const fetchMock = mockGlobalFetch({
        "/api/db/keys/scan": page(["weird[1:inner", "weirder[x:other"], "0"),
      });
      const { result } = hook();

      await act(async () => {
        await result.current.loadMoreUnder(["weird[1"]);
      });

      expect(bodyAt(fetchMock, 0)).toMatchObject({ pattern: "weird\\[1:*" });
      // And the ANSWER is compared against the real name, unescaped: escaping the keys would drop a
      // literal key that genuinely contains `*`.
      expect(result.current.keys).toEqual(["weird[1:inner"]);
    });

    test("leaves the global walk's progress and cursor alone", async () => {
      let call = 0;
      const fetchMock = mockGlobalFetch({
        "/api/db/keys/scan": () => {
          call += 1;
          // First the global walk's page, then the scoped one, then the global walk's again.
          if (call === 1) return page(["top:one"], "7", 31);
          if (call === 2) return page(["app:cache:ttl"], "3");
          return page(["top:two"], "0", 31);
        },
      });
      const { result } = hook();

      await act(async () => {
        await result.current.scanMore();
      });
      expect(result.current.scanned).toBe(1);

      await act(async () => {
        await result.current.loadMoreUnder(APP);
      });
      // The scoped page handed back a key the global walk had not counted, and it still does not
      // count: `scanned` is measured against `total`, which is the DATABASE's key count, so adding a
      // scoped batch would push the progress line past its own denominator.
      expect(result.current.scanned).toBe(1);
      expect(result.current.total).toBe(31);

      await act(async () => {
        await result.current.scanMore();
      });
      // And the global cursor is where the global walk left it, not where the scoped page did.
      expect(bodyAt(fetchMock, 2)).toMatchObject({ cursor: "7" });
      expect(result.current.keys).toEqual(["top:one", "app:cache:ttl", "top:two"]);
    });

    test("shares the tree's one copy of a key with the global walk", async () => {
      let call = 0;
      mockGlobalFetch({
        "/api/db/keys/scan": () => {
          call += 1;
          return call === 1 ? page(["app:cache:ttl"], "9") : page(["app:cache:ttl"], "0");
        },
      });
      const { result } = hook();

      await act(async () => {
        await result.current.scanMore();
      });
      await act(async () => {
        await result.current.loadMoreUnder(APP);
      });

      expect(result.current.keys).toEqual(["app:cache:ttl"]);
    });

    test("refuses a second page for one prefix while the first is in flight", async () => {
      // A callable default rather than `| null`: the executor below replaces it before anything waits,
      // and a nullable declaration narrows to `null` at the call site, where the call then has type
      // `never`. The opener is assigned inside a promise's executor, which TypeScript cannot see.
      let release: () => void = () => {};
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const fetchMock = mockGlobalFetch({
        "/api/db/keys/scan": async () => {
          await gate;
          return page(["app:cache:ttl"], "0");
        },
      });
      const { result } = hook();

      let first: Promise<void> = Promise.resolve();
      act(() => {
        first = result.current.loadMoreUnder(APP);
      });
      await act(async () => {
        await result.current.loadMoreUnder(APP);
      });

      // Both presses would read the same scoped cursor and both advance from it, so the second would
      // overwrite the position the first earned — the same rule the global walk keeps.
      expect(fetchMock.mock.calls.length).toBe(1);
      release();
      await act(async () => {
        await first;
      });
      expect(result.current.nodeLoading.size).toBe(0);
    });

    test("marks the prefix while its page is in flight", async () => {
      // A callable default rather than `| null`: the executor below replaces it before anything waits,
      // and a nullable declaration narrows to `null` at the call site, where the call then has type
      // `never`. The opener is assigned inside a promise's executor, which TypeScript cannot see.
      let release: () => void = () => {};
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      mockGlobalFetch({
        "/api/db/keys/scan": async () => {
          await gate;
          return page(["app:cache:ttl"], "0");
        },
      });
      const { result } = hook();

      let pending: Promise<void> = Promise.resolve();
      act(() => {
        pending = result.current.loadMoreUnder(APP);
      });
      await waitFor(() => {
        expect(result.current.nodeLoading.has(pathKey(APP))).toBe(true);
      });

      release();
      await act(async () => {
        await pending;
      });
      expect(result.current.nodeLoading.has(pathKey(APP))).toBe(false);
    });

    test("reports a scoped failure without ending the walk somebody else started", async () => {
      let call = 0;
      mockGlobalFetch({
        "/api/db/keys/scan": () => {
          call += 1;
          if (call === 1) return page(["top:one"], "7", 31);
          if (call === 2) return { status: 500, json: { error: "NOPERM no scan for you" } };
          return page(["top:two"], "0", 31);
        },
      });
      const { result } = hook();

      await act(async () => {
        await result.current.scanMore();
      });
      await act(async () => {
        await result.current.loadMoreUnder(APP);
      });
      expect(result.current.error).toBe("NOPERM no scan for you");
      // The prefix keeps no cursor, so its next press re-asks the batch that failed rather than
      // skipping it — the same rule the global walk keeps.
      expect(result.current.nodeCursors.get(pathKey(APP))).toBeUndefined();

      // AND THE WALK STILL RUNS. A prefix that refused is not a reason to end a walk started at the
      // database level, which is why this path does not set the loop's own failure flag.
      await act(async () => {
        await result.current.scanMore();
      });
      expect(result.current.keys).toEqual(["top:one", "top:two"]);
    });

    test("clears every prefix's walk on reset", async () => {
      const fetchMock = mockGlobalFetch({ "/api/db/keys/scan": page(["app:cache:ttl"], "17") });
      const { result } = hook();

      await act(async () => {
        await result.current.loadMoreUnder(APP);
      });
      act(() => {
        result.current.reset();
      });
      expect(result.current.nodeCursors.size).toBe(0);
      expect(result.current.nodeLoading.size).toBe(0);

      await act(async () => {
        await result.current.loadMoreUnder(APP);
      });
      // From the start, not from where the discarded walk stood: a cursor left standing would answer
      // the next walk's Load more with keys from the walk that was thrown away.
      expect(bodyAt(fetchMock, 1)).toMatchObject({ cursor: "0" });
    });

    test("ignores a scoped page that lands after unmount", async () => {
      const releases: Array<() => void> = [];
      let mode: "ok" | "fail" = "ok";
      mockGlobalFetch({
        "/api/db/keys/scan": async () => {
          await new Promise<void>((resolve) => {
            releases.push(resolve);
          });
          if (mode === "fail") throw new Error("late scoped failure");
          return page(["app:cache:ttl"], "0");
        },
      });

      const first = hook();
      let ok: Promise<void> = Promise.resolve();
      act(() => {
        ok = first.result.current.loadMoreUnder(APP);
      });
      await waitFor(() => {
        expect(releases.length).toBe(1);
      });
      first.unmount();
      releases[0]();
      await act(async () => {
        await ok;
      });
      expect(first.result.current.nodeCursors.size).toBe(0);

      mode = "fail";
      const second = hook();
      let bad: Promise<void> = Promise.resolve();
      act(() => {
        bad = second.result.current.loadMoreUnder(APP);
      });
      await waitFor(() => {
        expect(releases.length).toBe(2);
      });
      second.unmount();
      releases[1]();
      await act(async () => {
        await bad;
      });
      expect(second.result.current.error).toBeNull();
    });

    test("drops a scoped page whose walk was thrown away, cursor and keys alike", async () => {
      // A no-op default rather than `| null`: the executor below replaces it before anything waits,
      // and a nullable declaration narrows to `null` at the call site, where `release?.()` then has
      // type `never`.
      let release: () => void = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      let call = 0;
      const fetchMock = mockGlobalFetch({
        "/api/db/keys/scan": async () => {
          call += 1;
          if (call === 1) return page(["app:env"], "9");
          // The scoped page, held so the walk can be thrown away while it is in the air.
          if (call === 2) {
            await held;
            return page(["app:late"], "0");
          }
          return page(["fresh:key"], "0");
        },
      });
      const { result } = hook();

      await act(async () => {
        await result.current.scanMore();
      });
      let scoped: Promise<void> = Promise.resolve();
      act(() => {
        scoped = result.current.loadMoreUnder(APP);
      });
      act(() => {
        result.current.reset();
      });
      await act(async () => {
        await result.current.scanMore();
      });
      release();
      await act(async () => {
        await scoped;
      });

      // A prefix's cursor belongs to the walk it was measured in: recorded against the new one it
      // would answer a later Load more with keys from a key space nobody is looking at.
      expect(result.current.keys).toEqual(["fresh:key"]);
      expect(result.current.nodeCursors.size).toBe(0);
      expect(result.current.scanned).toBe(1);
      expect(bodyAt(fetchMock, 2)).toMatchObject({ cursor: "0" });
    });
  });
});

describe("the held-key limit", () => {
  test("takes the limit's worth of a page and then refuses every further walk", async () => {
    const fetchMock = mockGlobalFetch({
      "/api/db/keys/scan": page(
        Array.from({ length: HELD_KEY_LIMIT + 1 }, (_, index) => `bulk:${index}`),
        "7",
      ),
    });
    const { result } = hook();

    await act(async () => {
      await result.current.scanMore();
    });

    // HANDED and HELD are two different numbers and both are reported: the walk was given ten thousand
    // and one keys, the tree holds the limit's worth of them, and the difference is the tail this
    // bound refused rather than keys that were never walked.
    expect(result.current.scanned).toBe(HELD_KEY_LIMIT + 1);
    expect(result.current.keys.length).toBe(HELD_KEY_LIMIT);

    // A full tree is NOT a spent walk: the cursor is still live, and nothing arrives now because the
    // panel cannot take it - so a reader who narrows the pattern gets a fresh walk from cursor zero.
    expect(result.current.exhausted).toBe(false);

    // The next page would be a page bought to drop, so it is not taken.
    await act(async () => {
      await result.current.scanMore();
    });
    expect(fetchMock.mock.calls.length).toBe(1);

    // A prefix's own walk refuses before it even asks: no cursor recorded, nothing in flight.
    await act(async () => {
      await result.current.loadMoreUnder(["bulk", "0"]);
    });
    expect(fetchMock.mock.calls.length).toBe(1);
    expect(result.current.nodeCursors.size).toBe(0);
  });

  /**
   * Load more fills the tree AHEAD of the walk: its keys join the tree and not the walk's count, so
   * the tree can reach the limit while the walk is short of Scan all's cap and its cursor is live.
   * A Scan all pressed then has nothing it may take, and it must end there rather than ask a full
   * tree for a page forever, a loop that never yields and that no Stop press could reach.
   */
  test("ends a Scan all at the limit when Load more filled the tree ahead of the walk", async () => {
    const fetchMock = mockGlobalFetch({
      "/api/db/keys/scan": endlessKeys((pattern, index) => (pattern === "" ? `top:${index}` : `app:${index}`)),
    });
    const { result } = hook();

    // The first page, as the panel takes it, then nine presses of Load more under `app`: 9,500 keys
    // held against a walk that has counted 500, so the panel still offers Scan all.
    await act(async () => {
      await result.current.scanMore();
    });
    for (let press = 0; press < 9; press += 1) {
      // oxlint-disable-next-line no-await-in-loop -- each press continues the prefix's walk from the cursor the last one wrote.
      await act(async () => {
        await result.current.loadMoreUnder(["app"]);
      });
    }
    expect(result.current.keys.length).toBe(9_500);
    expect(result.current.scanned).toBe(500);
    const asked = fetchMock.mock.calls.length;

    let unaided = false;
    await act(async () => {
      unaided = await endsUnaided(result.current.scanAll, result.current.stop);
    });

    expect(unaided).toBe(true);
    // One page filled the tree, and nothing was asked for after it.
    expect(fetchMock.mock.calls.length).toBe(asked + 1);
    expect(result.current.keys.length).toBe(HELD_KEY_LIMIT);
    expect(result.current.scanningAll).toBe(false);
    expect(result.current.exhausted).toBe(false);
    // The limit's sentence is the panel's, drawn from the tree's size, so Scan all adds none of its own.
    expect(result.current.stoppedBy).toBeNull();
  });
});

/**
 * The walk in a declared shape (spec 3.4, 4.6): a prefix walk's provider's pages, with an opaque
 * cursor, a prefix Load more and the keys a page left out.
 */
describe("a walk in a declared shape", () => {
  afterEach(() => {
    restoreGlobalFetch();
  });

  const PREFIX_SCAN = {
    defaultCount: 500,
    maxCount: 1000,
    separator: "/",
    cursor: "opaque",
    pattern: "prefix",
    totalScope: "walk",
  } as const;
  const REASON = "a key that is not UTF-8 text has no name a row could carry; a typed get shows it in base64.";

  /** A page with the keys it left out, in the shape the route answers with. */
  function skippingPage(keys: string[], cursor: string, count: number): MockFetchResponse {
    return { json: { keys, cursor, total: 9, types: {}, skipped: { count, reason: REASON } } };
  }

  /** The body of the nth request, as the route would have received it. */
  const bodyAt = (fetchMock: { mock: { calls: unknown[][] } }, index: number) =>
    JSON.parse(String((fetchMock.mock.calls[index][1] as RequestInit).body)) as Record<string, unknown>;

  function prefixHook() {
    return renderHook(() => useKeyScan({ connection: CONNECTION, capability: PREFIX_SCAN, pattern: "" }));
  }

  test("hands an opaque cursor back exactly as the page wrote it", async () => {
    const opaque = "k:L2FwcC9i:12:9";
    const fetchMock = mockGlobalFetch({
      "/api/db/keys/scan": async (req) =>
        (await cursorOf(req)) === "0" ? page(["/app/a"], opaque, 9) : page(["/app/b"], "0", 9),
    });
    const { result } = prefixHook();

    await act(async () => {
      await result.current.scanMore();
    });
    await act(async () => {
      await result.current.scanMore();
    });

    expect(bodiesOf(fetchMock).map((body) => body.cursor)).toEqual(["0", opaque]);
    expect(result.current.keys).toEqual(["/app/a", "/app/b"]);
    expect(result.current.exhausted).toBe(true);
  });

  test('a page that answers total 0 under "none" keeps the walk going to cursor "0"', async () => {
    const uncounted = { ...PREFIX_SCAN, totalScope: "none" } as const;
    const next = "k:L2FwcC9i:h";
    const fetchMock = mockGlobalFetch({
      "/api/db/keys/scan": async (req) =>
        (await cursorOf(req)) === "0" ? page(["/app/a"], next, 0) : page(["/app/b"], "0", 0),
    });
    const { result } = renderHook(() => useKeyScan({ connection: CONNECTION, capability: uncounted, pattern: "" }));

    await act(async () => {
      await result.current.scanMore();
    });
    // A total of 0 is not the end of anything: only the cursor ends a walk.
    expect(result.current.exhausted).toBe(false);
    expect(result.current.total).toBe(0);

    await act(async () => {
      await result.current.scanMore();
    });
    expect(bodiesOf(fetchMock).map((body) => body.cursor)).toEqual(["0", next]);
    expect(result.current.keys).toEqual(["/app/a", "/app/b"]);
    expect(result.current.exhausted).toBe(true);
  });

  test("passes a page's skipped keys through and adds them up across the walk's pages", async () => {
    mockGlobalFetch({
      "/api/db/keys/scan": async (req) =>
        (await cursorOf(req)) === "0" ? skippingPage(["/a"], "k:x:3:9", 2) : skippingPage(["/b"], "0", 1),
    });
    const { result } = prefixHook();

    // Nothing is left out before a page says so: null, and not a zero count a panel would draw.
    expect(result.current.skipped).toBeNull();
    await act(async () => {
      await result.current.scanMore();
    });
    expect(result.current.skipped).toEqual({ count: 2, reason: REASON });

    await act(async () => {
      await result.current.scanMore();
    });
    expect(result.current.skipped).toEqual({ count: 3, reason: REASON });
  });

  test("gives the reason of the latest page that left a key out", async () => {
    const later = "the second page's own words.";
    mockGlobalFetch({
      "/api/db/keys/scan": async (req) =>
        (await cursorOf(req)) === "0"
          ? skippingPage(["/a"], "k:x:3:9", 2)
          : { json: { keys: ["/b"], cursor: "0", total: 9, types: {}, skipped: { count: 1, reason: later } } },
    });
    const { result } = prefixHook();

    await act(async () => {
      await result.current.scanMore();
    });
    await act(async () => {
      await result.current.scanMore();
    });

    // The count is the walk's, added up; the words are the provider's latest, and are never joined.
    expect(result.current.skipped).toEqual({ count: 3, reason: later });
  });

  test("leaves skipped at null for a page that left nothing out", async () => {
    mockGlobalFetch({ "/api/db/keys/scan": skippingPage(["/a"], "0", 0) });
    const { result } = prefixHook();

    await act(async () => {
      await result.current.scanMore();
    });

    // A zero count says nothing was left out, which the panel must not draw as a line.
    expect(result.current.skipped).toBeNull();
  });

  test("throws the skipped count away with the walk", async () => {
    mockGlobalFetch({ "/api/db/keys/scan": skippingPage(["/a"], "k:x:3:9", 2) });
    const { result } = prefixHook();

    await act(async () => {
      await result.current.scanMore();
    });
    act(() => {
      result.current.reset();
    });
    expect(result.current.skipped).toBeNull();

    await act(async () => {
      await result.current.scanMore();
    });
    // The restarted walk counts its own pages from nothing, never on top of the old walk's.
    expect(result.current.skipped).toEqual({ count: 2, reason: REASON });
  });

  test("leaves skipped untouched in a prefix's Load more, as it leaves scanned", async () => {
    let call = 0;
    mockGlobalFetch({
      "/api/db/keys/scan": () => {
        call += 1;
        return call === 1 ? skippingPage(["/app/a"], "k:x:3:9", 2) : skippingPage(["/app/b"], "0", 5);
      },
    });
    const { result } = prefixHook();

    await act(async () => {
      await result.current.scanMore();
    });
    await act(async () => {
      await result.current.loadMoreUnder(["", "app"]);
    });

    expect(result.current.keys).toEqual(["/app/a", "/app/b"]);
    expect(result.current.skipped).toEqual({ count: 2, reason: REASON });
    expect(result.current.scanned).toBe(1);
  });

  test("asks a prefix's Load more for the bare prefix and keeps that prefix's opaque cursor", async () => {
    const opaque = "k:L2Fw:7:12";
    const fetchMock = mockGlobalFetch({
      "/api/db/keys/scan": async (req) =>
        (await cursorOf(req)) === "0" ? page(["/app/a", "/app/b", "/apple/x"], opaque, 12) : page(["/app/c"], "0", 12),
    });
    const { result } = prefixHook();

    await act(async () => {
      await result.current.loadMoreUnder(["", "app"]);
    });
    await act(async () => {
      await result.current.loadMoreUnder(["", "app"]);
    });

    // The bare prefix and its separator, the rule the Sidebar hands a row's name over by, and the
    // largest batch the engine declares, as a Redis Load more asks for.
    expect(bodyAt(fetchMock, 0)).toMatchObject({ cursor: "0", pattern: "/app/", count: 1000 });
    expect(bodyAt(fetchMock, 1)).toMatchObject({ cursor: opaque, pattern: "/app/" });
    // A key the answer held that is not under the prefix by segments is dropped, as on Redis.
    expect(result.current.keys).toEqual(["/app/a", "/app/b", "/app/c"]);
    expect(result.current.nodeCursors.get(pathKey(["", "app"]))).toBe("0");
  });

  test("asks the root row's Load more for the separator itself", async () => {
    const fetchMock = mockGlobalFetch({ "/api/db/keys/scan": page(["/a"], "0", 1) });
    const { result } = prefixHook();

    await act(async () => {
      await result.current.loadMoreUnder([""]);
    });

    expect(bodyAt(fetchMock, 0)).toMatchObject({ pattern: "/" });
  });

  test("asks the Load more of a folder whose last segment is a star for that folder's own range", async () => {
    const fetchMock = mockGlobalFetch({ "/api/db/keys/scan": page(["/a/*/x"], "0", 1) });
    const { result } = prefixHook();

    await act(async () => {
      await result.current.loadMoreUnder(["", "a", "*"]);
    });

    // Under a prefix declaration `*` is a byte of the segment, so the folder's range is `/a/*/`. Its
    // joined name `/a/*`, read as a folder's advertised form, would walk `/a/`, the folder above it.
    expect(bodyAt(fetchMock, 0)).toMatchObject({ cursor: "0", pattern: "/a/*/" });
    expect(result.current.keys).toEqual(["/a/*/x"]);
  });

  test("names the prefix when Scan all stops at its cap", async () => {
    const wide = { ...PREFIX_SCAN, defaultCount: SCAN_ALL_MAX_KEYS, maxCount: SCAN_ALL_MAX_KEYS };
    mockGlobalFetch({
      "/api/db/keys/scan": page(
        Array.from({ length: SCAN_ALL_MAX_KEYS }, (_, index) => `/bulk/${index}`),
        "k:L2J1bGs:5:20000",
        20_000,
      ),
    });
    const { result } = renderHook(() => useKeyScan({ connection: CONNECTION, capability: wide, pattern: "" }));

    await act(async () => {
      await result.current.scanAll();
    });

    expect(result.current.stoppedBy).toBe("Stopped after 10,000 keys. Narrow the prefix to walk a smaller key space.");
  });

  /**
   * A key a page left out was walked as surely as one it named (spec 4.6): the provider read it, and it took
   * its room on the page. So Scan all's cap counts both, or a prefix of keys that are not UTF-8 text
   * is read whole by a gesture the cap says stops after ten thousand keys.
   */
  test("counts the keys a page left out toward Scan all's cap", async () => {
    // Two hundred pages that name nothing and leave out a batch each: 100,000 keys, ten times the cap.
    let pages = 0;
    const fetchMock = mockGlobalFetch({
      "/api/db/keys/scan": () => {
        pages += 1;
        return skippingPage([], pages === 200 ? "0" : `k:page-${pages}:7:100000`, PREFIX_SCAN.defaultCount);
      },
    });
    const { result } = prefixHook();

    await act(async () => {
      await result.current.scanAll();
    });

    // The cap's own arithmetic, twenty round trips of 500, and not the two hundred of the whole key space.
    expect(fetchMock.mock.calls.length).toBe(SCAN_ALL_MAX_KEYS / PREFIX_SCAN.defaultCount);
    expect(result.current.exhausted).toBe(false);
    expect(result.current.stoppedBy).toBe("Stopped after 10,000 keys. Narrow the prefix to walk a smaller key space.");
    expect(result.current.skipped).toEqual({ count: SCAN_ALL_MAX_KEYS, reason: REASON });
    expect(result.current.scanned).toBe(0);
  });

  test("adds the keys a page named and the keys it left out toward the cap", async () => {
    // Ten named keys and 490 left out a page: the cap is spent at twenty pages, not at the thousand it
    // takes to be handed ten thousand names.
    let pages = 0;
    const fetchMock = mockGlobalFetch({
      "/api/db/keys/scan": () => {
        pages += 1;
        const named = Array.from({ length: 10 }, (_, index) => `/bulk/${pages}/${index}`);
        return skippingPage(named, pages === 2_000 ? "0" : `k:page-${pages}:7:1000000`, 490);
      },
    });
    const { result } = prefixHook();

    await act(async () => {
      await result.current.scanAll();
    });

    expect(fetchMock.mock.calls.length).toBe(SCAN_ALL_MAX_KEYS / PREFIX_SCAN.defaultCount);
    expect(result.current.scanned).toBe(200);
    expect(result.current.skipped).toEqual({ count: 9_800, reason: REASON });
    expect(result.current.stoppedBy).toBe("Stopped after 10,000 keys. Narrow the prefix to walk a smaller key space.");
  });

  /**
   * The held limit's end of a Scan all, reached the way a prefix panel reaches it: the root row's
   * Load more reads `/` while the walk covers one prefix, so its keys are ones the walk never counts,
   * and one press is enough for the walk to fill the tree short of its cap.
   */
  test("ends a Scan all at the held limit when the root row's Load more read keys outside the prefix", async () => {
    const fetchMock = mockGlobalFetch({
      "/api/db/keys/scan": endlessKeys((pattern, index) =>
        pattern === "/registry/pods/" ? `/registry/pods/${index}` : `/registry/configmaps/${index}`,
      ),
    });
    const { result } = renderHook(() =>
      useKeyScan({ connection: CONNECTION, capability: PREFIX_SCAN, pattern: "/registry/pods/" }),
    );

    await act(async () => {
      await result.current.scanMore();
    });
    await act(async () => {
      await result.current.loadMoreUnder([""]);
    });
    expect(result.current.keys.length).toBe(1_500);
    const asked = fetchMock.mock.calls.length;

    let unaided = false;
    await act(async () => {
      unaided = await endsUnaided(result.current.scanAll, result.current.stop);
    });

    expect(unaided).toBe(true);
    // Seventeen pages of the prefix fill the tree with 9,000 keys walked, short of the cap, and
    // nothing is asked for after them.
    expect(fetchMock.mock.calls.length).toBe(asked + 17);
    expect(result.current.scanned).toBe(9_000);
    expect(result.current.keys.length).toBe(HELD_KEY_LIMIT);
    expect(result.current.scanningAll).toBe(false);
    expect(result.current.stoppedBy).toBeNull();
  });
});

/**
 * A walk listed ONE LEVEL AT A TIME (Keys panel levels, spec 3.5): an engine that declares `levels`
 * is asked for a level, answers the folder prefixes of that level beside its keys, and the hook holds
 * the folders as the tree's server folders. The three shipped engines declare no levels and send
 * exactly the bodies they always did.
 */
describe("a walk listed one level at a time", () => {
  afterEach(() => {
    restoreGlobalFetch();
  });

  const LEVEL_SCAN = {
    defaultCount: 500,
    maxCount: 1000,
    separator: "/",
    cursor: "opaque",
    pattern: "prefix",
    totalScope: "none",
    levels: { rootKind: "bucket" },
  } as const;
  const COUNTED_PREFIX_LIKE = {
    defaultCount: 500,
    maxCount: 1000,
    separator: "/",
    cursor: "opaque",
    pattern: "prefix",
    totalScope: "walk",
  } as const;
  const UNCOUNTED_PREFIX_LIKE = { ...COUNTED_PREFIX_LIKE, totalScope: "none" } as const;

  /** A level page, in the shape the route answers with. */
  function levelPage(keys: string[], prefixes: string[], cursor: string): MockFetchResponse {
    return { json: { keys, prefixes, cursor, total: 0, types: {} } };
  }

  function levelHook() {
    return renderHook(() => useKeyScan({ connection: CONNECTION, capability: LEVEL_SCAN, pattern: "" }));
  }

  test("sends no level key and holds no folders under the Redis declaration, a counted prefix walk and an uncounted prefix walk", async () => {
    for (const capability of [CAPABILITY, COUNTED_PREFIX_LIKE, UNCOUNTED_PREFIX_LIKE]) {
      const fetchMock = mockGlobalFetch({ "/api/db/keys/scan": page(["a/x", "a:y"], "c1") });
      const { result, unmount } = renderHook(() => useKeyScan({ connection: CONNECTION, capability, pattern: "" }));

      // oxlint-disable-next-line no-await-in-loop -- one declaration at a time: each owns the global fetch mock.
      await act(async () => {
        await result.current.scanMore();
      });
      // oxlint-disable-next-line no-await-in-loop -- one declaration at a time: each owns the global fetch mock.
      await act(async () => {
        await result.current.loadMoreUnder(["a"]);
      });

      const bodies = bodiesOf(fetchMock);
      expect(bodies.length).toBe(2);
      expect(bodies.some((body) => "level" in body)).toBe(false);
      expect(result.current.folders).toEqual([]);
      unmount();
      restoreGlobalFetch();
    }
  });

  test("asks for a level and holds the page's folders, counting keys and folders as listed", async () => {
    const fetchMock = mockGlobalFetch({ "/api/db/keys/scan": levelPage(["readme"], ["a/", "z/"], "c1") });
    const { result } = levelHook();

    await act(async () => {
      await result.current.scanMore();
    });

    const body = bodiesOf(fetchMock)[0];
    expect(body).toMatchObject({ cursor: "0", count: 500, level: true });
    expect("pattern" in body).toBe(false);
    expect(result.current.folders).toEqual(["a/", "z/"]);
    expect(result.current.keys).toEqual(["readme"]);
    expect(result.current.scanned).toBe(3);
  });

  test("a package's projected level shape is asked for a level and its folders are held, as a legacy levels declaration's are", async () => {
    const capability = capabilityKeyScan({
      defaultCount: 200,
      maxCount: 1000,
      separator: "/",
      cursor: "opaque",
      pattern: "prefix",
      totalScope: "none",
      levels: true,
    });
    const fetchMock = mockGlobalFetch({ "/api/db/keys/scan": levelPage(["readme"], ["a/", "z/"], "0") });
    const { result } = renderHook(() => useKeyScan({ connection: CONNECTION, capability, pattern: "" }));

    await act(async () => {
      await result.current.scanMore();
    });

    expect(bodiesOf(fetchMock)[0]).toMatchObject({ cursor: "0", count: 200, level: true });
    expect(result.current.folders).toEqual(["a/", "z/"]);
    expect(result.current.keys).toEqual(["readme"]);
    expect(result.current.scanned).toBe(3);
  });

  test("lists a folder's own level with the largest batch, and continues it from its own cursor", async () => {
    const fetchMock = mockGlobalFetch({
      "/api/db/keys/scan": async (req) => {
        const body = (await req.json()) as { pattern?: string; cursor: string };
        if (body.pattern === undefined) return levelPage([], ["a/"], "0");
        // `b/x/` is outside the folder asked about, and is held to the folder's segments as a key is.
        return body.cursor === "0"
          ? levelPage(["a/k1"], ["a/b/", "a/c/", "b/x/"], "a:1")
          : levelPage(["a/k2"], ["a/d/"], "0");
      },
    });
    const { result } = levelHook();

    await act(async () => {
      await result.current.scanMore();
    });
    await act(async () => {
      await result.current.loadMoreUnder(["a"]);
    });

    expect(bodiesOf(fetchMock)[1]).toMatchObject({ cursor: "0", pattern: "a/", count: 1000, level: true });
    expect(result.current.folders).toEqual(["a/", "a/b/", "a/c/"]);
    expect(result.current.keys).toEqual(["a/k1"]);
    expect(result.current.nodeAdded.get(pathKey(["a"]))).toBe(3);
    // The folder's page is not the panel's walk, so the progress stays the walk's own.
    expect(result.current.scanned).toBe(1);

    await act(async () => {
      await result.current.loadMoreUnder(["a"]);
    });

    expect(bodiesOf(fetchMock)[2]).toMatchObject({ cursor: "a:1", pattern: "a/", level: true });
    expect(result.current.folders).toEqual(["a/", "a/b/", "a/c/", "a/d/"]);
    expect(result.current.keys).toEqual(["a/k1", "a/k2"]);
    expect(result.current.nodeCursors.get(pathKey(["a"]))).toBe("0");
  });

  test("a key read again is one page from the start of its own name, and a type nobody states changes nothing", async () => {
    let types: Record<string, string> = { top: "1 KB" };
    const fetchMock = mockGlobalFetch({ "/api/db/keys/scan": async () => page(["top"], "c1", 0, types) });
    const { result } = levelHook();
    await act(async () => void (await result.current.scanMore()));
    types = { top: "2 KB" };
    await act(async () => result.current.rereadKey("top"));
    expect(bodiesOf(fetchMock)[1]).toMatchObject({ cursor: "0", pattern: "top", level: true });
    expect(result.current.types.get("top")).toBe("2 KB");
    types = {};
    await act(async () => result.current.rereadKey("top"));
    expect(result.current.types.get("top")).toBe("2 KB");
    // The walk goes on from where it stood.
    await act(async () => void (await result.current.scanMore()));
    expect(bodiesOf(fetchMock)[3]).toMatchObject({ cursor: "c1" });
  });

  test("a key read again for a walk that was thrown away writes nothing into the next one", async () => {
    const held: ((answer: MockFetchResponse) => void)[] = [];
    let holding = false;
    mockGlobalFetch({
      "/api/db/keys/scan": async () =>
        holding
          ? await new Promise<MockFetchResponse>((resolve) => held.push(resolve))
          : page(["top"], "0", 0, { top: "1 KB" }),
    });
    const { result } = levelHook();
    await act(async () => void (await result.current.scanMore()));
    holding = true;
    let reads: Promise<unknown> = Promise.resolve();
    act(() => {
      reads = Promise.all([result.current.rereadKey("top"), result.current.rereadKey("top")]);
    });
    await waitFor(() => expect(held).toHaveLength(2));
    holding = false;
    act(() => result.current.reset());
    await act(async () => void (await result.current.scanMore()));
    held[0]?.(page(["top"], "0", 0, { top: "9 KB" }));
    held[1]?.({ ok: false, status: 500, json: { error: "The store is away." } });
    await act(async () => void (await reads));
    expect([result.current.types.get("top"), result.current.error]).toEqual(["1 KB", null]);
  });

  test("a spent level stops the panel's walk and leaves a folder's own listing working", async () => {
    const fetchMock = mockGlobalFetch({
      "/api/db/keys/scan": async (req) => {
        const body = (await req.json()) as { pattern?: string };
        return body.pattern === undefined ? levelPage([], ["a/"], "0") : levelPage(["a/x"], [], "0");
      },
    });
    const { result } = levelHook();

    await act(async () => {
      await result.current.scanMore();
    });
    expect(result.current.exhausted).toBe(true);

    let asked = true;
    await act(async () => {
      asked = await result.current.scanMore();
    });
    expect(asked).toBe(false);
    expect(fetchMock.mock.calls.length).toBe(1);

    await act(async () => {
      await result.current.loadMoreUnder(["a"]);
    });
    expect(fetchMock.mock.calls.length).toBe(2);
    expect(result.current.keys).toEqual(["a/x"]);
  });

  test("reset empties the folders and drops a folder's page that lands after it", async () => {
    // A no-op default rather than `| null`: the executor below replaces it before anything waits.
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    mockGlobalFetch({
      "/api/db/keys/scan": async (req) => {
        const body = (await req.json()) as { pattern?: string };
        if (body.pattern === undefined) return levelPage([], ["a/"], "0");
        await gate;
        return levelPage(["a/x"], ["a/b/"], "0");
      },
    });
    const { result } = levelHook();

    await act(async () => {
      await result.current.scanMore();
    });
    expect(result.current.folders).toEqual(["a/"]);

    let pending: Promise<void> = Promise.resolve();
    act(() => {
      pending = result.current.loadMoreUnder(["a"]);
    });
    act(() => {
      result.current.reset();
    });
    expect(result.current.folders).toEqual([]);

    release();
    await act(async () => {
      await pending;
    });
    expect(result.current.folders).toEqual([]);
    expect(result.current.keys).toEqual([]);
  });

  /**
   * A server folder whose last segment is empty (`a//`) or is a lone `*` lists ITS OWN
   * range when opened. `pathPattern` reads the path, never the name, so `["a", "*"]` is not read
   * as the folder mark of `a/`.
   */
  test("a folder whose last segment is empty or * lists its own range", async () => {
    const fetchMock = mockGlobalFetch({
      "/api/db/keys/scan": async (req) => {
        const body = (await req.json()) as { pattern?: string };
        if (body.pattern === "a//") return levelPage(["a//k"], ["a//b/"], "0");
        if (body.pattern === "a/*/") return levelPage(["a/*/x"], [], "0");
        return levelPage([], ["a/"], "0");
      },
    });
    const { result } = levelHook();

    await act(async () => {
      await result.current.scanMore();
    });
    await act(async () => {
      await result.current.loadMoreUnder(["a", ""]);
    });
    await act(async () => {
      await result.current.loadMoreUnder(["a", "*"]);
    });

    const bodies = bodiesOf(fetchMock);
    expect(bodies[1]).toMatchObject({ pattern: "a//", level: true });
    expect(bodies[2]).toMatchObject({ pattern: "a/*/", level: true });
    expect(result.current.folders).toEqual(["a/", "a//b/"]);
    expect(result.current.keys).toEqual(["a//k", "a/*/x"]);
  });

  test("counts held folders and keys against one limit, absorbing a page's folders first", async () => {
    const fetchMock = mockGlobalFetch({
      "/api/db/keys/scan": levelPage(
        Array.from({ length: HELD_KEY_LIMIT - 1 }, (_, index) => `k${index}`),
        ["a/", "b/"],
        "c1",
      ),
    });
    const { result } = levelHook();

    await act(async () => {
      await result.current.scanMore();
    });

    // 9,999 keys and 2 folders were handed over: the folders went in first, and the keys stopped at
    // ten thousand entries in all.
    expect(result.current.folders).toEqual(["a/", "b/"]);
    expect(result.current.keys.length).toBe(HELD_KEY_LIMIT - 2);

    // Full, so neither the walk nor a folder's own listing buys a page it would drop.
    let asked = true;
    await act(async () => {
      asked = await result.current.scanMore();
    });
    expect(asked).toBe(false);
    await act(async () => {
      await result.current.loadMoreUnder(["a"]);
    });
    expect(fetchMock.mock.calls.length).toBe(1);
    expect(result.current.nodeCursors.size).toBe(0);
  });

  test("under the Redis declaration the limit falls at the same key as it always did", async () => {
    mockGlobalFetch({
      "/api/db/keys/scan": page(
        Array.from({ length: HELD_KEY_LIMIT + 1 }, (_, index) => `bulk:${index}`),
        "7",
      ),
    });
    const { result } = hook();

    await act(async () => {
      await result.current.scanMore();
    });

    expect(result.current.keys.length).toBe(HELD_KEY_LIMIT);
    expect(result.current.keys.at(-1)).toBe(`bulk:${HELD_KEY_LIMIT - 1}`);
    expect(result.current.folders).toEqual([]);
  });

  test("ends a Scan all at 10,000 entries with the level sentence", async () => {
    const fetchMock = mockGlobalFetch({
      "/api/db/keys/scan": levelPage(
        Array.from({ length: SCAN_ALL_MAX_KEYS - 10 }, (_, index) => `k${index}`),
        Array.from({ length: 10 }, (_, index) => `p${index}/`),
        "c1",
      ),
    });
    const { result } = levelHook();

    await act(async () => {
      await result.current.scanAll();
    });

    expect(fetchMock.mock.calls.length).toBe(1);
    expect(result.current.stoppedBy).toBe(
      "Stopped after 10,000 entries. Narrow the prefix to list a smaller part of the key space.",
    );
  });

  test("holds a folder marker twice: its folder in the parent level and its key in its own", async () => {
    mockGlobalFetch({
      "/api/db/keys/scan": async (req) => {
        const body = (await req.json()) as { pattern?: string };
        return body.pattern === "m/" ? levelPage(["m/", "m/x"], [], "0") : levelPage([], ["m/"], "0");
      },
    });
    const { result } = levelHook();

    await act(async () => {
      await result.current.scanMore();
    });
    await act(async () => {
      await result.current.loadMoreUnder(["m"]);
    });

    expect(result.current.folders).toEqual(["m/"]);
    expect(result.current.keys).toEqual(["m/", "m/x"]);
  });

  test("with 9,998 other keys held, the marker's folder and key reach the limit and the next key is dropped", async () => {
    mockGlobalFetch({
      "/api/db/keys/scan": async (req) => {
        const body = (await req.json()) as { pattern?: string };
        if (body.pattern === "m/") return levelPage(["m/", "m/x"], [], "0");
        return levelPage(
          Array.from({ length: HELD_KEY_LIMIT - 2 }, (_, index) => `k${index}`),
          ["m/"],
          "0",
        );
      },
    });
    const { result } = levelHook();

    await act(async () => {
      await result.current.scanMore();
    });
    await act(async () => {
      await result.current.loadMoreUnder(["m"]);
    });

    expect(result.current.folders).toEqual(["m/"]);
    expect(result.current.keys.length).toBe(HELD_KEY_LIMIT - 1);
    expect(result.current.keys).toContain("m/");
    expect(result.current.keys).not.toContain("m/x");
  });

  test("hands back no folder of the last question on the first render of a question with another capability", async () => {
    mockGlobalFetch({ "/api/db/keys/scan": levelPage(["readme"], ["a/", "z/"], "c1") });
    // Every render's folders, in order, read inside the render itself: an effect cannot have run yet
    // on the first render of a new question, so this is what the panel's tree is built from there.
    const seen: Array<readonly string[]> = [];
    const { result, rerender } = renderHook(
      ({ capability }: { capability: typeof LEVEL_SCAN | typeof CAPABILITY }) => {
        const scan = useKeyScan({ connection: CONNECTION, capability, pattern: "" });
        seen.push(scan.folders);
        return scan;
      },
      { initialProps: { capability: LEVEL_SCAN as typeof LEVEL_SCAN | typeof CAPABILITY } },
    );
    await act(async () => {
      await result.current.scanMore();
    });
    expect(result.current.folders).toEqual(["a/", "z/"]);
    const before = seen.length;

    rerender({ capability: CAPABILITY });

    expect(seen.slice(before).every((folders) => folders.length === 0)).toBe(true);
    expect(seen.length).toBeGreaterThan(before);
  });

  test("a level page landing after the question changed, with no reset between, never hands back its folders", async () => {
    // A no-op default rather than `| null`: the executor below replaces it before anything waits.
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    mockGlobalFetch({
      "/api/db/keys/scan": async () => {
        await gate;
        return levelPage(["readme"], ["a/", "z/"], "c1");
      },
    });
    const seen: Array<readonly string[]> = [];
    const { result, rerender } = renderHook(
      ({ capability }: { capability: typeof LEVEL_SCAN | typeof CAPABILITY }) => {
        const scan = useKeyScan({ connection: CONNECTION, capability, pattern: "" });
        seen.push(scan.folders);
        return scan;
      },
      { initialProps: { capability: LEVEL_SCAN as typeof LEVEL_SCAN | typeof CAPABILITY } },
    );

    let held: Promise<unknown> = Promise.resolve();
    act(() => {
      held = result.current.scanMore();
    });
    // The caller has not reset yet, as a panel waiting on its database list has not: the page in the
    // air still belongs to the current walk generation.
    rerender({ capability: CAPABILITY });
    release();
    await act(async () => {
      await held;
    });

    expect(result.current.folders).toEqual([]);
    expect(seen.some((folders) => folders.length > 0)).toBe(false);
  });

  /**
   * A page held until the test opens its gate, then answered with whatever the test hands `release`.
   * A no-op default rather than `| null`: the executor below replaces it before anything waits.
   */
  function heldAnswer() {
    let release: (answer: MockFetchResponse) => void = () => {};
    const answered = new Promise<MockFetchResponse>((resolve) => {
      release = resolve;
    });
    return { answered, release: (answer: MockFetchResponse) => release(answer) };
  }

  /** The hook driven by its props, so a test can change the question without anybody calling `reset`. */
  function questionHook(initialProps: { capability: typeof LEVEL_SCAN | typeof CAPABILITY; database?: number }) {
    return renderHook(
      ({ capability, database }: { capability: typeof LEVEL_SCAN | typeof CAPABILITY; database?: number }) =>
        useKeyScan({ connection: CONNECTION, capability, pattern: "", database }),
      { initialProps },
    );
  }

  test("a stale page's folders do not count against the held limit of the question that replaced it", async () => {
    const stale = heldAnswer();
    let call = 0;
    const fetchMock = mockGlobalFetch({
      "/api/db/keys/scan": async () => {
        call += 1;
        if (call === 1) return stale.answered;
        return page(["fresh"], "9");
      },
    });
    const { result, rerender } = questionHook({ capability: LEVEL_SCAN });

    let held: Promise<unknown> = Promise.resolve();
    act(() => {
      held = result.current.scanMore();
    });
    rerender({ capability: CAPABILITY });
    stale.release(
      levelPage(
        Array.from({ length: HELD_KEY_LIMIT - 1 }, (_, index) => `k${index}`),
        ["a/"],
        "c1",
      ),
    );
    await act(async () => {
      await held;
    });

    let asked = false;
    await act(async () => {
      asked = await result.current.scanMore();
    });
    expect(asked).toBe(true);
    expect(fetchMock.mock.calls.length).toBe(2);
  });

  test("a stale page's folder does not hide the same folder named by the question that replaced it", async () => {
    const stale = heldAnswer();
    let call = 0;
    mockGlobalFetch({
      "/api/db/keys/scan": async () => {
        call += 1;
        if (call === 1) return stale.answered;
        return levelPage([], ["a/"], "c2");
      },
    });
    const { result, rerender } = questionHook({ capability: LEVEL_SCAN, database: 1 });

    let held: Promise<unknown> = Promise.resolve();
    act(() => {
      held = result.current.scanMore();
    });
    rerender({ capability: LEVEL_SCAN, database: 2 });
    stale.release(levelPage([], ["a/"], "c1"));
    await act(async () => {
      await held;
    });
    await act(async () => {
      await result.current.scanMore();
    });

    expect(result.current.folders).toEqual(["a/"]);
  });

  test("a stale folder page does not take the folders over from the question that replaced it", async () => {
    const stale = heldAnswer();
    let call = 0;
    mockGlobalFetch({
      "/api/db/keys/scan": async () => {
        call += 1;
        if (call === 1) return stale.answered;
        if (call === 2) return levelPage([], ["x/"], "c2");
        return levelPage([], ["x/", "y/"], "c3");
      },
    });
    const { result, rerender } = questionHook({ capability: LEVEL_SCAN, database: 1 });

    // A folder's page rather than the walk's own: the walk refuses a second page of its generation while
    // one is in the air, and a folder's page does not stand in its way.
    let held: Promise<unknown> = Promise.resolve();
    act(() => {
      held = result.current.loadMoreUnder(["a"]);
    });
    rerender({ capability: LEVEL_SCAN, database: 2 });
    await act(async () => {
      await result.current.scanMore();
    });
    stale.release(levelPage([], ["a/b/"], "c1"));
    await act(async () => {
      await held;
    });
    await act(async () => {
      await result.current.scanMore();
    });

    expect(result.current.folders).toEqual(["x/", "y/"]);
  });

  test("a question asked again lists its folders once, without the ones it held before", async () => {
    let call = 0;
    mockGlobalFetch({
      "/api/db/keys/scan": async () => {
        call += 1;
        return call === 1 ? levelPage([], ["a/"], "c1") : levelPage([], ["a/", "b/"], "c2");
      },
    });
    const { result, rerender } = questionHook({ capability: LEVEL_SCAN, database: 1 });

    await act(async () => {
      await result.current.scanMore();
    });
    rerender({ capability: LEVEL_SCAN, database: 2 });
    rerender({ capability: LEVEL_SCAN, database: 1 });
    await act(async () => {
      await result.current.scanMore();
    });

    expect(result.current.folders).toEqual(["a/", "b/"]);
  });

  test("a question asked again counts no folder against the held limit that it no longer shows", async () => {
    const fetchMock = mockGlobalFetch({
      "/api/db/keys/scan": levelPage(
        Array.from({ length: HELD_KEY_LIMIT - 1 }, (_, index) => `k${index}`),
        ["a/"],
        "c1",
      ),
    });
    const { result, rerender } = questionHook({ capability: LEVEL_SCAN, database: 1 });

    await act(async () => {
      await result.current.scanMore();
    });
    rerender({ capability: LEVEL_SCAN, database: 2 });
    rerender({ capability: LEVEL_SCAN, database: 1 });

    // The keys are still held (only `reset` clears them), and with the folder gone from both the list
    // and its count, the panel and the hook agree on one entry left: the next page is asked for.
    expect(result.current.folders).toEqual([]);
    let asked = true;
    await act(async () => {
      asked = await result.current.scanMore();
    });
    expect(asked).toBe(true);
    expect(fetchMock.mock.calls.length).toBe(2);
  });

  test("a page of the last question, on any engine, leaves the keys, the count, the cursor and the types alone", async () => {
    const stale = heldAnswer();
    let call = 0;
    const fetchMock = mockGlobalFetch({
      "/api/db/keys/scan": async () => {
        call += 1;
        if (call === 1) return page(["k1"], "7", 31, { k1: "string" });
        if (call === 2) return stale.answered;
        return page([], "8");
      },
    });
    const { result, rerender } = questionHook({ capability: CAPABILITY, database: 1 });
    await act(async () => {
      await result.current.scanMore();
    });

    let held: Promise<unknown> = Promise.resolve();
    act(() => {
      held = result.current.scanMore();
    });
    rerender({ capability: CAPABILITY, database: 2 });
    stale.release(page(["k2"], "9", 900, { k2: "hash" }));
    await act(async () => {
      await held;
    });

    expect(result.current.keys).toEqual(["k1"]);
    expect(result.current.scanned).toBe(1);
    expect(result.current.total).toBe(31);
    expect(result.current.types.has("k2")).toBe(false);
    // The cursor is the one the last question's own page wrote, not the stale page's "9".
    await act(async () => {
      await result.current.scanMore();
    });
    expect(bodiesOf(fetchMock)[2]).toMatchObject({ cursor: "7" });
  });

  test("a Scan all of the last question ends when its page lands, instead of asking for that page again", async () => {
    const stale = heldAnswer();
    let call = 0;
    const fetchMock = mockGlobalFetch({
      "/api/db/keys/scan": async () => {
        call += 1;
        if (call === 1) return stale.answered;
        return page(["again"], "3");
      },
    });
    const { result, rerender } = questionHook({ capability: CAPABILITY, database: 1 });

    let running: Promise<unknown> = Promise.resolve();
    act(() => {
      running = result.current.scanAll();
    });
    rerender({ capability: CAPABILITY, database: 2 });
    stale.release(page(["k1"], "5"));
    await act(async () => {
      await running;
    });

    // The page wrote nothing, so the loop's cursor did not move: a loop that went on would ask for the
    // same page for ever.
    expect(fetchMock.mock.calls.length).toBe(1);
    expect(result.current.scanningAll).toBe(false);
    expect(result.current.keys).toEqual([]);
  });
});
