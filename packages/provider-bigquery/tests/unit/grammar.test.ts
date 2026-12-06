/**
 * BigQuery's SQL grammar, as Studio reads its statement text: the manifest's grammar facts compiled by the SDK's grammar
 * compiler (`grammarFromFacts`, the function Studio composes every engine's grammar row with) and read by the SDK's span
 * reader, statement splitter and leading-keyword reader, all from `@libredb/provider-sdk/sql`.
 *
 * Ported by title from Studio's legacy BigQuery grammar tests (tests/unit/sql/bigquery-grammar.test.ts at 99045ca7a),
 * each over the compiled grammar in place of Studio's resolved row. Two of that file's titles read Studio's
 * confirmation gate (`isDangerousQuery`), which is Studio's and stays in Studio's tree; the two that compared other
 * engines' rows compare a grammar compiled from BigQuery's own facts with the one fact under test at the reading its
 * absence has, since the package holds no other engine's row.
 */
import { describe, expect, test } from "bun:test";
import type { ProviderManifest } from "@libredb/provider-sdk/manifest";
import {
  grammarFromFacts,
  hasUnterminatedSpan,
  readLeadingKeyword,
  readSqlSpan,
  type SqlGrammar,
  splitStatements,
} from "@libredb/provider-sdk/sql";
import manifestJson from "../../libredb-provider.json" with { type: "json" };

const [engine] = (manifestJson as unknown as ProviderManifest).engines;
const facts = engine?.sqlText?.grammar;
if (facts === undefined || facts === null) throw new Error("The manifest states no SQL grammar.");

// Every fact below was measured on 2026-10-11 through jobs.query dry runs.
const grammar: SqlGrammar = grammarFromFacts(facts);
const texts = (sql: string) => splitStatements(sql, grammar).map((statement) => statement.sql.trim());

describe("the BigQuery grammar", () => {
  test("a triple-quoted string holds lone quotes, a semicolon and a line feed", () => {
    for (const sql of ["SELECT '''a'b;c'''", 'SELECT """a"b;c"""', "SELECT '''a\nb; DROP TABLE x'''"]) {
      expect(texts(`${sql}; SELECT 2`)).toHaveLength(2);
      expect(hasUnterminatedSpan(sql, grammar)).toBe(false);
    }
  });

  test("a triple-quoted string closes at the first unescaped triple only", () => {
    // The escaped quote is text, the next triple closes the literal, and what follows is outside it.
    expect(readSqlSpan("'''a\\''''b'''", 0, grammar)).toEqual({ kind: "string", end: 9, terminated: true });
    expect(readSqlSpan('"""x"""', 0, grammar)).toEqual({ kind: "quoted-identifier", end: 7, terminated: true });
  });

  test("an unterminated triple is reported as unterminated", () => {
    expect(hasUnterminatedSpan("SELECT '''a''", grammar)).toBe(true);
    expect(hasUnterminatedSpan("SELECT '''a\\'''", grammar)).toBe(true);
  });

  test("an empty string is not a triple opener", () => {
    expect(texts("SELECT ''; SELECT ''")).toEqual(["SELECT ''", "SELECT ''"]);
  });

  test("a backslash escapes a quote in either single-line form", () => {
    expect(texts("SELECT 'it\\'s; x'; SELECT \"a\\\"b\"")).toHaveLength(2);
  });

  test("a # comment hides the rest of its line, including a semicolon", () => {
    expect(texts("SELECT 1 # a; DROP TABLE x\n; SELECT 2")).toHaveLength(2);
    expect(readLeadingKeyword("# note\nDELETE FROM t WHERE true", grammar)?.keyword).toBe("DELETE");
  });

  test("[…] is a subscript, so a bracket holding a quote does not swallow the statement", () => {
    expect(texts("SELECT m['a]b'] FROM t; SELECT 2")).toHaveLength(2);
  });

  test("block comments are flat", () => {
    expect(texts("SELECT /* a /* b */ 1; SELECT 2")).toHaveLength(2);
  });

  test("a backslash escapes a backtick, so the exploit splits where BigQuery runs it", () => {
    const sql = "SELECT * FROM `a\\` WHERE x = '`; DROP TABLE t; --'";
    expect(hasUnterminatedSpan(sql, grammar)).toBe(false);
    expect(texts(sql)).toEqual(["SELECT * FROM `a\\` WHERE x = '`", "DROP TABLE t", "--'"]);
    expect(readSqlSpan("`a\\`; DROP` x", 0, grammar)).toEqual({ kind: "quoted-identifier", end: 11, terminated: true });
  });

  test("an unterminated escaped backtick is reported unterminated", () => {
    expect(hasUnterminatedSpan("SELECT `a\\`", grammar)).toBe(true);
    expect(hasUnterminatedSpan("SELECT `a\\\n`", grammar)).toBe(true);
  });

  test("other dialects keep the doubling rule for backticks", () => {
    const doubling = grammarFromFacts({ ...facts, backtickBackslashEscapes: false });
    expect(readSqlSpan("`a\\` x", 0, doubling)).toEqual({ kind: "quoted-identifier", end: 4, terminated: true });
    expect(readSqlSpan("`a``b`", 0, doubling)).toEqual({ kind: "quoted-identifier", end: 6, terminated: true });
  });

  test("other dialects keep the single-quote reading of a triple", () => {
    // Doubling reads `'''a'` as one literal, so it ends at 5 where BigQuery's triple runs to 9.
    const single = grammarFromFacts({ ...facts, tripleQuotedStrings: false, backslashAlwaysEscapes: false });
    expect(readSqlSpan("'''a'b'''", 0, single)).toEqual({ kind: "string", end: 5, terminated: true });
    expect(readSqlSpan("'''a'b'''", 0, grammar)).toEqual({ kind: "string", end: 9, terminated: true });
  });
});
