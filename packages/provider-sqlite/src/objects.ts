/**
 * SQLite's object surface: the tree's counts, listings, details and the stored definition text, read from the file's
 * own catalog through the session's handle. The catalog decisions are the legacy provider's, each measured on SQLite
 * 3.53.2 and carried over unchanged; what changed is where the declaration lives (the manifest's object model) and that
 * the host checks a tree request's kind and container path against it before the package is called (the SDK's
 * `checkTreeRequest` and `checkSourceRequest`), so every reader here is handed one of the four kinds and the empty
 * container path. The guards the host does not make stay the package's own, in the legacy provider's words.
 *
 * The one schema it reads is `main`, SQLite's own name for the file the connection opened, and it is not cosmetic: with
 * `CREATE TEMP TABLE main_only(ttt)` live, the one-argument `pragma_table_info('main_only')` answers the TEMP table's
 * columns and the two-argument `pragma_table_info('main_only', 'main')` the file's, and `PRAGMA table_list` spans every
 * attached schema and `temp`, so without `t.schema = ?` a temp table shadowing a real one gives two objects ONE path.
 *
 * `name NOT LIKE 'sqlite\_%' ESCAPE '\'` in every count and listing: names SQLite reserves for itself, which can never
 * hide a user's object (the engine refuses `CREATE TABLE sqlite_foo`). `ESCAPE` is load-bearing, since `_` is LIKE's
 * single-character wildcard and `sqliteXanything` is a name a user CAN create.
 */
import type {
  ColumnSchema,
  DatabaseObject,
  KindCount,
  ObjectDetail,
  ObjectDetailBatch,
  ObjectSourceDocument,
} from "@libredb/provider-sdk/calls";
import { composeObjectModel } from "@libredb/provider-sdk/compose";
import type { ComposedObjectKind, ObjectModel } from "@libredb/provider-sdk/manifest";
import { comparePaths } from "@libredb/provider-sdk/objects";
import { unquoteStandard } from "@libredb/provider-sdk/sql";
import manifest from "../libredb-provider.json" with { type: "json" };
import { driverFailure, SQLiteQueryError } from "./errors";
import type { SQLiteHandle } from "./handle";

/** Every object kind SQLite has, as the manifest's object model states them, in the order the tree draws them. */
const SQLITE_OBJECT_KINDS: readonly ComposedObjectKind[] = composeObjectModel(
  manifest.engines[0].objects as ObjectModel,
).objectKinds;

/** The declared kind of `id`, or undefined for one the manifest does not state. */
function findKind(id: string): ComposedObjectKind | undefined {
  return SQLITE_OBJECT_KINDS.find((kind) => kind.id === id);
}

/**
 * Refuses a path no shape of this kind admits, naming the one shape it does admit: the name, after the parent's name
 * for a kind attached to another. The host bounds a source path's depth from above only, and a describe path not at
 * all, so this check is the package's own, in the words Studio's shared check wrote for the legacy provider.
 */
function assertObjectPathShape(spec: ComposedObjectKind, kind: string, path: readonly string[]): void {
  const shape = spec.attachedTo === null ? ["name"] : [spec.attachedTo, "name"];
  if (shape.length === path.length) return;
  throw new SQLiteQueryError(`A SQLite "${kind}" path is [${shape.join(", ")}], received ${JSON.stringify(path)}`);
}

/** The truncation sentence of a bulk column read the caller bounded: a copy of Studio's own sentence. */
function callerBoundTruncationReason(limit: number): string {
  return `the bulk column read was bounded at ${limit} object${limit === 1 ? "" : "s"} by its caller`;
}

const MAIN_SCHEMA = "main";

/**
 * How many objects of each kind the file holds, in one statement. Two arms because two catalogs answer: `PRAGMA
 * table_list` separates a real table from the shadow tables an FTS5 or R-Tree module owns, and `sqlite_schema` is the
 * only place an index or a trigger appears at all. `PRAGMA table_list.type` is documented to carry exactly `table`,
 * `view`, `shadow` and `virtual`, so the arm dropped is `shadow` and nothing else.
 */
const COUNTS_SQL = `
      SELECT kind, COUNT(*) AS n
        FROM (
               SELECT CASE t.type WHEN 'view' THEN 'view' ELSE 'table' END AS kind
                 FROM pragma_table_list AS t
                WHERE t.schema = ?
                  AND t.type IN ('table', 'view', 'virtual')
                  AND t.name NOT LIKE 'sqlite\\_%' ESCAPE '\\'
               UNION ALL
               SELECT s.type AS kind
                 FROM sqlite_schema AS s
                WHERE s.type IN ('index', 'trigger')
                  AND s.name NOT LIKE 'sqlite\\_%' ESCAPE '\\'
             )
       GROUP BY kind
    `;

// `virtual` belongs with `table` and `shadow` does not: an FTS5 table is one `virtual` row plus five `shadow` rows, and
// `sqlite_schema` types every one of them `table`.
const LIST_TABLES_SQL = `
      SELECT t.name AS name
        FROM pragma_table_list AS t
       WHERE t.schema = ?
         AND t.type IN ('table', 'virtual')
         AND t.name NOT LIKE 'sqlite\\_%' ESCAPE '\\'
    `;

const LIST_VIEWS_SQL = `
      SELECT t.name AS name
        FROM pragma_table_list AS t
       WHERE t.schema = ?
         AND t.type = 'view'
         AND t.name NOT LIKE 'sqlite\\_%' ESCAPE '\\'
    `;

// Indexes and triggers are not in `PRAGMA table_list`; unqualified `sqlite_schema` always resolves to
// `main.sqlite_schema` (measured with a database ATTACHed), so these need no schema bind.
const LIST_INDEXES_SQL = `
      SELECT s.name AS name
        FROM sqlite_schema AS s
       WHERE s.type = 'index'
         AND s.name NOT LIKE 'sqlite\\_%' ESCAPE '\\'
    `;

// `tbl_name` is the object the trigger fires on, which is the `attachedTo` nesting.
const LIST_TRIGGERS_SQL = `
      SELECT s.name AS name, s.tbl_name AS parent
        FROM sqlite_schema AS s
       WHERE s.type = 'trigger'
         AND s.name NOT LIKE 'sqlite\\_%' ESCAPE '\\'
    `;

// `table_xinfo` and not `table_info`, which drops a generated column; `hidden = 1` is a virtual table module's own
// interface columns, which are not columns the table declares.
const OBJECT_COLUMNS_SQL = `
      SELECT name, type, "notnull", dflt_value, pk
        FROM pragma_table_xinfo(?, ?)
       WHERE hidden <> 1
       ORDER BY cid
    `;

// `ORDER BY name`, which `pragma_index_list` does not do on its own (it answers in reverse creation order), so the
// single read and the bulk read describe a table's indexes in one sequence.
const OBJECT_INDEXES_SQL = `
      SELECT name, "unique"
        FROM pragma_index_list(?, ?)
       WHERE name NOT LIKE 'sqlite\\_%' ESCAPE '\\'
       ORDER BY name
    `;

const OBJECT_INDEX_COLUMNS_SQL = `
      SELECT name
        FROM pragma_index_info(?, ?)
       ORDER BY seqno
    `;

// The parent's PRIMARY KEY column for a foreign key that names no column, resolved in the same statement: `pk` is a
// 1-based rank over the parent's key columns and `seq` the 0-based position inside the constraint. The first
// placeholder is the SUBQUERY's schema, because SQLite numbers placeholders by where they appear in the text.
const OBJECT_FOREIGN_KEYS_SQL = `
      SELECT f.id AS id, f.seq AS seq, f."table" AS "table", f."from" AS "from", f."to" AS "to",
             (SELECT p.name FROM pragma_table_info(f."table", ?) AS p WHERE p.pk = f.seq + 1) AS parent_key
        FROM pragma_foreign_key_list(?, ?) AS f
       ORDER BY f.id, f.seq
    `;

/** One row of `COUNTS_SQL`. */
interface KindCountRow {
  kind: string;
  n: number;
}

/** One listed object; `parent` is selected by the trigger listing alone. */
interface ObjectRow {
  name: string;
  parent?: string | null;
}

/** One column of an object, as `pragma_table_xinfo` publishes it. */
interface ObjectColumnRow {
  name: string;
  type: string | null;
  notnull: number;
  dflt_value: string | null;
  pk: number;
}

/** One index on an object, as `pragma_index_list` publishes it. */
interface ObjectIndexRow {
  name: string;
  unique: number;
}

/** One key column of one index, tagged with the index it belongs to. */
interface ObjectIndexColumnRow {
  index_name: string;
  name: string | null;
}

/** One foreign key constraint column, plus the parent key column the correlated subquery resolved. */
interface ObjectForeignKeyRow {
  id: number;
  seq: number;
  table: string;
  from: string;
  to: string | null;
  parent_key: string | null;
}

/** One object's four row sets, whichever read produced them. */
interface ObjectDetailRows {
  readonly columns: readonly ObjectColumnRow[];
  readonly indexes: readonly ObjectIndexRow[];
  readonly indexColumns: readonly ObjectIndexColumnRow[];
  readonly foreignKeys: readonly ObjectForeignKeyRow[];
}

/** One object-surface read on the session's handle, its failure as the package's own error. */
async function rowsOf<T>(handle: SQLiteHandle, sql: string, params: readonly unknown[]): Promise<T[]> {
  try {
    return (await handle.all(sql, params)) as T[];
  } catch (error) {
    throw driverFailure(error);
  }
}

/**
 * How many objects of each declared kind the file holds, in one statement.
 *
 * Every declared kind is seeded at zero, so "SQLite has this kind and this file holds none" renders as a 0 badge, and
 * a row naming a kind that was not seeded is skipped (`Object.hasOwn`, never `in`). A read the engine refused answers
 * the engine's own sentence against every kind, never 0: on a build older than 3.37 it is "no such table:
 * pragma_table_list".
 */
export async function countSQLiteObjects(handle: SQLiteHandle): Promise<Record<string, KindCount>> {
  const counts: Record<string, KindCount> = Object.fromEntries(
    SQLITE_OBJECT_KINDS.map((kind) => [kind.id, { count: 0 } as KindCount]),
  );
  let rows: KindCountRow[];
  try {
    rows = (await handle.all(COUNTS_SQL, [MAIN_SCHEMA])) as KindCountRow[];
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return Object.fromEntries(SQLITE_OBJECT_KINDS.map((kind) => [kind.id, { unavailable: reason } as KindCount]));
  }
  for (const row of rows) {
    if (Object.hasOwn(counts, row.kind)) counts[row.kind] = { count: Number(row.n) };
  }
  return counts;
}

/** Which statement lists one kind, and what it binds. */
const OBJECT_LISTINGS: Readonly<Record<string, { readonly sql: string; readonly params: readonly unknown[] }>> = {
  table: { sql: LIST_TABLES_SQL, params: [MAIN_SCHEMA] },
  view: { sql: LIST_VIEWS_SQL, params: [MAIN_SCHEMA] },
  index: { sql: LIST_INDEXES_SQL, params: [] },
  trigger: { sql: LIST_TRIGGERS_SQL, params: [] },
};

/**
 * Where one listed object is addressed: a `parent` column adds a nesting segment and nothing else does, which is what
 * the `attachedTo: "table"` declaration states. A trigger's parent is `sqlite_schema.tbl_name`, never null for a
 * trigger, and it names a view for an INSTEAD OF trigger on one.
 */
function objectPath(container: readonly string[], row: ObjectRow): string[] {
  const parent = row.parent;
  if (parent === undefined || parent === null) return [...container, row.name];
  return [...container, parent, row.name];
}

/**
 * The objects of one kind, names only, ordered here by path rather than by four `ORDER BY` clauses: one code-point rule
 * everywhere, and an address order groups an object's triggers under it. No `rowCount` and no `sizeBytes`: there is no
 * catalog row estimate, and per-object bytes come only from `dbstat`, which scans the whole file.
 */
export async function listSQLiteObjects(
  handle: SQLiteHandle,
  container: readonly string[],
  kind: string,
): Promise<DatabaseObject[]> {
  if (findKind(kind) === undefined) throw new SQLiteQueryError(`SQLite declares no object kind "${kind}"`);
  const statement = OBJECT_LISTINGS[kind];
  if (statement === undefined) {
    throw new SQLiteQueryError(`SQLite declares the kind "${kind}" but has no statement that lists it`);
  }
  return (await rowsOf<ObjectRow>(handle, statement.sql, statement.params))
    .map((row) => ({ path: objectPath(container, row), name: row.name, kind }))
    .sort((left, right) => comparePaths(left.path, right.path));
}

/**
 * The VALUE a column defaults to, read out of the catalog text: SQLite reports a default as the expression AS WRITTEN,
 * so a string default arrives as the quoted literal `'abc'`. `unquoteStandard`, the manifest's
 * `sqlWriting.unescapeLiteral`, decodes exactly one complete literal and answers `undefined` for anything else, which
 * lets `42` or `CURRENT_TIMESTAMP` through unchanged. The text itself is kept as `defaultExpression`.
 */
function readCatalogDefault(raw: string): string {
  return unquoteStandard(raw) ?? raw;
}

/** One column of an object. */
function toColumn(row: ObjectColumnRow): ColumnSchema {
  return {
    name: row.name,
    // The empty string on a virtual table's columns and on a column declared with no type, which SQLite allows.
    type: row.type ?? "",
    nullable: row.notnull === 0,
    // `pk` is a 1-BASED RANK: a composite key answers 1 and 2, so `=== 1` would report the second as ordinary.
    isPrimary: row.pk > 0,
    ...(row.dflt_value === null
      ? {}
      : { defaultValue: readCatalogDefault(row.dflt_value), defaultExpression: row.dflt_value }),
  };
}

/**
 * ONE object's detail, from rows, for BOTH the single read and the bulk read, so the two cannot spell a column, an index
 * or a foreign key differently.
 */
function objectDetailFromRows(path: readonly string[], rows: ObjectDetailRows): ObjectDetail {
  const keyColumns = new Map<string, string[]>();
  for (const row of rows.indexColumns) {
    // An index on an EXPRESSION, or one that keys the rowid, publishes a null column name; the index itself still
    // appears, with an empty column list.
    if (row.name === null) continue;
    const existing = keyColumns.get(row.index_name);
    if (existing === undefined) keyColumns.set(row.index_name, [row.name]);
    else existing.push(row.name);
  }
  return {
    path: [...path],
    columns: rows.columns.map(toColumn),
    indexes: rows.indexes.map((row) => ({
      name: row.name,
      columns: keyColumns.get(row.name) ?? [],
      unique: row.unique === 1,
    })),
    foreignKeys: rows.foreignKeys.map((row) => ({
      columnName: row.from,
      // A bare name, never qualified: SQLite resolves a foreign key's parent inside the same database.
      referencedTable: row.table,
      referencedColumn: row.to ?? row.parent_key ?? "",
    })),
  };
}

/**
 * Columns, indexes and foreign keys for one object of one KIND. Only the two `relation` kinds have any:
 * `pragma_table_xinfo` answers zero rows for an index name and for a trigger name, so those answer three empty arrays
 * without a read. Zero columns for a relation IS a failed read and raises: SQLite refuses `CREATE TABLE t()`, so an
 * empty answer means the object is not there under that name in `main`.
 */
export async function describeSQLiteObject(
  handle: SQLiteHandle,
  path: readonly string[],
  kind: string,
): Promise<ObjectDetail> {
  const spec = findKind(kind);
  if (spec === undefined) throw new SQLiteQueryError(`SQLite declares no object kind "${kind}"`);
  assertObjectPathShape(spec, kind, path);
  if (spec.role !== "relation") return { path: [...path], columns: [], indexes: [], foreignKeys: [] };

  // The object's own name is the LAST segment, right at every depth; the schema is the constant `main`.
  const name = path[path.length - 1];
  const binds = [name, MAIN_SCHEMA];
  const columns = await rowsOf<ObjectColumnRow>(handle, OBJECT_COLUMNS_SQL, binds);
  if (columns.length === 0) throw new SQLiteQueryError(`No SQLite ${kind} named ${name} in ${MAIN_SCHEMA}`);
  const indexes = await rowsOf<ObjectIndexRow>(handle, OBJECT_INDEXES_SQL, binds);
  const indexColumns: ObjectIndexColumnRow[] = [];
  for (const index of indexes) {
    for (const column of await rowsOf<{ name: string | null }>(handle, OBJECT_INDEX_COLUMNS_SQL, [
      index.name,
      MAIN_SCHEMA,
    ])) {
      indexColumns.push({ index_name: index.name, name: column.name });
    }
  }
  // The schema first, because it is the SUBQUERY's placeholder.
  const foreignKeys = await rowsOf<ObjectForeignKeyRow>(handle, OBJECT_FOREIGN_KEYS_SQL, [
    MAIN_SCHEMA,
    name,
    MAIN_SCHEMA,
  ]);
  return objectDetailFromRows(path, { columns, indexes, indexColumns, foreignKeys });
}

/**
 * The `PRAGMA table_list` types each relation kind covers, and the whole set of kinds the bulk read answers for: the
 * same vocabulary as the listings, so the bulk read's target can never be a different population from the folder's.
 */
const BULK_RELATION_TYPES: Readonly<Record<string, readonly string[]>> = {
  table: ["table", "virtual"],
  view: ["view"],
};

/**
 * The target set of one bulk read: every object of one kind in `main`, in the engine's own order, optionally cut.
 * `ORDER BY t.name` decides a bounded cut's MEMBERSHIP (BINARY, UTF-8 byte order); the answer's ORDER is
 * `comparePaths`'s, separated deliberately. `LIMIT ?` carries `limit + 1`, so a saturated read is told from an exact one.
 */
function describedCte(types: readonly string[], bounded: boolean): string {
  return `WITH described AS (
        SELECT t.name AS object_name
          FROM pragma_table_list AS t
         WHERE t.schema = ?
           AND t.type IN (${types.map((type) => `'${type}'`).join(", ")})
           AND t.name NOT LIKE 'sqlite\\_%' ESCAPE '\\'
         ORDER BY t.name${bounded ? "\n         LIMIT ?" : ""}
      )`;
}

/** The five statements of one bulk read: FIVE reads for a whole folder rather than several per object. */
interface BulkDetailStatements {
  readonly target: string;
  readonly columns: string;
  readonly indexes: string;
  readonly indexColumns: string;
  readonly foreignKeys: string;
  /** How many trailing `MAIN_SCHEMA` binds each statement above takes, in that order. */
  readonly schemaBinds: readonly [number, number, number, number, number];
}

function bulkDetailStatements(types: readonly string[], bounded: boolean): BulkDetailStatements {
  const described = describedCte(types, bounded);
  return {
    target: `${described}
      SELECT d.object_name AS object_name FROM described AS d`,
    columns: `${described}
      SELECT d.object_name AS object_name, x.name AS name, x.type AS type,
             x."notnull" AS "notnull", x.dflt_value AS dflt_value, x.pk AS pk
        FROM described AS d
        JOIN pragma_table_xinfo(d.object_name, ?) AS x
       WHERE x.hidden <> 1
       ORDER BY d.object_name, x.cid`,
    indexes: `${described}
      SELECT d.object_name AS object_name, i.name AS name, i."unique" AS "unique"
        FROM described AS d
        JOIN pragma_index_list(d.object_name, ?) AS i
       WHERE i.name NOT LIKE 'sqlite\\_%' ESCAPE '\\'
       ORDER BY d.object_name, i.name`,
    indexColumns: `${described}, listed AS (
        SELECT d.object_name AS object_name, i.name AS index_name
          FROM described AS d
          JOIN pragma_index_list(d.object_name, ?) AS i
         WHERE i.name NOT LIKE 'sqlite\\_%' ESCAPE '\\'
      )
      SELECT l.object_name AS object_name, l.index_name AS index_name, c.name AS name
        FROM listed AS l
        JOIN pragma_index_info(l.index_name, ?) AS c
       ORDER BY l.object_name, l.index_name, c.seqno`,
    foreignKeys: `${described}
      SELECT d.object_name AS object_name, f.id AS id, f.seq AS seq, f."table" AS "table",
             f."from" AS "from", f."to" AS "to",
             (SELECT p.name FROM pragma_table_info(f."table", ?) AS p WHERE p.pk = f.seq + 1) AS parent_key
        FROM described AS d
        JOIN pragma_foreign_key_list(d.object_name, ?) AS f
       ORDER BY d.object_name, f.id, f.seq`,
    schemaBinds: [0, 1, 1, 2, 2],
  };
}

const BULK_DETAIL_SQL: Readonly<Record<string, BulkDetailStatements>> = Object.fromEntries(
  Object.entries(BULK_RELATION_TYPES).map(([kind, types]) => [kind, bulkDetailStatements(types, false)]),
);

const BULK_DETAIL_SQL_BOUNDED: Readonly<Record<string, BulkDetailStatements>> = Object.fromEntries(
  Object.entries(BULK_RELATION_TYPES).map(([kind, types]) => [kind, bulkDetailStatements(types, true)]),
);

/** One bulk row, tagged with the object it belongs to. */
type OfObject<T> = T & { object_name: string };

/** The rows of one bulk read, grouped by the object they describe. */
function groupByObject<T extends { object_name: string }>(rows: readonly T[]): Map<string, T[]> {
  const grouped = new Map<string, T[]>();
  for (const row of rows) {
    const existing = grouped.get(row.object_name);
    if (existing === undefined) grouped.set(row.object_name, [row]);
    else existing.push(row);
  }
  return grouped;
}

/**
 * Columns, indexes and foreign keys for EVERY object of one kind in the file, in five reads constant in the number of
 * objects. A `limit` that is not a positive whole number raises rather than clamping; a kind with no columns answers
 * `{ details: [] }` with no read. The bound is the CALLER's and is never invented here: `limit + 1` reaches the
 * target's `LIMIT`, the extra object is dropped, and `truncated` carries the caller's own limit. Membership comes from
 * the TARGET read, so an object whose every column is hidden is still in the batch.
 */
export async function describeSQLiteObjects(
  handle: SQLiteHandle,
  container: readonly string[],
  kind: string,
  limit: number | undefined,
): Promise<ObjectDetailBatch> {
  if (findKind(kind) === undefined) throw new SQLiteQueryError(`SQLite declares no object kind "${kind}"`);
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
    throw new SQLiteQueryError(`A SQLite bulk column read limit must be a positive whole number, received ${limit}`);
  }
  const bounded = limit !== undefined;
  const statements = (bounded ? BULK_DETAIL_SQL_BOUNDED : BULK_DETAIL_SQL)[kind];
  if (statements === undefined) return { details: [] };

  const head = [MAIN_SCHEMA, ...(bounded ? [limit + 1] : [])];
  const params = (schemaBinds: number): unknown[] => [...head, ...Array<string>(schemaBinds).fill(MAIN_SCHEMA)];

  const targets = await rowsOf<{ object_name: string }>(handle, statements.target, params(statements.schemaBinds[0]));
  const truncated = bounded && targets.length > limit;
  const names = (truncated ? targets.slice(0, limit) : targets).map((row) => row.object_name);

  const columns = groupByObject(
    await rowsOf<OfObject<ObjectColumnRow>>(handle, statements.columns, params(statements.schemaBinds[1])),
  );
  const indexes = groupByObject(
    await rowsOf<OfObject<ObjectIndexRow>>(handle, statements.indexes, params(statements.schemaBinds[2])),
  );
  const indexColumns = groupByObject(
    await rowsOf<OfObject<ObjectIndexColumnRow>>(handle, statements.indexColumns, params(statements.schemaBinds[3])),
  );
  const foreignKeys = groupByObject(
    await rowsOf<OfObject<ObjectForeignKeyRow>>(handle, statements.foreignKeys, params(statements.schemaBinds[4])),
  );

  const details = names
    .map((name) =>
      objectDetailFromRows(objectPath(container, { name }), {
        columns: columns.get(name) ?? [],
        indexes: indexes.get(name) ?? [],
        indexColumns: indexColumns.get(name) ?? [],
        foreignKeys: foreignKeys.get(name) ?? [],
      }),
    )
    .sort((left, right) => comparePaths(left.path, right.path));

  return truncated ? { details, truncated: { limit, reason: callerBoundTruncationReason(limit) } } : { details };
}

/**
 * The one statement that answers every kind's definition: `sqlite_schema.sql` is the text the author submitted. Both
 * binds are parameters, and `type` is taken from the KIND, never from what the name matches: a trigger may share a name
 * with a table (measured on SQLite 3.53.2), so `WHERE name = ?` alone answers two rows.
 */
const OBJECT_SOURCE_SQL = `
      SELECT s.sql AS sql
        FROM sqlite_schema AS s
       WHERE s.type = ?
         AND s.name = ?
    `;

/** Which `sqlite_schema.type` value belongs to which declared KIND; a VIRTUAL table is typed `table`. */
const SOURCE_CATALOG_TYPES: Readonly<Record<string, string>> = {
  table: "table",
  view: "view",
  index: "index",
  trigger: "trigger",
};

/** Which of the three ways a source row can carry no definition this row is: three facts, three sentences. */
type BlankDefinitionShape = "absent" | "null" | "blank";

function blankDefinitionShape(row: { sql?: string | null }): BlankDefinitionShape {
  if (!Object.hasOwn(row, "sql")) return "absent";
  return typeof row.sql === "string" ? "blank" : "null";
}

/** The sentence a row carrying no definition is refused with, one per shape; SQLite supplies none of its own. */
function blankDefinitionReason(shape: BlankDefinitionShape, kind: string, name: string): string {
  const opening = `SQLite answered a row for the ${kind} "${name}"`;
  if (shape === "absent") {
    return (
      `${opening} with no sqlite_schema.sql column at all. That is a fact about this read and ` +
      "not about the object: the statement asks for one column and the reply does not carry it."
    );
  }
  if (shape === "blank") {
    return (
      `${opening} whose sqlite_schema.sql holds no non-whitespace character. An empty ` +
      "definition is not a definition, so it is refused rather than opened in an editor, and " +
      "the engine supplies no sentence of its own for this."
    );
  }
  return (
    `${opening} whose sqlite_schema.sql is NULL. The engine stores NULL there only for an ` +
    "index it created for itself, and it supplies no sentence of its own for this."
  );
}

/**
 * One object's definition text, exactly as its author submitted it: `form` `complete` and `origin` `stored`, one part.
 * The engine rewrites the stored text on `ALTER TABLE` (a rename quotes the name, an added column is appended), so the
 * bytes are the author's own up to the last schema change. Absence RAISES: no rows says nothing of that name is there
 * under that kind, which is a different fact from a definition that cannot be read. The text is answered whole: the
 * host cuts a text past its character bound.
 */
export async function readSQLiteObjectSource(
  handle: SQLiteHandle,
  path: readonly string[],
  kind: string,
): Promise<ObjectSourceDocument> {
  const spec = findKind(kind);
  if (spec === undefined || !spec.hasSource) {
    throw new SQLiteQueryError(`SQLite declares no readable source for the kind "${kind}"`);
  }
  assertObjectPathShape(spec, kind, path);
  const catalogType = SOURCE_CATALOG_TYPES[kind];
  if (catalogType === undefined) {
    throw new SQLiteQueryError(
      `SQLite declares readable source for the kind "${kind}" but has no catalog type that reads it`,
    );
  }

  const name = path[path.length - 1] as string;
  const [row] = await rowsOf<{ sql?: string | null }>(handle, OBJECT_SOURCE_SQL, [catalogType, name]);
  if (row === undefined) throw new SQLiteQueryError(`No SQLite ${kind} named ${name} in ${MAIN_SCHEMA}`);

  const definition = row.sql;
  if (definition === null || definition === undefined || definition.trim() === "") {
    return {
      path: [...path],
      kind,
      parts: [
        {
          id: "definition",
          label: "Definition",
          unavailable: blankDefinitionReason(blankDefinitionShape(row), kind, name),
        },
      ],
    };
  }

  const language = spec.sourceLanguage;
  if (language === null || language === undefined) {
    throw new SQLiteQueryError(`SQLite declares readable source for the kind "${kind}" but no language for it`);
  }
  return {
    path: [...path],
    kind,
    parts: [
      {
        id: "definition",
        label: "Definition",
        text: definition,
        language,
        form: "complete",
        origin: "stored",
      },
    ],
  };
}
