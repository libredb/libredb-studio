import { describe, test, expect } from "bun:test";
import { isDangerousQuery } from "../../helpers/browser-gate-by-type";
import { committedPackageGrammar } from "../../helpers/committed-package-catalog";
import { inspectAgentStatement } from "@/lib/db/operations/statement-guard";
import { applyLimitUnderGrammar, applyQueryLimit } from "@/lib/db/utils/query-limiter";
import { checkReadOnlyStatement } from "@/lib/mcp/guards/execution-fence";
import { resolveSqlGrammar, type SqlGrammar } from "@/lib/sql/grammar";
import { hasLoneCarriageReturnInLineComment } from "@/lib/sql/spans";
import { readStatementEnd } from "@/lib/sql/statement-end";

/**
 * A lone carriage return inside a `--` comment ends the comment on some engines and is comment text on others, and one
 * connection type can reach servers from both groups (the measured list is in docs/editor/query-optimization.md). So
 * the text is ambiguous whatever the grammar row says, and every safety decision fails closed on it: the editor gate
 * asks, the agent guard refuses, the EXPLAIN check counts it as more than one statement, and the limiter leaves it
 * unbounded. Each case below runs under every reading here: the dialect-less one, and PostgreSQL's as its provider
 * package declares it, read from its grammar on the server and from its served entry in the browser. No engine Studio
 * bundles has a by-type grammar row since LibreDB's move into its provider package (#3182).
 */
interface Reading {
  readonly label: string;
  readonly grammar: SqlGrammar;
  /** The connection type the browser's gate reads the engine's served entry by, undefined for no connection. */
  readonly type: string | undefined;
}

const READINGS: readonly Reading[] = [
  { label: "no dialect", grammar: resolveSqlGrammar(undefined), type: undefined },
  { label: "postgres", grammar: committedPackageGrammar("provider-postgres", "postgres"), type: "postgres" },
];

// Code after the carriage return that a reading which ends the comment there runs, while a reading that keeps the
// comment to the line feed sees none of it.
const CODE_AFTER_CR = [
  "SELECT 1 -- x\r; DELETE FROM t",
  "-- x\rDELETE FROM t",
  "WITH a AS (SELECT 1) -- x\r, b AS (DELETE FROM t RETURNING 1) SELECT * FROM a",
  // A space outside ASCII is not whitespace to every engine: measured, SQL Server 2022 runs the DELETE after U+00A0,
  // U+2028 or U+3000, and PostgreSQL 17.6 reads U+00A0 as part of a name.
  "SELECT 1 -- x\r ; DELETE FROM t",
  "SELECT 1 -- x\r ; DELETE FROM t",
  "SELECT 1 -- x\r　DELETE FROM t",
];

// The other direction: after the carriage return a run opens that, under a reading which ends the comment there, hides
// the write written after the line feed, which a reading that keeps the comment to the line feed runs.
const RUN_OPENED_AFTER_CR = [
  "SELECT 1 -- x\r/*\n; DELETE FROM t -- */",
  "SELECT 1 -- x\r'\n; DELETE FROM t -- '",
  "SELECT 1 -- x\r$$\n; DELETE FROM t -- $$",
  'SELECT 1 -- x\r"\n; DELETE FROM t -- "',
];

const AMBIGUOUS = [...CODE_AFTER_CR, ...RUN_OPENED_AFTER_CR, "SELECT id FROM t -- note\rWHERE id = 1"];

// A carriage return the engines all read alike: one paired with its line feed, one inside a literal or a block
// comment, one outside any comment, and one with nothing but whitespace after it in the comment.
const UNAMBIGUOUS = [
  "SELECT id FROM t -- note\r\nWHERE id = 1",
  "SELECT '-- a\rb' AS s FROM t",
  "SELECT 1 /* a\rb */ FROM t",
  "SELECT 1\r, 2 FROM t",
  "SELECT 1 FROM t -- note\r",
  "SELECT 1 FROM t -- note\r \r\n",
];

describe("hasLoneCarriageReturnInLineComment", () => {
  for (const { label, grammar } of READINGS) {
    test(`${label}: finds each ambiguous text`, () => {
      for (const sql of AMBIGUOUS) expect(hasLoneCarriageReturnInLineComment(sql, grammar)).toBe(true);
    });

    test(`${label}: passes each text the engines read alike`, () => {
      for (const sql of UNAMBIGUOUS) {
        expect(hasLoneCarriageReturnInLineComment(sql, grammar)).toBe(false);
      }
    });
  }

  test("the default grammar is the dialect-less reading", () => {
    expect(hasLoneCarriageReturnInLineComment(CODE_AFTER_CR[0])).toBe(true);
    expect(hasLoneCarriageReturnInLineComment(UNAMBIGUOUS[0])).toBe(false);
  });
});

describe("the confirmation gate asks about such a text", () => {
  for (const { label, type } of READINGS) {
    test(`${label}: asks`, () => {
      for (const sql of AMBIGUOUS) expect(isDangerousQuery(sql, type)).toBe(true);
    });

    test(`${label}: asks nothing about a carriage return the engines read alike`, () => {
      for (const sql of UNAMBIGUOUS) expect(isDangerousQuery(sql, type)).toBe(false);
    });
  }
});

describe("the agent and MCP statement guard refuses such a text", () => {
  test.each(AMBIGUOUS)("refuses %p", (sql) => {
    expect(inspectAgentStatement(sql)).toBe("DIALECT_AMBIGUOUS_TEXT");
    expect(inspectAgentStatement(sql, { allowPlanExecution: true })).toBe("DIALECT_AMBIGUOUS_TEXT");
    expect(checkReadOnlyStatement(sql)).toBe("DIALECT_AMBIGUOUS_TEXT");
  });

  test.each(UNAMBIGUOUS)("admits %p", (sql) => {
    expect(inspectAgentStatement(sql)).toBeNull();
  });
});

describe("the row limiter leaves such a text unbounded rather than place a bound in it", () => {
  const READS = ["SELECT id FROM t -- note\rWHERE id = 1", "SELECT id FROM t -- note\r/*\nWHERE id = 1 -- */"];

  test("the statement's end may not be cut", () => {
    for (const sql of READS) expect(readStatementEnd(sql, resolveSqlGrammar(undefined)).rewritable).toBe(false);
    expect(readStatementEnd(UNAMBIGUOUS[0], resolveSqlGrammar(undefined)).rewritable).toBe(true);
  });

  for (const { label, grammar } of READINGS) {
    test(`${label}: the text comes back unchanged and not limited`, () => {
      for (const sql of READS) {
        for (const offset of [0, 100]) {
          const limited = applyLimitUnderGrammar(sql, 50, offset, grammar);
          expect(limited.sql).toBe(sql);
          expect(limited.wasLimited).toBe(false);
        }
      }
    });
  }

  test("a comment ended by CR LF is still bounded after it", () => {
    expect(applyQueryLimit(UNAMBIGUOUS[0], 50, 0, {}, undefined).sql).toBe(
      "SELECT id FROM t -- note\r\nWHERE id = 1 LIMIT 50",
    );
  });
});
