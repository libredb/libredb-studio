import { describe, test, expect } from "bun:test";
import { EXPLAIN_FORMATS, getExplainStrategy } from "@/lib/explain";
import type { ExplainFormat } from "@/lib/db/types";
import { DEFAULT_SQL_GRAMMAR } from "@libredb/provider-sdk/sql";
import { WRITE_BEHIND_A_NESTED_COMMENT, withBlockComment } from "../../../helpers/strategy-grammar";

/** The grammar handed to every format's strategy here: the statements these cases explain read the same under any grammar. */
const HANDED_GRAMMAR = DEFAULT_SQL_GRAMMAR;

/**
 * Every registered format. A Record rather than an array so that adding a member to
 * `ExplainFormat` without listing it here is a compile error, the same way the registry
 * itself is exhaustive.
 */
const EVERY_FORMAT: Record<ExplainFormat, true> = {
  "postgres-json": true,
  "postgres-text": true,
  "postgres-text-analyze": true,
  "mysql-json": true,
  "mysql-text": true,
  "sqlite-queryplan": true,
  "couchbase-json": true,
  "clickhouse-json": true,
  "druid-native": true,
  "trino-json": true,
  "duckdb-json": true,
  "databend-text": true,
  "bigquery-dryrun": true,
  "snowflake-json": true,
  "spark-text": true,
  "plan-rows": true,
};

/**
 * The editor asks for a live estimate while the person types only where the strategy's plan request is a free dry
 * run: BigQuery's validates and prices the statement without running or billing it. Every other format's plan is
 * asked for on demand, so the shared editor names no format of its own.
 */
describe("the live estimate", () => {
  test("is declared by exactly the formats whose plan request is a free dry run", () => {
    const live = (Object.keys(EVERY_FORMAT) as ExplainFormat[]).filter(
      (format) => getExplainStrategy(format)?.liveEstimate === true,
    );
    expect(live).toEqual(["bigquery-dryrun"]);
  });
});

/**
 * The estimate is what the editor asks for in the background beside every run of a
 * SELECT, so no strategy may build an executing form for it. `postgres-json` once
 * ignored the mode and answered `EXPLAIN (ANALYZE, ...)`, which ran every SELECT twice
 * (#1311). `ANALYZE` is the word every dialect here uses for its executing form.
 */
describe("the estimate mode never executes", () => {
  test.each(Object.keys(EVERY_FORMAT) as ExplainFormat[])("%s builds no ANALYZE for an estimate", (format) => {
    const built = getExplainStrategy(format)?.buildSql("SELECT 1", "estimate", HANDED_GRAMMAR);
    expect(built).toBeString();
    expect(built).not.toMatch(/\bANALY[SZ]E\b/i);
  });
});

/**
 * A plan request skips the confirmation gate, so a strategy builds a statement only for a read. A strategy whose two
 * modes differ runs the statement for its analyze plan, so it must read the statement under the grammar it is handed:
 * where block comments nest, the write behind a comment that holds a SELECT is a write.
 */
describe("a strategy that executes reads the handed grammar", () => {
  const nesting = withBlockComment(DEFAULT_SQL_GRAMMAR, "nesting");

  test.each([...EXPLAIN_FORMATS])(
    "a strategy whose analyze statement differs from its estimate statement declines a write hidden behind a comment the handed grammar nests (%s)",
    (format) => {
      const strategy = getExplainStrategy(format);
      if (strategy === null) throw new Error(`no strategy is registered for ${format}`);
      if (strategy.buildSql("SELECT 1", "analyze", nesting) === strategy.buildSql("SELECT 1", "estimate", nesting))
        return;
      expect(strategy.buildSql(WRITE_BEHIND_A_NESTED_COMMENT, "analyze", nesting)).toBeNull();
    },
  );
});

/** Texts that do not lead with SELECT or WITH under any grammar: writes, a comment-led write and an empty text. */
const NOT_A_READ = [
  "INSERT INTO t VALUES (1)",
  "UPDATE t SET a = 1",
  "DELETE FROM t",
  "DROP TABLE t",
  "CREATE TABLE t (a INT)",
  "-- note\nDELETE FROM t",
  "/* note */ DELETE FROM t",
  "",
];

/**
 * A strategy builds a statement for a text that leads with SELECT or WITH, or states `planByRequest`: its statement is
 * the caller's text as written, sent with the execute request field `plan` to a session whose execute plans it without
 * running it.
 */
describe("a strategy builds a plan only for a read, or plans the caller's statement by request", () => {
  test.each([...EXPLAIN_FORMATS])(
    "every strategy builds a statement only for a text that leads with SELECT or WITH, or states that it plans the caller's statement by request (%s)",
    (format) => {
      const strategy = getExplainStrategy(format);
      if (strategy === null) throw new Error(`no strategy is registered for ${format}`);
      if (strategy.planByRequest === true) {
        for (const mode of ["estimate", "analyze"] as const) {
          for (const text of NOT_A_READ) expect(strategy.buildSql(text, mode, HANDED_GRAMMAR)).toBe(text);
        }
        return;
      }
      for (const rule of ["nesting", "flat"] as const) {
        const grammar = withBlockComment(DEFAULT_SQL_GRAMMAR, rule);
        for (const mode of ["estimate", "analyze"] as const) {
          for (const text of NOT_A_READ)
            expect({ rule, mode, text, built: strategy.buildSql(text, mode, grammar) }).toEqual({
              rule,
              mode,
              text,
              built: null,
            });
        }
      }
    },
  );
});

describe("getExplainStrategy", () => {
  test("resolves postgres-json", () => {
    expect(getExplainStrategy("postgres-json")?.format).toBe("postgres-json");
  });

  test("resolves mysql-json", () => {
    expect(getExplainStrategy("mysql-json")?.format).toBe("mysql-json");
  });

  test("resolves postgres-text", () => {
    expect(getExplainStrategy("postgres-text")?.format).toBe("postgres-text");
  });

  test("resolves postgres-text-analyze", () => {
    expect(getExplainStrategy("postgres-text-analyze")?.format).toBe("postgres-text-analyze");
  });

  test("resolves mysql-text", () => {
    expect(getExplainStrategy("mysql-text")?.format).toBe("mysql-text");
  });

  test("resolves snowflake-json", () => {
    expect(getExplainStrategy("snowflake-json")?.format).toBe("snowflake-json");
  });

  test("resolves spark-text", () => {
    expect(getExplainStrategy("spark-text")?.format).toBe("spark-text");
  });

  test("returns null for undefined (provider without explain support)", () => {
    expect(getExplainStrategy(undefined)).toBeNull();
  });
});
