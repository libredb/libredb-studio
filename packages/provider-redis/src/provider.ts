/**
 * Redis's provider implementation: one session per handle, one client every user of the stored connection runs on,
 * the agent's reads on connections of their own.
 *
 * COMPOSITION AND DELEGATION ONLY. The connection's reading lives in `connection-options.ts`, the open of a client in
 * `client.ts`, the console's command, the end of a `MULTI` and the session's close in `session.ts`, the tree, Source and
 * the key walk in `objects.ts`, a function library's edit in `object-edit.ts`, the panels, health and the server info in
 * `monitoring.ts`, the agent's proof and reads in `agent-read.ts`, the agent's closed command table in
 * `agent-statement.ts`, the call's time in `time.ts` and the error kinds in `kinds.ts`. What stays here is which read
 * each call makes, within which call, and how its refusals leave the record (`toThrown`).
 *
 * THE DRIVER IS REACHED LAZILY. Every call that needs a connection reaches it through one literal `import("./wire")`,
 * the only way the record reaches the client, the session and ioredis, so importing the package's entry loads no
 * driver (the build holds it). A test hands its own driver (`seams.driver`) in place of ioredis's constructor.
 *
 * THREE KINDS OF SESSION, by the open's policy:
 *   editor                   `readOnly` false      the console, the tree and Source, the panels and maintenance
 *   agent-mode (operations)  `readOnly`, sent no   the same reads, naming no stored value: the slow log names no
 *                            statement             argument, a key with no delimiter is counted unnamed, and a server
 *                                                  refusal is worded without the ACL user
 *   agent read-only profile  `readOnly` and sent   agent-mode, and more: the connection's ACL user is proved to read
 *                            statements            only at the open; the console refuses, the tree reads the session's
 *                                                  database alone and names nothing; the read-only execute runs one
 *                                                  command of the closed table on a connection of its own, proved
 *                                                  again right before it
 *
 * TIME IS THE CALL'S (`time.ts`): every connection the package opens waits what its own call has left, and every wait
 * ends when the call's signal aborts, on the clock the implementation is built with, `Date.now` unless a test hands
 * its own. An agent read's time budget is what its execute call has left.
 */
import type {
  CallContext,
  EditAnswer,
  EditRequest,
  EndScopeAnswer,
  ExecuteAnswer,
  ExecuteRequest,
  HealthInfo,
  KeyScanAnswer,
  KeyScanRequest,
  MaintenanceRunAnswer,
  MaintenanceRunRequest,
  MonitoringPanelAnswer,
  MonitoringPanelRequest,
  ObjectSourceDocument,
  OpenAnswer,
  OpenContext,
  ProviderImpl,
  ReadOnlyExecute,
  SourceRequest,
  TreeAnswer,
  TreeRequest,
} from "@libredb/provider-sdk/calls";
import { rowsSource } from "@libredb/provider-sdk/calls";
import { PROFILE_SURFACE_REFUSED } from "./agent-surface";
import { readRedisAgentStatement } from "./agent-statement";
import type { RedisDriver } from "./client";
import { RefusedBeforeSendError, toThrown } from "./kinds";
import type { RedisAgentBudget } from "./read-only-budget";
import { redisAgentUser } from "./read-only-proof";
import type { RedisSession } from "./session";
import { type CallTime, type Clock, callTimeMs } from "./time";

/** What one open holds: the session, which knows the profile it was opened under. */
export interface RedisHandle {
  readonly session: RedisSession;
}

/** What the implementation is built over: the clock every call's time is read on, and the driver. */
export interface RedisSeams {
  readonly now: Clock;
  /** Makes every client the package opens: ioredis's constructor (`wire.ts`) unless a test hands its own. */
  readonly driver: RedisDriver | undefined;
}

/** Studio's own refusals on the agent's statement path, made before anything is sent. */
const PROFILE_REQUIRED = "Read-only execution requires a provider opened under the agent read-only profile";
const NO_ESTIMATE = "Redis composes no estimating plan for the agent";

type Wire = typeof import("./wire");

/** The driver's side of the package, by the one literal dynamic import of `wire.ts`. */
function wire(): Promise<Wire> {
  return import("./wire");
}

/** One call's time on the implementation's clock. */
function timeOf(seams: RedisSeams, ctx: CallContext): CallTime {
  return { deadline: ctx.deadline, signal: ctx.signal, now: seams.now };
}

/** The driver every client is made by: the seam's, else ioredis's constructor. */
function driverOf(seams: RedisSeams, loaded: Wire): RedisDriver {
  return seams.driver ?? loaded.ioredisDriver;
}

/**
 * The open: the connection read and checked before anything is dialled (the agent read-only profile's ACL user among
 * it, refused before any socket when it names none or `default`), then the session's client in the connection's
 * database within the open's call, and under that profile the proof that the user reads only, on that client.
 */
async function open(seams: RedisSeams, ctx: OpenContext): Promise<OpenAnswer<RedisHandle>> {
  try {
    const loaded = await wire();
    const readOnlyProfile = ctx.policy.readOnly && ctx.policy.sendsStatements;
    const options = loaded.buildRedisConnectionOptions({
      connection: ctx.connection,
      ...(ctx.tls === undefined ? {} : { tls: ctx.tls }),
      ...(ctx.tunnelFarEnd === undefined ? {} : { tunnelFarEnd: ctx.tunnelFarEnd }),
      readOnlyProfile,
      deadline: ctx.deadline,
      now: seams.now,
    });
    const agentUser = readOnlyProfile ? redisAgentUser(options.username) : undefined;
    // The open's connect dials with the statement timeout it is handed where that is shorter than its time left; the
    // session's later connects take their own call's time.
    const call: CallTime = {
      ...timeOf(seams, ctx),
      ...(ctx.statementTimeoutMs === undefined ? {} : { connectWaitMs: ctx.statementTimeoutMs }),
    };
    const session = await loaded.openRedisSession(driverOf(seams, loaded), options, ctx.policy.readOnly, call);
    if (agentUser !== undefined) await loaded.proveRedisSession(session, agentUser, call);
    return { handle: { session } };
  } catch (error) {
    throw toThrown(error);
  }
}

/**
 * The console's run of one command, or, with `request.readOnly`, one agent read. A session of the agent read-only
 * profile runs no console command: its reads are the agent's own.
 */
async function execute(
  seams: RedisSeams,
  handle: RedisHandle,
  request: ExecuteRequest,
  ctx: CallContext,
): Promise<ExecuteAnswer> {
  try {
    if (request.readOnly !== undefined) return await agentRead(seams, handle, request.statement, request.readOnly, ctx);
    if (handle.session.options.readOnlyProfile) throw new RefusedBeforeSendError(PROFILE_SURFACE_REFUSED);
    return await (await wire()).executeRedis(handle.session, request.statement, timeOf(seams, ctx));
  } catch (error) {
    throw toThrown(error);
  }
}

/**
 * One agent command, only on a session of the agent read-only profile: an estimating plan and a command outside the
 * closed table are refused before anything is sent, then the read runs on a connection of its own, proved again right
 * before it, with what the call has left as its time budget (`agent-read.ts`).
 */
async function agentRead(
  seams: RedisSeams,
  handle: RedisHandle,
  statement: string,
  readOnly: ReadOnlyExecute,
  ctx: CallContext,
): Promise<ExecuteAnswer> {
  if (!handle.session.options.readOnlyProfile) throw new RefusedBeforeSendError(PROFILE_REQUIRED);
  if (readOnly.mode !== undefined && readOnly.mode !== "execute") throw new RefusedBeforeSendError(NO_ESTIMATE);
  const reading = readRedisAgentStatement(statement);
  if (!reading.ok) throw new RefusedBeforeSendError(reading.message);
  const budget: RedisAgentBudget = {
    statementTimeoutMs: callTimeMs(ctx.deadline, seams.now),
    maxResultRows: readOnly.budget.maxRows,
    maxResultBytes: readOnly.budget.maxBytes,
  };
  const answer = await (await wire()).runRedisAgentRead(handle.session, reading.plan, budget, timeOf(seams, ctx));
  return {
    results: [
      rowsSource(
        answer.fields.map((name) => ({ name })),
        answer.rows.map((row) => answer.fields.map((field) => row[field])),
        answer.rowCount,
      ),
    ],
    warnings: [],
    executionTimeMs: answer.executionTime,
    pageApplied: false,
  };
}

/** `run`'s answer, its failure thrown as the record throws it. */
async function answered<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    throw toThrown(error);
  }
}

/**
 * The implementation over `seams`, the wall clock and ioredis unless a test hands its own. Studio's host calls this
 * once, through the package's entry; nothing is shared between sessions but the seams.
 */
export function redisProviderImpl(seams: Partial<RedisSeams> = {}): ProviderImpl<RedisHandle> {
  const built: RedisSeams = { now: seams.now ?? Date.now, driver: seams.driver };
  return {
    open: (ctx) => open(built, ctx),
    close: (handle) => answered(async () => (await wire()).closeRedisSession(handle.session)),
    health: (handle, ctx): Promise<HealthInfo> =>
      answered(async () => (await wire()).readRedisHealth(handle.session, timeOf(built, ctx))),
    console: {
      execute: (handle, request, ctx) => execute(built, handle, request, ctx),
      endScope: (handle, _request, ctx): Promise<EndScopeAnswer> =>
        answered(async () => (await wire()).endRedisScope(handle.session, timeOf(built, ctx))),
    },
    objects: {
      tree: (handle, request: TreeRequest, ctx): Promise<TreeAnswer> =>
        answered(async () => (await wire()).redisTree(handle.session, request, timeOf(built, ctx))),
      source: (handle, request: SourceRequest, ctx): Promise<ObjectSourceDocument> =>
        answered(async () => (await wire()).readRedisObjectSource(handle.session, request, timeOf(built, ctx))),
      keyScan: (handle, request: KeyScanRequest, ctx): Promise<KeyScanAnswer> =>
        answered(async () => (await wire()).redisKeyScanPage(handle.session, request, timeOf(built, ctx))),
      edit: (handle, request: EditRequest, ctx): Promise<EditAnswer> =>
        answered(async () => (await wire()).redisObjectEdit(handle.session, request, timeOf(built, ctx))),
    },
    maintenance: {
      run: (handle, request: MaintenanceRunRequest, ctx): Promise<MaintenanceRunAnswer> =>
        answered(async () => (await wire()).runRedisMaintenance(handle.session, request, timeOf(built, ctx))),
    },
    monitoring: {
      panel: (handle, request: MonitoringPanelRequest, ctx): Promise<MonitoringPanelAnswer> =>
        answered(async () => (await wire()).readRedisPanel(handle.session, request, timeOf(built, ctx))),
    },
  };
}
