import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { posix } from "node:path";
import { type AgentCatalogKind, type AgentCatalogSelector, AgentComposedSqlError } from "@libredb/provider-sdk/agent";
import { checkFunctionAnswer, readFunctionSlots } from "@libredb/provider-sdk/calls";
import { literalDoubleAndBackslash, literalStandard } from "@libredb/provider-sdk/sql";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { SEARCH_FUNCTIONS } from "../../src/overlay";

/**
 * Elasticsearch's and OpenSearch's catalog reads, the overlay functions the package's manifest names under
 * `agent.overlay.dialect.catalogRead`: the `SYS COLUMNS` and `DESCRIBE TABLES` commands each engine's composers write,
 * and the row mapper that turns the engine's JDBC-shaped answer into the column inventory, driven from what 9.1.4 and
 * 3.8.0 answered each composed statement (tests/fixtures/elasticsearch/9.1.4/catalog-read/ and
 * tests/fixtures/opensearch/3.8.0/catalog-read/, written by the two catalog capture live scripts).
 *
 * Studio hands a catalog composer the literal writer the engine's SQL writing names (`sqlWriting.escapeLiteral`), so
 * each composer is called here with that writer.
 */

type SearchEngineId = keyof typeof SEARCH_FUNCTIONS;

const COMPOSER_NAMES: Readonly<
  Record<AgentCatalogKind, "catalogColumns" | "catalogRelations" | "catalogIndexes" | "catalogStatistics">
> = {
  columns: "catalogColumns",
  relations: "catalogRelations",
  indexes: "catalogIndexes",
  statistics: "catalogStatistics",
};

/** The literal writer each engine's `sqlWriting.escapeLiteral` names, which Studio hands its composers. */
const LITERAL_WRITERS: Readonly<Record<SearchEngineId, (value: string) => string>> = {
  elasticsearch: literalStandard,
  opensearch: literalDoubleAndBackslash,
};

/** The statement the engine's composer of the selector's kind writes, as Studio calls it. */
const compose = (engine: SearchEngineId, selector: AgentCatalogSelector): string =>
  SEARCH_FUNCTIONS[engine][COMPOSER_NAMES[selector.kind ?? "columns"]](selector, LITERAL_WRITERS[engine]);

const mapRows = (engine: SearchEngineId, rows: readonly Record<string, unknown>[]) =>
  SEARCH_FUNCTIONS[engine].mapRows("columns", rows);

const refusal = (run: () => unknown): AgentComposedSqlError => {
  try {
    run();
  } catch (error) {
    if (error instanceof AgentComposedSqlError) return error;
    throw error;
  }
  throw new Error("expected a refusal");
};

describe("the function table", () => {
  test.each(manifestJson.engines.map((engine) => [engine.id, engine] as const))(
    "serves exactly the names %s's overlay states, its catalog read declared a command with a mapper",
    (id, engine) => {
      const stated = readFunctionSlots(engine);
      expect(stated.unread).toEqual([]);
      const names = [...new Set(stated.names.map((slot) => slot.name))].sort();
      expect(names).toEqual(["catalogColumns", "catalogIndexes", "catalogRelations", "catalogStatistics", "mapRows"]);
      expect(Object.keys(SEARCH_FUNCTIONS[id as SearchEngineId]).sort()).toEqual(names);
      expect(engine.agent.overlay.dialect.catalogRead.commandShaped).toBe(true);
      expect(engine.agent.overlay.dialect.catalogRead.mapRows).toBe("mapRows");
    },
  );

  test("serves the two engines the manifest declares, in its order, Elasticsearch on Studio's standard SQL writing and OpenSearch naming its own literal writer", () => {
    expect(Object.keys(SEARCH_FUNCTIONS)).toEqual(manifestJson.engines.map((engine) => engine.id));
    expect(
      manifestJson.engines.map(({ sqlWriting }) =>
        typeof sqlWriting === "string" ? sqlWriting : sqlWriting.escapeLiteral,
      ),
    ).toEqual(["standard", "literalDoubleAndBackslash"]);
  });
});

/** One capture of a catalog-read fixture directory. */
interface CatalogCapture {
  readonly version: string;
  readonly name: string;
  readonly request: { readonly body: { readonly query: string } };
  readonly status: number;
  readonly body: string;
}

function captures(directory: string): ReadonlyMap<string, CatalogCapture> {
  const dir = posix.join(import.meta.dir.replaceAll("\\", "/"), "../fixtures", directory);
  return new Map(
    readdirSync(dir)
      .filter((file) => file.endsWith(".json"))
      .sort()
      .map((file) => {
        const capture = JSON.parse(readFileSync(posix.join(dir, file), "utf8")) as CatalogCapture;
        return [capture.name, capture] as const;
      }),
  );
}

function captureOf(all: ReadonlyMap<string, CatalogCapture>, name: string): CatalogCapture {
  const found = all.get(`catalog-read/${name}`);
  if (found === undefined) throw new Error(`no capture ${name}`);
  return found;
}

const COLUMN_FIELDS = ["table_name", "column_name", "data_type", "is_nullable", "ordinal_position"];

describe("Elasticsearch: the composed command", () => {
  test("reads every table's columns with SYS COLUMNS, and one table's with its name quoted", () => {
    expect(compose("elasticsearch", { kind: "columns" })).toBe("SYS COLUMNS");
    expect(compose("elasticsearch", {})).toBe("SYS COLUMNS");
    expect(compose("elasticsearch", { kind: "columns", table: "probe_shapes" })).toBe('SYS COLUMNS "probe_shapes"');
    // Trimmed like every selector, and a double quote doubled, the escape the engine reads inside a quoted name.
    expect(compose("elasticsearch", { kind: "columns", table: '  a"b ' })).toBe('SYS COLUMNS "a""b"');
  });

  test.each([
    ["a wildcard", "probe_*"],
    ["a list", "probe_orders,probe_shapes"],
    ["a date-math expression", "<probe_orders>"],
    ["a remote cluster", "docker-cluster:probe_orders"],
    ["an exclusion", "-probe_orders"],
    ["an inclusion", "+probe_orders"],
    ["the every-index name", "_all"],
  ])("refuses %s, which the engine reads as an index expression rather than one name", (_label, table) => {
    const error = refusal(() => compose("elasticsearch", { kind: "columns", table }));
    expect(error.reasonCode).toBe("INVALID_SELECTOR");
    expect(error.message).toContain(table);
  });

  test("refuses a schema, which Elasticsearch SQL does not have", () => {
    const error = refusal(() => compose("elasticsearch", { kind: "columns", schema: "public" }));
    expect(error.reasonCode).toBe("SELECTOR_UNSUPPORTED_BY_DIALECT");
  });

  test("refuses a selector the shared validation refuses", () => {
    expect(refusal(() => compose("elasticsearch", { table: "a\\b" })).reasonCode).toBe("INVALID_SELECTOR");
  });

  test.each([
    ["relations", "foreign key"],
    ["indexes", "index object"],
    ["statistics", "row estimate"],
  ] as const)("refuses the %s kind, which the engine has nothing to answer", (kind: AgentCatalogKind, words) => {
    const error = refusal(() => compose("elasticsearch", { kind }));
    expect(error.reasonCode).toBe("SELECTOR_UNSUPPORTED_BY_DIALECT");
    expect(error.message).toContain(words);
  });
});

describe("Elasticsearch: the row mapper, driven by 9.1.4's answers", () => {
  const CAPTURES = captures("elasticsearch/9.1.4/catalog-read");
  const capture = (name: string): CatalogCapture => captureOf(CAPTURES, name);

  /** The engine's answer as the provider hands it on: one record per row, keyed by the declared column names. */
  function engineRows(entry: CatalogCapture): Record<string, unknown>[] {
    const answer = JSON.parse(entry.body) as { columns: { name: string }[]; rows: unknown[][]; cursor?: string };
    expect(answer.cursor).toBeUndefined();
    return answer.rows.map((row) => Object.fromEntries(answer.columns.map((column, i) => [column.name, row[i]])));
  }

  test("every capture is a 200 to exactly the statement the overlay composes", () => {
    expect([...CAPTURES.keys()].sort()).toEqual([
      "catalog-read/columns",
      "catalog-read/columns-alias",
      "catalog-read/columns-missing",
      "catalog-read/columns-table",
    ]);
    const composed: Record<string, string> = {
      columns: compose("elasticsearch", { kind: "columns" }),
      "columns-alias": compose("elasticsearch", { table: "probe_orders_alias" }),
      "columns-missing": compose("elasticsearch", { table: "zq_no_such_index" }),
      "columns-table": compose("elasticsearch", { table: "probe_shapes" }),
    };
    for (const [name, sql] of Object.entries(composed)) {
      const entry = capture(name);
      expect(entry.version).toBe("9.1.4");
      expect(entry.status).toBe(200);
      expect(entry.request.body.query).toBe(sql);
    }
  });

  test("one table's answer becomes its columns, in the engine's order and words", () => {
    const mapped = mapRows("elasticsearch", engineRows(capture("columns-table")));
    expect(mapped).toEqual({
      fields: COLUMN_FIELDS,
      rows: [
        {
          table_name: "probe_shapes",
          column_name: "address.city",
          data_type: "KEYWORD",
          is_nullable: "YES",
          ordinal_position: 2,
        },
        { table_name: "probe_shapes", column_name: "note", data_type: "TEXT", is_nullable: "YES", ordinal_position: 3 },
        {
          table_name: "probe_shapes",
          column_name: "note.keyword",
          data_type: "KEYWORD",
          is_nullable: "YES",
          ordinal_position: 4,
        },
      ],
    });
  });

  test("every table's answer keeps one row per engine row, each read off that row", () => {
    const rows = engineRows(capture("columns"));
    const mapped = mapRows("elasticsearch", rows);
    expect(mapped.fields).toEqual(COLUMN_FIELDS);
    expect(mapped.rows).toHaveLength(rows.length);
    expect(new Set(mapped.rows.map((row) => row.table_name))).toEqual(
      new Set(
        ["probe_buckets", "probe_orders", "probe_orders_alias", "probe_shapes"].concat(
          rows.map((row) => String(row.TABLE_NAME)).filter((name) => name.startsWith(".ds-probe_stream-")),
        ),
      ),
    );
    mapped.rows.forEach((row, i) => {
      expect(row).toEqual({
        table_name: rows[i]?.TABLE_NAME,
        column_name: rows[i]?.COLUMN_NAME,
        data_type: rows[i]?.TYPE_NAME,
        is_nullable: rows[i]?.IS_NULLABLE,
        ordinal_position: rows[i]?.ORDINAL_POSITION,
      });
    });
  });

  test("an alias answers its index's columns under its own name", () => {
    const mapped = mapRows("elasticsearch", engineRows(capture("columns-alias")));
    expect(mapped.rows.length).toBeGreaterThan(0);
    for (const row of mapped.rows) expect(row.table_name).toBe("probe_orders_alias");
    expect(mapped.rows.map((row) => row.column_name)).toContain("customer");
  });

  test("a name the engine does not hold answers no columns, which maps to none", () => {
    expect(mapRows("elasticsearch", engineRows(capture("columns-missing")))).toEqual({
      fields: COLUMN_FIELDS,
      rows: [],
    });
  });

  test("a row missing a column maps that cell to null rather than inventing one", () => {
    expect(mapRows("elasticsearch", [{ TABLE_NAME: "t" }])).toEqual({
      fields: COLUMN_FIELDS,
      rows: [{ table_name: "t", column_name: null, data_type: null, is_nullable: null, ordinal_position: null }],
    });
  });

  test("every capture's mapped answer is the catalog rows form Studio reads a row mapper's answer as", () => {
    for (const name of ["columns", "columns-alias", "columns-missing", "columns-table"]) {
      const rows = engineRows(capture(name));
      const check = checkFunctionAnswer("/agent/overlay/dialect/catalogRead/mapRows", mapRows("elasticsearch", rows), [
        "columns",
        rows,
      ]);
      expect(check).toEqual({ kind: "read", answer: expect.anything() });
    }
  });
});

describe("OpenSearch: the composed command", () => {
  test("reads one table's columns with its name as a string", () => {
    expect(compose("opensearch", { kind: "columns", table: "probe_shapes" })).toBe(
      "DESCRIBE TABLES LIKE 'probe_shapes'",
    );
    // Trimmed like every selector, and a single quote doubled, the escape 3.8.0 reads inside a string.
    expect(compose("opensearch", { kind: "columns", table: "  it's " })).toBe("DESCRIBE TABLES LIKE 'it''s'");
  });

  test.each([
    ["no selector", {}],
    ["the column kind with no table", { kind: "columns" }],
  ] as const)(
    "refuses %s, since every table's read resolves `*`, which reaches the dot-led indices",
    (_label, selector) => {
      const error = refusal(() => compose("opensearch", selector));
      expect(error.reasonCode).toBe("SELECTOR_UNSUPPORTED_BY_DIALECT");
      expect(error.message).toBe(
        "OpenSearch's every-table catalog read reaches the indices whose names start with a dot, so name a table instead",
      );
    },
  );

  test.each([
    ["a wildcard", "probe_*"],
    ["a LIKE wildcard, which the engine reads as one", "probe_order%"],
    ["a list", "probe_orders,probe_shapes"],
    ["a date-math expression", "<probe_orders>"],
    ["a remote cluster", "remote:probe_orders"],
    ["an exclusion", "-probe_orders"],
    ["an inclusion", "+probe_orders"],
    ["the every-index name", "_all"],
  ])("refuses %s, which the engine reads as an index expression rather than one name", (_label, table) => {
    const error = refusal(() => compose("opensearch", { kind: "columns", table }));
    expect(error.reasonCode).toBe("INVALID_SELECTOR");
    expect(error.message).toContain(table);
  });

  test("refuses a schema, which OpenSearch SQL does not have", () => {
    const error = refusal(() => compose("opensearch", { kind: "columns", schema: "public" }));
    expect(error.reasonCode).toBe("SELECTOR_UNSUPPORTED_BY_DIALECT");
  });

  test("refuses a selector the shared validation refuses", () => {
    expect(refusal(() => compose("opensearch", { table: "a\\b" })).reasonCode).toBe("INVALID_SELECTOR");
  });

  test.each([
    ["relations", "foreign key"],
    ["indexes", "index object"],
    ["statistics", "row estimate"],
  ] as const)("refuses the %s kind, which the engine has nothing to answer", (kind: AgentCatalogKind, words) => {
    const error = refusal(() => compose("opensearch", { kind }));
    expect(error.reasonCode).toBe("SELECTOR_UNSUPPORTED_BY_DIALECT");
    expect(error.message).toContain(words);
  });
});

describe("OpenSearch: the row mapper, driven by 3.8.0's answers", () => {
  const CAPTURES = captures("opensearch/3.8.0/catalog-read");
  const capture = (name: string): CatalogCapture => captureOf(CAPTURES, name);

  /** The engine's answer as the provider hands it on: one record per row, keyed by the declared column names. */
  function engineRows(entry: CatalogCapture): Record<string, unknown>[] {
    const answer = JSON.parse(entry.body) as { schema: { name: string }[]; datarows: unknown[][]; cursor?: string };
    expect(answer.cursor).toBeUndefined();
    return answer.datarows.map((row) => Object.fromEntries(answer.schema.map((column, i) => [column.name, row[i]])));
  }

  test("every capture answers exactly the statement the overlay composes", () => {
    expect([...CAPTURES.keys()].sort()).toEqual([
      "catalog-read/columns-alias",
      "catalog-read/columns-missing",
      "catalog-read/columns-table",
    ]);
    const composed: Record<string, readonly [string, number]> = {
      "columns-alias": [compose("opensearch", { table: "probe_orders_alias" }), 200],
      "columns-missing": [compose("opensearch", { table: "zq_no_such_index" }), 404],
      "columns-table": [compose("opensearch", { table: "probe_shapes" }), 200],
    };
    for (const [name, [sql, status]] of Object.entries(composed)) {
      const entry = capture(name);
      expect(entry.version).toBe("3.8.0");
      expect(entry.status).toBe(status);
      expect(entry.request.body.query).toBe(sql);
    }
  });

  test("one table's answer becomes its columns, in the engine's order and words", () => {
    const mapped = mapRows("opensearch", engineRows(capture("columns-table")));
    expect(mapped).toEqual({
      fields: COLUMN_FIELDS,
      rows: [
        ["items", "nested", 0],
        ["items.sku", "keyword", 1],
        ["note", "text", 2],
        ["address", "object", 3],
        ["address.city", "keyword", 4],
      ].map(([column_name, data_type, ordinal_position]) => ({
        table_name: "probe_shapes",
        column_name,
        data_type,
        is_nullable: "",
        ordinal_position,
      })),
    });
  });

  test("an alias answers its index's columns under its own name", () => {
    const mapped = mapRows("opensearch", engineRows(capture("columns-alias")));
    expect(mapped.rows.map((row) => [row.table_name, row.column_name])).toEqual([
      ["probe_orders_alias", "total"],
      ["probe_orders_alias", "customer"],
      ["probe_orders_alias", "id"],
    ]);
  });

  test("a name the engine does not hold is the engine's missing-index fault, not an empty inventory", () => {
    const error = (JSON.parse(capture("columns-missing").body) as { error: { type: string } }).error;
    expect(error.type).toBe("IndexNotFoundException");
  });

  test("a row missing a column maps that cell to null rather than inventing one", () => {
    expect(mapRows("opensearch", [{ TABLE_NAME: "t" }])).toEqual({
      fields: COLUMN_FIELDS,
      rows: [{ table_name: "t", column_name: null, data_type: null, is_nullable: null, ordinal_position: null }],
    });
  });

  test("every capture's mapped answer is the catalog rows form Studio reads a row mapper's answer as", () => {
    for (const name of ["columns-alias", "columns-table"]) {
      const rows = engineRows(capture(name));
      const check = checkFunctionAnswer("/agent/overlay/dialect/catalogRead/mapRows", mapRows("opensearch", rows), [
        "columns",
        rows,
      ]);
      expect(check).toEqual({ kind: "read", answer: expect.anything() });
    }
  });
});
