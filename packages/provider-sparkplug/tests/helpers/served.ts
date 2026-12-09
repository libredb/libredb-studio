/**
 * The record as Studio's host reaches it, for the unit tests: served through the SDK's `serve` over a reader, opened
 * with an editor's or an agent-mode policy on a connection a test shapes, and every answer and refusal read as the
 * host reads it.
 */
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
import { sparkplugProviderImpl, sparkplugProviderOver } from "../../src/provider";
import type { SparkplugReader } from "../../src/read";

const EDITOR: OpenPolicy = {
  readOnly: false,
  sendsStatements: true,
  allowExternalFileAccess: false,
  refuseWrites: false,
  managed: false,
  literalSeedFile: false,
};

/**
 * A stand-in egress service that asks no resolver: a socket dials an address literal as itself, without its lookup, and
 * every name is answered at once as `dns.lookup` answers a name no resolver knows, `getaddrinfo ENOTFOUND <name>` with
 * the `code`, `syscall` and `hostname` Node sets on it (its `errno` is the platform's number, which nothing reads). So a
 * test that dials a loopback listener dials its literal, and one that dials `broker.invalid` fails its dial at once
 * instead of waiting on the machine's resolver.
 */
const STAND_IN_EGRESS = {
  lookup: (): LookupFunction => (hostname, _options, callback) =>
    callback(
      Object.assign(new Error(`getaddrinfo ENOTFOUND ${hostname}`), {
        code: "ENOTFOUND",
        syscall: "getaddrinfo",
        hostname,
      }),
      "",
      0,
    ),
};

export function callContext(): CallContext {
  return {
    deadline: Date.now() + 60_000,
    signal: new AbortController().signal,
    env: envReader([], () => undefined),
    socketEgress: STAND_IN_EGRESS,
  };
}

/** What an open is handed: the connection's fields over a broker at `broker.invalid:1883`, a policy and TLS settings. */
export interface Opening {
  readonly connection?: ConnectionFieldValues;
  readonly policy?: OpenPolicy;
  readonly tls?: TlsSettings;
  readonly tunnelFarEnd?: { readonly host: string; readonly port: number };
}

export function openContext(opening: Opening = {}): OpenContext {
  return {
    ...callContext(),
    engine: "sparkplug",
    connectionId: "sparkplug-unit",
    connection: { host: "broker.invalid", port: 1883, ...opening.connection },
    ...(opening.tls === undefined ? {} : { tls: opening.tls }),
    ...(opening.tunnelFarEnd === undefined ? {} : { tunnelFarEnd: opening.tunnelFarEnd }),
    egress: { blocksPrivateHosts: false, source: "default" },
    trust: { certificates: [] },
    policy: opening.policy ?? EDITOR,
  };
}

/** The served record over `reader`, or over the product's own dial when none is given. */
export function served(reader?: SparkplugReader): ProviderImpl<ServedHandle> {
  return serve(
    defineProvider(manifest, reader === undefined ? sparkplugProviderImpl() : sparkplugProviderOver(reader)),
  );
}

/** A served session opened over `reader` with `opening`. */
export async function opened(reader: SparkplugReader, opening: Opening = {}) {
  const provider = served(reader);
  const { handle } = await provider.open(openContext(opening));
  return { provider, handle };
}

/** The one result of an execute answer: its columns, its rows keyed by column, its row count and its warnings. */
export async function answered(answer: ExecuteAnswer) {
  const [result] = answer.results;
  const fields = result?.columns.map((column) => column.name) ?? [];
  const batch = await result?.next({ maxRows: 100_000, maxBytes: 64 * 1024 * 1024, measure: encodedRowBytes });
  const rows = (batch?.rows ?? []).map((row) => Object.fromEntries(fields.map((name, i) => [name, row[i]])));
  return { fields, rows, rowCount: rows.length, warnings: (answer.warnings ?? []).map((one) => one.message) };
}

/** The console's read of `statement` on an editor session. */
export async function query(provider: ProviderImpl<ServedHandle>, handle: ServedHandle, statement: string) {
  return answered(
    await provider.console.execute(handle, { statement, page: { limit: 100_000, offset: 0 } }, callContext()),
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
export function recordOf(error: unknown): unknown {
  if (!(error instanceof Error)) throw new Error(`expected an Error, got ${String(error)}`);
  return Object.getOwnPropertyDescriptor(error, PROVIDER_ERROR_KEY)?.value;
}
