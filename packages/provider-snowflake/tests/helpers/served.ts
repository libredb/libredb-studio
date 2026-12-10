/**
 * The record as Studio's host reaches it, for the package's tests: a view of one connection in the legacy provider's
 * own words, over either the implementation itself or the record served through the SDK's `serve`, which is what
 * Studio's host does with it (each request checked against the manifest before the package is called, every value
 * through the value codec). A ported test reads as the legacy one did: `connect` opens a session, `query` runs a
 * console execute, `cancelQuery` the console's cancel, `connectWarnings` Test Connection's check, and each tree and
 * panel call is the record's call of the same name. The BigQuery package's served helper, on Snowflake's one engine.
 *
 * Every call is handed a fresh context whose deadline is the connection's statement timeout from now, plus the
 * connect budget on the open, an environment reader of no name, since the manifest declares none, and the egress
 * service the test hands (absent: one that answers the runtime's own lookup for every host). An answer is read back
 * into the legacy shape (`legacyResult`); a refusal is thrown as it arrives, the record's error, whose kind `kindOf`
 * reads as Studio's core does.
 */
import {
  type ActiveSessionDetails,
  type CallContext,
  type Container,
  type DatabaseObject,
  type DatabaseOverview,
  defineProvider,
  encodedRowBytes,
  envReader,
  type ExecuteAnswer,
  type HealthInfo,
  type IndexStats,
  type KindCount,
  type MonitoringPanelAnswer,
  type MonitoringPanelRequest,
  type ObjectDetail,
  type ObjectDetailBatch,
  type ObjectSourceDocument,
  type OpenContext,
  type OpenPolicy,
  type PerformanceMetrics,
  type ProviderImpl,
  type SlowQueryStats,
  type SocketEgress,
  type StorageStats,
  type TableStats,
  type TestConnectionCheckAnswer,
  type TreeAnswerOf,
  type TreeRequest,
  type Warning,
} from "@libredb/provider-sdk/calls";
import { PROVIDER_ERROR_KEY } from "@libredb/provider-sdk/errors";
import { serve } from "@libredb/provider-sdk/testing";
import manifest from "../../libredb-provider.json" with { type: "json" };
import { SNOWFLAKE_FUNCTIONS } from "../../src/connection";
import { passThroughEgress } from "./egress";

/** A browser-sent editor connection. */
const EDITOR: OpenPolicy = Object.freeze({
  readOnly: false,
  sendsStatements: true,
  allowExternalFileAccess: false,
  refuseWrites: false,
  managed: false,
  literalSeedFile: false,
});

/** Studio's default query timeout, which bounded every legacy run where the connection set none. */
const DEFAULT_QUERY_TIMEOUT_MS = 60_000;

/** What an open is handed. */
export interface Opening {
  /** The connection's fields, as the dialog or a seed writes them. */
  readonly connection?: Readonly<Record<string, unknown>>;
  /** The egress service every call is handed; null for none. Absent: one that answers the runtime's resolver. */
  readonly socketEgress?: SocketEgress | null;
  /** The statement timeout the open is handed, and every call's deadline from its start. */
  readonly statementTimeoutMs?: number;
}

function egressOf(opening: Opening): SocketEgress | null {
  return opening.socketEgress === undefined ? passThroughEgress() : opening.socketEgress;
}

/** A call's context: the statement timeout (plus `extraMs`) from now, the declared environment and the egress. */
function callContext(opening: Opening, egress: SocketEgress | null, signal?: AbortSignal, extraMs = 0): CallContext {
  const deadlineMs = (opening.statementTimeoutMs ?? DEFAULT_QUERY_TIMEOUT_MS) + extraMs;
  const timeout = AbortSignal.timeout(deadlineMs + 1_000);
  return {
    deadline: Date.now() + deadlineMs,
    signal: signal === undefined ? timeout : AbortSignal.any([signal, timeout]),
    // The manifest declares no environment, so the reader answers no name.
    env: envReader(undefined, () => undefined),
    ...(egress === null ? {} : { socketEgress: egress }),
  };
}

/** The open context of `opening`, as Studio's host builds it for a package engine, its deadline the connect budget. */
function openContext(opening: Opening, egress: SocketEgress | null, signal?: AbortSignal): OpenContext {
  return {
    ...callContext(opening, egress, signal, manifest.engines[0].connection.connectBudgetMs),
    engine: "snowflake",
    connectionId: "snowflake-test",
    connection: { ...opening.connection } as OpenContext["connection"],
    egress: { blocksPrivateHosts: false, source: "default" },
    trust: { certificates: [] },
    policy: EDITOR,
    ...(opening.statementTimeoutMs === undefined ? {} : { statementTimeoutMs: opening.statementTimeoutMs }),
  };
}

/** The served record over `impl`, its function table beside it: what Studio's host calls. */
export function served(impl: ProviderImpl<unknown>): ProviderImpl<unknown> {
  return serve(defineProvider(manifest, impl, SNOWFLAKE_FUNCTIONS)) as ProviderImpl<unknown>;
}

/** The kind of a refusal, as Studio's core reads it: the record `toThrown` put on the error, by its own key. */
export function kindOf(error: unknown): unknown {
  if (!(error instanceof Error)) throw new Error(`expected an Error, got ${String(error)}`);
  return (Object.getOwnPropertyDescriptor(error, PROVIDER_ERROR_KEY)?.value as { readonly kind?: unknown } | undefined)
    ?.kind;
}

/** One result in the legacy provider's shape: its fields, keyed rows, column types and warnings, and its cut. */
export interface LegacyResult {
  readonly fields: readonly string[];
  readonly rows: readonly Record<string, unknown>[];
  readonly rowCount: number;
  readonly executionTime: number;
  readonly columnTypes?: Readonly<Record<string, string>>;
  readonly warnings?: readonly Warning[];
  readonly boundApplied?: true;
}

/** The one result of an execute answer, read back into the legacy provider's result shape. */
async function legacyResult(answer: ExecuteAnswer): Promise<LegacyResult> {
  const [result] = answer.results;
  if (result === undefined || answer.results.length !== 1) throw new Error("expected exactly one result");
  const fields = result.columns.map((column) => column.name);
  const batch = await result.next({ maxRows: 1_000_000, maxBytes: 256 * 1024 * 1024, measure: encodedRowBytes });
  await result.close();
  const rows = batch.rows.map((row) => Object.fromEntries(fields.map((name, index) => [name, row[index]])));
  const typed = result.columns.filter((column) => column.type !== undefined);
  return {
    fields,
    rows,
    rowCount: result.rowCount ?? rows.length,
    executionTime: answer.executionTimeMs,
    ...(typed.length === 0 ? {} : { columnTypes: Object.fromEntries(typed.map((c) => [c.name, c.type as string])) }),
    ...(answer.warnings.length === 0 ? {} : { warnings: answer.warnings.map((warning) => ({ ...warning })) }),
    ...(answer.boundApplied === true ? { boundApplied: true as const } : {}),
  };
}

/** One connection to a record, in the legacy provider's words. */
export interface LegacyView {
  /** Opens a session; `signal` stands for the caller going away while the open runs. */
  connect(signal?: AbortSignal): Promise<void>;
  isConnected(): boolean;
  disconnect(): Promise<void>;
  /** The open session's handle, for a test that reads the session's own state. */
  handle(): unknown;
  query(text: string, params?: unknown[], runId?: string): Promise<LegacyResult>;
  cancelQuery(runId: string): Promise<boolean>;
  /** Test Connection's check: the cautions it answers. */
  connectWarnings(): Promise<TestConnectionCheckAnswer["cautions"]>;
  listContainers(parent?: readonly string[]): Promise<readonly Container[]>;
  countObjects(container: readonly string[]): Promise<Readonly<Record<string, KindCount>>>;
  listObjects(container: readonly string[], kind: string): Promise<readonly DatabaseObject[]>;
  describeObject(path: readonly string[], kind: string): Promise<ObjectDetail>;
  describeObjects(container: readonly string[], kind: string, limit?: number): Promise<ObjectDetailBatch>;
  readObjectSource(path: readonly string[], kind: string): Promise<ObjectSourceDocument>;
  getOverview(): Promise<DatabaseOverview>;
  getPerformanceMetrics(): Promise<PerformanceMetrics>;
  getSlowQueries(options?: { limit?: number }): Promise<readonly SlowQueryStats[]>;
  getActiveSessions(options?: { limit?: number }): Promise<readonly ActiveSessionDetails[]>;
  getTableStats(options?: { schema?: string }): Promise<readonly TableStats[]>;
  getIndexStats(options?: { schema?: string }): Promise<readonly IndexStats[]>;
  getStorageStats(): Promise<readonly StorageStats[]>;
  /** A panel by its request, for a test of what the host or the package refuses. */
  panel(request: MonitoringPanelRequest): Promise<MonitoringPanelAnswer>;
  getHealth(): Promise<HealthInfo>;
}

/** `promise`, or a failure naming a call the record does not serve. */
function called<T>(promise: Promise<T> | undefined): Promise<T> {
  if (promise === undefined) throw new Error("the call is not served");
  return promise;
}

/**
 * One connection of `opening` to `record`, the implementation or the served record over it. The default limits of the
 * slow-query and session panels are the legacy methods' defaults, 20 and 50.
 */
export function legacyView(record: ProviderImpl<unknown>, opening: Opening = {}): LegacyView {
  let handle: unknown;
  let open = false;
  const egress = egressOf(opening);
  const ctx = () => callContext(opening, egress);
  const session = () => {
    if (!open) throw new Error("Provider is not connected");
    return handle;
  };
  const tree = (request: TreeRequest) => called(record.objects?.tree?.(session(), request, ctx()));
  const panel = (request: MonitoringPanelRequest) => called(record.monitoring?.panel?.(session(), request, ctx()));
  const schemaOf = (options: { schema?: string }) => (options.schema === undefined ? {} : { schema: options.schema });
  return {
    async connect(signal) {
      const answer = await record.open(openContext(opening, egress, signal));
      handle = answer.handle;
      open = true;
    },
    isConnected: () => open,
    async disconnect() {
      if (!open) return;
      open = false;
      await record.close(handle, ctx());
    },
    handle: session,
    query: async (text, params, runId) =>
      legacyResult(
        await record.console.execute(
          session(),
          {
            statement: text,
            page: { unlimited: true },
            ...(params === undefined ? {} : { params }),
            ...(runId === undefined ? {} : { runId }),
          },
          ctx(),
        ),
      ),
    cancelQuery: async (runId) => (await called(record.console.cancel?.(session(), { runId }, ctx()))).cancelled,
    connectWarnings: async () => (await called(record.testConnection?.check?.(session(), ctx()))).cautions,
    listContainers: async (parent) =>
      (
        (await tree({
          action: "containers",
          ...(parent === undefined ? {} : { parent }),
        })) as TreeAnswerOf<"containers">
      ).containers,
    countObjects: async (container) => ((await tree({ action: "count", container })) as TreeAnswerOf<"count">).counts,
    listObjects: async (container, kind) =>
      ((await tree({ action: "list", container, kind })) as TreeAnswerOf<"list">).objects,
    describeObject: async (path, kind) =>
      ((await tree({ action: "describe", path, kind })) as TreeAnswerOf<"describe">).detail,
    describeObjects: async (container, kind, limit) =>
      (await tree({
        action: "describeMany",
        container,
        kind,
        ...(limit === undefined ? {} : { limit }),
      })) as TreeAnswerOf<"describeMany">,
    readObjectSource: (path, kind) => called(record.objects?.source?.(session(), { path, kind }, ctx())),
    getOverview: async () => ((await panel({ panel: "overview" })) as { overview: DatabaseOverview }).overview,
    getPerformanceMetrics: async () =>
      ((await panel({ panel: "performance" })) as { performance: PerformanceMetrics }).performance,
    getSlowQueries: async (options = {}) =>
      ((await panel({ panel: "slowQueries", limit: options.limit ?? 20 })) as { slowQueries: SlowQueryStats[] })
        .slowQueries,
    getActiveSessions: async (options = {}) =>
      (
        (await panel({ panel: "activeSessions", limit: options.limit ?? 50 })) as {
          activeSessions: ActiveSessionDetails[];
        }
      ).activeSessions,
    getTableStats: async (options = {}) =>
      ((await panel({ panel: "tables", ...schemaOf(options) })) as { tables: TableStats[] }).tables,
    getIndexStats: async (options = {}) =>
      ((await panel({ panel: "indexes", ...schemaOf(options) })) as { indexes: IndexStats[] }).indexes,
    getStorageStats: async () => ((await panel({ panel: "storage" })) as { storage: StorageStats[] }).storage,
    panel,
    getHealth: () => record.health(session(), ctx()),
  };
}
