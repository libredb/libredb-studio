/**
 * The record as Studio's host reaches it, for the package's tests: served through the SDK's `serve`, opened with an
 * editor's or an agent-mode policy, and every answer and refusal read as the host reads it. The Qdrant package's
 * served helper, on InfluxDB's two engines.
 *
 * `servedProvider` is a view of one connection in the legacy provider's own words, so a ported test reads as the
 * legacy one did: `connect` opens a session, `query` runs a console execute, `queryReadOnly` a read-only execute, and
 * each tree and panel call is the record's call of the same name. Each call is handed a fresh context whose deadline
 * is the connection's query timeout from now, as the legacy provider bounded every run by it, and the egress service a
 * test hands, each written on the test clock (`CLOCK`) the record reads through its `now` seam. The clock stands
 * still at the instant the latest context was written (`mark`), which is the wall clock's then, so Studio's own check
 * that a deadline has not passed reads it as the host would; a deadline of whole seconds from that instant is the whole
 * seconds the record gives its requests, and no sentence a test reads names a figure that drifted with the wall clock.
 * A context's signal is a real timer a second longer than its deadline, so the record's own timer of the deadline ends
 * a request first. An answer is read back into the legacy shape (`legacyResult`), and a refusal is thrown as the
 * package's own failure that `toThrown` installed as its cause, so a test still asks for its class; `refusalOf` reads
 * the kind and the words the host reads.
 *
 * The socket egress service is a stand-in, as Studio's host hands its own on every call: `passThroughEgress` answers
 * the runtime's own lookup for every host. Studio's address rule is Studio's, held by its own tests.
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
  type ObjectDetail,
  type ObjectDetailBatch,
  type OpenContext,
  type OpenPolicy,
  type ProviderImpl,
  type SocketEgress,
  type TlsSettings,
  type TreeAnswerOf,
  type TreeRequest,
  type TunnelFarEnd,
  type Warning,
} from "@libredb/provider-sdk/calls";
import { PROVIDER_ERROR_KEY } from "@libredb/provider-sdk/errors";
import { type ServedHandle, serve } from "@libredb/provider-sdk/testing";
import manifest from "../../libredb-provider.json" with { type: "json" };
import type { InfluxTransportFactory } from "../../src/client";
import type { InfluxType } from "../../src/connection-options";
import { INFLUX_FUNCTIONS } from "../../src/functions";
import { InfluxFailure } from "../../src/kinds";
import { influxdbProviderImpl } from "../../src/provider";
import type { InfluxAgentBudget } from "../../src/read-only-budget";
import { passThroughEgress } from "./egress";

const EDITOR: OpenPolicy = {
  readOnly: false,
  sendsStatements: true,
  allowExternalFileAccess: false,
  refuseWrites: false,
  managed: false,
  literalSeedFile: false,
};

/** The agent read-only profile's statement session. */
export const AGENT_STATEMENTS: OpenPolicy = { ...EDITOR, readOnly: true, sendsStatements: true };

/** The agent's read-only metadata session: the operations profile, which sends no statement. */
export const AGENT_METADATA: OpenPolicy = { ...EDITOR, readOnly: true, sendsStatements: false };

/** Studio's default query timeout, which bounded every legacy run where the connection set none. */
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
    // A second past the deadline, so a request's own timer of its deadline (`time.ts`) is what ends it here. A test of
    // the host's own stop at the deadline aborts a signal of its own after it moves the clock.
    signal: AbortSignal.timeout(Math.max(1, deadlineMs) + 1_000),
    env: envReader([], () => undefined),
    ...(socketEgress === null ? {} : { socketEgress }),
  };
}

/** What an open is handed. */
export interface Opening {
  /** The engine the open is for; `influxdb` when absent. */
  readonly engine?: InfluxType;
  readonly connection?: Readonly<Record<string, string | number | boolean>>;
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
    engine: opening.engine ?? "influxdb",
    connectionId: "influxdb-unit",
    connection: { host: "127.0.0.1", port: 8086, ...opening.connection },
    ...(opening.tls === undefined ? {} : { tls: opening.tls }),
    ...(opening.tunnelFarEnd === undefined ? {} : { tunnelFarEnd: opening.tunnelFarEnd }),
    ...(opening.seedId === undefined ? {} : { seedId: opening.seedId }),
    egress: { blocksPrivateHosts: false, source: "default" },
    trust: { certificates: [] },
    policy: opening.policy ?? EDITOR,
  };
}

/** The served record over `impl` and the package's function table. */
export function served(impl: ProviderImpl<unknown>) {
  return serve(defineProvider(manifest, impl, INFLUX_FUNCTIONS));
}

/** The kind, the outcome, the reason and the message of a refusal, as the host reads them: the own record alone. */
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
  return cause instanceof InfluxFailure && refusalOf(error).kind === cause.kind ? cause : error;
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

/** One result in the legacy provider's shape: its fields, keyed rows, warnings and the cut on `pagination`. */
export interface LegacyResult {
  readonly fields: readonly string[];
  readonly rows: readonly Record<string, unknown>[];
  readonly rowCount: number;
  readonly executionTime: number;
  readonly warnings?: readonly Warning[];
  readonly pagination?: {
    readonly limit: number;
    readonly offset: number;
    readonly hasMore: boolean;
    readonly totalReturned: number;
    readonly wasLimited: boolean;
  };
}

/** The one result of an execute answer, read back into the legacy provider's result shape. */
async function legacyResult(answer: ExecuteAnswer): Promise<LegacyResult> {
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
    ...(answer.boundApplied === true
      ? {
          pagination: { limit: rows.length, offset: 0, hasMore: false, totalReturned: rows.length, wasLimited: true },
        }
      : {}),
  };
}

/** One connection to the served record, in the legacy provider's words. */
export interface ServedProvider {
  connect(): Promise<void>;
  isConnected(): boolean;
  disconnect(): Promise<void>;
  query(text: string, params?: unknown[], queryId?: string): Promise<LegacyResult>;
  queryReadOnly(
    statement: string,
    budget: InfluxAgentBudget,
    mode?: "execute" | "estimate-plan",
  ): Promise<LegacyResult>;
  cancelQuery(queryId: string): Promise<boolean>;
  listContainers(
    parent?: readonly string[],
  ): Promise<readonly { readonly name: string; readonly isSessionDefault?: boolean }[]>;
  countObjects(container: readonly string[]): Promise<Readonly<Record<string, KindCount>>>;
  listObjects(container: readonly string[], kind: string): Promise<readonly DatabaseObject[]>;
  describeObject(path: readonly string[], kind: string): Promise<ObjectDetail>;
  describeObjects(container: readonly string[], kind: string, limit?: number): Promise<ObjectDetailBatch>;
  getHealth(): Promise<HealthInfo>;
  getOverview(): Promise<DatabaseOverview>;
  /** A panel by its name, for a test of what the host refuses. */
  panel(name: string): Promise<unknown>;
}

/**
 * One connection of `opening` to `record`, the served record over the package's own implementation, which the caller
 * builds over its recording transport and may share between connections, as Studio's host shares one per process.
 */
export function servedProvider(opening: Opening, record: ReturnType<typeof served>): ServedProvider {
  let handle: ServedHandle | undefined;
  const egress = opening.socketEgress === undefined ? passThroughEgress() : opening.socketEgress;
  const ctx = () => callContext(opening.queryTimeout ?? DEFAULT_QUERY_TIMEOUT_MS, egress);
  const session = (): ServedHandle => {
    if (handle === undefined) throw new Error("Provider is not connected");
    return handle;
  };
  const tree = async (request: TreeRequest) => own(record.objects?.tree?.(session(), request, ctx()));
  const execute = (text: string, params?: unknown[], queryId?: string) =>
    own(
      record.console.execute(
        session(),
        {
          statement: text,
          page: { unlimited: true },
          ...(params === undefined ? {} : { params }),
          ...(queryId === undefined ? {} : { runId: queryId }),
        },
        ctx(),
      ),
    );
  return {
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
    query: async (text, params, queryId) => legacyResult(await execute(text, params, queryId)),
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
    getHealth: () => own(record.health(session(), ctx())),
    getOverview: async () =>
      (
        (await own(record.monitoring?.panel?.(session(), { panel: "overview" }, ctx()))) as {
          overview: DatabaseOverview;
        }
      ).overview,
    panel: (name) => own(record.monitoring?.panel?.(session(), { panel: name } as { panel: "overview" }, ctx())),
  };
}

/** The implementation over `transport`, on the helper's clock. */
export function implOver(transport: InfluxTransportFactory): ProviderImpl<unknown> {
  return influxdbProviderImpl({ createTransport: transport, now: CLOCK.now }) as ProviderImpl<unknown>;
}
