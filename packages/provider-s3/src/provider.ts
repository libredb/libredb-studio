/**
 * S3's provider implementation: a read-only explorer of S3-compatible object storage. Buckets in the tree, folders and
 * objects in the Keys panel, object metadata and a bounded preview in the Source tab, a closed AWS CLI read subset in
 * the console, and the agent's closed table of six metadata reads.
 *
 * COMPOSITION AND DELEGATION ONLY. The connection rules are `connection-options.ts`, the requests `encoding.ts`, the
 * signature `sigv4.ts`, the answers `xml.ts`, `shapes.ts` and `headers.ts`, the operations and the session's one
 * transport `client.ts`, every sentence of a failure `errors.ts`, the key space `names.ts`, the object surface
 * `objects.ts`, the Keys panel `key-scan.ts` and `cursor.ts`, the preview `preview.ts` through `preview-adapter.ts`
 * and `preview-render.ts`, the probe and health `monitoring-reads.ts`, the console `console/commands.ts`,
 * `console/execute.ts` and `console/results.ts`, the agent's table `agent-statement.ts`, its reads and projection
 * `agent-metadata-read.ts` and its surfaces `agent-surface.ts`, the bounds and runs `limiter.ts`, and the time
 * `time.ts`. What stays here is the session, each call's deadline, the run registry and the one failure path every
 * call takes.
 *
 * READ ONLY WHATEVER A POLICY SAYS: the console's closed command table holds reads only (the editor write path's proof
 * in the manifest), and the client sends only GET and HEAD.
 *
 * A SESSION IS ONE OPEN: its options, its one byte transport (`openS3Transport`, which dials every socket through the
 * open's egress service and signs only with a typed key pair), its limited client and the agent's client over that
 * transport and its limiter (four calls in flight per session over the one table `s3ProviderImpl` builds, sixteen per
 * process and a queue of 64, since Studio's host builds the implementation once per process), the bucket creation
 * dates its tree read, the bucket list a count hands the next listing, the run registry `console.cancel` reaches by
 * run id, and its lifetime, which `close` aborts before it closes the transport. An open whose probe fails closes what
 * it built.
 *
 * TIME IS THE CALL'S DEADLINE, in whole seconds, floored (`time.ts`): D for the open's probe and a tree, Source or Keys
 * panel call is at most the session's surface deadline of it (10 s, never past the statement timeout the open was
 * handed), health's at most 5 s and that statement timeout, and a console run's and the agent's read's all of it. A
 * call with under a second left sends nothing: its permit wait ends at once, so its answer is the deadline's sentence,
 * and the agent's read refuses it by name. The signal every request takes joins D's timer, the session's lifetime and
 * the caller's own stop, which aborts with a cancel when the caller goes before the deadline (`callerStop`), so the
 * error table words a stop at D as the deadline naming D, the session's close as the closed connection, and the caller
 * going or a run's cancel as the cancel.
 *
 * A session opened under an execution profile (`policy.readOnly`) is the agent's: every surface reads through the
 * agent's client, which holds the six reads alone (`agent-surface.ts`): buckets are counted and listed by name, keys
 * are never listed, an object's or a bucket's source, the Keys panel and the editor's console are refused by their
 * reason, and its failures are worded by their category alone. Its read-only execute, which Studio's host sends only
 * to a session opened `readOnly` and `sendsStatements`, is read by `readS3AgentStatement` against the closed table
 * with the connection's pinned bucket before anything is sent, run over the agent's client, and answered by the
 * metadata-only projection, refused past the row or byte budget rather than cut.
 */
import type {
  CallContext,
  DatabaseObject,
  ExecuteAnswer,
  ExecuteRequest,
  HealthInfo,
  KeyScanAnswer,
  KeyScanRequest,
  KindCount,
  MonitoringPanelAnswer,
  MonitoringPanelRequest,
  ObjectSourceDocument,
  ObjectSourcePart,
  OpenAnswer,
  OpenContext,
  ProviderImpl,
  ReadOnlyExecute,
  SourceRequest,
  TreeAnswer,
  TreeRequest,
} from "@libredb/provider-sdk/calls";
import { CallRefusalError, rowsSource } from "@libredb/provider-sdk/calls";
import type { ByteTransport } from "@libredb/provider-sdk/net";
import { runS3AgentRead, s3AgentFailure, s3AgentResult } from "./agent-metadata-read";
import { readS3AgentStatement } from "./agent-statement";
import {
  agentCountObjects,
  agentHealth,
  agentListObjects,
  agentProbe,
  requireAgentRoot,
  S3_AGENT_WITHHELD,
} from "./agent-surface";
import {
  type BucketListing,
  createS3AgentClient,
  createS3Client,
  limitedS3Client,
  openS3Transport,
  type S3AgentClient,
  type S3CallOptions,
  type S3Client,
  type S3ClientContext,
  type S3Operation,
  type S3Surface,
} from "./client";
import { parseS3Command } from "./console/commands";
import { executeS3Command } from "./console/execute";
import { s3Result } from "./console/results";
import { buildS3ConnectionOptions, type S3ConnectionOptions, s3EndpointText } from "./connection-options";
import { S3_LIMITER_OPTIONS } from "./constants";
import { S3_ERROR_SENTENCES, toProviderError } from "./errors";
import { readS3KeyScanRequest, scanS3KeysPage } from "./key-scan";
import {
  AuthenticationError,
  DatabaseConfigError,
  QueryCancelledError,
  QueryError,
  RefusedBeforeSendError,
  toThrown,
} from "./kinds";
import {
  createEngineTable,
  createRunRegistry,
  type EngineTable,
  type ProviderLimiter,
  providerLimiter,
  type RunRegistry,
} from "./limiter";
import { probeOperation, probeS3, s3Health, s3HealthBudget, s3Overview } from "./monitoring-reads";
import {
  countS3Objects,
  describeS3Object,
  describeS3Objects,
  listS3Objects,
  readS3ObjectSource,
  requireS3Root,
  type S3PreviewParts,
} from "./objects";
import { previewObject } from "./preview";
import { rangeReader, toPreviewHead } from "./preview-adapter";
import { previewSourceParts } from "./preview-render";
import type { QueryResult } from "./query-result";
import type { S3AgentBudget } from "./read-only-budget";
import { shownSentence } from "./shown";
import { type CallBudget, callBudget, callTimeMs } from "./time";

/**
 * The seams the implementation is built over. Studio's host passes none: the session's transport is `openS3Transport`,
 * the SDK's byte transport; the signing clock, which also ages the bucket handoff, is the system's; and the deadline
 * clock is `Date.now`, the clock Studio's deadlines are written on. A test passes a transport of its own built over the
 * options the record states, a fixed signing clock, or a deadline clock that stands still, so every figure a sentence
 * names is one it set.
 */
export interface S3Seams {
  readonly openTransport?: typeof openS3Transport;
  readonly clock?: () => Date;
  readonly now?: () => number;
}

const NO_ESTIMATE = "S3 composes no estimating plan for the agent";

/**
 * The refusal of an agent read whose call floors to no whole second (`callTimeMs`): no request is sent, and the answer
 * says so rather than that one ran out of time.
 */
const NO_WHOLE_SECOND =
  "The read was not sent: Studio gives an S3 request a deadline in whole seconds, and the call had less than a second left. Allow it more time.";

/** What one open holds. */
export interface S3SessionHandle {
  readonly options: S3ConnectionOptions;
  /** The session's one byte transport, which `close` closes. */
  readonly transport: ByteTransport;
  /** What the error table words a failure of this session with. */
  readonly context: S3ClientContext;
  /** The limited client: one permit per operation. */
  readonly client: S3Client;
  /** The agent's client over the same transport and limiter: the agent's reads alone. */
  readonly agentClient: S3AgentClient;
  /** The runs `console.cancel` reaches by run id; a run without one is not registered. */
  readonly runs: RunRegistry;
  /** Aborted by `close`, so no call outlives its session. */
  readonly lifetime: AbortController;
  /** Bucket creation dates the tree read, for the bucket Source part. */
  readonly created: Map<string, string>;
  /**
   * The bucket list the last count read, which the next bucket listing takes once if it comes within the surface
   * deadline: plan grounding counts and then lists the bucket kind, and both are one ListBuckets.
   */
  bucketHandoff: { readonly listing: BucketListing; readonly readAtMs: number } | null;
  /** Opened under an execution profile: the agent's session, whose every surface reads through the agent's client. */
  readonly agent: boolean;
}

/** What the implementation's calls share: the seams it was built over and its one limiter table. */
interface Built {
  readonly openTransport: typeof openS3Transport;
  readonly clock: () => Date;
  readonly now: () => number;
  readonly table: EngineTable;
}

/**
 * One call's time and what its requests take: D's budget, the signal and deadline of every request, and `release`,
 * which the call runs when it ends, so the caller's signal keeps no listener of a call that is over.
 */
interface CallTime {
  readonly budget: CallBudget;
  readonly call: S3CallOptions;
  release(): void;
}

/** The caller's stop of one call (`callerStop`), and `release`, which removes its listener from the caller's signal. */
interface CallerStop {
  readonly signal: AbortSignal;
  release(): void;
}

/**
 * The caller's own stop: aborts when the call's signal does, with a cancel when that comes before the call's deadline,
 * since the caller went, and with the deadline's DOMException at or after it, so the error table words each as itself.
 * The listener it adds to the caller's signal is removed by `release`, which every call runs when it ends: a host may
 * hand one signal to many calls, and a listener left on it would keep each ended call's stop alive with it.
 */
function callerStop(ctx: CallContext, now: () => number): CallerStop {
  const stop = new AbortController();
  const abort = (): void =>
    stop.abort(
      now() < ctx.deadline
        ? new QueryCancelledError(S3_ERROR_SENTENCES.cancelled)
        : new DOMException("The call's deadline passed", "TimeoutError"),
    );
  if (ctx.signal.aborted) {
    abort();
    return { signal: stop.signal, release: () => undefined };
  }
  ctx.signal.addEventListener("abort", abort, { once: true });
  return { signal: stop.signal, release: () => ctx.signal.removeEventListener("abort", abort) };
}

/**
 * The time of a call of `ctx` capped at `capMs`, its requests stopped by D, the caller and the session's close; the
 * call runs `release` when it ends.
 */
function timeOf(built: Built, session: S3SessionHandle, ctx: CallContext, capMs: number): CallTime {
  const caller = callerStop(ctx, built.now);
  const budget = callBudget({ deadline: ctx.deadline, signal: caller.signal }, capMs, built.now);
  return {
    budget,
    call: { signal: AbortSignal.any([budget.signal, session.lifetime.signal]), deadline: built.now() + budget.ms },
    release: caller.release,
  };
}

/** One session's limited client and the failure path of a call that ran under `budget` and `signal`. */
function surfaceOf(session: S3SessionHandle, budget: CallBudget, signal: AbortSignal): S3Surface {
  return {
    client: session.client,
    options: session.options,
    fail: (error, operation) =>
      toProviderError(error, operation, session.context, {
        lifetime: session.lifetime.signal,
        timeoutMs: budget.ms,
        signal,
      }),
  };
}

/** Ends a session's calls and closes its transport. */
function closeSession(session: S3SessionHandle): void {
  session.lifetime.abort();
  session.transport.close();
}

/**
 * The open: the connection's rules, which refuse before any transport exists, then the session's one transport and the
 * probe under the surface deadline: the agent's client's on a session opened under an execution profile, so even its
 * open sends nothing outside the agent's table. A probe that fails closes what the open built. An unpinned probe that
 * lists no bucket answers the manifest's `no-buckets` caution, which only Test Connection reads.
 */
async function open(built: Built, ctx: OpenContext): Promise<OpenAnswer<S3SessionHandle>> {
  let session: S3SessionHandle | undefined;
  try {
    const options = buildS3ConnectionOptions({
      connection: ctx.connection,
      ...(ctx.tls === undefined ? {} : { tls: ctx.tls }),
      ...(ctx.tunnelFarEnd === undefined ? {} : { tunnelFarEnd: ctx.tunnelFarEnd }),
      ...(ctx.seedId === undefined ? {} : { seedId: ctx.seedId }),
      refuseWrites: ctx.policy.refuseWrites,
      executionReadOnly: ctx.policy.readOnly,
      ...(ctx.statementTimeoutMs === undefined ? {} : { statementTimeoutMs: ctx.statementTimeoutMs }),
    });
    const transport = built.openTransport(options, ctx.socketEgress, built.clock);
    const limiter: ProviderLimiter = providerLimiter(built.table);
    session = {
      options,
      transport,
      context: {
        region: options.region,
        signs: options.credentials !== null,
        clock: built.clock,
        secretForms: options.secretForms,
        endpointText: s3EndpointText(options),
      },
      client: limitedS3Client(createS3Client(transport), limiter),
      agentClient: createS3AgentClient(transport, limiter),
      runs: createRunRegistry(),
      lifetime: new AbortController(),
      created: new Map(),
      bucketHandoff: null,
      agent: ctx.policy.readOnly,
    };
    const opened = session;
    const { budget, call, release } = timeOf(built, opened, ctx, options.surfaceTimeoutMs);
    let listedBuckets: number | null;
    try {
      ({ listedBuckets } = opened.agent
        ? await agentProbe(opened.agentClient, options.pinnedBucket, call)
        : await probeS3(surfaceOf(opened, budget, call.signal), call));
    } catch (error) {
      // Worded before the lifetime ends, so a defect is never turned into the closed-connection sentence.
      throw probeFailure(opened, error, budget, call.signal);
    } finally {
      release();
    }
    return { handle: opened, ...(listedBuckets === 0 ? { cautions: [{ id: "no-buckets" }] } : {}) };
  } catch (error) {
    if (session !== undefined) closeSession(session);
    throw toThrown(error);
  }
}

/**
 * A probe's failure: on an agent's session worded by its category alone, since the server's words can name a key or a
 * bucket and the probe's sentence the endpoint; on an editor's session the error table's sentence.
 */
function probeFailure(session: S3SessionHandle, error: unknown, budget: CallBudget, signal: AbortSignal): unknown {
  if (session.agent) {
    const worded = s3AgentFailure(error, { statementTimeoutMs: budget.ms });
    if (worded !== undefined) return worded;
  }
  return surfaceOf(session, budget, signal).fail(error, probeOperation(session.options));
}

/** Health: the probe under health's deadline (`s3HealthBudget`), the agent's on an agent's session. */
async function health(built: Built, session: S3SessionHandle, ctx: CallContext): Promise<HealthInfo> {
  const caller = callerStop(ctx, built.now);
  const budget = s3HealthBudget(session.options, { deadline: ctx.deadline, signal: caller.signal }, built.now);
  const call: S3CallOptions = {
    signal: AbortSignal.any([budget.signal, session.lifetime.signal]),
    deadline: built.now() + budget.ms,
  };
  try {
    return session.agent
      ? await agentHealth(session.agentClient, session.options.pinnedBucket, call)
      : await s3Health(surfaceOf(session, budget, call.signal), call);
  } catch (error) {
    throw toThrown(probeFailure(session, error, budget, call.signal));
  } finally {
    caller.release();
  }
}

/**
 * The overview panel, the one panel the manifest offers: the probe under the surface deadline, then 1.3's N/A figures,
 * its failure worded under the probe's operation. An agent's session takes no overview, whose figures would read as the
 * server's own; the reason is answered instead, as 1.3 answered it.
 */
async function panel(
  built: Built,
  session: S3SessionHandle,
  request: MonitoringPanelRequest,
  ctx: CallContext,
): Promise<MonitoringPanelAnswer> {
  try {
    // Studio's host and the SDK's serve send only a panel the manifest offers (`checkMonitoringPanelRequest`); another
    // one is refused as they refuse it.
    if (request.panel !== "overview")
      throw new CallRefusalError([{ rule: "request-panel-not-offered", pointer: "/panel" }]);
    if (session.agent) throw new QueryError(S3_AGENT_WITHHELD.overview);
    return {
      overview: await read(
        built,
        session,
        ctx,
        (surface, call) => s3Overview(surface, call),
        probeOperation(session.options),
      ),
    };
  } catch (error) {
    throw toThrown(error);
  }
}

/** A surface read under the surface deadline; a failure the module did not word is worded with `operation`. */
async function read<T>(
  built: Built,
  session: S3SessionHandle,
  ctx: CallContext,
  work: (surface: S3Surface, call: S3CallOptions) => Promise<T>,
  operation: S3Operation,
): Promise<T> {
  const { budget, call, release } = timeOf(built, session, ctx, session.options.surfaceTimeoutMs);
  const surface = surfaceOf(session, budget, call.signal);
  try {
    return await work(surface, call);
  } catch (error) {
    throw surface.fail(error, operation);
  } finally {
    release();
  }
}

/**
 * One agent-mode surface over the agent's client under the surface deadline, whose failure is worded by its category
 * alone; the package's own refusals pass as they are.
 */
async function agentRead<T>(
  built: Built,
  session: S3SessionHandle,
  ctx: CallContext,
  work: (client: S3AgentClient, call: S3CallOptions) => Promise<T>,
): Promise<T> {
  const { budget, call, release } = timeOf(built, session, ctx, session.options.surfaceTimeoutMs);
  try {
    return await work(session.agentClient, call);
  } catch (error) {
    throw s3AgentFailure(error, { statementTimeoutMs: budget.ms }) ?? error;
  } finally {
    release();
  }
}

/** The bucket count, whose bucket list is kept for the next bucket listing (`bucketHandoff`). */
function count(
  built: Built,
  session: S3SessionHandle,
  container: readonly string[],
  ctx: CallContext,
): Promise<Record<string, KindCount>> {
  if (session.agent) {
    requireAgentRoot(container);
    return agentRead(built, session, ctx, (client, call) =>
      agentCountObjects(client, container, session.options.pinnedBucket, call),
    );
  }
  requireS3Root(container);
  session.bucketHandoff = null;
  return read(
    built,
    session,
    ctx,
    (surface, call) =>
      countS3Objects(
        {
          ...surface,
          client: {
            ...surface.client,
            listBuckets: async (options) => {
              const listing = await surface.client.listBuckets(options);
              session.bucketHandoff = { listing, readAtMs: built.clock().getTime() };
              return listing;
            },
          },
        },
        call,
      ),
    "ListBuckets",
  );
}

/** One kind's listing; it takes the count's bucket list once when that is younger than the surface deadline. */
function list(
  built: Built,
  session: S3SessionHandle,
  container: readonly string[],
  kind: string,
  ctx: CallContext,
): Promise<DatabaseObject[]> {
  if (session.agent) {
    requireAgentRoot(container);
    return agentRead(built, session, ctx, (client, call) =>
      agentListObjects(client, container, kind, session.options.pinnedBucket, call),
    );
  }
  requireS3Root(container);
  const handoff = session.bucketHandoff;
  session.bucketHandoff = null;
  const kept: BucketListing | undefined =
    handoff !== null && built.clock().getTime() - handoff.readAtMs <= session.options.surfaceTimeoutMs
      ? handoff.listing
      : undefined;
  return read(
    built,
    session,
    ctx,
    (surface, call) =>
      listS3Objects(
        kept === undefined ? surface : { ...surface, client: { ...surface.client, listBuckets: async () => kept } },
        kind,
        call,
        session.created,
      ),
    "ListBuckets",
  );
}

/**
 * One tree request. The manifest's object model states no container level, so Studio's host sends a request at the
 * root, with a kind it declares, and refuses any other before it reaches the record (`checkTreeRequest`).
 */
async function tree(
  built: Built,
  session: S3SessionHandle,
  request: TreeRequest,
  ctx: CallContext,
): Promise<TreeAnswer> {
  try {
    switch (request.action) {
      case "containers":
        return { containers: [] };
      case "count":
        return { counts: await count(built, session, request.container, ctx) };
      case "list":
        return { objects: await list(built, session, request.container, request.kind, ctx) };
      case "describe":
        return { detail: describeS3Object(request.path, request.kind) };
      case "describeMany":
        requireS3Root(request.container);
        return describeS3Objects(request.kind);
    }
  } catch (error) {
    throw toThrown(error);
  }
}

/**
 * The object preview after the HEAD, through the one adapter: no second HEAD, every ranged GET under the call's one
 * deadline and its own permit. A refusal is the Preview part's sentence; anything else fails the document.
 */
async function previewParts(
  surface: S3Surface,
  input: Parameters<S3PreviewParts>[0],
): Promise<readonly ObjectSourcePart[]> {
  const head = toPreviewHead(input.head, input.bucket, input.key);
  if (typeof head === "string") return [{ id: "preview", label: "Preview", unavailable: head }];
  try {
    const preview = await previewObject({
      head,
      reader: rangeReader(surface.client, input.bucket, input.key, input.call),
      request: {},
      purpose: "source",
      signal: input.call.signal,
    });
    return previewSourceParts(preview, {
      bucket: input.bucket,
      key: input.key,
      ...(input.limit === undefined ? {} : { limit: input.limit }),
    });
  } catch (error) {
    const failure = surface.fail(error, "GetObject");
    if (
      failure instanceof QueryError ||
      failure instanceof AuthenticationError ||
      failure instanceof DatabaseConfigError
    )
      return [{ id: "preview", label: "Preview", unavailable: failure.message }];
    throw failure;
  }
}

/**
 * A bucket's three parts, or an object's Metadata part and its preview parts. The host bounds the document's text
 * (`boundSourceAnswer`), so the record asks for no limit. An agent's session reads no source.
 */
async function source(
  built: Built,
  session: S3SessionHandle,
  request: SourceRequest,
  ctx: CallContext,
): Promise<ObjectSourceDocument> {
  try {
    if (session.agent) throw new QueryError(S3_AGENT_WITHHELD.source);
    return await read(
      built,
      session,
      ctx,
      (surface, call) =>
        readS3ObjectSource(surface, request.path, request.kind, undefined, call, {
          created: session.created,
          previewParts: (input) => previewParts(surface, input),
        }),
      request.kind === "bucket" ? "GetBucketLocation" : "HeadObject",
    );
  } catch (error) {
    throw toThrown(error);
  }
}

/**
 * One Keys panel page, answered by `key-scan.ts`: its options and its cursor, which crossed the browser and is read as
 * untrusted, are refused before any request; a page is one server call at most. An agent's session lists no key.
 */
async function keyScan(
  built: Built,
  session: S3SessionHandle,
  request: KeyScanRequest,
  ctx: CallContext,
): Promise<KeyScanAnswer> {
  try {
    if (session.agent) throw new QueryError(S3_AGENT_WITHHELD.keys);
    readS3KeyScanRequest(request, session.options.pinnedBucket);
    return await read(built, session, ctx, (surface, call) => scanS3KeysPage(surface, request, call), "ListObjectsV2");
  } catch (error) {
    throw toThrown(error);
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
    warnings: (result.warnings ?? []).map(({ message }) => ({ message })),
    executionTimeMs: Math.round(result.executionTime),
    pageApplied: false,
  };
}

/**
 * One console command: re-parsed here with the connection's own context, so the record is the authority whatever the
 * editor sent, then run under the run registry within all of the call's time. Every request of the run shares the
 * run's signal and one deadline; each takes its own permit. A refused command is the parser's sentence, each control,
 * format or separator character of a word it echoes written as its \u escape (`shownSentence`), since Studio shows the
 * refusal to the client as it is. The manifest honours no `params`, so Studio's host sends a
 * command none (`checkExecuteRequest`). An agent's session runs no console command: the console lists keys and
 * previews objects, whose names and cells are stored values.
 */
async function execute(
  built: Built,
  session: S3SessionHandle,
  request: ExecuteRequest,
  ctx: CallContext,
): Promise<ExecuteAnswer> {
  if (request.readOnly !== undefined) return readOnlyExecute(built, session, request.statement, request.readOnly, ctx);
  try {
    if (session.agent) throw new RefusedBeforeSendError(S3_AGENT_WITHHELD.query);
    const { options } = session;
    const pin = options.pinnedBucket === undefined ? {} : { pinnedBucket: options.pinnedBucket };
    const parsed = parseS3Command(request.statement, {
      endpoint: s3EndpointText(options),
      region: options.region,
      ...pin,
      // The mode is named while it holds, whatever set it.
      readOnly: options.readOnly !== undefined,
    });
    if (!parsed.ok) throw new QueryError(shownSentence(parsed.refusal.message));
    const { budget, call, release } = timeOf(built, session, ctx, Number.POSITIVE_INFINITY);
    try {
      const run = session.runs.begin(request.runId, call.signal);
      const surface = surfaceOf(session, budget, run.signal);
      try {
        const started = built.now();
        const outcome = await executeS3Command(surface, parsed.parsed, {
          call: { signal: run.signal, deadline: call.deadline },
          ...pin,
        });
        return answerOf(s3Result(outcome, parsed.parsed, built.now() - started));
      } catch (error) {
        // The console words each call's failure with its own operation; what reaches here is already the package's
        // own failure (row E0a) or a defect (row E0d), neither of which reads the operation named.
        throw surface.fail(error, "ListBuckets");
      } finally {
        run.end();
      }
    } finally {
      release();
    }
  } catch (error) {
    throw toThrown(error);
  }
}

/**
 * One agent command (the read-only execute): an estimating plan, and a command that is not one read of the closed
 * table, are refused before anything is sent; the command is read with the connection's pinned bucket. Then, under
 * all of the call's time in whole seconds, the read runs over the agent's client with nothing kept from one call for
 * the next, and its answer is the metadata-only projection, refused past the row or byte budget rather than cut. A
 * failure is worded by its category, never by the server's words; neither the answer nor a failure names the
 * statement, which Studio's host attaches to what it reads. Studio's host sends this only to a session opened
 * `readOnly` and `sendsStatements`, with a budget in range (`checkReadOnlyRequest`).
 */
async function readOnlyExecute(
  built: Built,
  session: S3SessionHandle,
  statement: string,
  readOnly: ReadOnlyExecute,
  ctx: CallContext,
): Promise<ExecuteAnswer> {
  try {
    if (readOnly.mode !== undefined && readOnly.mode !== "execute") throw new RefusedBeforeSendError(NO_ESTIMATE);
    const pin = session.options.pinnedBucket === undefined ? {} : { pinnedBucket: session.options.pinnedBucket };
    const reading = readS3AgentStatement(statement, pin);
    if (!reading.ok) throw new RefusedBeforeSendError(reading.message);
    const started = built.now();
    const budget: S3AgentBudget = {
      statementTimeoutMs: callTimeMs(ctx.deadline, () => started),
      maxResultRows: readOnly.budget.maxRows,
      maxResultBytes: readOnly.budget.maxBytes,
    };
    if (budget.statementTimeoutMs === 0) throw new RefusedBeforeSendError(NO_WHOLE_SECOND);
    const { call, release } = timeOf(built, session, ctx, budget.statementTimeoutMs);
    try {
      const answer = await runS3AgentRead(session.agentClient, reading.plan, { budget, call, ...pin });
      return answerOf(s3AgentResult(answer, budget, built.now() - started));
    } catch (error) {
      throw s3AgentFailure(error, budget) ?? error;
    } finally {
      release();
    }
  } catch (error) {
    throw toThrown(error);
  }
}

/**
 * The implementation over `seams`, the SDK's byte transport and the system clocks unless a test hands others. Studio's
 * host calls this once, through the package's entry, so its limiter table is one per process.
 */
export function s3ProviderImpl(seams: S3Seams = {}): ProviderImpl<S3SessionHandle> {
  const built: Built = {
    openTransport: seams.openTransport ?? openS3Transport,
    clock: seams.clock ?? (() => new Date()),
    now: seams.now ?? Date.now,
    table: createEngineTable(S3_LIMITER_OPTIONS),
  };
  return {
    open: (ctx) => open(built, ctx),
    close: async (session) => closeSession(session),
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
