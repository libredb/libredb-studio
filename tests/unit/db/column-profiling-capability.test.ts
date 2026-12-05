import { describe, expect, test } from "bun:test";
import { SHIPPED_DATABASE_TYPES } from "@/lib/db/compatibility";
import { createDatabaseProvider } from "@/lib/db/factory";
import { offersColumnProfiling, type ProviderCapabilities } from "@/lib/db/types";
import { CENSUS_CONNECTION, censusConnection } from "../../helpers/census-connection";

/**
 * `supportsColumnProfiling` across every shipped provider.
 *
 * The opt-out withholds the column profiler from an SQL engine, whose profile is otherwise offered by the language
 * rule alone. No legacy provider declares it since Snowflake and Apache Spark, the last, moved into their packages;
 * declared anywhere it would take the profiler from an engine where it costs nothing. So the declaring set is held to
 * `[]`, read from the census connection, and every provider leaves the field absent. A package's SQL engine withholds
 * the profile as manifest data (`editor.withholdsColumnProfile`), held in tests/unit/lib/db/server-catalog.test.ts.
 */
describe("supportsColumnProfiling across the shipped providers", () => {
  test("no legacy provider declares it", async () => {
    const declarers: string[] = [];
    for (const type of SHIPPED_DATABASE_TYPES) {
      const capabilities = (await createDatabaseProvider(CENSUS_CONNECTION[type])).getCapabilities();
      if (capabilities.supportsColumnProfiling !== undefined) declarers.push(type);
    }
    expect(declarers).toEqual([]);
  });
});

describe("offersColumnProfiling and the opt-out", () => {
  const sql = { queryLanguage: "sql" } as ProviderCapabilities;

  test("an SQL engine declaring false is not offered the profiler", () => {
    expect(offersColumnProfiling({ ...sql, supportsColumnProfiling: false }, null)).toBe(false);
  });

  test("an SQL engine without the field keeps the SQL rule", () => {
    expect(offersColumnProfiling(sql, null)).toBe(true);
  });

  test("a non-SQL engine keeps its answer", () => {
    expect(offersColumnProfiling({ queryLanguage: "json" } as ProviderCapabilities, null)).toBe(false);
    expect(offersColumnProfiling({ queryLanguage: "promql" } as ProviderCapabilities, null)).toBe(false);
  });
});
