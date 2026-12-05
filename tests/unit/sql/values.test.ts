import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { UnknownProviderError } from "@/lib/db/errors";
import { literalBackslash, unquoteBackslash } from "@/lib/db/sql-writing/shared";
import { quoteIdentifier } from "@/lib/sql/identifier";
import { positionalPlaceholder, quoteLiteral, temporalLiteral, unquoteLiteral } from "@/lib/sql/values";
import type { DatabaseType } from "@/lib/types";

// A value reaching SQL generation is arbitrary text — a pasted cell, an imported
// result, a natural key read back from the table. Doubling the quote is only half
// the escape: the dialects that read a backslash as an escape
// inside a string literal, so `\'` there closes the literal early and the rest of
// the value is parsed as statement text (issue #290). Binding the value is the
// real fix; this quoting is what the dialects without a positional bind form get.

describe("quoteLiteral", () => {
  test("wraps a value in single quotes", () => {
    expect(quoteLiteral("abc", "postgres")).toBe("'abc'");
  });

  test("doubles an embedded single quote where doubling is the escape", () => {
    expect(quoteLiteral("O'Brien", "postgres")).toBe("'O''Brien'");
    expect(quoteLiteral("O'Brien", "oracle")).toBe("'O''Brien'");
    // Measured on DuckDB v1.5.5: `SELECT 'it''s'` answers `it's`.
    expect(quoteLiteral("O'Brien", "duckdb")).toBe("'O''Brien'");
    // Measured on Db2 LUW 12.1.0.0: `VALUES 'O''Brien'` answers `O'Brien`.
    expect(quoteLiteral("O'Brien", "db2")).toBe("'O''Brien'");
  });

  test("escapes both the quote and the backslash with a backslash under the backslash-only writer", () => {
    // The writer of an engine whose lexer pairs a backslash with the next character inside '...' and reads no doubled
    // quote, which a provider package binds by its shared name.
    expect(literalBackslash("O'Brien")).toBe("'O\\'Brien'");
    expect(literalBackslash("C:\\dir")).toBe("'C:\\\\dir'");
    expect(literalBackslash("a\\'b")).toBe("'a\\\\\\'b'");
    expect(unquoteBackslash(literalBackslash("a\\'b"))).toBe("a\\'b");
  });

  test("leaves a backslash alone on duckdb, where it is ordinary data", () => {
    // Measured on v1.5.5: `SELECT 'a\\b', length('a\\b')` answers the three characters
    // `a\\b`, so doubling it would add a second one to the value.
    expect(quoteLiteral("a\\b", "duckdb")).toBe("'a\\b'");
  });

  test("leaves a backslash alone where it is data", () => {
    expect(quoteLiteral("a\\b", "postgres")).toBe("'a\\b'");
    expect(quoteLiteral("a\\b", "oracle")).toBe("'a\\b'");
    // Measured on Db2 LUW 12.1.0.0 through db2-node 1.0.22: `VALUES 'a\b'` answers `a\b` and
    // `VALUES LENGTH('a\b')` answers 3, so the backslash is data (#786).
    expect(quoteLiteral("a\\b", "db2")).toBe("'a\\b'");
  });

  test("gives the standard form to an engine that has no SQL of its own", () => {
    // The embedded engine declares `queryLanguage: "json"`, so no statement is ever built for it to read. What a
    // generator emits for such a connection is portable SQL meant to run elsewhere, and the standard form is the only
    // thing it can claim.
    expect(quoteLiteral("a\\b", "libredb")).toBe("'a\\b'");
    expect(quoteLiteral("O'Brien", "libredb")).toBe("'O''Brien'");
  });

  test("falls back to the standard form when no dialect is known", () => {
    // A generator that has no connection yet (no engine has been picked) can only
    // claim the SQL standard, which is also what its identifier quoting claims.
    // Doubling a backslash there would corrupt the value on the dialects that read
    // it as data — the larger group.
    expect(quoteLiteral("a\\b", undefined)).toBe("'a\\b'");
    expect(quoteLiteral("O'Brien", undefined)).toBe("'O''Brien'");
  });
});

describe("positionalPlaceholder", () => {
  test("spells the placeholder the driver binds for each dialect", () => {
    expect(positionalPlaceholder("postgres", 1)).toBe("$1");
    expect(positionalPlaceholder("postgres", 2)).toBe("$2");
    expect(positionalPlaceholder("oracle", 1)).toBe(":1");
    expect(positionalPlaceholder("oracle", 2)).toBe(":2");
    // DuckDB binds both `?` and `$1` (measured); `?` is the form this repo pins,
    // because `$` also opens a dollar-quoted literal in this dialect.
    expect(positionalPlaceholder("duckdb", 1)).toBe("?");
    expect(positionalPlaceholder("duckdb", 2)).toBe("?");
    // db2-node binds a params array against `?`, measured on Db2 LUW 12.1.0.0 with
    // `SELECT TABNAME FROM SYSCAT.TABLES WHERE TABSCHEMA = ? AND TABNAME = ?` (#786).
    expect(positionalPlaceholder("db2", 1)).toBe("?");
    expect(positionalPlaceholder("db2", 2)).toBe("?");
  });

  test("returns null where this repo knows there is no positional bind form", () => {
    // The embedded engine declares `queryLanguage: "json"`, so no SQL statement binds anything for it. Null is the
    // signal to quote the value instead, never to emit an unbound placeholder.
    expect(positionalPlaceholder("libredb", 1)).toBeNull();
  });
});

// The inverse of `quoteLiteral`, and it lives here because the escape rules it undoes are
// already measured in this module. A catalog that reports a default as the literal AS
// WRITTEN is read back through this (issue #795).
describe("unquoteLiteral", () => {
  test("decodes a literal in the doubling dialects", () => {
    expect(unquoteLiteral("'abc'", "postgres")).toBe("abc");
    expect(unquoteLiteral("'it''s'", "postgres")).toBe("it's");
    expect(unquoteLiteral("''", "postgres")).toBe("");
    // A backslash is DATA here, so it survives untouched.
    expect(unquoteLiteral("'a\\b'", "postgres")).toBe("a\\b");
  });

  test("decodes the backslash-only grammar, where doubling is not an escape", () => {
    expect(unquoteBackslash("'a\\'b'")).toBe("a'b");
    expect(unquoteBackslash("'a\\\\b'")).toBe("a\\b");
    // Two literals side by side, not one with a doubled quote, so this is not one literal.
    expect(unquoteBackslash("'a''b'")).toBeUndefined();
  });

  test("answers undefined for text that is not exactly one literal", () => {
    // What a catalog reports for an expression default or a number, which the caller
    // passes through as written rather than decoding.
    expect(unquoteLiteral("42", "postgres")).toBeUndefined();
    expect(unquoteLiteral("current_timestamp()", "postgres")).toBeUndefined();
    expect(unquoteLiteral("concat('x','y')", "postgres")).toBeUndefined();
    // The literal closes before the end, so stripping the outer quotes would corrupt it.
    expect(unquoteLiteral("('a' = 'b')", "postgres")).toBeUndefined();
    expect(unquoteLiteral("'a' = 'b'", "postgres")).toBeUndefined();
    // Never closed, and one lone quote.
    expect(unquoteLiteral("'abc", "postgres")).toBeUndefined();
    expect(unquoteLiteral("'", "postgres")).toBeUndefined();
    expect(unquoteLiteral("", "postgres")).toBeUndefined();
  });

  test("an unknown dialect decodes the standard form, matching what quoteLiteral writes", () => {
    expect(unquoteLiteral("'a\\b'", undefined)).toBe("a\\b");
    expect(unquoteLiteral("'it''s'", undefined)).toBe("it's");
  });

  // The binding test. The two halves can now only break together, which is what stops a
  // third, half-right copy of the escape rules from being written somewhere else.
  test("round-trips every value quoteLiteral can produce, on every dialect", () => {
    const values = ["", "abc", "it's", "a''b", "a\\b", "a\\", "'", "\\", "a\nb", "a\tb", "a\u0000b", "O'Brien\\"];
    const dialects: DatabaseType[] = ["postgres", "duckdb"];
    for (const dialect of dialects) {
      for (const value of values) {
        expect(unquoteLiteral(quoteLiteral(value, dialect), dialect)).toBe(value);
      }
    }
    // And the backslash-only writer, read by its shared name.
    for (const value of values) expect(unquoteBackslash(literalBackslash(value))).toBe(value);
  });
});

// Oracle reads a quoted string in a date position through the session's NLS_DATE_FORMAT,
// `DD-MON-RR` by default, so the ISO text the generators write is refused with ORA-01861
// (#1400). The literal names its own mask instead, the way the SQL export does.
describe("temporalLiteral", () => {
  test("writes an Oracle date through TO_DATE with the mask of the text's own form", () => {
    expect(temporalLiteral("2026-01-27", "date", "oracle")).toBe("TO_DATE('2026-01-27', 'YYYY-MM-DD')");
  });

  test("writes an Oracle timestamp through TO_TIMESTAMP", () => {
    expect(temporalLiteral("2026-01-27 14:30:00", "timestamp", "oracle")).toBe(
      "TO_TIMESTAMP('2026-01-27 14:30:00', 'YYYY-MM-DD HH24:MI:SS')",
    );
  });

  test("quotes text the mask would not read, rather than writing a literal that fails", () => {
    expect(temporalLiteral("yesterday", "date", "oracle")).toBe("'yesterday'");
    expect(temporalLiteral("2026-01-27", "timestamp", "oracle")).toBe("'2026-01-27'");
    expect(temporalLiteral("2026-01-27T14:30:00Z", "timestamp", "oracle")).toBe("'2026-01-27T14:30:00Z'");
  });

  test("every other dialect, and no dialect, keeps the quoted text it had", () => {
    expect(temporalLiteral("2026-01-27", "date", "postgres")).toBe("'2026-01-27'");
    expect(temporalLiteral("2026-01-27 14:30:00", "timestamp", "duckdb")).toBe("'2026-01-27 14:30:00'");
    expect(temporalLiteral("2026-01-27", "date", undefined)).toBe("'2026-01-27'");
  });
});

describe("a packaged id", () => {
  test("a packaged id is refused by name by every by-type writer, never read from the bundled table", () => {
    // An engine id no bundled engine holds, as a package's engine's id is: no by-type writer may answer another engine's
    // spelling for it.
    const id = `acme${randomUUID().replaceAll("-", "").slice(0, 16)}` as DatabaseType;
    const writers: [string, () => unknown][] = [
      ["quoteLiteral", () => quoteLiteral("x", id)],
      ["temporalLiteral", () => temporalLiteral("2024-01-01", "date", id)],
      ["unquoteLiteral", () => unquoteLiteral("'x'", id)],
      ["positionalPlaceholder", () => positionalPlaceholder(id, 1)],
      ["quoteIdentifier", () => quoteIdentifier("x", id)],
    ];
    for (const [name, write] of writers) {
      let raised: unknown;
      try {
        write();
      } catch (error) {
        raised = error;
      }
      expect([name, raised instanceof UnknownProviderError]).toEqual([name, true]);
      expect([name, (raised as Error).message]).toEqual([
        name,
        `No provider for the connection type "${id}" is installed in this LibreDB Studio.`,
      ]);
    }
  });
});
