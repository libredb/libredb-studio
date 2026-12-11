import { describe, test, expect } from "bun:test";
import { sandboxRefusal } from "@/lib/editor/sandbox-refusal";
import { resolveSqlGrammar } from "@/lib/sql/grammar";
import { recordCapabilities } from "@/lib/db/client-capabilities";
import { declaredSessionModel, type EngineRecord, servedPackage } from "@/lib/db/server-catalog";
import { publishedServerCatalog } from "../../helpers/planted-client-catalog";

/**
 * SANDBOX promises a rollback, so a statement that ends the transaction it runs in must
 * never reach the server under it. Measured 2026-10-04 on MySQL 26.7.0: a SANDBOX
 * `CREATE TABLE` left the table behind under "Changes auto-rolled back. No data was modified."
 */

// The providers' own declarations, not copies, so this pins what the editor will read: MySQL's, PostgreSQL's and Db2's
// from the record each provider package's committed manifest is served as, the capabilities `POST /api/db/provider-meta`
// answers the browser from.
const mysqlRecord = publishedServerCatalog().engines.get("mysql") as EngineRecord;
const mysqlCaps = recordCapabilities(
  mysqlRecord,
  declaredSessionModel(mysqlRecord),
  servedPackage(mysqlRecord).session,
);
const pgRecord = publishedServerCatalog().engines.get("postgres") as EngineRecord;
const pgCaps = recordCapabilities(pgRecord, declaredSessionModel(pgRecord), servedPackage(pgRecord).session);
const db2Record = publishedServerCatalog().engines.get("db2") as EngineRecord;
const db2Caps = recordCapabilities(db2Record, declaredSessionModel(db2Record), servedPackage(db2Record).session);

const onMysql = (sql: string) =>
  sandboxRefusal(
    sql,
    mysqlRecord.statementGrammar,
    mysqlCaps.implicitCommitStatements,
    mysqlCaps.implicitCommitExceptions,
  );
const onPostgres = (sql: string) =>
  sandboxRefusal(sql, pgRecord.statementGrammar, pgCaps.implicitCommitStatements, pgCaps.implicitCommitExceptions);
const onDb2 = (sql: string) =>
  sandboxRefusal(sql, db2Record.statementGrammar, db2Caps.implicitCommitStatements, db2Caps.implicitCommitExceptions);

describe("sandboxRefusal", () => {
  test("SANDBOX refuses a statement the served MySQL record declares as committing implicitly, and runs a declared exception", () => {
    expect(mysqlRecord.source.package).not.toBeNull();
    expect(onMysql("ALTER TABLE t ADD COLUMN c INT")).toContain("SANDBOX cannot run ALTER");
    expect(onMysql("CREATE TEMPORARY TABLE tmp (id INT)")).toBeUndefined();
  });

  test("refuses a statement the provider declares, with a sentence that claims no more than it knows", () => {
    expect(onMysql("CREATE TABLE e2e.sbx (id INT)")).toBe(
      "SANDBOX cannot run CREATE: on this database it can end the open transaction (it commits implicitly, or runs code that may), so the rollback that follows could undo nothing. Turn SANDBOX off to run it for real.",
    );
  });

  test("lets DML through, which the rollback really undoes", () => {
    expect(onMysql("INSERT INTO t VALUES (1)")).toBeUndefined();
    expect(onMysql("DELETE FROM t WHERE id = 77")).toBeUndefined();
    expect(onDb2("UPDATE t SET a = 1")).toBeUndefined();
  });

  test("lets PostgreSQL DDL through, because its DDL rolls back", () => {
    expect(onPostgres("CREATE TABLE t (id int)")).toBeUndefined();
  });

  test("refuses COMMIT on every engine", () => {
    expect(onPostgres("INSERT INTO t VALUES (1); COMMIT")).toBe(
      "SANDBOX cannot run COMMIT: it would make the changes permanent, and the rollback that follows would undo nothing. Turn SANDBOX off to commit.",
    );
    // Read under no dialect's grammar: LibreDB's legacy row, the other engine here, left with its move into its provider
    // package (#3182), and a bundled engine's by-type grammar goes with the legacy machinery (backlog PP398).
    expect(sandboxRefusal("COMMIT", resolveSqlGrammar(), undefined, undefined)).toContain("cannot run COMMIT");
  });

  test("refuses ROLLBACK and ABORT, which would end the transaction early", () => {
    expect(onPostgres("INSERT INTO t VALUES (1); ROLLBACK")).toBe(
      "SANDBOX cannot run ROLLBACK: SANDBOX rolls the run back itself, and a ROLLBACK inside it would end the transaction early, so anything after it would run outside one.",
    );
    expect(onPostgres("ABORT")).toContain("cannot run ABORT");
  });

  test("refuses PostgreSQL's END and PREPARE TRANSACTION, but not a prepared statement, as its served record declares", () => {
    expect(pgRecord.source.package).not.toBeNull();
    expect(onPostgres("INSERT INTO t VALUES (1); END")).toContain("cannot run END");
    expect(onPostgres("PREPARE TRANSACTION 'gid1'")).toContain("cannot run PREPARE TRANSACTION");
    expect(onPostgres("PREPARE q AS SELECT 1")).toBeUndefined();
  });

  test("reads every statement, and past a leading comment", () => {
    expect(onMysql("INSERT INTO t VALUES (1);\n/* setup */ DROP TABLE t")).toContain("SANDBOX cannot run DROP");
  });

  test("lets MySQL's temporary tables and MariaDB's statement analyser through", () => {
    expect(onMysql("CREATE TEMPORARY TABLE tmp (id INT)")).toBeUndefined();
    expect(onMysql("DROP TEMPORARY TABLE tmp")).toBeUndefined();
    expect(onMysql("ANALYZE SELECT * FROM t")).toBeUndefined();
    expect(onMysql("ANALYZE FORMAT=JSON SELECT * FROM t")).toBeUndefined();
    expect(onMysql("ANALYZE TABLE t")).toContain("cannot run ANALYZE");
  });

  test("lets Db2's transactional DDL through, and refuses the compound block and the CALL that can commit", () => {
    expect(onDb2("CREATE TABLE t (id INT)")).toBeUndefined();
    expect(onDb2("BEGIN COMMIT; END")).toContain("cannot run BEGIN");
    expect(onDb2("CALL shop.refund(1)")).toContain("cannot run CALL");
  });

  test("a keyword quoted inside a literal is not a statement", () => {
    expect(onMysql("SELECT 'CREATE TABLE x' AS s")).toBeUndefined();
  });

  test("a sequence stops at a literal or punctuation, which is not a word of the verb", () => {
    expect(onPostgres("PREPARE 'x'")).toBeUndefined();
    expect(onPostgres("END;")).toContain("cannot run END");
  });

  test("with no grammar every statement is refused, naming why", () => {
    const sentence =
      "SANDBOX cannot run a statement of this engine: Studio reads its statements with no grammar, so it cannot tell whether one ends the transaction SANDBOX rolls back. Turn SANDBOX off to run it.";
    for (const sql of ["SELECT 1", "COMMIT", "", "UPDATE t SET a = 1; SELECT 2"]) {
      expect([sql, sandboxRefusal(sql, null, undefined, undefined)]).toEqual([sql, sentence]);
      expect([sql, sandboxRefusal(sql, null, ["CREATE"], [])]).toEqual([sql, sentence]);
    }
  });

  test("an empty text has nothing to refuse", () => {
    expect(onMysql("  ")).toBeUndefined();
  });

  // SANDBOX reads the text statement by statement, as the engine's grammar cuts it. PostgreSQL's grammar holds a
  // routine's `BEGIN ATOMIC ... END` body as one statement, and `BEGIN` alone is a name there: read as the start of
  // a body wherever it stood, a routine that only named `begin` held every statement after it, and the COMMIT behind
  // it was a word inside that statement, so SANDBOX ran it.
  test("a COMMIT after a PostgreSQL routine is refused, whether the routine has an atomic body or only names begin, typed atomic or not", () => {
    const refusal =
      "SANDBOX cannot run COMMIT: it would make the changes permanent, and the rollback that follows would undo nothing. Turn SANDBOX off to commit.";
    const routines = [
      "CREATE FUNCTION spans() RETURNS TABLE (begin timestamptz, finish timestamptz) AS $$ SELECT now(), now() $$ LANGUAGE sql",
      "CREATE FUNCTION f(begin int) RETURNS int LANGUAGE sql RETURN 1",
      "CREATE FUNCTION g(begin int) RETURNS int LANGUAGE sql RETURN begin",
      "CREATE FUNCTION k(begin atomic) RETURNS int LANGUAGE sql RETURN 1",
      "CREATE FUNCTION h(x int) RETURNS int LANGUAGE sql BEGIN ATOMIC SELECT x + 1; END",
    ];
    for (const routine of routines) {
      expect([routine, onPostgres(`${routine};\nDELETE FROM t;\nCOMMIT;`)]).toEqual([routine, refusal]);
      expect([routine, onPostgres(`${routine};\nDELETE FROM t;`)]).toEqual([routine, undefined]);
    }
  });
});

describe("sandboxRefusal and an executable comment", () => {
  test.each([
    ["/*! DROP TABLE users */"],
    ["SELECT 1 /*! ; DROP TABLE t */"],
    ["SELECT 1 /*!80000 ; DELETE FROM t */"],
    ["SELECT 1 /*M! ; DELETE FROM t */"],
    ["SELECT * FROM t /*! INTO OUTFILE '/tmp/x' */"],
    ["/*! CREATE TABLE x AS */ SELECT 1"],
    ["SELECT 1 --/*! 1 INTO OUTFILE '/tmp/x' */"],
    ["SELECT 1 --/*! ; DELETE FROM t */"],
    ["SELECT $a$ /*! INTO OUTFILE '/tmp/x' */ FROM t WHERE $a$ = 1"],
    ["SELECT 1 /*T! , sleep(1) */"],
    ["SELECT 1 /*T![auto_rand] , sleep(1) */"],
  ])("refuses %s, whose comment the server runs as code", (sql) => {
    expect(onMysql(sql)).toContain("executable comment");
    expect(onPostgres(sql)).toContain("executable comment");
  });

  test.each([
    ["SELECT 1 /*m! ; DELETE FROM t */"],
    ["SELECT /*+ SET_VAR(x=1) */ 1"],
    ["SELECT 1 /* x */"],
    ["SELECT 1 -- /*! ; DELETE FROM t */"],
    ["SELECT 1 /*t! , sleep(1) */"],
  ])("runs %s, whose comments are comments", (sql) => {
    expect(onMysql(sql)).toBeUndefined();
  });

  // A literal a backslash leaves open is read on past its opening, so an opener after it counts on the servers
  // that end the literal there.
  test.each([
    ["SELECT 'a\\' , ' /*! , sleep(1) */ -- '"],
    ["SELECT 'a\\' /*! , sleep(1) */ -- '"],
    ['SELECT "a\\" /*! , sleep(1) */ -- "'],
    ["SELECT r'\\' /*! , sleep(1) */ -- '"],
  ])("refuses %s on mysql, whose literal does not close", (sql) => {
    expect(onMysql(sql)).toContain("executable comment");
  });
});
