/**
 * What Studio's generators write for SQLite: SQLite's cases moved out of the shared tests
 * tests/unit/lib/query-generators.test.ts, tests/unit/lib/query-generators-engine-rows.test.ts and
 * tests/unit/lib/table-count.test.ts, each with its title, describe path, inputs and assertions kept, the engine read
 * from the bundled catalog by SQLite's type as those files read it. The generators' rules over every engine stay in
 * those files. SQLite's switch removes tests/unit/db/sqlite/ whole and names each title here in its case table.
 *
 * SQLite's export keeps every declared type verbatim, so the bare type names it keeps standing alone are the shared
 * ones but the four a SQLite type affinity narrows. The case was SQLite's reading of the shared SQL writing census
 * (tests/unit/db/sql-writing/census.test.ts).
 */
import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { sqlFormsOf } from "@/lib/db/query-generators";
import { SQL_WRITING } from "@/lib/db/sql-writing";
import { BARE_TYPE_FAMILY } from "@/lib/db/sql-writing/shared";
import type { ProviderCapabilities } from "@/lib/db/types";
import * as formatting from "@/lib/db/utils/pool-manager";
import * as generators from "@/lib/query-generators";
import { quoteIdentifier } from "@/lib/query-generators";
import { generatorEngine } from "../../../helpers/generator-engine";

/** A SQL engine's capabilities, as tests/unit/lib/table-count.test.ts states them, with `overrides` on top. */
function caps(overrides: Partial<ProviderCapabilities> = {}): ProviderCapabilities {
  return { queryLanguage: "sql", defaultPort: 5432, ...overrides } as ProviderCapabilities;
}

/** A SQL engine's capabilities, as tests/unit/lib/query-generators.test.ts states them, with `overrides` on top. */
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

describe("quoteIdentifier", () => {
  test("SQLite (defaultPort null): double-quotes mixed-case names", () => {
    expect(quoteIdentifier("users", generatorEngine("sqlite"), makeCaps({ defaultPort: null }))).toBe("users");
    expect(quoteIdentifier("Customer", generatorEngine("sqlite"), makeCaps({ defaultPort: null }))).toBe('"Customer"');
  });
});

describe("sqlFormsOf", () => {
  test.each(["sqlite"] as const)("answers no row for %s, which writes the shared forms", (type) => {
    expect(sqlFormsOf(generatorEngine(type))).toBeUndefined();
  });
});

describe("editable count queries (#702)", () => {
  test("counts a real million-row table, and the generated query accepts a filter", () => {
    const db = new Database(":memory:");
    try {
      db.exec('CREATE TABLE "Order.Items" (id INTEGER PRIMARY KEY)');
      db.exec(
        'WITH RECURSIVE rows(id) AS (SELECT 1 UNION ALL SELECT id + 1 FROM rows WHERE id < 1553900) INSERT INTO "Order.Items" SELECT id FROM rows',
      );
      const query = generators.generateCountQuery(
        ["Order.Items"],
        generatorEngine("sqlite"),
        caps({ defaultPort: null }),
      )!;
      expect(db.query(query).get()).toEqual({ row_count: 1553900 });
      expect(db.query(query.replace(/;$/, " WHERE id <= 7;")).get()).toEqual({ row_count: 7 });
      expect(formatting.formatRowCount(1553900)).toBe("1.6M");
    } finally {
      db.close();
    }
  });
});

/** What an engine that keeps every declared type verbatim stands alone: the shared bare type names but the four the affinity narrows. */
const AFFINITY_STANDS_ALONE = Object.keys(BARE_TYPE_FAMILY).filter(
  (name) => !["enum", "set", "uniqueidentifier", "rowid"].includes(name),
);

describe("SQLite's SQL writing", () => {
  test("SQLite's export keeps every bare type name but the four its affinity narrows standing alone", () => {
    expect(SQL_WRITING.sqlite.export.standsAlone).toEqual(AFFINITY_STANDS_ALONE);
  });
});
