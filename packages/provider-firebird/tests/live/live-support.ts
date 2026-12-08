/**
 * What the package's two TypeScript live checks share: their environment, their outcome lines, and the package's record
 * opened against a real Firebird server, each call made as Studio's host makes it.
 *
 * The calls are the record's implementation (src/provider.ts, the one src/index.ts hands `defineProvider`), so a check
 * runs every module the record reaches over the workspace's installed node-firebird, and nothing of Studio. The open's context is the package tests' own
 * (../helpers/open-context.ts) with two members replaced: the egress service resolves a host through the operating
 * system's resolver (a live check reaches a server of the operator's choosing, so no private address is refused), and
 * the policy is the one Studio opens the session under, an editor's or the agent's read-only statements'.
 *
 * Each check prints `PASS <title>: <detail>` or `FAIL <title>: <verbatim error>`, and the run exits non-zero once any
 * check failed. No password the run was given is printed: a line that would carry one fails in its place.
 */
import { lookup } from "node:dns";
import type { LookupFunction } from "node:net";
import {
  type CallContext,
  type ConnectionFieldValues,
  type ExecuteAnswer,
  type ExecuteRequest,
  encodedRowBytes,
  envReader,
  type OpenPolicy,
} from "@libredb/provider-sdk/calls";
import { PROVIDER_ERROR_KEY, type ProviderErrorRecord } from "@libredb/provider-sdk/errors";
import { firebirdProviderImpl } from "../../src/provider";
import type { FirebirdSession } from "../../src/session";
import { openContext } from "../helpers/open-context";

/** How long one call to the server may take before the check fails it. */
const CALL_TIMEOUT_MS = 120_000;

/** The policy Studio opens an editor's session under. */
export const EDITOR_POLICY: OpenPolicy = {
  readOnly: false,
  sendsStatements: true,
  allowExternalFileAccess: false,
  refuseWrites: false,
  managed: false,
  literalSeedFile: false,
};

/** The policy Studio opens the agent's read-only statement session under. */
export const AGENT_STATEMENTS_POLICY: OpenPolicy = { ...EDITOR_POLICY, readOnly: true, sendsStatements: true };

/**
 * The value of each variable `names` lists. A variable that is unset or empty is missing, and the check refuses to
 * start while any is, naming every missing one at once, before it dials anything.
 */
export function requireEnvironment<const Name extends string>(names: readonly Name[]): Readonly<Record<Name, string>> {
  const missing = names.filter((name) => process.env[name] === undefined || process.env[name] === "");
  if (missing.length > 0) {
    console.error(`This live check needs ${missing.join(", ")} in its environment, and nothing was sent.`);
    process.exit(2);
  }
  return Object.fromEntries(names.map((name) => [name, process.env[name] as string])) as Record<Name, string>;
}

/** The connection the compose service answers, from the environment: every field the manifest lists. */
export function connectionFromEnvironment(password: string): ConnectionFieldValues {
  return {
    host: process.env.LIBREDB_LIVE_FIREBIRD_HOST ?? "127.0.0.1",
    port: Number(process.env.LIBREDB_LIVE_FIREBIRD_PORT ?? 3050),
    database: process.env.LIBREDB_LIVE_FIREBIRD_DATABASE ?? "/var/lib/firebird/data/libredb.fdb",
    user: process.env.LIBREDB_LIVE_FIREBIRD_USER ?? "LIBREDB",
    password,
  };
}

const describeError = (error: unknown): string =>
  error instanceof Error ? `${error.constructor.name}: ${error.message}` : String(error);

/** Throws `message` unless `condition` holds. */
export function must(condition: boolean, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

/** The outcome lines of one run, each refused where it would print one of `secrets`. */
export class Outcomes {
  private failures = 0;

  constructor(private readonly secrets: readonly string[]) {}

  private print(line: string): void {
    if (this.secrets.some((secret) => secret !== "" && line.includes(secret))) {
      this.failures++;
      console.log("FAIL a line held a password the run was given, and was not printed");
      return;
    }
    console.log(line);
  }

  /** Runs `fn`, printing PASS with the detail it answers, or FAIL with the verbatim error it threw. */
  async check(title: string, fn: () => Promise<string>): Promise<void> {
    try {
      this.print(`PASS ${title}: ${await fn()}`);
    } catch (error) {
      this.failures++;
      this.print(`FAIL ${title}: ${describeError(error)}`);
    }
  }

  /** Prints a measure the lead reads, which neither passes nor fails. */
  measure(title: string, detail: string): void {
    this.print(`MEASURE ${title}: ${detail}`);
  }

  /** Ends the run: non-zero once any check failed. */
  finish(): never {
    console.log(this.failures === 0 ? "all checks passed" : `${this.failures} check(s) failed`);
    process.exit(this.failures === 0 ? 0 : 1);
  }
}

/** A call's context with a deadline `ms` from now. */
export function callContext(ms = CALL_TIMEOUT_MS): CallContext {
  return { deadline: Date.now() + ms, signal: AbortSignal.timeout(ms), env: envReader([], () => undefined) };
}

/** A session of the record over `connection`, opened under `policy`, its host resolved by the system's resolver. */
export async function openSession(connection: ConnectionFieldValues, policy: OpenPolicy): Promise<FirebirdSession> {
  const socketEgress = { lookup: () => lookup as unknown as LookupFunction };
  const answer = await firebirdProviderImpl.open(openContext(connection, { socketEgress, policy }));
  return answer.handle;
}

/** Closes `session` through the record, under a call of `ms`. */
export async function closeSession(session: FirebirdSession, ms = CALL_TIMEOUT_MS): Promise<void> {
  await firebirdProviderImpl.close(session, callContext(ms));
}

/** The console's execute of the record, which every record of this package serves. */
function executeOf() {
  const execute = firebirdProviderImpl.console?.execute;
  if (execute === undefined) throw new Error("The record serves no console execute.");
  return execute;
}

/** A statement's first result read whole: its column names, its type names and its rows. */
export interface ReadResult {
  readonly names: readonly string[];
  readonly types: readonly string[];
  readonly rows: readonly (readonly unknown[])[];
  readonly answer: ExecuteAnswer;
}

/**
 * Runs `request` on `session` through the record's execute and reads its first result to the end, in pulls of at most
 * 1,000 rows, measured as Studio's pump measures them. Every result source is closed.
 */
export async function execute(
  session: FirebirdSession,
  request: Omit<ExecuteRequest, "page"> & { readonly page?: ExecuteRequest["page"] },
  ctx: CallContext = callContext(),
): Promise<ReadResult> {
  const answer = await executeOf()(session, { page: { unlimited: true }, ...request }, ctx);
  const first = answer.results[0];
  const rows: (readonly unknown[])[] = [];
  try {
    if (first !== undefined) {
      for (;;) {
        // oxlint-disable-next-line no-await-in-loop -- one pull at a time: the source holds one cursor.
        const batch = await first.next({ maxRows: 1_000, maxBytes: 64 * 1024 * 1024, measure: encodedRowBytes });
        rows.push(...batch.rows);
        if (batch.done) break;
      }
    }
  } finally {
    for (const source of answer.results) {
      // oxlint-disable-next-line no-await-in-loop -- each source is closed in turn, and every one is.
      await source.close();
    }
  }
  return {
    names: first?.columns.map((column) => column.name) ?? [],
    types: first?.columns.map((column) => column.type ?? "") ?? [],
    rows,
    answer,
  };
}

/** The provider error record an error carries, or undefined for an error that is not a provider error. */
export function errorRecordOf(error: unknown): ProviderErrorRecord | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  return (error as { [PROVIDER_ERROR_KEY]?: ProviderErrorRecord })[PROVIDER_ERROR_KEY];
}

/** Runs `fn`, answering the error it threw, or undefined where it threw none. */
export async function thrownBy(fn: () => Promise<unknown>): Promise<unknown> {
  try {
    await fn();
    return undefined;
  } catch (error) {
    return error;
  }
}

/** `error`'s kind, engine code and words, on one line. */
export function describeRefusal(error: unknown): string {
  const found = errorRecordOf(error);
  return `${found?.kind ?? "no kind"} ${found?.engineCode ?? "no code"}: ${describeError(error).slice(0, 300)}`;
}
