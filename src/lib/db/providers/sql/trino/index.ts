/**
 * Trino Database Provider (issue #424, Phase 2)
 *
 * Standard SQL over Trino's client protocol with no runtime dependency: every
 * statement, catalog read and metric goes through the `TrinoTransport` seam, so
 * this file never names an endpoint, a header or a page of the exchange, and
 * `seam-guard.test.ts` fails the build if it starts to. The wire lives in
 * `http-transport.ts`; the catalog and `system.runtime` reads live in
 * `introspect.ts`.
 *
 * It extends `SQLBaseProvider` rather than `BaseDatabaseProvider` because the
 * dialect is genuinely standard on the points the shared helpers care about -
 * double-quoted identifiers are correct Trino SQL, and `information_schema` is
 * spelled the ANSI way. Only `prepareQuery()` is overridden, for the one trap below.
 *
 * Six behaviours measured against a live Trino 476 on 2026-08-20 shape almost
 * everything here, and each produces a wrong answer or a hard failure if
 * forgotten:
 *
 * - `OFFSET` COMES BEFORE `LIMIT`, not after. Measured, `... LIMIT 3 OFFSET 1`
 *   answers `line 1:47: mismatched input 'OFFSET'. Expecting: <EOF>` while
 *   `... OFFSET 1 LIMIT 3` returns the rows. The shared limiter emits the other
 *   order for every page after the first, so every paged read would fail without
 *   the override below.
 * - A TRAILING SEMICOLON IS A SYNTAX ERROR. Measured, `SELECT 1;` answers
 *   `line 1:9: mismatched input ';'`. That is what `statementTerminator: "none"`
 *   declares, so `query-generators.ts` stops emitting one.
 * - TRINO DECLARES NO KEYS AND NO INDEXES, anywhere. Its `information_schema`
 *   holds eight views and neither `table_constraints` nor `key_column_usage` is
 *   among them, so `declaresForeignKeys` is false and the inline row editor - which
 *   needs a primary key to build a `WHERE` that identifies one row - is switched
 *   off rather than offered as a control that can only produce a wrong `UPDATE`.
 * - THE ENGINE'S GRAMMAR AND THE CONNECTOR'S CAPABILITIES ARE DIFFERENT THINGS.
 *   `CREATE TABLE` is in the grammar and works on the memory connector (measured);
 *   `UPDATE`/`DELETE` are in the grammar and the same connector answers
 *   `This connector does not support modifying table rows`. No statement is
 *   special-cased here, because the connector's own message names the boundary
 *   better than anything this file could substitute.
 * - CANCELLATION IS A REAL ACT, not the absence of a request. Abandoning the
 *   exchange leaves the statement running on the cluster, so `cancelQuery()` exists
 *   and the id it needs is learned while the statement is still in flight.
 * - `CALL system.runtime.kill_query` REALLY KILLS, live-verified end to end: the
 *   target's exchange then fails with `ADMINISTRATIVELY_KILLED` and carries the
 *   message. That is the one maintenance operation this engine has.
 *
 * Agent statements (`queryReadOnly`) run only on a handle opened under the agent
 * read-only profile, on a server whose access control refuses this user every
 * catalog's table functions and catalog management, proven at the open and again
 * before every statement, and each runs inside a read-only transaction Studio
 * rolls back; only one SELECT is sent (`agent-boundary.ts`).
 */

import { randomBytes, randomUUID } from "node:crypto";
import { SQLBaseProvider } from "../sql-base";
import {
  AuthenticationError,
  ByteBudgetRefusal,
  ConnectionError,
  DatabaseConfigError,
  ExecutionProfileError,
  QueryCancelledError,
  QueryError,
  RefusedBeforeSendError,
  RowBudgetRefusal,
  TimeBudgetRefusal,
  TimeoutError,
} from "@/lib/db/errors";
import { applySourceBound } from "@libredb/provider-sdk/calls";
import {
  callerBoundTruncationReason,
  containerDepth,
  declaredKinds,
  findKind,
  requireEditableKind,
  requireSourceKind,
} from "@/lib/db/object-kinds";
import { EDIT_CHARACTER_LIMIT, userPositionOf } from "@/lib/db/object-edit";
import { connectionFingerprint, NO_DECLARED_FIELDS } from "@/lib/db/connection-fingerprint";
import {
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
  type ObjectEditBuild,
  type ObjectEditOutcome,
  type ObjectEditPlan,
  type ObjectEditRefusalClass,
  type ObjectEditRequest,
  type ObjectEditStep,
  type ObjectKindSpec,
  type ObjectSourceDocument,
  type PerformanceMetrics,
  type PreparedQuery,
  type ProviderCapabilities,
  type EgressDecision,
  type ProviderBuildContext,
  type ProviderLabels,
  type ProviderOptions,
  type QueryPrepareOptions,
  type QueryResult,
  type QueryWarning,
  type ReadOnlyStatementBudget,
  type ReadOnlyStatementMode,
  type SlowQueryStats,
  type StorageStats,
  type TableStats,
  type LegacyProviderBuild,
} from "@/lib/db/types";
import {
  assertReadOnlyBudget,
  byteBudgetSentence,
  measureResultBytes,
  rowBudgetSentence,
  TIME_BUDGET_PREFIX,
} from "@/lib/db/read-only-budget";
import {
  proveTrinoAgentBoundary,
  readTrinoCatalogs,
  TRINO_CATALOG_LIST_STATEMENT,
  trinoAgentStatementRefusal,
} from "./agent-boundary";
import { requireEgressDecision } from "@/lib/db/http/egress-policy";
import { TrinoHttpTransport } from "./http-transport";
import { TRINO_CREATE_TABLE } from "./create-table";
import {
  TRINO_CATALOG_LIST_SQL,
  getActiveSessions as readActiveSessions,
  getHealth as readHealth,
  getIndexStats as readIndexStats,
  getOverview as readOverview,
  getPerformanceMetrics as readPerformanceMetrics,
  getSlowQueries as readSlowQueries,
  getStorageStats as readStorageStats,
  getTableStats as readTableStats,
  trinoKillQuerySql,
} from "./introspect";
import {
  TRINO_FUNCTION_COLUMNS,
  TRINO_FUNCTION_KIND,
  TRINO_MATERIALIZED_VIEW_KIND,
  type KindCountRow,
  type TrinoContainer,
  type TrinoObjectRead,
  applyKindCounts,
  objectDetailFromRows,
  objectKey,
  trinoBulkColumnsSql,
  trinoObjectTargetSql,
  containerRead,
  parentCatalog,
  functionSegment,
  trinoCreateFunctionIdentity,
  listedObject,
  objectRead,
  readIdentifier as readObjectIdentifier,
  seedZeroCounts,
  trinoFunctionListSql,
  trinoMaterializedViewListSql,
  trinoObjectColumnsSql,
  trinoObjectCountsSql,
  TRINO_REPLACE_CLAUSE,
  TRINO_SOURCE_PART_ID,
  sha256Hex,
  trinoArgumentSignature,
  trinoCreateSignature,
  trinoFunctionSegmentParts,
  trinoObjectSourceSql,
  trinoSentOffsetOf,
  trinoSpliceAt,
  trinoRelationListSql,
  trinoSchemaListSql,
  trinoSourceStatementFor,
  trinoTranslationRefusal,
  trinoUnreadableSourceReason,
} from "./objects";
import { comparePaths } from "@libredb/provider-sdk/objects";
import {
  TRINO_DIALECTS,
  TrinoAnswerTooLargeError,
  type TrinoDialect,
  type TrinoDialectId,
  type TrinoQueryResult,
  type TrinoRow,
  type TrinoTransport,
  TrinoTransportError,
} from "./transport";

// ============================================================================
// Constants
// ============================================================================

/**
 * The cheapest statement the coordinator will answer, sent at connect time so a
 * wrong port, a proxy in front of the cluster, a Trino UI port that is not the
 * client protocol and a refused credential all surface while the user is still
 * looking at the connection form.
 *
 * It needs no catalog, which matters: a connection may pin a catalog the cluster
 * does not have, and that is a schema-tree failure with a precise message rather
 * than a reason to refuse the connection.
 */
const CONNECT_PROBE_SQL = "SELECT 1";

/** The deadline of the access control check at the open of a handle that sends statements. */
const AGENT_CHECK_TIMEOUT_MS = 30000;

/** The most bytes of rows one answer of the check may hold: a catalog list or one catalog's system functions. */
const AGENT_CHECK_MAX_ROW_BYTES = 1048576;

/**
 * How long a rollback may take, on a deadline of its own: the call's deadline may be the reason it is being sent.
 * Measured on 476, a rollback ends an open transaction and one a refused statement aborted alike (capture 03).
 */
const AGENT_ROLLBACK_TIMEOUT_MS = 5000;

/** How many times one agent call proves the access control before it gives up on a catalog list that keeps changing. */
const AGENT_PROOF_ATTEMPTS = 2;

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
const TRINO_APPLY_VERDICT: Readonly<Record<string, ObjectEditRefusalClass | "interrupted">> = Object.freeze({
  unsupported: "unsupported",
  auth: "privilege",
  syntax: "definition",
  "unknown-object": "definition",
  engine: "definition",
  timeout: "interrupted",
  cancelled: "interrupted",
  unreachable: "interrupted",
});

/** What `kill_query` records against the statement it terminates. */
const KILL_MESSAGE = "Terminated from LibreDB Studio";

/**
 * The statements that change what the schema tree would show.
 *
 * `INSERT` is deliberately absent, unlike Druid: on Trino an insert changes rows
 * inside a table that already exists, and re-reading `information_schema` after
 * every insert would cost a full catalog read for a tree that cannot have changed.
 */
const SCHEMA_REFRESH_PATTERN = "\\b(CREATE|DROP|ALTER|COMMENT|RENAME)\\b";

// ============================================================================
// Pure helpers
// ============================================================================

/**
 * The operations whose whole effect is on a session this client does not keep.
 *
 * The engine's own `updateType` strings, verbatim, because that is the only field
 * that distinguishes them: measured, `SET SESSION` answers `updateType: "SET
 * SESSION"` with an empty column declaration and no error at all.
 */
const SESSION_SCOPED_OPERATIONS = new Set(["SET SESSION", "RESET SESSION", "USE", "PREPARE", "DEALLOCATE"]);

/** Every index at which `needle` occurs in `haystack`, left to right. */
function occurrencesOf(haystack: string, needle: string): number[] {
  const found: number[] = [];
  for (let at = haystack.indexOf(needle); at !== -1; at = haystack.indexOf(needle, at + 1)) found.push(at);

  return found;
}

/**
 * The neutral transport result as the grid's row contract.
 *
 * Three things this does NOT do, each deliberate:
 *
 * - No renaming of the declared columns. The seam already guarantees they are
 *   unique, which is not free: measured, `SELECT 1 AS c, 2 AS c` really declares
 *   two columns called `c`, and the transport is where the second one survives.
 * - No fallback duration. The coordinator reports its own elapsed time, and a
 *   second number measured in this process would mean something different -
 *   including the client's own page-following - so only the server's is used, and
 *   only when the server sent one.
 * - No coercion of a value. A `decimal` arrives as the string `"1.23"` and a
 *   `varbinary` as base64; parsing either into a JS number is the one place
 *   precision would be destroyed, so the wire's own encoding reaches the grid.
 */
function toQueryResult(result: TrinoQueryResult, fallbackMs: number): QueryResult {
  const columnTypes = result.columnTypes ?? {};
  const warnings = engineWarnings(result);

  return {
    rows: result.rows,
    // `fieldNames` is null only when the server never described the rows at all;
    // an EMPTY array is a real declaration of no columns, which is what a
    // `CREATE TABLE` answers, and both collapse to no fields for the grid.
    fields: result.fieldNames ?? [],
    // The rows returned, or - for a statement that returned none and changed
    // something - the rows it changed. `INSERT` reports both (measured: an
    // `updateCount` of 3 beside a one-row result set saying 3), and the result set
    // is the more specific of the two, so it wins when there is one.
    rowCount: result.rows.length > 0 ? result.rows.length : (result.affectedRows ?? 0),
    executionTime: result.stats.elapsedMs ?? fallbackMs,
    ...(Object.keys(columnTypes).length > 0 ? { columnTypes } : {}),
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}

/**
 * The notices this run earned: the engine's own remarks, plus one this client owes
 * the user.
 *
 * The second one is the reason this is not a one-line map. This transport sends
 * every statement independently and keeps none of the session the coordinator
 * offers back, so `SET SESSION`, `USE`, `PREPARE` and `DEALLOCATE` all report
 * success and then have no effect on the next statement. Nothing else in the
 * answer distinguishes them from a statement that worked, so a user who sets a
 * session property and watches the next query ignore it would have no way to find
 * out why.
 */
function engineWarnings(result: TrinoQueryResult): QueryWarning[] {
  const warnings: QueryWarning[] = result.warnings.map((warning) => ({ message: warning.message }));

  if (result.operation !== null && SESSION_SCOPED_OPERATIONS.has(result.operation)) {
    warnings.push({
      message: `"${result.operation}" succeeded, but each statement is sent on its own connection, so it will not affect the next one. Set Catalog Name and Schema Name on the Trino connection for a persistent namespace, or qualify names in full.`,
    });
  }

  return warnings;
}

/** Whether the catalog list a statement's transaction read is the one the check proved, in the server's order. */
function sameCatalogs(listed: readonly string[] | null, proven: readonly string[]): boolean {
  return listed !== null && listed.length === proven.length && listed.every((name, at) => name === proven[at]);
}

// ============================================================================
// Trino Provider
// ============================================================================

export class TrinoProvider extends SQLBaseProvider {
  private transport: TrinoTransport | null = null;

  /**
   * What `connect()` learned beyond the probe: the pinned catalog's absence is the
   * one case this provider can see at connect time that a green probe hides, and
   * `connectWarnings()` hands it to the test-connection route as a caution.
   */
  private connectCaution: QueryWarning | null = null;

  /**
   * The coordinator's id for each statement this provider started, keyed by the
   * CLIENT's own tracking token.
   *
   * Two different ids, and the indirection is not avoidable: the editor generates
   * a token before it sends anything, while the coordinator's id exists only once
   * the statement has been accepted. `/api/db/cancel` can only know the first, so
   * something has to hold the pairing, and the statement's own exchange is the only
   * place the second is ever announced.
   */
  private readonly runningQueryIds = new Map<string, string>();

  /**
   * Whether this provider was opened to send an agent's statements: under an execution profile (`readOnly`) whose
   * acquisition calls `queryReadOnly` (`sendsStatements`). Only then does the open prove the server's access control
   * (`proveTrinoAgentBoundary` in `agent-boundary.ts`) and does `queryReadOnly` answer. The operations profile sends no
   * statement, so plan mode keeps grounding on any server with no check sent.
   */
  private readonly readOnlyProfile: boolean;

  /** The egress decision the factory built this provider with, handed to the transport the open builds. */
  private readonly egress: EgressDecision | undefined;

  /**
   * `createTransport` is the test seam of the transport the open builds: the factory passes three arguments, so a real
   * connection always builds the HTTP one, with the egress decision the provider was built with; built without one,
   * the HTTP transport is refused by name (`requireEgressDecision`) before any request.
   */
  constructor(
    config: DatabaseConnection,
    options: ProviderOptions = {},
    execution: ProviderBuildContext = {},
    private readonly createTransport: (
      dialect: TrinoDialect,
      config: DatabaseConnection,
      egress: EgressDecision | undefined,
    ) => TrinoTransport = (dialect, connection, egress) =>
      new TrinoHttpTransport(dialect, connection, requireEgressDecision(egress)),
  ) {
    super(config, options);
    this.readOnlyProfile = execution.readOnly === true && execution.sendsStatements === true;
    this.egress = execution.egress;
    this.validate();
  }

  // ==========================================================================
  // Provider metadata
  // ==========================================================================

  /** The product this connection speaks to, selected by the connection's own type-id. */
  private get dialect(): TrinoDialect {
    return TRINO_DIALECTS[this.type as TrinoDialectId];
  }

  public override getCapabilities(): ProviderCapabilities {
    return {
      queryLanguage: "sql",
      // `EXPLAIN (FORMAT JSON)` and nothing else. The strategy in
      // `src/lib/explain/trino-json.ts` builds it for BOTH explain modes, because the
      // two Trino forms are not two renderings of one thing: measured on 476,
      // `EXPLAIN (FORMAT JSON) INSERT …` left the table at 0 rows while
      // `EXPLAIN ANALYZE INSERT …` took it to 1. The background estimate fires on
      // every SELECT a user runs, and this engine's statements reach S3, Iceberg and
      // Hive, so an explain that executes would be a real bill.
      supportsExplain: true,
      explainFormat: "trino-json",
      supportsExternalQueryLimiting: true,
      // In the grammar and live-verified working on the memory connector. Whether it
      // works on THIS catalog is the connector's answer, not the engine's, and the
      // connector says so in its own words. No key, no sequence, no column constraints:
      // reasons on the constant and in `docs/providers/trino.md`.
      createTable: TRINO_CREATE_TABLE,
      // Not a missing feature but a missing key. The inline editor builds
      // `UPDATE <table> SET <col> = <val> WHERE <pk> = <val>`, and Trino declares no
      // primary key for any table in any catalog, so there is no column that
      // identifies one row - an edit would silently rewrite every row that matches.
      supportsInlineRowEdit: false,
      supportsTestDataGeneration: false,
      // `OFFSET m LIMIT n`: Trino refuses the clauses in the other order, so this
      // provider transposes what the shared limiter emitted (`prepareQuery` below).
      supportsResultPagination: true,
      // Trino has START TRANSACTION, but a transaction lives in an HTTP session
      // header this provider does not carry between statements.
      supportsTransactions: false,
      // No `table_constraints`, no `key_column_usage`, no foreign keys in the model at
      // all. An empty relations list is the engine's answer and not the schema's
      // (#414).
      declaresForeignKeys: false,
      supportsMaintenance: true,
      // One operation, and it is a real one: `CALL system.runtime.kill_query` was
      // verified end to end against a running statement. Nothing else in
      // `MaintenanceType` has a Trino analogue the engine itself can promise -
      // `ANALYZE` is in the grammar but every connector decides for itself whether it
      // implements it, and vacuum, reindex, optimize and check belong to storage
      // systems Trino does not own.
      maintenanceOperations: ["kill"],
      // Trino owns no storage and computes no statistics, so the only operation it
      // has is terminating a statement - and that needs the query id the Sessions
      // panel lists, which is neither a table nor a whole database (#496).
      maintenanceOperationSpecs: {
        kill: { label: "Terminate Query", perEntity: false, global: false },
      },
      // Trino's own JDBC URL is `jdbc:trino://host:port/catalog/schema`, and Trino's
      // connection string row (`./connection-string.ts`) has no `paste` to read it. Rather
      // than advertise a field that would reject everything a user pastes, this stays
      // false until that row reads the scheme.
      supportsConnectionString: false,
      // The coordinator's HTTP port, and the same number for TLS: a secured
      // deployment serves on whatever port its operator chose, and inventing a
      // well-known HTTPS port would send credentials somewhere nothing is listening.
      defaultPort: this.dialect.defaultPort,
      // Declared so a later edit of the query generators' default cannot move it:
      // Trino's declaration states no SQL generator forms of its own. Trino quotes identifiers
      // with `"` and a backtick is not a quote character at all in its grammar.
      identifierQuoting: "double",
      // Measured: `SELECT 1;` is a syntax error. The terminator is not in the
      // grammar, so the generators must not emit one.
      statementTerminator: "none",
      schemaRefreshPattern: SCHEMA_REFRESH_PATTERN,
      // TWO levels, and the outer one is not a database (#789). A Trino CATALOG is a
      // named CONNECTOR CONFIGURATION: `iceberg.properties` makes the catalog `iceberg`,
      // and the same cluster reaches an Iceberg lake, a PostgreSQL server and a generated
      // `tpch` dataset side by side, each holding schemas holding objects. The engine's own
      // word for the outer level is "catalog" and for the inner one "schema", which is what
      // the labels say. `information_schema` is PER CATALOG here, so a read against one
      // catalog's copy says nothing whatsoever about another's.
      containerLevels: [
        { id: "catalog", label: "Catalog", labelPlural: "Catalogs" },
        { id: "schema", label: "Schema", labelPlural: "Schemas" },
      ],
      // A catalog alone is an address as well as a catalog and a schema, so every depth up to the
      // declaration is accepted and a longer path is refused (`acceptedContainerShapes()`, #1147).
      containerPathShapes: "prefixes",
      // Four kinds (`objects.ts`), and the two connector-gated ones are declared because
      // the ENGINE has them rather than because every catalog does.
      //
      // NO trigger, NO stored procedure and NO index, because Trino has none of the three
      // anywhere in its model: `information_schema` holds eight views and neither
      // `table_constraints` nor `key_column_usage` is among them, and there is no index
      // catalog at all (#414). A declared kind draws a folder, and a folder for something
      // the engine cannot have is a lie its zero badge makes look like a fact.
      //
      // `hasColumns` on the three RELATION kinds and on `function` never, which is what
      // `describeObject` below already does: it gates on `spec.role !== "relation"` and
      // answers a routine three empty arrays without a round trip. Written literally rather
      // than derived from the role, because the role is the wrong rule for at least one
      // engine (#789) and the conformance contract checks the literal against this
      // provider's own answer instead. One `describeObject` here is the most expensive
      // single read in the fleet at 25.8 ms (the "Hive-native views, and what Phase 1 does with them" section of docs/providers/trino.md), which the tree
      // pays once per row a reader actually expands.
      objectKinds: [
        // A row write reaches whatever the CONNECTOR allows - measured on 476, an INSERT
        // into `memory.app.customers` succeeds while `tpch` answers that its connector does
        // not support modifying table rows. The declaration is about the engine's model, and
        // the connector's own refusal is the better message for the case it cannot.
        {
          id: "table",
          role: "relation",
          label: "Table",
          labelPlural: "Tables",
          acceptsRowWrites: true,
          hasSource: true,
          sourceLanguage: "sql",
          hasColumns: true,
        },
        // No `acceptsRowWrites` on either view kind, measured on 476: an INSERT answers
        // "Inserting into views is not supported" and "Inserting into materialized views is
        // not supported" respectively, on every connector.
        {
          id: "view",
          role: "relation",
          label: "View",
          labelPlural: "Views",
          hasSource: true,
          sourceLanguage: "sql",
          hasColumns: true,
        },
        // Supported by SOME connectors only, Iceberg among them, and declared anyway: the
        // kind exists in the engine's model and `system.metadata.materialized_views` is an
        // engine-level catalog, so a catalog holding none answers an honest 0 rather than a
        // folder for something that cannot exist. The two facts are different and #789's
        // `KindCount` keeps them apart.
        {
          id: "materialized_view",
          role: "relation",
          label: "Materialized View",
          labelPlural: "Materialized Views",
          hasSource: true,
          sourceLanguage: "sql",
          hasColumns: true,
        },
        // Catalog-stored SQL functions, from release 431 and on the Hive and Memory
        // connectors only. Declared because it was CONFIRMED on the build
        // `database-compose.yml` runs: measured on 476, `CREATE FUNCTION
        // memory.app.plus_one(x bigint) RETURNS bigint RETURN x + 1` succeeds and
        // `SHOW FUNCTIONS FROM memory.app` lists it. Leaving the kind out would make a
        // function somebody wrote invisible in the tree, which is a worse absence than an
        // empty folder.
        {
          id: "function",
          role: "routine",
          label: "Function",
          labelPlural: "Functions",
          hasSource: true,
          sourceLanguage: "sql",
          // THE ONE EDITABLE KIND ON THIS ENGINE (#789 Phase 3). Measured on 476: a
          // `CREATE OR REPLACE FUNCTION` with the identity unchanged replaces the addressed
          // overload in place, a FAILED one leaves the previous object byte-identical with no
          // transaction, and the round trip is byte-stable across a spliced apply.
          //
          // `view` is DEFERRED and NOT refused, and the distinction is measured rather than
          // cautious: `CREATE OR REPLACE VIEW` works on 476 and a failed apply leaves the
          // previous view byte-identical too. It is held back because `SECURITY DEFINER` is in
          // the read text although the author never typed it, so an edit round-trips a security
          // principal the reader never chose, and this phase has no test for that consequence
          // class on this engine.
          //
          // UN-DEFERRING `view` IS NOT A ONE-LINE CHANGE, and the second half of the reason is
          // recorded here rather than found later: the build and the post-apply control both read
          // an edited text through `trinoCreateFunctionIdentity`, which takes the first top-level
          // parenthesis pair in the statement as a PARAMETER LIST. A view has none, so that reader
          // answers nonsense or nothing for every view text, and its own docblock spells out both
          // shapes. Whoever flips this flag has to give the identity a view-shaped reading in the
          // same change.
          //
          // `table` and `materialized_view` are REFUSED BY THE ENGINE, measured on the memory
          // connector: `CREATE OR REPLACE TABLE` answers "This connector does not support
          // replacing tables" and `CREATE OR REPLACE MATERIALIZED VIEW` answers "This connector
          // does not support creating materialized views", both `NOT_SUPPORTED` errorCode 13.
          acceptsSourceEdits: true,
        },
      ],
    };
  }

  /**
   * Table and row are already Trino's own words, so only the two maintenance
   * blurbs are rewritten.
   *
   * They must still be strings even though neither operation is offered
   * (`maintenanceOperations` holds `kill` alone), and leaving the inherited copy
   * would promise a user that this panel updates planner statistics and reclaims
   * space - neither of which Trino can do, because it owns neither the statistics
   * nor the storage.
   */
  public override getLabels(): ProviderLabels {
    return {
      ...super.getLabels(),
      analyzeAction: "Table Statistics",
      vacuumAction: "Reclaim Space",
      analyzeGlobalLabel: "Table Statistics",
      analyzeGlobalTitle: "Statistics Belong to the Connector",
      analyzeGlobalDesc:
        "Trino reads the statistics its connectors publish and computes none of its own. Whether a catalog supports ANALYZE is that connector's answer, so nothing runs from here.",
      vacuumGlobalLabel: "Reclaim Space",
      vacuumGlobalTitle: "Trino Owns No Storage",
      vacuumGlobalDesc:
        "Trino is a query engine: the bytes live in the systems its connectors reach, and reclaiming them is done there. Nothing runs from here.",
      // `getSlowQueries()` reads system.runtime.queries, which is the coordinator's own
      // bounded history rather than a persisted store - a different fact from the
      // PostgreSQL extension the panel used to advertise (#463).
      slowQueriesEmptyState:
        "Query stats come from system.runtime.queries, which holds only what this coordinator still remembers.",
    };
  }

  /**
   * The inherited limiter puts the clause in the order Trino refuses.
   *
   * It appends `LIMIT n OFFSET m` for every page after the first, and measured on
   * 476, `SELECT nationkey FROM tpch.sf1.nation LIMIT 3 OFFSET 1` answers
   * `line 1:47: mismatched input 'OFFSET'. Expecting: <EOF>` - Trino's grammar is
   * `[ OFFSET count ] [ LIMIT count ]` and only that way round. The same statement
   * with the clauses swapped returns the rows.
   *
   * So the two clauses are transposed rather than rewritten from scratch: the
   * limiter already decided WHERE the clause goes, which is the hard part (it
   * places it before any trailing comment, and refuses statements whose end cannot
   * be cut), and the exact text it emitted is known here from the numbers it
   * reports.
   *
   * Which occurrence to rewrite is decided by RECONSTRUCTION rather than by
   * position, and that is not defensive: the limiter deliberately inserts the
   * clause BEFORE any trailing comment (#280), so `lastIndexOf` finds the text
   * inside the comment on a statement that quotes its own bound, and `indexOf`
   * finds a subquery's. Exactly one occurrence is the appended one, because
   * removing it - together with the single space the limiter put in front of it -
   * is what yields the original statement back.
   */
  public override prepareQuery(query: string, options: QueryPrepareOptions = {}): PreparedQuery {
    const prepared = super.prepareQuery(query, options);
    if (!prepared.wasLimited || prepared.offset === 0) return prepared;

    const emitted = `LIMIT ${prepared.limit} OFFSET ${prepared.offset}`;
    const transposed = `OFFSET ${prepared.offset} LIMIT ${prepared.limit}`;
    const source = query.trim();
    // Non-null because the limiter built this string by inserting `emitted` into
    // `source`, so one occurrence always reconstructs it.
    const at = occurrencesOf(prepared.query, emitted).findLast(
      (index) => prepared.query.slice(0, index - 1) + prepared.query.slice(index + emitted.length) === source,
    )!;

    return {
      ...prepared,
      query: prepared.query.slice(0, at) + transposed + prepared.query.slice(at + emitted.length),
    };
  }

  // ==========================================================================
  // Validation and lifecycle
  // ==========================================================================

  /**
   * A host is the only requirement.
   *
   * The catalog is NOT required, deliberately. A connection with no catalog still
   * runs every fully qualified statement - `SELECT * FROM tpch.sf1.nation` needs no
   * session catalog at all - and the whole of `system.runtime`, so refusing to
   * connect without one would refuse a connection that works. It also still shows a
   * tree: `listContainers()` lists every catalog and the pin only decides which one is
   * marked `isSessionDefault`, so with none pinned the tree opens nothing (#789).
   */
  public override validate(): void {
    super.validate();
    if (!this.config.host) {
      throw new DatabaseConfigError(`${this.dialect.displayName} requires a host`, this.type);
    }
  }

  public async connect(): Promise<void> {
    let transport: TrinoTransport;
    let caution: QueryWarning | null = null;
    try {
      // A handle that will send an agent's statements never pins the system catalog, whose runtime tables hold the
      // text of every user's queries: the fence refuses a statement that names it, and unqualified names would not.
      if (this.readOnlyProfile && this.config.database?.trim().toLowerCase() === "system") {
        throw new ExecutionProfileError(
          "The agent read-only execution profile needs a Trino connection that pins a catalog other than system: the system catalog's runtime tables hold the text of every user's queries on this server, and a statement's unqualified names would read them. Pin the catalog that holds the data. Nothing was sent.",
          "PROFILE_UNSUPPORTED_TARGET",
        );
      }
      // Constructed inside the guard because the constructor itself refuses one
      // configuration: a password over plain HTTP, which the coordinator rejects
      // with HTTP 401 even when authentication is switched off.
      transport = this.createTransport(this.dialect, this.config, this.egress);
      await transport.query(CONNECT_PROBE_SQL);
      // AFTER the probe, never instead of it: the probe is what proves the
      // coordinator answers, and this check only says more when it did.
      caution = await this.probePinnedCatalog(transport);
      // A handle that will send an agent's statements proves the access control at the open, so a server that lets
      // this user call a pass-through function or manage catalogs is refused before any statement; every call proves
      // it again.
      if (this.readOnlyProfile) await this.proveAgentBoundary(transport, AbortSignal.timeout(AGENT_CHECK_TIMEOUT_MS));
    } catch (error) {
      const failure = error instanceof ExecutionProfileError ? error : this.describeConnectFailure(error);
      this.setError(failure);
      throw failure;
    }

    this.transport = transport;
    this.connectCaution = caution;
    this.setConnected(true);
  }

  /**
   * What the last successful `connect()` cautioned, in the shape the test-connection
   * route reads: the pinned catalog's absence from the cluster, named.
   *
   * `SELECT 1` needs no catalog, which is deliberate (§2.4 of the provider doc), so a
   * connection may pin a catalog the cluster does not have and every later tree read
   * answers "Catalog 'x' not found" without the form ever having said so. This is the
   * form saying so: success, carrying the name.
   */
  public connectWarnings(): QueryWarning[] {
    return this.connectCaution ? [this.connectCaution] : [];
  }

  /**
   * The pinned catalog's absence, or null when there is nothing to say.
   *
   * Null in three cases, each deliberate: no catalog is pinned, the cluster lists the
   * pinned one, or the listing itself was refused - the connect is proven either way,
   * so a cluster that withholds `system.metadata` keeps the behaviour it had rather
   * than gaining a new refusal. The comparison ignores case because the catalog header
   * is an identifier the coordinator folds before resolving it, so a connection pinned
   * `TPCH` reaches the cluster as `tpch`.
   */
  private async probePinnedCatalog(transport: TrinoTransport): Promise<QueryWarning | null> {
    const pinned = this.config.database;
    if (!pinned) return null;

    let rows: TrinoRow[];
    try {
      rows = (await transport.query(TRINO_CATALOG_LIST_SQL)).rows;
    } catch {
      return null;
    }

    const present = rows.some((row) => {
      const name = readObjectIdentifier(row.catalogName);
      return name !== null && name.toLowerCase() === pinned.toLowerCase();
    });
    if (present) return null;
    return {
      message: `Catalog "${pinned}" does not exist on this cluster: the connection works, but the schema reads and queries that rely on the pinned catalog will fail.`,
    };
  }

  public async disconnect(): Promise<void> {
    if (this.transport) {
      await this.transport.close();
      this.transport = null;
    }
    this.runningQueryIds.clear();
    this.setConnected(false);
  }

  private describeConnectFailure(error: unknown): Error {
    const mapped = this.mapTrinoError(error);
    // A refused credential is not a connectivity problem, and saying so would send
    // the user to check their host.
    if (mapped instanceof AuthenticationError || mapped instanceof DatabaseConfigError) return mapped;

    return new ConnectionError(
      `Failed to connect to ${this.dialect.displayName}: ${mapped.message}`,
      this.type,
      this.config.host,
      this.config.port,
    );
  }

  private requireTransport(): TrinoTransport {
    this.ensureConnected();
    // Assigned before setConnected(true) and cleared after setConnected(false), so a
    // connected provider always has one.
    return this.transport!;
  }

  /**
   * The catalog every catalog read resolves against.
   *
   * The connection's `database` field, exactly as a PostgreSQL connection pins one
   * database. A connection that names none has no tree to show, and the reads that
   * need it refuse with that sentence rather than querying every catalog the
   * cluster has - `jmx.current` alone publishes one table per MBean, so the fan-out
   * is unbounded in practice.
   */
  private requireCatalog(): string {
    const catalog = this.config.database;
    if (catalog === undefined || catalog === "") {
      throw new DatabaseConfigError(
        `This connection pins no ${this.dialect.displayName} catalog, so there is no schema to list. Set the catalog on the connection to list its tables. Set a session schema as well to use unqualified table names in queries and Create Table.`,
        this.type,
      );
    }

    return catalog;
  }

  // ==========================================================================
  // Query execution
  // ==========================================================================

  /**
   * One statement.
   *
   * Positional parameters are REFUSED rather than interpolated. Trino does bind
   * them, through `PREPARE`/`EXECUTE` and a prepared-statement header the transport
   * does not send, so this is a bounded gap in the client and not a property of the
   * engine - and running the statement with its placeholders unbound, or splicing
   * the values into the SQL, are both worse than saying so.
   *
   * A write is not special-cased. Whether `INSERT`, `UPDATE` or `DELETE` reaches
   * anything depends on the connector, and its refusal already says which
   * ("This connector does not support modifying table rows"), which is more useful
   * than a message invented here.
   */
  public async query(sql: string, params?: unknown[], queryId?: string): Promise<QueryResult> {
    const transport = this.requireTransport();
    if (params !== undefined && params.length > 0) {
      throw new QueryError(
        `${this.dialect.displayName} binds parameters through PREPARE/EXECUTE, which this client does not send, so positional parameters cannot be used here`,
        this.type,
        sql,
      );
    }

    return this.trackQuery(async () => {
      try {
        const { result, executionTime } = await this.measureExecution(() =>
          transport.query(sql, {
            // Only recorded when the caller brought a token to record it against:
            // without one there is nothing `/api/db/cancel` could name later.
            ...(queryId === undefined ? {} : { onQueryStarted: (id: string) => this.runningQueryIds.set(queryId, id) }),
          }),
        );
        return toQueryResult(result, executionTime);
      } catch (error) {
        throw this.mapTrinoError(error, sql);
      } finally {
        if (queryId !== undefined) this.runningQueryIds.delete(queryId);
      }
    });
  }

  /**
   * One agent statement under the read-only profile.
   *
   * The boundary is the operator's access control: it must refuse this user every catalog's table functions, since a
   * pass-through function runs its text in the catalog's source under the catalog's own credential, outside Trino's
   * read-only transaction, and it must refuse catalog management. The check proves that before every statement, keeping
   * no verdict between calls (`agent-boundary.ts`), and the statement then runs inside a read-only transaction that
   * first lists the catalogs again: a list that differs from the one the check proved is checked again, once, and a
   * list that keeps changing refuses the statement unsent. The transaction is always rolled back. Only one statement
   * whose first keyword is SELECT or WITH is sent (`trinoAgentStatementRefusal`), anything else refused before anything
   * is sent, because a COMMIT, ROLLBACK or START TRANSACTION would end or nest the transaction and SET SESSION, USE,
   * CALL, EXECUTE and PREPARE are not reads.
   *
   * One deadline, the budget's, bounds the check and the statement together; past it the transport stops waiting and
   * cancels the statement on the cluster, which on Trino stops the work. Budgets refuse rather than truncate: the
   * transport stops reading an answer past the row budget or past the byte budget as its rows arrive, and cancels it,
   * and the result is measured against the byte budget again once its rows are keyed by name. Refused outside the
   * profile and for an estimating plan, which the agent does not compose here.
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
      throw new RefusedBeforeSendError("Trino composes no estimating plan for the agent", this.type, sql);
    }
    const fenced = trinoAgentStatementRefusal(sql);
    if (fenced !== null) throw new RefusedBeforeSendError(fenced, this.type, sql);

    return this.trackQuery(async () => {
      const signal = AbortSignal.timeout(budget.statementTimeoutMs);
      const progress = { sent: false };
      const { result, executionTime } = await this.measureExecution(async () => {
        try {
          return await this.runAgentStatement(transport, sql, budget, signal, progress);
        } catch (error) {
          throw this.agentFailure(error, budget, sql, signal, progress.sent);
        }
      });
      return this.readAgentAnswer(result, executionTime, budget, sql);
    });
  }

  /**
   * The check, then the statement in a read-only transaction after the catalog list, checked again if the list moved.
   * `progress.sent` turns true as the statement itself goes out, so a deadline met before then is not told as its own.
   */
  private async runAgentStatement(
    transport: TrinoTransport,
    sql: string,
    budget: ReadOnlyStatementBudget,
    signal: AbortSignal,
    progress: { sent: boolean },
  ): Promise<TrinoQueryResult> {
    for (let attempt = 1; ; attempt += 1) {
      const proven = await this.proveAgentBoundary(transport, signal).catch((error: unknown) => {
        if (error instanceof ExecutionProfileError || signal.aborted) throw error;
        // The environment's failure, not the statement's: the agent must not offer it to the model as one to repair.
        throw new ConnectionError(
          `The agent read-only execution profile's check of the Trino access control could not be read: ${this.mapTrinoError(error).message}`,
          this.type,
          this.config.host,
          this.config.port,
        );
      });
      const answered = await this.inReadOnlyTransaction(transport, signal, async (transactionId) => {
        const listed = await transport.query(TRINO_CATALOG_LIST_STATEMENT, { transactionId, signal });
        if (!sameCatalogs(readTrinoCatalogs(listed), proven)) return null;
        progress.sent = true;
        const result = await transport.query(sql, {
          transactionId,
          signal,
          maxRows: budget.maxResultRows,
          maxRowBytes: budget.maxResultBytes,
        });
        if (result.endedTransaction) {
          throw new QueryError(
            "The server's answer ended the read-only transaction the statement ran in, so the answer is not served",
            this.type,
            sql,
          );
        }
        return result;
      });
      if (answered !== null) return answered;
      if (attempt === AGENT_PROOF_ATTEMPTS) {
        throw new QueryError(
          "The catalogs this user can see changed between the agent read-only execution profile's check of the access control and the statement, twice in a row, so the statement was not sent. Run it again.",
          this.type,
          sql,
        );
      }
    }
  }

  /**
   * The proof of the access control, each of its statements in a read-only transaction of its own under `signal`,
   * since a refused statement aborts the transaction it ran in (capture 03). Answers the catalogs it proved.
   */
  private proveAgentBoundary(transport: TrinoTransport, signal: AbortSignal): Promise<string[]> {
    return proveTrinoAgentBoundary(
      (statement) =>
        this.inReadOnlyTransaction(transport, signal, (transactionId) =>
          transport.query(statement, { transactionId, signal, maxRowBytes: AGENT_CHECK_MAX_ROW_BYTES }),
        ),
      // The probe's catalog carries a fresh suffix each time, so no catalog anyone made can be the one it names.
      randomBytes(12).toString("hex"),
    );
  }

  /**
   * `work` inside a read-only transaction opened for it, rolled back after it whatever it answered. A rollback that
   * fails after `work` failed leaves `work`'s failure to be reported, since that is what the caller asked about and the
   * server ends an abandoned transaction itself; one that fails after `work` answered is reported.
   */
  private async inReadOnlyTransaction<T>(
    transport: TrinoTransport,
    signal: AbortSignal,
    work: (transactionId: string) => Promise<T>,
  ): Promise<T> {
    const transactionId = await transport.beginReadOnlyTransaction(signal);
    let answer: T;
    try {
      answer = await work(transactionId);
    } catch (error) {
      await transport.rollback(transactionId, AbortSignal.timeout(AGENT_ROLLBACK_TIMEOUT_MS)).catch(() => undefined);
      throw error;
    }
    await transport.rollback(transactionId, AbortSignal.timeout(AGENT_ROLLBACK_TIMEOUT_MS));
    return answer;
  }

  /** An agent call's failure in the provider's vocabulary, on its budget where it passed one. */
  private agentFailure(
    error: unknown,
    budget: ReadOnlyStatementBudget,
    sql: string,
    signal: AbortSignal,
    sent: boolean,
  ): Error {
    if (error instanceof ExecutionProfileError || error instanceof QueryError || error instanceof ConnectionError) {
      return error;
    }
    if (error instanceof TrinoAnswerTooLargeError && error.limit === "rows") {
      return new RowBudgetRefusal(
        `${rowBudgetSentence(error.seen, error.cap)}; the answer was not read further and was cancelled on the cluster`,
        this.type,
        sql,
      );
    }
    if (error instanceof TrinoAnswerTooLargeError) {
      return new ByteBudgetRefusal(
        `${byteBudgetSentence(error.seen, error.cap)}; the answer was not read further and was cancelled on the cluster`,
        this.type,
        sql,
      );
    }
    if (signal.aborted) {
      // The check and the catalog list spend the same budget; a deadline met there never reached the statement.
      const outcome = sent
        ? "; the statement Studio had sent was cancelled on the cluster"
        : " while the access control was checked; the statement was not sent";
      return new TimeBudgetRefusal(
        `${TIME_BUDGET_PREFIX}: no answer within ${budget.statementTimeoutMs}ms${outcome}`,
        this.type,
        sql,
      );
    }
    // The server's own refusal of the statement, a table the user may not read included, is the statement's to
    // repair, never a failed sign-in.
    if (error instanceof TrinoTransportError && error.code !== null)
      return new QueryError(error.message, this.type, sql);
    return this.mapTrinoError(error, sql);
  }

  /** The agent's result, or the shared refusal: held to the byte budget once its rows are keyed by name, never cut. */
  private readAgentAnswer(
    result: TrinoQueryResult,
    executionTime: number,
    budget: ReadOnlyStatementBudget,
    sql: string,
  ): QueryResult {
    const answer = toQueryResult(result, executionTime);
    const bytes = measureResultBytes(answer.rows);
    if (bytes > budget.maxResultBytes) {
      throw new ByteBudgetRefusal(byteBudgetSentence(bytes, budget.maxResultBytes), this.type, sql);
    }
    return answer;
  }

  /**
   * Terminate a statement this provider started, named by the CLIENT's token.
   *
   * `false` means one thing only: nothing was ever recorded under this token, so
   * there is nothing here to cancel. `true` means the coordinator ACCEPTED the
   * termination - not that the statement had not already finished, which is
   * unknowable: measured, the coordinator answers a cancellation for a finished
   * statement, and even for an id that never existed, with the same silent success.
   *
   * A failure is swallowed to `false` rather than thrown, matching `postgres.ts`:
   * this is called from a UI affordance whose whole purpose is to stop something,
   * and an error dialog on top of a query that is still running helps nobody.
   */
  public async cancelQuery(queryId: string): Promise<boolean> {
    const trinoQueryId = this.runningQueryIds.get(queryId);
    if (trinoQueryId === undefined || this.transport === null) return false;

    try {
      await this.transport.cancel(trinoQueryId);
      return true;
    } catch (error) {
      this.logError("cancelQuery", error);
      return false;
    }
  }

  /**
   * Normalized transport failure -> the provider error vocabulary, keyed on the
   * CATEGORY the seam reported.
   *
   * The category and never a status code, because on this protocol the status
   * carries nothing: a failed statement is an HTTP 200 with the failure inside the
   * document (measured on a syntax error, a missing table and an unsupported DDL
   * alike). The seam has already resolved that, and has already dropped the
   * multi-kilobyte Java stack the failure document carries beside the message - 19
   * frames and 3.3 KB for the simplest possible typo - keeping only the sentence
   * that locates the fault.
   *
   * Anything that is not a transport failure goes to the shared message-based
   * mapping, exactly as `clickhouse/index.ts` does: a bug in this file's own
   * mapping is not a database error and must not be dressed as one.
   */
  private mapTrinoError(error: unknown, sql?: string): Error {
    if (!(error instanceof TrinoTransportError)) return this.mapError(error, sql);

    switch (error.category) {
      case "auth":
        return new AuthenticationError(error.message, this.type);
      case "unreachable":
        return new ConnectionError(error.message, this.type, this.config.host, this.config.port);
      case "timeout":
        return new TimeoutError(error.message, this.type, this.queryTimeout, sql);
      case "cancelled":
        return new QueryCancelledError(error.message, this.type, sql);
      default:
        // `syntax`, `unknown-object`, `unsupported`, `resources` and `engine` all
        // describe a statement the cluster read and refused, and the engine's own
        // wording is the most useful thing that can be shown for any of them.
        return new QueryError(error.message, this.type, sql);
    }
  }

  /** Run a catalog or monitoring read whose failures should surface as provider errors. */
  private async guarded<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      throw this.mapTrinoError(error);
    }
  }

  // ==========================================================================
  // Schema
  // ==========================================================================

  // ==========================================================================
  // The object surface (#789)
  // ==========================================================================

  /** One catalog read, with Trino's own refusal mapped and the statement carried with it. */
  private async runObjectRows(sql: string): Promise<TrinoRow[]> {
    try {
      const result = await this.requireTransport().query(sql);
      return result.rows;
    } catch (error) {
      throw this.mapTrinoError(error, sql);
    }
  }

  /**
   * Why a function count or listing cannot be answered for a whole catalog.
   *
   * Carried as one sentence because both methods owe the same explanation, and because it
   * is a fact about the ENGINE rather than about this connection: `SHOW FUNCTIONS` takes a
   * schema, and measured on 476 it cannot be wrapped in a subquery, so there is nothing to
   * aggregate over a catalog without one full exchange per schema in it.
   */
  private functionScopeRefusal(): string {
    return `${this.dialect.displayName} lists catalog functions only with SHOW FUNCTIONS FROM <catalog>.<schema>, which takes one schema and cannot be aggregated, so a whole catalog has no function count. Open a schema to see its functions.`;
  }

  /**
   * The containers at `parent`: every catalog the coordinator can reach, or one catalog's
   * schemas.
   *
   * The top level is the CLUSTER's catalog list and not the connection's pinned catalog,
   * which is the whole point of the level here: a Trino catalog is a named connector
   * configuration, so one session addresses an Iceberg lake, a PostgreSQL server and a
   * generated dataset side by side. `requireCatalog()` deliberately does not guard this -
   * a connection that pins no catalog still has a tree, it just has no marked row in it.
   *
   * `system` and `jmx` are listed rather than filtered. Trino publishes no flag that would
   * separate a plumbing catalog from a data one, both are genuinely queryable, and a name
   * denylist is a boundary this repo has already found unmaintainable (#424).
   *
   * Below the last declared level the answer is `[]` rather than a refusal, because
   * "nothing nests under a schema" is a true statement about Trino and not a caller
   * mistake. The depth is `containerDepth()` for the reason standing ruling 5g gives.
   */
  public async listContainers(parent?: readonly string[]): Promise<Container[]> {
    const capabilities = this.getCapabilities();
    const parentPath = parent ?? [];
    // `Container.level` is the index into `containerLevels`, so a container listed under a
    // parent of depth d sits at level d. Derived from the parent rather than written twice
    // as a literal 0 and 1.
    const level = parentPath.length;

    if (level === 0) {
      const rows = await this.runObjectRows(TRINO_CATALOG_LIST_SQL);
      return rows.flatMap((row) => {
        const name = readObjectIdentifier(row.catalogName);
        if (name === null) return [];
        return [{ path: [name], name, level, isSessionDefault: name === this.config.database }];
      });
    }
    if (level >= containerDepth(capabilities)) return [];

    const catalog = parentCatalog(capabilities, parentPath);
    const rows = await this.runObjectRows(trinoSchemaListSql(catalog));
    return rows.flatMap((row) => {
      const name = readObjectIdentifier(row.schemaName);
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
          isSessionDefault: catalog === this.config.database && name === this.config.schema,
        },
      ];
    });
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
   * A FOURTH outcome is not a `KindCount` at all: this method RAISES when a row names a kind
   * the declaration does not hold. That is a defect in this provider rather than an answer
   * about a container, and the three states above have no spelling for it.
   */
  public async countObjects(container: readonly string[]): Promise<Record<string, KindCount>> {
    const capabilities = this.getCapabilities();
    const read = containerRead(capabilities, container);
    const declared = declaredKinds(capabilities);
    const counts = seedZeroCounts(declared);

    const relationKinds = declared.filter((kind) => kind.id !== TRINO_FUNCTION_KIND);
    if (relationKinds.length > 0) {
      const sql = trinoObjectCountsSql(read, findKind(capabilities, TRINO_MATERIALIZED_VIEW_KIND) !== undefined);
      // The catch wraps the READ and nothing else. `applyKindCounts` is deliberately outside
      // it, because its raise is the guard behind TRINO_TABLE_TYPE_KINDS and it must reach
      // the caller as itself: a spelling this provider has no kind for is a DECLARATION
      // defect, and rewriting it as `{ unavailable }` filed that defect in a folder badge
      // and told the reader the engine had refused a read it answered perfectly.
      //
      // It also erased more than it touched. Every relation kind was blanked, so one
      // unmodelled `table_type` from `information_schema` also wiped the materialized-view
      // count, which comes from `system.metadata.materialized_views` on the other arm of the
      // `UNION ALL`. Only the statement failing genuinely loses every relation kind, and
      // that is the one case still caught here.
      let rows: KindCountRow[] | undefined;
      try {
        rows = (await this.runObjectRows(sql)) as unknown as KindCountRow[];
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        for (const kind of relationKinds) counts[kind.id] = { unavailable: reason };
      }
      if (rows !== undefined) applyKindCounts(counts, rows);
    }

    if (findKind(capabilities, TRINO_FUNCTION_KIND) !== undefined) {
      counts[TRINO_FUNCTION_KIND] = await this.countFunctions(read);
    }
    return counts;
  }

  /** One schema's function count, or the engine's reason there is no catalog-wide one. */
  private async countFunctions(read: TrinoContainer): Promise<KindCount> {
    if (read.schema === undefined) return { unavailable: this.functionScopeRefusal() };
    try {
      return { count: (await this.runObjectRows(trinoFunctionListSql(read.catalog, read.schema))).length };
    } catch (error) {
      return { unavailable: error instanceof Error ? error.message : String(error) };
    }
  }

  /**
   * The objects of one kind in one container, names only.
   *
   * Ordering is done here rather than with an `ORDER BY`, so one rule covers four kinds read
   * from three different sources: `information_schema.tables`, `system.metadata` and a
   * `SHOW` statement cannot be given one comparable sort clause, and a code-point sort over
   * the produced PATH is what keeps a catalog-level listing grouped by schema.
   */
  public async listObjects(container: readonly string[], kind: string): Promise<DatabaseObject[]> {
    const capabilities = this.getCapabilities();
    const read = containerRead(capabilities, container);
    // Two questions, asked in order, and only the DECLARATION answers the first. Deciding
    // "is this kind declared" from whether a statement exists would make the two methods
    // disagree, and would report "declares no object kind" about a kind `objectKinds` does
    // declare.
    if (findKind(capabilities, kind) === undefined) {
      throw new QueryError(`${this.dialect.displayName} declares no object kind "${kind}"`, this.type);
    }

    const objects =
      kind === TRINO_FUNCTION_KIND
        ? await this.listFunctions(capabilities, read)
        : await this.listRelations(capabilities, read, kind);

    return objects.sort((left, right) => comparePaths(left.path, right.path));
  }

  /** Every relation of one kind, from whichever catalog publishes that kind. */
  private async listRelations(
    capabilities: ProviderCapabilities,
    read: TrinoContainer,
    kind: string,
  ): Promise<DatabaseObject[]> {
    const sql =
      kind === TRINO_MATERIALIZED_VIEW_KIND ? trinoMaterializedViewListSql(read) : trinoRelationListSql(read, kind);
    const rows = await this.runObjectRows(sql);
    return rows.flatMap((row) => {
      const schema = readObjectIdentifier(row.schemaName);
      const name = readObjectIdentifier(row.objectName);
      if (schema === null || name === null) return [];
      return [listedObject(capabilities, read.catalog, kind, schema, name, name)];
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
  private async listFunctions(capabilities: ProviderCapabilities, read: TrinoContainer): Promise<DatabaseObject[]> {
    if (read.schema === undefined) throw new QueryError(this.functionScopeRefusal(), this.type);

    const schema = read.schema;
    const rows = await this.runObjectRows(trinoFunctionListSql(read.catalog, schema));
    return rows.flatMap((row) => {
      const name = readObjectIdentifier(row[TRINO_FUNCTION_COLUMNS.name]);
      const argumentTypes = row[TRINO_FUNCTION_COLUMNS.argumentTypes];
      if (name === null || typeof argumentTypes !== "string") return [];
      // `path` addresses and `name` labels, and here they differ: the segment carries the
      // overload's argument types and the label stays the bare name a person reads.
      return [
        listedObject(
          capabilities,
          read.catalog,
          TRINO_FUNCTION_KIND,
          schema,
          functionSegment(name, argumentTypes),
          name,
        ),
      ];
    });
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
  public async describeObject(path: readonly string[], kind: string): Promise<ObjectDetail> {
    const capabilities = this.getCapabilities();
    const spec = findKind(capabilities, kind);
    if (spec === undefined) {
      throw new QueryError(`${this.dialect.displayName} declares no object kind "${kind}"`, this.type);
    }

    const read = objectRead(capabilities, spec, path);
    if (spec.role !== "relation") return { path: [...path], columns: [], indexes: [], foreignKeys: [] };

    const sql = trinoObjectColumnsSql(read.catalog, read.schema, read.name);
    const rows = await this.runObjectRows(sql);
    if (rows.length === 0) {
      // Measured: `CREATE TABLE t ()` is a parser error on this engine, so a relation with
      // no column row is a relation that is not there. Answering `{ columns: [] }` would
      // render a dropped table as a table with no columns.
      throw new QueryError(`No column row for ${path.join(".")}`, this.type, sql);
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
  public async describeObjects(container: readonly string[], kind: string, limit?: number): Promise<ObjectDetailBatch> {
    const capabilities = this.getCapabilities();
    const spec = findKind(capabilities, kind);
    if (spec === undefined) {
      throw new QueryError(`${this.dialect.displayName} declares no object kind "${kind}"`, this.type);
    }
    const read = containerRead(capabilities, container);
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
      throw new QueryError(
        `A Trino bulk column read limit must be a positive whole number, received ${limit}`,
        this.type,
      );
    }
    if (spec.role !== "relation") return { details: [] };

    // One row more than the bound, so the read itself says whether it stopped short.
    const bound = limit === undefined ? undefined : limit + 1;
    const targetRows = await this.runObjectRows(trinoObjectTargetSql(read, kind, bound));
    const targets = targetRows.flatMap((row) => {
      const schema = readObjectIdentifier(row.schemaName);
      const name = readObjectIdentifier(row.objectName);
      return schema === null || name === null ? [] : [{ schema, name }];
    });
    // From the READ and never from `targets`, which is what survived `readObjectIdentifier`.
    // A row this cluster answered that cannot be read back would otherwise both drop the
    // object and suppress the flag: the caller would get `limit` details and a claim of
    // completeness while `limit + 1` objects exist.
    const truncated = limit !== undefined && targetRows.length > limit;
    // The extra object the `limit + 1` bound brought back is dropped here, so its rows in
    // the grouping below are simply never read.
    const described = truncated ? targets.slice(0, limit) : targets;

    const columnRows = await this.runObjectRows(trinoBulkColumnsSql(read, kind, bound));
    const grouped = new Map<string, TrinoRow[]>();
    for (const row of columnRows) {
      // A column row with no usable address is not guarded away, it is keyed away: the empty
      // string is a key no TARGET can produce, because a target is only kept when both its
      // segments read as non-empty identifiers. So such a row lands in a group nothing asks
      // for, and the alternative - an explicit `continue` - would be a line no data can
      // reach while raw lcov reports it as covered (standing ruling 5b).
      const key = objectKey(readObjectIdentifier(row.schemaName) ?? "", readObjectIdentifier(row.objectName) ?? "");
      const existing = grouped.get(key);
      if (existing === undefined) grouped.set(key, [row]);
      else existing.push(row);
    }

    const details = described
      .map((target) =>
        objectDetailFromRows(
          listedObject(capabilities, read.catalog, kind, target.schema, target.name, target.name).path,
          grouped.get(objectKey(target.schema, target.name)) ?? [],
        ),
      )
      // Sorted by PATH, which is what every caller joins the two answers on, and not by the
      // name the statement ordered by: that order is the cluster's and decides only which
      // objects a bound keeps.
      .sort((left, right) => comparePaths(left.path, right.path));

    return truncated ? { details, truncated: { limit, reason: callerBoundTruncationReason(limit) } } : { details };
  }

  // ==========================================================================
  // The source read (#789)
  // ==========================================================================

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
   * THE VIEW KIND CARRIES A LIMIT THIS METHOD CANNOT SEE, and the provider doc states it
   * rather than the wire. A Hive-NATIVE view reached through a `hive` connector is not a
   * Trino view at all: what comes back is a MACHINE TRANSLATION of a statement nobody wrote
   * in Trino SQL, and nothing in the reply distinguishes it from a view Trino itself created.
   * That is exactly why `origin` does not claim `stored` for any view here, and why the
   * translation FAILURE - the case where the machine cannot do it - is carried as a REFUSAL
   * with the engine's own sentence instead of being raised.
   *
   * A ROUTINE IS RESOLVED IN TWO STEPS and a relation in one, and the branch is on the
   * declared `role` rather than on the kind id, the rule `CLAUDE.md` states for everything
   * under `src/lib/db`. The reason is a property of a routine rather than of Trino's spelling
   * of one: overloads share a name, so the path's last segment is the disambiguated
   * `plus_one(bigint)` form {@link functionSegment} minted, and `SHOW CREATE FUNCTION` takes
   * the BARE name and answers one row per overload.
   */
  public async readObjectSource(path: readonly string[], kind: string, limit?: number): Promise<ObjectSourceDocument> {
    const capabilities = this.getCapabilities();
    const spec = requireSourceKind(capabilities, kind, { displayName: this.dialect.displayName, type: this.type });

    const read = objectRead(capabilities, spec, path);
    const statement = trinoSourceStatementFor(kind);
    // The bare name and the signature to match, for a routine; the segment itself and no
    // signature for a relation, whose reply is one row.
    const resolved: { name: string; signature?: string } =
      spec.role === "routine" ? await this.resolveOverload(read) : { name: read.name };

    const sql = trinoObjectSourceSql(statement, read.catalog, read.schema, resolved.name);
    let rows: TrinoRow[];
    try {
      // NOT `runObjectRows`, and that is the whole reason this one read is spelled out here.
      // `mapTrinoError` turns everything in the `engine` category into a bare `QueryError`
      // carrying the message alone, which throws away the `errorName` the coordinator sent
      // and leaves an English sentence as the only thing left to branch on. The fault name is
      // what the branch below keys on, so the failure has to reach it unmapped.
      rows = (await this.requireTransport().query(sql)).rows;
    } catch (error) {
      // ONLY the translation failure becomes a refusal. Every other failure is rethrown, so
      // an object that is not there RAISES rather than telling a user its definition cannot
      // be read (design guarantee 6, #789). Measured on 476, the absence sentences are
      // `Table 'memory.app.no_such_table' does not exist` and
      // `Relation 'memory.app.customer_names' is a view, not a table`, both of which name the
      // object and neither of which is a statement about readability.
      const refusal = trinoTranslationRefusal(error);
      // Mapped HERE and not before the check, so a raise still reaches a caller as the
      // provider error every other read answers, with the statement attached.
      if (refusal === undefined) throw this.mapTrinoError(error, sql);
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
      throw new QueryError(`No Trino ${kind} named ${read.name} in ${read.catalog}.${read.schema}`, this.type, sql);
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

    const bounded = applySourceBound(definition, limit);
    return {
      path: [...path],
      kind,
      parts: [
        {
          id: TRINO_SOURCE_PART_ID,
          label: statement.column,
          text: bounded.text,
          language: spec.sourceLanguage,
          // Both are per-kind facts that happen to agree across all four kinds here, and
          // both are written once rather than per branch: every `SHOW CREATE` form answers a
          // statement that runs as given, and none of them is the author's own bytes.
          form: "complete",
          origin: "regenerated",
          ...(bounded.truncated === undefined ? {} : { truncated: bounded.truncated }),
          // THE AFFORDANCE, and it is `{ offered: true }` for every readable function with no
          // pre-flight behind it (#789 Phase 3). That absence is MEASURED and not an oversight:
          // whether an apply is possible here is a per-CATALOG fact, measured on 476 with one of
          // five catalogs taking a function and one taking a view, and the only surface that
          // answers it is trying. So the refusal arrives at APPLY time as `unsupported` carrying
          // the connector's own `NOT_SUPPORTED`, errorCode 13, rather than as a guess at build
          // time that would be wrong in both directions on different catalogs of one cluster.
          //
          // Read off the DECLARATION and never off the kind id, which is the rule for everything
          // under `src/lib/db`: `table` and both view kinds answer no `edit` field at all, which
          // is a different fact from an `offered: false` and is what the pane's predicate reads.
          ...(spec.acceptsSourceEdits === true ? { edit: { offered: true as const } } : {}),
        },
      ],
    };
  }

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
  private async resolveOverload(read: TrinoObjectRead): Promise<{ name: string; signature: string }> {
    const sql = trinoFunctionListSql(read.catalog, read.schema);
    const rows = await this.runObjectRows(sql);
    for (const row of rows) {
      const name = readObjectIdentifier(row[TRINO_FUNCTION_COLUMNS.name]);
      const argumentTypes = row[TRINO_FUNCTION_COLUMNS.argumentTypes];
      if (name === null || typeof argumentTypes !== "string") continue;
      if (functionSegment(name, argumentTypes) === read.name) {
        return { name, signature: trinoArgumentSignature(argumentTypes) };
      }
    }
    throw new QueryError(`No Trino function ${read.name} in ${read.catalog}.${read.schema}`, this.type, sql);
  }

  // ==========================================================================
  // The object edit (#789 Phase 3)
  // ==========================================================================

  /**
   * The `SHOW CREATE FUNCTION` reply for ONE NAME, reduced to the ONE overload the path segment
   * addresses: the statement that read it, the bare name, the signature the row was FOUND by,
   * and that row's own text.
   *
   * ONE WRITER FOR TWO READERS, AND THE TWO READERS ARE BOTH INSIDE THE APPLY: the re-read that
   * `compared` is compared against, and the post-apply verification. THE BUILD IS NOT ONE OF
   * THEM and this docblock said it was until the external review of PR #831 asked (#789, item
   * 6). {@link buildObjectEdit} resolves the overload through {@link resolveOverload} instead,
   * deliberately, and the comment at that call says why: the build resolves the overload the way
   * the pane's own read does, so the object a plan is addressed to is the object the reader was
   * shown.
   *
   * SO THE TWO ROUTES HAVE TO AGREE, and what makes them agree is that
   * {@link trinoFunctionSegmentParts} is the exact inverse of the {@link functionSegment} this
   * provider minted: `resolveOverload` answers the split a live `SHOW FUNCTIONS` row MINTED, and
   * this one answers the split the scan recovers, so they are the same split for any name and
   * any parenthesis-balanced and quote-balanced type list. THAT IS AN ARGUMENT AND NOT A
   * MEASUREMENT, so the suite measures it three ways: the inverse round trip over every function
   * in the fixture, the same round trip over nine shapes the fixture does not hold, and a
   * comparison of the `SHOW CREATE FUNCTION` statement the BUILD sends against the one the APPLY
   * sends, over the whole fixture.
   *
   * WHAT A DRIFT WOULD ACTUALLY COST, measured rather than assumed, because the review called it
   * a silently wrong overload comparison: with the scan mutated to run left to right, a build
   * and an apply that were both correct before answer `conflict` with an EMPTY current text and
   * send NO write at all, against a control on the same drive that answers `applied`. A drift
   * cannot reach a wrong object, because the object it would reach cannot hash to the token the
   * plan carries. It is a false conflict and never a false apply.
   *
   * The overload is addressed from the PATH SEGMENT rather than from a `SHOW FUNCTIONS` round
   * trip, and that is what lets an apply make its re-read its FIRST round trip, which is what
   * `compared` means. The fixture's `we(ird`, `rowparen` and `hard` are what make the round trip
   * non-vacuous.
   *
   * `signature` IS RETURNED RATHER THAN RECOMPUTED BY THE CALLER, because the apply's post-apply
   * verification compares the parameter list the SENT statement declares against the one the
   * addressed row was FOUND by, and two computations of "the addressed signature" that could
   * drift apart would make that comparison answer about nothing.
   *
   * The `SHOW CREATE FUNCTION <name>` reply carries one row per overload of the name, MEASURED
   * on trinodb/trino:476 on 2026-09-14 (container `libredb-trino-t08fix`, host port 18509):
   * `memory.app.plus_one` answers two, and the order is not stable, so the row is found by its
   * parameter list and never by its position.
   */
  private async readOverload(
    path: readonly string[],
    kind: string,
    spec: ObjectKindSpec,
  ): Promise<{ sql: string; name: string; signature: string; definition: string | undefined; overloads: number }> {
    const read = objectRead(this.getCapabilities(), spec, path);
    const parts = trinoFunctionSegmentParts(read.name);
    if (parts === null) {
      // The path segment is not one this provider ever minted. It RAISES rather than refusing,
      // because a refusal reports an engine fact the reader can act on and this is a caller
      // addressing something that cannot exist: every function segment is `name(argumentTypes)`.
      throw new QueryError(
        `A Trino function path segment is name(argumentTypes), received ${JSON.stringify(read.name)}`,
        this.type,
      );
    }
    const statement = trinoSourceStatementFor(kind);
    const sql = trinoObjectSourceSql(statement, read.catalog, read.schema, parts.name);
    const rows = await this.runObjectRows(sql);
    const signature = trinoArgumentSignature(parts.argumentTypes);
    const row = rows.find((candidate) => trinoCreateSignature(candidate[statement.column]) === signature);
    const definition = row?.[statement.column];
    return {
      sql,
      name: parts.name,
      signature,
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

  /**
   * Build the ONE statement that replaces a catalog function's definition (#789 Phase 3).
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
   * word `CREATE`, which `docker/trino-init/01-object-fixture.sql` proves with
   * `mentions_create`, and a `replaceAll` would rewrite the body as well.
   *
   * THERE IS NO PRIVILEGE PRE-FLIGHT AND THAT ABSENCE IS MEASURED. Whether an apply is possible
   * is a per-CATALOG fact on this engine, measured on 476 with one of five catalogs taking a
   * function and one taking a view, so a build-time guess would be wrong in both directions on
   * one cluster. The refusal arrives at apply time as `unsupported`, carrying the connector's own
   * `NOT_SUPPORTED`, errorCode 13.
   *
   * FOUR REFUSALS, IN THIS ORDER, and each one answers before anything is sent.
   */
  public async buildObjectEdit(request: ObjectEditRequest): Promise<ObjectEditBuild> {
    this.ensureConnected();
    const capabilities = this.getCapabilities();
    const spec = requireEditableKind(capabilities, request.kind, {
      displayName: this.dialect.displayName,
      type: this.type,
    });
    if (request.partId !== TRINO_SOURCE_PART_ID) {
      throw new QueryError(
        `A Trino ${spec.label.toLowerCase()} has one source part, "${TRINO_SOURCE_PART_ID}", received "${request.partId}"`,
        this.type,
      );
    }

    const read = objectRead(capabilities, spec, request.path);
    // NOT `readOverload`: the BUILD resolves the overload the way the pane's own read does, so
    // the object a plan is addressed to is the object the reader was shown. `SHOW FUNCTIONS` is
    // the statement that MINTED the segment, and matching against it parses nothing.
    const resolved = await this.resolveOverload(read);
    const statement = trinoSourceStatementFor(request.kind);
    const sql = trinoObjectSourceSql(statement, read.catalog, read.schema, resolved.name);
    const rows = await this.runObjectRows(sql);
    const row = rows.find((candidate) => trinoCreateSignature(candidate[statement.column]) === resolved.signature);
    const definition = row?.[statement.column];
    if (typeof definition !== "string" || definition.trim() === "") {
      // The same fact and the same sentence the source read answers for an absent overload.
      throw new QueryError(
        `No Trino ${request.kind} named ${read.name} in ${read.catalog}.${read.schema}`,
        this.type,
        sql,
      );
    }

    const refuse = (refusal: ObjectEditRefusalClass, sentence: string): ObjectEditBuild => ({
      built: false,
      // `at: { within: "none" }` on every one of them, and it is a fact rather than a default:
      // nothing has been sent, so no engine has reported a position and there is no coordinate to
      // convert. An `outside` here would claim a position was reported and could not be placed.
      refusal: { refusal, sentence, at: { within: "none" } },
    });

    // 1. The read bound. A part the pane could only show TRUNCATED is never editable: submitting
    //    the bounded text back is a truncation dressed as an edit, and it would delete everything
    //    past the bound. The number is core's `EDIT_CHARACTER_LIMIT`, so this refusal and the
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

    // 3. The FIRST TOKEN, which is also where the clause goes. Checked before the first line so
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
    //    the text they are. It compared the FIRST LINE of each side until this was measured, and
    //    a first line is not the identity: MEASURED on trinodb/trino:476 in container
    //    `trino-t32` on host port 18532 on 2026-09-15, the formatter renders an identifier
    //    verbatim, so `CREATE FUNCTION memory.app.nlrow(r ROW("a<newline>b" bigint), y bigint)` is
    //    the server's own text for an object whose parameter list it split across two lines.
    //    Driven end to end through this provider against that container, the first-line check
    //    ACCEPTED `y bigint` edited to `y varchar` below line one, the apply SUCCEEDED, the
    //    outcome was `applied-elsewhere` with `undone: false`, and the schema was left holding a
    //    SECOND `nlrow` that nothing in this product removes.
    //
    //    THE WRAP THE OLD COMMENT NAMED AS UNMEASURED IS NOW MEASURED AND IT DOES NOT HAPPEN: a
    //    function with 200 parameters and deliberately long names answers 11,845 characters on
    //    ONE line on the same container. The formatter has no width. It was the identifier and
    //    not the width that split the header, so the old comment's "fails safe either way" was
    //    true of the population it imagined and false of the one that exists.
    //
    //    {@link trinoCreateFunctionIdentity} is the reader, and it is the same parameter-list scan
    //    the overload resolution and the post-apply verification use, so a build and an apply
    //    cannot disagree about which object a text names.
    //
    //    WHAT THE COMPARISON ACTUALLY IS, written out because the sentences here were wrong about
    //    it until the PR #831 review measured them (item 3). BOTH SIDES ARE `CREATE` TEXTS: the
    //    submitted side is the reader's own bytes and the current side is the identity read out of
    //    `definition`, which is the SERVER'S OWN `SHOW CREATE FUNCTION` output. The path segment is
    //    not one of the two sides; it is only what `address` prints, so the sentence names the
    //    object the way the tree does. Because neither side is a `SHOW FUNCTIONS` cell, the
    //    comparison is NOT the case-folded, whitespace-free and quote-free form that the overload
    //    resolution has to use: it is the form Trino's OWN identifier rules make equal, folding an
    //    undelimited identifier to lower case and keeping a delimited one, and it applies to the
    //    NAME half exactly as it does to the types. That is what makes
    //    `memory.app.PLUS_ONE(x bigint)` and `memory.app."Plus_One"(x bigint)` BUILD against
    //    `memory.app.plus_one`, all three measured in place on 476, where the byte-exact name
    //    comparison this check carried before refused them.
    //
    //    Both identities are shown, because the reader's next action is to put the original one
    //    back or to create the new function deliberately, and neither is possible from a sentence
    //    that only says no. Each side spells its type list the way its own source spelled it,
    //    which is why the refusal can show `ROW("ab" bigint)` beside `row("a b" bigint)`: those
    //    two really are two objects on this engine, and a sentence printing the comparison form
    //    would print one string twice.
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

    const prefix = request.text.slice(0, at);
    const step: ObjectEditStep = {
      text: `${prefix}${TRINO_REPLACE_CLAUSE}${request.text.slice(at)}`,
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
      plan: {
        planVersion: 1,
        planId: randomUUID(),
        issuedAt: new Date().toISOString(),
        connectionFingerprint: await connectionFingerprint(this.config, NO_DECLARED_FIELDS),
        type: this.type,
        path: [...request.path],
        kind: request.kind,
        partId: request.partId,
        strategy: "replace-in-place-statement",
        unit: { medium: "statement", steps: [step] },
        // NONE. The statement is fully qualified by the catalog and schema segments of its own
        // path, so nothing it does depends on a session another borrower of this connection can
        // move.
        session: [],
        // MEASURED on 476: Trino publishes NO readable revision token in any surface this
        // provider can reach, so H3's third state applies and the check is a RE-READ inside the
        // apply, compared byte for byte against this digest. That NARROWS the window and does not
        // close it, because the re-read and the write are two round trips.
        revision: {
          check: "compared",
          token: await sha256Hex(definition),
          basis: "SHOW CREATE FUNCTION",
          scope: "server",
        },
        // NOTHING. A `CREATE OR REPLACE FUNCTION` that keeps the identity replaces the addressed
        // overload and nothing else, measured on 476: the other overloads of the name are
        // untouched and the reply carries them unchanged. The one way to lose something here is a
        // changed ARGUMENT TYPE LIST, which forks, and that is refused by check 4 above and
        // caught again by the post-apply verification rather than warned about.
        consequences: [],
      },
      preimage: { text: definition, language: spec.sourceLanguage },
    };
  }

  /**
   * Send the plan, and NEVER the text again (#789 Phase 3, ruling 1a).
   *
   * THREE ROUND TRIPS AT MOST, IN THIS ORDER, and the order is the whole safety argument:
   *
   * 1. the RE-READ, which is what `compared` means. It is the FIRST thing this method sends, so
   *    nothing else can sit between the comparison and the write. A definition that moved is a
   *    `conflict` and NOTHING is executed.
   * 2. `plan.unit.steps[0].text`, verbatim, with no parameters and no re-derivation. Nothing here
   *    re-reads the object to re-assemble a statement and nothing consults `getCapabilities()`
   *    for anything the plan carries.
   * 3. the POST-APPLY RE-READ, which supplies the NEW revision token, and the verification that
   *    goes with it: whether the object the statement WROTE is the object the plan was
   *    addressed to, asked of the parameter list the sent statement declares and never of
   *    whether the addressed row's RENDERING moved. MEASURED on 476 why that arm is reachable
   *    at all: only the ARGUMENT TYPE LIST forks, a changed return type and a renamed parameter
   *    are replaced in place, so a fork needs an argument-type edit and the build's first-line
   *    check already refuses one. This is the CONTROL that catches a first-line rule this
   *    design got wrong, and `undone` is FALSE because Trino has no transaction to take it back
   *    and this design will not issue a DROP.
   *
   * THIS METHOD OPENS NO TRANSACTION, which on this engine is a statement of fact rather than a
   * prohibition: a Trino catalog function is created outside any transaction the client can hold.
   *
   * A VERDICT THE ENGINE REACHED IS RETURNED AND NEVER THROWN, which is what keeps a deliberate
   * refusal off the 500 path the shipped error mapper would otherwise put it on. That mapper is
   * also why a timeout is `interrupted` here: `mapTrinoError` mints a `TimeoutError` for the
   * `timeout` category and `src/lib/api/errors.ts` answers that 504 `retryable: true`, and a
   * client that retries an apply whose disposition is unknown applies twice.
   */
  public async applyObjectEdit(plan: ObjectEditPlan): Promise<ObjectEditOutcome> {
    this.ensureConnected();
    if (plan.unit.medium !== "statement") {
      // A command unit is not a shape this provider ever issues. It raises rather than refusing,
      // because a refusal reports an engine fact and this is a plan from somewhere else.
      throw new QueryError("A Trino object edit plan carries a statement unit, received a command", this.type);
    }
    const [step] = plan.unit.steps;
    const spec = requireEditableKind(this.getCapabilities(), plan.kind, {
      displayName: this.dialect.displayName,
      type: this.type,
    });
    const started = Date.now();

    const before = await this.readOverload(plan.path, plan.kind, spec);
    const token = plan.revision.check === "unavailable" ? undefined : plan.revision.token;
    const current = before.definition ?? "";
    if (token === undefined || (await sha256Hex(current)) !== token) {
      // H3's diff: the server's own text as the comparison read it, so the reader is shown what
      // is there rather than asked to trust a detector. An absent overload answers the empty
      // string, which is what is there.
      return {
        outcome: "conflict",
        conflict: "object-changed",
        current: { text: current, language: step.language },
        duration: Date.now() - started,
      };
    }

    try {
      await this.requireTransport().query(step.text);
    } catch (error) {
      return this.classifyApplyFailure(step, error, Date.now() - started);
    }

    // THE POST-APPLY VERIFICATION ASKS WHETHER THE ADDRESSED ROW WAS REWRITTEN, NOT WHETHER ITS
    // RENDERING MOVED. It compared the two renderings until this was measured, and that
    // comparison is the SAME SEVERITY 1 DEFECT `6fdcc8bb` repaired on PostgreSQL: the read text
    // is the FORMATTER's canonical output, this file's own build docblock says so, and an edit
    // that differs from the server's bytes and canonicalizes back to them passes the build's
    // byte-identical refusal and then trips a rendering comparison.
    //
    // MEASURED on trinodb/trino:476 on 2026-09-14, container `libredb-trino-t08fix`, host port
    // 18509: with `memory.app.plus_one(x bigint)` in place, `CREATE OR REPLACE FUNCTION
    // memory.app.plus_one(x bigint) RETURNS bigint RETURN ((x  +  1)) -- I reformatted this and
    // added a comment` SUCCEEDED and `SHOW CREATE FUNCTION` came back byte-identical to the
    // pre-image, two rows before and two after. Under the rendering comparison that legitimate
    // in-place apply answered `applied-elsewhere`, which prints "this text does not name
    // plus_one(bigint), so that object was not changed" over a change that landed.
    //
    // WHAT IT ASKS INSTEAD, AND WHY IT IS NOT THE ROW-SET COMPARISON THE REVIEW PROPOSED. The
    // question is "is the object this statement wrote the object the plan was addressed to", and
    // on this engine the only SOUND evidence for it is the parameter list the SENT statement
    // itself declares, read with the same {@link trinoCreateSignature} that FOUND the addressed
    // row. MEASURED on 476: only the ARGUMENT TYPE LIST forks, a changed return type and a
    // renamed parameter are replaced in place, so a statement whose parameter list is the
    // addressed one replaced the addressed one, and a statement whose parameter list is a
    // different one did not.
    //
    // THE CATALOG'S OWN ROW SET WAS TRIED AS THE RULE AND MEASURED UNSOUND IN BOTH DIRECTIONS,
    // which is recorded here because it is the obvious repair and the next reader will propose it
    // again. It is not unused: the control at the end of this method asks it, over the one
    // population where the two readings of the sent text disagree, and the comment there says why
    // that narrowing is what keeps it honest. A fork does ADD a row, MEASURED in this container:
    // two rows for
    // `memory.app.plus_one` before, three after a `CREATE OR REPLACE FUNCTION
    // memory.app.plus_one(x varchar)`, the addressed `(x bigint)` row byte-identical, and the
    // new row FIRST in the reply. But:
    //
    //   * FALSE NEGATIVE, MEASURED through this provider with a hand-built plan on the same
    //     container: with `plus_one(varchar)` ALREADY present, a plan whose statement declares
    //     `(x varchar)` gains NO row, so the row-set question answered `applied` while
    //     `plus_one(bigint)`, the object the plan was addressed to, was never touched and the
    //     reader would have been told their edit landed.
    //   * FALSE POSITIVE, by construction rather than measured: the re-read happens AFTER the
    //     write, so any other session creating another overload of the same NAME in that window
    //     gains a row, and a legitimate in-place apply would be reported as somebody else's
    //     object. That is the same shape of false alarm this whole repair is removing.
    //
    // WHAT THE SENT-STATEMENT QUESTION IS AND IS NOT A CONTROL ON, stated exactly because this
    // comment claimed more than it had (#831 review, item 2). It reads the same bytes the build
    // checked, with the same reader, so it is a control on the PLAN: a plan this provider did not
    // build, or built before somebody else changed the object, is caught here. It is NOT a control
    // on the identity reading itself, and cannot be, because a second reading of the same text by
    // the same code answers the same thing. The question that IS a control on that reading is the
    // engine's row count, asked at the end of this method.
    //
    // `undone` is FALSE because Trino has no transaction to take it back and this design will
    // not issue a DROP. Through the product this arm is a CONTROL and not an everyday outcome:
    // the build's own identity check already refuses an edited identity, so the suite reaches it
    // with a plan built by hand, which is the only way to reach a control on a rule.
    const after = await this.readOverload(plan.path, plan.kind, spec);
    // THE IDENTITY AND NOT THE SIGNATURE ALONE, and the difference is a hole this control had.
    // A signature is the ARGUMENT TYPES, so a statement declaring `plus_two(x bigint)` over a plan
    // addressed to `plus_one(bigint)` compared EQUAL: the addressed row came back unchanged, this
    // method answered `applied`, and the revision token it handed back was the digest of a text
    // the reader's edit never reached. MEASURED on trinodb/trino:476 in container `trino-t32` on
    // host port 18532 on 2026-09-15 that a changed NAME forks exactly as a changed argument type
    // does: `rename_probe2` beside `rename_probe`, two rows where there was one.
    //
    // The comparison is the SENT bytes against the PRE-IMAGE the digest check just accepted, read
    // by the same {@link trinoCreateFunctionIdentity} the build compares with. That is what stops
    // the two from disagreeing about what an identity IS, and it is also exactly why this
    // comparison alone is not a control on the build's rule: the arm below it is.
    const sentStatement = trinoSourceStatementFor(plan.kind);
    // The SENT bytes carry the clause this provider spliced, so their keyword prefix is the one
    // this provider wrote, and the constant is where it comes from: three things already have to
    // agree about those eleven characters and a literal here would be a fourth.
    const wrote = trinoCreateFunctionIdentity(step.text, ["CREATE", TRINO_REPLACE_CLAUSE.trim(), sentStatement.object]);
    const addressed = trinoCreateFunctionIdentity(current, ["CREATE", sentStatement.object]);
    if (wrote === null) {
      // A plan whose statement no header can be read out of at all. It cannot say the addressed
      // object was written and it cannot name what was, so it says the first and omits the second,
      // which is the arm the dialog already renders without a name.
      return { outcome: "applied-elsewhere", undone: false, duration: Date.now() - started };
    }
    if (addressed === null || wrote.key !== addressed.key) {
      return {
        outcome: "applied-elsewhere",
        undone: false,
        // WHAT THE SENT STATEMENT DECLARED, minted in the same shape as the path segment that
        // addresses an overload, so the reader can go to the object that is now there instead of
        // being told only that one is.
        //
        // IT IS THE RENDERING AND NOT THE COMPARISON SIGNATURE, and that distinction is the whole
        // reason {@link TrinoCreateFunctionIdentity} carries both. The signature is lower-cased and has
        // its whitespace and its quotes removed, which is what makes the engine's two renderings
        // of one list comparable and what makes it unreadable: measured with the shipped helper
        // on the fixture's own `hard` shape, a `wrote` built from the signature prints
        // `plus_one(decimal(10,2),array(varchar),row(abigint,bvarchar))`, in which `abigint`
        // names no type Trino will parse, and this prints
        // `plus_one(decimal(10, 2), array(varchar), ROW(a bigint, b varchar))`. The suite pins
        // both halves of that, and pins that the result is an ADDRESS rather than a label:
        // {@link trinoFunctionSegmentParts} takes it apart and the signature it yields is the one
        // the written row would be FOUND by.
        //
        // It is the SENT statement's own rendering, so on the population this arm exists for it
        // is the reader's own bytes rather than the coordinator's. That is the honest thing to
        // show, because those bytes are what created the object being named.
        //
        // THE NAME IS THE DECLARED ONE AND NOT THE ADDRESSED ONE, which the arm above this one is
        // the reason for: on a NAME fork the addressed name is precisely the object that was not
        // written, and printing it here would name the wrong object in the one sentence whose job
        // is to name the right one. It is therefore QUALIFIED, as the statement wrote it, rather
        // than the bare segment the path carries.
        wrote: functionSegment(wrote.name, wrote.argumentTypes.join(", ")),
        duration: Date.now() - started,
      };
    }
    // THE CONTROL ON THE READING ABOVE, and it is a DIFFERENT QUESTION rather than the same one
    // asked twice (#789 Phase 3, PR #831 review item 2). The arm above asks
    // {@link trinoCreateFunctionIdentity}, which is the reader the BUILD refuses with. A control
    // that shares its rule's reading is guaranteed to be blind to exactly the population the rule
    // is blind to, and that is not a theory: MEASURED on trinodb/trino:476 in container
    // `trino-t32r1` on host port 18633 on 2026-09-15, an edit that deleted one space inside a
    // quoted ROW field name forked the catalog, and BOTH the build's check and this one called it
    // an in-place edit, so the reader was told `applied` twice over.
    //
    // So this asks the ENGINE. `SHOW CREATE FUNCTION <name>` answers ONE ROW PER OVERLOAD, both
    // reads above already made that round trip, and a count is the one question about a write that
    // cannot inherit a blind spot from an identity reader: it never reads an identity. If the
    // write ADDED an overload of the addressed name, the statement created an object instead of
    // replacing one, whatever any reading of its text says.
    //
    // IT IS ASKED ONLY WHERE THE TWO READINGS OF THE SENT TEXT DISAGREE, and that condition is
    // what keeps it from lying. The trigger is the BYTE-EXACT identity: the name and the argument
    // types as the statement WRITES them, against the same two read out of the pre-image the
    // digest check just accepted. When they are byte-identical the reader did not touch the header
    // at all, and a row gained in that window is another session's sibling overload, which is an
    // ordinary event this provider must report as `applied` - the test named for it pins that, and
    // it is why the row count is NOT the rule. When they differ the reader DID edit the header and
    // the folding reading called the edit identity-preserving, which on 476 is a parameter rename,
    // a re-quoting or a case change, all measured in place; a gained row there says that reading
    // was wrong about this text.
    //
    // WHAT IT STILL CANNOT TELL APART, said plainly: inside that narrow population a sibling
    // overload created by another session in the window between the two reads is reported as a
    // fork. That is a conjunction of two rare events rather than the everyday false alarm the
    // count-alone rule would be, and the trade is deliberate: the alternative is a control that
    // cannot catch its own rule being wrong, which is the state this repair is removing.
    const exact =
      wrote.name === addressed.name &&
      wrote.argumentTypes.length === addressed.argumentTypes.length &&
      wrote.argumentTypes.every((type, index) => type === addressed.argumentTypes[index]);
    if (!exact && after.overloads > before.overloads) {
      // NOTHING IS NAMED. The sent statement declares the identity the plan addresses, so the only
      // name this arm holds is the addressed object's, and that is precisely the object that was
      // not written: printing it would name the wrong object in the one sentence whose job is to
      // name the right one. The dialog already renders this shape, without a name.
      return { outcome: "applied-elsewhere", undone: false, duration: Date.now() - started };
    }
    // The addressed row's text after the write. It is the EMPTY STRING only when the reply no
    // longer carries the addressed overload at all, which is an out-of-band DROP between the
    // write and this re-read: unmeasured on 476, reported as `applied` because the engine did
    // accept the statement, and the digest of the empty string is then what a later apply
    // compares against and answers `conflict` with an empty current text, which is what is
    // there.
    const written = after.definition ?? "";
    return {
      outcome: "applied",
      // The NEW token, because the one the plan carried is by definition the OLD one and a client
      // that re-applied with it would be told the object had not moved.
      revision: {
        check: "compared",
        token: await sha256Hex(written),
        basis: "SHOW CREATE FUNCTION",
        scope: "server",
      },
      duration: Date.now() - started,
    };
  }

  /**
   * One coordinator failure, turned into the outcome arm it IS (#789 Phase 3).
   *
   * The CATEGORY decides, from {@link TRINO_APPLY_VERDICT}, and a category not in the table is
   * `definition` with the engine's own sentence rather than a guess. The category and not the
   * integer errorCode, because the transport drops the integer deliberately (its own docblock
   * says it is the less stable of the two) and keeps the stable fault NAME, which is what
   * `refusal.code` carries as DATA.
   *
   * A failure that is not a transport failure at all is not a verdict the engine reached: the
   * statement was sent and its answer never arrived, so it is `interrupted` with
   * `committed: "unknown"`, and a client that retried on it would apply twice.
   */
  private classifyApplyFailure(step: ObjectEditStep, error: unknown, duration: number): ObjectEditOutcome {
    if (!(error instanceof TrinoTransportError)) {
      return {
        outcome: "interrupted",
        committed: "unknown",
        sentence: error instanceof Error ? error.message : String(error),
        duration,
      };
    }
    const verdict = TRINO_APPLY_VERDICT[error.category];
    if (verdict === "interrupted") {
      return { outcome: "interrupted", committed: "unknown", sentence: error.message, duration };
    }
    return {
      outcome: "refused",
      refusal: {
        refusal: verdict ?? "definition",
        sentence: error.message,
        ...(error.code === null ? {} : { code: error.code }),
        // THE WHOLE CONVERSION AND NOT A SUBTRACTION OF ELEVEN. `errorLocation` is 1-based on both
        // axes and points into the text that was SENT, and the splice is on LINE 1 only: measured
        // on 476, a `RETURN nope` body error answers `line 3:8` BOTH bare and spliced. Resolving
        // to an offset and handing that to `userPositionOf` subtracts the splice exactly where the
        // splice is, and answers `outside` for a coordinate that lands inside the clause this
        // product wrote. An uncorrected coordinate is silently CLAMPED by Monaco rather than
        // rejected, so nothing downstream catches this being wrong.
        at: this.refusalPosition(step, error.location),
      },
      duration,
    };
  }

  /** Where a coordinator location lands in the reader's own text, or that it lands nowhere. */
  private refusalPosition(step: ObjectEditStep, location: { line: number; column: number } | null) {
    if (location === null) return { within: "none" } as const;
    const offset = trinoSentOffsetOf(step.text, location.line, location.column);
    return offset === null ? ({ within: "outside" } as const) : userPositionOf(step, offset);
  }

  // ==========================================================================
  // Monitoring
  // ==========================================================================

  public async getOverview(): Promise<DatabaseOverview> {
    const transport = this.requireTransport();
    const catalog = this.requireCatalog();
    return this.guarded(() => readOverview(transport, catalog));
  }

  public async getPerformanceMetrics(): Promise<PerformanceMetrics> {
    const transport = this.requireTransport();
    return this.guarded(() => readPerformanceMetrics(transport));
  }

  public async getSlowQueries(options: { limit?: number } = {}): Promise<SlowQueryStats[]> {
    const transport = this.requireTransport();
    return this.guarded(() => readSlowQueries(transport, options));
  }

  public async getActiveSessions(options: { limit?: number } = {}): Promise<ActiveSessionDetails[]> {
    const transport = this.requireTransport();
    return this.guarded(() => readActiveSessions(transport, options));
  }

  /**
   * The tables that published statistics, or an ABSENT panel with the reason.
   *
   * An empty array here has four causes and only one of them is a measurement (see
   * `TrinoTableStatsReading`). Two of the other three used to render as an empty table,
   * which claims the engine answered "no tables" - measured 2026-08-25 against Trino 476,
   * the jmx catalog holds 379 tables in schema `current` and a 20-table random sample
   * of them answered SHOW STATS with an empty row_count (0 of 20 non-null; the jmx
   * connector supplies no statistics at all), so that panel reported nothing about a
   * catalog full of data.
   *
   * The fourth (#515) used to render as something worse than an empty table: a scope
   * holding more tables than one pass describes was silently CUT to the first 25, and
   * `TableStats[]` has no field in which the cut could have been declared, so the panel
   * and the agent's curated reading both published 25 as the count. It is now refused
   * with the number of tables the scope really holds.
   */
  public async getTableStats(options: { schema?: string } = {}): Promise<TableStats[]> {
    const transport = this.requireTransport();
    const catalog = this.requireCatalog();
    const reading = await this.guarded(() => readTableStats(transport, catalog, options));
    if (reading.refusal !== undefined) throw new QueryError(reading.refusal, this.type);

    return reading.tables;
  }

  /**
   * Empty, and it asks the cluster nothing.
   *
   * No index object exists in any Trino catalog, so there is no statement to send
   * and no connection to require: the answer cannot vary with either. The schema
   * tree reports the same thing from the other side, with `indexes: []`.
   */
  public getIndexStats(): Promise<IndexStats[]> {
    return Promise.resolve(readIndexStats());
  }

  public async getStorageStats(): Promise<StorageStats[]> {
    const transport = this.requireTransport();
    return this.guarded(() => readStorageStats(transport));
  }

  public async getHealth(): Promise<HealthInfo> {
    const transport = this.requireTransport();
    const catalog = this.requireCatalog();
    return this.guarded(() => readHealth(transport, catalog));
  }

  // ==========================================================================
  // Maintenance
  // ==========================================================================

  /**
   * One operation, and it is the only one the engine itself can promise.
   *
   * `kill` takes the query id the sessions panel shows. Every other
   * `MaintenanceType` is refused with the reason rather than mapped onto the
   * nearest-looking statement: `analyze` exists in the grammar but every connector
   * decides for itself whether it implements it (measured, the memory connector
   * answers `This connector does not support analyze`), and vacuum, reindex,
   * optimize and check all describe storage that belongs to a system Trino only
   * reads.
   *
   * The engine's `NOT_FOUND` for an id that no longer exists is deliberately NOT
   * swallowed here, unlike in `cancelQuery`: a user who typed a query id into a
   * maintenance panel has asked a direct question, and "that statement is not
   * running" is the answer.
   *
   * `container` is deliberately ignored: the only operation this provider performs is
   * `kill`, whose target is a query id rather than an object inside any namespace (#772).
   */
  public async runMaintenance(type: MaintenanceType, target?: string, _container?: string): Promise<MaintenanceResult> {
    const transport = this.requireTransport();

    if (type !== "kill") {
      throw new QueryError(
        `${this.dialect.displayName} has no "${type}" operation. It owns no storage to reclaim and computes no statistics of its own - both belong to the connector behind each catalog - so the only maintenance it can perform is terminating a running statement.`,
        this.type,
      );
    }

    if (target === undefined || target === "") {
      throw new QueryError(
        `Terminating a statement needs its query id, which the Sessions panel lists for every statement in flight.`,
        this.type,
      );
    }

    const { executionTime } = await this.measureExecution(() =>
      this.guarded(() => transport.query(trinoKillQuerySql(target, KILL_MESSAGE))),
    );

    return {
      success: true,
      executionTime,
      // "Asked the cluster to terminate", not "terminated": the procedure returns as
      // soon as the coordinator has accepted the request, and the target's own
      // exchange is what observes the `ADMINISTRATIVELY_KILLED` failure.
      message: `Asked ${this.dialect.displayName} to terminate ${target}.`,
    };
  }
}

/**
 * The `trino` provider build, which the legacy adapter's open loads through the generated legacy provider index and
 * calls with the connection's copy, the options, the build context and core's host: it constructs a `TrinoProvider`,
 * unconnected.
 */
export const TRINO_LEGACY_PROVIDER: LegacyProviderBuild = (connection, options, context) =>
  new TrinoProvider(connection, options, context);
