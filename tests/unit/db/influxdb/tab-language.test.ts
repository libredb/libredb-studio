/**
 * InfluxDB's tab type: describe "resolveTabType" > "InfluxDB (queryLanguage influxql, no dialect) gets an influxql tab,
 * not the SQL fallback (InfluxDB spec 6.7)", moved out of the shared test tests/unit/editor/tab-language.test.ts with
 * its title, describe path, inputs and assertion kept (`makeCaps` copied). The rule over every declared query language
 * with no dialect stays in that file on the MongoDB and Neo4j cases. The pair's switch ports or removes
 * tests/unit/db/influxdb/ and names each title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import { resolveTabType } from "@/lib/editor/tab-language";
import type { ProviderCapabilities } from "@/lib/db/types";

function makeCaps(overrides: Partial<ProviderCapabilities> = {}): ProviderCapabilities {
  return {
    queryLanguage: "sql",
    supportsExplain: true,
    supportsExternalQueryLimiting: true,
    supportsInlineRowEdit: true,
    supportsMaintenance: true,
    maintenanceOperations: [],
    supportsConnectionString: true,
    schemaRefreshPattern: "CREATE|ALTER|DROP",
    defaultPort: 5432,
    ...overrides,
  } as ProviderCapabilities;
}

describe("resolveTabType", () => {
  test("InfluxDB (queryLanguage influxql, no dialect) gets an influxql tab, not the SQL fallback (InfluxDB spec 6.7)", () => {
    expect(resolveTabType(makeCaps({ queryLanguage: "influxql" }))).toBe("influxql");
  });
});
