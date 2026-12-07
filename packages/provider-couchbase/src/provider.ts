/**
 * Couchbase's provider calls (issue #262)
 *
 * SQL++ over the documented REST surfaces, with no native dependency: every
 * statement and every management read goes through the CouchbaseTransport seam
 * (decision 2), so this file never mentions the wire envelope and a future SDK
 * adapter would not touch it.
 *
 * Four behaviours are worth knowing before reading the code:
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
 * - Agent statements (a read-only execute) run only on a session opened under the agent read-only profile, for a user
 *   whose only roles are query_select on named scopes of the connection's bucket, checked before every statement
 *   (`agent-boundary.ts`).
 *
 * EVERY REQUEST GOES THROUGH THE CALL'S EGRESS SERVICE: the transport the open builds resolves each host it dials
 * through the lookup the open's `ctx.socketEgress` answers, and an open with no service dials nothing. Every request
 * carries the call's signal, which ends the wait at the call's deadline or its cancel; a statement's server-side
 * `timeout` is the time the call has left.
 */

import { randomBytes } from "node:crypto";
import {
  type ActiveSession,
  type ActiveSessionDetails,
  type CallContext,
  type Container,
  type DatabaseObject,
  type DatabaseOverview,
  type ExecuteAnswer,
  type ExecuteRequest,
  type HealthInfo,
  type IndexStats,
  type KindCount,
  type MaintenanceRunAnswer,
  type MaintenanceRunRequest,
  type MonitoringPanelAnswer,
  type MonitoringPanelRequest,
  type ObjectDetail,
  type ObjectDetailBatch,
  type ObjectSourceDocument,
  type ObjectSourcePart,
  type OpenAnswer,
  type OpenContext,
  type PerformanceMetrics,
  type ProviderImpl,
  type ReadOnlyExecute,
  type SlowQuery,
  type SlowQueryStats,
  type SourceRequest,
  type StorageStats,
  sparseRowsSource,
  type TableStats,
  type TreeAnswer,
  type TreeRequest,
} from "@libredb/provider-sdk/calls";
import type { ComposedObjectKind, ComposedObjectModel } from "@libredb/provider-sdk/manifest";
import { comparePaths } from "@libredb/provider-sdk/objects";
import { unionFields, uniquelyKeyedRows } from "@libredb/provider-sdk/rows";
import { formatBytes } from "@libredb/provider-sdk/values";
import { couchbaseAgentStatementRefusal, verifyCouchbaseAgentProfile } from "./agent-boundary";
import { agentBodyCap, agentBudgetFailure, assertByteBudget, assertRowBudget } from "./agent-read";
import { resolveConnection } from "./connection";
import {
  CouchbaseAuthenticationError,
  CouchbaseConfigError,
  CouchbaseConnectionError,
  CouchbaseProfileError,
  CouchbaseProviderError,
  CouchbaseQueryError,
  CouchbaseRefusedBeforeSendError,
  toThrown,
} from "./errors";
import { CATALOG_TIMEOUT_MS, inferColumns, inferColumnsEach, unquoteIndexKey } from "./introspect";
import { COUCHBASE_DEFAULT_SCOPE, keyspaceFromDisplayName, keyspacePath, quoteIdentifier } from "./keyspace";
import {
  BUCKETS_SQL,
  COLLECTIONS_SQL,
  COUCHBASE_DEFAULT_COLLECTION,
  COUCHBASE_KIND_FUNCTION,
  COUCHBASE_KIND_INDEX,
  COUCHBASE_OBJECT_MODEL,
  COUCHBASE_SOURCE_PART_ID,
  COUCHBASE_SOURCE_PART_LABEL,
  type ContainerNameRow,
  type CouchbaseFunctionRow,
  type CouchbaseObjectRow,
  checkObjectPath,
  containerRead,
  FUNCTIONS_SQL,
  functionAddress,
  functionBodyText,
  INDEXES_SQL,
  isInsideContainer,
  listedObject,
  objectPath,
  parentCatalog,
  relationDetail,
  relationKeyspace,
  resolveFunctionIdentity,
  resolveKeyspaceOf,
  SCOPES_SQL,
} from "./objects";
import {
  CouchbaseError,
  type CouchbaseQueryResult,
  type CouchbaseRow,
  type CouchbaseTransport,
  type Keyspace,
  type OpenCouchbaseTransport,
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

/** SQL++ codes this provider translates into a specific error kind. */
const NO_INDEX_CODE = 4000;
const REQUEST_TIMEOUT_CODE = 1080;
const MISSING_CREDENTIALS_CODE = 13014;

/** The most bytes an answer of the agent check may hold: a role listing or a refusal. */
const AGENT_CHECK_MAX_BYTES = 65536;

/** The deadline of the check at the open of a session that is sent statements. */
const AGENT_OPEN_CHECK_TIMEOUT_MS = 15000;

/** HTTP codes the transport normalizes into the same numeric space. */
const HTTP_UNAUTHORIZED = 401;
const HTTP_FORBIDDEN = 403;
const HTTP_NOT_FOUND = 404;
const HTTP_UNAVAILABLE = 503;

/** How many slow queries and sessions a health answer names. */
const HEALTH_SLOW_QUERY_LIMIT = 5;
const HEALTH_SESSION_LIMIT = 10;

/**
 * What an unavailable cache hit ratio is called on screen: Studio's word for a ratio a provider cannot read, copied
 * here as a package imports nothing of Studio.
 */
const CACHE_HIT_RATIO_UNAVAILABLE = "N/A";

/** The refusal of an open handed no egress service: no request is sent without the lookup Studio's rule answers. */
export const COUCHBASE_NO_EGRESS_SERVICE =
  "This connection was handed no egress service, so the Couchbase cluster is not dialled: Studio's host hands one on every call.";

/** The refusal of positional parameters: the manifest honours none, so Studio sends none. */
const POSITIONAL_PARAMETERS = "Couchbase's console takes no bound parameters, so positional parameters cannot be sent";

/** The refusal of a read-only execute on a session the open did not prove read-only. */
const READ_ONLY_PROFILE_REQUIRED = "Read-only execution requires a provider opened under the agent read-only profile";

/** The refusal of the estimating plan mode: the agent composes no estimating plan for Couchbase. */
const NO_ESTIMATING_PLAN = "Couchbase composes no estimating plan for the agent";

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
// The session
// ============================================================================

/** One open session. */
export interface CouchbaseSession {
  readonly transport: CouchbaseTransport;
  /**
   * Opened under the read-only policy to be sent statements (`policy.readOnly` and `policy.sendsStatements`): only
   * then did the open check the user (`verifyCouchbaseAgentProfile` in `agent-boundary.ts`), and only then does a
   * read-only execute answer. A read-only session sent no statement (the metadata session an agent's grounding reads)
   * opens unchecked, so plan mode keeps grounding on a connection whose user is privileged.
   */
  readonly readOnlyProfile: boolean;
  /** The bucket the connection pins, never empty. */
  readonly bucket: string;
  /** The user the connection signs in as, the empty text where it names none. */
  readonly user: string;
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
 * A duration as the panels show it: milliseconds under a second, then seconds, minutes and hours to two places. A copy
 * of Studio's own formatter, which a package imports nothing of Studio to reach.
 */
function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(2)}s`;
  if (ms < 3600000) return `${(ms / 60000).toFixed(2)}m`;
  return `${(ms / 3600000).toFixed(2)}h`;
}

/**
 * One decimal place for a measured ratio, `CACHE_HIT_RATIO_UNAVAILABLE` when there is nothing to report: a copy of
 * Studio's own formatter. A measured `0` formats as "0.0": it is a number the engine actually produced.
 */
function formatCacheHitRatio(ratio: number | undefined): string {
  return ratio === undefined ? CACHE_HIT_RATIO_UNAVAILABLE : ratio.toFixed(1);
}

/** The time the call has left, in whole milliseconds, and never under one: a statement's server-side timeout. */
function timeLeftMs(ctx: CallContext): number {
  return Math.max(1, Math.round(ctx.deadline - Date.now()));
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
function normalizeRow(row: unknown): CouchbaseRow {
  if (typeof row === "object" && row !== null && !Array.isArray(row)) return row as CouchbaseRow;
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

function indexColumns(row: CouchbaseRow): string[] {
  if (!Array.isArray(row.index_key)) return [];
  return row.index_key.filter((key): key is string => typeof key === "string").map(unquoteIndexKey);
}

/** The bucket's management path. */
function bucketPath(bucket: string): string {
  return `/pools/default/buckets/${encodeURIComponent(bucket)}`;
}

// ============================================================================
// Error mapping
// ============================================================================

/**
 * Decision 6: a keyspace with no usable index is reported with the statement
 * that fixes it, quoted for the exact keyspace the query read from.
 */
function primaryIndexRemedy(bucket: string, statement: string | undefined): string {
  const keyspace = (statement ? keyspaceInStatement(statement) : null) ?? quoteIdentifier(bucket);
  return `Create one first: CREATE PRIMARY INDEX ON ${keyspace}`;
}

/**
 * Normalized transport failure -> the provider error vocabulary. Everything
 * arrives in one numeric space (SQL++ codes and HTTP codes alike), so this is
 * a single switch rather than message sniffing. A request that got no answer
 * carries the SDK's failure kind instead: a deadline is a timeout, a cancel a
 * cancellation, a refused redirect a connection failure. Anything that is not
 * the seam's failure passes as it is: the package's own error, the egress
 * service's refusal, or a defect.
 */
function mapCouchbaseError(error: unknown, bucket: string, statement?: string): unknown {
  if (!(error instanceof CouchbaseError)) return error;

  switch (error.code) {
    case NO_INDEX_CODE:
      return new CouchbaseQueryError(`${error.message} ${primaryIndexRemedy(bucket, statement)}`);
    case REQUEST_TIMEOUT_CODE:
      return new CouchbaseProviderError(error.message, "timeout");
    case MISSING_CREDENTIALS_CODE:
    case HTTP_UNAUTHORIZED:
    case HTTP_FORBIDDEN:
      return new CouchbaseAuthenticationError(error.message);
    case HTTP_UNAVAILABLE:
      return new CouchbaseConnectionError(error.message);
  }

  if (error.failure === "timeout") return new CouchbaseProviderError(error.message, "timeout");
  if (error.failure === "aborted") return new CouchbaseProviderError(error.message, "cancelled");
  if (error.failure === "redirect") return new CouchbaseConnectionError(error.message);
  // Reached only for codes no case matched. A retriable failure with no cluster
  // code at all is a network fault, everything else is a statement the cluster
  // rejected.
  if (error.retriable && error.code === 0) return new CouchbaseConnectionError(error.message);
  return new CouchbaseQueryError(error.message);
}

/**
 * A failure of the open: a credential, configuration or profile refusal as itself, and every other one of ours a
 * connection failure naming the cluster's own words.
 */
function describeConnectFailure(error: unknown, bucket: string): unknown {
  const mapped = mapCouchbaseError(error, bucket);
  if (!(mapped instanceof CouchbaseProviderError)) return mapped;
  if (
    mapped instanceof CouchbaseAuthenticationError ||
    mapped instanceof CouchbaseConfigError ||
    mapped instanceof CouchbaseProfileError
  ) {
    return mapped;
  }
  return new CouchbaseConnectionError(`Failed to connect to Couchbase: ${mapped.message}`);
}

// ============================================================================
// Open and close
// ============================================================================

/**
 * The configured bucket's absence is a connection to the wrong place: the
 * monitoring reads are scoped to it, so a cluster that answers the pools read but
 * has no such bucket used to save a connection the user did not mean - one that
 * shows the cluster's real buckets in the tree and never says the configured one
 * is wrong (#1411).
 *
 * ONLY a 404 refuses. The bucket read needs permissions a query-only role may not
 * have (403), and the pools read already proved reachability and credentials, so
 * every other failure of this read keeps the behaviour it had before it existed.
 */
async function assertBucketExists(transport: CouchbaseTransport, bucket: string, signal: AbortSignal): Promise<void> {
  try {
    await transport.manage(bucketPath(bucket), { signal });
  } catch (error) {
    if (error instanceof CouchbaseError && error.code === HTTP_NOT_FOUND) {
      throw new CouchbaseConfigError(`Bucket "${bucket}" does not exist on this Couchbase cluster`);
    }
  }
}

/** The check of the agent user, on the transport the statement goes out on, under `signal`. */
function verifyAgentUser(
  transport: CouchbaseTransport,
  target: { readonly user: string; readonly bucket: string },
  signal: AbortSignal,
): Promise<void> {
  const bounds = { signal, maxResponseBytes: AGENT_CHECK_MAX_BYTES };
  return verifyCouchbaseAgentProfile(
    {
      whoami: () => transport.whoami(bounds),
      probe: (statement) =>
        transport.agentQuery(statement, { ...bounds, timeoutMs: AGENT_OPEN_CHECK_TIMEOUT_MS, readonly: false }),
    },
    {
      user: target.user,
      bucket: target.bucket,
      // The probe's key carries a fresh suffix each time, so no document anyone wrote can be the one it names.
      nonce: randomBytes(12).toString("hex"),
    },
  );
}

/**
 * Opens one session over the transport `openTransport` builds: the connection resolved, the cluster proven with the
 * pools read, which needs no RBAC role beyond cluster read and so proves reachability and the credentials together,
 * the bucket's own path asked next, and, for a session that will be sent an agent's statements, the user checked
 * (`verifyCouchbaseAgentProfile`), so an acquisition the user cannot serve is refused before any statement; every
 * read-only execute checks it again.
 */
async function openSession(
  openTransport: OpenCouchbaseTransport,
  ctx: OpenContext,
): Promise<OpenAnswer<CouchbaseSession>> {
  try {
    const resolved = resolveConnection(ctx);
    const egress = ctx.socketEgress;
    if (egress === undefined) throw new CouchbaseConfigError(COUCHBASE_NO_EGRESS_SERVICE);
    const readOnlyProfile = ctx.policy.readOnly && ctx.policy.sendsStatements;
    const transport = openTransport(
      {
        ...(resolved.host === undefined ? {} : { host: resolved.host }),
        ...(resolved.port === undefined ? {} : { port: resolved.port }),
        ...(resolved.user === undefined ? {} : { user: resolved.user }),
        ...(resolved.password === undefined ? {} : { password: resolved.password }),
        bucket: resolved.bucket,
        ...(ctx.tls === undefined ? {} : { tls: ctx.tls }),
      },
      (host) => egress.lookup(host),
    );
    const session: CouchbaseSession = {
      transport,
      readOnlyProfile,
      bucket: resolved.bucket,
      user: resolved.user ?? "",
    };
    try {
      await transport.manage<PoolsPayload>(POOLS_PATH, { signal: ctx.signal });
      await assertBucketExists(transport, resolved.bucket, ctx.signal);
      if (readOnlyProfile) {
        await verifyAgentUser(
          transport,
          session,
          AbortSignal.any([ctx.signal, AbortSignal.timeout(AGENT_OPEN_CHECK_TIMEOUT_MS)]),
        );
      }
    } catch (error) {
      await transport.close();
      throw describeConnectFailure(error, resolved.bucket);
    }
    return { handle: session };
  } catch (error) {
    throw toThrown(error);
  }
}

/** Releases the session's transport: each statement is its own request, so no server-side session is held. */
async function closeSession(session: CouchbaseSession): Promise<void> {
  await session.transport.close();
}

// ============================================================================
// Query execution
// ============================================================================

/**
 * A statement's result as console execute answers it: one result set whose rows are the documents, sparse, so a field
 * one document lacks is absent from its row rather than a null nobody stored; its columns the signature's names, or the
 * keys the rows carry where the projection is a wildcard (`SELECT *` nests whole documents under the keyspace name and
 * advertises only a wildcard signature, `fieldNames` null), an empty key named either way; its count the rows it
 * returned or, for a mutation that returned none, what it changed; and the cluster's own execution time where it
 * reported one, which excludes network latency, the measured wall clock otherwise rather than a claimed zero.
 */
function shapeRows(result: CouchbaseQueryResult): { fields: string[]; rows: Record<string, unknown>[] } {
  const normalized = result.rows.map(normalizeRow);
  return uniquelyKeyedRows(result.fieldNames ?? unionFields(normalized), normalized);
}

function executeAnswer(
  result: CouchbaseQueryResult,
  shaped: { fields: string[]; rows: Record<string, unknown>[] },
  measuredMs: number,
): ExecuteAnswer {
  const { fields, rows } = shaped;
  const reportedMs = Math.round(result.executionTimeMs);
  const positional = rows.map((row) => fields.map((name) => (Object.hasOwn(row, name) ? row[name] : undefined)));
  return {
    results: [
      sparseRowsSource(
        fields.map((name) => ({ name })),
        positional,
        rows.length > 0 ? rows.length : result.mutationCount,
      ),
    ],
    // A statement the cluster completed can still carry advice about itself (#273): the neutral warning is already
    // `{ code, message }`, so nothing is reshaped here.
    warnings: result.warnings,
    executionTimeMs: reportedMs > 0 ? reportedMs : measuredMs,
    pageApplied: false,
  };
}

/** The editor's statement path: the statement under the time the call has left on the server and the call's signal. */
async function executeEditor(session: CouchbaseSession, statement: string, ctx: CallContext): Promise<ExecuteAnswer> {
  const started = performance.now();
  let result: CouchbaseQueryResult;
  try {
    result = await session.transport.query(statement, { timeoutMs: timeLeftMs(ctx), signal: ctx.signal });
  } catch (error) {
    throw mapCouchbaseError(error, session.bucket, statement);
  }
  return executeAnswer(result, shapeRows(result), Math.round(performance.now() - started));
}

/**
 * One agent statement under the read-only profile.
 *
 * The boundary is the user's: one whose only roles are query_select on named scopes of the connection's bucket is
 * refused every write, DDL, GRANT, function call, CURL() and sequence statement by the query service, and the check
 * proves the user is such a user on a server that enforces it (`agent-boundary.ts`). The check runs again before every
 * statement, keeping no verdict between calls, so a role added after one call refuses the next and a role taken away
 * admits it.
 *
 * Only one statement whose first keyword is SELECT or WITH is sent (`couchbaseAgentStatementRefusal`), anything else
 * refused before anything is sent, because such a user may still run UPDATE STATISTICS, BEGIN WORK, PREPARE and the
 * EXECUTE of another user's prepared statement. The statement goes out on a request of its own, with `readonly: true`
 * as defence in depth only, the time the call has left as the server's timeout, and nothing a previous request set: no
 * arguments, transaction id or prepared name, and the scan consistency and query context written into every request.
 * One deadline, the call's, bounds the check and the statement together; the server stops the statement at its own
 * timeout, and the call's signal ends the wait, not the work.
 *
 * Budgets refuse rather than truncate: an answer past twice the byte budget and its envelope is not read further, and
 * a result past the row or the byte budget is refused (`agent-read.ts`). Refused on a session the open did not check,
 * and for an estimating plan, which the agent does not compose here.
 */
async function executeReadOnly(
  session: CouchbaseSession,
  statement: string,
  readOnly: ReadOnlyExecute,
  ctx: CallContext,
): Promise<ExecuteAnswer> {
  if (!session.readOnlyProfile) throw new CouchbaseRefusedBeforeSendError(READ_ONLY_PROFILE_REQUIRED);
  if (readOnly.mode !== undefined && readOnly.mode !== "execute") {
    throw new CouchbaseRefusedBeforeSendError(NO_ESTIMATING_PLAN);
  }
  const fenced = couchbaseAgentStatementRefusal(statement);
  if (fenced !== null) throw new CouchbaseRefusedBeforeSendError(fenced);

  const started = performance.now();
  const timeMs = timeLeftMs(ctx);
  try {
    await verifyAgentUser(session.transport, session, ctx.signal);
  } catch (error) {
    if (error instanceof CouchbaseProfileError) throw error;
    // The environment's failure, not the statement's: the agent must not offer it to the model as one to repair.
    throw new CouchbaseConnectionError(
      `The agent read-only execution profile's check of the Couchbase user could not be read: ${messageOf(mapCouchbaseError(error, session.bucket))}`,
    );
  }
  const cap = agentBodyCap(readOnly.budget);
  let result: CouchbaseQueryResult;
  try {
    result = await session.transport.agentQuery(statement, {
      signal: ctx.signal,
      maxResponseBytes: cap,
      timeoutMs: timeMs,
      readonly: true,
    });
  } catch (error) {
    const refusal = agentBudgetFailure(error, readOnly.budget, timeMs, cap);
    if (refusal !== null) throw refusal;
    // A statement the user's role does not allow, such as a read of another bucket, is the statement's to repair.
    if (error instanceof CouchbaseError && error.code === MISSING_CREDENTIALS_CODE) {
      throw new CouchbaseQueryError(error.message);
    }
    throw mapCouchbaseError(error, session.bucket, statement);
  }
  assertRowBudget(result.rows, readOnly.budget);
  const shaped = shapeRows(result);
  assertByteBudget(shaped.rows, readOnly.budget);
  return executeAnswer(result, shaped, Math.round(performance.now() - started));
}

/**
 * Runs one statement: the agent's read-only path for a read-only execute, the editor's otherwise. Positional parameters
 * are refused before anything is sent: the manifest honours none, so Studio sends none, and one that arrives anyway is
 * refused rather than dropped.
 */
async function execute(session: CouchbaseSession, request: ExecuteRequest, ctx: CallContext): Promise<ExecuteAnswer> {
  try {
    if (request.params !== undefined && request.params.length > 0) {
      throw new CouchbaseQueryError(POSITIONAL_PARAMETERS);
    }
    if (request.readOnly !== undefined) return await executeReadOnly(session, request.statement, request.readOnly, ctx);
    return await executeEditor(session, request.statement, ctx);
  } catch (error) {
    throw toThrown(error);
  }
}

// ============================================================================
// The object surface (#789)
// ============================================================================

/** What one object read needs: the session's transport, the call's signal and the bucket the connection pins. */
export interface CouchbaseObjectReader {
  readonly transport: CouchbaseTransport;
  readonly signal: AbortSignal;
  readonly bucket: string;
}

/** The kind of `id` the model declares, or undefined for one it does not. */
function findKind(model: ComposedObjectModel, id: string): ComposedObjectKind | undefined {
  return model.objectKinds.find((kind) => kind.id === id);
}

/**
 * The truncation sentence of a bulk column read the caller bounded: a copy of Studio's own sentence for a caller's
 * bound, which a package imports nothing of Studio to reach.
 */
function callerBoundTruncationReason(limit: number): string {
  return `the bulk column read was bounded at ${limit} object${limit === 1 ? "" : "s"} by its caller`;
}

/** One catalog read, with the cluster's own refusal mapped onto a provider error. */
async function objectRows<T extends CouchbaseRow>(
  reader: CouchbaseObjectReader,
  sql: string,
  args?: unknown[],
): Promise<T[]> {
  try {
    const result = await reader.transport.query(sql, {
      ...(args === undefined ? {} : { args }),
      timeoutMs: CATALOG_TIMEOUT_MS,
      signal: reader.signal,
    });
    return result.rows as T[];
  } catch (error) {
    throw mapCouchbaseError(error, reader.bucket);
  }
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
export async function listContainers(
  reader: CouchbaseObjectReader,
  model: ComposedObjectModel,
  parent?: readonly string[],
): Promise<Container[]> {
  const parentPath = parent ?? [];
  // `Container.level` is the index into `containerLevels`, so a container listed under a
  // parent of depth d sits at level d. Derived from the parent rather than written twice
  // as a literal 0 and 1.
  const level = parentPath.length;

  if (level === 0) {
    const rows = await objectRows<ContainerNameRow>(reader, BUCKETS_SQL);
    return rows
      .map((row) => String(row.bucket_name))
      .map((name) => ({ path: [name], name, level, isSessionDefault: name === reader.bucket }))
      .sort((left, right) => comparePaths(left.path, right.path));
  }
  if (level >= model.containerLevels.length) return [];

  const bucket = parentCatalog(model, parentPath);
  const rows = await objectRows<ContainerNameRow>(reader, SCOPES_SQL, [bucket]);
  return rows
    .map((row) => String(row.scope_name))
    .map((name) => ({
      path: [...parentPath, name],
      name,
      level,
      isSessionDefault: bucket === reader.bucket && name === COUCHBASE_DEFAULT_SCOPE,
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
async function kindObjects(
  reader: CouchbaseObjectReader,
  model: ComposedObjectModel,
  container: readonly string[],
  kind: string,
): Promise<DatabaseObject[]> {
  const { bucket } = containerRead(model, container);

  const objects: DatabaseObject[] = [];
  if (kind === COUCHBASE_KIND_FUNCTION) {
    for (const row of await objectRows<CouchbaseFunctionRow>(reader, FUNCTIONS_SQL)) {
      const identity = resolveFunctionIdentity(row);
      // A global function carries no bucket and no scope, so it has no container here.
      // The bucket check is what the statement deliberately does not do, so that the
      // exclusion stays one visible rule rather than a server-side predicate.
      if (identity === undefined || identity.bucket !== bucket) continue;
      const keyspace = { bucket, scope: identity.scope, collection: COUCHBASE_DEFAULT_COLLECTION };
      objects.push(listedObject(objectPath(model, keyspace, [identity.name]), identity.name, kind));
    }
  } else {
    const attached = kind === COUCHBASE_KIND_INDEX;
    const sql = attached ? INDEXES_SQL : COLLECTIONS_SQL;
    for (const row of await objectRows<CouchbaseObjectRow>(reader, sql, [bucket])) {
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
      objects.push(listedObject(objectPath(model, keyspace, tail), tail[tail.length - 1], kind));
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
export async function countObjects(
  reader: CouchbaseObjectReader,
  model: ComposedObjectModel,
  container: readonly string[],
): Promise<Record<string, KindCount>> {
  const declared = model.objectKinds;
  // The container path is checked BEFORE the try, so a caller-built path of the wrong
  // shape raises instead of being reported as the engine refusing a read.
  containerRead(model, container);

  try {
    // The record is built by walking the DECLARATION, so every declared kind carries a
    // number whether or not any catalog row mentioned it. That is what a seeded zero
    // buys the other providers in #789, here bought by construction instead.
    //
    // The three reads run in PARALLEL: they are three independent catalogs over one
    // stateless HTTP query service, so nothing sequences them, and a count is the read a
    // person waits on when a folder opens.
    const listings = await Promise.all(declared.map((kind) => kindObjects(reader, model, container, kind.id)));
    return Object.fromEntries(declared.map((kind, index) => [kind.id, { count: listings[index].length } as KindCount]));
  } catch (error) {
    // A refused read is never 0. "this scope holds no functions" and "nobody has looked"
    // are different facts, and this is the type that keeps them apart.
    const reason = messageOf(error);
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
export async function listObjects(
  reader: CouchbaseObjectReader,
  model: ComposedObjectModel,
  container: readonly string[],
  kind: string,
): Promise<DatabaseObject[]> {
  if (findKind(model, kind) === undefined) {
    throw new CouchbaseQueryError(`Couchbase declares no object kind "${kind}"`);
  }
  return kindObjects(reader, model, container, kind);
}

/**
 * One object's columns and indexes.
 *
 * The KIND decides and nothing here reads the name to work out what it is holding. Only
 * the relation kind has either: a function's parameters and its body are Phase 2's job,
 * and an index describing itself would need a shape no other provider in this epic
 * produces, so both answer three empty arrays rather than a read nobody asked for.
 *
 * A collection's columns are INFERRED from a document sample, with the same bound the
 * flat explorer's schema read infers them with, because Couchbase stores no schema to
 * read. A rejected INFER yields no columns rather than an error: the two common causes,
 * the user lacking SELECT on the collection and the collection being empty (error 7014,
 * "No documents found, unable to infer schema"), are both states the tree should render.
 * The fixture leaves `hotel` and `bookings` empty so that stays measured.
 *
 * `foreignKeys` is ALWAYS empty, the same measurement behind `declaresForeignKeys:
 * false`: SQL++ has no referential constraint at all.
 */
export async function describeObject(
  reader: CouchbaseObjectReader,
  model: ComposedObjectModel,
  path: readonly string[],
  kind: string,
): Promise<ObjectDetail> {
  const spec = findKind(model, kind);
  if (spec === undefined) {
    throw new CouchbaseQueryError(`Couchbase declares no object kind "${kind}"`);
  }

  checkObjectPath(model, spec, kind, path);
  if (spec.role !== "relation") {
    return { path: [...path], columns: [], indexes: [], foreignKeys: [] };
  }
  const keyspace = relationKeyspace(model, path);

  const columns = await inferColumns(reader.transport, keyspace, reader.signal);
  const rows = await objectRows<CouchbaseObjectRow>(reader, INDEXES_SQL, [keyspace.bucket]);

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
 * column list is inferred FROM, exactly as it does in the single read, and no object is
 * dropped by it; reporting it in `truncated` would claim the batch left objects out when
 * it left none out.
 *
 * The kinds with no columns are `function` and `index`, which answer `{ details: [] }`
 * with no round trip. That is the same fact `describeObject` states by answering three
 * empty arrays: a function's parameters and an index's keys are not columns.
 */
export async function describeObjects(
  reader: CouchbaseObjectReader,
  model: ComposedObjectModel,
  container: readonly string[],
  kind: string,
  limit?: number,
): Promise<ObjectDetailBatch> {
  // The four guards, in the reference implementation's order. The DECLARATION first,
  // because an undeclared kind is a fact about the engine while an empty answer is a
  // claim about the data; then the container, through the same reader `listObjects` uses.
  const spec = findKind(model, kind);
  if (spec === undefined) {
    throw new CouchbaseQueryError(`Couchbase declares no object kind "${kind}"`);
  }
  const { bucket } = containerRead(model, container);
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
    // Not clamped and not ignored: a 0 would answer nothing while reporting a truncation
    // nobody asked for, and a fraction cannot cut a list. Both are caller mistakes.
    throw new CouchbaseQueryError(
      `A Couchbase bulk column read limit must be a positive whole number, received ${limit}`,
    );
  }
  if (spec.role !== "relation") return { details: [] };

  const listed = await kindObjects(reader, model, container, kind);
  const bounded = limit !== undefined && listed.length > limit;
  const chosen = bounded ? listed.slice(0, limit) : listed;

  const keyspaces = chosen.map((object) => relationKeyspace(model, object.path));
  // The index catalog is one statement for the whole bucket, so it runs beside the
  // INFERs rather than after them: neither read needs the other's answer.
  const [rows, columns] = await Promise.all([
    objectRows<CouchbaseObjectRow>(reader, INDEXES_SQL, [bucket]),
    inferColumnsEach(reader.transport, keyspaces, reader.signal),
  ]);

  const details = chosen.map((object, index) => relationDetail(object.path, keyspaces[index], columns[index], rows));
  // The bound reported here is the CALLER's and there is no other on this engine's bulk
  // read: the catalog statements answer a whole bucket in one round trip each, so the
  // target set is complete before anything is cut, and no cap of this provider's own
  // reaches the answer. INFER's `sample_size` bounds the documents a column list is
  // inferred from, not the objects the batch holds, so it is documented rather than
  // reported here. The sentence is Studio's shared one (#789), so one event reads one way
  // on every engine.
  return bounded ? { details, truncated: { limit, reason: callerBoundTruncationReason(limit) } } : { details };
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
function sourceRefusal(path: readonly string[], kind: string, unavailable: string): ObjectSourceDocument {
  const part: ObjectSourcePart = {
    id: COUCHBASE_SOURCE_PART_ID,
    label: COUCHBASE_SOURCE_PART_LABEL,
    unavailable,
  };
  return { path: [...path], kind, parts: [part] };
}

/**
 * One object's definition text (#789 Phase 2).
 *
 * ONE kind can answer here and the DECLARATION says which, never the kind id: `function`
 * states a source language, so it has source, and `collection` and `index` do not. Both
 * absences are facts about the engine rather than gaps. A collection is SCHEMALESS, so there is no definition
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
 * `{ unavailable }` per kind, which is where a whole-surface refusal belongs.
 *
 * The bucket and the scope come from the segments the DECLARATION assigns to the `catalog`
 * and `schema` levels and the name is `path[path.length - 1]`, never `path[0]`, `path[1]`
 * or `path[2]`: standing ruling 5g, pinned in the suite by a declaration that swaps the two
 * levels over and by one that pushes the name to a fourth segment.
 *
 * The text is answered whole: Studio's host cuts a part past its character bound
 * (`applySourceBound` at the SDK's `SOURCE_CHARACTER_LIMIT`), so the read takes no bound of
 * its own.
 */
export async function readObjectSource(
  reader: CouchbaseObjectReader,
  model: ComposedObjectModel,
  path: readonly string[],
  kind: string,
): Promise<ObjectSourceDocument> {
  const spec = findKind(model, kind);
  if (spec?.hasSource !== true) {
    throw new CouchbaseQueryError(`Couchbase declares no readable source for the kind "${kind}"`);
  }
  // The Monaco language is READ off the declaration and never defaulted. A `?? "sql"` here
  // is dead against the shipped declaration and silently wrong the moment it fires: a kind
  // that gained `hasSource` without a language would be answered `sql` for something that
  // is not SQL++, and the pane would pick a wrong mode with nothing anywhere saying so.
  const language = spec.sourceLanguage;
  if (language === null) {
    throw new CouchbaseQueryError(
      `Couchbase declares source for the kind "${kind}" and no sourceLanguage, so its text has no language to render in`,
    );
  }
  // The same shape check `describeObject` makes, in the same words, so a caller cannot be
  // told two different things about one path.
  checkObjectPath(model, spec, kind, path);
  const address = functionAddress(model, path);

  const rows = await objectRows<CouchbaseFunctionRow>(reader, FUNCTIONS_SQL);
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
    throw new CouchbaseQueryError(`No Couchbase ${kind} named ${address.name} in ${address.bucket}.${address.scope}`);
  }

  const body = functionBodyText(row);
  if (body === undefined) {
    // OUR sentence and not the cluster's, declared rather than smuggled: the read SUCCEEDED
    // and the row it answered carries no body, so Couchbase said nothing there is anything
    // to carry. `docs/providers/couchbase.md` records it as ours and records that this arm
    // cannot be driven against Community Edition.
    return sourceRefusal(
      path,
      kind,
      `The system:functions row Couchbase answered for ${address.name} in ${address.bucket}.${address.scope} ` +
        `carries no inline definition text. Couchbase keeps an external JavaScript function's body in a library ` +
        `on the evaluator endpoint rather than in this catalog, so there is nothing here to show.`,
    );
  }

  return {
    path: [...path],
    kind,
    parts: [
      {
        id: COUCHBASE_SOURCE_PART_ID,
        label: COUCHBASE_SOURCE_PART_LABEL,
        text: body,
        language,
        // A BODY and not a statement: no parameter list and no CREATE FUNCTION header.
        form: "partial",
        // The author's own bytes. `definition.expression` beside it is the engine's
        // normalisation, and taking that one would have made this `regenerated`.
        origin: "stored",
      },
    ],
  };
}

/** What one object read of `session` needs under `ctx`. */
function objectReader(session: CouchbaseSession, ctx: CallContext): CouchbaseObjectReader {
  return { transport: session.transport, signal: ctx.signal, bucket: session.bucket };
}

/** The object tree over the manifest's model: the buckets and scopes, each kind's count, a kind's objects, details. */
async function tree(session: CouchbaseSession, request: TreeRequest, ctx: CallContext): Promise<TreeAnswer> {
  try {
    const reader = objectReader(session, ctx);
    switch (request.action) {
      case "containers":
        return { containers: await listContainers(reader, COUCHBASE_OBJECT_MODEL, request.parent) };
      case "count":
        return { counts: await countObjects(reader, COUCHBASE_OBJECT_MODEL, request.container) };
      case "list":
        return { objects: await listObjects(reader, COUCHBASE_OBJECT_MODEL, request.container, request.kind) };
      case "describe":
        return { detail: await describeObject(reader, COUCHBASE_OBJECT_MODEL, request.path, request.kind) };
      case "describeMany":
        return await describeObjects(reader, COUCHBASE_OBJECT_MODEL, request.container, request.kind, request.limit);
    }
  } catch (error) {
    throw toThrown(error);
  }
}

/** One object's definition text. */
async function source(
  session: CouchbaseSession,
  request: SourceRequest,
  ctx: CallContext,
): Promise<ObjectSourceDocument> {
  try {
    return await readObjectSource(objectReader(session, ctx), COUCHBASE_OBJECT_MODEL, request.path, request.kind);
  } catch (error) {
    throw toThrown(error);
  }
}

// ============================================================================
// Monitoring (decision 9: every source degrades to empty, never throws)
// ============================================================================

/** What one monitoring read needs: the session's transport and bucket, and the call's signal. */
interface CouchbaseMonitoringReader {
  readonly transport: CouchbaseTransport;
  readonly bucket: string;
  readonly signal: AbortSignal;
}

async function bucketSamples(reader: CouchbaseMonitoringReader): Promise<SampleSet> {
  const stats = await degradeTo<BucketStatsPayload>(
    () => reader.transport.manage(`${bucketPath(reader.bucket)}/stats`, { signal: reader.signal }),
    {},
  );
  return stats.op?.samples ?? {};
}

async function catalogCounts(reader: CouchbaseMonitoringReader): Promise<CatalogCounts> {
  const options = { args: [reader.bucket], timeoutMs: CATALOG_TIMEOUT_MS, signal: reader.signal };
  const [keyspaces, indexes] = await Promise.all([
    reader.transport.query(KEYSPACE_COUNT_SQL, options),
    reader.transport.query(INDEX_COUNT_SQL, options),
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
function monitoringRows(reader: CouchbaseMonitoringReader, statement: string, limit: number): Promise<CouchbaseRow[]> {
  return degradeTo(
    async () =>
      (
        await reader.transport.query(statement, {
          args: [limit],
          timeoutMs: MONITORING_TIMEOUT_MS,
          signal: reader.signal,
        })
      ).rows,
    [] as CouchbaseRow[],
  );
}

function readBucket(reader: CouchbaseMonitoringReader): Promise<BucketPayload> {
  return degradeTo<BucketPayload>(
    () => reader.transport.manage(bucketPath(reader.bucket), { signal: reader.signal }),
    {},
  );
}

async function readOverview(reader: CouchbaseMonitoringReader): Promise<DatabaseOverview> {
  const [pools, bucketInfo, samples, counts] = await Promise.all([
    degradeTo<PoolsPayload>(() => reader.transport.manage(POOLS_PATH, { signal: reader.signal }), {}),
    readBucket(reader),
    bucketSamples(reader),
    degradeTo(() => catalogCounts(reader), { tableCount: 0, indexCount: 0 }),
  ]);

  const node = pools.nodes?.[0] ?? {};
  const uptimeMs = (Number.parseInt(node.uptime ?? "", 10) || 0) * 1000;
  const diskUsed = bucketInfo.basicStats?.diskUsed ?? 0;

  return {
    version: node.version ?? "unknown",
    uptime: formatDuration(uptimeMs),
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
 * and "measured as zero" are different facts. This read used to erase that
 * difference three times over: a `null` miss rate became a `cacheHitRatio` of
 * 0, an absent `cmd_get`/`cmd_set` pair became 0 operations per second, and an
 * unreadable `basicStats` became 0% quota used. The cache one is the worst of
 * the three - Studio's thresholds rate the ratio `direction: "below"` with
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
async function readPerformance(reader: CouchbaseMonitoringReader): Promise<PerformanceMetrics> {
  const [bucketInfo, samples] = await Promise.all([readBucket(reader), bucketSamples(reader)]);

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

async function readSlowQueries(reader: CouchbaseMonitoringReader, limit: number): Promise<SlowQueryStats[]> {
  const rows = await monitoringRows(reader, SLOW_QUERY_SQL, limit);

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

async function readActiveSessions(reader: CouchbaseMonitoringReader, limit: number): Promise<ActiveSessionDetails[]> {
  const rows = await monitoringRows(reader, ACTIVE_REQUEST_SQL, limit);

  return rows.map((row) => {
    const durationMs = nanosecondsToMs(row.elapsed_ns);
    return {
      pid: asString(row.request_id),
      user: asString(row.users, "unknown"),
      database: reader.bucket,
      clientAddr: asString(row.remote_addr),
      state: asString(row.state, "unknown"),
      query: asString(row.statement),
      duration: formatDuration(durationMs),
      durationMs,
    };
  });
}

/**
 * Bucket-level only: per-collection item counts need a COUNT(*) per
 * collection, which is not cheap enough to run on a monitoring poll.
 */
async function readTableStats(reader: CouchbaseMonitoringReader): Promise<TableStats[]> {
  const stats = (await readBucket(reader)).basicStats;
  if (!stats) return [];

  const diskUsed = stats.diskUsed ?? 0;

  return [
    {
      schemaName: reader.bucket,
      tableName: reader.bucket,
      rowCount: stats.itemCount ?? 0,
      // Both size fields carry `basicStats.diskUsed`, the on-disk measure the overview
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

async function readIndexStats(reader: CouchbaseMonitoringReader): Promise<IndexStats[]> {
  const [rows, samples] = await Promise.all([
    degradeTo(
      async () =>
        (
          await reader.transport.query(INDEX_STATS_SQL, {
            args: [reader.bucket],
            timeoutMs: CATALOG_TIMEOUT_MS,
            signal: reader.signal,
          })
        ).rows,
      [] as CouchbaseRow[],
    ),
    // Per-index runtime statistics live under the index service's own bucket.
    // Modern servers no longer publish them there, which is exactly why a
    // missing series must not fail the listing - but it must not become a
    // reading either (see the size handling below).
    degradeTo<BucketStatsPayload>(
      () =>
        reader.transport.manage(`/pools/default/buckets/@index-${encodeURIComponent(reader.bucket)}/stats`, {
          signal: reader.signal,
        }),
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
      // read, so no new spelling is introduced here.
      indexSize: sizeBytes === null ? "N/A" : formatBytes(sizeBytes),
      ...(sizeBytes === null ? {} : { indexSizeBytes: sizeBytes }),
      scans: lastSample(indexSamples, `index/${name}/num_requests`) ?? 0,
    };
  });
}

async function readStorage(reader: CouchbaseMonitoringReader): Promise<StorageStats[]> {
  const bucketInfo = await readBucket(reader);
  const stats = bucketInfo.basicStats;
  if (!stats) return [];

  const diskUsed = stats.diskUsed ?? 0;
  const quota = bucketInfo.quota?.ram ?? 0;

  return [
    { name: "Data", location: reader.bucket, size: formatBytes(diskUsed), sizeBytes: diskUsed },
    {
      name: "RAM Quota",
      size: formatBytes(quota),
      sizeBytes: quota,
      usagePercent: round2(stats.quotaPercentUsed ?? 0),
    },
  ];
}

/** What one monitoring read of `session` needs under `ctx`. */
function monitoringReader(session: CouchbaseSession, ctx: CallContext): CouchbaseMonitoringReader {
  return { transport: session.transport, bucket: session.bucket, signal: ctx.signal };
}

/**
 * One monitoring panel; the host resolves every limit, so each one it sends is a positive whole number. The tables and
 * indexes panels answer the connection's bucket whatever schema the request names: Couchbase's statistics are the
 * bucket's.
 */
async function panel(
  session: CouchbaseSession,
  request: MonitoringPanelRequest,
  ctx: CallContext,
): Promise<MonitoringPanelAnswer> {
  const reader = monitoringReader(session, ctx);
  switch (request.panel) {
    case "overview":
      return { overview: await readOverview(reader) };
    case "performance":
      return { performance: await readPerformance(reader) };
    case "slowQueries":
      return { slowQueries: await readSlowQueries(reader, request.limit) };
    case "activeSessions":
      return { activeSessions: await readActiveSessions(reader, request.limit) };
    case "tables":
      return { tables: await readTableStats(reader) };
    case "indexes":
      return { indexes: await readIndexStats(reader) };
    case "storage":
      return { storage: await readStorage(reader) };
  }
}

/** The session's health: the overview's connections and size, the cache ratio, the slowest queries and the sessions. */
async function health(session: CouchbaseSession, ctx: CallContext): Promise<HealthInfo> {
  const reader = monitoringReader(session, ctx);
  const [overview, performance, slowQueries, sessions] = await Promise.all([
    readOverview(reader),
    readPerformance(reader),
    readSlowQueries(reader, HEALTH_SLOW_QUERY_LIMIT),
    readActiveSessions(reader, HEALTH_SESSION_LIMIT),
  ]);

  const slow: SlowQuery[] = slowQueries.map((entry) => ({
    query: entry.query,
    calls: entry.calls,
    avgTime: `${Math.round(entry.avgTime)}ms`,
  }));

  const active: ActiveSession[] = sessions.map((entry) => ({
    pid: entry.pid,
    user: entry.user,
    database: entry.database,
    state: entry.state,
    query: entry.query,
    duration: entry.duration,
  }));

  return {
    // This provider's overview never omits the connections, so the value passes through unchanged.
    activeConnections: overview.activeConnections,
    databaseSize: overview.databaseSize,
    cacheHitRatio: formatCacheHitRatio(performance.cacheHitRatio),
    slowQueries: slow,
    activeSessions: active,
  };
}

// ============================================================================
// Maintenance
// ============================================================================

/** What one maintenance operation needs: the session's transport and bucket, and the call. */
interface MaintenanceContext {
  readonly transport: CouchbaseTransport;
  readonly bucket: string;
  readonly ctx: CallContext;
}

function requireTarget(operation: string, target?: string): string {
  if (!target) {
    throw new CouchbaseQueryError(`The "${operation}" operation requires a target`);
  }
  return target;
}

/**
 * The keyspace a maintenance call addresses, container and all.
 *
 * A container is the row's `schemaName`. For this provider every Tables row is the
 * bucket-level one: the tables panel reports the bucket under BOTH `schemaName` and
 * `tableName`, and that row means the bucket's DEFAULT collection - the placement
 * `resolveKeyspaceOf()` gives every bucket-level catalog row (`objects.ts`). Reading that
 * bucket back as a scope built `travel`.`travel`.`travel`, which is no keyspace at all
 * (#1091 review). A container that is any other name is the scope the collection sits in,
 * so it is used as one rather than parsed out of a display name: the row already knows
 * where it lives, and `keyspaceFromDisplayName` cannot tell a scope name from a collection
 * name that contains a dot (#772). Without a container the display-name reading stands.
 */
function maintenanceKeyspace(bucket: string, target: string, container?: string): Keyspace {
  if (container === bucket) {
    return {
      bucket,
      scope: COUCHBASE_DEFAULT_SCOPE,
      collection: target === bucket ? COUCHBASE_DEFAULT_COLLECTION : target,
    };
  }
  if (container) {
    return { bucket, scope: container, collection: target };
  }
  return keyspaceFromDisplayName(bucket, target);
}

async function updateStatistics(
  { transport, bucket, ctx }: MaintenanceContext,
  target: string,
  container?: string,
): Promise<{ success: boolean; message: string }> {
  const keyspace = keyspacePath(maintenanceKeyspace(bucket, target, container));

  try {
    await transport.query(`UPDATE STATISTICS FOR ${keyspace} INDEX ALL`, {
      timeoutMs: timeLeftMs(ctx),
      signal: ctx.signal,
    });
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

async function buildDeferredIndexes(
  { transport, bucket, ctx }: MaintenanceContext,
  target: string,
  container?: string,
): Promise<{ success: boolean; message: string }> {
  const keyspace = maintenanceKeyspace(bucket, target, container);
  const deferred = await transport.query(DEFERRED_INDEX_SQL, {
    args: [keyspace.bucket, keyspace.scope, keyspace.collection],
    timeoutMs: CATALOG_TIMEOUT_MS,
    signal: ctx.signal,
  });

  const names = deferred.rows
    .map((row) => row.index_name)
    .filter((name): name is string => typeof name === "string")
    .map(quoteIdentifier);

  if (names.length === 0) {
    return { success: true, message: `No deferred indexes on ${target}` };
  }

  await transport.query(`BUILD INDEX ON ${keyspacePath(keyspace)}(${names.join(", ")})`, {
    timeoutMs: timeLeftMs(ctx),
    signal: ctx.signal,
  });
  return { success: true, message: `Building ${names.length} deferred index(es) on ${target}` };
}

async function cancelRequest(
  { transport, ctx }: MaintenanceContext,
  target: string,
): Promise<{ success: boolean; message: string }> {
  await transport.query("DELETE FROM system:active_requests WHERE requestId = $1", {
    args: [target],
    timeoutMs: MONITORING_TIMEOUT_MS,
    signal: ctx.signal,
  });
  return { success: true, message: `Cancelled request ${target}` };
}

function dispatchMaintenance(
  context: MaintenanceContext,
  { operation, target, container }: MaintenanceRunRequest,
): Promise<{ success: boolean; message: string }> {
  switch (operation) {
    case "analyze":
      return updateStatistics(context, requireTarget(operation, target), container);
    case "reindex":
      return buildDeferredIndexes(context, requireTarget(operation, target), container);
    case "kill":
      return cancelRequest(context, requireTarget(operation, target));
  }

  // Reached only for the operations Couchbase has no equivalent for: the manifest does not list them, so the host
  // refuses one before the call, and this covers a defect of the host alone.
  throw new CouchbaseQueryError(
    `Unsupported maintenance operation for Couchbase: ${operation}. Supported: analyze, reindex, kill`,
  );
}

/** One maintenance operation, timed from the first statement to the last, its failures mapped as any other. */
async function maintenanceRun(
  session: CouchbaseSession,
  request: MaintenanceRunRequest,
  ctx: CallContext,
): Promise<MaintenanceRunAnswer> {
  try {
    const started = performance.now();
    let outcome: { success: boolean; message: string };
    try {
      outcome = await dispatchMaintenance({ transport: session.transport, bucket: session.bucket, ctx }, request);
    } catch (error) {
      throw mapCouchbaseError(error, session.bucket);
    }
    return { ...outcome, executionTime: Math.round(performance.now() - started) };
  } catch (error) {
    throw toThrown(error);
  }
}

/**
 * The implementation the package's record serves, every session's transport built by `openTransport`: the request over
 * the SDK's text transport in the record (`http-transport.ts`), a recording one in a test.
 */
export function couchbaseProviderImpl(openTransport: OpenCouchbaseTransport): ProviderImpl<CouchbaseSession> {
  return {
    open: (ctx) => openSession(openTransport, ctx),
    close: closeSession,
    health,
    console: { execute },
    objects: { tree, source },
    maintenance: { run: maintenanceRun },
    monitoring: { panel },
  };
}
