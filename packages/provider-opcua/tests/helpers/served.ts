/**
 * The record as Studio's host reaches it, for the package's tests: served through the SDK's `serve`, opened with an
 * editor's or an agent-mode policy, and every answer and refusal read as the host reads it.
 *
 * `servedProvider` is a view of one connection in the legacy provider's own words, so a ported test reads as the
 * legacy one did: `connect` opens a session, `query` runs a console execute, `queryReadOnly` a read-only execute, and
 * `readObjectSource`, `scanKeysPage`, `getHealth` and `getOverview` are the record's Source, key scan, health and
 * overview calls. An answer is
 * read back into the legacy shape (`legacyResult`), and a refusal is thrown as the package's own failure that
 * `toThrown` installed as its cause, so a test still asks for its class; `refusalOf` reads the kind and the words the
 * host reads.
 *
 * A call's context carries a deadline and a signal that never aborts on its own, so the only timer a read meets is the
 * record's own timer of its whole-second budget; a test that stops a call as its caller passes a signal it aborts. The
 * socket egress service is a stand-in, as Studio's host hands its own on every call: `passThroughEgress` answers the
 * runtime's own lookup for every host. Studio's address rule is Studio's, held by its own tests.
 */
import {
  type AdmittedHostPaths,
  type CallContext,
  type DatabaseOverview,
  defineProvider,
  encodedRowBytes,
  type ExecuteAnswer,
  type HealthInfo,
  type KeyScanAnswer,
  type KeyScanRequest,
  type ObjectSourceDocument,
  type OpenContext,
  type OpenPolicy,
  type ProviderImpl,
  type SocketEgress,
  type TunnelFarEnd,
} from "@libredb/provider-sdk/calls";
import { PROVIDER_ERROR_KEY } from "@libredb/provider-sdk/errors";
import { type ServedHandle, serve } from "@libredb/provider-sdk/testing";
import manifest from "../../libredb-provider.json" with { type: "json" };
import { OpcuaError } from "../../src/errors";
import { OPCUA_FUNCTIONS } from "../../src/functions";
import { type OpcuaSeams, opcuaProviderImpl } from "../../src/provider";
import type { OpcuaAgentBudget } from "../../src/read-only-budget";
import { passThroughEgress } from "./egress";
import { declaredEnvironment } from "./environment";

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

/** The agent's read-only operations session, which sends no statement: MCP's inspect_schema opens it. */
export const AGENT_OPERATIONS: OpenPolicy = { ...EDITOR, readOnly: true, sendsStatements: false };

/** The PKI root Studio's host resolves from the manifest's state directory, handed to the open as it hands it. */
const PKI_ROOT = "/app/data/opcua-pki";

/** Studio's default query timeout, which bounded every legacy call where the connection set none. */
const DEFAULT_QUERY_TIMEOUT_MS = 60_000;

/**
 * How much later than the legacy statement timeout an agent read's deadline is set. The record floors the time a call
 * has left to whole seconds and reads its clock after the helper wrote the deadline, so a legacy timeout of N seconds is
 * a deadline N and a half seconds away: it floors to N seconds while the record reads its clock within half a second.
 */
const RECORD_CLOCK_MARGIN_MS = 500;

/** A signal no timer aborts: a call's own stop, never its deadline. */
const NEVER = new AbortController().signal;

/** A call's context: `deadlineMs` from now, the egress service a test hands (null for none), the caller's signal. */
function callContext(
  deadlineMs = DEFAULT_QUERY_TIMEOUT_MS,
  socketEgress: SocketEgress | null = null,
  signal: AbortSignal = NEVER,
): CallContext {
  return {
    deadline: Date.now() + deadlineMs,
    signal,
    env: declaredEnvironment(),
    ...(socketEgress === null ? {} : { socketEgress }),
  };
}

/** What an open is handed. */
export interface Opening {
  readonly connection?: Readonly<Record<string, string | number>>;
  readonly tunnelFarEnd?: TunnelFarEnd;
  readonly admittedHostPaths?: AdmittedHostPaths;
  readonly agentReadRoots?: readonly string[];
  /** The state directory the host resolved; null for an open handed none. Absent: `PKI_ROOT`. */
  readonly stateDirectory?: string | null;
  readonly policy?: OpenPolicy;
  /** The egress service every call is handed; null for none. Absent: one that answers the runtime's resolver. */
  readonly socketEgress?: SocketEgress | null;
}

/** The open context of `opening`, as Studio's host builds it for a package engine. */
function openContext(opening: Opening = {}, egress: SocketEgress | null = passThroughEgress()): OpenContext {
  const stateDirectory = opening.stateDirectory === undefined ? PKI_ROOT : opening.stateDirectory;
  return {
    ...callContext(DEFAULT_QUERY_TIMEOUT_MS, egress),
    engine: "opcua",
    connectionId: "opcua-unit",
    connection: { host: "opc.tcp://127.0.0.1:54840/", ...opening.connection },
    ...(opening.tunnelFarEnd === undefined ? {} : { tunnelFarEnd: opening.tunnelFarEnd }),
    ...(opening.admittedHostPaths === undefined ? {} : { admittedHostPaths: opening.admittedHostPaths }),
    ...(opening.agentReadRoots === undefined ? {} : { agentReadRoots: opening.agentReadRoots }),
    ...(stateDirectory === null ? {} : { stateDirectory }),
    egress: { blocksPrivateHosts: false, source: "default" },
    trust: { certificates: [] },
    policy: opening.policy ?? EDITOR,
  };
}

/** The served record over `impl`, the package's own implementation unless a test hands one. */
export function served(impl: ProviderImpl<unknown> = opcuaProviderImpl() as ProviderImpl<unknown>) {
  return serve(defineProvider(manifest, impl, OPCUA_FUNCTIONS));
}

/** The kind, the outcome and the message of a refusal, as the host reads them: the own record property alone. */
function refusalOf(error: unknown): {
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
  return cause instanceof OpcuaError && refusalOf(error).kind === cause.kind ? cause : error;
}

/** The contract kind a refusal the view threw carries: the package's own failure's kind. */
export function kindOf(error: unknown): string | undefined {
  return error instanceof OpcuaError ? error.kind : undefined;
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

/** A result in the legacy provider's shape: keyed rows, their columns, the count and the warnings. */
export interface LegacyResult {
  readonly fields: string[];
  readonly rows: Record<string, unknown>[];
  readonly rowCount: number;
  readonly executionTime: number;
  readonly warnings?: { readonly message: string; readonly code?: number | string }[];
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
    ...(answer.warnings.length === 0
      ? {}
      : {
          warnings: answer.warnings.map(({ message, code }) => ({ message, ...(code === undefined ? {} : { code }) })),
        }),
  };
}

/** One connection to the served record, in the legacy provider's words. */
export interface ServedProvider {
  readonly record: ReturnType<typeof served>;
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  query(text: string): Promise<LegacyResult>;
  queryReadOnly(
    statement: string,
    budget: OpcuaAgentBudget,
    mode?: "execute" | "estimate-plan",
    signal?: AbortSignal,
  ): Promise<LegacyResult>;
  readObjectSource(path: readonly string[], kind: string): Promise<ObjectSourceDocument>;
  scanKeysPage(request: KeyScanRequest): Promise<KeyScanAnswer>;
  getHealth(): Promise<HealthInfo>;
  getOverview(): Promise<DatabaseOverview>;
  /**
   * The editor's reads of this connection under a call of `deadlineMs` from now and the caller's `signal`, where a test
   * gives a read less time than Studio's default or stops it as its caller.
   */
  within(call: EditorCall): EditorReads;
}

/** The time and the stop an editor's call is handed. */
export interface EditorCall {
  readonly deadlineMs?: number;
  readonly signal?: AbortSignal;
}

/** The editor's reads a test runs under a call of its own. */
export type EditorReads = Pick<ServedProvider, "query" | "readObjectSource" | "scanKeysPage" | "getOverview">;

/**
 * One connection of `opening` to the record over `seams`, the package's own implementation built over them, or to
 * `record` where a test shares one implementation between connections.
 */
export function servedProvider(
  opening: Opening = {},
  seams: OpcuaSeams = {},
  record: ReturnType<typeof served> = served(opcuaProviderImpl(seams) as ProviderImpl<unknown>),
): ServedProvider {
  let handle: ServedHandle | undefined;
  const egress = opening.socketEgress === undefined ? passThroughEgress() : opening.socketEgress;
  const ctx = () => callContext(DEFAULT_QUERY_TIMEOUT_MS, egress);
  const session = (): ServedHandle => {
    if (handle === undefined) throw new Error("Provider is not connected");
    return handle;
  };
  /** The editor's reads, each handed the context `call` makes. */
  const editorReads = (call: () => CallContext): EditorReads => ({
    query: async (text) =>
      legacyResult(
        await own(record.console.execute(session(), { statement: text, page: { unlimited: true } }, call())),
      ),
    readObjectSource: (path, kind) => own(record.objects?.source?.(session(), { path, kind }, call())),
    scanKeysPage: (request) => own(record.objects?.keyScan?.(session(), request, call())),
    getOverview: async () =>
      (
        (await own(record.monitoring?.panel?.(session(), { panel: "overview" }, call()))) as {
          overview: DatabaseOverview;
        }
      ).overview,
  });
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
    query: (text) => editorReads(ctx).query(text),
    async queryReadOnly(statement, budget, mode, signal) {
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
          callContext(budget.statementTimeoutMs + RECORD_CLOCK_MARGIN_MS, egress, signal),
        ),
      );
      return legacyResult(answer);
    },
    readObjectSource: (path, kind) => editorReads(ctx).readObjectSource(path, kind),
    scanKeysPage: (request) => editorReads(ctx).scanKeysPage(request),
    getHealth: () => own(record.health(session(), ctx())),
    getOverview: () => editorReads(ctx).getOverview(),
    within: (call) =>
      editorReads(() => callContext(call.deadlineMs ?? DEFAULT_QUERY_TIMEOUT_MS, egress, call.signal ?? NEVER)),
  };
}
