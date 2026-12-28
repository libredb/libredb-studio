import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { catalog, type Database, doc, kv, open, type Transaction } from "@libredb/libredb";
import type { AccountRow } from "@/lib/storage/account-row";
import {
  ACCOUNTS,
  neverWritten,
  OWNER_CLAIMS,
  PASSKEY_USERS,
  PROVIDER_REPLICAS,
  rowOf,
  SETTINGS_SECRETS,
  SETTINGS_VERSIONS,
  sorted,
  STORE_TABLES,
  USER_STORAGE,
} from "@/lib/storage/document-tables";
import type { OwnerClaimRow } from "@/lib/storage/owner-claim-row";
import { REPLICA_COLUMNS, type ReplicaRow, replicaValues } from "@/lib/storage/provider-set-row";

// The database is in memory: what these rules refuse, and under which key a row is kept, needs no file.

let database: Database;
beforeEach(() => {
  database = open();
});
afterEach(() => database.close());

function run<T>(work: (tx: Transaction) => T): T {
  return database.transact(work as (tx: Transaction) => T & (T extends PromiseLike<unknown> ? never : unknown));
}

function account(email: string, fields: Partial<AccountRow> = {}): AccountRow {
  return {
    email,
    password_hash: "scrypt$hash",
    role: "user",
    totp_secret: null,
    totp_pending: null,
    disabled: false,
    session_version: 0,
    created_at: "t",
    updated_at: "t",
    ...fields,
  };
}

function stored(user_id: string, collection: string, data = "[]") {
  return { user_id, collection, data, updated_at: "t" };
}

function claim(legacy_key: string, subject: string, state: string): OwnerClaimRow {
  return {
    legacy_key,
    issuer: "https://idp.example.test",
    subject,
    display_name: "Chef",
    evidence: "email",
    state,
    blocked_reason: null,
    offered_at: "t",
    decided_at: null,
    decided_by: null,
  };
}

describe("the store's tables as documents", () => {
  test("a row is a document under its key, or under the JSON list of its two keys, in a collection of the table's name", () => {
    run((tx) => {
      ACCOUNTS.insert(tx, account("ada@example.com"));
      USER_STORAGE.insert(tx, stored("ada@example.com", "history", '[{"id":"h1"}]'));
    });
    // The keys docs/STORAGE.md names for the libredb command line tool.
    expect(JSON.parse(kv(database).get("accounts:ada@example.com") ?? "null")).toEqual(account("ada@example.com"));
    expect(JSON.parse(kv(database).get('user_storage:["ada@example.com","history"]') ?? "null")).toEqual(
      stored("ada@example.com", "history", '[{"id":"h1"}]'),
    );
    expect([...catalog(database)]).toEqual([
      ["accounts", { kind: "document" }],
      ["user_storage", { kind: "document" }],
    ]);
    expect(run((tx) => ACCOUNTS.get(tx, "ada@example.com"))).toEqual(account("ada@example.com"));
    expect(run((tx) => USER_STORAGE.get(tx, "ada@example.com", "history"))?.data).toBe('[{"id":"h1"}]');
    expect(run((tx) => USER_STORAGE.get(tx, "ada@example.com", "connections"))).toBeUndefined();
  });

  test("the twelve tables have twelve names", () => {
    expect(STORE_TABLES).toHaveLength(12);
    expect(new Set(STORE_TABLES.map((table) => table.name)).size).toBe(12);
  });

  test("insert refuses a key the table has, naming its columns, and put replaces the row", () => {
    run((tx) => {
      ACCOUNTS.insert(tx, account("ada@example.com"));
      USER_STORAGE.insert(tx, stored("ada@example.com", "history"));
    });
    expect(() => run((tx) => ACCOUNTS.insert(tx, account("ada@example.com", { role: "admin" })))).toThrow(
      "UNIQUE constraint failed: accounts.email",
    );
    expect(() => run((tx) => USER_STORAGE.insert(tx, stored("ada@example.com", "history", "[1]")))).toThrow(
      "UNIQUE constraint failed: user_storage.user_id, user_storage.collection",
    );
    expect(run((tx) => ACCOUNTS.get(tx, "ada@example.com"))?.role).toBe("user");
    run((tx) => ACCOUNTS.put(tx, account("ada@example.com", { role: "admin" })));
    expect(run((tx) => ACCOUNTS.rows(tx))).toEqual([account("ada@example.com", { role: "admin" })]);
  });

  test("a column that a later Studio added keeps its value under a write that does not know it, as in the SQL stores", () => {
    const added = { ...account("ada@example.com"), must_change_password: true };
    run((tx) => ACCOUNTS.put(tx, added));
    run((tx) => ACCOUNTS.put(tx, account("ada@example.com", { role: "admin" })));
    expect(run((tx) => ACCOUNTS.rows(tx))).toEqual([{ ...added, role: "admin" }]);
  });

  test("a null is refused by its column's name where the column takes none, and kept where it does", () => {
    const refused = null as unknown as string;
    expect(() => run((tx) => SETTINGS_SECRETS.put(tx, { name: "A", sealed: refused }))).toThrow(
      "NOT NULL constraint failed: settings_secrets.sealed",
    );
    const missing = { name: "A", sealed: undefined as unknown as string };
    expect(() => run((tx) => SETTINGS_SECRETS.insert(tx, missing))).toThrow(
      "NOT NULL constraint failed: settings_secrets.sealed",
    );
    expect(run((tx) => SETTINGS_SECRETS.rows(tx))).toEqual([]);
    run((tx) => ACCOUNTS.insert(tx, account("ada@example.com", { totp_secret: null })));
    expect(run((tx) => ACCOUNTS.get(tx, "ada@example.com"))?.totp_secret).toBeNull();
  });

  test("a value another row has in a unique column is refused, and a row may be written again with its own", () => {
    const ada = { account_email: "ada@example.com", user_handle: "handle-1", created_at: "t" };
    run((tx) => PASSKEY_USERS.insert(tx, ada));
    expect(() => run((tx) => PASSKEY_USERS.insert(tx, { ...ada, account_email: "bob@example.com" }))).toThrow(
      "UNIQUE constraint failed: passkey_users.user_handle",
    );
    run((tx) => PASSKEY_USERS.put(tx, { ...ada, created_at: "later" }));
    expect(run((tx) => PASSKEY_USERS.rows(tx))).toEqual([{ ...ada, created_at: "later" }]);
  });

  test("a key moves to one subject and a subject takes one key, while claims that did not move may share both", () => {
    run((tx) => {
      OWNER_CLAIMS.insert(tx, claim("chef", "s1", "moved"));
      OWNER_CLAIMS.insert(tx, claim("chef", "s2", "refused"));
      OWNER_CLAIMS.insert(tx, claim("sous", "s1", "pending"));
    });
    expect(() => run((tx) => OWNER_CLAIMS.put(tx, claim("chef", "s2", "moved")))).toThrow(
      "UNIQUE constraint failed: storage_owner_claims.legacy_key",
    );
    expect(() => run((tx) => OWNER_CLAIMS.put(tx, claim("sous", "s1", "moved")))).toThrow(
      "UNIQUE constraint failed: storage_owner_claims.subject",
    );
    run((tx) => OWNER_CLAIMS.put(tx, claim("sous", "s2", "moved")));
    expect(run((tx) => OWNER_CLAIMS.rows(tx)).filter((row) => row.state === "moved")).toHaveLength(2);
  });

  test("the keys of one owner are its own, whatever the owner is called, and no value is read for them", () => {
    // A name that another one starts with, the characters the JSON text escapes, and those that sort before its quote.
    const owners = [
      "ada",
      "ada@example.com",
      'ada"',
      "ada!",
      "ada x",
      'ada","history',
      "ada\\",
      "ada\u0001",
      "ada\ud800",
    ];
    run((tx) => {
      for (const owner of owners) {
        for (const collection of ["history", "connections"]) USER_STORAGE.insert(tx, stored(owner, collection));
      }
      // Not JSON, so reading the document would throw.
      tx.set(new TextEncoder().encode('user_storage:["ada","broken"]'), Uint8Array.of(0x7b));
    });
    for (const owner of owners) {
      const own = [
        [owner, "connections"],
        [owner, "history"],
      ];
      const expected = owner === "ada" ? [[owner, "broken"], ...own] : own;
      expect(run((tx) => [...USER_STORAGE.keys(tx, owner)].sort())).toEqual(expected);
    }
    expect(run((tx) => [...USER_STORAGE.keys(tx, "ad")])).toEqual([]);
    expect(run((tx) => [...USER_STORAGE.keys(tx)])).toHaveLength(2 * owners.length + 1);
  });

  test("a key with a lone surrogate, which no UTF-8 text holds, names no row, and none is added under it", () => {
    const malformed = "ada\ud800@example.com";
    run((tx) => {
      ACCOUNTS.insert(tx, account("ada\ufffd@example.com")); // what the text is once it was written as UTF-8
      expect(ACCOUNTS.get(tx, malformed)).toBeUndefined();
      expect(ACCOUNTS.delete(tx, malformed)).toBe(false);
    });
    expect(() => run((tx) => ACCOUNTS.insert(tx, account(malformed)))).toThrow("lone surrogate");
    expect(run((tx) => ACCOUNTS.rows(tx))).toHaveLength(1);
  });

  test("a table with a number for its key reads and removes it by its text", () => {
    run((tx) => {
      for (const version of [1, 2, 10]) SETTINGS_VERSIONS.insert(tx, { version, document: "d", signature: "s" });
    });
    // In the byte order of the text, which is not the order of the numbers.
    expect(run((tx) => [...SETTINGS_VERSIONS.keys(tx)])).toEqual([["1"], ["10"], ["2"]]);
    expect(run((tx) => SETTINGS_VERSIONS.get(tx, "10"))?.version).toBe(10);
    expect(() => run((tx) => SETTINGS_VERSIONS.insert(tx, { version: 2, document: "d", signature: "s" }))).toThrow(
      "UNIQUE constraint failed: settings_versions.version",
    );
  });

  test("a store is never written until its first row, and written from then on, also when every row is gone", () => {
    expect(run(neverWritten)).toBe(true);
    // Another collection in the file is none of the store's tables.
    kv(database).set("k", "v");
    doc(database, "recipes").put("1", { name: "Soup" });
    expect(run(neverWritten)).toBe(true);
    run((tx) => SETTINGS_SECRETS.insert(tx, { name: "A", sealed: "s" }));
    expect(run(neverWritten)).toBe(false);
    run((tx) => SETTINGS_SECRETS.delete(tx, "A"));
    expect(run(neverWritten)).toBe(false);
  });

  test("delete tells whether there was a row, and deleteWhere how many there were", () => {
    run((tx) => {
      for (const email of ["a@x", "b@x", "c@x"]) {
        ACCOUNTS.insert(tx, account(email, { disabled: email !== "b@x" }));
      }
    });
    expect(run((tx) => ACCOUNTS.delete(tx, "a@x"))).toBe(true);
    expect(run((tx) => ACCOUNTS.delete(tx, "a@x"))).toBe(false);
    expect(run((tx) => ACCOUNTS.deleteWhere(tx, (row) => row.disabled === true))).toBe(1);
    expect(run((tx) => ACCOUNTS.rows(tx)).map((row) => row.email)).toEqual(["b@x"]);
    expect(run((tx) => ACCOUNTS.deleteWhere(tx, () => false))).toBe(0);
  });
});

describe("rows and column lists", () => {
  test("rowOf names each value by its column", () => {
    const row = rowOf<ReplicaRow>(
      REPLICA_COLUMNS,
      replicaValues({
        replica: "studio-0",
        runningVersion: 3,
        runningDigest: null,
        state: "serving",
        detail: null,
        bootedAt: "t0",
        seenAt: "t1",
      }),
    );
    expect(row).toEqual({
      replica: "studio-0",
      running_version: 3,
      running_digest: null,
      state: "serving",
      detail: null,
      booted_at: "t0",
      seen_at: "t1",
    });
    run((tx) => PROVIDER_REPLICAS.insert(tx, row));
    expect(run((tx) => PROVIDER_REPLICAS.get(tx, "studio-0"))).toEqual(row);
  });

  test("sorted orders by each column of the list in turn, numbers as numbers", () => {
    const rows = [
      { a: "x", b: 10 },
      { a: "x", b: 9 },
      { a: "w", b: 11 },
      { a: "x", b: 10 },
    ];
    expect(sorted(rows, "a, b")).toEqual([
      { a: "w", b: 11 },
      { a: "x", b: 9 },
      { a: "x", b: 10 },
      { a: "x", b: 10 },
    ]);
    // The rows handed in keep their order.
    expect(rows[0]).toEqual({ a: "x", b: 10 });
  });
});
