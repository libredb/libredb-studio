/**
 * The two generators over the inputs the dialect registry did not exist for, each answered as before it
 * (vector-family spec 3.8): an address that lost its segments, and a dialect with no record of Studio's, which a
 * host's own declaration or a provider package's own dialect names.
 *
 * The generators read the dialect from the engine's catalog entry, never from the declared capabilities, so the rows
 * of a declared dialect hold that a declared dialect of any shape is never read and never throws: a generator that
 * read the declared dialect again would write that dialect's text where the language's statement stands.
 */
import { describe, expect, test } from "bun:test";
import type { ClientEngine } from "@/lib/catalog/client-catalog";
import { dialectGeneratorRefusal } from "@/lib/db/query-generators";
import type { ProviderCapabilities } from "@/lib/db/types";
import { generateSelectQuery, generateTableQuery } from "@/lib/query-generators";
import type { ColumnSchema } from "@/lib/types";
import { bundledGeneratorCatalog, generatorEngine } from "../../helpers/generator-engine";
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

/**
 * Every bundled engine whose catalog entry states a dialect Studio's own generator functions write: a dialect row
 * stating no request templates and naming no request functions, under a name Studio holds generators for. Read at run
 * time from the browser's copy of the bundled catalog, so no engine is named here.
 *
 * @throws {Error} Where the bundled catalog serves no such engine, so a row over the list never passes vacuously.
 */
function studioWrittenDialectEngines(): readonly { readonly engine: ClientEngine; readonly dialect: string }[] {
  const written = bundledGeneratorCatalog().engines.flatMap((engine) => {
    const { queryDialect, dialect } = engine.client.editor;
    if (queryDialect === null || dialect === null) return [];
    if (dialect.generators !== null || dialect.requestFunctions !== undefined) return [];
    return dialectGeneratorRefusal(engine) === null ? [{ engine, dialect: queryDialect }] : [];
  });
  if (written.length === 0) throw new Error("the bundled catalog serves no engine whose dialect Studio writes");
  return written;
}

describe("an address with no segments", () => {
  test("is refused before any dialect spells it, by both generators, for every dialect", () => {
    // The bundled dialects, and the planted editor engine's own dialect, whose row writes through request templates.
    const planted = plantedEditorEngine();
    const engines = [
      ...studioWrittenDialectEngines().map(
        ({ engine, dialect }) =>
          [engine, makeCaps({ queryDialect: dialect as ProviderCapabilities["queryDialect"] })] as const,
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
    // The dialect is read from the engine's catalog entry, never from these capabilities. A generator that read the
    // declared dialect by an own-key lookup would coerce a one-name array to that dialect and write its read where
    // MongoDB's document stands, which this row turns red (measured by such a mutant on the dispatch of
    // `generateTableQuery`).
    const [firstWritten] = studioWrittenDialectEngines();
    for (const dialect of [{ toString: 0 }, [firstWritten?.dialect], 42, true]) {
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
