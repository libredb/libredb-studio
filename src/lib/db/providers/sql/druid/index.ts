/**
 * Apache Druid Database Provider (issue #265)
 *
 * SQL over Druid's HTTP query endpoint with no runtime dependency: every
 * statement, catalog read and metric goes through the DruidTransport seam, so
 * this file never names a request field, a header row or an envelope field, and
 * `seam-guard.test.ts` fails the build if it starts to. The wire lives in
 * `http-transport.ts`; the catalog and `sys` reads live in `introspect.ts`.
 *
 * It extends `SQLBaseProvider` rather than `BaseDatabaseProvider` because the
 * dialect really is standard on the points the shared helpers care about -
 * double-quoted identifiers and `LIMIT n OFFSET m` are both correct Druid SQL
 * (live-verified on 37.0.0). Only `prepareQuery()` is overridden, for the one trap below.
 *
 * Five live-verified behaviours shape almost everything here, and each one
 * produces a wrong answer or a hard failure if forgotten:
 *
 * - `OFFSET n` with no `LIMIT` is the one statement the shared limiter breaks:
 *   `... OFFSET 2 LIMIT 3` is a 400, "'OFFSET start LIMIT count' is not allowed
 *   under the current SQL conformance level". Such a statement is left alone.
 * - The HTTP status misclassifies, in BOTH directions. `SELECT 1/0` is a 500 for
 *   an ordinary typo, so failures are classified by the CATEGORY Druid reports
 *   and never by the status.
 * - Druid SQL has no statement that mutates: `UPDATE` and `DELETE` are not in the
 *   grammar and `INSERT`/`REPLACE` need the MSQ task engine. None of them is
 *   special-cased - the server's own message already names the alternative.
 * - There is no maintenance operation SQL can reach, and no `sys.queries` catalog
 *   to read a cancellable query id from, so `supportsMaintenance` is false.
 * - Positional parameters really execute, unlike ClickHouse (#264), so
 *   `query(sql, params)` binds them rather than refusing them.
 * - Agent statements (`queryReadOnly`) run only on a handle opened under the agent read-only profile, under the
 *   native engine, which refuses every write on the SQL endpoint, proven before every statement, and only one SELECT
 *   is sent (`agent-boundary.ts`).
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
import { requireEgressDecision } from "@/lib/db/http/egress-policy";
import { analyzeQuery } from "@/lib/db/utils/query-limiter";
import {
  assertReadOnlyBudget,
  byteBudgetSentence,
  measureResultBytes,
  rowBudgetSentence,
  TIME_BUDGET_PREFIX,
} from "@/lib/db/read-only-budget";
import {
  DRUID_UNREADABLE_PLAN_REFUSAL,
  druidAgentExplainStatement,
  druidAgentPlanMessage,
  druidAgentReachRefusal,
  druidAgentStatementRefusal,
  verifyDruidAgentEngine,
} from "./agent-boundary";
import { DruidHttpTransport } from "./http-transport";
import {
  getActiveSessions as readActiveSessions,
  getHealth as readHealth,
  getIndexStats as readIndexStats,
  getOverview as readOverview,
  getPerformanceMetrics as readPerformanceMetrics,
  getSlowQueries as readSlowQueries,
  getStorageStats as readStorageStats,
  getTableStats as readTableStats,
} from "./introspect";
import {
  countObjects,
  describeObject,
  describeObjects,
  DRUID_CONTAINER_LEVELS,
  DRUID_OBJECT_KINDS,
  listContainers,
  listObjects,
} from "./objects";
import {
  DruidAnswerTooLargeError,
  DRUID_CLIENT_DEADLINE_GRACE_MS,
  DRUID_TRANSPORT_FAILURE,
  type DruidQueryResult,
  type DruidTransport,
  DruidTransportError,
} from "./transport";

// ============================================================================
// Constants
// ============================================================================

/**
 * The cheapest statement Druid will answer, used to prove the cluster at connect
 * time rather than at the user's first query.
 *
 * Live-verified as valid: Druid plans it against a one-row inline datasource and
 * names the column `EXPR$0`. It needs no datasource, so it also succeeds on a
 * cluster that has not ingested anything yet.
 */
const CONNECT_PROBE_SQL = "SELECT 1";

/**
 * How much longer the client waits than the deadline it asked the server to
 * honour.
 *
 * The two deadlines are not duplicates (the #264 lesson): the server-side one is
 * what actually frees the cluster's resources, but it only starts counting once
 * the statement was accepted, so it cannot bound a stalled connect, a TLS
 * handshake, or a response body that stops arriving part-way. The client one is
 * therefore deliberately the LATER of the two - a client that gave up first would
 * abandon a query that is still running and report a bare abort instead of the
 * 504 Druid was about to send, with its category and its message.
 *
 * Re-exported from the seam rather than declared here: the introspection reads set
 * the same pair of deadlines and once used the same value for both, which lost that
 * race on every slow catalog read. One definition is what keeps them in step.
 */
const CLIENT_DEADLINE_GRACE_MS = DRUID_CLIENT_DEADLINE_GRACE_MS;

/** The deadline of the engine check at the open of a handle that sends statements, and of each check's probe. */
const AGENT_CHECK_TIMEOUT_MS = 15000;

/** The most bytes the answer to the engine check's probe may hold: a refusal. */
const AGENT_CHECK_MAX_BYTES = 65536;

/**
 * Bytes an agent statement's answer may hold past twice its byte budget: the three header rows and the server's own
 * punctuation. Past this cap the transport stops reading and the call is refused on the byte budget; under it, the
 * rows themselves are measured against the budget.
 */
const AGENT_ENVELOPE_BYTES = 65536;

/** How long the cancel of a statement past its deadline may take, on a deadline of its own. */
const AGENT_CANCEL_TIMEOUT_MS = 5000;

// ============================================================================
// Pure helpers
// ============================================================================

/**
 * The neutral transport result as the grid's row contract.
 *
 * Three things this does NOT do, each deliberate:
 *
 * - No mutation count to fall back on. Druid SQL has no statement that mutates,
 *   so the row count is the number of rows returned and a second number would
 *   always be zero - which reads as "nothing changed" rather than "impossible".
 * - No fallback duration. The endpoint reports no timing whatsoever (no field in
 *   the body, nothing in the response metadata), so the transport's measurement
 *   of the exchange is the only number in existence; there is no server-reported
 *   value it could be preferred over.
 * - No renaming of the declared columns. They arrive already unique, so a
 *   duplicated output name reaches the grid as `name` and `name (2)` instead of
 *   overwriting - which is exactly what the wire format was chosen for.
 */
function toQueryResult(result: DruidQueryResult): QueryResult {
  // The SQL type is the half a column may be LABELLED with (#273). The native
  // type is carried beside it through the seam and stops here on purpose: it lies
  // for an expression - `CURRENT_TIMESTAMP` is native LONG for an ISO string,
  // `(1 = 1)` is native LONG for `true` - so putting it on screen would describe
  // a column as something it is not. An empty map means the payload declared no
  // types, which stays absent rather than shipping a `{}`.
  const columnTypes = result.sqlTypes ?? {};
  const warnings = incompleteResultWarning(result.unavailableSegments);

  return {
    rows: result.rows,
    fields: result.fieldNames ?? [],
    rowCount: result.rows.length,
    executionTime: Math.round(result.executionTimeMs),
    ...(Object.keys(columnTypes).length > 0 ? { columnTypes } : {}),
    ...(warnings ? { warnings } : {}),
  };
}

/**
 * The notice a partial answer deserves, or null when the answer was whole.
 *
 * Druid serves a query over unreachable segments as an ordinary success: the
 * status is 200, the rows arrive, and part of the data is not in them. Nothing
 * downstream can detect that - a short row set is indistinguishable from a
 * correct one - so the fact is stated in words here rather than left to the grid
 * to infer.
 *
 * A null count is NOT a warning: it means the answer said nothing about
 * availability, and inventing a caveat for every such answer would train users to
 * ignore the ones that mean something.
 */
function incompleteResultWarning(unavailableSegments: number | null): QueryWarning[] | null {
  if (unavailableSegments === null || unavailableSegments === 0) return null;

  const [segment, was] = unavailableSegments === 1 ? ["segment", "was"] : ["segments", "were"];
  return [
    {
      message: `This result is incomplete: ${unavailableSegments} ${segment} of the queried data ${was} unavailable.`,
    },
  ];
}

// ============================================================================
// Druid Provider
// ============================================================================

export class DruidProvider extends SQLBaseProvider {
  private transport: DruidTransport | null = null;

  /**
   * Whether this provider was opened to send an agent's statements: under an execution profile (`readOnly`) whose
   * acquisition calls `queryReadOnly` (`sendsStatements`). Only then does the open prove the native engine
   * (`verifyDruidAgentEngine` in `agent-boundary.ts`) and does `queryReadOnly` answer. The operations profile sends no
   * statement, so plan mode keeps grounding with no probe sent.
   */
  private readonly readOnlyProfile: boolean;

  /** The egress decision the factory built this provider with, handed to the transport the open builds. */
  private readonly egress: EgressDecision | undefined;

  /**
   * `createTransport` is the test seam of the transport the open builds: the factory passes three arguments, so a
   * real connection always builds the HTTP one, with the egress decision the provider was built with; built without
   * one, the HTTP transport is refused by name (`requireEgressDecision`) before any request.
   */
  constructor(
    config: DatabaseConnection,
    options: ProviderOptions = {},
    execution: ProviderBuildContext = {},
    private readonly createTransport: (
      config: DatabaseConnection,
      egress: EgressDecision | undefined,
    ) => DruidTransport = (connection, egress) => new DruidHttpTransport(connection, requireEgressDecision(egress)),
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
      explainFormat: "druid-native",
      supportsExternalQueryLimiting: true,
      // Not merely unimplemented: CREATE is not in Druid's grammar at all.
      // Live-verified, `CREATE TABLE t (id BIGINT)` answers 400 "Incorrect syntax
      // near the keyword 'CREATE' at line 1, column 1" and the parser lists the
      // statements it expected, with no form of CREATE among them. A datasource
      // comes into existence by being ingested into. So this provider declares no
      // `createTable`.
      // Same class of answer as CREATE, for the same reason: `UPDATE t SET ...` is
      // rejected with `Unsupported SQL statement [UPDATE]`. Druid SQL has no
      // row-level DML at all - a datasource changes through ingestion.
      supportsInlineRowEdit: false,
      supportsTestDataGeneration: false,
      // `LIMIT n OFFSET m` from the shared limiter; Druid SQL accepts both clauses.
      supportsResultPagination: true,
      // Druid SQL has no DML at all, so nothing to wrap.
      supportsTransactions: false,
      // Druid SQL has no constraints — no primary key either, which is why
      // `isPrimary` is hardwired false in the introspection. A datasource cannot
      // reference another one, so an empty relations list is the engine and not the
      // schema (#414).
      declaresForeignKeys: false,
      // Nothing in MaintenanceType has a Druid analogue reachable from SQL:
      // compaction and retention are Coordinator and task concerns, and `kill` is
      // impossible for a second reason - there is no `sys.queries` catalog, so
      // there is nowhere honest for a user to read a cancellable query id from.
      supportsMaintenance: false,
      maintenanceOperations: [],
      // Druid's SQL endpoint has no URI convention (its JDBC driver addresses
      // Avatica instead), and `http://` / `https://` are already claimed by
      // ClickHouse in the shared parser. There is nothing for a user to paste.
      supportsConnectionString: false,
      // The Router's port. The Broker on 8082 serves the identical endpoint and
      // needs no different configuration (live-verified); the Router is the
      // default only because it also fronts the console.
      defaultPort: 8888,
      // The only two statements that can change a datasource. The native engine
      // rejects both, so in practice a query never refreshes the schema - which is
      // correct: a Druid schema changes through ingestion, not through the editor.
      schemaRefreshPattern: "\\b(INSERT|REPLACE)\\b",
      // The object model (#789). One schema level and three kinds, declared in
      // `objects.ts` beside the statements that read them. Five kinds are ABSENT
      // rather than declared empty - view, materialized view, function, procedure,
      // trigger - because `CREATE` is not in Druid's grammar in any form, so the tree
      // draws no folder for any of them.
      containerLevels: DRUID_CONTAINER_LEVELS,
      // Only the declared depth is an address: a partial path would leave a level unbound and
      // answer an empty folder. Read through `acceptedContainerShapes()` (#1147).
      containerPathShapes: "exact",
      objectKinds: DRUID_OBJECT_KINDS,
    };
  }

  /**
   * Datasource is the Druid word for a table, and the sidebar is where a user
   * meets it.
   *
   * Everything else is inherited on purpose. A Druid row IS a row, so renaming it
   * would only make the grid speak a dialect the cluster does not. The maintenance
   * labels barely matter here - `supportsMaintenance` is false, so the Maintenance
   * panel offers nothing - and they must still be strings, so they stay as they are
   * rather than naming operations that do not exist.
   */
  public override getLabels(): ProviderLabels {
    return {
      ...super.getLabels(),
      entityName: "Datasource",
      entityNamePlural: "Datasources",
    };
  }

  /**
   * The inherited limiter is right for every statement but one.
   *
   * It appends `LIMIT n` at the very END, and Druid rejects `OFFSET n LIMIT n`
   * outright: live-verified, `SELECT id FROM libredb_demo OFFSET 2 LIMIT 3`
   * answers 400 "'OFFSET start LIMIT count' is not allowed under the current SQL
   * conformance level". So a statement that ends in an OFFSET with no LIMIT is
   * returned untouched, and the bias has to be "do not rewrite" for the same
   * reason as ClickHouse's trailing-clause case: rewriting wrongly fails the
   * query outright, while leaving it alone only returns more rows than asked for.
   *
   * `analyzeQuery` rather than a regex of this file's own: it already reads the
   * end of the statement - so the terminating semicolon and any trailing comment
   * are outside what its probes see, which is what makes
   * `SELECT ... OFFSET 2 -- paged` refuse here with no edit to this file (#280) -
   * and it already distinguishes the OFFSET that follows a
   * LIMIT (which is the ordinary paginated form, and which the limiter leaves
   * alone anyway) from the OFFSET that stands alone.
   */
  public override prepareQuery(query: string, options: QueryPrepareOptions = {}): PreparedQuery {
    const prepared = super.prepareQuery(query, options);
    const parsed = analyzeQuery(query, this.type);
    if (!parsed.hasOffset || parsed.hasLimit) return prepared;

    return { ...prepared, query, wasLimited: false };
  }

  // ==========================================================================
  // Validation and lifecycle
  // ==========================================================================

  /**
   * A host is the only requirement.
   *
   * No database is asked for, and the field is ignored even when the connection
   * form sets one: `INFORMATION_SCHEMA.SCHEMATA` reports exactly one catalog,
   * always named `druid`, so there is nothing to select. No connection string is
   * accepted either - see `supportsConnectionString`.
   */
  public override validate(): void {
    super.validate();
    if (!this.config.host) {
      throw new DatabaseConfigError("Druid requires a host", this.type);
    }
  }

  public async connect(): Promise<void> {
    const transport = this.createTransport(this.config, this.egress);

    try {
      // The cheapest statement there is, sent here so a wrong port, a proxy in
      // front of the Broker, a Druid process that is not the query endpoint and a
      // rejected credential all surface while the user is still looking at the
      // connection form rather than at their first query.
      await transport.query(CONNECT_PROBE_SQL, this.deadlines());
      // A handle that will send an agent's statements proves the native engine at the open, so a server that does not
      // refuse a write is refused before any statement; every call proves it again.
      if (this.readOnlyProfile) await this.verifyAgentEngine(transport, AbortSignal.timeout(AGENT_CHECK_TIMEOUT_MS));
    } catch (error) {
      await transport.close();
      const failure = error instanceof ExecutionProfileError ? error : this.describeConnectFailure(error);
      this.setError(failure);
      throw failure;
    }

    this.transport = transport;
    this.setConnected(true);
  }

  public async disconnect(): Promise<void> {
    if (this.transport) {
      await this.transport.close();
      this.transport = null;
    }
    this.setConnected(false);
  }

  private describeConnectFailure(error: unknown): Error {
    const mapped = this.mapDruidError(error);
    // A rejected credential is not a connectivity problem, and saying so would
    // send the user to check their host.
    if (mapped instanceof AuthenticationError || mapped instanceof DatabaseConfigError) return mapped;

    return new ConnectionError(
      `Failed to connect to Druid: ${mapped.message}`,
      this.type,
      this.config.host,
      this.config.port,
    );
  }

  private requireTransport(): DruidTransport {
    this.ensureConnected();
    // Assigned before setConnected(true) and cleared after setConnected(false),
    // so a connected provider always has one.
    return this.transport!;
  }

  /**
   * Both halves of the deadline the provider advertises, for one statement.
   *
   * Set together everywhere, because either alone leaves a real hang unbounded:
   * without the server's own deadline an abandoned query keeps burning cluster
   * resources, and without the client's the body read is unbounded no matter what
   * the server promised.
   */
  private deadlines(): { timeoutMs: number; clientDeadlineMs: number } {
    return {
      timeoutMs: this.queryTimeout,
      clientDeadlineMs: this.queryTimeout + CLIENT_DEADLINE_GRACE_MS,
    };
  }

  // ==========================================================================
  // Query execution
  // ==========================================================================

  /**
   * One statement, with its parameters bound.
   *
   * Unlike ClickHouse (#264), whose HTTP interface binds named parameters only
   * and whose provider therefore refuses positional ones, `?` placeholders really
   * execute on Druid (live-verified), so a parameterized statement is a
   * first-class case here. An unmappable value is refused by the transport before
   * anything leaves the process - sending something the server would misread is
   * worse than failing.
   *
   * A write is not special-cased. `UPDATE` and `DELETE` are not in Druid's
   * grammar and `INSERT`/`REPLACE` are rejected by the native engine, and in each
   * case the server's own message names both the reason and the alternative
   * ("consider using MSQ"), which is more useful than anything substituted here.
   */
  public async query(sql: string, params?: unknown[]): Promise<QueryResult> {
    const transport = this.requireTransport();

    return this.trackQuery(async () => {
      try {
        const result = await transport.query(sql, { ...this.deadlines(), parameters: params ?? [] });
        return toQueryResult(result);
      } catch (error) {
        throw this.mapDruidError(error, sql);
      }
    });
  }

  /**
   * One agent statement under the read-only profile.
   *
   * The boundary is the engine's: under the native engine the SQL endpoint refuses every INSERT, REPLACE, UPDATE,
   * DELETE, MERGE and DDL statement and every read of EXTERN, whoever asks, and the check proves the server is such a
   * server before every statement, keeping no verdict between calls (`agent-boundary.ts`). Only one statement whose
   * first keyword is SELECT or WITH is sent (`druidAgentStatementRefusal`), anything else refused before anything is
   * sent, because a SET before a statement would select another engine and replace the request's query id.
   *
   * The statement goes out on a request of its own (`DruidTransport.agentQuery`) under the native engine, a fresh
   * query id and the budget's timeout on the server, and nothing a previous request named. One deadline, the
   * budget's, bounds the check and the statement together. The server stops the statement at its own timeout; past the
   * deadline the client stops waiting and cancels the statement's id. A statement the data servers compute stops at
   * the cancel, while one the Broker computes itself, over inline data, keeps running to its end (capture 03), so the
   * cancel ends the wait, and the work only there.
   *
   * Budgets refuse rather than truncate: an answer past twice the byte budget and its envelope is not read further
   * and its query id is cancelled, and a result past the row or the byte budget is refused. Rows are counted once the
   * byte-capped answer is read, so the byte cap is what bounds a result of many small rows. Refused outside the profile and for an estimating plan,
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
      throw new RefusedBeforeSendError("Druid composes no estimating plan for the agent", this.type, sql);
    }
    const fenced = druidAgentStatementRefusal(sql);
    if (fenced !== null) throw new RefusedBeforeSendError(fenced, this.type, sql);

    return this.trackQuery(async () => {
      const { result, executionTime } = await this.measureExecution(async () => {
        const signal = AbortSignal.timeout(budget.statementTimeoutMs);
        await this.verifyAgentEngine(transport, signal).catch((error: unknown) => {
          if (error instanceof ExecutionProfileError) throw error;
          if (signal.aborted) throw this.timeBudgetError(budget, sql, null);
          // The environment's failure, not the statement's: the agent must not offer it to the model as one to repair.
          throw new ConnectionError(
            `The agent read-only execution profile's check of the Druid engine could not be read: ${this.mapDruidError(error).message}`,
            this.type,
            this.config.host,
            this.config.port,
          );
        });
        const maxResponseBytes = 2 * budget.maxResultBytes + AGENT_ENVELOPE_BYTES;
        await this.checkAgentReach(transport, sql, budget, signal, maxResponseBytes);
        const queryId = randomUUID();
        try {
          return await transport.agentQuery(sql, {
            queryId,
            timeoutMs: budget.statementTimeoutMs,
            signal,
            maxResponseBytes,
          });
        } catch (error) {
          if (error instanceof DruidAnswerTooLargeError) {
            // Closing the read does not stop the server's work, so the statement's own id is cancelled too.
            const cancel = await this.cancelAgentStatement(transport, queryId);
            throw new ByteBudgetRefusal(
              `${byteBudgetSentence(maxResponseBytes, budget.maxResultBytes)}; the server's answer passed that many bytes and was not read further; ${cancel}`,
              this.type,
              sql,
            );
          }
          if (signal.aborted)
            throw this.timeBudgetError(budget, sql, await this.cancelAgentStatement(transport, queryId));
          // A datasource the user may not read is the statement's to repair, never a failed sign-in.
          if (error instanceof DruidTransportError && error.is("FORBIDDEN")) {
            throw new QueryError(error.message, this.type, sql);
          }
          if (error instanceof DruidTransportError && error.is("TIMEOUT")) {
            throw new TimeBudgetRefusal(
              `${TIME_BUDGET_PREFIX}: the server stopped the statement at ${budget.statementTimeoutMs}ms`,
              this.type,
              sql,
            );
          }
          throw this.mapDruidError(error, sql);
        }
      });
      return this.readAgentAnswer(result, executionTime, budget, sql);
    });
  }

  /**
   * The second layer, which does not read the statement's text: the planner's answer to `EXPLAIN PLAN FOR` the
   * statement, asked as the same user under the statement's deadline and byte cap, must say it reads only datasources
   * (`druidAgentReachRefusal`), or the statement is refused before it is sent. Druid's EXPLAIN plans the statement and
   * runs nothing. A refusal the planner answers, a datasource the user may not read included, is the statement's, in
   * the server's words, as the statement itself would have been refused; an answer past the byte cap is refused unread.
   */
  private async checkAgentReach(
    transport: DruidTransport,
    sql: string,
    budget: ReadOnlyStatementBudget,
    signal: AbortSignal,
    maxResponseBytes: number,
  ): Promise<void> {
    let plan: DruidQueryResult;
    try {
      plan = await transport.agentQuery(druidAgentExplainStatement(sql), {
        queryId: randomUUID(),
        timeoutMs: budget.statementTimeoutMs,
        signal,
        maxResponseBytes,
      });
    } catch (caught) {
      if (signal.aborted) throw this.timeBudgetError(budget, sql, null);
      if (caught instanceof DruidAnswerTooLargeError) {
        throw new RefusedBeforeSendError(DRUID_UNREADABLE_PLAN_REFUSAL, this.type, sql);
      }
      // The server's words, with each position it names moved back onto the statement's own line.
      const error =
        caught instanceof DruidTransportError && caught.isServerAnswer()
          ? new DruidTransportError(
              druidAgentPlanMessage(caught.message),
              caught.category,
              caught.errorCode,
              caught.persona,
            )
          : caught;
      if (error instanceof DruidTransportError && error.is("FORBIDDEN")) {
        throw new QueryError(error.message, this.type, sql);
      }
      throw this.mapDruidError(error, sql);
    }
    const refused = druidAgentReachRefusal(plan);
    if (refused !== null) throw new RefusedBeforeSendError(refused, this.type, sql);
  }

  /** The proof of the native engine, its probe sent on `transport` under a fresh query id and `signal`. */
  private verifyAgentEngine(transport: DruidTransport, signal: AbortSignal): Promise<void> {
    return verifyDruidAgentEngine(
      (probe) =>
        transport.agentQuery(probe, {
          queryId: randomUUID(),
          timeoutMs: AGENT_CHECK_TIMEOUT_MS,
          signal,
          maxResponseBytes: AGENT_CHECK_MAX_BYTES,
        }),
      // The probe's datasource carries a fresh suffix each time, so no datasource anyone wrote can be the one it names.
      randomBytes(12).toString("hex"),
    );
  }

  /** The cancel of the statement past its deadline, on a deadline of its own, as a clause of the refusal. */
  private async cancelAgentStatement(transport: DruidTransport, queryId: string): Promise<string> {
    try {
      const outcome = await transport.cancel(queryId, AbortSignal.timeout(AGENT_CANCEL_TIMEOUT_MS));
      return outcome === "cancelled"
        ? "the server accepted the cancel of its query id"
        : "the server holds no statement under its id any longer";
    } catch (error) {
      return `its cancel could not be confirmed: ${error instanceof Error ? error.message : String(error)}`;
    }
  }

  private timeBudgetError(budget: ReadOnlyStatementBudget, sql: string, cancel: string | null): QueryError {
    const waited = `${TIME_BUDGET_PREFIX}: no answer within ${budget.statementTimeoutMs}ms`;
    return new TimeBudgetRefusal(cancel === null ? waited : `${waited}; ${cancel}`, this.type, sql);
  }

  /** The agent's result, or the shared refusal: held to both budgets, never cut. */
  private readAgentAnswer(
    result: DruidQueryResult,
    executionTime: number,
    budget: ReadOnlyStatementBudget,
    sql: string,
  ): QueryResult {
    if (result.rows.length > budget.maxResultRows) {
      throw new RowBudgetRefusal(rowBudgetSentence(result.rows.length, budget.maxResultRows), this.type, sql);
    }
    const answer = { ...toQueryResult(result), executionTime };
    const bytes = measureResultBytes(answer.rows);
    if (bytes > budget.maxResultBytes) {
      throw new ByteBudgetRefusal(byteBudgetSentence(bytes, budget.maxResultBytes), this.type, sql);
    }
    return answer;
  }

  /**
   * Normalized transport failure -> the provider error vocabulary, keyed on the
   * CATEGORY Druid reported.
   *
   * The category rather than the HTTP status, because the status misclassifies in
   * both directions (live-verified): `SELECT 1/0` is a 500 for a user's own typo,
   * so reading 5xx as "the cluster is broken" would tell them something false. The
   * category is present in both envelopes Druid uses and is a closed enum, which
   * makes it the only discrete thing there is to branch on.
   *
   * The stand-in category means "nothing classified this" - a refused socket, an
   * abort, a proxy's HTML page, a body that stopped arriving, a parameter refused
   * before the request left. It is deliberately NOT read as "the cluster is
   * unreachable": several of those are the user's own doing, so the shared
   * message-based mapping decides, exactly as `clickhouse/index.ts` does when the
   * server named no exception code.
   */
  private mapDruidError(error: unknown, sql?: string): Error {
    // A connection that never opened is a connection problem. Its message says
    // "timed out", which the shared message-based mapping would read as a slow
    // query and answer with query advice, so the transport's kind decides first.
    if (error instanceof DruidTransportError && error.failure === "timed-out") {
      return new ConnectionError(error.message, this.type, this.config.host, this.config.port);
    }
    if (!(error instanceof DruidTransportError) || error.category === DRUID_TRANSPORT_FAILURE) {
      return this.mapError(error, sql);
    }

    if (error.is("UNAUTHORIZED") || error.is("FORBIDDEN")) {
      return new AuthenticationError(error.message, this.type);
    }
    if (error.is("TIMEOUT")) {
      return new TimeoutError(error.message, this.type, this.queryTimeout, sql);
    }
    if (error.is("CANCELED")) {
      return new QueryCancelledError(error.message, this.type, sql);
    }

    // Every remaining category describes a statement the cluster rejected -
    // INVALID_INPUT, UNSUPPORTED, NOT_FOUND, UNCATEGORIZED, RUNTIME_FAILURE - and
    // Druid's own message is the most useful thing that can be shown for it.
    return new QueryError(error.message, this.type, sql);
  }

  /** Run a catalog or monitoring read whose failures should surface as provider errors. */
  private async guarded<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      throw this.mapDruidError(error);
    }
  }

  // ==========================================================================
  // Schema
  // ==========================================================================

  // ==========================================================================
  // Monitoring
  // ==========================================================================

  public async getOverview(): Promise<DatabaseOverview> {
    const transport = this.requireTransport();
    return this.guarded(() => readOverview(transport));
  }

  /**
   * Zeroed, and it asks the cluster nothing.
   *
   * Druid's cache and query metrics reach a metrics emitter - statsd, Kafka, an
   * HTTP endpoint, the log - and none of them reaches a SQL-readable table, so
   * there is no statement to send and no connection to require: the answer cannot
   * vary with either. The same is true of the two reads below.
   */
  public getPerformanceMetrics(): Promise<PerformanceMetrics> {
    return Promise.resolve(readPerformanceMetrics());
  }

  /** Empty: Druid keeps no query log anywhere, so a row cap has nothing to cap. */
  public getSlowQueries(): Promise<SlowQueryStats[]> {
    return Promise.resolve(readSlowQueries());
  }

  /** Empty: every dimension is indexed inside its segment, so no index OBJECT exists. */
  public getIndexStats(): Promise<IndexStats[]> {
    return Promise.resolve(readIndexStats());
  }

  public async getActiveSessions(options: { limit?: number } = {}): Promise<ActiveSessionDetails[]> {
    const transport = this.requireTransport();
    return this.guarded(() => readActiveSessions(transport, options));
  }

  public async getTableStats(options: { schema?: string } = {}): Promise<TableStats[]> {
    const transport = this.requireTransport();
    return this.guarded(() => readTableStats(transport, options));
  }

  public async getStorageStats(): Promise<StorageStats[]> {
    const transport = this.requireTransport();
    return this.guarded(() => readStorageStats(transport));
  }

  public async getHealth(): Promise<HealthInfo> {
    const transport = this.requireTransport();
    return this.guarded(() => readHealth(transport));
  }

  // ==========================================================================
  // The object surface (#789)
  // --------------------------------------------------------------------------
  // Four delegations and nothing else: the declaration, the statements and every
  // measurement behind them live in `objects.ts`, next to each other.
  //
  // Three of the four are `guarded`, so a refusal reaches the caller as this repo's
  // own error type. `countObjects` is deliberately NOT: it never throws for a read
  // failure, it answers `{ unavailable: <the server's own sentence> }` per kind, and
  // guarding it would replace Druid's words with ours in the one place a person is
  // shown them.
  // ==========================================================================

  public async listContainers(parent?: readonly string[]): Promise<Container[]> {
    const transport = this.requireTransport();
    return this.guarded(() => listContainers(transport, parent));
  }

  public async countObjects(container: readonly string[]): Promise<Record<string, KindCount>> {
    return countObjects(this.requireTransport(), this.getCapabilities(), container);
  }

  public async listObjects(container: readonly string[], kind: string): Promise<DatabaseObject[]> {
    const transport = this.requireTransport();
    return this.guarded(() => listObjects(transport, this.getCapabilities(), container, kind));
  }

  public async describeObject(path: readonly string[], kind: string): Promise<ObjectDetail> {
    const transport = this.requireTransport();
    return this.guarded(() => describeObject(transport, this.getCapabilities(), path, kind));
  }

  public async describeObjects(container: readonly string[], kind: string, limit?: number): Promise<ObjectDetailBatch> {
    const transport = this.requireTransport();
    return this.guarded(() => describeObjects(transport, this.getCapabilities(), container, kind, limit));
  }

  // ==========================================================================
  // Maintenance
  // ==========================================================================

  /**
   * Refused, with the reason.
   *
   * This exists because the interface obliges every provider to implement it, and
   * it is reached only by a programmatic caller of the package: `/api/db/maintenance`
   * checks `supportsMaintenance` and answers 400 before it would call this, so no
   * HTTP request gets here. (The monitoring Tables tab now reads `getCapabilities()`
   * and offers no maintenance control here, #272; the admin Operations tab still
   * does not read them, so its buttons keep hitting that 400. See
   * docs/providers/druid.md section 8.)
   *
   * Compaction and retention are Coordinator and task concerns, out of scope for
   * #265, and a query cannot be killed through SQL at all because there is no
   * catalog listing running queries to name one from.
   */
  public async runMaintenance(type: MaintenanceType): Promise<MaintenanceResult> {
    throw new QueryError(
      `Druid has no SQL-reachable maintenance operation, so "${type}" cannot run here. ` +
        "Compaction and retention are Coordinator and task concerns, and Druid publishes no catalog of running queries to cancel one from.",
      this.type,
    );
  }
}

/**
 * The `druid` provider build, which the legacy adapter's open loads through the generated legacy provider index and
 * calls with the connection's copy, the options, the build context and core's host: it constructs a `DruidProvider`,
 * unconnected.
 */
export const DRUID_LEGACY_PROVIDER: LegacyProviderBuild = (connection, options, context) =>
  new DruidProvider(connection, options, context);
