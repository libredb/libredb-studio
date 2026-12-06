/**
 * The record as Studio's host reaches it, for the package's tests: served through the SDK's `serve`, opened with an
 * editor's or an agent-mode policy on a connection a test shapes, and every answer and refusal read as the host reads
 * it.
 */
import { lookup as dnsLookup } from "node:dns";
import type { LookupFunction } from "node:net";
import {
  type CallContext,
  type ConnectionFieldValues,
  defineProvider,
  encodedRowBytes,
  envReader,
  type ExecuteAnswer,
  type OpenContext,
  type OpenPolicy,
  type ProviderImpl,
  type TlsSettings,
} from "@libredb/provider-sdk/calls";
import { PROVIDER_ERROR_KEY } from "@libredb/provider-sdk/errors";
import { type ServedHandle, serve } from "@libredb/provider-sdk/testing";
import manifest from "../../libredb-provider.json" with { type: "json" };
import { LIBSQL_FUNCTIONS } from "../../src/overlay";
import { libsqlProviderImpl } from "../../src/provider";

export const EDITOR: OpenPolicy = {
  readOnly: false,
  sendsStatements: true,
  allowExternalFileAccess: false,
  refuseWrites: false,
  managed: false,
  literalSeedFile: false,
};

/** The agent read-only profile's statement session: read-only and sent statements, so its open proves the token. */
export const AGENT_STATEMENTS: OpenPolicy = { ...EDITOR, readOnly: true, sendsStatements: true };

/** The agent's read-only metadata session: read-only and sent no statement, so its open proves nothing. */
export const AGENT_METADATA: OpenPolicy = { ...EDITOR, readOnly: true, sendsStatements: false };

/** A stand-in egress service whose lookup is the runtime's own, for a test that dials a loopback listener. */
const LOOPBACK_EGRESS = { lookup: (): LookupFunction => dnsLookup as unknown as LookupFunction };

export function callContext(deadlineMs = 60_000): CallContext {
  return {
    deadline: Date.now() + deadlineMs,
    signal: AbortSignal.timeout(deadlineMs),
    env: envReader([], () => undefined),
    socketEgress: LOOPBACK_EGRESS,
  };
}

/** What an open is handed: the connection's fields, a policy, TLS settings and the tunnel's far end. */
export interface Opening {
  readonly connection?: ConnectionFieldValues;
  readonly policy?: OpenPolicy;
  readonly tls?: TlsSettings;
  readonly tunnelFarEnd?: { readonly host: string; readonly port: number };
}

/** The open context over a server on 127.0.0.1 at `port`, the opening's fields beside it. */
export function openContext(port: number, opening: Opening = {}): OpenContext {
  return {
    ...callContext(),
    engine: "libsql",
    connectionId: "libsql-unit",
    // A field an opening sets to undefined is one the connection does not set, so it is left out, as the host leaves it.
    connection: Object.fromEntries(
      Object.entries({ host: "127.0.0.1", port, ...opening.connection }).filter(([, value]) => value !== undefined),
    ),
    ...(opening.tls === undefined ? {} : { tls: opening.tls }),
    ...(opening.tunnelFarEnd === undefined ? {} : { tunnelFarEnd: opening.tunnelFarEnd }),
    egress: { blocksPrivateHosts: false, source: "default" },
    trust: { certificates: [] },
    policy: opening.policy ?? EDITOR,
  };
}

/** The served record over the package's own implementation and function table. */
export function served(): ProviderImpl<ServedHandle> {
  return serve(defineProvider(manifest, libsqlProviderImpl(), LIBSQL_FUNCTIONS));
}

/** A served session opened on the server at `port` with `opening`. */
export async function opened(port: number, opening: Opening = {}) {
  const provider = served();
  const { handle } = await provider.open(openContext(port, opening));
  return { provider, handle };
}

/** The one result of an execute answer: its columns, its rows keyed by column, its row count and its time. */
async function answered(answer: ExecuteAnswer) {
  const [result] = answer.results;
  const fields = result?.columns.map((column) => column.name) ?? [];
  const batch = await result?.next({ maxRows: 100_000, maxBytes: 64 * 1024 * 1024, measure: encodedRowBytes });
  const rows = (batch?.rows ?? []).map((row) => Object.fromEntries(fields.map((name, i) => [name, row[i]])));
  return {
    fields,
    columns: result?.columns ?? [],
    rows,
    rowCount: result?.rowCount,
    executionTimeMs: answer.executionTimeMs,
    pageApplied: answer.pageApplied,
  };
}

/** The console's run of `statement`, with `params` where given, on an editor session. */
export async function query(
  provider: ProviderImpl<ServedHandle>,
  handle: ServedHandle,
  statement: string,
  params?: readonly unknown[],
) {
  return answered(
    await provider.console.execute(
      handle,
      { statement, page: { limit: 100_000, offset: 0 }, ...(params === undefined ? {} : { params }) },
      callContext(),
    ),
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

/** The provider error record a thrown value carries, read as Studio's core reads it: the own property alone. */
function recordOf(error: unknown): unknown {
  if (!(error instanceof Error)) throw new Error(`expected an Error, got ${String(error)}`);
  return Object.getOwnPropertyDescriptor(error, PROVIDER_ERROR_KEY)?.value;
}

/** The kind and the message of a refusal, as the host reads them. */
export function refusalOf(error: unknown): { readonly kind: unknown; readonly message: string } {
  const record = recordOf(error) as { readonly kind?: unknown } | undefined;
  return { kind: record?.kind, message: (error as Error).message };
}

/** The deny code a refused execution profile's record states, as the host reads it; undefined where none. */
export function reasonCodeOf(error: unknown): unknown {
  return (recordOf(error) as { readonly reasonCode?: unknown } | undefined)?.reasonCode;
}
