/**
 * The SQL engines' own generator forms are read from the engine's catalog entry, never by the `defaultPort` a
 * declaration names (FND-1): `sqlFormsOf` composes a row for each engine whose entry states forms of its own, and each
 * of the seven generator functions takes the served engine, so a value the catalog does not serve is refused by name by
 * `servedEngine` before any generator runs, whatever the declaration says.
 */
import { describe, expect, test } from "bun:test";
import { servedEngine } from "@/lib/catalog/client-catalog";
import { sqlFormsOf } from "@/lib/db/query-generators";
import type { GeneratorEngine } from "@/lib/db/query-generators/types";
import {
  containerSpellingOf,
  generateCountQuery,
  generateSelectQuery,
  generateTableQuery,
  quoteIdentifier,
  quoteObjectPath,
  quoteTypedName,
} from "@/lib/query-generators";
import type { ProviderCapabilities } from "@/lib/db/types";
import type { ColumnSchema, DatabaseType } from "@/lib/types";
import { bundledGeneratorCatalog, generatorEngine, plantedSqlEngines } from "../../helpers/generator-engine";
import { OUTSIDE_THE_UNION, refusalOf, refusalThrownBy } from "../../helpers/outside-the-union";

/** A minimal SQL declaration with no declared quoting, so only the engine's row can quote differently. */
function caps(overrides: Partial<ProviderCapabilities> = {}): ProviderCapabilities {
  return {
    queryLanguage: "sql",
    supportsExplain: false,
    supportsExternalQueryLimiting: true,
    supportsInlineRowEdit: false,
    supportsMaintenance: false,
    maintenanceOperations: [],
    supportsConnectionString: false,
    schemaRefreshPattern: "",
    defaultPort: null,
    ...overrides,
  };
}

/** Ports that are no engine's own, the PostgreSQL port among them: none of them may choose a row. */
const OTHER_PORTS: readonly (number | null)[] = [null, 5432, 3307, 1];

/** The ports the five rows were once keyed by: none of them may choose a row either. */
const ROW_PORTS: readonly number[] = [3306, 1433, 1521, 8091, 8888];

const ID: ColumnSchema = { name: "id", type: "NUMBER", nullable: false, isPrimary: true };

describe("sqlFormsOf", () => {
  test.each(["couchbase", "druid", "mssql", "mysql", "oracle"] as const)(
    "answers the %s row its entry states, once",
    (type) => {
      const row = sqlFormsOf(generatorEngine(type));
      expect(row).toBeDefined();
      expect(sqlFormsOf(generatorEngine(type))).toBe(row as NonNullable<typeof row>);
    },
  );

  test.each(["postgres"] as const)("answers no row for %s, which writes the shared forms", (type) => {
    expect(sqlFormsOf(generatorEngine(type))).toBeUndefined();
  });

  test.each(OUTSIDE_THE_UNION)("refuses %s by name before any row is read", (_label, value) => {
    expect(refusalThrownBy(() => sqlFormsOf(servedEngine(bundledGeneratorCatalog(), value)))).toEqual(refusalOf(value));
  });
});

describe("the SQL engine rows follow the engine's entry, never the port", () => {
  const ROWS: readonly (readonly [DatabaseType, string, string])[] = [
    ["mysql", "Order Items", "`Order Items`"],
    ["mssql", "Order Items", "[Order Items]"],
    ["oracle", "orders", '"orders"'],
    ["druid", "count", '"count"'],
    ["couchbase", "bucket", "`bucket`"],
  ];

  test.each(ROWS)("%s quotes with its own row whatever port its declaration names", (type, name, quoted) => {
    for (const port of OTHER_PORTS) {
      expect(quoteIdentifier(name, generatorEngine(type), caps({ defaultPort: port }))).toBe(quoted);
    }
  });

  test("an engine with no row, or no engine, gets the default whatever port the declaration names", () => {
    // A planted SQL package engine that states no SQL generator forms, so it has no row.
    const shared = plantedSqlEngines().shared.engine;
    for (const port of ROW_PORTS) {
      expect(quoteIdentifier("Order Items", generatorEngine("postgres"), caps({ defaultPort: port }))).toBe(
        '"Order Items"',
      );
      expect(quoteIdentifier("Order Items", undefined, caps({ defaultPort: port }))).toBe('"Order Items"');
      expect(generateCountQuery(["dbo", "t"], shared, caps({ defaultPort: port }))).toBe(
        "SELECT COUNT(*) AS row_count\nFROM dbo.t;",
      );
    }
  });

  test("the count, the select and the table forms come from the engine's row", () => {
    for (const port of OTHER_PORTS) {
      const declaration = caps({ defaultPort: port });
      expect(generateCountQuery(["dbo", "t"], generatorEngine("mssql"), declaration)).toBe(
        "SELECT COUNT_BIG(*) AS row_count\nFROM dbo.t;",
      );
      expect(generateSelectQuery(["APP", "T"], [ID], generatorEngine("oracle"), declaration)).toBe(
        'SELECT\n  "id"\nFROM APP.T\nWHERE 1=1\nFETCH FIRST 100 ROWS ONLY;',
      );
      expect(generateTableQuery(["b", "s", "c"], generatorEngine("couchbase"), declaration)).toBe(
        "SELECT META(d).id AS __id, d.* FROM `b`.`s`.`c` AS d;",
      );
    }
  });

  test("quoteTypedName, quoteObjectPath and containerSpellingOf follow the same row", () => {
    for (const port of OTHER_PORTS) {
      const declaration = caps({ defaultPort: port });
      expect(quoteTypedName("Order Items", generatorEngine("mysql"), declaration)).toBe("`Order Items`");
      expect(quoteTypedName("Order Items", generatorEngine("postgres"), declaration)).toBe('"Order Items"');
      expect(quoteObjectPath(["app db", "Order Items"], generatorEngine("mssql"), declaration)).toBe(
        "[app db].[Order Items]",
      );
      expect(quoteObjectPath(["app db", "Order Items"], undefined, declaration)).toBe('"app db"."Order Items"');
      // An engine-spelled container needs a declared quoting, which answers before any row, so the spelling's
      // addresses are the ones `quoteObjectPath` writes for the same engine and declaration.
      const spelled = caps({ defaultPort: port, containerNameSpelling: "engine", identifierQuoting: "backtick" });
      for (const type of ["mysql", "postgres"] as const) {
        expect(containerSpellingOf(generatorEngine(type), spelled)?.quotePath(["app db", "Order Items"])).toBe(
          quoteObjectPath(["app db", "Order Items"], generatorEngine(type), spelled),
        );
      }
    }
  });
});

describe("a value outside the catalog is refused by name before any generator call", () => {
  const DECLARATIONS: readonly (readonly [string, ProviderCapabilities])[] = [
    ["SQL", caps()],
    ["JSON", caps({ queryLanguage: "json" })],
    ["declared-quoting", caps({ identifierQuoting: "double" })],
    // A dialect row and a declaration that offers no count answer before any SQL form is read: the engine is still
    // decided first, by the catalog.
    ["dialect", caps({ queryLanguage: "json", queryDialect: "libredb" })],
    ["no-count", caps({ tablesAreDerivedGroupings: true })],
  ];
  const CALLS: readonly (readonly [string, (engine: GeneratorEngine, c: ProviderCapabilities) => unknown])[] = [
    ["quoteIdentifier", (engine, c) => quoteIdentifier("x", engine, c)],
    ["quoteTypedName", (engine, c) => quoteTypedName("orders", engine, c)],
    ["quoteObjectPath", (engine, c) => quoteObjectPath(["a", "b"], engine, c)],
    ["containerSpellingOf", (engine, c) => containerSpellingOf(engine, c)],
    ["generateTableQuery", (engine, c) => generateTableQuery(["a"], engine, c)],
    ["generateSelectQuery", (engine, c) => generateSelectQuery(["a"], [], engine, c)],
    ["generateCountQuery", (engine, c) => generateCountQuery(["a"], engine, c)],
  ];
  const ROWS = CALLS.flatMap(([name, call]) =>
    OUTSIDE_THE_UNION.flatMap(([label, value]) =>
      DECLARATIONS.map(([kind, declaration]) => [name, label, kind, call, value, declaration] as const),
    ),
  );

  test.each(ROWS)("%s refuses %s on a %s declaration", (_name, _label, _kind, call, value, declaration) => {
    expect(refusalThrownBy(() => call(servedEngine(bundledGeneratorCatalog(), value), declaration))).toEqual(
      refusalOf(value),
    );
  });
});
