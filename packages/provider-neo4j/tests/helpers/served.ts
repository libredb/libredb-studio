/**
 * The record as Studio's host reaches it, for the package's tests: served through the SDK's `serve`, opened with an
 * editor's or an agent policy, and every answer and refusal read as the host reads it. The InfluxDB package's served
 * helper, on Neo4j's one engine.
 *
 * `servedProvider` is a view of one connection in the legacy provider's own words, so a ported test reads as the
 * legacy one did: `connect` opens a session, `query` runs a console execute, `queryReadOnly` a read-only execute,
 * `cancelQuery` a console cancel, and each tree and panel call is the record's call of the same name. Each call is
 * handed a fresh context whose deadline is the connection's query timeout from now on the test clock (`CLOCK`), as the
 * legacy provider bounded every run by it, and whose signal is a real timer a second longer, so the run's own timeout
 * ends a request first; the open is handed that timeout as its statement timeout too, as the legacy connect dialled
 * with it. An answer is read back into the legacy shape (`legacyResult`): its fields, keyed rows, the graph column
 * types its columns state, the warnings, and whether the record applied its row bound. A refusal is thrown as the
 * package's own failure that `toThrown` installed as its cause, so a test still asks for its class; `refusalOf` reads
 * the kind and the words the host reads.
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
  type ObjectDetail,
  type ObjectDetailBatch,
  type OpenContext,
  type OpenPolicy,
  type ProviderImpl,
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
import { NEO4J_FUNCTIONS } from "../../src/functions";
import { Neo4jFailure } from "../../src/kinds";
import { type Neo4jSeams, neo4jProviderImpl } from "../../src/provider";

/** The editor's policy: a session that is sent the operator's statements, under no read-only boundary. */
export const EDITOR: OpenPolicy = {
  readOnly: false,
  sendsStatements: true,
  allowExternalFileAccess: false,
  refuseWrites: false,
  managed: false,
  literalSeedFile: false,
};

/** The agent read-only profile's statement session: proved at the open and before every agent statement. */
export const AGENT_STATEMENTS: OpenPolicy = { ...EDITOR, readOnly: true, sendsStatements: true };

/** The operations profile's session, which plan mode grounds on: agent-mode, sent no statement, never proved. */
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

/** A call's context: `deadlineMs` from the clock's mark. */
function callContext(deadlineMs = DEFAULT_QUERY_TIMEOUT_MS): CallContext {
  return {
    deadline: CLOCK.mark() + deadlineMs,
    signal: AbortSignal.timeout(Math.max(1, deadlineMs) + 1_000),
    env: envReader([], () => undefined),
  };
}

/** What an open is handed. */
export interface Opening {
  readonly connection?: Readonly<Record<string, string | number | boolean | undefined>>;
  readonly tls?: TlsSettings;
  readonly tunnelFarEnd?: TunnelFarEnd;
  readonly policy?: OpenPolicy;
  /** The legacy connection's query timeout: every call's deadline from its start, and the open's statement timeout. */
  readonly queryTimeout?: number;
}

/** The password every test's connection carries, made at run time. */
export const TEST_PASSWORD = crypto.randomUUID();

/** The connection every test opens unless it names its own fields: a host, a port, a user, a password and a database. */
const CONNECTION = { host: "db.example", port: 7687, user: "reader", password: TEST_PASSWORD, database: "movies" };

/** The open context of `opening`, as Studio's host builds it for a package engine. */
function openContext(opening: Opening = {}): OpenContext {
  const timeout = opening.queryTimeout ?? DEFAULT_QUERY_TIMEOUT_MS;
  const connection = Object.fromEntries(
    Object.entries({ ...CONNECTION, ...opening.connection }).filter(([, value]) => value !== undefined),
  );
  return {
    ...callContext(timeout),
    engine: "neo4j",
    connectionId: "neo4j-unit",
    connection: connection as OpenContext["connection"],
    ...(opening.tls === undefined ? {} : { tls: opening.tls }),
    ...(opening.tunnelFarEnd === undefined ? {} : { tunnelFarEnd: opening.tunnelFarEnd }),
    egress: { blocksPrivateHosts: false, source: "default" },
    trust: { certificates: [] },
    policy: opening.policy ?? EDITOR,
    statementTimeoutMs: timeout,
  };
}

/** The served record over `impl` and the package's function table. */
export function served(impl: ProviderImpl<unknown>) {
  return serve(defineProvider(manifest, impl, NEO4J_FUNCTIONS));
}

/** The implementation over `seams`, on the helper's clock. */
export function implOver(seams: Partial<Neo4jSeams>): ProviderImpl<unknown> {
  return neo4jProviderImpl({ now: CLOCK.now, ...seams }) as ProviderImpl<unknown>;
}

/** The kind, the outcome, the reason and the message of a refusal, as the host reads them: the own record alone. */
function refusalOf(error: unknown): {
  readonly kind: unknown;
  readonly outcome?: unknown;
  readonly reasonCode?: unknown;
  readonly engineCode?: unknown;
  readonly message: string;
} {
  if (!(error instanceof Error)) throw new Error(`expected an Error, got ${String(error)}`);
  const record = Object.getOwnPropertyDescriptor(error, PROVIDER_ERROR_KEY)?.value as
    | {
        readonly kind?: unknown;
        readonly outcome?: unknown;
        readonly reasonCode?: unknown;
        readonly engineCode?: unknown;
      }
    | undefined;
  return {
    kind: record?.kind,
    ...(record?.outcome === undefined ? {} : { outcome: record.outcome }),
    ...(record?.reasonCode === undefined ? {} : { reasonCode: record.reasonCode }),
    ...(record?.engineCode === undefined ? {} : { engineCode: record.engineCode }),
    message: error.message,
  };
}

/** The package's own failure a refusal carries as its cause, as `toThrown` installs it; anything else as itself. */
function ownError(error: unknown): unknown {
  const cause = error instanceof Error ? (error as { readonly cause?: unknown }).cause : undefined;
  return cause instanceof Neo4jFailure && refusalOf(error).kind === cause.kind ? cause : error;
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

/** One result in the legacy provider's shape, the record's bound read as `boundApplied`. */
export interface LegacyResult {
  readonly fields: readonly string[];
  readonly rows: readonly Record<string, unknown>[];
  readonly rowCount: number;
  readonly executionTime: number;
  readonly warnings?: readonly Warning[];
  readonly columnTypes?: Readonly<Record<string, string>>;
  readonly boundApplied?: true;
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
      Object.defineProperty(keyed, name, { value: row[index], enumerable: true, writable: true, configurable: true });
    });
    return keyed;
  });
  const typed = result.columns.flatMap((column) => (column.type === undefined ? [] : [[column.name, column.type]]));
  return {
    fields,
    rows,
    rowCount: result.rowCount ?? rows.length,
    executionTime: answer.executionTimeMs,
    ...(answer.warnings.length === 0 ? {} : { warnings: answer.warnings.map((warning) => ({ ...warning })) }),
    ...(typed.length === 0 ? {} : { columnTypes: Object.fromEntries(typed) }),
    ...(answer.boundApplied === true ? { boundApplied: true as const } : {}),
  };
}

/** An agent read's budget, in the legacy provider's words. */
export interface LegacyBudget {
  readonly statementTimeoutMs: number;
  readonly maxResultRows: number;
  readonly maxResultBytes: number;
}

/** One connection to the served record, in the legacy provider's words. */
export interface ServedProvider {
  connect(): Promise<void>;
  isConnected(): boolean;
  disconnect(): Promise<void>;
  query(text: string, queryId?: string): Promise<LegacyResult>;
  queryReadOnly(statement: string, budget: LegacyBudget, mode?: "execute" | "estimate-plan"): Promise<LegacyResult>;
  cancelQuery(queryId: string): Promise<boolean>;
  listContainers(parent?: readonly string[]): Promise<readonly Container[]>;
  countObjects(container: readonly string[]): Promise<Readonly<Record<string, KindCount>>>;
  listObjects(container: readonly string[], kind: string): Promise<readonly DatabaseObject[]>;
  describeObject(path: readonly string[], kind: string): Promise<ObjectDetail>;
  describeObjects(container: readonly string[], kind: string, limit?: number): Promise<ObjectDetailBatch>;
  getHealth(): Promise<HealthInfo>;
  getOverview(): Promise<DatabaseOverview>;
  getActiveSessions(limit?: number): Promise<readonly ActiveSessionDetails[]>;
  getTableStats(): Promise<readonly TableStats[]>;
  getIndexStats(): Promise<readonly IndexStats[]>;
  /** A panel by its name, for a test of what the host refuses. */
  panel(name: string): Promise<unknown>;
  /** The server version the open answered. */
  serverVersion(): string | undefined;
}

/** The active sessions panel's default bound, as Studio's dashboard asks for it. */
const SESSIONS_LIMIT = 100;

/** One connection of `opening` to `record`, the served record over the package's own implementation. */
export function servedProvider(opening: Opening, record: ReturnType<typeof served>): ServedProvider {
  let handle: ServedHandle | undefined;
  let version: string | undefined;
  const ctx = () => callContext(opening.queryTimeout ?? DEFAULT_QUERY_TIMEOUT_MS);
  const session = (): ServedHandle => {
    if (handle === undefined) throw new Error("Provider is not connected");
    return handle;
  };
  const tree = async (request: TreeRequest) => own(record.objects?.tree?.(session(), request, ctx()));
  const panel = async <T>(request: { panel: string; limit?: number }): Promise<T> =>
    (await own(record.monitoring?.panel?.(session(), request as { panel: "overview" }, ctx()))) as T;
  return {
    async connect() {
      const answer = await own(record.open(openContext(opening)));
      handle = answer.handle;
      version = answer.serverVersion;
    },
    isConnected: () => handle !== undefined,
    async disconnect() {
      const open = handle;
      handle = undefined;
      if (open !== undefined) await own(record.close(open, ctx()));
    },
    query: async (text, queryId) =>
      legacyResult(
        await own(
          record.console.execute(
            session(),
            { statement: text, page: { unlimited: true }, ...(queryId === undefined ? {} : { runId: queryId }) },
            ctx(),
          ),
        ),
      ),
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
          callContext(budget.statementTimeoutMs),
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
    getOverview: async () => (await panel<{ overview: DatabaseOverview }>({ panel: "overview" })).overview,
    getActiveSessions: async (limit = SESSIONS_LIMIT) =>
      (await panel<{ activeSessions: readonly ActiveSessionDetails[] }>({ panel: "activeSessions", limit }))
        .activeSessions,
    getTableStats: async () => (await panel<{ tables: readonly TableStats[] }>({ panel: "tables" })).tables,
    getIndexStats: async () => (await panel<{ indexes: readonly IndexStats[] }>({ panel: "indexes" })).indexes,
    panel: (name) => panel({ panel: name }),
    serverVersion: () => version,
  };
}
