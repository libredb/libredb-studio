import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { logger } from "@/lib/logger";
import { withCredentialEncryption } from "@/lib/storage/encrypting-provider";
import { SQLiteStorageProvider } from "@/lib/storage/providers/sqlite";
import type { ServerStorageProvider } from "@/lib/storage/types";
import { SETTINGS_STORE_CONTRACT, type SettingsContractStore } from "../../../../helpers/settings-store-contract";
import { STORE_2_6_0 } from "../../../../helpers/store-schema-2-6-0";

// A real database file per case, like sqlite-provider-set.test.ts: transactions, the write lock an IMMEDIATE transaction
// takes and what a column accepts are properties of the engine that a mocked driver cannot show.

/** Runs `run` on the database file at `file` over a connection of its own, as a tool outside Studio would. */
function outside<T>(file: string, run: (database: Database.Database) => T): T {
  const database = new Database(file);
  try {
    return run(database);
  } finally {
    database.close();
  }
}

async function withFile(run: (file: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "libredb-sqlite-settings-"));
  try {
    await run(join(dir, "store.db"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function withProvider(file: string, run: (provider: SQLiteStorageProvider) => Promise<void>): Promise<void> {
  const provider = new SQLiteStorageProvider(file);
  await provider.initialize();
  try {
    await run(provider);
  } finally {
    await provider.close();
  }
}

async function openSqliteStore(wrap: (provider: SQLiteStorageProvider) => ServerStorageProvider) {
  const dir = mkdtempSync(join(tmpdir(), "libredb-sqlite-settings-"));
  const file = join(dir, "store.db");
  const opened: ServerStorageProvider[] = [];
  async function open(): Promise<ServerStorageProvider> {
    const provider = wrap(new SQLiteStorageProvider(file));
    await provider.initialize();
    opened.push(provider);
    return provider;
  }
  const provider = await open();
  const store: SettingsContractStore = {
    provider,
    peer: open,
    async insertRaw(table, row) {
      const columns = Object.keys(row);
      outside(file, (database) =>
        database
          .prepare(`INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`)
          .run(...Object.values(row)),
      );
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

describe("SQLite settings store contract", () => {
  for (const c of SETTINGS_STORE_CONTRACT) {
    test(c.name, () => c.run(() => openSqliteStore((provider) => provider)));
  }
});

describe("SQLite settings store contract, through the credential decorator", () => {
  // The decorator's initialize logs the store's envelope state once per provider; that line is not under test here.
  let warn: ReturnType<typeof spyOn>;
  beforeEach(() => {
    warn = spyOn(logger, "warn").mockImplementation(() => {});
  });
  afterEach(() => warn.mockRestore());

  for (const c of SETTINGS_STORE_CONTRACT) {
    test(c.name, () => c.run(() => openSqliteStore((provider) => withCredentialEncryption(provider))));
  }
});

describe("SQLite settings tables", () => {
  test("a store without roles answers null for the role", () =>
    withFile((file) =>
      withProvider(file, async (provider) => {
        expect(await provider.storeRoleIsSuperuser()).toBeNull();
        expect(await withCredentialEncryption(provider).storeRoleIsSuperuser()).toBeNull();
      }),
    ));

  test("a row above what a number holds, with a binary document or with no name does not throw", () =>
    withFile((file) =>
      withProvider(file, async (provider) => {
        // Both columns are TEXT, and SQLite keeps a BLOB in one as it was given.
        outside(file, (database) => {
          const insert = database.prepare(
            "INSERT INTO settings_versions (version, document, signature) VALUES (?, ?, ?)",
          );
          insert.run(3, Buffer.from("binary document"), Buffer.from("binary signature"));
          const secret = database.prepare("INSERT INTO settings_secrets (name, sealed) VALUES (?, ?)");
          secret.run("A_NAME", Buffer.from("binary seal"));
          secret.run(Buffer.from("B_NAME"), "seal");
          // SQLite lets a TEXT primary key be NULL, and json_group_object leaves such a row out.
          secret.run(null, "nameless");
        });
        const row = { version: 3, document: "binary document", signature: "binary signature" };
        expect(await provider.readNewestSettings()).toEqual({
          newest: row,
          sealed: { A_NAME: "binary seal", B_NAME: "seal" },
        });
        expect(await provider.listSettingsVersions(20)).toEqual([row]);
        expect(await provider.readSettingsVersion(3)).toEqual(row);

        outside(file, (database) =>
          database
            .prepare("INSERT INTO settings_versions (version, document, signature) VALUES (?, ?, ?)")
            .run(BigInt("9223372036854775807"), "outside", "outside"),
        );
        const { newest } = await provider.readNewestSettings();
        expect(newest?.document).toBe("outside");
        expect(newest?.version).toBeGreaterThan(Number.MAX_SAFE_INTEGER);
        await expect(
          provider.saveSettings({ base: 3, document: "d", signature: "s", seal: {}, remove: [] }),
        ).rejects.toMatchObject({ name: "SettingsConflict", version: newest?.version });
      }),
    ));

  test("the newest settings are one row, however many sealed rows there are", () =>
    withFile((file) =>
      withProvider(file, async (provider) => {
        const seal = { A_NAME: "one", B_NAME: "two", C_NAME: "three" };
        await provider.saveSettings({ base: 0, document: "d", signature: "s", seal, remove: [] });
        const prepare = spyOn(Database.prototype, "prepare");
        try {
          expect((await provider.readNewestSettings()).sealed).toEqual(seal);
          const statements = prepare.mock.calls.map(([sql]) => sql);
          expect(statements).toHaveLength(1);
          expect(outside(file, (database) => database.prepare(statements[0]).all())).toHaveLength(1);
        } finally {
          prepare.mockRestore();
        }
      }),
    ));

  test("a store that existed before gains both tables, empty", () =>
    withFile(async (file) => {
      outside(file, (database) => {
        database.exec(STORE_2_6_0.sqlite);
        database
          .prepare("INSERT INTO user_storage (user_id, collection, data) VALUES (?, ?, ?)")
          .run("ada@example.com", "saved_queries", "[]");
      });
      await withProvider(file, async (provider) => {
        expect(await provider.readNewestSettings()).toEqual({ newest: null, sealed: {} });
        expect(await provider.getCollection("ada@example.com", "saved_queries")).toEqual([]);
        expect(await provider.readEnvelopeState()).toBe("v1-accepted");
      });
      const tables = outside(file, (database) =>
        database.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'settings_%'").all(),
      ) as { name: string }[];
      expect(tables.map((table) => table.name).sort()).toEqual(["settings_secrets", "settings_versions"]);
    }));

  test("an earlier Studio that starts on the store in between leaves the settings as they are", () =>
    withFile(async (file) => {
      const seal = { A_NAME: "sealed" };
      await withProvider(file, (provider) =>
        provider.saveSettings({ base: 0, document: "d", signature: "s", seal, remove: [] }),
      );
      outside(file, (database) => database.exec(STORE_2_6_0.sqlite));
      await withProvider(file, async (provider) => {
        expect(await provider.readNewestSettings()).toEqual({
          newest: { version: 1, document: "d", signature: "s" },
          sealed: seal,
        });
      });
    }));
});
