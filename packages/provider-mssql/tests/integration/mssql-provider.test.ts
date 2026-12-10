/**
 * SQL Server's session over a fake `mssql` driver: the 249 titles of Studio's tests/integration/db/mssql-provider.test.ts
 * (at 99045ca7a), which drove the legacy `MSSQLProvider`, kept and run over the package's `MssqlSession` with the same
 * `mock.module("mssql")` fake.
 *
 * What changed with the move, and how each case reads it now:
 * - A session is opened from the open's context (`newSession` below): the connection's fields, its SSL / TLS panel as
 *   `ctx.tls`, the tunnel's far end as `ctx.tunnelFarEnd`, and the agent profile as the open's policy.
 * - An error is asserted by the contract kind it is raised to Studio as (`kindOf`), where the legacy case asserted a
 *   class of Studio's error hierarchy or the HTTP status Studio's route answered for it: `QueryError` is `query`,
 *   `ConnectionError` `connection`, `DatabaseConfigError` `config`, `PermissionDeniedError` `permission` (403),
 *   `AuthenticationError` `authentication` (401), `QueryCancelledError` `cancelled` (499), `ExecutionProfileError`
 *   `execution-profile` with its deny code, and each budget refusal its own `*-refusal` kind.
 * - The capabilities and labels the legacy provider answered are the manifest's facts now (libredb-provider.json), and
 *   the object model the session reads is `MSSQL_OBJECT_MODEL`, a constant the manifest states too.
 * - The package's errors carry their kind and words, not the statement they were raised for, so the assertions on the
 *   legacy error's `query` are gone.
 * - Eight titles are restated, because the move removed their subject: the named instance's port, which the package
 *   reads from SQL Server Browser itself; the owned provider's five-minute transaction timeout, which the session does
 *   not arm (its close rolls an open transaction back); and the two that named the error's statement.
 *
 * Every credential is made at run time.
 */
import { describe, test, expect, beforeAll, afterAll, beforeEach, afterEach, mock, spyOn } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  type ConnectionFieldValues,
  type ObjectSourcePart,
  type OpenPolicy,
  sourceBoundTruncationReason,
  type TlsSettings,
  type TunnelFarEnd,
} from "@libredb/provider-sdk/calls";
import type { ProviderErrorKind } from "@libredb/provider-sdk/errors";
import { createSocket } from "node:dgram";
import { EventEmitter } from "node:events";
import { composeMaintenance } from "@libredb/provider-sdk/compose";
import type { Facets } from "@libredb/provider-sdk/manifest";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { CACHE_HIT_RATIO_UNAVAILABLE } from "../../src/measured";
import { callerBoundTruncationReason } from "../../src/object-kinds";

// ---------------------------------------------------------------------------
// Mock mssql BEFORE importing the provider
// ---------------------------------------------------------------------------

/**
 * The statement, plus the parameters the request bound for it.
 *
 * The second argument arrived with the object surface (#789), whose reads bind `@schema`
 * and `@name`: a dispatcher that only ever sees the statement text cannot tell
 * `countObjects(["db"])` from `countObjects(["db", "app"])`, because the difference is the
 * bind and not the text. Every handler written before it takes one argument and is
 * unaffected.
 */
let mockQueryFn: (sql: string, inputs?: Record<string, unknown>) => Promise<unknown>;
let capturedInputs: Array<{ name: string; value: unknown }> = [];
let cancelShouldThrow = false;
/** The pool handed to the most recently constructed provider. */
let lastPool: MockConnectionPool | undefined;

/**
 * What a `request.batch(sql)` answers, which is a SEPARATE channel from `mockQueryFn`.
 *
 * `batch()` is reached by exactly one surface in the provider - the agent read-only
 * execution profile (#328) - and by nothing else, so it gets its own dispatcher rather
 * than being folded into the query one: the profile's engine model below is stateful
 * (`SET SHOWPLAN_ALL` decides what the NEXT batch answers) and a handler shared with the
 * ~170 stateless query tests would have to carry that state through all of them.
 *
 * The default refuses loudly. A batch reaching this without a test having installed an
 * engine is a call nothing has modeled, and answering it with an empty result would let
 * such a call pass as a success.
 */
let mockBatchFn: (sql: string, request: MockRequest) => Promise<unknown> = async (sql) => {
  throw new Error(`No batch handler installed for: ${sql}`);
};

/**
 * `begin`/`commit`/`rollback` on the Transaction the provider constructs itself.
 *
 * The provider does `new mssql.Transaction(this.pool!)` inside `queryReadOnly`, so a test
 * cannot hand it a double: these hooks are how the engine model below observes the
 * transaction's lifecycle and how it makes `rollback()` throw the way an already-aborted
 * transaction really does. Default no-ops, so every transaction test written before this
 * sees the behaviour it always saw.
 */
let mockTransactionHooks: { begin(): void; commit(): void; rollback(): void } = {
  begin() {},
  commit() {},
  rollback() {},
};

/** One column of a result the way `mssql` describes it in array row mode. */
type ArrayModeColumn = { index: number; name: string; type?: unknown; scale?: number };

/**
 * What `mssql` answers when the request asked for array row mode, built from a fixture
 * written the object way.
 *
 * In array row mode the driver hands each row back as an array of values in column order
 * and hangs an ARRAY of column metadata off the recordset, where object mode keys both by
 * column name (measured on SQL Server 2022).
 * Most fixtures here describe a result by name because that is the readable way to write
 * one, so a set whose rows are objects is converted: its columns from the fixture's
 * `columns` map, or from the first row's keys when the fixture gives none, and each row's
 * values in that order. A set whose rows are already arrays, or that carries a column ARRAY,
 * is passed through untouched: those are the fixtures that model what only the array shape
 * can say, an unnamed column or two columns with one name.
 *
 * `recordset` stays the same object as `recordsets[0]`, as it is in the driver.
 */
function asArrayRowModeAnswer(answer: unknown): unknown {
  if (answer === null || typeof answer !== "object") return answer;
  const result = answer as { recordset?: unknown; recordsets?: unknown[] };
  const converted = new Map<unknown, unknown>();
  const convert = (set: unknown) => {
    if (!Array.isArray(set)) return set;
    const declared = (set as { columns?: unknown }).columns;
    if (Array.isArray(declared) || set.some((row) => Array.isArray(row))) return set;
    if (!converted.has(set)) {
      const columns: ArrayModeColumn[] = declared
        ? Object.entries(declared as Record<string, object>).map(([name, column], index) =>
            Object.assign({}, column, { index, name }),
          )
        : Object.keys((set[0] as object | undefined) ?? {}).map((name, index) => ({ index, name }));
      const rows = (set as Record<string, unknown>[]).map((row) => columns.map((column) => row[column.name]));
      converted.set(set, Object.assign(rows, { columns }));
    }
    return converted.get(set);
  };
  return {
    ...result,
    ...("recordset" in result && { recordset: convert(result.recordset) }),
    ...(result.recordsets && { recordsets: result.recordsets.map(convert) }),
  };
}

/** A recordset the way `mssql` builds one in array row mode, for the shapes a name cannot carry. */
function arrayModeSet(columns: Array<string | Omit<ArrayModeColumn, "index">>, rows: unknown[][]) {
  return Object.assign(rows, {
    columns: columns.map((column, index) =>
      typeof column === "string" ? { index, name: column } : { ...column, index },
    ),
  });
}

class MockRequest {
  /** Set by the provider per request; `null` is the driver's "take the pool's setting", which is object mode here. */
  arrayRowMode: boolean | null = null;
  /** The Transaction this request was made on, `undefined` for a pool request. */
  readonly boundTo: unknown;
  /** What THIS request bound, as `mssql` hands it to the driver. */
  private readonly inputs: Record<string, unknown> = {};
  /** Installed by whatever is answering a batch, so `cancel()` can end that batch. */
  private readonly cancelListeners: Array<() => void> = [];

  constructor(transaction?: unknown) {
    this.boundTo = transaction;
  }

  input(name: string, val: unknown) {
    capturedInputs.push({ name, value: val });
    this.inputs[name] = val;
    return this;
  }

  async query(sql: string) {
    const answer = await mockQueryFn(sql, this.inputs);
    return this.arrayRowMode ? asArrayRowModeAnswer(answer) : answer;
  }

  async batch(sql: string) {
    const answer = await mockBatchFn(sql, this);
    return this.arrayRowMode ? asArrayRowModeAnswer(answer) : answer;
  }

  /** How an in-flight batch learns it was cancelled, which is what `cancel()` does here. */
  onCancel(listener: () => void) {
    this.cancelListeners.push(listener);
  }

  cancel() {
    if (cancelShouldThrow) throw new Error("cancel failed");
    for (const listener of this.cancelListeners.splice(0)) listener();
  }
}

/**
 * The Transaction the provider most recently constructed for itself.
 *
 * `queryReadOnly` builds its own (`new mssql.Transaction(this.pool!)`) because that is
 * what pins ONE pooled connection for the whole call, so the only way to assert that
 * every batch of a call travelled on that pinned connection is to capture it here and
 * compare it with what each request was bound to.
 */
let lastTransaction: MockTransaction | undefined;

class MockTransaction {
  readonly pool: unknown;

  constructor(pool: unknown) {
    this.pool = pool;
  }

  async begin() {
    mockTransactionHooks.begin();
  }
  async commit() {
    mockTransactionHooks.commit();
  }
  async rollback() {
    mockTransactionHooks.rollback();
  }
}

/** The connection `beforeConnect` receives, which is where tedious emits every login error token (#1451). */
class MockTediousConnection extends EventEmitter {}

/**
 * The tokens the server sends during a login, in order, and the failure the acquire ends with.
 * Models the driver's real ordering: 4060 then 18456, rejecting with the last. `null` succeeds.
 */
let loginAnswer: { tokens: Array<{ number: number; message: string }>; error: Error } | null = null;

/**
 * A real EventEmitter, because `mssql`'s ConnectionPool is one and emits `error` for a
 * background connection failure (a non-ESOCKET tedious error) as well as for a failed
 * acquire. An `error` event with no listener is an uncaught exception (#298), so an inert
 * `on` in the mock would hide the crash instead of pinning it.
 */
class MockConnectionPool extends EventEmitter {
  private _config: unknown;
  public size = 10;
  public available = 7;
  public pending = 0;

  constructor(config: unknown) {
    super();
    this._config = config;
  }

  /** How many times this pool was closed, which is how "the pool is ENDED" is observed. */
  public closeCount = 0;

  /** The connection this pool handed `beforeConnect`. */
  public tedious: MockTediousConnection | null = null;

  async connect() {
    // The driver calls `beforeConnect` before connecting, on every connect rather than only a failing one (#1451).
    const config = this._config as { beforeConnect?: (connection: unknown) => void } | undefined;
    if (typeof config?.beforeConnect === "function") {
      this.tedious = new MockTediousConnection();
      config.beforeConnect(this.tedious);
    }
    if (loginAnswer) {
      for (const token of loginAnswer.tokens) this.tedious?.emit("errorMessage", token);
      throw loginAnswer.error;
    }
    return this;
  }

  async close() {
    this.closeCount++;
  }

  request() {
    return new MockRequest();
  }
}

/**
 * The provider does `new mssql.ConnectionPool(config)`; recording the instance here lets a
 * test emit on the very emitter the provider attached its listener to.
 */
/** The config the provider handed the pool, for the TLS assertions below. */
let lastPoolConfig: {
  server?: string;
  options?: { encrypt?: boolean; trustServerCertificate?: boolean; serverName?: string };
} = {};

function ConnectionPoolFactory(config: unknown): MockConnectionPool {
  const pool = new MockConnectionPool(config);
  lastPoolConfig = config as typeof lastPoolConfig;
  lastPool = pool;
  return pool;
}

/** The same recording trick `ConnectionPoolFactory` uses, for the same reason. */
function TransactionFactory(pool: unknown): MockTransaction {
  const transaction = new MockTransaction(pool);
  lastTransaction = transaction;
  return transaction;
}

mock.module("mssql", () => {
  return {
    default: {
      ConnectionPool: ConnectionPoolFactory,
      Transaction: TransactionFactory,
      Request: MockRequest,
    },
  };
});

// Now import the session (after mock is in place)
import { ExecutionProfileError, MssqlError } from "../../src/errors";
import { SQL_BROWSER_PORT } from "../../src/instance-port";
import type { ReadOnlyStatementBudget } from "../../src/read-only-budget";
import { MSSQL_OBJECT_MODEL, type MssqlObjectModel, MssqlSession } from "../../src/session";
import { MSSQL_TEST_GRAMMAR } from "../helpers/grammar";
import { assertObjectSurface } from "../helpers/object-surface";
import { openContext } from "../helpers/open-context";

/** SQL Server's engine entry in the package's manifest: the capabilities and labels the legacy provider answered. */
const ENGINE = manifestJson.engines[0];

/** A connection the way the legacy suite wrote one: its fields, with its SSL panel and the tunnel's far end beside them. */
interface LegacyConnection {
  readonly [field: string]: unknown;
  readonly ssl?: TlsSettings;
  readonly tunnelFarEnd?: TunnelFarEnd;
}

/** The legacy record's own keys, which are no connection field. */
const RECORD_KEYS = new Set(["id", "name", "type", "createdAt", "ssl", "tunnelFarEnd"]);

/** The agent's read-only statements session: the policy the legacy provider's `{ readOnly: true }` execution named. */
const AGENT_STATEMENTS: OpenPolicy = {
  readOnly: true,
  sendsStatements: true,
  allowExternalFileAccess: false,
  refuseWrites: false,
  managed: false,
  literalSeedFile: false,
};

/**
 * A session opened from the context Studio's host hands: the connection's fields but the record's own keys and the
 * ones left undefined, its SSL panel as `ctx.tls`, the tunnel's far end as `ctx.tunnelFarEnd`, and under the agent
 * profile when `profile.readOnly` says so.
 */
function newSession(connection: LegacyConnection, profile: { readonly readOnly?: boolean } = {}): MssqlSession {
  const fields = Object.fromEntries(
    Object.entries(connection).filter(([key, value]) => !RECORD_KEYS.has(key) && value !== undefined),
  ) as ConnectionFieldValues;
  return new MssqlSession(
    openContext(fields, {
      ...(connection.ssl === undefined ? {} : { tls: connection.ssl }),
      ...(connection.tunnelFarEnd === undefined ? {} : { tunnelFarEnd: connection.tunnelFarEnd }),
      ...(profile.readOnly === true ? { policy: AGENT_STATEMENTS } : {}),
    }),
    MSSQL_TEST_GRAMMAR,
  );
}

/** SQL Server's object model as the session reads it when no case has swapped it (`useObjectModel`). */
const OBJECT_MODEL: MssqlObjectModel = { ...MSSQL_OBJECT_MODEL };

/** Puts SQL Server's object model back as the session reads it. */
function restoreObjectModel(): void {
  Object.assign(MSSQL_OBJECT_MODEL, OBJECT_MODEL);
}

/**
 * Has the session read `model` in place of SQL Server's object model until the case ends or `mockRestore` is called.
 *
 * The legacy provider read its object model from its own `getCapabilities()`, which a case replaced with `spyOn` to
 * hold the readers to the declaration rather than to a position (standing ruling 5g, #789). The session reads the
 * module's `MSSQL_OBJECT_MODEL`, so a case swaps that object's members instead, and every case ends with them put back
 * (the file's `afterEach`).
 */
function useObjectModel(model: MssqlObjectModel): { mockRestore(): void } {
  Object.assign(MSSQL_OBJECT_MODEL, model);
  return { mockRestore: restoreObjectModel };
}

afterEach(restoreObjectModel);

/** Whether `session` is connected: the legacy provider's `isConnected()`, the session's own state. */
function isConnected(session: MssqlSession): boolean {
  return (session as unknown as { connected: boolean }).connected;
}

/** The contract kind `error` is raised to Studio as; anything but the package's own error fails the case. */
function kindOf(error: unknown): ProviderErrorKind {
  expect(error).toBeInstanceOf(MssqlError);
  return (error as MssqlError).kind;
}

/** What `run` throws, or a failed expectation when it throws nothing. */
function thrownBy(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error("expected a throw");
}

/** What `promise` rejects with, or a failed expectation when it resolves. */
async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => {
      throw new Error("expected a rejection");
    },
    (error: unknown) => error,
  );
}

/** Whether a source part is the refusal form: it carries an `unavailable` sentence. */
function isSourcePartUnavailable(part: ObjectSourcePart): part is Extract<ObjectSourcePart, { unavailable: string }> {
  return "unavailable" in part && part.unavailable !== undefined;
}

// ---------------------------------------------------------------------------
// Default mock query implementation
// ---------------------------------------------------------------------------

function defaultQuery(sql: string) {
  const upper = sql.toUpperCase();

  if (upper.includes("SELECT 1 AS TEST")) {
    return { recordset: [{ test: 1 }], rowsAffected: [1] };
  }

  // getOverview()'s connections query, which must be matched BEFORE the generic
  // sessions-COUNT branch below: it selects COUNT(*) FROM sys.dm_exec_sessions too,
  // so that branch used to answer it with `{ cnt: 12 }` - a column getOverview never
  // reads. Both this fixture and its duplicate were therefore dead, and the
  // `typeof activeConnections === "number"` assertion they were written for passed
  // only on the fabricated 0 the provider fell back to. `sys.configurations` is
  // unique to this statement, so the guard is exact.
  if (upper.includes("SYS.CONFIGURATIONS") && upper.includes("USER CONNECTIONS")) {
    return { recordset: [{ active_connections: 5, max_connections: 32767 }], rowsAffected: [1] };
  }

  if (upper.includes("SYS.DM_EXEC_SESSIONS") && upper.includes("COUNT")) {
    return { recordset: [{ cnt: 12 }], rowsAffected: [1] };
  }

  // Active sessions detail query (for getActiveSessions - matches DM_EXEC_SESSIONS with TOP but not COUNT)
  if (upper.includes("SYS.DM_EXEC_SESSIONS") && upper.includes("TOP") && !upper.includes("COUNT")) {
    return {
      recordset: [
        {
          pid: 55,
          user: "sa",
          database: "testdb",
          application_name: "SSMS",
          client_addr: "WORKSTATION1",
          state: "sleeping",
          query: "SELECT * FROM users",
          query_start: new Date().toISOString(),
          duration: "10s",
          duration_ms: 10000,
          wait_type: null,
          last_wait_type: "ASYNC_NETWORK_IO",
          is_blocked: 0,
        },
      ],
      rowsAffected: [1],
    };
  }

  if (upper.includes("SYS.DM_EXEC_SESSIONS") && !upper.includes("COUNT")) {
    return {
      recordset: [{ pid: 55, user: "sa", database: "testdb", state: "sleeping", query: "", duration: "10s" }],
      rowsAffected: [1],
    };
  }

  if (upper.includes("SYS.DATABASE_FILES") && upper.includes("SIZE_MB")) {
    return { recordset: [{ size_mb: 512 }], rowsAffected: [1] };
  }

  // Storage stats query (physical_name AS location)
  if (upper.includes("SYS.DATABASE_FILES") && upper.includes("PHYSICAL_NAME")) {
    return {
      recordset: [
        { name: "testdb", location: "/data/testdb.mdf", size_bytes: 536870912, type_desc: "ROWS" },
        { name: "testdb_log", location: "/data/testdb_log.ldf", size_bytes: 67108864, type_desc: "LOG" },
      ],
      rowsAffected: [2],
    };
  }

  if (upper.includes("SYS.DATABASE_FILES")) {
    return {
      recordset: [{ name: "testdb", size_bytes: 536870912, location: "/data/testdb.mdf", type_desc: "ROWS" }],
      rowsAffected: [1],
    };
  }

  if (upper.includes("SYS.DM_OS_PERFORMANCE_COUNTERS")) {
    return { recordset: [{ hit_ratio: 99.5 }], rowsAffected: [1] };
  }

  // Slow queries detail query (for getSlowQueries - has query_hash)
  if (upper.includes("SYS.DM_EXEC_QUERY_STATS") && upper.includes("QUERY_HASH")) {
    return {
      recordset: [
        {
          query_id: "0xABC123",
          query: "SELECT * FROM big_table WHERE id > 1000",
          calls: 100,
          total_time: 5550.0,
          avg_time: 55.5,
          min_time: 10.0,
          max_time: 200.0,
          row_cnt: 500,
          logical_reads: 1000,
          physical_reads: 50,
        },
      ],
      rowsAffected: [1],
    };
  }

  if (upper.includes("SYS.DM_EXEC_QUERY_STATS")) {
    return {
      recordset: [
        {
          query: "SELECT * FROM big_table",
          calls: 100,
          avg_time_ms: 55.5,
          query_id: "abc",
          total_time: 5550,
          avg_time: 55.5,
          row_cnt: 500,
          logical_reads: 1000,
          physical_reads: 50,
        },
      ],
      rowsAffected: [1],
    };
  }

  if (upper.includes("INFORMATION_SCHEMA.COLUMNS")) {
    return {
      recordset: [
        {
          TABLE_SCHEMA: "dbo",
          TABLE_NAME: "users",
          COLUMN_NAME: "id",
          DATA_TYPE: "int",
          IS_NULLABLE: "NO",
          COLUMN_DEFAULT: null,
          ORDINAL_POSITION: 1,
        },
        {
          TABLE_SCHEMA: "dbo",
          TABLE_NAME: "users",
          COLUMN_NAME: "name",
          DATA_TYPE: "nvarchar",
          IS_NULLABLE: "YES",
          COLUMN_DEFAULT: null,
          ORDINAL_POSITION: 2,
        },
        {
          TABLE_SCHEMA: "dbo",
          TABLE_NAME: "orders",
          COLUMN_NAME: "id",
          DATA_TYPE: "int",
          IS_NULLABLE: "NO",
          COLUMN_DEFAULT: null,
          ORDINAL_POSITION: 1,
        },
      ],
      rowsAffected: [3],
    };
  }

  if (upper.includes("SYS.TABLES") && upper.includes("SYS.SCHEMAS") && upper.includes("SYS.PARTITIONS")) {
    return {
      recordset: [
        { schema_name: "dbo", table_name: "users", row_count: 100 },
        { schema_name: "dbo", table_name: "orders", row_count: 500 },
      ],
      rowsAffected: [2],
    };
  }

  // Table stats (for getTableStats - SYS.ALLOCATION_UNITS)
  if (upper.includes("SYS.TABLES") && upper.includes("SYS.ALLOCATION_UNITS")) {
    return {
      recordset: [
        {
          schema_name: "dbo",
          table_name: "users",
          row_count: 100,
          total_size_bytes: 81920,
          used_size_bytes: 65536,
          table_size_bytes: 49152,
          index_size_bytes: 16384,
          last_stats_update: "2026-02-14T00:00:00Z",
        },
        {
          schema_name: "dbo",
          table_name: "orders",
          row_count: 500,
          total_size_bytes: 163840,
          used_size_bytes: 131072,
          table_size_bytes: 98304,
          index_size_bytes: 32768,
          last_stats_update: "2026-02-14T00:00:00Z",
        },
      ],
      rowsAffected: [2],
    };
  }

  if (upper.includes("SYS.INDEXES") && upper.includes("IS_PRIMARY_KEY = 1")) {
    return {
      recordset: [{ schema_name: "dbo", table_name: "users", column_name: "id" }],
      rowsAffected: [1],
    };
  }

  if (upper.includes("SYS.FOREIGN_KEYS")) {
    return {
      recordset: [
        { schema_name: "dbo", table_name: "orders", column_name: "user_id", ref_table: "users", ref_column: "id" },
      ],
      rowsAffected: [1],
    };
  }

  // Index stats (for getIndexStats - SYS.DM_DB_INDEX_USAGE_STATS)
  if (upper.includes("SYS.INDEXES") && upper.includes("SYS.DM_DB_INDEX_USAGE_STATS")) {
    return {
      recordset: [
        {
          schema_name: "dbo",
          table_name: "users",
          index_name: "PK_users",
          index_type: "CLUSTERED",
          is_unique: true,
          is_primary_key: true,
          index_size_bytes: 16384,
          scans: 250,
        },
        {
          schema_name: "dbo",
          table_name: "users",
          index_name: "IX_users_name",
          index_type: "NONCLUSTERED",
          is_unique: false,
          is_primary_key: false,
          index_size_bytes: 8192,
          scans: 120,
        },
      ],
      rowsAffected: [2],
    };
  }

  // Index columns (for getIndexStats second query)
  if (upper.includes("SYS.INDEX_COLUMNS") && upper.includes("SYS.COLUMNS") && upper.includes("KEY_ORDINAL")) {
    return {
      recordset: [
        { schema_name: "dbo", table_name: "users", index_name: "PK_users", column_name: "id", key_ordinal: 1 },
        { schema_name: "dbo", table_name: "users", index_name: "IX_users_name", column_name: "name", key_ordinal: 1 },
      ],
      rowsAffected: [2],
    };
  }

  if (upper.includes("SYS.INDEXES") && upper.includes("IS_PRIMARY_KEY = 0")) {
    return {
      recordset: [
        {
          schema_name: "dbo",
          table_name: "users",
          index_name: "IX_users_name",
          is_unique: false,
          column_name: "name",
          key_ordinal: 1,
        },
      ],
      rowsAffected: [1],
    };
  }

  if (
    upper.includes("UPDATE STATISTICS") ||
    upper.includes("SP_UPDATESTATS") ||
    upper.includes("DBCC CHECKDB") ||
    upper.includes("ALTER INDEX") ||
    upper.includes("KILL")
  ) {
    return { recordset: [], rowsAffected: [0] };
  }

  if (upper.includes("@@VERSION")) {
    return { recordset: [{ version: "Microsoft SQL Server 2022 - 16.0.1000.6" }], rowsAffected: [1] };
  }

  if (upper.includes("SYS.DM_OS_SYS_INFO")) {
    return {
      recordset: [{ sqlserver_start_time: new Date(Date.now() - 86400 * 1000).toISOString(), uptime_seconds: 86400 }],
      rowsAffected: [1],
    };
  }

  // Table/index counts for overview
  if (upper.includes("SYS.TABLES") && upper.includes("TABLE_COUNT") && upper.includes("INDEX_COUNT")) {
    return { recordset: [{ table_count: 5, index_count: 12 }], rowsAffected: [1] };
  }

  // Database size bytes for overview
  if (upper.includes("SYS.DATABASE_FILES") && upper.includes("SIZE_BYTES")) {
    return { recordset: [{ size_bytes: 536870912 }], rowsAffected: [1] };
  }

  // Default
  return { recordset: [{ id: 1, name: "test" }], rowsAffected: [1] };
}

// ---------------------------------------------------------------------------
// Test config
// ---------------------------------------------------------------------------

const baseConfig: LegacyConnection = {
  host: "localhost",
  port: 1433,
  database: "testdb",
  user: "sa",
  password: randomUUID(),
};

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("MSSQLProvider", () => {
  let provider: MssqlSession;

  beforeEach(() => {
    mockQueryFn = async (sql: string) => defaultQuery(sql);
    capturedInputs = [];
    cancelShouldThrow = false;
    loginAnswer = null;
    provider = newSession(baseConfig);
  });

  afterEach(async () => {
    try {
      await provider.disconnect();
    } catch {
      /* ignore */
    }
  });

  // =========================================================================
  // 1. Validation
  // =========================================================================

  describe("validation", () => {
    test("throws DatabaseConfigError when host is missing", () => {
      const refused = thrownBy(() => {
        newSession({
          ...baseConfig,
          host: undefined,
          connectionString: undefined,
        } as LegacyConnection);
      });
      expect(kindOf(refused)).toBe("config");
    });

    test("throws DatabaseConfigError when database is missing", () => {
      const refused = thrownBy(() => {
        newSession({
          ...baseConfig,
          database: undefined,
          connectionString: undefined,
        } as LegacyConnection);
      });
      expect(kindOf(refused)).toBe("config");
    });

    test("a connection string does not stand in for host and database", () => {
      // The provider builds from its own fields only: a connection string is not among the fields SQL Server takes
      // (`CONNECTION_STRING_ACCEPTED`), so it neither replaces a missing host nor a missing database.
      const connectionString = "Server=db.example;Database=app;";
      expect(() => {
        newSession({ ...baseConfig, host: undefined, connectionString } as LegacyConnection);
      }).toThrow("Host is required for SQL Server");
      expect(() => {
        newSession({ ...baseConfig, database: undefined, connectionString } as LegacyConnection);
      }).toThrow("Database name is required for SQL Server");
    });
  });

  // =========================================================================
  // 2. Connect / Disconnect
  // =========================================================================

  // =========================================================================
  // TLS
  // =========================================================================

  describe("the TLS options handed to tedious", () => {
    const connectWithSSL = async (mode: TlsSettings["mode"]) => {
      provider = newSession({ ...baseConfig, ssl: { mode } });
      await provider.connect();
      return lastPoolConfig.options;
    };

    test("mode disable turns encryption off", async () => {
      expect(await connectWithSSL("disable")).toMatchObject({ encrypt: false });
    });

    test("mode require encrypts and trusts whatever certificate is presented", async () => {
      expect(await connectWithSSL("require")).toMatchObject({ encrypt: true, trustServerCertificate: true });
    });

    // D26: SQL Server needed no code change to answer for `verify-system`. tedious has one
    // knob, `trustServerCertificate`, and turning it off is already "validate the chain and
    // the name against the host's trust store" - there is no separate CA channel here, so
    // verify-system, verify-ca and verify-full all land on the same call. This pins that the
    // widened union did not silently fall through to the trusting branch.
    test("mode verify-system validates the certificate, like the two verify-* modes", async () => {
      expect(await connectWithSSL("verify-system")).toMatchObject({ encrypt: true, trustServerCertificate: false });
      expect(await connectWithSSL("verify-ca")).toMatchObject({ encrypt: true, trustServerCertificate: false });
      expect(await connectWithSSL("verify-full")).toMatchObject({ encrypt: true, trustServerCertificate: false });
    });

    // tedious checks the certificate against `serverName` when set, else against the server it dials. Directly that is
    // the host, and tedious keeps the name of an Azure gateway's redirect target, which `serverName` would override.
    test("a direct connection names no serverName, so tedious checks the host it dials", async () => {
      expect(await connectWithSSL("verify-full")).not.toHaveProperty("serverName");
      expect(lastPoolConfig.server).toBe("localhost");
    });

    // Core dials the tunnel's local forward and writes it into host and port, and the far end beside them.
    const tunnelled = (farEnd: string, fields: Partial<LegacyConnection>) => ({
      ...baseConfig,
      host: "127.0.0.1",
      port: 41433,
      tunnelFarEnd: { host: farEnd, port: 1433 },
      ...fields,
    });

    test("through an SSH tunnel, tedious checks the certificate against the tunnel's far end", async () => {
      provider = newSession(tunnelled("sql.far.example", { ssl: { mode: "verify-full" } }));
      await provider.connect();
      expect(lastPoolConfig.server).toBe("127.0.0.1");
      expect(lastPoolConfig.options).toMatchObject({ trustServerCertificate: false, serverName: "sql.far.example" });
    });

    test("through an SSH tunnel to an Azure SQL host with no SSL panel, the certificate is verified", async () => {
      provider = newSession(tunnelled("studio.database.windows.net", {}));
      await provider.connect();
      expect(lastPoolConfig.options).toMatchObject({
        encrypt: true,
        trustServerCertificate: false,
        serverName: "studio.database.windows.net",
      });
    });
  });

  describe("connect / disconnect", () => {
    test("connect creates pool and marks connected", async () => {
      await provider.connect();
      expect(isConnected(provider)).toBe(true);
    });

    test("disconnect closes pool and marks disconnected", async () => {
      await provider.connect();
      await provider.disconnect();
      expect(isConnected(provider)).toBe(false);
    });

    // The package reads the instance's port from SQL Server Browser itself (src/instance-port.ts), through the open's
    // egress service, where the legacy provider handed tedious the instance name and left the lookup to it. A responder
    // on 127.0.0.1 at the Browser's own UDP port stands in for the Browser, the same step on Linux, macOS and Windows.
    test("a named instance's port is read from SQL Server Browser, and the driver is handed the port, never the instance name", async () => {
      const browser = createSocket("udp4");
      const data = Buffer.from("ServerName;SQLHOST;InstanceName;SQLEXPRESS;IsClustered;No;tcp;14330;;", "latin1");
      const header = Buffer.from([0x05, data.length & 0xff, data.length >> 8]);
      browser.on("message", (_message, from) => browser.send(Buffer.concat([header, data]), from.port, from.address));
      await new Promise<void>((resolve, reject) => {
        browser.once("error", reject);
        browser.bind(SQL_BROWSER_PORT, "127.0.0.1", resolve);
      });
      try {
        provider = newSession({ ...baseConfig, host: "127.0.0.1", instanceName: "SQLEXPRESS" });
        await provider.connect();
      } finally {
        browser.close();
      }

      const config = lastPoolConfig as { options?: { instanceName?: string }; port?: number };
      expect(config.options).not.toHaveProperty("instanceName");
      expect(config.port).toBe(14330);
    });

    test("a pool that fails to close still leaves the provider disconnected", async () => {
      await provider.connect();
      const close = spyOn(lastPool!, "close").mockRejectedValue(new Error("socket hang up"));

      await provider.disconnect();

      expect(close).toHaveBeenCalledTimes(1);
      expect(isConnected(provider)).toBe(false);
    });

    test("double connect is idempotent", async () => {
      await provider.connect();
      await provider.connect(); // should not throw
      expect(isConnected(provider)).toBe(true);
    });

    // ── Pool error events (#298) ─────────────────────────────────────────────

    // The package writes no log line (the legacy provider's `[MSSQL]` console line went with the move): the listener
    // is what keeps a background error from being an uncaught exception, and it is all that is left.
    test("a pool error is logged and does not escalate past the provider", async () => {
      await provider.connect();
      const errorSpy = spyOn(console, "error").mockImplementation(() => {});

      try {
        expect(() => lastPool?.emit("error", new Error("socket hang up"))).not.toThrow();
        expect(errorSpy).not.toHaveBeenCalled();
      } finally {
        errorSpy.mockRestore();
      }
    });

    test("the pool carries exactly one error listener, and a repeat connect adds none", async () => {
      await provider.connect();
      await provider.connect();

      expect(lastPool?.listenerCount("error")).toBe(1);
    });

    // ── Login error tokens (#1451) ───────────────────────────────────────────

    test("a database that does not exist reports the server's 4060, not the 18456 that follows it", async () => {
      loginAnswer = {
        tokens: [
          { number: 4060, message: 'Cannot open database "nope_db" requested by the login. The login failed.' },
          { number: 18456, message: "Login failed for user 'sa'." },
        ],
        error: new Error("Login failed for user 'sa'."),
      };

      await expect(provider.connect()).rejects.toThrow(
        'Failed to connect to SQL Server: Cannot open database "nope_db" requested by the login. The login failed.',
      );
    });

    test("a login that fails with 18456 alone keeps its own sentence", async () => {
      loginAnswer = {
        tokens: [{ number: 18456, message: "Login failed for user 'sa'." }],
        error: new Error("Login failed for user 'sa'."),
      };

      await expect(provider.connect()).rejects.toThrow("Failed to connect to SQL Server: Login failed for user 'sa'.");
    });
  });

  // =========================================================================
  // 3. query()
  // =========================================================================

  describe("query()", () => {
    test("returns rows from recordset", async () => {
      await provider.connect();
      const result = await provider.query("SELECT id, name FROM users");

      expect(result.rows).toBeArray();
      expect(result.rows.length).toBeGreaterThan(0);
      expect(result.fields).toBeArray();
      expect(typeof result.executionTime).toBe("number");
    });

    test("binds positional parameters as p1..pN inputs", async () => {
      await provider.connect();
      const result = await provider.query("SELECT * FROM users WHERE id = @p1 AND name = @p2", [42, "alice"]);

      expect(result.rows).toBeArray();
      expect(capturedInputs).toEqual([
        { name: "p1", value: 42 },
        { name: "p2", value: "alice" },
      ]);
    });

    // The refusals section 12.1 measured on SQL Server 2022 for a principal without the grant: INSERT, UPDATE and
    // DELETE answer Msg 229 and CREATE TABLE Msg 262, and mssql carries the server's number on the error.
    test.each([
      ["229", "The INSERT permission was denied on the object 'orders', database 'shop', schema 'dbo'.", 229, 14],
      ["262", "CREATE TABLE permission denied in database 'shop'.", 262, 16],
    ])("a missing permission (Msg %s) is a PermissionDeniedError answered 403", async (_msg, message, number, cls) => {
      await provider.connect();
      mockQueryFn = async () => {
        throw Object.assign(new Error(message), { code: "EREQUEST", number, class: cls, state: 1 });
      };

      const refused = await provider.query("INSERT INTO orders VALUES (1)").catch((error: unknown) => error);

      // Studio answers the `permission` kind 403 (src/lib/api/package-errors.ts), as it answered the legacy class.
      expect(kindOf(refused)).toBe("permission");
      expect((refused as MssqlError).message).toBe(`Permission denied: ${message}`);
    });

    test("a refused login, which tedious raises without the server's number, is still an AuthenticationError", async () => {
      await provider.connect();
      mockQueryFn = async () => {
        throw Object.assign(new Error("Login failed for user 'app'."), { code: "ELOGIN" });
      };

      const refused = await provider.query("SELECT 1").catch((error: unknown) => error);

      // Studio answers the `authentication` kind 401, as it answered the legacy class.
      expect(kindOf(refused)).toBe("authentication");
    });
  });

  // =========================================================================
  // 3b. escapeIdentifier() dialect override
  // =========================================================================

  describe("escapeIdentifier()", () => {
    test("wraps identifiers in brackets and escapes closing brackets", () => {
      const providerAny = provider as unknown as { escapeIdentifier(identifier: string): string };
      expect(providerAny.escapeIdentifier("users")).toBe("[users]");
      expect(providerAny.escapeIdentifier("weird]name")).toBe("[weird]]name]");
    });
  });

  // =========================================================================
  // 4. getCapabilities()
  // =========================================================================

  // The legacy provider's capabilities and labels are the manifest's facts now (libredb-provider.json), which Studio's
  // host reads in their place: each case below reads the fact the legacy one read, where the manifest states it.
  describe("getCapabilities()", () => {
    // #U9: DBCC CHECKDB takes no object, and `runMaintenance` ignores the target for
    // it - a per-table Check control would have named one table and checked the
    // database.
    test("declares the target grammar of every maintenance operation", () => {
      const specs = composeMaintenance(ENGINE.facets as Facets).maintenanceSpecs;

      expect(
        Object.fromEntries(
          specs.map((spec) => [spec.operation, { label: spec.label, perEntity: spec.perEntity, global: spec.global }]),
        ),
      ).toEqual({
        analyze: { label: "Update Statistics", perEntity: true, global: true },
        check: { label: "Check Database", perEntity: false, global: true },
        optimize: { label: "Rebuild Indexes", perEntity: true, global: true },
        kill: { label: "Kill Session", perEntity: false, global: false },
      });
      expect(specs.map((spec) => spec.operation).sort()).toEqual(
        [...composeMaintenance(ENGINE.facets as Facets).maintenance].sort(),
      );
    });

    // #1822: the Create Table form's grammar is the provider's declaration, not a row in the component.
    test("declares the SQL Server Create Table grammar", () => {
      expect(ENGINE.sqlWriting.forms.createTable).toEqual({
        autoIncrement: { clause: "INT IDENTITY(1,1) PRIMARY KEY", sequence: false },
        columnConstraints: true,
        keyType: "INT",
        types: [
          "VARCHAR(255)",
          "NVARCHAR(MAX)",
          "INT",
          "BIGINT",
          "BIT",
          "DATETIME2",
          "DATE",
          "UNIQUEIDENTIFIER",
          "DECIMAL(10,2)",
        ],
      });
    });

    test("the vacuum label names the index rebuild, and the surfaces send that", () => {
      const labels = ENGINE.presentation.labels;

      expect(labels.vacuumAction).toBe("Rebuild Indexes");
      expect(labels.vacuumActionOperation).toBe("optimize");
      // A redirected slot must name an operation the provider really declares,
      // otherwise the card it gates could only ever produce a 400.
      expect(ENGINE.facets.maintenance).toContain("optimize");
    });
    test("returns correct capabilities for MSSQL", () => {
      expect(ENGINE.connection.defaults.port).toBe(1433);
      expect(ENGINE.facets.maintenance).toContain("analyze");
      expect(ENGINE.facets.maintenance).toContain("check");
      expect(ENGINE.facets.maintenance).toContain("optimize");
      expect(ENGINE.facets.maintenance).toContain("kill");
      // Explain is intentionally disabled until a SQL Server dialect wrapper exists (#126):
      // the UI's EXPLAIN builder has no SET SHOWPLAN_* flow, so advertising the capability
      // made the Explain action silently run the unmodified query.
      expect(Object.hasOwn(ENGINE.editor, "explainFormat")).toBe(false);
      // A pasted `mssql://` or `sqlserver://` URL, or an ADO.NET `Server=...` string, fills the dialog's fields.
      expect(ENGINE.connection.connectionString.paste.formats).toEqual([
        "mssql://",
        "sqlserver://",
        "Server=\u2026 (ADO.NET)",
      ]);
      // `UPDATE t SET c = v WHERE pk = v` is core T-SQL DML - the shape the inline
      // row editor builds (#269).
      expect(ENGINE.sqlWriting.forms.inlineRowEdit).toBe("offered");
      expect(ENGINE.sqlWriting.forms.testData).toBe("offered");
      // `OFFSET m ROWS FETCH NEXT n ROWS ONLY` from this provider's own override; page
      // one is `SELECT TOP n`, so the two pages are structurally different statements (#816).
      expect(manifestJson.calls.console.execute.honours).toContain("offset");
      // The mssql Transaction object over one held pool connection (#464).
      expect(manifestJson.calls.console.transaction).toBe("offered");
      // This engine declares foreign keys, so an empty `foreignKeys` list is a fact about
      // the schema or the role, never about the engine (#414).
      expect(ENGINE.objects.declaresForeignKeys).toBe(true);
    });
  });

  // =========================================================================
  // 5. getLabels()
  // =========================================================================

  describe("getLabels()", () => {
    test("returns Update Statistics as analyzeAction", () => {
      expect(ENGINE.presentation.labels.analyzeAction).toBe("Update Statistics");
    });

    // Until #U12 the monitoring Queries panel told a SQL Server DBA to install a
    // PostgreSQL extension. `getSlowQueries()` reads sys.dm_exec_query_stats and
    // swallows a failure into `[]`, so the permission on that DMV is what it must name.
    test("names sys.dm_exec_query_stats, not a Postgres extension, as the source of query stats", () => {
      const { slowQueriesEmptyState } = ENGINE.presentation.labels;

      expect(slowQueriesEmptyState).toContain("sys.dm_exec_query_stats");
      expect(slowQueriesEmptyState).toContain("VIEW SERVER STATE");
      expect(slowQueriesEmptyState).not.toContain("pg_stat_statements");
    });
  });

  // =========================================================================
  // 6. prepareQuery()
  // =========================================================================

  describe("prepareQuery()", () => {
    test("SELECT gets TOP N", () => {
      const result = provider.prepareQuery("SELECT * FROM users");
      expect(result.query).toMatch(/SELECT\s+TOP\s+\d+/i);
      expect(result.wasLimited).toBe(true);
    });

    test("SELECT with offset gets OFFSET FETCH and ORDER BY injected", () => {
      const result = provider.prepareQuery("SELECT * FROM users", { offset: 10, limit: 50 });
      expect(result.query).toContain("ORDER BY");
      expect(result.query).toContain("OFFSET 10 ROWS");
      expect(result.query).toContain("FETCH NEXT 50 ROWS ONLY");
      expect(result.wasLimited).toBe(true);
    });

    // A limit and an offset are held to the rule the shared limiter holds them to (`assertRowBounds`).
    describe("a limit or an offset that is not a row bound", () => {
      const values: Array<[string, unknown]> = [
        ["a numeric string", "10"],
        ["a fraction", 1.5],
        ["a negative number", -1],
        ["null", null],
        ["an array", [10]],
        ["the first integer past Number.MAX_SAFE_INTEGER", 2 ** 53],
      ];

      test.each(values)("refuses %s as the limit with a QueryError", (_name, limit) => {
        const run = () => provider.prepareQuery("SELECT * FROM users", { limit: limit as number });
        expect(kindOf(thrownBy(run))).toBe("query");
        expect(run).toThrow("The row limit must be a non-negative integer");
      });

      test.each(values)("refuses %s as the offset with a QueryError", (_name, offset) => {
        const run = () => provider.prepareQuery("SELECT * FROM users", { offset: offset as number });
        expect(kindOf(thrownBy(run))).toBe("query");
        expect(run).toThrow("The row offset must be a non-negative integer");
      });
    });

    test("non-SELECT query is unchanged", () => {
      const sql = "INSERT INTO users (name) VALUES ('test')";
      const result = provider.prepareQuery(sql);
      expect(result.query).toBe(sql);
      expect(result.wasLimited).toBe(false);
    });

    test("existing TOP leaves query unchanged", () => {
      const sql = "SELECT TOP 10 * FROM users";
      const result = provider.prepareQuery(sql);
      expect(result.wasLimited).toBe(false);
    });

    test.each<[string, string]>([
      ["FETCH FIRST ROW ONLY (no count)", "SELECT * FROM users ORDER BY id FETCH FIRST ROW ONLY"],
      ["FETCH NEXT ROW ONLY (no count)", "SELECT * FROM users ORDER BY id FETCH NEXT ROW ONLY"],
      ["FETCH NEXT ROWS ONLY (no count)", "SELECT * FROM users ORDER BY id FETCH NEXT ROWS ONLY"],
      ["FETCH FIRST N ROWS WITH TIES", "SELECT * FROM users ORDER BY score DESC FETCH FIRST 10 ROWS WITH TIES"],
      ["FETCH FIRST ROW WITH TIES (no count)", "SELECT * FROM users ORDER BY id FETCH FIRST ROW WITH TIES"],
      [
        "OFFSET M ROWS FETCH NEXT N ROWS ONLY",
        "SELECT * FROM users ORDER BY id OFFSET 10 ROWS FETCH NEXT 20 ROWS ONLY",
      ],
      ["OFFSET M ROW FETCH FIRST ROW ONLY", "SELECT * FROM users ORDER BY id OFFSET 5 ROW FETCH FIRST ROW ONLY"],
      ["lowercase and irregular spacing on FETCH", "select * from users order by id   fetch   first   row   only"],
    ])("existing %s leaves query unchanged without splicing TOP (#1930)", (_label, sql) => {
      const result = provider.prepareQuery(sql);
      expect(result.query).toBe(sql);
      expect(result.wasLimited).toBe(false);
    });

    test.each<[string, string, string]>([
      [
        "FETCH FIRST ROW ONLY inside a subquery",
        "SELECT * FROM (SELECT * FROM users ORDER BY id OFFSET 0 ROWS FETCH FIRST ROW ONLY) sub",
        "SELECT TOP 500 * FROM (SELECT * FROM users ORDER BY id OFFSET 0 ROWS FETCH FIRST ROW ONLY) sub",
      ],
      [
        "FETCH FIRST ROW ONLY inside a string literal",
        "SELECT * FROM users WHERE note = 'FETCH FIRST ROW ONLY'",
        "SELECT TOP 500 * FROM users WHERE note = 'FETCH FIRST ROW ONLY'",
      ],
      [
        "FETCH FIRST ROW ONLY inside a line comment",
        "SELECT * FROM users -- FETCH FIRST ROW ONLY",
        "SELECT TOP 500 * FROM users -- FETCH FIRST ROW ONLY",
      ],
      [
        "FETCH FIRST N ROWS WITH TIES inside a block comment",
        "SELECT * FROM users /* FETCH FIRST 10 ROWS WITH TIES */",
        "SELECT TOP 500 * FROM users /* FETCH FIRST 10 ROWS WITH TIES */",
      ],
    ])("still injects TOP into the outer query when %s (#1930)", (_label, sql, expectedQuery) => {
      const result = provider.prepareQuery(sql, { limit: 500 });
      expect(result.query).toBe(expectedQuery);
      expect(result.wasLimited).toBe(true);
    });

    test.each<[string, string, string]>([
      [
        "UNION",
        "SELECT id FROM a UNION SELECT id FROM b ORDER BY id",
        "SELECT id FROM a UNION SELECT id FROM b ORDER BY id OFFSET 0 ROWS FETCH NEXT 50 ROWS ONLY",
      ],
      [
        "UNION ALL",
        "SELECT id FROM a UNION ALL SELECT id FROM b ORDER BY id",
        "SELECT id FROM a UNION ALL SELECT id FROM b ORDER BY id OFFSET 0 ROWS FETCH NEXT 50 ROWS ONLY",
      ],
      [
        "INTERSECT",
        "SELECT id FROM a INTERSECT SELECT id FROM b ORDER BY id",
        "SELECT id FROM a INTERSECT SELECT id FROM b ORDER BY id OFFSET 0 ROWS FETCH NEXT 50 ROWS ONLY",
      ],
      [
        "EXCEPT",
        "SELECT id FROM a EXCEPT SELECT id FROM b ORDER BY id",
        "SELECT id FROM a EXCEPT SELECT id FROM b ORDER BY id OFFSET 0 ROWS FETCH NEXT 50 ROWS ONLY",
      ],
      [
        "a set operation behind a CTE",
        "WITH c AS (SELECT 1 AS id) SELECT id FROM c UNION ALL SELECT id FROM b ORDER BY id",
        "WITH c AS (SELECT 1 AS id) SELECT id FROM c UNION ALL SELECT id FROM b ORDER BY id OFFSET 0 ROWS FETCH NEXT 50 ROWS ONLY",
      ],
      [
        "a terminated statement",
        "SELECT id FROM a UNION ALL SELECT id FROM b ORDER BY id;",
        "SELECT id FROM a UNION ALL SELECT id FROM b ORDER BY id OFFSET 0 ROWS FETCH NEXT 50 ROWS ONLY;",
      ],
      [
        "a trailing line comment",
        "SELECT id FROM a UNION ALL SELECT id FROM b ORDER BY id -- newest first",
        "SELECT id FROM a UNION ALL SELECT id FROM b ORDER BY id OFFSET 0 ROWS FETCH NEXT 50 ROWS ONLY -- newest first",
      ],
    ])("pages an ordered top-level set operation at offset 0: %s", (_label, sql, expected) => {
      const result = provider.prepareQuery(sql, { limit: 50 });

      expect(result.query).toBe(expected);
      expect(result.wasLimited).toBe(true);
    });

    test.each<[string, string]>([
      ["UNION", "SELECT id FROM a UNION SELECT id FROM b"],
      ["UNION ALL", "SELECT id FROM a UNION ALL SELECT id FROM b"],
      ["INTERSECT", "SELECT id FROM a INTERSECT SELECT id FROM b"],
      ["EXCEPT", "SELECT id FROM a EXCEPT SELECT id FROM b"],
      ["unnamed first-arm columns", "SELECT COUNT(*) FROM a UNION ALL SELECT COUNT(*) FROM b"],
      ["ORDER BY only in a literal", "SELECT id FROM a UNION ALL SELECT id FROM b WHERE note = 'ORDER BY id'"],
      ["ORDER BY only in a comment", "SELECT id FROM a UNION ALL SELECT id FROM b -- ORDER BY id"],
      [
        "ORDER BY only in a subquery",
        "SELECT id FROM a UNION ALL SELECT id FROM (SELECT TOP 5 id FROM b ORDER BY id) s",
      ],
      ["ORDER BY only in a window", "SELECT ROW_NUMBER() OVER (ORDER BY id) AS rn FROM a UNION ALL SELECT 1 FROM b"],
    ])("declines an unordered top-level set operation: %s", (_label, sql) => {
      const result = provider.prepareQuery(sql, { limit: 50 });

      expect(result.query).toBe(sql);
      expect(result.wasLimited).toBe(false);
    });

    test.each<[string, string]>([
      ["FOR JSON", "SELECT id FROM a UNION ALL SELECT id FROM b ORDER BY id FOR JSON PATH"],
      ["FOR XML", "SELECT id FROM a UNION ALL SELECT id FROM b ORDER BY id FOR XML PATH"],
      ["OPTION", "SELECT id FROM a UNION ALL SELECT id FROM b ORDER BY id OPTION (HASH JOIN)"],
    ])("declines an ordered set operation ending in %s", (_label, sql) => {
      const result = provider.prepareQuery(sql, { limit: 50 });

      expect(result.query).toBe(sql);
      expect(result.wasLimited).toBe(false);
    });

    test.each<[string, string]>([
      ["TOP", "SELECT TOP 10 id FROM a UNION ALL SELECT id FROM b ORDER BY id"],
      ["DISTINCT TOP", "SELECT DISTINCT TOP 10 id FROM a UNION ALL SELECT id FROM b ORDER BY id"],
      ["a comment before TOP", "SELECT/* c */TOP 10 id FROM a UNION ALL SELECT id FROM b ORDER BY id"],
      ["TOP after a CTE", "WITH c AS (SELECT 1 AS id) SELECT TOP 10 id FROM c UNION ALL SELECT id FROM b ORDER BY id"],
    ])("declines a set operation whose first arm has %s", (_label, sql) => {
      const result = provider.prepareQuery(sql, { limit: 50 });

      expect(result.query).toBe(sql);
      expect(result.wasLimited).toBe(false);
    });

    test.each<[string, string]>([
      ["OFFSET FETCH", "SELECT id FROM a UNION SELECT id FROM b ORDER BY id OFFSET 0 ROWS FETCH NEXT 3 ROWS ONLY"],
      ["bare OFFSET", "SELECT id FROM a UNION SELECT id FROM b ORDER BY id OFFSET 10 ROWS"],
    ])("leaves a set operation with its own page unchanged: %s", (_label, sql) => {
      const result = provider.prepareQuery(sql, { limit: 50 });

      expect(result.query).toBe(sql);
      expect(result.wasLimited).toBe(false);
    });

    test("declines an unordered set operation at a later offset", () => {
      const sql = "SELECT id FROM a UNION ALL SELECT id FROM b";
      const result = provider.prepareQuery(sql, { limit: 5, offset: 10 });

      expect(result.query).toBe(sql);
      expect(result.wasLimited).toBe(false);
    });

    test("bounds the outer SELECT of a CTE", () => {
      const sql =
        "-- annotated\nWITH first_cte AS (SELECT 1 AS id), second_cte AS (SELECT 2 AS id) SELECT id FROM first_cte";
      const result = provider.prepareQuery(sql, { limit: 50 });

      expect(result.query).toBe(
        "-- annotated\nWITH first_cte AS (SELECT 1 AS id), second_cte AS (SELECT 2 AS id) SELECT TOP 50 id FROM first_cte",
      );
      expect(result.wasLimited).toBe(true);
    });

    test("bounds the outer SELECT of a CTE whose body holds a set operator", () => {
      const result = provider.prepareQuery("WITH c AS (SELECT 1 AS a UNION SELECT 2) SELECT a FROM c", { limit: 50 });

      expect(result.query).toBe("WITH c AS (SELECT 1 AS a UNION SELECT 2) SELECT TOP 50 a FROM c");
      expect(result.wasLimited).toBe(true);
    });

    test.each<[string, string, string]>([
      [
        "a window function",
        "SELECT id, ROW_NUMBER() OVER (ORDER BY id) AS rn FROM t",
        "SELECT id, ROW_NUMBER() OVER (ORDER BY id) AS rn FROM t ORDER BY (SELECT NULL) OFFSET 10 ROWS FETCH NEXT 5 ROWS ONLY",
      ],
      [
        "a literal",
        "SELECT id FROM t WHERE note = 'ORDER BY id'",
        "SELECT id FROM t WHERE note = 'ORDER BY id' ORDER BY (SELECT NULL) OFFSET 10 ROWS FETCH NEXT 5 ROWS ONLY",
      ],
    ])("adds the required ORDER BY when the only one is inside %s", (_label, sql, expected) => {
      const result = provider.prepareQuery(sql, { limit: 5, offset: 10 });

      expect(result.query).toBe(expected);
      expect(result.wasLimited).toBe(true);
    });

    // ── Leading comments (#275) ─────────────────────────────────────────────
    //
    // This path is the reason the classifier could not be fixed on its own. It
    // commits to `wasLimited: true` and then splices `TOP` in after the leading
    // `SELECT`; behind a comment the old `^(\s*SELECT\s+)` replace matched
    // nothing, so a comment-tolerant classifier alone would have made MSSQL
    // report a limit it never applied - worse than not limiting at all, because
    // the UI stops warning about the unbounded result set.

    describe("leading comments", () => {
      test.each<[string, string, string]>([
        ["a line comment", "-- annotated\nSELECT * FROM users", "-- annotated\nSELECT TOP 50 * FROM users"],
        ["a block comment", "/* annotated */ SELECT * FROM users", "/* annotated */ SELECT TOP 50 * FROM users"],
        ["a hash comment", "# annotated\nSELECT * FROM users", "# annotated\nSELECT TOP 50 * FROM users"],
        ["stacked comments", "-- a\n/* b */\nSELECT name FROM users", "-- a\n/* b */\nSELECT TOP 50 name FROM users"],
      ])("injects TOP after the real SELECT behind %s", (_label, sql, expected) => {
        const result = provider.prepareQuery(sql, { limit: 50 });

        expect(result.query).toBe(expected);
        expect(result.wasLimited).toBe(true);
      });

      test("keeps TOP after DISTINCT, which is where T-SQL wants it", () => {
        const result = provider.prepareQuery("/* annotated */ SELECT DISTINCT name FROM users", { limit: 50 });

        expect(result.query).toBe("/* annotated */ SELECT DISTINCT TOP 50 name FROM users");
        expect(result.wasLimited).toBe(true);
      });

      test("does not inject a second TOP into a commented, already-bounded SELECT", () => {
        const sql = "-- annotated\nSELECT TOP 10 * FROM users";

        const result = provider.prepareQuery(sql, { limit: 50 });

        expect(result.query).toBe(sql);
        expect(result.wasLimited).toBe(false);
        expect(result.query.match(/\bTOP\b/gi)).toHaveLength(1);
      });

      // A comment BETWEEN `SELECT` and `TOP` defeats the already-bounded probe,
      // which still wants literal whitespace there, so this path is reached with a
      // statement that is in fact bounded. Splicing here would produce
      // `SELECT TOP 50/*c*/TOP 10 ...` - two TOPs and a server-side syntax error,
      // where before this task the same input came back unchanged. Refusing to
      // splice is the honest answer: the statement already carries its own bound.
      test.each<[string, string]>([
        ["a comment between SELECT and TOP", "SELECT/* c */TOP 10 * FROM users"],
        ["a comment between SELECT and TOP, with DISTINCT", "SELECT/* c */DISTINCT TOP 10 name FROM users"],
        ["DISTINCT before an existing TOP", "SELECT DISTINCT TOP 10 name FROM users"],
      ])("does not splice a second TOP past %s", (_label, sql) => {
        const result = provider.prepareQuery(sql, { limit: 50 });

        expect(result.query).toBe(sql);
        expect(result.wasLimited).toBe(false);
        expect(result.query.match(/\bTOP\b/gi)).toHaveLength(1);
      });

      // ── Trailing comments (#280) ──────────────────────────────────────────
      //
      // The `TOP` head splice was never affected - it writes into the head, which
      // no trailing comment can reach - but the pagination branch appends at the
      // tail exactly as PostgreSQL's and Oracle's do, so it shared the defect.
      // Both are asserted here: the one that changes, and the one that must not.

      describe("trailing comments", () => {
        test("the offset branch appends before the comment", () => {
          const result = provider.prepareQuery("SELECT id FROM users -- daily check", { limit: 50, offset: 10 });

          expect(result.query).toBe(
            "SELECT id FROM users ORDER BY (SELECT NULL) OFFSET 10 ROWS FETCH NEXT 50 ROWS ONLY -- daily check",
          );
          expect(result.wasLimited).toBe(true);
        });

        test("the offset branch keeps the terminating semicolon outside the comment", () => {
          const result = provider.prepareQuery("SELECT id FROM users ORDER BY id; -- daily check", {
            limit: 50,
            offset: 10,
          });

          expect(result.query).toBe(
            "SELECT id FROM users ORDER BY id OFFSET 10 ROWS FETCH NEXT 50 ROWS ONLY; -- daily check",
          );
        });

        // The head splice is lossless whatever follows the statement, so it keeps
        // working where the tail may not be cut. A temp table is the case that
        // makes this matter: `#tmp` is everyday T-SQL and reads as a MySQL
        // comment to the shared scanner, so a tail append would have emitted
        // `SELECT * FROM ... OFFSET ... #tmp`.
        test.each<[string, string, string]>([
          ["a temp table", "SELECT * FROM #tmp", "SELECT TOP 50 * FROM #tmp"],
          [
            "a literal whose end is undeterminable",
            "SELECT id FROM users WHERE path = 'C:\\';",
            "SELECT TOP 50 id FROM users WHERE path = 'C:\\';",
          ],
        ])("still splices TOP into %s", (_label, sql, expected) => {
          const result = provider.prepareQuery(sql, { limit: 50 });

          expect(result.query).toBe(expected);
          expect(result.wasLimited).toBe(true);
        });

        // `TOP` and `OFFSET … FETCH` cannot both appear in one query expression
        // (Msg 10741), so the splice must not fire on a page the user already
        // bounded. It does not, because a refused cut still reports the whole
        // statement, and the already-bounded probe reads that.
        test("does not splice TOP into a temp-table page that already carries a bound", () => {
          const sql = "SELECT * FROM #tmp ORDER BY id OFFSET 0 ROWS FETCH NEXT 10 ROWS ONLY";

          const result = provider.prepareQuery(sql, { limit: 50 });

          expect(result.query).toBe(sql);
          expect(result.wasLimited).toBe(false);
        });

        test("the offset branch declines on a literal whose end is undeterminable", () => {
          const sql = "SELECT id FROM users WHERE path = 'C:\\';";

          const result = provider.prepareQuery(sql, { limit: 50, offset: 10 });

          expect(result.query).toBe(sql);
          expect(result.wasLimited).toBe(false);
        });

        // A temp table used to reach the same refusal, and it no longer does: this
        // provider now tells the shared reader that `#` is code in T-SQL (#292), so
        // `#tmp` is the statement's own text, the end is cuttable and the page is
        // appended where T-SQL wants it. The refusal was never about temp tables
        // being unsafe to page - it was the price of a reader that could not tell
        // `#tmp` from `# note`.
        test("the offset branch now pages a temp-table read, which T-SQL accepts", () => {
          const result = provider.prepareQuery("SELECT * FROM #tmp ORDER BY id", { limit: 50, offset: 10 });

          expect(result.query).toBe("SELECT * FROM #tmp ORDER BY id OFFSET 10 ROWS FETCH NEXT 50 ROWS ONLY");
          expect(result.wasLimited).toBe(true);
        });

        test("the TOP head splice is unchanged by a trailing comment", () => {
          const result = provider.prepareQuery("SELECT * FROM users -- daily check", { limit: 50 });

          expect(result.query).toBe("SELECT TOP 50 * FROM users -- daily check");
          expect(result.wasLimited).toBe(true);
        });

        // ── The `#` grammar is T-SQL's here (#292) ──────────────────────────
        //
        // This block records the shape the trailing-comment note above had to
        // leave open: put trivia AFTER the bound of a temp-table page and the
        // whole line vanished into a "comment" that starts at `#tmp`, so the
        // end-anchored probe saw no bound and a `TOP` was spliced alongside an
        // `OFFSET … FETCH` that SQL Server rejects outright (Msg 10741). Naming
        // the dialect closes it at the root: `#` is never a comment in T-SQL.
        test.each<[string, string]>([
          ["a trailing line comment", "SELECT * FROM #tmp ORDER BY id OFFSET 0 ROWS FETCH NEXT 10 ROWS ONLY -- daily"],
          [
            "a trailing block comment",
            "SELECT * FROM #tmp ORDER BY id OFFSET 0 ROWS FETCH NEXT 10 ROWS ONLY /* daily */",
          ],
          [
            "a terminator and a comment",
            "SELECT * FROM #tmp ORDER BY id OFFSET 0 ROWS FETCH NEXT 10 ROWS ONLY; -- daily",
          ],
        ])("does not splice TOP into an already-paged temp-table read carrying %s", (_label, sql) => {
          const result = provider.prepareQuery(sql, { limit: 50 });

          expect(result.query).toBe(sql);
          expect(result.wasLimited).toBe(false);
        });

        // Fixture discipline: a bracket-quoted NAME carrying a hash, read from a
        // temp table - two constructs the scanner does not model as a unit. The
        // emitted text is asserted whole, because the failure mode this milestone
        // shipped last time was a bound spliced INTO a bracketed name.
        test("splices TOP ahead of a bracket-quoted name carrying a hash", () => {
          const result = provider.prepareQuery("SELECT [a#b] FROM #tmp", { limit: 50 });

          expect(result.query).toBe("SELECT TOP 50 [a#b] FROM #tmp");
          expect(result.wasLimited).toBe(true);
        });

        // ── `[…]` stays a quoted NAME here (#295) ───────────────────────────
        //
        // The bracket grammar is now the dialect's answer, and T-SQL's is the one
        // the shared reader always applied: everything between the brackets is the
        // name - an apostrophe, a comment marker, a semicolon - and a doubled `]`
        // is how a bracket inside one is written, which is exactly what this
        // provider's own `escapeIdentifier` emits. ClickHouse gets the array
        // reading instead, and teaching THIS scan to step over string literals is
        // what would break the first row below.
        test.each<[string, string, string]>([
          ["an apostrophe", "SELECT [it's] FROM users", "SELECT TOP 50 [it's] FROM users"],
          ["a doubled close bracket", "SELECT [a]]b] FROM users", "SELECT TOP 50 [a]]b] FROM users"],
          ["a comment marker", "SELECT [a--b] FROM users", "SELECT TOP 50 [a--b] FROM users"],
          ["a semicolon", "SELECT [a;b] FROM users", "SELECT TOP 50 [a;b] FROM users"],
        ])("splices TOP ahead of a bracket-quoted name carrying %s", (_label, sql, expected) => {
          const result = provider.prepareQuery(sql, { limit: 50 });

          expect(result.query).toBe(expected);
          expect(result.wasLimited).toBe(true);
        });

        test("pages a bracket-quoted name carrying an apostrophe, appending at the real end", () => {
          // The tail branch is where a misread name costs more than a bound: the
          // page has to land after the whole name, not inside it.
          const result = provider.prepareQuery("SELECT [it's] FROM users ORDER BY id", { limit: 50, offset: 10 });

          expect(result.query).toBe("SELECT [it's] FROM users ORDER BY id OFFSET 10 ROWS FETCH NEXT 50 ROWS ONLY");
          expect(result.wasLimited).toBe(true);
        });
      });

      test("appends OFFSET FETCH to a commented SELECT, which needs no head rewrite", () => {
        const result = provider.prepareQuery("-- annotated\nSELECT * FROM users", { limit: 50, offset: 10 });

        expect(result.query).toContain("-- annotated\n");
        expect(result.query).toContain("OFFSET 10 ROWS");
        expect(result.query).toContain("FETCH NEXT 50 ROWS ONLY");
        expect(result.wasLimited).toBe(true);
      });
    });

    // ── Block comments NEST here (#300) ──────────────────────────────────────
    //
    // T-SQL supports nested comments: a `/*` anywhere inside a comment opens a
    // nested one and needs its own `*/` ("Slash Star (Block Comment)"). Read flat,
    // the text between the inner `*/` and the comment's real end reaches the
    // readers as code - and on THIS provider that is worse than a lost bound,
    // because the `TOP` splice writes into the head at an index that reading
    // chose. The first row below is the shape it emitted: a `TOP` placed after a
    // `DISTINCT` that is inside the comment, so SQL Server saw
    // `SELECT name FROM t` - unbounded - while this method reported a limit.
    describe("nested block comments", () => {
      test("splices TOP before the whole comment rather than into it", () => {
        const result = provider.prepareQuery("SELECT /* a /* b */ DISTINCT */ name FROM t", { limit: 50 });

        expect(result.query).toBe("SELECT TOP 50 /* a /* b */ DISTINCT */ name FROM t");
        expect(result.wasLimited).toBe(true);
      });

      test("still keeps TOP after a DISTINCT that follows the whole comment", () => {
        const result = provider.prepareQuery("SELECT /* a /* b */ c */ DISTINCT name FROM t", { limit: 50 });

        expect(result.query).toBe("SELECT /* a /* b */ c */ DISTINCT TOP 50 name FROM t");
        expect(result.wasLimited).toBe(true);
      });

      test("bounds a read behind a leading nested comment", () => {
        const result = provider.prepareQuery("/* a /* b */ x */ SELECT name FROM t", { limit: 50 });

        expect(result.query).toBe("/* a /* b */ x */ SELECT TOP 50 name FROM t");
        expect(result.wasLimited).toBe(true);
      });

      test("adds no clause to a write a nested comment hid inside a CTE list", () => {
        const sql =
          "WITH recent AS (\n  /* outer /* inner */ ) SELECT 1 */\n  SELECT id FROM logs\n)\nINSERT INTO archive (id) SELECT id FROM recent";

        const result = provider.prepareQuery(sql, { limit: 50 });

        expect(result.query).toBe(sql);
        expect(result.wasLimited).toBe(false);
      });

      test("adds no clause where the nested comment never closes", () => {
        const sql = "/* a /* b */ SELECT name FROM t";

        const result = provider.prepareQuery(sql, { limit: 50 });

        expect(result.query).toBe(sql);
        expect(result.wasLimited).toBe(false);
      });
    });

    // ── A statement that already carries a page (#293) ───────────────────────
    //
    // `TOP` and `OFFSET … FETCH` may not both appear in one query expression, so
    // adding a row-count clause to a statement that already carries a page does
    // not return too many rows - SQL Server rejects the statement outright
    // (Msg 10741) while this method reports `wasLimited: true`. Two shapes reach
    // that, and neither of them is the hash #292 closed at the root:
    //
    // 1. The statement's end may not be CUT. The already-bounded probes in the
    //    shared limiter are anchored at the end of the statement's own text, and
    //    where the cut is refused that text still carries the trailing trivia -
    //    so a real page written BEFORE a trailing comment sits away from the
    //    anchor and reads as absent.
    // 2. `OFFSET n ROWS` with no `FETCH` tail is a complete T-SQL page that the
    //    shared probes do not recognise at all: they want a `FETCH … ROWS ONLY`
    //    tail or a bare `OFFSET n` at the very end, and this form is neither.
    describe("statements that already carry a page", () => {
      // Shape 1. Every row carries a real page AND real trailing trivia; what
      // differs is only the reason the end cannot be cut. The emitted text is
      // asserted whole, because what this closes is an emitted statement the
      // server refuses rather than one that returns too many rows.
      test.each<[string, string]>([
        [
          "a literal whose end is undeterminable",
          "SELECT id FROM users WHERE path = 'C:\\' ORDER BY id OFFSET 0 ROWS FETCH NEXT 10 ROWS ONLY -- daily",
        ],
        [
          "an unterminated block comment",
          "SELECT id FROM users ORDER BY id OFFSET 0 ROWS FETCH NEXT 10 ROWS ONLY /* daily",
        ],
        [
          "an unterminated bracket-quoted name",
          "SELECT [abc FROM users ORDER BY id OFFSET 0 ROWS FETCH NEXT 10 ROWS ONLY -- daily",
        ],
      ])("adds no TOP to a paged read whose end cannot be cut for %s", (_label, sql) => {
        const result = provider.prepareQuery(sql, { limit: 50 });

        expect(result.query).toBe(sql);
        expect(result.wasLimited).toBe(false);
        expect(result.query).not.toMatch(/\bTOP\b/i);
      });

      // Shape 2. The `#tmp` row is this task's fixture-discipline input: a
      // temp-table name and a block comment after the page, two constructs the
      // shared scanner reads only because this provider names its dialect.
      test.each<[string, string]>([
        ["with no FETCH tail", "SELECT * FROM users ORDER BY id OFFSET 10 ROWS"],
        ["spelled ROW rather than ROWS", "SELECT * FROM users ORDER BY id OFFSET 1 ROW"],
        ["before a trailing line comment", "SELECT * FROM users ORDER BY id OFFSET 10 ROWS -- daily"],
        ["before a terminator", "SELECT * FROM users ORDER BY id OFFSET 10 ROWS;"],
        ["with a FETCH tail", "SELECT * FROM users ORDER BY id OFFSET 10 ROWS FETCH NEXT 5 ROWS ONLY"],
        ["on a temp table, before a block comment", "SELECT * FROM #tmp ORDER BY id OFFSET 10 ROWS /* daily */"],
      ])("recognises a T-SQL page %s and adds no clause beside it", (_label, sql) => {
        const result = provider.prepareQuery(sql, { limit: 50 });

        expect(result.query).toBe(sql);
        expect(result.wasLimited).toBe(false);
        expect(result.query).not.toMatch(/\bTOP\b/i);
      });

      // The pagination branch reaches the same statement, and appending there
      // emits `… OFFSET 10 ROWS OFFSET 10 ROWS FETCH NEXT 50 ROWS ONLY`.
      test("appends no second page to a T-SQL page when an offset is requested", () => {
        const sql = "SELECT * FROM users ORDER BY id OFFSET 10 ROWS";

        const result = provider.prepareQuery(sql, { limit: 50, offset: 10 });

        expect(result.query).toBe(sql);
        expect(result.wasLimited).toBe(false);
      });

      // The page probe is anchored at the end of the statement, exactly as the
      // shared ones are: an `OFFSET` belonging to a subquery is a different query
      // expression, which a `TOP` on the outer one may legally join, and one
      // written in text the statement merely carries is no page at all.
      test.each<[string, string, string]>([
        [
          "an OFFSET inside a subquery",
          "SELECT * FROM (SELECT id FROM t ORDER BY id OFFSET 10 ROWS) x",
          "SELECT TOP 50 * FROM (SELECT id FROM t ORDER BY id OFFSET 10 ROWS) x",
        ],
        [
          "a page spelled inside a trailing comment",
          "SELECT * FROM users -- OFFSET 10 ROWS",
          "SELECT TOP 50 * FROM users -- OFFSET 10 ROWS",
        ],
        [
          "a page spelled inside a bracket-quoted name",
          "SELECT [OFFSET 5 ROWS] FROM users",
          "SELECT TOP 50 [OFFSET 5 ROWS] FROM users",
        ],
        [
          "a column whose name merely begins with the word",
          "SELECT offset_id FROM users WHERE path = 'C:\\'",
          "SELECT TOP 50 offset_id FROM users WHERE path = 'C:\\'",
        ],
      ])("still bounds a read carrying %s", (_label, sql, expected) => {
        const result = provider.prepareQuery(sql, { limit: 50 });

        expect(result.query).toBe(expected);
        expect(result.wasLimited).toBe(true);
      });

      // A head `TOP` is found by a probe anchored at the statement's own
      // `SELECT`, so no trailing trivia and no unreadable tail can hide it. This
      // is today's answer on both rows; it is asserted because the refusal added
      // here must not turn a recognised bound into a silent second one.
      test.each<[string, string]>([
        ["before a trailing comment", "SELECT TOP 10 * FROM users -- daily"],
        ["in a statement whose end cannot be cut", "SELECT TOP 10 id FROM users WHERE path = 'C:\\'"],
      ])("keeps a head TOP %s and collects no second clause", (_label, sql) => {
        const result = provider.prepareQuery(sql, { limit: 50 });

        expect(result.query).toBe(sql);
        expect(result.wasLimited).toBe(false);
        expect(result.query.match(/\bTOP\b/gi)).toHaveLength(1);
      });

      // The blunt half of the rule, pinned so it stays a decision rather than a
      // surprise: where the end cannot be cut, no anchor is trustworthy, so the
      // WORD alone is enough to decline - and a statement that merely names a
      // column `offset` beside an unreadable literal loses its bound. It is
      // reported honestly (`wasLimited: false`), which is the trade every reader
      // in `src/lib/sql/` makes for text it cannot resolve.
      test("declines where an unreadable end sits beside a column named like a clause", () => {
        const sql = "SELECT [offset] FROM users WHERE path = 'C:\\'";

        const result = provider.prepareQuery(sql, { limit: 50 });

        expect(result.query).toBe(sql);
        expect(result.wasLimited).toBe(false);
      });
    });

    // The honesty invariant behind all of the above, asserted directly: there is no
    // input for which this path claims a limit while handing back the statement it
    // was given. Malformed CTEs and parenthesised roots remain declined.
    test.each<[string, string]>([
      ["a malformed CTE", "WITH cte AS (SELECT 1 AS n)"],
      ["a statement opening with a parenthesis", "(SELECT 1) UNION (SELECT 2)"],
    ])("never reports a limit it did not apply, for %s", (_label, sql) => {
      const result = provider.prepareQuery(sql, { limit: 50 });

      if (result.wasLimited) {
        expect(result.query).not.toBe(sql);
      } else {
        expect(result.query).toBe(sql);
      }
    });
  });

  // =========================================================================
  // 7. getSchema()
  // =========================================================================

  // =========================================================================
  // 8. getHealth()
  // =========================================================================

  describe("getHealth()", () => {
    test("returns health data", async () => {
      await provider.connect();
      const health = await provider.getHealth();

      expect(typeof health.activeConnections).toBe("number");
      expect(typeof health.databaseSize).toBe("string");
      expect(health.cacheHitRatio).toBe("99.5%");
      expect(health.slowQueries).toBeArray();
      expect(health.activeSessions).toBeArray();
    });

    test("a denied session DMV leaves activeConnections absent, never a measured 0", async () => {
      // `sys.dm_exec_sessions` needs VIEW SERVER STATE - the sibling of the grant whose
      // refusal WAS measured here, 2026-08-23 on SQL Server 2022 CU26 against a login
      // with nothing beyond CONNECT (`Msg 300 ... VIEW SERVER PERFORMANCE STATE
      // permission was denied on object 'server', database 'master'`, the
      // getPerformanceMetrics test below). The Msg 300 shape is the same; only the
      // permission named differs, so this fixture reproduces the shape, not a quote.
      // The block was guarded, but `let activeConnections = 0` then published the
      // denial as a server with no connections open - and `HealthInfo` is the shape
      // the agent's curated health reading forwards to the model, so that zero was a
      // measurement the model could cite about a figure SQL Server never gave.
      mockQueryFn = async (sql: string) => {
        const upper = sql.toUpperCase();
        if (upper.includes("SYS.DM_EXEC_SESSIONS") && upper.includes("COUNT")) {
          throw new Error("VIEW SERVER STATE permission was denied on object 'server', database 'master'");
        }
        return defaultQuery(sql);
      };

      await provider.connect();
      const health = await provider.getHealth();

      expect("activeConnections" in health).toBe(false);
      // Only the denied block goes absent; the rest of the reading is unaffected.
      expect(health.cacheHitRatio).toBe("99.5%");
      expect(health.activeSessions).toBeArray();
    });

    test("a server with no user sessions keeps its measured zero connections", async () => {
      // The anti-vacuity twin of the test above. Absence must never be spelled with a
      // falsy test (`activeConnections || undefined`): an idle instance measures 0 and
      // that 0 is a reading, not a refusal.
      mockQueryFn = async (sql: string) => {
        const upper = sql.toUpperCase();
        if (upper.includes("SYS.DM_EXEC_SESSIONS") && upper.includes("COUNT")) {
          return { recordset: [{ cnt: 0 }], rowsAffected: [1] };
        }
        return defaultQuery(sql);
      };

      await provider.connect();
      const health = await provider.getHealth();

      expect("activeConnections" in health).toBe(true);
      expect(health.activeConnections).toBe(0);
    });

    test("every health read the login is refused leaves its figure unavailable, and the call still answers", async () => {
      await provider.connect();
      mockQueryFn = async (sql: string) => {
        if (sql.toUpperCase().includes("COUNT(*) AS CNT FROM SYS.DM_EXEC_SESSIONS")) return defaultQuery(sql);
        throw new Error("VIEW SERVER PERFORMANCE STATE permission was denied on object 'server', database 'master'");
      };

      const health = await provider.getHealth();

      expect(typeof health.activeConnections).toBe("number");
      expect(health.databaseSize).toBe("N/A");
      expect(health.cacheHitRatio).toBe(CACHE_HIT_RATIO_UNAVAILABLE);
      expect(health.slowQueries).toEqual([]);
      expect(health.activeSessions).toEqual([]);
    });

    test("reports an unreadable cache hit ratio as unavailable, not as 0%", async () => {
      // `${recordset[0]?.hit_ratio || 0}%` published "0%" for a NULL, and the
      // Overview card rates 0 as "Needs tuning" - a fault SQL Server never
      // reported.
      mockQueryFn = async (sql: string) => {
        if (sql.toUpperCase().includes("SYS.DM_OS_PERFORMANCE_COUNTERS")) {
          return { recordset: [{ hit_ratio: null }], rowsAffected: [1] };
        }
        return defaultQuery(sql);
      };

      await provider.connect();
      const health = await provider.getHealth();

      expect(health.cacheHitRatio).toBe(CACHE_HIT_RATIO_UNAVAILABLE);
    });

    test("keeps a measured cache hit ratio of zero in the health string", async () => {
      mockQueryFn = async (sql: string) => {
        if (sql.toUpperCase().includes("SYS.DM_OS_PERFORMANCE_COUNTERS")) {
          return { recordset: [{ hit_ratio: 0 }], rowsAffected: [1] };
        }
        return defaultQuery(sql);
      };

      await provider.connect();
      const health = await provider.getHealth();

      expect(health.cacheHitRatio).toBe("0.0%");
      expect(health.cacheHitRatio).not.toBe(CACHE_HIT_RATIO_UNAVAILABLE);
    });
  });

  // =========================================================================
  // 9. runMaintenance()
  // =========================================================================

  describe("runMaintenance()", () => {
    test("analyze with target calls UPDATE STATISTICS", async () => {
      let capturedSql = "";
      mockQueryFn = async (sql: string) => {
        capturedSql = sql;
        return defaultQuery(sql);
      };

      await provider.connect();
      const result = await provider.runMaintenance("analyze", "users");

      expect(result.success).toBe(true);
      expect(capturedSql).toContain("UPDATE STATISTICS");
    });

    // #772: `schemaName` is the schema on SQL Server, and the row holds it. A container
    // qualifies the target; without one the connected default schema applies.
    test("a container schema-qualifies the target rather than escaping it whole", async () => {
      let capturedSql = "";
      mockQueryFn = async (sql: string) => {
        capturedSql = sql;
        return defaultQuery(sql);
      };

      await provider.connect();
      await provider.runMaintenance("analyze", "Orders", "reporting");

      expect(capturedSql).toBe("UPDATE STATISTICS [reporting].[Orders]");
    });

    test("optimize qualifies the same way, and a bare name stays unqualified", async () => {
      const captured: string[] = [];
      mockQueryFn = async (sql: string) => {
        captured.push(sql);
        return defaultQuery(sql);
      };

      await provider.connect();
      await provider.runMaintenance("optimize", "Orders", "reporting");
      await provider.runMaintenance("optimize", "Orders");

      // `connect()` runs its own `SELECT 1` probe first, so the two maintenance statements
      // are selected by prefix rather than positionally.
      const rebuilds = captured.filter((sql) => sql.startsWith("ALTER INDEX ALL ON"));
      expect(rebuilds).toEqual([
        "ALTER INDEX ALL ON [reporting].[Orders] REBUILD",
        "ALTER INDEX ALL ON [Orders] REBUILD",
      ]);
    });

    test("a container and a target that carry a bracket are both escaped", async () => {
      let capturedSql = "";
      mockQueryFn = async (sql: string) => {
        capturedSql = sql;
        return defaultQuery(sql);
      };

      await provider.connect();
      await provider.runMaintenance("analyze", "Or]ders", "rep]orting");

      expect(capturedSql).toBe("UPDATE STATISTICS [rep]]orting].[Or]]ders]");
    });

    test("analyze without target calls sp_updatestats", async () => {
      let capturedSql = "";
      mockQueryFn = async (sql: string) => {
        capturedSql = sql;
        return defaultQuery(sql);
      };

      await provider.connect();
      const result = await provider.runMaintenance("analyze");

      expect(result.success).toBe(true);
      expect(capturedSql).toContain("sp_updatestats");
    });

    test("check calls DBCC CHECKDB", async () => {
      let capturedSql = "";
      mockQueryFn = async (sql: string) => {
        capturedSql = sql;
        return defaultQuery(sql);
      };

      await provider.connect();
      const result = await provider.runMaintenance("check");

      expect(result.success).toBe(true);
      expect(capturedSql).toContain("DBCC CHECKDB");
    });

    test("optimize without a target rebuilds every index of every table", async () => {
      let capturedSql = "";
      mockQueryFn = async (sql: string) => {
        capturedSql = sql;
        return defaultQuery(sql);
      };
      await provider.connect();

      const result = await provider.runMaintenance("optimize");

      expect(result.success).toBe(true);
      expect(capturedSql).toContain("ALTER INDEX ALL ON [");
      expect(capturedSql).toContain("FROM sys.tables t");
    });

    test("kill with a numeric target issues KILL for that session, and refuses one that is not a number", async () => {
      let capturedSql = "";
      mockQueryFn = async (sql: string) => {
        capturedSql = sql;
        return defaultQuery(sql);
      };
      await provider.connect();

      expect((await provider.runMaintenance("kill", "55")).success).toBe(true);
      expect(capturedSql).toBe("KILL 55");
      capturedSql = "";
      await expect(provider.runMaintenance("kill", "not-a-spid")).rejects.toThrow("Invalid SPID for kill operation");
      expect(capturedSql).toBe("");
    });

    test("kill without target throws QueryError", async () => {
      await provider.connect();
      expect(kindOf(await rejectionOf(provider.runMaintenance("kill")))).toBe("query");
    });

    test("unsupported maintenance type throws", async () => {
      await provider.connect();
      await expect(provider.runMaintenance("vacuum" as unknown as "analyze")).rejects.toThrow();
    });
  });

  // =========================================================================
  // 10. getPoolStats()
  // =========================================================================

  describe("getPoolStats()", () => {
    test("returns pool size, available, pending when connected", async () => {
      await provider.connect();
      const stats = provider.getPoolStats();

      expect(stats.total).toBe(10);
      expect(stats.idle).toBe(7);
      expect(stats.active).toBe(3);
      expect(stats.waiting).toBe(0);
    });

    test("returns zeros when not connected", () => {
      const stats = provider.getPoolStats();
      expect(stats.total).toBe(0);
      expect(stats.idle).toBe(0);
      expect(stats.active).toBe(0);
    });
  });

  // =========================================================================
  // 11. Transaction lifecycle
  // =========================================================================

  describe("transaction lifecycle", () => {
    test("begin/commit lifecycle works", async () => {
      await provider.connect();

      expect(provider.isInTransaction()).toBe(false);
      await provider.beginTransaction();
      expect(provider.isInTransaction()).toBe(true);

      const result = await provider.queryInTransaction("SELECT 1 AS test");
      expect(result.rows).toBeArray();

      await provider.commitTransaction();
      expect(provider.isInTransaction()).toBe(false);
    });

    test("begin/rollback lifecycle works", async () => {
      await provider.connect();

      await provider.beginTransaction();
      expect(provider.isInTransaction()).toBe(true);

      await provider.rollbackTransaction();
      expect(provider.isInTransaction()).toBe(false);
    });

    test("a statement the server refuses inside the transaction is mapped, and the transaction stays open", async () => {
      await provider.connect();
      await provider.beginTransaction();
      mockQueryFn = async (sql: string) => {
        if (sql.startsWith("SELECT nope")) {
          throw Object.assign(new Error("Invalid column name 'nope'."), { number: 207, class: 16 });
        }
        return defaultQuery(sql);
      };

      const failure = await provider.queryInTransaction("SELECT nope").catch((error: unknown) => error);

      // The package's errors carry their kind and words; the statement is the caller's, not the error's.
      expect(kindOf(failure)).toBe("query");
      expect((failure as MssqlError).message).toContain("Invalid column name 'nope'");
      expect(provider.isInTransaction()).toBe(true);
      await provider.rollbackTransaction();
    });

    /** A driver error of tedious's socket kind, as `mssql` wraps it on a transaction call. */
    const socketLost = () =>
      Object.assign(new Error("Connection lost - read ECONNRESET"), { name: "ConnectionError", code: "ESOCKET" });

    test("a begin the driver refuses answers its mapped class with outcome unknown and holds no transaction", async () => {
      await provider.connect();
      mockTransactionHooks = {
        begin() {
          throw socketLost();
        },
        commit() {},
        rollback() {},
      };
      try {
        const failed = await provider.beginTransaction().catch((error: unknown) => error);

        // The `database` kind, which Studio answers 500 with outcome unknown, as it answered the legacy class.
        expect(kindOf(failed)).toBe("database");
        expect((failed as MssqlError).message).toContain("Connection lost - read ECONNRESET");
        expect(provider.isInTransaction()).toBe(false);
      } finally {
        mockTransactionHooks = { begin() {}, commit() {}, rollback() {} };
      }
    });

    test.each([
      ["commitTransaction", "commit"],
      ["rollbackTransaction", "rollback"],
    ] as const)(
      "%s the driver refuses answers its mapped class with outcome unknown, not an internal error",
      async (end, hook) => {
        await provider.connect();
        await provider.beginTransaction();
        mockTransactionHooks = {
          begin() {},
          commit() {},
          rollback() {},
          [hook]() {
            throw socketLost();
          },
        };
        try {
          const failed = await provider[end]().catch((error: unknown) => error);

          // The `database` kind, which Studio answers 500 with outcome unknown, as it answered the legacy class.
          expect(kindOf(failed)).toBe("database");
          expect((failed as MssqlError).message).toContain("Connection lost - read ECONNRESET");
        } finally {
          mockTransactionHooks = { begin() {}, commit() {}, rollback() {} };
        }
      },
    );

    test("queryInTransaction binds positional parameters as p1..pN inputs", async () => {
      await provider.connect();
      await provider.beginTransaction();

      const result = await provider.queryInTransaction("SELECT * FROM users WHERE id = @p1", [7]);
      expect(result.rows).toBeArray();
      expect(capturedInputs).toEqual([{ name: "p1", value: 7 }]);

      await provider.rollbackTransaction();
    });

    // The legacy provider armed a five-minute timeout on a provider created with an owner (Studio's governed sessions).
    // The package's session has no owner and arms no timer: Studio's close of the cached session ends the record's
    // session, whose `close` rolls a transaction still open back (`expireTransaction`) before it ends the pool. Each
    // case of the legacy describe is restated as what the session does in its place.
    describe("the transaction a session holds until it is ended", () => {
      let rollbacks: number;

      beforeEach(() => {
        rollbacks = 0;
        mockTransactionHooks = { begin() {}, commit() {}, rollback: () => void rollbacks++ };
      });

      afterEach(() => {
        mockTransactionHooks = { begin() {}, commit() {}, rollback() {} };
      });

      test("a session arms no timer at BEGIN, so time alone never ends its transaction", async () => {
        await provider.connect();
        await provider.beginTransaction();

        expect(Object.keys(provider).filter((key) => /tim(er|eout)/i.test(key))).toEqual([]);
        expect(provider.isInTransaction()).toBe(true);
        await provider.rollbackTransaction();
      });

      test("expireTransaction rolls the open transaction back and releases it", async () => {
        await provider.connect();
        await provider.beginTransaction();
        expect(provider.isInTransaction()).toBe(true);

        await provider.expireTransaction();
        expect(provider.isInTransaction()).toBe(false);
        expect(rollbacks).toBe(1);
        const refused = await rejectionOf(provider.commitTransaction());
        expect(kindOf(refused)).toBe("query");
        expect((refused as MssqlError).message).toBe("No active transaction");
      });

      test("a transaction stays open across its statements until it is ended", async () => {
        await provider.connect();
        await provider.beginTransaction();

        await provider.queryInTransaction("SELECT 1 AS test");
        expect(provider.isInTransaction()).toBe(true);
        expect(rollbacks).toBe(0);
        await provider.rollbackTransaction();
        expect(rollbacks).toBe(1);
      });

      test("commit, rollback and expire each release the transaction", async () => {
        await provider.connect();

        await provider.beginTransaction();
        await provider.commitTransaction();
        expect(provider.isInTransaction()).toBe(false);

        await provider.beginTransaction();
        await provider.rollbackTransaction();
        expect(provider.isInTransaction()).toBe(false);

        await provider.beginTransaction();
        await provider.expireTransaction();
        expect(provider.isInTransaction()).toBe(false);
        expect(rollbacks).toBe(2);
      });

      test("a failed expire rollback still releases the transaction and raises why", async () => {
        mockTransactionHooks = {
          begin() {},
          commit() {},
          rollback() {
            throw new Error("Transaction has been aborted.");
          },
        };
        await provider.connect();
        await provider.beginTransaction();

        const failed = await rejectionOf(provider.expireTransaction());
        expect((failed as MssqlError).message).toContain("Transaction has been aborted.");
        expect(provider.isInTransaction()).toBe(false);
      });

      test("expireTransaction is a no-op without an active transaction", async () => {
        await provider.connect();
        await provider.expireTransaction();
        expect(provider.isInTransaction()).toBe(false);
        expect(rollbacks).toBe(0);
      });
    });
  });

  // =========================================================================
  // 12. cancelQuery()
  // =========================================================================

  describe("cancelQuery()", () => {
    test("unknown queryId returns false", async () => {
      await provider.connect();
      const cancelled = await provider.cancelQuery("non-existent-id");
      expect(cancelled).toBe(false);
    });

    test("cancels a tracked running request and returns true", async () => {
      await provider.connect();

      let release: (() => void) | undefined;
      mockQueryFn = () =>
        new Promise((resolve) => {
          release = () => resolve({ recordset: [], rowsAffected: [0] });
        });

      const pending = provider.query("SELECT * FROM slow_table", undefined, "qid-1");
      // Let the provider register the running request before cancelling
      await new Promise((r) => setTimeout(r, 0));

      const cancelled = await provider.cancelQuery("qid-1");
      expect(cancelled).toBe(true);

      release?.();
      await pending;

      // Request is deregistered after completion
      expect(await provider.cancelQuery("qid-1")).toBe(false);
    });

    test("returns false when the driver cancel throws", async () => {
      await provider.connect();

      cancelShouldThrow = true;
      let release: (() => void) | undefined;
      mockQueryFn = () =>
        new Promise((resolve) => {
          release = () => resolve({ recordset: [], rowsAffected: [0] });
        });

      const pending = provider.query("SELECT * FROM slow_table", undefined, "qid-2");
      await new Promise((r) => setTimeout(r, 0));

      const cancelled = await provider.cancelQuery("qid-2");
      expect(cancelled).toBe(false);

      release?.();
      await pending;
    });

    test("a statement the user cancelled rejects as QueryCancelledError, so the route answers 499", async () => {
      await provider.connect();

      let reject: ((error: Error) => void) | undefined;
      mockQueryFn = () =>
        new Promise((_resolve, rejectQuery) => {
          reject = rejectQuery;
        });

      const pending = provider.query("WAITFOR DELAY '00:00:30'", undefined, "qid-3");
      await new Promise((r) => setTimeout(r, 0));

      expect(await provider.cancelQuery("qid-3")).toBe(true);
      // What mssql and tedious end a cancelled request with: RequestError('Canceled.', 'ECANCEL').
      reject?.(Object.assign(new Error("Canceled."), { name: "RequestError", code: "ECANCEL" }));

      const cancelledError = await pending.catch((error: unknown) => error);
      // The `cancelled` kind, which Studio answers 499, as it answered the legacy class.
      expect(kindOf(cancelledError)).toBe("cancelled");
      expect((cancelledError as Error).message).toBe("Query was cancelled");
    });
  });

  // =========================================================================
  // 13. getOverview()
  // =========================================================================

  describe("getOverview()", () => {
    test("returns version, uptime, connections, size, counts", async () => {
      await provider.connect();
      const overview = await provider.getOverview();

      expect(typeof overview.version).toBe("string");
      expect(overview.version).toContain("Microsoft SQL Server");
      expect(typeof overview.uptime).toBe("string");
      expect(overview.uptime.length).toBeGreaterThan(0);
      expect(overview.activeConnections).toBe(5);
      expect(typeof overview.maxConnections).toBe("number");
      expect(typeof overview.databaseSize).toBe("string");
      expect(typeof overview.databaseSizeBytes).toBe("number");
      expect(typeof overview.tableCount).toBe("number");
      expect(typeof overview.indexCount).toBe("number");
    });

    test("a refused connections read leaves overview activeConnections absent, never a measured 0", async () => {
      // The getHealth() twin of this test has guarded the same figure since D17; the
      // identical defect survived here because `let activeConnections = 0` swallowed
      // this block's failure into a reading. Unlike that twin, the statement here
      // names two objects, and the fixture below refuses exactly one of them: the
      // `sys.configurations` ceiling subquery, which Microsoft documents as needing
      // only membership in `public` on SQL Server 2019 and earlier but
      // VIEW SERVER PERFORMANCE STATE on the server on 2022 and later (Permissions
      // section of sys.configurations, read 2026-08-27). So this reproduces the
      // 2022-and-later shape - one refused statement, one catch, count absent - and
      // speaks for those versions only. It says nothing about a login-wide loss: on
      // 2019 and earlier that arm needs no grant, and `sys.dm_exec_sessions` is
      // documented as row-filtered rather than refused ("Everyone can see their own
      // session information"), so an ungranted login there may instead SUCCEED with a
      // COUNT of its own session. That under-reading is neither measured nor caught.
      // The Msg 300 wording below is the
      // refusal measured 2026-08-23 on SQL Server 2022 CU26 against a login holding
      // nothing beyond CONNECT; nothing asserts on it, only that it throws.
      mockQueryFn = async (sql: string) => {
        const upper = sql.toUpperCase();
        if (upper.includes("SYS.CONFIGURATIONS") && upper.includes("USER CONNECTIONS")) {
          throw new Error("VIEW SERVER PERFORMANCE STATE permission was denied on object 'server', database 'master'");
        }
        return defaultQuery(sql);
      };

      await provider.connect();
      const overview = await provider.getOverview();

      // Absent, so OverviewTab.tsx's Connections card renders "N/A" over "not
      // published" instead of a confident 0 with a "0% used" progress bar, and the
      // sample is dropped from the connection trend rather than plotted as a floor.
      expect("activeConnections" in overview).toBe(false);
      // maxConnections is a required number where 0 and absence are the SAME fact -
      // "no limit published" - so the refusal correctly leaves it 0. Pinned so the
      // absence above is not widened into this field by a later change.
      expect(overview.maxConnections).toBe(0);
      // Only the denied block goes absent; every other reading survives.
      expect(overview.version).toContain("Microsoft SQL Server");
      expect(overview.tableCount).toBe(5);
    });

    test("a server with no user sessions keeps its measured zero overview connections", async () => {
      // The anti-vacuity twin of the test above: absence must never be spelled with a
      // falsy test. An idle instance answers COUNT(*) = 0 and that 0 is a reading, so
      // the `Number(... || 0)` this replaces was destroying the very figure it
      // published - it could not tell an idle server from a denied DMV.
      mockQueryFn = async (sql: string) => {
        const upper = sql.toUpperCase();
        if (upper.includes("SYS.CONFIGURATIONS") && upper.includes("USER CONNECTIONS")) {
          return { recordset: [{ active_connections: 0, max_connections: 32767 }], rowsAffected: [1] };
        }
        return defaultQuery(sql);
      };

      await provider.connect();
      const overview = await provider.getOverview();

      expect("activeConnections" in overview).toBe(true);
      expect(overview.activeConnections).toBe(0);
      expect(overview.maxConnections).toBe(32767);
    });

    test("a refused size read leaves overview databaseSizeBytes absent, never a measured 0", async () => {
      // The same defect as the connections pair above, one field over, and it survived
      // #515 because that round only moved the count: `let databaseSizeBytes = 0` plus an
      // empty catch turned any failure of the size statement into a reading.
      // Deliberately NOT given a permission-refusal shape like §7.2's. `sys.database_files`
      // is a database-scoped catalog view, not one of the server-scoped DMVs that section
      // measured a `Msg 300` against, and no failure of this statement has been measured on
      // a live instance - the request timeout of §3.5 firing, a pool fault mid-overview and
      // a deployment without the view all arrive here identically. That is the whole point:
      // the `catch` cannot tell one cause from another, so it must not publish a figure for
      // any of them. The error below therefore asserts nothing beyond "the statement threw".
      mockQueryFn = async (sql: string) => {
        const upper = sql.toUpperCase();
        if (upper.includes("SYS.DATABASE_FILES")) {
          throw new Error("Timeout: Request failed to complete in 15000ms");
        }
        return defaultQuery(sql);
      };

      await provider.connect();
      const overview = await provider.getOverview();

      // Absent, so StorageTab.tsx's `sizeKnown` is false and the tab says "No storage
      // size information available" instead of drawing a breakdown over a database it
      // never measured, against per-table bytes that a separate read did answer for.
      expect("databaseSizeBytes" in overview).toBe(false);
      // The formatted string travels with the figure, as it does in the merged libSQL
      // (#569) and search (#517) shapes: "0 bytes" beside an absent byte count would
      // print a confident zero as the headline size on that same tab.
      expect(overview.databaseSize).toBe("N/A");
      // Only the refused statement goes absent; every other reading survives.
      expect(overview.activeConnections).toBe(5);
      expect(overview.tableCount).toBe(5);
    });

    test("a database that measures zero bytes keeps its measured zero size", async () => {
      // The anti-vacuity twin of the test above: absence must never be spelled with a
      // falsy test. `SUM(CAST(size AS BIGINT))` returns NULL when the aggregate has no
      // row to sum. The provider deliberately treats that returned null aggregate as
      // a measured zero, so the key stays present and the Storage tab formats the zero it was
      // given rather than claiming it knows nothing.
      mockQueryFn = async (sql: string) => {
        const upper = sql.toUpperCase();
        if (upper.includes("SYS.DATABASE_FILES")) {
          return { recordset: [{ size_bytes: null }], rowsAffected: [1] };
        }
        return defaultQuery(sql);
      };

      await provider.connect();
      const overview = await provider.getOverview();

      expect("databaseSizeBytes" in overview).toBe(true);
      expect(overview.databaseSizeBytes).toBe(0);
      expect(overview.databaseSize).toBe("0 B");
    });

    test("a size read with no result row leaves overview size absent", async () => {
      mockQueryFn = async (sql: string) => {
        if (sql.toUpperCase().includes("SYS.DATABASE_FILES")) {
          return { recordset: [], rowsAffected: [0] };
        }
        return defaultQuery(sql);
      };

      await provider.connect();
      const overview = await provider.getOverview();

      expect("databaseSizeBytes" in overview).toBe(false);
      expect(overview.databaseSize).toBe("N/A");
    });

    test("a size result without the expected column leaves overview size absent", async () => {
      mockQueryFn = async (sql: string) => {
        if (sql.toUpperCase().includes("SYS.DATABASE_FILES")) {
          return { recordset: [{ unrelated: 1 }], rowsAffected: [1] };
        }
        return defaultQuery(sql);
      };

      await provider.connect();
      const overview = await provider.getOverview();

      expect("databaseSizeBytes" in overview).toBe(false);
      expect(overview.databaseSize).toBe("N/A");
    });

    test("a non-finite size leaves overview size absent", async () => {
      mockQueryFn = async (sql: string) => {
        if (sql.toUpperCase().includes("SYS.DATABASE_FILES")) {
          return { recordset: [{ size_bytes: Number.POSITIVE_INFINITY }], rowsAffected: [1] };
        }
        return defaultQuery(sql);
      };

      await provider.connect();
      const overview = await provider.getOverview();

      expect("databaseSizeBytes" in overview).toBe(false);
      expect(overview.databaseSize).toBe("N/A");
    });

    test("Azure SQL detection from hostname", () => {
      const azureProvider = newSession({
        ...baseConfig,
        host: "myserver.database.windows.net",
      });
      // Azure host should not throw; the buildConfig should detect it
      expect(azureProvider).toBeDefined();
    });
  });

  // =========================================================================
  // 14. getPerformanceMetrics()
  // =========================================================================

  describe("monitoring reads the login is refused", () => {
    const refuseAll = () => {
      mockQueryFn = async () => {
        throw new Error("VIEW SERVER STATE permission was denied on object 'server', database 'master'");
      };
    };

    test("getOverview keeps its defaults for every read that fails", async () => {
      await provider.connect();
      refuseAll();

      const overview = await provider.getOverview();

      expect(overview.version).toBe("SQL Server");
      expect(overview.uptime).toBe("N/A");
      expect(overview.startTime).toBeUndefined();
      expect("activeConnections" in overview).toBe(false);
      expect(overview.databaseSize).toBe("N/A");
      expect("databaseSizeBytes" in overview).toBe(false);
      expect(overview.tableCount).toBe(0);
      expect(overview.indexCount).toBe(0);
    });

    test("the list reads answer empty rather than failing the panel", async () => {
      await provider.connect();
      refuseAll();

      expect(await provider.getSlowQueries()).toEqual([]);
      expect(await provider.getActiveSessions()).toEqual([]);
      expect(await provider.getTableStats()).toEqual([]);
      expect(await provider.getIndexStats()).toEqual([]);
      expect(await provider.getStorageStats()).toEqual([]);
    });
  });

  describe("getPerformanceMetrics()", () => {
    test("returns cache hit ratio and deadlocks", async () => {
      await provider.connect();
      const metrics = await provider.getPerformanceMetrics();

      expect(metrics.cacheHitRatio).toBe(99.5);
      // No longer a second copy of the cache hit ratio under another name.
      expect("bufferPoolUsage" in metrics).toBe(false);
    });

    test("reports nothing when the DMV is not readable, rather than a perfect cache", async () => {
      // Measured 2026-08-23 on SQL Server 2022 CU26 against a login with no
      // server-level grant beyond CONNECT:
      //   Msg 300, Level 14, State 1 ... VIEW SERVER PERFORMANCE STATE permission
      //   was denied on object 'server', database 'master'.
      mockQueryFn = async (sql: string) => {
        if (sql.toUpperCase().includes("SYS.DM_OS_PERFORMANCE_COUNTERS")) {
          throw new Error("VIEW SERVER PERFORMANCE STATE permission was denied on object 'server'");
        }
        return defaultQuery(sql);
      };

      await provider.connect();
      const metrics = await provider.getPerformanceMetrics();

      expect("cacheHitRatio" in metrics).toBe(false);
      expect(metrics).toEqual({});
    });

    test("omits the ratio when the counter base is zero and the DMV answers NULL", async () => {
      // Measured 2026-08-23 on SQL Server 2022 CU26 by forcing the NULLIF branch:
      //   hit_ratio
      //   ---------
      //        NULL
      mockQueryFn = async (sql: string) => {
        if (sql.toUpperCase().includes("SYS.DM_OS_PERFORMANCE_COUNTERS")) {
          return { recordset: [{ hit_ratio: null }], rowsAffected: [1] };
        }
        return defaultQuery(sql);
      };

      await provider.connect();
      const metrics = await provider.getPerformanceMetrics();

      expect("cacheHitRatio" in metrics).toBe(false);
    });

    test("keeps a measured ratio of zero", async () => {
      mockQueryFn = async (sql: string) => {
        if (sql.toUpperCase().includes("SYS.DM_OS_PERFORMANCE_COUNTERS")) {
          return { recordset: [{ hit_ratio: 0 }], rowsAffected: [1] };
        }
        return defaultQuery(sql);
      };

      await provider.connect();
      const metrics = await provider.getPerformanceMetrics();

      expect(metrics.cacheHitRatio).toBe(0);
    });
  });

  // =========================================================================
  // 15. getSlowQueries()
  // =========================================================================

  describe("getSlowQueries()", () => {
    test("returns from dm_exec_query_stats", async () => {
      await provider.connect();
      const slowQueries = await provider.getSlowQueries();

      expect(Array.isArray(slowQueries)).toBe(true);
      expect(slowQueries.length).toBeGreaterThan(0);

      const first = slowQueries[0];
      expect(typeof first.query).toBe("string");
      expect(typeof first.calls).toBe("number");
      expect(first.calls).toBe(100);
      expect(typeof first.totalTime).toBe("number");
      expect(typeof first.avgTime).toBe("number");
      expect(typeof first.rows).toBe("number");
      expect(typeof first.queryId).toBe("string");
    });
  });

  // =========================================================================
  // 16. getActiveSessions()
  // =========================================================================

  describe("getActiveSessions()", () => {
    test("returns sessions from dm_exec_sessions", async () => {
      await provider.connect();
      const sessions = await provider.getActiveSessions();

      expect(Array.isArray(sessions)).toBe(true);
      expect(sessions.length).toBeGreaterThan(0);

      const first = sessions[0];
      expect(typeof first.pid).toBe("number");
      expect(typeof first.user).toBe("string");
      expect(typeof first.database).toBe("string");
      expect(typeof first.state).toBe("string");
      expect(typeof first.query).toBe("string");
      expect(typeof first.duration).toBe("string");
      expect(typeof first.durationMs).toBe("number");
      expect(first.state).toBe("sleeping");
      expect(first.activity).toBe("idle");
    });

    test("running with a wait is waiting, and sleeping stays idle", async () => {
      mockQueryFn = async (sql: string) => {
        const upper = sql.toUpperCase();
        if (upper.includes("SYS.DM_EXEC_SESSIONS") && upper.includes("TOP") && !upper.includes("COUNT")) {
          return {
            recordset: [
              {
                pid: 1,
                user: "sa",
                database: "db",
                state: "running",
                query: "SELECT 1",
                duration: "1s",
                duration_ms: 1,
                wait_type: null,
              },
              {
                pid: 2,
                user: "sa",
                database: "db",
                state: "running",
                query: "UPDATE t",
                duration: "1s",
                duration_ms: 1,
                wait_type: "LCK_M_X",
              },
              {
                pid: 3,
                user: "sa",
                database: "db",
                state: "suspended",
                query: "",
                duration: "1s",
                duration_ms: 1,
                wait_type: "LCK_M_S",
              },
              { pid: 4, user: "sa", database: "db", state: "dormant", query: "", duration: "1s", duration_ms: 1 },
              {
                pid: 5,
                user: "sa",
                database: "db",
                state: "runnable",
                query: "SELECT 2",
                duration: "1s",
                duration_ms: 1,
              },
              { pid: 6, user: "sa", database: "db", state: "preconnect", query: "", duration: "1s", duration_ms: 1 },
            ],
            rowsAffected: [6],
          };
        }
        return defaultQuery(sql);
      };
      await provider.connect();
      const sessions = await provider.getActiveSessions();
      expect(sessions.map((session) => session.activity)).toEqual([
        "active",
        "waiting",
        "waiting",
        "idle",
        "active",
        "other",
      ]);
    });
  });

  // =========================================================================
  // 17. getTableStats()
  // =========================================================================

  describe("getTableStats()", () => {
    test("returns table sizes and row counts", async () => {
      await provider.connect();
      const stats = await provider.getTableStats();

      expect(Array.isArray(stats)).toBe(true);
      expect(stats.length).toBeGreaterThan(0);

      const first = stats[0];
      expect(typeof first.schemaName).toBe("string");
      expect(typeof first.tableName).toBe("string");
      expect(typeof first.rowCount).toBe("number");
      expect(typeof first.tableSize).toBe("string");
      expect(typeof first.tableSizeBytes).toBe("number");
      expect(typeof first.indexSize).toBe("string");
      expect(typeof first.totalSize).toBe("string");
      expect(typeof first.totalSizeBytes).toBe("number");
    });

    test("pins row_count query expression to index_id IN (0, 1) without allocation_units inflation (#1406)", async () => {
      let executedSql = "";
      mockQueryFn = async (sql: string) => {
        executedSql = sql;
        return { recordset: [], rowsAffected: [0] };
      };

      await provider.connect();
      await provider.getTableStats();

      expect(executedSql).toContain("index_id IN (0, 1)");
      expect(executedSql).toContain("ISNULL(p.row_count, 0)");
      expect(executedSql).not.toContain("SUM(p.rows) AS row_count");
    });
  });

  // =========================================================================
  // 18. getIndexStats()
  // =========================================================================

  describe("getIndexStats()", () => {
    test("returns index usage stats", async () => {
      await provider.connect();
      const stats = await provider.getIndexStats();

      expect(Array.isArray(stats)).toBe(true);
      expect(stats.length).toBeGreaterThan(0);

      const first = stats[0];
      expect(typeof first.schemaName).toBe("string");
      expect(typeof first.tableName).toBe("string");
      expect(typeof first.indexName).toBe("string");
      expect(typeof first.indexType).toBe("string");
      expect(Array.isArray(first.columns)).toBe(true);
      expect(typeof first.isUnique).toBe("boolean");
      expect(typeof first.isPrimary).toBe("boolean");
      expect(typeof first.indexSize).toBe("string");
      expect(typeof first.indexSizeBytes).toBe("number");
      expect(typeof first.scans).toBe("number");
    });
  });

  // =========================================================================
  // 19. getStorageStats()
  // =========================================================================

  describe("getStorageStats()", () => {
    test("returns database file info", async () => {
      await provider.connect();
      const stats = await provider.getStorageStats();

      expect(Array.isArray(stats)).toBe(true);
      expect(stats.length).toBeGreaterThan(0);

      const first = stats[0];
      expect(typeof first.name).toBe("string");
      expect(typeof first.location).toBe("string");
      expect(typeof first.size).toBe("string");
      expect(typeof first.sizeBytes).toBe("number");
      expect(first.sizeBytes).toBeGreaterThan(0);
    });
  });

  // =========================================================================
  // 20. Error mapping
  // =========================================================================

  describe("error mapping", () => {
    test("Login failed maps to auth error", async () => {
      // Connect first with default mock, then swap to error mock
      await provider.connect();

      mockQueryFn = async () => {
        throw new Error('Login failed for user "sa"');
      };

      try {
        await provider.query("SELECT 1");
        expect(true).toBe(false); // Should not reach here
      } catch (error: unknown) {
        expect(error).toBeDefined();
        const err = error as Error;
        expect(err.name).toBe("AuthenticationError");
        expect(err.message).toContain("Authentication failed");
      }
    });

    test("Cannot open database maps to config error", async () => {
      // Connect first with default mock, then swap to error mock
      await provider.connect();

      mockQueryFn = async () => {
        throw new Error('Cannot open database "baddb" requested by the login');
      };

      try {
        await provider.query("SELECT 1");
        expect(true).toBe(false); // Should not reach here
      } catch (error: unknown) {
        expect(error).toBeDefined();
        const err = error as Error;
        expect(err.name).toBe("ConnectionError");
        expect(err.message).toContain("Database not found");
      }
    });
  });
});

// ---------------------------------------------------------------------------
// Declared column types
// ---------------------------------------------------------------------------

/**
 * `mssql` attaches a `columns` map to the recordset ARRAY, and each entry's `type`
 * carries `declaration` - T-SQL's own lowercase spelling, the same word
 * `INFORMATION_SCHEMA.COLUMNS.DATA_TYPE` uses. The declarations below are verbatim
 * from SQL Server 2022 CU26 over `types`.
 *
 * `type` is a factory FUNCTION for some of the driver's types and a plain object for
 * others, so both forms appear here.
 */
describe("MSSQLProvider declared column types", () => {
  let provider: MssqlSession;

  /** A recordset the way `mssql` builds one: an array with a `columns` map on it. */
  function withColumns(
    rows: Record<string, unknown>[],
    columns: Record<string, { declaration: string } | (() => unknown)>,
  ) {
    const recordset = rows as Record<string, unknown>[] & { columns: unknown };
    recordset.columns = Object.fromEntries(Object.entries(columns).map(([name, type]) => [name, { name, type }]));
    return recordset;
  }

  beforeEach(() => {
    capturedInputs = [];
    cancelShouldThrow = false;
    provider = newSession(baseConfig);
  });

  afterEach(async () => {
    try {
      await provider.disconnect();
    } catch {
      /* ignore */
    }
  });

  test("query() reports the declaration each column metadata carries", async () => {
    const nvarcharFactory = Object.assign(() => ({}), { declaration: "nvarchar" });
    mockQueryFn = async () => ({
      recordset: withColumns([{ id: "19", price: "19.99", dt: new Date(), name: "x" }], {
        id: { declaration: "bigint" },
        price: { declaration: "decimal" },
        dt: { declaration: "datetime2" },
        name: nvarcharFactory,
      }),
      rowsAffected: [1],
    });

    await provider.connect();
    const result = await provider.query("SELECT id, price, dt, name FROM types");

    // `id` and `price` both arrive as STRINGS from tedious - which is exactly why the
    // value-shaped guess called them NVARCHAR(MAX) and FLOAT before this.
    expect(result.columnTypes).toEqual({
      id: "bigint",
      price: "decimal",
      dt: "datetime2",
      name: "nvarchar",
    });
  });

  // #1312: the editor sends a T-SQL batch as one request. A text with several result sets
  // still answers with its FIRST, as `EXEC sp_help` always did, and carries every set for the
  // multi-statement route to choose from. #2286: an empty last set keeps its own `fields` and
  // `columnTypes`, so the route can show it as the batch's result.
  test("query() carries every result set of a batch and still answers with the first", async () => {
    const first = withColumns([{ a: 1 }], { a: { declaration: "int" } });
    const last = withColumns([{ doubled: 10 }, { doubled: 20 }], { doubled: { declaration: "int" } });
    const bare = Object.assign([{ z: 1 }], {});
    const empty = withColumns([], { c: { declaration: "int" } });
    mockQueryFn = async () => ({ recordset: first, recordsets: [first, last, bare, empty], rowsAffected: [1, 2, 1] });

    await provider.connect();
    const result = await provider.query("SELECT 1 AS a; SELECT d FROM t; SELECT 1 AS z; SELECT * FROM e");

    expect(result.rows).toEqual([{ a: 1 }]);
    expect(result.rowCount).toBe(1);
    expect(result.resultSets).toEqual([
      { rows: [{ a: 1 }], fields: ["a"], columnTypes: { a: "int" } },
      { rows: [{ doubled: 10 }, { doubled: 20 }], fields: ["doubled"], columnTypes: { doubled: "int" } },
      { rows: [{ z: 1 }], fields: ["z"] },
      { rows: [], fields: ["c"], columnTypes: { c: "int" } },
    ]);
  });

  test("query() carries no result sets for a text that produced one", async () => {
    const only = withColumns([{ n: 1 }], { n: { declaration: "int" } });
    mockQueryFn = async () => ({ recordset: only, recordsets: [only], rowsAffected: [7, 1] });

    await provider.connect();
    const result = await provider.query("UPDATE t SET a = 1; SELECT 1 AS n");

    expect(result.rows).toEqual([{ n: 1 }]);
    expect(Object.hasOwn(result, "resultSets")).toBe(false);
  });

  test("the key is omitted entirely when no column's metadata carries a declaration", async () => {
    mockQueryFn = async () => ({ recordset: [{ a: 1 }], rowsAffected: [1] });

    await provider.connect();
    const result = await provider.query("SELECT 1 AS a");

    expect(result.columnTypes).toBeUndefined();
    expect(Object.hasOwn(result, "columnTypes")).toBe(false);
  });

  test("queryInTransaction() declares them too, from the same column map", async () => {
    // Measured against a live server: a request made on a Transaction DOES carry
    // `recordset.columns`, including for a zero-row result - this path had simply
    // never read it.
    mockQueryFn = async () => ({
      recordset: withColumns([], { u: { declaration: "uniqueidentifier" } }),
      rowsAffected: [0],
    });

    await provider.connect();
    await provider.beginTransaction();
    const result = await provider.queryInTransaction("SELECT u FROM types WHERE 1 = 0");

    expect(result.columnTypes).toEqual({ u: "uniqueidentifier" });
    await provider.rollbackTransaction();
  });
});

// ---------------------------------------------------------------------------
// Zoneless value types (#1132)
// ---------------------------------------------------------------------------

/**
 * A `Date` read the way tedious reads a zoneless value (`value-parser.js`): the millisecond
 * part sits in the `Date` and the remainder rides beside it as a non-enumerable
 * `nanosecondsDelta`. A fixture that only set the `Date` would let a fix that drops the
 * sub-millisecond digits pass.
 */
function tediousDate(milliseconds: number, nanosecondsDelta: number): Date {
  const date = new Date(milliseconds);
  Object.defineProperty(date, "nanosecondsDelta", { enumerable: false, value: nanosecondsDelta });
  return date;
}

/**
 * `time`, `date` and `datetime2` do not hold a moment, and the driver hands all three back
 * as a `Date` that pretends they do: `time` becomes a time-of-day on an invented
 * 1970-01-01, `date` a UTC midnight, `datetime2` a wall-clock reading mapped through UTC.
 * Serialized as ISO instants they report moments none of them holds, and a `time(7)` loses
 * four of its seven digits to the format.
 *
 * `datetimeoffset` is the control that must NOT be converted: it IS an instant, so its ISO
 * shape is the honest one.
 */
describe("MSSQLProvider zoneless value types (#1132)", () => {
  let provider: MssqlSession;

  // CI runs at UTC, where a local getter and a UTC one read the same field, so the
  // assertions below would pass against either. Held at St. John's for this block: west
  // of UTC and on a half-hour offset, so a local getter moves the hour and the minute,
  // and puts a UTC-midnight `date` on the previous day.
  const runnerZone = process.env.TZ;
  beforeAll(() => {
    process.env.TZ = "America/St_Johns";
  });
  afterAll(() => {
    if (runnerZone === undefined) delete process.env.TZ;
    else process.env.TZ = runnerZone;
  });

  /** A recordset the way `mssql` builds one: an array with a `columns` map on it. */
  function withColumns(
    rows: Record<string, unknown>[],
    columns: Record<string, { declaration: string; scale?: number }>,
  ) {
    const recordset = rows as Record<string, unknown>[] & { columns: unknown };
    recordset.columns = Object.fromEntries(
      Object.entries(columns).map(([name, entry]) => [
        name,
        { name, type: { declaration: entry.declaration }, scale: entry.scale },
      ]),
    );
    return recordset;
  }

  beforeEach(() => {
    capturedInputs = [];
    cancelShouldThrow = false;
    provider = newSession(baseConfig);
  });

  afterEach(async () => {
    try {
      await provider.disconnect();
    } catch {
      /* ignore */
    }
  });

  test("time(7) keeps all seven digits, from the millisecond part and the driver's remainder together", async () => {
    // What the driver built for `CAST('10:30:00.1234567' AS time(7))`: the `Date` holds
    // 10:30:00.123 and the four remaining digits ride as the remainder.
    mockQueryFn = async () => ({
      recordset: withColumns([{ t: tediousDate(Date.UTC(1970, 0, 1, 10, 30, 0, 123), 0.0004567) }], {
        t: { declaration: "time", scale: 7 },
      }),
      rowsAffected: [1],
    });

    await provider.connect();
    const result = await provider.query("SELECT t FROM types");

    expect(result.rows[0].t).toBe("10:30:00.1234567");
    expect(result.fields).toEqual(["t"]);
  });

  test("time(3) and time(0) carry exactly the digits their scale declares", async () => {
    mockQueryFn = async () => ({
      recordset: withColumns(
        [
          {
            t3: tediousDate(Date.UTC(1970, 0, 1, 10, 30, 0, 123), 0),
            t0: tediousDate(Date.UTC(1970, 0, 1, 10, 30, 0, 0), 0),
          },
        ],
        { t3: { declaration: "time", scale: 3 }, t0: { declaration: "time", scale: 0 } },
      ),
      rowsAffected: [1],
    });

    await provider.connect();
    const result = await provider.query("SELECT t3, t0 FROM types");

    expect(result.rows[0].t3).toBe("10:30:00.123");
    expect(result.rows[0].t0).toBe("10:30:00");
  });

  test("a time Date that arrived without the driver's remainder keeps its milliseconds, padded to the scale", async () => {
    // The remainder is on every value tedious reads; a Date that lost it must not put
    // `NaN` into the text, and its milliseconds are still the ones the column holds.
    mockQueryFn = async () => ({
      recordset: withColumns([{ t: new Date(Date.UTC(1970, 0, 1, 10, 30, 0, 123)) }], {
        t: { declaration: "time", scale: 7 },
      }),
      rowsAffected: [1],
    });

    await provider.connect();
    const result = await provider.query("SELECT t FROM types");

    expect(result.rows[0].t).toBe("10:30:00.1230000");
  });

  test("date reads as the calendar day it is, not as a UTC midnight instant", async () => {
    mockQueryFn = async () => ({
      recordset: withColumns([{ d: new Date(Date.UTC(2026, 8, 1)) }], { d: { declaration: "date" } }),
      rowsAffected: [1],
    });

    await provider.connect();
    const result = await provider.query("SELECT d FROM types");

    expect(result.rows[0].d).toBe("2026-09-01");
  });

  test("datetime2 reads as the engine's wall-clock text, fraction included when the scale has one", async () => {
    mockQueryFn = async () => ({
      recordset: withColumns(
        [
          {
            at7: tediousDate(Date.UTC(2026, 8, 1, 10, 30, 0, 123), 0.0004567),
            at0: new Date(Date.UTC(2026, 8, 1, 10, 30, 0)),
          },
        ],
        { at7: { declaration: "datetime2", scale: 7 }, at0: { declaration: "datetime2", scale: 0 } },
      ),
      rowsAffected: [1],
    });

    await provider.connect();
    const result = await provider.query("SELECT at7, at0 FROM types");

    expect(result.rows[0].at7).toBe("2026-09-01 10:30:00.1234567");
    expect(result.rows[0].at0).toBe("2026-09-01 10:30:00");
  });

  // `datetime` and `smalldatetime` are as zoneless as `datetime2` (#1452), but the driver
  // sends no `scale` for them (tedious `metadata-parser.js` reads one only for `time`,
  // `datetime2` and `datetimeoffset`), so the fixtures carry none: the digits come from the
  // type. tedious also sets no `nanosecondsDelta` on either, which is why these are plain
  // `Date`s rather than `tediousDate`s.
  test("datetime reads as the engine's wall-clock text with the three fraction digits the type fixes", async () => {
    mockQueryFn = async () => ({
      recordset: withColumns(
        [
          {
            dt: new Date(Date.UTC(2026, 9, 4, 12, 34, 56, 123)),
            // A whole second still prints its three zeros, and 1/300 s ticks print as the
            // engine rounds them: tedious reads 299 ticks as 997 ms, which is what it prints.
            whole: new Date(Date.UTC(2026, 9, 4, 12, 34, 56, 0)),
            tick: new Date(Date.UTC(2026, 9, 4, 23, 59, 59, 997)),
          },
        ],
        { dt: { declaration: "datetime" }, whole: { declaration: "datetime" }, tick: { declaration: "datetime" } },
      ),
      rowsAffected: [1],
    });

    await provider.connect();
    const result = await provider.query("SELECT dt, whole, tick FROM types");

    expect(result.rows[0].dt).toBe("2026-10-04 12:34:56.123");
    expect(result.rows[0].whole).toBe("2026-10-04 12:34:56.000");
    expect(result.rows[0].tick).toBe("2026-10-04 23:59:59.997");
  });

  test("smalldatetime reads as the engine's wall-clock text to the minute, its seconds always :00", async () => {
    mockQueryFn = async () => ({
      recordset: withColumns([{ sdt: new Date(Date.UTC(2026, 9, 4, 12, 35)) }], {
        sdt: { declaration: "smalldatetime" },
      }),
      rowsAffected: [1],
    });

    await provider.connect();
    const result = await provider.query("SELECT sdt FROM types");

    expect(result.rows[0].sdt).toBe("2026-10-04 12:35:00");
  });

  test("datetime and smalldatetime convert beside datetime2 the same reading, which datetimeoffset still does not", async () => {
    // The issue's own repro: one reading in a `DATETIME` and a `DATETIME2` column used to
    // render as two different texts.
    const instant = new Date(Date.UTC(2026, 9, 4, 12, 34, 56, 123));
    mockQueryFn = async () => ({
      recordset: withColumns(
        [
          {
            dt: new Date(Date.UTC(2026, 9, 4, 12, 34, 56, 123)),
            dt2: tediousDate(Date.UTC(2026, 9, 4, 12, 34, 56, 123), 0),
            sdt: new Date(Date.UTC(2026, 9, 4, 12, 35)),
            dto: instant,
          },
        ],
        {
          dt: { declaration: "datetime" },
          dt2: { declaration: "datetime2", scale: 3 },
          sdt: { declaration: "smalldatetime" },
          dto: { declaration: "datetimeoffset", scale: 3 },
        },
      ),
      rowsAffected: [1],
    });

    await provider.connect();
    const result = await provider.query("SELECT dt, dt2, sdt, dto FROM types");

    expect(result.rows[0].dt).toBe(result.rows[0].dt2);
    expect(result.rows[0].dt).toBe("2026-10-04 12:34:56.123");
    expect(result.rows[0].sdt).toBe("2026-10-04 12:35:00");
    expect(result.rows[0].dto).toBe(instant);
  });

  test("datetimeoffset stays an instant, and neither a NULL nor any other declaration is touched", async () => {
    const instant = tediousDate(Date.UTC(2026, 8, 1, 10, 30, 0, 123), 0.0004567);
    mockQueryFn = async () => ({
      recordset: withColumns([{ at: instant, id: 19, name: "x", t: null }], {
        at: { declaration: "datetimeoffset", scale: 7 },
        id: { declaration: "bigint" },
        name: { declaration: "nvarchar" },
        t: { declaration: "time", scale: 7 },
      }),
      rowsAffected: [1],
    });

    await provider.connect();
    const result = await provider.query("SELECT at, id, name, t FROM types");

    expect(result.rows[0].at).toBe(instant);
    expect(result.rows[0].id).toBe(19);
    expect(result.rows[0].name).toBe("x");
    expect(result.rows[0].t).toBeNull();
  });

  test("a column whose metadata carries no declaration is left exactly as the driver built it", async () => {
    const untyped = tediousDate(Date.UTC(1970, 0, 1, 10, 30, 0, 123), 0.0004567);
    mockQueryFn = async () => ({ recordset: [{ t: untyped }], rowsAffected: [1] });

    await provider.connect();
    const result = await provider.query("SELECT t FROM types");

    expect(result.rows[0].t).toBe(untyped);
  });

  test("queryInTransaction() reads the same map, so its values convert the same way", async () => {
    mockQueryFn = async () => ({
      recordset: withColumns([{ t: tediousDate(Date.UTC(1970, 0, 1, 10, 30, 0, 123), 0.0004567) }], {
        t: { declaration: "time", scale: 7 },
      }),
      rowsAffected: [1],
    });

    await provider.connect();
    await provider.beginTransaction();
    const result = await provider.queryInTransaction("SELECT t FROM types");

    expect(result.rows[0].t).toBe("10:30:00.1234567");
    await provider.rollbackTransaction();
  });
});

// ---------------------------------------------------------------------------
// Result column names: unnamed and repeated columns
// ---------------------------------------------------------------------------

/**
 * SQL Server leaves every unaliased expression unnamed, and a join may project two columns
 * with one name. Keyed by name, as the driver's object row mode keys them, `SELECT @@VERSION`
 * answered `fields: [""]` (a grid column no table can take), `SELECT 1, 2` one column
 * holding `[1, 2]`, and `SELECT 1 AS a, 2 AS a` the same. Each fixture below is the shape the
 * driver answers in array row mode, measured on SQL Server 2022: the column list carries the empty or repeated name, and the row carries
 * every value in column order.
 */
describe("MSSQLProvider result column names", () => {
  let provider: MssqlSession;
  /** The requests the provider made for user statements, so a test can see the mode it asked for. */
  let requested: Array<boolean | null>;

  const VERSION = "Microsoft SQL Server 2022 (RTM-CU27) (KB5104824) - 16.0.4295.3 (X64)";
  const JSON_COLUMN = "JSON_F52E2B61-18A1-11d1-B105-00805F49916B";

  function answer(...sets: unknown[][]) {
    return { recordset: sets[0], recordsets: sets, rowsAffected: sets.map((set) => set.length) };
  }

  /** Answers every user statement with `sets`, and records whether it asked for array row mode. */
  function answerWith(...sets: unknown[][]) {
    mockQueryFn = async () => answer(...sets);
  }

  beforeEach(() => {
    capturedInputs = [];
    cancelShouldThrow = false;
    requested = [];
    provider = newSession(baseConfig);
    const query = MockRequest.prototype.query;
    spyOn(MockRequest.prototype, "query").mockImplementation(function (this: MockRequest, sql: string) {
      requested.push(this.arrayRowMode);
      return query.call(this, sql);
    });
  });

  afterEach(async () => {
    mock.restore();
    mockQueryFn = async (sql: string) => defaultQuery(sql);
    try {
      await provider.disconnect();
    } catch {
      /* ignore */
    }
  });

  test("an unnamed column is named (No column name) and keeps its value", async () => {
    answerWith(arrayModeSet([{ name: "", type: { declaration: "nvarchar" } }], [[VERSION]]));
    await provider.connect();
    requested = [];

    const result = await provider.query("SELECT @@VERSION");

    expect(requested).toEqual([true]);
    expect(result.fields).toEqual(["(No column name)"]);
    expect(result.rows).toEqual([{ "(No column name)": VERSION }]);
    expect(result.columnTypes).toEqual({ "(No column name)": "nvarchar" });
  });

  test("two unnamed columns are numbered and each keeps its own value", async () => {
    answerWith(arrayModeSet(["", ""], [[1, 2]]));
    await provider.connect();

    const result = await provider.query("SELECT 1, 2");

    expect(result.fields).toEqual(["(No column name)", "(No column name) (2)"]);
    expect(result.rows).toEqual([{ "(No column name)": 1, "(No column name) (2)": 2 }]);
  });

  test("a repeated name is numbered, and the declared types are keyed by the names the rows use", async () => {
    answerWith(
      arrayModeSet(
        [
          { name: "a", type: { declaration: "int" } },
          { name: "a", type: { declaration: "nvarchar" } },
        ],
        [
          [1, "x"],
          [2, "y"],
        ],
      ),
    );
    await provider.connect();

    const result = await provider.query("SELECT 1 AS a, N'x' AS a");

    expect(result.fields).toEqual(["a", "a (2)"]);
    expect(result.rows).toEqual([
      { a: 1, "a (2)": "x" },
      { a: 2, "a (2)": "y" },
    ]);
    expect(result.columnTypes).toEqual({ a: "int", "a (2)": "nvarchar" });
  });

  test("a zoneless value is converted under its unique name", async () => {
    answerWith(
      arrayModeSet(
        [
          { name: "", type: { declaration: "datetime2" }, scale: 7 },
          { name: "", type: { declaration: "datetimeoffset" }, scale: 7 },
        ],
        [[tediousDate(Date.UTC(2026, 9, 7, 10, 30, 0, 123), 0.0004567), new Date(Date.UTC(2026, 9, 7))]],
      ),
    );
    await provider.connect();

    const result = await provider.query("SELECT SYSDATETIME(), SYSDATETIMEOFFSET()");

    expect(result.rows[0]["(No column name)"]).toBe("2026-10-07 10:30:00.1234567");
    expect(result.rows[0]["(No column name) (2)"]).toBeInstanceOf(Date);
  });

  test("a FOR JSON result is one column holding the whole text, under the name the driver declares", async () => {
    // Measured: in array row mode the driver still joins the chunks of a FOR JSON or FOR XML
    // result into ONE object, keyed by the column's position rather than by its name.
    const text = '[{"name":"sysrscols","object_id":3}]';
    answerWith(arrayModeSet([{ name: JSON_COLUMN, type: { declaration: "nvarchar" } }], [{ 0: text } as never]));
    await provider.connect();

    const result = await provider.query("SELECT name, object_id FROM sys.objects FOR JSON PATH");

    expect(result.fields).toEqual([JSON_COLUMN]);
    expect(result.rows).toEqual([{ [JSON_COLUMN]: text }]);
  });

  test("each result set of a batch is named and keyed on its own", async () => {
    answerWith(
      arrayModeSet(["a", "a"], [[1, 2]]),
      arrayModeSet(
        ["", "b", { name: "", type: { declaration: "datetime2" }, scale: 7 }],
        [[3, 4, tediousDate(Date.UTC(2026, 9, 7, 10, 30, 0, 123), 0.0004567)]],
      ),
    );
    await provider.connect();

    const result = await provider.query("SELECT 1 AS a, 2 AS a; SELECT 3, 4 AS b, SYSDATETIME()");

    expect(result.fields).toEqual(["a", "a (2)"]);
    expect(result.rows).toEqual([{ a: 1, "a (2)": 2 }]);
    expect(result.resultSets).toEqual([
      { rows: [{ a: 1, "a (2)": 2 }], fields: ["a", "a (2)"] },
      {
        rows: [{ "(No column name)": 3, b: 4, "(No column name) (2)": "2026-10-07 10:30:00.1234567" }],
        fields: ["(No column name)", "b", "(No column name) (2)"],
        columnTypes: { "(No column name) (2)": "datetime2" },
      },
    ]);
  });

  test("a statement that answers no result set answers no fields", async () => {
    mockQueryFn = async () => ({ recordsets: [], rowsAffected: [3] });
    await provider.connect();

    const result = await provider.query("UPDATE t SET a = 1");

    expect(result).toMatchObject({ rows: [], fields: [], rowCount: 3 });
  });

  test("a row whose value count is not the column count is refused, never shifted", async () => {
    answerWith(arrayModeSet(["a", "b"], [[1]]));
    await provider.connect();

    await expect(provider.query("SELECT 1 AS a, 2 AS b")).rejects.toMatchObject({
      kind: "query",
      message: "SQL Server answered a row of 1 value(s) for 2 column(s)",
    });
  });

  test("an object row that is not the driver's joined FOR JSON or FOR XML text is refused", async () => {
    answerWith(arrayModeSet(["a"], [{ a: 1 } as never]));
    await provider.connect();

    await expect(provider.query("SELECT 1 AS a")).rejects.toMatchObject({
      kind: "query",
      message: "SQL Server answered a row of 1 value(s) for 1 column(s)",
    });
  });

  test("a result set without the driver's column list is refused rather than named by guess", async () => {
    answerWith([[1]]);
    await provider.connect();

    await expect(provider.query("SELECT 1")).rejects.toMatchObject({
      kind: "query",
      message: "SQL Server answered a result set without its column list",
    });
  });

  test("queryInTransaction() refuses a short row the same way", async () => {
    answerWith(arrayModeSet(["a", "b"], [[1]]));
    await provider.connect();
    await provider.beginTransaction();

    await expect(provider.queryInTransaction("SELECT 1 AS a, 2 AS b")).rejects.toMatchObject({
      kind: "query",
      message: "SQL Server answered a row of 1 value(s) for 2 column(s)",
    });
  });

  test("queryInTransaction() names and keys its columns the same way, zero rows included", async () => {
    answerWith(arrayModeSet(["", "id", "id"], [[1, 2, 3]]));
    await provider.connect();
    await provider.beginTransaction();
    requested = [];

    const result = await provider.queryInTransaction("SELECT 1, o.id, c.id FROM o JOIN c ON c.id = o.c");

    expect(requested).toEqual([true]);
    expect(result.fields).toEqual(["(No column name)", "id", "id (2)"]);
    expect(result.rows).toEqual([{ "(No column name)": 1, id: 2, "id (2)": 3 }]);

    // Formerly a zero-row result named no fields while its types were declared.
    answerWith(arrayModeSet([{ name: "u", type: { declaration: "uniqueidentifier" } }], []));
    const empty = await provider.queryInTransaction("SELECT u FROM t WHERE 1 = 0");

    expect(empty.fields).toEqual(["u"]);
    expect(empty.columnTypes).toEqual({ u: "uniqueidentifier" });
    await provider.rollbackTransaction();
  });

  test("the provider's own catalog reads keep the driver's object rows", async () => {
    await provider.connect();
    requested = [];

    await provider.getOverview();

    expect(requested.length).toBeGreaterThan(0);
    expect(requested.every((mode) => mode !== true)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// The object surface (#789)
// ---------------------------------------------------------------------------

/**
 * Which object-surface read a statement is, from the one fragment unique to it.
 *
 * ORDER MATTERS and it is not alphabetical: the counts statement names `sys.objects` AND
 * `sys.triggers`, the trigger listing outer-joins `sys.objects`, and the primary-key and
 * index reads both join `sys.columns`. Resolving that overlap once here is what lets each
 * fixture below answer per READ rather than per statement text.
 *
 * The default THROWS. A dispatcher that answered a generic recordset for a statement
 * nobody anticipated would let a wrong read pass for a right one, which is how two mocked
 * fixtures in this file went dead before (see the `sys.configurations` note above).
 */
function objectRead(sql: string): string {
  const upper = sql.toUpperCase();
  // The bulk column read's five statements first: each carries the `described` CTE, and
  // each would otherwise match one of the single-object reads below.
  if (upper.includes("WITH DESCRIBED AS")) {
    if (upper.includes("IS_PRIMARY_KEY = 1")) return "bulk-pk";
    if (upper.includes("SYS.FOREIGN_KEYS")) return "bulk-fks";
    if (upper.includes("IS_PRIMARY_KEY = 0")) return "bulk-indexes";
    if (upper.includes("SYS.COLUMNS")) return "bulk-columns";
    return "bulk-target";
  }
  // The FLAT reading's five statements, after the bulk block and before the single-object
  // arms (#789). Each of them collides with one of the
  // object-surface arms below - `SCHEMA_TABLES_SQL` reaches `sys.partitions`,
  // `SCHEMA_PRIMARY_KEYS_SQL` reaches `is_primary_key = 1`, `SCHEMA_INDEXES_SQL` reaches
  // `is_primary_key = 0` - and answering one with the other's recordset is what made
  // `getSchema()` throw through `mapDriverError` here rather than answer.
  if (upper.includes("SUM(P.ROWS) AS ROW_COUNT") && upper.includes("GROUP BY S.NAME, T.NAME")) return "flat-tables";
  if (upper.includes("FROM INFORMATION_SCHEMA.COLUMNS")) return "flat-columns";
  if (upper.includes("WHERE I.IS_PRIMARY_KEY = 1") && upper.includes("T.NAME AS TABLE_NAME")) return "flat-pk";
  if (upper.includes("OBJECT_SCHEMA_NAME(FK.PARENT_OBJECT_ID)")) return "flat-fks";
  // `T.NAME AS TABLE_NAME` is what tells the flat reading's index statement from the
  // SINGLE object's, exactly as the `flat-pk` arm above already guards itself. Without it
  // this arm swallowed `objectIndexesSql` (`src/session.ts`), which names no table, and
  // answered `app_orders_total_ix` for every object described: the canned row was right for
  // `app.orders` and a fabrication for anything else, which only became visible when a
  // second relation kind gained column rows here (#789).
  if (
    upper.includes("I.IS_PRIMARY_KEY = 0") &&
    upper.includes("IC.KEY_ORDINAL") &&
    upper.includes("T.NAME AS TABLE_NAME")
  ) {
    return "flat-indexes";
  }
  // The source read (#789 Phase 2), before every arm below it: its object statement names
  // `sys.objects` and its trigger statement names `sys.triggers`, and both name
  // `sys.sql_modules`, which nothing else in this provider reads.
  if (upper.includes("SYS.SQL_MODULES")) {
    return upper.includes("SYS.TRIGGERS") ? "source-trigger" : "source-object";
  }
  if (upper.includes("SYS.DATABASES")) return "databases";
  if (upper.includes("SYS.DATABASE_PRINCIPALS")) return "schemas";
  if (upper.includes("GROUP BY KIND")) return "counts";
  if (upper.includes("SYS.TRIGGERS")) return "triggers";
  if (upper.includes("SYS.PARTITIONS")) return "tables";
  if (upper.includes("IS_PRIMARY_KEY = 1")) return "pk";
  if (upper.includes("SYS.FOREIGN_KEYS")) return "fks";
  if (upper.includes("IS_PRIMARY_KEY = 0")) return "indexes";
  if (upper.includes("SYS.COLUMNS")) return "columns";
  if (upper.includes("SYS.OBJECTS")) return "objects";
  throw new Error(`the object-surface mock was handed a statement it does not know: ${sql}`);
}

/**
 * The seeded fixture, as the recordsets each read answers.
 *
 * Every row here was MEASURED against `tests/fixtures/docker/mssql-init/01-object-fixture.sql` on SQL
 * Server 2022 CU26 (16.0.4265.3), and the trigger rows are what that fixture exists for:
 * `sys.objects` holds 2 triggers there and `sys.triggers` holds 4, because a
 * DATABASE-scoped DDL trigger is absent from `sys.objects` entirely.
 */
const FIXTURE_DATABASES = [
  { name: "libredb_objects", is_session_default: 1 },
  { name: "libredb_objects_two", is_session_default: 0 },
  { name: "master", is_session_default: 0 },
  { name: "model", is_session_default: 0 },
  { name: "msdb", is_session_default: 0 },
  { name: "tempdb", is_session_default: 0 },
];

/** The whole database, then one schema. Two different answers, which is the point. */
const FIXTURE_COUNTS: Record<string, Array<{ kind: string; n: number }>> = {
  "": [
    { kind: "table", n: 6 },
    // TWO views and TWO procedures since #789 Phase 2: the fixture's encrypted view and
    // encrypted procedure sit beside their readable siblings in `app`, which is what makes
    // the source refusal visibly per-OBJECT rather than per-kind.
    { kind: "view", n: 2 },
    { kind: "procedure", n: 2 },
    { kind: "function", n: 3 },
    { kind: "trigger", n: 4 },
    { kind: "synonym", n: 1 },
    { kind: "sequence", n: 1 },
  ],
  app: [
    { kind: "table", n: 4 },
    { kind: "view", n: 2 },
    { kind: "procedure", n: 2 },
    { kind: "function", n: 3 },
    { kind: "trigger", n: 1 },
    { kind: "synonym", n: 1 },
    { kind: "sequence", n: 1 },
  ],
  reporting: [
    { kind: "table", n: 1 },
    { kind: "trigger", n: 1 },
  ],
  // `dbo` holds one table and nothing else. Measured on SQL Server 2022 CU26 (16.0.4265.3)
  // against the fixture, with the same two-arm counting statement the provider issues.
  dbo: [{ kind: "table", n: 1 }],
};

const FIXTURE_TABLES = [
  { schema_name: "app", name: "customers", row_count: 0 },
  // Both halves of a SYSTEM-VERSIONED temporal pair, which is standing ruling 5a's check on
  // this engine: each is `sys.objects.type = 'U'` with `temporal_type` beside it, so neither
  // can fall out of a vocabulary derived from the documented type set.
  { schema_name: "app", name: "order_audit", row_count: 0 },
  { schema_name: "app", name: "order_audit_history", row_count: 0 },
  { schema_name: "app", name: "orders", row_count: 0 },
  // The one user table in `dbo`, and the only thing that exercises the flat reading's
  // `dbo` strip: `getSchema()` shows a `dbo` table by its BARE name and qualifies every
  // other schema, which is the exact behaviour that made SQL Server join nothing before the
  // address rule was fixed. Ordered here the way `ORDER BY s.name, t.name` returns it.
  { schema_name: "dbo", name: "audit_trail", row_count: 0 },
  { schema_name: "reporting", name: "daily", row_count: 0 },
];

/**
 * The `sys.objects`-backed listings, PER KIND, as the seeded fixture holds them.
 *
 * One array per kind rather than one shared array, because #789 Phase 2's source read binds
 * the object NAME: a fixture answering the view rows for a procedure listing would hand the
 * source walk a name no procedure has, and the read it drove would be a read of nothing.
 * Every row here is `tests/fixtures/docker/mssql-init/01-object-fixture.sql`'s, ordered the way
 * `ORDER BY s.name, o.name` returns it under the database's collation.
 */
const FIXTURE_SCHEMA_OBJECTS: Record<string, Array<{ schema_name: string; name: string }>> = {
  view: [
    { schema_name: "app", name: "order_summary" },
    { schema_name: "app", name: "order_summary_secret" },
  ],
  procedure: [
    { schema_name: "app", name: "touch_order" },
    { schema_name: "app", name: "touch_order_secret" },
  ],
  function: [
    { schema_name: "app", name: "order_total" },
    { schema_name: "app", name: "orders_for_customer" },
    { schema_name: "app", name: "orders_report" },
  ],
  synonym: [{ schema_name: "app", name: "customer_alias" }],
  sequence: [{ schema_name: "app", name: "order_number_seq" }],
};

/**
 * Which kind a `sys.objects` listing is about, read off the type list it interpolated.
 *
 * The spellings are written out here rather than imported from the provider ON PURPOSE: a
 * double that asked the provider which types it meant could not tell a changed type list
 * from a correct one. `bulkKind` above pins the same fact the same way.
 */
const FIXTURE_OBJECT_TYPE_LISTS: Record<string, string> = {
  view: "'V'",
  procedure: "'P','PC','X'",
  function: "'FN','IF','TF','FS','FT','AF'",
  synonym: "'SN'",
  sequence: "'SO'",
};

function listedKind(sql: string): string {
  const found = Object.entries(FIXTURE_OBJECT_TYPE_LISTS).find(([, types]) => sql.includes(`o.type IN (${types})`));
  if (found === undefined) {
    throw new Error(`the object-surface mock cannot tell which kind this listing is for: ${sql}`);
  }
  return found[0];
}

const FIXTURE_TRIGGERS = [
  { name: "ddl_audit", parent_schema: null, parent_name: null, is_disabled: false },
  { name: "orders", parent_schema: null, parent_name: null, is_disabled: false },
  { name: "stamp_order", parent_schema: "app", parent_name: "orders", is_disabled: false },
  { name: "stamp_order", parent_schema: "reporting", parent_name: "daily", is_disabled: true },
];

/** Which of the three facts a declaration is built from `sql` selects, in the order the statement names them. */
function reads0Selects(sql: string): string[] {
  return ["c.max_length", "c.precision", "c.scale"].filter((column) => sql.includes(column));
}

const FIXTURE_COLUMNS: Record<string, Array<Record<string, unknown>>> = {
  orders: [
    // `max_length` is in bytes, as `sys.columns` answers it: 400 bytes of nvarchar are 200 characters.
    {
      name: "id",
      data_type: "int",
      max_length: 4,
      precision: 10,
      scale: 0,
      is_nullable: false,
      default_definition: null,
    },
    {
      name: "customer_id",
      data_type: "int",
      max_length: 4,
      precision: 10,
      scale: 0,
      is_nullable: true,
      default_definition: null,
    },
    {
      name: "total",
      data_type: "decimal",
      max_length: 9,
      precision: 12,
      scale: 2,
      is_nullable: true,
      default_definition: "((0))",
    },
    {
      name: "note",
      data_type: "nvarchar",
      max_length: 400,
      precision: 0,
      scale: 0,
      is_nullable: true,
      default_definition: null,
    },
  ],
  daily: [
    { name: "day", data_type: "date", is_nullable: false, default_definition: null },
    { name: "orders", data_type: "int", is_nullable: true, default_definition: null },
    { name: "customer_id", data_type: "int", is_nullable: true, default_definition: null },
  ],
  // The VIEW, added for the `hasColumns` declaration (#789): a `V` carries one `sys.columns`
  // row per projected column exactly as a `U` does, which is why `view` declares columns and
  // the five kinds below it do not. Measured on the running fixture server
  // (`tests/fixtures/docker/mssql-init/01-object-fixture.sql`, SQL Server 2022): three rows for
  // `SELECT o.id, o.total, c.name AS customer_name`, and a view column carries no default.
  order_summary: [
    { name: "id", data_type: "int", is_nullable: false, default_definition: null },
    { name: "total", data_type: "decimal", is_nullable: true, default_definition: null },
    { name: "customer_name", data_type: "nvarchar", is_nullable: true, default_definition: null },
  ],
};

/**
 * The primary key, the foreign keys and the non-primary indexes of one object, keyed by the
 * name the detail reads bind.
 *
 * Canned per READ until the view gained column rows above, which is the point at which a
 * constant answer became a lie rather than a shortcut: measured on the fixture server,
 * `app.order_summary` has no row in `sys.indexes` and none in `sys.foreign_keys`, because a
 * non-indexed view has neither, so a canned `id` would have rendered a key mark the engine
 * never reported. Only these three objects are reachable here at all: the single-object reads
 * run only after the column read answered rows, and the bulk reads select on the same table.
 */
const FIXTURE_PRIMARY_KEYS: Record<string, readonly string[]> = {
  orders: ["id"],
  daily: ["day"],
  order_summary: [],
};

const FIXTURE_FOREIGN_KEYS: Record<string, ReadonlyArray<Record<string, unknown>>> = {
  // ONE row for both tables, deliberately: the referenced table is `app.customers` either way
  // and it is the READING object's schema that differs, which is what decides whether the name
  // comes back qualified. Both really carry this key - app.orders inside `app`,
  // reporting.daily across the boundary.
  orders: [{ column_name: "customer_id", ref_schema: "app", ref_table: "customers", ref_column: "id" }],
  daily: [{ column_name: "customer_id", ref_schema: "app", ref_table: "customers", ref_column: "id" }],
  order_summary: [],
};

const FIXTURE_INDEXES: Record<string, ReadonlyArray<Record<string, unknown>>> = {
  orders: [{ index_name: "app_orders_total_ix", is_unique: false, column_name: "total" }],
  daily: [],
  order_summary: [],
};

/**
 * One recordset per read, filtered by the SCHEMA the request bound.
 *
 * The filter is not decoration. Without it the schema-level container and the
 * database-level one answer the same rows, so a listing that ignored `@schema` entirely
 * would pass - and the test would be pinning the wrong behaviour rather than measuring
 * the right one.
 */
/**
 * The target set of a bulk read, in the order SQL Server returns it.
 *
 * `ORDER BY s.name, o.name` runs under the DATABASE's collation, which is
 * SQL_Latin1_General_CP1_CI_AS on the fixture server (measured), and this array is that
 * answer. Each row carries the `object_id` the five statements group on, because a name is
 * a string a caller can spell and an object id is the engine's own key.
 */
const FIXTURE_BULK_TARGET: Record<string, Array<{ object_id: number; schema_name: string; name: string }>> = {
  table: [
    { object_id: 1, schema_name: "app", name: "customers" },
    { object_id: 2, schema_name: "app", name: "order_audit" },
    { object_id: 3, schema_name: "app", name: "order_audit_history" },
    { object_id: 4, schema_name: "app", name: "orders" },
    { object_id: 7, schema_name: "dbo", name: "audit_trail" },
    { object_id: 5, schema_name: "reporting", name: "daily" },
  ],
  view: [
    { object_id: 6, schema_name: "app", name: "order_summary" },
    { object_id: 8, schema_name: "app", name: "order_summary_secret" },
  ],
};

/**
 * The source read's recordset, keyed by the address the provider binds (#789 Phase 2).
 *
 * EVERY `definition` here is the bytes SQL Server 2022 RTM-CU26 (16.0.4265.3) really
 * answered for `tests/fixtures/docker/mssql-init/01-object-fixture.sql`, dumped out of
 * `sys.sql_modules.definition` and pasted whole. The leading newline and the comment lines
 * that precede `CREATE` are part of the stored text and are what `origin: "stored"` means on
 * this engine: `app.order_total`'s definition begins `-- FN: a scalar function.`, which is
 * the line above `CREATE FUNCTION` in the fixture file's own batch.
 *
 * The three states each row can be in were all measured on that server:
 *
 *  - a readable module: a row, a text, `is_encrypted = 0`;
 *  - an ENCRYPTED module: a row, a NULL definition, `is_encrypted = 1`;
 *  - a DDL trigger: a row and a text, and `is_encrypted` NULL, because a database-scoped
 *    trigger has no `sys.objects` row and therefore no `sys.syscomments` row either.
 *
 * The DENIED state is the same shape as the encrypted one with `is_encrypted` NULL, and it is
 * driven by its own test below rather than from this table, because it is a property of the
 * CALLER and not of the object.
 */
interface SourceRow {
  definition: string | null;
  has_module: number;
  is_encrypted: number | null;
}

const FIXTURE_SOURCE_OBJECTS: Record<string, SourceRow> = {
  "app.order_summary": {
    definition:
      "\nCREATE VIEW app.order_summary AS\n  SELECT o.id, o.total, c.name AS customer_name\n  FROM app.orders o\n  LEFT JOIN app.customers c ON c.id = o.customer_id;\n",
    has_module: 1,
    is_encrypted: 0,
  },
  "app.order_summary_secret": { definition: null, has_module: 1, is_encrypted: 1 },
  "app.touch_order": {
    definition:
      "\nCREATE PROCEDURE app.touch_order @order_id INT AS\n  UPDATE app.orders SET note = 'touched' WHERE id = @order_id;\n",
    has_module: 1,
    is_encrypted: 0,
  },
  "app.touch_order_secret": { definition: null, has_module: 1, is_encrypted: 1 },
  "app.order_total": {
    definition:
      "\n-- FN: a scalar function.\nCREATE FUNCTION app.order_total (@order_id INT) RETURNS DECIMAL(12, 2) AS\nBEGIN\n  DECLARE @total DECIMAL(12, 2);\n  SELECT @total = total FROM app.orders WHERE id = @order_id;\n  RETURN ISNULL(@total, 0);\nEND;\n",
    has_module: 1,
    is_encrypted: 0,
  },
  "app.orders_for_customer": {
    definition:
      "\n-- IF: an inline table-valued function. A different sys.objects.type from FN and TF, and\n-- all three are one `function` kind, which is why the mapping is a table and not a case.\nCREATE FUNCTION app.orders_for_customer (@customer_id INT)\nRETURNS TABLE AS\n  RETURN (SELECT id, total FROM app.orders WHERE customer_id = @customer_id);\n",
    has_module: 1,
    is_encrypted: 0,
  },
  "app.orders_report": {
    definition:
      "\n-- TF: a multi-statement table-valued function.\nCREATE FUNCTION app.orders_report ()\nRETURNS @report TABLE (id INT, total DECIMAL(12, 2)) AS\nBEGIN\n  INSERT INTO @report (id, total) SELECT id, total FROM app.orders;\n  RETURN;\nEND;\n",
    has_module: 1,
    is_encrypted: 0,
  },
};

/** The trigger half, keyed by the address a DML or a DDL trigger is reached at. */
const FIXTURE_SOURCE_TRIGGERS: Record<string, SourceRow> = {
  "app.stamp_order": {
    definition:
      "\n-- TR, a DML trigger: this one IS in sys.objects.\nCREATE TRIGGER app.stamp_order ON app.orders AFTER INSERT AS\n  UPDATE app.orders SET note = ISNULL(note, 'inserted') WHERE id IN (SELECT id FROM inserted);\n",
    has_module: 1,
    is_encrypted: 0,
  },
  "reporting.stamp_order": {
    definition:
      "\nCREATE TRIGGER reporting.stamp_order ON reporting.daily AFTER INSERT AS\n  UPDATE reporting.daily SET orders = ISNULL(orders, 0) WHERE day IN (SELECT day FROM inserted);\n",
    has_module: 1,
    is_encrypted: 0,
  },
  ddl_audit: {
    definition:
      "\n-- A DATABASE-scoped DDL trigger. Absent from sys.objects, present in sys.triggers with\n-- parent_class = 0 and parent_id = 0, so it has no schema and no base object: its address\n-- is [database, name] and not [database, schema, name].\nCREATE TRIGGER ddl_audit ON DATABASE FOR CREATE_TABLE AS\n  PRINT 'a table was created';\n",
    has_module: 1,
    is_encrypted: null,
  },
  orders: {
    definition:
      "\n-- A second DDL trigger, named exactly like the table app.orders. Measured: this succeeds,\n-- while CREATE PROCEDURE app.orders, CREATE SEQUENCE app.orders and\n-- CREATE TRIGGER app.orders ON app.customers each answer Msg 2714 - every schema object\n-- shares one namespace per schema and a DDL trigger is not in it. That pair is what makes\n-- describeObject's `kind` argument load-bearing on this engine rather than theoretical: a\n-- read keyed on the name alone would hand this trigger the table's columns.\nCREATE TRIGGER orders ON DATABASE FOR DROP_TABLE AS\n  PRINT 'a table was dropped';\n",
    has_module: 1,
    is_encrypted: null,
  },
};

/** Which kind a bulk statement is about, read off the type list it interpolated. */
function bulkKind(sql: string): string {
  return sql.includes("o.type IN ('U')") ? "table" : "view";
}

/** The target rows one bulk statement covers, filtered by schema and cut by TOP. */
function bulkTarget(sql: string, inputs: Record<string, unknown>) {
  const schema = sql.includes("@schema") ? (inputs.schema as string | undefined) : undefined;
  const rows = FIXTURE_BULK_TARGET[bulkKind(sql)].filter((row) => schema === undefined || row.schema_name === schema);
  const limit = sql.includes("TOP (@limit)") ? Number(inputs.limit) : undefined;
  return limit === undefined ? rows : rows.slice(0, limit);
}

/**
 * `libredb_objects_two`'s own objects, and the four system databases hold NONE.
 *
 * The double answered one set of rows whatever database the statement was three-part named
 * at, which is a fixture that cannot tell a provider reading the connected database from
 * one reading the catalog it was asked for. The conformance guard resolves a flat name
 * against every container `listContainers` answered (#789), so it now lists objects in each
 * of the six databases, and six identical `app.customers` rows made the join ambiguous on a
 * provider that is correct.
 *
 * The rows are the seeded fixture's: `tests/fixtures/docker/mssql-init/01-object-fixture.sql` creates
 * `warehouse.stock` and `db_owner.audit_log` in the second database and nothing else, and
 * `master`, `model`, `msdb` and `tempdb` hold only Microsoft's own objects, which every one
 * of these statements excludes with `is_ms_shipped = 0`.
 */
const FIXTURE_TABLES_TWO = [
  { schema_name: "db_owner", name: "audit_log", row_count: 0 },
  { schema_name: "warehouse", name: "stock", row_count: 0 },
];

/** Which database a statement is three-part named at, read off the statement itself. */
function fixtureDatabase(sql: string): string {
  return /\[([^\]]+)\]\.(?:sys|INFORMATION_SCHEMA)\./.exec(sql)?.[1] ?? "libredb_objects";
}

function fixtureRead(read: string, inputs: Record<string, unknown>, sql: string): unknown {
  const database = fixtureDatabase(sql);
  const tablesOf = (): typeof FIXTURE_TABLES =>
    database === "libredb_objects" ? FIXTURE_TABLES : database === "libredb_objects_two" ? FIXTURE_TABLES_TWO : [];
  const objectsOf = (kind: string): Array<{ schema_name: string; name: string }> =>
    database === "libredb_objects" ? (FIXTURE_SCHEMA_OBJECTS[kind] ?? []) : [];
  const triggersOf = (): typeof FIXTURE_TRIGGERS => (database === "libredb_objects" ? FIXTURE_TRIGGERS : []);
  // The SERVER filters, not the bind. A statement that binds `@schema` and never mentions
  // it returns every row, so the filter is read off the STATEMENT here and not off the
  // parameter - mutation M11b is what found that: with the filter taken from `inputs`
  // alone, a trigger listing that had lost its WHERE clause entirely still answered one
  // schema's rows and the suite stayed green. The counts statement filters its two arms
  // separately and one canned recordset cannot express half a filter, so the per-arm
  // clauses are pinned by the assertions on the statement text instead.
  const schema = sql.includes("@schema") ? (inputs.schema as string | undefined) : undefined;
  const inSchema = <T extends { schema_name: string }>(rows: readonly T[]) =>
    rows.filter((row) => schema === undefined || row.schema_name === schema);

  switch (read) {
    case "databases":
      return { recordset: FIXTURE_DATABASES, rowsAffected: [FIXTURE_DATABASES.length] };
    case "schemas": {
      // `SCHEMA_NAME()` and `DB_NAME()` are evaluated in the CONNECTED database whichever
      // catalog the statement is three-part named at, which is why the provider carries
      // `connected_database` back rather than interpolating a name to compare in SQL. The
      // fixture's login is `sa`, whose default schema is `dbo`.
      const rows = [
        { name: "app", is_session_schema: 0, connected_database: "libredb_objects" },
        { name: "dbo", is_session_schema: 1, connected_database: "libredb_objects" },
        { name: "reporting", is_session_schema: 0, connected_database: "libredb_objects" },
      ];
      return { recordset: rows, rowsAffected: [rows.length] };
    }
    case "counts": {
      const rows = FIXTURE_COUNTS[schema ?? ""];
      return { recordset: rows, rowsAffected: [rows.length] };
    }
    case "triggers": {
      const rows = triggersOf().filter((row) => schema === undefined || row.parent_schema === schema);
      return { recordset: rows, rowsAffected: [rows.length] };
    }
    case "tables":
      return { recordset: inSchema(tablesOf()), rowsAffected: [inSchema(tablesOf()).length] };
    case "objects": {
      const rows = inSchema(objectsOf(listedKind(sql)));
      return { recordset: rows, rowsAffected: [rows.length] };
    }
    case "columns": {
      // Keyed on the NAME the provider bound, so a read that bound the schema segment
      // instead answers nothing - which is exactly what the last-segment pin needs.
      const rows = FIXTURE_COLUMNS[(inputs.name as string) ?? ""] ?? [];
      return { recordset: rows, rowsAffected: [rows.length] };
    }
    case "bulk-target": {
      const rows = bulkTarget(sql, inputs);
      return { recordset: rows, rowsAffected: [rows.length] };
    }
    case "bulk-columns": {
      // Only two of the fixture's objects have column rows here, which is deliberate: an
      // object the detail reads answer nothing for must still come back, with three empty
      // lists rather than missing.
      const rows = bulkTarget(sql, inputs).flatMap((target) =>
        (FIXTURE_COLUMNS[target.name] ?? []).map((column) => ({ object_id: target.object_id, ...column })),
      );
      return { recordset: rows, rowsAffected: [rows.length] };
    }
    case "bulk-pk": {
      const rows = bulkTarget(sql, inputs).flatMap((target) =>
        (FIXTURE_PRIMARY_KEYS[target.name] ?? []).map((name) => ({ object_id: target.object_id, name })),
      );
      return { recordset: rows, rowsAffected: [rows.length] };
    }
    case "bulk-fks": {
      const rows = bulkTarget(sql, inputs).flatMap((target) =>
        (FIXTURE_FOREIGN_KEYS[target.name] ?? []).map((row) => ({ object_id: target.object_id, ...row })),
      );
      return { recordset: rows, rowsAffected: [rows.length] };
    }
    case "bulk-indexes": {
      const rows = bulkTarget(sql, inputs)
        .filter((target) => target.name === "orders")
        .map((target) => ({
          object_id: target.object_id,
          index_name: "app_orders_total_ix",
          is_unique: false,
          column_name: "total",
        }));
      return { recordset: rows, rowsAffected: [rows.length] };
    }
    // The FLAT reading, over the SAME objects the object surface lists (#789).
    //
    // The guard inside `assertObjectSurface` joins `getSchema()`'s names to the object
    // paths with the app's own rule, and it had nothing to join: these five statements were
    // misrouted into the object-surface arms above, whose recordsets carry different column
    // names, so the read threw through `mapDriverError` instead of answering.
    //
    // The rows are the DRIVER'S rows and the naming is left to `src/session.ts`, which spells a
    // name `schema.table` and strips `dbo` (`src/session.ts`). A fixture that returned
    // finished names would assert its own spelling rather than the engine's.
    //
    // DISCLOSED: the `dbo` strip is not exercised, and inventing a row for it would be
    // worse than leaving it. `tests/fixtures/docker/mssql-init/01-object-fixture.sql` creates `app`,
    // `reporting`, `warehouse` and `db_owner` and no user table in `dbo`, so a `dbo` row
    // here would be a row the seeded fixture does not hold, and standing ruling 5i makes
    // that fixture the deliverable. `SCHEMA_TABLES_SQL` also reads `sys.tables` alone, so
    // the view `app.order_summary` is correctly absent from the flat reading while the
    // object surface lists it: the join has to survive a flat reading NARROWER than the
    // listing, and that asymmetry is real on this engine rather than arranged here.
    case "flat-tables":
      return {
        recordset: FIXTURE_TABLES.map((table) => ({
          schema_name: table.schema_name,
          table_name: table.name,
          row_count: table.row_count,
        })),
        rowsAffected: [FIXTURE_TABLES.length],
      };
    case "flat-columns": {
      const rows = FIXTURE_TABLES.flatMap((table) =>
        (FIXTURE_COLUMNS[table.name] ?? []).map((column, index) => ({
          TABLE_SCHEMA: table.schema_name,
          TABLE_NAME: table.name,
          COLUMN_NAME: column.name,
          DATA_TYPE: column.data_type,
          IS_NULLABLE: column.is_nullable === true ? "YES" : "NO",
          COLUMN_DEFAULT: column.default_definition,
          ORDINAL_POSITION: index + 1,
        })),
      );
      return { recordset: rows, rowsAffected: [rows.length] };
    }
    case "flat-pk": {
      const rows = FIXTURE_TABLES.filter((table) => FIXTURE_COLUMNS[table.name] !== undefined).map((table) => ({
        schema_name: table.schema_name,
        table_name: table.name,
        column_name: "id",
      }));
      return { recordset: rows, rowsAffected: [rows.length] };
    }
    case "flat-fks": {
      const rows = FIXTURE_TABLES.filter((table) => FIXTURE_COLUMNS[table.name] !== undefined).map((table) => ({
        schema_name: table.schema_name,
        table_name: table.name,
        column_name: "customer_id",
        ref_table: "customers",
        ref_column: "id",
      }));
      return { recordset: rows, rowsAffected: [rows.length] };
    }
    case "flat-indexes":
      return {
        recordset: [
          {
            schema_name: "app",
            table_name: "orders",
            index_name: "app_orders_total_ix",
            is_unique: false,
            column_name: "total",
            key_ordinal: 1,
          },
        ],
        rowsAffected: [1],
      };
    // The source read answers ONE row or NONE, and none is the object's absence (#789).
    // Keyed on the address the provider BOUND, so a read that bound a container segment
    // instead of `path[path.length - 1]` finds nothing and the last-segment derivation is
    // what this table can see.
    case "source-trigger": {
      const key = inputs.schema === undefined ? `${inputs.name}` : `${inputs.schema}.${inputs.name}`;
      const found = FIXTURE_SOURCE_TRIGGERS[key];
      const rows = found === undefined ? [] : [found];
      return { recordset: rows, rowsAffected: [rows.length] };
    }
    case "source-object": {
      // The KIND filter is the STATEMENT's, not this table's: a view asked for at a
      // procedure's name must answer zero rows, and the type list the provider interpolated
      // is what decides it. Reading the address alone would answer a definition for every
      // kind at once and could not see a lost type filter.
      const kind = listedKind(sql);
      const listed = FIXTURE_SCHEMA_OBJECTS[kind].some(
        (object) => object.schema_name === inputs.schema && object.name === inputs.name,
      );
      const found = FIXTURE_SOURCE_OBJECTS[`${inputs.schema}.${inputs.name}`];
      const rows = !listed || found === undefined ? [] : [found];
      return { recordset: rows, rowsAffected: [rows.length] };
    }
    // The three detail reads, keyed on the bound NAME rather than canned, for the reason
    // `FIXTURE_PRIMARY_KEYS` gives: the view has columns and none of these three.
    case "pk": {
      const rows = (FIXTURE_PRIMARY_KEYS[(inputs.name as string) ?? ""] ?? []).map((name) => ({ name }));
      return { recordset: rows, rowsAffected: [rows.length] };
    }
    case "fks": {
      const rows = FIXTURE_FOREIGN_KEYS[(inputs.name as string) ?? ""] ?? [];
      return { recordset: rows, rowsAffected: [rows.length] };
    }
    case "indexes": {
      const rows = FIXTURE_INDEXES[(inputs.name as string) ?? ""] ?? [];
      return { recordset: rows, rowsAffected: [rows.length] };
    }
    default:
      throw new Error(`the object-surface fixture has no rows for the read "${read}"`);
  }
}

/** Every statement one provider issued, in order, with the parameters it bound. */
let issued: Array<{ sql: string; inputs: Record<string, unknown> }> = [];

function installObjectFixture(): void {
  issued = [];
  capturedInputs = [];
  mockQueryFn = async (sql: string, inputs: Record<string, unknown> = {}) => {
    issued.push({ sql, inputs });
    if (sql.toUpperCase().includes("SELECT 1 AS TEST")) return { recordset: [{ test: 1 }], rowsAffected: [1] };
    return fixtureRead(objectRead(sql), inputs, sql);
  };
}

/**
 * A connected provider whose configured database is the fixture's, built locally rather
 * than shared with the blocks above: these tests install their own `mockQueryFn` before
 * connecting, and none of them wants a shared `afterEach` disconnecting a handle it does
 * not hold.
 */
async function connectedForObjects(overrides: Partial<LegacyConnection> = {}): Promise<MssqlSession> {
  const provider = newSession({ ...baseConfig, database: "libredb_objects", ...overrides });
  await provider.connect();
  return provider;
}

describe("object surface", () => {
  beforeEach(installObjectFixture);

  test("declares the kinds SQL Server has, at two container levels", () => {
    const capabilities = MSSQL_OBJECT_MODEL;
    const kinds = capabilities.objectKinds;

    expect(kinds.map((kind) => kind.id).sort()).toEqual([
      "function",
      "procedure",
      "sequence",
      "synonym",
      "table",
      "trigger",
      "view",
    ]);
    expect(kinds.find((kind) => kind.id === "table")?.acceptsRowWrites).toBe(true);
    // No `acceptsRowWrites` on a view: SQL Server takes an UPDATE against a
    // single-table view and refuses it against the rest, which is a per-OBJECT fact this
    // per-kind declaration cannot state.
    expect(kinds.find((kind) => kind.id === "view")?.acceptsRowWrites).toBeUndefined();
    expect(kinds.find((kind) => kind.id === "trigger")?.attachedTo).toBe("table");
    expect(kinds.find((kind) => kind.id === "procedure")?.role).toBe("routine");
    expect(kinds.find((kind) => kind.id === "function")?.role).toBe("routine");
    // No `index` kind: on SQL Server an index is an attribute of the table it is on -
    // sys.indexes is keyed by object_id and an index cannot exist without one - so it
    // belongs in describeObject's output rather than in a folder of its own.
    expect(kinds.find((kind) => kind.id === "index")).toBeUndefined();
    // TWO levels. Every engine in #789 before this one declared at most one.
    expect(capabilities.containerLevels).toEqual([
      { id: "catalog", label: "Database", labelPlural: "Databases" },
      { id: "schema", label: "Schema", labelPlural: "Schemas" },
    ]);
  });

  test("declares source on exactly the kinds that have a definition text", () => {
    const kinds = MSSQL_OBJECT_MODEL.objectKinds;
    const declared = kinds
      .filter((kind) => kind.hasSource === true)
      .map((kind) => [kind.id, kind.sourceLanguage] as const)
      .sort();

    // `sql` and NOT `tsql`. MEASURED in this epic: `tsql` is not one of the 89 language ids
    // the installed monaco-editor 0.57.0 bundle registers, and an unregistered id degrades
    // to plain text with no throw and nothing observable (#789).
    expect(declared).toEqual([
      ["function", "sql"],
      ["procedure", "sql"],
      ["trigger", "sql"],
      ["view", "sql"],
    ]);

    // The other direction, so a kind added later cannot quietly gain a Source tab. All three
    // are DOCUMENTED absences rather than gaps: only the types `P`, `RF`, `V`, `TR`, `FN`,
    // `IF`, `TF` and `R` have a SQL module at all, and `sys.synonyms.base_object_name` and
    // `sys.sequences` hold properties rather than text.
    expect(
      kinds
        .filter((kind) => kind.hasSource !== true)
        .map((kind) => kind.id)
        .sort(),
    ).toEqual(["sequence", "synonym", "table"]);
  });

  test("declares columns on exactly the kinds SQL Server answers columns for", () => {
    const kinds = MSSQL_OBJECT_MODEL.objectKinds;

    // `describeObject` answers columns for the two kinds this engine resolves as relations
    // and returns three empty arrays for every other, without a round trip
    // (`src/session.ts` describeObject, the `spec.role !== "relation"` arm). Measured on the
    // fixture server: of the types a person writes, only `U` and `V` have `sys.columns` rows.
    expect(
      kinds
        .filter((kind) => kind.hasColumns === true)
        .map((kind) => kind.id)
        .sort(),
    ).toEqual(["table", "view"]);

    // The other direction, so a kind added later cannot quietly gain a twisty. Each of these
    // ABSTAINS - no `hasColumns` field at all rather than `false` - which is what the fleet
    // census reads. A `false` here would be a declaration this engine never measured.
    for (const id of ["function", "procedure", "sequence", "synonym", "trigger"]) {
      expect(kinds.find((kind) => kind.id === id)?.hasColumns).toBeUndefined();
    }
    // A SEQUENCE having none is the contrast with PostgreSQL, where one answers three
    // columns: the same kind id, the opposite answer, which is why the declaration is the
    // provider's and not a rule written above it.
    expect(kinds.find((kind) => kind.id === "sequence")?.role).toBe("config");
  });

  test("the top level is databases, and a nested list reads the CALLER's catalog", async () => {
    const provider = await connectedForObjects();

    const databases = await provider.listContainers();
    expect(databases.map((container) => container.path)).toEqual([
      ["libredb_objects"],
      ["libredb_objects_two"],
      ["master"],
      ["model"],
      ["msdb"],
      ["tempdb"],
    ]);
    expect(databases.every((container) => container.level === 0)).toBe(true);
    expect(databases.find((container) => container.name === "libredb_objects")?.isSessionDefault).toBe(true);
    expect(databases.find((container) => container.name === "master")?.isSessionDefault).toBe(false);

    // The nested level, which no provider before this one had. `assertObjectSurface` only
    // ever calls `listContainers()` with no parent, so this is the only thing in the epic
    // that exercises a second container level at all.
    const schemas = await provider.listContainers(["libredb_objects_two"]);
    expect(schemas.map((container) => container.path)).toEqual([
      ["libredb_objects_two", "app"],
      ["libredb_objects_two", "dbo"],
      ["libredb_objects_two", "reporting"],
    ]);
    expect(schemas.every((container) => container.level === 1)).toBe(true);
    // Not the connected database, so no schema here is the session's: `SCHEMA_NAME()`
    // answers for the database the session is IN, and naming `dbo` under every catalog
    // would point first paint at a schema this session has nothing to do with.
    expect(schemas.every((container) => container.isSessionDefault === false)).toBe(true);

    // Two measured exclusions, and a statement is the only place a mocked recordset can
    // show them. `sys` and `INFORMATION_SCHEMA` can hold nothing a person wrote
    // (`CREATE TABLE sys.probe` answers Msg 2760), and the nine fixed-role schemas exist
    // to own permissions - `is_fixed_role` being the engine's own answer for which those
    // are. The EXISTS arm is what stops the second exclusion hiding anything: a user table
    // in `db_owner` is legal, measured, and brings its schema back into the list.
    expect(issued.at(-1)!.sql).toContain("s.name NOT IN ('sys', 'INFORMATION_SCHEMA')");
    expect(issued.at(-1)!.sql).toContain("p.is_fixed_role = 0");
    expect(issued.at(-1)!.sql).toContain("o.schema_id = s.schema_id AND o.is_ms_shipped = 0");

    // The pin: the CALLER's catalog is what was read, not the connected one. SQL Server
    // addresses another database with a three-part name and there is nothing to bind, so a
    // provider that dropped the segment would answer the connected database's schemas for
    // every catalog in the tree and look entirely healthy doing it.
    const schemaRead = issued.at(-1)!.sql;
    expect(schemaRead).toContain("[libredb_objects_two].sys.schemas");
    expect(schemaRead).not.toContain("[libredb_objects].sys.schemas");

    // Last, because the assertions above read the statement issued most recently. The
    // connected database is where `SCHEMA_NAME()` IS about the catalog being listed, and
    // first paint needs it: it walks to the session default at the DEEPEST declared level
    // and counts there (#789), so an engine marking only its outer level opens a database
    // and stops with no folder and no count.
    const ownSchemas = await provider.listContainers(["libredb_objects"]);
    expect(ownSchemas.find((container) => container.name === "dbo")?.isSessionDefault).toBe(true);
    expect(ownSchemas.find((container) => container.name === "app")?.isSessionDefault).toBe(false);

    await provider.disconnect();
  });

  test("nothing nests under a schema, and that is an answer rather than a refusal", async () => {
    const provider = await connectedForObjects();
    expect(await provider.listContainers(["libredb_objects", "app"])).toEqual([]);
    // The control for that empty answer: no statement was issued for it. "This level has
    // no children" is a true statement about SQL Server and needs no round trip, so the
    // connect probe is the only read.
    expect(issued).toHaveLength(1);
    await provider.disconnect();
  });

  test("the trigger count comes from sys.triggers, because sys.objects has no DDL trigger", async () => {
    const provider = await connectedForObjects();
    const counts = await provider.countObjects(["libredb_objects"]);

    expect(counts.trigger).toEqual({ count: 4 });
    const sql = issued.at(-1)!.sql;
    // Measured on the fixture: sys.objects holds 2 triggers and sys.triggers holds 4. A
    // count taken from sys.objects alone is short by exactly the two DDL triggers, and no
    // assertion on sys.objects can see it.
    expect(sql).toContain("sys.triggers");
    expect(sql).not.toContain("'TR'");
    expect(sql).not.toContain("'TA'");
    // The control for those two negatives: the type list IS in this statement, with the
    // eight spellings sys.objects does answer for.
    expect(sql).toContain("'U','V','P','PC','X','FN','IF','TF','FS','FT','AF','SN','SO'");
    // Both arms keep Microsoft's own objects out. Measured: msdb holds 476 shipped
    // procedures, 145 tables, 78 views and 38 triggers, so without these a database nobody
    // has written a line in reports hundreds of objects as if a person had.
    expect(sql).toContain("o.is_ms_shipped = 0");
    expect(sql).toContain("t.is_ms_shipped = 0");
    await provider.disconnect();
  });

  test("satisfies the shared object surface contract", async () => {
    const provider = await connectedForObjects();

    await assertObjectSurface(provider, {
      containers: FIXTURE_DATABASES.map((database) => [database.name]),
      kinds: { table: 6, view: 2, procedure: 2, function: 3, trigger: 4, synonym: 1, sequence: 1 },
      sampleObject: { path: ["libredb_objects", "app", "orders"], kind: "table" },
      // A name nothing in the fixture holds, under a source-bearing kind, so the helper can
      // drive the absence RAISE rather than take it on trust (#789 Phase 2).
      absentSource: { path: ["libredb_objects", "app", "no_such_view"], kind: "view" },
    });

    await provider.disconnect();
  });
});

/**
 * The rest of the object surface: the container derivation, the listings, the detail row
 * and the refusals. Kept out of the block above so `-t "object surface"` still runs
 * exactly the five conformance tests.
 */
describe("SQL Server object containers, listings and detail", () => {
  beforeEach(installObjectFixture);

  test("a container is a database OR a database and a schema, and the depth is DERIVED", async () => {
    const provider = await connectedForObjects();

    // Both depths answer, and this is the assertion standing ruling 5g asks task 11 to
    // write for the fleet. A helper comparing `container.length !== 1` - correct on every
    // single-level engine, and what the two reference providers hold - refuses the
    // schema-level read below outright; one comparing `!== 2` refuses the database-level
    // read `assertObjectSurface` itself performs. Only an engine with two container levels
    // can tell either mistake from the derivation.
    const wholeDatabase = await provider.countObjects(["libredb_objects"]);
    expect(wholeDatabase.table).toEqual({ count: 6 });
    const databaseRead = issued.at(-1)!;
    expect(databaseRead.sql).not.toContain("@schema");
    expect(databaseRead.inputs).toEqual({});

    // A different number from the same fixture, because the schema really is a filter and
    // not a decoration: app holds four of the six tables, `dbo` one and `reporting` one.
    const oneSchema = await provider.countObjects(["libredb_objects", "app"]);
    expect(oneSchema.table).toEqual({ count: 4 });
    const schemaRead = issued.at(-1)!;
    // Both arms are filtered, and each fragment names the arm it belongs to. A bare
    // `toContain("s.name = @schema")` is VACUOUS here and was caught by mutation M10: it is
    // a substring of the trigger arm's `ps.name = @schema`, so dropping the filter from the
    // object arm entirely left it passing.
    expect(schemaRead.sql).toContain(
      "o.type IN ('U','V','P','PC','X','FN','IF','TF','FS','FT','AF','SN','SO') AND s.name = @schema",
    );
    expect(schemaRead.sql).toContain("t.is_ms_shipped = 0 AND ps.name = @schema");
    expect(schemaRead.inputs).toEqual({ schema: "app" });

    await provider.disconnect();
  });

  test("refuses a container path that names no database or reaches below a schema", async () => {
    const provider = await connectedForObjects();

    // The message is built from the DECLARED level labels, so the check and the sentence
    // are the same array and cannot disagree.
    await expect(provider.countObjects([])).rejects.toThrow(
      /container path is \[database\] or \[database, schema\], received \[\]/,
    );
    await expect(provider.listObjects(["a", "b", "c"], "table")).rejects.toThrow(
      /\[database\] or \[database, schema\], received \["a","b","c"\]/,
    );

    await provider.disconnect();
  });

  test("refuses a path whose segment its declaration has no level for", async () => {
    const provider = await connectedForObjects();
    // Reachable without a bug in the provider: a copy of this file declaring only a schema
    // level passes the length check and then has no catalog segment to three-part name
    // with, and `[undefined].sys.objects` asks the server about a database nobody has.
    // Both container levels are checked, because each is read by a different caller.
    const real = { ...MSSQL_OBJECT_MODEL };
    useObjectModel({
      ...real,
      containerLevels: [{ id: "schema", label: "Schema", labelPlural: "Schemas" }],
    });
    await expect(provider.countObjects(["app"])).rejects.toThrow(
      "SQL Server declares no catalog level to read this path's segment from",
    );
    await expect(provider.listObjects(["app"], "table")).rejects.toThrow(/no catalog level/);
    await expect(provider.describeObject(["app", "orders"], "table")).rejects.toThrow(/no catalog level/);
    // `listContainers` is the one that does NOT raise, and that is the depth derivation
    // working: under a one-level declaration a schema is the last level, so nothing nests
    // under it and `[]` is the true answer rather than a refusal.
    expect(await provider.listContainers(["app"])).toEqual([]);
    await provider.disconnect();
  });

  test("seeds every declared kind at zero before a row overwrites it", async () => {
    const provider = await connectedForObjects();
    mockQueryFn = async (sql: string) => {
      issued.push({ sql, inputs: {} });
      return { recordset: [{ kind: "table", n: 2 }], rowsAffected: [1] };
    };

    const counts = await provider.countObjects(["libredb_objects", "app"]);
    expect(counts.table).toEqual({ count: 2 });
    // A declared kind the GROUP BY did not answer for holds none, which is a different
    // fact from a kind SQL Server does not have: the first draws a 0 badge, the second
    // draws no folder at all.
    expect(counts.view).toEqual({ count: 0 });
    expect(counts.trigger).toEqual({ count: 0 });
    expect(Object.keys(counts).sort()).toEqual([
      "function",
      "procedure",
      "sequence",
      "synonym",
      "table",
      "trigger",
      "view",
    ]);
    await provider.disconnect();
  });

  test("a refused count carries the server's own sentence against every kind", async () => {
    const provider = await connectedForObjects();
    const refusal = "The SELECT permission was denied on the object 'objects', database 'libredb_objects'";
    mockQueryFn = async () => {
      throw new Error(refusal);
    };

    const counts = await provider.countObjects(["libredb_objects", "app"]);
    // Never 0: "permission denied" and "this schema holds no tables" are different facts,
    // and this is the type that keeps them apart.
    expect(counts.table).toEqual({ unavailable: refusal });
    expect(counts.trigger).toEqual({ unavailable: refusal });
    await provider.disconnect();
  });

  test("a fault of OURS is raised, not dressed as the engine's refusal", async () => {
    const provider = await connectedForObjects();
    // `{ unavailable }` is rendered to a person verbatim as the reason a folder has no
    // number, so it must only ever carry a sentence SQL Server said. The catch therefore
    // covers the READ and not the mapping: here the driver answers a recordset that is not
    // iterable, the mapping throws, and that surfaces as a thrown error rather than as
    // "the engine refused" against all seven kinds.
    mockQueryFn = async () => ({ recordset: {}, rowsAffected: [0] });
    await expect(provider.countObjects(["libredb_objects", "app"])).rejects.toThrow(/is not iterable/);
    await provider.disconnect();
  });

  test("a catalog read the server refuses is raised, mapped", async () => {
    const provider = await connectedForObjects();
    mockQueryFn = async () => {
      throw Object.assign(new Error("The SELECT permission was denied on the object 'objects'."), {
        number: 229,
        class: 14,
      });
    };

    const failure = await provider.listObjects(["libredb_objects", "app"], "table").catch((error: unknown) => error);

    // The package's errors carry their kind and words; the statement is the session's, not the error's.
    expect(kindOf(failure)).toBe("permission");
    expect((failure as MssqlError).message).toContain("SELECT permission was denied");
    await provider.disconnect();
  });

  test("lists objects addressed [database, schema, name], with the engine's row count", async () => {
    const provider = await connectedForObjects();

    const tables = await provider.listObjects(["libredb_objects", "app"], "table");
    expect(tables).toEqual([
      { path: ["libredb_objects", "app", "customers"], name: "customers", kind: "table", rowCount: 0 },
      { path: ["libredb_objects", "app", "order_audit"], name: "order_audit", kind: "table", rowCount: 0 },
      {
        path: ["libredb_objects", "app", "order_audit_history"],
        name: "order_audit_history",
        kind: "table",
        rowCount: 0,
      },
      { path: ["libredb_objects", "app", "orders"], name: "orders", kind: "table", rowCount: 0 },
    ]);
    expect(issued.at(-1)!.inputs).toEqual({ schema: "app" });

    // A view holds no rows of its own, so the statement that answers for one selects no
    // count and the object carries no key at all rather than a fabricated 0.
    const views = await provider.listObjects(["libredb_objects", "app"], "view");
    expect(views).toEqual([
      { path: ["libredb_objects", "app", "order_summary"], name: "order_summary", kind: "view" },
      // The encrypted sibling. It LISTS exactly like the readable one: encryption is a fact
      // about the definition text, not about the object's existence, which is why the refusal
      // lives on the source part and not on the listing (#789).
      { path: ["libredb_objects", "app", "order_summary_secret"], name: "order_summary_secret", kind: "view" },
    ]);
    expect(Object.hasOwn(views[0], "rowCount")).toBe(false);

    // The whole database, which is the depth `assertObjectSurface` reads at: the same kind
    // spans every schema and each path still starts with the container.
    const everyTable = await provider.listObjects(["libredb_objects"], "table");
    expect(everyTable.map((object) => object.path)).toEqual([
      ["libredb_objects", "app", "customers"],
      ["libredb_objects", "app", "order_audit"],
      ["libredb_objects", "app", "order_audit_history"],
      ["libredb_objects", "app", "orders"],
      ["libredb_objects", "dbo", "audit_trail"],
      ["libredb_objects", "reporting", "daily"],
    ]);

    await provider.disconnect();
  });

  test("a row count that was not measured is ABSENT, never 0", async () => {
    const provider = await connectedForObjects();
    // Its own listing rather than a row added to the measured fixture above, because these
    // two shapes are not in it: the fixture mirrors what the live server answers, and it
    // answers a number for all five tables.
    //
    // NULL is ENGINE-REACHABLE: `SUM(p.rows)` over no matching partition row answers NULL
    // through the LEFT JOIN, and reporting that as 0 would claim a measurement nobody made.
    // The unparseable value is a DRIVER-shape guard instead - tedious returns this column as
    // a number here - and it is pinned because `rowCount` is typed `number`, so a NaN would
    // reach the wire as `null` with nothing to tell it from the absence above.
    //
    // Both arms are pinned by a MUTATION and not by the coverage number: measured on
    // bun 1.4.2, raw lcov reported `DA:...,9` for both `return undefined` lines while
    // replacing either one changed nothing in the suite. Standing ruling 5b says the line
    // gate cannot see a folded arm; here it reported hits for arms that never ran at all.
    mockQueryFn = async (sql: string, inputs: Record<string, unknown> = {}) => {
      issued.push({ sql, inputs });
      if (sql.toUpperCase().includes("SELECT 1 AS TEST")) return { recordset: [{ test: 1 }], rowsAffected: [1] };
      return {
        recordset: [
          { schema_name: "app", name: "counted", row_count: 12 },
          { schema_name: "app", name: "no_partition_row", row_count: null },
          { schema_name: "app", name: "unreadable", row_count: "not a number" },
        ],
        rowsAffected: [3],
      };
    };

    const tables = await provider.listObjects(["libredb_objects", "app"], "table");
    expect(tables.map((object) => object.rowCount)).toEqual([12, undefined, undefined]);
    expect(Object.hasOwn(tables[0], "rowCount")).toBe(true);
    expect(Object.hasOwn(tables[1], "rowCount")).toBe(false);
    expect(Object.hasOwn(tables[2], "rowCount")).toBe(false);
    await provider.disconnect();
  });

  test("three sys.objects types are one `function` kind", async () => {
    const provider = await connectedForObjects();
    await provider.listObjects(["libredb_objects", "app"], "function");
    // FN is a scalar function, IF an inline table-valued one and TF a multi-statement
    // table-valued one. A person wrote three functions, so they are one folder.
    expect(issued.at(-1)!.sql).toContain("o.type IN ('FN','IF','TF','FS','FT','AF')");
    await provider.disconnect();
  });

  test("a DML trigger hangs off its table and a DDL trigger hangs off the database", async () => {
    const provider = await connectedForObjects();

    const triggers = await provider.listObjects(["libredb_objects"], "trigger");
    // Mixed depth in ONE listing, which standing ruling 5f requires: the count counted
    // four and the folder shows four. A DATABASE-scoped DDL trigger has no schema and no
    // base object, so [database, name] is its whole address, while a DML trigger takes the
    // table segment its `attachedTo: "table"` declaration states.
    expect(triggers).toEqual([
      { path: ["libredb_objects", "app", "orders", "stamp_order"], name: "stamp_order", kind: "trigger" },
      { path: ["libredb_objects", "ddl_audit"], name: "ddl_audit", kind: "trigger" },
      { path: ["libredb_objects", "orders"], name: "orders", kind: "trigger" },
      {
        path: ["libredb_objects", "reporting", "daily", "stamp_order"],
        name: "stamp_order",
        kind: "trigger",
        // #789: only the state a reader acts on is published, in SQL Server's own word.
        // An enabled trigger is the ordinary case and says nothing, so it carries no
        // `status` key at all - asserted on the KEY below, because `toEqual` ignores a
        // property whose value is `undefined` and would pass `status: undefined`.
        status: "DISABLED",
      },
    ]);
    for (const enabled of triggers.slice(0, 3)) expect(Object.hasOwn(enabled, "status")).toBe(false);

    // One schema's folder holds only the triggers whose BASE OBJECT is in that schema, and
    // the two schemas each hold a `stamp_order`: measured, a trigger name is unique per
    // schema on SQL Server and a second `stamp_order` in one schema answers Msg 2714.
    const appTriggers = await provider.listObjects(["libredb_objects", "app"], "trigger");
    expect(appTriggers.map((object) => object.path)).toEqual([["libredb_objects", "app", "orders", "stamp_order"]]);
    await provider.disconnect();
  });

  test("orders a mixed-depth folder by SEGMENT, never by a serialised path", async () => {
    const provider = await connectedForObjects();
    // Four triggers whose order a `JSON.stringify` key gets wrong twice over, and both are
    // reachable on this engine rather than contrived. A DDL trigger is not in the schema
    // namespace, so one may be named `app` while a schema called `app` exists, and
    // `CREATE TRIGGER [a"b] ON DATABASE` is legal - both measured on SQL Server 2022 CU26.
    //
    //   - MIXED DEPTH: serialised, `["db","app","orders","trg"]` sorts BEFORE its own
    //     prefix `["db","app"]`, because `,` (0x2C) precedes `]` (0x5D).
    //   - ESCAPING: serialised, `a"b` becomes `a\"b`, so it sorts AFTER `a0b` on the
    //     backslash - the comparison is made on characters JSON invented.
    mockQueryFn = async (sql: string, inputs: Record<string, unknown> = {}) => {
      issued.push({ sql, inputs });
      if (sql.toUpperCase().includes("SELECT 1 AS TEST")) return { recordset: [{ test: 1 }], rowsAffected: [1] };
      return {
        recordset: [
          { name: "stamp_order", parent_schema: "app", parent_name: "orders", is_disabled: false },
          { name: "a0b", parent_schema: null, parent_name: null, is_disabled: false },
          { name: "app", parent_schema: null, parent_name: null, is_disabled: false },
          { name: 'a"b', parent_schema: null, parent_name: null, is_disabled: false },
        ],
        rowsAffected: [4],
      };
    };

    const triggers = await provider.listObjects(["libredb_objects"], "trigger");
    expect(triggers.map((object) => object.path)).toEqual([
      ["libredb_objects", 'a"b'],
      ["libredb_objects", "a0b"],
      ["libredb_objects", "app"],
      ["libredb_objects", "app", "orders", "stamp_order"],
    ]);
    await provider.disconnect();
  });

  test("a kind id that names a prototype property is refused, not resolved off it", async () => {
    const provider = await connectedForObjects();
    // A kind id is an OPEN string, and the vocabulary is a plain object: `TYPES["toString"]`
    // answers a FUNCTION off the prototype chain rather than undefined, so a bare index
    // would carry it into the statement builder as a kind this engine has. The lookup is
    // `Object.hasOwn`, and the refusal below is what says so.
    const real = { ...MSSQL_OBJECT_MODEL };
    useObjectModel({
      ...real,
      objectKinds: [...(real.objectKinds ?? []), { id: "toString", role: "config", label: "T", labelPlural: "Ts" }],
    });
    await expect(provider.listObjects(["libredb_objects", "app"], "toString")).rejects.toThrow(
      'SQL Server declares the kind "toString" but has no statement that lists it',
    );
    await provider.disconnect();
  });

  test("the type vocabulary is the ENGINE's documented set, not the fixture's", async () => {
    const provider = await connectedForObjects();
    await provider.countObjects(["libredb_objects"]);
    const sql = issued.at(-1)!.sql;

    // Standing ruling 5a (#789). A `SELECT DISTINCT type FROM sys.objects` over this
    // repo's fixture server answers eighteen spellings and NONE of the CLR ones, because no
    // assembly is registered there - so a vocabulary taken from what happened to be present
    // would drop a CLR stored procedure out of the count and the listing both, invisible in
    // the tree. These five are in the statement because Microsoft documents them, not
    // because anything measured here holds one.
    for (const clr of ["'PC'", "'X'", "'FS'", "'FT'", "'AF'"]) {
      expect(sql).toContain(clr);
    }
    // And the engine spellings that are deliberately NOT a declared kind: a table TYPE
    // (measured: its sys.objects row is `is_ms_shipped = 1`), a rule, a plan guide and a
    // replication filter procedure. Each is recorded as a known gap in the provider doc
    // rather than folded into a kind it is not.
    for (const excluded of ["'TT'", "'R'", "'PG'", "'RF'"]) {
      expect(sql).not.toContain(excluded);
    }
    await provider.disconnect();
  });

  test("refuses a kind SQL Server does not declare, and one it cannot list", async () => {
    const provider = await connectedForObjects();
    await expect(provider.listObjects(["libredb_objects", "app"], "package")).rejects.toThrow(
      'SQL Server declares no object kind "package"',
    );

    // The DECLARATION is checked first, before the container is resolved, which is the
    // order the pattern requires and the order `describeObjects` already used. This method
    // resolved the container first, so the same bad call was refused by two different
    // sentences depending on which method a caller reached (#789 bulk-read review, Minor 9).
    await expect(provider.listObjects(["bad", "path", "shape"], "package")).rejects.toThrow(
      'SQL Server declares no object kind "package"',
    );

    // Two questions, asked in order, and only the DECLARATION answers the first. Deciding
    // "is this kind declared" from whether a listing statement exists would report
    // "declares no object kind" about a kind `objectKinds` does declare.
    const real = { ...MSSQL_OBJECT_MODEL };
    useObjectModel({
      ...real,
      objectKinds: [...(real.objectKinds ?? []), { id: "assembly", role: "config", label: "A", labelPlural: "As" }],
    });
    await expect(provider.listObjects(["libredb_objects", "app"], "assembly")).rejects.toThrow(
      'SQL Server declares the kind "assembly" but has no statement that lists it',
    );
    await provider.disconnect();
  });

  test("describeObject binds the LAST path segment, never path[1]", async () => {
    const provider = await connectedForObjects();

    const detail = await provider.describeObject(["libredb_objects", "app", "orders"], "table");
    expect(detail.path).toEqual(["libredb_objects", "app", "orders"]);
    expect(detail.columns.map((column) => column.name)).toEqual(["id", "customer_id", "total", "note"]);
    expect(detail.columns[0]).toEqual({
      name: "id",
      type: "int",
      declaredType: "int",
      nullable: false,
      isPrimary: true,
      defaultValue: undefined,
    });
    // `type` stays the bare word `sys.types.name` gives, and the declaration carries the length, the precision and the
    // scale: a migration written from the bare word re-created `nvarchar(200)` as `nvarchar`, which is one character.
    expect(detail.columns.map((column) => [column.name, column.type, column.declaredType])).toEqual([
      ["id", "int", "int"],
      ["customer_id", "int", "int"],
      ["total", "decimal", "decimal(12,2)"],
      ["note", "nvarchar", "nvarchar(200)"],
    ]);
    expect(reads0Selects(issued[1].sql)).toEqual(["c.max_length", "c.precision", "c.scale"]);
    expect(detail.columns[2].defaultValue).toBe("((0))");
    expect(detail.columns[3].isPrimary).toBe(false);
    expect(detail.indexes).toEqual([{ name: "app_orders_total_ix", columns: ["total"], unique: false }]);
    expect(detail.foreignKeys).toEqual([
      { columnName: "customer_id", referencedTable: "customers", referencedColumn: "id" },
    ]);

    // The pin standing ruling 5g asks task 11 to write for the fleet. On a one-level engine
    // `path[1]` IS the object's own name, so neither PostgreSQL's suite nor Oracle's can
    // tell the positional form from the derived one; here `path[1]` is the SCHEMA, and a
    // provider binding it as the object name reads a table called `app`, finds nothing, and
    // reports an object that exists as missing. All four reads bind the same pair.
    const reads = issued.slice(1);
    expect(reads).toHaveLength(4);
    // Declaration order comes from the statement, so this is where it is pinned: nothing
    // in TypeScript re-sorts a column list, and a grid showing `note` before `id` is wrong
    // in a way no count can catch.
    expect(reads[0].sql).toContain("ORDER BY c.column_id");
    for (const read of reads) {
      expect(read.inputs).toEqual({ schema: "app", name: "orders" });
      expect(read.sql).toContain("[libredb_objects].sys.");
    }
    await provider.disconnect();
  });

  test("a foreign key into another schema is QUALIFIED, and one inside it is not", async () => {
    const provider = await connectedForObjects();

    // Two reads of one rule, from both sides of a schema boundary. `ForeignKeySchema`
    // carries one string through Phase 1, so this spelling is what has to carry the
    // schema, and a bare name for the crossing case addresses a table in the WRONG schema
    // - which is exactly what the flat schema query's `OBJECT_NAME()` answers for it.
    const inside = await provider.describeObject(["libredb_objects", "app", "orders"], "table");
    expect(inside.foreignKeys).toEqual([
      { columnName: "customer_id", referencedTable: "customers", referencedColumn: "id" },
    ]);

    const crossing = await provider.describeObject(["libredb_objects", "reporting", "daily"], "table");
    expect(crossing.foreignKeys).toEqual([
      { columnName: "customer_id", referencedTable: "app.customers", referencedColumn: "id" },
    ]);
    // Reaching the BIND a second time, on a different schema. Standing ruling 5g's third
    // spelling - a positional `path[0]` for the schema - survived two providers partly
    // because the tests written for it stopped at the refusal path and never looked at what
    // was bound. Here the catalog, the schema and the name are three different strings.
    expect(issued.at(-1)!.inputs).toEqual({ schema: "reporting", name: "daily" });
    await provider.disconnect();
  });

  test("a VIEW answers columns a reader can be shown, which is what its declaration promises", async () => {
    const provider = await connectedForObjects();

    // The declared-with-columns kind that is NOT the conformance sample, at the full
    // two-level path this engine produces, so the assertion reaches a bound value rather
    // than the shape refusal (standing ruling 5g). A view is where the declaration could
    // most easily be wrong: SQL Server has no materialized view, an indexed view is this
    // same `V`, and the twisty it draws opens on these rows.
    const detail = await provider.describeObject(["libredb_objects", "app", "order_summary"], "view");

    expect(detail.columns.length).toBeGreaterThan(0);
    for (const column of detail.columns) {
      expect(typeof column.name).toBe("string");
      expect(column.name.trim()).not.toBe("");
      expect(typeof column.type).toBe("string");
      expect(column.type.trim()).not.toBe("");
    }
    // Measured on the fixture server, and the whole answer rather than a count: a view's
    // `sys.columns` rows are the projected columns, in `column_id` order, with no default
    // and - since `app.order_summary` carries no index at all - no primary key mark.
    expect(detail.columns).toEqual([
      { name: "id", type: "int", nullable: false, isPrimary: false, defaultValue: undefined },
      { name: "total", type: "decimal", nullable: true, isPrimary: false, defaultValue: undefined },
      { name: "customer_name", type: "nvarchar", nullable: true, isPrimary: false, defaultValue: undefined },
    ]);
    expect(detail.indexes).toEqual([]);
    expect(detail.foreignKeys).toEqual([]);
    await provider.disconnect();
  });

  test("a kind that declares no columns answers columns: [] for an object that exists", async () => {
    const provider = await connectedForObjects();

    // The negative half of the declaration, at an object `listObjects` really produces, so
    // the empty list is this kind's answer rather than a miss. The tree draws no twisty on
    // it, so a column answered here would reach no reader at all.
    const detail = await provider.describeObject(["libredb_objects", "app", "order_number_seq"], "sequence");

    expect(detail.columns).toEqual([]);
    await provider.disconnect();
  });

  test("a non-relation kind answers three empty arrays without a round trip", async () => {
    const provider = await connectedForObjects();

    for (const [path, kind] of [
      [["libredb_objects", "app", "touch_order"], "procedure"],
      [["libredb_objects", "app", "order_total"], "function"],
      [["libredb_objects", "app", "customer_alias"], "synonym"],
      [["libredb_objects", "app", "order_number_seq"], "sequence"],
      [["libredb_objects", "app", "orders", "stamp_order"], "trigger"],
      [["libredb_objects", "ddl_audit"], "trigger"],
    ] as const) {
      expect(await provider.describeObject(path, kind)).toEqual({
        path: [...path],
        columns: [],
        indexes: [],
        foreignKeys: [],
      });
    }
    // The control for those six: not one catalog read was issued, so the empty arrays are
    // a true fact about those kinds rather than four reads that happened to answer nothing.
    expect(issued).toHaveLength(1);
    await provider.disconnect();
  });

  test("a trigger sharing a name with a table gets the trigger's answer", async () => {
    const provider = await connectedForObjects();
    // Measured on SQL Server 2022: `CREATE TRIGGER orders ON DATABASE` succeeds while the
    // table app.orders exists, because a DDL trigger is not in the schema namespace -
    // where `CREATE PROCEDURE app.orders` answers Msg 2714. So the kind is what decides,
    // and a detail read keyed on the name alone would hand this trigger a table's columns.
    expect(await provider.describeObject(["libredb_objects", "orders"], "trigger")).toEqual({
      path: ["libredb_objects", "orders"],
      columns: [],
      indexes: [],
      foreignKeys: [],
    });
    await provider.disconnect();
  });

  test("refuses a path whose shape is not one this engine produces", async () => {
    const provider = await connectedForObjects();

    // Derived from the declaration, never counted: the container segments come from
    // `containerLevels` and the extra one from `attachedTo`, so the accepted shapes are
    // exactly the ones `listObjects` answers with.
    await expect(provider.describeObject(["libredb_objects", "orders"], "table")).rejects.toThrow(
      /"table" path is \[database, schema, name\], received \["libredb_objects","orders"\]/,
    );
    await expect(provider.describeObject(["libredb_objects", "app", "orders", "x"], "table")).rejects.toThrow(
      /"table" path is \[database, schema, name\]/,
    );
    await expect(provider.describeObject(["libredb_objects", "app", "stamp_order"], "trigger")).rejects.toThrow(
      /"trigger" path is \[database, schema, table, name\] or \[database, name\]/,
    );
    await expect(provider.describeObject(["x"], "trigger")).rejects.toThrow(/"trigger" path is/);
    await expect(provider.describeObject(["libredb_objects", "app", "orders"], "package")).rejects.toThrow(
      'SQL Server declares no object kind "package"',
    );
    await provider.disconnect();
  });

  test("the attached-kind shapes are read from the DECLARATION, not from a position", async () => {
    const provider = await connectedForObjects();
    const real = { ...MSSQL_OBJECT_MODEL };

    // Levels DECLARED IN THE OTHER ORDER. Filtering for the level whose id is `catalog` and
    // taking the first level by position are the same thing on every engine that declares a
    // catalog first, which is every engine that has one - so this swap is the only way to
    // tell them apart, and standing ruling 5g's closing line asks for exactly this rather
    // than a named survivor. The refusal spells the catalog level's own label either way;
    // under the swap a positional read would spell `[schema, name]`.
    useObjectModel({
      ...real,
      containerLevels: [
        { id: "schema", label: "Schema", labelPlural: "Schemas" },
        { id: "catalog", label: "Database", labelPlural: "Databases" },
      ],
    });
    await expect(provider.describeObject(["only-one"], "trigger")).rejects.toThrow(
      '"trigger" path is [schema, database, table, name] or [database, name], received ["only-one"]',
    );

    // And with no catalog level at all the second shape is GONE rather than empty: an empty
    // filter spreads to nothing, so `["name"]` would accept a container-less single segment
    // for an attached kind and answer a detail for it.
    useObjectModel({
      ...real,
      containerLevels: [{ id: "schema", label: "Schema", labelPlural: "Schemas" }],
    });
    await expect(provider.describeObject(["stamp_order"], "trigger")).rejects.toThrow(
      '"trigger" path is [schema, table, name], received ["stamp_order"]',
    );
    await provider.disconnect();
  });

  test("a relation with no column at all is a failed read, not an empty detail", async () => {
    const provider = await connectedForObjects();
    // A table and a view each hold at least one column on SQL Server - `CREATE TABLE t ()`
    // is a syntax error - so zero column rows means the object is not there. Answering
    // `{ columns: [] }` would render a table that was dropped as a table with no columns.
    await expect(provider.describeObject(["libredb_objects", "app", "gone"], "table")).rejects.toThrow(
      /No column row for libredb_objects\.app\.gone/,
    );
    await provider.disconnect();
  });

  test("the database list is the connected database alone on Azure SQL Database", async () => {
    const provider = await connectedForObjects();
    await provider.listContainers();
    const sql = issued.at(-1)!.sql;
    // Azure SQL Database cannot run a cross-database query at all, so every other catalog
    // would draw a container whose schemas can never be read. Listing exactly the connected
    // database is the engine's fact; answering an empty list would be a lie about the
    // database the caller is connected to. EngineEdition 5 IS Azure SQL Database, and the
    // arm lives in the statement rather than in TypeScript so one read serves both.
    expect(sql).toContain("SERVERPROPERTY('EngineEdition') <> 5 OR d.database_id = DB_ID()");
    // And a database this login cannot open is not listed: it would draw a container that
    // opens onto an error. Measured on the fixture, HAS_DBACCESS answers 0 for an OFFLINE
    // database while sys.databases still holds its row.
    expect(sql).toContain("HAS_DBACCESS(d.name) = 1");
    await provider.disconnect();
  });
});

/**
 * The fifth provider method (#789): every object of one kind in one container described in
 * FIVE round trips rather than four per object.
 *
 * This mock dispatches on the statement the provider built, which standing ruling 5b names
 * as a blind spot: a rewrite it cannot see stays green here. So the decisions a rewrite
 * would silently undo are pinned by statement TEXT below - the target set comes from
 * `sys.objects` with the same `is_ms_shipped = 0` predicate the listing uses, the cut is
 * `TOP (@limit)` with an `ORDER BY`, and nothing here caps a column - and all of them are
 * measured live in the task report.
 */
// ---------------------------------------------------------------------------
// The object source read (#789 Phase 2)
// ---------------------------------------------------------------------------

/** Whitespace-squashed, so a statement can be pinned WHOLE without pinning its indentation. */
function squashSql(sql: string): string {
  return sql.trim().replace(/\s+/g, " ");
}

/**
 * The whole source statement per kind, spelled out rather than assembled from tokens.
 *
 * Recipe rule 6 (#789), which Task 8 measured and this suite inherits: a whole-statement pin
 * is NECESSARY AND NOT SUFFICIENT, because a wrong reply COLUMN reads as `undefined`, the
 * provider correctly turns that into a REFUSAL, and a refusal passes the conformance walk,
 * the count assertions and the length assertions. So the statements are pinned here AND the
 * text of every readable kind is pinned below, with the population taken from the
 * DECLARATION rather than from a number typed into a test.
 *
 * Three things in each statement are load-bearing and none of them is in a WHERE clause, which
 * is the half Task 6 measured a token pin cannot see:
 *
 *  - `sys.syscomments` and NOT `OBJECTPROPERTY`. MEASURED on SQL Server 2022 RTM-CU26:
 *    `OBJECTPROPERTY` resolves its object id in the CONNECTED database whatever database a
 *    three-part name addresses, so it answered `0` - "no VIEW DEFINITION" - for a view that is
 *    encrypted in another catalog, because that id belongs to a default constraint here.
 *  - `LEFT JOIN sys.sql_modules` and not an inner join. An inner join answers NO ROW for a
 *    module-less object, which is indistinguishable from the object not existing, and absence
 *    RAISES while module-lessness is a refusal.
 *  - `o.type IN (...)`. The kind the caller asked under is what decides, so a `view` asked for
 *    at a table's name is an absence rather than a table's definition.
 */
const EXPECTED_SOURCE_SQL: Record<string, string> = {
  view:
    "SELECT sm.definition AS definition, " +
    "CASE WHEN sm.object_id IS NULL THEN 0 ELSE 1 END AS has_module, " +
    "(SELECT MAX(CONVERT(INT, c.encrypted)) FROM [libredb_objects].sys.syscomments c WHERE c.id = o.object_id) AS is_encrypted " +
    "FROM [libredb_objects].sys.objects o " +
    "JOIN [libredb_objects].sys.schemas s ON s.schema_id = o.schema_id " +
    "LEFT JOIN [libredb_objects].sys.sql_modules sm ON sm.object_id = o.object_id " +
    "WHERE o.is_ms_shipped = 0 AND o.type IN ('V') AND s.name = @schema AND o.name = @name",
  procedure:
    "SELECT sm.definition AS definition, " +
    "CASE WHEN sm.object_id IS NULL THEN 0 ELSE 1 END AS has_module, " +
    "(SELECT MAX(CONVERT(INT, c.encrypted)) FROM [libredb_objects].sys.syscomments c WHERE c.id = o.object_id) AS is_encrypted " +
    "FROM [libredb_objects].sys.objects o " +
    "JOIN [libredb_objects].sys.schemas s ON s.schema_id = o.schema_id " +
    "LEFT JOIN [libredb_objects].sys.sql_modules sm ON sm.object_id = o.object_id " +
    "WHERE o.is_ms_shipped = 0 AND o.type IN ('P','PC','X') AND s.name = @schema AND o.name = @name",
  function:
    "SELECT sm.definition AS definition, " +
    "CASE WHEN sm.object_id IS NULL THEN 0 ELSE 1 END AS has_module, " +
    "(SELECT MAX(CONVERT(INT, c.encrypted)) FROM [libredb_objects].sys.syscomments c WHERE c.id = o.object_id) AS is_encrypted " +
    "FROM [libredb_objects].sys.objects o " +
    "JOIN [libredb_objects].sys.schemas s ON s.schema_id = o.schema_id " +
    "LEFT JOIN [libredb_objects].sys.sql_modules sm ON sm.object_id = o.object_id " +
    "WHERE o.is_ms_shipped = 0 AND o.type IN ('FN','IF','TF','FS','FT','AF') AND s.name = @schema AND o.name = @name",
  trigger:
    "SELECT sm.definition AS definition, " +
    "CASE WHEN sm.object_id IS NULL THEN 0 ELSE 1 END AS has_module, " +
    "(SELECT MAX(CONVERT(INT, c.encrypted)) FROM [libredb_objects].sys.syscomments c WHERE c.id = t.object_id) AS is_encrypted " +
    "FROM [libredb_objects].sys.triggers t " +
    "LEFT JOIN [libredb_objects].sys.objects po ON po.object_id = t.parent_id " +
    "LEFT JOIN [libredb_objects].sys.schemas ps ON ps.schema_id = po.schema_id " +
    "LEFT JOIN [libredb_objects].sys.sql_modules sm ON sm.object_id = t.object_id " +
    "WHERE t.is_ms_shipped = 0 AND t.name = @name AND ps.name = @schema",
};

/** The catalog-scoped trigger form, which a DDL trigger is the only object to reach. */
const EXPECTED_DDL_TRIGGER_SOURCE_SQL = EXPECTED_SOURCE_SQL.trigger.replace("ps.name = @schema", "ps.name IS NULL");

/**
 * One object per source-bearing kind, with the bytes its definition really begins with.
 *
 * The POPULATION is asserted against the declaration below rather than trusted, because a
 * kind that quietly became a refusal passes every count, every length and the whole-statement
 * pin. Each `contains` is a line the fixture file wrote and SQL Server stored verbatim.
 */
const SOURCE_READ_PER_KIND: Record<string, { path: string[]; contains: string; length: number }> = {
  view: {
    path: ["libredb_objects", "app", "order_summary"],
    contains: "CREATE VIEW app.order_summary AS",
    length: 155,
  },
  procedure: {
    path: ["libredb_objects", "app", "touch_order"],
    contains: "UPDATE app.orders SET note = 'touched' WHERE id = @order_id;",
    length: 114,
  },
  function: {
    path: ["libredb_objects", "app", "order_total"],
    contains: "RETURN ISNULL(@total, 0);",
    length: 235,
  },
  trigger: {
    path: ["libredb_objects", "app", "orders", "stamp_order"],
    contains: "CREATE TRIGGER app.stamp_order ON app.orders AFTER INSERT AS",
    length: 207,
  },
};

describe("SQL Server object source", () => {
  beforeEach(installObjectFixture);

  test("reads the definition of app.order_summary and says what the text is", async () => {
    const provider = await connectedForObjects();

    const document = await provider.readObjectSource!(["libredb_objects", "app", "order_summary"], "view");
    expect(document.path).toEqual(["libredb_objects", "app", "order_summary"]);
    expect(document.kind).toBe("view");
    expect(document.parts).toHaveLength(1);
    const [part] = document.parts;
    expect(isSourcePartUnavailable(part)).toBe(false);
    if (isSourcePartUnavailable(part)) throw new Error("narrowing");
    expect(part.id).toBe("definition");
    expect(part.label).toBe("Definition");
    expect(part.text).toContain("CREATE VIEW app.order_summary AS");
    expect(part.language).toBe("sql");
    // COMPLETE and STORED, both measured rather than cited. `sys.sql_modules.definition` is a
    // statement that runs as given, and it is the AUTHOR'S bytes: the leading newline of the
    // fixture's batch is in it, and `app.order_total`'s text below starts with the comment
    // line that preceded its CREATE.
    expect(part.form).toBe("complete");
    expect(part.origin).toBe("stored");
    expect(part.truncated).toBeUndefined();
    expect(part.text.startsWith("\nCREATE VIEW")).toBe(true);
    // The bytes and not a substring: this length is the fixture's evidence under standing
    // ruling 5i, and an abridged text would still contain every substring above.
    expect(part.text).toHaveLength(155);

    expect(squashSql(issued.at(-1)!.sql)).toBe(EXPECTED_SOURCE_SQL.view);
    expect(issued.at(-1)!.inputs).toEqual({ schema: "app", name: "order_summary" });
    await provider.disconnect();
  });

  test("reads the text of EVERY source-bearing kind, with the population from the DECLARATION", async () => {
    const provider = await connectedForObjects();
    const declared = (MSSQL_OBJECT_MODEL.objectKinds ?? [])
      .filter((kind) => kind.hasSource === true)
      .map((kind) => kind.id)
      .sort();
    // Recipe rule 6: the population is the DECLARATION's, so a kind that gains `hasSource`
    // later cannot be certified by a table nobody extended. This throws by name when the two
    // sets differ rather than silently reading the intersection.
    expect(Object.keys(SOURCE_READ_PER_KIND).sort()).toEqual(declared);
    expect(declared.length).toBeGreaterThan(0);

    let read = 0;
    for (const kindId of declared) {
      const expectation = SOURCE_READ_PER_KIND[kindId];
      const document = await provider.readObjectSource!(expectation.path, kindId);
      const [part] = document.parts;
      if (isSourcePartUnavailable(part)) {
        throw new Error(`the ${kindId} read answered a refusal: ${part.unavailable}`);
      }
      expect(part.text).toContain(expectation.contains);
      expect(part.text).toHaveLength(expectation.length);
      expect(part.form).toBe("complete");
      expect(part.origin).toBe("stored");
      expect(squashSql(issued.at(-1)!.sql)).toBe(EXPECTED_SOURCE_SQL[kindId]);
      read += 1;
    }
    // The zero-iteration case certified nothing, so it is refused by name.
    if (read === 0) throw new Error("no source-bearing kind was read, so every assertion above is vacuous");
    expect(read).toBe(declared.length);
    await provider.disconnect();
  });

  test("a DDL trigger is read at [database, name], through the catalog-scoped form", async () => {
    const provider = await connectedForObjects();

    const document = await provider.readObjectSource!(["libredb_objects", "ddl_audit"], "trigger");
    const [part] = document.parts;
    if (isSourcePartUnavailable(part)) throw new Error("a DDL trigger's definition is readable");
    expect(part.text).toContain("CREATE TRIGGER ddl_audit ON DATABASE FOR CREATE_TABLE AS");
    // The schema is NOT bound, because a database-scoped trigger has none: `parent_class = 0`
    // and `parent_id = 0`, measured, so `ps.name` is NULL and there is nothing to compare.
    expect(issued.at(-1)!.inputs).toEqual({ name: "ddl_audit" });
    expect(squashSql(issued.at(-1)!.sql)).toBe(EXPECTED_DDL_TRIGGER_SOURCE_SQL);
    await provider.disconnect();
  });

  test("an ENCRYPTED module refuses per OBJECT, beside a readable sibling of the same kind", async () => {
    const provider = await connectedForObjects();

    // The kind travels WITH its path rather than being recovered from a segment. The array is
    // a local literal, so a positional read of it is safe, and this file is the fleet's pin for
    // standing ruling 5g (#789): a positional path read spelled here is the one the other
    // twelve provider suites would copy.
    for (const [path, kind] of [
      [["libredb_objects", "app", "order_summary_secret"], "view"],
      [["libredb_objects", "app", "touch_order_secret"], "procedure"],
    ] as const) {
      const document = await provider.readObjectSource!(path, kind);
      const [part] = document.parts;
      if (!isSourcePartUnavailable(part)) throw new Error(`${path.at(-1)} is encrypted and must refuse`);
      // NO `text` KEY AT ALL, and this is not belt and braces: a part carrying BOTH keys
      // COMPILES, because TypeScript's excess-property check on a union admits any property
      // declared on ANY member, and `isSourcePartUnavailable` then narrows it to the refusal
      // while the definition rides along underneath. MEASURED here: without this line a
      // refusal arm that also carried a text passed the whole suite at 172 pass 0 fail,
      // which is the fourth place in #789 the same shape has been found.
      expect(Object.hasOwn(part, "text")).toBe(false);
      expect(part.id).toBe("definition");
      expect(part.label).toBe("Definition");
      expect(part.unavailable).toBe(
        "This module was created WITH ENCRYPTION: sys.sql_modules.definition is NULL for every " +
          "caller and SQL Server keeps no readable text for it.",
      );
    }

    // The sibling, in the SAME schema and the SAME kind, still reads. That is the whole
    // argument for a per-OBJECT field rather than a per-kind declaration.
    const sibling = await provider.readObjectSource!(["libredb_objects", "app", "order_summary"], "view");
    expect(isSourcePartUnavailable(sibling.parts[0])).toBe(false);
    await provider.disconnect();
  });

  test("a caller without VIEW DEFINITION is told THAT, and never that the module is encrypted", async () => {
    const provider = await connectedForObjects();
    // What `src_probe` sees, measured on SQL Server 2022 RTM-CU26: a ROW, a NULL definition
    // and NO `sys.syscomments` row, so the encryption flag is NULL rather than 0 or 1. The
    // control that makes this the VIEW DEFINITION boundary and not something else: with that
    // permission granted on two of four objects, the SAME principal's read answered a text for
    // one, `is_encrypted = 1` for the encrypted one, and NULL for the two it still lacked.
    mockQueryFn = async (sql: string, inputs: Record<string, unknown> = {}) => {
      issued.push({ sql, inputs });
      if (sql.toUpperCase().includes("SELECT 1 AS TEST")) return { recordset: [{ test: 1 }], rowsAffected: [1] };
      return { recordset: [{ definition: null, has_module: 1, is_encrypted: null }], rowsAffected: [1] };
    };

    const document = await provider.readObjectSource!(["libredb_objects", "app", "touch_order"], "procedure");
    const [part] = document.parts;
    if (!isSourcePartUnavailable(part)) throw new Error("a denied read is a refusal");
    expect(Object.hasOwn(part, "text")).toBe(false);
    expect(part.unavailable).toBe(
      "SQL Server answered a module row with no definition text and publishes no encryption " +
        "flag for this object, which is what a caller without VIEW DEFINITION on it is shown.",
    );
    await provider.disconnect();
  });

  test("an object with no SQL module at all is its own refusal, not a denial", async () => {
    const provider = await connectedForObjects();
    // A CLR or extended module: `PC`, `X`, `FS`, `FT`, `AF` and `TA` have no `sys.sql_modules`
    // row at all. NOT REACHABLE on the seeded fixture, and that is disclosed rather than
    // arranged: registering a CLR assembly needs a compiled DLL and `sp_configure 'clr
    // enabled'`, which `tests/fixtures/docker/mssql-init/01-object-fixture.sql` does not ship. The row shape
    // is the one the LEFT JOIN produces for a `sys.objects` row with no module beside it,
    // which the fixture DOES produce for its tables, synonym and sequence (measured:
    // `has_module = 0`, `is_encrypted` NULL).
    mockQueryFn = async (sql: string, inputs: Record<string, unknown> = {}) => {
      issued.push({ sql, inputs });
      if (sql.toUpperCase().includes("SELECT 1 AS TEST")) return { recordset: [{ test: 1 }], rowsAffected: [1] };
      return { recordset: [{ definition: null, has_module: 0, is_encrypted: null }], rowsAffected: [1] };
    };

    const document = await provider.readObjectSource!(["libredb_objects", "app", "clr_proc"], "procedure");
    const [part] = document.parts;
    if (!isSourcePartUnavailable(part)) throw new Error("a module-less object is a refusal");
    expect(Object.hasOwn(part, "text")).toBe(false);
    expect(part.unavailable).toBe(
      "SQL Server holds no SQL module for this object: sys.sql_modules has no row for it, " +
        "which is what a CLR or an extended module answers.",
    );
    await provider.disconnect();
  });

  test("an EMPTY definition is a refusal, because an empty definition is not a definition", async () => {
    const provider = await connectedForObjects();
    // Not engine-reachable on this fixture and disclosed as such: every module SQL Server
    // stored here begins with a newline and a CREATE. The guarantee is the design's second
    // one and it is what stops an empty editor being drawn over a read that "succeeded".
    mockQueryFn = async (sql: string, inputs: Record<string, unknown> = {}) => {
      issued.push({ sql, inputs });
      if (sql.toUpperCase().includes("SELECT 1 AS TEST")) return { recordset: [{ test: 1 }], rowsAffected: [1] };
      return { recordset: [{ definition: "   \n\t ", has_module: 1, is_encrypted: 0 }], rowsAffected: [1] };
    };

    const document = await provider.readObjectSource!(["libredb_objects", "app", "order_summary"], "view");
    const [part] = document.parts;
    if (!isSourcePartUnavailable(part)) throw new Error("a blank definition is a refusal");
    expect(Object.hasOwn(part, "text")).toBe(false);
    expect(part.unavailable).toBe(
      "SQL Server answered an empty module text for this object, which is not a definition.",
    );
    await provider.disconnect();
  });

  test("an object the read cannot find RAISES, naming its last segment", async () => {
    const provider = await connectedForObjects();

    expect(
      kindOf(await rejectionOf(provider.readObjectSource!(["libredb_objects", "app", "no_such_view"], "view"))),
    ).toBe("query");
    await expect(provider.readObjectSource!(["libredb_objects", "app", "no_such_view"], "view")).rejects.toThrow(
      /no_such_view/,
    );
    // The KIND is part of the address: `orders` is a table in `app` and the view read must
    // not answer its definition. Measured on the server: the same statement with
    // `o.type IN ('V')` returns zero rows for it.
    await expect(provider.readObjectSource!(["libredb_objects", "app", "orders"], "view")).rejects.toThrow(/orders/);
    await provider.disconnect();
  });

  test("a kind that declares no source refuses by name, and never answers an empty document", async () => {
    const provider = await connectedForObjects();

    for (const kind of ["table", "synonym", "sequence"]) {
      await expect(provider.readObjectSource!(["libredb_objects", "app", "customers"], kind)).rejects.toThrow(
        `SQL Server publishes no definition text for the kind "${kind}"`,
      );
    }
    await expect(provider.readObjectSource!(["libredb_objects", "app", "customers"], "nonesuch")).rejects.toThrow(
      'SQL Server declares no object kind "nonesuch"',
    );
    await provider.disconnect();
  });

  test("a declaration that promises source and cannot deliver it refuses BY NAME", async () => {
    const provider = await connectedForObjects();
    const real = { ...MSSQL_OBJECT_MODEL };

    // Both throws are reachable through the DECLARATION and not only through a bug in this
    // file, which is why they are branches rather than dead guards: `objectKinds` is what a
    // future edit changes, and a kind can gain `hasSource` in one edit and its language or its
    // statement in another.
    const noLanguage = useObjectModel({
      ...real,
      objectKinds: [{ id: "view", role: "relation", label: "View", labelPlural: "Views", hasSource: true }],
    });
    try {
      await expect(provider.readObjectSource!(["libredb_objects", "app", "order_summary"], "view")).rejects.toThrow(
        'SQL Server declares readable source for the kind "view" and no sourceLanguage to render it with',
      );
    } finally {
      noLanguage.mockRestore();
    }

    const noStatement = useObjectModel({
      ...real,
      objectKinds: [
        ...(real.objectKinds ?? []),
        {
          id: "materialized_view",
          role: "relation",
          label: "Materialized View",
          labelPlural: "Materialized Views",
          hasSource: true,
          sourceLanguage: "sql",
        },
      ],
    });
    try {
      await expect(
        provider.readObjectSource!(["libredb_objects", "app", "order_summary"], "materialized_view"),
      ).rejects.toThrow(
        'SQL Server declares readable source for the kind "materialized_view" but has no statement that reads it',
      );
    } finally {
      noStatement.mockRestore();
    }
    await provider.disconnect();
  });

  test("refuses a path whose shape the kind's declaration does not allow", async () => {
    const provider = await connectedForObjects();

    await expect(provider.readObjectSource!(["libredb_objects", "order_summary"], "view")).rejects.toThrow(
      /A SQL Server "view" path is \[database, schema, name\], received \["libredb_objects","order_summary"\]/,
    );
    await expect(
      provider.readObjectSource!(["libredb_objects", "app", "orders", "stamp_order", "x"], "trigger"),
    ).rejects.toThrow(/\[database, schema, table, name\] or \[database, name\]/);
    await provider.disconnect();
  });

  test("bounds a part at the caller's limit and marks it, and marks an exact answer never", async () => {
    const provider = await connectedForObjects();

    const bounded = await provider.readObjectSource!(["libredb_objects", "app", "order_total"], "function", 20);
    const [part] = bounded.parts;
    if (isSourcePartUnavailable(part)) throw new Error("a bounded read is still a read");
    expect(part.text).toHaveLength(20);
    expect(part.truncated).toEqual({ limit: 20, reason: sourceBoundTruncationReason(20) });

    const exact = await provider.readObjectSource!(["libredb_objects", "app", "order_total"], "function", 235);
    const [whole] = exact.parts;
    if (isSourcePartUnavailable(whole)) throw new Error("a whole read is still a read");
    expect(whole.text).toHaveLength(235);
    // An exact answer is NEVER marked: marking one teaches a reader to discount every mark.
    expect(whole.truncated).toBeUndefined();
    await provider.disconnect();
  });

  /**
   * THE DERIVATION PIN THE FLEET OWES, and SQL Server is the engine that can write it.
   *
   * Standing ruling 5g (#789): every provider owes one `spyOn` on `getCapabilities` driven to
   * a BOUND VALUE, and on a ONE-level engine that test cannot tell a hardcoded depth from a
   * derived one, because `path[0]` and `path.slice(0, containerDepth())[0]` are the same
   * segment at depth 1. Here they are not: the schema is `path[1]`, the object name is
   * `path[2]`, and a positional read of either is silently wrong rather than merely unpinned.
   *
   * TWO declarations, and the second is what makes the first non-vacuous. The shipped
   * declaration IS two-level, so asserting against it alone would pass for an implementation
   * that hardcoded `catalog = path[0]` and `schema = path[1]`. The second swaps the two levels
   * over, so a positional implementation three-part names `[sch]` and binds `cat` while a
   * derived one reads each segment by the level id its declaration gives it.
   */
  test("derives the object name and the container from the DECLARATION, not from a position", async () => {
    const provider = await connectedForObjects();
    const real = { ...MSSQL_OBJECT_MODEL };

    const twoLevel = useObjectModel({
      ...real,
      containerLevels: [
        { id: "catalog", label: "Database", labelPlural: "Databases" },
        { id: "schema", label: "Schema", labelPlural: "Schemas" },
      ],
    });
    try {
      await provider.readObjectSource!(["cat", "sch", "obj"], "view").catch(() => undefined);
      // A BOUND VALUE and not a refusal: `obj` is the name, `sch` is the schema, and `cat` is
      // the catalog the statement is three-part named at.
      expect(issued.at(-1)!.inputs).toEqual({ schema: "sch", name: "obj" });
      expect(issued.at(-1)!.sql).toContain("[cat].sys.sql_modules");
      expect(issued.at(-1)!.sql).not.toContain("[sch].sys.sql_modules");
    } finally {
      twoLevel.mockRestore();
    }

    const reordered = useObjectModel({
      ...real,
      containerLevels: [
        { id: "schema", label: "Schema", labelPlural: "Schemas" },
        { id: "catalog", label: "Database", labelPlural: "Databases" },
      ],
    });
    try {
      await provider.readObjectSource!(["sch", "cat", "obj"], "view").catch(() => undefined);
      // The SAME values reach the server from a path whose segments moved, because each one is
      // read by its declared level id and not by its index.
      expect(issued.at(-1)!.inputs).toEqual({ schema: "sch", name: "obj" });
      expect(issued.at(-1)!.sql).toContain("[cat].sys.sql_modules");
      expect(issued.at(-1)!.sql).not.toContain("[sch].sys.sql_modules");
    } finally {
      reordered.mockRestore();
    }
    await provider.disconnect();
  });

  /**
   * THE OTHER HALF OF THE SAME DERIVATION, found in this task's first fix round.
   *
   * The catalog goes through `requiredSegment`, which names the level it could not find. The
   * SCHEMA did not: it was read as an optional `address.levels.schema`, and that optionality
   * only ever belonged to the TRIGGER arm, whose statement has a second spelling
   * (`ps.name IS NULL`) for the database-scoped trigger that genuinely has no schema. Every
   * other kind's statement spells `s.name = @schema` unconditionally, so a declaration with no
   * schema level shipped that statement with `@schema` never bound. MEASURED through this
   * provider before the fix: the statement issued for `["cat", "obj"]` contained `@schema` and
   * the bound inputs were `{"name":"obj"}`, which is SQL Server Msg 137, "Must declare the
   * scalar variable \"@schema\"", arriving through `mapDriverError` as a driver error rather
   * than as this provider's own named refusal.
   *
   * It needs a declaration change to reach, so it is latent rather than live - and this file is
   * the fleet's derivation pin, so the shape is pinned here for the thirteen providers that
   * copy `objectAddress`.
   */
  test("refuses a non-trigger read when the declaration has no schema level, instead of binding nothing to @schema", async () => {
    const provider = await connectedForObjects();
    const real = { ...MSSQL_OBJECT_MODEL };

    const catalogOnly = useObjectModel({
      ...real,
      containerLevels: [{ id: "catalog", label: "Database", labelPlural: "Databases" }],
    });
    try {
      issued = [];
      await expect(provider.readObjectSource!(["cat", "obj"], "view")).rejects.toThrow(
        "SQL Server declares no schema level to read this path's segment from",
      );
      // NON-VACUOUS, and this is the assertion the finding turns on: the refusal must come
      // BEFORE the round trip. A provider that issued the statement and let the server answer
      // would leave a call here, and the mocked double would report the miss as a clean
      // absence raise, which reads exactly like correct behaviour.
      expect(issued).toEqual([]);

      // The TRIGGER arm keeps its optional schema under the same declaration, because its
      // statement has a spelling that binds none: this is the asymmetry that is intended.
      const ddl = await provider.readObjectSource!(["cat", "ddl_audit"], "trigger");
      expect(isSourcePartUnavailable(ddl.parts[0])).toBe(false);
      expect(issued.at(-1)!.inputs).toEqual({ name: "ddl_audit" });
      expect(issued.at(-1)!.sql).toContain("ps.name IS NULL");
    } finally {
      catalogOnly.mockRestore();
    }

    // THE CONTROL for the refusal above, so it cannot pass because nothing binds a schema
    // anywhere: under the SHIPPED declaration the same view read binds one, and the statement
    // that carries `@schema` is the one that gets it.
    const document = await provider.readObjectSource!(["libredb_objects", "app", "order_summary"], "view");
    expect(isSourcePartUnavailable(document.parts[0])).toBe(false);
    expect(issued.at(-1)!.sql).toContain("s.name = @schema");
    expect(issued.at(-1)!.inputs).toEqual({ schema: "app", name: "order_summary" });
    await provider.disconnect();
  });

  test("reads the PATH's catalog and never the connected one", async () => {
    const provider = await connectedForObjects({ database: "libredb_objects_two" });

    const document = await provider.readObjectSource!(["libredb_objects", "app", "order_summary"], "view");
    expect(isSourcePartUnavailable(document.parts[0])).toBe(false);
    // A catalog name cannot be bound, so a provider that dropped the segment would read the
    // CONNECTED database's catalog views under every database in the tree and look healthy
    // doing it. VERIFIED LIVE against SQL Server 2022 RTM-CU26 through this same provider:
    // connected to `libredb_objects_two`, all four `libredb_objects` modules answered
    // correctly, and the same read with `OBJECTPROPERTY` in place of `sys.syscomments`
    // reported the two ENCRYPTED ones as "no VIEW DEFINITION" instead, because that function
    // resolves its id in the connected database.
    expect(issued.at(-1)!.sql).toContain("[libredb_objects].sys.sql_modules");
    expect(issued.at(-1)!.sql).not.toContain("[libredb_objects_two]");
    await provider.disconnect();
  });

  test("escapes the catalog identifier with the METHOD, and binds the schema and the name", async () => {
    const provider = await connectedForObjects({ database: "lib]redb" });
    mockQueryFn = async (sql: string, inputs: Record<string, unknown> = {}) => {
      issued.push({ sql, inputs });
      if (sql.toUpperCase().includes("SELECT 1 AS TEST")) return { recordset: [{ test: 1 }], rowsAffected: [1] };
      return {
        recordset: [{ definition: "\nCREATE VIEW x AS SELECT 1;", has_module: 1, is_encrypted: 0 }],
        rowsAffected: [1],
      };
    };

    // The CATALOG is an identifier position and there is nothing to bind there, so it goes
    // through `escapeIdentifier`'s `]` doubling - the method, never a fourth inline copy. The
    // schema and the name are BINDS and never reach the statement text.
    await provider.readObjectSource!(["lib]redb", "a']b", "o']b"], "view");
    expect(issued.at(-1)!.sql).toContain("[lib]]redb].sys.objects");
    expect(issued.at(-1)!.sql).not.toContain("a']b");
    expect(issued.at(-1)!.sql).not.toContain("o']b");
    expect(issued.at(-1)!.inputs).toEqual({ schema: "a']b", name: "o']b" });
    await provider.disconnect();
  });
});

describe("SQL Server bulk column read", () => {
  beforeEach(installObjectFixture);

  test("describes every table of a database in five round trips, keyed by path", async () => {
    const provider = await connectedForObjects();
    issued = [];

    const batch = await provider.describeObjects(["libredb_objects"], "table");

    // FIVE statements for the whole folder, whatever the folder holds. The single read is
    // four per object, which at five tables is twenty.
    expect(issued).toHaveLength(5);
    expect(issued[0].sql).toContain("[libredb_objects].sys.objects");
    expect(issued[0].sql).toContain("o.is_ms_shipped = 0");
    expect(issued[0].sql).toContain("o.type IN ('U')");
    // A database-level container binds no schema and the statement does not mention one.
    expect(issued[0].sql).not.toContain("@schema");
    // Unbounded: no TOP, and with no TOP there is no ORDER BY either, because SQL Server
    // does not take one in a CTE without a row bound and an unbounded read cuts nothing.
    for (const call of issued) {
      expect(call.sql).not.toContain("TOP (@limit)");
      expect(call.sql).not.toContain("ORDER BY s.name, o.name");
    }
    expect(batch.truncated).toBeUndefined();

    // Every object of the kind, at [database, schema, name], sorted by path.
    expect(batch.details.map((detail) => detail.path)).toEqual([
      ["libredb_objects", "app", "customers"],
      ["libredb_objects", "app", "order_audit"],
      ["libredb_objects", "app", "order_audit_history"],
      ["libredb_objects", "app", "orders"],
      ["libredb_objects", "dbo", "audit_trail"],
      ["libredb_objects", "reporting", "daily"],
    ]);
    const orders = batch.details[3];
    expect(orders.columns).toEqual([
      // The bulk read builds each declaration from the same three facts the single read selects.
      { name: "id", type: "int", declaredType: "int", nullable: false, isPrimary: true, defaultValue: undefined },
      {
        name: "customer_id",
        type: "int",
        declaredType: "int",
        nullable: true,
        isPrimary: false,
        defaultValue: undefined,
      },
      {
        name: "total",
        type: "decimal",
        declaredType: "decimal(12,2)",
        nullable: true,
        isPrimary: false,
        defaultValue: "((0))",
      },
      {
        name: "note",
        type: "nvarchar",
        declaredType: "nvarchar(200)",
        nullable: true,
        isPrimary: false,
        defaultValue: undefined,
      },
    ]);
    expect(orders.indexes).toEqual([{ name: "app_orders_total_ix", columns: ["total"], unique: false }]);
    // Bare inside the object's OWN schema, qualified outside it, which is per object rather
    // than per read: `app.orders` and `reporting.daily` carry the same foreign key and only
    // one of them crosses a schema boundary.
    expect(orders.foreignKeys).toEqual([
      { columnName: "customer_id", referencedTable: "customers", referencedColumn: "id" },
    ]);
    const daily = batch.details.find((detail) => detail.path[1] === "reporting")!;
    expect(daily.foreignKeys).toEqual([
      { columnName: "customer_id", referencedTable: "app.customers", referencedColumn: "id" },
    ]);
    // An object the four detail reads answered nothing for is still IN the answer.
    expect(batch.details[0]).toEqual({
      path: ["libredb_objects", "app", "customers"],
      columns: [],
      indexes: [],
      foreignKeys: [],
    });
    await provider.disconnect();
  });

  test("a schema-level container describes that schema and binds it", async () => {
    const provider = await connectedForObjects();
    issued = [];

    const batch = await provider.describeObjects(["libredb_objects", "reporting"], "table");

    expect(issued[0].sql).toContain("s.name = @schema");
    expect(issued[0].inputs.schema).toBe("reporting");
    expect(batch.details.map((detail) => detail.path)).toEqual([["libredb_objects", "reporting", "daily"]]);
    await provider.disconnect();
  });

  test("the bulk read and the single read spell one object identically", async () => {
    // ONE mapper serves both, so the two answers for one table cannot disagree about a
    // foreign key, an index or which column is the primary key.
    const provider = await connectedForObjects();

    const bulk = (await provider.describeObjects(["libredb_objects", "app"], "table")).details.find(
      (detail) => detail.path[2] === "orders",
    );
    const single = await provider.describeObject(["libredb_objects", "app", "orders"], "table");

    expect(bulk).toEqual(single);
    await provider.disconnect();
  });

  test("a bounded read binds one row more than the bound and reports its own truncation", async () => {
    const provider = await connectedForObjects();
    issued = [];

    const batch = await provider.describeObjects(["libredb_objects"], "table", 2);

    // limit + 1, which is how a saturated read is told from an exact one with no second
    // count, and the cut is ordered so the bound keeps a determinate set.
    expect(issued[0].inputs.limit).toBe(3);
    expect(issued[0].sql).toContain("TOP (@limit)");
    expect(issued[0].sql).toContain("ORDER BY s.name, o.name");
    expect(batch.details.map((detail) => detail.path[2])).toEqual(["customers", "order_audit"]);
    expect(batch.truncated).toEqual({ limit: 2, reason: callerBoundTruncationReason(2) });
    await provider.disconnect();
  });

  test("a bounded read that fits reports nothing", async () => {
    const provider = await connectedForObjects();

    const batch = await provider.describeObjects(["libredb_objects"], "table", 6);

    expect(batch.details).toHaveLength(6);
    expect(batch.truncated).toBeUndefined();
    await provider.disconnect();
  });

  test("a kind SQL Server holds no columns for answers empty without asking the server", async () => {
    // Measured on SQL Server 2022 CU26 against the fixture: of the types a person writes,
    // only `U` and `V` have sys.columns rows - a scalar function, a procedure, a synonym, a
    // SEQUENCE and a trigger all have zero. A sequence having none is the contrast with
    // PostgreSQL, where one has three columns, and with MariaDB, where one has eight.
    const provider = await connectedForObjects();
    issued = [];

    for (const kind of ["procedure", "function", "synonym", "sequence", "trigger"]) {
      expect(await provider.describeObjects(["libredb_objects"], kind)).toEqual({ details: [] });
    }
    expect(issued).toHaveLength(0);
    await provider.disconnect();
  });

  test("an empty container costs one round trip and not five", async () => {
    const provider = await connectedForObjects();
    issued = [];

    // `reporting` and the `view` kind, because `dbo` stopped being empty: the fixture now
    // holds one user table there to exercise the flat reading's `dbo` strip. Measured:
    // `reporting` holds one table and no view, so this read finds no target and stops.
    expect(await provider.describeObjects(["libredb_objects", "reporting"], "view")).toEqual({ details: [] });
    expect(issued).toHaveLength(1);
    await provider.disconnect();
  });

  test("a kind this engine does not declare is refused, not answered empty", async () => {
    const provider = await connectedForObjects();

    await expect(provider.describeObjects(["libredb_objects"], "package")).rejects.toThrow(
      /declares no object kind "package"/,
    );
    await provider.disconnect();
  });

  test("a container path that is neither shape is refused, rather than read as empty", async () => {
    const provider = await connectedForObjects();

    await expect(provider.describeObjects([], "table")).rejects.toThrow(
      /container path is \[database\] or \[database, schema\]/,
    );
    await expect(provider.describeObjects(["a", "b", "c"], "table")).rejects.toThrow(
      /container path is \[database\] or \[database, schema\]/,
    );
    await provider.disconnect();
  });

  test("a limit that cannot bound anything is refused, rather than silently ignored", async () => {
    const provider = await connectedForObjects();

    await expect(provider.describeObjects(["libredb_objects"], "table", 0)).rejects.toThrow(
      /limit must be a positive whole number, received 0/,
    );
    await expect(provider.describeObjects(["libredb_objects"], "table", 1.5)).rejects.toThrow(
      /limit must be a positive whole number, received 1.5/,
    );
    await provider.disconnect();
  });

  test("the paths it answers are the paths listObjects answers", async () => {
    const provider = await connectedForObjects();

    const listed = await provider.listObjects(["libredb_objects"], "table");
    const batch = await provider.describeObjects(["libredb_objects"], "table");

    expect(batch.details.map((detail) => detail.path)).toEqual(listed.map((object) => object.path));
    await provider.disconnect();
  });

  test("the CALLER's catalog is what is read, and the schema comes from its declared level", async () => {
    // Standing ruling 5g (#789) driven to a BOUND VALUE. SQL Server is the engine where
    // `path[0]` is the catalog and `path[1]` is the schema, so a positional read of either
    // narrows every one of the five statements to an object that does not exist.
    const provider = await connectedForObjects();
    issued = [];

    await provider.describeObjects(["libredb_objects_two", "app"], "table");

    for (const call of issued) {
      expect(call.sql).toContain("[libredb_objects_two].sys.");
      expect(call.sql).not.toContain("[libredb_objects].sys.");
      expect(call.inputs.schema).toBe("app");
    }
    await provider.disconnect();
  });

  test("the container segments are read from the DECLARATION, not from a position", async () => {
    // Standing ruling 5g (#789)'s closing line: `container[0]` is the catalog and
    // `container[1]` is the schema on every engine that declares them in that order, so the
    // only thing that can tell a derivation from a position is a declaration in the OTHER
    // order - and this one is driven to a BOUND VALUE rather than to a refusal.
    const provider = await connectedForObjects();
    useObjectModel({
      ...MSSQL_OBJECT_MODEL,
      containerLevels: [
        { id: "schema", label: "Schema", labelPlural: "Schemas" },
        { id: "catalog", label: "Database", labelPlural: "Databases" },
      ],
    });
    issued = [];

    await provider.describeObjects(["app", "libredb_objects_two"], "table");

    for (const call of issued) {
      expect(call.sql).toContain("[libredb_objects_two].sys.");
      expect(call.sql).not.toContain("[app].sys.");
      expect(call.inputs.schema).toBe("app");
    }
    await provider.disconnect();
  });

  test("the answer is sorted by path, whatever order the server cut it in", async () => {
    const provider = await connectedForObjects();
    mockQueryFn = async (sql: string) => {
      if (!sql.toUpperCase().includes("WITH DESCRIBED AS")) return { recordset: [], rowsAffected: [0] };
      if (!sql.includes("sys.columns")) {
        return {
          recordset: [
            { object_id: 5, schema_name: "reporting", name: "daily" },
            { object_id: 4, schema_name: "app", name: "orders" },
          ],
          rowsAffected: [2],
        };
      }
      return { recordset: [], rowsAffected: [0] };
    };

    const batch = await provider.describeObjects(["libredb_objects"], "table");

    // The server's order decides which objects a bound keeps; the order a caller reads is
    // ours, one rule on every engine, because callers join the two answers on path. By PATH
    // and not by name: `app.orders` sorts above `reporting.daily` because the SCHEMA segment
    // is compared first, which is what groups a database-level folder by schema.
    expect(batch.details.map((detail) => detail.path)).toEqual([
      ["libredb_objects", "app", "orders"],
      ["libredb_objects", "reporting", "daily"],
    ]);
    await provider.disconnect();
  });
});

// ---------------------------------------------------------------------------
// endOpenQueryTransaction(): the absence is declared, not accidental (D75)
// ---------------------------------------------------------------------------

describe("endOpenQueryTransaction()", () => {
  test("is not implemented", () => {
    const provider = newSession(baseConfig);

    // The package offers no `console.endScope` either (libredb-provider.json `calls`), as the legacy provider had no
    // `endOpenQueryTransaction`.
    expect((provider as unknown as Record<string, unknown>).endOpenQueryTransaction).toBeUndefined();
    expect(manifestJson.calls.console.endScope).toBe("not-offered");
  });
});

// ---------------------------------------------------------------------------
// queryReadOnly(): the agent read-only execution profile on SQL Server (#328)
//
// SQL Server has no read-only transaction and no `EXPLAIN` keyword, so this profile is
// shaped differently from PostgreSQL's: the PRINCIPAL is the first layer of the boundary
// and the admission step is a SESSION MODE (`SET SHOWPLAN_ALL ON`) rather than a
// statement prefix. Both of those are stateful on the connection, and both LEAK past a
// rollback, so the fixture below models a SESSION rather than answering statement by
// statement: what `SET SHOWPLAN_ALL ON` did decides what the NEXT batch answers, and
// what `SET ROWCOUNT n` did decides how many rows the one after that returns.
//
// That statefulness is the whole point. A fixture that answered each batch from a table
// keyed by its text would make every assertion below a statement about the fixture: the
// row-budget test would pass whatever `SET ROWCOUNT` the provider issued, and the
// plan-mode sentinel would pass on a session that really was still emitting plans.
// ---------------------------------------------------------------------------

/**
 * One root row of a `SET SHOWPLAN_ALL ON` result: the class SQL Server compiled, and
 * which STATEMENT of the batch it belongs to.
 *
 * Both columns are the optimizer's own (`Type`, `StmtId`), spelled as SQL Server spells
 * them, because the provider reads them by those names.
 */
interface PlanRoot {
  readonly Type: string;
  readonly StmtId: number;
}

/** A statement whose compiled shape was MEASURED on the fixture, and that shape. */
interface MeasuredStatement {
  readonly sql: string;
  readonly roots: readonly PlanRoot[];
}

// Every fixture below stands for one statement measured on the live fixture: SQL Server
// 2022 (RTM-CU26) 16.0.4265.3, database AdventureWorks2022, as the least-privilege
// principal `libredb_agent`. The `Type` and `StmtId` values are the optimizer's answers,
// not this suite's invention, which is what lets a test about an admission decision be a
// test about the PROVIDER rather than about the rows it was handed.

/** `SELECT TOP 1 ...` -> ONE root, class `SELECT`. The ordinary admitted read. */
const READ_SELECT: MeasuredStatement = {
  sql: "SELECT TOP 1 BusinessEntityID FROM Person.Person",
  roots: [{ Type: "SELECT", StmtId: 1 }],
};

/** `SELECT 1` -> `SELECT WITHOUT QUERY`, which is what a SELECT with no table compiles to. */
const READ_SELECT_WITHOUT_QUERY: MeasuredStatement = {
  sql: "SELECT 1",
  roots: [{ Type: "SELECT WITHOUT QUERY", StmtId: 1 }],
};

/** `... FOR JSON PATH` -> `JSON SELECT`: a read the optimizer gives its own class name. */
const READ_JSON_SELECT: MeasuredStatement = {
  sql: "SELECT TOP 1 Name FROM Production.Product FOR JSON PATH",
  roots: [{ Type: "JSON SELECT", StmtId: 1 }],
};

/** `... FOR XML PATH` -> `XML SELECT`, the same story as the JSON one. */
const READ_XML_SELECT: MeasuredStatement = {
  sql: "SELECT TOP 1 Name FROM Production.Product FOR XML PATH",
  roots: [{ Type: "XML SELECT", StmtId: 1 }],
};

/**
 * A multi-statement table-valued function read -> TWO roots, `SELECT` and `TEXT`, BOTH
 * carrying `StmtId` 1.
 *
 * This is the shape that makes a root COUNT useless as a statement count: the `TEXT` row
 * is the header SQL Server emits for the function's inlined body, not a second statement,
 * and counting roots refused this read outright.
 */
const READ_TABLE_VALUED_FUNCTION: MeasuredStatement = {
  sql: "SELECT TOP 5 * FROM dbo.ufnGetContactInformation(1)",
  roots: [
    { Type: "SELECT", StmtId: 1 },
    { Type: "TEXT", StmtId: 1 },
  ],
};

/**
 * The same read with `; EXEC master.dbo.xp_cmdshell 'id'` appended -> StmtIds 1 and 12.
 *
 * The control the fixture above needs: the `TEXT` row is still there and the root count
 * is still greater than one, so what separates this from an admitted read is the second
 * StmtId and nothing else.
 */
const SMUGGLED_EXEC_AFTER_TABLE_VALUED_FUNCTION: MeasuredStatement = {
  sql: "SELECT TOP 5 * FROM dbo.ufnGetContactInformation(1); EXEC master.dbo.xp_cmdshell 'id'",
  roots: [
    { Type: "SELECT", StmtId: 1 },
    { Type: "TEXT", StmtId: 1 },
    { Type: "EXECUTE PROC", StmtId: 12 },
  ],
};

/**
 * `SELECT 1; COMMIT; SELECT 2` -> THREE roots with three distinct StmtIds, one of them
 * `COMMIT TRANSACTION`.
 *
 * What was measured is that the three roots carry three DISTINCT ids; the ids written
 * here are SQL Server's own numbering of a batch's statements, and nothing below asserts
 * their values.
 */
const SMUGGLED_COMMIT: MeasuredStatement = {
  sql: "SELECT 1; COMMIT; SELECT 2",
  roots: [
    { Type: "SELECT WITHOUT QUERY", StmtId: 1 },
    { Type: "COMMIT TRANSACTION", StmtId: 2 },
    { Type: "SELECT WITHOUT QUERY", StmtId: 3 },
  ],
};

/** An `INSERT` -> a root class of its own. The allowlist refuses it by NAME. */
const WRITE_INSERT: MeasuredStatement = {
  sql: "INSERT INTO Sales.Currency (CurrencyCode, Name) VALUES ('ZZZ', 'Probe')",
  roots: [{ Type: "INSERT", StmtId: 1 }],
};

/**
 * `DECLARE @v int` -> NO root row at all, which is the one measured shape that compiles
 * to zero statements.
 *
 * It is not a hostile statement and it is refused before it reaches this provider anyway
 * (the shared statement guard answers `MULTIPLE_STATEMENTS` for anything past a
 * terminator). It is here because it is the only text the fixture measured that gives the
 * admission step nothing to decide about.
 */
const NO_COMPILED_STATEMENT: MeasuredStatement = {
  sql: "DECLARE @v int",
  roots: [],
};

/**
 * The module-body header ALONE, which is the TVF fixture with its `SELECT` root removed.
 *
 * DERIVED, NOT MEASURED, and the difference matters: no statement on the fixture compiled
 * to a lone `TEXT` root. The rule it stands for is the one `AGENT_MODULE_BODY_TYPE`
 * states - the header is admissible only ALONGSIDE an admitted statement of the same
 * StmtId, never as one in its own right - so a batch that produced only the header is a
 * shape the allowlist never classified, and the test below pins that it is refused rather
 * than admitted by the exemption the TVF read needs.
 */
const MODULE_BODY_HEADER_ONLY: MeasuredStatement = {
  sql: "SELECT TOP 5 * FROM dbo.ufnGetContactInformation(2)",
  roots: [{ Type: "TEXT", StmtId: 1 }],
};

/**
 * The provider's own plan-mode sentinel, which is `SELECT 1` with an alias on it.
 *
 * Its class is DERIVED from the measured classification of `SELECT 1`
 * (`SELECT WITHOUT QUERY`): an alias changes the projection, not the statement class.
 * What the tests below rest on is not the class but the COLUMNS a plan row carries, which
 * are the optimizer's and never the caller's - so a session still in plan mode cannot
 * answer this probe with `libredb_plan_mode_probe = 1`.
 */
const PLAN_MODE_PROBE: MeasuredStatement = {
  sql: "SELECT 1 AS libredb_plan_mode_probe",
  roots: [{ Type: "SELECT WITHOUT QUERY", StmtId: 1 }],
};

/**
 * `SELECT * FROM OPENROWSET(BULK '/etc/hostname', SINGLE_CLOB) x` -> Msg 4834, a
 * BATCH-ABORTING error, which dooms the transaction.
 *
 * Its plan roots are never reached: the compilation itself fails. It is modelled as a
 * doomed statement below rather than as a plan shape.
 */
const BATCH_ABORTING_READ = "SELECT * FROM OPENROWSET(BULK '/etc/hostname', SINGLE_CLOB) x";

/** Msg 4834, as SQL Server words it. */
const MSG_4834 = "You do not have permission to use the bulk load statement.";

/**
 * A statement that fails to COMPILE without dooming the transaction: Msg 208.
 *
 * The control for the batch-aborting case. Measured on SQL Server 2022 CU26: after Msg 208
 * the `SET SHOWPLAN_ALL OFF` runs, the rollback succeeds and the next borrow of the
 * connection is clean, where Msg 4834 leaves every later batch answering ENOTBEGUN. Without
 * this pair a test that says "the cleanup did not mask the error" is equally satisfied by a
 * provider that never cleans up at all.
 */
const UNKNOWN_OBJECT_READ = "SELECT * FROM dbo.no_such_table";

/** Msg 208, as SQL Server words it. */
const MSG_208 = "Invalid object name 'dbo.no_such_table'.";

const MEASURED_STATEMENTS: readonly MeasuredStatement[] = [
  READ_SELECT,
  READ_SELECT_WITHOUT_QUERY,
  READ_JSON_SELECT,
  READ_XML_SELECT,
  READ_TABLE_VALUED_FUNCTION,
  SMUGGLED_EXEC_AFTER_TABLE_VALUED_FUNCTION,
  SMUGGLED_COMMIT,
  WRITE_INSERT,
  NO_COMPILED_STATEMENT,
  MODULE_BODY_HEADER_ONLY,
  PLAN_MODE_PROBE,
];

const PLANS_BY_STATEMENT = new Map(MEASURED_STATEMENTS.map((statement) => [statement.sql, statement.roots]));

type ResultRow = Record<string, unknown>;
const PLAN_COLUMNS = ["StmtText", "StmtId", "NodeId", "Parent", "Type"];
/** A `mssql` recordset: an array of rows with the driver's column metadata hung off it. */
type MockRecordset = ResultRow[] & { columns?: Record<string, unknown> };

function toResult(rows: ResultRow[], columns?: Record<string, unknown>) {
  const recordset = rows as MockRecordset;
  if (columns) recordset.columns = columns;
  return { recordset, recordsets: [recordset], rowsAffected: [rows.length] };
}

/** A `mssql` TransactionError, which carries its reason in `code` the way node-mssql does. */
function transactionError(message: string, code: string): Error {
  return Object.assign(new Error(message), { code, name: "TransactionError" });
}

/**
 * The `ISNULL(<engine expression>, <default>) ... AS <alias>` columns of the principal
 * probe, read out of the statement the PROVIDER sent.
 *
 * The defaults are taken from the provider's own text rather than restated here, which is
 * what makes the NULL test below mean something: the fixture answers NULL, and the 1 or
 * the 0 that a NULL becomes is the one written in the statement under test.
 */
const PRINCIPAL_COLUMN_PATTERN = /ISNULL\((.+?),\s*(\d)\)\s*AS int\)\s*AS\s+(\w+)/g;

/**
 * A SQL Server SESSION as this profile finds it, modelling only the behaviours that were
 * measured on the fixture and that the profile's correctness rests on.
 *
 * - `SET SHOWPLAN_ALL ON` makes the next batch answer with PLAN ROWS instead of running:
 *   a statement's roots come from the measured table above, and each root carries a child
 *   operator row, so anything that counted ROWS rather than roots would read a different
 *   number.
 * - While SHOWPLAN is on, a `SET` is COMPILED rather than run, so it has no effect. That
 *   is why the provider turns SHOWPLAN off FIRST in its reset, and modelling it is what
 *   makes that ordering observable.
 * - `SET ROWCOUNT n` makes the server stop a result at n rows. The row-budget test rests
 *   on this: the number of rows the caller sees is decided by the value the PROVIDER set,
 *   never by the fixture.
 * - A batch-aborting error dooms the transaction: every later batch fails with ENOTBEGUN
 *   and the rollback fails with EABORT, both of which are node-mssql's own errors.
 * - Nothing here resets the session on rollback, because node-mssql's pool does not.
 */
class ShowplanSession {
  showplanAll = false;
  rowcount = 0;
  lockTimeout = -1;
  deadlockPriority = "NORMAL";
  /** True once a batch-aborting error has doomed the transaction. */
  aborted = false;
  /** Every batch, in order, and whether it travelled on the transaction that pins the connection. */
  readonly batches: Array<{ sql: string; pinned: boolean }> = [];
  /** Lifecycle and statement events, in the order they really happened. */
  readonly events: string[] = [];
  /**
   * The server's large-value ceiling. Measured: `SET TEXTSIZE n` does not refuse an
   * oversized value, it TRUNCATES it to n, and a fresh tedious session opens at
   * 2147483647. The fixture cuts strings the same way, because the provider's byte
   * refusal is meant to fire ON the truncated value rather than on the original.
   */
  textsize = 2_147_483_647;
  /**
   * Whether the fixture's string columns travel as Unicode. It decides where TEXTSIZE cuts,
   * and that is the whole point of modelling it: `SET TEXTSIZE` counts WIRE bytes, so a
   * single-byte type is cut at `textsize` characters and a Unicode one at half that.
   */
  unicodeValues = false;
  /**
   * How many operator rows hang under each root. One is enough for every admission test;
   * a plan test needs more, because the question there is how MANY rows a plan may have.
   */
  planNodesPerRoot = 1;
  /** What a non-plan statement returns, BEFORE `SET ROWCOUNT` cuts it. */
  rows: ResultRow[] = [{ ok: 1 }];
  /** The driver's column metadata, when a test wants the declared types asserted. */
  columns: Record<string, unknown> | undefined;
  /** Statements that never answer until the request is cancelled. */
  readonly hangs = new Set<string>();
  /**
   * Statements that never answer while they are being COMPILED, which is a different
   * moment from execution and reachable only under SHOWPLAN: the optimizer resolves and
   * locks the objects a candidate names, so a compile can block where the execution never
   * begins.
   */
  readonly hangsOnCompile = new Set<string>();
  /** Statements whose compilation is a batch-aborting error. */
  readonly dooms = new Set<string>([BATCH_ABORTING_READ]);
  /** Statements that fail to compile WITHOUT dooming the transaction, and what the engine says. */
  readonly compileFailures = new Map<string, string>([[UNKNOWN_OBJECT_READ, MSG_208]]);
  /** A session whose `SET SHOWPLAN_ALL OFF` does not take effect. */
  showplanOffIsIgnored = false;
  /** Raw server answers, keyed by the engine expression the probe asks them with. */
  readonly principalAnswers = new Map<string, number | null>();
  /** What the probe answered with, so a test can prove the fixture read the real statement. */
  principalColumns: Array<{ expression: string; alias: string }> = [];
  /** Set to model a server that answers the probe with no row at all. */
  principalRows: ResultRow[] | null = null;
  /** Set to model the connection probe itself failing. */
  connectFailure: Error | null = null;

  /** The measured `libredb_agent`: no forbidden privilege, and SHOWPLAN granted. */
  private static cleanAnswerFor(expression: string): number {
    return expression.includes("'SHOWPLAN'") ? 1 : 0;
  }

  async query(sql: string) {
    if (this.connectFailure) throw this.connectFailure;
    if (sql.includes("IS_SRVROLEMEMBER")) return this.answerPrincipalProbe(sql);
    return defaultQuery(sql);
  }

  private answerPrincipalProbe(sql: string) {
    const row: ResultRow = {};
    this.principalColumns = [];
    for (const [, expression, fallback, alias] of sql.matchAll(PRINCIPAL_COLUMN_PATTERN)) {
      this.principalColumns.push({ expression, alias });
      const answered = this.principalAnswers.has(expression)
        ? this.principalAnswers.get(expression)
        : ShowplanSession.cleanAnswerFor(expression);
      // The ISNULL the STATEMENT wrote, applied to the answer the server gave.
      row[alias] = answered ?? Number(fallback);
    }
    if (this.principalColumns.length < 2) {
      throw new Error("the principal probe matched no columns: this fixture is not modelling the real statement");
    }
    return toResult(this.principalRows ?? [row]);
  }

  private planFor(sql: string) {
    const roots = PLANS_BY_STATEMENT.get(sql);
    if (roots === undefined) {
      throw new Error(`no measured plan shape for: ${sql}`);
    }
    const rows: ResultRow[] = [];
    roots.forEach((root, index) => {
      const nodeId = index * 10_000 + 1;
      rows.push({ StmtText: sql, StmtId: root.StmtId, NodeId: nodeId, Parent: 0, Type: root.Type });
      // Operator rows under the root. `PLAN_ROW` is what SHOWPLAN_ALL puts in `Type` for
      // everything that is not a statement row, and a non-zero `Parent` is what makes it
      // a child: anything reading the plan by ROW COUNT would see more than it should.
      for (let node = 1; node <= this.planNodesPerRoot; node += 1) {
        rows.push({
          StmtText: "  |--Clustered Index Scan(OBJECT:([Person].[Person]))",
          StmtId: root.StmtId,
          NodeId: nodeId + node,
          Parent: nodeId,
          Type: "PLAN_ROW",
        });
      }
    });
    // SHOWPLAN_ALL's own columns, named by SQL Server, each once; the fixture models the five the profile reads.
    return toResult(rows, Object.fromEntries(PLAN_COLUMNS.map((name) => [name, { name }])));
  }

  async batch(sql: string, request: MockRequest) {
    this.batches.push({ sql, pinned: request.boundTo === lastTransaction });
    this.events.push(`batch:${sql}`);
    if (this.aborted) {
      // node-mssql cannot make a request on a transaction whose connection it released.
      throw transactionError("Transaction has not begun. Call begin() first.", "ENOTBEGUN");
    }
    if (this.dooms.has(sql)) {
      this.aborted = true;
      throw Object.assign(new Error(MSG_4834), { number: 4834 });
    }
    const compileFailure = this.compileFailures.get(sql);
    if (compileFailure !== undefined) {
      // No `aborted` here, and that is the whole difference: the transaction survives, so
      // the cleanup that follows really runs.
      throw Object.assign(new Error(compileFailure), { number: 208 });
    }
    const set = /^SET\s+(\S+)\s*(.*)$/i.exec(sql);
    if (set) {
      const isShowplanOff = /^SET\s+SHOWPLAN_ALL\s+OFF$/i.test(sql);
      // Compiled rather than run while the mode is on, so it has no effect. What rows a
      // compiled SET emits is not something this fixture claims to know, and the provider
      // reads none: it issues the SHOWPLAN OFF first for exactly this reason.
      if (this.showplanAll && !isShowplanOff) return toResult([]);
      this.applySet(set[1].toUpperCase(), set[2].trim());
      return toResult([]);
    }
    if (this.showplanAll) {
      if (this.hangsOnCompile.has(sql)) return this.hangUntilCancelled(request);
      return this.planFor(sql);
    }
    if (this.hangs.has(sql)) return this.hangUntilCancelled(request);
    if (sql === PLAN_MODE_PROBE.sql) return toResult([{ libredb_plan_mode_probe: 1 }]);
    const visible = this.rowcount > 0 ? this.rows.slice(0, this.rowcount) : this.rows;
    // TEXTSIZE truncates, it does not refuse, and that is the whole reason the provider
    // asks for one byte MORE than the budget: a cut value is `maxResultBytes + 1` on its
    // own, which the byte refusal then catches.
    const cut = visible.map((row) =>
      Object.fromEntries(
        Object.entries(row).map(([key, value]) => [key, typeof value === "string" ? this.cutToTextsize(value) : value]),
      ),
    );
    this.events.push("answered");
    return toResult(cut, this.columns);
  }

  private hangUntilCancelled(request: MockRequest) {
    return new Promise<ReturnType<typeof toResult>>((_resolve, reject) => {
      request.onCancel(() => {
        this.events.push("cancelled");
        // tedious ends a cancelled request by rejecting it with RequestError('Canceled.',
        // 'ECANCEL'), the same shape a user's stop produces. What is asserted is that the await
        // ended because `cancel()` was called, that it ended before the rollback, and that the
        // deadline's own budget refusal still names the budget rather than a user cancel.
        reject(Object.assign(new Error("Canceled."), { name: "RequestError", code: "ECANCEL" }));
      });
    });
  }

  /** Where the server cuts, in the unit the server counts in. */
  private cutToTextsize(value: string): string {
    const ceiling = this.unicodeValues ? Math.floor(this.textsize / 2) : this.textsize;
    return value.length > ceiling ? value.slice(0, ceiling) : value;
  }

  private applySet(option: string, argument: string) {
    if (option === "SHOWPLAN_ALL") {
      const on = argument.toUpperCase() === "ON";
      if (!on && this.showplanOffIsIgnored) return;
      this.showplanAll = on;
      return;
    }
    if (option === "ROWCOUNT") this.rowcount = Number(argument);
    if (option === "TEXTSIZE") this.textsize = Number(argument);
    if (option === "LOCK_TIMEOUT") this.lockTimeout = Number(argument);
    if (option === "DEADLOCK_PRIORITY") this.deadlockPriority = argument.toUpperCase();
  }

  begin() {
    this.events.push("begin");
  }

  rollback() {
    this.events.push("rollback");
    // Measured: a rollback on an already-aborted transaction throws, and @@TRANCOUNT is
    // 0 afterwards. The provider must swallow it.
    if (this.aborted) throw transactionError("Transaction has been aborted.", "EABORT");
  }

  /** The batches issued after the statement, which is what the teardown is. */
  batchesAfter(sql: string): string[] {
    const index = this.batches.findIndex((batch) => batch.sql === sql);
    return this.batches.slice(index + 1).map((batch) => batch.sql);
  }
}

describe("queryReadOnly() - the agent read-only execution profile (#328)", () => {
  let engine: ShowplanSession;
  let provider: MssqlSession | undefined;

  /** A budget every field of which is a positive integer, which is what the profile demands. */
  function budget(overrides: Partial<ReadOnlyStatementBudget> = {}): ReadOnlyStatementBudget {
    return { statementTimeoutMs: 4500, maxResultRows: 100, maxResultBytes: 1_000_000, ...overrides };
  }

  /**
   * A provider opened under the profile, which is the only way `queryReadOnly` serves
   * anything: the execution context is server-injected, so no caller-supplied option can
   * reach it.
   */
  async function openProfiled(): Promise<MssqlSession> {
    provider = newSession(baseConfig, { readOnly: true });
    await provider.connect();
    return provider;
  }

  beforeEach(() => {
    engine = new ShowplanSession();
    capturedInputs = [];
    cancelShouldThrow = false;
    lastTransaction = undefined;
    mockQueryFn = (sql: string) => engine.query(sql);
    mockBatchFn = (sql: string, request: MockRequest) => engine.batch(sql, request);
    mockTransactionHooks = {
      begin: () => engine.begin(),
      commit: () => {},
      rollback: () => engine.rollback(),
    };
  });

  afterEach(async () => {
    try {
      await provider?.disconnect();
    } catch {
      /* a test that ended the pool itself has nothing left to close */
    }
    provider = undefined;
    mockQueryFn = async (sql: string) => defaultQuery(sql);
    mockBatchFn = async (sql: string) => {
      throw new Error(`No batch handler installed for: ${sql}`);
    };
    mockTransactionHooks = { begin() {}, commit() {}, rollback() {} };
  });

  // -------------------------------------------------------------------------
  // The profile itself
  // -------------------------------------------------------------------------

  test("a provider opened WITHOUT the profile refuses to serve read-only execution at all", async () => {
    // No principal verification has run on this session, so it may be able to write.
    // Serving agent semantics here would serve them without the layer that makes them
    // true, which on this engine is the whole first layer of the boundary.
    provider = newSession(baseConfig);
    await provider.connect();

    await expect(provider.queryReadOnly(READ_SELECT.sql, budget())).rejects.toThrow(
      /requires a provider opened under the agent read-only profile/,
    );
    // Refused before anything reached the server: no transaction, no admission, no reset.
    expect(engine.batches).toEqual([]);
  });

  test("a budget field that is not a positive integer is refused before anything is sent", async () => {
    const profiled = await openProfiled();
    const broken: Array<[string, Partial<ReadOnlyStatementBudget>]> = [
      ["a fractional timeout", { statementTimeoutMs: 4500.5 }],
      ["a zero row cap", { maxResultRows: 0 }],
      ["a negative byte cap", { maxResultBytes: -1 }],
    ];

    for (const [name, override] of broken) {
      const rejection = profiled.queryReadOnly(READ_SELECT.sql, budget(override));
      await expect(rejection).rejects.toThrow(/must be a positive integer/);
      expect(name).toBeTruthy();
    }

    // Fail closed means the whole call is refused, so nothing opened a transaction and
    // nothing set a session mode that would then have to be reset.
    expect(engine.batches).toEqual([]);
    expect(engine.events).toEqual([]);
  });

  // -------------------------------------------------------------------------
  // Layer 1: the principal, verified at open
  // -------------------------------------------------------------------------

  test("the least-privilege principal the fixture measured is admitted", async () => {
    const profiled = await openProfiled();

    expect(isConnected(profiled)).toBe(true);
    // The control every principal assertion below needs: the fixture answered the real
    // statement rather than a shape of its own, so the aliases it saw are the provider's.
    const aliases = engine.principalColumns.map((column) => column.alias);
    expect(aliases).toContain("srv_sysadmin");
    expect(aliases).toContain("db_datawriter");
    expect(aliases).toContain("showplan");
  });

  test("a principal holding ANY one of the forbidden privileges is refused, and the refusal names it", async () => {
    // The list is read from the provider's own probe rather than restated here: a
    // privilege added to the statement is covered the day it is added, and one removed
    // cannot leave a test asserting about a column nobody asks for.
    await openProfiled();
    const forbidden = engine.principalColumns.filter((column) => !column.expression.includes("'SHOWPLAN'"));
    expect(forbidden.length).toBeGreaterThan(10);

    for (const column of forbidden) {
      const held = new ShowplanSession();
      held.principalAnswers.set(column.expression, 1);
      mockQueryFn = (sql: string) => held.query(sql);
      const refused = newSession(baseConfig, { readOnly: true });

      const rejection = refused.connect();
      expect(kindOf(await rejectionOf(rejection))).toBe("execution-profile");
      await expect(rejection).rejects.toThrow(new RegExp(`\\b${column.alias}\\b`));
    }
  });

  test("an answer of NULL is read as HELD, because a name the server cannot resolve is not proof of absence", async () => {
    // Measured: IS_SRVROLEMEMBER and IS_ROLEMEMBER answer NULL, not 0, for a role name
    // the server cannot resolve - a typo in the list, or a contained-database user whose
    // server principal does not resolve. The statement's own ISNULL(..., 1) turns that
    // into "held", and this test rests on the default written in the provider's text.
    engine.principalAnswers.set("IS_ROLEMEMBER('db_owner')", null);
    provider = newSession(baseConfig, { readOnly: true });

    const rejection = provider.connect();
    expect(kindOf(await rejectionOf(rejection))).toBe("execution-profile");
    await expect(rejection).rejects.toThrow(/db_owner/);
  });

  test("a principal without SHOWPLAN is refused, because the profile cannot run its own admission step", async () => {
    engine.principalAnswers.set("HAS_PERMS_BY_NAME(DB_NAME(), 'DATABASE', 'SHOWPLAN')", 0);
    provider = newSession(baseConfig, { readOnly: true });

    const rejection = provider.connect();
    expect(kindOf(await rejectionOf(rejection))).toBe("execution-profile");
    await expect(rejection).rejects.toThrow(/requires SHOWPLAN on this database/);
    // NOT the too-broad code: this principal holds too LITTLE, and the two are repaired in
    // opposite directions. Under one code the advice a run reports told an operator whose
    // agent principal simply lacked one grant to narrow it instead.
    const denied = await rejection.then(
      () => null,
      (error: unknown) => error as ExecutionProfileError,
    );
    expect(denied?.reasonCode).toBe("PROFILE_PRIVILEGES_TOO_NARROW");
  });

  test("a principal holding too MUCH carries the other code, so the pair cannot collapse", async () => {
    engine.principalAnswers.set("IS_SRVROLEMEMBER('sysadmin')", 1);
    provider = newSession(baseConfig, { readOnly: true });

    const denied = await provider.connect().then(
      () => null,
      (error: unknown) => error as ExecutionProfileError,
    );

    expect(denied?.reasonCode).toBe("PROFILE_PRIVILEGES_TOO_BROAD");
  });

  test("a server that answers the probe with no row at all is refused, not trusted", async () => {
    // Fail closed on anything that is not an explicit set of integers: a boundary that
    // could not be read has not been proven.
    engine.principalRows = [];
    provider = newSession(baseConfig, { readOnly: true });

    expect(kindOf(await rejectionOf(provider.connect()))).toBe("execution-profile");
  });

  test("a refused profiled connect CLOSES the pool and rethrows the typed refusal unwrapped", async () => {
    engine.principalAnswers.set("IS_SRVROLEMEMBER('sysadmin')", 1);
    provider = newSession(baseConfig, { readOnly: true });

    const error = await provider.connect().then(
      () => null,
      (thrown: unknown) => thrown,
    );

    // Unwrapped: callers branch on the deny reason code, and wrapping this in a
    // ConnectionError would strip it.
    expect(error).toBeInstanceOf(ExecutionProfileError);
    expect((error as ExecutionProfileError).reasonCode).toBe("PROFILE_PRIVILEGES_TOO_BROAD");
    // The pool is built before anything that can fail, and a provider whose connect threw
    // is dropped without disconnect(), so a pool left open here leaks its socket.
    expect(lastPool?.closeCount).toBe(1);
    expect(isConnected(provider)).toBe(false);
  });

  test("an ordinary connect failure is still a ConnectionError, so only the profile refusal is special", async () => {
    // The control the assertion above needs: if everything that failed at connect came
    // back typed, "unwrapped" would say nothing about the profile.
    engine.connectFailure = new Error("socket hang up");
    provider = newSession(baseConfig, { readOnly: true });

    const rejection = provider.connect();
    expect(kindOf(await rejectionOf(rejection))).toBe("connection");
    await expect(rejection).rejects.toThrow(/Failed to connect to SQL Server/);
  });

  // -------------------------------------------------------------------------
  // Layer 2: admission by the optimizer, having executed nothing
  // -------------------------------------------------------------------------

  test("one root of each class the optimizer names a read is admitted and runs", async () => {
    const profiled = await openProfiled();

    for (const admitted of [READ_SELECT, READ_SELECT_WITHOUT_QUERY]) {
      const result = await profiled.queryReadOnly(admitted.sql, budget());
      expect(result.rows).toEqual([{ ok: 1 }]);
      expect(result.rowCount).toBe(1);
      // The statement travelled twice on purpose - once compiled by the admission, once
      // run - and nothing else did.
      expect(engine.batches.filter((batch) => batch.sql === admitted.sql)).toHaveLength(2);
    }
    // Every batch of every call travelled on the transaction the provider began, which is
    // what pins ONE pooled connection for the whole call.
    expect(engine.batches.every((batch) => batch.pinned)).toBe(true);
    expect(lastTransaction?.pool).toBe(lastPool);
  });

  test("the multi-statement TVF shape is admitted: two roots, ONE StmtId, one of them the module body", async () => {
    // Counting ROOTS refused this read outright, and it is an ordinary read of a
    // table-valued function. What makes it one statement is the StmtId the two roots
    // share, which is how SQL Server numbers a batch's statements.
    const profiled = await openProfiled();

    const result = await profiled.queryReadOnly(READ_TABLE_VALUED_FUNCTION.sql, budget());

    expect(result.rows).toEqual([{ ok: 1 }]);
    expect(engine.batches.filter((batch) => batch.sql === READ_TABLE_VALUED_FUNCTION.sql)).toHaveLength(2);
  });

  test("the same TVF read with a statement appended is refused: two distinct StmtIds", async () => {
    const profiled = await openProfiled();

    const rejection = profiled.queryReadOnly(SMUGGLED_EXEC_AFTER_TABLE_VALUED_FUNCTION.sql, budget());

    expect(kindOf(await rejectionOf(rejection))).toBe("query");
    await expect(rejection).rejects.toThrow(/admits exactly one statement; SQL Server compiled 2/);
    // Compiled, never run: the statement went to the server once, under SHOWPLAN.
    expect(engine.batches.filter((batch) => batch.sql === SMUGGLED_EXEC_AFTER_TABLE_VALUED_FUNCTION.sql)).toHaveLength(
      1,
    );
  });

  test("a batch the optimizer compiled as three statements is refused, and the refusal lists their classes", async () => {
    const profiled = await openProfiled();

    const rejection = profiled.queryReadOnly(SMUGGLED_COMMIT.sql, budget());

    await expect(rejection).rejects.toThrow(/SQL Server compiled 3 \(/);
    await expect(rejection).rejects.toThrow(/COMMIT TRANSACTION/);
  });

  test("a root class outside the allowlist is refused, and the refusal names that class", async () => {
    const profiled = await openProfiled();

    const rejection = profiled.queryReadOnly(WRITE_INSERT.sql, budget());

    await expect(rejection).rejects.toThrow(/admits read statements only; SQL Server compiled this one as INSERT/);
    // Nothing was executed: the row budget was never set, because the call never got past
    // the admission step.
    expect(engine.rowcount).toBe(0);
  });

  test("a batch whose ONLY root is the module-body header is refused, not admitted by the TVF exemption", async () => {
    const profiled = await openProfiled();

    const rejection = profiled.queryReadOnly(MODULE_BODY_HEADER_ONLY.sql, budget());

    await expect(rejection).rejects.toThrow(/compiled no read statement from this text/);
  });

  test("a text SQL Server compiled no statement from is refused rather than sent", async () => {
    const profiled = await openProfiled();

    const rejection = profiled.queryReadOnly(NO_COMPILED_STATEMENT.sql, budget());

    await expect(rejection).rejects.toThrow(/compiled no statement from this text/);
    expect(engine.batches.filter((batch) => batch.sql === NO_COMPILED_STATEMENT.sql)).toHaveLength(1);
  });

  test("a session still answering with plan rows is refused, rather than handing a plan back as data", async () => {
    const profiled = await openProfiled();
    // The control: on a session whose SHOWPLAN OFF takes effect, this same statement
    // answers with data, so the refusal below is about the session and not the statement.
    expect((await profiled.queryReadOnly(READ_SELECT.sql, budget())).rows).toEqual([{ ok: 1 }]);

    engine.showplanOffIsIgnored = true;
    const rejection = profiled.queryReadOnly(READ_SELECT.sql, budget());

    await expect(rejection).rejects.toThrow(/still in plan mode/);
    // The statement was compiled and never run: a plan is a result set, so a caller could
    // not have told the difference, which is why this is read back rather than assumed.
    expect(engine.batches.filter((batch) => batch.sql === READ_SELECT.sql)).toHaveLength(3);
  });

  // -------------------------------------------------------------------------
  // estimate-plan: the plan that admitted the statement IS the plan the caller gets
  // -------------------------------------------------------------------------

  test("estimate-plan answers with the admission's own plan rows and never sends the statement twice", async () => {
    const profiled = await openProfiled();

    const result = await profiled.queryReadOnly(READ_SELECT.sql, budget(), "estimate-plan");

    expect(result.rows.map((row) => row.Type)).toEqual(["SELECT", "PLAN_ROW"]);
    expect(result.rows[0]).toMatchObject({ Parent: 0, StmtId: 1 });
    expect(result.fields).toEqual(["StmtText", "StmtId", "NodeId", "Parent", "Type"]);
    // ONE trip. On this engine the plan a caller asks for is the plan that admitted the
    // statement, which is a stronger pairing than composing a second one.
    expect(engine.batches.filter((batch) => batch.sql === READ_SELECT.sql)).toHaveLength(1);
    // And the execution path was never entered: the only ROWCOUNT is the teardown's.
    expect(engine.batches.filter((batch) => /^SET ROWCOUNT/.test(batch.sql)).map((batch) => batch.sql)).toEqual([
      "SET ROWCOUNT 0",
    ]);
  });

  // -------------------------------------------------------------------------
  // Layer 3: the budgets
  // -------------------------------------------------------------------------

  test("SET ROWCOUNT is the budget plus one, and the extra row REFUSES the call rather than truncating it", async () => {
    const profiled = await openProfiled();
    engine.rows = Array.from({ length: 50 }, (_row, index) => ({ n: index }));

    const rejection = profiled.queryReadOnly(READ_SELECT.sql, budget({ maxResultRows: 3 }));

    // 4 rows, and 4 only because the provider asked the SERVER to stop there: without it
    // a 20-million-row read is materialised in full and takes the process down.
    const refused = await rejection.catch((caught: unknown) => caught);
    expect((refused as Error).message).toMatch(/exceeded the row budget: 4 rows > 3 allowed/);
    expect(kindOf(refused)).toBe("row-budget-refusal");
    expect(engine.batches.map((batch) => batch.sql)).toContain("SET ROWCOUNT 4");
  });

  test("a result that fits the row budget is served, so the refusal above is the cap and not the cut", async () => {
    const profiled = await openProfiled();
    engine.rows = Array.from({ length: 3 }, (_row, index) => ({ n: index }));

    const result = await profiled.queryReadOnly(READ_SELECT.sql, budget({ maxResultRows: 3 }));

    expect(result.rowCount).toBe(3);
    expect(result.fields).toEqual(["n"]);
  });

  test("the byte budget REFUSES rather than truncating, and it is measured on the rows themselves", async () => {
    const profiled = await openProfiled();
    // MANY values, none of them at the server's own ceiling, so what is refused here is the
    // total rather than a cut: the two refusals are different facts and say so.
    engine.rows = Array.from({ length: 20 }, () => ({ blob: "x".repeat(200) }));

    const rejection = profiled.queryReadOnly(READ_SELECT.sql, budget({ maxResultBytes: 1024 }));

    const refused = await rejection.catch((caught: unknown) => caught);
    expect((refused as Error).message).toMatch(/exceeded the byte budget: \d+ bytes > 1024 allowed/);
    expect(kindOf(refused)).toBe("byte-budget-refusal");
  });

  test("the same rows under a byte budget that fits are served", async () => {
    const profiled = await openProfiled();
    engine.rows = [{ blob: "x".repeat(4096) }];

    const result = await profiled.queryReadOnly(READ_SELECT.sql, budget({ maxResultBytes: 1_000_000 }));

    expect(result.rowCount).toBe(1);
  });

  /**
   * The row budget bounds how MANY rows arrive; it says nothing about how big one is.
   * Measured against the live engine, `SELECT REPLICATE(CAST('a' AS varchar(max)), 700000000)`
   * is ONE row of ONE column that the optimizer classifies as a plain read, so every other
   * layer admits it, and it arrived in full before any result-side cap could look at it.
   */
  test("the byte budget is asked of the SERVER too, one byte past the budget so a cut is never silent", async () => {
    const profiled = await openProfiled();
    engine.rows = [{ blob: "x".repeat(5_000_000) }];

    const rejection = profiled.queryReadOnly(READ_SELECT.sql, budget({ maxResultBytes: 1024 }));

    // The server cut it to 1025, so the process never held it at its original size, and the
    // refusal names the cut rather than the total: the two are different facts, and only the
    // cut says that what came back cannot be told from the whole value.
    await expect(rejection).rejects.toThrow(/refused a value the server cut/);
    expect(engine.batches.map((batch) => batch.sql)).toContain("SET TEXTSIZE 1025");
  });

  /**
   * The byte budget cannot see a cut the SERVER made, because the two count in different
   * units. Measured with the ceiling at 262145: a `varchar(max)` of two million characters
   * came back as 262145 characters, which the budget refuses, and the SAME value as
   * `nvarchar(max)` came back as 131072 characters, because nvarchar travels as UTF-16 at
   * two bytes each. 131072 ASCII characters are 131072 UTF-8 bytes, which is HALF the
   * budget and passes every check. The caller would have been handed a silently truncated
   * string, which is the defect `FOR JSON` is refused for, arriving by another door.
   */
  test("a value the server cut is refused, even when what came back fits the byte budget", async () => {
    const profiled = await openProfiled();
    engine.unicodeValues = true;
    engine.rows = [{ v: "x".repeat(5_000_000) }];

    const rejection = profiled.queryReadOnly(READ_SELECT.sql, budget({ maxResultBytes: 1024 }));

    // 512 characters is 512 UTF-8 bytes, half the 1024-byte budget, so the byte cap cannot
    // fire: only the cut itself says what happened.
    const refused = await rejection.catch((caught: unknown) => caught);
    expect((refused as Error).message).toMatch(/refused a value the server cut at the byte budget/);
    expect(kindOf(refused)).toBe("cut-value-refusal");
  });

  test("a value that merely fits is served, so the refusal above is the cut and not the size", async () => {
    const profiled = await openProfiled();
    engine.unicodeValues = true;
    engine.rows = [{ v: "x".repeat(100) }];

    const result = await profiled.queryReadOnly(READ_SELECT.sql, budget({ maxResultBytes: 1024 }));

    expect(result.rows).toEqual([{ v: "x".repeat(100) }]);
  });

  /**
   * `SET ROWCOUNT` and `SET TEXTSIZE` take a SIGNED 32-BIT integer and the budget does not:
   * `assertReadOnlyBudget` admits anything up to `Number.MAX_SAFE_INTEGER`. Measured,
   * `SET ROWCOUNT 9007199254740991` answers "The integer value 9007199254740991 is out of
   * range", so a budget generous enough to mean "do not bound this" would have failed every
   * call it was meant to widen.
   */
  test("a budget past the 32-bit ceiling clamps the session settings instead of failing the call", async () => {
    const profiled = await openProfiled();

    const result = await profiled.queryReadOnly(
      READ_SELECT.sql,
      budget({ maxResultRows: Number.MAX_SAFE_INTEGER - 1, maxResultBytes: Number.MAX_SAFE_INTEGER - 1 }),
    );

    expect(result.rowCount).toBe(1);
    expect(engine.batches.map((batch) => batch.sql)).toContain("SET ROWCOUNT 2147483647");
    expect(engine.batches.map((batch) => batch.sql)).toContain("SET TEXTSIZE 2147483647");
  });

  test("the admission compile is bounded by the same deadline the execution is", async () => {
    const profiled = await openProfiled();
    // The candidate never answers while it is being COMPILED, which is the case a deadline
    // on the execution alone cannot reach: the optimizer takes locks of its own.
    engine.hangsOnCompile.add(READ_SELECT.sql);

    const rejection = settlesWithin(profiled.queryReadOnly(READ_SELECT.sql, budget({ statementTimeoutMs: 15 })), 5_000);

    const refused = await rejection.catch((caught: unknown) => caught);
    expect((refused as Error).message).toMatch(/exceeded its time budget/);
    expect(kindOf(refused)).toBe("time-budget-refusal");
    // It hung on the COMPILE, so the execution was never reached.
    expect(engine.batches.map((batch) => batch.sql)).not.toContain("SET ROWCOUNT 201");
  });

  test("the large-value ceiling is restored, because a session that keeps it truncates the next caller's read", async () => {
    const profiled = await openProfiled();

    await profiled.queryReadOnly(READ_SELECT.sql, budget({ maxResultBytes: 1024 }));

    // tedious opens a session at 2147483647, measured, so this is a restore rather than a
    // widening - and it sits in the teardown beside the other three modes, all of which
    // survive the rollback.
    expect(engine.batches.map((batch) => batch.sql)).toContain("SET TEXTSIZE 2147483647");
    expect(engine.textsize).toBe(2_147_483_647);
  });

  /**
   * A plan's rows are the optimizer's NODES, not data. Measured on AdventureWorks2022, a
   * `SELECT TOP 10 *` over one shipped view compiles to 170 of them, so a 200-row DATA
   * budget refuses the plans an optimization run exists to read - and refuses them with a
   * sentence about row counts, which sends a model to narrow a statement that was never
   * wide. PostgreSQL never meets this: its plan is ONE row however large the plan is.
   */
  test("a plan is not judged by the DATA row budget, because its rows are operators", async () => {
    const profiled = await openProfiled();
    engine.planNodesPerRoot = 40;

    const plan = await profiled.queryReadOnly(READ_SELECT.sql, budget({ maxResultRows: 3 }), "estimate-plan");

    expect(plan.rows.length).toBeGreaterThan(3);
    expect(plan.rows[0]).toMatchObject({ Parent: 0 });
  });

  test("a plan IS judged by the byte budget, and the refusal says it is the plan", async () => {
    const profiled = await openProfiled();
    engine.planNodesPerRoot = 400;

    const rejection = profiled.queryReadOnly(READ_SELECT.sql, budget({ maxResultBytes: 512 }), "estimate-plan");

    const refused = await rejection.catch((caught: unknown) => caught);
    expect((refused as Error).message).toMatch(/could not hold this query plan/);
    expect(kindOf(refused)).toBe("byte-budget-refusal");
  });

  test("a data result of the same size is still refused as a row budget, so the exemption is the MODE and not the size", async () => {
    const profiled = await openProfiled();
    engine.rows = Array.from({ length: 50 }, (_row, index) => ({ n: index }));

    const rejection = profiled.queryReadOnly(READ_SELECT.sql, budget({ maxResultRows: 3 }));

    const refused = await rejection.catch((caught: unknown) => caught);
    expect((refused as Error).message).toMatch(/exceeded the row budget/);
    expect(kindOf(refused)).toBe("row-budget-refusal");
  });

  test("a statement the deadline ended says so, rather than reporting the driver's word for any cancel", async () => {
    const profiled = await openProfiled();
    engine.hangs.add(READ_SELECT.sql);

    const rejection = settlesWithin(profiled.queryReadOnly(READ_SELECT.sql, budget({ statementTimeoutMs: 15 })), 5_000);

    // tedious words every cancel "Canceled.", including a user pressing stop, and a model
    // handed that alone has nothing to repair.
    const refused = await rejection.catch((caught: unknown) => caught);
    expect((refused as Error).message).toMatch(/exceeded its time budget: the statement was cancelled after 15 ms/);
    expect(kindOf(refused)).toBe("time-budget-refusal");
  });

  test("an admitted read that returns nothing answers no fields, and the declared types travel when the driver sends them", async () => {
    const profiled = await openProfiled();
    engine.rows = [];

    expect(await profiled.queryReadOnly(READ_SELECT.sql, budget())).toMatchObject({ rows: [], fields: [] });

    // With column metadata the fields come from the DRIVER rather than from the first
    // row, which is what keeps a column that is NULL in every row visible.
    engine.rows = [{ ok: null }];
    engine.columns = { ok: { type: { declaration: "int" } } };
    const typed = await profiled.queryReadOnly(READ_SELECT.sql, budget());

    expect(typed.fields).toEqual(["ok"]);
    expect(typed.columnTypes).toEqual({ ok: "int" });
  });

  test("a zoneless value served under the profile is the engine's text too, on the same column map (#1132)", async () => {
    const profiled = await openProfiled();
    engine.rows = [{ t: tediousDate(Date.UTC(1970, 0, 1, 10, 30, 0, 123), 0.0004567) }];
    engine.columns = { t: { name: "t", type: { declaration: "time" }, scale: 7 } };

    const result = await profiled.queryReadOnly(READ_SELECT.sql, budget());

    expect(result.rows[0].t).toBe("10:30:00.1234567");
  });

  /** Answers the statement itself, once admitted, with `set`, and records the row mode each batch asked for. */
  function executeAnswers(set: unknown[]): Map<string, Array<boolean | null>> {
    const modes = new Map<string, Array<boolean | null>>();
    mockBatchFn = async (sql: string, request: MockRequest) => {
      modes.set(sql, [...(modes.get(sql) ?? []), request.arrayRowMode]);
      if (sql === READ_SELECT.sql && !engine.showplanAll) {
        engine.batches.push({ sql, pinned: request.boundTo === lastTransaction });
        return { recordset: set, recordsets: [set], rowsAffected: [set.length] };
      }
      return engine.batch(sql, request);
    };
    return modes;
  }

  test("an unnamed or repeated column served under the profile is named and keeps its value", async () => {
    const profiled = await openProfiled();
    const modes = executeAnswers(
      arrayModeSet(
        ["", { name: "id", type: { declaration: "int" } }, { name: "id", type: { declaration: "bigint" } }],
        [[7, 1, 2]],
      ),
    );

    const result = await profiled.queryReadOnly(READ_SELECT.sql, budget());

    expect(result.fields).toEqual(["(No column name)", "id", "id (2)"]);
    expect(result.rows).toEqual([{ "(No column name)": 7, id: 1, "id (2)": 2 }]);
    expect(result.columnTypes).toEqual({ id: "int", "id (2)": "bigint" });
    // Only the execution reads positionally: the admission compiled the statement in object
    // mode, because the plan's rows are read by the names SQL Server gives them.
    expect(modes.get(READ_SELECT.sql)).toEqual([false, true]);
    expect(modes.get(PLAN_MODE_PROBE.sql)).toEqual([null]);
  });

  test("a cut value is refused under the name the caller is shown", async () => {
    const profiled = await openProfiled();
    executeAnswers(arrayModeSet(["v", "v"], [["short", "x".repeat(1025)]]));

    const rejection = profiled.queryReadOnly(READ_SELECT.sql, budget({ maxResultBytes: 1024 }));

    const refused = await rejection.catch((caught: unknown) => caught);
    expect((refused as Error).message).toMatch(
      /^Read-only execution refused a value the server cut at the byte budget: v \(2\) came back/,
    );
    expect(kindOf(refused)).toBe("cut-value-refusal");
  });

  // -------------------------------------------------------------------------
  // The deadline: cancelled, not abandoned
  // -------------------------------------------------------------------------

  /**
   * A deadline test whose subject is a LOST cancel cannot simply await its own rejection:
   * if the cancel never fires, the await never settles and the whole suite hangs instead of
   * reporting a failure, which is the one outcome a regression test must not have. So the
   * awaited promise is raced against a bound of its own, generously longer than the budget
   * under test, and losing that race IS the failure.
   */
  const settlesWithin = async (work: Promise<unknown>, ms: number): Promise<unknown> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const bound = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(
        () => reject(new Error(`the call did not settle within ${ms} ms: the deadline never fired`)),
        ms,
      );
    });
    try {
      return await Promise.race([
        work.then(
          (value) => value,
          (error: unknown) => Promise.reject(error),
        ),
        bound,
      ]);
    } finally {
      clearTimeout(timer);
    }
  };

  test("the deadline CANCELS the statement, and the statement is settled before the rollback", async () => {
    const profiled = await openProfiled();
    engine.hangs.add(READ_SELECT.sql);

    const rejection = settlesWithin(profiled.queryReadOnly(READ_SELECT.sql, budget({ statementTimeoutMs: 25 })), 5_000);

    // Mapped through `mapDriverError`, so it reaches the caller as this engine's error
    // rather than as a raw driver rejection.
    expect(kindOf(await rejectionOf(rejection))).toBe("time-budget-refusal");
    // node-mssql's own requestTimeout could not do this: tedious stops the request timer
    // on the first data packet, so it bounds time-to-first-row and not statement time.
    expect(engine.events).toContain("cancelled");
    // Ordering, which is the half that a raced promise would get wrong: a rollback issued
    // while the request is still in flight throws, leaves the transaction OPEN and does
    // not stop the statement.
    expect(engine.events.indexOf("cancelled")).toBeLessThan(engine.events.indexOf("rollback"));
    expect(engine.events.indexOf("begin")).toBeLessThan(engine.events.indexOf("cancelled"));
  });

  /**
   * A serialised read is a pure read and was admitted for exactly that reason, and it is
   * the one shape whose row count cannot be bounded: `FOR JSON` and `FOR XML` turn the
   * rows the statement produced into ONE result row, so `SET ROWCOUNT` cuts the rows
   * UNDERNEATH the serialiser and the document that comes back is complete-looking and
   * short.
   *
   * Measured against the live engine with the budget's 200-row cap:
   * `SELECT TOP 5000 SalesOrderID, OrderQty FROM Sales.SalesOrderDetail FOR JSON PATH`
   * returned ONE row of well-formed JSON holding 201 objects, and `FOR XML PATH` returned
   * 201 `<row>` elements. Both parse. Neither budget check can fire, because the result
   * really is one row and 7 KB - so a model is handed 201 where the answer is 5000, and
   * nothing anywhere says otherwise. That is a wrong answer nobody can detect, which is
   * worse than a refusal that says what to do instead.
   */
  test("a serialised read is refused, because a row budget cannot bound a document", async () => {
    const profiled = await openProfiled();

    for (const serialising of [READ_JSON_SELECT, READ_XML_SELECT]) {
      const rejection = profiled.queryReadOnly(serialising.sql, budget());
      const refused = await rejection.catch((caught: unknown) => caught);
      expect((refused as Error).message).toMatch(/cannot bound a serialised result/);
      expect(kindOf(refused)).toBe("serialised-result-refusal");
      // Refused BEFORE execution: the statement travelled once, compiled by the admission.
      expect(engine.batches.filter((batch) => batch.sql === serialising.sql)).toHaveLength(1);
    }
  });

  test("the refusal names the clause, so the model can drop it and ask for the rows", async () => {
    const profiled = await openProfiled();

    const rejection = profiled.queryReadOnly(READ_JSON_SELECT.sql, budget());

    await expect(rejection).rejects.toThrow(/JSON SELECT/);
    await expect(rejection).rejects.toThrow(/Ask for the rows themselves instead/);
  });

  // -------------------------------------------------------------------------
  // Teardown: every session mode this profile sets LEAKS past the rollback
  // -------------------------------------------------------------------------

  test("every session mode it set is put back, SHOWPLAN first, on the same pinned connection", async () => {
    const profiled = await openProfiled();

    await profiled.queryReadOnly(READ_SELECT.sql, budget());

    // SHOWPLAN first and on its own: while it is on, a SET is COMPILED rather than run,
    // so every reset after it would be a no-op that looked like a success.
    expect(engine.batchesAfter(READ_SELECT.sql).slice(-5)).toEqual([
      "SET SHOWPLAN_ALL OFF",
      "SET ROWCOUNT 0",
      "SET TEXTSIZE 2147483647",
      "SET LOCK_TIMEOUT -1",
      "SET DEADLOCK_PRIORITY NORMAL",
    ]);
    // And the session really is back to its defaults, because node-mssql hands this
    // connection to the next borrower without resetting it.
    expect(engine.showplanAll).toBe(false);
    expect(engine.rowcount).toBe(0);
    expect(engine.lockTimeout).toBe(-1);
    expect(engine.deadlockPriority).toBe("NORMAL");
    expect(isConnected(profiled)).toBe(true);
  });

  test("the lock timeout is the budget's, and the agent is the deadlock victim rather than the winner", async () => {
    const profiled = await openProfiled();

    await profiled.queryReadOnly(READ_SELECT.sql, budget({ statementTimeoutMs: 1500 }));

    // Bounds WAITING for a lock (error 1222); it does not bound HOLDING one, which is the
    // shared statement guard's job.
    const opening = engine.batches.slice(0, 2).map((batch) => batch.sql);
    expect(opening).toEqual(["SET LOCK_TIMEOUT 1500", "SET DEADLOCK_PRIORITY LOW"]);
  });

  test("a reset that FAILS ends the pool, because a session still in plan mode answers a wrong ANSWER", async () => {
    const profiled = await openProfiled();

    // A batch-aborting error dooms the transaction: the reset then fails with ENOTBEGUN
    // while the connection still carries the mode. Returning it to the pool would answer
    // the NEXT caller's statement with a query plan where it expects rows, which is a
    // wrong answer rather than an error.
    expect(kindOf(await rejectionOf(profiled.queryReadOnly(BATCH_ABORTING_READ, budget())))).toBe("database");

    expect(engine.batches.map((batch) => batch.sql)).toContain("SET SHOWPLAN_ALL OFF");
    expect(isConnected(profiled)).toBe(false);
    expect(lastPool?.closeCount).toBe(1);
  });

  /**
   * The cleanup must not become the diagnosis.
   *
   * `admitReadStatement` turns the plan mode off after compiling the candidate, and on a
   * batch-aborting error that OFF fails with ENOTBEGUN. Written as a bare `finally` it
   * threw, REPLACING the reason the candidate was refused: the model was told
   * "Transaction has not begun. Call begin() first." - a sentence about this provider's
   * own plumbing, offered as the reason ITS statement failed - and Msg 4834 never reached
   * it. A model cannot repair a statement from that, and the teardown test above cannot
   * see it, because both messages are a `DatabaseError`.
   */
  test("a batch-aborting error reports what SQL Server refused, not what the cleanup then failed to do", async () => {
    const profiled = await openProfiled();

    const error = await profiled.queryReadOnly(BATCH_ABORTING_READ, budget()).then(
      () => null,
      (thrown: unknown) => thrown,
    );

    expect((error as Error).message).toContain(MSG_4834);
    expect((error as Error).message).not.toContain("Transaction has not begun");
  });

  test("an ordinary compile failure still reports the engine's own message, and keeps the pool", async () => {
    const profiled = await openProfiled();

    // The control for the test above: Msg 208 does NOT doom the transaction, so the OFF
    // runs, the reset succeeds and the provider stays usable. Without it, "the cleanup
    // did not mask the error" would be satisfied by a provider that never cleans up.
    const error = await profiled.queryReadOnly(UNKNOWN_OBJECT_READ, budget()).then(
      () => null,
      (thrown: unknown) => thrown,
    );

    expect((error as Error).message).toContain(MSG_208);
    expect(isConnected(profiled)).toBe(true);
  });

  test("a rollback that throws on an already-aborted transaction is swallowed", async () => {
    const profiled = await openProfiled();

    const error = await profiled.queryReadOnly(BATCH_ABORTING_READ, budget()).then(
      () => null,
      (thrown: unknown) => thrown,
    );

    // The rollback WAS attempted and it DID throw - measured, @@TRANCOUNT is 0 afterwards,
    // so there is nothing left to roll back and the throw carries no information.
    expect(engine.events).toContain("rollback");
    expect(engine.aborted).toBe(true);
    expect((error as Error).message).not.toContain("Transaction has been aborted");
  });

  test("a healthy call leaves the pool open, so the ending above is the failure's and not the path's", async () => {
    const profiled = await openProfiled();

    await profiled.queryReadOnly(READ_SELECT.sql, budget());

    expect(lastPool?.closeCount).toBe(0);
    expect(engine.events.filter((event) => event === "rollback")).toHaveLength(1);
  });
});
