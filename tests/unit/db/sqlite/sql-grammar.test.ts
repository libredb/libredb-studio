/**
 * SQLite's SQL grammar facts, as the readers of its statement text read them: SQLite's cases moved out of the shared
 * tests tests/unit/sql/grammar.test.ts, tests/unit/sql/spans.test.ts, tests/unit/sql/statement-end.test.ts and
 * tests/unit/db/query-limiter.test.ts, each with its title, describe path, inputs and assertions kept. The rules over
 * every grammar stay in those files. SQLite's switch removes tests/unit/db/sqlite/ whole and names each title here in
 * its case table.
 */
import { describe, expect, test } from "bun:test";
import type { BlockCommentGrammar, BracketGrammar, SqlGrammar } from "@libredb/provider-sdk/sql";
import { applyQueryLimit } from "@/lib/db/utils/query-limiter";
import { resolveSqlGrammar } from "@/lib/sql/grammar";
import { readSqlSpan } from "@/lib/sql/spans";
import { readStatementEnd } from "@/lib/sql/statement-end";
import type { DatabaseType } from "@/lib/types";

/** The kind and text of the span starting at `index`, as tests/unit/sql/spans.test.ts reads it. */
function spanOf(sql: string, index = 0, grammar?: SqlGrammar): string | null {
  const span = readSqlSpan(sql, index, grammar);
  return span === null ? null : `${span.kind}|${sql.slice(index, span.end)}`;
}

describe("resolveSqlGrammar", () => {
  // - SQLite: the bundled SQLite amalgamation classifies `#` as `CC_VARALPHA`
  //   (a bind-variable prefix, i.e. code) and opens comments on `--` and `/*`.
  test.each<[DatabaseType, "comment" | "code"]>([["sqlite", "code"]])("%s reads `#` as %s", (type, hash) => {
    expect(resolveSqlGrammar(type).hash).toBe(hash);
  });

  test.each<DatabaseType>(["sqlite"])("%s does not read `q'…'` as a literal", (type) => {
    expect(resolveSqlGrammar(type).alternateQuoting).toBe(false);
  });

  // - SQLite: the SQLite amalgamation bundled with `better-sqlite3` classifies
  //   `[` as `CC_QUOTE2` - "`[...]` style quoted ids", the Microsoft-style form -
  //   so it is a name there too.
  test.each<[DatabaseType, BracketGrammar]>([["sqlite", "quoted-identifier"]])(
    "%s reads `[…]` as %s",
    (type, bracket) => {
      expect(resolveSqlGrammar(type).bracket).toBe(bracket);
    },
  );

  // - SQLite: the bundled amalgamation's tokenizer (`case CC_SLASH`) scans for the
  //   first `*/` with no depth count at all.
  test.each<[DatabaseType, BlockCommentGrammar]>([["sqlite", "flat"]])(
    "%s closes a block comment the %s way",
    (type, blockComment) => {
      expect(resolveSqlGrammar(type).blockComment).toBe(blockComment);
    },
  );

  //  - `sqlite` (the bundled driver): 'near "/": syntax error'.
  test.each<[DatabaseType, boolean]>([["sqlite", false]])(
    "%s reads `//` as a line comment: %s",
    (type, doubleSlashComment) => {
      expect(resolveSqlGrammar(type).doubleSlashComment).toBe(doubleSlashComment);
    },
  );
});

describe("script", () => {
  test.each<DatabaseType>(["sqlite"])("%s reads a trigger body", (type) => {
    // A trigger cut at its inner `;` was "incomplete input" on SQLite 3.50.4.
    expect(resolveSqlGrammar(type).script).toEqual({ blocks: "trigger-body", separatorLine: null, unit: "statement" });
  });
});

describe("readSqlSpan", () => {
  describe("a named dialect decides where a block comment ends", () => {
    const SQLITE = resolveSqlGrammar("sqlite");

    const NESTED = "/* a /* b */ c */ SELECT 1";

    test.each<[string, SqlGrammar | undefined]>([["sqlite", SQLITE]])(
      "a flat grammar (%s) closes it at the first delimiter",
      (_label, grammar) => {
        expect(spanOf(NESTED, 0, grammar)).toBe("block-comment|/* a /* b */");
      },
    );
  });
});

describe("readStatementEnd", () => {
  describe("rewritable", () => {
    test.each<[string, string, DatabaseType]>([["a SQLite bind variable", "SELECT * FROM t WHERE id = #id", "sqlite"]])(
      "a code grammar keeps %s as the statement's own text and allows the cut",
      (_label, sql, type) => {
        expect(readStatementEnd(sql, resolveSqlGrammar(type))).toEqual({ end: sql.length, rewritable: true });
      },
    );
  });
});

describe("a named dialect changes the reading; naming none does not", () => {
  test.each<[string, string, "sqlite", string]>([
    ["a SQLite bind variable", "SELECT * FROM t WHERE id = #id", "sqlite", "SELECT * FROM t WHERE id = #id LIMIT 500"],
  ])("%s is bounded under a code grammar and left alone without one", (_label, sql, type, expected) => {
    expect(applyQueryLimit(sql, 500).wasLimited).toBe(false);

    const result = applyQueryLimit(sql, 500, 0, {}, type);
    expect(result.sql).toBe(expected);
    expect(result.wasLimited).toBe(true);
  });
});
