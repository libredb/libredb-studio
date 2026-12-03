/**
 * Redis's tab type: Redis's case moved out of the shared test tests/unit/editor/tab-language.test.ts, under its describe
 * path "resolveTabType", with its title, inputs and assertion kept (`makeCaps` copied). The rule over every declared
 * dialect stays in that file on LibreDB's, etcd's, oxia's and s3's cases. Redis's switch removes tests/unit/db/redis/
 * whole and names each title here in its case table.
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
  test("Redis gets a redis tab even though it declares queryLanguage json (#427)", () => {
    expect(resolveTabType(makeCaps({ queryLanguage: "json", queryDialect: "redis" }))).toBe("redis");
  });
});
