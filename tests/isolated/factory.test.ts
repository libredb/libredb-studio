/**
 * The provider factory's cache, execution profiles, single-writer borrow and shutdown handlers.
 *
 * WHY THIS FILE LIVES UNDER `tests/isolated/` AND NOT `tests/unit/db/` (#789).
 *
 * It can only pass while it is the FIRST thing in its bun process to evaluate
 * `@/lib/db/factory`. Two of its setup steps happen exactly once per process and cannot be
 * repeated: the `mock.module()` calls below, which stand in for `@/lib/ssh/tunnel` and the
 * connect budgets, and the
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
import { randomBytes, randomUUID } from "node:crypto";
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
import { createCanonicalOperationRegistry } from "@/lib/db/operations/descriptors";
import { createTargetScope } from "@/lib/db/operations/policy";
import type { AgentCredentialForm, DatabaseProvider, ProviderCapabilities, QueryResult } from "@/lib/db/types";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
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
import { egressDecision, forgetEgressDecision, INVALID_EGRESS_SETTING } from "@/lib/db/egress-decision";
import { logger } from "@/lib/logger";
import { resetStorageEncryptionKey } from "@/lib/storage/encryption";
import { projectSeedConnection } from "@/lib/seed/connection-filter";
import { closeProviderCaches, resetShutdownHooks } from "@/lib/shutdown";
import type { DatabaseType, SSHTunnelConfig } from "@/lib/types";
import { providerFields } from "@/lib/db/provider-connection";
import { REFUSED_CONNECTION_FIELDS } from "@/lib/db/connection-fields";
import { censusOf } from "../helpers/engine-census";
import { legacyEngineIds } from "../helpers/shipped-engines";
import { OUTSIDE_THE_UNION, refusalOf, refusalThrownBy } from "../helpers/outside-the-union";
import { markersReachableFrom } from "../helpers/reachable-markers";
import { setEgressFlag } from "../helpers/egress-flag";
import { sealVersionOne } from "../helpers/storage-envelope-v1";
import { legacyAgentCredentialTable } from "../helpers/legacy-register";
import { LEGACY_RUN_SESSIONS } from "../helpers/agent-engine-sessions";
import type { BundledEngineId } from "@/lib/db/engine-catalog/catalog.generated";

const agentCredential = legacyAgentCredentialTable();

const STAND_IN_AGENT_PASSWORD = ["not", "a", "real", "agent", "password"].join("-");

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

/** Enforcement caps for the agent-profile assertions below. */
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
// The LibreDB stand-in. No legacy engine left takes a network address, so the engine-neutral cases of the cache, the
// open in flight, the waits, the deadlines and the removals run on LibreDB, the legacy engine whose real provider opens
// a local file. We do NOT mock provider module paths, which would poison other test files.
// ============================================================================

/** The directory every stand-in file lives in, removed once the file's tests ended. */
const STAND_IN_DIR = mkdtempSync(join(tmpdir(), "libredb-factory-stand-in-"));

/** Counts the file's tests, so a stand-in file is a test's own and never one an earlier test left a handle open on. */
let standInRound = 0;

/**
 * A LibreDB connection on a store of its own, one file per connection id within a test (and per `file` a case names,
 * for two records of one id): the file is created as an empty store the first time it is named, so a read-only
 * profile opens it as a writable editor does. A real open takes the file's lock, so two ids never share a file.
 */
function standIn(id: string, overrides: Partial<DatabaseConnection> = {}, file = id): DatabaseConnection {
  const database = join(STAND_IN_DIR, `${standInRound}-${file.replace(/[^A-Za-z0-9-]/g, "_")}.libredb`);
  if (!existsSync(database)) libreOpen({ path: database }).close();
  return makeConnection("libredb", { id, database, ...overrides });
}

/** The stand-in's display name, read from its record, as a log line or a refusal names its provider. */
const standInName = (): string => servedEngineRecord("libredb").displayName;

afterAll(async () => {
  // The cache is emptied first, then every handle a replaced disconnect left open: Windows refuses to remove a file a
  // provider still holds open.
  await clearProviderCache();
  await Promise.all([...connectedStandIns].map((provider) => libreDBDisconnect.call(provider)));
  rmSync(STAND_IN_DIR, { recursive: true, force: true });
});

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
 * is connecting through it and no provider opened on it), and `tests/unit/lib/ssh/tunnel-package-session.test.ts` drives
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
  getOrCreateProvider,
  getOrCreateMetadataProvider,
  removeProvider,
  clearProviderCache,
  getProviderCacheStats,
  evictIdleProviders,
  acquireExecutionProfileProvider,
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
const { forgetServerCatalog, installServerCatalog, legacyConnection, legacyProviderEngine, servedEngineRecord } =
  await import("@/lib/db/server-catalog");
const { craftedCatalog, withCatalog } = await import("../helpers/package-catalog");
const { LibreDBProvider } = await import("@/lib/db/providers/embedded/libredb");

/**
 * Every stand-in provider that connected, and LibreDB's own disconnect. A case that makes a disconnect fail or hang
 * replaces it on the instance, so the file's handle would stay open past the case; the stand-in's `afterAll` closes
 * each through the class's own disconnect, which closes a handle once, before the directory is removed (Windows
 * refuses to remove a file that is still open).
 */
const connectedStandIns = new Set<DatabaseProvider>();
const libreDBDisconnect = LibreDBProvider.prototype.disconnect;
const libreDBConnect = LibreDBProvider.prototype.connect;
LibreDBProvider.prototype.connect = async function (this: InstanceType<typeof LibreDBProvider>) {
  connectedStandIns.add(this);
  return libreDBConnect.call(this);
};
const { PLANTED_MASKING_EXEMPTION } = await import("../helpers/package-engine-capabilities");
/** `assertReadOnlyHonoured` of `connection`, read with its engine's record as the factory's entry points read it. */
function assertReadOnlyHonoured(connection: DatabaseConnection): void {
  assertReadOnlyOf(legacyProviderEngine(connection.type), connection);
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
  standInRound += 1;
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
  test.each([
    [undefined, undefined, 60000],
    [120000, undefined, 120000],
    [5000, undefined, 5000],
    [120000, 10000, 10000],
  ])("resolves connection timeout %s with override %s to %s ms", async (saved, override, expected) => {
    const provider = await createDatabaseProvider(standIn("timeout-resolution", { queryTimeout: saved }), {
      queryTimeout: override,
    });
    // Read the effective value consumed by drivers, not just the saved configuration.
    expect((provider as unknown as { queryTimeout: number }).queryTimeout).toBe(expected);
  });

  test("a connection with readOnly: true on an engine that cannot honour it is refused before anything is built", async () => {
    const conn = { ...standIn("read-only-unhonoured"), readOnly: true };
    expect(() => assertReadOnlyHonoured(conn)).toThrow("readOnly: true is refused for libredb");
    await expect(createDatabaseProvider(conn)).rejects.toThrow(DatabaseConfigError);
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
      clickhouse: { port: 8123, database: "demo" },
      libredb: { database: CENSUS_LIBREDB_FILE },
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

    // No legacy provider left declares COMMIT synonyms: the PostgreSQL, MySQL, Oracle and Db2 provider packages state
    // their own (`editor.implicitCommit`).
    expect(implicitCommitTypes).toEqual([]);

    // The positive half, pinned by name: no legacy provider left holds a transaction session, so one that gains the
    // trio fails here and not only in the loop above.
    expect(declaringTypes).toEqual([]);
  });

  // ─── supportsQueryCancel, by name (#1364) ───
  //
  // The capability is read off the provider by the one check the cancel route makes, so it
  // cannot drift from the route; what CAN change unnoticed is which providers have a
  // `cancelQuery` at all, and the editor disables Cancel on every one that does not. Each legacy
  // engine's census module states it (`cancelsStatements`, tests/helpers/engine-census/), so a
  // provider gaining or losing it is a reviewed change.
  test("the providers that cannot cancel a running statement are the ones whose census module says so", async () => {
    const overrides: Record<string, Partial<DatabaseConnection>> = {
      sqlite: { database: ":memory:" },
      clickhouse: { port: 8123, database: "demo" },
      libredb: { database: CENSUS_LIBREDB_FILE },
    };

    const cannotCancel: string[] = [];
    for (const type of legacyEngineIds()) {
      const provider = await createDatabaseProvider(
        makeConnection(type, { ...withoutRefusedFields(type), ...overrides[type] }),
      );
      if (!supportsQueryCancel(provider)) cannotCancel.push(type);
    }

    const expected = legacyEngineIds().filter((type) => !censusOf(type).cancelsStatements);
    expect(expected.length).toBeGreaterThan(0);
    // No legacy engine cancels a running statement since PostgreSQL's and DuckDB's moves into their provider packages
    // (#3177), so the census's other side has no subject here (backlog PP398).
    expect<string[]>(expected).toEqual([...legacyEngineIds()]);
    expect(cannotCancel.sort()).toEqual([...expected].sort());
  });
});

// ─── getOrCreateProvider ─────────────────────────────────────────────────
//
// Its SSH tunnel cases (the dial, the report to the pool, the far end it seals and the release when the connect
// fails) left this file when PostgreSQL moved into its provider package: no legacy engine left takes a tunnel, the
// legacy factory's paths are deleted in M18a (backlog PP398), and a package engine's tunnel is held in
// tests/isolated/factory-package-engines.test.ts.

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
    const conn = standIn("connect-deadline");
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
    const conn = standIn("profile-connect-deadline");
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

// ─── Per-user providers (docs/GOVERNANCE.md#per-user-providers) ──────────────
//
// Under governance every user of a connection gets a provider of their own: the execution context
// names the session's identity provider subject as `owner`, the cache key frames it, and the provider
// opens a pool of the user's own share, `ownerPoolMax`. A context without an owner is what every
// install without governance passes, and the tests above pin that nothing about it changed.
//
// The cases of two owners' providers of one connection, their pools and their profiled acquisitions left this file
// when PostgreSQL moved into its provider package: the factory frames no owner on an engine granted a single-writer
// file, so no legacy engine left keeps a provider per user, governance opens no package engine until backlog PP123,
// and the legacy factory's paths are deleted in M18a (backlog PP398). The refusal of a malformed pool size is
// engine-neutral and runs before the owner is read, so it is held on the LibreDB stand-in.

describe("per-user providers", () => {
  test.each([undefined, 0, -1, 2.5, Number.NaN, "3"])(
    "an owner with ownerPoolMax %p is refused before anything is built or dialled",
    async (ownerPoolMax) => {
      // A pool size pg cannot honour would be replaced or wedged silently: 0 and NaN open its default of 10, and a
      // negative size never hands out a connection. So an owner states a whole size from 1, or nothing is opened.
      const conn = standIn("seed:owned-bad-pool");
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
 *
 * With `opensFile: false` a connect past the gate marks its provider connected without opening the stand-in's file,
 * for a case whose subject is two providers of one connection open at once: the real open takes the file's lock, so
 * the second would be refused by the lock rather than answer what the case asks of the factory.
 */
async function gateConnects(conn: DatabaseConnection, { opensFile = true }: { opensFile?: boolean } = {}) {
  // Built without its tunnel, which only an entry point that opens one may build with.
  const prototype = Object.getPrototypeOf(
    await createDatabaseProvider({ ...conn, sshTunnel: undefined }),
  ) as DatabaseProvider;
  const original = opensFile
    ? prototype.connect
    : async function (this: DatabaseProvider) {
        (this as unknown as { setConnected(connected: boolean): void }).setConnected(true);
      };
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

describe("one open in flight per cache key", () => {
  test("two concurrent first calls for one connection build, connect and cache one provider", async () => {
    const conn = standIn("open-once-shared");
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

  // The release of the tunnel such a connect dialled left with PostgreSQL's move: no legacy engine left takes a tunnel
  // (backlog PP398).
  test("a connect two concurrent callers share fails once for both and caches nothing", async () => {
    const conn = standIn("open-once-fails");
    const gate = await gateConnects(conn);
    const digests = trackDigests();
    try {
      const first = getOrCreateProvider(conn).catch((error: unknown) => error);
      const second = getOrCreateProvider(conn).catch((error: unknown) => error);
      await gate.reached(1);
      await digests.settled();
      await turns(20);
      const failure = new ConnectionError("The server refused the connection.", "libredb");
      gate.fail(failure);
      const [one, two] = await Promise.all([first, second]);
      expect(one).toBe(failure);
      expect(two).toBe(failure);
      expect(errorOutcome(one)).toBe("not-sent");
      expect(gate.connected).toHaveLength(1);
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

  // Two owners' concurrent first calls left with PostgreSQL's move: the factory frames no owner on an engine granted a
  // single-writer file, so no legacy engine left keeps a provider per owner (backlogs PP123 and PP398).

  test("a joiner naming another query timeout takes the timeout path after the shared open", async () => {
    const conn = standIn("open-once-timeout", { queryTimeout: 1_000 });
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
    const conn = standIn("open-once-profiled");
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
      logUnclaimedOpen(new ConnectionError(`refused by ${crypto.randomUUID()}`, "libredb"), {
        key: "key",
        meta: { connectionId: "seed:orders", frame: "frame", budget: 1_000, name: "seed:orders (LibreDB)" },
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
    const conn = standIn("open-wait-leaves");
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
    const conn = standIn("open-wait-admitted");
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
    const conn = standIn("open-wait-unclaimed");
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
      gate.fail(new ConnectionError(`refused by ${marker}`, "libredb"));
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
    const conn = standIn("open-wait-ended");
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
    const conn = standIn("profiled-wait-leaves");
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
    const conn = standIn("profiled-wait-none");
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
    const conn = standIn("open-deadline-callers");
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
    const conn = standIn("open-deadline-next");
    const gate = await gateConnects(conn, { opensFile: false });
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
    const conn = standIn("open-deadline-late");
    const gate = await gateConnects(conn, { opensFile: false });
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
    const conn = standIn("open-deadline-profiled");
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
  /** Lets every pending promise settle: bun's fake timers leave setImmediate real. */
  const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
  const OVERTAKEN =
    "The connection was closed while it was opening: a disconnect, a removal, a change of access or a shutdown closed it before it was ready, so nothing was sent to the database. Try again.";

  afterEach(() => {
    jest.useRealTimers();
  });

  // The release of the tunnel such an open dialled left with PostgreSQL's move: no legacy engine left takes a tunnel
  // (backlog PP398).
  test("a removal of the connection closes an open it overtook and caches nothing", async () => {
    const conn = standIn("overtaken");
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
      expect(getProviderCacheStats().size).toBe(0);
    } finally {
      gate.restore();
    }
  });

  // An owner-scoped removal's overtake left with PostgreSQL's move: the factory frames no owner on an engine granted a
  // single-writer file, so no legacy engine left keeps an open per owner (backlogs PP123 and PP398).

  test("a key-scoped removal overtakes only the open under its key", async () => {
    // Two records of one id on two files name two keys; three providers are open at once, two of them on one file.
    const record = standIn("overtaken-key", {}, "overtaken-key-a");
    const otherRecord = standIn("overtaken-key", {}, "overtaken-key-b");
    const gate = await gateConnects(record, { opensFile: false });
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
    const conn = standIn("overtaken-clear");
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
    const hanging = standIn("still-opening");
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
          message: `Providers not closed: still-opening (${standInName()} provider, bundled with Studio)`,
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
    const hanging = standIn("expired-still-opening");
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
          message: `Providers not closed: expired-still-opening (${standInName()} provider, bundled with Studio)`,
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
    const conn = standIn("still-closing");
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
    const conn = standIn("overtaken-close-fails");
    const gate = await gateConnects(conn);
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      const opening = getOrCreateProvider(conn).catch((error: unknown) => error);
      await gate.reached(1);
      (gate.connected[0] as DatabaseProvider).disconnect = async () => {
        throw new ConnectionError(`pool ended by ${crypto.randomUUID()}`, "libredb");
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
    const conn = standIn("overtaken-close-hangs");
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
    const conn = standIn("overtaken-fails");
    const gate = await gateConnects(conn);
    try {
      const opening = getOrCreateProvider(conn).catch((error: unknown) => error);
      await gate.reached(1);
      const disconnects = countDisconnects(gate.connected[0] as DatabaseProvider);
      await removeProvider("overtaken-fails");
      const failure = new ConnectionError("The server refused the connection.", "libredb");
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
      await createDatabaseProvider(standIn("overtaken-after-connect")),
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
        await open(standIn(id)).catch(() => null);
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
    const slow = await getOrCreateProvider(standIn("closing-slowly"));
    const slowDisconnect = slow.disconnect.bind(slow);
    let releaseSlow: () => void = () => {};
    const slowGate = new Promise<void>((resolve) => {
      releaseSlow = resolve;
    });
    slow.disconnect = async () => {
      await slowGate;
      await slowDisconnect();
    };
    const editorConn = standIn("opened-while-closing");
    const profiledConn = standIn("acquired-while-closing");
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

  // The keys of another owner left this file when PostgreSQL moved into its provider package: the factory frames no
  // owner on an engine granted a single-writer file, so no legacy engine left keys a provider by owner (backlogs PP123
  // and PP398).
  test("editorCacheKey is the frame getOrCreateProvider caches under, and findCachedEditorEntry answers the entry cached there", async () => {
    // The transaction route records the key a begin resolved and later looks the entry up by it, to roll back a
    // transaction whose record changed; both only work if this key is the one the provider is cached under.
    const writer = standIn("seed:orders", {}, "seed-orders-writer");
    const reader = standIn("seed:orders", {}, "seed-orders-reader");

    const provider = await getOrCreateProvider(writer);

    expect(cachedProviderOf(writer, await editorCacheKey(writer))).toBe(provider);
    // Another record of the same id names another key, under which nothing is cached.
    expect(cachedProviderOf(writer, await editorCacheKey(reader))).toBeNull();
    // A lookup opens nothing.
    expect(getProviderCacheStats().size).toBe(1);
  });

  test("editorCacheKey refuses a connection without an id, as getOrCreateProvider does", async () => {
    const refusal = await editorCacheKey(standIn("", {}, "no-id"), owned("alice-subject")).catch(
      (error: unknown) => error,
    );

    expect(refusal).toBeInstanceOf(DatabaseConfigError);
    expect((refusal as Error).message).toBe("Connection ID is required");
  });
});

// ─── removeProvider ────────────────────────────────────────────────────────

describe("removeProvider", () => {
  test("the shared entries of a connection are disconnected beside each other, each leaving the cache once its own disconnect answers", async () => {
    // One connection id opened with two records holds two shared entries in the writable cache.
    const first = standIn("remove-beside", {}, "remove-beside-first");
    const second = standIn("remove-beside", {}, "remove-beside-second");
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
      const secret = standIn("remove-secret", { password });
      const clean = standIn("remove-clean");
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

  // A profiled provider's failed disconnect that holds the agent credential left this file when PostgreSQL moved into
  // its provider package: no legacy engine left takes an agent credential, and the legacy factory's paths are deleted
  // in M18a (backlog PP398).

  test("a failed disconnect is logged withheld for every form of the connection's credential", async () => {
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      const password = randomUUID();
      const forms = secretForms([password]);
      const ids = forms.map((_form, index) => `forms-${index}`);
      const providers = await Promise.all(ids.map((id) => getOrCreateProvider(standIn(id, { password }))));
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
  // The owner scope's removal of one owner's entries and its close of the SSH tunnel left this file when PostgreSQL
  // moved into its provider package: the factory frames no owner on an engine granted a single-writer file, so no
  // legacy engine left keeps an owned entry or takes a tunnel (backlogs PP123 and PP398).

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
    const conn = standIn("seed:orders");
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
  test("removeProvider with a key scope removes only the entry its key names", async () => {
    const alice = standIn("conn-orders", {}, "conn-orders-alice");
    const bob = standIn("conn-orders", {}, "conn-orders-bob");
    const billing = standIn("conn-billing");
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
    // (`profiledCacheKey`). A removal by the key must take those entries too, or they stay open until the idle sweep.
    // The two profiles that send statements open the stand-in's file read-only beside the editor's handle; the
    // operations profile borrows the editor's handle on a single-writer file, so it caches no entry of its own here.
    const alice = standIn("conn-orders", {}, "conn-orders-alice");
    const bob = standIn("conn-orders", {}, "conn-orders-bob");
    const alicesEditor = await getOrCreateProvider(alice);
    const alicesAgents = [
      await acquireExecutionProfileProvider(alice, "agent-read-only"),
      await acquireExecutionProfileProvider(alice, "agent-handover"),
    ];
    const bobsEditor = await getOrCreateProvider(bob);
    const bobsAgent = await acquireExecutionProfileProvider(bob, "agent-read-only");

    await removeProvider("conn-orders", { key: await editorCacheKey(alice) });

    // Alice's editor entry goes, and so does her entry under every profile.
    expect([alicesEditor, ...alicesAgents].map((provider) => provider.isConnected())).toEqual([false, false, false]);
    // Bob's record names other keys, so his editor and profiled entries stay.
    expect([bobsEditor.isConnected(), bobsAgent.isConnected()]).toEqual([true, true]);
    expect(getProviderCacheStats()).toEqual({ size: 1, connections: ["conn-orders"] });
    expect(getExecutionProfileCacheStats()).toEqual({ size: 1, connections: ["conn-orders"] });
    expect(mockCloseSSHTunnel).not.toHaveBeenCalled();

    // Bob's key takes the last entries of the connection, his profiled one included.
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
      const conn = standIn("conn-orders");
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

  // The teardown of an owned provider (its rollback within 5 s, its disconnect cut at 10 s, the owner's profiled
  // provider, the idle sweep and the cache close of owned entries, the shutdown's naming of an owned provider and the
  // registered owner-scoped removal) left this file when PostgreSQL moved into its provider package: the factory frames
  // no owner on an engine granted a single-writer file, so no legacy engine left keeps an owned provider, governance
  // opens no package engine until backlog PP123, and the legacy factory's paths are deleted in M18a (backlog PP398).
  // A shared provider's teardown is engine-neutral, so it is held on the LibreDB stand-in.

  test("a shared provider in a transaction is rolled back before it is closed when the caches close", async () => {
    const shared = await getOrCreateProvider(standIn("seed:shared"));
    const profiled = await acquireExecutionProfileProvider(standIn("seed:shared-agent"), "agent-read-only");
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
    const shared = await getOrCreateProvider(standIn("seed:shared-hangs"));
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
          message: `Providers not closed: seed:shared-hangs (${standInName()} provider, bundled with Studio)`,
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
    // The hanging disconnect left the first handle open, so the reopen reads a file of its own.
    const again = await getOrCreateProvider(standIn("seed:shared-hangs", {}, "seed-shared-hangs-again"));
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
    const shared = await getOrCreateProvider(standIn("seed:shared-rollback-hangs"));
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
    const shared = await getOrCreateProvider(standIn("seed:shared-rollback-fails"));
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
    const shared = await getOrCreateProvider(standIn("seed:shared-rollback-secret", { password }));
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

  test("the close the factory registers for the shutdown rejects naming each provider whose close failed, while clearProviderCache resolves", async () => {
    const shared = await getOrCreateProvider(standIn("shutdown-shared"));
    const alsoFails = await getOrCreateProvider(standIn("shutdown-also-fails"));
    const closes = await getOrCreateProvider(standIn("seed:fine"));
    const failure = new Error("disconnect failed");
    shared.disconnect = () => Promise.reject(failure);
    alsoFails.disconnect = () => Promise.reject(failure);
    recordDisconnect(closes, []);
    const error = spyOn(logger, "error").mockImplementation(() => {});
    const consoleError = spyOn(console, "error").mockImplementation(() => {});

    resetShutdownHooks();
    try {
      expect(await closeProviderCaches()).toEqual({ cut: 0, failed: 1 });
      expect(error).toHaveBeenCalledWith(
        "Provider cache close failed",
        expect.objectContaining({
          message: `Providers not closed: shutdown-shared (${standInName()} provider, bundled with Studio), shutdown-also-fails (${standInName()} provider, bundled with Studio)`,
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
      // The failed disconnect left the first handle open, so the reopen reads a file of its own.
      const again = await getOrCreateProvider(standIn("shutdown-shared", {}, "shutdown-shared-again"));
      again.disconnect = () => Promise.reject(failure);
      expect(await clearProviderCache()).toBeUndefined();
      expect(getProviderCacheStats().size).toBe(0);
    } finally {
      resetShutdownHooks();
      error.mockRestore();
      consoleError.mockRestore();
    }
  });
});

// ─── clearProviderCache ────────────────────────────────────────────────────

describe("clearProviderCache", () => {
  test("a shared and a profiled provider's failed disconnect are logged with Studio's withheld sentence when their text holds the connection's credential", async () => {
    const password = randomUUID();
    const conn = standIn("clear-secret", { password });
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
});

// ─── evictIdleProviders ──────────────────────────────────────────────────

describe("evictIdleProviders", () => {
  test("returns 0 when cache is empty", async () => {
    const evicted = await evictIdleProviders(0);
    expect(evicted).toBe(0);
  });

  test("a hasRunsInFlight that throws a text holding the connection's credential is logged withheld", async () => {
    const error = spyOn(console, "error").mockImplementation(() => {});
    try {
      const password = randomUUID();
      const provider = await getOrCreateProvider(standIn("throws-secret", { password }));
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
      const secret = standIn("idle-secret", { password });
      const clean = standIn("idle-clean");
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

// ─── importing the factory ────────────────────────────────────────────────
// The import above ran under NODE_ENV=production with the process listeners diffed around it.

describe("importing the factory", () => {
  test("importing the factory adds no SIGTERM or SIGINT listener, even under NODE_ENV=production", () => {
    expect(sigtermListenersAdded).toEqual([]);
    expect(sigintListenersAdded).toEqual([]);
  });

  test("the factory registers the close of its caches with the shutdown registry, and running it empties both caches", async () => {
    await getOrCreateProvider(standIn("shutdown-shared"));
    await acquireExecutionProfileProvider(standIn("shutdown-profiled"), "agent-read-only");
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
 * Runs `body` with the LibreDB stand-in's `queryReadOnly` shadowed by `undefined` on its prototype, so an engine on the
 * review record has a provider with no read-only statement path, and restores the prototype afterwards.
 */
async function withoutStandInReadOnlyPath<T>(body: () => Promise<T>): Promise<T> {
  const prototype = LibreDBProvider.prototype as unknown as { queryReadOnly?: unknown };
  const own = Object.getOwnPropertyDescriptor(prototype, "queryReadOnly");
  Object.defineProperty(prototype, "queryReadOnly", { value: undefined, configurable: true, writable: true });
  try {
    return await body();
  } finally {
    if (own === undefined) delete prototype.queryReadOnly;
    else Object.defineProperty(prototype, "queryReadOnly", own);
  }
}

/**
 * The agent credential's pair form (the record's null row) on the LibreDB stand-in, whose own record takes no agent
 * credential: the factory reads the form from the record's grant alone, so its refusals before the open are held here.
 * A provider the pair opens signs in with the agent's user and password, and the stand-in's provider receives neither
 * field, so the cases that read the credential a provider was opened with left this file with PostgreSQL's move.
 */
const PAIR_FORM = () => craftedCatalog({ libredb: { agentCredentialForm: null } });

describe("acquireExecutionProfileProvider", () => {
  // A profile that sends statements opens the stand-in's file read-only beside the editor's handle (single-writer file
  // reuse below), so both caches hold an entry of one connection.
  const profileConn = (overrides: Partial<DatabaseConnection> = {}) => standIn("stand-in-profile", overrides);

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
    const shared = await getOrCreateProvider(profileConn());
    const statsBefore = getProviderCacheStats();

    const agent = await acquireExecutionProfileProvider(profileConn(), "agent-read-only");

    expect(agent).not.toBe(shared);
    expect(getProviderCacheStats()).toEqual(statsBefore);
    expect(getExecutionProfileCacheStats().size).toBe(1);
  });

  test("caches per (connection id, profile) and reuses the dedicated instance", async () => {
    const first = await acquireExecutionProfileProvider(profileConn(), "agent-read-only");
    const second = await acquireExecutionProfileProvider(profileConn(), "agent-read-only");

    expect(second).toBe(first);
    expect(getExecutionProfileCacheStats()).toEqual({ size: 1, connections: ["stand-in-profile"] });
    expect(getProviderCacheStats().size).toBe(0);
  });

  test("shared-cache acquisitions leave the profile cache untouched", async () => {
    await getOrCreateProvider(profileConn());
    expect(getExecutionProfileCacheStats().size).toBe(0);
  });

  test("re-acquires when the cached profile provider is disconnected", async () => {
    const first = await acquireExecutionProfileProvider(profileConn(), "agent-read-only");
    await first.disconnect();

    const second = await acquireExecutionProfileProvider(profileConn(), "agent-read-only");

    expect(second).not.toBe(first);
    expect(second.isConnected()).toBe(true);
  });

  test("refuses an unknown execution profile (fail closed)", async () => {
    const error: unknown = await acquireExecutionProfileProvider(profileConn(), "agent-read-write" as never).catch(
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
      const connect = spyOn(LibreDBProvider.prototype, "connect");
      try {
        const error: unknown = await withoutStandInReadOnlyPath(() =>
          acquireExecutionProfileProvider(profileConn({ id: `stand-in-no-read-only-path-${profile}` }), profile).catch(
            (e: unknown) => e,
          ),
        );

        expect(error).toBeInstanceOf(ExecutionProfileError);
        expect((error as InstanceType<typeof ExecutionProfileError>).reasonCode).toBe(
          "PROFILE_UNSUPPORTED_BY_PROVIDER",
        );
        expect((error as Error).message).toBe(
          'Provider type "libredb" implements no read-only statement path (queryReadOnly)',
        );
        expect(connect).not.toHaveBeenCalled();
        expect(getExecutionProfileCacheStats().size).toBe(0);
      } finally {
        connect.mockRestore();
      }
    },
  );

  test("serves the SAME engine under the operations profile, whose open proves nothing", async () => {
    // Both directions of the workflow-aware engine gate, on one connection. The
    // restriction is a property of the PROFILE, not of the factory: `agent-read-only`
    // sends model-authored statements and is served only where the engine is on the
    // review record, while `agent-operations` sends none and calls the curated reporting
    // methods every provider implements. Asserting them together is what keeps a later
    // simplification from collapsing the two. A crafted record of the file's LibreDB
    // stand-in grants no agent execution, so the acquisition that sends statements is
    // refused and the same connection still grounds a plan under the operations profile.
    const connection = profileConn({ id: "stand-in-operations" });

    await withCatalog(craftedCatalog({ libredb: { agentExecution: false } }), async () => {
      const refused: unknown = await acquireExecutionProfileProvider(connection, "agent-read-only").catch(
        (e: unknown) => e,
      );
      expect(refused).toBeInstanceOf(ExecutionProfileError);
      expect((refused as InstanceType<typeof ExecutionProfileError>).reasonCode).toBe("PROFILE_ENGINE_NOT_REVIEWED");

      const provider = await acquireExecutionProfileProvider(connection, "agent-operations");

      expect(provider.isConnected()).toBe(true);
      // It is still a PROFILED acquisition: the operations path may not be handed the
      // editor's writable pool, which is the invariant the profiled cache carries.
      expect(getExecutionProfileCacheStats().size).toBe(1);
    });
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
    // Every legacy engine is on the review record since Snowflake's move, so the stand-in's record is crafted off it.
    const refused: unknown = await withCatalog(craftedCatalog({ libredb: { agentExecution: false } }), () =>
      acquireExecutionProfileProvider(profileConn({ id: "stand-in-handover-unreviewed" }), "agent-handover").catch(
        (e: unknown) => e,
      ),
    );
    expect(refused).toBeInstanceOf(ExecutionProfileError);
    expect((refused as InstanceType<typeof ExecutionProfileError>).reasonCode).toBe("PROFILE_ENGINE_NOT_REVIEWED");

    const agent = await acquireExecutionProfileProvider(profileConn(), "agent-read-only");
    const handover = await acquireExecutionProfileProvider(profileConn(), "agent-handover");

    expect(typeof handover.queryReadOnly).toBe("function");
    expect(handover).not.toBe(agent);
    expect(getExecutionProfileCacheStats().size).toBe(2);
  });

  test("opens each profile's provider under its own context, and only a statement-sending one is told it sends statements", async () => {
    // A provider that proves its statement boundary at open keys that proof on the flag, so the flag
    // has to arrive in the context the provider is built with: all three profiles carry `readOnly`, so a proof
    // read off it would refuse the operations profile, which sends no statement.
    // The spy stands in for the build the legacy provider index loads, which the open reads off the module's exports;
    // it calls the real build, so it records the arguments and changes nothing else about the open.
    const libredb = await import("@/lib/db/providers/embedded/libredb");
    const realBuild = libredb.LIBREDB_LEGACY_PROVIDER;
    const constructed = spyOn(libredb, "LIBREDB_LEGACY_PROVIDER").mockImplementation((...args) => realBuild(...args));
    try {
      const operations = await acquireExecutionProfileProvider(profileConn(), "agent-operations");
      const readOnly = await acquireExecutionProfileProvider(profileConn(), "agent-read-only");
      const handover = await acquireExecutionProfileProvider(profileConn(), "agent-handover");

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

  // The refusal of a role too privileged for the profile, and the least-privilege agent credential a provider signs in
  // with, left this file with PostgreSQL's move: the role check is PostgreSQL's own, held by its provider package, and
  // no legacy engine left receives a user or a password (backlog PP398).

  test("denies when the agent credential is configured but unresolvable (fail closed)", async () => {
    // "v9:a:b" is shaped like a storage envelope (isEnvelopeClaim), so the factory refuses it
    // without opening it, and never uses it as a plaintext password.
    const conn = profileConn({ id: "stand-in-bad-cred", agentUser: "agent_ro", agentPassword: "v9:a:b" });

    const error: unknown = await withCatalog(PAIR_FORM(), () =>
      acquireExecutionProfileProvider(conn, "agent-read-only").catch((e: unknown) => e),
    );

    expect(error).toBeInstanceOf(ExecutionProfileError);
    expect((error as InstanceType<typeof ExecutionProfileError>).reasonCode).toBe("AGENT_CREDENTIAL_UNRESOLVABLE");
    expect(getExecutionProfileCacheStats().size).toBe(0);
  });

  // The profiles of a seed connection opened under its resolved agent credential left this file with PostgreSQL's move:
  // no legacy engine left receives a user or a password (backlog PP398).

  test("refuses a plaintext agent password that reads as a sealed envelope, naming no value", async () => {
    // A value whose text before the first colon is v and digits is read as an envelope, so this plaintext is refused
    // where the same text as `password` would open (docs/SEED_CONNECTIONS.md says so).
    const conn = projectSeedConnection(
      {
        id: "stand-in-seed-envelope",
        name: "stand-in-seed-envelope",
        type: "libredb",
        database: profileConn().database,
        agentUser: "agent_ro",
        agentPassword: ["v2", "x"].join(":"),
        roles: ["*"],
      },
      ["admin"],
    );

    const error: unknown = await withCatalog(PAIR_FORM(), () =>
      acquireExecutionProfileProvider(conn, "agent-read-only").catch((e: unknown) => e),
    );

    expect((error as InstanceType<typeof ExecutionProfileError>).reasonCode).toBe("AGENT_CREDENTIAL_UNRESOLVABLE");
    expect((error as Error).message).toBe(
      'Connection "seed:stand-in-seed-envelope" configures an agent credential that cannot be resolved',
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
        ["stand-in-sealed-v1", versionOne],
        ["stand-in-sealed-v2", versionTwo],
      ] as const) {
        const conn = profileConn({ id, agentUser: "agent_ro", agentPassword });

        // oxlint-disable-next-line no-await-in-loop -- each refusal is checked on its own.
        const error: unknown = await withCatalog(PAIR_FORM(), () =>
          acquireExecutionProfileProvider(conn, "agent-read-only").catch((e: unknown) => e),
        );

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
    const conn = profileConn({ id: "stand-in-user-only", agentUser: "agent_ro" });

    const error: unknown = await withCatalog(PAIR_FORM(), () =>
      acquireExecutionProfileProvider(conn, "agent-read-only").catch((e: unknown) => e),
    );

    expect(error).toBeInstanceOf(ExecutionProfileError);
    expect((error as InstanceType<typeof ExecutionProfileError>).reasonCode).toBe("AGENT_CREDENTIAL_UNRESOLVABLE");
  });

  test("denies an agent password without a user (fail closed)", async () => {
    const conn = profileConn({ id: "stand-in-password-only", agentPassword: "agent-secret" });

    const error: unknown = await withCatalog(PAIR_FORM(), () =>
      acquireExecutionProfileProvider(conn, "agent-read-only").catch((e: unknown) => e),
    );

    expect(error).toBeInstanceOf(ExecutionProfileError);
    expect((error as InstanceType<typeof ExecutionProfileError>).reasonCode).toBe("AGENT_CREDENTIAL_UNRESOLVABLE");
    expect((error as Error).message).toBe(
      'Connection "stand-in-password-only" configures an incomplete agent credential (user and password are both required)',
    );
    expect(getExecutionProfileCacheStats().size).toBe(0);
  });

  /**
   * The token form on the file's LibreDB stand-in, granted by a crafted record: the factory reads the form from the
   * record's grant alone, so the rule is held here whichever engine declares the form. The stand-in's connect is
   * stubbed for the tests that open it, and none of them names a user of the connection's own, as an engine that takes
   * its token alone has none. The case of the token a provider was opened with left this file with PostgreSQL's move:
   * the stand-in's provider receives no password (backlog PP398).
   */
  const TOKEN_FORM = craftedCatalog({ libredb: { agentCredentialForm: "token" } });
  const tokenConn = (overrides: Partial<DatabaseConnection> = {}) => standIn("stand-in-token-agent", overrides);

  async function tokenConnectStubbed(conn: DatabaseConnection): Promise<() => void> {
    const prototype = Object.getPrototypeOf(await createDatabaseProvider(conn)) as DatabaseProvider;
    const spy = spyOn(prototype, "connect").mockImplementation(async function (this: DatabaseProvider) {
      (this as unknown as { setConnected(value: boolean): void }).setConnected(true);
    });
    return () => spy.mockRestore();
  }

  test("a token engine refuses an agent user beside the agent token", async () => {
    await withCatalog(TOKEN_FORM, async () => {
      const conn = tokenConn({
        id: "stand-in-agent-user",
        user: undefined,
        agentUser: "agent",
        agentPassword: crypto.randomUUID(),
      });
      const restore = await tokenConnectStubbed(conn);
      try {
        const error: unknown = await acquireExecutionProfileProvider(conn, "agent-operations").catch((e: unknown) => e);

        expect(error).toBeInstanceOf(ExecutionProfileError);
        expect((error as InstanceType<typeof ExecutionProfileError>).reasonCode).toBe("AGENT_CREDENTIAL_UNRESOLVABLE");
        expect((error as Error).message).toBe(
          `Connection "stand-in-agent-user" configures an agent user, and this engine takes the agent's token alone: clear the agent user`,
        );
        expect(getExecutionProfileCacheStats().size).toBe(0);
      } finally {
        restore();
      }
    });
  });

  test("a token engine refuses an agent user with no agent token", async () => {
    await withCatalog(TOKEN_FORM, async () => {
      const conn = tokenConn({ id: "stand-in-agent-user-only", user: undefined, agentUser: "agent" });
      const restore = await tokenConnectStubbed(conn);
      try {
        const error: unknown = await acquireExecutionProfileProvider(conn, "agent-operations").catch((e: unknown) => e);

        expect((error as InstanceType<typeof ExecutionProfileError>).reasonCode).toBe("AGENT_CREDENTIAL_UNRESOLVABLE");
        expect((error as Error).message).toContain("takes the agent's token alone");
      } finally {
        restore();
      }
    });
  });

  /**
   * The agent credential forms past the user-and-password pair and the token (PR 0.7): `"none"`, which libredb
   * declares, `"service-account-key"` on a crafted record of the LibreDB stand-in (no engine Studio bundles declares it;
   * BigQuery's provider package does), the token form on a crafted record of the LibreDB stand-in, and
   * `"dedicated-user"` on a crafted record. The factory reads each form from Studio's grant of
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

    const serviceAccountText = JSON.stringify({
      type: "service_account",
      client_email: "agent@project.iam.gserviceaccount.com",
      private_key: "-----BEGIN PRIVATE KEY-----\nMIIB\n-----END PRIVATE KEY-----\n",
    });

    const libredbConn = (overrides: Partial<DatabaseConnection> = {}) =>
      makeConnection("libredb", { id: "libredb-agent", database: CENSUS_LIBREDB_FILE, ...overrides });

    /**
     * The service-account-key form on the LibreDB stand-in, granted by the crafted record, and LibreDB's own `"none"` in
     * Studio's catalog: LibreDB is the one legacy engine left since PostgreSQL's and DuckDB's moves (#3177), so the two
     * forms are two catalogs.
     */
    const AGENT_FORMS = craftedCatalog({ libredb: { agentCredentialForm: "service-account-key" } });
    const NONE_FORM = craftedCatalog({});

    const keyConn = (overrides: Partial<DatabaseConnection> = {}) =>
      standIn("key-agent", { user: "reader", password: serviceAccountText, ...overrides });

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

    test("a service-account-key engine refuses a sealed agent key without opening it", async () => {
      // A storage envelope opens only in the store it was sealed in, so the factory refuses it before the key check.
      await withStorageKey(() =>
        withCatalog(AGENT_FORMS, async () => {
          const conn = keyConn({ agentPassword: sealVersionOne(serviceAccountText.replace("agent@", "reader@")) });
          const connect = await connectStubbed(conn);
          try {
            const error = await refusal(conn);

            expect(error.reasonCode).toBe("AGENT_CREDENTIAL_UNRESOLVABLE");
            expect(error.message).toContain("cannot be resolved");
            expect(connect).not.toHaveBeenCalled();
          } finally {
            connect.mockRestore();
          }
        }),
      );
    });

    test.each([
      ["a service-account-key engine", "service-account key", () => keyConn({ agentPassword: "" }), AGENT_FORMS],
      ["a token engine", "token", () => tokenConn({ agentPassword: "" }), TOKEN_FORM],
    ] as const)("%s refuses an empty agent secret by naming the %s it takes", async (_label, secret, make, catalog) => {
      await withCatalog(catalog, async () => {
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
    });

    test("a service-account-key engine refuses an agent user beside the key before it connects", async () => {
      await withCatalog(AGENT_FORMS, async () => {
        const conn = keyConn({ agentUser: "agent", agentPassword: serviceAccountText });
        const connect = await connectStubbed(conn);
        try {
          const error = await refusal(conn);

          expect(error.reasonCode).toBe("AGENT_CREDENTIAL_UNRESOLVABLE");
          expect(error.message).toBe(
            `Connection "key-agent" configures an agent user, and this engine takes the agent's service-account key alone: clear the agent user`,
          );
          expect(connect).not.toHaveBeenCalled();
        } finally {
          connect.mockRestore();
        }
      });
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
      await withCatalog(AGENT_FORMS, async () => {
        const conn = keyConn({ agentPassword: secret });
        const connect = await connectStubbed(conn);
        try {
          const error = await refusal(conn);

          expect(error.reasonCode).toBe("AGENT_CREDENTIAL_UNRESOLVABLE");
          expect(error.message).toBe(
            `Connection "key-agent" configures an agent password that is not a service-account key, and this engine takes only a service-account key, whose access scope Studio requests itself`,
          );
          expect(error.message).not.toContain(secret);
          expect(connect).not.toHaveBeenCalled();
        } finally {
          connect.mockRestore();
        }
      });
    });

    // The token form's positive half left this file with PostgreSQL's move: the stand-in's provider receives no
    // password (backlog PP398); its refusal of an agent user is held by "a token engine refuses an agent user beside
    // the agent token".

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
      const conn = profileConn({ id: "stand-in-declares-token", agentPassword: crypto.randomUUID() });
      const capabilities = await declaringForm(conn, "token");
      const connect = await connectStubbed(conn);
      try {
        const error = await withCatalog(PAIR_FORM(), () => refusal(conn));

        expect(error.reasonCode).toBe("AGENT_CREDENTIAL_UNRESOLVABLE");
        expect(error.message).toBe(
          'Connection "stand-in-declares-token" configures an incomplete agent credential (user and password are both required)',
        );
        expect(connect).not.toHaveBeenCalled();
        expect(getExecutionProfileCacheStats().size).toBe(0);
      } finally {
        connect.mockRestore();
        capabilities.mockRestore();
      }
    });

    // The case of a token record read when the provider declares none left this file with PostgreSQL's move: it reads
    // the token the provider was opened with, and the stand-in's provider receives no password (backlog PP398).

    /**
     * The dedicated-user form on the file's LibreDB stand-in, granted by a crafted record: the factory reads the form
     * from the record's grant alone, and compares the agent user with the connection's own case and space folded. The
     * case of the agent user a provider was opened with left this file with PostgreSQL's move: the stand-in's provider
     * receives no user (backlog PP398).
     */
    describe("dedicated-user on a crafted record", () => {
      const DEDICATED_FORM = craftedCatalog({ libredb: { agentCredentialForm: "dedicated-user" } });
      const OWNER = "studio_owner";
      const dedicatedConn = (overrides: Partial<DatabaseConnection> & { id: string }) =>
        standIn(overrides.id, { user: OWNER, ...overrides });

      test("refuses an agent user that names the connection's own user, before it connects", async () => {
        await withCatalog(DEDICATED_FORM, async () => {
          const conn = dedicatedConn({
            id: "stand-in-same-user",
            agentUser: OWNER.toUpperCase(),
            agentPassword: crypto.randomUUID(),
          });
          const connect = await connectStubbed(conn);
          try {
            const error = await refusal(conn);

            expect(error.reasonCode).toBe("AGENT_CREDENTIAL_UNRESOLVABLE");
            expect(error.message).toBe(
              'Connection "stand-in-same-user" configures the connection\'s own user as the agent user, and this engine takes only an agent user of its own: name a dedicated agent user',
            );
            expect(connect).not.toHaveBeenCalled();
          } finally {
            connect.mockRestore();
          }
        });
      });

      test.each([OWNER, " Studio_Owner "])(
        "refuses the connection's own user %p as the agent user before it connects",
        async (agentUser) => {
          await withCatalog(DEDICATED_FORM, async () => {
            const conn = dedicatedConn({
              id: "stand-in-same-user-spelling",
              agentUser,
              agentPassword: crypto.randomUUID(),
            });
            const connect = await connectStubbed(conn);
            try {
              const error = await refusal(conn);

              expect(error.reasonCode).toBe("AGENT_CREDENTIAL_UNRESOLVABLE");
              expect(error.message).toBe(
                'Connection "stand-in-same-user-spelling" configures the connection\'s own user as the agent user, and this engine takes only an agent user of its own: name a dedicated agent user',
              );
              expect(connect).not.toHaveBeenCalled();
            } finally {
              connect.mockRestore();
            }
          });
        },
      );

      test.each([
        ["an agent password alone", () => ({ agentPassword: crypto.randomUUID() })],
        ["an agent user alone", () => ({ agentUser: "agent_ro" })],
      ] as const)("refuses %s as incomplete before it connects", async (_label, credential) => {
        await withCatalog(DEDICATED_FORM, async () => {
          const conn = dedicatedConn({ id: "stand-in-dedicated-half", ...credential() });
          const connect = await connectStubbed(conn);
          try {
            const error = await refusal(conn);

            expect(error.reasonCode).toBe("AGENT_CREDENTIAL_UNRESOLVABLE");
            expect(error.message).toBe(
              'Connection "stand-in-dedicated-half" configures an incomplete agent credential (user and password are both required)',
            );
            expect(connect).not.toHaveBeenCalled();
          } finally {
            connect.mockRestore();
          }
        });
      });
    });

    test.each([
      ["none", () => libredbConn(), NONE_FORM],
      ["service-account-key", () => keyConn(), AGENT_FORMS],
      ["token", () => tokenConn(), TOKEN_FORM],
    ] as const)(
      "the %s form refuses an agent credential beside a connection string, before the provider is built",
      async (_form, build, catalog) => {
        await withCatalog(catalog, async () => {
          const conn = { ...build(), connectionString: "scheme://host/db", agentPassword: "secret" };

          const error = await refusal(conn);

          expect(error.reasonCode).toBe("AGENT_CREDENTIAL_WITH_CONNECTION_STRING");
          expect(getExecutionProfileCacheStats().size).toBe(0);
        });
      },
    );
  });

  test("denies an agent credential on a connection-string connection", async () => {
    // buildPoolConfig ignores user/password fields when a connection string is
    // present, so the credential would be silently dropped — running the agent
    // as the MORE privileged embedded user. Denying is the fail-closed choice.
    const conn = profileConn({
      id: "stand-in-cs-cred",
      connectionString: "scheme://app:pw@db.internal:5432/prod",
      agentUser: "agent_ro",
      agentPassword: "agent-secret",
    });

    const error: unknown = await withCatalog(PAIR_FORM(), () =>
      acquireExecutionProfileProvider(conn, "agent-read-only").catch((e: unknown) => e),
    );

    expect(error).toBeInstanceOf(ExecutionProfileError);
    expect((error as InstanceType<typeof ExecutionProfileError>).reasonCode).toBe(
      "AGENT_CREDENTIAL_WITH_CONNECTION_STRING",
    );
    expect(getExecutionProfileCacheStats().size).toBe(0);
  });

  test("does not cache a profile provider whose connection failed", async () => {
    const connect = spyOn(LibreDBProvider.prototype, "connect").mockImplementation(async () => {
      throw new ConnectionError("connection refused", "libredb");
    });
    try {
      await expect(acquireExecutionProfileProvider(profileConn(), "agent-read-only")).rejects.toThrow(
        "connection refused",
      );
      expect(getExecutionProfileCacheStats().size).toBe(0);
    } finally {
      connect.mockRestore();
    }
  });

  // The profile provider's SSH tunnel cases (the dial, the report to the pool and the release when the open fails or a
  // refusal lands after the dial) left this file with PostgreSQL's move: no legacy engine left takes a tunnel (backlog
  // PP398), and a package engine's tunnel is held in tests/isolated/factory-package-engines.test.ts.

  test("evicting an idle shared provider keeps the tunnel of a live profile provider", async () => {
    const clock = installFakeClock();
    try {
      await getOrCreateProvider(profileConn());
      // The profiled provider arrives later, so only the shared entry is idle
      // beyond the threshold below. The gap is injected, never slept for.
      clock.advance(60);
      await acquireExecutionProfileProvider(profileConn(), "agent-read-only");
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
      await acquireExecutionProfileProvider(profileConn(), "agent-read-only");
      // The writable provider arrives later, so only the profiled entry is idle
      // beyond the threshold below. The gap is injected, never slept for.
      clock.advance(60);
      await getOrCreateProvider(profileConn());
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
      const agent = await acquireExecutionProfileProvider(profileConn(), "agent-read-only");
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
      const shared = await getOrCreateProvider(profileConn());
      await acquireExecutionProfileProvider(profileConn(), "agent-read-only");
      Object.assign(shared, { hasRunsInFlight: () => true });
      clock.advance(60_000);
      mockCloseSSHTunnel.mockClear();
      expect(await evictIdleProviders(30_000)).toBe(1);
      expect(getProviderCacheStats().size).toBe(1);
      expect(getExecutionProfileCacheStats().size).toBe(0);
      expect(mockCloseSSHTunnel).not.toHaveBeenCalledWith("stand-in-profile");
    } finally {
      clock.restore();
    }
  });

  test("eviction logs and continues when a profile provider disconnect fails", async () => {
    const agent = await acquireExecutionProfileProvider(profileConn(), "agent-read-only");
    agent.disconnect = async () => {
      throw new Error("disconnect failed");
    };

    const evicted = await evictIdleProviders(0);

    expect(evicted).toBe(1);
    expect(getExecutionProfileCacheStats().size).toBe(0);
  });

  test("removeProvider logs and continues when a profile provider disconnect fails", async () => {
    const agent = await acquireExecutionProfileProvider(profileConn(), "agent-read-only");
    agent.disconnect = async () => {
      throw new Error("disconnect failed");
    };

    await removeProvider("stand-in-profile");

    expect(getExecutionProfileCacheStats().size).toBe(0);
  });

  test("clearProviderCache logs and continues when a profile provider disconnect rejects", async () => {
    const agent = await acquireExecutionProfileProvider(profileConn(), "agent-read-only");
    agent.disconnect = async () => {
      throw new Error("disconnect failed");
    };

    await clearProviderCache();

    expect(getExecutionProfileCacheStats().size).toBe(0);
  });

  test("removeProvider also removes the connection's profile providers", async () => {
    const agent = await acquireExecutionProfileProvider(profileConn(), "agent-read-only");

    await removeProvider("stand-in-profile");

    expect(getExecutionProfileCacheStats().size).toBe(0);
    expect(agent.isConnected()).toBe(false);
  });

  test("evictIdleProviders sweeps idle profile providers and closes the connection's tunnel", async () => {
    await acquireExecutionProfileProvider(profileConn(), "agent-read-only");

    const evicted = await evictIdleProviders(0);

    expect(evicted).toBe(1);
    expect(getExecutionProfileCacheStats().size).toBe(0);
    expect(mockCloseSSHTunnel).toHaveBeenCalledWith("stand-in-profile");
  });

  test("an idle profile provider is evicted even when its connection's tunnel fails to close", async () => {
    await acquireExecutionProfileProvider(profileConn(), "agent-read-only");
    mockCloseSSHTunnel.mockImplementationOnce(async () => {
      throw new AggregateError([new Error("channel closed")], "Failed to close 1 SSH tunnel(s)");
    });

    expect(await evictIdleProviders(0)).toBe(1);
    expect(getExecutionProfileCacheStats().size).toBe(0);
  });

  test("clearProviderCache clears the profile cache too", async () => {
    const agent = await acquireExecutionProfileProvider(profileConn(), "agent-read-only");

    await clearProviderCache();

    expect(getExecutionProfileCacheStats().size).toBe(0);
    expect(agent.isConnected()).toBe(false);
  });

  test("the profiled key carries the requester's posture only for an engine that reads it", async () => {
    // The stand-in's record crafted to read the posture; LibreDB's own row, which reads none, is the control.
    const conn = standIn("profiled-key");
    await withCatalog(craftedCatalog({ libredb: { readsFileAccessPosture: true } }), async () => {
      const denied = await profiledCacheKey(conn, "agent-read-only", { allowExternalFileAccess: false });

      expect(await profiledCacheKey(conn, "agent-read-only", { allowExternalFileAccess: true })).not.toBe(denied);
      // Absent reads as denied, as it does for the writable key.
      expect(await profiledCacheKey(conn, "agent-read-only")).toBe(denied);
    });
    expect(await profiledCacheKey(conn, "agent-read-only", { allowExternalFileAccess: false })).toBe(
      await profiledCacheKey(conn, "agent-read-only", { allowExternalFileAccess: true }),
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
   * handle. The rows of `OUTSIDE_THE_UNION` cannot stand in here: its malformed values spell other engines' ids, so
   * they never match a LibreDB file and never reach the row.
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

  test("a real file is still matched across its spellings", async () => {
    // The other direction of the same change: narrowing `fileIdentity` must not cost the
    // borrow the case it exists for. `..` and a relative spelling are what `path.resolve`
    // normalises and a string comparison would not.
    const file = join(dir, "borrowed.libredb");
    const held = makeConnection("libredb", { id: "libredb-file-a", database: file });
    const writable = await getOrCreateProvider(held);

    const dotted = makeConnection("libredb", {
      id: "libredb-file-b",
      database: join(dir, "..", basename(dir), "borrowed.libredb"),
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
    const relative = makeConnection("libredb", { id: "libredb-file-c", database: relativePath(process.cwd(), file) });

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
    // Every legacy engine left is granted a single-writer file, so the stand-in's record is crafted not to name one.
    const held = libredbConn({ id: "declares-single-writer" });
    const capabilities = await declaringSingleWriterFile(held, true);
    try {
      await withCatalog(craftedCatalog({ libredb: { singleWriterFile: false } }), async () => {
        await getOrCreateProvider(held);

        // Another record that names the same file.
        const other = { ...held, id: "other-record" };

        expect(findOpenSingleWriterProvider(other)).toBeNull();
        expect(isSingleWriterFileOpen(other)).toBe(false);
        await removeProvider(held.id);
      });
    } finally {
      capabilities.mockRestore();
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
    expect(findOpenSingleWriterProvider(makeConnection("libredb", { database: undefined }))).toBeNull();
  });

  // The file-access posture in the cache and the borrow (an admin's full handle never shared with, nor borrowed by, a
  // non-admin, and the reverse) ran against a real DuckDB file until DuckDB's move into its provider package: those
  // cases are held in tests/isolated/factory-file-posture.test.ts over a planted LibreDB register row (backlog PP398).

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
  // No legacy engine left takes a tunnel, and the scope never builds a provider, so the LibreDB stand-in's record is
  // crafted to take one.
  beforeEach(() => installServerCatalog(TUNNEL_GRANT()));
  afterEach(forgetServerCatalog);

  const tunnelled = () =>
    makeConnection("libredb", {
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
    const plain = makeConnection("libredb", { id: "no-tunnel-conn" });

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

/** The LibreDB stand-in's record crafted to take an SSH tunnel, which no legacy engine left takes. */
const TUNNEL_GRANT = () => craftedCatalog({ libredb: { sshTunnel: null } });

describe("core decides the SSH tunnel before it dials (FND-2 slice 5)", () => {
  // Core's decisions are read before any provider is built, so they are held on the LibreDB stand-in's record crafted
  // to take a tunnel; a case that crafts a record of its own installs that one instead.
  beforeEach(() => installServerCatalog(TUNNEL_GRANT()));
  afterEach(forgetServerCatalog);

  /** Runs `read` with `catalog` installed in place of the tunnel grant, which is installed again after. */
  const craftedOver = async <T>(catalog: ReturnType<typeof craftedCatalog>, read: () => Promise<T>): Promise<T> => {
    forgetServerCatalog();
    try {
      return await withCatalog(catalog, read);
    } finally {
      installServerCatalog(TUNNEL_GRANT());
    }
  };

  const bastion = (): SSHTunnelConfig => ({
    enabled: true,
    host: "bastion.example.com",
    port: 22,
    username: "jump",
    authMethod: "password",
    password: crypto.randomUUID(),
  });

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
    test(`${name} refuses a tunnel on an engine whose record takes none, and never dials the bastion`, async () => {
      // A crafted record of the stand-in whose tunnel grant is refused by a sentence generated at run time.
      const sentence = `acme tunnel refusal ${randomUUID()}`;
      const connection = makeConnection("libredb", { id: "refused-tunnel", sshTunnel: bastion() });

      const error = await craftedOver(craftedCatalog({ libredb: { sshTunnel: sentence } }), () =>
        refusal(() => enter(connection)),
      );
      expect(error.message).toBe(sentence);
      expect(mockCreateSSHTunnel).not.toHaveBeenCalled();
    });

    test(`${name} refuses an enabled that is not a boolean, and never dials the bastion`, async () => {
      const connection = makeConnection("libredb", {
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
        const connection = makeConnection("libredb", {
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
      const connection = makeConnection("libredb", { id: "no-port", port: undefined, sshTunnel: bastion() });

      expect((await refusal(() => enter(connection))).message).toBe(UNOPENABLE_TUNNEL);
      expect(mockCreateSSHTunnel).not.toHaveBeenCalled();
      expect(getProviderCacheStats().size).toBe(0);
      expect(getExecutionProfileCacheStats().size).toBe(0);
    });
  }

  test("the engine's refusal comes before the statement review on a profile that sends statements", async () => {
    // A crafted record of the stand-in that grants no agent execution, so the statement review refuses the profile, and
    // whose tunnel grant is either taken or refused by a sentence generated at run time.
    const sentence = `acme tunnel refusal ${randomUUID()}`;
    const connection = makeConnection("libredb", { id: "refused-read-only", sshTunnel: bastion() });
    const acquire = () => acquireExecutionProfileProvider(connection, "agent-read-only");

    const reviewed = await craftedOver(craftedCatalog({ libredb: { sshTunnel: null, agentExecution: false } }), () =>
      acquire().then(
        () => undefined,
        (e: unknown) => e,
      ),
    );
    expect((reviewed as ExecutionProfileError).reasonCode).toBe("PROFILE_ENGINE_NOT_REVIEWED");

    const error = await craftedOver(craftedCatalog({ libredb: { sshTunnel: sentence, agentExecution: false } }), () =>
      refusal(acquire),
    );

    expect(error.message).toBe(sentence);
    expect(mockCreateSSHTunnel).not.toHaveBeenCalled();
  });

  test("createDatabaseProvider refuses a tunnel that is on and was not opened", async () => {
    const connection = makeConnection("libredb", { id: "not-opened", sshTunnel: bastion() });

    expect((await refusal(() => createDatabaseProvider(connection))).message).toBe(
      "This connection's SSH tunnel is on and no tunnel was opened for it, so no provider was built and nothing was sent: build the provider inside withOneShotTunnel, or get it from getOrCreateProvider, which open the tunnel first.",
    );
    expect(mockCreateSSHTunnel).not.toHaveBeenCalled();
  });

  test("readProviderDeclarations reads a tunnelled record's declarations without dialling", async () => {
    const connection = makeConnection("libredb", { id: "declarations-tunnelled", sshTunnel: bastion() });
    const unconnected = await createDatabaseProvider(makeConnection("libredb", { id: "declarations-plain" }));

    const declarations = await readProviderDeclarations(connection);

    expect(declarations).toEqual({
      capabilities: unconnected.getCapabilities(),
      labels: unconnected.getLabels(),
      supportsQueryCancel: supportsQueryCancel(unconnected),
    });
    expect(mockCreateSSHTunnel).not.toHaveBeenCalled();
  });

  test("readProviderDeclarations refuses what the decision refuses", async () => {
    // A crafted record of the stand-in whose tunnel grant is refused by a sentence generated at run time.
    const sentence = `acme tunnel refusal ${randomUUID()}`;
    const refused = makeConnection("libredb", { id: "declarations-refused", sshTunnel: bastion() });
    const noPort = makeConnection("libredb", { id: "declarations-no-port", port: undefined, sshTunnel: bastion() });

    const error = await craftedOver(craftedCatalog({ libredb: { sshTunnel: sentence } }), () =>
      refusal(() => readProviderDeclarations(refused)),
    );
    expect(error.message).toBe(sentence);
    expect((await refusal(() => readProviderDeclarations(noPort))).message).toBe(UNOPENABLE_TUNNEL);
    expect(mockCreateSSHTunnel).not.toHaveBeenCalled();
  });

  test("readProviderDeclarations hands back data, never the provider", async () => {
    const declarations = await readProviderDeclarations(
      makeConnection("libredb", { id: "declarations-data", sshTunnel: bastion() }),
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

  test("a record whose tunnel is on and names no port is refused before any socket on every builder", async () => {
    // The stand-in's provider reads no port, so the refusal is core's, read before the provider is built.
    const noPort = makeConnection("libredb", {
      id: "tunnel-no-port",
      host: "db.example.com",
      port: undefined,
      password: crypto.randomUUID(),
      sshTunnel: bastion(),
    });
    const builders: Array<() => Promise<unknown>> = [
      () => getOrCreateProvider(noPort),
      () => acquireExecutionProfileProvider(noPort, "agent-operations"),
      () => withOneShotTunnel(noPort, async () => undefined),
      () => createDatabaseProvider(noPort),
      () => readProviderDeclarations(noPort),
    ];
    for (const build of builders) expect((await refusal(build)).message).toBe(UNOPENABLE_TUNNEL);
    // The same record with its port, built without the tunnel core would open, is refused at build on the published
    // createDatabaseProvider too.
    expect((await refusal(() => createDatabaseProvider({ ...noPort, port: 5432 }))).message).toContain(
      "no tunnel was opened for it",
    );
    expect(mockCreateSSHTunnel).not.toHaveBeenCalled();
  });

  test("the same records with the tunnel off are not refused for the tunnel", async () => {
    const off = makeConnection("libredb", { id: "tunnel-off", sshTunnel: { ...bastion(), enabled: false } });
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
    const conn = standIn("declares-exemption");
    const capabilities = await declaringExemption(conn, { column: ".*", reason: WIDE_REASON });
    try {
      const declarations = await readProviderDeclarations(conn);

      expect(Object.hasOwn(declarations.capabilities, "maskingExemptColumns")).toBe(false);
    } finally {
      capabilities.mockRestore();
    }
  });

  test("the masking exemption Studio's record holds is read when the provider declares none", async () => {
    // The record is a crafted copy of the stand-in's, granting a planted exemption, since only the legacy arm reads it
    // here.
    const conn = standIn("record-exemption");
    const capabilities = await declaringExemption(conn, undefined);
    try {
      const exempting = craftedCatalog({ libredb: { maskingExemptColumns: PLANTED_MASKING_EXEMPTION } });
      const declarations = await withCatalog(exempting, () => readProviderDeclarations(conn));

      expect(declarations.capabilities.maskingExemptColumns).toEqual(PLANTED_MASKING_EXEMPTION);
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

  // LibreDB's provider enforces no read-only mode, so the refusal is held on its own record; a case about the tunnel
  // crafts that record to take one (`TUNNEL_GRANT`), which no legacy engine left takes, to show the refusal comes first.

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
    expect(refusing).toContain("libredb");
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
      assertReadOnlyHonoured(makeConnection("libredb", { readOnly: value as unknown as boolean })),
    );

    expect(error).toBeInstanceOf(DatabaseConfigError);
    expect((error as Error).message).toBe("readOnly must be true or false.");
  });

  test("the refusal names a type it does not know with its line breaks taken out", () => {
    // The type arrives in the request body. A type that is not a type id is refused by name before the
    // engine's row is read (FND-1), and the sentence quotes it with its line breaks escaped, so a type
    // cannot write a line of its own.
    const type = "libredb\r\ninjected";
    const error = thrownBy(() => assertReadOnlyHonoured(makeConnection(type, { readOnly: true })));

    expect(error).toBeInstanceOf(UnknownProviderError);
    expect((error as Error).message).toBe(unknownTypeSentence(type));
    expect((error as Error).message).toContain(String.raw`"libredb\r\ninjected"`);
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
      await expect(createDatabaseProvider(makeConnection("libredb", { readOnly: true }))).rejects.toThrow(
        unenforced("libredb"),
      );
      expect(buildLines(log)).toEqual([]);
    } finally {
      log.mockRestore();
    }
  });

  test("getOrCreateProvider refuses before the cache and before the tunnel, and builds and opens nothing", async () => {
    const connection = makeConnection("libredb", {
      id: "read-only-tunnelled",
      host: "db.internal",
      port: 5432,
      readOnly: true,
      sshTunnel: bastion,
    });
    const log = spyOn(console, "log").mockImplementation(() => {});
    try {
      await withCatalog(TUNNEL_GRANT(), () =>
        expect(getOrCreateProvider(connection)).rejects.toThrow(unenforced("libredb")),
      );
      expect(buildLines(log)).toEqual([]);
    } finally {
      log.mockRestore();
    }

    expect(mockReleaseUnopenedTunnel).not.toHaveBeenCalled();
    expect(mockCreateSSHTunnel).not.toHaveBeenCalled();
    expect(getProviderCacheStats().size).toBe(0);
  });

  // The control of the same connection without the field, its tunnel opened and its provider cached, left this file
  // with PostgreSQL's move: no legacy engine left takes a tunnel (backlog PP398).

  test("getOrCreateProvider refuses a mode that is not a boolean although a read-write provider is cached under its key", async () => {
    // A mode that is not `true` keys as `read-write`, so it answers the key the connection's cached
    // provider sits under: only a check ahead of the lookup refuses it rather than handing that
    // provider out.
    const connection = standIn("cached-read-write");
    const cached = await getOrCreateProvider(connection);
    expect(cached.isConnected()).toBe(true);

    await expect(getOrCreateProvider({ ...connection, readOnly: notABoolean })).rejects.toThrow(
      "readOnly must be true or false.",
    );
  });

  test("acquireExecutionProfileProvider refuses before the profiled cache and before the tunnel", async () => {
    const connection = makeConnection("libredb", {
      id: "read-only-profiled",
      host: "db.internal",
      port: 5432,
      readOnly: true,
      sshTunnel: bastion,
    });

    await withCatalog(TUNNEL_GRANT(), () =>
      expect(acquireExecutionProfileProvider(connection, "agent-operations")).rejects.toThrow(unenforced("libredb")),
    );

    expect(mockReleaseUnopenedTunnel).not.toHaveBeenCalled();
    expect(mockCreateSSHTunnel).not.toHaveBeenCalled();
    expect(getExecutionProfileCacheStats().size).toBe(0);
  });

  test("acquireExecutionProfileProvider refuses a mode that is not a boolean although a profiled provider is cached under its key", async () => {
    // The profiled key embeds the provider cache key, so the same reading holds there: the check has
    // to come before the profiled cache is consulted.
    const connection = standIn("cached-profiled");
    const cached = await acquireExecutionProfileProvider(connection, "agent-operations");
    expect(cached.isConnected()).toBe(true);

    await expect(
      acquireExecutionProfileProvider({ ...connection, readOnly: notABoolean }, "agent-operations"),
    ).rejects.toThrow("readOnly must be true or false.");
  });

  test("withOneShotTunnel refuses before it dials, and never runs its callback", async () => {
    const run = mock(async () => "ran");
    const connection = makeConnection("libredb", {
      id: "read-only-one-shot",
      host: "db.internal",
      port: 5432,
      readOnly: true,
      sshTunnel: bastion,
    });

    await withCatalog(TUNNEL_GRANT(), () =>
      expect(withOneShotTunnel(connection, run)).rejects.toThrow(unenforced("libredb")),
    );

    expect(run).not.toHaveBeenCalled();
    expect(mockCreateSSHTunnel).not.toHaveBeenCalled();
  });

  test("withOneShotTunnel refuses a connection with no tunnel too, and never runs its callback", async () => {
    // The pass-through branch hands the callback the connection as it is, so a check placed only on
    // the tunnelled path would let the callback build and connect a provider for it.
    const run = mock(async () => "ran");

    await expect(withOneShotTunnel(makeConnection("libredb", { readOnly: true }), run)).rejects.toThrow(
      unenforced("libredb"),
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
    const connection = makeConnection("libredb");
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
    process.env.LIBREDB_ENABLED_PROVIDERS = "libredb";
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

  // The control of a tunnelled record with a type id, opened and cached, left this file with PostgreSQL's move: no
  // legacy engine left takes a tunnel (backlog PP398).
});

// ─── A tunnelled connection whose provider refuses to be built ───
//
// Both cached entry points dial the tunnel before they build the provider, so a refusal raised while the provider is
// built had to release the tunnel it was handed. Those cases left this file when PostgreSQL moved into its provider
// package: no legacy engine left takes a tunnel, and the legacy factory's paths are deleted in M18a (backlog PP398). The
// tunnel pool's close of a forward every caller released unopened is held in tests/unit/lib/ssh/tunnel-session-end.test.ts.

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
      const connection = standIn("timeout-change");
      const initial = await acquire(connection);
      // The stand-in's file is closed before the disconnect rejects, so the reopen below is not refused by its lock.
      const closeInitial = initial.disconnect.bind(initial);
      initial.disconnect = mock(async () => {
        await closeInitial();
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
      const connection = standIn("timeout-change");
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
      const connection = standIn("timeout-change-log", { password });
      const warn = spyOn(logger, "warn").mockImplementation(() => {});
      try {
        // Each stand-in file is closed before its disconnect rejects, so the reopen is not refused by the file's lock.
        const initial = await acquire(connection);
        const closeInitial = initial.disconnect.bind(initial);
        initial.disconnect = async () => {
          await closeInitial();
          throw echoing(password);
        };
        const changed = await acquire({ ...connection, queryTimeout: 120000 });
        const closeChanged = changed.disconnect.bind(changed);
        changed.disconnect = async () => {
          await closeChanged();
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
// The routes digest the record the request RESOLVED, which still names the far end, so a tunnelled scope must hand
// on the far end it reaches. The cases of a provider the caches build through the tunnel (both sides of the edit-plan
// comparison, two databases behind one bastion, one far end behind two bastions, the untunnelled control, the far end
// lost to JSON and the execution-profile path) left this file when PostgreSQL moved into its provider package: no
// legacy engine left takes a tunnel (backlog PP398), and tests/unit/lib/db/connection-fingerprint.test.ts holds the
// digest. The one-shot scope builds no provider, so it is held on the LibreDB stand-in's record crafted to take one.
// ============================================================================

describe("a tunnelled provider fingerprints the far end (X23)", () => {
  beforeEach(() => installServerCatalog(TUNNEL_GRANT()));
  afterEach(forgetServerCatalog);

  test("the one-shot scope carries it too", async () => {
    // `test-connection` and `schema-snapshot` build a provider outside both caches through here.
    const stored = makeConnection("libredb", {
      id: "x23-one-shot",
      host: "db.internal",
      port: 5432,
      database: "app",
      sshTunnel: {
        enabled: true,
        host: "bastion.internal",
        port: 22,
        username: "jump",
        authMethod: "password",
        password: crypto.randomUUID(),
      },
    });
    const seen = await withOneShotTunnel(stored, async (effective) => {
      expect(effective.host).toBe("127.0.0.1");
      return await connectionFingerprint(effective, []);
    });
    expect(seen).toBe(await connectionFingerprint(stored, []));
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
  // The cases of a provider built through the tunnel without its secret fields (by each entry point, and the caller's
  // record keeping them) left this file when PostgreSQL moved into its provider package: no legacy engine left takes a
  // tunnel (backlog PP398). The refusals of a record that is not plain data come before any build or dial, so they are
  // held on the LibreDB stand-in's record crafted to take a tunnel.
  beforeEach(() => installServerCatalog(TUNNEL_GRANT()));
  afterEach(forgetServerCatalog);

  const TUNNEL_MARKER_ONE = "not-a-real-tunnel-marker-7f3a";
  const TUNNEL_MARKER_TWO = "not-a-real-tunnel-marker-91c2";
  const TUNNEL_MARKER_THREE = "not-a-real-tunnel-marker-5d0e";

  /** A tunnelled record of the stand-in with a marker in each tunnel field the classification calls secret. */
  function record(id: string, overrides: Partial<DatabaseConnection> = {}): DatabaseConnection {
    return makeConnection("libredb", {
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
});

// Imported after the factory, which this file must evaluate first (the docblock above).
const { testConnection } = await import("@/lib/api/test-connection");
const { databaseErrorBody } = await import("@/lib/api/error-body");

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
    makeConnection("libredb", { id, host: "db.internal", port: 5432, sshTunnel: bastion });

  /** The lines `createDatabaseProvider` logs, one for every provider it builds. */
  const buildLines = (log: { readonly mock: { readonly calls: readonly (readonly unknown[])[] } }) =>
    log.mock.calls.filter(([line]) => String(line).startsWith("[DB] Creating"));

  /** The error a call rejects with, so a case can pin its class: `toThrow` with an instance compares only the message. */
  const refusalOf = (run: () => Promise<unknown>): Promise<unknown> =>
    run().then(
      () => undefined,
      (error: unknown) => error,
    );

  // No legacy engine left takes a tunnel, so the LibreDB stand-in's record is crafted to take one: the refusal is shown
  // to come before the tunnel, not to be the record's refusal of it.
  beforeEach(() => {
    installServerCatalog(TUNNEL_GRANT());
    setEgressFlag("yes");
  });

  afterEach(() => {
    setEgressFlag(original);
    forgetServerCatalog();
  });

  test("createDatabaseProvider refuses an invalid DB_HTTP_BLOCK_PRIVATE_HOSTS by name for an engine the guard does not cover, and builds nothing", async () => {
    const log = spyOn(console, "log").mockImplementation(() => {});
    try {
      const refusal = await refusalOf(() => createDatabaseProvider(makeConnection("libredb")));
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
      await createDatabaseProvider(makeConnection("libredb", { id: "egress-first" }));
      await createDatabaseProvider(makeConnection("libredb", { id: "egress-second" }));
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
      error = await createDatabaseProvider(makeConnection("libredb"), {}, build()).then(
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
    // The spy stands in for the build the legacy provider index loads, which the open reads off the module's exports;
    // it calls the real build, so it records the arguments and changes nothing else about the open.
    const libredb = await import("@/lib/db/providers/embedded/libredb");
    const realBuild = libredb.LIBREDB_LEGACY_PROVIDER;
    const constructed = spyOn(libredb, "LIBREDB_LEGACY_PROVIDER").mockImplementation((...args) => realBuild(...args));
    try {
      const bare = Object.assign(Object.create(null) as ProviderExecutionContext, { allowExternalFileAccess: true });
      await createDatabaseProvider(standIn("plain-literal"), {}, { readOnly: true });
      await createDatabaseProvider(standIn("plain-bare"), {}, bare);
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

  // The cases of the user and password a provider signs in with (a seed's editor provider under the record's own, its
  // profiled provider under the agent's, and a secret-only engine's under the agent's secret) and of a provider built
  // inside withOneShotTunnel left this file when PostgreSQL moved into its provider package: no legacy engine left
  // receives a user or a password or takes a tunnel (backlog PP398). The agent credential never reaching an editor
  // provider is engine-neutral, so it is held on the LibreDB stand-in.
  test("the editor provider of a record with an agent credential holds neither agent field", async () => {
    const agentPassword = crypto.randomUUID();
    const provider = await getOrCreateProvider(standIn("s6-editor", { agentUser: "agent_ro", agentPassword }));
    expectOnlyReceivedFields(provider);
    expect(markersReachableFrom(provider, [agentPassword])).toEqual([]);
  });

  test("a record that is not plain data is refused by every entry point, and nothing is cached", async () => {
    class Connection {
      id = "s6-class";
      name = "s6-class";
      type = "libredb" as const;
      host = "localhost";
      port = 5432;
      database = "testdb";
      user = "test";
      createdAt = new Date(0);
    }
    const record = new Connection() as unknown as DatabaseConnection;
    const refusals = await Promise.all(
      [
        () => getOrCreateProvider(record),
        () => acquireExecutionProfileProvider(record, "agent-read-only"),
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
      id = "s6-class-agent";
      name = "s6-class-agent";
      type = "libredb" as const;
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
        () => acquireExecutionProfileProvider(record, "agent-read-only"),
        () => acquireExecutionProfileProvider(record, "agent-operations"),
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
    const fields = { ...standIn("s6-class-cached"), createdAt: new Date(0) };
    const plain: DatabaseConnection = { ...fields };
    const writable = await getOrCreateProvider(plain);
    const profiled = await acquireExecutionProfileProvider(plain, "agent-read-only");
    const cached = findCachedEditorEntry(plain.id, await editorCacheKey(plain));
    expect(cached?.opened.form === "provider" && cached.opened.provider).toBe(writable);
    // The same fields, inherited from a prototype: the cache key reads them as the plain record's.
    const record = Object.create({ ...fields }) as DatabaseConnection;
    expect(await editorCacheKey(record)).toBe(await editorCacheKey(plain));
    const refusals = await Promise.all(
      [() => getOrCreateProvider(record), () => acquireExecutionProfileProvider(record, "agent-read-only")].map(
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
    id = "s6c-class";
    name = "s6c-class";
    type = "libredb" as const;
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
    /** The record a case installs for its check, where the stand-in's own record would refuse it earlier. */
    readonly catalog?: () => ReturnType<typeof craftedCatalog>;
  }
  /** One refusal per check the build runs, each named for what it refuses. */
  const REFUSALS: Readonly<Record<string, BuildRefusal>> = {
    "a type that names no provider": {
      connection: () => makeConnection("not-an-engine"),
      declarations: true,
      says: 'No provider for the connection type "not-an-engine"',
    },
    "a readOnly the engine cannot honour": {
      connection: () => makeConnection("libredb", { readOnly: true }),
      declarations: true,
      says: "readOnly: true is refused for libredb",
    },
    "an execution context that is not plain data": {
      connection: () => makeConnection("libredb"),
      execution: () => Object.create({ allowExternalFileAccess: false }) as ProviderExecutionContext,
      declarations: true,
      says: "The execution context must be a plain object",
    },
    "an owner without ownerPoolMax": {
      connection: () => makeConnection("libredb"),
      execution: () => ({ owner: "s6c-subject" }) as ProviderExecutionContext,
      declarations: true,
      says: "ownerPoolMax must be a whole number",
    },
    "a tunnel that is on and was not opened": {
      connection: () =>
        makeConnection("libredb", {
          sshTunnel: { enabled: true, host: "bastion.internal", port: 22, username: "jump", authMethod: "password" },
        }),
      declarations: false,
      says: "no tunnel was opened for it",
      catalog: TUNNEL_GRANT,
    },
    "a record that is not plain data": {
      connection: () => new ClassConnection() as unknown as DatabaseConnection,
      declarations: true,
      says: "A connection must be a plain object",
    },
  };
  // A provider constructor's refusal left this table with PostgreSQL's move: no legacy provider left refuses in its
  // constructor (LibreDB validates its file at connect), and the legacy factory's paths are deleted in M18a (backlog
  // PP398). A type LIBREDB_ENABLED_PROVIDERS leaves out left it with DuckDB's move: LibreDB is the one legacy engine the
  // factory builds, so no list leaves out another; tests/unit/lib/db/enabled-providers.test.ts holds the refusal.

  test.each(Object.keys(REFUSALS))("%s answers not-sent through createDatabaseProvider", async (name) => {
    const refusal = REFUSALS[name];
    const build = () =>
      createDatabaseProvider(refusal.connection(), {}, refusal.execution?.() ?? {}).catch((e: unknown) => e);
    const error: unknown = await (refusal.catalog === undefined ? build() : withCatalog(refusal.catalog(), build));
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
});

const { withEngineRecord } = await import("../helpers/package-catalog");

describe("a field its engine refuses is refused by core on every connect path (FND-2 slice 6c)", () => {
  // The rule reads the installed record's refusals, so the file's LibreDB stand-in holds it under a crafted record
  // that refuses `user` with a sentence of its own; the connect is spied, so no file is opened.
  const CRAFTED_REFUSAL = "Acme refuses a user name here: clear the connection's user. Nothing was sent.";
  const ENTRIES = [
    {
      type: "libredb",
      field: "user",
      prototype: LibreDBProvider.prototype,
      catalog: withEngineRecord(craftedCatalog({}), "libredb", (engine) => ({
        ...engine,
        connection: Object.freeze({ ...engine.connection, refused: Object.freeze({ user: CRAFTED_REFUSAL }) }),
      })),
      sentence: CRAFTED_REFUSAL,
      record: (value: string) => standIn("libredb-s6c", { user: value }),
    },
  ] as const;

  test.each(ENTRIES.map((entry) => [`${entry.type} ${entry.field}`, entry] as const))(
    "%s is refused by name on createDatabaseProvider, getOrCreateProvider, acquireExecutionProfileProvider and testConnection, and nothing is cached or connected",
    async (_name, entry) => {
      const sentence = entry.sentence;
      const connect = spyOn(entry.prototype, "connect").mockImplementation(async () => {});
      const log = spyOn(console, "log").mockImplementation(() => {});
      try {
        const value = `refused-${crypto.randomUUID()}`;
        const record = entry.record(value);
        await withCatalog(entry.catalog, async () => {
          expect(
            (legacyProviderEngine(record.type).connection.refused as Readonly<Record<string, string>>)[entry.field],
          ).toBe(sentence);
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
        });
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
      await withCatalog(entry.catalog, async () => {
        const declarations = await readProviderDeclarations(record);
        const expected = await readProviderDeclarations(without as unknown as DatabaseConnection);
        expect(declarations).toEqual(expected);
      });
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
  // The cases of a metadata session beside the editor's (its own session and pool, an owner's, one open per key, every
  // removal, the idle sweep, the caches' close, the tunnel it reaches the connection through and a query timeout
  // change) left this file when PostgreSQL moved into its provider package: every legacy engine left serves one
  // session (its record's `servesOneSession` grant), the legacy factory's paths are deleted in M18a (backlog PP398),
  // and a package engine's metadata session is held in tests/isolated/factory-package-engines.test.ts.
  /** The first argument of every call `spy` saw, which is the line each log call writes. */
  const lines = (spy: ReturnType<typeof spyOn>): string[] => spy.mock.calls.map((call: unknown[]) => String(call[0]));
  /** The provider builds `log` saw, by the line `createDatabaseProvider` writes for each. */
  const builds = (log: ReturnType<typeof spyOn>): string[] =>
    lines(log).filter((line) => line.startsWith("[DB] Creating"));

  test("a connection that serves one session answers the editor's own provider and builds no other", async () => {
    const dir = mkdtempSync(join(tmpdir(), "libredb-factory-metadata-one-"));
    const log = spyOn(console, "log").mockImplementation(() => {});
    try {
      const cases: [string, DatabaseConnection, EditorExecutionContext][] = [
        ["a LibreDB file", makeConnection("libredb", { id: "one-libredb", database: join(dir, "one.libredb") }), {}],
      ];
      for (const [label, conn, execution] of cases) {
        log.mockClear();
        // The tree asks first: it opens the editor's provider, and the editor is then handed that same provider.
        // oxlint-disable-next-line no-await-in-loop -- one connection at a time, so each build count is its own.
        const tree = await getOrCreateMetadataProvider(conn, {}, execution);
        // oxlint-disable-next-line no-await-in-loop -- the editor's call after the tree's, on the same connection.
        const editor = await getOrCreateProvider(conn, {}, execution);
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
    const conn = standIn("metadata-refusals");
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
          getOrCreateProvider(record, {}, execution).catch((error: unknown) => error),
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
});
