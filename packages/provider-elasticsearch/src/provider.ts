/**
 * Elasticsearch's and OpenSearch's provider calls (issue #424, Phase 1)
 *
 * SQL over a search cluster's HTTP surface with no runtime dependency: every
 * statement, every schema read and every metric goes through the
 * `SearchTransport` seam, so this file names no endpoint, no envelope key, no
 * product fault name and no status code, and `seam-guard.test.ts` fails the build
 * if it starts to. The wire lives in `http-transport.ts`; the mapping-driven schema
 * lives in `introspect.ts`.
 *
 * ONE implementation serves TWO engines. Everything the two products disagree
 * about on the wire is a row in the transport's dialect table; everything they
 * disagree about HERE is a field of `SearchProduct` (`products.ts`), which the open
 * picks once by the engine it is handed (`productOf`) and every later call reads off
 * the session. So "a third fork is one more constant" stays true rather than
 * aspirational.
 *
 * The query language really is SQL on both products (measured: `POST` the
 * statement, get columns and positional rows back, on a basic licence and on a
 * stock OpenSearch node alike), and `LIMIT n` is correct on both, so Studio writes
 * the page as the manifest states it (`sqlText.paging`). ES|QL is deliberately
 * unused: OpenSearch has none at all, and a surface only one product has cannot be
 * the shared query language.
 *
 * EVERY REQUEST GOES THROUGH THE CALL'S EGRESS SERVICE: the transport the open builds
 * resolves each host it dials through the lookup the open's `ctx.socketEgress`
 * answers, and an open with no service dials nothing. Every request carries the
 * call's signal, which ends the wait at the call's deadline or its cancel.
 *
 * Everything asserted below was measured on 2026-08-19 against Elasticsearch 9.1.4
 * (basic licence, security disabled) and OpenSearch 3.8.0 (security disabled), on
 * stock single nodes with one index of one document. The measurements that shaped
 * the code, in the order they cost the most design:
 *
 * 1. **`OFFSET` exists on one product only.** `SELECT customer FROM probe_orders
 *    LIMIT 2 OFFSET 1` is HTTP 200 on OpenSearch and HTTP 400 on Elasticsearch
 *    (`parsing_exception`, "line 1:43: mismatched input 'OFFSET' expecting <EOF>"),
 *    with or without an `ORDER BY` in front of it. So Elasticsearch's manifest
 *    states the page clause `limit` and OpenSearch's `limit-offset`: Studio writes
 *    `LIMIT n` on both and `OFFSET m` only on OpenSearch, and refuses a later page
 *    on Elasticsearch before anything is sent, rather than sending a clause the
 *    grammar refuses or answering page one again as page two.
 * 2. **Neither product's SQL writes.** `CREATE TABLE t (id BIGINT)` and
 *    `UPDATE probe_orders SET customer = 'x' WHERE id = 1` are both HTTP 400 on
 *    both: Elasticsearch answers `parsing_exception` ("mismatched input 'CREATE'
 *    expecting {'(', 'DEBUG', 'DESC', 'DESCRIBE', 'EXPLAIN', 'SELECT', 'SHOW',
 *    'SYS', 'WITH'}" - the grammar lists everything it accepts, and no mutation is
 *    among them) and OpenSearch answers `SQLFeatureNotSupportedException` ("Query
 *    must start with SELECT, DELETE, SHOW or DESCRIBE: ..."). So the manifest
 *    declares no table creation and no inline row edit, as a fact about the
 *    grammars, not as an unimplemented feature. Documents change through the
 *    document APIs, which this provider does not expose.
 * 3. **An index has no schema above it, and both products say so in SQL.**
 *    Elasticsearch's `SHOW TABLES` answers a `catalog` of `docker-cluster` (the
 *    cluster name) and OpenSearch's answers `TABLE_CAT` `docker-cluster` with
 *    `TABLE_SCHEM` **null**. The catalog is not addressable either - measured,
 *    `SELECT customer FROM "docker-cluster".probe_orders` is a
 *    `parsing_exception` - so the monitoring rows carry NO schema name rather than
 *    a namespace this provider made up. See {@link SEARCH_SCHEMA_NAME}.
 * 4. **Nothing on this surface returns a plan.** The manifest declares no explain,
 *    so the UI hides the Explain button and tab. (Elasticsearch does answer
 *    `EXPLAIN <select>` with its internal plan text, but OpenSearch's SQL plugin
 *    does not, and a tab that works on one of two products behind one code path is
 *    worse than no tab.)
 * 5. **The wire carries no timing and no cancellation.** Neither answer contains a
 *    duration, so `executionTimeMs` is this process's measurement of the exchange -
 *    the only number in existence. And the seam's own header records that an abort
 *    closes the client's socket while the cluster keeps working, so the call's
 *    deadline is a CLIENT deadline and nothing else; the manifest offers no console
 *    cancel, because a call named "cancel" that cancels nothing server-side is a
 *    promise this provider cannot keep.
 *
 * Positional parameters are refused rather than emulated. Both endpoints really do
 * bind them - measured, `{"query":"... WHERE id = ?","params":[1]}` on
 * Elasticsearch and `{"query":"... WHERE id = ?","parameters":[{"type":"integer",
 * "value":"1"}]}` on OpenSearch both answer HTTP 200 - but they spell the request
 * differently, the seam carries the statement alone, and inlining the values here
 * to work around that would be building a SQL-injection site inside a provider.
 * The manifest honours none, so Studio sends none, and one that arrives anyway is
 * refused rather than dropped.
 */

import {
  type CallContext,
  type ColumnSchema,
  type Container,
  type DatabaseObject,
  type DatabaseOverview,
  type ExecuteAnswer,
  type ExecuteRequest,
  type HealthInfo,
  type KindCount,
  type MonitoringPanelAnswer,
  type MonitoringPanelRequest,
  type ObjectDetail,
  type ObjectDetailBatch,
  type ObjectSourceDocument,
  type ObjectSourcePart,
  type OpenAnswer,
  type OpenContext,
  type ProviderImpl,
  type ReadOnlyExecute,
  rowsSource,
  type SourceRequest,
  type StorageStats,
  type TableStats,
  type TreeAnswer,
  type TreeRequest,
} from "@libredb/provider-sdk/calls";
import { composeObjectModel } from "@libredb/provider-sdk/compose";
import type { ComposedObjectKind, ComposedObjectModel, ObjectModel } from "@libredb/provider-sdk/manifest";
import type { LookupSource } from "@libredb/provider-sdk/net";
import { comparePaths } from "@libredb/provider-sdk/objects";
import { formatBytes } from "@libredb/provider-sdk/values";
import manifest from "../libredb-provider.json" with { type: "json" };
import { agentBounds, agentBudgetFailure, type SearchResultLimit } from "./agent-read";
import { resolveConnection } from "./connection";
import {
  SearchAuthenticationError,
  SearchConfigError,
  SearchConnectionError,
  SearchProfileError,
  SearchProviderError,
  SearchQueryError,
  SearchRefusedBeforeSendError,
  toThrown,
} from "./errors";
import { isSystemIndex, toColumns } from "./introspect";
import { productOf, type SearchProduct } from "./products";
import type {
  SearchClusterHealth,
  SearchDialectId,
  SearchEndpoint,
  SearchErrorCategory,
  SearchIndexInfo,
  SearchLoginReach,
  SearchLoginWrites,
  SearchObjectDefinition,
  SearchObjectInfo,
  SearchQueryResult,
  SearchTransport,
} from "./transport";
import { SearchTransportError } from "./transport";

// ============================================================================
// Constants
// ============================================================================

/**
 * The cheapest statement either product will answer, sent at the open so a
 * wrong port, a proxy in front of the cluster, a node whose SQL surface is absent
 * and a rejected credential all surface while the user is still looking at the
 * connection form rather than at their first query.
 *
 * Measured on both: HTTP 200, one column named `1` of type `integer`. It needs no
 * index, so it also succeeds on a cluster that holds nothing yet - which a
 * `SELECT` against a real index would not.
 *
 * It proves the PRODUCT as well as the port, and that is not a side effect: the
 * SQL endpoint path is product-specific, and the wrong one is refused before it
 * reaches any SQL engine (measured - the transport reports that as `unreachable`
 * and quotes the cluster's own wording). So a connected transport is evidence that
 * this connection's engine names the product actually listening.
 */
const CONNECT_PROBE_SQL = "SELECT 1";

/**
 * What the monitoring rows report as an index's schema: nothing.
 *
 * Both products' own SQL surfaces say an index has no namespace above it -
 * OpenSearch answers `TABLE_SCHEM` null and Elasticsearch reports only a `catalog`,
 * which is the cluster name and is not addressable in a statement (both measured;
 * see the file header, point 3). The empty string is therefore the engines' own
 * answer rather than a placeholder, and it renders as no prefix at all in the
 * monitoring tabs, which is exactly right for a surface with no schemas in it.
 *
 * It doubles as the only value the schema FILTER can match: a caller that asks for
 * `public` is asking for a namespace no index can be in, and the honest answer to
 * that is no rows rather than every row.
 */
const SEARCH_SCHEMA_NAME = "";

/**
 * What a value the cluster does not publish is called on screen: "N/A", the word Studio's
 * other providers use for a reading they cannot take, and the one its cache ratio formatter
 * answers for no ratio, copied here as a package imports nothing of Studio. Used for the two
 * `DatabaseOverview` strings a search cluster has no source for and for the health summary's
 * cache ratio; every numeric field says so with a documented zero instead, because the shape
 * has nowhere else to put "unknown".
 */
const SEARCH_UNKNOWN_TEXT = "N/A";

/** The refusal of an open handed no egress service, so no host is ever dialled outside it. */
const SEARCH_NO_EGRESS_SERVICE =
  "This connection was handed no egress service, so the search cluster is not dialled: Studio's host hands one on every call.";

/** The refusal of a read-only execute on a session not opened under the agent read-only profile. */
const READ_ONLY_PROFILE_REQUIRED = "Read-only execution requires a provider opened under the agent read-only profile";

// ============================================================================
// The object surface (#789)
// ============================================================================

/**
 * The kind ids, as constants.
 *
 * `"index"` and `"alias"` are the two words this provider's seam guard also knows as
 * wire vocabulary, and the provider package's `seam-guard.test.ts` exempts a string
 * literal only when it initialises a `SEARCH_KIND_*` constant - so these five lines
 * are the ONLY place either word may be spelled outside `http-transport.ts`, and
 * everything else refers to the constant. That is why they exist as constants at all.
 */
const SEARCH_KIND_INDEX = "index";
const SEARCH_KIND_ALIAS = "alias";
const SEARCH_KIND_PIPELINE = "pipeline";
const SEARCH_KIND_TEMPLATE = "template";
const SEARCH_KIND_STREAM = "stream";

/**
 * Which seam call answers a definition for which kind, and the THREE kinds that have no
 * definition to answer (#789 Phase 2).
 *
 * The object model the manifest declares is ONE for both engines, measured on Elasticsearch
 * 9.1.4 and OpenSearch 3.8.0 on 2026-09-11 with the object fixture applied to both: every
 * endpoint below answered the same shape on both products.
 *
 * Every absence here is a fact about the product, measured on Elasticsearch 9.1.4 and
 * OpenSearch 3.8.0, and each is a DIFFERENT fact, which is why the three are written out
 * rather than lumped together as "not supported":
 *
 * - `index`: `GET /<index>` answers settings the SERVER wrote (`index.uuid`,
 *   `creation_date`, `version.created`, `provided_name`), so what a Source tab would
 *   show is not a definition anybody could re-apply, and the round trip from that answer
 *   back to a `PUT` that recreates the index could not be established.
 * - `alias`: one alias over N indices has ONE DEFINITION PER INDEX and a different
 *   create shape (`POST /_aliases` with an actions array), while the tree deliberately
 *   deduplicates those N rows to one object. There is no single text belonging to the
 *   row that exists.
 * - `stream`: a data stream's definition IS the matching index template, which is a
 *   DIFFERENT OBJECT in a DIFFERENT FOLDER of the same tree. Showing it here would
 *   present another object's definition as this one's, which is exactly what the
 *   per-object reads below refuse to do for a wildcard name.
 *
 * A table rather than a `switch`, for the same reason {@link SEARCH_OBJECT_READERS} is
 * one: the only thing that differs per kind is the call. The DECLARATION decides whether
 * a kind may be read at all and this table decides how, and `readObjectSource` throws by
 * name when the two disagree rather than letting a declared kind fall through.
 */
const SEARCH_SOURCE_READERS: Readonly<
  Record<
    string,
    (transport: SearchTransport, name: string, signal: AbortSignal) => Promise<SearchObjectDefinition | null>
  >
> = Object.freeze({
  [SEARCH_KIND_PIPELINE]: (transport, name, signal) => transport.pipelineSource(name, signal),
  [SEARCH_KIND_TEMPLATE]: (transport, name, signal) => transport.templateSource(name, signal),
});

/** The part id and label of the one part either read answers with (#789). */
const SEARCH_SOURCE_PART_ID = "definition";
const SEARCH_SOURCE_PART_LABEL = "Definition";

/** How many spaces the rendered JSON is indented by. */
const SEARCH_SOURCE_INDENT = 2;

/**
 * Which seam call answers for which kind.
 *
 * A table rather than a `switch`, because the only thing that differs per kind IS the
 * call: every kind is filtered, pathed and sorted by one function below. Adding a kind
 * is a row here and a row in the manifest's object model, and a kind the model declares
 * with no reader here is refused by name when it is read.
 */
const SEARCH_OBJECT_READERS: Readonly<
  Record<string, (transport: SearchTransport, signal: AbortSignal) => Promise<SearchObjectInfo[]>>
> = Object.freeze({
  [SEARCH_KIND_INDEX]: (transport, signal) => transport.indices(signal),
  [SEARCH_KIND_ALIAS]: (transport, signal) => transport.aliases(signal),
  [SEARCH_KIND_STREAM]: (transport, signal) => transport.dataStreams(signal),
  [SEARCH_KIND_PIPELINE]: (transport, signal) => transport.pipelines(signal),
  [SEARCH_KIND_TEMPLATE]: (transport, signal) => transport.templates(signal),
});

/**
 * The kinds whose objects resolve to a MAPPING, and therefore have columns.
 *
 * An index, an alias and a data stream all answer `_mapping` - measured, an alias
 * resolves to the index behind it and a data stream to its current backing index, and
 * both come back keyed by the CONCRETE index name, which the transport already
 * handles. A pipeline and a template are JSON documents with no field list at all, so
 * their detail carries no columns, exactly as a routine, a trigger and a sequence do
 * on the SQL engines.
 *
 * The same three kinds state `hasColumns: true` in the manifest's object model.
 */
const SEARCH_MAPPED_KINDS: readonly string[] = Object.freeze([
  SEARCH_KIND_INDEX,
  SEARCH_KIND_ALIAS,
  SEARCH_KIND_STREAM,
]);

/**
 * The object model the manifest declares for `engine`.
 *
 * @throws {Error} For an engine the manifest does not declare, a defect of the product table.
 */
function objectModelOf(engine: SearchDialectId): ComposedObjectModel {
  const declared = manifest.engines.find((candidate) => candidate.id === engine);
  if (declared === undefined) throw new Error(`libredb-provider.json declares no ${engine} engine`);
  return composeObjectModel(declared.objects as ObjectModel);
}

// ============================================================================
// The session
// ============================================================================

/** Builds one session's transport for a product's dialect, its endpoint and the lookup source of the call's egress. */
export type SearchTransportOpener = (
  dialect: SearchDialectId,
  endpoint: SearchEndpoint,
  lookup: LookupSource,
) => SearchTransport;

/** One open session. */
export interface SearchSession {
  /** The product the open picked by the engine it was handed. */
  readonly product: SearchProduct;
  /** The object model the manifest declares for that engine. */
  readonly model: ComposedObjectModel;
  readonly transport: SearchTransport;
  /**
   * Opened under the agent read-only profile to be sent statements (`policy.readOnly` and `policy.sendsStatements`):
   * only then did the open prove the server and the login, and only then does a read-only execute answer. A read-only
   * session sent no statement (the metadata session an agent's grounding reads) opens as an editor's does.
   */
  readonly readOnlyProfile: boolean;
}

// ============================================================================
// Pure helpers
// ============================================================================

/**
 * Whether a seam failure is the CLUSTER refusing, or nobody answering at all (#789).
 *
 * A source read has to tell those apart, because only the first is a refusal a Source
 * pane may print as this object's own. A dropped socket, an expired client deadline and
 * a cancellation are the SECOND: the cluster said nothing, so a document carrying
 * "connect ECONNREFUSED" as the object's refusal would offer no raise, no retry and
 * nothing to distinguish it from a real denial. MongoDB shipped exactly that defect in
 * this phase and it was fixed rather than argued about.
 *
 * A `switch` with no `default` rather than a set, so a category added to the seam fails
 * the typecheck here instead of quietly joining the raising half.
 */
function isClusterRefusal(category: SearchErrorCategory): boolean {
  switch (category) {
    // The cluster read the request and answered no: a denied endpoint (decided on the
    // one status HTTP itself fixes), a fault it named, a body this client could not
    // read. Each of these has a sentence worth putting in front of the user.
    case "auth":
    case "engine":
    case "syntax":
    case "unknown-object":
    case "unsupported":
      return true;
    // Nobody answered, or this client stopped waiting. Neither is a statement about the
    // object, so both raise.
    case "unreachable":
    case "timeout":
    case "cancelled":
      return false;
  }
}

/**
 * One object's `ObjectDetail`, shared by the single and the bulk read (#789).
 *
 * ONE function because every caller joins the two answers on path, and two copies would be
 * two chances for a batch to describe an object differently from `describeObject` on the
 * same name.
 *
 * `indexes` and `foreignKeys` are ALWAYS empty, and both are facts about the engine rather
 * than unread fields: every mapped field is inverted-indexed as a property of being mapped,
 * so there is no secondary-index object anybody named, and neither product has a foreign
 * key constraint in its model - the same measurement behind `declaresForeignKeys: false`.
 */
function searchObjectDetail(path: readonly string[], columns: ColumnSchema[]): ObjectDetail {
  return { path: [...path], columns, indexes: [], foreignKeys: [] };
}

/**
 * The neutral seam result as console execute answers it: one result set, its columns in
 * the declared order with each one's mapping type, and its rows positional under them.
 *
 * Three things this does NOT do, each deliberate:
 *
 * - No mutation count. The seam carries none, because neither product's SQL
 *   endpoint has a statement that mutates (header point 2), so a second number
 *   here could only ever be zero - which reads as "nothing changed" rather than
 *   "this cannot happen". The count is the rows returned.
 * - No server-reported duration to prefer over the measured one. Neither answer
 *   carries any timing at all, so the caller's measurement of the exchange is the
 *   only number in existence.
 * - No use of `totalHits`. OpenSearch reports the matching-document count beside
 *   every answer and Elasticsearch reports none, so a "showing 50 of 4,812" notice
 *   would appear on one product and never on the other for identical statements -
 *   and it would restate what the page Studio writes already tells the UI. A caveat
 *   attached to every ordinary query is the fastest way to train a user to ignore the
 *   ones that matter. The count is therefore dropped here, knowingly.
 *
 * The declared column order is used verbatim, and it is already unique: the
 * transport upholds the seam's uniqueness invariant, so a duplicated output name
 * reaches the grid as `c` and `c (2)` rather than overwriting. An answer the source
 * could not describe has no columns, and then no rows, rather than columns guessed
 * from the first row. Each column's type is the engine's MAPPING type (`keyword`,
 * `double`, `datetime`), which is what both endpoints declare (measured) and what the
 * schema tree shows for the same field, so the grid and the sidebar speak one
 * vocabulary.
 */
function executeAnswer(result: SearchQueryResult, measuredMs: number): ExecuteAnswer {
  const fields = result.fieldNames ?? [];
  const types = result.columnTypes ?? {};
  const columns = fields.map((name) => (Object.hasOwn(types, name) ? { name, type: types[name] as string } : { name }));
  const rows = result.rows.map((row) => fields.map((name) => row[name]));
  return {
    results: [rowsSource(columns, rows, result.rows.length)],
    warnings: [],
    executionTimeMs: measuredMs,
    pageApplied: false,
  };
}

/**
 * One index as a monitoring row.
 *
 * Documents are the rows and the primary store is all the bytes an index has: the
 * inverted indexes live inside the shard's segments, so the "table" size and the
 * "total" size are the same number rather than one being the other plus an index
 * total. The optional index size stays absent for the same reason - a zero would be
 * a measurement of something that does not exist.
 *
 * The count is the cluster's own, and it counts more documents than a statement can
 * return: measured on OpenSearch, `probe_shapes` reports 2 documents while a count
 * over it answers 1, because its `items` field is `nested` and every nested element
 * is stored as a document of its own. So this number is the index's document count
 * as the cluster reports it, not the number of rows a `SELECT *` would produce, and
 * an index with nested fields will always read higher than its queries do. Deriving
 * it from SQL instead would be a statement per index, on a surface whose grammar the
 * tree must not depend on, to answer a different question than the panel asks.
 *
 * A CLOSED index reports neither a document count nor a size (measured: both arrive
 * as JSON null while the listing still names the index). `TableStats.rowCount`,
 * `totalSize` and `totalSizeBytes` are required numbers, so for those three a closed
 * index has nowhere to read but zero. `tableSize` and `tableSizeBytes` are OPTIONAL,
 * so they are OMITTED instead: a 0 there would be a fabricated measurement rather
 * than a forced one. The cost is deliberate and cluster-wide - the Storage tab gates
 * its Data figure on every row carrying `tableSizeBytes`, so ONE closed index takes
 * that figure to N/A for every open index beside it - and that is what the optional
 * field prescribes, because a partial sum reads as a measurement. The schema tree makes
 * the same distinction with its own optional `rowCount` and `size`.
 */
function toTableStats(index: SearchIndexInfo): TableStats {
  const { sizeBytes } = index;

  return {
    schemaName: SEARCH_SCHEMA_NAME,
    tableName: index.name,
    rowCount: index.docCount ?? 0,
    ...(sizeBytes === null ? {} : { tableSize: formatBytes(sizeBytes), tableSizeBytes: sizeBytes }),
    totalSize: formatBytes(sizeBytes ?? 0),
    totalSizeBytes: sizeBytes ?? 0,
  };
}

/**
 * The cluster's own store, as the one storage row there is - or no row at all.
 *
 * A search cluster has no tablespaces, no data files a user placed and no per-node
 * disk figure crossing this seam, so the honest unit here is the cluster: its name,
 * and the bytes its indices occupy including replicas.
 *
 * `usagePercent` is omitted rather than zeroed because no capacity crosses the seam
 * either, and a zero would render as "0% used" of a disk nobody measured. And an
 * unreported size produces NO row: the seam returns null when the heavier stats read
 * was refused, and a row claiming the cluster stores zero bytes would be a statement
 * the cluster never made - worse than an empty panel that says nothing.
 */
function toStorageStats(health: SearchClusterHealth): StorageStats[] {
  if (health.storeSizeBytes === null) return [];

  return [
    {
      name: health.clusterName,
      size: formatBytes(health.storeSizeBytes),
      sizeBytes: health.storeSizeBytes,
    },
  ];
}

/** An error's own words, or its text. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The time the call has left, in whole milliseconds, and never under one: what a time refusal names. */
function timeLeftMs(ctx: CallContext): number {
  return Math.max(1, Math.round(ctx.deadline - Date.now()));
}

/**
 * The truncation sentence of a bulk column read the caller bounded: a copy of Studio's own sentence for a caller's
 * bound, which a package imports nothing of Studio to reach.
 */
function callerBoundTruncationReason(limit: number): string {
  return `the bulk column read was bounded at ${limit} object${limit === 1 ? "" : "s"} by its caller`;
}

// ============================================================================
// Error mapping
// ============================================================================

/**
 * Normalized transport failure -> the package's error vocabulary, one category to
 * exactly one class.
 *
 * The CATEGORY, never the HTTP status: the seam's header records the status lying
 * in both directions (a missing index is 400 on one product and 404 on the other,
 * while a user's `SELECT 1/0` is 500), so this is the same body-driven rule
 * ClickHouse arrived at in #264. Every category is listed and there is no
 * `default`, so adding one to the seam fails the typecheck here instead of being
 * quietly swallowed as a query error.
 *
 * The four that collapse onto `SearchQueryError` do so because they describe the same
 * event to a user - the cluster read the statement and refused it - and the
 * engine's own wording, carried through the seam verbatim, is what distinguishes
 * them on screen ("line 1:15: Unknown index [nope_missing]" locates the fault far
 * better than a class name). `unsupported` is here rather than under a config
 * error for a measured reason: it is what OpenSearch answers for a MISTYPED
 * leading keyword, which is a statement problem and nothing about the deployment.
 *
 * A value that is not a seam error never came from the cluster (the package's own
 * refusal, the egress service's, or a defect) and passes as it is.
 */
function mapSearchError(error: unknown): unknown {
  if (!(error instanceof SearchTransportError)) return error;

  switch (error.category) {
    case "auth":
      return new SearchAuthenticationError(error.message);
    case "unreachable":
      return new SearchConnectionError(error.message);
    case "timeout":
      // The deadline that expired is this client's, and it is the only one there
      // is; the cluster is still working on the statement.
      return new SearchProviderError(error.message, "timeout");
    case "cancelled":
      return new SearchProviderError(error.message, "cancelled");
    case "syntax":
    case "unknown-object":
    case "unsupported":
    case "engine":
      return new SearchQueryError(error.message);
  }
}

/**
 * Why the connect probe failed, in the vocabulary the connection form reads.
 *
 * A rejected credential stays an authentication failure: calling it a
 * connectivity problem would send the user to check a host that answered
 * perfectly well. Every other failure of ours becomes a connection failure carrying the
 * cluster's own words, which for the two most common mistakes are the useful ones
 * (a refused socket names the code, and the wrong product's endpoint path is
 * quoted verbatim by the cluster that did not route it). A failure that is not ours,
 * such as the egress service's refusal, passes as it is.
 */
function describeConnectFailure(product: SearchProduct, error: unknown): unknown {
  const mapped = mapSearchError(error);
  if (!(mapped instanceof SearchProviderError)) return mapped;
  if (mapped instanceof SearchAuthenticationError || mapped instanceof SearchConfigError) return mapped;
  return new SearchConnectionError(`Failed to connect to ${product.label}: ${mapped.message}`);
}

/** Runs a schema or monitoring read whose seam failures surface as the package's errors. */
async function guarded<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    throw mapSearchError(error);
  }
}

// ============================================================================
// The open: the agent read-only profile's checks of the server and the login
// ============================================================================

/**
 * Proves the SQL plugin's DELETE off, before the version is read and before any agent statement is sent: the
 * setting that turns it on must not read true, and a DELETE on a fresh name no index holds must be refused in one
 * of the measured ways. A setting read or a probe the cluster refuses, and an answer that cannot be read, refuse the
 * profile, so a server that cannot be shown to refuse a DELETE is never admitted. The setting is read with
 * `GET /_cluster/settings`, which a least-privilege user reads with the cluster action `cluster:monitor/state`.
 */
async function assertSqlDeleteOff(product: SearchProduct, transport: SearchTransport, signal: AbortSignal) {
  // Only the settings read needs a privilege of its own; the probe is refused before the plugin resolves any index.
  const refuse = (step: string, need: string, error: unknown): SearchProfileError =>
    new SearchProfileError(
      `The agent read-only profile needs ${product.label} SQL's DELETE proved off, and ${step} failed, so this server is refused${need}: ${messageOf(error)}`,
      "PROFILE_SERVER_UNENFORCED",
    );
  let setting: { setting: string; enabled: boolean | null };
  try {
    setting = await transport.sqlDeleteSetting(signal);
  } catch (error) {
    throw refuse(
      "the settings read",
      " (a user needs the cluster privilege cluster:monitor/state to read the setting)",
      error,
    );
  }
  if (setting.enabled === true) {
    throw new SearchProfileError(
      `The agent read-only profile needs ${product.label} SQL's DELETE off, and this server's ${setting.setting} reads true, so it is refused`,
      "PROFILE_SERVER_UNENFORCED",
    );
  }
  let unrefused: string | null;
  try {
    unrefused = await transport.unrefusedSqlDelete(signal);
  } catch (error) {
    throw refuse("the DELETE probe", "", error);
  }
  if (unrefused !== null) {
    throw new SearchProfileError(
      `The agent read-only profile needs ${product.label} SQL's DELETE off, and a DELETE on a name no index holds was not refused, so this server is refused: ${unrefused}`,
      "PROFILE_SERVER_UNENFORCED",
    );
  }
}

/**
 * The engine's result limit, read at the open so a server whose limit cannot be read is refused before any agent
 * statement is sent. A limit that cannot be read refuses the profile, since an answer could then be cut unseen. The
 * open's value is not kept: an administrator can lower the limit while the session stays pooled, so each read-only
 * execute reads it again before its statement.
 */
async function readResultLimit(product: SearchProduct, transport: SearchTransport, signal: AbortSignal) {
  try {
    await transport.sqlResultLimit(signal);
  } catch (error) {
    throw new SearchProfileError(
      `The agent read-only profile needs ${product.label} SQL's result limit, past which the engine cuts an answer without saying so, and it could not be read, so this server is refused (a user needs the cluster privilege cluster:monitor/state to read it): ${messageOf(error)}`,
      "PROFILE_SERVER_UNENFORCED",
    );
  }
}

/**
 * Admits the agent read-only profile only on a server of a release line whose write refusals were captured
 * (`SearchProduct.checkedSqlReleases`), read from the version payload before any agent statement is sent. A
 * server of another release, another product, or one whose version cannot be read is refused: the version is read
 * with `GET /`, which a least-privilege user reads with the one cluster action `cluster:monitor/main`. Answers the
 * version the server reported, which the login check builds the restricted index names that carry it from.
 */
async function assertCheckedServer(
  product: SearchProduct,
  transport: SearchTransport,
  signal: AbortSignal,
): Promise<string> {
  const checked = `${product.label} ${product.checkedSqlReleases.join(", ")}`;
  let server: { version: string; product: string };
  try {
    server = await transport.version(signal);
  } catch (error) {
    throw new SearchProfileError(
      `The agent read-only profile is checked on ${checked}, and this server's version could not be read, so it is refused (a user needs the cluster privilege cluster:monitor/main to read it): ${messageOf(error)}`,
      "PROFILE_UNSUPPORTED_TARGET",
    );
  }
  const release = /^(\d+\.\d+)\./.exec(server.version)?.[1];
  if (server.product === product.dialect && release !== undefined && product.checkedSqlReleases.includes(release)) {
    return server.version;
  }
  const reported = server.product === product.dialect ? product.label : server.product;
  throw new SearchProfileError(
    `The agent read-only profile is checked on ${checked}, and this server reports ${reported} ${server.version || "with no version"}: its write refusals have not been captured, so it is refused`,
    "PROFILE_UNSUPPORTED_TARGET",
  );
}

/**
 * Refuses a login that holds the cluster privilege `all`, reads a restricted system index the check asks about, or
 * is granted an index privilege with `allow_restricted_indices` in its listed privileges, on this cluster or a remote
 * one, read from the server's own privilege check and listing after the version read and before any agent statement
 * is sent (`SearchProduct.checksLoginReach`). The listing's grants are named where the check finds no
 * restricted index the login reads, so a login that reads one is told what the check found. A server with security
 * off has no login to check and is admitted with the statement check alone; a check that fails or cannot be read
 * refuses the profile, since the login's reach is then unproven.
 */
async function assertNarrowLogin(
  product: SearchProduct,
  transport: SearchTransport,
  version: string,
  signal: AbortSignal,
): Promise<void> {
  let reach: SearchLoginReach | null;
  try {
    reach = await transport.loginReach(version, signal);
  } catch (error) {
    throw new SearchProfileError(
      `The agent read-only profile needs ${product.label}'s own answer to what this login may do, and the check failed, so the connection is refused: ${messageOf(error)}`,
      "PROFILE_PRIVILEGES_TOO_BROAD",
    );
  }
  if (reach === null) return;
  const findings: string[] = [];
  if (reach.clusterAll) findings.push("the cluster privilege all");
  if (reach.everyIndex) findings.push("read on every index, the restricted system indices included");
  else if (reach.restrictedIndices.length > 0) {
    const named =
      reach.restrictedIndices.length === 1
        ? "the restricted system index name or pattern"
        : "the restricted system index names and patterns";
    findings.push(`read on ${named} ${reach.restrictedIndices.join(", ")}`);
  } else if (reach.restrictedGrants !== null) {
    const { local, remote } = reach.restrictedGrants;
    if (local.length > 0) {
      findings.push(`an index privilege granted with allow_restricted_indices on ${local.join(", ")}`);
    }
    if (remote.length > 0) {
      findings.push(`a remote index privilege granted with allow_restricted_indices on ${remote.join(", ")}`);
    }
  }
  if (findings.length === 0) return;
  throw new SearchProfileError(
    `The agent read-only profile needs an ${product.label} login that holds no cluster privilege all, reads no restricted system index and is granted no index privilege with allow_restricted_indices; the user ${reach.user} holds ${findings.join(" and ")}, so the connection is refused. Give the agent a user whose role holds the cluster action cluster:monitor/main and read and view_index_metadata on the indices it reads, without allow_restricted_indices, such as the libredb_agent_read role, or libredb_seed_read for a seed that MCP reads`,
    "PROFILE_PRIVILEGES_TOO_BROAD",
  );
}

/**
 * Refuses a login the security plugin lets call its REST API, or whose document delete by query or index close on a
 * fresh index name passes the plugin's permission check, read after the version read and before any agent statement
 * is sent (`SearchProduct.checksLoginWrites`). A server with its security plugin off has no login to check and
 * is admitted with the statement check alone; a probe that fails or cannot be read refuses the profile, since what
 * the login may do is then unproven.
 */
async function assertLoginWritesNothing(
  product: SearchProduct,
  transport: SearchTransport,
  signal: AbortSignal,
): Promise<void> {
  let writes: SearchLoginWrites | null;
  try {
    writes = await transport.loginWrites(signal);
  } catch (error) {
    throw new SearchProfileError(
      `The agent read-only profile needs ${product.label}'s own answer to what this login may do, and the check failed, so the connection is refused: ${messageOf(error)}`,
      "PROFILE_PRIVILEGES_TOO_BROAD",
    );
  }
  if (writes === null) return;
  const findings: string[] = [];
  if (writes.administersSecurity) findings.push("may call the security plugin's REST API");
  if (writes.deletesDocuments) findings.push("passed the delete by query on a fresh index name");
  if (writes.managesIndices) findings.push("passed the index close on a fresh index name");
  if (findings.length === 0) return;
  throw new SearchProfileError(
    `The agent read-only profile refuses an ${product.label} login that the security plugin lets call its REST API, or whose delete by query or index close on a fresh index name passes the plugin's permission check; these probes narrow the login and do not show that it cannot write, since the statement check and the SQL plugin refuse every write whatever the login. The user ${writes.user} ${findings.join(", and ")}, so the connection is refused. Give the agent a user whose role holds the cluster actions cluster:monitor/main and cluster:monitor/state and only reads on the indices it reads, such as the libredb_agent_read role, or libredb_seed_read for a seed that MCP reads`,
    "PROFILE_PRIVILEGES_TOO_BROAD",
  );
}

/**
 * Proves a server and its login for the agent read-only profile, in the legacy provider's order: the DELETE switch
 * where the product has one, the result limit where the product cuts at one, the release line, then the login's reach
 * or its writes, each as the product states.
 */
async function assertAgentProfile(product: SearchProduct, transport: SearchTransport, signal: AbortSignal) {
  if (product.sqlDeleteSwitch) await assertSqlDeleteOff(product, transport, signal);
  if (product.cutsAtResultLimit) await readResultLimit(product, transport, signal);
  const version = await assertCheckedServer(product, transport, signal);
  if (product.checksLoginReach) await assertNarrowLogin(product, transport, version, signal);
  if (product.checksLoginWrites) await assertLoginWritesNothing(product, transport, signal);
}

/**
 * Opens one session of the engine `ctx` names over the transport `openTransport` builds: the product picked
 * (`productOf`, which refuses an engine the manifest does not declare), the connection resolved, the cluster proven
 * with the connect probe, and, for a session that will be sent an agent's statements, the server and the login proven
 * (`assertAgentProfile`) before any statement is sent. A failed open closes the transport it built.
 */
async function openSession(openTransport: SearchTransportOpener, ctx: OpenContext): Promise<OpenAnswer<SearchSession>> {
  try {
    const product = productOf(ctx.engine);
    const endpoint = resolveConnection(product, ctx);
    const egress = ctx.socketEgress;
    if (egress === undefined) throw new SearchConfigError(SEARCH_NO_EGRESS_SERVICE);
    const transport = openTransport(product.dialect, endpoint, (host) => egress.lookup(host));
    const readOnlyProfile = ctx.policy.readOnly && ctx.policy.sendsStatements;
    try {
      try {
        await transport.query(CONNECT_PROBE_SQL, ctx.signal);
      } catch (error) {
        throw describeConnectFailure(product, error);
      }
      if (readOnlyProfile) await assertAgentProfile(product, transport, ctx.signal);
    } catch (error) {
      transport.close();
      throw error;
    }
    return { handle: { product, model: objectModelOf(product.dialect), transport, readOnlyProfile } };
  } catch (error) {
    throw toThrown(error);
  }
}

/** Releases the session's transport: each statement is its own request, so no server-side session is held. */
function closeSession(session: SearchSession): Promise<void> {
  session.transport.close();
  return Promise.resolve();
}

// ============================================================================
// Query execution
// ============================================================================

/**
 * The editor's statement path. A write is not special-cased: both grammars reject every mutation and each one's
 * message names what it expected instead, which is more useful than anything substituted here.
 */
async function executeEditor(session: SearchSession, statement: string, ctx: CallContext): Promise<ExecuteAnswer> {
  const started = performance.now();
  let result: SearchQueryResult;
  try {
    result = await session.transport.query(statement, ctx.signal);
  } catch (error) {
    throw mapSearchError(error);
  }
  return executeAnswer(result, Math.round(performance.now() - started));
}

/**
 * The engine's result limit, read before one agent statement is sent. A limit that cannot be read refuses that
 * statement before it is sent, since its answer could be cut unseen.
 */
async function statementResultLimit(session: SearchSession, ctx: CallContext): Promise<SearchResultLimit> {
  try {
    return await session.transport.sqlResultLimit(ctx.signal);
  } catch (error) {
    throw new SearchRefusedBeforeSendError(
      `${session.product.label} SQL's result limit, past which the engine cuts an answer without saying so, could not be read, so the statement was not sent (a user needs the cluster privilege cluster:monitor/state to read it): ${messageOf(error)}`,
    );
  }
}

/**
 * The agent read-only profile's statement path.
 *
 * The boundary is the engine's: the endpoint refuses every write and DDL statement, so the statement goes out as
 * written, and where a cluster setting can turn a DELETE on, the open proved it off
 * (`SearchProduct.sqlDeleteSwitch`). Studio's own admission in front of it is defence in depth.
 *
 * Budgets refuse rather than truncate (`agent-read.ts`). The deadline is the call's and the client's alone, refused
 * in the shared time-budget sentence; the cluster keeps working on a statement whose wait ended.
 *
 * Refused on a session the open did not prove: a session opened for the editor has no business running agent
 * semantics. A statement the product's reader cannot read with certainty is refused next, and the one index
 * expression it reads is resolved by the server for the login, in its own resolution and the SQL endpoint's, and
 * refused when either names a target the product keeps from the agent, when they disagree, or when either cannot be
 * read (`SearchProduct.agentStatementCheck`). Each refusal raised before the request, the profile's, the
 * estimate-plan mode's, the statement check's and the result limit's, is a refusal before send, so the agent and MCP
 * say nothing reached the SQL endpoint.
 */
async function executeReadOnly(
  session: SearchSession,
  statement: string,
  readOnly: ReadOnlyExecute,
  ctx: CallContext,
): Promise<ExecuteAnswer> {
  const { product, transport } = session;
  if (!session.readOnlyProfile) throw new SearchRefusedBeforeSendError(READ_ONLY_PROFILE_REQUIRED);
  if (readOnly.mode !== undefined && readOnly.mode !== "execute") {
    throw new SearchRefusedBeforeSendError(`${product.label} composes no estimating plan for the agent`);
  }
  await product.agentStatementCheck(statement, transport, ctx.signal);

  // The limit is read before every statement, never kept from the open: the session is pooled, and a limit lowered
  // meanwhile would cut unseen.
  const limit = product.cutsAtResultLimit ? await statementResultLimit(session, ctx) : null;
  const { bounds, cut } = agentBounds(readOnly.budget, limit);
  const timeMs = timeLeftMs(ctx);
  const started = performance.now();
  let result: SearchQueryResult;
  try {
    result = await transport.queryBounded(statement, bounds, ctx.signal);
  } catch (error) {
    const refusal = agentBudgetFailure(error, product, cut, timeMs);
    if (refusal !== null) throw refusal;
    throw mapSearchError(error);
  }
  return executeAnswer(result, Math.round(performance.now() - started));
}

/** Runs one statement: the agent's read-only path for a read-only execute, the editor's otherwise. */
async function execute(session: SearchSession, request: ExecuteRequest, ctx: CallContext): Promise<ExecuteAnswer> {
  try {
    if (request.params !== undefined && request.params.length > 0) {
      throw new SearchQueryError(
        `${session.product.label} binds statement parameters through a request field this provider does not send, so positional parameters cannot be used`,
      );
    }
    if (request.readOnly !== undefined) return await executeReadOnly(session, request.statement, request.readOnly, ctx);
    return await executeEditor(session, request.statement, ctx);
  } catch (error) {
    throw toThrown(error);
  }
}

// ============================================================================
// Object surface (#789)
// ============================================================================

/** The kind of `id` the session's model declares, or undefined for one it does not. */
function findKind(model: ComposedObjectModel, id: string): ComposedObjectKind | undefined {
  return model.objectKinds.find((kind) => kind.id === id);
}

/**
 * THE 5f SEAM, in one function: the ONLY place a REST listing becomes objects.
 *
 * Standing ruling 5f says the listing must contain exactly what the count counted.
 * On a SQL engine those two drift apart in a second WHERE clause; here there is no
 * WHERE clause and no catalog query at all, so the seam moves to the place where a
 * COUNT and a LISTING could stop being the same call - and on a REST surface that
 * place is the HTTP request itself. A count is `readKind(...).length` per kind and a
 * listing is `readKind(...)` for one kind, so the two go through the same call, the
 * same system filter, the same path construction and the same sort. Nothing is left
 * for them to disagree in.
 *
 * The system filter is the part a fixture cannot certify on its own. A stock
 * Elasticsearch node ships 21 ingest pipelines and 61 index templates of its own, so
 * an unfiltered count reports a user's single pipeline as 22; the transport decides
 * whose an object is, on the same signals it already decides an index by.
 */
async function readKind(
  session: SearchSession,
  container: readonly string[],
  kind: string,
  signal: AbortSignal,
): Promise<DatabaseObject[]> {
  // `Object.hasOwn` and never `kind in`, ruling 5g: a plain object literal carries
  // `Object.prototype`, so a kind id spelled `toString` or `constructor` would
  // resolve up the chain to a function this then calls with a transport. The
  // callers check the DECLARATION; this checks the readers table, and the two
  // disagreeing is a defect in this package rather than anything the engine said.
  if (!Object.hasOwn(SEARCH_OBJECT_READERS, kind)) {
    throw new Error(`${session.product.label} declares the object kind "${kind}" and has no reader for it`);
  }

  const objects = await SEARCH_OBJECT_READERS[kind](session.transport, signal);

  return (
    objects
      .filter((object) => !object.isSystem)
      // The one place a path is CONSTRUCTED rather than read, which is the single
      // exception standing ruling 5g allows to the no-positional-index rule. The
      // container is spread rather than assumed empty, so the construction stays
      // correct under a declaration with levels in it.
      .map((object) => ({ path: [...container, object.name], name: object.name, kind }))
      .sort((left, right) => comparePaths(left.path, right.path))
  );
}

/**
 * The container path a caller handed in, checked against the DECLARATION: the model's
 * container levels, never a hardcoded `0`, so the check moves with the declaration
 * rather than with what this engine happens to be.
 */
function requireContainer(session: SearchSession, container: readonly string[]): void {
  const depth = session.model.containerLevels.length;
  if (container.length !== depth) {
    throw new SearchQueryError(
      `A ${session.product.label} container path has ${depth} segment(s), received ${JSON.stringify(container)}`,
    );
  }
}

/**
 * The object path a caller handed in, checked against the DECLARATION.
 *
 * Derived and never written out: one segment per declared container level plus the
 * object's own name. No kind here declares `attachedTo`, so there is one shape. Shared
 * by `describeObject` and `readObjectSource` so the two cannot come to disagree about
 * what a path of the wrong length is, and so the sentence a caller reads is written
 * once.
 */
function requireObjectPath(session: SearchSession, path: readonly string[], kind: string): void {
  const depth = session.model.containerLevels.length;
  if (path.length !== depth + 1) {
    throw new SearchQueryError(
      `A ${session.product.label} "${kind}" path has ${depth + 1} segment(s), received ${JSON.stringify(path)}`,
    );
  }
}

/** Refuses a kind the session's model does not declare, in the legacy provider's words. */
function requireKind(session: SearchSession, kind: string): ComposedObjectKind {
  const spec = findKind(session.model, kind);
  if (spec === undefined) throw new SearchQueryError(`${session.product.label} declares no object kind "${kind}"`);
  return spec;
}

/**
 * How many objects of each declared kind the cluster holds.
 *
 * Every declared kind is seeded at `{ count: 0 }` from the DECLARATION before any
 * read, so a kind whose listing comes back empty keeps its folder instead of
 * disappearing, and a kind the readers table somehow did not answer for cannot
 * vanish either.
 *
 * A refusal is PER KIND and not per cluster, which is the opposite of MongoDB's
 * call and is measured rather than defensive: these are separate endpoints, a
 * security plugin grants privileges per endpoint, and one of them (the ingest
 * pipeline listing) answers HTTP 404 for "there are none" on a stock OpenSearch
 * node. So one kind's refusal carries the engine's own sentence on that kind's
 * badge and leaves the others alone. The reads are issued together because
 * they are independent cluster-state GETs and a folder count that arrives several
 * round trips late is a tree that opens slowly for no reason.
 */
async function countObjects(
  session: SearchSession,
  container: readonly string[],
  signal: AbortSignal,
): Promise<Record<string, KindCount>> {
  requireContainer(session, container);

  const kinds = session.model.objectKinds;
  const counts: Record<string, KindCount> = Object.fromEntries(kinds.map((kind) => [kind.id, { count: 0 }]));

  await Promise.all(
    kinds.map(async (kind) => {
      try {
        counts[kind.id] = { count: (await readKind(session, container, kind.id, signal)).length };
      } catch (error) {
        // Narrowed to the TRANSPORT's own error type. A badge presents its text as
        // the engine's own sentence, so an internal defect - a TypeError, a broken
        // invariant, a kind with no reader - must not be dressed up as one; it
        // propagates and fails the read that is genuinely broken instead of
        // rendering a JS message on a folder as though the cluster had said it.
        if (!(error instanceof SearchTransportError)) throw error;
        counts[kind.id] = { unavailable: messageOf(mapSearchError(error)) };
      }
    }),
  );
  return counts;
}

/**
 * The objects of one kind, names only.
 *
 * The DECLARATION answers "is this kind declared", not the readers table: deciding
 * it from what the table happens to hold would let the two disagree and would report
 * "declares no object kind" about a kind the model does declare.
 *
 * No `rowCount` and no `sizeBytes` on an index row, even though the index listing
 * carries both. That is a deliberate bound and not an omission: the other kinds
 * have no such numbers at all, so filling them for one kind would make the folder's
 * rows mean different things, and `describeObject` is where one object's detail is
 * paid for.
 */
async function listObjects(
  session: SearchSession,
  container: readonly string[],
  kind: string,
  signal: AbortSignal,
): Promise<DatabaseObject[]> {
  requireKind(session, kind);
  requireContainer(session, container);

  return guarded(() => readKind(session, container, kind, signal));
}

/**
 * One object's fields.
 *
 * The KIND decides and nothing reads the name to work out what it is holding: the
 * lookup requires the listing for THAT kind to contain the path, so asking for a
 * pipeline by the name of an index is a miss rather than an index described as a
 * pipeline. An alias and an index can never collide anyway - measured, the engine
 * refuses an alias that takes an existing index's or data stream's name - but the
 * lookup does not depend on that.
 *
 * A PIPELINE and a TEMPLATE carry no columns, which is the correct answer and not a
 * gap: they are JSON documents with no field list, exactly as a routine, a trigger and
 * a sequence have no columns on the SQL engines. Their definitions are the Source tab.
 */
async function describeObject(
  session: SearchSession,
  path: readonly string[],
  kind: string,
  signal: AbortSignal,
): Promise<ObjectDetail> {
  requireKind(session, kind);
  requireObjectPath(session, path, kind);
  const depth = session.model.containerLevels.length;

  // Neither read is positional. The container is every segment the declaration
  // assigns to a level, and the object's own name is the LAST segment.
  const container = path.slice(0, depth);
  const name = path[path.length - 1] as string;

  return await guarded(async () => {
    // Matched on the whole PATH and not on the name, so the container segments the
    // declaration assigns are load-bearing rather than decorative: at any declared
    // depth the object has to be the one this path addresses, and a container read
    // off the wrong positions no longer finds it.
    const found = (await readKind(session, container, kind, signal)).find(
      (object) => comparePaths(object.path, path) === 0,
    );
    if (found === undefined) {
      throw new SearchQueryError(`No ${session.product.label} ${kind} named ${name}`);
    }

    const columns = SEARCH_MAPPED_KINDS.includes(kind)
      ? toColumns(await session.transport.mapping(name, signal), session.product.unprojectableTypes)
      : [];
    return searchObjectDetail(path, columns);
  });
}

/**
 * Columns for EVERY object of one kind, and the one kind that can be read in one
 * request (#789).
 *
 * WHICH CALL, and why it is not the same one for all three mapped kinds, measured on
 * Elasticsearch 9.1.4 and OpenSearch 3.8.0:
 *
 * - An INDEX is concrete, so `_mapping` over a comma-joined list answers keyed by the
 *   name that was asked for and ONE request serves the whole folder. That is the seam's
 *   `mappings()`, and the request-line limit it splits on is the cluster's own.
 * - An ALIAS and a DATA STREAM resolve to the index behind them and come back keyed by
 *   THAT index. Measured: `GET /probe_orders_alias,alias_two/_mapping`, two aliases on
 *   one index, answers a single `probe_orders` key, and the fixture's alias answers
 *   under the same key as the index itself. There is nothing in that payload to
 *   attribute a mapping back to the alias it was asked for, so those stay one request
 *   per object, issued in parallel and cut by the caller's `limit` first.
 */
async function describeMapped(
  session: SearchSession,
  kind: string,
  chosen: readonly DatabaseObject[],
  signal: AbortSignal,
): Promise<ColumnSchema[][]> {
  const { transport, product } = session;
  if (kind !== SEARCH_KIND_INDEX) {
    return await Promise.all(
      chosen.map(async (object) => toColumns(await transport.mapping(object.name, signal), product.unprojectableTypes)),
    );
  }

  const names = chosen.map((object) => object.name);
  const byIndex = await transport.mappings(names, signal);
  return names.map((name) => {
    const fields = byIndex.get(name);
    // A concrete request answers for every name it was given - a CLOSED index included,
    // measured - and refuses the whole request for one that does not exist. So a name
    // missing from a present answer cannot come from the engine, and saying which index
    // is the honest response: reporting it as a mapping-less index would spell it the
    // same way as an index that really has no mapping, which is an ordinary state.
    if (fields === undefined) {
      throw new SearchQueryError(`${product.label} answered no mapping for the index ${name}`);
    }
    return toColumns(fields, product.unprojectableTypes);
  });
}

/**
 * Columns for every object of one kind, in as few requests as the engine allows (#789).
 *
 * The four guards, in the reference implementation's order: the DECLARATION first,
 * because an undeclared kind is a fact about the engine while an empty answer is a claim
 * about the data; then the container, through the same check a listing uses; then the
 * limit; then the kinds that have no columns at all, which answer `{ details: [] }` with
 * no round trip.
 *
 * THE BOUND IS THE CALLER'S AND THERE IS NO `limit + 1`. That extra row exists to tell a
 * saturated read from an exact one without a second count, and it is unnecessary here:
 * every listing is one REST call answering the cluster's whole set, so the target set is
 * COMPLETE before anything is cut and the comparison is exact. The cut is applied in code
 * after the shared `comparePaths` sort, so a bounded read's membership is this provider's
 * rather than the server's - no listing endpoint here takes an order or a limit.
 *
 * The chunking `mappings()` performs is NOT reported as truncation: it splits one read
 * into several requests and drops nothing, so a `truncated` for it would claim objects
 * were left out when none were.
 */
async function describeObjects(
  session: SearchSession,
  container: readonly string[],
  kind: string,
  limit: number | undefined,
  signal: AbortSignal,
): Promise<ObjectDetailBatch> {
  requireKind(session, kind);
  requireContainer(session, container);
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
    // Not clamped and not ignored: a 0 would answer nothing while reporting a truncation
    // nobody asked for, and a fraction cannot cut a list. Both are caller mistakes.
    throw new SearchQueryError(
      `A ${session.product.label} bulk column read limit must be a positive whole number, received ${limit}`,
    );
  }
  if (!SEARCH_MAPPED_KINDS.includes(kind)) return { details: [] };

  return await guarded(async () => {
    const listed = await readKind(session, container, kind, signal);
    const bounded = limit !== undefined && listed.length > limit;
    const chosen = bounded ? listed.slice(0, limit) : listed;

    const columns = await describeMapped(session, kind, chosen, signal);
    const details = chosen.map((object, index) => searchObjectDetail(object.path, columns[index] ?? []));
    // The bound reported here is the CALLER's and there is no other on this engine's
    // batch. The chunking the transport does to stay inside the cluster's request-line
    // limit is not one: it splits a read into several requests and drops nothing. The
    // sentence itself is Studio's (#789), so one event reads one way on every engine.
    return bounded ? { details, truncated: { limit, reason: callerBoundTruncationReason(limit) } } : { details };
  });
}

/**
 * One refusal document, built in ONE place (#789).
 *
 * The part is written as an object LITERAL carrying `unavailable` and nothing else,
 * never spread from a branch that could also carry a `text`. A part holding both keys
 * COMPILES, because TypeScript's excess-property check on a union admits any property
 * declared on any member of it, and it narrows to the refusal arm while carrying a
 * real definition - which would put a refusal sentence over text the cluster returned.
 */
function sourceRefusal(path: readonly string[], kind: string, unavailable: string): ObjectSourceDocument {
  const part: ObjectSourcePart = { id: SEARCH_SOURCE_PART_ID, label: SEARCH_SOURCE_PART_LABEL, unavailable };
  return { path: [...path], kind, parts: [part] };
}

/**
 * One object's definition text (#789 Phase 2).
 *
 * TWO KINDS CAN ANSWER HERE AND THE DECLARATION SAYS WHICH: `pipeline` and `template`
 * state a `sourceLanguage`, and `index`, `alias` and `stream` state nothing for three
 * different measured reasons written out beside {@link SEARCH_SOURCE_READERS}. The
 * refusal is read off the declaration and never off the kind id, so a kind this engine
 * does not declare at all takes the same path.
 *
 * ONE REQUEST, AND IT NAMES THE OBJECT. There is no listing read first: the endpoint
 * answers for a name directly, and reading the folder to prove the object exists would
 * double every Source tab's cost to answer a question the endpoint answers itself. The
 * kind decides which endpoint, so asking for a pipeline by the name of a template is
 * an absence rather than a template rendered as a pipeline.
 *
 * ABSENCE RAISES AND ONLY A CLUSTER'S ANSWER IS A REFUSAL, and the two are told apart
 * on the wire rather than by guessing. The seam answers null for "the cluster holds no
 * such object", which covers both spellings the two endpoints use for it (measured
 * 2026-09-13: `{}` from the pipeline endpoint and the full error envelope from the
 * template endpoint), and this raises a query error naming the object. A cluster that
 * ANSWERED and refused - a security plugin denying the endpoint, an engine fault, a
 * body this client could not read - becomes a refusal part carrying the cluster's own
 * sentence, unprefixed and unrewritten. ONE arm is the exception: a DENIAL carries the
 * transport's own composed sentence ("Elasticsearch refused the credentials (HTTP 403)"),
 * because security is disabled on both compose services and a bogus `Basic` header is
 * ignored there, so no 401 or 403 body exists to carry through and the status is the
 * only thing observed. A transport failure is neither: nobody answered at all, so it
 * RAISES, because "connect ECONNREFUSED" printed in the Source pane as this object's own
 * refusal has no raise, nothing to retry and nothing distinguishing it from a real
 * denial. That distinction is {@link isClusterRefusal}.
 *
 * A REFUSAL IS PER ENDPOINT and not per cluster, which is the same measurement
 * `countObjects` rests on: these are separate endpoints and a security plugin grants
 * privileges per endpoint, so a pipeline read can be denied while a template read
 * answers.
 *
 * AN EMPTY DEFINITION CANNOT ARRIVE. Measured on Elasticsearch 9.1.4 and OpenSearch
 * 3.8.0 on 2026-09-13: `PUT /_ingest/pipeline/<id>` with `{}` is HTTP 400
 * (`parse_exception`, "[processors] required property is missing") and
 * `PUT /_index_template/<name>` with `{}` is HTTP 400 (`illegal_argument_exception`,
 * "Required [index_patterns]"), so the smallest definition either endpoint will store
 * is `{"processors":[]}` or `{"index_patterns":[...]}`. The rendered text is a JSON
 * object with at least one member and can be neither empty nor whitespace-only.
 *
 * WHAT THE TEXT IS: `form: "complete"`, because the endpoint answers the whole
 * definition rather than a summary of it, and `origin: "rendered"`, because this
 * product prints it. The bytes the cluster sent are NOT what a reader sees: a JSON
 * re-serialisation makes three measured differences (a long past 2^53 loses precision,
 * integer-like keys are hoisted, an exponent is re-spelled). Nothing is dropped, which
 * is what keeps `complete` true. The text is answered whole: Studio's host cuts a part
 * past its character bound (`applySourceBound` at the SDK's `SOURCE_CHARACTER_LIMIT`),
 * so the read takes no bound of its own.
 *
 * The object name is `path[path.length - 1]` and the container is every segment the
 * declaration assigns to a level, never `path[0]`: standing ruling 5g.
 */
async function readObjectSource(
  session: SearchSession,
  path: readonly string[],
  kind: string,
  signal: AbortSignal,
): Promise<ObjectSourceDocument> {
  const { product } = session;
  const spec = findKind(session.model, kind);
  if (spec?.hasSource !== true) {
    throw new SearchQueryError(`${product.label} declares no readable source for the kind "${kind}"`);
  }
  // The Monaco language is READ off the declaration and never defaulted. A `?? "json"`
  // here is dead against the shipped declaration and silently wrong the moment it
  // fires: a kind that gained `hasSource` without a language would be answered `json`
  // for something that is not JSON, and the pane would pick a mode with nothing
  // anywhere saying so.
  const language = spec.sourceLanguage;
  if (language === null) {
    throw new SearchQueryError(
      `${product.label} declares source for the kind "${kind}" and no sourceLanguage, so its text has no ` +
        "language to render in",
    );
  }
  if (!Object.hasOwn(SEARCH_SOURCE_READERS, kind)) {
    throw new Error(`${product.label} declares source for the object kind "${kind}" and has no reader for it`);
  }
  requireObjectPath(session, path, kind);
  const name = path[path.length - 1] as string;

  let definition: SearchObjectDefinition | null;
  try {
    definition = await SEARCH_SOURCE_READERS[kind](session.transport, name, signal);
  } catch (error) {
    if (!(error instanceof SearchTransportError) || !isClusterRefusal(error.category)) {
      throw mapSearchError(error);
    }
    // The cluster's own sentence, unprefixed, exactly as a folder badge carries it.
    return sourceRefusal(path, kind, messageOf(mapSearchError(error)));
  }
  if (definition === null) {
    throw new SearchQueryError(`No ${product.label} ${kind} named ${name}`);
  }

  return {
    path: [...path],
    kind,
    parts: [
      {
        id: SEARCH_SOURCE_PART_ID,
        label: SEARCH_SOURCE_PART_LABEL,
        text: JSON.stringify(definition, null, SEARCH_SOURCE_INDENT),
        language,
        // The endpoint answers the whole definition, so nothing of it is left out.
        form: "complete",
        // PRINTED BY THIS PRODUCT. The cluster answers a JSON document and this prints
        // it; calling that `stored` would show a reader a rendering as an original.
        origin: "rendered",
      },
    ],
  };
}

/**
 * The object tree over the session's model. There is no container level here, so a containers request answers no
 * container: "this engine has no container above an object" is a true statement about a search cluster and not a
 * caller mistake, and the tree opens straight onto the kind folders.
 */
async function tree(session: SearchSession, request: TreeRequest, ctx: CallContext): Promise<TreeAnswer> {
  try {
    switch (request.action) {
      case "containers":
        return { containers: [] as Container[] };
      case "count":
        return { counts: await countObjects(session, request.container, ctx.signal) };
      case "list":
        return { objects: await listObjects(session, request.container, request.kind, ctx.signal) };
      case "describe":
        return { detail: await describeObject(session, request.path, request.kind, ctx.signal) };
      case "describeMany":
        return await describeObjects(session, request.container, request.kind, request.limit, ctx.signal);
    }
  } catch (error) {
    throw toThrown(error);
  }
}

/** One object's definition text. */
async function source(session: SearchSession, request: SourceRequest, ctx: CallContext): Promise<ObjectSourceDocument> {
  try {
    return await readObjectSource(session, request.path, request.kind, ctx.signal);
  } catch (error) {
    throw toThrown(error);
  }
}

// ============================================================================
// Monitoring
// ============================================================================

/**
 * What the cluster is and how much it holds.
 *
 * Three seam calls in parallel, because they answer three different questions and
 * a cluster can refuse one of them: the version payload is unauthenticated on a
 * stock node, the index listing needs monitor privileges per index, and the
 * cluster-wide store size comes from a heavier read that a restricted role may not
 * hold at all (the seam returns null rather than failing for exactly that case).
 *
 * The two vocabulary collisions in this shape are worth naming, because both are
 * counted wrong by the obvious reading:
 *
 * - `tableCount` counts INDICES - an index is the table on this surface - and
 *   counts only the user's, matching what the schema tree shows by default. On a
 *   stock OpenSearch node two of three indices are the engine's own bookkeeping
 *   (measured), so counting everything would report a cluster holding data nobody
 *   put there.
 * - `indexCount` is 0 and stays 0. There is no secondary-index OBJECT to count:
 *   every mapped field is inverted-indexed as a property of being mapped, so
 *   there is nothing a user declared and nothing to name. The schema tree says
 *   the same thing from the other side with `indexes: []`.
 *
 * `databaseSizeBytes` is the CLUSTER's store including replicas, which is what the
 * cluster occupies; the per-index sizes in the schema tree are primaries only, so
 * they deliberately do not sum to this number. It is ABSENT when the cluster
 * published no store size at all, which is not the same claim as a measured zero.
 */
async function readOverview(session: SearchSession, signal: AbortSignal): Promise<DatabaseOverview> {
  const { transport, product } = session;
  return guarded(async () => {
    const [version, health, indices] = await Promise.all([
      transport.version(signal),
      transport.health(signal),
      transport.indices(signal),
    ]);
    const sizeBytes = health.storeSizeBytes;

    return {
      // The product name comes from the session, not from the payload's own
      // distribution field: the connect probe proved which product is listening
      // (the SQL endpoint path is product-specific and the wrong one never reaches
      // a SQL engine, both measured), and `elasticsearch` / `opensearch` in
      // lowercase are wire words rather than the names these products go by.
      version: `${product.label} ${version.version}`,
      // Neither the health nor the version payload carries an uptime, and no other
      // call in this seam does either, so this is unknown rather than a duration
      // computed from something else. A "0s" here would claim the cluster booted
      // this instant.
      uptime: SEARCH_UNKNOWN_TEXT,
      // `activeConnections` is ABSENT, not 0. A search cluster has no sessions and no
      // connection pool: it counts open HTTP connections per node in its stats API,
      // which is not part of this seam, and the shard and node counts that ARE here
      // would be a different number wearing this field's name. So nothing was read,
      // and `DatabaseOverview.activeConnections` is optional precisely so that can be
      // said.
      //
      // Zero still means "not published" for the CEILING beside it, and only for that:
      // `maxConnections` treats 0 and absence as one fact. The Connections card reads a
      // zero maximum as "no limit published" rather than dividing by it.
      maxConnections: 0,
      databaseSize: sizeBytes === null ? SEARCH_UNKNOWN_TEXT : formatBytes(sizeBytes),
      // Absent rather than `?? 0` for the same distinction: the store size is null when
      // the cluster stats read is refused, and a 0 here would say "0 bytes" in the same
      // object whose `databaseSize` above already says "N/A" from the identical input.
      // The Storage tab keys its own refusal off the missing key. A cluster that really
      // stores nothing publishes a real 0 and keeps it.
      ...(sizeBytes === null ? {} : { databaseSizeBytes: sizeBytes }),
      tableCount: indices.filter((index) => !isSystemIndex(index)).length,
      indexCount: 0,
    };
  });
}

/**
 * Documents and bytes per index, from the one listing that reports both.
 *
 * The schema filter is answered without a round trip whenever it names anything at
 * all: an index has no namespace above it (header point 3), so any named schema
 * selects nothing, and a predicate that can never match is slower and less
 * obviously right than not asking. Engine bookkeeping is excluded here exactly as
 * it is in the schema tree, so the two surfaces list the same indices.
 */
async function readTableStats(
  session: SearchSession,
  schema: string | undefined,
  signal: AbortSignal,
): Promise<TableStats[]> {
  if (schema !== undefined && schema !== SEARCH_SCHEMA_NAME) return [];
  return guarded(async () => {
    const indices = await session.transport.indices(signal);
    return indices.filter((index) => !isSystemIndex(index)).map(toTableStats);
  });
}

/** The cluster's own store, as the one storage unit a search cluster has. */
async function readStorage(session: SearchSession, signal: AbortSignal): Promise<StorageStats[]> {
  return guarded(async () => toStorageStats(await session.transport.health(signal)));
}

/**
 * One monitoring panel.
 *
 * The performance panel is empty and asks the cluster nothing: every field of
 * `PerformanceMetrics` is optional, and a search cluster's query cache, request cache
 * and per-node counters live in its stats APIs, none of which is a call of this seam.
 * Emptiness rather than zeroes is the load-bearing part: the cache ratio is scored
 * critical below 80, so a "neutral" 0 would paint a red critical cache fault on every
 * healthy cluster; the monitoring tabs default an ABSENT ratio to a healthy 100
 * instead. These numbers do exist on both products' stats endpoints, so widening the
 * seam by one call is what a future phase would do.
 *
 * The slow queries panel is empty: Elasticsearch's slow log is written to the node's
 * LOG FILE, which no API returns, and OpenSearch's top-N queries index is a surface one
 * of the two products has behind one code path. The active sessions panel is empty: a
 * search cluster has no session concept, and a running search TASK measured in
 * milliseconds lives in a task API this seam does not carry. The index statistics panel
 * is empty: every mapped field is inverted-indexed inside the shard's segments, with no
 * name, size or usage counter of its own, and the INDEX in "Elasticsearch index" is
 * this provider's table, which the tables panel reports. Empty rather than thrown in
 * each case: nothing is broken and nothing is misconfigured, so a monitoring tab
 * renders as quiet, not as failed.
 */
async function panel(
  session: SearchSession,
  request: MonitoringPanelRequest,
  ctx: CallContext,
): Promise<MonitoringPanelAnswer> {
  try {
    switch (request.panel) {
      case "overview":
        return { overview: await readOverview(session, ctx.signal) };
      case "performance":
        return { performance: {} };
      case "slowQueries":
        return { slowQueries: [] };
      case "activeSessions":
        return { activeSessions: [] };
      case "tables":
        return { tables: await readTableStats(session, request.schema, ctx.signal) };
      case "indexes":
        return { indexes: [] };
      case "storage":
        return { storage: await readStorage(session, ctx.signal) };
    }
  } catch (error) {
    throw toThrown(error);
  }
}

/**
 * The health summary, composed from the reads that have a source.
 *
 * The three empty or unavailable fields are the same facts the panels state, and they
 * are written out here rather than mapped from them: a mapper over a list that is
 * always empty would be a body no test can reach. No `activeConnections`: the overview
 * publishes no count for the reason stated there, and there is no second source to
 * read it from, so composing a key here would invent the figure this seam cannot
 * measure.
 */
async function health(session: SearchSession, ctx: CallContext): Promise<HealthInfo> {
  try {
    const overview = await readOverview(session, ctx.signal);
    return {
      databaseSize: overview.databaseSize,
      cacheHitRatio: SEARCH_UNKNOWN_TEXT,
      slowQueries: [],
      activeSessions: [],
    };
  } catch (error) {
    throw toThrown(error);
  }
}

/**
 * The implementation the package's record serves for both engines, every session's transport built by
 * `openTransport`: the SDK's text transport in the record (`http-transport.ts`), a recording one in a test.
 *
 * No maintenance facet: nothing here has a SQL-reachable maintenance analogue. Refreshing, merging segments and
 * clearing caches are index APIs on the cluster rather than statements, and a running search cannot be cancelled
 * through this surface (an abort closes this client's socket while the cluster keeps working, measured), so the
 * manifest offers no maintenance call and Studio refuses one before the record is asked.
 */
export function searchProviderImpl(openTransport: SearchTransportOpener): ProviderImpl<SearchSession> {
  return {
    open: (ctx) => openSession(openTransport, ctx),
    close: closeSession,
    health,
    console: { execute },
    objects: { tree, source },
    monitoring: { panel },
  };
}
