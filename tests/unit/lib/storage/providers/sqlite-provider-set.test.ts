import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { logger } from "@/lib/logger";
import { withCredentialEncryption } from "@/lib/storage/encrypting-provider";
import { SQLiteStorageProvider } from "@/lib/storage/providers/sqlite";
import type { ServerStorageProvider } from "@/lib/storage/types";
import {
  PROVIDER_SET_STORE_CONTRACT,
  type ProviderSetContractStore,
} from "../../../../helpers/provider-set-store-contract";

// A real database file per case, like sqlite-passkeys.test.ts: transactions, primary keys and the write lock an
// IMMEDIATE transaction takes are properties of the engine that a mocked driver cannot show.

async function openSqliteStore(wrap: (provider: SQLiteStorageProvider) => ServerStorageProvider) {
  const dir = mkdtempSync(join(tmpdir(), "libredb-sqlite-provider-set-"));
  const file = join(dir, "store.db");
  const opened: ServerStorageProvider[] = [];
  async function open(): Promise<ServerStorageProvider> {
    const provider = wrap(new SQLiteStorageProvider(file));
    await provider.initialize();
    opened.push(provider);
    return provider;
  }
  const provider = await open();
  const store: ProviderSetContractStore = {
    provider,
    peer: open,
    async insertRaw(table, row) {
      const side = new Database(file);
      try {
        const columns = Object.keys(row);
        side
          .prepare(`INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`)
          .run(...Object.values(row));
      } finally {
        side.close();
      }
    },
    async close() {
      for (const each of opened) {
        // oxlint-disable-next-line no-await-in-loop -- each connection closes before the file is removed.
        await each.close();
      }
      rmSync(dir, { recursive: true, force: true });
    },
  };
  return store;
}

describe("SQLite provider set store contract", () => {
  for (const c of PROVIDER_SET_STORE_CONTRACT) {
    test(c.name, () => c.run(() => openSqliteStore((provider) => provider)));
  }
});

describe("SQLite provider set save beside another process", () => {
  test("the write lock is taken before the newest version is read, so a save waits for a writer and never judges by what it replaces", async () => {
    const store = await openSqliteStore((provider) => provider);
    const document = '{"schema":"libredb.provider-set/2"}';
    const save = {
      baseVersion: 5,
      document,
      digest: "a",
      author: "a",
      action: "choose",
      subject: "x",
      now: "t",
    } as const;
    const held = new Database((store.provider as unknown as { db: Database.Database }).db.name);
    try {
      (store.provider as unknown as { db: Database.Database }).db.pragma("busy_timeout = 0");
      held.exec("BEGIN IMMEDIATE");
      await expect(store.provider.saveProviderSet(save)).rejects.toThrow("database is locked");
      held.exec("COMMIT");
      await expect(store.provider.saveProviderSet(save)).rejects.toMatchObject({ reason: "base-moved" });
    } finally {
      held.close();
      await store.close();
    }
  });
});

describe("SQLite provider set store contract, through the credential decorator", () => {
  // The decorator's initialize logs the store's envelope state once per provider; that line is not under test here.
  let warn: ReturnType<typeof spyOn>;
  beforeEach(() => {
    warn = spyOn(logger, "warn").mockImplementation(() => {});
  });
  afterEach(() => warn.mockRestore());

  for (const c of PROVIDER_SET_STORE_CONTRACT) {
    test(c.name, () => c.run(() => openSqliteStore((provider) => withCredentialEncryption(provider))));
  }
});

describe("SQLite provider set tables on a store that existed before them", () => {
  test("initialize adds the three tables empty and records no credential envelope row on the existing store", async () => {
    const dir = mkdtempSync(join(tmpdir(), "libredb-sqlite-provider-set-upgrade-"));
    const file = join(dir, "store.db");
    try {
      const before = new Database(file);
      before.exec(`
        CREATE TABLE storage_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT (datetime('now')));
        CREATE TABLE user_storage (user_id TEXT NOT NULL, collection TEXT NOT NULL, data TEXT NOT NULL,
          updated_at TEXT NOT NULL DEFAULT (datetime('now')), PRIMARY KEY (user_id, collection));
        INSERT INTO user_storage (user_id, collection, data) VALUES ('ada@example.com', 'connections', '[{"id":"c1","name":"Orders","type":"postgres"}]');
      `);
      before.close();
      const provider = new SQLiteStorageProvider(file);
      await provider.initialize();
      try {
        expect(await provider.readEnvelopeState()).toBe("v1-accepted");
        expect(await provider.readDesiredProviderSet()).toBeNull();
        expect(await provider.listReplicas()).toEqual([]);
        expect(await provider.listConnectionEngines()).toEqual({
          connections: [{ owner: "ada@example.com", id: "c1", name: "Orders", type: "postgres" }],
          unreadable: [],
        });
      } finally {
        await provider.close();
      }
      const after = new Database(file);
      try {
        const tables = after
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'provider_%' ORDER BY name")
          .all() as { name: string }[];
        expect(tables.map((table) => table.name)).toEqual([
          "provider_replicas",
          "provider_set_plans",
          "provider_set_versions",
        ]);
      } finally {
        after.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
