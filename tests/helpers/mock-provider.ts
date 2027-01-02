import { mock } from "bun:test";
import type {
  Container,
  DatabaseObject,
  DatabaseProvider,
  KindCount,
  ObjectDetailBatch,
  HealthInfo,
  MaintenanceResult,
  MonitoringData,
  DatabaseOverview,
  PerformanceMetrics,
  SlowQueryStats,
  ActiveSessionDetails,
  CreateTableSpec,
  TableStats,
  IndexStats,
  StorageStats,
  PreparedQuery,
  ProviderCapabilities,
  ProviderLabels,
  TransactionProvider,
} from "@/lib/db/types";
import { DEFAULT_QUERY_TIMEOUT } from "@/lib/db/types";
import type { PoolStats } from "@libredb/provider-sdk/calls";
import type { QueryResult, DatabaseConnection } from "@/lib/types";
import type {
  ExecuteAnswer,
  ExecuteRequest,
  OpenAnswer,
  ProviderImpl,
  TreeAnswer,
  TreeRequest,
} from "@libredb/provider-sdk/calls";
import { sparseRowsSource } from "@libredb/provider-sdk/calls";
import {
  entryConsoleTarget,
  entryMonitoringTarget,
  entrySourceTarget,
  entryTreeTarget,
  type ConsoleTarget,
  type MaintenanceTarget,
  type MonitoringTarget,
  packageMaintenanceOpening,
  type SessionTarget,
  type TargetEntry,
  type TreeTarget,
} from "@/lib/api/session-target";
import { readPanel } from "@/lib/db/engine-facets/monitoring";
import { openEngineOnce } from "@/lib/db/factory";
import type { EngineRecord, ServerCatalog } from "@/lib/db/server-catalog";
import type { OpenedPackageSession } from "@/lib/provider-host/open-engine";
import type { ObjectsSession } from "@/lib/provider-host/core/objects";
import { mockSelectResult } from "../fixtures/query-results";
import { servingCommittedPackageOver } from "./committed-package-catalog";

const defaultHealthInfo: HealthInfo = {
  activeConnections: 5,
  databaseSize: "256 MB",
  cacheHitRatio: "99.2%",
  slowQueries: [],
  activeSessions: [],
};

const defaultOverview: DatabaseOverview = {
  version: "PostgreSQL 16.1",
  uptime: "10 days",
  activeConnections: 5,
  maxConnections: 100,
  databaseSize: "256 MB",
  databaseSizeBytes: 268435456,
  tableCount: 15,
  indexCount: 30,
};

const defaultPerformance: PerformanceMetrics = {
  cacheHitRatio: 99.2,
  transactionsPerSecond: 120,
  queriesPerSecond: 350,
  bufferPoolUsage: 45.5,
  deadlocks: 0,
};

const defaultMonitoringData: MonitoringData = {
  timestamp: new Date(),
  overview: defaultOverview,
  performance: defaultPerformance,
  slowQueries: [],
  activeSessions: [],
};

/**
 * A minimal valid Create Table grammar for fixtures whose test reaches a create gate (#1822). Not any engine's: a test
 * that asserts an engine's emitted SQL imports that engine's own constant instead.
 */
export const TEST_CREATE_TABLE_SPEC: CreateTableSpec = {
  autoIncrement: { clause: "INTEGER PRIMARY KEY" },
  columnConstraints: true,
  keyType: "INTEGER",
  types: ["INTEGER", "TEXT"],
};

const defaultCapabilities: ProviderCapabilities = {
  queryLanguage: "sql",
  supportsExplain: true,
  supportsExternalQueryLimiting: true,
  createTable: TEST_CREATE_TABLE_SPEC,
  supportsInlineRowEdit: true,
  supportsMaintenance: true,
  maintenanceOperations: ["vacuum", "analyze", "reindex"],
  supportsConnectionString: true,
  defaultPort: 5432,
  schemaRefreshPattern: "(?:CREATE|ALTER|DROP|TRUNCATE)\\s",
};

const defaultLabels: ProviderLabels = {
  entityName: "Table",
  entityNamePlural: "Tables",
  rowName: "Row",
  rowNamePlural: "Rows",
  selectAction: "SELECT * FROM",
  generateAction: "Generate SQL",
  analyzeAction: "Analyze",
  vacuumAction: "Vacuum",
  searchPlaceholder: "Search tables...",
  analyzeGlobalLabel: "Analyze All",
  analyzeGlobalTitle: "Analyze All Tables",
  analyzeGlobalDesc: "Update statistics for all tables",
  vacuumGlobalLabel: "Vacuum All",
  vacuumGlobalTitle: "Vacuum All Tables",
  vacuumGlobalDesc: "Reclaim storage for all tables",
};

export interface MockProviderOverrides {
  type?: DatabaseProvider["type"];
  config?: DatabaseConnection;
  connected?: boolean;
  queryResult?: QueryResult;
  containers?: Container[];
  counts?: Record<string, KindCount>;
  objects?: DatabaseObject[];
  objectDetails?: ObjectDetailBatch;
  health?: HealthInfo;
  monitoring?: MonitoringData;
  capabilities?: Partial<ProviderCapabilities>;
  labels?: Partial<ProviderLabels>;
  maintenanceResult?: MaintenanceResult;
  prepareQueryResult?: PreparedQuery;
  overview?: DatabaseOverview;
  performance?: PerformanceMetrics;
  slowQueries?: SlowQueryStats[];
  activeSessions?: ActiveSessionDetails[];
  tableStats?: TableStats[];
  indexStats?: IndexStats[];
  storageStats?: StorageStats[];
}

/**
 * A provider double: the session a test drives and reads back, each member a mock answering what `overrides` states.
 * A route or core test serves it as a provider package's session (`mockProviderImpl`, `servingMockProvider`), the one
 * path every engine takes since LibreDB, the last legacy engine, moved into its provider package (#3182): the package's
 * committed record, grants and catalog entry stay its own, and only its session is the double. A test of the legacy
 * bridge's own mechanics hands it to the bridge directly; those tests go with the legacy machinery in M18a (backlog
 * PP398). Its `type` is `libredb` unless the overrides name another.
 */
export function createMockProvider(overrides: MockProviderOverrides = {}): DatabaseProvider {
  let connected = overrides.connected ?? false;

  return {
    type: overrides.type ?? "libredb",
    config: overrides.config ?? {
      id: "mock-1",
      name: "Mock DB",
      type: "libredb",
      host: "localhost",
      port: 5432,
      database: "mockdb",
      createdAt: new Date(),
    },
    connect: mock(async () => {
      connected = true;
    }),
    disconnect: mock(async () => {
      connected = false;
    }),
    isConnected: mock(() => connected),
    query: mock(async () => overrides.queryResult ?? mockSelectResult),
    listContainers: mock(async () => overrides.containers ?? []),
    countObjects: mock(async () => overrides.counts ?? {}),
    listObjects: mock(async () => overrides.objects ?? []),
    describeObject: mock(async (path: readonly string[]) => ({ path, columns: [], indexes: [], foreignKeys: [] })),
    describeObjects: mock(async () => overrides.objectDetails ?? { details: [] }),
    getHealth: mock(async () => overrides.health ?? defaultHealthInfo),
    getMonitoringData: mock(async () => overrides.monitoring ?? defaultMonitoringData),
    getOverview: mock(async () => overrides.overview ?? defaultOverview),
    getPerformanceMetrics: mock(async () => overrides.performance ?? defaultPerformance),
    getSlowQueries: mock(async () => overrides.slowQueries ?? []),
    getActiveSessions: mock(async () => overrides.activeSessions ?? []),
    getTableStats: mock(async () => overrides.tableStats ?? []),
    getIndexStats: mock(async () => overrides.indexStats ?? []),
    getStorageStats: mock(async () => overrides.storageStats ?? []),
    runMaintenance: mock(
      async () => overrides.maintenanceResult ?? { success: true, executionTime: 100, message: "OK" },
    ),
    validate: mock(() => {}),
    getCapabilities: mock(() => ({ ...defaultCapabilities, ...overrides.capabilities })),
    getLabels: mock(() => ({ ...defaultLabels, ...overrides.labels })),
    prepareQuery: mock(
      (query: string) =>
        overrides.prepareQueryResult ?? {
          query: `${query} LIMIT 50`,
          wasLimited: true,
          limit: 50,
          offset: 0,
        },
    ),
  };
}

/**
 * A stated answer of the double's `query` as the contract's execute answer: each result set (`resultSets`, or the
 * answer itself where it states none) one result whose columns are its fields, with its declared column types, and
 * whose rows hold each row object's values in the order of the fields, as sparse rows, so a field a row object lacks is
 * a member the answered row lacks; its documents' texts, its warnings, its statement figures and its time. It states no
 * page applied: Studio pages the statement where the record says Studio writes the bound, and the double answers the
 * rows it is stated to answer. A stated `pagination.wasLimited`, a bound the engine applied itself, is the answer's
 * `boundApplied`.
 */
function executeAnswerOf(result: QueryResult): ExecuteAnswer {
  const sets = result.resultSets ?? [result];
  return {
    // oxlint-disable-next-line no-map-spread -- the SDK freezes each source it makes, so the texts go on a copy of it.
    results: sets.map((set) => ({
      ...sparseRowsSource(
        set.fields.map((name) => {
          const type = set.columnTypes?.[name];
          return type === undefined ? { name } : { name, type };
        }),
        set.rows.map((row) => set.fields.map((name) => row[name])),
        set === result ? result.rowCount : set.rows.length,
      ),
      // The texts, only where the answer has them.
      ...(set === result && result.jsonTexts !== undefined && { jsonTexts: result.jsonTexts }),
    })),
    warnings: [...(result.warnings ?? [])],
    executionTimeMs: result.executionTime,
    pageApplied: false,
    ...(result.stats === undefined ? {} : { stats: result.stats }),
    ...(result.pagination?.wasLimited === true ? { boundApplied: true } : {}),
  };
}

/** The double's `getPoolStats`, where a test states one: `DatabaseProvider` does not declare it. */
function poolReaderOf(provider: DatabaseProvider): (() => PoolStats | Promise<PoolStats>) | undefined {
  return (provider as { getPoolStats?: () => PoolStats | Promise<PoolStats> }).getPoolStats;
}

/** The double's `inventoryNeedsConfiguration`, where a test states one: `DatabaseProvider` does not declare it. */
function configurationAskerOf(provider: DatabaseProvider): (() => Promise<string | undefined>) | undefined {
  return (provider as { inventoryNeedsConfiguration?: () => Promise<string | undefined> }).inventoryNeedsConfiguration;
}

/** Whether the double holds a transaction session: it states begin, commit and rollback. */
function isTransactionProvider(provider: unknown): provider is TransactionProvider {
  return (
    typeof provider === "object" &&
    provider !== null &&
    "beginTransaction" in provider &&
    "commitTransaction" in provider &&
    "rollbackTransaction" in provider
  );
}

/**
 * The double as a transaction session, where it holds one (`isTransactionProvider`).
 *
 * @throws {Error} When it holds none: the session withdrew `console.transaction`, so the call is never sent.
 */
function transactionalOf(provider: DatabaseProvider): TransactionProvider {
  if (!isTransactionProvider(provider))
    throw new Error("the provider double holds no transaction session: a withdrawn call");
  return provider;
}

/** The session state the double's transaction session reports. */
function sessionStateOf(provider: TransactionProvider): "in-transaction" | "not-in-transaction" {
  return provider.isInTransaction() ? "in-transaction" : "not-in-transaction";
}

/** The double's `cancelQuery`, where a test states one. */
function cancellerOf(provider: DatabaseProvider): ((runId: string) => Promise<boolean>) | undefined {
  return (provider as { cancelQuery?: (runId: string) => Promise<boolean> }).cancelQuery;
}

/**
 * The implementation a provider package serves over `provider`: its open connects the double and answers it as the
 * session's handle, with a refinement that withdraws the transaction where the double holds no transaction session
 * (`isTransactionProvider`), its cancel where it states no `cancelQuery` and its scope end where it states no
 * `endOpenQueryTransaction`, as a package whose session cannot
 * answer a call withdraws it; its close disconnects it, its health read is the double's `getHealth`, its console execute sends
 * the statement, the bound parameters, the run's id and the scope to the double's `query` (the legacy signature's
 * order) and answers its result (`executeAnswerOf`), a statement inside the transaction its `queryInTransaction` with
 * the session state after it; its transaction calls are the double's begin, commit and rollback, each answering the
 * state `isInTransaction` reports; its cancel is the double's `cancelQuery` of the run's id; its scope
 * end is the double's `endOpenQueryTransaction` of the scope; its tree reads are the double's `listContainers`,
 * `countObjects`, `listObjects`, `describeObject` and `describeObjects`, a top-level containers read answering no
 * container and the reason where the double's `inventoryNeedsConfiguration` answers one; its source read is the
 * double's `readObjectSource`; its maintenance run and preview are the double's `runMaintenance` and
 * `previewMaintenance`, its monitoring panels the double's panel members (`readPanel`) and its pool statistics its
 * `getPoolStats`, a preview and a pool statistics read withdrawn where the double states none. A withdrawn call is never sent, so each of
 * those members fails naming the double if it is. Every
 * error the double raises passes as the same value, so a test states a package's own failure with the SDK's
 * `providerError`, and any other value is a package defect, as it is for every package.
 */
export function mockProviderImpl(provider: DatabaseProvider): ProviderImpl<DatabaseProvider> {
  return {
    open: async (): Promise<OpenAnswer<DatabaseProvider>> => {
      await provider.connect();
      return {
        handle: provider,
        refine: {
          calls: {
            console: {
              ...(cancellerOf(provider) === undefined ? { cancel: "not-offered" } : {}),
              ...(provider.endOpenQueryTransaction === undefined ? { endScope: "not-offered" } : {}),
              ...(isTransactionProvider(provider) ? {} : { transaction: "not-offered" }),
            },
            maintenance: { preview: provider.previewMaintenance === undefined ? "not-offered" : "offered" },
            monitoring: { poolStats: poolReaderOf(provider) === undefined ? "not-offered" : "offered" },
          },
        },
      };
    },
    close: (handle) => handle.disconnect(),
    health: (handle) => handle.getHealth(),
    console: {
      execute: async (handle, request: ExecuteRequest) => {
        const params = request.params === undefined ? undefined : [...request.params];
        if (Object.hasOwn(request, "transaction")) {
          const transactional = transactionalOf(handle);
          return {
            ...executeAnswerOf(await transactional.queryInTransaction(request.statement, params)),
            sessionState: sessionStateOf(transactional),
          };
        }
        return executeAnswerOf(await handle.query(request.statement, params, request.runId, request.scope));
      },
      cancel: async (handle, request) => {
        const cancelQuery = cancellerOf(handle);
        if (cancelQuery === undefined) throw new Error("the provider double states no cancelQuery: a withdrawn call");
        return { cancelled: await cancelQuery.call(handle, request.runId) };
      },
      endScope: async (handle, request) => {
        if (handle.endOpenQueryTransaction === undefined) {
          throw new Error("the provider double states no endOpenQueryTransaction: a withdrawn call");
        }
        return { openTransaction: await handle.endOpenQueryTransaction(request.scope) };
      },
      transaction: async (handle, request) => {
        const transactional = transactionalOf(handle);
        if (request.action === "begin") {
          const opened = await transactional.beginTransaction({
            requireReportedState: request.requireReportedState === true,
          });
          return {
            sessionState: sessionStateOf(transactional),
            ...(opened ? { stateReported: opened.stateReported } : {}),
          };
        }
        if (request.action === "commit") await transactional.commitTransaction();
        if (request.action === "rollback") await transactional.rollbackTransaction();
        return { sessionState: sessionStateOf(transactional) };
      },
    },
    objects: {
      tree: async (handle, request: TreeRequest): Promise<TreeAnswer> => {
        switch (request.action) {
          case "containers": {
            const needsConfiguration =
              request.parent === undefined ? await configurationAskerOf(handle)?.call(handle) : undefined;
            if (needsConfiguration !== undefined) return { containers: [], needsConfiguration };
            return { containers: await handle.listContainers(request.parent) };
          }
          case "count":
            return { counts: await handle.countObjects(request.container) };
          case "list":
            return { objects: await handle.listObjects(request.container, request.kind) };
          case "describe":
            return { detail: await handle.describeObject(request.path, request.kind) };
          case "describeMany":
            return await handle.describeObjects(
              request.container,
              request.kind,
              request.limit,
              request.defaultSql === undefined ? undefined : { defaultSql: true },
            );
        }
      },
      source: async (handle, request) => {
        if (handle.readObjectSource === undefined) {
          throw new Error("the provider double states no readObjectSource: a withdrawn call");
        }
        return await handle.readObjectSource(request.path, request.kind);
      },
    },
    maintenance: {
      run: (handle, request) => handle.runMaintenance(request.operation, request.target, request.container),
      preview: async (handle, request) => {
        if (handle.previewMaintenance === undefined) {
          throw new Error("the provider double states no previewMaintenance: a withdrawn call");
        }
        return await handle.previewMaintenance(request.operation, [...request.path]);
      },
    },
    monitoring: {
      panel: (handle, request) => readPanel(handle, request),
      poolStats: async (handle) => {
        const getPoolStats = poolReaderOf(handle);
        if (getPoolStats === undefined) throw new Error("the provider double states no getPoolStats: a withdrawn call");
        return await getPoolStats.call(handle);
      },
    },
  };
}

/**
 * The catalog serving the bundled package of the key `directory` with its implementation `impl`, by default the
 * double's (`mockProviderImpl`): the package's manifest, register row and record are the committed ones, and its
 * session is the double, opened through the real host core by the factory's package open.
 */
export function servingMockProvider(
  provider: DatabaseProvider,
  directory: string,
  impl: ProviderImpl<DatabaseProvider> = mockProviderImpl(provider),
): Promise<ServerCatalog> {
  return servingCommittedPackageOver(directory, impl as ProviderImpl<unknown>);
}

/**
 * The targets the caller facades run on, each over a session of a committed package (`servingMockProvider`), by
 * default PostgreSQL's, opened for one double: PostgreSQL's record offers nearly every call a facade makes (every
 * monitoring panel, maintenance runs, transactions), and Milvus's a maintenance preview; the manifest, grants and record
 * are the package's own and only its session the double. A facade's
 * cases read a legacy provider's bridged target (`provider*Target` in src/lib/api/session-target.ts) before LibreDB, the
 * last legacy engine, moved into its provider package (#3182); a package session's target is the one every engine's
 * route builds now, and the bridge's own targets go with the legacy machinery in M18a (backlog PP398).
 */
export interface MockProviderSessions {
  /** The catalog serving the package over the double each open is handed: the file installs it. */
  readonly catalog: ServerCatalog;
  /** The engine's record in that catalog. */
  readonly record: EngineRecord;
  /** The connection a session over `provider` is opened for (`connectionOf` with the engine's type). */
  connectionOf(provider: DatabaseProvider): DatabaseConnection;
  /**
   * The cache entry of a session opened over `provider` for its connection (`connectionOf`), through the factory's one
   * open function and the host core, as an editor's open answers one.
   */
  entryOf(provider: DatabaseProvider): Promise<MockProviderEntry>;
  console(provider: DatabaseProvider): Promise<ConsoleTarget>;
  monitoring(provider: DatabaseProvider): Promise<MonitoringTarget>;
  maintenance(provider: DatabaseProvider): Promise<MaintenanceTarget>;
  tree(provider: DatabaseProvider): Promise<TreeTarget>;
  source(provider: DatabaseProvider): Promise<SessionTarget<ObjectsSession>>;
}

/** An entry `MockProviderSessions.entryOf` opened, with the connection it was opened for. */
export interface MockProviderEntry {
  readonly entry: TargetEntry;
  readonly connection: DatabaseConnection;
  readonly opened: OpenedPackageSession;
}

/**
 * The statement timeout a session over `provider` runs under: the double's own `config.queryTimeout`, else Studio's
 * default, as its connection (`connectionOf`) states it to the target.
 */
export function statementTimeoutOf(provider: Pick<DatabaseProvider, "config">): number {
  return provider.config.queryTimeout ?? DEFAULT_QUERY_TIMEOUT;
}

/**
 * The connection a session over `provider` is opened for: the double's own connection with the engine's type `type`,
 * PostgreSQL's by default, so a statement timeout the double's `config.queryTimeout` states is the target's
 * (`connectionStatementTimeout`).
 */
export function connectionOf(
  provider: DatabaseProvider,
  type: DatabaseConnection["type"] = "postgres",
): DatabaseConnection {
  return { ...provider.config, type };
}

/**
 * The sessions of `MockProviderSessions` of the engine `type` served by the bundled package of the key
 * `directory`: one catalog, whose implementation opens over the double the latest `entryOf` was handed, so
 * every later call of that session reads that double.
 */
export async function mockProviderSessions(
  directory = "provider-postgres",
  type: DatabaseConnection["type"] = "postgres",
): Promise<MockProviderSessions> {
  let current: DatabaseProvider | undefined;
  const catalog = await servingCommittedPackageOver(directory, {
    ...mockProviderImpl(createMockProvider()),
    open: (ctx) => {
      if (current === undefined) throw new Error("no case handed the double this session opens over");
      return mockProviderImpl(current).open(ctx);
    },
  } as ProviderImpl<unknown>);
  const record = catalog.engines.get(type);
  if (record === undefined) throw new Error(`the catalog serves no ${type} record`);
  async function entryOf(provider: DatabaseProvider): Promise<MockProviderEntry> {
    current = provider;
    const connection = connectionOf(provider, type);
    const within = { deadline: Date.now() + 60_000, signal: new AbortController().signal };
    const opened = await openEngineOnce(connection, record as EngineRecord, {}, within, 60_000);
    const entry: TargetEntry = {
      opened,
      engine: record as EngineRecord,
      lastUsed: Date.now(),
      running: 0,
    };
    return { entry, connection, opened };
  }
  return {
    catalog,
    record,
    connectionOf: (provider) => connectionOf(provider, type),
    entryOf,
    console: async (provider) => {
      const { entry, connection } = await entryOf(provider);
      return entryConsoleTarget(entry, connection);
    },
    monitoring: async (provider) => {
      const { entry, connection } = await entryOf(provider);
      return entryMonitoringTarget(entry, connection);
    },
    maintenance: async (provider) => {
      const { entry, connection, opened } = await entryOf(provider);
      return await packageMaintenanceOpening(entry, opened, connection).target();
    },
    tree: async (provider) => {
      const { entry, connection } = await entryOf(provider);
      return entryTreeTarget(entry, connection);
    },
    source: async (provider) => {
      const { entry, connection } = await entryOf(provider);
      return entrySourceTarget(entry, connection);
    },
  };
}
