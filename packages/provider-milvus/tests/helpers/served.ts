/**
 * The record as Studio's host reaches it, for the package's tests: served through the SDK's `serve`, opened with an
 * editor's or an agent-mode policy, and every answer and refusal read as the host reads it.
 *
 * `servedProvider` is a view of one connection in the legacy provider's own words, so a ported test reads as the
 * legacy one did: `connect` opens a session, `query` runs a console execute, `queryReadOnly` a read-only execute, each
 * tree, Source and panel call is the record's call of the same name, and `runMaintenance` and `previewMaintenance` the
 * maintenance calls. Each call is handed a fresh context whose deadline is the connection's query timeout from now, as
 * the legacy provider bounded every call by it, and the egress service a test hands, each written on the test clock
 * (`CLOCK`) the record reads through its `now` seam. The clock stands still at the instant the latest context was
 * written (`mark`), which is the wall clock's then, so Studio's own check that a deadline has not passed reads it as
 * the host would; a deadline of whole seconds from that instant is the whole seconds the record gives its requests, and
 * no sentence a test reads names a figure that drifted with the wall clock. A context's signal is a real timer a
 * second longer than its deadline, so the record's own timer of the deadline ends a request first. An answer is read
 * back into the legacy shape (`legacyResult`), and a refusal is thrown as the package's own failure, or the SDK's
 * console refusal, that `toThrown` installed as its cause, so a test still asks for its class; `refusalOf` reads the
 * kind and the words the host reads.
 *
 * The record reaches the wire through its `loadWire` seam: `fakeWire` hands it the real connection reader and a client
 * a test built (tests/helpers/catalog-client.ts), counting each client it builds, and the real wire with a recording
 * transport (tests/helpers/wire.ts) is the record's own `transport` seam. The socket egress service is a stand-in, as
 * Studio's host hands its own on every call: `passThroughEgress` answers the runtime's own lookup for every host.
 */
import {
  type CallContext,
  type DatabaseObject,
  type DatabaseOverview,
  defineProvider,
  encodedRowBytes,
  envReader,
  type ExecuteAnswer,
  type HealthInfo,
  type IndexStats,
  type KindCount,
  type MaintenancePreview,
  type MaintenanceRunAnswer,
  type MonitoringPanelRequest,
  type ObjectDetail,
  type ObjectDetailBatch,
  type ObjectSourceDocument,
  type OpenAnswer,
  type OpenContext,
  type OpenPolicy,
  type ProviderImpl,
  type SocketEgress,
  type TableStats,
  type TlsSettings,
  type TreeAnswerOf,
  type TreeRequest,
  type TunnelFarEnd,
} from "@libredb/provider-sdk/calls";
import { RequestRefusal } from "@libredb/provider-sdk/console";
import { PROVIDER_ERROR_KEY } from "@libredb/provider-sdk/errors";
import { type ServedHandle, serve } from "@libredb/provider-sdk/testing";
import manifest from "../../libredb-provider.json" with { type: "json" };
import type { MilvusClient } from "../../src/client";
import type { MilvusConnectionOptions } from "../../src/connection-options";
import { MilvusFailure } from "../../src/errors";
import { MILVUS_FUNCTIONS } from "../../src/functions";
import { type MilvusSeams, type MilvusWire, milvusProviderImpl } from "../../src/provider";
import type { MilvusAgentBudget } from "../../src/read-only-budget";
import type { QueryResult } from "../../src/results";
import * as realWire from "../../src/wire";
import { passThroughEgress } from "./egress";

export const EDITOR: OpenPolicy = {
  readOnly: false,
  sendsStatements: true,
  allowExternalFileAccess: false,
  refuseWrites: false,
  managed: false,
  literalSeedFile: false,
};

/** The agent read-only profile's statement session. */
export const AGENT_STATEMENTS: OpenPolicy = { ...EDITOR, readOnly: true, sendsStatements: true };

/** The agent's read-only metadata session: the operations profile, which MCP's inspect_schema opens. */
export const AGENT_METADATA: OpenPolicy = { ...EDITOR, readOnly: true, sendsStatements: false };

/** A connection the user set read-only: the host hands its read-only mode as `refuseWrites`. */
export const READ_ONLY_CONNECTION: OpenPolicy = { ...EDITOR, refuseWrites: true };

/** Studio's default query timeout, which bounded every legacy call where the connection set none. */
const DEFAULT_QUERY_TIMEOUT_MS = 60_000;

/** A clock that stands at one instant until a context is written on it or a test moves it. */
export interface TestClock {
  now(): number;
  /** Stands the clock at the wall clock's now, and answers that instant: what a new context's deadline counts from. */
  mark(): number;
  advance(ms: number): void;
}

function testClock(): TestClock {
  let at = Date.now();
  return {
    now: () => at,
    mark() {
      at = Date.now();
      return at;
    },
    advance(ms) {
      at += ms;
    },
  };
}

/** The clock every context of this helper is written on. */
export const CLOCK: TestClock = testClock();

/** A call's context: `deadlineMs` from the clock's mark, the egress service a test hands (null for none). */
export function callContext(
  deadlineMs = DEFAULT_QUERY_TIMEOUT_MS,
  socketEgress: SocketEgress | null = null,
): CallContext {
  return {
    deadline: CLOCK.mark() + deadlineMs,
    // A second past the deadline, so a request's own timer of its deadline (`time.ts`) is what ends it here.
    signal: AbortSignal.timeout(Math.max(1, deadlineMs) + 1_000),
    env: envReader([], () => undefined),
    ...(socketEgress === null ? {} : { socketEgress }),
  };
}

/** What an open is handed. */
export interface Opening {
  readonly connection?: Readonly<Record<string, string | number>>;
  readonly tls?: TlsSettings;
  readonly tunnelFarEnd?: TunnelFarEnd;
  readonly seedId?: string;
  readonly policy?: OpenPolicy;
  /** The egress service every call is handed; null for none. Absent: one that answers the runtime's resolver. */
  readonly socketEgress?: SocketEgress | null;
  /** The legacy connection's query timeout: every call's deadline from its start. */
  readonly queryTimeout?: number;
}

/** The open context of `opening`, as Studio's host builds it for a package engine. */
export function openContext(opening: Opening = {}, egress: SocketEgress | null = passThroughEgress()): OpenContext {
  return {
    ...callContext(opening.queryTimeout ?? DEFAULT_QUERY_TIMEOUT_MS, egress),
    engine: "milvus",
    connectionId: "milvus-unit",
    connection: { host: "127.0.0.1", port: 19530, ...opening.connection },
    ...(opening.tls === undefined ? {} : { tls: opening.tls }),
    ...(opening.tunnelFarEnd === undefined ? {} : { tunnelFarEnd: opening.tunnelFarEnd }),
    ...(opening.seedId === undefined ? {} : { seedId: opening.seedId }),
    egress: { blocksPrivateHosts: false, source: "default" },
    trust: { certificates: [] },
    policy: opening.policy ?? EDITOR,
  };
}

/** The served record over `seams`, on the helper's clock unless the seams name another, and its function table. */
export function served(seams: MilvusSeams = {}) {
  return serve(
    defineProvider(
      manifest,
      milvusProviderImpl({ now: CLOCK.now, ...seams }) as ProviderImpl<unknown>,
      MILVUS_FUNCTIONS,
    ),
  );
}

/** A wire whose client is the one a test built, and the options and the count of every client the record built. */
export interface FakeWire {
  readonly loadWire: () => Promise<MilvusWire>;
  readonly opened: MilvusConnectionOptions[];
  readonly built: () => number;
}

/** The real wire's connection reader and error facts, with `client` as every client the record builds. */
export function fakeWire(client: MilvusClient): FakeWire {
  const opened: MilvusConnectionOptions[] = [];
  const wire: MilvusWire = {
    buildMilvusConnectionOptions: realWire.buildMilvusConnectionOptions,
    milvusErrorConnection: realWire.milvusErrorConnection,
    createGrpcMilvusClient: async (options) => {
      opened.push(options);
      return client;
    },
  };
  return { loadWire: async () => wire, opened, built: () => opened.length };
}

/** The kind, the outcome and the message of a refusal, as the host reads them: the own record property alone. */
export function refusalOf(error: unknown): {
  readonly kind: unknown;
  readonly outcome?: unknown;
  readonly reasonCode?: unknown;
  readonly message: string;
} {
  if (!(error instanceof Error)) throw new Error(`expected an Error, got ${String(error)}`);
  const record = Object.getOwnPropertyDescriptor(error, PROVIDER_ERROR_KEY)?.value as
    | { readonly kind?: unknown; readonly outcome?: unknown; readonly reasonCode?: unknown }
    | undefined;
  return {
    kind: record?.kind,
    ...(record?.outcome === undefined ? {} : { outcome: record.outcome }),
    ...(record?.reasonCode === undefined ? {} : { reasonCode: record.reasonCode }),
    message: error.message,
  };
}

/**
 * The package's own failure a refusal carries as its cause, as `toThrown` installs it, and the SDK's console refusal
 * it raised as the query kind; anything else as itself.
 */
function ownError(error: unknown): unknown {
  const cause = error instanceof Error ? (error as { readonly cause?: unknown }).cause : undefined;
  if (cause instanceof RequestRefusal && refusalOf(error).kind === "query") return cause;
  return cause instanceof MilvusFailure && refusalOf(error).kind === cause.kind ? cause : error;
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

/**
 * The one result of an execute answer, read back into the legacy provider's result shape. A result that states sparse
 * rows is read as Studio's host reads one: a row's `undefined` cell is a member the row lacks, measured as `null` and
 * left out of the keyed row, while a `null` cell stays a null member; any other result's `undefined` cell is refused by
 * the measure, as the host's pump refuses it.
 */
async function legacyResult(answer: ExecuteAnswer): Promise<QueryResult> {
  const [result] = answer.results;
  if (result === undefined || answer.results.length !== 1) throw new Error("expected exactly one result");
  const sparse = result.sparseRows === true;
  const fields = result.columns.map((column) => column.name);
  const measure = sparse
    ? (row: readonly unknown[]) => encodedRowBytes(row.map((cell) => (cell === undefined ? null : cell)))
    : encodedRowBytes;
  const batch = await result.next({ maxRows: 1_000_000, maxBytes: 256 * 1024 * 1024, measure });
  await result.close();
  const rows = batch.rows.map((row) => {
    const keyed: Record<string, unknown> = Object.create(null);
    fields.forEach((name, index) => {
      if (!(sparse && row[index] === undefined)) keyed[name] = row[index];
    });
    return keyed;
  });
  const columnTypes = Object.fromEntries(
    result.columns.flatMap((column) => (column.type === undefined ? [] : [[column.name, column.type]])),
  );
  const vectorColumns = Object.fromEntries(
    result.columns.flatMap((column) => (column.vector === undefined ? [] : [[column.name, column.vector]])),
  );
  return {
    fields,
    rows,
    rowCount: result.rowCount ?? rows.length,
    executionTime: answer.executionTimeMs,
    columnTypes,
    ...(sparse ? { sparseRows: true as const } : {}),
    ...(Object.keys(vectorColumns).length === 0 ? {} : { vectorColumns }),
    ...(answer.warnings.length === 0 ? {} : { warnings: answer.warnings.map(({ message }) => ({ message })) }),
    ...(answer.boundApplied === true
      ? {
          pagination: { limit: rows.length, offset: 0, hasMore: false, totalReturned: rows.length, wasLimited: true },
        }
      : {}),
  };
}

/** What a call rejected with. */
export async function rejection(promise: Promise<unknown> | undefined): Promise<unknown> {
  if (promise === undefined) throw new Error("the call is not served");
  return promise.then(
    (answer) => {
      throw new Error(`expected a refusal, got ${JSON.stringify(answer)}`);
    },
    (error: unknown) => error,
  );
}

/** One connection to the served record, in the legacy provider's words. */
export interface ServedProvider {
  readonly record: ReturnType<typeof served>;
  /** The open's answer, once connected. */
  opened(): OpenAnswer<ServedHandle>;
  connect(): Promise<void>;
  isConnected(): boolean;
  disconnect(): Promise<void>;
  query(text: string, queryId?: string): Promise<QueryResult>;
  /** The raw execute answer, for a test that reads what the host reads. */
  execute(text: string, queryId?: string): Promise<ExecuteAnswer>;
  queryReadOnly(statement: string, budget: MilvusAgentBudget, mode?: "execute" | "estimate-plan"): Promise<QueryResult>;
  cancelQuery(queryId: string): Promise<boolean>;
  listContainers(parent?: readonly string[]): Promise<TreeAnswerOf<"containers">["containers"]>;
  countObjects(container: readonly string[]): Promise<Readonly<Record<string, KindCount>>>;
  listObjects(container: readonly string[], kind: string): Promise<readonly DatabaseObject[]>;
  describeObject(path: readonly string[], kind: string): Promise<ObjectDetail>;
  describeObjects(container: readonly string[], kind: string, limit?: number): Promise<ObjectDetailBatch>;
  readObjectSource(path: readonly string[], kind: string): Promise<ObjectSourceDocument>;
  getHealth(): Promise<HealthInfo>;
  getOverview(): Promise<DatabaseOverview>;
  getTableStats(schema?: string): Promise<readonly TableStats[]>;
  getIndexStats(schema?: string): Promise<readonly IndexStats[]>;
  runMaintenance(operation: "load" | "release", target?: string, container?: string): Promise<MaintenanceRunAnswer>;
  previewMaintenance(operation: "load" | "release", path: readonly string[]): Promise<MaintenancePreview>;
}

/** One connection of `opening` to `record`, the package's own implementation over the helper's clock by default. */
export function servedProvider(opening: Opening, record: ReturnType<typeof served> = served()): ServedProvider {
  let answer: OpenAnswer<ServedHandle> | undefined;
  const egress = opening.socketEgress === undefined ? passThroughEgress() : opening.socketEgress;
  const ctx = () => callContext(opening.queryTimeout ?? DEFAULT_QUERY_TIMEOUT_MS, egress);
  const session = (): ServedHandle => {
    if (answer === undefined) throw new Error("Provider is not connected");
    return answer.handle;
  };
  const tree = async (request: TreeRequest) => own(record.objects?.tree?.(session(), request, ctx()));
  const panel = async (request: MonitoringPanelRequest) =>
    own(record.monitoring?.panel?.(session(), request, ctx())) as Promise<Record<string, unknown>>;
  const execute = (text: string, queryId?: string) =>
    own(
      record.console.execute(
        session(),
        { statement: text, page: { unlimited: true }, ...(queryId === undefined ? {} : { runId: queryId }) },
        ctx(),
      ),
    );
  return {
    record,
    opened() {
      if (answer === undefined) throw new Error("Provider is not connected");
      return answer;
    },
    async connect() {
      answer = await own(record.open(openContext(opening, egress)));
    },
    isConnected: () => answer !== undefined,
    async disconnect() {
      const open = answer;
      answer = undefined;
      if (open !== undefined) await record.close(open.handle, ctx());
    },
    query: async (text, queryId) => legacyResult(await execute(text, queryId)),
    execute,
    async queryReadOnly(statement, budget, mode) {
      const read = await own(
        record.console.execute(
          session(),
          {
            statement,
            page: { unlimited: true },
            readOnly: {
              budget: { maxRows: budget.maxResultRows, maxBytes: budget.maxResultBytes },
              ...(mode === undefined ? {} : { mode }),
            },
          },
          callContext(budget.statementTimeoutMs, egress),
        ),
      );
      return legacyResult(read);
    },
    async cancelQuery(queryId) {
      return (await own(record.console.cancel?.(session(), { runId: queryId }, ctx()))).cancelled;
    },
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
    readObjectSource: (path, kind) => own(record.objects?.source?.(session(), { path, kind }, ctx())),
    getHealth: () => own(record.health(session(), ctx())),
    getOverview: async () => (await panel({ panel: "overview" })).overview as DatabaseOverview,
    getTableStats: async (schema) =>
      (await panel({ panel: "tables", ...(schema === undefined ? {} : { schema }) })).tables as readonly TableStats[],
    getIndexStats: async (schema) =>
      (await panel({ panel: "indexes", ...(schema === undefined ? {} : { schema }) })).indexes as readonly IndexStats[],
    runMaintenance: (operation, target, container) =>
      own(
        record.maintenance?.run?.(
          session(),
          {
            operation,
            ...(target === undefined ? {} : { target }),
            ...(container === undefined ? {} : { container }),
          },
          ctx(),
        ),
      ),
    previewMaintenance: (operation, path) => own(record.maintenance?.preview?.(session(), { operation, path }, ctx())),
  };
}
