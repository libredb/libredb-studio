/**
 * The two generators over the inputs the dialect registry did not exist for, each answered as before it
 * (vector-family spec 3.8): an address that lost its segments, and a dialect with no record of Studio's, which a
 * host's own declaration or a provider package's own dialect names.
 */
import { describe, expect, test } from "bun:test";
import type { ProviderCapabilities } from "@/lib/db/types";
import { generateSelectQuery, generateTableQuery } from "@/lib/query-generators";
import type { ColumnSchema } from "@/lib/types";
import { generatorEngine } from "../../helpers/generator-engine";
import { plantedEditorEngine } from "../../helpers/planted-editor-engine";

function makeCaps(overrides: Partial<ProviderCapabilities> = {}): ProviderCapabilities {
  return {
    queryLanguage: "json",
    supportsExplain: false,
    supportsExternalQueryLimiting: false,
    supportsInlineRowEdit: false,
    supportsMaintenance: false,
    maintenanceOperations: [],
    supportsConnectionString: false,
    schemaRefreshPattern: "",
    defaultPort: null,
    ...overrides,
  };
}

const COLUMNS: ColumnSchema[] = [{ name: "id", type: "int", nullable: false, isPrimary: true }];

describe("an address with no segments", () => {
  test("is refused before any dialect spells it, by both generators, for every dialect", () => {
    // The bundled dialects, and the planted editor engine's own dialect, whose row writes through request templates.
    const planted = plantedEditorEngine();
    const engines = [
      ...(["libredb", "redis", "etcd"] as const).map(
        (dialect) => [generatorEngine(dialect), makeCaps({ queryDialect: dialect })] as const,
      ),
      [planted.engine, planted.capabilities] as const,
    ];
    for (const [engine, caps] of engines) {
      expect(() => generateTableQuery([], engine, caps, COLUMNS)).toThrow(
        "Cannot generate a query: the object address has no segments.",
      );
      expect(() => generateSelectQuery([], COLUMNS, engine, caps)).toThrow(
        "Cannot generate a query: the object address has no segments.",
      );
    }
  });
});

describe("a host declaring a dialect this release has no record for", () => {
  test("gets the statement its language gives, as before the registry", () => {
    for (const dialect of ["a-later-engine", "constructor", "__proto__"]) {
      const caps = makeCaps({ queryDialect: dialect as ProviderCapabilities["queryDialect"] });
      expect(JSON.parse(generateTableQuery(["orders"], generatorEngine("mongodb"), caps, COLUMNS))).toEqual({
        collection: "orders",
        operation: "find",
        filter: {},
        options: { limit: 50 },
      });
      expect(
        generateTableQuery(["orders"], generatorEngine("postgres"), {
          ...caps,
          queryLanguage: "sql",
          defaultPort: 5432,
        }),
      ).toBe("SELECT * FROM orders;");
    }
  });
});

describe("a host declaring a dialect that is not a string", () => {
  test("gets the statement its language gives and never throws, as before the registry", () => {
    // An own-key lookup would read `["redis"]` as `redis` and write `TYPE orders` where MongoDB's document stood.
    for (const dialect of [{ toString: 0 }, ["redis"], ["etcd"], 42, true]) {
      const caps = makeCaps({ queryDialect: dialect as unknown as ProviderCapabilities["queryDialect"] });
      expect(JSON.parse(generateTableQuery(["orders"], generatorEngine("mongodb"), caps, COLUMNS))).toEqual({
        collection: "orders",
        operation: "find",
        filter: {},
        options: { limit: 50 },
      });
      expect(JSON.parse(generateSelectQuery(["orders"], COLUMNS, generatorEngine("mongodb"), caps)).collection).toBe(
        "orders",
      );
    }
  });
});
