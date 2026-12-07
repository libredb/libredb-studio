/**
 * The Couchbase object surface (issue #789)
 *
 * The statements, the row shapes and the pure derivations behind `listContainers`,
 * `countObjects`, `listObjects` and `describeObject`. The four calls themselves live on
 * the provider's record; nothing here holds a transport, so every function below is a
 * pure function of the manifest's object model and a path.
 *
 * Couchbase is the THIRD two-level engine in #789, after SQL Server and DuckDB, and its
 * two levels are the engine's own: a BUCKET holds SCOPES which hold collections, and a
 * SQL++ keyspace path is `bucket`.`scope`.`collection` in exactly that order. Both levels
 * are real, so every one of the three positional spellings standing ruling 5g names is
 * WRONG here rather than merely fragile.
 *
 * Everything below was measured against Couchbase Server 8.0.2 Community running
 * `tests/fixtures/docker/couchbase-init/01-object-fixture.sh`, on 2026-09-11.
 *
 * SIX measurements shape the statements here, each of which a reader would otherwise get
 * wrong:
 *
 * 1. **`system:scopes` does not list `_default`, and `COUNT(*)` over it disagrees with its
 *    own rows.** Measured on a bucket holding `_system`, `_default`, `inventory` and
 *    `tmpscope`: `SELECT s.name FROM system:scopes` answers two rows (`inventory`,
 *    `tmpscope`) while `SELECT COUNT(*) FROM system:scopes` answers 4, and wrapping the
 *    projection in a subquery and counting THAT answers 2 again. `_default` is the scope
 *    most of a bucket's collections live in, so reading `system:scopes` for the scope
 *    level would hide them. The scope list therefore comes from `system:all_scopes` with
 *    the `_system` scope excluded by name.
 * 2. **That same divergence is why nothing here counts with `COUNT(*)`.** A `system:`
 *    keyspace can count rows its own projection does not return, so a badge taken from a
 *    `COUNT(*)` would be a number the folder can never show. Every count in this provider
 *    is the LENGTH of the rows the listing itself produces, which is standing ruling 5f
 *    discharged structurally: see `SEAM` below.
 * 3. **The `all_` variants are wrong for the OBJECT reads for the opposite reason.**
 *    `system:all_keyspaces` answers every row `system:keyspaces` answers for the bucket,
 *    plus THREE the tree must not show: the `_system` scope's `_mobile` and `_query`, which
 *    are the server's own, and a scoped `_default`.`_default` row ALONGSIDE the pre-scopes
 *    bucket-level row that already IS that collection, so one collection would get two
 *    paths and the conformance helper's uniqueness invariant would fail a correct provider.
 *    The excess is stated as three rather than as a total because the total moves with the
 *    fixture and the difference does not: the fixture bucket holds one `system:keyspaces`
 *    row per collection plus the bucket-level one, so whatever that number is,
 *    `system:all_keyspaces` answers it plus three.
 *    `system:all_indexes` is worse, and its excess is not even a constant: it carries a
 *    `#sequentialscan` pseudo-index for EVERY keyspace it can see, in every namespace, plus
 *    the query service's own `#system` namespace indexes, so what it adds grows with the
 *    keyspace count while `system:indexes` answers only the indexes that were created.
 * 4. **The pre-scopes BUCKET-LEVEL row.** A bucket created before scopes existed, and the
 *    `_default`.`_default` collection of every bucket, appear in `system:keyspaces` as a
 *    row carrying NO `bucket` and NO `scope` field at all, whose `name` is the BUCKET's
 *    name. `system:indexes` uses the same shape: a bucket-level index row has no
 *    `bucket_id` and its `keyspace_id` is the bucket. Both resolve to `_default`.`_default`
 *    and dropping them would hide every document written before scopes existed.
 * 5. **An index NAME is unique per COLLECTION, not per scope.** Measured: `ix_name` is
 *    created on both `inventory`.`airline` and `inventory`.`hotel` and both succeed, while
 *    a second `ix_name` on ONE of them is refused with "The index ix_name already exists."
 *    Standing ruling 2 requires the last path segment to be unique within its parent, so
 *    the `index` kind declares `attachedTo: "collection"` and its path carries the
 *    collection segment.
 * 6. **A SQL++ user-defined function has no overloading.** Measured: with
 *    `discount(price, pct)` in place, `CREATE FUNCTION discount(price)` is refused with
 *    "Function 'discount' already exists" - refused on the NAME, arity and all. The same
 *    name in another scope succeeds. So the name is unique within its scope and the path's
 *    last segment is the bare name, unlike PostgreSQL, where standing ruling 2 needs an
 *    argument-type list because overloads share one name.
 *
 * THE 5f SEAM, AND WHERE IT IS ON THIS ENGINE. The rule is that the LISTING must contain
 * exactly what the COUNT counted. Four providers failed that on their first pass because a
 * count statement and a listing statement were written separately and drifted in a WHERE
 * clause. There is no second statement here: `countObjects` is the LENGTH of what
 * `listObjects` returns, for each declared kind, because measurement 2 rules out
 * `COUNT(*)` anyway. That costs one round trip per declared kind on a count, which is
 * three; the alternative was a `COUNT(*)` this engine has been measured to answer wrongly.
 *
 * THERE IS NO CLASSIFIER VOCABULARY TO ENUMERATE, which is this engine's answer to
 * standing ruling 5a. A row's KIND is decided by WHICH CATALOG it came from - a
 * `system:keyspaces` row is a collection, a `system:indexes` row is an index, a
 * `system:functions` row is a function - and never by a string inside the row. So there is
 * no `CASE` an unmodelled spelling can fall out of. The one place a vocabulary could have
 * crept in is `identity.type` on a function row, whose measured values are "global" and
 * "scope"; this file never reads it. A function is placed by whether its identity carries
 * a BUCKET and a SCOPE, so a future third identity type is placed by where it says it
 * lives rather than dropped for being unrecognised.
 *
 * TWO KINDS ARE DELIBERATELY ABSENT, both measured rather than assumed:
 *
 * - **No `view` kind.** SQL++ has no `CREATE VIEW` at all: `CREATE VIEW v AS SELECT 1` is
 *   error 3000, "syntax error - line 1, column 8, near 'CREATE ', at: VIEW (reserved
 *   word)". The legacy map-reduce Views, deprecated since 7.0 and still not removed, DO
 *   exist - the fixture creates `_design/dev_legacy` holding a `by_city` view over the CAPI
 *   port - and they are invisible to the query service: a `LIKE` over `ENCODE_JSON` of
 *   `system:all_keyspaces`, `system:all_indexes`, `system:functions`, `system:buckets` and
 *   `system:all_scopes` finds zero rows mentioning it, and it is not a document in
 *   `_default`.`_default` either. They are reachable only over ports 8091 and 8092, and the
 *   provider's transport speaks the management port for statistics and the query port for
 *   statements, so nothing here could list one.
 * - **No Eventing Function kind.** Eventing is a SEPARATE SERVICE with its own REST API on
 *   port 8096. Measured on the fixture node, which runs `data,index,query`: nothing listens
 *   on 8096 at all, and Eventing is an Enterprise Edition service in any case. It is not
 *   reachable through the query service this provider speaks, so Phase 1 excludes it.
 *
 * One more absence worth naming because it is a DECISION: a GLOBAL (namespace-level)
 * user-defined function is excluded. It belongs to `default:`, above every bucket, so it
 * has no container in a bucket/scope tree; listing it under a bucket would claim it lives
 * somewhere it does not. The fixture creates `celsius` so the exclusion is pinned by a
 * test that names it rather than being a silence.
 */

import type { ColumnSchema, DatabaseObject, IndexSchema, ObjectDetail } from "@libredb/provider-sdk/calls";
import { composeObjectModel } from "@libredb/provider-sdk/compose";
import type {
  ContainerLevel,
  ComposedObjectKind,
  ComposedObjectModel,
  ObjectModel,
} from "@libredb/provider-sdk/manifest";
import manifest from "../libredb-provider.json" with { type: "json" };
import { CouchbaseQueryError } from "./errors";
import { DOCUMENT_KEY_EXPRESSION, unquoteIndexKey } from "./introspect";
import { COUCHBASE_DEFAULT_SCOPE } from "./keyspace";
import type { CouchbaseRow, Keyspace } from "./transport";

// ============================================================================
// The declaration
// ============================================================================

/**
 * The object model the manifest declares (`engines[0].objects`): bucket then scope, the
 * engine's own two levels and its own two words, and the collection, function and index
 * kinds.
 *
 * The structural ids are `catalog` and `schema` because that is what a container level is
 * called on every engine; the LABELS are Couchbase's. Nothing in this file reads a level by
 * position, so the ids are what every derivation addresses and the labels only ever reach
 * a person.
 *
 * The collection is the ONE kind with columns: a collection's columns are INFERRED from a
 * document sample rather than read from a schema, so an empty collection (error 7014) and an
 * INFER the caller has no SELECT grant for both answer no column and no error
 * (`inferColumns` in `introspect.ts`). It takes a document write too (`acceptsRowWrites`),
 * the per-KIND half, which is deliberately not conjoined with the engine-wide refusal of the
 * results grid's inline row edit: that edit's `UPDATE ... SET` cannot address a Couchbase
 * document through the `__id` projection, while an import into a collection is an ordinary
 * `UPSERT`.
 *
 * The function is the ONE kind with a definition text (#789 Phase 2): `system:functions`
 * carries a SQL++ user-defined function's body in `definition.text`. Its source language is
 * `sql`, the closest id the editor registers, since there is no `n1ql` and no `sqlpp` there.
 * The index has no definition text, because `system:indexes` has NO field carrying the
 * CREATE INDEX text; its KEYS are in the collection's detail. Its NAME alone does not
 * address one (measurement 5 above), so it declares `attachedTo` the collection and its path
 * carries the collection segment.
 */
export const COUCHBASE_OBJECT_MODEL: ComposedObjectModel = composeObjectModel(
  manifest.engines[0].objects as ObjectModel,
);

export const COUCHBASE_KIND_FUNCTION = "function";
export const COUCHBASE_KIND_INDEX = "index";

/**
 * The one part id and label a Couchbase source document carries (#789).
 *
 * `id` is provider-local: core reads it as an identity WITHIN one document, for the part
 * switcher's selection key and nothing else. There is exactly one part here, because a SQL++
 * function has one body; the two-part shape belongs to engines with a separate specification.
 */
export const COUCHBASE_SOURCE_PART_ID = "body";
export const COUCHBASE_SOURCE_PART_LABEL = "Function body";

/** The scope the server owns. Its collections (`_mobile`, `_query`) are not a person's. */
const COUCHBASE_SYSTEM_SCOPE = "_system";

/** The collection a bucket-level catalog row means: `_default`.`_default`. */
export const COUCHBASE_DEFAULT_COLLECTION = "_default";

// ============================================================================
// Statements
// ============================================================================

/**
 * Every bucket this connection can address.
 *
 * The connection PINS one bucket, but SQL++ addresses any of them by a three-part name and
 * the query service is cluster-wide, so the top container level is the cluster's buckets
 * rather than the one the connection opened. Which one that is reaches the tree through
 * `isSessionDefault`, not through a filter.
 */
export const BUCKETS_SQL = "SELECT b.name AS bucket_name FROM system:buckets AS b";

/**
 * One bucket's scopes, `_system` excluded by exact NAME.
 *
 * `system:all_scopes` and not `system:scopes`: measurement 1. The exclusion is an exact
 * name and not a `_` prefix, and that is refuted rather than preferred: `_default` starts
 * with the same underscore and must stay, and the engine itself refuses any user scope
 * starting with `_` or `%` ("First character must not be _ or %", measured on `_systemx`),
 * so nothing a person creates can be hidden by it.
 *
 * `bucket` is a reserved word in SQL++ and is backtick-quoted; unquoted the projection is
 * error 3000 on 8.0.2.
 */
export const SCOPES_SQL = [
  "SELECT s.name AS scope_name FROM system:all_scopes AS s",
  `WHERE s.\`bucket\` = $1 AND s.name != "${COUCHBASE_SYSTEM_SCOPE}"`,
].join(" ");

/**
 * One bucket's collections.
 *
 * The second predicate is the pre-scopes bucket-level row of measurement 4, whose
 * `bucket` field is MISSING and whose name is the bucket's own.
 */
export const COLLECTIONS_SQL = [
  "SELECT k.`bucket` AS bucket_id, k.`scope` AS scope_id, k.name AS object_name",
  "FROM system:keyspaces AS k",
  "WHERE k.`bucket` = $1 OR (k.`bucket` IS MISSING AND k.name = $1)",
].join(" ");

/**
 * One bucket's indexes, with the same two shapes and the same bucket-level branch.
 *
 * `index_key` and `is_primary` ride along on the LISTING read rather than being fetched
 * again in `describeObject`, because the same rows answer both: a collection's detail is
 * the subset of these rows whose keyspace is that collection. One statement for both is
 * one fewer place for the two answers to disagree about which indexes exist.
 */
export const INDEXES_SQL = [
  "SELECT i.bucket_id AS bucket_id, i.scope_id AS scope_id,",
  "i.keyspace_id AS collection_id, i.name AS object_name,",
  "i.index_key AS index_key, i.is_primary AS is_primary",
  "FROM system:indexes AS i",
  "WHERE i.bucket_id = $1 OR (i.bucket_id IS MISSING AND i.keyspace_id = $1)",
].join(" ");

/**
 * Every user-defined function the query service holds, global ones included.
 *
 * NO bucket predicate, deliberately. The identity of a global function carries no bucket
 * at all, so a `WHERE f.identity.\`bucket\` = $1` would drop it server-side and the
 * exclusion this provider makes would become an accident of the statement rather than a
 * rule a test can drive. The catalog is namespace-wide and small - one row per
 * user-defined function on the whole cluster - so reading all of it and placing each row
 * in code costs nothing and keeps the placement rule in one visible place.
 *
 * `f.definition` is the SOURCE READ (#789 Phase 2), and it rides on the SAME statement the
 * listing already sends rather than on a second one. Two consequences, both deliberate:
 * `readObjectSource` cannot come to look at a different set of functions from `listObjects`
 * and `countObjects`, and the function's identity reaches NO statement at all. It is matched
 * in code against the rows the listing itself produces, so there is neither a bind nor an
 * interpolated identifier here and therefore no escaper to get wrong. Measured on Server
 * 8.0.2 Community, one row's `definition` is
 * `{"#language":"inline","expression":"(`price` - ((`price` * `pct`) / 100))",`
 * `"parameters":["price","pct"],"text":"price - (price * pct / 100)"}`.
 */
export const FUNCTIONS_SQL = "SELECT f.identity AS identity, f.definition AS definition FROM system:functions AS f";

// ============================================================================
// Row shapes
// ============================================================================

/**
 * One row of `COLLECTIONS_SQL` or `INDEXES_SQL`.
 *
 * Every field is optional and typed `unknown` because the catalog omits rather than nulls:
 * a bucket-level row carries no `bucket_id` KEY at all, and a collection row carries no
 * `collection_id`. Reading them through the guards below rather than through a cast is
 * what keeps one malformed row from taking a whole listing down.
 */
export interface CouchbaseObjectRow extends CouchbaseRow {
  bucket_id?: unknown;
  scope_id?: unknown;
  collection_id?: unknown;
  object_name?: unknown;
  index_key?: unknown;
  is_primary?: unknown;
}

/**
 * One row of `FUNCTIONS_SQL`.
 *
 * `identity` places the function in the tree and `definition` carries its body (#789).
 * Both are `unknown` because a `system:` keyspace omits rather than nulls, and because a
 * misspelt field in the projection would otherwise read as a typed value that is not there.
 */
export interface CouchbaseFunctionRow extends CouchbaseRow {
  identity?: unknown;
  definition?: unknown;
}

export interface ContainerNameRow extends CouchbaseRow {
  bucket_name?: unknown;
  scope_name?: unknown;
}

// ============================================================================
// Pure helpers
// ============================================================================

/** A string the cluster sent, or undefined for a field it omitted or sent as anything else. */
function text(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/**
 * The container levels the model declares: at most two, which the manifest's schema holds,
 * so the list is the depth.
 *
 * Every derivation below starts here rather than from a length or an index.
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
 * Never a non-null assertion: `undefined` reaching `$1` is not an error the cluster reports
 * usefully - it binds a MISSING and answers an empty result set, which looks exactly like a
 * bucket holding nothing. The case is reachable without a bug in this file, through a
 * declaration carrying only one of the two levels.
 */
function requiredSegment(segments: Partial<Record<ContainerLevel["id"], string>>, level: ContainerLevel["id"]): string {
  const segment = segments[level];
  if (segment === undefined) {
    throw new CouchbaseQueryError(`A Couchbase path needs a "${level}" container level and a segment for it`);
  }
  return segment;
}

/**
 * The catalog segment of a listing parent, read as a tree CURSOR and not as an address.
 *
 * `listContainers()` takes a parent to say where in the tree to list, and the route holds a
 * parent to the depth ceiling alone. `containerPathShapes` governs the paths an object read
 * ADDRESSES, so running `assertContainerPathShape` here would refuse a valid `[bucket]` the
 * moment the declaration said `exact`, while the route had already accepted it.
 */
export function parentCatalog(model: ComposedObjectModel, parent: readonly string[]): string {
  return requiredSegment(containerSegments(model, parent), "catalog");
}

/**
 * What one container path addresses: the bucket to bind, and the scope to filter to.
 *
 * Both are read BY LEVEL, never by position. A bucket-level container has no scope, and
 * that is `undefined` rather than `_default`: `_default` is a real scope holding real
 * collections, so conflating the two would make a bucket-level count answer one scope's.
 */
export interface ContainerRead {
  readonly bucket: string;
  readonly scope: string | undefined;
}

/**
 * The container paths the model accepts, each the levels it names: every level under
 * `exact`, and each prefix of one level or more under `prefixes`, which is what Couchbase
 * declares, since a bucket named alone is a real address.
 */
function acceptedContainerShapes(model: ComposedObjectModel): readonly (readonly ContainerLevel[])[] {
  const levels = declaredLevels(model);
  if (model.containerPathShapes === "exact") return [levels];
  return levels.map((_, index) => levels.slice(0, index + 1));
}

/**
 * Refuses a container path that is not one of the shapes the model describes, in the words
 * Studio's shared check wrote for the legacy provider: the shapes spelled by their levels'
 * labels, in lower case.
 *
 * It raises rather than reading a segment and carrying on: `undefined` bound to a parameter
 * answers an empty folder that looks exactly like a container holding nothing, and a path
 * one segment too long would bind the object's own name as the missing level.
 */
function assertContainerPathShape(model: ComposedObjectModel, container: readonly string[]): void {
  const shapes = acceptedContainerShapes(model);
  if (shapes.some((shape) => shape.length === container.length)) return;
  const rendered =
    shapes.length === 0
      ? "nothing: this declaration carries no container level"
      : shapes.every((shape) => shape.length === 0)
        ? "empty"
        : shapes.map((shape) => `[${shape.map((level) => level.label.toLowerCase()).join(", ")}]`).join(" or ");
  throw new CouchbaseQueryError(`A Couchbase container path is ${rendered}, received ${JSON.stringify(container)}`);
}

export function containerRead(model: ComposedObjectModel, container: readonly string[]): ContainerRead {
  assertContainerPathShape(model, container);
  const segments = containerSegments(model, container);
  return { bucket: requiredSegment(segments, "catalog"), scope: segments.schema };
}

/**
 * One object path checked against the shape its KIND is addressed by, or a refusal.
 *
 * Separate from `relationKeyspace()` below on purpose: every kind's path is checked, and
 * only a relation's path is then resolved into a keyspace. Returning a keyspace for an
 * index path would mean inventing one - an index's last segment is the index's name, not a
 * collection - and a value nothing reads is a value nothing can keep honest.
 *
 * A kind that declares `attachedTo` REQUIRES the attached segment: the `index` kind
 * declares `attachedTo: "collection"`, so an index path carries its collection segment and
 * the bare container-plus-name shape is refused. The words are those Studio's shared check
 * wrote for the legacy provider.
 *
 * `kind` is passed through as well as the spec because the message prints the id the caller
 * asked for, separately from the spec it reads `attachedTo` off. Callers resolve the spec by
 * that id, so the two carry the same id and the sentence is unchanged.
 */
export function checkObjectPath(
  model: ComposedObjectModel,
  spec: ComposedObjectKind,
  kind: string,
  path: readonly string[],
): void {
  const levels = declaredLevels(model).map((level) => level.label.toLowerCase());
  const shape = spec.attachedTo === null ? [...levels, "name"] : [...levels, spec.attachedTo, "name"];
  if (shape.length === path.length) return;
  throw new CouchbaseQueryError(
    `A Couchbase "${kind}" path is [${shape.join(", ")}], received ${JSON.stringify(path)}`,
  );
}

/**
 * The keyspace one RELATION's path names.
 *
 * The collection is `path[path.length - 1]` and NEVER `path[2]`. The two are
 * behaviour-identical while a relation sits at exactly three segments, which is every
 * relation this engine has, so the suite varies the DECLARATION instead: a `collection`
 * kind handed an `attachedTo` through the object model is addressed at four segments, and
 * `path[2]` then names the base object while the last segment names the relation itself.
 * That is standing ruling 5g's instruction taken literally - a derivation you declared
 * unmutatable is usually a fixture you did not vary.
 *
 * The bucket and the scope come from `containerSegments()` and never from `path[0]` and
 * `path[1]`, which is the third spelling of the same ruling and the one that keeps
 * surviving, because it is depth-identical on every one-level engine and wrong here.
 */
export function relationKeyspace(model: ComposedObjectModel, path: readonly string[]): Keyspace {
  const segments = containerSegments(model, path);
  return {
    bucket: requiredSegment(segments, "catalog"),
    scope: requiredSegment(segments, "schema"),
    collection: path[path.length - 1],
  };
}

// ============================================================================
// Placement: which container a catalog row belongs to
// ============================================================================

/**
 * The scope and collection a `system:keyspaces` or `system:indexes` row is about.
 *
 * ONE function for both catalogs, because their projections are aliased onto the same
 * field names and both carry the same two row shapes:
 *
 * - a row with no `bucket_id` is the PRE-SCOPES bucket-level row (measurement 4). It is
 *   `_default`.`_default`, whatever its `name` says, and its name says the bucket's name.
 * - anything else names its scope; a row that somehow carries none is placed in `_default`,
 *   which is where an unqualified SQL++ keyspace resolves.
 *
 * `keyspaceName` is the field carrying the COLLECTION: `object_name` on a collection row,
 * `collection_id` on an index row. The caller supplies it, so this function never has to
 * know which catalog it is reading. A row that names NO keyspace is placed in `_default`
 * too, by the same rule and for the same reason as the scope: `_default`.`_default` is
 * where an unqualified SQL++ keyspace resolves, and the alternative to placing such a row
 * is dropping it out of the COUNT and the LISTING at once, which leaves an object invisible
 * in the tree while standing ruling 5f still holds. Neither shape was observed on 8.0.2,
 * and neither is claimed to be unreachable: a shape that is merely unobserved is what
 * standing ruling 5a says to place rather than to reason away. So this function is TOTAL,
 * and a row that addresses nothing is dropped by its caller on the NAME, which is the one
 * field a tree row cannot do without.
 */
export function resolveKeyspaceOf(bucket: string, row: CouchbaseObjectRow, keyspaceName: string | undefined): Keyspace {
  if (text(row.bucket_id) === undefined) {
    return { bucket, scope: COUCHBASE_DEFAULT_SCOPE, collection: COUCHBASE_DEFAULT_COLLECTION };
  }
  return {
    bucket,
    scope: text(row.scope_id) ?? COUCHBASE_DEFAULT_SCOPE,
    collection: keyspaceName ?? COUCHBASE_DEFAULT_COLLECTION,
  };
}

/**
 * The bucket, scope and name a `system:functions` row addresses, or undefined for one that
 * belongs to no scope.
 *
 * The test is STRUCTURAL and not a match on `identity.type`. A row carrying a bucket and a
 * scope lives in that scope; a row carrying neither is a GLOBAL function, which belongs to
 * the `default:` namespace above every bucket and has no container in this tree. Written
 * this way, a future third identity type is placed by where it says it lives instead of
 * disappearing for being an unrecognised spelling - which is standing ruling 5a's
 * requirement discharged without a vocabulary to keep current.
 */
export interface FunctionIdentity {
  readonly bucket: string;
  readonly scope: string;
  readonly name: string;
}

/**
 * The bucket, the scope and the name one FUNCTION path addresses (#789 Phase 2).
 *
 * The mirror of `resolveFunctionIdentity` on the other side of the wire: that one reads
 * where a catalog row says it lives, this one reads where a path says it lives, and
 * `readObjectSource` matches the two. Both are read BY LEVEL and by last segment, never by
 * position: the bucket and the scope come from `containerSegments()`, so a declaration that
 * reordered the two levels moves both with it, and the name is `path[path.length - 1]`, so a
 * kind addressed at a fourth segment still names the function rather than its base object.
 */
export function functionAddress(model: ComposedObjectModel, path: readonly string[]): FunctionIdentity {
  const segments = containerSegments(model, path);
  return {
    bucket: requiredSegment(segments, "catalog"),
    scope: requiredSegment(segments, "schema"),
    name: path[path.length - 1],
  };
}

/**
 * One `system:functions` row's BODY, or `undefined` for a row that carries none (#789).
 *
 * WHAT THE TEXT IS. `definition.text` is the body a person typed, measured: the fixture's
 * `CREATE OR REPLACE FUNCTION ... { price - (price * pct / 100) }` answers exactly
 * `price - (price * pct / 100)` in `text`, while `definition.expression` beside it answers
 * the engine's normalisation `(\`price\` - ((\`price\` * \`pct\`) / 100))`. That difference is
 * the whole argument for `origin: "stored"` rather than `"regenerated"`, and it is why the
 * read takes `text` and not `expression`. It is a BODY and not a statement, so the part is
 * `form: "partial"`: the parameter list is in `definition.parameters` and the
 * `CREATE FUNCTION` header is nowhere, and composing the three into one statement would show
 * a reader something this product wrote rather than something the engine published.
 *
 * THE UNDEFINED ARM IS WHAT RECIPE RULE 6 ASKS FOR, and it is also the EXTERNAL function
 * case. A catalog row is a JSON document, so a misspelt field reads as `undefined` rather
 * than failing to compile, and answering an empty string over it would put a blank editor in
 * front of a reader. Couchbase keeps an EXTERNAL JavaScript function's body in a library on
 * the evaluator endpoint rather than in this catalog, so its row carries no `text` at all and
 * takes this arm. That branch is UNVERIFIABLE on the image this repository runs: Community
 * Edition refuses to create such a function ("Functions of type javascript are only supported
 * in Enterprise Edition", measured verbatim on Server 8.0.2 Community, 2026-09-13), so it is
 * driven by the suite and never by a live cluster. `docs/providers/couchbase.md` says so.
 *
 * A whitespace-only body takes the same arm, because an empty definition is not a definition.
 * It is not producible on 8.0.2 either: `CREATE FUNCTION f() {   }` is error 3000, a syntax
 * error at the closing brace.
 */
export function functionBodyText(row: CouchbaseFunctionRow): string | undefined {
  const definition = asRecord(row.definition);
  if (definition === undefined) return undefined;
  const body = text(definition.text);
  return body === undefined || body.trim() === "" ? undefined : body;
}

export function resolveFunctionIdentity(row: CouchbaseFunctionRow): FunctionIdentity | undefined {
  const identity = asRecord(row.identity);
  if (identity === undefined) return undefined;
  const bucket = text(identity.bucket);
  const scope = text(identity.scope);
  const name = text(identity.name);
  if (bucket === undefined || scope === undefined || name === undefined) return undefined;
  return { bucket, scope, name };
}

// ============================================================================
// Path construction and ordering
// ============================================================================

/**
 * A path built from the DECLARED level order, plus whatever segments follow.
 *
 * This is the one place a position is legitimately WRITTEN rather than read, which
 * standing ruling 5g names as the single exception to the no-positional-index rule. It
 * still has to be written in the declared order, because `objectRead()` reads the same
 * path back by level: a listing that wrote `[bucket, scope, ...]` while the declaration
 * said scope then bucket would hand the conformance helper a path its own `describeObject`
 * resolves backwards.
 */
export function objectPath(model: ComposedObjectModel, keyspace: Keyspace, tail: readonly string[]): string[] {
  const segments: Record<ContainerLevel["id"], string> = {
    catalog: keyspace.bucket,
    schema: keyspace.scope,
  };
  return [...declaredLevels(model).map((level) => segments[level.id]), ...tail];
}

/**
 * Whether a produced path sits inside a container path.
 *
 * The container is a PREFIX of the object's path, at whatever depth the declaration puts
 * it, so the same predicate serves a bucket-level and a scope-level read and there is no
 * second filtering rule for the two to disagree in.
 */
export function isInsideContainer(path: readonly string[], container: readonly string[]): boolean {
  return container.every((segment, index) => path[index] === segment);
}

// ============================================================================
// Count assembly
//
// THERE IS NO `seedZeroCounts` HERE, and its absence is a consequence of the one-read
// design rather than an oversight. Every other provider in #789 seeds each declared kind
// at `{ count: 0 }` before overwriting it from catalog rows, because a kind the statement
// answers nothing for would otherwise be missing from the record and its folder would
// disappear. Here the count for each declared kind is produced BY ITERATING THE
// DECLARATION - one `kindObjects()` call per declared kind, each answering a length - so
// every declared kind is in the record by construction and a seed would be a line no
// mutation could kill. The invariant it protects is still pinned, by the test that empties
// every catalog and expects three zeroes rather than an empty record.
// ============================================================================

/** One listed object, as the tree addresses it. */
export function listedObject(path: string[], name: string, kind: string): DatabaseObject {
  return { path, name, kind };
}

/**
 * One `system:indexes` row as the shape `ObjectDetail.indexes` carries.
 *
 * Spelled exactly as `getSchema()` spells it (`introspect.ts`), because both surfaces are
 * live through Phase 1 and an index that reads one way in the tree and another in the flat
 * explorer is the same index described twice. A PRIMARY index carries no `index_key` at
 * all - it keys the document key itself - and it is the only unique index Couchbase has:
 * no secondary GSI enforces uniqueness.
 *
 * Module-private: `relationDetail` below is the only caller, and it is what both the single
 * and the bulk read go through, so an index cannot be spelled two ways.
 */
function indexSchemaOf(row: CouchbaseObjectRow, name: string): IndexSchema {
  const isPrimary = row.is_primary === true;
  const keys = Array.isArray(row.index_key)
    ? row.index_key.filter((key): key is string => typeof key === "string").map(unquoteIndexKey)
    : [];
  return {
    name,
    columns: isPrimary && keys.length === 0 ? [DOCUMENT_KEY_EXPRESSION] : keys,
    unique: isPrimary,
  };
}

/**
 * One relation's `ObjectDetail`, from its columns and the bucket's whole index catalog.
 *
 * ONE mapper for the single read and the bulk read (#789). Two copies would be two chances
 * for a batch to spell an index differently from `describeObject` on the same collection,
 * and every caller joins the two answers on path.
 *
 * The index rows are the BUCKET's, so the filter is what selects this collection's own -
 * and it compares BOTH the scope and the collection, because one collection NAME can live
 * in two scopes. The fixture puts `airline` in `_default` and in `inventory`, each with its
 * own `ix_name` over a different key, so a name-only filter reports the wrong keys rather
 * than merely the wrong count.
 *
 * `foreignKeys` is ALWAYS empty, the measurement behind `declaresForeignKeys: false`: SQL++
 * has no referential constraint at all.
 */
export function relationDetail(
  path: readonly string[],
  keyspace: Keyspace,
  columns: readonly ColumnSchema[],
  indexRows: readonly CouchbaseObjectRow[],
): ObjectDetail {
  const indexes: IndexSchema[] = [];
  for (const row of indexRows) {
    const name = typeof row.object_name === "string" ? row.object_name : undefined;
    const keyspaceName = typeof row.collection_id === "string" ? row.collection_id : undefined;
    const rowKeyspace = resolveKeyspaceOf(keyspace.bucket, row, keyspaceName);
    if (name === undefined) continue;
    if (rowKeyspace.scope !== keyspace.scope || rowKeyspace.collection !== keyspace.collection) continue;
    indexes.push(indexSchemaOf(row, name));
  }
  indexes.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));

  return { path: [...path], columns: [...columns], indexes, foreignKeys: [] };
}
