/**
 * The record as Studio's host reaches it, for the package's tests: served through the SDK's `serve`, opened with an
 * editor's or an agent-mode policy on a file a test admits, and every answer and refusal read as the host reads it.
 *
 * The declared environment is the host's: each name the manifest's `runtime.env` declares, read from this process's
 * environment unless a test sets it, so the child a test starts gets PATH and the platform names it needs and nothing
 * else, as under Studio.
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
import type { EnvDeclaration } from "@libredb/provider-sdk/manifest";
import { type ServedHandle, serve } from "@libredb/provider-sdk/testing";
import manifest from "../../libredb-provider.json" with { type: "json" };
import { SQLITE_FUNCTIONS } from "../../src/overlay";
import { type SQLiteSession, sqliteProviderImpl } from "../../src/provider";

const EDITOR: OpenPolicy = {
  readOnly: false,
  sendsStatements: true,
  allowExternalFileAccess: true,
  refuseWrites: false,
  managed: false,
  literalSeedFile: false,
};

/** The agent read-only profile's statement session. */
export const AGENT_STATEMENTS: OpenPolicy = { ...EDITOR, readOnly: true, sendsStatements: true };

/** The agent's read-only metadata session. */
export const AGENT_METADATA: OpenPolicy = { ...EDITOR, readOnly: true, sendsStatements: false };

/** The manifest's declared environment. */
const DECLARED = manifest.runtime.env as readonly EnvDeclaration[];

/** The declared environment over this process's, each name a test sets in `overrides` read from there instead. */
export function declaredEnv(overrides: Readonly<Record<string, string | undefined>> = {}) {
  return envReader(DECLARED, (name) => (Object.hasOwn(overrides, name) ? overrides[name] : process.env[name]));
}

export function callContext(deadlineMs = 60_000, env = declaredEnv()): CallContext {
  return { deadline: Date.now() + deadlineMs, signal: AbortSignal.timeout(deadlineMs), env };
}

/** What an open is handed: the admitted file (absent to admit none), the policy and the declared environment. */
export interface Opening {
  readonly admittedFile?: string | null;
  readonly policy?: OpenPolicy;
  readonly env?: Readonly<Record<string, string | undefined>>;
}

/** The open context over `file`, admitted as Studio admits it, the opening's members beside it. */
export function openContext(file: string, opening: Opening = {}): OpenContext {
  const admitted = opening.admittedFile === undefined ? file : opening.admittedFile;
  return {
    ...callContext(60_000, declaredEnv(opening.env)),
    engine: "sqlite",
    connectionId: "sqlite-unit",
    connection: { database: file },
    ...(admitted === null ? {} : { admittedFile: admitted }),
    egress: { blocksPrivateHosts: false, source: "default" },
    trust: { certificates: [] },
    policy: opening.policy ?? EDITOR,
  };
}

/** The served record over the package's own implementation and function table. */
function served(): ProviderImpl<ServedHandle> {
  return serve(defineProvider(manifest, sqliteProviderImpl(), SQLITE_FUNCTIONS));
}

/** A served session opened on `file` with `opening`. */
export async function opened(file: string, opening: Opening = {}) {
  const provider = served();
  const answer = await provider.open(openContext(file, opening));
  return { provider, handle: answer.handle, answer };
}

/**
 * A served session opened on `file` with `opening`, and the package's own session object its open answered, for a test
 * that must reach the child a statement runs on (to wait until a statement is the one it runs, or to kill it).
 */
export async function openedWithSession(file: string, opening: Opening = {}) {
  const impl = sqliteProviderImpl();
  let session: SQLiteSession | undefined;
  const provider = serve(
    defineProvider(
      manifest,
      {
        ...impl,
        open: async (ctx) => {
          const answer = await impl.open(ctx);
          session = answer.handle;
          return answer;
        },
      },
      SQLITE_FUNCTIONS,
    ),
  );
  const answer = await provider.open(openContext(file, opening));
  if (session === undefined) throw new Error("the open answered no session");
  return { provider, handle: answer.handle, answer, session };
}

/** The one result of an execute answer: its columns, its rows keyed by column, its row count. */
export async function answered(answer: ExecuteAnswer) {
  const [result] = answer.results;
  const fields = result?.columns.map((column) => column.name) ?? [];
  const batch = await result?.next({ maxRows: 1_000_000, maxBytes: 256 * 1024 * 1024, measure: encodedRowBytes });
  await result?.close();
  const rows = (batch?.rows ?? []).map((row) => Object.fromEntries(fields.map((name, i) => [name, row[i]])));
  return { fields, columns: result?.columns ?? [], rows, positional: batch?.rows ?? [], rowCount: result?.rowCount };
}

/** The console's run of `statement`, with `params` where given, on an editor session. */
export async function query(
  provider: ProviderImpl<ServedHandle>,
  handle: ServedHandle,
  statement: string,
  params?: readonly unknown[],
  extra: { runId?: string; deadlineMs?: number } = {},
) {
  return answered(
    await provider.console.execute(
      handle,
      {
        statement,
        page: { unlimited: true },
        ...(params === undefined ? {} : { params }),
        ...(extra.runId === undefined ? {} : { runId: extra.runId }),
      },
      callContext(extra.deadlineMs),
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

/** The kind, the deny code and the message of a refusal, as the host reads them: the own record property alone. */
export function refusalOf(error: unknown): {
  readonly kind: unknown;
  readonly reasonCode?: unknown;
  readonly message: string;
} {
  if (!(error instanceof Error)) throw new Error(`expected an Error, got ${String(error)}`);
  const record = Object.getOwnPropertyDescriptor(error, PROVIDER_ERROR_KEY)?.value as
    | { readonly kind?: unknown; readonly reasonCode?: unknown }
    | undefined;
  return {
    kind: record?.kind,
    ...(record?.reasonCode === undefined ? {} : { reasonCode: record.reasonCode }),
    message: error.message,
  };
}
