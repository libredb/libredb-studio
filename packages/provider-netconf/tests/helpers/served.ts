/**
 * The record's calls as Studio's host makes them, for the package's tests: the contexts an open and a call are handed,
 * an execute answer read back as the host reads it, and a refusal read by the record the host reads.
 *
 * The socket egress service is a stand-in, as Studio's host hands its own on every call: `PASS_THROUGH_EGRESS`
 * answers this machine's resolver for every host and refuses nothing, so a loopback device is reached; a test that
 * holds the service's refusal hands its own. Studio's address rule is Studio's, held by its own tests.
 */
import {
  type CallContext,
  encodedRowBytes,
  envReader,
  type ExecuteAnswer,
  type OpenContext,
  type OpenPolicy,
  type SocketEgress,
  type TunnelFarEnd,
} from "@libredb/provider-sdk/calls";
import { PROVIDER_ERROR_KEY } from "@libredb/provider-sdk/errors";
import { PASS_THROUGH_EGRESS } from "./egress";

/** The editor's policy: a session that is sent the operator's statements, under no read-only boundary. */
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
export function callContext(deadlineMs = 60_000, socketEgress: SocketEgress | null = PASS_THROUGH_EGRESS): CallContext {
  return {
    deadline: Date.now() + deadlineMs,
    signal: AbortSignal.timeout(deadlineMs),
    env: envReader([], () => undefined),
    ...(socketEgress === null ? {} : { socketEgress }),
  };
}

/** What an open is handed: the connection's fields, the policy, the egress service and a tunnel's far end. */
export interface Opening {
  readonly connection: Readonly<Record<string, unknown>>;
  readonly policy?: OpenPolicy;
  /** The egress service the open is handed; null for none. */
  readonly socketEgress?: SocketEgress | null;
  readonly tunnelFarEnd?: TunnelFarEnd;
  /** The open's own deadline, from now. */
  readonly deadlineMs?: number;
}

/** The open context of `opening`, as Studio's host builds it for a package engine. */
export function openContext(opening: Opening): OpenContext {
  return {
    ...callContext(
      opening.deadlineMs ?? 60_000,
      opening.socketEgress === undefined ? PASS_THROUGH_EGRESS : opening.socketEgress,
    ),
    engine: "netconf",
    connectionId: "netconf-unit",
    connection: opening.connection as OpenContext["connection"],
    ...(opening.tunnelFarEnd === undefined ? {} : { tunnelFarEnd: opening.tunnelFarEnd }),
    egress: { blocksPrivateHosts: false, source: "default" },
    trust: { certificates: [] },
    policy: opening.policy ?? EDITOR,
  };
}

/** The one result of an execute answer: its columns, its rows keyed by column, its row count and its warnings. */
export async function answered(answer: ExecuteAnswer) {
  const [result] = answer.results;
  const fields = result?.columns.map((column) => column.name) ?? [];
  const batch = await result?.next({ maxRows: 1_000_000, maxBytes: 256 * 1024 * 1024, measure: encodedRowBytes });
  await result?.close();
  const rows = (batch?.rows ?? []).map((row) => Object.fromEntries(fields.map((name, i) => [name, row[i]])));
  return { fields, rows, rowCount: result?.rowCount, warnings: answer.warnings };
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
