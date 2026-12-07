/**
 * The Trino object surface (issue #789)
 *
 * The statements, the row shapes and the pure derivations behind `listContainers`,
 * `countObjects`, `listObjects` and `describeObject`. The four reads themselves live on
 * the provider's record; nothing here holds a transport, so every function below is a
 * pure function of the object model and a path.
 *
 * Trino is the THIRD two-level engine in #789, after SQL Server and DuckDB, and the two
 * levels are as real as a two-level engine gets: a CATALOG is a named connector
 * configuration rather than a database, so one Trino session addresses an Iceberg lake, a
 * PostgreSQL server and a generated `tpch` dataset side by side, each holding schemas
 * holding objects. Nothing in the model below is per catalog except the statements' own
 * catalog segment, which is the point: `information_schema` is PER CATALOG here, so a
 * query against one catalog's copy says nothing whatsoever about another's.
 * Listing the schemas of a Hive or Iceberg catalog walks its metastore, so Studio asks for
 * the session's default catalog alone below the top level on a page load and leaves the
 * other catalogs for the tree to read when opened.
 *
 * Everything below was measured against a live Trino 476 on 2026-09-11, with the `memory`
 * and `tpch` catalogs the repo's `database-compose.yml` configures plus an `iceberg`
 * catalog on an Apache Hive 4.0.1 standalone metastore, which is the only catalog type
 * this release will create a materialized view on: the Iceberg JDBC catalog answers
 * `createMaterializedView is not supported for Iceberg JDBC catalogs` and the REST catalog
 * answers the same for REST.
 *
 * Five measured facts shape every statement here, and four of them produce a wrong answer
 * rather than a failure if forgotten:
 *
 * - **A MATERIALIZED VIEW IS `table_type = 'BASE TABLE'`.** Measured: with
 *   `iceberg.warehouse.order_totals` a materialized view,
 *   `iceberg.information_schema.tables` reports it as an ordinary BASE TABLE beside
 *   `orders`. A table count taken from `table_type` alone therefore counts it twice over
 *   the two kinds and draws the same object under Tables AND under Materialized Views. The
 *   anti-join in {@link relationScopeSql} is what removes it, and the materialized views
 *   are read from their own catalog rather than from `information_schema`, so neither
 *   source can lose a row the other holds.
 * - **AN UNFILTERED `system.metadata.materialized_views` READ FAILS IF ANY CATALOG ON THE
 *   CLUSTER CANNOT LIST ITS OWN.** Measured against a deliberately broken Iceberg catalog:
 *   `SELECT * FROM system.metadata.materialized_views` answers
 *   `Error listing materialized views for catalog brokenice: Failed to connect: ...` while
 *   the same read filtered to one healthy catalog answers its row. So `catalog_name = ...`
 *   here is isolation and not an optimisation: without it one misconfigured catalog
 *   anywhere on a shared cluster empties the Materialized Views folder of every catalog.
 * - **`table_type` IS `BASE TABLE` OR `VIEW`, AND AN UNKNOWN SPELLING IS MADE LOUD.**
 *   Standing ruling 5a (#789): Task 10 derived a vocabulary from its own fixture and a
 *   spelling the engine can produce fell out of the count AND the listing at once, so
 *   ruling 5f still held while the object was invisible. The `CASE` in
 *   {@link objectCountsSql} has an ELSE arm that labels anything else `unknown:<type>`,
 *   which is a kind id no provider declares, so {@link applyKindCounts} raises naming the
 *   spelling instead of dropping it.
 * - **A FUNCTION IS ADDRESSED BY NAME AND ARGUMENT TYPES.** Measured: `plus_one(bigint)`
 *   and `plus_one(double)` coexist in one schema, so a bare name gives two objects one
 *   address. Standing ruling 2 (#789) calls for the engine's own disambiguated form, which
 *   here is the `Argument Types` column of `SHOW FUNCTIONS`.
 * - **THERE IS NO CATALOG-WIDE FUNCTION LISTING.** `SHOW FUNCTIONS FROM <catalog>.<schema>`
 *   is the whole surface: it takes a schema, it cannot be aliased (its columns are
 *   `Function` and `Argument Types`, with spaces), and it cannot be wrapped in a subquery -
 *   measured, `SELECT * FROM (SHOW FUNCTIONS FROM memory.app)` is a syntax error. So a
 *   catalog-level function count is answered `{ unavailable }` with that sentence rather
 *   than by fanning `SHOW FUNCTIONS` out over every schema in the catalog, which on a Hive
 *   or Iceberg catalog is an unbounded number of full HTTP exchanges.
 *
 * There is NO identifier interpolation risk left open here: every catalog and schema
 * segment reaches a statement through {@link quoteIdentifier} or {@link quoteLiteral}, both
 * of which double the quote character they protect.
 */

import type { ColumnSchema, DatabaseObject, KindCount, ObjectDetail } from "@libredb/provider-sdk/calls";
import { composeObjectModel } from "@libredb/provider-sdk/compose";
import type {
  ContainerLevel,
  ComposedObjectKind,
  ComposedObjectModel,
  ObjectModel,
} from "@libredb/provider-sdk/manifest";
import manifest from "../libredb-provider.json" with { type: "json" };
import { TrinoQueryError } from "./errors";
import { TRINO_METADATA_SCHEMA, TRINO_UNKNOWN_TEXT } from "./introspect";
import { TrinoTransportError, type TrinoRow } from "./transport";

/**
 * The object model the manifest states, which the host reads and the package's reads are handed: two container
 * levels, a catalog and the schema inside it, either of which a container path may stop at (`containerPathShapes`
 * `prefixes`), and four kinds, a table, a view, a materialized view and a function. Which paths this engine accepts is
 * the model's `containerPathShapes`, which the object routes read too (#1147).
 */
export const TRINO_OBJECT_MODEL: ComposedObjectModel = composeObjectModel(manifest.engines[0].objects as ObjectModel);

// ============================================================================
// Quoting
// ============================================================================

/** One identifier, quoted the way Trino quotes them, with embedded quotes doubled. */
function quoteIdentifier(identifier: string): string {
  return `"${identifier.replace(/"/g, '""')}"`;
}

/** One string literal, with embedded apostrophes doubled. */
function quoteLiteral(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

// ============================================================================
// The kind vocabulary, derived from the ENGINE
// ============================================================================

/** The kind id a function is declared and addressed under. */
export const TRINO_FUNCTION_KIND = "function";

/** The kind id a materialized view is declared and addressed under. */
export const TRINO_MATERIALIZED_VIEW_KIND = "materialized_view";

/**
 * Every `information_schema.tables.table_type` this provider has a kind for.
 *
 * Derived from the ENGINE and not from a fixture (standing ruling 5a, #789). Trino's
 * `information_schema` is generated by the coordinator rather than by a connector, and it
 * emits exactly these two spellings for every catalog of every connector: measured across
 * `tpch` (72 rows, all BASE TABLE), `memory` (a table and a view) and `iceberg` (a table, a
 * materialized view and the connector's own `system.iceberg_tables`, all BASE TABLE).
 *
 * The guard against this record going stale is not a live probe - the provider's tests
 * replay captured pages rather than reaching a cluster - but the ELSE arm of
 * {@link objectCountsSql}, which labels an unmodelled spelling `unknown:<type>` so
 * {@link applyKindCounts} raises naming it. A spelling this record does not hold is
 * therefore reported, not dropped.
 */
const TRINO_TABLE_TYPE_KINDS: Readonly<Record<string, string>> = {
  "BASE TABLE": "table",
  VIEW: "view",
};

/** The `table_type` spellings one relation kind is read from, or a refusal naming the kind. */
function tableTypesFor(kind: string): readonly string[] {
  const types = Object.keys(TRINO_TABLE_TYPE_KINDS).filter((type) => TRINO_TABLE_TYPE_KINDS[type] === kind);
  if (types.length === 0) {
    throw new TrinoQueryError(`Trino declares the kind "${kind}" but no information_schema table_type answers for it`);
  }
  return types;
}

// ============================================================================
// Container statements
// ============================================================================

/**
 * One catalog's schemas.
 *
 * `information_schema` itself is excluded, the same exclusion the schema tree read already makes
 * through {@link TRINO_METADATA_SCHEMA}: every catalog carries one, it holds only the eight
 * generated metadata relations, and a schema folder for it would open onto the tree's own
 * plumbing in every catalog on the cluster.
 *
 * NOTHING ELSE is excluded, and that is deliberate. A connector may publish a schema of its
 * own - measured, an Iceberg catalog carries `system` holding `iceberg_tables` - and a name
 * denylist is exactly the boundary #424 found cannot be maintained (`docs/providers/duckdb.md`
 * records the same conclusion for a read-only denylist). Those schemas are real and
 * queryable, so they are listed.
 */
export function trinoSchemaListSql(catalog: string): string {
  return [
    'SELECT schema_name AS "schemaName"',
    `FROM ${quoteIdentifier(catalog)}.information_schema.schemata`,
    `WHERE schema_name <> ${quoteLiteral(TRINO_METADATA_SCHEMA)}`,
    "ORDER BY schema_name",
  ].join(" ");
}

// ============================================================================
// Count and listing statements
// ============================================================================

/**
 * One container as the two statements below address it: a catalog, and a schema when the
 * caller named one.
 *
 * Both fields are read BY LEVEL and never by position - standing ruling 5g (#789) - and the
 * type carries `schema?` rather than a depth number so a statement builder cannot ask the
 * wrong question of it.
 */
export interface TrinoContainer {
  readonly catalog: string;
  readonly schema?: string;
}

/** The materialized-view catalog, filtered to one catalog and optionally to one schema. */
function materializedViewFilter(container: TrinoContainer): string {
  const schema = container.schema === undefined ? "" : ` AND schema_name = ${quoteLiteral(container.schema)}`;
  return `catalog_name = ${quoteLiteral(container.catalog)}${schema}`;
}

/**
 * The `information_schema.tables` rows in scope, with every materialized view removed.
 *
 * The anti-join is the whole point. A materialized view is reported here as
 * `table_type = 'BASE TABLE'` (measured), so without it `order_totals` is counted as a
 * table AND as a materialized view, and the tree draws it in both folders. Removing it here
 * rather than by name in the caller is what makes the count and the listing agree by
 * construction, which is standing ruling 5f (#789) discharged structurally: both statements
 * below are built from this one scope.
 */
function relationScopeSql(container: TrinoContainer): string {
  const schema = container.schema === undefined ? "" : ` AND t.table_schema = ${quoteLiteral(container.schema)}`;
  return [
    `FROM ${quoteIdentifier(container.catalog)}.information_schema.tables t`,
    `WHERE t.table_schema <> ${quoteLiteral(TRINO_METADATA_SCHEMA)}${schema}`,
    "AND NOT EXISTS (SELECT 1 FROM system.metadata.materialized_views mv",
    `WHERE mv.catalog_name = ${quoteLiteral(container.catalog)}`,
    "AND mv.schema_name = t.table_schema AND mv.name = t.table_name)",
  ].join(" ");
}

/**
 * The `CASE` that turns a `table_type` into a declared kind id.
 *
 * The ELSE arm is the guard standing ruling 5a (#789) asks for: an unmodelled spelling
 * becomes `unknown:<type>`, which is a kind id no declaration holds, so
 * {@link applyKindCounts} raises NAMING it. The silent alternative - a `WHERE table_type IN
 * (...)` that simply drops the row - would take the object out of the count and out of the
 * listing together, leaving ruling 5f satisfied while the object is invisible in the tree.
 */
function kindCaseSql(): string {
  const arms = Object.entries(TRINO_TABLE_TYPE_KINDS).map(
    ([type, kind]) => `WHEN ${quoteLiteral(type)} THEN ${quoteLiteral(kind)}`,
  );
  return `CASE t.table_type ${arms.join(" ")} ELSE ${quoteLiteral("unknown:")} || t.table_type END`;
}

/**
 * Every relation kind counted in ONE round trip, materialized views included.
 *
 * Two arms rather than one, because the two sources are genuinely different catalogs and
 * either can hold a row the other does not: `system.metadata.materialized_views` is the
 * coordinator asking each connector for its materialized views, while
 * `information_schema.tables` is the coordinator asking for its tables. Reading the
 * materialized views out of `information_schema` by anti-joining the OTHER way round would
 * lose every materialized view on a connector that does not publish them as tables.
 *
 * The `function` kind is deliberately NOT here: `SHOW FUNCTIONS` is a statement rather than
 * a relation and cannot be part of a `UNION ALL` - measured,
 * `SELECT * FROM (SHOW FUNCTIONS FROM memory.app)` is a syntax error.
 */
export function trinoObjectCountsSql(container: TrinoContainer, withMaterializedViews: boolean): string {
  const arms = [`SELECT ${kindCaseSql()} AS kind ${relationScopeSql(container)}`];
  if (withMaterializedViews) {
    arms.unshift(
      `SELECT ${quoteLiteral(TRINO_MATERIALIZED_VIEW_KIND)} AS kind FROM system.metadata.materialized_views WHERE ${materializedViewFilter(container)}`,
    );
  }
  return `SELECT kind AS "kind", count(*) AS "n" FROM ( ${arms.join(" UNION ALL ")} ) GROUP BY kind`;
}

/** One relation kind's objects in one container: the schema that holds each, and its name. */
export function trinoRelationListSql(container: TrinoContainer, kind: string): string {
  const types = tableTypesFor(kind).map(quoteLiteral).join(", ");
  return [
    'SELECT t.table_schema AS "schemaName", t.table_name AS "objectName"',
    relationScopeSql(container),
    `AND t.table_type IN (${types})`,
  ].join(" ");
}

/** Every materialized view in one container, from the one catalog that publishes them. */
export function trinoMaterializedViewListSql(container: TrinoContainer): string {
  return [
    'SELECT schema_name AS "schemaName", name AS "objectName"',
    "FROM system.metadata.materialized_views",
    `WHERE ${materializedViewFilter(container)}`,
  ].join(" ");
}

/**
 * Every catalog-stored function in ONE schema.
 *
 * A `SHOW` statement and not a projection, because there is no relation to project:
 * `information_schema` holds eight views on this engine and none of them is a routine
 * catalog, and `system.jdbc.procedures` is EMPTY: `SELECT count(*)` over the whole table
 * answers 0 while `SHOW FUNCTIONS FROM memory.app` answers a row for every function this
 * repository's fixture creates (re-measured on 476, 2026-09-13, with that fixture applied).
 * The emptiness of the WHOLE TABLE is what is stated here, rather than a row count against
 * one schema, because a per-schema count goes stale the moment the fixture gains a function
 * and this sentence counts nothing (#789). The column names below therefore cannot be
 * aliased, which is why
 * {@link TRINO_FUNCTION_COLUMNS} spells them with their spaces.
 */
export function trinoFunctionListSql(catalog: string, schema: string): string {
  return `SHOW FUNCTIONS FROM ${quoteIdentifier(catalog)}.${quoteIdentifier(schema)}`;
}

/**
 * The target set of one bulk read: every object of one kind in one container, in the
 * cluster's own order, optionally cut (#789).
 *
 * The same listing statement the folder reads, from whichever of the two catalogs publishes
 * that kind, with an `ORDER BY` and an optional `LIMIT` added. The listings deliberately
 * carry no `ORDER BY` of their own, because four kinds are read from three sources that
 * cannot share one sort clause and the ordering is done over the produced PATH instead; a
 * BOUND needs one all the same, or two calls could keep different subsets.
 *
 * That sort runs under the cluster's own varchar comparison, which is the UTF-8 BYTE order:
 * measured on 476, `U&'\+00E000' < U&'\+01F600'` is true, bytes `ee 80 80` below
 * `f0 9f 98 80`, where a JavaScript sort puts the surrogate `0xD83D` first. So the
 * MEMBERSHIP of a bounded cut is the cluster's and the ORDER of the answer is ours.
 *
 * The limit is INTERPOLATED rather than bound, because this transport sends a statement as
 * text and has no parameter channel at all; it is safe by construction, since the caller's
 * value is refused unless it is a positive whole number.
 */
export function trinoObjectTargetSql(container: TrinoContainer, kind: string, limit?: number): string {
  const listing =
    kind === TRINO_MATERIALIZED_VIEW_KIND
      ? trinoMaterializedViewListSql(container)
      : trinoRelationListSql(container, kind);
  return `${listing} ORDER BY "schemaName", "objectName"${limit === undefined ? "" : ` LIMIT ${limit}`}`;
}

/**
 * Every target object's columns in ONE statement, which is {@link trinoObjectColumnsSql}
 * with the schema-and-name equality replaced by a join against the target set.
 *
 * A JOIN and not a `(schema, name) IN (...)` tuple test: both are accepted on 476
 * (measured), and the join is the one whose output order is the coordinator's rather than
 * the semi-join's. The join is on BOTH segments, never on the name alone, because a
 * CATALOG-level container spans every schema under it and two schemas holding a table of
 * one name is the ordinary case.
 *
 * The columns come from `information_schema.columns` for a MATERIALIZED VIEW too, while the
 * target for that kind comes from `system.metadata.materialized_views`: the two catalogs are
 * genuinely different, and only the second publishes a materialized view as one.
 */
export function trinoBulkColumnsSql(container: TrinoContainer, kind: string, limit?: number): string {
  return [
    'SELECT c.table_schema AS "schemaName", c.table_name AS "objectName", c.column_name AS "columnName",',
    'c.data_type AS "dataType", c.is_nullable AS "isNullable"',
    `FROM ${quoteIdentifier(container.catalog)}.information_schema.columns c`,
    `JOIN (${trinoObjectTargetSql(container, kind, limit)}) tgt`,
    'ON tgt."schemaName" = c.table_schema AND tgt."objectName" = c.table_name',
    "ORDER BY c.table_schema, c.table_name, c.ordinal_position",
  ].join(" ");
}

/**
 * ONE object's detail, from `information_schema.columns` rows, for BOTH reads (#789).
 *
 * One mapper and not two, because two are two chances for `describeObjects` to spell a
 * column differently from `describeObject` over the same object, and nothing downstream
 * compares the two answers.
 *
 * There are NO indexes and NO foreign keys to read, in any catalog of any connector: Trino's
 * `information_schema` holds eight views and neither `table_constraints` nor
 * `key_column_usage` is among them, which is the same measurement `declaresForeignKeys:
 * false` rests on (#414). Both arrays are therefore empty by construction rather than by
 * omission.
 */
export function objectDetailFromRows(path: readonly string[], rows: readonly TrinoRow[]): ObjectDetail {
  const columns: ColumnSchema[] = rows.flatMap((row) => {
    const name = readIdentifier(row.columnName);
    if (name === null) return [];
    return [
      {
        name,
        type: readIdentifier(row.dataType) ?? TRINO_UNKNOWN_TEXT,
        // `information_schema.is_nullable` is the ANSI varchar 'YES'/'NO' here rather than a
        // boolean, measured on 476.
        nullable: row.isNullable === "YES",
        // Trino declares no key of any sort, so no column is ever primary. A `false` here is
        // the engine's answer and not a default this file chose (#414).
        isPrimary: false,
      },
    ];
  });

  return { path: [...path], columns, indexes: [], foreignKeys: [] };
}

/**
 * One comparable spelling of an object's address INSIDE a catalog.
 *
 * A NUL separator, which no Trino identifier can carry: a printable one would let a schema
 * called `a.b` holding `c` collide with a schema called `a` holding `b.c`, and a bulk read
 * grouped by a colliding key answers one object another object's columns.
 */
export function objectKey(schema: string, name: string): string {
  return `${schema}\u0000${name}`;
}

/** One relation's columns, in declared order. A materialized view answers here too (measured). */
export function trinoObjectColumnsSql(catalog: string, schema: string, name: string): string {
  return [
    'SELECT column_name AS "columnName", data_type AS "dataType", is_nullable AS "isNullable"',
    `FROM ${quoteIdentifier(catalog)}.information_schema.columns`,
    `WHERE table_schema = ${quoteLiteral(schema)} AND table_name = ${quoteLiteral(name)}`,
    "ORDER BY ordinal_position",
  ].join(" ");
}

// ============================================================================
// Row shapes
// ============================================================================

/** The `SHOW FUNCTIONS` column names, which carry spaces and cannot be aliased. */
export const TRINO_FUNCTION_COLUMNS = { name: "Function", argumentTypes: "Argument Types" } as const;

export interface KindCountRow {
  kind: unknown;
  n: unknown;
}

/** One identifier as text, or null for a row that cannot be placed and must be skipped. */
export function readIdentifier(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

/**
 * A `count(*)`, which is BIGINT and arrives as a JSON NUMBER on this protocol.
 *
 * No string arm, deliberately: the client protocol renders a bigint as a JSON number and
 * never as text, so an arm for a decimal string would be a branch no payload can reach, and
 * standing ruling 5b (#789) measured that raw lcov will happily report such an arm as
 * covered while it is dead. Anything that is not a finite number is `undefined`, which
 * leaves the kind at whatever it was seeded with rather than turning it into the NaN that
 * `Number(null)` and friends produce.
 */
function readCount(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

// ============================================================================
// Derivations over the declaration
// ============================================================================

/**
 * The container levels this engine declares: at most two, which the manifest's schema holds, so the list is the depth.
 *
 * Every derivation below starts here rather than from a length or an index, which is
 * standing ruling 5g (#789) in its general form: NEVER index `path` or `container`
 * positionally, anywhere, for anything. All three spellings the ruling names are wrong on
 * this engine rather than merely potentially wrong, because Trino declares two levels: a
 * hardcoded `container.length !== 1` refuses every valid schema path, `path[1]` is the
 * SCHEMA and not the object name, and `path[0]` is the CATALOG and not the schema.
 */
function declaredLevels(model: ComposedObjectModel): readonly ContainerLevel[] {
  return model.containerLevels;
}

/**
 * The container segments of a path, keyed by the LEVEL each one belongs to.
 *
 * This is what replaces `container[0]` and `path[1]`: a caller asks for `catalog` or
 * `schema` BY NAME, so a level added, removed or reordered moves every read with it.
 */
function containerSegments(
  model: ComposedObjectModel,
  path: readonly string[],
): Partial<Record<ContainerLevel["id"], string>> {
  const levels = declaredLevels(model);
  return Object.fromEntries(
    path.slice(0, levels.length).map((segment, index) => [levels[index].id, segment]),
  ) as Partial<Record<ContainerLevel["id"], string>>;
}

/**
 * The segment one declared level carries, or a refusal naming the level.
 *
 * Every caller that needs a segment goes through this rather than through a non-null
 * assertion, because an `undefined` reaching a statement builder does not fail here: it
 * interpolates as the four characters `undefined` and asks the cluster about a catalog
 * called `undefined`, which answers `Catalog 'undefined' not found` - a sentence about
 * neither the level nor the path. The case is reachable without a bug in this file: a
 * provider that copied it and declared only a `catalog` level would have no schema segment
 * at all.
 */
function requiredSegment(segments: Partial<Record<ContainerLevel["id"], string>>, level: ContainerLevel["id"]): string {
  const segment = segments[level];
  if (segment === undefined) {
    throw new TrinoQueryError(`Trino declares no ${level} level to read this path's segment from`);
  }
  return segment;
}

/**
 * The catalog segment of a listing parent, read as a tree CURSOR and not as an address.
 *
 * `listContainers()` takes a parent to say where in the tree to list, and the route holds a
 * parent to the depth ceiling alone. `containerPathShapes` governs the paths an object read
 * ADDRESSES, so running `assertContainerPathShape` here would refuse a valid `[catalog]` the
 * moment the declaration said `exact`, while the route had already accepted it.
 */
export function parentCatalog(model: ComposedObjectModel, parent: readonly string[]): string {
  return requiredSegment(containerSegments(model, parent), "catalog");
}

/** The one shape a Trino object path takes, spelled for the message in `objectRead()`. */
function shapeList(shapes: readonly string[][]): string {
  return shapes.map((shape) => `[${shape.join(", ")}]`).join(" or ");
}

/**
 * The container paths the model accepts, each the levels it names: every level under `exact`, and each prefix of one
 * level or more under `prefixes`.
 */
function acceptedContainerShapes(model: ComposedObjectModel): readonly (readonly ContainerLevel[])[] {
  const levels = declaredLevels(model);
  if (model.containerPathShapes === "exact") return [levels];
  return levels.map((_, index) => levels.slice(0, index + 1));
}

/**
 * Refuses a container path that is not one of the shapes the model describes, in the words Studio's shared check wrote
 * for the legacy provider: the shapes spelled by their levels' ids.
 */
function assertContainerPathShape(model: ComposedObjectModel, container: readonly string[]): void {
  const shapes = acceptedContainerShapes(model);
  if (shapes.some((shape) => shape.length === container.length)) return;
  const rendered =
    shapes.length === 0
      ? "nothing: this declaration carries no container level"
      : shapes.every((shape) => shape.length === 0)
        ? "empty"
        : shapes.map((shape) => `[${shape.map((level) => level.id).join(", ")}]`).join(" or ");
  throw new TrinoQueryError(`A Trino container path is ${rendered}, received ${JSON.stringify(container)}`);
}

/**
 * One container path resolved into the catalog and, when the caller named one, the schema.
 *
 * It raises rather than reading what it can and carrying on: a container one segment too
 * long would otherwise bind the object's own name as a schema and answer an empty folder
 * that looks exactly like a schema holding nothing.
 */
export function containerRead(model: ComposedObjectModel, container: readonly string[]): TrinoContainer {
  assertContainerPathShape(model, container);
  const segments = containerSegments(model, container);
  const catalog = requiredSegment(segments, "catalog");
  const schema = segments.schema;
  return schema === undefined ? { catalog } : { catalog, schema };
}

/**
 * One object path resolved into the three things a detail read needs, checked first.
 *
 * The name is `path[path.length - 1]` and NEVER `path[2]`, and the container segments come
 * from `containerSegments()` and never from `path[0]` and `path[1]` (standing ruling 5g,
 * #789).
 *
 * A kind declaring `attachedTo` is REFUSED rather than given a fourth segment. Trino holds
 * no object that hangs off another - it has no triggers, no indexes and no constraints of
 * any kind - so producing the shape would draw a folder whose every path resolves to
 * nothing.
 */
export interface TrinoObjectRead {
  readonly catalog: string;
  readonly schema: string;
  readonly name: string;
}

export function objectRead(
  model: ComposedObjectModel,
  spec: ComposedObjectKind,
  path: readonly string[],
): TrinoObjectRead {
  if (spec.attachedTo !== null) {
    throw new TrinoQueryError(
      `Trino holds no object attached to another, so the kind "${spec.id}" cannot declare attachedTo "${spec.attachedTo}"`,
    );
  }
  // `level.id`, the field the segments below are resolved by, which the container path refusal spells too.
  const shape = [...declaredLevels(model).map((level) => level.id), "name"];
  if (path.length !== shape.length) {
    throw new TrinoQueryError(`A Trino "${spec.id}" path is ${shapeList([shape])}, received ${JSON.stringify(path)}`);
  }
  const segments = containerSegments(model, path);
  return {
    catalog: requiredSegment(segments, "catalog"),
    schema: requiredSegment(segments, "schema"),
    name: path[path.length - 1],
  };
}

// ============================================================================
// Count assembly
// ============================================================================

/**
 * Every declared kind seeded at zero, before any row is read.
 *
 * Seeding is what makes "this engine has this kind and this container holds none" render as
 * a 0 badge. Building the record from the answered rows alone would leave the kind out
 * entirely, and an absent kind already means something else and stronger: the engine has no
 * such concept, so the tree draws no folder at all.
 */
export function seedZeroCounts(kinds: readonly ComposedObjectKind[]): Record<string, KindCount> {
  return Object.fromEntries(kinds.map((kind) => [kind.id, { count: 0 } as KindCount]));
}

/**
 * Overwrites the seeded zeros with what the `UNION ALL` actually answered, and RAISES on a
 * kind the declaration does not hold.
 *
 * That raise is the whole guard behind {@link TRINO_TABLE_TYPE_KINDS}. It fires on two
 * different defects with one sentence: an `information_schema` `table_type` this provider
 * has no kind for, which arrives labelled `unknown:<type>` from the `CASE`'s ELSE arm, and a
 * kind the statement can produce that `objectKinds` stopped declaring. Both would otherwise
 * be dropped silently, which standing ruling 5a (#789) names as the worst shape of defect
 * this epic has: the count and the listing lose the same rows together, so ruling 5f still
 * holds while the object is missing from the tree.
 *
 * `Object.hasOwn` and not `in`: a kind id is an OPEN string, so `counts["toString"]` answers
 * a function off the prototype chain and a catalog row spelled `toString` would be accepted
 * as declared (standing ruling 5g, #789).
 */
export function applyKindCounts(counts: Record<string, KindCount>, rows: readonly KindCountRow[]): void {
  for (const row of rows) {
    const kind = readIdentifier(row.kind);
    if (kind === null) continue;
    if (!Object.hasOwn(counts, kind)) {
      throw new TrinoQueryError(
        `Trino counted objects under "${kind}", which this provider does not declare as an object kind (#789)`,
      );
    }
    const measured = readCount(row.n);
    // An unreadable count is left at whatever it was seeded with rather than coerced through
    // `Number(undefined)`, which is NaN and renders as a blank badge.
    if (measured !== undefined) counts[kind] = { count: measured };
  }
}

// ============================================================================
// Row mapping and ordering
// ============================================================================

/**
 * One catalog row as the object it addresses.
 *
 * The SCHEMA comes from the row rather than from the container, which is load-bearing at
 * the catalog level where one listing spans every schema in the catalog.
 *
 * The path is CONSTRUCTED here, which standing ruling 5g (#789) names as the one place a
 * position is legitimately written rather than derived - and it still has to be written in
 * the DECLARED order, because `objectRead()` reads the same path back by level.
 */
export function listedObject(
  model: ComposedObjectModel,
  catalog: string,
  kind: string,
  schema: string,
  segment: string,
  name: string,
): DatabaseObject {
  const segments: Record<ContainerLevel["id"], string> = { catalog, schema };
  const path = [...declaredLevels(model).map((level) => segments[level.id]), segment];
  return { path, name, kind };
}

/**
 * A function's own path segment: the name with its argument types, `plus_one(bigint)`.
 *
 * Standing ruling 2 (#789) asks for the engine's own identifier WITHIN its container, and
 * on Trino a name alone is not one: measured on 476, `plus_one(bigint)` and
 * `plus_one(double)` coexist in `memory.app`, so a bare `plus_one` gives two objects one
 * address. `SHOW FUNCTIONS` publishes the argument types as a rendered list and nothing
 * else identifies an overload, so the segment is built from it.
 *
 * The types and never the parameter names, which is the same rule PostgreSQL's segment
 * follows: overload resolution never depends on a parameter name, so carrying one would
 * make the identity change when somebody renames an argument. `SHOW FUNCTIONS` publishes no
 * parameter names at all, so on this engine the honest form is also the only available one.
 */
export function functionSegment(name: string, argumentTypes: string): string {
  return `${name}(${argumentTypes})`;
}

// ============================================================================
// The source read (#789)
// ============================================================================

/**
 * The one part id every Trino source document carries.
 *
 * Provider-local, and core reads it as an identity WITHIN ONE DOCUMENT and for nothing else
 * (#789). Trino answers exactly one text per object: there is no spec-and-body split here,
 * because the engine holds no object whose definition comes in two pieces.
 */
export const TRINO_SOURCE_PART_ID = "definition";

export interface TrinoSourceStatement {
  /** The object keyword `SHOW CREATE` takes: `TABLE`, `VIEW`, `MATERIALIZED VIEW`, `FUNCTION`. */
  readonly object: string;
  /** The reply's only column, which is also the part's label. */
  readonly column: string;
}

/**
 * The `SHOW CREATE` form one source-bearing kind is read with, and the single column its
 * reply carries.
 *
 * Both halves of each row were MEASURED on trinodb/trino:476 on 2026-09-13, against the
 * `memory` catalog `database-compose.yml` configures and an Iceberg catalog on an Apache
 * Hive 4.0.1 standalone metastore, and all four match what the object-source design
 * predicted. The column names are the engine's own and cannot be aliased, the same property
 * {@link TRINO_FUNCTION_COLUMNS} records for `SHOW FUNCTIONS`: `SHOW CREATE` is a statement
 * rather than a projection, so there is nowhere to put an `AS`.
 *
 * The column is ALSO the part's label, deliberately, rather than a friendlier word of this
 * product's own. It is the engine's own name for the text (design guarantee: a label is the
 * engine's word, rendered as-is), and it makes a wrong column VISIBLE: a reply column
 * spelled wrongly reads as `undefined` and turns a readable definition into a refusal, which
 * passes a whole-statement pin and every count assertion (the epic's recipe rule 6), so
 * binding the label to the same constant puts that mistake in front of a reader.
 */
const TRINO_SOURCE_STATEMENTS: Readonly<Record<string, TrinoSourceStatement>> = {
  table: { object: "TABLE", column: "Create Table" },
  view: { object: "VIEW", column: "Create View" },
  materialized_view: { object: "MATERIALIZED VIEW", column: "Create Materialized View" },
  function: { object: "FUNCTION", column: "Create Function" },
};

/**
 * The statement one kind's source is read with, or a refusal naming the kind.
 *
 * `Object.hasOwn` and not `in`: a kind id is an OPEN string, so `TRINO_SOURCE_STATEMENTS["toString"]`
 * answers a function off the prototype chain and a kind spelled `toString` would be accepted
 * as readable (standing ruling 5g, #789).
 */
export function trinoSourceStatementFor(kind: string): TrinoSourceStatement {
  if (!Object.hasOwn(TRINO_SOURCE_STATEMENTS, kind)) {
    throw new TrinoQueryError(`Trino declares readable source for the kind "${kind}" and no SHOW CREATE form for it`);
  }
  return TRINO_SOURCE_STATEMENTS[kind];
}

/** One object's definition statement, three-part named and every segment quoted. */
export function trinoObjectSourceSql(
  statement: TrinoSourceStatement,
  catalog: string,
  schema: string,
  name: string,
): string {
  return `SHOW CREATE ${statement.object} ${quoteIdentifier(catalog)}.${quoteIdentifier(schema)}.${quoteIdentifier(name)}`;
}

/**
 * The engine's own fault NAME for a Hive-native view that cannot be translated into Trino SQL.
 *
 * DOCUMENTED AND NOT MEASURED HERE, stated in advance rather than reported around. Reaching
 * it needs a `hive` connector catalog holding a view that Hive itself created, which the
 * compose cluster does not configure and which no statement this provider can send will
 * produce. The message it comes with is Trino's own `Failed to translate Hive view '%s': %s`,
 * and that message is what the refusal part carries, untouched in whichever shape it arrives
 * and unprefixed by any word of this product's own.
 *
 * THE NAME AND NOT THE MESSAGE IS WHAT THE BRANCH IS KEYED ON, and the first round of this
 * work had it the other way round. A `startsWith` on the sentence bets on a wording that is
 * demonstrably not uniform on this engine: of the failure replies captured verbatim from 476
 * in `tests/integration/trino-provider.test.ts`, `line 1:1: mismatched input 'SELEKT'.`
 * and `line 1:1: Table 'memory.app.no_such_table' does not exist` carry the source location
 * the analyzer attached, while `This connector does not support creating tables`, thrown by
 * a connector rather than by the analyzer, is bare. Which shape a message takes is a property
 * of where the throw came from, and for THIS branch, the one branch that cannot be reached on
 * any cluster this repository can start, that property is unmeasurable. So a location prefix
 * on the sentence would silently turn the declared refusal back into a raise, which is the
 * exact case the branch exists for.
 *
 * The name is not unmeasurable. `errorName` is on the wire on every failed statement,
 * {@link TrinoTransportError} already carries it as `code` (its own docblock calls it "the
 * engine's stable fault name"), and it does not move when a release rewords a sentence.
 *
 * It is matched on the FAULT and not on the kind, because the fault is what identifies it:
 * only a `view` can produce one today, but a provider that keyed the branch on the kind would
 * have to be edited again the day another one can.
 *
 * Module-private: the only reader is the predicate below, and the tests reach the fault
 * through the verbatim wire payload they serve rather than through this constant.
 */
const TRINO_HIVE_VIEW_TRANSLATION_FAULT = "HIVE_VIEW_TRANSLATION_ERROR";

/**
 * The engine's own translation-failure sentence, or `undefined` for any other failure.
 *
 * Takes the transport's UNMAPPED error, because {@link TrinoTransportError.code} is the thing
 * being read and the record's error mapping discards it: everything in the `engine` category
 * becomes a bare query error carrying the message alone.
 *
 * A failure that is NOT this one is rethrown by the caller rather than dressed as a refusal:
 * a missing object must RAISE (design guarantee 6), and turning every failure into an
 * `unavailable` part would put "the definition cannot be read" in front of a user whose
 * object simply is not there.
 */
export function trinoTranslationRefusal(error: unknown): string | undefined {
  if (!(error instanceof TrinoTransportError)) return undefined;
  return error.code === TRINO_HIVE_VIEW_TRANSLATION_FAULT ? error.message : undefined;
}

/**
 * Why a reply this provider received carries no definition.
 *
 * A DEVIATION from the "engine's own sentence, unprefixed" guarantee, declared rather than
 * smuggled, and it is the same deviation `mssql` and `duckdb` already declared: the read
 * SUCCEEDED, so the engine said nothing to carry. Measured on 476, no `SHOW CREATE` this
 * provider sends answers a blank or a non-text value, so both arms exist for the release
 * that changes that rather than for a shape seen here - and the two are kept apart because
 * they are different facts about the cluster and only one of them is a text at all.
 */
export function trinoUnreadableSourceReason(statement: TrinoSourceStatement, name: string, value: unknown): string {
  const where = `the "${statement.column}" column of SHOW CREATE ${statement.object} for ${name}`;
  if (typeof value === "string") {
    return `Trino answered ${where} with a text holding nothing but whitespace, and an empty definition is not a definition.`;
  }
  return `Trino answered ${where} as ${value === null ? "null" : typeof value} rather than as text.`;
}

// ----------------------------------------------------------------------------
// Overload resolution, which is a signature comparison and not a string compare
// ----------------------------------------------------------------------------

/**
 * The first TOP-LEVEL parenthesis pair, as the offsets of its own two characters, or `null`
 * when the text holds none.
 *
 * QUOTE AWARE, and that is not defensive. Measured on 476: a function whose name holds an
 * open parenthesis renders its definition as
 * `CREATE FUNCTION memory.app."we(ird"(x bigint)`, so the FIRST `(` in the string belongs to
 * the NAME and a scan that took it would read `ird"(x bigint` as the parameter list. The
 * fixture holds that function (`docker/trino-init/01-object-fixture.sql`) so this scan is
 * driven by an object rather than by an argument.
 *
 * A `"` toggles the quoted state, which handles Trino's doubled-quote escape without a case
 * of its own: `""` toggles twice and lands back where it started.
 */
function trinoParenthesisedSpan(text: string): { readonly open: number; readonly close: number } | null {
  let quoted = false;
  let depth = 0;
  let open = -1;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (character === '"') {
      quoted = !quoted;
      continue;
    }
    if (quoted) continue;
    if (character === "(") {
      if (depth === 0) open = index;
      depth += 1;
      continue;
    }
    if (character === ")") {
      depth -= 1;
      if (depth === 0) return { open, close: index };
    }
  }
  return null;
}

/**
 * The text inside the first TOP-LEVEL parentheses, or `null` when the text has none.
 *
 * The OFFSETS are the primitive and this is the slice, because {@link trinoCreateFunctionIdentity} needs
 * what comes BEFORE the list as well and two scanners for one parenthesis pair would be two
 * readings that could disagree about which pair it is.
 */
function trinoParenthesisedList(text: string): string | null {
  const span = trinoParenthesisedSpan(text);
  return span === null ? null : text.slice(span.open + 1, span.close);
}

/**
 * One comma-separated list split at its TOP LEVEL only.
 *
 * The nesting matters on both sides of the comparison below: measured on 476, one argument
 * can read `decimal(10,2)` and another `row("a" bigint,"b" varchar)`, so a split on every
 * comma would turn three arguments into six.
 *
 * THERE IS NO EMPTY-LIST ARM, and its absence is measured rather than an oversight. An early
 * `list.trim() === "" -> []` was written here for the fixture's zero-argument `answer()`, and
 * mutating it away left the whole suite at 137 pass 0 fail: an empty list answers `[""]`
 * instead of `[]`, `[""]` normalises to the empty string, and so does `[]`, so the two are
 * the same signature on BOTH sides of the comparison. A guard for a state that changes no
 * answer is a covered line nothing executes (standing ruling 5b, #789), so it is gone.
 */
function trinoSplitTopLevel(list: string): string[] {
  const parts: string[] = [];
  let quoted = false;
  let depth = 0;
  let start = 0;
  for (let index = 0; index < list.length; index += 1) {
    const character = list[index];
    if (character === '"') quoted = !quoted;
    else if (quoted) continue;
    else if (character === "(") depth += 1;
    else if (character === ")") depth -= 1;
    else if (character === "," && depth === 0) {
      parts.push(list.slice(start, index));
      start = index + 1;
    }
  }
  parts.push(list.slice(start));
  return parts;
}

/**
 * One rendered PARAMETER as its TYPE alone, with the parameter name dropped.
 *
 * `SHOW CREATE FUNCTION` renders `amount decimal(10, 2)` where `SHOW FUNCTIONS` renders
 * `decimal(10,2)`, so the two can only be compared once the name is gone. The name is
 * everything up to the FIRST SPACE, and that single rule is enough because of what Trino 476
 * will not accept, measured on 2026-09-13 rather than assumed:
 *
 * - a name that NEEDS quoting is fine and renders quoted, `"order" bigint` for a reserved
 *   word, and the closing quote is followed by the space this scan stops at;
 * - a name HOLDING a space is refused outright at creation: `CREATE FUNCTION
 *   memory.app.spaced("my arg" bigint) RETURNS bigint RETURN "my arg"` answers
 *   `Internal error`, and so does the same statement with a name holding a comma.
 *
 * So there is no name this rule mis-reads, and a quote-aware scan for the closing quote was
 * written here first and then DELETED: it answered `bigint` for `"order" bigint` exactly as
 * this line does, mutating it away left the whole suite at 137 pass 0 fail, and an arm no
 * payload can reach is reported as covered while dead (standing ruling 5b, #789).
 *
 * `slice(space + 1)` and not a `space === -1` arm, for the same reason: an element with no
 * space at all is not a `name type` pair, `indexOf` answers -1, and `slice(0)` hands back the
 * whole text, which is the best reading available for something this shape. A branch would
 * be one more line no statement can reach.
 */
function trinoParameterType(parameter: string): string {
  const text = parameter.trim();
  return text.slice(text.indexOf(" ") + 1).trim();
}

/**
 * One argument type list reduced to a form the engine's TWO renderings of it agree on.
 *
 * THIS IS THE MEASUREMENT THIS WHOLE FILE'S FUNCTION READ RESTS ON, and it refutes the
 * obvious implementation. `SHOW CREATE FUNCTION` answers one row per overload and carries no
 * `Argument Types` column of its own, so the row belonging to a path segment has to be found
 * by comparing signatures - and the two renderings are NOT the same text. Measured on 476
 * for the fixture's `hard`:
 *
 *     SHOW FUNCTIONS  `Argument Types`  decimal(10,2), array(varchar), row("a" bigint,"b" varchar)
 *     SHOW CREATE     parameter list    amount decimal(10, 2), tags array(varchar), r ROW(a bigint, b varchar)
 *
 * three differences in one signature: a space inside `decimal(10, 2)`, `ROW` in upper case
 * against `row`, and field names quoted on one side and bare on the other. So the comparison
 * is made on a form with the case, the whitespace and the quoting removed, which is what the
 * two renderings do agree on.
 *
 * WHAT THAT COSTS, said plainly rather than left for a reader to find: removing the
 * whitespace also removes the boundary between a ROW field's NAME and its TYPE, so
 * `row(a bigint)` and a hypothetical `row(ab igint)` reduce to the same string. The second
 * is not a type Trino will parse, so no pair of real signatures collides, but the form is
 * lossy and this is where that is written down.
 */
function trinoNormalisedSignature(types: readonly string[]): string {
  return types.map((type) => type.toLowerCase().replace(/[\s"]/g, "")).join(",");
}

/** A `SHOW FUNCTIONS` `Argument Types` cell as the comparable signature above. */
export function trinoArgumentSignature(argumentTypes: string): string {
  return trinoNormalisedSignature(trinoSplitTopLevel(argumentTypes));
}

/**
 * One `Create Function` statement's parameter list AS IT IS WRITTEN, one element per parameter
 * with the parameter NAME dropped, or `null` when no parameter list can be found at all.
 *
 * SEPARATE FROM THE SIGNATURE BELOW BECAUSE THE TWO ARE READ BY DIFFERENT AUDIENCES, and the
 * signature is the wrong thing to show one of them. `trinoNormalisedSignature` lower-cases the
 * text and strips its whitespace and its quotes, which is exactly what lets the engine's two
 * renderings of one signature be compared and is exactly what makes the result unreadable: it
 * removes the boundary between a ROW field's NAME and its TYPE, so the fixture's `hard` shape
 * reduces to `decimal(10,2),array(varchar),row(abigint,bvarchar)`, in which `abigint` names no
 * type Trino will parse. A human who is being told WHICH object was written needs the rendering,
 * and the comparison needs the signature, so this returns the first and
 * {@link trinoCreateSignature} derives the second from it. ONE WRITER for the parameter-list
 * scan, so the string a reader is shown and the string the provider compares can never come from
 * two different readings of one statement.
 */
function trinoCreateArgumentTypes(createStatement: unknown): readonly string[] | null {
  if (typeof createStatement !== "string") return null;
  const list = trinoParenthesisedList(createStatement);
  if (list === null) return null;
  return trinoArgumentTypesIn(list);
}

/**
 * One parenthesised list read as its parameter TYPES, one element per parameter.
 *
 * ONE WRITER, because {@link trinoCreateArgumentTypes} and {@link trinoCreateFunctionIdentity} both need
 * it and they find the list by different routes: the first slices it and the second already holds
 * the offsets of the pair it came from. Two copies of `split, then drop the names` is two readings
 * that can drift, and this file's whole overload comparison rests on them not drifting.
 */
function trinoArgumentTypesIn(list: string): string[] {
  return trinoSplitTopLevel(list).map(trinoParameterType);
}

/**
 * One `Create Function` statement as the comparable signature above, or `null` when its
 * parameter list cannot be found at all.
 */
export function trinoCreateSignature(createStatement: unknown): string | null {
  const types = trinoCreateArgumentTypes(createStatement);
  return types === null ? null : trinoNormalisedSignature(types);
}

// ============================================================================
// The object edit (#789 Phase 3)
// ============================================================================

/**
 * The eleven characters an apply splices into the reader's own text.
 *
 * A CONSTANT and not a literal at the splice site, because three things have to agree about
 * it: the bytes inserted, the `provider` segment that maps them, and the coordinate
 * conversion that has to subtract exactly them. Measured on Trino 476, the reader's text and
 * the sent text differ by these eleven characters and by nothing else.
 */
export const TRINO_REPLACE_CLAUSE = " OR REPLACE";

/**
 * Where ` OR REPLACE` goes, ANCHORED TO THE FIRST TOKEN, or `null` when the first token is
 * not `CREATE` (#789 Phase 3).
 *
 * A GLOBAL REPLACE OF `CREATE` IS THE WRONG IMPLEMENTATION AND THE FIXTURE CONTAINS ITS
 * COUNTEREXAMPLE: a body may hold the word `CREATE` in a string literal or in a column name,
 * and `text.replace("CREATE", ...)` would rewrite whichever came first while
 * `text.replaceAll` would rewrite all of them. The anchor is the FIRST non-whitespace run,
 * and the returned offset is the end of that run, so an apply inserts the clause immediately
 * after the keyword rather than at a position it searched for.
 *
 * Case-insensitive on the keyword, because the comparison is over a token this product did
 * not write. Measured on 476, `SHOW CREATE FUNCTION` always renders it upper case, so the
 * lower-case arm is defensive about a text the READER typed rather than about a text the
 * engine produced, and the reader's text is what is handed in here.
 *
 * THE LEADING-WHITESPACE ARM IS REACHED IN THE PRODUCT AND CHANGES NO OUTCOME THERE, said
 * plainly rather than dressed as a safety net. This runs BEFORE the build's first-line identity
 * check, so an indented submission does reach it and does get a non-zero offset; that submission
 * is then refused anyway, because its first line is not byte-identical to the formatter's. The
 * arm is what keeps the offset correct rather than what keeps anything safe, and the same
 * reasoning is why a `replace("CREATE", ...)` at the splice site is EXTENSIONALLY EQUAL to this
 * anchor for every text that survives the identity check: measured as a mutation, it kills no
 * test, and `replaceAll` kills one.
 */
export function trinoSpliceAt(text: string): number | null {
  const start = text.search(/\S/);
  if (start === -1) return null;
  const end = text.slice(start).search(/\s|$/) + start;
  return text.slice(start, end).toUpperCase() === "CREATE" ? end : null;
}

/**
 * One rendered identifier, or one whole rendered TYPE, in the form Trino's OWN identifier rules
 * make two spellings of one thing equal, and nothing more (#789 Phase 3).
 *
 * THIS EXISTS BECAUSE {@link trinoNormalisedSignature} IS THE WRONG READING FOR AN IDENTITY, and
 * the difference cost a live fork. That form strips EVERY space and EVERY double quote, which is
 * what the two RENDERINGS of one signature demand of the overload resolution and is far more than
 * this engine's identifier rules allow. Measured on trinodb/trino:476 in container `trino-t32r1`
 * on host port 18633 on 2026-09-15, three pairs that reduce to ONE string under that form and
 * COEXIST as two rows in `SHOW FUNCTIONS FROM memory.app`:
 *
 *     rowf(r row("a b" bigint))     beside  rowf(r row("ab" bigint))
 *     rowf(r row("Ab" bigint))      beside  rowf(r row("ab" bigint))
 *     dq(r row("a""b" bigint))      beside  dq(r row(ab bigint))
 *
 * and three pairs that reduce to one string and really ARE one object, each one applied over the
 * other on that container with the row count unchanged:
 *
 *     row(ab bigint)                over    row("ab" bigint)
 *     row(Ab bigint)                over    row("ab" bigint)
 *     memory.app.PLUS_ONE(x bigint) over    memory.app.plus_one(x bigint)
 *
 * So the rule is not "strip the quotes" and it is not "keep the quotes": it is Trino's, which is
 * that an UNDELIMITED identifier folds to lower case and a DELIMITED one is the text between its
 * quotes, with `""` standing for one quote. A delimited identifier whose text is already a legal
 * lower-case bare identifier therefore names exactly what the bare spelling names, and is emitted
 * bare; anything else keeps its delimiters, so `"a b"`, `"Ab"` and `a"b` can never collapse onto
 * `ab`. Whitespace OUTSIDE the quotes is dropped, which is what makes `decimal(10, 2)` and
 * `decimal(10,2)` one string and is the one lossy step left: it also removes the boundary between
 * a ROW field's bare name and its type, so `row(a bigint)` and `row(ab igint)` still reduce to the
 * same text and the second is not a type this engine will parse.
 *
 * `foldQuotedCase` IS THE ONE PLACE THIS ENGINE HAS TWO RULES RATHER THAN ONE, measured rather
 * than assumed. A quoted ROW FIELD name keeps its case, which is what makes `row("Ab" bigint)` a
 * second overload; a quoted FUNCTION name does not, and `CREATE FUNCTION memory.app.casefn(x
 * bigint)` over an existing `memory.app."CaseFn"` answers `ALREADY_EXISTS`, errorCode 12, on the
 * same container. So the name half passes `true` and the type half passes `false`, and a single
 * rule would be wrong for one of them either way.
 *
 * THE DOUBLED-QUOTE ARM IS LOAD BEARING AND ITS POPULATION IS SERVER PRODUCED. `SHOW CREATE
 * FUNCTION memory.app.dq` answers `ROW("a""b" bigint)` verbatim on that container, and a scan
 * that toggled on every quote without pairing them would read it as the two bare identifiers `a`
 * and `b` and emit `ab`, which is a DIFFERENT overload there: the two coexist as two rows.
 *
 * There is no "the closing quote never arrived" arm, and its absence is a consequence of the
 * caller rather than an oversight: every text this reader sees has already been through
 * {@link trinoParenthesisedSpan}, whose scan is quote aware, so a statement whose quotes do not
 * pair has no readable parenthesis span and is refused before it reaches here. The loop ends at
 * the end of the text and needs no branch to say so.
 */
function trinoFoldIdentifiers(text: string, foldQuotedCase: boolean): string {
  let folded = "";
  let index = 0;
  while (index < text.length) {
    if (text[index] !== '"') {
      const character = text[index] as string;
      if (!/\s/.test(character)) folded += character.toLowerCase();
      index += 1;
      continue;
    }
    let quoted = "";
    index += 1;
    while (index < text.length) {
      if (text[index] !== '"') {
        quoted += text[index];
        index += 1;
        continue;
      }
      if (text[index + 1] !== '"') {
        index += 1;
        break;
      }
      quoted += '"';
      index += 2;
    }
    const content = foldQuotedCase ? quoted.toLowerCase() : quoted;
    folded += /^[a-z_][a-z0-9_]*$/.test(content) ? content : `"${content.replace(/"/g, '""')}"`;
  }
  return folded;
}

/**
 * The IDENTITY a `CREATE FUNCTION` statement declares: the qualified name it writes and the
 * argument types it declares, or `null` when neither can be read out of it (#789 Phase 3).
 *
 * IT IS FUNCTION SHAPED, WHICH THE NAME SAYS BECAUSE NOTHING ELSE HERE CAN. The reader takes the
 * FIRST TOP-LEVEL PARENTHESIS PAIR in the whole statement as the PARAMETER LIST, and only a
 * routine has one. The keyword list is the caller's, so the words `MATERIALIZED VIEW` or `VIEW`
 * can be handed in and the walk will accept them, and the answer for a view would be nonsense
 * rather than an error: `CREATE VIEW memory.app.v AS SELECT count(*) FROM t` yields the name
 * `memory.app.v AS SELECT count` and an argument list of `*`, and `CREATE VIEW memory.app.v AS
 * SELECT 1` has no parenthesis anywhere and takes the `null` arm, whose caller then tells the
 * reader that a definition opens with a name and "the parameter list in parentheses", which a
 * view has never had.
 *
 * NOTHING BUILDS THAT POPULATION TODAY and this paragraph is what stops it being built by
 * accident: `function` is the only kind on this engine that declares `acceptsSourceEdits`, which
 * the provider's kind table states and the suite pins by value. The `view` deferral comment
 * beside that declaration names this reader, so whoever un-defers `view` has to give the identity
 * a view-shaped reading first. A guard here instead would be a branch over an empty population,
 * which this file's own precedent refuses (standing ruling 5b, #789).
 *
 * THIS REPLACES A FIRST-LINE COMPARISON, AND THE POPULATION THAT KILLED THAT COMPARISON IS
 * MEASURED. The build compared `text.split("\n")[0]` on both sides, which certifies the identity
 * only while the WHOLE parameter list sits on line one. MEASURED on trinodb/trino:476 in
 * container `trino-t32` on host port 18532 on 2026-09-15:
 *
 * - the formatter does NOT wrap on width: a function with 200 parameters and deliberately long
 *   names answers 11,845 characters on one line, so the wrap the repair was briefed to expect is
 *   not a thing this formatter does;
 * - it DOES render an identifier verbatim, so a ROW field name holding a newline splits the
 *   header. `CREATE FUNCTION memory.app.nlrow(r ROW("a<newline>b" bigint), y bigint)` is the
 *   server's OWN text for such an object, its line one ends inside the ROW, and everything after
 *   it was unchecked.
 *
 * Driven end to end through this provider against that container: with `y bigint` edited to
 * `y varchar` below line one the build ACCEPTED the text, the apply SUCCEEDED, the outcome was
 * `applied-elsewhere` with `undone: false`, and `SHOW FUNCTIONS FROM memory.app` answered two
 * `nlrow` rows where it had answered one. Trino has no transaction to take that back and this
 * design will not issue a DROP, so the second function stays.
 *
 * WHAT THE IDENTITY IS ON THIS ENGINE, and all three halves were measured on the same container:
 * a changed ARGUMENT TYPE forks, a changed qualified NAME forks
 * (`rename_probe` and `rename_probe2` left two rows), and a changed RETURN TYPE and a RENAMED
 * parameter are replaced IN PLACE, one row before and one after. So the identity is the name and
 * the argument TYPES and nothing else, which is also exactly what {@link functionSegment} mints a
 * path segment from.
 *
 * THE WIDENING THAT FOLLOWS IS DELIBERATE. A parameter rename and any whitespace the reader adds
 * inside the header now BUILD, where the first-line comparison refused them. They were false
 * refusals: `SHOW FUNCTIONS` publishes no parameter name, the path segment carries none, and the
 * measured apply above replaced the function in place and rendered the new name back.
 *
 * `key` is the comparison value and it is LENGTH FRAMED, because a name may hold any character
 * this engine will quote, including a newline and a comma: concatenating the name and the
 * signature with a plain separator lets one slide across the boundary into the other.
 *
 * THE KEYWORDS ARE THE CALLER'S, and that is what lets one reader serve both sides of the apply.
 * The BUILD reads the reader's own text, which opens `CREATE <object>`, and the APPLY reads the
 * bytes it SENDS, which open `CREATE OR REPLACE <object>` because this provider spliced
 * {@link TRINO_REPLACE_CLAUSE} into them. Passing the words rather than inferring them is also
 * what keeps `CREATE OR REPLACE FUNCTION` REFUSED on the build side: the reader's text is not
 * allowed to carry the clause this product adds, because the splice would then add a second one.
 * A phrase may hold spaces, `MATERIALIZED VIEW` and `OR REPLACE` both do, so the list is
 * flattened on whitespace and nothing here branches on a kind or on a type id.
 *
 * It is a token walk rather than a regular expression because the NAME may hold whitespace
 * between its quotes and a `\s+`-separated pattern would have to stop guessing where the name
 * begins.
 *
 * THERE IS NO "THE HEAD RAN OUT OF TOKENS" ARM, and its absence is measured rather than an
 * oversight. `if (offset === -1) return null` was written here for a head like `CREATE   (`, and
 * mutating it away left the whole suite at 197 pass 0 fail. It cannot change an answer: with
 * `offset` at -1 the scan compares `head.slice(cursor - 1, cursor)`, which is the LAST CHARACTER
 * of the keyword it just matched, and no word in {@link TRINO_SOURCE_STATEMENTS} is one character
 * long, so the comparison below fails and the walk answers `null` by that line instead. Enumerated
 * rather than argued: nine head shapes across all three keyword sets, `""`, `"   "`, `"CREATE"`,
 * `"CREATE   "`, `"CREATE FUNCTION"`, `"CREATE FUNCTION   "`, `"  CREATE  "`,
 * `"CREATE MATERIALIZED"` and `"CREATE MATERIALIZED   "`, 27 pairs, ZERO differing. A guard for a
 * state that changes no answer is a covered line nothing executes (standing ruling 5b, #789).
 *
 * THE LENGTH FRAMING ON `key` SURVIVED ITS OWN MUTATION and is kept anyway, which is a judgement
 * and not a measurement, so it is written as one. Dropping it to `${name}:${signature}` left the
 * suite at 197 pass 0 fail, and no population in this product distinguishes the two: a collision
 * needs either a rendered TYPE holding a colon or an UNQUOTED colon inside a name, and the
 * coordinator can print neither, while a quoted name always carries its quotes and a normalised
 * signature never holds a quote at all. It stays because this key is an identity comparison ahead
 * of a write and the framing costs one call.
 */
export interface TrinoCreateFunctionIdentity {
  /** The qualified name exactly as the statement writes it, `memory.app.plus_one`. */
  readonly name: string;
  /** One element per parameter, the TYPE as written, the parameter name dropped. */
  readonly argumentTypes: readonly string[];
  /** The comparison value: the length-framed name, then the two-rendering-proof signature. */
  readonly key: string;
}

export function trinoCreateFunctionIdentity(
  createStatement: string,
  keywords: readonly string[],
): TrinoCreateFunctionIdentity | null {
  const span = trinoParenthesisedSpan(createStatement);
  if (span === null) return null;
  const head = createStatement.slice(0, span.open);
  let cursor = 0;
  for (const keyword of keywords.flatMap((phrase) => phrase.split(" "))) {
    const from = cursor + head.slice(cursor).search(/\S/);
    // `\s|$` and never `\s` alone: the last keyword may run to the end of the head, and a -1 arm
    // for that would be a second way to say the same thing.
    const to = from + head.slice(from).search(/\s|$/);
    if (head.slice(from, to).toUpperCase() !== keyword) return null;
    cursor = to;
  }
  const name = head.slice(cursor).trim();
  // `CREATE FUNCTION(x bigint)` names nothing, and neither does a head that is only keywords.
  if (name === "") return null;
  const argumentTypes = trinoArgumentTypesIn(createStatement.slice(span.open + 1, span.close));
  const foldedName = trinoFoldIdentifiers(name, true);
  const foldedTypes = argumentTypes.map((type) => trinoFoldIdentifiers(type, false)).join(",");
  return { name, argumentTypes, key: `${String(foldedName.length)}:${foldedName}:${foldedTypes}` };
}

/**
 * A function path segment taken apart into the bare name and the argument types it was minted
 * from, or `null` when it is not a segment shape at all (#789 Phase 3).
 *
 * THE EXACT INVERSE OF {@link functionSegment}, and the provider suite asserts that round trip
 * over every function in `docker/trino-init/01-object-fixture.sql` rather than over an example.
 * That fixture is what makes the scan below load-bearing instead of defensive:
 *
 * - `we(ird(bigint)` has its FIRST parenthesis inside the NAME, so a left-to-right scan for
 *   the parameter list reads the name as `we` and the arguments as `ird(bigint`. The scan is
 *   therefore RIGHT TO LEFT, from the final `)` back to the `(` that matches it.
 * - `rowparen(row("a)b" bigint,"c" varchar))` holds a `)` inside a QUOTED row-field name, so
 *   the scan has to toggle on `"`. Toggling from the right is symmetric to toggling from the
 *   left for Trino's doubled-quote escape, because a `""` pair toggles twice either way.
 * - `hard(decimal(10,2), array(varchar), row("a" bigint,"b" varchar))` nests three levels, so
 *   the scan counts depth rather than stopping at the first `(` it meets.
 *
 * WHY THIS EXISTS RATHER THAN A SECOND `SHOW FUNCTIONS` ROUND TRIP. An apply holds the PLAN
 * and nothing else (#789 ruling 1a), and its first round trip has to be the re-read the
 * `compared` revision is compared against. Resolving the overload through `SHOW FUNCTIONS`
 * first would put a different statement in front of it, and the re-read would no longer be
 * the thing that happens immediately before the write.
 */
export function trinoFunctionSegmentParts(segment: string): { name: string; argumentTypes: string } | null {
  if (!segment.endsWith(")")) return null;
  let quoted = false;
  let depth = 0;
  for (let index = segment.length - 1; index >= 0; index -= 1) {
    const character = segment[index];
    if (character === '"') quoted = !quoted;
    else if (quoted) continue;
    else if (character === ")") depth += 1;
    else if (character === "(") {
      depth -= 1;
      if (depth === 0) {
        return index === 0
          ? // `(bigint)` with nothing in front of it names no function.
            null
          : { name: segment.slice(0, index), argumentTypes: segment.slice(index + 1, -1) };
      }
    }
  }
  return null;
}

/**
 * The 0-based offset into `text` of a 1-based line and column, or `null` when the coordinate
 * is not in the text (#789 Phase 3).
 *
 * THE WHOLE CONVERSION AND NOT A SUBTRACTION OF ELEVEN, and the difference is measured rather
 * than stylistic. Trino 476 reports `errorLocation` as a 1-based `lineNumber` and
 * `columnNumber` into the statement it was SENT, and the splice is on LINE 1 only: measured on
 * 476, a `RETURN nope` body error answers `line 3:8` both bare and spliced, so a rule that
 * subtracted eleven columns from every line would move a body marker eleven characters to the
 * left. Resolving to an offset and handing that to `userPositionOf` subtracts the splice
 * exactly where the splice is, which on line 1 is exactly the eleven characters of
 * {@link TRINO_REPLACE_CLAUSE} and everywhere else is nothing.
 *
 * WHAT EACH REFUSAL BUYS, AND WHICH POPULATION BUILDS IT, written out because a review measured
 * all three surviving their own mutation with the suite green and 100% line coverage over them.
 *
 * 1. THE COORDINATE VALIDATION IS LOAD-BEARING FOR `line`, and its population is this provider's
 *    own transport rather than any coordinator reply observed on 476. `readLocation` in
 *    `http-transport.ts` accepts ANY finite number for `lineNumber` and `columnNumber`, so a
 *    document carrying `0` or `1.5` crosses the seam intact. Without this line, MEASURED by
 *    running the body over the statement the apply sends, `line 0` resolves to offset 72 of 86
 *    and `line 1.5` to offset 0, both of which are REAL positions in the reader's text: the
 *    product would then underline a token the engine never named, and Monaco accepts it in
 *    silence. The `column` half of the same condition is a different matter and is stated as
 *    such: `column 0` resolves to -1 and `column 1.5` to 0.5, and `userPositionOf` answers
 *    `outside` for both on its own, so those two disjuncts hold this function to its contract
 *    and change no outcome at the only caller.
 * 2. THE `line > lines.length` ARM WAS DELETED BY THAT REVIEW RATHER THAN TESTED, because it can
 *    change no answer at all and no test could go red for it. Summing `length + 1` over every
 *    line of a text is `text.length + 1`, so a line past the end always resolves PAST the end
 *    and arm 3 already answers `null`. VERIFIED by running the body without it over six text
 *    shapes, every line from `lines.length + 1` to `lines.length + 5` and every column from 1 to
 *    200, 6,000 coordinates: 0 of them answered anything but `null`.
 * 3. THE END-OF-INPUT ARM HAS A LIVE POPULATION AND IS THIS FUNCTION'S CONTRACT rather than a
 *    second safety net at the caller. MEASURED on trinodb/trino:476 on 2026-09-14, container
 *    `libredb-trino-t08fix`, host port 18509: a truncated `RETURN (x +` answers
 *    `line 3:12: mismatched input '<EOF>'` on an 83-character statement whose third line is 11
 *    characters, so the coordinate resolves to offset 83, exactly one past the last character.
 *    `userPositionOf` answers `outside` for that offset on its own, so deleting this arm changes
 *    nothing the product does; what it changes is what this exported function returns, and the
 *    suite pins it here. The reader is told the engine reported a position that is not in their
 *    text, which for an `<EOF>` coordinate is true.
 */
export function trinoSentOffsetOf(text: string, line: number, column: number): number | null {
  if (!Number.isInteger(line) || !Number.isInteger(column) || line < 1 || column < 1) return null;
  const before = text
    .split("\n")
    .slice(0, line - 1)
    .reduce((total, one) => total + one.length + 1, 0);
  const offset = before + column - 1;
  return offset < text.length ? offset : null;
}

/**
 * A SHA-256 of one text, lower-case hex (#789 Phase 3).
 *
 * The revision token for an engine that publishes none. MEASURED on Trino 476: no surface the
 * provider can read carries a version, a modification instant or a generation counter for a
 * catalog function, so the only thing that can be compared is the definition text itself, and
 * H3's third state (`compared`) is what that produces. A digest rather than the text, because
 * the plan travels through a request body and a maximal definition is 1,000,000 characters.
 *
 * `crypto.subtle` and not `node:crypto`, matching `src/lib/db/connection-fingerprint.ts`: the
 * same digest has to be computable wherever a plan is read.
 */
export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
