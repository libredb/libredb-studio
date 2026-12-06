/**
 * The record as Studio's host reaches it, for the package's tests: served through the SDK's `serve` over the package's
 * implementation, opened with an editor's or the agent's policy on a file a test admits, and every answer and refusal
 * read as the host reads it.
 *
 * THE DRIVER. The built package loads its driver from its own bundle (dist/duckdb/api.cjs, build-steps.mjs), which the
 * source tree does not hold, so the session is handed the package's npm dependency `@duckdb/node-api` through the
 * implementation's seam (`duckdbProviderImpl({ loadDriver })`): the same driver the build bundles, with its addon
 * loaded from node_modules. No module is mocked, so a test file importing this helper shares nothing with another.
 * build.test.ts proves the built bundle loads under Node.js.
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
import type { DuckDBDriver } from "../../src/driver";
import { DUCKDB_FUNCTIONS } from "../../src/overlay";
import { duckdbProviderImpl } from "../../src/provider";
import type { DuckDBSession } from "../../src/session";

/** An admin's editor: file and network access allowed. */
export const EDITOR: OpenPolicy = {
  readOnly: false,
  sendsStatements: true,
  allowExternalFileAccess: true,
  refuseWrites: false,
  managed: false,
  literalSeedFile: false,
};

/** Every other role's editor: the denied file access posture. */
export const DENIED_EDITOR: OpenPolicy = { ...EDITOR, allowExternalFileAccess: false };

/** The agent read-only profile's statement session. */
export const AGENT_STATEMENTS: OpenPolicy = { ...EDITOR, readOnly: true, sendsStatements: true };

/** The read-only metadata session the agent's grounding walk and the MCP tools read through. */
export const READ_ONLY_METADATA: OpenPolicy = { ...EDITOR, readOnly: true, sendsStatements: false };

/** The package's npm dependency, the driver the build bundles. */
export const NPM_DRIVER = (): Promise<DuckDBDriver> => import("@duckdb/node-api");

export function callContext(deadlineMs = 60_000): CallContext {
  return {
    deadline: Date.now() + deadlineMs,
    signal: AbortSignal.timeout(deadlineMs),
    env: envReader([], () => undefined),
  };
}

/** What an open is handed: the admitted file (null to admit none), the policy and the driver's load. */
export interface Opening {
  readonly admittedFile?: string | null;
  readonly policy?: OpenPolicy;
  readonly loadDriver?: () => Promise<DuckDBDriver>;
}

/** The open context over `file`, admitted as Studio admits it, the opening's members beside it. */
export function openContext(file: string, opening: Opening = {}): OpenContext {
  const admitted = opening.admittedFile === undefined ? file : opening.admittedFile;
  return {
    ...callContext(),
    engine: "duckdb",
    connectionId: "duckdb-unit",
    connection: { database: file },
    ...(admitted === null ? {} : { admittedFile: admitted }),
    egress: { blocksPrivateHosts: false, source: "default" },
    trust: { certificates: [] },
    policy: opening.policy ?? EDITOR,
  };
}

/** A served session opened on `file` with `opening`, and the package's own session object its open answered. */
export async function opened(file: string, opening: Opening = {}) {
  const impl = duckdbProviderImpl({ loadDriver: opening.loadDriver ?? NPM_DRIVER });
  let session: DuckDBSession | undefined;
  const provider: ProviderImpl<ServedHandle> = serve(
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
      DUCKDB_FUNCTIONS,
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
  return {
    fields,
    columns: result?.columns ?? [],
    rows,
    rowCount: result?.rowCount,
    pageApplied: answer.pageApplied,
  };
}

/** The console's run of `statement`, with `params` where given, on an editor session. */
export async function query(
  provider: ProviderImpl<ServedHandle>,
  handle: ServedHandle,
  statement: string,
  params?: readonly unknown[],
  extra: { runId?: string } = {},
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

/** The kind, the deny code and the message of a refusal, as the host reads them: the own record property alone. */
export function refusalOf(error: unknown): {
  readonly kind: unknown;
  readonly reasonCode?: unknown;
  readonly outcome?: unknown;
  readonly message: string;
} {
  if (!(error instanceof Error)) throw new Error(`expected an Error, got ${String(error)}`);
  const record = Object.getOwnPropertyDescriptor(error, PROVIDER_ERROR_KEY)?.value as
    | { readonly kind?: unknown; readonly reasonCode?: unknown; readonly outcome?: unknown }
    | undefined;
  return {
    kind: record?.kind,
    ...(record?.reasonCode === undefined ? {} : { reasonCode: record.reasonCode }),
    ...(record?.outcome === undefined ? {} : { outcome: record.outcome }),
    message: error.message,
  };
}
