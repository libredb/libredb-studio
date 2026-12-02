/**
 * The record as Studio's host reaches it, for the package's tests: served through the SDK's `serve`, opened with an
 * editor's or an agent-mode policy, and every answer and refusal read as the host reads it.
 *
 * `servedProvider` is a view of one connection in the legacy provider's own words, so a ported test reads as the
 * legacy one did: `connect` opens a session, `query` runs a console execute, `queryReadOnly` a read-only execute, and
 * each tree, Source, health and overview call is the record's call of the same name. Each call is handed a fresh
 * context whose deadline is the connection's query timeout from now, as the legacy provider bounded every call by it,
 * and a read-only execute's is its budget's time, and the egress service a test hands. An answer is read back into the
 * legacy shape (`legacyResult`), and a refusal is thrown as the package's own failure that `toThrown` installed as its
 * cause, so a test still asks for its class; `refusalOf` reads the kind and the words the host reads.
 *
 * The socket egress service is a stand-in, as Studio's host hands its own on every call: `passThroughEgress` answers
 * the runtime's own lookup for every host. Studio's address rule is Studio's, held by its own tests.
 */
import {
  type CallContext,
  type Container,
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
  type ObjectSourceDocument,
  type OpenContext,
  type OpenPolicy,
  type ProviderImpl,
  type SocketEgress,
  type TlsSettings,
  type TreeAnswerOf,
  type TreeRequest,
  type TunnelFarEnd,
} from "@libredb/provider-sdk/calls";
import { PROVIDER_ERROR_KEY } from "@libredb/provider-sdk/errors";
import { type ServedHandle, serve } from "@libredb/provider-sdk/testing";
import manifest from "../../libredb-provider.json" with { type: "json" };
import { MtconnectFailure } from "../../src/errors";
import { MTCONNECT_FUNCTIONS } from "../../src/functions";
import { type MtcTransportFactory, mtconnectProviderImpl } from "../../src/provider";
import type { MtconnectAgentBudget } from "../../src/read-only-budget";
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

/** The agent's read-only operations session, which sends no statement: MCP's inspect_schema opens it. */
export const AGENT_OPERATIONS: OpenPolicy = { ...EDITOR, readOnly: true, sendsStatements: false };

/** Studio's default query timeout, which bounded every legacy call where the connection set none. */
const DEFAULT_QUERY_TIMEOUT_MS = 60_000;

/** A call's context: `deadlineMs` from now, the egress service a test hands (null for none). */
export function callContext(
  deadlineMs = DEFAULT_QUERY_TIMEOUT_MS,
  socketEgress: SocketEgress | null = null,
): CallContext {
  return {
    deadline: Date.now() + deadlineMs,
    signal: AbortSignal.timeout(Math.max(1, deadlineMs)),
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
    engine: "mtconnect",
    connectionId: "mtconnect-unit",
    connection: { host: "127.0.0.1", port: 5000, ...opening.connection },
    ...(opening.tls === undefined ? {} : { tls: opening.tls }),
    ...(opening.tunnelFarEnd === undefined ? {} : { tunnelFarEnd: opening.tunnelFarEnd }),
    egress: { blocksPrivateHosts: false, source: "default" },
    trust: { certificates: [] },
    policy: opening.policy ?? EDITOR,
  };
}

/** The served record over `impl`, the package's own implementation unless a test hands one. */
export function served(impl: ProviderImpl<unknown> = mtconnectProviderImpl() as ProviderImpl<unknown>) {
  return serve(defineProvider(manifest, impl, MTCONNECT_FUNCTIONS));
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
  return cause instanceof MtconnectFailure && refusalOf(error).kind === cause.kind ? cause : error;
}

/** The contract kind a refusal the view threw carries: the package's own failure's kind. */
export function kindOf(error: unknown): string | undefined {
  return error instanceof MtconnectFailure ? error.kind : undefined;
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

/** A result in the legacy provider's shape: keyed rows, their columns, the warnings and the row cap's bound. */
export interface LegacyResult {
  readonly fields: string[];
  readonly rows: Record<string, unknown>[];
  readonly rowCount: number;
  readonly executionTime: number;
  readonly warnings?: { readonly message: string }[];
  readonly pagination?: { readonly wasLimited: true; readonly totalReturned: number };
}

/**
 * The one result of an execute answer, read back into the legacy provider's result shape. In a result that states
 * sparse rows a row's `undefined` cell is a member the row lacks, so its key is left out of the keyed row, as Studio's
 * host leaves it out, and it is measured as a null, as the SDK's pump measures it.
 */
async function legacyResult(answer: ExecuteAnswer): Promise<LegacyResult> {
  const [result] = answer.results;
  if (result === undefined || answer.results.length !== 1) throw new Error("expected exactly one result");
  const fields = result.columns.map((column) => column.name);
  const sparse = result.sparseRows === true;
  const batch = await result.next({
    maxRows: 1_000_000,
    maxBytes: 256 * 1024 * 1024,
    measure: (row) => encodedRowBytes(sparse ? row.map((cell) => (cell === undefined ? null : cell)) : row),
  });
  await result.close();
  const rows = batch.rows.map((row) => {
    const keyed: Record<string, unknown> = {};
    fields.forEach((name, index) => {
      if (sparse && row[index] === undefined) return;
      keyed[name] = row[index];
    });
    return keyed;
  });
  return {
    fields,
    rows,
    rowCount: result.rowCount ?? rows.length,
    executionTime: answer.executionTimeMs,
    ...(answer.warnings.length === 0 ? {} : { warnings: answer.warnings.map(({ message }) => ({ message })) }),
    ...(answer.boundApplied === true ? { pagination: { wasLimited: true, totalReturned: rows.length } } : {}),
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
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  query(text: string): Promise<LegacyResult>;
  /** The raw execute answer, for a test that reads what the host reads. */
  execute(text: string): Promise<ExecuteAnswer>;
  queryReadOnly(
    statement: string,
    budget: MtconnectAgentBudget,
    mode?: "execute" | "estimate-plan",
  ): Promise<LegacyResult>;
  listContainers(): Promise<readonly Container[]>;
  countObjects(container: readonly string[]): Promise<Readonly<Record<string, KindCount>>>;
  listObjects(container: readonly string[], kind: string): Promise<readonly DatabaseObject[]>;
  describeObject(path: readonly string[], kind?: string): Promise<ObjectDetail>;
  describeObjects(container: readonly string[], kind: string, limit?: number): Promise<ObjectDetailBatch>;
  readObjectSource(path: readonly string[], kind: string): Promise<ObjectSourceDocument>;
  getHealth(): Promise<HealthInfo>;
  getOverview(): Promise<DatabaseOverview>;
}

/**
 * One connection of `opening` to the record over `createTransport`, the package's own implementation built over it
 * (the SDK's text transport where none is handed), or to `record` where a test shares one implementation between
 * connections.
 */
export function servedProvider(
  opening: Opening = {},
  createTransport?: MtcTransportFactory,
  record: ReturnType<typeof served> = served(
    mtconnectProviderImpl(createTransport === undefined ? {} : { createTransport }) as ProviderImpl<unknown>,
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
  const execute = (text: string) =>
    own(record.console.execute(session(), { statement: text, page: { unlimited: true } }, ctx()));
  return {
    record,
    async connect() {
      handle = (await own(record.open(openContext(opening, egress)))).handle;
    },
    async disconnect() {
      const open = handle;
      handle = undefined;
      if (open !== undefined) await record.close(open, ctx());
    },
    query: async (text) => legacyResult(await execute(text)),
    execute,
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
    listContainers: async () => ((await tree({ action: "containers" })) as TreeAnswerOf<"containers">).containers,
    countObjects: async (container) => ((await tree({ action: "count", container })) as TreeAnswerOf<"count">).counts,
    listObjects: async (container, kind) =>
      ((await tree({ action: "list", container, kind })) as TreeAnswerOf<"list">).objects,
    describeObject: async (path, kind = "dataitem") =>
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
    getOverview: async () =>
      (
        (await own(record.monitoring?.panel?.(session(), { panel: "overview" }, ctx()))) as {
          overview: DatabaseOverview;
        }
      ).overview,
  };
}
