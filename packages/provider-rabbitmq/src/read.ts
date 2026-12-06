/**
 * The editor's execute: one stream read, from the editor text to the nine-column result.
 *
 * 1. The empty-text and bound-params refusals, then the deadline D = min(the call's time, RABBITMQ_READ_DEADLINE_MS) is
 *    fixed and the run registered under `AbortSignal.any([D, the session's lifetime, the call's signal])`, so a cancel,
 *    D and the session's close all reach every later step through one signal.
 * 2. The request is validated before any I/O; a connection without AMQP port refuses here.
 * 3. The type check: one management GET under one management permit, released before the next step, under the run's
 *    signal, so a Stop, D and the session's close during it end with the same sentences as in the queue; anything but a
 *    stream refuses, because a consume on a queue would remove its messages.
 * 4. The read limiter, one read per session and four per process, waited for under D.
 * 5. and 6. The AMQP read, which owns its socket and timers and leaves neither behind.
 * 7. The result.
 *
 * The two permits are never held at once, and every failure on the way ends in the one boundary of errors.ts, so no
 * value this module did not build reaches the caller.
 */
import type { SocketEgress } from "@libredb/provider-sdk/calls";
import type { AmqpDial } from "./amqp/dial";
import { readStream, type StreamReadOutcome } from "./amqp/read-loop";
import type { RabbitMQEndpoints } from "./connection-options";
import {
  AMQP_PORT_REQUIRED,
  cancelledError,
  configError,
  isOwnError,
  type ManagementFailureContext,
  managementTimeout,
  notAStream,
  ObjectNotFoundError,
  QueryCancelledError,
  queryError,
  rabbitmqBoundary,
  READ_CANCELLED_BEFORE_START,
  READ_SLOTS_FULL,
  readPhaseTimeout,
  REQUEST_EMPTY,
  REQUEST_PARAMS,
  VhostAccessError,
} from "./errors";
import { type DeadlineSignalFactory, namedMs, type RabbitMQClock, RABBITMQ_READ_DEADLINE_MS } from "./limits";
import {
  LimiterFullError,
  type LimiterTicket,
  type ProviderLimiter,
  type RunHandle,
  type RunRegistry,
} from "./limiter";
import type { ManagementClient, RouteAnswers, StreamTypeAnswer } from "./management/client";
import { MANAGEMENT_ROUTES } from "./management/routes";
import { parseReadRequest, type ReadRequest } from "./request";
import { buildReadResult, type QueryResult } from "./results";

/** The `{route}` a read's unexpected failure names: a fixed label, never a URL or a name. */
const STREAM_READ_ROUTE = "the stream read";

export interface ReadDependencies {
  readonly endpoints: RabbitMQEndpoints;
  readonly management: ManagementClient;
  readonly readLimiter: ProviderLimiter;
  readonly runs: RunRegistry;
  readonly lifetime: AbortSignal;
  /** The call's own signal, which aborts at its deadline or when its caller goes. */
  readonly within: AbortSignal;
  /** The call's egress service, which the AMQP dial resolves the broker through. */
  readonly egress: SocketEgress | undefined;
  readonly queryTimeoutMs: number;
  readonly dial: AmqpDial;
  readonly clock: RabbitMQClock;
  readonly deadlineSignal: DeadlineSignalFactory;
  readonly onSkippedBytes?: (view: Uint8Array) => void;
  readonly studioVersion: string | null;
}

export async function runRead(
  text: string,
  params: unknown[] | undefined,
  runId: string | undefined,
  deps: ReadDependencies,
): Promise<QueryResult> {
  const endpoint = deps.endpoints.amqp?.display ?? deps.endpoints.management.display;
  try {
    return await read(text, params, runId, deps);
  } catch (error) {
    throw rabbitmqBoundary(error, { site: "read", endpoint, route: STREAM_READ_ROUTE });
  }
}

async function read(
  text: string,
  params: unknown[] | undefined,
  runId: string | undefined,
  deps: ReadDependencies,
): Promise<QueryResult> {
  // After the session's close the lifetime's reason is the session's own closed sentence, and nothing is sent.
  if (deps.lifetime.aborted) throw deps.lifetime.reason;
  if (text.trim() === "") throw queryError(REQUEST_EMPTY);
  if (params !== undefined && params.length > 0) throw configError(REQUEST_PARAMS);
  const startedAt = deps.clock.now();
  const deadlineMs = Math.min(deps.queryTimeoutMs, RABBITMQ_READ_DEADLINE_MS);
  const run = beginRun(
    deps.runs,
    runId,
    AbortSignal.any([deps.deadlineSignal(deadlineMs), deps.lifetime, deps.within]),
  );
  try {
    const request = parseReadRequest(text);
    const outcome = await readRequest(request, run.signal, { ms: deadlineMs, at: startedAt + deadlineMs }, deps);
    return buildReadResult(outcome, request, deps.clock.now() - startedAt, namedMs(deadlineMs) / 1000);
  } finally {
    run.end();
  }
}

/** What an agent read hands its projection: the read's outcome, how long it took, and its deadline D in ms. */
export interface AgentReadOutcome {
  readonly outcome: StreamReadOutcome;
  readonly executionTime: number;
  readonly deadlineMs: number;
}

/**
 * The agent's read of a request its reader already admitted: steps 1 and 3 to 6 as the editor's execute takes them, under the
 * deadline D = min(queryTimeoutMs, RABBITMQ_READ_DEADLINE_MS) and the session's lifetime and the call's signal, with no run id, so no other
 * caller reaches the run. It answers the read's raw outcome, never a rendered row, and every failure ends in the one
 * boundary of errors.ts, as a read's does.
 */
export async function runAgentRead(request: ReadRequest, deps: ReadDependencies): Promise<AgentReadOutcome> {
  const endpoint = deps.endpoints.amqp?.display ?? deps.endpoints.management.display;
  const deadlineMs = Math.min(deps.queryTimeoutMs, RABBITMQ_READ_DEADLINE_MS);
  try {
    const startedAt = deps.clock.now();
    const signal = AbortSignal.any([deps.deadlineSignal(deadlineMs), deps.lifetime, deps.within]);
    let outcome: StreamReadOutcome;
    try {
      outcome = await readRequest(request, signal, { ms: deadlineMs, at: startedAt + deadlineMs }, deps);
    } catch (error) {
      throw await exchangeOfTheName(error, request, signal, namedMs(deadlineMs) / 1000, deps);
    }
    return { outcome, executionTime: deps.clock.now() - startedAt, deadlineMs };
  } catch (error) {
    throw rabbitmqBoundary(error, { site: "read", endpoint, route: STREAM_READ_ROUTE });
  }
}

/**
 * An agent read whose type check found no queue of the name, in a virtual host the user may use: the agent's one
 * sentence for a name it cannot read says the virtual host has no queue, stream or exchange of the name, so one GET of
 * the exchange route asks whether an exchange holds it, and an exchange is refused as not a stream. A virtual host the
 * user may not use answers the type check with not_found or 401, so no exchange GET is sent for it, and an exchange
 * GET answered not found keeps the type check's error; any other failure of that GET is its own.
 */
async function exchangeOfTheName(
  error: unknown,
  request: ReadRequest,
  signal: AbortSignal,
  seconds: number,
  deps: ReadDependencies,
): Promise<unknown> {
  if (!(error instanceof ObjectNotFoundError)) return error;
  try {
    await checkedGet(deps, "exchange", request, signal, seconds);
  } catch (failure) {
    return failure instanceof ObjectNotFoundError || failure instanceof VhostAccessError ? error : failure;
  }
  return notAStream(request.stream, "");
}

/**
 * Steps 2 to 6 of a validated request under `signal`: the AMQP port, the type check, the read slot and the read.
 * `deadline.at` is the instant on `deps.clock` at which the signal's deadline of `deadline.ms` falls.
 */
async function readRequest(
  request: ReadRequest,
  signal: AbortSignal,
  deadline: { readonly ms: number; readonly at: number },
  deps: ReadDependencies,
): Promise<StreamReadOutcome> {
  const amqp = deps.endpoints.amqp;
  if (amqp === null) throw configError(AMQP_PORT_REQUIRED);
  const seconds = namedMs(deadline.ms) / 1000;
  const checked = await checkStreamType(deps, request, signal, seconds);
  if (checked.type !== "stream") throw notAStream(request.stream, checked.type);
  const ticket = await acquireReadSlot(deps.readLimiter, signal, {
    seconds,
    endpoint: amqp.display,
    stream: request.stream,
  });
  try {
    return await readStream({
      endpoint: { ...amqp, egress: deps.egress },
      vhost: request.vhost,
      stream: request.stream,
      from: request.from,
      limit: request.limit,
      signal,
      deadlineSeconds: seconds,
      deadlineAt: deadline.at,
      replicas: { online: checked.online, members: checked.members },
      dial: deps.dial,
      clock: deps.clock,
      studioVersion: deps.studioVersion,
      ...(deps.onSkippedBytes === undefined ? {} : { onSkippedBytes: deps.onSkippedBytes }),
    });
  } finally {
    ticket.release();
  }
}

/** The registry's refusals (a malformed or repeated run id) are Studio's own sentences, carried as own errors. */
function beginRun(runs: RunRegistry, runId: string | undefined, signal: AbortSignal): RunHandle {
  try {
    return runs.begin(runId, signal);
  } catch (error) {
    throw queryError((error as Error).message);
  }
}

/** A Stop or the session's close that ended a wait: the session's own closed sentence, or the stop-before-start one. */
function cancelReason(signal: AbortSignal): QueryCancelledError | undefined {
  const reason: unknown = signal.reason;
  if (!(reason instanceof QueryCancelledError)) return undefined;
  return isOwnError(reason) ? reason : cancelledError(READ_CANCELLED_BEFORE_START);
}

/**
 * The type check under the run's signal. The client rejects with the signal's reason as given, so the reason is read
 * here: a Stop or the session's close as in the queue, D as the management timeout of the type check, since no AMQP byte
 * was sent; a failure while the signal is live is the client's own error.
 */
function checkStreamType(
  deps: ReadDependencies,
  request: ReadRequest,
  signal: AbortSignal,
  seconds: number,
): Promise<StreamTypeAnswer> {
  return checkedGet(deps, "stream-type", request, signal, seconds);
}

/** One GET of the request's object under the run's signal, a Stop, D and the session's close read as the type check's. */
async function checkedGet<R extends "stream-type" | "exchange">(
  deps: ReadDependencies,
  route: R,
  request: ReadRequest,
  signal: AbortSignal,
  seconds: number,
): Promise<RouteAnswers[R]> {
  const parts = { vhost: request.vhost, name: request.stream };
  try {
    return await deps.management.get(route, parts, { signal });
  } catch (error) {
    if (!signal.aborted) throw error;
    const cancelled = cancelReason(signal);
    if (cancelled !== undefined) throw cancelled;
    const context: ManagementFailureContext = {
      endpoint: deps.endpoints.management.display,
      route: MANAGEMENT_ROUTES[route].label,
      scope: "object",
      site: "read",
      ...parts,
    };
    throw managementTimeout(context, seconds);
  }
}

/**
 * A full queue refuses at once; a wait that ends by the run's signal says why: the session closing, a cancel, or D,
 * which names the queue as the phase, because the type check's GET was already sent and no AMQP byte was.
 */
async function acquireReadSlot(
  limiter: ProviderLimiter,
  signal: AbortSignal,
  context: { readonly seconds: number; readonly endpoint: string; readonly stream: string },
): Promise<LimiterTicket> {
  try {
    return await limiter.acquire(signal);
  } catch (error) {
    if (error instanceof LimiterFullError) throw queryError(READ_SLOTS_FULL);
    const cancelled = cancelReason(signal);
    if (cancelled !== undefined) throw cancelled;
    throw readPhaseTimeout("queued", context);
  }
}
