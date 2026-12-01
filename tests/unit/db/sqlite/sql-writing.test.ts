/**
 * What Studio's generators write for SQLite: SQLite's cases moved out of the shared tests
 * tests/unit/lib/query-generators.test.ts, tests/unit/lib/query-generators-engine-rows.test.ts and
 * tests/unit/lib/table-count.test.ts, each with its title, describe path, inputs and assertions kept, the engine read
 * from the bundled catalog by SQLite's type as those files read it. The generators' rules over every engine stay in
 * those files. SQLite's switch removes tests/unit/db/sqlite/ whole and names each title here in its case table.
 */
import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { sqlFormsOf } from "@/lib/db/query-generators";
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
