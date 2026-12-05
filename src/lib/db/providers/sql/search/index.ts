/**
 * Elasticsearch / OpenSearch Database Provider (issue #424, Phase 1)
 *
 * SQL over a search cluster's HTTP surface with no runtime dependency: every
 * statement, every schema read and every metric goes through the
 * `SearchTransport` seam, so this file names no endpoint, no envelope key, no
 * product fault name and no status code, and `seam-guard.test.ts` fails the build
 * if it starts to. The wire lives in `http-transport.ts`; the mapping-driven schema
 * lives in `introspect.ts`.
 *
 * ONE implementation serves TWO type-ids. Everything the two products disagree
 * about on the wire is a row in the transport's dialect table; everything they
 * disagree about HERE is a field of {@link SearchProduct}, and there is exactly one
 * such field (see `prepareQuery`). The two exported classes are therefore thin by
 * construction - a subclass that only names its product - which is the shape that
 * makes "a third fork is one more constant" true rather than aspirational.
 *
 * It extends `SQLBaseProvider` because the query language really is SQL on both
 * products (measured: `POST` the statement, get columns and positional rows back,
 * on a basic licence and on a stock OpenSearch node alike) and because the shared
 * limiter's `LIMIT n` is correct on both. ES|QL is deliberately unused: OpenSearch
 * has none at all, and a surface only one product has cannot be the shared query
 * language.
 *
 * Everything asserted below was measured on 2026-08-19 against Elasticsearch 9.1.4
 * (basic licence, security disabled) and OpenSearch 3.8.0 (security disabled), on
 * stock single nodes with one index of one document. The measurements that shaped
 * the code, in the order they cost the most design:
 *
 * 1. **`OFFSET` exists on one product only.** `SELECT customer FROM probe_orders
 *    LIMIT 2 OFFSET 1` is HTTP 200 on OpenSearch and HTTP 400 on Elasticsearch
 *    (`parsing_exception`, "line 1:43: mismatched input 'OFFSET' expecting <EOF>"),
 *    with or without an `ORDER BY` in front of it. The inherited limiter emits
 *    exactly that clause for any page after the first, so on Elasticsearch the
 *    editor's "load more" would turn a working statement into a syntax error.
 *    `prepareQuery` refuses to produce it - see the method for why it refuses
 *    LOUDLY rather than by leaving the statement alone.
 * 2. **Neither product's SQL writes.** `CREATE TABLE t (id BIGINT)` and
 *    `UPDATE probe_orders SET customer = 'x' WHERE id = 1` are both HTTP 400 on
 *    both: Elasticsearch answers `parsing_exception` ("mismatched input 'CREATE'
 *    expecting {'(', 'DEBUG', 'DESC', 'DESCRIBE', 'EXPLAIN', 'SELECT', 'SHOW',
 *    'SYS', 'WITH'}" - the grammar lists everything it accepts, and no mutation is
 *    among them) and OpenSearch answers `SQLFeatureNotSupportedException` ("Query
 *    must start with SELECT, DELETE, SHOW or DESCRIBE: ..."). So the provider
 *    declares no `createTable` and `supportsInlineRowEdit` is false as a fact
 *    about the grammars, not as an unimplemented feature. Documents change through the
 *    document APIs, which this provider does not expose.
 * 3. **An index has no schema above it, and both products say so in SQL.**
 *    Elasticsearch's `SHOW TABLES` answers a `catalog` of `docker-cluster` (the
 *    cluster name) and OpenSearch's answers `TABLE_CAT` `docker-cluster` with
 *    `TABLE_SCHEM` **null**. The catalog is not addressable either - measured,
 *    `SELECT customer FROM "docker-cluster".probe_orders` is a
 *    `parsing_exception` - so the monitoring rows carry NO schema name rather than
 *    a namespace this provider made up. See {@link SEARCH_SCHEMA_NAME}.
 * 4. **Nothing on this surface returns a plan.** `supportsExplain` is false and no
 *    `explainFormat` is declared, so the UI hides the Explain button and tab and
 *    `src/lib/explain/` is untouched. (Elasticsearch does answer `EXPLAIN <select>`
 *    with its internal plan text, but OpenSearch's SQL plugin does not, and a tab
 *    that works on one of two products behind one code path is worse than no tab.)
 * 5. **The wire carries no timing and no cancellation.** Neither answer contains a
 *    duration, so `executionTime` is this process's measurement of the exchange -
 *    the only number in existence. And the seam's own header records that an abort
 *    closes the client's socket while the cluster keeps working, so the deadline
 *    below is a CLIENT deadline and nothing else; `cancelQuery` is deliberately not
 *    implemented, because a method named "cancel" that cancels nothing server-side
 *    is a promise this provider cannot keep.
 *
 * Positional parameters are refused rather than emulated. Both endpoints really do
 * bind them - measured, `{"query":"... WHERE id = ?","params":[1]}` on
 * Elasticsearch and `{"query":"... WHERE id = ?","parameters":[{"type":"integer",
 * "value":"1"}]}` on OpenSearch both answer HTTP 200 - but they spell the request
 * differently, the seam carries the statement alone, and inlining the values here
 * to work around that would be building a SQL-injection site inside a provider.
 * Refusing is the same call `clickhouse/index.ts` makes for the same reason (#264).
 */

import { SQLBaseProvider } from "../sql-base";
import {
  agentIndexReference as elasticsearchIndexReference,
  assertReferenceVisible as assertElasticsearchReferenceVisible,
} from "./elasticsearch-agent-index-fence";
import { checkOpenSearchAgentStatement } from "./opensearch-agent-index-fence";
import {
  assertReadOnlyBudget,
  byteBudgetSentence,
  ROW_BUDGET_PREFIX,
  rowBudgetSentence,
  TIME_BUDGET_PREFIX,
} from "@/lib/db/read-only-budget";
import {
  AuthenticationError,
  ByteBudgetRefusal,
  ConnectionError,
  DatabaseConfigError,
  ExecutionProfileError,
  OffsetUnsupportedError,
  QueryCancelledError,
  QueryError,
  RefusedBeforeSendError,
  RowBudgetRefusal,
  TimeBudgetRefusal,
  TimeoutError,
} from "@/lib/db/errors";
import { applySourceBound } from "@libredb/provider-sdk/calls";
import { callerBoundTruncationReason, containerDepth, declaredKinds, findKind } from "@/lib/db/object-kinds";
import { comparePaths } from "@libredb/provider-sdk/objects";
import {
  type ActiveSessionDetails,
  type ColumnSchema,
  type Container,
  type DatabaseConnection,
  type DatabaseObject,
  type DatabaseOverview,
  type HealthInfo,
  type IndexStats,
  type KindCount,
  type MaintenanceResult,
  type MaintenanceType,
  type ObjectDetail,
  type ObjectDetailBatch,
  type ObjectKindSpec,
  type ObjectSourceDocument,
  type ObjectSourcePart,
  type PerformanceMetrics,
  type PreparedQuery,
  type ProviderCapabilities,
  type ProviderBuildContext,
  type ProviderLabels,
  type ProviderOptions,
  type QueryPrepareOptions,
  type QueryResult,
  type ReadOnlyStatementBudget,
  type ReadOnlyStatementMode,
  type SlowQueryStats,
  type StorageStats,
  type TableStats,
  type LegacyProviderBuild,
} from "@/lib/db/types";
import { requireEgressDecision } from "@/lib/db/http/egress-policy";
import { formatCacheHitRatio } from "@/lib/monitoring-cache-ratio";
import { formatBytes } from "@libredb/provider-sdk/values";
import { SearchHttpTransport } from "./http-transport";
import { isSystemIndex, toColumns } from "./introspect";
import {
  SearchBoundsError,
  type SearchClusterHealth,
  type SearchDialectId,
  type SearchErrorCategory,
  type SearchIndexInfo,
  type SearchLoginReach,
  type SearchLoginWrites,
  type SearchObjectDefinition,
  type SearchObjectInfo,
  type SearchQueryResult,
  type SearchTransport,
  SearchTransportError,
} from "./transport";

// ============================================================================
// Constants
// ============================================================================

/**
 * The cheapest statement either product will answer, sent at connect time so a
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
 * this connection's type-id names the product actually listening.
 */
const CONNECT_PROBE_SQL = "SELECT 1";

/**
 * The port the connection form prefills, and the same floor the transport applies
 * when a connection names none.
 *
 * Both products ship on 9200 out of the box, TLS included - a secured deployment
 * serves HTTPS on that same port rather than on a second well-known one - so there
 * is one number here rather than a plain/TLS pair. The literal is repeated rather
 * than imported because the transport's copy is wire configuration and this one is
 * a UI default; `packages/provider-druid/src/connection.ts` and `clickhouse/index.ts` do the same.
 */
const SEARCH_DEFAULT_PORT = 9200;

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
 * What a value the cluster does not publish is called on screen.
 *
 * "N/A" is the spelling `sqlite.ts`, `oracle/index.ts`, SQL Server's package session and `druid` already use
 * for a reading they cannot take, so this is the repo's existing word rather than a
 * new one. Used for the two `DatabaseOverview` strings a search cluster has no
 * source for; every numeric field says so with a documented zero instead, because
 * the shape has nowhere else to put "unknown".
 */
const SEARCH_UNKNOWN_TEXT = "N/A";

/**
 * The one statement that can change what the schema tree shows.
 *
 * `DELETE` is in OpenSearch's SQL grammar behind a cluster setting - measured on
 * 2.19.4, off by default and refused with `SQLFeatureDisabledException`, and turned
 * on, a DELETE really does change the document counts this provider reports per
 * index. 3.8.0 refuses every DELETE (`SQLFeatureNotSupportedException`) and no longer
 * recognizes the setting (`tests/fixtures/opensearch/`).
 * Elasticsearch's grammar has no DELETE at all, so on that product this pattern
 * never fires, exactly as Druid's `INSERT|REPLACE` never fires against its native
 * engine. Nothing else applies: mappings and indices are created and dropped
 * through the document and index APIs, and no statement this surface accepts can
 * reach them.
 */
const SEARCH_SCHEMA_REFRESH_PATTERN = "\\b(DELETE)\\b";

// ============================================================================
// The product table: everything the two products disagree about above the wire
// ============================================================================

/**
 * One product, as the PROVIDER sees it.
 *
 * Deliberately not `SearchDialectId` alone. `transport.ts` is explicit that the
 * type-id may pick a word and never a behaviour, and `CLAUDE.md` forbids
 * `=== 'mongodb'`-style branching outside a provider class for the same reason, so
 * the one behavioural difference above the wire is DECLARED here, per product, and
 * read as a trait. A method that asked `this.dialect === ...` would be the thing
 * both rules exist to prevent; a method that reads `this.product.acceptsOffsetClause`
 * states which capability it depends on, and a third product declares its own answer
 * instead of being added to a condition someone has to find.
 */
interface SearchProduct {
  /** Which transport dialect to construct, and the seam's own type-id. */
  readonly dialect: SearchDialectId;
  /**
   * How the product spells its own name in a message a user reads.
   *
   * The transport labels its own failures already; this is for the sentences this
   * file adds around them (a connect failure, a refused paging request), so the
   * two never disagree about what the cluster is called.
   */
  readonly label: string;
  /**
   * Whether `OFFSET n` is in this product's SQL grammar.
   *
   * Measured: OpenSearch 3.8.0 answers `LIMIT 2 OFFSET 1` with HTTP 200 (and with
   * the rows the offset asks for), Elasticsearch 9.1.4 answers HTTP 400
   * `parsing_exception`, "mismatched input 'OFFSET' expecting <EOF>".
   * `prepareQuery` is the only reader.
   */
  readonly acceptsOffsetClause: boolean;

  /**
   * How the product quotes an identifier - the second behavioural difference above
   * the wire, and the one that fails SILENTLY.
   *
   * Measured 2026-08-19 on OpenSearch 3.8.0: `WHERE "customer" = 'acme'` answers
   * HTTP 200 with `total: 0` because a double-quoted name there is a STRING
   * LITERAL, while the backtick form returns the row. Elasticsearch 9.1.4 accepts
   * the double-quoted form. So a generated query that guesses wrong does not raise
   * anything - it reports "no rows" for data that exists, which is worse than an
   * error because nothing tells the reader to distrust it.
   *
   * This crosses into `ProviderCapabilities.identifierQuoting` because one provider
   * serves both products, and the query generators keep no row per product: their
   * SQL engine rows are keyed by type id, and this declaration is what tells the
   * two products' quoting apart.
   */
  readonly identifierQuoting: "double" | "backtick";

  /**
   * Mapping types whose values this product's SQL surface refuses to project in a SELECT list (#1459).
   *
   * Measured on Elasticsearch 9.5.3: `flattened` fails with HTTP 400, "Cannot use field [blob] with
   * unsupported type [flattened]". Elasticsearch's SQL data types page lists `unsigned_long` and `version`
   * as supported.
   *
   * Measured on OpenSearch 3.9.0: `flat_object`, `unsigned_long` and `version` fail with
   * "can't resolve Symbol(...) in type env".
   *
   * Introspection keeps these columns in the schema tree so the mapping is faithfully represented,
   * but flags them with `projectable: false` so starter query generators leave them out.
   */
  readonly unprojectableTypes: readonly string[];

  /**
   * The product's SQL surface, named for a MODEL rather than for the UI.
   *
   * Read by `ProviderLabels.statementLanguage`, which the agent's plan contract
   * states verbatim. It exists because the engine's NAME is itself misleading:
   * asked for one runnable statement against a connection stamped
   * `elasticsearch`, a live plan run on 2026-08-19 answered with a native
   * aggregation body - `{"size":0,"aggs":{...},"query":{"term":{...}}}` - which is
   * correct Elasticsearch and unrunnable here, because this provider speaks to the
   * SQL endpoint alone. The statement guard then declined to classify it
   * (`NO_STATEMENT`), so nothing ran; what the user was handed was still a plan
   * they could not execute.
   *
   * Both spellings name the endpoint and rule out the alternatives by name, since
   * "SQL" alone did not survive contact with the model's prior about this engine.
   */
  readonly statementLanguage: string;

  /**
   * Whether the product's SQL grammar holds a DELETE that a cluster setting turns on. The agent read-only profile runs
   * on the SQL endpoint's own refusal of every write, since that endpoint carries free statement text and no
   * credential is asked to hold it, so where a setting can turn a DELETE on, the open of a connection that sends agent
   * statements proves it off twice before admitting the server: the setting must not read true, and one DELETE on a
   * fresh name no index holds must be refused in one of the measured ways.
   *
   * Elasticsearch: false. Twenty write and DDL statements sent raw to the endpoint on a 9.1.4 node with security
   * disabled each answered 400 `parsing_exception`, and the cluster read back unchanged after each
   * (`tests/fixtures/elasticsearch/9.1.4/write-refusal/`).
   *
   * OpenSearch: true. On 2.19.4 the setting reads false by default and, turned on, a DELETE deletes documents; 3.8.0
   * no longer recognizes the setting and refuses every DELETE as it refuses an INSERT, but a release that brings the
   * setting back would turn it on again, and a version check alone would not see it
   * (`tests/fixtures/opensearch/`).
   *
   * `connect` is the only reader.
   */
  readonly sqlDeleteSwitch: boolean;

  /**
   * Whether the product's SQL plugin answers at most a cluster-set number of rows and cuts the rest with no sign of
   * the cut. The agent read-only profile's budgets refuse rather than truncate, so where the engine cuts, the open of
   * a connection that sends agent statements reads the limit, each agent statement reads it again before it is sent,
   * and an answer that reaches it is refused, since nothing in it tells a whole answer from a cut one.
   *
   * Elasticsearch: false; its pages follow a cursor to the end. OpenSearch: true, `plugins.query.size_limit`, 10000 by
   * default (measured on 3.8.0 with it at 1000: a 1,500-row read answers 1,000 rows and a cursor whose next page holds
   * no row, and a 1,500-group aggregation answers 1,000 rows and no cursor).
   */
  readonly cutsAtResultLimit: boolean;

  /**
   * The release lines, as the version's first two numbers, on which the SQL endpoint's write refusals were captured
   * from a live server: the only lines the open of an agent read-only connection admits, since the boundary is the
   * grammar of the release the server runs, and a release never measured is an unknown server that refuses the profile.
   *
   * Elasticsearch: 9.1 (9.1.4, `tests/fixtures/elasticsearch/9.1.4/write-refusal/`). OpenSearch: 3.8 (3.8.0,
   * `tests/fixtures/opensearch/3.8.0/write-refusal/`); 2.19.4's refusals were captured too, but its catalog commands
   * answer a wildcard's columns under the wildcard rather than under each table, so it is not admitted.
   */
  readonly checkedSqlReleases: readonly string[];

  /**
   * The check an agent statement passes before it is sent: a reader admits only a statement whose one index
   * expression it names with certainty, with no exclusion and no name that starts with a dot, and the server then
   * resolves that expression for the login, in its own index resolution and in the one the SQL endpoint makes, and the
   * statement is refused where either names a target the product keeps from the agent. A login that may read those
   * reads them through SQL, so this is the boundary that keeps them from an agent statement, and with security off,
   * where no login exists to check, the only one. Each product's reader and marks are its own, since the grammars and
   * the server's marks differ.
   *
   * Elasticsearch (`elasticsearch-agent-index-fence.ts`): measured on 9.1.4 with security off, a hidden index answers
   * its rows to a statement that names it, with or without a leading dot, and so does a hidden data stream, and an
   * alias that is not hidden over a hidden index answers that index's rows to a statement naming the alias or `"*"`;
   * the check refuses an index, alias or data stream the server marks hidden or system.
   *
   * OpenSearch (`opensearch-agent-index-fence.ts`): measured on 3.8.0, with security off and as `admin` with it on, a
   * hidden index, an alias over one, a backing index named directly, an index whose name starts with a dot and a
   * bundled plugin's index with neither, such as `top_queries-<date>-<n>`, each answer to a statement that names them,
   * and the security index answers its columns; OpenSearch marks no index a system index, so the check refuses an
   * index the server marks hidden, an index or data stream whose name starts with a dot, and an index of a plugin
   * family the dialect declares, which the transport's resolution marks system.
   */
  readonly agentStatementCheck: (sql: string, transport: SearchTransport, signal: AbortSignal) => Promise<void>;

  /**
   * Whether the open of a connection that sends agent statements asks the server what its login may do, after the
   * version read and before any statement is sent, and refuses a login that holds the cluster privilege `all`, reads
   * every index with the restricted ones included, or reads a restricted system index family by its pattern or a
   * restricted index by a name the check asks (the names that carry the release built from the version read among
   * them), and one whose listed privileges grant any index privilege with `allow_restricted_indices`, on this cluster
   * or a remote one. It narrows the login and stands beside the statement check, which is the boundary: no list names
   * every restricted index, and the server lists no privileges for an API key with role descriptors of its own, so a
   * login granted a restricted index by a name the check does not ask can still open. A server with security off has
   * no login and answers the check with no security endpoint at all; it is admitted with the statement check alone.
   *
   * Elasticsearch: true, through `_has_privileges` and `_privileges`, which every user may call about itself (measured
   * on 9.1.4: the superuser answers cluster `all`, `read` on every index with the restricted ones included, and a
   * listed grant with `allow_restricted_indices` on `*`; `libredb_agent_read` and `libredb_seed_read` answer none of
   * them). OpenSearch: false; the check is Elasticsearch's endpoint, never measured on OpenSearch's security plugin;
   * its open probes the login instead ({@link SearchProduct.checksLoginWrites}).
   */
  readonly checksLoginReach: boolean;

  /**
   * Whether the open of a connection that sends agent statements probes, after the version read and before any agent
   * statement is sent, what its login may do, and refuses a login the security plugin lets call its REST API, or whose
   * document delete by query or index close on a fresh index name passes the plugin's permission check. It narrows the
   * login and does not show that it cannot write: a role granting index writes, creation, deletion or aliases by
   * granular actions, or on a pattern the fresh name does not match, passes the probes. The boundary is the statement
   * check and the SQL plugin, which refuse every write whatever the login. A server with its security plugin off has
   * no login and is admitted with the statement check alone.
   *
   * Elasticsearch: false; its login check reads its privilege endpoints. OpenSearch: true (measured on 3.8.0: `admin`
   * fails all three, a role granting `write` on `*` the delete by query, one granting `manage` on `*` the close, and
   * `libredb_agent_read` and `libredb_seed_read` none).
   */
  readonly checksLoginWrites: boolean;
}

/** The statement check `queryReadOnly` runs on Elasticsearch: its reader, then the server's answer about the index. */
async function checkElasticsearchAgentStatement(
  sql: string,
  transport: SearchTransport,
  signal: AbortSignal,
): Promise<void> {
  const reference = elasticsearchIndexReference(sql);
  if (reference !== null) await assertElasticsearchReferenceVisible(sql, reference, transport, signal);
}

export const ELASTICSEARCH_PRODUCT: SearchProduct = Object.freeze({
  dialect: "elasticsearch",
  label: "Elasticsearch",
  acceptsOffsetClause: false,
  identifierQuoting: "double",
  unprojectableTypes: Object.freeze(["flattened"]),
  statementLanguage:
    "Elasticsearch SQL, the product's own SQL endpoint - NOT the JSON query DSL, NOT an aggregation body, and NOT ES|QL",
  sqlDeleteSwitch: false,
  cutsAtResultLimit: false,
  checkedSqlReleases: Object.freeze(["9.1"]),
  agentStatementCheck: checkElasticsearchAgentStatement,
  checksLoginReach: true,
  checksLoginWrites: false,
});

export const OPENSEARCH_PRODUCT: SearchProduct = Object.freeze({
  dialect: "opensearch",
  label: "OpenSearch",
  acceptsOffsetClause: true,
  identifierQuoting: "backtick",
  unprojectableTypes: Object.freeze(["flat_object", "unsigned_long", "version"]),
  statementLanguage:
    "OpenSearch SQL, the SQL plugin's own dialect - NOT the JSON query DSL, NOT an aggregation body, and NOT PPL",
  sqlDeleteSwitch: true,
  cutsAtResultLimit: true,
  checkedSqlReleases: Object.freeze(["3.8"]),
  agentStatementCheck: checkOpenSearchAgentStatement,
  checksLoginReach: false,
  checksLoginWrites: true,
});

// ============================================================================
// The object surface (#789)
// ============================================================================

/**
 * The kind ids, as constants.
 *
 * `"index"` and `"alias"` are the two words this provider's seam guard also knows as
 * wire vocabulary, and `tests/unit/db/search/seam-guard.test.ts` exempts a string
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
 * What a search cluster holds, measured on Elasticsearch 9.1.4 and OpenSearch 3.8.0
 * on 2026-09-11 with `docker/search-init/01-object-fixture.sh` applied to both.
 *
 * ONE declaration for TWO type-ids, and that is a measured claim rather than a
 * convenience: every endpoint below answered the same shape on both products, and the
 * capability equality test in `tests/integration/db/opensearch-provider.test.ts`
 * fails if the two ever diverge. The ONE difference the two showed is not in this
 * declaration at all - it is that a stock Elasticsearch node ships 21 ingest
 * pipelines and 61 index templates of its own while a stock OpenSearch node ships
 * none, so the empty-pipeline case (HTTP 404, see the transport) is the first-run state
 * on one product and takes a deletion to reach on the other.
 *
 * WHAT IS ABSENT, and why each absence is a fact rather than a gap:
 *
 * - NO view, function, procedure or trigger. Neither product's SQL surface has
 *   CREATE VIEW, and OpenSearch's grammar contains no CREATE statement of any kind
 *   (measured: `CREATE TABLE t (id BIGINT)` answers `SQLFeatureNotSupportedException`,
 *   "Query must start with SELECT, DELETE, SHOW or DESCRIBE"). Elasticsearch 9.4 adds
 *   an ES|QL views API as a TECHNICAL PREVIEW, and #789 Phase 2 ANSWERED that rather
 *   than deferring it again: a preview surface gets no folder, so there is no kind and
 *   nothing for the source read to read. It would also be a kind only ONE of the two
 *   products this file serves could hold. Both provider docs carry the same answer.
 * - NO stored script. Both products have them and NEITHER has a list-all API:
 *   `GET /_scripts` is refused outright on both ("Invalid index name [_scripts]"),
 *   only get-by-id exists. An object that cannot be enumerated cannot be a tree node,
 *   which is the same call Redis's EVAL scripts got.
 * - NO legacy index template. `_template` is a separate namespace whose names may
 *   COLLIDE with the composable ones (measured on both), so one kind fed by both
 *   endpoints would hold two different objects at one path.
 * - NO secondary-index kind, in the relational sense. Every mapped field is inverted
 *   -indexed as a property of being mapped, so there is nothing a user declared and
 *   nothing to name. `index` here is the engine's own word for what a table is.
 *
 * WHY AN ALIAS AND A DATA STREAM ARE RELATIONS and not config objects: both answer
 * rows through the SQL endpoint on both products (measured, `SELECT customer FROM
 * probe_orders_alias` and `SELECT * FROM probe_stream`), which is exactly what
 * `ObjectRole`'s "relation" means. Neither declares `acceptsRowWrites`: an alias may
 * span several indices and has no single write target, and a data stream is
 * append-only through its own API - and in any case no statement this provider can
 * send writes anything at all.
 */
const SEARCH_OBJECT_KINDS: readonly ObjectKindSpec[] = Object.freeze([
  {
    id: SEARCH_KIND_INDEX,
    role: "relation",
    label: "Index",
    // "Indices" is the plural both products use in their own APIs and docs, and it is
    // the word `getLabels()` already puts everywhere else in the UI.
    labelPlural: "Indices",
    // The per-KIND half, and deliberately not conjoined with the engine-wide
    // `supportsInlineRowEdit: false` this provider declares: that flag is about the
    // results grid's `UPDATE ... SET`, which has no spelling in either grammar, while
    // an import into an index is an ordinary bulk document write. See
    // `kindAcceptsRowWrites()` in object-kinds.ts.
    acceptsRowWrites: true,
    // The three kinds that resolve to a MAPPING, and therefore have columns a reader can
    // be shown under the object row (#789). The fact is the one {@link SEARCH_MAPPED_KINDS}
    // states and `describeObject` gates on; it is written out as a literal here rather
    // than derived from that constant because the constant is declared BELOW this array,
    // so reading it here would be a temporal dead zone throw at module init. Invariant 8
    // in `tests/helpers/object-surface-conformance.ts` is what keeps the two in step: it
    // asks this provider's own `describeObject` whether every declaring kind answers a
    // column and every abstaining kind answers none.
    hasColumns: true,
  },
  { id: SEARCH_KIND_ALIAS, role: "relation", label: "Alias", labelPlural: "Aliases", hasColumns: true },
  {
    id: SEARCH_KIND_STREAM,
    role: "relation",
    label: "Data Stream",
    labelPlural: "Data Streams",
    hasColumns: true,
  },
  {
    id: SEARCH_KIND_PIPELINE,
    role: "config",
    label: "Ingest Pipeline",
    labelPlural: "Ingest Pipelines",
    // The two kinds that HAVE a definition anybody wrote (#789 Phase 2). A pipeline and
    // a template are JSON documents a user PUT, and the same document is what the
    // per-object endpoint answers, so there is a text to show and it is the text they
    // would send back. `json` is a real Monaco language id, one of the four rich ones
    // rather than one of the 89 basic ones.
    hasSource: true,
    sourceLanguage: "json",
  },
  {
    id: SEARCH_KIND_TEMPLATE,
    role: "config",
    label: "Index Template",
    labelPlural: "Index Templates",
    hasSource: true,
    sourceLanguage: "json",
  },
] as const);

/**
 * Which seam call answers a definition for which kind, and the THREE kinds that have no
 * definition to answer (#789 Phase 2).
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
    (transport: SearchTransport, name: string, signal?: AbortSignal) => Promise<SearchObjectDefinition | null>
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
 * is a row here and a row in the declaration above, and the conformance helper fails
 * the provider if the two disagree.
 */
const SEARCH_OBJECT_READERS: Readonly<
  Record<string, (transport: SearchTransport, signal?: AbortSignal) => Promise<SearchObjectInfo[]>>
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
 * The same three kinds carry `hasColumns: true` in {@link SEARCH_OBJECT_KINDS}, spelled out
 * there rather than read from here because this constant is declared after that array.
 */
const SEARCH_MAPPED_KINDS: readonly string[] = Object.freeze([
  SEARCH_KIND_INDEX,
  SEARCH_KIND_ALIAS,
  SEARCH_KIND_STREAM,
]);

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
 * The neutral seam result as the grid's row contract.
 *
 * Three things this does NOT do, each deliberate:
 *
 * - No mutation count. The seam carries none, because neither product's SQL
 *   endpoint has a statement that mutates (header point 2), so a second number
 *   here could only ever be zero - which reads as "nothing changed" rather than
 *   "this cannot happen".
 * - No server-reported duration to prefer over the measured one. Neither answer
 *   carries any timing at all, so the caller's measurement of the exchange is the
 *   only number in existence.
 * - No use of `totalHits`. OpenSearch reports the matching-document count beside
 *   every answer and Elasticsearch reports none, so a "showing 50 of 4,812" notice
 *   would appear on one product and never on the other for identical statements -
 *   and it would restate what the route's own pagination already tells the UI
 *   (`hasMore`, `limit`, `offset`). A caveat attached to every ordinary query is
 *   the fastest way to train a user to ignore the ones that matter, which is the
 *   argument `packages/provider-druid/src/provider.ts` makes about its own warnings. The count is therefore
 *   dropped here, knowingly; the backlog is where it belongs if a surface for
 *   it ever exists.
 *
 * The declared column order is used verbatim, and it is already unique: the
 * transport upholds the seam's uniqueness invariant, so a duplicated output name
 * reaches the grid as `c` and `c (2)` rather than overwriting.
 */
function toQueryResult(result: SearchQueryResult, executionTime: number): QueryResult {
  const columnTypes = result.columnTypes ?? {};

  return {
    rows: result.rows,
    // An answer the source could not describe has no columns rather than columns
    // guessed from the first row - the seam's own argument, and it survives here.
    fields: result.fieldNames ?? [],
    rowCount: result.rows.length,
    executionTime,
    // The engine's MAPPING types (`keyword`, `double`, `datetime`), which is what
    // both endpoints declare (measured) and what the schema tree shows for the same
    // field, so the grid and the sidebar speak one vocabulary. An empty map means
    // the answer declared no types, and stays absent rather than shipping a `{}`.
    ...(Object.keys(columnTypes).length > 0 ? { columnTypes } : {}),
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
 * than a forced one. The cost is deliberate and cluster-wide - `StorageTab` gates its
 * Data figure on `tables.every((t) => t.tableSizeBytes !== undefined)`, so ONE closed
 * index takes that figure to N/A for every open index beside it - and that is what the
 * optional field prescribes, because a partial sum reads as a measurement. The schema
 * tree makes the same distinction with its own optional `rowCount` and `size`.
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

// ============================================================================
// Search Provider
// ============================================================================

/**
 * The behaviour both search products share, which is all of it but one clause.
 *
 * Not exported: the factory constructs a type-id, and a type-id is one of the two
 * concrete classes at the bottom of this file. Keeping the base internal is also
 * what keeps the two exports honestly thin - there is no third thing to import.
 */
abstract class SearchProvider extends SQLBaseProvider {
  private transport: SearchTransport | null = null;

  protected readonly product: SearchProduct;

  /**
   * Whether this provider was opened to send an agent's statements: under an execution profile (`readOnly`) whose
   * acquisition calls `queryReadOnly` (`sendsStatements`). Only then does `readOnlyStatement` answer. The operations
   * profile's acquisitions send no statement, so they open as an editor connection does.
   */
  private readonly readOnlyProfile: boolean;

  /** The egress decision the factory built this provider with, handed to the transport `connect()` builds. */
  private readonly egress: ProviderBuildContext["egress"];

  protected constructor(
    product: SearchProduct,
    config: DatabaseConnection,
    options: ProviderOptions = {},
    execution: ProviderBuildContext = {},
  ) {
    super(config, options);
    this.product = product;
    this.readOnlyProfile = execution.readOnly === true && execution.sendsStatements === true;
    this.egress = execution.egress;
    this.validate();
  }

  // ==========================================================================
  // Provider metadata
  // ==========================================================================

  /**
   * One answer for both products, because every flag here measured the SAME on
   * both. The single difference between them - `OFFSET` - has no field in
   * `ProviderCapabilities` to declare it in, so it lives on {@link SearchProduct}
   * and is read by `prepareQuery` alone.
   */
  public override getCapabilities(): ProviderCapabilities {
    return {
      queryLanguage: "sql",
      // Neither product's SQL endpoint returns a plan tree this repo could render:
      // OpenSearch's plugin has no EXPLAIN of a shape `src/lib/explain/` models, and
      // Elasticsearch's returns its own internal plan text on one product only. No
      // `explainFormat` is declared, which is what hides the button and the tab.
      supportsExplain: false,
      // `LIMIT n` is correct SQL on both (measured, HTTP 200 with the rows bounded),
      // so the shared limiter's ordinary output runs everywhere. `prepareQuery`
      // handles the one form that does not.
      supportsExternalQueryLimiting: true,
      // No `createTable`: not unimplemented, not in either grammar. See the file header, point 2.
      // Same measurement, same conclusion: `UPDATE` is refused by both grammars, so
      // the inline editor's statement could only ever produce an error. False hides
      // the affordance instead of offering it (#269).
      supportsInlineRowEdit: false,
      supportsTestDataGeneration: false,
      // DERIVED, not restated: this is the same fact `prepareQuery` below enforces, and
      // it is the one place the two products differ — OpenSearch SQL takes `OFFSET`,
      // Elasticsearch SQL does not and the override throws. One directory serves two
      // type-ids (#424), so reading the product's own measurement is what keeps the
      // declaration and the refusal from drifting apart, and it is not a branch on a
      // type id (#816).
      supportsResultPagination: this.product.acceptsOffsetClause,
      // Neither grammar has BEGIN; both are reached over stateless HTTP.
      supportsTransactions: false,
      // The engine has no such constraint in its model: denormalization is the
      // modelling advice, `nested` and `join` are containment rather than reference,
      // and no DDL exists to declare one. So the empty `foreignKeys` the schema tree
      // reports means "impossible here" rather than "none declared, or none
      // visible to this role" - the distinction #414 was about.
      declaresForeignKeys: false,
      // Absent deliberately: an index is a real object the cluster holds, named by
      // whoever created it and addressable in a statement. It is not a grouping this
      // server derived from a scan, which is what Redis and LibreDB declare.
      //
      // Nothing here has a SQL-reachable maintenance analogue. Refresh, force-merge
      // and cache-clearing are all index APIs rather than statements, and `kill` is
      // impossible for a second reason: an abort closes this client's socket while
      // the cluster keeps working (measured, recorded in the seam), and the task API
      // that could really cancel a search is not part of this seam.
      supportsMaintenance: false,
      maintenanceOperations: [],
      // No URI convention to paste: both products are addressed by host and port
      // like Druid, and `http://` / `https://` are already claimed by ClickHouse in
      // the shared connection-string parser.
      supportsConnectionString: false,
      defaultPort: SEARCH_DEFAULT_PORT,
      // Declared per product: one provider serves both and they disagree, and the
      // generators keep no row per product. See SearchProduct.identifierQuoting for the measurement.
      identifierQuoting: this.product.identifierQuoting,
      // One answer for both products, and the safe one rather than the tolerant one.
      // Elasticsearch has no `;` in its grammar: the generator's own
      // `SELECT * FROM orders LIMIT 50;` - "Select Top 50 Documents", the first thing
      // a user clicks on an index - answered `parsing_exception`, "extraneous input
      // ';' expecting <EOF>" (measured 2026-08-19, both generated shapes). OpenSearch
      // accepts the terminator and also accepts its absence, so omitting it on both
      // keeps this a fact about the family instead of a branch on `dialect`.
      statementTerminator: "none",
      // ZERO container levels, and both products' own SQL surfaces say so: OpenSearch
      // answers `TABLE_SCHEM` null and Elasticsearch reports only a `catalog` that is
      // the cluster name and is not addressable in a statement (measured; see the file
      // header, point 3). An index is not inside anything, so the tree opens straight
      // onto the kind folders.
      containerLevels: [],
      objectKinds: SEARCH_OBJECT_KINDS,
      schemaRefreshPattern: SEARCH_SCHEMA_REFRESH_PATTERN,
    };
  }

  /**
   * A search cluster's vocabulary, everywhere the UI says a word.
   *
   * `Index` and `document` are not decoration: `inventory-noun.ts` lowercases
   * `entityName` into the noun the AGENT reasons with, so a cluster described as
   * holding "tables" of "rows" invites statements written for a relational engine.
   * The columns of an index are its mapped FIELDS, which is the word the user wrote
   * in their own mapping, so the search placeholder says so too.
   *
   * "Indices" rather than "Indexes" because that is the plural both products use in
   * their own APIs and documentation - and because "indexes" is the word this
   * product already uses for the secondary-index objects an index does NOT have
   * (the index list is empty by construction here).
   *
   * The two maintenance actions are named even though `supportsMaintenance` is
   * false, because they are still RENDERED: the schema tree offers both entries to
   * an admin and both open the Maintenance panel, which then offers this engine no
   * operation. So they name the closest real cluster concept rather than a
   * relational one. `analyzeAction` deliberately avoids the word "Analyze" on its
   * own - a search cluster's `_analyze` is text analysis, an entirely different
   * operation - and the global descriptions state plainly that nothing runs from
   * here, which is the only thing about them a user needs to be right about.
   */
  public override getLabels(): ProviderLabels {
    return {
      entityName: "Index",
      entityNamePlural: "Indices",
      rowName: "document",
      rowNamePlural: "documents",
      selectAction: "Select Top 50 Documents",
      generateAction: "Generate Query",
      // The one label here written for a MODEL and not for the UI. See
      // `SearchProduct.statementLanguage`: a plan run on this engine wrote a JSON
      // aggregation body when it was told only "produce one runnable statement".
      statementLanguage: this.product.statementLanguage,
      analyzeAction: "Index Statistics",
      vacuumAction: "Merge Segments",
      searchPlaceholder: "Search indices or fields...",
      analyzeGlobalLabel: "Index Statistics",
      analyzeGlobalTitle: "Statistics Are the Cluster's Own",
      analyzeGlobalDesc:
        "A search cluster maintains its per-shard statistics itself as documents are indexed, and exposes no statement that recomputes them. Nothing runs from here.",
      vacuumGlobalLabel: "Merge Segments",
      vacuumGlobalTitle: "Reclaim Deleted Documents",
      vacuumGlobalDesc:
        "A deleted document stays in its segment until the segments are merged. Merging is an index API on the cluster rather than a statement this SQL surface can send, so nothing runs from here.",
    };
  }

  /**
   * The inherited limiter is right for every statement on one product and for every
   * statement but one page on the other.
   *
   * It appends `LIMIT n` for the first page, which both products accept (measured,
   * including after `ORDER BY`, `GROUP BY` and `HAVING`), and `LIMIT n OFFSET m` for
   * every page after it - which Elasticsearch refuses outright with
   * `parsing_exception`, "mismatched input 'OFFSET' expecting <EOF>". So a product
   * whose grammar has no OFFSET cannot serve a second page at all through this
   * surface: Elasticsearch's own paging idiom is a cursor, and the seam deliberately
   * asks for none (no page size is sent, so no cursor comes back, so there is no
   * server-side state to leak or close).
   *
   * That leaves the request REFUSED, with the reason, and the alternatives are worse
   * in a way that matters. Sending the clause anyway fails the query with an engine
   * message about a keyword the user never typed. Silently dropping the OFFSET and
   * sending `LIMIT n` returns page ONE while the editor appends it to what it
   * already shows, i.e. duplicate rows presented as new ones - a wrong ANSWER,
   * which is the one outcome worth throwing to avoid. Druid's trailing-OFFSET case
   * (#265) could leave the statement alone because there the cost was only extra
   * rows; here the cost is fabricated data.
   *
   * The refusal is narrow on purpose: it fires only when the limiter actually
   * produced the clause. A statement carrying its own `LIMIT` is left exactly as the
   * base class left it - untouched, `wasLimited: false` - because nothing was
   * rewritten and the user's own bound is what runs, which is how every provider in
   * this repo behaves for that case.
   */
  public override prepareQuery(query: string, options: QueryPrepareOptions = {}): PreparedQuery {
    const prepared = super.prepareQuery(query, options);
    if (this.product.acceptsOffsetClause || !prepared.wasLimited || prepared.offset === 0) return prepared;

    throw new OffsetUnsupportedError(
      `${this.product.label} SQL has no OFFSET clause, so results after the first page cannot be requested here. ` +
        "Narrow the statement with a WHERE clause, or raise the row limit, instead of paging.",
      this.type,
      query,
    );
  }

  // ==========================================================================
  // Validation and lifecycle
  // ==========================================================================

  /**
   * A host is the only requirement.
   *
   * No database is asked for, and the field is ignored even when the connection
   * form carries one: a cluster has no namespace above its indices (header point 3),
   * so there is nothing to select into. No connection string is accepted either -
   * see `supportsConnectionString`.
   */
  public override validate(): void {
    super.validate();
    if (!this.config.host) {
      throw new DatabaseConfigError(`${this.product.label} requires a host`, this.type);
    }
  }

  public async connect(): Promise<void> {
    const transport = new SearchHttpTransport(this.product.dialect, this.config, requireEgressDecision(this.egress));

    try {
      await transport.query(CONNECT_PROBE_SQL, this.deadline());
    } catch (error) {
      const failure = this.describeConnectFailure(error);
      this.setError(failure);
      throw failure;
    }
    if (this.readOnlyProfile) {
      if (this.product.sqlDeleteSwitch) await this.assertSqlDeleteOff(transport);
      if (this.product.cutsAtResultLimit) await this.readResultLimit(transport);
      const version = await this.assertCheckedServer(transport);
      if (this.product.checksLoginReach) await this.assertNarrowLogin(transport, version);
      if (this.product.checksLoginWrites) await this.assertLoginWritesNothing(transport);
    }

    this.transport = transport;
    this.setConnected(true);
  }

  /**
   * Proves the SQL plugin's DELETE off, before the version is read and before any agent statement is sent: the
   * setting that turns it on must not read true, and a DELETE on a fresh name no index holds must be refused in one
   * of the measured ways. A setting read or a probe the cluster refuses, and an answer that cannot be read, refuse the
   * profile, so a server that cannot be shown to refuse a DELETE is never admitted. The setting is read with
   * `GET /_cluster/settings`, which a least-privilege user reads with the cluster action `cluster:monitor/state`.
   */
  private async assertSqlDeleteOff(transport: SearchHttpTransport): Promise<void> {
    // Only the settings read needs a privilege of its own; the probe is refused before the plugin resolves any index.
    const refuse = (step: string, need: string, error: unknown): ExecutionProfileError =>
      new ExecutionProfileError(
        `The agent read-only profile needs ${this.product.label} SQL's DELETE proved off, and ${step} failed, so this server is refused${need}: ${error instanceof Error ? error.message : String(error)}`,
        "PROFILE_SERVER_UNENFORCED",
      );
    let setting: { setting: string; enabled: boolean | null };
    try {
      setting = await transport.sqlDeleteSetting(this.deadline());
    } catch (error) {
      throw refuse(
        "the settings read",
        " (a user needs the cluster privilege cluster:monitor/state to read the setting)",
        error,
      );
    }
    if (setting.enabled === true) {
      throw new ExecutionProfileError(
        `The agent read-only profile needs ${this.product.label} SQL's DELETE off, and this server's ${setting.setting} reads true, so it is refused`,
        "PROFILE_SERVER_UNENFORCED",
      );
    }
    let unrefused: string | null;
    try {
      unrefused = await transport.unrefusedSqlDelete(this.deadline());
    } catch (error) {
      throw refuse("the DELETE probe", "", error);
    }
    if (unrefused !== null) {
      throw new ExecutionProfileError(
        `The agent read-only profile needs ${this.product.label} SQL's DELETE off, and a DELETE on a name no index holds was not refused, so this server is refused: ${unrefused}`,
        "PROFILE_SERVER_UNENFORCED",
      );
    }
  }

  /**
   * The engine's result limit, read at the open so a server whose limit cannot be read is refused before any agent
   * statement is sent. A limit that cannot be read refuses the profile, since an answer could then be cut unseen. The
   * open's value is not kept: an administrator can lower the limit while the handle stays pooled, so
   * `readOnlyStatement` reads it again before each statement.
   */
  private async readResultLimit(transport: SearchHttpTransport): Promise<{ setting: string; rows: number }> {
    try {
      return await transport.sqlResultLimit(this.deadline());
    } catch (error) {
      throw new ExecutionProfileError(
        `The agent read-only profile needs ${this.product.label} SQL's result limit, past which the engine cuts an answer without saying so, and it could not be read, so this server is refused (a user needs the cluster privilege cluster:monitor/state to read it): ${error instanceof Error ? error.message : String(error)}`,
        "PROFILE_SERVER_UNENFORCED",
      );
    }
  }

  /**
   * The engine's result limit, read before one agent statement is sent. A limit that cannot be read refuses that
   * statement before it is sent, since its answer could be cut unseen.
   */
  private async statementResultLimit(
    transport: SearchTransport,
    sql: string,
  ): Promise<{ setting: string; rows: number }> {
    try {
      return await transport.sqlResultLimit(this.deadline());
    } catch (error) {
      throw new RefusedBeforeSendError(
        `${this.product.label} SQL's result limit, past which the engine cuts an answer without saying so, could not be read, so the statement was not sent (a user needs the cluster privilege cluster:monitor/state to read it): ${error instanceof Error ? error.message : String(error)}`,
        this.type,
        sql,
      );
    }
  }

  /**
   * Admits the agent read-only profile only on a server of a release line whose write refusals were captured
   * ({@link SearchProduct.checkedSqlReleases}), read from the version payload before any agent statement is sent. A
   * server of another release, another product, or one whose version cannot be read is refused: the version is read
   * with `GET /`, which a least-privilege user reads with the one cluster action `cluster:monitor/main`. Answers the
   * version the server reported, which the login check builds the restricted index names that carry it from.
   */
  private async assertCheckedServer(transport: SearchHttpTransport): Promise<string> {
    const checked = `${this.product.label} ${this.product.checkedSqlReleases.join(", ")}`;
    let server: { version: string; product: string };
    try {
      server = await transport.version(this.deadline());
    } catch (error) {
      throw new ExecutionProfileError(
        `The agent read-only profile is checked on ${checked}, and this server's version could not be read, so it is refused (a user needs the cluster privilege cluster:monitor/main to read it): ${error instanceof Error ? error.message : String(error)}`,
        "PROFILE_UNSUPPORTED_TARGET",
      );
    }
    const release = /^(\d+\.\d+)\./.exec(server.version)?.[1];
    if (
      server.product === this.product.dialect &&
      release !== undefined &&
      this.product.checkedSqlReleases.includes(release)
    ) {
      return server.version;
    }
    const product = server.product === this.product.dialect ? this.product.label : server.product;
    throw new ExecutionProfileError(
      `The agent read-only profile is checked on ${checked}, and this server reports ${product} ${server.version || "with no version"}: its write refusals have not been captured, so it is refused`,
      "PROFILE_UNSUPPORTED_TARGET",
    );
  }

  /**
   * Refuses a login that holds the cluster privilege `all`, reads a restricted system index the check asks about, or
   * is granted an index privilege with `allow_restricted_indices` in its listed privileges, on this cluster or a remote
   * one, read from the server's own privilege check and listing after the version read and before any agent statement
   * is sent ({@link SearchProduct.checksLoginReach}). The listing's grants are named where the check finds no
   * restricted index the login reads, so a login that reads one is told what the check found. A server with security
   * off has no login to check and is admitted with the statement check alone; a check that fails or cannot be read
   * refuses the profile, since the login's reach is then unproven.
   */
  private async assertNarrowLogin(transport: SearchHttpTransport, version: string): Promise<void> {
    let reach: SearchLoginReach | null;
    try {
      reach = await transport.loginReach(version, this.deadline());
    } catch (error) {
      throw new ExecutionProfileError(
        `The agent read-only profile needs ${this.product.label}'s own answer to what this login may do, and the check failed, so the connection is refused: ${error instanceof Error ? error.message : String(error)}`,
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
    throw new ExecutionProfileError(
      `The agent read-only profile needs an ${this.product.label} login that holds no cluster privilege all, reads no restricted system index and is granted no index privilege with allow_restricted_indices; the user ${reach.user} holds ${findings.join(" and ")}, so the connection is refused. Give the agent a user whose role holds the cluster action cluster:monitor/main and read and view_index_metadata on the indices it reads, without allow_restricted_indices, such as the libredb_agent_read role, or libredb_seed_read for a seed that MCP reads`,
      "PROFILE_PRIVILEGES_TOO_BROAD",
    );
  }

  /**
   * Refuses a login the security plugin lets call its REST API, or whose document delete by query or index close on a
   * fresh index name passes the plugin's permission check, read after the version read and before any agent statement
   * is sent ({@link SearchProduct.checksLoginWrites}). A server with its security plugin off has no login to check and
   * is admitted with the statement check alone; a probe that fails or cannot be read refuses the profile, since what
   * the login may do is then unproven.
   */
  private async assertLoginWritesNothing(transport: SearchHttpTransport): Promise<void> {
    let writes: SearchLoginWrites | null;
    try {
      writes = await transport.loginWrites(this.deadline());
    } catch (error) {
      throw new ExecutionProfileError(
        `The agent read-only profile needs ${this.product.label}'s own answer to what this login may do, and the check failed, so the connection is refused: ${error instanceof Error ? error.message : String(error)}`,
        "PROFILE_PRIVILEGES_TOO_BROAD",
      );
    }
    if (writes === null) return;
    const findings: string[] = [];
    if (writes.administersSecurity) findings.push("may call the security plugin's REST API");
    if (writes.deletesDocuments) findings.push("passed the delete by query on a fresh index name");
    if (writes.managesIndices) findings.push("passed the index close on a fresh index name");
    if (findings.length === 0) return;
    throw new ExecutionProfileError(
      `The agent read-only profile refuses an ${this.product.label} login that the security plugin lets call its REST API, or whose delete by query or index close on a fresh index name passes the plugin's permission check; these probes narrow the login and do not show that it cannot write, since the statement check and the SQL plugin refuse every write whatever the login. The user ${writes.user} ${findings.join(", and ")}, so the connection is refused. Give the agent a user whose role holds the cluster actions cluster:monitor/main and cluster:monitor/state and only reads on the indices it reads, such as the libredb_agent_read role, or libredb_seed_read for a seed that MCP reads`,
      "PROFILE_PRIVILEGES_TOO_BROAD",
    );
  }

  /**
   * Nothing to close.
   *
   * Every request is one `fetch` with no pool, no session and no cursor behind it -
   * the seam has no `close()` for that reason - so disconnecting is forgetting the
   * transport. A no-op `close()` on the seam would only have made this line look
   * like it released something.
   */
  public disconnect(): Promise<void> {
    this.transport = null;
    this.setConnected(false);
    return Promise.resolve();
  }

  /**
   * Why the connect probe failed, in the vocabulary the connection form reads.
   *
   * A rejected credential stays an authentication failure: calling it a
   * connectivity problem would send the user to check a host that answered
   * perfectly well. Everything else becomes a connection failure carrying the
   * cluster's own words, which for the two most common mistakes are the useful ones
   * (a refused socket names the code, and the wrong product's endpoint path is
   * quoted verbatim by the cluster that did not route it).
   */
  private describeConnectFailure(error: unknown): Error {
    const mapped = this.mapSearchError(error);
    if (mapped instanceof AuthenticationError || mapped instanceof DatabaseConfigError) return mapped;

    return new ConnectionError(
      `Failed to connect to ${this.product.label}: ${mapped.message}`,
      this.type,
      this.config.host,
      this.config.port,
    );
  }

  private requireTransport(): SearchTransport {
    this.ensureConnected();
    // Assigned before setConnected(true) and cleared after setConnected(false), so
    // a connected provider always has one.
    return this.transport!;
  }

  /**
   * The deadline for one operation, and it is the CLIENT's alone.
   *
   * There is no server-side half to pair it with: the seam sends the statement and
   * nothing else, and both products keep executing after a client abort (measured,
   * recorded in the seam). So this bounds how long this process waits - connect,
   * handshake, and a response body that stops arriving - and says nothing about
   * when the cluster stops working. `AbortSignal.timeout` is used rather than a
   * plain controller because its reason is a `TimeoutError`, which is the one signal
   * the transport uses to tell a deadline apart from a user's cancellation.
   *
   * One signal per OPERATION, not per request: the monitoring reads below fan out
   * several requests for one panel, and a panel that renders half its numbers after
   * a stall is not a better answer than a panel that reports the stall.
   */
  private deadline(): AbortSignal {
    return AbortSignal.timeout(this.queryTimeout);
  }

  // ==========================================================================
  // Query execution
  // ==========================================================================

  /**
   * One statement.
   *
   * Parameters are refused rather than inlined - see the file header. A write is not
   * special-cased either: both grammars reject every mutation and each one's message
   * names what it expected instead, which is more useful than anything substituted
   * here.
   */
  public async query(sql: string, params?: unknown[]): Promise<QueryResult> {
    const transport = this.requireTransport();
    if (params !== undefined && params.length > 0) {
      throw new QueryError(
        `${this.product.label} binds statement parameters through a request field this provider does not send, so positional parameters cannot be used`,
        this.type,
        sql,
      );
    }

    return this.trackQuery(async () => {
      const { result, executionTime } = await this.measureExecution(async () => {
        try {
          return await transport.query(sql, this.deadline());
        } catch (error) {
          throw this.mapSearchError(error, sql);
        }
      });

      return toQueryResult(result, executionTime);
    });
  }

  /**
   * The agent read-only profile's statement path, shared by the two product classes, each of which declares
   * `queryReadOnly` over it: `engine-support.test.ts` and `agent-manifest.test.ts` read that method off each class.
   *
   * The boundary is the engine's: the endpoint refuses every write and DDL statement, so the statement goes out as
   * written, and where a cluster setting can turn a DELETE on, the open proved it off
   * ({@link SearchProduct.sqlDeleteSwitch}). Studio's own admission in front of it is defence in depth.
   *
   * Budgets refuse rather than truncate: the transport asks for one row past the row budget per page, follows the
   * cursor only while the rows and their bytes stay inside both budgets, and closes the cursor before refusing. The
   * deadline is the budget's and the client's alone, refused in the shared time-budget sentence; the cluster keeps
   * working on a statement whose wait ended.
   *
   * Refused outside the profile: a provider opened for the editor has no business running agent semantics. A statement
   * the product's reader cannot read with certainty is refused next, and the one index expression it reads is resolved
   * by the server for the login, in its own resolution and the SQL endpoint's, and refused when either names a target
   * the product keeps from the agent, when they disagree, or when either cannot be read
   * ({@link SearchProduct.agentStatementCheck}). Each refusal raised before the request, the
   * profile's, the estimate-plan mode's and the statement check's, is a `RefusedBeforeSendError`, so the agent and MCP
   * say nothing reached the SQL endpoint.
   */
  protected async readOnlyStatement(
    sql: string,
    budget: ReadOnlyStatementBudget,
    mode: ReadOnlyStatementMode,
  ): Promise<QueryResult> {
    const transport = this.requireTransport();
    if (!this.readOnlyProfile) {
      throw new RefusedBeforeSendError(
        "Read-only execution requires a provider opened under the agent read-only profile",
        this.type,
        sql,
      );
    }
    assertReadOnlyBudget(budget, this.type);
    if (mode !== "execute") {
      throw new RefusedBeforeSendError(
        `${this.product.label} composes no estimating plan for the agent`,
        this.type,
        sql,
      );
    }
    await this.product.agentStatementCheck(sql, transport, this.deadline());

    // Where the engine cuts an answer at its result limit, an answer that reaches the limit cannot be told from a cut
    // one, so the row bound stops one row short of it and the refusal names the limit. The limit is read before every
    // statement, never kept from the open: the handle is pooled, and a limit lowered meanwhile would cut unseen.
    const limit = this.product.cutsAtResultLimit ? await this.statementResultLimit(transport, sql) : null;
    const cut = limit !== null && limit.rows <= budget.maxResultRows ? limit : null;
    return this.trackQuery(async () => {
      const { result, executionTime } = await this.measureExecution(async () => {
        try {
          return await transport.queryBounded(
            sql,
            { maxRows: cut === null ? budget.maxResultRows : cut.rows - 1, maxBytes: budget.maxResultBytes },
            AbortSignal.timeout(budget.statementTimeoutMs),
          );
        } catch (error) {
          if (error instanceof SearchBoundsError) {
            if (error.bound === "byte") {
              throw new ByteBudgetRefusal(byteBudgetSentence(error.measured, error.allowed), this.type, sql);
            }
            if (cut === null) {
              throw new RowBudgetRefusal(rowBudgetSentence(error.measured, error.allowed), this.type, sql);
            }
            throw new RowBudgetRefusal(
              `${ROW_BUDGET_PREFIX}: ${this.product.label} answers at most ${cut.rows} rows (${cut.setting}) and cuts the rest without saying so, so an answer that reaches it is refused`,
              this.type,
              sql,
            );
          }
          if (error instanceof SearchTransportError && error.category === "timeout") {
            throw new TimeBudgetRefusal(
              `${TIME_BUDGET_PREFIX}: no answer within ${budget.statementTimeoutMs}ms`,
              this.type,
              sql,
            );
          }
          throw this.mapSearchError(error, sql);
        }
      });

      return toQueryResult(result, executionTime);
    });
  }

  /**
   * Normalized transport failure -> this repo's error vocabulary, one category to
   * exactly one class.
   *
   * The CATEGORY, never the HTTP status: the seam's header records the status lying
   * in both directions (a missing index is 400 on one product and 404 on the other,
   * while a user's `SELECT 1/0` is 500), so this is the same body-driven rule
   * ClickHouse arrived at in #264. Every category is listed and there is no
   * `default`, so adding one to the seam fails the typecheck here instead of being
   * quietly swallowed as a query error.
   *
   * The four that collapse onto `QueryError` do so because they describe the same
   * event to a user - the cluster read the statement and refused it - and the
   * engine's own wording, carried through the seam verbatim, is what distinguishes
   * them on screen ("line 1:15: Unknown index [nope_missing]" locates the fault far
   * better than a class name). `unsupported` is here rather than under a config
   * error for a measured reason: it is what OpenSearch answers for a MISTYPED
   * leading keyword, which is a statement problem and nothing about the deployment.
   *
   * A value that is not a seam error never came from the cluster (an internal
   * defect, an assertion) and goes to the shared message-based mapping, exactly as
   * the legacy Druid and ClickHouse providers did.
   */
  private mapSearchError(error: unknown, sql?: string): Error {
    if (!(error instanceof SearchTransportError)) return this.mapError(error, sql);

    switch (error.category) {
      case "auth":
        return new AuthenticationError(error.message, this.type);
      case "unreachable":
        return new ConnectionError(error.message, this.type, this.config.host, this.config.port);
      case "timeout":
        // The deadline that expired is this client's, and it is the only one there
        // is; the cluster is still working on the statement.
        return new TimeoutError(error.message, this.type, this.queryTimeout, sql);
      case "cancelled":
        return new QueryCancelledError(error.message, this.type, sql);
      case "syntax":
      case "unknown-object":
      case "unsupported":
      case "engine":
        return new QueryError(error.message, this.type, sql);
    }
  }

  /** Run a schema or monitoring read whose failures should surface as provider errors. */
  private async guarded<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      throw this.mapSearchError(error);
    }
  }

  // ==========================================================================
  // Schema
  // ==========================================================================

  // ==========================================================================
  // Object surface (#789)
  // ==========================================================================

  /**
   * THE 5f SEAM, in one method: the ONLY place a REST listing becomes objects.
   *
   * Standing ruling 5f says the listing must contain exactly what the count counted.
   * On a SQL engine those two drift apart in a second WHERE clause; here there is no
   * WHERE clause and no catalog query at all, so the seam moves to the place where a
   * COUNT and a LISTING could stop being the same call - and on a REST surface that
   * place is the HTTP request itself. `countObjects` is `readKind(...).length` per
   * kind and `listObjects` is `readKind(...)` for one kind, so the two go through the
   * same call, the same system filter, the same path construction and the same sort.
   * Nothing is left for them to disagree in.
   *
   * The system filter is the part a fixture cannot certify on its own. A stock
   * Elasticsearch node ships 21 ingest pipelines and 61 index templates of its own, so
   * an unfiltered count reports a user's single pipeline as 22; the transport decides
   * whose an object is, on the same signals it already decides an index by.
   */
  private async readKind(container: readonly string[], kind: string, signal?: AbortSignal): Promise<DatabaseObject[]> {
    // `Object.hasOwn` and never `kind in`, ruling 5g: a plain object literal carries
    // `Object.prototype`, so a kind id spelled `toString` or `constructor` would
    // resolve up the chain to a function this then calls with a transport. The
    // callers check the DECLARATION; this checks the readers table, and the two
    // disagreeing is a defect in this file rather than anything the engine said.
    if (!Object.hasOwn(SEARCH_OBJECT_READERS, kind)) {
      throw new Error(`${this.product.label} declares the object kind "${kind}" and has no reader for it`);
    }

    const read = SEARCH_OBJECT_READERS[kind];
    const objects = await read(this.requireTransport(), signal);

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
   * The container path a caller handed in, checked against the DECLARATION.
   *
   * `containerDepth()` and never `containerLevels.length` at a call site, and never a
   * hardcoded `0`: this engine declares zero levels today, and the check has to move
   * with the declaration rather than with what this engine happens to be.
   */
  private requireContainer(container: readonly string[]): void {
    const depth = containerDepth(this.getCapabilities());
    if (container.length !== depth) {
      throw new QueryError(
        `A ${this.product.label} container path has ${depth} segment(s), received ${JSON.stringify(container)}`,
        this.type,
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
  private requireObjectPath(path: readonly string[], kind: string): void {
    const depth = containerDepth(this.getCapabilities());
    if (path.length !== depth + 1) {
      throw new QueryError(
        `A ${this.product.label} "${kind}" path has ${depth + 1} segment(s), received ${JSON.stringify(path)}`,
        this.type,
      );
    }
  }

  /**
   * There is no container level here, so there is nothing to list.
   *
   * An empty array and not a refusal: "this engine has no container above an object"
   * is a true statement about a search cluster and not a caller mistake. Both
   * products' own SQL surfaces say it - OpenSearch reports `TABLE_SCHEM` null and
   * Elasticsearch reports a `catalog` that is the cluster name and is not addressable
   * in a statement (measured) - so the tree opens straight onto the kind folders and
   * first paint costs one `countObjects` and no container walk at all.
   *
   * `isSessionDefault` has nowhere to be marked for the same reason: standing ruling
   * 5a2 requires it at every DECLARED level, and there are none.
   */
  public async listContainers(parent?: readonly string[]): Promise<Container[]> {
    this.ensureConnected();
    void parent;
    return [];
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
   * call and is measured rather than defensive: these are four separate endpoints, a
   * security plugin grants privileges per endpoint, and one of them (the ingest
   * pipeline listing) answers HTTP 404 for "there are none" on a stock OpenSearch
   * node. So one kind's refusal carries the engine's own sentence on that kind's
   * badge and leaves the other three alone. The reads are issued together because
   * they are independent cluster-state GETs and a folder count that arrives four
   * round trips late is a tree that opens slowly for no reason.
   */
  public async countObjects(container: readonly string[]): Promise<Record<string, KindCount>> {
    this.ensureConnected();
    this.requireContainer(container);
    const signal = this.deadline();

    const kinds = declaredKinds(this.getCapabilities());
    const counts: Record<string, KindCount> = Object.fromEntries(kinds.map((kind) => [kind.id, { count: 0 }]));

    await Promise.all(
      kinds.map(async (kind) => {
        try {
          counts[kind.id] = { count: (await this.readKind(container, kind.id, signal)).length };
        } catch (error) {
          // Narrowed to the TRANSPORT's own error type. A badge presents its text as
          // the engine's own sentence, so an internal defect - a TypeError, a broken
          // invariant, a kind with no reader - must not be dressed up as one; it
          // propagates and fails the read that is genuinely broken instead of
          // rendering a JS message on a folder as though the cluster had said it.
          if (!(error instanceof SearchTransportError)) throw error;
          counts[kind.id] = { unavailable: this.mapSearchError(error).message };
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
   * "declares no object kind" about a kind `SEARCH_OBJECT_KINDS` does declare.
   *
   * No `rowCount` and no `sizeBytes` on an index row, even though the index listing
   * carries both. That is a deliberate bound and not an omission: the other four kinds
   * have no such numbers at all, so filling them for one kind would make the folder's
   * rows mean different things, and `describeObject` is where one object's detail is
   * paid for.
   */
  public async listObjects(container: readonly string[], kind: string): Promise<DatabaseObject[]> {
    this.ensureConnected();
    if (findKind(this.getCapabilities(), kind) === undefined) {
      throw new QueryError(`${this.product.label} declares no object kind "${kind}"`, this.type);
    }
    this.requireContainer(container);

    return this.guarded(() => this.readKind(container, kind, this.deadline()));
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
   * `indexes` is ALWAYS empty and so is `foreignKeys`, and both are facts about the
   * engine rather than unread fields: every mapped field is inverted-indexed as a
   * property of being mapped, so there is no secondary-index object anybody named,
   * and the engine has no foreign key constraint in its model at all - the same
   * measurement behind `declaresForeignKeys: false`.
   *
   * A PIPELINE and a TEMPLATE carry no columns, which is the correct answer and not a
   * gap: they are JSON documents with no field list, exactly as a routine, a trigger
   * and a sequence have no columns on the SQL engines. Their definitions are a Phase 2
   * Source tab.
   */
  public async describeObject(path: readonly string[], kind: string): Promise<ObjectDetail> {
    this.ensureConnected();
    const capabilities = this.getCapabilities();
    if (findKind(capabilities, kind) === undefined) {
      throw new QueryError(`${this.product.label} declares no object kind "${kind}"`, this.type);
    }

    this.requireObjectPath(path, kind);
    const depth = containerDepth(capabilities);

    // Neither read is positional. The container is every segment the declaration
    // assigns to a level, and the object's own name is the LAST segment.
    const container = path.slice(0, depth);
    const name = path[path.length - 1];

    return await this.guarded(async () => {
      const signal = this.deadline();
      // Matched on the whole PATH and not on the name, so the container segments the
      // declaration assigns are load-bearing rather than decorative: at any declared
      // depth the object has to be the one this path addresses, and a container read
      // off the wrong positions no longer finds it.
      const found = (await this.readKind(container, kind, signal)).find(
        (object) => comparePaths(object.path, path) === 0,
      );
      if (found === undefined) {
        throw new QueryError(`No ${this.product.label} ${kind} named ${name}`, this.type);
      }

      const columns = SEARCH_MAPPED_KINDS.includes(kind)
        ? toColumns(await this.requireTransport().mapping(name, signal), this.product.unprojectableTypes)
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
   *
   * A PIPELINE and a TEMPLATE answer `{ details: [] }` with no round trip at all: they are
   * JSON documents with no field list, which is the same fact `describeObject` states by
   * answering three empty arrays.
   */
  private async describeMapped(
    kind: string,
    chosen: readonly DatabaseObject[],
    signal?: AbortSignal,
  ): Promise<ColumnSchema[][]> {
    const transport = this.requireTransport();
    if (kind !== SEARCH_KIND_INDEX) {
      return await Promise.all(
        chosen.map(async (object) =>
          toColumns(await transport.mapping(object.name, signal), this.product.unprojectableTypes),
        ),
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
        throw new QueryError(`${this.product.label} answered no mapping for the index ${name}`, this.type);
      }
      return toColumns(fields, this.product.unprojectableTypes);
    });
  }

  /**
   * Columns for every object of one kind, in as few requests as the engine allows (#789).
   *
   * The four guards, in the reference implementation's order: the DECLARATION first,
   * because an undeclared kind is a fact about the engine while an empty answer is a claim
   * about the data; then the container, through the same check `listObjects` uses; then the
   * limit; then the kinds that have no columns at all.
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
  public async describeObjects(container: readonly string[], kind: string, limit?: number): Promise<ObjectDetailBatch> {
    this.ensureConnected();
    if (findKind(this.getCapabilities(), kind) === undefined) {
      throw new QueryError(`${this.product.label} declares no object kind "${kind}"`, this.type);
    }
    this.requireContainer(container);
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
      // Not clamped and not ignored: a 0 would answer nothing while reporting a truncation
      // nobody asked for, and a fraction cannot cut a list. Both are caller mistakes.
      throw new QueryError(
        `A ${this.product.label} bulk column read limit must be a positive whole number, received ${limit}`,
        this.type,
      );
    }
    if (!SEARCH_MAPPED_KINDS.includes(kind)) return { details: [] };

    return await this.guarded(async () => {
      const signal = this.deadline();
      const listed = await this.readKind(container, kind, signal);
      const bounded = limit !== undefined && listed.length > limit;
      const chosen = bounded ? listed.slice(0, limit) : listed;

      const columns = await this.describeMapped(kind, chosen, signal);
      const details = chosen.map((object, index) => searchObjectDetail(object.path, columns[index]));
      // The bound reported here is the CALLER's and there is no other on this engine's
      // batch. The chunking the transport does to stay inside the cluster's request-line
      // limit is not one: it splits a read into several requests and drops nothing. The
      // sentence itself is shared (#789), so one event reads one way on every engine.
      return bounded ? { details, truncated: { limit, reason: callerBoundTruncationReason(limit) } } : { details };
    });
  }

  /**
   * One object's definition text (#789 Phase 2).
   *
   * TWO KINDS CAN ANSWER HERE AND THE DECLARATION SAYS WHICH: `pipeline` and `template`
   * declare `hasSource`, and `index`, `alias` and `stream` declare nothing for three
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
   * template endpoint), and this raises a `QueryError` naming the object. A cluster that
   * ANSWERED and refused - a security plugin denying the endpoint, an engine fault, a
   * body this client could not read - becomes a refusal part carrying the cluster's own
   * sentence, unprefixed and unrewritten. ONE arm is the exception and both provider
   * docs say so: a DENIAL carries the transport's own composed sentence
   * ("Elasticsearch refused the credentials (HTTP 403)"), because security is disabled
   * on both compose services and a bogus `Basic` header is ignored there, so no 401 or
   * 403 body exists to carry through and the status is the only thing observed.
   * A transport failure is neither: nobody answered at all, so it RAISES,
   * because "connect ECONNREFUSED" printed in the Source pane as this object's own
   * refusal has no raise, nothing to retry and nothing distinguishing it from a real
   * denial. That distinction is {@link isClusterRefusal}.
   *
   * A REFUSAL IS PER ENDPOINT and not per cluster, which is the same measurement
   * `countObjects` rests on: these are separate endpoints and a security plugin grants
   * privileges per endpoint, so a pipeline read can be denied while a template read
   * answers. Neither refusal can be produced on the compose services - security is
   * disabled on both and a bogus `Basic` header is IGNORED (measured, HTTP 200 on both) -
   * and both provider docs say CANNOT rather than reporting around it.
   *
   * AN EMPTY DEFINITION CANNOT ARRIVE, which is why design guarantee 2's empty-text
   * refusal arm is absent here rather than forgotten. Measured on Elasticsearch 9.1.4
   * and OpenSearch 3.8.0 on 2026-09-13: `PUT /_ingest/pipeline/<id>` with `{}` is HTTP
   * 400 (`parse_exception`, "[processors] required property is missing") and
   * `PUT /_index_template/<name>` with `{}` is HTTP 400 (`illegal_argument_exception`,
   * "Required [index_patterns]"), so the smallest definition either endpoint will store
   * is `{"processors":[]}` or `{"index_patterns":[...]}`. The rendered text is a JSON
   * object with at least one member and can be neither empty nor whitespace-only.
   *
   * WHAT THE TEXT IS: `form: "complete"`, because the endpoint answers the whole
   * definition rather than a summary of it, and `origin: "rendered"`, because this
   * product prints it. The bytes the cluster sent are NOT what a reader sees, and both
   * provider docs record the three measured differences a JSON re-serialisation makes
   * (a long past 2^53 loses precision, integer-like keys are hoisted, an exponent is
   * re-spelled). Nothing is dropped, which is what keeps `complete` true.
   *
   * The object name is `path[path.length - 1]` and the container is every segment the
   * declaration assigns to a level, never `path[0]`: standing ruling 5g, pinned in both
   * suites by a two-level declaration swapped in through `spyOn` and driven to the URL
   * the transport builds.
   */
  public async readObjectSource(path: readonly string[], kind: string, limit?: number): Promise<ObjectSourceDocument> {
    this.ensureConnected();
    const spec = findKind(this.getCapabilities(), kind);
    if (spec?.hasSource !== true) {
      throw new QueryError(`${this.product.label} declares no readable source for the kind "${kind}"`, this.type);
    }
    // The Monaco language is READ off the declaration and never defaulted. A `?? "json"`
    // here is dead against the shipped declaration and silently wrong the moment it
    // fires: a kind that gained `hasSource` without a language would be answered `json`
    // for something that is not JSON, and the pane would pick a mode with nothing
    // anywhere saying so.
    const language = spec.sourceLanguage;
    if (language === undefined) {
      throw new QueryError(
        `${this.product.label} declares source for the kind "${kind}" and no sourceLanguage, so its text has no ` +
          "language to render in",
        this.type,
      );
    }
    if (!Object.hasOwn(SEARCH_SOURCE_READERS, kind)) {
      throw new Error(`${this.product.label} declares source for the object kind "${kind}" and has no reader for it`);
    }
    this.requireObjectPath(path, kind);
    const name = path[path.length - 1];

    let definition: SearchObjectDefinition | null;
    try {
      definition = await SEARCH_SOURCE_READERS[kind](this.requireTransport(), name, this.deadline());
    } catch (error) {
      if (!(error instanceof SearchTransportError) || !isClusterRefusal(error.category)) {
        throw this.mapSearchError(error);
      }
      // The cluster's own sentence, unprefixed, exactly as a folder badge carries it.
      return this.sourceRefusal(path, kind, this.mapSearchError(error).message);
    }
    if (definition === null) {
      throw new QueryError(`No ${this.product.label} ${kind} named ${name}`, this.type);
    }

    const bounded = applySourceBound(JSON.stringify(definition, null, SEARCH_SOURCE_INDENT), limit);
    return {
      path: [...path],
      kind,
      parts: [
        {
          id: SEARCH_SOURCE_PART_ID,
          label: SEARCH_SOURCE_PART_LABEL,
          text: bounded.text,
          language,
          // The endpoint answers the whole definition, so nothing of it is left out.
          form: "complete",
          // PRINTED BY THIS PRODUCT. The cluster answers a JSON document and this prints
          // it; calling that `stored` would show a reader a rendering as an original.
          origin: "rendered",
          ...(bounded.truncated === undefined ? {} : { truncated: bounded.truncated }),
        },
      ],
    };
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
  private sourceRefusal(path: readonly string[], kind: string, unavailable: string): ObjectSourceDocument {
    const part: ObjectSourcePart = { id: SEARCH_SOURCE_PART_ID, label: SEARCH_SOURCE_PART_LABEL, unavailable };
    return { path: [...path], kind, parts: [part] };
  }

  // ==========================================================================
  // Monitoring
  // ==========================================================================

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
  public async getOverview(): Promise<DatabaseOverview> {
    const transport = this.requireTransport();

    return this.guarded(async () => {
      const signal = this.deadline();
      const [version, health, indices] = await Promise.all([
        transport.version(signal),
        transport.health(signal),
        transport.indices(signal),
      ]);
      const sizeBytes = health.storeSizeBytes;

      return {
        // The product name comes from the connection, not from the payload's own
        // distribution field: the connect probe proved which product is listening
        // (the SQL endpoint path is product-specific and the wrong one never reaches
        // a SQL engine, both measured), and `elasticsearch` / `opensearch` in
        // lowercase are wire words rather than the names these products go by.
        version: `${this.product.label} ${version.version}`,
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
        // said - SQL Server's package session, `oracle/index.ts`, MongoDB's provider package and `cassandra` all omit it for
        // the same reason, and this provider held the last unconditional
        // `activeConnections: 0` in the codebase - but not the last zero of any kind.
        // Trino, Druid, ClickHouse and Couchbase still coerce a REFUSED read to 0. Each
        // degrades an unavailable monitoring surface to no rows, then maps the absent row
        // to zero through `nonNegative`, a local `asNumber` or a `?? 0`: the same encoding
        // reached by a different route, and invisible because the refusal was swallowed a
        // layer earlier (backlog D51).
        //
        // Zero still means "not published" for the CEILING beside it, and only for that:
        // `maxConnections` treats 0 and absence as one fact, which is why `druid` and
        // `trino` cite SQL Server's session for it. The Connections card reads a zero maximum as
        // "no limit published" rather than dividing by it.
        maxConnections: 0,
        databaseSize: sizeBytes === null ? SEARCH_UNKNOWN_TEXT : formatBytes(sizeBytes),
        // Absent rather than `?? 0` for the same distinction: `storeSizeBytes()` returns
        // null when `_cluster/stats` is refused, and a 0 here said "0 bytes" in the same
        // object whose `databaseSize` above already said "N/A" from the identical input.
        // `StorageTab.tsx` keys its own refusal off the missing key, so it now draws that
        // instead of a 0.0% breakdown over a total the cluster never reported. A cluster
        // that really stores nothing publishes a real 0 and keeps it.
        ...(sizeBytes === null ? {} : { databaseSizeBytes: sizeBytes }),
        tableCount: indices.filter((index) => !isSystemIndex(index)).length,
        indexCount: 0,
      };
    });
  }

  /**
   * Empty, and it asks the cluster nothing.
   *
   * Every field of `PerformanceMetrics` is optional, and a search cluster's query
   * cache, request cache and per-node counters live in its stats APIs - none of
   * which is one of this seam's five calls. So there is no statement to send and no
   * connection to require: the answer cannot vary with either, which is why this is
   * synchronous like Druid's.
   *
   * Emptiness rather than zeroes is the load-bearing part. `cacheHitRatio` is scored
   * `direction: "below"` with `critical: 80` by `DEFAULT_THRESHOLDS`, so a
   * "neutral" 0 would paint a red critical cache fault on every healthy cluster; the
   * monitoring tabs default an ABSENT ratio to a healthy 100 instead. Every other
   * metric would read as a measurement of zero, which is a different and false
   * claim.
   *
   * Recorded gap rather than an impossibility: these numbers do exist on both
   * products' stats endpoints, so widening the seam by one call is what a future
   * phase would do - and doing it here would have meant reaching around the seam.
   */
  public getPerformanceMetrics(): Promise<PerformanceMetrics> {
    return Promise.resolve({});
  }

  /**
   * Empty: neither product exposes finished queries where this provider can read
   * them, so a row cap has nothing to cap.
   *
   * Elasticsearch's slow log is written to the node's LOG FILE, which no API returns.
   * OpenSearch really does keep top-N queries - measured, a stock 3.8.0 node ships a
   * `top_queries-<date>` index, and this provider hides it as engine bookkeeping -
   * but reading it would be a monitoring surface that exists on one of the two
   * products behind one code path, i.e. exactly the branch on product identity that
   * the seam and `CLAUDE.md` both forbid. A slow-query panel that is populated for
   * half the connections of one provider type is worse than an honest empty one.
   *
   * Empty rather than thrown, and the distinction is deliberate: nothing is broken
   * and nothing is misconfigured, so a monitoring tab should render as quiet, not as
   * failed. Only `runMaintenance` throws here, because that one is a REQUEST to act.
   */
  public getSlowQueries(): Promise<SlowQueryStats[]> {
    return Promise.resolve([]);
  }

  /**
   * Empty: no secondary-index object exists to describe.
   *
   * Every mapped field is inverted-indexed inside the shard's segments, with no
   * name, no size and no usage counter of its own, so there is nothing an index row
   * could report - and the collision of words is the whole trap: the INDEX in
   * "Elasticsearch index" is this provider's table, and it is already reported by
   * `getTableStats`. Listing one row per field would report the same fact twice.
   */
  public getIndexStats(): Promise<IndexStats[]> {
    return Promise.resolve([]);
  }

  /**
   * Empty: a search cluster has no sessions to list.
   *
   * There is no connection catalog and no session concept in either product - a
   * request is one HTTP request - so the closest thing is a running search TASK,
   * which lives in a task API this seam does not carry. Unlike Druid, whose
   * ingestion tasks are long-lived and worth showing in this panel, a search task
   * measured in milliseconds would be a list that is empty whenever anybody looks at
   * it, so nothing is invented to fill it.
   *
   * Empty rather than thrown, for the same reason as the slow queries above.
   */
  public getActiveSessions(): Promise<ActiveSessionDetails[]> {
    return Promise.resolve([]);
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
  public async getTableStats(options: { schema?: string } = {}): Promise<TableStats[]> {
    if (options.schema !== undefined && options.schema !== SEARCH_SCHEMA_NAME) return [];
    const transport = this.requireTransport();

    return this.guarded(async () => {
      const indices = await transport.indices(this.deadline());
      return indices.filter((index) => !isSystemIndex(index)).map(toTableStats);
    });
  }

  /** The cluster's own store, as the one storage unit a search cluster has. */
  public async getStorageStats(): Promise<StorageStats[]> {
    const transport = this.requireTransport();
    return this.guarded(async () => toStorageStats(await transport.health(this.deadline())));
  }

  /**
   * The health summary, composed from the reads that have a source.
   *
   * The three empty or unavailable fields are the same facts the methods above
   * state, and they are written out here rather than mapped from them: the summary
   * needs the narrower `SlowQuery` and `ActiveSession` shapes, and a mapper over a
   * list that is always empty would be a body no test can reach. `formatCacheHitRatio`
   * is what turns "not measured" into the repo's word for it in one place.
   */
  public async getHealth(): Promise<HealthInfo> {
    const overview = await this.getOverview();

    return {
      // No `activeConnections`. Both DatabaseOverview.activeConnections and
      // HealthInfo.activeConnections are optional, the overview above publishes no
      // count for the reason stated there, and there is no second source to read it
      // from: composing a key here would invent the figure this seam cannot measure.
      databaseSize: overview.databaseSize,
      cacheHitRatio: formatCacheHitRatio(undefined),
      slowQueries: [],
      activeSessions: [],
    };
  }

  // ==========================================================================
  // Maintenance
  // ==========================================================================

  /**
   * Refused, with the reason.
   *
   * This exists because the interface obliges every provider to implement it, and it
   * is reached only by a programmatic caller of the package: `/api/db/maintenance`
   * checks `supportsMaintenance` and answers 400 before it would call this. The
   * admin Operations tab still does not read capabilities, so its buttons keep
   * hitting that 400 - which is why the labels above say in words that nothing runs
   * from there.
   *
   * Every operation in `MaintenanceType` is either an index API rather than a
   * statement (refresh, force-merge, cache clear) or impossible on this surface at
   * all: `kill` would need to stop a running search, and an abort here closes this
   * client's socket while the cluster keeps working (measured). Throwing rather than
   * reporting a cheerful success is the point - a caller that asked for work must
   * not be told work happened.
   */
  public async runMaintenance(type: MaintenanceType): Promise<MaintenanceResult> {
    throw new QueryError(
      `${this.product.label} has no SQL-reachable maintenance operation, so "${type}" cannot run here. ` +
        "Refreshing, merging segments and clearing caches are index APIs on the cluster rather than statements, and a running search cannot be cancelled through this surface.",
      this.type,
    );
  }
}

// ============================================================================
// The two type-ids
// ============================================================================

/**
 * Elasticsearch, over its SQL endpoint.
 *
 * Thin by design: everything but the product's name and its one grammatical
 * difference is shared with OpenSearch, and the wire difference is a row in the
 * transport's own dialect table. Measured on 9.1.4 with a basic licence - the SQL
 * endpoint is not licence-gated, which is what makes this the shared query language
 * rather than ES|QL.
 */
export class ElasticsearchProvider extends SearchProvider {
  constructor(config: DatabaseConnection, options: ProviderOptions = {}, execution: ProviderBuildContext = {}) {
    super(ELASTICSEARCH_PRODUCT, config, options, execution);
  }

  /** The agent read-only profile's statement path, over the shared mechanics in `readOnlyStatement`. */
  public queryReadOnly(
    sql: string,
    budget: ReadOnlyStatementBudget,
    mode: ReadOnlyStatementMode = "execute",
  ): Promise<QueryResult> {
    return this.readOnlyStatement(sql, budget, mode);
  }
}

/**
 * The `elasticsearch` provider build, which the legacy adapter's open loads through the generated legacy provider index
 * and calls with the connection's copy, the options, the build context and core's host: it constructs an
 * `ElasticsearchProvider`, unconnected. Two type-ids, one implementation module (issue #424 Phase 1): OpenSearch's
 * build is beside this one.
 */
export const ELASTICSEARCH_LEGACY_PROVIDER: LegacyProviderBuild = (connection, options, context) =>
  new ElasticsearchProvider(connection, options, context);

/**
 * OpenSearch, over its SQL plugin.
 *
 * The plugin ships with the distribution, so the endpoint is present on a stock node
 * (measured on 3.8.0). The one behaviour it does NOT share with Elasticsearch is
 * that its grammar accepts `OFFSET`, which is declared as a trait rather than
 * branched on.
 */
export class OpenSearchProvider extends SearchProvider {
  constructor(config: DatabaseConnection, options: ProviderOptions = {}, execution: ProviderBuildContext = {}) {
    super(OPENSEARCH_PRODUCT, config, options, execution);
  }

  /**
   * The agent read-only profile's statement path, over the shared mechanics in `readOnlyStatement`. The open of a
   * handle under the profile proved the SQL plugin's DELETE off and the server a measured release.
   */
  public queryReadOnly(
    sql: string,
    budget: ReadOnlyStatementBudget,
    mode: ReadOnlyStatementMode = "execute",
  ): Promise<QueryResult> {
    return this.readOnlyStatement(sql, budget, mode);
  }
}

/**
 * The `opensearch` provider build, which the legacy adapter's open loads through the generated legacy provider index
 * and calls with the connection's copy, the options, the build context and core's host: it constructs an
 * `OpenSearchProvider`, unconnected. Two type-ids, one implementation module (issue #424 Phase 1): Elasticsearch's
 * build is beside this one.
 */
export const OPENSEARCH_LEGACY_PROVIDER: LegacyProviderBuild = (connection, options, context) =>
  new OpenSearchProvider(connection, options, context);
