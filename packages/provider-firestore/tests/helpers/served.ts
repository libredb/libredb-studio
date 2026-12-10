/**
 * The record as Studio's host reaches it, for the package's tests: served through the SDK's `serve`, opened with an
 * editor's or an agent-mode policy, and every answer and refusal read as the host reads it. Adapted from the
 * Prometheus package's tests/helpers/served.ts.
 *
 * `servedProvider` is a view of one connection in the legacy provider's own words, so a ported test reads as the
 * legacy one did: `connect` opens a session, `disconnect` closes it, `connectWarnings` runs the Test Connection check,
 * `query` runs a console execute, `queryReadOnly` a read-only execute, `cancelQuery` a console cancel, and each tree,
 * Source, Keys panel, panel and health call is the record's call of the same name. Each call is handed a fresh context
 * whose deadline is the connection's query timeout from now, the open's statement timeout, the egress service a test
 * hands, and the environment the test's seams read, each written on the test clock (`CLOCK`) the record reads through
 * its `now` seam. The clock stands still at the instant the latest context was written (`mark`), which is the wall
 * clock's then, so Studio's own check that a deadline has not passed reads it as the host would, and the time a
 * read-only execute has left is exactly the deadline the test asked for. A context's signal is a real timer a second
 * longer than its deadline, so the record's own deadline ends a request first.
 *
 * A read-only execute carries the read allowance the test hands, as the host carries the run's; a tree call carries
 * one only where the test hands it, as the host hands the run's to each tree call of an agent run's grounding walk and
 * to no other tree call.
 *
 * An answer is read back into the legacy provider's result shape (`ServedResult`), and a refusal is thrown as the
 * package's own failure that `toThrown` installed as its cause, so a test still asks for its class; `refusalOf` reads
 * the kind, the outcome and the words the host reads.
 */
import {
  type CallContext,
  type CheckCaution,
  type ConnectionFieldValues,
  type DatabaseObject,
  type DatabaseOverview,
  defineProvider,
  type EnvReader,
  type ExecuteAnswer,
  encodedRowBytes,
  envReader,
  type HealthInfo,
  type KeyScanAnswer,
  type KeyScanRequest,
  type KindCount,
  type MonitoringPanelRequest,
  type ObjectDetail,
  type ObjectDetailBatch,
  type ObjectSourceDocument,
  type OpenContext,
  type OpenPolicy,
  type ProviderImpl,
  type ReadAllowance,
  type SocketEgress,
  type TreeAnswerOf,
  type TreeRequest,
  type Warning,
} from "@libredb/provider-sdk/calls";
import { PROVIDER_ERROR_KEY } from "@libredb/provider-sdk/errors";
import type { EnvDeclaration } from "@libredb/provider-sdk/manifest";
import { type ServedHandle, serve } from "@libredb/provider-sdk/testing";
import manifest from "../../libredb-provider.json" with { type: "json" };
import { FIRESTORE_FUNCTIONS } from "../../src/functions";
import { FirestoreFailure } from "../../src/kinds";
import { firestoreProviderImpl } from "../../src/provider";
import type { FirestoreAgentBudget } from "../../src/read-only-budget";
import type { FirestoreSeams } from "../../src/seams";
import { recordingEgress } from "./egress";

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
const DEFAULT_QUERY_TIMEOUT_MS = 60_000;

/** A clock that stands at one instant until a context is written on it. */
export interface TestClock {
  now(): number;
  /** Stands the clock at the wall clock's now, and answers that instant: what a new context's deadline counts from. */
  mark(): number;
}

/** The clock every context of this helper is written on, and the record's `now` seam. */
export const CLOCK: TestClock = (() => {
  let at = Date.now();
  return {
    now: () => at,
    mark() {
      at = Date.now();
      return at;
    },
  };
})();

/** The environment of a test that sets no variable: the manifest's declared reader over nothing. */
const NO_ENV: EnvReader = envReader(manifest.runtime.env as readonly EnvDeclaration[], () => undefined);

/** What a call's context carries beyond its deadline. */
export interface CallExtras {
  readonly env?: EnvReader;
  /** The egress service; null for none. */
  readonly socketEgress?: SocketEgress | null;
  readonly readAllowance?: ReadAllowance;
}

/** A call's context: `deadlineMs` from the clock's mark, and what `extras` carries. */
export function callContext(deadlineMs: number, extras: CallExtras = {}): CallContext {
  const egress = extras.socketEgress === undefined ? recordingEgress() : extras.socketEgress;
  return {
    deadline: CLOCK.mark() + deadlineMs,
    // A second past the deadline, so the record's own deadline is what ends a request here.
    signal: AbortSignal.timeout(Math.max(1, deadlineMs) + 1_000),
    env: extras.env ?? NO_ENV,
    ...(egress === null ? {} : { socketEgress: egress }),
    ...(extras.readAllowance === undefined ? {} : { readAllowance: extras.readAllowance }),
  };
}

/** What an open is handed. */
export interface Opening {
  /** The connection's fields: Project ID, Database ID and the credential. */
  readonly connection?: ConnectionFieldValues;
  readonly policy?: OpenPolicy;
  /** The egress service every call is handed; null for none. Absent: one that records every host it is asked. */
  readonly socketEgress?: SocketEgress | null;
  /** The metadata egress service the open is handed, as Studio hands one to a granted, opted-in seed; absent: none. */
  readonly metadataEgress?: SocketEgress;
  /** The legacy connection's query timeout: the open's statement timeout and every call's deadline from its start. */
  readonly queryTimeout?: number;
}

/** The open context of `opening`, as Studio's host builds it for a package engine. */
export function openContext(opening: Opening, extras: CallExtras): OpenContext {
  const queryTimeout = opening.queryTimeout ?? DEFAULT_QUERY_TIMEOUT_MS;
  return {
    ...callContext(queryTimeout, extras),
    engine: "firestore",
    connectionId: "firestore-unit",
    connection: { ...opening.connection },
    egress: { blocksPrivateHosts: false, source: "default" },
    trust: { certificates: [] },
    policy: opening.policy ?? EDITOR,
    statementTimeoutMs: queryTimeout,
    ...(opening.metadataEgress === undefined ? {} : { metadataEgress: opening.metadataEgress }),
  };
}

/** The served record over `impl` and the package's function table, as the entry defines it. */
export function served(impl: ProviderImpl<unknown>) {
  return serve(defineProvider(manifest, impl, FIRESTORE_FUNCTIONS));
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
  return cause instanceof FirestoreFailure && refusalOf(error).kind === cause.kind ? cause : error;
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

/** One console answer in the legacy provider's result shape. */
export interface ServedResult {
  readonly fields: string[];
  readonly rows: Record<string, unknown>[];
  readonly rowCount: number;
  readonly executionTime: number;
  readonly columnTypes?: Record<string, string>;
  readonly warnings?: Warning[];
}

/** The one result of an execute answer, read back into the legacy provider's result shape. */
async function legacyResult(answer: ExecuteAnswer): Promise<ServedResult> {
  const [result] = answer.results;
  if (result === undefined || answer.results.length !== 1) throw new Error("expected exactly one result");
  const fields = result.columns.map((column) => column.name);
  // A sparse row's missing member is measured as null, as Studio's host measures it.
  const measure = (row: readonly unknown[]) => encodedRowBytes(row.map((cell) => (cell === undefined ? null : cell)));
  const batch = await result.next({ maxRows: 1_000_000, maxBytes: 256 * 1024 * 1024, measure });
  await result.close();
  const rows = batch.rows.map((row) => {
    const keyed: Record<string, unknown> = {};
    fields.forEach((name, index) => {
      // A sparse row leaves out the members its document does not hold.
      if (row[index] !== undefined) keyed[name] = row[index];
    });
    return keyed;
  });
  const typed = result.columns.filter((column) => column.type !== undefined);
  return {
    fields,
    rows,
    rowCount: result.rowCount ?? rows.length,
    executionTime: answer.executionTimeMs,
    ...(typed.length === 0
      ? {}
      : { columnTypes: Object.fromEntries(typed.map((column) => [column.name, column.type as string])) }),
    ...(answer.warnings.length === 0 ? {} : { warnings: answer.warnings.map((warning) => ({ ...warning })) }),
  };
}

/** One connection to the served record, in the legacy provider's words. */
export interface ServedProvider {
  readonly record: ReturnType<typeof served>;
  connect(): Promise<void>;
  isConnected(): boolean;
  disconnect(): Promise<void>;
  /** The open session's handle, for a test that calls the record itself. */
  handle(): ServedHandle;
  /** A fresh call context, as every call of this connection is handed. */
  context(): CallContext;
  /** The Test Connection check's cautions, as the record answers them; none with no session. */
  cautions(): Promise<readonly CheckCaution[]>;
  /** The Test Connection check's cautions, as the legacy provider's connect warnings. */
  connectWarnings(): Promise<{ readonly message: string }[]>;
  query(text: string, queryId?: string): Promise<ServedResult>;
  queryReadOnly(
    statement: string,
    budget: FirestoreAgentBudget,
    allowance?: ReadAllowance,
    mode?: "execute" | "estimate-plan",
  ): Promise<ServedResult>;
  cancelQuery(queryId: string): Promise<boolean>;
  listContainers(): Promise<readonly unknown[]>;
  countObjects(container: readonly string[], allowance?: ReadAllowance): Promise<Readonly<Record<string, KindCount>>>;
  listObjects(
    container: readonly string[],
    kind: string,
    allowance?: ReadAllowance,
  ): Promise<readonly DatabaseObject[]>;
  describeObject(path: readonly string[], kind: string): Promise<ObjectDetail>;
  describeObjects(
    container: readonly string[],
    kind: string,
    limit?: number,
    allowance?: ReadAllowance,
  ): Promise<ObjectDetailBatch>;
  readObjectSource(path: readonly string[], kind: string): Promise<ObjectSourceDocument>;
  scanKeysPage(request: KeyScanRequest): Promise<KeyScanAnswer>;
  getHealth(): Promise<HealthInfo>;
  getOverview(): Promise<DatabaseOverview>;
  /** One panel request as the host sends it, answered as the record answers it. */
  panel(request: MonitoringPanelRequest): Promise<Record<string, unknown>>;
}

/** The seams a test builds the record over: any member of FirestoreSeams, its environment included. */
export type TestSeams = Partial<FirestoreSeams>;

/**
 * One connection of `opening` to the record built over `seams` (the SDK's own transport, timers and files for every
 * member a test leaves out) and the helper's clock; the environment every call carries is the seams' own, or none.
 */
export function servedProvider(opening: Opening, seams: TestSeams = {}): ServedProvider {
  const { env, ...rest } = seams;
  const record = served(firestoreProviderImpl({ ...rest, now: CLOCK.now }) as ProviderImpl<unknown>);
  let handle: ServedHandle | undefined;
  const queryTimeout = opening.queryTimeout ?? DEFAULT_QUERY_TIMEOUT_MS;
  const egress = opening.socketEgress === undefined ? recordingEgress() : opening.socketEgress;
  const extras = (readAllowance?: ReadAllowance): CallExtras => ({
    ...(env === undefined ? {} : { env }),
    socketEgress: egress,
    ...(readAllowance === undefined ? {} : { readAllowance }),
  });
  const ctx = (readAllowance?: ReadAllowance) => callContext(queryTimeout, extras(readAllowance));
  const session = (): ServedHandle => {
    if (handle === undefined) throw new Error("Provider is not connected");
    return handle;
  };
  const tree = async (request: TreeRequest, allowance?: ReadAllowance) =>
    own(record.objects?.tree?.(session(), request, ctx(allowance)));
  const panel = async (request: MonitoringPanelRequest) =>
    own(record.monitoring?.panel?.(session(), request, ctx())) as Promise<Record<string, unknown>>;
  return {
    record,
    async connect() {
      const open = handle;
      handle = undefined;
      if (open !== undefined) await record.close(open, ctx());
      const answer = await own(record.open(openContext(opening, extras())));
      handle = answer.handle;
    },
    isConnected: () => handle !== undefined,
    async disconnect() {
      const open = handle;
      handle = undefined;
      if (open !== undefined) await record.close(open, ctx());
    },
    handle: session,
    context: () => ctx(),
    async cautions() {
      if (handle === undefined) return [];
      return (await own(record.testConnection?.check?.(handle, ctx()))).cautions;
    },
    async connectWarnings() {
      return (await this.cautions()).map((caution) => ({ message: caution.text }));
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
    async queryReadOnly(statement, budget, allowance, mode) {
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
          callContext(budget.statementTimeoutMs, extras(allowance)),
        ),
      );
      return legacyResult(answer);
    },
    async cancelQuery(queryId) {
      return (await own(record.console.cancel?.(session(), { runId: queryId }, ctx()))).cancelled;
    },
    listContainers: async () => ((await tree({ action: "containers" })) as TreeAnswerOf<"containers">).containers,
    countObjects: async (container, allowance) =>
      ((await tree({ action: "count", container }, allowance)) as TreeAnswerOf<"count">).counts,
    listObjects: async (container, kind, allowance) =>
      ((await tree({ action: "list", container, kind }, allowance)) as TreeAnswerOf<"list">).objects,
    describeObject: async (path, kind) =>
      ((await tree({ action: "describe", path, kind })) as TreeAnswerOf<"describe">).detail,
    describeObjects: async (container, kind, limit, allowance) =>
      (await tree(
        { action: "describeMany", container, kind, ...(limit === undefined ? {} : { limit }) },
        allowance,
      )) as TreeAnswerOf<"describeMany">,
    readObjectSource: (path, kind) => own(record.objects?.source?.(session(), { path, kind }, ctx())),
    scanKeysPage: (request) => own(record.objects?.keyScan?.(session(), request, ctx())),
    getHealth: () => own(record.health(session(), ctx())),
    getOverview: async () => (await panel({ panel: "overview" })).overview as DatabaseOverview,
    panel,
  };
}
