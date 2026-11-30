/**
 * libSQL's statements that overwrite rows through an INSERT ask, as SQLite's do: it reads the same grammar.
 * Read through the browser's confirmation gate with libSQL's entry in the bundled catalog
 * (tests/helpers/browser-gate-by-type.ts); SQLite's half of the same table is tests/components/QuerySafetyDialog.test.tsx.
 */
import { describe, expect, test } from "bun:test";
import { isDangerousQuery } from "../../../helpers/browser-gate-by-type";

describe("libSQL's statements that overwrite rows through an INSERT ask", () => {
  // REPLACE INTO and INSERT OR REPLACE delete the row a new one collides with on a primary or unique key, and so a
  // different row than the one the key names. OR ROLLBACK, OR ABORT and OR FAIL refuse the new row with an error and
  // OR IGNORE skips it, so none of them changes a row that is there (measured on sqld 0.24.33).
  test.each([
    "REPLACE INTO t (id, v) VALUES (1, 'a')",
    "INSERT OR REPLACE INTO t (id, v) VALUES (1, 'a')",
    "replace into t values (1, 'a')",
    "insert or replace into t values (1, 'a')",
    "INSERT /* c */ OR -- d\nREPLACE INTO t VALUES (1, 'a')",
    "WITH c AS (SELECT 1 AS id) REPLACE INTO t SELECT id, 'a' FROM c",
    "WITH c AS (SELECT 1 AS id) INSERT OR REPLACE INTO t SELECT id, 'a' FROM c",
    "SELECT 1; REPLACE INTO t VALUES (1, 'a')",
    "BEGIN; INSERT OR REPLACE INTO t VALUES (1, 'a'); COMMIT;",
  ])("asks for %j", (sql) => {
    expect(isDangerousQuery(sql, "libsql")).toBe(true);
  });

  test.each([
    "INSERT INTO t (id, v) VALUES (1, 'a')",
    "INSERT INTO t SELECT id, v FROM u",
    "INSERT OR IGNORE INTO t VALUES (1, 'a')",
    "INSERT OR ABORT INTO t VALUES (1, 'a')",
    "INSERT OR FAIL INTO t VALUES (1, 'a')",
    "INSERT OR ROLLBACK INTO t VALUES (1, 'a')",
    "SELECT replace(v, 'a', 'b') FROM t",
    "BEGIN; SELECT replace(v, 'a', 'b') FROM t; COMMIT;",
    "SELECT 'INSERT OR REPLACE INTO t' AS note",
  ])("does not ask for %j", (sql) => {
    expect(isDangerousQuery(sql, "libsql")).toBe(false);
  });
});
