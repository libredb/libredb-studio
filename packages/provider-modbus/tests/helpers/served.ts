/**
 * The record as Studio's host reaches it, for the package's tests: served through the SDK's `serve`, opened with an
 * editor's or an agent-mode policy on a device a test names, and every answer and refusal read as the host reads it.
 *
 * The socket egress service is a stand-in, as Studio's host hands its own on every call: `PASS_THROUGH` answers the
 * runtime's own lookup for every host, so a loopback fake device is reached; a test that holds the service's refusal
 * hands its own. Studio's address rule is Studio's, held by its own tests.
 */
import { lookup as dnsLookup } from "node:dns";
import type { LookupFunction } from "node:net";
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
  type TlsSettings,
} from "@libredb/provider-sdk/calls";
import { PROVIDER_ERROR_KEY } from "@libredb/provider-sdk/errors";
import { type ServedHandle, serve } from "@libredb/provider-sdk/testing";
import manifest from "../../libredb-provider.json" with { type: "json" };
import { MODBUS_FUNCTIONS } from "../../src/functions";
import { modbusProviderImpl } from "../../src/provider";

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

/** The agent's read-only metadata session. */
export const AGENT_METADATA: OpenPolicy = { ...EDITOR, readOnly: true, sendsStatements: false };

/** The stand-in egress service: every host dials through the runtime's own lookup. */
const PASS_THROUGH: SocketEgress = { lookup: () => dnsLookup as unknown as LookupFunction };

export function callContext(deadlineMs = 60_000, socketEgress: SocketEgress | null = PASS_THROUGH): CallContext {
  return {
    deadline: Date.now() + deadlineMs,
    signal: AbortSignal.timeout(deadlineMs),
    env: envReader([], () => undefined),
    ...(socketEgress === null ? {} : { socketEgress }),
  };
}

/** What an open is handed: the device's address, its register map, the policy, TLS and the egress service. */
export interface Opening {
  readonly host?: string;
  readonly port: number;
  readonly registerMap?: string;
  readonly policy?: OpenPolicy;
  readonly tls?: TlsSettings;
  /** The egress service the open and every later call is handed; null for none. */
  readonly socketEgress?: SocketEgress | null;
}

/** The open context of `opening`, as Studio's host builds it for a package engine. */
export function openContext(opening: Opening): OpenContext {
  return {
    ...callContext(60_000, opening.socketEgress === undefined ? PASS_THROUGH : opening.socketEgress),
    engine: "modbus",
    connectionId: "modbus-unit",
    connection: {
      host: opening.host ?? "127.0.0.1",
      port: opening.port,
      ...(opening.registerMap === undefined ? {} : { registerMap: opening.registerMap }),
    },
    ...(opening.tls === undefined ? {} : { tls: opening.tls }),
    egress: { blocksPrivateHosts: false, source: "default" },
    trust: { certificates: [] },
    policy: opening.policy ?? EDITOR,
  };
}

/** The served record over `impl`, the package's own implementation unless a test hands one, and its function table. */
export function served(impl: ProviderImpl<unknown> = modbusProviderImpl() as ProviderImpl<unknown>) {
  return serve(defineProvider(manifest, impl, MODBUS_FUNCTIONS));
}

/** A served session opened with `opening`, on `provider` where a test hands one sharing an implementation. */
export async function opened(opening: Opening, provider: ProviderImpl<ServedHandle> = served()) {
  const answer = await provider.open(openContext(opening));
  return { provider, handle: answer.handle, answer };
}

/** The one result of an execute answer: its columns, its rows keyed by column, its row count. */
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
  };
}

/** The console's run of `statement` on an editor session. */
export async function query(provider: ProviderImpl<ServedHandle>, handle: ServedHandle, statement: string) {
  return answered(await provider.console.execute(handle, { statement, page: { unlimited: true } }, callContext()));
}

/** An agent read of `statement` on a read-only statement session, under `budget`. */
export function readOnly(
  provider: ProviderImpl<ServedHandle>,
  handle: ServedHandle,
  statement: string,
  budget: ReadBudget = { maxRows: 1000, maxBytes: 1_000_000 },
  ctx: CallContext = callContext(30_000),
) {
  return provider.console.execute(handle, { statement, page: { unlimited: true }, readOnly: { budget } }, ctx);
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
