/**
 * How PostgreSQL's grammar cuts a script holding a routine with a SQL-standard body, read with the SDK's statement
 * splitter Studio runs (`splitStatements`, `splitCursorTargets`, `splitExecutionUnits`).
 *
 * A routine body written as a literal (`AS $$ ... $$`, `AS '...'`) is one span, so no `;` inside it is code. The
 * SQL-standard body of PostgreSQL 14 and later, `BEGIN ATOMIC ... END`, is code, and each `;` inside it ends a body
 * statement, not the `CREATE` (PostgreSQL manual, "CREATE FUNCTION", `sql_body`). Cut at those `;`, the editor sent a
 * `CREATE` the server refused ("syntax error at end of input") and then a bare `END`, which commits an open
 * transaction; the readiness sweep that reported it measured both on 18.7 and 19.0 (#2323).
 *
 * The manifest states the body form the SDK has for it, `script.blocks` as openers: a statement led by `CREATE [OR
 * REPLACE] FUNCTION` or `PROCEDURE` holds every `;` from its first `BEGIN` until the matching `END`, a `CASE` inside it
 * counted too. Any other statement is cut as before, so a `BEGIN` alone still opens a transaction.
 *
 * The grammar below is the manifest's grammar facts compiled by the SDK's `grammarFromFacts`, as Studio compiles it.
 */
import { describe, expect, test } from "bun:test";
import type { ProviderManifest } from "@libredb/provider-sdk/manifest";
import {
  grammarFromFacts,
  type SqlGrammar,
  splitCursorTargets,
  splitExecutionUnits,
  splitStatements,
} from "@libredb/provider-sdk/sql";
import manifestJson from "../../libredb-provider.json" with { type: "json" };

const [engine] = (manifestJson as unknown as ProviderManifest).engines;
const facts = engine?.sqlText?.grammar;
if (facts === undefined || facts === null) throw new Error("The manifest states no SQL grammar.");
/** PostgreSQL's grammar, compiled from its manifest's facts as Studio compiles it. */
const GRAMMAR: SqlGrammar = grammarFromFacts(facts);

/** The statements `text` is cut into, each as the engine would receive it. */
const statements = (text: string): string[] => splitStatements(text, GRAMMAR).map((statement) => statement.sql);

describe("a routine with a SQL-standard body", () => {
  test("the manifest states the routine statements as body openers, with no declarations word", () => {
    expect(facts.script.blocks).toEqual({
      openers: [
        ["CREATE", "FUNCTION"],
        ["CREATE", "PROCEDURE"],
        ["CREATE", "OR", "REPLACE", "FUNCTION"],
        ["CREATE", "OR", "REPLACE", "PROCEDURE"],
      ],
    });
  });

  test("a function body is one statement, and the statement after it is its own", () => {
    const fn = "CREATE FUNCTION app.add_one(x int) RETURNS int LANGUAGE sql BEGIN ATOMIC SELECT x + 1; END";
    const text = `${fn};\nSELECT app.add_one(1);`;

    expect(statements(text)).toEqual([fn, "SELECT app.add_one(1)"]);
    expect(splitCursorTargets(text, GRAMMAR).map((statement) => statement.sql)).toEqual([fn, "SELECT app.add_one(1)"]);
    expect(splitExecutionUnits(`${fn};`, GRAMMAR).map((unit) => unit.sql)).toEqual([fn]);
  });

  test("a procedure with several body statements and a CASE inside is one statement, in lower case too", () => {
    const procedure = [
      "CREATE OR REPLACE PROCEDURE p(a int)",
      "LANGUAGE sql",
      "BEGIN ATOMIC",
      "  INSERT INTO t VALUES (CASE WHEN a > 0 THEN a ELSE 0 END);",
      "  SELECT CASE a WHEN 1 THEN 'one' END;",
      "  DELETE FROM u;",
      "END",
    ].join("\n");

    expect(statements(`${procedure};\nCALL p(1);`)).toEqual([procedure, "CALL p(1)"]);
    expect(statements(`${procedure.toLowerCase()};\ncall p(1);`)).toEqual([procedure.toLowerCase(), "call p(1)"]);
  });

  test("a routine whose body is a literal or a single RETURN is cut as before", () => {
    const literal = "CREATE FUNCTION f() RETURNS int AS $$ BEGIN RETURN 1; END; $$ LANGUAGE plpgsql";
    const quoted = "CREATE FUNCTION g() RETURNS int LANGUAGE sql AS 'SELECT 1; SELECT 2'";
    const returns = "CREATE FUNCTION h(x int) RETURNS int LANGUAGE sql RETURN CASE WHEN x > 0 THEN 1 ELSE 0 END";

    expect(statements(`${literal}; ${quoted}; ${returns}; SELECT 1;`)).toEqual([literal, quoted, returns, "SELECT 1"]);
  });

  test("a BEGIN alone still opens a transaction, and END and COMMIT stay statements of their own", () => {
    expect(statements("BEGIN; DELETE FROM t; END; SELECT 1;")).toEqual(["BEGIN", "DELETE FROM t", "END", "SELECT 1"]);
    expect(statements("BEGIN;\nSELECT 1;\nCOMMIT;")).toEqual(["BEGIN", "SELECT 1", "COMMIT"]);
    expect(statements("BEGIN ATOMIC; SELECT 1;")).toEqual(["BEGIN ATOMIC", "SELECT 1"]);
  });

  test("a CREATE that is no routine is cut at every statement end", () => {
    expect(
      statements(
        "CREATE TABLE begin_t (a int); CREATE OR REPLACE VIEW v AS SELECT 1; CREATE AGGREGATE a (int) (sfunc = f, stype = int);",
      ),
    ).toEqual([
      "CREATE TABLE begin_t (a int)",
      "CREATE OR REPLACE VIEW v AS SELECT 1",
      "CREATE AGGREGATE a (int) (sfunc = f, stype = int)",
    ]);
  });

  test("a body that never reaches its END holds the rest of the text, one statement too long rather than a fragment", () => {
    const text = "CREATE FUNCTION f() RETURNS int LANGUAGE sql BEGIN ATOMIC SELECT 1; SELECT 2;";

    expect(statements(text)).toEqual([text]);
  });

  // The body form reads BEGIN wherever it is code, in parentheses too, where psql's own scanner does not: a routine
  // whose parameter or column is named `begin` (not a reserved word) opens a level no END closes, so the statements
  // after it are held with it. That is today's reading, pinned here: the text reaches the server whole, one statement
  // too long rather than a fragment, and a form that reads no word inside parentheses is the SDK's to add.
  test("a routine whose parentheses hold the word begin holds the statements after it, today's reading", () => {
    const text = "CREATE FUNCTION f(begin int) RETURNS int LANGUAGE sql RETURN 1; SELECT 2";

    expect(statements(text)).toEqual([text]);
  });
});
