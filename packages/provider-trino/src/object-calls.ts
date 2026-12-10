/**
 * Trino's object calls: the tree (`objects.tree`), one object's definition text (`objects.source`) and the edit of a
 * catalog function's definition (`objects.edit`), each over the session's `TrinoTransport` under the call's signal.
 * Ported from Studio's legacy provider (src/lib/db/providers/sql/trino/index.ts at 543ead32f: `listContainers` through
 * `refusalPosition`) with its measurements and sentences; the statements, the row shapes and the pure derivations
 * they read live in `objects.ts`.
 *
 * WHAT IS THE PACKAGE'S AND WHAT IS STUDIO'S IN THE EDIT. The package answers what an apply would send, what the part
 * holds now and what an apply did. Studio writes the plan's identity (its version, id, time, engine, address and the
 * fingerprint of the server), seals it, refuses an edit while the connection's read-only mode holds, bounds the reader's
 * text and the unit, compares the part's current text with the text the plan read before it calls the apply, measures
 * the apply's duration, and reads every answer through the SDK's `checkEditAnswer`. The package's own guard is its
 * revision: the apply reads the definition again as its first round trip and refuses to write over one that moved.
 *
 * Every read takes the object model it is handed, the manifest's in the record, so a test can hand a declaration the
 * engine does not have and see every derivation move with it (standing ruling 5g, #789).
 */

import {
  applySourceBound,
  type CallContext,
  type Container,
  type DatabaseObject,
  EDIT_CHARACTER_LIMIT,
  type EditAnswer,
  type EditApplyAnswer,
  type EditApplyRequest,
  type EditCurrentAnswer,
  type EditPlanAnswer,
  type EditPlanRequest,
  type EditPosition,
  type EditRefusalClass,
  type EditRequest,
  type EditStep,
  type KindCount,
  type ObjectDetail,
  type ObjectDetailBatch,
  type ObjectSourceDocument,
  type SourceRequest,
  type TreeAnswer,
  type TreeRequest,
} from "@libredb/provider-sdk/calls";
import type { ComposedObjectKind, ComposedObjectModel } from "@libredb/provider-sdk/manifest";
import { comparePaths } from "@libredb/provider-sdk/objects";
import { mapTrinoError, TrinoQueryError, toThrown } from "./errors";
import { TRINO_CATALOG_LIST_SQL } from "./introspect";
import {
  applyKindCounts,
  containerRead,
  functionSegment,
  type KindCountRow,
  listedObject,
  objectDetailFromRows,
  objectKey,
  objectRead,
  parentCatalog,
  readIdentifier,
  seedZeroCounts,
  sha256Hex,
  TRINO_FUNCTION_COLUMNS,
  TRINO_FUNCTION_KIND,
  TRINO_MATERIALIZED_VIEW_KIND,
  TRINO_OBJECT_MODEL,
  TRINO_REPLACE_CLAUSE,
  TRINO_SOURCE_PART_ID,
  type TrinoContainer,
  type TrinoObjectRead,
  trinoArgumentSignature,
  trinoBulkColumnsSql,
  trinoCreateFunctionIdentity,
  trinoCreateSignature,
  trinoFunctionListSql,
  trinoFunctionSegmentParts,
  trinoMaterializedViewListSql,
  trinoObjectColumnsSql,
  trinoObjectCountsSql,
  trinoObjectSourceSql,
  trinoObjectTargetSql,
  trinoRelationListSql,
  trinoSchemaListSql,
  trinoSentOffsetOf,
  trinoSourceStatementFor,
  trinoSpliceAt,
  trinoTranslationRefusal,
  trinoUnreadableSourceReason,
} from "./objects";
import type { TrinoSession } from "./provider";
import { type TrinoRow, type TrinoTransport, TrinoTransportError } from "./transport";

/**
 * What one object read needs: the session's transport, the call's signal every statement is sent under, and the
 * catalog and schema the connection pins, which mark the session's own containers.
 */
export interface TrinoObjectReader {
  readonly transport: TrinoTransport;
  readonly signal: AbortSignal;
  readonly catalog: string | undefined;
  readonly schema: string | undefined;
}

/**
 * A transport failure CATEGORY -> the apply outcome it is (#789 Phase 3).
 *
 * DATA and never a chain of message tests, which is the rule the design states for every
 * classifier in this phase. The category is a measured seam: `http-transport.ts` maps the
 * coordinator's own fault NAME to it from a table whose every row was probed on 476, so this
 * table is one hop from the wire rather than an inference about wording.
 *
 * `interrupted` is not a refusal class and is spelled out as its own member, because the three
 * categories that produce it are the three where the write's disposition is UNKNOWN: the
 * exchange timed out, it was cancelled, or the coordinator could not be reached with the
 * statement already sent.
 *
 * `resources` is deliberately ABSENT and falls through to `definition` with the coordinator's own
 * sentence, which is the design's rule for a code the classifier does not recognise. A cluster
 * that ran out of memory refused this write and changed nothing, and inventing a sixth refusal
 * class for it would publish a member with no measured producer.
 */
const TRINO_APPLY_VERDICT: Readonly<Record<string, EditRefusalClass | "interrupted">> = Object.freeze({
  unsupported: "unsupported",
  auth: "privilege",
  syntax: "definition",
  "unknown-object": "definition",
  engine: "definition",
  timeout: "interrupted",
  cancelled: "interrupted",
  unreachable: "interrupted",
});

/** A failure's own words, for a sentence that carries it. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The escapes of the characters a sentence spells by name rather than by number. */
const NAMED_ESCAPES: Readonly<Record<string, string>> = Object.freeze({ "\n": "\\n", "\r": "\\r", "\t": "\\t" });

/**
 * `text` as one line: every character an edit answer's sentence or one-line datum never holds (a control, format, line
 * or paragraph separator character, which the SDK's `checkEditAnswer` refuses there) spelled as its escape, `\n`,
 * `\r` and `\t` by name and any other as `\u` and four hexadecimal digits. MEASURED on 476, the formatter renders an
 * identifier verbatim, so a ROW field name holding a line break reaches every sentence that quotes the identity, and
 * an engine's own sentence quotes it too.
 */
function oneLine(text: string): string {
  return text.replace(
    /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu,
    (character) => NAMED_ESCAPES[character] ?? `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

// ============================================================================
// Derivations over the declaration
// ============================================================================

/**
 * How deep the declaration's container levels go: at most two, which the manifest's schema holds (#789 standing ruling
 * 1), so the count of declared levels is the depth.
 */
function containerDepth(model: ComposedObjectModel): number {
  return model.containerLevels.length;
}

/** The declared kind of `id`, or undefined for one the model does not state. */
function findKind(model: ComposedObjectModel, id: string): ComposedObjectKind | undefined {
  return model.objectKinds.find((kind) => kind.id === id);
}

/** A kind the model states, or the refusal naming the engine and the kind. */
function requireKind(model: ComposedObjectModel, kind: string): ComposedObjectKind {
  const spec = findKind(model, kind);
  if (spec === undefined) throw new TrinoQueryError(`Trino declares no object kind "${kind}"`);
  return spec;
}

/**
 * The declared kind `kind` with its source language, or the refusal of a kind the model does not state, a kind that
 * publishes no definition text, and a kind that declares source and no language to render it with, in the words
 * Studio's shared check wrote for the legacy provider.
 */
function requireSourceKind(
  model: ComposedObjectModel,
  kind: string,
): ComposedObjectKind & { readonly sourceLanguage: string } {
  const spec = requireKind(model, kind);
  if (!spec.hasSource) throw new TrinoQueryError(`Trino publishes no definition text for the kind "${kind}"`);
  const { sourceLanguage } = spec;
  if (sourceLanguage === null || sourceLanguage === undefined) {
    throw new TrinoQueryError(
      `Trino declares readable source for the kind "${kind}" and no sourceLanguage to render it with`,
    );
  }
  return { ...spec, sourceLanguage };
}

/**
 * The entry guard of every edit action: a kind the model does not state, a declared kind it does not write back, and an
 * editable kind with no language, each in its own sentence, as Studio's shared guard wrote them for the legacy
 * provider.
 */
function requireEditableKind(
  model: ComposedObjectModel,
  kind: string,
): ComposedObjectKind & { readonly sourceLanguage: string } {
  const spec = requireKind(model, kind);
  if (spec.acceptsSourceEdits !== true) {
    throw new TrinoQueryError(`Trino does not apply an edited definition for the kind "${kind}"`);
  }
  const { sourceLanguage } = spec;
  if (sourceLanguage === null || sourceLanguage === undefined) {
    throw new TrinoQueryError(`Trino declares an editable kind "${kind}" and no sourceLanguage to render it with`);
  }
  return { ...spec, sourceLanguage };
}

/**
 * The truncation sentence of a bulk column read the caller bounded: a copy of Studio's own sentence for a caller's
 * bound, which a package imports nothing of Studio to reach.
 */
function callerBoundTruncationReason(limit: number): string {
  return `the bulk column read was bounded at ${limit} object${limit === 1 ? "" : "s"} by its caller`;
}

// ============================================================================
// The object surface (#789)
// ============================================================================

/** One catalog read under the call's signal. */
async function runObjectRows(reader: TrinoObjectReader, sql: string): Promise<TrinoRow[]> {
  return (await reader.transport.query(sql, { signal: reader.signal })).rows;
}

/**
 * Why a function count or listing cannot be answered for a whole catalog.
 *
 * Carried as one sentence because both reads owe the same explanation, and because it
 * is a fact about the ENGINE rather than about this connection: `SHOW FUNCTIONS` takes a
 * schema, and measured on 476 it cannot be wrapped in a subquery, so there is nothing to
 * aggregate over a catalog without one full exchange per schema in it.
 */
const FUNCTION_SCOPE_REFUSAL =
  "Trino lists catalog functions only with SHOW FUNCTIONS FROM <catalog>.<schema>, which takes one schema and cannot be aggregated, so a whole catalog has no function count. Open a schema to see its functions.";

/**
 * The containers at `parent`: every catalog the coordinator can reach, or one catalog's
 * schemas.
 *
 * The top level is the CLUSTER's catalog list and not the connection's pinned catalog,
 * which is the whole point of the level here: a Trino catalog is a named connector
 * configuration, so one session addresses an Iceberg lake, a PostgreSQL server and a
 * generated dataset side by side. A connection that pins no catalog still has a tree, it
 * just has no marked row in it.
 *
 * `system` and `jmx` are listed rather than filtered. Trino publishes no flag that would
 * separate a plumbing catalog from a data one, both are genuinely queryable, and a name
 * denylist is a boundary this repo has already found unmaintainable (#424).
 *
 * Below the last declared level the answer is `[]` rather than a refusal, because
 * "nothing nests under a schema" is a true statement about Trino and not a caller
 * mistake.
 */
async function listContainers(
  reader: TrinoObjectReader,
  model: ComposedObjectModel,
  parent?: readonly string[],
): Promise<Container[]> {
  const parentPath = parent ?? [];
  // `Container.level` is the index into `containerLevels`, so a container listed under a
  // parent of depth d sits at level d. Derived from the parent rather than written twice
  // as a literal 0 and 1.
  const level = parentPath.length;

  if (level === 0) {
    const rows = await runObjectRows(reader, TRINO_CATALOG_LIST_SQL);
    return rows.flatMap((row) => {
      const name = readIdentifier(row.catalogName);
      if (name === null) return [];
      return [{ path: [name], name, level, isSessionDefault: name === reader.catalog }];
    });
  }
  if (level >= containerDepth(model)) return [];

  const catalog = parentCatalog(model, parentPath);
  const rows = await runObjectRows(reader, trinoSchemaListSql(catalog));
  return rows.flatMap((row) => {
    const name = readIdentifier(row.schemaName);
    if (name === null) return [];
    return [
      {
        path: [...parentPath, name],
        name,
        level,
        // Marked at THIS level too, not only at the catalog. Standing ruling 5a2 (#789):
        // first paint walks the chain to the session default at the DEEPEST declared
        // level, so a two-level engine that marked only its catalogs would open a catalog
        // and stop, having read no counts at all.
        //
        // BOTH halves of the predicate are load-bearing. The connection's schema names a
        // schema in the connection's catalog, so comparing the schema alone would mark a
        // same-named schema in every catalog on the cluster - and on Trino `default` is a
        // schema name several connectors create, so that is the ordinary case rather than
        // an exotic one.
        isSessionDefault: catalog === reader.catalog && name === reader.schema,
      },
    ];
  });
}

/** One schema's function count, or the engine's reason there is no catalog-wide one. */
async function countFunctions(reader: TrinoObjectReader, read: TrinoContainer): Promise<KindCount> {
  if (read.schema === undefined) return { unavailable: FUNCTION_SCOPE_REFUSAL };
  try {
    return { count: (await runObjectRows(reader, trinoFunctionListSql(read.catalog, read.schema))).length };
  } catch (error) {
    return { unavailable: messageOf(error) };
  }
}

/**
 * How many objects of each declared kind one container holds.
 *
 * Two reads rather than one, and they are caught SEPARATELY. The relation kinds come from
 * a `UNION ALL` over `information_schema.tables` and `system.metadata.materialized_views`;
 * the functions come from `SHOW FUNCTIONS`, which is a statement rather than a relation
 * and cannot join the union. Their failure modes are independent - one is the
 * coordinator's own metadata, the other is a per-connector feature - so a refusal of one
 * must not erase the other's honest answer.
 *
 * Three outcomes, and `KindCount` keeps all three apart. A kind the statement answered for
 * carries its count; a kind it did not carries `{ count: 0 }`, because every declared kind
 * is seeded before the read; a kind whose read was refused carries the engine's own
 * sentence, so the object browser can say why a folder has no number instead of showing a
 * zero nobody measured.
 *
 * A FOURTH outcome is not a `KindCount` at all: this read RAISES when a row names a kind
 * the declaration does not hold. That is a defect in this provider rather than an answer
 * about a container, and the three states above have no spelling for it.
 */
async function countObjects(
  reader: TrinoObjectReader,
  model: ComposedObjectModel,
  container: readonly string[],
): Promise<Record<string, KindCount>> {
  const read = containerRead(model, container);
  const declared = model.objectKinds;
  const counts = seedZeroCounts(declared);

  const relationKinds = declared.filter((kind) => kind.id !== TRINO_FUNCTION_KIND);
  if (relationKinds.length > 0) {
    const sql = trinoObjectCountsSql(read, findKind(model, TRINO_MATERIALIZED_VIEW_KIND) !== undefined);
    // The catch wraps the READ and nothing else. `applyKindCounts` is deliberately outside
    // it, because its raise is the guard behind the kind vocabulary of `objects.ts` and it
    // must reach the caller as itself: a spelling this provider has no kind for is a
    // DECLARATION defect, and rewriting it as `{ unavailable }` filed that defect in a folder
    // badge and told the reader the engine had refused a read it answered perfectly.
    //
    // It also erased more than it touched. Every relation kind was blanked, so one
    // unmodelled `table_type` from `information_schema` also wiped the materialized-view
    // count, which comes from `system.metadata.materialized_views` on the other arm of the
    // `UNION ALL`. Only the statement failing genuinely loses every relation kind, and
    // that is the one case still caught here.
    let rows: KindCountRow[] | undefined;
    try {
      rows = (await runObjectRows(reader, sql)) as unknown as KindCountRow[];
    } catch (error) {
      const reason = messageOf(error);
      for (const kind of relationKinds) counts[kind.id] = { unavailable: reason };
    }
    if (rows !== undefined) applyKindCounts(counts, rows);
  }

  if (findKind(model, TRINO_FUNCTION_KIND) !== undefined) {
    counts[TRINO_FUNCTION_KIND] = await countFunctions(reader, read);
  }
  return counts;
}

/** Every relation of one kind, from whichever catalog publishes that kind. */
async function listRelations(
  reader: TrinoObjectReader,
  model: ComposedObjectModel,
  read: TrinoContainer,
  kind: string,
): Promise<DatabaseObject[]> {
  const sql =
    kind === TRINO_MATERIALIZED_VIEW_KIND ? trinoMaterializedViewListSql(read) : trinoRelationListSql(read, kind);
  const rows = await runObjectRows(reader, sql);
  return rows.flatMap((row) => {
    const schema = readIdentifier(row.schemaName);
    const name = readIdentifier(row.objectName);
    if (schema === null || name === null) return [];
    return [listedObject(model, read.catalog, kind, schema, name, name)];
  });
}

/**
 * One schema's catalog-stored functions, each addressed by name AND argument types.
 *
 * A catalog-level call is REFUSED rather than fanned out over the catalog's schemas: the
 * fan-out is one full HTTP exchange per schema, unbounded on a Hive or Iceberg catalog,
 * and `SHOW FUNCTIONS` is the only surface there is - `information_schema` holds no
 * routine catalog on this engine and `system.jdbc.procedures` is EMPTY, whole table,
 * `SELECT count(*)` answering 0 while `SHOW FUNCTIONS FROM memory.app` answers a row for
 * every function this repository's fixture creates (re-measured on 476, 2026-09-13). The
 * emptiness of the whole table is stated rather than a row count for one schema so that
 * the sentence counts nothing and cannot go stale when the fixture grows (#789).
 */
async function listFunctions(
  reader: TrinoObjectReader,
  model: ComposedObjectModel,
  read: TrinoContainer,
): Promise<DatabaseObject[]> {
  if (read.schema === undefined) throw new TrinoQueryError(FUNCTION_SCOPE_REFUSAL);

  const schema = read.schema;
  const rows = await runObjectRows(reader, trinoFunctionListSql(read.catalog, schema));
  return rows.flatMap((row) => {
    const name = readIdentifier(row[TRINO_FUNCTION_COLUMNS.name]);
    const argumentTypes = row[TRINO_FUNCTION_COLUMNS.argumentTypes];
    if (name === null || typeof argumentTypes !== "string") return [];
    // `path` addresses and `name` labels, and here they differ: the segment carries the
    // overload's argument types and the label stays the bare name a person reads.
    return [listedObject(model, read.catalog, TRINO_FUNCTION_KIND, schema, functionSegment(name, argumentTypes), name)];
  });
}

/**
 * The objects of one kind in one container, names only.
 *
 * Ordering is done here rather than with an `ORDER BY`, so one rule covers four kinds read
 * from three different sources: `information_schema.tables`, `system.metadata` and a
 * `SHOW` statement cannot be given one comparable sort clause, and a code-point sort over
 * the produced PATH is what keeps a catalog-level listing grouped by schema.
 */
async function listObjects(
  reader: TrinoObjectReader,
  model: ComposedObjectModel,
  container: readonly string[],
  kind: string,
): Promise<DatabaseObject[]> {
  const read = containerRead(model, container);
  // Two questions, asked in order, and only the DECLARATION answers the first. Deciding
  // "is this kind declared" from whether a statement exists would make the two reads
  // disagree, and would report "declares no object kind" about a kind the model does
  // declare.
  requireKind(model, kind);

  const objects =
    kind === TRINO_FUNCTION_KIND
      ? await listFunctions(reader, model, read)
      : await listRelations(reader, model, read, kind);

  return objects.sort((left, right) => comparePaths(left.path, right.path));
}

/**
 * Columns for one object of one KIND, and two empty arrays that are facts rather than
 * failed reads.
 *
 * There are NO indexes and NO foreign keys to read, in any catalog of any connector:
 * Trino's `information_schema` holds eight views and neither `table_constraints` nor
 * `key_column_usage` is among them, which is the same measurement `declaresForeignKeys:
 * false` rests on (#414).
 *
 * The kind decides everything and nothing here reads the name to work out what it is
 * holding. A function answers three empty arrays without a round trip, which is true of
 * the kind rather than of the object: a routine legitimately has no columns.
 */
async function describeObject(
  reader: TrinoObjectReader,
  model: ComposedObjectModel,
  path: readonly string[],
  kind: string,
): Promise<ObjectDetail> {
  const spec = requireKind(model, kind);
  const read = objectRead(model, spec, path);
  if (spec.role !== "relation") return { path: [...path], columns: [], indexes: [], foreignKeys: [] };

  const rows = await runObjectRows(reader, trinoObjectColumnsSql(read.catalog, read.schema, read.name));
  if (rows.length === 0) {
    // Measured: `CREATE TABLE t ()` is a parser error on this engine, so a relation with
    // no column row is a relation that is not there. Answering `{ columns: [] }` would
    // render a dropped table as a table with no columns.
    throw new TrinoQueryError(`No column row for ${path.join(".")}`);
  }

  return objectDetailFromRows(path, rows);
}

/**
 * Columns for EVERY object of one kind in one container (#789).
 *
 * TWO round trips for a whole folder, constant in the number of objects: the target read
 * plus the column read, which is `describeObject()`'s own statement with the
 * schema-and-name equality replaced by a join against the target. The caller's alternative
 * was one `describeObject` per object, which is one statement each.
 *
 * The four guards are asked in the same order the reference implementation asks them:
 *   1. a kind Trino does not declare RAISES, naming the engine and the kind. An empty
 *      batch would be a claim about the container; an undeclared kind is a fact about the
 *      engine.
 *   2. the container path goes through `containerRead`, the same reader `listObjects`
 *      uses, so the depth and the segment-to-level mapping come from the declaration and
 *      never from a position (standing ruling 5g).
 *   3. a `limit` that is not a positive whole number raises rather than clamping. Here that
 *      guard also protects the STATEMENT: the value is interpolated into a `LIMIT` clause,
 *      because this transport sends text and has no parameter channel at all.
 *   4. a kind with no columns answers `{ details: [] }` with NO round trip. On this engine
 *      that is `function` alone, the one non-relation kind, and it answers so at EITHER
 *      container depth - `listObjects` refuses a catalog-level function read because
 *      `SHOW FUNCTIONS` would have to be fanned out per schema, and there is no fan-out
 *      here because a routine has no columns to read.
 *
 * The bound is the CALLER's. `limit + 1` reaches the target's `LIMIT`, the extra object is
 * dropped and `truncated` carries the caller's own limit; an unbounded call can never
 * report truncation, and nothing here caps the columns of an object.
 *
 * MEMBERSHIP comes from the target read and never from the column read, which is what lets
 * an object the column read answered nothing for come back with an empty list rather than
 * missing. It is also why this read does not repeat the single read's zero-column throw:
 * there an empty answer means the object is not there under that name, here the listing
 * has just said it is.
 */
async function describeObjects(
  reader: TrinoObjectReader,
  model: ComposedObjectModel,
  container: readonly string[],
  kind: string,
  limit?: number,
): Promise<ObjectDetailBatch> {
  const spec = requireKind(model, kind);
  const read = containerRead(model, container);
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
    throw new TrinoQueryError(`A Trino bulk column read limit must be a positive whole number, received ${limit}`);
  }
  if (spec.role !== "relation") return { details: [] };

  // One row more than the bound, so the read itself says whether it stopped short.
  const bound = limit === undefined ? undefined : limit + 1;
  const targetRows = await runObjectRows(reader, trinoObjectTargetSql(read, kind, bound));
  const targets = targetRows.flatMap((row) => {
    const schema = readIdentifier(row.schemaName);
    const name = readIdentifier(row.objectName);
    return schema === null || name === null ? [] : [{ schema, name }];
  });
  // From the READ and never from `targets`, which is what survived `readIdentifier`.
  // A row this cluster answered that cannot be read back would otherwise both drop the
  // object and suppress the flag: the caller would get `limit` details and a claim of
  // completeness while `limit + 1` objects exist.
  const truncated = limit !== undefined && targetRows.length > limit;
  // The extra object the `limit + 1` bound brought back is dropped here, so its rows in
  // the grouping below are simply never read.
  const described = truncated ? targets.slice(0, limit) : targets;

  const columnRows = await runObjectRows(reader, trinoBulkColumnsSql(read, kind, bound));
  const grouped = new Map<string, TrinoRow[]>();
  for (const row of columnRows) {
    // A column row with no usable address is not guarded away, it is keyed away: the empty
    // string is a key no TARGET can produce, because a target is only kept when both its
    // segments read as non-empty identifiers. So such a row lands in a group nothing asks
    // for, and the alternative - an explicit `continue` - would be a line no data can
    // reach while raw lcov reports it as covered (standing ruling 5b).
    const key = objectKey(readIdentifier(row.schemaName) ?? "", readIdentifier(row.objectName) ?? "");
    const existing = grouped.get(key);
    if (existing === undefined) grouped.set(key, [row]);
    else existing.push(row);
  }

  const details = described
    .map((target) =>
      objectDetailFromRows(
        listedObject(model, read.catalog, kind, target.schema, target.name, target.name).path,
        grouped.get(objectKey(target.schema, target.name)) ?? [],
      ),
    )
    // Sorted by PATH, which is what every caller joins the two answers on, and not by the
    // name the statement ordered by: that order is the cluster's and decides only which
    // objects a bound keeps.
    .sort((left, right) => comparePaths(left.path, right.path));

  return truncated ? { details, truncated: { limit, reason: callerBoundTruncationReason(limit) } } : { details };
}

// ============================================================================
// The source read (#789)
// ============================================================================

/**
 * One routine path segment resolved back into the bare name and the signature to match.
 *
 * Through `SHOW FUNCTIONS`, which is the statement that MINTED the segment: the match is
 * `functionSegment(name, argumentTypes) === segment`, reconstructed with the same function
 * `listObjects` builds the path with, so nothing here parses the segment. That matters,
 * because the segment is NOT unambiguously parseable: the fixture holds a function called
 * `we(ird`, whose segment `we(ird(bigint)` has its first parenthesis inside the name.
 *
 * A segment no row reconstructs is ABSENCE and it raises naming the segment. The engine's
 * own sentence for it would not do: measured on 476, `SHOW CREATE FUNCTION` answers
 * `Function not found` for a name that is not there, which names neither the function nor
 * the schema.
 */
async function resolveOverload(
  reader: TrinoObjectReader,
  read: TrinoObjectRead,
): Promise<{ name: string; signature: string }> {
  const rows = await runObjectRows(reader, trinoFunctionListSql(read.catalog, read.schema));
  for (const row of rows) {
    const name = readIdentifier(row[TRINO_FUNCTION_COLUMNS.name]);
    const argumentTypes = row[TRINO_FUNCTION_COLUMNS.argumentTypes];
    if (name === null || typeof argumentTypes !== "string") continue;
    if (functionSegment(name, argumentTypes) === read.name) {
      return { name, signature: trinoArgumentSignature(argumentTypes) };
    }
  }
  throw new TrinoQueryError(`No Trino function ${read.name} in ${read.catalog}.${read.schema}`);
}

/**
 * One object's definition text, as `SHOW CREATE <form>` regenerates it.
 *
 * FOUR KINDS, ONE PART EACH, and all four are `regenerated` rather than `stored`. Trino
 * keeps no copy of the statement anybody typed: measured on 476, a view created as
 * `CREATE VIEW memory.app.customer_names AS SELECT id, name FROM memory.app.customers`
 * reads back as `CREATE VIEW memory.app.customer_names SECURITY DEFINER AS\nSELECT\n  id\n,
 * name\nFROM\n  memory.app.customers`, with a security clause the author never wrote and
 * the projection reformatted. Each is `complete`, because each is a statement that runs as
 * given rather than a body or a bare SELECT.
 *
 * THE VIEW KIND CARRIES A LIMIT THIS READ CANNOT SEE. A Hive-NATIVE view reached through a
 * `hive` connector is not a Trino view at all: what comes back is a MACHINE TRANSLATION of a
 * statement nobody wrote in Trino SQL, and nothing in the reply distinguishes it from a view
 * Trino itself created. That is exactly why `origin` does not claim `stored` for any view
 * here, and why the translation FAILURE - the case where the machine cannot do it - is
 * carried as a REFUSAL with the engine's own sentence instead of being raised.
 *
 * A ROUTINE IS RESOLVED IN TWO STEPS and a relation in one, and the branch is on the
 * declared `role` rather than on the kind id. The reason is a property of a routine rather
 * than of Trino's spelling of one: overloads share a name, so the path's last segment is the
 * disambiguated `plus_one(bigint)` form {@link functionSegment} minted, and `SHOW CREATE
 * FUNCTION` takes the BARE name and answers one row per overload.
 *
 * The text is answered whole: Studio's host cuts a part past its character bound, so the read
 * takes no bound of its own.
 */
async function readObjectSource(
  reader: TrinoObjectReader,
  model: ComposedObjectModel,
  path: readonly string[],
  kind: string,
): Promise<ObjectSourceDocument> {
  const spec = requireSourceKind(model, kind);
  const read = objectRead(model, spec, path);
  const statement = trinoSourceStatementFor(kind);
  // The bare name and the signature to match, for a routine; the segment itself and no
  // signature for a relation, whose reply is one row.
  const resolved: { name: string; signature?: string } =
    spec.role === "routine" ? await resolveOverload(reader, read) : { name: read.name };

  const sql = trinoObjectSourceSql(statement, read.catalog, read.schema, resolved.name);
  let rows: TrinoRow[];
  try {
    rows = await runObjectRows(reader, sql);
  } catch (error) {
    // ONLY the translation failure becomes a refusal, read off the transport's UNMAPPED
    // failure, whose fault name the mapping drops. Every other failure is rethrown, so an
    // object that is not there RAISES rather than telling a user its definition cannot be
    // read (design guarantee 6, #789). Measured on 476, the absence sentences are
    // `Table 'memory.app.no_such_table' does not exist` and
    // `Relation 'memory.app.customer_names' is a view, not a table`, both of which name the
    // object and neither of which is a statement about readability.
    const refusal = trinoTranslationRefusal(error);
    if (refusal === undefined) throw error;
    return {
      path: [...path],
      kind,
      parts: [{ id: TRINO_SOURCE_PART_ID, label: statement.column, unavailable: refusal }],
    };
  }

  const row =
    resolved.signature === undefined
      ? rows[0]
      : rows.find((candidate) => trinoCreateSignature(candidate[statement.column]) === resolved.signature);
  if (row === undefined) {
    throw new TrinoQueryError(`No Trino ${kind} named ${read.name} in ${read.catalog}.${read.schema}`);
  }

  const definition = row[statement.column];
  if (typeof definition !== "string" || definition.trim() === "") {
    return {
      path: [...path],
      kind,
      parts: [
        {
          id: TRINO_SOURCE_PART_ID,
          label: statement.column,
          unavailable: trinoUnreadableSourceReason(statement, read.name, definition),
        },
      ],
    };
  }

  return {
    path: [...path],
    kind,
    parts: [
      {
        id: TRINO_SOURCE_PART_ID,
        label: statement.column,
        text: definition,
        language: spec.sourceLanguage,
        // Both are per-kind facts that happen to agree across all four kinds here, and
        // both are written once rather than per branch: every `SHOW CREATE` form answers a
        // statement that runs as given, and none of them is the author's own bytes.
        form: "complete",
        origin: "regenerated",
        // THE AFFORDANCE, and it is `{ offered: true }` for every readable function with no
        // pre-flight behind it (#789 Phase 3). That absence is MEASURED and not an oversight:
        // whether an apply is possible here is a per-CATALOG fact, measured on 476 with one of
        // five catalogs taking a function and one taking a view, and the only surface that
        // answers it is trying. So the refusal arrives at APPLY time as `unsupported` carrying
        // the connector's own `NOT_SUPPORTED`, errorCode 13, rather than as a guess at build
        // time that would be wrong in both directions on different catalogs of one cluster.
        //
        // Read off the DECLARATION and never off the kind id: `table` and both view kinds
        // answer no `edit` field at all, which is a different fact from an `offered: false`
        // and is what the pane's predicate reads.
        ...(spec.acceptsSourceEdits === true ? { edit: { offered: true as const } } : {}),
      },
    ],
  };
}

// ============================================================================
// The object edit (#789 Phase 3)
// ============================================================================

/**
 * The `SHOW CREATE FUNCTION` reply for ONE NAME, reduced to the ONE overload the path segment
 * addresses: the statement that read it, the bare name, the signature the row was FOUND by,
 * that row's own text, and how many overloads of the name the reply carried.
 *
 * ONE WRITER FOR THREE READERS: the current text, the re-read that `compared` is compared
 * against, and the post-apply verification. THE PLAN IS NOT ONE OF THEM. {@link planEdit}
 * resolves the overload through {@link resolveOverload} instead, deliberately, and the
 * comment at that call says why: the plan resolves the overload the way the pane's own read
 * does, so the object a plan is addressed to is the object the reader was shown.
 *
 * SO THE TWO ROUTES HAVE TO AGREE, and what makes them agree is that
 * {@link trinoFunctionSegmentParts} is the exact inverse of the {@link functionSegment} this
 * provider minted: `resolveOverload` answers the split a live `SHOW FUNCTIONS` row MINTED, and
 * this one answers the split the scan recovers, so they are the same split for any name and
 * any parenthesis-balanced and quote-balanced type list. THAT IS AN ARGUMENT AND NOT A
 * MEASUREMENT, so the suite measures it three ways: the inverse round trip over every function
 * in the fixture, the same round trip over nine shapes the fixture does not hold, and a
 * comparison of the `SHOW CREATE FUNCTION` statement the PLAN sends against the one the APPLY
 * sends, over the whole fixture.
 *
 * WHAT A DRIFT WOULD ACTUALLY COST, measured rather than assumed: with the scan mutated to run
 * left to right, a plan and an apply that were both correct before answer `conflict` with an
 * EMPTY current text and send NO write at all. A drift cannot reach a wrong object, because the
 * object it would reach cannot hash to the token the plan carries. It is a false conflict and
 * never a false apply.
 *
 * The overload is addressed from the PATH SEGMENT rather than from a `SHOW FUNCTIONS` round
 * trip, and that is what lets an apply make its re-read its FIRST round trip, which is what
 * `compared` means.
 *
 * The `SHOW CREATE FUNCTION <name>` reply carries one row per overload of the name, MEASURED
 * on trinodb/trino:476 on 2026-09-14: `memory.app.plus_one` answers two, and the order is not
 * stable, so the row is found by its parameter list and never by its position.
 */
async function readOverload(
  reader: TrinoObjectReader,
  model: ComposedObjectModel,
  spec: ComposedObjectKind,
  path: readonly string[],
  kind: string,
): Promise<{ definition: string | undefined; overloads: number }> {
  const read = objectRead(model, spec, path);
  const parts = trinoFunctionSegmentParts(read.name);
  if (parts === null) {
    // The path segment is not one this provider ever minted. It RAISES rather than refusing,
    // because a refusal reports an engine fact the reader can act on and this is a caller
    // addressing something that cannot exist: every function segment is `name(argumentTypes)`.
    throw new TrinoQueryError(
      `A Trino function path segment is name(argumentTypes), received ${JSON.stringify(read.name)}`,
    );
  }
  const statement = trinoSourceStatementFor(kind);
  const rows = await runObjectRows(reader, trinoObjectSourceSql(statement, read.catalog, read.schema, parts.name));
  const signature = trinoArgumentSignature(parts.argumentTypes);
  const row = rows.find((candidate) => trinoCreateSignature(candidate[statement.column]) === signature);
  const definition = row?.[statement.column];
  return {
    definition: typeof definition === "string" ? definition : undefined,
    // HOW MANY OVERLOADS OF THIS NAME THE REPLY CARRIED, which is a count and not a reading:
    // `SHOW CREATE FUNCTION <name>` answers one row per overload, so this is the engine's own
    // answer to "how many objects wear this name", untouched by any normalisation this file
    // performs. The apply's post-apply control is the only reader (#789 Phase 3): it is the one
    // question about a write that cannot inherit a blind spot from the identity reader, because
    // it never reads an identity.
    overloads: rows.length,
  };
}

/** The editable kind an edit request names, after its part is checked: Trino's source has one part. */
function editedKind(
  model: ComposedObjectModel,
  request: EditRequest,
): ComposedObjectKind & { readonly sourceLanguage: string } {
  const spec = requireEditableKind(model, request.kind);
  if (request.partId !== TRINO_SOURCE_PART_ID) {
    throw new TrinoQueryError(
      `A Trino ${spec.label.toLowerCase()} has one source part, "${TRINO_SOURCE_PART_ID}", received "${request.partId}"`,
    );
  }
  return spec;
}

/**
 * The plan of the ONE statement that replaces a catalog function's definition (#789 Phase 3).
 *
 * THE STRATEGY IS `replace-in-place-statement` AND IT NARROWS THE LOST-UPDATE WINDOW RATHER
 * THAN CLOSING IT, which is stated here because only a transaction closes one and Trino has
 * none across a read and a later write. MEASURED on trinodb/trino:476 on 2026-09-14: a failed
 * `CREATE OR REPLACE FUNCTION` leaves the previous object byte-identical, with no transaction,
 * confirmed on `function` and on `view`; and the round trip is byte-STABLE, so applying the
 * read text back verbatim leaves `SHOW CREATE FUNCTION` answering the same bytes.
 *
 * THE HEADER IS SPLICED AND NEVER ASSEMBLED, and that is a safety property rather than an
 * economy. MEASURED on 476, a view's read text carries `SECURITY DEFINER` although the fixture
 * never typed it, so a header this provider assembled from a catalog row would silently change
 * who the object runs as. Splicing sends the reader's own bytes plus exactly the eleven
 * characters of {@link TRINO_REPLACE_CLAUSE}, and the segment map says which eleven.
 *
 * THE SPLICE IS ANCHORED TO THE FIRST TOKEN AND IS NEVER A GLOBAL REPLACE. A body may hold the
 * word `CREATE`, which the compose fixture's `mentions_create` proves, and a `replaceAll` would
 * rewrite the body as well.
 *
 * THERE IS NO PRIVILEGE PRE-FLIGHT AND THAT ABSENCE IS MEASURED. Whether an apply is possible
 * is a per-CATALOG fact on this engine, measured on 476 with one of five catalogs taking a
 * function and one taking a view, so a plan-time guess would be wrong in both directions on
 * one cluster. The refusal arrives at apply time as `unsupported`, carrying the connector's own
 * `NOT_SUPPORTED`, errorCode 13.
 *
 * FOUR REFUSALS, IN THIS ORDER, and each one answers before anything is written.
 */
async function planEdit(
  reader: TrinoObjectReader,
  model: ComposedObjectModel,
  request: EditPlanRequest,
): Promise<EditPlanAnswer> {
  const spec = editedKind(model, request);
  const read = objectRead(model, spec, request.path);
  // NOT `readOverload`: the PLAN resolves the overload the way the pane's own read does, so
  // the object a plan is addressed to is the object the reader was shown. `SHOW FUNCTIONS` is
  // the statement that MINTED the segment, and matching against it parses nothing.
  const resolved = await resolveOverload(reader, read);
  const statement = trinoSourceStatementFor(request.kind);
  const rows = await runObjectRows(reader, trinoObjectSourceSql(statement, read.catalog, read.schema, resolved.name));
  const row = rows.find((candidate) => trinoCreateSignature(candidate[statement.column]) === resolved.signature);
  const definition = row?.[statement.column];
  if (typeof definition !== "string" || definition.trim() === "") {
    // The same fact and the same sentence the source read answers for an absent overload.
    throw new TrinoQueryError(`No Trino ${request.kind} named ${read.name} in ${read.catalog}.${read.schema}`);
  }

  const refuse = (refusal: EditRefusalClass, sentence: string): EditPlanAnswer => ({
    built: false,
    // `at: { within: "none" }` on every one of them, and it is a fact rather than a default:
    // nothing has been sent, so no engine has reported a position and there is no coordinate to
    // convert. An `outside` here would claim a position was reported and could not be placed.
    refusal: { refusal, sentence: oneLine(sentence), at: { within: "none" } },
  });

  // 1. The read bound. A part the pane could only show TRUNCATED is never editable: submitting
  //    the bounded text back is a truncation dressed as an edit, and it would delete everything
  //    past the bound. The number is the SDK's `EDIT_CHARACTER_LIMIT`, so this refusal and the
  //    pane's bound can never drift apart, and the fixture's `over_limit_fn` is the population:
  //    measured on 476, `SHOW CREATE FUNCTION` answers 1,001,094 characters for it.
  if (definition.length > EDIT_CHARACTER_LIMIT) {
    return refuse(
      "guard",
      `this definition is ${definition.length.toLocaleString("en-US")} characters and the Source pane is ` +
        `bounded at ${EDIT_CHARACTER_LIMIT.toLocaleString("en-US")} characters, so the text you edited is a ` +
        "truncation of it and submitting it back would delete everything past the bound",
    );
  }

  // 2. Byte-identical text. A refusal and never a no-op apply, because sending an apply that
  //    cannot change anything spends a write path, an audit row and a round trip on nothing.
  if (request.text === definition) {
    return refuse("definition", "this text is identical to the definition on the server");
  }

  // 3. The FIRST TOKEN, which is also where the clause goes. Checked before the identity so
  //    the reader who pasted an `ALTER` gets told that rather than a diff of two headers.
  //    STATED PLAINLY: check 4 below would refuse the same texts with the same class, because
  //    the read text is `SHOW CREATE` output and always opens with CREATE, so this check buys
  //    a SENTENCE and not a second safety net, and the suite pins it by that sentence.
  const at = trinoSpliceAt(request.text);
  if (at === null) {
    const firstToken = request.text.trim().split(/\s/)[0];
    return refuse(
      "identity",
      `this text does not begin with CREATE, it begins with "${firstToken}", and LibreDB applies a ` +
        "definition by sending the CREATE statement the server itself printed with OR REPLACE spliced " +
        "into it. Run the statement you want in the SQL editor instead",
    );
  }

  // 4. The identity, which is the QUALIFIED NAME and the ARGUMENT TYPE LIST, read wherever in
  //    the text they are. A first line is not the identity: MEASURED on trinodb/trino:476 on
  //    2026-09-15, the formatter renders an identifier verbatim, so
  //    `CREATE FUNCTION memory.app.nlrow(r ROW("a<newline>b" bigint), y bigint)` is the server's
  //    own text for an object whose parameter list it split across two lines, and a first-line
  //    check ACCEPTED `y bigint` edited to `y varchar` below line one, the apply SUCCEEDED, and
  //    the schema was left holding a SECOND `nlrow` that nothing in this product removes. The
  //    formatter has no width: a function with 200 parameters and deliberately long names
  //    answers 11,845 characters on ONE line. It was the identifier and not the width that
  //    split the header.
  //
  //    {@link trinoCreateFunctionIdentity} is the reader, and it is the same parameter-list scan
  //    the overload resolution and the post-apply verification use, so a plan and an apply
  //    cannot disagree about which object a text names.
  //
  //    BOTH SIDES ARE `CREATE` TEXTS: the submitted side is the reader's own bytes and the
  //    current side is the identity read out of `definition`, which is the SERVER'S OWN
  //    `SHOW CREATE FUNCTION` output. The path segment is only what `address` prints, so the
  //    sentence names the object the way the tree does. Because neither side is a
  //    `SHOW FUNCTIONS` cell, the comparison is the form Trino's OWN identifier rules make
  //    equal, folding an undelimited identifier to lower case and keeping a delimited one, on
  //    the NAME half exactly as on the types. That is what makes `memory.app.PLUS_ONE(x bigint)`
  //    and `memory.app."Plus_One"(x bigint)` plan against `memory.app.plus_one`, all three
  //    measured in place on 476.
  //
  //    Both identities are shown, because the reader's next action is to put the original one
  //    back or to create the new function deliberately, and neither is possible from a sentence
  //    that only says no. Each side spells its type list the way its own source spelled it,
  //    which is why the refusal can show `ROW("ab" bigint)` beside `row("a b" bigint)`: those
  //    two really are two objects on this engine.
  const address = `${read.catalog}.${read.schema}.${read.name}`;
  const submitted = trinoCreateFunctionIdentity(request.text, ["CREATE", statement.object]);
  if (submitted === null) {
    return refuse(
      "identity",
      `LibreDB could not read a CREATE ${statement.object} header out of this text, so it cannot tell ` +
        `whether the text still names ${address}. A definition this product applies opens with ` +
        `CREATE ${statement.object}, the qualified name and the parameter list in parentheses, exactly ` +
        "as the server printed it, and LibreDB adds the OR REPLACE itself. Run the statement you want " +
        "in the SQL editor instead",
    );
  }
  const current = trinoCreateFunctionIdentity(definition, ["CREATE", statement.object]);
  if (submitted.key !== current?.key) {
    return refuse(
      "identity",
      `this text names "${functionSegment(submitted.name, submitted.argumentTypes.join(", "))}" and the ` +
        `object being edited is "${address}", and LibreDB refuses an edited identity rather than sending ` +
        "it. MEASURED on Trino 476, a changed ARGUMENT TYPE LIST or a changed NAME creates a SECOND " +
        "function and leaves this one untouched, while a changed return type and a renamed parameter " +
        "are replaced in place: make the change you want with a CREATE OR REPLACE FUNCTION of your own " +
        "in the SQL editor",
    );
  }

  const step: EditStep = {
    text: `${request.text.slice(0, at)}${TRINO_REPLACE_CLAUSE}${request.text.slice(at)}`,
    language: spec.sourceLanguage,
    // THREE segments and never a scalar prefix length: the reader's text is not a suffix of
    // the sent text, because the eleven characters go INSIDE the first line.
    segments: [
      { from: "user", start: 0, end: at },
      { from: "provider", text: TRINO_REPLACE_CLAUSE },
      { from: "user", start: at, end: request.text.length },
    ],
  };

  return {
    built: true,
    strategy: "replace-in-place-statement",
    unit: { medium: "statement", steps: [step] },
    // NONE. The statement is fully qualified by the catalog and schema segments of its own
    // path, so nothing it does depends on a session another borrower of this connection can
    // move.
    session: [],
    // MEASURED on 476: Trino publishes NO readable revision token in any surface this
    // provider can reach, so the check is a RE-READ inside the apply, compared byte for byte
    // against this digest. That NARROWS the window and does not close it, because the re-read
    // and the write are two round trips.
    revision: { check: "compared", token: await sha256Hex(definition), basis: "SHOW CREATE FUNCTION", scope: "server" },
    // NOTHING. A `CREATE OR REPLACE FUNCTION` that keeps the identity replaces the addressed
    // overload and nothing else, measured on 476: the other overloads of the name are
    // untouched and the reply carries them unchanged. The one way to lose something here is a
    // changed ARGUMENT TYPE LIST, which forks, and that is refused by check 4 above and
    // caught again by the post-apply verification rather than warned about.
    consequences: [],
    preimage: { text: definition, language: spec.sourceLanguage },
  };
}

/**
 * The text the addressed overload holds now, read as the apply's re-read reads it: the empty text where the reply no
 * longer carries the overload, cut and marked at the edit bound.
 */
async function currentText(
  reader: TrinoObjectReader,
  model: ComposedObjectModel,
  request: EditRequest,
): Promise<EditCurrentAnswer> {
  const spec = editedKind(model, request);
  const { definition } = await readOverload(reader, model, spec, request.path, request.kind);
  const bounded = applySourceBound(definition ?? "", EDIT_CHARACTER_LIMIT);
  return {
    current: {
      text: bounded.text,
      language: spec.sourceLanguage,
      ...(bounded.truncated === undefined ? {} : { truncated: bounded.truncated }),
    },
  };
}

/**
 * The reader's own text, recovered from a step alone: each `user` segment names a range of the reader's text, and its
 * bytes sit at a computable offset of the step's text. Undefined where the user segments leave a gap, or where a
 * segment ends before it starts: the SDK's plan check refuses such a segment before Studio stores the plan an apply
 * hands back, so that guard holds a defect only. A copy of Studio's own reader of the same name, which a package
 * imports nothing of Studio to reach (the Redis package keeps the same copy).
 */
function userTextOf(step: EditStep): string | undefined {
  const pieces: { readonly start: number; readonly text: string }[] = [];
  let sent = 0;
  for (const segment of step.segments) {
    if (segment.from === "provider") {
      sent += segment.text.length;
      continue;
    }
    const length = segment.end - segment.start;
    if (length < 0) return undefined;
    pieces.push({ start: segment.start, text: step.text.slice(sent, sent + length) });
    sent += length;
  }
  let recovered = "";
  for (const piece of [...pieces].sort((left, right) => left.start - right.start)) {
    if (piece.start > recovered.length) return undefined;
    const overlap = recovered.length - piece.start;
    if (overlap < piece.text.length) recovered += piece.text.slice(overlap);
  }
  return recovered;
}

/**
 * Where an offset into the sent text lands in the reader's text, 1-based on both axes, or `outside` where it is past
 * the end, in a segment the package wrote, or in a step whose user text has a gap: an editor clamps a coordinate past
 * its text in silence, so a position that is not in the reader's text is never a number. A copy of Studio's own
 * reader of the same name (the Redis package keeps the same copy).
 */
function userPositionOf(step: EditStep, sentOffset: number): EditPosition {
  if (!Number.isInteger(sentOffset) || sentOffset < 0 || sentOffset >= step.text.length) return { within: "outside" };
  let cursor = 0;
  for (const segment of step.segments) {
    const length = segment.from === "provider" ? segment.text.length : segment.end - segment.start;
    if (sentOffset < cursor + length) {
      if (segment.from === "provider") return { within: "outside" };
      const userText = userTextOf(step);
      if (userText === undefined) return { within: "outside" };
      const userOffset = segment.start + (sentOffset - cursor);
      const before = userText.slice(0, userOffset);
      return { within: "user", line: before.split("\n").length, column: userOffset - before.lastIndexOf("\n") };
    }
    cursor += length;
  }
  return { within: "outside" };
}

/** Where a coordinator location lands in the reader's own text, or that it lands nowhere. */
function refusalPosition(step: EditStep, location: { line: number; column: number } | null): EditPosition {
  if (location === null) return { within: "none" };
  const offset = trinoSentOffsetOf(step.text, location.line, location.column);
  return offset === null ? { within: "outside" } : userPositionOf(step, offset);
}

/**
 * One failure of the write, turned into the outcome arm it IS (#789 Phase 3).
 *
 * The CATEGORY decides, from {@link TRINO_APPLY_VERDICT}, and a category not in the table is
 * `definition` with the engine's own sentence rather than a guess. The category and not the
 * integer errorCode, because the transport drops the integer deliberately (its own docblock
 * says it is the less stable of the two) and keeps the stable fault NAME, which is what
 * `refusal.code` carries as DATA.
 *
 * A failure that is not a transport failure at all is not a verdict the engine reached: the
 * statement was handed to the transport and no answer arrived, so it is `interrupted` with
 * `committed: "unknown"`, and a client that retried on it would apply twice.
 */
function applyFailure(step: EditStep, error: unknown): EditApplyAnswer {
  if (!(error instanceof TrinoTransportError)) {
    return { outcome: "interrupted", committed: "unknown", sentence: oneLine(messageOf(error)) };
  }
  const verdict = TRINO_APPLY_VERDICT[error.category];
  if (verdict === "interrupted") {
    return { outcome: "interrupted", committed: "unknown", sentence: oneLine(error.message) };
  }
  return {
    outcome: "refused",
    refusal: {
      refusal: verdict ?? "definition",
      sentence: oneLine(error.message),
      ...(error.code === null ? {} : { code: error.code }),
      // THE WHOLE CONVERSION AND NOT A SUBTRACTION OF ELEVEN. `errorLocation` is 1-based on both
      // axes and points into the text that was SENT, and the splice is on LINE 1 only: measured
      // on 476, a `RETURN nope` body error answers `line 3:8` BOTH bare and spliced. Resolving
      // to an offset and handing that to `userPositionOf` subtracts the splice exactly where the
      // splice is, and answers `outside` for a coordinate that lands inside the clause this
      // product wrote. An uncorrected coordinate is silently CLAMPED by Monaco rather than
      // rejected, so nothing downstream catches this being wrong.
      at: refusalPosition(step, error.location),
    },
  };
}

/**
 * Send the plan, and NEVER the text again (#789 Phase 3, ruling 1a).
 *
 * THREE ROUND TRIPS AT MOST, IN THIS ORDER, and the order is the whole safety argument:
 *
 * 1. the RE-READ, which is what `compared` means. It is the FIRST thing this sends, so
 *    nothing else can sit between the comparison and the write. A definition that moved is a
 *    `conflict` and NOTHING is executed.
 * 2. the plan's statement, verbatim, with no parameters and no re-derivation. Nothing here
 *    re-reads the object to re-assemble a statement.
 * 3. the POST-APPLY RE-READ, which supplies the NEW revision token, and the verification that
 *    goes with it: whether the object the statement WROTE is the object the plan was
 *    addressed to, asked of the identity the sent statement declares and never of whether the
 *    addressed row's RENDERING moved. MEASURED on 476 why that arm is reachable at all: only
 *    the ARGUMENT TYPE LIST and the NAME fork, a changed return type and a renamed parameter are
 *    replaced in place, and the plan's identity check already refuses a fork. This is the
 *    CONTROL that catches a rule this design got wrong, and `undone` is FALSE because Trino
 *    has no transaction to take it back and this design will not issue a DROP.
 *
 * THIS OPENS NO TRANSACTION, which on this engine is a statement of fact rather than a
 * prohibition: a Trino catalog function is created outside any transaction the client can hold.
 *
 * A VERDICT THE ENGINE REACHED IS RETURNED AND NEVER THROWN, and a timeout is `interrupted`: a
 * client that retries an apply whose disposition is unknown applies twice.
 */
async function applyEdit(
  reader: TrinoObjectReader,
  model: ComposedObjectModel,
  request: EditApplyRequest,
): Promise<EditApplyAnswer> {
  if (request.unit.medium !== "statement") {
    // A command unit is not a shape this provider ever issues. It raises rather than refusing,
    // because a refusal reports an engine fact and this is a plan from somewhere else.
    throw new TrinoQueryError("A Trino object edit plan carries a statement unit, received a command");
  }
  const [step] = request.unit.steps;
  const spec = editedKind(model, request);

  const before = await readOverload(reader, model, spec, request.path, request.kind);
  const token = request.revision.check === "unavailable" ? undefined : request.revision.token;
  const current = before.definition ?? "";
  if (token === undefined || (await sha256Hex(current)) !== token) {
    // The server's own text as the comparison read it, so the reader is shown what is there
    // rather than asked to trust a detector. An absent overload answers the empty string,
    // which is what is there.
    return { outcome: "conflict", conflict: "object-changed", current: { text: current, language: step.language } };
  }

  try {
    await reader.transport.query(step.text, { signal: reader.signal });
  } catch (error) {
    return applyFailure(step, error);
  }

  // THE POST-APPLY VERIFICATION ASKS WHETHER THE ADDRESSED ROW WAS REWRITTEN, NOT WHETHER ITS
  // RENDERING MOVED. The read text is the FORMATTER's canonical output, so an edit that differs
  // from the server's bytes and canonicalizes back to them passes the plan's byte-identical
  // refusal and would then trip a rendering comparison. MEASURED on trinodb/trino:476 on
  // 2026-09-14: with `memory.app.plus_one(x bigint)` in place, `CREATE OR REPLACE FUNCTION
  // memory.app.plus_one(x bigint) RETURNS bigint RETURN ((x  +  1)) -- I reformatted this and
  // added a comment` SUCCEEDED and `SHOW CREATE FUNCTION` came back byte-identical to the
  // pre-image, two rows before and two after.
  //
  // WHAT IT ASKS INSTEAD. The question is "is the object this statement wrote the object the
  // plan was addressed to", and on this engine the only SOUND evidence for it is the identity
  // the SENT statement itself declares, read with the same {@link trinoCreateFunctionIdentity}
  // the plan compares with. MEASURED on 476: only the ARGUMENT TYPE LIST and the NAME fork.
  //
  // THE CATALOG'S OWN ROW SET WAS TRIED AS THE RULE AND MEASURED UNSOUND IN BOTH DIRECTIONS:
  // with `plus_one(varchar)` ALREADY present, a plan whose statement declares `(x varchar)` gains
  // NO row while `plus_one(bigint)` was never touched (a false negative, measured), and any other
  // session creating another overload of the same NAME between the write and the re-read gains a
  // row over a legitimate in-place apply (a false positive, by construction). It is not unused:
  // the control at the end of this function asks it, over the one population where the two
  // readings of the sent text disagree.
  //
  // WHAT THE SENT-STATEMENT QUESTION IS A CONTROL ON: it reads the same bytes the plan checked,
  // with the same reader, so it is a control on the PLAN (a plan this provider did not build, or
  // built before somebody else changed the object), and not on the identity reading itself. The
  // question that IS a control on that reading is the engine's row count, asked at the end.
  const after = await readOverload(reader, model, spec, request.path, request.kind);
  const sentStatement = trinoSourceStatementFor(request.kind);
  // The SENT bytes carry the clause this provider spliced, so their keyword prefix is the one
  // this provider wrote, and the constant is where it comes from: three things already have to
  // agree about those eleven characters and a literal here would be a fourth.
  const wrote = trinoCreateFunctionIdentity(step.text, ["CREATE", TRINO_REPLACE_CLAUSE.trim(), sentStatement.object]);
  const addressed = trinoCreateFunctionIdentity(current, ["CREATE", sentStatement.object]);
  if (wrote === null) {
    // A plan whose statement no header can be read out of at all. It cannot say the addressed
    // object was written and it cannot name what was, so it says the first and omits the second.
    return { outcome: "applied-elsewhere", undone: false };
  }
  if (addressed === null || wrote.key !== addressed.key) {
    return {
      outcome: "applied-elsewhere",
      undone: false,
      // WHAT THE SENT STATEMENT DECLARED, minted in the same shape as the path segment that
      // addresses an overload, so the reader can go to the object that is now there. It is the
      // RENDERING and not the comparison signature, which is lower-cased and stripped of its
      // whitespace and quotes and so names no type Trino will parse
      // (`row(abigint,bvarchar)`), and the DECLARED name, QUALIFIED as the statement wrote it,
      // never the addressed one: on a NAME fork the addressed name is precisely the object that
      // was not written.
      wrote: oneLine(functionSegment(wrote.name, wrote.argumentTypes.join(", "))),
    };
  }
  // THE CONTROL ON THE READING ABOVE, and it is a DIFFERENT QUESTION rather than the same one
  // asked twice (#789 Phase 3). A control that shares its rule's reading is blind to exactly the
  // population the rule is blind to: MEASURED on trinodb/trino:476 on 2026-09-15, an edit that
  // deleted one space inside a quoted ROW field name forked the catalog, and both checks called
  // it an in-place edit.
  //
  // So this asks the ENGINE: `SHOW CREATE FUNCTION <name>` answers ONE ROW PER OVERLOAD, and a
  // count never reads an identity. It is asked ONLY WHERE THE TWO READINGS OF THE SENT TEXT
  // DISAGREE: when the name and the argument types the statement WRITES are byte-identical to
  // the pre-image's, the reader did not touch the header, and a row gained in that window is
  // another session's sibling overload, an ordinary event reported as `applied`. When they
  // differ the reader DID edit the header and the folding reading called the edit
  // identity-preserving (a parameter rename, a re-quoting or a case change, all measured in
  // place on 476); a gained row there says that reading was wrong about this text. Inside that
  // narrow population a sibling created by another session between the two reads is reported
  // as a fork: a conjunction of two rare events, and the trade is deliberate.
  const exact =
    wrote.name === addressed.name &&
    wrote.argumentTypes.length === addressed.argumentTypes.length &&
    wrote.argumentTypes.every((type, index) => type === addressed.argumentTypes[index]);
  if (!exact && after.overloads > before.overloads) {
    // NOTHING IS NAMED: the sent statement declares the identity the plan addresses, which is
    // precisely the object that was not written.
    return { outcome: "applied-elsewhere", undone: false };
  }
  // The addressed row's text after the write. It is the EMPTY STRING only when the reply no
  // longer carries the addressed overload at all, which is an out-of-band DROP between the
  // write and this re-read: unmeasured on 476, reported as `applied` because the engine did
  // accept the statement, and a later apply compares against the empty string's digest and
  // answers `conflict` with an empty current text, which is what is there.
  const written = after.definition ?? "";
  return {
    outcome: "applied",
    // The NEW token, because the one the plan carried is by definition the OLD one and a client
    // that re-applied with it would be told the object had not moved.
    revision: { check: "compared", token: await sha256Hex(written), basis: "SHOW CREATE FUNCTION", scope: "server" },
  };
}

// ============================================================================
// The calls
// ============================================================================

/** What one object read of `session` needs under the call's signal. */
function objectReader(session: TrinoSession, ctx: CallContext): TrinoObjectReader {
  return { transport: session.transport, signal: ctx.signal, catalog: session.catalog, schema: session.schema };
}

/**
 * The object tree: the catalogs and a catalog's schemas, each kind's count, a kind's objects, and one object's or a
 * folder's detail, against `model`, the manifest's unless a test hands another.
 */
export async function tree(
  session: TrinoSession,
  request: TreeRequest,
  ctx: CallContext,
  model: ComposedObjectModel = TRINO_OBJECT_MODEL,
): Promise<TreeAnswer> {
  try {
    const reader = objectReader(session, ctx);
    switch (request.action) {
      case "containers":
        return { containers: await listContainers(reader, model, request.parent) };
      case "count":
        return { counts: await countObjects(reader, model, request.container) };
      case "list":
        return { objects: await listObjects(reader, model, request.container, request.kind) };
      case "describe":
        return { detail: await describeObject(reader, model, request.path, request.kind) };
      case "describeMany":
        return await describeObjects(reader, model, request.container, request.kind, request.limit);
    }
  } catch (error) {
    throw toThrown(mapTrinoError(error));
  }
}

/** One object's definition text, against `model`, the manifest's unless a test hands another. */
export async function source(
  session: TrinoSession,
  request: SourceRequest,
  ctx: CallContext,
  model: ComposedObjectModel = TRINO_OBJECT_MODEL,
): Promise<ObjectSourceDocument> {
  try {
    return await readObjectSource(objectReader(session, ctx), model, request.path, request.kind);
  } catch (error) {
    throw toThrown(mapTrinoError(error));
  }
}

/**
 * One edit call on the session, against `model`, the manifest's unless a test hands another: the plan, the part's
 * current text, or the apply, by the request's action.
 */
export async function edit(
  session: TrinoSession,
  request: EditRequest,
  ctx: CallContext,
  model: ComposedObjectModel = TRINO_OBJECT_MODEL,
): Promise<EditAnswer> {
  try {
    const reader = objectReader(session, ctx);
    switch (request.action) {
      case "plan":
        return await planEdit(reader, model, request);
      case "current":
        return await currentText(reader, model, request);
      case "apply":
        return await applyEdit(reader, model, request);
    }
  } catch (error) {
    throw toThrown(mapTrinoError(error));
  }
}
