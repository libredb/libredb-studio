/**
 * Firebird's object surface: the tree's counts, listings and details and the stored definition text, read from the
 * `RDB$` system tables (./catalog) through a `CatalogReader`, so the surface is the same code whichever session reads
 * the catalog, and a test drives every arm without a driver.
 *
 * Firebird has no container level: a database is one namespace, so the manifest states none, every container path is
 * the empty one and every object is addressed by its name. A trigger is nested under the relation it fires on, its path
 * that relation's name and its own; a database or DDL trigger fires on none, and its path is its name alone. The host
 * checks a request's kind and container against the manifest's object model before the package is called; the depth
 * of a describe or source path is checked here.
 *
 * A name the catalog does not hold is raised, naming it, never answered as an empty object, and a read the server
 * refuses is raised by its code, never answered as a count of none. A relation's detail is read by ./catalog's four
 * statements; every other kind has no columns, so its detail is empty and reads nothing.
 */
import {
  type DatabaseObject,
  type KindCount,
  type ObjectDetail,
  type ObjectDetailBatch,
  type ObjectSourceDocument,
  SOURCE_CHARACTER_LIMIT,
} from "@libredb/provider-sdk/calls";
import { composeObjectModel } from "@libredb/provider-sdk/compose";
import type { ComposedObjectKind, ObjectModel } from "@libredb/provider-sdk/manifest";
import { comparePaths } from "@libredb/provider-sdk/objects";
import manifest from "../libredb-provider.json" with { type: "json" };
import {
  catalogName,
  COUNTS_STATEMENT,
  columnOf,
  type DetailScope,
  detailStatements,
  listingStatement,
  sourceStatement,
} from "./catalog";
import { QueryError } from "./errors";

/**
 * How the surface reads the catalog: every row `statement` answers with `params`, each keyed by its column's name, a
 * BLOB in it read within `byteLimit` bytes.
 */
export type CatalogReader = (
  statement: string,
  params: readonly unknown[],
  byteLimit: number,
) => Promise<readonly Readonly<Record<string, unknown>>[]>;

/** The most bytes a BLOB of a catalog read other than a definition holds: none of those statements reads one. */
const CATALOG_BYTE_LIMIT = 65_536;

/** The most bytes a definition's text holds: `SOURCE_CHARACTER_LIMIT` characters of at most four UTF-8 bytes each. */
const SOURCE_BYTE_LIMIT = SOURCE_CHARACTER_LIMIT * 4;

/** Every object kind Firebird has, as the manifest's object model states them, in the order the tree draws them. */
const FIREBIRD_OBJECT_KINDS: readonly ComposedObjectKind[] = composeObjectModel(
  manifest.engines[0].objects as ObjectModel,
).objectKinds;

/**
 * The declared kind of `id`.
 *
 * @throws {QueryError} For a kind the manifest does not state.
 */
function declaredKind(id: string): ComposedObjectKind {
  const kind = FIREBIRD_OBJECT_KINDS.find((declared) => declared.id === id);
  if (kind === undefined) throw new QueryError(`Firebird declares no object kind "${id}"`);
  return kind;
}

/**
 * Refuses a path no shape of `spec` admits: the name, and for a kind attached to another its parent's name before it
 * or the name alone, since a trigger may fire on no relation.
 *
 * @throws {QueryError} Naming the shapes the kind admits and the path received.
 */
function assertObjectPathShape(spec: ComposedObjectKind, path: readonly string[]): void {
  if (path.length === 1 || (spec.attachedTo !== null && path.length === 2)) return;
  const shapes = spec.attachedTo === null ? "[name]" : `[${spec.attachedTo}, name] or [name]`;
  throw new QueryError(`A Firebird "${spec.id}" path is ${shapes}, received ${JSON.stringify(path)}`);
}

/**
 * How many objects of each declared kind the database holds, in one statement. A kind the statement answers no row for
 * is 0.
 */
export async function countObjects(read: CatalogReader): Promise<Record<string, KindCount>> {
  const counts: Record<string, KindCount> = Object.fromEntries(
    FIREBIRD_OBJECT_KINDS.map((kind) => [kind.id, { count: 0 } as KindCount]),
  );
  for (const row of await read(COUNTS_STATEMENT, [], CATALOG_BYTE_LIMIT)) {
    const kind = catalogName(row.KIND);
    if (Object.hasOwn(counts, kind)) counts[kind] = { count: Number(row.N) };
  }
  return counts;
}

/** The objects of one kind, names only, ordered by path, so a relation's triggers are listed together. */
export async function listObjects(
  read: CatalogReader,
  container: readonly string[],
  kind: string,
): Promise<DatabaseObject[]> {
  declaredKind(kind);
  const rows = await read(listingStatement(kind), [], CATALOG_BYTE_LIMIT);
  return rows
    .map((row) => {
      const name = catalogName(row.NAME);
      const parent = row.PARENT === null || row.PARENT === undefined ? [] : [catalogName(row.PARENT)];
      return { path: [...container, ...parent, name], name, kind };
    })
    .sort((left, right) => comparePaths(left.path, right.path));
}

/** The rows of one read grouped by the relation each belongs to, its `OBJECT_NAME`. */
function byObject(
  rows: readonly Readonly<Record<string, unknown>>[],
): Map<string, Readonly<Record<string, unknown>>[]> {
  const grouped = new Map<string, Readonly<Record<string, unknown>>[]>();
  for (const row of rows) {
    const name = catalogName(row.OBJECT_NAME);
    const group = grouped.get(name);
    if (group === undefined) grouped.set(name, [row]);
    else group.push(row);
  }
  return grouped;
}

/** One relation's detail, from its rows of the three detail reads. */
function detailOf(
  path: readonly string[],
  columns: readonly Readonly<Record<string, unknown>>[],
  indexRows: readonly Readonly<Record<string, unknown>>[],
  foreignKeys: readonly Readonly<Record<string, unknown>>[],
): ObjectDetail {
  const indexes = new Map<string, { name: string; columns: string[]; unique: boolean }>();
  for (const row of indexRows) {
    const name = catalogName(row.INDEX_NAME);
    let index = indexes.get(name);
    if (index === undefined) {
      index = { name, columns: [], unique: Number(row.UNIQUE_FLAG) === 1 };
      indexes.set(name, index);
    }
    // An index on an expression has no key column, so its one row's column is NULL.
    if (row.COLUMN_NAME !== null && row.COLUMN_NAME !== undefined) index.columns.push(catalogName(row.COLUMN_NAME));
  }
  return {
    path: [...path],
    columns: columns.map(columnOf),
    indexes: [...indexes.values()],
    foreignKeys: foreignKeys.map((row) => ({
      columnName: catalogName(row.COLUMN_NAME),
      referencedTable: catalogName(row.REFERENCED_TABLE),
      referencedColumn: catalogName(row.REFERENCED_COLUMN),
    })),
  };
}

/** The details of the relations of `kind` `scope` names under `params`, in four reads, ordered by path. */
async function readDetails(
  read: CatalogReader,
  container: readonly string[],
  kind: string,
  scope: DetailScope,
  params: readonly unknown[],
): Promise<{ readonly targets: readonly string[]; readonly details: (names: readonly string[]) => ObjectDetail[] }> {
  const statements = detailStatements(kind, scope);
  const targets = (await read(statements.target, params, CATALOG_BYTE_LIMIT)).map((row) =>
    catalogName(row.OBJECT_NAME),
  );
  if (targets.length === 0) return { targets, details: () => [] };
  const columns = byObject(await read(statements.columns, params, CATALOG_BYTE_LIMIT));
  const indexes = byObject(await read(statements.indexes, params, CATALOG_BYTE_LIMIT));
  const foreignKeys = byObject(await read(statements.foreignKeys, params, CATALOG_BYTE_LIMIT));
  return {
    targets,
    details: (names) =>
      names
        .map((name) =>
          detailOf([...container, name], columns.get(name) ?? [], indexes.get(name) ?? [], foreignKeys.get(name) ?? []),
        )
        .sort((left, right) => comparePaths(left.path, right.path)),
  };
}

/**
 * One object's columns, indexes and foreign keys. Only a relation has any; every other kind answers an empty detail
 * and reads nothing.
 *
 * @throws {QueryError} For a path its kind does not admit, and for a relation the catalog does not hold, naming it.
 */
export async function describeObject(
  read: CatalogReader,
  path: readonly string[],
  kind: string,
): Promise<ObjectDetail> {
  const spec = declaredKind(kind);
  assertObjectPathShape(spec, path);
  if (spec.hasColumns !== true) return { path: [...path], columns: [], indexes: [], foreignKeys: [] };
  const name = path[path.length - 1] as string;
  const { targets, details } = await readDetails(read, [], kind, "one", [name]);
  if (targets.length === 0) throw new QueryError(`Firebird holds no ${kind} named "${name}".`);
  const [detail] = details(targets);
  return { ...(detail as ObjectDetail), path: [...path] };
}

/** The truncation sentence of a bulk column read the caller bounded: a copy of Studio's own sentence. */
function callerBoundTruncationReason(limit: number): string {
  return `the bulk column read was bounded at ${limit} object${limit === 1 ? "" : "s"} by its caller`;
}

/**
 * Every relation of one kind's detail, in four reads whatever their number. The bound is the caller's and never
 * invented: the target set reads `limit + 1` relations, the one past the bound is dropped, and `truncated` carries the
 * caller's own limit. A kind with no columns answers no detail and reads nothing.
 *
 * @throws {QueryError} For a limit that is not a positive whole number.
 */
export async function describeObjects(
  read: CatalogReader,
  container: readonly string[],
  kind: string,
  limit: number | undefined,
): Promise<ObjectDetailBatch> {
  const spec = declaredKind(kind);
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
    throw new QueryError(`A Firebird bulk column read limit must be a positive whole number, received ${limit}`);
  }
  if (spec.hasColumns !== true) return { details: [] };
  const bounded = limit !== undefined;
  const { targets, details } = await readDetails(
    read,
    container,
    kind,
    bounded ? "bounded" : "all",
    bounded ? [limit + 1] : [],
  );
  if (!bounded || targets.length <= limit) return { details: details(targets) };
  return {
    details: details(targets.slice(0, limit)),
    truncated: { limit, reason: callerBoundTruncationReason(limit) },
  };
}

/** Why a definition's row holds no text, by what the row says of the object. */
function noTextReason(row: Readonly<Record<string, unknown>>, label: string): string {
  if (typeof row.ENGINE_NAME === "string" && row.ENGINE_NAME.trim() !== "") {
    return `This ${label} is external: the engine ${catalogName(row.ENGINE_NAME)} runs its body, which is code outside the database.`;
  }
  if (Number(row.LEGACY_FLAG) === 1) {
    return `This ${label} is a legacy external function (UDF) declared from a library: its body is code outside the database.`;
  }
  return `Firebird holds no source text for this ${label}: the database keeps only its compiled form.`;
}

/**
 * Holds the trigger the catalog answered to the relation `path` names before its name, or to none for a path of the
 * name alone.
 *
 * @throws {QueryError} Where the trigger fires on another relation than the path names, or on one the path does not.
 */
function checkTriggerParent(row: Readonly<Record<string, unknown>>, path: readonly string[], name: string): void {
  const parent = row.PARENT === null || row.PARENT === undefined ? null : catalogName(row.PARENT);
  const named = path.length === 2 ? (path[0] as string) : null;
  if (parent === named) return;
  throw new QueryError(
    named === null
      ? `Firebird holds no trigger named "${name}" that fires on no relation.`
      : `Firebird holds no trigger named "${name}" on ${named}.`,
  );
}

/**
 * One object's definition, as its author wrote it: one part, its `origin` `stored` and its `form` `partial`, since
 * Firebird keeps a view's query and a routine's or a trigger's body, never the whole CREATE statement. A text longer
 * than the read's bound is cut there and says so; a routine or a trigger with no text answers why, as the part's
 * sentence.
 *
 * @throws {QueryError} For a kind with no stored source, a path its kind does not admit, and an object the catalog does
 *   not hold, naming it.
 */
export async function readObjectSource(
  read: CatalogReader,
  path: readonly string[],
  kind: string,
): Promise<ObjectSourceDocument> {
  const spec = declaredKind(kind);
  const language = spec.sourceLanguage;
  if (language === null) throw new QueryError(`Firebird declares no readable source for the kind "${kind}".`);
  assertObjectPathShape(spec, path);
  const name = path[path.length - 1] as string;
  const [row] = await read(sourceStatement(kind), [name], SOURCE_BYTE_LIMIT);
  if (row === undefined) throw new QueryError(`Firebird holds no ${kind} named "${name}".`);
  if (spec.attachedTo !== null) checkTriggerParent(row, path, name);

  const part = { id: "definition", label: "Definition" };
  const label = spec.label.toLowerCase();
  if (typeof row.TEXT !== "string")
    return { path: [...path], kind, parts: [{ ...part, unavailable: noTextReason(row, label) }] };
  if (row.TEXT.trim() === "") {
    return {
      path: [...path],
      kind,
      parts: [{ ...part, unavailable: `Firebird answered an empty definition for this ${label}.` }],
    };
  }
  const length = Number(row.TEXT_LENGTH);
  const truncated =
    length > SOURCE_CHARACTER_LIMIT
      ? {
          truncated: {
            limit: SOURCE_CHARACTER_LIMIT,
            reason: `Firebird stores this definition as a text of ${length} characters, and this provider reads at most the first ${SOURCE_CHARACTER_LIMIT}, so only those are shown.`,
          },
        }
      : {};
  return {
    path: [...path],
    kind,
    parts: [{ ...part, text: row.TEXT, language, form: "partial", origin: "stored", ...truncated }],
  };
}
