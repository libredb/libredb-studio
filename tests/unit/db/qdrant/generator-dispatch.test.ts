/**
 * Qdrant's dialect generators reached through Studio's dispatch: the describe moved whole out of the shared test
 * tests/unit/lib/query-generators.test.ts, with its comment, title, its tests' titles, inputs and assertions kept, and
 * the file-local `makeCaps` it reads copied. The rules over every dialect stay in that file: the dispatch through a
 * dialect's generators is held there by the other dialects' describes and the planted generator rows. Qdrant's switch
 * removes tests/unit/db/qdrant/ whole and names each title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import { parseConsole } from "@/lib/db/console/parser";
import { toJsonText } from "@/lib/db/console/tagged-json";
import { qdrantSelectQuery, qdrantTableQuery } from "@/lib/db/providers/vector/qdrant/generators";
import { QDRANT_CONSOLE, QDRANT_ROUTES } from "@/lib/db/providers/vector/qdrant/routes";
import type { ProviderCapabilities } from "@/lib/db/types";
import { generateSelectQuery, generateTableQuery } from "@/lib/query-generators";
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

// Qdrant (vector-family spec 6.7): both generators read the DIALECT_GENERATORS record, which writes the provider's own
// browser-safe text, and every output is a request the real console parser accepts.
describe("generateTableQuery and generateSelectQuery: Qdrant", () => {
  const qdrantCaps = makeCaps({ queryLanguage: "json", queryDialect: "qdrant", supportsExplain: false });
  const path = ["plain"];
  const columns: ColumnSchema[] = [
    { name: "id", type: "uint64 or UUID", nullable: false, isPrimary: true },
    { name: "vector", type: "Dense(4, float32, Dot)", nullable: true, isPrimary: false },
    { name: "city", type: "keyword", nullable: true, isPrimary: false },
  ];

  test("the tree click on a Qdrant collection writes the scroll request, never a MongoDB find", () => {
    const text = generateTableQuery(path, generatorEngine("qdrant"), qdrantCaps, columns);
    expect(text).toBe(qdrantTableQuery(path));
    const request = parseConsole(QDRANT_CONSOLE, QDRANT_ROUTES, text);
    expect([request.route.method, request.route.template, request.params.collection_name]).toEqual([
      "POST",
      "collections/{collection_name}/points/scroll",
      "plain",
    ]);
    expect(JSON.parse(toJsonText(request.body))).toEqual({ limit: 100, with_payload: true, with_vector: false });
  });

  test("Generate Command on a Qdrant collection writes a runnable query over its first dense vector", () => {
    const text = generateSelectQuery(path, columns, generatorEngine("qdrant"), qdrantCaps);
    expect(text).toBe(qdrantSelectQuery(path, columns));
    const request = parseConsole(QDRANT_CONSOLE, QDRANT_ROUTES, text);
    expect(request.route.template).toBe("collections/{collection_name}/points/query");
    const body = JSON.parse(toJsonText(request.body)) as Record<string, unknown>;
    expect([(body.query as number[]).length, body.limit, body.using]).toEqual([4, 10, undefined]);
  });
});
