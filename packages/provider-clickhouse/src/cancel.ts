/**
 * The cancel of a statement the session is running: the server query id each run is sent under, and the `KILL QUERY`
 * that stops it.
 *
 * A statement whose request nothing aborts runs on: measured on 26.9.9.28 through Studio's legacy provider, whose
 * request did not carry the editor's abort, `system.processes` still listed it 19 s and 29 s after the editor's Cancel,
 * until it was killed by hand. This package's request carries the call's signal, and on 26.7.1.1315 a statement whose
 * request was aborted was no longer listed 1.5 s later (a read, a write and an aggregation, each measured through
 * Studio's routes); the KILL is what makes a stop the server confirms. So each run the caller names is sent
 * under a server query id this package makes up (a random UUID) rather than the caller's: ClickHouse keeps a query id
 * unique per server USER only, so a caller-chosen id that another Studio user's run already carries, on the same
 * ClickHouse account, would let `KILL QUERY WHERE query_id = ...` stop both. The cancel refuses a run id the map does
 * not hold, so it reaches only statements this session started.
 *
 * Studio's editor aborts a run's request and then posts its cancel, and the host sends the run's cancel when an abort
 * stops the call, so the abort comes first. When the caller aborts a named run, the KILL is therefore sent before the
 * request is aborted (`stopOnAbort`), and its answer is kept for the cancels that follow.
 */
import { randomUUID } from "node:crypto";
import { literal } from "./objects";
import { type ClickHouseQueryOptions, type ClickHouseQueryResult, ClickHouseTransportError } from "./transport";

/** Runs one statement and answers it, or throws the transport's failure. */
export type CancelExecute = (sql: string) => Promise<ClickHouseQueryResult>;

/**
 * How many ended runs a session keeps the stop's answer of: a cancel that arrives after its run ended (Studio's editor
 * posts its cancel after it aborted the run's request) still reads the answer of the KILL the abort sent. The oldest
 * is forgotten first, so a session that is never asked keeps at most this many.
 */
export const STOPPED_RUNS_KEPT = 64;

/** One run the session is running: the server query id it runs under, and its stop once one was asked. */
interface Run {
  readonly serverQueryId: string;
  stop?: Promise<boolean>;
}

/**
 * The statements one session is running: the caller's run id for each, the server query id it runs under, and the
 * one stop of each run, whichever asks first, the caller's abort or a cancel, so a run is killed at most once and every
 * cancel of it answers that KILL's outcome.
 */
export class RunningQueries {
  readonly #running = new Map<string, Run>();
  /** The stop of each ended run one was asked for, newest last, at most `STOPPED_RUNS_KEPT`. */
  readonly #stopped = new Map<string, Promise<boolean>>();

  /** Records a run `runId` names and answers the server query id it is to be sent under, a fresh one per run. */
  begin(runId: string): string {
    const serverQueryId = randomUUID();
    this.#stopped.delete(runId);
    this.#running.set(runId, { serverQueryId });
    return serverQueryId;
  }

  /** Forgets the run `runId` names, once its statement has answered or failed, keeping its stop if one was asked. */
  end(runId: string): void {
    const run = this.#running.get(runId);
    this.#running.delete(runId);
    if (run?.stop === undefined) return;
    this.#stopped.set(runId, run.stop);
    for (const oldest of this.#stopped.keys()) {
      if (this.#stopped.size <= STOPPED_RUNS_KEPT) break;
      this.#stopped.delete(oldest);
    }
  }

  /** The server query id the run `runId` names runs under, or undefined for a run this session is not running. */
  serverQueryId(runId: string): string | undefined {
    return this.#running.get(runId)?.serverQueryId;
  }

  /**
   * The stop of the run `runId` names: the one already asked, kept while the run runs and after it ended, or, for a
   * running run, `kill` of its server query id, asked now. Undefined for a run this session neither runs nor kept.
   */
  stop(runId: string, kill: (serverQueryId: string) => Promise<boolean>): Promise<boolean> | undefined {
    const run = this.#running.get(runId);
    if (run === undefined) return this.#stopped.get(runId);
    run.stop ??= kill(run.serverQueryId);
    return run.stop;
  }
}

/**
 * Sends `KILL QUERY ... SYNC` for the statement running under `serverQueryId`, and answers whether the server stopped
 * it.
 *
 * The KILL answers once the statement has stopped, with one row per statement it reached (`kill_status` `finished`,
 * measured on 26.9.9.28), and with an empty body when nothing matched because the statement had already ended. So true
 * means stopped, and anything else, including `cant_cancel`, is false. A KILL the transport fails (the server refused
 * it, or the request never completed) answers false: the run was not stopped, which is the whole answer the caller
 * asks for. Anything else the KILL throws (a refusal of the egress service, a defect of ours) raises as itself, so it
 * is never answered as a run not stopped.
 */
async function killQuery(execute: CancelExecute, serverQueryId: string): Promise<boolean> {
  let result: ClickHouseQueryResult;
  try {
    result = await execute(`KILL QUERY WHERE query_id = ${literal(serverQueryId)} SYNC`);
  } catch (error) {
    if (error instanceof ClickHouseTransportError) return false;
    throw error;
  }
  return result.rows.some((row) => row.kill_status === "finished");
}

/**
 * Stops the run `runId` names, and answers whether the server stopped it: the outcome of the run's one KILL, sent now
 * through `execute` when nothing asked for its stop yet. False, with nothing sent, for a run this session neither runs
 * nor kept a stop of.
 */
export async function cancelRun(running: RunningQueries, execute: CancelExecute, runId: string): Promise<boolean> {
  return (await running.stop(runId, (serverQueryId) => killQuery(execute, serverQueryId))) ?? false;
}

/**
 * The signal the request of the running run `runId` is sent under: once the caller's `signal` aborts, the run's stop
 * is asked (its KILL sent through `execute`, unless a cancel already asked it), and the request is aborted, with the
 * caller's reason, only once that stop has settled. The KILL so reaches the statement while its request is still
 * open: measured on 26.7.1.1315, a request aborted first ends the statement on the server, so a KILL sent after it
 * matched nothing and the cancel the editor posts next answered not stopped. `release` detaches the listener, once the
 * request has settled. A KILL that raises still aborts the request, and its error reaches every cancel of the run.
 */
export function stopOnAbort(
  running: RunningQueries,
  execute: CancelExecute,
  runId: string,
  signal: AbortSignal,
): { readonly signal: AbortSignal; release(): void } {
  const request = new AbortController();
  const abortRequest = () => request.abort(signal.reason);
  const onAbort = () => {
    const stopped = running.stop(runId, (serverQueryId) => killQuery(execute, serverQueryId));
    if (stopped === undefined) {
      abortRequest();
      return;
    }
    stopped.then(abortRequest, abortRequest);
  };
  if (signal.aborted) onAbort();
  else signal.addEventListener("abort", onAbort, { once: true });
  return {
    signal: request.signal,
    release: () => signal.removeEventListener("abort", onAbort),
  };
}
