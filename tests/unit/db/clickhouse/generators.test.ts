/**
 * ClickHouse's generated statements: ClickHouse's cases moved out of the shared tests
 * tests/unit/lib/query-generators.test.ts (its generation describe, with its section comment, and its case of the path
 * describe) and tests/unit/lib/query-generators-engine-rows.test.ts (its `sqlFormsOf` row, as a one-row `test.each`, so
 * the printed title is the same), each with its title, describe path, inputs and assertions kept, and `makeCaps`
 * copied. The rules over every engine's generator forms stay in those files, the path rules on a planted SQL package
 * engine that writes the shared forms. ClickHouse's switch removes tests/unit/db/clickhouse/ whole and names each title
 * here in its case table.
 */
import { describe, expect, test } from "bun:test";
import { sqlFormsOf } from "@/lib/db/query-generators";
import type { ProviderCapabilities } from "@/lib/db/types";
import { generateSelectQuery, generateTableQuery, quoteIdentifier, quoteObjectPath } from "@/lib/query-generators";
import type { ColumnSchema } from "@/lib/types";
import { generatorEngine } from "../../../helpers/generator-engine";

function makeCaps(overrides: Partial<ProviderCapabilities> = {}): ProviderCapabilities {
  return {
    queryLanguage: "sql",
    supportsExplain: true,
    supportsExternalQueryLimiting: true,
    supportsInlineRowEdit: true,
    supportsMaintenance: true,
    maintenanceOperations: [],
    supportsConnectionString: true,
    defaultPort: 5432,
    schemaRefreshPattern: "CREATE|ALTER|DROP|TRUNCATE",
    ...overrides,
  };
}

// ============================================================================
// ClickHouse (issue #264): no dialect branch of its own, and that is the claim
// under test: every string below was run against ClickHouse 26.7.1 and accepted.
// ============================================================================

describe("ClickHouse (8123) generation", () => {
  const clickhouseCaps = makeCaps({ defaultPort: 8123 });

  test("generateTableQuery emits the bare statement", () => {
    expect(generateTableQuery(["events"], generatorEngine("clickhouse"), clickhouseCaps)).toBe("SELECT * FROM events;");
  });

  test("generateTableQuery qualifies and quotes a database-scoped table per segment", () => {
    // Cross-database tables are addressed as `database.table`, so the dot must stay
    // a separator; ClickHouse is case-sensitive, so a mixed-case name needs quoting.
    expect(generateTableQuery(["demo", "Events"], generatorEngine("clickhouse"), clickhouseCaps)).toBe(
      'SELECT * FROM demo."Events";',
    );
  });

  test("generateSelectQuery emits a double-quoted column list and LIMIT 100", () => {
    const cols: ColumnSchema[] = [
      { name: "id", type: "Int32", nullable: false, isPrimary: true },
      { name: "Name", type: "Nullable(String)", nullable: true, isPrimary: false },
    ];
    expect(generateSelectQuery(["demo", "regtest"], cols, generatorEngine("clickhouse"), clickhouseCaps)).toBe(
      'SELECT\n  id,\n  "Name"\nFROM demo.regtest\nWHERE 1=1\nLIMIT 100;',
    );
  });

  test("no generated bound at all, so there is none to misplace (#264 re-aimed)", () => {
    // The old shape of this guard pinned the generated `LIMIT 50` as the LAST clause,
    // because `... FORMAT TSV LIMIT 1` is a syntax error while `... LIMIT 1 FORMAT TSV`
    // is not. #816 removed the generated bound, so there is nothing here to misplace.
    //
    // THE HAZARD MOVED, it did not go away: the limiter still appends a bound to
    // whatever the user typed. Its answer for a statement ending in `FORMAT` or
    // `SETTINGS` - return it untouched with `wasLimited: false`, which is why the
    // route then offers no Load More - is pinned in
    // tests/integration/db/clickhouse-provider.test.ts, not here.
    const out = generateTableQuery(["events"], generatorEngine("clickhouse"), clickhouseCaps);
    expect(out).toBe("SELECT * FROM events;");
    expect(out).not.toContain("LIMIT");
  });

  test("quoteIdentifier keeps plain lowercase bare and double-quotes anything else", () => {
    // ClickHouse never folds case, so quoting is only about parseability, and its
    // quote character is the double quote the default branch already emits.
    expect(quoteIdentifier("events", generatorEngine("clickhouse"), clickhouseCaps)).toBe("events");
    expect(quoteIdentifier("Events", generatorEngine("clickhouse"), clickhouseCaps)).toBe('"Events"');
    expect(quoteIdentifier("weird name", generatorEngine("clickhouse"), clickhouseCaps)).toBe('"weird name"');
    expect(quoteIdentifier('we"ird', generatorEngine("clickhouse"), clickhouseCaps)).toBe('"we""ird"');
  });

  test("quoteObjectPath keeps the database separator intact", () => {
    expect(quoteObjectPath(["demo", "regtest"], generatorEngine("clickhouse"), clickhouseCaps)).toBe("demo.regtest");
    expect(quoteObjectPath(["demo", "Events"], generatorEngine("clickhouse"), clickhouseCaps)).toBe('demo."Events"');
  });
});

describe("the generated statement addresses an object by its path", () => {
  const clickhouseCaps = makeCaps({ defaultPort: 8123 });

  test("ClickHouse qualifies a table in a non-default database", () => {
    // Reproduced on ClickHouse 25.8 with the connection defaulted to `demo`: clicking
    // `reporting.regions` generated `SELECT * FROM regions LIMIT 50;` and the server
    // answered `Code: 60 ... Maybe you meant reporting.regions?`.
    expect(generateTableQuery(["reporting", "regions"], generatorEngine("clickhouse"), clickhouseCaps)).toBe(
      "SELECT * FROM reporting.regions;",
    );
  });
});

describe("sqlFormsOf", () => {
  test.each(["clickhouse"] as const)("answers no row for %s, which writes the shared forms", (type) => {
    expect(sqlFormsOf(generatorEngine(type))).toBeUndefined();
  });
});
