import { describe, test, expect, beforeEach, afterEach } from "bun:test";

if (typeof globalThis.window === "undefined") {
  // @ts-expect-error — minimal window stub
  globalThis.window = globalThis;
}

import {
  addUnsavedCollections,
  recordedConnections,
  removeUnsavedCollections,
  readJSON,
  writeJSON,
  readString,
  writeString,
  remove,
  getKey,
  clearAccountWorkspace,
  claimAccountWorkspace,
  resetAccountWorkspace,
  workspaceTabsKey,
  activeCatalogKey,
  removeWorkspaceTabs,
  holdsAccountWorkspace,
  WORKSPACE_OWNER_KEY,
  SERVER_MIGRATED_KEY,
  SOURCE_DRAFTS_KEY,
  AGENT_ASKED_KEY,
  AGENT_THREAD_KEY,
  UNSAVED_COLLECTIONS_KEY,
  keepUnsavedCollections,
  takeUnsavedCollections,
  unsentCollections,
  recordServerRowsHeld,
  holdsServerRows,
  writeCollection,
} from "@/lib/storage/local-storage";
import { STORAGE_COLLECTIONS } from "@/lib/storage/types";
import { heldWorkspaceOwner, holdWorkspaceOwner } from "@/lib/config/base-path";
import { SINGLE_ENGINE_TYPES, singleEngineConnection } from "../../../helpers/single-engine-fields";

describe("local-storage: getKey", () => {
  test("maps known collection names to libredb_ prefix keys", () => {
    expect(getKey("connections")).toBe("libredb_connections");
    expect(getKey("history")).toBe("libredb_history");
    expect(getKey("saved_queries")).toBe("libredb_saved_queries");
    expect(getKey("audit_log")).toBe("libredb_audit_log");
    expect(getKey("masking_config")).toBe("libredb_masking_config");
    expect(getKey("threshold_config")).toBe("libredb_threshold_config");
  });

  test("falls back to libredb_ prefix for unknown collections", () => {
    expect(getKey("unknown")).toBe("libredb_unknown");
  });
});

describe("local-storage: readJSON / writeJSON", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  test("writeJSON / readJSON round-trip", () => {
    writeJSON("connections", [{ id: 1 }]);
    expect(readJSON<{ id: number }[]>("connections")).toEqual([{ id: 1 }]);
  });

  test("readJSON returns null for non-existent key", () => {
    expect(readJSON("nonexistent")).toBeNull();
  });

  test("readJSON returns null for invalid JSON", () => {
    localStorage.setItem("libredb_connections", "not-json{{{");
    expect(readJSON("connections")).toBeNull();
  });
});

describe("local-storage: readString / writeString", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  test("writeString / readString round-trip", () => {
    writeString("active_connection_id", "conn-42");
    expect(readString("active_connection_id")).toBe("conn-42");
  });

  test("readString returns null for non-existent key", () => {
    expect(readString("active_connection_id")).toBeNull();
  });
});

describe("local-storage: writeJSON quota handling", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  test("returns true on success", () => {
    const result = writeJSON("test-key", { data: "value" });
    expect(result).toBe(true);
  });

  test("returns false on QuotaExceededError", () => {
    const originalSetItem = localStorage.setItem;
    localStorage.setItem = () => {
      throw new DOMException("quota exceeded", "QuotaExceededError");
    };
    try {
      const result = writeJSON("test-key", { data: "value" });
      expect(result).toBe(false);
    } finally {
      localStorage.setItem = originalSetItem;
    }
  });
});

describe("local-storage: writeString quota handling", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  test("returns true on success", () => {
    const result = writeString("active_connection_id", "conn-42");
    expect(result).toBe(true);
  });

  test("returns false on QuotaExceededError", () => {
    const originalSetItem = localStorage.setItem;
    localStorage.setItem = () => {
      throw new DOMException("quota exceeded", "QuotaExceededError");
    };
    try {
      const result = writeString("active_connection_id", "conn-42");
      expect(result).toBe(false);
    } finally {
      localStorage.setItem = originalSetItem;
    }
  });
});

describe("local-storage: remove", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  test("remove deletes the key", () => {
    writeString("active_connection_id", "conn-42");
    remove("active_connection_id");
    expect(readString("active_connection_id")).toBeNull();
  });
});

describe("local-storage: writes while another tab changed whose copy this is", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    holdWorkspaceOwner(null);
  });

  test("before a claim, as in local mode, every write lands whatever the owner key says", () => {
    localStorage.setItem(WORKSPACE_OWNER_KEY, "bob@libredb.org");

    expect(holdsAccountWorkspace()).toBe(true);
    expect(writeJSON("history", [])).toBe(true);
    expect(writeString("active_connection_id", "c1")).toBe(true);
  });

  test("server mode: the browser copy is written only while it still belongs to the claimed account", () => {
    holdWorkspaceOwner("ana@libredb.org");
    localStorage.setItem(WORKSPACE_OWNER_KEY, "ana@libredb.org");
    expect(holdsAccountWorkspace()).toBe(true);
    expect(writeJSON("history", [{ id: "h1" }])).toBe(true);
    localStorage.setItem(workspaceTabsKey("c1"), "[]");

    localStorage.setItem(WORKSPACE_OWNER_KEY, "bob@libredb.org");

    expect(holdsAccountWorkspace()).toBe(false);
    expect(writeJSON("history", [{ id: "h2" }])).toBe(false);
    expect(writeString("active_connection_id", "c2")).toBe(false);
    remove("history");
    removeWorkspaceTabs("c1");
    expect(localStorage.getItem(getKey("history"))).toBe(JSON.stringify([{ id: "h1" }]));
    expect(localStorage.getItem(getKey("active_connection_id"))).toBeNull();
    expect(localStorage.getItem(workspaceTabsKey("c1"))).toBe("[]");
  });

  test("server mode: a copy cleared by a sign-out elsewhere is not written either", () => {
    holdWorkspaceOwner("ana@libredb.org");
    resetAccountWorkspace(null);

    expect(writeJSON("connections", [{ id: "c1" }])).toBe(false);
    expect(localStorage.getItem(getKey("connections"))).toBeNull();
  });

  test("the owner is read from the storage it is given", () => {
    holdWorkspaceOwner("ana@libredb.org");
    const other = { getItem: (key: string) => (key === WORKSPACE_OWNER_KEY ? "ana@libredb.org" : null) };

    expect(holdsAccountWorkspace(other)).toBe(true);
    expect(holdsAccountWorkspace()).toBe(false);
  });
});

describe("local-storage: the collections a sign-out could not push", () => {
  const unsentRecord = () => JSON.parse(localStorage.getItem(UNSAVED_COLLECTIONS_KEY) ?? "null") as unknown;

  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    holdWorkspaceOwner(null);
  });

  test("are kept in the copy and handed back once", () => {
    holdWorkspaceOwner("ana@libredb.org");
    localStorage.setItem(WORKSPACE_OWNER_KEY, "ana@libredb.org");

    expect(takeUnsavedCollections()).toEqual([]);
    keepUnsavedCollections(["history", "connections"]);

    expect(takeUnsavedCollections()).toEqual(["history", "connections"]);
    expect(localStorage.getItem(UNSAVED_COLLECTIONS_KEY)).toBeNull();
    expect(takeUnsavedCollections()).toEqual([]);
  });

  test("hand back only the collection names they know, and nothing from a record that is not a list", () => {
    holdWorkspaceOwner("ana@libredb.org");
    localStorage.setItem(WORKSPACE_OWNER_KEY, "ana@libredb.org");

    localStorage.setItem(UNSAVED_COLLECTIONS_KEY, JSON.stringify(["history", "not_a_collection", 7]));
    expect(takeUnsavedCollections()).toEqual(["history"]);

    for (const corrupt of ["{not json", JSON.stringify({ history: true }), JSON.stringify("history")]) {
      localStorage.setItem(UNSAVED_COLLECTIONS_KEY, corrupt);
      expect(takeUnsavedCollections()).toEqual([]);
      expect(localStorage.getItem(UNSAVED_COLLECTIONS_KEY)).toBeNull();
    }
  });

  test("are added to and taken out by name, so what another tab recorded stays", () => {
    keepUnsavedCollections(["history"]);

    addUnsavedCollections(["connections", "history"]);
    expect(unsentRecord()).toEqual(["history", "connections", "connections:"]);
    removeUnsavedCollections(["history", "saved_charts"]);
    expect(unsentRecord()).toEqual(["connections", "connections:"]);
    removeUnsavedCollections(["connections"]);
    expect(unsentRecord()).toBeNull();
  });

  test("are neither kept nor taken once the copy belongs to a different account", () => {
    holdWorkspaceOwner("ana@libredb.org");
    localStorage.setItem(WORKSPACE_OWNER_KEY, "bob@libredb.org");

    keepUnsavedCollections(["history"]);
    addUnsavedCollections(["history"]);
    expect(localStorage.getItem(UNSAVED_COLLECTIONS_KEY)).toBeNull();

    localStorage.setItem(UNSAVED_COLLECTIONS_KEY, '["connections"]');
    expect(takeUnsavedCollections()).toEqual([]);
    removeUnsavedCollections(["connections"]);
    expect(localStorage.getItem(UNSAVED_COLLECTIONS_KEY)).toBe('["connections"]');
  });
});

describe("local-storage: connections the server did not take, each recorded by itself", () => {
  const PG = { id: "pg1", name: "Orders" };
  const S3 = { id: "s31", name: "Archive" };
  const unsentRecord = () => JSON.parse(localStorage.getItem(UNSAVED_COLLECTIONS_KEY) ?? "null") as unknown;
  const ids = () => (recordedConnections() as { id: string }[] | null)?.map(({ id }) => id) ?? null;

  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem(SERVER_MIGRATED_KEY, "2026-12-01");
    localStorage.setItem(getKey("connections"), JSON.stringify([PG, S3]));
  });
  afterEach(() => holdWorkspaceOwner(null));

  test("none is recorded in a copy the server took whole, or one whose whole list is unsent", () => {
    expect(recordedConnections()).toBeNull();
    keepUnsavedCollections(["connections", "history"]);
    expect(recordedConnections()).toBeNull();
    expect(unsentCollections()).toEqual(["connections", "history"]);
  });

  test("a push of the list records the ones it did not take, in a form an earlier version reads as the whole list", () => {
    addUnsavedCollections(["connections", "history"]);

    removeUnsavedCollections(["connections"], ["s31"]);

    expect(unsentRecord()).toEqual(["history", "connections", "connections:s31"]);
    expect(recordedConnections()).toEqual([S3]);
    expect(unsentCollections()).toEqual(["history"]);
    removeUnsavedCollections(["connections"]);
    expect(unsentRecord()).toEqual(["history"]);
    expect(recordedConnections()).toBeNull();
  });

  test("they stay while other collections are recorded and taken, and a change of the whole list takes their place", () => {
    removeUnsavedCollections(["connections"], ["s31"]);

    addUnsavedCollections(["history"]);
    expect(takeUnsavedCollections()).toEqual(["history"]);
    expect(unsentRecord()).toEqual(["connections", "connections:s31"]);
    addUnsavedCollections(["history"]);
    removeUnsavedCollections(["history"]);
    expect(ids()).toEqual(["s31"]);

    addUnsavedCollections(["connections"]);
    expect(unsentRecord()).toEqual(["connections", "connections:"]);
    expect(recordedConnections()).toBeNull();
    expect(takeUnsavedCollections()).toEqual(["connections"]);
    expect(unsentRecord()).toBeNull();
  });

  test("a list that changed while its push was out stays recorded whole, and one not recorded gets the refused ones", () => {
    removeUnsavedCollections([], ["s31"]);
    expect(ids()).toEqual(["s31"]);

    addUnsavedCollections(["connections"]);
    removeUnsavedCollections([], ["s31"]);
    expect(unsentRecord()).toEqual(["connections", "connections:"]);
  });

  test("a write without a push of the list adds its ids to the ones recorded, and one with it takes their place", () => {
    removeUnsavedCollections(["connections"], ["s31"]);

    removeUnsavedCollections(["history"], ["s31", "s32"]);
    expect(unsentRecord()).toEqual(["connections", "connections:s31", "connections:s32"]);
    removeUnsavedCollections(["connections"], ["s32"]);
    expect(unsentRecord()).toEqual(["connections", "connections:s32"]);

    localStorage.setItem(UNSAVED_COLLECTIONS_KEY, '["connections"]');
    removeUnsavedCollections(["history"], ["s31"]);
    expect(unsentRecord()).toEqual(["connections"]);
  });

  test("the record enters in one write, and one the browser refuses leaves the record as it was", () => {
    addUnsavedCollections(["connections", "history"]);
    const before = unsentRecord();
    const originalSetItem = localStorage.setItem;
    localStorage.setItem = () => {
      throw new DOMException("quota exceeded", "QuotaExceededError");
    };
    try {
      expect(() => removeUnsavedCollections(["connections"], ["s31"])).toThrow("quota exceeded");
    } finally {
      localStorage.setItem = originalSetItem;
    }
    expect(unsentRecord()).toEqual(before);
  });

  test("an id comes back whole, and one whose connection is gone from the list adds nothing", () => {
    const odd = { id: 'a:b"c', name: "Odd" };
    localStorage.setItem(getKey("connections"), JSON.stringify([odd, PG]));

    removeUnsavedCollections(["connections"], [odd.id, "deleted"]);

    expect(recordedConnections()).toEqual([odd]);
    localStorage.removeItem(getKey("connections"));
    expect(recordedConnections()).toEqual([]);
  });

  test("a record an earlier version wrote names every connection of the list, until a push of it", () => {
    localStorage.setItem(UNSAVED_COLLECTIONS_KEY, '["connections","history"]');

    expect(recordedConnections()).toEqual([PG, S3]);
    expect(unsentCollections()).toEqual(["history"]);
    expect(takeUnsavedCollections()).toEqual(["history"]);
    expect(unsentRecord()).toEqual(["connections"]);

    removeUnsavedCollections(["connections"]);
    expect(unsentRecord()).toBeNull();
  });

  test("none is recorded in a copy that belongs to a different account", () => {
    holdWorkspaceOwner("ana@libredb.org");
    localStorage.setItem(WORKSPACE_OWNER_KEY, "bob@libredb.org");

    removeUnsavedCollections(["connections"], ["s31"]);

    expect(unsentRecord()).toBeNull();
  });
});

describe("local-storage: whether the copy has held its account's server rows", () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => holdWorkspaceOwner(null));

  test("it holds them once they were recorded for its owner", () => {
    localStorage.setItem(getKey("connections"), "[]");
    claimAccountWorkspace("ada@example.com");
    expect(holdsServerRows()).toBe(false);

    recordServerRowsHeld();

    expect(holdsServerRows()).toBe(true);
    expect(localStorage.getItem(SERVER_MIGRATED_KEY)).not.toBeNull();
  });

  test("the record of one account does not count for another", () => {
    claimAccountWorkspace("ada@example.com");
    recordServerRowsHeld();

    claimAccountWorkspace("grace@example.com");

    expect(holdsServerRows()).toBe(false);
    const stored = Array.from({ length: localStorage.length }, (_, index) =>
      localStorage.getItem(localStorage.key(index) as string),
    );
    expect(stored).toContain("grace@example.com");
    expect(stored).not.toContain("ada@example.com");
  });

  test("a copy with no owner, or that another account took since, records nothing", () => {
    recordServerRowsHeld();
    expect(localStorage).toHaveLength(0);

    claimAccountWorkspace("ada@example.com");
    localStorage.setItem(WORKSPACE_OWNER_KEY, "grace@example.com");
    recordServerRowsHeld();

    expect(holdsServerRows()).toBe(false);
  });

  test("a browser that cannot write the record leaves the copy one that never held them", () => {
    claimAccountWorkspace("ada@example.com");
    const originalSetItem = localStorage.setItem;
    let writes = 0;
    localStorage.setItem = (key: string, value: string) => {
      if (writes++ > 0) throw new DOMException("quota exceeded", "QuotaExceededError");
      originalSetItem.call(localStorage, key, value);
    };
    try {
      expect(() => recordServerRowsHeld()).toThrow("quota exceeded");
    } finally {
      localStorage.setItem = originalSetItem;
    }

    expect(holdsServerRows()).toBe(false);
  });
});

describe("local-storage: unsentCollections", () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => holdWorkspaceOwner(null));

  test("every collection of local-mode data is unsent, and of any other copy the recorded ones", () => {
    localStorage.setItem(getKey("connections"), "[]");
    localStorage.setItem(getKey("active_connection_id"), "c1");
    expect(unsentCollections()).toEqual(["connections", "active_connection_id"]);

    localStorage.setItem(SERVER_MIGRATED_KEY, "2026-10-07");
    expect(unsentCollections()).toEqual([]);

    keepUnsavedCollections(["connections"]);
    expect(unsentCollections()).toEqual(["connections"]);
    // Reading the record does not take it.
    expect(unsentCollections()).toEqual(["connections"]);
  });

  test("keeping no collection removes the record", () => {
    keepUnsavedCollections(["connections"]);
    keepUnsavedCollections([]);
    expect(localStorage.getItem(UNSAVED_COLLECTIONS_KEY)).toBeNull();
  });
});

describe("local-storage: writeCollection", () => {
  beforeEach(() => localStorage.clear());

  test("writes a string as it is, any other value as JSON, and no value as no key", () => {
    writeCollection("active_connection_id", "c1");
    writeCollection("connections", [{ id: "c1" }]);
    expect(localStorage.getItem(getKey("active_connection_id"))).toBe("c1");
    expect(localStorage.getItem(getKey("connections"))).toBe('[{"id":"c1"}]');

    writeCollection("active_connection_id", null);
    writeCollection("connections", undefined);
    expect(localStorage).toHaveLength(0);
  });
});

describe("local-storage: clearAccountWorkspace", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  test("the account keys are named once, with their stored spelling", () => {
    expect(WORKSPACE_OWNER_KEY).toBe("libredb_workspace_owner");
    expect(SERVER_MIGRATED_KEY).toBe("libredb_server_migrated");
    expect(SOURCE_DRAFTS_KEY).toBe("libredb_source_drafts_v1");
    expect(AGENT_THREAD_KEY).toBe("libredb_agent_thread");
    expect(AGENT_ASKED_KEY).toBe("libredb_agent_asked");
    expect(UNSAVED_COLLECTIONS_KEY).toBe("libredb_unsaved_collections");
  });

  test("removes every key the signed-in account's browser copy is held under", () => {
    for (const collection of STORAGE_COLLECTIONS) localStorage.setItem(getKey(collection), "x");
    localStorage.setItem(workspaceTabsKey("c1"), "[]");
    localStorage.setItem(workspaceTabsKey("seed:sample"), "[]");
    localStorage.setItem(workspaceTabsKey(null), "[]");
    // The database last picked on a server-level connection names one of this account's (#1530).
    localStorage.setItem(getKey(activeCatalogKey("c1")), "payroll");
    localStorage.setItem(SOURCE_DRAFTS_KEY, "{}");
    localStorage.setItem(AGENT_THREAD_KEY, "{}");
    localStorage.setItem(UNSAVED_COLLECTIONS_KEY, '["history"]');
    localStorage.setItem(SERVER_MIGRATED_KEY, "2026-10-07");
    localStorage.setItem(WORKSPACE_OWNER_KEY, "admin@libredb.org");

    clearAccountWorkspace();

    expect(localStorage).toHaveLength(0);
  });

  test("keeps the per-browser preferences", () => {
    const preferences = {
      "editor-line-numbers": "false",
      "libredb-theme": "dark",
      libredb_star_prompt_query_count: "3",
      libredb_star_prompt_handled: "1",
      "another-app": "kept",
    };
    for (const [key, value] of Object.entries(preferences)) localStorage.setItem(key, value);
    localStorage.setItem(getKey("connections"), "[]");

    clearAccountWorkspace();

    expect(localStorage.getItem(getKey("connections"))).toBeNull();
    for (const [key, value] of Object.entries(preferences)) expect(localStorage.getItem(key)).toBe(value);
  });
});

describe("local-storage: resetAccountWorkspace", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  test("clears the copy and leaves it marked as handed to a server account, with no owner", () => {
    localStorage.setItem(getKey("history"), "[]");
    localStorage.setItem(workspaceTabsKey("c1"), "[]");
    localStorage.setItem(WORKSPACE_OWNER_KEY, "admin@libredb.org");

    resetAccountWorkspace(null);

    expect(localStorage.getItem(getKey("history"))).toBeNull();
    expect(localStorage.getItem(workspaceTabsKey("c1"))).toBeNull();
    expect(localStorage.getItem(SERVER_MIGRATED_KEY)).not.toBeNull();
    expect(localStorage.getItem(WORKSPACE_OWNER_KEY)).toBeNull();
  });

  test("records the given owner", () => {
    resetAccountWorkspace("user@libredb.org");

    expect(localStorage.getItem(SERVER_MIGRATED_KEY)).not.toBeNull();
    expect(localStorage.getItem(WORKSPACE_OWNER_KEY)).toBe("user@libredb.org");
  });
});

describe("local-storage: claimAccountWorkspace", () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem(getKey("connections"), '[{"id":"c1"}]');
    localStorage.setItem(workspaceTabsKey(null), "[]");
  });

  afterEach(() => {
    holdWorkspaceOwner(null);
  });

  test("every outcome holds the signed-in account for the requests this tab sends", () => {
    claimAccountWorkspace("admin@libredb.org");
    expect(heldWorkspaceOwner()).toBe("admin@libredb.org");
    claimAccountWorkspace("admin@libredb.org");
    expect(heldWorkspaceOwner()).toBe("admin@libredb.org");
    claimAccountWorkspace("user@libredb.org");
    expect(heldWorkspaceOwner()).toBe("user@libredb.org");
  });

  test("the same owner keeps the copy", () => {
    localStorage.setItem(WORKSPACE_OWNER_KEY, "user@libredb.org");
    localStorage.setItem(SERVER_MIGRATED_KEY, "2026-10-07");

    claimAccountWorkspace("user@libredb.org");

    expect(localStorage.getItem(getKey("connections"))).not.toBeNull();
    expect(localStorage.getItem(workspaceTabsKey(null))).toBe("[]");
  });

  test("a copy with no owner that was never handed to a server account is kept for the signed-in account", () => {
    claimAccountWorkspace("user@libredb.org");

    expect(localStorage.getItem(getKey("connections"))).not.toBeNull();
    expect(localStorage.getItem(WORKSPACE_OWNER_KEY)).toBe("user@libredb.org");
    expect(localStorage.getItem(SERVER_MIGRATED_KEY)).toBeNull();
  });

  test("a copy the first account kept and wrote to belongs to it, so a different account starts empty", () => {
    localStorage.clear();
    claimAccountWorkspace("admin@libredb.org");
    localStorage.setItem(getKey("threshold_config"), '{"slowQueryMs":10}');

    claimAccountWorkspace("user@libredb.org");

    expect(localStorage.getItem(getKey("threshold_config"))).toBeNull();
    expect(localStorage.getItem(WORKSPACE_OWNER_KEY)).toBe("user@libredb.org");
  });

  test("another owner's copy is cleared and the signed-in account becomes its owner", () => {
    localStorage.setItem(WORKSPACE_OWNER_KEY, "admin@libredb.org");
    localStorage.setItem(SERVER_MIGRATED_KEY, "2026-10-07");

    claimAccountWorkspace("user@libredb.org");

    expect(localStorage.getItem(getKey("connections"))).toBeNull();
    expect(localStorage.getItem(workspaceTabsKey(null))).toBeNull();
    expect(localStorage.getItem(WORKSPACE_OWNER_KEY)).toBe("user@libredb.org");
    expect(localStorage.getItem(SERVER_MIGRATED_KEY)).not.toBeNull();
  });

  test("a copy left after a sign-out is cleared, whatever was written to it since", () => {
    resetAccountWorkspace(null);
    localStorage.setItem(getKey("history"), '[{"id":"h1"}]');

    claimAccountWorkspace("user@libredb.org");

    expect(localStorage.getItem(getKey("history"))).toBeNull();
    expect(localStorage.getItem(WORKSPACE_OWNER_KEY)).toBe("user@libredb.org");
  });
});

// The eleven connection field names one engine states (#3309): the browser's copy holds each connection as the dialog
// saved it, each field under its own top-level member, whichever classifies it, so a cached connection reads back as
// written.
describe("local-storage: a cached connection of each engine that states a field alone", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  test("reads back deep-equal, each field the engine states alone under its own member", () => {
    const connections = SINGLE_ENGINE_TYPES.map((type) => singleEngineConnection(type));
    expect(writeJSON("connections", connections)).toBe(true);
    expect(readJSON("connections")).toEqual(connections);
  });
});
