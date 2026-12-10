/**
 * The record as Studio's host reaches it, for the package's tests: a view of one connection in the legacy provider's
 * own words, over either the implementation itself or the record served through the SDK's `serve`, which is what
 * Studio's host does with it (each request checked against the manifest before the package is called, every value
 * through the value codec). A ported test reads as the legacy one did: `connect` opens a session, `query` runs a
 * console execute, and each tree and panel call is the record's call of the same name. The InfluxDB package's served
 * helper, on BigQuery's one engine.
 *
 * Every call is handed a fresh context whose deadline is the connection's statement timeout from now, the environment
 * the test states read through the manifest's declared names (`envReader`), and the egress service the test hands
 * (absent: one that answers the runtime's own lookup for every host). An answer is read back into the legacy shape
 * (`legacyResult`), and a refusal is thrown as the package's own failure that `toThrown` installed as its cause, so a
 * test still asks for its class.
 */
import {
  type ActiveSessionDetails,
  type CallContext,
  type DatabaseObject,
  type DatabaseOverview,
  defineProvider,
  encodedRowBytes,
  envReader,
  type ExecuteAnswer,
  type HealthInfo,
  type KindCount,
  type MonitoringPanelAnswer,
  type MonitoringPanelRequest,
  type ObjectDetail,
  type ObjectDetailBatch,
  type OpenContext,
  type OpenPolicy,
  type PerformanceMetrics,
  type ProviderImpl,
  type SlowQueryStats,
  type SocketEgress,
  type StorageStats,
  type TableStats,
  type TreeAnswerOf,
  type TreeRequest,
  type Warning,
} from "@libredb/provider-sdk/calls";
import { PROVIDER_ERROR_KEY } from "@libredb/provider-sdk/errors";
import type { EnvDeclaration } from "@libredb/provider-sdk/manifest";
import { serve } from "@libredb/provider-sdk/testing";
import manifest from "../../libredb-provider.json" with { type: "json" };
import { BigQueryFailure } from "../../src/errors";
import { BIGQUERY_FUNCTIONS } from "../../src/functions";
import { passThroughEgress } from "./egress";

/** A browser-sent editor connection: neither managed nor a literal seed-file row. */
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
  /** The connection's fields: `database` the project id, `schema` the default dataset, `password`, `location`. */
  readonly connection?: Readonly<Record<string, string>>;
  readonly policy?: Partial<OpenPolicy>;
  /** The environment the call's declared reader answers: only the manifest's names are read. */
  readonly env?: Readonly<Record<string, string>>;
  /** The egress service every call is handed; null for none. Absent: one that answers the runtime's resolver. */
  readonly socketEgress?: SocketEgress | null;
  /** The statement timeout the open is handed, and every call's deadline from its start. */
  readonly statementTimeoutMs?: number;
}

function egressOf(opening: Opening): SocketEgress | null {
  return opening.socketEgress === undefined ? passThroughEgress() : opening.socketEgress;
}

/** A call's context: the statement timeout from now, the declared environment and the egress service. */
function callContext(opening: Opening = {}, egress: SocketEgress | null = egressOf(opening)): CallContext {
  const deadlineMs = opening.statementTimeoutMs ?? DEFAULT_QUERY_TIMEOUT_MS;
  return {
    deadline: Date.now() + deadlineMs,
    signal: AbortSignal.timeout(deadlineMs + 1_000),
    env: envReader(manifest.runtime.env as readonly EnvDeclaration[], (name) => opening.env?.[name]),
    ...(egress === null ? {} : { socketEgress: egress }),
  };
}

/** The open context of `opening`, as Studio's host builds it for a package engine. */
function openContext(opening: Opening = {}, egress: SocketEgress | null = egressOf(opening)): OpenContext {
  return {
    ...callContext(opening, egress),
    engine: "bigquery",
    connectionId: "bigquery-test",
    connection: { ...opening.connection },
    egress: { blocksPrivateHosts: false, source: "default" },
    trust: { certificates: [] },
    policy: { ...EDITOR, ...opening.policy },
    ...(opening.statementTimeoutMs === undefined ? {} : { statementTimeoutMs: opening.statementTimeoutMs }),
  };
}

/** The served record over `impl`, with the package's function table: what Studio's host calls. */
export function served(impl: ProviderImpl<unknown>): ProviderImpl<unknown> {
  return serve(defineProvider(manifest, impl, BIGQUERY_FUNCTIONS)) as ProviderImpl<unknown>;
}

/** The kind and the message of a refusal, as the host reads them: the own record alone. */
function refusalOf(error: unknown): { readonly kind: unknown; readonly message: string } {
  if (!(error instanceof Error)) throw new Error(`expected an Error, got ${String(error)}`);
  const record = Object.getOwnPropertyDescriptor(error, PROVIDER_ERROR_KEY)?.value as
    | { readonly kind?: unknown }
    | undefined;
  return { kind: record?.kind, message: error.message };
}

/** The package's own failure a refusal carries as its cause, as `toThrown` installs it; anything else as itself. */
function ownError(error: unknown): unknown {
  const cause = error instanceof Error ? (error as { readonly cause?: unknown }).cause : undefined;
  return cause instanceof BigQueryFailure && refusalOf(error).kind === cause.kind ? cause : error;
}

/** `promise`, a refusal rethrown as the package's own failure it carries. */
async function own<T>(promise: Promise<T> | undefined): Promise<T> {
  if (promise === undefined) throw new Error("the call is not served");
  try {
    return await promise;
  } catch (error) {
    throw ownError(error);
  }
}

/** One result in the legacy provider's shape: its fields, keyed rows, column types and warnings. */
export interface LegacyResult {
  readonly fields: readonly string[];
  readonly rows: readonly Record<string, unknown>[];
  readonly rowCount: number;
  readonly executionTime: number;
  readonly columnTypes?: Readonly<Record<string, string>>;
  readonly warnings?: readonly Warning[];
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
  };
}

/** One connection to a record, in the legacy provider's words. */
export interface LegacyView {
  connect(): Promise<void>;
  isConnected(): boolean;
  disconnect(): Promise<void>;
  /** The open session's handle, for a test that reads the session's own state. */
  handle(): unknown;
  query(text: string, params?: unknown[]): Promise<LegacyResult>;
  listContainers(parent?: readonly string[]): Promise<readonly unknown[]>;
  countObjects(container: readonly string[]): Promise<Readonly<Record<string, KindCount>>>;
  listObjects(container: readonly string[], kind: string): Promise<readonly DatabaseObject[]>;
  describeObject(path: readonly string[], kind: string): Promise<ObjectDetail>;
  describeObjects(container: readonly string[], kind: string, limit?: number): Promise<ObjectDetailBatch>;
  getOverview(): Promise<DatabaseOverview>;
  getPerformanceMetrics(): Promise<PerformanceMetrics>;
  getSlowQueries(options?: { limit?: number }): Promise<readonly SlowQueryStats[]>;
  getActiveSessions(options?: { limit?: number }): Promise<readonly ActiveSessionDetails[]>;
  getTableStats(options?: { schema?: string }): Promise<readonly TableStats[]>;
  getStorageStats(): Promise<readonly StorageStats[]>;
  /** A panel by its request, for a test of what the host or the package refuses. */
  panel(request: MonitoringPanelRequest): Promise<MonitoringPanelAnswer>;
  getHealth(): Promise<HealthInfo>;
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
  const tree = (request: TreeRequest) => own(record.objects?.tree?.(session(), request, ctx()));
  const panel = (request: MonitoringPanelRequest) => own(record.monitoring?.panel?.(session(), request, ctx()));
  return {
    async connect() {
      const answer = await own(record.open(openContext(opening, egress)));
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
    query: async (text, params) =>
      legacyResult(
        await own(
          record.console.execute(
            session(),
            { statement: text, page: { unlimited: true }, ...(params === undefined ? {} : { params }) },
            ctx(),
          ),
        ),
      ),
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
      (
        (await panel({
          panel: "tables",
          ...(options.schema === undefined ? {} : { schema: options.schema }),
        })) as { tables: TableStats[] }
      ).tables,
    getStorageStats: async () => ((await panel({ panel: "storage" })) as { storage: StorageStats[] }).storage,
    panel,
    getHealth: () => own(record.health(session(), ctx())),
  };
}
