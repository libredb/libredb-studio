/**
 * Security, connection resolution, permission, validation, and HMAC confirmation tests for
 * `POST /api/db/schema-migration` (Phase A).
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
import { clearProviderCache } from "@/lib/db/factory";
import { forgetServerCatalog, installServerCatalog, servedEngineRecord } from "@/lib/db/server-catalog";
import {
  claimTransaction,
  finishOwnerCall,
  releaseTransaction,
  startOwnerCall,
  transactionKey,
} from "@/lib/api/transaction-ownership";
import { recordGovernanceSnapshot, resetGovernanceState } from "@/lib/governance/state";
import { logger } from "@/lib/logger";
import { ownConnectionsStore } from "@/lib/own-connections/store";
import { ownConnectionsOwnerKey } from "@/lib/storage/owner-key";
import { createHostCore, type HostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, hostCore, installHostCore } from "@/lib/provider-host/instance";
import { resetCache as resetSeedCache } from "@/lib/seed";
import { SeedConnectionError } from "@/lib/seed/resolve-connection";
import { resetStorageEncryptionKey } from "@/lib/storage/encryption";
import { closeStorageProvider } from "@/lib/storage/factory";
import type { DatabaseConnection } from "@/lib/types";
import { servingCommittedPackageOver, withCatalogInPlaceOf } from "../../helpers/committed-package-catalog";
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
    return { sessionState: "in-transaction", stateReported: true };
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
      return { sessionState: "in-transaction", stateReported: true };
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

describe("POST /api/db/schema-migration: Phase A security & validation gates", () => {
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
    await storeResult.store.initialize();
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
  message?: string;
  error?: string;
}

describe("POST /api/db/schema-migration: Phase B open-transaction guards", () => {
  test("refuses migration (409) before any statement runs when a tracked user transaction is already open", async () => {
    const conn = inlineConnection({ id: "open-tx-conn" });
    const key = transactionKey("open-tx-conn", undefined, undefined);
    claimTransaction(key, "bob");
    txSessionState = "in-transaction";
    try {
      const offerRes = await POST(post({ connection: conn, sql: SAFE_DDL, confirmation: ASK_AS_RESULT }) as never);
      const { token } = (await parseResponseJSON<{ confirmation: { token: string } }>(offerRes)).confirmation;
      const res = await POST(post({ connection: conn, sql: SAFE_DDL, confirmation: { token } }) as never);
      expect(res.status).toBe(409);
      expect(callLog.filter((c) => c === "tx:begin" || c.startsWith("exec:"))).toEqual([]);
    } finally {
      releaseTransaction(key);
    }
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

describe("POST /api/db/schema-migration: Phase B transactional DDL execution", () => {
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
      schemaRefreshRecommended: false,
    });
    expect(JSON.stringify(body)).not.toContain("super-secret-db-password");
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
          return { sessionState: "in-transaction", stateReported: true };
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
          return { sessionState: "in-transaction", stateReported: true };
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
          return { sessionState: "in-transaction", stateReported: true };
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

describe("POST /api/db/schema-migration: Phase B sequential fallback & partial application", () => {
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
        rollback: { attempted: false, outcome: "unknown" },
        schemaRefreshRecommended: true,
      });
    } finally {
      errLog.mockRestore();
      await clearProviderCache();
      forgetServerCatalog();
      installServerCatalog(baseCatalog);
    }
  });
});

describe("POST /api/db/schema-migration: Phase C schema_migration audit & governance query events", () => {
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

  test("outcome audit sink failure preserves completed DB execution status and reports auditWarning", async () => {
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
      const body = await parseResponseJSON<MigrationResponse & { auditWarning?: string }>(res);
      expect(body.status).toBe("applied");
      expect(body.appliedStatements).toEqual([0]);
      expect(body.auditWarning).toBeTruthy();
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

describe("POST /api/db/schema-migration edge & uncertainty resilience", () => {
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
      expect(b2.message).toContain("verified transaction");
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
        return { sessionState: "in-transaction", stateReported: true };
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
        return { sessionState: "in-transaction", stateReported: true };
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
        return { sessionState: "in-transaction", stateReported: true };
      }
      if (req.action === "commit") {
        txSessionState = "not-in-transaction";
        throw providerError("query", { message: "deadlock victim on COMMIT" });
      }
      return { sessionState: "not-in-transaction" };
    });
    const commitDead = await confirmAndApply({ connection: inlineConnection(), sql: TWO_DDL });
    const cDead = await parseResponseJSON<{ status: string; schemaRefreshRecommended: boolean }>(commitDead.applyRes);
    expect(cDead.status).toBe("failed");
    expect(cDead.schemaRefreshRecommended).toBe(true);

    // 3. COMMIT answered still in-transaction -> triggers rollbackTransactionalMigration
    transactions.mockImplementation(async (req) => {
      if (req.action === "state") return { sessionState: "not-in-transaction" };
      if (req.action === "begin") {
        txSessionState = "in-transaction";
        return { sessionState: "in-transaction", stateReported: true };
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
        return { sessionState: "in-transaction", stateReported: true };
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
        return { sessionState: "in-transaction", stateReported: true };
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
        return { sessionState: "in-transaction", stateReported: true };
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

describe("POST /api/db/schema-migration: Phase 1 (C5) session concurrency, cleanup & audit resilience", () => {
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

  test("serializes concurrent migration requests against the same session and releases lock afterwards", async () => {
    const conn = inlineConnection({ id: "conc-mig-1" });
    const stmtReached = Promise.withResolvers<void>();
    const releaseStmt = Promise.withResolvers<void>();
    const tok1 = await mintTokenFor(conn, WRAPPED_DDL);
    currentSession = SESSION_USER;
    const tok2 = await mintTokenFor(conn, WRAPPED_DDL);
    currentSession = SESSION_ADMIN;

    let call = 0;
    executes.mockImplementation(async (req) => {
      call += 1;
      callLog.push(`exec:${req.statement}`);
      if (call === 1) {
        stmtReached.resolve();
        await releaseStmt.promise;
      }
      return {
        results: [],
        warnings: [],
        executionTimeMs: 1,
        pageApplied: false,
        ...(req.transaction ? { sessionState: txSessionState } : {}),
      };
    });

    const firstReq = POST(post({ connection: conn, sql: WRAPPED_DDL, confirmation: tok1 }) as never);
    await stmtReached.promise;

    // Concurrent second request (and even another non-governed user sharing this session) must get 409 without touching DB
    const logLenBeforeSecond = callLog.length;
    currentSession = SESSION_USER;
    const secondRes = await POST(post({ connection: conn, sql: WRAPPED_DDL, confirmation: tok2 }) as never);
    expect(secondRes.status).toBe(409);
    expect(await parseResponseJSON<{ code: string }>(secondRes)).toMatchObject({
      code: ApiErrorCode.TRANSACTION_NOT_OWNED,
    });
    expect(callLog.length).toBe(logLenBeforeSecond);

    currentSession = SESSION_ADMIN;
    releaseStmt.resolve();
    const firstRes = await firstReq;
    expect(firstRes.status).toBe(200);
    expect((await parseResponseJSON<MigrationResponse>(firstRes)).status).toBe("applied");

    // Lock is released once the first migration finishes
    const third = await confirmAndApply({ connection: conn, sql: WRAPPED_DDL });
    expect(third.applyRes.status).toBe(200);
  });

  test("coordinates exclusive access with /api/db/query and /api/db/multi-query in both directions", async () => {
    const conn = inlineConnection({ id: "conc-query-1" });
    const migReached = Promise.withResolvers<void>();
    const releaseMig = Promise.withResolvers<void>();
    const tok = await mintTokenFor(conn, WRAPPED_DDL);

    executes.mockImplementationOnce(async (req) => {
      callLog.push(`exec:mig:${req.statement}`);
      migReached.resolve();
      await releaseMig.promise;
      return {
        results: [],
        warnings: [],
        executionTimeMs: 1,
        pageApplied: false,
        ...(req.transaction ? { sessionState: txSessionState } : {}),
      };
    });

    const migPromise = POST(post({ connection: conn, sql: WRAPPED_DDL, confirmation: tok }) as never);
    await migReached.promise;

    // While migration is active, /api/db/query and /api/db/multi-query must refuse 409 before opening/executing
    const blockedQuery = await queryPOST(
      createMockRequest("/api/db/query", {
        method: "POST",
        body: { connection: conn, sql: "SELECT 1" },
      }) as never,
    );
    expect(blockedQuery.status).toBe(409);
    expect(await parseResponseJSON<{ code: string }>(blockedQuery)).toMatchObject({
      code: ApiErrorCode.TRANSACTION_CALL_RUNNING,
    });

    const blockedMulti = await multiQueryPOST(
      createMockRequest("/api/db/multi-query", {
        method: "POST",
        body: { connection: conn, sql: "SELECT 1; SELECT 2;" },
      }) as never,
    );
    expect(blockedMulti.status).toBe(409);
    expect(endScopes).not.toHaveBeenCalled();

    releaseMig.resolve();
    expect((await migPromise).status).toBe(200);

    // Reverse direction: while an editor query is in flight on the session, migration refuses 409 and releases nothing early
    const qReached = Promise.withResolvers<void>();
    const releaseQ = Promise.withResolvers<void>();
    executes.mockImplementationOnce(async (req) => {
      callLog.push(`exec:query:${req.statement}`);
      qReached.resolve();
      await releaseQ.promise;
      return { results: [], warnings: [], executionTimeMs: 1, pageApplied: false };
    });

    const slowQuery = queryPOST(
      createMockRequest("/api/db/query", {
        method: "POST",
        body: { connection: conn, sql: "SELECT 1" },
      }) as never,
    );
    await qReached.promise;

    const tokDuringQ = await mintTokenFor(conn, WRAPPED_DDL);
    const migDuringQ = await POST(post({ connection: conn, sql: WRAPPED_DDL, confirmation: tokDuringQ }) as never);
    expect(migDuringQ.status).toBe(409);
    expect(await parseResponseJSON<{ code: string }>(migDuringQ)).toMatchObject({
      code: ApiErrorCode.TRANSACTION_CALL_RUNNING,
    });

    releaseQ.resolve();
    expect((await slowQuery).status).toBe(200);

    const afterQ = await confirmAndApply({ connection: conn, sql: WRAPPED_DDL });
    expect(afterQ.applyRes.status).toBe(200);
  });

  test("refuses migration while an earlier transaction status probe is still reading the session", async () => {
    const conn = inlineConnection({ id: "conc-status" });
    const reading = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    transactions.mockImplementationOnce(async () => {
      reading.resolve();
      await resume.promise;
      return { sessionState: "not-in-transaction" };
    });
    const status = transactionPOST(
      createMockRequest("/api/db/transaction", {
        method: "POST",
        body: { connection: conn, action: "status" },
      }) as never,
    );
    await reading.promise;
    try {
      const confirmation = await mintTokenFor(conn, WRAPPED_DDL);
      const response = await POST(post({ connection: conn, sql: WRAPPED_DDL, confirmation }) as never);
      expect(response.status).toBe(409);
      expect(transactions).toHaveBeenCalledTimes(1);
    } finally {
      resume.resolve();
      await status;
    }
    expect((await confirmAndApply({ connection: conn, sql: WRAPPED_DDL })).applyRes.status).toBe(200);
  });

  test("coordinates exclusive access with /api/db/transaction including in-flight BEGIN and status", async () => {
    const conn = inlineConnection({ id: "conc-tx-1" });

    // 1. While /api/db/transaction BEGIN is in flight (before claimTransaction completes), migration refuses 409
    const beginReached = Promise.withResolvers<void>();
    const releaseBegin = Promise.withResolvers<void>();
    transactions.mockImplementation(async (req) => {
      callLog.push(`tx:${req.action}`);
      if (req.action === "state") return { sessionState: txSessionState };
      if (req.action === "begin") {
        beginReached.resolve();
        await releaseBegin.promise;
        txSessionState = "in-transaction";
        return { sessionState: "in-transaction", stateReported: true };
      }
      txSessionState = "not-in-transaction";
      return { sessionState: "not-in-transaction" };
    });

    const txBeginPromise = transactionPOST(
      createMockRequest("/api/db/transaction", {
        method: "POST",
        body: { connection: conn, action: "begin" },
      }) as never,
    );
    await beginReached.promise;

    const tokWhileBegin = await mintTokenFor(conn, WRAPPED_DDL);
    const migWhileBegin = await POST(
      post({ connection: conn, sql: WRAPPED_DDL, confirmation: tokWhileBegin }) as never,
    );
    expect(migWhileBegin.status).toBe(409);
    expect(await parseResponseJSON<{ code: string }>(migWhileBegin)).toMatchObject({
      code: ApiErrorCode.TRANSACTION_CALL_RUNNING,
    });

    releaseBegin.resolve();
    expect((await txBeginPromise).status).toBe(200);
    // Cleanly roll back interactive tx
    expect(
      (
        await transactionPOST(
          createMockRequest("/api/db/transaction", {
            method: "POST",
            body: { connection: conn, action: "rollback" },
          }) as never,
        )
      ).status,
    ).toBe(200);

    // 2. While migration runs, /api/db/transaction mutating actions refuse 409 and status does not probe live session
    transactions.mockImplementation(async (req) => {
      callLog.push(`tx:${req.action}`);
      if (req.action === "state") return { sessionState: txSessionState };
      if (req.action === "begin") {
        txSessionState = "in-transaction";
        return { sessionState: "in-transaction", stateReported: true };
      }
      txSessionState = "not-in-transaction";
      return { sessionState: "not-in-transaction" };
    });

    const migStmtReached = Promise.withResolvers<void>();
    const releaseMigStmt = Promise.withResolvers<void>();
    executes.mockImplementationOnce(async (req) => {
      migStmtReached.resolve();
      await releaseMigStmt.promise;
      return {
        results: [],
        warnings: [],
        executionTimeMs: 1,
        pageApplied: false,
        ...(req.transaction ? { sessionState: txSessionState } : {}),
      };
    });

    const tokDuringMig = await mintTokenFor(conn, WRAPPED_DDL);
    const activeMig = POST(post({ connection: conn, sql: WRAPPED_DDL, confirmation: tokDuringMig }) as never);
    await migStmtReached.promise;

    const txStateCallsBeforeStatus = transactions.mock.calls.length;
    const statusDuringMig = await transactionPOST(
      createMockRequest("/api/db/transaction", {
        method: "POST",
        body: { connection: conn, action: "status" },
      }) as never,
    );
    expect(statusDuringMig.status).toBe(200);
    expect(await parseResponseJSON<{ inTransaction: boolean | null }>(statusDuringMig)).toMatchObject({
      inTransaction: null,
    });
    expect(transactions.mock.calls.length).toBe(txStateCallsBeforeStatus);

    const beginDuringMig = await transactionPOST(
      createMockRequest("/api/db/transaction", {
        method: "POST",
        body: { connection: conn, action: "begin" },
      }) as never,
    );
    expect(beginDuringMig.status).toBe(409);

    releaseMigStmt.resolve();
    expect((await activeMig).status).toBe(200);
  });

  test("releases exclusive session lock across every failure exit path (503 admission, open, state probe, PLAN audit, abort)", async () => {
    const conn = inlineConnection({ id: "lock-release-conn" });
    const errLog = spyOn(logger, "error").mockImplementation(() => {});
    try {
      // 1. Admission refusal (503)
      const admitSpy = spyOn(admission, "admitQueryExecution").mockImplementationOnce(() => {
        throw new SeedConnectionError("sink down", 503, ApiErrorCode.AUDIT_UNAVAILABLE);
      });
      const r1 = await confirmAndApply({ connection: conn, sql: WRAPPED_DDL });
      expect(r1.applyRes.status).toBe(503);
      admitSpy.mockRestore();

      // 2. Provider open failure
      opens.mockImplementationOnce(() => {
        throw providerError("connection", { message: "open failed" });
      });
      const r2 = await confirmAndApply({ connection: conn, sql: WRAPPED_DDL });
      expect(r2.applyRes.status).toBe(503);

      // 3. Transaction state probe throws
      transactions.mockImplementationOnce(async () => {
        throw providerError("query", { message: "state query error" });
      });
      const r3 = await confirmAndApply({ connection: conn, sql: WRAPPED_DDL });
      expect(r3.applyRes.status).toBe(400);

      // 4. Decision audit sink failure
      const logSpy = spyOn(console, "log").mockImplementation(() => {
        throw new Error("audit sink full");
      });
      const r4 = await confirmAndApply({ connection: conn, sql: WRAPPED_DDL });
      expect(r4.applyRes.status).toBe(500);
      logSpy.mockRestore();

      // 5. After every single failure path above, the session lock is released and a valid migration succeeds
      const r5 = await confirmAndApply({ connection: conn, sql: WRAPPED_DDL });
      expect(r5.applyRes.status).toBe(200);
      expect((await parseResponseJSON<MigrationResponse>(r5.applyRes)).status).toBe("applied");
    } finally {
      errLog.mockRestore();
    }
  });

  test("executeSequential preserves appliedStatements and emits outcome audit when script.end() rejects", async () => {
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

  test("executeSequential reports uncertainty honestly when script.end() reports still-open or unknown openTransaction", async () => {
    openRefinement = { calls: { console: { transaction: "not-offered" } } };
    try {
      const pgConn = inlineConnection({ id: "seq-end-state" });
      for (const state of ["still-open", "unknown"] as const) {
        getServerAuditBuffer().clear();
        await withCore(
          (real) => ({
            ...real,
            endScopeCall: async () => ({
              kind: "answered" as const,
              openTransaction: state as never,
            }),
          }),
          async () => {
            const { applyRes } = await confirmAndApply({ connection: pgConn, sql: SAFE_DDL });
            expect(applyRes.status).toBe(200);
            const body = await parseResponseJSON<MigrationResponse>(applyRes);
            expect(body.status).toBe("interrupted");
            expect(body.appliedStatements).toEqual([0]);
            expect(body.schemaRefreshRecommended).toBe(true);
            expect(body.rollback.outcome).toBe("unknown");

            const events = getServerAuditBuffer()
              .getAll()
              .filter((e) => e.correlationId === body.correlationId);
            expect(events).toHaveLength(2);
            expect(events[1]).toMatchObject({ result: "failure", reason: "schema_migration_outcome_unknown" });
          },
        );
      }
    } finally {
      openRefinement = undefined;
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

describe("Phase 6 reporting & edge-case resilience", () => {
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
          return { sessionState: "in-transaction", stateReported: true };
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
        assertBody: (b: MigrationResponse & { auditWarning?: string }) => {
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
            if (req.action === "state") return { sessionState: "not-in-transaction" };
            if (req.action === "begin") {
              txSessionState = "in-transaction";
              return { sessionState: "in-transaction", stateReported: true };
            }
            if (req.action === "rollback") throw providerError("query", { message: "rb refused" });
            return { sessionState: "not-in-transaction" };
          });
        },
        assertBody: (b: MigrationResponse & { auditWarning?: string }) => {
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
        assertBody: (b: MigrationResponse & { auditWarning?: string }) => {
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
              return { sessionState: "in-transaction", stateReported: true };
            }
            if (req.action === "commit") return { sessionState: "unknown" };
            return { sessionState: "not-in-transaction" };
          });
        },
        assertBody: (b: MigrationResponse & { auditWarning?: string }) => {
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
          return { sessionState: "in-transaction", stateReported: true };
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
        const body = await parseResponseJSON<MigrationResponse & { auditWarning?: string }>(res);
        expect(body.auditWarning, s.name).toBeTruthy();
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
          endScopeCall: async () => ({ kind: "answered" as const, openTransaction: "rolled-back" as never }),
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
          return { sessionState: "in-transaction", stateReported: true };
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
          return { sessionState: "in-transaction", stateReported: true };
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
          return { sessionState: "in-transaction", stateReported: true };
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

      // 6. executeSequential: statement failure + endScopeCall reporting "still-open" combines messages cleanly
      openRefinement = { calls: { console: { transaction: "not-offered" } } };
      executes.mockImplementationOnce(async () => {
        throw providerError("query", { message: "bad table def" });
      });
      await withLocalCore(
        (real) => ({
          ...real,
          endScopeCall: async () => ({ kind: "answered" as const, openTransaction: "still-open" as never }),
        }),
        async () => {
          const rSeqFailEnd = await confirmAndApply({
            connection: inlineConnection({ id: "p7-seq-fail-end" }),
            sql: SAFE_DDL,
          });
          expect(rSeqFailEnd.applyRes.status).toBe(200);
          const body = await parseResponseJSON<MigrationResponse>(rSeqFailEnd.applyRes);
          expect(body.status).toBe("interrupted");
          expect(body.failedStatement?.index).toBe(0);
        },
      );
      openRefinement = undefined;
      await clearProviderCache();

      // 7. Unexpected executeCall host rejection inside tx before unitRan passes unknownStatement to rollback
      txSessionState = "not-in-transaction";
      transactions.mockImplementation(async (req) => {
        if (req.action === "state") return { sessionState: txSessionState };
        if (req.action === "begin") {
          txSessionState = "in-transaction";
          return { sessionState: "in-transaction", stateReported: true };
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

      // 8. Mid-request host failure after PLAN recorded (forgetHostCore during begin) triggers route catch fallback audit
      const realCore = hostCore();
      getServerAuditBuffer().clear();
      transactions.mockImplementationOnce(async () => ({ sessionState: "not-in-transaction" }));
      transactions.mockImplementationOnce(async () => {
        forgetHostCore();
        return { sessionState: "in-transaction", stateReported: true };
      });
      try {
        const rFallback = await confirmAndApply({
          connection: inlineConnection({ id: "p7-route-fallback-host" }),
          sql: WRAPPED_DDL,
        });
        expect(rFallback.applyRes.status).toBe(500);
        const fbEvents = getServerAuditBuffer()
          .getAll()
          .filter((e) => e.type === "schema_migration" && e.reason === "schema_migration_outcome_unknown");
        expect(fbEvents).toHaveLength(1);
      } finally {
        forgetHostCore();
        installHostCore(realCore, "test");
      }

      // Same fallback catch ALSO isolates a second audit-sink failure during fallback logging
      getServerAuditBuffer().clear();
      transactions.mockImplementationOnce(async () => ({ sessionState: "not-in-transaction" }));
      transactions.mockImplementationOnce(async () => {
        forgetHostCore();
        return { sessionState: "in-transaction", stateReported: true };
      });
      let schemaMigLogWrites = 0;
      const fbLogSpy = spyOn(console, "log").mockImplementation((line: unknown) => {
        if (String(line).includes('"schema_migration"')) {
          schemaMigLogWrites += 1;
          if (schemaMigLogWrites === 2) throw new Error("fallback audit sink down");
        }
      });
      try {
        const rFallbackAuditFail = await confirmAndApply({
          connection: inlineConnection({ id: "p7-route-fallback-audit-fail" }),
          sql: WRAPPED_DDL,
        });
        expect(rFallbackAuditFail.applyRes.status).toBe(500);
      } finally {
        fbLogSpy.mockRestore();
        forgetHostCore();
        installHostCore(realCore, "test");
      }
    } finally {
      openRefinement = undefined;
      errLog.mockRestore();
      warn.mockRestore();
      await clearProviderCache();
    }
  });
});
