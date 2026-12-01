/**
 * Couchbase Database Provider (issue #262)
 *
 * SQL++ over the documented REST surfaces, with no native dependency: every
 * statement and every management read goes through the CouchbaseTransport seam
 * (decision 2), so this file never mentions the wire envelope and a future SDK
 * adapter would not touch it.
 *
 * Three behaviours are worth knowing before reading the code:
 *
 * - Couchbase's four-level hierarchy is flattened for the schema explorer, so a
 *   scope behaves exactly as a PostgreSQL schema does: `_default` is implicit,
 *   everything else is `scope.collection` (decision 4, see keyspace.ts).
 * - A keyspace with no usable index is REPORTED, not worked around: error 4000
 *   is re-raised carrying the runnable `CREATE PRIMARY INDEX` remedy for that
 *   exact keyspace (decision 6), because creating the index is the thing the
 *   user has to do anyway.
 * - Monitoring degrades to empty, never throws (decision 9). The system
 *   monitoring keyspaces need the "Query System Catalog" RBAC role, so a denied
 *   read is the NORMAL case for a restricted user and must not break an
 *   otherwise working connection.
 * - Agent statements (`queryReadOnly`) run only on a handle opened under the agent read-only profile, for a user whose
 *   only roles are query_select on named scopes of the connection's bucket, checked before every statement
 *   (`agent-boundary.ts`).
 */

import { randomBytes } from "node:crypto";
import { safeDecodeURIComponent } from "@/lib/db/connection-string/shared";
import { BaseDatabaseProvider } from "@/lib/db/base-provider";
import { applySourceBound } from "@libredb/provider-sdk/calls";
import { callerBoundTruncationReason, containerDepth, declaredKinds, findKind } from "@/lib/db/object-kinds";
import {
  AuthenticationError,
  ByteBudgetRefusal,
  ConnectionError,
  DatabaseConfigError,
  ExecutionProfileError,
  QueryError,
  RefusedBeforeSendError,
  RowBudgetRefusal,
  TimeBudgetRefusal,
  TimeoutError,
} from "@/lib/db/errors";
import { TransportError } from "@/lib/db/http/node-transport";
import {
  type ActiveSession,
  type ActiveSessionDetails,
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
  type SlowQuery,
  type SlowQueryStats,
  type StorageStats,
  type TableStats,
  type LegacyProviderBuild,
} from "@/lib/db/types";
import { formatCacheHitRatio } from "@/lib/monitoring-cache-ratio";
import { formatBytes } from "@libredb/provider-sdk/values";
import { applyQueryLimit, DEFAULT_QUERY_LIMIT, MAX_UNLIMITED_ROWS } from "@/lib/db/utils/query-limiter";
import { unionFields, uniquelyKeyedRows } from "@/lib/db/utils/result-fields";
import {
  assertReadOnlyBudget,
  byteBudgetSentence,
  measureResultBytes,
  rowBudgetSentence,
  TIME_BUDGET_PREFIX,
} from "@/lib/db/read-only-budget";
import { couchbaseAgentStatementRefusal, verifyCouchbaseAgentProfile } from "./agent-boundary";
import { requireEgressDecision } from "@/lib/db/http/egress-policy";
import { CouchbaseHttpTransport, type CouchbaseHttpTransportDeps } from "./http-transport";
import { CATALOG_TIMEOUT_MS, inferColumns, inferColumnsEach } from "./introspect";
import { COUCHBASE_DEFAULT_SCOPE, keyspaceFromDisplayName, keyspacePath, quoteIdentifier } from "./keyspace";
import {
  BUCKETS_SQL,
  COLLECTIONS_SQL,
  COUCHBASE_CONTAINER_LEVELS,
  COUCHBASE_DEFAULT_COLLECTION,
  COUCHBASE_KIND_FUNCTION,
  COUCHBASE_KIND_INDEX,
  COUCHBASE_OBJECT_KINDS,
  containerRead,
  parentCatalog,
  type ContainerNameRow,
  COUCHBASE_SOURCE_PART_ID,
  COUCHBASE_SOURCE_PART_LABEL,
  type CouchbaseFunctionRow,
  type CouchbaseObjectRow,
  functionAddress,
  functionBodyText,
  FUNCTIONS_SQL,
  INDEXES_SQL,
  isInsideContainer,
  listedObject,
  checkObjectPath,
  objectPath,
  relationDetail,
  relationKeyspace,
  resolveFunctionIdentity,
  resolveKeyspaceOf,
  SCOPES_SQL,
} from "./objects";
import { comparePaths } from "@libredb/provider-sdk/objects";
import {
  CouchbaseError,
  type CouchbaseQueryResult,
  type CouchbaseRow,
  type CouchbaseTransport,
  type Keyspace,
} from "./transport";

// ============================================================================
// Constants
// ============================================================================

const POOLS_PATH = "/pools/default";

/** Server-side timeout for a monitoring read: never stall the dashboard. */
const MONITORING_TIMEOUT_MS = 10000;

/**
 * Couchbase advertises no connection ceiling over REST - neither
 * `/pools/default` nor the bucket statistics carry the KV service's effective
 * `maxconn`. The overview divides by this number, so the documented KV default
 * is used as the denominator and the numerator stays a measured value.
 */
const KV_DEFAULT_MAX_CONNECTIONS = 65536;

/**
 * Column a SELECT RAW / SELECT VALUE scalar is wrapped in. Named like the
 * document-key column so the two synthetic columns read as a pair.
 */
const COUCHBASE_RAW_VALUE_COLUMN = "__value";

/** SQL++ codes this provider translates into a specific error class. */
const NO_INDEX_CODE = 4000;
const REQUEST_TIMEOUT_CODE = 1080;
const MISSING_CREDENTIALS_CODE = 13014;

/** The most bytes an answer of the agent check may hold: a role listing or a refusal. */
const AGENT_CHECK_MAX_BYTES = 65536;

/** The deadline of the check at the open of a handle that sends statements. */
const AGENT_OPEN_CHECK_TIMEOUT_MS = 15000;

/**
 * Bytes an agent statement's answer may hold past twice its byte budget: the envelope around the rows (signature,
 * status, metrics) and the server's own whitespace. Past this cap the transport stops reading and the call is refused
 * on the byte budget; under it, the rows themselves are measured against the budget.
 */
const AGENT_ENVELOPE_BYTES = 65536;

/** HTTP codes the transport normalizes into the same numeric space. */
const HTTP_UNAUTHORIZED = 401;
const HTTP_FORBIDDEN = 403;
const HTTP_NOT_FOUND = 404;
const HTTP_UNAVAILABLE = 503;

const KEYSPACE_COUNT_SQL = [
  "SELECT COUNT(*) AS total FROM system:keyspaces AS k",
  "WHERE k.`bucket` = $1 OR (k.`bucket` IS MISSING AND k.name = $1)",
].join(" ");

const INDEX_COUNT_SQL = [
  "SELECT COUNT(*) AS total FROM system:indexes AS i",
  "WHERE i.bucket_id = $1 OR (i.bucket_id IS MISSING AND i.keyspace_id = $1)",
].join(" ");

/**
 * `bucket` and `scope` are reserved words in SQL++ and `using` is a keyword, so
 * every one of them is backtick-quoted - unquoted they fail with error 3000
 * (verified on Server 8.0.2).
 */
const INDEX_STATS_SQL = [
  "SELECT i.name AS index_name, i.scope_id AS scope_name, i.keyspace_id AS collection_name,",
  "i.index_key AS index_key, i.is_primary AS is_primary, i.`using` AS index_type",
  "FROM system:indexes AS i",
  "WHERE i.bucket_id = $1 OR (i.bucket_id IS MISSING AND i.keyspace_id = $1)",
  "ORDER BY scope_name, collection_name, index_name",
].join(" ");

/** Requests slow enough that the cluster recorded them at all. */
const SLOW_QUERY_SQL = [
  "SELECT r.requestId AS request_id, r.statement AS statement,",
  "STR_TO_DURATION(r.elapsedTime) AS elapsed_ns, r.resultCount AS result_count",
  "FROM system:completed_requests AS r",
  "ORDER BY elapsed_ns DESC",
  "LIMIT $1",
].join(" ");

const ACTIVE_REQUEST_SQL = [
  "SELECT r.requestId AS request_id, r.statement AS statement, r.users AS users,",
  "r.remoteAddr AS remote_addr, r.state AS state, STR_TO_DURATION(r.elapsedTime) AS elapsed_ns",
  "FROM system:active_requests AS r",
  "ORDER BY elapsed_ns DESC",
  "LIMIT $1",
].join(" ");

/**
 * Deferred indexes of one keyspace. The second branch matches the pre-scopes
 * bucket-level index, whose catalog row carries no `bucket_id` at all.
 */
const DEFERRED_INDEX_SQL = [
  "SELECT i.name AS index_name FROM system:indexes AS i",
  'WHERE i.state = "deferred"',
  "AND ((i.bucket_id = $1 AND i.scope_id = $2 AND i.keyspace_id = $3)",
  '  OR (i.bucket_id IS MISSING AND i.keyspace_id = $1 AND $3 = "_default"))',
].join(" ");

/**
 * The keyspace path that follows the first FROM of a statement. Both segment
 * shapes start with a distinct character and every repetition needs a literal
 * separator, so the pattern is linear - no backtracking blow-up on long input.
 */
const FROM_CLAUSE = /\bfrom\s+((?:`[^`]*`|[\w$]+)(?:\s*[.:]\s*(?:`[^`]*`|[\w$]+))*)/i;
const PATH_SEGMENT = /`([^`]*)`|([\w$]+)/g;

/** A keyspace has at most bucket.scope.collection; anything before is a namespace. */
const MAX_KEYSPACE_SEGMENTS = 3;

const NANOSECONDS_PER_MS = 1e6;

// ============================================================================
// Management payload shapes (only the fields this provider reads)
// ============================================================================

interface PoolsPayload {
  nodes?: { version?: string; uptime?: string }[];
}

interface BucketPayload {
  quota?: { ram?: number };
  basicStats?: {
    itemCount?: number;
    diskUsed?: number;
    quotaPercentUsed?: number;
  };
}

type SampleSet = Record<string, unknown>;

interface BucketStatsPayload {
  op?: { samples?: SampleSet };
}

interface CatalogCounts {
  tableCount: number;
  indexCount: number;
}

// ============================================================================
// Pure helpers
// ============================================================================

/**
 * The empty-on-denied rule of decision 9, in one place: a source the connected
 * user cannot read yields the fallback instead of breaking the caller.
 */
async function degradeTo<T>(operation: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await operation();
  } catch {
    return fallback;
  }
}

/** Latest value of a statistics series, or null when the cluster reported none. */
function lastSample(samples: SampleSet, key: string): number | null {
  const series = samples[key];
  if (!Array.isArray(series) || series.length === 0) return null;
  const value: unknown = series[series.length - 1];
  return typeof value === "number" ? value : null;
}

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function asNumber(value: unknown): number {
  return typeof value === "number" ? value : 0;
}

function nanosecondsToMs(value: unknown): number {
  return Math.round(asNumber(value) / NANOSECONDS_PER_MS);
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * SELECT RAW and SELECT VALUE project bare values, so a row can be a scalar, an
 * array, or null rather than the object the grid's row contract assumes. Passed
 * through unchanged, Object.keys turns a string into one column per character
 * index and throws outright on null. Everything that is not a plain object is
 * therefore wrapped in a single named column.
 *
 * This lives at the provider boundary rather than in the transport on purpose:
 * INFER returns its flavour array as rows[0], and introspection reads that raw
 * payload (see introspect.ts). Reshaping in the transport would break it.
 */
function normalizeRow(row: CouchbaseRow): CouchbaseRow {
  if (typeof row === "object" && row !== null && !Array.isArray(row)) return row;
  return { [COUCHBASE_RAW_VALUE_COLUMN]: row };
}

/**
 * Backtick-quoted keyspace path a statement reads from, or null when it has no
 * recognizable FROM clause. A `namespace:bucket.scope.collection` path keeps
 * only its trailing three segments.
 */
function keyspaceInStatement(statement: string): string | null {
  const clause = FROM_CLAUSE.exec(statement);
  if (!clause) return null;
  const segments = [...clause[1].matchAll(PATH_SEGMENT)].map((segment) => segment[1] ?? segment[2]);
  return segments.slice(-MAX_KEYSPACE_SEGMENTS).map(quoteIdentifier).join(".");
}

/** Strip the quoting Couchbase applies to a plain index key identifier. */
function unquoteIndexKey(key: string): string {
  return key.startsWith("`") && key.endsWith("`") ? key.slice(1, -1).replaceAll("``", "`") : key;
}

function indexColumns(row: CouchbaseRow): string[] {
  if (!Array.isArray(row.index_key)) return [];
  return row.index_key.filter((key): key is string => typeof key === "string").map(unquoteIndexKey);
}

// ============================================================================
// Couchbase Provider
// ============================================================================

export class CouchbaseProvider extends BaseDatabaseProvider {
  private transport: CouchbaseTransport | null = null;

  /**
   * Whether this provider was opened to send an agent's statements: under an execution profile (`readOnly`) whose
   * acquisition calls `queryReadOnly` (`sendsStatements`). Only then does the open check the user
   * (`verifyCouchbaseAgentProfile` in `agent-boundary.ts`) and does `queryReadOnly` answer. The operations profile
   * sends no statement, so plan mode keeps grounding on a connection whose user is privileged.
   */
  private readonly readOnlyProfile: boolean;

  /** The egress decision the factory built this provider with, handed to the transport `connect()` builds. */
  private readonly egress: ProviderBuildContext["egress"];

  /**
   * `transportDeps` is the test seam of the transport the open builds: the factory passes three arguments, so a real
   * connection always builds its own.
   */
  constructor(
    config: DatabaseConnection,
    options: ProviderOptions = {},
    execution: ProviderBuildContext = {},
    private readonly transportDeps: CouchbaseHttpTransportDeps = {},
  ) {
    super(config, options);
    this.readOnlyProfile = execution.readOnly === true && execution.sendsStatements === true;
    this.egress = execution.egress;
    this.validate();
  }

  // ==========================================================================
  // Provider metadata
  // ==========================================================================

  public override getCapabilities(): ProviderCapabilities {
    return {
      queryLanguage: "sql",
      supportsExplain: true,
      explainFormat: "couchbase-json",
      supportsExternalQueryLimiting: true,
      // Collections are schemaless and CREATE COLLECTION takes no columns, so a
      // column-list modal could only ever emit invalid SQL++ (decision 7), so this
      // provider declares no `createTable`.
      // SQL++ does have `UPDATE <keyspace> SET ... WHERE ...`, but the statement the
      // shared inline row editor builds cannot address a document with it: the
      // collection-open query projects the key as `META(d).id AS __id`
      // (`src/lib/query-generators.ts`), the editor's primary-key heuristic picks
      // `__id` because it ends in `_id`, and the resulting `WHERE __id = '<key>'`
      // filters on a field no document actually has - so it would match nothing and
      // report success. Addressing a document needs `META(d).id` or `USE KEYS`, i.e.
      // per-dialect statement building, which is issue #279.
      supportsInlineRowEdit: false,
      supportsTestDataGeneration: false,
      // `LIMIT n OFFSET m`: SQL++ takes both, and this provider's `prepareQuery`
      // override routes through the same shared limiter to emit them.
      supportsResultPagination: true,
      // The HTTP query service is stateless per request; no session spans two of them.
      supportsTransactions: false,
      // SQL++ has no referential constraint: collections are schemaless, and the
      // columns this provider reports are inferred from a document sample rather than
      // declared. `getSchema()` returns `foreignKeys: []` because none are invented,
      // and this says that none could be found either (#414).
      declaresForeignKeys: false,
      supportsMaintenance: true,
      maintenanceOperations: ["analyze", "reindex", "kill"],
      // All three of `dispatchMaintenance`'s cases go through `requireTarget`, so
      // every whole-bucket control here answered *"The reindex operation requires a
      // target"* rather than running anything (#496). `UPDATE STATISTICS FOR
      // <keyspace>` and `BUILD INDEX ON <keyspace>` both name ONE collection, which
      // the collection rows can supply; there is no "every keyspace in the bucket"
      // form of either statement, so the global cards are withheld instead of
      // synthesised from a keyspace list this provider does not enumerate for
      // maintenance.
      maintenanceOperationSpecs: {
        analyze: { label: "Update Statistics", perEntity: true, global: false },
        reindex: { label: "Build Deferred Indexes", perEntity: true, global: false },
        kill: { label: "Cancel Request", perEntity: false, global: false },
      },
      supportsConnectionString: true,
      defaultPort: 8091,
      containerLevels: COUCHBASE_CONTAINER_LEVELS,
      // A bucket alone is an address as well as a bucket and a scope, so every depth up to the
      // declaration is accepted and a longer path is refused (`acceptedContainerShapes()`, #1147).
      containerPathShapes: "prefixes",
      objectKinds: COUCHBASE_OBJECT_KINDS,
      schemaRefreshPattern: "\\b(CREATE|DROP|ALTER)\\s+(COLLECTION|SCOPE|INDEX)\\b",
    };
  }

  public override getLabels(): ProviderLabels {
    return {
      entityName: "Collection",
      entityNamePlural: "Collections",
      rowName: "document",
      rowNamePlural: "documents",
      selectAction: "Select Documents",
      generateAction: "Generate Query",
      analyzeAction: "Update Statistics",
      vacuumAction: "Compact",
      searchPlaceholder: "Search collections or fields...",
      analyzeGlobalLabel: "Update Statistics",
      analyzeGlobalTitle: "Update Statistics",
      analyzeGlobalDesc:
        "Runs UPDATE STATISTICS on a collection so the cost-based optimizer plans against current distributions. Enterprise Edition only.",
      vacuumGlobalLabel: "Compact",
      vacuumGlobalTitle: "Compact Storage",
      vacuumGlobalDesc: "Couchbase compacts its data files automatically; there is no manual equivalent to run here.",
      // `reindex` here is BUILD INDEX over the deferred GSI indexes of ONE keyspace
      // (`buildDeferredIndexes()`), not a table reindex, so the card's PostgreSQL
      // wording was wrong in every word (#464).
      reindexGlobalLabel: "Build Indexes",
      reindexGlobalTitle: "Build Deferred GSI Indexes",
      reindexGlobalDesc:
        "Runs BUILD INDEX for the deferred global secondary indexes of one collection; it needs a collection, so run it from the collection rather than here.",
      // `getSlowQueries()` reads system:completed_requests, which keeps only requests
      // over the query service's own threshold - a different fact from the PostgreSQL
      // extension the panel used to advertise (#463).
      slowQueriesEmptyState:
        "Query stats come from system:completed_requests, which keeps only requests over the query service's threshold.",
    };
  }

  public override prepareQuery(query: string, options: QueryPrepareOptions = {}): PreparedQuery {
    const { limit = DEFAULT_QUERY_LIMIT, offset = 0, unlimited = false } = options;
    const effectiveLimit = unlimited ? MAX_UNLIMITED_ROWS : limit;
    const limited = applyQueryLimit(query, effectiveLimit, offset, {}, this.type);
    return { query: limited.sql, wasLimited: limited.wasLimited, limit: effectiveLimit, offset };
  }

  // ==========================================================================
  // Validation and lifecycle
  // ==========================================================================

  public override validate(): void {
    super.validate();
    if (!this.config.host && !this.config.connectionString) {
      throw new DatabaseConfigError("Couchbase requires a host or a connection string", this.type);
    }
    if (!this.bucket) {
      throw new DatabaseConfigError(
        'Couchbase requires a bucket (use the URL path or the "database" field)',
        this.type,
      );
    }
  }

  public async connect(): Promise<void> {
    this.validate();
    const transport = new CouchbaseHttpTransport(
      this.transportConfig(),
      this.transportDeps,
      requireEgressDecision(this.egress),
    );

    try {
      // Cheapest proof that the cluster is reachable AND the credentials work:
      // /pools/default needs no RBAC role beyond cluster read.
      await transport.manage<PoolsPayload>(POOLS_PATH);
      // The pools read says nothing about the bucket this connection is scoped to,
      // so the bucket's own path is asked next (see assertBucketExists).
      await this.assertBucketExists(transport);
      // A handle that will send an agent's statements checks its user at the open, so an acquisition the user cannot
      // serve is refused before any statement; every call checks it again.
      if (this.readOnlyProfile) await this.verifyAgentUser(transport, AbortSignal.timeout(AGENT_OPEN_CHECK_TIMEOUT_MS));
    } catch (error) {
      await transport.close();
      const failure = error instanceof ExecutionProfileError ? error : this.describeConnectFailure(error);
      this.setError(failure);
      throw failure;
    }

    this.transport = transport;
    this.setConnected(true);
  }

  /**
   * The configured bucket's absence is a connection to the wrong place: the
   * monitoring reads are scoped to it, so a cluster that answers the pools read but
   * has no such bucket used to save a connection the user did not mean — one that
   * shows the cluster's real buckets in the tree and never says the configured one
   * is wrong (#1411).
   *
   * ONLY a 404 refuses. The bucket read needs permissions a query-only role may not
   * have (403), and the pools read already proved reachability and credentials, so
   * every other failure of this read keeps the behaviour it had before it existed.
   */
  private async assertBucketExists(transport: CouchbaseHttpTransport): Promise<void> {
    try {
      await transport.manage(this.bucketPath());
    } catch (error) {
      if (error instanceof CouchbaseError && error.code === HTTP_NOT_FOUND) {
        throw new DatabaseConfigError(`Bucket "${this.bucket}" does not exist on this Couchbase cluster`, this.type);
      }
    }
  }

  public async disconnect(): Promise<void> {
    if (this.transport) {
      await this.transport.close();
      this.transport = null;
    }
    this.setConnected(false);
  }

  /**
   * The transport takes host and port, so a connection-string-only config has
   * its hostname lifted out. The port is deliberately NOT taken from the URL: a
   * `couchbase://` URL carries the KV port, not the management port this
   * provider talks to, and port discovery handles the rest (decision 3).
   */
  private transportConfig(): DatabaseConnection {
    const host = this.config.host || this.hostFromConnectionString();
    return { ...this.config, ...(host ? { host } : {}), database: this.bucket };
  }

  private hostFromConnectionString(): string | null {
    try {
      return new URL(this.config.connectionString ?? "").hostname || null;
    } catch {
      return null;
    }
  }

  private describeConnectFailure(error: unknown): Error {
    const mapped = this.mapCouchbaseError(error);
    if (mapped instanceof AuthenticationError || mapped instanceof DatabaseConfigError) return mapped;
    return new ConnectionError(
      `Failed to connect to Couchbase: ${mapped.message}`,
      this.type,
      this.config.host,
      this.config.port,
    );
  }

  private requireTransport(): CouchbaseTransport {
    this.ensureConnected();
    // Assigned before setConnected(true) and cleared after setConnected(false),
    // so a connected provider always has one.
    return this.transport!;
  }

  private get bucket(): string {
    if (this.config.database) return this.config.database;
    try {
      const url = new URL(this.config.connectionString ?? "");
      if (url.protocol !== "couchbase:" && url.protocol !== "couchbases:") return "";
      return safeDecodeURIComponent(url.pathname.split("/")[1] ?? "");
    } catch {
      return "";
    }
  }

  // ==========================================================================
  // Query execution
  // ==========================================================================

  public async query(sql: string, params?: unknown[]): Promise<QueryResult> {
    const transport = this.requireTransport();

    return this.trackQuery(async () => {
      const { result, executionTime } = await this.measureExecution(async () => {
        try {
          return await transport.query(sql, { args: params, timeoutMs: this.queryTimeout });
        } catch (error) {
          throw this.mapCouchbaseError(error, sql);
        }
      });
      return this.toQueryResult(result, executionTime);
    });
  }

  /**
   * One agent statement under the read-only profile.
   *
   * The boundary is the user's: one whose only roles are query_select on named scopes of the connection's bucket is
   * refused every write,
   * DDL, GRANT, function call, CURL() and sequence statement by the query service, and the check proves the user is
   * such a user on a server that enforces it (`agent-boundary.ts`). The check runs again before every statement,
   * keeping no verdict between calls, so a role added after one call refuses the next and a role taken away admits it.
   *
   * Only one statement whose first keyword is SELECT or WITH is sent (`couchbaseAgentStatementRefusal`), anything else
   * refused before anything is sent, because such a user may still run UPDATE STATISTICS, BEGIN WORK, PREPARE and the
   * EXECUTE of another user's prepared statement. The statement goes out on a request of its own through the shared
   * node transport, with `readonly: true` as defence in depth only, the budget's timeout on the server, and nothing a
   * previous request set: no arguments, transaction id or prepared name, and the scan consistency and query context
   * written into every request. One deadline, the budget's, bounds the check and the statement together; the server
   * stops the statement at its own timeout, and the client's deadline ends the wait, not the work.
   *
   * Budgets refuse rather than truncate: an answer past twice the byte budget and its envelope is not read further,
   * and a result past the row or the byte budget is refused. Refused outside the profile and for an estimating plan,
   * which the agent does not compose here.
   */
  public async queryReadOnly(
    sql: string,
    budget: ReadOnlyStatementBudget,
    mode: ReadOnlyStatementMode = "execute",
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
      throw new RefusedBeforeSendError("Couchbase composes no estimating plan for the agent", this.type, sql);
    }
    const fenced = couchbaseAgentStatementRefusal(sql);
    if (fenced !== null) throw new RefusedBeforeSendError(fenced, this.type, sql);

    return this.trackQuery(async () => {
      const { result, executionTime } = await this.measureExecution(async () => {
        const signal = AbortSignal.timeout(budget.statementTimeoutMs);
        await this.verifyAgentUser(transport, signal).catch((error: unknown) => {
          if (error instanceof ExecutionProfileError) throw error;
          // The environment's failure, not the statement's: the agent must not offer it to the model as one to repair.
          throw new ConnectionError(
            `The agent read-only execution profile's check of the Couchbase user could not be read: ${this.mapCouchbaseError(error).message}`,
            this.type,
            this.config.host,
            this.config.port,
          );
        });
        const maxResponseBytes = 2 * budget.maxResultBytes + AGENT_ENVELOPE_BYTES;
        return transport
          .agentQuery(sql, { signal, maxResponseBytes, timeoutMs: budget.statementTimeoutMs, readonly: true })
          .catch((error: unknown) => {
            throw this.mapAgentStatementError(error, sql, budget, maxResponseBytes);
          });
      });
      return this.readAgentAnswer(result, executionTime, budget, sql);
    });
  }

  /** The check of the agent user, on the transport the statement goes out on, under `signal`. */
  private verifyAgentUser(transport: CouchbaseTransport, signal: AbortSignal): Promise<void> {
    const bounds = { signal, maxResponseBytes: AGENT_CHECK_MAX_BYTES };
    return verifyCouchbaseAgentProfile(
      {
        whoami: () => transport.whoami(bounds),
        probe: (statement) =>
          transport.agentQuery(statement, { ...bounds, timeoutMs: AGENT_OPEN_CHECK_TIMEOUT_MS, readonly: false }),
      },
      {
        user: this.config.user ?? "",
        bucket: this.bucket,
        // The probe's key carries a fresh suffix each time, so no document anyone wrote can be the one it names.
        nonce: randomBytes(12).toString("hex"),
      },
    );
  }

  /** An agent statement's failure: a budget refusal, a statement the user's role does not allow, or the editor's mapping. */
  private mapAgentStatementError(
    error: unknown,
    sql: string,
    budget: ReadOnlyStatementBudget,
    maxResponseBytes: number,
  ): Error {
    const timedOut =
      (error instanceof TransportError && error.kind === "timeout") ||
      (error instanceof CouchbaseError && error.code === REQUEST_TIMEOUT_CODE);
    if (timedOut) {
      return new TimeBudgetRefusal(
        `${TIME_BUDGET_PREFIX}: no answer within ${budget.statementTimeoutMs}ms`,
        this.type,
        sql,
      );
    }
    if (error instanceof TransportError && error.kind === "too-large") {
      return new ByteBudgetRefusal(
        `${byteBudgetSentence(maxResponseBytes, budget.maxResultBytes)}; the server's answer passed that many bytes and was not read further`,
        this.type,
        sql,
      );
    }
    // A statement the user's role does not allow, such as a read of another bucket, is the statement's to repair.
    if (error instanceof CouchbaseError && error.code === MISSING_CREDENTIALS_CODE) {
      return new QueryError(error.message, this.type, sql);
    }
    return this.mapCouchbaseError(error, sql);
  }

  /** The agent's result, or the shared refusal: held to both budgets, never cut. */
  private readAgentAnswer(
    result: CouchbaseQueryResult,
    executionTime: number,
    budget: ReadOnlyStatementBudget,
    sql: string,
  ): QueryResult {
    if (result.rows.length > budget.maxResultRows) {
      throw new RowBudgetRefusal(rowBudgetSentence(result.rows.length, budget.maxResultRows), this.type, sql);
    }
    const answer = this.toQueryResult(result, executionTime);
    const bytes = measureResultBytes(answer.rows);
    if (bytes > budget.maxResultBytes) {
      throw new ByteBudgetRefusal(byteBudgetSentence(bytes, budget.maxResultBytes), this.type, sql);
    }
    return answer;
  }

  /**
   * The cluster's own execution time is preferred over the round trip because
   * it excludes network latency; a source that reports none falls back to the
   * measured wall clock rather than claiming zero.
   */
  private toQueryResult(result: CouchbaseQueryResult, measuredMs: number): QueryResult {
    const reportedMs = Math.round(result.executionTimeMs);
    const normalized = result.rows.map(normalizeRow);
    // `SELECT *` nests whole documents under the keyspace name and advertises only a
    // wildcard signature (`fieldNames` null), so the columns are the keys the rows carry.
    // Either way an empty key is named, and the rows carrying it keyed under that name.
    const { fields, rows } = uniquelyKeyedRows(result.fieldNames ?? unionFields(normalized), normalized);
    return {
      rows,
      fields,
      // A mutation returns no rows; its row count is what it changed.
      rowCount: rows.length > 0 ? rows.length : result.mutationCount,
      executionTime: reportedMs > 0 ? reportedMs : measuredMs,
      // A statement the cluster completed can still carry advice about itself
      // (#273). The neutral warning is already `{ code, message }`, so nothing is
      // reshaped here. The field stays ABSENT for a clean run rather than
      // becoming an empty array: absence is what tells the UI to render nothing.
      ...(result.warnings.length > 0 ? { warnings: result.warnings } : {}),
    };
  }

  /**
   * Normalized transport failure -> the provider error vocabulary. Everything
   * arrives in one numeric space (SQL++ codes and HTTP codes alike), so this is
   * a single switch rather than message sniffing.
   */
  private mapCouchbaseError(error: unknown, statement?: string): Error {
    if (!(error instanceof CouchbaseError)) return this.mapError(error, statement);

    switch (error.code) {
      case NO_INDEX_CODE:
        return new QueryError(`${error.message} ${this.primaryIndexRemedy(statement)}`, this.type, statement);
      case REQUEST_TIMEOUT_CODE:
        return new TimeoutError(error.message, this.type, this.queryTimeout, statement);
      case MISSING_CREDENTIALS_CODE:
      case HTTP_UNAUTHORIZED:
      case HTTP_FORBIDDEN:
        return new AuthenticationError(error.message, this.type);
      case HTTP_UNAVAILABLE:
        return new ConnectionError(error.message, this.type, this.config.host, this.config.port);
    }

    // Reached only for codes no case matched; a bare `default:` label is not
    // attributable in bun lcov. A retriable failure with no cluster code at all
    // is a network fault, everything else is a statement the cluster rejected.
    if (error.retriable && error.code === 0) {
      return new ConnectionError(error.message, this.type, this.config.host, this.config.port);
    }
    return new QueryError(error.message, this.type, statement);
  }

  /**
   * Decision 6: a keyspace with no usable index is reported with the statement
   * that fixes it, quoted for the exact keyspace the query read from.
   */
  private primaryIndexRemedy(statement: string | undefined): string {
    const keyspace = (statement ? keyspaceInStatement(statement) : null) ?? quoteIdentifier(this.bucket);
    return `Create one first: CREATE PRIMARY INDEX ON ${keyspace}`;
  }

  /** Run an operation whose failures should surface as provider errors. */
  private async guarded<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      throw this.mapCouchbaseError(error);
    }
  }

  // ==========================================================================
  // The object surface (#789)
  // ==========================================================================

  /** One catalog read, with the cluster's own refusal mapped onto a provider error. */
  private async objectRows<T extends CouchbaseRow>(sql: string, args?: unknown[]): Promise<T[]> {
    const transport = this.requireTransport();
    const result = await this.guarded(() => transport.query(sql, { args, timeoutMs: CATALOG_TIMEOUT_MS }));
    return result.rows as T[];
  }

  /**
   * The containers at `parent`: the cluster's buckets, or one bucket's scopes.
   *
   * The top level is every bucket the connected user can see and NOT the one this
   * connection pinned, because SQL++ addresses any bucket by a three-part name and the
   * query service is cluster-wide. Which bucket the session opened reaches the tree as
   * `isSessionDefault` rather than as a filter.
   *
   * `isSessionDefault` is marked at BOTH levels, and standing ruling 5a2 (#789) is why:
   * first paint walks the container chain down to the session default at the DEEPEST
   * declared level, so a two-level engine that marked only its buckets would leave the
   * tree opening a bucket and stopping, with no counts read at all. The scope it marks is
   * `_default`, in the session's own bucket only: an unqualified SQL++ keyspace resolves
   * into `_default`, and `keyspace.ts` already treats that scope as the implicit one for
   * the flat explorer, so the two surfaces agree about which scope a person is in.
   *
   * Below the last declared level the answer is `[]` rather than a refusal, because
   * "nothing nests under a scope" is a true statement about Couchbase and not a caller
   * mistake, and it is answered without a round trip.
   */
  public async listContainers(parent?: readonly string[]): Promise<Container[]> {
    this.ensureConnected();
    const capabilities = this.getCapabilities();
    const parentPath = parent ?? [];
    // `Container.level` is the index into `containerLevels`, so a container listed under a
    // parent of depth d sits at level d. Derived from the parent rather than written twice
    // as a literal 0 and 1.
    const level = parentPath.length;

    if (level === 0) {
      const rows = await this.objectRows<ContainerNameRow>(BUCKETS_SQL);
      return rows
        .map((row) => String(row.bucket_name))
        .map((name) => ({ path: [name], name, level, isSessionDefault: name === this.bucket }))
        .sort((left, right) => comparePaths(left.path, right.path));
    }
    if (level >= containerDepth(capabilities)) return [];

    const bucket = parentCatalog(capabilities, parentPath);
    const rows = await this.objectRows<ContainerNameRow>(SCOPES_SQL, [bucket]);
    return rows
      .map((row) => String(row.scope_name))
      .map((name) => ({
        path: [...parentPath, name],
        name,
        level,
        isSessionDefault: bucket === this.bucket && name === COUCHBASE_DEFAULT_SCOPE,
      }))
      .sort((left, right) => comparePaths(left.path, right.path));
  }

  /**
   * The objects of one kind in one container, already placed and ordered.
   *
   * THE ONE READ. `countObjects` tallies what this returns and `listObjects` returns it
   * unchanged, which is standing ruling 5f (#789) discharged structurally rather than by
   * care: the listing cannot contain anything other than what the count counted, because
   * they are the same array. Four providers in this epic drifted a count statement and a
   * listing statement apart in a WHERE clause; there is no second statement here to drift.
   *
   * A `COUNT(*)` would have been one round trip instead of three, and it is ruled out by
   * measurement rather than by preference: on Server 8.0.2, `SELECT COUNT(*) FROM
   * system:scopes` answers 4 where `SELECT s.name FROM system:scopes` answers 2 rows, so a
   * `system:` keyspace can count rows its own projection never returns. A badge taken that
   * way would be a number the folder can never show.
   */
  private async kindObjects(container: readonly string[], kind: string): Promise<DatabaseObject[]> {
    const capabilities = this.getCapabilities();
    const { bucket } = containerRead(capabilities, container);

    const objects: DatabaseObject[] = [];
    if (kind === COUCHBASE_KIND_FUNCTION) {
      for (const row of await this.objectRows<CouchbaseFunctionRow>(FUNCTIONS_SQL)) {
        const identity = resolveFunctionIdentity(row);
        // A global function carries no bucket and no scope, so it has no container here.
        // The bucket check is what the statement deliberately does not do, so that the
        // exclusion stays one visible rule rather than a server-side predicate.
        if (identity === undefined || identity.bucket !== bucket) continue;
        const keyspace = { bucket, scope: identity.scope, collection: COUCHBASE_DEFAULT_COLLECTION };
        objects.push(listedObject(objectPath(capabilities, keyspace, [identity.name]), identity.name, kind));
      }
    } else {
      const attached = kind === COUCHBASE_KIND_INDEX;
      const sql = attached ? INDEXES_SQL : COLLECTIONS_SQL;
      for (const row of await this.objectRows<CouchbaseObjectRow>(sql, [bucket])) {
        const name = typeof row.object_name === "string" ? row.object_name : undefined;
        // The COLLECTION a row is about: the row's own name for a collection, the
        // keyspace it indexes for an index. One placement rule serves both, because the
        // two projections are aliased onto the same field names.
        const keyspaceName = attached ? (typeof row.collection_id === "string" ? row.collection_id : undefined) : name;
        const keyspace = resolveKeyspaceOf(bucket, row, keyspaceName);
        // A row carrying no name at all addresses nothing, so it cannot be a tree row, and
        // that is the ONLY thing dropped here. A row that names no keyspace is placed in
        // `_default` instead, because dropping it would take it out of the count and the
        // listing together and leave it invisible in the tree.
        // This is not a kind falling out of a classifier: the kind is decided by which
        // catalog the row came from, so there is no vocabulary here to be incomplete.
        if (name === undefined) continue;
        // A COLLECTION is named by the keyspace it resolved to and NOT by the row's own
        // `name`, because the pre-scopes bucket-level row's name is the BUCKET's. Reading
        // the row there would address `_default`.`_default` as a collection called
        // `travel`, which is a keyspace path no statement can reach. An INDEX keeps the
        // row's name, which is the index's own.
        const tail = attached ? [keyspace.collection, name] : [keyspace.collection];
        objects.push(listedObject(objectPath(capabilities, keyspace, tail), tail[tail.length - 1], kind));
      }
    }

    return objects
      .filter((object) => isInsideContainer(object.path, container))
      .sort((left, right) => comparePaths(left.path, right.path));
  }

  /**
   * How many objects of each declared kind one container holds.
   *
   * Three outcomes, and `KindCount` keeps all three apart. A kind the catalogs answered
   * for carries its number. A kind they did not carries `{ count: 0 }`, because every
   * declared kind is seeded before any row is read. A refused read carries the cluster's
   * own sentence for EVERY kind, which is right rather than a shortcut: the three catalogs
   * are read over one connection with one set of credentials, and the refusal a restricted
   * user meets ("User does not have credentials to run queries", error 13014) is one fact
   * about the whole surface rather than a per-catalog privilege.
   */
  public async countObjects(container: readonly string[]): Promise<Record<string, KindCount>> {
    this.ensureConnected();
    const declared = declaredKinds(this.getCapabilities());
    // The container path is checked BEFORE the try, so a caller-built path of the wrong
    // shape raises instead of being reported as the engine refusing a read.
    containerRead(this.getCapabilities(), container);

    try {
      // The record is built by walking the DECLARATION, so every declared kind carries a
      // number whether or not any catalog row mentioned it. That is what a seeded zero
      // buys the other providers in #789, here bought by construction instead.
      //
      // The three reads run in PARALLEL: they are three independent catalogs over one
      // stateless HTTP query service, so nothing sequences them, and a count is the read a
      // person waits on when a folder opens.
      const listings = await Promise.all(declared.map((kind) => this.kindObjects(container, kind.id)));
      return Object.fromEntries(
        declared.map((kind, index) => [kind.id, { count: listings[index].length } as KindCount]),
      );
    } catch (error) {
      // A refused read is never 0. "this scope holds no functions" and "nobody has looked"
      // are different facts, and this is the type that keeps them apart.
      const reason = error instanceof Error ? error.message : String(error);
      return Object.fromEntries(declared.map((kind) => [kind.id, { unavailable: reason } as KindCount]));
    }
  }

  /**
   * The objects of one kind in one container, names only.
   *
   * Two questions, asked in order, and only the DECLARATION answers the first. Deciding
   * "is this kind declared" from whether a statement exists would make the two methods
   * disagree, and would report "declares no object kind" about a kind `objectKinds` does
   * declare.
   */
  public async listObjects(container: readonly string[], kind: string): Promise<DatabaseObject[]> {
    this.ensureConnected();
    if (findKind(this.getCapabilities(), kind) === undefined) {
      throw new QueryError(`Couchbase declares no object kind "${kind}"`, this.type);
    }
    return this.kindObjects(container, kind);
  }

  /**
   * One object's columns and indexes.
   *
   * The KIND decides and nothing here reads the name to work out what it is holding. Only
   * the relation kind has either: a function's parameters and its body are Phase 2's job,
   * and an index describing itself would need a shape no other provider in this epic
   * produces, so both answer three empty arrays rather than a read nobody asked for.
   *
   * A collection's columns are INFERRED from a document sample, the same way `getSchema()`
   * infers them and with the same bound, because Couchbase stores no schema to read. A
   * rejected INFER yields no columns rather than an error: the two common causes, the user
   * lacking SELECT on the collection and the collection being empty (error 7014, "No
   * documents found, unable to infer schema"), are both states the tree should render. The
   * fixture leaves `hotel` and `bookings` empty so that stays measured.
   *
   * `foreignKeys` is ALWAYS empty, the same measurement behind `declaresForeignKeys:
   * false`: SQL++ has no referential constraint at all.
   */
  public async describeObject(path: readonly string[], kind: string): Promise<ObjectDetail> {
    this.ensureConnected();
    const capabilities = this.getCapabilities();
    const spec = findKind(capabilities, kind);
    if (spec === undefined) {
      throw new QueryError(`Couchbase declares no object kind "${kind}"`, this.type);
    }

    checkObjectPath(capabilities, spec, kind, path);
    if (spec.role !== "relation") {
      return { path: [...path], columns: [], indexes: [], foreignKeys: [] };
    }
    const keyspace = relationKeyspace(capabilities, path);

    const transport = this.requireTransport();
    const columns = await this.guarded(() => inferColumns(transport, keyspace));
    const rows = await this.objectRows<CouchbaseObjectRow>(INDEXES_SQL, [keyspace.bucket]);

    return relationDetail(path, keyspace, columns, rows);
  }

  /**
   * Columns and indexes for EVERY object of one kind in one container (#789).
   *
   * WHAT THIS ENGINE CAN AND CANNOT BULK-READ, measured on Server 8.0.2 Community rather
   * than assumed, because the two halves of an `ObjectDetail` do not have the same answer.
   *
   * The INDEXES can, and already did: `INDEXES_SQL` answers one bucket's whole index
   * catalog in one statement, and `describeObject` filters it down to one collection. So
   * the batch reads it ONCE for the folder where a loop over `describeObject` reads the
   * same statement once per object.
   *
   * The COLUMNS cannot, because Couchbase stores no schema: a collection has whatever
   * fields its documents carry, and INFER is the engine's own sampler. Three measurements
   * close the combined forms:
   *
   *   1. `INFER a, b` is error 3000, a syntax error at the comma. INFER takes ONE keyspace.
   *   2. `INFER` against a scope is refused: "Keyspace resolves to default:travel.inventory
   *      - only 2 or 4 parts are valid". There is no folder-level form.
   *   3. INFER IS subquery-able - `SELECT * FROM (INFER ...)` and `WITH x AS (INFER ...)`
   *      both parse - so a UNION over several of them is a real statement. It is still
   *      wrong here: measured, such a statement fails ENTIRELY with error 7014, "No
   *      documents found, unable to infer schema", as soon as ONE of its keyspaces is
   *      empty. An empty collection is an ordinary state, and the fixture keeps two, so a
   *      combined statement would cost a whole folder its columns because one collection
   *      held no documents.
   *
   * So the INFERs are one per described object, at most `INFER_CONCURRENCY` in flight, and
   * bounded by the caller's `limit` BEFORE they are issued. A folder of N collections costs
   * two catalog statements plus N INFERs, against 2N statements for the same objects one at
   * a time. Measured through the provider over a 40-collection scope: 293 ms for one
   * `describeObjects` against 462 ms for the 40 `describeObject` calls it replaces. The
   * gain is real but modest, and that is the honest shape of it: the INFERs dominate and
   * they do not go away, so what the batch removes is 39 whole-bucket index reads.
   *
   * INFER's own `sample_size` is NOT reported as truncation. It bounds the documents a
   * column list is inferred FROM, exactly as it does in the single read and in
   * `getSchema()`, and no object is dropped by it; reporting it in `truncated` would claim
   * the batch left objects out when it left none out.
   *
   * The kinds with no columns are `function` and `index`, which answer `{ details: [] }`
   * with no round trip. That is the same fact `describeObject` states by answering three
   * empty arrays: a function's parameters and an index's keys are not columns.
   */
  public async describeObjects(container: readonly string[], kind: string, limit?: number): Promise<ObjectDetailBatch> {
    this.ensureConnected();
    const capabilities = this.getCapabilities();
    // The four guards, in the reference implementation's order. The DECLARATION first,
    // because an undeclared kind is a fact about the engine while an empty answer is a
    // claim about the data; then the container, through the same reader `listObjects` uses.
    const spec = findKind(capabilities, kind);
    if (spec === undefined) {
      throw new QueryError(`Couchbase declares no object kind "${kind}"`, this.type);
    }
    const { bucket } = containerRead(capabilities, container);
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
      // Not clamped and not ignored: a 0 would answer nothing while reporting a truncation
      // nobody asked for, and a fraction cannot cut a list. Both are caller mistakes.
      throw new QueryError(
        `A Couchbase bulk column read limit must be a positive whole number, received ${limit}`,
        this.type,
      );
    }
    if (spec.role !== "relation") return { details: [] };

    const listed = await this.kindObjects(container, kind);
    const bounded = limit !== undefined && listed.length > limit;
    const chosen = bounded ? listed.slice(0, limit) : listed;

    const transport = this.requireTransport();
    const keyspaces = chosen.map((object) => relationKeyspace(capabilities, object.path));
    // The index catalog is one statement for the whole bucket, so it runs beside the
    // INFERs rather than after them: neither read needs the other's answer.
    const [rows, columns] = await Promise.all([
      this.objectRows<CouchbaseObjectRow>(INDEXES_SQL, [bucket]),
      this.guarded(() => inferColumnsEach(transport, keyspaces)),
    ]);

    const details = chosen.map((object, index) => relationDetail(object.path, keyspaces[index], columns[index], rows));
    // The bound reported here is the CALLER's and there is no other on this engine's bulk
    // read: the catalog statements answer a whole bucket in one round trip each, so the
    // target set is complete before anything is cut, and no cap of this provider's own
    // reaches the answer. INFER's `sample_size` bounds the documents a column list is
    // inferred from, not the objects the batch holds, so it is documented rather than
    // reported here. The sentence itself is shared (#789), so one event reads one way on
    // every engine.
    return bounded ? { details, truncated: { limit, reason: callerBoundTruncationReason(limit) } } : { details };
  }

  /**
   * One object's definition text (#789 Phase 2).
   *
   * ONE kind can answer here and the DECLARATION says which, never the kind id: `function`
   * declares `hasSource` and `collection` and `index` do not. Both absences are facts about
   * the engine rather than gaps. A collection is SCHEMALESS, so there is no definition
   * anybody wrote for one. An index is the interesting one: `system:indexes` publishes the
   * index's name, its keys, its `using` and its state, and NO field carrying the
   * `CREATE INDEX` text, so a Source tab there could only show a statement this product
   * composed out of the keys. That is the same fabrication rule the DuckDB macro is captioned
   * `partial` to avoid, reached from the other side: there the engine publishes a body and
   * the caption says how much of the definition it is, here the engine publishes no body at
   * all and the kind declares nothing.
   *
   * THE READ IS THE CATALOG READ THE LISTING ALREADY MAKES. `FUNCTIONS_SQL` gained
   * `f.definition` beside the `f.identity` it always read, so the source read and the listing
   * cannot come to look at different sets of functions, and the function's identity reaches
   * NO statement: it is matched in code against the rows the listing itself produces, exactly
   * as `kindObjects` places them. There is no bind and no interpolated identifier here, so
   * this engine's source read has no escaper to get wrong.
   *
   * A FUNCTION THE CATALOG DOES NOT HOLD RAISES, and on this engine that covers a case worth
   * naming, because it is not a bug: `system:functions` FILTERS BY PERMISSION rather than
   * refusing. Measured on Server 8.0.2 Community on 2026-09-13, a `bucket_full_access[travel]`
   * user reading the whole catalog is answered the two `travel` functions and NOT the global
   * one, and a `ro_admin` user is answered zero rows with `"status": "success"`. So a caller
   * who may not see a function meets ABSENCE, indistinguishable from a function that was
   * never created, and the raise is the honest answer to both. `docs/providers/couchbase.md`
   * records it.
   *
   * A REFUSED STATEMENT RAISES TOO, through `objectRows`, rather than becoming a refusal
   * part. The read is namespace-wide and says nothing about this object in particular, and
   * `countObjects` already carries the cluster's own sentence for that same read as
   * `{ unavailable }` per kind, which is where a whole-surface refusal belongs. This is
   * declared in the provider doc rather than left to be inferred.
   *
   * The bucket and the scope come from the segments the DECLARATION assigns to the `catalog`
   * and `schema` levels and the name is `path[path.length - 1]`, never `path[0]`, `path[1]`
   * or `path[2]`: standing ruling 5g, pinned in the suite by a declaration that swaps the two
   * levels over and by one that pushes the name to a fourth segment.
   */
  public async readObjectSource(path: readonly string[], kind: string, limit?: number): Promise<ObjectSourceDocument> {
    this.ensureConnected();
    const capabilities = this.getCapabilities();
    const spec = findKind(capabilities, kind);
    if (spec?.hasSource !== true) {
      throw new QueryError(`Couchbase declares no readable source for the kind "${kind}"`, this.type);
    }
    // The Monaco language is READ off the declaration and never defaulted. A `?? "sql"` here
    // is dead against the shipped declaration and silently wrong the moment it fires: a kind
    // that gained `hasSource` without a language would be answered `sql` for something that
    // is not SQL++, and the pane would pick a wrong mode with nothing anywhere saying so.
    const language = spec.sourceLanguage;
    if (language === undefined) {
      throw new QueryError(
        `Couchbase declares source for the kind "${kind}" and no sourceLanguage, so its text has no language to render in`,
        this.type,
      );
    }
    // The same shape check `describeObject` makes, in the same words, so a caller cannot be
    // told two different things about one path.
    checkObjectPath(capabilities, spec, kind, path);
    const address = functionAddress(capabilities, path);

    const rows = await this.objectRows<CouchbaseFunctionRow>(FUNCTIONS_SQL);
    const row = rows.find((candidate) => {
      const identity = resolveFunctionIdentity(candidate);
      return (
        identity !== undefined &&
        identity.bucket === address.bucket &&
        identity.scope === address.scope &&
        identity.name === address.name
      );
    });
    if (row === undefined) {
      throw new QueryError(
        `No Couchbase ${kind} named ${address.name} in ${address.bucket}.${address.scope}`,
        this.type,
      );
    }

    const body = functionBodyText(row);
    if (body === undefined) {
      // OUR sentence and not the cluster's, declared rather than smuggled: the read SUCCEEDED
      // and the row it answered carries no body, so Couchbase said nothing there is anything
      // to carry. `docs/providers/couchbase.md` records it as ours and records that this arm
      // cannot be driven against Community Edition.
      return this.sourceRefusal(
        path,
        kind,
        `The system:functions row Couchbase answered for ${address.name} in ${address.bucket}.${address.scope} ` +
          `carries no inline definition text. Couchbase keeps an external JavaScript function's body in a library ` +
          `on the evaluator endpoint rather than in this catalog, so there is nothing here to show.`,
      );
    }

    const bounded = applySourceBound(body, limit);
    return {
      path: [...path],
      kind,
      parts: [
        {
          id: COUCHBASE_SOURCE_PART_ID,
          label: COUCHBASE_SOURCE_PART_LABEL,
          text: bounded.text,
          language,
          // A BODY and not a statement: no parameter list and no CREATE FUNCTION header.
          form: "partial",
          // The author's own bytes. `definition.expression` beside it is the engine's
          // normalisation, and taking that one would have made this `regenerated`.
          origin: "stored",
          ...(bounded.truncated === undefined ? {} : { truncated: bounded.truncated }),
        },
      ],
    };
  }

  /**
   * One refusal document, built in ONE place (#789).
   *
   * The part is an object LITERAL carrying `unavailable` and nothing else, never spread from
   * a branch that could also carry a `text`. A part holding both keys COMPILES, because
   * TypeScript's excess-property check on a union admits any property declared on any member
   * of it, and it narrows to the refusal arm while carrying a real definition, which would
   * put a refusal sentence over text the engine returned.
   */
  private sourceRefusal(path: readonly string[], kind: string, unavailable: string): ObjectSourceDocument {
    const part: ObjectSourcePart = {
      id: COUCHBASE_SOURCE_PART_ID,
      label: COUCHBASE_SOURCE_PART_LABEL,
      unavailable,
    };
    return { path: [...path], kind, parts: [part] };
  }

  // ==========================================================================
  // Monitoring (decision 9: every source degrades to empty, never throws)
  // ==========================================================================

  public async getOverview(): Promise<DatabaseOverview> {
    const transport = this.requireTransport();

    const [pools, bucketInfo, samples, counts] = await Promise.all([
      degradeTo<PoolsPayload>(() => transport.manage(POOLS_PATH), {}),
      degradeTo<BucketPayload>(() => transport.manage(this.bucketPath()), {}),
      this.bucketSamples(transport),
      degradeTo(() => this.catalogCounts(transport), { tableCount: 0, indexCount: 0 }),
    ]);

    const node = pools.nodes?.[0] ?? {};
    const uptimeMs = (Number.parseInt(node.uptime ?? "", 10) || 0) * 1000;
    const diskUsed = bucketInfo.basicStats?.diskUsed ?? 0;

    return {
      version: node.version ?? "unknown",
      uptime: this.formatDuration(uptimeMs),
      startTime: new Date(Date.now() - uptimeMs),
      activeConnections: lastSample(samples, "curr_connections") ?? 0,
      maxConnections: KV_DEFAULT_MAX_CONNECTIONS,
      databaseSize: formatBytes(diskUsed),
      databaseSizeBytes: diskUsed,
      tableCount: counts.tableCount,
      indexCount: counts.indexCount,
    };
  }

  /**
   * Only the readings the cluster actually published.
   *
   * Every field here is optional in `PerformanceMetrics` because "not measured"
   * and "measured as zero" are different facts. This method used to erase that
   * difference three times over: a `null` miss rate became a `cacheHitRatio` of
   * 0, an absent `cmd_get`/`cmd_set` pair became 0 operations per second, and an
   * unreadable `basicStats` became 0% quota used. The cache one is the worst of
   * the three - `DEFAULT_THRESHOLDS` rates the ratio `direction: "below"` with
   * `critical: 80`, so a bucket whose statistics the connected user may not read
   * showed a red critical cache fault that nothing in the cluster reported. A
   * missing panel is honest; a populated wrong one is not (#424).
   *
   * The absences are ordinary here rather than exotic: `degradeTo` turns an RBAC
   * denial on `/pools/default/buckets/<bucket>/stats` into an empty sample set
   * (`docs/providers/couchbase.md` §3.9), and a bucket that is not a Couchbase
   * bucket publishes no `ep_*` series at all.
   *
   * A measured 0 is kept in every case: a cold cache with no misses really is at
   * 100%, an idle bucket really is doing 0 operations, and an empty bucket really
   * is using none of its quota.
   */
  public async getPerformanceMetrics(): Promise<PerformanceMetrics> {
    const transport = this.requireTransport();

    const [bucketInfo, samples] = await Promise.all([
      degradeTo<BucketPayload>(() => transport.manage(this.bucketPath()), {}),
      this.bucketSamples(transport),
    ]);

    // The KV engine reports a miss rate as a percentage, so the hit ratio is its
    // complement; clamped because the series is a moving average and can overshoot.
    const missRate = lastSample(samples, "ep_cache_miss_rate");
    // Sampled per-second counters. Either half may be absent on its own, so the
    // sum exists when at least one was published - and not otherwise.
    const gets = lastSample(samples, "cmd_get");
    const sets = lastSample(samples, "cmd_set");
    const operations = gets === null && sets === null ? null : (gets ?? 0) + (sets ?? 0);
    const quotaUsed = bucketInfo.basicStats?.quotaPercentUsed;

    return {
      ...(missRate === null ? {} : { cacheHitRatio: round2(Math.max(0, Math.min(100, 100 - missRate))) }),
      ...(operations === null ? {} : { queriesPerSecond: round2(operations) }),
      ...(typeof quotaUsed === "number" ? { bufferPoolUsage: round2(quotaUsed) } : {}),
    };
  }

  public async getSlowQueries(options: { limit?: number } = {}): Promise<SlowQueryStats[]> {
    const rows = await this.monitoringRows(SLOW_QUERY_SQL, options.limit ?? 10);

    return rows.map((row) => {
      const elapsedMs = nanosecondsToMs(row.elapsed_ns);
      return {
        queryId: asString(row.request_id),
        query: asString(row.statement),
        // system:completed_requests records individual requests, not aggregates.
        calls: 1,
        totalTime: elapsedMs,
        avgTime: elapsedMs,
        rows: asNumber(row.result_count),
      };
    });
  }

  public async getActiveSessions(options: { limit?: number } = {}): Promise<ActiveSessionDetails[]> {
    const rows = await this.monitoringRows(ACTIVE_REQUEST_SQL, options.limit ?? 50);

    return rows.map((row) => {
      const durationMs = nanosecondsToMs(row.elapsed_ns);
      return {
        pid: asString(row.request_id),
        user: asString(row.users, "unknown"),
        database: this.bucket,
        clientAddr: asString(row.remote_addr),
        state: asString(row.state, "unknown"),
        query: asString(row.statement),
        duration: this.formatDuration(durationMs),
        durationMs,
      };
    });
  }

  /**
   * Bucket-level only: per-collection item counts need a COUNT(*) per
   * collection, which is not cheap enough to run on a monitoring poll.
   */
  public async getTableStats(): Promise<TableStats[]> {
    const transport = this.requireTransport();
    const bucketInfo = await degradeTo<BucketPayload>(() => transport.manage(this.bucketPath()), {});
    const stats = bucketInfo.basicStats;
    if (!stats) return [];

    const diskUsed = stats.diskUsed ?? 0;

    return [
      {
        schemaName: this.bucket,
        tableName: this.bucket,
        rowCount: stats.itemCount ?? 0,
        // Both size fields carry `basicStats.diskUsed`, the on-disk measure `getOverview()`
        // publishes as `databaseSizeBytes` and the Storage tab divides every share by.
        // `basicStats.dataUsed` is a different measure, and putting it in `tableSizeBytes`
        // made one bucket read two sizes at once: the Tables tab prints this row's
        // `tableSize`, while the Storage tab divides its `totalSize` by the overview's
        // database size (measured on Couchbase 8.0.2 CE: 1.57 MB against 16.86 MB, "100% of
        // DB"). A bucket is one keyspace, so its own bytes are the whole total.
        tableSize: formatBytes(diskUsed),
        tableSizeBytes: diskUsed,
        totalSize: formatBytes(diskUsed),
        totalSizeBytes: diskUsed,
      },
    ];
  }

  public async getIndexStats(): Promise<IndexStats[]> {
    const transport = this.requireTransport();

    const [rows, samples] = await Promise.all([
      degradeTo(
        async () =>
          (await transport.query(INDEX_STATS_SQL, { args: [this.bucket], timeoutMs: CATALOG_TIMEOUT_MS })).rows,
        [] as CouchbaseRow[],
      ),
      // Per-index runtime statistics live under the index service's own bucket.
      // Modern servers no longer publish them there, which is exactly why a
      // missing series must not fail the listing - but it must not become a
      // reading either (see the size handling below).
      degradeTo<BucketStatsPayload>(
        () => transport.manage(`/pools/default/buckets/@index-${encodeURIComponent(this.bucket)}/stats`),
        {},
      ),
    ]);

    const indexSamples = samples.op?.samples ?? {};

    return rows.map((row) => {
      const name = asString(row.index_name, "unknown");
      const isPrimary = row.is_primary === true;
      // Absent, not zero: an index the service publishes no `data_size` for has an
      // unknown size, and "0 B" read as an empty index - which the Storage tab then
      // summed into its index total. `IndexStats.indexSizeBytes` is optional for
      // exactly this, and `indexSize` carries the absence as the repo's "N/A".
      const sizeBytes = lastSample(indexSamples, `index/${name}/data_size`);

      return {
        schemaName: asString(row.scope_name, "_default"),
        tableName: asString(row.collection_name, "unknown"),
        indexName: name,
        indexType: asString(row.index_type, "gsi"),
        columns: indexColumns(row),
        // No secondary index enforces uniqueness; only the document key is unique.
        isUnique: isPrimary,
        isPrimary,
        // "N/A" is the word every provider in this repo uses for a size it cannot
        // read (sqlite.ts, mysql.ts), so no new spelling is introduced here.
        indexSize: sizeBytes === null ? "N/A" : formatBytes(sizeBytes),
        ...(sizeBytes === null ? {} : { indexSizeBytes: sizeBytes }),
        scans: lastSample(indexSamples, `index/${name}/num_requests`) ?? 0,
      };
    });
  }

  public async getStorageStats(): Promise<StorageStats[]> {
    const transport = this.requireTransport();
    const bucketInfo = await degradeTo<BucketPayload>(() => transport.manage(this.bucketPath()), {});
    const stats = bucketInfo.basicStats;
    if (!stats) return [];

    const diskUsed = stats.diskUsed ?? 0;
    const quota = bucketInfo.quota?.ram ?? 0;

    return [
      { name: "Data", location: this.bucket, size: formatBytes(diskUsed), sizeBytes: diskUsed },
      {
        name: "RAM Quota",
        size: formatBytes(quota),
        sizeBytes: quota,
        usagePercent: round2(stats.quotaPercentUsed ?? 0),
      },
    ];
  }

  public async getHealth(): Promise<HealthInfo> {
    const [overview, performance, slowQueries, sessions] = await Promise.all([
      this.getOverview(),
      this.getPerformanceMetrics(),
      this.getSlowQueries({ limit: 5 }),
      this.getActiveSessions({ limit: 10 }),
    ]);

    const slow: SlowQuery[] = slowQueries.map((entry) => ({
      query: entry.query,
      calls: entry.calls,
      avgTime: `${Math.round(entry.avgTime)}ms`,
    }));

    const active: ActiveSession[] = sessions.map((session) => ({
      pid: session.pid,
      user: session.user,
      database: session.database,
      state: session.state,
      query: session.query,
      duration: session.duration,
    }));

    return {
      // Both DatabaseOverview.activeConnections and HealthInfo.activeConnections
      // are optional; this provider's overview never omits it, so the value just
      // passes through unchanged.
      activeConnections: overview.activeConnections,
      databaseSize: overview.databaseSize,
      cacheHitRatio: formatCacheHitRatio(performance.cacheHitRatio),
      slowQueries: slow,
      activeSessions: active,
    };
  }

  private bucketPath(): string {
    return `/pools/default/buckets/${encodeURIComponent(this.bucket)}`;
  }

  private async bucketSamples(transport: CouchbaseTransport): Promise<SampleSet> {
    const stats = await degradeTo<BucketStatsPayload>(() => transport.manage(`${this.bucketPath()}/stats`), {});
    return stats.op?.samples ?? {};
  }

  private async catalogCounts(transport: CouchbaseTransport): Promise<CatalogCounts> {
    const [keyspaces, indexes] = await Promise.all([
      transport.query(KEYSPACE_COUNT_SQL, { args: [this.bucket], timeoutMs: CATALOG_TIMEOUT_MS }),
      transport.query(INDEX_COUNT_SQL, { args: [this.bucket], timeoutMs: CATALOG_TIMEOUT_MS }),
    ]);

    return {
      tableCount: asNumber(keyspaces.rows[0]?.total),
      indexCount: asNumber(indexes.rows[0]?.total),
    };
  }

  /**
   * One monitoring keyspace read. These need the "Query System Catalog" role,
   * so a denial is ordinary and yields no rows rather than an error.
   */
  private monitoringRows(statement: string, limit: number): Promise<CouchbaseRow[]> {
    const transport = this.requireTransport();
    return degradeTo(
      async () => (await transport.query(statement, { args: [limit], timeoutMs: MONITORING_TIMEOUT_MS })).rows,
      [] as CouchbaseRow[],
    );
  }

  // ==========================================================================
  // Maintenance
  // ==========================================================================

  public async runMaintenance(type: MaintenanceType, target?: string, container?: string): Promise<MaintenanceResult> {
    const transport = this.requireTransport();
    const { result, executionTime } = await this.measureExecution(() =>
      this.guarded(() => this.dispatchMaintenance(transport, type, target, container)),
    );
    return { ...result, executionTime };
  }

  private dispatchMaintenance(
    transport: CouchbaseTransport,
    type: MaintenanceType,
    target?: string,
    container?: string,
  ): Promise<Omit<MaintenanceResult, "executionTime">> {
    switch (type) {
      case "analyze":
        return this.updateStatistics(transport, this.requireTarget(type, target), container);
      case "reindex":
        return this.buildDeferredIndexes(transport, this.requireTarget(type, target), container);
      case "kill":
        return this.cancelRequest(transport, this.requireTarget(type, target));
    }

    // Reached only for the operations Couchbase has no equivalent for; they are
    // absent from maintenanceOperations, so the UI never offers them.
    throw new QueryError(
      `Unsupported maintenance operation for Couchbase: ${type}. Supported: analyze, reindex, kill`,
      this.type,
    );
  }

  private requireTarget(type: MaintenanceType, target?: string): string {
    if (!target) {
      throw new QueryError(`The "${type}" operation requires a target`, this.type);
    }
    return target;
  }

  private async updateStatistics(
    transport: CouchbaseTransport,
    target: string,
    container?: string,
  ): Promise<Omit<MaintenanceResult, "executionTime">> {
    const keyspace = keyspacePath(this.maintenanceKeyspace(target, container));

    try {
      await transport.query(`UPDATE STATISTICS FOR ${keyspace} INDEX ALL`, { timeoutMs: this.queryTimeout });
      // The KEYSPACE, not the bare target. The statement addresses three segments, and a reply
      // naming only the target reported `Updated statistics for travel` - the bucket - after
      // touching its default collection alone, which is a different thing from what an operator
      // would read (#1091 review). The path is the same value the statement carried, spelled by
      // the same helper, so the two cannot describe different keyspaces.
      return { success: true, message: `Updated statistics for ${keyspace}` };
    } catch (error) {
      // UPDATE STATISTICS is Enterprise-only; a Community Edition cluster
      // answers "'Update Statistics' is an enterprise level feature." That
      // sentence is the whole explanation the user needs, so it is passed
      // through verbatim rather than swallowed or reworded.
      return { success: false, message: messageOf(error) };
    }
  }

  /**
   * The keyspace a maintenance call addresses, container and all.
   *
   * A container is the row's `schemaName`. For this provider every Tables row is the
   * bucket-level one: `getTableStats()` reports the bucket under BOTH `schemaName` and
   * `tableName`, and that row means the bucket's DEFAULT collection - the placement
   * `resolveKeyspaceOf()` gives every bucket-level catalog row (`objects.ts`). Reading that
   * bucket back as a scope built `travel`.`travel`.`travel`, which is no keyspace at all
   * (#1091 review). A container that is any other name is the scope the collection sits in,
   * so it is used as one rather than parsed out of a display name: the row already knows
   * where it lives, and `keyspaceFromDisplayName` cannot tell a scope name from a collection
   * name that contains a dot (#772). Without a container the display-name reading stands.
   */
  private maintenanceKeyspace(target: string, container?: string): Keyspace {
    if (container === this.bucket) {
      return {
        bucket: this.bucket,
        scope: COUCHBASE_DEFAULT_SCOPE,
        collection: target === this.bucket ? COUCHBASE_DEFAULT_COLLECTION : target,
      };
    }
    if (container) {
      return { bucket: this.bucket, scope: container, collection: target };
    }
    return keyspaceFromDisplayName(this.bucket, target);
  }

  private async buildDeferredIndexes(
    transport: CouchbaseTransport,
    target: string,
    container?: string,
  ): Promise<Omit<MaintenanceResult, "executionTime">> {
    const keyspace = this.maintenanceKeyspace(target, container);
    const deferred = await transport.query(DEFERRED_INDEX_SQL, {
      args: [keyspace.bucket, keyspace.scope, keyspace.collection],
      timeoutMs: CATALOG_TIMEOUT_MS,
    });

    const names = deferred.rows
      .map((row) => row.index_name)
      .filter((name): name is string => typeof name === "string")
      .map(quoteIdentifier);

    if (names.length === 0) {
      return { success: true, message: `No deferred indexes on ${target}` };
    }

    await transport.query(`BUILD INDEX ON ${keyspacePath(keyspace)}(${names.join(", ")})`, {
      timeoutMs: this.queryTimeout,
    });
    return { success: true, message: `Building ${names.length} deferred index(es) on ${target}` };
  }

  private async cancelRequest(
    transport: CouchbaseTransport,
    target: string,
  ): Promise<Omit<MaintenanceResult, "executionTime">> {
    await transport.query("DELETE FROM system:active_requests WHERE requestId = $1", {
      args: [target],
      timeoutMs: MONITORING_TIMEOUT_MS,
    });
    return { success: true, message: `Cancelled request ${target}` };
  }
}

/**
 * The `couchbase` provider build, which the legacy adapter's open loads through the generated legacy provider index and
 * calls with the connection's copy, the options, the build context and core's host: it constructs a
 * `CouchbaseProvider`, unconnected.
 */
export const COUCHBASE_LEGACY_PROVIDER: LegacyProviderBuild = (connection, options, context) =>
  new CouchbaseProvider(connection, options, context);
