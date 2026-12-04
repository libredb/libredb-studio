/**
 * One Neo4j session: its open, the console's run of one statement, the cancel, and its close (Neo4j provider spec
 * 4.1 to 4.3, 5.1, 5.4, 5.5, 6.1; revisions SR4, SR10, SR15, SR16, SR17). The behaviour of Studio's legacy
 * `GraphBaseProvider` and `Neo4jProvider` at 99045ca7a, ported onto the provider record: a session is one handle the
 * host opened, so it opens once and closes once, and nothing here reconnects.
 *
 * THE OPEN. The connection's host, port and TLS settings become one Bolt endpoint (`uri.ts`), refused before any client
 * exists when they cannot be addressed safely; the client is built through the factory the implementation was handed
 * (`bolt-client.ts` unless a test hands its own), with the open's statement timeout as its connect deadline where the
 * caller gave one and the open's time left otherwise; the server is verified, then the connection's database is the
 * one the connection names or the user's home database, read through the catalog (SR4). The kernel's version is read
 * once on that database: a database the server does not hold fails the open, any other failure of that read leaves the
 * version unknown (the overview then says so). Under the agent read-only profile the open proves the user reads only
 * (`agent-boundary.ts`). A failed open closes the client it built; a close that fails too is not thrown over the
 * failure that explains the open.
 *
 * EVERY STATEMENT TAKES ONE ROAD: the read policy over its tokens (`read-policy.ts`), then the statement gate unless it
 * is an allowed `SHOW` form (`statement-gate.ts`), then one `GraphClient.run` in a READ session on the connection's
 * database, bounded by `DEFAULT_QUERY_LIMIT` rows and by what the call has left. A refusal at either check is a
 * `QueryError` and nothing reaches the server as a run. A result the row bound cut answers the rows read with its bound
 * marked as applied (`boundApplied`); a column holding graph values is typed by the SDK's `graphColumnType`.
 *
 * CANCELLING goes through the run's `AbortSignal`, which the Bolt client turns into a session close (SR15): a run sent
 * with a run id is tracked under it, every run under one id is aborted by one cancel, and the call's own signal aborts
 * the run too. The close aborts every run still in flight.
 *
 * Server only, and reached by the record only through `wire.ts`.
 */
import type {
  CallContext,
  Column,
  ExecuteAnswer,
  ResultSource,
  TlsSettings,
  TunnelFarEnd,
} from "@libredb/provider-sdk/calls";
import { rowsSource } from "@libredb/provider-sdk/calls";
import { graphColumnType } from "@libredb/provider-sdk/values";
import { proveNeo4jAgentPrincipal } from "./agent-boundary";
import type { GraphCatalog } from "./catalog";
import type { GraphClient, GraphClientFactory, GraphRunOptions, GraphRunResult } from "./client";
import { GraphClientError } from "./client";
import { mapNeo4jError } from "./errors";
import { QueryError } from "./kinds";
import type { Neo4jServerVersion } from "./monitoring";
import { readServerVersion } from "./monitoring-reads";
import { NEO4J_POLICY_PROFILE } from "./profile";
import { DEFAULT_QUERY_LIMIT } from "./query-limit";
import { type CypherReadVerdict, type CypherRefusal, checkCypherRead } from "./read-policy";
import type { GraphStatementGate } from "./statement-gate";
import { boltEndpointOf } from "./uri";

/** A clock in epoch milliseconds: `Date.now` unless a test hands its own. */
export type Clock = () => number;

/** Bolt's registered port: the one a connection with no port dials. */
export const NEO4J_DEFAULT_PORT = 7687;

/** The product's name in the server's transaction metadata and in the Bolt user agent. */
const PRODUCT = "libredb-studio";
const RUN_METADATA: Readonly<Record<string, string>> = Object.freeze({ app: PRODUCT });

/** The status code of a run on a database the server does not hold. */
const DATABASE_NOT_FOUND = "Neo.ClientError.Database.DatabaseNotFound";

/** The engine's reads a session runs: the catalog and the statement gate, `catalog.ts`'s and `statement-gate.ts`'s. */
export interface Neo4jEngine {
  readonly catalog: GraphCatalog;
  readonly statementGate: GraphStatementGate;
}

/** One kept catalog read: concurrent callers share the promise; a rejected one is evicted. */
export interface CachedRead<T> {
  readonly value: Promise<T>;
  readonly readAt: number;
}

/** One open session. */
export interface Neo4jSession {
  readonly client: GraphClient;
  /** The one container: the connection's database or the resolved home database (SR4). */
  readonly database: string;
  /** The kernel's version and edition, read at the open; undefined when that read failed. */
  readonly server: Neo4jServerVersion | undefined;
  /** Opened under the agent read-only profile by a caller that sends statements: the user was proved to read only. */
  readonly readOnlyProfile: boolean;
  readonly engine: Neo4jEngine;
  readonly now: Clock;
  /**
   * Statements in flight under the caller's run id, so a cancel reaches them (spec 5.5). An id holds a set: two runs
   * sent under one id are both cancelled, never only the later one.
   */
  readonly running: Map<string, Set<AbortController>>;
  /** The catalog cache (SR17), by `JSON.stringify([database, kind])` and by database. */
  readonly propertyCache: Map<string, CachedRead<unknown>>;
  readonly indexCache: Map<string, CachedRead<unknown>>;
}

/** What an open is built from. */
export interface Neo4jOpenInput {
  readonly host: unknown;
  readonly port?: unknown;
  readonly tls?: TlsSettings;
  readonly tunnelFarEnd?: TunnelFarEnd;
  readonly user?: string;
  readonly password?: string;
  /** The connection's database; absent or empty reads the user's home database. */
  readonly database?: string;
  /** The connect deadline the client dials with, in milliseconds. */
  readonly connectTimeoutMs: number;
  readonly readOnlyProfile: boolean;
  readonly createClient: GraphClientFactory;
  readonly engine: Neo4jEngine;
  readonly now: Clock;
  readonly ctx: CallContext;
}

/** What the call has left on `now`'s clock, in whole milliseconds, never less than one. */
function callTimeMs(deadline: number, now: Clock): number {
  return Math.max(1, Math.floor(deadline - now()));
}

/** A transport failure through the error table; anything else is itself. */
export function providerError(error: unknown): unknown {
  return error instanceof GraphClientError ? mapNeo4jError(error) : error;
}

/** `read`'s answer, a transport failure thrown through the error table. */
export async function mapped<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    throw providerError(error);
  }
}

/** The abort reason of a cancel or a close, as the legacy provider worded it. */
function cancelled(): DOMException {
  return new DOMException("The query was cancelled", "AbortError");
}

/** Closes `client` after a failed open; the open's own failure is what the caller is thrown, so this never throws. */
async function closeAfterFailedOpen(client: GraphClient): Promise<void> {
  try {
    await client.close();
  } catch {
    // The failure that explains the open is thrown by the caller; a close failing after it adds nothing the caller
    // can act on, and the package holds no log (the legacy provider logged it).
  }
}

/** The open (see the file comment). */
export async function openNeo4jSession(input: Neo4jOpenInput): Promise<Neo4jSession> {
  const endpoint = boltEndpointOf(
    {
      host: input.host,
      port: input.port,
      ssl: input.tls,
      ...(input.tunnelFarEnd === undefined ? {} : { tunnelFarEnd: input.tunnelFarEnd }),
    },
    NEO4J_DEFAULT_PORT,
  );
  const client = input.createClient({
    uri: endpoint.uri,
    ...(endpoint.trustedCertificatePem === undefined ? {} : { trustedCertificatePem: endpoint.trustedCertificatePem }),
    ...(input.user === undefined ? {} : { user: input.user }),
    ...(input.password === undefined ? {} : { password: input.password }),
    connectionTimeoutMs: input.connectTimeoutMs,
    userAgent: PRODUCT,
  });
  try {
    await client.verify();
    const configured = input.database;
    const database =
      configured !== undefined && configured !== "" ? configured : await input.engine.catalog.homeDatabase(client);
    let server: Neo4jServerVersion | undefined;
    try {
      server = await readServerVersion(client, database);
    } catch (error) {
      if (error instanceof GraphClientError && error.code === DATABASE_NOT_FOUND) throw error;
      server = undefined;
    }
    if (input.readOnlyProfile) {
      await proveNeo4jAgentPrincipal(client, {
        database,
        timeoutMs: callTimeMs(input.ctx.deadline, input.now),
        signal: input.ctx.signal,
      });
    }
    return {
      client,
      database,
      server,
      readOnlyProfile: input.readOnlyProfile,
      engine: input.engine,
      now: input.now,
      running: new Map(),
      propertyCache: new Map(),
      indexCache: new Map(),
    };
  } catch (error) {
    await closeAfterFailedOpen(client);
    throw providerError(error);
  }
}

/** Aborts every statement in flight, drops the catalog cache, then closes the client. */
export async function closeNeo4jSession(session: Neo4jSession): Promise<void> {
  for (const controllers of session.running.values()) {
    for (const controller of controllers) controller.abort(cancelled());
  }
  session.running.clear();
  clearCatalogCache(session);
  await mapped(() => session.client.close());
}

/** Drops every kept catalog read, so the next read goes to the server. */
export function clearCatalogCache(session: Neo4jSession): void {
  session.propertyCache.clear();
  session.indexCache.clear();
}

/**
 * The shared result shape: the fields as columns, a graph column typed (SR19), the warnings the transport made when it
 * replaced a value, and the row bound marked as applied when it cut the result.
 */
export function toExecuteAnswer(result: GraphRunResult, executionTimeMs: number): ExecuteAnswer {
  const fields = [...result.fields];
  const rows = result.rows.map((row) => fields.map((field) => row[field]));
  const columns: Column[] = fields.map((name, index) => {
    const type = graphColumnType(rows.map((row) => row[index]));
    return type === undefined ? { name } : { name, type };
  });
  const source: ResultSource = rowsSource(columns, rows, rows.length);
  return {
    results: [source],
    warnings: (result.warnings ?? []).map((message) => ({ message })),
    executionTimeMs,
    pageApplied: false,
    ...(result.truncated ? { boundApplied: true as const } : {}),
  };
}

function track(session: Neo4jSession, runId: string, controller: AbortController): void {
  const controllers = session.running.get(runId);
  if (controllers === undefined) session.running.set(runId, new Set([controller]));
  else controllers.add(controller);
}

/** Removes one finished run; a later run under the same id stays. */
function untrack(session: Neo4jSession, runId: string, controller: AbortController): void {
  const controllers = session.running.get(runId);
  if (controllers === undefined) return;
  controllers.delete(controller);
  if (controllers.size === 0) session.running.delete(runId);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The statement gate (SR10), skipped for an allowed `SHOW` form unless `gateShowForms` is set. A refusal, or any error
 * while checking, stops the statement; a cancel during the check reports the cancellation.
 */
async function passGate(
  session: Neo4jSession,
  verdict: Extract<CypherReadVerdict, { allowed: true }>,
  options: GraphRunOptions,
  gateShowForms: boolean,
): Promise<void> {
  if (verdict.isShow && !gateShowForms) return;
  let refusal: CypherRefusal | undefined;
  try {
    refusal = await session.engine.statementGate(session.client, verdict, options);
  } catch (error) {
    const failure = providerError(error);
    if (options.signal?.aborted) throw failure;
    throw new QueryError(`The statement could not be checked by the server, so it was not run: ${messageOf(failure)}`);
  }
  if (refusal !== undefined) throw new QueryError(refusal.message);
}

/**
 * One statement the read policy has allowed: the gate (unless it is an allowed `SHOW` form and `gateShowForms` is not
 * set), then one READ run on the session's client, under `options` with the product's transaction metadata, a
 * transport failure through the error table, timed on the session's clock.
 */
export async function runVerdict(
  session: Neo4jSession,
  verdict: Extract<CypherReadVerdict, { allowed: true }>,
  options: GraphRunOptions,
  gateShowForms = false,
): Promise<{ result: GraphRunResult; executionTimeMs: number }> {
  const run: GraphRunOptions = { ...options, metadata: RUN_METADATA };
  await passGate(session, verdict, run, gateShowForms);
  const started = session.now();
  const result = await mapped(() => session.client.run(verdict.statement.text, run));
  return { result, executionTimeMs: session.now() - started };
}

/** The console's run of one statement: policy, gate, then one READ run (see the file comment). */
export async function executeNeo4j(
  session: Neo4jSession,
  statement: string,
  runId: string | undefined,
  ctx: CallContext,
): Promise<ExecuteAnswer> {
  const verdict = checkCypherRead(statement, NEO4J_POLICY_PROFILE);
  if (!verdict.allowed) throw new QueryError(verdict.refusal.message);
  const controller = new AbortController();
  if (runId !== undefined) track(session, runId, controller);
  try {
    const { result, executionTimeMs } = await runVerdict(session, verdict, {
      database: session.database,
      timeoutMs: callTimeMs(ctx.deadline, session.now),
      maxRows: DEFAULT_QUERY_LIMIT,
      signal: AbortSignal.any([controller.signal, ctx.signal]),
    });
    return toExecuteAnswer(result, executionTimeMs);
  } finally {
    if (runId !== undefined) untrack(session, runId, controller);
  }
}

/** Aborts every statement running under `runId`, which closes their Bolt sessions; false when none runs. */
export function cancelNeo4jRun(session: Neo4jSession, runId: string): boolean {
  const controllers = session.running.get(runId);
  if (controllers === undefined) return false;
  for (const controller of controllers) controller.abort(cancelled());
  return true;
}
