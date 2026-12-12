import { describe, test, expect } from "bun:test";
import { resolveSqlGrammar } from "@/lib/sql/grammar";
import {
  type BlockCommentGrammar,
  type BracketGrammar,
  DEFAULT_SQL_GRAMMAR,
  hashRunIsAmbiguous,
  type SqlGrammar,
} from "@libredb/provider-sdk/sql";
import { committedPackageGrammar } from "../../helpers/committed-package-catalog";
import { plantedSqlGrammar, withProceduralScript } from "../../helpers/planted-sql-grammar";

/**
 * The one place a database type becomes a set of grammar facts (#292).
 *
 * This test pins the TABLE, not the implementation: every row below was
 * established from an authoritative source, and a row that was NOT established
 * has to stay at the compatibility default rather than be guessed from a
 * neighbouring dialect. Both halves are asserted, because "which dialects were
 * left undecided" is part of the answer this milestone owes its readers.
 */
/**
 * PostgreSQL's grammar as its provider package's catalog entry composes it (#3177): its facts below are read from the
 * package's declaration, beside the no-connection grammar `resolveSqlGrammar` reads.
 */
const POSTGRES = committedPackageGrammar("provider-postgres", "postgres");

describe("resolveSqlGrammar", () => {
  // ── `#`: established readings ────────────────────────────────────────────
  //

  test.each<[string, SqlGrammar, "comment" | "code"]>([
    ["postgres", POSTGRES, "code"],
    // DuckDB's five facts, each taken against the engine, moved with its grammar into its provider package
    // (libredb-studio-plugins/providers/duckdb/tests/unit/grammar.test.ts).
  ])("%s reads `#` as %s", (_type, grammar, hash) => {
    expect(grammar.hash).toBe(hash);
  });

  // ── Dialects deliberately left undecided ────────────────────────────────
  //
  // No authoritative offline source was established for these, and guessing a
  // dialect's rule from a neighbouring one is exactly what this milestone forbids.
  // They keep today's reading, which costs them nothing they had. LibreDB was the last legacy engine left there, and
  // its provider package serves it since #3182.

  test("a call that names no dialect gets the compatibility default", () => {
    expect(resolveSqlGrammar()).toBe(DEFAULT_SQL_GRAMMAR);
  });

  test("the compatibility default is today's reading, not one of the honest two", () => {
    expect(DEFAULT_SQL_GRAMMAR.hash).toBe("comment-unless-operator");
  });

  // ── `q'…'`: alternate quoting ───────────────────────────────────────────
  //
  // Unlike `#`, this fact is not two engines disagreeing about a character: only
  // an engine whose grammar states the form has it at all, so every other dialect's
  // reading of that text is "a name followed by an ordinary string". No engine
  // Studio bundles states it since Oracle moved into its provider package, so the
  // grammar that reads it is a planted one.

  test("a grammar that states alternate quoting reads `q'…'` as a literal", () => {
    expect(plantedSqlGrammar(withProceduralScript).alternateQuoting).toBe(true);
  });

  test.each<[string, SqlGrammar]>([["postgres", POSTGRES]])(
    "%s does not read `q'…'` as a literal",
    (_type, grammar) => {
      expect(grammar.alternateQuoting).toBe(false);
    },
  );

  test("a call that names no dialect does not read the form either", () => {
    // The compatibility default: before the channel existed no reader here had a
    // branch for the form, so keeping it out is what keeps those answers still.
    expect(DEFAULT_SQL_GRAMMAR.alternateQuoting).toBe(false);
  });

  // ── `[…]`: two readings that cannot both apply (#295) ────────────────────
  //
  // - PostgreSQL: `expression[subscript]` and `expression[lower:upper]` are how it
  //   reads an element and a slice (manual 4.2.3 Subscripts), and array
  //   constructors nest - the manual's own example is `SELECT ARRAY[[1,2],[3,4]]`
  //   (4.2.12 Array Constructors). Identifiers there are quoted with double quotes
  //   (4.1.1), so `[` is never a name quote and the subscript reading is the only
  //   one the dialect has.
  test.each<[string, SqlGrammar, BracketGrammar]>([["postgres", POSTGRES, "subscript"]])(
    "%s reads `[…]` as %s",
    (_type, grammar, bracket) => {
      expect(grammar.bracket).toBe(bracket);
    },
  );

  // A dialect established for ONE character can be undecided about another, so the default is per fact rather than
  // per dialect. No legacy engine is left at the compatibility default for `[…]` since MySQL's and Oracle's moves into
  // their provider packages, whose manifests state their readings (backlog PP395).

  test("the compatibility default reads `[…]` as a quoted name", () => {
    // Today's reading, kept for the same reason as the `#` row: it is what the
    // #291/#299 fixtures assert, and the corrupted-statement shape those closed
    // (`SELECT [a LIMIT 500--b] FROM t`) is what a code reading brings back.
    expect(DEFAULT_SQL_GRAMMAR.bracket).toBe("quoted-identifier");
  });

  // ── `/* … /* … */ … */`: where a block comment ENDS (#300) ────────────────
  //
  // The one grammar fact that moves the end of a construct the reader is
  // otherwise happy with: a second opener written inside a comment is either part
  // of the comment (so the run continues past the next `*/`) or it is nothing at
  // all (so the run ends there and everything after it is the statement's code).
  //

  test.each<[string, SqlGrammar, BlockCommentGrammar]>([["postgres", POSTGRES, "nesting"]])(
    "%s closes a block comment the %s way",
    (_type, grammar, blockComment) => {
      expect(grammar.blockComment).toBe(blockComment);
    },
  );

  test("the compatibility default does not nest block comments", () => {
    // Today's reading again: every fixture written for #275, #280, #287, #291 and
    // #294 calls these readers without a dialect, and `indexOf("*/")` is what they
    // were written against.
    expect(DEFAULT_SQL_GRAMMAR.blockComment).toBe("flat");
  });

  // ── `//`: a THIRD line-comment form (S1 follow-up) ───────────────────────
  //
  // The one fact `grammar.ts` said it could not carry, and the splitter is where
  // that cost was live: `//` hides the rest of the line on TWO shipped engines, so
  // a `;` written inside such a comment is not a statement boundary - and
  // `/api/db/multi-query` RUNS every fragment the splitter returns, so the
  // dialect-blind reading manufactured a bare `DROP` out of text the server reads
  // as one statement. Every row below was probed 2026-08-25 against a live engine,
  // through the surface the provider itself uses, because "it is documented" is not
  // the same claim as "it is what the server does".
  //
  // A comment: `druid`, below; Apache Cassandra's measurement moved with its declaration into its provider package.
  //
  // Code: three engines, each refusing the characters outright, so
  // nothing on that line is hidden - which is the only thing these readers ask.
  //  - `postgres` (18): `SELECT 1 // 2` is "operator does not exist: integer //
  //    integer", so `//` is an OPERATOR NAME there, and `SELECT 1 AS a // note` is
  //    "syntax error at or near \"//\"".
  test.each<[string, SqlGrammar, boolean]>([["postgres", POSTGRES, false]])(
    "%s reads `//` as a line comment: %s",
    (_type, grammar, doubleSlashComment) => {
      expect(grammar.doubleSlashComment).toBe(doubleSlashComment);
    },
  );

  test("the compatibility default does not read `//` as a comment", () => {
    // Today's reading once more: no reader in this folder had a `//` branch before
    // this fact existed, so keeping it out is what leaves every dialect-less
    // fixture answering what it answered.
    expect(DEFAULT_SQL_GRAMMAR.doubleSlashComment).toBe(false);
  });
});

describe("the grammar module", () => {
  test("the module that answers the no-connection grammar exports only its one reader", async () => {
    expect(Object.keys(await import("@/lib/sql/grammar")).sort()).toEqual(["resolveSqlGrammar"]);
  });
});

describe("hashRunIsAmbiguous", () => {
  test("is true only where the reading is the undecided one", () => {
    expect(hashRunIsAmbiguous(DEFAULT_SQL_GRAMMAR)).toBe(true);
    expect(hashRunIsAmbiguous(POSTGRES)).toBe(false);
  });
});

/**
 * How a script is cut (#1312). Each non-default row was measured in the end-to-end pass of
 * 2026-10-03/04 before the fact existed, the cost quoted beside it.
 */
describe("script", () => {
  test("a grammar stating PL/SQL units and SQL*Plus's `/` line reads them, one statement per request", () => {
    // A procedure cut at its inner `;` was stored INVALID (PLS-00103) on Oracle 26ai Free 23.26.3. No engine Studio
    // bundles states the script since Oracle moved into its provider package, so the grammar is a planted one.
    expect(plantedSqlGrammar(withProceduralScript).script).toEqual({
      blocks: "pl-sql",
      separatorLine: "/",
      unit: "statement",
    });
  });

  // PostgreSQL 14's SQL-standard routine body, BEGIN ATOMIC ... END, is code whose every `;` ends a body statement,
  // not the CREATE; every other code `;` still ends a statement.
  test("postgres holds a routine's atomic body and keeps the default otherwise", () => {
    expect({ ...POSTGRES.script, blocks: DEFAULT_SQL_GRAMMAR.script.blocks }).toEqual(DEFAULT_SQL_GRAMMAR.script);
    expect(POSTGRES.script.blocks).toEqual({
      openers: [
        ["CREATE", "FUNCTION"],
        ["CREATE", "PROCEDURE"],
        ["CREATE", "OR", "REPLACE", "FUNCTION"],
        ["CREATE", "OR", "REPLACE", "PROCEDURE"],
      ],
      // Both words: BEGIN alone is a name a column or a parameter may carry, and the statement that opens a transaction.
      bodyStart: ["BEGIN", "ATOMIC"],
    });
  });
});

// Whether `\\` escapes inside every `'…'` and `"…"`. MySQL is the dialect that escapes by
// default, and `NO_BACKSLASH_ESCAPES` in `sql_mode` turns that off per session, so its row
// cannot state it for every connection.
describe("backslashAlwaysEscapes", () => {
  test("the compatibility default does not read a backslash as an escape", () => {
    expect(DEFAULT_SQL_GRAMMAR.backslashAlwaysEscapes).toBe(false);
  });
});

// Two opt-outs from readings every other row shares: whether `$tag$ … $tag$` is a string (`dollarTags`, absent means
// true) and what a backslash means inside `"…"` (`doubleQuoteBackslashEscapes`, absent means the reading
// `backslashAlwaysEscapes` gives both quotes).
describe("dollarTags and doubleQuoteBackslashEscapes", () => {
  test("the compatibility default declares neither", () => {
    expect(DEFAULT_SQL_GRAMMAR.dollarTags).toBeUndefined();
    expect(DEFAULT_SQL_GRAMMAR.doubleQuoteBackslashEscapes).toBeUndefined();
  });

  test("the compatibility default declares no single-quote reading", () => {
    expect(DEFAULT_SQL_GRAMMAR.singleQuoteBackslashEscapes).toBeUndefined();
  });
});

// Four reader facts, each absent (false) on every legacy row but the two below: raw strings (`rawStrings`), optimizer
// hints lexed as code (`hintsAreCode`), a `--` comment a backslash continues (`lineCommentBackslashContinues`) and one
// a lone carriage return ends (`lineCommentEndsAtCarriageReturn`). CQL's lexer has the fourth. Apache Spark's lexer has
// all four, stated by its provider package since its move.
describe("the reader facts of raw strings, hints and line comments", () => {
  test("the compatibility default declares none of the four", () => {
    expect(DEFAULT_SQL_GRAMMAR.rawStrings).toBeUndefined();
    expect(DEFAULT_SQL_GRAMMAR.hintsAreCode).toBeUndefined();
    expect(DEFAULT_SQL_GRAMMAR.lineCommentBackslashContinues).toBeUndefined();
    expect(DEFAULT_SQL_GRAMMAR.lineCommentEndsAtCarriageReturn).toBeUndefined();
  });
});
