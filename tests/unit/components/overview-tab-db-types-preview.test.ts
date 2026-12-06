import { describe, expect, test } from "bun:test";
import { DB_TYPES_PREVIEW } from "@/components/admin/tabs/OverviewTab";
import type { DatabaseType } from "@/lib/types";
import { publishedClientCatalog } from "../../helpers/planted-client-catalog";

// Use the real preview and the published catalog (the bundled engines and the provider packages Studio's build bundles,
// as GET /api/engines answers it), without module mocks. The card's render tests read the served catalog's display
// names, so category coverage is checked independently here using stable type-ids rather than display copy.
const EXTERNAL_ENGINES: readonly string[] = publishedClientCatalog()
  .engines.filter((engine) => engine.client.location === "external")
  .map((engine) => engine.id);

describe("OverviewTab DB_TYPES_PREVIEW", () => {
  test("every previewed type-id is a real external engine", () => {
    for (const type of DB_TYPES_PREVIEW) {
      expect(EXTERNAL_ENGINES).toContain(type);
    }
  });

  test("spans relational, document, key-value, wide-column, search and analytics, not six flavours of one category", () => {
    const categories: Record<string, readonly DatabaseType[]> = {
      relational: ["postgres", "mysql", "sqlite", "libsql", "oracle", "db2", "mssql"],
      document: ["mongodb", "couchbase"],
      "key-value": ["redis"],
      "wide-column": ["cassandra"],
      search: ["elasticsearch", "opensearch"],
      analytics: ["duckdb", "clickhouse", "druid", "trino", "databend"],
    };
    for (const [category, typeIds] of Object.entries(categories)) {
      expect(
        DB_TYPES_PREVIEW.some((type) => typeIds.includes(type)),
        `Missing ${category} category in DB_TYPES_PREVIEW`,
      ).toBe(true);
    }
  });

  test("stays shorter than the full catalog, so the card still names a hidden remainder", () => {
    expect(DB_TYPES_PREVIEW.length).toBeLessThan(EXTERNAL_ENGINES.length);
  });
});
