import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { logger } from "@/lib/logger";
import { withCredentialEncryption } from "@/lib/storage/encrypting-provider";
import { resetStorageEncryptionKey } from "@/lib/storage/encryption";
import { SQLiteStorageProvider } from "@/lib/storage/providers/sqlite";
import type { OwnerClaimOffer, OwnerRowsMove, SealedStorageProvider } from "@/lib/storage/types";
import {
  OWNER_CLAIM_STORE_CONTRACT,
  type OwnerClaimContractStore,
} from "../../../../helpers/owner-claim-store-contract";

// A real database file per case, like sqlite-provider-set.test.ts: transactions, the partial unique indexes and the
// write lock an IMMEDIATE transaction takes are properties of the engine that a mocked driver cannot show.

const ENVIRONMENT = ["STORAGE_ENCRYPTION_KEY", "STORAGE_ENCRYPTION_REQUIRE_V2"] as const;
const saved: Record<string, string | undefined> = {};

beforeAll(() => {
  for (const name of ENVIRONMENT) saved[name] = process.env[name];
  process.env.STORAGE_ENCRYPTION_KEY = randomUUID();
  delete process.env.STORAGE_ENCRYPTION_REQUIRE_V2;
  resetStorageEncryptionKey();
});

afterAll(() => {
  for (const name of ENVIRONMENT) {
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
  }
  resetStorageEncryptionKey();
});

// The decorator's initialize logs the store's envelope state once per provider; that line is not under test here.
let warn: ReturnType<typeof spyOn>;
beforeEach(() => {
  warn = spyOn(logger, "warn").mockImplementation(() => {});
});
afterEach(() => warn.mockRestore());

async function openSqliteStore(): Promise<OwnerClaimContractStore> {
  const dir = mkdtempSync(join(tmpdir(), "libredb-sqlite-owner-claims-"));
  const file = join(dir, "store.db");
  const opened: SealedStorageProvider[] = [];
  async function open(): Promise<SealedStorageProvider> {
    const provider = withCredentialEncryption(new SQLiteStorageProvider(file));
    await provider.initialize();
    opened.push(provider);
    return provider;
  }
  function aside<T>(run: (side: Database.Database) => T): T {
    const side = new Database(file);
    try {
      return run(side);
    } finally {
      side.close();
    }
  }
  return {
    provider: await open(),
    peer: open,
    async sql(statement) {
      return aside((side) => {
        const prepared = side.prepare(statement);
        if (prepared.reader) return prepared.all() as Record<string, unknown>[];
        prepared.run();
        return [];
      });
    },
    async insertRaw(table, row) {
      const columns = Object.keys(row);
      aside((side) =>
        side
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
}

describe("SQLite owner claim store contract", () => {
  for (const c of OWNER_CLAIM_STORE_CONTRACT) {
    test(c.name, () => c.run(openSqliteStore));
  }
});

describe("SQLite owner claims", () => {
  const OFFER: OwnerClaimOffer = {
    legacyKey: "chef@example.test",
    issuer: "https://idp.example.test",
    subject: "s1",
    displayName: "Chef",
    evidence: "subject",
    offeredAt: "2026-12-16T00:00:00.000Z",
  };
  const MOVE: OwnerRowsMove = {
    legacyKey: OFFER.legacyKey,
    subject: OFFER.subject,
    decidedAt: OFFER.offeredAt,
    decidedBy: null,
    onlyUncontested: true,
    omitUnreadable: false,
  };

  test("a move whose last statement fails leaves every row and the claim as they were", async () => {
    const store = await openSqliteStore();
    try {
      await store.provider.setCollection(OFFER.legacyKey, "connections", []);
      await store.provider.setCollection(OFFER.legacyKey, "dismissed_seeds", ["seed-1"]);
      await store.provider.recordOwnerClaims([OFFER]);
      const before = await store.sql("SELECT * FROM user_storage ORDER BY collection");
      await store.sql(
        "CREATE TRIGGER fail_settle BEFORE UPDATE ON storage_owner_claims BEGIN SELECT RAISE(ABORT, 'disk full'); END",
      );
      await expect(store.provider.moveOwnerRows(MOVE)).rejects.toThrow("disk full");
      expect(await store.sql("SELECT * FROM user_storage ORDER BY collection")).toEqual(before);
      expect((await store.provider.listOwnerClaims()).map((claim) => claim.state)).toEqual(["pending"]);
    } finally {
      await store.close();
    }
  });

  test("an owner key whose last write is no time is refused by name", async () => {
    const store = await openSqliteStore();
    try {
      await store.insertRaw("user_storage", {
        user_id: "chef",
        collection: "history",
        data: "[]",
        updated_at: "yesterday",
      });
      await expect(store.provider.listOwnerKeys()).rejects.toThrow(
        'user_storage row chef, history has updated_at "yesterday", which is no time',
      );
    } finally {
      await store.close();
    }
  });

  test("initialize adds the claims table and its two indexes to a store that existed before them", async () => {
    const dir = mkdtempSync(join(tmpdir(), "libredb-sqlite-owner-claims-upgrade-"));
    const file = join(dir, "store.db");
    try {
      const before = new Database(file);
      before.exec(`
        CREATE TABLE user_storage (user_id TEXT NOT NULL, collection TEXT NOT NULL, data TEXT NOT NULL,
          updated_at TEXT NOT NULL DEFAULT (datetime('now')), PRIMARY KEY (user_id, collection));
        INSERT INTO user_storage (user_id, collection, data) VALUES ('chef@example.test', 'history', '[]');
      `);
      before.close();
      const provider = new SQLiteStorageProvider(file);
      await provider.initialize();
      try {
        expect(await provider.readEnvelopeState()).toBe("v1-accepted");
        expect((await provider.listOwnerKeys()).map((each) => each.key)).toEqual(["chef@example.test"]);
        expect(await provider.listOwnerClaims()).toEqual([]);
      } finally {
        await provider.close();
      }
      const after = new Database(file);
      try {
        const indexes = after
          .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'storage_owner_%' ORDER BY name")
          .all();
        expect(indexes).toEqual([
          { name: "storage_owner_claims_moved_key" },
          { name: "storage_owner_claims_moved_subject" },
        ]);
      } finally {
        after.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
