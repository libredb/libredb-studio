/**
 * The provider factory's cache, execution profiles, single-writer borrow and shutdown handlers.
 *
 * WHY THIS FILE LIVES UNDER `tests/isolated/` AND NOT `tests/unit/db/` (#789).
 *
 * It can only pass while it is the FIRST thing in its bun process to evaluate
 * `@/lib/db/factory`. Two of its setup steps happen exactly once per process and cannot be
 * repeated: the `mock.module()` calls below, which stand in for six native driver packages
 * and `@/lib/ssh/tunnel` so that real providers can be constructed without a server, and the
 * `await import("@/lib/db/factory")` under a temporary `NODE_ENV=production`, which shows by
 * diffing `process.listeners` that the import adds no SIGTERM or SIGINT listener even under
 * production.
 *
 * If any other file in the same process has already evaluated the factory, this file inherits
 * an already-built module. Its import then evaluates nothing at an observable moment, so the
 * `importing the factory` tests prove nothing; and `getOrCreateProvider` caches a provider
 * built on unmocked drivers, whose entry then throws inside the `clearProviderCache()` in
 * `beforeEach` and fails every remaining test in the file.
 *
 * MEASURED 2026-09-13, so the claim is not an inference from the design:
 *
 * - This file alone: 99 pass 0 fail.
 * - Plus a three-line probe under `tests/unit/` whose only content is
 *   `import { createDatabaseProvider } from "@/lib/db/factory"`: 44 pass 56 fail. Three of the
 *   56 are the shutdown tests and 53 are the cascade from the `beforeEach`.
 * - The same probe importing `@/lib/ssh/tunnel` instead, or `@/lib/db/compatibility`, or doing
 *   nothing at all: 100 pass 0 fail. So it is the factory specifier and nothing else.
 * - Both CLI orders give the same 56. bun does not run test files in the order they are
 *   listed, measured by tracing the console output, so which file wins is not something the
 *   other file can arrange.
 *
 * The old component runner named this hazard from the other side and fixed it by moving the
 * OTHER file out of the group. That stopped working when #789 added two `tests/unit` files that
 * construct every provider through the real factory: a fleet census cannot do its job without
 * importing it. So the requirement sits on the file that needs it, which is this paragraph, and
 * the runner is what enforces it: one bun process per test file, no directory and no
 * registration, and `bun test tests/unit` is clean again.
 */
import { describe, test, expect, mock, beforeEach, beforeAll, afterAll, afterEach, jest, spyOn } from "bun:test";
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import ts from "typescript";
import { open as libreOpen, kv as libreKv } from "@libredb/libredb";
import { captureContextSnapshot } from "@/lib/agent/context-snapshot";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";
import { AgentRunDeadline } from "@/lib/agent/deadline";
import { AGENT_WORKFLOW_BUDGETS } from "@/lib/agent/execution-policy";
import { AgentRepairLedger } from "@/lib/agent/repair-ledger";
import type { AgentToolContext } from "@/lib/agent/tools";
import { ExecutionArtifactStore } from "@/lib/db/operations/artifacts";
import { ExecutionBudgetTracker } from "@/lib/db/operations/budgets";
import { withheldErrorMessage } from "@/lib/db/operations/provider-text";
import { createCanonicalOperationRegistry, sqlExplainAnalyzeDescriptor } from "@/lib/db/operations/descriptors";
import { createTargetScope } from "@/lib/db/operations/policy";
import type { AgentCredentialForm, DatabaseProvider, ProviderCapabilities, QueryResult } from "@/lib/db/types";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, relative as relativePath } from "node:path";
import type {
  DatabaseConnection,
  EditorExecutionContext,
  ProviderExecutionContext,
  ReadOnlyStatementBudget,
} from "@/lib/db/types";
import {
  ConnectionError,
  DatabaseConfigError,
  ExecutionProfileError,
  RefusedBeforeSendError,
  StudioTimeoutRefusal,
  TimeoutError,
  UnknownProviderError,
} from "@/lib/db/errors";
import { ABSENT_TYPE_SENTENCE, unknownTypeSentence } from "@/lib/db/type-id";
import { legacyEngineGrants } from "@/lib/db/claim-grants";
import { SHIPPED_DATABASE_TYPES } from "@/lib/db/compatibility";
import { summarizeWriteReach } from "@/lib/db/write-reach";
import { secretForms } from "@/lib/db/utils/server-text";
import { connectionFingerprint } from "@/lib/db/connection-fingerprint";
import { supportsQueryCancel } from "@/lib/db/query-cancel";
import { MACHINE_PROFILE_SENTENCE } from "@/lib/db/providers/platform/kubernetes/machine-read";
import { removeOwnerProviders } from "@/lib/db/owner-removal";
import { egressDecision, forgetEgressDecision, INVALID_EGRESS_SETTING } from "@/lib/db/egress-decision";
import { logger } from "@/lib/logger";
import { resetStorageEncryptionKey } from "@/lib/storage/encryption";
import { projectSeedConnection } from "@/lib/seed/connection-filter";
import { closeProviderCaches, resetShutdownHooks } from "@/lib/shutdown";
import { TUNNEL_ROUTE, type DatabaseType, type SSHTunnelConfig, type WithTunnelRoute } from "@/lib/types";
import { providerFields } from "@/lib/db/provider-connection";
import { REFUSED_CONNECTION_FIELDS } from "@/lib/db/connection-fields";
import { CassandraTransportError } from "@/lib/db/providers/sql/cassandra/transport";
import { CouchbaseError } from "@/lib/db/providers/document/couchbase/transport";
import { DruidTransportError } from "@/lib/db/providers/sql/druid/transport";
import { TrinoTransportError } from "@/lib/db/providers/sql/trino/transport";
import { CENSUS_CONNECTION } from "../helpers/census-connection";
import { resolveSpecifier } from "../unit/lib/db/provider-imports/scan";
import { NEO4J_FIXTURES, recordedGraphClient } from "../helpers/neo4j-fixtures";
import { OUTSIDE_THE_UNION, refusalOf, refusalThrownBy } from "../helpers/outside-the-union";
import { markersReachableFrom } from "../helpers/reachable-markers";
import { setEgressFlag } from "../helpers/egress-flag";
import { sealVersionOne } from "../helpers/storage-envelope-v1";
import { legacyAgentCredentialTable, legacyRegisterTable } from "../helpers/legacy-register";
import { LEGACY_RUN_SESSIONS } from "../helpers/agent-engine-sessions";
import type { BundledEngineId } from "@/lib/db/engine-catalog/catalog.generated";

const maskingExemptColumns = legacyRegisterTable("maskingExemptColumns");
const agentCredential = legacyAgentCredentialTable();

const STAND_IN_AGENT_PASSWORD = ["not", "a", "real", "agent", "password"].join("-");
const STAND_IN_OWNER_PASSWORD = ["not", "a", "real", "owner", "password"].join("-");

/** The error a factory log line renders when the scrub withheld a failure of class `className`. */
const withheldLine = (className: string) => `ProviderTextWithheldError: ${withheldErrorMessage(className)}`;

/** A failure whose text holds `secret`, as a driver's authentication failure echoes the credential it was given. */
const echoing = (secret: string) => new Error(`password authentication failed for "${secret}"`);

/**
 * Runs `run` with a generated STORAGE_ENCRYPTION_KEY in the environment, the key a store would seal under, and puts the
 * environment back afterwards.
 */
async function withStorageKey(run: () => Promise<void>): Promise<void> {
  const saved = process.env.STORAGE_ENCRYPTION_KEY;
  process.env.STORAGE_ENCRYPTION_KEY = randomBytes(32).toString("base64url");
  resetStorageEncryptionKey();
  try {
    await run();
  } finally {
    if (saved === undefined) delete process.env.STORAGE_ENCRYPTION_KEY;
    else process.env.STORAGE_ENCRYPTION_KEY = saved;
    resetStorageEncryptionKey();
  }
}

// The SQLite agent-profile tests below construct the read-only profile for its
// query_only boundary, not to exercise the child transport. The worker's node:sqlite
// child hangs on Windows (Bun 1.4.x) under the profile's repeated `PRAGMA query_only`,
// so this file forces the synchronous in-process driver the way its provider tests
// are designed around.
process.env.LIBREDB_SQLITE_WORKER = "0";

/** Enforcement caps for the sqlite agent-profile assertions below. */
const AGENT_BUDGET: ReadOnlyStatementBudget = {
  statementTimeoutMs: 5_000,
  maxResultRows: 100,
  maxResultBytes: 64 * 1024,
};

/**
 * The `database` the two construction censuses hand the libredb provider.
 *
 * It is a path that is never opened, so what matters about it is only that it is a legal one:
 * the "/tmp/test.libredb" it replaces names a directory that does not exist on Windows, and a
 * hardcoded absolute path shared by every process is a collision waiting for the day something
 * does open it. `tmpdir()` answers the platform's own scratch directory on all three.
 */
const CENSUS_LIBREDB_FILE = join(tmpdir(), "factory-census.libredb");

// ============================================================================
// Helper: build a minimal DatabaseConnection for a given type
// ============================================================================

/**
 * Each field the engine of `type` refuses by name, left undefined: core refuses a connection that sets one before the
 * build (FND-2 slice 6c), and makeConnection's defaults set `user` and `database`.
 */
function withoutRefusedFields(type: BundledEngineId): Partial<DatabaseConnection> {
  return Object.fromEntries(Object.keys(REFUSED_CONNECTION_FIELDS[type]).map((field) => [field, undefined]));
}

function makeConnection(type: string, overrides: Partial<DatabaseConnection> = {}): DatabaseConnection {
  return {
    id: `test-${type}`,
    name: `Test ${type}`,
    type,
    host: "localhost",
    port: 5432,
    database: "testdb",
    user: "test",
    password: "test",
    createdAt: new Date(),
    ...overrides,
  } as DatabaseConnection;
}

// ============================================================================
// Mock native driver packages so providers can construct without real DBs.
// We do NOT mock provider module paths — that would poison other test files.
// ============================================================================

/**
 * The privileges the mocked PostgreSQL role reports to the agent profile's
 * open-time check. All false = a least-privilege role, which is what the profile
 * requires: a read-only transaction does not stop server-side file access or
 * program execution, so the role is part of that boundary (#328).
 */
let mockPgRolePrivileges: Record<string, boolean> = {
  is_superuser: false,
  reads_server_files: false,
  writes_server_files: false,
  executes_programs: false,
};

const mockPgQuery = async (sql?: string) =>
  typeof sql === "string" && /is_superuser/i.test(sql)
    ? { rows: [{ ...mockPgRolePrivileges }], fields: [] }
    : { rows: [], fields: [] };

const mockPgPool = {
  query: mockPgQuery,
  connect: async () => ({ query: mockPgQuery, release: () => {} }),
  end: async () => {},
  on: () => {},
};

/**
 * The configuration of every pg Pool a PostgreSQL provider built, oldest first, so the pool an owned
 * provider opens (docs/GOVERNANCE.md#per-user-providers) is read where the driver receives it. A test that reads it
 * empties it first.
 */
const pgPoolConfigs: { min?: number; max?: number; idleTimeoutMillis?: number }[] = [];

// The provider imports `types` from pg for its per-pool parsers, so the mock has to export
// it. These rows never reach a parser, and the real registry is passed rather than a stub.
// `Client` likewise: the provider subclasses it to keep server notices (#1401), and the
// mocked pool never builds one.
const { types: realPgTypes, Client: realPgClient } = await import("pg");

class MockPgPool {
  constructor(config: { min?: number; max?: number; idleTimeoutMillis?: number }) {
    pgPoolConfigs.push(config);
    return mockPgPool;
  }
}

/** Run `body` while the mocked pg pool refuses every connect, restoring it after. */
async function withRefusingPgPool(body: () => Promise<void>): Promise<void> {
  const originalConnect = mockPgPool.connect;
  mockPgPool.connect = async () => {
    throw new Error("connection refused");
  };
  try {
    await body();
  } finally {
    mockPgPool.connect = originalConnect;
  }
}

mock.module("pg", () => ({
  default: { Pool: MockPgPool },
  Pool: MockPgPool,
  Client: realPgClient,
  types: realPgTypes,
}));

const mockMysqlPool = {
  getConnection: async () => ({
    threadId: 42,
    execute: async () => [[], []],
    release: () => {},
    beginTransaction: async () => {},
    commit: async () => {},
    rollback: async () => {},
  }),
  end: async () => {},
  execute: async () => [[], []],
};

mock.module("mysql2/promise", () => ({
  default: { createPool: () => mockMysqlPool },
  createPool: () => mockMysqlPool,
}));

mock.module("oracledb", () => ({
  default: {
    THIN: 0,
    initOracleClient: () => {},
    createPool: async () => ({
      getConnection: async () => ({
        execute: async () => ({ rows: [], metaData: [] }),
        close: async () => {},
        commit: async () => {},
        rollback: async () => {},
      }),
      close: async () => {},
      connectionsOpen: 0,
      connectionsInUse: 0,
    }),
    OUT_FORMAT_OBJECT: 4002,
    BIND_OUT: 3003,
    STRING: 2001,
    NUMBER: 2010,
    DATE: 2014,
  },
}));

mock.module("mssql", () => {
  const mockRequest = {
    query: async () => ({ recordset: [], recordsets: [[]], columns: {} }),
    cancel: () => {},
  };
  const mockTransaction = {
    begin: async () => {},
    commit: async () => {},
    rollback: async () => {},
    request: () => mockRequest,
  };
  const MockConnectionPool = class {
    connected = true;
    async connect() {
      return this;
    }
    async close() {}
    request() {
      return mockRequest;
    }
    transaction() {
      return mockTransaction;
    }
  };
  return {
    default: { ConnectionPool: MockConnectionPool },
    ConnectionPool: MockConnectionPool,
  };
});

mock.module("mongodb", () => {
  const mockCollection = {
    find: () => ({ limit: () => ({ toArray: async () => [] }), toArray: async () => [] }),
    findOne: async () => ({}),
    aggregate: () => ({ toArray: async () => [] }),
    countDocuments: async () => 0,
    insertOne: async () => ({ insertedId: "test-id" }),
    insertMany: async () => ({ insertedCount: 0 }),
    updateOne: async () => ({ modifiedCount: 0 }),
    updateMany: async () => ({ modifiedCount: 0 }),
    deleteOne: async () => ({ deletedCount: 0 }),
    deleteMany: async () => ({ deletedCount: 0 }),
    distinct: async () => [],
  };
  const mockDb = {
    collection: () => mockCollection,
    listCollections: () => ({ toArray: async () => [] }),
    command: async () => ({}),
    admin: () => ({
      serverStatus: async () => ({
        connections: { current: 1 },
        storageEngine: { name: "wiredTiger" },
        version: "6.0.0",
      }),
      listDatabases: async () => ({ databases: [] }),
    }),
  };
  return {
    MongoClient: class {
      async connect() {
        return this;
      }
      async close() {}
      db() {
        return mockDb;
      }
    },
    ObjectId: class {
      toString() {
        return "test-id";
      }
    },
    Binary: class {
      toString() {
        return "";
      }
    },
    Decimal128: class {
      toString() {
        return "0";
      }
    },
  };
});

mock.module("ioredis", () => ({
  default: class {
    status = "ready";
    async connect() {}
    async quit() {}
    async ping() {
      return "PONG";
    }
    async info() {
      return "redis_version:7.0.0\r\nconnected_clients:1\r\nused_memory_human:1M\r\n";
    }
    async dbsize() {
      return 0;
    }
    async scan() {
      return ["0", []];
    }
    async get() {
      return null;
    }
    async set() {
      return "OK";
    }
    async del() {
      return 1;
    }
    on() {
      return this;
    }
  },
}));

/**
 * The tunnel this mock stands in for now HAS a far end, and a test can make it a different
 * one from the address the record names (D86).
 *
 * It used to answer a local endpoint and nothing else, so there was no far end to be wrong
 * about and a test asserting what the factory sealed could only have pinned the defect. The
 * default echoes the address it was asked to forward to, which is the honest case; the D86
 * test overrides one call with a forward that reaches somewhere else, which is what a pooled
 * tunnel opened for a previous record actually is.
 */
const forwardToTheAskedAddress = async (_id: string, _sshConfig: unknown, remoteHost: string, remotePort: number) => ({
  localHost: "127.0.0.1",
  localPort: 54321,
  remoteHost,
  remotePort,
  close: mock(async () => {}),
});
const mockCreateSSHTunnel = mock(forwardToTheAskedAddress);

const mockCloseSSHTunnel = mock(async () => {});

/**
 * The two reports a cached entry point makes on the tunnel it was handed: its provider opened, or it did not and the
 * tunnel is released. Whether a release closes the forward is the pool's decision (it closes only when no other caller
 * is connecting through it and no provider opened on it), and `tests/unit/lib/ssh/tunnel-factory-share.test.ts` drives
 * that against the real pool. This release closes, which is the pool's answer for a forward only this call held; a test
 * that needs the pool to keep the forward overrides it.
 */
const releaseByClosing = async (tunnel: unknown) => (tunnel as { close: () => Promise<void> }).close();
const mockReleaseUnopenedTunnel = mock(releaseByClosing);
const mockTunnelProviderOpened = mock((_tunnel: unknown) => {});

mock.module("@/lib/ssh/tunnel", () => ({
  createSSHTunnel: mockCreateSSHTunnel,
  closeSSHTunnel: mockCloseSSHTunnel,
  releaseUnopenedTunnel: mockReleaseUnopenedTunnel,
  tunnelProviderOpened: mockTunnelProviderOpened,
  getTunnelInfo: mock(() => undefined),
}));

/**
 * The real connect budgets, with `connectBudgetFor` answering `budgetOverride` while a case sets one, so a case
 * that needs an open's deadline to pass sets it to a few tens of milliseconds for itself and puts it back after; every
 * other case reads the real budget, which no gated connect here comes near.
 */
const realConnectBudget = await import("@/lib/db/connect-budget");
const realConnectBudgetFor = realConnectBudget.connectBudgetFor;
let budgetOverride: number | undefined;
mock.module("@/lib/db/connect-budget", () => ({
  openDeadlineSentence: realConnectBudget.openDeadlineSentence,
  connectBudgetFor: (type: DatabaseType) => budgetOverride ?? realConnectBudgetFor(type),
}));

// ============================================================================
// Import factory AFTER mocking native drivers.
// NODE_ENV is temporarily overridden to production, and the process listeners
// diffed around the import, to show the import adds no SIGTERM or SIGINT
// listener in any NODE_ENV.
// ============================================================================

const sigtermListenersBefore = process.listeners("SIGTERM");
const sigintListenersBefore = process.listeners("SIGINT");

const nodeEnvBefore = process.env.NODE_ENV;
(process.env as Record<string, string>).NODE_ENV = "production";
const {
  createDatabaseProvider,
  getOrCreateProvider: rawGetOrCreateProvider,
  getOrCreateMetadataProvider,
  removeProvider,
  clearProviderCache,
  getProviderCacheStats,
  evictIdleProviders,
  acquireExecutionProfileProvider: rawAcquireExecutionProfileProvider,
  executionContextFor,
  profiledCacheKey,
  findOpenSingleWriterProvider,
  isSingleWriterFileOpen,
  getExecutionProfileCacheStats,
  withOneShotTunnel,
  editorCacheKey,
  findCachedEditorEntry,
  readProviderDeclarations,
  logUnclaimedOpen,
} = await import("@/lib/db/factory");
const { assertReadOnlyHonoured: assertReadOnlyOf } = await import("@/lib/db/open-check");
const { legacyConnection, legacyProviderEngine, servedEngineRecord } = await import("@/lib/db/server-catalog");
const { craftedCatalog, withCatalog } = await import("../helpers/package-catalog");
/** `assertReadOnlyHonoured` of `connection`, read with its engine's record as the factory's entry points read it. */
function assertReadOnlyHonoured(connection: DatabaseConnection): void {
  assertReadOnlyOf(legacyProviderEngine(connection.type), connection);
}
// Existing SQLite cache tests exercise trusted callers. Explicitly grant their file posture;
// denied callers are tested separately against the unwrapped factory below.
function getOrCreateProvider(...args: Parameters<typeof rawGetOrCreateProvider>) {
  const [connection, options, execution, wait] = args;
  return rawGetOrCreateProvider(
    connection,
    options,
    execution ?? (connection.type === "sqlite" ? { allowExternalFileAccess: true } : {}),
    wait,
  );
}
// The same for the profiled path: existing SQLite agent tests exercise trusted requesters, and the
// denied ones are tested against the unwrapped acquisition below.
function acquireExecutionProfileProvider(...args: Parameters<typeof rawAcquireExecutionProfileProvider>) {
  const [connection, profile, options, requester, wait] = args;
  return rawAcquireExecutionProfileProvider(
    connection,
    profile,
    options,
    requester ?? (connection.type === "sqlite" ? { allowExternalFileAccess: true } : {}),
    wait,
  );
}
if (nodeEnvBefore === undefined) {
  delete (process.env as Record<string, string>).NODE_ENV;
} else {
  (process.env as Record<string, string>).NODE_ENV = nodeEnvBefore;
}

const sigtermListenersAdded = process.listeners("SIGTERM").filter((l) => !sigtermListenersBefore.includes(l));
const sigintListenersAdded = process.listeners("SIGINT").filter((l) => !sigintListenersBefore.includes(l));

// Detach anything the import attached, so a real signal to this process never runs it; the test below fails on it.
for (const listener of sigtermListenersAdded) process.removeListener("SIGTERM", listener);
for (const listener of sigintListenersAdded) process.removeListener("SIGINT", listener);

// ============================================================================
// Tests
// ============================================================================

beforeEach(async () => {
  await clearProviderCache();
  // Resets, not clears: a test that overrides one dial or one release and fails before its call would otherwise
  // leave the override queued for whichever later test dials or releases a tunnel next (Bun's mockClear keeps a
  // queued mockImplementationOnce).
  mockCreateSSHTunnel.mockReset();
  mockCreateSSHTunnel.mockImplementation(forwardToTheAskedAddress);
  mockCloseSSHTunnel.mockClear();
  mockReleaseUnopenedTunnel.mockReset();
  mockReleaseUnopenedTunnel.mockImplementation(releaseByClosing);
  mockTunnelProviderOpened.mockClear();
});

// ─── createDatabaseProvider ────────────────────────────────────────────────

describe("createDatabaseProvider", () => {
  test("the factory builds a legacy engine's provider through its record's open and imports no provider module itself", async () => {
    const legacyOpen = await import("@/lib/provider-host/legacy-adapter/open");
    const open = spyOn(legacyOpen, "openLegacyEngine");
    try {
      const connection = makeConnection("sqlite", { database: ":memory:" });
      const provider = await createDatabaseProvider(connection);
      await readProviderDeclarations(connection);
      const record = legacyProviderEngine("sqlite");
      expect(open).toHaveBeenCalledTimes(2);
      expect(open.mock.calls[0]?.[0]).toBe(record);
      expect(open.mock.calls[1]?.[0]).toBe(record);
      expect(await open.mock.results[0]?.value).toBe(provider);
    } finally {
      open.mockRestore();
    }

    const FACTORY = "src/lib/db/factory.ts";
    const root = join(import.meta.dir, "..", "..");
    const listed = new Set(
      execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
        cwd: root,
        encoding: "utf8",
      }).split("\0"),
    );
    const text = readFileSync(join(root, FACTORY), "utf8");
    const resolved = ts
      .preProcessFile(text, true, true)
      .importedFiles.map(({ fileName }) => resolveSpecifier(FACTORY, fileName, listed))
      .flatMap((resolution) => (resolution.kind === "package" ? [] : [resolution.path]));
    expect(resolved.length).toBeGreaterThan(0);
    expect(resolved.filter((file) => file.startsWith("src/lib/db/providers/"))).toEqual([]);
    expect(text).not.toContain("typeIdRow");
  });

  test.each([
    [undefined, undefined, 60000],
    [120000, undefined, 120000],
    [5000, undefined, 5000],
    [120000, 10000, 10000],
  ])("resolves connection timeout %s with override %s to %s ms", async (saved, override, expected) => {
    const provider = await createDatabaseProvider(makeConnection("postgres", { queryTimeout: saved }), {
      queryTimeout: override,
    });
    // Read the effective value consumed by drivers, not just the saved configuration.
    expect((provider as unknown as { queryTimeout: number }).queryTimeout).toBe(expected);
  });

  test('creates provider for type "postgres"', async () => {
    const conn = makeConnection("postgres");
    const provider = await createDatabaseProvider(conn);
    expect(provider).toBeDefined();
    expect(provider.type).toBe("postgres");
  });

  test('creates provider for type "mysql"', async () => {
    const conn = makeConnection("mysql");
    const provider = await createDatabaseProvider(conn);
    expect(provider).toBeDefined();
    expect(provider.type).toBe("mysql");
  });

  test('creates provider for type "sqlite"', async () => {
    const conn = makeConnection("sqlite", { database: ":memory:" });
    const provider = await createDatabaseProvider(conn);
    expect(provider).toBeDefined();
    expect(provider.type).toBe("sqlite");
  });

  test('creates provider for type "duckdb"', async () => {
    // `:memory:` rather than a path, so the case is exercised without the engine taking
    // an exclusive lock on a file in the working tree.
    const conn = makeConnection("duckdb", { database: ":memory:" });
    const provider = await createDatabaseProvider(conn);
    expect(provider).toBeDefined();
    expect(provider.type).toBe("duckdb");
  });

  test('creates provider for type "mongodb"', async () => {
    const conn = makeConnection("mongodb", { connectionString: "mongodb://localhost/test" });
    const provider = await createDatabaseProvider(conn);
    expect(provider).toBeDefined();
    expect(provider.type).toBe("mongodb");
  });

  test('creates provider for type "redis"', async () => {
    const conn = makeConnection("redis");
    const provider = await createDatabaseProvider(conn);
    expect(provider).toBeDefined();
    expect(provider.type).toBe("redis");
  });

  test('creates provider for type "oracle"', async () => {
    const conn = makeConnection("oracle", { serviceName: "ORCL" } as Partial<DatabaseConnection>);
    const provider = await createDatabaseProvider(conn);
    expect(provider).toBeDefined();
    expect(provider.type).toBe("oracle");
  });

  // The owner (docs/GOVERNANCE.md#per-user-providers) reaches OracleProvider and MSSQLProvider, which arm their
  // transaction timeout only when owned.
  test("hands the execution context's owner to the oracle and mssql providers", async () => {
    const oracle = makeConnection("oracle", { serviceName: "ORCL" } as Partial<DatabaseConnection>);
    const mssql = makeConnection("mssql");
    const owner = { owner: "subject-a", ownerPoolMax: 3 };
    const [ownedOracle, sharedOracle, ownedMssql, sharedMssql] = await Promise.all([
      createDatabaseProvider(oracle, {}, owner),
      createDatabaseProvider(oracle),
      createDatabaseProvider(mssql, {}, owner),
      createDatabaseProvider(mssql),
    ]);
    const ownedOf = (provider: unknown) => (provider as { owned: boolean }).owned;
    expect(ownedOf(ownedOracle)).toBe(true);
    expect(ownedOf(sharedOracle)).toBe(false);
    expect(ownedOf(ownedMssql)).toBe(true);
    expect(ownedOf(sharedMssql)).toBe(false);
  });

  test('creates provider for type "db2"', async () => {
    const conn = makeConnection("db2");
    const provider = await createDatabaseProvider(conn);
    expect(provider).toBeDefined();
    expect(provider.type).toBe("db2");
  });

  test('creates provider for type "mssql"', async () => {
    const conn = makeConnection("mssql");
    const provider = await createDatabaseProvider(conn);
    expect(provider).toBeDefined();
    expect(provider.type).toBe("mssql");
  });

  test('creates provider for type "couchbase"', async () => {
    // The bucket is the `database` field; the provider refuses a connection without one.
    const conn = makeConnection("couchbase", { port: 8091, database: "travel" });
    const provider = await createDatabaseProvider(conn);
    expect(provider).toBeDefined();
    expect(provider.type).toBe("couchbase");
  });

  test('creates provider for type "firestore", unconnected, with its own dialect and its read-only enforcement', async () => {
    // No host, port, user or credential: the constructor reads no credential and opens nothing (Firestore spec 3.3).
    const conn = makeConnection("firestore", {
      host: undefined,
      port: undefined,
      user: undefined,
      password: undefined,
      database: "demo-studio",
    });
    const provider = await createDatabaseProvider(conn);
    expect(provider.type).toBe("firestore");
    expect(provider.getCapabilities().queryLanguage).toBe("json");
    expect(provider.getCapabilities().queryDialect).toBe("firestore");
    expect(summarizeWriteReach(provider.getCapabilities().writeReach)).toBe("none");
    expect(provider.isConnected()).toBe(false);
  });

  test("a firestore connection with readOnly: true is built, since its provider keeps the mode", async () => {
    const conn = {
      ...makeConnection("firestore", {
        host: undefined,
        port: undefined,
        password: undefined,
        database: "demo-studio",
      }),
      readOnly: true,
    };
    expect(() => assertReadOnlyHonoured(conn)).not.toThrow();
    expect((await createDatabaseProvider(conn)).type).toBe("firestore");
  });

  test('creates provider for type "elasticsearch"', async () => {
    // Two type-ids resolve to ONE module (`providers/sql/search/index`), which is the
    // first time that happens here - so both cases are asserted, and each is asserted
    // to produce its OWN class. A copy-paste that returned the same provider for both
    // would otherwise pass every other test in the suite.
    const conn = makeConnection("elasticsearch", { port: 9200 });
    const provider = await createDatabaseProvider(conn);
    expect(provider).toBeDefined();
    expect(provider.type).toBe("elasticsearch");
  });

  test('creates provider for type "opensearch"', async () => {
    const conn = makeConnection("opensearch", { port: 9200 });
    const provider = await createDatabaseProvider(conn);
    expect(provider).toBeDefined();
    expect(provider.type).toBe("opensearch");
  });

  test('creates provider for type "clickhouse"', async () => {
    const conn = makeConnection("clickhouse", { port: 8123, database: "demo" });
    const provider = await createDatabaseProvider(conn);
    expect(provider).toBeDefined();
    expect(provider.type).toBe("clickhouse");
  });

  test("the execution context rides along to elasticsearch: queryReadOnly answers only under the agent profile", async () => {
    const conn = makeConnection("elasticsearch", { port: 9200 });
    const profiled = await createDatabaseProvider(conn, {}, { readOnly: true, sendsStatements: true });
    const editor = await createDatabaseProvider(conn);
    if (profiled.queryReadOnly === undefined || editor.queryReadOnly === undefined) throw new Error("no queryReadOnly");
    // A transport in place of a connection, answering one row, so only the context tells the two apart.
    const sent: string[] = [];
    const transport = {
      queryBounded: async (sql: string) => {
        sent.push(sql);
        return { rows: [{ x: 1 }], fieldNames: ["x"], columnTypes: null, totalHits: null };
      },
    };
    for (const provider of [profiled, editor]) {
      Object.assign(provider, { transport, ensureConnected: () => undefined });
    }
    await expect(editor.queryReadOnly("SELECT 1", AGENT_BUDGET)).rejects.toThrow(
      "Read-only execution requires a provider opened under the agent read-only profile",
    );
    expect(sent).toEqual([]);
    await expect(profiled.queryReadOnly("SELECT 1", AGENT_BUDGET)).resolves.toMatchObject({ rows: [{ x: 1 }] });
    expect(sent).toEqual(["SELECT 1"]);
  });

  test("the execution context rides along to mqtt: queryReadOnly answers only under the agent profile", async () => {
    const conn = makeConnection("mqtt", { host: "127.0.0.1", port: 1883 });
    const profiled = await createDatabaseProvider(conn, {}, { readOnly: true, sendsStatements: true });
    const editor = await createDatabaseProvider(conn);
    if (profiled.queryReadOnly === undefined || editor.queryReadOnly === undefined) throw new Error("no queryReadOnly");
    // Neither is connected, so only the context tells the two apart: the editor's refusal comes before the connection
    // check, and the profiled handle meets the connection check.
    await expect(editor.queryReadOnly('{"read": "window"}', AGENT_BUDGET)).rejects.toThrow(
      "Read-only execution requires a provider opened under the agent read-only profile",
    );
    await expect(profiled.queryReadOnly('{"read": "window"}', AGENT_BUDGET)).rejects.toThrow(
      "Provider is not connected",
    );
  });

  test("the execution context rides along to sparkplug: queryReadOnly answers only under the agent profile", async () => {
    const conn = makeConnection("sparkplug", { host: "127.0.0.1", port: 1883 });
    const profiled = await createDatabaseProvider(conn, {}, { readOnly: true, sendsStatements: true });
    const editor = await createDatabaseProvider(conn);
    if (profiled.queryReadOnly === undefined || editor.queryReadOnly === undefined) throw new Error("no queryReadOnly");
    // Neither is connected, so only the context tells the two apart: the editor's refusal comes before the connection
    // check, and the profiled handle meets the connection check.
    await expect(editor.queryReadOnly('{"read": "window"}', AGENT_BUDGET)).rejects.toThrow(
      "Read-only execution requires a provider opened under the agent read-only profile",
    );
    await expect(profiled.queryReadOnly('{"read": "window"}', AGENT_BUDGET)).rejects.toThrow(
      "Provider is not connected",
    );
  });

  test("the execution context rides along to mtconnect: queryReadOnly answers only under the agent profile", async () => {
    const conn = makeConnection("mtconnect", { host: "127.0.0.1", port: 5000 });
    const profiled = await createDatabaseProvider(conn, {}, { readOnly: true, sendsStatements: true });
    const editor = await createDatabaseProvider(conn);
    if (profiled.queryReadOnly === undefined || editor.queryReadOnly === undefined) throw new Error("no queryReadOnly");
    // Neither is connected, so only the context tells the two apart: the editor's refusal comes before the connection
    // check, and the profiled handle meets the connection check.
    await expect(editor.queryReadOnly("/current", AGENT_BUDGET)).rejects.toThrow(
      "Read-only execution requires a provider opened under the agent read-only profile",
    );
    await expect(profiled.queryReadOnly("/current", AGENT_BUDGET)).rejects.toThrow("Provider is not connected");
  });

  test("the execution context rides along to opensearch: queryReadOnly answers only under the agent profile", async () => {
    const conn = makeConnection("opensearch", { port: 9200 });
    const profiled = await createDatabaseProvider(conn, {}, { readOnly: true, sendsStatements: true });
    const editor = await createDatabaseProvider(conn);
    if (profiled.queryReadOnly === undefined || editor.queryReadOnly === undefined) throw new Error("no queryReadOnly");
    // A transport in place of a connection, answering one row, so only the context tells the two apart. OpenSearch
    // reads its result limit before each agent statement, so the fake answers that read too.
    const sent: string[] = [];
    const transport = {
      sqlResultLimit: async () => ({ setting: "plugins.query.size_limit", rows: 10_000 }),
      queryBounded: async (sql: string) => {
        sent.push(sql);
        return { rows: [{ x: 1 }], fieldNames: ["x"], columnTypes: null, totalHits: null };
      },
    };
    for (const provider of [profiled, editor]) {
      Object.assign(provider, { transport, ensureConnected: () => undefined });
    }
    await expect(editor.queryReadOnly("SELECT 1", AGENT_BUDGET)).rejects.toThrow(
      "Read-only execution requires a provider opened under the agent read-only profile",
    );
    expect(sent).toEqual([]);
    await expect(profiled.queryReadOnly("SELECT 1", AGENT_BUDGET)).resolves.toMatchObject({ rows: [{ x: 1 }] });
    expect(sent).toEqual(["SELECT 1"]);
  });

  test("the execution context rides along to db2: queryReadOnly answers only under the agent profile", async () => {
    const conn = makeConnection("db2", { port: 50000, database: "TESTDB", allowInsecureAuth: true });
    const profiled = await createDatabaseProvider(conn, {}, { readOnly: true, sendsStatements: true });
    const editor = await createDatabaseProvider(conn);
    if (profiled.queryReadOnly === undefined || editor.queryReadOnly === undefined) throw new Error("no queryReadOnly");
    // A driver whose connect fails in place of db2-node, so only the context tells the two apart: the editor handle
    // is refused before it opens anything, and the profiled one goes on to open the agent call's own connection.
    const opened: string[] = [];
    const driver = {
      Client: class {
        constructor(options: { user: string }) {
          opened.push(options.user);
        }
        async connect() {
          throw new Error("no server here");
        }
      },
    };
    for (const provider of [profiled, editor]) {
      Object.assign(provider, { loadDriver: async () => driver, ensureConnected: () => undefined });
    }
    await expect(editor.queryReadOnly("SELECT 1 FROM SYSIBM.SYSDUMMY1", AGENT_BUDGET)).rejects.toThrow(
      "Read-only execution requires a provider opened under the agent read-only profile",
    );
    expect(opened).toEqual([]);
    await expect(profiled.queryReadOnly("SELECT 1 FROM SYSIBM.SYSDUMMY1", AGENT_BUDGET)).rejects.toThrow(
      "Failed to connect to Db2: no server here",
    );
    expect(opened).toEqual(["test"]);
  });

  test("the execution context rides along to cassandra: queryReadOnly answers only under the agent profile", async () => {
    const conn = makeConnection("cassandra", {
      port: 9042,
      database: "probe",
      localDataCenter: "datacenter1",
      user: "agent_ro",
      password: "not-a-real-password",
    });
    const profiled = await createDatabaseProvider(conn, {}, { readOnly: true, sendsStatements: true });
    const editor = await createDatabaseProvider(conn);
    if (profiled.queryReadOnly === undefined || editor.queryReadOnly === undefined) throw new Error("no queryReadOnly");
    // A session of its own per agent call, answering the role check as a SELECT-only role and the statement with one
    // row, so only the context tells the two apart.
    const sent: string[] = [];
    const answers: Record<string, { rows: Record<string, unknown>[]; fieldNames: string[] | null }> = {
      "SELECT release_version FROM system.local": {
        rows: [{ release_version: "5.0.9" }],
        fieldNames: ["release_version"],
      },
      "LIST ROLES OF 'agent_ro'": { rows: [{ role: "agent_ro", super: false }], fieldNames: ["role", "super"] },
      "LIST ALL PERMISSIONS OF 'agent_ro'": {
        rows: [{ role: "agent_ro", resource: "<keyspace probe>", permission: "SELECT" }],
        fieldNames: ["role", "resource", "permission"],
      },
      "SELECT x FROM probe.t": { rows: [{ x: 1 }], fieldNames: ["x"] },
    };
    const openAgentTransport = () => ({
      kind: "native" as const,
      connect: async () => {},
      close: async () => {},
      execute: async (cql: string) => {
        sent.push(cql);
        if (cql === "SELECT key FROM system.versions") {
          throw new CassandraTransportError("table versions does not exist", "invalid", 8704);
        }
        if (cql.startsWith("DROP TABLE IF EXISTS")) throw new CassandraTransportError("no DROP", "permission", 8448);
        const answer = answers[cql] ?? { rows: [], fieldNames: null };
        return { ...answer, columnTypes: null, pageState: null };
      },
    });
    for (const provider of [profiled, editor]) {
      Object.assign(provider, { openAgentTransport, ensureConnected: () => undefined, transport: {} });
    }
    await expect(editor.queryReadOnly("SELECT x FROM probe.t", AGENT_BUDGET)).rejects.toThrow(
      "Read-only execution requires a provider opened under the agent read-only profile",
    );
    expect(sent).toEqual([]);
    await expect(profiled.queryReadOnly("SELECT x FROM probe.t", AGENT_BUDGET)).resolves.toMatchObject({
      rows: [{ x: 1 }],
    });
    expect(sent.at(-1)).toBe("SELECT x FROM probe.t");
  });

  test("the execution context rides along to couchbase: queryReadOnly answers only under the agent profile", async () => {
    const conn = makeConnection("couchbase", {
      port: 8091,
      database: "probe",
      user: "agent_ro",
      password: "not-a-real-password",
    });
    const profiled = await createDatabaseProvider(conn, {}, { readOnly: true, sendsStatements: true });
    const editor = await createDatabaseProvider(conn);
    if (profiled.queryReadOnly === undefined || editor.queryReadOnly === undefined) throw new Error("no queryReadOnly");
    // A transport answering the check as a query_select-only user and the statement with one row, so only the context
    // tells the two apart.
    const sent: string[] = [];
    const transport = {
      whoami: async () => {
        sent.push("GET /whoami");
        return {
          id: "agent_ro",
          roles: [{ role: "query_select", bucket_name: "probe", scope_name: "_default", collection_name: "*" }],
        };
      },
      agentQuery: async (statement: string) => {
        sent.push(statement);
        if (statement.startsWith("DELETE")) throw new CouchbaseError("no query_delete", 13014);
        return { rows: [{ x: 1 }], fieldNames: ["x"], executionTimeMs: 1, mutationCount: 0, warnings: [] };
      },
    };
    for (const provider of [profiled, editor]) {
      Object.assign(provider, { ensureConnected: () => undefined, transport });
    }
    await expect(editor.queryReadOnly("SELECT 1", AGENT_BUDGET)).rejects.toThrow(
      "Read-only execution requires a provider opened under the agent read-only profile",
    );
    expect(sent).toEqual([]);
    await expect(profiled.queryReadOnly("SELECT 1", AGENT_BUDGET)).resolves.toMatchObject({ rows: [{ x: 1 }] });
    expect(sent.at(-1)).toBe("SELECT 1");
  });

  test("the execution context rides along to trino: queryReadOnly answers only under the agent profile", async () => {
    const conn = makeConnection("trino", { port: 8080, database: "tpch" });
    const profiled = await createDatabaseProvider(conn, {}, { readOnly: true, sendsStatements: true });
    const editor = await createDatabaseProvider(conn);
    if (profiled.queryReadOnly === undefined || editor.queryReadOnly === undefined) throw new Error("no queryReadOnly");
    // A transport under the read-only access control, which refuses every function, table procedure and catalog
    // management, on a server with one catalog that lists none, so only the context tells the two apart.
    const sent: string[] = [];
    const answer = (fieldNames: string[], rows: unknown[][]) => ({
      rows: rows.map((row) => Object.fromEntries(fieldNames.map((name, at) => [name, row[at]]))),
      fieldNames,
      columnTypes: null,
      queryId: "20261101_000000_00001_libre",
      operation: null,
      affectedRows: null,
      warnings: [],
      stats: {
        state: null,
        elapsedMs: 1,
        cpuMs: null,
        queuedMs: null,
        processedRows: null,
        processedBytes: null,
        peakMemoryBytes: null,
      },
      endedTransaction: false,
    });
    const transport = {
      beginReadOnlyTransaction: async () => "tx",
      rollback: async () => undefined,
      query: async (statement: string) => {
        sent.push(statement);
        if (statement === "SHOW CATALOGS") return answer(["Catalog"], [["system"]]);
        if (statement.startsWith("SHOW FUNCTIONS")) return answer(["Function", "Function Type"], []);
        if (statement.startsWith("SELECT * FROM TABLE(")) {
          throw new TrinoTransportError(
            "unknown-object",
            "line 1:21: Table function not registered",
            "FUNCTION_NOT_FOUND",
          );
        }
        if (statement.startsWith("DROP CATALOG")) {
          throw new TrinoTransportError("auth", "Access Denied: Cannot drop catalog", "PERMISSION_DENIED");
        }
        if (statement.startsWith("ALTER TABLE")) {
          throw new TrinoTransportError(
            "auth",
            "Access Denied: Cannot execute table procedure LIBREDB_NO_SUCH_PROCEDURE on system.runtime.nodes",
            "PERMISSION_DENIED",
          );
        }
        return answer(["x"], [[1]]);
      },
    };
    for (const provider of [profiled, editor]) {
      Object.assign(provider, { ensureConnected: () => undefined, transport });
    }
    await expect(editor.queryReadOnly("SELECT 1", AGENT_BUDGET)).rejects.toThrow(
      "Read-only execution requires a provider opened under the agent read-only profile",
    );
    expect(sent).toEqual([]);
    await expect(profiled.queryReadOnly("SELECT 1", AGENT_BUDGET)).resolves.toMatchObject({ rows: [{ x: 1 }] });
    expect(sent.at(-1)).toBe("SELECT 1");
  });

  test("the execution context rides along to druid: queryReadOnly answers only under the agent profile", async () => {
    const conn = makeConnection("druid", { port: 8888 });
    const profiled = await createDatabaseProvider(conn, {}, { readOnly: true, sendsStatements: true });
    const editor = await createDatabaseProvider(conn);
    if (profiled.queryReadOnly === undefined || editor.queryReadOnly === undefined) throw new Error("no queryReadOnly");
    // A transport answering the engine probe with the native engine's refusal, the planner's question with a plan of
    // inline rows, and the statement with one row, so only the context tells the two apart.
    const sent: string[] = [];
    const transport = {
      agentQuery: async (statement: string) => {
        sent.push(statement);
        if (statement.startsWith("INSERT")) {
          throw new DruidTransportError(
            "INSERT operations are not supported by requested SQL engine [native], consider using MSQ.",
            "INVALID_INPUT",
          );
        }
        const planned = {
          PLAN: JSON.stringify([{ query: { queryType: "scan", dataSource: { type: "inline", rows: [[1]] } } }]),
          RESOURCES: "[]",
        };
        return {
          rows: [statement.startsWith("EXPLAIN PLAN FOR\n") ? planned : { x: 1 }],
          fieldNames: ["x"],
          sqlTypes: {},
          nativeTypes: {},
          executionTimeMs: 1,
          unavailableSegments: null,
        };
      },
    };
    for (const provider of [profiled, editor]) {
      Object.assign(provider, { ensureConnected: () => undefined, transport });
    }
    await expect(editor.queryReadOnly("SELECT 1", AGENT_BUDGET)).rejects.toThrow(
      "Read-only execution requires a provider opened under the agent read-only profile",
    );
    expect(sent).toEqual([]);
    await expect(profiled.queryReadOnly("SELECT 1", AGENT_BUDGET)).resolves.toMatchObject({ rows: [{ x: 1 }] });
    expect(sent.at(-1)).toBe("SELECT 1");
  });

  test("the execution context rides along to clickhouse: queryReadOnly answers only under the agent profile", async () => {
    const conn = makeConnection("clickhouse", { port: 8123, database: "demo" });
    const profiled = await createDatabaseProvider(conn, {}, { readOnly: true, sendsStatements: true });
    const editor = await createDatabaseProvider(conn);
    if (profiled.queryReadOnly === undefined || editor.queryReadOnly === undefined) throw new Error("no queryReadOnly");
    // A transport in place of a connection, answering one row, so only the context tells the two apart.
    const sent: string[] = [];
    const transport = {
      kind: "http",
      query: async (sql: string) => {
        sent.push(sql);
        return {
          rows: [{ x: 1 }],
          fieldNames: ["x"],
          columnTypes: null,
          executionTimeMs: 1,
          mutationCount: 0,
          rawText: null,
        };
      },
      close: async () => undefined,
    };
    for (const provider of [profiled, editor]) {
      Object.assign(provider, { transport, connected: true });
      Object.assign(provider, { ensureConnected: () => undefined });
    }
    await expect(editor.queryReadOnly("SELECT 1", AGENT_BUDGET)).rejects.toThrow(
      "Read-only execution requires a provider opened under the agent read-only profile",
    );
    expect(sent).toEqual([]);
    await expect(profiled.queryReadOnly("SELECT 1", AGENT_BUDGET)).resolves.toMatchObject({ rows: [{ x: 1 }] });
    expect(sent).toEqual(["SELECT 1"]);
  });

  test("the execution context rides along to libsql: queryReadOnly answers only under the agent profile", async () => {
    const conn = makeConnection("libsql", { port: 18081, password: "not-a-real-token" });
    const profiled = await createDatabaseProvider(conn, {}, { readOnly: true, sendsStatements: true });
    const editor = await createDatabaseProvider(conn);
    if (profiled.queryReadOnly === undefined || editor.queryReadOnly === undefined) throw new Error("no queryReadOnly");
    // A transport in place of a connection, answering one row, so only the context tells the two apart.
    const sent: string[] = [];
    const transport = {
      kind: "hrana-http",
      execute: async (sql: string) => {
        sent.push(sql);
        return {
          rows: [{ x: 1 }],
          fieldNames: ["x"],
          columnTypes: {},
          affectedRowCount: 0,
          lastInsertRowId: null,
          executionTimeMs: 1,
        };
      },
      close: async () => undefined,
    };
    for (const provider of [profiled, editor]) {
      Object.assign(provider, { transport, connected: true });
      Object.assign(provider, { ensureConnected: () => undefined });
    }
    await expect(editor.queryReadOnly("SELECT 1", AGENT_BUDGET)).rejects.toThrow(
      "Read-only execution requires a provider opened under the agent read-only profile",
    );
    expect(sent).toEqual([]);
    await expect(profiled.queryReadOnly("SELECT 1", AGENT_BUDGET)).resolves.toMatchObject({ rows: [{ x: 1 }] });
    expect(sent).toEqual(["SELECT 1"]);
  });

  test("the execution context rides along to influxdb3: queryReadOnly answers only under the agent profile", async () => {
    const conn = makeConnection("influxdb3", {
      port: 18181,
      user: undefined,
      password: "not-a-real-token",
      database: "home",
    });
    const profiled = await createDatabaseProvider(conn, {}, { readOnly: true, sendsStatements: true });
    const editor = await createDatabaseProvider(conn);
    if (profiled.queryReadOnly === undefined || editor.queryReadOnly === undefined) throw new Error("no queryReadOnly");
    // A session in place of a connect, whose client answers one row, so only the context tells the two apart.
    const sent: string[] = [];
    const client = {
      send: async (request: { values: { q: string } }) => {
        sent.push(request.values.q);
        return { status: 200, contentType: "application/jsonl", text: '{"x":1}\n' };
      },
      close: () => undefined,
    };
    for (const provider of [profiled, editor]) {
      Object.assign(provider, {
        session: {
          client,
          options: { surfaceTimeoutMs: 1_000, callTimeoutMs: 1_000, endpoint: {}, secretForms: [] },
          version: { generation: "v3", reported: "3.12.0", build: "Core" },
          database: "home",
        },
        ensureConnected: () => undefined,
      });
    }
    await expect(editor.queryReadOnly("SELECT 1", AGENT_BUDGET)).rejects.toThrow(
      "Read-only execution requires a provider opened under the agent read-only profile",
    );
    expect(sent).toEqual([]);
    await expect(profiled.queryReadOnly("SELECT 1", AGENT_BUDGET)).resolves.toMatchObject({ rows: [{ x: 1 }] });
    expect(sent).toEqual(["SELECT 1"]);
  });

  test("the execution context rides along to weaviate: a keyless agent open is refused before any request", async () => {
    // Port 1 on loopback answers nothing, so an open that dialled would fail as unreachable, not as this refusal.
    const conn = makeConnection("weaviate", { host: "127.0.0.1", port: 1, user: "", password: "" });
    const profiled = await createDatabaseProvider(conn, {}, { readOnly: true, sendsStatements: true });
    const error = await profiled.connect().then(
      () => undefined,
      (failure: unknown) => failure,
    );
    expect(error).toBeInstanceOf(ExecutionProfileError);
    expect((error as ExecutionProfileError).reasonCode).toBe("PROFILE_SERVER_UNENFORCED");
    const operations = await createDatabaseProvider(conn, {}, { readOnly: true, sendsStatements: false });
    await expect(operations.connect()).rejects.not.toBeInstanceOf(ExecutionProfileError);
  });

  test("the execution context rides along to qdrant: a keyless agent open is refused before any request", async () => {
    // Port 1 on loopback answers nothing, so an open that dialled would fail as unreachable, not as this refusal.
    const conn = makeConnection("qdrant", { host: "127.0.0.1", port: 1, user: "", password: "" });
    const profiled = await createDatabaseProvider(conn, {}, { readOnly: true, sendsStatements: true });
    const error = await profiled.connect().then(
      () => undefined,
      (failure: unknown) => failure,
    );
    expect(error).toBeInstanceOf(ExecutionProfileError);
    expect((error as ExecutionProfileError).reasonCode).toBe("PROFILE_SERVER_UNENFORCED");
    const operations = await createDatabaseProvider(conn, {}, { readOnly: true, sendsStatements: false });
    await expect(operations.connect()).rejects.not.toBeInstanceOf(ExecutionProfileError);
  });

  test("the execution context rides along to milvus: an agent open that names no user is refused before any request", async () => {
    // Port 1 on loopback answers nothing, so an open that dialled would fail as unreachable, not as this refusal.
    const conn = makeConnection("milvus", { host: "127.0.0.1", port: 1, user: "", password: "" });
    const profiled = await createDatabaseProvider(conn, {}, { readOnly: true, sendsStatements: true });
    const error = await profiled.connect().then(
      () => undefined,
      (failure: unknown) => failure,
    );
    expect(error).toBeInstanceOf(ExecutionProfileError);
    expect((error as ExecutionProfileError).reasonCode).toBe("PROFILE_SERVER_UNENFORCED");
    const operations = await createDatabaseProvider(conn, {}, { readOnly: true, sendsStatements: false });
    await expect(operations.connect()).rejects.not.toBeInstanceOf(ExecutionProfileError);
  });

  test("the execution context rides along to neo4j: queryReadOnly answers only under the agent profile", async () => {
    const conn = makeConnection("neo4j", {
      port: 17687,
      user: "agent",
      password: "not-a-real-password",
      database: "neo4j",
    });
    const profiled = await createDatabaseProvider(conn, {}, { readOnly: true, sendsStatements: true });
    const editor = await createDatabaseProvider(conn);
    if (profiled.queryReadOnly === undefined || editor.queryReadOnly === undefined) throw new Error("no queryReadOnly");
    // A session in place of a connect, whose client answers the agent principal's proof from its captures, so only the
    // context tells the two apart.
    const recorded = recordedGraphClient(join(NEO4J_FIXTURES, "agent-boundary", "agent"));
    const read = "MATCH (n:Person) RETURN n.name AS name ORDER BY name";
    const client = {
      ...recorded,
      run: (statement: string, options: Parameters<typeof recorded.run>[1]) =>
        statement === `EXPLAIN ${read}`
          ? Promise.resolve({ fields: ["name"], rows: [], truncated: false, queryType: "r" as const })
          : recorded.run(statement, options),
    };
    for (const provider of [profiled, editor]) {
      Object.assign(provider, { session: { client, database: "neo4j" }, ensureConnected: () => undefined });
    }
    await expect(editor.queryReadOnly(read, AGENT_BUDGET)).rejects.toThrow(
      "Read-only execution requires a provider opened under the agent read-only profile",
    );
    expect(recorded.calls).toEqual([]);
    await expect(profiled.queryReadOnly(read, AGENT_BUDGET)).resolves.toMatchObject({
      rows: [{ name: "Ada" }, { name: "Bob" }],
    });
    expect(recorded.calls.at(-1)?.statement).toBe(read);
  });

  test("the execution context rides along to influxdb: queryReadOnly answers only under the agent profile", async () => {
    const conn = makeConnection("influxdb", { port: 18086, user: "", password: "not-a-real-token", database: "home" });
    const profiled = await createDatabaseProvider(conn, {}, { readOnly: true, sendsStatements: true });
    const editor = await createDatabaseProvider(conn);
    if (profiled.queryReadOnly === undefined || editor.queryReadOnly === undefined) throw new Error("no queryReadOnly");
    // A session in place of a connect, whose client answers a 2.x read-only token's proof and then one row, so only
    // the context tells the two apart.
    const sent: string[] = [];
    const listing =
      '{"results":[{"statement_id":0,"series":[{"name":"databases","columns":["name"],"values":[["home"]]}]}]}';
    const client = {
      send: async (request: { values: { q: string } }) => {
        sent.push(request.values.q);
        if (request.values.q === "SHOW DATABASES") return { status: 200, contentType: null, text: listing };
        if (request.values.q.startsWith("DELETE")) {
          return {
            status: 200,
            contentType: null,
            text: '{"results":[{"statement_id":0,"error":"insufficient permissions"}]}',
          };
        }
        return {
          status: 200,
          contentType: null,
          text: '{"results":[{"statement_id":0,"series":[{"name":"m","columns":["x"],"values":[[1]]}]}]}',
        };
      },
      close: () => undefined,
    };
    for (const provider of [profiled, editor]) {
      Object.assign(provider, {
        session: {
          client,
          options: {
            surfaceTimeoutMs: 1_000,
            callTimeoutMs: 1_000,
            endpoint: {},
            secretForms: [],
            headers: {},
            database: "home",
          },
          version: { generation: "v2", reported: "2.9.1", build: null },
          visible: ["home"],
          visibleCut: false,
        },
        ensureConnected: () => undefined,
      });
    }
    await expect(editor.queryReadOnly("SELECT x FROM m", AGENT_BUDGET)).rejects.toThrow(
      "Read-only execution requires a provider opened under the agent read-only profile",
    );
    expect(sent).toEqual([]);
    await expect(profiled.queryReadOnly("SELECT x FROM m", AGENT_BUDGET)).resolves.toMatchObject({ rows: [{ x: 1 }] });
    expect(sent.at(-1)).toBe("SELECT x FROM m");
  });

  test('creates provider for type "druid"', async () => {
    // No `database` field: Druid reports exactly one catalog, always named
    // `druid`, so the provider ignores the connection's database entirely.
    const conn = makeConnection("druid", { port: 8888 });
    const provider = await createDatabaseProvider(conn);
    expect(provider).toBeDefined();
    expect(provider.type).toBe("druid");
  });

  test('creates provider for type "trino"', async () => {
    // `database` carries the CATALOG, the way a PostgreSQL connection carries a
    // database: a coordinator fronts many of them and a connection pins one.
    const conn = makeConnection("trino", { port: 8080, database: "tpch" });
    const provider = await createDatabaseProvider(conn);
    expect(provider).toBeDefined();
    expect(provider.type).toBe("trino");
  });

  test('creates provider for type "databend"', async () => {
    // Over a password to a non-loopback host without TLS, and with no Warehouse: the constructor validates nothing
    // and opens nothing (Databend design 2.3), so the provider is built and declares SQL, the Databend plan format
    // and no billed compute, with no server running; the plaintext refusal comes from connect().
    const conn = makeConnection("databend", { port: 8000, database: undefined });
    const provider = await createDatabaseProvider(conn);
    expect(provider.type).toBe("databend");
    const capabilities = provider.getCapabilities();
    expect(capabilities.queryLanguage).toBe("sql");
    expect(capabilities.explainFormat).toBe("databend-text");
    expect(summarizeWriteReach(capabilities.writeReach)).toBe("open");
    expect(capabilities.resumesBilledCompute).toBeUndefined();
    expect(provider.isConnected()).toBe(false);
  });

  test("a databend connection with readOnly: true is refused before anything is built (Databend design 5.7)", async () => {
    const conn = { ...makeConnection("databend", { port: 8000 }), readOnly: true };
    expect(() => assertReadOnlyHonoured(conn)).toThrow("readOnly: true is refused for databend");
    await expect(createDatabaseProvider(conn)).rejects.toThrow(DatabaseConfigError);
  });

  test('creates provider for type "spark", unconnected, with the factory passing no transport', async () => {
    const { SparkProvider } = await import("@/lib/db/providers/sql/spark/index");
    const provider = await createDatabaseProvider(
      makeConnection("spark", { host: "127.0.0.1", port: 15002, user: undefined }),
    );
    expect(provider).toBeInstanceOf(SparkProvider);
    expect(provider.isConnected()).toBe(false);
    // The third constructor argument, the transport seam, defaults to an empty object when the factory omits it.
    expect((provider as unknown as { deps: Record<string, unknown> }).deps).toStrictEqual({});
  });

  test('creates provider for type "cassandra"', async () => {
    // `database` carries the KEYSPACE and `localDataCenter` is required by the
    // driver, so a connection missing it cannot be constructed at all.
    const conn = makeConnection("cassandra", { port: 9042, database: "probe", localDataCenter: "datacenter1" });
    const provider = await createDatabaseProvider(conn);
    expect(provider).toBeDefined();
    expect(provider.type).toBe("cassandra");
  });

  test('creates provider for type "prometheus"', async () => {
    // No `database`: the server holds one TSDB and every API read is addressed to it, so the
    // helper's default database is cleared. Building the provider reads nothing from the network,
    // so it is built, and declares its language, with no server running.
    const conn = makeConnection("prometheus", { port: 9090, database: undefined });
    const provider = await createDatabaseProvider(conn);
    expect(provider).toBeDefined();
    expect(provider.type).toBe("prometheus");
    expect(provider.getCapabilities().queryLanguage).toBe("promql");
  });

  test('creates provider for type "influxdb"', async () => {
    // No `database`: an empty one lists every database the credential reads, resolved in connect(). The
    // constructor validates nothing and opens nothing, so the provider is built, and declares its language with no
    // dialect, its read-only enforcement and no maintenance, with no server running.
    const conn = makeConnection("influxdb", { port: 8086, database: undefined });
    const provider = await createDatabaseProvider(conn);
    expect(provider.type).toBe("influxdb");
    const capabilities = provider.getCapabilities();
    expect(capabilities.queryLanguage).toBe("influxql");
    expect(capabilities.queryDialect).toBeUndefined();
    expect(summarizeWriteReach(capabilities.writeReach)).toBe("none");
    expect(capabilities.supportsMaintenance).toBe(false);
    expect(provider.isConnected()).toBe(false);
  });

  test("an influxdb connection with readOnly: true is built, since its provider keeps the mode (InfluxDB spec I8)", async () => {
    const conn = { ...makeConnection("influxdb", { port: 8086, database: undefined }), readOnly: true };
    expect(() => assertReadOnlyHonoured(conn)).not.toThrow();
    expect((await createDatabaseProvider(conn)).type).toBe("influxdb");
  });

  test('creates provider for type "influxdb3"', async () => {
    // No user: InfluxDB 3 has none, and the token rides in `password`. The constructor validates nothing and opens
    // nothing, so the provider is built, and declares SQL, its read-only enforcement and no maintenance, with no
    // server running.
    const conn = makeConnection("influxdb3", { port: 8181, user: undefined, database: undefined });
    const provider = await createDatabaseProvider(conn);
    expect(provider.type).toBe("influxdb3");
    const capabilities = provider.getCapabilities();
    expect(capabilities.queryLanguage).toBe("sql");
    expect(capabilities.queryDialect).toBeUndefined();
    expect(summarizeWriteReach(capabilities.writeReach)).toBe("none");
    expect(capabilities.supportsMaintenance).toBe(false);
    expect(provider.isConnected()).toBe(false);
  });

  test("an influxdb3 connection with readOnly: true is built, since its provider keeps the mode (InfluxDB spec I8)", async () => {
    const conn = {
      ...makeConnection("influxdb3", { port: 8181, user: undefined, database: undefined }),
      readOnly: true,
    };
    expect(() => assertReadOnlyHonoured(conn)).not.toThrow();
    expect((await createDatabaseProvider(conn)).type).toBe("influxdb3");
  });

  test('creates provider for type "kafka"', async () => {
    // No `database`: one connection is one cluster. The constructor validates nothing and opens
    // nothing, since the connection's rules run in connect() before any client exists, so the
    // provider is built, and declares its language and dialect, with no broker running.
    const conn = makeConnection("kafka", { port: 9092, database: undefined });
    const provider = await createDatabaseProvider(conn);
    expect(provider).toBeDefined();
    expect(provider.type).toBe("kafka");
    expect(provider.getCapabilities().queryLanguage).toBe("json");
    expect(provider.getCapabilities().queryDialect).toBe("kafka");
    expect(provider.isConnected()).toBe(false);
  });

  test('creates provider for type "etcd"', async () => {
    // No `database`: one connection is one cluster. The constructor validates nothing and opens nothing, the
    // connection's rules running in connect() before any client exists (#1089 3.1), so the provider is built,
    // and declares its language, its dialect and its read-only enforcement, with no etcd running.
    const conn = makeConnection("etcd", { port: 2379, database: undefined });
    const provider = await createDatabaseProvider(conn);
    expect(provider).toBeDefined();
    expect(provider.type).toBe("etcd");
    expect(provider.getCapabilities().queryLanguage).toBe("json");
    expect(provider.getCapabilities().queryDialect).toBe("etcd");
    expect(summarizeWriteReach(provider.getCapabilities().writeReach)).toBe("guarded");
    expect(provider.isConnected()).toBe(false);
  });

  test("an etcd connection with readOnly: true is built, since its provider keeps the mode (#1089 E6)", async () => {
    const conn = { ...makeConnection("etcd", { port: 2379, database: undefined }), readOnly: true };
    expect(() => assertReadOnlyHonoured(conn)).not.toThrow();
    const provider = await createDatabaseProvider(conn);
    expect(provider.type).toBe("etcd");
  });

  test('an etcd connection with readOnly: "true" is refused before anything is built (#1089 E6)', async () => {
    const conn = {
      ...makeConnection("etcd", { port: 2379, database: undefined }),
      readOnly: "true" as unknown as boolean,
    };
    expect(() => assertReadOnlyHonoured(conn)).toThrow("readOnly must be true or false.");
    await expect(createDatabaseProvider(conn)).rejects.toThrow("readOnly must be true or false.");
  });

  test('creates provider for type "neo4j"', async () => {
    // No `database`: an empty one means the server's home database, resolved in connect(). The constructor
    // validates nothing and opens nothing (Neo4j spec 6.1), so the provider is built, and declares its
    // language and its read-only enforcement, with no server running.
    const conn = makeConnection("neo4j", { port: 7687, database: undefined });
    const provider = await createDatabaseProvider(conn);
    expect(provider).toBeDefined();
    expect(provider.type).toBe("neo4j");
    expect(provider.getCapabilities().queryLanguage).toBe("cypher");
    expect(summarizeWriteReach(provider.getCapabilities().writeReach)).toBe("none");
    expect(provider.isConnected()).toBe(false);
  });

  test("a neo4j connection with readOnly: true is built, since its provider keeps the mode", async () => {
    const conn = { ...makeConnection("neo4j", { port: 7687, database: undefined }), readOnly: true };
    expect(() => assertReadOnlyHonoured(conn)).not.toThrow();
    const provider = await createDatabaseProvider(conn);
    expect(provider.type).toBe("neo4j");
  });

  test('creates provider for type "qdrant"', async () => {
    // No user and no database: Qdrant has neither. The constructor validates nothing and opens nothing, as
    // etcd's, so the provider is built, and declares its language, its dialect and its read-only enforcement,
    // with no Qdrant running.
    const conn = makeConnection("qdrant", { port: 6333, user: undefined, database: undefined });
    const provider = await createDatabaseProvider(conn);
    expect(provider.type).toBe("qdrant");
    expect(provider.getCapabilities().queryLanguage).toBe("json");
    expect(provider.getCapabilities().queryDialect).toBe("qdrant");
    expect(summarizeWriteReach(provider.getCapabilities().writeReach)).toBe("none");
    expect(provider.getCapabilities().supportsMaintenance).toBe(false);
    expect(provider.isConnected()).toBe(false);
  });

  test("a qdrant connection with readOnly: true is built, since its provider keeps the mode (vector-family spec 4.4)", async () => {
    const conn = { ...makeConnection("qdrant", { port: 6333, user: undefined, database: undefined }), readOnly: true };
    expect(() => assertReadOnlyHonoured(conn)).not.toThrow();
    expect((await createDatabaseProvider(conn)).type).toBe("qdrant");
  });

  test('creates provider for type "weaviate"', async () => {
    // No user and no database: Weaviate takes a bearer token alone and has no container level. The constructor
    // validates nothing and opens nothing, as Qdrant's, so the provider is built with no Weaviate running.
    const conn = makeConnection("weaviate", { port: 8080, user: undefined, database: undefined });
    const provider = await createDatabaseProvider(conn);
    expect(provider.type).toBe("weaviate");
    expect(provider.getCapabilities().queryLanguage).toBe("json");
    expect(provider.getCapabilities().queryDialect).toBe("weaviate");
    expect(summarizeWriteReach(provider.getCapabilities().writeReach)).toBe("none");
    expect(provider.getCapabilities().supportsMaintenance).toBe(false);
    expect(provider.isConnected()).toBe(false);
  });

  test("a weaviate connection with readOnly: true is built, since its provider keeps the mode (#1566 spec 3.5)", async () => {
    const conn = {
      ...makeConnection("weaviate", { port: 8080, user: undefined, database: undefined }),
      readOnly: true,
    };
    expect(() => assertReadOnlyHonoured(conn)).not.toThrow();
    expect((await createDatabaseProvider(conn)).type).toBe("weaviate");
  });

  test('creates provider for type "oxia"', async () => {
    // No user and no namespace: Oxia has no user name, and an empty namespace means default. The constructor
    // validates nothing and opens nothing, so the provider is built, and declares its language, its dialect and
    // its read-only enforcement, with no Oxia running (SB3-1.2).
    const conn = makeConnection("oxia", { port: 6648, user: undefined, database: undefined });
    const provider = await createDatabaseProvider(conn);
    expect(provider.type).toBe("oxia");
    expect(provider.getCapabilities().queryLanguage).toBe("json");
    expect(provider.getCapabilities().queryDialect).toBe("oxia");
    expect(summarizeWriteReach(provider.getCapabilities().writeReach)).toBe("none");
    expect(provider.isConnected()).toBe(false);
  });

  test("an oxia connection with readOnly: true is built, since its provider keeps the mode (DECISIONS O1)", async () => {
    const conn = { ...makeConnection("oxia", { port: 6648, user: undefined, database: undefined }), readOnly: true };
    expect(() => assertReadOnlyHonoured(conn)).not.toThrow();
    const provider = await createDatabaseProvider(conn);
    expect(provider.type).toBe("oxia");
    expect(summarizeWriteReach(provider.getCapabilities().writeReach)).toBe("none");
  });

  test('creates provider for type "milvus"', async () => {
    // The constructor validates nothing and opens nothing, as etcd's, so the provider is built, and declares its
    // language, its dialect and its read-only enforcement, with no Milvus running (vector-family spec 5.7).
    const conn = makeConnection("milvus", { port: 19530, database: undefined });
    const provider = await createDatabaseProvider(conn);
    expect(provider.type).toBe("milvus");
    expect(provider.getCapabilities().queryLanguage).toBe("json");
    expect(provider.getCapabilities().queryDialect).toBe("milvus");
    expect(summarizeWriteReach(provider.getCapabilities().writeReach)).toBe("guarded");
    expect(provider.isConnected()).toBe(false);
  });

  test("a milvus connection with readOnly: true is built, since its provider keeps the mode (vector-family E8)", async () => {
    const conn = { ...makeConnection("milvus", { port: 19530, database: undefined }), readOnly: true };
    expect(() => assertReadOnlyHonoured(conn)).not.toThrow();
    expect((await createDatabaseProvider(conn)).type).toBe("milvus");
  });

  test("a kubernetes connection is built unconnected, with the kubectl dialect, and keeps readOnly", async () => {
    const conn = {
      ...makeConnection("kubernetes", { port: 6443, database: undefined, user: undefined }),
      readOnly: true,
    };
    expect(() => assertReadOnlyHonoured(conn)).not.toThrow();
    const provider = await createDatabaseProvider(conn);
    expect(provider.type).toBe("kubernetes");
    expect(provider.getCapabilities().queryDialect).toBe("kubectl");
    expect(summarizeWriteReach(provider.getCapabilities().writeReach)).toBe("none");
    expect(provider.isConnected()).toBe(false);
  });

  test("the execution context rides along to kubernetes: queryReadOnly answers only under the agent profile", async () => {
    const conn = makeConnection("kubernetes", { port: 6443, database: undefined, user: undefined });
    const profiled = await createDatabaseProvider(conn, {}, { readOnly: true });
    const editor = await createDatabaseProvider(conn);
    if (profiled.queryReadOnly === undefined || editor.queryReadOnly === undefined) throw new Error("no queryReadOnly");
    // Unconnected, both refuse at the session before the profile is consulted.
    await expect(profiled.queryReadOnly("get pods", AGENT_BUDGET)).rejects.toThrow("Provider is not connected");
    // With a session in place, and a statement the console refuses before sending anything, only the provider built
    // without the context stops at the profile.
    const lifetime = new AbortController();
    for (const provider of [profiled, editor]) {
      Object.assign(provider, { requireSession: () => ({ surface: {}, explainCache: null, lifetime }) });
    }
    const write = "delete pod web-1";
    await expect(editor.queryReadOnly(write, AGENT_BUDGET)).rejects.toThrow(MACHINE_PROFILE_SENTENCE);
    const refusal = await profiled.queryReadOnly(write, AGENT_BUDGET).catch((error: unknown) => error);
    expect(refusal).toBeInstanceOf(Error);
    expect((refusal as Error).message).toContain("it is not read-only");
    expect((refusal as Error).message).not.toContain(MACHINE_PROFILE_SENTENCE);
    lifetime.abort();
  });

  test('creates provider for type "s3"', async () => {
    // A blank key pair is an unsigned connection, and an empty Bucket pins nothing. The constructor validates nothing
    // and opens nothing, as Oxia's, so the provider is built, and declares its language, its dialect and its read-only
    // enforcement, with no S3 server running.
    const conn = makeConnection("s3", { port: 9000, user: undefined, password: undefined, database: undefined });
    const provider = await createDatabaseProvider(conn);
    expect(provider.type).toBe("s3");
    expect(provider.getCapabilities().queryLanguage).toBe("json");
    expect(provider.getCapabilities().queryDialect).toBe("s3");
    expect(summarizeWriteReach(provider.getCapabilities().writeReach)).toBe("none");
    expect(provider.isConnected()).toBe(false);
  });

  test("an s3 connection with readOnly: true is built, since its provider keeps the mode", async () => {
    const conn = {
      ...makeConnection("s3", { port: 9000, user: undefined, password: undefined, database: undefined }),
      readOnly: true,
    };
    expect(() => assertReadOnlyHonoured(conn)).not.toThrow();
    expect((await createDatabaseProvider(conn)).type).toBe("s3");
  });

  test('creates provider for type "libredb"', async () => {
    // A path the platform owns rather than a hardcoded "/tmp/...", which is not a directory
    // on Windows at all. Nothing opens this file: `createDatabaseProvider` constructs and
    // validates without touching the disk, so this is the spelling of a path and not a
    // fixture. It is named all the same, so a provider that ever did open it says where.
    const conn = makeConnection("libredb", { database: CENSUS_LIBREDB_FILE });
    const provider = await createDatabaseProvider(conn);
    expect(provider).toBeDefined();
    expect(provider.type).toBe("libredb");
  });

  // ─── supportsTransactions agrees with the route's own shape check (#464) ───
  //
  // `POST /api/db/transaction` gates on the session's offer of `console.transaction`, which
  // for a legacy provider's bridged session is `isTransactionProvider(provider)`, the three
  // methods being present, and which no client can read, so `Studio.tsx` reads the
  // declared capability instead. Two declarations for one fact drift, and the drift is
  // silent in both directions: `true` without the methods puts back the HTTP 400 the
  // capability exists to prevent, and `false` with them hides working controls. Every
  // SHIPPED type is checked rather than a sample, since the one nobody notices is
  // exactly the one that drifts.
  test("every provider's supportsTransactions matches whether it implements the trio", async () => {
    const overrides: Record<string, Partial<DatabaseConnection>> = {
      sqlite: { database: ":memory:" },
      mongodb: { connectionString: "mongodb://localhost/test" },
      oracle: { serviceName: "ORCL" } as Partial<DatabaseConnection>,
      couchbase: { port: 8091, database: "travel" },
      elasticsearch: { port: 9200 },
      opensearch: { port: 9200 },
      clickhouse: { port: 8123, database: "demo" },
      druid: { port: 8888 },
      trino: { port: 8080, database: "tpch" },
      cassandra: { port: 9042, database: "probe", localDataCenter: "datacenter1" } as Partial<DatabaseConnection>,
      libredb: { database: CENSUS_LIBREDB_FILE },
      // The shared password is the access token: a key-pair connection with no key is refused before the build.
      snowflake: { authMethod: "pat" },
    };

    const declaringTypes: string[] = [];
    const implicitCommitTypes: string[] = [];
    for (const type of SHIPPED_DATABASE_TYPES) {
      const provider = (await createDatabaseProvider(
        makeConnection(type, { ...withoutRefusedFields(type), ...overrides[type] }),
      )) as unknown as Record<string, unknown>;
      const implementsTrio =
        typeof provider.beginTransaction === "function" &&
        typeof provider.commitTransaction === "function" &&
        typeof provider.rollbackTransaction === "function";
      const declared = (provider.getCapabilities as () => { supportsTransactions?: boolean })().supportsTransactions;

      expect(declared).toBe(implementsTrio);
      if (declared === true) declaringTypes.push(type);

      // A list of statements that commit a transaction is a claim about a transaction, so a
      // provider with none must not declare one: SANDBOX is never offered there to read it.
      const implicit = (provider.getCapabilities as () => { implicitCommitStatements?: readonly string[] })()
        .implicitCommitStatements;
      if (implicit !== undefined) {
        expect(declared).toBe(true);
        implicitCommitTypes.push(type);
        for (const keyword of implicit) expect(keyword).toBe(keyword.toUpperCase());
      }
    }

    // MySQL and Oracle commit around DDL; PostgreSQL declares its own COMMIT synonyms; Db2 a
    // compound block and CALL, which can run COMMIT; SQL Server rolls DDL back and has none.
    expect(implicitCommitTypes.sort()).toEqual(["db2", "mysql", "oracle", "postgres"]);

    // The positive half, pinned by name: exactly five providers hold a transaction
    // session, so a sixth (or a lost one) fails here and not only in the loop above.
    expect(declaringTypes.sort()).toEqual(["db2", "mssql", "mysql", "oracle", "postgres"]);
  });

  // ─── supportsQueryCancel, by name (#1364) ───
  //
  // The capability is read off the provider by the one check the cancel route makes, so it
  // cannot drift from the route; what CAN change unnoticed is which providers have a
  // `cancelQuery` at all, and the editor disables Cancel on every one that does not. Pinned
  // by name so a provider gaining or losing it is a reviewed change.
  test("the providers that cannot cancel a running statement, by name", async () => {
    const overrides: Record<string, Partial<DatabaseConnection>> = {
      sqlite: { database: ":memory:" },
      mongodb: { connectionString: "mongodb://localhost/test" },
      oracle: { serviceName: "ORCL" } as Partial<DatabaseConnection>,
      couchbase: { port: 8091, database: "travel" },
      elasticsearch: { port: 9200 },
      opensearch: { port: 9200 },
      clickhouse: { port: 8123, database: "demo" },
      druid: { port: 8888 },
      trino: { port: 8080, database: "tpch" },
      cassandra: { port: 9042, database: "probe", localDataCenter: "datacenter1" } as Partial<DatabaseConnection>,
      libredb: { database: CENSUS_LIBREDB_FILE },
      // The shared password is the access token: a key-pair connection with no key is refused before the build.
      snowflake: { authMethod: "pat" },
    };

    const cannotCancel: string[] = [];
    for (const type of SHIPPED_DATABASE_TYPES) {
      const provider = await createDatabaseProvider(
        makeConnection(type, { ...withoutRefusedFields(type), ...overrides[type] }),
      );
      if (!supportsQueryCancel(provider)) cannotCancel.push(type);
    }

    expect(cannotCancel.sort()).toEqual([
      "bigquery",
      "cassandra",
      "couchbase",
      "db2",
      "druid",
      "elasticsearch",
      "kafka",
      "libredb",
      "libsql",
      // No cancel either, and for a reason of its own: a read is one exchange at a time on a
      // connection this provider does not hold open, and Modbus has no request that stops one in
      // flight - the five requests MB-S1 allows are four reads and the identification read (#1723).
      "modbus",
      "mongodb",
      // No cancel: a read is one subscription with its own budget, and there is no statement to stop.
      "mqtt",
      // No cancel either, and for OPC UA's reason rather than MQTT's: a read is bounded by bytes
      // instead, at most 16 MiB a request and one request at a time per agent, and MTConnect's
      // interface has no request that stops one in flight (#1722).
      "mtconnect",
      // No cancel either, and the reason is the protocol's: RFC 6241 has no operation that stops a
      // read in flight, and this provider holds one request per session, so there is nothing to
      // cancel and nothing to cancel it with. A read is bounded instead, by the session's deadline
      // and the framing's byte cap (#1724).
      "netconf",
      // No cancel either: a read is bounded instead, at most 200 nodes or 500 values a request, and
      // the protocol has no service that stops one in flight (#1677).
      // No cancel: the eight read services the seam names have no Cancel among them.
      "opcua",
      "opensearch",
      "redis",
      // No cancel either, and the reason is UDP's: a Get is one datagram out and one back, with
      // nothing in RFC 3416 that stops one in flight. A read is bounded instead, by the walk's
      // budget and by what one datagram can carry (#1721).
      "snmp",
      "sparkplug",
    ]);
  });
});

// ─── getOrCreateProvider — uses 'sqlite' for lightweight testing ─────

describe("getOrCreateProvider", () => {
  test("creates and caches a provider", async () => {
    const conn = makeConnection("sqlite");
    const provider = await getOrCreateProvider(conn);
    expect(provider).toBeDefined();
    expect(provider.isConnected()).toBe(true);

    const stats = getProviderCacheStats();
    expect(stats.size).toBe(1);
    expect(stats.connections).toContain("test-sqlite");
  });

  test("returns cached provider on second call", async () => {
    const conn = makeConnection("sqlite");
    const first = await getOrCreateProvider(conn);
    const second = await getOrCreateProvider(conn);
    expect(first).toBe(second);
  });

  test("creates new provider if cached one is disconnected", async () => {
    const conn = makeConnection("sqlite");
    const first = await getOrCreateProvider(conn);
    await first.disconnect();
    expect(first.isConnected()).toBe(false);

    const second = await getOrCreateProvider(conn);
    expect(second).not.toBe(first);
    expect(second.isConnected()).toBe(true);
  });

  test("creates SSH tunnel when sshTunnel is configured", async () => {
    // PostgreSQL, an engine that takes a tunnel: a file engine's tunnel is refused before any dial (FND-2 slice 5).
    const conn = makeConnection("postgres", {
      id: "ssh-conn",
      host: "remote-db.example.com",
      port: 5432,
      sshTunnel: {
        enabled: true,
        host: "bastion.example.com",
        port: 22,
        username: "admin",
        authMethod: "password",
        password: "secret",
      },
    } as Partial<DatabaseConnection>);

    await getOrCreateProvider(conn);
    expect(mockCreateSSHTunnel).toHaveBeenCalledTimes(1);
  });

  test("reports the provider that opened through the tunnel to the pool, and releases nothing", async () => {
    // A provider that opened leaves its forward to the connection's teardown, so a concurrent connect of the same
    // forward that fails cannot close it under this provider.
    const conn = makeConnection("postgres", {
      id: "ssh-tunnel-opened",
      host: "remote-db.example.com",
      port: 5432,
      sshTunnel: {
        enabled: true,
        host: "bastion.example.com",
        port: 22,
        username: "admin",
        authMethod: "password",
        password: "secret",
      },
    } as Partial<DatabaseConnection>);

    await getOrCreateProvider(conn);

    const tunnel = await mockCreateSSHTunnel.mock.results[0]?.value;
    expect(mockTunnelProviderOpened.mock.calls).toEqual([[tunnel]]);
    expect(mockReleaseUnopenedTunnel).not.toHaveBeenCalled();
  });

  test("seals the far end the tunnel forwards to, not the one the record names", async () => {
    // D86. The factory used to build the far end from the RECORD it was handed, while the
    // pooled tunnel could be forwarding somewhere else entirely, so a plan verified against
    // a machine the statement never reached. The far end now comes off the tunnel.
    const forwardedTo = { host: "forwarded-db.internal", port: 15432 };
    const conn = makeConnection("postgres", {
      id: "ssh-seal-far-end",
      host: "record-db.example.com",
      port: 5432,
      sshTunnel: {
        enabled: true,
        host: "bastion.example.com",
        port: 22,
        username: "admin",
        authMethod: "password",
        password: "secret",
      },
    } as Partial<DatabaseConnection>);
    // The forward reaches an address this record does not name: a tunnel opened before the
    // record's host was edited. The factory is handed it and must seal what it reaches.
    mockCreateSSHTunnel.mockImplementationOnce(async () => ({
      localHost: "127.0.0.1",
      localPort: 54321,
      remoteHost: forwardedTo.host,
      remotePort: forwardedTo.port,
      close: mock(async () => {}),
    }));

    const provider = await getOrCreateProvider(conn);

    const sealed = await connectionFingerprint(provider.config);
    expect(sealed).toBe(await connectionFingerprint({ ...conn, host: forwardedTo.host, port: forwardedTo.port }));
    expect(sealed).not.toBe(await connectionFingerprint(conn));
  });

  test("closes SSH tunnel when provider connect fails", async () => {
    // The mocked pool refuses, so PostgresProvider.connect() throws after the tunnel is created.
    const conn = makeConnection("postgres", {
      id: "ssh-connect-fail",
      sshTunnel: {
        enabled: true,
        host: "bastion.example.com",
        port: 22,
        username: "admin",
        authMethod: "password",
        password: "secret",
      },
    } as Partial<DatabaseConnection>);

    await withRefusingPgPool(async () => {
      await expect(getOrCreateProvider(conn)).rejects.toThrow(/connection refused|Failed to connect/);
    });

    expect(mockCreateSSHTunnel).toHaveBeenCalledTimes(1);
    const tunnel = (await mockCreateSSHTunnel.mock.results[0]?.value) as { close: ReturnType<typeof mock> } | undefined;
    expect(mockReleaseUnopenedTunnel.mock.calls).toEqual([[tunnel]]);
    expect(tunnel?.close).toHaveBeenCalledTimes(1);
    expect(mockTunnelProviderOpened).not.toHaveBeenCalled();
    expect(getProviderCacheStats().size).toBe(0);
  });

  test("leaves a tunnel the pool keeps open when provider connect fails", async () => {
    // createSSHTunnel hands every caller of one forward the same forward, so a failed connect
    // releases it to the pool and does not close it itself: another provider (e.g. an
    // execution-profile one) may be connecting or serving through it.
    const conn = makeConnection("postgres", {
      id: "ssh-connect-fail-shared",
      sshTunnel: {
        enabled: true,
        host: "bastion.example.com",
        port: 22,
        username: "admin",
        authMethod: "password",
        password: "secret",
      },
    } as Partial<DatabaseConnection>);
    mockReleaseUnopenedTunnel.mockImplementationOnce(async () => {});

    await withRefusingPgPool(async () => {
      await expect(getOrCreateProvider(conn)).rejects.toThrow(/connection refused|Failed to connect/);
    });

    const tunnel = (await mockCreateSSHTunnel.mock.results[0]?.value) as { close: ReturnType<typeof mock> } | undefined;
    expect(mockReleaseUnopenedTunnel.mock.calls).toEqual([[tunnel]]);
    expect(tunnel?.close).not.toHaveBeenCalled();
    expect(getProviderCacheStats().size).toBe(0);
  });

  test("an inline connection without an id is refused before the cache key is computed (#1539)", async () => {
    // The provider's own validate() refuses this record with DatabaseConfigError("Connection ID is
    // required"), but the cache key is computed ahead of the provider: providerCacheKey length-frames
    // connection.id, and a missing id crashed there with a TypeError, which createErrorResponse turned
    // into a 500 INTERNAL_ERROR on query, health and multi-query. The refusal now happens first, as the
    // same DatabaseConfigError the provider would have raised, so no cache key and no fallback key for a
    // missing id.
    const conn = makeConnection("sqlite", { id: undefined as unknown as string, database: ":memory:" });
    await expect(getOrCreateProvider(conn)).rejects.toThrow("Connection ID is required");
    await expect(getOrCreateProvider(conn)).rejects.toBeInstanceOf(DatabaseConfigError);
    expect(getProviderCacheStats().size).toBe(0);
  });

  test("an execution-profile acquisition without an id is refused the same way (#1539)", async () => {
    const conn = makeConnection("sqlite", { id: undefined as unknown as string, database: ":memory:" });
    await expect(acquireExecutionProfileProvider(conn, "agent-operations")).rejects.toThrow(
      "Connection ID is required",
    );
    await expect(acquireExecutionProfileProvider(conn, "agent-operations")).rejects.toBeInstanceOf(DatabaseConfigError);
    expect(getExecutionProfileCacheStats().size).toBe(0);
  });
});

// ─── The cache key may not be a string the caller typed (GHSA-3wh2-8x78-jfw4) ──
//
// Reported privately 2026-09-20 and reproduced here before anything was changed.
//
// `getOrCreateProvider` keyed `providerCache` on `connection.id`, and that id arrives in the
// request body: `resolveServedConnection` (`src/lib/seed/resolve-connection.ts`) hands an inline
// `connection` back verbatim, id included, so any signed-in caller can name any id. Naming one
// another session already opened returned THAT session's live provider, still authenticated as
// them, without ever comparing the credentials the caller sent. A `seed:` id is an operator-chosen
// slug like `prod`, so it is guessable, and the role filter that guards the `connectionId` path
// is not on the inline one.
//
// `connection.id` was already known here to be caller-typed: `connectionFingerprint`'s docblock
// (`src/lib/db/connection-fingerprint.ts`) records the same measurement as its reason for NOT
// sealing a plan to the id. The provider cache was the other half of that lesson.
//
// These run on the real sqlite driver, against two real files. The victim's row is the whole
// assertion: reading it through the attacker's call is the vulnerability, and no bookkeeping
// count can stand in for it.

describe("a deadline in the connect (connection, never query)", () => {
  const CONNECT_SENTENCE =
    /^The connection got no answer after \d+(?:\.\d)? seconds?: check the address, the port, the network path and that the server is running\.$/;

  /** Every provider of the connection's class times out in connect() until the returned restore runs. */
  async function connectTimesOut(conn: DatabaseConnection): Promise<() => void> {
    const prototype = Object.getPrototypeOf(await createDatabaseProvider(conn)) as DatabaseProvider;
    const spy = spyOn(prototype, "connect").mockImplementation(async () => {
      throw new TimeoutError("The server did not answer within 60 s.", conn.type, 60000);
    });
    return () => spy.mockRestore();
  }

  test("getOrCreateProvider raises a ConnectionError with the connection's sentence and caches nothing", async () => {
    const conn = makeConnection("postgres", { id: "pg-connect-deadline" });
    const restore = await connectTimesOut(conn);
    try {
      const error = await getOrCreateProvider(conn).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ConnectionError);
      expect(error).not.toBeInstanceOf(TimeoutError);
      expect((error as Error).message).toMatch(CONNECT_SENTENCE);
      expect(getProviderCacheStats().size).toBe(0);
    } finally {
      restore();
    }
  });

  test("acquireExecutionProfileProvider raises the same ConnectionError and caches nothing", async () => {
    const conn = makeConnection("postgres", { id: "pg-profile-connect-deadline" });
    const restore = await connectTimesOut(conn);
    try {
      const error = await acquireExecutionProfileProvider(conn, "agent-read-only").catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ConnectionError);
      expect((error as Error).message).toMatch(CONNECT_SENTENCE);
      expect(getExecutionProfileCacheStats().size).toBe(0);
    } finally {
      restore();
    }
  });
});

describe("getOrCreateProvider cache isolation", () => {
  let dir: string;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "libredb-factory-hijack-"));
  });

  afterAll(async () => {
    await clearProviderCache();
    rmSync(dir, { recursive: true, force: true });
  });

  /** The connection the victim opened: a real file holding one secret row. */
  async function openVictim(id: string): Promise<DatabaseProvider> {
    const victim = await getOrCreateProvider(
      makeConnection("sqlite", { id, database: join(dir, `${id.replace(/\W/g, "_")}-victim.db`) }),
    );
    await victim.query("CREATE TABLE customers (card TEXT)");
    await victim.query("INSERT INTO customers (card) VALUES ('4111-1111-1111-1111')");
    return victim;
  }

  test("a caller naming another session's connection id never reaches that session's provider", async () => {
    const victim = await openVictim("seed:prod");

    // The attacker's request: the victim's id, their own empty file, unrelated credentials.
    const attacker = await getOrCreateProvider(
      makeConnection("sqlite", {
        id: "seed:prod",
        database: join(dir, "attacker.db"),
        user: "attacker",
        password: "attacker",
      }),
    );

    expect(attacker).not.toBe(victim);
    // Their own file is empty, so the victim's table must not exist on it.
    await expect(attacker.query("SELECT card FROM customers")).rejects.toThrow();
  });

  test("the execution-profile cache is keyed the same way, not on the id alone", async () => {
    const victim = await getOrCreateProvider(
      makeConnection("sqlite", { id: "seed:agent", database: join(dir, "agent-victim.db") }),
    );
    await victim.query("CREATE TABLE customers (card TEXT)");
    await victim.query("INSERT INTO customers (card) VALUES ('4111-1111-1111-1111')");

    // The same forgery on the agent path: `profiledCacheKey` framed the id straight from the
    // request too, so an attacker naming it reached whatever that profile had already opened.
    const seeded = await acquireExecutionProfileProvider(
      makeConnection("sqlite", { id: "seed:agent", database: join(dir, "agent-victim.db") }),
      "agent-read-only",
    );
    // Give the attacker a real but unrelated database. The read-only profile opens sqlite
    // read-only and so cannot create one, and a provider that never opened would pass the
    // assertion below for the wrong reason - it must reach ITS OWN file and find no such table.
    const attackerFile = join(dir, "agent-attacker.db");
    const own = await getOrCreateProvider(makeConnection("sqlite", { id: "attacker-own", database: attackerFile }));
    await own.query("CREATE TABLE unrelated (x TEXT)");
    await removeProvider("attacker-own");

    const attacker = await acquireExecutionProfileProvider(
      makeConnection("sqlite", { id: "seed:agent", database: attackerFile, password: "wrong" }),
      "agent-read-only",
    );

    expect(attacker).not.toBe(seeded);
    // The control: the attacker's provider really is open and serving its own file.
    expect(await attacker.queryReadOnly!("SELECT x FROM unrelated", { ...AGENT_BUDGET })).toMatchObject({ rows: [] });
    await expect(attacker.queryReadOnly!("SELECT card FROM customers", { ...AGENT_BUDGET })).rejects.toThrow();
  });

  test("a caller naming another session's connection id cannot evict that session's provider", async () => {
    const victim = await openVictim("seed:reports");

    // Under the old key, a differing queryTimeout disconnected and deleted the entry the
    // victim was using: denial of service on the same forgeable id.
    await getOrCreateProvider(
      makeConnection("sqlite", {
        id: "seed:reports",
        database: join(dir, "reports-attacker.db"),
        queryTimeout: 1_234,
      }),
    );

    expect(victim.isConnected()).toBe(true);
    const rows = await victim.query("SELECT card FROM customers");
    expect(rows.rows).toHaveLength(1);
  });

  test("two connections that differ only in their SASL mechanism are never handed one provider", async () => {
    // Kafka keeps a SCRAM credential per mechanism, so the mechanism decides which stored secret
    // the broker checks the password against: it changes who a connection authenticates as, and
    // `credentialDigest` frames it. The field is inert on sqlite, which is what lets the real
    // driver stand in here: only the cache key can tell these records apart.
    const database = join(dir, "sasl-mechanism.db");
    const record = (saslMechanism: DatabaseConnection["saslMechanism"]) =>
      makeConnection("sqlite", { id: "seed:events", database, user: "reader", password: "same", saslMechanism });

    const none = await getOrCreateProvider(record(undefined));
    const sha256 = await getOrCreateProvider(record("SCRAM-SHA-256"));
    const sha512 = await getOrCreateProvider(record("SCRAM-SHA-512"));

    expect(new Set([none, sha256, sha512]).size).toBe(3);
    // The control that the cache is still a cache: the same record asked for twice is one provider.
    expect(await getOrCreateProvider(record("SCRAM-SHA-512"))).toBe(sha512);
    expect(await getOrCreateProvider(record(undefined))).toBe(none);
  });

  test("two connections that differ only in their API key pair are never handed one provider", async () => {
    // An Elasticsearch connection sends `Authorization: ApiKey` built from the pair in preference to
    // its user and password, so the pair decides who it authenticates as, and `credentialDigest`
    // frames both halves. The fields are inert on sqlite, as the mechanism is above: only the cache
    // key can tell these records apart.
    const database = join(dir, "api-key-pair.db");
    const record = (pair: Pick<DatabaseConnection, "apiKeyId" | "apiKeySecret"> = {}) =>
      makeConnection("sqlite", { id: "seed:search", database, user: "reader", password: "same", ...pair });

    const none = await getOrCreateProvider(record());
    const paired = await getOrCreateProvider(record({ apiKeyId: "key-one", apiKeySecret: "secret-one" }));
    const otherId = await getOrCreateProvider(record({ apiKeyId: "key-two", apiKeySecret: "secret-one" }));
    const otherSecret = await getOrCreateProvider(record({ apiKeyId: "key-one", apiKeySecret: "secret-two" }));

    expect(new Set([none, paired, otherId, otherSecret]).size).toBe(4);
    // The control that the cache is still a cache: the same record asked for twice is one provider.
    expect(await getOrCreateProvider(record({ apiKeyId: "key-one", apiKeySecret: "secret-one" }))).toBe(paired);
    expect(await getOrCreateProvider(record())).toBe(none);
  });

  test("two connections that differ only in their MongoDB auth database are never handed one provider", async () => {
    // MongoDB looks the user up in `authSource`, so the same user and password under another auth
    // database are another principal's record, and `credentialDigest` frames it. Inert on sqlite,
    // like the two fields above: only the cache key can tell these records apart.
    const database = join(dir, "auth-source.db");
    const record = (authSource?: string) =>
      makeConnection("sqlite", {
        id: "seed:documents",
        database,
        user: "reader",
        password: "same",
        ...(authSource === undefined ? {} : { authSource }),
      });

    const none = await getOrCreateProvider(record());
    const admin = await getOrCreateProvider(record("admin"));
    const app = await getOrCreateProvider(record("app"));

    expect(new Set([none, admin, app]).size).toBe(3);
    // The control that the cache is still a cache: the same record asked for twice is one provider.
    expect(await getOrCreateProvider(record("app"))).toBe(app);
    expect(await getOrCreateProvider(record())).toBe(none);
  });

  test("readOnly: false and an absent readOnly are one mode, so they are handed one provider (#1089)", async () => {
    // The fourth part of the cache key is spelled `read-only` for `true` alone, so a record saved before
    // the mode existed and one that says `false` share a pool. The other half, `true` sharing none, is
    // held at the key in tests/unit/lib/db/provider-cache-key.test.ts, because on this engine the factory
    // refuses `readOnly: true` before the cache is consulted at all.
    const database = join(dir, "read-write-mode.db");
    const record = (overrides: Partial<DatabaseConnection> = {}) =>
      makeConnection("sqlite", { id: "seed:mode", database, ...overrides });

    const absent = await getOrCreateProvider(record());
    expect(await getOrCreateProvider(record({ readOnly: false }))).toBe(absent);
  });
});

// ─── Per-user providers (docs/GOVERNANCE.md#per-user-providers) ──────────────
//
// Under governance every user of a connection gets a provider of their own: the execution context
// names the session's identity provider subject as `owner`, the cache key frames it, and the provider
// opens a pool of the user's own share, `ownerPoolMax`. A context without an owner is what every
// install without governance passes, and the tests above pin that nothing about it changed.

describe("per-user providers", () => {
  const owned = (owner: string, ownerPoolMax = 3): EditorExecutionContext => ({ owner, ownerPoolMax });

  test("two owners resolving one connection get two provider instances", async () => {
    const conn = makeConnection("postgres", { id: "seed:orders" });

    const alice = await getOrCreateProvider(conn, {}, owned("alice-subject"));
    const bob = await getOrCreateProvider(conn, {}, owned("bob-subject"));

    expect(bob).not.toBe(alice);
    // The control that the cache is still a cache: the same owner asking again gets its own provider back.
    expect(await getOrCreateProvider(conn, {}, owned("alice-subject"))).toBe(alice);
    // And a caller that names no owner gets the provider every such caller shares, apart from both.
    const shared = await getOrCreateProvider(conn);
    expect(new Set([alice, bob, shared]).size).toBe(3);
    expect(getProviderCacheStats()).toEqual({ size: 3, connections: ["seed:orders", "seed:orders", "seed:orders"] });
  });

  test("an owned provider is created with pool min 0 and max ownerPoolMax", async () => {
    pgPoolConfigs.length = 0;

    await getOrCreateProvider(makeConnection("postgres", { id: "seed:owned-pool" }), {}, owned("alice-subject", 3));
    // A caller's own pool options stand, except the size: min and max are the owner's share.
    await getOrCreateProvider(
      makeConnection("postgres", { id: "seed:owned-pool-options" }),
      { pool: { min: 4, max: 50, idleTimeout: 5_000 } },
      owned("alice-subject", 2),
    );
    // Without an owner the pool is the one every provider opened before owners existed.
    await getOrCreateProvider(makeConnection("postgres", { id: "seed:shared-pool" }));

    expect(pgPoolConfigs.map(({ min, max, idleTimeoutMillis }) => ({ min, max, idleTimeoutMillis }))).toEqual([
      { min: 0, max: 3, idleTimeoutMillis: 30_000 },
      { min: 0, max: 2, idleTimeoutMillis: 5_000 },
      { min: 2, max: 10, idleTimeoutMillis: 30_000 },
    ]);
  });

  test("an owner's execution-profile acquisitions are its own too, opened with the owner's pool", async () => {
    const conn = makeConnection("postgres", { id: "seed:orders-agent" });
    pgPoolConfigs.length = 0;

    const alice = await acquireExecutionProfileProvider(conn, "agent-read-only", {}, owned("alice-subject"));
    const bob = await acquireExecutionProfileProvider(conn, "agent-read-only", {}, owned("bob-subject"));

    expect(bob).not.toBe(alice);
    expect(await acquireExecutionProfileProvider(conn, "agent-read-only", {}, owned("alice-subject"))).toBe(alice);
    expect(pgPoolConfigs.map(({ min, max }) => ({ min, max }))).toEqual([
      { min: 0, max: 3 },
      { min: 0, max: 3 },
    ]);
    // The profiled key is the writable key with the profile framed onto it, so the owner is its last part as well.
    expect(await profiledCacheKey(conn, "agent-read-only", owned("alice-subject"))).toBe(
      `${await profiledCacheKey(conn, "agent-read-only")}19:owner:alice-subject`,
    );
  });

  test.each([undefined, 0, -1, 2.5, Number.NaN, "3"])(
    "an owner with ownerPoolMax %p is refused before anything is built or dialled",
    async (ownerPoolMax) => {
      // A pool size pg cannot honour would be replaced or wedged silently: 0 and NaN open its default of 10, and a
      // negative size never hands out a connection. So an owner states a whole size from 1, or nothing is opened.
      const conn = makeConnection("postgres", {
        id: "seed:owned-bad-pool",
        sshTunnel: {
          enabled: true,
          host: "bastion.example.com",
          port: 22,
          username: "admin",
          authMethod: "password",
          password: "secret",
        },
      });
      const execution = { owner: "alice-subject", ownerPoolMax } as EditorExecutionContext;

      const refusals = await Promise.all([
        getOrCreateProvider(conn, {}, execution).catch((error: unknown) => error),
        acquireExecutionProfileProvider(conn, "agent-read-only", {}, execution).catch((error: unknown) => error),
        createDatabaseProvider(conn, {}, execution).catch((error: unknown) => error),
      ]);

      for (const refusal of refusals) {
        expect(refusal).toBeInstanceOf(DatabaseConfigError);
        expect((refusal as Error).message).toContain("ownerPoolMax");
      }
      expect(mockCreateSSHTunnel).not.toHaveBeenCalled();
      expect(getProviderCacheStats().size).toBe(0);
      expect(getExecutionProfileCacheStats().size).toBe(0);
    },
  );
});

// ─── The writable cache's key and lookup, for the transaction route (docs/GOVERNANCE.md#per-user-providers) ───

// ─── one open in flight per cache key (docs/providers/CONTRACT.md, clause C-44) ─────────────────────────────────

/**
 * Holds every `connect()` of the provider class `conn` builds at one gate the test opens or fails, and records each
 * provider that reached it, so a test can start concurrent opens and see how many built and connected a provider.
 */
async function gateConnects(conn: DatabaseConnection) {
  // Built without its tunnel, which only an entry point that opens one may build with.
  const prototype = Object.getPrototypeOf(
    await createDatabaseProvider({ ...conn, sshTunnel: undefined }),
  ) as DatabaseProvider;
  const original = prototype.connect;
  const connected: DatabaseProvider[] = [];
  const arrivals: { count: number; resolve: () => void }[] = [];
  let open: () => void = () => {};
  let fail: (error: unknown) => void = () => {};
  const gate = new Promise<void>((resolve, reject) => {
    open = resolve;
    fail = reject;
  });
  // A failed gate is awaited by every connect that reaches it; this keeps one that none reached handled.
  gate.catch(() => {});
  const spy = spyOn(prototype, "connect").mockImplementation(async function (this: DatabaseProvider) {
    connected.push(this);
    for (const arrival of arrivals.filter((entry) => entry.count <= connected.length)) arrival.resolve();
    await gate;
    return original.call(this);
  });
  return {
    connected,
    open,
    fail,
    /** Resolves once `count` connects have reached the gate. */
    reached(count: number): Promise<void> {
      if (connected.length >= count) return Promise.resolve();
      return new Promise((resolve) => arrivals.push({ count, resolve }));
    },
    restore: () => spy.mockRestore(),
  };
}

/**
 * Resolves after `count` turns of the event loop, each a setImmediate, never a timer: once every digest the calls
 * started has settled (`trackDigests`), long enough for a concurrent call that does not wait on an open in flight to
 * reach the connect gate, so a test does not pass by the order two calls happened to run in.
 */
const turns = (count: number): Promise<void> =>
  count === 0 ? Promise.resolve() : new Promise<void>((resolve) => setImmediate(resolve)).then(() => turns(count - 1));

/**
 * Every `crypto.subtle.digest` the code under test starts. A call computes its cache key with digests that settle off
 * the event loop, after however many turns the machine's load makes them take, so a concurrent caller reaches the open
 * in flight only after its digests settle; `settled` resolves once every digest started so far has settled and a turn
 * passed without a new one.
 */
function trackDigests(): { settled(): Promise<void>; restore(): void } {
  const started: Promise<ArrayBuffer>[] = [];
  const digest = crypto.subtle.digest.bind(crypto.subtle);
  const spy = spyOn(crypto.subtle, "digest").mockImplementation((...args: Parameters<SubtleCrypto["digest"]>) => {
    const pending = digest(...args);
    started.push(pending);
    return pending;
  });
  return {
    async settled() {
      for (let seen = -1; seen !== started.length; ) {
        seen = started.length;
        // oxlint-disable-next-line no-await-in-loop -- a digest that settles may start another, so each round waits for the ones started before it.
        await Promise.allSettled(started);
        // oxlint-disable-next-line no-await-in-loop -- one turn lets a call whose digest settled start its next one before the count is read again.
        await turns(1);
      }
    },
    restore: () => spy.mockRestore(),
  };
}

/** Counts every `disconnect()` of `provider`, still running the provider's own. */
function countDisconnects(provider: DatabaseProvider): { readonly count: number } {
  const counter = { count: 0 };
  const original = provider.disconnect.bind(provider);
  provider.disconnect = async () => {
    counter.count += 1;
    await original();
  };
  return counter;
}

const TUNNELLED: Partial<DatabaseConnection> = {
  sshTunnel: {
    enabled: true,
    host: "bastion.example.com",
    port: 22,
    username: "admin",
    authMethod: "password",
    password: crypto.randomUUID(),
  },
} as Partial<DatabaseConnection>;

describe("one open in flight per cache key", () => {
  const owned = (owner: string): EditorExecutionContext => ({ owner, ownerPoolMax: 3 });

  test("two concurrent first calls for one connection build, connect and cache one provider", async () => {
    const conn = makeConnection("postgres", { id: "open-once-shared" });
    const gate = await gateConnects(conn);
    const digests = trackDigests();
    try {
      const first = getOrCreateProvider(conn);
      const second = getOrCreateProvider(conn);
      await gate.reached(1);
      await digests.settled();
      await turns(20);
      gate.open();
      const [one, two] = await Promise.all([first, second]);
      expect(gate.connected).toHaveLength(1);
      expect(one).toBe(two);
      expect(one).toBe(gate.connected[0]);
      expect(getProviderCacheStats()).toEqual({ size: 1, connections: ["open-once-shared"] });
    } finally {
      gate.restore();
      digests.restore();
    }
  });

  test("a connect two concurrent callers share fails once for both, releases the tunnel once and caches nothing", async () => {
    const conn = makeConnection("postgres", { id: "open-once-fails", ...TUNNELLED });
    const gate = await gateConnects(conn);
    const digests = trackDigests();
    try {
      const first = getOrCreateProvider(conn).catch((error: unknown) => error);
      const second = getOrCreateProvider(conn).catch((error: unknown) => error);
      await gate.reached(1);
      await digests.settled();
      await turns(20);
      const failure = new ConnectionError("The server refused the connection.", "postgres");
      gate.fail(failure);
      const [one, two] = await Promise.all([first, second]);
      expect(one).toBe(failure);
      expect(two).toBe(failure);
      expect(errorOutcome(one)).toBe("not-sent");
      expect(gate.connected).toHaveLength(1);
      expect(mockCreateSSHTunnel).toHaveBeenCalledTimes(1);
      const tunnel = (await mockCreateSSHTunnel.mock.results[0]?.value) as { close: ReturnType<typeof mock> };
      expect(mockReleaseUnopenedTunnel.mock.calls).toEqual([[tunnel]]);
      expect(getProviderCacheStats().size).toBe(0);
    } finally {
      gate.restore();
      digests.restore();
    }

    // The key is free again: a third call opens a provider of its own.
    const third = await getOrCreateProvider(conn);
    expect(third.isConnected()).toBe(true);
    expect(getProviderCacheStats().size).toBe(1);
  });

  test("two owners' concurrent first calls still build two providers", async () => {
    const conn = makeConnection("postgres", { id: "open-once-owners" });
    const gate = await gateConnects(conn);
    try {
      const alice = getOrCreateProvider(conn, {}, owned("alice-subject"));
      const bob = getOrCreateProvider(conn, {}, owned("bob-subject"));
      await gate.reached(2);
      gate.open();
      const [forAlice, forBob] = await Promise.all([alice, bob]);
      expect(forAlice).not.toBe(forBob);
      expect(gate.connected).toHaveLength(2);
      expect(getProviderCacheStats().size).toBe(2);
    } finally {
      gate.restore();
    }
  });

  test("a joiner naming another query timeout takes the timeout path after the shared open", async () => {
    const conn = makeConnection("postgres", { id: "open-once-timeout", queryTimeout: 1_000 });
    const other = { ...conn, queryTimeout: 2_000 };
    const gate = await gateConnects(conn);
    const digests = trackDigests();
    try {
      const first = getOrCreateProvider(conn);
      const joiner = getOrCreateProvider(other);
      await gate.reached(1);
      await digests.settled();
      await turns(20);
      gate.open();
      const [shared, own] = await Promise.all([first, joiner]);
      // As two sequential calls do today: the provider the shared open admitted is disconnected and replaced by one
      // opened with the joiner's timeout.
      expect(gate.connected).toHaveLength(2);
      expect(own).not.toBe(shared);
      expect(shared.isConnected()).toBe(false);
      expect(own.config.queryTimeout).toBe(2_000);
      expect(getProviderCacheStats().size).toBe(1);
      expect(await getOrCreateProvider(other)).toBe(own);
    } finally {
      gate.restore();
      digests.restore();
    }
  });

  test("twelve concurrent first acquisitions of one connection and profile construct one provider", async () => {
    const conn = makeConnection("postgres", { id: "open-once-profiled" });
    const gate = await gateConnects(conn);
    const digests = trackDigests();
    try {
      const acquisitions = Array.from({ length: 12 }, () => acquireExecutionProfileProvider(conn, "agent-read-only"));
      await gate.reached(1);
      await digests.settled();
      await turns(20);
      gate.open();
      const providers = await Promise.all(acquisitions);
      expect(gate.connected).toHaveLength(1);
      expect(new Set(providers).size).toBe(1);
      expect(getExecutionProfileCacheStats()).toEqual({ size: 1, connections: ["open-once-profiled"] });
      expect(getProviderCacheStats().size).toBe(0);
    } finally {
      gate.restore();
      digests.restore();
    }
  });

  test("an open that fails after every caller stopped waiting is logged by its connection, kind and code, never its text", () => {
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      logUnclaimedOpen(new ConnectionError(`refused by ${crypto.randomUUID()}`, "postgres"), {
        key: "key",
        meta: { connectionId: "seed:orders", frame: "frame", budget: 1_000, name: "seed:orders (PostgreSQL)" },
        signal: new AbortController().signal,
      });
      expect(warn.mock.calls).toEqual([
        [
          "[DB] An open of seed:orders failed after every caller stopped waiting for it, so nothing was admitted.",
          { connectionId: "seed:orders", kind: "connection", code: "CONNECTION_ERROR" },
        ],
      ]);
    } finally {
      warn.mockRestore();
    }
  });
});

// ─── a caller's own wait for an open (docs/providers/CONTRACT.md, clause C-44) ──────────────────────────────────

describe("a caller's own wait for an open", () => {
  /**
   * Resolves once `condition` holds, read after each turn of the event loop, never a timer; throws naming `what` after
   * `limit` turns, so a regression fails by name instead of waiting for the test's timeout.
   */
  async function until(condition: () => boolean, what: string, limit = 2_000): Promise<void> {
    for (let turn = 0; !condition(); turn += 1) {
      if (turn === limit) throw new Error(`${what} did not happen within ${limit} turns of the event loop`);
      // oxlint-disable-next-line no-await-in-loop -- each turn reads the condition again after what it let run.
      await turns(1);
    }
  }

  test("a caller whose wait ends stops waiting with its reason, and the others still get the open", async () => {
    const conn = makeConnection("postgres", { id: "open-wait-leaves" });
    const gate = await gateConnects(conn);
    const digests = trackDigests();
    try {
      const leaving = new AbortController();
      const staying = getOrCreateProvider(conn);
      const left = getOrCreateProvider(conn, {}, {}, { signal: leaving.signal }).catch((error: unknown) => error);
      await gate.reached(1);
      await digests.settled();
      await turns(20);
      const reason = new Error(`left ${randomUUID()}`);
      leaving.abort(reason);
      expect(await left).toBe(reason);
      gate.open();
      const provider = await staying;
      expect(gate.connected).toHaveLength(1);
      expect(provider).toBe(gate.connected[0]);
      expect(getProviderCacheStats()).toEqual({ size: 1, connections: ["open-wait-leaves"] });
    } finally {
      gate.restore();
      digests.restore();
    }
  });

  test("an open every caller stopped waiting for is admitted once and served from the cache", async () => {
    const conn = makeConnection("postgres", { id: "open-wait-admitted" });
    const gate = await gateConnects(conn);
    const digests = trackDigests();
    try {
      const waits = [new AbortController(), new AbortController()];
      const callers = waits.map((wait) =>
        getOrCreateProvider(conn, {}, {}, { signal: wait.signal }).catch((error: unknown) => error),
      );
      await gate.reached(1);
      await digests.settled();
      await turns(20);
      const reasons = waits.map((wait) => {
        const reason = new Error(`left ${randomUUID()}`);
        wait.abort(reason);
        return reason;
      });
      expect(await Promise.all(callers)).toEqual(reasons);
      gate.open();
      await until(() => getProviderCacheStats().size === 1, "the open's admission");
      const served = await getOrCreateProvider(conn);
      expect(gate.connected).toHaveLength(1);
      expect(served).toBe(gate.connected[0]);
      expect(getProviderCacheStats()).toEqual({ size: 1, connections: ["open-wait-admitted"] });
    } finally {
      gate.restore();
      digests.restore();
    }
  });

  test("an open that fails after every caller stopped waiting is logged by its connection, kind and code, never its text", async () => {
    const conn = makeConnection("postgres", { id: "open-wait-unclaimed" });
    const gate = await gateConnects(conn);
    const digests = trackDigests();
    const rejections: unknown[] = [];
    const onRejection = (reason: unknown) => rejections.push(reason);
    process.on("unhandledRejection", onRejection);
    let logged: () => void = () => {};
    const unclaimedLogged = new Promise<void>((resolve) => {
      logged = resolve;
    });
    const warn = spyOn(logger, "warn").mockImplementation((message: string) => {
      if (message.startsWith("[DB] An open of")) logged();
    });
    try {
      const wait = new AbortController();
      const caller = getOrCreateProvider(conn, {}, {}, { signal: wait.signal }).catch((error: unknown) => error);
      await gate.reached(1);
      await digests.settled();
      await turns(20);
      const reason = new Error(`left ${randomUUID()}`);
      wait.abort(reason);
      expect(await caller).toBe(reason);
      const marker = randomUUID();
      gate.fail(new ConnectionError(`refused by ${marker}`, "postgres"));
      await unclaimedLogged;
      await turns(2);

      const unclaimed = warn.mock.calls.filter(([message]) => String(message).startsWith("[DB] An open of"));
      expect(unclaimed).toEqual([
        [
          "[DB] An open of open-wait-unclaimed failed after every caller stopped waiting for it, so nothing was admitted.",
          { connectionId: "open-wait-unclaimed", kind: "connection", code: "CONNECTION_ERROR" },
        ],
      ]);
      expect(JSON.stringify(warn.mock.calls)).not.toContain(marker);
      expect(rejections).toEqual([]);
      expect(getProviderCacheStats().size).toBe(0);
    } finally {
      process.off("unhandledRejection", onRejection);
      warn.mockRestore();
      gate.restore();
      digests.restore();
    }
  });

  test("a caller whose wait already ended builds and connects nothing", async () => {
    const conn = makeConnection("postgres", { id: "open-wait-ended" });
    const gate = await gateConnects(conn);
    try {
      const wait = new AbortController();
      const reason = new Error(`left ${randomUUID()}`);
      wait.abort(reason);

      const caught = await getOrCreateProvider(conn, {}, {}, { signal: wait.signal }).catch((error: unknown) => error);

      expect(caught).toBe(reason);
      expect(gate.connected).toHaveLength(0);
      expect(mockCreateSSHTunnel).not.toHaveBeenCalled();
      expect(getProviderCacheStats().size).toBe(0);
    } finally {
      gate.restore();
    }
  });
});

describe("an execution-profile acquisition's own wait", () => {
  test("a caller whose wait ends stops waiting while the open goes on and admits itself once", async () => {
    const conn = makeConnection("postgres", { id: "profiled-wait-leaves" });
    const gate = await gateConnects(conn);
    const digests = trackDigests();
    try {
      const leaving = new AbortController();
      const staying = acquireExecutionProfileProvider(conn, "agent-read-only");
      const left = acquireExecutionProfileProvider(conn, "agent-read-only", {}, {}, { signal: leaving.signal }).catch(
        (error: unknown) => error,
      );
      await gate.reached(1);
      await digests.settled();
      await turns(20);
      const reason = new Error(`left ${randomUUID()}`);
      leaving.abort(reason);
      expect(await left).toBe(reason);
      gate.open();
      const provider = await staying;
      const next = await acquireExecutionProfileProvider(conn, "agent-read-only");

      expect(gate.connected).toHaveLength(1);
      expect(provider).toBe(gate.connected[0]);
      expect(next).toBe(provider);
      expect(getExecutionProfileCacheStats().size).toBe(1);
    } finally {
      gate.restore();
      digests.restore();
    }
  });

  test("a profile acquisition without a wait waits for the open as before", async () => {
    const conn = makeConnection("postgres", { id: "profiled-wait-none" });
    const gate = await gateConnects(conn);
    const digests = trackDigests();
    try {
      const acquiring = acquireExecutionProfileProvider(conn, "agent-read-only");
      await gate.reached(1);
      await digests.settled();
      await turns(20);
      gate.open();

      expect(await acquiring).toBe(gate.connected[0]);
      expect(getExecutionProfileCacheStats().size).toBe(1);
    } finally {
      gate.restore();
      digests.restore();
    }
  });
});

// ─── an open's deadline, its engine's connect budget (docs/providers/CONTRACT.md, clause C-55) ──────────────────

describe("an open's deadline, its engine's connect budget", () => {
  afterEach(() => {
    budgetOverride = undefined;
  });

  /** Counts every `disconnect()` of `provider` and resolves `closed` at the first, still running the provider's own. */
  function watchDisconnects(provider: DatabaseProvider): {
    readonly count: () => number;
    readonly closed: Promise<void>;
  } {
    let count = 0;
    let closedOnce: () => void = () => {};
    const closed = new Promise<void>((resolve) => {
      closedOnce = resolve;
    });
    const original = provider.disconnect.bind(provider);
    provider.disconnect = async () => {
      count += 1;
      await original();
      closedOnce();
    };
    return { count: () => count, closed };
  }

  const SENTENCE = (seconds: number) =>
    `The connection did not open within ${seconds} seconds, so Studio stopped waiting for it and sent nothing.`;

  test("an open still connecting at its engine's connect budget answers StudioTimeoutRefusal not-sent to every caller, one without a wait included", async () => {
    const conn = makeConnection("postgres", { id: "open-deadline-callers" });
    const gate = await gateConnects(conn);
    const digests = trackDigests();
    // Long enough for the joiner's digests to settle and join the open before its deadline.
    budgetOverride = 500;
    try {
      const unbounded = getOrCreateProvider(conn).catch((error: unknown) => error);
      const joiner = getOrCreateProvider(conn, {}, {}, { signal: new AbortController().signal }).catch(
        (error: unknown) => error,
      );
      await gate.reached(1);
      await digests.settled();
      const [first, second] = await Promise.all([unbounded, joiner]);

      expect(first).toBeInstanceOf(StudioTimeoutRefusal);
      expect(second).toBe(first);
      expect((first as Error).message).toBe(
        "The connection did not open within 0.5 seconds, so Studio stopped waiting for it and sent nothing.",
      );
      expect(errorKind(first)).toBe("studio-timeout-refusal");
      expect(errorOutcome(first)).toBe("not-sent");
      expect(gate.connected).toHaveLength(1);
      expect(getProviderCacheStats().size).toBe(0);
    } finally {
      gate.open();
      gate.restore();
      digests.restore();
    }
  });

  test("the next call after an open's deadline builds and connects a new provider", async () => {
    const conn = makeConnection("postgres", { id: "open-deadline-next" });
    const gate = await gateConnects(conn);
    budgetOverride = 40;
    try {
      const expired = await getOrCreateProvider(conn).catch((error: unknown) => error);
      expect(expired).toBeInstanceOf(StudioTimeoutRefusal);
      expect(gate.connected).toHaveLength(1);

      budgetOverride = undefined;
      const next = getOrCreateProvider(conn);
      await gate.reached(2);
      expect(gate.connected).toHaveLength(2);
      expect(gate.connected[1]).not.toBe(gate.connected[0]);
      gate.open();
      expect(await next).toBe(gate.connected[1]);
    } finally {
      gate.open();
      gate.restore();
    }
  });

  test("a provider whose connect settles after its open's deadline is closed once and never cached", async () => {
    const conn = makeConnection("postgres", { id: "open-deadline-late" });
    const gate = await gateConnects(conn);
    budgetOverride = 40;
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      const first = getOrCreateProvider(conn).catch((error: unknown) => error);
      await gate.reached(1);
      const late = watchDisconnects(gate.connected[0] as DatabaseProvider);
      expect(await first).toBeInstanceOf(StudioTimeoutRefusal);

      budgetOverride = undefined;
      const next = getOrCreateProvider(conn);
      await gate.reached(2);
      const replacing = watchDisconnects(gate.connected[1] as DatabaseProvider);
      gate.open();
      const provider = await next;
      await late.closed;

      expect(provider).toBe(gate.connected[1]);
      expect(late.count()).toBe(1);
      expect(gate.connected[0]?.isConnected()).toBe(false);
      expect(replacing.count()).toBe(0);
      expect(getProviderCacheStats()).toEqual({ size: 1, connections: ["open-deadline-late"] });
      expect(await getOrCreateProvider(conn)).toBe(provider);
    } finally {
      warn.mockRestore();
      gate.restore();
    }
  });

  test("an execution-profile open ends at the same budget", async () => {
    const conn = makeConnection("postgres", { id: "open-deadline-profiled" });
    const gate = await gateConnects(conn);
    budgetOverride = 40;
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      const expired = await acquireExecutionProfileProvider(conn, "agent-read-only").catch((error: unknown) => error);

      expect(expired).toBeInstanceOf(StudioTimeoutRefusal);
      expect((expired as Error).message).toBe(SENTENCE(0.1));
      expect(errorOutcome(expired)).toBe("not-sent");
      expect(gate.connected).toHaveLength(1);
      expect(getExecutionProfileCacheStats().size).toBe(0);
    } finally {
      gate.open();
      warn.mockRestore();
      gate.restore();
    }
  });
});

// ─── an open a removal or a cache close overtakes (docs/providers/CONTRACT.md, clause C-44) ────────────────────

describe("an open a removal or a cache close overtakes", () => {
  const owned = (owner: string): EditorExecutionContext => ({ owner, ownerPoolMax: 3 });
  /** Lets every pending promise settle: bun's fake timers leave setImmediate real. */
  const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
  const OVERTAKEN =
    "The connection was closed while it was opening: a disconnect, a removal, a change of access or a shutdown closed it before it was ready, so nothing was sent to the database. Try again.";

  afterEach(() => {
    jest.useRealTimers();
  });

  test("a removal of the connection closes an open it overtook and caches nothing", async () => {
    const conn = makeConnection("postgres", { id: "overtaken", ...TUNNELLED });
    const gate = await gateConnects(conn);
    try {
      const opening = getOrCreateProvider(conn).catch((error: unknown) => error);
      await gate.reached(1);
      const disconnects = countDisconnects(gate.connected[0] as DatabaseProvider);

      await removeProvider("overtaken");
      gate.open();
      const error = await opening;

      expect(error).toBeInstanceOf(ConnectionError);
      expect((error as Error).message).toBe(OVERTAKEN);
      expect(errorOutcome(error)).toBe("not-sent");
      expect(disconnects.count).toBe(1);
      expect(gate.connected[0]?.isConnected()).toBe(false);
      const tunnel = (await mockCreateSSHTunnel.mock.results[0]?.value) as { close: ReturnType<typeof mock> };
      expect(mockReleaseUnopenedTunnel.mock.calls).toEqual([[tunnel]]);
      expect(mockTunnelProviderOpened).not.toHaveBeenCalled();
      expect(getProviderCacheStats().size).toBe(0);
    } finally {
      gate.restore();
    }
  });

  test("an owner-scoped removal overtakes only that owner's open", async () => {
    const conn = makeConnection("postgres", { id: "overtaken-owner" });
    const gate = await gateConnects(conn);
    try {
      const alice = getOrCreateProvider(conn, {}, owned("alice-subject")).catch((error: unknown) => error);
      const bob = getOrCreateProvider(conn, {}, owned("bob-subject"));
      await gate.reached(2);

      await removeProvider("overtaken-owner", { owner: "alice-subject" });
      gate.open();

      expect((await alice) as Error).toBeInstanceOf(ConnectionError);
      const forBob = await bob;
      expect(forBob.isConnected()).toBe(true);
      expect(await getOrCreateProvider(conn, {}, owned("bob-subject"))).toBe(forBob);
      expect(getProviderCacheStats().size).toBe(1);
    } finally {
      gate.restore();
    }
  });

  test("a key-scoped removal overtakes only the open under its key", async () => {
    const record = makeConnection("postgres", { id: "overtaken-key", user: "alice", password: crypto.randomUUID() });
    const otherRecord = makeConnection("postgres", { id: "overtaken-key", user: "bob", password: crypto.randomUUID() });
    const gate = await gateConnects(record);
    try {
      const editor = getOrCreateProvider(record).catch((error: unknown) => error);
      const profiled = acquireExecutionProfileProvider(record, "agent-read-only").catch((error: unknown) => error);
      const other = getOrCreateProvider(otherRecord);
      await gate.reached(3);

      await removeProvider("overtaken-key", { key: await editorCacheKey(record) });
      gate.open();

      expect((await editor) as Error).toBeInstanceOf(ConnectionError);
      expect((await profiled) as Error).toBeInstanceOf(ConnectionError);
      expect((await other).isConnected()).toBe(true);
      expect(getProviderCacheStats()).toEqual({ size: 1, connections: ["overtaken-key"] });
      expect(getExecutionProfileCacheStats().size).toBe(0);
    } finally {
      gate.restore();
    }
  });

  test("a cache clear closes an open in flight and names one still opening at the cut", async () => {
    const conn = makeConnection("postgres", { id: "overtaken-clear" });
    const gate = await gateConnects(conn);
    try {
      const opening = getOrCreateProvider(conn).catch((error: unknown) => error);
      await gate.reached(1);
      const disconnects = countDisconnects(gate.connected[0] as DatabaseProvider);
      let cleared = false;
      const clear = clearProviderCache().then(() => {
        cleared = true;
      });
      await settle();
      // The clear waits for the open it overtook.
      expect(cleared).toBe(false);
      gate.open();
      await clear;
      expect((await opening) as Error).toBeInstanceOf(ConnectionError);
      expect(disconnects.count).toBe(1);
      expect(getProviderCacheStats().size).toBe(0);
    } finally {
      gate.restore();
    }

    // A connect that never answers is waited for until the close deadline, and named then.
    const hanging = makeConnection("postgres", { id: "still-opening" });
    const neverOpens = await gateConnects(hanging);
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    const error = spyOn(logger, "error").mockImplementation(() => {});
    const savedVersion = process.env.NEXT_PUBLIC_APP_VERSION;
    delete process.env.NEXT_PUBLIC_APP_VERSION;
    resetShutdownHooks();
    try {
      const opening = getOrCreateProvider(hanging).catch((failure: unknown) => failure);
      await neverOpens.reached(1);
      jest.useFakeTimers();
      let outcome: unknown;
      const run = closeProviderCaches().then((result) => {
        outcome = result;
      });
      await settle();
      jest.advanceTimersByTime(9_999);
      await settle();
      expect(outcome).toBeUndefined();
      jest.advanceTimersByTime(1);
      await run;
      expect(outcome).toEqual({ cut: 0, failed: 1 });
      expect(error).toHaveBeenCalledWith(
        "Provider cache close failed",
        expect.objectContaining({
          message: "Providers not closed: still-opening (PostgreSQL provider, bundled with Studio)",
        }),
        { route: "shutdown" },
      );
      expect(warn.mock.calls.map((call: unknown[]) => String(call[0]))).toContain(
        "[DB] The open of still-opening was still connecting when the caches closed, after 10000 ms; it closes itself if its connect answers.",
      );

      // Its connect answers at last: the open closes what it opened and caches nothing.
      jest.useRealTimers();
      neverOpens.open();
      expect((await opening) as Error).toBeInstanceOf(ConnectionError);
      expect(getProviderCacheStats().size).toBe(0);
    } finally {
      neverOpens.restore();
      resetShutdownHooks();
      warn.mockRestore();
      error.mockRestore();
      if (savedVersion !== undefined) process.env.NEXT_PUBLIC_APP_VERSION = savedVersion;
    }
  });

  test("a cache clear names an open its deadline ended that is still connecting at the cut", async () => {
    const hanging = makeConnection("postgres", { id: "expired-still-opening" });
    const neverOpens = await gateConnects(hanging);
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    const error = spyOn(logger, "error").mockImplementation(() => {});
    const savedVersion = process.env.NEXT_PUBLIC_APP_VERSION;
    delete process.env.NEXT_PUBLIC_APP_VERSION;
    resetShutdownHooks();
    budgetOverride = 40;
    try {
      const expired = await getOrCreateProvider(hanging).catch((failure: unknown) => failure);
      expect(expired).toBeInstanceOf(StudioTimeoutRefusal);
      expect(neverOpens.connected).toHaveLength(1);
      budgetOverride = undefined;

      jest.useFakeTimers();
      let outcome: unknown;
      const run = closeProviderCaches().then((result) => {
        outcome = result;
      });
      await settle();
      // The close waits for the expired open still connecting, as for any open in flight.
      jest.advanceTimersByTime(9_999);
      await settle();
      expect(outcome).toBeUndefined();
      jest.advanceTimersByTime(1);
      await run;
      expect(outcome).toEqual({ cut: 0, failed: 1 });
      expect(error).toHaveBeenCalledWith(
        "Provider cache close failed",
        expect.objectContaining({
          message: "Providers not closed: expired-still-opening (PostgreSQL provider, bundled with Studio)",
        }),
        { route: "shutdown" },
      );
      expect(warn.mock.calls.map((call: unknown[]) => String(call[0]))).toContain(
        "[DB] The open of expired-still-opening was still connecting when the caches closed, after 10000 ms; it closes itself if its connect answers.",
      );
    } finally {
      jest.useRealTimers();
      budgetOverride = undefined;
      neverOpens.open();
      neverOpens.restore();
      resetShutdownHooks();
      warn.mockRestore();
      error.mockRestore();
      if (savedVersion !== undefined) process.env.NEXT_PUBLIC_APP_VERSION = savedVersion;
    }
  });

  test("a cache clear names an open that connected and is still inside its own close at the cut as closing, not connecting", async () => {
    const conn = makeConnection("postgres", { id: "still-closing" });
    const gate = await gateConnects(conn);
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      let answered: unknown;
      void getOrCreateProvider(conn).then(
        (provider) => {
          answered = provider;
        },
        (failure: unknown) => {
          answered = failure;
        },
      );
      await gate.reached(1);
      (gate.connected[0] as DatabaseProvider).disconnect = () => new Promise<void>(() => {});
      jest.useFakeTimers();
      let cleared = false;
      const clear = clearProviderCache().then(() => {
        cleared = true;
      });
      await settle();
      // The connect answers 1 ms into the close, so the open's own close deadline falls 1 ms after the clear's cut.
      jest.advanceTimersByTime(1);
      gate.open();
      await settle();
      jest.advanceTimersByTime(9_999);
      // Fake timers also hold the test's own timeout, so nothing here awaits a promise that might never settle.
      await settle();
      expect(cleared).toBe(true);
      const lines = warn.mock.calls.map((call: unknown[]) => String(call[0]));
      expect(lines).toContain(
        "[DB] The open of still-closing was still closing the provider it opened when the caches closed, after 10000 ms; its close is cut at its own deadline.",
      );
      expect(lines.filter((line) => line.includes("still connecting"))).toEqual([]);

      // Its own close is cut 1 ms later, and its callers are answered.
      jest.advanceTimersByTime(1);
      await settle();
      expect(answered).toBeInstanceOf(ConnectionError);
      expect(getProviderCacheStats().size).toBe(0);
      await clear;
    } finally {
      gate.restore();
      warn.mockRestore();
    }
  });

  test("an overtaken open whose close fails is logged by its kind and code, and its callers are still answered", async () => {
    const conn = makeConnection("postgres", { id: "overtaken-close-fails" });
    const gate = await gateConnects(conn);
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      const opening = getOrCreateProvider(conn).catch((error: unknown) => error);
      await gate.reached(1);
      (gate.connected[0] as DatabaseProvider).disconnect = async () => {
        throw new ConnectionError(`pool ended by ${crypto.randomUUID()}`, "postgres");
      };
      await removeProvider("overtaken-close-fails");
      gate.open();
      expect((await opening) as Error).toBeInstanceOf(ConnectionError);
      expect(warn.mock.calls).toContainEqual([
        "[DB] A provider of overtaken-close-fails that was closed while it was opening did not close: its disconnect failed.",
        { connectionId: "overtaken-close-fails", kind: "connection", code: "CONNECTION_ERROR" },
      ]);
      expect(getProviderCacheStats().size).toBe(0);
    } finally {
      gate.restore();
      warn.mockRestore();
    }
  });

  test("an overtaken open whose close never settles is cut at the close deadline and logged", async () => {
    const conn = makeConnection("postgres", { id: "overtaken-close-hangs" });
    const gate = await gateConnects(conn);
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      let answered: unknown;
      const opening = getOrCreateProvider(conn).then(
        (provider) => {
          answered = provider;
        },
        (error: unknown) => {
          answered = error;
        },
      );
      await gate.reached(1);
      (gate.connected[0] as DatabaseProvider).disconnect = () => new Promise<void>(() => {});
      await removeProvider("overtaken-close-hangs");
      jest.useFakeTimers();
      gate.open();
      await settle();
      jest.advanceTimersByTime(9_999);
      await settle();
      expect(answered).toBeUndefined();
      jest.advanceTimersByTime(1);
      await opening;
      expect(answered).toBeInstanceOf(ConnectionError);
      expect(warn.mock.calls).toContainEqual([
        "[DB] A provider of overtaken-close-hangs that was closed while it was opening did not close: its disconnect did not finish within 10000 ms.",
        { connectionId: "overtaken-close-hangs" },
      ]);
      expect(getProviderCacheStats().size).toBe(0);
    } finally {
      gate.restore();
      warn.mockRestore();
    }
  });

  test("an overtaken open whose connect fails rejects with its own error and closes nothing", async () => {
    const conn = makeConnection("postgres", { id: "overtaken-fails" });
    const gate = await gateConnects(conn);
    try {
      const opening = getOrCreateProvider(conn).catch((error: unknown) => error);
      await gate.reached(1);
      const disconnects = countDisconnects(gate.connected[0] as DatabaseProvider);
      await removeProvider("overtaken-fails");
      const failure = new ConnectionError("The server refused the connection.", "postgres");
      gate.fail(failure);
      expect(await opening).toBe(failure);
      expect(disconnects.count).toBe(0);
      expect(getProviderCacheStats().size).toBe(0);
    } finally {
      gate.restore();
    }
  });

  /**
   * Runs a removal of each opened connection `hops` microtasks after its connect answered, for every `hops` from 0 to
   * 8, so the removal lands before the overtake check, between the check and the admission when they are apart, and
   * after the admission. Answers, per `hops`, whether the cache still holds the connection after the removal and how
   * often the provider built was closed.
   */
  async function removalAfterConnect(
    open: (conn: DatabaseConnection) => Promise<DatabaseProvider>,
    cached: () => string[],
  ): Promise<{ hops: number; cached: boolean; disconnects: number }[]> {
    const prototype = Object.getPrototypeOf(
      await createDatabaseProvider(makeConnection("postgres")),
    ) as DatabaseProvider;
    const original = prototype.connect;
    let afterConnect: (provider: DatabaseProvider) => void = () => {};
    const spy = spyOn(prototype, "connect").mockImplementation(async function (this: DatabaseProvider) {
      await original.call(this);
      afterConnect(this);
    });
    const results: { hops: number; cached: boolean; disconnects: number }[] = [];
    try {
      for (let hops = 0; hops <= 8; hops += 1) {
        const id = `overtaken-after-connect-${hops}`;
        let removal: Promise<void> = Promise.resolve();
        let disconnects: { readonly count: number } = { count: 0 };
        afterConnect = (provider) => {
          disconnects = countDisconnects(provider);
          let turn = Promise.resolve();
          for (let hop = 0; hop < hops; hop += 1) turn = turn.then(() => {});
          removal = turn.then(() => removeProvider(id));
        };
        // oxlint-disable-next-line no-await-in-loop -- each removal is timed in microtasks from its own connect, so the opens run one at a time.
        await open(makeConnection("postgres", { id })).catch(() => null);
        // oxlint-disable-next-line no-await-in-loop -- as above: the next open starts once this removal ended.
        await removal;
        results.push({ hops, cached: cached().includes(id), disconnects: disconnects.count });
      }
    } finally {
      spy.mockRestore();
    }
    return results;
  }

  test("an open that settles while the caches close is closed once, admits nothing and answers not-sent, in either cache", async () => {
    const slow = await getOrCreateProvider(makeConnection("sqlite", { id: "closing-slowly", database: ":memory:" }));
    const slowDisconnect = slow.disconnect.bind(slow);
    let releaseSlow: () => void = () => {};
    const slowGate = new Promise<void>((resolve) => {
      releaseSlow = resolve;
    });
    slow.disconnect = async () => {
      await slowGate;
      await slowDisconnect();
    };
    const editorConn = makeConnection("postgres", { id: "opened-while-closing" });
    const profiledConn = makeConnection("postgres", { id: "acquired-while-closing" });
    const gate = await gateConnects(editorConn);
    try {
      let cleared = false;
      const clear = clearProviderCache().then(() => {
        cleared = true;
      });
      await settle();
      const editor = getOrCreateProvider(editorConn).catch((error: unknown) => error);
      const profiled = acquireExecutionProfileProvider(profiledConn, "agent-read-only").catch(
        (error: unknown) => error,
      );
      await gate.reached(2);
      const disconnects = gate.connected.map((provider) => countDisconnects(provider));
      gate.open();

      const answers = await Promise.all([editor, profiled]);
      // Both answered while the close still waits on the slow provider.
      expect(cleared).toBe(false);
      for (const answer of answers) {
        expect(answer).toBeInstanceOf(ConnectionError);
        expect((answer as Error).message).toBe(OVERTAKEN);
        expect(errorOutcome(answer)).toBe("not-sent");
      }
      expect(disconnects.map((counter) => counter.count)).toEqual([1, 1]);
      expect(getProviderCacheStats().size).toBe(0);
      expect(getExecutionProfileCacheStats().size).toBe(0);

      releaseSlow();
      await clear;
      expect(disconnects.map((counter) => counter.count)).toEqual([1, 1]);

      // Once the close ended, an open is admitted as before.
      expect((await getOrCreateProvider(editorConn)).isConnected()).toBe(true);
      expect(getProviderCacheStats()).toEqual({ size: 1, connections: ["opened-while-closing"] });
    } finally {
      releaseSlow();
      gate.restore();
    }
  });

  const NOTHING_ADMITTED = Array.from({ length: 9 }, (_, hops) => ({ hops, cached: false, disconnects: 1 }));

  test("a removal at any microtask after the connect answered leaves no editor provider admitted, and closes it once", async () => {
    const results = await removalAfterConnect(
      (conn) => getOrCreateProvider(conn),
      () => getProviderCacheStats().connections,
    );
    expect(results).toEqual(NOTHING_ADMITTED);
  });

  test("a removal at any microtask after the connect answered leaves no execution-profile provider admitted, and closes it once", async () => {
    const results = await removalAfterConnect(
      (conn) => acquireExecutionProfileProvider(conn, "agent-read-only"),
      () => getExecutionProfileCacheStats().connections,
    );
    expect(results).toEqual(NOTHING_ADMITTED);
  });
});

describe("editorCacheKey and findCachedEditorEntry", () => {
  const owned = (owner: string): EditorExecutionContext => ({ owner, ownerPoolMax: 3 });
  /** The legacy provider of the editor entry cached under `connection`'s id and `frame`, or null where none is. */
  const cachedProviderOf = (connection: DatabaseConnection, frame: string) => {
    const entry = findCachedEditorEntry(connection.id, frame);
    return entry === null ? null : entry.opened.form === "provider" ? entry.opened.provider : entry;
  };

  test("editorCacheKey is the frame getOrCreateProvider caches under, and findCachedEditorEntry answers the entry cached there", async () => {
    // The transaction route records the key a governed begin resolved and later looks the entry up by it, to roll
    // back a transaction whose credential changed; both only work if this key is the one the provider is cached under.
    const writer = makeConnection("postgres", { id: "seed:orders", user: "writer", password: "write-secret" });
    const reader = makeConnection("postgres", { id: "seed:orders", user: "reader", password: "read-secret" });

    const provider = await getOrCreateProvider(writer, {}, owned("alice-subject"));

    expect(cachedProviderOf(writer, await editorCacheKey(writer, owned("alice-subject")))).toBe(provider);
    // Another credential, another owner, or no owner at all names another key, under which nothing is cached.
    expect(cachedProviderOf(writer, await editorCacheKey(reader, owned("alice-subject")))).toBeNull();
    expect(cachedProviderOf(writer, await editorCacheKey(writer, owned("bob-subject")))).toBeNull();
    expect(cachedProviderOf(writer, await editorCacheKey(writer))).toBeNull();
    // A lookup opens nothing.
    expect(getProviderCacheStats().size).toBe(1);
  });

  test("editorCacheKey refuses a connection without an id, as getOrCreateProvider does", async () => {
    const refusal = await editorCacheKey(makeConnection("postgres", { id: "" }), owned("alice-subject")).catch(
      (error: unknown) => error,
    );

    expect(refusal).toBeInstanceOf(DatabaseConfigError);
    expect((refusal as Error).message).toBe("Connection ID is required");
  });
});

// ─── removeProvider ────────────────────────────────────────────────────────

describe("removeProvider", () => {
  test("removes provider from cache and calls disconnect", async () => {
    const conn = makeConnection("sqlite");
    const provider = await getOrCreateProvider(conn);
    expect(provider.isConnected()).toBe(true);

    await removeProvider(conn.id);

    const stats = getProviderCacheStats();
    expect(stats.size).toBe(0);
    expect(stats.connections).not.toContain("test-sqlite");
  });

  test("calls closeSSHTunnel", async () => {
    const conn = makeConnection("sqlite");
    await getOrCreateProvider(conn);
    await removeProvider(conn.id);
    expect(mockCloseSSHTunnel).toHaveBeenCalledWith(conn.id);
  });

  test("logs and continues when disconnect fails during removal", async () => {
    const conn = makeConnection("sqlite", { id: "remove-disconnect-err", database: ":memory:" });
    const provider = await getOrCreateProvider(conn);
    provider.disconnect = async () => {
      throw new Error("disconnect failed");
    };

    // Should not throw — the error is caught and logged
    await removeProvider("remove-disconnect-err");
    expect(getProviderCacheStats().size).toBe(0);
  });

  test("the shared entries of a connection are disconnected beside each other, each leaving the cache once its own disconnect answers", async () => {
    // One connection id opened with two credentials holds two shared entries in the writable cache.
    const first = makeConnection("postgres", { id: "remove-beside", password: "first" });
    const second = makeConnection("postgres", { id: "remove-beside", password: "second" });
    const providers = [await getOrCreateProvider(first), await getOrCreateProvider(second)];
    expect(providers[0]).not.toBe(providers[1]);
    expect(getProviderCacheStats().size).toBe(2);

    const started: number[] = [];
    const releases: (() => void)[] = [];
    let releasingAll = false;
    providers.forEach((provider, index) => {
      provider.disconnect = () =>
        new Promise<void>((resolve) => {
          started.push(index);
          if (releasingAll) resolve();
          else releases.push(resolve);
        });
    });

    let removed = false;
    const removal = removeProvider("remove-beside").then(() => {
      removed = true;
    });
    const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
    try {
      await tick();

      // Both disconnects have started while neither has answered, and the removal waits for both.
      expect(started.toSorted()).toEqual([0, 1]);
      expect(removed).toBe(false);
      expect(getProviderCacheStats().size).toBe(2);

      releases[0]();
      await tick();
      expect(removed).toBe(false);
      expect(getProviderCacheStats().size).toBe(1);

      releases[1]();
      await removal;
      expect(getProviderCacheStats().size).toBe(0);
      expect(mockCloseSSHTunnel).toHaveBeenCalledWith("remove-beside");
    } finally {
      // Every held disconnect is released, and one started after an earlier one answered answers at once, so the
      // removal ends whatever the assertions above found.
      releasingAll = true;
      for (const release of releases) release();
      await removal;
    }
  });

  test("logs and continues when SSH tunnel close fails", async () => {
    mockCloseSSHTunnel.mockImplementationOnce(async () => {
      throw new Error("tunnel close failed");
    });

    // Should not throw — the error is caught and logged
    await removeProvider("no-such-connection");
    expect(mockCloseSSHTunnel).toHaveBeenCalledWith("no-such-connection");
  });

  /** Makes `provider`'s disconnect reject with `failure`. */
  const failsToDisconnect = (provider: DatabaseProvider, failure: Error) => {
    provider.disconnect = async () => {
      throw failure;
    };
  };

  test("a shared and a profiled provider's failed disconnect are logged withheld when their text holds the connection's credential, and as their own text when it holds none", async () => {
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      const password = randomUUID();
      const secret = makeConnection("postgres", { id: "remove-secret", password });
      const clean = makeConnection("postgres", { id: "remove-clean" });
      failsToDisconnect(await getOrCreateProvider(secret), echoing(password));
      failsToDisconnect(await acquireExecutionProfileProvider(secret, "agent-read-only"), echoing(password));
      failsToDisconnect(await getOrCreateProvider(clean), new Error("disconnect failed"));
      failsToDisconnect(
        await acquireExecutionProfileProvider(clean, "agent-read-only"),
        new Error("disconnect failed"),
      );

      await removeProvider("remove-secret");
      await removeProvider("remove-clean");

      expect(warn.mock.calls).toEqual([
        ["Error disconnecting provider remove-secret", { connectionId: "remove-secret", error: withheldLine("Error") }],
        [
          "Error disconnecting profiled provider remove-secret",
          { connectionId: "remove-secret", error: withheldLine("Error") },
        ],
        [
          "Error disconnecting provider remove-clean",
          { connectionId: "remove-clean", error: "Error: disconnect failed" },
        ],
        [
          "Error disconnecting profiled provider remove-clean",
          { connectionId: "remove-clean", error: "Error: disconnect failed" },
        ],
      ]);
      expect(JSON.stringify(warn.mock.calls)).not.toContain(password);
    } finally {
      warn.mockRestore();
    }
  });

  test("a profiled provider's failed disconnect that holds the agent credential is logged withheld", async () => {
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      const agentPassword = randomUUID();
      const conn = makeConnection("postgres", { id: "remove-agent", agentUser: "agent_ro", agentPassword });
      failsToDisconnect(await acquireExecutionProfileProvider(conn, "agent-read-only"), echoing(agentPassword));

      await removeProvider("remove-agent");

      expect(warn.mock.calls).toEqual([
        [
          "Error disconnecting profiled provider remove-agent",
          { connectionId: "remove-agent", error: withheldLine("Error") },
        ],
      ]);
      expect(JSON.stringify(warn.mock.calls)).not.toContain(agentPassword);
    } finally {
      warn.mockRestore();
    }
  });

  test("a failed disconnect is logged withheld for every form of the connection's credential", async () => {
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      const password = randomUUID();
      const forms = secretForms([password]);
      const ids = forms.map((_form, index) => `forms-${index}`);
      const providers = await Promise.all(
        ids.map((id) => getOrCreateProvider(makeConnection("postgres", { id, password }))),
      );
      providers.forEach((provider, index) => failsToDisconnect(provider, new Error(`server said ${forms[index]}`)));

      await Promise.all(ids.map((id) => removeProvider(id)));

      expect(forms.length).toBeGreaterThan(1);
      expect(
        (warn.mock.calls as [string, { connectionId: string; error: string }][])
          .map(([line, context]) => [line, context.connectionId, context.error])
          .sort(),
      ).toEqual(ids.map((id) => [`Error disconnecting provider ${id}`, id, withheldLine("Error")]).sort());
      const logged = JSON.stringify(warn.mock.calls);
      expect(forms.filter((form) => logged.includes(form))).toEqual([]);
    } finally {
      warn.mockRestore();
    }
  });
});

// ─── removeProvider with an owner scope (docs/GOVERNANCE.md#per-user-providers) ───
//
// Under governance one user's disconnect must not tear down another user's providers, so the disconnect route names
// the caller as the owner and only that owner's entries go. The SSH tunnel is shared by every entry of a connection,
// so a scoped removal closes it only once nothing serves the connection, as the idle sweep does. The unscoped removal
// above is what every install without governance calls, and it is unchanged.

describe("removeProvider with an owner scope", () => {
  const owned = (owner: string): EditorExecutionContext => ({ owner, ownerPoolMax: 3 });
  const TUNNEL: SSHTunnelConfig = {
    enabled: true,
    host: "bastion.example.com",
    port: 22,
    username: "tunnel",
    authMethod: "password",
    password: "example-only-tunnel-password",
  };

  test("removeProvider with an owner scope removes only that owner's entries", async () => {
    const conn = makeConnection("postgres", { id: "seed:orders", sshTunnel: TUNNEL });
    const alice = await getOrCreateProvider(conn, {}, owned("alice-subject"));
    const aliceAgent = await acquireExecutionProfileProvider(conn, "agent-read-only", {}, owned("alice-subject"));
    const bob = await getOrCreateProvider(conn, {}, owned("bob-subject"));
    const bobAgent = await acquireExecutionProfileProvider(conn, "agent-read-only", {}, owned("bob-subject"));
    const shared = await getOrCreateProvider(conn);
    const bobBilling = await getOrCreateProvider(
      makeConnection("postgres", { id: "seed:billing" }),
      {},
      owned("bob-subject"),
    );

    await removeProvider("seed:orders", { owner: "bob-subject" });

    // Bob's providers of the connection are gone, his editor provider and his profiled one alike.
    expect([bob.isConnected(), bobAgent.isConnected()]).toEqual([false, false]);
    // Alice's, the one every caller without an owner shares, and Bob's provider of another connection stay open.
    expect([alice.isConnected(), aliceAgent.isConnected(), shared.isConnected(), bobBilling.isConnected()]).toEqual([
      true,
      true,
      true,
      true,
    ]);
    expect(getProviderCacheStats().connections.sort()).toEqual(["seed:billing", "seed:orders", "seed:orders"]);
    expect(getExecutionProfileCacheStats()).toEqual({ size: 1, connections: ["seed:orders"] });
    // Alice is served her own provider again rather than a new one, so nothing of hers was reopened.
    expect(await getOrCreateProvider(conn, {}, owned("alice-subject"))).toBe(alice);
    // The tunnel still serves Alice and the shared entry.
    expect(mockCloseSSHTunnel).not.toHaveBeenCalled();
  });

  test("an owner scope closes the connection's SSH tunnel only once no entry serves the connection", async () => {
    const conn = makeConnection("postgres", { id: "seed:orders", sshTunnel: TUNNEL });
    await getOrCreateProvider(conn, {}, owned("alice-subject"));
    await acquireExecutionProfileProvider(conn, "agent-read-only", {}, owned("bob-subject"));

    // Bob's profiled entry still reaches the connection through the tunnel.
    await removeProvider("seed:orders", { owner: "alice-subject" });
    expect(mockCloseSSHTunnel).not.toHaveBeenCalled();

    // Bob's removal takes the last entry, so the tunnel goes with it, and a failing close is logged, not thrown.
    mockCloseSSHTunnel.mockImplementationOnce(async () => {
      throw new Error("tunnel close failed");
    });
    await removeProvider("seed:orders", { owner: "bob-subject" });
    expect(mockCloseSSHTunnel).toHaveBeenCalledTimes(1);
    expect(mockCloseSSHTunnel).toHaveBeenCalledWith("seed:orders");
    expect(getProviderCacheStats().size).toBe(0);
    expect(getExecutionProfileCacheStats().size).toBe(0);
  });

  test("an owner scope leaves the one handle of a single-writer file, which every owner shares", async () => {
    // A provider per user on such an engine would be a second handle on one file, so the factory opens one handle for
    // every owner and records no owner on it (`providerOwner`): one user's disconnect must not close it under the rest.
    const dir = mkdtempSync(join(tmpdir(), "libredb-factory-owner-scope-"));
    try {
      const conn = makeConnection("libredb", { id: "seed:local", database: join(dir, "shared.libredb") });
      const handle = await getOrCreateProvider(conn, {}, owned("alice-subject"));

      await removeProvider("seed:local", { owner: "alice-subject" });

      expect(handle.isConnected()).toBe(true);
      expect(await getOrCreateProvider(conn, {}, owned("bob-subject"))).toBe(handle);
    } finally {
      await clearProviderCache();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test.each([
    ["{}", {}],
    ["{ owner: undefined }", { owner: undefined }],
    ["{ owner: 7 }", { owner: 7 }],
  ])("a scope without an owner string, %s, is refused before anything is removed", async (_label, scope) => {
    // Matching on a missing owner would remove the entries every caller shares, which is not what a scope promises.
    const conn = makeConnection("postgres", { id: "seed:orders" });
    const alice = await getOrCreateProvider(conn, {}, owned("alice-subject"));
    const shared = await getOrCreateProvider(conn);

    const refusal: unknown = await removeProvider("seed:orders", scope as { owner: string }).catch(
      (error: unknown) => error,
    );

    expect(refusal).toBeInstanceOf(DatabaseConfigError);
    expect((refusal as Error).message).toContain("owner");
    expect([alice.isConnected(), shared.isConnected()]).toEqual([true, true]);
    expect(mockCloseSSHTunnel).not.toHaveBeenCalled();
  });
});

// ─── removeProvider with a key scope (docs/SECURITY.md, note 0.9) ────────────
//
// Without governance every caller of a connection shares its provider, so a disconnect cannot be scoped by owner. The
// disconnect route resolves the caller's own record instead and removes only the entries that record's key names
// (`editorCacheKey`): its editor entry, and its execution-profile entries, which are cached under the same key with the
// profile framed onto it. The key frames the server and the credentials, so naming another user's connection id closes
// nothing of theirs. The SSH tunnel serves every entry of the connection, so it closes only once nothing serves it.

describe("removeProvider with a key scope", () => {
  const TUNNEL: SSHTunnelConfig = {
    enabled: true,
    host: "bastion.example.com",
    port: 22,
    username: "tunnel",
    authMethod: "password",
    password: "example-only-tunnel-password",
  };

  test("removeProvider with a key scope removes only the entry its key names", async () => {
    const alice = makeConnection("postgres", { id: "conn-orders", user: "alice", password: "a-pw", sshTunnel: TUNNEL });
    const bob = makeConnection("postgres", { id: "conn-orders", user: "bob", password: "b-pw", sshTunnel: TUNNEL });
    const billing = makeConnection("postgres", { id: "conn-billing", user: "bob", password: "b-pw" });
    const alicesProvider = await getOrCreateProvider(alice);
    const bobsProvider = await getOrCreateProvider(bob);
    const billingProvider = await getOrCreateProvider(billing);

    await removeProvider("conn-orders", { key: await editorCacheKey(bob) });

    expect(bobsProvider.isConnected()).toBe(false);
    expect([alicesProvider.isConnected(), billingProvider.isConnected()]).toEqual([true, true]);
    // Alice is served her own provider again rather than a new one, and her entry keeps the tunnel open.
    expect(await getOrCreateProvider(alice)).toBe(alicesProvider);
    expect(mockCloseSSHTunnel).not.toHaveBeenCalled();

    // A key names an entry of one connection only: under another connection's id it removes nothing.
    await removeProvider("conn-billing", { key: await editorCacheKey(alice) });
    expect([alicesProvider.isConnected(), billingProvider.isConnected()]).toEqual([true, true]);

    // Alice's own key takes the last entry of the connection, so the tunnel goes with it.
    await removeProvider("conn-orders", { key: await editorCacheKey(alice) });
    expect(alicesProvider.isConnected()).toBe(false);
    expect(mockCloseSSHTunnel).toHaveBeenCalledTimes(1);
    expect(mockCloseSSHTunnel).toHaveBeenCalledWith("conn-orders");
    expect(getProviderCacheStats().connections).toEqual(["conn-billing"]);
  });

  test("a key scope removes the profiled entries of the record its key names, and nothing of another record's", async () => {
    // An execution profile caches a record's provider under that record's editor key with the profile framed onto it
    // (`profiledCacheKey`). A removal by the key must take those entries too, or they and the tunnel they reach the
    // connection through stay open until the idle sweep.
    const alice = makeConnection("postgres", { id: "conn-orders", user: "alice", password: "a-pw", sshTunnel: TUNNEL });
    const bob = makeConnection("postgres", { id: "conn-orders", user: "bob", password: "b-pw", sshTunnel: TUNNEL });
    const alicesEditor = await getOrCreateProvider(alice);
    const alicesAgents = [
      await acquireExecutionProfileProvider(alice, "agent-read-only"),
      await acquireExecutionProfileProvider(alice, "agent-operations"),
      await acquireExecutionProfileProvider(alice, "agent-handover"),
    ];
    const bobsEditor = await getOrCreateProvider(bob);
    const bobsAgent = await acquireExecutionProfileProvider(bob, "agent-read-only");

    await removeProvider("conn-orders", { key: await editorCacheKey(alice) });

    // Alice's editor entry goes, and so does her entry under every profile.
    expect([alicesEditor, ...alicesAgents].map((provider) => provider.isConnected())).toEqual([
      false,
      false,
      false,
      false,
    ]);
    // Bob's record names other keys, so his editor and profiled entries stay, and the tunnel they share stays open.
    expect([bobsEditor.isConnected(), bobsAgent.isConnected()]).toEqual([true, true]);
    expect(getProviderCacheStats()).toEqual({ size: 1, connections: ["conn-orders"] });
    expect(getExecutionProfileCacheStats()).toEqual({ size: 1, connections: ["conn-orders"] });
    expect(mockCloseSSHTunnel).not.toHaveBeenCalled();

    // Bob's key takes the last entries of the connection, his profiled one included, so the tunnel closes with them.
    await removeProvider("conn-orders", { key: await editorCacheKey(bob) });
    expect([bobsEditor.isConnected(), bobsAgent.isConnected()]).toEqual([false, false]);
    expect(getProviderCacheStats().size).toBe(0);
    expect(getExecutionProfileCacheStats().size).toBe(0);
    expect(mockCloseSSHTunnel).toHaveBeenCalledTimes(1);
    expect(mockCloseSSHTunnel).toHaveBeenCalledWith("conn-orders");
  });

  test.each([
    ["{ key: 7 }", { key: 7 }],
    ["an owner and a key", { owner: "alice-subject", key: "conn-orders" }],
  ])(
    "a scope that names no single owner or key string, %s, is refused before anything is removed",
    async (_label, scope) => {
      const conn = makeConnection("postgres", { id: "conn-orders" });
      const provider = await getOrCreateProvider(conn);

      const refusal: unknown = await removeProvider("conn-orders", scope as { key: string }).catch(
        (error: unknown) => error,
      );

      expect(refusal).toBeInstanceOf(DatabaseConfigError);
      expect((refusal as Error).message).toContain("key");
      expect(provider.isConnected()).toBe(true);
      expect(mockCloseSSHTunnel).not.toHaveBeenCalled();
    },
  );
});

// ─── Teardown of an owned provider (docs/GOVERNANCE.md#per-user-providers) ───
//
// When a reload of the governance snapshot takes a grant away or changes it, the loader removes that subject's
// providers of the connection (src/lib/governance/snapshot.ts), and an owned provider is torn down rather than only
// disconnected: its cache entry goes first, so no request is handed it on the way out, an open transaction is rolled
// back within 5 s, and the disconnect is waited for at most 10 s before the pool is abandoned with a log line, because
// pg's `end()` waits for every checked-out client and a client stuck in a statement never comes back. A provider every
// caller shares keeps the path the tests above pin.

describe("teardown of an owned provider", () => {
  const owned = (owner: string): EditorExecutionContext => ({ owner, ownerPoolMax: 3 });
  /** Lets every pending promise settle: bun's fake timers leave setImmediate real. */
  const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
  const hangs = (): Promise<void> => new Promise<void>(() => {});
  let warn: ReturnType<typeof spyOn>;
  let info: ReturnType<typeof spyOn>;
  /** Studio's version as the environment held it; each test here runs without one unless it sets its own. */
  let savedVersion: string | undefined;

  beforeEach(() => {
    warn = spyOn(logger, "warn").mockImplementation(() => {});
    info = spyOn(logger, "info").mockImplementation(() => {});
    savedVersion = process.env.NEXT_PUBLIC_APP_VERSION;
    delete process.env.NEXT_PUBLIC_APP_VERSION;
  });

  afterEach(() => {
    jest.useRealTimers();
    warn.mockRestore();
    info.mockRestore();
    if (savedVersion === undefined) delete process.env.NEXT_PUBLIC_APP_VERSION;
    else process.env.NEXT_PUBLIC_APP_VERSION = savedVersion;
  });

  /**
   * Gives `provider` an open transaction, as a transaction provider holds one, whose rollback records in `events` how
   * many providers the writable cache still held when it ran, and then runs `rollback`.
   */
  function openTransaction(
    provider: DatabaseProvider,
    events: string[],
    rollback: () => Promise<void> = async () => {},
  ): void {
    let open = true;
    Object.assign(provider, {
      isInTransaction: () => open,
      rollbackTransaction: async () => {
        events.push(`rollback, ${getProviderCacheStats().size} cached`);
        await rollback();
        open = false;
      },
    });
  }

  /** Makes `provider`'s disconnect record the same in `events`, then run `disconnect`. */
  function recordDisconnect(
    provider: DatabaseProvider,
    events: string[],
    disconnect: () => Promise<void> = async () => {},
  ): void {
    provider.disconnect = async () => {
      events.push(`disconnect, ${getProviderCacheStats().size} cached`);
      await disconnect();
    };
  }

  /** The first argument of every call `spy` saw, which is the line each log call writes. */
  const lines = (spy: ReturnType<typeof spyOn>): string[] => spy.mock.calls.map((call: unknown[]) => String(call[0]));

  test("teardown of an owned provider in a transaction rolls back, removes the entry before disconnecting, and returns within 15 s when disconnect hangs", async () => {
    const conn = makeConnection("postgres", { id: "seed:orders" });
    const provider = await getOrCreateProvider(conn, {}, owned("alice-subject"));
    const events: string[] = [];
    openTransaction(provider, events);
    recordDisconnect(provider, events, hangs);
    jest.useFakeTimers();

    let returned = false;
    const removal = removeProvider("seed:orders", { owner: "alice-subject" }).then(() => {
      returned = true;
    });
    await settle();

    // The entry went first, so neither the rollback nor the disconnect ran on a provider a request could still be
    // handed, and the transaction was rolled back before the provider was closed.
    expect(events).toEqual(["rollback, 0 cached", "disconnect, 0 cached"]);
    expect(lines(info)).toContain(
      "[DB] Rolled back the open transaction of an owned provider of seed:orders before closing it.",
    );
    // The disconnect never answers: it is waited for 10 s, so the teardown ends within the 15 s a rollback and a
    // disconnect may take together, and the pool is abandoned with a line that says so.
    jest.advanceTimersByTime(9_999);
    await settle();
    expect(returned).toBe(false);
    jest.advanceTimersByTime(1);
    await removal;
    expect(lines(warn)).toEqual([
      "[DB] Abandoned the pool of owned provider seed:orders: its disconnect did not finish within 10000 ms.",
    ]);
    expect(getProviderCacheStats().size).toBe(0);
  });

  test("a rollback that does not finish within 5 s is given up, the provider is still disconnected, and the teardown ends by 15 s", async () => {
    const provider = await getOrCreateProvider(
      makeConnection("postgres", { id: "seed:orders" }),
      {},
      owned("alice-subject"),
    );
    const events: string[] = [];
    openTransaction(provider, events, hangs);
    recordDisconnect(provider, events, hangs);
    jest.useFakeTimers();

    let returned = false;
    const removal = removeProvider("seed:orders", { owner: "alice-subject" }).then(() => {
      returned = true;
    });
    await settle();
    expect(events).toEqual(["rollback, 0 cached"]);

    jest.advanceTimersByTime(5_000);
    await settle();
    expect(events).toEqual(["rollback, 0 cached", "disconnect, 0 cached"]);
    jest.advanceTimersByTime(9_999);
    await settle();
    expect(returned).toBe(false);
    jest.advanceTimersByTime(1);
    await removal;
    expect(lines(warn)).toEqual([
      "[DB] The open transaction of an owned provider of seed:orders did not roll back within 5000 ms, so the provider is closed with it open.",
      "[DB] Abandoned the pool of owned provider seed:orders: its disconnect did not finish within 10000 ms.",
    ]);
  });

  test("a rollback that fails is logged, and the provider is still disconnected", async () => {
    const provider = await getOrCreateProvider(
      makeConnection("postgres", { id: "seed:orders" }),
      {},
      owned("alice-subject"),
    );
    const events: string[] = [];
    openTransaction(provider, events, async () => {
      throw new Error("Connection terminated unexpectedly");
    });
    recordDisconnect(provider, events);

    await removeProvider("seed:orders", { owner: "alice-subject" });

    expect(events).toEqual(["rollback, 0 cached", "disconnect, 0 cached"]);
    expect(warn.mock.calls).toEqual([
      [
        "[DB] The open transaction of an owned provider of seed:orders failed to roll back, so the provider is closed with it open.",
        { connectionId: "seed:orders", error: "Error: Connection terminated unexpectedly" },
      ],
    ]);
  });

  test("a provider whose transaction state throws is logged as a failed rollback and still disconnected", async () => {
    // The provider's defect, as a throwing hasRunsInFlight is for the idle sweep: it must not leave the provider open.
    const provider = await getOrCreateProvider(
      makeConnection("postgres", { id: "seed:orders" }),
      {},
      owned("alice-subject"),
    );
    const events: string[] = [];
    openTransaction(provider, events);
    Object.assign(provider, {
      isInTransaction: () => {
        throw new Error("transaction state unreadable");
      },
    });
    recordDisconnect(provider, events);

    await removeProvider("seed:orders", { owner: "alice-subject" });

    expect(events).toEqual(["disconnect, 0 cached"]);
    expect(lines(warn)).toEqual([
      "[DB] The open transaction of an owned provider of seed:orders failed to roll back, so the provider is closed with it open.",
    ]);
  });

  test("an owned provider without an open transaction, or without a transaction session at all, is only disconnected, and a failing disconnect is logged", async () => {
    const postgres = await getOrCreateProvider(
      makeConnection("postgres", { id: "seed:orders" }),
      {},
      owned("alice-subject"),
    );
    const redis = await getOrCreateProvider(
      makeConnection("redis", { id: "seed:orders", port: 6379, database: "0" }),
      {},
      owned("alice-subject"),
    );
    const events: string[] = [];
    openTransaction(postgres, events);
    Object.assign(postgres, { isInTransaction: () => false });
    recordDisconnect(postgres, events, async () => {
      throw new Error("pool already ended");
    });
    expect("rollbackTransaction" in redis).toBe(false);
    recordDisconnect(redis, events);

    await removeProvider("seed:orders", { owner: "alice-subject" });

    // Each left the cache just before its own disconnect: the Redis entry was still there at the first one.
    expect(events).toEqual(["disconnect, 1 cached", "disconnect, 0 cached"]);
    expect(warn.mock.calls).toEqual([
      [
        "[DB] Error disconnecting owned provider seed:orders",
        { connectionId: "seed:orders", error: "Error: pool already ended" },
      ],
    ]);
    expect(lines(info).some((line) => line.includes("Rolled back"))).toBe(false);
  });

  test("an owned provider's failed rollback and failed disconnect are logged withheld when their text holds the connection's credential", async () => {
    const password = randomUUID();
    const provider = await getOrCreateProvider(
      makeConnection("postgres", { id: "seed:orders", password }),
      {},
      owned("alice-subject"),
    );
    const events: string[] = [];
    openTransaction(provider, events, async () => {
      throw echoing(password);
    });
    recordDisconnect(provider, events, async () => {
      throw echoing(password);
    });

    await removeProvider("seed:orders", { owner: "alice-subject" });

    expect(events).toEqual(["rollback, 0 cached", "disconnect, 0 cached"]);
    expect(warn.mock.calls).toEqual([
      [
        "[DB] The open transaction of an owned provider of seed:orders failed to roll back, so the provider is closed with it open.",
        { connectionId: "seed:orders", error: withheldLine("Error") },
      ],
      [
        "[DB] Error disconnecting owned provider seed:orders",
        { connectionId: "seed:orders", error: withheldLine("Error") },
      ],
    ]);
    expect(JSON.stringify(warn.mock.calls)).not.toContain(password);
  });

  test("an owner's profiled provider is torn down with its editor provider, and the shared provider keeps today's path", async () => {
    const conn = makeConnection("postgres", { id: "seed:orders" });
    const editor = await getOrCreateProvider(conn, {}, owned("alice-subject"));
    const agent = await acquireExecutionProfileProvider(conn, "agent-read-only", {}, owned("alice-subject"));
    const shared = await getOrCreateProvider(conn);
    const events: string[] = [];
    openTransaction(editor, events);
    recordDisconnect(editor, events);
    agent.disconnect = async () => {
      events.push(`agent disconnect, ${getExecutionProfileCacheStats().size} profiled`);
    };
    // Without a scope every entry of the connection goes: the shared one is disconnected while it is still cached,
    // as before owners existed, and the owned ones are torn down.
    shared.disconnect = async () => {
      events.push(`shared disconnect, ${getProviderCacheStats().size} cached`);
    };

    await removeProvider("seed:orders");

    // The owned editor entry was deleted before its rollback, while the shared one was still cached when it was
    // disconnected. The owned teardown runs beside the shared disconnect, so only its own order is pinned.
    expect(events).toContain("rollback, 1 cached");
    expect(events).toContain("shared disconnect, 1 cached");
    expect(events).toContain("agent disconnect, 0 profiled");
    expect(events.indexOf("rollback, 1 cached")).toBeLessThan(
      events.findIndex((event) => event.startsWith("disconnect")),
    );
    expect(events).toHaveLength(4);
    expect(getProviderCacheStats().size).toBe(0);
    expect(getExecutionProfileCacheStats().size).toBe(0);
    expect(mockCloseSSHTunnel).toHaveBeenCalledWith("seed:orders");
  });

  test("the idle sweep tears down an idle owned provider, rolling back its open transaction, and evicts a shared one as before", async () => {
    const conn = makeConnection("postgres", { id: "seed:orders" });
    const editor = await getOrCreateProvider(conn, {}, owned("alice-subject"));
    const agent = await acquireExecutionProfileProvider(conn, "agent-read-only", {}, owned("alice-subject"));
    const shared = await getOrCreateProvider(makeConnection("sqlite", { id: "idle-shared", database: ":memory:" }));
    const events: string[] = [];
    openTransaction(editor, events);
    recordDisconnect(editor, events);
    openTransaction(agent, events);
    agent.disconnect = async () => {
      events.push(`agent disconnect, ${getExecutionProfileCacheStats().size} profiled`);
    };
    shared.disconnect = async () => {
      events.push(`shared disconnect, ${getProviderCacheStats().size} cached`);
    };

    expect(await evictIdleProviders(0)).toBe(3);

    // The shared entry is disconnected first and deleted after, as the sweep always did; each owned entry is deleted
    // before its transaction is rolled back and it is disconnected.
    expect(events).toEqual([
      "rollback, 1 cached",
      "disconnect, 1 cached",
      "shared disconnect, 1 cached",
      "rollback, 0 cached",
      "agent disconnect, 0 profiled",
    ]);
    expect(getProviderCacheStats().size).toBe(0);
    expect(getExecutionProfileCacheStats().size).toBe(0);
    expect(mockCloseSSHTunnel).toHaveBeenCalledWith("seed:orders");
  });

  test("clearProviderCache tears down every owned provider, rolling back an open transaction, beside the shared ones", async () => {
    const conn = makeConnection("postgres", { id: "seed:orders" });
    const editor = await getOrCreateProvider(conn, {}, owned("alice-subject"));
    const agent = await acquireExecutionProfileProvider(conn, "agent-read-only", {}, owned("bob-subject"));
    const shared = await getOrCreateProvider(conn);
    const events: string[] = [];
    openTransaction(editor, events);
    recordDisconnect(editor, events);
    agent.disconnect = async () => {
      events.push("agent disconnect");
    };
    shared.disconnect = async () => {
      events.push("shared disconnect");
    };

    await clearProviderCache();

    // Every entry leaves its cache as its teardown starts: the shared one was still cached when the owned one's rollback
    // started, and gone by the time the owned one disconnected.
    expect(events.sort()).toEqual([
      "agent disconnect",
      "disconnect, 0 cached",
      "rollback, 1 cached",
      "shared disconnect",
    ]);
    expect(getProviderCacheStats().size).toBe(0);
    expect(getExecutionProfileCacheStats().size).toBe(0);
  });

  test("a shared provider in a transaction is rolled back before it is closed when the caches close", async () => {
    const shared = await getOrCreateProvider(makeConnection("postgres", { id: "seed:shared" }));
    const profiled = await acquireExecutionProfileProvider(
      makeConnection("postgres", { id: "seed:shared-agent" }),
      "agent-read-only",
    );
    const events: string[] = [];
    openTransaction(shared, events);
    recordDisconnect(shared, events);
    profiled.disconnect = async () => {
      events.push(`profiled disconnect, ${getExecutionProfileCacheStats().size} profiled`);
    };

    await clearProviderCache();

    // Its entry went first, as an owned one's does, and the transaction was rolled back before the pool closed. The
    // profiled provider closes beside it, so only the shared provider's own order is pinned.
    expect(events.filter((event) => !event.startsWith("profiled"))).toEqual([
      "rollback, 0 cached",
      "disconnect, 0 cached",
    ]);
    expect(events).toContain("profiled disconnect, 0 profiled");
    expect(lines(info)).toContain(
      "[DB] Rolled back the open transaction of a shared provider of seed:shared before closing it.",
    );
    expect(lines(warn)).toEqual([]);
  });

  test("a shared provider whose disconnect never settles is cut at 10 s and named", async () => {
    const shared = await getOrCreateProvider(makeConnection("postgres", { id: "seed:shared-hangs" }));
    recordDisconnect(shared, [], hangs);
    const error = spyOn(logger, "error").mockImplementation(() => {});
    resetShutdownHooks();
    try {
      jest.useFakeTimers();
      let outcome: unknown;
      const run = closeProviderCaches().then((result) => {
        outcome = result;
      });
      await settle();
      jest.advanceTimersByTime(9_999);
      await settle();
      expect(outcome).toBeUndefined();
      jest.advanceTimersByTime(1);
      await run;
      expect(outcome).toEqual({ cut: 0, failed: 1 });
      expect(error).toHaveBeenCalledWith(
        "Provider cache close failed",
        expect.objectContaining({
          message: "Providers not closed: seed:shared-hangs (PostgreSQL provider, bundled with Studio)",
        }),
        { route: "shutdown" },
      );
      expect(lines(warn)).toEqual([
        "[DB] Abandoned the pool of shared provider seed:shared-hangs: its disconnect did not finish within 10000 ms.",
      ]);
      expect(getProviderCacheStats().size).toBe(0);
    } finally {
      resetShutdownHooks();
      error.mockRestore();
    }

    // Outside the shutdown the same cut lets the clear resolve, within the 15 s a rollback and a close may take.
    const again = await getOrCreateProvider(makeConnection("postgres", { id: "seed:shared-hangs" }));
    recordDisconnect(again, [], hangs);
    let cleared = false;
    const clear = clearProviderCache().then(() => {
      cleared = true;
    });
    await settle();
    jest.advanceTimersByTime(10_000);
    await clear;
    expect(cleared).toBe(true);
  });

  test("a shared provider whose rollback never settles is cut at 5 s and still closed", async () => {
    const shared = await getOrCreateProvider(makeConnection("postgres", { id: "seed:shared-rollback-hangs" }));
    const events: string[] = [];
    openTransaction(shared, events, hangs);
    recordDisconnect(shared, events);
    jest.useFakeTimers();
    let cleared = false;
    const clear = clearProviderCache().then(() => {
      cleared = true;
    });
    await settle();
    expect(events).toEqual(["rollback, 0 cached"]);
    jest.advanceTimersByTime(4_999);
    await settle();
    expect(events).toEqual(["rollback, 0 cached"]);
    jest.advanceTimersByTime(1);
    await clear;
    expect(cleared).toBe(true);
    expect(events).toEqual(["rollback, 0 cached", "disconnect, 0 cached"]);
    expect(lines(warn)).toEqual([
      "[DB] The open transaction of a shared provider of seed:shared-rollback-hangs did not roll back within 5000 ms, so the provider is closed with it open.",
    ]);
  });

  test("a shared provider whose rollback fails is logged and still closed", async () => {
    const shared = await getOrCreateProvider(makeConnection("postgres", { id: "seed:shared-rollback-fails" }));
    const events: string[] = [];
    openTransaction(shared, events, async () => {
      throw new Error("Connection terminated unexpectedly");
    });
    recordDisconnect(shared, events);

    await clearProviderCache();

    expect(events).toEqual(["rollback, 0 cached", "disconnect, 0 cached"]);
    expect(warn.mock.calls).toEqual([
      [
        "[DB] The open transaction of a shared provider of seed:shared-rollback-fails failed to roll back, so the provider is closed with it open.",
        { connectionId: "seed:shared-rollback-fails", error: "Error: Connection terminated unexpectedly" },
      ],
    ]);
  });

  test("a shared provider's failed rollback at the cache close is logged withheld when its text holds the connection's credential", async () => {
    const password = randomUUID();
    const shared = await getOrCreateProvider(
      makeConnection("postgres", { id: "seed:shared-rollback-secret", password }),
    );
    const events: string[] = [];
    openTransaction(shared, events, async () => {
      throw echoing(password);
    });
    recordDisconnect(shared, events);

    await clearProviderCache();

    expect(events).toEqual(["rollback, 0 cached", "disconnect, 0 cached"]);
    expect(warn.mock.calls).toEqual([
      [
        "[DB] The open transaction of a shared provider of seed:shared-rollback-secret failed to roll back, so the provider is closed with it open.",
        { connectionId: "seed:shared-rollback-secret", error: withheldLine("Error") },
      ],
    ]);
    expect(JSON.stringify(warn.mock.calls)).not.toContain(password);
  });

  test("the providers not closed at shutdown are named with their author and Studio's version", async () => {
    process.env.NEXT_PUBLIC_APP_VERSION = "9.9.9-named";
    const shared = await getOrCreateProvider(makeConnection("sqlite", { id: "named-shared", database: ":memory:" }));
    const failure = new Error("disconnect failed");
    shared.disconnect = () => Promise.reject(failure);
    const error = spyOn(logger, "error").mockImplementation(() => {});
    const consoleError = spyOn(console, "error").mockImplementation(() => {});
    resetShutdownHooks();
    try {
      expect(await closeProviderCaches()).toEqual({ cut: 0, failed: 1 });
      expect(error).toHaveBeenCalledWith(
        "Provider cache close failed",
        expect.objectContaining({
          message: "Providers not closed: named-shared (SQLite provider, bundled with Studio 9.9.9-named)",
        }),
        { route: "shutdown" },
      );
      expect(consoleError).toHaveBeenCalledWith("[DB] Error disconnecting provider", "named-shared", String(failure));
    } finally {
      resetShutdownHooks();
      error.mockRestore();
      consoleError.mockRestore();
    }
  });

  test("the close the factory registers for the shutdown rejects naming each provider whose close failed, while clearProviderCache resolves", async () => {
    const shared = await getOrCreateProvider(makeConnection("sqlite", { id: "shutdown-shared", database: ":memory:" }));
    const failedRollback = await getOrCreateProvider(
      makeConnection("postgres", { id: "seed:orders" }),
      {},
      owned("alice-subject"),
    );
    const closes = await getOrCreateProvider(
      makeConnection("postgres", { id: "seed:fine" }),
      {},
      owned("alice-subject"),
    );
    const failure = new Error("disconnect failed");
    shared.disconnect = () => Promise.reject(failure);
    const events: string[] = [];
    openTransaction(failedRollback, events, async () => {
      throw new Error("Connection terminated unexpectedly");
    });
    recordDisconnect(failedRollback, events);
    recordDisconnect(closes, events);
    const error = spyOn(logger, "error").mockImplementation(() => {});
    const consoleError = spyOn(console, "error").mockImplementation(() => {});

    resetShutdownHooks();
    try {
      expect(await closeProviderCaches()).toEqual({ cut: 0, failed: 1 });
      expect(error).toHaveBeenCalledWith(
        "Provider cache close failed",
        expect.objectContaining({
          message:
            "Providers not closed: shutdown-shared (SQLite provider, bundled with Studio), seed:orders (PostgreSQL provider, bundled with Studio)",
        }),
        { route: "shutdown" },
      );
      expect(consoleError).toHaveBeenCalledWith(
        "[DB] Error disconnecting provider",
        "shutdown-shared",
        String(failure),
      );
      expect(getProviderCacheStats().size).toBe(0);

      // Outside the shutdown the same failures are logged and the clear resolves, as an embedder's call expects.
      const again = await getOrCreateProvider(
        makeConnection("sqlite", { id: "shutdown-shared", database: ":memory:" }),
      );
      again.disconnect = () => Promise.reject(failure);
      expect(await clearProviderCache()).toBeUndefined();
      expect(getProviderCacheStats().size).toBe(0);
    } finally {
      resetShutdownHooks();
      error.mockRestore();
      consoleError.mockRestore();
    }
  });

  test("the close the factory registers for the shutdown names an owned provider whose rollback or disconnect timed out or failed, and a profiled one whose close failed", async () => {
    const postgres = (id: string) => makeConnection("postgres", { id });
    const rollbackHangs = await getOrCreateProvider(postgres("seed:rollback-hangs"), {}, owned("alice-subject"));
    const disconnectHangs = await getOrCreateProvider(postgres("seed:disconnect-hangs"), {}, owned("alice-subject"));
    const disconnectFails = await getOrCreateProvider(postgres("seed:disconnect-fails"), {}, owned("alice-subject"));
    const closes = await getOrCreateProvider(postgres("seed:fine"), {}, owned("alice-subject"));
    const profiledOwned = await acquireExecutionProfileProvider(
      postgres("seed:profiled-owned"),
      "agent-read-only",
      {},
      owned("alice-subject"),
    );
    const profiledShared = await acquireExecutionProfileProvider(postgres("seed:profiled-shared"), "agent-read-only");
    const events: string[] = [];
    openTransaction(rollbackHangs, events, hangs);
    recordDisconnect(rollbackHangs, events);
    recordDisconnect(disconnectHangs, events, hangs);
    recordDisconnect(disconnectFails, events, async () => {
      throw new Error("pool already ended");
    });
    recordDisconnect(closes, events);
    recordDisconnect(profiledOwned, events, async () => {
      throw new Error("pool already ended");
    });
    const failure = new Error("disconnect failed");
    profiledShared.disconnect = () => Promise.reject(failure);
    const error = spyOn(logger, "error").mockImplementation(() => {});
    const consoleError = spyOn(console, "error").mockImplementation(() => {});

    resetShutdownHooks();
    try {
      jest.useFakeTimers();
      let outcome: unknown;
      const run = closeProviderCaches().then((result) => {
        outcome = result;
      });
      await settle();
      // The rollback is given up at 5 s, and the hanging disconnect at 10 s, inside the 15 s the closes may take.
      jest.advanceTimersByTime(5_000);
      await settle();
      jest.advanceTimersByTime(5_000);
      await run;

      expect(outcome).toEqual({ cut: 0, failed: 1 });
      expect(error).toHaveBeenCalledWith(
        "Provider cache close failed",
        expect.objectContaining({
          message:
            "Providers not closed: seed:rollback-hangs (PostgreSQL provider, bundled with Studio), seed:disconnect-hangs (PostgreSQL provider, bundled with Studio), seed:disconnect-fails (PostgreSQL provider, bundled with Studio), seed:profiled-owned (PostgreSQL provider, bundled with Studio), seed:profiled-shared (PostgreSQL provider, bundled with Studio)",
        }),
        { route: "shutdown" },
      );
      expect(consoleError).toHaveBeenCalledWith(
        "[DB] Error disconnecting profiled provider",
        "seed:profiled-shared",
        String(failure),
      );
      expect(getProviderCacheStats().size).toBe(0);
      expect(getExecutionProfileCacheStats().size).toBe(0);
    } finally {
      resetShutdownHooks();
      error.mockRestore();
      consoleError.mockRestore();
    }
  });

  test("the factory registers its owner-scoped removal, so the governance loader reaches this cache from another bundle", async () => {
    const conn = makeConnection("postgres", { id: "seed:orders" });
    const alice = await getOrCreateProvider(conn, {}, owned("alice-subject"));
    const bob = await getOrCreateProvider(conn, {}, owned("bob-subject"));

    await removeOwnerProviders("seed:orders", "bob-subject");

    expect([alice.isConnected(), bob.isConnected()]).toEqual([true, false]);
    expect(getProviderCacheStats()).toEqual({ size: 1, connections: ["seed:orders"] });
  });
});

// ─── clearProviderCache ────────────────────────────────────────────────────

describe("clearProviderCache", () => {
  test("clears all cached providers and disconnects each", async () => {
    const d1 = makeConnection("sqlite", { id: "sqlite-a" });
    const d2 = makeConnection("sqlite", { id: "sqlite-b" });

    const prov1 = await getOrCreateProvider(d1);
    const prov2 = await getOrCreateProvider(d2);

    expect(getProviderCacheStats().size).toBe(2);

    await clearProviderCache();

    expect(getProviderCacheStats().size).toBe(0);
    expect(prov1.isConnected()).toBe(false);
    expect(prov2.isConnected()).toBe(false);
  });

  /*
   * `connection.id` is a string the caller typed - that is this file's other security group and
   * the whole of GHSA-3wh2-8x78-jfw4 - so every log line that INTERPOLATES one is a place a
   * caller writes into the log. A newline forges a whole entry; `createDatabaseProvider` has
   * sanitized `type` and `name` for that reason since long before this.
   */
  test("a connection id cannot forge a log line when a disconnect rejects", async () => {
    const forged = 'evil%s\n[DB] Creating admin provider for "prod"';
    const provider = await getOrCreateProvider(makeConnection("sqlite", { id: forged, database: ":memory:" }));
    provider.disconnect = async () => {
      throw new Error("disconnect failed");
    };

    const calls: unknown[][] = [];
    const realError = console.error;
    console.error = (...args: unknown[]) => void calls.push(args);
    try {
      await clearProviderCache();
    } finally {
      console.error = realError;
    }

    // The control: the line was written, and it named this connection.
    const mine = calls.filter((args) => args.some((arg) => String(arg).includes("evil")));
    expect(mine).toHaveLength(1);
    expect(mine.flat().every((arg) => !String(arg).includes("\n"))).toBe(true);

    /*
     * The id is an ARGUMENT, never part of the first one. `console.error`'s first argument is a
     * format string, so an id carrying `%s` would otherwise consume the error beside it - which
     * is what `js/tainted-format-string` names, and what stripping control characters does not
     * address. A constant first argument cannot be a format attack at all.
     */
    expect(String(mine[0]![0])).not.toContain("evil");
  });

  test("a shared and a profiled provider's failed disconnect are logged with Studio's withheld sentence when their text holds the connection's credential", async () => {
    const password = randomUUID();
    const conn = makeConnection("postgres", { id: "clear-secret", password });
    const editor = await getOrCreateProvider(conn);
    const agent = await acquireExecutionProfileProvider(conn, "agent-read-only");
    editor.disconnect = () => Promise.reject(echoing(password));
    agent.disconnect = () => Promise.reject(echoing(password));
    const consoleError = spyOn(console, "error").mockImplementation(() => {});
    try {
      await clearProviderCache();

      expect(consoleError.mock.calls).toEqual([
        ["[DB] Error disconnecting provider", "clear-secret", withheldLine("Error")],
        ["[DB] Error disconnecting profiled provider", "clear-secret", withheldLine("Error")],
      ]);
      expect(consoleError.mock.calls.flat().some((arg) => String(arg).includes(password))).toBe(false);
    } finally {
      consoleError.mockRestore();
    }
  });

  test("logs and continues when a provider disconnect rejects during clear", async () => {
    const conn = makeConnection("sqlite", { id: "clear-disconnect-err", database: ":memory:" });
    const provider = await getOrCreateProvider(conn);
    provider.disconnect = async () => {
      throw new Error("disconnect failed");
    };

    // Should not throw — rejections are caught per provider
    await clearProviderCache();
    expect(getProviderCacheStats().size).toBe(0);
  });
});

// ─── getProviderCacheStats ─────────────────────────────────────────────────

describe("getProviderCacheStats", () => {
  test("returns correct size and connection IDs", async () => {
    expect(getProviderCacheStats()).toEqual({ size: 0, connections: [] });

    await getOrCreateProvider(makeConnection("sqlite", { id: "sqlite-x" }));
    await getOrCreateProvider(makeConnection("sqlite", { id: "sqlite-y" }));
    await getOrCreateProvider(makeConnection("sqlite", { id: "sqlite-z" }));

    const stats = getProviderCacheStats();
    expect(stats.size).toBe(3);
    expect(stats.connections).toContain("sqlite-x");
    expect(stats.connections).toContain("sqlite-y");
    expect(stats.connections).toContain("sqlite-z");
  });
});

// ─── evictIdleProviders ──────────────────────────────────────────────────

describe("evictIdleProviders", () => {
  test("evicts providers idle longer than maxIdleMs", async () => {
    await getOrCreateProvider(makeConnection("sqlite", { id: "idle-a" }));
    await getOrCreateProvider(makeConnection("sqlite", { id: "idle-b" }));

    expect(getProviderCacheStats().size).toBe(2);

    // Use maxIdleMs=0 so all providers are considered idle immediately
    const evicted = await evictIdleProviders(0);
    expect(evicted).toBe(2);
    expect(getProviderCacheStats().size).toBe(0);
  });

  test("does not evict recently used providers", async () => {
    await getOrCreateProvider(makeConnection("sqlite", { id: "fresh-a" }));

    // Use a very large maxIdleMs — nothing should be evicted
    const evicted = await evictIdleProviders(999_999_999);
    expect(evicted).toBe(0);
    expect(getProviderCacheStats().size).toBe(1);
  });

  test("returns 0 when cache is empty", async () => {
    const evicted = await evictIdleProviders(0);
    expect(evicted).toBe(0);
  });

  test("closes SSH tunnel for evicted providers", async () => {
    await getOrCreateProvider(makeConnection("sqlite", { id: "tunnel-evict" }));
    await evictIdleProviders(0);
    expect(mockCloseSSHTunnel).toHaveBeenCalledWith("tunnel-evict");
  });

  test("a tunnel that fails to close does not stop the sweep from evicting", async () => {
    await getOrCreateProvider(makeConnection("sqlite", { id: "tunnel-close-fails" }));
    await getOrCreateProvider(makeConnection("sqlite", { id: "tunnel-after" }));
    mockCloseSSHTunnel.mockImplementationOnce(async () => {
      throw new AggregateError([new Error("channel closed")], "Failed to close 1 SSH tunnel(s)");
    });

    expect(await evictIdleProviders(0)).toBe(2);
    expect(getProviderCacheStats().size).toBe(0);
    expect(mockCloseSSHTunnel).toHaveBeenCalledWith("tunnel-after");
  });

  test("handles disconnect errors gracefully during eviction", async () => {
    const conn = makeConnection("sqlite", { id: "err-evict" });
    const provider = await getOrCreateProvider(conn);
    // Make disconnect throw
    const origDisconnect = provider.disconnect.bind(provider);
    provider.disconnect = async () => {
      await origDisconnect();
      throw new Error("disconnect failed");
    };

    // Should not throw — errors are caught internally
    const evicted = await evictIdleProviders(0);
    expect(evicted).toBe(1);
    expect(getProviderCacheStats().size).toBe(0);
  });

  test("an idle entry whose provider reports a run in flight is kept, then evicted once it reports none", async () => {
    const info = spyOn(console, "info").mockImplementation(() => {});
    try {
      const provider = await getOrCreateProvider(makeConnection("sqlite", { id: "busy-a" }));
      let busy = true;
      const disconnect = spyOn(provider, "disconnect");
      Object.assign(provider, { hasRunsInFlight: () => busy });

      expect(await evictIdleProviders(0)).toBe(0);
      expect(getProviderCacheStats().size).toBe(1);
      expect(disconnect).not.toHaveBeenCalled();
      expect(mockCloseSSHTunnel).not.toHaveBeenCalledWith("busy-a");
      const kept = info.mock.calls
        .map((call) => call.join(" "))
        .filter((line) => line.includes("reports a run in flight"));
      expect(kept).toHaveLength(1);
      expect(kept[0]).toContain("busy-a");

      busy = false;
      expect(await evictIdleProviders(0)).toBe(1);
      expect(getProviderCacheStats().size).toBe(0);
      expect(mockCloseSSHTunnel).toHaveBeenCalledWith("busy-a");
    } finally {
      info.mockRestore();
    }
  });

  test("a fresh entry's hasRunsInFlight is never called", async () => {
    const provider = await getOrCreateProvider(makeConnection("sqlite", { id: "fresh-busy" }));
    const asked = mock(() => true);
    Object.assign(provider, { hasRunsInFlight: asked });
    expect(await evictIdleProviders(999_999_999)).toBe(0);
    expect(asked).not.toHaveBeenCalled();
  });

  test("of two idle entries whose first one's hasRunsInFlight throws, both are evicted and one error names the first", async () => {
    const error = spyOn(console, "error").mockImplementation(() => {});
    try {
      const first = await getOrCreateProvider(makeConnection("sqlite", { id: "throws-a" }));
      await getOrCreateProvider(makeConnection("sqlite", { id: "plain-b" }));
      Object.assign(first, {
        hasRunsInFlight: () => {
          throw new Error("registry exploded");
        },
      });
      expect(await evictIdleProviders(0)).toBe(2);
      expect(getProviderCacheStats().size).toBe(0);
      const lines = error.mock.calls
        .map((call) => call.join(" "))
        .filter((line) => line.includes("hasRunsInFlight() threw"));
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain("throws-a");
      expect(lines[0]).toContain("registry exploded");
    } finally {
      error.mockRestore();
    }
  });

  test("a hasRunsInFlight that throws a text holding the connection's credential is logged withheld", async () => {
    const error = spyOn(console, "error").mockImplementation(() => {});
    try {
      const password = randomUUID();
      const provider = await getOrCreateProvider(makeConnection("postgres", { id: "throws-secret", password }));
      Object.assign(provider, {
        hasRunsInFlight: () => {
          throw echoing(password);
        },
      });

      expect(await evictIdleProviders(0)).toBe(1);
      expect(getProviderCacheStats().size).toBe(0);
      const lines = error.mock.calls
        .map((call) => call.join(" "))
        .filter((line) => line.includes("hasRunsInFlight() threw"));
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain("throws-secret");
      expect(lines[0]).toContain(withheldErrorMessage("Error"));
      expect(error.mock.calls.flat().some((arg) => String(arg).includes(password))).toBe(false);
    } finally {
      error.mockRestore();
    }
  });

  test("an idle provider's and an idle profiled provider's failed disconnect are logged withheld when their text holds the connection's credential, and as their own text when it holds none", async () => {
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    const info = spyOn(logger, "info").mockImplementation(() => {});
    try {
      const password = randomUUID();
      const secret = makeConnection("postgres", { id: "idle-secret", password });
      const clean = makeConnection("postgres", { id: "idle-clean" });
      const fails = (provider: DatabaseProvider, failure: Error) => {
        provider.disconnect = async () => {
          throw failure;
        };
      };
      fails(await getOrCreateProvider(secret), echoing(password));
      fails(await getOrCreateProvider(clean), new Error("socket already gone"));
      fails(await acquireExecutionProfileProvider(secret, "agent-read-only"), echoing(password));
      fails(await acquireExecutionProfileProvider(clean, "agent-read-only"), new Error("socket already gone"));

      expect(await evictIdleProviders(0)).toBe(4);

      expect(warn.mock.calls).toEqual([
        [
          "[DB] Error disconnecting idle provider idle-secret",
          { connectionId: "idle-secret", error: withheldLine("Error") },
        ],
        [
          "[DB] Error disconnecting idle provider idle-clean",
          { connectionId: "idle-clean", error: "Error: socket already gone" },
        ],
        [
          "[DB] Error disconnecting idle profiled provider idle-secret",
          { connectionId: "idle-secret", error: withheldLine("Error") },
        ],
        [
          "[DB] Error disconnecting idle profiled provider idle-clean",
          { connectionId: "idle-clean", error: "Error: socket already gone" },
        ],
      ]);
      expect(JSON.stringify(warn.mock.calls)).not.toContain(password);
    } finally {
      warn.mockRestore();
      info.mockRestore();
    }
  });
});

// ─── idle sweep timer ─────────────────────────────────────────────────────

describe("idle sweep timer", () => {
  test("sweep interval callback invokes evictIdleProviders", async () => {
    const originalSetInterval = globalThis.setInterval;
    let sweepCallback: (() => void) | undefined;
    globalThis.setInterval = ((handler: () => void) => {
      sweepCallback = handler;
      // Return a real (far-future) timer so unref/clearInterval behave normally
      return originalSetInterval(() => {}, 2_147_000_000);
    }) as typeof globalThis.setInterval;

    try {
      // Cache is empty (beforeEach), so this starts a fresh sweep timer
      await getOrCreateProvider(makeConnection("sqlite", { id: "sweep-cb", database: ":memory:" }));
      expect(sweepCallback).toBeDefined();

      // Fire the captured sweep callback; the default idle timeout evicts nothing
      sweepCallback?.();
      await new Promise((resolve) => setTimeout(resolve, 1));
      expect(getProviderCacheStats().size).toBe(1);
    } finally {
      globalThis.setInterval = originalSetInterval;
      await clearProviderCache();
    }
  });
});

// ─── importing the factory ────────────────────────────────────────────────
// The import above ran under NODE_ENV=production with the process listeners diffed around it.

describe("importing the factory", () => {
  test("importing the factory adds no SIGTERM or SIGINT listener, even under NODE_ENV=production", () => {
    expect(sigtermListenersAdded).toEqual([]);
    expect(sigintListenersAdded).toEqual([]);
  });

  test("the factory registers the close of its caches with the shutdown registry, and running it empties both caches", async () => {
    await getOrCreateProvider(makeConnection("sqlite", { id: "shutdown-shared", database: ":memory:" }));
    await acquireExecutionProfileProvider(makeConnection("postgres", { id: "shutdown-profiled" }), "agent-read-only");
    expect(getProviderCacheStats().size).toBe(1);
    expect(getExecutionProfileCacheStats().size).toBe(1);

    resetShutdownHooks();
    try {
      expect(await closeProviderCaches()).toEqual({ cut: 0, failed: 0 });
      expect(getProviderCacheStats().size).toBe(0);
      expect(getExecutionProfileCacheStats().size).toBe(0);
    } finally {
      resetShutdownHooks();
    }
  });
});

// ─── executionContextFor: what each profile opens its provider under (#1614) ──────

describe("executionContextFor", () => {
  test("all three profiles open read-only, and only the two that send statements say they do", () => {
    expect(executionContextFor("agent-read-only")).toEqual({
      readOnly: true,
      sendsStatements: true,
      allowExternalFileAccess: false,
    });
    expect(executionContextFor("agent-operations")).toEqual({
      readOnly: true,
      sendsStatements: false,
      allowExternalFileAccess: false,
    });
    expect(executionContextFor("agent-handover")).toEqual({
      readOnly: true,
      sendsStatements: true,
      allowExternalFileAccess: false,
    });
  });

  test("the file-access posture is the requester's, and an absent one reads as denied", () => {
    expect(executionContextFor("agent-read-only", { allowExternalFileAccess: true }).allowExternalFileAccess).toBe(
      true,
    );
    expect(executionContextFor("agent-operations", { allowExternalFileAccess: true }).allowExternalFileAccess).toBe(
      true,
    );
    expect(executionContextFor("agent-handover", { allowExternalFileAccess: false }).allowExternalFileAccess).toBe(
      false,
    );
    expect(executionContextFor("agent-read-only", {}).allowExternalFileAccess).toBe(false);
  });

  test("an unknown profile is refused rather than defaulted, an inherited property name included", () => {
    // A lookup that read `toString` or `constructor` off the table would answer a context with no `readOnly` in it,
    // which is the editor's writable reach under a profile's name.
    for (const profile of ["agent-read-write", "toString", "constructor", "__proto__"]) {
      let error: unknown = null;
      try {
        executionContextFor(profile as never);
      } catch (caught) {
        error = caught;
      }
      expect(error).toBeInstanceOf(ExecutionProfileError);
      expect((error as InstanceType<typeof ExecutionProfileError>).reasonCode).toBe("UNSUPPORTED_PROFILE");
    }
  });
});

// ─── acquireExecutionProfileProvider — agent read-only profile (#328) ──────

/**
 * Runs `body` with PostgreSQL's `queryReadOnly` shadowed by `undefined` on its prototype, so an engine on the review
 * record has a provider with no read-only statement path, and restores the prototype afterwards.
 */
async function withoutPostgresReadOnlyPath<T>(body: () => Promise<T>): Promise<T> {
  const { PostgresProvider } = await import("@/lib/db/providers/sql/postgres");
  const prototype = PostgresProvider.prototype as unknown as { queryReadOnly?: unknown };
  const own = Object.getOwnPropertyDescriptor(prototype, "queryReadOnly");
  Object.defineProperty(prototype, "queryReadOnly", { value: undefined, configurable: true, writable: true });
  try {
    return await body();
  } finally {
    if (own === undefined) delete prototype.queryReadOnly;
    else Object.defineProperty(prototype, "queryReadOnly", own);
  }
}

describe("acquireExecutionProfileProvider", () => {
  const pgConn = (overrides: Partial<DatabaseConnection> = {}) =>
    makeConnection("postgres", { id: "pg-profile", ...overrides });

  /**
   * Deterministic clock for the two cross-cache eviction assertions below.
   *
   * Those tests need one cache entry to be older than `evictIdleProviders`'
   * threshold while the other is younger. Sleeping for the gap makes that a race
   * with CI scheduling jitter from BOTH sides: any delay between the second
   * acquisition and the evict call ages the younger entry past the threshold too,
   * and then both entries evict for a reason unrelated to the invariant under
   * test. Both cache entries are stamped from `Date.now()` (the `set` calls in
   * `getOrCreateProvider` and `acquireExecutionProfileProvider`) and compared
   * against it in `evictIdleProviders`, so freezing it makes the age gap exact
   * instead of probable — and keeps a security-relevant suite free of a flake
   * class that would train maintainers to re-run it.
   *
   * This does NOT control the idle sweep: `startIdleSweep` runs on a real
   * `setInterval` and is unaffected. Deliberately a local patch rather than
   * bun:test's `setSystemTime`, which also moves `new Date()` — the narrower
   * blast radius matches this file's other stub-and-restore helpers.
   */
  function installFakeClock(): { advance: (ms: number) => void; restore: () => void } {
    const realNow = Date.now;
    let current = realNow();
    Date.now = () => current;
    return {
      advance: (ms: number) => {
        current += ms;
      },
      restore: () => {
        Date.now = realNow;
      },
    };
  }

  test("acquires a dedicated provider without touching the shared writable cache", async () => {
    const shared = await getOrCreateProvider(pgConn());
    const statsBefore = getProviderCacheStats();

    const agent = await acquireExecutionProfileProvider(pgConn(), "agent-read-only");

    expect(agent).not.toBe(shared);
    expect(getProviderCacheStats()).toEqual(statsBefore);
    expect(getExecutionProfileCacheStats().size).toBe(1);
  });

  test("caches per (connection id, profile) and reuses the dedicated instance", async () => {
    const first = await acquireExecutionProfileProvider(pgConn(), "agent-read-only");
    const second = await acquireExecutionProfileProvider(pgConn(), "agent-read-only");

    expect(second).toBe(first);
    expect(getExecutionProfileCacheStats()).toEqual({ size: 1, connections: ["pg-profile"] });
    expect(getProviderCacheStats().size).toBe(0);
  });

  test("shared-cache acquisitions leave the profile cache untouched", async () => {
    await getOrCreateProvider(pgConn());
    expect(getExecutionProfileCacheStats().size).toBe(0);
  });

  test("re-acquires when the cached profile provider is disconnected", async () => {
    const first = await acquireExecutionProfileProvider(pgConn(), "agent-read-only");
    await first.disconnect();

    const second = await acquireExecutionProfileProvider(pgConn(), "agent-read-only");

    expect(second).not.toBe(first);
    expect(second.isConnected()).toBe(true);
  });

  test("refuses an unknown execution profile (fail closed)", async () => {
    const error: unknown = await acquireExecutionProfileProvider(pgConn(), "agent-read-write" as never).catch(
      (e: unknown) => e,
    );

    expect(error).toBeInstanceOf(ExecutionProfileError);
    expect((error as InstanceType<typeof ExecutionProfileError>).reasonCode).toBe("UNSUPPORTED_PROFILE");
    expect(getExecutionProfileCacheStats().size).toBe(0);
  });

  test.each(["agent-read-only", "agent-handover"] as const)(
    "refuses %s on an engine on the review record whose provider implements no read-only statement path, before connecting it, and query() is never the fallback",
    async (profile) => {
      // The method is a second precondition beside the review record, for both profiles that send statements: an engine
      // the record lists is still refused when its provider has no `queryReadOnly`, never served `query()`, and the
      // provider is never connected, so no pool or session is opened with the agent's credential and left behind.
      const { PostgresProvider } = await import("@/lib/db/providers/sql/postgres");
      const connect = spyOn(PostgresProvider.prototype, "connect");
      try {
        const error: unknown = await withoutPostgresReadOnlyPath(() =>
          acquireExecutionProfileProvider(pgConn({ id: `pg-no-read-only-path-${profile}` }), profile).catch(
            (e: unknown) => e,
          ),
        );

        expect(error).toBeInstanceOf(ExecutionProfileError);
        expect((error as InstanceType<typeof ExecutionProfileError>).reasonCode).toBe(
          "PROFILE_UNSUPPORTED_BY_PROVIDER",
        );
        expect((error as Error).message).toBe(
          'Provider type "postgres" implements no read-only statement path (queryReadOnly)',
        );
        expect(connect).not.toHaveBeenCalled();
        expect(getExecutionProfileCacheStats().size).toBe(0);
      } finally {
        connect.mockRestore();
      }
    },
  );

  test("trino refuses an executed plan before anything is sent, the gate the explain-analyze descriptor's capability check is not", async () => {
    // `sql.explain.analyze` requires only `supportsExplain`, which Trino declares for the editor's Explain button, so
    // the refusal of a plan execution on Trino's agent path is the provider's statement fence: only a SELECT is sent.
    expect(sqlExplainAnalyzeDescriptor.requiredCapabilities).toEqual(["supportsExplain"]);
    const provider = await createDatabaseProvider(
      makeConnection("trino", { port: 8080, database: "tpch" }),
      {},
      { readOnly: true, sendsStatements: true },
    );
    if (provider.queryReadOnly === undefined) throw new Error("no queryReadOnly");
    const sent: string[] = [];
    Object.assign(provider, {
      ensureConnected: () => undefined,
      transport: { query: async (statement: string) => sent.push(statement) },
    });
    const error: unknown = await provider
      .queryReadOnly("EXPLAIN ANALYZE SELECT 1", AGENT_BUDGET)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RefusedBeforeSendError);
    expect(sent).toEqual([]);
  });

  test("serves the SAME engine under the operations profile, whose open proves nothing", async () => {
    // Both directions of the workflow-aware engine gate, on one connection. The
    // restriction is a property of the PROFILE, not of the factory: `agent-read-only`
    // sends model-authored statements and is served only where the engine can bound
    // one, while `agent-operations` sends none and calls the curated reporting methods
    // every provider implements. Asserting them together is what keeps a later
    // simplification from collapsing the two. Redis proves an ACL user of the agent's own
    // only for an acquisition that sends statements, so a connection naming none is refused
    // there and still grounds a plan under the operations profile.
    // A Redis database is a number: the shared fixture's "testdb" is refused at connect.
    const connection = makeConnection("redis", { id: "redis-operations", database: "0", user: "" });

    const refused: unknown = await acquireExecutionProfileProvider(connection, "agent-read-only").catch(
      (e: unknown) => e,
    );
    expect(refused).toBeInstanceOf(ExecutionProfileError);
    expect((refused as InstanceType<typeof ExecutionProfileError>).reasonCode).toBe("PROFILE_SERVER_UNENFORCED");

    const provider = await acquireExecutionProfileProvider(connection, "agent-operations");

    expect(provider.isConnected()).toBe(true);
    await expect(
      provider.queryReadOnly?.("DBSIZE", { maxResultRows: 1, maxResultBytes: 1024, statementTimeoutMs: 1000 }),
    ).rejects.toThrow("Read-only execution requires a provider opened under the agent read-only profile");
    // It is still a PROFILED acquisition: the operations path may not be handed the
    // editor's writable pool, which is the invariant the profiled cache carries.
    expect(getExecutionProfileCacheStats().size).toBe(1);
  });

  test("the hand-over profile takes the same engine gate, and caches apart from the run's own", async () => {
    // #373 review. `agent-handover` serves the editor replay of a statement a run
    // already answered with, so it SENDS a statement and is refused on an engine off the
    // review record, as `agent-read-only` is. Its own key in the profiled cache is the
    // other half: two profiles are two entries, so a later change to one path's lifecycle
    // cannot reach the other, and neither is ever the editor's writable pool. The method
    // precondition for both profiles is held by the test "refuses %s on an engine on the
    // review record whose provider implements no read-only statement path, before connecting
    // it, and query() is never the fallback".
    const refused: unknown = await acquireExecutionProfileProvider(
      makeConnection("spark", { id: "spark-handover" }),
      "agent-handover",
    ).catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(ExecutionProfileError);
    expect((refused as InstanceType<typeof ExecutionProfileError>).reasonCode).toBe("PROFILE_ENGINE_NOT_REVIEWED");

    const agent = await acquireExecutionProfileProvider(pgConn(), "agent-read-only");
    const handover = await acquireExecutionProfileProvider(pgConn(), "agent-handover");

    expect(typeof handover.queryReadOnly).toBe("function");
    expect(handover).not.toBe(agent);
    expect(getExecutionProfileCacheStats().size).toBe(2);
  });

  test("opens each profile's provider under its own context, and only a statement-sending one is told it sends statements", async () => {
    // A provider that proves its statement boundary at open (MongoDB) keys that proof on the flag, so the flag
    // has to arrive in the context the provider is built with: all three profiles carry `readOnly`, so a proof
    // read off it would refuse the operations profile, which sends no statement. The spy constructs the real
    // class, so it records the argument and changes nothing else about the open.
    const postgres = await import("@/lib/db/providers/sql/postgres");
    const RealProvider = postgres.PostgresProvider;
    // bun types a spied class as `Mock<never>`, since a class has no call signature, hence the cast.
    const constructed = spyOn(postgres, "PostgresProvider").mockImplementation(function (
      ...args: ConstructorParameters<typeof RealProvider>
    ) {
      return new RealProvider(...args);
    } as never);
    try {
      const operations = await acquireExecutionProfileProvider(pgConn(), "agent-operations");
      const readOnly = await acquireExecutionProfileProvider(pgConn(), "agent-read-only");
      const handover = await acquireExecutionProfileProvider(pgConn(), "agent-handover");

      // The factory adds the process's egress decision to every context it hands a provider (FND-2 slice 2b).
      const egress = egressDecision();
      expect(constructed.mock.calls.map((call) => (call as unknown[])[2])).toEqual([
        { readOnly: true, sendsStatements: false, allowExternalFileAccess: false, egress },
        { readOnly: true, sendsStatements: true, allowExternalFileAccess: false, egress },
        { readOnly: true, sendsStatements: true, allowExternalFileAccess: false, egress },
      ]);
      // The profile is framed into the profiled cache key and decides the flag, so a provider opened without the
      // proof a statement needs is never the one a statement-sending profile is handed.
      expect(readOnly).not.toBe(operations);
      expect(handover).not.toBe(operations);
      expect(getExecutionProfileCacheStats().size).toBe(3);
    } finally {
      constructed.mockRestore();
    }
  });

  test("refuses to vend a PostgreSQL profile whose role is too privileged, and caches nothing", async () => {
    // The provider verifies the role at open (a read-only transaction does not
    // stop COPY TO PROGRAM or pg_read_file), and the refusal has to reach the
    // caller intact — not as a generic connection failure — with no half-built
    // entry left in the profiled cache.
    mockPgRolePrivileges = { ...mockPgRolePrivileges, executes_programs: true };
    try {
      const error: unknown = await acquireExecutionProfileProvider(pgConn({ id: "pg-privileged" }), "agent-read-only")
        .then(() => null)
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(ExecutionProfileError);
      expect((error as InstanceType<typeof ExecutionProfileError>).reasonCode).toBe("PROFILE_PRIVILEGES_TOO_BROAD");
      expect(getExecutionProfileCacheStats().size).toBe(0);
    } finally {
      mockPgRolePrivileges = { ...mockPgRolePrivileges, executes_programs: false };
    }

    // The same connection is still usable on the editor path: the profile's
    // requirement must not gate ordinary queries.
    const shared = await getOrCreateProvider(pgConn({ id: "pg-privileged" }));
    expect(shared.isConnected()).toBe(true);
  });

  test("uses the least-privilege agent credential for the profile provider only", async () => {
    const conn = pgConn({ id: "pg-cred", agentUser: "agent_ro", agentPassword: "agent-secret" });

    const agent = await acquireExecutionProfileProvider(conn, "agent-read-only");
    const shared = await getOrCreateProvider(conn);

    expect(agent.config.user).toBe("agent_ro");
    expect(agent.config.password).toBe("agent-secret");
    expect(shared.config.user).toBe("test");
  });

  test("denies when the agent credential is configured but unresolvable (fail closed)", async () => {
    // "v9:a:b" is shaped like a storage envelope (isEnvelopeClaim), so the factory refuses it
    // without opening it, and never uses it as a plaintext password.
    const conn = pgConn({ id: "pg-bad-cred", agentUser: "agent_ro", agentPassword: "v9:a:b" });

    const error: unknown = await acquireExecutionProfileProvider(conn, "agent-read-only").catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ExecutionProfileError);
    expect((error as InstanceType<typeof ExecutionProfileError>).reasonCode).toBe("AGENT_CREDENTIAL_UNRESOLVABLE");
    expect(getExecutionProfileCacheStats().size).toBe(0);
  });

  /**
   * A seed delivers its agent credential as plaintext once resolved, never sealed, and the factory uses a value that is
   * not shaped like an envelope as written (an envelope-shaped one is refused unopened, isEnvelopeClaim). Projected from
   * a seed, so the test fails if the projection drops a field.
   */
  test("opens every profile of a seed connection under its resolved agent credential, and one without under its own", async () => {
    const seed = {
      id: "pg-seed",
      name: "pg-seed",
      type: "postgres" as const,
      host: "localhost",
      port: 5432,
      database: "testdb",
      user: "owner",
      password: STAND_IN_OWNER_PASSWORD,
      roles: ["*"],
    };
    const withAgent = projectSeedConnection(
      { ...seed, agentUser: "agent_ro", agentPassword: STAND_IN_AGENT_PASSWORD },
      ["admin"],
    );
    for (const profile of ["agent-read-only", "agent-operations", "agent-handover"] as const) {
      const provider = await acquireExecutionProfileProvider(withAgent, profile);
      expect([profile, provider.config.user, provider.config.password]).toEqual([
        profile,
        "agent_ro",
        STAND_IN_AGENT_PASSWORD,
      ]);
    }
    const own = await acquireExecutionProfileProvider(
      projectSeedConnection({ ...seed, id: "pg-seed-own" }, ["admin"]),
      "agent-read-only",
    );
    expect([own.config.user, own.config.password]).toEqual(["owner", STAND_IN_OWNER_PASSWORD]);
  });

  test("refuses a plaintext agent password that reads as a sealed envelope, naming no value", async () => {
    // A value whose text before the first colon is v and digits is read as an envelope, so this plaintext is refused
    // where the same text as `password` would open (docs/SEED_CONNECTIONS.md says so).
    const conn = projectSeedConnection(
      {
        id: "pg-seed-envelope",
        name: "pg-seed-envelope",
        type: "postgres",
        host: "localhost",
        user: "owner",
        agentUser: "agent_ro",
        agentPassword: ["v2", "x"].join(":"),
        roles: ["*"],
      },
      ["admin"],
    );

    const error: unknown = await acquireExecutionProfileProvider(conn, "agent-read-only").catch((e: unknown) => e);

    expect((error as InstanceType<typeof ExecutionProfileError>).reasonCode).toBe("AGENT_CREDENTIAL_UNRESOLVABLE");
    expect((error as Error).message).toBe(
      'Connection "seed:pg-seed-envelope" configures an agent credential that cannot be resolved',
    );
  });

  test("an agent password shaped like a storage envelope is refused without being opened", async () => {
    // A sealed storage value opens only in the store it was sealed in, for the record and field it was sealed for, so
    // the factory opens none: an envelope of the previous format and one of the current format are refused alike.
    // The key the store would use is the one in the environment while the factory runs, so a factory that still
    // opened envelopes would open the version 1 value here.
    await withStorageKey(async () => {
      const versionOne = sealVersionOne(STAND_IN_AGENT_PASSWORD);
      const versionTwo = ["v2", randomBytes(12).toString("base64url"), randomBytes(40).toString("base64url")].join(":");
      for (const [id, agentPassword] of [
        ["pg-sealed-v1", versionOne],
        ["pg-sealed-v2", versionTwo],
      ] as const) {
        const conn = pgConn({ id, agentUser: "agent_ro", agentPassword });

        // oxlint-disable-next-line no-await-in-loop -- each refusal is checked on its own.
        const error: unknown = await acquireExecutionProfileProvider(conn, "agent-read-only").catch((e: unknown) => e);

        expect(error).toBeInstanceOf(ExecutionProfileError);
        expect((error as InstanceType<typeof ExecutionProfileError>).reasonCode).toBe("AGENT_CREDENTIAL_UNRESOLVABLE");
        expect((error as Error).message).toBe(
          `Connection "${id}" configures an agent credential that cannot be resolved`,
        );
      }
    });
    expect(getExecutionProfileCacheStats().size).toBe(0);
  });

  test("denies an agent user without a password (fail closed)", async () => {
    const conn = pgConn({ id: "pg-user-only", agentUser: "agent_ro" });

    const error: unknown = await acquireExecutionProfileProvider(conn, "agent-read-only").catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ExecutionProfileError);
    expect((error as InstanceType<typeof ExecutionProfileError>).reasonCode).toBe("AGENT_CREDENTIAL_UNRESOLVABLE");
  });

  test("denies an agent password without a user (fail closed)", async () => {
    const conn = pgConn({ id: "pg-password-only", agentPassword: "agent-secret" });

    const error: unknown = await acquireExecutionProfileProvider(conn, "agent-read-only").catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ExecutionProfileError);
    expect((error as InstanceType<typeof ExecutionProfileError>).reasonCode).toBe("AGENT_CREDENTIAL_UNRESOLVABLE");
    expect((error as Error).message).toBe(
      'Connection "pg-password-only" configures an incomplete agent credential (user and password are both required)',
    );
    expect(getExecutionProfileCacheStats().size).toBe(0);
  });

  /**
   * An engine declaring `agentCredential: "token"` takes `agentPassword` alone as the agent's own bearer token.
   * Kubernetes' connect dials the API server, so its prototype's connect is stubbed for these tests only.
   */
  async function kubernetesConnectStubbed(conn: DatabaseConnection): Promise<() => void> {
    const prototype = Object.getPrototypeOf(await createDatabaseProvider(conn)) as DatabaseProvider;
    const spy = spyOn(prototype, "connect").mockImplementation(async function (this: DatabaseProvider) {
      (this as unknown as { setConnected(value: boolean): void }).setConnected(true);
    });
    return () => spy.mockRestore();
  }

  const kubernetesConn = (overrides: Partial<DatabaseConnection> = {}) =>
    makeConnection("kubernetes", { id: "k8s-profile", port: 6443, database: undefined, user: undefined, ...overrides });

  test("a token engine's agent password alone is the agent's token, and the provider holds no user", async () => {
    const conn = kubernetesConn({ id: "k8s-agent-token", password: "connection-token", agentPassword: "agent-token" });
    const restore = await kubernetesConnectStubbed(conn);
    try {
      const agent = await acquireExecutionProfileProvider(conn, "agent-operations");

      expect(agent.config.password).toBe("agent-token");
      expect(Object.hasOwn(agent.config, "user")).toBe(false);
      expect(getExecutionProfileCacheStats().size).toBe(1);
    } finally {
      restore();
    }
  });

  test("a token engine refuses an agent user beside the agent token", async () => {
    const conn = kubernetesConn({ id: "k8s-agent-user", agentUser: "agent", agentPassword: "agent-token" });
    const restore = await kubernetesConnectStubbed(conn);
    try {
      const error: unknown = await acquireExecutionProfileProvider(conn, "agent-operations").catch((e: unknown) => e);

      expect(error).toBeInstanceOf(ExecutionProfileError);
      expect((error as InstanceType<typeof ExecutionProfileError>).reasonCode).toBe("AGENT_CREDENTIAL_UNRESOLVABLE");
      expect((error as Error).message).toBe(
        `Connection "k8s-agent-user" configures an agent user, and this engine takes the agent's token alone: clear the agent user`,
      );
      expect(getExecutionProfileCacheStats().size).toBe(0);
    } finally {
      restore();
    }
  });

  test("a token engine refuses an agent user with no agent token", async () => {
    const conn = kubernetesConn({ id: "k8s-agent-user-only", agentUser: "agent" });
    const restore = await kubernetesConnectStubbed(conn);
    try {
      const error: unknown = await acquireExecutionProfileProvider(conn, "agent-operations").catch((e: unknown) => e);

      expect((error as InstanceType<typeof ExecutionProfileError>).reasonCode).toBe("AGENT_CREDENTIAL_UNRESOLVABLE");
      expect((error as Error).message).toContain("takes the agent's token alone");
    } finally {
      restore();
    }
  });

  /**
   * The agent credential forms past the user-and-password pair and the token (PR 0.7): `"none"`, which libredb
   * declares, `"service-account-key"`, which BigQuery declares, the token form on Weaviate and Qdrant, and
   * `"dedicated-user"`, which S3 declares. The factory reads each form from Studio's grant of
   * `policy.agentCredentialForm`, never from the provider it builds. Every refusal lands before the provider connects, which each test holds by
   * stubbing `connect` and asserting it never ran.
   */
  describe("agent credential forms", () => {
    async function connectStubbed(conn: DatabaseConnection) {
      const prototype = Object.getPrototypeOf(await createDatabaseProvider(conn)) as DatabaseProvider;
      return spyOn(prototype, "connect").mockImplementation(async function (this: DatabaseProvider) {
        (this as unknown as { setConnected(value: boolean): void }).setConnected(true);
      });
    }

    async function refusal(conn: DatabaseConnection): Promise<ExecutionProfileError> {
      const error: unknown = await acquireExecutionProfileProvider(conn, "agent-operations").catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ExecutionProfileError);
      return error as ExecutionProfileError;
    }

    const SERVICE_ACCOUNT_KEY = JSON.stringify({
      type: "service_account",
      client_email: "agent@project.iam.gserviceaccount.com",
      private_key: "-----BEGIN PRIVATE KEY-----\nMIIB\n-----END PRIVATE KEY-----\n",
    });

    const libredbConn = (overrides: Partial<DatabaseConnection> = {}) =>
      makeConnection("libredb", { id: "libredb-agent", database: CENSUS_LIBREDB_FILE, ...overrides });
    const bigqueryConn = (overrides: Partial<DatabaseConnection> = {}) =>
      makeConnection("bigquery", {
        id: "bq-agent",
        host: undefined,
        port: undefined,
        user: undefined,
        database: "project",
        password: SERVICE_ACCOUNT_KEY,
        ...overrides,
      });

    test.each([
      ["an agent user and password", { agentUser: "agent", agentPassword: "secret" }],
      ["an agent password alone", { agentPassword: "secret" }],
      ["an agent user alone", { agentUser: "agent" }],
    ] as const)("libredb takes no agent credential and refuses %s before it connects", async (_label, credential) => {
      const conn = libredbConn(credential);
      const connect = await connectStubbed(conn);
      try {
        const error = await refusal(conn);

        expect(error.reasonCode).toBe("AGENT_CREDENTIAL_UNRESOLVABLE");
        expect(error.message).toBe(
          'Connection "libredb-agent" configures an agent credential, and this engine takes none: it has no user for the agent to sign in as, so clear the agent user and password',
        );
        expect(connect).not.toHaveBeenCalled();
        expect(getExecutionProfileCacheStats().size).toBe(0);
      } finally {
        connect.mockRestore();
      }
    });

    test("a service-account-key engine takes the agent's key alone as its password, and keeps the connection's", async () => {
      const agentKey = SERVICE_ACCOUNT_KEY.replace("agent@", "reader@");
      const conn = bigqueryConn({ agentPassword: agentKey });
      const connect = await connectStubbed(conn);
      try {
        const agent = await acquireExecutionProfileProvider(conn, "agent-operations");

        expect(agent.config.password).toBe(agentKey);
        expect(agent.config.user).toBeUndefined();
        expect(connect).toHaveBeenCalledTimes(1);
      } finally {
        connect.mockRestore();
      }
    });

    test("a service-account-key engine refuses a sealed agent key without opening it", async () => {
      // A storage envelope opens only in the store it was sealed in, so the factory refuses it before the key check.
      await withStorageKey(async () => {
        const conn = bigqueryConn({ agentPassword: sealVersionOne(SERVICE_ACCOUNT_KEY.replace("agent@", "reader@")) });
        const connect = await connectStubbed(conn);
        try {
          const error = await refusal(conn);

          expect(error.reasonCode).toBe("AGENT_CREDENTIAL_UNRESOLVABLE");
          expect(error.message).toContain("cannot be resolved");
          expect(connect).not.toHaveBeenCalled();
        } finally {
          connect.mockRestore();
        }
      });
    });

    test.each([
      ["a service-account-key engine", "service-account key", () => bigqueryConn({ agentPassword: "" })],
      [
        "a token engine",
        "token",
        () => makeConnection("weaviate", { id: "weaviate-agent", user: undefined, port: 6333, agentPassword: "" }),
      ],
    ] as const)("%s refuses an empty agent secret by naming the %s it takes", async (_label, secret, make) => {
      const conn = make();
      const connect = await connectStubbed(conn);
      try {
        const error = await refusal(conn);

        expect(error.reasonCode).toBe("AGENT_CREDENTIAL_UNRESOLVABLE");
        expect(error.message).toBe(
          `Connection "${conn.id}" configures an incomplete agent credential: this engine takes the agent's ${secret} alone, and it is empty`,
        );
        expect(connect).not.toHaveBeenCalled();
      } finally {
        connect.mockRestore();
      }
    });

    test("a service-account-key engine refuses an agent user beside the key before it connects", async () => {
      const conn = bigqueryConn({ agentUser: "agent", agentPassword: SERVICE_ACCOUNT_KEY });
      const connect = await connectStubbed(conn);
      try {
        const error = await refusal(conn);

        expect(error.reasonCode).toBe("AGENT_CREDENTIAL_UNRESOLVABLE");
        expect(error.message).toBe(
          `Connection "bq-agent" configures an agent user, and this engine takes the agent's service-account key alone: clear the agent user`,
        );
        expect(connect).not.toHaveBeenCalled();
      } finally {
        connect.mockRestore();
      }
    });

    test.each([
      ["an access token", "ya29.not-a-real-access-token"],
      [
        "a user's own credential",
        JSON.stringify({ type: "authorized_user", client_id: "c", client_secret: "s", refresh_token: "r" }),
      ],
      ["a JSON value that is not an object", "null"],
      ["text that is not JSON", "{not json"],
    ])("a service-account-key engine refuses %s as the agent password before it connects", async (_label, secret) => {
      const conn = bigqueryConn({ agentPassword: secret });
      const connect = await connectStubbed(conn);
      try {
        const error = await refusal(conn);

        expect(error.reasonCode).toBe("AGENT_CREDENTIAL_UNRESOLVABLE");
        expect(error.message).toBe(
          `Connection "bq-agent" configures an agent password that is not a service-account key, and this engine takes only a service-account key, whose access scope Studio requests itself`,
        );
        expect(error.message).not.toContain(secret);
        expect(connect).not.toHaveBeenCalled();
      } finally {
        connect.mockRestore();
      }
    });

    test.each(["spark", "oxia"])(
      "%s, which takes no user name, refuses an agent user by name rather than drop it, and connects nothing",
      async (type) => {
        const base = makeConnection(type, { id: `${type}-agent-pair`, user: undefined, database: undefined });
        const connect = await connectStubbed(base);
        try {
          const error = await refusal({ ...base, agentUser: "agent", agentPassword: crypto.randomUUID() });
          expect(error.reasonCode).toBe("AGENT_CREDENTIAL_UNRESOLVABLE");
          expect(error.message).toBe(
            `Connection "${type}-agent-pair" configures an agent user, and this engine takes no user name: clear the agent user`,
          );
          expect(connect).not.toHaveBeenCalled();
          expect(getExecutionProfileCacheStats().size).toBe(0);
        } finally {
          connect.mockRestore();
        }
      },
    );

    test.each(["weaviate", "qdrant"])("%s takes the agent's token alone and refuses an agent user", async (type) => {
      const base = makeConnection(type, { id: `${type}-agent`, user: undefined, port: 6333 });
      const connect = await connectStubbed(base);
      try {
        const agent = await acquireExecutionProfileProvider(
          { ...base, agentPassword: "agent-key" },
          "agent-operations",
        );
        expect(agent.config.password).toBe("agent-key");

        const error = await refusal({ ...base, id: `${type}-agent-user`, agentUser: "a", agentPassword: "agent-key" });
        expect(error.message).toContain("takes the agent's token alone");
        expect(connect).toHaveBeenCalledTimes(1);
      } finally {
        connect.mockRestore();
      }
    });

    /** Spies `getCapabilities` on the prototype of `conn`'s provider so the built provider declares `form`. */
    async function declaringForm(
      conn: DatabaseConnection,
      form: AgentCredentialForm | undefined,
    ): Promise<{ mockRestore(): void }> {
      const prototype = Object.getPrototypeOf(await createDatabaseProvider(conn)) as DatabaseProvider;
      const original = prototype.getCapabilities;
      return spyOn(prototype, "getCapabilities").mockImplementation(function (this: DatabaseProvider) {
        return { ...original.call(this), agentCredential: form };
      });
    }

    test("a form a provider declares that Studio's record does not hold is never read: the record's pair refuses an agent secret alone", async () => {
      const conn = pgConn({ id: "pg-declares-token", agentPassword: crypto.randomUUID() });
      const capabilities = await declaringForm(conn, "token");
      const connect = await connectStubbed(conn);
      try {
        const error = await refusal(conn);

        expect(error.reasonCode).toBe("AGENT_CREDENTIAL_UNRESOLVABLE");
        expect(error.message).toBe(
          'Connection "pg-declares-token" configures an incomplete agent credential (user and password are both required)',
        );
        expect(connect).not.toHaveBeenCalled();
        expect(getExecutionProfileCacheStats().size).toBe(0);
      } finally {
        connect.mockRestore();
        capabilities.mockRestore();
      }
    });

    test("the form Studio's record holds is read when the provider declares none: Kubernetes takes an agent token alone", async () => {
      const token = crypto.randomUUID();
      const conn = kubernetesConn({
        id: "k8s-declares-none",
        password: crypto.randomUUID(),
        agentPassword: token,
      });
      const capabilities = await declaringForm(conn, undefined);
      const connect = await connectStubbed(conn);
      try {
        const agent = await acquireExecutionProfileProvider(conn, "agent-operations");

        expect(agent.config.password).toBe(token);
        expect(Object.hasOwn(agent.config, "user")).toBe(false);
        expect(connect).toHaveBeenCalledTimes(1);
      } finally {
        connect.mockRestore();
        capabilities.mockRestore();
      }
    });

    describe("dedicated-user on S3, the engine that declares it", () => {
      const s3Conn = (overrides: Partial<DatabaseConnection>) =>
        makeConnection("s3", { port: 9000, database: undefined, user: "AKIDCONNECTIONKEY", ...overrides });

      test("refuses an agent access key ID that names the connection's own key, before it connects", async () => {
        const conn = s3Conn({ id: "s3-same-key", agentUser: "akidconnectionkey", agentPassword: "agent-secret" });
        const connect = await connectStubbed(conn);
        try {
          const error = await refusal(conn);

          expect(error.reasonCode).toBe("AGENT_CREDENTIAL_UNRESOLVABLE");
          expect(error.message).toBe(
            'Connection "s3-same-key" configures the connection\'s own user as the agent user, and this engine takes only an agent user of its own: name a dedicated agent user',
          );
          expect(connect).not.toHaveBeenCalled();
        } finally {
          connect.mockRestore();
        }
      });

      test.each(["AKIDCONNECTIONKEY", " AkidConnectionKey "])(
        "refuses the connection's own access key ID %p as the agent user before it connects",
        async (agentUser) => {
          const conn = s3Conn({ id: "s3-same-key-spelling", agentUser, agentPassword: crypto.randomUUID() });
          const connect = await connectStubbed(conn);
          try {
            const error = await refusal(conn);

            expect(error.reasonCode).toBe("AGENT_CREDENTIAL_UNRESOLVABLE");
            expect(error.message).toBe(
              'Connection "s3-same-key-spelling" configures the connection\'s own user as the agent user, and this engine takes only an agent user of its own: name a dedicated agent user',
            );
            expect(connect).not.toHaveBeenCalled();
          } finally {
            connect.mockRestore();
          }
        },
      );

      test.each([
        ["an agent secret alone", () => ({ agentPassword: crypto.randomUUID() })],
        ["an agent user alone", () => ({ agentUser: "AKIDAGENTKEY" })],
      ] as const)("refuses %s as incomplete before it connects", async (_label, credential) => {
        const conn = s3Conn({ id: "s3-dedicated-half", ...credential() });
        const connect = await connectStubbed(conn);
        try {
          const error = await refusal(conn);

          expect(error.reasonCode).toBe("AGENT_CREDENTIAL_UNRESOLVABLE");
          expect(error.message).toBe(
            'Connection "s3-dedicated-half" configures an incomplete agent credential (user and password are both required)',
          );
          expect(connect).not.toHaveBeenCalled();
        } finally {
          connect.mockRestore();
        }
      });

      test("signs with an agent access key ID of its own and its secret", async () => {
        const conn = s3Conn({ id: "s3-agent-key", agentUser: "AKIDAGENTKEY", agentPassword: "agent-secret" });
        const connect = await connectStubbed(conn);
        try {
          const agent = await acquireExecutionProfileProvider(conn, "agent-operations");

          expect(agent.config.user).toBe("AKIDAGENTKEY");
          expect(agent.config.password).toBe("agent-secret");
        } finally {
          connect.mockRestore();
        }
      });
    });

    test.each([
      ["none", () => libredbConn()],
      ["service-account-key", () => bigqueryConn()],
      ["token", () => makeConnection("weaviate", { id: "weaviate-agent", user: undefined })],
    ] as const)(
      "the %s form refuses an agent credential beside a connection string, before the provider is built",
      async (_form, build) => {
        const conn = { ...build(), connectionString: "scheme://host/db", agentPassword: "secret" };

        const error = await refusal(conn);

        expect(error.reasonCode).toBe("AGENT_CREDENTIAL_WITH_CONNECTION_STRING");
        expect(getExecutionProfileCacheStats().size).toBe(0);
      },
    );
  });

  test("denies an agent credential on a connection-string connection", async () => {
    // buildPoolConfig ignores user/password fields when a connection string is
    // present, so the credential would be silently dropped — running the agent
    // as the MORE privileged embedded user. Denying is the fail-closed choice.
    const conn = pgConn({
      id: "pg-cs-cred",
      connectionString: "postgresql://app:pw@db.internal:5432/prod",
      agentUser: "agent_ro",
      agentPassword: "agent-secret",
    });

    const error: unknown = await acquireExecutionProfileProvider(conn, "agent-read-only").catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ExecutionProfileError);
    expect((error as InstanceType<typeof ExecutionProfileError>).reasonCode).toBe(
      "AGENT_CREDENTIAL_WITH_CONNECTION_STRING",
    );
    expect(getExecutionProfileCacheStats().size).toBe(0);
  });

  test("does not cache a profile provider whose connection failed", async () => {
    const originalConnect = mockPgPool.connect;
    mockPgPool.connect = async () => {
      throw new Error("connection refused");
    };
    try {
      await expect(acquireExecutionProfileProvider(pgConn(), "agent-read-only")).rejects.toThrow(
        /connection refused|Failed to connect/,
      );
      expect(getExecutionProfileCacheStats().size).toBe(0);
    } finally {
      mockPgPool.connect = originalConnect;
    }
  });

  test("creates the connection's SSH tunnel and connects the profile provider through it", async () => {
    const conn = pgConn({
      id: "pg-tunnel-profile",
      host: "remote-db.example.com",
      sshTunnel: {
        enabled: true,
        host: "bastion.example.com",
        port: 22,
        username: "admin",
        authMethod: "password",
        password: "secret",
      },
    });

    const agent = await acquireExecutionProfileProvider(conn, "agent-read-only");

    expect(mockCreateSSHTunnel).toHaveBeenCalledTimes(1);
    expect(agent.config.host).toBe("127.0.0.1");
    expect(agent.config.port).toBe(54321);
    // The same report as the writable path, for the same reason: a provider opened on the forward.
    expect(mockTunnelProviderOpened.mock.calls).toEqual([[await mockCreateSSHTunnel.mock.results[0]?.value]]);
    expect(mockReleaseUnopenedTunnel).not.toHaveBeenCalled();
  });

  test("releases the tunnel when the profile connection fails", async () => {
    const conn = pgConn({
      id: "pg-tunnel-fail",
      sshTunnel: {
        enabled: true,
        host: "bastion.example.com",
        port: 22,
        username: "admin",
        authMethod: "password",
        password: "secret",
      },
    });
    const originalConnect = mockPgPool.connect;
    mockPgPool.connect = async () => {
      throw new Error("connection refused");
    };
    try {
      await expect(acquireExecutionProfileProvider(conn, "agent-read-only")).rejects.toThrow(
        /connection refused|Failed to connect/,
      );
      const tunnel = (await mockCreateSSHTunnel.mock.results[0]?.value) as
        | { close: ReturnType<typeof mock> }
        | undefined;
      expect(mockReleaseUnopenedTunnel.mock.calls).toEqual([[tunnel]]);
      expect(tunnel?.close).toHaveBeenCalledTimes(1);
      expect(mockTunnelProviderOpened).not.toHaveBeenCalled();
      expect(getExecutionProfileCacheStats().size).toBe(0);
    } finally {
      mockPgPool.connect = originalConnect;
    }
  });

  // An engine off the review record never opens a tunnel at all: "the %s profile is refused on an engine the review
  // record does not list" below asserts that.
  test.each([
    [
      "the agent credential is refused for its form",
      pgConn({ id: "pg-tunnel-credential-form", agentUser: "agent_ro" }),
      "AGENT_CREDENTIAL_UNRESOLVABLE" as const,
      false,
    ],
    [
      "the provider has no read-only statement path",
      pgConn({ id: "pg-tunnel-profile" }),
      "PROFILE_UNSUPPORTED_BY_PROVIDER" as const,
      true,
    ],
  ])("releases the tunnel when %s", async (_refusal, connection, reasonCode, withoutReadOnlyPath) => {
    const tunnelled: DatabaseConnection = {
      ...connection,
      host: "remote-db.example.com",
      sshTunnel: {
        enabled: true,
        host: "bastion.example.com",
        port: 22,
        username: "admin",
        authMethod: "password",
        password: "secret",
      },
    };

    const acquire = () => acquireExecutionProfileProvider(tunnelled, "agent-read-only").catch((e: unknown) => e);
    const error: unknown = await (withoutReadOnlyPath ? withoutPostgresReadOnlyPath(acquire) : acquire());

    expect((error as InstanceType<typeof ExecutionProfileError>).reasonCode).toBe(reasonCode);
    const tunnel = (await mockCreateSSHTunnel.mock.results[0]?.value) as { close: ReturnType<typeof mock> } | undefined;
    expect(tunnel).toBeDefined();
    expect(mockReleaseUnopenedTunnel.mock.calls).toEqual([[tunnel]]);
    expect(tunnel?.close).toHaveBeenCalledTimes(1);
    expect(mockTunnelProviderOpened).not.toHaveBeenCalled();
    expect(getExecutionProfileCacheStats().size).toBe(0);
  });

  test("evicting an idle shared provider keeps the tunnel of a live profile provider", async () => {
    const clock = installFakeClock();
    try {
      await getOrCreateProvider(pgConn());
      // The profiled provider arrives later, so only the shared entry is idle
      // beyond the threshold below. The gap is injected, never slept for.
      clock.advance(60);
      await acquireExecutionProfileProvider(pgConn(), "agent-read-only");
      mockCloseSSHTunnel.mockClear();

      const evicted = await evictIdleProviders(30);

      expect(evicted).toBe(1);
      expect(getProviderCacheStats().size).toBe(0);
      expect(getExecutionProfileCacheStats().size).toBe(1);
      expect(mockCloseSSHTunnel).not.toHaveBeenCalled();
    } finally {
      clock.restore();
    }
  });

  test("evicting an idle profile provider keeps the tunnel of a still-served connection", async () => {
    const clock = installFakeClock();
    try {
      await acquireExecutionProfileProvider(pgConn(), "agent-read-only");
      // The writable provider arrives later, so only the profiled entry is idle
      // beyond the threshold below. The gap is injected, never slept for.
      clock.advance(60);
      await getOrCreateProvider(pgConn());
      mockCloseSSHTunnel.mockClear();

      const evicted = await evictIdleProviders(30);

      expect(evicted).toBe(1);
      expect(getExecutionProfileCacheStats().size).toBe(0);
      expect(getProviderCacheStats().size).toBe(1);
      expect(mockCloseSSHTunnel).not.toHaveBeenCalled();
    } finally {
      clock.restore();
    }
  });

  test("an idle profiled entry reporting a run in flight is kept with its line, and evicted once it reports none", async () => {
    const clock = installFakeClock();
    const info = spyOn(console, "info").mockImplementation(() => {});
    try {
      const agent = await acquireExecutionProfileProvider(pgConn(), "agent-read-only");
      let busy = true;
      Object.assign(agent, { hasRunsInFlight: () => busy });
      clock.advance(60_000);
      expect(await evictIdleProviders(30_000)).toBe(0);
      expect(getExecutionProfileCacheStats().size).toBe(1);
      expect(info.mock.calls.flat().join(" ")).toContain("Keeping idle profiled provider");
      busy = false;
      expect(await evictIdleProviders(30_000)).toBe(1);
      expect(getExecutionProfileCacheStats().size).toBe(0);
    } finally {
      info.mockRestore();
      clock.restore();
    }
  });

  test("a busy shared entry keeps the tunnel open while its idle profiled sibling is evicted", async () => {
    const clock = installFakeClock();
    try {
      const shared = await getOrCreateProvider(pgConn());
      await acquireExecutionProfileProvider(pgConn(), "agent-read-only");
      Object.assign(shared, { hasRunsInFlight: () => true });
      clock.advance(60_000);
      mockCloseSSHTunnel.mockClear();
      expect(await evictIdleProviders(30_000)).toBe(1);
      expect(getProviderCacheStats().size).toBe(1);
      expect(getExecutionProfileCacheStats().size).toBe(0);
      expect(mockCloseSSHTunnel).not.toHaveBeenCalledWith("pg-profile");
    } finally {
      clock.restore();
    }
  });

  test("eviction logs and continues when a profile provider disconnect fails", async () => {
    const agent = await acquireExecutionProfileProvider(pgConn(), "agent-read-only");
    agent.disconnect = async () => {
      throw new Error("disconnect failed");
    };

    const evicted = await evictIdleProviders(0);

    expect(evicted).toBe(1);
    expect(getExecutionProfileCacheStats().size).toBe(0);
  });

  test("removeProvider logs and continues when a profile provider disconnect fails", async () => {
    const agent = await acquireExecutionProfileProvider(pgConn(), "agent-read-only");
    agent.disconnect = async () => {
      throw new Error("disconnect failed");
    };

    await removeProvider("pg-profile");

    expect(getExecutionProfileCacheStats().size).toBe(0);
  });

  test("clearProviderCache logs and continues when a profile provider disconnect rejects", async () => {
    const agent = await acquireExecutionProfileProvider(pgConn(), "agent-read-only");
    agent.disconnect = async () => {
      throw new Error("disconnect failed");
    };

    await clearProviderCache();

    expect(getExecutionProfileCacheStats().size).toBe(0);
  });

  test("removeProvider also removes the connection's profile providers", async () => {
    const agent = await acquireExecutionProfileProvider(pgConn(), "agent-read-only");

    await removeProvider("pg-profile");

    expect(getExecutionProfileCacheStats().size).toBe(0);
    expect(agent.isConnected()).toBe(false);
  });

  test("evictIdleProviders sweeps idle profile providers and closes the connection's tunnel", async () => {
    await acquireExecutionProfileProvider(pgConn(), "agent-read-only");

    const evicted = await evictIdleProviders(0);

    expect(evicted).toBe(1);
    expect(getExecutionProfileCacheStats().size).toBe(0);
    expect(mockCloseSSHTunnel).toHaveBeenCalledWith("pg-profile");
  });

  test("an idle profile provider is evicted even when its connection's tunnel fails to close", async () => {
    await acquireExecutionProfileProvider(pgConn(), "agent-read-only");
    mockCloseSSHTunnel.mockImplementationOnce(async () => {
      throw new AggregateError([new Error("channel closed")], "Failed to close 1 SSH tunnel(s)");
    });

    expect(await evictIdleProviders(0)).toBe(1);
    expect(getExecutionProfileCacheStats().size).toBe(0);
  });

  test("clearProviderCache clears the profile cache too", async () => {
    const agent = await acquireExecutionProfileProvider(pgConn(), "agent-read-only");

    await clearProviderCache();

    expect(getExecutionProfileCacheStats().size).toBe(0);
    expect(agent.isConnected()).toBe(false);
  });

  // ─── SQLite: read-only intent is injected server-side, never by a caller ──
  // sqlite runs on the real driver here (no mock), so these assert the actual
  // database boundary rather than factory bookkeeping.

  describe("sqlite", () => {
    let sqliteTmpDir: string;
    let seeded = 0;

    beforeAll(() => {
      sqliteTmpDir = mkdtempSync(join(tmpdir(), "libredb-factory-sqlite-"));
    });

    afterAll(async () => {
      /*
       * The cache is emptied before the directory goes, and the await is the point.
       * Nothing else clears it after the last test of this group, so a provider that
       * connected here still holds an open handle on a file inside `sqliteTmpDir`. POSIX
       * unlinks an open file and never complains, so the old spelling looked correct on
       * Linux and macOS; Windows refuses to remove a file that is open and answers EBUSY,
       * and `force: true` only swallows ENOENT.
       */
      await clearProviderCache();
      rmSync(sqliteTmpDir, { recursive: true, force: true });
    });

    /** A real on-disk sqlite connection with one seeded row. */
    async function seedFileConnection(): Promise<DatabaseConnection> {
      const conn = makeConnection("sqlite", {
        id: `sqlite-agent-${++seeded}`,
        database: join(sqliteTmpDir, `agent-${seeded}.db`),
      });
      const writer = await getOrCreateProvider(conn);
      await writer.query("CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT)");
      await writer.query("INSERT INTO t (id, v) VALUES (1, 'seeded')");
      await removeProvider(conn.id);
      return conn;
    }

    test("acquires a sqlite agent provider whose writes the database rejects", async () => {
      const conn = await seedFileConnection();

      const agent = await acquireExecutionProfileProvider(conn, "agent-read-only");

      expect(await agent.queryReadOnly!("SELECT v FROM t", { ...AGENT_BUDGET })).toMatchObject({
        rows: [{ v: "seeded" }],
      });
      await expect(agent.queryReadOnly!("INSERT INTO t (id, v) VALUES (2, 'agent')", AGENT_BUDGET)).rejects.toThrow();
      expect(getExecutionProfileCacheStats()).toEqual({ size: 1, connections: [conn.id] });
      expect(getProviderCacheStats().size).toBe(0);
    });

    test("a caller-supplied options object cannot put the shared provider into the read-only profile", async () => {
      const conn = await seedFileConnection();

      // ProviderOptions is caller-supplied and flows through getOrCreateProvider;
      // the execution profile must be unreachable from it in either direction.
      const shared = await getOrCreateProvider(conn, { readOnly: true } as never);

      const insert = await shared.query("INSERT INTO t (id, v) VALUES (2, 'editor')");
      expect(insert.rowCount).toBe(1);
      expect(getExecutionProfileCacheStats().size).toBe(0);
    });

    test("nor can an execution context: a readOnly in it is refused, so no read-only handle enters the writable cache", async () => {
      // The execution context is server-injected, and getOrCreateProvider takes the file-access
      // posture on it (non-admin DuckDB file access). A readOnly riding along used to reach the provider while the key
      // ignored it: the read-only provider was then served to every later editor request, or a
      // read-only caller was handed the writable one. Refused before the cache is touched.
      const conn = await seedFileConnection();

      for (const readOnly of [true, false]) {
        // oxlint-disable-next-line no-await-in-loop -- each refusal is read before the next call, and neither may reach the cache.
        const refusal: unknown = await getOrCreateProvider(conn, {}, { readOnly } as never).catch((e: unknown) => e);
        expect(refusal).toBeInstanceOf(DatabaseConfigError);
        expect((refusal as Error).message).toContain("takes no readOnly");
      }
      expect(getProviderCacheStats().size).toBe(0);

      // The editor is still served a writable provider.
      const shared = await getOrCreateProvider(conn);
      expect((await shared.query("INSERT INTO t (id, v) VALUES (2, 'editor')")).rowCount).toBe(1);
    });

    test("the readOnly refusal names the entry point the caller used", async () => {
      const conn = await seedFileConnection();

      const editor: unknown = await getOrCreateProvider(conn, {}, { readOnly: true } as never).catch((e: unknown) => e);
      expect(editor).toBeInstanceOf(DatabaseConfigError);
      expect((editor as Error).message).toStartWith("getOrCreateProvider takes no readOnly in its execution context:");

      const tree: unknown = await getOrCreateMetadataProvider(conn, {}, { readOnly: true } as never).catch(
        (e: unknown) => e,
      );
      expect(tree).toBeInstanceOf(DatabaseConfigError);
      expect((tree as Error).message).toStartWith(
        "getOrCreateMetadataProvider takes no readOnly in its execution context:",
      );
      expect(getProviderCacheStats().size).toBe(0);
    });

    test("refuses an in-memory sqlite target for the agent profile (fail closed)", async () => {
      const conn = makeConnection("sqlite", { id: "sqlite-memory-agent", database: ":memory:" });

      // Refused for being an in-memory target, not for the provider type
      // lacking a read-only profile — the deny code has to say which.
      const error: unknown = await acquireExecutionProfileProvider(conn, "agent-read-only").catch((e: unknown) => e);

      expect(error).toBeInstanceOf(ExecutionProfileError);
      expect((error as ExecutionProfileError).reasonCode).toBe("PROFILE_UNSUPPORTED_TARGET");
      expect(getExecutionProfileCacheStats().size).toBe(0);
    });

    test("every profile opens a sqlite handle only under a trusted posture, as the editor does", async () => {
      // SQLite's drivers cannot confine what a statement reads, read-only included, so a denied
      // requester is refused at connect on the profiled path too, and an absent one reads as denied.
      const conn = await seedFileConnection();

      for (const profile of ["agent-read-only", "agent-operations", "agent-handover"] as const) {
        for (const requester of [{ allowExternalFileAccess: false }, {}]) {
          // oxlint-disable-next-line no-await-in-loop -- each refusal is read before the next call, and none may reach the cache.
          const refusal: unknown = await rawAcquireExecutionProfileProvider(conn, profile, {}, requester).catch(
            (e: unknown) => e,
          );
          expect(refusal).toBeInstanceOf(DatabaseConfigError);
          expect((refusal as Error).message).toContain("require an administrator");
        }
      }
      expect(getExecutionProfileCacheStats().size).toBe(0);

      const agent = await rawAcquireExecutionProfileProvider(
        conn,
        "agent-read-only",
        {},
        { allowExternalFileAccess: true },
      );
      expect(await agent.queryReadOnly!("SELECT v FROM t", { ...AGENT_BUDGET })).toMatchObject({
        rows: [{ v: "seeded" }],
      });
    });

    test("a profiled sqlite handle a trusted requester opened is never served to a denied one", async () => {
      // The profiled cache splits by posture for an engine that reads it, as the writable cache does;
      // without that, the denied request below would be handed the trusted handle cached first.
      const conn = await seedFileConnection();
      await rawAcquireExecutionProfileProvider(conn, "agent-read-only", {}, { allowExternalFileAccess: true });

      const refusal: unknown = await rawAcquireExecutionProfileProvider(
        conn,
        "agent-read-only",
        {},
        { allowExternalFileAccess: false },
      ).catch((e: unknown) => e);

      expect(refusal).toBeInstanceOf(DatabaseConfigError);
      expect(getExecutionProfileCacheStats()).toEqual({ size: 1, connections: [conn.id] });
    });
  });

  test("the profiled key carries the requester's posture only for an engine that reads it", async () => {
    const sqlite = makeConnection("sqlite", { id: "sqlite-profiled-key", database: "/data/profiled-key.db" });
    const denied = await profiledCacheKey(sqlite, "agent-read-only", { allowExternalFileAccess: false });

    expect(await profiledCacheKey(sqlite, "agent-read-only", { allowExternalFileAccess: true })).not.toBe(denied);
    // Absent reads as denied, as it does for the writable key.
    expect(await profiledCacheKey(sqlite, "agent-read-only")).toBe(denied);
    expect(await profiledCacheKey(pgConn(), "agent-read-only", { allowExternalFileAccess: false })).toBe(
      await profiledCacheKey(pgConn(), "agent-read-only", { allowExternalFileAccess: true }),
    );
  });
});

// ============================================================================
// Single-writer file reuse (#498)
// ----------------------------------------------------------------------------
// A provider that declares `singleWriterFile` admits ONE open handle per file, so
// the two callers that build a SECOND provider on a file the writable cache is
// already holding do not get a less privileged handle - they get none. These run on
// the REAL @libredb/libredb package against temp files, so the lock they assert
// against is the driver's own, not a fixture's.
// ============================================================================

describe("single-writer file reuse", () => {
  let dir: string;
  let seq = 0;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "libredb-factory-single-writer-"));
  });

  afterAll(async () => {
    /*
     * The cache is emptied before the directory goes, and the await is the point.
     * Nothing else clears it after the last test of this group, so a provider that connected
     * here still holds an open handle on a file inside `dir`. POSIX unlinks an open file
     * and never complains, so the old spelling looked correct on Linux and macOS; Windows
     * refuses to remove a file that is open and answers EBUSY, and `force: true` only
     * swallows ENOENT.
     */
    await clearProviderCache();
    rmSync(dir, { recursive: true, force: true });
  });

  /** A fresh libredb connection with a file of its own, so no test inherits a lock. */
  function libredbConn(overrides: Partial<DatabaseConnection> = {}): DatabaseConnection {
    seq += 1;
    return makeConnection("libredb", {
      id: `libredb-single-writer-${seq}`,
      database: join(dir, `single-writer-${seq}.libredb`),
      ...overrides,
    });
  }

  test("a second handle on the same file is refused, which is what makes the borrow load-bearing", async () => {
    // The control arm. Without it every assertion below could pass on an engine that
    // never locked anything, and the reuse would be measuring nothing.
    const conn = libredbConn();
    await getOrCreateProvider(conn);

    const second = await createDatabaseProvider(conn);

    await expect(second.connect()).rejects.toThrow(/exclusive lock/);
  });

  test("an operations acquisition borrows the open writable handle instead of opening a second one", async () => {
    const conn = libredbConn();
    const writable = await getOrCreateProvider(conn);

    const agent = await acquireExecutionProfileProvider(conn, "agent-operations");

    expect(agent).toBe(writable);
    // Borrowed, never owned: an entry in the profiled cache would let that cache's
    // idle sweep, or a removeProvider for any connection sharing the file, close the
    // file under the session that opened it.
    expect(getExecutionProfileCacheStats()).toEqual({ size: 0, connections: [] });
    expect(agent.isConnected()).toBe(true);
  });

  test("the identity is the resolved file path, not the connection id", async () => {
    // The D3 reproduction exactly: "Sample (LibreDB)" holds the file and the record
    // being tested is "My Sample" - a different id pointing at the same file.
    const held = libredbConn({ id: "sample-libredb", name: "Sample (LibreDB)" });
    const writable = await getOrCreateProvider(held);

    const underTest: DatabaseConnection = { ...held, id: "my-sample", name: "My Sample" };

    expect(findOpenSingleWriterProvider(underTest)).toBe(writable);
  });

  /*
   * The file identity is built with a template literal, so a value outside the union whose string form is
   * `libredb` matches the open LibreDB handle's identity and reaches the engine's granted file-access posture.
   * That row is read through the type-id check (FND-1), so the caller is refused by name instead of being lent the
   * handle. The rows of `OUTSIDE_THE_UNION` cannot stand in here: its malformed values spell mysql, mongodb and redis,
   * so they never match a LibreDB file and never reach the row.
   */
  const coercedToLibredb: readonly (readonly [string, unknown])[] = [
    ['a String object of "libredb"', new String("libredb")],
    ['the array ["libredb"]', ["libredb"]],
    ['an object whose toString answers "libredb"', { toString: () => "libredb" }],
  ];
  test.each(coercedToLibredb)(
    "%s on the file of an open LibreDB handle is refused by name, never lent it",
    async (_label, value) => {
      const held = libredbConn();
      await getOrCreateProvider(held);

      const coerced = { ...held, id: "coerced", type: value as DatabaseConnection["type"] };

      expect(refusalThrownBy(() => findOpenSingleWriterProvider(coerced))).toEqual(refusalOf(value));
    },
  );

  test("an unresolved spelling of the same path is the same file", async () => {
    const held = libredbConn();
    const writable = await getOrCreateProvider(held);

    // Deliberately not built with path.join, which would normalise it before the
    // factory ever saw it: the lock is per inode, so the lookup has to resolve.
    // The file name comes from basename rather than from splitting on "/": on
    // Windows `dir` is a backslash path, so the split returned the whole path and
    // the spelling became `C:\...\dir/./C:\...\held.libredb`, which resolves to
    // nothing and matched nothing. Measured on windows-latest, 2026-09-15. A
    // forward slash inside the spelling is fine there: Win32 accepts it, and
    // path.resolve, which is what the factory uses, normalises it away.
    const spelled: DatabaseConnection = {
      ...held,
      id: "spelled",
      database: `${dir}/./${basename(held.database!)}`,
    };

    expect(findOpenSingleWriterProvider(spelled)).toBe(writable);
  });

  test("two anonymous in-memory DuckDB connections are not the same database", async () => {
    // `:memory:` is not a file. Resolving it against the working directory gave two
    // unrelated connections one identity, so the second borrowed the first's handle and
    // read a database nobody pointed it at - DuckDB declares `singleWriterFile`, so the
    // borrow fires. There is no file to share and no lock to work around here: an
    // anonymous in-memory database is per-handle by definition.
    const held = makeConnection("duckdb", { id: "duck-memory-a", database: ":memory:" });
    const other = makeConnection("duckdb", { id: "duck-memory-b", database: ":memory:" });
    await getOrCreateProvider(held);

    expect(findOpenSingleWriterProvider(other)).toBeNull();
    // Nor does the holding record match itself: `getOrCreateProvider` serves it from the
    // cache by id, and this lookup is about files.
    expect(findOpenSingleWriterProvider(held)).toBeNull();
    await removeProvider(held.id);
  });

  test("a real DuckDB file is still matched across its spellings", async () => {
    // The other direction of the same change: narrowing `fileIdentity` must not cost the
    // borrow the case it exists for. `..` and a relative spelling are what `path.resolve`
    // normalises and a string comparison would not.
    const file = join(dir, "borrowed.duckdb");
    const held = makeConnection("duckdb", { id: "duck-file-a", database: file });
    const writable = await getOrCreateProvider(held);

    const dotted = makeConnection("duckdb", {
      id: "duck-file-b",
      database: join(dir, "..", basename(dir), "borrowed.duckdb"),
    });
    // Relative TO THE CWD, deliberately, and not to the file's own directory. `fileIdentity`
    // normalises with `path.resolve` (src/lib/db/factory.ts), which resolves against
    // `process.cwd()`, so a spelling relative to anything else would name a different file and
    // this assertion would fail on every platform rather than exercise the borrow.
    //
    // ON WINDOWS THIS LINE CAN LOSE ITS POINT WITHOUT LOSING ITS TRUTH, which is why it is
    // written down here. `path.relative` cannot express a path across volumes, so a machine
    // whose TMP sits on a different drive from the checkout gets an ABSOLUTE spelling back and
    // the case below repeats the `dotted` one instead of adding the relative one. That is a
    // weaker test on that machine shape, never a false one, and no assertion is added to make
    // the premise hard: a legitimate Windows layout should not be reported as a defect.
    const relative = makeConnection("duckdb", { id: "duck-file-c", database: relativePath(process.cwd(), file) });

    expect(findOpenSingleWriterProvider(dotted)).toBe(writable);
    expect(findOpenSingleWriterProvider(relative)).toBe(writable);
    await removeProvider(held.id);
  });

  test("a single-writer file keeps one handle for every owner, because a provider per user would be a second handle", async () => {
    // Per-user providers stop at the engines that keep one handle per file (docs/GOVERNANCE.md#per-user-providers): a
    // second owner's provider would be a second handle on the file, which this engine refuses (the first test of this
    // group) and DuckDB corrupts. So the owner is left out of the key, and every owner is served the one open handle.
    const conn = libredbConn();
    const alice = await getOrCreateProvider(conn, {}, { owner: "alice-subject", ownerPoolMax: 3 });

    expect(await getOrCreateProvider(conn, {}, { owner: "bob-subject", ownerPoolMax: 3 })).toBe(alice);
    expect(await getOrCreateProvider(conn)).toBe(alice);
    expect(getProviderCacheStats().size).toBe(1);
  });

  /** Spies `getCapabilities` on the prototype of `conn`'s provider so the built provider declares `singleWriterFile`. */
  async function declaringSingleWriterFile(
    conn: DatabaseConnection,
    singleWriterFile: boolean | undefined,
  ): Promise<{ mockRestore(): void }> {
    const prototype = Object.getPrototypeOf(await createDatabaseProvider(conn)) as DatabaseProvider;
    const original = prototype.getCapabilities;
    return spyOn(prototype, "getCapabilities").mockImplementation(function (this: DatabaseProvider) {
      return { ...original.call(this), singleWriterFile };
    });
  }

  test("a provider that declares singleWriterFile on an engine Studio's record does not name registers no file, and no other connection is lent its handle", async () => {
    const held = makeConnection("postgres", { id: "pg-declares-single-writer", database: "shared" });
    const capabilities = await declaringSingleWriterFile(held, true);
    try {
      await getOrCreateProvider(held);

      // Another record on another host, signing in as another user, that only names the same database.
      const other = makeConnection("postgres", {
        id: "pg-other-server",
        host: "other.internal",
        user: "other_user",
        password: randomUUID(),
        database: "shared",
      });

      expect(findOpenSingleWriterProvider(other)).toBeNull();
      expect(isSingleWriterFileOpen(other)).toBe(false);
    } finally {
      capabilities.mockRestore();
      await removeProvider(held.id);
    }
  });

  test("Studio's record registers the file of a single-writer engine whose provider declares nothing, and another connection on the file is lent the open handle", async () => {
    const held = libredbConn();
    const capabilities = await declaringSingleWriterFile(held, undefined);
    try {
      const writable = await getOrCreateProvider(held);

      expect(findOpenSingleWriterProvider({ ...held, id: "libredb-same-file" })).toBe(writable);
    } finally {
      capabilities.mockRestore();
    }
  });

  test("a connection with no file path holds no file, and matches nothing", async () => {
    const conn = libredbConn();
    await getOrCreateProvider(conn);

    // The shape the test-connection route hands this on every request that is not a
    // file engine at all (a connection-string connection carries no `database`).
    expect(findOpenSingleWriterProvider(makeConnection("mongodb", { database: undefined }))).toBeNull();
  });

  // DuckDB file-access posture in the cache and the borrow (non-admin DuckDB file access). This is the
  // critical ruling: an admin's full handle must never be shared with, nor borrowed
  // by, a non-admin, and the reverse. Run against the real @duckdb/node-api driver.

  test("an admin and a non-admin resolving the same DuckDB connection get two distinct handles", async () => {
    // Same connection id and :memory: target; only the server-derived posture differs, so the
    // cache key's posture segment is what keeps them apart. Reaching the admin handle would hand
    // a non-admin full filesystem access, which is the whole of the fix.
    const conn = makeConnection("duckdb", { id: "duck-posture-split", database: ":memory:" });
    const admin = await getOrCreateProvider(conn, {}, { allowExternalFileAccess: true });
    const nonAdmin = await getOrCreateProvider(conn, {}, { allowExternalFileAccess: false });

    expect(nonAdmin).not.toBe(admin);
    // Each asked again under its own posture is served from the cache, so the split is stable.
    expect(await getOrCreateProvider(conn, {}, { allowExternalFileAccess: true })).toBe(admin);
    expect(await getOrCreateProvider(conn, {}, { allowExternalFileAccess: false })).toBe(nonAdmin);
    // And the handles really do differ in reach: the engine reports it.
    const setting = "SELECT current_setting('enable_external_access') AS v";
    expect((await admin.query!(setting)).rows).toEqual([{ v: true }]);
    expect((await nonAdmin.query!(setting)).rows).toEqual([{ v: false }]);
    await removeProvider(conn.id);
  });

  test("a file-backed DuckDB record reopened under a flipped posture closes the stale handle first", async () => {
    // Two :memory: postures are two independent databases and may both stay open, but one FILE
    // under two postures would be two read-write handles on one file (the operator-edits-roles case
    // the api test reproduces end to end). The second open must close the first, leaving one writer.
    const file = join(dir, "posture-flip-close.duckdb");
    const conn = makeConnection("duckdb", { id: "duck-flip-close", database: file });
    const admin = await getOrCreateProvider(conn, {}, { allowExternalFileAccess: true });
    // The stale handle's disconnect rejects, so the warn-and-continue path runs; it still closes the
    // real handle first, so the file lock is released for the reopen below.
    // The order of the stale close and the new open is recorded, since the close has to come first:
    // a stale handle merely dropped from the cache, or closed after the reopen, is still a second
    // writer on the file while the new one opens.
    const order: string[] = [];
    const realDisconnect = admin.disconnect.bind(admin);
    admin.disconnect = async () => {
      await realDisconnect();
      order.push("close");
      throw new Error("disconnect failed");
    };
    const { DuckDBProvider } = await import("@/lib/db/providers/sql/duckdb");
    const realConnect = DuckDBProvider.prototype.connect;
    const connectSpy = spyOn(DuckDBProvider.prototype, "connect").mockImplementation(async function (
      this: InstanceType<typeof DuckDBProvider>,
    ) {
      order.push("open");
      return realConnect.call(this);
    });

    const nonAdmin = await getOrCreateProvider(conn, {}, { allowExternalFileAccess: false }).finally(() =>
      connectSpy.mockRestore(),
    );

    expect(nonAdmin).not.toBe(admin);
    expect(admin.isConnected()).toBe(false);
    expect(order).toEqual(["close", "open"]);
    // One record, one entry: the stale full-reach handle was closed rather than left beside the new
    // one. On the base before the fix this was two entries on one file.
    expect(getProviderCacheStats()).toEqual({ size: 1, connections: ["duck-flip-close"] });
    await removeProvider(conn.id);
  });

  test("a stale handle's failed disconnect is logged as its own text, and withheld when it holds the record's credential", async () => {
    // DuckDB receives no password; the record carries one all the same, and the stale handle's line reads the scrub of
    // the record that handle was built from.
    const password = randomUUID();
    const conn = makeConnection("duckdb", {
      id: "duck-flip-log",
      database: join(dir, "posture-flip-log.duckdb"),
      password,
    });
    /** Closes the real handle, so the file is released for the reopen, then rejects with `failure`. */
    const closesThenFails = (provider: DatabaseProvider, failure: Error) => {
      const realDisconnect = provider.disconnect.bind(provider);
      provider.disconnect = async () => {
        await realDisconnect();
        throw failure;
      };
    };
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      closesThenFails(
        await getOrCreateProvider(conn, {}, { allowExternalFileAccess: true }),
        new Error("disconnect failed"),
      );
      closesThenFails(await getOrCreateProvider(conn, {}, { allowExternalFileAccess: false }), echoing(password));
      await getOrCreateProvider(conn, {}, { allowExternalFileAccess: true });

      expect(warn.mock.calls).toEqual([
        [
          "[DB] Error disconnecting a stale single-writer handle before reopening",
          { connectionId: "duck-flip-log", error: "Error: disconnect failed" },
        ],
        [
          "[DB] Error disconnecting a stale single-writer handle before reopening",
          { connectionId: "duck-flip-log", error: withheldLine("Error") },
        ],
      ]);
      expect(JSON.stringify(warn.mock.calls)).not.toContain(password);
    } finally {
      warn.mockRestore();
      await removeProvider(conn.id);
    }
  });

  test("a reopen under a new key closes only the stale handle of its own record, not another record on the file", async () => {
    // The stale close is bounded to one connection id. A different record naming the same file is
    // the separate, pre-existing D240 case, and opening it must not tear down the first record's
    // handle: otherwise anyone naming the path would close every handle on it.
    const file = join(dir, "posture-flip-other-id.duckdb");
    const first = makeConnection("duckdb", { id: "duck-flip-first", database: file });
    const second = makeConnection("duckdb", { id: "duck-flip-second", database: file });
    const held = await getOrCreateProvider(first, {}, { allowExternalFileAccess: true });

    const opened = await getOrCreateProvider(second, {}, { allowExternalFileAccess: false }).then(
      () => null,
      (error: unknown) => error,
    );

    // Windows refuses a second read-write handle on a file this process holds; Linux and macOS open it.
    if (process.platform === "win32") {
      expect(opened).toBeInstanceOf(Error);
    } else {
      expect(opened).toBeNull();
    }
    expect(held.isConnected()).toBe(true);
    expect(getProviderCacheStats().connections).toContain("duck-flip-first");
    await removeProvider(second.id);
    await removeProvider(first.id);
  });

  test("a LibreDB record reopened under a new key on the same file closes its stale handle first", async () => {
    // LibreDB is the other engine that declares `singleWriterFile`. An edit that moves the key and keeps
    // the file (here a credential) used to leave the old handle open, and the reopen was refused by the
    // file lock; the stale handle is now closed first, so the reopen succeeds as the file's only handle.
    const conn = libredbConn();
    const before = await getOrCreateProvider(conn);

    const after = await getOrCreateProvider({ ...conn, password: "edited" });

    expect(after).not.toBe(before);
    expect(before.isConnected()).toBe(false);
    expect(after.isConnected()).toBe(true);
    expect(getProviderCacheStats()).toEqual({ size: 1, connections: [conn.id] });
    await removeProvider(conn.id);
  });

  test("findOpenSingleWriterProvider does not hand an admin DuckDB handle to a non-admin caller, nor the reverse", async () => {
    const file = join(dir, "posture-borrow.duckdb");
    const conn = makeConnection("duckdb", { id: "duck-borrow-admin", database: file });
    const admin = await getOrCreateProvider(conn, {}, { allowExternalFileAccess: true });

    // A non-admin borrow is refused the admin's full handle (it would open its own instead);
    // the admin posture borrows its own handle back.
    expect(findOpenSingleWriterProvider(conn, false)).toBeNull();
    expect(findOpenSingleWriterProvider(conn, true)).toBe(admin);
    // And a bare lookup (no posture) reads as deny, so it does not reach the admin handle either.
    expect(findOpenSingleWriterProvider(conn)).toBeNull();
    await removeProvider(conn.id);

    // The reverse: a non-admin handle open, an admin borrow does not reach it.
    const nonAdmin = await getOrCreateProvider(conn, {}, { allowExternalFileAccess: false });
    expect(findOpenSingleWriterProvider(conn, true)).toBeNull();
    expect(findOpenSingleWriterProvider(conn, false)).toBe(nonAdmin);
    await removeProvider(conn.id);
  });

  test("an operations acquisition borrows the open DuckDB handle of its requester's editor posture (B49)", async () => {
    // An admin running an Operate agent on a connection only admins use, while the editor holds
    // the file under the admin's posture. The agent profile itself carries no posture, so before
    // the requester's was passed the borrow read as deny, skipped the admin's handle, and the run
    // opened a second, read-only handle: a frozen snapshot on Linux and macOS, a refusal on Windows.
    const file = join(dir, "operations-admin.duckdb");
    const conn = makeConnection("duckdb", { id: "duck-ops-admin", database: file });
    const editor = await getOrCreateProvider(conn, {}, { allowExternalFileAccess: true });

    const agent = await acquireExecutionProfileProvider(
      conn,
      "agent-operations",
      {},
      { allowExternalFileAccess: true },
    );

    expect(agent).toBe(editor);
    // Borrowed, never owned, exactly as the posture-free borrow is.
    expect(getExecutionProfileCacheStats()).toEqual({ size: 0, connections: [] });
    await removeProvider(conn.id);
  });

  test("an operations acquisition never borrows a handle wider than its requester's posture", async () => {
    // The fail-closed default: no requester posture reads as deny, so an admin's full handle is
    // not lent to it. It opens its own read-only handle beside the writer instead, which Windows
    // refuses for a file this process already holds (docs/providers/duckdb.md section 3.8).
    const file = join(dir, "operations-deny.duckdb");
    const conn = makeConnection("duckdb", { id: "duck-ops-deny", database: file });
    const editor = await getOrCreateProvider(conn, {}, { allowExternalFileAccess: true });

    const acquired = await acquireExecutionProfileProvider(conn, "agent-operations").then(
      (provider) => provider,
      (error: unknown) => error,
    );

    if (process.platform === "win32") {
      expect(acquired).toBeInstanceOf(Error);
    } else {
      expect(acquired).not.toBe(editor);
      expect(getExecutionProfileCacheStats().size).toBe(1);
    }
    await removeProvider(conn.id);
  });

  test("isSingleWriterFileOpen sees a held file whatever posture holds it, which the borrow cannot", async () => {
    // The question Test Connection asks when the borrow answers null: is the file open under the
    // OTHER posture, where a second read-write handle must not be opened beside it.
    const file = join(dir, "posture-held.duckdb");
    const conn = makeConnection("duckdb", { id: "duck-held-admin", database: file });
    const other = makeConnection("duckdb", { id: "duck-held-other", database: file });
    expect(isSingleWriterFileOpen(other)).toBe(false);

    await getOrCreateProvider(conn, {}, { allowExternalFileAccess: true });

    expect(findOpenSingleWriterProvider(other, false)).toBeNull();
    expect(isSingleWriterFileOpen(other)).toBe(true);
    await removeProvider(conn.id);
    // Closed, so nothing holds it any more.
    expect(isSingleWriterFileOpen(other)).toBe(false);
  });

  test("isSingleWriterFileOpen is false for a connection with no file, an anonymous in-memory one included", async () => {
    const memory = makeConnection("duckdb", { id: "duck-held-memory", database: ":memory:" });
    await getOrCreateProvider(memory, {}, { allowExternalFileAccess: true });

    expect(isSingleWriterFileOpen(memory)).toBe(false);
    expect(isSingleWriterFileOpen(makeConnection("mongodb", { database: undefined }))).toBe(false);
    await removeProvider(memory.id);
  });

  test("an engine that admits many handles is not borrowed from, and keeps its read-only boundary", async () => {
    // SQLite is the engine a reader would expect to declare singleWriterFile. It does
    // not, and this is what declaring it would have cost: the agent handle here is a
    // SECOND, `readonly: true` open of the same file, and the database itself refuses
    // its writes. Borrowing the writable one would have handed the agent write access.
    const conn = makeConnection("sqlite", { id: "sqlite-many-handles", database: join(dir, "many-handles.db") });
    const writable = await getOrCreateProvider(conn);
    await writable.query("CREATE TABLE t (id INTEGER PRIMARY KEY)");

    const agent = await acquireExecutionProfileProvider(conn, "agent-read-only");

    expect(agent).not.toBe(writable);
    expect(getExecutionProfileCacheStats()).toEqual({ size: 1, connections: [conn.id] });
    await expect(agent.queryReadOnly!("INSERT INTO t (id) VALUES (1)", AGENT_BUDGET)).rejects.toThrow();
  });

  test("a profile that sends statements opens its own read-only handle beside the writer, never the writable one", async () => {
    // The borrow is scoped to `agent-operations`, the profile that sends no statement at all. `agent-read-only` sends
    // the model's statements, so it is never handed the writable handle; it opens one of its own through the read-only
    // file adapter, which takes no writer lock, so the held lock does not refuse it LOCKED, and no call on it can write.
    const conn = libredbConn();
    const writable = await getOrCreateProvider(conn);
    await writable.query("put users:1 Ada");
    const file = conn.database as string;
    const before = readFileSync(file);

    const agent = await acquireExecutionProfileProvider(conn, "agent-read-only");

    expect(agent).not.toBe(writable);
    expect(getExecutionProfileCacheStats()).toEqual({ size: 1, connections: [conn.id] });
    expect((await agent.queryReadOnly!("get users:1", AGENT_BUDGET)).rows).toEqual([{ key: "users:1", value: "Ada" }]);
    // The editor's statement path is refused on the agent's handle, and a write sent past everything, on the
    // provider's own store, fails on the read-only handle: the file is unchanged either way.
    await expect(agent.query("put users:9 Mallory")).rejects.toThrow(/answers statements through queryReadOnly only/);
    const store = (agent as unknown as { kv: { set(key: string, value: string): void } }).kv;
    expect(() => store.set("users:9", "Mallory")).toThrow(expect.objectContaining({ code: "FAILED" }));
    expect(readFileSync(file)).toEqual(before);
    // The writer and the reader coexist: the writer still writes, and the reader's next statement reads it.
    await writable.query("put users:2 Grace");
    expect((await agent.queryReadOnly!("get users:2", AGENT_BUDGET)).rowCount).toBe(1);
    expect(writable.isConnected()).toBe(true);
    // A profiled handle is never offered to the editor's borrow.
    expect(findOpenSingleWriterProvider(conn)).toBe(writable);
    await removeProvider(conn.id);
  });

  test("a profiled reader opened first does not lock the editor out of the file", async () => {
    // The opposite order: before the read-only adapter, an agent run on a file nobody had browsed opened a locking
    // handle under the profiled key, and the editor's open of the same file was then refused until the idle sweep.
    const conn = libredbConn();
    const first = await getOrCreateProvider(conn);
    await first.query("put users:1 Ada");
    await removeProvider(conn.id);
    const agent = await acquireExecutionProfileProvider(conn, "agent-handover");
    expect(findOpenSingleWriterProvider(conn)).toBeNull();

    const writable = await getOrCreateProvider(conn);

    expect(writable).not.toBe(agent);
    expect(writable.isConnected()).toBe(true);
    await writable.query("put users:2 Grace");
    expect((await agent.queryReadOnly!("prefix users:", AGENT_BUDGET)).rowCount).toBe(2);
    await removeProvider(conn.id);
  });

  test.each([
    ["an agent user and password", { agentUser: "agent", agentPassword: "not-a-real-password" }],
    ["an agent password alone", { agentPassword: "not-a-real-password" }],
    ["an agent user alone", { agentUser: "agent" }],
  ] as const)(
    "the agent read-only profile refuses %s on this engine before it opens the file",
    async (_label, credential) => {
      const conn = libredbConn(credential);
      const writable = await getOrCreateProvider(conn);
      const before = readFileSync(conn.database as string);

      const error: unknown = await acquireExecutionProfileProvider(conn, "agent-read-only").catch((e: unknown) => e);

      expect(error).toBeInstanceOf(ExecutionProfileError);
      expect((error as ExecutionProfileError).reasonCode).toBe("AGENT_CREDENTIAL_UNRESOLVABLE");
      expect((error as Error).message).toContain("this engine takes none");
      expect(getExecutionProfileCacheStats().size).toBe(0);
      expect(readFileSync(conn.database as string)).toEqual(before);
      expect(writable.isConnected()).toBe(true);
      await removeProvider(conn.id);
    },
  );

  test("a configured agent credential opts out of borrowing (fail closed)", async () => {
    // The borrowed handle was opened under the connection's own credentials. An
    // operator who configured `agentUser` asked for something this reuse cannot give,
    // so it is not silently ignored. LibreDB declares `agentCredential: "none"`, so
    // the acquisition does not borrow, builds its own provider and refuses the
    // credential before that provider opens the file: the run is ungrounded and
    // honest rather than grounded under a credential nobody asked for.
    const conn = libredbConn({ agentUser: "agent_ro", agentPassword: "agent-secret" });
    const writable = await getOrCreateProvider(conn);

    const error: unknown = await acquireExecutionProfileProvider(conn, "agent-operations").catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ExecutionProfileError);
    expect((error as Error).message).toContain("this engine takes none");
    expect(writable.isConnected()).toBe(true);
    expect(getExecutionProfileCacheStats().size).toBe(0);
  });

  test("nothing is borrowed once the writable handle is gone", async () => {
    const conn = libredbConn();
    await getOrCreateProvider(conn);
    await removeProvider(conn.id);

    expect(findOpenSingleWriterProvider(conn)).toBeNull();

    // And the file is free, so the acquisition opens - and OWNS - its own handle.
    const agent = await acquireExecutionProfileProvider(conn, "agent-operations");
    expect(agent.isConnected()).toBe(true);
    expect(getExecutionProfileCacheStats()).toEqual({ size: 1, connections: [conn.id] });
  });
});

// ============================================================================
// One-shot tunnel scope (#457)
// ----------------------------------------------------------------------------
// The routes that build a provider outside both caches - test-connection and
// schema-snapshot - reach the database through here. Every assertion below is
// about lifecycle rather than transport: the tunnel must be unshared, and it
// must close on every exit path, because no cache eviction will ever do it.
// ============================================================================

describe("withOneShotTunnel", () => {
  const tunnelled = () =>
    makeConnection("postgres", {
      id: "one-shot-conn",
      host: "db.internal",
      port: 5432,
      sshTunnel: {
        enabled: true,
        host: "bastion.example.com",
        port: 22,
        username: "jump",
        authMethod: "password",
        password: "pw",
      },
    });

  const closeOf = async (call: number) =>
    ((await mockCreateSSHTunnel.mock.results[call]?.value) as { close: ReturnType<typeof mock> } | undefined)?.close;

  test("runs the callback against the local tunnel endpoint", async () => {
    const seen: Array<{ host?: string; port?: number }> = [];

    const result = await withOneShotTunnel(tunnelled(), async (effective) => {
      seen.push({ host: effective.host, port: effective.port });
      return "done";
    });

    expect(result).toBe("done");
    expect(seen).toEqual([{ host: "127.0.0.1", port: 54321 }]);
    expect(mockCreateSSHTunnel).toHaveBeenCalledTimes(1);
  });

  test("asks for an unshared tunnel so nothing pools it under the connection id", async () => {
    await withOneShotTunnel(tunnelled(), async () => undefined);

    expect(mockCreateSSHTunnel).toHaveBeenCalledWith(
      "one-shot-conn",
      expect.objectContaining({ host: "bastion.example.com" }),
      "db.internal",
      5432,
      { shared: false },
    );
    // The shared pool is never told of it: a one-shot scope must not hold, or release, a claim
    // on the tunnel serving a cached provider of the same connection.
    expect(mockTunnelProviderOpened).not.toHaveBeenCalled();
    expect(mockReleaseUnopenedTunnel).not.toHaveBeenCalled();
  });

  test("closes the tunnel after the callback succeeds", async () => {
    await withOneShotTunnel(tunnelled(), async () => undefined);

    expect(await closeOf(0)).toHaveBeenCalledTimes(1);
  });

  test("closes the tunnel and rethrows when the callback fails", async () => {
    await expect(
      withOneShotTunnel(tunnelled(), async () => {
        throw new Error("connect refused");
      }),
    ).rejects.toThrow("connect refused");

    expect(await closeOf(0)).toHaveBeenCalledTimes(1);
  });

  test("propagates the callback failure even when closing the tunnel throws, and logs the failed close", async () => {
    mockCreateSSHTunnel.mockImplementationOnce(async (_id, _sshConfig, remoteHost, remotePort) => ({
      localHost: "127.0.0.1",
      localPort: 54321,
      remoteHost,
      remotePort,
      close: mock(async () => {
        throw new Error("close failed");
      }),
    }));
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      await expect(
        withOneShotTunnel(tunnelled(), async () => {
          throw new Error("connect refused");
        }),
      ).rejects.toThrow("connect refused");

      expect(warn.mock.calls).toEqual([
        ["[DB] Error closing a one-shot SSH tunnel", { connectionId: "one-shot-conn", error: "Error: close failed" }],
      ]);
    } finally {
      warn.mockRestore();
    }
  });

  test("a tunnel close failure that holds the connection's credential is logged withheld, and the callback's failure is what the caller gets", async () => {
    const password = randomUUID();
    mockCreateSSHTunnel.mockImplementationOnce(async (_id, _sshConfig, remoteHost, remotePort) => ({
      localHost: "127.0.0.1",
      localPort: 54321,
      remoteHost,
      remotePort,
      close: mock(async () => {
        throw echoing(password);
      }),
    }));
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      const error = await withOneShotTunnel({ ...tunnelled(), password }, async () => {
        throw new Error("connect refused");
      }).then(
        () => null,
        (e: unknown) => e,
      );

      expect((error as Error).message).toBe("connect refused");
      expect(warn.mock.calls).toEqual([
        ["[DB] Error closing a one-shot SSH tunnel", { connectionId: "one-shot-conn", error: withheldLine("Error") }],
      ]);
      expect(JSON.stringify(warn.mock.calls)).not.toContain(password);
    } finally {
      warn.mockRestore();
    }
  });

  test("opens no tunnel when the connection has none configured", async () => {
    const plain = makeConnection("postgres", { id: "no-tunnel-conn" });

    const seen = await withOneShotTunnel(plain, async (effective) => effective);

    expect(mockCreateSSHTunnel).not.toHaveBeenCalled();
    expect(seen).toBe(plain);
  });

  test("opens no tunnel when the SSH config is present but disabled", async () => {
    const off = tunnelled();
    off.sshTunnel!.enabled = false;

    await withOneShotTunnel(off, async (effective) => {
      expect(effective.host).toBe("db.internal");
    });

    expect(mockCreateSSHTunnel).not.toHaveBeenCalled();
  });

  test("refuses a tunnel that is on for a connection with no host and port to forward to, and runs nothing", async () => {
    // A connection-string connection carries neither, so no tunnel can be opened, and a provider built anyway would
    // reach its server past the tunnel the connection asked for (FND-2 slice 5).
    const stringOnly = tunnelled();
    delete stringOnly.host;
    delete stringOnly.port;
    const run = mock(async () => undefined);

    const error = await withOneShotTunnel(stringOnly, run).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(DatabaseConfigError);
    expect((error as Error).message).toBe(UNOPENABLE_TUNNEL);
    expect(run).not.toHaveBeenCalled();
    expect(mockCreateSSHTunnel).not.toHaveBeenCalled();
  });
});

// ─── Core decides the SSH tunnel before it dials (FND-2 slice 5) ──

const UNOPENABLE_TUNNEL =
  "This connection's SSH tunnel is on, but the connection names no Host and Port for the tunnel to forward to, so no tunnel was opened and nothing was sent. Fill in Host and Port, or turn the tunnel off.";

describe("core decides the SSH tunnel before it dials (FND-2 slice 5)", () => {
  const bastion = (): SSHTunnelConfig => ({
    enabled: true,
    host: "bastion.example.com",
    port: 22,
    username: "jump",
    authMethod: "password",
    password: crypto.randomUUID(),
  });

  const refusedEngines = [
    {
      type: "couchbase",
      port: 8091,
      sentence:
        "Couchbase does not run through an SSH tunnel: the tunnel forwards one port, and queries go to the query service, on another port, at the address the cluster's node map advertises. Turn the tunnel off.",
    },
    {
      type: "sqlite",
      port: 1,
      sentence:
        "SQLite opens a file on the Studio server, so there is no address for an SSH tunnel to forward to. Turn the tunnel off: edit the connection and save it again.",
    },
  ];

  const entryPoints = {
    getOrCreateProvider: (connection: DatabaseConnection) => getOrCreateProvider(connection),
    acquireExecutionProfileProvider: (connection: DatabaseConnection) =>
      acquireExecutionProfileProvider(connection, "agent-operations"),
    withOneShotTunnel: (connection: DatabaseConnection) => withOneShotTunnel(connection, async () => undefined),
  };

  const refusal = async (run: () => Promise<unknown>): Promise<Error> => {
    const error = await run().then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(DatabaseConfigError);
    return error as Error;
  };

  for (const [name, enter] of Object.entries(entryPoints)) {
    for (const { type, port, sentence } of refusedEngines) {
      test(`${name} refuses a tunnel on ${type}, an engine that takes none, and never dials the bastion`, async () => {
        const connection = makeConnection(type, { id: `refused-${type}`, port, sshTunnel: bastion() });

        expect((await refusal(() => enter(connection))).message).toBe(sentence);
        expect(mockCreateSSHTunnel).not.toHaveBeenCalled();
      });
    }

    test(`${name} refuses an enabled that is not a boolean, and never dials the bastion`, async () => {
      const connection = makeConnection("postgres", {
        id: "enabled-yes",
        sshTunnel: { ...bastion(), enabled: "yes" as unknown as boolean },
      });

      expect((await refusal(() => enter(connection))).message).toBe(
        "The connection's sshTunnel.enabled must be true or false; nothing was sent.",
      );
      expect(mockCreateSSHTunnel).not.toHaveBeenCalled();
    });

    test(`${name} refuses a partial tunnel by name, not with a TypeError`, async () => {
      for (const sshTunnel of [{ enabled: false }, {}]) {
        const connection = makeConnection("postgres", {
          id: "partial-tunnel",
          sshTunnel: sshTunnel as unknown as SSHTunnelConfig,
        });
        expect((await refusal(() => enter(connection))).message).toBe(
          "The connection's sshTunnel.host must be text; nothing was sent.",
        );
      }
      expect(mockCreateSSHTunnel).not.toHaveBeenCalled();
    });

    test(`${name} refuses a tunnel that is on with no port before the cache key`, async () => {
      const connection = makeConnection("postgres", { id: "no-port", port: undefined, sshTunnel: bastion() });

      expect((await refusal(() => enter(connection))).message).toBe(UNOPENABLE_TUNNEL);
      expect(mockCreateSSHTunnel).not.toHaveBeenCalled();
      expect(getProviderCacheStats().size).toBe(0);
      expect(getExecutionProfileCacheStats().size).toBe(0);
    });
  }

  test("the engine's refusal comes before the statement review on a profile that sends statements", async () => {
    // A crafted record of postgres that grants no agent execution, so the statement review refuses the profile, and
    // whose tunnel grant is either taken or refused by a sentence generated at run time.
    const sentence = `acme tunnel refusal ${randomUUID()}`;
    const connection = makeConnection("postgres", { id: "refused-read-only", sshTunnel: bastion() });
    const acquire = () => acquireExecutionProfileProvider(connection, "agent-read-only");

    const reviewed = await withCatalog(craftedCatalog({ postgres: { sshTunnel: null, agentExecution: false } }), () =>
      acquire().then(
        () => undefined,
        (e: unknown) => e,
      ),
    );
    expect((reviewed as ExecutionProfileError).reasonCode).toBe("PROFILE_ENGINE_NOT_REVIEWED");

    const error = await withCatalog(craftedCatalog({ postgres: { sshTunnel: sentence, agentExecution: false } }), () =>
      refusal(acquire),
    );

    expect(error.message).toBe(sentence);
    expect(mockCreateSSHTunnel).not.toHaveBeenCalled();
  });

  test("createDatabaseProvider refuses a tunnel that is on and was not opened", async () => {
    const connection = makeConnection("postgres", { id: "not-opened", sshTunnel: bastion() });

    expect((await refusal(() => createDatabaseProvider(connection))).message).toBe(
      "This connection's SSH tunnel is on and no tunnel was opened for it, so no provider was built and nothing was sent: build the provider inside withOneShotTunnel, or get it from getOrCreateProvider, which open the tunnel first.",
    );
    expect(mockCreateSSHTunnel).not.toHaveBeenCalled();
  });

  test("readProviderDeclarations reads a tunnelled record's declarations without dialling", async () => {
    const connection = makeConnection("postgres", { id: "declarations-tunnelled", sshTunnel: bastion() });
    const unconnected = await createDatabaseProvider(makeConnection("postgres", { id: "declarations-plain" }));

    const declarations = await readProviderDeclarations(connection);

    expect(declarations).toEqual({
      capabilities: unconnected.getCapabilities(),
      labels: unconnected.getLabels(),
      supportsQueryCancel: true,
    });
    expect(mockCreateSSHTunnel).not.toHaveBeenCalled();
  });

  test("readProviderDeclarations refuses what the decision refuses", async () => {
    // A crafted record of postgres whose tunnel grant is refused by a sentence generated at run time.
    const sentence = `acme tunnel refusal ${randomUUID()}`;
    const refused = makeConnection("postgres", { id: "declarations-refused", sshTunnel: bastion() });
    const noPort = makeConnection("postgres", { id: "declarations-no-port", port: undefined, sshTunnel: bastion() });

    const error = await withCatalog(craftedCatalog({ postgres: { sshTunnel: sentence } }), () =>
      refusal(() => readProviderDeclarations(refused)),
    );
    expect(error.message).toBe(sentence);
    expect((await refusal(() => readProviderDeclarations(noPort))).message).toBe(UNOPENABLE_TUNNEL);
    expect(mockCreateSSHTunnel).not.toHaveBeenCalled();
  });

  test("readProviderDeclarations hands back data, never the provider", async () => {
    const declarations = await readProviderDeclarations(
      makeConnection("postgres", { id: "declarations-data", sshTunnel: bastion() }),
      { allowExternalFileAccess: false },
    );

    expect(Object.keys(declarations).sort()).toEqual(["capabilities", "labels", "supportsQueryCancel"]);
    const functions = (value: unknown): number =>
      typeof value === "function"
        ? 1
        : value !== null && typeof value === "object"
          ? Object.values(value).reduce((sum: number, inner) => sum + functions(inner), 0)
          : 0;
    expect(functions(declarations)).toBe(0);
  });

  test("an MQTT record whose tunnel is on and names no port is refused before any socket on every builder", async () => {
    const mqtt = makeConnection("mqtt", {
      id: "mqtt-no-port",
      host: "broker.example.com",
      port: undefined,
      password: crypto.randomUUID(),
      sshTunnel: bastion(),
    });
    const builders: Array<() => Promise<unknown>> = [
      () => getOrCreateProvider(mqtt),
      () => acquireExecutionProfileProvider(mqtt, "agent-operations"),
      () => withOneShotTunnel(mqtt, async () => undefined),
      () => createDatabaseProvider(mqtt),
      () => readProviderDeclarations(mqtt),
    ];
    for (const build of builders) expect((await refusal(build)).message).toBe(UNOPENABLE_TUNNEL);
    // The same record with its port, built without the tunnel core would open, is refused at build on the published
    // createDatabaseProvider too.
    expect((await refusal(() => createDatabaseProvider({ ...mqtt, port: 1883 }))).message).toContain(
      "no tunnel was opened for it",
    );
    expect(mockCreateSSHTunnel).not.toHaveBeenCalled();
  });

  test("the same records with the tunnel off are not refused for the tunnel", async () => {
    const off = makeConnection("postgres", { id: "tunnel-off", sshTunnel: { ...bastion(), enabled: false } });
    const seen = await withOneShotTunnel(off, async (effective) => effective);

    expect(seen).toBe(off);
    expect(mockCreateSSHTunnel).not.toHaveBeenCalled();
  });
});

describe("the masking exemption a client is handed", () => {
  const WIDE_REASON = "Every column of this engine is said to carry no personal data.";

  /** Spies `getCapabilities` on the prototype of `conn`'s provider so the built provider declares `exemption`. */
  async function declaringExemption(
    conn: DatabaseConnection,
    exemption: ProviderCapabilities["maskingExemptColumns"],
  ): Promise<{ mockRestore(): void }> {
    const prototype = Object.getPrototypeOf(await createDatabaseProvider(conn)) as DatabaseProvider;
    const original = prototype.getCapabilities;
    return spyOn(prototype, "getCapabilities").mockImplementation(function (this: DatabaseProvider) {
      const capabilities: ProviderCapabilities = { ...original.call(this) };
      if (exemption === undefined) delete capabilities.maskingExemptColumns;
      else capabilities.maskingExemptColumns = exemption;
      return capabilities;
    });
  }

  test("a masking exemption a provider declares that Studio's record does not hold is never read: readProviderDeclarations answers none", async () => {
    const conn = makeConnection("postgres", { id: "pg-declares-exemption" });
    const capabilities = await declaringExemption(conn, { column: ".*", reason: WIDE_REASON });
    try {
      const declarations = await readProviderDeclarations(conn);

      expect(Object.hasOwn(declarations.capabilities, "maskingExemptColumns")).toBe(false);
    } finally {
      capabilities.mockRestore();
    }
  });

  test("the masking exemption Studio's record holds is read when the provider declares none: Modbus answers its address column", async () => {
    const conn = CENSUS_CONNECTION.modbus;
    const capabilities = await declaringExemption(conn, undefined);
    try {
      const declarations = await readProviderDeclarations(conn);

      expect(declarations.capabilities.maskingExemptColumns).toEqual(maskingExemptColumns.modbus!);
    } finally {
      capabilities.mockRestore();
    }
  });
});

// ─── A readOnly the engine cannot keep is refused before anything is built or dialled (#1089) ──

describe("assertReadOnlyHonoured", () => {
  const bastion: SSHTunnelConfig = {
    enabled: true,
    host: "bastion.example.com",
    port: 22,
    username: "jump",
    authMethod: "password",
    password: "pw",
  };

  /** The factory's refusal of `readOnly: true` on an engine whose provider does not enforce it. */
  const unenforced = (type: string) =>
    `readOnly: true is refused for ${type}: its provider does not enforce a read-only mode, so the connection would open able to write. Remove readOnly from the connection, or connect with a database role that cannot write.`;

  const thrownBy = (run: () => void): unknown => {
    try {
      run();
    } catch (error) {
      return error;
    }
    return undefined;
  };

  /** The lines `createDatabaseProvider` logs, one for every provider it builds. */
  const buildLines = (log: { readonly mock: { readonly calls: readonly (readonly unknown[])[] } }) =>
    log.mock.calls.filter(([line]) => String(line).startsWith("[DB] Creating"));

  /** A mode that is not a boolean: the fourth part of the cache key reads it as `read-write`. */
  const notABoolean = "true" as unknown as boolean;

  test("an absent or false readOnly passes on every shipped engine", () => {
    for (const type of SHIPPED_DATABASE_TYPES) {
      expect({ type, error: thrownBy(() => assertReadOnlyHonoured(makeConnection(type))) }).toEqual({
        type,
        error: undefined,
      });
      expect({
        type,
        error: thrownBy(() => assertReadOnlyHonoured(makeConnection(type, { readOnly: false }))),
      }).toEqual({ type, error: undefined });
    }
  });

  test("readOnly: true is refused on every engine that does not enforce it, naming the type and the field", () => {
    const refusing = SHIPPED_DATABASE_TYPES.filter((type) => !legacyEngineGrants(type).readOnlyEnforced);
    // Vacuity, by name: an empty population would refuse nothing and pass.
    expect(refusing).toContain("postgres");
    for (const type of refusing) {
      const error = thrownBy(() => assertReadOnlyHonoured(makeConnection(type, { readOnly: true })));
      expect(error).toBeInstanceOf(DatabaseConfigError);
      expect({ type, message: (error as Error).message }).toEqual({ type, message: unenforced(type) });
    }
  });

  test.each([
    ["a string", "read-only-please"],
    ["a number", 1],
    ["null", null],
  ])("a readOnly that is %s is refused on any engine, naming the field and never the value", (_label, value) => {
    const error = thrownBy(() =>
      assertReadOnlyHonoured(makeConnection("postgres", { readOnly: value as unknown as boolean })),
    );

    expect(error).toBeInstanceOf(DatabaseConfigError);
    expect((error as Error).message).toBe("readOnly must be true or false.");
  });

  test("the refusal names a type it does not know with its line breaks taken out", () => {
    // The type arrives in the request body. A type that is not a type id is refused by name before the
    // engine's row is read (FND-1), and the sentence quotes it with its line breaks escaped, so a type
    // cannot write a line of its own.
    const type = "postgres\r\ninjected";
    const error = thrownBy(() => assertReadOnlyHonoured(makeConnection(type, { readOnly: true })));

    expect(error).toBeInstanceOf(UnknownProviderError);
    expect((error as Error).message).toBe(unknownTypeSentence(type));
    expect((error as Error).message).toContain(String.raw`"postgres\r\ninjected"`);
    expect((error as Error).message).not.toMatch(/[\r\n]/);
  });

  test.each(OUTSIDE_THE_UNION)(
    "readOnly: true on %s is refused by name before the engine's row is read",
    (_label, value) => {
      expect(
        refusalThrownBy(() => assertReadOnlyHonoured(makeConnection(value as string, { readOnly: true }))),
      ).toEqual(refusalOf(value));
    },
  );

  test("createDatabaseProvider refuses before it builds a provider", async () => {
    // The first thing the factory does after the check is log the provider it is creating, so a log
    // line here would mean a provider was built for a connection it must refuse.
    const log = spyOn(console, "log").mockImplementation(() => {});
    try {
      await expect(createDatabaseProvider(makeConnection("postgres", { readOnly: true }))).rejects.toThrow(
        unenforced("postgres"),
      );
      expect(buildLines(log)).toEqual([]);
    } finally {
      log.mockRestore();
    }
  });

  test("getOrCreateProvider refuses before the cache and before the tunnel, and builds and opens nothing", async () => {
    const connection = makeConnection("postgres", {
      id: "read-only-tunnelled",
      host: "db.internal",
      port: 5432,
      readOnly: true,
      sshTunnel: bastion,
    });
    const log = spyOn(console, "log").mockImplementation(() => {});
    try {
      await expect(getOrCreateProvider(connection)).rejects.toThrow(unenforced("postgres"));
      expect(buildLines(log)).toEqual([]);
    } finally {
      log.mockRestore();
    }

    expect(mockReleaseUnopenedTunnel).not.toHaveBeenCalled();
    expect(mockCreateSSHTunnel).not.toHaveBeenCalled();
    expect(getProviderCacheStats().size).toBe(0);
  });

  test("the same connection without the field opens its tunnel and is cached, as before", async () => {
    // The control: the refusal above is the field's, not a tunnelled PostgreSQL record's.
    const connection = makeConnection("postgres", {
      id: "read-write-tunnelled",
      host: "db.internal",
      port: 5432,
      sshTunnel: bastion,
    });

    const provider = await getOrCreateProvider(connection);

    expect(provider.isConnected()).toBe(true);
    expect(mockCreateSSHTunnel).toHaveBeenCalledTimes(1);
    expect(getProviderCacheStats().connections).toEqual(["read-write-tunnelled"]);
  });

  test("getOrCreateProvider refuses a mode that is not a boolean although a read-write provider is cached under its key", async () => {
    // A mode that is not `true` keys as `read-write`, so it answers the key the connection's cached
    // provider sits under: only a check ahead of the lookup refuses it rather than handing that
    // provider out.
    const connection = makeConnection("postgres", { id: "cached-read-write", host: "db.internal", port: 5432 });
    const cached = await getOrCreateProvider(connection);
    expect(cached.isConnected()).toBe(true);

    await expect(getOrCreateProvider({ ...connection, readOnly: notABoolean })).rejects.toThrow(
      "readOnly must be true or false.",
    );
  });

  test("acquireExecutionProfileProvider refuses before the profiled cache and before the tunnel", async () => {
    const connection = makeConnection("postgres", {
      id: "read-only-profiled",
      host: "db.internal",
      port: 5432,
      readOnly: true,
      sshTunnel: bastion,
    });

    await expect(acquireExecutionProfileProvider(connection, "agent-operations")).rejects.toThrow(
      unenforced("postgres"),
    );

    expect(mockReleaseUnopenedTunnel).not.toHaveBeenCalled();
    expect(mockCreateSSHTunnel).not.toHaveBeenCalled();
    expect(getExecutionProfileCacheStats().size).toBe(0);
  });

  test("acquireExecutionProfileProvider refuses a mode that is not a boolean although a profiled provider is cached under its key", async () => {
    // The profiled key embeds the provider cache key, so the same reading holds there: the check has
    // to come before the profiled cache is consulted.
    const connection = makeConnection("postgres", { id: "cached-profiled", host: "db.internal", port: 5432 });
    const cached = await acquireExecutionProfileProvider(connection, "agent-operations");
    expect(cached.isConnected()).toBe(true);

    await expect(
      acquireExecutionProfileProvider({ ...connection, readOnly: notABoolean }, "agent-operations"),
    ).rejects.toThrow("readOnly must be true or false.");
  });

  test("withOneShotTunnel refuses before it dials, and never runs its callback", async () => {
    const run = mock(async () => "ran");
    const connection = makeConnection("postgres", {
      id: "read-only-one-shot",
      host: "db.internal",
      port: 5432,
      readOnly: true,
      sshTunnel: bastion,
    });

    await expect(withOneShotTunnel(connection, run)).rejects.toThrow(unenforced("postgres"));

    expect(run).not.toHaveBeenCalled();
    expect(mockCreateSSHTunnel).not.toHaveBeenCalled();
  });

  test("withOneShotTunnel refuses a connection with no tunnel too, and never runs its callback", async () => {
    // The pass-through branch hands the callback the connection as it is, so a check placed only on
    // the tunnelled path would let the callback build and connect a provider for it.
    const run = mock(async () => "ran");

    await expect(withOneShotTunnel(makeConnection("postgres", { readOnly: true }), run)).rejects.toThrow(
      unenforced("postgres"),
    );

    expect(run).not.toHaveBeenCalled();
  });
});

// ─── A connection whose type names no provider is refused before anything else (FND-1) ──

describe("a connection whose type names no provider (FND-1)", () => {
  const bastion: SSHTunnelConfig = {
    enabled: true,
    host: "bastion.example.com",
    port: 22,
    username: "jump",
    authMethod: "password",
    password: "pw",
  };

  /** The lines `createDatabaseProvider` logs, one for every provider it builds. */
  const buildLines = (log: { readonly mock: { readonly calls: readonly (readonly unknown[])[] } }) =>
    log.mock.calls.filter(([line]) => String(line).startsWith("[DB] Creating"));

  const rejection = async (run: () => Promise<unknown>): Promise<unknown> => {
    try {
      await run();
    } catch (error) {
      return error;
    }
    return undefined;
  };

  const tunnelled = (type: string | undefined) =>
    ({
      id: `fnd1-${String(type)}`,
      name: "Unknown",
      type,
      host: "db.internal",
      port: 5432,
      sshTunnel: bastion,
      createdAt: new Date(),
    }) as unknown as DatabaseConnection;

  test("createDatabaseProvider refuses an unknown type by name before it builds anything", async () => {
    const log = spyOn(console, "log").mockImplementation(() => {});
    try {
      const error = await rejection(() => createDatabaseProvider(makeConnection("acmefoo")));
      expect(error).toBeInstanceOf(UnknownProviderError);
      expect((error as UnknownProviderError).reason).toBe("unknown");
      expect((error as UnknownProviderError).typeId).toBe("acmefoo");
      expect((error as Error).message).toBe(unknownTypeSentence("acmefoo"));
      expect(buildLines(log)).toEqual([]);
    } finally {
      log.mockRestore();
    }
  });

  test("createDatabaseProvider refuses a connection with no type as absent, not with a TypeError", async () => {
    const connection = makeConnection("postgres");
    delete (connection as { type?: unknown }).type;
    const error = await rejection(() => createDatabaseProvider(connection));
    expect(error).toBeInstanceOf(UnknownProviderError);
    expect((error as UnknownProviderError).reason).toBe("absent");
    expect((error as Error).message).toBe(ABSENT_TYPE_SENTENCE);
  });

  test.each(["constructor", "__proto__", "toString", "hasOwnProperty", "valueOf"])(
    "createDatabaseProvider refuses the prototype key %p as unknown",
    async (type) => {
      const error = await rejection(() => createDatabaseProvider(makeConnection(type)));
      expect(error).toBeInstanceOf(UnknownProviderError);
      expect((error as UnknownProviderError).typeId).toBe(type);
    },
  );

  test("an unknown type with readOnly: true is refused for its type, not for the mode", async () => {
    const error = await rejection(() => createDatabaseProvider(makeConnection("acmefoo", { readOnly: true })));
    expect(error).toBeInstanceOf(UnknownProviderError);
    expect((error as Error).message).toBe(unknownTypeSentence("acmefoo"));
  });

  test("an unknown type is refused for its type while LIBREDB_ENABLED_PROVIDERS is set", async () => {
    const before = process.env.LIBREDB_ENABLED_PROVIDERS;
    process.env.LIBREDB_ENABLED_PROVIDERS = "postgres";
    try {
      const error = await rejection(() => createDatabaseProvider(makeConnection("acmefoo")));
      expect(error).toBeInstanceOf(UnknownProviderError);
      expect((error as Error).message).toBe(unknownTypeSentence("acmefoo"));
    } finally {
      if (before === undefined) delete process.env.LIBREDB_ENABLED_PROVIDERS;
      else process.env.LIBREDB_ENABLED_PROVIDERS = before;
    }
  });

  test("an unknown type is refused for its type while DB_HTTP_BLOCK_PRIVATE_HOSTS is invalid, by every entry point, before the tunnel", async () => {
    const before = process.env.DB_HTTP_BLOCK_PRIVATE_HOSTS;
    setEgressFlag("yes");
    const run = mock(async () => "ran");
    try {
      const built = await rejection(() => createDatabaseProvider(makeConnection("acmefoo")));
      expect(built).toBeInstanceOf(UnknownProviderError);
      expect((built as Error).message).toBe(unknownTypeSentence("acmefoo"));
      for (const refused of [
        await rejection(() => getOrCreateProvider(tunnelled("acmefoo"))),
        await rejection(() => acquireExecutionProfileProvider(tunnelled("acmefoo"), "agent-operations")),
        await rejection(() => withOneShotTunnel(tunnelled("acmefoo"), run)),
      ]) {
        expect(refused).toBeInstanceOf(UnknownProviderError);
        expect((refused as Error).message).toBe(unknownTypeSentence("acmefoo"));
      }
    } finally {
      setEgressFlag(before);
    }
    expect(run).not.toHaveBeenCalled();
    expect(mockReleaseUnopenedTunnel).not.toHaveBeenCalled();
    expect(mockCreateSSHTunnel).not.toHaveBeenCalled();
    expect(getProviderCacheStats().size).toBe(0);
    expect(getExecutionProfileCacheStats().size).toBe(0);
  });

  test("a record with neither an id nor a type is refused for its type by both cached entry points", async () => {
    const connection = { name: "Neither", host: "db.internal", port: 5432 } as unknown as DatabaseConnection;
    const cached = await rejection(() => getOrCreateProvider(connection));
    expect(cached).toBeInstanceOf(UnknownProviderError);
    const profiled = await rejection(() => acquireExecutionProfileProvider(connection, "agent-operations"));
    expect(profiled).toBeInstanceOf(UnknownProviderError);
    expect(getProviderCacheStats().size).toBe(0);
    expect(getExecutionProfileCacheStats().size).toBe(0);
  });

  test("getOrCreateProvider refuses an unknown tunnelled type before the tunnel and the cache", async () => {
    const log = spyOn(console, "log").mockImplementation(() => {});
    try {
      const error = await rejection(() => getOrCreateProvider(tunnelled("acmefoo")));
      expect(error).toBeInstanceOf(UnknownProviderError);
      expect(buildLines(log)).toEqual([]);
    } finally {
      log.mockRestore();
    }
    expect(mockReleaseUnopenedTunnel).not.toHaveBeenCalled();
    expect(mockCreateSSHTunnel).not.toHaveBeenCalled();
    expect(getProviderCacheStats().size).toBe(0);
  });

  test("acquireExecutionProfileProvider refuses an unknown tunnelled type before the tunnel and the cache", async () => {
    const error = await rejection(() => acquireExecutionProfileProvider(tunnelled("acmefoo"), "agent-operations"));
    expect(error).toBeInstanceOf(UnknownProviderError);
    expect(mockReleaseUnopenedTunnel).not.toHaveBeenCalled();
    expect(mockCreateSSHTunnel).not.toHaveBeenCalled();
    expect(getExecutionProfileCacheStats().size).toBe(0);
  });

  test("withOneShotTunnel refuses an unknown tunnelled type before it dials, and never runs its callback", async () => {
    const run = mock(async () => "ran");
    const error = await rejection(() => withOneShotTunnel(tunnelled("acmefoo"), run));
    expect(error).toBeInstanceOf(UnknownProviderError);
    expect(mockCreateSSHTunnel).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });

  test("the same tunnelled record with a type id opens its tunnel and is cached, as before", async () => {
    const provider = await getOrCreateProvider(tunnelled("postgres"));
    expect(provider.isConnected()).toBe(true);
    expect(mockCreateSSHTunnel).toHaveBeenCalledTimes(1);
    expect(getProviderCacheStats().connections).toEqual(["fnd1-postgres"]);
  });
});

/**
 * A tunnelled connection whose provider refuses to be built.
 *
 * Both cached entry points dial the tunnel before they build the provider, so a refusal raised while the provider is
 * built (a constructor's `validate()`) came after the tunnel. It was raised outside the code that closes a freshly
 * dialled tunnel, so the SSH client and its loopback listener stayed open, pooled under a connection id no cache entry
 * held. The idle sweep never reached them; only a disconnect of the connection (`removeProvider`) or the eviction of
 * another entry of the same id closed them, and a `seed:` connection's disconnect removes nothing without governance.
 * MySQL without a database and Apache Cassandra without a local data centre are two such refusals; each entry point is
 * tested with both.
 */
describe("a tunnelled connection its provider refuses to build", () => {
  const bastion: SSHTunnelConfig = {
    enabled: true,
    host: "bastion.example.com",
    port: 22,
    username: "jump",
    authMethod: "password",
    password: "pw",
  };

  // MySQL alone: Apache Cassandra without a local data centre was the second record until core refused Cassandra's
  // tunnel before any dial (FND-2 slice 5), and one constructor refusal drives every release path below.
  const refusedRecords = [
    {
      label: "MySQL without a database",
      connection: makeConnection("mysql", { id: "refused-mysql", port: 3306, database: undefined, sshTunnel: bastion }),
      sentence: "Database name is required for MySQL",
    },
  ];

  const rejection = async (run: () => Promise<unknown>): Promise<unknown> => {
    try {
      await run();
    } catch (error) {
      return error;
    }
    return undefined;
  };

  /** The tunnel the factory was handed by its one `createSSHTunnel` call. */
  const dialledTunnel = async () => {
    expect(mockCreateSSHTunnel).toHaveBeenCalledTimes(1);
    return (await mockCreateSSHTunnel.mock.results[0]?.value) as { close: ReturnType<typeof mock> };
  };

  for (const { label, connection, sentence } of refusedRecords) {
    test(`getOrCreateProvider releases the tunnel it was handed and raises the refusal unchanged: ${label}`, async () => {
      const error = await rejection(() => getOrCreateProvider(connection));

      expect(error).toBeInstanceOf(DatabaseConfigError);
      expect((error as Error).message).toBe(sentence);
      expect((await dialledTunnel()).close).toHaveBeenCalledTimes(1);
      expect(getProviderCacheStats().size).toBe(0);
    });

    test(`acquireExecutionProfileProvider releases the tunnel it was handed and raises the refusal unchanged: ${label}`, async () => {
      const error = await rejection(() => acquireExecutionProfileProvider(connection, "agent-operations"));

      expect(error).toBeInstanceOf(DatabaseConfigError);
      expect((error as Error).message).toBe(sentence);
      expect((await dialledTunnel()).close).toHaveBeenCalledTimes(1);
      expect(getExecutionProfileCacheStats().size).toBe(0);
    });
  }

  test("a tunnel the pool keeps for another caller stays open after the refusal, on both entry points", async () => {
    const [{ connection, sentence }] = refusedRecords;
    mockReleaseUnopenedTunnel.mockImplementationOnce(async () => {});
    const editor = await rejection(() => getOrCreateProvider(connection));
    mockReleaseUnopenedTunnel.mockImplementationOnce(async () => {});
    const profiled = await rejection(() => acquireExecutionProfileProvider(connection, "agent-operations"));

    expect((editor as Error).message).toBe(sentence);
    expect((profiled as Error).message).toBe(sentence);
    expect(mockCreateSSHTunnel).toHaveBeenCalledTimes(2);
    const tunnels = (await Promise.all(mockCreateSSHTunnel.mock.results.map((result) => result.value))) as {
      close: ReturnType<typeof mock>;
    }[];
    expect(mockReleaseUnopenedTunnel.mock.calls).toEqual(tunnels.map((tunnel) => [tunnel]));
    for (const tunnel of tunnels) expect(tunnel.close).not.toHaveBeenCalled();
  });

  test("a tunnel that fails to close is logged, and the refusal is still what the caller gets", async () => {
    const [{ connection, sentence }] = refusedRecords;
    const failingTunnel = async (_id: string, _ssh: unknown, remoteHost: string, remotePort: number) => ({
      localHost: "127.0.0.1",
      localPort: 54321,
      remoteHost,
      remotePort,
      close: mock(async () => {
        throw new Error("tunnel close failed");
      }),
    });
    mockCreateSSHTunnel.mockImplementationOnce(failingTunnel).mockImplementationOnce(failingTunnel);
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      const editor = await rejection(() => getOrCreateProvider(connection));
      const profiled = await rejection(() => acquireExecutionProfileProvider(connection, "agent-operations"));

      expect(editor).toBeInstanceOf(DatabaseConfigError);
      expect((editor as Error).message).toBe(sentence);
      expect(profiled).toBeInstanceOf(DatabaseConfigError);
      expect((profiled as Error).message).toBe(sentence);
      expect(warn.mock.calls).toEqual([
        [
          "[DB] Error closing the SSH tunnel of a provider that did not open",
          { connectionId: "refused-mysql", error: "Error: tunnel close failed" },
        ],
        [
          "[DB] Error closing the SSH tunnel of a provider that did not open",
          { connectionId: "refused-mysql", error: "Error: tunnel close failed" },
        ],
      ]);
    } finally {
      warn.mockRestore();
    }
  });

  test("a tunnel close failure that holds the connection's credential is logged withheld on both entry points", async () => {
    const [{ connection, sentence }] = refusedRecords;
    const password = randomUUID();
    const secret = { ...connection, password };
    const failingTunnel = async (_id: string, _ssh: unknown, remoteHost: string, remotePort: number) => ({
      localHost: "127.0.0.1",
      localPort: 54321,
      remoteHost,
      remotePort,
      close: mock(async () => {
        throw echoing(password);
      }),
    });
    mockCreateSSHTunnel.mockImplementationOnce(failingTunnel).mockImplementationOnce(failingTunnel);
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      const editor = await rejection(() => getOrCreateProvider(secret));
      const profiled = await rejection(() => acquireExecutionProfileProvider(secret, "agent-operations"));

      expect((editor as Error).message).toBe(sentence);
      expect((profiled as Error).message).toBe(sentence);
      const line: [string, { connectionId: string; error: string }] = [
        "[DB] Error closing the SSH tunnel of a provider that did not open",
        { connectionId: "refused-mysql", error: withheldLine("Error") },
      ];
      expect(warn.mock.calls).toEqual([line, line]);
      expect(JSON.stringify(warn.mock.calls)).not.toContain(password);
    } finally {
      warn.mockRestore();
    }
  });
});

/**
 * Grounding a plan run on a file the editor already has open (#498).
 *
 * The real package, the real factory and a real file: the lock these assert against is
 * the driver's own. `acquireExecutionProfileProvider` used to open a SECOND handle here
 * and be refused every time, and because a `ConnectionError` becomes an unavailable
 * capture rather than a failure, the run went on silently ungrounded. The condition was
 * "the connection's ordinary provider is connected", which is true from the moment
 * anyone browses the connection in the sidebar - so in practice it was every run.
 */
describe("grounding a plan run while the writable provider holds the file (B49)", () => {
  // The agent's grounding walk reads through the host core's tree calls, so this group composes its own core.
  beforeAll(() => installHostCore(createHostCore(), "test"));
  afterAll(forgetHostCore);

  const frozenClock = () => 1_700_000_000_000;

  let dir: string;
  let seq = 0;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "libredb-factory-grounding-"));
  });

  afterAll(async () => {
    /*
     * The cache is emptied before the directory goes, and the await is the point.
     * Nothing else clears it after the last test of this group, so a provider that connected
     * here still holds an open handle on a file inside `dir`. POSIX unlinks an open file
     * and never complains, so the old spelling looked correct on Linux and macOS; Windows
     * refuses to remove a file that is open and answers EBUSY, and `force: true` only
     * swallows ENOENT.
     */
    await clearProviderCache();
    rmSync(dir, { recursive: true, force: true });
  });

  /** A seeded libredb file of its own, so no test inherits another's lock. */
  function seededConn(overrides: Partial<DatabaseConnection> = {}): DatabaseConnection {
    seq += 1;
    const file = join(dir, `grounding-${seq}.libredb`);
    const db = libreOpen({ path: file });
    const store = libreKv(db);
    store.set("user:1", "Ada");
    store.set("order:1", "42");
    store.set("config", "on");
    db.close();
    return makeConnection("libredb", { id: `libredb-grounding-${seq}`, database: file, ...overrides });
  }

  function planContext(connection: DatabaseConnection, provider: DatabaseProvider): AgentToolContext {
    return {
      runId: "run-libredb-grounding",
      modelId: "unmeasured-model-for-tests",
      // A PLAN run: it is handed no tools, and this schema read is the server's own.
      mode: "planning",
      workflowType: "investigation",
      actor: { sessionId: "session-1", role: "user" },
      connection,
      capabilities: provider.getCapabilities(),
      labels: provider.getLabels(),
      registry: createCanonicalOperationRegistry(),
      scope: createTargetScope(connection.id),
      tracker: new ExecutionBudgetTracker(),
      artifacts: new ExecutionArtifactStore<QueryResult>({ ttlMs: 60_000, maxArtifacts: 16 }),
      deadline: new AgentRunDeadline(AGENT_WORKFLOW_BUDGETS.investigation.policy.budgets.maxTotalRunMs, frozenClock),
      repairs: new AgentRepairLedger(),
      sessions: LEGACY_RUN_SESSIONS,
      acquireProvider: (target, profile) =>
        acquireExecutionProfileProvider(legacyConnection(servedEngineRecord(target.type), target), profile),
      clock: frozenClock,
    };
  }

  test("the run is grounded from the handle the editor already holds", async () => {
    const connection = seededConn();
    const writable = await getOrCreateProvider(connection);
    expect(writable.isConnected()).toBe(true);

    const capture = await captureContextSnapshot(planContext(connection, writable));

    expect(capture.kind).toBe("captured");
    if (capture.kind !== "captured") throw new Error("unreachable");
    expect(capture.snapshot.readVia).toBe("provider-inventory");
    expect(capture.snapshot.objects.map((t) => t.name).sort()).toEqual(["config", "order:*", "user:*"]);
    // The handle was BORROWED: the profiled cache owns nothing, so no eviction there
    // can close the file under the editor's own session.
    expect(getExecutionProfileCacheStats()).toEqual({ size: 0, connections: [] });
    expect(writable.isConnected()).toBe(true);
  });

  test("the same run without the reuse is ungrounded, and nothing about it looks like a failure", async () => {
    // The control arm. An agent credential opts the acquisition out of borrowing (it
    // cannot substitute one principal for another), and libredb declares the "none" agent
    // credential form, so the credential is refused before a second handle opens the file:
    // the refusal becomes an unavailable capture instead of an error anyone sees. Before
    // PR 0.7 this run opened its own handle and hit the lock, which mapped to the same code.
    const connection = seededConn({ agentUser: "agent_ro", agentPassword: "secret" });
    const writable = await getOrCreateProvider(connection);

    const capture = await captureContextSnapshot(planContext(connection, writable));

    expect(capture.kind).toBe("unavailable");
    if (capture.kind !== "unavailable") throw new Error("unreachable");
    expect(capture.reasonCode).toBe("CATALOG_READ_REFUSED");
    expect(capture.detail).toContain("configures an agent credential that could not be resolved");
  });
});

describe("cached connection query timeout", () => {
  test.each([false, true])(
    "replaces the cached provider even when disconnect rejects (profiled: %s)",
    async (profiled) => {
      const acquire = (connection: DatabaseConnection) =>
        profiled ? acquireExecutionProfileProvider(connection, "agent-read-only") : getOrCreateProvider(connection);
      const connection = makeConnection("postgres");
      const initial = await acquire(connection);
      initial.disconnect = mock(async () => {
        throw new Error("socket already gone");
      });
      const changed = { ...connection, queryTimeout: 120000 };
      const fresh = await acquire(changed);
      expect(fresh).not.toBe(initial);
      expect(fresh.isConnected()).toBe(true);
      expect(await acquire(changed)).toBe(fresh);
      const restored = await acquire(connection);
      expect(restored).not.toBe(initial);
      expect(restored).not.toBe(fresh);
      expect(restored.isConnected()).toBe(true);
    },
  );
  test.each([false, true])(
    "recreates a provider after changing or clearing the timeout (profiled: %s)",
    async (profiled) => {
      const acquire = (connection: DatabaseConnection) =>
        profiled ? acquireExecutionProfileProvider(connection, "agent-read-only") : getOrCreateProvider(connection);
      const connection = makeConnection("postgres");
      const initial = await acquire(connection);
      const updated = await acquire({ ...connection, queryTimeout: 120000 });
      expect(updated).not.toBe(initial);
      expect(initial.isConnected()).toBe(false);
      expect((updated as unknown as { queryTimeout: number }).queryTimeout).toBe(120000);
      expect(await acquire({ ...connection, queryTimeout: 120000 })).toBe(updated);
      const cleared = await acquire(connection);
      expect(cleared).not.toBe(updated);
      expect(updated.isConnected()).toBe(false);
      expect((cleared as unknown as { queryTimeout: number }).queryTimeout).toBe(60000);
    },
  );
  test.each([false, true])(
    "a failed disconnect after a timeout change is logged withheld when its text holds the connection's credential, and as its own text when it holds none (profiled: %s)",
    async (profiled) => {
      const acquire = (connection: DatabaseConnection) =>
        profiled ? acquireExecutionProfileProvider(connection, "agent-read-only") : getOrCreateProvider(connection);
      const password = randomUUID();
      const connection = makeConnection("postgres", { id: "timeout-change-log", password });
      const warn = spyOn(logger, "warn").mockImplementation(() => {});
      try {
        const initial = await acquire(connection);
        initial.disconnect = async () => {
          throw echoing(password);
        };
        const changed = await acquire({ ...connection, queryTimeout: 120000 });
        changed.disconnect = async () => {
          throw new Error("socket already gone");
        };
        await acquire(connection);

        expect(warn.mock.calls).toEqual([
          [
            "[DB] Error disconnecting provider after query timeout change",
            { connectionId: "timeout-change-log", error: withheldLine("Error") },
          ],
          [
            "[DB] Error disconnecting provider after query timeout change",
            { connectionId: "timeout-change-log", error: "Error: socket already gone" },
          ],
        ]);
        expect(JSON.stringify(warn.mock.calls)).not.toContain(password);
      } finally {
        warn.mockRestore();
      }
    },
  );
});

// ============================================================================
// The tunnel's far end reaches the plan seal (X23)
// ----------------------------------------------------------------------------
// `getOrCreateProvider` rewrites `host` and `port` to the tunnel's LOCAL endpoint
// before the provider is built, and every sealing provider digests `this.config`.
// The routes digest the record the request RESOLVED, which still names the far end.
// These assertions drive BOTH sides through the real factory: the left-hand digest
// is the exact expression `postgres.ts`, `trino/index.ts` and `redis.ts` evaluate.
// ============================================================================

describe("a tunnelled provider fingerprints the far end (X23)", () => {
  const BASTION: SSHTunnelConfig = {
    enabled: true,
    host: "bastion.internal",
    port: 22,
    username: "jump",
    authMethod: "password",
    password: "pw",
  };

  /** A distinct id per case: `getOrCreateProvider` caches on it. */
  function record(id: string, overrides: Partial<DatabaseConnection> = {}): DatabaseConnection {
    return makeConnection("postgres", {
      id,
      host: "db.internal",
      port: 5432,
      database: "app",
      sshTunnel: BASTION,
      ...overrides,
    });
  }

  /** The provider's side of the comparison, taken from the factory rather than hand-built. */
  async function sealedBy(connection: DatabaseConnection): Promise<string> {
    const provider = await getOrCreateProvider(connection);
    // The rewrite really happened, so the equality below is not passing by never having moved.
    expect(provider.config.host).toBe("127.0.0.1");
    expect(provider.config.port).toBe(54321);
    return await connectionFingerprint(provider.config);
  }

  test("the two sides of the edit-plan comparison agree", async () => {
    const stored = record("x23-agree");
    expect(await sealedBy(stored)).toBe(await connectionFingerprint(stored));
  });

  test("the property the digest exists for survives: same bastion, two databases", async () => {
    // Two databases behind the SAME bastion reach the SAME local endpoint - both providers
    // are handed `127.0.0.1:54321` - so this is the collision a fix that simply dropped
    // `host` and `port` from the frame would produce.
    const left = record("x23-same-bastion-a", { database: "app" });
    const right = record("x23-same-bastion-b", { database: "billing" });
    expect(await sealedBy(left)).not.toBe(await sealedBy(right));
  });

  test("the property the digest exists for survives: same far end, two bastions", async () => {
    // Identical `db.internal:5432`, reached through two different machines. `tunnelRoute`
    // is what separates them and this proves the far end did not displace it.
    const ours = record("x23-bastion-ours");
    const theirs = record("x23-bastion-theirs", { sshTunnel: { ...BASTION, host: "attacker.example" } });
    expect(await sealedBy(ours)).not.toBe(await sealedBy(theirs));
    expect(await sealedBy(theirs)).toBe(await connectionFingerprint(theirs));
  });

  test("the control: an untunnelled provider is untouched by any of this", async () => {
    const plain = makeConnection("postgres", { id: "x23-plain", host: "db.internal", port: 5432, database: "app" });
    const provider = await getOrCreateProvider(plain);
    expect(provider.config.host).toBe("db.internal");
    expect(await connectionFingerprint(provider.config)).toBe(await connectionFingerprint(plain));
    // And it is NOT the tunnelled record's digest: a carrier that leaked into the untunnelled
    // path, or a frame that dropped the tunnel, would make these two the same server.
    expect(await connectionFingerprint(plain)).not.toBe(await connectionFingerprint(record("x23-plain-twin")));
  });

  test("the far end cannot be stored, because it does not survive JSON", async () => {
    // Property 3 of the ruling, asserted rather than argued. Every connection this app
    // resolves has been through `JSON.parse` on the way out of storage or off the wire, and a
    // symbol-keyed property is dropped by `JSON.stringify` and unwritable by `JSON.parse`. So
    // the digest-deciding value cannot be set by whoever stores or posts the connection.
    const stored = record("x23-no-json");
    const provider = await getOrCreateProvider(stored);
    const roundTripped = JSON.parse(JSON.stringify(provider.config)) as DatabaseConnection;
    expect(await connectionFingerprint(roundTripped)).not.toBe(await connectionFingerprint(stored));
    // Fail closed: what a round trip leaves is the LOCAL endpoint, which is what the routes
    // refuse. The seal never falls back to "equal if we cannot tell". The route marker is a
    // symbol too and the provider holds no `sshTunnel` (FND-2 slice 5b), so no route is left.
    const localOnly: DatabaseConnection = { ...stored, host: "127.0.0.1", port: 54321 };
    delete localOnly.sshTunnel;
    expect(await connectionFingerprint(roundTripped)).toBe(await connectionFingerprint(localOnly));
  });

  test("the execution-profile path carries it too, credential substitution and all", async () => {
    // The second rewrite site. It has no sealing caller today, and a fix that covered one
    // site and not the other would be half a fix that nobody notices until it has one.
    const stored = record("x23-profile", { agentUser: "agent_ro", agentPassword: "s3cret" });
    const provider = await acquireExecutionProfileProvider(stored, "agent-read-only");
    expect(provider.config.host).toBe("127.0.0.1");
    // `user` IS in the frame and the acquisition substituted it, so the digest that must match
    // is the record's with the agent's role on it - which is the connection this provider is.
    expect(await connectionFingerprint(provider.config)).toBe(
      await connectionFingerprint({ ...stored, user: "agent_ro" }),
    );
  });

  test("the one-shot scope carries it too", async () => {
    // The third rewrite site: `test-connection` and `schema-snapshot` build a provider
    // outside both caches through here.
    const stored = record("x23-one-shot");
    const seen = await withOneShotTunnel(stored, async (effective) => {
      expect(effective.host).toBe("127.0.0.1");
      return await connectionFingerprint(effective);
    });
    expect(seen).toBe(await connectionFingerprint(stored));
  });
});

// ============================================================================
// The SSH tunnel's secret fields stay in core (FND-2, docs/SECURITY.md 3.41)
// ----------------------------------------------------------------------------
// Core dials the bastion with the record's tunnel password, private key and
// passphrase, and builds the provider from a copy of the connection without
// `sshTunnel`, the tunnel's route under `TUNNEL_ROUTE` in its place (slice 5b).
// Each entry point is driven here.
// ============================================================================

describe("the SSH tunnel's secret fields stay in core (FND-2)", () => {
  const TUNNEL_MARKER_ONE = "not-a-real-tunnel-marker-7f3a";
  const TUNNEL_MARKER_TWO = "not-a-real-tunnel-marker-91c2";
  const TUNNEL_MARKER_THREE = "not-a-real-tunnel-marker-5d0e";

  /** A tunnelled PostgreSQL record with a marker in each tunnel field the classification calls secret. */
  function record(id: string, overrides: Partial<DatabaseConnection> = {}): DatabaseConnection {
    return makeConnection("postgres", {
      id,
      host: "db.internal",
      port: 5432,
      database: "app",
      sshTunnel: {
        enabled: true,
        host: "bastion.internal",
        port: 22,
        username: "jump",
        authMethod: "privateKey",
        password: TUNNEL_MARKER_ONE,
        privateKey: TUNNEL_MARKER_TWO,
        passphrase: TUNNEL_MARKER_THREE,
      },
      ...overrides,
    });
  }

  function expectWithoutTunnelSecrets(provider: DatabaseProvider): void {
    expect(provider.config.host).toBe("127.0.0.1");
    expect(Object.hasOwn(provider.config, "sshTunnel")).toBe(false);
    // The route of the record's tunnel, written out by hand.
    expect((provider.config as WithTunnelRoute)[TUNNEL_ROUTE]).toBe("4:true16:bastion.internal2:224:jump");
    // The whole provider, not only its config: options and the execution context reach it too.
    expect(markersReachableFrom(provider, [TUNNEL_MARKER_ONE, TUNNEL_MARKER_TWO, TUNNEL_MARKER_THREE])).toEqual([]);
  }

  function expectRecordKeepsThem(stored: DatabaseConnection): void {
    expect(stored.sshTunnel?.password).toBe(TUNNEL_MARKER_ONE);
    expect(stored.sshTunnel?.privateKey).toBe(TUNNEL_MARKER_TWO);
    expect(stored.sshTunnel?.passphrase).toBe(TUNNEL_MARKER_THREE);
  }

  test("getOrCreateProvider dials the tunnel with the record's secret fields and builds the provider without the tunnel, its route under core's marker", async () => {
    const stored = record("fnd2-cached");
    const provider = await getOrCreateProvider(stored);
    expect(mockCreateSSHTunnel).toHaveBeenCalledTimes(1);
    // Core dials with the record's own tunnel object, the three secret fields in it.
    expect(mockCreateSSHTunnel.mock.calls[0]?.[1]).toBe(stored.sshTunnel);
    expectRecordKeepsThem(stored);
    expectWithoutTunnelSecrets(provider);
  });

  test("acquireExecutionProfileProvider builds its provider without the tunnel, its route under core's marker", async () => {
    const stored = record("fnd2-profile", { agentUser: "agent_ro", agentPassword: STAND_IN_AGENT_PASSWORD });
    const provider = await acquireExecutionProfileProvider(stored, "agent-read-only");
    expect(mockCreateSSHTunnel.mock.calls[0]?.[1]).toBe(stored.sshTunnel);
    expect(provider.config.user).toBe("agent_ro");
    expectWithoutTunnelSecrets(provider);
  });

  test("a provider built inside withOneShotTunnel holds no tunnel, its route under core's marker", async () => {
    const stored = record("fnd2-one-shot");
    const provider = await withOneShotTunnel(stored, async (effective) => {
      // The callback is core code and still receives the record's whole tunnel (plan Q1).
      expect(effective.sshTunnel).toBe(stored.sshTunnel);
      return await createDatabaseProvider(effective);
    });
    expect(mockCreateSSHTunnel.mock.calls[0]?.[1]).toBe(stored.sshTunnel);
    expectWithoutTunnelSecrets(provider);
  });

  const CONNECTION_REFUSAL =
    "A connection with an sshTunnel must be a plain object of data fields; no provider was built.";
  const TUNNEL_REFUSAL = "The connection's sshTunnel must be a plain object of data fields; no provider was built.";

  /** A tunnel whose `enabled` is a prototype getter, which a copy of the tunnel would lose. */
  class GetterTunnel {
    host = "bastion.internal";
    port = 22;
    username = "jump";
    password = TUNNEL_MARKER_ONE;
    get enabled(): boolean {
      return true;
    }
  }

  /**
   * Tunnelled records that are not plain data, each with the refusal that names it. An entry point that opens the tunnel
   * builds from a copy of the record, and a copy loses a field defined on the prototype or as not enumerable.
   */
  const NOT_PLAIN_DATA: Array<[string, (id: string) => DatabaseConnection, string]> = [
    [
      "a record whose database is not enumerable",
      (id) => {
        const hidden = record(id);
        Object.defineProperty(hidden, "database", { value: "app", enumerable: false });
        return hidden;
      },
      CONNECTION_REFUSAL,
    ],
    [
      "a record whose password is a prototype getter",
      (id) => {
        const withoutPassword = record(id);
        delete withoutPassword.password;
        const prototype = {
          get password(): string {
            return "stand-in-database-value";
          },
        };
        return Object.assign(Object.create(prototype) as DatabaseConnection, withoutPassword);
      },
      CONNECTION_REFUSAL,
    ],
    [
      "a tunnel whose enabled is a prototype getter",
      (id) => record(id, { sshTunnel: new GetterTunnel() as unknown as DatabaseConnection["sshTunnel"] }),
      TUNNEL_REFUSAL,
    ],
    [
      "a tunnel that is a string",
      (id) => record(id, { sshTunnel: "on" as unknown as DatabaseConnection["sshTunnel"] }),
      TUNNEL_REFUSAL,
    ],
  ];

  test.each(NOT_PLAIN_DATA)("withOneShotTunnel refuses by name, before it dials, %s", async (_case, build, refusal) => {
    const run = mock(async (effective: DatabaseConnection) => await createDatabaseProvider(effective));
    const error: unknown = await withOneShotTunnel(build("fnd2-shape-one-shot"), run).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DatabaseConfigError);
    expect((error as Error).message).toBe(refusal);
    expect(run).not.toHaveBeenCalled();
    expect(mockCreateSSHTunnel).not.toHaveBeenCalled();
  });

  test.each(NOT_PLAIN_DATA)(
    "getOrCreateProvider refuses by name, before the cache key and the dial, %s",
    async (_case, build, refusal) => {
      const error: unknown = await getOrCreateProvider(build("fnd2-shape-cached")).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(DatabaseConfigError);
      expect((error as Error).message).toBe(refusal);
      expect(mockCreateSSHTunnel).not.toHaveBeenCalled();
      expect(getProviderCacheStats().size).toBe(0);
    },
  );

  test.each(NOT_PLAIN_DATA)(
    "acquireExecutionProfileProvider refuses by name, before the cache key and the dial, %s",
    async (_case, build, refusal) => {
      const error: unknown = await acquireExecutionProfileProvider(
        build("fnd2-shape-profile"),
        "agent-read-only",
      ).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(DatabaseConfigError);
      expect((error as Error).message).toBe(refusal);
      expect(mockCreateSSHTunnel).not.toHaveBeenCalled();
      expect(getExecutionProfileCacheStats().size).toBe(0);
    },
  );

  test.each(NOT_PLAIN_DATA)(
    "createDatabaseProvider refuses by name, before it logs a build, %s",
    async (_case, build, refusal) => {
      const log = spyOn(console, "log");
      try {
        await expect(createDatabaseProvider(build("fnd2-shape-direct"))).rejects.toThrow(refusal);
        expect(log.mock.calls.filter(([line]) => String(line).startsWith("[DB] Creating"))).toEqual([]);
      } finally {
        log.mockRestore();
      }
    },
  );

  test("the caller's record keeps them", async () => {
    const cached = record("fnd2-keeps-cached");
    await getOrCreateProvider(cached);
    expectRecordKeepsThem(cached);
    const profiled = record("fnd2-keeps-profile", { agentUser: "agent_ro", agentPassword: STAND_IN_AGENT_PASSWORD });
    await acquireExecutionProfileProvider(profiled, "agent-read-only");
    expectRecordKeepsThem(profiled);
    const oneShot = record("fnd2-keeps-one-shot");
    await withOneShotTunnel(oneShot, async (effective) => await createDatabaseProvider(effective));
    expectRecordKeepsThem(oneShot);
  });
});

test("a denied SQLite caller cannot borrow a cached administrator handle", async () => {
  const connection = makeConnection("sqlite", { database: ":memory:" });
  const trusted = await getOrCreateProvider(connection, {}, { allowExternalFileAccess: true });
  try {
    await expect(getOrCreateProvider(connection, {}, { allowExternalFileAccess: false })).rejects.toThrow(
      "require an administrator",
    );
    expect(trusted.isConnected()).toBe(true);
    expect((await trusted.query("SELECT 1 AS value")).rows).toEqual([{ value: 1 }]);
  } finally {
    clearProviderCache();
  }
});

// ─── Snowflake: the two-argument build, the role split and removal ─────────

// Imported after the factory, which this file must evaluate first (the docblock above).
const { SnowflakeProvider } = await import("@/lib/db/providers/sql/snowflake/index");
const { SNOWFLAKE_FIELD_SENTENCES } = await import("@/lib/db/providers/sql/snowflake/account-host");
const { testConnection } = await import("@/lib/api/test-connection");
const { databaseErrorBody } = await import("@/lib/api/error-body");

describe("the Snowflake provider in the factory", () => {
  /**
   * Generated once per run, so it is never a literal credential in test source, and shared by every connection below,
   * so two of them differ only where a test makes them differ.
   */
  const token = crypto.randomUUID();
  /** A Snowflake connection as a census builds one: nothing in it is read before connect(). */
  const snowflake = (overrides: Partial<DatabaseConnection> = {}): DatabaseConnection =>
    makeConnection("snowflake", {
      host: "myorg-myaccount",
      port: undefined,
      user: "studio_svc",
      role: "STUDIO_RO",
      authMethod: "pat",
      password: token,
      warehouse: "STUDIO_WH",
      ...overrides,
    });

  /** connect() stubbed to mark the provider connected and send nothing, as the file stubs other providers. */
  function stubConnect() {
    return spyOn(SnowflakeProvider.prototype, "connect").mockImplementation(async function (
      this: InstanceType<typeof SnowflakeProvider>,
    ) {
      (this as unknown as { setConnected(connected: boolean): void }).setConnected(true);
    });
  }

  test("builds SnowflakeProvider with three arguments, the third the build context, so no deps reach it from a connection", async () => {
    const source = readFileSync(join(import.meta.dir, "../../src/lib/provider-host/legacy-adapter/open.ts"), "utf8");
    const start = source.indexOf('case "snowflake": {');
    expect(start).toBeGreaterThan(-1);
    // The case block ends at its own closing brace, the first one at the case's indentation.
    const block = source.slice(start, source.indexOf("\n    }", start));
    expect(block).toContain("new SnowflakeProvider(connection, options, context)");
    expect(block).not.toMatch(/new SnowflakeProvider\([^)]*,[^)]*,[^)]*,/);

    const provider = await createDatabaseProvider(snowflake());
    expect(provider).toBeInstanceOf(SnowflakeProvider);
    expect(provider.isConnected()).toBe(false);
  });

  test("two connections differing only in role are two cache entries, two instances, each with its own role", async () => {
    const connect = stubConnect();
    try {
      const first = await getOrCreateProvider(snowflake({ id: "sf-roles", role: "ROLE_A" }));
      const second = await getOrCreateProvider(snowflake({ id: "sf-roles", role: "ROLE_B" }));
      expect(first).not.toBe(second);
      expect(first.config.role).toBe("ROLE_A");
      expect(second.config.role).toBe("ROLE_B");
      expect(getProviderCacheStats()).toEqual({ size: 2, connections: ["sf-roles", "sf-roles"] });
      expect(connect).toHaveBeenCalledTimes(2);
      // The same role again is the first entry, not a third.
      expect(await getOrCreateProvider(snowflake({ id: "sf-roles", role: "ROLE_A" }))).toBe(first);
    } finally {
      connect.mockRestore();
    }
  });

  test("removeProvider calls disconnect() once per cached entry of the connection, shared and profiled", async () => {
    const connect = stubConnect();
    const disconnect = spyOn(SnowflakeProvider.prototype, "disconnect");
    try {
      const conn = snowflake({ id: "sf-remove" });
      await getOrCreateProvider(conn);
      await acquireExecutionProfileProvider(conn, "agent-operations");
      expect(getProviderCacheStats().size).toBe(1);
      expect(getExecutionProfileCacheStats().size).toBe(1);

      await removeProvider(conn.id);

      expect(disconnect).toHaveBeenCalledTimes(2);
      expect(getProviderCacheStats().size).toBe(0);
      expect(getExecutionProfileCacheStats().size).toBe(0);
    } finally {
      connect.mockRestore();
      disconnect.mockRestore();
    }
  });

  test("a key-pair connection with no key is refused by core before the provider is built, on every connect path", async () => {
    const connect = stubConnect();
    const log = spyOn(console, "log").mockImplementation(() => {});
    try {
      const record = snowflake({ id: "sf-no-key", authMethod: "keypair", password: undefined });
      for (const attempt of [
        () => createDatabaseProvider(record),
        () => getOrCreateProvider(record),
        () => acquireExecutionProfileProvider(record, "agent-operations"),
        () =>
          testConnection(record, legacyProviderEngine(record.type), {}, "/api/db/test-connection", {
            logged: false,
          }),
      ]) {
        // oxlint-disable-next-line no-await-in-loop -- each path is refused before the next is tried.
        const error: unknown = await attempt().catch((e: unknown) => e);
        expect(error).toBeInstanceOf(DatabaseConfigError);
        expect((error as Error).message).toBe(SNOWFLAKE_FIELD_SENTENCES.keyEmpty);
        // Nothing was sent, and the API answer says so: a client is never told to check its data after this refusal.
        expect(databaseErrorBody(error)?.body.outcome).toBe("not-sent");
      }
      expect(log.mock.calls.some(([line]) => String(line).startsWith("[DB] Creating snowflake provider"))).toBe(false);
      expect(getProviderCacheStats().size).toBe(0);
      expect(getExecutionProfileCacheStats().size).toBe(0);
      expect(connect).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
      connect.mockRestore();
    }
  });

  test("readProviderDeclarations answers for that connection", async () => {
    const declarations = await readProviderDeclarations(
      snowflake({ id: "sf-no-key-read", authMethod: undefined, password: undefined }),
    );
    // What the provider built with its token declares: reading declarations never connects, so it never refuses.
    expect(declarations.capabilities).toEqual((await createDatabaseProvider(snowflake())).getCapabilities());
  });

  test.each(["agent-read-only", "agent-handover"] as const)(
    "the %s profile is refused, since Snowflake is not on the review record, and nothing connects",
    async (profile) => {
      const connect = stubConnect();
      try {
        const error: unknown = await acquireExecutionProfileProvider(snowflake({ id: `sf-${profile}` }), profile).catch(
          (e: unknown) => e,
        );
        expect(error).toBeInstanceOf(ExecutionProfileError);
        expect((error as InstanceType<typeof ExecutionProfileError>).reasonCode).toBe("PROFILE_ENGINE_NOT_REVIEWED");
        expect(connect).not.toHaveBeenCalled();
        expect(getExecutionProfileCacheStats().size).toBe(0);
      } finally {
        connect.mockRestore();
      }
    },
  );
  test.each(["agent-read-only", "agent-handover"] as const)(
    "the %s profile is refused on an engine the review record does not list, by name, even when its provider implements queryReadOnly, and nothing is built or connected",
    async (profile) => {
      const connect = stubConnect();
      const planted = mock(async () => ({ rows: [], fields: [], rowCount: 0, executionTime: 0 }));
      const prototype = SnowflakeProvider.prototype as unknown as { queryReadOnly?: unknown };
      prototype.queryReadOnly = planted;
      try {
        // No tunnel: Snowflake takes none, and core refuses one before the review (FND-2 slice 5).
        const record = snowflake({ id: `sf-planted-${profile}`, port: 443 });
        const error: unknown = await acquireExecutionProfileProvider(record, profile).catch((e: unknown) => e);
        expect(error).toBeInstanceOf(ExecutionProfileError);
        expect((error as InstanceType<typeof ExecutionProfileError>).reasonCode).toBe("PROFILE_ENGINE_NOT_REVIEWED");
        expect((error as Error).message).toBe(
          'Provider type "snowflake" is not on the review record of engines that run agent and MCP statements, so no statement is sent on it, whatever its provider implements',
        );
        expect(connect).not.toHaveBeenCalled();
        expect(planted).not.toHaveBeenCalled();
        expect(mockCreateSSHTunnel).not.toHaveBeenCalled();
        expect(getExecutionProfileCacheStats().size).toBe(0);
      } finally {
        delete prototype.queryReadOnly;
        connect.mockRestore();
      }
    },
  );
});

// ─── The egress decision comes before any cache, tunnel or provider (FND-2 slice 2a) ──

describe("the egress decision comes before any cache, tunnel or provider (FND-2 slice 2a)", () => {
  const original = process.env.DB_HTTP_BLOCK_PRIVATE_HOSTS;
  // Generated per run: a fabricated credential is never written in the source.
  const bastion: SSHTunnelConfig = {
    enabled: true,
    host: "bastion.example.com",
    port: 22,
    username: "jump",
    authMethod: "password",
    password: crypto.randomUUID(),
  };
  const tunnelled = (id: string) =>
    makeConnection("postgres", { id, host: "db.internal", port: 5432, sshTunnel: bastion });

  /** The lines `createDatabaseProvider` logs, one for every provider it builds. */
  const buildLines = (log: { readonly mock: { readonly calls: readonly (readonly unknown[])[] } }) =>
    log.mock.calls.filter(([line]) => String(line).startsWith("[DB] Creating"));

  /** The error a call rejects with, so a case can pin its class: `toThrow` with an instance compares only the message. */
  const refusalOf = (run: () => Promise<unknown>): Promise<unknown> =>
    run().then(
      () => undefined,
      (error: unknown) => error,
    );

  beforeEach(() => {
    setEgressFlag("yes");
  });

  afterEach(() => {
    setEgressFlag(original);
  });

  test("createDatabaseProvider refuses an invalid DB_HTTP_BLOCK_PRIVATE_HOSTS by name for an engine the guard does not cover, and builds nothing", async () => {
    const log = spyOn(console, "log").mockImplementation(() => {});
    try {
      const refusal = await refusalOf(() => createDatabaseProvider(makeConnection("postgres")));
      expect(refusal).toBeInstanceOf(DatabaseConfigError);
      expect((refusal as Error).message).toBe(INVALID_EGRESS_SETTING);
      expect(buildLines(log)).toEqual([]);
    } finally {
      log.mockRestore();
    }
  });

  test("getOrCreateProvider refuses it before the cache and before the tunnel, and builds and opens nothing", async () => {
    const log = spyOn(console, "log").mockImplementation(() => {});
    try {
      const refusal = await refusalOf(() => getOrCreateProvider(tunnelled("egress-tunnelled")));
      expect(refusal).toBeInstanceOf(DatabaseConfigError);
      expect((refusal as Error).message).toBe(INVALID_EGRESS_SETTING);
      expect(buildLines(log)).toEqual([]);
    } finally {
      log.mockRestore();
    }

    expect(mockReleaseUnopenedTunnel).not.toHaveBeenCalled();
    expect(mockCreateSSHTunnel).not.toHaveBeenCalled();
    expect(getProviderCacheStats().size).toBe(0);
  });

  test("acquireExecutionProfileProvider refuses it before the profiled cache and before the tunnel", async () => {
    const refusal = await refusalOf(() =>
      acquireExecutionProfileProvider(tunnelled("egress-profiled"), "agent-operations"),
    );
    expect(refusal).toBeInstanceOf(DatabaseConfigError);
    expect((refusal as Error).message).toBe(INVALID_EGRESS_SETTING);

    expect(mockReleaseUnopenedTunnel).not.toHaveBeenCalled();
    expect(mockCreateSSHTunnel).not.toHaveBeenCalled();
    expect(getExecutionProfileCacheStats().size).toBe(0);
  });

  test("withOneShotTunnel refuses it before it dials, and never runs its callback", async () => {
    const run = mock(async () => "ran");

    const refusal = await refusalOf(() => withOneShotTunnel(tunnelled("egress-one-shot"), run));
    expect(refusal).toBeInstanceOf(DatabaseConfigError);
    expect((refusal as Error).message).toBe(INVALID_EGRESS_SETTING);

    expect(run).not.toHaveBeenCalled();
    expect(mockCreateSSHTunnel).not.toHaveBeenCalled();
  });

  test("the first build takes the decision and reports it once, and a later build reports nothing", async () => {
    setEgressFlag(undefined);
    const log = spyOn(console, "log").mockImplementation(() => {});
    const info = spyOn(logger, "info").mockImplementation(() => {});
    let reported: unknown[][] = [];
    try {
      await createDatabaseProvider(makeConnection("postgres", { id: "egress-first" }));
      await createDatabaseProvider(makeConnection("postgres", { id: "egress-second" }));
      reported = info.mock.calls.filter((call) => call[1]?.route === "egress-decision");
      expect(buildLines(log)).toHaveLength(2);
    } finally {
      log.mockRestore();
      info.mockRestore();
      forgetEgressDecision();
    }

    expect(reported).toEqual([
      [
        "Private database destinations are reachable",
        {
          route: "egress-decision",
          variable: "DB_HTTP_BLOCK_PRIVATE_HOSTS",
          blocksPrivateHosts: false,
          source: "default",
        },
      ],
    ]);
  });
});

// ─── The execution context createDatabaseProvider copies is plain data (FND-2 slice 2b) ──

describe("createDatabaseProvider refuses an execution context that is not plain data (FND-2 slice 2b)", () => {
  const REFUSAL = "The execution context must be a plain object of data fields; no provider was built.";

  /** A context whose `readOnly` and `sendsStatements` are prototype getters, as an agent profile class would hold them. */
  class AgentReadOnly {
    get readOnly(): boolean {
      return true;
    }
    get sendsStatements(): boolean {
      return true;
    }
  }

  /**
   * Contexts that are not plain data. The factory hands a provider a copy with core's egress decision added, and a copy
   * loses a field defined on the prototype or as not enumerable, so the provider would read its default where core read
   * the caller's value.
   */
  const NOT_PLAIN_DATA: Array<[string, () => ProviderExecutionContext]> = [
    ["a class instance whose readOnly is a prototype getter", () => new AgentReadOnly() as ProviderExecutionContext],
    [
      "an object that inherits allowExternalFileAccess: false",
      () => Object.create({ allowExternalFileAccess: false }) as ProviderExecutionContext,
    ],
    [
      "an object whose readOnly is not enumerable",
      () => Object.defineProperty({}, "readOnly", { value: true, enumerable: false }) as ProviderExecutionContext,
    ],
    [
      "an object whose readOnly is an own getter",
      () => Object.defineProperty({}, "readOnly", { get: () => true, enumerable: true }) as ProviderExecutionContext,
    ],
  ];

  test.each(NOT_PLAIN_DATA)("refuses by name, before it logs a build, %s", async (_case, build) => {
    const log = spyOn(console, "log").mockImplementation(() => {});
    let error: unknown;
    let lines: unknown[][] = [];
    try {
      error = await createDatabaseProvider(makeConnection("sqlite", { database: ":memory:" }), {}, build()).then(
        () => undefined,
        (e: unknown) => e,
      );
      lines = log.mock.calls.filter(([line]) => String(line).startsWith("[DB] Creating"));
    } finally {
      log.mockRestore();
    }
    expect(error).toBeInstanceOf(DatabaseConfigError);
    expect((error as Error).message).toBe(REFUSAL);
    expect(lines).toEqual([]);
  });

  test("a plain context, with a null prototype too, reaches the provider with every field and core's decision", async () => {
    const postgres = await import("@/lib/db/providers/sql/postgres");
    const RealProvider = postgres.PostgresProvider;
    // bun types a spied class as `Mock<never>`, since a class has no call signature, hence the cast.
    const constructed = spyOn(postgres, "PostgresProvider").mockImplementation(function (
      ...args: ConstructorParameters<typeof RealProvider>
    ) {
      return new RealProvider(...args);
    } as never);
    try {
      const bare = Object.assign(Object.create(null) as ProviderExecutionContext, { allowExternalFileAccess: true });
      await createDatabaseProvider(makeConnection("postgres", { id: "plain-literal" }), {}, { readOnly: true });
      await createDatabaseProvider(makeConnection("postgres", { id: "plain-bare" }), {}, bare);
      const egress = egressDecision();
      expect(constructed.mock.calls.map((call) => (call as unknown[])[2])).toEqual([
        { readOnly: true, egress },
        { allowExternalFileAccess: true, egress },
      ]);
    } finally {
      constructed.mockRestore();
    }
  });
});

describe("a provider receives only its engine's fields on every entry point (FND-2 slice 6)", () => {
  const PLAIN_DATA_REFUSAL = "A connection must be a plain object of data fields; no provider was built.";

  /** The provider's connection holds no field its engine does not receive. */
  function expectOnlyReceivedFields(provider: DatabaseProvider): void {
    const received: readonly string[] = providerFields(provider.config.type);
    expect(Object.keys(provider.config).filter((key) => !received.includes(key))).toEqual([]);
    expect(Object.hasOwn(provider.config, "agentUser")).toBe(false);
    expect(Object.hasOwn(provider.config, "agentPassword")).toBe(false);
  }

  /** A managed PostgreSQL seed carrying an agent credential with a generated password. */
  function seedWithAgent(
    id: string,
    agentPassword: string,
    owner: { user: string; password: string },
  ): DatabaseConnection {
    return projectSeedConnection(
      {
        id,
        name: id,
        type: "postgres",
        host: "localhost",
        port: 5432,
        database: "testdb",
        ...owner,
        agentUser: "agent_ro",
        agentPassword,
        roles: ["*"],
      },
      ["admin"],
    );
  }

  test("the editor provider of a seed with an agent credential holds neither agent field, and signs in with the record's own user and password", async () => {
    const agentPassword = crypto.randomUUID();
    const owner = { user: "owner", password: crypto.randomUUID() };
    const provider = await getOrCreateProvider(seedWithAgent("pg-s6-editor", agentPassword, owner));
    expectOnlyReceivedFields(provider);
    expect([provider.config.user, provider.config.password]).toEqual([owner.user, owner.password]);
    expect(markersReachableFrom(provider, [agentPassword])).toEqual([]);
  });

  test("the profiled provider holds neither agent field, and signs in with the agent's user and password", async () => {
    const agentPassword = crypto.randomUUID();
    const owner = { user: "owner", password: crypto.randomUUID() };
    const provider = await acquireExecutionProfileProvider(
      seedWithAgent("pg-s6-profile", agentPassword, owner),
      "agent-read-only",
    );
    expectOnlyReceivedFields(provider);
    expect([provider.config.user, provider.config.password]).toEqual(["agent_ro", agentPassword]);
    expect(markersReachableFrom(provider, [owner.password])).toEqual([]);
  });

  test("a secret-only engine's profiled provider signs in with the agent's secret as its password, and holds no agent field", async () => {
    const agentPassword = crypto.randomUUID();
    const conn = makeConnection("kubernetes", {
      id: "k8s-s6-profile",
      port: 6443,
      database: undefined,
      user: undefined,
      password: crypto.randomUUID(),
      agentPassword,
    });
    // Kubernetes' connect dials the API server, so its prototype's connect is stubbed for this test only.
    const prototype = Object.getPrototypeOf(await createDatabaseProvider(conn)) as DatabaseProvider;
    const spy = spyOn(prototype, "connect").mockImplementation(async function (this: DatabaseProvider) {
      (this as unknown as { setConnected(value: boolean): void }).setConnected(true);
    });
    try {
      const provider = await acquireExecutionProfileProvider(conn, "agent-operations");
      expectOnlyReceivedFields(provider);
      expect(provider.config.password).toBe(agentPassword);
    } finally {
      spy.mockRestore();
    }
  });

  test("a provider built inside withOneShotTunnel holds only its engine's fields", async () => {
    const agentPassword = crypto.randomUUID();
    const stored = makeConnection("postgres", {
      id: "pg-s6-one-shot",
      host: "db.internal",
      agentUser: "agent_ro",
      agentPassword,
      color: "red",
      environment: "production",
      schema: "elsewhere",
      sshTunnel: {
        enabled: true,
        host: "bastion.internal",
        port: 22,
        username: "jump",
        authMethod: "password",
        password: crypto.randomUUID(),
      },
    });
    const provider = await withOneShotTunnel(stored, async (effective) => await createDatabaseProvider(effective));
    expectOnlyReceivedFields(provider);
    expect(Object.hasOwn(provider.config, "schema")).toBe(false);
    expect(markersReachableFrom(provider, [agentPassword])).toEqual([]);
  });

  test("a record that is not plain data is refused by every entry point, and nothing is cached", async () => {
    class Connection {
      id = "pg-s6-class";
      name = "pg-s6-class";
      type = "postgres" as const;
      host = "localhost";
      port = 5432;
      database = "testdb";
      user = "test";
      createdAt = new Date(0);
    }
    const record = new Connection() as unknown as DatabaseConnection;
    const refusals = await Promise.all(
      [
        () => rawGetOrCreateProvider(record),
        () => rawAcquireExecutionProfileProvider(record, "agent-read-only"),
        () => readProviderDeclarations(record),
        () => createDatabaseProvider(record),
      ].map((build) => build().catch((error: unknown) => error)),
    );
    for (const refusal of refusals) {
      expect(refusal).toBeInstanceOf(DatabaseConfigError);
      expect((refusal as Error).message).toBe(PLAIN_DATA_REFUSAL);
    }
    expect(getProviderCacheStats().size).toBe(0);
    expect(getExecutionProfileCacheStats().size).toBe(0);
  });
  test("a class-instance record with an agent credential is refused by the profiled acquisition, and by withOneShotTunnel before its callback runs", async () => {
    const agentPassword = crypto.randomUUID();
    class ManagedConnection {
      id = "pg-s6-class-agent";
      name = "pg-s6-class-agent";
      type = "postgres" as const;
      host = "localhost";
      port = 5432;
      database = "testdb";
      user = "owner";
      managed = true;
      agentUser = "agent_ro";
      agentPassword = agentPassword;
    }
    const record = new ManagedConnection() as unknown as DatabaseConnection;
    let ran = false;
    const refusals = await Promise.all(
      [
        () => rawAcquireExecutionProfileProvider(record, "agent-read-only"),
        () => rawAcquireExecutionProfileProvider(record, "agent-operations"),
        () =>
          withOneShotTunnel(record, async () => {
            ran = true;
          }),
      ].map((build) => build().catch((error: unknown) => error)),
    );
    for (const refusal of refusals) {
      expect(refusal).toBeInstanceOf(DatabaseConfigError);
      expect((refusal as Error).message).toBe(PLAIN_DATA_REFUSAL);
    }
    expect(ran).toBe(false);
    expect(getExecutionProfileCacheStats().size).toBe(0);
  });

  test("a record that is not plain data is refused even when a plain record with the same cache key is cached", async () => {
    const fields = {
      id: "pg-s6-class-cached",
      name: "pg-s6-class-cached",
      type: "postgres" as const,
      host: "localhost",
      port: 5432,
      database: "testdb",
      user: "test",
      createdAt: new Date(0),
    };
    const plain: DatabaseConnection = { ...fields };
    const writable = await rawGetOrCreateProvider(plain);
    const profiled = await rawAcquireExecutionProfileProvider(plain, "agent-read-only");
    const cached = findCachedEditorEntry(plain.id, await editorCacheKey(plain));
    expect(cached?.opened.form === "provider" && cached.opened.provider).toBe(writable);
    // The same fields, inherited from a prototype: the cache key reads them as the plain record's.
    const record = Object.create({ ...fields }) as DatabaseConnection;
    expect(await editorCacheKey(record)).toBe(await editorCacheKey(plain));
    const refusals = await Promise.all(
      [() => rawGetOrCreateProvider(record), () => rawAcquireExecutionProfileProvider(record, "agent-read-only")].map(
        (build) => build().catch((error: unknown) => error),
      ),
    );
    for (const refusal of refusals) {
      expect(refusal).toBeInstanceOf(DatabaseConfigError);
      expect((refusal as Error).message).toBe(PLAIN_DATA_REFUSAL);
    }
    expect(getProviderCacheStats().size).toBe(1);
    expect(getExecutionProfileCacheStats().size).toBe(1);
    expect(profiled.isConnected()).toBe(true);
  });
});

const { errorKind, errorOutcome } = await import("@/lib/db/error-record");

describe("every refusal raised while a provider is built answers outcome not-sent (FND-2 slice 6c)", () => {
  /** A record whose class makes it something other than plain data. */
  class ClassConnection {
    id = "pg-s6c-class";
    name = "pg-s6c-class";
    type = "postgres" as const;
    host = "localhost";
    port = 5432;
    database = "testdb";
    createdAt = new Date(0);
  }
  interface BuildRefusal {
    readonly connection: () => DatabaseConnection;
    readonly execution?: () => ProviderExecutionContext;
    /** Whether `readProviderDeclarations` runs the check too: it never connects, so it skips two. */
    readonly declarations: boolean;
    /** Words of the refusal, so each fixture is held to the check it names and to no earlier one. */
    readonly says: string;
  }
  /** One refusal per check the build runs, each named for what it refuses. */
  const REFUSALS: Readonly<Record<string, BuildRefusal>> = {
    "a type that names no provider": {
      connection: () => makeConnection("not-an-engine"),
      declarations: true,
      says: 'No provider for the connection type "not-an-engine"',
    },
    "a type LIBREDB_ENABLED_PROVIDERS leaves out": {
      connection: () => makeConnection("mysql"),
      declarations: true,
      says: "The mysql provider is not available",
    },
    "a readOnly the engine cannot honour": {
      connection: () => makeConnection("databend", { readOnly: true }),
      declarations: true,
      says: "readOnly: true is refused for databend",
    },
    "an execution context that is not plain data": {
      connection: () => makeConnection("postgres"),
      execution: () => Object.create({ allowExternalFileAccess: false }) as ProviderExecutionContext,
      declarations: true,
      says: "The execution context must be a plain object",
    },
    "an owner without ownerPoolMax": {
      connection: () => makeConnection("postgres"),
      execution: () => ({ owner: "s6c-subject" }) as ProviderExecutionContext,
      declarations: true,
      says: "ownerPoolMax must be a whole number",
    },
    "a denied file-access posture on SQLite": {
      connection: () => makeConnection("sqlite", { database: ":memory:" }),
      execution: () => ({ allowExternalFileAccess: false }),
      declarations: true,
      says: "SQLite connections require an administrator",
    },
    "a tunnel that is on and was not opened": {
      connection: () =>
        makeConnection("postgres", {
          sshTunnel: { enabled: true, host: "bastion.internal", port: 22, username: "jump", authMethod: "password" },
        }),
      declarations: false,
      says: "no tunnel was opened for it",
    },
    "a record that is not plain data": {
      connection: () => new ClassConnection() as unknown as DatabaseConnection,
      declarations: true,
      says: "A connection must be a plain object",
    },
    "a blank required secret": {
      connection: () =>
        makeConnection("snowflake", {
          host: "myorg-myaccount",
          port: undefined,
          authMethod: "keypair",
          password: undefined,
        }),
      declarations: false,
      says: "Paste the private key for key-pair sign-in.",
    },
    "an admitted file holding a NUL byte": {
      connection: () => makeConnection("sqlite", { database: "s6c\u0000.db" }),
      declarations: true,
      says: "Invalid database path: NUL bytes",
    },
    "an OPC UA host path holding a NUL byte": {
      connection: () => makeConnection("opcua", { port: 4840, clientCertificatePath: "s6c\u0000.pem" }),
      declarations: true,
      says: "Invalid clientCertificatePath: NUL bytes",
    },
    "a provider constructor's refusal": {
      connection: () => makeConnection("mssql", { host: undefined }),
      declarations: true,
      says: "Host is required for SQL Server",
    },
  };
  const enabledBefore = process.env.LIBREDB_ENABLED_PROVIDERS;
  beforeEach(() => {
    process.env.LIBREDB_ENABLED_PROVIDERS = SHIPPED_DATABASE_TYPES.filter((type) => type !== "mysql").join(",");
  });
  afterEach(() => {
    if (enabledBefore === undefined) delete process.env.LIBREDB_ENABLED_PROVIDERS;
    else process.env.LIBREDB_ENABLED_PROVIDERS = enabledBefore;
  });

  test.each(Object.keys(REFUSALS))("%s answers not-sent through createDatabaseProvider", async (name) => {
    const refusal = REFUSALS[name];
    const error: unknown = await createDatabaseProvider(refusal.connection(), {}, refusal.execution?.() ?? {}).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(DatabaseConfigError);
    expect((error as Error).message).toContain(refusal.says);
    expect(errorOutcome(error)).toBe("not-sent");
    expect(databaseErrorBody(error)?.body.outcome).toBe("not-sent");
  });

  test.each(Object.keys(REFUSALS).filter((name) => REFUSALS[name].declarations))(
    "%s answers not-sent through readProviderDeclarations",
    async (name) => {
      const refusal = REFUSALS[name];
      const error: unknown = await readProviderDeclarations(refusal.connection(), refusal.execution?.() ?? {}).catch(
        (e: unknown) => e,
      );
      expect(error).toBeInstanceOf(DatabaseConfigError);
      expect((error as Error).message).toContain(refusal.says);
      expect(errorOutcome(error)).toBe("not-sent");
    },
  );

  test("a refusal a getOrCreateProvider build raises answers not-sent, and nothing is cached", async () => {
    const error: unknown = await getOrCreateProvider(
      makeConnection("sqlite", { id: "sqlite-s6c-nul", database: "s6c\u0000.db" }),
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DatabaseConfigError);
    expect((error as Error).message).toContain("Invalid database path: NUL bytes");
    expect(errorOutcome(error)).toBe("not-sent");
    expect(getProviderCacheStats().size).toBe(0);
  });
});

const { QdrantProvider } = await import("@/lib/db/providers/vector/qdrant/index");
const { RabbitMQProvider } = await import("@/lib/db/providers/stream/rabbitmq/index");
const { rabbitmqConnection } = await import("../helpers/rabbitmq-connection");

describe("a field its engine refuses is refused by core on every connect path (FND-2 slice 6c)", () => {
  const ENTRIES = [
    {
      type: "qdrant",
      field: "user",
      prototype: QdrantProvider.prototype,
      record: (value: string) =>
        makeConnection("qdrant", { id: "qdrant-s6c", port: 6333, database: undefined, user: value }),
    },
    {
      type: "rabbitmq",
      field: "database",
      prototype: RabbitMQProvider.prototype,
      record: (value: string) => rabbitmqConnection({ id: "rabbitmq-s6c", database: value }),
    },
  ] as const;

  test.each(ENTRIES.map((entry) => [`${entry.type} ${entry.field}`, entry] as const))(
    "%s is refused by name on createDatabaseProvider, getOrCreateProvider, acquireExecutionProfileProvider and testConnection, and nothing is cached or connected",
    async (_name, entry) => {
      const sentence = (REFUSED_CONNECTION_FIELDS[entry.type] as Readonly<Record<string, string>>)[entry.field];
      const connect = spyOn(entry.prototype, "connect").mockImplementation(async () => {});
      const log = spyOn(console, "log").mockImplementation(() => {});
      try {
        const value = `refused-${crypto.randomUUID()}`;
        const record = entry.record(value);
        for (const attempt of [
          () => createDatabaseProvider(record),
          () => getOrCreateProvider(record),
          () => acquireExecutionProfileProvider(record, "agent-operations"),
          () =>
            testConnection(record, legacyProviderEngine(record.type), {}, "/api/db/test-connection", {
              logged: false,
            }),
        ]) {
          // oxlint-disable-next-line no-await-in-loop -- each path is refused before the next is tried.
          const error: unknown = await attempt().catch((e: unknown) => e);
          expect(error).toBeInstanceOf(DatabaseConfigError);
          expect((error as Error).message).toBe(sentence);
          expect((error as Error).message).not.toContain(value);
          expect(databaseErrorBody(error)?.body.outcome).toBe("not-sent");
        }
        expect(log.mock.calls.some(([line]) => String(line).startsWith(`[DB] Creating ${entry.type} provider`))).toBe(
          false,
        );
        expect(getProviderCacheStats().size).toBe(0);
        expect(getExecutionProfileCacheStats().size).toBe(0);
        expect(connect).not.toHaveBeenCalled();
      } finally {
        log.mockRestore();
        connect.mockRestore();
      }
    },
  );

  test("the agent credential is overlaid only into fields its engine receives, and every engine with an agent credential receives them", () => {
    for (const type of SHIPPED_DATABASE_TYPES) {
      const credential = agentCredential[type];
      if (credential === null) continue;
      const fields: readonly string[] = providerFields(type);
      expect({ type, password: fields.includes("password") }).toEqual({ type, password: true });
      if (credential.form !== "secret") expect({ type, user: fields.includes("user") }).toEqual({ type, user: true });
      // A secret-form engine that refuses a user receives none, so an agent user there is never overlaid.
      if ("user" in REFUSED_CONNECTION_FIELDS[type])
        expect({ type, user: fields.includes("user") }).toEqual({ type, user: false });
    }
  });

  test.each(ENTRIES.map((entry) => [`${entry.type} ${entry.field}`, entry] as const))(
    "readProviderDeclarations answers for a %s connection without the field",
    async (_name, entry) => {
      const record = entry.record(`refused-${crypto.randomUUID()}`);
      const without: Record<string, unknown> = { ...record };
      delete without[entry.field];
      const declarations = await readProviderDeclarations(record);
      const expected = await readProviderDeclarations(without as unknown as DatabaseConnection);
      expect(declarations).toEqual(expected);
    },
  );
});

// ─── The metadata session (docs/providers/CONTRACT.md, clause C-66) ─────────────────────────────────────────────────
//
// A tree read runs on a metadata session of the connection's own, beside the editor's, so a listing never waits for the
// editor's statements, except where the host's session capacity class says the connection serves one session
// (`sessionCapacity`, src/lib/db/session-capacity.ts): there it reads on the editor's provider itself. The metadata
// session passes every check the editor's passes, is keyed by the editor's key with a metadata frame, and lives and
// leaves with the editor's: one open per key (C-44), the teardown's deadlines (C-45), the idle sweep, every removal, and
// the SSH tunnel it reaches the connection through.

describe("the metadata session", () => {
  const owned = (owner: string, ownerPoolMax = 3): EditorExecutionContext => ({ owner, ownerPoolMax });
  /** Lets every pending promise settle: bun's fake timers leave setImmediate real. */
  const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
  const hangs = (): Promise<void> => new Promise<void>(() => {});
  const OVERTAKEN =
    "The connection was closed while it was opening: a disconnect, a removal, a change of access or a shutdown closed it before it was ready, so nothing was sent to the database. Try again.";
  /** The first argument of every call `spy` saw, which is the line each log call writes. */
  const lines = (spy: ReturnType<typeof spyOn>): string[] => spy.mock.calls.map((call: unknown[]) => String(call[0]));
  /** The pool size of every pg Pool built since the last reset. */
  const pools = () => pgPoolConfigs.map(({ min, max, idleTimeoutMillis }) => ({ min, max, idleTimeoutMillis }));
  /** The provider builds `log` saw, by the line `createDatabaseProvider` writes for each. */
  const builds = (log: ReturnType<typeof spyOn>): string[] =>
    lines(log).filter((line) => line.startsWith("[DB] Creating"));

  afterEach(() => {
    jest.useRealTimers();
  });

  test("a tree read's provider is a session of its own beside the editor's, from the same connection and posture, with a pool of at most two that opens none until asked", async () => {
    const conn = makeConnection("postgres", { id: "metadata-pg", password: randomUUID() });
    pgPoolConfigs.length = 0;

    const editor = await getOrCreateProvider(conn);
    const tree = await getOrCreateMetadataProvider(conn);

    expect(tree).not.toBe(editor);
    expect(tree.isConnected()).toBe(true);
    expect(tree.config).toEqual(editor.config);
    // The editor's pool is Studio's default; the metadata session's opens none until a read asks, and at most two.
    expect(pools()).toEqual([
      { min: 2, max: 10, idleTimeoutMillis: 30_000 },
      { min: 0, max: 2, idleTimeoutMillis: 30_000 },
    ]);
    // Each is cached under its own key: a second call of either answers its own provider, and builds nothing.
    expect(await getOrCreateMetadataProvider(conn)).toBe(tree);
    expect(await getOrCreateProvider(conn)).toBe(editor);
    expect(pgPoolConfigs).toHaveLength(2);
    // The package's cache statistics count editor providers only.
    expect(getProviderCacheStats()).toEqual({ size: 1, connections: ["metadata-pg"] });

    // The posture reaches the metadata session as it reaches the editor's: a SQLite file opens under a granted one, and
    // a denied one is refused by the same sentence on both.
    const dir = mkdtempSync(join(tmpdir(), "libredb-factory-metadata-"));
    try {
      const file = makeConnection("sqlite", { id: "metadata-sqlite", database: join(dir, "orders.db") });
      const granted = { allowExternalFileAccess: true };
      const fileEditor = await rawGetOrCreateProvider(file, {}, granted);
      const fileTree = await getOrCreateMetadataProvider(file, {}, granted);
      expect(fileTree).not.toBe(fileEditor);
      expect(fileTree.isConnected()).toBe(true);
      const denied = await Promise.all([
        rawGetOrCreateProvider({ ...file, id: "metadata-denied" }, {}, {}).catch((error: unknown) => error),
        getOrCreateMetadataProvider({ ...file, id: "metadata-denied" }, {}, {}).catch((error: unknown) => error),
      ]);
      expect(denied[1]).toBeInstanceOf(DatabaseConfigError);
      expect((denied[1] as Error).message).toBe((denied[0] as Error).message);
    } finally {
      await clearProviderCache();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("under governance each owner's metadata session is their own, with a pool of at most two beside a pool of poolMaxPerUser", async () => {
    const conn = makeConnection("postgres", { id: "seed:metadata-owned" });
    pgPoolConfigs.length = 0;

    const aliceEditor = await getOrCreateProvider(conn, {}, owned("alice-subject"));
    const bobEditor = await getOrCreateProvider(conn, {}, owned("bob-subject"));
    const aliceTree = await getOrCreateMetadataProvider(conn, {}, owned("alice-subject"));
    const bobTree = await getOrCreateMetadataProvider(conn, {}, owned("bob-subject"));

    expect(new Set([aliceEditor, bobEditor, aliceTree, bobTree]).size).toBe(4);
    expect(await getOrCreateMetadataProvider(conn, {}, owned("alice-subject"))).toBe(aliceTree);
    // A caller's own pool options never widen it: the owned metadata session is two whatever poolMaxPerUser says.
    const wideTree = await getOrCreateMetadataProvider(
      makeConnection("postgres", { id: "seed:metadata-wide" }),
      { pool: { min: 4, max: 50, idleTimeout: 5_000 } },
      owned("alice-subject", 7),
    );
    expect(wideTree.isConnected()).toBe(true);
    expect(pools()).toEqual([
      { min: 0, max: 3, idleTimeoutMillis: 30_000 },
      { min: 0, max: 3, idleTimeoutMillis: 30_000 },
      { min: 0, max: 2, idleTimeoutMillis: 30_000 },
      { min: 0, max: 2, idleTimeoutMillis: 30_000 },
      { min: 0, max: 2, idleTimeoutMillis: 5_000 },
    ]);
  });

  test("a connection that serves one session answers the editor's own provider and builds no other", async () => {
    const dir = mkdtempSync(join(tmpdir(), "libredb-factory-metadata-one-"));
    const log = spyOn(console, "log").mockImplementation(() => {});
    try {
      const cases: [string, DatabaseConnection, EditorExecutionContext][] = [
        ["a DuckDB file", makeConnection("duckdb", { id: "one-duckdb", database: join(dir, "one.duckdb") }), {}],
        ["DuckDB in memory", makeConnection("duckdb", { id: "one-duckdb-memory", database: ":memory:" }), {}],
        [
          "SQLite in memory",
          makeConnection("sqlite", { id: "one-sqlite-memory", database: ":memory:" }),
          { allowExternalFileAccess: true },
        ],
      ];
      for (const [label, conn, execution] of cases) {
        log.mockClear();
        // The tree asks first: it opens the editor's provider, and the editor is then handed that same provider.
        // oxlint-disable-next-line no-await-in-loop -- one connection at a time, so each build count is its own.
        const tree = await getOrCreateMetadataProvider(conn, {}, execution);
        // oxlint-disable-next-line no-await-in-loop -- the editor's call after the tree's, on the same connection.
        const editor = await rawGetOrCreateProvider(conn, {}, execution);
        expect([label, tree === editor]).toEqual([label, true]);
        expect([label, builds(log)]).toEqual([label, [expect.stringContaining(`"Test ${conn.type}"`)]]);
      }
    } finally {
      log.mockRestore();
      await clearProviderCache();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("every refusal of the editor's open refuses a metadata open alike, before anything is built", async () => {
    const conn = makeConnection("postgres", { id: "metadata-refusals", ...TUNNELLED });
    const notPlain = Object.assign(new (class ConnectionRecord {})(), conn) as DatabaseConnection;
    const cases: [string, DatabaseConnection, EditorExecutionContext][] = [
      ["a type that names no provider", { ...conn, type: "nonesuch" as DatabaseType }, {}],
      ["a missing id", { ...conn, id: undefined as unknown as string }, {}],
      ["a readOnly in the execution context", conn, { readOnly: true } as EditorExecutionContext],
      ["a record that is not plain data", notPlain, {}],
      ["an owner without a whole ownerPoolMax", conn, { owner: "alice-subject", ownerPoolMax: 2.5 }],
    ];
    const log = spyOn(console, "log").mockImplementation(() => {});
    try {
      for (const [label, record, execution] of cases) {
        // oxlint-disable-next-line no-await-in-loop -- one case at a time, so each refusal pair is its own.
        const [editor, tree] = await Promise.all([
          rawGetOrCreateProvider(record, {}, execution).catch((error: unknown) => error),
          getOrCreateMetadataProvider(record, {}, execution).catch((error: unknown) => error),
        ]);
        // The same refusal, its sentence naming the entry point the caller used where it names one.
        expect([label, (tree as Error).constructor.name, (tree as Error).message]).toEqual([
          label,
          (editor as Error).constructor.name,
          (editor as Error).message.replace(/^getOrCreateProvider /, "getOrCreateMetadataProvider "),
        ]);
        expect([label, tree instanceof Error]).toEqual([label, true]);
      }
      expect(builds(log)).toEqual([]);
      expect(mockCreateSSHTunnel).not.toHaveBeenCalled();
      expect(getProviderCacheStats().size).toBe(0);
    } finally {
      log.mockRestore();
    }
  });

  test("two concurrent first tree reads of one connection open one metadata session, and a removal overtakes one in flight", async () => {
    const conn = makeConnection("postgres", { id: "metadata-open-once" });
    const gate = await gateConnects(conn);
    const digests = trackDigests();
    try {
      const first = getOrCreateMetadataProvider(conn);
      const second = getOrCreateMetadataProvider(conn);
      await gate.reached(1);
      await digests.settled();
      await turns(20);
      gate.open();
      const [one, two] = await Promise.all([first, second]);
      expect(gate.connected).toHaveLength(1);
      expect(one).toBe(two);
      expect(one).toBe(gate.connected[0]);
    } finally {
      gate.restore();
      digests.restore();
    }

    const overtaken = makeConnection("postgres", { id: "metadata-overtaken" });
    const held = await gateConnects(overtaken);
    try {
      const opening = getOrCreateMetadataProvider(overtaken).catch((error: unknown) => error);
      await held.reached(1);
      const disconnects = countDisconnects(held.connected[0] as DatabaseProvider);

      await removeProvider("metadata-overtaken");
      held.open();
      const error = await opening;

      expect(error).toBeInstanceOf(ConnectionError);
      expect((error as Error).message).toBe(OVERTAKEN);
      expect(disconnects.count).toBe(1);
      // Nothing was admitted: the next tree read opens a session of its own.
      const next = await getOrCreateMetadataProvider(overtaken);
      expect(next).not.toBe(held.connected[0]);
      expect(next.isConnected()).toBe(true);
    } finally {
      held.restore();
    }
  });

  test("a removal closes the metadata session with the editor's, by connection, by owner and by record key", async () => {
    // Without a scope: every entry of the connection.
    const conn = makeConnection("postgres", { id: "metadata-remove" });
    const editor = await getOrCreateProvider(conn);
    const tree = await getOrCreateMetadataProvider(conn);
    await removeProvider("metadata-remove");
    expect([editor.isConnected(), tree.isConnected()]).toEqual([false, false]);
    expect(await getOrCreateMetadataProvider(conn)).not.toBe(tree);

    // With an owner scope: that owner's metadata session, and no other owner's.
    const governed = makeConnection("postgres", { id: "seed:metadata-remove" });
    const aliceTree = await getOrCreateMetadataProvider(governed, {}, owned("alice-subject"));
    const bobTree = await getOrCreateMetadataProvider(governed, {}, owned("bob-subject"));
    await removeProvider("seed:metadata-remove", { owner: "alice-subject" });
    expect([aliceTree.isConnected(), bobTree.isConnected()]).toEqual([false, true]);
    expect(await getOrCreateMetadataProvider(governed, {}, owned("bob-subject"))).toBe(bobTree);

    // With a key scope: the record's own metadata session, and not another record's of the same id.
    const alice = makeConnection("postgres", { id: "metadata-keyed", user: "alice", password: randomUUID() });
    const bob = makeConnection("postgres", { id: "metadata-keyed", user: "bob", password: randomUUID() });
    const alicesTree = await getOrCreateMetadataProvider(alice);
    const bobsTree = await getOrCreateMetadataProvider(bob);
    await removeProvider("metadata-keyed", { key: await editorCacheKey(alice) });
    expect([alicesTree.isConnected(), bobsTree.isConnected()]).toEqual([false, true]);
    expect(await getOrCreateMetadataProvider(bob)).toBe(bobsTree);

    // A failed disconnect is logged by the metadata noun, through the entry's scrub.
    const password = randomUUID();
    const secret = makeConnection("postgres", { id: "metadata-remove-secret", password });
    const failing = await getOrCreateMetadataProvider(secret);
    failing.disconnect = () => Promise.reject(echoing(password));
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      await removeProvider("metadata-remove-secret");
      expect(warn.mock.calls).toEqual([
        [
          "Error disconnecting metadata provider metadata-remove-secret",
          { connectionId: "metadata-remove-secret", error: withheldLine("Error") },
        ],
      ]);
    } finally {
      warn.mockRestore();
    }
  });

  test("the idle sweep evicts an idle metadata session and keeps one with a run in flight", async () => {
    const info = spyOn(logger, "info").mockImplementation(() => {});
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      const tree = await getOrCreateMetadataProvider(makeConnection("postgres", { id: "metadata-idle" }));
      const busy = await getOrCreateMetadataProvider(makeConnection("postgres", { id: "metadata-busy" }));
      Object.assign(busy, { hasRunsInFlight: () => true });
      const password = randomUUID();
      const failing = await getOrCreateMetadataProvider(
        makeConnection("postgres", { id: "metadata-idle-fails", password }),
      );
      failing.disconnect = () => Promise.reject(echoing(password));

      expect(await evictIdleProviders(0)).toBe(2);

      expect([tree.isConnected(), busy.isConnected()]).toEqual([false, true]);
      expect(lines(info)).toEqual([
        "[DB] Evicting idle metadata provider: metadata-idle (idle 0min)",
        "[DB] Keeping idle metadata provider metadata-busy (idle 0min): it reports a run in flight, so the next sweep checks it again.",
        "[DB] Evicting idle metadata provider: metadata-idle-fails (idle 0min)",
      ]);
      expect(warn.mock.calls).toEqual([
        [
          "[DB] Error disconnecting idle metadata provider metadata-idle-fails",
          { connectionId: "metadata-idle-fails", error: withheldLine("Error") },
        ],
      ]);
      expect(mockCloseSSHTunnel).toHaveBeenCalledWith("metadata-idle");
      expect(mockCloseSSHTunnel).not.toHaveBeenCalledWith("metadata-busy");
      // The kept session is still served, not reopened.
      expect(await getOrCreateMetadataProvider(makeConnection("postgres", { id: "metadata-busy" }))).toBe(busy);

      // An owned metadata session is torn down, as an owned editor provider is.
      const ownedTree = await getOrCreateMetadataProvider(
        makeConnection("postgres", { id: "seed:metadata-idle" }),
        {},
        owned("alice-subject"),
      );
      Object.assign(busy, { hasRunsInFlight: () => false });
      expect(await evictIdleProviders(0)).toBe(2);
      expect([ownedTree.isConnected(), busy.isConnected()]).toEqual([false, false]);
    } finally {
      info.mockRestore();
      warn.mockRestore();
    }
  });

  test("the caches' close tears the metadata sessions down under the teardown's deadlines and names one not closed", async () => {
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    const error = spyOn(logger, "error").mockImplementation(() => {});
    const consoleError = spyOn(console, "error").mockImplementation(() => {});
    const savedVersion = process.env.NEXT_PUBLIC_APP_VERSION;
    delete process.env.NEXT_PUBLIC_APP_VERSION;
    resetShutdownHooks();
    try {
      const closes = await getOrCreateMetadataProvider(makeConnection("postgres", { id: "metadata-closes" }));
      const hanging = await getOrCreateMetadataProvider(makeConnection("postgres", { id: "metadata-hangs" }));
      hanging.disconnect = hangs;
      const password = randomUUID();
      const failing = await getOrCreateMetadataProvider(
        makeConnection("postgres", { id: "metadata-close-fails", password }),
      );
      failing.disconnect = () => Promise.reject(echoing(password));
      jest.useFakeTimers();

      let outcome: unknown;
      const run = closeProviderCaches().then((result) => {
        outcome = result;
      });
      await settle();
      jest.advanceTimersByTime(9_999);
      await settle();
      expect(outcome).toBeUndefined();
      jest.advanceTimersByTime(1);
      await run;

      expect(outcome).toEqual({ cut: 0, failed: 1 });
      expect(closes.isConnected()).toBe(false);
      expect(error).toHaveBeenCalledWith(
        "Provider cache close failed",
        expect.objectContaining({
          message:
            "Providers not closed: metadata-hangs (PostgreSQL provider, bundled with Studio), metadata-close-fails (PostgreSQL provider, bundled with Studio)",
        }),
        { route: "shutdown" },
      );
      expect(lines(warn)).toEqual([
        "[DB] Abandoned the pool of shared provider metadata-hangs: its disconnect did not finish within 10000 ms.",
      ]);
      expect(consoleError.mock.calls).toEqual([
        ["[DB] Error disconnecting metadata provider", "metadata-close-fails", withheldLine("Error")],
      ]);
      // The caches are empty: the next tree read opens a session of its own.
      jest.useRealTimers();
      expect(await getOrCreateMetadataProvider(makeConnection("postgres", { id: "metadata-closes" }))).not.toBe(closes);
    } finally {
      resetShutdownHooks();
      warn.mockRestore();
      error.mockRestore();
      consoleError.mockRestore();
      if (savedVersion === undefined) delete process.env.NEXT_PUBLIC_APP_VERSION;
      else process.env.NEXT_PUBLIC_APP_VERSION = savedVersion;
    }
  });

  test("the SSH tunnel stays open while a metadata session still serves the connection", async () => {
    const conn = makeConnection("postgres", { id: "metadata-tunnel", ...TUNNELLED });
    await getOrCreateProvider(conn);
    const tree = await getOrCreateMetadataProvider(conn);
    const start = Date.now();
    const now = spyOn(Date, "now").mockImplementation(() => start + 60_000);
    try {
      // The tree is read a minute later: its session is fresh, the editor's has been idle for a minute.
      expect(await getOrCreateMetadataProvider(conn)).toBe(tree);
      expect(await evictIdleProviders(30_000)).toBe(1);
    } finally {
      now.mockRestore();
    }
    expect(tree.isConnected()).toBe(true);
    expect(mockCloseSSHTunnel).not.toHaveBeenCalled();

    // An owner-scoped removal of the editor's entry leaves the tunnel to another owner's metadata session.
    const governed = makeConnection("postgres", { id: "seed:metadata-tunnel", ...TUNNELLED });
    await getOrCreateProvider(governed, {}, owned("alice-subject"));
    await getOrCreateMetadataProvider(governed, {}, owned("bob-subject"));
    await removeProvider("seed:metadata-tunnel", { owner: "alice-subject" });
    expect(mockCloseSSHTunnel).not.toHaveBeenCalled();

    // Once nothing serves the connection, the tunnel goes.
    await removeProvider("seed:metadata-tunnel", { owner: "bob-subject" });
    expect(mockCloseSSHTunnel.mock.calls as unknown[][]).toEqual([["seed:metadata-tunnel"]]);
    // The first connection's metadata session was read a minute ahead of the clock, so a removal takes it, and the
    // tunnel goes with the last entry serving the connection.
    await removeProvider("metadata-tunnel");
    expect(tree.isConnected()).toBe(false);
    expect(mockCloseSSHTunnel.mock.calls as unknown[][]).toEqual([["seed:metadata-tunnel"], ["metadata-tunnel"]]);
  });

  test("a saved query timeout change reopens the metadata session", async () => {
    const conn = makeConnection("postgres", { id: "metadata-timeout" });
    const initial = await getOrCreateMetadataProvider(conn);
    const changed = await getOrCreateMetadataProvider({ ...conn, queryTimeout: 120_000 });
    expect(changed).not.toBe(initial);
    expect(initial.isConnected()).toBe(false);
    expect(changed.config.queryTimeout).toBe(120_000);
    expect(await getOrCreateMetadataProvider({ ...conn, queryTimeout: 120_000 })).toBe(changed);
  });
});
