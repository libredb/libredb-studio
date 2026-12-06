/**
 * The record as Studio's host reaches it, for the package's tests: served through the SDK's `serve`, opened with an
 * editor's or an agent-mode policy, and every answer and refusal read as the host reads it. Adapted from the Qdrant
 * package's tests/helpers/served.ts at 177f9e83a.
 *
 * `servedProvider` is a view of one connection in the legacy provider's own words, so a ported test reads as the
 * legacy one did: `connect` opens a session, `disconnect` closes it, `query` runs a console execute, `queryReadOnly` a
 * read-only execute, `cancelQuery` a console cancel, and each tree, Source, panel and health call is the record's call
 * of the same name. Each call is handed a fresh context whose deadline is the connection's query timeout from now, as
 * the legacy provider bounded every call by it, and the egress service a test hands, each written on the test clock
 * (`CLOCK`) the record reads through its `now` seam. The clock stands still at the instant the latest context was
 * written (`mark`), which is the wall clock's then, so Studio's own check that a deadline has not passed reads it as
 * the host would, and a deadline of whole seconds from that instant is the whole seconds the record gives its requests:
 * no figure a test reads drifts with the wall clock. A context's signal is a real timer a second longer than its
 * deadline, so the record's own timer of the deadline ends a request first.
 *
 * An answer is read back into the legacy provider's result shape (`ServedResult`), with the answer's `boundApplied`
 * beside it, and a refusal is thrown as the package's own failure that `toThrown` installed as its cause, so a test
 * still asks for its class; `refusalOf` reads the kind, the outcome and the words the host reads.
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
  type KindCount,
  type MonitoringPanelRequest,
  type ObjectDetail,
  type ObjectDetailBatch,
  type ObjectSourceDocument,
  type OpenContext,
  type OpenPolicy,
  type ProviderImpl,
  type SocketEgress,
  type StorageStats,
  type TableStats,
  type TlsSettings,
  type TreeAnswerOf,
  type TreeRequest,
  type TunnelFarEnd,
  type Warning,
} from "@libredb/provider-sdk/calls";
import { PROVIDER_ERROR_KEY } from "@libredb/provider-sdk/errors";
import { type ServedHandle, serve } from "@libredb/provider-sdk/testing";
import manifest from "../../libredb-provider.json" with { type: "json" };
import { PROMETHEUS_FUNCTIONS } from "../../src/functions";
import { PrometheusFailure } from "../../src/kinds";
import { prometheusProviderImpl } from "../../src/provider";
import type { PrometheusAgentBudget } from "../../src/read-only-budget";
import type { TransportFactory } from "../../src/send";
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

/** The operations profile's session: read-only, and sent no statement. */
export const AGENT_OPERATIONS: OpenPolicy = { ...EDITOR, readOnly: true, sendsStatements: false };

/** Studio's default query timeout, which bounded every legacy call where the connection set none. */
export const DEFAULT_QUERY_TIMEOUT_MS = 60_000;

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
    // A second past the deadline, so a request's own timer of its deadline is what ends it here.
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
    engine: "prometheus",
    connectionId: "prometheus-unit",
    connection: { host: "prometheus.test", port: 9090, ...opening.connection },
    ...(opening.tls === undefined ? {} : { tls: opening.tls }),
    ...(opening.tunnelFarEnd === undefined ? {} : { tunnelFarEnd: opening.tunnelFarEnd }),
    egress: { blocksPrivateHosts: false, source: "default" },
    trust: { certificates: [] },
    policy: opening.policy ?? EDITOR,
  };
}

/** The served record over `impl`, and the package's function table. */
export function served(impl: ProviderImpl<unknown>) {
  return serve(defineProvider(manifest, impl, PROMETHEUS_FUNCTIONS));
}

/** The kind, the outcome and the message of a refusal, as the host reads them: the own record property alone. */
export function refusalOf(error: unknown): {
  readonly kind: unknown;
  readonly outcome?: unknown;
  readonly message: string;
} {
  if (!(error instanceof Error)) throw new Error(`expected an Error, got ${String(error)}`);
  const record = Object.getOwnPropertyDescriptor(error, PROVIDER_ERROR_KEY)?.value as
    | { readonly kind?: unknown; readonly outcome?: unknown }
    | undefined;
  return {
    kind: record?.kind,
    ...(record?.outcome === undefined ? {} : { outcome: record.outcome }),
    message: error.message,
  };
}

/** The package's own failure a refusal carries as its cause, as `toThrown` installs it; anything else as itself. */
function ownError(error: unknown): unknown {
  const cause = error instanceof Error ? (error as { readonly cause?: unknown }).cause : undefined;
  return cause instanceof PrometheusFailure && refusalOf(error).kind === cause.kind ? cause : error;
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

/** One console answer in the legacy provider's result shape, and whether the record applied a bound of its own. */
export interface ServedResult {
  readonly fields: string[];
  readonly rows: Record<string, unknown>[];
  readonly rowCount: number;
  readonly executionTime: number;
  readonly warnings?: Warning[];
  readonly boundApplied: boolean;
}

/** The one result of an execute answer, read back into the legacy provider's result shape. */
async function legacyResult(answer: ExecuteAnswer): Promise<ServedResult> {
  const [result] = answer.results;
  if (result === undefined || answer.results.length !== 1) throw new Error("expected exactly one result");
  const fields = result.columns.map((column) => column.name);
  const batch = await result.next({ maxRows: 1_000_000, maxBytes: 256 * 1024 * 1024, measure: encodedRowBytes });
  await result.close();
  const rows = batch.rows.map((row) => {
    const keyed: Record<string, unknown> = {};
    fields.forEach((name, index) => {
      keyed[name] = row[index];
    });
    return keyed;
  });
  return {
    fields,
    rows,
    rowCount: result.rowCount ?? rows.length,
    executionTime: answer.executionTimeMs,
    ...(answer.warnings.length === 0 ? {} : { warnings: answer.warnings.map((warning) => ({ ...warning })) }),
    boundApplied: answer.boundApplied === true,
  };
}

/** One connection to the served record, in the legacy provider's words. */
export interface ServedProvider {
  readonly record: ReturnType<typeof served>;
  connect(): Promise<void>;
  isConnected(): boolean;
  disconnect(): Promise<void>;
  query(text: string, queryId?: string): Promise<ServedResult>;
  queryReadOnly(
    statement: string,
    budget: PrometheusAgentBudget,
    mode?: "execute" | "estimate-plan",
  ): Promise<ServedResult>;
  cancelQuery(queryId: string): Promise<boolean>;
  listContainers(parent?: readonly string[]): Promise<readonly unknown[]>;
  countObjects(container: readonly string[]): Promise<Readonly<Record<string, KindCount>>>;
  listObjects(container: readonly string[], kind: string): Promise<readonly DatabaseObject[]>;
  describeObject(path: readonly string[], kind: string): Promise<ObjectDetail>;
  describeObjects(container: readonly string[], kind: string, limit?: number): Promise<ObjectDetailBatch>;
  readObjectSource(path: readonly string[], kind: string): Promise<ObjectSourceDocument>;
  getHealth(): Promise<HealthInfo>;
  getOverview(): Promise<DatabaseOverview>;
  getTableStats(options?: { readonly schema?: string }): Promise<readonly TableStats[]>;
  getStorageStats(): Promise<readonly StorageStats[]>;
  /** One panel request as the host sends it, answered as the record answers it. */
  panel(request: MonitoringPanelRequest): Promise<Record<string, unknown>>;
}

/**
 * One connection of `opening` to the record over `transport`, the package's own implementation built over it and the
 * helper's clock (over the SDK's own text transport where `transport` is undefined), or to `record` where a test hands
 * one.
 */
export function servedProvider(
  opening: Opening,
  transport: TransportFactory | undefined,
  record: ReturnType<typeof served> = served(
    prometheusProviderImpl({
      ...(transport === undefined ? {} : { createTransport: transport }),
      now: CLOCK.now,
    }) as ProviderImpl<unknown>,
  ),
): ServedProvider {
  let handle: ServedHandle | undefined;
  const egress = opening.socketEgress === undefined ? passThroughEgress() : opening.socketEgress;
  const ctx = () => callContext(opening.queryTimeout ?? DEFAULT_QUERY_TIMEOUT_MS, egress);
  const session = (): ServedHandle => {
    if (handle === undefined) throw new Error("Provider is not connected");
    return handle;
  };
  const tree = async (request: TreeRequest) => own(record.objects?.tree?.(session(), request, ctx()));
  const panel = async (request: MonitoringPanelRequest) =>
    own(record.monitoring?.panel?.(session(), request, ctx())) as Promise<Record<string, unknown>>;
  return {
    record,
    async connect() {
      const answer = await own(record.open(openContext(opening, egress)));
      handle = answer.handle;
    },
    isConnected: () => handle !== undefined,
    async disconnect() {
      const open = handle;
      handle = undefined;
      if (open !== undefined) await record.close(open, ctx());
    },
    async query(text, queryId) {
      return legacyResult(
        await own(
          record.console.execute(
            session(),
            { statement: text, page: { unlimited: true }, ...(queryId === undefined ? {} : { runId: queryId }) },
            ctx(),
          ),
        ),
      );
    },
    async queryReadOnly(statement, budget, mode) {
      const answer = await own(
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
      return legacyResult(answer);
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
    getTableStats: async (options = {}) =>
      (await panel({ panel: "tables", ...(options.schema === undefined ? {} : { schema: options.schema }) }))
        .tables as readonly TableStats[],
    getStorageStats: async () => (await panel({ panel: "storage" })).storage as readonly StorageStats[],
    panel,
  };
}

/** What a call rejected with, as a value, so a rejection that arrives while the test is busy is never unhandled. */
export function outcomeOf<T>(promise: Promise<T>): Promise<{ readonly value?: T; readonly error?: unknown }> {
  return promise.then(
    (value) => ({ value }),
    (error: unknown) => ({ error }),
  );
}
