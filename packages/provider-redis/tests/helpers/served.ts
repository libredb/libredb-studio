/**
 * The record's calls as Studio's host makes them, for the package's tests: the policies an open is handed, the
 * contexts of an open and of a call on a clock the test names, and a refusal read as the host reads it.
 *
 * A context's signal aborts only through the controller the test gets back, unless the test asks for a real deadline
 * (`realCall`), whose signal aborts when the deadline passes, as Studio's host builds every call's signal.
 */
import { type CallContext, envReader, type OpenContext, type OpenPolicy } from "@libredb/provider-sdk/calls";
import { PROVIDER_ERROR_KEY } from "@libredb/provider-sdk/errors";

/** The editor's policy: a session that is sent the operator's statements, under no read-only boundary. */
export const EDITOR: OpenPolicy = {
  readOnly: false,
  sendsStatements: true,
  allowExternalFileAccess: false,
  refuseWrites: false,
  managed: false,
  literalSeedFile: false,
};

/** The agent read-only profile's statement session: proved at the open and before every agent command. */
export const AGENT_STATEMENTS: OpenPolicy = { ...EDITOR, readOnly: true, sendsStatements: true };

/** The operations profile's session, which plan mode grounds on: agent-mode, sent no statement, never proved. */
export const AGENT_METADATA: OpenPolicy = { ...EDITOR, readOnly: true, sendsStatements: false };

/** A call's context with the controller its signal aborts through. */
export interface TestContext extends CallContext {
  readonly controller: AbortController;
}

/** A call whose deadline is `deadline` on the record's clock, its signal aborted only by the test. */
export function fakeCall(deadline = 10_000): TestContext {
  const controller = new AbortController();
  return { deadline, signal: controller.signal, env: envReader([], () => undefined), controller };
}

/** A call on the wall clock with `ms` left, its signal aborting when they pass. */
export function realCall(ms = 30_000): CallContext {
  return { deadline: Date.now() + ms, signal: AbortSignal.timeout(ms), env: envReader([], () => undefined) };
}

/** What an open is handed: the connection's fields and the policy, on `call`'s deadline and signal. */
export function openContext(
  connection: Readonly<Record<string, unknown>>,
  policy: OpenPolicy = EDITOR,
  call: CallContext = fakeCall(),
): OpenContext {
  return {
    ...call,
    engine: "redis",
    connectionId: "redis-unit",
    connection: connection as OpenContext["connection"],
    egress: { blocksPrivateHosts: false, source: "default" },
    trust: { certificates: [] },
    policy,
  };
}

/** What a call rejected with. */
export async function rejection(promise: Promise<unknown> | undefined): Promise<Error> {
  if (promise === undefined) throw new Error("the call is not served");
  return promise.then(
    (answer) => {
      throw new Error(`expected a refusal, got ${JSON.stringify(answer)}`);
    },
    (error: unknown) => {
      if (!(error instanceof Error)) throw new Error(`expected an Error, got ${String(error)}`);
      return error;
    },
  );
}

/** The kind, the outcome and the message of a refusal, as the host reads them: the own record property alone. */
export function refusalOf(error: unknown): {
  readonly kind: unknown;
  readonly outcome?: unknown;
  readonly reasonCode?: unknown;
  readonly message: string;
} {
  if (!(error instanceof Error)) throw new Error(`expected an Error, got ${String(error)}`);
  const record = Object.getOwnPropertyDescriptor(error, PROVIDER_ERROR_KEY)?.value as
    | { readonly kind?: unknown; readonly outcome?: unknown; readonly reasonCode?: unknown }
    | undefined;
  return {
    kind: record?.kind,
    ...(record?.outcome === undefined ? {} : { outcome: record.outcome }),
    ...(record?.reasonCode === undefined ? {} : { reasonCode: record.reasonCode }),
    message: error.message,
  };
}
