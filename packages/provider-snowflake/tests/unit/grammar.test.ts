/**
 * Snowflake's SQL grammar, as Studio reads its statement text: the manifest's grammar facts compiled by the SDK's
 * grammar compiler (`SNOWFLAKE_GRAMMAR`, `grammarFromFacts`, the function Studio composes every engine's grammar row
 * with) and read by the SDK's span reader, execution-unit splitter and operative-keyword reader.
 *
 * Ported by title from Studio's legacy Snowflake grammar tests (tests/unit/sql/snowflake-grammar.test.ts at
 * fd6431523), each over the compiled grammar in place of Studio's resolved row, and from the grammar titles of the
 * legacy provider test. The halves that read Studio's row limiter (`applyQueryLimit`) are Studio's and stay in its
 * tree; the grammar half of each is kept.
 */
import { describe, expect, test } from "bun:test";
import {
  DEFAULT_SQL_GRAMMAR,
  hasUnterminatedSpan,
  readOperativeKeyword,
  splitExecutionUnits,
} from "@libredb/provider-sdk/sql";
import { SNOWFLAKE_GRAMMAR } from "../../src/sql-grammar";

// Each fact is one the trial capture measured (Snowflake 10.37.100, 2026-10-12, items M60 to M64 of
// tests/fixtures/snowflake/trial-2026-10-12-v10.37.100/), named in its title. Where the account reads a form more
// permissively than the shared reader (M63's continuation), the test pins the reader's refusal, the fail-safe
// direction.
const grammar = SNOWFLAKE_GRAMMAR;
const units = (sql: string) => splitExecutionUnits(sql, grammar).map((unit) => unit.sql.trim());

describe("the Snowflake grammar", () => {
  test("is its own row, not the compatibility default", () => {
    expect(grammar).not.toEqual(DEFAULT_SQL_GRAMMAR);
  });

  test("M63: `//` opens a line comment, so a `;` and a DROP behind it stay in the comment", () => {
    expect(grammar.doubleSlashComment).toBe(true);
    expect(units("SELECT 1 AS a // note; DROP TABLE t")).toEqual(["SELECT 1 AS a // note; DROP TABLE t"]);
    expect(units("SELECT 1 AS a // note\n; SELECT 2")).toHaveLength(2);
  });

  test("M63: a backslash before a line feed leaves the literal unterminated, so the text stays one unit", () => {
    // The shared reader refuses the continuation form (no escaped pair before a line feed), the fail-safe direction:
    // the text is one unit and the gate cannot read it.
    expect(units("SELECT 'a\\\nb'; SELECT 2")).toHaveLength(1);
    expect(hasUnterminatedSpan("SELECT 'a\\\nb'", grammar)).toBe(true);
  });

  test("a backslash escapes inside a single-quoted string", () => {
    expect(grammar.backslashAlwaysEscapes).toBe(true);
    expect(units("SELECT 'it\\'s'; SELECT 2")).toEqual(["SELECT 'it\\'s'", "SELECT 2"]);
  });

  test("M60: block comments are flat, so the first closer ends the run", () => {
    expect(grammar.blockComment).toBe("flat");
    expect(readOperativeKeyword("/* a /* b */ SELECT 1", grammar)?.keyword).toBe("SELECT");
  });

  test("M62: `#` is code, so a `;` after it ends the statement", () => {
    expect(grammar.hash).toBe("code");
    expect(units("SELECT 1 # x; SELECT 2")).toEqual(["SELECT 1 # x", "SELECT 2"]);
  });

  test("M62: `X''` is an ordinary string after an identifier, with no alternate quoting", () => {
    expect(grammar.alternateQuoting).toBe(false);
    expect(units("SELECT X'0A'; SELECT 2")).toEqual(["SELECT X'0A'", "SELECT 2"]);
  });

  test("M61: a backslash inside a double-quoted identifier is part of the name, so the run closes at its second quote", () => {
    expect(grammar.doubleQuoteBackslashEscapes).toBe(false);
    expect(hasUnterminatedSpan('SELECT 1 AS "a\\"', grammar)).toBe(false);
    expect(units('SELECT 1 AS "a\\"; SELECT 2')).toEqual(['SELECT 1 AS "a\\"', "SELECT 2"]);
  });

  test("M64: `a$b$c` is a name, so it opens no span", () => {
    expect(grammar.dollarTags).toBe(false);
    expect(hasUnterminatedSpan("SELECT a$b$c FROM t", grammar)).toBe(false);
  });

  test("`$$` is the only dollar-quoted form, so a tagged run is code and its `;` ends the statement", () => {
    expect(units("SELECT $t$x;y$t$")).toEqual(["SELECT $t$x", "y$t$"]);
    expect(units("SELECT $$x;y$$; SELECT 2")).toEqual(["SELECT $$x;y$$", "SELECT 2"]);
  });

  test("`[` is a subscript", () => {
    expect(grammar.bracket).toBe("subscript");
    expect(units("SELECT v['a]b'] FROM t; SELECT 2")).toHaveLength(2);
  });

  test("a trailing FOR UPDATE is the one trailing clause a row bound goes before, read outside strings and parentheses", () => {
    const [clause] = grammar.trailingLimitClauses;
    expect(grammar.trailingLimitClauses).toHaveLength(1);
    expect(clause.test("SELECT * FROM t FOR UPDATE")).toBe(true);
    expect(clause.test("SELECT * FROM t for update nowait")).toBe(true);
    expect(clause.test("SELECT * FROM t FOR UPDATE WAIT 10")).toBe(true);
    expect(clause.test("SELECT note FROM t WHERE note = 'FOR UPDATE'")).toBe(false);
    expect(clause.test("SELECT * FROM (SELECT 1 FOR UPDATE) t")).toBe(false);
  });

  test("a script keeps the default: no procedural block is read", () => {
    expect(grammar.script).toEqual(DEFAULT_SQL_GRAMMAR.script);
    expect(grammar.script.blocks).toBe("none");
  });
});

describe("the grammar's editor and confirmation facts", () => {
  test("Format uses the snowflake language, and completion adds Snowflake's words but no SYSTEM$ function", () => {
    expect(grammar.formatterLanguage).toBe("snowflake");
    const words = grammar.completionWords;
    for (const word of ["QUALIFY", "ARRAY_AGG", "PARSE_JSON", "FLATTEN", "CURRENT_ROLE", "CURRENT_WAREHOUSE"]) {
      expect([...(words?.keywords ?? []), ...(words?.functions ?? [])]).toContain(word);
    }
    expect(words?.functions.some((name) => name.startsWith("SYSTEM$"))).toBe(false);
  });

  test("the grammar declares confirmation forms, code forms, word-gated forms and exempt forms", () => {
    expect((grammar.confirmForms ?? []).length).toBeGreaterThan(0);
    expect((grammar.confirmCodeForms ?? []).length).toBeGreaterThan(0);
    // A form that asks only with a word after it (SF-013).
    expect((grammar.confirmFormsWhen ?? []).length).toBeGreaterThan(0);
    // Forms exempt from the shared keywords, beside the session policy form that still asks (SF-030).
    expect((grammar.confirmExemptForms ?? []).length).toBeGreaterThan(0);
  });
});
