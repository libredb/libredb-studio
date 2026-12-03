/**
 * The record as Studio's host reaches it, for the package's tests: served through the SDK's `serve`, opened with an
 * editor's or an agent-mode policy on a broker a test names, and every answer and refusal read as the host reads it.
 *
 * The socket egress service is a stand-in, as Studio's host hands its own on every call: `PASS_THROUGH_EGRESS` answers
 * the runtime's own lookup for every host, so a loopback fake peer is reached; a test that holds the service's refusal
 * hands its own. Studio's address rule is Studio's, held by its own tests.
 */
import {
  type CallContext,
  defineProvider,
  encodedRowBytes,
  envReader,
  type ExecuteAnswer,
  type OpenContext,
  type OpenPolicy,
  type ProviderImpl,
  type ReadBudget,
  type SocketEgress,
} from "@libredb/provider-sdk/calls";
import { PROVIDER_ERROR_KEY } from "@libredb/provider-sdk/errors";
import { type ServedHandle, serve } from "@libredb/provider-sdk/testing";
import manifest from "../../libredb-provider.json" with { type: "json" };
import { RABBITMQ_FUNCTIONS } from "../../src/functions";
import { rabbitmqProviderImpl } from "../../src/provider";
import { type ConnectionOverrides, rabbitmqConnection } from "./connection";
import { PASS_THROUGH_EGRESS } from "./egress";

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

/** The agent's read-only metadata session. */
export const AGENT_METADATA: OpenPolicy = { ...EDITOR, readOnly: true, sendsStatements: false };

/**
 * A call's context: `deadlineMs` after `now`, the egress service a test hands (null for none). `now` is the process
 * clock unless a test hands the instant of a fixed clock seam it gave the implementation, so the time the package
 * reads as left is exactly `deadlineMs`; the call's signal still aborts at the deadline on the process clock.
 */
export function callContext(
  deadlineMs = 60_000,
  socketEgress: SocketEgress | null = PASS_THROUGH_EGRESS,
  now: number = Date.now(),
): CallContext {
  return {
    deadline: now + deadlineMs,
    signal: AbortSignal.timeout(Math.max(0, now + deadlineMs - Date.now())),
    env: envReader([], () => undefined),
    ...(socketEgress === null ? {} : { socketEgress }),
  };
}

/** What an open is handed: the connection's fields and TLS, the policy, and the egress service. */
export interface Opening {
  readonly connection?: ConnectionOverrides;
  readonly policy?: OpenPolicy;
  /** The egress service the open is handed; null for none. */
  readonly socketEgress?: SocketEgress | null;
  readonly deadlineMs?: number;
}

/** The open context of `opening`, as Studio's host builds it for a package engine. */
export function openContext(opening: Opening = {}): OpenContext {
  const { connection, tls } = rabbitmqConnection(opening.connection);
  return {
    ...callContext(
      opening.deadlineMs ?? 60_000,
      opening.socketEgress === undefined ? PASS_THROUGH_EGRESS : opening.socketEgress,
    ),
    engine: "rabbitmq",
    connectionId: "rabbitmq-unit",
    connection,
    ...(tls === undefined ? {} : { tls }),
    egress: { blocksPrivateHosts: false, source: "default" },
    trust: { certificates: [] },
    policy: opening.policy ?? EDITOR,
  };
}

/** The served record over `impl`, the package's own implementation unless a test hands one, with its function table. */
export function served(impl: ProviderImpl<unknown> = rabbitmqProviderImpl() as ProviderImpl<unknown>) {
  return serve(defineProvider(manifest, impl, RABBITMQ_FUNCTIONS));
}

/** The one result of an execute answer: its columns, its rows keyed by column, its row count and the rest. */
export async function answered(answer: ExecuteAnswer) {
  const [result] = answer.results;
  const fields = result?.columns.map((column) => column.name) ?? [];
  const batch = await result?.next({ maxRows: 1_000_000, maxBytes: 256 * 1024 * 1024, measure: encodedRowBytes });
  await result?.close();
  const rows = (batch?.rows ?? []).map((row) => Object.fromEntries(fields.map((name, i) => [name, row[i]])));
  return {
    fields,
    rows,
    rowCount: result?.rowCount,
    warnings: answer.warnings,
    executionTimeMs: answer.executionTimeMs,
    pageApplied: answer.pageApplied,
    ...(answer.boundApplied === undefined ? {} : { boundApplied: answer.boundApplied }),
  };
}

/** An agent read of `statement` on a read-only statement session, under `budget`. */
export function readOnly(
  provider: ProviderImpl<ServedHandle>,
  handle: ServedHandle,
  statement: string,
  budget: ReadBudget = { maxRows: 1000, maxBytes: 1_000_000 },
  ctx: CallContext = callContext(30_000),
  mode?: "execute" | "estimate-plan",
) {
  return provider.console.execute(
    handle,
    { statement, page: { unlimited: true }, readOnly: { budget, ...(mode === undefined ? {} : { mode }) } },
    ctx,
  );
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
