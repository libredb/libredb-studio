import { describe, test, expect, beforeEach, afterEach, mock } from "bun:test";
import type { ServerStorageProvider } from "@/lib/storage/types";

// ── Mock better-sqlite3 ─────────────────────────────────────────────────────

/* eslint-disable @typescript-eslint/no-explicit-any */
const emptyStatement = (): any => ({
  all: mock((): any[] => []),
  get: mock((): any => undefined),
  run: mock((..._args: any[]) => {}),
});
const mockPrepare = mock(emptyStatement);
const mockExec = mock((..._args: any[]) => {});
// The foreign-key read-back answers 1 unless a case says the engine refused to enable them.
let foreignKeysReadBack = 1;
const mockPragma = mock((...args: any[]): any =>
  args[0] === "foreign_keys" && args[1]?.simple === true ? foreignKeysReadBack : undefined,
);
const mockClose = mock(() => {});

const mockDbInstance = {
  prepare: mockPrepare,
  exec: mockExec,
  pragma: mockPragma,
  close: mockClose,
  transaction: transactionMock(),
};

/** better-sqlite3's transaction(fn): a function that runs fn, with `.immediate` for BEGIN IMMEDIATE. */
function transactionMock() {
  return mock((fn: () => void) => Object.assign(() => fn(), { immediate: () => fn() }));
}

// When set, the mocked better-sqlite3 constructor throws this error - used to
// exercise the Node-ABI-mismatch guard in initialize().
let constructorError: Error | null = null;

mock.module("better-sqlite3", () => ({
  default: mock(() => {
    if (constructorError) throw constructorError;
    return mockDbInstance;
  }),
}));

// Mock fs and path for directory creation
mock.module("fs", () => ({
  existsSync: mock(() => true),
  mkdirSync: mock(() => {}),
}));

mock.module("path", () => ({
  dirname: mock((p: string) => p.replace(/\/[^/]*$/, "")),
}));
/* eslint-enable @typescript-eslint/no-explicit-any */

import { SQLiteStorageProvider } from "@/lib/storage/providers/sqlite";

describe("SQLiteStorageProvider", () => {
  let provider: ServerStorageProvider;

  beforeEach(() => {
    mockPrepare.mockClear();
    mockExec.mockClear();
    mockPragma.mockClear();
    mockClose.mockClear();
    // Each case starts from statements that answer nothing, whatever replies the case before set.
    mockPrepare.mockImplementation(emptyStatement);
    mockDbInstance.transaction = transactionMock();
    provider = new SQLiteStorageProvider(":memory:");
  });

  afterEach(async () => {
    await provider.close();
  });

  test("initialize creates table and enables WAL", async () => {
    await provider.initialize();
    expect(mockPragma).toHaveBeenCalledWith("journal_mode = WAL");
    expect(mockPragma).toHaveBeenCalledWith("foreign_keys = ON");
    expect(mockExec).toHaveBeenCalledTimes(1);
    const sql = (mockExec.mock.calls as unknown[][])[0][0] as string;
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS user_storage");
    for (const table of ["passkey_users", "passkey_credentials", "passkey_spent_challenges"]) {
      expect(sql).toContain(`CREATE TABLE IF NOT EXISTS ${table}`);
    }
  });

  test("initialize creates storage_meta with the other tables", async () => {
    await provider.initialize();
    const sql = (mockExec.mock.calls as unknown[][])[0][0] as string;
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS storage_meta");
    expect(sql).toMatch(/storage_meta \(\s*key\s+TEXT PRIMARY KEY,\s*value\s+TEXT NOT NULL,/);
  });

  test("initialize refuses to start when foreign keys cannot be enabled", async () => {
    foreignKeysReadBack = 0;
    try {
      await expect(provider.initialize()).rejects.toThrow(
        "SQLite storage cannot enforce foreign keys, which passkeys need to follow their account",
      );
      expect(mockExec).not.toHaveBeenCalled();
    } finally {
      foreignKeysReadBack = 1;
    }
  });

  test("getAllData returns parsed collections", async () => {
    // Opened first, so the replies set up below answer the call under test, not initialize.
    await provider.initialize();
    const mockRows = [
      { collection: "connections", data: JSON.stringify([{ id: "c1" }]) },
      { collection: "history", data: JSON.stringify([{ id: "h1" }]) },
    ];
    mockPrepare.mockReturnValue({
      all: mock(() => mockRows),
      get: mock(() => undefined),
      run: mock(() => {}),
    });

    const result = await provider.getAllData("admin@test.com");

    expect(result.connections as unknown).toEqual([{ id: "c1" }]);
    expect(result.history as unknown).toEqual([{ id: "h1" }]);
  });

  test("getCollection returns null when not found", async () => {
    // Opened first, so the replies set up below answer the call under test, not initialize.
    await provider.initialize();
    mockPrepare.mockReturnValue({
      all: mock(() => []),
      get: mock(() => undefined),
      run: mock(() => {}),
    });

    const result = await provider.getCollection("admin@test.com", "connections");
    expect(result).toBeNull();
  });

  test("getCollection returns parsed data", async () => {
    // Opened first, so the replies set up below answer the call under test, not initialize.
    await provider.initialize();
    const data = [{ id: "c1", name: "Test" }];
    mockPrepare.mockReturnValue({
      all: mock(() => []),
      get: mock(() => ({ data: JSON.stringify(data) })),
      run: mock(() => {}),
    });

    const result = await provider.getCollection("admin@test.com", "connections");
    expect(result as unknown).toEqual(data);
  });

  test("setCollection calls INSERT OR REPLACE", async () => {
    // Opened first, so the replies set up below answer the call under test, not initialize.
    await provider.initialize();
    const mockRun = mock((..._args: unknown[]) => {});
    mockPrepare.mockReturnValue({
      all: mock(() => []),
      get: mock(() => undefined),
      run: mockRun,
    });

    await provider.setCollection("admin@test.com", "connections", []);

    expect(mockRun).toHaveBeenCalled();
    const args = (mockRun.mock.calls as unknown[][])[0];
    expect(args[0]).toBe("admin@test.com");
    expect(args[1]).toBe("connections");
  });

  test("persists exactly JSON.stringify of what it was given, adding and hiding nothing", async () => {
    // Opened first, so the replies set up below answer the call under test, not initialize.
    await provider.initialize();
    // The credential-at-rest threat test asserts on what the DECORATOR hands a provider. That is
    // only a statement about the store if the provider is a faithful serializer, which is what
    // this pins: a provider that re-shaped, re-encoded or supplemented the value would break the
    // chain without any security test noticing.
    const run = mock((..._args: unknown[]) => {});
    mockPrepare.mockImplementation(() => ({ all: mock(() => []), get: mock(() => undefined), run }));
    const data = [{ id: "c1", name: "Prod", type: "postgres", password: "v1:aaa:bbb" }];

    await provider.setCollection("u@example.org", "connections", data as never);

    expect(run).toHaveBeenCalledWith("u@example.org", "connections", JSON.stringify(data));
  });

  test("isHealthy returns true when db works", async () => {
    // Opened first, so the replies set up below answer the call under test, not initialize.
    await provider.initialize();
    mockPrepare.mockReturnValue({
      all: mock(() => []),
      get: mock(() => ({ ok: 1 })),
      run: mock(() => {}),
    });

    expect(await provider.isHealthy()).toBe(true);
  });

  test("close calls db.close()", async () => {
    await provider.initialize();
    await provider.close();
    expect(mockClose).toHaveBeenCalledTimes(1);
  });

  test("mergeData uses transaction", async () => {
    // Opened first, so the replies set up below answer the call under test, not initialize.
    await provider.initialize();
    const mockRun = mock((..._args: unknown[]) => {});
    mockPrepare.mockReturnValue({
      all: mock(() => []),
      get: mock(() => undefined),
      run: mockRun,
    });

    const txFn = transactionMock();
    mockDbInstance.transaction = txFn;

    await provider.mergeData("admin@test.com", {
      connections: [
        { id: "c1", name: "DB", type: "postgres", host: "localhost", port: 5432, createdAt: new Date() },
      ] as import("@/lib/types").DatabaseConnection[],
      history: [
        {
          id: "h1",
          connectionId: "c1",
          query: "SELECT 1",
          executionTime: 10,
          status: "success",
          executedAt: new Date(),
        },
      ] as import("@/lib/types").QueryHistoryItem[],
    });

    // Transaction wrapper was called
    expect(txFn).toHaveBeenCalledTimes(1);
    // run was called for each provided collection
    expect(mockRun.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  test("mergeData only writes provided collections", async () => {
    // Opened first, so the replies set up below answer the call under test, not initialize.
    await provider.initialize();
    const mockRun = mock((..._args: unknown[]) => {});
    mockPrepare.mockReturnValue({
      all: mock(() => []),
      get: mock(() => undefined),
      run: mockRun,
    });
    mockDbInstance.transaction = transactionMock();

    await provider.mergeData("admin@test.com", {
      connections: [
        { id: "c1", name: "DB", type: "postgres", host: "localhost", port: 5432, createdAt: new Date() },
      ] as import("@/lib/types").DatabaseConnection[],
    });

    // Only connections was provided, so only 1 run call for data
    expect(mockRun).toHaveBeenCalledTimes(1);
    const args = (mockRun.mock.calls as unknown[][])[0];
    expect(args[1]).toBe("connections");
  });

  test("mergeOverStoredConnections reads the stored connections row and writes the list it gets in one IMMEDIATE transaction", async () => {
    // Opened first, so the replies set up below answer the call under test, not initialize.
    await provider.initialize();
    const storedText = JSON.stringify([{ id: "c1", name: "Stored" }]);
    const reads: unknown[][] = [];
    const mockRun = mock((..._args: unknown[]) => {});
    mockPrepare.mockImplementation((...args: unknown[]) => ({
      all: mock(() => []),
      get: mock((...params: unknown[]) => {
        reads.push([args[0], ...params]);
        return { data: storedText };
      }),
      run: mockRun,
    }));
    const immediate = mock(() => {});
    mockDbInstance.transaction = mock((fn: () => void) =>
      Object.assign(() => fn(), {
        immediate: () => {
          immediate();
          return fn();
        },
      }),
    );
    const written = [{ id: "c1", name: "Written" }] as unknown as import("@/lib/types").DatabaseConnection[];
    const seen: (string | null)[] = [];

    await (provider as SQLiteStorageProvider).mergeOverStoredConnections(
      "admin@test.com",
      { dismissed_seeds: ["seed-1"] },
      (stored) => {
        seen.push(stored);
        return written;
      },
    );

    expect(immediate).toHaveBeenCalledTimes(1);
    expect(seen).toEqual([storedText]);
    expect(reads).toHaveLength(1);
    expect(String(reads[0]?.[0])).toContain("SELECT data FROM user_storage");
    expect(reads[0]?.slice(1)).toEqual(["admin@test.com", "connections"]);
    const runs = (mockRun.mock.calls as unknown[][]).map((call) => [call[1], call[2]]);
    expect(runs).toEqual([
      ["connections", JSON.stringify(written)],
      ["dismissed_seeds", JSON.stringify(["seed-1"])],
    ]);
  });

  test("mergeOverStoredConnections hands null for no stored row, and writes nothing when the list throws", async () => {
    // Opened first, so the replies set up below answer the call under test, not initialize.
    await provider.initialize();
    const mockRun = mock((..._args: unknown[]) => {});
    mockPrepare.mockReturnValue({
      all: mock(() => []),
      get: mock(() => undefined),
      run: mockRun,
    });
    const refusal = new Error("refused");
    const seen: (string | null)[] = [];

    await expect(
      (provider as SQLiteStorageProvider).mergeOverStoredConnections("admin@test.com", { history: [] }, (stored) => {
        seen.push(stored);
        throw refusal;
      }),
    ).rejects.toBe(refusal);
    expect(seen).toEqual([null]);
    expect(mockRun).not.toHaveBeenCalled();
  });

  test("isHealthy returns false on error", async () => {
    // Opened first, so the replies set up below answer the call under test, not initialize.
    await provider.initialize();
    mockPrepare.mockReturnValue({
      all: mock(() => []),
      get: mock(() => {
        throw new Error("DB crashed");
      }),
      run: mock(() => {}),
    });

    expect(await provider.isHealthy()).toBe(false);
  });

  test("getCollection returns null for corrupted JSON", async () => {
    // Opened first, so the replies set up below answer the call under test, not initialize.
    await provider.initialize();
    mockPrepare.mockReturnValue({
      all: mock(() => []),
      get: mock(() => ({ data: "not-valid-json{{{" })),
      run: mock(() => {}),
    });

    const result = await provider.getCollection("admin@test.com", "connections");
    expect(result).toBeNull();
  });

  test("getAllData skips corrupted JSON rows", async () => {
    // Opened first, so the replies set up below answer the call under test, not initialize.
    await provider.initialize();
    mockPrepare.mockReturnValue({
      all: mock(() => [
        { collection: "connections", data: JSON.stringify([{ id: "c1" }]) },
        { collection: "history", data: "corrupted{{{" },
      ]),
      get: mock(() => undefined),
      run: mock(() => {}),
    });

    const result = await provider.getAllData("admin@test.com");
    expect(result.connections as unknown).toEqual([{ id: "c1" }]);
    expect(result.history).toBeUndefined();
  });

  test("close on uninitialized provider does not throw", async () => {
    const freshProvider = new SQLiteStorageProvider(":memory:");
    await expect(freshProvider.close()).resolves.toBeUndefined();
  });

  test("ensureDb throws when not initialized", async () => {
    const freshProvider = new SQLiteStorageProvider(":memory:");
    await expect(freshProvider.getAllData("test@test.com")).rejects.toThrow("not initialized");
  });

  describe("Node ABI mismatch guard", () => {
    afterEach(() => {
      constructorError = null;
    });

    // better-sqlite3 v13 is N-API, so a genuine ABI mismatch should no longer
    // be reachable through a normal install - this guard now covers a pinned
    // older better-sqlite3 or a half-copied node_modules. The mismatch is
    // reported in BOTH directions (an older runtime wants a lower
    // NODE_MODULE_VERSION, a newer one a higher), and the message has to be
    // true of both.
    test.each([
      [
        "an older runtime (wants NODE_MODULE_VERSION 127)",
        "The module 'better_sqlite3.node' was compiled against a different Node.js version using NODE_MODULE_VERSION 137. This version of Node.js requires NODE_MODULE_VERSION 127.",
      ],
      [
        "a newer runtime (wants NODE_MODULE_VERSION 147)",
        "The module 'better_sqlite3.node' was compiled against a different Node.js version using NODE_MODULE_VERSION 137. This version of Node.js requires NODE_MODULE_VERSION 147.",
      ],
    ])("translates the ABI mismatch reported by %s into an actionable message", async (_label, text) => {
      constructorError = new Error(text);
      const freshProvider = new SQLiteStorageProvider(":memory:");
      const error = await freshProvider.initialize().then(
        () => null,
        (e: unknown) => e as Error,
      );
      expect(error?.message).toContain("different Node ABI");
      expect(error?.message).toContain("STORAGE_PROVIDER=postgres");
      expect(error?.message).toContain(text);
    });

    test("never states the ABI constraint as a version floor", async () => {
      // Regression guard for the defect this wording used to carry: it said
      // "requires Node.js 24+", which a Node 26 user reads as satisfied while
      // the module still refuses to load. A native binding's constraint is the
      // ABI it was built against, never a version floor.
      constructorError = new Error(
        "The module 'better_sqlite3.node' was compiled against a different Node.js version using NODE_MODULE_VERSION 137. This version of Node.js requires NODE_MODULE_VERSION 147.",
      );
      const freshProvider = new SQLiteStorageProvider(":memory:");
      const error = await freshProvider.initialize().then(
        () => null,
        (e: unknown) => e as Error,
      );
      expect(error?.message).not.toContain("24+");
      expect(error?.message).not.toMatch(/24 or newer/i);
    });

    test("does NOT claim an ABI mismatch for non-ABI dlopen failures (libc mismatch, missing libs)", async () => {
      // Realistic loader text for a glibc/musl mismatch: ERR_DLOPEN_FAILED and
      // the better_sqlite3.node path, but no NODE_MODULE_VERSION - the original
      // error must pass through untouched instead of a misleading Node-24 claim.
      const dlopenError = new Error(
        "libstdc++.so.6: cannot open shared object file: No such file or directory (required by /app/node_modules/better-sqlite3/build/Release/better_sqlite3.node)",
      ) as Error & { code?: string };
      dlopenError.code = "ERR_DLOPEN_FAILED";
      constructorError = dlopenError;
      const freshProvider = new SQLiteStorageProvider(":memory:");
      const error = await freshProvider.initialize().then(
        () => null,
        (e: unknown) => e as Error,
      );
      expect(error).toBe(dlopenError);
      expect(error?.message).not.toContain("different Node ABI");
    });

    test("keeps the friendly error's cause chained to the original", async () => {
      constructorError = new Error("was compiled against a different Node.js version using NODE_MODULE_VERSION 137");
      const freshProvider = new SQLiteStorageProvider(":memory:");
      const error = await freshProvider.initialize().then(
        () => null,
        (e: unknown) => e as Error,
      );
      expect(error).not.toBeNull();
      expect(error?.cause).toBe(constructorError);
    });

    test("rethrows unrelated initialization errors untouched", async () => {
      constructorError = new Error("disk I/O error");
      const freshProvider = new SQLiteStorageProvider(":memory:");
      await expect(freshProvider.initialize()).rejects.toThrow("disk I/O error");
    });
  });
});
