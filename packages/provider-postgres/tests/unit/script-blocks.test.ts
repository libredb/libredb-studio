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
 * The manifest states the body form the SDK has for it, `script.blocks` as openers with a body start: a statement led
 * by `CREATE [OR REPLACE] FUNCTION` or `PROCEDURE` holds every `;` from its `BEGIN ATOMIC` until the matching `END`, a
 * `CASE` inside it counted too. `BEGIN` alone opens nothing, in such a statement or out of it: it is no reserved word
 * here, so it may be a name, and alone it is the statement that opens a transaction.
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
  test("the manifest states the routine statements as body openers and BEGIN ATOMIC as the body's start, with no declarations word", () => {
    expect(facts.script.blocks).toEqual({
      openers: [
        ["CREATE", "FUNCTION"],
        ["CREATE", "PROCEDURE"],
        ["CREATE", "OR", "REPLACE", "FUNCTION"],
        ["CREATE", "OR", "REPLACE", "PROCEDURE"],
      ],
      bodyStart: ["BEGIN", "ATOMIC"],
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

  // Held whole, the text is one simple query, which PostgreSQL refuses unparsed ("syntax error at end of input"), so no
  // statement after the start runs: measured on 18.6, the table behind a DELETE kept its row and no function was made.
  test("a body that never reaches its END holds the rest of the text, one statement too long rather than a fragment", () => {
    const text = "CREATE FUNCTION f() RETURNS int LANGUAGE sql BEGIN ATOMIC SELECT 1; SELECT 2;";

    expect(statements(text)).toEqual([text]);
  });

  // `BEGIN` is no reserved word in PostgreSQL, so a column, a parameter and a returned value may carry the name. Read
  // as the start of a body wherever it stood, each opened a level no END closes: the rest of the editor's text became
  // one statement, so running the statement under the caret sent the ones after it too. The body's start is the two
  // words `BEGIN ATOMIC`, and `BEGIN` alone opens nothing.
  test("a routine that only names begin, as a column, a parameter or a returned value, is cut at its own end", () => {
    const table =
      "CREATE FUNCTION spans() RETURNS TABLE (begin timestamptz, finish timestamptz) AS $$ SELECT now(), now() $$ LANGUAGE sql";
    const parameter = "CREATE FUNCTION f(begin int) RETURNS int LANGUAGE sql RETURN 1";
    const returned = "CREATE OR REPLACE FUNCTION g(begin int) RETURNS int LANGUAGE sql RETURN begin";
    const procedure = "CREATE PROCEDURE p(begin int) LANGUAGE sql AS 'SELECT 1'";

    for (const routine of [table, parameter, returned, procedure]) {
      expect(statements(`${routine};\nDELETE FROM t;\nCOMMIT;`)).toEqual([routine, "DELETE FROM t", "COMMIT"]);
    }
  });

  // `ATOMIC` is no reserved word either, so a parameter may be named `begin` and typed `atomic`: the body's two words,
  // inside the parameter list. A body opens only outside parentheses, as psql's own reader counts BEGIN, so the
  // routine ends at its own `;` and the COMMIT after it is a statement of its own.
  test("a parameter named begin of a type named atomic opens no body", () => {
    const routine = "CREATE FUNCTION f(begin atomic) RETURNS int LANGUAGE sql RETURN 1";

    expect(statements(`${routine};\nDELETE FROM t;\nCOMMIT;`)).toEqual([routine, "DELETE FROM t", "COMMIT"]);
  });

  test("a body statement that names begin opens no second level", () => {
    const fn =
      "CREATE FUNCTION first_span() RETURNS timestamptz LANGUAGE sql BEGIN ATOMIC SELECT begin FROM spans LIMIT 1; END";

    expect(statements(`${fn};\nSELECT 1;`)).toEqual([fn, "SELECT 1"]);
  });
});
