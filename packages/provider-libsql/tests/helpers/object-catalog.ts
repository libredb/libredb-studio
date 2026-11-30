/**
 * The object catalog a fake libSQL server answers the object surface's statements from, ported from Studio's legacy
 * suite (the fixture of tests/integration/db/libsql-provider.test.ts at the parent of the move).
 *
 * The fixture is a CATALOG rather than a set of canned answers, and that is the whole design. Every row was captured on
 * 2026-09-11 from a live `ghcr.io/tursodatabase/libsql-server:v0.24.33` (sqld 0.24.33 `40a151bd`, SQLite 3.45.1) built by
 * the DDL in Studio's `docker/sqlite-init/02-libsql-object-fixture.sql`, in the engine's own order, and the fake server
 * applies only the predicates the statement it receives actually spells. So dropping a predicate from the provider does
 * not fall through to an unmatched regex and a canned row set: it widens the population the way it would against the
 * real server.
 */
import { type Answer, type Cell, int, result, text } from "./hrana-server";

/** One row of `PRAGMA table_list`, verbatim and in the engine's own order. */
export const TABLE_LIST_ROWS: readonly { schema: string; name: string; type: string }[] = [
  { schema: "main", name: "notes_content", type: "shadow" },
  { schema: "main", name: "legacy_ref", type: "table" },
  { schema: "main", name: "legacy", type: "table" },
  { schema: "main", name: "order_summary", type: "view" },
  { schema: "main", name: "sqlite_schema", type: "table" },
  { schema: "main", name: "badges", type: "table" },
  { schema: "main", name: "orders", type: "table" },
  { schema: "main", name: "shipments", type: "table" },
  { schema: "main", name: "regions", type: "table" },
  { schema: "main", name: "notes_config", type: "shadow" },
  { schema: "main", name: "sqlite_sequence", type: "table" },
  { schema: "main", name: "archive", type: "table" },
  { schema: "main", name: "notes_idx", type: "shadow" },
  { schema: "main", name: "customers", type: "table" },
  { schema: "main", name: "sqliteXledger", type: "table" },
  { schema: "main", name: "notes_docsize", type: "shadow" },
  { schema: "main", name: "notes", type: "virtual" },
  { schema: "main", name: "notes_data", type: "shadow" },
  { schema: "temp", name: "sqlite_temp_schema", type: "table" },
];

/**
 * The same catalog with a `temp` VIEW live, which sqld really does accept.
 *
 * `CREATE TEMP VIEW` is refused by sqld's parser and `CREATE VIEW temp.orders` is
 * not, measured. The row is here so the schema restriction can be mutated: without
 * `t.schema = ?` the listing answers `orders` TWICE, two objects with one path,
 * which is the uniqueness the tree addresses rows by.
 */
export const TABLE_LIST_WITH_TEMP: readonly { schema: string; name: string; type: string }[] = [
  ...TABLE_LIST_ROWS,
  { schema: "temp", name: "orders", type: "view" },
];

/**
 * The same catalog plus the two names that separate the ENGINE's order from this process's.
 *
 * Measured on a live sqld 0.24.33: `ORDER BY t.name` answers `U+E000` before `U+1F600`,
 * because SQLite's BINARY collation is the UTF-8 BYTE order (`EE 80 80` below
 * `F0 9F 98 80`), while a JavaScript sort compares UTF-16 code units and puts the surrogate
 * `0xD83D` first. So a bounded read's MEMBERSHIP is the server's and the ORDER of the
 * answer is ours, and neither can be dropped without the other showing it.
 */
export const TABLE_LIST_WITH_EXOTIC: readonly { schema: string; name: string; type: string }[] = [
  ...TABLE_LIST_ROWS,
  { schema: "main", name: "\uE000", type: "table" },
  { schema: "main", name: "\u{1F600}", type: "table" },
];

/**
 * One row of `sqlite_schema`, verbatim and in the engine's own order.
 *
 * RE-CAPTURED 2026-09-13 against a self-hosted sqld 0.24.33 (40a151bd 2025-12-19) started
 * from `docker/sqlite-init/02-libsql-object-fixture.sql`, which is where that DDL lives now:
 * it was a fenced block in Studio's provider doc for libSQL and nowhere else, so nobody could
 * re-run the measurement it stood for (D53, standing ruling 5i). The row ORDER is the
 * earlier capture's and is kept; what the re-capture adds is the `badges` TRIGGER below and
 * the definition text in `SQLITE_SCHEMA_SQL`.
 */
export const SQLITE_SCHEMA_ROWS: readonly { type: string; name: string; tbl_name: string }[] = [
  { type: "table", name: "customers", tbl_name: "customers" },
  { type: "table", name: "sqlite_sequence", tbl_name: "sqlite_sequence" },
  { type: "table", name: "orders", tbl_name: "orders" },
  { type: "table", name: "regions", tbl_name: "regions" },
  { type: "table", name: "archive", tbl_name: "archive" },
  { type: "table", name: "sqliteXledger", tbl_name: "sqliteXledger" },
  { type: "table", name: "notes", tbl_name: "notes" },
  { type: "table", name: "notes_data", tbl_name: "notes_data" },
  { type: "table", name: "notes_idx", tbl_name: "notes_idx" },
  { type: "table", name: "notes_content", tbl_name: "notes_content" },
  { type: "table", name: "notes_docsize", tbl_name: "notes_docsize" },
  { type: "table", name: "notes_config", tbl_name: "notes_config" },
  { type: "view", name: "order_summary", tbl_name: "order_summary" },
  { type: "index", name: "idx_orders_customer", tbl_name: "orders" },
  { type: "index", name: "idx_orders_placed", tbl_name: "orders" },
  { type: "index", name: "idx_customers_name", tbl_name: "customers" },
  { type: "trigger", name: "orders_stamp", tbl_name: "orders" },
  { type: "trigger", name: "order_summary_guard", tbl_name: "order_summary" },
  // A TRIGGER whose name is ALSO a TABLE's, which sqld accepts (measured, and the file
  // engine accepts it too). It is here for the Source read: `SELECT sql FROM sqlite_schema
  // WHERE name = 'badges'` answers TWO rows and the table's comes first, so a read taking
  // its `type` from what the name matched rather than from the KIND hands a reader the
  // table's DDL under a trigger's address. Every other name in this catalog resolves to one
  // row whatever the type filter does.
  { type: "trigger", name: "badges", tbl_name: "badges" },
  { type: "table", name: "legacy", tbl_name: "legacy" },
  { type: "table", name: "legacy_ref", tbl_name: "legacy_ref" },
  { type: "table", name: "shipments", tbl_name: "shipments" },
  { type: "table", name: "badges", tbl_name: "badges" },
  // The implicit index behind `code TEXT UNIQUE` on a ROWID table, and it IS a row of
  // `sqlite_schema` rather than an invisible structure. Measured: a WITHOUT ROWID table
  // (`regions`) produces an autoindex that `pragma_index_list` publishes and
  // `sqlite_schema` does NOT, which is exactly the shape that hid this row from an
  // earlier fixture and made the reserved-name predicate look untestable here.
  { type: "index", name: "sqlite_autoindex_badges_1", tbl_name: "badges" },
];

/**
 * `sqlite_schema.sql` per row, keyed `"<type>/<name>"`, from the SAME live capture (#789).
 *
 * Beside the array rather than on it, so the rows above keep the comments that say what each
 * one is for and this file keeps one row per line. `sqliteSchemaSql()` is the only reader and
 * it THROWS by name for a row this map does not carry, so a row added to the catalog without
 * its definition text fails loudly instead of reading as a definition the server refused.
 *
 * NULL on exactly one entry, `index/sqlite_autoindex_badges_1`. That is the only shape in
 * which this engine answers a row with no definition, and the listings exclude every
 * `sqlite_`-prefixed name, so no path the tree produces can address it: the Source read has
 * no reachable refusal here, which Studio's docs/providers/libsql.md stated as a CANNOT at the parent of the move.
 *
 * Captured 2026-09-13 against a self-hosted sqld 0.24.33 (40a151bd 2025-12-19) started from
 * `docker/sqlite-init/02-libsql-object-fixture.sql`.
 */
const SQLITE_SCHEMA_SQL: Readonly<Record<string, string | null>> = {
  "table/customers":
    "CREATE TABLE customers (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, country TEXT DEFAULT 'TR')",
  "table/sqlite_sequence": "CREATE TABLE sqlite_sequence(name,seq)",
  "table/orders":
    "CREATE TABLE orders (id INTEGER PRIMARY KEY, customer_id INTEGER NOT NULL REFERENCES customers,\n                     total REAL NOT NULL, tax REAL GENERATED ALWAYS AS (total * 0.2) VIRTUAL, placed_at TEXT)",
  "table/regions":
    "CREATE TABLE regions (region TEXT NOT NULL, year INTEGER NOT NULL, revenue REAL,\n                      PRIMARY KEY (region, year)) WITHOUT ROWID",
  "table/archive": "CREATE TABLE archive (id INTEGER PRIMARY KEY, body TEXT) STRICT",
  "table/sqliteXledger": "CREATE TABLE sqliteXledger (id INTEGER PRIMARY KEY, note TEXT)",
  "table/legacy": "CREATE TABLE legacy (note TEXT)",
  "table/legacy_ref": "CREATE TABLE legacy_ref (id INTEGER PRIMARY KEY, note TEXT REFERENCES legacy)",
  "table/shipments":
    "CREATE TABLE shipments (id INTEGER PRIMARY KEY, order_id INTEGER REFERENCES orders(id), carrier TEXT)",
  "table/badges": "CREATE TABLE badges (id INTEGER PRIMARY KEY, code TEXT UNIQUE, label TEXT)",
  "index/sqlite_autoindex_badges_1": null,
  "table/notes": "CREATE VIRTUAL TABLE notes USING fts5(title, body)",
  "table/notes_data": "CREATE TABLE 'notes_data'(id INTEGER PRIMARY KEY, block BLOB)",
  "table/notes_idx": "CREATE TABLE 'notes_idx'(segid, term, pgno, PRIMARY KEY(segid, term)) WITHOUT ROWID",
  "table/notes_content": "CREATE TABLE 'notes_content'(id INTEGER PRIMARY KEY, c0, c1)",
  "table/notes_docsize": "CREATE TABLE 'notes_docsize'(id INTEGER PRIMARY KEY, sz BLOB)",
  "table/notes_config": "CREATE TABLE 'notes_config'(k PRIMARY KEY, v) WITHOUT ROWID",
  "view/order_summary":
    "CREATE VIEW order_summary AS SELECT c.name, o.total FROM orders o JOIN customers c ON c.id = o.customer_id",
  "index/idx_orders_customer": "CREATE INDEX idx_orders_customer ON orders(customer_id)",
  "index/idx_orders_placed": "CREATE INDEX idx_orders_placed ON orders(date(placed_at))",
  "index/idx_customers_name": "CREATE UNIQUE INDEX idx_customers_name ON customers(name)",
  "trigger/orders_stamp":
    "CREATE TRIGGER orders_stamp AFTER INSERT ON orders\n  BEGIN UPDATE orders SET placed_at = datetime('now') WHERE id = NEW.id; END",
  "trigger/order_summary_guard":
    "CREATE TRIGGER order_summary_guard INSTEAD OF INSERT ON order_summary\n  BEGIN SELECT RAISE(ABORT, 'read only'); END",
  "trigger/badges": "CREATE TRIGGER badges AFTER INSERT ON badges BEGIN SELECT 1; END",
};

/** One row's stored definition, or a throw naming the row the capture forgot. */
function sqliteSchemaSql(type: string, name: string): string | null {
  const key = `${type}/${name}`;
  if (!Object.hasOwn(SQLITE_SCHEMA_SQL, key)) {
    throw new Error(`the sqlite_schema capture carries no sql for ${key}`);
  }
  return SQLITE_SCHEMA_SQL[key];
}

/**
 * The same, for a row an assertion expects to HAVE a definition.
 *
 * A NULL reaching a text assertion would be compared against a refusal and could only pass by
 * accident, so it raises naming the row instead. Exactly one row of this capture is NULL and
 * it has its own test.
 */
export function definedSchemaSql(type: string, name: string): string {
  const definition = sqliteSchemaSql(type, name);
  if (definition === null) throw new Error(`${type}/${name} has a NULL definition and cannot be read back as text`);
  return definition;
}

/**
 * `pragma_table_xinfo(name, 'main')` per object, exactly as the engine publishes it:
 * name, declared type, `notnull`, default, `pk` rank and `hidden`.
 *
 * `hidden` is carried rather than pre-applied, because two separate rules read it and both
 * are mutable. `hidden = 1` is a virtual table module's OWN interface columns, which the
 * statement excludes; `hidden = 2` is a VIRTUAL generated column and `hidden = 3` a STORED
 * one, which `pragma_table_info` drops entirely and `pragma_table_xinfo` publishes.
 * Measured: `table_info('orders')` answers four columns where `table_xinfo` answers five.
 */
interface ColumnRow {
  name: string;
  type: string;
  notnull: number;
  dflt: string | null;
  pk: number;
  hidden: number;
}

function column(name: string, type: string, notnull: number, dflt: string | null, pk: number, hidden = 0): ColumnRow {
  return { name, type, notnull, dflt, pk, hidden };
}

const COLUMNS: Readonly<Record<string, ColumnRow[]>> = {
  orders: [
    column("id", "INTEGER", 0, null, 1),
    column("customer_id", "INTEGER", 1, null, 0),
    column("total", "REAL", 1, null, 0),
    // GENERATED ALWAYS AS (total * 0.2) VIRTUAL, so `hidden` is 2.
    column("tax", "REAL", 0, null, 0, 2),
    column("placed_at", "TEXT", 0, null, 0),
  ],
  // PRIMARY KEY (region, year): `pk` is a 1-based RANK, so `= 1` demotes `year`.
  regions: [
    column("region", "TEXT", 1, null, 1),
    column("year", "INTEGER", 1, null, 2),
    column("revenue", "REAL", 0, null, 0),
  ],
  customers: [
    column("id", "INTEGER", 0, null, 1),
    column("name", "TEXT", 1, null, 0),
    column("country", "TEXT", 0, "'TR'", 0),
  ],
  // The FTS5 table. Its declared columns carry the EMPTY STRING as their type, and the
  // module's own interface columns are `notes` and `rank` at `hidden = 1`.
  notes: [
    column("title", "", 0, null, 0),
    column("body", "", 0, null, 0),
    column("notes", "", 0, null, 0, 1),
    column("rank", "", 0, null, 0, 1),
  ],
  order_summary: [column("name", "TEXT", 0, null, 0), column("total", "REAL", 0, null, 0)],
  legacy: [column("note", "TEXT", 0, null, 0)],
  legacy_ref: [column("id", "INTEGER", 0, null, 1), column("note", "TEXT", 0, null, 0)],
  // #1029: one column per shape of catalog default. `dflt_value` is the expression AS
  // WRITTEN, identical to SQLite's `PRAGMA table_info` on every row. Served only through
  // `DEFAULTS_CATALOG`, so no FIXTURE-backed listing or count sees this table.
  column_defaults: [
    column("id", "INTEGER", 0, null, 1),
    column("def_null_string", "TEXT", 0, "'NULL'", 0),
    column("def_text", "TEXT", 0, "'abc'", 0),
    column("def_empty", "TEXT", 0, "''", 0),
    column("def_quote", "TEXT", 0, "'it''s'", 0),
    column("def_backslash", "TEXT", 0, "'a\\b'", 0),
    column("def_number", "INTEGER", 0, "42", 0),
    column("def_expression", "TEXT", 0, "CURRENT_TIMESTAMP", 0),
  ],
  archive: [column("id", "INTEGER", 0, null, 1), column("body", "TEXT", 0, null, 0)],
  sqliteXledger: [column("id", "INTEGER", 0, null, 1), column("note", "TEXT", 0, null, 0)],
  shipments: [
    column("id", "INTEGER", 0, null, 1),
    column("order_id", "INTEGER", 0, null, 0),
    column("carrier", "TEXT", 0, null, 0),
  ],
  // Two names whose UTF-8 byte order is the OPPOSITE of their UTF-16 code-unit order, so
  // the engine's cut and this process's sort can be told apart (#789).
  "\uE000": [column("x", "INTEGER", 0, null, 0)],
  "\u{1F600}": [column("x", "INTEGER", 0, null, 0)],
  badges: [
    column("id", "INTEGER", 0, null, 1),
    column("code", "TEXT", 0, null, 0),
    column("label", "TEXT", 0, null, 0),
  ],
};

/** `pragma_index_list(name, 'main')` per object, including the implicit ones. */
const INDEX_LIST: Readonly<Record<string, [string, number][]>> = {
  orders: [
    ["idx_orders_placed", 0],
    ["idx_orders_customer", 0],
  ],
  customers: [["idx_customers_name", 1]],
  // WITHOUT ROWID with a composite primary key, so the engine made an index nobody
  // declared and nobody can drop. The `sqlite_` predicate is what removes it.
  regions: [["sqlite_autoindex_regions_1", 1]],
  // `code TEXT UNIQUE` on a ROWID table. Same exclusion, and unlike the one above this
  // index is ALSO a row of `sqlite_schema`, so it reaches the Indexes folder too.
  badges: [["sqlite_autoindex_badges_1", 1]],
};

/** `pragma_index_info(name, 'main')`, in `seqno` order. A null name is an EXPRESSION key. */
const INDEX_COLUMNS: Readonly<Record<string, (string | null)[]>> = {
  idx_orders_customer: ["customer_id"],
  // CREATE INDEX idx_orders_placed ON orders(date(placed_at)): `name` is NULL, `cid` is -2.
  idx_orders_placed: [null],
  idx_customers_name: ["name"],
  sqlite_autoindex_regions_1: ["region", "year"],
  sqlite_autoindex_badges_1: ["code"],
};

/** `pragma_foreign_key_list(name, 'main')`. A null `to` means the parent's primary key. */
const FOREIGN_KEYS: Readonly<Record<string, [number, number, string, string, string | null][]>> = {
  // REFERENCES customers, with no column list.
  orders: [[0, 0, "customers", "customer_id", null]],
  // REFERENCES legacy, whose parent declares no primary key at all.
  legacy_ref: [[0, 0, "legacy", "note", null]],
  // REFERENCES orders(id), which NAMES its column - so nothing needs the parent's key.
  shipments: [[0, 0, "orders", "order_id", "id"]],
};

/** Every kind, and how many of it `main` holds. Counted by hand off the fixture DDL. */
export const EXPECTED_COUNTS = { table: 10, view: 1, index: 3, trigger: 3 } as const;

/** True when the statement carries the reserved-name predicate, escaped or not. */
function reservedPredicate(sql: string): "escaped" | "wildcard" | "none" {
  if (/NOT LIKE 'sqlite\\_%' ESCAPE '\\'/.test(sql)) return "escaped";
  if (/NOT LIKE 'sqlite_%'/.test(sql)) return "wildcard";
  return "none";
}

/** The engine's own LIKE, for the one pattern these statements use. */
function keepsName(sql: string, name: string): boolean {
  const predicate = reservedPredicate(sql);
  if (predicate === "none") return true;
  // `_` is LIKE's single-character wildcard, so the UNESCAPED pattern also matches
  // `sqliteXledger`. That is the whole reason ESCAPE is in the statement.
  return predicate === "escaped" ? !name.startsWith("sqlite_") : !/^sqlite.{1}/.test(name);
}

/** The `type IN (...)` or `type = '...'` set the statement actually spells. */
function selectedTypes(sql: string): string[] | null {
  const list = /t\.type IN \(([^)]*)\)/.exec(sql);
  if (list) return [...list[1].matchAll(/'([^']*)'/g)].map((match) => match[1]);
  const single = /t\.type = '([^']*)'/.exec(sql);
  return single ? [single[1]] : null;
}

/**
 * `PRAGMA table_list` as the engine answers it, narrowed by the predicates the
 * statement spells and by nothing else.
 *
 * The schema filter applies only when `t.schema = ?` is present, so a provider that
 * stopped restricting to `main` sees `temp` here exactly as it would see it live.
 */
function tableListRows(sql: string, args: unknown[], rows: typeof TABLE_LIST_ROWS): string[][] {
  const types = selectedTypes(sql);
  const schema = /t\.schema = \?/.test(sql) ? args[0] : null;
  return rows
    .filter((row) => schema === null || row.schema === schema)
    .filter((row) => types === null || types.includes(row.type))
    .filter((row) => keepsName(sql, row.name))
    .map((row) => (/AS kind/.test(sql) ? [row.type === "view" ? "view" : "table"] : [row.name]));
}

/** `sqlite_schema` as the engine answers it, narrowed the same way. */
function sqliteSchemaRows(sql: string, rows: typeof SQLITE_SCHEMA_ROWS): typeof SQLITE_SCHEMA_ROWS {
  const list = /s\.type IN \(([^)]*)\)/.exec(sql);
  const single = /s\.type = '([^']*)'/.exec(sql);
  const types = list ? [...list[1].matchAll(/'([^']*)'/g)].map((match) => match[1]) : single ? [single[1]] : null;
  return rows.filter((row) => types === null || types.includes(row.type)).filter((row) => keepsName(sql, row.name));
}

/** A `{ kind, n }` result built the way the GROUP BY does. */
function groupedCounts(sql: string, args: unknown[], catalog: Catalog): Cell {
  const kinds = [
    ...tableListRows(sql, args, catalog.tableList).map((row) => row[0]),
    ...sqliteSchemaRows(sql, catalog.sqliteSchema).map((row) => row.type),
  ];
  const tally = new Map<string, number>();
  for (const kind of kinds) tally.set(kind, (tally.get(kind) ?? 0) + 1);
  return result(
    [
      ["kind", "TEXT"],
      ["n", null],
    ],
    [...tally].map(([kind, n]) => [text(kind), int(n)]),
  );
}

/** Which rows of a keyed fixture one statement asks for, or none at all. */
function lookup<T>(table: Readonly<Record<string, T[]>>, key: unknown): T[] {
  return table[String(key)] ?? [];
}

/** The two catalogs one object-surface test runs against. */
export interface Catalog {
  tableList: typeof TABLE_LIST_ROWS;
  sqliteSchema: typeof SQLITE_SCHEMA_ROWS;
}

export const FIXTURE: Catalog = { tableList: TABLE_LIST_ROWS, sqliteSchema: SQLITE_SCHEMA_ROWS };

/**
 * Two names in the order SQLite's BINARY collation puts them, which is the UTF-8 BYTE
 * order and NOT JavaScript's UTF-16 code-unit order. Measured on a live sqld 0.24.33.
 */
function byteOrder(left: string, right: string): number {
  return Buffer.compare(Buffer.from(left, "utf8"), Buffer.from(right, "utf8"));
}

/** The name a flat-surface statement embeds as a LITERAL rather than binding. */
function literalArg(sql: string): string | undefined {
  return /pragma_\w+\('([^']*)'\)/.exec(sql)?.[1];
}

/**
 * The parent key column an unnamed foreign key resolves to, as the correlated subquery in
 * `OBJECT_FOREIGN_KEYS_SQL` resolves it: the parent's key column whose 1-based `pk` rank is
 * `seq + 1`. `legacy` declares no primary key at all, so it answers null.
 */
function parentKey(parent: string, seq: number): string | null {
  const keys = lookup(COLUMNS, parent)
    .filter((row) => row.pk > 0)
    .sort((left, right) => left.pk - right.pk);
  return keys[seq]?.name ?? null;
}

/**
 * The five statements of the BULK column read, answered off the same fixture the single
 * read answers off (#789).
 *
 * Written as one arm rather than five, because all five carry the same target CTE and the
 * point of the fake is that they cut the SAME set: the target is derived here once and the
 * four detail statements are answered against it. What this arm cannot see is a rewrite of
 * the SQL itself (standing ruling 5b), which is why the whole method was also run against a
 * live `ghcr.io/tursodatabase/libsql-server:v0.24.33` - see Studio's docs/providers/libsql.md at the parent of the move.
 */
function bulkRows(sql: string, args: unknown[], catalog: Catalog): Cell | null {
  if (!/WITH described AS/.test(sql)) return null;
  const types = selectedTypes(sql) ?? [];
  // `?` are positional and the type list is a LITERAL list, the same spelling the folder's
  // own listing carries, so the only binds before the LIMIT are the schema.
  const limit = /LIMIT \?/.test(sql) ? Number(args[1]) : undefined;
  const ordered = catalog.tableList
    .filter((row) => row.schema === args[0])
    .filter((row) => types.includes(row.type))
    .filter((row) => keepsName(sql, row.name))
    .map((row) => row.name);
  // `ORDER BY t.name` is APPLIED here rather than assumed, and under the engine's own
  // collation. Measured against a live sqld 0.24.33: the sort is BINARY, the UTF-8 BYTE
  // order, so `U+E000` (EE 80 80) comes back before `U+1F600` (F0 9F 98 80) - the opposite
  // of a JavaScript sort, which compares UTF-16 code units and puts the surrogate 0xD83D
  // first. Without applying it here, dropping the clause from the statement could not be
  // mutated, and the two orders could not be told apart at all.
  const targets = (/ORDER BY t\.name/.test(sql) ? [...ordered].sort(byteOrder) : ordered).slice(0, limit);

  const cols = (names: string[]): [string, string | null][] => names.map((name) => [name, null]);
  const rows = (names: string[], values: (Cell | null)[][]): Cell =>
    result(
      cols(names),
      values.map((row) => row.map((cell) => cell ?? { type: "null" })),
    );

  if (/JOIN pragma_table_xinfo/.test(sql)) {
    return rows(
      ["object_name", "name", "type", "notnull", "dflt_value", "pk"],
      targets.flatMap((object) =>
        lookup(COLUMNS, object)
          .filter((row) => !/hidden <> 1/.test(sql) || row.hidden !== 1)
          .map((row) => [
            text(object),
            text(row.name),
            text(row.type),
            int(row.notnull),
            row.dflt === null ? null : text(row.dflt),
            int(row.pk),
          ]),
      ),
    );
  }
  if (/JOIN pragma_index_info/.test(sql)) {
    return rows(
      ["object_name", "index_name", "name"],
      targets.flatMap((object) =>
        lookup(INDEX_LIST, object)
          .filter(([name]) => keepsName(sql, name))
          .flatMap(([index]) =>
            lookup(INDEX_COLUMNS, index).map((column) => [
              text(object),
              text(index),
              column === null ? null : text(column),
            ]),
          ),
      ),
    );
  }
  if (/JOIN pragma_index_list/.test(sql)) {
    return rows(
      ["object_name", "name", "unique"],
      targets.flatMap((object) =>
        (/ORDER BY d\.object_name, i\.name/.test(sql)
          ? [...lookup(INDEX_LIST, object)].sort(([left], [right]) => byteOrder(left, right))
          : lookup(INDEX_LIST, object)
        )
          .filter(([name]) => keepsName(sql, name))
          .map(([name, unique]) => [text(object), text(name), int(unique)]),
      ),
    );
  }
  if (/JOIN pragma_foreign_key_list/.test(sql)) {
    return rows(
      ["object_name", "id", "seq", "table", "from", "to", "parent_key"],
      targets.flatMap((object) =>
        lookup(FOREIGN_KEYS, object).map(([id, seq, parent, from, to]) => {
          const key = parentKey(parent, seq);
          return [
            text(object),
            int(id),
            int(seq),
            text(parent),
            text(from),
            to === null ? null : text(to),
            key === null ? null : text(key),
          ];
        }),
      ),
    );
  }
  return rows(
    ["object_name"],
    targets.map((object) => [text(object)]),
  );
}

/**
 * The FLAT reading, answered off the SAME fixture the object reading answers off (#789).
 *
 * Without it `getSchema()` here answers the two `probe_*` tables of the recorded
 * connection payloads, which share no name with any object this fixture publishes - so the
 * conformance helper's join guard could only report the two readings as two populations.
 * A fixture that puts one object in front of both surfaces is the whole point of that
 * guard, and answering the flat read from a different catalog is the thing it exists to
 * catch.
 *
 * Two differences from the object reading are the ENGINE's and are kept rather than
 * smoothed away: the flat read is over `sqlite_master`, so it sees the FTS5 shadow tables
 * as ordinary tables, and its `NOT LIKE 'sqlite_%'` carries no `ESCAPE`, so it also drops
 * `sqliteXledger`, a name a user can really have. Both are why the object surface reads
 * `PRAGMA table_list` and escapes its wildcard.
 */
function flatRows(sql: string, catalog: Catalog): Cell | null {
  if (/FROM sqlite_master/.test(sql) && /type = 'table'/.test(sql) && /SELECT name/.test(sql)) {
    const names = catalog.sqliteSchema
      .filter((row) => row.type === "table")
      .map((row) => row.name)
      .filter((name) => !/^sqlite.{1}/.test(name))
      .sort();
    return result(
      [["name", "TEXT"]],
      names.map((name) => [text(name)]),
    );
  }
  if (/^SELECT COUNT\(\*\) AS row_count/.test(sql.trim())) {
    return result([["row_count", null]], [[int(0)]]);
  }
  const name = literalArg(sql);
  if (name === undefined) return null;
  if (/pragma_table_info/.test(sql)) {
    return result(
      [
        ["cid", null],
        ["name", null],
        ["type", null],
        ["notnull", null],
        ["dflt_value", null],
        ["pk", null],
      ],
      lookup(COLUMNS, name)
        // `table_info` and not `table_xinfo`: the flat surface loses a generated column,
        // which is the defect the object surface's `table_xinfo` does not have.
        .filter((row) => row.hidden === 0)
        .map((row, cid) => [
          int(cid),
          text(row.name),
          text(row.type),
          int(row.notnull),
          row.dflt === null ? { type: "null" } : text(row.dflt),
          int(row.pk),
        ]),
    );
  }
  if (/pragma_index_list/.test(sql)) {
    return result(
      [
        ["seq", null],
        ["name", null],
        ["unique", null],
        ["origin", null],
      ],
      lookup(INDEX_LIST, name).map(([index, unique], seq) => [int(seq), text(index), int(unique), text("c")]),
    );
  }
  if (/pragma_index_info/.test(sql)) {
    return result(
      [
        ["seqno", null],
        ["cid", null],
        ["name", null],
      ],
      lookup(INDEX_COLUMNS, name).map((column, seqno) => [
        int(seqno),
        int(seqno),
        column === null ? { type: "null" } : text(column),
      ]),
    );
  }
  if (/pragma_foreign_key_list/.test(sql)) {
    return result(
      [
        ["id", null],
        ["seq", null],
        ["table", null],
        ["from", null],
        ["to", null],
      ],
      lookup(FOREIGN_KEYS, name).map(([id, seq, parent, from, to]) => [
        int(id),
        int(seq),
        text(parent),
        text(from),
        to === null ? { type: "null" } : text(to),
      ]),
    );
  }
  return null;
}

/** The catalog every object-surface test runs against. */
export function objectServer(catalog: Catalog = FIXTURE, fallback: Answer = () => result([], [])): Answer {
  return (sql, args) => {
    const bulk = bulkRows(sql, args, catalog);
    if (bulk !== null) return bulk;
    if (/GROUP BY kind/.test(sql)) return groupedCounts(sql, args, catalog);
    if (/pragma_table_list/.test(sql)) {
      return result(
        [["name", null]],
        tableListRows(sql, args, catalog.tableList).map((row) => [text(row[0])]),
      );
    }
    // BEFORE the generic `sqlite_schema` branch, because the Source read selects from the
    // same catalog and a listing-shaped answer would win. The predicates are read off the
    // STATEMENT and bound by the order they appear in it, so dropping either one widens the
    // population here exactly as it would against the real server: with no `s.type = ?` the
    // name `badges` answers the TABLE row as well as the trigger's, and the table's comes
    // first, which is the live behaviour measured on sqld 0.24.33.
    if (/s\.sql AS sql/.test(sql)) {
      const bound = Object.fromEntries(
        [...sql.matchAll(/s\.(type|name) = \?/g)].map((match, index) => [match[1], String(args[index])]),
      );
      const selected = catalog.sqliteSchema.filter(
        (row) =>
          (bound.type === undefined || row.type === bound.type) &&
          (bound.name === undefined || row.name === bound.name),
      );
      return result(
        [["sql", "TEXT"]],
        selected.map((row) => {
          const definition = sqliteSchemaSql(row.type, row.name);
          return [definition === null ? { type: "null" } : text(definition)];
        }),
      );
    }
    if (/FROM sqlite_schema AS s/.test(sql)) {
      const selected = sqliteSchemaRows(sql, catalog.sqliteSchema);
      if (/s\.tbl_name AS parent/.test(sql)) {
        return result(
          [
            ["name", "TEXT"],
            ["parent", "TEXT"],
          ],
          selected.map((row) => [text(row.name), text(row.tbl_name)]),
        );
      }
      return result(
        [["name", "TEXT"]],
        selected.map((row) => [text(row.name)]),
      );
    }
    if (/pragma_foreign_key_list/.test(sql)) {
      // `args[1]`, not `args[0]`: the statement's first placeholder belongs to the
      // parent-key subquery, which SQLite numbers first because the select list is written
      // before the FROM. A fake reading `args[0]` would answer the SCHEMA's foreign keys,
      // which is nothing, and every foreign key assertion would quietly go vacuous.
      const object = args[1];
      return result(
        [
          ["id", null],
          ["seq", null],
          ["table", null],
          ["from", null],
          ["to", null],
          ["parent_key", null],
        ],
        lookup(FOREIGN_KEYS, object).map(([id, seq, parent, from, to]) => {
          const key = parentKey(parent, seq);
          return [
            int(id),
            int(seq),
            text(parent),
            text(from),
            to === null ? { type: "null" } : text(to),
            key === null ? { type: "null" } : text(key),
          ];
        }),
      );
    }
    // BEFORE the `pragma_table_x?info` branch, and that order is load-bearing: the foreign
    // key statement resolves the parent's key with a correlated `pragma_table_info`, so a
    // column-shaped answer would win and every foreign key would read as empty.
    if (/pragma_table_x?info/.test(sql)) {
      // `table_info` publishes only the ordinary columns and `table_xinfo` publishes the
      // hidden ones too; then the statement's own `hidden <> 1` narrows what it asked for.
      const published = lookup(COLUMNS, args[0]).filter((row) => /pragma_table_xinfo/.test(sql) || row.hidden === 0);
      const selected = published.filter((row) => !/hidden <> 1/.test(sql) || row.hidden !== 1);
      if (/pk > 0/.test(sql)) {
        const keys = selected.filter((row) => row.pk > 0).sort((left, right) => left.pk - right.pk);
        return result(
          [["name", null]],
          keys.map((row) => [text(row.name)]),
        );
      }
      return result(
        [
          ["name", null],
          ["type", null],
          ["notnull", null],
          ["dflt_value", null],
          ["pk", null],
        ],
        selected.map((row) => [
          text(row.name),
          text(row.type),
          int(row.notnull),
          row.dflt === null ? { type: "null" } : text(row.dflt),
          int(row.pk),
        ]),
      );
    }
    if (/pragma_index_list/.test(sql)) {
      // `INDEX_LIST` is captured in the ENGINE's own order, which is reverse creation
      // order, and the statement's `ORDER BY name` is applied here rather than assumed:
      // dropping it from the statement has to change what this fake answers, or the clause
      // that keeps the single and the bulk read agreeing could not be mutated (#789).
      const listed = lookup(INDEX_LIST, args[0]).filter(([name]) => keepsName(sql, name));
      const ordered = /ORDER BY name/.test(sql)
        ? [...listed].sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
        : listed;
      return result(
        [
          ["name", null],
          ["unique", null],
        ],
        ordered.map(([name, unique]) => [text(name), int(unique)]),
      );
    }
    if (/pragma_index_info/.test(sql)) {
      return result(
        [["name", null]],
        lookup(INDEX_COLUMNS, args[0]).map((name) => [name === null ? { type: "null" } : text(name)]),
      );
    }
    const flat = flatRows(sql, catalog);
    if (flat !== null) return flat;
    return fallback(sql, args);
  };
}
