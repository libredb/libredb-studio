/**
 * Unit tests for Phase A pure schema-migration SQL validation, transaction-wrapper unwrapping, and strategy selection.
 */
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
import { findEmbeddedTransactionControl, validateAndUnwrapMigrationWith } from "@/lib/schema-diff/migration-sql";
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
    expect(parsed.wrapped).toBe(true);
    expect(parsed.units.map((u) => u.sql)).toEqual([
      'CREATE TABLE "public"."users" ("id" INTEGER NOT NULL)',
      'ALTER TABLE "public"."orders" ADD COLUMN "note" TEXT',
    ]);
    expect(parsed.innerSql).toBe(
      'CREATE TABLE "public"."users" ("id" INTEGER NOT NULL);\n\nALTER TABLE "public"."orders" ADD COLUMN "note" TEXT',
    );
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
    expect(parsed.wrapped).toBe(true);
    expect(parsed.innerSql).not.toMatch(/BEGIN\s+TRANSACTION/i);
    expect(parsed.innerSql).not.toMatch(/\bCOMMIT\b/i);
    expect(parsed.units.length).toBeGreaterThanOrEqual(1);
    expect(parsed.units.map((u) => u.sql).join("\n")).toContain("CREATE TABLE [dbo].[users]");
    expect(parsed.units.map((u) => u.sql).join("\n")).toContain("ALTER TABLE [dbo].[orders]");
  });

  test("accepts clean unwrapped DDL on engines with and without a declared wrapper", () => {
    const postgres = servedEngineRecord("postgres");
    const sqlite = servedEngineRecord("sqlite");
    const sql = 'CREATE TABLE "users" ("id" INTEGER); ALTER TABLE "orders" ADD COLUMN "x" TEXT;';

    const pgParsed = validateAndUnwrapMigration(sql, postgres);
    expect(pgParsed.wrapped).toBe(false);
    expect(pgParsed.units.map((u) => u.sql)).toEqual([
      'CREATE TABLE "users" ("id" INTEGER)',
      'ALTER TABLE "orders" ADD COLUMN "x" TEXT',
    ]);

    const sqliteParsed = validateAndUnwrapMigration(sql, sqlite);
    expect(sqliteParsed.wrapped).toBe(false);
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
    expect(parsed.wrapped).toBe(false);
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
    expect(pgParsed.wrapped).toBe(true);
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
    expect(mssqlParsed.wrapped).toBe(false);
    expect(mssqlParsed.units).toHaveLength(2);

    const sqlite = servedEngineRecord("sqlite");
    const sqliteTrigger = [
      'CREATE TABLE "t" ("id" INTEGER PRIMARY KEY, "abort" INTEGER);',
      'CREATE TRIGGER "tr_t" AFTER INSERT ON "t" BEGIN SELECT CASE WHEN NEW."id" > 0 THEN 1 ELSE 0 END; END;',
    ].join("\n");
    expect(validateAndUnwrapMigration(sqliteTrigger, sqlite).units).toHaveLength(2);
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
    ["mssql newline-separated BEGIN WORK", "mssql", "CREATE TABLE t1 (id INT)\nBEGIN WORK\nDROP TABLE users"],
    [
      "mssql newline-separated START TRANSACTION",
      "mssql",
      "CREATE TABLE t1 (id INT)\nSTART TRANSACTION\nDROP TABLE users",
    ],
    ["mssql newline-separated SAVEPOINT", "mssql", "CREATE TABLE t1 (id INT)\nSAVEPOINT s1\nDROP TABLE users"],
    ["mssql newline-separated RELEASE", "mssql", "CREATE TABLE t1 (id INT)\nRELEASE SAVEPOINT s1"],
    [
      "postgres newline PREPARE TRANSACTION without semicolon",
      "postgres",
      "CREATE TABLE t1 (id INT)\nPREPARE TRANSACTION 'tx1'",
    ],
    ["postgres newline ABORT without semicolon", "postgres", "CREATE TABLE t1 (id INT)\nABORT"],
    [
      "mssql procedure batch followed by executable COMMIT after GO",
      "mssql",
      "CREATE PROCEDURE dbo.p AS SELECT 1\nGO\nCOMMIT\nDROP TABLE users",
    ],
    [
      "mssql CREATE VIEW with embedded COMMIT in same batch",
      "mssql",
      "CREATE VIEW dbo.v AS SELECT 1\nCOMMIT TRANSACTION\nDROP TABLE users",
    ],
    [
      "unclosed CREATE TRIGGER procedural block fails closed",
      "sqlite",
      "CREATE TRIGGER tr AFTER INSERT ON t BEGIN INSERT INTO log VALUES (1); COMMIT;",
    ],
    ["unbalanced closing paren", "postgres", "CREATE TABLE t (id INT)); COMMIT;"],
  ])("rejects ambiguous or invalid migration SQL (%s on %s)", (_label, engineId, sql) => {
    const engine = servedEngineRecord(engineId);
    expect(() => validateAndUnwrapMigration(sql, engine)).toThrow(MigrationValidationError);
  });

  test("rejects engines without SQL grammar support", () => {
    const mongo = servedEngineRecord("mongodb");
    expect(() => validateAndUnwrapMigration('{"collection":"t"}', mongo)).toThrow(MigrationValidationError);
  });
});

describe("determineMigrationStrategy", () => {
  test("selects transactional when provider declares DDL wrapper, offers transactions, and sandboxRefusal allows DDL", () => {
    const postgres = servedEngineRecord("postgres");
    expect(determineMigrationStrategy(postgres, 'CREATE TABLE "t" ("id" INTEGER);', true)).toEqual({
      strategy: "transactional",
    });

    const mssql = servedEngineRecord("mssql");
    expect(determineMigrationStrategy(mssql, "CREATE TABLE [dbo].[t] ([id] INT);", true)).toEqual({
      strategy: "transactional",
    });
  });

  test("never selects transactional execution when executable embedded transaction control remains in innerSql", () => {
    const mssql = servedEngineRecord("mssql");
    for (const dangerousSql of [
      "CREATE TABLE t1 (id INT)\nCOMMIT\nDROP TABLE users",
      "CREATE TABLE t1 (id INT)\nCOMMIT TRANSACTION\nDROP TABLE users",
      "CREATE TABLE t1 (id INT)\nROLLBACK TRANSACTION\nDROP TABLE users",
      "CREATE TABLE t1 (id INT)\nBEGIN TRANSACTION\nDROP TABLE users",
      "CREATE TABLE t1 (id INT)\nSAVEPOINT s1",
    ]) {
      const result = determineMigrationStrategy(mssql, dangerousSql, true);
      expect(result.strategy).toBe("sequential");
    }

    const postgres = servedEngineRecord("postgres");
    for (const dangerousPg of [
      "CREATE TABLE t1 (id INT)\nCOMMIT\nDROP TABLE users",
      "CREATE TABLE t1 (id INT)\nPREPARE TRANSACTION 'x'",
      "CREATE TABLE t1 (id INT)\nABORT",
    ]) {
      const result = determineMigrationStrategy(postgres, dangerousPg, true);
      expect(result.strategy).toBe("sequential");
    }
  });

  test("falls back to sequential on MySQL because DDL commits implicitly even though wrapper and tx call exist", () => {
    const mysql = servedEngineRecord("mysql");
    const result = determineMigrationStrategy(mysql, "CREATE TABLE `t` (`id` INT);", true);
    expect(result.strategy).toBe("sequential");
    expect(result.reason).toBeDefined();
  });

  test("falls back to sequential on DuckDB because console.transaction is not offered", () => {
    const duckdb = servedEngineRecord("duckdb");
    const result = determineMigrationStrategy(duckdb, 'CREATE TABLE "t" ("id" INTEGER);', false);
    expect(result.strategy).toBe("sequential");
    expect(result.reason).toBeDefined();
  });

  test("falls back to sequential on DB2 even when sandboxRefusal permits DDL because transactionWrapper is null", () => {
    const db2 = servedEngineRecord("db2");
    const result = determineMigrationStrategy(db2, 'CREATE TABLE "t" ("id" INTEGER);', true);
    expect(result.strategy).toBe("sequential");
    expect(result.reason).toBeDefined();
  });

  test("falls back to sequential on SQLite", () => {
    const sqlite = servedEngineRecord("sqlite");
    const result = determineMigrationStrategy(sqlite, 'CREATE TABLE "t" ("id" INTEGER);', false);
    expect(result.strategy).toBe("sequential");
  });

  test("downgrades to sequential if runtime session withdraws transaction offer", () => {
    const postgres = servedEngineRecord("postgres");
    const result = determineMigrationStrategy(postgres, 'CREATE TABLE "t" ("id" INTEGER);', false);
    expect(result.strategy).toBe("sequential");
    expect(result.reason).toBeDefined();
  });

  test("falls back to sequential on engines where readsSqlText is false", () => {
    const nonSql = [...catalog.engines.values()].find((e) => !e.grants.readsSqlText);
    expect(nonSql).toBeDefined();
    const result = determineMigrationStrategy(nonSql!, "CREATE TABLE t (id INT);", true);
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

describe("migration-sql edge branches (pure SQL grammar)", () => {
  test("covers SQL grammar edge cases (paren depth, CASE END, PL/SQL END IF, ON COMMIT, ON CONFLICT, qualified id, empty wrapper)", () => {
    const postgres = servedEngineRecord("postgres");
    const oracle = servedEngineRecord("oracle");
    const sqlite = servedEngineRecord("sqlite");
    const mysql = servedEngineRecord("mysql");

    // Parenthesized expressions (parenDepth > 0), CASE..END view, ON COMMIT PRESERVE, qualified schema.commit, ADD COLUMN abort
    const pgComplex = [
      "BEGIN;",
      'CREATE TEMP TABLE "tmp_c" (id INT DEFAULT (1 + 2), commit_ts TEXT) ON COMMIT PRESERVE ROWS;',
      'CREATE VIEW "v_c" AS SELECT CASE WHEN 1 = 1 THEN 1 ELSE 0 END AS flag;',
      'COMMENT ON COLUMN "public"."schema".commit IS \'label\';',
      'ALTER TABLE "public"."t" ADD COLUMN abort TEXT;',
      "COMMIT;",
    ].join("\n");
    const parsedPg = validateAndUnwrapMigration(pgComplex, postgres);
    expect(parsedPg.wrapped).toBe(true);
    expect(findEmbeddedTransactionControl(parsedPg.innerSql, postgres.statementGrammar!)).toBeUndefined();

    // Oracle PL/SQL IF .. END IF inside PROCEDURE + CASE..END
    const oraProc = [
      "CREATE OR REPLACE PROCEDURE p_mig AS",
      "BEGIN",
      "  IF 1 = 1 THEN NULL; END IF;",
      "  SELECT CASE WHEN 1 = 1 THEN 1 END INTO v FROM dual;",
      "  COMMIT;",
      "END;",
    ].join("\n");
    expect(validateAndUnwrapMigration(oraProc, oracle).units).toHaveLength(1);

    // SQLite ON CONFLICT ROLLBACK inside DDL
    const sqliteConflict = 'CREATE TABLE "t_c" ("a" INT ON CONFLICT ROLLBACK);';
    expect(validateAndUnwrapMigration(sqliteConflict, sqlite).units).toHaveLength(1);

    // Wrapped migration whose only inner content is an empty semicolon fails cleanly (units.length === 0)
    expect(() => validateAndUnwrapMigration("BEGIN;\n;\nCOMMIT;", postgres)).toThrow(MigrationValidationError);
    // MSSQL wrapper / batch containing only GO separator has no executable units
    const mssql = servedEngineRecord("mssql");
    expect(() => validateAndUnwrapMigration("GO\n", mssql)).toThrow("No executable SQL statements found");
    expect(() => validateAndUnwrapMigration("BEGIN TRANSACTION;\nGO;\nCOMMIT;", mssql)).toThrow(
      MigrationValidationError,
    );
    expect(() => validateAndUnwrapMigration("/", oracle)).toThrow(MigrationValidationError);

    // Direct findEmbeddedTransactionControl failures (unterminated span, lone CR, executable comment, empty)
    expect(findEmbeddedTransactionControl("'unterminated", postgres.statementGrammar!)).toContain("unterminated");
    expect(findEmbeddedTransactionControl("-- note\rCREATE TABLE t (id INT);", postgres.statementGrammar!)).toContain(
      "carriage return",
    );
    expect(findEmbeddedTransactionControl("/*!40101 SELECT 1 */", mysql.statementGrammar!)).toContain(
      "executable comments",
    );
    expect(findEmbeddedTransactionControl("-- only comments\n", postgres.statementGrammar!)).toContain(
      "No executable SQL",
    );

    // ReadsSqlText false via validateAndUnwrapMigrationWith
    expect(validateAndUnwrapMigrationWith("SELECT 1", false, null, null).ok).toBe(false);
  });
});
