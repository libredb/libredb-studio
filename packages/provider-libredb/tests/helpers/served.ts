/**
 * The record as Studio's host reaches it, for the package's tests: served through the SDK's `serve`, opened with an
 * editor's, the operations profile's or the agent statement profile's policy on a file a test admits, and every answer
 * and refusal read as the host reads it.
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
} from "@libredb/provider-sdk/calls";
import { PROVIDER_ERROR_KEY } from "@libredb/provider-sdk/errors";
import { type ServedHandle, serve } from "@libredb/provider-sdk/testing";
import manifest from "../../libredb-provider.json" with { type: "json" };
import { LIBREDB_FUNCTIONS } from "../../src/functions";
import { libredbProviderImpl } from "../../src/provider";

/** The editor's session: the console, the tree, the panels and Test Connection. */
export const EDITOR: OpenPolicy = {
  readOnly: false,
  sendsStatements: true,
  allowExternalFileAccess: true,
  refuseWrites: false,
  managed: false,
  literalSeedFile: false,
};

/** The agent read-only profile's statement session. */
export const AGENT_STATEMENTS: OpenPolicy = { ...EDITOR, readOnly: true, sendsStatements: true };

/** The operations profile's session: read-only, and sent no statement. */
export const OPERATIONS: OpenPolicy = { ...EDITOR, readOnly: true, sendsStatements: false };

export function callContext(deadlineMs = 60_000): CallContext {
  return {
    deadline: Date.now() + deadlineMs,
    signal: AbortSignal.timeout(deadlineMs),
    env: envReader([], () => undefined),
  };
}

/** What an open is handed: the connection's database field and the admitted file (each absent to send none). */
export interface Opening {
  readonly database?: string | null;
  readonly admittedFile?: string | null;
  readonly policy?: OpenPolicy;
}

/** The open context over `file`, admitted as Studio admits it, the opening's members beside it. */
export function openContext(file: string, opening: Opening = {}): OpenContext {
  const admitted = opening.admittedFile === undefined ? file : opening.admittedFile;
  const database = opening.database === undefined ? file : opening.database;
  return {
    ...callContext(),
    engine: "libredb",
    connectionId: "libredb-unit",
    connection: database === null ? {} : { database },
    ...(admitted === null ? {} : { admittedFile: admitted }),
    egress: { blocksPrivateHosts: false, source: "default" },
    trust: { certificates: [] },
    policy: opening.policy ?? EDITOR,
  };
}

/** The served record over the package's own implementation and function table. */
export function served(): ProviderImpl<ServedHandle> {
  return serve(defineProvider(manifest, libredbProviderImpl(), LIBREDB_FUNCTIONS));
}

/** A served session opened on `file` with `opening`. */
export async function opened(file: string, opening: Opening = {}) {
  const provider = served();
  const answer = await provider.open(openContext(file, opening));
  return { provider, handle: answer.handle, answer };
}

/** The one result of an execute answer: its columns, its rows keyed by column, its row count. */
async function answered(answer: ExecuteAnswer) {
  const [result] = answer.results;
  const fields = result?.columns.map((column) => column.name) ?? [];
  const batch = await result?.next({ maxRows: 1_000_000, maxBytes: 256 * 1024 * 1024, measure: encodedRowBytes });
  await result?.close();
  const rows = (batch?.rows ?? []).map((row) => Object.fromEntries(fields.map((name, i) => [name, row[i]])));
  return { fields, rows, rowCount: result?.rowCount };
}

/** The console's run of `statement` on an editor session. */
export async function query(provider: ProviderImpl<ServedHandle>, handle: ServedHandle, statement: string) {
  return answered(await provider.console.execute(handle, { statement, page: { unlimited: true } }, callContext()));
}

/** An agent read of `statement` on an agent statement session, under `budget`. */
export async function readOnly(
  provider: ProviderImpl<ServedHandle>,
  handle: ServedHandle,
  statement: string,
  budget = { maxRows: 1_000, maxBytes: 1_000_000 },
  deadlineMs = 60_000,
) {
  return answered(
    await provider.console.execute(
      handle,
      { statement, page: { unlimited: true }, readOnly: { budget } },
      callContext(deadlineMs),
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
