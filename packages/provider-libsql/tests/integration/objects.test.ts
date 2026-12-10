/**
 * libSQL's object surface through the record Studio's host serves: the tree's count, list, describe and bulk describe,
 * and the Source tab, against a fake libSQL server answering from the catalog in tests/helpers/object-catalog.ts.
 *
 * Ported by title from the "object surface", "object source", "bulk column read" and "column defaults" describes of
 * Studio's legacy suite (tests/integration/db/libsql-provider.test.ts at the parent of the move). The legacy provider
 * was called as a class; here each read is a call of the served record, through the adapter `surfaceOf` names the
 * legacy methods for, so each case reads as it did. A legacy case that held a declaration read through
 * `getCapabilities()` is held by the manifest's test instead; one that held a guard Studio's host now makes before any
 * call (a container path of another shape, a kind the model does not state) is held here in the host's words, which
 * the served record answers before the package is called; the case table in the lane's ledger names each.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import type {
  KindCount,
  ObjectDetail,
  ObjectDetailBatch,
  ObjectSourceDocument,
  ObjectSourcePart,
} from "@libredb/provider-sdk/calls";
import {
  type Cell,
  failure,
  type HranaServer,
  http,
  int,
  result,
  startHranaServer,
  text,
} from "../helpers/hrana-server";
import {
  type Catalog,
  definedSchemaSql,
  EXPECTED_COUNTS,
  FIXTURE,
  objectServer,
  SQLITE_SCHEMA_ROWS,
  TABLE_LIST_ROWS,
  TABLE_LIST_WITH_EXOTIC,
  TABLE_LIST_WITH_TEMP,
} from "../helpers/object-catalog";
import { comparePaths } from "@libredb/provider-sdk/objects";
import manifest from "../../libredb-provider.json" with { type: "json" };
import { countLibSQLObjects, type LibSQLObjectReader } from "../../src/objects";
import { libsqlProviderImpl } from "../../src/provider";
import { callContext, opened, openContext, refusalOf, rejection } from "../helpers/served";

/** The answer of the open's probe and of any statement the catalog does not read. */
function probe(sql: string): Cell {
  return /^SELECT 1$/.test(sql) ? result([["1", null]], [[int(1)]]) : result([], []);
}

let server: HranaServer;

beforeAll(async () => {
  server = await startHranaServer(probe);
});

afterAll(async () => {
  await server.close();
});

beforeEach(() => {
  server.answer = probe;
  server.received.length = 0;
});

/** The served record's object calls, under the legacy provider's method names. */
interface Surface {
  countObjects(container: readonly string[]): Promise<Record<string, KindCount>>;
  listObjects(
    container: readonly string[],
    kind: string,
  ): Promise<{ path: readonly string[]; name: string; kind: string }[]>;
  describeObject(path: readonly string[], kind: string): Promise<ObjectDetail>;
  describeObjects(container: readonly string[], kind: string, limit?: number): Promise<ObjectDetailBatch>;
  readObjectSource(path: readonly string[], kind: string): Promise<ObjectSourceDocument>;
}

function surfaceOf(
  provider: Awaited<ReturnType<typeof opened>>["provider"],
  handle: Awaited<ReturnType<typeof opened>>["handle"],
): Surface {
  const tree = provider.objects?.tree;
  const source = provider.objects?.source;
  if (tree === undefined || source === undefined) throw new Error("the record serves no tree or source");
  return {
    countObjects: async (container) =>
      ((await tree(handle, { action: "count", container }, callContext())) as { counts: Record<string, KindCount> })
        .counts,
    listObjects: async (container, kind) =>
      (
        (await tree(handle, { action: "list", container, kind }, callContext())) as {
          objects: { path: readonly string[]; name: string; kind: string }[];
        }
      ).objects,
    describeObject: async (path, kind) =>
      ((await tree(handle, { action: "describe", path, kind }, callContext())) as { detail: ObjectDetail }).detail,
    describeObjects: async (container, kind, limit) =>
      (await tree(
        handle,
        { action: "describeMany", container, kind, ...(limit === undefined ? {} : { limit }) },
        callContext(),
      )) as ObjectDetailBatch,
    readObjectSource: (path, kind) => source(handle, { path, kind }, callContext()),
  };
}

/** A served session whose server answers the object catalog `catalog`, its open's requests cleared. */
async function connectedWithObjects(catalog: Catalog = FIXTURE): Promise<Surface> {
  server.answer = objectServer(catalog, probe);
  const { provider, handle } = await opened(server.port);
  server.received.length = 0;
  return surfaceOf(provider, handle);
}

/** Whether a source part is the engine's sentence for a part it cannot read. */
function isSourcePartUnavailable(part: ObjectSourcePart): part is Extract<ObjectSourcePart, { unavailable: string }> {
  return "unavailable" in part;
}

/** Whether a count is the engine's sentence for a refused read. */
function isCountUnavailable(count: KindCount | undefined): count is { readonly unavailable: string } {
  return count !== undefined && "unavailable" in count;
}

describe("LibSQLProvider object surface (#789)", () => {
  let objects: Surface;

  test("listContainers answers an empty array, which is an answer and not a refusal", async () => {
    // The containers action of the record's own implementation: the host never asks an engine with no container level
    // for a top-level listing, so the answer is read off the implementation itself.
    server.answer = objectServer(FIXTURE, probe);
    const impl = libsqlProviderImpl();
    const { handle } = await impl.open(openContext(server.port));
    server.received.length = 0;

    expect(await impl.objects?.tree?.(handle, { action: "containers" }, callContext())).toEqual({ containers: [] });
    // An answer that costs no round trip.
    expect(server.received).toEqual([]);
  });

  // --------------------------------------------------------------------------
  // What the counts and the listings enumerate
  // --------------------------------------------------------------------------

  test("a shadow table is not an object, and a virtual table is", async () => {
    objects = await connectedWithObjects();

    // The control, measured live: `sqlite_schema` types an FTS5 table's five shadow
    // tables `table`, so a naive scan answers 16 where the engine holds 10.
    const naive = SQLITE_SCHEMA_ROWS.filter((row) => row.type === "table");
    expect(naive).toHaveLength(16);
    expect(naive.map((row) => row.name)).toContain("notes_data");

    const tables = await objects.listObjects([], "table");

    expect(tables.map((table) => table.name)).toEqual([
      "archive",
      "badges",
      "customers",
      "legacy",
      "legacy_ref",
      "notes",
      "orders",
      "regions",
      "shipments",
      "sqliteXledger",
    ]);
    expect((await objects.countObjects([])).table).toEqual({ count: EXPECTED_COUNTS.table });
  });

  test("every value PRAGMA table_list can answer has a rule, and the fixture holds all four", async () => {
    // Standing ruling 5a: the vocabulary is SQLite's documented four values, not a
    // `SELECT DISTINCT` over whatever this fixture happens to hold. The fixture is
    // built to contain all four so the rule is exercised rather than asserted, and the
    // live catalog this was captured from answers exactly these four.
    objects = await connectedWithObjects();

    expect([...new Set(TABLE_LIST_ROWS.map((row) => row.type))].sort()).toEqual(["shadow", "table", "view", "virtual"]);

    const names = (await objects.listObjects([], "table")).map((object) => object.name);
    const views = (await objects.listObjects([], "view")).map((object) => object.name);

    // `virtual` is a table, `shadow` is nothing, `view` is a view, `table` is a table.
    expect(names).toContain("notes");
    expect(names).toContain("orders");
    expect(names.filter((name) => name.startsWith("notes_"))).toEqual([]);
    expect(views).toEqual(["order_summary"]);
  });

  test("the names libSQL reserves for itself are not objects, and ESCAPE is what makes that true", async () => {
    objects = await connectedWithObjects();

    const tables = (await objects.listObjects([], "table")).map((object) => object.name);

    // Present: a user CAN create this name, and the unescaped `LIKE 'sqlite_%'` would
    // swallow it because `_` is LIKE's single-character wildcard.
    expect(tables).toContain("sqliteXledger");
    // Absent: `sqlite_sequence` appears the moment a table declares AUTOINCREMENT, and
    // `sqlite_schema` is a row of `PRAGMA table_list` on every database there is.
    expect(tables).not.toContain("sqlite_sequence");
    expect(tables).not.toContain("sqlite_schema");
  });

  test("an index the engine created for itself is not an object, and it IS a row of sqlite_schema", async () => {
    // The reserved-name predicate on the INDEX listing, pinned by BEHAVIOUR.
    //
    // An earlier version of this suite claimed it could not be: the fixture's only
    // implicit index belonged to `regions`, a WITHOUT ROWID table, whose autoindex
    // `pragma_index_list` publishes and `sqlite_schema` does NOT. That one shape is the
    // exception. Measured on sqld 0.24.33, `code TEXT UNIQUE` on an ordinary ROWID table
    // puts `sqlite_autoindex_badges_1` straight into `sqlite_schema` as an `index` row,
    // so the predicate removes a real row here and a test can see it.
    objects = await connectedWithObjects();

    // The control, and the non-vacuity guard: the catalog really does hold the row this
    // test exists to exclude, so the assertions below are not about an empty population.
    const catalogIndexes = SQLITE_SCHEMA_ROWS.filter((row) => row.type === "index");
    expect(catalogIndexes.map((row) => row.name)).toContain("sqlite_autoindex_badges_1");

    const listed = await objects.listObjects([], "index");
    const counts = await objects.countObjects([]);

    expect(listed.map((index) => index.name)).toEqual([
      "idx_customers_name",
      "idx_orders_customer",
      "idx_orders_placed",
    ]);
    // The badge counts what the folder lists, one row fewer than the catalog holds.
    expect(counts.index).toEqual({ count: catalogIndexes.length - 1 });
    // And the same predicate applies inside the object's own detail, so the two surfaces
    // cannot disagree about what an index is.
    expect(await objects.describeObject(["badges"], "table")).toMatchObject({ indexes: [] });
  });

  test("a temp object shadowing a main one never reaches the tree, which sqld really can produce", async () => {
    // sqld refuses `CREATE TEMP VIEW` and accepts `CREATE VIEW temp.orders`, measured.
    // Without `t.schema = ?` the listing then answers `orders` twice under one path.
    objects = await connectedWithObjects({ ...FIXTURE, tableList: TABLE_LIST_WITH_TEMP });

    const views = await objects.listObjects([], "view");
    const tables = await objects.listObjects([], "table");

    expect(views.map((view) => view.path)).toEqual([["order_summary"]]);
    expect(tables.filter((table) => table.name === "orders")).toHaveLength(1);
    // And the COUNT is restricted by the same predicate, or the badge says 2 while the
    // folder holds 1 - a badge disagreeing with its own folder (standing ruling 5f).
    expect((await objects.countObjects([])).view).toEqual({ count: 1 });
    // And the bind is `main`, on the statement rather than in it.
    expect(server.statements().every((call) => !/pragma_table_list/.test(call.sql) || call.args[0] === "main")).toBe(
      true,
    );
  });

  test("the listing contains exactly what the count counted, for every declared kind", async () => {
    // Standing ruling 5f. A badge comes from `countObjects` and a folder from
    // `listObjects`, and the two read different statements, so nothing but a test
    // keeps them enumerating the same population.
    objects = await connectedWithObjects();
    const counts = await objects.countObjects([]);

    for (const [kind, expected] of Object.entries(EXPECTED_COUNTS)) {
      const listed = await objects.listObjects([], kind);
      expect(counts[kind]).toEqual({ count: expected });
      expect(listed).toHaveLength(expected);
    }
  });

  test("a trigger nests under the object it fires on, view or table", async () => {
    objects = await connectedWithObjects();

    const triggers = await objects.listObjects([], "trigger");

    // `attachedTo: "table"` names the kind a trigger usually hangs off; sqld accepts an
    // INSTEAD OF trigger on a VIEW and `sqlite_schema.tbl_name` then names the view.
    // Both the count and the listing carry it rather than one of them dropping it.
    expect(triggers.map((trigger) => trigger.path)).toEqual([
      // The name collision the Source read needs: sqld accepts a trigger whose name is
      // also a table's, which no other kind here can be.
      ["badges", "badges"],
      ["order_summary", "order_summary_guard"],
      ["orders", "orders_stamp"],
    ]);
    expect(triggers.every((trigger) => trigger.kind === "trigger")).toBe(true);
  });

  test("a listing is sorted by path here, which the engine's own order is not", async () => {
    objects = await connectedWithObjects();

    // Measured: `PRAGMA table_list` answers in PAGE order rather than name order. The exact
    // sequence is a property of one build - the same DDL replayed into a fresh container
    // produced a different one - so what is pinned here is that the fixture's captured
    // order is NOT sorted, which is what makes the assertion below non-vacuous.
    const catalogOrder = TABLE_LIST_ROWS.filter((row) => row.type === "table").map((row) => row.name);
    expect(catalogOrder).not.toEqual([...catalogOrder].sort());

    const tables = await objects.listObjects([], "table");

    expect(tables.map((table) => table.name)).toEqual([...tables.map((table) => table.name)].sort());
    expect(tables[0]?.name).toBe("archive");
  });

  // --------------------------------------------------------------------------
  // describeObject
  // --------------------------------------------------------------------------

  test("describes a table with its generated column and its composite primary key", async () => {
    objects = await connectedWithObjects();

    const orders = await objects.describeObject(["orders"], "table");
    const regions = await objects.describeObject(["regions"], "table");

    expect(orders.path).toEqual(["orders"]);
    // `tax` is GENERATED ALWAYS AS ... VIRTUAL. `pragma_table_info` drops it and
    // `table_xinfo` publishes it, which is why the object surface reads the latter.
    expect(orders.columns.map((column) => column.name)).toEqual(["id", "customer_id", "total", "tax", "placed_at"]);
    expect(orders.columns.find((column) => column.name === "customer_id")?.nullable).toBe(false);
    expect(orders.columns.find((column) => column.name === "placed_at")?.nullable).toBe(true);
    // `pk` is a 1-based RANK, not a flag: `= 1` would report `year` as ordinary.
    expect(regions.columns.filter((column) => column.isPrimary).map((column) => column.name)).toEqual([
      "region",
      "year",
    ]);
  });

  test("a default value is the value the column defaults to, and an absent one is absent", async () => {
    objects = await connectedWithObjects();

    const customers = await objects.describeObject(["customers"], "table");

    // The catalog reports `'TR'`; the value is `TR`, and the text is kept as the expression (#1029).
    const country = customers.columns.find((column) => column.name === "country");
    expect(country?.defaultValue).toBe("TR");
    expect(country?.defaultExpression).toBe("'TR'");
    const name = customers.columns.find((column) => column.name === "name");
    expect(name?.defaultValue).toBeUndefined();
    expect(name?.defaultExpression).toBeUndefined();
  });

  test("describes a view, which has columns and neither indexes nor foreign keys", async () => {
    objects = await connectedWithObjects();

    const detail = await objects.describeObject(["order_summary"], "view");

    expect(detail.columns.map((column) => column.name)).toEqual(["name", "total"]);
    expect(detail.indexes).toEqual([]);
    expect(detail.foreignKeys).toEqual([]);
  });

  test("a virtual table describes its declared columns, with the type the engine actually gave", async () => {
    objects = await connectedWithObjects();

    const detail = await objects.describeObject(["notes"], "table");

    expect(detail.columns.map((column) => column.name)).toEqual(["title", "body"]);
    // The EMPTY STRING, which is what an FTS5 column's declared type is. `getSchema()`
    // writes "TEXT" there, which is a guess about affinity rather than an answer.
    expect(detail.columns.map((column) => column.type)).toEqual(["", ""]);
  });

  test("a table's indexes exclude the implicit ones, and an expression key has no column name", async () => {
    objects = await connectedWithObjects();

    const orders = await objects.describeObject(["orders"], "table");
    const regions = await objects.describeObject(["regions"], "table");

    // BY NAME, which is this read's own `ORDER BY` and not `pragma_index_list`'s: measured
    // on sqld 0.24.33, that pragma answers in reverse creation order, so it would put
    // `idx_orders_placed` first. The bulk read has to order by the object to group its
    // rows, and two orders over one table's indexes is a disagreement between the two
    // surfaces (#789).
    expect(orders.indexes).toEqual([
      { name: "idx_orders_customer", columns: ["customer_id"], unique: false },
      { name: "idx_orders_placed", columns: [], unique: false },
    ]);
    // `sqlite_autoindex_regions_1` serves the composite primary key of a WITHOUT ROWID
    // table. Nobody declared it and nobody can drop it, and the Indexes folder excludes
    // it by the same predicate, so the two surfaces cannot disagree.
    expect(regions.indexes).toEqual([]);
  });

  test("a composite index lists every key column, in seqno order, on the single and the bulk read", async () => {
    objects = await connectedWithObjects();
    const base = objectServer();
    // CREATE INDEX idx_orders_customer ON orders(customer_id, placed_at): two rows of one index.
    server.answer = (sql, args) => {
      if (/JOIN pragma_index_info/.test(sql)) {
        const answer = base(sql, args) as { response: { result: { rows: (Cell | null)[][] } } };
        const rows = answer.response.result.rows;
        const at = rows.findIndex((row) => (row[1] as Cell).value === "idx_orders_customer");
        rows.splice(at + 1, 0, [text("orders"), text("idx_orders_customer"), text("placed_at")]);
        return answer as Cell;
      }
      if (/pragma_index_info/.test(sql) && args[0] === "idx_orders_customer") {
        return result([["name", null]], [[text("customer_id")], [text("placed_at")]]);
      }
      return base(sql, args);
    };
    const expected = [
      { name: "idx_orders_customer", columns: ["customer_id", "placed_at"], unique: false },
      { name: "idx_orders_placed", columns: [], unique: false },
    ];

    expect((await objects.describeObject(["orders"], "table")).indexes).toEqual(expected);
    const bulk = await objects.describeObjects([], "table");
    expect(bulk.details.find((detail) => detail.path.join(".") === "orders")?.indexes).toEqual(expected);
  });

  test("a foreign key that names no column resolves to the parent's primary key", async () => {
    objects = await connectedWithObjects();

    const detail = await objects.describeObject(["orders"], "table");

    // `REFERENCES customers` answers `to = NULL`, which SQLite reads as the parent's
    // PRIMARY KEY. `ForeignKeySchema.referencedColumn` is a string, so the alternative
    // is a null in a typed string field.
    expect(detail.foreignKeys).toEqual([
      { columnName: "customer_id", referencedTable: "customers", referencedColumn: "id" },
    ]);
  });

  test("a foreign key whose parent has no primary key carries no referenced column", async () => {
    objects = await connectedWithObjects();

    const detail = await objects.describeObject(["legacy_ref"], "table");

    // A parent with no primary key is a schema SQLite accepts and rejects only on
    // INSERT, so there is nothing to name and the field is empty rather than invented.
    expect(detail.foreignKeys).toEqual([{ columnName: "note", referencedTable: "legacy", referencedColumn: "" }]);
  });

  test("no foreign key costs a parent read of its own, whether it names its column or not", async () => {
    // The other half of the resolution rule, and the half a fixture of all-implicit keys
    // cannot see: `REFERENCES orders(id)` answers `to = 'id'`, so nothing has to be
    // resolved at all. Neither half costs a request any more - the parent's key is a
    // correlated subquery inside the foreign key statement (#789), which is what lets the
    // bulk read describe a whole folder without a statement per distinct parent.
    objects = await connectedWithObjects();

    const detail = await objects.describeObject(["shipments"], "table");

    expect(detail.foreignKeys).toEqual([{ columnName: "order_id", referencedTable: "orders", referencedColumn: "id" }]);
    // `shipments` declares no index either, so the second batch is empty and costs no
    // The pragma matched is the LAST `FROM pragma_*` in each statement, because the foreign
    // key statement also names `pragma_table_info` inside its parent-key subquery, and the
    // subquery is written before the outer FROM.
    expect(server.statements().map((call) => [...call.sql.matchAll(/FROM pragma_(\w+)/g)].pop()?.[1])).toEqual([
      "table_xinfo",
      "index_list",
      "foreign_key_list",
    ]);
  });

  test("hasColumns is declared on the two relation kinds, and describeObject backs the declaration", async () => {
    // The declaration is a CLIENT GATE (#789): the tree draws a twisty only where a kind declares `hasColumns`, so a
    // kind declaring it whose describe answers nothing opens on nothing. The manifest states the flag on every kind.
    const kinds = manifest.engines[0]?.objects?.objectKinds ?? [];
    objects = await connectedWithObjects();

    expect(kinds.filter((kind) => kind.hasColumns === true).map((kind) => kind.id)).toEqual(["table", "view"]);

    const view = await objects.describeObject(["order_summary"], "view");

    expect(view.columns.length).toBeGreaterThan(0);
    for (const column of view.columns) {
      expect(typeof column.name).toBe("string");
      expect(column.name.trim()).not.toBe("");
      expect(typeof column.type).toBe("string");
      expect(column.type.trim()).not.toBe("");
    }
  });

  test("a kind that leaves hasColumns out answers no columns at all", async () => {
    const index = (manifest.engines[0]?.objects?.objectKinds ?? []).find((kind) => kind.id === "index");
    objects = await connectedWithObjects();

    expect(index).toBeDefined();
    expect(index).not.toHaveProperty("hasColumns");
    expect((await objects.describeObject(["idx_orders_customer"], "index")).columns).toEqual([]);
  });

  test("an index and a trigger describe as three empty arrays, without a round trip", async () => {
    objects = await connectedWithObjects();

    const index = await objects.describeObject(["idx_orders_customer"], "index");
    const trigger = await objects.describeObject(["orders", "orders_stamp"], "trigger");

    expect(index).toEqual({ path: ["idx_orders_customer"], columns: [], indexes: [], foreignKeys: [] });
    expect(trigger).toEqual({ path: ["orders", "orders_stamp"], columns: [], indexes: [], foreignKeys: [] });
    // A true fact about those kinds rather than a failed read: nothing was sent.
    expect(server.received).toEqual([]);
  });

  test("a relation is described in two round trips, not one per index and parent", async () => {
    // The difference from the SQLite provider, and the reason it is not a copy: there
    // every read is a call into a file handle, and here every read is a request across
    // a network. One batch asks for the columns, the index list and the foreign keys;
    // one more asks for every index's columns.
    objects = await connectedWithObjects();

    await objects.describeObject(["orders"], "table");

    expect(server.received).toHaveLength(2);
    expect(server.statements().map((call) => call.args)).toEqual([
      ["orders", "main"],
      ["orders", "main"],
      // THREE binds, and the schema first: the foreign key statement's first placeholder
      // belongs to the parent-key subquery, because SQLite numbers placeholders by where
      // they appear in the text and the select list is written before the FROM. Passing
      // the two-value array here is what sqld answers "Arguments do not match SQL
      // parameters: value for parameter 3 not found" to - measured against a live server,
      // and invisible to any fake that does not count binds (#789).
      ["main", "orders", "main"],
      ["idx_orders_customer", "main"],
      ["idx_orders_placed", "main"],
    ]);
  });

  test("a catalog row with no name is refused rather than addressed by an empty segment", async () => {
    // `readText(...) ?? ""` is the obvious spelling and it MASKS: the row would become an
    // object whose last path segment is the empty string, which the tree would draw, let a
    // user click, and then describe as nothing. Every one of these catalog columns is NOT
    // NULL, so this is unreachable on the engine - which is precisely why a silent default
    // would never be noticed if it ever stopped being unreachable.
    objects = await connectedWithObjects();
    server.answer = () => result([["name", "TEXT"]], [[{ type: "null" }]]);

    const refusal = refusalOf(await rejection(objects.listObjects([], "index")));

    // The kind of the listing names which of the four produced the row: the error record carries no statement.
    expect(refusal).toEqual({ kind: "query", message: "libSQL answered a index row with no name" });
  });

  test("a trigger row with no parent is refused rather than promoted to the top level", async () => {
    // The parent is half of an attached kind's ADDRESS, so losing it is not a cosmetic
    // gap: the trigger would come back as `["orders_stamp"]`, a top-level row sitting
    // beside the tables. Which kinds require one is read off `attachedTo` rather than off
    // whether the column is present, so the three unattached listings are unaffected.
    objects = await connectedWithObjects();
    server.answer = () =>
      result(
        [
          ["name", "TEXT"],
          ["parent", "TEXT"],
        ],
        [[text("orders_stamp"), { type: "null" }]],
      );

    await expect(objects.listObjects([], "trigger")).rejects.toThrow(/libSQL answered a trigger parent with no name/);
    // The control: the same null in the column the other three kinds do not select is not
    // an error, because absent is what "this kind does not nest" looks like.
    await expect(objects.listObjects([], "index")).resolves.toEqual([
      { path: ["orders_stamp"], name: "orders_stamp", kind: "index" },
    ]);
  });

  test("an object that is not there is a failed read and says so", async () => {
    objects = await connectedWithObjects();

    // Zero columns cannot be a real answer: SQLite refuses `CREATE TABLE t()`, so every
    // table and every view has at least one column.
    await expect(objects.describeObject(["nowhere"], "table")).rejects.toThrow(/No libSQL table named nowhere/);
  });

  // --------------------------------------------------------------------------
  // Declarations, shapes and refusals
  // --------------------------------------------------------------------------

  test("a kind the database holds none of still draws its folder, badged zero", async () => {
    // A database with tables and nothing else: no view, no index, no trigger.
    objects = await connectedWithObjects({
      tableList: TABLE_LIST_ROWS.filter((row) => row.type !== "view"),
      sqliteSchema: SQLITE_SCHEMA_ROWS.filter((row) => row.type === "table"),
    });

    const counts = await objects.countObjects([]);

    // Every declared kind is seeded at zero before a row overwrites it. Building the
    // record from the GROUP BY rows alone would leave the kind out entirely, and an
    // absent kind means something else and stronger: the engine has no such concept.
    expect(counts).toEqual({
      table: { count: EXPECTED_COUNTS.table },
      view: { count: 0 },
      index: { count: 0 },
      trigger: { count: 0 },
    });
  });

  test("a kind libSQL does not declare is refused by name, in both methods", async () => {
    objects = await connectedWithObjects();

    await expect(objects.listObjects([], "procedure")).rejects.toThrow(
      /an object kind the engine's object model does not state, so the call was not made/,
    );
    await expect(objects.describeObject(["x"], "procedure")).rejects.toThrow(
      /an object kind the engine's object model does not state, so the call was not made/,
    );
  });

  test("a container path of another engine's shape is refused rather than read", async () => {
    objects = await connectedWithObjects();

    // Awaited one at a time rather than built into an array first: a rejected promise
    // that waits a tick for its handler is an unhandled rejection under bun.
    await expect(objects.countObjects(["main"])).rejects.toThrow(
      /a container path whose levels the engine's object model does not state, so the call was not made/,
    );
    await expect(objects.listObjects(["main"], "table")).rejects.toThrow(
      /a container path whose levels the engine's object model does not state, so the call was not made/,
    );
    await expect(objects.describeObject(["main", "orders"], "table")).rejects.toThrow(
      /A libSQL "table" path is \[name\], received \["main","orders"\]/,
    );
    await expect(objects.describeObject(["orders_stamp"], "trigger")).rejects.toThrow(
      /A libSQL "trigger" path is \[table, name\], received \["orders_stamp"\]/,
    );
    // A caller mistake is not something the engine refused, so nothing was sent.
    expect(server.received).toEqual([]);
  });

  test("every population the object surface reads applies the SAME two restrictions", async () => {
    // Standing ruling 5f from the statement side, and it is a SHAPE assertion on purpose.
    // It covers exactly the two places no data this engine can produce reaches, and every
    // other restriction is pinned by behaviour in the tests above:
    //
    // - `t.schema = ?` on the TABLE listing. sqld refuses `CREATE TEMP TABLE` and
    //   `CREATE TABLE temp.x` outright and accepts only `CREATE VIEW temp.x`, whose row
    //   is typed `view` and so can never enter a `type IN ('table','virtual')` listing.
    //   The counts arm and the view listing are driven behaviourally by the temp test.
    // - the reserved-name predicate on the TRIGGER listing. Measured on sqld 0.24.33:
    //   `CREATE TRIGGER sqlite_guard ...` is refused, "object name reserved for internal
    //   use", and the engine creates no trigger of its own, so no `sqlite`-prefixed
    //   trigger row can exist. The INDEX listing is NOT in this category and is pinned
    //   behaviourally above, because an implicit `sqlite_autoindex_*` on a ROWID table IS
    //   a row of `sqlite_schema`.
    //
    // Both stay, because a badge and its folder must enumerate one population however the
    // engine happens to be shaped today, and this is what keeps them from drifting apart.
    objects = await connectedWithObjects();
    const declared = ["table", "view", "index", "trigger"];

    await objects.countObjects([]);
    for (const kind of declared) await objects.listObjects([], kind);

    const statements = server.statements();
    // Derived from the declaration rather than pinned to a number, so a new kind cannot
    // slip past by making this loop shorter. One statement per kind, plus the counts.
    expect(statements).toHaveLength(declared.length + 1);
    for (const statement of statements) {
      // Counted per POPULATION rather than merely "present", because the counts statement
      // reads two catalogs in one `UNION ALL`: asserting containment would let one of its
      // two arms lose the predicate while the other still carried it.
      const populations = statement.sql.match(/FROM (?:pragma_table_list|sqlite_schema)\b/g) ?? [];
      const reserved = statement.sql.match(/NOT LIKE 'sqlite\\_%' ESCAPE '\\'/g) ?? [];
      expect(reserved).toHaveLength(populations.length);
      // Only `pragma_table_list` spans schemas; `sqlite_schema` unqualified is already
      // `main`. So the schema restriction is required exactly where it can apply, and the
      // bind count follows from that rather than from a typed number.
      const spanning = statement.sql.match(/FROM pragma_table_list\b/g) ?? [];
      const restricted = statement.sql.match(/t\.schema = \?/g) ?? [];
      expect(restricted).toHaveLength(spanning.length);
      expect(statement.args).toEqual(spanning.map(() => "main"));
    }
  });

  // --------------------------------------------------------------------------
  // A read the engine refuses
  // --------------------------------------------------------------------------

  test("a refused count carries the server's own sentence, for every kind at once", async () => {
    objects = await connectedWithObjects();
    // A failed statement is an HTTP 200 carrying the engine's words, which is the whole
    // reason this provider never reads `response.ok` as the verdict.
    server.answer = () => failure("SQLite error: no such table: pragma_table_list", "SQLITE_UNKNOWN");

    const counts = await objects.countObjects([]);

    expect(counts).toEqual({
      table: { unavailable: "SQLite error: no such table: pragma_table_list" },
      view: { unavailable: "SQLite error: no such table: pragma_table_list" },
      index: { unavailable: "SQLite error: no such table: pragma_table_list" },
      trigger: { unavailable: "SQLite error: no such table: pragma_table_list" },
    });
    // Verbatim, with no product prefix in front of the server's words.
    for (const count of Object.values(counts)) {
      expect(isCountUnavailable(count) ? count.unavailable : "").not.toContain("libSQL");
    }
  });

  test("a count refused because the server is unreachable says that instead of zero", async () => {
    const gone = await startHranaServer(objectServer(FIXTURE, probe));
    const { provider, handle } = await opened(gone.port);
    await gone.close();

    const counts = await surfaceOf(provider, handle).countObjects([]);

    // The session's pooled socket is reset by the server's close, or a fresh one is refused: either way no server
    // answered, and the folder says so rather than showing zero.
    expect(isCountUnavailable(counts.table) ? counts.table.unavailable : "").toMatch(
      /^libSQL request failed: connection (refused at|to) 127\.0\.0\.1:\d+( was reset \(ECONNRESET\))?$/,
    );
  });

  test("a refused LISTING raises against the statement the server received", async () => {
    objects = await connectedWithObjects();
    server.answer = (sql, args) =>
      /pragma_table_list/.test(sql)
        ? failure("SQLite error: no such table: pragma_table_list", "SQLITE_UNKNOWN")
        : objectServer()(sql, args);

    const refusal = refusalOf(await rejection(objects.listObjects([], "table")));

    expect(refusal).toEqual({ kind: "query", message: "SQLite error: no such table: pragma_table_list" });
    // The kinds that read `sqlite_schema` are untouched, which is the control.
    await expect(objects.listObjects([], "index")).resolves.toHaveLength(EXPECTED_COUNTS.index);
  });

  test("a refused DETAIL read raises against the statement, per statement of the batch", async () => {
    objects = await connectedWithObjects();
    server.answer = (sql, args) =>
      /pragma_index_list/.test(sql)
        ? failure("SQLite error: disk I/O error", "SQLITE_IOERR")
        : objectServer()(sql, args);

    const refusal = refusalOf(await rejection(objects.describeObject(["orders"], "table")));

    expect(refusal).toEqual({ kind: "query", message: "SQLite error: disk I/O error" });
  });

  test("an expired token during a listing stays an authentication failure", async () => {
    // The status carries the distinction and the wording does not, which is why the
    // object surface maps through the provider's own mapping rather than wrapping
    // every failure as a query error.
    objects = await connectedWithObjects();
    server.answer = () => http(401, JSON.stringify({ error: "JWT error: ExpiredSignature" }));

    expect(refusalOf(await rejection(objects.listObjects([], "table"))).kind).toBe("authentication");
  });

  test("a catalog row whose kind names a prototype member draws no folder", async () => {
    // `Object.hasOwn` and not `in`: `"toString" in counts` is true on any object
    // literal, so the `in` spelling writes a folder for a kind nothing declared.
    objects = await connectedWithObjects();
    server.answer = () =>
      result(
        [
          ["kind", "TEXT"],
          ["n", null],
        ],
        [
          [text("table"), int(3)],
          [text("toString"), int(9)],
          [text("constructor"), int(9)],
          [text("__proto__"), int(9)],
        ],
      );

    const counts = await objects.countObjects([]);

    // The control, so this is not a test of an empty read.
    expect(counts.table).toEqual({ count: 3 });
    expect(Object.keys(counts).sort()).toEqual(["index", "table", "trigger", "view"]);
  });
});

/**
 * The bulk column read (#789).
 *
 * The fake below replays the SAME fixture the single read replays, so every "the two
 * readings agree" assertion compares two answers the provider produced. What it cannot see
 * is a rewrite of the SQL itself (standing ruling 5b), which is why the whole method was
 * also run against a live `ghcr.io/tursodatabase/libsql-server:v0.24.33` - the measurements
 * and what that run caught are in Studio's libSQL provider document at the parent of the move.
 */
/**
 * The Source read, against the catalog the live server built (#789 Phase 2).
 *
 * Every definition asserted here is the text sqld 0.24.33 answered for that row, captured
 * from `docker/sqlite-init/02-libsql-object-fixture.sql` and carried in `SQLITE_SCHEMA_SQL`.
 * The fake applies the predicates the statement actually spells, so dropping one widens the
 * population here the way it would against the real server.
 *
 * NOTHING IN THIS BLOCK KEYS ON REFUSAL WORDING, and that is deliberate rather than an
 * oversight: sqld and Turso Cloud word the identical refusal differently (section 3.2 of the
 * provider doc), so a test that pinned either sentence would pass on one deployment and fail
 * on the other. The one sentence asserted below is OURS, for a NULL definition the engine
 * says nothing at all about.
 */

describe("LibSQLProvider object source (#789)", () => {
  let objects: Surface;

  test("reads the definition of a table and says what the text is", async () => {
    objects = await connectedWithObjects();

    const document = await objects.readObjectSource!(["orders"], "table");

    expect(document.path).toEqual(["orders"]);
    expect(document.kind).toBe("table");
    expect(document.parts).toHaveLength(1);
    const [part] = document.parts;
    expect(isSourcePartUnavailable(part)).toBe(false);
    if (isSourcePartUnavailable(part)) throw new Error("narrowing");
    expect(part.id).toBe("definition");
    expect(part.label).toBe("Definition");
    expect(part.text).toBe(definedSchemaSql("table", "orders"));
    expect(part.text).toContain("tax REAL GENERATED ALWAYS AS (total * 0.2) VIRTUAL");
    expect(part.language).toBe("sql");
    // The author's own bytes: the second line of the fixture statement comes back with its
    // twenty-one-space continuation indent, which a regeneration would destroy.
    expect(part.form).toBe("complete");
    expect(part.origin).toBe("stored");
    expect(part.text).toContain("\n                     total REAL NOT NULL,");
    expect(part.truncated).toBeUndefined();
  });

  /**
   * The per-kind READ-THE-TEXT pin, population taken from the DECLARATION (#789).
   *
   * Recipe rule 6: a whole-statement pin is necessary and NOT sufficient. A wrong reply
   * column reads as `undefined`, the provider correctly turns that into a refusal, and a
   * refusal passes the conformance walk, the statement pin and every count and length
   * assertion there is. Only comparing the TEXT, per object, can see it.
   *
   * Three guards against a vacuous arm: a declared source-bearing kind whose listing is
   * empty THROWS by name, a listed object whose capture carries no definition THROWS by name
   * through `sqliteSchemaSql`, and the total read is compared against the total listed.
   */
  test("every object of every source-bearing kind reads back the text the live capture holds", async () => {
    objects = await connectedWithObjects();
    const sourceKinds = (manifest.engines[0]?.objects?.objectKinds ?? []).filter(
      (kind) => kind.sourceLanguage !== undefined,
    );
    if (sourceKinds.length === 0) throw new Error("no kind states a source language, so this test reads nothing");

    let read = 0;
    let listedTotal = 0;
    for (const spec of sourceKinds) {
      const listed = await objects.listObjects([], spec.id);
      if (listed.length === 0) throw new Error(`the fixture holds no ${spec.id}, so its source read is unexercised`);
      listedTotal += listed.length;
      for (const object of listed) {
        const document = await objects.readObjectSource!(object.path, spec.id);
        const [part] = document.parts;
        if (isSourcePartUnavailable(part)) {
          throw new Error(`${spec.id}/${object.name} answered the refusal "${part.unavailable}"`);
        }
        expect(part.text).toBe(definedSchemaSql(spec.id, object.name));
        read += 1;
      }
    }
    expect(read).toBe(listedTotal);
    expect(read).toBe(EXPECTED_COUNTS.table + EXPECTED_COUNTS.view + EXPECTED_COUNTS.index + EXPECTED_COUNTS.trigger);
  });

  test("the statement is one text, with the type BOUND and taken from the KIND", async () => {
    objects = await connectedWithObjects();

    await objects.readObjectSource!(["orders"], "table");

    const sent = server.received.map((call) => JSON.parse(call.body).requests[0].stmt);
    // The whole statement as a LITERAL, never the module's own constant: importing it would
    // move both sides of the assertion together and pin nothing (recipe rule 6).
    expect(sent).toEqual([
      {
        sql: `
      SELECT s.sql AS sql
        FROM sqlite_schema AS s
       WHERE s.type = ?
         AND s.name = ?
    `,
        args: [
          { type: "text", value: "table" },
          { type: "text", value: "orders" },
        ],
      },
    ]);
  });

  /**
   * The one object this fixture holds that can tell a KIND-derived type from a name match.
   *
   * `badges` is a table AND a trigger, which sqld accepts. `SELECT sql FROM sqlite_schema
   * WHERE name = 'badges'` answers TWO rows with the table's first, measured live, so a read
   * that resolved the type from the name would hand a reader the table's DDL under the
   * trigger's address.
   */
  test("a trigger sharing a name with a table reads the TRIGGER, not the table", async () => {
    objects = await connectedWithObjects();

    const [triggerPart] = (await objects.readObjectSource!(["badges", "badges"], "trigger")).parts;
    const [tablePart] = (await objects.readObjectSource!(["badges"], "table")).parts;
    if (isSourcePartUnavailable(triggerPart) || isSourcePartUnavailable(tablePart)) throw new Error("narrowing");

    expect(triggerPart.text).toBe(definedSchemaSql("trigger", "badges"));
    expect(tablePart.text).toBe(definedSchemaSql("table", "badges"));
    expect(triggerPart.text).not.toBe(tablePart.text);
  });

  test("an object that is not there RAISES, naming the segment, and never answers a refusal", async () => {
    objects = await connectedWithObjects();

    await expect(objects.readObjectSource!(["no_such_table"], "table")).rejects.toThrow(
      /No libSQL table named no_such_table/,
    );
    await expect(objects.readObjectSource!(["orders", "orders"], "trigger")).rejects.toThrow(
      /No libSQL trigger named orders/,
    );
  });

  test("a kind this engine does not declare, and a path of the wrong shape, both raise", async () => {
    objects = await connectedWithObjects();

    await expect(objects.readObjectSource!(["x"], "procedure")).rejects.toThrow(
      /an object kind the engine's object model does not state, so the call was not made/,
    );
    await expect(objects.readObjectSource!(["orders_stamp"], "trigger")).rejects.toThrow(
      /A libSQL "trigger" path is \[table, name\], received \["orders_stamp"\]/,
    );
  });

  /**
   * The refusal this engine CANNOT produce, driven anyway.
   *
   * `sqlite_schema.sql` is NULL for exactly one row of this catalog, the autoindex behind
   * `code TEXT UNIQUE`, and the listings exclude every `sqlite_`-prefixed name, so no path
   * the tree offers addresses it. The provider doc states that as a CANNOT. The arm exists
   * anyway, because an empty definition must never reach an editor as a definition, and this
   * is what the suite would say if the read ever started producing one.
   *
   * The path is authored rather than listed, which is the exception the control below covers:
   * the same catalog answers the readable rows above, so a refusal here is the NULL and not
   * a broken connection.
   */
  test("the one NULL definition in the catalog becomes a refusal part, not an empty text", async () => {
    objects = await connectedWithObjects();

    const [part] = (await objects.readObjectSource!(["sqlite_autoindex_badges_1"], "index")).parts;

    expect(isSourcePartUnavailable(part)).toBe(true);
    if (!isSourcePartUnavailable(part)) throw new Error("narrowing");
    expect(part.id).toBe("definition");
    // OUR sentence, because the engine supplies none for a NULL, and nothing in this block
    // keys on sqld's or Turso's own wording for anything.
    expect(part.unavailable).toContain("sqlite_schema.sql is NULL");
    // The CAUSE, asserted here and nowhere else: a stored NULL is the only one of the three
    // blank shapes for which "an index it created for itself" is a true reason.
    expect(part.unavailable).toContain("an index it created for itself");
    expect(part.unavailable.trim().length).toBeGreaterThan(20);
  });

  /**
   * The other half of the blank arm, which no row of this catalog can produce.
   *
   * The NULL case above is a real row; a whitespace-only definition is not a state this
   * engine reaches at all, and it is driven here because "unreachable" is the reason to
   * write the arm rather than a reason to leave it unmeasured. Without this test, deleting
   * the `.trim() === ""` half of the guard failed NOTHING in this suite (measured, 95 pass
   * 0 fail), and an editor would have opened over three spaces presented as a definition.
   */
  test("a whitespace-only definition is refused too, and is NOT reported as the engine's NULL", async () => {
    objects = await connectedWithObjects();
    server.answer = (sql) =>
      /s\.sql AS sql/.test(sql) ? result([["sql", "TEXT"]], [[text("   \n  ")]]) : failure("x", "y");

    const [part] = (await objects.readObjectSource!(["orders"], "table")).parts;

    expect(isSourcePartUnavailable(part)).toBe(true);
    if (!isSourcePartUnavailable(part)) throw new Error("narrowing");
    expect(part.unavailable).toContain("no non-whitespace character");
    // The row is there and so is the column, so a sentence blaming an index the engine made
    // for itself would be false of this shape.
    expect(part.unavailable).not.toContain("an index it created for itself");
    expect(part.unavailable).not.toContain("is NULL");
  });

  /**
   * Recipe rule 6's own failure mode, on the transport that hides it best.
   *
   * A reply whose definition COLUMN is spelled differently carries no `sql` key at all, reads
   * as `undefined`, and becomes a refusal that passes the conformance walk, the statement pin
   * and every count assertion. It is refused here, which is the only correct answer, and the
   * SENTENCE has to send a reader to the statement: this is a defect in the read, not a fact
   * about the object, and the stored-NULL reason would be false as well as misleading.
   */
  test("a reply carrying no sql column at all becomes a refusal that names the READ, not the object", async () => {
    objects = await connectedWithObjects();
    server.answer = (sql) =>
      /s\.sql AS sql/.test(sql)
        ? result([["definition", "TEXT"]], [[text("CREATE TABLE orders (a)")]])
        : failure("x", "y");

    const [part] = (await objects.readObjectSource!(["orders"], "table")).parts;

    expect(isSourcePartUnavailable(part)).toBe(true);
    if (!isSourcePartUnavailable(part)) throw new Error("narrowing");
    expect(part.unavailable).toContain("no sqlite_schema.sql column at all");
    expect(part.unavailable).not.toContain("an index it created for itself");
  });

  test("a server failure RAISES through the provider's own mapping rather than becoming a refusal", async () => {
    objects = await connectedWithObjects();
    server.answer = () => failure("SQLite error: no such table: sqlite_schema", "SQLITE_UNKNOWN");

    await expect(objects.readObjectSource!(["orders"], "table")).rejects.toThrow(/no such table: sqlite_schema/);
  });

  /**
   * The three guards a correct DECLARATION cannot reach, driven through the declaration.
   *
   * A kind that is declared and not source-bearing, a kind that declares source and forgets
   * the Monaco id that renders it, and a kind that declares source with no catalog type
   * behind it. None is reachable with the four kinds libSQL really declares.
   */

  /**
   * Standing ruling 5g, on a zero-level engine, driven to the BOUND VALUE (#789).
   *
   * The declaration is swapped for a two-level one and a three-segment path is driven all the
   * way to the binds. Two mutations die here and nowhere else in this suite: a shape check
   * written `path.length !== 1` refuses this path, and a name bind written `path[0]` binds
   * "cat" instead of "orders".
   */
});

describe("LibSQLProvider bulk column read (#789)", () => {
  let objects: Surface;

  test("describes every table in ONE round trip, and each detail is what the single read answers", async () => {
    objects = await connectedWithObjects();

    const batch = await objects.describeObjects([], "table");

    expect(batch.truncated).toBeUndefined();
    expect(batch.details.map((detail) => detail.path)).toEqual([
      ["archive"],
      ["badges"],
      ["customers"],
      ["legacy"],
      ["legacy_ref"],
      ["notes"],
      ["orders"],
      ["regions"],
      ["shipments"],
      ["sqliteXledger"],
    ]);
    // ONE request for ten objects. This is the engine-specific half of the decision: the
    // five statements are independent of each other, so they go in one batch, where the
    // SQLite provider issues five calls into a file handle.
    expect(server.received).toHaveLength(1);

    // One mapper serves both reads, so a divergence here is the bulk read spelling a
    // column, an index or a foreign key differently from the single read of the same table.
    for (const detail of batch.details) {
      expect(detail).toEqual(await objects.describeObject(detail.path, "table"));
    }
  });

  test("every described path is one listObjects produced", async () => {
    objects = await connectedWithObjects();

    const listed = await objects.listObjects([], "table");
    const batch = await objects.describeObjects([], "table");

    expect(batch.details.map((detail) => detail.path)).toEqual(listed.map((object) => object.path));
  });

  test("the five statements bind what their placeholders ask for, and the foreign key read takes three", async () => {
    // The arity pin, and it is not theoretical: a two-value array against the foreign key
    // statement's three placeholders is what sqld answers "Arguments do not match SQL
    // parameters: value for parameter 3 not found" to. Measured against a live server, and
    // invisible to this fake, which dispatches on statement text and never counted binds.
    objects = await connectedWithObjects();

    await objects.describeObjects([], "table", 4);

    const sent = server.statements();
    expect(sent).toHaveLength(5);
    for (const call of sent) {
      const placeholders = (call.sql.match(/\?/g) ?? []).length;
      expect(call.args).toHaveLength(placeholders);
    }
    // The schema, the bound `limit + 1`, and one schema per pragma the statement joins.
    // Hrana encodes an integer as a decimal STRING on the wire, which is why the 5 comes
    // back quoted here and never in a provider assertion.
    expect(sent.map((call) => call.args)).toEqual([
      ["main", "5"],
      ["main", "5", "main"],
      ["main", "5", "main"],
      ["main", "5", "main", "main"],
      ["main", "5", "main", "main"],
    ]);
  });

  test("a view is described from the same statements a table is", async () => {
    objects = await connectedWithObjects();

    const batch = await objects.describeObjects([], "view");

    expect(batch.details.map((detail) => detail.path)).toEqual([["order_summary"]]);
    expect(batch.details[0]!.columns.map((column) => column.name)).toEqual(["name", "total"]);
    expect(batch.details[0]!.indexes).toEqual([]);
    expect(batch.details[0]!.foreignKeys).toEqual([]);
  });

  test("an index and a trigger answer an empty batch without touching the network", async () => {
    objects = await connectedWithObjects();

    await expect(objects.describeObjects([], "index")).resolves.toEqual({ details: [] });
    await expect(objects.describeObjects([], "trigger")).resolves.toEqual({ details: [] });

    // Not "no rows came back": nothing was sent. Neither kind has columns on this engine -
    // `pragma_table_xinfo` answers zero rows for either name - and that is a fact about the
    // KIND, answered from the declaration.
    expect(server.received).toEqual([]);
    // The control: a kind that DOES have columns still reaches the server.
    await objects.describeObjects([], "view");
    expect(server.received.length).toBeGreaterThan(0);
  });

  test("an undeclared kind raises, naming the engine and the kind", async () => {
    objects = await connectedWithObjects();

    await expect(objects.describeObjects([], "sequence")).rejects.toThrow(
      /an object kind the engine's object model does not state, so the call was not made/,
    );
  });

  test("a container path of the wrong shape raises through the declaration, not a literal depth", async () => {
    objects = await connectedWithObjects();

    await expect(objects.describeObjects(["main"], "table")).rejects.toThrow(
      /a container path whose levels the engine's object model does not state, so the call was not made/,
    );
  });

  test("a limit that is not a positive whole number raises rather than clamping", async () => {
    objects = await connectedWithObjects();

    for (const limit of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      await expect(objects.describeObjects([], "table", limit)).rejects.toThrow(
        /A libSQL bulk column read limit must be a positive whole number/,
      );
    }
    // Nothing was sent for any of them: the guard is before the batch.
    expect(server.received).toEqual([]);
  });

  test("a bound that bites reports the caller's own limit, and one that does not never reports", async () => {
    objects = await connectedWithObjects();

    const bounded = await objects.describeObjects([], "table", 3);
    expect(bounded.details.map((detail) => detail.path)).toEqual([["archive"], ["badges"], ["customers"]]);
    expect(bounded.truncated?.limit).toBe(3);
    expect(bounded.truncated?.reason.length).toBeGreaterThan(0);
    // The bound cuts OBJECTS and never columns: every detail it kept is complete.
    expect(bounded.details[2]!.columns.map((column) => column.name)).toEqual(["id", "name", "country"]);

    // Exactly as many as the folder holds. `limit + 1` is what the statement carries, so a
    // saturated read is told from an exact one with no second count.
    const exact = await objects.describeObjects([], "table", EXPECTED_COUNTS.table);
    expect(exact.details).toHaveLength(EXPECTED_COUNTS.table);
    expect(exact.truncated).toBeUndefined();

    const unbounded = await objects.describeObjects([], "table");
    expect(unbounded.details).toHaveLength(EXPECTED_COUNTS.table);
    expect(unbounded.truncated).toBeUndefined();
  });

  test("the engine cuts under BINARY and the answer is sorted by path, and those are two different orders", async () => {
    // The one probe that separates the two, and it is a real disagreement rather than a
    // contrived one - see TABLE_LIST_WITH_EXOTIC for the live measurement behind the
    // fixture's order.
    objects = await connectedWithObjects({ tableList: TABLE_LIST_WITH_EXOTIC, sqliteSchema: SQLITE_SCHEMA_ROWS });

    const batch = await objects.describeObjects([], "table");

    // Last two by path, in UTF-16 order: the emoji before U+E000.
    expect(batch.details.map((detail) => detail.path).slice(-2)).toEqual([["\u{1F600}"], ["\uE000"]]);
    // And the cut keeps the engine's last, which is the other one: a limit of 11 over the
    // twelve the catalog now holds drops the emoji, not U+E000.
    const bounded = await objects.describeObjects([], "table", 11);
    expect(bounded.details.map((detail) => detail.path)).toContainEqual(["\uE000"]);
    expect(bounded.details.map((detail) => detail.path)).not.toContainEqual(["\u{1F600}"]);
    expect(bounded.truncated?.limit).toBe(11);
  });

  test("a generated column survives the bulk read, as it does the single one", async () => {
    objects = await connectedWithObjects();

    const batch = await objects.describeObjects([], "table");
    const orders = batch.details.find((detail) => detail.path[0] === "orders")!;

    // `pragma_table_xinfo` and not `pragma_table_info`, which DROPS a generated column.
    // `readSchema()` still reads `table_info` and still loses it: the bulk read inherits the
    // object model's catalog and not the flat surface's.
    expect(orders.columns.map((column) => column.name)).toContain("tax");
  });

  test("an expression index publishes no fabricated column name, and an implicit one is not published at all", async () => {
    objects = await connectedWithObjects();

    const batch = await objects.describeObjects([], "table");
    const byName = new Map(batch.details.map((detail) => [detail.path[0], detail]));

    expect(byName.get("orders")!.indexes).toEqual([
      { name: "idx_orders_customer", columns: ["customer_id"], unique: false },
      // `idx_orders_placed` keys `date(placed_at)`, whose `index_info` row carries a null
      // name. The index still appears, with an empty column list.
      { name: "idx_orders_placed", columns: [], unique: false },
    ]);
    // `regions` is WITHOUT ROWID with a composite primary key, so the engine made
    // `sqlite_autoindex_regions_1`, which the same `sqlite_` predicate removes here as in
    // the Indexes folder.
    expect(byName.get("regions")!.indexes).toEqual([]);
  });

  test("a foreign key resolves its parent's key, and a parent with none carries no column", async () => {
    objects = await connectedWithObjects();

    const batch = await objects.describeObjects([], "table");
    const byName = new Map(batch.details.map((detail) => [detail.path[0], detail]));

    // `REFERENCES customers`, no column list: the correlated subquery answers the parent's
    // primary key.
    expect(byName.get("orders")!.foreignKeys).toEqual([
      { columnName: "customer_id", referencedTable: "customers", referencedColumn: "id" },
    ]);
    // `REFERENCES orders(id)`, which names its column, so nothing had to be resolved.
    expect(byName.get("shipments")!.foreignKeys).toEqual([
      { columnName: "order_id", referencedTable: "orders", referencedColumn: "id" },
    ]);
    // `REFERENCES legacy`, whose parent declares no primary key at all. There is nothing to
    // name and the field is empty rather than invented.
    expect(byName.get("legacy_ref")!.foreignKeys).toEqual([
      { columnName: "note", referencedTable: "legacy", referencedColumn: "" },
    ]);
  });

  test("a statement the server refused raises with the server's own sentence", async () => {
    objects = await connectedWithObjects();
    server.answer = (sql) =>
      /JOIN pragma_index_info/.test(sql)
        ? failure("no such table: pragma_index_info", "SQLITE_UNKNOWN")
        : objectServer()(sql, []);

    // One statement of the batch failing is the whole read failing: a batch whose index
    // columns are missing would otherwise answer every index with no columns, which reads
    // as a fact about the tables.
    await expect(objects.describeObjects([], "table")).rejects.toThrow(/no such table: pragma_index_info/);
  });
});

describe("countLibSQLObjects through the transport seam", () => {
  /**
   * The Hrana transport wraps EVERY failure in an Error before it leaves the file, so the
   * non-Error arm of the refusal message is not reachable through it. It is reachable
   * through the seam, which is the point of the seam: `LibSQLTransport` has a documented
   * second implementation in mind (WebSocket, the embedded engine, `@libsql/client`), and
   * a folder that reported `undefined` as the reason it has no number would be worse than
   * the sentence itself.
   */
  const reader = (thrown: unknown): LibSQLObjectReader => ({
    transport: {
      kind: "hrana-http",
      execute: () => Promise.reject(thrown),
      executeBatch: () => Promise.resolve([]),
      serverVersion: () => Promise.resolve(null),
      close: () => {},
    },
    signal: AbortSignal.timeout(10_000),
    mapError: (error: unknown) => (error instanceof Error ? error : new Error(String(error))),
  });

  test("a transport that throws something that is not an Error still names a reason", async () => {
    const counts = await countLibSQLObjects(reader("a transport that threw a string"));

    expect(counts.table).toEqual({ unavailable: "a transport that threw a string" });
    // The control: an Error's own sentence is carried verbatim rather than stringified,
    // which is what `String(new Error("x"))` would turn into "Error: x".
    const fromError = await countLibSQLObjects(reader(new Error("no such table: pragma_table_list")));
    expect(fromError.table).toEqual({ unavailable: "no such table: pragma_table_list" });
  });
});

describe("comparePaths (libsql)", () => {
  // Exported and unit-tested directly, because the two cases that separate this from
  // `JSON.stringify` cannot arise inside ONE kind on an engine whose paths of a kind
  // are all the same length. Standing ruling 5h: written the settled way, and NOT
  // hoisted here - Task 28 replaces the copies with one definition.
  test("orders by segments, so a prefix sorts above what nests under it", () => {
    expect(comparePaths(["orders"], ["orders", "orders_stamp"])).toBeLessThan(0);
    expect(comparePaths(["orders", "orders_stamp"], ["orders"])).toBeGreaterThan(0);
    expect(comparePaths(["orders"], ["orders"])).toBe(0);
  });

  test("orders by code point, so an escaped name is not reordered by its escape", () => {
    expect(comparePaths(['a"b'], ["a\\b"])).toBeLessThan(0);
    expect(comparePaths(["a", "z"], ["b", "a"])).toBeLessThan(0);
  });
});

describe("LibSQLProvider column defaults (#1029)", () => {
  const DEFAULTS_CATALOG: Catalog = {
    tableList: [...TABLE_LIST_ROWS, { schema: "main", name: "column_defaults", type: "table" }],
    sqliteSchema: [...SQLITE_SCHEMA_ROWS, { type: "table", name: "column_defaults", tbl_name: "column_defaults" }],
  };

  const EXPECTED: Record<string, { defaultValue?: string; defaultExpression?: string }> = {
    id: {},
    def_null_string: { defaultValue: "NULL", defaultExpression: "'NULL'" },
    def_text: { defaultValue: "abc", defaultExpression: "'abc'" },
    def_empty: { defaultValue: "", defaultExpression: "''" },
    def_quote: { defaultValue: "it's", defaultExpression: "'it''s'" },
    def_backslash: { defaultValue: "a\\b", defaultExpression: "'a\\b'" },
    def_number: { defaultValue: "42", defaultExpression: "42" },
    def_expression: { defaultValue: "CURRENT_TIMESTAMP", defaultExpression: "CURRENT_TIMESTAMP" },
  };

  const defaultsOf = (columns: readonly { name: string; defaultValue?: string; defaultExpression?: string }[]) =>
    Object.fromEntries(
      columns.map((column) => [
        column.name,
        {
          ...(column.defaultValue === undefined ? {} : { defaultValue: column.defaultValue }),
          ...(column.defaultExpression === undefined ? {} : { defaultExpression: column.defaultExpression }),
        },
      ]),
    );

  let objects: Surface;

  test("a string default is reported as its value, with the catalog text kept alongside", async () => {
    objects = await connectedWithObjects(DEFAULTS_CATALOG);

    const single = await objects.describeObject(["column_defaults"], "table");
    expect(defaultsOf(single.columns)).toEqual(EXPECTED);

    // The bulk read goes through the same mapper; asserting it too is what catches a fix
    // applied to one read and not the other, the mistake #795 had to correct.
    const batch = await objects.describeObjects([], "table");
    const bulk = batch.details.find((detail) => detail.path[0] === "column_defaults")!;
    expect(defaultsOf(bulk.columns)).toEqual(EXPECTED);
  });
});

// ============================================================================
// The agent read-only profile
// ============================================================================
