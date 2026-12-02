/**
 * Milvus's dialect generators reached through Studio's dispatch: the describe moved whole out of the shared test
 * tests/unit/lib/query-generators.test.ts, with its comment, title, its tests' titles, inputs and assertions kept, and
 * the file-local `makeCaps` it reads copied. The rules over every dialect stay in that file: the dispatch through a
 * dialect's generators is held there by the other dialects' describes and the planted generator rows. Milvus's switch
 * removes tests/unit/db/milvus/ whole and names each title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import { parseConsole } from "@/lib/db/console/parser";
import { toJsonText } from "@/lib/db/console/tagged-json";
import { milvusSelectQuery, milvusTableQuery } from "@/lib/db/providers/vector/milvus/generators";
import { MILVUS_CONSOLE, MILVUS_ROUTES } from "@/lib/db/providers/vector/milvus/routes";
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

// Milvus (vector-family spec 5.7): both generators read the DIALECT_GENERATORS record, which writes the provider's own
// browser-safe text, and every output is a request the real console parser accepts.
describe("generateTableQuery and generateSelectQuery: Milvus", () => {
  const milvusCaps = makeCaps({ queryLanguage: "json", queryDialect: "milvus", supportsExplain: false });
  const path = ["default", "docs_int64"];
  const columns: ColumnSchema[] = [
    { name: "id", type: "Int64", nullable: false, isPrimary: true },
    { name: "seq", type: "Int64", nullable: false, isPrimary: false },
    { name: "vec", type: "FloatVector(8)", nullable: false, isPrimary: false },
    { name: "title", type: "VarChar(256)", nullable: false, isPrimary: false },
  ];

  test("the tree click on a Milvus collection writes the entities/query request, never a MongoDB find", () => {
    const text = generateTableQuery(path, generatorEngine("milvus"), milvusCaps, columns);
    expect(text).toBe(milvusTableQuery(path));
    const request = parseConsole(MILVUS_CONSOLE, MILVUS_ROUTES, text);
    expect(request.route.template).toBe("entities/query");
    expect(JSON.parse(toJsonText(request.body))).toEqual({
      dbName: "default",
      collectionName: "docs_int64",
      filter: "",
      limit: 100,
    });
  });

  test("Generate Command on a Milvus collection writes a runnable search over its first dense vector field", () => {
    const text = generateSelectQuery(path, columns, generatorEngine("milvus"), milvusCaps);
    expect(text).toBe(milvusSelectQuery(path, columns));
    const request = parseConsole(MILVUS_CONSOLE, MILVUS_ROUTES, text);
    expect(request.route.template).toBe("entities/search");
    const body = JSON.parse(toJsonText(request.body)) as Record<string, unknown>;
    expect([body.dbName, body.collectionName, body.annsField, (body.data as number[][])[0].length]).toEqual([
      "default",
      "docs_int64",
      "vec",
      8,
    ]);
  });
});
