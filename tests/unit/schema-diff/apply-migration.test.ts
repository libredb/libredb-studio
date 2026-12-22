/**
 * Unit tests for Phase D client-side migration execution request & confirmation risk disclosure builders.
 */
import { afterEach, describe, expect, mock, test } from "bun:test";
import { MigrationApplyError, migrationConfirmationContext } from "@/lib/schema-diff/apply-migration";
import { applySchemaMigrationRequest } from "@/lib/schema-diff/apply-migration-request";
import type { ClientEngine } from "@/lib/catalog/client-catalog";
import type { ProviderCapabilities } from "@/lib/db/types";
import type { MigrationSafetySummary } from "@/lib/schema-diff/migration-safety";
import type { DatabaseConnection } from "@/lib/types";
import { publishedClientCatalog } from "../../helpers/planted-client-catalog";

const catalog = publishedClientCatalog();
const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

function conn(overrides: Partial<DatabaseConnection> = {}): DatabaseConnection {
  return {
    id: "pg-1",
    name: "Local Postgres",
    type: "postgres",
    host: "db.local",
    port: 5432,
    database: "appdb",
    user: "postgres",
    environment: "development",
    createdAt: new Date(0),
    ...overrides,
  };
}

const SAMPLE_SUMMARY: MigrationSafetySummary = {
  statementCount: 2,
  confirmationCount: 1,
  createdTables: ["widgets"],
  alteredTables: [],
  droppedTables: ["legacy_widgets"],
  warnings: [{ kind: "dropped-table", table: "legacy_widgets" }],
};

describe("migrationConfirmationContext", () => {
  test("reports transactional DDL when provider declares wrapper, session supports transactions, and no implicit commit triggers", () => {
    const engine = catalog.engines.find((e) => e.id === "postgres") as ClientEngine;
    const caps = { supportsTransactions: true } as ProviderCapabilities;
    const ctx = migrationConfirmationContext({
      connection: conn(),
      engine,
      capabilities: caps,
      sql: 'CREATE TABLE "widgets" ("id" INT);\nDROP TABLE "legacy_widgets";',
      summary: SAMPLE_SUMMARY,
      summaryUnavailable: false,
      database: "appdb",
      schema: "public",
    });

    expect(ctx.connectionName).toBe("Local Postgres");
    expect(ctx.database).toBe("appdb");
    expect(ctx.schema).toBe("public");
    expect(ctx.transactionalDdl).toBe(true);
    expect(ctx.summary).toEqual(SAMPLE_SUMMARY);
    expect(ctx.strategyDescription.toLowerCase()).toContain("transaction");
  });

  test("warns about partial application when MySQL implicit commits apply", () => {
    const engine = catalog.engines.find((e) => e.id === "mysql") as ClientEngine;
    const caps = {
      supportsTransactions: true,
      implicitCommitStatements: ["CREATE", "ALTER", "DROP"],
      implicitCommitExceptions: [],
    } as unknown as ProviderCapabilities;
    const ctx = migrationConfirmationContext({
      connection: conn({ type: "mysql" }),
      engine,
      capabilities: caps,
      sql: "CREATE TABLE `widgets` (`id` INT); DROP TABLE `legacy_widgets`;",
      summary: SAMPLE_SUMMARY,
      summaryUnavailable: false,
    });

    expect(ctx.transactionalDdl).toBe(false);
    expect(ctx.partialApplicationRisk.toLowerCase()).toContain("statements applied");
  });

  test("warns about partial application when engine lacks transactionWrapper (DB2) or runtime transaction support (DuckDB) or capabilities are unknown", () => {
    const db2 = catalog.engines.find((e) => e.id === "db2") as ClientEngine;
    expect(
      migrationConfirmationContext({
        connection: conn({ type: "db2" }),
        engine: db2,
        capabilities: { supportsTransactions: true } as ProviderCapabilities,
        sql: "CREATE TABLE T (ID INT);",
        summary: SAMPLE_SUMMARY,
        summaryUnavailable: false,
      }).transactionalDdl,
    ).toBe(false);

    const pg = catalog.engines.find((e) => e.id === "postgres") as ClientEngine;
    expect(
      migrationConfirmationContext({
        connection: conn(),
        engine: pg,
        capabilities: { supportsTransactions: false } as ProviderCapabilities,
        sql: "CREATE TABLE T (ID INT);",
        summary: SAMPLE_SUMMARY,
        summaryUnavailable: false,
      }).transactionalDdl,
    ).toBe(false);

    expect(
      migrationConfirmationContext({
        connection: conn(),
        engine: pg,
        capabilities: undefined,
        sql: "CREATE TABLE T (ID INT);",
        summary: SAMPLE_SUMMARY,
        summaryUnavailable: false,
      }).transactionalDdl,
    ).toBe(false);

    const nonSqlEngine = { ...pg, sqlText: null } as ClientEngine;
    expect(
      migrationConfirmationContext({
        connection: conn(),
        engine: nonSqlEngine,
        capabilities: { supportsTransactions: true } as ProviderCapabilities,
        sql: "CREATE TABLE T (ID INT);",
        summary: SAMPLE_SUMMARY,
        summaryUnavailable: true,
      }),
    ).toMatchObject({ transactionalDdl: false, summaryUnavailable: true });
  });

  test("Phase 5 (C2): real wrapped output from generateMigrationSQL discloses transactional DDL and matches server strategy for Postgres & MSSQL", async () => {
    const { diffSchemas } = await import("@/lib/schema-diff/diff-engine");
    const { generateMigrationSQL } = await import("@/lib/schema-diff/migration-generator");
    const { validateAndUnwrapMigration, determineMigrationStrategy } = await import("@/lib/api/schema-migration");
    const { writeEngineSql } = await import("@/lib/provider-host/server-sql-writing");
    const { servingCommittedPackagesWithFunctions } = await import("../../helpers/committed-package-catalog");
    const { forgetServerCatalog, installServerCatalog, servedEngineRecord } = await import("@/lib/db/server-catalog");

    const source = [
      {
        name: "legacy_widgets",
        columns: [{ name: "id", type: "integer", nullable: false, isPrimary: true }],
        indexes: [],
        foreignKeys: [],
      },
    ];
    const target = [
      {
        name: "widgets",
        columns: [{ name: "id", type: "integer", nullable: false, isPrimary: true }],
        indexes: [],
        foreignKeys: [],
      },
    ];
    const diff = diffSchemas(source, target);
    const serverCat = await servingCommittedPackagesWithFunctions(
      "provider-postgres",
      "provider-mssql",
      "provider-mysql",
    );
    installServerCatalog(serverCat);
    try {
      // 1. PostgreSQL wrapped SQL (`BEGIN; ... COMMIT;`)
      const pgClient = catalog.engines.find((e) => e.id === "postgres") as ClientEngine;
      const pgSql = generateMigrationSQL(diff, pgClient);
      expect(pgSql).toContain("BEGIN;");
      expect(pgSql).toContain("COMMIT;");
      const pgCaps = { supportsTransactions: true } as ProviderCapabilities;
      const pgCtx = migrationConfirmationContext({
        connection: conn({ type: "postgres" }),
        engine: pgClient,
        capabilities: pgCaps,
        sql: pgSql,
        summary: SAMPLE_SUMMARY,
        summaryUnavailable: false,
      });
      const pgRecord = servedEngineRecord("postgres");
      const pgParsed = validateAndUnwrapMigration(pgSql, pgRecord);
      const pgServerStrategy = determineMigrationStrategy(pgRecord, pgParsed.innerSql, true);
      expect(pgServerStrategy.strategy).toBe("transactional");
      expect(pgCtx.transactionalDdl).toBe(true);
      expect(pgCtx.strategyDescription).toContain("Server-managed transaction");

      // 2. MSSQL wrapped SQL (`BEGIN TRANSACTION; ... COMMIT;`) generated via real provider-mssql package functions
      const msClient = catalog.engines.find((e) => e.id === "mssql") as ClientEngine;
      const msRecord = servedEngineRecord("mssql");
      const msSql = (writeEngineSql(msRecord, { form: "migration", diff }) as { text: string }).text;
      expect(msSql).toContain("BEGIN TRANSACTION;");
      expect(msSql).toContain("COMMIT;");
      const msCtx = migrationConfirmationContext({
        connection: conn({ type: "mssql" }),
        engine: msClient,
        capabilities: pgCaps,
        sql: msSql,
        summary: SAMPLE_SUMMARY,
        summaryUnavailable: false,
      });
      const msParsed = validateAndUnwrapMigration(msSql, msRecord);
      const msServerStrategy = determineMigrationStrategy(msRecord, msParsed.innerSql, true);
      expect(msServerStrategy.strategy).toBe("transactional");
      expect(msCtx.transactionalDdl).toBe(true);
      expect(msCtx.strategyDescription).toContain("Server-managed transaction");

      // 3. MySQL wrapped SQL still warns of implicit commits after unwrapping
      const myClient = catalog.engines.find((e) => e.id === "mysql") as ClientEngine;
      const myRecord = servedEngineRecord("mysql");
      const mySql = (writeEngineSql(myRecord, { form: "migration", diff }) as { text: string }).text;
      const myCaps = {
        supportsTransactions: true,
        implicitCommitStatements: myRecord.implicitCommit?.statements ?? ["CREATE", "ALTER", "DROP"],
        implicitCommitExceptions: myRecord.implicitCommit?.exceptions ?? [],
      } as unknown as ProviderCapabilities;
      const myCtx = migrationConfirmationContext({
        connection: conn({ type: "mysql" }),
        engine: myClient,
        capabilities: myCaps,
        sql: mySql,
        summary: SAMPLE_SUMMARY,
        summaryUnavailable: false,
      });
      const myParsed = validateAndUnwrapMigration(mySql, myRecord);
      const myServerStrategy = determineMigrationStrategy(myRecord, myParsed.innerSql, true);
      expect(myServerStrategy.strategy).toBe("sequential");
      expect(myCtx.transactionalDdl).toBe(false);
      expect(myCtx.strategyDescription.toLowerCase()).toContain("implicit");
    } finally {
      forgetServerCatalog();
    }
  });

  test("Phase 5 (C2): malformed, half-open, nested wrappers, and embedded tx control fail closed in disclosure", () => {
    const pg = catalog.engines.find((e) => e.id === "postgres") as ClientEngine;
    const ms = catalog.engines.find((e) => e.id === "mssql") as ClientEngine;
    const caps = { supportsTransactions: true } as ProviderCapabilities;

    for (const [label, engine, badSql] of [
      ["half-open BEGIN without COMMIT", pg, "BEGIN;\nCREATE TABLE t (id INT);"],
      ["COMMIT without matching BEGIN", pg, "CREATE TABLE t (id INT);\nCOMMIT;"],
      ["nested BEGIN/COMMIT wrapper", pg, "BEGIN;\nBEGIN;\nCREATE TABLE t (id INT);\nCOMMIT;\nCOMMIT;"],
      [
        "embedded COMMIT after newline inside MSSQL wrapper",
        ms,
        "BEGIN TRANSACTION;\nCREATE TABLE t (id INT)\nCOMMIT\nCOMMIT;",
      ],
    ] as const) {
      const ctx = migrationConfirmationContext({
        connection: conn({ type: engine.id }),
        engine,
        capabilities: caps,
        sql: badSql,
        summary: SAMPLE_SUMMARY,
        summaryUnavailable: false,
      });
      expect(ctx.transactionalDdl, label).toBe(false);
    }
  });
});

describe("applySchemaMigrationRequest", () => {
  test("refuses ask-as-result 200 response that omits a valid string token", async () => {
    globalThis.fetch = mock(
      async () =>
        new Response(JSON.stringify({ outcome: "confirmation-required", confirmation: {} }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    ) as unknown as typeof fetch;

    let err: unknown;
    try {
      await applySchemaMigrationRequest({ connection: conn(), sql: "CREATE TABLE t (id INT);" });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(MigrationApplyError);
    expect((err as MigrationApplyError).uncertain).toBe(false);
    expect((err as Error).message).toContain("valid migration confirmation token");
  });
  test("requests HMAC token via ask-as-result and executes once with token + optional typed & catalog", async () => {
    const seenBodies: unknown[] = [];
    let step = 0;
    globalThis.fetch = mock(async (_url: RequestInfo | URL, init?: RequestInit) => {
      step += 1;
      seenBodies.push(JSON.parse(String(init?.body)));
      if (step === 1) {
        return new Response(
          JSON.stringify({
            outcome: "confirmation-required",
            confirmation: {
              token: "tok-123",
              typedConfirmation: { type: "connection-name", expected: "Local Postgres", targets: [] },
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          status: "applied",
          strategy: "transactional",
          statementCount: 1,
          appliedStatements: [0],
          rolledBackStatements: [],
          unconfirmedStatements: [],
          unansweredStatements: [],
          notExecutedStatements: [],
          rollback: { attempted: false, outcome: "not-needed" },
          schemaRefreshRecommended: true,
          correlationId: "corr-1",
          durationMs: 4,
          message: "Migration applied successfully.",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    const result = await applySchemaMigrationRequest({
      connection: conn({ id: "seed:prod-pg", seedId: "prod-pg", managed: true }),
      sql: 'CREATE TABLE "widgets" ("id" INT);',
      typedConfirmation: "Local Postgres",
      catalog: "analytics",
    });

    expect(result.status).toBe("applied");
    expect(seenBodies).toEqual([
      {
        connectionId: "seed:prod-pg",
        sql: 'CREATE TABLE "widgets" ("id" INT);',
        catalog: "analytics",
        confirmation: "ask-as-result",
      },
      {
        connectionId: "seed:prod-pg",
        sql: 'CREATE TABLE "widgets" ("id" INT);',
        catalog: "analytics",
        confirmation: { token: "tok-123", typed: "Local Postgres" },
      },
    ]);
  });

  test("preserves own:<id> and inline connection payloads cleanly and refuses automatic retry on HTTP error", async () => {
    const seenBodies: unknown[] = [];
    globalThis.fetch = mock(async (_url: RequestInfo | URL, init?: RequestInit) => {
      seenBodies.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ error: "Permission denied" }), {
        status: 403,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;

    await expect(
      applySchemaMigrationRequest({
        connection: conn({ id: "own:c1" }),
        sql: "CREATE TABLE t (id INT);",
      }),
    ).rejects.toThrow("Permission denied");

    expect(seenBodies).toHaveLength(1);
    expect(seenBodies[0]).toMatchObject({
      connection: { id: "own:c1" },
      confirmation: "ask-as-result",
    });
  });

  test("marks HTTP 5xx and mid-execution network drops as uncertain while 4xx pre-flight errors are not uncertain", async () => {
    let call = 0;
    globalThis.fetch = mock(async () => {
      call += 1;
      if (call === 1) {
        return new Response(JSON.stringify({ outcome: "confirmation-required", confirmation: { token: "t1" } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ error: "Gateway timeout" }), {
        status: 504,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;

    let caught: unknown;
    try {
      await applySchemaMigrationRequest({ connection: conn(), sql: "CREATE TABLE t (id INT);" });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(MigrationApplyError);
    expect((caught as MigrationApplyError).uncertain).toBe(true);

    call = 0;
    globalThis.fetch = mock(async () => {
      call += 1;
      if (call === 1) {
        return new Response(JSON.stringify({ outcome: "confirmation-required", confirmation: { token: "t2" } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      throw new Error("socket hang up");
    }) as unknown as typeof fetch;

    let droppedErr: unknown;
    try {
      await applySchemaMigrationRequest({ connection: conn(), sql: "CREATE TABLE t (id INT);" });
    } catch (err) {
      droppedErr = err;
    }
    expect(droppedErr).toBeInstanceOf(MigrationApplyError);
    expect((droppedErr as MigrationApplyError).uncertain).toBe(true);

    globalThis.fetch = mock(
      async () => new Response(JSON.stringify({ error: "Forbidden" }), { status: 403 }),
    ) as unknown as typeof fetch;
    let preflightErr: unknown;
    try {
      await applySchemaMigrationRequest({ connection: conn(), sql: "CREATE TABLE t (id INT);" });
    } catch (err) {
      preflightErr = err;
    }
    expect(preflightErr).toBeInstanceOf(MigrationApplyError);
    expect((preflightErr as MigrationApplyError).uncertain).toBe(false);
  });
});
