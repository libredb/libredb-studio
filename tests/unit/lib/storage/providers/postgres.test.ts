import { describe, test, expect, beforeEach, afterEach, mock, spyOn } from "bun:test";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import type { OwnerClaimOffer, OwnerRowsMove, StoredOwnerClaim } from "@/lib/storage/types";
import { logger } from "@/lib/logger";

// ── Mock pg ──────────────────────────────────────────────────────────────────

/* oxlint-disable typescript/no-explicit-any */
const mockQuery = mock(async (..._args: any[]): Promise<any> => ({ rows: [] }));
const mockRelease = mock(() => {});
const mockEnd = mock(async () => {});

/**
 * A checked-out pool client: a real EventEmitter like the one `pg` hands back, because pg-pool
 * stops listening for `error` on a client while it is checked out, so an `error` event the
 * provider does not listen for would end the process.
 */
function poolClient<T extends object>(fields: T): EventEmitter & T {
  return Object.assign(new EventEmitter(), fields);
}

const mockClient = poolClient({
  query: mockQuery,
  release: mockRelease,
});

/**
 * A real EventEmitter, fresh per construction, mirroring what `pg` hands back. An `error`
 * event with no listener is an uncaught exception (#298), and this pool is long-lived —
 * it serves every request while STORAGE_PROVIDER=postgres — so an inert `on` in the mock
 * would hide exactly the crash this suite has to pin.
 */
function createMockPool(): EventEmitter & Record<string, any> {
  const pool = new EventEmitter() as EventEmitter & Record<string, any>;
  pool.query = mockQuery;
  pool.connect = mock(async () => mockClient);
  pool.end = mockEnd;
  return pool;
}

let mockPool = createMockPool();

const mockPoolConstructor = mock(() => {
  mockPool = createMockPool();
  return mockPool;
});

mock.module("pg", () => ({
  Pool: mockPoolConstructor,
}));
/* oxlint-enable typescript/no-explicit-any */

import { VERSION_TWO_NOT_RECORDED } from "@/lib/storage/envelope-settings";
import { closeStorageProvider } from "@/lib/storage/factory";
import { PostgresStorageProvider } from "@/lib/storage/providers/postgres";
import { resealStoreAtBoot } from "@/lib/storage/reseal-at-boot";
import { forgetServerCatalog, installServerCatalog } from "@/lib/db/server-catalog";
import { withCredentialEncryption } from "@/lib/storage/encrypting-provider";
import { resetStorageEncryptionKey } from "@/lib/storage/encryption";
import {
  SINGLE_ENGINE_TYPES,
  servingSingleEnginePackages,
  singleEngineConnection,
} from "../../../../helpers/single-engine-fields";
import { recordFirstVersion } from "@/lib/storage/first-version";
import { withStudioVersion } from "../../../../helpers/studio-version";
import {
  AccountWriteConflict,
  HIGHEST_SETTINGS_VERSION,
  LastAdminError,
  OwnerClaimConflict,
  PasskeyRegistrationConflict,
  PasskeyRemovalConflict,
  PasskeySignInConflict,
  type StoredAccount,
  type StoredPasskey,
} from "@/lib/storage/types";

describe("PostgresStorageProvider", () => {
  let provider: PostgresStorageProvider;

  beforeEach(() => {
    mockQuery.mockClear();
    mockEnd.mockClear();
    mockRelease.mockClear();
    mockPoolConstructor.mockClear();
    provider = new PostgresStorageProvider("postgresql://localhost:5432/test");
  });

  afterEach(async () => {
    await provider.close();
  });

  /** Every statement the pool and its clients received, in order. */
  const statements = (): string[] => (mockQuery.mock.calls as unknown[][]).map((call) => String(call[0]));
  /** The one statement initialize creates the tables with. */
  const tableDdl = (): string => statements().find((sql) => sql.includes("CREATE TABLE IF NOT EXISTS user_storage"))!;

  test("initialize creates table", async () => {
    await provider.initialize();
    // One transaction (BEGIN, the lock, the check for existing tables, the tables, the marker of a store created from
    // nothing, COMMIT), then the lookup of missing passkey indexes, which finds none here.
    expect(mockQuery).toHaveBeenCalledTimes(7);
    expect(tableDdl()).toContain("CREATE TABLE IF NOT EXISTS user_storage");
  });

  /** The options of the one Pool initialize built. */
  const poolConfig = (): { connectionString?: string; ssl?: unknown; sslnegotiation?: unknown } =>
    (mockPoolConstructor.mock.calls as unknown[][])[0]?.[0] as {
      connectionString?: string;
      ssl?: unknown;
      sslnegotiation?: unknown;
    };

  test("a connection has 30 seconds to be made, so one that is accepted and never answered gives its place back", async () => {
    await provider.initialize();
    expect(poolConfig()).toMatchObject({ max: 5, idleTimeoutMillis: 30_000, connectionTimeoutMillis: 30_000 });
  });

  // Studio alone decides the pool's TLS (src/lib/pg-ssl.ts): the pool gets the URL without its TLS keys, the one
  // `ssl` option Studio decided and `sslnegotiation`, so pg's own reading of those keys and of the environment never
  // applies.
  test("initialize gives the pool the URL without its TLS keys and the ssl option Studio decided", async () => {
    const cases: Array<[string, string, unknown]> = [
      ["postgresql://localhost:5432/test", "postgresql://localhost:5432/test", false],
      ["postgresql://localhost:5432/test?sslmode=disable", "postgresql://localhost:5432/test", false],
      ["postgresql://host.docker.internal:5432/test", "postgresql://host.docker.internal:5432/test", false],
      ["postgresql://127.0.0.42:5432/test", "postgresql://127.0.0.42:5432/test", false],
      [
        "postgresql://db.example.com:5432/test?sslmode=require&application_name=studio",
        "postgresql://db.example.com:5432/test?application_name=studio",
        { rejectUnauthorized: true },
      ],
      [
        "postgresql://db.example.com:5432/test?sslmode=verify-system",
        "postgresql://db.example.com:5432/test",
        { rejectUnauthorized: true },
      ],
      [
        "postgresql://db.example.com:5432/test?sslmode=no-verify",
        "postgresql://db.example.com:5432/test",
        { rejectUnauthorized: false },
      ],
      [
        "postgresql://db.internal.example:5432/test",
        "postgresql://db.internal.example:5432/test",
        { rejectUnauthorized: false },
      ],
    ];
    for (const [url, connectionString, ssl] of cases) {
      mockPoolConstructor.mockClear();
      const built = new PostgresStorageProvider(url);
      // oxlint-disable-next-line no-await-in-loop -- each case reads the one Pool its initialize built.
      await built.initialize();
      const { sslnegotiation } = poolConfig();
      expect({ url, connectionString: poolConfig().connectionString, ssl: poolConfig().ssl, sslnegotiation }).toEqual({
        url,
        connectionString,
        ssl,
        sslnegotiation: "postgres",
      });
      // oxlint-disable-next-line no-await-in-loop -- closed before the next case builds its own.
      await built.close();
    }
  });

  test("initialize refuses a TLS setting Studio does not take, naming STORAGE_POSTGRES_URL, and builds no pool", async () => {
    const refused = new PostgresStorageProvider("postgresql://studio:s3cr3t-pw@db.example.com:5432/test?ssl=false");
    const error = await refused.initialize().then(
      () => undefined,
      (thrown: unknown) => thrown as Error,
    );
    expect(error?.message).toBe(
      "STORAGE_POSTGRES_URL sets ssl, which Studio does not take: TLS is set with sslmode, sslrootcert, sslcert and sslkey only",
    );
    expect(mockPoolConstructor).not.toHaveBeenCalled();
    await refused.close();
  });

  test("initialize refuses a key that names an option Studio sets for the pool, and builds no pool", async () => {
    const refused = new PostgresStorageProvider("postgresql://db.example.com:5432/test?max=20");
    const error = await refused.initialize().then(
      () => undefined,
      (thrown: unknown) => thrown as Error,
    );
    expect(error?.message).toBe("STORAGE_POSTGRES_URL sets max, which Studio sets itself: remove it from the URL");
    expect(mockPoolConstructor).not.toHaveBeenCalled();
    await refused.close();
  });

  test("initialize refuses a URL of only blanks and line breaks as empty, and builds no pool", async () => {
    const blank = new PostgresStorageProvider(" \t\r\n");
    const error = await blank.initialize().then(
      () => undefined,
      (thrown: unknown) => thrown as Error,
    );
    expect(error?.message).toBe("STORAGE_POSTGRES_URL is empty");
    expect(mockPoolConstructor).not.toHaveBeenCalled();
    await blank.close();
  });

  test("getAllData returns parsed collections", async () => {
    await provider.initialize();
    mockQuery.mockResolvedValueOnce({
      rows: [
        { collection: "connections", data: JSON.stringify([{ id: "c1" }]) },
        { collection: "history", data: JSON.stringify([{ id: "h1" }]) },
      ],
    });

    const result = await provider.getAllData("admin@test.com");
    expect(result.connections as unknown).toEqual([{ id: "c1" }]);
    expect(result.history as unknown).toEqual([{ id: "h1" }]);
  });

  test("getCollection returns null when not found", async () => {
    await provider.initialize();
    mockQuery.mockResolvedValueOnce({ rows: [] });

    const result = await provider.getCollection("admin@test.com", "connections");
    expect(result).toBeNull();
  });

  test("getCollection returns parsed data", async () => {
    const data = [{ id: "c1", name: "Test" }];
    await provider.initialize();
    mockQuery.mockResolvedValueOnce({
      rows: [{ data: JSON.stringify(data) }],
    });

    const result = await provider.getCollection("admin@test.com", "connections");
    expect(result as unknown).toEqual(data);
  });

  test("setCollection calls INSERT with ON CONFLICT", async () => {
    await provider.initialize();
    mockQuery.mockResolvedValueOnce({ rows: [] });

    await provider.setCollection("admin@test.com", "connections", []);

    const calls = mockQuery.mock.calls as unknown[][];
    const lastCall = calls[calls.length - 1];
    const sql = lastCall[0] as string;
    expect(sql).toContain("INSERT INTO user_storage");
    expect(sql).toContain("ON CONFLICT");
  });

  test("persists exactly JSON.stringify of what it was given, adding and hiding nothing", async () => {
    // Same reasoning as the SQLite twin: the threat test's claim about the store depends on the
    // provider being a faithful serializer.
    await provider.initialize();
    mockQuery.mockClear();
    const data = [{ id: "c1", name: "Prod", type: "postgres", password: "v1:aaa:bbb" }];

    await provider.setCollection("u@example.org", "connections", data as never);

    const [, params] = mockQuery.mock.calls[mockQuery.mock.calls.length - 1];
    expect(params).toEqual(["u@example.org", "connections", JSON.stringify(data)]);
  });

  // The eleven connection field names one engine states (#3309): a connection of each of the nine engines that state
  // one, served by its package as boot admits it, written through the credential decorator boot puts over this store.
  test("stores a connection of each engine that states a field alone with its credentials sealed, and reads each back as written", async () => {
    const saved = process.env.STORAGE_ENCRYPTION_KEY;
    process.env.STORAGE_ENCRYPTION_KEY = randomUUID();
    resetStorageEncryptionKey();
    installServerCatalog(servingSingleEnginePackages());
    let stored: string | undefined;
    mockQuery.mockImplementation(async (sql: string, params?: unknown[]) => {
      if (sql.includes("INSERT INTO") && params?.[1] === "connections") stored = params[2] as string;
      if (sql.includes("SELECT data FROM") && stored !== undefined) return { rows: [{ data: stored }] };
      return { rows: [] };
    });
    try {
      const encrypted = withCredentialEncryption(provider);
      await encrypted.initialize();
      const connections = SINGLE_ENGINE_TYPES.map((type) => singleEngineConnection(type));
      await encrypted.setCollection("u@example.org", "connections", connections);

      const keys = connections.find((connection) => connection.type === "elasticsearch") as unknown as Record<
        string,
        string
      >;
      for (const value of [keys.apiKeyId, keys.apiKeySecret, ...connections.map((c) => c.password as string)]) {
        expect(stored?.includes(value as string)).toBe(false);
      }
      const row = JSON.parse(stored as string) as Record<string, string>[];
      const sealedKeys = row.find((connection) => connection.type === "elasticsearch");
      expect([sealedKeys?.apiKeyId, sealedKeys?.apiKeySecret].map((value) => value?.slice(0, 3))).toEqual([
        "v2:",
        "v2:",
      ]);
      expect(await encrypted.getCollection("u@example.org", "connections")).toEqual(connections);
    } finally {
      mockQuery.mockImplementation(async () => ({ rows: [] }));
      forgetServerCatalog();
      if (saved === undefined) delete process.env.STORAGE_ENCRYPTION_KEY;
      else process.env.STORAGE_ENCRYPTION_KEY = saved;
      resetStorageEncryptionKey();
    }
  });

  test("isHealthy returns true on success", async () => {
    await provider.initialize();
    mockQuery.mockResolvedValueOnce({ rows: [{ ok: 1 }] });

    expect(await provider.isHealthy()).toBe(true);
  });

  test("isHealthy returns false on error", async () => {
    await provider.initialize();
    mockQuery.mockRejectedValueOnce(new Error("Connection lost"));

    expect(await provider.isHealthy()).toBe(false);
  });

  test("close calls pool.end()", async () => {
    await provider.initialize();
    await provider.close();
    expect(mockEnd).toHaveBeenCalledTimes(1);
  });

  test("mergeOverStoredConnections reads the stored connections row under a row lock in the transaction it writes in", async () => {
    await provider.initialize();
    const storedText = JSON.stringify([{ id: "c1", name: "Stored" }]);
    const mockClientQuery = mock(async (sql: string, ..._params: unknown[]): Promise<{ rows: unknown[] }> =>
      sql.startsWith("SELECT") ? { rows: [{ data: storedText }] } : { rows: [] },
    );
    const client = poolClient({ query: mockClientQuery, release: mock(() => {}) });
    mockPool.connect = mock(async () => client);
    const written = [{ id: "c1", name: "Written" }] as unknown as import("@/lib/types").DatabaseConnection[];
    const seen: (string | null)[] = [];

    await (provider as PostgresStorageProvider).mergeOverStoredConnections("admin@test.com", (stored) => {
      seen.push(stored);
      return written;
    });

    const calls = mockClientQuery.mock.calls as unknown as [string, unknown[]][];
    expect(calls.map(([sql]) => sql.replace(/\s+/g, " ").trim().split(" ").slice(0, 3).join(" "))).toEqual([
      "BEGIN",
      "SELECT data FROM",
      "INSERT INTO user_storage",
      "COMMIT",
    ]);
    expect(calls[1]?.[0]).toContain("WHERE user_id = $1 AND collection = $2 FOR UPDATE");
    expect(calls[1]?.[1]).toEqual(["admin@test.com", "connections"]);
    expect(seen).toEqual([storedText]);
    expect(calls[2]?.[1]).toEqual(["admin@test.com", "connections", JSON.stringify(written)]);
  });

  test("mergeOverStoredConnections hands null for no stored row, and rolls back with nothing written when the list throws", async () => {
    await provider.initialize();
    const mockClientQuery = mock(async (_sql: string, ..._params: unknown[]): Promise<{ rows: unknown[] }> => ({
      rows: [],
    }));
    const client = poolClient({ query: mockClientQuery, release: mock(() => {}) });
    mockPool.connect = mock(async () => client);
    const refusal = new Error("refused");
    const seen: (string | null)[] = [];

    await expect(
      (provider as PostgresStorageProvider).mergeOverStoredConnections("admin@test.com", (stored) => {
        seen.push(stored);
        throw refusal;
      }),
    ).rejects.toBe(refusal);
    expect(seen).toEqual([null]);
    const queries = (mockClientQuery.mock.calls as unknown as [string][]).map(([sql]) => sql);
    expect(queries[0]).toBe("BEGIN");
    expect(queries[queries.length - 1]).toBe("ROLLBACK");
    expect(queries.some((sql) => sql.includes("INSERT"))).toBe(false);
  });

  test("getCollection returns null for corrupted JSON", async () => {
    await provider.initialize();
    mockQuery.mockResolvedValueOnce({
      rows: [{ data: "invalid-json{{{" }],
    });

    const result = await provider.getCollection("admin@test.com", "connections");
    expect(result).toBeNull();
  });

  test("getAllData skips corrupted JSON rows", async () => {
    await provider.initialize();
    mockQuery.mockResolvedValueOnce({
      rows: [
        { collection: "connections", data: JSON.stringify([{ id: "c1" }]) },
        { collection: "history", data: "corrupted{{{" },
      ],
    });

    const result = await provider.getAllData("admin@test.com");
    expect(result.connections as unknown).toEqual([{ id: "c1" }]);
    expect(result.history).toBeUndefined();
  });

  test("initialize names sslmode=disable when the server refuses SSL", async () => {
    // pg's own sentence when it asked for SSL and the server answered that it has none.
    const refused = new Error("The server does not support SSL connections");
    mockQuery.mockImplementationOnce(async () => {
      throw refused;
    });
    const remote = new PostgresStorageProvider("postgresql://db.internal:5432/test");
    try {
      const error = await remote.initialize().catch((caught: unknown) => caught);
      expect((error as Error).message).toBe(
        "PostgreSQL storage connection failed: server does not support SSL. Add ?sslmode=disable to STORAGE_POSTGRES_URL for local PostgreSQL.",
      );
      expect((error as Error).cause).toBe(refused);
    } finally {
      await remote.close();
    }
  });

  test("initialize throws when no connection string", async () => {
    const origEnv = process.env.STORAGE_POSTGRES_URL;
    delete process.env.STORAGE_POSTGRES_URL;
    try {
      const noUrlProvider = new PostgresStorageProvider("");
      await expect(noUrlProvider.initialize()).rejects.toThrow("STORAGE_POSTGRES_URL is required");
    } finally {
      if (origEnv !== undefined) process.env.STORAGE_POSTGRES_URL = origEnv;
    }
  });

  test("close on uninitialized provider does not throw", async () => {
    const freshProvider = new PostgresStorageProvider("postgresql://localhost/test");
    await expect(freshProvider.close()).resolves.toBeUndefined();
  });

  test("ensurePool throws when not initialized", async () => {
    const freshProvider = new PostgresStorageProvider("postgresql://localhost/test");
    await expect(freshProvider.getAllData("test@test.com")).rejects.toThrow("not initialized");
  });

  // ── Pool error events (#298) ───────────────────────────────────────────────

  test("an idle client error on the storage pool is logged and does not escalate", async () => {
    await provider.initialize();
    const idleFailure = new Error("Connection terminated unexpectedly");
    const errorSpy = spyOn(logger, "error").mockImplementation(() => {});
    // Another test file replaces `@/lib/logger` wholesale, and spying on a method that is
    // already a mock reuses that mock — call history from the rest of the process comes
    // with it. Clear it so the count below is this test's own.
    errorSpy.mockClear();

    try {
      // `pg` destroys the idle client and emits on the POOL; an `error` event with no
      // listener is an uncaught exception, i.e. a dead server process.
      expect(() => mockPool.emit("error", idleFailure)).not.toThrow();
      expect(errorSpy).toHaveBeenCalledTimes(1);
      const [message, loggedError, context] = errorSpy.mock.calls[0] as [string, unknown, unknown];
      expect(message).toContain("pool");
      expect(loggedError).toBe(idleFailure);
      expect(context).toEqual({ provider: "postgres" });
    } finally {
      errorSpy.mockRestore();
    }
  });

  test("the storage pool carries exactly one error listener", async () => {
    await provider.initialize();
    expect(mockPool.listenerCount("error")).toBe(1);
  });

  test("initialize creates the accounts table", async () => {
    await provider.initialize();
    expect(tableDdl()).toContain("CREATE TABLE IF NOT EXISTS accounts");
  });

  test("lists and reads accounts", async () => {
    await provider.initialize();
    mockQuery.mockClear();
    const row = {
      email: "ada@example.com",
      password_hash: "scrypt$16384$8$1$salt$key",
      role: "admin",
      totp_secret: "SECRET",
      totp_pending: null,
      disabled: 1,
      session_version: 3,
      created_at: "2026-09-25T00:00:00.000Z",
      updated_at: "2026-09-25T00:00:00.000Z",
    };
    mockQuery.mockResolvedValueOnce({ rows: [row] });
    const listed = await provider.listAccounts();
    expect(listed).toEqual([
      {
        email: "ada@example.com",
        passwordHash: row.password_hash,
        role: "admin",
        totpSecret: "SECRET",
        totpPending: null,
        disabled: true,
        sessionVersion: 3,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      },
    ]);
    expect((mockQuery.mock.calls as unknown[][])[0][0]).toContain("FROM accounts");

    mockQuery.mockResolvedValueOnce({ rows: [{ ...row, role: "user", disabled: 0, totp_secret: null }] });
    const one = await provider.getAccount("ada@example.com");
    expect(one?.role).toBe("user");
    expect(one?.disabled).toBe(false);
    expect(one?.totpSecret).toBeNull();

    mockQuery.mockResolvedValueOnce({ rows: [] });
    expect(await provider.getAccount("missing@example.com")).toBeNull();
  });

  test("rejects an accounts row whose role is not admin or user", async () => {
    await provider.initialize();
    mockQuery.mockResolvedValueOnce({
      rows: [
        {
          email: "ada@example.com",
          password_hash: "h",
          role: "owner",
          totp_secret: null,
          totp_pending: null,
          disabled: 0,
          session_version: 0,
          created_at: "t",
          updated_at: "t",
        },
      ],
    });
    await expect(provider.listAccounts()).rejects.toThrow(/role owner/);
  });

  test("rejects an accounts row whose session_version is not a whole number", async () => {
    await provider.initialize();
    const row = {
      email: "ada@example.com",
      password_hash: "h",
      role: "user",
      totp_secret: null,
      totp_pending: null,
      disabled: 0,
      created_at: "t",
      updated_at: "t",
    };
    for (const session_version of ["x", -1, 1.5]) {
      mockQuery.mockResolvedValueOnce({ rows: [{ ...row, session_version }] });
      await expect(provider.getAccount("ada@example.com")).rejects.toThrow(/session_version/);
    }
  });

  test("writes account inserts, updates and deletes", async () => {
    await provider.initialize();
    mockQuery.mockClear();
    const account = {
      email: "ada@example.com",
      passwordHash: "scrypt$hash",
      role: "user" as const,
      totpSecret: null,
      totpPending: null,
      disabled: false,
      sessionVersion: 0,
      createdAt: "t",
      updatedAt: "t",
    };
    const clientQuery = mock(async (): Promise<{ rows: unknown[]; rowCount: number }> => ({ rows: [], rowCount: 1 }));
    const release = mock(() => {});
    mockPool.connect = mock(async () => poolClient({ query: clientQuery, release }));
    const warnSpy = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      await provider.insertAccount(account);
    } finally {
      warnSpy.mockRestore();
    }
    expect(String((clientQuery.mock.calls as unknown[][]).at(-2)?.[0])).toContain("INSERT INTO accounts");
    clientQuery.mockClear();
    release.mockClear();

    await provider.updateAccount({ ...account, disabled: true }, { expected: account });
    await provider.deleteAccount(account.email);
    const sql = (clientQuery.mock.calls as unknown[][]).map((call) => call[0] as string);
    expect(sql[0]).toBe("BEGIN");
    expect(sql[1]).toContain("UPDATE accounts");
    expect(sql[2]).toBe("COMMIT");
    expect(sql[3]).toBe("BEGIN");
    expect(sql[4]).toContain("DELETE FROM accounts");
    expect(sql[5]).toContain("DELETE FROM user_storage");
    expect(sql[6]).toBe("COMMIT");
    // An unguarded write takes no lock on the admin rows.
    expect(sql.some((statement) => statement.includes("FOR UPDATE"))).toBe(false);
    expect(release).toHaveBeenCalledTimes(2);
  });

  test("a guarded write locks the enabled admins first and commits when one remains", async () => {
    await provider.initialize();
    const clientQuery = mock(async (sql: string): Promise<{ rows: unknown[] }> =>
      sql.includes("COUNT(*)") ? { rows: [{ n: 1 }] } : { rows: [] },
    );
    const release = mock(() => {});
    mockPool.connect = mock(async () => poolClient({ query: clientQuery, release }));
    await provider.deleteAccount("ada@example.com", { keepEnabledAdmin: true });
    const sql = (clientQuery.mock.calls as unknown[][]).map((call) => call[0] as string);
    expect(sql[0]).toBe("BEGIN");
    expect(sql[1]).toContain("FOR UPDATE");
    expect(sql[2]).toContain("DELETE FROM accounts");
    expect(sql[4]).toContain("COUNT(*)");
    expect(sql[5]).toBe("COMMIT");
  });

  test("a guarded write that would leave no enabled admin rolls back with LastAdminError", async () => {
    await provider.initialize();
    const clientQuery = mock(async (sql: string): Promise<{ rows: unknown[]; rowCount: number }> =>
      sql.includes("COUNT(*)") ? { rows: [{ n: "0" }], rowCount: 1 } : { rows: [], rowCount: 1 },
    );
    const release = mock(() => {});
    mockPool.connect = mock(async () => poolClient({ query: clientQuery, release }));
    const account = {
      email: "ada@example.com",
      passwordHash: "scrypt$hash",
      role: "user" as const,
      totpSecret: null,
      totpPending: null,
      disabled: false,
      sessionVersion: 3,
      createdAt: "t",
      updatedAt: "t",
    };
    await expect(provider.updateAccount(account, { expected: account, keepEnabledAdmin: true })).rejects.toBeInstanceOf(
      LastAdminError,
    );
    const sql = (clientQuery.mock.calls as unknown[][]).map((call) => call[0] as string);
    expect(sql).toContain("ROLLBACK");
    expect(sql).not.toContain("COMMIT");
    expect(release).toHaveBeenCalledTimes(1);
  });

  test("deleteAccount rolls back when the row delete fails, so no rows are orphaned", async () => {
    await provider.initialize();
    const clientQuery = mock(async (sql: string): Promise<{ rows: unknown[] }> => {
      if (sql.includes("DELETE FROM user_storage")) throw new Error("row delete refused");
      return { rows: [] };
    });
    const release = mock(() => {});
    mockPool.connect = mock(async () => poolClient({ query: clientQuery, release }));
    await expect(provider.deleteAccount("ada@example.com")).rejects.toThrow(/row delete refused/);
    const sql = (clientQuery.mock.calls as unknown[][]).map((call) => call[0] as string);
    expect(sql).toContain("ROLLBACK");
    expect(sql).not.toContain("COMMIT");
    expect(release).toHaveBeenCalledTimes(1);
  });
  test("account reads fail before initialize", async () => {
    const fresh = new PostgresStorageProvider("postgresql://localhost:5432/test");
    await expect(fresh.listAccounts()).rejects.toThrow(/not initialized/);
  });

  // ── Passkeys (driver mechanics only; the behaviour is tests/helpers/passkey-store-contract.ts) ──

  type Reply = { rows?: unknown[]; rowCount?: number | null } | Error;

  /** A pool client that answers each statement through `reply` and records what it saw. */
  function scriptedClient(reply: (sql: string, params: unknown[]) => Reply = () => ({})) {
    const statements: { sql: string; params: unknown[] }[] = [];
    const release = mock(() => {});
    const query = mock(async (sql: string, params: unknown[] = []) => {
      statements.push({ sql, params });
      const answer = reply(sql, params);
      if (answer instanceof Error) throw answer;
      return { rows: answer.rows ?? [], rowCount: answer.rowCount === undefined ? 1 : answer.rowCount };
    });
    mockPool.connect = mock(async () => poolClient({ query, release }));
    return { statements, release, sql: () => statements.map((statement) => statement.sql) };
  }

  const ACCOUNT: StoredAccount = {
    email: "ada@example.com",
    passwordHash: "scrypt$hash",
    role: "user",
    totpSecret: null,
    totpPending: null,
    disabled: false,
    sessionVersion: 3,
    createdAt: "2026-09-28T00:00:00.000Z",
    updatedAt: "2026-09-28T00:00:00.000Z",
  };

  const PASSKEY: StoredPasskey = {
    id: "11111111-1111-4111-8111-111111111111",
    credentialId: "cred",
    accountEmail: ACCOUNT.email,
    publicKey: "pk",
    signCount: 0,
    transports: ["internal", "hybrid"],
    backupEligible: true,
    backupState: false,
    rpId: "studio.example.com",
    name: "Passkey",
    createdAt: "2026-09-28T00:00:00.000Z",
    lastUsedAt: null,
  };

  const PASSKEY_ROW = {
    id: PASSKEY.id,
    credential_id: "cred",
    account_email: ACCOUNT.email,
    public_key: "pk",
    sign_count: "3000000000",
    transports: '["internal","hybrid"]',
    backup_eligible: 1,
    backup_state: 0,
    rp_id: "studio.example.com",
    name: "Passkey",
    created_at: "2026-09-28T00:00:00.000Z",
    last_used_at: null,
  };

  const CHALLENGE = { hash: "ab".repeat(32), expiresAt: "2026-09-28T00:10:00.000Z" };
  const PURGE_BEFORE = "2026-09-27T23:50:00.000Z";

  function registration() {
    return {
      passkey: PASSKEY,
      userHandle: "handle",
      expectedSessionVersion: 3,
      maxPasskeys: 20,
      challenge: CHALLENGE,
      purgeSpentBefore: PURGE_BEFORE,
    };
  }

  /** Answers for an insertPasskey that succeeds, overridable per statement. */
  function registrationReplies(overrides: Partial<Record<string, Reply>> = {}) {
    return (sql: string): Reply => {
      for (const [needle, answer] of Object.entries(overrides)) if (sql.includes(needle)) return answer as Reply;
      if (sql.includes("FROM accounts")) return { rows: [{ session_version: 3 }] };
      if (sql.includes("COUNT(*)")) return { rows: [{ n: "1" }] };
      if (sql.includes("SELECT user_handle")) return { rows: [{ user_handle: "handle" }] };
      return {};
    };
  }

  test("initialize creates the passkey tables after accounts, with ON DELETE CASCADE and a BIGINT counter", async () => {
    await provider.initialize();
    const sql = tableDdl();
    const order = [
      "CREATE TABLE IF NOT EXISTS accounts",
      "CREATE TABLE IF NOT EXISTS passkey_users",
      "CREATE TABLE IF NOT EXISTS passkey_credentials",
      "CREATE TABLE IF NOT EXISTS passkey_spent_challenges",
    ];
    const positions = order.map((fragment) => sql.indexOf(fragment));
    expect(positions.every((position) => position >= 0)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
    expect(sql).toContain("REFERENCES accounts(email) ON DELETE CASCADE");
    expect(sql).toContain("REFERENCES passkey_users(account_email) ON DELETE CASCADE");
    expect(sql).toMatch(/sign_count\s+BIGINT NOT NULL/);
    // PostgreSQL checks table ownership before it honours IF NOT EXISTS on CREATE INDEX, so the
    // table DDL carries no index: an app user that does not own a DBA-created table would fail.
    expect(sql).not.toContain("CREATE INDEX");
  });

  test("initialize creates only the indexes the schema lacks", async () => {
    const lookup =
      "SELECT index_name FROM unnest($1::text[]) AS wanted(index_name) WHERE to_regclass(index_name) IS NULL";
    const indexes = [
      "passkey_credentials_account",
      "passkey_spent_challenges_expiry",
      "storage_owner_claims_moved_key",
      "storage_owner_claims_moved_subject",
    ];

    /** The index lookup and the index DDL initialize sends, with the lookup answering `missing`. */
    async function afterTables(missing: string[]): Promise<unknown[][]> {
      mockQuery.mockClear();
      mockQuery.mockImplementation(async (sql: string) =>
        sql === lookup ? { rows: missing.map((index_name) => ({ index_name })) } : { rows: [] },
      );
      const initialized = new PostgresStorageProvider("postgresql://localhost:5432/test");
      try {
        await initialized.initialize();
      } finally {
        await initialized.close();
        mockQuery.mockImplementation(async () => ({ rows: [] }));
      }
      const calls = mockQuery.mock.calls as unknown[][];
      return calls.filter((call) => call[0] === lookup || /^CREATE (UNIQUE )?INDEX/.test(String(call[0])));
    }

    // A DBA-managed schema that already has them all: nothing but the lookup after the tables.
    expect(await afterTables([])).toEqual([[lookup, [indexes]]]);

    // A schema missing one creates exactly that one.
    expect((await afterTables(["passkey_spent_challenges_expiry"])).map((call) => call[0])).toEqual([
      lookup,
      "CREATE INDEX IF NOT EXISTS passkey_spent_challenges_expiry ON passkey_spent_challenges (expires_at)",
    ]);

    // A fresh schema creates each, in order.
    expect((await afterTables(indexes)).map((call) => call[0])).toEqual([
      lookup,
      "CREATE INDEX IF NOT EXISTS passkey_credentials_account ON passkey_credentials (account_email)",
      "CREATE INDEX IF NOT EXISTS passkey_spent_challenges_expiry ON passkey_spent_challenges (expires_at)",
      "CREATE UNIQUE INDEX IF NOT EXISTS storage_owner_claims_moved_key ON storage_owner_claims (legacy_key) WHERE state = 'moved'",
      "CREATE UNIQUE INDEX IF NOT EXISTS storage_owner_claims_moved_subject ON storage_owner_claims (subject) WHERE state = 'moved'",
    ]);
  });

  test("initialize looks up and creates the missing passkey indexes inside the advisory-lock transaction, so replicas starting together create them one at a time", async () => {
    const missing = ["passkey_credentials_account", "passkey_spent_challenges_expiry"];
    mockQuery.mockImplementation(async (sql: string) =>
      sql.includes("to_regclass(index_name) IS NULL")
        ? { rows: missing.map((index_name) => ({ index_name })) }
        : { rows: [] },
    );
    try {
      await provider.initialize();
    } finally {
      mockQuery.mockImplementation(async () => ({ rows: [] }));
    }
    const sql = statements();
    const lock = sql.findIndex((statement) => statement.startsWith("SELECT pg_advisory_xact_lock("));
    const lookup = sql.findIndex((statement) => statement.includes("to_regclass(index_name) IS NULL"));
    const created = sql.flatMap((statement, at) => (statement.startsWith("CREATE INDEX") ? [at] : []));
    const commit = sql.indexOf("COMMIT");
    expect(created).toHaveLength(2);
    expect(lock).toBeLessThan(sql.indexOf(tableDdl()));
    expect(sql.indexOf(tableDdl())).toBeLessThan(lookup);
    expect(lookup).toBeLessThan(created[0]);
    expect(created[1]).toBeLessThan(commit);
    // Nothing runs after the transaction commits, so the lock covers every statement that creates an object.
    expect(commit).toBe(sql.length - 1);
  });

  test("a missing privilege during initialize names the tables, the privileges and the manual DDL", async () => {
    const denied = Object.assign(new Error("permission denied for schema public"), { code: "42501" });
    const errorSpy = spyOn(logger, "error").mockImplementation(() => {});
    /** The pool answers `failure` to the first statement that contains `needle`, the lookup `missing`, and [] else. */
    const failOn = (needle: string, failure: Error, missing: string[] = []) => {
      let failed = false;
      mockQuery.mockImplementation(async (sql: string) => {
        if (!failed && sql.includes(needle)) {
          failed = true;
          throw failure;
        }
        return sql.includes("to_regclass(index_name) IS NULL")
          ? { rows: missing.map((index_name) => ({ index_name })) }
          : { rows: [] };
      });
    };
    try {
      failOn("CREATE TABLE", denied);
      const failure = await provider.initialize().then(
        () => null,
        (error: unknown) => error as Error,
      );
      expect(failure?.message).toBe(
        "PostgreSQL storage cannot create or check its tables: the user in STORAGE_POSTGRES_URL lacks a privilege. It needs CREATE on the schema, and REFERENCES on accounts to create the passkey tables, or a DBA creates passkey_users, passkey_credentials, passkey_spent_challenges and storage_owner_claims with their two indexes each first (docs/STORAGE.md, Manual Table Creation).",
      );
      expect(failure?.cause).toBe(denied);
      expect(errorSpy).toHaveBeenCalledTimes(1);
      expect(errorSpy).toHaveBeenCalledWith("PostgreSQL storage initialization failed", denied, {
        provider: "postgres",
      });

      // Creating a missing index on a table the user does not own is the same refusal.
      const notOwner = Object.assign(new Error("must be owner of table passkey_credentials"), { code: "42501" });
      failOn("CREATE INDEX", notOwner, ["passkey_credentials_account"]);
      const indexFailure = await new PostgresStorageProvider("postgresql://localhost:5432/test").initialize().then(
        () => null,
        (error: unknown) => error as Error,
      );
      expect(indexFailure?.message).toBe(failure?.message as string);
      expect(indexFailure?.cause).toBe(notOwner);

      // Any other driver error is rethrown as it came.
      const other = Object.assign(new Error("relation is broken"), { code: "XX000" });
      failOn("CREATE TABLE", other);
      await expect(new PostgresStorageProvider("postgresql://localhost:5432/test").initialize()).rejects.toBe(other);
    } finally {
      errorSpy.mockRestore();
      mockQuery.mockImplementation(async () => ({ rows: [] }));
    }
  });

  test("the transaction helper commits, rolls back and releases, and returns the run's value", async () => {
    await provider.initialize();
    const committed = scriptedClient((sql) => (sql.includes("DELETE FROM passkey_credentials") ? { rowCount: 2 } : {}));
    expect(await provider.updateAccount(ACCOUNT, { expected: ACCOUNT, clearPasskeys: true })).toBe(2);
    expect(committed.sql()[0]).toBe("BEGIN");
    expect(committed.sql().at(-1)).toBe("COMMIT");
    expect(committed.release).toHaveBeenCalledTimes(1);

    const failure = new Error("statement refused");
    const rolledBack = scriptedClient((sql) => (sql.includes("UPDATE accounts") ? failure : {}));
    await expect(provider.updateAccount(ACCOUNT, { expected: ACCOUNT })).rejects.toBe(failure);
    expect(rolledBack.sql()).toEqual(["BEGIN", expect.stringContaining("UPDATE accounts"), "ROLLBACK"]);
    expect(rolledBack.release).toHaveBeenCalledTimes(1);
  });

  /**
   * A pool client whose backend ends during a transaction. pg-pool removes its own `error`
   * listener while a client is checked out, so `emitError` records whether the event would have
   * escaped as an unhandled error, which ends the process.
   */
  function lostBackendClient(reply: (sql: string, client: { emitError: (error: Error) => void }) => Promise<unknown>) {
    const escaped: unknown[] = [];
    const statements: string[] = [];
    const release = mock((_error?: Error | boolean) => {});
    const client = poolClient({
      query: mock(async (sql: string) => {
        statements.push(sql);
        return reply(sql, { emitError });
      }),
      release,
    });
    function emitError(error: Error): void {
      try {
        client.emit("error", error);
      } catch (unhandled) {
        escaped.push(unhandled);
      }
    }
    mockPool.connect = mock(async () => client);
    return { client, escaped, statements, release };
  }

  test("an error event on the checked-out client during a transaction rejects the transaction instead of escaping as an unhandled error", async () => {
    await provider.initialize();
    const terminated = Object.assign(new Error("terminating connection due to administrator command"), {
      code: "57P01",
    });
    const notQueryable = new Error("Client has encountered a connection error and is not queryable");
    let lost = false;
    // The backend ends between two statements: pg emits the server's error on the idle client,
    // and every later statement on it fails.
    const backend = lostBackendClient(async (sql, { emitError }) => {
      if (lost) throw notQueryable;
      if (sql.includes("DELETE FROM passkey_credentials")) {
        lost = true;
        emitError(terminated);
      }
      return { rows: [], rowCount: 0 };
    });
    const warnSpy = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      await expect(provider.insertAccount(ACCOUNT)).rejects.toBe(notQueryable);
      expect(backend.escaped).toEqual([]);
      expect(warnSpy).toHaveBeenCalledWith(
        "PostgreSQL storage connection error during a transaction",
        expect.objectContaining({ provider: "postgres", error: terminated.message, code: "57P01" }),
      );
    } finally {
      warnSpy.mockRestore();
    }
    expect(backend.statements.at(-1)).toBe("ROLLBACK");
    expect(backend.release).toHaveBeenCalledTimes(1);
    expect(backend.release).toHaveBeenCalledWith(notQueryable);
    // The listener goes with the release; pg-pool's own idle listener takes over from there.
    expect(backend.client.listenerCount("error")).toBe(0);
  });

  test("a failed ROLLBACK keeps the original error and releases the client with it", async () => {
    await provider.initialize();
    const terminated = Object.assign(new Error("terminating connection due to administrator command"), {
      code: "57P01",
    });
    const ended = new Error("Connection terminated unexpectedly");
    // The backend ends during a statement: the statement fails with 57P01, and the socket closing
    // under the ROLLBACK fails it and emits on the client.
    const backend = lostBackendClient(async (sql, { emitError }) => {
      if (sql.includes("UPDATE accounts")) throw terminated;
      if (sql === "ROLLBACK") {
        emitError(ended);
        throw ended;
      }
      return { rows: [], rowCount: 1 };
    });
    const warnSpy = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      await expect(provider.updateAccount(ACCOUNT, { expected: ACCOUNT })).rejects.toBe(terminated);
      expect(warnSpy).toHaveBeenCalledWith(
        "PostgreSQL storage ROLLBACK failed; discarding the connection",
        expect.objectContaining({ provider: "postgres", error: ended.message }),
      );
    } finally {
      warnSpy.mockRestore();
    }
    expect(backend.escaped).toEqual([]);
    expect(backend.statements).toEqual(["BEGIN", expect.stringContaining("UPDATE accounts"), "ROLLBACK"]);
    expect(backend.release).toHaveBeenCalledTimes(1);
    expect(backend.release).toHaveBeenCalledWith(terminated);
    expect(backend.client.listenerCount("error")).toBe(0);
  });

  test("a transaction that rolls back cleanly returns its client to the pool for reuse", async () => {
    await provider.initialize();
    const refused = new Error("statement refused");
    const backend = lostBackendClient(async (sql) => {
      if (sql.includes("UPDATE accounts")) throw refused;
      return { rows: [], rowCount: 1 };
    });
    await expect(provider.updateAccount(ACCOUNT, { expected: ACCOUNT })).rejects.toBe(refused);
    expect(backend.release).toHaveBeenCalledTimes(1);
    expect(backend.release).toHaveBeenCalledWith(undefined);
    expect(backend.client.listenerCount("error")).toBe(0);
  });

  // ── The credential envelope state and the operator re-seal ──

  const LABEL = "pre-reseal-20261122T053000Z";
  const BACKED_UP = [
    "storage_meta",
    "user_storage",
    "accounts",
    "passkey_users",
    "passkey_credentials",
    "passkey_spent_challenges",
    "provider_set_versions",
    "provider_set_plans",
    "provider_replicas",
    "storage_owner_claims",
    "settings_versions",
    "settings_secrets",
  ];

  test("initialize creates storage_meta with the other tables", async () => {
    await provider.initialize();
    expect(tableDdl()).toMatch(
      /CREATE TABLE IF NOT EXISTS storage_meta \(\s*key\s+TEXT PRIMARY KEY,\s*value\s+TEXT NOT NULL,/,
    );
  });

  test("initialize takes a transaction-scoped advisory lock before the table DDL, so replicas starting together create the tables one at a time", async () => {
    await provider.initialize();
    const sql = statements();
    // The lock is taken inside the transaction that creates the tables, so it is held until every table is committed.
    const order = [
      sql.indexOf("BEGIN"),
      sql.findIndex((statement) => statement.startsWith("SELECT pg_advisory_xact_lock(")),
      sql.indexOf(tableDdl()),
      sql.indexOf("COMMIT"),
    ];
    expect(order.every((index) => index >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  const PRESENCE = "WHERE to_regclass(table_name) IS NOT NULL";

  test("initialize decides inside the advisory lock that a store is created from nothing, and records v2 and the version that created it in the same transaction", async () => {
    await withStudioVersion("9.8.7", () => provider.initialize());

    const sql = statements();
    const at = (needle: string) => sql.findIndex((statement) => statement.includes(needle));
    const order = [
      at("BEGIN"),
      at("SELECT pg_advisory_xact_lock("),
      at(PRESENCE),
      at("CREATE TABLE IF NOT EXISTS storage_meta"),
      at("INSERT INTO storage_meta"),
      at("COMMIT"),
    ];
    expect(order.every((index) => index >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    const calls = mockQuery.mock.calls as unknown[][];
    expect(calls[at(PRESENCE)][1]).toEqual([BACKED_UP]);
    expect(calls[at("INSERT INTO storage_meta")][1]).toEqual(["credential_envelope", "v2", "created_by", "9.8.7"]);
  });

  test("initialize writes the first choice of engines in the transaction that creates the store, and none into one that exists", async () => {
    const write = "INSERT INTO provider_set_versions";
    const answer = (present: string[]) => async (sql: string) => {
      if (sql.includes(PRESENCE)) return { rows: present.map((table_name) => ({ table_name })) };
      if (sql.includes("COALESCE(MAX(version), 0)")) return { rows: [{ version: 0 }] };
      return { rows: sql.startsWith(write) ? [{ version: 1, created_at: new Date() }] : [] };
    };
    recordFirstVersion({ document: "{}", digest: "0".repeat(64) });
    try {
      mockQuery.mockImplementation(answer(["user_storage"]) as never);
      await provider.initialize();
      expect(statements().some((statement) => statement.includes(write))).toBe(false);
      await provider.close();
      mockQuery.mockClear();
      mockQuery.mockImplementation(answer([]) as never);
      await new PostgresStorageProvider("postgres://localhost/test").initialize();
      const sql = statements();
      const at = (needle: string) => sql.findIndex((statement) => statement.includes(needle));
      const order = [at("BEGIN"), at("pg_advisory_xact_lock"), at("INSERT INTO storage_meta"), at(write), at("COMMIT")];
      expect(order[0]).toBeGreaterThan(-1);
      expect([...order].sort((a, b) => a - b)).toEqual(order);
    } finally {
      recordFirstVersion(null);
      mockQuery.mockImplementation(async () => ({ rows: [] }));
    }
  });

  test("initialize records no row on a store whose tables existed before, so version 1 stays accepted there", async () => {
    mockQuery.mockImplementation(async (sql: string) =>
      sql.includes(PRESENCE) ? { rows: [{ table_name: "user_storage" }] } : { rows: [] },
    );
    try {
      await provider.initialize();
    } finally {
      mockQuery.mockImplementation(async () => ({ rows: [] }));
    }

    expect(statements().some((statement) => statement.includes("INSERT INTO storage_meta"))).toBe(false);
    expect(statements()).toContain("COMMIT");
  });

  test("readEnvelopeState answers v1-accepted without a row and v1-retired for v2, and refuses any other value by name", async () => {
    await provider.initialize();
    const read = "SELECT value FROM storage_meta WHERE key = $1";

    mockQuery.mockResolvedValueOnce({ rows: [] });
    expect(await provider.readEnvelopeState()).toBe("v1-accepted");
    mockQuery.mockResolvedValueOnce({ rows: [{ value: "v2" }] });
    expect(await provider.readEnvelopeState()).toBe("v1-retired");
    mockQuery.mockResolvedValueOnce({ rows: [{ value: "v3" }] });
    await expect(provider.readEnvelopeState()).rejects.toThrow('credential_envelope is "v3"');
    expect((mockQuery.mock.calls as unknown[][]).slice(-3)).toEqual([
      [read, ["credential_envelope"]],
      [read, ["credential_envelope"]],
      [read, ["credential_envelope"]],
    ]);
  });

  test("rewriteStoredCredentials locks storage_meta, accounts, user_storage and settings_versions in that order, backs up every store table in its schema, rewrites and marks v2 in one transaction", async () => {
    await provider.initialize();
    const factor = randomUUID();
    const client = scriptedClient((sql) => {
      if (sql.startsWith("SELECT value FROM storage_meta")) return { rows: [] };
      if (sql.startsWith("SELECT user_id, data")) {
        return {
          rows: [
            { user_id: "alice", data: "[1]" },
            { user_id: "bob", data: "[2]" },
          ],
        };
      }
      if (sql.startsWith("SELECT email, totp_secret")) {
        return { rows: [{ email: "ada@example.com", totp_secret: factor, totp_pending: null }] };
      }
      return {};
    });

    const result = await provider.rewriteStoredCredentials(
      {
        connections: (owner, data) => (owner === "alice" ? `${data}!` : null),
        factors: (row) => ({ totpSecret: `${row.totpSecret}!`, totpPending: row.totpPending }),
        beforeRetire: () => {},
      },
      LABEL,
    );

    const suffix = "pre_reseal_20261122t053000z";
    expect(result).toEqual({
      kind: "rewritten",
      backup: BACKED_UP.map((table) => `${table}_${suffix}`).join(", "),
    });
    expect(client.statements).toEqual([
      { sql: "BEGIN", params: [] },
      { sql: "LOCK TABLE storage_meta, accounts, user_storage, settings_versions IN EXCLUSIVE MODE", params: [] },
      { sql: "SELECT value FROM storage_meta WHERE key = $1", params: ["credential_envelope"] },
      ...BACKED_UP.map((table) => ({ sql: `CREATE TABLE ${table}_${suffix} AS TABLE ${table}`, params: [] })),
      {
        sql: "SELECT user_id, data FROM user_storage WHERE collection = 'connections' ORDER BY user_id",
        params: [],
      },
      {
        sql: "UPDATE user_storage SET data = $1 WHERE user_id = $2 AND collection = 'connections'",
        params: ["[1]!", "alice"],
      },
      { sql: "SELECT email, totp_secret, totp_pending FROM accounts ORDER BY email", params: [] },
      {
        sql: "UPDATE accounts SET totp_secret = $1, totp_pending = $2 WHERE email = $3",
        params: [`${factor}!`, null, "ada@example.com"],
      },
      {
        sql: expect.stringContaining("INSERT INTO storage_meta (key, value, updated_at) VALUES ($1, $2, NOW())"),
        params: ["credential_envelope", "v2"],
      },
      { sql: "COMMIT", params: [] },
    ]);
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  test("a failure part way rolls back and rethrows", async () => {
    await provider.initialize();
    const failure = new Error("rewrite failed");
    const client = scriptedClient((sql) => {
      if (sql.startsWith("SELECT user_id, data")) return { rows: [{ user_id: "alice", data: "[1]" }] };
      return {};
    });

    await expect(
      provider.rewriteStoredCredentials(
        {
          connections: () => {
            throw failure;
          },
          factors: () => null,
          beforeRetire: () => {},
        },
        LABEL,
      ),
    ).rejects.toBe(failure);

    expect(client.sql().at(-1)).toBe("ROLLBACK");
    expect(client.sql()).not.toContain("COMMIT");
  });

  test("beforeRetire runs after every row and account and before the marker, and its throw rolls the transaction back", async () => {
    await provider.initialize();
    const order: string[] = [];
    const client = scriptedClient((sql) => {
      order.push(sql.split(/\s+/).slice(0, 3).join(" "));
      if (sql.includes("FROM user_storage WHERE collection")) return { rows: [{ user_id: "alice", data: "[]" }] };
      if (sql.includes("SELECT email, totp_secret")) {
        return { rows: [{ email: "ada@example.com", totp_secret: null, totp_pending: null }] };
      }
      return { rows: [] };
    });
    const refusal = new Error("refused before retiring");

    await expect(
      provider.rewriteStoredCredentials(
        {
          connections: () => "[1]",
          factors: () => ({ totpSecret: "x", totpPending: null }),
          beforeRetire: () => {
            order.push("beforeRetire");
            throw refusal;
          },
        },
        LABEL,
      ),
    ).rejects.toBe(refusal);

    const sql = client.sql();
    expect(sql.some((statement) => statement.includes("INSERT INTO storage_meta"))).toBe(false);
    expect(sql.at(-1)).toBe("ROLLBACK");
    const retire = order.indexOf("beforeRetire");
    expect(retire).toBe(order.length - 2);
    expect(order[retire - 1]).toStartWith("UPDATE accounts SET");
  });

  test("a retired store commits with no backup", async () => {
    await provider.initialize();
    const client = scriptedClient((sql) =>
      sql.startsWith("SELECT value FROM storage_meta") ? { rows: [{ value: "v2" }] } : {},
    );

    const result = await provider.rewriteStoredCredentials(
      { connections: () => null, factors: () => null, beforeRetire: () => {} },
      LABEL,
    );

    expect(result).toEqual({ kind: "already-retired" });
    expect(client.sql()).toEqual([
      "BEGIN",
      "LOCK TABLE storage_meta, accounts, user_storage, settings_versions IN EXCLUSIVE MODE",
      "SELECT value FROM storage_meta WHERE key = $1",
      "COMMIT",
    ]);
  });

  test("a backup label that is not letters, digits and dashes is refused before anything runs", async () => {
    await provider.initialize();
    const client = scriptedClient();

    await expect(
      provider.rewriteStoredCredentials(
        { connections: () => null, factors: () => null, beforeRetire: () => {} },
        "pre-reseal; DROP",
      ),
    ).rejects.toThrow("backup label");
    expect(client.statements).toEqual([]);
  });

  /**
   * The boot step over this provider, through the storage factory, with both envelope settings set and a store whose
   * tables exist; `marker` is the credential_envelope row the store holds, if any.
   */
  async function bootWithBothSettings(marker: string | undefined) {
    const keys = [
      "STORAGE_PROVIDER",
      "STORAGE_POSTGRES_URL",
      "STORAGE_ENCRYPTION_RESEAL",
      "STORAGE_ENCRYPTION_REQUIRE_V2",
    ] as const;
    const saved = keys.map((key) => process.env[key]);
    process.env.STORAGE_PROVIDER = "postgres";
    process.env.STORAGE_POSTGRES_URL = "postgresql://localhost:5432/test";
    process.env.STORAGE_ENCRYPTION_RESEAL = "true";
    process.env.STORAGE_ENCRYPTION_REQUIRE_V2 = "true";
    mockQuery.mockImplementation(async (sql: string) => {
      if (sql.includes(PRESENCE)) return { rows: BACKED_UP.map((table_name) => ({ table_name })) };
      if (sql.startsWith("SELECT value FROM storage_meta"))
        return { rows: marker === undefined ? [] : [{ value: marker }] };
      return { rows: [] };
    });
    const originalExit = process.exit;
    const exits: Array<number | undefined> = [];
    process.exit = ((code?: number) => {
      exits.push(code);
    }) as unknown as typeof process.exit;
    const errorSpy = spyOn(console, "error").mockImplementation(() => {});
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      const result = await resealStoreAtBoot();
      return {
        result,
        exits,
        banner: errorSpy.mock.calls.flat().join("\n"),
        warned: warn.mock.calls.map((call) => String(call[0])),
      };
    } finally {
      process.exit = originalExit;
      errorSpy.mockRestore();
      warn.mockRestore();
      mockQuery.mockImplementation(async () => ({ rows: [] }));
      await closeStorageProvider();
      keys.forEach((key, index) => {
        if (saved[index] === undefined) delete process.env[key];
        else process.env[key] = saved[index];
      });
    }
  }

  /** The statements that read or write credentials, back the store up, or take the re-seal's lock. */
  const credentialWork = () =>
    statements().filter((sql) =>
      ["FROM user_storage", "FROM accounts", "pre_reseal", "LOCK TABLE", "UPDATE ", "INSERT INTO storage_meta"].some(
        (needle) => sql.includes(needle),
      ),
    );

  test("with STORAGE_ENCRYPTION_RESEAL and STORAGE_ENCRYPTION_REQUIRE_V2 both set, the start is refused by name on a store with no credential_envelope row, reading or writing no stored credential and backing nothing up", async () => {
    const { result, exits, banner } = await bootWithBothSettings(undefined);

    expect(credentialWork()).toEqual([]);
    expect(result).toBe(false);
    expect(exits).toEqual([1]);
    expect(banner).toContain(VERSION_TWO_NOT_RECORDED);
  });

  test("with STORAGE_ENCRYPTION_RESEAL and STORAGE_ENCRYPTION_REQUIRE_V2 both set, a store that records the re-seal starts and nothing is done", async () => {
    const { result, exits, warned } = await bootWithBothSettings("v2");

    expect(credentialWork()).toEqual([]);
    expect(result).toBe(true);
    expect(exits).toEqual([]);
    expect(warned.filter((line) => line.startsWith("STORAGE_ENCRYPTION_RESEAL"))).toHaveLength(2);
  });

  test("updateAccount is conditional on the version it read", async () => {
    await provider.initialize();
    const read = { ...ACCOUNT, sessionVersion: 3, updatedAt: "2026-09-28T01:00:00.000Z" };
    const next = { ...read, disabled: true, sessionVersion: 4, updatedAt: "2026-09-28T02:00:00.000Z" };
    const applied = scriptedClient();
    expect(await provider.updateAccount(next, { expected: read })).toBe(0);
    const update = applied.statements[1];
    expect(update.sql).toMatch(/WHERE email = \$8 AND session_version = \$9 AND updated_at = \$10$/);
    expect(update.params.slice(4, 10)).toEqual([1, 4, next.updatedAt, next.email, 3, read.updatedAt]);
    expect(applied.sql()).toEqual(["BEGIN", update.sql, "COMMIT"]);

    const stale = scriptedClient((sql) => (sql.includes("UPDATE accounts") ? { rowCount: 0 } : {}));
    await expect(provider.updateAccount(next, { expected: read, clearPasskeys: true })).rejects.toBeInstanceOf(
      AccountWriteConflict,
    );
    expect(stale.sql().at(-1)).toBe("ROLLBACK");
    expect(stale.sql().some((sql) => sql.includes("passkey_credentials"))).toBe(false);

    const cleared = scriptedClient((sql) => (sql.includes("DELETE FROM passkey_credentials") ? { rowCount: 3 } : {}));
    expect(await provider.updateAccount(next, { expected: read, clearPasskeys: true })).toBe(3);
    expect(cleared.sql()[1]).toContain("UPDATE accounts");
    expect(cleared.statements[2]).toEqual({
      sql: "DELETE FROM passkey_credentials WHERE account_email = $1",
      params: [next.email],
    });
  });

  test("insertAccount removes stale passkey rows in the same transaction", async () => {
    await provider.initialize();
    const warnSpy = spyOn(logger, "warn").mockImplementation(() => {});
    warnSpy.mockClear();
    try {
      const stale = scriptedClient((sql) => (sql.includes("passkey_credentials") ? { rowCount: 2 } : {}));
      mockQuery.mockClear();
      await provider.insertAccount(ACCOUNT);
      // Purge first, then the insert, all on one client between BEGIN and COMMIT.
      expect(stale.statements).toEqual([
        { sql: "BEGIN", params: [] },
        { sql: "DELETE FROM passkey_credentials WHERE account_email = $1", params: [ACCOUNT.email] },
        { sql: "DELETE FROM passkey_users WHERE account_email = $1", params: [ACCOUNT.email] },
        {
          sql: expect.stringContaining("INSERT INTO accounts"),
          params: [
            ACCOUNT.email,
            ACCOUNT.passwordHash,
            ACCOUNT.role,
            ACCOUNT.totpSecret,
            ACCOUNT.totpPending,
            0,
            ACCOUNT.sessionVersion,
            ACCOUNT.createdAt,
            ACCOUNT.updatedAt,
          ],
        },
        { sql: "COMMIT", params: [] },
      ]);
      expect(stale.release).toHaveBeenCalledTimes(1);
      expect(mockQuery).not.toHaveBeenCalled();
      // The count of both tables' rows, never the email.
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy).toHaveBeenCalledWith(
        "Removed passkey rows that an account deleted outside Studio left under a reused email; PostgreSQL deletes outside Studio must keep session_replication_role = origin",
        { provider: "postgres", removed: 3 },
      );

      // Nothing left behind: no warning.
      warnSpy.mockClear();
      scriptedClient((sql) => (sql.startsWith("DELETE") ? { rowCount: 0 } : {}));
      await provider.insertAccount(ACCOUNT);
      expect(warnSpy).not.toHaveBeenCalled();

      // A failed insert rolls the purge back with it and warns about nothing.
      const duplicate = new Error("duplicate key value violates unique constraint");
      const refused = scriptedClient((sql) => (sql.includes("INSERT INTO accounts") ? duplicate : {}));
      await expect(provider.insertAccount(ACCOUNT)).rejects.toBe(duplicate);
      expect(refused.sql().at(-1)).toBe("ROLLBACK");
      expect(refused.release).toHaveBeenCalledTimes(1);
      expect(warnSpy).not.toHaveBeenCalled();
    } finally {
      warnSpy.mockRestore();
    }
  });

  test("insertPasskey locks the account row before any passkey statement", async () => {
    await provider.initialize();
    const client = scriptedClient(registrationReplies());
    await provider.insertPasskey(registration());
    expect(client.statements[1]).toEqual({
      sql: "SELECT session_version FROM accounts WHERE email = $1 FOR UPDATE",
      params: [ACCOUNT.email],
    });
    expect(client.sql().at(-1)).toBe("COMMIT");
    const credential = client.statements.find((statement) => statement.sql.includes("INSERT INTO passkey_credentials"));
    expect(credential?.sql).toContain("$5::bigint");
    expect(credential?.params).toEqual([
      PASSKEY.id,
      "cred",
      ACCOUNT.email,
      "pk",
      0,
      '["internal","hybrid"]',
      1,
      0,
      "studio.example.com",
      "Passkey",
      PASSKEY.createdAt,
      null,
    ]);
  });

  test("insertPasskey maps each refusal to its conflict and rolls back", async () => {
    await provider.initialize();
    const cases: [Partial<Record<string, Reply>>, string][] = [
      [{ "FROM accounts": { rows: [] } }, "account_missing"],
      [{ "FROM accounts": { rows: [{ session_version: 4 }] } }, "session_changed"],
      [{ "INSERT INTO passkey_spent_challenges": { rowCount: 0 } }, "challenge_spent"],
      [{ "COUNT(*)": { rows: [{ n: "20" }] } }, "passkey_limit"],
      [{ "SELECT user_handle": { rows: [{ user_handle: "other" }] } }, "user_handle_changed"],
      [{ "INSERT INTO passkey_credentials": { rowCount: 0 } }, "credential_registered"],
    ];
    for (const [overrides, reason] of cases) {
      const client = scriptedClient(registrationReplies(overrides));
      // oxlint-disable-next-line no-await-in-loop -- each case replaces the pool client, so they run in turn.
      const failure = await provider.insertPasskey(registration()).then(
        () => null,
        (error: unknown) => error,
      );
      expect(failure).toBeInstanceOf(PasskeyRegistrationConflict);
      expect((failure as PasskeyRegistrationConflict).reason).toBe(reason as PasskeyRegistrationConflict["reason"]);
      expect(client.sql().at(-1)).toBe("ROLLBACK");
    }
  });

  const SIGN_IN = {
    id: PASSKEY.id,
    email: ACCOUNT.email,
    expectedSessionVersion: ACCOUNT.sessionVersion,
    expectedRole: ACCOUNT.role,
    signCount: 5,
    backupState: false,
    usedAt: "2026-09-28T00:05:00.000Z",
    challenge: CHALLENGE,
    purgeSpentBefore: PURGE_BEFORE,
  };

  /** Answers the sign-in's account read with ACCOUNT unless `reply` answers the statement first. */
  function signInReplies(reply: (sql: string) => Reply | undefined = () => undefined) {
    return (sql: string): Reply =>
      reply(sql) ??
      (sql.includes("FROM accounts") ? { rows: [{ role: "user", disabled: 0, session_version: 3 }] } : {});
  }

  test("recordPasskeySignIn locks the account row before any passkey statement", async () => {
    await provider.initialize();
    const client = scriptedClient(signInReplies());
    await provider.recordPasskeySignIn(SIGN_IN);
    expect(client.statements.slice(0, 3)).toEqual([
      { sql: "BEGIN", params: [] },
      {
        sql: "SELECT role, disabled, session_version FROM accounts WHERE email = $1 FOR SHARE",
        params: [ACCOUNT.email],
      },
      { sql: "DELETE FROM passkey_spent_challenges WHERE expires_at < $1", params: [PURGE_BEFORE] },
    ]);
    expect(client.sql().at(-1)).toBe("COMMIT");
  });

  test("every counter parameter is cast to bigint", async () => {
    await provider.initialize();
    const client = scriptedClient(signInReplies());
    await provider.recordPasskeySignIn({ ...SIGN_IN, signCount: 3000000000, backupState: true });
    const update = client.statements.find((statement) => statement.sql.startsWith("UPDATE passkey_credentials"));
    expect(update?.sql).toBe(
      "UPDATE passkey_credentials SET sign_count = $1::bigint, backup_state = $2, last_used_at = $3 WHERE id = $4 AND ((sign_count = 0 AND $1::bigint = 0) OR sign_count < $1::bigint)",
    );
    expect(update?.params).toEqual([3000000000, 1, "2026-09-28T00:05:00.000Z", PASSKEY.id]);
    expect(client.sql().at(-1)).toBe("COMMIT");
  });

  test("recordPasskeySignIn maps each refusal to its conflict", async () => {
    await provider.initialize();
    const account = (row: Record<string, unknown>) => (sql: string) =>
      sql.includes("FROM accounts") ? { rows: [{ role: "user", disabled: 0, session_version: 3, ...row }] } : undefined;
    const cases: [(sql: string) => Reply | undefined, string][] = [
      [(sql) => (sql.includes("FROM accounts") ? { rows: [] } : undefined), "account_changed"],
      [account({ disabled: 1 }), "account_changed"],
      [account({ role: "admin" }), "account_changed"],
      [account({ session_version: "4" }), "account_changed"],
      [
        (sql) => (sql.startsWith("INSERT INTO passkey_spent_challenges") ? { rowCount: 0 } : undefined),
        "challenge_spent",
      ],
      [
        (sql) =>
          sql.startsWith("UPDATE")
            ? { rowCount: 0 }
            : sql.startsWith("SELECT 1")
              ? { rows: [{ "?column?": 1 }] }
              : undefined,
        "counter_not_increased",
      ],
      [(sql) => (sql.startsWith("UPDATE") ? { rowCount: 0 } : undefined), "credential_missing"],
    ];
    for (const [reply, reason] of cases) {
      const client = scriptedClient(signInReplies(reply));
      // oxlint-disable-next-line no-await-in-loop -- each case replaces the pool client, so they run in turn.
      const failure = await provider.recordPasskeySignIn(SIGN_IN).then(
        () => null,
        (error: unknown) => error,
      );
      expect(failure).toBeInstanceOf(PasskeySignInConflict);
      expect((failure as PasskeySignInConflict).reason).toBe(reason as PasskeySignInConflict["reason"]);
      expect(client.sql().at(-1)).toBe("ROLLBACK");
      // An account refusal comes before the challenge is spent.
      if (reason === "account_changed") {
        expect(client.sql().some((sql) => sql.includes("passkey_spent_challenges"))).toBe(false);
      }
    }
  });

  test("deletePasskey updates the account before it deletes the credential", async () => {
    await provider.initialize();
    const write = {
      email: ACCOUNT.email,
      id: PASSKEY.id,
      expectedSessionVersion: 3,
      nextSessionVersion: 4,
      updatedAt: "2026-09-28T00:05:00.000Z",
    };
    const applied = scriptedClient();
    await provider.deletePasskey(write);
    expect(applied.statements.slice(1, 3)).toEqual([
      {
        sql: "UPDATE accounts SET session_version = $1, updated_at = $2 WHERE email = $3 AND session_version = $4",
        params: [4, write.updatedAt, ACCOUNT.email, 3],
      },
      {
        sql: "DELETE FROM passkey_credentials WHERE id = $1 AND account_email = $2",
        params: [PASSKEY.id, ACCOUNT.email],
      },
    ]);
    expect(applied.sql().at(-1)).toBe("COMMIT");

    const stale = scriptedClient((sql) => (sql.startsWith("UPDATE accounts") ? { rowCount: 0 } : {}));
    const staleFailure = await provider.deletePasskey(write).then(
      () => null,
      (error: unknown) => error,
    );
    expect(staleFailure).toBeInstanceOf(PasskeyRemovalConflict);
    expect((staleFailure as PasskeyRemovalConflict).reason).toBe("session_changed");
    expect(stale.sql().some((sql) => sql.startsWith("DELETE"))).toBe(false);
    expect(stale.sql().at(-1)).toBe("ROLLBACK");

    const missing = scriptedClient((sql) => (sql.startsWith("DELETE") ? { rowCount: 0 } : {}));
    const missingFailure = await provider.deletePasskey(write).then(
      () => null,
      (error: unknown) => error,
    );
    expect((missingFailure as PasskeyRemovalConflict).reason).toBe("credential_missing");
    expect(missing.sql().at(-1)).toBe("ROLLBACK");
  });

  test("countPasskeys reads bigint counts as numbers", async () => {
    await provider.initialize();
    mockQuery.mockResolvedValueOnce({
      rows: [
        { account_email: ACCOUNT.email, n: "3" },
        { account_email: "bob@example.com", n: "1" },
      ],
    });
    const counts = await provider.countPasskeys();
    expect(counts).toEqual(
      new Map([
        [ACCOUNT.email, 3],
        ["bob@example.com", 1],
      ]),
    );
    expect((mockQuery.mock.calls as unknown[][]).at(-1)?.[0]).toBe(
      "SELECT account_email, COUNT(*) AS n FROM passkey_credentials GROUP BY account_email",
    );
  });

  test("passkey reads map bigint rows and bind the email or credential ID", async () => {
    await provider.initialize();
    mockQuery.mockClear();
    mockQuery.mockResolvedValueOnce({ rows: [PASSKEY_ROW] });
    expect(await provider.listPasskeys(ACCOUNT.email)).toEqual([{ ...PASSKEY, signCount: 3000000000 }]);
    const [listSql, listParams] = (mockQuery.mock.calls as unknown[][])[0];
    expect(listSql).toContain("WHERE account_email = $1 ORDER BY created_at, id");
    expect(listParams).toEqual([ACCOUNT.email]);

    mockQuery.mockResolvedValueOnce({ rows: [{ user_handle: "handle" }] });
    expect(await provider.getPasskeyUserHandle(ACCOUNT.email)).toBe("handle");
    mockQuery.mockResolvedValueOnce({ rows: [] });
    expect(await provider.getPasskeyUserHandle("missing@example.com")).toBeNull();

    mockQuery.mockResolvedValueOnce({ rows: [{ ...PASSKEY_ROW, user_handle: "handle" }] });
    expect(await provider.findPasskey("cred")).toEqual({
      passkey: { ...PASSKEY, signCount: 3000000000 },
      userHandle: "handle",
    });
    const [findSql, findParams] = (mockQuery.mock.calls as unknown[][])[3];
    expect(findSql).toContain("JOIN passkey_users u ON u.account_email = c.account_email");
    expect(findSql).toContain("WHERE c.credential_id = $1");
    expect(findParams).toEqual(["cred"]);
    mockQuery.mockResolvedValueOnce({ rows: [] });
    expect(await provider.findPasskey("unknown")).toBeNull();
  });

  test("renamePasskey reports whether a passkey of that account changed", async () => {
    await provider.initialize();
    mockQuery.mockClear();
    mockQuery.mockResolvedValueOnce({ rows: [], rowCount: 1 });
    expect(await provider.renamePasskey(ACCOUNT.email, PASSKEY.id, "Laptop")).toBe(true);
    expect((mockQuery.mock.calls as unknown[][])[0]).toEqual([
      "UPDATE passkey_credentials SET name = $1 WHERE id = $2 AND account_email = $3",
      ["Laptop", PASSKEY.id, ACCOUNT.email],
    ]);
    mockQuery.mockResolvedValueOnce({ rows: [], rowCount: 0 });
    expect(await provider.renamePasskey(ACCOUNT.email, "other", "Laptop")).toBe(false);
  });

  // ── Provider set tables ──────────────────────────────────────────────────────
  // The driver mechanics only: tests/live/provider-set-store-postgres.ts runs the contract, concurrent applies
  // included, against a real PostgreSQL.

  const SET_ROW = {
    version: "2",
    digest: "a".repeat(64),
    author: "applier@example.com",
    action: "install",
    subject: "@libredb/provider-redis 0.1.4",
    created_at: "2026-12-15T00:10:00.000Z",
    document: '{"schema":"libredb.provider-set/1"}',
  };
  const PLAN: import("@/lib/storage/types").StoredProviderPlan = {
    id: "0123456789abcdef0123456789abcdef",
    baseVersion: 1,
    document: '{"schema":"libredb.provider-set/1"}',
    digest: "b".repeat(64),
    action: "upgrade",
    subject: "@libredb/provider-redis 0.1.5",
    report: "{}",
    author: "planner@example.com",
    createdAt: "2026-12-15T00:00:00.000Z",
    expiresAt: "2026-12-15T00:15:00.000Z",
  };
  const PLAN_ROW = {
    id: PLAN.id,
    base_version: "1",
    document: PLAN.document,
    digest: PLAN.digest,
    action: PLAN.action,
    subject: PLAN.subject,
    report: PLAN.report,
    author: PLAN.author,
    created_at: PLAN.createdAt,
    expires_at: PLAN.expiresAt,
  };
  /** The first words of each statement, whitespace collapsed. */
  const heads = (sql: string[], words = 3): string[] =>
    sql.map((each) => each.replace(/\s+/g, " ").trim().split(" ").slice(0, words).join(" "));

  test("initialize creates the three provider set tables in the same statement as the others", async () => {
    await provider.initialize();
    for (const table of ["provider_set_versions", "provider_set_plans", "provider_replicas"]) {
      expect(tableDdl()).toContain(`CREATE TABLE IF NOT EXISTS ${table} (`);
    }
  });

  test("the set versions are read newest first, with numeric text coerced and the document only where asked", async () => {
    await provider.initialize();
    mockQuery.mockClear();
    mockQuery.mockResolvedValueOnce({ rows: [SET_ROW] });
    expect(await provider.readDesiredProviderSet()).toEqual({
      version: 2,
      digest: SET_ROW.digest,
      author: SET_ROW.author,
      action: "install",
      subject: SET_ROW.subject,
      createdAt: SET_ROW.created_at,
      document: SET_ROW.document,
    });
    mockQuery.mockResolvedValueOnce({ rows: [] });
    expect(await provider.readDesiredProviderSet()).toBeNull();
    const summary = Object.fromEntries(Object.entries(SET_ROW).filter(([key]) => key !== "document"));
    mockQuery.mockResolvedValueOnce({ rows: [summary] });
    expect(await provider.listProviderSetVersions()).toEqual([
      {
        version: 2,
        digest: SET_ROW.digest,
        author: SET_ROW.author,
        action: "install",
        subject: SET_ROW.subject,
        createdAt: SET_ROW.created_at,
      },
    ]);
    mockQuery.mockResolvedValueOnce({ rows: [SET_ROW] });
    expect((await provider.readProviderSetVersion(2))?.version).toBe(2);
    mockQuery.mockResolvedValueOnce({ rows: [] });
    expect(await provider.readProviderSetVersion(3)).toBeNull();
    const calls = mockQuery.mock.calls as unknown as [string, unknown[]?][];
    expect(calls[0][0]).toContain("FROM provider_set_versions ORDER BY version DESC LIMIT 1");
    expect(calls[2][0]).not.toContain("document");
    expect(calls[2][0]).toContain("ORDER BY version DESC");
    expect(calls[3]).toEqual([expect.stringContaining("FROM provider_set_versions WHERE version = $1"), [2]]);
  });

  test("writeProviderPlan purges the plans expired before the cutoff and inserts the plan in one transaction", async () => {
    await provider.initialize();
    const client = scriptedClient();
    await provider.writeProviderPlan(PLAN, "2026-12-14T00:00:00.000Z");
    expect(heads(client.sql())).toEqual([
      "BEGIN",
      "DELETE FROM provider_set_plans",
      "INSERT INTO provider_set_plans",
      "COMMIT",
    ]);
    expect(client.statements[1].params).toEqual(["2026-12-14T00:00:00.000Z"]);
    expect(client.statements[1].sql).toContain("WHERE expires_at < $1");
    expect(client.statements[2].params).toEqual([
      PLAN.id,
      1,
      PLAN.document,
      PLAN.digest,
      "upgrade",
      PLAN.subject,
      "{}",
      PLAN.author,
      PLAN.createdAt,
      PLAN.expiresAt,
    ]);
  });

  test("readProviderPlan reads the row as stored, or null", async () => {
    await provider.initialize();
    mockQuery.mockClear();
    mockQuery.mockResolvedValueOnce({ rows: [PLAN_ROW] });
    expect(await provider.readProviderPlan(PLAN.id)).toEqual(PLAN);
    mockQuery.mockResolvedValueOnce({ rows: [] });
    expect(await provider.readProviderPlan("unknown")).toBeNull();
    expect((mockQuery.mock.calls as unknown as [string, unknown[]][])[0][1]).toEqual([PLAN.id]);
  });

  test("applyProviderPlan holds the plan row, then the versions table, compares the base and appends, then deletes the plan", async () => {
    await provider.initialize();
    const client = scriptedClient((sql) => {
      if (sql.includes("FROM provider_set_plans")) return { rows: [PLAN_ROW] };
      if (sql.includes("MAX(version)")) return { rows: [{ version: 1 }] };
      return {};
    });
    const applied = await provider.applyProviderPlan({
      id: PLAN.id,
      author: "applier@example.com",
      now: "2026-12-15T00:10:00.000Z",
    });
    expect(applied).toEqual({
      version: 2,
      digest: PLAN.digest,
      author: "applier@example.com",
      action: "upgrade",
      subject: PLAN.subject,
      createdAt: "2026-12-15T00:10:00.000Z",
      document: PLAN.document,
    });
    expect(heads(client.sql(), 2)).toEqual([
      "BEGIN",
      "SELECT id,",
      "LOCK TABLE",
      "SELECT COALESCE(MAX(version),",
      "INSERT INTO",
      "DELETE FROM",
      "COMMIT",
    ]);
    expect(client.statements[1].sql).toContain("WHERE id = $1 FOR UPDATE");
    expect(client.statements[2].sql).toBe("LOCK TABLE provider_set_versions IN EXCLUSIVE MODE");
    expect(client.statements[4].params).toEqual([
      2,
      PLAN.digest,
      "applier@example.com",
      "upgrade",
      PLAN.subject,
      "2026-12-15T00:10:00.000Z",
      PLAN.document,
    ]);
    expect(client.statements[5].params).toEqual([PLAN.id]);
  });

  test("applyProviderPlan refuses a missing plan, an expired plan and a moved base, rolls back and writes nothing", async () => {
    await provider.initialize();
    const cases: { reason: string; plan: unknown[]; highest: unknown; now: string }[] = [
      { reason: "plan-missing", plan: [], highest: 1, now: "2026-12-15T00:10:00.000Z" },
      { reason: "plan-expired", plan: [PLAN_ROW], highest: 1, now: PLAN.expiresAt },
      { reason: "base-moved", plan: [PLAN_ROW], highest: "2", now: "2026-12-15T00:10:00.000Z" },
    ];
    for (const each of cases) {
      const client = scriptedClient((sql) => {
        if (sql.includes("FROM provider_set_plans")) return { rows: each.plan };
        if (sql.includes("MAX(version)")) return { rows: [{ version: each.highest }] };
        return {};
      });
      // oxlint-disable-next-line no-await-in-loop -- one scripted client at a time.
      await expect(
        provider.applyProviderPlan({ id: PLAN.id, author: "a@example.com", now: each.now }),
      ).rejects.toMatchObject({
        name: "ProviderSetConflict",
        reason: each.reason,
      });
      expect(client.sql().at(-1)).toBe("ROLLBACK");
      expect(client.sql().some((sql) => sql.startsWith("INSERT") || sql.startsWith("DELETE"))).toBe(false);
    }
  });

  const SAVE: import("@/lib/storage/types").ProviderSetSave = {
    baseVersion: 1,
    document: '{"schema":"libredb.provider-set/2"}',
    digest: "c".repeat(64),
    author: "saver@example.com",
    action: "choose",
    subject: "7 of 95 engines",
    now: "2026-12-15T00:10:00.000Z",
  };

  test("saveProviderSet bounds its wait, takes the versions table, and only then reads the highest version and appends", async () => {
    await provider.initialize();
    const client = scriptedClient((sql) => (sql.includes("MAX(version)") ? { rows: [{ version: "1" }] } : {}));
    expect(await provider.saveProviderSet(SAVE)).toEqual({
      version: 2,
      digest: SAVE.digest,
      author: SAVE.author,
      action: "choose",
      subject: SAVE.subject,
      createdAt: SAVE.now,
      document: SAVE.document,
    });
    expect(heads(client.sql(), 2)).toEqual([
      "BEGIN",
      "SET LOCAL",
      "LOCK TABLE",
      "SELECT COALESCE(MAX(version),",
      "INSERT INTO",
      "COMMIT",
    ]);
    expect(client.statements[1].sql).toBe("SET LOCAL statement_timeout = 2000");
    expect(client.statements[2].sql).toBe("LOCK TABLE provider_set_versions IN EXCLUSIVE MODE");
    expect(client.statements[4].params).toEqual([
      2,
      SAVE.digest,
      SAVE.author,
      "choose",
      SAVE.subject,
      SAVE.now,
      SAVE.document,
    ]);
  });

  test("saveProviderSet on a version that is not the highest rolls back and writes nothing", async () => {
    await provider.initialize();
    const client = scriptedClient((sql) => (sql.includes("MAX(version)") ? { rows: [{ version: "2" }] } : {}));
    await expect(provider.saveProviderSet(SAVE)).rejects.toMatchObject({
      name: "ProviderSetConflict",
      reason: "base-moved",
    });
    expect(heads(client.sql(), 1)).toEqual(["BEGIN", "SET", "LOCK", "SELECT", "ROLLBACK"]);
  });

  test("readProviderSetHistory reads the newest rows with their documents, each by itself", async () => {
    await provider.initialize();
    mockQuery.mockClear();
    mockQuery.mockResolvedValueOnce({ rows: [{ ...SET_ROW, version: "3", action: "pin" }, SET_ROW] });
    const history = await provider.readProviderSetHistory(2);
    expect(history.map((each) => [each.version, "row" in each ? each.row.document : each.unreadable])).toEqual([
      [3, 'provider_set_versions row 3 has action "pin", which this version does not know'],
      [2, SET_ROW.document],
    ]);
    expect((mockQuery.mock.calls as unknown as [string, unknown[]][])[0]).toEqual([
      expect.stringContaining("FROM provider_set_versions ORDER BY version DESC LIMIT $1"),
      [2],
    ]);
  });

  test("a replica row is upserted and pruned by last seen, each given up after 2 seconds, and listed by name", async () => {
    await provider.initialize();
    mockQuery.mockClear();
    const row: import("@/lib/storage/types").StoredReplica = {
      replica: "studio-0",
      runningVersion: 2,
      runningDigest: "c".repeat(64),
      state: "install-failed",
      detail: "[]",
      bootedAt: "2026-12-15T00:00:00.000Z",
      seenAt: "2026-12-15T00:01:00.000Z",
    };
    await provider.reportReplica(row);
    mockQuery.mockResolvedValueOnce({
      rows: [
        {
          replica: "studio-0",
          running_version: "2",
          running_digest: row.runningDigest,
          state: row.state,
          detail: "[]",
          booted_at: row.bootedAt,
          seen_at: row.seenAt,
        },
        {
          replica: "studio-1",
          running_version: null,
          running_digest: null,
          state: "serving",
          detail: null,
          booted_at: row.bootedAt,
          seen_at: row.seenAt,
        },
      ],
    });
    expect(await provider.listReplicas()).toEqual([
      row,
      {
        replica: "studio-1",
        runningVersion: null,
        runningDigest: null,
        state: "serving",
        detail: null,
        bootedAt: row.bootedAt,
        seenAt: row.seenAt,
      },
    ]);
    mockQuery.mockResolvedValueOnce({ rows: [], rowCount: 3 });
    expect(await provider.pruneReplicas("2026-12-14T00:00:00.000Z")).toBe(3);
    mockQuery.mockResolvedValueOnce({ rows: [], rowCount: null });
    expect(await provider.pruneReplicas("2026-12-14T00:00:00.000Z")).toBe(0);
    const [[upsert], [list], [prune]] = mockQuery.mock.calls as unknown as unknown[][];
    expect(upsert).toEqual({
      text: expect.stringContaining("ON CONFLICT (replica) DO UPDATE SET"),
      values: ["studio-0", 2, row.runningDigest, "install-failed", "[]", row.bootedAt, row.seenAt],
      query_timeout: 2000,
    });
    expect(list).toContain("ORDER BY replica");
    expect(prune).toEqual({
      text: "DELETE FROM provider_replicas WHERE seen_at < $1",
      values: ["2026-12-14T00:00:00.000Z"],
      query_timeout: 2000,
    });
  });

  /** A settings read as the pool gets it: a query with a time limit of its own. */
  interface SettingsRead {
    text: string;
    query_timeout: number;
  }

  test("initialize creates the two settings tables in the same statement as the others", async () => {
    await provider.initialize();
    for (const table of ["settings_versions", "settings_secrets"]) {
      expect(tableDdl()).toContain(`CREATE TABLE IF NOT EXISTS ${table} (`);
    }
  });

  test("the settings and the store's role are read under a limit of 2 seconds, here and on the server", async () => {
    await provider.initialize();
    mockQuery.mockClear();
    const answer = (rows: unknown[]) => [{ rows: [] }, { rows }] as never;
    const version = { version: "2", document: "d", signature: "s" };
    mockQuery.mockResolvedValueOnce(answer([{ ...version, sealed: '{ "A_NAME" : "one", "B_NAME" : "two" }' }]));
    expect(await provider.readNewestSettings()).toEqual({
      newest: { ...version, version: 2 },
      sealed: { A_NAME: "one", B_NAME: "two" },
    });
    mockQuery.mockResolvedValueOnce(answer([{ version: null, document: null, signature: null, sealed: "{}" }]));
    expect(await provider.readNewestSettings()).toEqual({ newest: null, sealed: {} });
    mockQuery.mockResolvedValueOnce(answer([version]));
    expect(await provider.listSettingsVersions(20)).toEqual([{ ...version, version: 2 }]);
    mockQuery.mockResolvedValueOnce(answer([version]));
    expect(await provider.readSettingsVersion(2)).toEqual({ ...version, version: 2 });
    mockQuery.mockResolvedValueOnce(answer([]));
    expect(await provider.readSettingsVersion(3)).toBeNull();
    mockQuery.mockResolvedValueOnce(answer([{ rolsuper: true }]));
    expect(await provider.storeRoleIsSuperuser()).toBe(true);

    const reads = (mockQuery.mock.calls as unknown as [SettingsRead][]).map(([read]) => read);
    expect(reads.map((read) => read.query_timeout)).toEqual([2000, 2000, 2000, 2000, 2000, 2000]);
    expect(reads.every((read) => read.text.startsWith("SET LOCAL statement_timeout = 2000; SELECT "))).toBe(true);
    expect(reads[0].text).toContain("FROM settings_versions WHERE version > 0 ORDER BY version DESC LIMIT 1");
    expect(reads[2].text).toEndWith("FROM settings_versions WHERE version > 0 ORDER BY version DESC LIMIT 20");
    expect(reads[3].text).toEndWith("FROM settings_versions WHERE version = 2");
    expect(reads[5].text).toContain("rolname IN (current_user, session_user)");
  });

  test("a limit or a version that is no whole number in range is refused before anything is sent", async () => {
    await provider.initialize();
    mockQuery.mockClear();
    for (const number of [0, 1.5, HIGHEST_SETTINGS_VERSION + 1, "1; SELECT 2" as unknown as number]) {
      // oxlint-disable-next-line no-await-in-loop -- one refusal at a time.
      await expect(provider.listSettingsVersions(number)).rejects.toThrow(RangeError);
      // oxlint-disable-next-line no-await-in-loop -- one refusal at a time.
      await expect(provider.readSettingsVersion(number)).rejects.toThrow(RangeError);
    }
    expect(mockQuery).not.toHaveBeenCalled();
  });

  test("saveSettings locks the versions table, compares the base, and writes the version and the sealed rows in one transaction", async () => {
    await provider.initialize();
    const client = scriptedClient((sql) => (sql.includes("MAX(version)") ? { rows: [{ version: "1" }] } : {}));
    const seal = { A_NAME: "one", B_NAME: "two" };
    await provider.saveSettings({ base: 1, document: "d", signature: "s", seal, remove: ["C_NAME"] });
    expect(heads(client.sql())).toEqual([
      "BEGIN",
      "SET LOCAL statement_timeout",
      "LOCK TABLE settings_versions",
      "SELECT COALESCE(MAX(version), 0)",
      "INSERT INTO settings_versions",
      "INSERT INTO settings_secrets",
      "DELETE FROM settings_secrets",
      "COMMIT",
    ]);
    // Before the lock, so that the wait for it is bounded too.
    expect(client.statements[1].sql).toBe("SET LOCAL statement_timeout = 2000");
    expect(client.statements[2].sql).toBe("LOCK TABLE settings_versions IN EXCLUSIVE MODE");
    expect(client.statements.slice(4, 7).map((statement) => statement.params)).toEqual([
      [2, "d", "s"],
      [
        ["A_NAME", "B_NAME"],
        ["one", "two"],
      ],
      [["C_NAME"]],
    ]);
    expect(client.statements[6].sql).toBe("DELETE FROM settings_secrets WHERE name = ANY($1::text[])");

    const others = scriptedClient((sql) => (sql.includes("MAX(version)") ? { rows: [{ version: "2" }] } : {}));
    await provider.saveSettings({ base: 2, document: "d", signature: "s", seal, remove: { allBut: ["A_NAME"] } });
    expect(others.statements[6]).toMatchObject({
      sql: "DELETE FROM settings_secrets WHERE name <> ALL($1::text[])",
      params: [["A_NAME"]],
    });
  });

  test("saveSettings on another base rolls back and writes nothing, and one with no version after it sends nothing", async () => {
    await provider.initialize();
    const save = { document: "d", signature: "s", seal: { A_NAME: "one" }, remove: ["B_NAME"] };
    const client = scriptedClient((sql) => (sql.includes("MAX(version)") ? { rows: [{ version: 2 }] } : {}));
    await expect(provider.saveSettings({ ...save, base: 1 })).rejects.toMatchObject({
      name: "SettingsConflict",
      version: 2,
    });
    expect(client.sql().at(-1)).toBe("ROLLBACK");
    expect(client.sql().some((sql) => sql.startsWith("INSERT") || sql.startsWith("DELETE"))).toBe(false);

    const unused = scriptedClient();
    await expect(provider.saveSettings({ ...save, base: HIGHEST_SETTINGS_VERSION })).rejects.toThrow(RangeError);
    expect(unused.sql()).toEqual([]);
  });

  test("listConnectionEngines reads every connections row by owner and hands back owner, id, name and type only", async () => {
    await provider.initialize();
    mockQuery.mockClear();
    mockQuery.mockResolvedValueOnce({
      rows: [
        {
          user_id: "ada@example.com",
          data: JSON.stringify([{ id: "c1", name: "Orders", type: "postgres", password: "canary" }]),
        },
        { user_id: "bob@example.com", data: "{" },
      ],
    });
    expect(await provider.listConnectionEngines()).toEqual({
      connections: [{ owner: "ada@example.com", id: "c1", name: "Orders", type: "postgres" }],
      unreadable: [{ owner: "bob@example.com", reason: "not-json" }],
    });
    expect((mockQuery.mock.calls as unknown as [string][])[0][0]).toBe(
      "SELECT user_id, data FROM user_storage WHERE collection = 'connections' ORDER BY user_id",
    );
  });

  // ── STORAGE_POSTGRES_SCHEMA ──────────────────────────────────────────────────

  // ── Owner claims ─────────────────────────────────────────────────────────────
  // The driver mechanics only: tests/live/owner-claim-store-postgres.ts runs the contract, concurrent moves included,
  // against a real PostgreSQL.

  const OFFER: OwnerClaimOffer = {
    legacyKey: "chef@example.test",
    issuer: "https://idp.example.test",
    subject: "s1",
    displayName: "Chef",
    evidence: "email",
    offeredAt: "2026-12-16T00:00:00.000Z",
  };
  const MOVE: OwnerRowsMove = {
    legacyKey: OFFER.legacyKey,
    subject: OFFER.subject,
    decidedAt: "2026-12-16T00:10:00.000Z",
    decidedBy: "admin@example.test",
    onlyUncontested: false,
    omitUnreadable: false,
  };
  const PENDING: StoredOwnerClaim = {
    ...OFFER,
    state: "pending",
    blockedReason: null,
    decidedAt: null,
    decidedBy: null,
  };
  const CLAIM_ROW = {
    legacy_key: OFFER.legacyKey,
    issuer: OFFER.issuer,
    subject: OFFER.subject,
    display_name: OFFER.displayName,
    evidence: OFFER.evidence,
    state: "pending",
    blocked_reason: null,
    offered_at: OFFER.offeredAt,
    decided_at: null,
    decided_by: null,
  };
  const CLAIMS_LOCK = "LOCK TABLE storage_owner_claims IN EXCLUSIVE MODE";

  /** Answers a claim write of OFFER's claim: the claim is pending, its key has two rows and its subject none. */
  function ownerReplies(sql: string, params: unknown[] = []): Reply {
    if (sql.includes("SELECT legacy_key")) return { rows: [CLAIM_ROW] };
    if (sql.startsWith("SELECT collection, data")) {
      return {
        rows: [
          { collection: "connections", data: "[1]" },
          { collection: "history", data: "[]" },
        ],
      };
    }
    if (sql.startsWith("SELECT 1 FROM user_storage") && params[0] === OFFER.legacyKey) return { rows: [{}] };
    return {};
  }

  test("owner keys and claims are read through the pool, in order, with the write time of a key as ISO text", async () => {
    await provider.initialize();
    mockQuery.mockClear();
    mockQuery.mockResolvedValueOnce({
      rows: [
        { user_id: "chef", collection: "connections", updated_at: new Date("2026-12-02T00:00:00.000Z") },
        { user_id: "chef", collection: "history", updated_at: new Date("2026-12-01T00:00:00.000Z") },
      ],
    });
    expect(await provider.listOwnerKeys()).toEqual([
      { key: "chef", collections: ["connections", "history"], updatedAt: "2026-12-02T00:00:00.000Z" },
    ]);
    mockQuery.mockResolvedValueOnce({ rows: [CLAIM_ROW] });
    expect(await provider.listOwnerClaims()).toEqual([PENDING]);
    mockQuery.mockResolvedValueOnce({ rows: [CLAIM_ROW] });
    expect(await provider.readOwnerClaims("s1")).toEqual([PENDING]);
    const calls = mockQuery.mock.calls as unknown as [string, unknown[]?][];
    expect(calls[0][0]).toContain("FROM user_storage ORDER BY user_id, collection");
    expect(calls[1][0]).toContain("FROM storage_owner_claims ORDER BY legacy_key, offered_at, subject");
    expect(calls[2]).toEqual([expect.stringContaining("WHERE subject = $1 ORDER BY"), ["s1"]]);
  });

  test("recordOwnerClaims holds the claims, then records each offer whose key has rows, refused when the key moved away", async () => {
    await provider.initialize();
    for (const moved of [false, true]) {
      const client = scriptedClient((sql, params) =>
        sql.startsWith("SELECT 1 FROM storage_owner_claims") && moved ? { rows: [{}] } : ownerReplies(sql, params),
      );
      // oxlint-disable-next-line no-await-in-loop -- one scripted client at a time.
      await provider.recordOwnerClaims([{ ...OFFER, legacyKey: "absent" }, OFFER]);
      expect(heads(client.sql(), 4)).toEqual([
        "BEGIN",
        "LOCK TABLE storage_owner_claims IN",
        "SELECT 1 FROM user_storage",
        "SELECT 1 FROM user_storage",
        "SELECT 1 FROM user_storage",
        "SELECT 1 FROM storage_owner_claims",
        "INSERT INTO storage_owner_claims AS",
        "COMMIT",
      ]);
      // The second and third questions are the offer's: its earlier key has rows, and its subject none of its own.
      expect(client.statements.slice(2, 5).map(({ params }) => params)).toEqual([
        ["absent"],
        [OFFER.legacyKey],
        ["sub:s1"],
      ]);
      expect(client.statements[6].sql).toContain("WHERE claim.state IN ('pending', 'blocked')");
      expect(client.statements[6].params).toEqual([
        OFFER.legacyKey,
        OFFER.issuer,
        OFFER.subject,
        OFFER.displayName,
        OFFER.evidence,
        moved ? "refused" : "pending",
        null,
        OFFER.offeredAt,
        moved ? OFFER.offeredAt : null,
        null,
      ]);
    }
  });

  test("recordOwnerClaims records nothing for a subject that has rows, and hasOwnerRows asks the pool", async () => {
    await provider.initialize();
    const client = scriptedClient((sql) => (sql.startsWith("SELECT 1 FROM user_storage") ? { rows: [{}] } : {}));
    await provider.recordOwnerClaims([OFFER]);
    expect(client.sql().some((sql) => sql.startsWith("INSERT"))).toBe(false);
    mockQuery.mockClear();
    mockQuery.mockResolvedValueOnce({ rows: [{}] });
    expect([await provider.hasOwnerRows("sub:s1"), await provider.hasOwnerRows("sub:s2")]).toEqual([true, false]);
    expect(mockQuery.mock.calls.map((call) => (call as unknown[])[1])).toEqual([["sub:s1"], ["sub:s2"]]);
  });

  test("moveResealedOwnerRows holds the claims, then the key's rows, and moves exactly the rows it holds", async () => {
    await provider.initialize();
    const client = scriptedClient(ownerReplies);
    const moved = await provider.moveResealedOwnerRows(MOVE, (stored) => ({ kind: "resealed", data: `${stored}!` }));
    const decision = { decidedAt: MOVE.decidedAt, decidedBy: MOVE.decidedBy };
    expect(moved).toEqual({ ...PENDING, state: "moved", ...decision });
    expect(client.statements.map(({ sql, params }) => [sql.replace(/\s+/g, " "), params])).toEqual([
      ["BEGIN", []],
      [CLAIMS_LOCK, []],
      [expect.stringContaining("WHERE legacy_key = $1 OR subject = $2"), [MOVE.legacyKey, "s1"]],
      ["SELECT collection, data FROM user_storage WHERE user_id = $1 ORDER BY collection FOR UPDATE", [MOVE.legacyKey]],
      ["SELECT 1 FROM user_storage WHERE user_id = $1 LIMIT 1", ["sub:s1"]],
      ["UPDATE user_storage SET data = $1 WHERE user_id = $2 AND collection = 'connections'", ["[1]!", MOVE.legacyKey]],
      [
        "UPDATE user_storage SET user_id = $1 WHERE user_id = $2 AND collection = ANY($3::text[])",
        ["sub:s1", MOVE.legacyKey, ["connections", "history"]],
      ],
      [
        expect.stringContaining("WHERE legacy_key = $3 AND subject <> $4 AND state IN ('pending', 'blocked')"),
        [MOVE.decidedAt, MOVE.decidedBy, MOVE.legacyKey, "s1"],
      ],
      [
        expect.stringContaining("UPDATE storage_owner_claims SET state = $1"),
        ["moved", null, MOVE.decidedAt, MOVE.decidedBy, MOVE.legacyKey, "s1"],
      ],
      ["COMMIT", []],
    ]);
  });

  test("a key with no connections row moves without a re-seal", async () => {
    await provider.initialize();
    const client = scriptedClient((sql, params) =>
      sql.startsWith("SELECT collection, data")
        ? { rows: [{ collection: "history", data: "[]" }] }
        : ownerReplies(sql, params),
    );
    const reseal = mock(() => ({ kind: "blocked" as const, reason: "never asked" }));
    expect((await provider.moveResealedOwnerRows(MOVE, reseal)).state).toBe("moved");
    expect(reseal).not.toHaveBeenCalled();
    expect(client.sql().some((sql) => sql.includes("SET data"))).toBe(false);
  });

  test("a re-seal that answers blocked commits the claim's reason and touches no row", async () => {
    await provider.initialize();
    const client = scriptedClient(ownerReplies);
    const blocked = await provider.moveResealedOwnerRows(MOVE, () => ({ kind: "blocked", reason: "c1 password" }));
    expect(blocked).toEqual({ ...PENDING, state: "blocked", blockedReason: "c1 password" });
    expect(client.sql().some((sql) => sql.startsWith("UPDATE user_storage"))).toBe(false);
    expect(client.statements.at(-2)?.params).toEqual(["blocked", "c1 password", null, null, MOVE.legacyKey, "s1"]);
    expect(client.sql().at(-1)).toBe("COMMIT");
  });

  test("a move the store's rows forbid, and one whose re-seal or last statement fails, rolls back", async () => {
    await provider.initialize();
    const failure = new Error("statement refused");
    const cases: [(sql: string, params: unknown[]) => Reply | undefined, () => never, unknown][] = [
      [(sql) => (sql.startsWith("SELECT collection, data") ? { rows: [] } : undefined), unasked, "key-empty"],
      [
        (sql) => (sql.startsWith("SELECT 1 FROM user_storage") ? { rows: [{}] } : undefined),
        unasked,
        "subject-has-rows",
      ],
      [() => undefined, unasked, failure],
      [(sql) => (sql.includes("SET user_id") ? failure : undefined), resealed, failure],
    ];
    function unasked(): never {
      throw failure;
    }
    function resealed(): never {
      return { kind: "resealed", data: "[]" } as never;
    }
    for (const [reply, reseal, expected] of cases) {
      const client = scriptedClient((sql, params) => reply(sql, params) ?? ownerReplies(sql, params));
      // oxlint-disable-next-line no-await-in-loop -- one scripted client at a time.
      const error = await provider.moveResealedOwnerRows(MOVE, reseal).then(
        () => null,
        (thrown: unknown) => thrown,
      );
      expect(error instanceof OwnerClaimConflict ? error.reason : error).toBe(expected as never);
      expect(client.sql().at(-1)).toBe("ROLLBACK");
    }
  });

  test("refuseOwnerClaim decides a pending claim under the claims lock, and refuses a missing one", async () => {
    await provider.initialize();
    const refusal = { legacyKey: OFFER.legacyKey, subject: "s1", decidedAt: MOVE.decidedAt, decidedBy: "admin" };
    const client = scriptedClient(ownerReplies);
    const decided = { decidedAt: MOVE.decidedAt, decidedBy: "admin" };
    expect(await provider.refuseOwnerClaim(refusal)).toEqual({ ...PENDING, state: "refused", ...decided });
    expect(client.sql()[1]).toBe(CLAIMS_LOCK);
    const none = scriptedClient();
    await expect(provider.refuseOwnerClaim(refusal)).rejects.toThrow("claim-missing");
    expect(none.sql().at(-1)).toBe("ROLLBACK");
  });

  test("deleteOwnerRows counts the rows it deletes, and deletes none while a claim on the key waits", async () => {
    await provider.initialize();
    const counts: (number | null)[] = [2, null];
    for (const rowCount of counts) {
      const client = scriptedClient((sql) => (sql.startsWith("DELETE") ? { rowCount } : {}));
      // oxlint-disable-next-line no-await-in-loop -- one scripted client at a time.
      expect(await provider.deleteOwnerRows("chef")).toBe(rowCount ?? 0);
      expect(client.statements[3]).toEqual({ sql: "DELETE FROM user_storage WHERE user_id = $1", params: ["chef"] });
    }
    const waiting = scriptedClient((sql) =>
      sql.startsWith("SELECT 1 FROM storage_owner_claims") ? { rows: [{}] } : {},
    );
    await expect(provider.deleteOwnerRows("chef")).rejects.toThrow("claim-open");
    expect(waiting.sql().some((sql) => sql.startsWith("DELETE"))).toBe(false);
  });

  const STORAGE_TABLES = [
    "storage_meta",
    "user_storage",
    "accounts",
    "passkey_users",
    "passkey_credentials",
    "passkey_spent_challenges",
    "provider_set_versions",
    "provider_set_plans",
    "provider_replicas",
    "storage_owner_claims",
    "settings_versions",
    "settings_secrets",
  ];

  /** Run `body` with STORAGE_POSTGRES_SCHEMA set, then restore the variable and the pool's default reply. */
  async function withStorageSchema(value: string, body: () => Promise<void>): Promise<void> {
    const original = process.env.STORAGE_POSTGRES_SCHEMA;
    process.env.STORAGE_POSTGRES_SCHEMA = value;
    try {
      await body();
    } finally {
      if (original === undefined) delete process.env.STORAGE_POSTGRES_SCHEMA;
      else process.env.STORAGE_POSTGRES_SCHEMA = original;
      mockQuery.mockImplementation(async () => ({ rows: [] }));
    }
  }

  test("with STORAGE_POSTGRES_SCHEMA=studio every statement the pool receives qualifies user_storage, accounts and the passkey tables with the studio schema", async () => {
    await withStorageSchema("studio", async () => {
      const qualifiedIndexes = [
        '"studio".passkey_credentials_account',
        '"studio".passkey_spent_challenges_expiry',
        '"studio".storage_owner_claims_moved_key',
        '"studio".storage_owner_claims_moved_subject',
      ];
      mockQuery.mockImplementation(async (sent: string | SettingsRead) => {
        if (typeof sent !== "string")
          return [{ rows: [] }, { rows: [{ version: null, sealed: "{}", rolsuper: false }] }];
        const sql = sent;
        if (sql.includes("pg_namespace")) return { rows: [{ role: "libredb_studio", present: true }] };
        // A fresh schema: every index is missing, so initialize() creates them.
        if (sql.includes("to_regclass(index_name) IS NULL")) {
          return { rows: qualifiedIndexes.map((index_name) => ({ index_name })) };
        }
        return { rows: [], rowCount: 1 };
      });
      const qualified = new PostgresStorageProvider("postgresql://localhost:5432/test");
      await qualified.initialize();
      const client = scriptedClient((sql) => {
        if (sql.includes("COUNT(*)")) return { rows: [{ n: "1" }] };
        if (sql.includes("SELECT user_handle")) return { rows: [{ user_handle: "handle" }] };
        if (sql.includes("FOR SHARE")) return { rows: [{ role: "user", disabled: 0, session_version: 3 }] };
        if (sql.includes("FOR UPDATE") && sql.includes("session_version")) return { rows: [{ session_version: 3 }] };
        if (sql.includes('FROM "studio".provider_set_plans')) return { rows: [PLAN_ROW] };
        if (sql.includes("MAX(version)")) return { rows: [{ version: 1 }] };
        return ownerReplies(sql);
      });
      await qualified.getAllData(ACCOUNT.email);
      await qualified.getCollection(ACCOUNT.email, "connections");
      await qualified.setCollection(ACCOUNT.email, "connections", []);
      await qualified.mergeOverStoredConnections(ACCOUNT.email, () => []);
      await qualified.listAccounts();
      await qualified.getAccount(ACCOUNT.email);
      await qualified.insertAccount(ACCOUNT);
      await qualified.updateAccount(ACCOUNT, {
        expected: { sessionVersion: 3, updatedAt: ACCOUNT.updatedAt },
        clearPasskeys: true,
        keepEnabledAdmin: true,
      });
      await qualified.deleteAccount(ACCOUNT.email);
      await qualified.listPasskeys(ACCOUNT.email);
      await qualified.countPasskeys();
      await qualified.getPasskeyUserHandle(ACCOUNT.email);
      await qualified.findPasskey("cred");
      await qualified.insertPasskey(registration());
      await qualified.recordPasskeySignIn({
        id: PASSKEY.id,
        email: ACCOUNT.email,
        expectedSessionVersion: 3,
        expectedRole: "user",
        signCount: 5,
        backupState: false,
        usedAt: "2026-09-28T00:05:00.000Z",
        challenge: CHALLENGE,
        purgeSpentBefore: PURGE_BEFORE,
      });
      await qualified.renamePasskey(ACCOUNT.email, PASSKEY.id, "Laptop");
      await qualified.readEnvelopeState();
      await qualified.readDesiredProviderSet();
      await qualified.listProviderSetVersions();
      await qualified.readProviderSetVersion(1);
      await qualified.writeProviderPlan(PLAN, PLAN.createdAt);
      await qualified.readProviderPlan(PLAN.id);
      await qualified.applyProviderPlan({ id: PLAN.id, author: "a@example.com", now: PLAN.createdAt });
      await qualified.saveProviderSet(SAVE);
      await qualified.readProviderSetHistory(21);
      await qualified.reportReplica({
        replica: "studio-0",
        runningVersion: null,
        runningDigest: null,
        state: "serving",
        detail: null,
        bootedAt: PLAN.createdAt,
        seenAt: PLAN.createdAt,
      });
      await qualified.listReplicas();
      await qualified.pruneReplicas(PLAN.createdAt);
      await qualified.listConnectionEngines();
      await qualified.storeRoleIsSuperuser();
      await qualified.readNewestSettings();
      await qualified.listSettingsVersions(20);
      await qualified.readSettingsVersion(1);
      await qualified.saveSettings({ base: 1, document: "d", signature: "s", seal: {}, remove: [] });
      await qualified.listOwnerKeys();
      await qualified.hasOwnerRows("sub:s1");
      await qualified.listOwnerClaims();
      await qualified.readOwnerClaims(OFFER.subject);
      await qualified.recordOwnerClaims([OFFER]);
      await qualified.moveResealedOwnerRows(MOVE, (data) => ({ kind: "resealed", data }));
      await qualified.refuseOwnerClaim({ ...MOVE, decidedBy: "admin" });
      await qualified.deleteOwnerRows("sous");
      expect(
        await qualified.rewriteStoredCredentials(
          { connections: () => null, factors: () => null, beforeRetire: () => {} },
          "pre-reseal-x",
        ),
      ).toEqual({
        kind: "rewritten",
        backup: STORAGE_TABLES.map((table) => `"studio".${table}_pre_reseal_x`).join(", "),
      });
      await qualified.deletePasskey({
        email: ACCOUNT.email,
        id: PASSKEY.id,
        expectedSessionVersion: 3,
        nextSessionVersion: 4,
        updatedAt: "2026-09-28T00:05:00.000Z",
      });
      await qualified.close();

      const poolCalls = mockQuery.mock.calls as unknown[][];
      const poolTexts = poolCalls.map(([sent]) => (typeof sent === "string" ? sent : (sent as SettingsRead).text));
      const statements = [...poolTexts, ...client.sql()];
      const unqualified = new RegExp(`(^|[^.\\w])(${STORAGE_TABLES.join("|")})\\b`);
      expect(statements.filter((sql) => unqualified.test(sql))).toEqual([]);
      const text = statements.join("\n");
      for (const table of STORAGE_TABLES) {
        expect(text).toContain(`CREATE TABLE IF NOT EXISTS "studio".${table}`);
      }
      expect(text).toContain('REFERENCES "studio".accounts(email) ON DELETE CASCADE');
      expect(text).toContain('REFERENCES "studio".passkey_users(account_email) ON DELETE CASCADE');
      expect(text).toContain('JOIN "studio".passkey_users u ON u.account_email = c.account_email');
      // The schema check runs first, then the tables, then the index lookup on qualified names.
      expect(poolCalls[0]).toEqual([
        "SELECT quote_ident(current_user) AS role, EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = $1) AS present",
        ["studio"],
      ]);
      const presence = poolCalls.find((call) => String(call[0]).includes("to_regclass(table_name) IS NOT NULL"))!;
      expect(presence[1]).toEqual([STORAGE_TABLES.map((table) => `"studio".${table}`)]);
      const lookup = poolCalls.findIndex((call) => String(call[0]).includes("to_regclass(index_name) IS NULL"));
      expect(poolCalls[lookup][1]).toEqual([qualifiedIndexes]);
      expect(poolCalls.slice(lookup + 1, lookup + 5).map((call) => call[0])).toEqual([
        'CREATE INDEX IF NOT EXISTS passkey_credentials_account ON "studio".passkey_credentials (account_email)',
        'CREATE INDEX IF NOT EXISTS passkey_spent_challenges_expiry ON "studio".passkey_spent_challenges (expires_at)',
        `CREATE UNIQUE INDEX IF NOT EXISTS storage_owner_claims_moved_key ON "studio".storage_owner_claims (legacy_key) WHERE state = 'moved'`,
        `CREATE UNIQUE INDEX IF NOT EXISTS storage_owner_claims_moved_subject ON "studio".storage_owner_claims (subject) WHERE state = 'moved'`,
      ]);
    });
  });

  test("a missing schema fails initialize() with the CREATE SCHEMA hint and runs no CREATE TABLE", async () => {
    await withStorageSchema("studio", async () => {
      const errorSpy = spyOn(logger, "error").mockImplementation(() => {});
      try {
        mockQuery.mockResolvedValueOnce({ rows: [{ role: "libredb_studio", present: false }] });
        const missing = new PostgresStorageProvider("postgresql://localhost:5432/test");
        await expect(missing.initialize()).rejects.toThrow(
          "schema studio does not exist: create it with CREATE SCHEMA studio AUTHORIZATION libredb_studio",
        );
        await missing.close();
        const statements = (mockQuery.mock.calls as unknown[][]).map((call) => call[0] as string);
        expect(statements).toHaveLength(1);
        expect(statements.some((sql) => sql.includes("CREATE TABLE"))).toBe(false);
      } finally {
        errorSpy.mockRestore();
      }
    });
  });

  test("an invalid STORAGE_POSTGRES_SCHEMA refuses to construct the provider", async () => {
    await withStorageSchema("Studio", async () => {
      expect(() => new PostgresStorageProvider("postgresql://localhost:5432/test")).toThrow(
        'STORAGE_POSTGRES_SCHEMA must be a lowercase PostgreSQL schema name matching ^[a-z_][a-z0-9_]{0,62}$, got "Studio"',
      );
    });
  });
});
