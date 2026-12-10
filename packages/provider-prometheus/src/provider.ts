/**
 * Prometheus's provider implementation (#1085): PromQL over the Prometheus HTTP API, with no driver of any kind.
 *
 * COMPOSITION AND DELEGATION ONLY (#1085 3.5). The connection's rules are `connection-options.ts`, the session's sender
 * over the SDK's text transport `send.ts`, the HTTP API reader and its closed endpoint table `http-transport.ts`,
 * which alone knows the wire and checks the credential (`connectionHeaders`), the error table `errors.ts` and the
 * classes `kinds.ts`, a query's answer `results.ts`, the tree and the Source `objects.ts`, the panels and health
 * `monitoring.ts`, the per-session query slots `concurrency.ts`, the time `time.ts`, and the agent's read
 * `agent-statement.ts`, `agent-read.ts`, `agent-projection.ts` and `agent-surface.ts`. What stays here is lifecycle:
 * which reader each call makes, on which session, under which deadline, the query slots every PromQL evaluation waits
 * for (the editor's queries, the agent's reads and the object surface's existence read alike, #1085 S6), and one
 * `AbortController` for every query running or waiting for a slot, so a cancel or a close reaches it.
 *
 * A SESSION IS ONE OPEN: its connection, its sender (one SDK transport, its sockets dialled through the open's egress
 * service, and the connection headers the credential makes), its query slots, the runs `console.cancel` reaches by run
 * id, and the lifetime the existence read waits under. The open makes one read, the build information, which proves
 * the server answers the API envelope at this address with this credential; a failure closes the sender it built.
 *
 * TIME IS THE CALL'S DEADLINE, in whole seconds, floored (`time.ts`): every read of a call has the call's time left as
 * its deadline, a query and an agent read send it as the server's `timeout`, and a call with under a second left sends
 * nothing and answers its timeout. A query and an agent read also stop on the call's own signal, a caller's stop, and
 * end as a cancellation.
 *
 * CANCELLATION (#1085 5.2, M1). Prometheus derives a query's evaluation context from its HTTP request, and the live
 * pass observed that aborting the request ends the evaluation on the server (M1, recorded in the package's
 * tests/fixtures/prometheus/README.md), so `console.cancel` cancels the work, not only the wait for it. The close ends
 * every query still running or waiting for a slot as a cancellation before it closes the sender.
 *
 * AGENT MODE. On a session opened under a read-only policy, whatever `sendsStatements` says, every reader is projected
 * by `agent-projection.ts` (every URL a target, a rule, an alert or a PromQL label carries kept to its scheme, host,
 * port and path; scrape parameters and the flags withheld), the console is refused, the overview answers its reason,
 * and the Tables and storage readings write `agent-surface.ts`'s byte placeholder beside the 0 their shape requires.
 * Only a session opened to be sent statements under that policy answers the read-only execute: one PromQL expression,
 * read by `agent-statement.ts` and refused before anything is sent when it is not one the console would send, then run
 * as the console runs it, one instant query through the same reader and the same query slots, with the read's time as
 * the server's time-out and the deadline of the whole read, the wait for a slot included, and one series past the row
 * budget as the server's `limit`; its answer is refused past the row or byte budget rather than cut (`agent-read.ts`).
 */
import {
  type CallContext,
  CallRefusalError,
  type ExecuteAnswer,
  type ExecuteRequest,
  type HealthInfo,
  type MonitoringPanelAnswer,
  type MonitoringPanelRequest,
  type OpenAnswer,
  type OpenContext,
  type ProviderImpl,
  type ReadOnlyExecute,
  rowsSource,
  type SourceRequest,
  type TreeAnswer,
  type TreeRequest,
  type Warning,
} from "@libredb/provider-sdk/calls";
import { projectAgentTransport } from "./agent-projection";
import { type PrometheusAgentResult, prometheusAgentFailure, prometheusAgentResult } from "./agent-read";
import { readPrometheusAgentStatement } from "./agent-statement";
import { PROMETHEUS_AGENT_WITHHELD } from "./agent-surface";
import { createQueryLimiter, QUERY_CONCURRENCY_LIMIT, type QueryLimiter } from "./concurrency";
import { type PrometheusConnection, prometheusConnection } from "./connection-options";
import { toPrometheusFailure } from "./errors";
import { formatDuration } from "./format";
import { connectionHeaders, createHttpTransport, RESPONSE_BYTE_CAP } from "./http-transport";
import { QueryError, RefusedBeforeSendError, TimeoutError, toThrown } from "./kinds";
import { PROMETHEUS_SCHEMA_NAME, readHealth, readOverview, readStorageStats, readTableStats } from "./monitoring";
import { type ObjectsTransport, PROMETHEUS_OBJECT_MODEL, PrometheusObjects } from "./objects";
import type { PrometheusAgentBudget } from "./read-only-budget";
import {
  DEFAULT_QUERY_LIMIT,
  MATRIX_SAMPLE_BUDGET,
  RESULT_BYTE_BUDGET,
  type ShapeLimits,
  shapeQueryResult,
} from "./results";
import { createRequestSender, type RequestSender, type TransportFactory } from "./send";
import { callBudget, callTimeMs } from "./time";
import { type PrometheusTransport, PrometheusTransportError } from "./transport";

/**
 * The seams the implementation is built over. Studio's host passes none, so the session's sender builds the SDK's
 * text transport and the clock is `Date.now`, read at each call, the clock Studio's deadlines are written on. A test
 * passes a recording transport and a clock of its own.
 */
export interface PrometheusSeams {
  readonly createTransport?: TransportFactory;
  readonly now?: () => number;
}

/** Every answer is shaped against the same three bounds (#1085 5.4). */
const SHAPE_LIMITS: ShapeLimits = {
  seriesLimit: DEFAULT_QUERY_LIMIT,
  sampleBudget: MATRIX_SAMPLE_BUDGET,
  byteBudget: RESULT_BYTE_BUDGET,
};

const EMPTY_EXPRESSION_MESSAGE =
  "The PromQL text holds no expression once its # comments and whitespace are removed, so nothing was sent to the server.";
const CANCELLED_MESSAGE = "The query was cancelled.";
const DISCONNECTED_MESSAGE = "The connection was closed while the query was running or waiting to run.";
/**
 * The answer of a call with under a second left: the server takes a query's `timeout` in whole seconds and every read
 * of a call is given whole seconds (`time.ts`), so nothing is sent, and the answer says so rather than that a request
 * ran out of time.
 */
const NO_WHOLE_SECOND =
  "The request was not sent: Prometheus takes a request's time-out in whole seconds, and the call had less than a second left. Allow it more time.";

/** Studio's own refusals on the agent's statement path, made before anything is sent. */
export const PROMETHEUS_PROVIDER_SENTENCES = Object.freeze({
  profileRequired: "Read-only execution requires a provider opened under the agent read-only profile",
  noEstimate: "Prometheus composes no estimating plan for the agent",
});

/** What one open holds. */
export interface PrometheusSession {
  readonly connection: PrometheusConnection;
  readonly sender: RequestSender;
  /** One session's share of the server's query slots (#1085 S6): every PromQL evaluation it sends takes one. */
  readonly limiter: QueryLimiter;
  /** Opened under a read-only policy: every reader projected, the console refused, the overview withheld. */
  readonly agentProfile: boolean;
  /** Opened under a read-only policy to be sent statements: the one session that answers the read-only execute. */
  readonly readOnlyStatements: boolean;
  /** Every query running or waiting for a slot, so the close reaches each one. */
  readonly running: Set<AbortController>;
  /** The same controllers under the caller's own name for the run, so `console.cancel` reaches one. */
  readonly byRunId: Map<string, AbortController>;
  /** Aborted by the close: the signal of the object surface's existence read, wherever that read is. */
  readonly lifetime: AbortController;
}

/** What the implementation's calls share: the seams it was built over. */
interface Built {
  readonly createTransport?: TransportFactory;
  readonly now: () => number;
}

/** The call's time left in whole seconds, or the refusal of a call with under a second left, before anything is sent. */
function callTime(built: Built, ctx: CallContext): number {
  const ms = callTimeMs(ctx.deadline, built.now);
  if (ms === 0) throw new TimeoutError(NO_WHOLE_SECOND);
  return ms;
}

/**
 * The HTTP API reader one call reads through: the session's sender, the connection's endpoint, the call's time as the
 * deadline of every read that is not a query, and every request's response byte cap; projected on an agent-mode
 * session, so nothing it withholds reaches a consumer.
 */
function reader(session: PrometheusSession, timeMs: number): PrometheusTransport {
  const transport = createHttpTransport({
    send: session.sender.send,
    endpoint: session.connection.endpoint,
    requestTimeoutMs: timeMs,
    maxResponseBytes: RESPONSE_BYTE_CAP,
  });
  return session.agentProfile ? projectAgentTransport(transport) : transport;
}

/**
 * Whether PromQL text holds anything once its comments and whitespace are removed (#1085 5.1).
 *
 * PromQL's only comment is a `#` running to the end of its line (`lexLineComment` in the v3.13.3 lexer,
 * `promql/parser/lex.go`), and the lexer ends a line at `\r` or `\n` alone, so each line is cut at its first `#` and
 * the text is empty when every line is then blank. A `#` inside a string literal is cut too, and that can never make
 * the text blank: the literal's opening quote stands before it on the same line. So this refuses only a text that
 * holds no expression at all, and it never rewrites what is sent. The cut is an index, not a pattern: `/#.*$/` could
 * not match before another line terminator such as U+2028, and then retried at every later `#`, which is quadratic in
 * the length of the user's text.
 */
function holdsExpression(text: string): boolean {
  return text.split(/\r\n|\r|\n/).some((line) => {
    const comment = line.indexOf("#");
    return (comment === -1 ? line : line.slice(0, comment)).trim() !== "";
  });
}

/**
 * The object surface's slice of the reader, with its one PromQL evaluation held to the session's query slots (#1085
 * S6): the existence read of a metric outside a capped listing, `count(last_over_time(<selector>[1h]))`, takes one of
 * the server's query slots as an editor query does. The other seven reads go to endpoints that evaluate no PromQL.
 */
function withQuerySlots(transport: PrometheusTransport, limiter: QueryLimiter): ObjectsTransport {
  return {
    query: (expression, options) => limiter.run(() => transport.query(expression, options), options.signal),
    metricNames: (...args) => transport.metricNames(...args),
    labelNames: (...args) => transport.labelNames(...args),
    seriesLabels: (...args) => transport.seriesLabels(...args),
    metadata: (...args) => transport.metadata(...args),
    rules: (...args) => transport.rules(...args),
    scrapePools: (...args) => transport.scrapePools(...args),
    targets: (...args) => transport.targets(...args),
  };
}

/** One call's failure as the record throws it: a transport error in the error table's class, then the contract's. */
function thrown(error: unknown): unknown {
  return toThrown(toPrometheusFailure(error));
}

/**
 * The open: the connection's rules and the credential's, both before any transport exists, then the session's sender
 * and one read of the build information. A sender that was built is closed on a failure.
 */
async function open(built: Built, ctx: OpenContext): Promise<OpenAnswer<PrometheusSession>> {
  let sender: RequestSender | undefined;
  try {
    const connection = prometheusConnection({
      connection: ctx.connection,
      ...(ctx.tls === undefined ? {} : { tls: ctx.tls }),
      ...(ctx.tunnelFarEnd === undefined ? {} : { tunnelFarEnd: ctx.tunnelFarEnd }),
    });
    // Refused here, before any sender exists, when the credential cannot become a header (#1085 S3).
    const headers = connectionHeaders(connection.credentials);
    const timeMs = callTime(built, ctx);
    sender = createRequestSender(
      {
        origin: connection.origin,
        tls: connection.tls,
        headers,
        socketEgress: ctx.socketEgress,
        ...(connection.tunnelFarEnd === undefined ? {} : { tunnelFarEnd: connection.tunnelFarEnd }),
      },
      built.createTransport,
    );
    const session: PrometheusSession = {
      connection,
      sender,
      limiter: createQueryLimiter(QUERY_CONCURRENCY_LIMIT),
      agentProfile: ctx.policy.readOnly,
      readOnlyStatements: ctx.policy.readOnly && ctx.policy.sendsStatements,
      running: new Set(),
      byRunId: new Map(),
      lifetime: new AbortController(),
    };
    await reader(session, timeMs).buildInfo();
    return { handle: session };
  } catch (error) {
    sender?.close();
    throw thrown(error);
  }
}

/**
 * The close: every query still running or waiting for a slot ends now, as a cancellation, rather than answering into a
 * session that has let go of its connection; the lifetime goes first, so a waiting existence read is out of the queue
 * before the aborted queries free their slots. Then the sender's sockets are destroyed.
 */
function close(session: PrometheusSession): Promise<void> {
  session.lifetime.abort(new PrometheusTransportError("aborted", DISCONNECTED_MESSAGE));
  for (const controller of session.running) {
    controller.abort(new PrometheusTransportError("aborted", DISCONNECTED_MESSAGE));
  }
  session.running.clear();
  session.byRunId.clear();
  session.sender.close();
  return Promise.resolve();
}

/** One query's registration: the signal the close and `console.cancel` abort it by, and its removal when it ends. */
interface Run {
  readonly signal: AbortSignal;
  release(): void;
}

/** One query's controller, registered so the close, and `console.cancel` under its run id, reach it. */
function register(session: PrometheusSession, runId: string | undefined): Run {
  const controller = new AbortController();
  session.running.add(controller);
  if (runId !== undefined) session.byRunId.set(runId, controller);
  return {
    signal: controller.signal,
    release() {
      session.running.delete(controller);
      if (runId !== undefined && session.byRunId.get(runId) === controller) session.byRunId.delete(runId);
    },
  };
}

/** What a console answer is made of: the shaped rows and fields, and the engine's and the shaper's notices. */
interface Answered {
  readonly rows: readonly Record<string, unknown>[];
  readonly fields: readonly string[];
  readonly warnings?: readonly Warning[];
}

/**
 * One console result as the contract carries it: one positional result whose columns are the shaped fields, the
 * shaper's warnings, the exchange's time, and `boundApplied` exactly where the shaper cut the answer at one of its
 * three bounds (#1085 5.4), as the legacy provider reported it on its result's `pagination.wasLimited`.
 */
function answerOf(result: Answered, executionMs: number, cut: boolean): ExecuteAnswer {
  return {
    results: [
      rowsSource(
        result.fields.map((name) => ({ name })),
        result.rows.map((row) => result.fields.map((field) => row[field])),
        result.rows.length,
      ),
    ],
    // The shaper writes each notice as the contract's warning, so it is carried as it is.
    warnings: result.warnings ?? [],
    executionTimeMs: Math.round(executionMs),
    pageApplied: false,
    ...(cut ? { boundApplied: true as const } : {}),
  };
}

/**
 * One console execute. A read-only request is the agent's read; a plain request on an agent-mode session is refused
 * before anything is sent; any other is the editor's query. The manifest honours no `params` and no page, so Studio's
 * host sends a request neither (`checkExecuteRequest`), and PromQL binds nothing.
 */
async function execute(
  built: Built,
  session: PrometheusSession,
  request: ExecuteRequest,
  ctx: CallContext,
): Promise<ExecuteAnswer> {
  if (request.readOnly !== undefined) return readOnlyExecute(built, session, request.statement, request.readOnly, ctx);
  try {
    if (session.agentProfile) throw new RefusedBeforeSendError(PROMETHEUS_AGENT_WITHHELD.query);
    if (!holdsExpression(request.statement)) throw new QueryError(EMPTY_EXPRESSION_MESSAGE);
    const timeMs = callTime(built, ctx);
    const transport = reader(session, timeMs);
    const run = register(session, request.runId);
    try {
      const signal = AbortSignal.any([run.signal, ctx.signal]);
      // The slot is held for the exchange alone, and the time is measured inside it, so a wait for a slot is not
      // reported as the engine's time.
      const { answer, executionMs } = await session.limiter.run(async () => {
        const started = performance.now();
        const read = await transport.query(request.statement, {
          timeoutMs: timeMs,
          seriesLimit: DEFAULT_QUERY_LIMIT,
          signal,
        });
        return { answer: read, executionMs: performance.now() - started };
      }, signal);
      const shaped = shapeQueryResult(answer, SHAPE_LIMITS);
      return answerOf(shaped, executionMs, shaped.wasLimited);
    } finally {
      run.release();
    }
  } catch (error) {
    throw thrown(error);
  }
}

/**
 * One agent read (the read-only execute), on a session opened to be sent statements under a read-only policy and on
 * no other: Studio's host sends it to no other, and the record refuses it there too. An estimating plan, a statement
 * the reader refuses, and a call with under a second left are refused before anything is sent. The read then runs as
 * the console's query runs, under the read's time in whole seconds, and is answered by `agent-read.ts`. Nothing of one
 * read is kept for the next.
 */
async function readOnlyExecute(
  built: Built,
  session: PrometheusSession,
  statement: string,
  readOnly: ReadOnlyExecute,
  ctx: CallContext,
): Promise<ExecuteAnswer> {
  try {
    if (!session.readOnlyStatements) throw new RefusedBeforeSendError(PROMETHEUS_PROVIDER_SENTENCES.profileRequired);
    if (readOnly.mode !== undefined && readOnly.mode !== "execute") {
      throw new RefusedBeforeSendError(PROMETHEUS_PROVIDER_SENTENCES.noEstimate);
    }
    const reading = readPrometheusAgentStatement(statement);
    if (!reading.ok) throw new RefusedBeforeSendError(reading.message);
    const budget: PrometheusAgentBudget = {
      statementTimeoutMs: callTime(built, ctx),
      maxResultRows: readOnly.budget.maxRows,
      maxResultBytes: readOnly.budget.maxBytes,
    };
    const result = await agentRead(built, session, reading.expression, budget, ctx);
    return answerOf(result, result.executionTime, false);
  } catch (error) {
    throw toThrown(error);
  }
}

/** The agent's read of one admitted expression under `budget`, its failures worded for agent mode. */
async function agentRead(
  built: Built,
  session: PrometheusSession,
  expression: string,
  budget: PrometheusAgentBudget,
  ctx: CallContext,
): Promise<PrometheusAgentResult> {
  const ms = budget.statementTimeoutMs;
  const transport = reader(session, ms);
  const run = register(session, undefined);
  // The read's time is the deadline of the whole read, the wait for a slot included.
  const signal = AbortSignal.any([run.signal, callBudget(ctx, ms, built.now).signal]);
  try {
    let started = 0;
    const answer = await session.limiter.run(() => {
      started = performance.now();
      return transport.query(expression, { timeoutMs: ms, seriesLimit: budget.maxResultRows, signal });
    }, signal);
    return prometheusAgentResult(answer, budget, performance.now() - started);
  } catch (error) {
    throw prometheusAgentFailure(error, budget);
  } finally {
    run.release();
  }
}

/**
 * The object surface one call reads through: the call's reader with its existence read held to the query slots, the
 * clock the inventory window is read against, the manifest's object model, and the existence read's bounds, whose
 * signal is the session's lifetime: a read still waiting for a slot when the session closes leaves the queue unsent.
 */
function objectsFor(built: Built, session: PrometheusSession, ctx: CallContext): PrometheusObjects {
  const timeMs = callTime(built, ctx);
  return new PrometheusObjects({
    transport: withQuerySlots(reader(session, timeMs), session.limiter),
    now: built.now,
    model: PROMETHEUS_OBJECT_MODEL,
    queryOptions: () => ({ timeoutMs: timeMs, seriesLimit: DEFAULT_QUERY_LIMIT, signal: session.lifetime.signal }),
  });
}

/** One surface call, leaving as the record throws. */
async function surfaceCall<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw thrown(error);
  }
}

/**
 * One tree request, answered by `objects.ts`. The manifest's object model states no container level, so Studio's host
 * sends no container and refuses a request that names one before the record is called (`checkTreeRequest`).
 */
function tree(built: Built, session: PrometheusSession, request: TreeRequest, ctx: CallContext): Promise<TreeAnswer> {
  return surfaceCall(async () => {
    const objects = objectsFor(built, session, ctx);
    switch (request.action) {
      case "containers":
        return { containers: await objects.listContainers(request.parent) };
      case "count":
        return { counts: await objects.countObjects(request.container) };
      case "list":
        return { objects: await objects.listObjects(request.container, request.kind) };
      case "describe":
        return { detail: await objects.describeObject(request.path, request.kind) };
      case "describeMany":
        return objects.describeObjects(request.container, request.kind, request.limit);
    }
  });
}

function source(built: Built, session: PrometheusSession, request: SourceRequest, ctx: CallContext) {
  return surfaceCall(() => objectsFor(built, session, ctx).readObjectSource(request.path, request.kind));
}

/** Health: the probes, then the build read (`monitoring.ts`). */
function health(built: Built, session: PrometheusSession, ctx: CallContext): Promise<HealthInfo> {
  return surfaceCall(() => readHealth(reader(session, callTime(built, ctx))));
}

/**
 * The overview, Tables and storage panels, the three the manifest offers. On an agent-mode session the overview would
 * need the withheld flags, so its reason is answered instead; and the Tables and storage readings carry the byte
 * placeholder text beside the 0 their shape requires, written to `tableSize` too, since the agent's table-stats reading
 * forwards it and never `totalSize`. A schema filter naming anything but `PROMETHEUS_SCHEMA_NAME` answers no metric
 * without a read: no metric is in a schema.
 */
async function panel(
  built: Built,
  session: PrometheusSession,
  request: MonitoringPanelRequest,
  ctx: CallContext,
): Promise<MonitoringPanelAnswer> {
  switch (request.panel) {
    case "overview":
      return {
        overview: await surfaceCall(async () => {
          if (session.agentProfile) throw new QueryError(PROMETHEUS_AGENT_WITHHELD.overview);
          return readOverview(reader(session, callTime(built, ctx)), formatDuration);
        }),
      };
    case "tables": {
      if (request.schema !== undefined && request.schema !== PROMETHEUS_SCHEMA_NAME) return { tables: [] };
      const tables = await surfaceCall(() => readTableStats(reader(session, callTime(built, ctx))));
      const byteCount = PROMETHEUS_AGENT_WITHHELD.byteCount;
      return {
        tables: session.agentProfile
          ? tables.map((table) => ({ ...table, totalSize: byteCount, tableSize: byteCount }))
          : tables,
      };
    }
    case "storage": {
      const stores = await surfaceCall(() => readStorageStats(reader(session, callTime(built, ctx))));
      return {
        storage: session.agentProfile
          ? stores.map((store) => ({ ...store, size: PROMETHEUS_AGENT_WITHHELD.byteCount }))
          : stores,
      };
    }
    default:
      // Studio's host and the SDK's serve send only a panel the manifest offers (`checkMonitoringPanelRequest`), so
      // another one is a caller that skipped that check. It is refused as they refuse it, with the SDK's call refusal
      // of the panel rule, so the package and the SDK answer one request one way; it is no provider error kind.
      throw new CallRefusalError([{ rule: "request-panel-not-offered", pointer: "/panel" }]);
  }
}

/**
 * The implementation over `seams`, the SDK's text transport and the system clock unless a test hands others. Studio's
 * host calls this once, through the package's entry.
 */
export function prometheusProviderImpl(seams: PrometheusSeams = {}): ProviderImpl<PrometheusSession> {
  const built: Built = {
    ...(seams.createTransport === undefined ? {} : { createTransport: seams.createTransport }),
    // An arrow rather than `Date.now` itself, so the clock is looked up at every call.
    now: seams.now ?? (() => Date.now()),
  };
  return {
    open: (ctx) => open(built, ctx),
    close: (session) => close(session),
    health: (session, ctx) => health(built, session, ctx),
    console: {
      execute: (session, request, ctx) => execute(built, session, request, ctx),
      // Abort one query by the caller's own name for it, whether it is running or still waiting for a slot; a waiting
      // one leaves the queue without ever reaching the server. False when no query carries the name.
      cancel: async (session, request) => {
        const controller = session.byRunId.get(request.runId);
        if (controller === undefined) return { cancelled: false };
        controller.abort(new PrometheusTransportError("aborted", CANCELLED_MESSAGE));
        return { cancelled: true };
      },
    },
    objects: {
      tree: (session, request, ctx) => tree(built, session, request, ctx),
      source: (session, request, ctx) => source(built, session, request, ctx),
    },
    monitoring: { panel: (session, request, ctx) => panel(built, session, request, ctx) },
  };
}
