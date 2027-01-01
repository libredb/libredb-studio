/** How a migration's SQL is read before it is confirmed: its bounds, its transaction wrapper, what it may not contain, and how it runs. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  assertMigrationWithinBounds,
  determineMigrationStrategy,
  MIGRATION_BODY_BYTE_LIMIT,
  MIGRATION_SQL_CHAR_LIMIT,
  MigrationValidationError,
  schemaMigrationAuditReadingFor,
  validateAndUnwrapMigration,
} from "@/lib/api/schema-migration";
import { forgetServerCatalog, installServerCatalog, servedEngineRecord } from "@/lib/db/server-catalog";
import { publishedServerCatalog } from "../../../helpers/planted-client-catalog";

const catalog = publishedServerCatalog();

beforeAll(() => installServerCatalog(catalog));
afterAll(forgetServerCatalog);

describe("schema-migration constants", () => {
  test("defines explicit body byte and SQL character bounds", () => {
    expect(MIGRATION_BODY_BYTE_LIMIT).toBe(8 * 1024 * 1024);
    expect(MIGRATION_SQL_CHAR_LIMIT).toBeGreaterThan(0);
    expect(MIGRATION_SQL_CHAR_LIMIT).toBeLessThanOrEqual(1_000_000);
  });
});

describe("validateAndUnwrapMigration", () => {
  test("unwraps Postgres BEGIN; ... COMMIT; wrapper into ordered inner execution units", () => {
    const postgres = servedEngineRecord("postgres");
    const sql = [
      "-- Migration generated at 2026-12-20T00:00:00.000Z",
      "-- Dialect: postgres",
      "",
      "BEGIN;",
      "",
      'CREATE TABLE "public"."users" ("id" INTEGER NOT NULL);',
      "",
      'ALTER TABLE "public"."orders" ADD COLUMN "note" TEXT;',
      "",
      "COMMIT;",
    ].join("\n");

    const parsed = validateAndUnwrapMigration(sql, postgres);
    expect(parsed.units.map((u) => u.sql)).toEqual([
      'CREATE TABLE "public"."users" ("id" INTEGER NOT NULL)',
      'ALTER TABLE "public"."orders" ADD COLUMN "note" TEXT',
    ]);
    expect(parsed.innerSql).toBe(
      'CREATE TABLE "public"."users" ("id" INTEGER NOT NULL);\n\nALTER TABLE "public"."orders" ADD COLUMN "note" TEXT',
    );
    expect(parsed.unit).toBe("statement");
  });

  test("unwraps MSSQL BEGIN TRANSACTION; ... COMMIT; batch wrapper without leaking transaction control", () => {
    const mssql = servedEngineRecord("mssql");
    const sql = [
      "-- Migration generated at 2026-12-20T00:00:00.000Z",
      "BEGIN TRANSACTION;",
      "",
      "CREATE TABLE [dbo].[users] ([id] INT NOT NULL);",
      "ALTER TABLE [dbo].[orders] ADD [note] NVARCHAR(MAX);",
      "",
      "COMMIT;",
    ].join("\n");

    const parsed = validateAndUnwrapMigration(sql, mssql);
    expect(parsed.innerSql).not.toMatch(/BEGIN\s+TRANSACTION/i);
    expect(parsed.innerSql).not.toMatch(/\bCOMMIT\b/i);
    expect(parsed.units.length).toBeGreaterThanOrEqual(1);
    expect(parsed.units.map((u) => u.sql).join("\n")).toContain("CREATE TABLE [dbo].[users]");
    expect(parsed.units.map((u) => u.sql).join("\n")).toContain("ALTER TABLE [dbo].[orders]");
    expect(parsed.unit).toBe("batch");
  });

  test("accepts clean unwrapped DDL on engines with and without a declared wrapper", () => {
    const postgres = servedEngineRecord("postgres");
    const sqlite = servedEngineRecord("sqlite");
    const sql = 'CREATE TABLE "users" ("id" INTEGER); ALTER TABLE "orders" ADD COLUMN "x" TEXT;';

    const pgParsed = validateAndUnwrapMigration(sql, postgres);
    expect(pgParsed.units.map((u) => u.sql)).toEqual([
      'CREATE TABLE "users" ("id" INTEGER)',
      'ALTER TABLE "orders" ADD COLUMN "x" TEXT',
    ]);

    const sqliteParsed = validateAndUnwrapMigration(sql, sqlite);
    expect(sqliteParsed.units.map((u) => u.sql)).toEqual([
      'CREATE TABLE "users" ("id" INTEGER)',
      'ALTER TABLE "orders" ADD COLUMN "x" TEXT',
    ]);
  });

  test("allows BEGIN and COMMIT inside comments or string literals and procedural CREATE TRIGGER blocks", () => {
    const sqlite = servedEngineRecord("sqlite");
    const sql = [
      "-- BEGIN; example comment",
      'CREATE TABLE "audit_log" ("note" TEXT DEFAULT \'COMMIT;\');',
      'CREATE TRIGGER "tr_audit" AFTER INSERT ON "audit_log" BEGIN SELECT 1; END;',
    ].join("\n");

    const parsed = validateAndUnwrapMigration(sql, sqlite);
    expect(parsed.units).toHaveLength(2);
  });

  test("preserves legitimate CREATE PROCEDURE / TRIGGER definitions containing tx words, quoted names, ON COMMIT, and CASE END", () => {
    const postgres = servedEngineRecord("postgres");
    const pgSql = [
      "BEGIN;",
      'CREATE TEMP TABLE "tmp_events" ("commit" INT, "rollback" TEXT) ON COMMIT PRESERVE ROWS;',
      'CREATE OR REPLACE PROCEDURE "public"."apply_log"() LANGUAGE plpgsql AS $$ BEGIN INSERT INTO "tmp_events" VALUES (1, \'ROLLBACK\'); COMMIT; END; $$;',
      'ALTER TABLE "public"."widgets" ADD COLUMN "status_label" TEXT;',
      'DROP VIEW IF EXISTS "COMMIT";',
      "COMMIT;",
    ].join("\n");
    const pgParsed = validateAndUnwrapMigration(pgSql, postgres);
    expect(pgParsed.units).toHaveLength(4);

    const mssql = servedEngineRecord("mssql");
    const mssqlProcSql = [
      "CREATE PROCEDURE [dbo].[sp_mig] AS",
      "BEGIN",
      "  BEGIN TRANSACTION;",
      "  INSERT INTO [dbo].[log] ([note]) VALUES ('COMMIT TRANSACTION');",
      "  COMMIT TRANSACTION;",
      "END;",
      "GO",
      "CREATE TRIGGER [dbo].[tr_mig] ON [dbo].[log] AFTER INSERT AS",
      "BEGIN",
      "  IF EXISTS (SELECT 1 FROM inserted) ROLLBACK TRANSACTION;",
      "END;",
    ].join("\n");
    const mssqlParsed = validateAndUnwrapMigration(mssqlProcSql, mssql);
    expect(mssqlParsed.units).toHaveLength(2);

    const sqlite = servedEngineRecord("sqlite");
    const sqliteTrigger = [
      'CREATE TABLE "t" ("id" INTEGER PRIMARY KEY, "abort" INTEGER);',
      'CREATE TRIGGER "tr_t" AFTER INSERT ON "t" BEGIN SELECT CASE WHEN NEW."id" > 0 THEN 1 ELSE 0 END; END;',
    ].join("\n");
    expect(validateAndUnwrapMigration(sqliteTrigger, sqlite).units).toHaveLength(2);

    const oracleProcedure = [
      "CREATE OR REPLACE PROCEDURE p_mig AS",
      "BEGIN",
      "  IF 1 = 1 THEN NULL; END IF;",
      "  COMMIT;",
      "END;",
    ].join("\n");
    expect(validateAndUnwrapMigration(oracleProcedure, servedEngineRecord("oracle")).units).toHaveLength(1);
  });

  // Each of these words is one a database takes as a plain name somewhere: a type, a column, a default, a clause.
  test.each([
    ["a column type", "postgres", 'ALTER TABLE "public"."t" ADD COLUMN "stage" release NOT NULL;'],
    ["a qualified type", "postgres", 'CREATE TABLE "public"."t" ("stage" "app".commit, "next" app.savepoint);'],
    ["a cast", "postgres", 'ALTER TABLE "t" ALTER COLUMN "stage" TYPE abort USING "stage"::text::abort;'],
    ["an unquoted column", "postgres", "CREATE TABLE t (id INTEGER, abort TEXT, release DATE, begin DATE);"],
    ["ON COMMIT", "postgres", 'CREATE TEMP TABLE "t" ("id" INTEGER) ON COMMIT PRESERVE ROWS;'],
    ["ON CONFLICT", "sqlite", 'CREATE TABLE "t" ("a" INTEGER UNIQUE ON CONFLICT ROLLBACK);'],
    ["a default", "mysql", "ALTER TABLE `t` ADD COLUMN `stage` ENUM('BEGIN','COMMIT') DEFAULT 'COMMIT';"],
    ["bracketed names", "mssql", "CREATE TABLE [dbo].[transaction] ([commit] INT, [note] NVARCHAR(9) DEFAULT 'TRAN');"],
    ["a CASE of a view", "postgres", 'CREATE VIEW "v" AS SELECT CASE WHEN true THEN 1 ELSE 0 END AS "flag";'],
  ])("reads a transaction word that is not a statement as what it is: %s on %s", (_what, engineId, sql) => {
    expect(validateAndUnwrapMigration(sql, servedEngineRecord(engineId)).units).toHaveLength(1);
  });

  test("names the transaction statement it refuses", () => {
    for (const [engineId, sql, found] of [
      ["postgres", "CREATE TABLE t (id INT); -- the end\nCOMMIT;", "COMMIT"],
      ["postgres", "CREATE TABLE t (id INT); END;", "END"],
      ["postgres", "CREATE TABLE t (id INT); PREPARE /* two */ TRANSACTION 'x';", "PREPARE TRANSACTION"],
      ["mssql", "CREATE TABLE t (id INT)\nBEGIN TRAN\nDROP TABLE t", "TRAN"],
    ] as const) {
      expect(() => validateAndUnwrapMigration(sql, servedEngineRecord(engineId))).toThrow(
        `A migration cannot contain ${found}, because Studio decides where its transaction begins and ends.`,
      );
    }
  });

  test("reads a migration of the largest size in time that grows with its length", () => {
    // The first form of this check went over the statement again for each open CASE, 12 s of a blocked server.
    const nested = `CREATE PROCEDURE x AS ${"CASE ".repeat(98_000)}${"a ".repeat(250_000)}`;
    for (const engineId of ["mssql", "oracle", "postgres"]) {
      const started = performance.now();
      validateAndUnwrapMigration(nested, servedEngineRecord(engineId));
      expect(performance.now() - started, engineId).toBeLessThan(3_000);
    }
  });

  test.each([
    ["empty string", "postgres", ""],
    ["whitespace only", "postgres", "   \n\t  "],
    ["unicode nbsp with comment only", "postgres", "\u00a0\n-- header"],
    ["comment only", "postgres", "-- header\n/* block comment */"],
    ["half-wrapped BEGIN without COMMIT", "postgres", "BEGIN;\nCREATE TABLE t (id INTEGER);"],
    ["half-wrapped COMMIT without BEGIN", "postgres", "CREATE TABLE t (id INTEGER);\nCOMMIT;"],
    ["empty wrapper body", "postgres", "BEGIN;\nCOMMIT;"],
    ["mismatched wrapper keyword for postgres", "postgres", "BEGIN TRANSACTION;\nCREATE TABLE t (id INT);\nCOMMIT;"],
    ["mismatched wrapper keyword for mssql", "mssql", "BEGIN;\nCREATE TABLE [t] ([id] INT);\nCOMMIT;"],
    ["trailing statement after COMMIT", "postgres", "BEGIN;\nCREATE TABLE t (id INT);\nCOMMIT;\nDROP TABLE x;"],
    [
      "leading statement before BEGIN",
      "postgres",
      "CREATE TABLE x (id INT);\nBEGIN;\nCREATE TABLE t (id INT);\nCOMMIT;",
    ],
    ["nested BEGIN inside wrapper", "postgres", "BEGIN;\nBEGIN;\nCREATE TABLE t (id INT);\nCOMMIT;\nCOMMIT;"],
    ["SAVEPOINT inside wrapper", "postgres", "BEGIN;\nCREATE TABLE t (id INT);\nSAVEPOINT s1;\nCOMMIT;"],
    ["ROLLBACK in unwrapped SQL", "postgres", "CREATE TABLE t (id INT);\nROLLBACK;"],
    ["START TRANSACTION in unwrapped SQL", "postgres", "START TRANSACTION;\nCREATE TABLE t (id INT);\nCOMMIT;"],
    ["PREPARE TRANSACTION inside SQL", "postgres", "CREATE TABLE t (id INT);\nPREPARE TRANSACTION 'tx1';"],
    ["BEGIN/COMMIT submitted to wrapperless engine", "sqlite", "BEGIN;\nCREATE TABLE t (id INT);\nCOMMIT;"],
    ["BEGIN/COMMIT submitted to db2 wrapperless engine", "db2", "BEGIN;\nCREATE TABLE t (id INT);\nCOMMIT;"],
    ["unterminated string literal", "postgres", "CREATE TABLE t (a TEXT DEFAULT 'unterminated);"],
    ["unterminated block comment", "postgres", "/* unclosed\nCREATE TABLE t (id INT);"],
    ["lone carriage return in line comment", "postgres", "-- note\rCREATE TABLE t (id INT);"],
    ["executable MySQL comment", "mysql", "/*!40101 CREATE TABLE t (id INT) */;"],
    [
      "mssql newline-separated COMMIT without semicolons",
      "mssql",
      "CREATE TABLE t1 (id INT)\nCOMMIT\nDROP TABLE users",
    ],
    [
      "mssql wrapped batch with embedded newline COMMIT TRANSACTION",
      "mssql",
      "BEGIN TRANSACTION;\nCREATE TABLE t1 (id INT)\nCOMMIT TRANSACTION\nDROP TABLE users;\nCOMMIT;",
    ],
    ["mssql same-line COMMIT without semicolon", "mssql", "CREATE TABLE t1 (id INT) COMMIT DROP TABLE users"],
    ["mssql newline-separated ROLLBACK", "mssql", "CREATE TABLE t1 (id INT)\nROLLBACK\nDROP TABLE users"],
    [
      "mssql newline-separated ROLLBACK TRANSACTION",
      "mssql",
      "BEGIN TRANSACTION;\nCREATE TABLE t1 (id INT)\nROLLBACK TRANSACTION\nDROP TABLE users;\nCOMMIT;",
    ],
    [
      "mssql newline-separated BEGIN TRANSACTION",
      "mssql",
      "CREATE TABLE t1 (id INT)\nBEGIN TRANSACTION\nDROP TABLE users",
    ],
    [
      "mssql newline-separated START TRANSACTION",
      "mssql",
      "CREATE TABLE t1 (id INT)\nSTART TRANSACTION\nDROP TABLE users",
    ],
    [
      "mssql procedure batch followed by executable COMMIT after GO",
      "mssql",
      "CREATE PROCEDURE dbo.p AS SELECT 1\nGO\nCOMMIT\nDROP TABLE users",
    ],
    ["COMMIT after an unbalanced parenthesis", "postgres", "CREATE TABLE t (id INT)); COMMIT;"],
    ["a wrapper that holds no statement", "postgres", "BEGIN;\n;\nCOMMIT;"],
    ["a wrapper around a separator line", "mssql", "BEGIN TRANSACTION;\nGO\nCOMMIT;"],
    ["a separator line alone", "mssql", "GO\n"],
    ["a separator line alone on oracle", "oracle", "/"],
  ])("rejects ambiguous or invalid migration SQL (%s on %s)", (_label, engineId, sql) => {
    const engine = servedEngineRecord(engineId);
    expect(() => validateAndUnwrapMigration(sql, engine)).toThrow(MigrationValidationError);
  });

  test("rejects engines without SQL grammar support", () => {
    const mongo = servedEngineRecord("mongodb");
    expect(() => validateAndUnwrapMigration('{"collection":"t"}', mongo)).toThrow(MigrationValidationError);
  });
});

/** A session that offers a transaction, on a server that undoes DDL with it. */
const OFFERED = { offersTransaction: true, ddlNotGuaranteed: false };

describe("determineMigrationStrategy", () => {
  test("selects transactional when provider declares DDL wrapper, offers transactions, and sandboxRefusal allows DDL", () => {
    const postgres = servedEngineRecord("postgres");
    expect(determineMigrationStrategy(postgres, 'CREATE TABLE "t" ("id" INTEGER);', OFFERED)).toEqual({
      strategy: "transactional",
    });

    const mssql = servedEngineRecord("mssql");
    expect(determineMigrationStrategy(mssql, "CREATE TABLE [dbo].[t] ([id] INT);", OFFERED)).toEqual({
      strategy: "transactional",
    });
  });

  test("falls back to sequential on MySQL because DDL commits implicitly even though wrapper and tx call exist", () => {
    const mysql = servedEngineRecord("mysql");
    const result = determineMigrationStrategy(mysql, "CREATE TABLE `t` (`id` INT);", OFFERED);
    expect(result.strategy).toBe("sequential");
    expect(result.reason).toBeDefined();
  });

  test("falls back to sequential on DuckDB because console.transaction is not offered", () => {
    const duckdb = servedEngineRecord("duckdb");
    const result = determineMigrationStrategy(duckdb, 'CREATE TABLE "t" ("id" INTEGER);', {
      ...OFFERED,
      offersTransaction: false,
    });
    expect(result.strategy).toBe("sequential");
    expect(result.reason).toBeDefined();
  });

  test("falls back to sequential on DB2 even when sandboxRefusal permits DDL because transactionWrapper is null", () => {
    const db2 = servedEngineRecord("db2");
    const result = determineMigrationStrategy(db2, 'CREATE TABLE "t" ("id" INTEGER);', OFFERED);
    expect(result.strategy).toBe("sequential");
    expect(result.reason).toBeDefined();
  });

  test("falls back to sequential on SQLite", () => {
    const sqlite = servedEngineRecord("sqlite");
    const result = determineMigrationStrategy(sqlite, 'CREATE TABLE "t" ("id" INTEGER);', {
      ...OFFERED,
      offersTransaction: false,
    });
    expect(result.strategy).toBe("sequential");
  });

  test("downgrades to sequential if runtime session withdraws transaction offer", () => {
    const postgres = servedEngineRecord("postgres");
    const result = determineMigrationStrategy(postgres, 'CREATE TABLE "t" ("id" INTEGER);', {
      ...OFFERED,
      offersTransaction: false,
    });
    expect(result.strategy).toBe("sequential");
    expect(result.reason).toBeDefined();
  });

  test("a server that does not guarantee to undo DDL gets no transaction, whatever its engine declares", () => {
    const postgres = servedEngineRecord("postgres");
    const session = { ...OFFERED, ddlNotGuaranteed: true };
    expect(determineMigrationStrategy(postgres, 'CREATE TABLE "t" ("id" INTEGER);', session)).toEqual({
      strategy: "sequential",
      reason: "The connected server may keep DDL that a ROLLBACK was to undo.",
    });
  });

  test("falls back to sequential on engines where readsSqlText is false", () => {
    const nonSql = [...catalog.engines.values()].find((e) => !e.grants.readsSqlText);
    expect(nonSql).toBeDefined();
    const result = determineMigrationStrategy(nonSql!, "CREATE TABLE t (id INT);", OFFERED);
    expect(result.strategy).toBe("sequential");
    expect(result.reason).toContain("grammar");
  });
});

describe("assertMigrationWithinBounds", () => {
  test("rejects SQL exceeding engine statementLanguageRow text byte limit with 413", () => {
    const postgres = servedEngineRecord("postgres");
    const rowBounded = {
      ...postgres,
      statementLanguageRow: { ...(postgres.statementLanguageRow ?? {}), maxTextBytes: 32 },
    } as typeof postgres;
    expect(() => assertMigrationWithinBounds("x".repeat(64), rowBounded)).toThrow(MigrationValidationError);
    expect(() => assertMigrationWithinBounds("x".repeat(MIGRATION_SQL_CHAR_LIMIT + 1), postgres)).toThrow(
      MigrationValidationError,
    );
  });
});

describe("schemaMigrationAuditReadingFor", () => {
  test("maps every MigrationExecutionStatus to closed AuditEvent result and AuditReason", () => {
    expect(schemaMigrationAuditReadingFor("applied")).toEqual({ result: "success" });
    expect(schemaMigrationAuditReadingFor("rolled_back")).toEqual({
      result: "failure",
      reason: "schema_migration_rolled_back",
    });
    expect(schemaMigrationAuditReadingFor("rollback_failed")).toEqual({
      result: "failure",
      reason: "schema_migration_rollback_failed",
    });
    expect(schemaMigrationAuditReadingFor("partial_failure")).toEqual({
      result: "failure",
      reason: "schema_migration_partial_failure",
    });
    expect(schemaMigrationAuditReadingFor("failed")).toEqual({
      result: "failure",
      reason: "schema_migration_failed",
    });
    expect(schemaMigrationAuditReadingFor("interrupted")).toEqual({
      result: "failure",
      reason: "schema_migration_outcome_unknown",
    });
  });
});
