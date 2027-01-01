import { afterEach, beforeEach, describe, expect, test } from "bun:test";

if (typeof globalThis.window === "undefined") {
  // @ts-expect-error: minimal window stub
  globalThis.window = globalThis;
}

import { holdWorkspaceOwner } from "@/lib/config/base-path";
import { joinServerRows, withRecordedConnections } from "@/lib/storage/join-copy";
import {
  claimAccountWorkspace,
  getKey,
  holdsServerRows,
  keepUnsavedCollections,
  removeUnsavedCollections,
  SERVER_MIGRATED_KEY,
  UNSAVED_COLLECTIONS_KEY,
  unsentCollections,
  WORKSPACE_OWNER_KEY,
  writeCollection,
} from "@/lib/storage/local-storage";
import type { StorageCollection, StorageData } from "@/lib/storage/types";

const ACCOUNT = "ada@example.com";

/** The server's rows as GET /api/storage answers them; a record names only the members the join reads. */
const rows = (stored: Partial<Record<StorageCollection, unknown>>) => stored as Partial<StorageData>;
const held = (collection: StorageCollection) =>
  JSON.parse(localStorage.getItem(getKey(collection)) ?? "null") as unknown;

/** Local-mode data the signed-in account has just claimed. */
function localModeCopy(collections: Partial<Record<StorageCollection, unknown>>) {
  for (const [collection, value] of Object.entries(collections)) writeCollection(collection, value);
  claimAccountWorkspace(ACCOUNT);
}

describe("joinServerRows", () => {
  const originalSetItem = localStorage.setItem;

  beforeEach(() => localStorage.clear());
  afterEach(() => {
    localStorage.setItem = originalSetItem;
    holdWorkspaceOwner(null);
  });

  test.each(["connections", "saved_queries", "schema_snapshots", "saved_charts", "audit_log"] as const)(
    "%s: the copy's records follow the server's, whose record stays on the same id",
    (collection) => {
      localModeCopy({
        [collection]: [
          { id: "both", from: "browser" },
          { id: "local", from: "browser" },
        ],
      });

      const joined = joinServerRows(
        rows({
          [collection]: [
            { id: "server", from: "server" },
            { id: "both", from: "server" },
          ],
        }),
      );

      expect(joined).toBe(true);
      expect(held(collection)).toEqual([
        { id: "server", from: "server" },
        { id: "both", from: "server" },
        { id: "local", from: "browser" },
      ]);
    },
  );

  test("history is newest first after the join", () => {
    localModeCopy({
      history: [
        { id: "h4", executedAt: "2026-12-04T00:00:00.000Z" },
        { id: "h2", executedAt: "2026-12-02T00:00:00.000Z" },
      ],
    });

    joinServerRows(
      rows({
        history: [
          { id: "h3", executedAt: "2026-12-03T00:00:00.000Z" },
          { id: "h1", executedAt: "2026-12-01T00:00:00.000Z" },
        ],
      }),
    );

    expect((held("history") as { id: string }[]).map(({ id }) => id)).toEqual(["h4", "h3", "h2", "h1"]);
  });

  test.each(["favorite_connections", "connection_order"] as const)("%s: a name is added once", (collection) => {
    localModeCopy({ [collection]: ["local", "both"] });
    joinServerRows(rows({ [collection]: ["server", "both"] }));
    expect(held(collection)).toEqual(["server", "both", "local"]);
  });

  test("a single setting keeps the server's value, and is the copy's when the server has none", () => {
    localModeCopy({
      active_connection_id: "local",
      masking_config: { enabled: true },
      threshold_config: [{ metric: "local" }],
    });

    joinServerRows(rows({ active_connection_id: "server", masking_config: { enabled: false } }));

    expect(localStorage.getItem(getKey("active_connection_id"))).toBe("server");
    expect(held("masking_config")).toEqual({ enabled: false });
    expect(held("threshold_config")).toEqual([{ metric: "local" }]);
    expect(unsentCollections()).toEqual(["threshold_config"]);
  });

  test("a copy of a seed the account dismissed on the server is not added", () => {
    localModeCopy({ connections: [{ id: "seed:gone", seedId: "gone" }, { id: "local" }] });

    joinServerRows(rows({ connections: [{ id: "server" }], dismissed_seeds: ["gone"] }));

    expect(held("connections")).toEqual([{ id: "server" }, { id: "local" }]);
  });

  test("a local dismissal of a seed the server holds a copy of is not added", () => {
    localModeCopy({ dismissed_seeds: ["kept", "gone"] });

    joinServerRows(rows({ connections: [{ id: "seed:kept", seedId: "kept" }] }));

    expect(held("dismissed_seeds")).toEqual(["gone"]);
  });

  test("a connection the server files in a group is not filed in a second one", () => {
    localModeCopy({
      connection_groups: [
        { id: "browser-group", name: "Mine", collapsed: false, connectionIds: ["seed:a", "local"] },
        { id: "both", name: "Renamed", collapsed: true, connectionIds: ["local"] },
      ],
    });
    const stored = [{ id: "both", name: "Shared", collapsed: false, connectionIds: ["seed:a"] }];

    joinServerRows(rows({ connection_groups: stored }));

    expect(held("connection_groups")).toEqual([
      ...stored,
      { id: "browser-group", name: "Mine", collapsed: false, connectionIds: ["local"] },
    ]);
  });

  test("only the collections that now hold more than the server are to be sent, and the copy has held its rows", () => {
    localModeCopy({ connections: [{ id: "local" }], saved_queries: [{ id: "both" }], favorite_connections: ["local"] });
    expect(holdsServerRows()).toBe(false);

    joinServerRows(rows({ connections: [{ id: "server" }], saved_queries: [{ id: "both" }], history: [{ id: "h1" }] }));

    expect(unsentCollections()).toEqual(["connections", "favorite_connections"]);
    expect(held("history")).toEqual([{ id: "h1" }]);
    expect(holdsServerRows()).toBe(true);
  });

  test("schema snapshots are joined oldest first, so the cut at the next save takes the oldest of both", () => {
    localModeCopy({ schema_snapshots: [{ id: "january", createdAt: "2026-01-01T00:00:00.000Z" }] });

    joinServerRows(
      rows({
        schema_snapshots: [
          { id: "2025", createdAt: "2025-12-01T00:00:00.000Z" },
          { id: "december", createdAt: "2026-12-01T00:00:00.000Z" },
        ],
      }),
    );

    expect((held("schema_snapshots") as { id: string }[]).map(({ id }) => id)).toEqual(["2025", "january", "december"]);
  });

  test("of a copy an earlier version used, only the recorded collections are added", () => {
    localModeCopy({
      connections: [{ id: "deleted-elsewhere" }, { id: "server" }],
      saved_queries: [{ id: "unsent" }],
      saved_charts: [{ id: "not-on-the-server" }],
    });
    localStorage.setItem(SERVER_MIGRATED_KEY, "2026-12-01");
    keepUnsavedCollections(["saved_queries"]);

    joinServerRows(rows({ connections: [{ id: "server" }], saved_queries: [{ id: "server" }] }));

    expect(held("connections")).toEqual([{ id: "server" }]);
    expect(held("saved_queries")).toEqual([{ id: "server" }, { id: "unsent" }]);
    expect(held("saved_charts")).toEqual([{ id: "not-on-the-server" }]);
    expect(unsentCollections()).toEqual(["saved_queries"]);
  });

  test("of a copy an earlier version used, a connection recorded by itself is added, and a list recorded by name too", () => {
    for (const record of [() => removeUnsavedCollections([], ["refused"]), "older"] as const) {
      localStorage.clear();
      localModeCopy({ connections: [{ id: "refused" }, { id: "both", from: "browser" }, { id: "other" }] });
      localStorage.setItem(SERVER_MIGRATED_KEY, "2026-12-01");
      if (record === "older") localStorage.setItem(UNSAVED_COLLECTIONS_KEY, '["connections"]');
      else record();

      joinServerRows(rows({ connections: [{ id: "both", from: "server" }] }));

      expect(held("connections")).toEqual([
        { id: "both", from: "server" },
        { id: "refused" },
        ...(record === "older" ? [{ id: "other" }] : []),
      ]);
      expect(unsentCollections()).toEqual(["connections"]);
    }
  });

  test("a collection the browser cannot read leaves the server's, and a value that is no list is not replaced", () => {
    localModeCopy({ saved_charts: "{not json", connections: [{ id: "local" }] });

    joinServerRows(rows({ saved_charts: [{ id: "server" }], connections: { unexpected: true } }));

    expect(held("saved_charts")).toEqual([{ id: "server" }]);
    expect(held("connections")).toEqual({ unexpected: true });
    expect(unsentCollections()).toEqual([]);
  });

  test("a write the browser refuses leaves the copy to be joined again, with the same result", () => {
    localModeCopy({ connections: [{ id: "local" }], saved_queries: [{ id: "local" }] });
    const stored = rows({ connections: [{ id: "server" }], saved_queries: [{ id: "server" }] });
    localStorage.setItem = (key: string, value: string) => {
      if (key === getKey("saved_queries")) throw new DOMException("quota exceeded", "QuotaExceededError");
      originalSetItem.call(localStorage, key, value);
    };
    expect(() => joinServerRows(stored)).toThrow("quota exceeded");
    expect(holdsServerRows()).toBe(false);

    localStorage.setItem = originalSetItem;
    expect(joinServerRows(stored)).toBe(true);

    expect(held("connections")).toEqual([{ id: "server" }, { id: "local" }]);
    expect(held("saved_queries")).toEqual([{ id: "server" }, { id: "local" }]);
  });

  test("a copy another account took before or while it is written is not written further, nor marked", () => {
    localModeCopy({ connections: [{ id: "local" }] });
    localStorage.setItem(WORKSPACE_OWNER_KEY, "grace@example.com");
    expect(joinServerRows(rows({ connections: [{ id: "server" }] }))).toBe(false);
    expect(held("connections")).toEqual([{ id: "local" }]);

    localStorage.clear();
    localModeCopy({ connections: [{ id: "local" }] });
    // Another tab's claim lands right after the last write of a collection.
    localStorage.setItem = (key: string, value: string) => {
      originalSetItem.call(localStorage, key, value);
      if (key === getKey("connection_groups")) {
        originalSetItem.call(localStorage, WORKSPACE_OWNER_KEY, "grace@example.com");
      }
    };
    expect(joinServerRows(rows({ connection_groups: [] }))).toBe(false);

    expect(holdsServerRows()).toBe(false);
    expect(localStorage.getItem(SERVER_MIGRATED_KEY)).toBeNull();
  });
});

describe("withRecordedConnections", () => {
  test("puts the browser's version in the place of the server's, and at the end where the server holds none", () => {
    const stored = [{ id: "a", from: "server" }, { id: "b", from: "server" }, { id: "elsewhere" }];

    expect(withRecordedConnections(stored, [{ id: "new" }, { id: "b", from: "browser" }, { name: "no id" }])).toEqual([
      { id: "a", from: "server" },
      { id: "b", from: "browser" },
      { id: "elsewhere" },
      { id: "new" },
      { name: "no id" },
    ]);
  });

  test("leaves the server's list as it is with nothing recorded, and keeps an entry that is no connection", () => {
    expect(withRecordedConnections([{ id: "a" }, null], [])).toEqual([{ id: "a" }, null]);
    expect(withRecordedConnections([null, { name: "no id" }], [{ name: "no id" }])).toEqual([
      null,
      { name: "no id" },
      { name: "no id" },
    ]);
  });

  test("keeps each connection of the browser once when two share an id", () => {
    expect(
      withRecordedConnections(
        [{ id: "a", from: "server" }],
        [
          { id: "a", from: "first" },
          { id: "a", from: "second" },
        ],
      ),
    ).toEqual([
      { id: "a", from: "first" },
      { id: "a", from: "second" },
    ]);
  });

  test("a server value that is no list gives way to the recorded connections", () => {
    expect(withRecordedConnections({ unexpected: true }, [{ id: "a" }])).toEqual([{ id: "a" }]);
  });
});
