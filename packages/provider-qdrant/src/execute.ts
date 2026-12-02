import type { QdrantAnswer, QdrantOp, QdrantSend } from "./client";
import { QueryCancelledError, TimeoutError } from "./errors";
import type { ProviderLimiter, RunRegistry } from "./limiter";
import {
  parseQdrantRequest,
  type QdrantCollectionFacts,
  type QdrantPhase0,
  qdrantPhase0,
  qdrantPhase1,
  qdrantVersionGates,
} from "./request";
import { type QueryResult, qdrantResult } from "./results";
import { QDRANT_BOUNDS } from "./routes";
import type { CallBudget } from "./time";
import { QdrantTransportFailure } from "./transport-failures";

/**
 * Runs one console request: phase 0 and the version gates with no call, then one limiter permit held for the
 * whole request, one `GET /collections/{collection_name}` per collection phase 1 needs, phase 1, and the one
 * execution call, strictly one after another, so the request never has two calls in flight.
 *
 * One deadline, fixed when the request arrives and before the queue: 10 s for a metadata route and 30 s for a
 * point read or query, at most the connection's query timeout. The queue wait, the collection reads and the
 * execution call share it, and the execution call of a route that declares `timeout` carries
 * `max(1, floor(D) - 1)` whole seconds, D being what is left of the deadline when the request is written; a
 * user's own `timeout` is clamped to that. A run registered under its `queryId` can be cancelled; nothing is
 * retried.
 *
 * A stop answers one of three sentences: a cancel by the run's `queryId` is the registry's cancel, a stop at the
 * deadline is the timeout naming the deadline, and the caller going before it is the request's cancel. The deadline
 * tells the last two apart (`time.ts`): the record hands one built from the call's deadline and signal.
 */

/** What failed, for error-table.ts to word: a non-2xx answer, or what the transport threw. */
export type QdrantFailure =
  | { readonly kind: "answer"; readonly op: QdrantOp; readonly answer: QdrantAnswer }
  | { readonly kind: "thrown"; readonly op: QdrantOp; readonly error: unknown; readonly body?: string };

export interface QdrantExecution {
  /** The client's send, narrowed to the console's operations. */
  readonly send: QdrantSend<QdrantOp>;
  readonly limiter: ProviderLimiter;
  readonly runs: RunRegistry;
  /** The version `GET /` reported at connect, or null where it reported none. */
  readonly version: string | null;
  /** A `GET /collections/{collection_name}` answer's text as the facts phase 1 and the result read (schema.ts). */
  readonly factsOf: (text: string) => QdrantCollectionFacts;
  /** The error for a failure, worded by the error table (`error-table.ts`). */
  readonly fail: (failure: QdrantFailure) => Error;
  /** The connection's query timeout in ms, which bounds every deadline; absent where none is set. */
  readonly queryTimeoutMs?: number;
  /** The clock; only a test passes another. */
  readonly now?: () => number;
  /**
   * The request's deadline of `ms`: its signal, and whether a stop of that signal was the deadline. The record passes
   * the call's budget (`time.ts`); without one the deadline is a timer of `ms`, every stop of which is the deadline.
   */
  readonly deadline?: (ms: number) => QdrantDeadline;
  /**
   * What the request's answer becomes: `qdrantResult` by default; the agent read-only profile passes the
   * metadata-only projection of `metadata-read.ts`, so its answer is never shaped as a console result.
   */
  readonly answered?: (answered: QdrantAnswered) => QueryResult;
}

/** A request's deadline: the signal its calls take, and whether a stop of that signal was the deadline itself. */
export type QdrantDeadline = Pick<CallBudget, "signal" | "stoppedAtDeadline">;

/** A deadline of `ms` alone: a timer, every stop of which is the deadline. */
function timerDeadline(ms: number): QdrantDeadline {
  return { signal: AbortSignal.timeout(ms), stoppedAtDeadline: () => true };
}

const CANCELLED = "The request to Qdrant was cancelled.";

/** One request's successful answer, as the result is built from it. */
export interface QdrantAnswered {
  /** The request as phase 0 read it, with the defaults written in. */
  readonly plan: QdrantPhase0;
  /** The answer's text, as the server sent it. */
  readonly text: string;
  readonly executionTime: number;
}

const METADATA_OPS: ReadonlySet<QdrantOp> = new Set([
  "root",
  "get_collections",
  "get_collection",
  "collection_exists",
  "get_collections_aliases",
  "get_collection_aliases",
  "get_optimizations",
  "list_snapshots",
  "collection_cluster_info",
]);

const ok = (answer: QdrantAnswer): boolean => answer.status >= 200 && answer.status < 300;

/** The deadline, in ms, of a request to `op`: a metadata route's or a point read's, at most the query timeout. */
export function qdrantDeadlineMs(op: QdrantOp, queryTimeoutMs: number | undefined): number {
  const own = METADATA_OPS.has(op) ? QDRANT_BOUNDS.metadataDeadlineMs : QDRANT_BOUNDS.pointReadDeadlineMs;
  return queryTimeoutMs === undefined || queryTimeoutMs <= 0 ? own : Math.min(own, queryTimeoutMs);
}

/** The `timeout` a request written with `remainingMs` left carries: whole seconds, at least 1, a second short. */
export function qdrantServerTimeout(remainingMs: number): number {
  return Math.max(1, Math.floor(remainingMs / 1000) - 1);
}

export async function executeQdrant(
  text: string,
  queryId: string | undefined,
  run: QdrantExecution,
): Promise<QueryResult> {
  const now = run.now ?? Date.now;
  const startedAt = now();
  const plan = qdrantPhase0(parseQdrantRequest(text));
  qdrantVersionGates(plan, run.version);
  const deadlineMs = qdrantDeadlineMs(plan.route.op, run.queryTimeoutMs);
  const deadline = (run.deadline ?? timerDeadline)(deadlineMs);
  const handle = run.runs.begin(queryId, deadline.signal);
  const stopped = (): Error => {
    const reason: unknown = handle.signal.reason;
    if (reason instanceof QueryCancelledError) return reason;
    if (!deadline.stoppedAtDeadline()) return new QueryCancelledError(CANCELLED);
    return new TimeoutError(`The request did not finish within its ${deadlineMs / 1000} s deadline.`);
  };
  const call = async (request: Parameters<QdrantExecution["send"]>[0]): Promise<QdrantAnswer> => {
    let answer: QdrantAnswer;
    try {
      answer = await run.send(request, handle.signal);
    } catch (error) {
      // A deadline that fired before the socket connected reached no server: the transport's own sentence names the
      // host, the port and the wait, so it is worded by the error table rather than read as the request's deadline.
      const unreachable = error instanceof QdrantTransportFailure && error.failureKind === "unreachable";
      if (handle.signal.aborted && !unreachable) throw stopped();
      throw run.fail({
        kind: "thrown",
        op: request.op,
        error,
        ...(request.body === undefined ? {} : { body: request.body }),
      });
    }
    if (!ok(answer)) throw run.fail({ kind: "answer", op: request.op, answer });
    return answer;
  };
  try {
    let ticket: Awaited<ReturnType<ProviderLimiter["acquire"]>>;
    try {
      ticket = await run.limiter.acquire(handle.signal, stopped);
    } catch (error) {
      if (handle.signal.aborted) throw stopped();
      throw error;
    }
    try {
      const facts = new Map<string, QdrantCollectionFacts>();
      for (const collection of plan.collections) {
        // oxlint-disable-next-line no-await-in-loop -- a request holds one permit, so its reads go one after another.
        const answer = await call({ op: "get_collection", params: { collection_name: collection }, query: {} });
        facts.set(collection, run.factsOf(answer.text));
      }
      const wire = qdrantPhase1(plan, facts);
      const query = { ...wire.query };
      if (Object.hasOwn(plan.route.query, "timeout")) {
        const ceiling = qdrantServerTimeout(startedAt + deadlineMs - now());
        const asked = query.timeout === undefined ? ceiling : Math.min(Number(query.timeout), ceiling);
        query.timeout = String(asked);
      }
      const answer = await call({
        op: wire.op,
        params: wire.params,
        query,
        ...(wire.body === undefined ? {} : { body: wire.body }),
      });
      const executionTime = now() - startedAt;
      return run.answered === undefined
        ? qdrantResult(answer.text, wire.shape, { executionTime })
        : run.answered({ plan, text: answer.text, executionTime });
    } finally {
      ticket.release();
    }
  } finally {
    handle.end();
  }
}
