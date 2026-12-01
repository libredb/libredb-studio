/**
 * The confirmation gate's answers on SQLite statements: SQLite's cases moved out of the shared test
 * tests/components/QuerySafetyDialog.test.tsx, each with its title, describe path, inputs and assertions kept, read
 * through the browser gate by SQLite's type (tests/helpers/browser-gate-by-type.ts). The gate's rules over every
 * engine stay in that file. SQLite's switch removes tests/unit/db/sqlite/ whole and names each title here in its case
 * table.
 */
import { describe, expect, test } from "bun:test";
import { isDangerousQuery } from "../../../helpers/browser-gate-by-type";

describe("isDangerousQuery", () => {
  /**
   * The same class on SQLite, because the shared name reading honours SQL Server's
   * doubled `]` for it: the escape swallows the real closer, so the run never
   * terminates and the statement asks. SQLite rejects the text either way - recorded
   * in `docs/providers/sqlite.md` beside the bound that divergence already cost.
   */
  test("prompts for a SQLite name whose doubled bracket swallows its closer", () => {
    expect(isDangerousQuery("SELECT [a]] FROM t", "sqlite")).toBe(true);
  });
});

describe("SQLite's statements that overwrite rows through an INSERT ask", () => {
  // REPLACE INTO and INSERT OR REPLACE delete the row a new one collides with on a primary or unique key, and so a
  // different row than the one the key names. OR ROLLBACK, OR ABORT and OR FAIL refuse the new row with an error and
  // OR IGNORE skips it, so none of them changes a row that is there (measured through bun:sqlite on SQLite 3.53.4).
  const ENGINES = ["sqlite"] as const;
  const pairs = (statements: readonly string[]) =>
    ENGINES.flatMap((type) => statements.map((sql) => [type, sql] as const));

  test.each(
    pairs([
      "REPLACE INTO t (id, v) VALUES (1, 'a')",
      "INSERT OR REPLACE INTO t (id, v) VALUES (1, 'a')",
      "replace into t values (1, 'a')",
      "insert or replace into t values (1, 'a')",
      "INSERT /* c */ OR -- d\nREPLACE INTO t VALUES (1, 'a')",
      "WITH c AS (SELECT 1 AS id) REPLACE INTO t SELECT id, 'a' FROM c",
      "WITH c AS (SELECT 1 AS id) INSERT OR REPLACE INTO t SELECT id, 'a' FROM c",
      "SELECT 1; REPLACE INTO t VALUES (1, 'a')",
      "BEGIN; INSERT OR REPLACE INTO t VALUES (1, 'a'); COMMIT;",
    ]),
  )("%s asks for %j", (type, sql) => {
    expect(isDangerousQuery(sql, type)).toBe(true);
  });

  test.each(
    pairs([
      "INSERT INTO t (id, v) VALUES (1, 'a')",
      "INSERT INTO t SELECT id, v FROM u",
      "INSERT OR IGNORE INTO t VALUES (1, 'a')",
      "INSERT OR ABORT INTO t VALUES (1, 'a')",
      "INSERT OR FAIL INTO t VALUES (1, 'a')",
      "INSERT OR ROLLBACK INTO t VALUES (1, 'a')",
      "SELECT replace(v, 'a', 'b') FROM t",
      "BEGIN; SELECT replace(v, 'a', 'b') FROM t; COMMIT;",
      "SELECT 'INSERT OR REPLACE INTO t' AS note",
    ]),
  )("%s does not ask for %j", (type, sql) => {
    expect(isDangerousQuery(sql, type)).toBe(false);
  });
});
