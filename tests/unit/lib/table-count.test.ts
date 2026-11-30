import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import * as generators from "@/lib/query-generators";
import * as formatting from "@/lib/db/utils/pool-manager";
import { createDatabaseProvider } from "@/lib/db/factory";
import { offersCountQuery, type ProviderCapabilities } from "@/lib/db/types";
import type { DatabaseType } from "@/lib/types";
import { censusConnection } from "../../helpers/census-connection";
import { censusOf } from "../../helpers/engine-census";
import { legacyEngineIds } from "../../helpers/shipped-engines";
import { bundledGeneratorCatalog, generatorEngine } from "../../helpers/generator-engine";

function caps(overrides: Partial<ProviderCapabilities> = {}): ProviderCapabilities {
  return { queryLanguage: "sql", defaultPort: 5432, ...overrides } as ProviderCapabilities;
}

describe("compact row counts (#702)", () => {
  test("the title distinguishes a reported figure from an unavailable count", () => {
    expect(formatting.formatRowCountTitle(1553900)).toContain("1,553,900");
    expect(formatting.formatRowCountTitle(1553900)).toContain("estimate");
    expect(formatting.formatRowCountTitle(-1)).toBe("Row count unavailable");
    expect(formatting.formatRowCountTitle(Number.NaN)).toBe("Row count unavailable");
  });
  test.each([
    [0, "0"],
    [999, "999"],
    [1000, "1K"],
    [1553900, "1.6M"],
    [1e6, "1M"],
    [1e9, "1B"],
    [1e12, "1T"],
    [999999, "1M"],
    [-1, "N/A"],
    [Number.NaN, "N/A"],
    [Number.POSITIVE_INFINITY, "N/A"],
    [Number.NEGATIVE_INFINITY, "N/A"],
  ])("formats %s as %s", (value, expected) => {
    expect(formatting.formatRowCount(value as number)).toBe(expected);
  });
});

/**
 * What `generateCountQuery` writes for every legacy engine, from each provider's OWN
 * `getCapabilities()` rather than from a hand-built capabilities object. A synthetic fixture
 * can claim a terminator or a quote character the provider does not declare and pass anyway:
 * the first version of this file expected `;` after Trino and OpenSearch, both of which declare
 * `statementTerminator: "none"`. Nothing here connects; see `CENSUS_CONNECTION`.
 *
 * The object segment is `Order"Items` so every row shows its dialect's quote and its escape,
 * and each container level is a plain lower-case name so the row shows which engines quote a
 * name that needs no quoting. `null` is "no action": a language with no count grammar here, or
 * a derived grouping with nothing to count. Each legacy engine's expected statement is `tableCount` in its census
 * module (tests/helpers/engine-census/), and every legacy engine has exactly one, so no engine is skipped.
 */
const TYPES = legacyEngineIds();

async function censusCapabilities(type: DatabaseType): Promise<ProviderCapabilities> {
  return (await createDatabaseProvider(censusConnection(type))).getCapabilities();
}

function censusPath(capabilities: ProviderCapabilities): string[] {
  return [...(capabilities.containerLevels ?? []).map((_, index) => `c${index}`), 'Order"Items'];
}

describe("editable count queries (#702)", () => {
  test("some, not all, of the legacy engines are written a count, so both arms of the walk below are read", () => {
    const counted = TYPES.filter((type) => censusOf(type).tableCount !== null);
    expect(counted.length).toBeGreaterThan(0);
    expect(counted.length).toBeLessThan(TYPES.length);
  });

  test.each([...TYPES])("%s writes the count its own capabilities call for, with no result limit", async (type) => {
    const capabilities = await censusCapabilities(type);
    const expected = censusOf(type).tableCount;
    expect(offersCountQuery(capabilities, generatorEngine(type).client.editor.dialect)).toBe(expected !== null);
    expect(generators.generateCountQuery(censusPath(capabilities), generatorEngine(type), capabilities)).toBe(expected);
  });

  test("unresolved metadata is not a permission", () => {
    expect(offersCountQuery(undefined, null)).toBe(false);
  });

  test("MongoDB emits an editable count/filter document with a lossless collection name", () => {
    const capabilities = caps({
      queryLanguage: "json",
      defaultPort: 27017,
      containerLevels: [{ id: "schema", label: "Database", labelPlural: "Databases" }],
    });
    const collection = 'Order.Items"\n';
    expect(
      JSON.parse(generators.generateCountQuery(["shop", collection], generatorEngine("mongodb"), capabilities)!),
    ).toEqual({
      database: "shop",
      collection,
      operation: "count",
      filter: {},
    });
  });

  test("a derived grouping on a language that has a count grammar is still not counted", () => {
    // No shipped provider pairs the two, so the census above cannot reach this arm: Redis and
    // LibreDB are refused by their dialect first. The grouping alone must be enough.
    const derived = caps({ tablesAreDerivedGroupings: true });
    expect(offersCountQuery(derived, null)).toBe(false);
    expect(generators.generateCountQuery(["user:*"], generatorEngine("postgres"), derived)).toBeNull();
  });

  test("a count is written only where the engine's entry offers it", async () => {
    // The bundled engine whose dialect row offers a count, found by what its entry states, and a crafted copy of its
    // entry whose row withholds it: the copy is written no count, beside the same capabilities.
    const offering = bundledGeneratorCatalog().engines.find(
      ({ client }) => client.editor.dialect?.offersCountQuery === true,
    );
    if (offering === undefined) throw new Error("no bundled dialect row offers a count");
    const capabilities = await censusCapabilities(offering.id as DatabaseType);
    const path = censusPath(capabilities);
    expect(generators.generateCountQuery(path, offering, capabilities)).not.toBeNull();
    const crafted = structuredClone(offering) as { client: { editor: { dialect: { offersCountQuery: boolean } } } };
    crafted.client.editor.dialect.offersCountQuery = false;
    const withheld = crafted as unknown as typeof offering;
    expect(offersCountQuery(capabilities, withheld.client.editor.dialect)).toBe(false);
    expect(generators.generateCountQuery(path, withheld, capabilities)).toBeNull();
  });

  test("refuses an empty object address", () => {
    expect(() => generators.generateCountQuery([], generatorEngine("postgres"), caps())).toThrow("no segments");
  });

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
