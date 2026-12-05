/**
 * One Apache Cassandra session: the legacy provider (src/lib/db/providers/sql/cassandra/index.ts at a3e79b594,
 * `CassandraProvider`, issue #424 Phase 4) carried into the package with its method names, its CQL texts, its comments
 * and its result shapes, over the same `CassandraTransport` seam.
 *
 * CQL over the native protocol through `cassandra-driver` 4.10.0, with every statement, catalog read and metric going
 * through the `CassandraTransport` seam - so this file names no driver class and `seam-guard.test.ts` fails the build
 * if it starts to. The driver lives in `driver-transport.ts`; the catalog and `system_views` reads live in
 * `introspect.ts`, the object surface in `objects.ts`, and the agent's role check in `agent-boundary.ts`.
 *
 * What the legacy provider's base class gave it is read from the open's context instead (`OpenContext`): the
 * connection's fields (`./connection`), its TLS settings, the statement timeout every statement of the session waits
 * for, and whether the session is opened under the agent read-only profile. Its capabilities, its labels and its
 * schema-refresh pattern are the manifest's facts now, but for the object model the tree reads (`getObjectModel`).
 * The errors are the package's own classes (`./errors`), each carrying the contract kind Studio answers it as, in the
 * legacy provider's words. The record (`provider.ts`) maps the SDK's calls onto these methods.
 *
 * Everything below was measured against a live Apache Cassandra 5.0.9 on 2026-08-20, before the legacy file existed.
 * The behaviours that shape it, each of which produces a wrong answer or a hard failure if forgotten:
 *
 * - THE PAGE IS THE PROTOCOL'S PAGE SIZE, AND THE STATEMENT IS SENT AS WRITTEN. `OFFSET` is not in the grammar
 *   (`… LIMIT 5 OFFSET 5` is "line 1:45 mismatched input 'OFFSET' expecting EOF"), so no page after the first can be
 *   requested, and the manifest states no paging, so Studio sends none. The page bound Studio does send is the
 *   driver's `fetchSize`: the server answers at most that many rows in its first page, and nothing is written into
 *   the text. That is also why two traps of the legacy limiter cannot arise here: `ALLOW FILTERING` must be the LAST
 *   clause (`… LIMIT 3 ALLOW FILTERING` returns rows, `… ALLOW FILTERING LIMIT 3` is a syntax error), and a line
 *   comment needs a newline to close it (`SELECT … LIMIT 3 -- note` with nothing after it is "line 1:45 mismatched
 *   character '<EOF>' expecting set null"); a bound appended to the text met both.
 * - THERE IS NO EXPLAIN. `EXPLAIN SELECT …` is "line 1:0 no viable alternative at input 'EXPLAIN'". The only
 *   substitute is `{traceQuery: true}` plus `system_traces.events`, which profiles a statement that has ALREADY RUN -
 *   so it is not a plan, and it is deliberately not exposed here.
 * - THERE IS NO CANCELLATION, so no cancel is implemented and the manifest offers none. The native protocol has no
 *   cancellation frame, CQL has no `KILL`, and the driver's own client publishes no cancel, abort or kill method
 *   (checked against its API surface). The only bound on a running statement is the client-side `readTimeout`, after
 *   which this client stops WAITING and the coordinator carries on.
 * - THERE IS NO MAINTENANCE STATEMENT. Compaction, repair, flush and cleanup are `nodetool`/JMX operations.
 *   `TRUNCATE` exists and is not a maintenance operation.
 * - EVERY CONNECT-TIME FAULT ARRIVES AS ONE ERROR CLASS. See `driver-transport.ts`.
 */

import { randomBytes } from "node:crypto";
import type {
  ActiveSessionDetails,
  Container,
  DatabaseObject,
  DatabaseOverview,
  HealthInfo,
  IndexStats,
  KindCount,
  ObjectDetail,
  ObjectDetailBatch,
  ObjectSourceDocument,
  OpenContext,
  PageBound,
  PerformanceMetrics,
  ReadOnlyMode,
  SlowQueryStats,
  StorageStats,
  TableStats,
} from "@libredb/provider-sdk/calls";
import type { MaintenanceOperation } from "@libredb/provider-sdk/manifest";
import { cassandraAgentStatementRefusal, verifyCassandraAgentProfile } from "./agent-boundary";
import { readEndpoint } from "./connection";
import { type CassandraEndpoint, CassandraDriverTransport } from "./driver-transport";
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
} from "./errors";
import {
  CASSANDRA_IDENTITY_CQL,
  CASSANDRA_INDEX_STATS_REFUSAL,
  CASSANDRA_STORAGE_STATS_REFUSAL,
  CASSANDRA_TABLE_STATS_REFUSAL,
  cassandraVirtualTableRefusal,
  type CassandraServerFacts,
  getActiveSessions as readActiveSessions,
  getHealth as readHealth,
  getOverview as readOverview,
  getPerformanceMetrics as readPerformanceMetrics,
  getSlowQueries as readSlowQueries,
  readServerFacts,
} from "./introspect";
import type { ObjectModelView } from "./object-kinds";
import {
  CASSANDRA_CONTAINER_LEVELS,
  CASSANDRA_OBJECT_KINDS,
  countObjects as readObjectCounts,
  describeObject as readObjectDetail,
  describeObjects as readObjectDetails,
  readObjectSource as readSource,
  listContainers as readContainers,
  readEngineKeyspaces,
  listObjects as readObjects,
} from "./objects";
import {
  assertReadOnlyBudget,
  byteBudgetSentence,
  measureResultBytes,
  type ReadOnlyStatementBudget,
  rowBudgetSentence,
  TIME_BUDGET_PREFIX,
} from "./read-only-budget";
import { type CassandraQueryResult, CassandraTransportError, type CassandraTransport } from "./transport";

// ============================================================================
// Constants and shapes
// ============================================================================

/**
 * The client deadline every statement of a session waits for when the open states no statement timeout: the legacy
 * provider's query timeout default (Studio's `DEFAULT_QUERY_TIMEOUT` at a3e79b594).
 */
const CASSANDRA_DEFAULT_READ_TIMEOUT_MS = 60_000;

/**
 * Cassandra's object model as the tree reads it: one keyspace level, only the declared depth an address (a partial
 * path would leave a level unbound and answer an empty folder, #1147), and the seven kinds CQL has. The declaration
 * and the readers live in `objects.ts`, which carries the measurements (issue #789); the manifest states the same
 * model.
 */
const CASSANDRA_OBJECT_MODEL: ObjectModelView = Object.freeze({
  containerLevels: CASSANDRA_CONTAINER_LEVELS,
  containerPathShapes: "exact",
  objectKinds: CASSANDRA_OBJECT_KINDS,
});

/** What a statement answers: its rows, its columns in the server's order, and the time it took. */
export interface QueryResult {
  rows: Record<string, unknown>[];
  fields: string[];
  rowCount: number;
  executionTime: number;
  /** Declared CQL type per column name; absent where the server declared no columns. */
  columnTypes?: Record<string, string>;
}

/** A console statement's answer: the statement's, and whether the page Studio sent bounded it. */
export interface PagedQueryResult extends QueryResult {
  /** True where a page bound was sent, as the driver's fetch size; false for an every-row call. */
  pageApplied: boolean;
}

// ============================================================================
// Cassandra Session
// ============================================================================

export class CassandraSession {
  private transport: CassandraTransport | null;

  /** Whether `connect` succeeded and nothing has disconnected since: the legacy base provider's connected state. */
  private connected = false;

  /** The contact point, keyspace, credential and data centre the connection names (`./connection`). */
  private readonly endpoint: CassandraEndpoint;

  /**
   * The client deadline of every statement this session sends: the open's statement timeout, kept for the session's
   * later calls as the legacy provider kept its query timeout, or `CASSANDRA_DEFAULT_READ_TIMEOUT_MS` where the open
   * states none.
   */
  private readonly readTimeoutMs: number;

  /**
   * What this connection established about the server, once, at connect time.
   *
   * One fact today - whether this build has the `system_views` keyspace - and it is
   * held here rather than asked per read because it cannot change while the session
   * lives: a virtual keyspace appears with a node restart, and a restart drops the
   * session. Cleared in `disconnect()` with the transport it describes, so a reused
   * connection object never carries the previous server's answer.
   */
  private facts: CassandraServerFacts | null;
  private engineKeyspaces: readonly string[] = [];

  /**
   * Whether this session was opened to send an agent's statements: under the read-only boundary (`policy.readOnly`)
   * and sent statements (`policy.sendsStatements`). Only then does the open check the role
   * (`verifyCassandraAgentProfile` in `agent-boundary.ts`) and does `queryReadOnly` answer. A read-only open that is
   * sent no statement keeps grounding on a connection whose role is privileged.
   */
  private readonly readOnlyProfile: boolean;

  /** Opens the session one agent call runs on, with the call's deadline as its read timeout. */
  private readonly openAgentTransport: (readTimeoutMs: number) => CassandraTransport;

  /**
   * The transports are injectable, and these are the only production-visible seams: the
   * record passes the open's context alone, so a real connection always builds its own driver
   * sessions. The integration suite passes ones built over sessions that replay a
   * live cluster's ResultSets, which is what makes the driver adapter's own mapping -
   * the hex blob, the stringified `Long`, the unwrapped `NoHostAvailableError` -
   * testable against what the server really said. `openAgentTransport` builds the
   * session of one agent call, which the call opens and closes.
   *
   * @throws {DatabaseConfigError} When the connection names no host or no local data centre (`./connection`).
   */
  constructor(
    private readonly ctx: OpenContext,
    transport?: CassandraTransport,
    openAgentTransport?: (readTimeoutMs: number) => CassandraTransport,
  ) {
    this.endpoint = readEndpoint(ctx.connection);
    this.readTimeoutMs = ctx.statementTimeoutMs ?? CASSANDRA_DEFAULT_READ_TIMEOUT_MS;
    this.transport = transport ?? null;
    this.facts = null;
    // The profile is the host's decision for this open (`OpenPolicy`), as the legacy provider's was the
    // server-injected execution context's: no caller-supplied option reaches it in either direction.
    this.readOnlyProfile = ctx.policy.readOnly && ctx.policy.sendsStatements;
    this.openAgentTransport =
      openAgentTransport ?? ((readTimeoutMs) => new CassandraDriverTransport(this.endpoint, ctx.tls, readTimeoutMs));
  }

  /**
   * The object model every object-surface read derives its paths from.
   *
   * Read through this method rather than from a field, so a test that swaps a two-level declaration in reaches the
   * same derivation the real one does - which is how standing ruling 5g's positional-index class is pinned on a
   * one-level engine.
   */
  public getObjectModel(): ObjectModelView {
    return CASSANDRA_OBJECT_MODEL;
  }

  // ==========================================================================
  // Lifecycle
  // ==========================================================================

  /**
   * Open the session, then ask the cheapest question that proves it works.
   *
   * The identity read is not decoration: the driver's `connect()` already fails on a
   * refused socket, a wrong data centre, a bad credential and a keyspace that does
   * not exist (all measured), and one statement afterwards proves the session can
   * actually carry one.
   */
  public async connect(): Promise<void> {
    const transport = this.transport ?? new CassandraDriverTransport(this.endpoint, this.ctx.tls, this.readTimeoutMs);

    try {
      await transport.connect();
      await transport.execute(CASSANDRA_IDENTITY_CQL);
      // One extra statement per connection, and the last thing the attempt does: it
      // asks which virtual keyspaces this build has, which is what the monitoring
      // reads key their degradation on instead of the wording of a refusal. It never
      // throws, so it cannot turn a working connection into a failed one.
      this.facts = await readServerFacts(transport);
      // Which keyspaces this engine owns beyond Cassandra's, which the keyspace tree hides
      // (#1428). One more statement per connection, and a refusal answers none.
      this.engineKeyspaces = await readEngineKeyspaces(transport);
      // A handle that will send an agent's statements proves its role at the open, so an acquisition the role cannot
      // serve is refused before any statement; every call proves it again on its own session.
      if (this.readOnlyProfile) await this.verifyAgentRoleOn(transport);
    } catch (error) {
      // `connect()` opens a pool with sockets and reconnection timers behind it, and
      // the identity read runs AFTER that - so a probe that fails leaks the pool
      // unless it is closed here, once per attempt, and the connection dialog retries.
      // Druid and Couchbase close before mapping for the same reason.
      await transport.close();
      this.connected = false;
      throw error instanceof ExecutionProfileError ? error : this.describeConnectFailure(error);
    }

    this.transport = transport;
    this.connected = true;
  }

  public async disconnect(): Promise<void> {
    const transport = this.transport;
    this.transport = null;
    this.facts = null;
    this.engineKeyspaces = [];
    if (transport !== null) await transport.close();
    this.connected = false;
  }

  private describeConnectFailure(error: unknown): unknown {
    // A failure that is not a transport failure is no database error, so it rises as itself.
    if (!(error instanceof CassandraTransportError)) return error;
    const mapped = this.mapCassandraError(error);
    // A refused credential and a missing data centre are not connectivity problems,
    // and saying so would send the user to check their host.
    if (mapped instanceof AuthenticationError || mapped instanceof DatabaseConfigError) return mapped;
    // The keyspace is pinned at connect time, so a keyspace that does not exist fails
    // HERE with the server's own sentence. Wrapping it in "failed to connect" would
    // bury the one word the user has to change.
    if (mapped instanceof QueryError) return mapped;

    return new ConnectionError(`Failed to connect to Apache Cassandra: ${mapped.message}`);
  }

  /**
   * Refuses a call on a session whose connect has not succeeded, or that has disconnected since, in the legacy base
   * provider's words, and answers the transport otherwise.
   *
   * @throws {DatabaseConfigError} When the session is not connected.
   */
  private requireTransport(): CassandraTransport {
    if (!this.connected) throw new DatabaseConfigError("Provider is not connected. Call connect() first.");
    // Assigned before `connected` is set and cleared with it, so a connected session always has one.
    return this.transport!;
  }

  /**
   * The facts the connect-time probe established.
   *
   * Assigned in the same `try` as the identity read and cleared with the transport, so
   * a connected session always has them - which is why `requireTransport()` is the
   * one that checks.
   */
  private requireFacts(): CassandraServerFacts {
    return this.facts!;
  }

  /**
   * The facts, or a refusal naming the virtual table this panel would have read.
   *
   * The gate is here rather than inside the read because the read is also what
   * `getHealth()` composes, and health must keep answering on a build with no virtual
   * tables: Test Connection reads it and the connection dialog's save is
   * gated on that request, so a throwing health check locks the whole ScyllaDB family
   * out of the product (#455). A monitoring panel has the opposite obligation - it is
   * the surface that must say what it could not read.
   */
  private requireVirtualTables(source: string): CassandraServerFacts {
    const facts = this.requireFacts();
    if (facts.virtualTablesAbsence !== undefined) {
      throw new QueryError(cassandraVirtualTableRefusal(source, facts.virtualTablesAbsence));
    }

    return facts;
  }

  /**
   * The keyspace every FLAT catalog read resolves against.
   *
   * The connection's `database` field, exactly as a PostgreSQL connection pins one
   * database and a Trino connection pins one catalog. A connection that names none has
   * no flat table list to show: measured, an unqualified table name then answers "No
   * keyspace has been specified. USE a keyspace, or explicitly specify
   * keyspace.tablename".
   *
   * That is a statement about the overview and health readers below, not about
   * the connection. `listContainers` deliberately does not come through here (#789): a
   * keyspace-less connection is legal and connectable, and the container tree is how
   * somebody picks a keyspace when the connection pins none.
   */
  private requireKeyspace(): string {
    const keyspace = this.endpoint.database;
    if (keyspace === undefined || keyspace === "") {
      throw new DatabaseConfigError(
        "This connection pins no keyspace, so there is no schema to list. Set the keyspace on the connection, or qualify every table name with its keyspace.",
      );
    }

    return keyspace;
  }

  /** The time `fn` takes, in whole milliseconds, beside its result: the legacy base provider's measure. */
  private async measureExecution<T>(fn: () => Promise<T>): Promise<{ result: T; executionTime: number }> {
    const startTime = performance.now();
    const result = await fn();
    const executionTime = Math.round(performance.now() - startTime);
    return { result, executionTime };
  }

  // ==========================================================================
  // Query execution
  // ==========================================================================

  /**
   * One statement, sent as written, and the first page the server answers.
   *
   * The page Studio sends is the driver's `fetchSize`: `page.limit` already carries the probe row Studio reads a
   * further row from, so the server answers at most that many rows and the statement's text is never rewritten, which
   * `pageApplied` true reports. An every-row call (`page.unlimited`) sends no fetch size, so the driver's own default
   * (5000 rows, measured) is the page, and the answer is that first page, as the legacy provider's was: nothing here
   * follows the server's page state. A page at a positive offset is a defect of the caller: the manifest honours no
   * offset, so Studio never sends one, and answering page one for it would show rows the editor already holds as new.
   *
   * Parameters are not taken: the manifest honours none, so Studio sends none. CQL binds them through a prepared
   * statement the transport deliberately does not send (`prepare: false`, so a one-shot statement costs one round
   * trip and no server-side cache entry).
   *
   * @throws {Error} When `page` names a positive offset.
   */
  public async query(sql: string, page: PageBound): Promise<PagedQueryResult> {
    const transport = this.requireTransport();
    const bounded = !("unlimited" in page);
    if (bounded && page.offset !== 0) {
      throw new Error(`An Apache Cassandra session honours no offset, and was asked for offset ${page.offset}`);
    }

    try {
      const { result, executionTime } = await this.measureExecution(() =>
        transport.execute(sql, bounded ? { fetchSize: page.limit } : {}),
      );

      return {
        rows: result.rows,
        // An EMPTY declaration and no declaration at all both leave the grid with no
        // columns, but they are different facts and the seam keeps them apart: a
        // write answers `null` here (measured on INSERT, DELETE, ALTER and USE).
        fields: result.fieldNames ?? [],
        // The rows returned, and nothing else. The protocol reports no
        // affected-row count for a write - a write answers no declaration and no
        // rows - so a mutation count would be invented.
        rowCount: result.rows.length,
        // The wall clock this process measured. The protocol reports no server-side
        // duration for a statement, so there is nothing more precise to use.
        executionTime,
        ...(result.columnTypes === null ? {} : { columnTypes: result.columnTypes }),
        pageApplied: bounded,
      };
    } catch (error) {
      throw this.mapCassandraError(error);
    }
  }

  /**
   * One agent statement under the read-only profile.
   *
   * The boundary is the role's: a role holding only SELECT on the connection's keyspace is refused every write, DDL and
   * GRANT statement by the server as Unauthorized, and the check proves the role is such a role, on a server that
   * enforces its grants (`agent-boundary.ts`). Each call opens a session of its own, runs the check on it, keeping no
   * verdict between calls, so a grant added after one call refuses the next and a lifted refusal admits it, then sends
   * the statement on that session and closes it, on every path. The session is never shared: a driver session keeps
   * the keyspace a `USE` moved it to and applies it to every later statement (capture 02), so nothing one call set on
   * its session reaches the next.
   *
   * The statement goes out with its own deadline (the budget's, as the driver's `readTimeout`), at consistency
   * LOCAL_ONE, with a retry policy that never sends it twice, and asks for one page of one row past the row budget.
   * Budgets refuse rather than truncate: a page past the row budget, or a page the server says is not the last, is
   * refused, and so is a result past the byte budget. The deadline ends the wait, not the work: the protocol has no
   * cancellation, so the coordinator finishes what it started.
   *
   * Refused outside the profile, for an estimating plan, which CQL does not have, and for any text that is not one
   * SELECT (`cassandraAgentStatementRefusal`), before anything is sent: a role can always change its own password, and
   * no grant the check reads stops that, so only a SELECT reaches the server. A `USE` is refused with the rest, and each
   * call still opens a session of its own.
   */
  public async queryReadOnly(
    sql: string,
    budget: ReadOnlyStatementBudget,
    mode: ReadOnlyMode = "execute",
  ): Promise<QueryResult> {
    this.requireTransport();
    if (!this.readOnlyProfile) {
      throw new RefusedBeforeSendError(
        "Read-only execution requires a provider opened under the agent read-only profile",
      );
    }
    assertReadOnlyBudget(budget);
    if (mode !== "execute") {
      throw new RefusedBeforeSendError("Apache Cassandra composes no estimating plan for the agent");
    }
    const fenced = cassandraAgentStatementRefusal(sql, this.endpoint.database ?? "");
    if (fenced !== null) throw new RefusedBeforeSendError(fenced);

    const { result, executionTime } = await this.measureExecution(() =>
      this.withAgentTransport(budget, async (transport) => {
        await this.verifyAgentRoleOn(transport).catch((error: unknown) => {
          if (error instanceof ExecutionProfileError) throw error;
          // The environment's failure, not the statement's: the agent must not offer it to the model as one to repair.
          throw new ConnectionError(
            `The agent read-only execution profile's check of the Cassandra role could not be read: ${this.mapCassandraError(error).message}`,
          );
        });
        return transport
          .execute(sql, {
            fetchSize: budget.maxResultRows + 1,
            readTimeoutMs: budget.statementTimeoutMs,
            consistency: "local-one",
            retry: "fall-through",
          })
          .catch((error: unknown) => {
            if (error instanceof CassandraTransportError && error.category === "client-timeout") {
              throw new TimeBudgetRefusal(`${TIME_BUDGET_PREFIX}: no answer within ${budget.statementTimeoutMs}ms`);
            }
            throw this.mapCassandraError(error);
          });
      }),
    );
    return this.readAgentAnswer(result, executionTime, budget);
  }

  /** The check of the agent role, on `transport`, the session the statement runs on. */
  private verifyAgentRoleOn(transport: CassandraTransport): Promise<void> {
    return verifyCassandraAgentProfile((cql) => transport.execute(cql), {
      role: this.endpoint.user ?? "",
      keyspace: this.endpoint.database ?? "",
      // The probe's table carries a fresh name each time, so no table anyone made can be the one it names.
      nonce: randomBytes(12).toString("hex"),
    });
  }

  /** Runs `work` on a session opened for it alone, under the budget's deadline, and closes it on every path. */
  private async withAgentTransport<T>(
    budget: ReadOnlyStatementBudget,
    work: (transport: CassandraTransport) => Promise<T>,
  ): Promise<T> {
    const transport = this.openAgentTransport(budget.statementTimeoutMs);
    try {
      await transport.connect().catch((error: unknown) => {
        throw this.mapCassandraError(error);
      });
      return await work(transport);
    } finally {
      await transport.close().catch(() => {});
    }
  }

  /** The agent's result, or the shared refusal: one page, held to both budgets, never cut. */
  private readAgentAnswer(
    result: CassandraQueryResult,
    executionTime: number,
    budget: ReadOnlyStatementBudget,
  ): QueryResult {
    const rows = result.rows;
    if (rows.length > budget.maxResultRows) {
      throw new RowBudgetRefusal(rowBudgetSentence(rows.length, budget.maxResultRows));
    }
    if (result.pageState !== null) {
      throw new QueryError(
        `Read-only execution refused a partial answer: Apache Cassandra answered ${rows.length} ${rows.length === 1 ? "row" : "rows"} and said more remain on a later page, and the agent reads one page only. Narrow the statement with a partition key or a smaller LIMIT.`,
      );
    }
    const bytes = measureResultBytes(rows);
    if (bytes > budget.maxResultBytes) {
      throw new ByteBudgetRefusal(byteBudgetSentence(bytes, budget.maxResultBytes));
    }
    return {
      rows,
      fields: result.fieldNames ?? [],
      rowCount: rows.length,
      executionTime,
      ...(result.columnTypes === null ? {} : { columnTypes: result.columnTypes }),
    };
  }

  /**
   * A classified transport failure -> the package's error vocabulary.
   *
   * Keyed on the CATEGORY the seam resolved, never on the driver's error class: on
   * this protocol the class is almost always `NoHostAvailableError` and the code
   * `undefined`, with the fault that can be acted on nested inside `innerErrors`.
   *
   * Anything that is not a transport failure rises as itself: a bug in this package's own
   * mapping, or the package's own refusal, is not something the cluster said and must not
   * be dressed as it.
   */
  private mapCassandraError(error: unknown): Error {
    if (!(error instanceof CassandraTransportError)) return error as Error;

    switch (error.category) {
      case "auth":
        return new AuthenticationError(error.message);
      case "unreachable":
        return new ConnectionError(error.message);
      case "config":
        return new DatabaseConfigError(error.message);
      case "client-timeout":
      case "server-timeout":
        // Two different faults with one shared consequence for the user, and the
        // server's own sentence is what tells them apart: a client timeout says the
        // host did not reply in time, a server timeout says how many replicas
        // answered - and after a WRITE timeout the mutation may still have been
        // applied.
        return new TimeoutError(error.message);
      default:
        // `syntax`, `invalid`, `permission`, `unavailable` and `engine` all describe a
        // statement the cluster read and refused, and the engine's own wording is the
        // most useful thing that can be shown for any of them - "Cannot execute this
        // query as it might involve data filtering … use ALLOW FILTERING" is a
        // complete instruction, and nothing written here could improve it.
        return new QueryError(error.message);
    }
  }

  /** Run a catalog or monitoring read whose failures should surface as package errors. */
  private async guarded<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      throw this.mapCassandraError(error);
    }
  }

  // ==========================================================================
  // Object surface (issue #789)
  // ==========================================================================

  /**
   * The six methods are thin on purpose: each one resolves the transport, hands
   * `objects.ts` the DECLARATION rather than a hardcoded shape, and maps a transport
   * fault the way every other catalog read here does.
   *
   * `getObjectModel()` is called rather than read from a field, so a test that swaps a
   * two-level declaration in reaches the same derivation the real one does - which is
   * how standing ruling 5g's positional-index class is pinned on a one-level engine.
   *
   * `listContainers` deliberately does NOT call `requireKeyspace()`. `./connection`
   * requires a host and a data centre and not a keyspace, so a
   * keyspace-less connection is legal and connectable, and it is exactly the connection a
   * container tree exists to serve: the tree is what lets somebody pick a keyspace when
   * the connection pins none. The session default is then simply absent, and the
   * comparison in `objects.ts` answers false for every keyspace because no keyspace can
   * be named "".
   */
  public async listContainers(parent?: readonly string[]): Promise<Container[]> {
    const transport = this.requireTransport();
    return this.guarded(() => readContainers(transport, this.endpoint.database ?? "", this.engineKeyspaces, parent));
  }

  public async countObjects(container: readonly string[]): Promise<Record<string, KindCount>> {
    const transport = this.requireTransport();
    return this.guarded(() => readObjectCounts(transport, this.getObjectModel(), container));
  }

  public async listObjects(container: readonly string[], kind: string): Promise<DatabaseObject[]> {
    const transport = this.requireTransport();
    return this.guarded(() => readObjects(transport, this.getObjectModel(), container, kind));
  }

  public async describeObject(path: readonly string[], kind: string): Promise<ObjectDetail> {
    const transport = this.requireTransport();
    return this.guarded(() => readObjectDetail(transport, this.getObjectModel(), path, kind));
  }

  public async describeObjects(container: readonly string[], kind: string, limit?: number): Promise<ObjectDetailBatch> {
    const transport = this.requireTransport();
    return this.guarded(() => readObjectDetails(transport, this.getObjectModel(), container, kind, limit));
  }

  /**
   * One object's definition text, through the server's own `DESCRIBE` (#789).
   *
   * Guarded exactly like the five above, and that is load-bearing here rather than uniform:
   * an absence on this engine is the SERVER refusing the statement, so the raise a caller
   * sees is `mapCassandraError`'s `invalid` arm carrying Cassandra's own sentence unprefixed
   * ("Table 'no_such_table' not found in keyspace 'probe'", measured). Inventing a sentence
   * here would replace a message that names both the object and the kind it was looked for
   * under with one that names less.
   */
  public async readObjectSource(path: readonly string[], kind: string, limit?: number): Promise<ObjectSourceDocument> {
    const transport = this.requireTransport();
    return this.guarded(() => readSource(transport, this.getObjectModel(), path, kind, limit));
  }

  // ==========================================================================
  // Monitoring
  // ==========================================================================

  public async getOverview(): Promise<DatabaseOverview> {
    const transport = this.requireTransport();
    const keyspace = this.requireKeyspace();
    return this.guarded(() => readOverview(transport, keyspace, this.requireFacts()));
  }

  /**
   * ABSENT rather than empty on a build with no `system_views`.
   *
   * The key cache's hit ratio is this panel's only source, so a build that does not
   * publish `system_views.caches` cannot answer the panel at all - and an empty
   * `PerformanceMetrics` said the opposite, that every field was looked up and found
   * to have no value. The panel is refused with this sentence, which is what Studio's
   * `PanelUnavailable` renders (#477).
   */
  public async getPerformanceMetrics(): Promise<PerformanceMetrics> {
    const transport = this.requireTransport();
    const facts = this.requireVirtualTables("system_views.caches");
    return this.guarded(() => readPerformanceMetrics(transport, facts));
  }

  /**
   * Empty, and it asks the cluster nothing: there is no slow-query log to read.
   *
   * The Queries panel is not offered (the manifest's facets), so Studio never reads this and
   * nothing draws it.
   */
  public getSlowQueries(): Promise<SlowQueryStats[]> {
    return Promise.resolve(readSlowQueries());
  }

  /** ABSENT rather than empty on a build with no `system_views`: see `getPerformanceMetrics`. */
  public async getActiveSessions(options: { limit?: number } = {}): Promise<ActiveSessionDetails[]> {
    const transport = this.requireTransport();
    const facts = this.requireVirtualTables("system_views.queries");
    return this.guarded(() => readActiveSessions(transport, facts, options));
  }

  /**
   * REFUSED on every build, with the reason, rather than answered empty.
   *
   * These three panels never had a source: the tables and the secondary indexes exist
   * and the schema tree lists them, so `[]` claimed a measurement of nothing where the
   * truth is that no honest figure is readable from CQL. The manifest offers none of the three, and each refusal
   * carries its own sentence for the same reason the ScyllaDB ones above do.
   */
  public getTableStats(): Promise<TableStats[]> {
    return Promise.reject(new QueryError(CASSANDRA_TABLE_STATS_REFUSAL));
  }

  /** Refused with its reason: an index here has no size and no scan counter. */
  public getIndexStats(): Promise<IndexStats[]> {
    return Promise.reject(new QueryError(CASSANDRA_INDEX_STATS_REFUSAL));
  }

  /** Refused with its reason: the only storage figures are whole mebibytes. */
  public getStorageStats(): Promise<StorageStats[]> {
    return Promise.reject(new QueryError(CASSANDRA_STORAGE_STATS_REFUSAL));
  }

  public async getHealth(): Promise<HealthInfo> {
    const transport = this.requireTransport();
    const keyspace = this.requireKeyspace();
    return this.guarded(() => readHealth(transport, keyspace, this.requireFacts()));
  }

  // ==========================================================================
  // Maintenance
  // ==========================================================================

  /**
   * Nothing runs from here, and the refusal names where the work actually happens.
   *
   * Every maintenance operation describes an operation Cassandra performs on a
   * NODE rather than through a session: compaction, cleanup, garbage collection,
   * flush and repair are all `nodetool` commands over JMX, and statistics are
   * recomputed as a side effect of compaction. There is no `KILL` to map `kill` onto,
   * because the protocol has no cancellation at all. Mapping any of them onto the
   * nearest-looking statement - `TRUNCATE` is the tempting one - would be a data-loss
   * hazard wearing a maintenance label. The manifest offers no maintenance, so Studio sends none.
   */
  public runMaintenance(type: MaintenanceOperation): Promise<never> {
    return Promise.reject(
      new QueryError(
        `Apache Cassandra has no "${type}" statement. Compaction, cleanup, flush and repair are nodetool operations against a node over JMX, and statistics are recomputed by compaction itself, so nothing can be run from a CQL session.`,
      ),
    );
  }
}
