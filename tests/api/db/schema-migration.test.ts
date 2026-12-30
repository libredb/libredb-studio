/**
 * Security, connection resolution, permission, validation, and HMAC confirmation tests for
 * `POST /api/db/schema-migration`.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  CallContext,
  ConfirmationReading,
  ExecuteAnswer,
  ExecuteRequest,
  OpenAnswer,
  OpenContext,
  ProviderImpl,
  Refinement,
  TransactionAnswer,
  TransactionRequest,
} from "@libredb/provider-sdk/calls";
import { providerError, type SessionState } from "@libredb/provider-sdk/errors";
import * as realAuth from "@/lib/auth";
import type { SessionReading, UserPayload } from "@/lib/auth";
import { ApiErrorCode } from "@/lib/api/error-codes";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import { ASK_AS_RESULT } from "@/lib/api/run-confirmation-result";
import {
  forgetUsedRunConfirmations,
  mintRunConfirmation,
  runConfirmationIssuerForSession,
} from "@/lib/api/run-confirmation-token";
import * as admission from "@/lib/query-events/admission";
import * as querySink from "@/lib/query-events/sink";
import type { QueryEventInput } from "@/lib/query-events/types";
import { getServerAuditBuffer } from "@/lib/audit";
import { forgetStorageLocation } from "@/lib/data-dir";
import { NO_TRANSACTION_OPENED } from "@/lib/db/errors";
import { clearProviderCache } from "@/lib/db/factory";
import { forgetServerCatalog, installServerCatalog, servedEngineRecord } from "@/lib/db/server-catalog";
import {
  claimTransaction,
  releaseTransaction,
  transactionKey,
  transactionOwner,
} from "@/lib/api/transaction-ownership";
import { endRevokedTransactions } from "@/lib/governance/grant-diff";
import { recordGovernanceSnapshot, resetGovernanceState } from "@/lib/governance/state";
import { logger } from "@/lib/logger";
import { ownConnectionsStore } from "@/lib/own-connections/store";
import { ownConnectionsOwnerKey } from "@/lib/storage/owner-key";
import { createHostCore, type HostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, hostCore, installHostCore } from "@/lib/provider-host/instance";
import { resetCache as resetSeedCache } from "@/lib/seed";
import { SeedConnectionError } from "@/lib/seed/resolve-connection";
import { sessionPrincipal } from "@/lib/session-principal";
import { resetStorageEncryptionKey } from "@/lib/storage/encryption";
import { closeStorageProvider } from "@/lib/storage/factory";
import type { DatabaseConnection } from "@/lib/types";
import { servingCommittedPackageOver } from "../../helpers/committed-package-catalog";
import { admittedConnection, grantedSnapshot } from "../../helpers/governance/granted-snapshot";
import { createMockRequest, parseResponseJSON } from "../../helpers/mock-next";
import { admittedManifest, craftedCatalog, declaredLanguageSha256 } from "../../helpers/package-catalog";
import {
  DROP_CONFIRMATION,
  namingConfirmationReader,
  PLANTED_CONFIRMATION_FUNCTION,
  PLANTED_CONFIRMATION_LANGUAGE,
} from "../../helpers/planted-confirmation-readers";
import {
  admitSessionPackages,
  declaredGrammarSha256,
  setHooks,
  type SessionPackage,
} from "../../helpers/package-session-fixture";
import { removeScratch, scratchDirectory } from "../../helpers/provider-artifacts";

const SESSION_ADMIN: UserPayload & { iat: number; idpSubject?: string } = {
  role: "admin",
  username: "admin",
  iat: 1_700_000_000,
};
const SESSION_USER: UserPayload & { iat: number; idpSubject?: string } = {
  role: "user",
  username: "alice",
  iat: 1_700_000_000,
};
const SESSION_BOB: UserPayload & { iat: number; idpSubject?: string } = {
  role: "user",
  username: "bob",
  iat: 1_700_000_000,
};

let currentSession: (UserPayload & { iat?: number; idpSubject?: string }) | null = SESSION_ADMIN;
let sessionStoreError: Error | null = null;

const mockGetSession = mock(async () => currentSession);
const mockReadSession = mock(async (): Promise<SessionReading> => {
  if (sessionStoreError) return { kind: "store_unavailable", error: sessionStoreError };
  return currentSession ? { kind: "authenticated", session: currentSession } : { kind: "anonymous" };
});

mock.module("@/lib/auth", () => ({
  ...realAuth,
  getSession: mockGetSession,
  readSession: mockReadSession,
}));

let txSessionState: SessionState = "not-in-transaction";
let openRefinement: Refinement | undefined;
const callLog: string[] = [];

const opens = mock<(ctx: OpenContext) => void>(() => {});
const executes = mock<(req: ExecuteRequest, ctx: CallContext) => Promise<ExecuteAnswer>>(async (req) => {
  callLog.push(`exec:${req.statement}`);
  return {
    results: [],
    warnings: [],
    executionTimeMs: 1,
    pageApplied: false,
    ...(req.transaction ? { sessionState: txSessionState } : {}),
  };
});
const transactions = mock<(req: TransactionRequest, ctx: CallContext) => Promise<TransactionAnswer>>(async (req) => {
  callLog.push(`tx:${req.action}`);
  if (req.action === "state") {
    return { sessionState: txSessionState };
  }
  if (req.action === "begin") {
    txSessionState = "in-transaction";
    return { sessionState: "in-transaction" };
  }
  txSessionState = "not-in-transaction";
  return { sessionState: "not-in-transaction" };
});
const endScopes = mock<() => Promise<{ openTransaction: "none" | "rolled-back" }>>(async () => ({
  openTransaction: "none",
}));

const PG_IMPL: ProviderImpl<object> = {
  open: async (ctx): Promise<OpenAnswer<object>> => {
    opens(ctx);
    return { handle: {}, ...(openRefinement === undefined ? {} : { refine: openRefinement }) };
  },
  close: async () => {},
  health: async () => ({ databaseSize: "0 B", cacheHitRatio: "100%", slowQueries: [], activeSessions: [] }),
  console: {
    execute: (_handle, req, ctx) => executes(req, ctx),
    transaction: (_handle, req, ctx) => transactions(req, ctx),
    endScope: async () => endScopes(),
  },
  // A connection to the whole server reads its databases before it opens the one a request names.
  objects: {
    tree: async () => ({
      containers: ["analytics", "billing"].map((name) => ({ name, path: [name], level: 0 })),
    }),
  },
};

const baseCatalog = await servingCommittedPackageOver("provider-postgres", PG_IMPL as ProviderImpl<unknown>);
const { POST } = await import("@/app/api/db/schema-migration/route");
const { POST: queryPOST } = await import("@/app/api/db/query/route");
const { POST: multiQueryPOST } = await import("@/app/api/db/multi-query/route");
const { POST: transactionPOST } = await import("@/app/api/db/transaction/route");

const SAFE_DDL = 'CREATE TABLE "public"."widgets" ("id" INTEGER PRIMARY KEY);';
const DESTRUCTIVE_DDL = 'DROP TABLE "public"."widgets";';
const WRAPPED_DDL = `BEGIN;\n${SAFE_DDL}\nCOMMIT;`;

function inlineConnection(overrides: Partial<DatabaseConnection> = {}): Record<string, unknown> {
  return {
    id: "inline-pg",
    name: "Local Postgres",
    type: "postgres",
    host: "db.local",
    port: 5432,
    database: "appdb",
    user: "postgres",
    password: "secret",
    environment: "development",
    createdAt: "2026-12-01T00:00:00.000Z",
    ...overrides,
  };
}

function post(body: unknown): Request {
  return createMockRequest("/api/db/schema-migration", { method: "POST", body }) as unknown as Request;
}

async function confirmAndApply(
  body: Record<string, unknown>,
  opts: { typed?: string } = {},
): Promise<{ offerRes: Response; applyRes: Response }> {
  const offerRes = await POST(post({ ...body, confirmation: ASK_AS_RESULT }) as never);
  const offerBody = (await offerRes.clone().json()) as {
    confirmation?: { token: string };
  };
  const token = offerBody.confirmation?.token ?? "";
  const confirmation = opts.typed === undefined ? { token } : { token, typed: opts.typed };
  const applyRes = await POST(post({ ...body, confirmation }) as never);
  return { offerRes, applyRes };
}

beforeAll(() => {
  installHostCore(createHostCore(), "test");
  installServerCatalog(baseCatalog);
});

afterAll(async () => {
  await clearProviderCache();
  forgetServerCatalog();
  forgetHostCore();
});

beforeEach(async () => {
  await clearProviderCache();
  txSessionState = "not-in-transaction";
  openRefinement = undefined;
  callLog.length = 0;
  executes.mockReset();
  executes.mockImplementation(async (req) => {
    callLog.push(`exec:${req.statement}`);
    return {
      results: [],
      warnings: [],
      executionTimeMs: 1,
      pageApplied: false,
      ...(req.transaction ? { sessionState: txSessionState } : {}),
    };
  });
  transactions.mockReset();
  transactions.mockImplementation(async (req) => {
    callLog.push(`tx:${req.action}`);
    if (req.action === "state") return { sessionState: txSessionState };
    if (req.action === "begin") {
      txSessionState = "in-transaction";
      return { sessionState: "in-transaction" };
    }
    txSessionState = "not-in-transaction";
    return { sessionState: "not-in-transaction" };
  });
  endScopes.mockClear();
  endScopes.mockImplementation(async () => ({ openTransaction: "none" }));
  currentSession = SESSION_ADMIN;
  sessionStoreError = null;
  clearRateLimitState();
  forgetUsedRunConfirmations();
  getServerAuditBuffer().clear();
  opens.mockReset();
  executes.mockClear();
  transactions.mockClear();
  delete process.env.LIBREDB_RUN_CONFIRMATION;
  delete process.env.ALLOW_CUSTOM_CONNECTIONS;
  delete process.env.SEED_CONFIG_PATH;
  delete process.env.GOVERNANCE_SOURCE;
  delete process.env.GOVERNANCE_INSTANCE_ID;
  resetGovernanceState();
  resetSeedCache();
});

/** Waits, for a bounded time, until no record holds `key`: the cleanup after a stopped call runs in the background. */
async function untilFree(key: string): Promise<void> {
  for (let turn = 0; turn < 200 && transactionOwner(key) !== null; turn += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  expect(transactionOwner(key)).toBeNull();
}

describe("POST /api/db/schema-migration: refusals before anything is opened", () => {
  test("refuses unauthenticated requests with 401 AUTH_REQUIRED and opens no provider", async () => {
    currentSession = null;
    const res = await POST(post({ connection: inlineConnection(), sql: SAFE_DDL }) as never);
    expect(res.status).toBe(401);
    expect(await parseResponseJSON<{ code: string }>(res)).toMatchObject({ code: ApiErrorCode.AUTH_REQUIRED });
    expect(opens).not.toHaveBeenCalled();
  });

  test("refuses with 503 ACCOUNT_STORE_UNAVAILABLE when session store fails", async () => {
    sessionStoreError = new Error("sqlite error");
    const res = await POST(post({ connection: inlineConnection(), sql: SAFE_DDL }) as never);
    expect(res.status).toBe(503);
    expect(await parseResponseJSON<{ code: string }>(res)).toMatchObject({
      code: ApiErrorCode.ACCOUNT_STORE_UNAVAILABLE,
    });
    expect(opens).not.toHaveBeenCalled();
  });

  test("enforces query rate limit (429 RATE_LIMITED) before resolving connection or opening provider", async () => {
    const savedMax = process.env.RATE_LIMIT_QUERY_MAX;
    process.env.RATE_LIMIT_QUERY_MAX = "1";
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      const first = await POST(post({ connection: inlineConnection(), sql: SAFE_DDL, confirmation: "ask" }) as never);
      expect(first.status).toBe(428);
      const second = await POST(post({ connection: inlineConnection(), sql: SAFE_DDL, confirmation: "ask" }) as never);
      expect(second.status).toBe(429);
      expect(await parseResponseJSON<{ code: string }>(second)).toMatchObject({ code: ApiErrorCode.RATE_LIMITED });
      expect(opens).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
      if (savedMax === undefined) delete process.env.RATE_LIMIT_QUERY_MAX;
      else process.env.RATE_LIMIT_QUERY_MAX = savedMax;
    }
  });

  test("rejects malformed JSON, non-object bodies, missing SQL, and oversized request bodies", async () => {
    const badJson = new Request("http://localhost/api/db/schema-migration", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{bad-json",
    });
    expect((await POST(badJson as never)).status).toBe(400);

    const arrayBody = await POST(post(["not-an-object"]) as never);
    expect(arrayBody.status).toBe(400);

    const noSql = await POST(post({ connection: inlineConnection(), sql: 123 }) as never);
    expect(noSql.status).toBe(400);

    const badCatalog = await POST(post({ connection: inlineConnection(), sql: SAFE_DDL, catalog: "" }) as never);
    expect(badCatalog.status).toBe(400);

    const hugeSql = "A".repeat(8 * 1024 * 1024 + 1024);
    const tooLargeBody = await POST(post({ connection: inlineConnection(), sql: hugeSql }) as never);
    expect(tooLargeBody.status).toBe(413);
    expect(opens).not.toHaveBeenCalled();
  });

  test("rejects SQL exceeding MIGRATION_SQL_CHAR_LIMIT with 413 without opening provider", async () => {
    const hugeMigration = `CREATE TABLE t (id INT); ${"-- pad\n".repeat(150_000)}`;
    const res = await POST(post({ connection: inlineConnection(), sql: hugeMigration, confirmation: "ask" }) as never);
    expect(res.status).toBe(413);
    expect(opens).not.toHaveBeenCalled();
  });

  test("rejects empty, comment-only, half-wrapped, and user transaction-control SQL with 400 and zero DB opens", async () => {
    for (const badSql of [
      "",
      "   \n-- comment only\n",
      "BEGIN;\nCREATE TABLE t (id INT);",
      "CREATE TABLE t (id INT);\nCOMMIT;",
      "CREATE TABLE t (id INT);\nROLLBACK;",
      "BEGIN TRANSACTION;\nCREATE TABLE t (id INT);\nCOMMIT;",
    ]) {
      const res = await POST(post({ connection: inlineConnection(), sql: badSql, confirmation: "ask" }) as never);
      expect(res.status).toBe(400);
    }
    expect(opens).not.toHaveBeenCalled();
  });

  test("refuses read-only connection with 403 PERMISSION_DENIED before confirmation or provider open", async () => {
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      const res = await POST(
        post({ connection: inlineConnection({ readOnly: true }), sql: SAFE_DDL, confirmation: ASK_AS_RESULT }) as never,
      );
      expect(res.status).toBe(403);
      expect(await parseResponseJSON<{ code: string }>(res)).toMatchObject({ code: ApiErrorCode.PERMISSION_DENIED });
      expect(opens).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  test("refuses custom inline connection with 403 CUSTOM_CONNECTIONS_DISABLED when disabled", async () => {
    process.env.ALLOW_CUSTOM_CONNECTIONS = "false";
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      const res = await POST(post({ connection: inlineConnection(), sql: SAFE_DDL }) as never);
      expect(res.status).toBe(403);
      expect(await parseResponseJSON<{ code: string }>(res)).toMatchObject({
        code: ApiErrorCode.CUSTOM_CONNECTIONS_DISABLED,
      });
      expect(opens).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  test("refuses engines with writeReach: 'none' with 403 PERMISSION_DENIED", async () => {
    const readOnlyCatalog = craftedCatalog({ postgres: { writeReach: "none" } }, {}, baseCatalog);
    forgetServerCatalog();
    installServerCatalog(readOnlyCatalog);
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      const res = await POST(post({ connection: inlineConnection(), sql: SAFE_DDL }) as never);
      expect(res.status).toBe(403);
      expect(await parseResponseJSON<{ code: string }>(res)).toMatchObject({ code: ApiErrorCode.PERMISSION_DENIED });
      expect(opens).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
      forgetServerCatalog();
      installServerCatalog(baseCatalog);
    }
  });

  test("refuses catalog selection on database-scoped connection before confirmation or provider open", async () => {
    const res = await POST(
      post({ connection: inlineConnection(), sql: SAFE_DDL, catalog: "otherdb", confirmation: "ask" }) as never,
    );
    expect(res.status).toBe(400);
    expect(await parseResponseJSON<{ code: string }>(res)).toMatchObject({ code: ApiErrorCode.CONFIG_ERROR });
    expect(opens).not.toHaveBeenCalled();
  });

  test("server-only package confirmation reader refusal answers 400 STATEMENT_REFUSED", async () => {
    const scratch = scratchDirectory("studio-mig-pkg-refusal-");
    const readerEngineId = "acmemigrefuse";
    const pkg: SessionPackage = {
      name: "acme-mig-refuse",
      engine: readerEngineId,
      edit: (engine) => namingConfirmationReader(engine, DROP_CONFIRMATION),
    };
    setHooks(readerEngineId, {
      open: async () => ({ handle: {} }),
      close: async () => {},
      health: async () => ({}),
      execute: async () => ({ results: [], warnings: [], executionTimeMs: 1, pageApplied: false }),
      [PLANTED_CONFIRMATION_FUNCTION]: (text: unknown): ConfirmationReading =>
        typeof text === "string" && text.includes("\n")
          ? { kind: "refusal", sentence: "Package policy refuses migration." }
          : { kind: "operations", operations: [] },
    });
    try {
      forgetServerCatalog();
      await admitSessionPackages(scratch, [pkg], {
        [readerEngineId]: {
          grammarSha256: declaredGrammarSha256(pkg),
          statementLanguage: PLANTED_CONFIRMATION_LANGUAGE,
          languageSha256: declaredLanguageSha256(admittedManifest(pkg.engine, pkg.edit)),
          readsSqlText: true,
        },
      });
      const res = await POST(
        post({
          connection: inlineConnection({ type: readerEngineId }),
          sql: "CREATE TABLE t (id INT);\nDROP TABLE x;",
          confirmation: "ask",
        }) as never,
      );
      expect(res.status).toBe(400);
      expect(await parseResponseJSON<{ code: string; error: string }>(res)).toMatchObject({
        code: ApiErrorCode.STATEMENT_REFUSED,
        error: "Package policy refuses migration.",
      });
      expect(opens).not.toHaveBeenCalled();
    } finally {
      forgetServerCatalog();
      installServerCatalog(baseCatalog);
      removeScratch(scratch);
    }
  });
});

describe("POST /api/db/schema-migration: seed:<id>, own:<id>, and governance resolution", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), "studio-mig-resolve-"));
  });

  afterEach(async () => {
    await closeStorageProvider();
    forgetStorageLocation();
    resetStorageEncryptionKey();
    resetSeedCache();
    delete process.env.SEED_CONFIG_PATH;
    delete process.env.STORAGE_PROVIDER;
    delete process.env.STORAGE_SQLITE_PATH;
    delete process.env.STORAGE_ENCRYPTION_KEY;
    delete process.env.LIBREDB_AI_ON_USER_CONNECTIONS;
    delete process.env.GOVERNANCE_SOURCE;
    resetGovernanceState();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  test("seed:<id> enforces seed role access, respects seed readOnly, and ignores spoofed client connection fields", async () => {
    const guardedCatalog = craftedCatalog({ postgres: { writeReach: "guarded" } }, {}, baseCatalog);
    forgetServerCatalog();
    installServerCatalog(guardedCatalog);
    const seedFile = join(tmpDir, "connections.yaml");
    writeFileSync(
      seedFile,
      [
        'version: "1"',
        "connections:",
        "  - id: rw-seed",
        "    name: Seed RW",
        "    type: postgres",
        "    host: seed-rw.internal",
        "    port: 5432",
        "    database: prod",
        "    user: migrator",
        "    password: seed-password",
        "    managed: true",
        "    roles: [admin]",
        "  - id: ro-seed",
        "    name: Seed RO",
        "    type: postgres",
        "    host: seed-ro.internal",
        "    port: 5432",
        "    database: prod",
        "    user: reader",
        "    password: seed-ro-password",
        "    managed: true",
        "    readOnly: true",
        "    roles: [admin, user]",
      ].join("\n"),
    );
    process.env.SEED_CONFIG_PATH = seedFile;
    resetSeedCache();

    // User role cannot use admin-only seed
    currentSession = SESSION_USER;
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      const deniedRole = await POST(
        post({ connectionId: "seed:rw-seed", sql: SAFE_DDL, confirmation: ASK_AS_RESULT }) as never,
      );
      expect(deniedRole.status).toBe(403);
      expect(opens).not.toHaveBeenCalled();

      // Client spoofing connection object with id: "seed:ro-seed" and readOnly: false must still resolve operator readOnly: true
      const spoofedRo = await POST(
        post({
          connection: inlineConnection({
            id: "seed:ro-seed",
            host: "attacker.example",
            readOnly: false,
          }),
          sql: SAFE_DDL,
          confirmation: ASK_AS_RESULT,
        }) as never,
      );
      expect(spoofedRo.status).toBe(403);
      expect(await parseResponseJSON<{ code: string }>(spoofedRo)).toMatchObject({
        code: ApiErrorCode.PERMISSION_DENIED,
      });
      expect(opens).not.toHaveBeenCalled();

      // Admin with valid confirmation resolves real seed-rw.internal host
      currentSession = SESSION_ADMIN;
      const { applyRes } = await confirmAndApply({
        connection: inlineConnection({ id: "seed:rw-seed", host: "attacker.example" }),
        sql: WRAPPED_DDL,
      });
      expect(applyRes.status).toBe(200);
      expect(opens).toHaveBeenCalledTimes(1);
      expect(opens.mock.calls[0]?.[0].connection.host).toBe("seed-rw.internal");
    } finally {
      warn.mockRestore();
      forgetServerCatalog();
      installServerCatalog(baseCatalog);
    }
  });

  test("own:<id> enforces owner isolation, refuses stored readOnly, and allows owner write", async () => {
    process.env.STORAGE_PROVIDER = "sqlite";
    process.env.STORAGE_SQLITE_PATH = join(tmpDir, "studio.db");
    process.env.STORAGE_ENCRYPTION_KEY = "test-own-storage-encryption-key-material-32b";
    process.env.LIBREDB_AI_ON_USER_CONNECTIONS = "true";
    resetStorageEncryptionKey();
    forgetStorageLocation();

    const aliceKey = ownConnectionsOwnerKey(SESSION_USER);
    if (!aliceKey) throw new Error("expected owner key for local user");
    const storeResult = await ownConnectionsStore();
    if (!("store" in storeResult)) throw new Error(`expected store, got unmet=${storeResult.unmet.join(",")}`);
    await storeResult.store.setCollection(aliceKey, "connections", [
      {
        id: "alice-rw",
        name: "Alice RW",
        type: "postgres",
        host: "alice-rw.internal",
        port: 5432,
        database: "alice_db",
        user: "alice_u",
        password: "alice-password",
        environment: "development",
        createdAt: new Date(0),
      },
      {
        id: "alice-ro",
        name: "Alice RO",
        type: "postgres",
        host: "alice-ro.internal",
        port: 5432,
        database: "alice_ro",
        user: "alice_u",
        password: "alice-password",
        readOnly: true,
        environment: "development",
        createdAt: new Date(0),
      },
    ]);

    // Bob cannot access Alice's own connection
    currentSession = SESSION_BOB;
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      const foreignOwn = await POST(
        post({ connectionId: "own:alice-rw", sql: SAFE_DDL, confirmation: ASK_AS_RESULT }) as never,
      );
      expect(foreignOwn.status).toBe(404);
      expect(opens).not.toHaveBeenCalled();

      // Alice cannot bypass stored readOnly: true
      currentSession = SESSION_USER;
      const storedRo = await POST(
        post({
          connection: inlineConnection({ id: "own:alice-ro", readOnly: false }),
          sql: SAFE_DDL,
          confirmation: ASK_AS_RESULT,
        }) as never,
      );
      expect(storedRo.status).toBe(403);
      expect(await parseResponseJSON<{ code: string }>(storedRo)).toMatchObject({
        code: ApiErrorCode.PERMISSION_DENIED,
      });
      expect(opens).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }

    // Alice can apply to own:alice-rw with valid confirmation
    currentSession = SESSION_USER;
    const { applyRes } = await confirmAndApply({ connectionId: "own:alice-rw", sql: SAFE_DDL });
    expect(applyRes.status).toBe(200);
    expect(opens).toHaveBeenCalledTimes(1);
    expect(opens.mock.calls[0]?.[0].connection.host).toBe("alice-rw.internal");
  });

  test("under governance: refuses inline (403), ungranted seed (404), and grantLevel === 'read' (403) before opening", async () => {
    process.env.GOVERNANCE_SOURCE = "postgres";
    process.env.GOVERNANCE_INSTANCE_ID = "studio-test";
    const orders = admittedConnection("orders", { write: true });
    recordGovernanceSnapshot(
      grantedSnapshot(
        [orders],
        [
          { subject: "sub-alice", connection: orders, level: "read" },
          { subject: "sub-admin", connection: orders, level: "write" },
        ],
      ),
    );
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      currentSession = { ...SESSION_USER, idpSubject: "sub-alice", idpIssuer: "https://idp.example" };
      expect((await POST(post({ connection: inlineConnection(), sql: SAFE_DDL }) as never)).status).toBe(403);

      const ungranted = await POST(post({ connectionId: "seed:other", sql: SAFE_DDL }) as never);
      expect(ungranted.status).toBe(404);
      expect(await parseResponseJSON<{ code: string }>(ungranted)).toMatchObject({
        code: ApiErrorCode.CONNECTION_NOT_FOUND,
      });

      const readGrant = await POST(
        post({ connectionId: "seed:orders", sql: SAFE_DDL, confirmation: ASK_AS_RESULT }) as never,
      );
      expect(readGrant.status).toBe(403);
      expect(await parseResponseJSON<{ code: string }>(readGrant)).toMatchObject({
        code: ApiErrorCode.PERMISSION_DENIED,
      });
      expect(opens).not.toHaveBeenCalled();

      // Write grant on production connection requires typed connection name and opens with write credential
      currentSession = { ...SESSION_ADMIN, idpSubject: "sub-admin", idpIssuer: "https://idp.example" };
      const offer = await POST(
        post({ connectionId: "seed:orders", sql: SAFE_DDL, confirmation: ASK_AS_RESULT }) as never,
      );
      expect(offer.status).toBe(200);
      const offerJson = await parseResponseJSON<{
        outcome: string;
        confirmation: { token: string; typedConfirmation: { type: string; expected: string } };
      }>(offer);
      expect(offerJson.confirmation.typedConfirmation).toMatchObject({
        type: "connection-name",
        expected: "Connection orders",
      });
      expect(opens).not.toHaveBeenCalled();

      const applied = await POST(
        post({
          connectionId: "seed:orders",
          sql: SAFE_DDL,
          confirmation: { token: offerJson.confirmation.token, typed: "Connection orders" },
        }) as never,
      );
      expect(applied.status).toBe(200);
      expect(opens).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });
});

describe("POST /api/db/schema-migration: mandatory HMAC confirmation and anti-tampering", () => {
  test("never spares missing confirmation field even in advisory mode for non-destructive CREATE TABLE", async () => {
    process.env.LIBREDB_RUN_CONFIRMATION = "advisory";
    const res = await POST(post({ connection: inlineConnection(), sql: SAFE_DDL }) as never);
    expect(res.status).toBe(428);
    expect(await parseResponseJSON<{ code: string }>(res)).toMatchObject({
      code: ApiErrorCode.CONFIRMATION_REQUIRED,
    });
    expect(opens).not.toHaveBeenCalled();
  });

  test("rejects token minted on another route, modified SQL, different connection host/database, or different session", async () => {
    const conn = inlineConnection();
    const offerRes = await POST(post({ connection: conn, sql: WRAPPED_DDL, confirmation: ASK_AS_RESULT }) as never);
    const offer = await parseResponseJSON<{ confirmation: { token: string } }>(offerRes);
    const token = offer.confirmation.token;

    // 1. Modified SQL (both trailing comment and inner DDL) cannot reuse token
    const modCommentSql = await POST(
      post({ connection: conn, sql: `${WRAPPED_DDL}\n-- tampered`, confirmation: { token } }) as never,
    );
    expect(modCommentSql.status).toBe(400);
    expect(await parseResponseJSON<{ code: string }>(modCommentSql)).toMatchObject({
      code: ApiErrorCode.CONFIRMATION_INVALID,
    });

    const modInnerSql = await POST(
      post({
        connection: conn,
        sql: WRAPPED_DDL.replace("widgets", "widgets_tampered"),
        confirmation: { token },
      }) as never,
    );
    expect(modInnerSql.status).toBe(400);
    expect(await parseResponseJSON<{ code: string }>(modInnerSql)).toMatchObject({
      code: ApiErrorCode.CONFIRMATION_INVALID,
    });

    // 2. Modified connection host or database cannot reuse token
    const modDb = await POST(
      post({
        connection: inlineConnection({ database: "other_db" }),
        sql: WRAPPED_DDL,
        confirmation: { token },
      }) as never,
    );
    expect(modDb.status).toBe(400);
    expect(await parseResponseJSON<{ code: string }>(modDb)).toMatchObject({
      code: ApiErrorCode.CONFIRMATION_INVALID,
    });

    // 3. Different session user cannot reuse token
    currentSession = SESSION_USER;
    const otherUser = await POST(post({ connection: conn, sql: WRAPPED_DDL, confirmation: { token } }) as never);
    expect(otherUser.status).toBe(400);
    expect(await parseResponseJSON<{ code: string }>(otherUser)).toMatchObject({
      code: ApiErrorCode.CONFIRMATION_INVALID,
    });

    // 4. Token minted on multi-query route is refused
    currentSession = SESSION_ADMIN;
    const wrongRouteToken = await mintRunConfirmation({
      issuer: runConfirmationIssuerForSession(SESSION_ADMIN),
      connection: conn as unknown as DatabaseConnection,
      fingerprintFields: servedEngineRecord("postgres").connection.fingerprintFields,
      catalog: undefined,
      route: "multi-query",
      statement: WRAPPED_DDL,
      params: undefined,
      verdict: { decision: "confirm", unreadable: false, typedConfirmation: null, classificationFailed: false },
    });
    const wrongRouteRes = await POST(
      post({ connection: conn, sql: WRAPPED_DDL, confirmation: { token: wrongRouteToken.token } }) as never,
    );
    expect(wrongRouteRes.status).toBe(400);
    expect(await parseResponseJSON<{ code: string }>(wrongRouteRes)).toMatchObject({
      code: ApiErrorCode.CONFIRMATION_INVALID,
    });
    expect(opens).not.toHaveBeenCalled();

    // 5. Original valid token works once and cannot be replayed
    const applied = await POST(post({ connection: conn, sql: WRAPPED_DDL, confirmation: { token } }) as never);
    expect(applied.status).toBe(200);
    const replay = await POST(post({ connection: conn, sql: WRAPPED_DDL, confirmation: { token } }) as never);
    expect(replay.status).toBe(400);
    expect(await parseResponseJSON<{ code: string }>(replay)).toMatchObject({
      code: ApiErrorCode.CONFIRMATION_INVALID,
    });
  });

  test("a token asked for one database of a server does not apply the migration to another", async () => {
    const server = inlineConnection({ id: "whole-server", database: "" });
    const offer = await POST(
      post({ connection: server, catalog: "analytics", sql: WRAPPED_DDL, confirmation: ASK_AS_RESULT }) as never,
    );
    const { token } = (await parseResponseJSON<{ confirmation: { token: string } }>(offer)).confirmation;
    for (const body of [
      { connection: server, catalog: "billing", sql: WRAPPED_DDL },
      { connection: server, sql: WRAPPED_DDL },
    ]) {
      const other = await POST(post({ ...body, confirmation: { token } }) as never);
      expect(other.status).toBe(400);
      expect(await parseResponseJSON<{ code: string }>(other)).toMatchObject({
        code: ApiErrorCode.CONFIRMATION_INVALID,
      });
    }
    expect(opens).not.toHaveBeenCalled();
    const own = await POST(
      post({ connection: server, catalog: "analytics", sql: WRAPPED_DDL, confirmation: { token } }) as never,
    );
    expect((await parseResponseJSON<MigrationResponse>(own)).status).toBe("applied");
  });

  test("enforces production typed connection name and refuses mismatch without burning token", async () => {
    const prodConn = inlineConnection({ environment: "production", name: "Prod Main" });
    const offerRes = await POST(
      post({ connection: prodConn, sql: DESTRUCTIVE_DDL, confirmation: ASK_AS_RESULT }) as never,
    );
    const offer = await parseResponseJSON<{
      outcome: string;
      confirmation: { token: string; typedConfirmation: { type: string; expected: string } | null };
    }>(offerRes);
    expect(offer.confirmation.typedConfirmation).toMatchObject({ type: "connection-name", expected: "Prod Main" });
    const token = offer.confirmation.token;

    // Missing typed -> 428 re-ask
    const missingTyped = await POST(
      post({ connection: prodConn, sql: DESTRUCTIVE_DDL, confirmation: { token } }) as never,
    );
    expect(missingTyped.status).toBe(428);

    // Wrong typed -> 400 CONFIRMATION_INVALID without burning original token
    const wrongTyped = await POST(
      post({ connection: prodConn, sql: DESTRUCTIVE_DDL, confirmation: { token, typed: "Wrong Name" } }) as never,
    );
    expect(wrongTyped.status).toBe(400);
    expect(await parseResponseJSON<{ code: string }>(wrongTyped)).toMatchObject({
      code: ApiErrorCode.CONFIRMATION_INVALID,
    });

    // Original token still works once right typed name is sent
    const ok = await POST(
      post({ connection: prodConn, sql: DESTRUCTIVE_DDL, confirmation: { token, typed: "Prod Main" } }) as never,
    );
    expect(ok.status).toBe(200);
    expect(opens).toHaveBeenCalledTimes(1);
  });
});

const FOUR_STEP_DDL = [
  'CREATE TABLE "public"."t1" ("id" INTEGER PRIMARY KEY);',
  'CREATE TABLE "public"."t2" ("id" INTEGER PRIMARY KEY);',
  'ALTER TABLE "public"."t2" ADD COLUMN "name" TEXT;',
  'DROP TABLE "public"."old_tbl";',
].join("\n");

const WRAPPED_FOUR_STEP = `BEGIN;\n${FOUR_STEP_DDL}\nCOMMIT;`;

interface MigrationResponse {
  status: string;
  strategy: string;
  unit: string;
  statementCount: number;
  appliedStatements: number[];
  rolledBackStatements: number[];
  unconfirmedStatements: number[];
  failedStatement?: { index: number; sql: string; error: string };
  unansweredStatements: { index: number; sql: string; error: string }[];
  notExecutedStatements: number[];
  rollback: { attempted: boolean; outcome: string; error?: string };
  schemaRefreshRecommended: boolean;
  correlationId?: string;
  timedOut?: boolean;
  message?: string;
  error?: string;
}

describe("POST /api/db/schema-migration: a migration beside an open transaction", () => {
  test("refuses a migration beside an open transaction, the caller's own or another's, before any statement runs", async () => {
    const conn = inlineConnection({ id: "open-tx-conn" });
    const key = transactionKey("open-tx-conn");
    for (const holder of [sessionPrincipal(SESSION_ADMIN as never), "bob"]) {
      claimTransaction(key, holder);
      txSessionState = "in-transaction";
      try {
        const { applyRes } = await confirmAndApply({ connection: conn, sql: SAFE_DDL });
        expect(applyRes.status).toBe(409);
        expect(await parseResponseJSON<Record<string, unknown>>(applyRes)).toEqual({
          error:
            "This connection has an open transaction. Apply the migration once it has been committed or rolled back.",
          code: ApiErrorCode.TRANSACTION_OPEN,
        });
        expect(callLog.filter((c) => c === "tx:begin" || c.startsWith("exec:"))).toEqual([]);
        expect(transactionOwner(key)?.principal).toBe(holder);
      } finally {
        releaseTransaction(key);
      }
    }
  });

  test("a record whose transaction the database has already ended does not hold a migration up", async () => {
    const key = transactionKey("ended-tx-conn");
    claimTransaction(key, "bob");
    const { applyRes } = await confirmAndApply({
      connection: inlineConnection({ id: "ended-tx-conn" }),
      sql: WRAPPED_DDL,
    });
    expect((await parseResponseJSON<MigrationResponse>(applyRes)).status).toBe("applied");
    expect(transactionOwner(key)).toBeNull();
  });

  test("refuses migration (409) when session reports an untracked in-transaction state or unknown state", async () => {
    const conn = inlineConnection();
    for (const state of ["in-transaction", "unknown"] as const) {
      txSessionState = state;
      callLog.length = 0;
      const { applyRes } = await confirmAndApply({ connection: conn, sql: SAFE_DDL });
      expect(applyRes.status).toBe(409);
      expect(callLog.filter((c) => c === "tx:begin" || c.startsWith("exec:"))).toEqual([]);
    }
  });
});

/** A migration whose last statement writes through a SELECT, which a bound would let write only its first rows. */
const COPYING = ['SELECT "id" FROM "orders"', 'SELECT * INTO "orders_before" FROM "orders"'];

describe("POST /api/db/schema-migration: a migration in one transaction", () => {
  test("a statement is sent as it is written, the last SELECT with no bound of Studio's", async () => {
    const { applyRes } = await confirmAndApply({ connection: inlineConnection(), sql: `${COPYING.join(";\n")};` });

    expect(await parseResponseJSON(applyRes)).toMatchObject({ status: "applied", strategy: "transactional" });
    expect(callLog).toEqual(["tx:state", "tx:begin", ...COPYING.map((sql) => `exec:${sql}`), "tx:commit"]);
  });

  test("runs BEGIN -> sequential units -> COMMIT and reports all applied statements", async () => {
    const conn = inlineConnection();
    const { applyRes } = await confirmAndApply({ connection: conn, sql: WRAPPED_FOUR_STEP });
    expect(applyRes.status).toBe(200);
    const body = await parseResponseJSON<MigrationResponse>(applyRes);

    expect(callLog).toEqual([
      "tx:state",
      "tx:begin",
      'exec:CREATE TABLE "public"."t1" ("id" INTEGER PRIMARY KEY)',
      'exec:CREATE TABLE "public"."t2" ("id" INTEGER PRIMARY KEY)',
      'exec:ALTER TABLE "public"."t2" ADD COLUMN "name" TEXT',
      'exec:DROP TABLE "public"."old_tbl"',
      "tx:commit",
    ]);
    expect(body).toMatchObject({
      status: "applied",
      strategy: "transactional",
      statementCount: 4,
      appliedStatements: [0, 1, 2, 3],
      rolledBackStatements: [],
      unconfirmedStatements: [],
      unansweredStatements: [],
      notExecutedStatements: [],
      rollback: { attempted: false, outcome: "not-needed" },
      schemaRefreshRecommended: true,
    });
  });

  test("stops at failing statement N, confirms ROLLBACK, and leaves N+1..K unexecuted", async () => {
    const conn = inlineConnection({ password: "super-secret-db-password" });
    executes.mockImplementation(async (req) => {
      callLog.push(`exec:${req.statement}`);
      if (req.statement.includes("ALTER TABLE")) {
        throw providerError("query", {
          message: "column note conflict near super-secret-db-password",
        });
      }
      return {
        results: [],
        warnings: [],
        executionTimeMs: 1,
        pageApplied: false,
        ...(req.transaction ? { sessionState: txSessionState } : {}),
      };
    });

    const { applyRes } = await confirmAndApply({ connection: conn, sql: WRAPPED_FOUR_STEP });
    expect(applyRes.status).toBe(200);
    const body = await parseResponseJSON<MigrationResponse>(applyRes);

    expect(callLog).toEqual([
      "tx:state",
      "tx:begin",
      'exec:CREATE TABLE "public"."t1" ("id" INTEGER PRIMARY KEY)',
      'exec:CREATE TABLE "public"."t2" ("id" INTEGER PRIMARY KEY)',
      'exec:ALTER TABLE "public"."t2" ADD COLUMN "name" TEXT',
      "tx:rollback",
    ]);
    expect(body).toMatchObject({
      status: "rolled_back",
      strategy: "transactional",
      statementCount: 4,
      appliedStatements: [],
      rolledBackStatements: [0, 1],
      unconfirmedStatements: [],
      failedStatement: { index: 2 },
      unansweredStatements: [],
      notExecutedStatements: [3],
      rollback: { attempted: true, outcome: "confirmed" },
      // A stale reading may be why it failed, and a server may keep DDL its transaction was to undo.
      schemaRefreshRecommended: true,
      message: "Migration failed at statement 3, and its transaction was rolled back.",
    });
    expect(JSON.stringify(body)).not.toContain("super-secret-db-password");
  });

  describe("when the transaction ends before Studio sent COMMIT, so its outcome is not known", () => {
    /** The transaction is over with the first statement that holds `text`, which is answered as a success. */
    const endsAt = (text: string) =>
      executes.mockImplementation(async (req) => {
        callLog.push(`exec:${req.statement}`);
        if (req.statement.includes(text)) txSessionState = "not-in-transaction";
        return { results: [], warnings: [], executionTimeMs: 1, pageApplied: false, sessionState: txSessionState };
      });
    const unknownOutcome = {
      status: "interrupted",
      strategy: "transactional",
      appliedStatements: [],
      rolledBackStatements: [],
      unansweredStatements: [],
      rollback: { attempted: false, outcome: "unknown" },
      schemaRefreshRecommended: true,
    };

    test.each([
      ["the first", '"t1"', [0], [1, 2, 3]],
      ["a middle", '"t2"', [0, 1], [2, 3]],
    ])(
      "at %s statement: the ones after it are not sent, and none is reported as applied",
      async (_, text, ran, rest) => {
        endsAt(text);
        const { applyRes } = await confirmAndApply({ connection: inlineConnection(), sql: WRAPPED_FOUR_STEP });
        const body = await parseResponseJSON<MigrationResponse>(applyRes);
        expect(callLog.filter((call) => call.startsWith("exec:"))).toHaveLength(ran.length);
        expect(callLog.filter((call) => call === "tx:commit" || call === "tx:rollback")).toEqual([]);
        expect(body).toMatchObject({
          ...unknownOutcome,
          unconfirmedStatements: ran,
          notExecutedStatements: rest,
          message: `The transaction ended at statement ${ran.length}, before Studio sent COMMIT, so Studio does not know whether what it sent was applied. The rest of the migration was not sent. Check the refreshed schema before retrying.`,
        });
        expect(body.failedStatement).toBeUndefined();
        expect(transactionOwner(transactionKey("inline-pg"))).toBeNull();
      },
    );

    test.each([
      ["the last", WRAPPED_FOUR_STEP, '"old_tbl"', [0, 1, 2, 3]],
      ["the only", WRAPPED_DDL, "CREATE TABLE", [0]],
    ])("at %s statement: the migration is not reported as applied", async (_, sql, text, ran) => {
      endsAt(text);
      const { applyRes } = await confirmAndApply({ connection: inlineConnection(), sql });
      expect(await parseResponseJSON<MigrationResponse>(applyRes)).toMatchObject({
        ...unknownOutcome,
        unconfirmedStatements: ran,
        notExecutedStatements: [],
        message: `The transaction ended at statement ${ran.length}, before Studio sent COMMIT, so Studio does not know whether the migration was applied. Check the refreshed schema before retrying.`,
      });
      expect(callLog.filter((call) => call === "tx:commit" || call === "tx:rollback")).toEqual([]);
    });

    test("the audit outcome is a failure whose outcome is unknown", async () => {
      endsAt('"old_tbl"');
      await confirmAndApply({ connection: inlineConnection(), sql: WRAPPED_FOUR_STEP });
      const [, outcome] = getServerAuditBuffer()
        .getAll()
        .filter((event) => event.type === "schema_migration");
      expect(outcome).toMatchObject({ result: "failure", reason: "schema_migration_outcome_unknown" });
      expect(outcome.details).toContain("status=interrupted;applied=0;rolled_back=0;unconfirmed=4");
    });
  });

  test("a batch dialect is sent whole batches, and the result counts and names them as batches", async () => {
    const mssqlCatalog = await servingCommittedPackageOver("provider-mssql", PG_IMPL as ProviderImpl<unknown>);
    forgetServerCatalog();
    installServerCatalog(mssqlCatalog);
    executes.mockImplementation(async (req) => {
      callLog.push(`exec:${req.statement}`);
      if (req.statement.includes("[orders]")) throw providerError("query", { message: "Invalid object name" });
      return { results: [], warnings: [], executionTimeMs: 1, pageApplied: false, sessionState: txSessionState };
    });
    try {
      const mssqlSql = [
        "BEGIN TRANSACTION;",
        "CREATE TABLE [dbo].[a] ([id] INT);",
        "CREATE TABLE [dbo].[b] ([id] INT);",
        "GO",
        "ALTER TABLE [dbo].[orders] ADD [note] NVARCHAR(9);",
        "COMMIT;",
      ].join("\n");
      const { applyRes } = await confirmAndApply({ connection: inlineConnection({ type: "mssql" }), sql: mssqlSql });
      expect(applyRes.status).toBe(200);
      expect(await parseResponseJSON<MigrationResponse>(applyRes)).toMatchObject({
        status: "rolled_back",
        unit: "batch",
        statementCount: 2,
        rolledBackStatements: [0],
        failedStatement: { index: 1 },
        message: "Migration failed at batch 2, and its transaction was rolled back.",
      });
      expect(callLog.filter((call) => call.startsWith("exec:"))).toHaveLength(2);
    } finally {
      await clearProviderCache();
      forgetServerCatalog();
      installServerCatalog(baseCatalog);
    }
  });

  test("reports rollback_failed honestly and recommends refresh when rollback fails or leaves tx active", async () => {
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    const errLog = spyOn(logger, "error").mockImplementation(() => {});
    try {
      executes.mockImplementation(async (req) => {
        callLog.push(`exec:${req.statement}`);
        if (req.statement.includes("ALTER TABLE")) {
          throw providerError("query", { message: "bad alter" });
        }
        return {
          results: [],
          warnings: [],
          executionTimeMs: 1,
          pageApplied: false,
          ...(req.transaction ? { sessionState: txSessionState } : {}),
        };
      });
      transactions.mockImplementation(async (req) => {
        callLog.push(`tx:${req.action}`);
        if (req.action === "state") return { sessionState: txSessionState };
        if (req.action === "begin") {
          txSessionState = "in-transaction";
          return { sessionState: "in-transaction" };
        }
        if (req.action === "rollback") {
          throw providerError("query", { message: "rollback rejected while in transaction" });
        }
        return { sessionState: "not-in-transaction" };
      });

      const { applyRes } = await confirmAndApply({ connection: inlineConnection(), sql: WRAPPED_FOUR_STEP });
      expect(applyRes.status).toBe(200);
      const body = await parseResponseJSON<MigrationResponse>(applyRes);
      expect(body.status).toBe("rollback_failed");
      expect(body.rollback.attempted).toBe(true);
      expect(body.rollback.outcome).toBe("failed");
      expect(body.unconfirmedStatements).toEqual([0, 1]);
      expect(body.appliedStatements).toEqual([]);
      expect(body.notExecutedStatements).toEqual([3]);
      expect(body.schemaRefreshRecommended).toBe(true);
    } finally {
      warn.mockRestore();
      errLog.mockRestore();
    }
  });

  test("reports interrupted honestly when rollback returns unknown transaction state", async () => {
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    const errLog = spyOn(logger, "error").mockImplementation(() => {});
    try {
      executes.mockImplementation(async (req) => {
        callLog.push(`exec:${req.statement}`);
        if (req.statement.includes("ALTER TABLE")) {
          throw providerError("query", { message: "bad alter" });
        }
        return {
          results: [],
          warnings: [],
          executionTimeMs: 1,
          pageApplied: false,
          ...(req.transaction ? { sessionState: txSessionState } : {}),
        };
      });
      transactions.mockImplementation(async (req) => {
        callLog.push(`tx:${req.action}`);
        if (req.action === "state") return { sessionState: txSessionState };
        if (req.action === "begin") {
          txSessionState = "in-transaction";
          return { sessionState: "in-transaction" };
        }
        if (req.action === "rollback") {
          txSessionState = "unknown";
          throw providerError("connection", { message: "rollback connection lost" });
        }
        return { sessionState: "not-in-transaction" };
      });

      const { applyRes } = await confirmAndApply({ connection: inlineConnection(), sql: WRAPPED_FOUR_STEP });
      expect(applyRes.status).toBe(200);
      const body = await parseResponseJSON<MigrationResponse>(applyRes);
      expect(body.status).toBe("interrupted");
      expect(body.rollback.attempted).toBe(true);
      expect(body.rollback.outcome).toBe("unknown");
      expect(body.schemaRefreshRecommended).toBe(true);
    } finally {
      warn.mockRestore();
      errLog.mockRestore();
    }
  });

  test("reports interrupted honestly when BEGIN is not confirmed with stateReported: true", async () => {
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      transactions.mockImplementation(async (req) => {
        callLog.push(`tx:${req.action}`);
        if (req.action === "state") return { sessionState: "not-in-transaction" };
        if (req.action === "begin") return { sessionState: "in-transaction", stateReported: false };
        return { sessionState: "not-in-transaction" };
      });

      const { applyRes } = await confirmAndApply({ connection: inlineConnection(), sql: WRAPPED_FOUR_STEP });
      expect(applyRes.status).toBe(200);
      const body = await parseResponseJSON<MigrationResponse>(applyRes);
      expect(body.status).toBe("failed");
      expect(body.appliedStatements).toEqual([]);
      expect(body.notExecutedStatements).toEqual([0, 1, 2, 3]);
      expect(executes).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  test("a server that accepts BEGIN and opens no transaction runs nothing, and is not sent a ROLLBACK", async () => {
    transactions.mockImplementation(async (req) => {
      callLog.push(`tx:${req.action}`);
      return { sessionState: "not-in-transaction" };
    });
    const { applyRes } = await confirmAndApply({ connection: inlineConnection(), sql: WRAPPED_DDL });
    expect(await parseResponseJSON<MigrationResponse>(applyRes)).toMatchObject({
      status: "failed",
      notExecutedStatements: [0],
      rollback: { attempted: false, outcome: "not-needed" },
      schemaRefreshRecommended: false,
      message: "The migration could not start a transaction, so no statement was run.",
      error: NO_TRANSACTION_OPENED,
    });
    expect(callLog).toEqual(["tx:state", "tx:begin"]);
  });

  test("a transaction the database ended itself is not reported as rolled back, and holds nothing up", async () => {
    // SQL Server rolls a transaction back on many errors by itself, and its package then refuses the ROLLBACK.
    const conn = inlineConnection({ id: "ended-by-server" });
    executes.mockImplementationOnce(async () => {
      txSessionState = "not-in-transaction";
      throw providerError("query", { message: "Conversion failed" });
    });
    transactions.mockImplementation(async (req) => {
      callLog.push(`tx:${req.action}`);
      if (req.action === "rollback") throw providerError("query", { message: "No active transaction" });
      if (req.action !== "state") txSessionState = req.action === "begin" ? "in-transaction" : "not-in-transaction";
      return { sessionState: txSessionState };
    });
    const { applyRes } = await confirmAndApply({ connection: conn, sql: WRAPPED_DDL });
    expect(await parseResponseJSON<MigrationResponse>(applyRes)).toMatchObject({
      status: "failed",
      failedStatement: { index: 0, error: "Conversion failed" },
      rolledBackStatements: [],
      rollback: { attempted: true, outcome: "unknown", error: "No active transaction" },
      schemaRefreshRecommended: true,
      message:
        "Migration failed at statement 1, and the database had ended its transaction before Studio could roll it back. Check the refreshed schema before retrying.",
    });
    expect(transactionOwner(transactionKey("ended-by-server"))).toBeNull();
  });

  test("prevents DDL execution when BEGIN itself fails", async () => {
    transactions.mockImplementation(async (req) => {
      callLog.push(`tx:${req.action}`);
      if (req.action === "state") return { sessionState: "not-in-transaction" };
      if (req.action === "begin") throw providerError("query", { message: "cannot begin tx" });
      return { sessionState: "not-in-transaction" };
    });

    const { applyRes } = await confirmAndApply({ connection: inlineConnection(), sql: WRAPPED_FOUR_STEP });
    expect(applyRes.status).toBe(200);
    const body = await parseResponseJSON<MigrationResponse>(applyRes);
    expect(body.status).toBe("failed");
    expect(body.notExecutedStatements).toEqual([0, 1, 2, 3]);
    expect(executes).not.toHaveBeenCalled();
  });

  test("reports interrupted honestly when COMMIT fails or returns unknown sessionState", async () => {
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      transactions.mockImplementation(async (req) => {
        callLog.push(`tx:${req.action}`);
        if (req.action === "state") return { sessionState: txSessionState };
        if (req.action === "begin") {
          txSessionState = "in-transaction";
          return { sessionState: "in-transaction" };
        }
        if (req.action === "commit") {
          return { sessionState: "unknown" };
        }
        return { sessionState: "not-in-transaction" };
      });

      const { applyRes } = await confirmAndApply({ connection: inlineConnection(), sql: WRAPPED_FOUR_STEP });
      expect(applyRes.status).toBe(200);
      const body = await parseResponseJSON<MigrationResponse>(applyRes);
      expect(body.status).toBe("interrupted");
      expect(body.appliedStatements).toEqual([]);
      expect(body.unconfirmedStatements).toEqual([0, 1, 2, 3]);
      expect(body.schemaRefreshRecommended).toBe(true);
    } finally {
      warn.mockRestore();
    }
  });

  test("reports interrupted honestly when a statement in transactional mode is aborted mid-call", async () => {
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      const ac = new AbortController();
      executes.mockImplementation(async (req) => {
        callLog.push(`exec:${req.statement}`);
        if (req.statement.includes("t2")) {
          ac.abort();
          return await new Promise<ExecuteAnswer>((resolve) =>
            setTimeout(
              () =>
                resolve({
                  results: [],
                  warnings: [],
                  executionTimeMs: 1,
                  pageApplied: false,
                  ...(req.transaction ? { sessionState: txSessionState } : {}),
                }),
              25,
            ),
          );
        }
        return {
          results: [],
          warnings: [],
          executionTimeMs: 1,
          pageApplied: false,
          ...(req.transaction ? { sessionState: txSessionState } : {}),
        };
      });

      const conn = inlineConnection();
      const offerRes = await POST(
        post({ connection: conn, sql: WRAPPED_FOUR_STEP, confirmation: ASK_AS_RESULT }) as never,
      );
      const { token } = (await parseResponseJSON<{ confirmation: { token: string } }>(offerRes)).confirmation;
      const abortedReq = new Request("http://localhost/api/db/schema-migration", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ connection: conn, sql: WRAPPED_FOUR_STEP, confirmation: { token } }),
        signal: ac.signal,
      });
      const res = await POST(abortedReq as never);
      expect(res.status).toBe(200);
      const body = await parseResponseJSON<MigrationResponse>(res);
      expect(body.status).toBe("interrupted");
      expect(body.appliedStatements).toEqual([]);
      expect(body.unconfirmedStatements).toEqual([0]);
      expect(body.unansweredStatements).toHaveLength(1);
      expect(body.unansweredStatements[0].index).toBe(1);
      expect(body.notExecutedStatements).toEqual([2, 3]);
      expect(body.rollback.outcome).not.toBe("confirmed");
      expect(body.schemaRefreshRecommended).toBe(true);
      await untilFree(transactionKey(conn.id as string));
      expect(callLog.at(-1)).toBe("tx:rollback");
      expect(txSessionState).toBe("not-in-transaction");
    } finally {
      warn.mockRestore();
    }
  });

  test("downgrades to sequential execution if opened session withdraws transaction capability at runtime", async () => {
    openRefinement = { calls: { console: { transaction: "not-offered" } } };
    const { applyRes } = await confirmAndApply({ connection: inlineConnection(), sql: WRAPPED_FOUR_STEP });
    expect(applyRes.status).toBe(200);
    const body = await parseResponseJSON<MigrationResponse>(applyRes);
    expect(body.strategy).toBe("sequential");
    expect(body.status).toBe("applied");
    expect(body.appliedStatements).toEqual([0, 1, 2, 3]);
    expect(transactions).not.toHaveBeenCalled();
  });
});

describe("POST /api/db/schema-migration: a migration statement by statement", () => {
  test("a statement is sent as it is written, the last SELECT with no bound of Studio's", async () => {
    // A session that offers no transaction runs the same migration statement by statement.
    openRefinement = { calls: { console: { transaction: "not-offered" } } };
    const { applyRes } = await confirmAndApply({ connection: inlineConnection(), sql: `${COPYING.join(";\n")};` });

    expect(await parseResponseJSON(applyRes)).toMatchObject({ status: "applied", strategy: "sequential" });
    expect(callLog.filter((call) => call.startsWith("exec:"))).toEqual(COPYING.map((sql) => `exec:${sql}`));
  });

  test("MySQL falls back to sequential execution, unwraps BEGIN/COMMIT, and reports partial application on statement N", async () => {
    const mysqlCatalog = await servingCommittedPackageOver("provider-mysql", PG_IMPL as ProviderImpl<unknown>);
    forgetServerCatalog();
    installServerCatalog(mysqlCatalog);
    executes.mockImplementation(async (req) => {
      callLog.push(`exec:${req.statement}`);
      if (req.statement.includes("ALTER TABLE")) {
        throw providerError("query", { message: "duplicate column name" });
      }
      return { results: [], warnings: [], executionTimeMs: 1, pageApplied: false };
    });
    try {
      const mysqlSql = [
        "BEGIN;",
        "CREATE TABLE `t1` (`id` INT PRIMARY KEY);",
        "CREATE TABLE `t2` (`id` INT PRIMARY KEY);",
        "ALTER TABLE `t2` ADD COLUMN `name` TEXT;",
        "DROP TABLE `old_tbl`;",
        "COMMIT;",
      ].join("\n");
      const { applyRes } = await confirmAndApply({
        connection: inlineConnection({ type: "mysql" }),
        sql: mysqlSql,
      });
      expect(applyRes.status).toBe(200);
      const body = await parseResponseJSON<MigrationResponse>(applyRes);
      expect(body).toMatchObject({
        status: "partial_failure",
        strategy: "sequential",
        statementCount: 4,
        appliedStatements: [0, 1],
        rolledBackStatements: [],
        failedStatement: { index: 2, error: expect.stringContaining("duplicate column name") },
        unansweredStatements: [],
        notExecutedStatements: [3],
        rollback: { attempted: false, outcome: "not-needed" },
        schemaRefreshRecommended: true,
        unit: "statement",
        message: "Migration failed at statement 3. Earlier statements (2) remain applied.",
      });
      expect(callLog.some((c) => c === "tx:begin")).toBe(false);
    } finally {
      await clearProviderCache();
      forgetServerCatalog();
      installServerCatalog(baseCatalog);
    }
  });

  test("DB2 (transactionWrapper null) uses sequential execution and fails cleanly at statement 0 without refresh", async () => {
    const db2Catalog = await servingCommittedPackageOver("provider-db2", PG_IMPL as ProviderImpl<unknown>);
    forgetServerCatalog();
    installServerCatalog(db2Catalog);
    executes.mockImplementation(async (req) => {
      callLog.push(`exec:${req.statement}`);
      if (req.statement.includes("T1")) {
        throw providerError("query", { message: "invalid DDL syntax" });
      }
      return { results: [], warnings: [], executionTimeMs: 1, pageApplied: false };
    });
    try {
      const db2Sql = ['CREATE TABLE "T1" ("ID" INTEGER);', 'CREATE TABLE "T2" ("ID" INTEGER);'].join("\n");
      const { applyRes } = await confirmAndApply({
        connection: inlineConnection({ type: "db2" }),
        sql: db2Sql,
      });
      expect(applyRes.status).toBe(200);
      const body = await parseResponseJSON<MigrationResponse>(applyRes);
      expect(body).toMatchObject({
        status: "failed",
        strategy: "sequential",
        statementCount: 2,
        appliedStatements: [],
        failedStatement: { index: 0 },
        notExecutedStatements: [1],
        rollback: { attempted: false, outcome: "not-needed" },
        schemaRefreshRecommended: false,
      });
      expect(callLog.some((c) => c === "tx:begin")).toBe(false);
    } finally {
      await clearProviderCache();
      forgetServerCatalog();
      installServerCatalog(baseCatalog);
    }
  });

  test("Sequential connection drop at statement N reports interrupted and preserves applied statements before N", async () => {
    const mysqlCatalog = await servingCommittedPackageOver("provider-mysql", PG_IMPL as ProviderImpl<unknown>);
    forgetServerCatalog();
    installServerCatalog(mysqlCatalog);
    const errLog = spyOn(logger, "error").mockImplementation(() => {});
    executes.mockImplementation(async (req) => {
      callLog.push(`exec:${req.statement}`);
      if (req.statement.includes("ALTER TABLE")) {
        throw providerError("connection", { message: "socket closed mid-statement" });
      }
      return { results: [], warnings: [], executionTimeMs: 1, pageApplied: false };
    });
    try {
      const mysqlSql = [
        "CREATE TABLE `t1` (`id` INT PRIMARY KEY);",
        "ALTER TABLE `t1` ADD COLUMN `name` TEXT;",
        "DROP TABLE `old_tbl`;",
      ].join("\n");
      const { applyRes } = await confirmAndApply({
        connection: inlineConnection({ type: "mysql" }),
        sql: mysqlSql,
      });
      expect(applyRes.status).toBe(200);
      const body = await parseResponseJSON<MigrationResponse>(applyRes);
      expect(body).toMatchObject({
        status: "interrupted",
        strategy: "sequential",
        statementCount: 3,
        appliedStatements: [0],
        unansweredStatements: [{ index: 1 }],
        notExecutedStatements: [2],
        rollback: { attempted: false, outcome: "not-needed" },
        schemaRefreshRecommended: true,
        message: "The database did not say whether statement 2 was applied. Earlier statements (1) remain applied.",
      });
    } finally {
      errLog.mockRestore();
      await clearProviderCache();
      forgetServerCatalog();
      installServerCatalog(baseCatalog);
    }
  });
});

describe("POST /api/db/schema-migration: audit events and query events", () => {
  function auditLinesFrom(logSpy: ReturnType<typeof spyOn>): Record<string, unknown>[] {
    return logSpy.mock.calls.flatMap((args: unknown[]) => {
      try {
        const parsed = JSON.parse(String(args[0])) as Record<string, unknown>;
        return parsed.event === "schema_migration" ? [parsed] : [];
      } catch {
        return [];
      }
    });
  }

  test("emits two correlated schema_migration events (PLAN + outcome) on both ring buffer and stdout without leaking SQL or secrets", async () => {
    const conn = inlineConnection({ name: "AuditDB", database: "orders_db", password: "super-secret-db-password" });
    const logSpy = spyOn(console, "log").mockImplementation(() => {});
    try {
      const { applyRes } = await confirmAndApply({ connection: conn, sql: WRAPPED_FOUR_STEP });
      expect(applyRes.status).toBe(200);
      const body = await parseResponseJSON<MigrationResponse>(applyRes);
      expect(body.correlationId).toBeTruthy();

      const ringEvents = getServerAuditBuffer()
        .getAll()
        .filter((e) => e.type === "schema_migration");
      expect(ringEvents).toHaveLength(2);
      expect(ringEvents[0]).toMatchObject({
        type: "schema_migration",
        action: "PLAN",
        result: "success",
        connectionName: "AuditDB",
        user: "admin",
        correlationId: body.correlationId,
      });
      expect(ringEvents[1]).toMatchObject({
        type: "schema_migration",
        action: "transactional",
        result: "success",
        connectionName: "AuditDB",
        user: "admin",
        correlationId: body.correlationId,
      });
      expect(ringEvents[1].reason).toBeUndefined();

      const stdoutEvents = auditLinesFrom(logSpy);
      expect(stdoutEvents).toHaveLength(2);
      expect(stdoutEvents[0]).toMatchObject({
        event: "schema_migration",
        action: "PLAN",
        outcome: "success",
        correlation_id: body.correlationId,
      });
      expect(stdoutEvents[1]).toMatchObject({
        event: "schema_migration",
        action: "transactional",
        outcome: "success",
        correlation_id: body.correlationId,
      });

      const serialized = JSON.stringify([ringEvents, stdoutEvents]);
      expect(serialized).not.toContain("CREATE TABLE");
      expect(serialized).not.toContain("DROP TABLE");
      expect(serialized).not.toContain("super-secret-db-password");
    } finally {
      logSpy.mockRestore();
    }
  });

  test("records closed AuditReason codes and never leaks driver error messages across failure outcomes", async () => {
    const password = crypto.randomUUID();
    const conn = inlineConnection({ name: "FailDB", password });
    const logSpy = spyOn(console, "log").mockImplementation(() => {});
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    const errLog = spyOn(logger, "error").mockImplementation(() => {});
    try {
      // 1. Transactional rolled_back
      executes.mockImplementation(async (req) => {
        if (req.statement.includes("ALTER TABLE")) {
          throw providerError("query", { message: `driver ${password} detail leakage check` });
        }
        return {
          results: [],
          warnings: [],
          executionTimeMs: 1,
          pageApplied: false,
          ...(req.transaction ? { sessionState: txSessionState } : {}),
        };
      });
      await confirmAndApply({ connection: conn, sql: WRAPPED_FOUR_STEP });

      let migEvents = getServerAuditBuffer()
        .getAll()
        .filter((e) => e.type === "schema_migration");
      expect(migEvents).toHaveLength(2);
      expect(migEvents[0].correlationId).toBe(migEvents[1].correlationId);
      expect(migEvents[1]).toMatchObject({
        result: "failure",
        reason: "schema_migration_rolled_back",
      });
      expect(JSON.stringify(migEvents)).not.toContain("leakage check");
      expect(JSON.stringify(migEvents)).not.toContain(password);

      // 2. Sequential partial_failure on MySQL
      getServerAuditBuffer().clear();
      const mysqlCatalog = await servingCommittedPackageOver("provider-mysql", PG_IMPL as ProviderImpl<unknown>);
      forgetServerCatalog();
      installServerCatalog(mysqlCatalog);
      try {
        await confirmAndApply({
          connection: inlineConnection({ type: "mysql", name: "MySQLDB" }),
          sql: ["CREATE TABLE `t1` (`id` INT PRIMARY KEY);", "ALTER TABLE `t1` ADD COLUMN `c` TEXT;"].join("\n"),
        });
        migEvents = getServerAuditBuffer()
          .getAll()
          .filter((e) => e.type === "schema_migration");
        expect(migEvents).toHaveLength(2);
        expect(migEvents[0].correlationId).toBe(migEvents[1].correlationId);
        expect(migEvents[1]).toMatchObject({
          action: "sequential",
          result: "failure",
          reason: "schema_migration_partial_failure",
        });
      } finally {
        await clearProviderCache();
        forgetServerCatalog();
        installServerCatalog(baseCatalog);
      }
    } finally {
      logSpy.mockRestore();
      warn.mockRestore();
      errLog.mockRestore();
    }
  });

  test("emits zero schema_migration audit events when unconfirmed, invalid token, or preflight rejected", async () => {
    const conn = inlineConnection();
    await POST(post({ connection: conn, sql: SAFE_DDL, confirmation: "ask" }) as never);
    await POST(post({ connection: conn, sql: SAFE_DDL, confirmation: { token: "invalid" } }) as never);
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      await POST(post({ connection: inlineConnection({ readOnly: true }), sql: SAFE_DDL }) as never);
    } finally {
      warn.mockRestore();
    }
    const events = getServerAuditBuffer()
      .getAll()
      .filter((e) => e.type === "schema_migration");
    expect(events).toHaveLength(0);
  });

  test("decision audit sink failure prevents any DB transaction BEGIN or DDL execution", async () => {
    const conn = inlineConnection();
    const offerRes = await POST(post({ connection: conn, sql: SAFE_DDL, confirmation: ASK_AS_RESULT }) as never);
    const { token } = (await parseResponseJSON<{ confirmation: { token: string } }>(offerRes)).confirmation;

    const logSpy = spyOn(console, "log").mockImplementation(() => {
      throw new Error("audit sink disk full");
    });
    const errLog = spyOn(logger, "error").mockImplementation(() => {});
    try {
      const res = await POST(post({ connection: conn, sql: SAFE_DDL, confirmation: { token } }) as never);
      expect(res.status).toBe(500);
      expect(callLog.filter((c) => c === "tx:begin" || c.startsWith("exec:"))).toEqual([]);
    } finally {
      logSpy.mockRestore();
      errLog.mockRestore();
    }
  });

  test("both events name the container the migration was written for, as the request names it", async () => {
    const targets = async (body: Record<string, unknown>) => {
      getServerAuditBuffer().clear();
      const { applyRes } = await confirmAndApply({ sql: SAFE_DDL, ...body });
      expect((await parseResponseJSON<MigrationResponse>(applyRes)).status).toBe("applied");
      return getServerAuditBuffer()
        .getAll()
        .filter((event) => event.type === "schema_migration")
        .map((event) => event.target);
    };
    const own = inlineConnection();
    expect(await targets({ connection: own, container: "analytics" })).toEqual([
      "schema-migration:analytics",
      "schema-migration:analytics",
    ]);
    // None named: the whole connection, which the event's connection name already says.
    expect(await targets({ connection: own })).toEqual(["schema-migration", "schema-migration"]);
    expect(await targets({ connection: own, container: "" })).toEqual(["schema-migration", "schema-migration"]);
    const server = inlineConnection({ id: "named-by-catalog", database: "" });
    expect(await targets({ connection: server, catalog: "billing" })).toEqual([
      "schema-migration:billing",
      "schema-migration:billing",
    ]);

    const refused = await POST(post({ connection: own, sql: SAFE_DDL, container: 7 }) as never);
    expect(refused.status).toBe(400);
    expect(await parseResponseJSON<{ error: string }>(refused)).toMatchObject({
      error: '"container" must be a string naming the container the migration was written for',
    });
  });

  test("a broken audit sink after the run changes nothing of the answer and is logged", async () => {
    const conn = inlineConnection();
    const offerRes = await POST(post({ connection: conn, sql: SAFE_DDL, confirmation: ASK_AS_RESULT }) as never);
    const { token } = (await parseResponseJSON<{ confirmation: { token: string } }>(offerRes)).confirmation;

    let auditWrites = 0;
    const logSpy = spyOn(console, "log").mockImplementation((line: unknown) => {
      if (String(line).includes('"schema_migration"')) {
        auditWrites += 1;
        if (auditWrites === 2) throw new Error("outcome audit sink down");
      }
    });
    const errLog = spyOn(logger, "error").mockImplementation(() => {});
    try {
      const res = await POST(post({ connection: conn, sql: SAFE_DDL, confirmation: { token } }) as never);
      expect(res.status).toBe(200);
      const body = await parseResponseJSON<MigrationResponse>(res);
      expect(body.status).toBe("applied");
      expect(body.appliedStatements).toEqual([0]);
      expect(errLog.mock.calls.map(([message]) => message)).toEqual([
        "Failed to record schema migration outcome audit event",
      ]);
    } finally {
      logSpy.mockRestore();
      errLog.mockRestore();
    }
  });

  test("enforces admitQueryExecution (503 AUDIT_UNAVAILABLE) and records schema-migration query events for executed units", async () => {
    process.env.GOVERNANCE_SOURCE = "postgres";
    process.env.GOVERNANCE_INSTANCE_ID = "studio-test";
    const orders = admittedConnection("orders", { write: true });
    recordGovernanceSnapshot(grantedSnapshot([orders], [{ subject: "sub-admin", connection: orders, level: "write" }]));
    currentSession = { ...SESSION_ADMIN, idpSubject: "sub-admin", idpIssuer: "https://idp.example" };

    const recorded: QueryEventInput[] = [];
    const recordSpy = spyOn(querySink, "recordQueryEvent").mockImplementation((input) => {
      recorded.push(input);
    });
    const admitSpy = spyOn(admission, "admitQueryExecution").mockImplementationOnce(() => {
      throw new SeedConnectionError("audit queue full", 503, ApiErrorCode.AUDIT_UNAVAILABLE);
    });
    const errLog = spyOn(logger, "error").mockImplementation(() => {});

    try {
      // 1. Admission refusal blocks decision audit & DB open/execution
      const offerRes = await POST(
        post({ connectionId: "seed:orders", sql: WRAPPED_FOUR_STEP, confirmation: ASK_AS_RESULT }) as never,
      );
      const { token } = (await parseResponseJSON<{ confirmation: { token: string } }>(offerRes)).confirmation;

      const refusedRes = await POST(
        post({
          connectionId: "seed:orders",
          sql: WRAPPED_FOUR_STEP,
          confirmation: { token, typed: "Connection orders" },
        }) as never,
      );
      expect(refusedRes.status).toBe(503);
      expect(opens).not.toHaveBeenCalled();
      expect(
        getServerAuditBuffer()
          .getAll()
          .filter((e) => e.type === "schema_migration"),
      ).toHaveLength(0);
      expect(recorded).toHaveLength(1);
      expect(recorded[0]).toMatchObject({ source: "schema-migration", status: "refused" });

      // 2. Partial execution records query events ONLY for actually attempted units, with shared correlationId
      recorded.length = 0;
      admitSpy.mockImplementation(() => {});
      executes.mockImplementation(async (req) => {
        if (req.statement.includes("ALTER TABLE")) {
          throw providerError("query", { message: "column conflict" });
        }
        return {
          results: [],
          warnings: [],
          executionTimeMs: 1,
          pageApplied: false,
          ...(req.transaction ? { sessionState: txSessionState } : {}),
        };
      });

      const offer2 = await POST(
        post({ connectionId: "seed:orders", sql: WRAPPED_FOUR_STEP, confirmation: ASK_AS_RESULT }) as never,
      );
      const tok2 = (await parseResponseJSON<{ confirmation: { token: string } }>(offer2)).confirmation.token;
      const run2 = await POST(
        post({
          connectionId: "seed:orders",
          sql: WRAPPED_FOUR_STEP,
          confirmation: { token: tok2, typed: "Connection orders" },
        }) as never,
      );
      expect(run2.status).toBe(200);
      const body2 = await parseResponseJSON<MigrationResponse>(run2);
      // Units 0, 1 succeeded, unit 2 failed, unit 3 never attempted
      expect(recorded).toHaveLength(3);
      expect(recorded.map((e) => [e.source, e.unitIndex, e.status, e.correlationId])).toEqual([
        ["schema-migration", 0, "success", body2.correlationId],
        ["schema-migration", 1, "success", body2.correlationId],
        ["schema-migration", 2, "error", body2.correlationId],
      ]);
    } finally {
      admitSpy.mockRestore();
      recordSpy.mockRestore();
      errLog.mockRestore();
      delete process.env.GOVERNANCE_INSTANCE_ID;
    }
  });
});

describe("POST /api/db/schema-migration: outcomes the database left unclear", () => {
  test("surfaces open and transaction-state probe errors before emitting migration audit events", async () => {
    const errLog = spyOn(logger, "error").mockImplementation(() => {});
    try {
      opens.mockImplementationOnce(() => {
        throw providerError("connection", { message: "connect ECONNREFUSED" });
      });
      const openFail = await confirmAndApply({ connection: inlineConnection(), sql: WRAPPED_DDL });
      expect(openFail.applyRes.status).toBe(503);
      expect(
        getServerAuditBuffer()
          .getAll()
          .filter((e) => e.type === "schema_migration"),
      ).toHaveLength(0);

      transactions.mockImplementationOnce(async () => {
        throw providerError("query", { message: "state query dropped" });
      });
      const stateFail = await confirmAndApply({ connection: inlineConnection(), sql: WRAPPED_DDL });
      expect(stateFail.applyRes.status).toBe(400);
      expect(
        getServerAuditBuffer()
          .getAll()
          .filter((e) => e.type === "schema_migration"),
      ).toHaveLength(0);
    } finally {
      errLog.mockRestore();
    }
  });

  test("handles BEGIN unanswered (aborted), BEGIN failed, and BEGIN missing stateReported cleanly", async () => {
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      // BEGIN aborted while in flight -> unanswered -> interrupted before any DDL executes
      const offer = await POST(
        post({
          connection: inlineConnection({ database: "", name: "" }),
          sql: WRAPPED_DDL,
          confirmation: ASK_AS_RESULT,
        }) as never,
      );
      const tok = ((await offer.json()) as { confirmation: { token: string } }).confirmation.token;
      const beginCtrl = new AbortController();
      transactions.mockImplementation(async (req) => {
        if (req.action === "state") return { sessionState: "not-in-transaction" };
        if (req.action === "begin") {
          beginCtrl.abort();
          return { sessionState: "unknown" };
        }
        return { sessionState: "not-in-transaction" };
      });
      const beginAbortedReq = new Request("http://localhost:3000/api/db/schema-migration", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          connection: inlineConnection({ database: "", name: "" }),
          sql: WRAPPED_DDL,
          confirmation: { token: tok },
        }),
        signal: beginCtrl.signal,
      });
      const unanswered = await POST(beginAbortedReq as never);
      expect(unanswered.status).toBe(200);
      const b1 = await parseResponseJSON<{
        status: string;
        notExecutedStatements: number[];
        rollback: { outcome: string };
      }>(unanswered);
      expect(b1.status).toBe("interrupted");
      expect(b1.notExecutedStatements).toEqual([0]);
      expect(b1.rollback.outcome).toBe("unknown");

      // BEGIN answered without stateReported: true -> fails safely and triggers cleanup rollback when in-transaction
      let rbCalled = false;
      transactions.mockImplementation(async (req) => {
        if (req.action === "state") return { sessionState: "not-in-transaction" };
        if (req.action === "begin") return { sessionState: "in-transaction", stateReported: false } as never;
        rbCalled = true;
        throw new Error("cleanup rb error");
      });
      const unverified = await confirmAndApply({ connection: inlineConnection(), sql: WRAPPED_DDL });
      expect(unverified.applyRes.status).toBe(200);
      const b2 = await parseResponseJSON<{ status: string; message: string }>(unverified.applyRes);
      expect(b2.status).toBe("failed");
      expect(b2.message).toBe("The migration could not start a transaction, so no statement was run.");
      expect(rbCalled).toBe(true);
    } finally {
      warn.mockRestore();
    }
  });

  test("reports COMMIT failed/unknown/unclosed and ROLLBACK failed/unknown honestly", async () => {
    const TWO_DDL = `BEGIN;\n${SAFE_DDL}\n${DESTRUCTIVE_DDL}\nCOMMIT;`;

    // 1. COMMIT throws AND subsequent state probe returns unknown -> interrupted, unconfirmedStatements
    let commitThrew = false;
    transactions.mockImplementation(async (req) => {
      if (req.action === "state") return { sessionState: commitThrew ? "unknown" : "not-in-transaction" };
      if (req.action === "begin") {
        commitThrew = false;
        txSessionState = "in-transaction";
        return { sessionState: "in-transaction" };
      }
      if (req.action === "commit") {
        commitThrew = true;
        throw new Error("socket closed during COMMIT");
      }
      return { sessionState: "not-in-transaction" };
    });
    const commitLost = await confirmAndApply({ connection: inlineConnection(), sql: TWO_DDL });
    const cLost = await parseResponseJSON<{ status: string; unconfirmedStatements: number[] }>(commitLost.applyRes);
    expect(cLost.status).toBe("interrupted");
    expect(cLost.unconfirmedStatements).toEqual([0, 1]);

    // 1b. COMMIT answers with unknown sessionState directly -> interrupted
    transactions.mockImplementation(async (req) => {
      if (req.action === "state") return { sessionState: "not-in-transaction" };
      if (req.action === "begin") {
        txSessionState = "in-transaction";
        return { sessionState: "in-transaction" };
      }
      if (req.action === "commit") return { sessionState: "unknown" };
      return { sessionState: "not-in-transaction" };
    });
    const commitAnon = await confirmAndApply({ connection: inlineConnection(), sql: TWO_DDL });
    expect((await parseResponseJSON<{ status: string }>(commitAnon.applyRes)).status).toBe("interrupted");

    // 2. COMMIT failed after session dropped out of transaction
    transactions.mockImplementation(async (req) => {
      if (req.action === "state") return { sessionState: "not-in-transaction" };
      if (req.action === "begin") {
        txSessionState = "in-transaction";
        return { sessionState: "in-transaction" };
      }
      if (req.action === "commit") {
        txSessionState = "not-in-transaction";
        throw providerError("query", { message: "deadlock victim on COMMIT" });
      }
      return { sessionState: "not-in-transaction" };
    });
    const commitDead = await confirmAndApply({ connection: inlineConnection(), sql: TWO_DDL });
    const cDead = await parseResponseJSON<MigrationResponse>(commitDead.applyRes);
    expect(cDead.status).toBe("failed");
    expect(cDead.schemaRefreshRecommended).toBe(true);
    expect(cDead.message).toBe("The COMMIT failed. Check the refreshed schema for whether the migration was applied.");

    // 3. COMMIT answered still in-transaction -> rolled back
    transactions.mockImplementation(async (req) => {
      if (req.action === "state") return { sessionState: "not-in-transaction" };
      if (req.action === "begin") {
        txSessionState = "in-transaction";
        return { sessionState: "in-transaction" };
      }
      if (req.action === "commit") return { sessionState: "in-transaction" };
      txSessionState = "not-in-transaction";
      return { sessionState: "not-in-transaction" };
    });
    const commitUnclosed = await confirmAndApply({ connection: inlineConnection(), sql: TWO_DDL });
    const cUnclosed = await parseResponseJSON<{ status: string; rollback: { outcome: string } }>(
      commitUnclosed.applyRes,
    );
    expect(cUnclosed.status).toBe("rolled_back");
    expect(cUnclosed.rollback.outcome).toBe("confirmed");

    // 4. Statement fails and ROLLBACK answers still in-transaction -> rollback_failed
    executes.mockImplementationOnce(async (req) => {
      if (req.transaction)
        return { results: [], warnings: [], executionTimeMs: 1, pageApplied: false, sessionState: txSessionState };
      throw new Error("unexpected");
    });
    executes.mockImplementationOnce(async () => {
      throw providerError("query", { message: "constraint failed" });
    });
    transactions.mockImplementation(async (req) => {
      if (req.action === "state") return { sessionState: "not-in-transaction" };
      if (req.action === "begin") {
        txSessionState = "in-transaction";
        return { sessionState: "in-transaction" };
      }
      if (req.action === "rollback") return { sessionState: "in-transaction" };
      return { sessionState: "not-in-transaction" };
    });
    const rbFailed = await confirmAndApply({ connection: inlineConnection(), sql: TWO_DDL });
    const rFailed = await parseResponseJSON<{ status: string; rollback: { outcome: string } }>(rbFailed.applyRes);
    expect(rFailed.status).toBe("rollback_failed");
    expect(rFailed.rollback.outcome).toBe("failed");

    // 5. Statement fails and ROLLBACK throws with unknown subsequent state -> interrupted, unknown rollback outcome
    let rbThrew = false;
    executes.mockImplementationOnce(async (req) => ({
      results: [],
      warnings: [],
      executionTimeMs: 1,
      pageApplied: false,
      ...(req.transaction ? { sessionState: txSessionState } : {}),
    }));
    executes.mockImplementationOnce(async () => {
      throw providerError("query", { message: "constraint failed" });
    });
    transactions.mockImplementation(async (req) => {
      if (req.action === "state") return { sessionState: rbThrew ? "unknown" : "not-in-transaction" };
      if (req.action === "begin") {
        rbThrew = false;
        txSessionState = "in-transaction";
        return { sessionState: "in-transaction" };
      }
      if (req.action === "rollback") {
        rbThrew = true;
        throw new Error("network dropped on ROLLBACK");
      }
      return { sessionState: "not-in-transaction" };
    });
    const rbUnknown = await confirmAndApply({ connection: inlineConnection(), sql: TWO_DDL });
    const rUnknown = await parseResponseJSON<{ status: string; rollback: { outcome: string } }>(rbUnknown.applyRes);
    expect(rUnknown.status).toBe("interrupted");
    expect(rUnknown.rollback.outcome).toBe("unknown");

    // 6. Statement fails and ROLLBACK answers with sessionState: "unknown" -> interrupted
    executes.mockImplementationOnce(async (req) => ({
      results: [],
      warnings: [],
      executionTimeMs: 1,
      pageApplied: false,
      ...(req.transaction ? { sessionState: txSessionState } : {}),
    }));
    executes.mockImplementationOnce(async () => {
      throw providerError("query", { message: "constraint failed" });
    });
    transactions.mockImplementation(async (req) => {
      if (req.action === "state") return { sessionState: "not-in-transaction" };
      if (req.action === "begin") {
        txSessionState = "in-transaction";
        return { sessionState: "in-transaction" };
      }
      if (req.action === "rollback") return { sessionState: "unknown" };
      return { sessionState: "not-in-transaction" };
    });
    const rbAnon = await confirmAndApply({ connection: inlineConnection(), sql: TWO_DDL });
    expect((await parseResponseJSON<{ status: string }>(rbAnon.applyRes)).status).toBe("interrupted");
  });

  test("aborts safely before BEGIN if request signal cancels right after decision audit", async () => {
    const offer = await POST(
      post({ connection: inlineConnection(), sql: WRAPPED_DDL, confirmation: ASK_AS_RESULT }) as never,
    );
    const tok = ((await offer.json()) as { confirmation: { token: string } }).confirmation.token;
    const ctrl = new AbortController();
    const logSpy = spyOn(console, "log").mockImplementation((...args) => {
      if (args.some((a) => typeof a === "string" && a.includes('"action":"PLAN"'))) {
        ctrl.abort();
      }
    });
    try {
      const req = new Request("http://localhost:3000/api/db/schema-migration", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ connection: inlineConnection(), sql: WRAPPED_DDL, confirmation: { token: tok } }),
        signal: ctrl.signal,
      });
      const res = await POST(req as never);
      const body = await parseResponseJSON<{ status: string; notExecutedStatements: number[] }>(res);
      expect(body.status).toBe("failed");
      expect(body.notExecutedStatements).toEqual([0]);
    } finally {
      logSpy.mockRestore();
    }
  });

  test("handles mid-migration request signal abort across both transactional and sequential modes", async () => {
    const TWO_DDL = `BEGIN;\n${SAFE_DDL}\n${DESTRUCTIVE_DDL}\nCOMMIT;`;
    const recordSpy = spyOn(querySink, "recordQueryEvent").mockImplementation((() => {}) as never);

    try {
      // Mid-transactional abort AFTER statement 1 succeeds (right before statement 2 starts)
      const offer1 = await POST(
        post({ connection: inlineConnection(), sql: TWO_DDL, confirmation: ASK_AS_RESULT }) as never,
      );
      const tok1 = ((await offer1.json()) as { confirmation: { token: string } }).confirmation.token;
      const ctrl1 = new AbortController();
      recordSpy.mockImplementationOnce((() => {
        ctrl1.abort();
      }) as never);
      const abortTxReq = new Request("http://localhost:3000/api/db/schema-migration", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ connection: inlineConnection(), sql: TWO_DDL, confirmation: { token: tok1 } }),
        signal: ctrl1.signal,
      });
      const res1 = await POST(abortTxReq as never);
      const b1 = await parseResponseJSON<{
        status: string;
        rolledBackStatements: number[];
        notExecutedStatements: number[];
      }>(res1);
      expect(b1.status).toBe("rolled_back");
      expect(b1.rolledBackStatements).toEqual([0]);
      expect(b1.notExecutedStatements).toEqual([1]);

      // Mid-sequential abort AFTER statement 1 succeeds (right before statement 2 starts)
      const mysqlCatalog = await servingCommittedPackageOver("provider-mysql", PG_IMPL as ProviderImpl<unknown>);
      forgetServerCatalog();
      installServerCatalog(mysqlCatalog);
      try {
        const mysqlConn = inlineConnection({ type: "mysql", port: 3306 });
        const mysqlSql = "CREATE TABLE a (id INT); CREATE TABLE b (id INT);";
        const offer2 = await POST(post({ connection: mysqlConn, sql: mysqlSql, confirmation: ASK_AS_RESULT }) as never);
        const tok2 = ((await offer2.json()) as { confirmation: { token: string } }).confirmation.token;
        const ctrl2 = new AbortController();
        recordSpy.mockImplementationOnce((() => {
          ctrl2.abort();
        }) as never);
        const abortSeqReq = new Request("http://localhost:3000/api/db/schema-migration", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ connection: mysqlConn, sql: mysqlSql, confirmation: { token: tok2 } }),
          signal: ctrl2.signal,
        });
        const res2 = await POST(abortSeqReq as never);
        const b2 = await parseResponseJSON<{
          status: string;
          appliedStatements: number[];
          notExecutedStatements: number[];
        }>(res2);
        expect(b2.status).toBe("partial_failure");
        expect(b2.appliedStatements).toEqual([0]);
        expect(b2.notExecutedStatements).toEqual([1]);
      } finally {
        forgetServerCatalog();
        installServerCatalog(baseCatalog);
      }
    } finally {
      recordSpy.mockRestore();
    }
  });
});

describe("POST /api/db/schema-migration: one migration at a time, and what an abandoned one leaves", () => {
  async function withCore<T>(override: (real: HostCore) => HostCore, body: () => Promise<T>): Promise<T> {
    const real = hostCore();
    forgetHostCore();
    installHostCore(override(real), "test");
    try {
      return await body();
    } finally {
      forgetHostCore();
      installHostCore(real, "test");
    }
  }

  async function mintTokenFor(connection: Record<string, unknown>, sql: string, typed?: string) {
    const offerRes = await POST(post({ connection, sql, confirmation: ASK_AS_RESULT }) as never);
    const offer = await parseResponseJSON<{ confirmation: { token: string } }>(offerRes);
    return { token: offer.confirmation.token, ...(typed === undefined ? {} : { typed }) };
  }

  /** One call of `POST /api/db/transaction` on `conn` as the current session. */
  function transaction(conn: Record<string, unknown>, action: string, sql?: string): Promise<Response> {
    return transactionPOST(
      createMockRequest("/api/db/transaction", {
        method: "POST",
        body: { connection: conn, action, ...(sql === undefined ? {} : { sql }) },
      }) as never,
    ) as Promise<Response>;
  }

  /** Holds the next statement sent to the database until `release` is called; `reached` resolves once it was sent. */
  function holdNextStatement(): { readonly reached: Promise<void>; readonly release: () => void } {
    const reached = Promise.withResolvers<void>();
    const held = Promise.withResolvers<void>();
    executes.mockImplementationOnce(async (req) => {
      callLog.push(`exec:${req.statement}`);
      reached.resolve();
      await held.promise;
      return {
        results: [],
        warnings: [],
        executionTimeMs: 1,
        pageApplied: false,
        ...(req.transaction ? { sessionState: txSessionState } : {}),
      };
    });
    return { reached: reached.promise, release: held.resolve };
  }

  /** Applies `sql` on `conn` under `signal`, the request of a tab that can be closed. */
  async function applyUnder(signal: AbortSignal, conn: Record<string, unknown>, sql: string): Promise<Response> {
    const confirmation = await mintTokenFor(conn, sql);
    return (await POST(
      new Request("http://localhost/api/db/schema-migration", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ connection: conn, sql, confirmation }),
        signal,
      }) as never,
    )) as Response;
  }

  /** The statements and transaction calls sent since `from`, without the state reads. */
  const sentSince = (from: number) => callLog.slice(from).filter((entry) => entry !== "tx:state");

  test("one deadline holds the session through late settlement and excludes editor and migration calls", async () => {
    const connection = inlineConnection({ id: "late-dry", queryTimeout: 200 });
    const request = { connection, mode: "dry-run", sourceConnectionId: connection.id, sql: WRAPPED_FOUR_STEP };
    const held = holdNextStatement();
    const running = confirmAndApply(request);
    await held.reached;
    try {
      const { applyRes } = await running;
      expect(await applyRes.json()).toMatchObject({
        status: "interrupted",
        timedOut: true,
        rollback: { outcome: "unknown" },
        dryRun: [{ status: "unknown" }, { status: "not-run" }, { status: "not-run" }, { status: "not-run" }],
      });
      for (const mode of ["dry-run", "apply"])
        expect((await confirmAndApply({ ...request, mode })).applyRes.status).toBe(409);
      expect((await transaction(connection, "rollback")).status).toBe(409);
      expect(callLog).not.toContain("tx:rollback");
    } finally {
      held.release();
      await untilFree(transactionKey("late-dry"));
    }
    expect(sentSince(0)).toEqual(["tx:begin", expect.stringContaining("exec:CREATE"), "tx:rollback"]);
  });
  test("one migration runs on a connection at a time: a second is refused by name and sends nothing, and runs afterwards", async () => {
    const conn = inlineConnection({ id: "one-at-a-time" });
    const first = holdNextStatement();
    const running = POST(
      post({ connection: conn, sql: WRAPPED_DDL, confirmation: await mintTokenFor(conn, WRAPPED_DDL) }) as never,
    );
    await first.reached;

    for (const session of [SESSION_ADMIN, SESSION_USER]) {
      currentSession = session;
      const confirmation = await mintTokenFor(conn, WRAPPED_DDL);
      const from = callLog.length;
      const second = await POST(post({ connection: conn, sql: WRAPPED_DDL, confirmation }) as never);
      expect(second.status).toBe(409);
      expect(await parseResponseJSON<Record<string, unknown>>(second)).toEqual({
        error: "A schema migration is running on this connection. Try again once it has finished.",
        code: ApiErrorCode.TRANSACTION_CALL_RUNNING,
      });
      expect(sentSince(from)).toEqual([]);
    }

    currentSession = SESSION_ADMIN;
    first.release();
    expect((await parseResponseJSON<MigrationResponse>(await running)).status).toBe("applied");
    const next = await confirmAndApply({ connection: conn, sql: WRAPPED_DDL });
    expect((await parseResponseJSON<MigrationResponse>(next.applyRes)).status).toBe("applied");
  });

  test("a running migration refuses nobody's query or script, and a running query refuses no migration", async () => {
    const conn = inlineConnection({ id: "queries-go-on" });
    const statement = holdNextStatement();
    const migration = POST(
      post({ connection: conn, sql: WRAPPED_DDL, confirmation: await mintTokenFor(conn, WRAPPED_DDL) }) as never,
    );
    await statement.reached;

    currentSession = SESSION_USER;
    const query = (sql: string) =>
      queryPOST(createMockRequest("/api/db/query", { method: "POST", body: { connection: conn, sql } }) as never);
    expect((await query("SELECT 1")).status).toBe(200);
    const script = await multiQueryPOST(
      createMockRequest("/api/db/multi-query", {
        method: "POST",
        body: { connection: conn, sql: "SELECT 1; SELECT 2;" },
      }) as never,
    );
    expect(script.status).toBe(200);
    statement.release();
    expect((await migration).status).toBe(200);

    const slow = holdNextStatement();
    const reading = query("SELECT 1");
    await slow.reached;
    currentSession = SESSION_ADMIN;
    const beside = await confirmAndApply({ connection: conn, sql: WRAPPED_DDL });
    expect((await parseResponseJSON<MigrationResponse>(beside.applyRes)).status).toBe("applied");
    slow.release();
    expect((await reading).status).toBe(200);
  });

  test("nobody can act on a migration's transaction while it runs: the owner's other tab and another user are refused, and its state is not claimed", async () => {
    const conn = inlineConnection({ id: "half-done" });
    const statement = holdNextStatement();
    const migration = POST(
      post({ connection: conn, sql: WRAPPED_DDL, confirmation: await mintTokenFor(conn, WRAPPED_DDL) }) as never,
    );
    await statement.reached;

    const from = callLog.length;
    for (const [session, ownedByYou] of [
      [SESSION_ADMIN, true],
      [SESSION_USER, false],
    ] as const) {
      currentSession = session;
      for (const action of ["begin", "commit", "rollback", "query"]) {
        const res = await transaction(conn, action, action === "query" ? "SELECT 1" : undefined);
        expect(res.status).toBe(409);
        expect(await parseResponseJSON<Record<string, unknown>>(res)).toEqual({
          error: "A schema migration is running on this connection. Try again once it has finished.",
          code: ApiErrorCode.TRANSACTION_CALL_RUNNING,
        });
      }
      const status = await transaction(conn, "status");
      expect(status.status).toBe(200);
      expect(await parseResponseJSON<Record<string, unknown>>(status)).toMatchObject({
        inTransaction: null,
        ownedByYou,
        heldByAnotherSession: !ownedByYou,
      });
    }
    expect(sentSince(from)).toEqual([]);

    currentSession = SESSION_ADMIN;
    statement.release();
    expect((await parseResponseJSON<MigrationResponse>(await migration)).status).toBe("applied");
    expect(await parseResponseJSON<Record<string, unknown>>(await transaction(conn, "status"))).toMatchObject({
      inTransaction: false,
      ownedByYou: false,
      heldByAnotherSession: false,
    });
  });

  test("a BEGIN that was already on its way when the migration started keeps the transaction it opened", async () => {
    const conn = inlineConnection({ id: "begin-in-flight" });
    const sent = Promise.withResolvers<void>();
    const held = Promise.withResolvers<void>();
    let begins = 0;
    transactions.mockImplementation(async (req) => {
      callLog.push(`tx:${req.action}`);
      if (req.action === "state") return { sessionState: txSessionState };
      if (req.action !== "begin") {
        txSessionState = "not-in-transaction";
        return { sessionState: "not-in-transaction" };
      }
      begins += 1;
      if (begins > 1) throw providerError("query", { message: "Transaction already active" });
      sent.resolve();
      await held.promise;
      txSessionState = "in-transaction";
      return { sessionState: "in-transaction" };
    });

    currentSession = SESSION_USER;
    const begin = transaction(conn, "begin");
    await sent.promise;
    currentSession = SESSION_ADMIN;
    const { applyRes } = await confirmAndApply({ connection: conn, sql: WRAPPED_DDL });
    expect(await parseResponseJSON<MigrationResponse>(applyRes)).toMatchObject({
      status: "failed",
      notExecutedStatements: [0],
      message: "The migration could not start a transaction, so no statement was run.",
      error: "Transaction already active",
    });

    held.resolve();
    expect((await begin).status).toBe(200);
    expect(transactionOwner(transactionKey("begin-in-flight"))?.principal).toBe(
      sessionPrincipal(SESSION_USER as never),
    );
    currentSession = SESSION_USER;
    expect((await transaction(conn, "rollback")).status).toBe(200);
  });

  test("the cleanup of an abandoned migration never rolls back a transaction somebody else opened", async () => {
    const conn = inlineConnection({ id: "not-ours" });
    const key = transactionKey("not-ours");
    const begins = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    const arrived = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    let sent = 0;
    transactions.mockImplementation(async (req) => {
      callLog.push(`tx:${req.action}`);
      if (req.action === "state") return { sessionState: txSessionState };
      if (req.action !== "begin") {
        txSessionState = "not-in-transaction";
        return { sessionState: "not-in-transaction" };
      }
      const mine = sent;
      sent += 1;
      arrived[mine].resolve();
      await begins[mine].promise;
      if (mine === 1) throw providerError("query", { message: "Transaction already active" });
      txSessionState = "in-transaction";
      return { sessionState: "in-transaction" };
    });

    currentSession = SESSION_USER;
    const theirs = transaction(conn, "begin");
    await arrived[0].promise;
    currentSession = SESSION_ADMIN;
    const tab = new AbortController();
    const applying = applyUnder(tab.signal, conn, WRAPPED_DDL);
    await arrived[1].promise;
    tab.abort();
    expect((await parseResponseJSON<MigrationResponse>(await applying)).status).toBe("interrupted");

    begins[0].resolve();
    expect((await theirs).status).toBe(200);
    const owner = transactionOwner(key);
    expect(owner?.principal).toBe(sessionPrincipal(SESSION_USER as never));
    begins[1].resolve();
    for (let turn = 0; turn < 20; turn += 1) await new Promise((resolve) => setTimeout(resolve, 1));
    expect(callLog).not.toContain("tx:rollback");
    expect(txSessionState).toBe("in-transaction");
    expect(transactionOwner(key)).toBe(owner);
    currentSession = SESSION_USER;
    expect((await transaction(conn, "rollback")).status).toBe(200);
  });

  test("a tab closed while a statement runs: the migration is rolled back as soon as that statement ends, and only then is the connection free", async () => {
    const conn = inlineConnection({ id: "closed-tab" });
    const key = transactionKey("closed-tab");
    const tab = new AbortController();
    const statement = holdNextStatement();
    const applying = applyUnder(tab.signal, conn, WRAPPED_FOUR_STEP);
    await statement.reached;
    tab.abort();

    expect(await parseResponseJSON<MigrationResponse>(await applying)).toMatchObject({
      status: "interrupted",
      unansweredStatements: [{ index: 0 }],
      notExecutedStatements: [1, 2, 3],
      rollback: { attempted: false, outcome: "unknown" },
      message:
        "Studio stopped waiting for statement 1. It rolls the migration back as soon as the database finishes that statement.",
    });
    // The statement still runs in the database, so nothing else is sent and nothing is claimed about the transaction.
    expect(callLog).not.toContain("tx:rollback");
    const refused = await confirmAndApply({ connection: conn, sql: WRAPPED_DDL });
    expect(refused.applyRes.status).toBe(409);
    expect(await parseResponseJSON<Record<string, unknown>>(await transaction(conn, "status"))).toMatchObject({
      inTransaction: null,
      ownedByYou: true,
    });

    statement.release();
    await untilFree(key);
    expect(sentSince(0)).toEqual([
      "tx:begin",
      'exec:CREATE TABLE "public"."t1" ("id" INTEGER PRIMARY KEY)',
      "tx:rollback",
    ]);
    expect(txSessionState).toBe("not-in-transaction");
    const next = await confirmAndApply({ connection: conn, sql: WRAPPED_DDL });
    expect((await parseResponseJSON<MigrationResponse>(next.applyRes)).status).toBe("applied");
  });

  test("a stopped statement after which the database holds no transaction is followed by no ROLLBACK", async () => {
    const conn = inlineConnection({ id: "ended-itself" });
    const tab = new AbortController();
    const statement = holdNextStatement();
    const applying = applyUnder(tab.signal, conn, WRAPPED_DDL);
    await statement.reached;
    tab.abort();
    expect((await parseResponseJSON<MigrationResponse>(await applying)).status).toBe("interrupted");

    txSessionState = "not-in-transaction";
    statement.release();
    await untilFree(transactionKey("ended-itself"));
    expect(callLog).not.toContain("tx:rollback");
  });

  /** What was logged of a ROLLBACK sent after the request was gone, once there is any. */
  async function lateRollbackFailures(errLog: {
    readonly mock: { readonly calls: unknown[][] };
  }): Promise<unknown[][]> {
    const logged = () =>
      errLog.mock.calls.filter(
        ([message]) => message === "Studio could not roll back a migration it had stopped waiting for",
      );
    for (let turn = 0; turn < 200 && logged().length === 0; turn += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    return logged();
  }

  test("after a closed tab, a ROLLBACK the database refuses is logged and the open transaction is left to its owner", async () => {
    const conn = inlineConnection({ id: "late-refusal" });
    const errLog = spyOn(logger, "error").mockImplementation(() => {});
    try {
      let refuse = true;
      transactions.mockImplementation(async (req) => {
        if (req.action === "state") return { sessionState: txSessionState };
        if (req.action === "rollback" && refuse) throw providerError("query", { message: "rollback refused" });
        txSessionState = req.action === "begin" ? "in-transaction" : "not-in-transaction";
        return { sessionState: txSessionState };
      });
      const tab = new AbortController();
      const statement = holdNextStatement();
      const applying = applyUnder(tab.signal, conn, WRAPPED_DDL);
      await statement.reached;
      tab.abort();
      const { status, correlationId } = await parseResponseJSON<MigrationResponse>(await applying);
      expect(status).toBe("interrupted");

      statement.release();
      const [[, error, context], ...more] = await lateRollbackFailures(errLog);
      expect(more).toEqual([]);
      expect(error).toMatchObject({ message: "rollback refused" });
      expect(context).toEqual({ route: "api/db/schema-migration", correlationId });

      expect(await parseResponseJSON<Record<string, unknown>>(await transaction(conn, "status"))).toMatchObject({
        inTransaction: true,
        ownedByYou: true,
      });
      refuse = false;
      expect((await transaction(conn, "rollback")).status).toBe(200);
      expect(transactionOwner(transactionKey("late-refusal"))).toBeNull();
    } finally {
      errLog.mockRestore();
    }
  });

  test("after a closed tab, a ROLLBACK that does not answer in time holds the connection until it has ended", async () => {
    const conn = inlineConnection({ id: "late-rollback" });
    const errLog = spyOn(logger, "error").mockImplementation(() => {});
    const ended = Promise.withResolvers<void>();
    try {
      await withCore(
        (real) => ({
          ...real,
          transactionCall: async (session, request, ctx, ports) =>
            request.action === "rollback"
              ? {
                  kind: "stopped" as const,
                  reason: new DOMException("The deadline passed.", "TimeoutError"),
                  settled: ended.promise,
                }
              : await real.transactionCall(session, request, ctx, ports),
        }),
        async () => {
          const tab = new AbortController();
          const statement = holdNextStatement();
          const applying = applyUnder(tab.signal, conn, WRAPPED_DDL);
          await statement.reached;
          tab.abort();
          expect((await parseResponseJSON<MigrationResponse>(await applying)).status).toBe("interrupted");

          statement.release();
          expect(await lateRollbackFailures(errLog)).toHaveLength(1);
          const beside = await confirmAndApply({ connection: conn, sql: WRAPPED_DDL });
          expect(beside.applyRes.status).toBe(409);

          txSessionState = "not-in-transaction";
          ended.resolve();
          await untilFree(transactionKey("late-rollback"));
        },
      );
    } finally {
      errLog.mockRestore();
    }
  });

  test("a tab closed while BEGIN or COMMIT is on its way leaves no transaction open either", async () => {
    for (const stopped of ["begin", "commit"] as const) {
      const id = `closed-at-${stopped}`;
      const conn = inlineConnection({ id });
      const tab = new AbortController();
      const reached = Promise.withResolvers<void>();
      const held = Promise.withResolvers<void>();
      txSessionState = "not-in-transaction";
      callLog.length = 0;
      transactions.mockImplementation(async (req) => {
        callLog.push(`tx:${req.action}`);
        if (req.action === "state") return { sessionState: txSessionState };
        if (req.action === stopped) {
          reached.resolve();
          await held.promise;
        }
        txSessionState = req.action === "begin" ? "in-transaction" : "not-in-transaction";
        return { sessionState: txSessionState };
      });
      const applying = applyUnder(tab.signal, conn, WRAPPED_DDL);
      await reached.promise;
      tab.abort();
      expect((await parseResponseJSON<MigrationResponse>(await applying)).status).toBe("interrupted");
      expect(transactionOwner(transactionKey(id))).not.toBeNull();

      held.resolve();
      await untilFree(transactionKey(id));
      // A BEGIN that opened a transaction after all is rolled back; a COMMIT that went through left nothing to undo.
      expect(callLog.includes("tx:rollback")).toBe(stopped === "begin");
      expect(txSessionState).toBe("not-in-transaction");
    }
  });

  test("a transaction Studio could not roll back stays its owner's, who can still end it, and nobody else's", async () => {
    const conn = inlineConnection({ id: "rollback-refused" });
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    const errLog = spyOn(logger, "error").mockImplementation(() => {});
    try {
      executes.mockImplementationOnce(async () => {
        throw providerError("query", { message: "relation exists" });
      });
      let refuse = true;
      transactions.mockImplementation(async (req) => {
        callLog.push(`tx:${req.action}`);
        if (req.action === "state") return { sessionState: txSessionState };
        if (req.action === "rollback" && refuse) throw providerError("query", { message: "rollback refused" });
        txSessionState = req.action === "begin" ? "in-transaction" : "not-in-transaction";
        return { sessionState: txSessionState };
      });
      const { applyRes } = await confirmAndApply({ connection: conn, sql: WRAPPED_DDL });
      expect((await parseResponseJSON<MigrationResponse>(applyRes)).status).toBe("rollback_failed");

      currentSession = SESSION_BOB;
      const another = await transaction(conn, "rollback");
      expect(another.status).toBe(409);
      expect(await parseResponseJSON<Record<string, unknown>>(another)).toMatchObject({
        code: ApiErrorCode.TRANSACTION_NOT_OWNED,
      });

      currentSession = SESSION_ADMIN;
      refuse = false;
      expect(await parseResponseJSON<Record<string, unknown>>(await transaction(conn, "status"))).toMatchObject({
        inTransaction: true,
        ownedByYou: true,
      });
      expect((await transaction(conn, "rollback")).status).toBe(200);
      const next = await confirmAndApply({ connection: conn, sql: WRAPPED_DDL });
      expect((await parseResponseJSON<MigrationResponse>(next.applyRes)).status).toBe("applied");
    } finally {
      warn.mockRestore();
      errLog.mockRestore();
    }
  });

  test("a grant taken away while a migration runs statement by statement records no transaction, for there is none", async () => {
    process.env.GOVERNANCE_SOURCE = "postgres";
    process.env.GOVERNANCE_INSTANCE_ID = "studio-test";
    const orders = admittedConnection("orders", { write: true });
    recordGovernanceSnapshot(grantedSnapshot([orders], [{ subject: "sub-admin", connection: orders, level: "write" }]));
    currentSession = { ...SESSION_ADMIN, idpSubject: "sub-admin", idpIssuer: "https://idp.example" };
    openRefinement = { calls: { console: { transaction: "not-offered" } } };
    const recorded: QueryEventInput[] = [];
    const recordSpy = spyOn(querySink, "recordQueryEvent").mockImplementation((input) => {
      recorded.push(input);
    });
    const admitSpy = spyOn(admission, "admitQueryExecution").mockImplementation(() => {});
    try {
      const statement = holdNextStatement();
      const applying = confirmAndApply(
        { connectionId: "seed:orders", sql: WRAPPED_DDL },
        { typed: "Connection orders" },
      );
      await statement.reached;
      endRevokedTransactions([{ subject: "sub-admin", connectionId: "orders" }]);
      statement.release();
      expect(await parseResponseJSON<MigrationResponse>((await applying).applyRes)).toMatchObject({
        status: "applied",
        strategy: "sequential",
      });
      expect(recorded.map((event) => [event.source, event.statement])).toEqual([
        ["schema-migration", SAFE_DDL.slice(0, -1)],
      ]);
    } finally {
      openRefinement = undefined;
      admitSpy.mockRestore();
      recordSpy.mockRestore();
      delete process.env.GOVERNANCE_INSTANCE_ID;
      await clearProviderCache();
    }
  });

  test("under governance too the owner can end a transaction Studio could not roll back, and that end is recorded", async () => {
    process.env.GOVERNANCE_SOURCE = "postgres";
    process.env.GOVERNANCE_INSTANCE_ID = "studio-test";
    const orders = admittedConnection("orders", { write: true });
    recordGovernanceSnapshot(grantedSnapshot([orders], [{ subject: "sub-admin", connection: orders, level: "write" }]));
    currentSession = { ...SESSION_ADMIN, idpSubject: "sub-admin", idpIssuer: "https://idp.example" };
    const recorded: QueryEventInput[] = [];
    const recordSpy = spyOn(querySink, "recordQueryEvent").mockImplementation((input) => {
      recorded.push(input);
    });
    const admitSpy = spyOn(admission, "admitQueryExecution").mockImplementation(() => {});
    const errLog = spyOn(logger, "error").mockImplementation(() => {});
    try {
      executes.mockImplementationOnce(async () => {
        throw providerError("query", { message: "relation exists" });
      });
      let refuse = true;
      transactions.mockImplementation(async (req) => {
        if (req.action === "state") return { sessionState: txSessionState };
        if (req.action === "rollback" && refuse) throw providerError("query", { message: "rollback refused" });
        txSessionState = req.action === "begin" ? "in-transaction" : "not-in-transaction";
        return { sessionState: txSessionState };
      });
      const body = { connectionId: "seed:orders", sql: WRAPPED_DDL };
      const { applyRes } = await confirmAndApply(body, { typed: "Connection orders" });
      expect((await parseResponseJSON<MigrationResponse>(applyRes)).status).toBe("rollback_failed");

      refuse = false;
      const ended = await transactionPOST(
        createMockRequest("/api/db/transaction", {
          method: "POST",
          body: { connectionId: "seed:orders", action: "rollback" },
        }) as never,
      );
      expect(ended.status).toBe(200);
      expect(recorded.map((event) => [event.source, event.statement, event.transactionOutcome])).toEqual([
        ["schema-migration", SAFE_DDL.slice(0, -1), undefined],
        ["transaction", "ROLLBACK", "rolled-back"],
      ]);
      expect(recorded[1]).toMatchObject({
        principal: { subject: "sub-admin", username: "admin", role: "admin" },
        connection: { id: "seed:orders", accessLevel: "write" },
      });
    } finally {
      admitSpy.mockRestore();
      recordSpy.mockRestore();
      errLog.mockRestore();
      delete process.env.GOVERNANCE_INSTANCE_ID;
    }
  });

  test("a transaction the user opened under another credential refuses the migration and keeps its record", async () => {
    process.env.GOVERNANCE_SOURCE = "postgres";
    process.env.GOVERNANCE_INSTANCE_ID = "studio-test";
    const orders = admittedConnection("orders", { write: true });
    recordGovernanceSnapshot(grantedSnapshot([orders], [{ subject: "sub-admin", connection: orders, level: "write" }]));
    currentSession = { ...SESSION_ADMIN, idpSubject: "sub-admin", idpIssuer: "https://idp.example" };
    const admitSpy = spyOn(admission, "admitQueryExecution").mockImplementation(() => {});
    const key = transactionKey("seed:orders", undefined, "sub-admin");
    const record = claimTransaction(key, "admin", "sub-admin", "the provider of the credential before");
    try {
      // The session this request opens holds no transaction, and says nothing of the one on the other provider.
      const { applyRes } = await confirmAndApply(
        { connectionId: "seed:orders", sql: WRAPPED_DDL },
        { typed: "Connection orders" },
      );
      expect(applyRes.status).toBe(409);
      expect(await parseResponseJSON<{ code: string }>(applyRes)).toMatchObject({
        code: ApiErrorCode.TRANSACTION_OPEN,
      });
      expect(transactionOwner(key)).toBe(record);
      expect(record.ended).toBe(false);
    } finally {
      releaseTransaction(key);
      admitSpy.mockRestore();
      delete process.env.GOVERNANCE_INSTANCE_ID;
    }
  });

  test("on an engine that runs statement by statement a stopped statement keeps the next migration out until it has ended", async () => {
    const catalog = await servingCommittedPackageOver("provider-mysql", PG_IMPL as ProviderImpl<unknown>);
    forgetServerCatalog();
    installServerCatalog(catalog);
    try {
      const conn = inlineConnection({ id: "queued-alter", type: "mysql", port: 3306 });
      const sql = "ALTER TABLE a ADD COLUMN x INT; ALTER TABLE b ADD COLUMN x INT;";
      const tab = new AbortController();
      const statement = holdNextStatement();
      const applying = applyUnder(tab.signal, conn, sql);
      await statement.reached;
      tab.abort();
      expect(await parseResponseJSON<MigrationResponse>(await applying)).toMatchObject({
        status: "interrupted",
        strategy: "sequential",
        unansweredStatements: [{ index: 0 }],
        notExecutedStatements: [1],
      });

      const refused = await confirmAndApply({ connection: conn, sql });
      expect(refused.applyRes.status).toBe(409);
      expect(await parseResponseJSON<Record<string, unknown>>(await transaction(conn, "status"))).toMatchObject({
        inTransaction: null,
      });

      statement.release();
      await untilFree(transactionKey("queued-alter"));
      expect(callLog).not.toContain("tx:rollback");
      const next = await confirmAndApply({ connection: conn, sql });
      expect((await parseResponseJSON<MigrationResponse>(next.applyRes)).status).toBe("applied");
    } finally {
      forgetServerCatalog();
      installServerCatalog(baseCatalog);
    }
  });

  test("a request that fails before the migration starts says nothing was sent and keeps no hold on the connection (admission, open, state read, decision audit)", async () => {
    const conn = inlineConnection({ id: "lock-release-conn" });
    const errLog = spyOn(logger, "error").mockImplementation(() => {});
    const expectNothingSent = async (answer: Response, status: number) => {
      expect(answer.status).toBe(status);
      expect(await parseResponseJSON<{ outcome?: string }>(answer)).toMatchObject({ outcome: "not-sent" });
    };
    try {
      // 1. Admission refusal (503)
      const admitSpy = spyOn(admission, "admitQueryExecution").mockImplementationOnce(() => {
        throw new SeedConnectionError("sink down", 503, ApiErrorCode.AUDIT_UNAVAILABLE);
      });
      const r1 = await confirmAndApply({ connection: conn, sql: WRAPPED_DDL });
      await expectNothingSent(r1.applyRes, 503);
      admitSpy.mockRestore();

      // 2. Provider open failure
      opens.mockImplementationOnce(() => {
        throw providerError("connection", { message: "open failed" });
      });
      const r2 = await confirmAndApply({ connection: conn, sql: WRAPPED_DDL });
      await expectNothingSent(r2.applyRes, 503);

      // 3. Transaction state probe throws: the outcome of that read is unknown, the migration's is not
      transactions.mockImplementationOnce(async () => {
        throw providerError("connection", { message: "state read lost its session" });
      });
      const r3 = await confirmAndApply({ connection: conn, sql: WRAPPED_DDL });
      await expectNothingSent(r3.applyRes, 503);

      // 4. Decision audit sink failure
      const logSpy = spyOn(console, "log").mockImplementation(() => {
        throw new Error("audit sink full");
      });
      const r4 = await confirmAndApply({ connection: conn, sql: WRAPPED_DDL });
      await expectNothingSent(r4.applyRes, 500);
      logSpy.mockRestore();

      // 5. None of them left a record behind, and the next migration runs
      expect(transactionOwner(transactionKey("lock-release-conn"))).toBeNull();
      const r5 = await confirmAndApply({ connection: conn, sql: WRAPPED_DDL });
      expect(r5.applyRes.status).toBe(200);
      expect((await parseResponseJSON<MigrationResponse>(r5.applyRes)).status).toBe("applied");
    } finally {
      errLog.mockRestore();
    }
  });

  test("the applied statements and the outcome event survive an end of the script's scope that rejects", async () => {
    openRefinement = { calls: { console: { transaction: "not-offered" } } };
    const errLog = spyOn(logger, "error").mockImplementation(() => {});
    try {
      const pgConn = inlineConnection({ id: "seq-end-err" });
      const seqSql = `${SAFE_DDL}\n${DESTRUCTIVE_DDL}`;
      await withCore(
        (real) => ({
          ...real,
          endScopeCall: async () => ({
            kind: "refused" as const,
            called: true,
            refusals: [{ rule: "end-scope-answer-unreadable" as const, pointer: "/openTransaction" }],
            closeFailures: [],
          }),
        }),
        async () => {
          const { applyRes } = await confirmAndApply({ connection: pgConn, sql: seqSql });
          expect(applyRes.status).toBe(200);
          const body = await parseResponseJSON<MigrationResponse>(applyRes);
          expect(body.status).toBe("interrupted");
          expect(body.appliedStatements).toEqual([0, 1]);
          expect(body.notExecutedStatements).toEqual([]);
          expect(body.schemaRefreshRecommended).toBe(true);
          expect(body.error).toBeTruthy();

          const events = getServerAuditBuffer()
            .getAll()
            .filter((e) => e.correlationId === body.correlationId);
          expect(events).toHaveLength(2);
          expect(events[1]).toMatchObject({ result: "failure", reason: "schema_migration_outcome_unknown" });
        },
      );
    } finally {
      openRefinement = undefined;
      errLog.mockRestore();
      await clearProviderCache();
    }
  });

  test("handles unexpected host exceptions after statement 1 executes cleanly across transactional and sequential modes and always emits outcome audit", async () => {
    const errLog = spyOn(logger, "error").mockImplementation(() => {});
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    const recordSpy = spyOn(querySink, "recordQueryEvent");
    try {
      // 1. Transactional: an unexpected throw during statement 0's unit recording (after statement 0 executed in tx)
      // must still attempt rollback and always emit the paired outcome audit event.
      const conn = inlineConnection({ id: "unexp-tx-conn" });
      recordSpy.mockImplementationOnce((() => {
        throw new Error("unexpected telemetry failure mid-transaction");
      }) as never);
      const twoDdl = `BEGIN;\n${SAFE_DDL}\n${DESTRUCTIVE_DDL}\nCOMMIT;`;
      const txRes = await confirmAndApply({ connection: conn, sql: twoDdl });
      expect(txRes.applyRes.status).toBe(200);
      const txBody = await parseResponseJSON<MigrationResponse>(txRes.applyRes);
      expect(["rolled_back", "interrupted"]).toContain(txBody.status);
      expect(callLog).toContain("tx:rollback");

      const txEvents = getServerAuditBuffer()
        .getAll()
        .filter((e) => e.correlationId === txBody.correlationId);
      expect(txEvents).toHaveLength(2);
      expect(txEvents[0].action).toBe("PLAN");
      expect(txEvents[1].result).toBe("failure");

      // 2. Sequential: unexpected throw after statement 0 executes preserves appliedStatements and emits outcome audit
      getServerAuditBuffer().clear();
      openRefinement = { calls: { console: { transaction: "not-offered" } } };
      recordSpy.mockImplementationOnce((() => {
        throw new Error("unexpected telemetry failure mid-sequential");
      }) as never);
      const seqConn = inlineConnection({ id: "unexp-seq-conn" });
      const seqSql = `${SAFE_DDL}\n${DESTRUCTIVE_DDL}`;
      const seqRes = await confirmAndApply({ connection: seqConn, sql: seqSql });
      expect(seqRes.applyRes.status).toBe(200);
      const seqBody = await parseResponseJSON<MigrationResponse>(seqRes.applyRes);
      expect(seqBody.status).toBe("interrupted");
      expect(seqBody.schemaRefreshRecommended).toBe(true);

      const seqEvents = getServerAuditBuffer()
        .getAll()
        .filter((e) => e.correlationId === seqBody.correlationId);
      expect(seqEvents).toHaveLength(2);
      expect(seqEvents[0].action).toBe("PLAN");
      expect(seqEvents[1]).toMatchObject({ result: "failure", reason: "schema_migration_outcome_unknown" });
    } finally {
      openRefinement = undefined;
      recordSpy.mockRestore();
      errLog.mockRestore();
      warn.mockRestore();
      await clearProviderCache();
    }
  });
});

describe("POST /api/db/schema-migration: reports of failures", () => {
  test("sequential handles providerError('database') conservatively as interrupted unless explicitly not-sent", async () => {
    const errLog = spyOn(logger, "error").mockImplementation(() => {});
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    openRefinement = { calls: { console: { transaction: "not-offered" } } };
    try {
      // 1. Unknown-outcome providerError("database") after statement 0 runs -> interrupted (uncertain, preserves applied)
      executes.mockImplementation(async (req) => {
        if (req.statement.includes("ALTER TABLE")) {
          throw providerError("database", { message: "transient engine write failure" });
        }
        return { results: [], warnings: [], executionTimeMs: 1, pageApplied: false };
      });
      const twoSql = `${SAFE_DDL}\n${'ALTER TABLE "public"."widgets" ADD COLUMN "note" TEXT;'}\n${DESTRUCTIVE_DDL}`;
      const res1 = await confirmAndApply({ connection: inlineConnection({ id: "p6-db-unknown" }), sql: twoSql });
      expect(res1.applyRes.status).toBe(200);
      const body1 = await parseResponseJSON<MigrationResponse>(res1.applyRes);
      expect(body1.status).toBe("interrupted");
      expect(body1.appliedStatements).toEqual([0]);
      expect(body1.unansweredStatements).toHaveLength(1);
      expect(body1.unansweredStatements[0].index).toBe(1);
      expect(body1.notExecutedStatements).toEqual([2]);
      expect(body1.schemaRefreshRecommended).toBe(true);

      // 2. Explicitly not-sent provider refusal after statement 0 runs -> definite partial_failure
      executes.mockImplementation(async (req) => {
        if (req.statement.includes("ALTER TABLE")) {
          throw providerError("refused-before-send", {
            message: "session refused before sending",
            outcome: "not-sent",
          });
        }
        return { results: [], warnings: [], executionTimeMs: 1, pageApplied: false };
      });
      const res2 = await confirmAndApply({ connection: inlineConnection({ id: "p6-db-notsent" }), sql: twoSql });
      expect(res2.applyRes.status).toBe(200);
      const body2 = await parseResponseJSON<MigrationResponse>(res2.applyRes);
      expect(body2.status).toBe("partial_failure");
      expect(body2.appliedStatements).toEqual([0]);
      expect(body2.failedStatement?.index).toBe(1);
      expect(body2.unansweredStatements).toEqual([]);
      expect(body2.notExecutedStatements).toEqual([2]);
      expect(body2.schemaRefreshRecommended).toBe(true);
    } finally {
      openRefinement = undefined;
      errLog.mockRestore();
      warn.mockRestore();
      await clearProviderCache();
    }
  });

  test("COMMIT failure with sessionState === 'not-in-transaction' reports previously executed statements in unconfirmedStatements and unknown rollback", async () => {
    const errLog = spyOn(logger, "error").mockImplementation(() => {});
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      transactions.mockImplementation(async (req) => {
        if (req.action === "state") return { sessionState: "not-in-transaction" };
        if (req.action === "begin") {
          txSessionState = "in-transaction";
          return { sessionState: "in-transaction" };
        }
        if (req.action === "commit") {
          txSessionState = "not-in-transaction";
          throw providerError("query", { message: "deadlock victim on COMMIT" });
        }
        return { sessionState: "not-in-transaction" };
      });
      const twoSql = `BEGIN;\n${SAFE_DDL}\n${'ALTER TABLE "public"."widgets" ADD COLUMN "note" TEXT;'}\nCOMMIT;`;
      const { applyRes } = await confirmAndApply({
        connection: inlineConnection({ id: "p6-commit-fail" }),
        sql: twoSql,
      });
      expect(applyRes.status).toBe(200);
      const body = await parseResponseJSON<MigrationResponse>(applyRes);
      expect(body.status).toBe("failed");
      expect(body.appliedStatements).toEqual([]);
      expect(body.rolledBackStatements).toEqual([]);
      expect(body.unconfirmedStatements).toEqual([0, 1]);
      expect(body.rollback).toMatchObject({ attempted: false, outcome: "unknown" });
      expect(body.schemaRefreshRecommended).toBe(true);
    } finally {
      errLog.mockRestore();
      warn.mockRestore();
      await clearProviderCache();
    }
  });

  test("outcome audit sink failure preserves exact status, statements, rollback, and correlationId for partial_failure, rolled_back, rollback_failed, and interrupted", async () => {
    const scenarios = [
      {
        name: "rolled_back",
        sequential: false,
        setup: () => {
          executes.mockImplementation(async (req) => {
            if (req.statement.includes("DROP")) throw providerError("query", { message: "fk block" });
            return { results: [], warnings: [], executionTimeMs: 1, pageApplied: false, sessionState: txSessionState };
          });
        },
        assertBody: (b: MigrationResponse) => {
          expect(b.status).toBe("rolled_back");
          expect(b.rolledBackStatements).toEqual([0]);
          expect(b.rollback.outcome).toBe("confirmed");
        },
      },
      {
        name: "rollback_failed",
        sequential: false,
        setup: () => {
          executes.mockImplementation(async (req) => {
            if (req.statement.includes("DROP")) throw providerError("query", { message: "fk block" });
            return { results: [], warnings: [], executionTimeMs: 1, pageApplied: false, sessionState: txSessionState };
          });
          transactions.mockImplementation(async (req) => {
            if (req.action === "state") return { sessionState: txSessionState };
            if (req.action === "begin") {
              txSessionState = "in-transaction";
              return { sessionState: "in-transaction" };
            }
            if (req.action === "rollback") throw providerError("query", { message: "rb refused" });
            return { sessionState: "not-in-transaction" };
          });
        },
        assertBody: (b: MigrationResponse) => {
          expect(b.status).toBe("rollback_failed");
          expect(b.unconfirmedStatements).toEqual([0]);
          expect(b.rollback.outcome).toBe("failed");
        },
      },
      {
        name: "partial_failure",
        sequential: true,
        setup: () => {
          openRefinement = { calls: { console: { transaction: "not-offered" } } };
          executes.mockImplementation(async (req) => {
            if (req.statement.includes("DROP")) throw providerError("query", { message: "cannot drop" });
            return { results: [], warnings: [], executionTimeMs: 1, pageApplied: false };
          });
        },
        assertBody: (b: MigrationResponse) => {
          expect(b.status).toBe("partial_failure");
          expect(b.appliedStatements).toEqual([0]);
          expect(b.failedStatement?.index).toBe(1);
        },
      },
      {
        name: "interrupted",
        sequential: false,
        setup: () => {
          executes.mockImplementation(async () => ({
            results: [],
            warnings: [],
            executionTimeMs: 1,
            pageApplied: false,
            sessionState: txSessionState,
          }));
          transactions.mockImplementation(async (req) => {
            if (req.action === "state") return { sessionState: "not-in-transaction" };
            if (req.action === "begin") {
              txSessionState = "in-transaction";
              return { sessionState: "in-transaction" };
            }
            if (req.action === "commit") return { sessionState: "unknown" };
            return { sessionState: "not-in-transaction" };
          });
        },
        assertBody: (b: MigrationResponse) => {
          expect(b.status).toBe("interrupted");
          expect(b.unconfirmedStatements).toEqual([0, 1]);
          expect(b.unansweredStatements).toEqual([]);
        },
      },
    ];

    for (const s of scenarios) {
      openRefinement = undefined;
      txSessionState = "not-in-transaction";
      await clearProviderCache();
      executes.mockReset();
      transactions.mockImplementation(async (req) => {
        if (req.action === "state") return { sessionState: txSessionState };
        if (req.action === "begin") {
          txSessionState = "in-transaction";
          return { sessionState: "in-transaction" };
        }
        txSessionState = "not-in-transaction";
        return { sessionState: "not-in-transaction" };
      });
      s.setup();

      const conn = inlineConnection({ id: `p6-audit-${s.name}` });
      const sql = `${SAFE_DDL}\n${DESTRUCTIVE_DDL}`;
      const offerRes = await POST(post({ connection: conn, sql, confirmation: ASK_AS_RESULT }) as never);
      const { token } = (await parseResponseJSON<{ confirmation: { token: string } }>(offerRes)).confirmation;

      let writes = 0;
      const logSpy = spyOn(console, "log").mockImplementation((line: unknown) => {
        if (String(line).includes('"schema_migration"')) {
          writes += 1;
          if (writes === 2) throw new Error(`audit sink error on ${s.name}`);
        }
      });
      const errLog = spyOn(logger, "error").mockImplementation(() => {});
      const warn = spyOn(logger, "warn").mockImplementation(() => {});
      try {
        const res = await POST(post({ connection: conn, sql, confirmation: { token } }) as never);
        expect(res.status, s.name).toBe(200);
        const body = await parseResponseJSON<MigrationResponse>(res);
        expect(body.correlationId, s.name).toBeTruthy();
        s.assertBody(body);
      } finally {
        logSpy.mockRestore();
        errLog.mockRestore();
        warn.mockRestore();
        openRefinement = undefined;
      }
    }
  });

  test("server refuses whitespace-only production connection names with TYPED_NAME_MISSING_REFUSAL and zero DB/audit activity", async () => {
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      const whitespaceProd = inlineConnection({ environment: "production", name: "   " });
      const resAsk = await POST(
        post({ connection: whitespaceProd, sql: SAFE_DDL, confirmation: ASK_AS_RESULT }) as never,
      );
      expect(resAsk.status).toBe(400);
      const askBody = await parseResponseJSON<{ error: string }>(resAsk);
      expect(askBody.error).toContain("connection's name");
      expect(opens).not.toHaveBeenCalled();
      expect(executes).not.toHaveBeenCalled();
      expect(
        getServerAuditBuffer()
          .getAll()
          .filter((e) => e.type === "schema_migration"),
      ).toHaveLength(0);

      // Padded non-empty production connection preserves exact expected string on server
      const paddedProd = inlineConnection({ id: "p6-padded", environment: "production", name: " Prod Padded " });
      const { applyRes } = await confirmAndApply({ connection: paddedProd, sql: SAFE_DDL }, { typed: " Prod Padded " });
      expect(applyRes.status).toBe(200);
      const ok = await parseResponseJSON<MigrationResponse>(applyRes);
      expect(ok.status).toBe("applied");
    } finally {
      warn.mockRestore();
    }
  });

  test("covers host/transaction/cleanup edge paths (rolled-back cleanup, commit/rollback/begin host throws, commit unknown state, route catch fallback audit)", async () => {
    const errLog = spyOn(logger, "error").mockImplementation(() => {});
    const warn = spyOn(logger, "warn").mockImplementation(() => {});

    async function withLocalCore<T>(override: (real: HostCore) => HostCore, body: () => Promise<T>): Promise<T> {
      const real = hostCore();
      forgetHostCore();
      installHostCore(override(real), "test");
      try {
        return await body();
      } finally {
        forgetHostCore();
        installHostCore(real, "test");
      }
    }

    try {
      // 1. Sequential script.end() reporting openTransaction: "rolled-back" -> interrupted + confirmed rollback report
      openRefinement = { calls: { console: { transaction: "not-offered" } } };
      await withLocalCore(
        (real) => ({
          ...real,
          endScopeCall: async () => ({ kind: "answered" as const, openTransaction: "rolled-back" as const }),
        }),
        async () => {
          const res = await confirmAndApply({ connection: inlineConnection({ id: "p7-seq-rb" }), sql: SAFE_DDL });
          expect(res.applyRes.status).toBe(200);
          const body = await parseResponseJSON<MigrationResponse>(res.applyRes);
          expect(body.status).toBe("interrupted");
          expect(body.rollback).toMatchObject({ attempted: true, outcome: "confirmed" });
        },
      );
      openRefinement = undefined;
      await clearProviderCache();

      // 2. Transactional BEGIN, ROLLBACK, and COMMIT host-level rejections handled safely via editor-transaction contracts
      await withLocalCore(
        (real) => ({
          ...real,
          transactionCall: async (session, req, ctx, ports) => {
            if (req.action === "begin") throw new Error("begin host fault");
            return real.transactionCall(session, req, ctx, ports);
          },
        }),
        async () => {
          const r = await confirmAndApply({ connection: inlineConnection({ id: "p7-begin-err" }), sql: WRAPPED_DDL });
          expect(r.applyRes.status).toBe(200);
          const b = await parseResponseJSON<MigrationResponse>(r.applyRes);
          expect(b.status).toBe("failed");
          expect(b.notExecutedStatements).toEqual([0]);
        },
      );
      await clearProviderCache();

      executes.mockImplementationOnce(async () => {
        throw providerError("query", { message: "bad sql" });
      });
      await withLocalCore(
        (real) => ({
          ...real,
          transactionCall: async (session, req, ctx, ports) => {
            if (req.action === "rollback") throw new Error("rollback host fault");
            return real.transactionCall(session, req, ctx, ports);
          },
        }),
        async () => {
          const r = await confirmAndApply({ connection: inlineConnection({ id: "p7-rb-err" }), sql: WRAPPED_DDL });
          expect(r.applyRes.status).toBe(200);
          const b = await parseResponseJSON<MigrationResponse>(r.applyRes);
          expect(b.status).toBe("rollback_failed");
          expect(b.rollback.outcome).toBe("failed");
        },
      );
      await clearProviderCache();

      txSessionState = "not-in-transaction";
      await withLocalCore(
        (real) => ({
          ...real,
          transactionCall: async (session, req, ctx, ports) => {
            if (req.action === "commit") throw new Error("commit host fault");
            return real.transactionCall(session, req, ctx, ports);
          },
        }),
        async () => {
          const r = await confirmAndApply({ connection: inlineConnection({ id: "p7-commit-err" }), sql: WRAPPED_DDL });
          expect(r.applyRes.status).toBe(200);
          const b = await parseResponseJSON<MigrationResponse>(r.applyRes);
          expect(["rolled_back", "rollback_failed", "interrupted"]).toContain(b.status);
          expect(b.status).not.toBe("applied");
        },
      );
      await clearProviderCache();

      // 3. COMMIT fails and post-failure state is "unknown" -> interrupted
      transactions.mockImplementation(async (req) => {
        if (req.action === "state") return { sessionState: txSessionState };
        if (req.action === "begin") {
          txSessionState = "in-transaction";
          return { sessionState: "in-transaction" };
        }
        if (req.action === "commit") {
          txSessionState = "unknown";
          throw providerError("query", { message: "commit state unclear" });
        }
        return { sessionState: "not-in-transaction" };
      });
      const rCommitUnknown = await confirmAndApply({
        connection: inlineConnection({ id: "p7-commit-unk" }),
        sql: WRAPPED_DDL,
      });
      expect(rCommitUnknown.applyRes.status).toBe(200);
      expect((await parseResponseJSON<MigrationResponse>(rCommitUnknown.applyRes)).status).toBe("interrupted");
      await clearProviderCache();

      // 4. COMMIT fails while session remains "in-transaction" -> explicit rollback is invoked and reported
      txSessionState = "not-in-transaction";
      transactions.mockImplementation(async (req) => {
        if (req.action === "state") return { sessionState: txSessionState };
        if (req.action === "begin") {
          txSessionState = "in-transaction";
          return { sessionState: "in-transaction" };
        }
        if (req.action === "commit") {
          throw providerError("query", { message: "deferred constraint failure on COMMIT" });
        }
        txSessionState = "not-in-transaction";
        return { sessionState: "not-in-transaction" };
      });
      const rCommitInTx = await confirmAndApply({
        connection: inlineConnection({ id: "p7-commit-intx" }),
        sql: WRAPPED_DDL,
      });
      expect(rCommitInTx.applyRes.status).toBe(200);
      const bCommitInTx = await parseResponseJSON<MigrationResponse>(rCommitInTx.applyRes);
      expect(bCommitInTx.status).toBe("rolled_back");
      expect(bCommitInTx.rollback).toMatchObject({ attempted: true, outcome: "confirmed" });
      expect(bCommitInTx.rolledBackStatements).toEqual([0]);
      await clearProviderCache();

      // 5. COMMIT answers { sessionState: "in-transaction" } (COMMIT did not close tx) -> triggers rollback
      transactions.mockImplementation(async (req) => {
        if (req.action === "state") return { sessionState: txSessionState };
        if (req.action === "begin") {
          txSessionState = "in-transaction";
          return { sessionState: "in-transaction" };
        }
        if (req.action === "commit") {
          return { sessionState: "in-transaction" };
        }
        txSessionState = "not-in-transaction";
        return { sessionState: "not-in-transaction" };
      });
      const rCommitOpen = await confirmAndApply({
        connection: inlineConnection({ id: "p7-commit-still-open" }),
        sql: WRAPPED_DDL,
      });
      expect(rCommitOpen.applyRes.status).toBe(200);
      expect((await parseResponseJSON<MigrationResponse>(rCommitOpen.applyRes)).status).toBe("rolled_back");
      await clearProviderCache();

      // 6. A host fault while a statement runs rolls the transaction back
      txSessionState = "not-in-transaction";
      transactions.mockImplementation(async (req) => {
        if (req.action === "state") return { sessionState: txSessionState };
        if (req.action === "begin") {
          txSessionState = "in-transaction";
          return { sessionState: "in-transaction" };
        }
        txSessionState = "not-in-transaction";
        return { sessionState: "not-in-transaction" };
      });
      await withLocalCore(
        (real) => ({
          ...real,
          executeCall: async () => {
            throw new Error("execute host fault before answer");
          },
        }),
        async () => {
          const rExecReject = await confirmAndApply({
            connection: inlineConnection({ id: "p7-exec-reject-tx" }),
            sql: WRAPPED_DDL,
          });
          expect(rExecReject.applyRes.status).toBe(200);
          const b = await parseResponseJSON<MigrationResponse>(rExecReject.applyRes);
          expect(b.status).toBe("rolled_back");
          expect(b.notExecutedStatements).toEqual([]);
        },
      );
      await clearProviderCache();

      // 7. A host that is gone once the decision was recorded still leaves the outcome event, its sink broken or not
      const realCore = hostCore();
      for (const sinkBroken of [false, true]) {
        getServerAuditBuffer().clear();
        transactions.mockImplementationOnce(async () => {
          forgetHostCore();
          return { sessionState: "not-in-transaction" };
        });
        let written = 0;
        const logSpy = spyOn(console, "log").mockImplementation((line: unknown) => {
          if (!String(line).includes('"schema_migration"')) return;
          written += 1;
          if (sinkBroken && written === 2) throw new Error("audit sink down");
        });
        try {
          const id = `p7-host-gone-${sinkBroken}`;
          const gone = await confirmAndApply({ connection: inlineConnection({ id }), sql: WRAPPED_DDL });
          expect(gone.applyRes.status).toBe(500);
          // It had started, so the answer does not claim that nothing was sent.
          expect(await parseResponseJSON<object>(gone.applyRes)).toMatchObject({ outcome: "unknown" });
          expect(written).toBe(2);
          const outcomes = getServerAuditBuffer()
            .getAll()
            .filter((e) => e.type === "schema_migration" && e.reason === "schema_migration_outcome_unknown");
          expect(outcomes).toHaveLength(1);
        } finally {
          logSpy.mockRestore();
          forgetHostCore();
          installHostCore(realCore, "test");
        }
      }
    } finally {
      openRefinement = undefined;
      errLog.mockRestore();
      warn.mockRestore();
      await clearProviderCache();
    }
  });
});

describe("rollback-only schema migration", () => {
  const sql = "CREATE TABLE a(id int); ALTER TABLE a ADD b int; DROP TABLE a;";
  for (const type of ["mysql", "db2"])
    test("refuses the declared DDL strategy of " + type, async () => {
      const catalog = await servingCommittedPackageOver("provider-" + type, PG_IMPL as ProviderImpl<unknown>);
      forgetServerCatalog();
      installServerCatalog(catalog);
      try {
        const { offerRes } = await confirmAndApply({ ...request, connection: inlineConnection({ type }) });
        expect(offerRes.status).toBe(409);
        expect(opens).not.toHaveBeenCalled();
      } finally {
        forgetServerCatalog();
        installServerCatalog(baseCatalog);
      }
    });
  const request = { connection: inlineConnection(), mode: "dry-run", sourceConnectionId: "inline-pg", sql };
  test("success times every unit and rolls back exactly once", async () => {
    const { applyRes } = await confirmAndApply(request);
    expect(callLog).toEqual([
      "tx:state",
      "tx:begin",
      "exec:CREATE TABLE a(id int)",
      "exec:ALTER TABLE a ADD b int",
      "exec:DROP TABLE a",
      "tx:rollback",
    ]);
    expect(await applyRes.json()).toMatchObject({
      status: "dry_run_passed",
      rollback: { outcome: "confirmed" },
      appliedStatements: [],
      schemaRefreshRecommended: false,
      dryRun: [0, 1, 2].map((index) => ({ index, status: "passed", durationMs: expect.any(Number) })),
    });
    expect(transactionOwner(transactionKey("inline-pg"))).toBeNull();
    expect(
      getServerAuditBuffer()
        .getAll()
        .filter((event) => event.type === "schema_migration")
        .map((event) => event.action),
    ).toContain("dry-run");
  });
  test("failure stops, reports the database error and rolls back earlier units", async () => {
    executes.mockImplementation(async (req) => {
      if (req.statement.startsWith("ALTER")) throw providerError("query", { message: "duplicate column" });
      return { results: [], warnings: [], executionTimeMs: 1, pageApplied: false, sessionState: txSessionState };
    });
    const { applyRes } = await confirmAndApply(request);
    expect(await applyRes.json()).toMatchObject({
      status: "rolled_back",
      rollback: { outcome: "confirmed" },
      schemaRefreshRecommended: false,
      failedStatement: { index: 1, error: expect.stringContaining("duplicate column") },
      dryRun: [{ status: "passed" }, { status: "failed", durationMs: expect.any(Number) }, { status: "not-run" }],
    });
    expect(executes).toHaveBeenCalledTimes(2);
    expect(callLog.at(-1)).toBe("tx:rollback");
  });
  test("invalid mode, wrong source, unsafe SQL and unsupported DDL never open a session", async () => {
    for (const fields of [
      { mode: "dryrun" },
      { sourceConnectionId: "another" },
      { sql: "COMMIT;" },
      { sql: "" },
      { connection: inlineConnection({ readOnly: true }) },
      { catalog: "another" },
    ]) {
      const { offerRes } = await confirmAndApply({ ...request, ...fields });
      expect(offerRes.status).toBeGreaterThanOrEqual(400);
    }
    expect(opens).not.toHaveBeenCalled();
  });
  test("confirmation is specific to the mode in both directions", async () => {
    for (const mode of ["apply", "dry-run"]) {
      const offer = await POST(post({ ...request, mode, confirmation: ASK_AS_RESULT }) as never);
      const { confirmation } = await offer.json();
      const response = await POST(
        post({
          ...request,
          mode: mode === "apply" ? "dry-run" : "apply",
          confirmation: { token: confirmation.token },
        }) as never,
      );
      expect(response.status).toBeGreaterThanOrEqual(400);
    }
    expect(opens).not.toHaveBeenCalled();
  });
  test("withdrawn transaction support never selects sequential execution", async () => {
    openRefinement = { calls: { console: { transaction: "not-offered" } } };
    expect((await confirmAndApply(request)).applyRes.status).toBe(409);
    expect(callLog).toEqual([]);
  });
  for (const state of ["unknown", "in-transaction"] as const)
    test("refuses initial " + state, async () => {
      txSessionState = state;
      expect((await confirmAndApply(request)).applyRes.status).toBe(409);
      expect(callLog).toEqual(["tx:state"]);
    });
  for (const sessionState of ["unknown", "not-in-transaction"] as const)
    test("stops when the transaction becomes " + sessionState, async () => {
      executes.mockImplementationOnce(async () => ({
        results: [],
        warnings: [],
        executionTimeMs: 1,
        pageApplied: false,
        sessionState,
      }));
      const { applyRes } = await confirmAndApply(request);
      expect(await applyRes.json()).toMatchObject({
        rollback: { outcome: "unknown" },
        schemaRefreshRecommended: true,
        appliedStatements: [],
        notExecutedStatements: [1, 2],
      });
      expect(callLog).not.toContain("tx:commit");
    });
});

describe("Dry Run recovery", () => {
  const request = {
    connection: inlineConnection(),
    mode: "dry-run",
    sourceConnectionId: "inline-pg",
    sql: WRAPPED_FOUR_STEP,
  };
  test("a failure after the transaction disappeared cannot confirm rollback", async () => {
    executes.mockImplementationOnce(async () => {
      txSessionState = "not-in-transaction";
      throw providerError("query", { message: "transaction lost" });
    });
    const { applyRes } = await confirmAndApply(request);
    expect(await applyRes.json()).toMatchObject({
      status: "interrupted",
      rollback: { attempted: false, outcome: "unknown" },
      failedStatement: { index: 0 },
    });
    expect(callLog).not.toContain("tx:rollback");
  });
  test("an unresolved server-level source is refused before opening", async () => {
    const { offerRes } = await confirmAndApply({ ...request, connection: inlineConnection({ database: "" }) });
    expect(offerRes.status).toBe(400);
    expect(opens).not.toHaveBeenCalled();
  });
  test("an accepted BEGIN that explicitly withholds state is cleaned up without executing", async () => {
    transactions.mockImplementation(async (req) => ({
      sessionState: req.action === "begin" ? "in-transaction" : "not-in-transaction",
      ...(req.action === "begin" ? { stateReported: false } : {}),
    }));
    const { applyRes } = await confirmAndApply(request);
    expect(await applyRes.json()).toMatchObject({ status: "failed", notExecutedStatements: [0, 1, 2, 3] });
    expect(executes).not.toHaveBeenCalled();
    expect(transactions.mock.calls.map(([req]) => req.action)).toContain("rollback");
  });
  test("an unsuccessful rollback leaves the open transaction with its owner", async () => {
    const key = transactionKey("inline-pg");
    transactions.mockImplementation(async (req) => {
      if (req.action === "begin") txSessionState = "in-transaction";
      return { sessionState: txSessionState };
    });
    try {
      const { applyRes } = await confirmAndApply(request);
      expect(await applyRes.json()).toMatchObject({
        status: "rollback_failed",
        rollback: { outcome: "failed" },
        schemaRefreshRecommended: true,
      });
      expect(transactionOwner(key)?.migrating).toBeFalsy();
      expect(transactionOwner(key)).not.toBeNull();
    } finally {
      releaseTransaction(key);
    }
  });
});

test("the overall Dry Run deadline also stops a series of immediate answers without a timer tick", async () => {
  const connection = inlineConnection({ queryTimeout: 100 });
  executes.mockImplementation(async () => {
    Bun.sleepSync(60);
    return { results: [], warnings: [], executionTimeMs: 60, pageApplied: false, sessionState: txSessionState };
  });
  const { applyRes } = await confirmAndApply({
    connection,
    mode: "dry-run",
    sourceConnectionId: connection.id,
    sql: WRAPPED_FOUR_STEP,
  });
  expect(await applyRes.json()).toMatchObject({
    timedOut: true,
    rollback: { outcome: "confirmed" },
    notExecutedStatements: [2, 3],
  });
  expect(callLog.at(-1)).toBe("tx:rollback");
});

test("Dry Run refuses calls outside the table migration surface", async () => {
  const connection = inlineConnection();
  for (const sql of ["CALL procedure_name();", "SELECT 1;", "CREATE TABLE a(id int); SELECT 1;"]) {
    const { offerRes } = await confirmAndApply({ connection, mode: "dry-run", sourceConnectionId: connection.id, sql });
    expect(offerRes.status).toBe(400);
  }
  expect(opens).not.toHaveBeenCalled();
});

test("Dry Run refuses unseparated trailing SQL Server procedure calls before opening a session", async () => {
  const catalog = await servingCommittedPackageOver("provider-mssql", PG_IMPL as ProviderImpl<unknown>);
  forgetServerCatalog();
  installServerCatalog(catalog);
  try {
    const connection = inlineConnection({ type: "mssql" });
    for (const sql of [
      "CREATE TABLE [a] (id int) EXEC dbo.some_procedure",
      "BEGIN TRANSACTION;\nCREATE TABLE [a] (id int) EXEC dbo.some_procedure;\nCOMMIT;",
      "CREATE TABLE [a] (id int) dbo.some_procedure",
      "ALTER TABLE [a] ADD [b] INT EXEC dbo.some_procedure",
      "DROP TABLE [a] EXEC dbo.some_procedure",
      "CREATE INDEX [ix] ON [a] ([id]) EXEC dbo.some_procedure",
    ]) {
      const { offerRes } = await confirmAndApply({
        connection,
        mode: "dry-run",
        sourceConnectionId: connection.id,
        sql,
      });
      expect(offerRes.status).toBe(400);
    }
    expect(opens).not.toHaveBeenCalled();
    expect(executes).not.toHaveBeenCalled();
  } finally {
    await clearProviderCache();
    forgetServerCatalog();
    installServerCatalog(baseCatalog);
  }
});

test("Dry Run reports provider batches and times each batch once", async () => {
  const catalog = await servingCommittedPackageOver("provider-mssql", PG_IMPL as ProviderImpl<unknown>);
  forgetServerCatalog();
  installServerCatalog(catalog);
  try {
    const connection = inlineConnection({ type: "mssql" });
    const sql = [
      "BEGIN TRANSACTION;",
      "CREATE TABLE [a] (id int);",
      "CREATE UNIQUE INDEX [ix] ON [a] (id);",
      "GO",
      "DROP TABLE [a];",
      "COMMIT;",
    ].join("\n");
    const { applyRes } = await confirmAndApply({ connection, mode: "dry-run", sourceConnectionId: connection.id, sql });
    expect(await applyRes.json()).toMatchObject({
      unit: "batch",
      status: "dry_run_passed",
      statementCount: 2,
      dryRun: [{ status: "passed" }, { status: "passed" }],
    });
    expect(executes).toHaveBeenCalledTimes(2);
    expect(callLog.at(-1)).toBe("tx:rollback");
  } finally {
    await clearProviderCache();
    forgetServerCatalog();
    installServerCatalog(baseCatalog);
  }
});

test("Dry Run never uses or rolls back an editor transaction that claimed the session during BEGIN", async () => {
  const connection = inlineConnection({ id: "editor-race" });
  const key = transactionKey("editor-race");
  transactions.mockImplementation(async (req) => {
    callLog.push("tx:" + req.action);
    if (req.action === "begin") {
      claimTransaction(key, "editor");
      txSessionState = "in-transaction";
    }
    return { sessionState: txSessionState };
  });
  try {
    const { applyRes } = await confirmAndApply({
      connection,
      mode: "dry-run",
      sourceConnectionId: connection.id,
      sql: WRAPPED_DDL,
    });
    expect(callLog).toEqual(["tx:state", "tx:begin"]);
    expect(await applyRes.json()).toMatchObject({ status: "interrupted", notExecutedStatements: [0] });
    expect(transactionOwner(key)?.principal).toBe("editor");
  } finally {
    releaseTransaction(key);
  }
});

test("Dry Run stops if the owner changes during a unit and does not end the new transaction", async () => {
  const connection = inlineConnection({ id: "changed-owner" });
  const key = transactionKey("changed-owner");
  executes.mockImplementationOnce(async () => {
    claimTransaction(key, "editor");
    return { results: [], warnings: [], executionTimeMs: 1, pageApplied: false, sessionState: "in-transaction" };
  });
  try {
    const { applyRes } = await confirmAndApply({
      connection,
      mode: "dry-run",
      sourceConnectionId: connection.id,
      sql: WRAPPED_FOUR_STEP,
    });
    expect(executes).toHaveBeenCalledTimes(1);
    expect(await applyRes.json()).toMatchObject({
      status: "interrupted",
      unconfirmedStatements: [0],
      notExecutedStatements: [1, 2, 3],
    });
    expect(callLog).not.toContain("tx:rollback");
    expect(transactionOwner(key)?.principal).toBe("editor");
  } finally {
    releaseTransaction(key);
  }
});

describe("Dry Run execution timeout classification", () => {
  const sql = "CREATE TABLE a(id int); ALTER TABLE a ADD b int; DROP TABLE a;";

  test("a SQL error before the deadline is not reported as a timeout when rollback finishes past the deadline", async () => {
    let now = 1_000;
    const perfSpy = spyOn(performance, "now").mockImplementation(() => now);
    const connection = inlineConnection({ id: "sql-error-slow-rollback", queryTimeout: 500 });
    try {
      executes.mockImplementation(async (req) => {
        callLog.push(`exec:${req.statement}`);
        if (req.statement.startsWith("ALTER")) {
          now = 1_100;
          throw providerError("query", { message: "duplicate column" });
        }
        return { results: [], warnings: [], executionTimeMs: 1, pageApplied: false, sessionState: txSessionState };
      });
      transactions.mockImplementation(async (req) => {
        callLog.push(`tx:${req.action}`);
        if (req.action === "begin") txSessionState = "in-transaction";
        if (req.action === "rollback") {
          // Rollback cleanup crosses the 500ms execution deadline.
          now = 1_700;
          txSessionState = "not-in-transaction";
        }
        return { sessionState: txSessionState };
      });
      const { applyRes } = await confirmAndApply({
        connection,
        mode: "dry-run",
        sourceConnectionId: connection.id,
        sql,
      });
      const body = await parseResponseJSON<MigrationResponse>(applyRes);
      expect(body).toMatchObject({
        status: "rolled_back",
        failedStatement: { index: 1, error: expect.stringContaining("duplicate column") },
        rollback: { attempted: true, outcome: "confirmed" },
        notExecutedStatements: [2],
        schemaRefreshRecommended: false,
      });
      expect(body.timedOut).toBeUndefined();
      const [, outcome] = getServerAuditBuffer()
        .getAll()
        .filter((event) => event.type === "schema_migration");
      expect(outcome).toMatchObject({ result: "failure", reason: "schema_migration_rolled_back" });
    } finally {
      perfSpy.mockRestore();
    }
  });

  test("caller cancellation before the deadline is not reported as a timeout when rollback finishes past the deadline", async () => {
    let now = 2_000;
    let abortOnReturn = false;
    const ac = new AbortController();
    const perfSpy = spyOn(performance, "now").mockImplementation(() => {
      if (abortOnReturn) {
        abortOnReturn = false;
        now = 2_050;
        ac.abort();
      }
      return now;
    });
    const connection = inlineConnection({ id: "cancel-slow-rollback", queryTimeout: 500 });
    try {
      executes.mockImplementationOnce(async () => {
        abortOnReturn = true;
        return { results: [], warnings: [], executionTimeMs: 1, pageApplied: false, sessionState: txSessionState };
      });
      transactions.mockImplementation(async (req) => {
        if (req.action === "begin") txSessionState = "in-transaction";
        if (req.action === "rollback") {
          now = 2_700;
          txSessionState = "not-in-transaction";
        }
        return { sessionState: txSessionState };
      });
      const offerRes = await POST(
        post({
          connection,
          mode: "dry-run",
          sourceConnectionId: connection.id,
          sql,
          confirmation: ASK_AS_RESULT,
        }) as never,
      );
      const { token } = (await parseResponseJSON<{ confirmation: { token: string } }>(offerRes)).confirmation;
      const req = new Request("http://localhost/api/db/schema-migration", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          connection,
          mode: "dry-run",
          sourceConnectionId: connection.id,
          sql,
          confirmation: { token },
        }),
        signal: ac.signal,
      });
      const body = await parseResponseJSON<MigrationResponse>(await POST(req as never));
      expect(body).toMatchObject({
        status: "rolled_back",
        rollback: { attempted: true, outcome: "confirmed" },
        notExecutedStatements: [1, 2],
      });
      expect(body.timedOut).toBeUndefined();
    } finally {
      perfSpy.mockRestore();
    }
  });

  test("successful execution whose rollback crosses the deadline and fails reports rollback_failed without timedOut", async () => {
    let now = 3_000;
    const perfSpy = spyOn(performance, "now").mockImplementation(() => now);
    const connection = inlineConnection({ id: "passed-rollback-failed", queryTimeout: 500 });
    const key = transactionKey(connection.id as string);
    try {
      transactions.mockImplementation(async (req) => {
        if (req.action === "begin") txSessionState = "in-transaction";
        if (req.action === "rollback") {
          now = 3_700;
          return { sessionState: "in-transaction" };
        }
        return { sessionState: txSessionState };
      });
      const { applyRes } = await confirmAndApply({
        connection,
        mode: "dry-run",
        sourceConnectionId: connection.id,
        sql,
      });
      const body = await parseResponseJSON<MigrationResponse>(applyRes);
      expect(body).toMatchObject({
        status: "rollback_failed",
        rollback: { attempted: true, outcome: "failed" },
        schemaRefreshRecommended: true,
      });
      expect(body.timedOut).toBeUndefined();
    } finally {
      perfSpy.mockRestore();
      releaseTransaction(key);
    }
  });

  test("a genuine execution deadline expiry during a unit reports timedOut and keeps ownership until settlement", async () => {
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    const connection = inlineConnection({ id: "real-timeout-unanswered", queryTimeout: 50 });
    const key = transactionKey(connection.id as string);
    let releaseHungCall: () => void = () => {};
    try {
      executes.mockImplementationOnce(
        () =>
          new Promise<ExecuteAnswer>((resolve) => {
            releaseHungCall = () =>
              resolve({
                results: [],
                warnings: [],
                executionTimeMs: 100,
                pageApplied: false,
                sessionState: txSessionState,
              });
          }),
      );
      const { applyRes } = await confirmAndApply({
        connection,
        mode: "dry-run",
        sourceConnectionId: connection.id,
        sql,
      });
      const body = await parseResponseJSON<MigrationResponse>(applyRes);
      expect(body).toMatchObject({
        status: "interrupted",
        timedOut: true,
        rollback: { attempted: false, outcome: "unknown" },
        unansweredStatements: [{ index: 0 }],
        notExecutedStatements: [1, 2],
      });
      // Session remains owned until the unanswered provider call settles and deferred rollback runs.
      expect(transactionOwner(key)).not.toBeNull();
      releaseHungCall();
      await untilFree(key);
      expect(callLog.at(-1)).toBe("tx:rollback");
      expect(txSessionState).toBe("not-in-transaction");
    } finally {
      releaseHungCall();
      warn.mockRestore();
    }
  });
});
