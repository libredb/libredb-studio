/**
 * Oxia's provider implementation: read-only browsing of an Oxia namespace over Oxia's gRPC client API. Shards in the
 * tree with their Source, a key's Source, the Keys panel's pages, one `oxia client` read command per run in the
 * console, and the agent's closed table of metadata reads.
 *
 * COMPOSITION AND DELEGATION ONLY. The wire is `grpc-client.ts` behind the `OxiaClient` seam and the connection rules
 * `connection-options.ts`, both reached through `wire.ts`; the grammar is `cli/commands.ts`, a command's run
 * `execute.ts` over `walks.ts`, the grid `results.ts`, the object surface `objects.ts`, the Keys panel `key-scan.ts`,
 * health `monitoring-reads.ts`, the agent's table `cli/agent-statement.ts` and its projection `agent-metadata-read.ts`,
 * the bounds and runs `limiter.ts`, the time `time.ts`, and every sentence of a failure `error-table.ts`. What stays
 * here is the session, the surface every module reads through (the limited client, the brief snapshot cache, the order
 * verdict and its lifetime), each call's deadline, the run registry, and the one failure path every call takes.
 *
 * THE DRIVER LOADS ON THE FIRST OPEN (the boot budget rule, build-steps.mjs): the record reaches the gRPC client, the
 * connection reader, `@grpc/grpc-js`, `@grpc/proto-loader`, protobufjs and the generated descriptor by one literal
 * `import("./wire")`, made at the first open of the implementation and kept for every later one, before the connection
 * is read; a connection its rules refuse still loads it once. Nothing else of the package imports the wire.
 *
 * A SESSION IS ONE OPEN: its options, its one client and its channels, its limiter (four calls in flight per session
 * over the one table `oxiaProviderImpl` builds, sixteen per process and a queue of 64, since Studio's host builds the
 * implementation once per process), the run registry `console.cancel` reaches by run id, the brief snapshot cache and
 * the order verdict, and its lifetime, which `close` aborts.
 *
 * TIME IS THE CALL'S DEADLINE, in whole seconds, floored (`time.ts`): D for the open and a tree, Source or Keys panel
 * call is at most 10 s of it, health's at most 5 s, and a console run's and the agent's read's all of it; the open's
 * never more than the statement timeout it is handed, in milliseconds as handed (`openCapMs`). D is every
 * request's one absolute deadline, never a signal: the gRPC client ends a call past it as deadline-exceeded and the
 * permit wait ends at it, so the deadline's sentence names D. The signal every request takes is the call's own joined
 * with the session's lifetime, so a caller's stop or the session's close is a cancel. A call with under a second left
 * answers its timeout before anything is queued or sent.
 *
 * EVERY CHANNEL DIALS THROUGH THE OPEN'S EGRESS SERVICE (`egress.ts`): an open without the service is refused by name
 * before any channel is opened, and a refusal of the service reaches the caller as the very object.
 *
 * A session opened under an execution profile is the agent's: it answers only the agent's metadata reads, and lists
 * no key and reads no value on any surface, since key names count as stored values. Oxia has no authorization, so the
 * closed table is the boundary.
 */
import type {
  CallContext,
  ExecuteAnswer,
  ExecuteRequest,
  KeyScanAnswer,
  KeyScanRequest,
  MonitoringPanelAnswer,
  MonitoringPanelRequest,
  OpenAnswer,
  OpenContext,
  ProviderImpl,
  ReadOnlyExecute,
  SourceRequest,
  TreeAnswer,
  TreeRequest,
} from "@libredb/provider-sdk/calls";
import { CallRefusalError, rowsSource } from "@libredb/provider-sdk/calls";
import {
  OXIA_AGENT_COUNT_SENTENCES,
  type OxiaAgentAnswer,
  oxiaAgentFailure,
  oxiaAgentResult,
} from "./agent-metadata-read";
import { type OxiaAgentPlan, readOxiaAgentStatement } from "./cli/agent-statement";
import { parseOxiaCommand } from "./cli/commands";
import { OXIA_MAX_LIMIT } from "./cli/constants";
import type { OxiaCallOptions, OxiaClient, OxiaSnapshot } from "./client";
import type {
  buildOxiaConnectionOptions,
  OxiaConnectionOptions,
  oxiaEndpointText,
  oxiaErrorConnection,
} from "./connection-options";
import {
  OXIA_CELL_LIMIT,
  OXIA_HEALTH_DEADLINE_MS,
  OXIA_LIMITER_OPTIONS,
  OXIA_RUN_BYTE_BUDGET,
  OXIA_SNAPSHOT_TTL_MS,
  OXIA_SURFACE_DEADLINE_MS,
} from "./constants";
import { OxiaError, type OxiaErrorConnection, toProviderError } from "./error-table";
import { OxiaFailure, QueryError, RefusedBeforeSendError, RowBudgetRefusal, toThrown } from "./errors";
import { executeOxiaCommand } from "./execute";
import type { createGrpcOxiaClient, OxiaWireTransport } from "./grpc-client";
import {
  createEngineTable,
  createRunRegistry,
  type EngineTable,
  type ProviderLimiter,
  providerLimiter,
  type RunRegistry,
} from "./limiter";
import { readOxiaKeyScanOptions, scanOxiaKeysPage } from "./key-scan";
import { oxiaHealth, oxiaOverview } from "./monitoring-reads";
import {
  countOxiaObjects,
  describeOxiaObject,
  describeOxiaObjects,
  listOxiaObjects,
  readOxiaObjectSource,
} from "./objects";
import { type OrderVerdict, verdictIsProvisional } from "./order";
import type { OxiaAgentBudget } from "./read-only-budget";
import { oxiaResult, type QueryResult } from "./results";
import { callTimeMs } from "./time";
import { detectKeyOrder, limitedOxiaClient, listRange, type OxiaSurface, readKeyAnywhere } from "./walks";

/** What the record reaches through `import("./wire")`: the connection reader, its error facts and the client. */
export interface OxiaWire {
  readonly buildOxiaConnectionOptions: typeof buildOxiaConnectionOptions;
  readonly oxiaEndpointText: typeof oxiaEndpointText;
  readonly oxiaErrorConnection: typeof oxiaErrorConnection;
  readonly createGrpcOxiaClient: typeof createGrpcOxiaClient;
}

/**
 * The seams the implementation is built over. Studio's host passes none: the wire is the literal `import("./wire")`,
 * its client dials the SDK's gRPC channel, and the clock is `Date.now`, the clock Studio's deadlines are written on.
 * A test passes a recording transport, a wire of its own or a fixed clock, so every figure a sentence names is one it
 * set.
 */
export interface OxiaSeams {
  readonly transport?: OxiaWireTransport;
  readonly loadWire?: () => Promise<OxiaWire>;
  readonly now?: () => number;
}

const NO_ESTIMATE = "Oxia composes no estimating plan for the agent";
/**
 * The refusal of an agent read whose call floors to no whole second (`callTimeMs`): no request is sent, and the answer
 * says so rather than that one ran out of time.
 */
const NO_WHOLE_SECOND =
  "The read was not sent: Studio gives an Oxia request a deadline in whole seconds, and the call had less than a second left. Allow it more time.";

/** The refusal of an editor surface that reads keys or values, on a session opened for an agent-mode profile. */
const PROFILE_SURFACE_REFUSED =
  "An Oxia handle opened for agent mode answers only the agent's metadata reads, and lists no key or value: key names count as stored values.";

/** The failures that mean the shard map moved: the brief cache is dropped, so "run it again" reads it afresh. */
const MAP_MOVED: ReadonlySet<string> = new Set(["not-leader", "leader-changing", "shard-not-found"]);

/** What one session keeps between its calls: the brief snapshot cache and the namespace's order verdict. */
interface Kept {
  /** The last validated, admitted snapshot, for `OXIA_SNAPSHOT_TTL_MS` (SB1-5.3). */
  snapshot?: OxiaSnapshot;
  /** The namespace's order verdict; a decided one is kept for the session's life (SB1-7.2). */
  verdict?: OrderVerdict;
}

/** What one open holds. */
export interface OxiaSessionHandle {
  readonly options: OxiaConnectionOptions;
  /** The configured endpoint as `host:port`, which the command parser holds `-a` to. */
  readonly endpoint: string;
  /** The raw client, which `close` closes; every read goes through the surface's limited one. */
  readonly client: OxiaClient;
  /** The facts the error table words a failure with; each call replaces `timeoutMs` with its own D. */
  readonly errors: OxiaErrorConnection;
  readonly limiter: ProviderLimiter;
  readonly surface: OxiaSurface;
  readonly kept: Kept;
  /** The runs `console.cancel` reaches by run id; a run without one is not registered. */
  readonly runs: RunRegistry;
  /** Aborted by `close`: it ends every call in flight. */
  readonly lifetime: AbortController;
  /** Opened under an execution profile: the agent's session, which lists no key and reads no value. */
  readonly profiled: boolean;
}

/** What the implementation's calls share: the seams it was built over, its one limiter table and its wire. */
interface Built {
  readonly transport?: OxiaWireTransport;
  readonly now: () => number;
  readonly table: EngineTable;
  /** The wire, loaded by the first open and kept for every later one. */
  wire(): Promise<OxiaWire>;
}

/** The literal import of the driver's side, the one door to it (the package's seam guard holds it). */
const importWire = (): Promise<OxiaWire> => import("./wire");

/** One request's time: D in milliseconds, and the absolute deadline every call and permit wait of it ends at. */
interface Deadline {
  readonly ms: number;
  readonly end: number;
}

/** D of a call: its time left in whole seconds (`callTimeMs`), capped at `capMs`, both read at one instant. */
function deadlineOf(built: Built, ctx: CallContext, capMs: number): Deadline {
  const at = built.now();
  const ms = Math.min(
    capMs,
    callTimeMs(ctx.deadline, () => at),
  );
  return { ms, end: at + ms };
}

/**
 * The open's cap on its snapshot read: the surface deadline, never past the statement timeout the open is handed
 * (`ctx.statementTimeoutMs`, in milliseconds as handed), as the legacy connect took min(10 s, queryTimeout). Not the
 * agent read's `OxiaAgentBudget.statementTimeoutMs`, which is a later read's own budget.
 */
function openCapMs(ctx: OpenContext): number {
  return Math.min(OXIA_SURFACE_DEADLINE_MS, ctx.statementTimeoutMs ?? OXIA_SURFACE_DEADLINE_MS);
}

/** The signal every request of a call takes: the call's own joined with the session's lifetime. */
function stopOf(ctx: CallContext, session: OxiaSessionHandle): AbortSignal {
  return AbortSignal.any([ctx.signal, session.lifetime.signal]);
}

/** A call with no time left: the deadline, worded for `operation`; nothing was queued or sent. */
function noTimeLeft(errors: OxiaErrorConnection, operation: string): Error {
  return toProviderError(new OxiaError("deadline-exceeded", { unsent: true }), {
    operation,
    connection: { ...errors, timeoutMs: 0 },
  });
}

/** The limited client, the brief snapshot cache on the record's clock, and the order verdict with its lifetime rule. */
function surfaceOver(client: OxiaClient, kept: Kept, now: () => number): OxiaSurface {
  const snapshot = async (call: OxiaCallOptions): Promise<OxiaSnapshot> => {
    const cached = kept.snapshot;
    if (cached !== undefined && now() - cached.readAt < OXIA_SNAPSHOT_TTL_MS) return cached;
    const read = await client.getSnapshot(call);
    kept.snapshot = read;
    return read;
  };
  const order = async (call: OxiaCallOptions): Promise<OrderVerdict> => {
    const verdict = kept.verdict;
    // A decided verdict is kept for the session's life; `empty` and `assumed` are probed again on every call.
    if (verdict !== undefined && !verdictIsProvisional(verdict)) return verdict;
    const detected = await detectKeyOrder(client, await snapshot(call), call);
    kept.verdict = detected;
    return detected;
  };
  return { client, snapshot, order, now };
}

/**
 * The one failure path (SB1-5.3, SB1-9.4), leaving as the record throws. A permit wait the deadline ended
 * (`TimeoutError` DOMException) is the deadline, on no shard; a stop of `signal` whose reason is no failure of the
 * package, the caller going or the session's close, is a cancel; a moved map drops the cache; a deadline on a shard
 * call drops it and reads the map once, under `signal` and at most the surface deadline, to say what happened to the
 * shard, with no data call retried (SB1-13 D5). Then error-table.ts words the failure for the operation, naming
 * `timeoutMs`, the D the failed call ran under (ruling R4).
 */
async function failureOf(
  built: Built,
  error: unknown,
  operation: string,
  session: OxiaSessionHandle,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<unknown> {
  let failure: unknown = error;
  if (failure instanceof DOMException && failure.name === "TimeoutError") failure = new OxiaError("deadline-exceeded");
  else if (signal.aborted && failure === signal.reason && !(failure instanceof OxiaFailure)) {
    failure = new OxiaError("cancelled", { unsent: true });
  }
  if (failure instanceof OxiaError && MAP_MOVED.has(failure.category)) session.kept.snapshot = undefined;
  if (failure instanceof OxiaError && failure.category === "deadline-exceeded" && failure.shardId !== undefined) {
    session.kept.snapshot = undefined;
    failure = await rereadAfterDeadline(built, failure, session, Math.min(OXIA_SURFACE_DEADLINE_MS, timeoutMs), signal);
  }
  return toThrown(toProviderError(failure, { operation, connection: { ...session.errors, timeoutMs } }));
}

/** SB1-9.4: the shard gone is shard-not-found, its leader moved is leader-changing, and anything else the deadline. */
async function rereadAfterDeadline(
  built: Built,
  error: OxiaError,
  session: OxiaSessionHandle,
  rereadMs: number,
  signal: AbortSignal,
): Promise<OxiaError> {
  let snapshot: OxiaSnapshot;
  try {
    snapshot = await session.surface.snapshot({ signal, deadline: built.now() + rereadMs });
  } catch {
    // The re-read only words the failure; when it fails too, the deadline is what happened.
    return error;
  }
  const shard = snapshot.shards.find((candidate) => candidate.id === error.shardId);
  if (shard === undefined) return new OxiaError("shard-not-found", { shardId: error.shardId, rpc: error.rpc });
  if (error.leader !== undefined && shard.leader.address !== error.leader)
    return new OxiaError("leader-changing", { shardId: error.shardId, rpc: error.rpc });
  return error;
}

/**
 * The open: the connection's rules, which refuse before any channel exists, then the client and one snapshot read
 * under D, the call's time capped at `openCapMs`, which runs the dial policy over every leader; no order probe. A
 * client that was built holds channels, so an open that fails after it closes it.
 */
async function open(built: Built, ctx: OpenContext): Promise<OpenAnswer<OxiaSessionHandle>> {
  let session: OxiaSessionHandle | undefined;
  try {
    const wire = await built.wire();
    const options = wire.buildOxiaConnectionOptions({
      connection: ctx.connection,
      ...(ctx.tls === undefined ? {} : { tls: ctx.tls }),
      ...(ctx.tunnelFarEnd === undefined ? {} : { tunnelFarEnd: ctx.tunnelFarEnd }),
      ...(ctx.seedId === undefined ? {} : { seedId: ctx.seedId }),
      refuseWrites: ctx.policy.refuseWrites,
      executionReadOnly: ctx.policy.readOnly,
      socketEgress: ctx.socketEgress,
    });
    const errors = wire.oxiaErrorConnection(options, 0);
    const deadline = deadlineOf(built, ctx, openCapMs(ctx));
    if (deadline.ms === 0) throw noTimeLeft(errors, "connection test");
    const client = wire.createGrpcOxiaClient(options, built.transport, built.now);
    const limiter = providerLimiter(built.table);
    const kept: Kept = {};
    session = {
      options,
      endpoint: wire.oxiaEndpointText(options),
      client,
      errors,
      limiter,
      surface: surfaceOver(limitedOxiaClient(client, limiter, built.now), kept, built.now),
      kept,
      runs: createRunRegistry(),
      lifetime: new AbortController(),
      profiled: ctx.policy.readOnly,
    };
    const opened = session;
    const signal = stopOf(ctx, opened);
    try {
      await opened.surface.snapshot({ signal, deadline: deadline.end });
    } catch (error) {
      throw await failureOf(built, error, "connection test", opened, deadline.ms, signal);
    }
    return { handle: opened };
  } catch (error) {
    if (session !== undefined) {
      session.lifetime.abort();
      session.client.close();
    }
    throw toThrown(error);
  }
}

/** Ends everything in flight, then closes every channel. */
async function close(session: OxiaSessionHandle): Promise<void> {
  session.kept.snapshot = undefined;
  session.kept.verdict = undefined;
  session.lifetime.abort();
  session.client.close();
}

/**
 * A tree, Source or Keys panel read under at most the surface deadline of the call's time, its failure through the one
 * path.
 */
async function surfaceRead<T>(
  built: Built,
  session: OxiaSessionHandle,
  ctx: CallContext,
  operation: string,
  work: (surface: OxiaSurface, call: OxiaCallOptions) => Promise<T>,
): Promise<T> {
  const deadline = deadlineOf(built, ctx, OXIA_SURFACE_DEADLINE_MS);
  if (deadline.ms === 0) throw toThrown(noTimeLeft(session.errors, operation));
  const signal = stopOf(ctx, session);
  try {
    return await work(session.surface, { signal, deadline: deadline.end });
  } catch (error) {
    throw await failureOf(built, error, operation, session, deadline.ms, signal);
  }
}

/** One console result as the contract carries it: one positional result, its column types, notices and time. */
function answerOf(result: QueryResult): ExecuteAnswer {
  const types = result.columnTypes ?? {};
  return {
    results: [
      rowsSource(
        result.fields.map((name) => ({ name, ...(Object.hasOwn(types, name) ? { type: types[name] as string } : {}) })),
        result.rows.map((row) => result.fields.map((field) => row[field])),
        result.rowCount,
      ),
    ],
    warnings: result.warnings ?? [],
    executionTimeMs: Math.round(result.executionTime),
    pageApplied: false,
  };
}

/**
 * One console command: parsed with the connection's own context, so the record is the authority for the -a, -n and
 * write-command sentences whatever the editor sent (SB2-5.2), then run under the run registry within one deadline, all
 * of the call's time. The deadline is every call's and every permit wait's one absolute deadline, never the run's
 * signal: the gRPC client ends a call past it as deadline-exceeded, so SB1-9.4's re-read runs and the deadline
 * sentence is what the user reads; the run's signal aborts only at a cancel, the caller's stop or the session's end
 * (ruling R2). The manifest honours no `params`, so Studio's host sends a command none (`checkExecuteRequest`).
 */
async function execute(
  built: Built,
  session: OxiaSessionHandle,
  request: ExecuteRequest,
  ctx: CallContext,
): Promise<ExecuteAnswer> {
  if (request.readOnly !== undefined) return readOnlyExecute(built, session, request.statement, request.readOnly, ctx);
  if (session.profiled) throw toThrown(new RefusedBeforeSendError(PROFILE_SURFACE_REFUSED));
  const parsed = parseOxiaCommand(request.statement, {
    endpoint: session.endpoint,
    namespace: session.options.namespace,
    // The mode is named while it holds, whatever set it (O1).
    readOnly: session.options.readOnly !== undefined,
  });
  if (!parsed.ok) throw toThrown(new QueryError(parsed.refusal.message));
  const operation = parsed.parsed.command.kind;
  const deadline = deadlineOf(built, ctx, Number.POSITIVE_INFINITY);
  if (deadline.ms === 0) throw toThrown(noTimeLeft(session.errors, operation));
  let run: ReturnType<RunRegistry["begin"]>;
  try {
    run = session.runs.begin(request.runId, stopOf(ctx, session));
  } catch (error) {
    throw toThrown(error);
  }
  try {
    const started = built.now();
    const outcome = await executeOxiaCommand(session.surface, parsed.parsed, {
      bounds: { rowLimit: OXIA_MAX_LIMIT, byteBudget: OXIA_RUN_BYTE_BUDGET, cellLimit: OXIA_CELL_LIMIT },
      // Every call of the run, and its permit waits, end at this one deadline.
      call: { signal: run.signal, deadline: deadline.end },
      namespace: session.options.namespace,
    });
    return answerOf(oxiaResult(outcome, parsed.parsed, OXIA_CELL_LIMIT, built.now() - started));
  } catch (error) {
    throw await failureOf(built, error, operation, session, deadline.ms, run.signal);
  } finally {
    run.end();
  }
}

/**
 * One agent command (the read-only execute), read by `readOxiaAgentStatement` against the closed table and refused
 * before anything is sent when it is not one of the metadata reads. Then, under all of the call's time, the shard map
 * is read afresh (never the brief cache) and the read's own calls are sent over the read-only stub, in the
 * connection's namespace, with no partition key, index, comparison or header of the request's own, only the
 * connection's token. Its answer is the metadata-only projection, refused past the row or byte budget rather than cut,
 * and an Oxia failure is worded by its category alone. Studio's host refuses a read-only execute on a session that is
 * not the agent's, and a budget out of range, before it reaches the record (`checkReadOnlyRequest`).
 */
async function readOnlyExecute(
  built: Built,
  session: OxiaSessionHandle,
  statement: string,
  readOnly: ReadOnlyExecute,
  ctx: CallContext,
): Promise<ExecuteAnswer> {
  try {
    if (readOnly.mode !== undefined && readOnly.mode !== "execute") throw new RefusedBeforeSendError(NO_ESTIMATE);
    const reading = readOxiaAgentStatement(statement);
    if (!reading.ok) throw new RefusedBeforeSendError(reading.message);
    // D and its end are read at one instant, as `deadlineOf` reads them.
    const started = built.now();
    const budget: OxiaAgentBudget = {
      statementTimeoutMs: callTimeMs(ctx.deadline, () => started),
      maxResultRows: readOnly.budget.maxRows,
      maxResultBytes: readOnly.budget.maxBytes,
    };
    if (budget.statementTimeoutMs === 0) throw new RefusedBeforeSendError(NO_WHOLE_SECOND);
    const signal = stopOf(ctx, session);
    const call: OxiaCallOptions = { signal, deadline: started + budget.statementTimeoutMs };
    try {
      const answer = await agentRead(session, reading.plan, budget, call);
      return answerOf(oxiaAgentResult(answer, budget, built.now() - started));
    } catch (error) {
      const stopped = signal.aborted && error === signal.reason && !(error instanceof OxiaFailure);
      throw oxiaAgentFailure(stopped ? new OxiaError("cancelled", { unsent: true }) : error, budget) ?? error;
    }
  } catch (error) {
    throw toThrown(error);
  }
}

/** The reads of `plan` over the limited client, and their answer as the projection reads it. */
async function agentRead(
  session: OxiaSessionHandle,
  plan: OxiaAgentPlan,
  budget: OxiaAgentBudget,
  call: OxiaCallOptions,
): Promise<OxiaAgentAnswer> {
  const { client } = session.surface;
  const snapshot = await client.getSnapshot(call);
  switch (plan.op) {
    case "shards":
      return { op: plan.op, snapshot };
    case "key metadata": {
      const found = await readKeyAnywhere(client, snapshot, plan.key, call);
      if (!("holders" in found)) return { op: plan.op, record: found.record };
      if (found.holders > 1) throw new QueryError(OXIA_AGENT_COUNT_SENTENCES.manyHolders(found.holders));
      return { op: plan.op, record: undefined };
    }
    case "key count": {
      const { order } = await session.surface.order(call);
      const limit = budget.maxResultRows;
      // Every key of the namespace: a range the request names is refused before this, since narrower counts would
      // spell out key names.
      const answer = await listRange(
        client,
        snapshot,
        order,
        { range: { startInclusive: "", endExclusive: "" }, limit },
        call,
      );
      // The keys stay here: only how many there are is answered, and a namespace Studio could not count to its end is
      // refused rather than answered as the part it read.
      if (answer.stoppedBy !== undefined) throw new QueryError(OXIA_AGENT_COUNT_SENTENCES.overBytes);
      if (answer.more) throw new RowBudgetRefusal(OXIA_AGENT_COUNT_SENTENCES.overRows(limit));
      return { op: plan.op, count: answer.keys.length };
    }
  }
}

/**
 * One tree request. A connection is one namespace with no container level (O5), as the manifest's object model
 * states, so Studio's host sends a request at the root, with a kind it declares, and refuses any other before it
 * reaches the record (`checkTreeRequest`). A session opened under an execution profile lists no key.
 */
async function tree(
  built: Built,
  session: OxiaSessionHandle,
  request: TreeRequest,
  ctx: CallContext,
): Promise<TreeAnswer> {
  try {
    switch (request.action) {
      case "containers":
        return { containers: [] };
      case "count":
        return {
          counts: await surfaceRead(built, session, ctx, "object read", (s, call) => countOxiaObjects(s, call)),
        };
      case "list":
        if (session.profiled && request.kind === "key") throw new QueryError(PROFILE_SURFACE_REFUSED);
        return {
          objects: await surfaceRead(built, session, ctx, "object read", (s, call) =>
            listOxiaObjects(s, request.kind, call),
          ),
        };
      case "describe":
        return { detail: describeOxiaObject(request.path, request.kind) };
      case "describeMany":
        return describeOxiaObjects(request.kind);
    }
  } catch (error) {
    throw toThrown(error);
  }
}

/** A shard's or a key's Source; a session opened under an execution profile reads no key. */
async function source(
  built: Built,
  session: OxiaSessionHandle,
  request: SourceRequest,
  ctx: CallContext,
): Promise<Awaited<ReturnType<typeof readOxiaObjectSource>>> {
  if (session.profiled && request.kind === "key") throw toThrown(new QueryError(PROFILE_SURFACE_REFUSED));
  return surfaceRead(built, session, ctx, "object read", (s, call) =>
    readOxiaObjectSource(s, request.path, request.kind, undefined, call),
  );
}

/**
 * One Keys panel page (SB2-8), answered by `key-scan.ts` under at most the surface deadline of the call's time. Its
 * options are refused before anything else, so a refused page sends nothing; a session opened under an execution
 * profile lists no key. The cursor a page is handed crossed the browser, so `key-scan.ts` reads it as untrusted: one it
 * did not write is refused, and the walk's scope is the request's pattern on every page.
 */
async function keyScan(
  built: Built,
  session: OxiaSessionHandle,
  request: KeyScanRequest,
  ctx: CallContext,
): Promise<KeyScanAnswer> {
  try {
    readOxiaKeyScanOptions(request);
    if (session.profiled) throw new QueryError(PROFILE_SURFACE_REFUSED);
  } catch (error) {
    throw toThrown(error);
  }
  return surfaceRead(built, session, ctx, "Keys panel page", (s, call) => scanOxiaKeysPage(s, request, call));
}

/**
 * SB1-9.5: the snapshot afresh and Health/Check, each under the health deadline, at most 5 s of the call's time; the
 * dial policy runs over every leader the map names before Check is asked.
 */
async function health(built: Built, session: OxiaSessionHandle, ctx: CallContext) {
  const deadline = deadlineOf(built, ctx, OXIA_HEALTH_DEADLINE_MS);
  if (deadline.ms === 0) throw toThrown(noTimeLeft(session.errors, "health check"));
  const signal = stopOf(ctx, session);
  try {
    return await oxiaHealth(session.surface, deadline.ms, signal);
  } catch (error) {
    throw await failureOf(built, error, "health check", session, deadline.ms, signal);
  }
}

/**
 * The overview panel, the one panel the manifest offers: the shard map under at most the surface deadline of the call's
 * time, then 1.3's N/A figures. A session opened under an execution profile reads it too, since it names no key.
 */
async function panel(
  built: Built,
  session: OxiaSessionHandle,
  request: MonitoringPanelRequest,
  ctx: CallContext,
): Promise<MonitoringPanelAnswer> {
  // Studio's host and the SDK's serve send only a panel the manifest offers (`checkMonitoringPanelRequest`); another
  // one is refused as they refuse it.
  if (request.panel !== "overview")
    throw new CallRefusalError([{ rule: "request-panel-not-offered", pointer: "/panel" }]);
  return { overview: await surfaceRead(built, session, ctx, "object read", (s, call) => oxiaOverview(s, call)) };
}

/**
 * The implementation over `seams`, the literal import of the wire, the SDK's gRPC channel and the system clock unless
 * a test hands others. Studio's host calls this once, through the package's entry, so its limiter table is one per
 * process.
 */
export function oxiaProviderImpl(seams: OxiaSeams = {}): ProviderImpl<OxiaSessionHandle> {
  const loadWire = seams.loadWire ?? importWire;
  let wire: Promise<OxiaWire> | undefined;
  const built: Built = {
    ...(seams.transport === undefined ? {} : { transport: seams.transport }),
    now: seams.now ?? Date.now,
    table: createEngineTable(OXIA_LIMITER_OPTIONS),
    wire: () => {
      wire ??= loadWire();
      return wire;
    },
  };
  return {
    open: (ctx) => open(built, ctx),
    close: (session) => close(session),
    health: (session, ctx) => health(built, session, ctx),
    monitoring: { panel: (session, request, ctx) => panel(built, session, request, ctx) },
    console: {
      execute: (session, request, ctx) => execute(built, session, request, ctx),
      cancel: async (session, request) => ({ cancelled: session.runs.cancel(request.runId) }),
    },
    objects: {
      tree: (session, request, ctx) => tree(built, session, request, ctx),
      source: (session, request, ctx) => source(built, session, request, ctx),
      keyScan: (session, request, ctx) => keyScan(built, session, request, ctx),
    },
  };
}
