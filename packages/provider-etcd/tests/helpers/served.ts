/**
 * The record as Studio's host reaches it, for the package's tests: served through the SDK's `serve`, opened with an
 * editor's or an agent-mode policy, and every answer and refusal read as the host reads it.
 *
 * `servedProvider` is a view of one connection in the legacy provider's own words, so a ported test reads as the legacy
 * one did: `connect` opens a session, `query` runs a console execute, `queryReadOnly` a read-only execute, each tree,
 * Source and key scan call is the record's call of the legacy name (`scanKeysPage` the key scan), the value edit's
 * three actions are `buildObjectEdit`, `readObjectEditCurrent` and `applyObjectEdit`, the panels `getOverview`,
 * `getTableStats` and `getStorageStats`, and maintenance `runMaintenance`. Each call is handed a fresh context whose
 * deadline is the connection's query timeout from now, as the legacy provider bounded every call by it, and the egress
 * service a test hands, each written on the test clock (`CLOCK`) the record reads through its `now` seam. The clock
 * stands still at the instant the latest context was written (`mark`), which is the wall clock's then, so Studio's own
 * check that a deadline has not passed reads it as the host would; a deadline of whole seconds from that instant is
 * the whole seconds the record gives its requests, and no sentence a test reads names a figure that drifted with the
 * wall clock. A context's signal is a real timer a second longer than its deadline, so the record's own deadline ends a
 * request first. An answer is read back into the legacy shape (`legacyResult`), and a refusal is thrown as the
 * package's own failure that `toThrown` installed as its cause, so a test still asks for its class; `refusalOf` reads
 * the kind, the outcome, the reason code and the words the host reads.
 *
 * The record reaches the wire through its `loadWire` seam: `fakeWire` hands it the real connection reader and the
 * clients a test built (tests/helpers/fake-client.ts), one per open, keeping every open's options and the hooks it
 * handed the client, and the real wire with a recording transport (tests/helpers/fixtures.ts) is the record's own
 * `transport` seam. The socket egress service is a stand-in, as Studio's host hands its own on every call:
 * `passThroughEgress` answers the runtime's own lookup for every host.
 */
import {
  type CallContext,
  type DatabaseObject,
  type DatabaseOverview,
  defineProvider,
  type EditApplyAnswer,
  type EditApplyRequest,
  type EditCurrentAnswer,
  type EditCurrentRequest,
  type EditPlanAnswer,
  type EditPlanRequest,
  encodedRowBytes,
  envReader,
  type ExecuteAnswer,
  type HealthInfo,
  type KeyScanAnswer,
  type KeyScanRequest,
  type KindCount,
  type MaintenanceRunAnswer,
  type MaintenanceRunRequest,
  type ObjectDetail,
  type ObjectDetailBatch,
  type ObjectSourceDocument,
  type OpenAnswer,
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
} from "@libredb/provider-sdk/calls";
import { PROVIDER_ERROR_KEY } from "@libredb/provider-sdk/errors";
import { type ServedHandle, serve } from "@libredb/provider-sdk/testing";
import manifest from "../../libredb-provider.json" with { type: "json" };
import type { EtcdClient, EtcdClientHooks } from "../../src/client";
import type { EtcdConnectionOptions } from "../../src/connection-options";
import { ETCD_FUNCTIONS } from "../../src/functions";
import { EtcdFailure } from "../../src/kinds";
import { type EtcdSeams, type EtcdWire, etcdProviderImpl } from "../../src/provider";
import type { EtcdAgentBudget } from "../../src/read-only-budget";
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
    // A second past the deadline, so the record's own deadline is what ends a request here.
    signal: AbortSignal.timeout(Math.max(1, deadlineMs) + 1_000),
    env: envReader([], () => undefined),
    ...(socketEgress === null ? {} : { socketEgress }),
  };
}

/** What an open is handed. */
export interface Opening {
  readonly connection?: Readonly<Record<string, string | number | boolean>>;
  readonly tls?: TlsSettings;
  readonly tunnelFarEnd?: TunnelFarEnd;
  readonly seedId?: string;
  readonly policy?: OpenPolicy;
  /** The egress service every call is handed; null for none. Absent: one that answers the runtime's resolver. */
  readonly socketEgress?: SocketEgress | null;
  /** The legacy connection's query timeout: every call's deadline from its start. */
  readonly queryTimeout?: number;
  /** The statement timeout the open's caller runs under (`OpenContext.statementTimeoutMs`); absent for none. */
  readonly statementTimeoutMs?: number;
}

/** The open context of `opening`, as Studio's host builds it for a package engine. */
export function openContext(opening: Opening = {}, egress: SocketEgress | null = passThroughEgress()): OpenContext {
  return {
    ...callContext(opening.queryTimeout ?? DEFAULT_QUERY_TIMEOUT_MS, egress),
    engine: "etcd",
    connectionId: "etcd-unit",
    connection: { host: "etcd.test", port: 2379, ...opening.connection },
    ...(opening.tls === undefined ? {} : { tls: opening.tls }),
    ...(opening.tunnelFarEnd === undefined ? {} : { tunnelFarEnd: opening.tunnelFarEnd }),
    ...(opening.seedId === undefined ? {} : { seedId: opening.seedId }),
    ...(opening.statementTimeoutMs === undefined ? {} : { statementTimeoutMs: opening.statementTimeoutMs }),
    egress: { blocksPrivateHosts: false, source: "default" },
    trust: { certificates: [] },
    policy: opening.policy ?? EDITOR,
  };
}

/** The served record over `seams`, on the helper's clock unless the seams name another. */
export function served(seams: EtcdSeams = {}) {
  return serve(
    defineProvider(manifest, etcdProviderImpl({ now: CLOCK.now, ...seams }) as ProviderImpl<unknown>, ETCD_FUNCTIONS),
  );
}

/** A wire whose clients are the ones a test built, and the options and hooks of every open that built one. */
export interface FakeWire {
  readonly loadWire: () => Promise<EtcdWire>;
  readonly opened: EtcdConnectionOptions[];
  readonly hooks: EtcdClientHooks[];
}

/**
 * The real wire's connection reader and error facts, with `clients` handed out one per open, the last one again once
 * the others are used.
 */
export function fakeWire(clients: EtcdClient | readonly EtcdClient[]): FakeWire {
  const queue = Array.isArray(clients) ? [...clients] : [clients as EtcdClient];
  const opened: EtcdConnectionOptions[] = [];
  const hooks: EtcdClientHooks[] = [];
  const wire: EtcdWire = {
    buildEtcdConnectionOptions: realWire.buildEtcdConnectionOptions,
    etcdErrorConnection: realWire.etcdErrorConnection,
    createGrpcEtcdClient: async (options, hook) => {
      opened.push(options);
      if (hook !== undefined) hooks.push(hook);
      return (queue.length > 1 ? queue.shift() : queue[0]) as EtcdClient;
    },
  };
  return { loadWire: async () => wire, opened, hooks };
}

/** The kind, the outcome, the reason code and the message of a refusal, as the host reads them: the own record alone. */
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

/** The package's own failure a refusal carries as its cause, as `toThrown` installs it; anything else as itself. */
function ownError(error: unknown): unknown {
  const cause = error instanceof Error ? (error as { readonly cause?: unknown }).cause : undefined;
  return cause instanceof EtcdFailure && refusalOf(error).kind === cause.kind ? cause : error;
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

/** The one result of an execute answer, read back into the legacy provider's result shape. */
async function legacyResult(answer: ExecuteAnswer): Promise<QueryResult> {
  const [result] = answer.results;
  if (result === undefined || answer.results.length !== 1) throw new Error("expected exactly one result");
  const fields = result.columns.map((column) => column.name);
  const batch = await result.next({ maxRows: 1_000_000, maxBytes: 256 * 1024 * 1024, measure: encodedRowBytes });
  await result.close();
  const rows = batch.rows.map((row) => {
    const keyed: Record<string, unknown> = Object.create(null);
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
    ...(answer.warnings.length === 0 ? {} : { warnings: answer.warnings }),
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

/** A value edit's plan request: the plan's own members and the reader's text. */
export type EditPlanAddress = Omit<EditPlanRequest, "action">;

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
  execute(text: string, queryId?: string, ctx?: CallContext): Promise<ExecuteAnswer>;
  queryReadOnly(
    statement: string,
    budget: EtcdAgentBudget,
    mode?: "execute" | "estimate-plan",
    ctx?: CallContext,
  ): Promise<QueryResult>;
  cancelQuery(queryId: string): Promise<boolean>;
  listContainers(): Promise<TreeAnswerOf<"containers">["containers"]>;
  countObjects(container: readonly string[]): Promise<Readonly<Record<string, KindCount>>>;
  /** The listing of `kind` in `container`, under `ctx` where a test hands its own call's signal and deadline. */
  listObjects(container: readonly string[], kind: string, ctx?: CallContext): Promise<readonly DatabaseObject[]>;
  describeObject(path: readonly string[], kind: string): Promise<ObjectDetail>;
  describeObjects(container: readonly string[], kind: string, limit?: number): Promise<ObjectDetailBatch>;
  readObjectSource(path: readonly string[], kind: string): Promise<ObjectSourceDocument>;
  scanKeysPage(request: KeyScanRequest): Promise<KeyScanAnswer>;
  buildObjectEdit(request: EditPlanAddress): Promise<EditPlanAnswer>;
  readObjectEditCurrent(request: Omit<EditCurrentRequest, "action">): Promise<EditCurrentAnswer>;
  applyObjectEdit(request: Omit<EditApplyRequest, "action">): Promise<EditApplyAnswer>;
  getHealth(): Promise<HealthInfo>;
  getOverview(): Promise<DatabaseOverview>;
  getStorageStats(): Promise<readonly StorageStats[]>;
  getTableStats(): Promise<readonly TableStats[]>;
  runMaintenance(operation: MaintenanceRunRequest["operation"]): Promise<MaintenanceRunAnswer>;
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
  const tree = async (request: TreeRequest, context: CallContext = ctx()) =>
    own(record.objects?.tree?.(session(), request, context));
  const execute = (text: string, queryId?: string, context: CallContext = ctx()) =>
    own(
      record.console.execute(
        session(),
        { statement: text, page: { unlimited: true }, ...(queryId === undefined ? {} : { runId: queryId }) },
        context,
      ),
    );
  const panel = async (request: Parameters<NonNullable<NonNullable<typeof record.monitoring>["panel"]>>[1]) =>
    own(record.monitoring?.panel?.(session(), request, ctx()));
  return {
    record,
    opened() {
      if (answer === undefined) throw new Error("Provider is not connected");
      return answer;
    },
    async connect() {
      const open = answer;
      answer = undefined;
      if (open !== undefined) await record.close(open.handle, ctx());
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
    async queryReadOnly(statement, budget, mode, context) {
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
          context ?? callContext(budget.statementTimeoutMs, egress),
        ),
      );
      return legacyResult(read);
    },
    async cancelQuery(queryId) {
      return (await own(record.console.cancel?.(session(), { runId: queryId }, ctx()))).cancelled;
    },
    listContainers: async () => ((await tree({ action: "containers" })) as TreeAnswerOf<"containers">).containers,
    countObjects: async (container) => ((await tree({ action: "count", container })) as TreeAnswerOf<"count">).counts,
    listObjects: async (container, kind, context) =>
      ((await tree({ action: "list", container, kind }, context)) as TreeAnswerOf<"list">).objects,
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
    scanKeysPage: (request) => own(record.objects?.keyScan?.(session(), request, ctx())),
    buildObjectEdit: async (request) =>
      (await own(record.objects?.edit?.(session(), { action: "plan", ...request }, ctx()))) as EditPlanAnswer,
    readObjectEditCurrent: async (request) =>
      (await own(record.objects?.edit?.(session(), { action: "current", ...request }, ctx()))) as EditCurrentAnswer,
    applyObjectEdit: async (request) =>
      (await own(record.objects?.edit?.(session(), { action: "apply", ...request }, ctx()))) as EditApplyAnswer,
    getHealth: () => own(record.health(session(), ctx())),
    getOverview: async () => ((await panel({ panel: "overview" })) as { overview: DatabaseOverview }).overview,
    getStorageStats: async () => ((await panel({ panel: "storage" })) as { storage: readonly StorageStats[] }).storage,
    getTableStats: async () => ((await panel({ panel: "tables" })) as { tables: readonly TableStats[] }).tables,
    runMaintenance: (operation) => own(record.maintenance?.run?.(session(), { operation }, ctx())),
  };
}
