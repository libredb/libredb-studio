import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readdirSync, readlinkSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import Database from "better-sqlite3";
import { logger } from "@/lib/logger";
import * as createdBy from "@/lib/storage/created-by";
import * as firstVersion from "@/lib/storage/first-version";
import { RETIRED_IN_STORE_WARNING, withCredentialEncryption } from "@/lib/storage/encrypting-provider";
import { SQLiteStorageProvider } from "@/lib/storage/providers/sqlite";
import { type StoredAccount, type StoredCredentialRewrite, StoredConnectionsUnreadable } from "@/lib/storage/types";
import { withStudioVersion } from "../../../../helpers/studio-version";

// A real database file, as sqlite-accounts.test.ts uses: a backup, a lock and a rollback are properties of the
// engine, and a mocked transaction() would pass whether or not they happened.

const LABEL = "pre-reseal-20261122T053000Z";

function account(email: string, totpSecret: string | null): StoredAccount {
  return {
    email,
    passwordHash: "scrypt$hash",
    role: "user",
    totpSecret,
    totpPending: null,
    disabled: false,
    sessionVersion: 3,
    createdAt: "t",
    updatedAt: "u",
  };
}

/** The user_storage table as the previous version created it, and nothing else. */
function previousVersionStore(file: string): void {
  const db = new Database(file);
  try {
    db.exec(
      "CREATE TABLE user_storage (user_id TEXT NOT NULL, collection TEXT NOT NULL, data TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT (datetime('now')), PRIMARY KEY (user_id, collection))",
    );
  } finally {
    db.close();
  }
}

/**
 * The files under `directory` this process still holds open, read from /proc/self/fd. Windows refuses to remove a
 * file a handle still holds, so a connection a test leaves open fails only there; Linux removes it and says nothing,
 * so this list is what tells on Linux. Elsewhere there is no /proc, and the list is empty.
 */
function openFilesUnder(directory: string): string[] {
  if (process.platform !== "linux") return [];
  const prefix = `${realpathSync(directory)}/`;
  const open: string[] = [];
  for (const fd of readdirSync("/proc/self/fd")) {
    let target: string;
    try {
      target = readlinkSync(`/proc/self/fd/${fd}`);
    } catch (error) {
      // The descriptor readdir listed for itself is closed by the time it is read.
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    if (target.startsWith(prefix)) open.push(target.slice(prefix.length));
  }
  return open.sort();
}

describe("SQLiteStorageProvider credential envelope", () => {
  let dir = "";
  let path = "";
  let provider: SQLiteStorageProvider;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "libredb-sqlite-envelope-"));
    path = join(dir, "store.db");
    // A store a previous version created, so it may hold version 1 values: its first table exists before this
    // version's initialize runs.
    previousVersionStore(path);
    provider = new SQLiteStorageProvider(path);
    await provider.initialize();
  });

  afterEach(async () => {
    await provider.close();
    // Every test closes each connection it opens: the list is read before the removal, which Linux allows anyway.
    const open = openFilesUnder(dir);
    chmodSync(dir, 0o700);
    rmSync(dir, { recursive: true, force: true });
    expect(open).toEqual([]);
  });

  /** Raw SQL against the store, on a connection of its own, as an operator's tool would. */
  function raw<T>(run: (db: Database.Database) => T, file = path): T {
    const db = new Database(file);
    try {
      return run(db);
    } finally {
      db.close();
    }
  }

  test("initialize creates storage_meta with the other tables", () => {
    const tables = raw((db) => db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all());
    expect(tables.map((row) => (row as { name: string }).name)).toContain("storage_meta");
  });

  test("a store initialize creates from nothing records credential_envelope = v2 in the same step, and keeps it", async () => {
    const fresh = join(dir, "fresh.db");
    const created = new SQLiteStorageProvider(fresh);
    await created.initialize();
    try {
      expect(await created.readEnvelopeState()).toBe("v1-retired");
      expect(
        raw((db) => db.prepare("SELECT value FROM storage_meta WHERE key = 'credential_envelope'").all(), fresh),
      ).toEqual([{ value: "v2" }]);
    } finally {
      await created.close();
    }
    const reopened = new SQLiteStorageProvider(fresh);
    await reopened.initialize();
    try {
      expect(await reopened.readEnvelopeState()).toBe("v1-retired");
    } finally {
      await reopened.close();
    }
  });

  /** What `storage_meta` of `file` holds, in the order it was written. */
  const meta = (file: string) =>
    raw((db) => db.prepare("SELECT key, value FROM storage_meta ORDER BY rowid").all(), file);

  test("a store initialize creates from nothing names the version that created it, and a later one leaves that", async () => {
    const fresh = join(dir, "fresh.db");
    const written = [
      { key: "credential_envelope", value: "v2" },
      { key: "created_by", value: "9.8.7" },
    ];
    for (const version of ["9.8.7", "10.0.0"]) {
      const opened = new SQLiteStorageProvider(fresh);
      // oxlint-disable-next-line no-await-in-loop -- the second version opens what the first one created.
      await withStudioVersion(version, () => opened.initialize());
      // oxlint-disable-next-line no-await-in-loop -- closed before the next one opens it.
      await opened.close();
      expect(meta(fresh)).toEqual(written);
    }
  });

  test("two starts on one store that does not exist write its rows once", async () => {
    const fresh = join(dir, "fresh.db");
    const both = [new SQLiteStorageProvider(fresh), new SQLiteStorageProvider(fresh)];
    await withStudioVersion("9.8.7", () => Promise.all(both.map((each) => each.initialize())));
    await Promise.all(both.map((each) => each.close()));
    expect(meta(fresh).map((row) => (row as { key: string }).key)).toEqual(["credential_envelope", "created_by"]);
  });

  const STOP = () => {
    throw new Error("stopped");
  };

  test.each([
    ["the version that created it", () => spyOn(createdBy, "creatingVersion").mockImplementation(STOP)],
    ["the first choice of engines", () => spyOn(firstVersion, "firstVersion").mockImplementation(STOP)],
  ])("a start that ends before %s leaves no store, and the next one creates it", async (_row, stop) => {
    const fresh = join(dir, "fresh.db");
    const stopped = stop();
    const ended = new SQLiteStorageProvider(fresh);
    try {
      await expect(ended.initialize()).rejects.toThrow("stopped");
    } finally {
      stopped.mockRestore();
      await ended.close();
    }
    expect(raw((db) => db.prepare("SELECT name FROM sqlite_master").all(), fresh)).toEqual([]);
    const next = new SQLiteStorageProvider(fresh);
    await withStudioVersion("9.8.7", () => next.initialize());
    await next.close();
    expect(meta(fresh)).toHaveLength(2);
  });

  test("a store initialize creates from nothing holds the first choice of engines, once, and one that exists gets none", async () => {
    const fresh = join(dir, "fresh.db");
    const older = join(dir, "older.db");
    const open = async (file: string) => {
      const both = [new SQLiteStorageProvider(file), new SQLiteStorageProvider(file)];
      await Promise.all(both.map((each) => each.initialize()));
      const sets = await both[0]!.listProviderSetVersions();
      await Promise.all(both.map((each) => each.close()));
      return sets.map(({ version, author, action, subject }) => [version, author, action, subject]);
    };
    expect(await open(older)).toEqual([]);
    firstVersion.recordFirstVersion({ document: "{}", digest: "0".repeat(64) });
    try {
      const first = [[1, "LibreDB Studio", "begin", "first list"]];
      expect([await open(fresh), await open(fresh), await open(older)]).toEqual([first, first, []]);
    } finally {
      firstVersion.recordFirstVersion(null);
    }
  });

  test("a store of a version that wrote no created_by row gets none", async () => {
    const fresh = join(dir, "fresh.db");
    const created = new SQLiteStorageProvider(fresh);
    await created.initialize();
    await created.close();
    raw((db) => db.prepare("DELETE FROM storage_meta WHERE key = 'created_by'").run(), fresh);
    const opened = new SQLiteStorageProvider(fresh);
    await withStudioVersion("9.8.7", () => opened.initialize());
    await opened.close();
    expect(meta(fresh)).toEqual([{ key: "credential_envelope", value: "v2" }]);
  });

  test("a store initialize creates from nothing, opened with neither envelope setting, logs one warning that names no re-seal step", async () => {
    const settings = ["STORAGE_ENCRYPTION_REQUIRE_V2", "STORAGE_ENCRYPTION_RESEAL"] as const;
    const saved = settings.map((name) => process.env[name]);
    for (const name of settings) delete process.env[name];
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    const info = spyOn(logger, "info").mockImplementation(() => {});
    const created = withCredentialEncryption(new SQLiteStorageProvider(join(dir, "fresh.db")));
    try {
      await created.initialize();
      // The operator of a new store never ran a re-seal, so no line may tell them to remove its setting.
      expect(warn.mock.calls.map((call) => call[0])).toEqual([RETIRED_IN_STORE_WARNING]);
      const logged = [...warn.mock.calls, ...info.mock.calls].map((call) => call[0]);
      expect(logged.filter((line) => line.includes("STORAGE_ENCRYPTION_RESEAL"))).toEqual([]);
    } finally {
      await created.close();
      warn.mockRestore();
      info.mockRestore();
      settings.forEach((name, index) => {
        if (saved[index] === undefined) delete process.env[name];
        else process.env[name] = saved[index];
      });
    }
  });

  test("a store whose tables existed before this version keeps no credential_envelope row, so version 1 stays accepted", async () => {
    expect(raw((db) => db.prepare("SELECT key FROM storage_meta").all())).toEqual([]);
    expect(await provider.readEnvelopeState()).toBe("v1-accepted");

    // Any one of the store's tables is enough: here only accounts existed.
    const older = join(dir, "older.db");
    raw((db) => db.exec("CREATE TABLE accounts (email TEXT PRIMARY KEY)"), older);
    const opened = new SQLiteStorageProvider(older);
    await opened.initialize();
    try {
      expect(await opened.readEnvelopeState()).toBe("v1-accepted");
    } finally {
      await opened.close();
    }
  });

  test("readEnvelopeState answers v1-accepted without a row and v1-retired for v2, and refuses any other value by name", async () => {
    expect(await provider.readEnvelopeState()).toBe("v1-accepted");

    raw((db) => db.prepare("INSERT INTO storage_meta (key, value) VALUES ('credential_envelope', 'v2')").run());
    expect(await provider.readEnvelopeState()).toBe("v1-retired");

    raw((db) => db.prepare("UPDATE storage_meta SET value = 'v3' WHERE key = 'credential_envelope'").run());
    await expect(provider.readEnvelopeState()).rejects.toThrow('credential_envelope is "v3"');
  });

  test("rewriteStoredCredentials backs up with VACUUM INTO on a second connection inside the immediate transaction, then rewrites and marks v2", async () => {
    const before = randomUUID();
    const after = randomUUID();
    await provider.setCollection("alice", "connections", [{ id: "c1", password: before }] as never);
    await provider.setCollection("alice", "history", [{ id: "h1" }] as never);
    await provider.insertAccount(account("ada@example.com", before));
    const seen: string[] = [];
    const rewrite: StoredCredentialRewrite = {
      connections: (owner, data) => {
        seen.push(`${owner} ${data}`);
        // Inside the transaction, another writer cannot get in: the write lock is held.
        expect(() =>
          raw((db) => {
            db.pragma("busy_timeout = 0");
            db.prepare("INSERT INTO storage_meta (key, value) VALUES ('probe', 'x')").run();
          }),
        ).toThrow("database is locked");
        return data.replace(before, after);
      },
      factors: (row) => ({ totpSecret: `${row.totpSecret}-after`, totpPending: row.totpPending }),
      beforeRetire: () => {},
    };

    const result = await provider.rewriteStoredCredentials(rewrite, LABEL);

    expect(result).toEqual({ kind: "rewritten", backup: `${path}.${LABEL}` });
    expect(seen).toEqual([`alice [{"id":"c1","password":"${before}"}]`]);
    expect(await provider.getCollection("alice", "connections")).toEqual([{ id: "c1", password: after }] as never);
    expect(await provider.getCollection("alice", "history")).toEqual([{ id: "h1" }] as never);
    const stored = await provider.getAccount("ada@example.com");
    expect(stored).toEqual({ ...account("ada@example.com", `${before}-after`) });
    expect(await provider.readEnvelopeState()).toBe("v1-retired");
    // The backup is the store as it was: the old rows, no marker.
    const backup = raw(
      (db) => ({
        data: db.prepare("SELECT data FROM user_storage WHERE collection = 'connections'").get(),
        factor: db.prepare("SELECT totp_secret FROM accounts").get(),
        marker: db.prepare("SELECT value FROM storage_meta").get(),
      }),
      `${path}.${LABEL}`,
    );
    expect(backup).toEqual({
      data: { data: `[{"id":"c1","password":"${before}"}]` },
      factor: { totp_secret: before },
      marker: undefined,
    });
  });

  test("a rewrite that throws part way leaves the store unchanged and v1 accepted, and writes no backup file", async () => {
    await provider.setCollection("alice", "connections", [{ id: "c1" }] as never);
    await provider.setCollection("bob", "connections", [{ id: "c2" }] as never);
    const failure = new Error("rewrite failed on the second row");
    let calls = 0;
    const rewrite: StoredCredentialRewrite = {
      connections: (_owner, data) => {
        calls += 1;
        if (calls === 2) throw failure;
        return data.replace("c1", "changed");
      },
      factors: () => null,
      beforeRetire: () => {},
    };

    await expect(provider.rewriteStoredCredentials(rewrite, LABEL)).rejects.toBe(failure);

    expect(await provider.getCollection("alice", "connections")).toEqual([{ id: "c1" }] as never);
    expect(await provider.readEnvelopeState()).toBe("v1-accepted");
    // The rewrite runs before the backup, so a run it stops leaves no copy of the store behind.
    expect(existsSync(`${path}.${LABEL}`)).toBe(false);
  });

  test("beforeRetire runs inside the transaction after every row and account and before anything is written, the backup included, and its throw leaves the store as it was and no backup", async () => {
    await provider.setCollection("alice", "connections", [{ id: "c1" }] as never);
    await provider.insertAccount(account("ada@example.com", randomUUID()));
    const order: string[] = [];
    const refusal = new Error("refused before retiring");
    const rewrite: StoredCredentialRewrite = {
      connections: (owner) => {
        order.push(`connections ${owner}`);
        return '[{"id":"changed"}]';
      },
      factors: (row) => {
        order.push(`factors ${row.email}`);
        return { totpSecret: "changed", totpPending: null };
      },
      beforeRetire: () => {
        order.push("beforeRetire");
        // The backup comes after this call, and the rows and the marker after the backup.
        expect(existsSync(`${path}.${LABEL}`)).toBe(false);
        throw refusal;
      },
    };

    await expect(provider.rewriteStoredCredentials(rewrite, LABEL)).rejects.toBe(refusal);

    expect(order).toEqual(["connections alice", "factors ada@example.com", "beforeRetire"]);
    expect(existsSync(`${path}.${LABEL}`)).toBe(false);
    expect(await provider.getCollection("alice", "connections")).toEqual([{ id: "c1" }] as never);
    expect((await provider.getAccount("ada@example.com"))?.totpSecret).not.toBe("changed");
    expect(await provider.readEnvelopeState()).toBe("v1-accepted");
  });

  test("a backup that cannot be written refuses the run and leaves the store unchanged", async () => {
    await provider.setCollection("alice", "connections", [{ id: "c1" }] as never);
    const rewrite: StoredCredentialRewrite = { connections: () => "[]", factors: () => null, beforeRetire: () => {} };
    raw((db) => db.prepare("VACUUM INTO ?").run(`${path}.${LABEL}`));

    await expect(provider.rewriteStoredCredentials(rewrite, LABEL)).rejects.toThrow("EEXIST");

    expect(await provider.getCollection("alice", "connections")).toEqual([{ id: "c1" }] as never);
    expect(await provider.readEnvelopeState()).toBe("v1-accepted");
  });

  test.skipIf(process.platform === "win32")(
    "the backup file takes the store file's mode, whatever the process umask allows (POSIX only: NTFS has no mode bits)",
    async () => {
      await provider.setCollection("alice", "connections", [{ id: "c1", password: randomUUID() }] as never);
      chmodSync(path, 0o600);
      const rewrite: StoredCredentialRewrite = { connections: () => null, factors: () => null, beforeRetire: () => {} };
      const umask = process.umask(0o022);
      try {
        await provider.rewriteStoredCredentials(rewrite, LABEL);
      } finally {
        process.umask(umask);
      }

      expect(statSync(`${path}.${LABEL}`).mode & 0o777).toBe(0o600);
      expect(raw((db) => db.prepare("SELECT data FROM user_storage").all(), `${path}.${LABEL}`)).toHaveLength(1);
    },
  );

  test("rewriteStoredCredentials refuses an in-memory store", async () => {
    const memory = new SQLiteStorageProvider(":memory:");
    await memory.initialize();
    try {
      await expect(
        memory.rewriteStoredCredentials(
          { connections: () => null, factors: () => null, beforeRetire: () => {} },
          LABEL,
        ),
      ).rejects.toThrow("in-memory");
      // Created from nothing, so it records version 1 as retired from the start.
      expect(await memory.readEnvelopeState()).toBe("v1-retired");
    } finally {
      await memory.close();
    }
  });

  test("a retired store is neither read nor backed up", async () => {
    await provider.setCollection("alice", "connections", [{ id: "c1" }] as never);
    raw((db) => db.prepare("INSERT INTO storage_meta (key, value) VALUES ('credential_envelope', 'v2')").run());
    const rewrite: StoredCredentialRewrite = {
      connections: () => {
        throw new Error("read a retired store");
      },
      factors: () => {
        throw new Error("read a retired store");
      },
      beforeRetire: () => {
        throw new Error("read a retired store");
      },
    };

    expect(await provider.rewriteStoredCredentials(rewrite, LABEL)).toEqual({ kind: "already-retired" });
    expect(existsSync(`${path}.${LABEL}`)).toBe(false);
  });

  test("a connections row whose text does not parse is kept by a refused write, in the real transaction, and a read takes it for no list", async () => {
    const unparsed = `[{"id":"c1","password":"${randomUUID()}`;
    raw((db) =>
      db
        .prepare("INSERT INTO user_storage (user_id, collection, data) VALUES ('alice', 'connections', ?)")
        .run(unparsed),
    );
    const stored = () =>
      raw((db) => db.prepare("SELECT collection, data FROM user_storage WHERE user_id = 'alice'").all());
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      // The wrapper initializes the store it wraps, and each initialize opens a connection: it takes over a closed
      // store rather than opening a second connection beside the one beforeEach opened.
      await provider.close();
      provider = new SQLiteStorageProvider(path);
      const sealing = withCredentialEncryption(provider);
      await sealing.initialize();
      const write = sealing.setCollection("alice", "connections", [{ id: "c2" }] as never);
      await expect(write).rejects.toBeInstanceOf(StoredConnectionsUnreadable);
      // The transaction wrote nothing: the row holds its text.
      expect(stored()).toEqual([{ collection: "connections", data: unparsed }]);
      // A read answers no list for the same row, with the store's own warning.
      expect(await sealing.getCollection("alice", "connections")).toBeNull();
      expect(warn.mock.calls).toContainEqual([
        "Corrupted data in storage collection",
        { provider: "sqlite", collection: "connections" },
      ]);
    } finally {
      warn.mockRestore();
    }
  });
});
