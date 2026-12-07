/**
 * SQLite's object surface through the record Studio's host serves: the tree's count, list, describe and bulk describe,
 * the Source tab, and the column defaults, against a real in-memory database built from the object fixture below.
 *
 * Ported by title from the "object surface", "object source", "bulk column read", "comparePaths" and "column defaults"
 * describes of Studio's legacy suite (tests/integration/db/sqlite-provider.test.ts at the parent of the move). The legacy
 * provider was called as a class; here each read is a call of the served record, through the adapter `surfaceOf` names
 * the legacy methods for, so each case reads as it did. A guard Studio's host now makes before any call (a container
 * path of another shape, a kind the model does not state) is held here in the host's words, which the served record
 * answers before the package is called. A case that held a declaration read through `getCapabilities()` is held by the
 * manifest's test instead, and the case table in the lane's ledger names each.
 *
 * Every assertion runs against the engine; the cases a real catalog cannot produce (a refused catalog read, a NULL
 * definition, a row naming a prototype member) swap the in-process session's database for one that intercepts a named
 * statement, and everything not matched still reaches the engine, so each keeps a live control beside the intercepted
 * read.
 */
import { afterEach, describe, expect, test } from "bun:test";
import type {
  KindCount,
  ObjectDetail,
  ObjectDetailBatch,
  ObjectSourceDocument,
  ObjectSourcePart,
} from "@libredb/provider-sdk/calls";
import { comparePaths } from "@libredb/provider-sdk/objects";
import manifest from "../../libredb-provider.json" with { type: "json" };
import type { SQLiteDatabase, SQLiteStatement } from "../../src/driver";
import type { SQLiteSession } from "../../src/provider";
import { callContext, openedWithSession, query, refusalOf, rejection } from "../helpers/served";

/**
 * One instance of every declared kind, plus every case the reads have to survive: the statements of Studio's
 * docker/sqlite-init/01-object-fixture.sql at the parent of the move, which that file's comments explain one by one.
 * The FTS5 table contributes one `virtual` and five `shadow` rows of `PRAGMA table_list`; `audit_log` is both a table
 * and a trigger; the `temp` and `attached` objects shadow names in `main`. `orders` is written over several lines on
 * purpose: `sqlite_schema.sql` keeps the author's newlines, which is what `origin: "stored"` means.
 */
const MAIN_STATEMENTS: readonly string[] = [
  "CREATE TABLE customers (id INTEGER PRIMARY KEY, email TEXT UNIQUE NOT NULL)",
  [
    "CREATE TABLE orders (",
    "     id INTEGER PRIMARY KEY,",
    "     customer_id INTEGER REFERENCES customers,",
    "     customer_email TEXT REFERENCES customers(email),",
    "     total INTEGER NOT NULL DEFAULT 0,",
    "     total_with_tax INTEGER GENERATED ALWAYS AS (total * 2) VIRTUAL",
    "   )",
  ].join("\n"),
  "CREATE TABLE archive (region TEXT, year INTEGER, PRIMARY KEY (region, year)) WITHOUT ROWID",
  "CREATE TABLE audit_log (id INTEGER PRIMARY KEY AUTOINCREMENT, note TEXT)",
  "INSERT INTO audit_log (note) VALUES ('seed')",
  "CREATE TABLE sqliteXledger (id INTEGER PRIMARY KEY)",
  "CREATE VIRTUAL TABLE notes USING fts5(body)",
  "CREATE VIEW order_summary AS SELECT id, total FROM orders",
  "CREATE INDEX idx_orders_customer ON orders(customer_id)",
  "CREATE INDEX idx_orders_doubled ON orders(total * 2)",
  "CREATE TRIGGER orders_stamp AFTER INSERT ON orders BEGIN UPDATE orders SET total = total; END",
  "CREATE TRIGGER order_summary_guard INSTEAD OF INSERT ON order_summary BEGIN SELECT 1; END",
  "CREATE TRIGGER audit_log AFTER INSERT ON audit_log BEGIN SELECT 1; END",
];

const SHADOWING_STATEMENTS: readonly string[] = [
  "CREATE TEMP TABLE orders (id INTEGER)",
  "CREATE TEMP VIEW order_summary AS SELECT 1 AS x",
  "CREATE TEMP TRIGGER orders_stamp_temp AFTER INSERT ON orders BEGIN SELECT 1; END",
  "CREATE INDEX temp.idx_orders_customer_temp ON orders(id)",
  "ATTACH DATABASE ':memory:' AS attached",
  "CREATE TABLE attached.orders (id INTEGER)",
  "CREATE VIEW attached.order_summary AS SELECT 1 AS x",
  "CREATE INDEX attached.idx_orders_customer_attached ON orders(id)",
  "CREATE TRIGGER attached.orders_stamp_attached AFTER INSERT ON orders BEGIN SELECT 1; END",
];

/** The fixture statement that created one object, keyed `"<kind>/<name>"`, or a throw naming a key that matched none. */
function definitionFor(key: string): string {
  const [kind, name] = key.split("/");
  const keyword = kind === "table" ? "(?:VIRTUAL TABLE|TABLE)" : kind?.toUpperCase();
  const pattern = new RegExp(`^CREATE ${keyword} ${name}\\b`);
  const matched = MAIN_STATEMENTS.filter((statement) => pattern.test(statement));
  if (matched.length !== 1 || matched[0] === undefined) {
    throw new Error(`${key} matched ${matched.length} statements of the fixture, expected exactly 1`);
  }
  return matched[0];
}

/** What `sqlite_schema.sql` holds for every object of every source-bearing kind. */
const EXPECTED_DEFINITIONS: Readonly<Record<string, string>> = Object.fromEntries(
  [
    "table/customers",
    "table/orders",
    "table/archive",
    "table/audit_log",
    "table/sqliteXledger",
    "table/notes",
    "view/order_summary",
    "index/idx_orders_customer",
    "index/idx_orders_doubled",
    "trigger/orders_stamp",
    "trigger/order_summary_guard",
    "trigger/audit_log",
  ].map((key) => [key, definitionFor(key)]),
);

/** Every kind, and how many of it `main` holds, counted by hand off the statements. */
const EXPECTED_COUNTS = { table: 6, view: 1, index: 2, trigger: 3 } as const;

/** The kinds the manifest's object model states. */
const DECLARED_KINDS = (manifest.engines[0]?.objects.objectKinds ?? []).map((kind) => kind.id);

/** The served record's object calls, under the legacy provider's method names, and the session behind them. */
interface Surface {
  countObjects(container: readonly string[]): Promise<Record<string, KindCount>>;
  listObjects(container: readonly string[], kind: string): Promise<{ path: string[]; name: string; kind: string }[]>;
  describeObject(path: readonly string[], kind: string): Promise<ObjectDetail>;
  describeObjects(container: readonly string[], kind: string, limit?: number): Promise<ObjectDetailBatch>;
  readObjectSource(path: readonly string[], kind: string): Promise<ObjectSourceDocument>;
  query(statement: string): Promise<Record<string, unknown>[]>;
  readonly session: SQLiteSession;
  close(): Promise<void>;
}

const open: Surface[] = [];

afterEach(async () => {
  for (const surface of open.splice(0)) await surface.close();
});

/** A served in-memory session, with `statements` run on it, under the legacy method names. */
async function connected(statements: readonly string[] = []): Promise<Surface> {
  const { provider, handle, session } = await openedWithSession(":memory:");
  const tree = provider.objects?.tree;
  const source = provider.objects?.source;
  if (tree === undefined || source === undefined) throw new Error("the record serves no tree or source");
  for (const statement of statements) await query(provider, handle, statement);
  const surface: Surface = {
    countObjects: async (container) =>
      ((await tree(handle, { action: "count", container }, callContext())) as { counts: Record<string, KindCount> })
        .counts,
    listObjects: async (container, kind) =>
      (
        (await tree(handle, { action: "list", container, kind }, callContext())) as {
          objects: { path: string[]; name: string; kind: string }[];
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
    query: async (statement) => (await query(provider, handle, statement)).rows,
    session,
    close: () => provider.close(handle, callContext()),
  };
  open.push(surface);
  return surface;
}

/** A served session holding the whole fixture, the shadowing objects included. */
function connectedWithObjects(): Promise<Surface> {
  return connected([...MAIN_STATEMENTS, ...SHADOWING_STATEMENTS]);
}

/**
 * Swaps the in-process session's database for one that answers each statement containing `match` through `intercept`,
 * and records every statement prepared from here on; everything not matched still reaches the real database.
 */
function interceptReads(
  surface: Surface,
  match: string | null,
  intercept: (sql: string) => SQLiteStatement = () => {
    throw new Error("no interception");
  },
): string[] {
  const real = surface.session.db;
  if (real === null) throw new Error("the session holds no in-process database");
  const prepared: string[] = [];
  const wrapped: SQLiteDatabase = {
    exec: (sql) => real.exec(sql),
    close: () => real.close(),
    get inTransaction() {
      return real.inTransaction;
    },
    prepare: (sql) => {
      prepared.push(sql);
      return match !== null && sql.includes(match) ? intercept(sql) : real.prepare(sql);
    },
  };
  surface.session.db = wrapped;
  return prepared;
}

/** A statement stand-in that answers `rows`, recording the parameters each read was bound with into `params`. */
function answering(rows: readonly unknown[], params: unknown[][] = []): SQLiteStatement {
  return {
    all: (...bound) => {
      params.push(bound);
      return [...rows];
    },
    values: () => [],
    get: (...bound) => {
      params.push(bound);
      return rows[0] ?? null;
    },
    run: () => ({ changes: 0 }),
    declaredColumns: () => [],
    returnsRows: () => true,
  };
}

function isSourcePartUnavailable(
  part: ObjectSourcePart | undefined,
): part is Extract<ObjectSourcePart, { unavailable: string }> {
  return part !== undefined && "unavailable" in part;
}

function isCountUnavailable(count: KindCount | undefined): count is { readonly unavailable: string } {
  return count !== undefined && "unavailable" in count;
}

/** The text of a readable part, or a throw naming the refusal it was. */
function textOf(part: ObjectSourcePart | undefined): string {
  if (part === undefined || isSourcePartUnavailable(part))
    throw new Error(`expected a readable part, got ${JSON.stringify(part)}`);
  return part.text;
}

describe("SQLite object surface (#789)", () => {
  test("a shadow table is not an object, and a virtual table is", async () => {
    const objects = await connectedWithObjects();
    const naive = await objects.query("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name");
    // The control: the naive scan really does see the shadow tables.
    expect(naive.map((row) => row.name)).toContain("notes_data");
    expect(naive).toHaveLength(12);
    const listed = (await objects.listObjects([], "table")).map((object) => object.name);
    expect(listed).toEqual(["archive", "audit_log", "customers", "notes", "orders", "sqliteXledger"]);
  });

  test("every value PRAGMA table_list can answer has a rule, checked against the engine", async () => {
    const objects = await connectedWithObjects();
    const answered = (await objects.query("SELECT DISTINCT type FROM pragma_table_list ORDER BY type")).map(
      (row) => row.type,
    );
    // The fixture holds all four, so the guard is not run against data that never holds the case it exists for.
    expect(answered).toEqual(["shadow", "table", "view", "virtual"]);
  });

  test("the names SQLite reserves for itself are not objects", async () => {
    const objects = await connectedWithObjects();
    const raw = (await objects.query("SELECT name FROM pragma_table_list WHERE schema = 'main'")).map(
      (row) => row.name,
    );
    expect(raw).toContain("sqlite_schema");
    expect(raw).toContain("sqlite_sequence");
    const rawIndexes = (await objects.query("SELECT name FROM sqlite_schema WHERE type = 'index'")).map(
      (row) => row.name,
    );
    expect(rawIndexes).toContain("sqlite_autoindex_customers_1");
    const tables = (await objects.listObjects([], "table")).map((object) => object.name);
    expect(tables).not.toContain("sqlite_schema");
    expect(tables).not.toContain("sqlite_sequence");
    // `_` is LIKE's wildcard, so an unescaped `LIKE 'sqlite_%'` would drop this user table too.
    expect(tables).toContain("sqliteXledger");
    expect((await objects.listObjects([], "index")).map((object) => object.name)).toEqual([
      "idx_orders_customer",
      "idx_orders_doubled",
    ]);
  });

  test("temp and attached objects are not in this file, so they are not in the tree", async () => {
    const objects = await connectedWithObjects();
    const everywhere = await objects.query("SELECT schema, name FROM pragma_table_list WHERE name = 'orders'");
    expect(everywhere.map((row) => row.schema).sort()).toEqual(["attached", "main", "temp"]);
    expect(await objects.countObjects([])).toEqual({
      table: { count: EXPECTED_COUNTS.table },
      view: { count: EXPECTED_COUNTS.view },
      index: { count: EXPECTED_COUNTS.index },
      trigger: { count: EXPECTED_COUNTS.trigger },
    });
    for (const kind of DECLARED_KINDS) {
      const paths = (await objects.listObjects([], kind)).map((object) => object.path.join("/"));
      expect(new Set(paths).size).toBe(paths.length);
    }
    expect((await objects.listObjects([], "index")).map((o) => o.name)).not.toContain("idx_orders_customer_temp");
    expect((await objects.listObjects([], "trigger")).map((o) => o.name)).not.toContain("orders_stamp_attached");
  });

  test("the listing contains exactly what the count counted, for every declared kind", async () => {
    const objects = await connectedWithObjects();
    const counts = await objects.countObjects([]);
    for (const kind of DECLARED_KINDS) {
      const count = counts[kind];
      if (count === undefined || isCountUnavailable(count)) throw new Error(`no count for ${kind}`);
      expect({ kind, n: (await objects.listObjects([], kind)).length }).toEqual({ kind, n: count.count });
    }
  });

  test("a trigger nests under the object it fires on, view or table", async () => {
    const objects = await connectedWithObjects();
    const triggers = await objects.listObjects([], "trigger");
    expect(triggers.map((trigger) => trigger.path)).toEqual([
      ["audit_log", "audit_log"],
      ["order_summary", "order_summary_guard"],
      ["orders", "orders_stamp"],
    ]);
    expect(triggers.every((trigger) => trigger.kind === "trigger")).toBe(true);
  });

  test("a listing is sorted by path, and by segments rather than by one joined string", async () => {
    const objects = await connectedWithObjects();
    // Neither catalog answers in name order: `PRAGMA table_list` walks its own hash.
    const raw = (
      await objects.query(
        "SELECT name FROM pragma_table_list WHERE schema = 'main' AND type IN ('table','virtual') AND name NOT LIKE 'sqlite@_%' ESCAPE '@'",
      )
    ).map((row) => row.name);
    expect(raw).not.toEqual([...raw].sort());
    expect((await objects.listObjects([], "table")).map((table) => table.name)).toEqual([
      "archive",
      "audit_log",
      "customers",
      "notes",
      "orders",
      "sqliteXledger",
    ]);
  });

  // A one-argument `pragma_table_info('orders')` answers about the TEMP table; the schema-bound read about the file.
  test("describes a table from `main` even when temp holds a different table of that name", async () => {
    const objects = await connectedWithObjects();
    expect((await objects.query("SELECT name FROM pragma_table_info('orders')")).map((row) => row.name)).toEqual([
      "id",
    ]);
    expect((await objects.describeObject(["orders"], "table")).columns).toHaveLength(5);
  });

  test("describes a view, which has columns and neither indexes nor foreign keys", async () => {
    const objects = await connectedWithObjects();
    const view = await objects.describeObject(["order_summary"], "view");
    expect(view.columns.map((column) => column.name)).toEqual(["id", "total"]);
    expect(view.indexes).toEqual([]);
    expect(view.foreignKeys).toEqual([]);
  });

  test("a virtual table describes its declared columns and not the module's own", async () => {
    const objects = await connectedWithObjects();
    const raw = await objects.query("SELECT name, hidden FROM pragma_table_xinfo('notes', 'main')");
    expect(raw.map((row) => row.name)).toEqual(["body", "notes", "rank"]);
    expect((await objects.describeObject(["notes"], "table")).columns.map((column) => column.name)).toEqual(["body"]);
  });

  test("a composite index lists every key column in order, on the single and the bulk read", async () => {
    const objects = await connectedWithObjects();
    await objects.query("CREATE INDEX main.idx_orders_pair ON orders(customer_id, total)");
    const single = (await objects.describeObject(["orders"], "table")).indexes;
    if (!Array.isArray(single)) throw new Error("the single read answered no indexes");
    const bulk = (await objects.describeObjects([], "table")).details.find((detail) => detail.path[0] === "orders");
    expect(single.find((index) => index.name === "idx_orders_pair")).toEqual({
      name: "idx_orders_pair",
      columns: ["customer_id", "total"],
      unique: false,
    });
    expect(bulk?.indexes).toEqual(single);
  });

  test("a table's indexes exclude the implicit ones, and an expression key has no column name", async () => {
    const objects = await connectedWithObjects();
    expect((await objects.describeObject(["orders"], "table")).indexes).toEqual([
      { name: "idx_orders_customer", columns: ["customer_id"], unique: false },
      { name: "idx_orders_doubled", columns: [], unique: false },
    ]);
    expect(await objects.query("SELECT name FROM pragma_index_info('idx_orders_doubled', 'main')")).toEqual([
      { name: null },
    ]);
    expect((await objects.describeObject(["customers"], "table")).indexes).toEqual([]);
    expect(await objects.query("SELECT name FROM pragma_index_list('customers', 'main')")).toEqual([
      { name: "sqlite_autoindex_customers_1" },
    ]);
  });

  test("a foreign key that names no column resolves to the parent's primary key", async () => {
    const objects = await connectedWithObjects();
    expect(
      await objects.query("SELECT \"from\", \"to\" FROM pragma_foreign_key_list('orders', 'main')"),
    ).toContainEqual({
      from: "customer_id",
      to: null,
    });
    expect((await objects.describeObject(["orders"], "table")).foreignKeys).toEqual([
      { columnName: "customer_email", referencedTable: "customers", referencedColumn: "email" },
      { columnName: "customer_id", referencedTable: "customers", referencedColumn: "id" },
    ]);
  });

  test("a foreign key whose parent has no primary key carries no referenced column", async () => {
    const objects = await connected([
      "CREATE TABLE no_pk (x INTEGER, y INTEGER)",
      "CREATE TABLE broken_ref (a INTEGER REFERENCES no_pk)",
    ]);
    expect((await objects.describeObject(["broken_ref"], "table")).foreignKeys).toEqual([
      { columnName: "a", referencedTable: "no_pk", referencedColumn: "" },
    ]);
  });

  test("a composite foreign key describes as one row per column pair, in key order", async () => {
    // Studio's inspect_schema answers a composite key as the rows the describe hands it, so the pairs are SQLite's to
    // answer: `pragma_foreign_key_list` gives one row per column of the constraint.
    const objects = await connected([
      "CREATE TABLE orders (id INTEGER, rev INTEGER, PRIMARY KEY (id, rev))",
      "CREATE TABLE line_items (id INTEGER PRIMARY KEY, order_id INTEGER, order_rev INTEGER, FOREIGN KEY (order_id, order_rev) REFERENCES orders (id, rev))",
    ]);
    expect((await objects.describeObject(["line_items"], "table")).foreignKeys).toEqual([
      { columnName: "order_id", referencedTable: "orders", referencedColumn: "id" },
      { columnName: "order_rev", referencedTable: "orders", referencedColumn: "rev" },
    ]);
  });

  test("an index and a trigger describe as three empty arrays, without a round trip", async () => {
    const objects = await connectedWithObjects();
    for (const name of ["idx_orders_customer", "orders_stamp"]) {
      expect(await objects.query(`SELECT name FROM pragma_table_xinfo('${name}', 'main')`)).toEqual([]);
    }
    const prepared = interceptReads(objects, null);
    expect(await objects.describeObject(["idx_orders_customer"], "index")).toEqual({
      path: ["idx_orders_customer"],
      columns: [],
      indexes: [],
      foreignKeys: [],
    });
    expect(await objects.describeObject(["orders", "orders_stamp"], "trigger")).toEqual({
      path: ["orders", "orders_stamp"],
      columns: [],
      indexes: [],
      foreignKeys: [],
    });
    expect(prepared).toEqual([]);
  });

  test("a kind the file holds none of still draws its folder, badged zero", async () => {
    const objects = await connected(["CREATE TABLE only_a_table (id INTEGER PRIMARY KEY)"]);
    const counts = await objects.countObjects([]);
    expect(counts).toEqual({ table: { count: 1 }, view: { count: 0 }, index: { count: 0 }, trigger: { count: 0 } });
    expect(Object.keys(counts).sort()).toEqual([...DECLARED_KINDS].sort());
  });

  test("a kind SQLite does not declare is refused by name, in both methods", async () => {
    const objects = await connectedWithObjects();
    for (const call of [() => objects.listObjects([], "procedure"), () => objects.describeObject(["x"], "sequence")]) {
      expect(refusalOf(await rejection(call())).message).toContain(
        "an object kind the engine's object model does not state, so the call was not made",
      );
    }
  });

  test("a container path of another engine's shape is refused rather than read", async () => {
    const objects = await connectedWithObjects();
    for (const call of [() => objects.countObjects(["main"]), () => objects.listObjects(["main"], "table")]) {
      expect(refusalOf(await rejection(call())).message).toContain(
        "a container path whose levels the engine's object model does not state, so the call was not made",
      );
    }
    expect(refusalOf(await rejection(objects.describeObject(["main", "orders"], "table"))).message).toBe(
      'A SQLite "table" path is [name], received ["main","orders"]',
    );
    expect(refusalOf(await rejection(objects.describeObject(["orders_stamp"], "trigger"))).message).toBe(
      'A SQLite "trigger" path is [table, name], received ["orders_stamp"]',
    );
  });

  // `PRAGMA table_list` arrived in SQLite 3.37, and a build below it refuses the whole statement, so one failure covers
  // all four kinds. A refused read is never 0.
  test("a refused count carries SQLite's own sentence, for every kind at once", async () => {
    const objects = await connectedWithObjects();
    interceptReads(objects, "pragma_table_list", () => {
      throw new Error("no such table: pragma_table_list");
    });
    const counts = await objects.countObjects([]);
    expect(counts).toEqual({
      table: { unavailable: "no such table: pragma_table_list" },
      view: { unavailable: "no such table: pragma_table_list" },
      index: { unavailable: "no such table: pragma_table_list" },
      trigger: { unavailable: "no such table: pragma_table_list" },
    });
  });

  test("a thrown non-Error still reaches the folder as a sentence", async () => {
    const objects = await connectedWithObjects();
    interceptReads(objects, "pragma_table_list", () => {
      throw "a driver that threw a string";
    });
    expect((await objects.countObjects([])).table).toEqual({ unavailable: "a driver that threw a string" });
  });

  // A folder the user opened has to say why it could not be filled, so a listing raises where the count degrades. The
  // legacy error carried the statement in a field of its own; the error record carries the kind and SQLite's sentence.
  test("a refused LISTING raises with SQLite's own sentence, and the kinds read from sqlite_schema still list", async () => {
    const objects = await connectedWithObjects();
    interceptReads(objects, "pragma_table_list", () => {
      throw new Error("no such table: pragma_table_list");
    });
    const refusal = refusalOf(await rejection(objects.listObjects([], "table")));
    expect(refusal.kind).toBe("database");
    expect(refusal.message).toContain("no such table: pragma_table_list");
    // The kinds that read `sqlite_schema` are untouched, which is the control.
    expect(await objects.listObjects([], "index")).toHaveLength(EXPECTED_COUNTS.index);
  });

  // `Object.hasOwn` and not `in`: `"toString" in counts` is true on any object literal.
  test("a catalog row whose kind names a prototype member draws no folder", async () => {
    const objects = await connectedWithObjects();
    interceptReads(objects, "pragma_table_list", () =>
      answering([
        { kind: "table", n: 3 },
        { kind: "toString", n: 9 },
        { kind: "constructor", n: 9 },
        { kind: "__proto__", n: 9 },
      ]),
    );
    const counts = await objects.countObjects([]);
    expect(counts.table).toEqual({ count: 3 });
    expect(Object.keys(counts).sort()).toEqual(["index", "table", "trigger", "view"]);
  });
});

describe("SQLite object source (#789)", () => {
  test("every object of every source-bearing kind reads back the DDL the fixture file wrote", async () => {
    const objects = await connectedWithObjects();
    const sourceKinds = (manifest.engines[0]?.objects.objectKinds ?? []).filter(
      (kind) => (kind as { sourceLanguage?: string }).sourceLanguage !== undefined,
    );
    if (sourceKinds.length === 0) throw new Error("no kind states a source language, so this test reads nothing");
    let read = 0;
    for (const spec of sourceKinds) {
      const listed = await objects.listObjects([], spec.id);
      if (listed.length === 0) throw new Error(`the fixture holds no ${spec.id}, so its source read is unexercised`);
      for (const object of listed) {
        const key = `${spec.id}/${object.name}`;
        if (!Object.hasOwn(EXPECTED_DEFINITIONS, key)) {
          throw new Error(`the fixture holds ${key} and EXPECTED_DEFINITIONS carries no text for it`);
        }
        expect(textOf((await objects.readObjectSource(object.path, spec.id)).parts[0])).toBe(
          EXPECTED_DEFINITIONS[key] as string,
        );
        read += 1;
      }
    }
    expect(read).toBe(Object.keys(EXPECTED_DEFINITIONS).length);
  });

  test("the statement is one text, with the type BOUND and taken from the KIND", async () => {
    const objects = await connectedWithObjects();
    const params: unknown[][] = [];
    const prepared = interceptReads(objects, "FROM sqlite_schema AS s", () =>
      answering([{ sql: "CREATE TABLE x (a)" }], params),
    );
    await objects.readObjectSource(["orders"], "table");
    // The whole statement as a literal, never the package's own constant.
    expect(prepared).toEqual([
      `
      SELECT s.sql AS sql
        FROM sqlite_schema AS s
       WHERE s.type = ?
         AND s.name = ?
    `,
    ]);
    expect(params).toEqual([["table", "orders"]]);
  });

  // `audit_log` is a table AND a trigger, and `sqlite_schema` answers two rows for the name, the table's first.
  test("a trigger sharing a name with a table reads the TRIGGER, not the table", async () => {
    const objects = await connectedWithObjects();
    const trigger = textOf((await objects.readObjectSource(["audit_log", "audit_log"], "trigger")).parts[0]);
    const table = textOf((await objects.readObjectSource(["audit_log"], "table")).parts[0]);
    expect(trigger).toBe(EXPECTED_DEFINITIONS["trigger/audit_log"] as string);
    expect(table).toBe(EXPECTED_DEFINITIONS["table/audit_log"] as string);
  });

  test("an object that is not there RAISES, naming the segment, and never answers a refusal", async () => {
    const objects = await connectedWithObjects();
    expect(refusalOf(await rejection(objects.readObjectSource(["no_such_table"], "table"))).message).toContain(
      "No SQLite table named no_such_table",
    );
    // A name that exists under ANOTHER kind raises too rather than resolving to the row that does exist.
    expect(refusalOf(await rejection(objects.readObjectSource(["orders", "orders"], "trigger"))).message).toContain(
      "No SQLite trigger named orders",
    );
  });

  test("a kind this engine does not declare, and a path of the wrong shape, both raise", async () => {
    const objects = await connectedWithObjects();
    expect(refusalOf(await rejection(objects.readObjectSource(["x"], "procedure"))).message).toContain(
      "an object kind the engine's object model does not state, so the call was not made",
    );
    expect(refusalOf(await rejection(objects.readObjectSource(["orders_stamp"], "trigger"))).message).toBe(
      'A SQLite "trigger" path is [table, name], received ["orders_stamp"]',
    );
  });

  // Unreachable through the tree, whose listing filters out every index SQLite made for itself; driven anyway.
  test("a NULL definition becomes a refusal part rather than an empty text", async () => {
    const objects = await connectedWithObjects();
    interceptReads(objects, "FROM sqlite_schema AS s", () => answering([{ sql: null }]));
    const [part] = (await objects.readObjectSource(["orders"], "table")).parts;
    if (!isSourcePartUnavailable(part)) throw new Error("expected a refusal part");
    expect(part.id).toBe("definition");
    expect(part.unavailable).toContain("sqlite_schema.sql is NULL");
    expect(part.unavailable).toContain("an index it created for itself");
  });

  test("a whitespace-only definition is refused too, and is NOT reported as the engine's NULL", async () => {
    const objects = await connectedWithObjects();
    interceptReads(objects, "FROM sqlite_schema AS s", () => answering([{ sql: "   \n  " }]));
    const [part] = (await objects.readObjectSource(["orders"], "table")).parts;
    if (!isSourcePartUnavailable(part)) throw new Error("expected a refusal part");
    expect(part.unavailable).toContain("no non-whitespace character");
    expect(part.unavailable).not.toContain("an index it created for itself");
    expect(part.unavailable).not.toContain("is NULL");
  });

  test("a reply carrying no sql column at all becomes a refusal that names the READ, not the object", async () => {
    const objects = await connectedWithObjects();
    interceptReads(objects, "FROM sqlite_schema AS s", () => answering([{}]));
    const [part] = (await objects.readObjectSource(["orders"], "table")).parts;
    if (!isSourcePartUnavailable(part)) throw new Error("expected a refusal part");
    expect(part.unavailable).toContain("no sqlite_schema.sql column at all");
    expect(part.unavailable).not.toContain("an index it created for itself");
  });
});

describe("SQLite bulk column read (#789)", () => {
  test("describes every table in the folder, and each detail is what describeObject answers for the same object", async () => {
    const objects = await connectedWithObjects();
    const batch = await objects.describeObjects([], "table");
    expect(batch.truncated).toBeUndefined();
    expect(batch.details.map((detail) => detail.path)).toEqual([
      ["archive"],
      ["audit_log"],
      ["customers"],
      ["notes"],
      ["orders"],
      ["sqliteXledger"],
    ]);
    for (const detail of batch.details) expect(detail).toEqual(await objects.describeObject(detail.path, "table"));
  });

  test("every described path is one listObjects produced", async () => {
    const objects = await connectedWithObjects();
    const listed = await objects.listObjects([], "table");
    expect((await objects.describeObjects([], "table")).details.map((detail) => detail.path)).toEqual(
      listed.map((object) => object.path),
    );
  });

  test("a view is described from the same statements a table is", async () => {
    const objects = await connectedWithObjects();
    const { details } = await objects.describeObjects([], "view");
    expect(details.map((detail) => [detail.path, detail.columns.map((column) => column.name)])).toEqual([
      [["order_summary"], ["id", "total"]],
    ]);
    expect(details[0]?.indexes).toEqual([]);
    expect(details[0]?.foreignKeys).toEqual([]);
  });

  test("an index and a trigger answer an empty batch with no round trip at all", async () => {
    const objects = await connectedWithObjects();
    const prepared = interceptReads(objects, null);
    expect(await objects.describeObjects([], "index")).toEqual({ details: [] });
    expect(await objects.describeObjects([], "trigger")).toEqual({ details: [] });
    expect(prepared).toEqual([]);
    // The control: a kind that does have columns still reaches the database.
    await objects.describeObjects([], "view");
    expect(prepared.length).toBeGreaterThan(0);
  });

  test("an undeclared kind raises, naming the engine and the kind", async () => {
    const objects = await connectedWithObjects();
    expect(refusalOf(await rejection(objects.describeObjects([], "sequence"))).message).toContain(
      "an object kind the engine's object model does not state, so the call was not made",
    );
  });

  test("a container path of the wrong shape raises through the declaration, not a literal depth", async () => {
    const objects = await connectedWithObjects();
    expect(refusalOf(await rejection(objects.describeObjects(["main"], "table"))).message).toContain(
      "a container path whose levels the engine's object model does not state, so the call was not made",
    );
  });

  test("a limit that is not a positive whole number raises rather than clamping", async () => {
    const objects = await connectedWithObjects();
    for (const limit of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(refusalOf(await rejection(objects.describeObjects([], "table", limit))).message).toBe(
        `A SQLite bulk column read limit must be a positive whole number, received ${limit}`,
      );
    }
  });

  // `ORDER BY t.name` in the target, under BINARY: without it the bound would keep an arbitrary three of the six.
  test("the bound cuts the engine's own order, and the answer is sorted by path", async () => {
    const objects = await connectedWithObjects();
    const bounded = await objects.describeObjects([], "table", 3);
    expect(bounded.details.map((detail) => detail.path)).toEqual([["archive"], ["audit_log"], ["customers"]]);
    expect(bounded.truncated?.limit).toBe(3);
  });

  // BINARY is UTF-8 byte order, where U+E000 sorts below U+1F600; JavaScript compares UTF-16 code units, where the
  // surrogate 0xD83D sorts below 0xE000. The membership of a cut is the engine's, the order of the answer is ours.
  test("the engine cuts under BINARY and the answer is sorted by path, and those are two different orders", async () => {
    const named = await connected(['CREATE TABLE "\u{1F600}" (x INTEGER)', 'CREATE TABLE "\uE000" (x INTEGER)']);
    const engineOrder = await named.query(
      "SELECT name FROM pragma_table_list WHERE schema = 'main' AND type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY name",
    );
    expect(engineOrder.map((row) => row.name)).toEqual(["\uE000", "\u{1F600}"]);
    expect((await named.describeObjects([], "table")).details.map((detail) => detail.path)).toEqual([
      ["\u{1F600}"],
      ["\uE000"],
    ]);
    const bounded = await named.describeObjects([], "table", 1);
    expect(bounded.details.map((detail) => detail.path)).toEqual([["\uE000"]]);
    expect(bounded.truncated?.limit).toBe(1);
  });

  // Six objects, five statements: the target plus the four detail reads, never one round trip per object.
  test("the round trips are constant in the number of objects", async () => {
    const objects = await connectedWithObjects();
    const prepared = interceptReads(objects, null);
    expect((await objects.describeObjects([], "table")).details).toHaveLength(6);
    expect(prepared).toHaveLength(5);
  });

  test("a generated column survives the bulk read, as it does the single one", async () => {
    const objects = await connectedWithObjects();
    const orders = (await objects.describeObjects([], "table")).details.find((detail) => detail.path[0] === "orders");
    expect(orders?.columns.map((column) => column.name)).toContain("total_with_tax");
  });

  test("an expression index publishes no fabricated column name", async () => {
    const objects = await connectedWithObjects();
    const orders = (await objects.describeObjects([], "table")).details.find((detail) => detail.path[0] === "orders");
    expect(orders?.indexes).toEqual([
      { name: "idx_orders_customer", columns: ["customer_id"], unique: false },
      { name: "idx_orders_doubled", columns: [], unique: false },
    ]);
  });

  test("a foreign key naming no column resolves the parent's primary key", async () => {
    const objects = await connectedWithObjects();
    const orders = (await objects.describeObjects([], "table")).details.find((detail) => detail.path[0] === "orders");
    expect(orders?.foreignKeys).toEqual([
      { columnName: "customer_email", referencedTable: "customers", referencedColumn: "email" },
      { columnName: "customer_id", referencedTable: "customers", referencedColumn: "id" },
    ]);
  });
});

describe("comparePaths", () => {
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

describe("SQLite column defaults (#1029)", () => {
  const DDL = `CREATE TABLE column_defaults (
    id INTEGER PRIMARY KEY,
    def_null_string TEXT DEFAULT 'NULL',
    def_text TEXT DEFAULT 'abc',
    def_empty TEXT DEFAULT '',
    def_quote TEXT DEFAULT 'it''s',
    def_backslash TEXT DEFAULT 'a\\b',
    def_number INTEGER DEFAULT 42,
    def_expression TEXT DEFAULT CURRENT_TIMESTAMP
  )`;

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

  test("a string default is reported as its value, with the catalog text kept alongside", async () => {
    const objects = await connected([DDL]);
    expect(defaultsOf((await objects.describeObject(["column_defaults"], "table")).columns)).toEqual(EXPECTED);
    // The bulk read goes through the same mapper; asserting it too catches a fix applied to one read and not the other.
    const bulk = (await objects.describeObjects([], "table")).details.find(
      (detail) => detail.path[0] === "column_defaults",
    );
    expect(defaultsOf(bulk?.columns ?? [])).toEqual(EXPECTED);
  });
});
