/**
 * SQLite's agent compositions, case by case: the catalog reads its composers write, the statistics probe and limit note
 * its manifest states, the row estimate its statistics builder reads, the table profile's shape tests, and the tables
 * its capture builder reads out of the stored DDL, several of them run on a live `node:sqlite` engine. Ported by title
 * from SQLite's agent cases in Studio's tree (tests/unit/db/sqlite/agent-composed-sql.test.ts,
 * agent-table-profile.test.ts, schema-statistics.test.ts and agent-catalog-capture.test.ts at the parent of the
 * switch), each over the package's own function in place of Studio's composition by engine.
 *
 * What stays Studio's is named where a case leaves it: the bounded-read guard and the read tool's input schema a
 * composed statement passes, the order Studio sends the probe and the read in, the statistics block it packs, the
 * snapshot it assembles and charges, and the findings it derives from a profile. ./overlay.test.ts holds every
 * composer to the golden file Studio's legacy overlay was held to.
 */
import { describe, expect, test } from "bun:test";
import { DatabaseSync } from "node:sqlite";
import { AgentComposedSqlError, type AgentCatalogSelector, type CatalogRows } from "@libredb/provider-sdk/agent";
import type { ProviderManifest } from "@libredb/provider-sdk/manifest";
import { literalStandard } from "@libredb/provider-sdk/sql";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import {
  captureBuild,
  catalogColumns,
  catalogIndexes,
  catalogRelations,
  catalogStatistics,
  digitRunShapeTest,
  emailShapeTest,
  statisticsBuild,
} from "../../src/overlay";

const [engine] = (manifestJson as unknown as ProviderManifest).engines;
const dialect = engine?.agent?.overlay?.dialect;
if (dialect === undefined || dialect === null) throw new Error("The manifest states no agent dialect.");
const COMPOSERS = {
  columns: catalogColumns,
  relations: catalogRelations,
  indexes: catalogIndexes,
  statistics: catalogStatistics,
} as const;

/** A catalog read of `kind` for `selector`, composed as Studio composes it: with the engine's literal writer. */
const compose = (selector: AgentCatalogSelector & { kind?: keyof typeof COMPOSERS }): string =>
  COMPOSERS[selector.kind ?? "columns"]({ ...selector, kind: selector.kind ?? "columns" }, literalStandard);

/** Studio's table profile constant: a digit run of 9 (`DIGIT_RUN_LENGTH` in src/lib/agent/table-profile.ts). */
const DIGIT_RUN_LENGTH = 9;
/** Studio's email `LIKE` pattern (`EMAIL_SHAPE` in the same module). */
const EMAIL_SHAPE = "%_@_%._%";

/** A live in-memory engine with `statements` run on it. */
function engineWith(statements: readonly string[]): DatabaseSync {
  const database = new DatabaseSync(":memory:");
  for (const statement of statements) database.exec(statement);
  return database;
}

describe("composeCatalogRead on SQLite", () => {
  test("reads sqlite_master, because the pragma table-valued functions are refused by the guard", () => {
    const sql = compose({});

    expect(sql).toContain("sqlite_master");
    expect(sql.toLowerCase()).not.toContain("pragma");
  });

  test("returns tables and views, and hides SQLite's own internal objects", () => {
    const sql = compose({});

    expect(sql).toContain("'table'");
    expect(sql).toContain("'view'");
    expect(sql).toContain("sqlite@_%");
  });

  test("narrows on a table selector", () => {
    expect(compose({ table: "orders" })).toContain("name = 'orders'");
  });

  test("narrows every kind on a table selector, the indexes on the table they index", () => {
    const objects =
      "SELECT name, type, sql FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite@_%' " +
      "ESCAPE '@' AND name = 'orders' ORDER BY type, name";
    const selector = { schema: "MAIN", table: "orders" } as const;
    expect(compose(selector)).toBe(objects);
    expect(compose({ ...selector, kind: "relations" })).toBe(objects);
    expect(compose({ ...selector, kind: "indexes" })).toBe(
      "SELECT name, tbl_name, sql FROM sqlite_master WHERE type = 'index' AND sql IS NOT NULL AND name NOT LIKE " +
        "'sqlite@_%' ESCAPE '@' AND tbl_name = 'orders' ORDER BY tbl_name, name",
    );
    expect(compose({ ...selector, kind: "statistics" })).toBe(
      "SELECT m.name AS table_name, s.idx AS index_name, s.stat AS stat FROM sqlite_master m LEFT JOIN sqlite_stat1 " +
        "s ON s.tbl = m.name WHERE m.type = 'table' AND m.name NOT LIKE 'sqlite@_%' ESCAPE '@' AND m.name = 'orders' " +
        "ORDER BY m.name, s.idx",
    );
  });

  test("accepts SQLite's only schema name and refuses any other", () => {
    // Studio's bounded-read guard then admits the composed read as it admits any; the refusal is the composer's own.
    expect(compose({ schema: "main" })).toBe(compose({}));

    expect(() => compose({ schema: "sales" })).toThrow(AgentComposedSqlError);
  });

  test("the refusal names the selector rather than a message a caller has to parse", () => {
    try {
      compose({ schema: "sales" });
      throw new Error("expected a refusal");
    } catch (error) {
      expect(error).toBeInstanceOf(AgentComposedSqlError);
      expect((error as AgentComposedSqlError).reasonCode).toBe("SELECTOR_UNSUPPORTED_BY_DIALECT");
    }
  });

  /**
   * Run against a real engine, because the internal-object filter is the one part of this composition a textual
   * assertion cannot pin: without its `ESCAPE '@'` clause `@` is an ordinary character, the LIKE pattern matches
   * nothing, and every internal object re-enters the inventory. `AUTOINCREMENT` makes SQLite create `sqlite_sequence`
   * itself, so the internal object is the engine's own rather than one this test planted.
   */
  test("the internal-object filter really excludes them, on a live engine", () => {
    const database = engineWith([
      "CREATE TABLE orders (id INTEGER PRIMARY KEY AUTOINCREMENT, total REAL)",
      "INSERT INTO orders (total) VALUES (1.0)",
      "CREATE VIEW recent_orders AS SELECT id FROM orders",
    ]);
    try {
      const everything = database.prepare("SELECT name FROM sqlite_master").all() as { name: string }[];
      expect(everything.map((row) => row.name)).toContain("sqlite_sequence");

      const rows = database.prepare(compose({})).all() as { name: string }[];

      expect(rows.map((row) => row.name).sort()).toEqual(["orders", "recent_orders"]);
    } finally {
      database.close();
    }
  });
});

describe("composeCatalogRead on SQLite: the relation and index inventories (#329 T8)", () => {
  test("SQLite's relations live in the table DDL, so the relation read IS the object read", () => {
    expect(compose({ kind: "relations" })).toBe(compose({ kind: "columns" }));
  });

  test("SQLite reads index DDL from sqlite_master, skipping the implicit indexes that carry none", () => {
    const sql = compose({ kind: "indexes" });

    expect(sql).toContain("sqlite_master");
    expect(sql).toContain("'index'");
    expect(sql).toContain("sql IS NOT NULL");
  });

  /**
   * On a live engine, because an implicit index is the case a textual assertion cannot pin: SQLite creates one for
   * every UNIQUE constraint and gives it a NULL `sql`, and a read that returned it would put into the inventory an
   * index no parser can describe.
   */
  test("the SQLite index read returns declared indexes and no implicit one, on a live engine", () => {
    const database = engineWith([
      "CREATE TABLE orders (id INTEGER PRIMARY KEY, code TEXT UNIQUE, total REAL)",
      "CREATE INDEX orders_total_idx ON orders (total)",
    ]);
    try {
      const implicit = database.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'index'").all() as {
        name: string;
        sql: string | null;
      }[];
      expect(implicit.some((row) => row.sql === null)).toBe(true);

      const rows = database.prepare(compose({ kind: "indexes" })).all() as { name: string }[];

      expect(rows.map((row) => row.name)).toEqual(["orders_total_idx"]);
    } finally {
      database.close();
    }
  });

  test("SQLite refuses a schema selector that is not its only schema, on every kind", () => {
    for (const kind of ["columns", "relations", "indexes", "statistics"] as const) {
      expect(() => compose({ kind, schema: "sales" }), kind).toThrow(AgentComposedSqlError);
      expect(compose({ kind, schema: "MAIN" }), kind).toBe(compose({ kind }));
    }
  });
});

describe("composeCatalogRead on SQLite: the statistics inventory", () => {
  test("SQLite reads sqlite_stat1, joined from sqlite_master so unanalysed tables stay listed", () => {
    const sql = compose({ kind: "statistics" });

    expect(sql).toContain("sqlite_master");
    expect(sql).toContain("LEFT JOIN sqlite_stat1");
    expect(sql.toUpperCase()).not.toContain("COUNT(");
  });

  test("SQLite narrows on a table selector and hides its own internal objects", () => {
    const sql = compose({ kind: "statistics", table: "orders" });

    expect(sql).toContain("m.name = 'orders'");
    expect(sql).toContain("sqlite@_%");
  });
});

/**
 * `sqlite_stat1` does not exist until an explicit `ANALYZE` has run, and SQLite resolves table names when it prepares
 * a statement, so a statement naming it cannot degrade gracefully on a database never analysed. The manifest's probe is
 * how that case is answered without failing the run.
 */
describe("composeStatisticsAvailabilityProbe on SQLite", () => {
  test("SQLite gets a sqlite_master probe the guard admits", () => {
    const probe = dialect.statistics?.probe;

    expect(probe).toBe("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'sqlite_stat1'");
  });

  test("the probe answers before ANALYZE, and the read fails without it, on a live engine", () => {
    const database = engineWith([
      "CREATE TABLE orders (id INTEGER PRIMARY KEY, total REAL)",
      "CREATE INDEX orders_total_idx ON orders (total)",
      // No index, so SQLite writes no sqlite_stat1 row for it even after ANALYZE.
      "CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT)",
      "INSERT INTO orders (total) VALUES (1.0), (2.0), (3.0)",
    ]);
    try {
      const probe = dialect.statistics?.probe ?? "";
      expect(database.prepare(probe).all()).toEqual([]);
      // The reason the probe exists: the read is unpreparable, not empty.
      expect(() => database.prepare(compose({ kind: "statistics" }))).toThrow("no such table: sqlite_stat1");

      database.exec("ANALYZE");

      expect(
        database
          .prepare(probe)
          .all()
          .map((row) => ({ ...row })),
      ).toEqual([{ name: "sqlite_stat1" }]);
      const rows = database.prepare(compose({ kind: "statistics" })).all();

      // `notes` is present without statistics, the distinction the reader needs; `orders` carries SQLite's own
      // estimate, whose first field is the row count the engine believes.
      expect(rows.map((row) => ({ ...row }))).toEqual([
        { table_name: "notes", index_name: null, stat: null },
        { table_name: "orders", index_name: "orders_total_idx", stat: "3 1" },
      ]);
    } finally {
      database.close();
    }
  });
});

describe("composeCatalogRead on SQLite: a hostile selector becomes a literal, never statement text", () => {
  test("the SQLite side quotes the same way", () => {
    const sql = compose({ table: "orders'; DROP TABLE users --" });

    expect(sql).toContain("name = 'orders''; DROP TABLE users --'");
  });
});

describe("readSchemaStatistics on SQLite", () => {
  const STATISTICS = [
    { table_name: "orders", index_name: "orders_customer_idx", stat: "1000 4" },
    // ANALYZE writes no `sqlite_stat1` row for a table with no index, and the LEFT JOIN of the composed read is what
    // keeps the table listed at all.
    { table_name: "notes", index_name: null, stat: null },
  ];

  test("takes the row estimate from the first field of stat, and holds no column statistics at all", () => {
    const byTable = statisticsBuild(STATISTICS);

    expect(byTable.get("orders")).toEqual({ estimatedRows: 1000, columns: [] });
    // The index-less table has a row in the reading and no estimate in it, which lets the packing say its size is
    // unknown rather than omit it.
    expect(byTable.get("notes")).toEqual({ estimatedRows: null, columns: [] });
  });

  test("a stat string that does not begin with a number yields no estimate rather than a wrong one", () => {
    expect(statisticsBuild([{ table_name: "orders", index_name: "i", stat: "unordered" }]).get("orders")).toEqual({
      estimatedRows: null,
      columns: [],
    });
  });

  test("the limit note names SQLite's absolute per-column gap, which Studio packs beside the row estimate", () => {
    // Studio's packed block reads "orders: roughly 1000 row(s), estimated" from the estimate above, and this note
    // where a reader gets columns.
    expect(dialect.statistics?.limitNote).toBe(
      "This engine records no per-column distinct count or null fraction at all, so none is shown for any column here, and none can be obtained without reading the data.",
    );
  });
});

describe("the composed statement on SQLite", () => {
  // B26: `LIKE` cannot express a run of digits, since `_` means any character. SQLite spells the run as a GLOB of the
  // class repeated, run against a live engine below.
  test("SQLite's digit run is a GLOB of the class repeated", () => {
    const test = digitRunShapeTest('"email"', DIGIT_RUN_LENGTH);

    expect(test).toBe(`"email" GLOB '*${"[0-9]".repeat(DIGIT_RUN_LENGTH)}*'`);
    expect(test).not.toContain(" ~ ");
  });
});

/**
 * The shape tests executed by SQLite itself: `GLOB '*[0-9]…*'` is SQLite's spelling of a digit run, which no reading of
 * the composed string can establish. Each count is the pattern profile's own form, `count(CASE WHEN <test> THEN 1
 * END)`, over the package's shape tests; the findings Studio derives from the counts are its own.
 */
describe("the shape tests against a live engine", () => {
  const counts = (rows: readonly (readonly [number, string | null, string])[]) => {
    const database = engineWith(['CREATE TABLE "people" (id INTEGER, contact TEXT, note TEXT)']);
    try {
      const insert = database.prepare('INSERT INTO "people" VALUES (?, ?, ?)');
      for (const row of rows) insert.run(...row);
      const sql =
        "SELECT count(*) AS row_count, " +
        `count(CASE WHEN ${digitRunShapeTest('"contact"', DIGIT_RUN_LENGTH)} THEN 1 END) AS contact_digits, ` +
        `count(CASE WHEN ${emailShapeTest('"contact"', EMAIL_SHAPE)} THEN 1 END) AS contact_shaped, ` +
        `count(CASE WHEN ${digitRunShapeTest('"note"', DIGIT_RUN_LENGTH)} THEN 1 END) AS note_digits ` +
        'FROM "people"';
      return { ...database.prepare(sql).get() };
    } finally {
      database.close();
    }
  };

  test("a column of national ids is counted as a digit run and suspected; a column of prose is not", () => {
    const rows = Array.from({ length: 24 }, (_, index) => {
      const id = `1234567${String(index).padStart(2, "0")}`;
      return [index, id, `note number ${index}`] as const;
    });

    // Nine consecutive digits in every `contact`, none in a `note`: SQLite agrees.
    expect(counts(rows)).toEqual({ row_count: 24, contact_digits: 24, contact_shaped: 0, note_digits: 0 });
  });

  test("a run one digit short of the bound does not match, so a year or a price is not a suspicion", () => {
    // Eight digits, and a four-digit year in the note.
    const rows = Array.from({ length: 24 }, (_, index) => [index, `1234567${index % 10}`, "sold in 2026"] as const);

    expect(counts(rows)).toMatchObject({ contact_digits: 0, note_digits: 0 });
  });

  test("the email shape still matches on the live engine, beside the digit run", () => {
    const rows = Array.from({ length: 24 }, (_, index) => [index, `user${index}@example.com`, "hello"] as const);

    expect(counts(rows)).toMatchObject({ contact_shaped: 24, contact_digits: 0 });
  });
});

describe("captureContextSnapshot on SQLite", () => {
  const OBJECTS = [
    {
      name: "orders",
      type: "table",
      sql: "CREATE TABLE orders (id INTEGER PRIMARY KEY, customer_id INTEGER NOT NULL REFERENCES customers (id), total REAL)",
    },
    { name: "customers", type: "table", sql: "CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT)" },
  ];
  const INDEXES = [
    {
      name: "orders_customer_idx",
      tbl_name: "orders",
      sql: "CREATE INDEX orders_customer_idx ON orders (customer_id)",
    },
  ];
  const capture = dialect.catalogCapture;
  if (capture === undefined || capture === null) throw new Error("The manifest states no grounding capture.");
  const words = Object.fromEntries(capture.kindWords.map(({ word, kind }) => [word, kind]));
  const kindOf = (word: unknown) => (typeof word === "string" && Object.hasOwn(words, word) ? words[word] : undefined);
  const built = (columns: readonly Record<string, unknown>[], indexes: readonly Record<string, unknown>[]) =>
    captureBuild(
      new Map([
        ["columns", columns],
        ["indexes", indexes],
      ]) as CatalogRows,
      kindOf,
    );

  test("takes two reads, because the table DDL carries the relations as well", () => {
    expect(capture.kinds).toEqual(["columns", "indexes"]);
    const statements = capture.kinds.map((kind) => compose({ kind }));
    expect(statements[0]).toContain("'table', 'view'");
    expect(statements[1]).toContain("'index'");
  });

  test("reads columns, keys and relations out of the stored DDL", () => {
    const orders = built(OBJECTS, INDEXES).get("orders");

    expect(orders?.columns).toEqual([
      { name: "id", type: "INTEGER", nullable: true, isPrimary: true },
      { name: "customer_id", type: "INTEGER", nullable: false, isPrimary: false },
      { name: "total", type: "REAL", nullable: true, isPrimary: false },
    ]);
    expect(orders?.foreignKeys).toEqual([
      { columnName: "customer_id", referencedTable: "customers", referencedColumn: "id" },
    ]);
    expect(orders?.indexes).toEqual([{ name: "orders_customer_idx", columns: ["customer_id"], unique: false }]);
  });

  test("an index whose DDL cannot be read leaves the table's other indexes alone", () => {
    const tables = built(OBJECTS, [
      { name: "broken", tbl_name: "orders", sql: "CREATE INDEX broken ON orders" },
      ...INDEXES,
    ]);

    expect(tables.get("orders")?.indexes).toEqual([
      { name: "orders_customer_idx", columns: ["customer_id"], unique: false },
    ]);
  });

  test("an index on a table the inventory does not carry is dropped, not invented", () => {
    const tables = built(OBJECTS, [
      { name: "ghost_idx", tbl_name: "ghost", sql: "CREATE INDEX ghost_idx ON ghost (id)" },
    ]);

    expect([...tables.keys()].sort()).toEqual(["customers", "orders"]);
    expect([...tables.values()].flatMap((table) => table.indexes)).toEqual([]);
  });

  test("charges two on SQLite, because the dialect has two catalog reads and not three", () => {
    // Studio charges a capture one statement per kind the manifest states.
    expect(capture.kinds).toHaveLength(2);
  });

  test("on SQLite, sqlite_master's own word becomes the declared kind id", () => {
    const tables = built(
      [
        { name: "orders", type: "table", sql: "CREATE TABLE orders (id INTEGER PRIMARY KEY)" },
        { name: "paid_orders", type: "view", sql: "CREATE VIEW paid_orders AS SELECT id FROM orders" },
      ],
      [],
    );

    expect(Object.fromEntries([...tables.values()].map((object) => [object.name, object.kind]))).toEqual({
      orders: "table",
      paid_orders: "view",
    });
  });
});

/**
 * The capture's kind words are the package's, pinned to its object model (#789 ruling 5a): the composed path reads the
 * engine's word, and a run must be told the kind id the tree uses, or the run and the tree disagree about what a thing
 * is. The right-hand side of the kind words is therefore a copy of the object model's kind ids, and a copy nothing
 * checks drifts, so this guard reads both from the manifest.
 */
describe("SQLite's composed kind vocabulary cannot drift from the provider's declaration", () => {
  const capture = dialect.catalogCapture;
  const composedMap = (): Record<string, string> =>
    Object.fromEntries((capture?.kindWords ?? []).map(({ word, kind }) => [word, kind]));
  const declaredIds = (engine?.objects?.objectKinds ?? []).map((kind) => kind.id);

  test("on SQLite, the four words sqlite_schema types objects with are the four ids declared", () => {
    expect(declaredIds).toEqual(["table", "view", "index", "trigger"]);
    // The identity map, which is the claim: `sqlite_schema.type` and the declared kind ids are one vocabulary, so
    // neither side may gain a word alone.
    expect(composedMap()).toEqual(Object.fromEntries(declaredIds.map((id) => [id, id])));
  });

  test("a fifth declared kind that nothing maps fails the guard, however its entry is laid out", () => {
    // Control: the real declaration agrees, so the mutant below is the only difference.
    expect(composedMap()).toEqual(Object.fromEntries(declaredIds.map((id) => [id, id])));
    // Mutant: one more declared kind, and the same comparison must stop holding.
    expect(composedMap()).not.toEqual(Object.fromEntries([...declaredIds, "fifth_kind"].map((id) => [id, id])));
  });
});
