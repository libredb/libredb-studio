import { describe, expect, test } from "bun:test";
import { identifierDoubleQuoted } from "@/lib/db/sql-writing/shared";
import { quoteIdentifier } from "@/lib/sql/identifier";

// A column name reaching this helper is arbitrary engine output: a result field can
// be named by any alias the query wrote, including one that spells SQL. Quoting has
// to make the name inert, which means escaping the closing quote character too —
// without that, a name carrying one ends the quoted span and the rest is parsed as
// statement text (PR #289 review).

describe("quoteIdentifier", () => {
  // A dialect's quoting is its row's writer, read here by the shared name a provider package binds: no engine Studio
  // bundles names one by type since LibreDB's move into its provider package (#3182).
  test("wraps a name in the quoting characters the dialect uses", () => {
    expect(identifierDoubleQuoted("name")).toBe('"name"');
  });

  test("falls back to the standard form when no dialect is known", () => {
    // A generator with no connection to name a dialect still has to quote the
    // names it builds from result data; the standard form is what such a
    // generator can claim, and it is what these callers already emitted.
    expect(quoteIdentifier("name", undefined)).toBe('"name"');
    expect(quoteIdentifier('a"b', undefined)).toBe('"a""b"');
  });

  test("leaves a name that spells SQL inert", () => {
    const hostile = "x = 1; DELETE FROM users; --";

    expect(quoteIdentifier(hostile, undefined)).toBe('"x = 1; DELETE FROM users; --"');
    expect(identifierDoubleQuoted(hostile)).toBe('"x = 1; DELETE FROM users; --"');
  });

  test("preserves a name that needs quoting to be legal at all", () => {
    // Spaces and reserved words are the everyday reason to quote; before this
    // helper the inline editor emitted them bare and the engine rejected the SQL.
    expect(quoteIdentifier("first name", undefined)).toBe('"first name"');
    expect(identifierDoubleQuoted("order")).toBe('"order"');
  });
});
