/**
 * The record as Studio's host reaches it, for the package's tests: served through the SDK's `serve`, opened with an
 * editor's or an agent-mode policy, and every answer and refusal read as the host reads it.
 *
 * `servedProvider` is a view of one connection in the legacy provider's own words, so a ported test reads as the legacy
 * one did: `connect` opens a session, `query` runs a console execute of every row, `execute` one with the page a test
 * names, `queryReadOnly` a read-only execute under the page Studio's host sends, `reading` a curated reading as the
 * host asks for it (the legacy `readClusterUsage` and `readWorkloadProfile`), `testConnectionCautions` the Test
 * Connection check, and each tree, Source and panel call is the record's call of the same name. Each call is handed
 * a fresh context whose deadline is the connection's query timeout from now, as the legacy provider bounded every call
 * by it, and the egress service a test hands (a recording one that answers 127.0.0.1 by default).
 *
 * The record's clock is the helper's (`CLOCK`): it stands still at the instant the latest context was written
 * (`mark`), which is the wall clock's then, so Studio's own check that a deadline has not passed reads it as the host
 * would, and every time the record measures is measured from that instant. A context's signal is a real timer a second
 * longer than its deadline, so the record's own bounds end a request first. The record reaches the wire through its
 * `createTransport` seam, a recording or replaying transport a test made; its timer is the real one
 * unless a test hands another, so the agent's statement time ends a read only once that time has passed.
 *
 * An answer is read back into the legacy shape (`legacyResult`), and a refusal is thrown as the package's own failure
 * `toThrown` installed as its cause, so a test still asks for its class; `refusalOf` reads the kind, the outcome and
 * the words the host reads.
 */
import {
  type AgentReadingAnswer,
  type CallContext,
  type CheckCaution,
  type DatabaseObject,
  type DatabaseOverview,
  defineProvider,
  encodedRowBytes,
  type ExecuteAnswer,
  type HealthInfo,
  type KindCount,
  type ObjectDetail,
  type ObjectDetailBatch,
  type ObjectSourceDocument,
  type OpenAnswer,
  type OpenContext,
  type OpenPolicy,
  type PageBound,
  type ProviderImpl,
  type SocketEgress,
  type TlsSettings,
  type TreeAnswerOf,
  type TreeRequest,
} from "@libredb/provider-sdk/calls";
import { PROVIDER_ERROR_KEY } from "@libredb/provider-sdk/errors";
import { type ServedHandle, serve } from "@libredb/provider-sdk/testing";
import manifest from "../../libredb-provider.json" with { type: "json" };
import type { KubernetesSeams, KubernetesTransportFactory } from "../../src/client";
import type { KubectlResult } from "../../src/console/context";
import { KubernetesFailure } from "../../src/failures";
import { KUBERNETES_FUNCTIONS } from "../../src/functions";
import { kubernetesProviderImpl } from "../../src/provider";
import type { KubernetesAgentBudget } from "../../src/read-only-budget";
import type { ProviderManifest } from "@libredb/provider-sdk/manifest";
import { declaredEnv, kubernetesConnection, type TestConnection } from "./connection";
import { loopbackEgress } from "./egress";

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

/** What the record reaches the wire through: a recording transport (tests/helpers/transport.ts) or a replay's. */
export interface WireTransport {
  readonly factory: KubernetesTransportFactory;
}

/** The legacy tests' query timeout, which bounded every legacy call. */
const QUERY_TIMEOUT_MS = 30_000;

/** A clock that stands at one instant until a context is written on it. */
interface TestClock {
  now(): number;
  /** Stands the clock at the wall clock's now, and answers that instant: what a new context's deadline counts from. */
  mark(): number;
}

function testClock(): TestClock {
  let at = Date.now();
  return {
    now: () => at,
    mark() {
      at = Date.now();
      return at;
    },
  };
}

/** The clock every context of this helper is written on, and the record's `now` seam. */
const CLOCK: TestClock = testClock();

/** A call's context: `deadlineMs` from the clock's mark, the egress service a test hands (null for none). */
function callContext(deadlineMs = QUERY_TIMEOUT_MS, socketEgress: SocketEgress | null = null): CallContext {
  return {
    deadline: CLOCK.mark() + deadlineMs,
    // A second past the deadline, so the record's own bounds are what end a request here.
    signal: AbortSignal.timeout(Math.max(1, deadlineMs) + 1_000),
    env: declaredEnv(),
    ...(socketEgress === null ? {} : { socketEgress }),
  };
}

/** What an open is handed. */
export interface Opening {
  /** The connection's fields as `kubernetesConnection` writes them, its TLS settings under `ssl`. */
  readonly connection?: TestConnection;
  readonly policy?: OpenPolicy;
  /** The egress service every call is handed; null for none. Absent: one that answers 127.0.0.1 for every host. */
  readonly socketEgress?: SocketEgress | null;
  /** The open's statement timeout, the legacy connection's query timeout; 30 s where a test names none. */
  readonly queryTimeout?: number;
  /** The signal of the open's call; a real timer a second past its deadline where a test hands none. */
  readonly signal?: AbortSignal;
}

/** The open context of `opening`, as Studio's host builds it for a package engine. */
export function openContext(opening: Opening = {}, egress: SocketEgress | null = loopbackEgress()): OpenContext {
  const { ssl, ...fields } = kubernetesConnection(opening.connection);
  const timeout = opening.queryTimeout ?? QUERY_TIMEOUT_MS;
  const ctx = callContext(timeout, egress);
  return {
    ...ctx,
    ...(opening.signal === undefined ? {} : { signal: opening.signal }),
    engine: "kubernetes",
    connectionId: "kubernetes-unit",
    connection: fields as OpenContext["connection"],
    ...(ssl === undefined || ssl === null ? {} : { tls: ssl as TlsSettings }),
    statementTimeoutMs: timeout,
    egress: { blocksPrivateHosts: false, source: "default" },
    trust: { certificates: [] },
    policy: opening.policy ?? EDITOR,
  };
}

/** The record's seams over `transport`: its factory, the helper's clock and no jitter; the timer is the real one. */
function servedSeams(transport: WireTransport): Partial<KubernetesSeams> {
  return { createTransport: transport.factory, now: CLOCK.now, random: () => 0 };
}

/** The served record over `seams`, with the package's function table, as the entry defines it. */
function served(seams: Partial<KubernetesSeams>) {
  const impl = kubernetesProviderImpl({ now: CLOCK.now, ...seams }) as ProviderImpl<unknown>;
  return serve(defineProvider(manifest, impl, KUBERNETES_FUNCTIONS));
}

/** The row ceiling the manifest states for the curated reading `id`, which Studio's host sends as `maxRows`. */
function rowCeiling(id: string): number {
  const [engine] = (manifest as unknown as ProviderManifest).engines;
  const stated = engine?.statementLanguageData?.agent?.readings?.find((reading) => reading.id === id);
  if (stated === undefined) throw new Error(`the manifest states no reading ${id}`);
  return stated.rowCeiling;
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
  return cause instanceof KubernetesFailure && refusalOf(error).kind === cause.kind ? cause : error;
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

/** What a call rejected with, read by a plain await. */
export async function rejection(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    (answer) => {
      throw new Error(`expected a refusal, got ${JSON.stringify(answer)}`);
    },
    (error: unknown) => error,
  );
}

/** The one result of an execute answer, read back into the legacy provider's result shape. */
export async function legacyResult(answer: ExecuteAnswer): Promise<KubectlResult> {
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
  const columnTypes = Object.fromEntries(
    result.columns.flatMap((column) => (column.type === undefined ? [] : [[column.name, column.type]])),
  );
  return {
    fields,
    rows,
    rowCount: result.rowCount ?? rows.length,
    executionTime: answer.executionTimeMs,
    ...(Object.keys(columnTypes).length === 0 ? {} : { columnTypes }),
    ...(answer.warnings.length === 0 ? {} : { warnings: [...answer.warnings] }),
  };
}

/** One connection to the served record, in the legacy provider's words. */
export interface ServedProvider {
  /** The open's answer, once connected. */
  opened(): OpenAnswer<ServedHandle>;
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  query(text: string, queryId?: string): Promise<KubectlResult>;
  /** The raw execute answer of `text` under `page`, for a test that reads what the host reads. */
  execute(text: string, page: PageBound, queryId?: string): Promise<ExecuteAnswer>;
  /** What an execute of every row of `text` rejected with, as the host reads it, the package's failure as its cause. */
  refusedExecute(text: string): Promise<unknown>;
  /** A read-only execute from the first row, or from `offset` where a test names a paged call's. */
  queryReadOnly(
    statement: string,
    budget: KubernetesAgentBudget,
    mode?: "execute" | "estimate-plan",
    offset?: number,
  ): Promise<KubectlResult>;
  /**
   * The curated reading `reading` with `input`, as Studio's host asks for it: the reading's own row ceiling as its
   * rows, the budget's bytes, and the budget's time as the call's.
   */
  reading(
    reading: string,
    input: Readonly<Record<string, string>>,
    budget: KubernetesAgentBudget,
  ): Promise<AgentReadingAnswer>;
  cancelQuery(queryId: string): Promise<boolean>;
  testConnectionCautions(): Promise<readonly CheckCaution[]>;
  listContainers(): Promise<TreeAnswerOf<"containers">["containers"]>;
  countObjects(container: readonly string[]): Promise<Readonly<Record<string, KindCount>>>;
  listObjects(container: readonly string[], kind: string): Promise<readonly DatabaseObject[]>;
  describeObject(path: readonly string[], kind: string): Promise<ObjectDetail>;
  describeObjects(container: readonly string[], kind: string): Promise<ObjectDetailBatch>;
  readObjectSource(path: readonly string[], kind: string): Promise<ObjectSourceDocument>;
  getHealth(): Promise<HealthInfo>;
  getOverview(): Promise<DatabaseOverview>;
}

/**
 * One connection of `opening` to the record served over `transport`, with the helper's clock and the real timer
 * unless `seams` names others.
 */
export function servedProvider(
  transport: WireTransport,
  opening: Opening = {},
  seams: Partial<KubernetesSeams> = {},
): ServedProvider {
  const record = served({ ...servedSeams(transport), ...seams });
  let answer: OpenAnswer<ServedHandle> | undefined;
  const egress = opening.socketEgress === undefined ? loopbackEgress() : opening.socketEgress;
  const timeout = opening.queryTimeout ?? QUERY_TIMEOUT_MS;
  const ctx = () => callContext(timeout, egress);
  const session = (): ServedHandle => {
    if (answer === undefined) throw new Error("Provider is not connected");
    return answer.handle;
  };
  const tree = async (request: TreeRequest) => own(record.objects?.tree?.(session(), request, ctx()));
  const execute = (text: string, page: PageBound, queryId?: string) =>
    own(
      record.console.execute(
        session(),
        { statement: text, page, ...(queryId === undefined ? {} : { runId: queryId }) },
        ctx(),
      ),
    );
  return {
    opened() {
      if (answer === undefined) throw new Error("Provider is not connected");
      return answer;
    },
    async connect() {
      answer = await own(record.open(openContext(opening, egress)));
    },
    async disconnect() {
      const open = answer;
      answer = undefined;
      if (open !== undefined) await record.close(open.handle, ctx());
    },
    query: async (text, queryId) => legacyResult(await execute(text, { unlimited: true }, queryId)),
    execute,
    refusedExecute: (text) =>
      rejection(record.console.execute(session(), { statement: text, page: { unlimited: true } }, ctx())),
    async queryReadOnly(statement, budget, mode, offset = 0) {
      const read = await own(
        record.console.execute(
          session(),
          {
            statement,
            // The page Studio's host sends a package's read-only statement session (`readOnlySessionPage` in
            // src/lib/api/read-only-execute.ts): one row past the row budget from the first row, every row for a plan,
            // and a paged call's own offset.
            page: mode === "estimate-plan" ? { unlimited: true } : { limit: budget.maxResultRows + 1, offset },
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
    reading: async (reading, input, budget) =>
      own(
        record.agent?.reading?.(
          session(),
          { reading, input, maxRows: rowCeiling(reading), maxBytes: budget.maxResultBytes },
          callContext(budget.statementTimeoutMs, egress),
        ),
      ),
    async cancelQuery(queryId) {
      return (await own(record.console.cancel?.(session(), { runId: queryId }, ctx()))).cancelled;
    },
    testConnectionCautions: async () => (await own(record.testConnection?.check?.(session(), ctx()))).cautions,
    listContainers: async () => ((await tree({ action: "containers" })) as TreeAnswerOf<"containers">).containers,
    countObjects: async (container) => ((await tree({ action: "count", container })) as TreeAnswerOf<"count">).counts,
    listObjects: async (container, kind) =>
      ((await tree({ action: "list", container, kind })) as TreeAnswerOf<"list">).objects,
    describeObject: async (path, kind) =>
      ((await tree({ action: "describe", path, kind })) as TreeAnswerOf<"describe">).detail,
    describeObjects: async (container, kind) =>
      (await tree({ action: "describeMany", container, kind })) as TreeAnswerOf<"describeMany">,
    readObjectSource: (path, kind) => own(record.objects?.source?.(session(), { path, kind }, ctx())),
    getHealth: () => own(record.health(session(), ctx())),
    async getOverview() {
      const panel = await own(record.monitoring?.panel?.(session(), { panel: "overview" }, ctx()));
      if (!("overview" in panel)) throw new Error("expected the overview panel");
      return panel.overview;
    },
  };
}
