/**
 * The record as Studio's host reaches it, for the package's tests: served through the SDK's `serve`, opened with an
 * editor's or an agent-mode policy on an agent a test names, and every answer and refusal read as the host reads it.
 *
 * The socket egress service is a stand-in, as Studio's host hands its own on every call: `resolverService` answers
 * this machine's resolver for every host and refuses nothing, so a loopback agent is reached; a test that holds the
 * service's refusal hands its own. Studio's address rule is Studio's, held by its own tests.
 *
 * `snmpSession` gives a ported legacy test the surface it was written against, one call each, on a served session:
 * `query` is the console's execute, `health` the health call, `overview` the overview panel, and `list`, `describe`
 * and `describeMany` the tree's actions, every answer read back as the host reads it.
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
  type TunnelFarEnd,
} from "@libredb/provider-sdk/calls";
import { PROVIDER_ERROR_KEY } from "@libredb/provider-sdk/errors";
import { type ServedHandle, serve } from "@libredb/provider-sdk/testing";
import manifest from "../../libredb-provider.json" with { type: "json" };
import { SNMP_FUNCTIONS } from "../../src/functions";
import { snmpProviderImpl } from "../../src/provider";
import { resolverService } from "./egress";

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

/** The agent's read-only metadata session, which the operations profile opens. */
export const AGENT_METADATA: OpenPolicy = { ...EDITOR, readOnly: true, sendsStatements: false };

/** A call's context: `deadlineMs` from now, its signal aborting then, and the egress service, none where null. */
export function callContext(deadlineMs = 60_000, socketEgress: SocketEgress | null = resolverService()): CallContext {
  return {
    deadline: Date.now() + deadlineMs,
    signal: AbortSignal.timeout(deadlineMs),
    env: envReader([], () => undefined),
    ...(socketEgress === null ? {} : { socketEgress }),
  };
}

/** What an open is handed: the agent's address, the community, the consent, the policy and the egress service. */
export interface Opening {
  readonly host?: string;
  readonly port: number;
  /** The community, carried in the password field; absent for none. */
  readonly community?: string;
  readonly allowInsecureAuth?: boolean;
  readonly policy?: OpenPolicy;
  /** The egress service the open is handed; null for none. */
  readonly socketEgress?: SocketEgress | null;
  readonly tunnelFarEnd?: TunnelFarEnd;
  /** The open's own deadline, from now. */
  readonly deadlineMs?: number;
  /** The query timeout the operator set on the connection; absent for none. */
  readonly operatorQueryTimeoutMs?: number;
}

/** The open context of `opening`, as Studio's host builds it for a package engine. */
export function openContext(opening: Opening): OpenContext {
  return {
    ...callContext(
      opening.deadlineMs ?? 60_000,
      opening.socketEgress === undefined ? resolverService() : opening.socketEgress,
    ),
    engine: "snmp",
    connectionId: "snmp-unit",
    connection: {
      host: opening.host ?? "127.0.0.1",
      port: opening.port,
      ...(opening.community === undefined ? {} : { password: opening.community }),
      ...(opening.allowInsecureAuth === undefined ? {} : { allowInsecureAuth: opening.allowInsecureAuth }),
    },
    ...(opening.tunnelFarEnd === undefined ? {} : { tunnelFarEnd: opening.tunnelFarEnd }),
    ...(opening.operatorQueryTimeoutMs === undefined ? {} : { operatorQueryTimeoutMs: opening.operatorQueryTimeoutMs }),
    egress: { blocksPrivateHosts: false, source: "default" },
    trust: { certificates: [] },
    policy: opening.policy ?? EDITOR,
  };
}

/** The served record over `impl`, the package's own implementation unless a test hands one, with its function table. */
function served(impl: ProviderImpl<unknown> = snmpProviderImpl() as ProviderImpl<unknown>) {
  return serve(defineProvider(manifest, impl, SNMP_FUNCTIONS));
}

/** The one result of an execute answer: its columns, its rows keyed by column, its row count and its warnings. */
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

/** An agent read of `statement` on a read-only statement session, under `budget`, within `ctx`. */
function readOnly(
  provider: ProviderImpl<ServedHandle>,
  handle: ServedHandle,
  statement: string,
  budget: ReadBudget = { maxRows: 1000, maxBytes: 1_000_000 },
  ctx: CallContext = callContext(30_000),
) {
  return provider.console.execute(handle, { statement, page: { unlimited: true }, readOnly: { budget } }, ctx);
}

/**
 * A served session opened with `opening`, and the surface a legacy test drove, one call each. Every call but `close`
 * runs within a context of `callMs` from when it is made.
 */
export async function snmpSession(opening: Opening, callMs = 60_000, provider: ProviderImpl<ServedHandle> = served()) {
  const answer = await provider.open(openContext(opening));
  const handle = answer.handle;
  const ctx = () => callContext(callMs);
  return {
    provider,
    handle,
    answer,
    query: async (statement: string, context: CallContext = ctx()) =>
      answered(await provider.console.execute(handle, { statement, page: { unlimited: true } }, context)),
    readOnly: (statement: string, budget?: ReadBudget, context: CallContext = ctx()) =>
      readOnly(provider, handle, statement, budget, context),
    health: () => provider.health(handle, ctx()),
    overview: async () => {
      const panel = await provider.monitoring?.panel?.(handle, { panel: "overview" }, ctx());
      if (panel === undefined || !("overview" in panel)) throw new Error("the overview panel is not served");
      return panel.overview;
    },
    count: async () => {
      const answer = await provider.objects?.tree?.(handle, { action: "count", container: [] }, ctx());
      if (answer === undefined || !("counts" in answer)) throw new Error("the tree's count is not served");
      return answer.counts;
    },
    list: async (kind: string) => {
      const answer = await provider.objects?.tree?.(handle, { action: "list", container: [], kind }, ctx());
      if (answer === undefined || !("objects" in answer)) throw new Error("the tree's list is not served");
      return answer.objects;
    },
    describe: async (name: string, kind: string) => {
      const answer = await provider.objects?.tree?.(handle, { action: "describe", path: [name], kind }, ctx());
      if (answer === undefined || !("detail" in answer)) throw new Error("the tree's describe is not served");
      return answer.detail;
    },
    describeMany: async (kind: string, limit?: number) => {
      const answer = await provider.objects?.tree?.(
        handle,
        { action: "describeMany", container: [], kind, ...(limit === undefined ? {} : { limit }) },
        ctx(),
      );
      if (answer === undefined || !("details" in answer)) throw new Error("the tree's describeMany is not served");
      return answer;
    },
    close: () => provider.close(handle, callContext()),
  };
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
